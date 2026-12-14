import { readFile, realpath, stat } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { privateUploadRoot } from './config.mjs';
import { one, query, tx } from './db.mjs';
import { validateClinicalDocument } from './appointment-documents.mjs';
import {
  cleanDoctorName, normalizeDoctorName, validDoctorName, suggestDoctors,
  recognizePrescribingDoctor, resolveDoctorRecognition, medicalOrderOcrSettings,
} from './referring-doctor-recognition.mjs';

export const findOrCreateReferringDoctor = async (client, name) => {
  if (!validDoctorName(name)) throw Object.assign(new Error('Ingresá nombre y apellido del médico.'), { statusCode: 422 });
  return (await client.query(`INSERT INTO referring_doctors (name, normalized_name) VALUES ($1, $2)
    ON CONFLICT (normalized_name) DO UPDATE SET normalized_name = EXCLUDED.normalized_name RETURNING *`,
  [cleanDoctorName(name), normalizeDoctorName(name)])).rows[0];
};

const readOrder = async job => {
  const root = await realpath(privateUploadRoot);
  const path = await realpath(resolve(root, job.storage_path));
  const rel = relative(root, path);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) throw new Error('OCR_FILE_INVALID');
  const info = await stat(path);
  if (!info.isFile() || info.size > 10 * 1024 * 1024) throw new Error('OCR_FILE_INVALID');
  const file = { filename: 'orden', mimeType: job.mime_type, buffer: await readFile(path) };
  if (file.buffer.length > 10 * 1024 * 1024) throw new Error('OCR_FILE_INVALID');
  validateClinicalDocument(file);
  return file;
};

export const processNextMedicalOrderReferral = async ({
  recognize = recognizePrescribingDoctor, settings = medicalOrderOcrSettings(),
} = {}) => {
  if (!settings.enabled || !settings.apiKey) return false;
  // Recover crashed workers. A lease also prevents a late OCR response from
  // overwriting a manual correction or a result from a replacement worker.
  await query(`UPDATE medical_order_referrals SET status = 'failed', error_code = 'OCR_RETRIES_EXHAUSTED',
    lease_token = NULL, updated_at = NOW()
    WHERE status = 'processing' AND locked_at < NOW() - INTERVAL '5 minutes' AND attempts >= 3`);
  const job = await one(`WITH candidate AS (
    SELECT id FROM medical_order_referrals r WHERE attempts < 3
      AND EXISTS (SELECT 1 FROM appointments a WHERE a.medical_order_referral_id = r.id) AND
      ((status = 'pending' AND next_attempt_at <= NOW()) OR
       (status = 'processing' AND locked_at < NOW() - INTERVAL '5 minutes'))
    ORDER BY next_attempt_at, id FOR UPDATE SKIP LOCKED LIMIT 1
  ) UPDATE medical_order_referrals r SET status = 'processing', attempts = attempts + 1,
    locked_at = NOW(), lease_token = $1, updated_at = NOW()
    FROM candidate WHERE r.id = candidate.id RETURNING r.*`, [randomUUID()]);
  if (!job) return false;
  try {
    const file = await readOrder(job);
    const doctors = (await query('SELECT id, name FROM referring_doctors ORDER BY id')).rows;
    const excludedNames = (await query(`SELECT patient_name AS name FROM appointments WHERE medical_order_referral_id = $1
      UNION SELECT concat_ws(' ', i.nombre, i.apellido) FROM patient_intakes i
      JOIN patient_intake_medical_orders o ON o.patient_intake_id = i.id WHERE o.storage_path = $2`, [job.id, job.storage_path]))
      .rows.map(row => row.name);
    let result = await recognize(file, { settings });
    const suggestions = suggestDoctors(result.name, doctors);
    const initial = resolveDoctorRecognition(result, doctors, excludedNames);
    // Re-read the same image with a short, relevant dictionary only when it can
    // actually disambiguate it. Close competing names always require review.
    if (initial.status === 'review' && suggestions[0]?.score >= 0.85
      && (!suggestions[1] || suggestions[0].score - suggestions[1].score >= 0.08)
      && result.is_prescriber) {
      const assisted = await recognize(file, { settings, candidates: suggestions });
      if (suggestions.some(doctor => normalizeDoctorName(doctor.name) === normalizeDoctorName(assisted.name))) result = assisted;
    }
    await tx(async client => {
      const current = (await client.query(`SELECT EXISTS (
          SELECT 1 FROM appointments a WHERE a.medical_order_referral_id = r.id
        ) AS in_use FROM medical_order_referrals r
        WHERE id = $1 AND status = 'processing' AND lease_token = $2 FOR UPDATE`, [job.id, job.lease_token])).rows[0];
      if (!current) return;
      if (!current.in_use) {
        // The last appointment replaced this file during recognition. Leave it
        // eligible only if another appointment actually uses it in the future.
        await client.query(`UPDATE medical_order_referrals SET status = 'pending', attempts = 0,
          locked_at = NULL, lease_token = NULL, updated_at = NOW() WHERE id = $1`, [job.id]);
        return;
      }
      // Refresh the dictionary: another worker/reviewer may have added this name.
      const latestDoctors = (await client.query('SELECT id, name FROM referring_doctors ORDER BY id')).rows;
      const resolved = resolveDoctorRecognition(result, latestDoctors, excludedNames);
      let doctorId = resolved.doctorId;
      if (resolved.status === 'matched' && !doctorId) doctorId = (await findOrCreateReferringDoctor(client, resolved.name)).id;
      await client.query(`UPDATE medical_order_referrals SET referring_doctor_id = $2, status = $3,
        observed_name = $4, confidence = $5, suggested_doctor_ids = $6::jsonb, error_code = '',
        lease_token = NULL, updated_at = NOW() WHERE id = $1`,
      [job.id, doctorId, resolved.status, resolved.name.slice(0, 160), result.confidence,
        JSON.stringify(resolved.suggestions.map(doctor => Number(doctor.id)))]);
    });
  } catch (error) {
    // No image, patient data, model response or credentials in logs/errors.
    const code = /^OCR_[A-Z_0-9]+$/.test(error.message) ? error.message : 'OCR_PROCESSING_FAILED';
    await query(`UPDATE medical_order_referrals SET status = CASE WHEN attempts >= 3 THEN 'failed' ELSE 'pending' END,
      error_code = $3, next_attempt_at = NOW() + INTERVAL '5 minutes', lease_token = NULL, updated_at = NOW()
      WHERE id = $1 AND status = 'processing' AND lease_token = $2`, [job.id, job.lease_token, code]);
  }
  return true;
};

let running = false;
export const processPendingMedicalOrderReferrals = async () => {
  if (running) return;
  running = true;
  try {
    for (let i = 0; i < 3; i++) if (!await processNextMedicalOrderReferral()) break;
  } finally { running = false; }
};

// An invoice value is not revenue. Keep paid cancellations until refunded,
// exclude simulations/unpaid reservations, and deduct completed refunds only.
export const referralCollectedAmountSql = (alias = 'a') => `CASE
  WHEN ${alias}.payment_status IN ('approved', 'agreement_api_paid')
    AND NOT (${alias}.payment_provider = 'mercadopago' AND COALESCE(${alias}.payment_detail->>'live_mode', 'true') = 'false')
    THEN GREATEST(0, ${alias}.amount - CASE WHEN ${alias}.refund_status = 'approved'
      THEN COALESCE(${alias}.refund_amount, 0) ELSE 0 END)
  ELSE 0 END`;

export const doctorReferralRowsSql = `SELECT a.id, r.referring_doctor_id,
  to_char(a.appointment_date, 'YYYY-MM-DD') AS appointment_date,
  a.patient_name, s.name AS service_name, a.referral_kind, a.status, a.payment_status,
  COALESCE(NULLIF(a.agreement_name_snapshot, ''), i.agreement_name_snapshot, g.name, '') AS agreement_name,
  ${referralCollectedAmountSql()} AS collected_amount
  FROM appointments a JOIN medical_order_referrals r ON r.id = a.medical_order_referral_id
  JOIN services s ON s.id = a.service_id
  LEFT JOIN patient_intakes i ON i.id = a.patient_intake_id
  LEFT JOIN agreements g ON g.id = COALESCE(a.agreement_id, i.agreement_id)`;

import { one, query, tx } from './db.mjs';
import { readBody, sendJson } from './http.mjs';
import { doctorReferralRowsSql, findOrCreateReferringDoctor } from './referring-doctors.mjs';
import { medicalOrderOcrSettings } from './referring-doctor-recognition.mjs';

const pageOptions = url => {
  const value = Number(url.searchParams.get('page') || 1);
  const size = Number(url.searchParams.get('page_size') || 100);
  const page = Number.isSafeInteger(value) && value > 0 && value < 1_000_000 ? value : 1;
  const pageSize = Number.isInteger(size) ? Math.max(1, Math.min(size, 500)) : 100;
  return { page, pageSize, offset: (page - 1) * pageSize };
};
const sendPage = (response, key, rows, page, extra = {}) => sendJson(response, 200, {
  ...extra, [key]: rows.slice(0, page.pageSize),
  pagination: { page: page.page, page_size: page.pageSize, has_more: rows.length > page.pageSize },
});
const numericDoctor = row => ({ id: Number(row.id), name: row.name,
  consultations: Number(row.consultations || 0), treatments: Number(row.treatments || 0),
  collected_amount: Number(row.collected_amount || 0) });

const referralDetail = async id => {
  const row = await one(`SELECT r.id, r.status, r.observed_name, r.confidence, r.suggested_doctor_ids,
    r.referring_doctor_id, d.name AS doctor_name,
    (SELECT document.id FROM appointment_documents document
      WHERE document.storage_path = r.storage_path AND document.purpose = 'medical_order'
      ORDER BY document.id DESC LIMIT 1) AS document_id,
    (SELECT COUNT(*)::int FROM appointments a WHERE a.medical_order_referral_id = r.id) AS appointment_count
    FROM medical_order_referrals r LEFT JOIN referring_doctors d ON d.id = r.referring_doctor_id WHERE r.id = $1`, [id]);
  if (!row) return null;
  const suggestions = (await query('SELECT id, name FROM referring_doctors WHERE id = ANY($1::bigint[]) ORDER BY name',
    [row.suggested_doctor_ids])).rows;
  return { id: Number(row.id), status: row.status, observed_name: row.observed_name,
    confidence: row.confidence, doctor_id: row.referring_doctor_id ? Number(row.referring_doctor_id) : null,
    doctor_name: row.doctor_name || '', appointment_count: row.appointment_count,
    document_url: row.document_id ? `/api/admin/appointment-documents/${row.document_id}` : '',
    suggestions: suggestions.map(({ id, name }) => ({ id: Number(id), name })) };
};

// Called only after the admin router enforces session, route permission and CSRF.
export const handleReferringDoctorsApi = async (request, response, url, user) => {
  const { pathname } = url;
  if (pathname === '/api/admin/referring-doctors' && request.method === 'GET') {
    const page = pageOptions(url);
    const rows = (await query(`WITH referrals AS (${doctorReferralRowsSql}), totals AS (
      SELECT referring_doctor_id,
        COUNT(*) FILTER (WHERE status = 'confirmed' AND referral_kind = 'consultation') AS consultations,
        COUNT(*) FILTER (WHERE status = 'confirmed' AND referral_kind = 'treatment') AS treatments,
        SUM(collected_amount) AS collected_amount
      FROM referrals GROUP BY referring_doctor_id
    ) SELECT d.*, t.consultations, t.treatments, t.collected_amount FROM referring_doctors d
      LEFT JOIN totals t ON t.referring_doctor_id = d.id ORDER BY d.name, d.id LIMIT $1 OFFSET $2`,
    [page.pageSize + 1, page.offset])).rows.map(numericDoctor);
    const settings = medicalOrderOcrSettings();
    const queue = await one(`SELECT COUNT(*) FILTER (WHERE status IN ('pending', 'processing'))::int AS pending,
      COUNT(*) FILTER (WHERE status IN ('review', 'failed'))::int AS review FROM medical_order_referrals r
      WHERE EXISTS (SELECT 1 FROM appointments a WHERE a.medical_order_referral_id = r.id)`);
    sendPage(response, 'doctors', rows, page, { ocr: { enabled: settings.enabled && Boolean(settings.apiKey), ...queue } });
    return true;
  }
  const referralsMatch = pathname.match(/^\/api\/admin\/referring-doctors\/(\d+)\/referrals$/);
  if (referralsMatch && request.method === 'GET') {
    const doctor = await one('SELECT id, name FROM referring_doctors WHERE id = $1', [referralsMatch[1]]);
    if (!doctor) { sendJson(response, 404, { error: 'Médico no encontrado.' }); return true; }
    const kind = url.searchParams.get('kind') || 'all';
    if (!['all', 'consultation', 'treatment', 'revenue'].includes(kind)) {
      sendJson(response, 422, { error: 'Tipo de detalle inválido.' }); return true;
    }
    const page = pageOptions(url);
    const rows = (await query(`WITH referrals AS (${doctorReferralRowsSql})
      SELECT * FROM referrals WHERE referring_doctor_id = $1
        AND (($2 = 'all') OR ($2 = 'revenue' AND collected_amount > 0)
          OR ($2 IN ('consultation', 'treatment') AND referral_kind = $2 AND status = 'confirmed'))
      ORDER BY appointment_date DESC, id DESC LIMIT $3 OFFSET $4`,
    [doctor.id, kind, page.pageSize + 1, page.offset])).rows.map(row => ({ ...row,
      id: Number(row.id), referring_doctor_id: Number(row.referring_doctor_id), collected_amount: Number(row.collected_amount) }));
    sendPage(response, 'referrals', rows, page, { doctor: { id: Number(doctor.id), name: doctor.name } });
    return true;
  }
  if (pathname === '/api/admin/medical-order-referrals' && request.method === 'GET') {
    const page = pageOptions(url);
    const rows = (await query(`SELECT r.id, r.status, r.observed_name, a.patient_name,
      to_char(a.appointment_date, 'YYYY-MM-DD') AS appointment_date
      FROM medical_order_referrals r JOIN LATERAL (
        SELECT patient_name, appointment_date FROM appointments WHERE medical_order_referral_id = r.id
        ORDER BY appointment_date DESC, id DESC LIMIT 1
      ) a ON TRUE WHERE r.status IN ('review', 'failed')
      ORDER BY r.created_at, r.id LIMIT $1 OFFSET $2`, [page.pageSize + 1, page.offset])).rows
      .map(row => ({ ...row, id: Number(row.id) }));
    sendPage(response, 'referrals', rows, page);
    return true;
  }
  const orderMatch = pathname.match(/^\/api\/admin\/medical-order-referrals\/(\d+)$/);
  if (orderMatch && request.method === 'GET') {
    const referral = await referralDetail(orderMatch[1]);
    sendJson(response, referral ? 200 : 404, referral ? { referral } : { error: 'Receta no encontrada.' });
    return true;
  }
  if (orderMatch && request.method === 'PUT') {
    let payload;
    try { payload = JSON.parse(await readBody(request)); }
    catch { sendJson(response, 400, { error: 'Datos inválidos.' }); return true; }
    if (!payload || typeof payload !== 'object') { sendJson(response, 422, { error: 'Datos inválidos.' }); return true; }
    const result = await tx(async client => {
      const row = (await client.query('SELECT id, referring_doctor_id FROM medical_order_referrals WHERE id = $1 FOR UPDATE', [orderMatch[1]])).rows[0];
      if (!row) return null;
      let doctor = null;
      if (payload.doctor_id != null) {
        const id = Number(payload.doctor_id);
        if (Number.isSafeInteger(id) && id > 0) doctor = (await client.query('SELECT id FROM referring_doctors WHERE id = $1', [id])).rows[0];
        if (!doctor) throw Object.assign(new Error('Médico inválido.'), { statusCode: 422 });
      } else if (payload.name) doctor = await findOrCreateReferringDoctor(client, payload.name);
      else if (payload.unidentified !== true) throw Object.assign(new Error('Seleccioná un médico o indicá que no se identifica.'), { statusCode: 422 });
      await client.query(`UPDATE medical_order_referrals SET referring_doctor_id = $2, status = 'manual',
        reviewed_by = $3, lease_token = NULL, error_code = '', updated_at = NOW() WHERE id = $1`,
      [row.id, doctor?.id || null, user.id]);
      await client.query(`INSERT INTO audit_events (event_type, actor_user_id, detail) VALUES
        ('medical_order.referring_doctor.reviewed', $1, $2::jsonb)`, [user.id, JSON.stringify({
        referral_id: Number(row.id), previous_doctor_id: row.referring_doctor_id ? Number(row.referring_doctor_id) : null,
        doctor_id: doctor ? Number(doctor.id) : null,
      })]);
      return row;
    });
    sendJson(response, result ? 200 : 404, result ? { ok: true } : { error: 'Receta no encontrada.' });
    return true;
  }
  return false;
};

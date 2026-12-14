import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import test from 'node:test';
import pg from 'pg';

const databaseUrl = process.env.TEST_DATABASE_URL;

test('prescriptions identify referring doctors and drive authorized, reconciled admin reports', { skip: !databaseUrl }, async t => {
  assert.match(new URL(databaseUrl).pathname, /test/i);
  const schema = `referring_doctors_${randomBytes(8).toString('hex')}`;
  const database = new pg.Pool({ connectionString: databaseUrl });
  await database.query(`CREATE SCHEMA ${schema}`);
  const isolated = new URL(databaseUrl);
  isolated.searchParams.set('options', `-c search_path=${schema}`);
  process.env.DATABASE_URL = isolated.href;
  process.env.EMAIL_DRY_RUN = 'true';
  process.env.OPENAI_API_KEY = '';
  process.env.BOOTSTRAP_ADMIN_EMAIL = '';
  process.env.BOOTSTRAP_ADMIN_PASSWORD = '';
  process.env.PRIVATE_UPLOAD_ROOT = await mkdtemp(join(tmpdir(), 'reku-referrals-files-'));
  let handler;
  const server = createServer((request, response) => handler(request, response));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  process.env.APP_PUBLIC_URL = base;
  const { initDb, query, one, pool } = await import('../src/db.mjs');
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await pool.end();
    await database.query(`DROP SCHEMA ${schema} CASCADE`);
    await database.end();
    await rm(process.env.PRIVATE_UPLOAD_ROOT, { recursive: true, force: true });
  });
  await initDb();
  await initDb(); // Migration is applied once even across repeated app startup.
  const { handleBookingApi } = await import('../src/booking-api.mjs');
  const { handleAdminApi } = await import('../src/admin-api.mjs');
  const { sendJson } = await import('../src/http.mjs');
  const { createSessionToken } = await import('../src/security.mjs');
  const { saveClinicalDocument, saveIntakeMedicalOrder } = await import('../src/appointment-documents.mjs');
  const { processNextMedicalOrderReferral } = await import('../src/referring-doctors.mjs');
  handler = async (request, response) => {
    const url = new URL(request.url, base);
    if (url.pathname.startsWith('/api/booking/') && await handleBookingApi(request, response, url)) return;
    if (!await handleAdminApi(request, response, url)) sendJson(response, 404, {});
  };
  const professional = await one(`INSERT INTO professionals (name,email) VALUES ('Kinesiólogo de prueba','kine@referrals.test') RETURNING id`);
  const credentials = {};
  for (const role of ['admin', 'user', 'professional']) {
    const user = await one(`INSERT INTO users (name,email,role,password_hash,professional_id) VALUES ($1,$2,$1,'synthetic',$3) RETURNING *`,
      [role, `${role}@referrals.test`, role === 'professional' ? professional.id : null]);
    const session = createSessionToken(user);
    credentials[role] = { Cookie: `reku_admin_session=${session.token}`, Origin: base, 'X-CSRF-Token': session.csrf };
  }
  const api = async (path, { method = 'GET', body, role = 'admin', headers } = {}) => {
    const response = await fetch(base + path, { method,
      headers: headers || { ...credentials[role], 'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, body: await response.json(), headers: response.headers };
  };
  const service = await one(`INSERT INTO services (name,duration_minutes,cost_amount) VALUES ('Consulta de prueba',30,100) RETURNING id`);
  const treatment = await one(`INSERT INTO services (name,duration_minutes,cost_amount,referral_kind) VALUES ('Tratamiento de prueba',30,200,'treatment') RETURNING id`);
  const agreement = await one(`INSERT INTO agreements (name,slug,type) VALUES ('Acuerdo de prueba','referring-test','Pago') RETURNING id`);
  const appointment = async (values = {}) => one(`INSERT INTO appointments
    (service_id,professional_id,appointment_date,start_time,end_time,patient_name,agreement_id,
      agreement_name_snapshot,status,payment_status,amount,payment_provider,refund_status,refund_amount,medical_order_referral_id,payment_detail)
    VALUES ($1,$2,'2027-01-15','12:00','12:30',$3,$4,'Acuerdo original',$5,$6,$7,$8,$9,$10,$11,$12::jsonb) RETURNING *`,
  [values.service_id || service.id, professional.id, values.patient_name || 'Paciente Sintético', agreement.id,
    values.status || 'confirmed', values.payment_status || 'free', values.amount || 0, values.payment_provider || 'manual',
    values.refund_status || 'not_required', values.refund_amount || 0, values.referral_id || null, JSON.stringify(values.payment_detail || {})]);
  const file = { filename: 'receta-sintetica.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\nsynthetic test only\n%%EOF') };
  const document = async (appointmentId, saved = null) => {
    saved ||= await saveClinicalDocument(file, appointmentId);
    await query(`INSERT INTO appointment_documents (appointment_id,kind,purpose,original_name,storage_path,mime_type,size_bytes,uploaded_by)
      VALUES ($1,'file','medical_order',$2,$3,$4,$5,'patient')`,
    [appointmentId, saved.originalName, saved.storagePath, saved.mimeType, saved.sizeBytes]);
    return { saved, job: await one('SELECT * FROM medical_order_referrals WHERE storage_path=$1', [saved.storagePath]) };
  };
  const run = recognize => processNextMedicalOrderReferral({ settings: { enabled: true, apiKey: 'synthetic-key' }, recognize });
  const recognized = name => ({ name, confidence: 'high', is_prescriber: true });
  let firstJob, firstDoctor;

  await t.test('intake and partner documents share one persisted identity across appointments', async () => {
    const intake = await one(`INSERT INTO patient_intakes (nombre,apellido,telefono,email) VALUES ('Paciente','Sintético','11111111','patient@example.test') RETURNING id`);
    const saved = await saveIntakeMedicalOrder(file, intake.id);
    await query(`INSERT INTO patient_intake_medical_orders (patient_intake_id,original_name,storage_path,mime_type,size_bytes)
      VALUES ($1,$2,$3,$4,$5)`, [intake.id, saved.originalName, saved.storagePath, saved.mimeType, saved.sizeBytes]);
    assert.equal(await run(() => { throw new Error('Must not run before a reservation'); }), false);
    const a = await appointment();
    const b = await appointment();
    firstJob = (await document(a.id, saved)).job;
    assert.equal((await document(b.id, saved)).job.id, firstJob.id);
    await run(async () => recognized('Dra. María Duarte'));
    const processed = await one('SELECT * FROM medical_order_referrals WHERE id=$1', [firstJob.id]);
    assert.equal(processed.status, 'matched');
    firstDoctor = processed.referring_doctor_id;
    assert.equal((await one('SELECT name FROM referring_doctors WHERE id=$1', [firstDoctor])).name, 'María Duarte');
    assert.equal((await query('SELECT id FROM appointments WHERE medical_order_referral_id=$1', [firstJob.id])).rowCount, 2);
    assert.equal(await run(async () => { throw new Error('duplicate OCR'); }), false);
    const list = await api('/api/admin/appointments');
    assert.equal(list.status, 200);
    assert.equal(list.body.appointments.find(row => row.id === Number(a.id)).referring_doctor_name, 'María Duarte');
  });

  await t.test('dictionary resolves OCR doubt but ambiguous names wait for manual review', async () => {
    const a = await appointment();
    const { job } = await document(a.id);
    let calls = 0;
    await run(async (_file, options) => {
      calls++;
      if (!options.candidates) return { ...recognized('Maria Duarle'), confidence: 'medium' };
      assert.equal(options.candidates[0].name, 'María Duarte');
      return recognized('María Duarte');
    });
    assert.equal(calls, 2);
    assert.equal((await one('SELECT referring_doctor_id FROM medical_order_referrals WHERE id=$1', [job.id])).referring_doctor_id, firstDoctor);
    const b = await appointment();
    const uncertain = (await document(b.id)).job;
    await run(async () => ({ ...recognized('Nombre Ilegible'), confidence: 'low' }));
    assert.equal((await one('SELECT status FROM medical_order_referrals WHERE id=$1', [uncertain.id])).status, 'review');
    const reviews = await api('/api/admin/medical-order-referrals');
    assert.ok(reviews.body.referrals.some(row => row.id === Number(uncertain.id)));
    assert.equal((await api(`/api/admin/medical-order-referrals/${uncertain.id}`, { method: 'PUT', body: { name: 'Dr. Pérez, José' } })).status, 200);
    const manual = await one('SELECT * FROM medical_order_referrals WHERE id=$1', [uncertain.id]);
    assert.equal(manual.status, 'manual');
    assert.ok(manual.reviewed_by);
    const detail = await api(`/api/admin/medical-order-referrals/${uncertain.id}`);
    assert.equal(detail.body.referral.doctor_name, 'Pérez, José');
    assert.ok(detail.body.referral.document_url);
    assert.ok(!JSON.stringify(detail.body).includes('storage_path'));
    assert.equal((await api(`/api/admin/medical-order-referrals/${uncertain.id}`, { method: 'PUT', body: { name: 'X' } })).status, 422);
  });

  await t.test('manual corrections win races with OCR and update every appointment sharing a recipe', async () => {
    const a = await appointment();
    const { job } = await document(a.id);
    await run(async () => {
      assert.equal((await api(`/api/admin/medical-order-referrals/${job.id}`, { method: 'PUT', body: { doctor_id: firstDoctor } })).status, 200);
      return recognized('Otro Médico');
    });
    assert.equal((await one('SELECT * FROM medical_order_referrals WHERE id=$1', [job.id])).status, 'manual');
    assert.equal((await one("SELECT COUNT(*)::int AS n FROM referring_doctors WHERE name='Otro Médico'")).n, 0);
    assert.equal((await api(`/api/admin/medical-order-referrals/${firstJob.id}`, { method: 'PUT', body: { name: 'José Pérez' } })).status, 200);
    const doctor = await one("SELECT * FROM referring_doctors WHERE normalized_name='jose perez'");
    assert.equal((await one('SELECT referring_doctor_id FROM medical_order_referrals WHERE id=$1', [firstJob.id])).referring_doctor_id, doctor.id);
    const list = await api('/api/admin/appointments');
    assert.equal(list.body.appointments.filter(row => row.medical_order_referral_id === Number(firstJob.id) && row.referring_doctor_name === doctor.name).length, 2);
    assert.equal((await one("SELECT COUNT(*)::int AS n FROM referring_doctors WHERE normalized_name='jose perez'")).n, 1);
  });

  await t.test('OCR failures retry with a bounded count, remain reviewable, and do not affect the reservation', async () => {
    const a = await appointment();
    const { job } = await document(a.id);
    for (let i = 0; i < 3; i++) {
      await query('UPDATE medical_order_referrals SET next_attempt_at=NOW() WHERE id=$1', [job.id]);
      assert.equal(await run(async () => { throw new Error('sensitive provider body'); }), true);
    }
    const failed = await one('SELECT * FROM medical_order_referrals WHERE id=$1', [job.id]);
    assert.equal(failed.status, 'failed');
    assert.equal(failed.error_code, 'OCR_PROCESSING_FAILED');
    assert.equal(failed.attempts, 3);
    assert.equal((await one('SELECT status FROM appointments WHERE id=$1', [a.id])).status, 'confirmed');
    assert.equal((await api(`/api/admin/medical-order-referrals/${job.id}`, { method: 'PUT', body: { unidentified: true } })).status, 200);
    assert.equal((await one('SELECT referring_doctor_id FROM medical_order_referrals WHERE id=$1', [job.id])).referring_doctor_id, null);
  });

  await t.test('totals and details reconcile payments, refunds, cancellations, agreement payments and simulated payments', async () => {
    const seed = await appointment({ patient_name: 'Semilla Métricas' });
    const { job } = await document(seed.id);
    await run(async () => recognized('Carolina Métricas'));
    await query("UPDATE appointments SET status='cancelled' WHERE id=$1", [seed.id]);
    const metricsDoctor = (await one('SELECT referring_doctor_id FROM medical_order_referrals WHERE id=$1', [job.id])).referring_doctor_id;
    for (const values of [
      { payment_status: 'approved', amount: 100, refund_status: 'approved', refund_amount: 20 },
      { status: 'pending_payment', payment_status: 'pending', amount: 50 },
      { service_id: treatment.id, payment_status: 'agreement_api_paid', amount: 200 },
      { status: 'cancelled', payment_status: 'approved', amount: 100 },
      { status: 'cancelled', payment_status: 'refunded', amount: 100, refund_status: 'approved', refund_amount: 100 },
      { payment_status: 'paid_simulated', amount: 9000 },
      { service_id: treatment.id, payment_status: 'nomina', amount: 0 },
      { status: 'payment_reversed', payment_status: 'charged_back', amount: 100 },
      { payment_status: 'approved', amount: 10000, payment_provider: 'mercadopago', payment_detail: { live_mode: false } },
    ]) await appointment({ ...values, referral_id: job.id });
    const response = await api('/api/admin/referring-doctors');
    const totals = response.body.doctors.find(d => d.id === Number(metricsDoctor));
    assert.equal(totals.consultations, 3);
    assert.equal(totals.treatments, 2);
    assert.equal(totals.collected_amount, 380);
    for (const [kind, count] of [['consultation', 3], ['treatment', 2], ['revenue', 3]]) {
      const detail = await api(`/api/admin/referring-doctors/${metricsDoctor}/referrals?kind=${kind}`);
      assert.equal(detail.status, 200);
      assert.equal(detail.body.referrals.length, count);
      for (const row of detail.body.referrals) {
        assert.equal(row.appointment_date, '2027-01-15');
        assert.equal(row.agreement_name, 'Acuerdo original');
        assert.ok(row.patient_name && row.service_name);
      }
      if (kind === 'revenue') assert.equal(detail.body.referrals.reduce((sum, row) => sum + row.collected_amount, 0), totals.collected_amount);
    }
    const page1 = await api(`/api/admin/referring-doctors/${metricsDoctor}/referrals?kind=consultation&page_size=2`);
    const page2 = await api(`/api/admin/referring-doctors/${metricsDoctor}/referrals?kind=consultation&page_size=2&page=2`);
    assert.equal(page1.body.pagination.has_more, true);
    assert.equal(page2.body.pagination.has_more, false);
    assert.equal(new Set([...page1.body.referrals, ...page2.body.referrals].map(row => row.id)).size, 3);
    assert.equal((await api(`/api/admin/referring-doctors/${metricsDoctor}/referrals?kind=invalid`)).status, 422);
  });

  await t.test('service classification is validated and snapshotted without changing existing reservations', async () => {
    const before = await appointment();
    const fields = { name: 'Consulta de prueba', duration_minutes: 30, cost_amount: 100, referral_kind: 'treatment' };
    const saved = await api(`/api/admin/services/${service.id}`, { method: 'PUT', body: fields });
    assert.equal(saved.status, 200);
    assert.equal(saved.body.service.referral_kind, 'treatment');
    assert.equal((await appointment()).referral_kind, 'treatment');
    assert.equal((await one('SELECT referral_kind FROM appointments WHERE id=$1', [before.id])).referral_kind, 'consultation');
    assert.equal((await api(`/api/admin/services/${service.id}`, { method: 'PUT', body: { ...fields, referral_kind: 'invalid' } })).status, 422);
    delete fields.referral_kind;
    assert.equal((await api(`/api/admin/services/${service.id}`, { method: 'PUT', body: fields })).body.service.referral_kind, 'treatment');
  });

  await t.test('new endpoints enforce authentication, least privilege, CSRF and private responses', async () => {
    for (const path of ['/api/admin/referring-doctors', '/api/admin/medical-order-referrals',
      `/api/admin/referring-doctors/${firstDoctor}/referrals`, `/api/admin/medical-order-referrals/${firstJob.id}`]) {
      assert.equal((await api(path, { headers: {} })).status, 401);
      assert.equal((await api(path, { role: 'professional' })).status, 403);
      const read = await api(path, { role: 'user' });
      assert.equal(read.status, 200);
      assert.match(read.headers.get('cache-control'), /no-store/);
    }
    const path = `/api/admin/medical-order-referrals/${firstJob.id}`;
    assert.equal((await api(path, { method: 'PUT', role: 'user', body: { unidentified: true } })).status, 403);
    assert.equal((await api(path, { method: 'PUT', body: { unidentified: true }, headers: { Cookie: credentials.admin.Cookie, Origin: base } })).status, 403);
    assert.equal((await api(path, { method: 'PUT', body: { doctor_id: 99999999 } })).status, 422);
    assert.equal((await api('/api/admin/medical-order-referrals/99999999')).status, 404);
  });

  await t.test('the waiting room attributes only the latest valid prescription to this appointment', async () => {
    const { createPatientAppointmentAccessLink, exchangePatientAppointmentAccessLink, patientAppointmentSessionCookie } =
      await import('../src/patient-appointment-links.mjs');
    const a = await appointment({ payment_status: 'approved', amount: 300 });
    await query("UPDATE appointments SET patient_email='patient@example.test' WHERE id=$1", [a.id]);
    const link = await createPatientAppointmentAccessLink({ appointmentId: a.id });
    const session = await exchangePatientAppointmentAccessLink(link.token);
    const headers = { Origin: base, Cookie: patientAppointmentSessionCookie(session.token).split(';')[0] };
    const url = base + '/api/booking/manage/medical-order';
    const upload = (bytes = file.buffer, options = headers) => {
      const data = new FormData();
      data.set('medical_order', new Blob([bytes], { type: 'application/pdf' }), 'receta.pdf');
      return fetch(url, { method: 'PUT', headers: options, body: data });
    };
    const current = () => one(`SELECT medical_order_referral_id AS id, r.status, d.name FROM appointments a
      LEFT JOIN medical_order_referrals r ON r.id=a.medical_order_referral_id
      LEFT JOIN referring_doctors d ON d.id=r.referring_doctor_id WHERE a.id=$1`, [a.id]);
    assert.equal((await upload(file.buffer, { Origin: base })).status, 401);
    assert.equal((await upload(file.buffer, { Cookie: headers.Cookie })).status, 403);
    assert.equal((await current()).id, null);
    assert.equal((await upload()).status, 201);
    assert.equal((await current()).status, 'pending');
    await run(async () => recognized('Alba Vallejos'));
    assert.equal((await current()).name, 'Alba Vallejos');
    assert.equal((await upload('invalid')).status, 415);
    assert.equal((await current()).name, 'Alba Vallejos');

    const originalReferral = (await current()).id;
    const original = await one("SELECT * FROM appointment_documents WHERE appointment_id=$1", [a.id]);
    const other = await appointment();
    await document(other.id, { storagePath: original.storage_path, mimeType: original.mime_type,
      sizeBytes: original.size_bytes, originalName: original.original_name });
    await query("INSERT INTO appointment_documents (appointment_id,kind,external_url) VALUES ($1,'link','https://example.test/estudio')", [a.id]);
    await query('UPDATE appointments SET medical_order_required=true WHERE id=$1', [a.id]);
    const replacement = await upload();
    assert.equal(replacement.status, 201);
    assert.equal((await replacement.json()).documents[0].can_delete, false);
    assert.equal((await current()).name, null);
    assert.deepEqual(await readFile(join(process.env.PRIVATE_UPLOAD_ROOT, original.storage_path)), file.buffer);

    // Finish the older OCR after a newer upload and recognition have succeeded.
    let latest;
    await run(async () => {
      latest = (await (await upload()).json()).documents[0];
      await run(async () => recognized('Tomás Medina'));
      return recognized('Lucas Pereyra');
    });
    assert.equal((await current()).name, 'Tomás Medina');
    assert.equal((await one("SELECT count(*)::int AS n FROM referring_doctors WHERE name='Lucas Pereyra'")).n, 0);
    const rows = (await api('/api/admin/referring-doctors')).body.doctors;
    assert.equal(rows.find(d => d.name === 'Tomás Medina').collected_amount, 300);
    assert.equal(rows.find(d => d.name === 'Alba Vallejos').collected_amount, 0);
    assert.equal((await one('SELECT medical_order_referral_id FROM appointments WHERE id=$1', [other.id])).medical_order_referral_id, originalReferral);
    const documents = (await (await fetch(base + '/api/booking/manage/appointment', { headers })).json()).appointment.documents;
    assert.equal(documents.length, 2);
    assert.deepEqual(documents.filter(d => d.purpose === 'medical_order').map(d => d.id), [latest.id]);
    assert.equal((await fetch(base + latest.url, { method: 'DELETE', headers })).status, 404);
    await query('UPDATE appointments SET medical_order_required=false WHERE id=$1', [a.id]);
    assert.equal((await fetch(base + latest.url, { method: 'DELETE', headers })).status, 200);
    assert.equal((await current()).id, null);
    const concurrent = await Promise.all([upload(), upload()]);
    assert.ok(concurrent.every(result => result.status === 201));
    const active = await query(`SELECT d.id, r.id AS referral_id FROM appointment_documents d
      JOIN medical_order_referrals r USING (storage_path) WHERE d.appointment_id=$1 AND d.purpose='medical_order'`, [a.id]);
    assert.equal(active.rowCount, 1);
    assert.equal(active.rows[0].referral_id, (await current()).id);
  });

  await t.test('upgrade backfills old prescriptions, deduplicates shared files and classifies direct treatments', async () => {
    const client = await database.connect();
    try {
      await client.query('BEGIN');
      const legacy = `${schema}_legacy`;
      await client.query(`CREATE SCHEMA ${legacy}`);
      for (const table of ['users', 'services', 'agreements', 'appointments', 'patient_intakes', 'patient_intake_medical_orders', 'appointment_documents']) {
        await client.query(`CREATE TABLE ${legacy}.${table} (LIKE ${schema}.${table} INCLUDING ALL)`);
        await client.query(`INSERT INTO ${legacy}.${table} SELECT * FROM ${schema}.${table}`);
      }
      await client.query(`SET LOCAL search_path = ${legacy}`);
      await client.query('ALTER TABLE appointments DROP COLUMN medical_order_referral_id, DROP COLUMN referral_kind');
      await client.query('ALTER TABLE services DROP COLUMN referral_kind');
      await client.query('UPDATE agreements SET direct_treatment=TRUE, treatment_service_id=$1 WHERE id=$2', [treatment.id, agreement.id]);
      const migration = await readFile(new URL('../migrations/032_referring_doctors.sql', import.meta.url), 'utf8');
      await client.query(migration);
      const expected = await client.query(`SELECT COUNT(*)::int AS n FROM (
        SELECT storage_path FROM patient_intake_medical_orders UNION
        SELECT storage_path FROM appointment_documents WHERE purpose='medical_order' AND kind='file'
      ) paths`);
      assert.equal((await client.query('SELECT COUNT(*)::int AS n FROM medical_order_referrals')).rows[0].n, expected.rows[0].n);
      assert.equal((await client.query(`SELECT COUNT(*)::int AS n FROM appointments a
        WHERE a.medical_order_referral_id IS NULL AND EXISTS
          (SELECT 1 FROM appointment_documents d WHERE d.appointment_id=a.id AND d.purpose='medical_order')`)).rows[0].n, 0);
      assert.equal((await client.query("SELECT COUNT(*)::int AS n FROM medical_order_referrals WHERE status <> 'pending'")).rows[0].n, 0);
      assert.equal((await client.query('SELECT referral_kind FROM services WHERE id=$1', [treatment.id])).rows[0].referral_kind, 'treatment');
      assert.equal((await client.query("SELECT COUNT(*)::int AS n FROM appointments WHERE service_id=$1 AND referral_kind <> 'treatment'", [treatment.id])).rows[0].n, 0);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
});

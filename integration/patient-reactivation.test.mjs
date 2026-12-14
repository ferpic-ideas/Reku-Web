import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import { reactivatePatientForConfirmedAppointment as reactivate } from '../src/patient-reactivation.mjs';

const databaseUrl = process.env.TEST_DATABASE_URL;
test('booking reactivation preserves identity and is atomic and idempotent', { skip: !databaseUrl }, async () => {
  assert.match(new URL(databaseUrl).pathname, /test/i);
  const schema = `patient_reactivation_${randomBytes(8).toString('hex')}`;
  const admin = new pg.Pool({ connectionString: databaseUrl });
  await admin.query(`CREATE SCHEMA ${schema}`);
  const pool = new pg.Pool({ connectionString: databaseUrl, options: `-c search_path=${schema}` });
  const client = await pool.connect();
  try {
    await client.query(`
      CREATE TABLE patients (id BIGINT PRIMARY KEY, email_normalized TEXT UNIQUE,
        full_name TEXT, phone TEXT, active BOOLEAN NOT NULL, updated_at TIMESTAMPTZ);
      CREATE TABLE appointments (id BIGINT PRIMARY KEY, patient_id BIGINT REFERENCES patients(id),
        patient_email TEXT, status TEXT, updated_at TIMESTAMPTZ);
      CREATE TABLE audit_events (event_type TEXT, detail JSONB);
      INSERT INTO patients VALUES (6, 'patient@example.test', 'Original', '123', false, NOW()),
        (7, 'other@example.test', 'Other', '456', false, NOW());
      INSERT INTO appointments VALUES (10, NULL, ' PATIENT@example.test ', 'confirmed', NOW()),
        (11, 6, 'other@example.test', 'confirmed', NOW()),
        (12, NULL, 'unknown@example.test', 'confirmed', NOW());
    `);
    const appointment = async id => (await client.query('SELECT * FROM appointments WHERE id=$1', [id])).rows[0];
    await client.query('BEGIN');
    assert.equal((await reactivate(client, await appointment(10))).patient_id, '6');
    await client.query('ROLLBACK');
    assert.equal((await client.query('SELECT active FROM patients WHERE id=6')).rows[0].active, false);
    assert.equal((await appointment(10)).patient_id, null);
    assert.equal((await client.query('SELECT * FROM audit_events')).rowCount, 0);

    await client.query('BEGIN');
    await reactivate(client, await appointment(10));
    await reactivate(client, await appointment(10));
    await reactivate(client, await appointment(11));
    await reactivate(client, await appointment(12));
    await client.query('COMMIT');
    const patients = (await client.query('SELECT * FROM patients ORDER BY id')).rows;
    assert.equal(patients.length, 2);
    assert.equal(patients[0].active, true);
    assert.equal(patients[0].full_name, 'Original');
    assert.equal(patients[0].phone, '123');
    assert.equal(patients[1].active, false, 'linked ID takes precedence over email');
    assert.equal((await appointment(10)).patient_id, '6');
    assert.equal((await appointment(12)).patient_id, null);
    assert.equal((await client.query('SELECT * FROM audit_events')).rowCount, 1);
  } finally {
    await client.query('ROLLBACK');
    client.release();
    await pool.end();
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.end();
  }
});

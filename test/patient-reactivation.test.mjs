import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import { reactivatePatientForConfirmedAppointment } from '../src/patient-reactivation.mjs';

test('confirmed booking reuses and reactivates a patient without overwriting personal data', async () => {
  const calls = [];
  const client = { query: async (sql, params) => {
    calls.push({ sql, params });
    return { rows: calls.length === 1 ? [{ id: '6', active: false }] : [] };
  } };
  const result = await reactivatePatientForConfirmedAppointment(client, { id: 52, status: 'confirmed', patient_id: null, patient_email: ' Returning@Example.test ' });
  assert.equal(result.patient_id, '6');
  assert.equal(calls.length, 4);
  assert.match(calls[0].sql, /email_normalized = NULLIF\(lower\(trim\(\$2\)\), ''\)/);
  assert.match(calls[1].sql, /SET active = TRUE/);
  assert.deepEqual(JSON.parse(calls[2].params[0]), { patient_id: 6, appointment_id: 52 });
  assert.match(calls[3].sql, /UPDATE appointments SET patient_id/);
  assert.doesNotMatch(calls.map(call => call.sql).join('\n'), /INSERT INTO patients|SET full_name|SET email|SET phone/);
});

test('pending or cancelled bookings do not reactivate patients', async () => {
  for (const status of ['pending_payment', 'cancelled', 'payment_failed']) {
    const appointment = { id: 1, status };
    assert.equal(await reactivatePatientForConfirmedAppointment({ query: () => assert.fail('No DB changes expected') }, appointment), appointment);
  }
});

test('unknown patients are not fabricated; active linked patients require no writes', async () => {
  for (const rows of [[], [{ id: '6', active: true }]]) {
    let calls = 0;
    const result = await reactivatePatientForConfirmedAppointment({ query: async () => { calls++; return { rows }; } }, { id: 1, status: 'confirmed', patient_id: '6' });
    assert.equal(calls, 1);
    assert.equal(result.patient_id, '6');
  }
});

test('payment confirmation reactivates once, not on duplicate approvals or cancelled bookings', async () => {
  const source = await readFile(new URL('../src/mercado-pago.mjs', import.meta.url), 'utf8');
  const handler = source.match(/export const updateAppointmentFromMercadoPagoPayment = [\s\S]+?^};/m)[0].replace('export ', '');
  for (const [before, after, expected] of [['pending_payment', 'confirmed', 1], ['confirmed', 'confirmed', 0], ['cancelled', 'cancelled', 0]]) {
    let reactivations = 0;
    let calls = 0;
    const context = {
      appointmentIdFromExternalReference: () => 1,
      validateMercadoPagoPaymentForAppointment: () => {}, summarizePayment: () => ({}), appointmentStatusFromPayment: () => 'confirmed',
      tx: async callback => callback({ query: async sql => {
        calls++;
        if (calls === 1) { assert.match(sql, /FOR UPDATE/); return { rows: [{ id: 1, status: before }] }; }
        return { rows: [{ id: 1, status: after, refund_status: 'approved' }] };
      } }),
      reactivatePatientForConfirmedAppointment: async (_client, appointment) => { reactivations++; return appointment; },
    };
    vm.runInNewContext(`${handler}\nglobalThis.update = updateAppointmentFromMercadoPagoPayment;`, context);
    await context.update({ id: 123, status: 'approved' });
    assert.equal(reactivations, expected);
  }
});

// Called inside the transaction that confirms a new booking. The appointment
// may come from an unverified intake: reuse identity, never overwrite its data.
export async function reactivatePatientForConfirmedAppointment(client, appointment) {
  if (appointment.status !== 'confirmed') return appointment;
  const patient = await client.query(`
    SELECT id, active FROM patients
    WHERE ($1::bigint IS NOT NULL AND id = $1)
      OR ($1::bigint IS NULL AND email_normalized = NULLIF(lower(trim($2)), ''))
    FOR UPDATE
  `, [appointment.patient_id || null, appointment.patient_email || '']);
  const existing = patient.rows[0];
  if (!existing) return appointment;
  if (!existing.active) {
    await client.query('UPDATE patients SET active = TRUE, updated_at = NOW() WHERE id = $1', [existing.id]);
    await client.query(`INSERT INTO audit_events (event_type, detail)
      VALUES ('patients.reactivated_by_booking', $1::jsonb)`, [JSON.stringify({
      patient_id: Number(existing.id), appointment_id: Number(appointment.id),
    })]);
  }
  if (!appointment.patient_id) {
    await client.query('UPDATE appointments SET patient_id = $2, updated_at = NOW() WHERE id = $1', [appointment.id, existing.id]);
  }
  return { ...appointment, patient_id: existing.id };
}

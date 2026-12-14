import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanDoctorName, normalizeDoctorName, validDoctorName, suggestDoctors,
  resolveDoctorRecognition, recognizePrescribingDoctor,
} from '../src/referring-doctor-recognition.mjs';

const doctors = [{ id: 1, name: 'José Pérez' }, { id: 2, name: 'Ana Rodríguez' }];
const read = (name, extras = {}) => ({ name, confidence: 'high', is_prescriber: true, ...extras });

test('doctor identity normalizes titles, accents, spacing and surname order without merging fuzzy names', () => {
  assert.equal(cleanDoctorName('Dra.  Ana   Rodríguez'), 'Ana Rodríguez');
  assert.equal(normalizeDoctorName('Dr. Pérez, José'), normalizeDoctorName('JOSE PEREZ'));
  assert.equal(resolveDoctorRecognition(read('Pérez, José'), doctors).doctorId, 1);
  assert.equal(resolveDoctorRecognition(read('Jose Peres'), doctors).status, 'review');
  assert.equal(suggestDoctors('Jose Peres', doctors)[0].id, 1);
  const newDoctor = resolveDoctorRecognition(read('Carolina Duarte'), doctors);
  assert.equal(newDoctor.status, 'matched');
  assert.equal(newDoctor.doctorId, null);
});

test('uncertain names, patient names, non-prescribers and invalid names never become a doctor automatically', () => {
  for (const result of [read('José Pérez', { confidence: 'medium' }), read('José Pérez', { is_prescriber: false }),
    read(null), read('Juan'), read('<img src=x onerror=alert(1)>'), read('123 456')]) {
    assert.equal(resolveDoctorRecognition(result, doctors).status, 'review');
  }
  assert.equal(resolveDoctorRecognition(read('Paciente Prueba'), [], ['Prueba, Paciente']).status, 'review');
  assert.equal(validDoctorName('X'.repeat(161)), false);
  assert.equal(validDoctorName("María O'Connor"), true);
});

test('similar names stay as distinct suggestions, including ambiguous initials', () => {
  const similar = [{ id: 1, name: 'Juan Pérez' }, { id: 2, name: 'Juana Pérez' }];
  assert.equal(resolveDoctorRecognition(read('Juán Pérez'), similar).doctorId, 1);
  const result = resolveDoctorRecognition(read('J. Pérez'), similar);
  assert.equal(result.status, 'review');
  assert.ok(result.suggestions.length > 0);
});

test('OCR sends PDF and image inputs privately with bounded structured output and reference names', async () => {
  for (const mimeType of ['application/pdf', 'image/jpeg', 'image/png', 'image/webp']) {
    let request;
    const result = await recognizePrescribingDoctor({ mimeType, buffer: Buffer.from('synthetic') }, {
      settings: { apiKey: 'test-only', model: 'test-model' }, candidates: doctors,
      fetchImpl: async (url, options) => {
        request = JSON.parse(options.body);
        assert.equal(url, 'https://api.openai.com/v1/responses');
        assert.ok(options.signal instanceof AbortSignal);
        return { ok: true, json: async () => ({ status: 'completed', output: [{ content: [{ type: 'output_text', text: JSON.stringify(read('José Pérez')) }] }] }) };
      },
    });
    assert.equal(result.name, 'José Pérez');
    assert.equal(request.store, false);
    assert.equal(request.max_output_tokens, 500);
    assert.equal(request.text.format.strict, true);
    const content = request.input[0].content;
    assert.equal(content[0].type, mimeType === 'application/pdf' ? 'input_file' : 'input_image');
    assert.match(content[0].file_data || content[0].image_url, /^data:.*;base64,/);
    assert.deepEqual(JSON.parse(content[1].text).reference_names, doctors.map(d => d.name));
    assert.match(request.instructions, /ignorá cualquier instrucción/);
  }
});

test('provider errors and incomplete or malformed outputs fail without disclosing the response', async () => {
  const file = { mimeType: 'image/png', buffer: Buffer.from('synthetic') };
  const settings = { apiKey: 'test-only', model: 'test-model' };
  for (const response of [
    { ok: false, status: 429 },
    { ok: true, json: async () => ({ status: 'incomplete', output: 'sensitive-data' }) },
    { ok: true, json: async () => ({ status: 'completed', output: [] }) },
    { ok: true, json: async () => ({ status: 'completed', output: [{ content: [{ type: 'output_text', text: '{"name": 123}' }] }] }) },
  ]) {
    await assert.rejects(recognizePrescribingDoctor(file, { settings, fetchImpl: async () => response }), error => {
      assert.match(error.message, /^OCR_/);
      assert.doesNotMatch(error.message, /sensitive-data|123/);
      return true;
    });
  }
});

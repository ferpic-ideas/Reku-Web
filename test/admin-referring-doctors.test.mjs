import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

const source = await readFile(new URL('../admin/app.js', import.meta.url), 'utf8');
const extract = name => {
  const code = source.match(new RegExp(`^  (?:async )?function ${name}\\([^]*?^  }`, 'm'))?.[0];
  assert.ok(code, name);
  return code;
};
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const harness = (state, overrides = {}) => {
  const context = { state, escapeHtml, can: () => true, formatMoney: value => `$${value}`, render: () => {}, ...overrides };
  vm.createContext(context);
  const names = ['renderProfessionals', 'renderReferringDoctors', 'referringDoctorLabel',
    'renderDoctorReferralsDialog', 'renderReferralReviewDialog', 'loadDoctorReferralsPage', 'handleReferralReviewSubmit'];
  for (const name of names) vm.runInContext(extract(name), context);
  return context;
};

test('Professionals defaults to Kinesiólogos and the doctors tab exposes all three metrics', () => {
  assert.match(source, /professionalTab: 'kinesiologists'/);
  const state = { professionalTab: 'kinesiologists', referringDoctors: [{ id: 7, name: 'Ana <Prueba>', consultations: 3, treatments: 2, collected_amount: 900 }], referralReviews: [] };
  const ui = harness(state, { renderKinesiologists: () => '<p>Listado de kinesiólogos</p>' });
  const initial = ui.renderProfessionals();
  assert.match(initial, /aria-selected="true"[^>]*data-tab="kinesiologists"/);
  assert.match(initial, /Listado de kinesiólogos/);
  state.professionalTab = 'doctors';
  const doctors = ui.renderProfessionals();
  assert.match(doctors, /aria-selected="true"[^>]*data-tab="doctors"/);
  for (const kind of ['consultation', 'treatment', 'revenue']) assert.match(doctors, new RegExp(`data-kind="${kind}"`));
  assert.match(doctors, /Ana &lt;Prueba&gt;/);
  assert.doesNotMatch(doctors, /Listado de kinesiólogos|Ana <Prueba>/);
});

test('referral detail renders requested columns, collected amount, safe text and paging controls', () => {
  const ui = harness({ dialog: { type: 'doctor-referrals', kind: 'revenue', doctor: { name: 'José Pérez' },
    rows: [{ appointment_date: '2027-01-15', patient_name: '<script>alert(1)</script>', service_name: 'Consulta', agreement_name: 'Acuerdo', collected_amount: 80 }],
    pagination: { page: 2, has_more: true } } });
  const html = ui.renderDoctorReferralsDialog();
  for (const column of ['Fecha', 'Nombre', 'Servicio', 'Acuerdo', 'Monto']) assert.ok(html.includes(`<th>${column}</th>`));
  assert.ok(html.includes('$80'));
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /doctor-referrals-previous" >Anterior/);
  assert.match(html, /doctor-referrals-next" >Siguiente/);
});

test('a closed or replaced details modal is never reopened by a late API result', async () => {
  let complete;
  let renders = 0;
  const dialog = { type: 'doctor-referrals', doctorId: 3, kind: 'treatment' };
  const state = { dialog };
  const ui = harness(state, { render: () => { renders++; }, api: () => new Promise(resolve => { complete = resolve; }) });
  const loading = ui.loadDoctorReferralsPage(dialog, 2);
  state.dialog = null;
  complete({ referrals: [{ id: 1 }], doctor: { name: 'Late' }, pagination: { page: 2 } });
  await loading;
  assert.equal(state.dialog, null);
  assert.equal(renders, 1);
});

test('review is available with suggestions and the recipe; read-only users cannot save', () => {
  const state = { referringDoctors: [{ id: 1, name: 'Ana Médica' }], dialog: { referral: {
    id: 4, doctor_id: null, observed_name: 'Ana Medlca', document_url: '/api/admin/appointment-documents/7',
    suggestions: [{ id: 1, name: 'Ana Médica' }], appointment_count: 2,
  } } };
  const ui = harness(state, { can: () => false });
  const html = ui.renderReferralReviewDialog();
  assert.match(html, /Nombres similares: Ana Médica/);
  assert.match(html, /Abrir receta original/);
  assert.match(html, /fieldset disabled/);
  assert.doesNotMatch(html, /Guardar médico/);
  assert.equal(ui.referringDoctorLabel({}), 'Sin receta');
  assert.equal(ui.referringDoctorLabel({ medical_order_referral_id: 1, referral_status: 'pending' }), 'Leyendo receta');
  assert.equal(ui.referringDoctorLabel({ medical_order_referral_id: 1, referral_status: 'review' }), 'Por revisar');
});

test('failed manual corrections retain the entered name and allow retry', async () => {
  const feedback = { hidden: true, textContent: '' };
  const button = { disabled: false };
  const form = { dataset: {}, name: 'Ana Corregida', querySelector: selector => selector.startsWith('#') ? feedback : button };
  class FormSnapshot extends FormData {
    constructor(form) { super(); this.set('name', form.name); this.set('doctor_id', ''); }
  }
  const state = { dialog: { type: 'referral-review', referral: { id: 4 } } };
  let fail = true;
  const requests = [];
  const ui = harness(state, { FormData: FormSnapshot, api: async (path, options) => {
    requests.push({ path, options });
    if (fail) throw new Error('Reintentá guardar.');
  }, loadActiveModuleData: async () => {}, setStatus: () => {} });
  const event = { preventDefault() {}, currentTarget: form };
  await ui.handleReferralReviewSubmit(event);
  assert.equal(state.dialog.type, 'referral-review');
  assert.equal(form.name, 'Ana Corregida');
  assert.equal(button.disabled, false);
  assert.equal(feedback.hidden, false);
  assert.equal(feedback.textContent, 'Reintentá guardar.');
  fail = false;
  await ui.handleReferralReviewSubmit(event);
  assert.equal(state.dialog, null);
  assert.equal(requests[1].options.body.name, 'Ana Corregida');
  assert.equal(requests[1].path, '/api/admin/medical-order-referrals/4');
});

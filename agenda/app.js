(() => {
  const app = document.getElementById('booking-app');
  const urlParams = new URLSearchParams(window.location.search);
  const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ''));
  const initialToken = urlParams.get('token') || hashParams.get('token') || '';
  const verificationToken = hashParams.get('verify') || '';
  const managementToken = hashParams.get('manage') || '';
  const calendarRequested = hashParams.get('calendar') === '1';
  const meetLobbyRequested = urlParams.get('view') === 'videollamada';
  const managementMode = Boolean(managementToken || urlParams.get('manage') === '1');
  const formSlug = urlParams.get('form') || '';
  const agreementHostPrefix = (() => {
    const hostname = String(window.location.hostname || '').toLowerCase();
    const match = hostname.match(/^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\.reku\.io$/);
    return match && match[1] !== 'www' ? match[1] : '';
  })();
  const returnAppointmentId = urlParams.get('appointment_id') || '';
  const returnPaymentId = urlParams.get('payment_id') || urlParams.get('collection_id') || '';
  const paymentReturnToken = urlParams.get('payment_return_token') || '';
  const returnResult = urlParams.get('mp_return') || '';
  const state = {
    step: managementMode ? (meetLobbyRequested ? 9 : 8) : verificationToken ? 7 : initialToken ? 2 : 1,
    loading: true,
    error: '',
    formSlug,
    intakeErrors: {},
    intakeMedicalOrder: null,
    intakeValues: {
      nombre: '',
      apellido: '',
      telefono: '',
      email: '',
      identificador: '',
    },
    patient: null,
    agreement: null,
    paymentRequired: true,
    services: [],
    professionals: [],
    availableDays: [],
    slots: [],
    service: null,
    professional: null,
    slotProfessionals: {},
    selectedProfessional: null,
    selectedDate: '',
    selectedSlot: '',
    month: new Date(),
    appointment: null,
    paymentNotice: '',
    retryPaymentUrl: '',
    paymentSubmitting: false,
    triageUrl: '',
    triageLoading: false,
    triageError: '',
    documents: [],
    documentsOpen: false,
    documentsUploading: false,
    documentsMessage: '',
    documentsError: '',
    documentFiles: [],
    documentLinksDraft: '',
    help: {
      open: false,
      submitting: false,
      sent: false,
      error: '',
      fieldErrors: {},
      values: {
        nombre: '',
        apellido: '',
        telefono: '',
        email: '',
        motivo: '',
      },
    },
    management: {
      appointment: null,
      uploadingMedicalOrder: false,
      medicalOrderError: '',
      deletingDocumentId: null,
      documentDeletePending: null,
      documentDeleteError: '',
      rescheduling: false,
      availableDays: [],
      slots: [],
      selectedDate: '',
      selectedSlot: '',
      month: new Date(),
      submitting: false,
      message: '',
      error: '',
      cancelModalOpen: false,
      documentsOpen: false,
      documentsUploading: false,
      documentsMessage: '',
      documentsError: '',
      documentFiles: [],
      documentLinksDraft: '',
      meetLobby: {
        status: null,
        loading: meetLobbyRequested,
        error: '',
      },
    },
  };

  const escapeHtml = (value) =>
    String(value ?? '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#39;');

  const normalizeDocumentLinkInput = (value) => {
    const link = String(value || '').trim();
    if (!link) return '';
    if (/^http:\/\//i.test(link)) return `https://${link.slice('http://'.length)}`;
    if (/^\/\//.test(link)) return `https:${link}`;
    if (/^https:\/\//i.test(link) || /^[a-z][a-z0-9+.-]*:/i.test(link)) return link;
    return `https://${link}`;
  };

  const removeSensitiveUrlTokens = () => {
    const clean = new URL(window.location.href);
    clean.searchParams.delete('token');
    clean.hash = '';
    window.history.replaceState({}, '', `${clean.pathname}${clean.search}`);
  };

  const removeManagementToken = () => {
    const clean = new URL(window.location.href);
    clean.search = '';
    clean.searchParams.set('manage', '1');
    if (meetLobbyRequested) clean.searchParams.set('view', 'videollamada');
    clean.hash = '';
    window.history.replaceState({}, '', `${clean.pathname}${clean.search}`);
  };

  const removePaymentReturnParams = () => {
    const clean = new URL(window.location.href);
    [
      'appointment_id',
      'mp_return',
      'payment_return_token',
      'collection_id',
      'collection_status',
      'payment_id',
      'status',
      'external_reference',
      'payment_type',
      'merchant_order_id',
      'preference_id',
      'site_id',
      'processing_mode',
      'merchant_account_id',
    ].forEach((key) => clean.searchParams.delete(key));
    window.history.replaceState({}, '', `${clean.pathname}${clean.search}`);
  };

  const isEmbedded = () => {
    try {
      return window.self !== window.top;
    } catch {
      return true;
    }
  };

  const redirectToPayment = (url) => {
    if (isEmbedded()) {
      window.top.location.href = url;
      return;
    }
    window.location.href = url;
  };

  const money = (value) =>
    new Intl.NumberFormat('es-AR', {
      style: 'currency',
      currency: 'ARS',
      maximumFractionDigits: 0,
    }).format(Number(value || 0));

  const friendlyDate = (value) => {
    const date = new Date(`${value}T12:00:00`);
    if (!Number.isFinite(date.getTime())) return String(value || '');
    return new Intl.DateTimeFormat('es-AR', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    }).format(date);
  };

  const localTime = (value, timeZone) => {
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) return '';
    return new Intl.DateTimeFormat('es-AR', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      ...(timeZone ? { timeZone } : {}),
    }).format(date);
  };

  const monthKey = (date) =>
    `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;

  const monthTitle = (date) =>
    new Intl.DateTimeFormat('es-AR', { month: 'long', year: 'numeric' }).format(date);

  const paymentReturnNotice = (payload) => {
    if (payload.payment_error) return payload.payment_error;
    if (returnResult === 'pending') {
      return 'El pago quedó pendiente en Mercado Pago. Si no lo completaste, podés reintentarlo.';
    }
    if (returnResult === 'failure') {
      return 'No se realizó el pago. Podés reintentarlo para confirmar el turno.';
    }
    return 'No pudimos confirmar el pago. Podés reintentarlo para reservar el turno.';
  };

  async function api(path, options = {}) {
    const headers = { ...(options.headers || {}) };
    const response = await fetch(path, { ...options, headers });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(payload.error || 'No se pudo completar la acción.');
      error.payload = payload;
      throw error;
    }
    return payload;
  }

  const bookingHelpSourcePage = () => {
    const clean = new URL(window.location.href);
    clean.hash = '';
    ['token', 'appointment_id', 'payment_id', 'collection_id'].forEach((key) =>
      clean.searchParams.delete(key),
    );
    return clean.toString();
  };

  async function submitBookingHelp(form) {
    const data = Object.fromEntries(new FormData(form).entries());
    state.help.values = {
      nombre: String(data.nombre || ''),
      apellido: String(data.apellido || ''),
      telefono: String(data.telefono || ''),
      email: String(data.email || ''),
      motivo: String(data.motivo || ''),
    };
    state.help.submitting = true;
    state.help.sent = false;
    state.help.error = '';
    state.help.fieldErrors = {};
    render();

    try {
      const payload = await api('/turnos/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          'reku-form': 'booking-help',
          ...state.help.values,
          acuerdo:
            state.agreement?.name || state.formSlug || agreementHostPrefix || 'Sin acuerdo',
          pagina: bookingHelpSourcePage(),
          website: '',
        }),
      });
      state.help.sent = true;
      state.help.error = payload.message || 'Recibimos tu consulta.';
    } catch (error) {
      state.help.fieldErrors = error.payload?.errors || {};
      state.help.error = error.message;
    } finally {
      state.help.submitting = false;
      render();
    }
  }

  async function loadServices() {
    try {
      const payload = await api('/api/booking/services');
      state.patient = payload.patient;
      state.agreement = payload.agreement || null;
      state.paymentRequired = payload.payment_required !== false;
      state.services = payload.services || [];
      if (state.agreement?.direct_treatment) {
        state.service = state.services.find(service => service.id === state.agreement.treatment_service_id);
        if (!state.service) throw new Error('El tratamiento de este acuerdo no está disponible. Contactanos para que podamos ayudarte.');
        await selectProfessional('first_available');
      }
    } catch (error) {
      state.error = error.message;
    } finally {
      state.loading = false;
      render();
    }
  }

  function applyManagedAppointment(appointment, documentsBeforeRequest) {
    if (!appointment) return;
    // A file upload or deletion can finish while a room refresh is in flight.
    const current = state.management.appointment;
    if (current?.id === appointment.id && current.documents !== documentsBeforeRequest) {
      appointment.documents = current.documents;
    }
    state.management.appointment = appointment;
  }

  async function refreshManagedAppointment() {
    const documents = state.management.appointment?.documents;
    const payload = await api('/api/booking/manage/appointment');
    applyManagedAppointment(payload.appointment, documents);
  }

  async function loadManagedAppointment() {
    await refreshManagedAppointment();
    const date = state.management.appointment?.date;
    if (date) state.management.month = new Date(`${date}T12:00:00`);
    state.step = meetLobbyRequested ? 9 : 8;
  }

  async function loadMeetLobbyStatus() {
    state.management.meetLobby.loading = !state.management.meetLobby.status;
    try {
      const documents = state.management.appointment?.documents;
      const payload = await api('/api/booking/manage/meet-status', {
        method: 'POST',
      });
      applyManagedAppointment(payload.appointment, documents);
      state.management.meetLobby.status = payload.waiting_room || null;
      state.management.meetLobby.error = '';
    } catch (error) {
      state.management.meetLobby.error = error.message;
    } finally {
      state.management.meetLobby.loading = false;
    }
  }

  async function enterManagedMeet() {
    const meetWindow = window.open('about:blank', '_blank');
    if (meetWindow) meetWindow.opener = null;
    state.management.meetLobby.loading = true;
    state.management.meetLobby.error = '';
    render();
    try {
      const payload = await api('/api/booking/manage/meet', {
        method: 'POST',
      });
      state.management.meetLobby.status = payload.waiting_room || state.management.meetLobby.status;
      if (!payload.url) throw new Error('No pudimos obtener el acceso a la videollamada.');
      if (meetWindow && !meetWindow.closed) {
        meetWindow.location.replace(payload.url);
      } else {
        window.location.href = payload.url;
      }
    } catch (error) {
      if (meetWindow && !meetWindow.closed) meetWindow.close();
      if (error.payload?.waiting_room) {
        state.management.meetLobby.status = error.payload.waiting_room;
      }
      state.management.meetLobby.error = error.message;
    } finally {
      state.management.meetLobby.loading = false;
      render();
    }
  }

  let managementMeetRefreshTimer = 0;

  function scheduleManagementMeetRefresh() {
    if (managementMeetRefreshTimer && typeof window.clearTimeout === 'function') {
      window.clearTimeout(managementMeetRefreshTimer);
    }
    managementMeetRefreshTimer = 0;
    if (state.step === 9) {
      const waitingRoom = state.management.meetLobby.status;
      let delay = 0;
      if (waitingRoom?.state === 'upcoming' && waitingRoom.available_from) {
        const remaining = new Date(waitingRoom.available_from).getTime() - Date.now();
        delay = Math.max(1_000, Math.min(300_000, remaining + 1_000));
      } else if (waitingRoom?.refresh_after_seconds) {
        delay = Math.max(5_000, Number(waitingRoom.refresh_after_seconds) * 1_000);
      } else if (state.management.meetLobby.error) {
        delay = 10_000;
      }
      if (!delay || typeof window.setTimeout !== 'function') return;
      managementMeetRefreshTimer = window.setTimeout(async () => {
        await loadMeetLobbyStatus();
        render();
      }, delay);
      return;
    }

    const meet = state.step === 8 ? state.management.appointment?.meet : null;
    const target =
      meet?.state === 'upcoming'
        ? meet.available_from
        : meet?.state === 'available'
          ? meet.available_until
          : '';
    if (!target || typeof window.setTimeout !== 'function') return;
    const remaining = new Date(target).getTime() - Date.now();
    const delay = Math.max(1_000, Math.min(30_000, remaining + 1_000));
    managementMeetRefreshTimer = window.setTimeout(async () => {
      try {
        await loadManagedAppointment();
        render();
      } catch {
        scheduleManagementMeetRefresh();
      }
    }, delay);
  }

  async function loadManagement() {
    let shouldDownloadCalendar = false;
    try {
      if (managementToken) {
        const payload = await api('/api/booking/manage/session', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token: managementToken }),
        });
        state.management.appointment = payload.appointment;
        if (payload.appointment?.date) {
          state.management.month = new Date(`${payload.appointment.date}T12:00:00`);
        }
        removeManagementToken();
        shouldDownloadCalendar = calendarRequested;
      } else {
        await loadManagedAppointment();
      }
      state.step = meetLobbyRequested ? 9 : 8;
      if (meetLobbyRequested) await loadMeetLobbyStatus();
    } catch (error) {
      state.error = error.message;
    } finally {
      state.loading = false;
      render();
      if (shouldDownloadCalendar) {
        window.requestAnimationFrame?.(() => {
          window.location.assign(
            state.management.appointment?.prefers_google_calendar === true
              ? '/api/booking/manage/google-calendar'
              : '/api/booking/manage/calendar.ics',
          );
        });
      }
    }
  }

  const calendarIcon = () => `
    <svg class="calendar-button-icon" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M7 2v3M17 2v3M3.5 9h17M5.5 4h13a2 2 0 0 1 2 2v13a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z" />
      <path d="M8 13h3v3H8z" />
    </svg>
  `;

  const calendarButton = (href, label = 'Agregar a mi calendario') => `
    <a class="secondary-button calendar-button" href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">
      ${calendarIcon()}
      <span>${escapeHtml(label)}</span>
    </a>
  `;

  const calendarActions = ({ googleHref }) =>
    `<div class="calendar-actions">
          ${calendarButton(googleHref, 'Agregar a Google Calendar')}
        </div>`;

  async function loadPaymentReturn() {
    if (!returnAppointmentId) return false;
    try {
      const query = new URLSearchParams({
        appointment_id: returnAppointmentId,
      });
      if (returnPaymentId) query.set('payment_id', returnPaymentId);
      if (paymentReturnToken) query.set('payment_return_token', paymentReturnToken);
      const payload = await api(`/api/booking/payment-status?${query.toString()}`);
      removePaymentReturnParams();
      state.appointment = payload.appointment;
      if (payload.agreement) state.agreement = payload.agreement;
      state.paymentRequired = payload.payment_required !== false;
      if (payload.selection) {
        state.service = payload.selection.service || null;
        state.professional = payload.selection.professional || null;
        state.selectedDate = payload.selection.date || '';
        state.selectedSlot = payload.selection.start_time || '';
        if (state.selectedDate) {
          state.month = new Date(`${state.selectedDate}T12:00:00`);
        }
      }
      if (payload.appointment?.status === 'confirmed') {
        state.paymentNotice = '';
        state.retryPaymentUrl = '';
        state.step = 6;
      } else {
        state.paymentNotice = paymentReturnNotice(payload);
        state.retryPaymentUrl = payload.payment?.url || '';
        state.step = 5;
      }
      state.loading = false;
      render();
      if (payload.appointment?.status === 'confirmed') {
        await loadTriage();
      }
      return true;
    } catch (error) {
      state.error = error.message;
      state.loading = false;
      render();
      return true;
    }
  }

  async function loadInitial() {
    if (managementMode) {
      await loadManagement();
      return;
    }
    if (verificationToken) {
      await verifyIntake();
      return;
    }
    if (initialToken) {
      try {
        await api('/api/booking/session', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token: initialToken }),
        });
        removeSensitiveUrlTokens();
      } catch (error) {
        state.error = error.message;
        state.loading = false;
        render();
        return;
      }
      if (await loadPaymentReturn()) return;
      state.step = 2;
      await loadServices();
      return;
    }
    if (await loadPaymentReturn()) return;
    if (state.formSlug || agreementHostPrefix) {
      await loadAgreement();
      return;
    }
    state.step = 2;
    await loadServices();
  }

  async function verifyIntake() {
    try {
      const payload = await api('/api/booking/intake/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ verification_token: verificationToken }),
      });
      if (payload.booking_url) {
        const bookingUrl = new URL(payload.booking_url, window.location.href);
        if (bookingUrl.origin !== window.location.origin) {
          window.location.replace(bookingUrl.toString());
          return;
        }
      }
      state.patient = payload.patient || null;
      state.agreement = payload.agreement || null;
      state.paymentRequired = state.agreement?.type !== 'Nomina';
      state.step = 2;
      removeSensitiveUrlTokens();
      await loadServices();
    } catch (error) {
      state.error = error.message;
      state.loading = false;
      render();
    }
  }

  async function loadAgreement() {
    try {
      const query = state.formSlug
        ? `?form=${encodeURIComponent(state.formSlug)}`
        : '';
      const payload = await api(`/api/booking/agreement${query}`);
      state.agreement = payload.agreement || null;
      state.formSlug = state.agreement?.slug || state.formSlug;
      state.paymentRequired = state.agreement?.type !== 'Nomina';
      if (state.agreement?.name) {
        document.title = `Agenda ${state.agreement.name} | Reku`;
      }
    } catch (error) {
      state.error = error.message;
    } finally {
      state.loading = false;
      render();
    }
  }

  async function submitIntake(form) {
    const data = Object.fromEntries(new FormData(form).entries());
    if (data.medical_order?.size) state.intakeMedicalOrder = data.medical_order;
    state.intakeValues = {
      nombre: data.nombre || '',
      apellido: data.apellido || '',
      telefono: data.telefono || '',
      email: data.email || '',
      identificador: data.identificador || '',
    };
    state.intakeErrors = {};
    if (state.agreement?.medical_order_required && !state.intakeMedicalOrder) {
      state.intakeErrors.medical_order = 'Subí la orden médica para continuar.';
      render();
      return;
    }
    if (state.intakeMedicalOrder?.size > 10 * 1024 * 1024) {
      state.intakeErrors.medical_order = 'La orden médica no puede superar los 10 MB.';
      render();
      return;
    }
    if (state.intakeMedicalOrder && !['application/pdf', 'image/jpeg', 'image/png', 'image/webp'].includes(state.intakeMedicalOrder.type)) {
      state.intakeErrors.medical_order = 'Subí la orden en PDF o imagen JPG, PNG o WebP.';
      render();
      return;
    }
    state.loading = true;
    render();

    try {
      const values = { agreement_slug: state.formSlug, ...state.intakeValues };
      let body = JSON.stringify(values);
      if (state.intakeMedicalOrder) {
        body = new FormData();
        Object.entries(values).forEach(([key, value]) => body.append(key, value));
        body.append('medical_order', state.intakeMedicalOrder);
      }
      const payload = await api('/api/booking/intake', {
        method: 'POST',
        ...(state.intakeMedicalOrder ? {} : { headers: { 'Content-Type': 'application/json' } }),
        body,
      });
      state.intakeMedicalOrder = null;
      if (payload.verification_required === false) {
        state.patient = payload.patient || null;
        state.agreement = payload.agreement || state.agreement;
        state.paymentRequired = state.agreement?.type !== 'Nomina';
        state.step = 2;
        await loadServices();
        return;
      }
      state.loading = false;
      state.step = 7;
      render();
    } catch (error) {
      state.loading = false;
      state.intakeErrors = error.payload?.errors || {};
      state.error = state.intakeErrors && Object.keys(state.intakeErrors).length
        ? ''
        : error.message;
      render();
    }
  }

  async function selectService(serviceId) {
    state.service = state.services.find((service) => service.id === serviceId);
    state.professional = null;
    state.slotProfessionals = {};
    state.selectedProfessional = null;
    state.selectedDate = '';
    state.selectedSlot = '';
    state.slots = [];
    state.paymentNotice = '';
    state.retryPaymentUrl = '';
    state.step = 3;
    state.loading = true;
    render();
    try {
      const payload = await api(
        `/api/booking/professionals?service_id=${serviceId}`,
      );
      state.professionals = payload.professionals || [];
    } catch (error) {
      state.error = error.message;
    } finally {
      state.loading = false;
      render();
    }
  }

  async function selectProfessional(professionalId) {
    state.professional = professionalId === 'first_available'
      ? {
          id: 'first_available',
          name: 'Primera disponibilidad',
          specialty: 'Asignación automática',
          automatic: true,
        }
      : state.professionals.find((professional) => professional.id === professionalId);
    state.selectedDate = '';
    state.selectedSlot = '';
    state.slotProfessionals = {};
    state.selectedProfessional = null;
    state.slots = [];
    state.paymentNotice = '';
    state.retryPaymentUrl = '';
    state.step = 4;
    await loadDays({ findNearestMonth: Boolean(state.agreement?.direct_treatment) });
  }

  async function changeMonth(offset) {
    state.month = new Date(state.month.getFullYear(), state.month.getMonth() + offset, 1);
    state.selectedDate = '';
    state.selectedSlot = '';
    state.slotProfessionals = {};
    state.selectedProfessional = null;
    state.slots = [];
    await loadDays();
  }

  async function loadDays({ findNearestMonth = false } = {}) {
    if (!state.service || !state.professional) return;
    state.loading = true;
    render();
    try {
      // Open the nearest available month on entry; the patient must choose the day.
      const initialMonth = new Date(state.month);
      for (let offset = 0; offset < (findNearestMonth ? 3 : 1); offset += 1) {
        state.month = new Date(initialMonth.getFullYear(), initialMonth.getMonth() + offset, 1);
        const payload = await api(
          `/api/booking/days?service_id=${state.service.id}&professional_id=${state.professional.id}&month=${monthKey(state.month)}`,
        );
        state.availableDays = payload.days || [];
        if (state.availableDays.length) break;
      }
      if (findNearestMonth && !state.availableDays.length) state.month = initialMonth;
    } catch (error) {
      state.error = error.message;
    } finally {
      state.loading = false;
      render();
    }
  }

  async function selectDate(date) {
    state.selectedDate = date;
    state.selectedSlot = '';
    state.slotProfessionals = {};
    state.selectedProfessional = null;
    state.paymentNotice = '';
    state.retryPaymentUrl = '';
    state.loading = true;
    render();
    try {
      const payload = await api(
        `/api/booking/slots?service_id=${state.service.id}&professional_id=${state.professional.id}&date=${date}`,
      );
      state.slots = payload.slots || [];
      state.slotProfessionals = payload.slot_professionals || {};
    } catch (error) {
      state.error = error.message;
    } finally {
      state.loading = false;
      render();
      window.requestAnimationFrame?.(() => {
        document.getElementById('booking-time-options')?.scrollIntoView({
          behavior: 'smooth',
          block: 'start',
        });
      });
    }
  }

  async function confirmPayment() {
    if (state.paymentSubmitting) return;
    state.paymentSubmitting = true;
    state.paymentNotice = '';
    render();

    let redirecting = false;
    if (state.retryPaymentUrl) {
      redirecting = true;
      redirectToPayment(state.retryPaymentUrl);
      return;
    }

    try {
      const payload = await api('/api/booking/appointments', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          service_id: state.service.id,
          professional_id: (state.selectedProfessional || state.professional).id,
          first_available:
            state.professional.automatic === true && !state.selectedProfessional,
          date: state.selectedDate,
          start_time: state.selectedSlot,
        }),
      });
      if (payload.payment?.url) {
        redirecting = true;
        redirectToPayment(payload.payment.url);
        return;
      }
      state.appointment = payload.appointment;
      if (payload.appointment?.professional_id) {
        state.professional = {
          id: payload.appointment.professional_id,
          name: payload.appointment.professional_name || state.professional.name,
        };
        state.selectedProfessional = state.professional;
      }
      state.step = 6;
      await loadTriage();
    } catch (error) {
      state.paymentNotice = error.message;
    } finally {
      if (!redirecting) {
        state.paymentSubmitting = false;
        render();
      }
    }
  }

  async function loadTriage() {
    if (state.appointment?.status !== 'confirmed' || !state.appointment?.id) return;
    state.triageLoading = true;
    state.triageError = '';
    render();
    try {
      const payload = await api('/api/booking/triage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ appointment_id: state.appointment.id }),
      });
      state.triageUrl = payload.url || '';
      state.consultationStatus = payload.consultation_status || 'pending';
    } catch (error) {
      state.triageError = error.message;
    } finally {
      state.triageLoading = false;
      render();
    }
  }

  async function submitDocuments(form) {
    if (state.documentsUploading || !state.appointment?.id) return;
    const fileInput = form.querySelector('input[name="documents"]');
    const linkInput = form.querySelector('textarea[name="links"]');
    const links = String(linkInput?.value ?? state.documentLinksDraft)
      .split(/\r?\n/)
      .map(normalizeDocumentLinkInput)
      .filter(Boolean);
    const selectedFiles = Array.from(fileInput?.files || []);
    const files = selectedFiles.length ? selectedFiles : state.documentFiles;
    if (!files.length && !links.length) {
      state.documentsError = 'Adjuntá al menos un archivo o pegá un enlace.';
      state.documentsMessage = '';
      render();
      return;
    }
    state.documentFiles = files;
    state.documentLinksDraft = links.join('\n');
    const data = new FormData();
    files.forEach((file) => data.append('documents', file));
    data.set('links_json', JSON.stringify(links));
    state.documentsUploading = true;
    state.documentsError = '';
    state.documentsMessage = '';
    render();
    try {
      const payload = await api(
        `/api/booking/appointments/${state.appointment.id}/documents`,
        { method: 'POST', body: data },
      );
      state.documents.push(...(payload.documents || []));
      state.documentFiles = [];
      state.documentLinksDraft = '';
      state.documentsMessage = payload.message || 'La documentación se compartió.';
      state.documentsOpen = false;
    } catch (error) {
      state.documentsError = error.message;
    } finally {
      state.documentsUploading = false;
      render();
    }
  }

  async function submitManagementDocuments(form) {
    const management = state.management;
    if (management.documentsUploading) return;
    const fileInput = form.querySelector('input[name="documents"]');
    const linkInput = form.querySelector('textarea[name="links"]');
    const links = String(linkInput?.value ?? management.documentLinksDraft)
      .split(/\r?\n/)
      .map(normalizeDocumentLinkInput)
      .filter(Boolean);
    const selectedFiles = Array.from(fileInput?.files || []);
    const files = selectedFiles.length ? selectedFiles : management.documentFiles;
    if (!files.length && !links.length) {
      management.documentsMessage = '';
      management.documentsError = 'Adjuntá al menos un archivo o pegá un enlace.';
      render();
      return;
    }
    management.documentFiles = files;
    management.documentLinksDraft = links.join('\n');
    const data = new FormData();
    files.forEach((file) => data.append('documents', file));
    data.set('links_json', JSON.stringify(links));
    management.documentsUploading = true;
    management.documentsMessage = '';
    management.documentsError = '';
    render();
    try {
      const payload = await api('/api/booking/manage/documents', {
        method: 'POST',
        body: data,
      });
      management.documentFiles = [];
      management.documentLinksDraft = '';
      management.appointment.documents = [...(management.appointment.documents || []), ...(payload.documents || [])];
      management.documentsMessage = payload.message || 'La documentación se compartió.';
      management.documentsOpen = false;
    } catch (error) {
      management.documentsError = error.message;
    } finally {
      management.documentsUploading = false;
      render();
    }
  }

  async function uploadManagementMedicalOrder(file) {
    const management = state.management;
    if (!file || management.uploadingMedicalOrder) return;
    management.medicalOrderError = '';
    management.documentsMessage = '';
    management.uploadingMedicalOrder = true;
    render();
    try {
      const data = new FormData();
      data.set('medical_order', file);
      const payload = await api('/api/booking/manage/medical-order', { method: 'PUT', body: data });
      const documents = management.appointment.documents || [];
      management.appointment.documents = [...documents.filter(item => item.purpose !== 'medical_order'), ...payload.documents];
      management.documentsMessage = payload.message;
    } catch (error) {
      management.medicalOrderError = error.message;
    } finally {
      management.uploadingMedicalOrder = false;
      render();
    }
  }

  async function deleteManagementDocument() {
    const management = state.management;
    const documentId = management.documentDeletePending;
    if (!documentId || management.deletingDocumentId) return;
    management.deletingDocumentId = documentId;
    management.documentDeleteError = '';
    render();
    try {
      const payload = await api(`/api/booking/manage/documents/${documentId}`, { method: 'DELETE' });
      management.appointment.documents = (management.appointment.documents || []).filter(item => Number(item.id) !== documentId);
      management.documentDeletePending = null;
      management.documentsMessage = payload.message || 'El estudio se eliminó de este turno.';
    } catch (error) {
      management.documentDeleteError = error.message;
    } finally {
      management.deletingDocumentId = null;
      render();
    }
  }

  async function loadManagementDays() {
    const management = state.management;
    management.error = '';
    try {
      const payload = await api(
        `/api/booking/manage/days?month=${monthKey(management.month)}`,
      );
      management.availableDays = payload.days || [];
    } catch (error) {
      management.error = error.message;
    } finally {
      render();
    }
  }

  async function openManagementReschedule() {
    const management = state.management;
    management.rescheduling = true;
    management.selectedDate = '';
    management.selectedSlot = '';
    management.slots = [];
    management.message = '';
    management.error = '';
    render();
    window.requestAnimationFrame?.(() => {
      document.getElementById('management-reschedule-panel')?.scrollIntoView({
        behavior: 'smooth',
        block: 'start',
      });
    });
    await loadManagementDays();
  }

  async function changeManagementMonth(offset) {
    const management = state.management;
    management.month = new Date(
      management.month.getFullYear(),
      management.month.getMonth() + offset,
      1,
    );
    management.selectedDate = '';
    management.selectedSlot = '';
    management.slots = [];
    await loadManagementDays();
  }

  async function selectManagementDate(date) {
    const management = state.management;
    management.selectedDate = date;
    management.selectedSlot = '';
    management.error = '';
    render();
    try {
      const payload = await api(
        `/api/booking/manage/slots?date=${encodeURIComponent(date)}`,
      );
      management.slots = payload.slots || [];
    } catch (error) {
      management.error = error.message;
    } finally {
      render();
      window.requestAnimationFrame?.(() => {
        document.getElementById('management-time-options')?.scrollIntoView({
          behavior: 'smooth',
          block: 'start',
        });
      });
    }
  }

  async function rescheduleManagedAppointment() {
    const management = state.management;
    if (!management.selectedDate || !management.selectedSlot || management.submitting) return;
    management.submitting = true;
    management.error = '';
    management.message = '';
    render();
    try {
      const payload = await api('/api/booking/manage/reschedule', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          date: management.selectedDate,
          start_time: management.selectedSlot,
        }),
      });
      management.appointment = payload.appointment;
      management.message = payload.message || 'El turno fue reprogramado.';
      management.rescheduling = false;
      management.availableDays = [];
      management.slots = [];
      management.selectedDate = '';
      management.selectedSlot = '';
    } catch (error) {
      management.error = error.message;
    } finally {
      management.submitting = false;
      render();
    }
  }

  async function cancelManagedAppointment() {
    const management = state.management;
    if (management.submitting) return;
    management.submitting = true;
    management.error = '';
    management.message = '';
    render();
    let cancelled = false;
    try {
      const payload = await api('/api/booking/manage/cancel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      management.appointment = payload.appointment;
      management.message = payload.message || 'La reserva fue cancelada.';
      management.rescheduling = false;
      cancelled = true;
    } catch (error) {
      management.error = error.message;
    } finally {
      management.submitting = false;
      if (cancelled) management.cancelModalOpen = false;
      render();
    }
  }

  function renderProviderBrand(agreement) {
    return agreement.brand_theme === 'ypf-os'
      ? '<div class="agreement-provider"><span>Servicio brindado por</span><img src="/images/logo-reku.svg" alt="Reku" /></div>'
      : '<img class="reku-brand-logo cobranded-reku-logo" src="/images/logo-reku.svg" alt="Reku" />';
  }

  function renderHeader() {
    if ([8, 9].includes(state.step)) {
      const agreement = state.management.appointment?.agreement || {};
      const title = state.step === 9 ? 'Tu videollamada' : 'Gestioná tu turno';
      const agreementLogo = agreement.cobranded && agreement.logo_url
        ? `
            <img
              class="agreement-brand-logo"
              src="${escapeHtml(agreement.logo_url)}"
              alt="${escapeHtml(agreement.name || 'Acuerdo')}"
            />
          `
        : '';
      if (agreementLogo) {
        return `
          <header class="booking-header management-header">
            <div class="booking-title cobranded">
              <div class="booking-brand-lockup cobranded">
                ${agreementLogo}
              </div>
              <h1>${title}</h1>
              ${renderProviderBrand(agreement)}
            </div>
          </header>
        `;
      }
      return `
        <header class="booking-header management-header">
          <div class="booking-title">
            <img src="/images/logo-reku.svg" alt="Reku" />
            <h1>${title}</h1>
          </div>
        </header>
      `;
    }
    const progress =
      state.step === 7
        ? { activeStep: 0, completedThrough: 1 }
        : state.step >= 6
          ? { activeStep: 0, completedThrough: 5 }
          : { activeStep: state.step, completedThrough: state.step - 1 };
    const agreement = state.agreement || {};
    const agreementLogo = agreement.cobranded && agreement.logo_url
      ? `
          <img
            class="agreement-brand-logo"
            src="${escapeHtml(agreement.logo_url)}"
            alt="${escapeHtml(agreement.name || 'Acuerdo')}"
          />
        `
      : '';
    const stepper = state.step === 1
      ? ''
      : `
          <div class="stepper">
            ${(agreement.direct_treatment ? [1, 4, 5] : [1, 2, 3, 4, 5])
              .map(
                (step, index) => `
                  <div class="step${progress.activeStep === step ? ' active' : ''}${progress.completedThrough >= step ? ' done' : ''}">
                    <span>${progress.completedThrough >= step ? '✓' : index + 1}</span>
                  </div>
                `,
              )
              .join('')}
          </div>
        `;

    return `
      <header class="booking-header">
        <div class="booking-title${agreementLogo ? ' cobranded' : ''}">
          <div class="booking-brand-lockup${agreementLogo ? ' cobranded' : ''}">
            ${agreementLogo}
            ${agreementLogo ? '' : '<img class="reku-brand-logo" src="/images/logo-reku.svg" alt="Reku" />'}
          </div>
          <h1>Reserva tu turno</h1>
          ${agreementLogo ? renderProviderBrand(agreement) : ''}
        </div>
        ${stepper}
        <div class="booking-help-row">
          <button type="button" class="booking-help-button" data-action="open-booking-help">
            <span aria-hidden="true">?</span>
            Ayuda
          </button>
        </div>
      </header>
    `;
  }

  function fieldError(name) {
    return state.intakeErrors[name]
      ? `<span class="field-error">${escapeHtml(state.intakeErrors[name])}</span>`
      : '';
  }

  function renderIntakeForm() {
    const agreement = state.agreement || {};
    const values = state.intakeValues;
    const showIdentifier = agreement.type === 'Nomina';
    return `
      <section>
        ${agreement.pdf_url ? `<div class="intake-brand">
          ${agreement.pdf_url ? `<a class="secondary-button how-it-works-button" href="${escapeHtml(agreement.pdf_url)}" target="_blank" rel="noreferrer">¿Cómo funciona?</a>` : ''}
        </div>` : ''}
        <h2 class="section-title">Tus datos</h2>
        <p class="section-copy">Completá tus datos para iniciar el alta y continuar con la reserva.</p>
        <form class="intake-card" id="booking-intake-form" novalidate>
          <label>
            Nombre
            <input name="nombre" value="${escapeHtml(values.nombre)}" autocomplete="given-name" required />
            ${fieldError('nombre')}
          </label>
          <label>
            Apellido
            <input name="apellido" value="${escapeHtml(values.apellido)}" autocomplete="family-name" required />
            ${fieldError('apellido')}
          </label>
          <label>
            Teléfono
            <input name="telefono" value="${escapeHtml(values.telefono)}" autocomplete="tel" inputmode="tel" required />
            ${fieldError('telefono')}
          </label>
          <label>
            Mail
            <input name="email" type="email" value="${escapeHtml(values.email)}" autocomplete="email" required />
            ${fieldError('email')}
          </label>
          ${
            showIdentifier
              ? `
                <label class="span-two">
                  ${escapeHtml(agreement.identifier_label || 'Identificador')}
                  <input name="identificador" value="${escapeHtml(values.identificador)}" autocomplete="off" required />
                  ${fieldError('identificador')}
                </label>
              `
              : ''
          }
          <div class="span-two medical-order-field">
            <label id="medical-order-label" for="medical-order-input">Orden médica${agreement.medical_order_required ? ' (obligatoria)' : ' (opcional)'}</label>
            ${!agreement.medical_order_required ? '<span class="medical-order-help">Si tenés una orden médica, podés subirla desde acá.</span>' : ''}
            <div class="medical-order-picker">
              <input id="medical-order-input" name="medical_order" type="file" aria-label="Seleccionar archivo de orden médica" aria-describedby="medical-order-file-name" accept="application/pdf,image/jpeg,image/png,image/webp" ${agreement.medical_order_required && !state.intakeMedicalOrder ? 'required' : ''} />
              <span class="medical-order-select" aria-hidden="true">Seleccionar archivo</span>
              <span class="medical-order-file-name" id="medical-order-file-name" aria-live="polite">${state.intakeMedicalOrder ? escapeHtml(state.intakeMedicalOrder.name) : 'PDF o imagen JPG, PNG o WebP. Hasta 10 MB.'}</span>
            </div>
            <button type="button" class="back-button" data-action="clear-medical-order" ${state.intakeMedicalOrder ? '' : 'hidden'}>Quitar archivo seleccionado</button>
            ${fieldError('medical_order')}
          </div>
          <div class="form-actions span-two">
            <button type="submit" class="primary-button">Continuar</button>
          </div>
        </form>
      </section>
    `;
  }

  function renderServices() {
    return `
      <section>
        <h2 class="section-title">Seleccioná la práctica:</h2>
        <p class="section-copy">Tené en cuenta que primero tenés que realizar una consulta con el profesional. Una vez realizada, y si el profesional te lo indicó, podés seleccionar Tratamiento.</p>
        <div class="card-grid">
          ${state.services
            .map(
              (service) => `
                <button type="button" class="choice-card" data-action="select-service" data-id="${service.id}">
                  <div class="choice-media service-media">
                    ${
                      service.image_url
                        ? `<img class="service-image" src="${escapeHtml(service.image_url)}" alt="" />`
                        : 'Reku'
                    }
                  </div>
                  <h3>${escapeHtml(service.name)}</h3>
                  <div class="choice-meta">
                    <span>${escapeHtml(service.duration_minutes)} min</span>
                    <strong>${
                      service.covered_by_agreement
                        ? 'Cubierto por acuerdo'
                        : escapeHtml(money(service.cost_amount))
                    }</strong>
                  </div>
                </button>
              `,
            )
            .join('') || '<div class="empty-card">No hay servicios disponibles.</div>'}
        </div>
      </section>
    `;
  }

  function initials(name) {
    return String(name || '')
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase())
      .join('');
  }

  function renderProfessionals() {
    return `
      <section>
        <h2 class="section-title">Elegí cómo querés buscar</h2>
        <p class="section-copy">Podés elegir un kinesiólogo o ver directamente los horarios más próximos.</p>
        <div class="card-grid">
          ${
            state.professionals.length
              ? `<button type="button" class="choice-card automatic-choice" data-action="select-professional" data-id="first_available">
                  <div class="choice-media automatic-choice-media" aria-hidden="true">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                      <rect x="3" y="5" width="18" height="16" rx="3"></rect>
                      <path d="M8 3v4M16 3v4M3 10h18M8 15l2.2 2.2L16 12"></path>
                    </svg>
                  </div>
                  <h3>Primera disponibilidad</h3>
                  <p class="professional-specialty">Te mostramos los horarios más próximos entre todos los profesionales disponibles.</p>
                </button>`
              : ''
          }
          ${state.professionals
            .map(
              (professional) => `
                <button type="button" class="choice-card" data-action="select-professional" data-id="${professional.id}">
                  <div class="choice-media">
                    ${
                      professional.photo_url
                        ? `<img class="professional-photo" src="${escapeHtml(professional.photo_url)}" alt="" />`
                        : `<span class="professional-initials">${escapeHtml(initials(professional.name))}</span>`
                    }
                  </div>
                  <h3>${escapeHtml(professional.name)}</h3>
                  ${professional.specialty ? `<p class="professional-specialty">${escapeHtml(professional.specialty)}</p>` : ''}
                </button>
              `,
            )
            .join('') || '<div class="empty-card">No hay profesionales para este servicio.</div>'}
        </div>
        ${renderBackButton(2)}
      </section>
    `;
  }

  function calendarCells() {
    const year = state.month.getFullYear();
    const month = state.month.getMonth();
    const first = new Date(year, month, 1);
    const startOffset = first.getDay();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const available = new Map(state.availableDays.map((item) => [item.date, item.slots_count]));
    const cells = Array.from({ length: startOffset }, () => '<span></span>');

    for (let day = 1; day <= daysInMonth; day += 1) {
      const date = `${monthKey(state.month)}-${String(day).padStart(2, '0')}`;
      const isAvailable = available.has(date);
      cells.push(`
        <button
          type="button"
          class="date-button${isAvailable ? ' available' : ''}${state.selectedDate === date ? ' active' : ''}"
          data-action="select-date"
          data-date="${date}"
          ${isAvailable ? '' : 'disabled'}
        >
          ${day}
        </button>
      `);
    }

    return cells.join('');
  }

  function renderCalendar() {
    return `
      <section>
        <h2 class="section-title">${state.agreement?.direct_treatment ? 'Seleccioná el turno más cercano' : 'Elegí fecha y hora'}</h2>
        <p class="section-copy">${
          state.professional?.automatic
            ? 'Te mostramos la disponibilidad combinada de los kinesiólogos que realizan esta práctica.'
            : 'Seleccioná el día y horario que prefieras.'
        }</p>
        <div class="calendar-card">
          <div class="calendar-head">
            <h3>${escapeHtml(monthTitle(state.month))}</h3>
            <div class="calendar-nav">
              <button type="button" class="icon-btn" data-action="previous-month" aria-label="Mes anterior">‹</button>
              <button type="button" class="icon-btn" data-action="next-month" aria-label="Mes siguiente">›</button>
            </div>
          </div>
          <div class="weekday-grid">
            <span>Dom</span><span>Lun</span><span>Mar</span><span>Mié</span><span>Jue</span><span>Vie</span><span>Sáb</span>
          </div>
          <div class="calendar-grid">${calendarCells()}</div>
          ${
            state.selectedDate
              ? `
                <strong class="time-section-title" id="booking-time-options">Seleccioná un horario</strong>
                <div class="time-grid">
                  ${state.slots
                    .map(
                      (slot) => `
                        <button type="button" class="time-button${state.selectedSlot === slot ? ' active' : ''}" data-action="select-slot" data-slot="${slot}">
                          ${escapeHtml(slot)}
                        </button>
                      `,
                    )
                    .join('') || '<div class="empty-card">No quedan horarios para este día.</div>'}
                </div>
              `
              : ''
          }
        </div>
        <div class="actions">
          ${state.agreement?.direct_treatment ? '' : renderBackButton(3)}
          <button type="button" class="primary-button" data-action="go-payment" ${state.selectedSlot ? '' : 'disabled'}>Continuar</button>
        </div>
      </section>
    `;
  }

  function renderPayment() {
    const isCoveredByAgreement = !state.paymentRequired || state.service?.covered_by_agreement;
    const selectedProfessional = state.selectedProfessional || state.professional;
    return `
      <section>
        <h2 class="section-title">${isCoveredByAgreement ? 'Confirmá tu turno' : 'Pago'}</h2>
        <p class="section-copy">${
          isCoveredByAgreement
            ? 'Tu acuerdo ya validó la cobertura. Confirmá la reserva para finalizar.'
            : 'Vas a continuar en Mercado Pago para completar el pago online.'
        }</p>
        <div class="payment-card">
          ${state.paymentNotice ? `<div class="status-warning">${escapeHtml(state.paymentNotice)}</div>` : ''}
          <p><strong>Servicio:</strong> ${escapeHtml(state.service.name)}</p>
          <p><strong>Profesional:</strong> ${escapeHtml(selectedProfessional?.name || '')}</p>
          <p><strong>Fecha:</strong> ${escapeHtml(state.selectedDate)} ${escapeHtml(state.selectedSlot)}</p>
          <p><strong>Total:</strong> ${
            isCoveredByAgreement ? 'Cubierto por acuerdo' : escapeHtml(money(state.service.cost_amount))
          }</p>
        </div>
        <div class="actions">
          ${renderBackButton(4)}
          <button type="button" class="primary-button" data-action="confirm-payment" ${state.paymentSubmitting ? 'disabled' : ''}>${
            state.paymentSubmitting
              ? isCoveredByAgreement
                ? 'Confirmando turno...'
                : 'Redirigiendo a Mercado Pago...'
              : isCoveredByAgreement
                ? 'Confirmar turno'
                : state.paymentNotice
                  ? 'Reintentar pago'
                  : 'Pagar con Mercado Pago'
          }</button>
        </div>
      </section>
    `;
  }

  function renderDocumentsCard() {
    return `
      <div class="documents-section">
        ${state.documentsMessage && !state.documentsOpen ? `
          <div class="document-status ok documents-confirmation" role="status">
            <span>${escapeHtml(state.documentsMessage)}</span>
            <button type="button" class="text-button" data-action="toggle-documents" aria-expanded="false" aria-controls="appointment-documents-panel">Agregar más documentación</button>
          </div>
        ` : `<button
          type="button"
          class="secondary-button documents-toggle-button"
          data-action="toggle-documents"
          aria-expanded="${state.documentsOpen ? 'true' : 'false'}"
          aria-controls="appointment-documents-panel"
        >${state.documentsOpen ? 'Ocultar documentación' : 'Quiero enviar estudios previos'}</button>`}
        ${state.documentsOpen ? `
          <div class="documents-card" id="appointment-documents-panel">
            <div>
              <span class="optional-label">Opcional</span>
              <h3>Compartí documentación con tu fisio</h3>
              <p>Podés subir la orden del traumatólogo, estudios o enlaces a imágenes.</p>
            </div>
            ${
              state.documents.length
                ? `<ul class="uploaded-documents">${state.documents
                    .map(
                      (document) => `<li>${document.kind === 'link' ? 'Enlace' : 'Archivo'} · ${escapeHtml(document.name)}</li>`,
                    )
                    .join('')}</ul>`
                : ''
            }
            <form id="appointment-documents-form" class="documents-form">
              <label>
                Imágenes o PDF
                <input name="documents" type="file" accept="image/jpeg,image/png,image/webp,application/pdf" multiple />
                <span>Hasta 5 archivos y 10 MB en total.</span>
                ${state.documentFiles.length ? `<span class="selected-document-files">Seleccionados: ${state.documentFiles.map((file) => escapeHtml(file.name)).join(', ')}</span>` : ''}
              </label>
              <label>
                Links a estudios de imágenes
                <textarea name="links" rows="3" placeholder="Pegá un link por línea">${escapeHtml(state.documentLinksDraft)}</textarea>
              </label>
              <button class="secondary-button documents-submit-button" type="submit" ${state.documentsUploading ? 'disabled' : ''}>${
                state.documentsUploading ? 'Compartiendo…' : 'Compartir documentación'
              }</button>
              ${state.documentsError ? `<div class="document-status error">${escapeHtml(state.documentsError)}</div>` : ''}
            </form>
          </div>
        ` : ''}
      </div>
    `;
  }

  function renderTriageCard() {
    if (['completed', 'not_applicable'].includes(state.consultationStatus)) return '';
    return `
      <div class="triage-card">
        <h3>Último paso: cuestionario previo</h3>
        <p>Completalo antes de la consulta para que tu fisio pueda preparar mejor la atención.</p>
        ${
          state.triageLoading
            ? '<p class="triage-loading">Preparando tu cuestionario…</p>'
            : state.triageUrl
              ? `<a class="primary-button" href="${escapeHtml(state.triageUrl)}" target="_blank" rel="noopener noreferrer">Completar cuestionario</a>
                 <p class="triage-note">También vas a recibir este enlace por mail.</p>`
              : `<p class="triage-error">${escapeHtml(state.triageError || 'Todavía no pudimos preparar el cuestionario.')}</p>
                 <button type="button" class="secondary-button" data-action="retry-triage">Volver a intentar</button>`
        }
      </div>
    `;
  }

  function renderSuccess() {
    const paymentStatus = state.appointment?.payment_status || '';
    const isNomina = paymentStatus === 'nomina';
    const isFree = paymentStatus === 'free';
    const isPaid = ['approved', 'paid_simulated', 'free', 'nomina'].includes(paymentStatus);
    const isPending = ['pending', 'in_process', 'authorized'].includes(paymentStatus);
    const date = state.appointment?.date || state.selectedDate;
    const startTime = state.appointment?.start_time || state.selectedSlot;
    const professionalName =
      state.appointment?.professional_name || state.professional?.name || '';
    const serviceName = state.appointment?.service_name || state.service?.name || '';
    const title = isPaid ? 'Turno reservado' : isPending ? 'Pago pendiente' : 'Pago no confirmado';
    const copy = isNomina
      ? 'Tu acuerdo ya validó la cobertura y el turno quedó confirmado.'
      : isFree
        ? 'El turno quedó confirmado.'
      : isPaid
        ? 'El pago fue aprobado y el turno quedó confirmado.'
        : isPending
          ? 'Mercado Pago todavía está procesando el pago. Te avisaremos cuando se confirme.'
          : 'Mercado Pago no informó un pago aprobado para este turno.';
    return `
      <section>
        <div class="payment-card">
          <div class="success-mark${isPaid ? '' : ' pending'}">${isPaid ? '✓' : '!'}</div>
          <h2 class="section-title">${escapeHtml(title)}</h2>
          <p class="section-copy">${escapeHtml(copy)}</p>
          ${
            date
              ? `
                <p><strong>Fecha:</strong> ${escapeHtml(date)}</p>
                <p><strong>Hora:</strong> ${escapeHtml(startTime)}</p>
              `
              : ''
          }
          ${professionalName ? `<p><strong>Profesional:</strong> ${escapeHtml(professionalName)}</p>` : ''}
          ${serviceName ? `<p><strong>Práctica:</strong> ${escapeHtml(serviceName)}</p>` : ''}
          ${
            isPaid && state.appointment?.id
              ? calendarActions({
                  googleHref: `/api/booking/appointments/${state.appointment.id}/google-calendar`,
                })
              : ''
          }
          ${isPaid ? renderDocumentsCard() : ''}
          ${isPaid ? renderTriageCard() : ''}
          ${
            isPaid
              ? ''
              : '<button type="button" class="secondary-button" data-action="restart-booking">Volver a la agenda</button>'
          }
        </div>
      </section>
    `;
  }

  function managementCalendarCells() {
    const management = state.management;
    const year = management.month.getFullYear();
    const month = management.month.getMonth();
    const first = new Date(year, month, 1);
    const startOffset = first.getDay();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const available = new Set(management.availableDays.map((item) => item.date));
    const cells = Array.from({ length: startOffset }, () => '<span></span>');
    for (let day = 1; day <= daysInMonth; day += 1) {
      const date = `${monthKey(management.month)}-${String(day).padStart(2, '0')}`;
      const isAvailable = available.has(date);
      cells.push(`
        <button
          type="button"
          class="date-button${isAvailable ? ' available' : ''}${management.selectedDate === date ? ' active' : ''}"
          data-action="select-management-date"
          data-date="${date}"
          ${isAvailable ? '' : 'disabled'}
        >${day}</button>
      `);
    }
    return cells.join('');
  }

  const managedAppointmentStatus = (appointment) => {
    if (appointment.status === 'cancelled') return 'Reserva cancelada';
    if (appointment.status === 'pending_payment') return 'Pago pendiente';
    if (appointment.status === 'payment_failed') return 'Reserva vencida';
    return 'Turno confirmado';
  };

  function renderManagementReschedule(appointment) {
    const management = state.management;
    return `
      <div class="management-reschedule" id="management-reschedule-panel">
        <div class="calendar-head">
          <div>
            <span class="optional-label">Reprogramación</span>
            <h3>Elegí un nuevo día y horario</h3>
          </div>
          <div class="calendar-nav">
            <button type="button" class="icon-btn" data-action="previous-management-month" aria-label="Mes anterior">‹</button>
            <button type="button" class="icon-btn" data-action="next-management-month" aria-label="Mes siguiente">›</button>
          </div>
        </div>
        <strong class="management-month">${escapeHtml(monthTitle(management.month))}</strong>
        <div class="weekday-grid">
          <span>Dom</span><span>Lun</span><span>Mar</span><span>Mié</span><span>Jue</span><span>Vie</span><span>Sáb</span>
        </div>
        <div class="calendar-grid">${managementCalendarCells()}</div>
        ${
          management.selectedDate
            ? `<strong class="time-section-title" id="management-time-options">Horarios disponibles</strong>
               <div class="time-grid">${management.slots
                 .map((slot) => {
                   const isCurrent =
                     management.selectedDate === appointment.date &&
                     slot === appointment.start_time;
                   return `<button type="button" class="time-button${management.selectedSlot === slot ? ' active' : ''}" data-action="select-management-slot" data-slot="${slot}" ${isCurrent ? 'disabled' : ''}>${escapeHtml(slot)}${isCurrent ? ' · actual' : ''}</button>`;
                 })
                 .join('') || '<div class="empty-card">No quedan horarios para este día.</div>'}</div>`
            : ''
        }
        <div class="actions">
          <button type="button" class="back-button" data-action="close-management-reschedule">Cancelar cambio</button>
          <button type="button" class="primary-button" data-action="confirm-management-reschedule" ${management.selectedSlot && !management.submitting ? '' : 'disabled'}>${management.submitting ? 'Reprogramando…' : 'Confirmar nuevo horario'}</button>
        </div>
      </div>
    `;
  }

  function renderMedicalOrderAction() {
    const { appointment, uploadingMedicalOrder } = state.management;
    if (appointment?.status !== 'confirmed') return '';
    const hasOrder = appointment.documents?.some(item => item.purpose === 'medical_order');
    const label = hasOrder ? 'Cambiar receta' : 'Subir receta';
    return `<button type="button" class="secondary-button" data-action="upload-medical-order"
      ${uploadingMedicalOrder ? 'disabled' : ''}>${uploadingMedicalOrder ? 'Subiendo receta…' : label}</button>`;
  }

  function renderManagementSentDocuments() {
    const management = state.management;
    const documents = management.appointment?.documents || [];
    if (!documents.length && !management.documentsMessage && !management.medicalOrderError) return '';
    return `<section class="management-sent-documents" aria-labelledby="sent-documents-title">
      <h3 id="sent-documents-title">${documents.some(item => item.purpose === 'medical_order') ? 'Documentación enviada' : 'Estudios enviados'}</h3>
      ${documents.length ? `<ul>${documents.map(item => `<li>
        <div class="sent-document-info">
          <a href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(item.kind === 'link' ? item.url : item.name)}</a>
          <small>${item.kind === 'link' ? 'Enlace al estudio' : 'Archivo'} · <a href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer">Ver ${item.kind === 'link' ? 'enlace' : 'archivo'}</a></small>
        </div>
        ${management.appointment.status === 'confirmed' && item.can_delete !== false ? `<button type="button" class="document-delete-button" data-action="delete-management-document" data-id="${Number(item.id)}" aria-label="Eliminar ${escapeHtml(item.kind === 'link' ? item.url : item.name)}" title="Eliminar documento" ${management.deletingDocumentId ? 'disabled' : ''}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v5M14 11v5" /></svg>
        </button>` : ''}
      </li>`).join('')}</ul>` : '<p>No hay documentación enviada para este turno.</p>'}
      ${management.medicalOrderError ? `<div class="document-status error" role="alert">${escapeHtml(management.medicalOrderError)}</div>` : ''}
      ${management.documentsMessage ? `<div class="document-status ok" role="status">${escapeHtml(management.documentsMessage)}</div>` : ''}
    </section>`;
  }

  function renderDocumentDeleteModal() {
    const management = state.management;
    if (!management.documentDeletePending) return '';
    const item = (management.appointment?.documents || []).find(item => Number(item.id) === management.documentDeletePending);
    return `<div class="booking-modal-backdrop" data-action="close-document-delete" role="presentation">
      <section class="booking-modal" role="dialog" aria-modal="true" aria-labelledby="document-delete-title">
        <h2 id="document-delete-title">${item?.purpose === 'medical_order' ? '¿Eliminar esta receta?' : '¿Eliminar este estudio?'}</h2>
        <p class="document-delete-name">${escapeHtml(item?.kind === 'link' ? item.url : item?.name || 'Estudio')}</p>
        <p>Se quitará de este turno y el profesional dejará de verlo. Si lo necesitás, podés volver a enviarlo.</p>
        ${management.documentDeleteError ? `<div class="document-status error" role="alert">${escapeHtml(management.documentDeleteError)}</div>` : ''}
        <div class="booking-modal-actions">
          <button type="button" class="secondary-button" data-action="close-document-delete" ${management.deletingDocumentId ? 'disabled' : ''}>Volver</button>
          <button type="button" class="danger-outline-button" data-action="confirm-document-delete" ${management.deletingDocumentId ? 'disabled' : ''}>${management.deletingDocumentId ? 'Eliminando…' : item?.purpose === 'medical_order' ? 'Eliminar receta' : 'Eliminar estudio'}</button>
        </div>
      </section>
    </div>`;
  }

  function renderManagementDocumentsPanel() {
    const management = state.management;
    return `
      <div class="management-documents-panel" id="management-documents-panel">
        <div class="management-documents-heading">
          <div>
            <span class="optional-label">Opcional</span>
            <h3>Enviar estudios</h3>
            <p>Adjuntá imágenes o PDF, o pegá un link al estudio.</p>
          </div>
          <button type="button" class="booking-modal-close" data-action="toggle-management-documents" aria-label="Cerrar">×</button>
        </div>
        <form id="management-documents-form" class="documents-form management-documents-form">
          <label>
            Archivo
            <input name="documents" type="file" accept="image/jpeg,image/png,image/webp,application/pdf" multiple />
            <span>Hasta 5 archivos; JPG, PNG, WebP o PDF.</span>
            ${management.documentFiles.length ? `<span class="selected-document-files">Seleccionados: ${management.documentFiles.map((file) => escapeHtml(file.name)).join(', ')}</span>` : ''}
          </label>
          <label>
            Link al estudio
            <textarea name="links" rows="2" placeholder="Pegá un link por línea">${escapeHtml(management.documentLinksDraft)}</textarea>
          </label>
          <button class="secondary-button documents-submit-button" type="submit" ${management.documentsUploading ? 'disabled' : ''}>${
            management.documentsUploading ? 'Enviando…' : 'Enviar documentación'
          }</button>
          ${management.documentsError ? `<div class="document-status error management-documents-status">${escapeHtml(management.documentsError)}</div>` : ''}
        </form>
      </div>
    `;
  }

  function renderAppointmentManagement() {
    const management = state.management;
    const appointment = management.appointment;
    if (!appointment) return '<div class="empty-card">No pudimos cargar el turno.</div>';
    const capabilities = appointment.capabilities || {};
    const meet = appointment.meet || {};
    const appointmentSchedule = `Tu turno es el ${friendlyDate(appointment.date)} de ${appointment.start_time} a ${appointment.end_time}.`;
    const meetCard = appointment.status === 'confirmed'
      ? `<div class="management-meet-card ${escapeHtml(meet.state || 'not_configured')}">
          <div>
            <span class="optional-label">Videollamada</span>
            <h3>Acceso a Google Meet</h3>
            ${
              meet.state === 'available'
                ? `<p>El acceso está habilitado ahora. Permanecerá disponible hasta las ${escapeHtml(localTime(meet.available_until, meet.time_zone))}.</p>`
                : meet.state === 'upcoming'
                  ? `<p>La videollamada todavía no está disponible. ${escapeHtml(appointmentSchedule)} Podés ingresar desde las ${escapeHtml(localTime(meet.available_from, meet.time_zone))}.</p>`
                  : meet.state === 'finished'
                    ? `<p>El acceso a la videollamada ya finalizó. ${escapeHtml(appointmentSchedule)}</p>`
                    : `<p>La videollamada todavía no fue habilitada. ${escapeHtml(appointmentSchedule)}</p>`
            }
          </div>
          ${
            meet.state === 'available'
              ? '<a class="primary-button meet-access-button" href="?manage=1&amp;view=videollamada">Ir a la sala de espera</a>'
              : '<button type="button" class="secondary-button meet-access-button" disabled>Entrar a Google Meet</button>'
          }
        </div>`
      : '';
    return `
      <section class="management-shell">
        <div class="management-access-note">
          <strong>Guardá el mail que recibiste</strong>
          <p>No necesitás usuario ni contraseña. El enlace de ese mail es tu acceso privado para volver a esta pantalla y gestionar el turno. No lo reenvíes.</p>
        </div>
        ${management.message ? `<div class="document-status ok">${escapeHtml(management.message)}</div>` : ''}
        ${management.error ? `<div class="document-status error">${escapeHtml(management.error)}</div>` : ''}
        <div class="payment-card management-summary">
          <div class="management-status">${escapeHtml(managedAppointmentStatus(appointment))}</div>
          <h2 class="section-title">${escapeHtml(appointment.service.name)}</h2>
          <p><strong>Fecha:</strong> ${escapeHtml(appointment.date)}</p>
          <p><strong>Hora:</strong> ${escapeHtml(appointment.start_time)} a ${escapeHtml(appointment.end_time)}</p>
          <p><strong>Profesional:</strong> ${escapeHtml(appointment.professional.name)}</p>
          ${meetCard}
          ${renderManagementSentDocuments()}
          <div class="management-actions">
            ${renderMedicalOrderAction()}
            ${
              appointment.status === 'confirmed'
                ? `${appointment.triage_url ? `<a class="primary-button" href="${escapeHtml(appointment.triage_url)}" target="_blank" rel="noopener noreferrer">Completar cuestionario</a>` : ''}
                   <button
                     type="button"
                     class="secondary-button management-documents-toggle"
                     data-action="toggle-management-documents"
                     aria-expanded="${management.documentsOpen ? 'true' : 'false'}"
                     aria-controls="management-documents-panel"
                   >
                     <span>${management.documentsOpen ? 'Ocultar formulario' : appointment.documents?.length ? 'Enviar más estudios' : 'Enviar estudios'}</span>
                     <svg class="management-documents-toggle-icon" viewBox="0 0 20 20" aria-hidden="true" focusable="false">
                       <path d="m5 7.5 5 5 5-5" />
                     </svg>
                   </button>`
                : ''
            }
            ${capabilities.can_reschedule ? `<button type="button" class="secondary-button management-reschedule-button" data-action="open-management-reschedule" ${management.submitting || management.rescheduling ? 'disabled' : ''}>Mover turno</button>` : ''}
            ${appointment.payment_url && appointment.status === 'pending_payment' ? `<a class="primary-button" href="${escapeHtml(appointment.payment_url)}">Completar pago</a>` : ''}
            ${capabilities.can_cancel ? `<button type="button" class="danger-outline-button" data-action="cancel-management-appointment" ${management.submitting ? 'disabled' : ''}>Cancelar reserva</button>` : ''}
          </div>
          ${appointment.status === 'confirmed' && management.documentsOpen ? renderManagementDocumentsPanel() : ''}
          ${appointment.status === 'confirmed' ? '<p class="management-reminder-note">También te enviaremos un recordatorio aproximadamente 24 horas antes.</p>' : ''}
        </div>
        ${management.rescheduling ? renderManagementReschedule(appointment) : ''}
      </section>
    `;
  }

  function renderMeetLobby() {
    const management = state.management;
    const appointment = management.appointment;
    if (!appointment) return '<div class="empty-card">No pudimos cargar el turno.</div>';
    const waitingRoom = management.meetLobby.status || appointment.meet || {};
    const appointmentSchedule = `${friendlyDate(appointment.date)} de ${appointment.start_time} a ${appointment.end_time}`;
    let title = 'Estamos preparando tu videollamada';
    let copy = 'Esta pantalla se actualiza automáticamente.';

    if (waitingRoom.state === 'upcoming') {
      title = 'Tu turno todavía no comenzó';
      copy = `Tu consulta es el ${appointmentSchedule}. La sala de espera se habilita desde las ${localTime(waitingRoom.available_from, waitingRoom.time_zone)}.`;
    } else if (waitingRoom.state === 'waiting_early') {
      title = 'Ya estás en la sala de espera';
      copy = `Tu turno comienza a las ${appointment.start_time}. Te avisaremos acá apenas la videollamada esté lista.`;
    } else if (waitingRoom.state === 'waiting_professional') {
      title = 'Tu profesional todavía no ingresó';
      copy = waitingRoom.professional_notified
        ? 'Debería llegar en cualquier momento. Ya le enviamos un aviso para contarle que estás esperando.'
        : 'Debería llegar en cualquier momento. Estamos contactándolo para avisarle que ya estás esperando.';
    } else if (waitingRoom.state === 'ready') {
      title = 'Tu profesional ya está en la videollamada';
      copy = 'La sala está lista. Ya podés ingresar.';
    } else if (waitingRoom.state === 'closed') {
      title = 'La videollamada ya no está activa';
      copy = 'La sala se cerró. Si tu profesional vuelve a abrirla, habilitaremos nuevamente el ingreso de forma automática.';
    } else if (waitingRoom.state === 'finished') {
      title = 'El acceso a la videollamada finalizó';
      copy = `El turno estaba previsto para el ${appointmentSchedule}.`;
    } else if (waitingRoom.state === 'not_configured') {
      title = 'La videollamada todavía no fue habilitada';
      copy = 'Estamos revisando la configuración del turno. Volvé a intentar en unos minutos.';
    } else if (waitingRoom.state === 'unavailable') {
      title = 'La videollamada no está disponible';
      copy = 'Este turno no tiene acceso a una videollamada activa.';
    } else if (waitingRoom.state === 'checking') {
      title = 'Estamos verificando la sala';
      copy = 'No pudimos confirmar todavía si la videollamada ya comenzó. Vamos a seguir reintentando automáticamente.';
    }

    return `
      <section class="management-shell meet-lobby-shell">
        <div class="payment-card meet-lobby-summary">
          <div class="management-status">Turno confirmado</div>
          <h2 class="section-title">${escapeHtml(appointment.service.name)}</h2>
          <div class="meet-lobby-appointment-details">
            <p><strong>Profesional:</strong> ${escapeHtml(appointment.professional.name)}</p>
            <p><strong>Fecha:</strong> ${escapeHtml(friendlyDate(appointment.date))}</p>
            <p><strong>Horario:</strong> ${escapeHtml(appointment.start_time)} a ${escapeHtml(appointment.end_time)}</p>
          </div>
          <div class="meet-lobby-status ${escapeHtml(waitingRoom.state || 'checking')}" role="status" aria-live="polite">
            <div class="meet-lobby-status-indicator" aria-hidden="true"></div>
            <div>
              <span class="optional-label">Videollamada</span>
              <h3>${escapeHtml(title)}</h3>
              <p>${escapeHtml(copy)}</p>
              ${waitingRoom.reku_notified ? '<p class="meet-lobby-escalated">También avisamos al equipo de Reku para que pueda ayudarte.</p>' : ''}
            </div>
            ${
              waitingRoom.can_enter
                ? `<button type="button" class="primary-button meet-access-button" data-action="enter-management-meet" ${management.meetLobby.loading ? 'disabled' : ''}>${management.meetLobby.loading ? 'Verificando…' : 'Ingresar'}</button>`
                : `<button type="button" class="secondary-button meet-access-button" disabled>${management.meetLobby.loading ? 'Verificando…' : 'Esperando'}</button>`
            }
          </div>
          ${management.meetLobby.error ? `<div class="document-status error">${escapeHtml(management.meetLobby.error)} La pantalla volverá a intentarlo automáticamente.</div>` : ''}
          ${renderManagementSentDocuments()}
          <div class="management-actions meet-lobby-actions">
            ${renderMedicalOrderAction()}
            ${appointment.triage_url ? `<a class="primary-button" href="${escapeHtml(appointment.triage_url)}" target="_blank" rel="noopener noreferrer">Completar cuestionario</a>` : ''}
            <button
              type="button"
              class="secondary-button management-documents-toggle"
              data-action="toggle-management-documents"
              aria-expanded="${management.documentsOpen ? 'true' : 'false'}"
              aria-controls="management-documents-panel"
            >
              <span>${management.documentsOpen ? 'Ocultar formulario' : appointment.documents?.length ? 'Enviar más estudios' : 'Enviar estudios'}</span>
              <svg class="management-documents-toggle-icon" viewBox="0 0 20 20" aria-hidden="true" focusable="false">
                <path d="m5 7.5 5 5 5-5" />
              </svg>
            </button>
          </div>
          ${management.documentsOpen ? renderManagementDocumentsPanel() : ''}
        </div>
      </section>
    `;
  }

  function renderManagementCancelModal() {
    const management = state.management;
    if (!management.cancelModalOpen) return '';
    return `
      <div class="booking-modal-backdrop" data-action="close-management-cancel-modal" role="presentation">
        <section class="booking-modal" role="dialog" aria-modal="true" aria-labelledby="management-cancel-title">
          <div class="booking-modal-header">
            <div>
              <span class="optional-label">Tu reserva</span>
              <h2 id="management-cancel-title">Cancelar reserva</h2>
            </div>
            <button type="button" class="booking-modal-close" data-action="close-management-cancel-modal" aria-label="Cerrar" ${management.submitting ? 'disabled' : ''}>×</button>
          </div>
          <p>¿Querés cancelar esta reserva pendiente de pago? El horario volverá a quedar disponible.</p>
          ${management.error ? `<div class="document-status error">${escapeHtml(management.error)}</div>` : ''}
          <div class="booking-modal-actions">
            <button type="button" class="secondary-button" data-action="close-management-cancel-modal" ${management.submitting ? 'disabled' : ''}>Volver</button>
            <button type="button" class="danger-outline-button" data-action="confirm-management-cancel" ${management.submitting ? 'disabled' : ''}>${management.submitting ? 'Cancelando…' : 'Cancelar reserva'}</button>
          </div>
        </section>
      </div>
    `;
  }

  function renderBookingHelpModal() {
    const help = state.help;
    if (!help.open || [8, 9].includes(state.step)) return '';
    const helpFieldError = (name) =>
      help.fieldErrors[name]
        ? `<span class="field-error">${escapeHtml(help.fieldErrors[name])}</span>`
        : '';
    return `
      <div class="booking-modal-backdrop" data-action="close-booking-help" role="presentation">
        <section class="booking-modal booking-help-modal" role="dialog" aria-modal="true" aria-labelledby="booking-help-title">
          <div class="booking-modal-header">
            <div>
              <span class="optional-label">Ayuda</span>
              <h2 id="booking-help-title">¿Necesitás ayuda para sacar tu turno?</h2>
            </div>
            <button type="button" class="booking-modal-close" data-action="close-booking-help" aria-label="Cerrar" ${help.submitting ? 'disabled' : ''}>×</button>
          </div>
          ${
            help.sent
              ? `<div class="booking-help-success" role="status">
                  <strong>Consulta enviada</strong>
                  <p>${escapeHtml(help.error)}</p>
                  <button type="button" class="primary-button" data-action="close-booking-help">Cerrar</button>
                </div>`
              : `<p>Dejanos tus datos y contanos qué necesitás. Te vamos a contactar por mail o teléfono.</p>
                 <form id="booking-help-form" class="booking-help-form" novalidate>
                   <label>
                     Nombre
                     <input name="nombre" value="${escapeHtml(help.values.nombre)}" autocomplete="given-name" required />
                     ${helpFieldError('nombre')}
                   </label>
                   <label>
                     Apellido
                     <input name="apellido" value="${escapeHtml(help.values.apellido)}" autocomplete="family-name" required />
                     ${helpFieldError('apellido')}
                   </label>
                   <label>
                     Teléfono
                     <input name="telefono" value="${escapeHtml(help.values.telefono)}" autocomplete="tel" inputmode="tel" required />
                     ${helpFieldError('telefono')}
                   </label>
                   <label>
                     Mail
                     <input name="email" type="email" value="${escapeHtml(help.values.email)}" autocomplete="email" required />
                     ${helpFieldError('email')}
                   </label>
                   <label class="span-two">
                     Motivo de consulta
                     <textarea name="motivo" rows="4" maxlength="2000" required>${escapeHtml(help.values.motivo)}</textarea>
                     ${helpFieldError('motivo')}
                   </label>
                   ${help.error ? `<div class="document-status error span-two">${escapeHtml(help.error)}</div>` : ''}
                   <div class="booking-modal-actions span-two">
                     <button type="button" class="secondary-button" data-action="close-booking-help" ${help.submitting ? 'disabled' : ''}>Cancelar</button>
                     <button type="submit" class="primary-button" ${help.submitting ? 'disabled' : ''}>${help.submitting ? 'Enviando…' : 'Enviar consulta'}</button>
                   </div>
                 </form>`
          }
        </section>
      </div>
    `;
  }

  function renderVerificationPending() {
    return `
      <section>
        <div class="payment-card">
          <div class="success-mark pending">✉</div>
          <h2 class="section-title">Confirmá tu mail para continuar</h2>
          <p class="section-copy">Completaste el paso 1. Todavía no reservamos ningún turno.</p>
          <p class="section-copy">Te enviamos un enlace para confirmar tu dirección. Al abrirlo, ${state.agreement?.direct_treatment ? 'vas a poder elegir el turno de tratamiento más cercano.' : 'vas a poder elegir servicio, profesional, fecha y horario.'}</p>
          <p class="section-copy">El enlace vence en 24 horas y puede usarse una sola vez.</p>
        </div>
      </section>
    `;
  }

  function renderBackButton(step) {
    return `<button type="button" class="back-button" data-action="go-step" data-step="${step}">← Atrás</button>`;
  }

  function render() {
    const brand = ([8, 9].includes(state.step) ? state.management.appointment?.agreement : state.agreement) || {};
    document.documentElement.dataset.agreementTheme = brand.cobranded && brand.brand_theme === 'ypf-os' ? 'ypf-os' : '';
    if (state.loading) {
      app.innerHTML = `${renderHeader()}<div class="empty-card">Cargando...</div>${renderBookingHelpModal()}`;
      bindEvents();
      return;
    }

    if (state.error) {
      app.innerHTML = `${renderHeader()}<div class="status-error">${escapeHtml(state.error)}</div>${renderBookingHelpModal()}`;
      bindEvents();
      return;
    }

    const content = {
      1: renderIntakeForm,
      2: renderServices,
      3: renderProfessionals,
      4: renderCalendar,
      5: renderPayment,
      6: renderSuccess,
      7: renderVerificationPending,
      8: renderAppointmentManagement,
      9: renderMeetLobby,
    }[state.step]();
    app.innerHTML = `${renderHeader()}${content}${renderManagementCancelModal()}${renderDocumentDeleteModal()}${renderBookingHelpModal()}`;
    bindEvents();
    scheduleManagementMeetRefresh();
  }

  function bindEvents() {
    app.querySelector('input[name="medical_order"]')?.addEventListener('change', (event) => {
      const file = event.currentTarget.files?.[0];
      if (!file) return;
      state.intakeMedicalOrder = file;
      delete state.intakeErrors.medical_order;
      app.querySelector('.medical-order-field .field-error')?.remove();
      const fileName = app.querySelector('#medical-order-file-name');
      if (fileName) fileName.textContent = file.name;
      const clearButton = app.querySelector('[data-action="clear-medical-order"]');
      if (clearButton) clearButton.hidden = false;
    });
    app.querySelector('[data-action="clear-medical-order"]')?.addEventListener('click', () => {
      state.intakeMedicalOrder = null;
      const input = app.querySelector('input[name="medical_order"]');
      if (input) input.value = '';
      const form = app.querySelector('#booking-intake-form');
      if (form) {
        const fields = Object.fromEntries(new FormData(form).entries());
        Object.keys(state.intakeValues).forEach(key => { state.intakeValues[key] = fields[key] || ''; });
      }
      delete state.intakeErrors.medical_order;
      render();
    });
    app.querySelector('#booking-help-form')?.addEventListener('submit', async (event) => {
      event.preventDefault();
      await submitBookingHelp(event.currentTarget);
    });
    app.querySelector('#booking-intake-form')?.addEventListener('submit', async (event) => {
      event.preventDefault();
      state.error = '';
      await submitIntake(event.currentTarget);
    });
    const documentsForm = app.querySelector('#appointment-documents-form');
    const documentFileInput = documentsForm?.querySelector('input[name="documents"]');
    const documentLinkInput = documentsForm?.querySelector('textarea[name="links"]');
    if (documentFileInput && state.documentFiles.length && typeof DataTransfer !== 'undefined') {
      try {
        const transfer = new DataTransfer();
        state.documentFiles.forEach((file) => transfer.items.add(file));
        documentFileInput.files = transfer.files;
      } catch {
        // The selected names remain visible and the in-memory files are reused on retry.
      }
    }
    documentFileInput?.addEventListener('change', (event) => {
      state.documentFiles = Array.from(event.currentTarget.files || []);
    });
    documentLinkInput?.addEventListener('input', (event) => {
      state.documentLinksDraft = event.currentTarget.value;
    });
    documentsForm?.addEventListener('submit', async (event) => {
      event.preventDefault();
      await submitDocuments(event.currentTarget);
    });

    const managementDocumentsForm = app.querySelector('#management-documents-form');
    const managementDocumentFileInput = managementDocumentsForm?.querySelector('input[name="documents"]');
    const managementDocumentLinkInput = managementDocumentsForm?.querySelector('textarea[name="links"]');
    if (
      managementDocumentFileInput &&
      state.management.documentFiles.length &&
      typeof DataTransfer !== 'undefined'
    ) {
      try {
        const transfer = new DataTransfer();
        state.management.documentFiles.forEach((file) => transfer.items.add(file));
        managementDocumentFileInput.files = transfer.files;
      } catch {
        // The selected names remain visible and the in-memory files are reused on retry.
      }
    }
    managementDocumentFileInput?.addEventListener('change', (event) => {
      state.management.documentFiles = Array.from(event.currentTarget.files || []);
    });
    managementDocumentLinkInput?.addEventListener('input', (event) => {
      state.management.documentLinksDraft = event.currentTarget.value;
    });
    managementDocumentsForm?.addEventListener('submit', async (event) => {
      event.preventDefault();
      await submitManagementDocuments(event.currentTarget);
    });

    app.querySelectorAll('[data-action]').forEach((element) => {
      element.addEventListener('click', async (event) => {
        const action = element.dataset.action;
        state.error = '';
        if (action === 'open-booking-help') {
          state.help.values = {
            nombre: state.help.values.nombre || state.intakeValues.nombre,
            apellido: state.help.values.apellido || state.intakeValues.apellido,
            telefono: state.help.values.telefono || state.intakeValues.telefono,
            email: state.help.values.email || state.intakeValues.email,
            motivo: state.help.values.motivo,
          };
          state.help.open = true;
          state.help.sent = false;
          state.help.error = '';
          state.help.fieldErrors = {};
          render();
        }
        if (action === 'close-booking-help') {
          if (
            element.classList.contains('booking-modal-backdrop') &&
            event.target !== element
          ) {
            return;
          }
          if (!state.help.submitting) {
            state.help.open = false;
            state.help.error = '';
            state.help.fieldErrors = {};
            render();
          }
        }
        if (action === 'select-service') await selectService(Number(element.dataset.id));
        if (action === 'select-professional') {
          await selectProfessional(
            element.dataset.id === 'first_available'
              ? 'first_available'
              : Number(element.dataset.id),
          );
        }
        if (action === 'select-date') await selectDate(element.dataset.date);
        if (action === 'select-slot') {
          state.selectedSlot = element.dataset.slot;
          state.selectedProfessional = state.professional?.automatic
            ? state.slotProfessionals[state.selectedSlot] || null
            : state.professional;
          state.paymentNotice = '';
          state.retryPaymentUrl = '';
          render();
        }
        if (action === 'go-payment' && state.selectedSlot) {
          state.step = 5;
          render();
        }
        if (action === 'confirm-payment') await confirmPayment();
        if (action === 'retry-triage') await loadTriage();
        if (action === 'toggle-documents') {
          const openingDocuments = !state.documentsOpen;
          state.documentsOpen = openingDocuments;
          if (openingDocuments) {
            state.documentsMessage = '';
            state.documentsError = '';
          }
          render();
          if (state.documentsOpen) {
            window.requestAnimationFrame?.(() => {
              document.getElementById('appointment-documents-panel')?.scrollIntoView({
                behavior: 'smooth',
                block: 'nearest',
              });
            });
          }
        }
        if (action === 'restart-booking') {
          window.history.replaceState({}, '', '/turnos/');
          state.step = 2;
          state.appointment = null;
          state.documents = [];
          state.documentsOpen = false;
          state.documentFiles = [];
          state.documentLinksDraft = '';
          state.documentsMessage = '';
          state.documentsError = '';
          state.error = '';
          await loadServices();
        }
        if (action === 'go-step') {
          state.step = Number(element.dataset.step);
          if (state.step === 4 && state.service && state.professional && !state.availableDays.length) {
            await loadDays();
            return;
          }
          render();
        }
        if (action === 'previous-month') {
          await changeMonth(-1);
        }
        if (action === 'next-month') {
          await changeMonth(1);
        }
        if (action === 'open-management-reschedule') {
          await openManagementReschedule();
        }
        if (action === 'enter-management-meet') {
          await enterManagedMeet();
        }
        if (action === 'upload-medical-order' && !state.management.uploadingMedicalOrder) {
          const picker = document.createElement('input');
          picker.type = 'file';
          picker.accept = 'application/pdf,image/jpeg,image/png,image/webp';
          picker.addEventListener('change', () => uploadManagementMedicalOrder(picker.files[0]), { once: true });
          picker.click();
        }
        if (action === 'toggle-management-documents') {
          const openingDocuments = !state.management.documentsOpen;
          state.management.documentsOpen = openingDocuments;
          if (openingDocuments) {
            state.management.documentsMessage = '';
            state.management.documentsError = '';
          }
          render();
          if (state.management.documentsOpen) {
            window.requestAnimationFrame?.(() => {
              document.getElementById('management-documents-panel')?.scrollIntoView({
                behavior: 'smooth',
                block: 'nearest',
              });
            });
          }
        }
        if (action === 'delete-management-document' && !state.management.deletingDocumentId) {
          const documentId = Number(element.dataset.id);
          if ((state.management.appointment?.documents || []).some(item => Number(item.id) === documentId)) {
            state.management.documentDeletePending = documentId;
            state.management.documentDeleteError = '';
            render();
          }
        }
        if (action === 'close-document-delete' && !state.management.deletingDocumentId) {
          if (element.classList.contains('booking-modal-backdrop') && event.target !== element) return;
          state.management.documentDeletePending = null;
          state.management.documentDeleteError = '';
          render();
        }
        if (action === 'confirm-document-delete') await deleteManagementDocument();
        if (action === 'close-management-reschedule') {
          state.management.rescheduling = false;
          state.management.selectedDate = '';
          state.management.selectedSlot = '';
          state.management.slots = [];
          state.management.error = '';
          render();
        }
        if (action === 'previous-management-month') {
          await changeManagementMonth(-1);
        }
        if (action === 'next-management-month') {
          await changeManagementMonth(1);
        }
        if (action === 'select-management-date') {
          await selectManagementDate(element.dataset.date);
        }
        if (action === 'select-management-slot') {
          state.management.selectedSlot = element.dataset.slot;
          state.management.error = '';
          render();
        }
        if (action === 'confirm-management-reschedule') {
          await rescheduleManagedAppointment();
        }
        if (action === 'cancel-management-appointment') {
          state.management.cancelModalOpen = true;
          state.management.error = '';
          render();
        }
        if (action === 'close-management-cancel-modal') {
          if (
            element.classList.contains('booking-modal-backdrop') &&
            event.target !== element
          ) {
            return;
          }
          if (!state.management.submitting) {
            state.management.cancelModalOpen = false;
            state.management.error = '';
            render();
          }
        }
        if (action === 'confirm-management-cancel') {
          await cancelManagedAppointment();
        }
      });
    });
  }

  document.addEventListener?.('keydown', (event) => {
    if (event.key === 'Escape' && state.management.documentDeletePending && !state.management.deletingDocumentId) {
      state.management.documentDeletePending = null;
      state.management.documentDeleteError = '';
      render();
      return;
    }
    if (event.key === 'Escape' && state.help.open && !state.help.submitting) {
      state.help.open = false;
      state.help.error = '';
      state.help.fieldErrors = {};
      render();
      return;
    }
    if (
      event.key === 'Escape' &&
      state.management.cancelModalOpen &&
      !state.management.submitting
    ) {
      state.management.cancelModalOpen = false;
      state.management.error = '';
      render();
    }
  });

  // A questionnaire opens in another tab. Refresh only its status on return,
  // preserving documents/drafts and removing obsolete completion buttons.
  let refreshingConsultation = false;
  window.addEventListener?.('focus', async () => {
    if (refreshingConsultation || state.loading) return;
    refreshingConsultation = true;
    try {
      if (state.management.appointment && [8, 9].includes(state.step)) {
        await refreshManagedAppointment();
        render();
      } else if (state.step === 6 && state.appointment?.status === 'confirmed') {
        await loadTriage();
      }
    } catch { /* Keep the current screen on transient connectivity failures. */ }
    finally { refreshingConsultation = false; }
  });

  loadInitial();
})();

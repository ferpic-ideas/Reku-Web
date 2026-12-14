import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { config } from "./config.mjs";
import { one, query, recordAudit, tx } from "./db.mjs";
import { reactivatePatientForConfirmedAppointment } from './patient-reactivation.mjs';
import { hashToken } from "./security.mjs";
import {
  decryptSecret,
  encryptSecret,
  isSecretEnvelope,
} from "./secret-envelope.mjs";

const mpApiBase = "https://api.mercadopago.com";
const modes = ["development", "production"];
const secretFields = ["access_token", "client_secret", "webhook_secret"];

const normalizeMode = (value) =>
  modes.includes(String(value || "")) ? String(value) : config.appEnv === "production" ? "production" : "development";

const emptyCredentials = () => ({
  public_key: "",
  access_token: "",
  client_id: "",
  client_secret: "",
  webhook_secret: "",
});

const normalizeCredentials = (value = {}) => ({
  public_key: String(value.public_key || "").trim(),
  access_token: String(value.access_token || "").trim(),
  client_id: String(value.client_id || "").trim(),
  client_secret: String(value.client_secret || "").trim(),
  webhook_secret: String(value.webhook_secret || "").trim(),
});

const settingsKeyMaterial = () =>
  config.settingsEncryptionKey ||
  (config.appEnv === "production"
    ? ""
    : config.googleIntegrationEncryptionKey || config.sessionSecret);

const secretContext = (mode, field) => `mercado-pago:${mode}:${field}`;

export const encryptMercadoPagoSettingsForStorage = (
  settings,
  { material = settingsKeyMaterial() } = {},
) => {
  const encrypted = normalizeMercadoPagoSettings(settings);
  for (const mode of modes) {
    for (const field of secretFields) {
      const value = encrypted[mode][field];
      if (!value || isSecretEnvelope(value)) continue;
      encrypted[mode][field] = encryptSecret(value, {
        material,
        context: secretContext(mode, field),
        errorCode: "SETTINGS_ENCRYPTION_KEY_REQUIRED",
      });
    }
  }
  return encrypted;
};

export const decryptMercadoPagoSettingsFromStorage = (
  settings,
  { material = settingsKeyMaterial() } = {},
) => {
  const decrypted = normalizeMercadoPagoSettings(settings);
  let hadPlaintextSecrets = false;
  for (const mode of modes) {
    for (const field of secretFields) {
      const value = decrypted[mode][field];
      if (!value) continue;
      if (!isSecretEnvelope(value)) {
        hadPlaintextSecrets = true;
        continue;
      }
      decrypted[mode][field] = decryptSecret(value, {
        material,
        context: secretContext(mode, field),
        keyErrorCode: "SETTINGS_ENCRYPTION_KEY_REQUIRED",
        decryptErrorCode: "MERCADO_PAGO_SECRET_DECRYPT_FAILED",
      });
    }
  }
  return { settings: decrypted, hadPlaintextSecrets };
};

export const normalizeMercadoPagoSettings = (value = {}) => {
  const legacyCredentials =
    value.public_key || value.access_token
      ? {
          public_key: value.public_key,
          access_token: value.access_token,
        }
      : {};

  return {
    mode: normalizeMode(value.mode || value.environment),
    development: normalizeCredentials(value.development || {}),
    production: normalizeCredentials(value.production || legacyCredentials),
  };
};

export const publicMercadoPagoSettings = (value = {}) => {
  const settings = normalizeMercadoPagoSettings(value);
  return {
    mode: settings.mode,
    development: {
      public_key: settings.development.public_key,
      client_id: settings.development.client_id,
      access_token_set: Boolean(settings.development.access_token),
      client_secret_set: Boolean(settings.development.client_secret),
      webhook_secret_set: Boolean(settings.development.webhook_secret),
    },
    production: {
      public_key: settings.production.public_key,
      client_id: settings.production.client_id,
      access_token_set: Boolean(settings.production.access_token),
      client_secret_set: Boolean(settings.production.client_secret),
      webhook_secret_set: Boolean(settings.production.webhook_secret),
    },
  };
};

export const mergeMercadoPagoSettingsPayload = (currentValue, payload = {}) => {
  const current = normalizeMercadoPagoSettings(currentValue);
  const next = {
    mode: normalizeMode(payload.mode || current.mode),
    development: { ...current.development },
    production: { ...current.production },
  };

  for (const mode of modes) {
    const incoming = payload[mode] || {};
    next[mode].public_key = String(incoming.public_key ?? next[mode].public_key).trim();
    next[mode].client_id = String(incoming.client_id ?? next[mode].client_id).trim();
    for (const field of secretFields) {
      const value = String(incoming[field] || "").trim();
      if (value) next[mode][field] = value;
    }
  }

  if (payload.public_key || payload.access_token) {
    next.production.public_key = String(payload.public_key || next.production.public_key).trim();
    const accessToken = String(payload.access_token || "").trim();
    if (accessToken) next.production.access_token = accessToken;
  }

  return next;
};

export const getMercadoPagoSettings = async () => {
  const row = await one("SELECT value FROM app_settings WHERE key = 'mercado_pago'");
  const { settings, hadPlaintextSecrets } = decryptMercadoPagoSettingsFromStorage(
    row?.value || {},
  );
  if (hadPlaintextSecrets) {
    await saveMercadoPagoSettings(settings);
    await recordAudit("settings.mercado_pago.encryption_migrated", {
      detail: { modes: modes.filter((mode) => secretFields.some((field) => settings[mode][field])) },
    });
  }
  return settings;
};

export const saveMercadoPagoSettings = async (settings) => {
  const encrypted = encryptMercadoPagoSettingsForStorage(settings);
  await query(
    `
      INSERT INTO app_settings (key, value, updated_at)
      VALUES ('mercado_pago', $1::jsonb, NOW())
      ON CONFLICT (key)
      DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()
    `,
    [JSON.stringify(encrypted)],
  );
  return normalizeMercadoPagoSettings(settings);
};

export const getActiveMercadoPagoCredentials = async () => {
  const settings = await getMercadoPagoSettings();
  const credentials = settings[settings.mode] || emptyCredentials();
  if (!credentials.access_token) {
    const error = new Error("MERCADO_PAGO_NOT_CONFIGURED");
    error.statusCode = 503;
    throw error;
  }
  return {
    mode: settings.mode,
    ...credentials,
  };
};

const parseMpResponse = async (response) => {
  const text = await response.text();
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    return { raw: text };
  }
};

const mercadoPagoRequest = async (
  path,
  { accessToken, method = "GET", body, headers = {} } = {},
) => {
  const response = await fetch(`${mpApiBase}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const payload = await parseMpResponse(response);
  if (!response.ok) {
    const error = new Error("MERCADO_PAGO_API_ERROR");
    error.statusCode = response.status >= 500 ? 502 : 422;
    error.mercadoPagoStatus = response.status;
    error.payload = payload;
    throw error;
  }
  return payload;
};

export const mercadoPagoRefundIdempotencyKey = (appointmentId) =>
  `reku-appointment-${Number(appointmentId)}-full-refund`;

export const createMercadoPagoFullRefund = async ({ appointmentId, paymentId }) => {
  const credentials = await getActiveMercadoPagoCredentials();
  const refund = await mercadoPagoRequest(
    `/v1/payments/${encodeURIComponent(String(paymentId))}/refunds`,
    {
      method: "POST",
      accessToken: credentials.access_token,
      headers: {
        "X-Idempotency-Key": mercadoPagoRefundIdempotencyKey(appointmentId),
      },
    },
  );
  return {
    id: refund.id ? String(refund.id) : "",
    payment_id: refund.payment_id ? String(refund.payment_id) : String(paymentId),
    amount: Number(refund.amount || 0),
    status: refund.status || "",
  };
};

const splitPatientName = (value) => {
  const parts = String(value || "").trim().split(/\s+/).filter(Boolean);
  return {
    name: parts.slice(0, -1).join(" ") || parts[0] || "",
    surname: parts.length > 1 ? parts.at(-1) : "",
  };
};

const compactObject = (value) =>
  Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined && entry !== ""));

const appointmentReference = (appointmentId) => `reku-appointment-${appointmentId}`;

export const appointmentIdFromExternalReference = (value) => {
  const match = String(value || "").match(/^reku-appointment-(\d+)$/);
  return match ? Number(match[1]) : null;
};

export const createMercadoPagoReturnCredential = ({
  token = randomBytes(32).toString("base64url"),
  now = new Date(),
  ttlHours = 48,
} = {}) => ({
  token,
  token_hash: hashToken(token),
  expires_at: new Date(new Date(now).getTime() + Number(ttlHours) * 60 * 60 * 1000),
});

export const mercadoPagoReturnUrl = ({
  returnAgendaUrl,
  appointmentId,
  result,
  returnToken,
}) => {
  const params = new URLSearchParams({
    appointment_id: String(appointmentId),
    mp_return: result,
    payment_return_token: returnToken,
  });
  const url = new URL(returnAgendaUrl);
  url.search = params.toString();
  return url.toString();
};

export const verifyMercadoPagoReturnToken = ({
  token,
  tokenHash,
  expiresAt,
  now = new Date(),
}) => {
  if (!token || !tokenHash || !expiresAt || new Date(expiresAt) <= new Date(now)) {
    return false;
  }
  const supplied = Buffer.from(hashToken(token), "hex");
  const expected = Buffer.from(String(tokenHash), "hex");
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
};

export const createMercadoPagoPreference = async ({
  appointment,
  service,
  professional,
  patient,
  returnAgendaUrl = `${config.appPublicUrl}/turnos/`,
}) => {
  const credentials = await getActiveMercadoPagoCredentials();
  const externalReference = appointmentReference(appointment.id);
  const returnCredential = createMercadoPagoReturnCredential();
  const returnUrl = (result) =>
    mercadoPagoReturnUrl({
      returnAgendaUrl,
      appointmentId: appointment.id,
      result,
      returnToken: returnCredential.token,
    });
  const patientName = splitPatientName(patient.name);
  const unitPrice = Number(service.cost_amount || 0);
  const expirationDateFrom = new Date();
  const expirationDateTo = new Date(expirationDateFrom.getTime() + 30 * 60 * 1000);
  const preference = await mercadoPagoRequest("/checkout/preferences", {
    method: "POST",
    accessToken: credentials.access_token,
    body: {
      items: [
        {
          id: `service-${service.id}`,
          title: `Reku - ${service.name}`,
          description: `Turno con ${professional.name}`,
          category_id: "services",
          quantity: 1,
          currency_id: "ARS",
          unit_price: unitPrice,
        },
      ],
      payer: compactObject({
        name: patientName.name,
        surname: patientName.surname,
        email: patient.email,
        phone: patient.phone ? { number: patient.phone } : undefined,
      }),
      back_urls: {
        success: returnUrl("success"),
        failure: returnUrl("failure"),
        pending: returnUrl("pending"),
      },
      auto_return: "approved",
      expires: true,
      expiration_date_from: expirationDateFrom.toISOString(),
      expiration_date_to: expirationDateTo.toISOString(),
      external_reference: externalReference,
      notification_url: `${config.appPublicUrl}/api/booking/mercado-pago/webhook`,
      metadata: {
        appointment_id: Number(appointment.id),
        service_id: Number(service.id),
        professional_id: Number(professional.id),
        booking_access_link_id: Number(appointment.booking_access_link_id),
        patient_intake_id: appointment.patient_intake_id
          ? Number(appointment.patient_intake_id)
          : null,
      },
    },
  });

  const initPoint =
    credentials.mode === "development"
      ? preference.sandbox_init_point || preference.init_point
      : preference.init_point || preference.sandbox_init_point;

  if (!initPoint) {
    const error = new Error("MERCADO_PAGO_INIT_POINT_MISSING");
    error.statusCode = 502;
    throw error;
  }

  return {
    mode: credentials.mode,
    external_reference: externalReference,
    init_point: initPoint,
    preference_id: String(preference.id || ""),
    payment_return_token_hash: returnCredential.token_hash,
    payment_return_token_expires_at: returnCredential.expires_at,
    raw: preference,
  };
};

export const fetchMercadoPagoPayment = async (paymentId) => {
  const credentials = await getActiveMercadoPagoCredentials();
  return mercadoPagoRequest(`/v1/payments/${encodeURIComponent(paymentId)}`, {
    accessToken: credentials.access_token,
  });
};

const summarizePayment = (payment) => ({
  id: payment.id ? String(payment.id) : "",
  status: payment.status || "",
  status_detail: payment.status_detail || "",
  date_created: payment.date_created || "",
  date_approved: payment.date_approved || "",
  date_last_updated: payment.date_last_updated || "",
  transaction_amount: payment.transaction_amount ?? null,
  currency_id: payment.currency_id || "",
  external_reference: payment.external_reference || "",
  preference_id: payment.preference_id || "",
  payment_method_id: payment.payment_method_id || "",
  payment_type_id: payment.payment_type_id || "",
  live_mode: Boolean(payment.live_mode),
});

const appointmentStatusFromPayment = (paymentStatus) => {
  if (paymentStatus === "approved") return "confirmed";
  if (["rejected", "cancelled"].includes(paymentStatus)) return "payment_failed";
  if (["refunded", "charged_back"].includes(paymentStatus)) return "payment_reversed";
  return "pending_payment";
};

const mismatchError = (code) => {
  const error = new Error(code);
  error.statusCode = 409;
  return error;
};

export const validateMercadoPagoPaymentForAppointment = (payment, appointment) => {
  const appointmentId = Number(appointment?.id || 0);
  const referencedAppointmentId = appointmentIdFromExternalReference(
    payment?.external_reference,
  );
  const metadataAppointmentId = Number(payment?.metadata?.appointment_id || 0);
  if (
    !appointmentId ||
    referencedAppointmentId !== appointmentId ||
    (metadataAppointmentId && metadataAppointmentId !== appointmentId)
  ) {
    throw mismatchError("MERCADO_PAGO_PAYMENT_REFERENCE_MISMATCH");
  }

  const expectedReference =
    String(appointment.payment_external_reference || "") || appointmentReference(appointmentId);
  if (String(payment.external_reference || "") !== expectedReference) {
    throw mismatchError("MERCADO_PAGO_PAYMENT_REFERENCE_MISMATCH");
  }

  const expectedPreferenceId = String(appointment.payment_preference_id || "");
  if (
    expectedPreferenceId &&
    payment.preference_id &&
    String(payment.preference_id || "") !== expectedPreferenceId
  ) {
    throw mismatchError("MERCADO_PAGO_PAYMENT_PREFERENCE_MISMATCH");
  }

  const expectedAmount = Math.round(Number(appointment.amount || 0) * 100);
  const receivedAmount = Math.round(Number(payment.transaction_amount) * 100);
  if (!Number.isFinite(receivedAmount) || receivedAmount !== expectedAmount) {
    throw mismatchError("MERCADO_PAGO_PAYMENT_AMOUNT_MISMATCH");
  }
  if (String(payment.currency_id || "") !== "ARS") {
    throw mismatchError("MERCADO_PAGO_PAYMENT_CURRENCY_MISMATCH");
  }
  return true;
};

export const updateAppointmentFromMercadoPagoPayment = async (payment) => {
  const paymentId = payment.id ? String(payment.id) : "";
  const reference = String(payment.external_reference || "");
  const appointmentId =
    appointmentIdFromExternalReference(reference) || Number(payment.metadata?.appointment_id || 0);
  if (!appointmentId) {
    const error = new Error("APPOINTMENT_REFERENCE_MISSING");
    error.statusCode = 422;
    throw error;
  }

  let appointment = await tx(async (client) => {
    const storedResult = await client.query(
      `
        SELECT id, amount, status, payment_preference_id, payment_external_reference
        FROM appointments
        WHERE id = $1
        FOR UPDATE
      `,
      [appointmentId],
    );
    const storedAppointment = storedResult.rows[0];
    if (!storedAppointment) {
      const error = new Error("APPOINTMENT_NOT_FOUND");
      error.statusCode = 404;
      throw error;
    }
    validateMercadoPagoPaymentForAppointment(payment, storedAppointment);

    const paymentStatus = String(payment.status || "unknown");
    const result = await client.query(
      `
        UPDATE appointments
        SET payment_id = COALESCE(NULLIF($1, ''), payment_id),
            payment_status = $2,
            payment_reference = COALESCE(NULLIF($1, ''), payment_reference),
            payment_external_reference = COALESCE(NULLIF($3, ''), payment_external_reference),
            payment_detail = $4::jsonb,
            status = CASE
              WHEN status = 'cancelled' THEN 'cancelled'
              WHEN payment_status = 'expired' AND $2 = 'approved' THEN 'cancelled'
              ELSE $5
            END,
            cancelled_at = CASE
              WHEN payment_status = 'expired' AND $2 = 'approved'
                THEN COALESCE(cancelled_at, NOW())
              ELSE cancelled_at
            END,
            cancellation_reason = CASE
              WHEN payment_status = 'expired' AND $2 = 'approved'
                THEN COALESCE(cancellation_reason, 'El pago se acreditó después de vencer la reserva.')
              ELSE cancellation_reason
            END,
            refund_status = CASE
              WHEN (status = 'cancelled' OR payment_status = 'expired')
                AND $2 = 'approved'
                AND refund_status <> 'approved'
                THEN 'pending'
              ELSE refund_status
            END,
            updated_at = NOW()
        WHERE id = $6
        RETURNING *
      `,
      [
        paymentId,
        paymentStatus,
        reference,
        JSON.stringify(summarizePayment(payment)),
        appointmentStatusFromPayment(paymentStatus),
        appointmentId,
      ],
    );

    if (!result.rows[0]) {
      const error = new Error("APPOINTMENT_NOT_FOUND");
      error.statusCode = 404;
      throw error;
    }
    // A duplicate approval for an old booking must not undo a later admin deletion.
    return storedAppointment.status !== 'confirmed' && result.rows[0].status === 'confirmed'
      ? reactivatePatientForConfirmedAppointment(client, result.rows[0])
      : result.rows[0];
  });
  const paymentStatus = String(payment.status || "unknown");
  if (
    appointment.status === "cancelled" &&
    paymentStatus === "approved" &&
    appointment.refund_status !== "approved" &&
    paymentId
  ) {
    try {
      const refund = await createMercadoPagoFullRefund({
        appointmentId: appointment.id,
        paymentId,
      });
      const refunded = await query(
        `
          UPDATE appointments
          SET refund_status = 'approved',
              refund_id = $2,
              refund_amount = $3,
              refund_error = NULL,
              payment_status = 'refunded',
              updated_at = NOW()
          WHERE id = $1
          RETURNING *
        `,
        [appointment.id, refund.id || null, refund.amount || Number(appointment.amount || 0)],
      );
      appointment = refunded.rows[0] || appointment;
      await recordAudit("appointment.refund.completed_after_payment_update", {
        detail: {
          appointment_id: Number(appointment.id),
          payment_id: paymentId,
          refund_id: refund.id || "",
        },
      });
    } catch (error) {
      const failed = await query(
        `
          UPDATE appointments
          SET refund_status = 'failed', refund_error = $2, updated_at = NOW()
          WHERE id = $1
          RETURNING *
        `,
        [appointment.id, String(error.message || "No se pudo reembolsar.").slice(0, 500)],
      );
      appointment = failed.rows[0] || appointment;
      await recordAudit("appointment.refund.failed_after_payment_update", {
        detail: {
          appointment_id: Number(appointment.id),
          payment_id: paymentId,
          error: String(error.message || "MERCADO_PAGO_REFUND_FAILED").slice(0, 120),
        },
      });
    }
  }

  return appointment;
};

const parseSignatureHeader = (value) =>
  Object.fromEntries(
    String(value || "")
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => {
        const separator = part.indexOf("=");
        return separator === -1
          ? [part, ""]
          : [part.slice(0, separator), part.slice(separator + 1)];
      }),
  );

export const verifyMercadoPagoWebhookSignature = ({ headers, dataId, secret }) => {
  if (!secret) return { configured: false, valid: false, fresh: false };

  const signature = parseSignatureHeader(headers["x-signature"]);
  const requestId = String(headers["x-request-id"] || "");
  const ts = signature.ts || "";
  const expectedHash = signature.v1 || "";
  if (!ts || !expectedHash) {
    return { configured: true, valid: false, fresh: false };
  }

  const timestampSeconds = Number(ts);
  const nowSeconds = Math.floor(Date.now() / 1000);
  const fresh =
    Number.isFinite(timestampSeconds) &&
    Math.abs(nowSeconds - timestampSeconds) <=
      config.mercadoPagoWebhookMaxAgeSeconds;
  if (!fresh) return { configured: true, valid: false, fresh: false };

  const manifest = [
    dataId ? `id:${dataId};` : "",
    requestId ? `request-id:${requestId};` : "",
    ts ? `ts:${ts};` : "",
  ].join("");
  const computedHash = createHmac("sha256", secret).update(manifest).digest("hex");
  const expected = Buffer.from(expectedHash, "hex");
  const computed = Buffer.from(computedHash, "hex");
  return {
    configured: true,
    valid: expected.length === computed.length && timingSafeEqual(expected, computed),
    fresh,
  };
};

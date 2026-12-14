CREATE TABLE referring_doctors (
  id BIGSERIAL PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 3 AND 160),
  normalized_name TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE medical_order_referrals (
  id BIGSERIAL PRIMARY KEY,
  storage_path TEXT NOT NULL UNIQUE,
  mime_type TEXT NOT NULL,
  referring_doctor_id BIGINT REFERENCES referring_doctors(id),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'processing', 'matched', 'review', 'failed', 'manual')),
  observed_name TEXT NOT NULL DEFAULT '',
  confidence TEXT NOT NULL DEFAULT '' CHECK (confidence IN ('', 'high', 'medium', 'low')),
  suggested_doctor_ids JSONB NOT NULL DEFAULT '[]',
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  locked_at TIMESTAMPTZ,
  lease_token UUID,
  error_code TEXT NOT NULL DEFAULT '',
  reviewed_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX medical_order_referrals_queue_idx ON medical_order_referrals(next_attempt_at)
  WHERE status IN ('pending', 'processing');
CREATE INDEX medical_order_referrals_doctor_idx ON medical_order_referrals(referring_doctor_id);

ALTER TABLE services ADD COLUMN referral_kind TEXT NOT NULL DEFAULT 'consultation'
  CHECK (referral_kind IN ('consultation', 'treatment'));
UPDATE services SET referral_kind = 'treatment' WHERE id IN
  (SELECT treatment_service_id FROM agreements WHERE direct_treatment);

ALTER TABLE appointments
  ADD COLUMN medical_order_referral_id BIGINT REFERENCES medical_order_referrals(id),
  ADD COLUMN referral_kind TEXT NOT NULL DEFAULT 'consultation'
    CHECK (referral_kind IN ('consultation', 'treatment'));
UPDATE appointments a SET referral_kind = s.referral_kind FROM services s WHERE s.id = a.service_id;
CREATE INDEX appointments_medical_order_referral_idx ON appointments(medical_order_referral_id);

-- One recognition per stored prescription, shared by every reservation using it.
-- Backfill existing uploads as well as handling both web and partner API uploads.
INSERT INTO medical_order_referrals (storage_path, mime_type)
SELECT storage_path, mime_type FROM patient_intake_medical_orders
UNION
SELECT storage_path, mime_type FROM appointment_documents
WHERE purpose = 'medical_order' AND kind = 'file'
ON CONFLICT (storage_path) DO NOTHING;

UPDATE appointments a SET medical_order_referral_id = source.referral_id
FROM (
  SELECT DISTINCT ON (d.appointment_id) d.appointment_id, r.id AS referral_id
  FROM appointment_documents d JOIN medical_order_referrals r USING (storage_path)
  WHERE d.purpose = 'medical_order' AND d.kind = 'file'
  ORDER BY d.appointment_id, d.created_at DESC, d.id DESC
) source WHERE a.id = source.appointment_id;

CREATE FUNCTION queue_medical_order_referral() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE referral_id BIGINT;
BEGIN
  IF TG_TABLE_NAME = 'appointment_documents' THEN
    IF NEW.purpose <> 'medical_order' OR NEW.kind <> 'file' THEN RETURN NEW; END IF;
  END IF;
  INSERT INTO medical_order_referrals (storage_path, mime_type)
    VALUES (NEW.storage_path, NEW.mime_type)
    ON CONFLICT (storage_path) DO UPDATE SET storage_path = EXCLUDED.storage_path
    RETURNING id INTO referral_id;
  IF TG_TABLE_NAME = 'appointment_documents' THEN
    UPDATE appointments SET medical_order_referral_id = referral_id WHERE id = NEW.appointment_id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER intake_referring_doctor AFTER INSERT ON patient_intake_medical_orders
  FOR EACH ROW EXECUTE FUNCTION queue_medical_order_referral();
CREATE TRIGGER appointment_referring_doctor AFTER INSERT ON appointment_documents
  FOR EACH ROW EXECUTE FUNCTION queue_medical_order_referral();

CREATE FUNCTION snapshot_appointment_referral_kind() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  SELECT CASE WHEN EXISTS (SELECT 1 FROM agreements g WHERE g.id = NEW.agreement_id
    AND g.direct_treatment AND g.treatment_service_id = NEW.service_id)
    THEN 'treatment' ELSE s.referral_kind END INTO NEW.referral_kind
  FROM services s WHERE s.id = NEW.service_id;
  RETURN NEW;
END;
$$;
CREATE TRIGGER appointment_referral_kind BEFORE INSERT OR UPDATE OF service_id ON appointments
  FOR EACH ROW EXECUTE FUNCTION snapshot_appointment_referral_kind();

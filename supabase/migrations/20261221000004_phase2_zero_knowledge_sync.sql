-- Step 4: Account-Level Versioned Consent Audit & Zero-Knowledge E2EE Vault Sync
-- 1. public.user_consents: immutable pre-auth / account-level versioned consent rows.
-- 2. public.phase2_vault_keyrings: per-user wrapped DEK blobs (passphrase KEK + recovery key KEK).
-- 3. public.phase2_encrypted_records: 100% client-side AES-256-GCM ciphertext records (zero plaintext PII).

CREATE TABLE IF NOT EXISTS public.user_consents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  consent_version TEXT NOT NULL,
  purpose_scope TEXT NOT NULL DEFAULT 'platform_data_arrangement',
  acknowledgements JSONB NOT NULL DEFAULT '{}'::jsonb,
  accepted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at TIMESTAMPTZ,
  user_agent_hash TEXT
);

CREATE INDEX IF NOT EXISTS idx_user_consents_user_version
  ON public.user_consents (user_id, consent_version, accepted_at DESC);

ALTER TABLE public.user_consents ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS user_consents_select_own ON public.user_consents;
CREATE POLICY user_consents_select_own
  ON public.user_consents
  FOR SELECT
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS user_consents_insert_own ON public.user_consents;
CREATE POLICY user_consents_insert_own
  ON public.user_consents
  FOR INSERT
  WITH CHECK (auth.uid() = user_id AND revoked_at IS NULL);

DROP POLICY IF EXISTS user_consents_revoke_own ON public.user_consents;
CREATE POLICY user_consents_revoke_own
  ON public.user_consents
  FOR UPDATE
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

CREATE OR REPLACE FUNCTION public.guard_user_consents_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.user_id IS DISTINCT FROM OLD.user_id
       OR NEW.consent_version IS DISTINCT FROM OLD.consent_version
       OR NEW.purpose_scope IS DISTINCT FROM OLD.purpose_scope
       OR NEW.acknowledgements IS DISTINCT FROM OLD.acknowledgements
       OR NEW.accepted_at IS DISTINCT FROM OLD.accepted_at
       OR NEW.user_agent_hash IS DISTINCT FROM OLD.user_agent_hash THEN
      RAISE EXCEPTION 'user_consents audit fields are immutable; only revoked_at may be set';
    END IF;
    IF OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS DISTINCT FROM OLD.revoked_at THEN
      RAISE EXCEPTION 'revoked_at cannot be modified once set';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_user_consents ON public.user_consents;
CREATE TRIGGER trg_guard_user_consents
  BEFORE UPDATE ON public.user_consents
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_user_consents_immutability();

-- ---------------------------------------------------------------------------
-- Zero-Knowledge Vault Keyrings (wrapped DEKs only; passphrases never leave device)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.phase2_vault_keyrings (
  user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  key_version INTEGER NOT NULL DEFAULT 2 CHECK (key_version >= 2),
  kdf TEXT NOT NULL DEFAULT 'PBKDF2-SHA256' CHECK (kdf IN ('PBKDF2-SHA256', 'Argon2id')),
  kdf_iterations INTEGER NOT NULL DEFAULT 600000 CHECK (kdf_iterations >= 250000),
  kdf_salt TEXT NOT NULL,
  wrapped_dek TEXT NOT NULL,
  wrapped_dek_iv TEXT NOT NULL,
  recovery_salt TEXT NOT NULL,
  recovery_wrapped_dek TEXT NOT NULL,
  recovery_wrapped_dek_iv TEXT NOT NULL,
  retention_days INTEGER NOT NULL DEFAULT 30 CHECK (retention_days BETWEEN 1 AND 365),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.phase2_vault_keyrings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS phase2_vault_keyrings_select_own ON public.phase2_vault_keyrings;
CREATE POLICY phase2_vault_keyrings_select_own
  ON public.phase2_vault_keyrings
  FOR SELECT
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS phase2_vault_keyrings_insert_own ON public.phase2_vault_keyrings;
CREATE POLICY phase2_vault_keyrings_insert_own
  ON public.phase2_vault_keyrings
  FOR INSERT
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS phase2_vault_keyrings_update_own ON public.phase2_vault_keyrings;
CREATE POLICY phase2_vault_keyrings_update_own
  ON public.phase2_vault_keyrings
  FOR UPDATE
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS phase2_vault_keyrings_delete_own ON public.phase2_vault_keyrings;
CREATE POLICY phase2_vault_keyrings_delete_own
  ON public.phase2_vault_keyrings
  FOR DELETE
  USING (auth.uid() = user_id);

CREATE OR REPLACE FUNCTION public.guard_phase2_vault_keyrings()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.user_id IS DISTINCT FROM OLD.user_id THEN
    RAISE EXCEPTION 'user_id cannot be changed on phase2_vault_keyrings';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_phase2_vault_keyrings ON public.phase2_vault_keyrings;
CREATE TRIGGER trg_guard_phase2_vault_keyrings
  BEFORE INSERT OR UPDATE ON public.phase2_vault_keyrings
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_phase2_vault_keyrings();

-- ---------------------------------------------------------------------------
-- Zero-Knowledge Encrypted Records (100% client-side AES-256-GCM ciphertext)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.phase2_encrypted_records (
  id TEXT NOT NULL,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  hlb_key_hash TEXT NOT NULL,
  record_type TEXT NOT NULL CHECK (record_type IN ('vault_state', 'hlb_bundle', 'household', 'attachment')),
  schema_version INTEGER NOT NULL DEFAULT 2 CHECK (schema_version >= 1),
  iv TEXT NOT NULL,
  ciphertext TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, id)
);

CREATE INDEX IF NOT EXISTS idx_phase2_encrypted_records_user_hlb
  ON public.phase2_encrypted_records (user_id, hlb_key_hash);

ALTER TABLE public.phase2_encrypted_records ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS phase2_encrypted_records_select_own ON public.phase2_encrypted_records;
CREATE POLICY phase2_encrypted_records_select_own
  ON public.phase2_encrypted_records
  FOR SELECT
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS phase2_encrypted_records_insert_own ON public.phase2_encrypted_records;
CREATE POLICY phase2_encrypted_records_insert_own
  ON public.phase2_encrypted_records
  FOR INSERT
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS phase2_encrypted_records_update_own ON public.phase2_encrypted_records;
CREATE POLICY phase2_encrypted_records_update_own
  ON public.phase2_encrypted_records
  FOR UPDATE
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS phase2_encrypted_records_delete_own ON public.phase2_encrypted_records;
CREATE POLICY phase2_encrypted_records_delete_own
  ON public.phase2_encrypted_records
  FOR DELETE
  USING (auth.uid() = user_id);

CREATE OR REPLACE FUNCTION public.guard_phase2_encrypted_records()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.user_id IS DISTINCT FROM OLD.user_id THEN
    RAISE EXCEPTION 'user_id cannot be changed on phase2_encrypted_records';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_phase2_encrypted_records ON public.phase2_encrypted_records;
CREATE TRIGGER trg_guard_phase2_encrypted_records
  BEFORE INSERT OR UPDATE ON public.phase2_encrypted_records
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_phase2_encrypted_records();

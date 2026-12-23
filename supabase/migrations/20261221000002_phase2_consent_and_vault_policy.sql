-- ============================================================================
-- NakshaBot Phase 2 — Step 2: Consent Ledger & Policy Readiness Gates
-- ============================================================================
-- 1. public.phase2_consents:
--      Auditable, revocable per-HLB consent ledger (stores non-PII consent
--      metadata only; no family data or identity numbers are sent here).
-- 2. public.phase2_policy_gates:
--      Admin-controlled readiness gate keeping real household document scans
--      and full sensitive-ID retention OFF by default until the authoritative
--      40 questions, synthetic fixtures, and approved consent/retention policy
--      are signed off.
-- ============================================================================

-- 1. Auditable, revocable consent ledger
CREATE TABLE IF NOT EXISTS public.phase2_consents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  hlb text NOT NULL,
  consent_version integer NOT NULL DEFAULT 2 CHECK (consent_version >= 2),
  policy_version text NOT NULL DEFAULT '2026-12-phase2-v2',
  retention_days integer NOT NULL DEFAULT 30 CHECK (retention_days >= 1 AND retention_days <= 365),
  acknowledgements jsonb NOT NULL DEFAULT '{}'::jsonb,
  respondent_consent_confirmed boolean NOT NULL DEFAULT false,
  granted_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT phase2_consents_user_hlb_unique UNIQUE (user_id, hlb)
);

ALTER TABLE public.phase2_consents ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "phase2_consents_select_own" ON public.phase2_consents;
CREATE POLICY "phase2_consents_select_own"
  ON public.phase2_consents
  FOR SELECT
  USING (auth.uid() = user_id OR public.is_admin());

DROP POLICY IF EXISTS "phase2_consents_insert_own" ON public.phase2_consents;
CREATE POLICY "phase2_consents_insert_own"
  ON public.phase2_consents
  FOR INSERT
  WITH CHECK (
    auth.uid() = user_id
    AND respondent_consent_confirmed = true
    AND consent_version >= 2
    AND (acknowledgements->>'purposeArrangementNotVerification')::boolean = true
    AND (acknowledgements->>'onDeviceOcrAndVaultEncryption')::boolean = true
    AND (acknowledgements->>'sensitiveIdsRedactedByDefault')::boolean = true
    AND (acknowledgements->>'revocableAndRetentionBound')::boolean = true
  );

DROP POLICY IF EXISTS "phase2_consents_update_own" ON public.phase2_consents;
CREATE POLICY "phase2_consents_update_own"
  ON public.phase2_consents
  FOR UPDATE
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

CREATE OR REPLACE FUNCTION public.guard_phase2_consents()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
BEGIN
  NEW.hlb := public.normalize_phase2_hlb(NEW.hlb);
  IF NEW.hlb = '' THEN
    RAISE EXCEPTION 'HLB identifier is required for consent records';
  END IF;
  NEW.updated_at := now();

  IF TG_OP = 'UPDATE' AND current_user IN ('authenticated', 'anon') THEN
    IF NEW.user_id IS DISTINCT FROM OLD.user_id THEN
      RAISE EXCEPTION 'Cannot reassign consent user_id';
    END IF;
    IF NEW.hlb IS DISTINCT FROM OLD.hlb THEN
      RAISE EXCEPTION 'Cannot change consent hlb';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_phase2_consents ON public.phase2_consents;
CREATE TRIGGER trg_guard_phase2_consents
  BEFORE INSERT OR UPDATE ON public.phase2_consents
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_phase2_consents();

-- 2. Readiness & sensitive-ID policy gate (all collection flags OFF by default)
CREATE TABLE IF NOT EXISTS public.phase2_policy_gates (
  scope text PRIMARY KEY CHECK (scope = 'global'),
  real_scans_enabled boolean NOT NULL DEFAULT false,
  authoritative_questions_approved boolean NOT NULL DEFAULT false,
  consent_policy_approved boolean NOT NULL DEFAULT false,
  sensitive_id_retention_authorized boolean NOT NULL DEFAULT false,
  default_retention_days integer NOT NULL DEFAULT 30 CHECK (default_retention_days >= 1 AND default_retention_days <= 365),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES auth.users(id)
);

INSERT INTO public.phase2_policy_gates (
  scope,
  real_scans_enabled,
  authoritative_questions_approved,
  consent_policy_approved,
  sensitive_id_retention_authorized,
  default_retention_days
)
VALUES ('global', false, false, false, false, 30)
ON CONFLICT (scope) DO NOTHING;

ALTER TABLE public.phase2_policy_gates ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "phase2_policy_gates_read" ON public.phase2_policy_gates;
CREATE POLICY "phase2_policy_gates_read"
  ON public.phase2_policy_gates
  FOR SELECT
  USING (true);

CREATE OR REPLACE FUNCTION public.admin_update_phase2_policy_gates(
  p_real_scans_enabled boolean DEFAULT NULL,
  p_authoritative_questions_approved boolean DEFAULT NULL,
  p_consent_policy_approved boolean DEFAULT NULL,
  p_sensitive_id_retention_authorized boolean DEFAULT NULL,
  p_default_retention_days integer DEFAULT NULL
)
RETURNS public.phase2_policy_gates
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row public.phase2_policy_gates;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Forbidden: admin access required';
  END IF;

  -- Refuse enabling real scans unless both authoritative questions and the
  -- consent/retention policy have been explicitly approved.
  SELECT * INTO v_row FROM public.phase2_policy_gates WHERE scope = 'global' FOR UPDATE;

  IF COALESCE(p_real_scans_enabled, v_row.real_scans_enabled) = true AND (
    COALESCE(p_authoritative_questions_approved, v_row.authoritative_questions_approved) = false
    OR COALESCE(p_consent_policy_approved, v_row.consent_policy_approved) = false
  ) THEN
    RAISE EXCEPTION 'Cannot enable real scans until authoritative questions and consent/retention policy are approved';
  END IF;

  UPDATE public.phase2_policy_gates
  SET
    real_scans_enabled = COALESCE(p_real_scans_enabled, real_scans_enabled),
    authoritative_questions_approved = COALESCE(p_authoritative_questions_approved, authoritative_questions_approved),
    consent_policy_approved = COALESCE(p_consent_policy_approved, consent_policy_approved),
    sensitive_id_retention_authorized = COALESCE(p_sensitive_id_retention_authorized, sensitive_id_retention_authorized),
    default_retention_days = COALESCE(p_default_retention_days, default_retention_days),
    updated_at = now(),
    updated_by = auth.uid()
  WHERE scope = 'global'
  RETURNING * INTO v_row;

  RETURN v_row;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_update_phase2_policy_gates(boolean, boolean, boolean, boolean, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_update_phase2_policy_gates(boolean, boolean, boolean, boolean, integer) TO authenticated;

-- Step 3: User HLB Curation & Deduplication Selections
-- Persists which HLB records are active/canonical vs rejected/archived per user,
-- keeping the Main Dashboard and Phase 2 HLB selector clean across modes.

CREATE TABLE IF NOT EXISTS public.user_hlb_selections (
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  hlb_key TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'rejected', 'archived')),
  canonical_source_id TEXT,
  canonical_mode TEXT CHECK (
    canonical_mode IS NULL OR canonical_mode IN ('desk', 'canvas', 'sat-extractor', 'live', 'assigned')
  ),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, hlb_key)
);

CREATE INDEX IF NOT EXISTS idx_user_hlb_selections_user_status
  ON public.user_hlb_selections (user_id, status);

ALTER TABLE public.user_hlb_selections ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS user_hlb_selections_select_own ON public.user_hlb_selections;
CREATE POLICY user_hlb_selections_select_own
  ON public.user_hlb_selections
  FOR SELECT
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS user_hlb_selections_insert_own ON public.user_hlb_selections;
CREATE POLICY user_hlb_selections_insert_own
  ON public.user_hlb_selections
  FOR INSERT
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS user_hlb_selections_update_own ON public.user_hlb_selections;
CREATE POLICY user_hlb_selections_update_own
  ON public.user_hlb_selections
  FOR UPDATE
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS user_hlb_selections_delete_own ON public.user_hlb_selections;
CREATE POLICY user_hlb_selections_delete_own
  ON public.user_hlb_selections
  FOR DELETE
  USING (auth.uid() = user_id);

CREATE OR REPLACE FUNCTION public.guard_user_hlb_selections()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.user_id IS DISTINCT FROM OLD.user_id) THEN
    RAISE EXCEPTION 'user_id cannot be changed on user_hlb_selections';
  END IF;

  -- Preserve invalid:<sourceId> keys for rejecting malformed maps; normalize valid HLB keys.
  IF left(NEW.hlb_key, 8) <> 'invalid:' THEN
    NEW.hlb_key := upper(regexp_replace(
      regexp_replace(btrim(COALESCE(NEW.hlb_key, '')), '^HLB[\s\-_:]*', '', 'i'),
      '\s+',
      '',
      'g'
    ));
  END IF;

  IF btrim(COALESCE(NEW.hlb_key, '')) = '' THEN
    RAISE EXCEPTION 'hlb_key cannot be empty';
  END IF;

  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_user_hlb_selections ON public.user_hlb_selections;
CREATE TRIGGER trg_guard_user_hlb_selections
  BEFORE INSERT OR UPDATE ON public.user_hlb_selections
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_user_hlb_selections();

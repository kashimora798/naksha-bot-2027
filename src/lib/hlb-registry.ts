import { normalizeHlb } from './phase-two';
import { supabase } from './supabase';
import type { SurveySession } from './idb';

export type HlbSourceMode = 'desk' | 'canvas' | 'sat-extractor' | 'live' | 'assigned';
export type HlbQualityStatus = 'complete' | 'incomplete' | 'failed';
export type HlbSelectionStatus = 'active' | 'rejected' | 'archived';

export interface RegistryProjectInput {
  id: string;
  user_id?: string;
  name?: string;
  data?: {
    hlbNumber?: string;
    district?: string;
    state?: string;
    mode?: string;
    boundaryClosed?: boolean;
    boundaryPins?: unknown[];
    symbols?: Array<{ symbol_type?: string; number?: number | string | null }>;
    deletedUI?: boolean;
    [key: string]: unknown;
  };
  created_at?: string;
  updated_at?: string;
  payment_status?: string;
  export_count?: number;
  isAssigned?: boolean;
}

export interface HlbSelectionRecord {
  hlbKey: string;
  status: HlbSelectionStatus;
  canonicalSourceId?: string | null;
  canonicalMode?: HlbSourceMode | null;
  updatedAt: string;
}

export interface HlbCandidate {
  sourceId: string;
  sourceKind: 'project' | 'live_session';
  mode: HlbSourceMode;
  rawHlb: string;
  hlbKey: string;
  name: string;
  location: string;
  housesTotal: number;
  housesNumbered: number;
  boundaryClosed: boolean;
  exportCount: number;
  updatedAt: string;
  updatedAtMs: number;
  quality: HlbQualityStatus;
  qualityReasons: string[];
  isAssigned: boolean;
  project?: RegistryProjectInput;
  liveSession?: SurveySession;
}

export interface HlbGroup {
  groupKey: string;
  hlbKey: string;
  isValidHlb: boolean;
  candidates: HlbCandidate[];
  canonical: HlbCandidate;
  hasDuplicates: boolean;
  selectionStatus: HlbSelectionStatus;
  userExplicitlyKept: boolean;
  needsReview: boolean;
  reviewReasons: string[];
}

export interface HlbRegistryResult {
  /** Cleanly deduplicated, active HLBs ready for main dashboard & Phase 2. */
  activeReady: HlbGroup[];
  /** Duplicate, incomplete, or failed active HLBs awaiting user curation. */
  reviewQueue: HlbGroup[];
  /** HLBs explicitly rejected or archived by the user (restorable). */
  hiddenGroups: HlbGroup[];
  /** All groups keyed by groupKey. */
  allGroups: HlbGroup[];
  /** Set of sourceIds belonging to rejected/archived groups (for dashboard filtering). */
  rejectedSourceIds: Set<string>;
}

const HOUSE_SYMBOL_TYPES = new Set([
  'pucca_house',
  'kutcha_house',
  'apartment',
  'non_residential',
]);

const INVALID_HLB_PLACEHOLDERS = new Set([
  '',
  'DRAFT',
  'LIVE',
  'TEST',
  'DEMO',
  'TEMP',
  'NONE',
  'NA',
  'N/A',
  'NULL',
  'UNDEFINED',
  'UNTITLED',
  'UNKNOWN',
  '0',
  '00',
  '000',
  '0000',
]);

export function isValidHlbCode(raw: string | null | undefined): boolean {
  const normalized = normalizeHlb(raw);
  if (!normalized || normalized.length < 2) return false;
  if (INVALID_HLB_PLACEHOLDERS.has(normalized)) return false;
  if (!/[A-Z0-9]/.test(normalized)) return false;
  return true;
}

export function detectProjectMode(project: RegistryProjectInput): HlbSourceMode {
  if (project.isAssigned) return 'assigned';
  const rawMode = String(project.data?.mode || '').toLowerCase();
  if (rawMode === 'canvas') return 'canvas';
  if (rawMode === 'sat-extractor' || rawMode === 'satellite') return 'sat-extractor';
  return 'desk';
}

export function formatModeLabel(mode: HlbSourceMode): string {
  switch (mode) {
    case 'canvas':
      return 'Block Canvas';
    case 'sat-extractor':
      return 'Satellite Auto-Map';
    case 'live':
      return 'Field Survey';
    case 'assigned':
      return 'Assigned Map';
    case 'desk':
    default:
      return 'Desk Map';
  }
}

function parseTimestampMs(raw?: string | number | null): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (typeof raw === 'string' && raw) {
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

/** Reads an HLB code out of a map name like "HLB 0042 – Ward 3" when the field is empty. */
export function hlbFromProjectName(name?: string | null): string {
  const match = String(name || '').match(/\bHLB\s*[-:#]?\s*([A-Z0-9]{1,8})\b/i);
  return match ? match[1] : '';
}

export function classifyProjectCandidate(project: RegistryProjectInput): HlbCandidate {
  const rawHlb = String(project.data?.hlbNumber || '').trim() || hlbFromProjectName(project.name);
  const hlbKey = normalizeHlb(rawHlb);
  const validHlb = isValidHlbCode(rawHlb);
  const mode = detectProjectMode(project);

  const symbols = Array.isArray(project.data?.symbols) ? project.data!.symbols! : [];
  const houses = symbols.filter(s => s && HOUSE_SYMBOL_TYPES.has(String(s.symbol_type || '')));
  const housesTotal = houses.length;
  const housesNumbered = houses.filter(s => s.number !== null && s.number !== undefined && String(s.number).trim() !== '').length;
  const boundaryPinsCount = Array.isArray(project.data?.boundaryPins) ? project.data!.boundaryPins!.length : 0;
  const boundaryClosed = Boolean(project.data?.boundaryClosed) || boundaryPinsCount >= 3;
  const exportCount = typeof project.export_count === 'number' && Number.isFinite(project.export_count) ? project.export_count : 0;

  const updatedAt = project.updated_at || project.created_at || new Date(0).toISOString();
  const updatedAtMs = parseTimestampMs(updatedAt);
  const location = [project.data?.district, project.data?.state].filter(Boolean).join(', ');

  const qualityReasons: string[] = [];
  let quality: HlbQualityStatus;

  if (!validHlb) {
    quality = 'failed';
    qualityReasons.push(rawHlb ? `Invalid or placeholder HLB code ("${rawHlb}")` : 'Missing HLB code');
  } else if (
    exportCount > 0 ||
    (housesTotal > 0 && housesNumbered === housesTotal) ||
    (boundaryClosed && housesTotal > 0)
  ) {
    quality = 'complete';
  } else {
    quality = 'incomplete';
    if (!boundaryClosed && mode !== 'canvas') {
      qualityReasons.push('Boundary not closed');
    }
    if (housesTotal === 0) {
      qualityReasons.push('No houses placed yet');
    } else if (housesNumbered < housesTotal) {
      qualityReasons.push(`${housesNumbered}/${housesTotal} houses numbered`);
    }
  }

  return {
    sourceId: project.id,
    sourceKind: 'project',
    mode,
    rawHlb,
    hlbKey,
    name: project.name?.trim() || (validHlb ? `HLB ${hlbKey}` : 'Untitled Map'),
    location,
    housesTotal,
    housesNumbered,
    boundaryClosed,
    exportCount,
    updatedAt,
    updatedAtMs,
    quality,
    qualityReasons,
    isAssigned: Boolean(project.isAssigned),
    project,
  };
}

export function classifyLiveSessionCandidate(session: SurveySession): HlbCandidate {
  const rawHlb = String(session.hlb_number || '').trim();
  const hlbKey = normalizeHlb(rawHlb);
  const validHlb = isValidHlbCode(rawHlb);
  const housesTotal = typeof session.houses_count === 'number' && Number.isFinite(session.houses_count) ? session.houses_count : 0;
  const boundaryClosed = Boolean(session.polygon_geojson);
  const updatedAtMs = parseTimestampMs(session.startTime || session.created_at);
  const updatedAt = session.created_at || new Date(updatedAtMs || 0).toISOString();

  const qualityReasons: string[] = [];
  let quality: HlbQualityStatus;

  if (!validHlb) {
    quality = 'failed';
    qualityReasons.push(rawHlb ? `Invalid or placeholder HLB code ("${rawHlb}")` : 'Missing HLB code');
  } else if (session.state === 'completed' && (housesTotal > 0 || boundaryClosed)) {
    quality = 'complete';
  } else {
    quality = 'incomplete';
    if (session.state !== 'completed') {
      qualityReasons.push(`Field survey ${session.state}`);
    }
    if (housesTotal === 0) {
      qualityReasons.push('No houses recorded');
    }
  }

  return {
    sourceId: `live:${session.session_id}`,
    sourceKind: 'live_session',
    mode: 'live',
    rawHlb,
    hlbKey,
    name: session.location_name?.trim() || (validHlb ? `Field Survey · HLB ${hlbKey}` : 'Untitled Field Survey'),
    location: session.location_name?.trim() || 'Field Survey (this device)',
    housesTotal,
    housesNumbered: housesTotal,
    boundaryClosed,
    exportCount: 0,
    updatedAt,
    updatedAtMs,
    quality,
    qualityReasons,
    isAssigned: false,
    liveSession: session,
  };
}

const QUALITY_RANK: Record<HlbQualityStatus, number> = {
  complete: 3,
  incomplete: 2,
  failed: 1,
};

export function compareCandidates(a: HlbCandidate, b: HlbCandidate): number {
  const qualityDiff = QUALITY_RANK[b.quality] - QUALITY_RANK[a.quality];
  if (qualityDiff !== 0) return qualityDiff;
  if (b.exportCount !== a.exportCount) return b.exportCount - a.exportCount;
  if (b.housesNumbered !== a.housesNumbered) return b.housesNumbered - a.housesNumbered;
  if (b.housesTotal !== a.housesTotal) return b.housesTotal - a.housesTotal;
  return b.updatedAtMs - a.updatedAtMs;
}

export function buildHlbRegistry(params: {
  projects?: RegistryProjectInput[];
  assignedProjects?: RegistryProjectInput[];
  liveSessions?: SurveySession[];
  selections?: Record<string, HlbSelectionRecord>;
}): HlbRegistryResult {
  const selections = params.selections || {};
  const seenProjectIds = new Set<string>();
  const candidates: HlbCandidate[] = [];

  for (const project of params.projects || []) {
    if (!project || project.data?.deletedUI) continue;
    if (seenProjectIds.has(project.id)) continue;
    seenProjectIds.add(project.id);
    candidates.push(classifyProjectCandidate(project));
  }

  for (const assigned of params.assignedProjects || []) {
    if (!assigned || assigned.data?.deletedUI) continue;
    if (seenProjectIds.has(assigned.id)) continue;
    seenProjectIds.add(assigned.id);
    candidates.push(classifyProjectCandidate({ ...assigned, isAssigned: true }));
  }

  for (const session of params.liveSessions || []) {
    if (!session) continue;
    candidates.push(classifyLiveSessionCandidate(session));
  }

  const grouped = new Map<string, HlbCandidate[]>();
  for (const candidate of candidates) {
    const valid = isValidHlbCode(candidate.rawHlb);
    const groupKey = valid ? candidate.hlbKey : `invalid:${candidate.sourceId}`;
    const list = grouped.get(groupKey) || [];
    list.push(candidate);
    grouped.set(groupKey, list);
  }

  const allGroups: HlbGroup[] = [];
  const activeReady: HlbGroup[] = [];
  const reviewQueue: HlbGroup[] = [];
  const hiddenGroups: HlbGroup[] = [];
  const rejectedSourceIds = new Set<string>();

  for (const [groupKey, list] of grouped.entries()) {
    const sorted = [...list].sort(compareCandidates);
    const isValidHlb = !groupKey.startsWith('invalid:');
    const hlbKey = isValidHlb ? groupKey : '';
    const selection = selections[groupKey] || (hlbKey ? selections[hlbKey] : undefined);
    const selectionStatus: HlbSelectionStatus = selection?.status || 'active';

    const preferredCanonical = selection?.canonicalSourceId
      ? sorted.find(c => c.sourceId === selection.canonicalSourceId)
      : undefined;
    const canonical = preferredCanonical || sorted[0];
    const hasDuplicates = sorted.length > 1;
    const userExplicitlyKept = Boolean(selection && selection.status === 'active');

    const reviewReasons: string[] = [];
    if (hasDuplicates && !selection?.canonicalSourceId) {
      reviewReasons.push(`${sorted.length} copies across modes — pick one to keep`);
    }
    if (canonical.quality === 'failed') {
      reviewReasons.push(...canonical.qualityReasons);
    } else if (canonical.quality === 'incomplete' && !userExplicitlyKept) {
      reviewReasons.push(...canonical.qualityReasons);
    }

    const needsReview =
      selectionStatus === 'active' &&
      (canonical.quality === 'failed' ||
        (canonical.quality === 'incomplete' && !userExplicitlyKept) ||
        (hasDuplicates && !selection?.canonicalSourceId));

    const group: HlbGroup = {
      groupKey,
      hlbKey,
      isValidHlb,
      candidates: sorted,
      canonical,
      hasDuplicates,
      selectionStatus,
      userExplicitlyKept,
      needsReview,
      reviewReasons,
    };

    allGroups.push(group);

    if (selectionStatus !== 'active') {
      hiddenGroups.push(group);
      for (const candidate of sorted) {
        rejectedSourceIds.add(candidate.sourceId);
      }
    } else {
      if (isValidHlb && (canonical.quality === 'complete' || userExplicitlyKept)) {
        activeReady.push(group);
      }
      if (needsReview) {
        reviewQueue.push(group);
      }
      // If the user picked a specific canonical candidate for a duplicate HLB,
      // treat the non-canonical duplicate project cards as superseded on the dashboard.
      if (hasDuplicates && selection?.canonicalSourceId) {
        for (const candidate of sorted) {
          if (candidate.sourceId !== canonical.sourceId) {
            rejectedSourceIds.add(candidate.sourceId);
          }
        }
      }
    }
  }

  // Sort activeReady & reviewQueue newest-updated first for deterministic UI
  activeReady.sort((a, b) => b.canonical.updatedAtMs - a.canonical.updatedAtMs);
  reviewQueue.sort((a, b) => {
    // Surface failed & duplicate items first, then newest
    const score = (g: HlbGroup) => (g.canonical.quality === 'failed' ? 3 : g.hasDuplicates ? 2 : 1);
    const diff = score(b) - score(a);
    return diff !== 0 ? diff : b.canonical.updatedAtMs - a.canonical.updatedAtMs;
  });
  hiddenGroups.sort((a, b) => b.canonical.updatedAtMs - a.canonical.updatedAtMs);

  return {
    activeReady,
    reviewQueue,
    hiddenGroups,
    allGroups,
    rejectedSourceIds,
  };
}

// ---------------------------------------------------------------------------
// User-scoped local cache + Supabase persistence for user_hlb_selections
// ---------------------------------------------------------------------------

function localSelectionKey(userId?: string | null): string {
  return `nakshabot_hlb_selections_v1_${userId || 'guest'}`;
}

export function loadLocalHlbSelections(userId?: string | null): Record<string, HlbSelectionRecord> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(localSelectionKey(userId));
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, HlbSelectionRecord>) : {};
  } catch {
    return {};
  }
}

export function saveLocalHlbSelections(
  userId: string | null | undefined,
  selections: Record<string, HlbSelectionRecord>,
): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(localSelectionKey(userId), JSON.stringify(selections));
  } catch {
    // ignore storage quota errors
  }
}

export async function fetchUserHlbSelections(
  userId: string,
): Promise<Record<string, HlbSelectionRecord>> {
  const local = loadLocalHlbSelections(userId);
  try {
    const { data, error } = await supabase
      .from('user_hlb_selections')
      .select('hlb_key, status, canonical_source_id, canonical_mode, updated_at')
      .eq('user_id', userId);
    if (error || !Array.isArray(data)) return local;

    const merged: Record<string, HlbSelectionRecord> = { ...local };
    for (const row of data) {
      const key = String(row.hlb_key || '').trim();
      if (!key) continue;
      merged[key] = {
        hlbKey: key,
        status: (row.status === 'rejected' || row.status === 'archived' ? row.status : 'active'),
        canonicalSourceId: row.canonical_source_id || null,
        canonicalMode: (row.canonical_mode as HlbSourceMode | null) || null,
        updatedAt: String(row.updated_at || new Date().toISOString()),
      };
    }
    saveLocalHlbSelections(userId, merged);
    return merged;
  } catch {
    return local;
  }
}

export async function persistUserHlbSelection(
  userId: string | null | undefined,
  current: Record<string, HlbSelectionRecord>,
  selection: HlbSelectionRecord,
): Promise<Record<string, HlbSelectionRecord>> {
  const next: Record<string, HlbSelectionRecord> = {
    ...current,
    [selection.hlbKey]: selection,
  };
  saveLocalHlbSelections(userId, next);

  if (userId) {
    try {
      await supabase.from('user_hlb_selections').upsert(
        {
          user_id: userId,
          hlb_key: selection.hlbKey,
          status: selection.status,
          canonical_source_id: selection.canonicalSourceId || null,
          canonical_mode: selection.canonicalMode || null,
          updated_at: selection.updatedAt,
        },
        { onConflict: 'user_id,hlb_key' },
      );
    } catch {
      // keep local selection even when offline or before migration is applied
    }
  }

  return next;
}

// ---------------------------------------------------------------------------
// Account HLB limit: each account works on at most 3 HLBs (3 × 10 free
// households = 30 free trials). Existing HLBs above the limit stay visible.
// ---------------------------------------------------------------------------

export const MAX_HLBS_PER_ACCOUNT = 3;

/**
 * Distinct HLB codes this account has created (own maps, own field surveys and
 * Phase 2 records). Admin-assigned maps are not counted against the limit.
 */
export function ownedHlbKeys(registry: HlbRegistryResult, phaseTwoHlbs: string[] = []): string[] {
  const keys = new Set<string>();
  for (const group of registry.allGroups) {
    if (!group.isValidHlb || group.selectionStatus !== 'active') continue;
    if (group.candidates.some(candidate => !candidate.isAssigned)) keys.add(group.hlbKey);
  }
  for (const raw of phaseTwoHlbs) {
    if (isValidHlbCode(raw)) keys.add(normalizeHlb(raw));
  }
  return Array.from(keys);
}

export function checkCanAddHlb(
  ownedKeys: string[],
  rawHlb: string,
  limit = MAX_HLBS_PER_ACCOUNT,
): { ok: true; hlb: string; isExisting: boolean } | { ok: false; reason: string } {
  const hlb = normalizeHlb(rawHlb);
  if (!isValidHlbCode(rawHlb)) {
    return { ok: false, reason: 'Enter the HLB number from your assignment, e.g. 0042.' };
  }
  if (ownedKeys.includes(hlb)) return { ok: true, hlb, isExisting: true };
  if (ownedKeys.length >= limit) {
    return {
      ok: false,
      reason: `You can work on up to ${limit} HLBs. Open one of your HLBs below instead.`,
    };
  }
  return { ok: true, hlb, isExisting: false };
}

import { describe, expect, it } from 'vitest';
import {
  buildHlbRegistry,
  classifyLiveSessionCandidate,
  classifyProjectCandidate,
  compareCandidates,
  isValidHlbCode,
  type HlbSelectionRecord,
  type RegistryProjectInput,
} from '../hlb-registry';
import type { SurveySession } from '../idb';

function makeProject(overrides: Partial<RegistryProjectInput> = {}): RegistryProjectInput {
  return {
    id: 'proj-1',
    name: 'Ward 4 · HLB 0042',
    updated_at: '2026-12-20T10:00:00.000Z',
    created_at: '2026-12-19T10:00:00.000Z',
    export_count: 0,
    data: {
      hlbNumber: '0042',
      district: 'Patna',
      state: 'Bihar',
      boundaryClosed: true,
      symbols: [
        { symbol_type: 'pucca_house', number: 1 },
        { symbol_type: 'kutcha_house', number: 2 },
      ],
    },
    ...overrides,
  };
}

function makeLiveSession(overrides: Partial<SurveySession> = {}): SurveySession {
  return {
    session_id: 'live-1',
    hlb_number: '0077',
    state: 'completed',
    created_at: '2026-12-20T12:00:00.000Z',
    startTime: Date.parse('2026-12-20T12:00:00.000Z'),
    location_name: 'Kankarbagh Block',
    houses_count: 14,
    polygon_geojson: '{"type":"Polygon","coordinates":[]}',
    ...overrides,
  };
}

describe('hlb-registry', () => {
  it('validates HLB codes and rejects empty or placeholder strings', () => {
    expect(isValidHlbCode('0042')).toBe(true);
    expect(isValidHlbCode('HLB 0042')).toBe(true);
    expect(isValidHlbCode('WARD-12A')).toBe(true);

    expect(isValidHlbCode('')).toBe(false);
    expect(isValidHlbCode('   ')).toBe(false);
    // Short numbers are padded ("1" -> "0001"), so they are real HLB numbers.
    expect(isValidHlbCode('1')).toBe(true);
    expect(isValidHlbCode('A')).toBe(false);
    expect(isValidHlbCode('DRAFT')).toBe(false);
    expect(isValidHlbCode('LIVE')).toBe(false);
    expect(isValidHlbCode('test')).toBe(false);
    expect(isValidHlbCode('0000')).toBe(false);
    expect(isValidHlbCode('unknown')).toBe(false);
  });

  it('classifies projects across modes and quality states', () => {
    const completeDesk = classifyProjectCandidate(makeProject());
    expect(completeDesk.mode).toBe('desk');
    expect(completeDesk.quality).toBe('complete');
    expect(completeDesk.housesTotal).toBe(2);
    expect(completeDesk.housesNumbered).toBe(2);

    const incompleteCanvas = classifyProjectCandidate(
      makeProject({
        id: 'proj-canvas',
        data: { hlbNumber: '0099', mode: 'canvas', boundaryClosed: false, symbols: [] },
      }),
    );
    expect(incompleteCanvas.mode).toBe('canvas');
    expect(incompleteCanvas.quality).toBe('incomplete');
    expect(incompleteCanvas.qualityReasons).toContain('No houses placed yet');

    const satComplete = classifyProjectCandidate(
      makeProject({
        id: 'proj-sat',
        export_count: 1,
        data: { hlbNumber: '0101', mode: 'sat-extractor', symbols: [] },
      }),
    );
    expect(satComplete.mode).toBe('sat-extractor');
    expect(satComplete.quality).toBe('complete');

    const failedDraft = classifyProjectCandidate(
      makeProject({
        id: 'proj-bad',
        data: { hlbNumber: 'DRAFT', symbols: [] },
      }),
    );
    expect(failedDraft.quality).toBe('failed');
  });

  it('classifies live GPS sessions as complete, incomplete, or failed', () => {
    const completed = classifyLiveSessionCandidate(makeLiveSession());
    expect(completed.mode).toBe('live');
    expect(completed.quality).toBe('complete');

    const paused = classifyLiveSessionCandidate(
      makeLiveSession({ session_id: 'live-2', state: 'paused', houses_count: 0, polygon_geojson: undefined }),
    );
    expect(paused.quality).toBe('incomplete');

    const bad = classifyLiveSessionCandidate(
      makeLiveSession({ session_id: 'live-3', hlb_number: 'unknown' }),
    );
    expect(bad.quality).toBe('failed');
  });

  it('ranks newest and most-complete duplicate first, fixing oldest-overwrites-newest', () => {
    const newest = makeProject({
      id: 'proj-newest',
      name: 'Newest Copy',
      updated_at: '2026-12-21T09:00:00.000Z',
      export_count: 2,
      data: {
        hlbNumber: 'HLB 0042',
        boundaryClosed: true,
        symbols: [
          { symbol_type: 'pucca_house', number: 1 },
          { symbol_type: 'pucca_house', number: 2 },
          { symbol_type: 'pucca_house', number: 3 },
        ],
      },
    });
    const oldest = makeProject({
      id: 'proj-oldest',
      name: 'Oldest Copy',
      updated_at: '2026-12-01T09:00:00.000Z',
      export_count: 0,
      data: {
        hlbNumber: '0042',
        boundaryClosed: true,
        symbols: [{ symbol_type: 'pucca_house', number: 1 }],
      },
    });

    // Even when ordered [newest, oldest] (Supabase updated_at DESC), newest must win
    const registryDesc = buildHlbRegistry({ projects: [newest, oldest] });
    expect(registryDesc.activeReady).toHaveLength(1);
    expect(registryDesc.activeReady[0].hlbKey).toBe('0042');
    expect(registryDesc.activeReady[0].canonical.sourceId).toBe('proj-newest');
    expect(registryDesc.activeReady[0].hasDuplicates).toBe(true);
    expect(registryDesc.reviewQueue).toHaveLength(1);

    // Same winner when ordered [oldest, newest]
    const registryAsc = buildHlbRegistry({ projects: [oldest, newest] });
    expect(registryAsc.activeReady[0].canonical.sourceId).toBe('proj-newest');

    expect(compareCandidates(classifyProjectCandidate(newest), classifyProjectCandidate(oldest))).toBeLessThan(0);
  });

  it('respects user canonical selection and hides superseded duplicates', () => {
    const copyA = makeProject({
      id: 'proj-a',
      name: 'Desk Copy',
      updated_at: '2026-12-21T10:00:00.000Z',
    });
    const copyB = makeProject({
      id: 'proj-b',
      name: 'Canvas Copy',
      updated_at: '2026-12-20T10:00:00.000Z',
      data: { ...copyA.data, mode: 'canvas' },
    });

    const selections: Record<string, HlbSelectionRecord> = {
      '0042': {
        hlbKey: '0042',
        status: 'active',
        canonicalSourceId: 'proj-b',
        canonicalMode: 'canvas',
        updatedAt: '2026-12-21T11:00:00.000Z',
      },
    };

    const registry = buildHlbRegistry({
      projects: [copyA, copyB],
      selections,
    });

    expect(registry.activeReady).toHaveLength(1);
    expect(registry.activeReady[0].canonical.sourceId).toBe('proj-b');
    expect(registry.activeReady[0].needsReview).toBe(false);
    expect(registry.reviewQueue).toHaveLength(0);
    expect(registry.rejectedSourceIds.has('proj-a')).toBe(true);
    expect(registry.rejectedSourceIds.has('proj-b')).toBe(false);
  });

  it('partitions failed/incomplete HLBs into reviewQueue and rejected HLBs into hiddenGroups', () => {
    const ready = makeProject({ id: 'proj-ready', data: { hlbNumber: '0042', boundaryClosed: true, symbols: [{ symbol_type: 'pucca_house', number: 1 }] } });
    const incomplete = makeProject({ id: 'proj-inc', data: { hlbNumber: '0055', boundaryClosed: false, symbols: [] } });
    const invalid = makeProject({ id: 'proj-bad', data: { hlbNumber: 'TEST', symbols: [] } });
    const deleted = makeProject({ id: 'proj-del', data: { hlbNumber: '0088', deletedUI: true } });

    const beforeReject = buildHlbRegistry({
      projects: [ready, incomplete, invalid, deleted],
      assignedProjects: [ready], // duplicate id should not double-count
      liveSessions: [makeLiveSession()],
    });

    expect(beforeReject.activeReady.map(g => g.hlbKey).sort()).toEqual(['0042', '0077']);
    expect(beforeReject.reviewQueue.map(g => g.groupKey).sort()).toEqual(['0055', 'invalid:proj-bad']);
    expect(beforeReject.hiddenGroups).toHaveLength(0);

    const afterReject = buildHlbRegistry({
      projects: [ready, incomplete, invalid],
      selections: {
        '0055': { hlbKey: '0055', status: 'rejected', updatedAt: '2026-12-21T12:00:00.000Z' },
        'invalid:proj-bad': { hlbKey: 'invalid:proj-bad', status: 'rejected', updatedAt: '2026-12-21T12:00:00.000Z' },
      },
    });

    expect(afterReject.reviewQueue).toHaveLength(0);
    expect(afterReject.hiddenGroups).toHaveLength(2);
    expect(afterReject.rejectedSourceIds.has('proj-inc')).toBe(true);
    expect(afterReject.rejectedSourceIds.has('proj-bad')).toBe(true);
    expect(afterReject.rejectedSourceIds.has('proj-ready')).toBe(false);
  });
});

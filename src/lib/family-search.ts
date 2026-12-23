/**
 * NakshaBot Phase 2 — On-device household & member search.
 *
 * - Case-insensitive, trims and ignores extra spaces/punctuation, Latin-diacritics-insensitive
 *   ("José" == "jose"), Devanagari-aware with nukta / chandrabindu folding ("लड़का" == "लडका",
 *   "माँ" == "मां") — all via `foldMatchText` from family-tree.ts.
 * - Matches the household name, any member name, relation words in English, Hindi or Hinglish
 *   ("बेटा" finds sons, "son" finds "Son / पुत्र") and HLB / house-number text.
 * - Ranking: name starts with the query (3) > a word starts with the query (2) >
 *   substring (1); ties by household `updatedAt` descending, then input order.
 * - Privacy: never reads sensitive ID fields (aadhaarNumber, voterIdNumber, passportNumber,
 *   drivingLicence, bankAccounts, mobileNumber) — only the fields listed above.
 */

import { normalizeHlb, type FamilyMember, type FamilyRecord } from './phase-two';
import {
  foldMatchText,
  kinshipRolesForQuery,
  memberKinshipRole,
  resolveHeadMemberId,
  type KinshipRole,
} from './family-tree';

/** 0 = no match, 1 = substring, 2 = word start / relation word, 3 = name starts with query. */
export type SearchRank = 0 | 1 | 2 | 3;

export const SEARCH_RANK = {
  none: 0,
  substring: 1,
  wordStart: 2,
  nameStart: 3,
} as const satisfies Record<string, SearchRank>;

/** Optional house-number style fields read if present on a household record. */
const HOUSE_TEXT_KEYS = ['houseNumber', 'censusHouseNumber', 'houseNo', 'buildingNumber'] as const;

/** `foldMatchText` plus punctuation -> single spaces, so "HLB-0042" matches "hlb 0042". */
export function foldSearchText(input: string | null | undefined): string {
  return foldMatchText(input)
    .replace(/'/g, '')
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim();
}

function textRank(candidate: string, query: string, isName: boolean): SearchRank {
  if (!candidate || !query) return 0;
  if (candidate.startsWith(query)) return isName ? 3 : 2;
  if (candidate.includes(` ${query}`)) return 2;
  if (candidate.includes(query)) return 1;
  return 0;
}

/** Whole name plus each bilingual part ("रामुआ / Ramua" -> "रामुआ ramua", "रामुआ", "ramua"). */
function nameCandidates(name: string | undefined): string[] {
  const raw = String(name ?? '');
  const parts = raw.split(/[/|,()]+/).map(foldSearchText);
  return Array.from(new Set([foldSearchText(raw), ...parts].filter(Boolean)));
}

function nameRank(name: string | undefined, query: string): SearchRank {
  let best: SearchRank = 0;
  for (const candidate of nameCandidates(name)) {
    const rank = textRank(candidate, query, true);
    if (rank > best) best = rank;
  }
  return best;
}

function memberRank(
  member: FamilyMember,
  query: string,
  queryRoles: ReadonlySet<KinshipRole>,
  headMemberId: string | undefined,
): SearchRank {
  const byName = nameRank(member.fields?.name, query);
  if (byName === 3 || queryRoles.size === 0) return byName;
  const byRelation: SearchRank = queryRoles.has(memberKinshipRole(member, headMemberId)) ? 2 : 0;
  return byRelation > byName ? byRelation : byName;
}

function locationTexts(family: FamilyRecord): string[] {
  const texts: string[] = [];
  if (family.hlb) {
    const normalized = normalizeHlb(family.hlb);
    for (const hlb of new Set([family.hlb, normalized])) {
      if (hlb) texts.push(foldSearchText(hlb), foldSearchText(`HLB ${hlb}`));
    }
  }
  const record = family as unknown as Record<string, unknown>;
  for (const key of HOUSE_TEXT_KEYS) {
    const value = record[key];
    if (typeof value === 'string' || typeof value === 'number') texts.push(foldSearchText(String(value)));
  }
  return texts.filter(Boolean);
}

function householdRank(family: FamilyRecord, query: string, queryRoles: ReadonlySet<KinshipRole>): SearchRank {
  let best = nameRank(family.name, query);
  const members = family.members || [];
  const headId = members.length > 0 ? resolveHeadMemberId(members, family.headMemberId) : undefined;
  for (const member of members) {
    if (best === 3) return best;
    const rank = memberRank(member, query, queryRoles, headId ?? '');
    if (rank > best) best = rank;
  }
  for (const text of locationTexts(family)) {
    const rank = textRank(text, query, false);
    if (rank > best) best = rank;
  }
  return best;
}

/** Match rank (0–3) of one household for `query`; 0 for an empty query. */
export function scoreHouseholdMatch(family: FamilyRecord, query: string): SearchRank {
  const folded = foldSearchText(query);
  if (!folded || !family) return 0;
  return householdRank(family, folded, new Set(kinshipRolesForQuery(query)));
}

/**
 * True when the member's name (any bilingual part) or relation word matches `query`.
 * An empty/blank query matches every member.
 */
export function memberMatchesQuery(member: FamilyMember, query: string): boolean {
  const folded = foldSearchText(query);
  if (!folded) return true;
  return memberRank(member, folded, new Set(kinshipRolesForQuery(query)), undefined) > 0;
}

function updatedAtMs(family: FamilyRecord): number {
  const parsed = Date.parse(family.updatedAt || '');
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * Households matching `query`, best rank first (name start > word start > substring),
 * ties by `updatedAt` descending. A blank query returns every household, newest first.
 * Pure: the input array is not modified.
 */
export function searchHouseholds(families: FamilyRecord[], query: string): FamilyRecord[] {
  const folded = foldSearchText(query);
  const queryRoles = new Set(folded ? kinshipRolesForQuery(query) : []);
  return (families || [])
    .filter((family): family is FamilyRecord => Boolean(family))
    .map((family, index) => ({
      family,
      index,
      rank: folded ? householdRank(family, folded, queryRoles) : 1,
      updated: updatedAtMs(family),
    }))
    .filter(entry => entry.rank > 0)
    .sort((a, b) => b.rank - a.rank || b.updated - a.updated || a.index - b.index)
    .map(entry => entry.family);
}

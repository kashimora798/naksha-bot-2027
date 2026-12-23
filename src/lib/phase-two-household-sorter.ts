/**
 * 100% On-Device Household Document Sorter & Local Family Tree Builder.
 *
 * Groups a pile of scanned/uploaded documents (QR, structured MRZ, or offline OCR)
 * into distinct household members (up to `maxMembers`, default 10):
 *  - Multiple documents for the SAME person (e.g. Aadhaar front + back, Voter ID,
 *    Ration Card, Marksheet) merge ONLY unique missing fields (or upgrade lower-tier
 *    OCR values with cleaner Tier 1 QR values).
 *  - Any field not present in the documents stays blank ('') — nothing is invented.
 *  - A NEW person is counted only when document details clearly mismatch existing
 *    people (surname-safe so "Rahul Sharma" and "Rohit Sharma" stay separate).
 *  - When the household reaches `maxMembers` (10 distinct people), any document for
 *    an 11th+ distinct person stops new-person creation immediately (`limitReached`)
 *    and is placed in `overflowDocs` for the user's review.
 *  - Kinship links (spouse, parent/child, sibling, in-law, grandchild) are inferred
 *    strictly from extracted `spouseName`, `fatherDetails`, and `motherDetails`
 *    fields using the existing algebraic kinship reducer in `family-tree.ts`.
 *
 * Zero network calls. Zero PII leaves the browser.
 */

import {
  createMember,
  emptyMemberFields,
  makeId,
  memberName,
  nowIso,
  parseDate,
  PHASE_TWO_PLAN,
  type FamilyMember,
  type PhaseTwoDocument,
} from './phase-two';
import {
  foldMatchText,
  inferEffectiveGender,
  KINSHIP_LABELS,
  memberAgeNumber,
  orderMembersForRegister,
  parseKinshipRole,
  reduceKinshipSteps,
  roleFromReducedSteps,
  type KinshipRole,
  type KinshipStep,
} from './family-tree';
import {
  DOCUMENT_TYPE_LABELS,
  sampleSyntheticQrPayload,
  sanitizeParsedDocument,
  type DocumentType,
  type ExtractionTier,
  type ParsedDocumentResult,
} from './phase-two-doc-parser';

export interface ScannedDocEntry {
  id: string;
  fileName: string;
  parsed: ParsedDocumentResult;
}

export interface AttachedDocMeta {
  id: string;
  fileName: string;
  documentNumber: string;
  documentType: DocumentType;
  extractionTier: ExtractionTier;
  extractedText: string;
  uniqueFieldsAdded: string[];
}

export interface SortedPersonBucket {
  /** Matches an existing saved member's id when `isExisting` is true. */
  id: string;
  isExisting: boolean;
  /** True when at least one document in this scan session populated or updated this person. */
  touched: boolean;
  member: FamilyMember;
  /** Highest tier that wrote each field key (used so Tier 1 QR beats noisier OCR). */
  fieldTiers: Record<string, ExtractionTier>;
  /** Documents attached to this person during this scan session. */
  documents: AttachedDocMeta[];
  /** Human-readable match notes (e.g. "Merged Voter ID (+2 new fields)"). */
  mergeNotes: string[];
}

export type DocProcessOutcome = 'created_person' | 'merged_person' | 'unassigned' | 'limit_reached';

export interface DocProcessResult {
  outcome: DocProcessOutcome;
  personId?: string;
  personLabel?: string;
  reason: string;
  uniqueFieldsAdded: string[];
  totalPeople: number;
  limitReached: boolean;
}

export interface HouseholdSortResult {
  /** All people in the household (existing + newly scanned), ordered by register/family order. */
  members: FamilyMember[];
  /** Only the people touched by this scan session (new or updated), in register order. */
  touchedPeople: SortedPersonBucket[];
  /** All buckets (existing untouched + touched). */
  buckets: SortedPersonBucket[];
  /** Documents ready to attach when saving the household. */
  documents: PhaseTwoDocument[];
  /** Documents with no usable name/ID that could not be safely attached to a person. */
  unassignedDocs: ScannedDocEntry[];
  /** Documents belonging to an 11th+ distinct person (or stopped after reaching `maxMembers`). */
  overflowDocs: ScannedDocEntry[];
  /** Selected head member ID (keeps existing head when present). */
  headMemberId: string;
  /** Total distinct people in the household (existing + newly added). */
  totalPeople: number;
  /** True once `maxMembers` distinct people were reached and a new-person doc was stopped. */
  limitReached: boolean;
}

const TIER_PRIORITY: Record<ExtractionTier, number> = {
  tier1_qr: 4,
  tier1_structured: 3,
  manual: 2,
  tier2_ocr: 1,
};

const HONORIFICS = new Set([
  'shri', 'smt', 'mr', 'mrs', 'ms', 'miss', 'dr', 'ku', 'km', 'late', 'md', 'mohd', 'prof',
  'श्री', 'श्रीमती', 'कु', 'कुमारी', 'स्व', 'डॉ',
]);

/** Common Indian family surnames & middle honorifics shared across DIFFERENT people in one house. */
const COMMON_SURNAMES = new Set([
  'sharma', 'verma', 'singh', 'kumar', 'kumari', 'devi', 'yadav', 'patel', 'gupta',
  'mishra', 'tiwari', 'pandey', 'shukla', 'dubey', 'chauhan', 'rajput', 'thakur',
  'khan', 'ansari', 'ahmed', 'ahmad', 'ali', 'begum', 'bano', 'khatun', 'bibi',
  'das', 'sen', 'roy', 'bose', 'ghosh', 'nair', 'reddy', 'rao', 'kaur', 'gill',
  'joshi', 'mehta', 'shah', 'jain', 'prasad', 'pal', 'maurya',
  'paswan', 'kashyap', 'sahu', 'saini', 'prajapati', 'vishwakarma', 'choudhary',
  'chaudhary', 'rawat', 'bhatt', 'agarwal', 'agrawal', 'bansal', 'garg', 'saxena',
  'srivastava', 'shrivastava', 'tripathi', 'dwivedi', 'chaturvedi', 'ojha',
  'शर्मा', 'वर्मा', 'सिंह', 'कुमार', 'कुमारी', 'देवी', 'यादव', 'पटेल', 'गुप्ता',
  'मिश्रा', 'तिवारी', 'पांडे', 'पांडेय', 'शुक्ला', 'दुबे', 'चौहान', 'राजपूत', 'ठाकुर',
  'खान', 'अंसारी', 'अहमद', 'अली', 'बेगम', 'बानो', 'खातून', 'बीबी', 'दास', 'सेन',
  'प्रसाद', 'पाल', 'मौर्य', 'पासवान', 'साहू', 'सैनी', 'कश्यप',
  'अग्रवाल', 'बंसल', 'सक्सेना', 'श्रीवास्तव', 'त्रिपाठी', 'द्विवेदी',
]);

// ---------------------------------------------------------------------------
// Text, Name & Identifier Normalisation Helpers
// ---------------------------------------------------------------------------

function normalizeOcrConfusables(value: string): string {
  return value
    .replace(/[|!]/g, 'i')
    .replace(/0/g, 'o')
    .replace(/1/g, 'i')
    .replace(/5/g, 's')
    .replace(/8/g, 'b');
}

function cleanNameAliases(raw: string | undefined): string[] {
  if (!raw) return [];
  const base = raw
    .replace(/\(sample\)/gi, '')
    .replace(/\bUnnamed member\b/i, '')
    .trim();
  if (!base || base === '—' || base === '-') return [];
  const parts = base
    .split(/[/,|]+/)
    .map(p => foldMatchText(p).replace(/[^a-z\u0900-\u097f0-9\s]/g, ' ').replace(/\s+/g, ' ').trim())
    .filter(p => p.length >= 2);
  const full = foldMatchText(base).replace(/[^a-z\u0900-\u097f0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  return Array.from(new Set([...parts, ...(full ? [full] : [])]));
}

function significantNameTokens(alias: string, stripTrailingSurnames = true): string[] {
  const tokens = alias
    .split(/\s+/)
    .map(t => normalizeOcrConfusables(t))
    .filter(t => t.length >= 2 && !HONORIFICS.has(t));
  if (!stripTrailingSurnames || tokens.length <= 1) return tokens;
  // Strip ONLY trailing common surname/middle honorific tokens — never drop the first/given name!
  const endCut = [...tokens];
  while (endCut.length > 1 && COMMON_SURNAMES.has(endCut[endCut.length - 1])) {
    endCut.pop();
  }
  return endCut;
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  const prev = new Array<number>(b.length + 1);
  const curr = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j += 1) prev[j] = j;
  for (let i = 1; i <= a.length; i += 1) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(curr[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= b.length; j += 1) prev[j] = curr[j];
  }
  return prev[b.length];
}

function tokenSimilarity(a: string, b: string): number {
  if (a === b) return 1;
  const maxLen = Math.max(a.length, b.length);
  if (maxLen === 0) return 0;
  return 1 - levenshtein(a, b) / maxLen;
}

/**
 * Computes surname-safe given-name similarity between two bilingual name strings.
 * - "Rahul Sharma" vs "Rohit Sharma" -> low (~0.60) so brothers aren't merged!
 * - "S1ta Devi" vs "Sita Devi" -> 1.00 (OCR digit confusion handled).
 * - "रामुआ / Ramua" vs "Ramua" -> 1.00 (bilingual alias match).
 */
export function comparePersonNames(nameA: string | undefined, nameB: string | undefined): number {
  const aliasesA = cleanNameAliases(nameA);
  const aliasesB = cleanNameAliases(nameB);
  if (aliasesA.length === 0 || aliasesB.length === 0) return -1; // -1 means unknown

  let best = 0;
  for (const a of aliasesA) {
    for (const b of aliasesB) {
      if (normalizeOcrConfusables(a) === normalizeOcrConfusables(b)) return 1;

      const givenA = significantNameTokens(a, true);
      const givenB = significantNameTokens(b, true);
      if (givenA.length === 0 || givenB.length === 0) continue;

      // Primary given-name guard: "Rahul Sharma" vs "Rohit Sharma" or "Ram Lal Sample" vs "Arnav Sample"
      // must NOT match solely because they share a trailing word/surname!
      const firstTokenSim = tokenSimilarity(givenA[0], givenB[0]);
      if (firstTokenSim < 0.72) continue;

      const pairScore = (listA: string[], listB: string[]): number => {
        const shorter = listA.length <= listB.length ? listA : listB;
        const longer = listA.length <= listB.length ? listB : listA;
        let sum = 0;
        let minMatched = 1;
        for (const t of shorter) {
          let bestToken = 0;
          for (const u of longer) {
            bestToken = Math.max(bestToken, tokenSimilarity(t, u));
          }
          sum += bestToken;
          minMatched = Math.min(minMatched, bestToken);
        }
        const avg = sum / shorter.length;
        // Penalize when any given-name token clearly mismatches (e.g. "Ram Kumar" vs "Ram Mohan")
        return Math.min(avg, minMatched + 0.15);
      };

      const gScore = pairScore(givenA, givenB);
      best = Math.max(best, gScore);
    }
  }
  return best;
}

/** Extracts trailing 4 identifier characters from masked or unmasked ID strings (null if redacted/blank). */
function extractIdTail(value: string | undefined): string | null {
  const raw = String(value || '').trim().toUpperCase();
  if (!raw || raw === 'REDACTED' || /^•+$/.test(raw)) return null;
  const alnum = raw.replace(/[^A-Z0-9]/g, '');
  if (alnum.length < 4) return null;
  const tail = alnum.slice(-4);
  if (!/\d/.test(tail)) return null;
  return tail;
}

function normalizeDobIso(fields: Record<string, string>): string | null {
  const raw = (fields.dateOfBirth || '').trim();
  if (!raw) return null;
  const iso = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : parseDate(raw);
  return /^\d{4}-\d{2}-\d{2}$/.test(iso) ? iso : null;
}

function extractAgeNum(fields: Record<string, string>): number | null {
  const dob = normalizeDobIso(fields);
  if (dob) {
    const birth = new Date(`${dob}T00:00:00`);
    if (!Number.isNaN(birth.getTime())) {
      const today = new Date();
      let age = today.getFullYear() - birth.getFullYear();
      const monthDiff = today.getMonth() - birth.getMonth();
      if (monthDiff < 0 || (monthDiff === 0 && today.getDate() < birth.getDate())) age -= 1;
      if (age >= 0 && age < 130) return age;
    }
  }
  const raw = (fields.age || '').trim();
  if (/^\d{1,3}$/.test(raw)) {
    const n = Number.parseInt(raw, 10);
    if (n >= 0 && n < 130) return n;
  }
  return null;
}

function normalizeGender(value: string | undefined): 'Male' | 'Female' | 'Other' | null {
  const g = foldMatchText(value);
  if (g === 'male' || g === 'm' || g === 'पुरुष') return 'Male';
  if (g === 'female' || g === 'f' || g === 'महिला') return 'Female';
  if (g === 'other' || g === 't' || g === 'o' || g === 'transgender') return 'Other';
  return null;
}

function normalizeMobile(value: string | undefined): string | null {
  const digits = String(value || '').replace(/\D/g, '');
  return digits.length >= 10 ? digits.slice(-10) : null;
}

function normalizeCareOfTokens(fields: Record<string, string>): string | undefined {
  return (fields.fatherDetails || fields.spouseName || '').trim() || undefined;
}

// ---------------------------------------------------------------------------
// Document-to-Person Matching Engine
// ---------------------------------------------------------------------------

interface MatchEvaluation {
  matched: boolean;
  score: number;
  hardMismatch: boolean;
  reason: string;
}

function evaluateDocMatch(doc: ParsedDocumentResult, bucket: SortedPersonBucket): MatchEvaluation {
  const df = doc.fields;
  const bf = bucket.member.fields;

  const dAadhaar = extractIdTail(df.aadhaarNumber);
  const bAadhaar = extractIdTail(bf.aadhaarNumber);
  const dVoter = extractIdTail(df.voterIdNumber);
  const bVoter = extractIdTail(bf.voterIdNumber);
  const dPass = extractIdTail(df.passportNumber);
  const bPass = extractIdTail(bf.passportNumber);

  const sameAadhaar = Boolean(dAadhaar && bAadhaar && dAadhaar === bAadhaar);
  const diffAadhaar = Boolean(dAadhaar && bAadhaar && dAadhaar !== bAadhaar);
  const sameVoter = Boolean(dVoter && bVoter && dVoter === bVoter);
  const diffVoter = Boolean(dVoter && bVoter && dVoter !== bVoter);
  const samePass = Boolean(dPass && bPass && dPass === bPass);
  const diffPass = Boolean(dPass && bPass && dPass !== bPass);

  if (diffAadhaar || diffVoter || diffPass) {
    return { matched: false, score: 0, hardMismatch: true, reason: 'Different ID number' };
  }

  const dGender = normalizeGender(df.gender);
  const bGender = normalizeGender(bf.gender);
  if (dGender && bGender && dGender !== bGender) {
    return { matched: false, score: 0, hardMismatch: true, reason: 'Different gender' };
  }

  const nameScore = comparePersonNames(df.name, bf.name);
  const dDob = normalizeDobIso(df);
  const bDob = normalizeDobIso(bf);
  const dAge = extractAgeNum(df);
  const bAge = extractAgeNum(bf);
  const strongIdMatch = sameAadhaar || sameVoter || samePass;

  // Hard name mismatch (e.g. "Rahul Sharma" vs "Rohit Sharma") always separates people
  if (nameScore >= 0 && nameScore < 0.72) {
    return { matched: false, score: 0, hardMismatch: true, reason: 'Different name' };
  }

  // Hard DOB mismatch (allow slight OCR drift only when exact same ID last-4 AND exact given name)
  if (dDob && bDob && dDob !== bDob) {
    if (!(strongIdMatch && nameScore >= 0.9)) {
      return { matched: false, score: 0, hardMismatch: true, reason: 'Different date of birth' };
    }
  }

  // Large age mismatch (e.g. father 48 vs son 20)
  if (!dDob && !bDob && dAge !== null && bAge !== null && Math.abs(dAge - bAge) > 3 && !strongIdMatch) {
    return { matched: false, score: 0, hardMismatch: true, reason: 'Different age' };
  }

  const sameDob = Boolean(dDob && bDob && dDob === bDob);
  const sameAge = dAge !== null && bAge !== null && Math.abs(dAge - bAge) <= 1;
  const careOfScore = comparePersonNames(normalizeCareOfTokens(df), normalizeCareOfTokens(bf));
  const sameCareOf = careOfScore >= 0.85;
  const dMob = normalizeMobile(df.mobileNumber);
  const bMob = normalizeMobile(bf.mobileNumber);
  const sameMob = Boolean(dMob && bMob && dMob === bMob);

  // Rule 1: Strong government ID last-4 match (no conflicting gender/name/DOB)
  if (strongIdMatch) {
    const idLabel = sameAadhaar ? 'Aadhaar' : sameVoter ? 'Voter ID' : 'Passport';
    return {
      matched: true,
      score: 100 + (nameScore > 0 ? nameScore * 10 : 0) + (sameDob ? 10 : 0),
      hardMismatch: false,
      reason: `Matched ${idLabel} last 4`,
    };
  }

  // Rule 2: Strong name match + confirming detail (or very strong name with no contradictions)
  if (nameScore >= 0.8) {
    if (sameDob) {
      return { matched: true, score: 92 + nameScore * 5, hardMismatch: false, reason: 'Matched name & DOB' };
    }
    if (sameCareOf) {
      return { matched: true, score: 86 + nameScore * 5, hardMismatch: false, reason: 'Matched name & parent/spouse' };
    }
    if (sameAge && nameScore >= 0.85) {
      return { matched: true, score: 82 + nameScore * 5, hardMismatch: false, reason: 'Matched name & age' };
    }
    if (sameMob && nameScore >= 0.85) {
      return { matched: true, score: 80 + nameScore * 5, hardMismatch: false, reason: 'Matched name & mobile' };
    }
    if (nameScore >= 0.92 && !dDob && !bDob) {
      return { matched: true, score: 75 + nameScore * 5, hardMismatch: false, reason: 'Matched name' };
    }
    // Same exact name on a complementary doc type (e.g. Aadhaar + Marksheet/Utility bill) where one side lacks DOB
    const sameNameExact = nameScore >= 0.95;
    if (sameNameExact && (dDob === null || bDob === null)) {
      return { matched: true, score: 72, hardMismatch: false, reason: 'Matched name (missing DOB on one doc)' };
    }
  }

  // Rule 3: Nameless continuation side (e.g. Aadhaar back with care-of/address only)
  if (nameScore < 0 && sameCareOf) {
    return { matched: true, score: 65, hardMismatch: false, reason: 'Matched parent/spouse on back page' };
  }

  return { matched: false, score: 0, hardMismatch: false, reason: 'No matching details' };
}

function mergeUniqueLanguages(existing: string, incoming: string): string {
  const parts = [...existing.split(/[,/]+/), ...incoming.split(/[,/]+/)]
    .map(p => p.trim())
    .filter(Boolean);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of parts) {
    const key = foldMatchText(part);
    if (!seen.has(key)) {
      seen.add(key);
      out.push(part);
    }
  }
  return out.join(', ');
}

function mergeDocIntoBucket(
  bucket: SortedPersonBucket,
  entry: ScannedDocEntry,
  allowSensitiveIdRetention: boolean,
  matchNote?: string,
): string[] {
  const safe = sanitizeParsedDocument(entry.parsed, allowSensitiveIdRetention);
  const incomingPriority = TIER_PRIORITY[safe.tier];
  const uniqueFieldsAdded: string[] = [];
  const nextFields = { ...bucket.member.fields };

  for (const [key, rawVal] of Object.entries(safe.fields)) {
    const value = String(rawVal || '').trim();
    if (!value) continue;

    const current = String(nextFields[key] || '').trim();
    const currentTier = bucket.fieldTiers[key];
    const currentPriority = currentTier ? TIER_PRIORITY[currentTier] : 0;

    if (!current) {
      nextFields[key] = value;
      bucket.fieldTiers[key] = safe.tier;
      uniqueFieldsAdded.push(key);
      continue;
    }

    // Deduplicate identical values (ignoring case/spacing)
    if (foldMatchText(current) === foldMatchText(value)) {
      if (incomingPriority > currentPriority) bucket.fieldTiers[key] = safe.tier;
      continue;
    }

    if (key === 'languages') {
      const mergedLangs = mergeUniqueLanguages(current, value);
      if (mergedLangs !== current) {
        nextFields[key] = mergedLangs;
        uniqueFieldsAdded.push(key);
      }
      continue;
    }

    if (key === 'permanentAddress' && value.length > current.length && (incomingPriority >= currentPriority || foldMatchText(value).includes(foldMatchText(current)))) {
      nextFields[key] = value;
      bucket.fieldTiers[key] = safe.tier;
      uniqueFieldsAdded.push(key);
      continue;
    }

    // Higher-tier machine-readable data (Tier 1 QR / MRZ) replaces noisier Tier 2 OCR.
    if (incomingPriority > currentPriority) {
      nextFields[key] = value;
      bucket.fieldTiers[key] = safe.tier;
      uniqueFieldsAdded.push(key);
    }
  }

  const nextSource =
    safe.tier === 'tier1_qr' || safe.tier === 'tier1_structured' || safe.tier === 'tier2_ocr'
      ? 'ocr'
      : bucket.member.source;

  bucket.member = {
    ...bucket.member,
    source: bucket.isExisting ? bucket.member.source : nextSource,
    fields: nextFields,
    updatedAt: nowIso(),
  };
  bucket.touched = true;
  bucket.documents.push({
    id: entry.id,
    fileName: entry.fileName,
    documentNumber: safe.documentNumber || 'Not recorded',
    documentType: safe.documentType,
    extractionTier: safe.tier,
    extractedText: safe.extractedText,
    uniqueFieldsAdded,
  });

  if (matchNote) {
    const label = DOCUMENT_TYPE_LABELS[safe.documentType];
    const addedNote = uniqueFieldsAdded.length > 0
      ? `+${uniqueFieldsAdded.length} new field${uniqueFieldsAdded.length === 1 ? '' : 's'}`
      : 'duplicate info skipped';
    bucket.mergeNotes.push(`${label}: ${matchNote} (${addedNote})`);
  }

  return uniqueFieldsAdded;
}

// ---------------------------------------------------------------------------
// Local Family Tree / Head & Relationship Inference (zero guessing)
// ---------------------------------------------------------------------------

function extractRelationshipNameMatch(hint: string | undefined, target: FamilyMember): boolean {
  if (!hint) return false;
  const cleanedHint = hint.replace(/^(?:S\/O|D\/O|W\/O|C\/O|Son of|Daughter of|Wife of|Care of|पुत्र|पुत्री|पत्नी|पति|पिता)\s*[:\-.]?\s*/i, '').trim();
  const score = comparePersonNames(cleanedHint, target.fields.name);
  return score >= 0.85;
}

function addEdge(
  graph: Map<string, Array<{ to: string; steps: KinshipStep[] }>>,
  from: string,
  to: string,
  fwd: KinshipStep[],
  bwd: KinshipStep[],
) {
  if (from === to) return;
  const push = (a: string, b: string, steps: KinshipStep[]) => {
    const list = graph.get(a);
    if (!list) return;
    const key = steps.join(',');
    if (!list.some(e => e.to === b && e.steps.join(',') === key)) {
      list.push({ to: b, steps });
    }
  };
  push(from, to, fwd);
  push(to, from, bwd);
}

/**
 * Infers Head of Household and `relationToHead` strictly from explicit document
 * evidence (`spouseName`, `fatherDetails`, `motherDetails`, or explicit `Head`).
 * Unlinked members stay blank ('') instead of being guessed.
 */
export function inferHouseholdTree(
  members: FamilyMember[],
  options: { existingHeadId?: string; keepExistingRelations?: ReadonlySet<string> } = {},
): { members: FamilyMember[]; headMemberId: string } {
  if (members.length === 0) return { members: [], headMemberId: '' };

  // Build graph strictly from explicit document hints (plus existing head's saved relations)
  const graph = new Map<string, Array<{ to: string; steps: KinshipStep[] }>>();
  for (const m of members) graph.set(m.id, []);

  const linkedParentOf = new Map<string, Set<string>>();
  const recordParent = (parentId: string, childId: string) => {
    const set = linkedParentOf.get(childId) || new Set<string>();
    set.add(parentId);
    linkedParentOf.set(childId, set);
  };

  for (const m of members) {
    for (const other of members) {
      if (m.id === other.id) continue;
      if (extractRelationshipNameMatch(m.fields.fatherDetails, other) || extractRelationshipNameMatch(m.fields.motherDetails, other)) {
        addEdge(graph, other.id, m.id, ['C'], ['P']);
        recordParent(other.id, m.id);
      }
      if (extractRelationshipNameMatch(m.fields.spouseName, other)) {
        addEdge(graph, m.id, other.id, ['S'], ['S']);
      }
    }
  }

  // Respect existing saved head if present
  let headId = options.existingHeadId && members.some(m => m.id === options.existingHeadId)
    ? options.existingHeadId
    : '';

  if (!headId) {
    const explicitHead = members.find(m => m.isHead || parseKinshipRole(m.fields.relationToHead, false) === 'head');
    if (explicitHead) {
      headId = explicitHead.id;
    } else {
      // Pick the oldest adult with the most direct family links; tie-break by age desc
      const ranked = [...members].sort((a, b) => {
        const ageA = memberAgeNumber(a) ?? -1;
        const ageB = memberAgeNumber(b) ?? -1;
        const linksA = graph.get(a.id)?.length ?? 0;
        const linksB = graph.get(b.id)?.length ?? 0;
        const adultA = ageA >= 18 ? 1 : 0;
        const adultB = ageB >= 18 ? 1 : 0;
        if (adultB !== adultA) return adultB - adultA;
        if (linksB !== linksA) return linksB - linksA;
        if (ageB !== ageA) return ageB - ageA;
        return memberName(a).localeCompare(memberName(b));
      });
      headId = ranked[0].id;
    }
  }

  // Add existing saved relations relative to the head (if any) so new scans connect cleanly
  for (const m of members) {
    if (m.id === headId || !options.keepExistingRelations?.has(m.id)) continue;
    const role = parseKinshipRole(m.fields.relationToHead, false);
    if (role === 'spouse') addEdge(graph, headId, m.id, ['S'], ['S']);
    else if (role === 'son' || role === 'daughter') {
      addEdge(graph, headId, m.id, ['C'], ['P']);
      recordParent(headId, m.id);
    } else if (role === 'father' || role === 'mother') {
      addEdge(graph, headId, m.id, ['P'], ['C']);
      recordParent(m.id, headId);
    } else if (role === 'brother' || role === 'sister') {
      addEdge(graph, headId, m.id, ['B'], ['B']);
    }
  }

  // Sibling closure for anyone sharing a recorded parent
  const byParent = new Map<string, string[]>();
  for (const [childId, parents] of linkedParentOf.entries()) {
    for (const parentId of parents) {
      const arr = byParent.get(parentId) || [];
      arr.push(childId);
      byParent.set(parentId, arr);
    }
  }
  for (const siblings of byParent.values()) {
    for (let i = 0; i < siblings.length; i += 1) {
      for (let j = i + 1; j < siblings.length; j += 1) {
        addEdge(graph, siblings[i], siblings[j], ['B'], ['B']);
      }
    }
  }

  // BFS shortest kinship path from Head
  const bestSteps = new Map<string, KinshipStep[]>([[headId, []]]);
  const queue: Array<{ id: string; steps: KinshipStep[] }> = [{ id: headId, steps: [] }];
  while (queue.length > 0) {
    const curr = queue.shift()!;
    if (curr.steps.length >= 4) continue;
    for (const edge of graph.get(curr.id) || []) {
      if (bestSteps.has(edge.to)) continue;
      const reduced = reduceKinshipSteps([...curr.steps, ...edge.steps]);
      bestSteps.set(edge.to, reduced);
      queue.push({ id: edge.to, steps: reduced });
    }
  }

  const updated = members.map(member => {
    const isHead = member.id === headId;
    if (isHead) {
      return {
        ...member,
        isHead: true,
        fields: {
          ...member.fields,
          relationToHead: KINSHIP_LABELS.head,
        },
      };
    }

    // Never overwrite an already-saved member's existing relation label
    if (options.keepExistingRelations?.has(member.id) && member.fields.relationToHead?.trim()) {
      return { ...member, isHead: false };
    }

    const steps = bestSteps.get(member.id);
    if (steps && steps.length > 0) {
      const role: KinshipRole = roleFromReducedSteps(steps, inferEffectiveGender(member));
      if (role !== 'other_relative' && role !== 'head') {
        return {
          ...member,
          isHead: false,
          fields: {
            ...member.fields,
            relationToHead: KINSHIP_LABELS[role],
          },
        };
      }
    }

    // Keep explicitly stated relation if present; otherwise leave blank (no guessing!)
    return { ...member, isHead: false };
  });

  const ordered = orderMembersForRegister(updated, { headMemberId: headId });
  return { members: ordered, headMemberId: headId };
}

// ---------------------------------------------------------------------------
// Stateful Accumulator (used by BOTH bulk upload & continuous live capture)
// ---------------------------------------------------------------------------

export interface HouseholdScanAccumulatorOptions {
  hlb: string;
  existingMembers?: FamilyMember[];
  existingHeadId?: string;
  maxMembers?: number;
  allowSensitiveIdRetention?: boolean;
}

export class HouseholdScanAccumulator {
  private readonly hlb: string;
  private readonly maxMembers: number;
  private readonly allowSensitiveIdRetention: boolean;
  private readonly existingHeadId?: string;
  private readonly buckets: SortedPersonBucket[] = [];
  private readonly unassignedDocs: ScannedDocEntry[] = [];
  private readonly overflowDocs: ScannedDocEntry[] = [];
  private readonly seenDocIds = new Set<string>();
  private lastBucketId: string | null = null;
  private limitReached = false;

  constructor(options: HouseholdScanAccumulatorOptions) {
    this.hlb = options.hlb;
    this.maxMembers = Math.max(1, options.maxMembers ?? PHASE_TWO_PLAN.membersPerHousehold);
    this.allowSensitiveIdRetention = Boolean(options.allowSensitiveIdRetention);
    this.existingHeadId = options.existingHeadId;

    for (const member of options.existingMembers || []) {
      const fieldTiers: Record<string, ExtractionTier> = {};
      for (const [k, v] of Object.entries(member.fields || {})) {
        if (String(v || '').trim()) fieldTiers[k] = 'manual';
      }
      this.buckets.push({
        id: member.id,
        isExisting: true,
        touched: false,
        member: { ...member, fields: { ...member.fields } },
        fieldTiers,
        documents: [],
        mergeNotes: [],
      });
    }
  }

  get totalPeople(): number {
    return this.buckets.length;
  }

  get remainingSlots(): number {
    return Math.max(0, this.maxMembers - this.buckets.length);
  }

  get hasReachedLimit(): boolean {
    return this.limitReached || this.buckets.length >= this.maxMembers;
  }

  getPeopleSummary(): Array<{ id: string; name: string; docCount: number; isExisting: boolean }> {
    return this.buckets.map(b => ({
      id: b.id,
      name: memberName(b.member),
      docCount: b.documents.length,
      isExisting: b.isExisting,
    }));
  }

  /**
   * Process one extracted document:
   *  - Merges unique info if it matches an existing person (even when at 10/10!)
   *  - Holds nameless unmatchable docs in `unassignedDocs` (never wastes a slot)
   *  - Creates a new person while `totalPeople < maxMembers`
   *  - Stops creating new people and puts overflow docs in `overflowDocs` at `maxMembers`
   */
  processDocument(entry: ScannedDocEntry): DocProcessResult {
    if (this.seenDocIds.has(entry.id)) {
      return {
        outcome: 'unassigned',
        reason: 'Already processed',
        uniqueFieldsAdded: [],
        totalPeople: this.buckets.length,
        limitReached: this.limitReached,
      };
    }
    this.seenDocIds.add(entry.id);

    const safe = sanitizeParsedDocument(entry.parsed, this.allowSensitiveIdRetention);
    const safeEntry: ScannedDocEntry = { ...entry, parsed: safe };

    // 1. Score against every existing person bucket
    let bestBucket: SortedPersonBucket | null = null;
    let bestEval: MatchEvaluation | null = null;
    for (const bucket of this.buckets) {
      const ev = evaluateDocMatch(safe, bucket);
      if (ev.matched && (!bestEval || ev.score > bestEval.score)) {
        bestBucket = bucket;
        bestEval = ev;
      }
    }

    if (bestBucket && bestEval) {
      const added = mergeDocIntoBucket(bestBucket, safeEntry, this.allowSensitiveIdRetention, bestEval.reason);
      this.lastBucketId = bestBucket.id;
      return {
        outcome: 'merged_person',
        personId: bestBucket.id,
        personLabel: memberName(bestBucket.member),
        reason: bestEval.reason,
        uniqueFieldsAdded: added,
        totalPeople: this.buckets.length,
        limitReached: this.limitReached,
      };
    }

    // 2. Nameless continuation side (e.g. Aadhaar back with address/care-of only)
    const hasName = Boolean((safe.fields.name || '').trim());
    const hasAnyUsefulField = Object.values(safe.fields).some(v => Boolean(String(v || '').trim()));
    if (!hasName) {
      const last = this.lastBucketId ? this.buckets.find(b => b.id === this.lastBucketId) : undefined;
      if (last && hasAnyUsefulField) {
        const lastEval = evaluateDocMatch(safe, last);
        const lastNeedsBackInfo = !last.member.fields.permanentAddress || !last.member.fields.fatherDetails;
        if (!lastEval.hardMismatch && lastNeedsBackInfo) {
          const added = mergeDocIntoBucket(last, safeEntry, this.allowSensitiveIdRetention, 'Attached as back / extra page');
          return {
            outcome: 'merged_person',
            personId: last.id,
            personLabel: memberName(last.member),
            reason: 'Attached as back / extra page',
            uniqueFieldsAdded: added,
            totalPeople: this.buckets.length,
            limitReached: this.limitReached,
          };
        }
      }
      this.unassignedDocs.push(safeEntry);
      return {
        outcome: 'unassigned',
        reason: hasAnyUsefulField
          ? 'Could not match this page (no name on document)'
          : 'No readable details found',
        uniqueFieldsAdded: [],
        totalPeople: this.buckets.length,
        limitReached: this.limitReached,
      };
    }

    // 3. New distinct person — check the 10-person household limit!
    if (this.buckets.length >= this.maxMembers) {
      this.limitReached = true;
      this.overflowDocs.push(safeEntry);
      return {
        outcome: 'limit_reached',
        personLabel: safe.fields.name,
        reason: `Household already has ${this.maxMembers} people — stopped automatically`,
        uniqueFieldsAdded: [],
        totalPeople: this.buckets.length,
        limitReached: true,
      };
    }

    const member = createMember(false, safe.tier === 'manual' ? 'manual' : 'ocr');
    member.fields = emptyMemberFields();
    const bucket: SortedPersonBucket = {
      id: member.id,
      isExisting: false,
      touched: true,
      member,
      fieldTiers: {},
      documents: [],
      mergeNotes: [],
    };
    const added = mergeDocIntoBucket(bucket, safeEntry, this.allowSensitiveIdRetention);
    this.buckets.push(bucket);
    this.lastBucketId = bucket.id;
    return {
      outcome: 'created_person',
      personId: bucket.id,
      personLabel: memberName(bucket.member),
      reason: `Person ${this.buckets.length} of ${this.maxMembers}`,
      uniqueFieldsAdded: added,
      totalPeople: this.buckets.length,
      limitReached: this.limitReached,
    };
  }

  /** Record a document that was skipped because the 10-person auto-stop already triggered. */
  recordOverflow(entry: ScannedDocEntry): void {
    if (this.seenDocIds.has(entry.id)) return;
    this.seenDocIds.add(entry.id);
    this.limitReached = true;
    this.overflowDocs.push(entry);
  }

  /**
   * Produces the final, deduplicated, family-tree-sorted household snapshot.
   */
  buildResult(): HouseholdSortResult {
    const keepExistingRelations = new Set(
      this.buckets.filter(b => b.isExisting).map(b => b.id),
    );
    const { members: orderedMembers, headMemberId } = inferHouseholdTree(
      this.buckets.map(b => b.member),
      {
        existingHeadId: this.existingHeadId,
        keepExistingRelations,
      },
    );

    const memberById = new Map(orderedMembers.map(m => [m.id, m]));
    const updatedBuckets = orderedMembers
      .map(m => {
        const orig = this.buckets.find(b => b.id === m.id);
        return orig ? { ...orig, member: memberById.get(m.id)! } : null;
      })
      .filter((b): b is SortedPersonBucket => Boolean(b));

    const touchedPeople = updatedBuckets.filter(b => b.touched);
    const timestamp = nowIso();
    const documents: PhaseTwoDocument[] = [];
    for (const bucket of touchedPeople) {
      for (const doc of bucket.documents) {
        documents.push({
          id: doc.id || makeId('document'),
          hlb: this.hlb,
          memberId: bucket.id,
          documentNumber: doc.documentNumber,
          documentType: doc.documentType,
          extractionTier: doc.extractionTier,
          fileName: doc.fileName,
          extractedText: doc.extractedText,
          createdAt: timestamp,
        });
      }
    }

    return {
      members: orderedMembers,
      touchedPeople,
      buckets: updatedBuckets,
      documents,
      unassignedDocs: [...this.unassignedDocs],
      overflowDocs: [...this.overflowDocs],
      headMemberId,
      totalPeople: orderedMembers.length,
      limitReached: this.limitReached,
    };
  }
}

/** Convenience pure helper for bulk sorting already-parsed documents in one call. */
export function sortHouseholdDocuments(
  entries: ScannedDocEntry[],
  options: HouseholdScanAccumulatorOptions,
): HouseholdSortResult {
  const accumulator = new HouseholdScanAccumulator(options);
  for (const entry of entries) {
    accumulator.processDocument(entry);
  }
  return accumulator.buildResult();
}

/** Splits pasted multi-document text (separated by `---` lines or `Document N` markers). */
export function splitBulkDocumentText(raw: string): string[] {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return [];
  const chunks = trimmed
    .split(/\r?\n\s*(?:---+|===+)\s*\r?\n/g)
    .map(c => c.trim())
    .filter(Boolean);
  return chunks.length > 0 ? chunks : [trimmed];
}

/**
 * Synthetic 4-document, 3-person Indian household sample so users can test
 * multi-document deduping (Ramua's Aadhaar + Voter ID merged into 1 person!)
 * and automatic local family-tree sorting immediately.
 */
export function sampleHouseholdDocuments(): Array<{ fileName: string; payload: string }> {
  return [
    {
      fileName: '01-ramua-aadhaar.txt',
      payload: [
        'Unique Identification Authority of India',
        'Name: Ramua Sample',
        'Gender: Male',
        'DOB: 14-06-1988',
        'S/O: Ram Lal Sample',
        'Address: House 12, Main Bazar, Sitapur, Uttar Pradesh 261001',
        'Aadhaar: 9999 0000 1111',
      ].join('\n'),
    },
    {
      fileName: '02-ramua-voter-id.txt',
      payload: [
        'Election Commission of India',
        'Name: Ramua Sample',
        'Gender: Male',
        'DOB: 14-06-1988',
        'Father Name: Ram Lal Sample',
        'Voter ID: ABC1234567',
        'Occupation: Factory worker',
        'Mobile: 9876543210',
      ].join('\n'),
    },
    {
      fileName: '03-sita-aadhaar-qr.xml',
      payload: sampleSyntheticQrPayload(),
    },
    {
      fileName: '04-arnav-birth-cert.txt',
      payload: [
        'Certificate of Birth',
        'Name: Arnav Sample',
        'Gender: Male',
        'DOB: 20-09-2018',
        'Father Name: Ramua Sample',
        'Mother Name: Sita Devi (Sample)',
        'Birth Place: Sitapur, Uttar Pradesh',
      ].join('\n'),
    },
  ];
}

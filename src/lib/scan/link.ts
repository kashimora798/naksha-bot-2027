/**
 * Builds the person table and links every page to a person.
 *
 * This always runs over ALL pages at once and from scratch, so the result does not
 * depend on the order in which photos were taken. A page is joined to a person only
 * on evidence printed on it (ID number, name + birth date, name + parent). Anything
 * weaker becomes a question for the user; nothing is ever attached because it came
 * next in the pile, and nothing is dropped.
 */
import {
  createMember,
  emptyMemberFields,
  nowIso,
  type FamilyMember,
  type PhaseTwoDocument,
} from '../phase-two';
import { DOCUMENT_TYPE_LABELS } from '../phase-two-doc-parser';
import { KINSHIP_LABELS, memberAgeNumber, parseKinshipRole } from '../family-tree';
import { maskSensitiveIdentifier } from '../phase-two-privacy';
import { addressWorth } from './extract';
import { inferHouseholdTree } from './household-tree';
import { compareNames, DIFFERENT_NAME, isOtherName, isPartOfName, nameLength, nameWords, SAME_NAME } from './names';
import { ageFromDob, idKey } from './validators';
import {
  emptyPersonFacts,
  type ExtractedDoc, type Fact, type FactKey, type FactSource, type IdFact, type IdKind, type PersonFacts,
} from './types';

/** What the user decided about a page. Saved with the page, so it is asked only once. */
export type Decision =
  /** Belongs to this person. `ref` is a member id or the id of any page of that person. */
  | { kind: 'person'; ref: string; move?: boolean }
  /** A person of their own. `move` also takes the page away from where it was put automatically. */
  | { kind: 'new'; move?: boolean }
  /** Belongs to the whole home. */
  | { kind: 'household' }
  /** Keep the photo but do not use what it says. */
  | { kind: 'skip' };

export interface FieldCheck {
  /** 'account' is the number of a passbook, which is kept with the paper and not in a field. */
  field: FactKey | 'account';
  reason: string;
}

export interface PersonRow {
  id: string;
  /** Use this in a Decision to point at this person. */
  ref: string;
  member: FamilyMember;
  isExisting: boolean;
  docIds: string[];
  /** Why the pages were put together, in plain words. */
  because: string[];
  /** Fields the user should compare with the card. */
  checks: FieldCheck[];
  notes: string[];
  /** Fields filled from this scan. */
  filled: FactKey[];
}

export type ReviewKind = 'whose' | 'same-person' | 'unreadable' | 'too-many' | 'listed';

export interface Suggestion {
  personId: string;
  why: string;
}

export interface ReviewItem {
  /** Key for the decision: the page id, or `pageId#row` for a name listed on a ration card. */
  key: string;
  docId: string;
  kind: ReviewKind;
  question: string;
  detail: string;
  suggestions: Suggestion[];
}

export interface LinkInput {
  hlb: string;
  docs: ExtractedDoc[];
  existingMembers?: FamilyMember[];
  existingHeadId?: string;
  maxMembers: number;
  decisions?: Record<string, Decision>;
}

export interface LinkResult {
  /** The person table, head first. */
  people: PersonRow[];
  members: FamilyMember[];
  headMemberId: string;
  review: ReviewItem[];
  /** Pages kept with the family but not with one person. */
  householdDocIds: string[];
  /** Pages the user chose not to use. */
  skippedDocIds: string[];
  /** Documents that can be saved with the family now. */
  documents: PhaseTwoDocument[];
  assigned: Record<string, string>;
}

interface Node {
  id: string;
  order: number;
  facts: PersonFacts;
  doc?: ExtractedDoc;
  member?: FamilyMember;
}

const DOC_NAME = (doc: ExtractedDoc) => DOCUMENT_TYPE_LABELS[doc.type];
const ID_LABEL: Record<IdKind, string> = {
  aadhaar: 'Aadhaar number', epic: 'Voter ID number', pan: 'PAN', passport: 'passport number', dl: 'licence number', account: 'bank account number',
};
const ID_FIELDS: Array<[IdKind, string]> = [
  ['aadhaar', 'aadhaarNumber'], ['epic', 'voterIdNumber'], ['passport', 'passportNumber'],
];

// ---------------------------------------------------------------------------
// Comparing two pages
// ---------------------------------------------------------------------------

function factsFromMember(member: FamilyMember): PersonFacts {
  const out = emptyPersonFacts();
  for (const [key, raw] of Object.entries(member.fields)) {
    const value = String(raw || '').trim();
    if (value) out.facts[key as FactKey] = { value, conf: 1, source: 'saved' };
  }
  for (const [kind, field] of ID_FIELDS) {
    const raw = (member.fields[field] || '').replace(/[\s-]/g, '').toUpperCase();
    const tail = raw.slice(-4);
    if (!/^[A-Z0-9]{4}$/.test(tail) || !/\d/.test(tail) || raw === 'REDACTED') continue;
    const whole = !/X{4}|•/.test(raw) && raw.length >= 8;
    out.ids[kind] = { tail, ok: true, ...(whole ? { key: idKey(kind, raw), full: raw } : {}) };
  }
  return out;
}

const nameOf = (p: PersonFacts) => p.facts.name?.value;

function nameScore(a: PersonFacts, b: PersonFacts): number {
  return Math.max(
    compareNames(nameOf(a), nameOf(b)),
    a.otherName ? compareNames(a.otherName, nameOf(b)) : -1,
    b.otherName ? compareNames(nameOf(a), b.otherName) : -1,
    a.otherName && b.otherName ? compareNames(a.otherName, b.otherName) : -1,
  );
}

/** Same father, husband or wife printed on both. */
function relativeScore(a: PersonFacts, b: PersonFacts): number {
  const list = (p: PersonFacts) => [p.facts.fatherDetails?.value, p.facts.spouseName?.value, p.relative?.value].filter(Boolean) as string[];
  let best = -1;
  for (const x of list(a)) for (const y of list(b)) best = Math.max(best, compareNames(x, y));
  return best;
}

type IdMatch = 'same' | 'tail' | 'different' | 'unknown';

function compareId(a?: IdFact, b?: IdFact): IdMatch {
  // Two photos giving the same whole number cannot both be misread, even if the checksum fails.
  if (a?.key && a.key === b?.key) return 'same';
  if (!a?.ok || !b?.ok) return 'unknown';
  if (a.tail !== b.tail) return 'different';
  if (a.key && b.key) return a.key === b.key ? 'same' : 'different';
  return 'tail';
}

interface Evidence {
  /** 0 = nothing. 60+ joins by itself. Below that it is only a suggestion. */
  strength: number;
  why: string;
  /** A printed contradiction. Blocks joining unless the ID number is the same. */
  conflict?: string;
}

const KINDS: IdKind[] = ['aadhaar', 'epic', 'pan', 'passport', 'dl', 'account'];
const sure = (f: Fact | undefined, least = 0.7) => (f && f.conf >= least ? f.value : undefined);

function shareWord(a: string | undefined, b: string | undefined): boolean {
  const words = nameWords(b).filter(w => w !== 'mohd' && w.length >= 4);
  return nameWords(a).some(w => words.includes(w));
}

function compareNodes(a: PersonFacts, b: PersonFacts): Evidence {
  const names = nameScore(a, b);
  let sameId = ''; let idStrength = 0; let otherId = '';
  for (const kind of KINDS) {
    const match = compareId(a.ids[kind], b.ids[kind]);
    if (match === 'same') { sameId = ID_LABEL[kind]; idStrength = 100; }
    else if (match === 'tail' && idStrength < 90) { sameId = ID_LABEL[kind]; idStrength = 90; }
    // One person can have two bank accounts, but not two Aadhaar numbers.
    else if (match === 'different' && kind !== 'account') otherId = ID_LABEL[kind];
  }
  if (sameId) {
    if (names >= 0 && names < DIFFERENT_NAME) {
      return { strength: 40, why: `Same ${sameId} but the names differ`, conflict: 'names differ' };
    }
    return { strength: idStrength, why: `Same ${sameId}` };
  }

  const genderA = sure(a.facts.gender, 0.8); const genderB = sure(b.facts.gender, 0.8);
  if (genderA && genderB && genderA !== genderB) return { strength: 0, why: '', conflict: 'gender differs' };
  const dobA = sure(a.facts.dateOfBirth); const dobB = sure(b.facts.dateOfBirth);
  const clearNames = [a, b].every(p => (p.facts.name?.conf ?? 0) >= 0.88 && !/\d/.test(p.facts.name!.value));
  if (names >= 0 && names < DIFFERENT_NAME) {
    if (!clearNames && dobA && dobA === dobB && !dobA.endsWith('-01-01') && shareWord(nameOf(a), nameOf(b))) {
      return { strength: 45, why: 'Same birth date, and the name was not read clearly' };
    }
    return { strength: 0, why: '', conflict: 'names differ' };
  }

  const relatives = relativeScore(a, b);
  const sameRelative = relatives >= SAME_NAME;
  const fathers = compareNames(a.facts.fatherDetails?.value, b.facts.fatherDetails?.value);
  const sameNames = names >= SAME_NAME && !(clearNames && isOtherName(nameOf(a), nameOf(b)));

  const base = (): Evidence => {
    if (!sameNames) {
      // Twins are often given names that rhyme, so two clearly read names are only asked about.
      if (names >= 0.8 && dobA && dobA === dobB) return { strength: clearNames ? 50 : 72, why: 'Similar name and same birth date' };
      if (names >= 0.8 && sameRelative) return { strength: 45, why: 'Similar name and same parent or spouse' };
      if (names < 0 && sameRelative) return { strength: 35, why: 'Same father or husband is printed on it' };
      return { strength: names >= 0.8 ? 25 : 0, why: names >= 0.8 ? 'Similar name' : '' };
    }
    if (dobA && dobA === dobB) return { strength: 88, why: 'Same name and birth date' };
    if (sameRelative) return { strength: 84, why: 'Same name and same parent or spouse' };
    if (a.facts.mobileNumber && a.facts.mobileNumber.value === b.facts.mobileNumber?.value) return { strength: 80, why: 'Same name and mobile number' };
    const words = Math.min(nameLength(nameOf(a)), nameLength(nameOf(b)));
    const otherFather = fathers >= 0 && fathers < DIFFERENT_NAME;
    if (names >= 0.94 && words >= 2 && !otherFather) return { strength: 65, why: 'Same full name' };
    return { strength: otherFather ? 15 : 40, why: otherFather ? 'Same name, but a different father' : 'Similar name' };
  };
  const found = base();
  if (otherId) {
    // One misread character gives a "different" number, so ask when everything else agrees.
    return { strength: sameNames && (sameRelative || dobA && dobA === dobB) ? 40 : 0, why: `Same name, but the ${otherId} looks different`, conflict: `${otherId} differs` };
  }
  if (dobA && dobB && dobA !== dobB) {
    return { strength: sameNames ? 40 : 0, why: 'Same name, but the birth dates differ', conflict: 'birth date differs' };
  }
  return found;
}

// ---------------------------------------------------------------------------
// Merging the facts of one person
// ---------------------------------------------------------------------------

const SOURCE_ORDER: Record<FactSource, number> = { saved: 5, qr: 4, mrz: 3, text: 2, ocr: 1 };
const NAME_KEYS = new Set<FactKey>(['name', 'fatherDetails', 'motherDetails', 'spouseName']);
const CHECKED_KEYS: Partial<Record<FactKey, string>> = {
  name: 'Name', gender: 'Gender', dateOfBirth: 'Birth date', age: 'Age', fatherDetails: 'Father', motherDetails: 'Mother',
  spouseName: 'Husband / wife', permanentAddress: 'Address', birthPlace: 'Birth place',
};
/** Below this the user is asked to compare the field with the card. */
export const SURE_ENOUGH = 0.75;

/** Many cards print names in capitals only: "FAIZAN PARVEZ" becomes "Faizan Parvez". */
const inNameCase = (name: string) => (/[a-z]/.test(name) ? name : name.replace(/[A-Z]+/g, w => w[0] + w.slice(1).toLowerCase()));

interface Merged { facts: Partial<Record<FactKey, Fact>>; checks: FieldCheck[]; filled: FactKey[] }

function sameValue(key: FactKey, a: string, b: string): boolean {
  if (NAME_KEYS.has(key)) return compareNames(a, b) >= SAME_NAME;
  const fold = (s: string) => s.toLowerCase().replace(/[^a-z0-9\u0900-\u097f]/g, '');
  if (key === 'permanentAddress') {
    const x = fold(a); const y = fold(b);
    return x.includes(y) || y.includes(x);
  }
  return fold(a) === fold(b);
}

/** Printed on Aadhaar cards only in recent years; such a card holds the corrected details. */
const NEW_PRINT = /proof\s*of\s*identity|not\s*of\s*citizenship|details\s*as\s*on/i;

/**
 * Two cards of one person with different birth dates: the newer print comes first, and otherwise
 * the exact date, because "1 January" is what offices write when only the year is known.
 * The user is asked either way. True when an older card was put second.
 */
function preferNewBirthDate(groups: Array<{ facts: Fact[]; doubt: number }>, nodes: Node[]): boolean {
  if (groups.length < 2 || SOURCE_ORDER[groups[0].facts[0].source] >= 4) return false;
  const isNew = (g: { facts: Fact[] }) => nodes.some(n => n.doc && NEW_PRINT.test(n.doc.text) && g.facts.includes(n.facts.facts.dateOfBirth!));
  const clear = groups.filter(g => 1 - g.doubt >= 0.6);
  const fresh = clear.filter(isNew);
  const exact = clear.filter(g => !g.facts[0].value.endsWith('-01-01'));
  const first = fresh.length === 1 ? fresh[0] : fresh.length === 0 && exact.length === 1 ? exact[0] : null;
  if (!first) return false;
  groups.splice(groups.indexOf(first), 1);
  groups.unshift(first);
  return fresh.length === 1;
}

const TITLE = /^(?:mo(?:hd|hammad|hammed)|md|sri|shri|smt|मो|मु|मौ|मोहम्मद|श्री|श्रीमती)\.?$/i;

/** "14/27", the way houses are numbered in old towns. */
const houseOf = (address: string | undefined) => address?.match(/(?<![\d/])\d{1,4}\/\d{1,4}(?![\d/])/)?.[0];

function mergeFacts(nodes: Node[]): Merged {
  const keys = new Set(nodes.flatMap(n => Object.keys(n.facts.facts) as FactKey[]));
  const out: Merged = { facts: {}, checks: [], filled: [] };
  for (const key of keys) {
    const all = nodes.map(n => n.facts.facts[key]).filter((f): f is Fact => Boolean(f));
    const groups: Array<{ facts: Fact[]; doubt: number }> = [];
    for (const fact of [...all].sort((a, b) => SOURCE_ORDER[b.source] - SOURCE_ORDER[a.source] || b.conf - a.conf)) {
      const group = groups.find(g => sameValue(key, g.facts[0].value, fact.value));
      if (group) { group.facts.push(fact); group.doubt *= 1 - fact.conf * 0.9; }
      else groups.push({ facts: [fact], doubt: 1 - fact.conf * 0.95 });
    }
    // A saved value is never overwritten; then QR; then whatever the most cards agree on.
    const rank = (g: (typeof groups)[number]) => {
      const source = SOURCE_ORDER[g.facts[0].source];
      return (source >= 4 ? source * 10 : 0) + (1 - g.doubt);
    };
    groups.sort((a, b) => rank(b) - rank(a));
    const older = key === 'dateOfBirth' && preferNewBirthDate(groups, nodes);
    const [best, other] = groups;
    const pick = [...best.facts].sort((a, b) => {
      const latin = (f: Fact) => (/[\u0900-\u097f]/.test(f.value) ? 0 : 1);
      return SOURCE_ORDER[b.source] - SOURCE_ORDER[a.source] || latin(b) - latin(a)
        || (key === 'permanentAddress' ? addressWorth(b) - addressWorth(a) : b.conf - a.conf);
    })[0];
    const conf = Math.max(pick.conf, 1 - best.doubt);
    const value = pick.source !== 'saved' && NAME_KEYS.has(key) ? inNameCase(pick.value) : pick.value;
    out.facts[key] = { ...pick, value, conf };
    if (pick.source !== 'saved') out.filled.push(key);

    const label = CHECKED_KEYS[key];
    if (!label) continue;
    if (key === 'age' && out.facts.dateOfBirth) continue;
    const clash = other && 1 - other.doubt >= 0.6 && other.facts.some(f => f.source !== 'saved');
    if (clash && key !== 'permanentAddress' && key !== 'age') {
      out.checks.push({ field: key, reason: `${label}: ${older ? 'an older' : 'another'} card says "${other.facts[0].value}"` });
    } else if (pick.source === 'ocr' && conf < SURE_ENOUGH) {
      out.checks.push({ field: key, reason: `${label}: not read clearly` });
    }
  }
  const dob = out.facts.dateOfBirth;
  if (dob) {
    const age = ageFromDob(dob.value);
    if (age !== null) out.facts.age = { ...dob, value: String(age) };
    out.checks = out.checks.filter(c => c.field !== 'age');
  }
  return out;
}

function mergeIds(nodes: Node[]): PersonFacts['ids'] {
  const ids: PersonFacts['ids'] = {};
  for (const kind of KINDS) {
    const all = nodes.map(n => n.facts.ids[kind]).filter((i): i is IdFact => Boolean(i));
    const best = all.find(i => i.ok && i.key) ?? all.find(i => i.ok);
    if (best) ids[kind] = best;
  }
  return ids;
}

// ---------------------------------------------------------------------------
// Linking
// ---------------------------------------------------------------------------

export function linkPages(input: LinkInput): LinkResult {
  const decisions = input.decisions ?? {};
  const docs = [...input.docs].sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
  const docById = new Map(docs.map(d => [d.id, d]));
  const existing = input.existingMembers ?? [];

  const skippedDocIds: string[] = [];
  const householdDocIds: string[] = [];
  const review: ReviewItem[] = [];
  const nodes: Node[] = existing.map((member, i) => ({ id: member.id, order: i - 1000, facts: factsFromMember(member), member }));

  for (const doc of docs) {
    const choice = decisions[doc.id];
    if (choice?.kind === 'skip') skippedDocIds.push(doc.id);
    else if (choice?.kind === 'household') householdDocIds.push(doc.id);
    else if ((choice && choice.kind !== 'new') || doc.scope === 'person' || (choice && doc.scope === 'unclear')) nodes.push({ id: doc.id, order: doc.order, facts: doc.person, doc });
    else if (doc.scope === 'household') householdDocIds.push(doc.id);
    else {
      review.push({
        key: doc.id, docId: doc.id, kind: 'unreadable',
        question: 'This page could not be read', detail: doc.problems[0] || 'Take the photo again, or choose whose it is', suggestions: [],
      });
    }
  }

  // People listed on a ration card that the user added take part like any other page.
  for (const docId of householdDocIds) {
    const doc = docById.get(docId)!;
    doc.rows.forEach((row, i) => {
      const id = `${docId}#${i}`;
      if (decisions[id]?.kind === 'new') nodes.push({ id, order: doc.order + (i + 1) / 100, facts: row });
    });
  }

  // --- groups of pages (union-find) ---
  const index = new Map(nodes.map((n, i) => [n.id, i]));
  const parent = nodes.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const membersOf = (root: number) => nodes.filter((_, i) => find(i) === root);
  const reasons = new Map<number, string[]>();
  const join = (a: number, b: number, why: string) => {
    const x = find(a); const y = find(b);
    if (x === y) return;
    const [keep, gone] = nodes[x].order <= nodes[y].order ? [x, y] : [y, x];
    parent[gone] = keep;
    reasons.set(keep, [...(reasons.get(keep) || []), ...(reasons.get(gone) || []), ...(why ? [why] : [])]);
  };

  const moved = (n: Node) => {
    const d = decisions[n.id];
    return Boolean(d && 'move' in d && d.move);
  };

  // 1. What the user said comes first.
  for (const [key, choice] of Object.entries(decisions)) {
    if (choice.kind !== 'person') continue;
    const a = index.get(key); const b = index.get(choice.ref);
    if (a !== undefined && b !== undefined) join(a, b, 'You chose this');
  }

  // 2. Every pair of pages, strongest evidence first.
  const pairs: Array<{ a: number; b: number; e: Evidence }> = [];
  for (let i = 0; i < nodes.length; i += 1) {
    for (let j = i + 1; j < nodes.length; j += 1) {
      if (nodes[i].member && nodes[j].member) continue;
      const e = compareNodes(nodes[i].facts, nodes[j].facts);
      if (e.strength > 0) pairs.push({ a: i, b: j, e });
    }
  }
  pairs.sort((x, y) => y.e.strength - x.e.strength);
  const weak: typeof pairs = [];
  for (const pair of pairs) {
    const { a, b, e } = pair;
    if (find(a) === find(b)) continue;
    if (e.conflict || e.strength < 60 || moved(nodes[a]) || moved(nodes[b])) { weak.push(pair); continue; }
    const left = membersOf(find(a)); const right = membersOf(find(b));
    const twoSaved = left.some(n => n.member) && right.some(n => n.member);
    const clash = twoSaved || left.some(x => right.some(y => {
      const other = compareNodes(x.facts, y.facts);
      return Boolean(other.conflict) && other.strength < 90;
    }));
    if (clash) { weak.push(pair); continue; }
    join(a, b, e.why);
  }

  // --- people ---
  interface Group { root: number; nodes: Node[]; merged: Merged; person: PersonRow }
  const groups = new Map<number, Node[]>();
  nodes.forEach((n, i) => { const root = find(i); groups.set(root, [...(groups.get(root) || []), n]); });

  const people: Group[] = [];
  const nameless: Array<{ root: number; nodes: Node[] }> = [];
  for (const [root, list] of [...groups].sort((a, b) => nodes[a[0]].order - nodes[b[0]].order)) {
    list.sort((a, b) => a.order - b.order);
    const saved = list.find(n => n.member)?.member;
    const chosen = list.some(n => decisions[n.id]?.kind === 'new');
    const named = list.some(n => n.facts.facts.name);
    if (!saved && !named && !chosen) { nameless.push({ root, nodes: list }); continue; }
    const merged = mergeFacts(list);
    if (!saved && people.length >= input.maxMembers) {
      for (const n of list) {
        review.push({
          key: n.id, docId: n.id, kind: 'too-many', suggestions: [],
          question: `${merged.facts.name?.value || 'This person'} is person number ${input.maxMembers + 1} or later`,
          detail: `One family can have ${input.maxMembers} people. The photo is saved.`,
        });
      }
      continue;
    }
    people.push({ root, nodes: list, merged, person: buildPerson(list, merged, saved, reasons.get(root) || []) });
  }

  // --- household papers: relations and details for people already in the table ---
  const personByName = (facts: PersonFacts) => {
    const hits = people.filter(p => {
      const e = nameScore(facts, { facts: p.merged.facts, ids: {}, otherName: p.nodes.find(n => n.facts.otherName)?.facts.otherName });
      const gender = sure(facts.facts.gender, 0.8);
      return e >= SAME_NAME && !(gender && p.merged.facts.gender && gender !== p.merged.facts.gender.value);
    });
    return hits.length === 1 ? hits[0] : undefined;
  };
  /** A row of a member list may hold only part of a name, but its birth date settles whose it is. */
  const personOfRow = (row: PersonFacts) => {
    const byName = personByName(row);
    if (byName) return byName;
    const tail = row.ids.aadhaar?.tail;
    const byId = tail ? people.filter(p => p.nodes.some(n => n.facts.ids.aadhaar?.ok && n.facts.ids.aadhaar.tail === tail)) : [];
    const born = sure(row.facts.dateOfBirth); const name = nameOf(row);
    const fits = (p: Group) => {
      const f = p.merged.facts;
      return [f.name?.value, p.nodes.find(n => n.facts.otherName)?.facts.otherName].some(n => isPartOfName(name, n));
    };
    if (byId.length === 1 && (!name || fits(byId[0]))) return byId[0];
    if (!born) return undefined;
    const sameDay = people.filter(p => p.merged.facts.dateOfBirth?.value === born);
    const hits = sameDay.length === 1 && !name ? sameDay : sameDay.filter(fits);
    return hits.length === 1 ? hits[0] : undefined;
  };
  const fromRation = new Set<string>();
  for (const docId of householdDocIds) {
    const doc = docById.get(docId)!;
    // A gas or electricity paper names one person: "Rukhsana Parveen, W/O Saleem Parvez, 14/7 ...".
    const holder = personByName(doc.person);
    if (holder) {
      for (const field of ['spouseName', 'fatherDetails', 'gender', 'maritalStatus', 'permanentAddress', 'mobileNumber'] as const) {
        const fact = doc.person.facts[field];
        const { member, checks, filled } = holder.person;
        if (!fact || member.fields[field]?.trim()) continue;
        member.fields[field] = NAME_KEYS.has(field) ? inNameCase(fact.value) : fact.value;
        filled.push(field);
        if (CHECKED_KEYS[field] && fact.source === 'ocr' && fact.conf < SURE_ENOUGH) checks.push({ field, reason: `${CHECKED_KEYS[field]}: not read clearly` });
      }
    }
    doc.rows.forEach((row, i) => {
      const key = `${docId}#${i}`;
      let target = personOfRow(row);
      if (!target) {
        const choice = decisions[key];
        if (choice?.kind === 'skip') return;
        const name = nameOf(row) || '';
        target = people.find(p => p.nodes.some(n => n.id === key));
        if (!target) {
          const about = [name ? '' : 'Name not read clearly', row.facts.relationToHead?.value.split(' / ')[0], row.facts.age ? `${row.facts.age.value} years` : ''].filter(Boolean).join(', ');
          review.push({
            key, docId, kind: 'listed', suggestions: [],
            question: name ? `Add ${name} to this family?` : 'Add this person to the family?', detail: `Listed on the ${DOC_NAME(doc).toLowerCase()}${about ? ` · ${about}` : ''}`,
          });
          return;
        }
      }
      for (const [field, fact] of Object.entries(row.facts) as Array<[FactKey, Fact]>) {
        if (field === 'name') continue;
        const have = target.person.member.fields[field];
        if (field === 'dateOfBirth' && have && have !== fact.value && fact.conf >= 0.7 && !target.person.checks.some(c => c.field === 'dateOfBirth')) {
          target.person.checks.push({ field, reason: `Birth date: the ${DOC_NAME(doc).toLowerCase()} says "${fact.value}"` });
        }
        if (field === 'relationToHead') {
          if (!target.person.isExisting) { target.person.member.fields.relationToHead = fact.value; fromRation.add(target.person.id); }
        } else if (!target.person.member.fields[field] && !(field === 'age' && target.merged.facts.dateOfBirth)) {
          target.person.member.fields[field] = fact.value;
          target.person.filled.push(field);
        }
      }
    });
  }

  // --- "Son/Daughter/Wife of X" and "C/O X": settle the relation from who X is ---
  for (const p of people) {
    const relative = p.nodes.map(n => n.facts.relative).find(Boolean);
    const f = p.person.member.fields;
    if (!relative || compareNames(relative.value, f.fatherDetails) >= SAME_NAME || compareNames(relative.value, f.spouseName) >= SAME_NAME) continue;
    const other = people.find(q => q !== p && compareNames(relative.value, q.person.member.fields.name) >= SAME_NAME);
    const mine = memberAgeNumber(p.person.member);
    const theirs = other ? memberAgeNumber(other.person.member) : null;
    const theirGender = other?.person.member.fields.gender;
    if (other && mine !== null && theirs !== null) {
      if (theirs - mine >= 15) {
        const field = theirGender === 'Female' ? 'motherDetails' : 'fatherDetails';
        if (!f[field]) { f[field] = relative.value; p.person.filled.push(field); }
        continue;
      }
      if (Math.abs(theirs - mine) < 15 && theirGender && f.gender && theirGender !== f.gender && !f.spouseName) {
        f.spouseName = relative.value; p.person.filled.push('spouseName');
        continue;
      }
    }
    const fromLicence = p.nodes.some(n => n.doc?.type === 'driving_licence' && n.facts.relative === relative);
    if (fromLicence && f.gender === 'Male' && !f.fatherDetails) {
      f.fatherDetails = relative.value; p.person.filled.push('fatherDetails');
    } else if (!f.fatherDetails || !f.spouseName) {
      p.person.notes.push(`Card names ${relative.value}, but not how they are related`);
    }
  }

  // --- the same person named on several papers: one spelling, and what the role says about them ---
  for (const p of people) {
    const { member, checks, filled } = p.person;
    for (const field of ['fatherDetails', 'motherDetails', 'spouseName'] as const) {
      const value = member.fields[field];
      if (!value) continue;
      const matches = people.filter(q => q !== p && compareNames(value, q.person.member.fields.name) >= SAME_NAME);
      if (matches.length !== 1) continue;
      const other = matches[0].person;
      const gender = field === 'fatherDetails' ? 'Male' : field === 'motherDetails' ? 'Female'
        : member.fields.gender === 'Female' ? 'Male' : member.fields.gender === 'Male' ? 'Female' : '';
      if (gender && !other.member.fields.gender) { other.member.fields.gender = gender; other.filled.push('gender'); }
      const doubt = checks.findIndex(c => c.field === field && /not read clearly/.test(c.reason));
      // One person, one spelling: a name printed in Hindi here and in English on the person's own card.
      if (doubt < 0 && filled.includes(field) && /[\u0900-\u097f]/.test(value) && !/[\u0900-\u097f]/.test(other.member.fields.name)) {
        member.fields[field] = other.member.fields.name;
      }
      if (doubt >= 0 && filled.includes(field) && !other.checks.some(c => c.field === 'name')) {
        member.fields[field] = other.member.fields.name;
        checks.splice(doubt, 1);
      }
    }
  }

  // --- "Mother: Nazia ..." beside a father whose wife is Nazia: the same couple, though the second word was misread ---
  for (const p of people) {
    const { member, checks, filled } = p.person;
    for (const [field, partner] of [['motherDetails', 'fatherDetails'], ['fatherDetails', 'motherDetails']] as const) {
      const value = member.fields[field];
      if (!value || !filled.includes(field) || people.some(q => compareNames(value, q.person.member.fields.name) >= SAME_NAME)) continue;
      const known = people.filter(q => q !== p && compareNames(member.fields[partner], q.person.member.fields.name) >= SAME_NAME);
      const couple = known.length === 1 ? people.filter(q => q !== p && q !== known[0] && (
        compareNames(q.person.member.fields.spouseName, known[0].person.member.fields.name) >= SAME_NAME
        || compareNames(known[0].person.member.fields.spouseName, q.person.member.fields.name) >= SAME_NAME)) : [];
      const first = value.split(/\s+/).find(w => !TITLE.test(w)) ?? '';
      if (couple.length !== 1 || nameLength(value) < 2 || compareNames(first, couple[0].person.member.fields.name) < SAME_NAME) continue;
      member.fields[field] = couple[0].person.member.fields.name;
      p.person.checks = checks.filter(c => c.field !== field);
    }
  }

  // --- one digit off from the house number on the family's other papers: probably misread ---
  const houses = new Map<string, number>();
  for (const d of docs) { const h = houseOf(d.person.facts.permanentAddress?.value); if (h) houses.set(h, (houses.get(h) ?? 0) + 1); }
  for (const p of people) {
    const { member, filled } = p.person;
    const mine = houseOf(member.fields.permanentAddress);
    if (!mine || !filled.includes('permanentAddress')) continue;
    const usual = [...houses].find(([h, n]) => n >= 2 && n >= (houses.get(mine) ?? 0) * 2 && h.length === mine.length && [...h].filter((c, i) => c !== mine[i]).length === 1);
    if (!usual) continue;
    p.person.checks = [...p.person.checks.filter(c => c.field !== 'permanentAddress'), { field: 'permanentAddress', reason: `Address: other papers say house ${usual[0]}` }];
  }

  // --- pages without a name: ask, with the likely people first ---
  const personOf = (nodeIndex: number) => people.find(p => p.root === find(nodeIndex));
  for (const group of nameless) {
    const main = group.nodes.find(n => n.doc)!;
    const doc = main.doc!;
    const scored = people.map(p => {
      let points = 0; const why: string[] = [];
      const pageIds = new Set(p.nodes.map(n => n.doc?.pageId));
      for (const n of group.nodes) for (const m of p.nodes) {
        const e = compareNodes(n.facts, m.facts);
        if (e.conflict) return null;
        if (e.strength > points) { points = e.strength; if (e.why) why.unshift(e.why); }
      }
      if (group.nodes.some(n => n.doc && pageIds.has(n.doc.pageId))) { points += 30; why.push('Same photo'); }
      const sameType = p.nodes.filter(m => m.doc?.type === doc.type);
      if (doc.side === 'back' && sameType.some(m => m.doc!.side === 'front') && !sameType.some(m => m.doc!.side !== 'front')) {
        points += 12; why.push(`Has the front of ${/^[AEIOU]/.test(DOC_NAME(doc)) ? 'an' : 'a'} ${DOC_NAME(doc)}`);
      }
      if (sameType.length === 0 && doc.type === 'driving_licence' && !p.person.isExisting) points -= 5;
      if (p.nodes.some(m => m.doc && Math.abs(m.order - main.order) <= 1)) points += 3;
      return { personId: p.person.id, points, why: why[0] || '' };
    }).filter((s): s is { personId: string; points: number; why: string } => Boolean(s))
      .sort((a, b) => b.points - a.points);
    const strong = scored.filter(s => s.points >= 12);
    review.push({
      key: main.id, docId: main.id, kind: 'whose',
      question: `Whose ${DOC_NAME(doc)} is this?`,
      detail: 'There is no name on this side of the card',
      suggestions: (strong.length ? strong : scored).slice(0, 3).map(({ personId, why }) => ({ personId, why })),
    });
  }

  // --- people who may be the same person ---
  const asked = new Set<string>();
  for (const { a, b, e } of weak) {
    if (e.strength < 40 || e.strength >= 60 && !e.conflict && !(moved(nodes[a]) || moved(nodes[b]))) continue;
    const p = personOf(a); const q = personOf(b);
    if (!p || !q || p === q || (p.person.isExisting && q.person.isExisting)) continue;
    const [keep, other] = p.nodes[0].order <= q.nodes[0].order ? [p, q] : [q, p];
    const subject = other.nodes.find(n => n.doc);
    const pair = `${keep.person.id}|${other.person.id}`;
    if (!subject || asked.has(pair) || other.nodes.some(n => decisions[n.id]?.kind === 'new')) continue;
    asked.add(pair);
    review.push({
      key: subject.id, docId: subject.id, kind: 'same-person',
      question: `Is this also ${keep.person.member.fields.name || 'the same person'}?`,
      detail: e.why, suggestions: [{ personId: keep.person.id, why: e.why }],
    });
  }

  // --- family tree ---
  const rationHead = people.find(p => fromRation.has(p.person.id) && parseKinshipRole(p.person.member.fields.relationToHead, false) === 'head');
  const useRation = !input.existingHeadId || rationHead?.person.id === input.existingHeadId;
  const keep = new Set(existing.map(m => m.id));
  for (const p of people) {
    if (!fromRation.has(p.person.id)) continue;
    // Ration relations are relative to the head printed on that card, so they need that head here.
    if (rationHead && useRation) keep.add(p.person.id);
    else p.person.member.fields.relationToHead = '';
  }
  const tree = inferHouseholdTree(people.map(p => p.person.member), {
    existingHeadId: input.existingHeadId,
    keepExistingRelations: keep,
  });
  const table = tree.members.map(member => {
    const { person } = people.find(p => p.person.id === member.id)!;
    return { ...person, member };
  });

  // --- documents to save ---
  const assigned: Record<string, string> = {};
  for (const p of people) for (const n of p.nodes) if (n.doc) assigned[n.id] = p.person.id;
  const timestamp = nowIso();
  const documents: PhaseTwoDocument[] = docs
    .filter(d => assigned[d.id] || householdDocIds.includes(d.id))
    .map(d => ({
      id: d.id, hlb: input.hlb, memberId: assigned[d.id], documentNumber: d.documentNumber || 'Not recorded',
      documentType: d.type, extractionTier: d.readBy === 'qr' ? 'tier1_qr' : d.readBy === 'mrz' ? 'tier1_structured' : d.readBy === 'text' ? 'manual' : 'tier2_ocr',
      fileName: d.fileName, extractedText: d.text, createdAt: timestamp,
    }));

  const order: ReviewKind[] = ['whose', 'same-person', 'unreadable', 'listed', 'too-many'];
  review.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || (docById.get(a.docId)?.order ?? 0) - (docById.get(b.docId)?.order ?? 0));
  return {
    people: table, members: tree.members, headMemberId: tree.headMemberId, review,
    householdDocIds, skippedDocIds, documents, assigned,
  };
}

function buildPerson(list: Node[], merged: Merged, saved: FamilyMember | undefined, because: string[]): PersonRow {
  const base = saved ?? { ...createMember(false, 'ocr'), id: `member_${list[0].id.replace(/^[a-z]+_/, '').replace('#', '_')}` };
  const fields: Record<string, string> = { ...emptyMemberFields(), ...(saved?.fields ?? {}) };
  const filled: FactKey[] = [];
  for (const [key, fact] of Object.entries(merged.facts) as Array<[FactKey, Fact]>) {
    if (saved && fields[key]?.trim()) continue;
    fields[key] = key === 'relationToHead' ? KINSHIP_LABELS[parseKinshipRole(fact.value, false)] : fact.value;
    filled.push(key);
  }
  const ids = mergeIds(list);
  for (const [kind, field] of ID_FIELDS) {
    const id = ids[kind];
    if (!id || fields[field]?.trim()) continue;
    fields[field] = id.full ?? maskSensitiveIdentifier(field, `00000000${id.tail}`);
  }
  const typed = list.every(n => !n.doc || n.doc.readBy === 'text');
  const accounts = list.flatMap(n => (n.doc && n.facts.ids.account ? [n.facts.ids.account] : []));
  const unsure = [...new Set(accounts.filter(a => !a.ok && !accounts.some(b => b.ok && b.tail === a.tail)).map(a => a.tail))];
  return {
    id: base.id,
    ref: saved ? saved.id : list[0].id,
    member: { ...base, source: saved?.source ?? (typed ? 'manual' : 'ocr'), fields, updatedAt: filled.length && saved ? nowIso() : base.updatedAt },
    isExisting: Boolean(saved),
    docIds: list.filter(n => n.doc).map(n => n.id),
    because: [...new Set(because)],
    checks: [
      ...merged.checks.filter(c => !saved || filled.some(f => f === c.field) || c.reason.includes('another card')),
      ...(unsure.length > 0 ? [{ field: 'account' as const, reason: `Bank account ending ${unsure.join(' and ')}: not read clearly` }] : []),
    ],
    notes: list.some(n => n.facts.ids.aadhaar && !n.facts.ids.aadhaar.ok) && !ids.aadhaar ? ['Aadhaar number was not read clearly'] : [],
    filled,
  };
}

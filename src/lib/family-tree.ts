/**
 * NakshaBot Phase 2 — Step 6: Local Age-Wise Family Tree & Dynamic Head-of-Household Hierarchy
 *
 * 100% on-device, deterministic kinship graph + BFS relation recalculation.
 * No network calls, no external services, no PII leaves the browser.
 *
 * Key invariants:
 * - Infant age 0 is treated as a valid numeric age (0 > unknown null), never falsy.
 * - Swapping Head of Household recalculates every member's `relationToHead`
 *   via shortest reduced kinship path from the new Head, preserving gender
 *   semantics across generations (nuclear & 3-generation Indian joint families).
 * - Tree layout groups members by generation tier (Grandparents -> Parents ->
 *   Head/Spouse/Siblings -> Children/In-laws -> Grandchildren -> Other) and sorts
 *   age-wise descending inside every tier (and in the flat age-wise view).
 * - `parseKinshipRole` / `matchKinshipRole` are the ONE relation-word parser and
 *   `orderMembersForRegister` is the ONE census register ordering; `sortMembers`
 *   in phase-two.ts delegates here.
 *
 * Module-cycle invariant (phase-two.ts <-> family-tree.ts):
 * phase-two.ts imports `orderMembersForRegister` from this file and this file imports
 * helpers from phase-two.ts. That ES-module cycle is safe ONLY because neither module
 * touches the other's bindings during module evaluation (top level) — every cross-module
 * reference here lives inside a function body, and all of them are hoisted function
 * declarations. Keep it that way: never use a phase-two import at the top level of this
 * file (and never import questions-schema.ts here, whose top level reads phase-two data).
 * Covered by the load-order test in __tests__/family-order-search.test.ts.
 */

import {
  familyHead,
  makeId,
  memberName,
  nowIso,
  parseDate,
  type FamilyMember,
  type FamilyRecord,
} from './phase-two';

export type KinshipRole =
  | 'head'
  | 'spouse'
  | 'son'
  | 'daughter'
  | 'father'
  | 'mother'
  | 'brother'
  | 'sister'
  | 'daughter_in_law'
  | 'son_in_law'
  | 'father_in_law'
  | 'mother_in_law'
  | 'grandson'
  | 'granddaughter'
  | 'grandchild'
  | 'grandfather'
  | 'grandmother'
  | 'brother_in_law'
  | 'sister_in_law'
  | 'uncle'
  | 'aunt'
  | 'nephew'
  | 'niece'
  | 'cousin'
  | 'other_relative'
  | 'not_related';

export type EffectiveGender = 'Male' | 'Female' | 'Unknown';

export const KINSHIP_LABELS: Record<KinshipRole, string> = {
  head: 'Head / मुखिया',
  spouse: 'Spouse / पति/पत्नी',
  son: 'Son / पुत्र',
  daughter: 'Daughter / पुत्री',
  father: 'Father / पिता',
  mother: 'Mother / माता',
  brother: 'Brother / भाई',
  sister: 'Sister / बहन',
  daughter_in_law: 'Daughter-in-law / बहू',
  son_in_law: 'Son-in-law / दामाद',
  father_in_law: 'Father-in-law / ससुर',
  mother_in_law: 'Mother-in-law / सास',
  grandson: 'Grandson / पोता',
  // Correct Hindi spelling is पोती; the legacy "पोत्री" is still accepted by parseKinshipRole.
  granddaughter: 'Granddaughter / पोती',
  grandchild: 'Grandchild / पोता/पोती',
  grandfather: 'Grandfather / दादा',
  grandmother: 'Grandmother / दादी',
  brother_in_law: 'Brother-in-law / देवर/जेठ/साला',
  sister_in_law: 'Sister-in-law / भाभी/ननद/साली',
  uncle: 'Uncle / चाचा/ताऊ/मामा',
  aunt: 'Aunt / चाची/ताई/मामी',
  nephew: 'Nephew / भतीजा/भांजा',
  niece: 'Niece / भतीजी/भांजी',
  cousin: 'Cousin / चचेरा/ममेरा भाई-बहन',
  other_relative: 'Other relative / अन्य रिश्तेदार',
  not_related: 'Not related / संबंधित नहीं',
};

/** Full bilingual relation select options (preserves every original option). */
export const EXTENDED_RELATION_OPTIONS: string[] = [
  KINSHIP_LABELS.head,
  KINSHIP_LABELS.spouse,
  KINSHIP_LABELS.son,
  KINSHIP_LABELS.daughter,
  KINSHIP_LABELS.father,
  KINSHIP_LABELS.mother,
  KINSHIP_LABELS.brother,
  KINSHIP_LABELS.sister,
  KINSHIP_LABELS.daughter_in_law,
  KINSHIP_LABELS.son_in_law,
  KINSHIP_LABELS.father_in_law,
  KINSHIP_LABELS.mother_in_law,
  KINSHIP_LABELS.grandson,
  KINSHIP_LABELS.granddaughter,
  KINSHIP_LABELS.grandchild,
  KINSHIP_LABELS.grandfather,
  KINSHIP_LABELS.grandmother,
  KINSHIP_LABELS.brother_in_law,
  KINSHIP_LABELS.sister_in_law,
  KINSHIP_LABELS.uncle,
  KINSHIP_LABELS.aunt,
  KINSHIP_LABELS.nephew,
  KINSHIP_LABELS.niece,
  KINSHIP_LABELS.cousin,
  KINSHIP_LABELS.other_relative,
  KINSHIP_LABELS.not_related,
];

// ---------------------------------------------------------------------------
// Infant-safe Age Helpers (age === 0 is a valid completed-year age)
// ---------------------------------------------------------------------------

/**
 * Computes a member's completed age in years as `number | null`.
 * Returns `0` for infants under 1 year old (never coerced to null / -1).
 */
export function memberAgeNumber(member: FamilyMember, referenceDate: Date = new Date()): number | null {
  const dobRaw = member.fields.dateOfBirth?.trim();
  if (dobRaw) {
    const iso = /^\d{4}-\d{2}-\d{2}$/.test(dobRaw) ? dobRaw : parseDate(dobRaw);
    if (iso) {
      const birth = new Date(`${iso}T00:00:00`);
      if (!Number.isNaN(birth.getTime())) {
        let age = referenceDate.getFullYear() - birth.getFullYear();
        const monthDiff = referenceDate.getMonth() - birth.getMonth();
        if (monthDiff < 0 || (monthDiff === 0 && referenceDate.getDate() < birth.getDate())) {
          age -= 1;
        }
        if (age >= 0 && age < 130) return age;
      }
    }
  }

  const rawAge = member.fields.age?.trim();
  if (rawAge !== undefined && rawAge !== '' && /^\d{1,3}$/.test(rawAge)) {
    const parsed = Number.parseInt(rawAge, 10);
    if (Number.isFinite(parsed) && parsed >= 0 && parsed < 130) return parsed;
  }

  return null;
}

/**
 * Formats a member's age for display, labeling `0` explicitly as an infant
 * (`0 yr (Infant)` or compact `0 (Infant)`), and `null` as `—`.
 */
export function formatMemberAge(
  member: FamilyMember,
  options: { compact?: boolean; referenceDate?: Date } = {},
): string {
  const age = memberAgeNumber(member, options.referenceDate);
  if (age === null) return '—';
  if (age === 0) return options.compact ? '0 (Infant)' : '0 yr (Infant)';
  if (options.compact) return `${age} yrs`;
  return age === 1 ? '1 yr' : `${age} yrs`;
}

/**
 * Compares two members strictly by age descending:
 * - Known ages come before unknown ages (`null`).
 * - Infant `0` sorts AFTER `1+` and strictly BEFORE unknown (`null`).
 * - Ties break by Head first, then alphabetical name.
 */
export function compareMembersByAgeDesc(
  a: FamilyMember,
  b: FamilyMember,
  referenceDate: Date = new Date(),
): number {
  const ageA = memberAgeNumber(a, referenceDate);
  const ageB = memberAgeNumber(b, referenceDate);
  if (ageA !== null && ageB !== null && ageA !== ageB) return ageB - ageA;
  if (ageA !== null && ageB === null) return -1;
  if (ageA === null && ageB !== null) return 1;
  if (a.isHead !== b.isHead) return a.isHead ? -1 : 1;
  return memberName(a).localeCompare(memberName(b));
}

// ---------------------------------------------------------------------------
// Text Folding & Relation-Word Parsing (single source of truth)
// ---------------------------------------------------------------------------

/**
 * Folds free text for robust, script-aware matching:
 * - Latin diacritics removed (José -> jose)
 * - Devanagari nukta dropped (लड़का -> लडका, क़ -> क), chandrabindu folded to anusvara (माँ -> मां)
 * - zero-width joiners removed, Devanagari digits -> ASCII, curly apostrophes -> '
 * - lower-cased, whitespace collapsed and trimmed
 */
export function foldMatchText(input: string | null | undefined): string {
  return String(input ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f\u093c]/g, '')
    .normalize('NFC')
    .replace(/\u0901/g, '\u0902')
    .replace(/[\u200b-\u200d\u2060\ufeff]/g, '')
    .replace(/[\u0966-\u096f]/g, digit => String(digit.charCodeAt(0) - 0x0966))
    .replace(/[\u2018\u2019\u0060\u00b4]/g, "'")
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/** Splits already-folded relation text into whole-word tokens; a possessive "'s" becomes its own token. */
function relationTokens(folded: string): string[] {
  const tokens: string[] = [];
  for (const piece of folded.split(/[^\p{L}\p{M}\p{N}']+/u)) {
    if (!piece) continue;
    const possessive = /^(.+?)'s$/.exec(piece);
    const word = (possessive ? possessive[1] : piece).replace(/'/g, '');
    if (word) tokens.push(word);
    if (possessive) tokens.push("'s");
  }
  return tokens;
}

/**
 * Whole-word relation vocabulary (English, Hindi, common Hinglish). Matching is token based,
 * so "son" never matches "person"/"grandson", and "पुत्र" never matches "पुत्रवधू".
 * Step/adopted children need no aliases of their own: "adopted son", "सौतेला बेटा", "दत्तक पुत्र"
 * all contain a plain child word.
 */
const KINSHIP_ROLE_ALIASES: Record<KinshipRole, readonly string[]> = {
  head: ['head', 'self', 'hoh', 'mukhiya', 'मुखिया', 'स्वयं'],
  spouse: ['spouse', 'wife', 'husband', 'pati', 'patni', 'biwi', 'पति', 'पत्नी', 'जीवनसाथी', 'बीवी', 'शौहर'],
  son: ['son', 'stepson', 'beta', 'bete', 'putra', 'ladka', 'पुत्र', 'सुपुत्र', 'बेटा', 'बेटे', 'लड़का', 'लड़के'],
  daughter: ['daughter', 'stepdaughter', 'beti', 'putri', 'ladki', 'पुत्री', 'सुपुत्री', 'बेटी', 'लड़की'],
  father: ['father', 'stepfather', 'dad', 'papa', 'pita', 'pitaji', 'पिता', 'पिताजी', 'बाप'],
  mother: ['mother', 'stepmother', 'mom', 'mummy', 'maa', 'mata', 'mataji', 'माता', 'माताजी', 'माँ', 'मां'],
  brother: ['brother', 'stepbrother', 'bhai', 'bhaiya', 'भाई', 'भैया'],
  sister: ['sister', 'stepsister', 'bahan', 'behen', 'didi', 'बहन', 'बहिन', 'दीदी'],
  daughter_in_law: ['daughter in law', 'daughterinlaw', 'bahu', 'बहू', 'बहु', 'पुत्रवधू', 'पुत्रवधु'],
  son_in_law: ['son in law', 'soninlaw', 'damad', 'jamai', 'दामाद', 'जमाई'],
  father_in_law: ['father in law', 'fatherinlaw', 'sasur', 'ससुर'],
  mother_in_law: ['mother in law', 'motherinlaw', 'saas', 'सास', 'सासू'],
  brother_in_law: ['brother in law', 'brotherinlaw', 'devar', 'jeth', 'jija', 'देवर', 'जेठ', 'साला', 'जीजा', 'बहनोई'],
  sister_in_law: ['sister in law', 'sisterinlaw', 'bhabhi', 'nanad', 'भाभी', 'ननद', 'साली', 'देवरानी', 'जेठानी'],
  grandchild: ['grandchild', 'grandchildren', 'grand child'],
  grandson: ['grandson', 'grand son', 'pota', 'पोता', 'पोते', 'नाती'],
  // पोती is the correct spelling; पोत्री (legacy label) is still accepted.
  granddaughter: ['granddaughter', 'grand daughter', 'poti', 'potri', 'पोती', 'पोत्री', 'नातिन', 'नतिनी'],
  grandfather: ['grandfather', 'grand father', 'dada', 'nana', 'दादा', 'दादाजी', 'नाना', 'नानाजी'],
  grandmother: ['grandmother', 'grand mother', 'dadi', 'nani', 'दादी', 'नानी'],
  uncle: ['uncle', 'chacha', 'tau', 'mama', 'fufa', 'mausa', 'चाचा', 'ताऊ', 'मामा', 'फूफा', 'मौसा'],
  aunt: ['aunt', 'chachi', 'tai', 'mami', 'bua', 'mausi', 'चाची', 'ताई', 'मामी', 'बुआ', 'मौसी'],
  nephew: ['nephew', 'bhatija', 'bhanja', 'भतीजा', 'भतीजे', 'भांजा', 'भानजा'],
  niece: ['niece', 'bhatiji', 'bhanji', 'भतीजी', 'भांजी', 'भानजी'],
  cousin: ['cousin', 'चचेरा', 'चचेरी', 'ममेरा', 'ममेरी', 'फुफेरा', 'फुफेरी', 'मौसेरा', 'मौसेरी'],
  other_relative: ['other relative', 'relative', 'other', 'रिश्तेदार', 'अन्य रिश्तेदार'],
  not_related: [
    'not related', 'unrelated', 'no relation', 'non relative', 'nonrelative', 'servant', 'tenant',
    'संबंधित नहीं', 'गैर रिश्तेदार', 'नौकर', 'किरायेदार',
  ],
};

/**
 * When one relation text mentions several roles, the most specific wins: compound in-law and
 * generational words before the nuclear words they contain ("daughter-in-law" ⊃ "daughter",
 * "Cousin / चचेरा भाई-बहन" ⊃ "भाई"), and the generic "other relative" last.
 */
const ROLE_MATCH_PRIORITY: readonly KinshipRole[] = [
  'head',
  'not_related',
  'daughter_in_law', 'son_in_law', 'father_in_law', 'mother_in_law', 'brother_in_law', 'sister_in_law',
  'grandchild', 'grandfather', 'grandmother', 'grandson', 'granddaughter',
  'cousin', 'nephew', 'niece', 'uncle', 'aunt',
  'spouse', 'father', 'mother', 'son', 'daughter', 'brother', 'sister',
  'other_relative',
];

const POSSESSIVE_MARKERS = new Set<string>(["'s", 'of', 'ka', 'ki', 'ke', 'का', 'की', 'के']);
/** Possessor words that just mean "this household" ("Head of household", "परिवार का मुखिया"). */
const HOUSEHOLD_WORDS = new Set<string>(['household', 'family', 'house', 'home', 'the', 'परिवार', 'घर']);
/** Harmless qualifiers allowed inside a relation-only search query. */
const RELATION_MODIFIERS = [
  'step', 'adopted', 'adoptive', 'foster', 'elder', 'younger', 'own',
  'सौतेला', 'सौतेली', 'सौतेले', 'दत्तक', 'गोद', 'लिया', 'ली', 'हुआ', 'हुई', 'बड़ा', 'बड़ी', 'छोटा', 'छोटी',
];

const ROLE_ALIAS_TOKENS: ReadonlyArray<{ role: KinshipRole; aliases: string[][] }> = ROLE_MATCH_PRIORITY.map(role => ({
  role,
  aliases: KINSHIP_ROLE_ALIASES[role]
    .map(alias => relationTokens(foldMatchText(alias)))
    .filter(tokens => tokens.length > 0),
}));

const RELATION_VOCABULARY = new Set<string>([
  ...ROLE_ALIAS_TOKENS.flatMap(entry => entry.aliases.flat()),
  ...POSSESSIVE_MARKERS,
  ...HOUSEHOLD_WORDS,
  ...RELATION_MODIFIERS.map(word => foldMatchText(word)),
]);

/** Kinship-step path from the Head for roles that can take part in a possessive chain. */
const ROLE_STEP_PATH: Partial<Record<KinshipRole, KinshipStep[]>> = {
  head: [],
  spouse: ['S'],
  son: ['C'],
  daughter: ['C'],
  father: ['P'],
  mother: ['P'],
  brother: ['B'],
  sister: ['B'],
  daughter_in_law: ['C', 'S'],
  son_in_law: ['C', 'S'],
  father_in_law: ['S', 'P'],
  mother_in_law: ['S', 'P'],
  grandson: ['C', 'C'],
  granddaughter: ['C', 'C'],
  grandchild: ['C', 'C'],
  grandfather: ['P', 'P'],
  grandmother: ['P', 'P'],
  brother_in_law: ['S', 'B'],
  sister_in_law: ['B', 'S'],
  uncle: ['P', 'B'],
  aunt: ['P', 'B'],
  nephew: ['B', 'C'],
  niece: ['B', 'C'],
  cousin: ['P', 'B', 'C'],
};

const FEMALE_SPOUSE_WORDS = new Set<string>(['wife', 'patni', 'biwi', 'पत्नी', 'बीवी']);
const MALE_SPOUSE_WORDS = new Set<string>(['husband', 'pati', 'पति', 'शौहर']);

function containsTokenSequence(tokens: string[], sequence: string[]): boolean {
  outer: for (let i = 0; i + sequence.length <= tokens.length; i += 1) {
    for (let j = 0; j < sequence.length; j += 1) {
      if (tokens[i + j] !== sequence[j]) continue outer;
    }
    return true;
  }
  return false;
}

function rolesInTokens(tokens: string[]): Set<KinshipRole> {
  const found = new Set<KinshipRole>();
  for (const { role, aliases } of ROLE_ALIAS_TOKENS) {
    if (aliases.some(alias => containsTokenSequence(tokens, alias))) found.add(role);
  }
  return found;
}

function pickRole(roles: Set<KinshipRole>): KinshipRole | null {
  if (roles.size === 0) return null;
  const candidates = new Set(roles);
  // "पोता/पोती" (both genders named) means grandchild
  if (candidates.has('grandson') && candidates.has('granddaughter')) candidates.add('grandchild');
  return ROLE_MATCH_PRIORITY.find(role => candidates.has(role)) ?? null;
}

/** Sex implied by a role word (`Unknown` for spouse/cousin/other/not related). */
export function genderForRole(role: KinshipRole): EffectiveGender {
  switch (role) {
    case 'son':
    case 'father':
    case 'brother':
    case 'son_in_law':
    case 'father_in_law':
    case 'grandson':
    case 'grandfather':
    case 'brother_in_law':
    case 'uncle':
    case 'nephew':
      return 'Male';
    case 'daughter':
    case 'mother':
    case 'sister':
    case 'daughter_in_law':
    case 'mother_in_law':
    case 'granddaughter':
    case 'grandmother':
    case 'sister_in_law':
    case 'aunt':
    case 'niece':
      return 'Female';
    default:
      return 'Unknown';
  }
}

function genderForRelationWords(tokens: string[], role: KinshipRole): EffectiveGender {
  if (role === 'spouse') {
    if (tokens.some(t => FEMALE_SPOUSE_WORDS.has(t))) return 'Female';
    if (tokens.some(t => MALE_SPOUSE_WORDS.has(t))) return 'Male';
    return 'Unknown';
  }
  return genderForRole(role);
}

/**
 * Resolves possessive chains through the kinship step algebra:
 * "brother's son" / "भाई का बेटा" / "son of brother" -> nephew, "son's wife" -> daughter_in_law.
 * Returns null when the chunk has no possessive marker; `other_relative` when a possessor or
 * possessed word is not a known relation (e.g. "son of Ramesh").
 */
function composePossessiveRole(tokens: string[]): KinshipRole | null {
  if (!tokens.some(token => POSSESSIVE_MARKERS.has(token))) return null;
  const groups: string[][] = [[]];
  let usesOf = false;
  let usesOtherMarker = false;
  for (const token of tokens) {
    if (POSSESSIVE_MARKERS.has(token)) {
      if (token === 'of') usesOf = true;
      else usesOtherMarker = true;
      groups.push([]);
    } else {
      groups[groups.length - 1].push(token);
    }
  }
  if (groups.some(group => group.length === 0)) return null;
  if (usesOf && usesOtherMarker) return 'other_relative';

  // Possessor first: "X's Y" / "X का Y"; "Y of X" is the reverse.
  const chain = (usesOf ? [...groups].reverse() : groups)
    .map(group => group.filter(token => !HOUSEHOLD_WORDS.has(token)))
    .filter(group => group.length > 0);
  if (chain.length === 0) return null;

  const steps: KinshipStep[] = [];
  let gender: EffectiveGender = 'Unknown';
  for (const group of chain) {
    const role = pickRole(rolesInTokens(group));
    const path = role ? ROLE_STEP_PATH[role] : undefined;
    if (!role || !path) return 'other_relative';
    steps.push(...path);
    gender = genderForRelationWords(group, role);
  }
  return roleFromReducedSteps(reduceKinshipSteps(steps), gender);
}

/**
 * Canonical relation-word parser. Returns `null` when the text contains no recognisable
 * relation (blank, a name, garbage) so callers can tell "unknown" from "Other relative".
 *
 * Accepts English, Hindi and Hinglish words in any of the stored formats
 * ("Son / पुत्र", "Son / बेटा", "बेटी", "Wife / Husband (Spouse) / पति या पत्नी",
 * "Granddaughter / पोती" or legacy "पोत्री", "adopted son", "भाई का बेटा").
 */
export function matchKinshipRole(relation: string | null | undefined): KinshipRole | null {
  const folded = foldMatchText(relation);
  if (!folded) return null;
  const found = new Set<KinshipRole>();
  // Alternatives are separated by "/", "|", ",", ";", brackets, "or", "या", "अथवा".
  for (const chunk of folded.split(/[\/|,;()[\]{}]+|\s(?:or|या|अथवा)\s/)) {
    const tokens = relationTokens(chunk);
    // A chunk such as "(of head)" / "(का)" only qualifies the possessor — ignore it.
    if (tokens.length === 0 || POSSESSIVE_MARKERS.has(tokens[0])) continue;
    const composed = composePossessiveRole(tokens);
    if (composed) {
      found.add(composed);
      continue;
    }
    rolesInTokens(tokens).forEach(role => found.add(role));
  }
  return pickRole(found);
}

/** Like `matchKinshipRole` but never null: unknown/blank relations become `other_relative`. */
export function parseKinshipRole(relation?: string, isHead = false): KinshipRole {
  if (isHead) return 'head';
  return matchKinshipRole(relation) ?? 'other_relative';
}

/**
 * Relation roles a search query refers to ("son", "बेटा", "पोती", "daughter in law").
 * Fires only when EVERY word of the query is a relation word, or for one partial word of at
 * least 3 letters that starts a relation word ("daugh", "भती"). Returns [] otherwise, so a
 * name query like "Verma son" or "Sonu" is never treated as a relation.
 */
export function kinshipRolesForQuery(query: string): KinshipRole[] {
  const tokens = relationTokens(foldMatchText(query));
  if (tokens.length === 0) return [];
  if (tokens.every(token => RELATION_VOCABULARY.has(token))) {
    const role = matchKinshipRole(query);
    return role ? [role] : [];
  }
  if (tokens.length === 1 && Array.from(tokens[0]).length >= 3) {
    const prefix = tokens[0];
    return ROLE_ALIAS_TOKENS
      .filter(({ aliases }) => aliases.some(alias => alias.length === 1 && alias[0].startsWith(prefix)))
      .map(({ role }) => role);
  }
  return [];
}

export function inferEffectiveGender(member: FamilyMember): EffectiveGender {
  const g = (member.fields.gender || '').trim().toLowerCase();
  if (g === 'male' || g === 'm' || g.includes('पुरुष')) return 'Male';
  if (g === 'female' || g === 'f' || g.includes('महिला')) return 'Female';

  // Fallback to gendered relation label so a Head swap never loses sex on blank gender
  return genderForRole(parseKinshipRole(member.fields.relationToHead, false));
}

// ---------------------------------------------------------------------------
// Census Register Order (single source of truth for member ordering)
// ---------------------------------------------------------------------------

export interface RegisterOrderGroup {
  rank: number;
  id: string;
  label: string;
  hindiLabel: string;
  roles: readonly KinshipRole[];
}

/**
 * Census household register order. Inside every group members are ordered by age
 * descending (DOB-aware; infant 0 before unknown age), then by name.
 */
export const REGISTER_ORDER_GROUPS: readonly RegisterOrderGroup[] = [
  { rank: 0, id: 'head', label: 'Head', hindiLabel: 'मुखिया', roles: ['head'] },
  { rank: 1, id: 'spouse', label: 'Spouse', hindiLabel: 'पति/पत्नी', roles: ['spouse'] },
  { rank: 2, id: 'children', label: 'Sons & daughters (incl. step/adopted)', hindiLabel: 'बेटा/बेटी', roles: ['son', 'daughter'] },
  { rank: 3, id: 'children-in-law', label: 'Children-in-law', hindiLabel: 'बहू/दामाद', roles: ['daughter_in_law', 'son_in_law'] },
  { rank: 4, id: 'grandchildren', label: 'Grandchildren', hindiLabel: 'पोता/पोती/नाती/नातिन', roles: ['grandson', 'granddaughter', 'grandchild'] },
  { rank: 5, id: 'parents', label: 'Parents', hindiLabel: 'पिता/माता', roles: ['father', 'mother'] },
  { rank: 6, id: 'parents-in-law', label: 'Parents-in-law', hindiLabel: 'ससुर/सास', roles: ['father_in_law', 'mother_in_law'] },
  { rank: 7, id: 'grandparents', label: 'Grandparents', hindiLabel: 'दादा/दादी/नाना/नानी', roles: ['grandfather', 'grandmother'] },
  { rank: 8, id: 'siblings', label: 'Siblings & siblings-in-law', hindiLabel: 'भाई/बहन/देवर/भाभी', roles: ['brother', 'sister', 'brother_in_law', 'sister_in_law'] },
  { rank: 9, id: 'other-relatives', label: 'Other relatives', hindiLabel: 'अन्य रिश्तेदार', roles: ['uncle', 'aunt', 'nephew', 'niece', 'cousin', 'other_relative'] },
  { rank: 10, id: 'not-related', label: 'Not related', hindiLabel: 'संबंधित नहीं', roles: ['not_related'] },
];

const REGISTER_RANK_BY_ROLE: ReadonlyMap<KinshipRole, number> = (() => {
  const map = new Map<KinshipRole, number>();
  for (const group of REGISTER_ORDER_GROUPS) {
    for (const role of group.roles) map.set(role, group.rank);
  }
  return map;
})();

/** Register group rank for a role (0 = Head … 10 = Not related). */
export function registerOrderRank(role: KinshipRole): number {
  return REGISTER_RANK_BY_ROLE.get(role) ?? 9;
}

/**
 * Resolves the Head of Household id: explicit `headMemberId` (if present in `members`),
 * else the first member flagged `isHead`, else the first member whose relation reads "Head".
 */
export function resolveHeadMemberId(members: FamilyMember[], headMemberId?: string): string | undefined {
  if (headMemberId && members.some(m => m.id === headMemberId)) return headMemberId;
  const flagged = members.find(m => m.isHead);
  if (flagged) return flagged.id;
  return members.find(m => matchKinshipRole(m.fields.relationToHead) === 'head')?.id;
}

/** A member's role relative to the Head (the Head itself is always `head`). */
export function memberKinshipRole(member: FamilyMember, headMemberId?: string): KinshipRole {
  const isHead = headMemberId !== undefined ? member.id === headMemberId : member.isHead;
  return parseKinshipRole(member.fields.relationToHead, isHead);
}

/** Age descending; known ages (including infant 0) before unknown (`null`). */
function compareAgeDescUnknownLast(a: number | null, b: number | null): number {
  if (a !== null && b !== null) return b - a;
  if (a !== null) return -1;
  if (b !== null) return 1;
  return 0;
}

export interface RegisterOrderOptions {
  /** Household's `headMemberId`; falls back to the `isHead` flag, then a "Head" relation. */
  headMemberId?: string;
  referenceDate?: Date;
}

/**
 * Orders members for the census register (see `REGISTER_ORDER_GROUPS`):
 * group rank -> resolved Head first -> age descending (infant 0 before unknown) -> name
 * -> original position. Pure; returns a new array.
 */
export function orderMembersForRegister(
  members: FamilyMember[],
  options: RegisterOrderOptions = {},
): FamilyMember[] {
  const referenceDate = options.referenceDate ?? new Date();
  const headId = resolveHeadMemberId(members, options.headMemberId);
  return members
    .map((member, index) => {
      const isHead = member.id === headId;
      return {
        member,
        index,
        isHead,
        rank: registerOrderRank(parseKinshipRole(member.fields.relationToHead, isHead)),
        age: memberAgeNumber(member, referenceDate),
        name: memberName(member),
      };
    })
    .sort((a, b) =>
      a.rank - b.rank ||
      Number(b.isHead) - Number(a.isHead) ||
      compareAgeDescUnknownLast(a.age, b.age) ||
      a.name.localeCompare(b.name) ||
      a.index - b.index,
    )
    .map(entry => entry.member);
}

// ---------------------------------------------------------------------------
// Name Matching
// ---------------------------------------------------------------------------

/**
 * Extracts normalized name aliases from a bilingual name string such as
 * `"रामुआ / Ramua"` -> `["रामुआ", "ramua", "रामुआ ramua"]`.
 */
function extractNameTokens(raw?: string): string[] {
  if (!raw) return [];
  const cleaned = raw
    .replace(/\(sample\)/gi, '')
    .replace(/\b(?:late|shri|smt|mr|mrs|ms|dr|ku)\.?\s*/gi, '')
    .replace(/स्व\.\s*/g, '')
    .trim();
  if (!cleaned || cleaned === '—' || cleaned === 'Unnamed member') return [];
  const parts = cleaned
    .split(/[/,|()]+/)
    .map(part => part.trim().toLowerCase().replace(/\s+/g, ' '))
    .filter(part => part.length >= 2);
  const full = cleaned.toLowerCase().replace(/\s+/g, ' ');
  return Array.from(new Set([...parts, full]));
}

function namesMatch(candidateField: string | undefined, targetMember: FamilyMember): boolean {
  const fieldTokens = extractNameTokens(candidateField);
  if (fieldTokens.length === 0) return false;
  const targetTokens = extractNameTokens(targetMember.fields.name);
  if (targetTokens.length === 0) return false;
  return fieldTokens.some(ft =>
    targetTokens.some(tt => ft === tt || (ft.length >= 3 && tt.length >= 3 && (ft.includes(tt) || tt.includes(ft)))),
  );
}

// ---------------------------------------------------------------------------
// Kinship Graph & Shortest-Path BFS Reduction
// ---------------------------------------------------------------------------

export type KinshipStep = 'P' | 'C' | 'S' | 'B' | 'OTH' | 'NR';

export interface KinshipEdge {
  to: string;
  steps: KinshipStep[];
  cost: number;
  source: 'direct' | 'name-hint' | 'inferred';
}

export type KinshipGraph = Map<string, KinshipEdge[]>;

function addBidirectionalEdge(
  graph: KinshipGraph,
  fromId: string,
  toId: string,
  forward: KinshipStep[],
  backward: KinshipStep[],
  cost: number,
  source: KinshipEdge['source'],
) {
  if (fromId === toId) return;
  const pushUnique = (a: string, b: string, steps: KinshipStep[]) => {
    const list = graph.get(a);
    if (!list) return;
    const key = steps.join(',');
    const existing = list.find(edge => edge.to === b && edge.steps.join(',') === key);
    if (!existing) {
      list.push({ to: b, steps, cost, source });
    } else if (cost < existing.cost) {
      existing.cost = cost;
      existing.source = source;
    }
  };
  pushUnique(fromId, toId, forward);
  pushUnique(toId, fromId, backward);
}

/**
 * Builds an undirected-compatible directed kinship graph over all members of
 * a household using:
 * 1. Explicit name-hint links (`fatherDetails`, `motherDetails`, `spouseName`)
 * 2. Current `relationToHead` relative to the household Head
 * 3. Safe family-structure inferences (co-parent links, sibling cliques,
 *    spouse-of-parents, unambiguous married-child links for in-laws/grandchildren).
 */
export function buildKinshipGraph(members: FamilyMember[], headMemberId?: string): KinshipGraph {
  const graph: KinshipGraph = new Map();
  for (const m of members) graph.set(m.id, []);
  if (members.length <= 1) return graph;

  const head = members.find(m => m.id === headMemberId) || members.find(m => m.isHead) || members[0];
  const roleById = new Map<string, KinshipRole>();
  for (const m of members) {
    roleById.set(m.id, parseKinshipRole(m.fields.relationToHead, m.id === head.id));
  }

  // Pass 1: Direct name-hint edges (strongest signal for joint families)
  const linkedParentOf = new Map<string, Set<string>>();
  const linkedSpouseOf = new Map<string, Set<string>>();
  const recordParent = (parentId: string, childId: string) => {
    if (!linkedParentOf.has(childId)) linkedParentOf.set(childId, new Set());
    linkedParentOf.get(childId)!.add(parentId);
  };
  const recordSpouse = (a: string, b: string) => {
    if (!linkedSpouseOf.has(a)) linkedSpouseOf.set(a, new Set());
    if (!linkedSpouseOf.has(b)) linkedSpouseOf.set(b, new Set());
    linkedSpouseOf.get(a)!.add(b);
    linkedSpouseOf.get(b)!.add(a);
  };

  for (const m of members) {
    for (const other of members) {
      if (m.id === other.id) continue;
      if (namesMatch(m.fields.fatherDetails, other) || namesMatch(m.fields.motherDetails, other)) {
        addBidirectionalEdge(graph, other.id, m.id, ['C'], ['P'], 1, 'name-hint');
        recordParent(other.id, m.id);
      }
      if (namesMatch(m.fields.spouseName, other)) {
        addBidirectionalEdge(graph, m.id, other.id, ['S'], ['S'], 1, 'name-hint');
        recordSpouse(m.id, other.id);
      }
    }
  }

  // Collect key groups relative to current head
  const headSpouses = members.filter(m => m.id !== head.id && roleById.get(m.id) === 'spouse');
  const headChildren = members.filter(m => {
    const r = roleById.get(m.id);
    return m.id !== head.id && (r === 'son' || r === 'daughter');
  });
  const headParents = members.filter(m => {
    const r = roleById.get(m.id);
    return m.id !== head.id && (r === 'father' || r === 'mother');
  });
  const headSiblings = members.filter(m => {
    const r = roleById.get(m.id);
    return m.id !== head.id && (r === 'brother' || r === 'sister');
  });
  const headParentsInLaw = members.filter(m => {
    const r = roleById.get(m.id);
    return m.id !== head.id && (r === 'father_in_law' || r === 'mother_in_law');
  });

  // Pass 2: Structured relationToHead edges relative to `head`
  for (const m of members) {
    if (m.id === head.id) continue;
    const role = roleById.get(m.id) || 'other_relative';

    switch (role) {
      case 'spouse':
        addBidirectionalEdge(graph, head.id, m.id, ['S'], ['S'], 1, 'direct');
        recordSpouse(head.id, m.id);
        break;

      case 'son':
      case 'daughter':
        addBidirectionalEdge(graph, head.id, m.id, ['C'], ['P'], 1, 'direct');
        recordParent(head.id, m.id);
        // Link to head's spouse if not contradicted by explicit parent hints
        for (const sp of headSpouses) {
          addBidirectionalEdge(graph, sp.id, m.id, ['C'], ['P'], 1.05, 'inferred');
          recordParent(sp.id, m.id);
        }
        break;

      case 'father':
      case 'mother':
        addBidirectionalEdge(graph, head.id, m.id, ['P'], ['C'], 1, 'direct');
        recordParent(m.id, head.id);
        break;

      case 'brother':
      case 'sister':
        addBidirectionalEdge(graph, head.id, m.id, ['B'], ['B'], 1, 'direct');
        for (const p of headParents) {
          addBidirectionalEdge(graph, p.id, m.id, ['C'], ['P'], 1.05, 'inferred');
          recordParent(p.id, m.id);
        }
        break;

      case 'daughter_in_law':
      case 'son_in_law': {
        // Prefer existing name-hint spouse link to one of head's children
        const existingSpouses = linkedSpouseOf.get(m.id);
        const linkedToChild = existingSpouses
          ? headChildren.some(c => existingSpouses.has(c.id))
          : false;
        if (!linkedToChild) {
          const targetChildRole = role === 'daughter_in_law' ? 'son' : 'daughter';
          const candidateChildren = headChildren.filter(c => roleById.get(c.id) === targetChildRole);
          const marriedCandidates = candidateChildren.filter(
            c => (c.fields.maritalStatus || '').toLowerCase().includes('married'),
          );
          const chosen = marriedCandidates.length === 1
            ? marriedCandidates[0]
            : candidateChildren.length === 1
              ? candidateChildren[0]
              : null;
          if (chosen) {
            addBidirectionalEdge(graph, chosen.id, m.id, ['S'], ['S'], 1.1, 'inferred');
            recordSpouse(chosen.id, m.id);
          } else {
            // Compound fallback edge directly to head (and head's spouse)
            addBidirectionalEdge(graph, head.id, m.id, ['C', 'S'], ['S', 'P'], 2.2, 'direct');
            for (const sp of headSpouses) {
              addBidirectionalEdge(graph, sp.id, m.id, ['C', 'S'], ['S', 'P'], 2.3, 'inferred');
            }
          }
        }
        break;
      }

      case 'father_in_law':
      case 'mother_in_law':
        if (headSpouses.length === 1) {
          addBidirectionalEdge(graph, headSpouses[0].id, m.id, ['P'], ['C'], 1.05, 'inferred');
          recordParent(m.id, headSpouses[0].id);
        } else {
          addBidirectionalEdge(graph, head.id, m.id, ['S', 'P'], ['C', 'S'], 2.2, 'direct');
        }
        break;

      case 'grandson':
      case 'granddaughter':
      case 'grandchild': {
        const existingParents = linkedParentOf.get(m.id);
        const hasChildParent = existingParents
          ? headChildren.some(c => existingParents.has(c.id))
          : false;
        if (!hasChildParent) {
          const marriedChildren = headChildren.filter(
            c => (c.fields.maritalStatus || '').toLowerCase().includes('married') || (linkedSpouseOf.get(c.id)?.size ?? 0) > 0,
          );
          const parentChild = marriedChildren.length === 1
            ? marriedChildren[0]
            : headChildren.length === 1
              ? headChildren[0]
              : null;
          if (parentChild) {
            addBidirectionalEdge(graph, parentChild.id, m.id, ['C'], ['P'], 1.1, 'inferred');
            recordParent(parentChild.id, m.id);
            const childSpouses = linkedSpouseOf.get(parentChild.id);
            if (childSpouses) {
              for (const spId of childSpouses) {
                addBidirectionalEdge(graph, spId, m.id, ['C'], ['P'], 1.15, 'inferred');
                recordParent(spId, m.id);
              }
            }
          } else {
            addBidirectionalEdge(graph, head.id, m.id, ['C', 'C'], ['P', 'P'], 2.2, 'direct');
            for (const sp of headSpouses) {
              addBidirectionalEdge(graph, sp.id, m.id, ['C', 'C'], ['P', 'P'], 2.3, 'inferred');
            }
          }
        }
        break;
      }

      case 'grandfather':
      case 'grandmother':
        if (headParents.length === 1) {
          addBidirectionalEdge(graph, headParents[0].id, m.id, ['P'], ['C'], 1.1, 'inferred');
          recordParent(m.id, headParents[0].id);
        } else {
          const father = headParents.find(p => roleById.get(p.id) === 'father');
          if (father) {
            addBidirectionalEdge(graph, father.id, m.id, ['P'], ['C'], 1.15, 'inferred');
            recordParent(m.id, father.id);
          } else {
            addBidirectionalEdge(graph, head.id, m.id, ['P', 'P'], ['C', 'C'], 2.2, 'direct');
          }
        }
        break;

      case 'brother_in_law':
      case 'sister_in_law': {
        const existingSpouses = linkedSpouseOf.get(m.id);
        const linkedToSibling = existingSpouses
          ? headSiblings.some(s => existingSpouses.has(s.id))
          : false;
        if (!linkedToSibling) {
          if (headSpouses.length === 1 && headSiblings.length === 0) {
            addBidirectionalEdge(graph, headSpouses[0].id, m.id, ['B'], ['B'], 1.15, 'inferred');
          } else {
            addBidirectionalEdge(graph, head.id, m.id, ['B', 'S'], ['S', 'B'], 2.2, 'direct');
          }
        }
        break;
      }

      case 'uncle':
      case 'aunt':
        addBidirectionalEdge(graph, head.id, m.id, ['P', 'B'], ['B', 'C'], 2.2, 'direct');
        break;

      case 'nephew':
      case 'niece': {
        const existingParents = linkedParentOf.get(m.id);
        const hasSiblingParent = existingParents
          ? headSiblings.some(s => existingParents.has(s.id))
          : false;
        if (!hasSiblingParent) {
          if (headSiblings.length === 1) {
            addBidirectionalEdge(graph, headSiblings[0].id, m.id, ['C'], ['P'], 1.15, 'inferred');
            recordParent(headSiblings[0].id, m.id);
          } else {
            addBidirectionalEdge(graph, head.id, m.id, ['B', 'C'], ['P', 'B'], 2.2, 'direct');
          }
        }
        break;
      }

      case 'cousin':
        addBidirectionalEdge(graph, head.id, m.id, ['P', 'B', 'C'], ['P', 'B', 'C'], 3.2, 'direct');
        break;

      case 'not_related':
        addBidirectionalEdge(graph, head.id, m.id, ['NR'], ['NR'], 5, 'direct');
        break;

      case 'other_relative':
      default:
        addBidirectionalEdge(graph, head.id, m.id, ['OTH'], ['OTH'], 5, 'direct');
        break;
    }
  }

  // Pass 3: Couple & sibling closure
  // 3a. Father + Mother of head are spouses of each other
  const headFather = headParents.find(p => roleById.get(p.id) === 'father');
  const headMother = headParents.find(p => roleById.get(p.id) === 'mother');
  if (headFather && headMother) {
    addBidirectionalEdge(graph, headFather.id, headMother.id, ['S'], ['S'], 1.05, 'inferred');
  }
  // 3b. Father-in-law + Mother-in-law are spouses of each other
  const fil = headParentsInLaw.find(p => roleById.get(p.id) === 'father_in_law');
  const mil = headParentsInLaw.find(p => roleById.get(p.id) === 'mother_in_law');
  if (fil && mil) {
    addBidirectionalEdge(graph, fil.id, mil.id, ['S'], ['S'], 1.05, 'inferred');
  }
  // 3c. Grandfather + Grandmother are spouses of each other
  const gf = members.find(m => roleById.get(m.id) === 'grandfather');
  const gm = members.find(m => roleById.get(m.id) === 'grandmother');
  if (gf && gm) {
    addBidirectionalEdge(graph, gf.id, gm.id, ['S'], ['S'], 1.05, 'inferred');
  }
  // 3d. Head's children are siblings of each other
  for (let i = 0; i < headChildren.length; i += 1) {
    for (let j = i + 1; j < headChildren.length; j += 1) {
      addBidirectionalEdge(graph, headChildren[i].id, headChildren[j].id, ['B'], ['B'], 1.05, 'inferred');
    }
  }
  // 3e. Head's siblings are siblings of each other
  for (let i = 0; i < headSiblings.length; i += 1) {
    for (let j = i + 1; j < headSiblings.length; j += 1) {
      addBidirectionalEdge(graph, headSiblings[i].id, headSiblings[j].id, ['B'], ['B'], 1.05, 'inferred');
    }
  }
  // 3f. Any two members sharing a recorded parent are siblings
  const childrenByParent = new Map<string, string[]>();
  for (const [childId, parentIds] of linkedParentOf.entries()) {
    for (const parentId of parentIds) {
      const arr = childrenByParent.get(parentId) || [];
      arr.push(childId);
      childrenByParent.set(parentId, arr);
    }
  }
  for (const siblingIds of childrenByParent.values()) {
    for (let i = 0; i < siblingIds.length; i += 1) {
      for (let j = i + 1; j < siblingIds.length; j += 1) {
        addBidirectionalEdge(graph, siblingIds[i], siblingIds[j], ['B'], ['B'], 1.05, 'inferred');
      }
    }
  }

  return graph;
}

/**
 * Algebraically reduces a raw kinship step sequence to its canonical shortest
 * relationship between two distinct people.
 */
export function reduceKinshipSteps(rawSteps: KinshipStep[]): KinshipStep[] {
  if (rawSteps.includes('NR')) return ['NR'];
  if (rawSteps.includes('OTH')) return ['OTH'];

  let steps = [...rawSteps];
  let changed = true;
  let guard = 0;

  while (changed && guard < 20) {
    changed = false;
    guard += 1;
    const next: KinshipStep[] = [];
    for (let i = 0; i < steps.length; i += 1) {
      const a = steps[i];
      const b = steps[i + 1];
      if (!b) {
        next.push(a);
        continue;
      }
      if (a === 'S' && b === 'S') {
        // Spouse's spouse = self (cancel)
        i += 1;
        changed = true;
      } else if (a === 'P' && b === 'C') {
        // Parent's child = sibling
        next.push('B');
        i += 1;
        changed = true;
      } else if (a === 'C' && b === 'P') {
        // Child's other parent = spouse
        next.push('S');
        i += 1;
        changed = true;
      } else if (a === 'B' && b === 'P') {
        // Sibling's parent = parent
        next.push('P');
        i += 1;
        changed = true;
      } else if (a === 'C' && b === 'B') {
        // Child's sibling = child
        next.push('C');
        i += 1;
        changed = true;
      } else if (a === 'B' && b === 'B') {
        // Sibling's sibling = sibling
        next.push('B');
        i += 1;
        changed = true;
      } else if (a === 'S' && b === 'C') {
        // Spouse's child = child (in shared household)
        next.push('C');
        i += 1;
        changed = true;
      } else if (a === 'P' && b === 'S') {
        // Parent's spouse = parent
        next.push('P');
        i += 1;
        changed = true;
      } else {
        next.push(a);
      }
    }
    steps = next;
  }

  return steps;
}

export function roleFromReducedSteps(steps: KinshipStep[], gender: EffectiveGender): KinshipRole {
  const key = steps.join(',');
  switch (key) {
    case '':
      return 'head';
    case 'S':
      return 'spouse';
    case 'C':
      return gender === 'Female' ? 'daughter' : gender === 'Male' ? 'son' : 'son';
    case 'P':
      return gender === 'Female' ? 'mother' : gender === 'Male' ? 'father' : 'father';
    case 'B':
      return gender === 'Female' ? 'sister' : gender === 'Male' ? 'brother' : 'brother';
    case 'C,S':
      return gender === 'Male' ? 'son_in_law' : 'daughter_in_law';
    case 'S,P':
      return gender === 'Female' ? 'mother_in_law' : 'father_in_law';
    case 'C,C':
      if (gender === 'Male') return 'grandson';
      if (gender === 'Female') return 'granddaughter';
      return 'grandchild';
    case 'P,P':
      return gender === 'Female' ? 'grandmother' : 'grandfather';
    case 'B,S':
    case 'S,B':
    case 'S,B,S':
      return gender === 'Female' ? 'sister_in_law' : 'brother_in_law';
    case 'P,B':
    case 'P,B,S':
      return gender === 'Female' ? 'aunt' : 'uncle';
    case 'B,C':
    case 'S,B,C':
      return gender === 'Female' ? 'niece' : 'nephew';
    case 'P,B,C':
      return 'cousin';
    case 'NR':
      return 'not_related';
    default:
      return 'other_relative';
  }
}

export interface RecalculatedRelation {
  memberId: string;
  memberName: string;
  previousRelation: string;
  nextRole: KinshipRole;
  nextRelation: string;
  changed: boolean;
}

/**
 * Runs shortest-path BFS/Dijkstra over the kinship graph starting from
 * `newHeadId` to compute every member's new relationship to the Head.
 */
export function recalculateRelationsForHead(
  members: FamilyMember[],
  currentHeadId: string | undefined,
  newHeadId: string,
): RecalculatedRelation[] {
  const graph = buildKinshipGraph(members, currentHeadId);
  const memberById = new Map(members.map(m => [m.id, m]));

  // Shortest-path search (cost-ordered) from newHeadId
  const bestCost = new Map<string, number>([[newHeadId, 0]]);
  const bestSteps = new Map<string, KinshipStep[]>([[newHeadId, []]]);
  const queue: Array<{ id: string; cost: number; steps: KinshipStep[] }> = [
    { id: newHeadId, cost: 0, steps: [] },
  ];

  while (queue.length > 0) {
    queue.sort((a, b) => a.cost - b.cost);
    const current = queue.shift()!;
    if (current.cost > (bestCost.get(current.id) ?? Infinity)) continue;

    const edges = graph.get(current.id) || [];
    for (const edge of edges) {
      if (edge.to === newHeadId) continue;
      const candidateSteps = reduceKinshipSteps([...current.steps, ...edge.steps]);
      const candidateCost = current.cost + edge.cost;
      const prevBest = bestCost.get(edge.to);
      if (prevBest === undefined || candidateCost < prevBest) {
        bestCost.set(edge.to, candidateCost);
        bestSteps.set(edge.to, candidateSteps);
        queue.push({ id: edge.to, cost: candidateCost, steps: candidateSteps });
      }
    }
  }

  return members.map(member => {
    const previousRelation = member.fields.relationToHead || '';
    if (member.id === newHeadId) {
      const nextRelation = KINSHIP_LABELS.head;
      return {
        memberId: member.id,
        memberName: memberName(member),
        previousRelation,
        nextRole: 'head',
        nextRelation,
        changed: previousRelation !== nextRelation || !member.isHead,
      };
    }

    const steps = bestSteps.get(member.id);
    const gender = inferEffectiveGender(member);
    const nextRole: KinshipRole = steps
      ? roleFromReducedSteps(steps, gender)
      : parseKinshipRole(previousRelation, false) === 'not_related'
        ? 'not_related'
        : 'other_relative';
    const nextRelation = KINSHIP_LABELS[nextRole];

    return {
      memberId: member.id,
      memberName: memberName(member),
      previousRelation,
      nextRole,
      nextRelation,
      changed: previousRelation !== nextRelation || member.isHead,
    };
  });
}

/** Preview changes without mutating `family`. */
export function previewHeadSwap(family: FamilyRecord, newHeadId: string): RecalculatedRelation[] {
  const currentHead = familyHead(family);
  return recalculateRelationsForHead(family.members, currentHead?.id, newHeadId);
}

/**
 * Promotes `newHeadId` to Head of Household and returns a new immutable
 * `FamilyRecord` with recalculated relationships, updated household name,
 * and an accountability audit entry.
 */
export function swapHouseholdHead(family: FamilyRecord, newHeadId: string): FamilyRecord {
  const target = family.members.find(m => m.id === newHeadId);
  if (!target) return family;

  const previousHead = familyHead(family);
  if (previousHead?.id === newHeadId && target.isHead && target.fields.relationToHead === KINSHIP_LABELS.head) {
    return family;
  }

  const updates = recalculateRelationsForHead(family.members, previousHead?.id, newHeadId);
  const updateMap = new Map(updates.map(u => [u.memberId, u]));
  const timestamp = nowIso();

  const nextMembers: FamilyMember[] = family.members.map(member => {
    const update = updateMap.get(member.id);
    const isNewHead = member.id === newHeadId;
    return {
      ...member,
      isHead: isNewHead,
      fields: {
        ...member.fields,
        relationToHead: update ? update.nextRelation : member.fields.relationToHead,
      },
      updatedAt: timestamp,
    };
  });

  const newHeadName = memberName(target);
  const baseName = newHeadName !== 'Unnamed member'
    ? `${newHeadName} family`
    : family.name.replace(/\s*·\s*sample$/i, '');
  const nextFamilyName = family.isSample ? `${baseName} · sample` : baseName;
  const changedCount = updates.filter(u => u.changed).length;

  return {
    ...family,
    name: nextFamilyName,
    headMemberId: newHeadId,
    members: nextMembers,
    updatedAt: timestamp,
    audit: [
      ...family.audit,
      {
        id: makeId('audit'),
        action: 'updated',
        at: timestamp,
        note: `Changed head of household from ${previousHead ? memberName(previousHead) : 'previous head'} to ${newHeadName} (${changedCount} relationship${changedCount === 1 ? '' : 's'} recalculated)`,
      },
    ],
  };
}

/**
 * Selects a deterministic fallback Head when the current Head is removed:
 * 1. Spouse (eldest if multiple)
 * 2. Eldest remaining member by exact numeric age (infant 0 > unknown null)
 */
export function selectFallbackHead(
  members: FamilyMember[],
  removingMemberId?: string,
  referenceDate: Date = new Date(),
): FamilyMember | undefined {
  const remaining = removingMemberId ? members.filter(m => m.id !== removingMemberId) : members;
  if (remaining.length === 0) return undefined;

  const spouses = remaining
    .filter(m => parseKinshipRole(m.fields.relationToHead, false) === 'spouse')
    .sort((a, b) => compareMembersByAgeDesc(a, b, referenceDate));
  if (spouses.length > 0) return spouses[0];

  return [...remaining].sort((a, b) => compareMembersByAgeDesc(a, b, referenceDate))[0];
}

// ---------------------------------------------------------------------------
// Age-Wise Generation Family Tree Builder
// ---------------------------------------------------------------------------

export type GenerationTierId = 'grandparents' | 'parents' | 'head-gen' | 'children' | 'grandchildren' | 'other';

export interface FamilyTreeNode {
  member: FamilyMember;
  role: KinshipRole;
  ageNumber: number | null;
  ageLabel: string;
  isInfant: boolean;
  generation: number; // +2, +1, 0, -1, -2 (0 for other)
  tierId: GenerationTierId;
  ageRank: number; // 1-based rank in household by age descending
}

export interface FamilyTreeTier {
  id: GenerationTierId;
  label: string;
  hindiLabel: string;
  generation: number;
  nodes: FamilyTreeNode[];
}

export interface AgeWiseFamilyTree {
  head?: FamilyTreeNode;
  spouse?: FamilyTreeNode;
  tiers: FamilyTreeTier[];
  ageWiseNodes: FamilyTreeNode[];
  totalMembers: number;
  infantCount: number;
}

const TIER_META: Record<GenerationTierId, { label: string; hindiLabel: string; generation: number; order: number }> = {
  grandparents: { label: 'Grandparents', hindiLabel: 'दादा-दादी / नाना-नानी', generation: 2, order: 0 },
  parents: { label: 'Parents & Elders', hindiLabel: 'माता-पिता एवं बुजुर्ग', generation: 1, order: 1 },
  'head-gen': { label: 'Head, Spouse & Peers', hindiLabel: 'मुखिया, जीवनसाथी एवं भाई-बहन', generation: 0, order: 2 },
  children: { label: 'Children & In-laws', hindiLabel: 'संतान एवं बहू/दामाद', generation: -1, order: 3 },
  grandchildren: { label: 'Grandchildren', hindiLabel: 'पोता-पोती / नाती-नातिन', generation: -2, order: 4 },
  other: { label: 'Other Household Members', hindiLabel: 'अन्य सदस्य', generation: 0, order: 5 },
};

export function tierForRole(role: KinshipRole): GenerationTierId {
  switch (role) {
    case 'grandfather':
    case 'grandmother':
      return 'grandparents';
    case 'father':
    case 'mother':
    case 'father_in_law':
    case 'mother_in_law':
    case 'uncle':
    case 'aunt':
      return 'parents';
    case 'head':
    case 'spouse':
    case 'brother':
    case 'sister':
    case 'brother_in_law':
    case 'sister_in_law':
    case 'cousin':
      return 'head-gen';
    case 'son':
    case 'daughter':
    case 'daughter_in_law':
    case 'son_in_law':
    case 'nephew':
    case 'niece':
      return 'children';
    case 'grandson':
    case 'granddaughter':
    case 'grandchild':
      return 'grandchildren';
    case 'other_relative':
    case 'not_related':
    default:
      return 'other';
  }
}

/**
 * Builds the generation-tiered, age-wise family tree structure for a household.
 */
export function buildAgeWiseFamilyTree(
  members: FamilyMember[],
  headMemberId?: string,
  referenceDate: Date = new Date(),
): AgeWiseFamilyTree {
  // Same Head resolution + role parser as the census register order (orderMembersForRegister);
  // the tree additionally falls back to the first member so it always has a root.
  const headId = resolveHeadMemberId(members, headMemberId) ?? members[0]?.id;
  const ageSortedMembers = [...members].sort((a, b) => compareMembersByAgeDesc(a, b, referenceDate));
  const rankById = new Map<string, number>();
  ageSortedMembers.forEach((m, index) => rankById.set(m.id, index + 1));

  const nodes: FamilyTreeNode[] = members.map(member => {
    const role = parseKinshipRole(member.fields.relationToHead, member.id === headId);
    const tierId = tierForRole(role);
    const ageNumber = memberAgeNumber(member, referenceDate);
    return {
      member,
      role,
      ageNumber,
      ageLabel: formatMemberAge(member, { referenceDate }),
      isInfant: ageNumber === 0,
      generation: TIER_META[tierId].generation,
      tierId,
      ageRank: rankById.get(member.id) || 1,
    };
  });

  const grouped = new Map<GenerationTierId, FamilyTreeNode[]>();
  for (const node of nodes) {
    const arr = grouped.get(node.tierId) || [];
    arr.push(node);
    grouped.set(node.tierId, arr);
  }

  const tiers: FamilyTreeTier[] = (Object.keys(TIER_META) as GenerationTierId[])
    .sort((a, b) => TIER_META[a].order - TIER_META[b].order)
    .filter(tierId => (grouped.get(tierId)?.length ?? 0) > 0)
    .map(tierId => {
      const tierNodes = [...(grouped.get(tierId) || [])].sort((a, b) => {
        // In the head generation, keep Head first and Spouse second, then peers age-wise
        if (tierId === 'head-gen') {
          const priority = (r: KinshipRole) => (r === 'head' ? 0 : r === 'spouse' ? 1 : 2);
          const diff = priority(a.role) - priority(b.role);
          if (diff !== 0) return diff;
        }
        return compareMembersByAgeDesc(a.member, b.member, referenceDate);
      });
      return {
        id: tierId,
        label: TIER_META[tierId].label,
        hindiLabel: TIER_META[tierId].hindiLabel,
        generation: TIER_META[tierId].generation,
        nodes: tierNodes,
      };
    });

  const ageWiseNodes = ageSortedMembers
    .map(m => nodes.find(n => n.member.id === m.id)!)
    .filter(Boolean);

  const headNode = nodes.find(n => n.member.id === headId);
  const spouseNode = nodes.find(n => n.role === 'spouse');

  return {
    head: headNode,
    spouse: spouseNode,
    tiers,
    ageWiseNodes,
    totalMembers: members.length,
    infantCount: nodes.filter(n => n.isInfant).length,
  };
}

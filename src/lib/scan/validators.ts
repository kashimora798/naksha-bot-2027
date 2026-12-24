/**
 * Number and date checks. They run on the full value, BEFORE masking, because a
 * masked "XXXX XXXX 1234" can no longer be checked.
 */

const DEVANAGARI_DIGITS = '०१२३४५६७८९';

/** Turns Hindi digits into 0–9. Everything else is left alone. */
export function foldDigits(text: string): string {
  return text.replace(/[०-९]/g, d => String(DEVANAGARI_DIGITS.indexOf(d)));
}

const TO_DIGIT: Record<string, string> = {
  O: '0', o: '0', Q: '0', D: '0', I: '1', l: '1', '|': '1', i: '1', '!': '1',
  Z: '2', z: '2', S: '5', s: '5', B: '8', G: '6', T: '7',
};
const TO_LETTER: Record<string, string> = { '0': 'O', '1': 'I', '5': 'S', '8': 'B', '2': 'Z', '6': 'G', '4': 'A' };

/** Reads a string that must be all digits, fixing the usual look-alike letters. */
export function asDigits(text: string): string | null {
  const out = [...foldDigits(text)].map(c => (/\d/.test(c) ? c : TO_DIGIT[c] ?? '?')).join('');
  return /^\d+$/.test(out) ? out : null;
}

/** Reads a string that must be all capital letters, fixing look-alike digits. */
export function asLetters(text: string): string | null {
  const out = [...text.toUpperCase()].map(c => (/[A-Z]/.test(c) ? c : TO_LETTER[c] ?? '?')).join('');
  return /^[A-Z]+$/.test(out) ? out : null;
}

const VERHOEFF_D = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 2, 3, 4, 0, 6, 7, 8, 9, 5], [2, 3, 4, 0, 1, 7, 8, 9, 5, 6],
  [3, 4, 0, 1, 2, 8, 9, 5, 6, 7], [4, 0, 1, 2, 3, 9, 5, 6, 7, 8], [5, 9, 8, 7, 6, 0, 4, 3, 2, 1],
  [6, 5, 9, 8, 7, 1, 0, 4, 3, 2], [7, 6, 5, 9, 8, 2, 1, 0, 4, 3], [8, 7, 6, 5, 9, 3, 2, 1, 0, 4],
  [9, 8, 7, 6, 5, 4, 3, 2, 1, 0],
];
const VERHOEFF_P = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 5, 7, 6, 2, 8, 3, 0, 9, 4], [5, 8, 0, 3, 7, 9, 6, 1, 4, 2],
  [8, 9, 1, 6, 0, 4, 3, 5, 2, 7], [9, 4, 5, 3, 1, 2, 6, 8, 7, 0], [4, 2, 8, 6, 5, 7, 3, 9, 0, 1],
  [2, 7, 9, 3, 8, 0, 6, 4, 1, 5], [7, 0, 4, 6, 9, 1, 3, 2, 5, 8],
];

function verhoeffRemainder(digits: string): number {
  let c = 0;
  for (let i = 0; i < digits.length; i += 1) {
    c = VERHOEFF_D[c][VERHOEFF_P[i % 8][Number(digits[digits.length - 1 - i])]];
  }
  return c;
}

/** Aadhaar numbers carry a Verhoeff check digit, so a single misread digit is always caught. */
export function isValidAadhaar(digits: string): boolean {
  return /^[2-9]\d{11}$/.test(digits) && verhoeffRemainder(digits) === 0;
}

/** Adds the check digit to 11 digits. Used to build fictional test numbers. */
export function withAadhaarCheckDigit(first11: string): string {
  for (let d = 0; d < 10; d += 1) {
    if (verhoeffRemainder(first11 + d) === 0) return first11 + d;
  }
  return first11;
}

export function readPan(token: string): string | null {
  const t = token.replace(/[^A-Za-z0-9|!]/g, '');
  if (t.length !== 10) return null;
  const head = asLetters(t.slice(0, 5));
  const mid = asDigits(t.slice(5, 9));
  const last = asLetters(t.slice(9));
  if (!head || !mid || !last) return null;
  // Fourth letter is the holder type; people are "P".
  return /[ABCFGHJLPT]/.test(head[3]) ? head + mid + last : null;
}

export function readEpic(token: string): string | null {
  // "UPI/1234567" on a bank statement is a payment number.
  if (/[/\\]/.test(token)) return null;
  const t = token.replace(/[^A-Za-z0-9|!]/g, '');
  if (t.length !== 10) return null;
  // At least 5 of the 7 last characters must already be digits, or ordinary words would match.
  if (t.slice(3).replace(/\D/g, '').length < 5) return null;
  if (t.slice(0, 3).replace(/[^A-Z]/g, '').length < 2) return null;
  const head = asLetters(t.slice(0, 3));
  const tail = asDigits(t.slice(3));
  return head && tail ? head + tail : null;
}

/**
 * Voter cards printed before about 2000 carry a number such as UP/12/345/678901 instead of the
 * ten-character one. `whole` is false when only its last digits could be read.
 */
export function readOldEpic(text: string): { value: string; whole: boolean } | null {
  const m = foldDigits(text).toUpperCase().replace(/\s+/g, ' ')
    .match(/([A-Z]{1,3})\s?\/\s?([0-9OIL]{1,3})\s?\/\s?([0-9OIL]{1,3})\s?\/\s?([^A-Z]{4,12})/);
  if (!m) return null;
  const [state, area, part] = [m[1], asDigits(m[2]), asDigits(m[3])];
  const last = m[4].trim();
  const tail = last.replace(/\D/g, '');
  if (!area || !part || tail.length < 4) return null;
  const whole = STATE_CODES.has(state) && /^\d{4,7}$/.test(last);
  return { value: `${whole ? state : 'XX'}/${area}/${part}/${tail}`, whole };
}

const STATE_CODES = new Set((
  'AN AP AR AS BR CG CH DD DL DN GA GJ HP HR JH JK KA KL LA LD MH ML MN MP MZ NL OD OR PB PY RJ SK TG TN TR TS UK UA UP WB'
).split(' '));

export function readDrivingLicence(text: string): string | null {
  const m = foldDigits(text).toUpperCase()
    .match(/\b([A-Z]{2})[-\s]?([0-9OIS]{2})[-\s]?((?:19|20)[0-9OISB]{2})[-\s]?([0-9OISB]{7})\b/);
  if (!m || !STATE_CODES.has(m[1])) return null;
  const digits = asDigits(m[2] + m[3] + m[4]);
  return digits ? m[1] + digits : null;
}

export function readPassportNumber(token: string): string | null {
  const m = token.toUpperCase().match(/^([A-Z])([0-9OISB]{7})$/);
  const digits = m && asDigits(m[2]);
  return m && digits ? m[1] + digits : null;
}

export function readMobile(text: string): string | null {
  const m = foldDigits(text).replace(/(\d)[\s-](?=\d)/g, '$1').match(/(?:^|\D)(?:\+?91|0)?([6-9]\d{9})(?!\d)/);
  return m ? m[1] : null;
}

export function readPin(text: string): string | null {
  const m = foldDigits(text).match(/(?:^|\D)([1-9]\d{2})\s?(\d{3})(?!\d)/);
  return m ? m[1] + m[2] : null;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

function buildIsoDate(y: number, m: number, d: number): string | null {
  const now = new Date();
  if (y < 1900 || y > now.getFullYear() || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCMonth() !== m - 1 || date.getTime() > now.getTime() + 86_400_000) return null;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

export interface DateRead {
  iso: string;
  /** True when a separator had to be guessed. */
  repaired: boolean;
}

/** All real past dates in a piece of text, in Indian day-month-year order. */
export function readDates(text: string): DateRead[] {
  const t = foldDigits(text).replace(/(\d)\s*([-/.])\s*(?=\d)/g, '$1$2');
  const out: DateRead[] = [];
  const push = (iso: string | null, repaired: boolean) => {
    if (iso && !out.some(d => d.iso === iso)) out.push({ iso, repaired });
  };
  for (const m of t.matchAll(/(?<!\d)(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?!\d)/g)) {
    push(buildIsoDate(+m[1], +m[2], +m[3]), false);
  }
  for (const m of t.matchAll(/(?<!\d)([0-9OoIl]{1,2})[-/.]([0-9OoIl]{1,2})[-/.]([0-9OoIl]{4})(?![0-9])/g)) {
    const d = asDigits(m[1]); const mo = asDigits(m[2]); const y = asDigits(m[3]);
    if (d && mo && y) push(buildIsoDate(+y, +mo, +d), /[OoIl]/.test(m[0]));
  }
  for (const m of t.matchAll(/(?<!\d)(\d{1,2})[-/.\s]*([A-Za-z]{3,9})[-/.,\s]*((?:19|20)\d{2})(?!\d)/g)) {
    const mo = MONTHS.indexOf(m[2].slice(0, 3).toLowerCase());
    if (mo >= 0) push(buildIsoDate(+m[3], mo + 1, +m[1]), false);
  }
  if (out.length === 0) {
    // One slash read as the digit 1: "05/0711991".
    for (const m of t.matchAll(/(?<!\d)(\d{2})(?:[-/.](\d{2})1|1(\d{2})[-/.])((?:19|20)\d{2})(?!\d)/g)) {
      push(buildIsoDate(+m[4], +(m[2] ?? m[3]), +m[1]), true);
    }
    // Separators lost: "14 06 2012".
    for (const m of t.matchAll(/(?<!\d)(\d{2})\s(\d{2})[\s-]((?:19|20)\d{2})(?!\d)/g)) {
      push(buildIsoDate(+m[3], +m[2], +m[1]), true);
    }
  }
  return out;
}

export function ageFromDob(isoDob: string, now = new Date()): number | null {
  const m = isoDob.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  let age = now.getFullYear() - +m[1];
  if (now.getMonth() + 1 < +m[2] || (now.getMonth() + 1 === +m[2] && now.getDate() < +m[3])) age -= 1;
  return age >= 0 && age < 130 ? age : null;
}

/**
 * One-way key of an ID number, so two photos of the same card can be matched
 * without keeping the number itself. It only ever lives inside encrypted records.
 */
export function idKey(kind: string, value: string): string {
  let h1 = 0xdeadbeef; let h2 = 0x41c6ce57;
  const text = `${kind}|${value}`;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

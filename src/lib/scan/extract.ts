/**
 * Pulls the facts out of one document, with separate rules for every document type.
 *
 * Rules that keep wrong data out:
 *  - a date only becomes a birth date when a birth label (or the card's fixed layout) says so;
 *  - "Son/Daughter/Wife of" and "C/O" never decide a relation by themselves;
 *  - ID numbers are checked in full, then reduced to the last four digits.
 */
import {
  parseAadhaarSecureQr,
  parseAadhaarXmlQr,
  parseBirthCertificateOcr,
  parsePassportMrz,
  parseStructuredQrPayload,
  type ParsedDocumentResult,
} from '../phase-two-doc-parser';
import { KINSHIP_LABELS, matchKinshipRole } from '../family-tree';
import { maskSensitiveIdentifier, redactRawOcrText } from '../phase-two-privacy';
import { detectDocumentType, HOUSEHOLD_TYPES } from './doc-types';
import { buildRows, pageFromText, type Cell, type Row } from './layout';
import type { TableColumn } from './member-table';
import { compareNames, confirmByHindi, nameWords, readHonorific } from './names';
import {
  ageFromDob, asDigits, foldDigits, idKey, isValidAadhaar, readDates, readDrivingLicence, readEpic,
  readMobile, readOldEpic, readPan, readPassportNumber, readPin,
} from './validators';
import {
  emptyPersonFacts,
  type Box, type DetectedCode, type DocumentType, type ExtractedDoc, type Fact, type FactKey, type FactSource,
  type IdKind, type OcrPage, type OcrWord, type PersonFacts,
} from './types';

export interface DocMeta {
  id: string;
  pageId: string;
  fileName: string;
  order: number;
  /** Set only when policy allows full ID numbers to be stored. */
  keepFullIds?: boolean;
}

/** A place on the page that deserves a closer look: a value read with doubt, or missing next to its label. */
export interface Spot {
  key: FactKey | IdKind;
  kind: 'name' | 'date' | 'number' | 'text';
  box: Box;
  /** 0 when nothing could be read there. */
  conf: number;
  /** How many words stand there; more in the same box belong to a neighbouring line. */
  count?: number;
}

const boxOf = (words: OcrWord[]): Box => ({
  x0: Math.min(...words.map(w => w.x0)), y0: Math.min(...words.map(w => w.y0)),
  x1: Math.max(...words.map(w => w.x1)), y1: Math.max(...words.map(w => w.y1)),
});

function makeId(kind: IdKind, value: string, ok: boolean, keepFull?: boolean): NonNullable<PersonFacts['ids'][IdKind]> {
  return { tail: value.slice(-4), key: idKey(kind, value), ok, ...(keepFull ? { full: value } : {}) };
}

// ---------------------------------------------------------------------------
// Small readers
// ---------------------------------------------------------------------------

/** A higher age today means that the number or the year was misread. */
const OLDEST = 105;

const LATIN_WORD = /^[A-Za-z][A-Za-z.'’-]*$/;
const HINDI = /[\u0900-\u097f]/;

/** Words that are printed on cards and are never part of a person's name. */
const NOT_A_NAME = new RegExp(
  '\\b(?:government|govt|india|indian|union|authority|identification|election|commission|electors?|photo|identity|card|'
  + 'income|tax|department|permanent|account|number|name|father|mother|husband|wife|gender|sex|male|female|femal\\w?|dob|'
  + 'date|birth|year|address|issue|issued|valid|validity|download|enrolment|aadha+r|vid|driving|licen[cs]e|transport|state|'
  + 'blood|group|organ|donor|signature|holder|class|vehicle|badge|proof|citizenship|verification|republic|passport|'
  + 'district|tehsil|pin|pincode|mobile|bank|branch|consumer|certificate|registration|officer|electoral|pradesh|nagar|'
  + 'road|street|house|ward|village|post|emergency|contact|son|daughter|relation|help|www|gov|colony|opening|phone|email|'
  + 'customer|code|deposits?|withdrawals?|balance|particulars|total|payable|advance|voucher|cylinder|category|savings|not\\s+available)\\b', 'i',
);
const NOT_A_NAME_HI = /सरकार|भारत|आधार|आयोग|निर्वाचन|विभाग|जन्म|तिथि|पुरुष|महिला|पिता|माता|पति|पता|नाम|संख्या|कार्ड|पहचान|आयकर|लेखा|लिंग|प्राधिकरण|प्रमाण|मुखिया|जिला|प्रदेश/;

interface NameRead { latin: string; hindi: string; conf: number }

function readName(words: Array<{ text: string; conf: number }>): NameRead | null {
  const latin: typeof words = []; const hindi: typeof words = [];
  for (const w of words) {
    const text = w.text.replace(/^[^A-Za-z\u0900-\u097f]+|[^A-Za-z\u0900-\u097f.]+$/g, '');
    if (!text) continue;
    if (/\d/.test(foldDigits(text)) && text.replace(/\D/g, '').length > 1) return null;
    if (HINDI.test(text)) hindi.push({ text: readHonorific(text), conf: w.conf });
    else if (LATIN_WORD.test(text) || /^[A-Za-z]+\d?[A-Za-z]*$/.test(text)) latin.push({ text, conf: w.conf });
  }
  // Specks around a photo are read as stray one or two letter words.
  const trim = (list: typeof words) => {
    const out = [...list];
    const speck = (w?: { text: string; conf: number }) => w && w.text.replace(/[^\p{L}\p{M}\d]/gu, '').length <= 2 && w.conf < 80 && !/^(?:md|km|om|jai|मो|मु|मौ|कु|सु)\.?$/i.test(w.text);
    while (out.length > 1 && (speck(out[0]) || /^(?:of|to|is)$/i.test(out[0].text))) out.shift();
    while (out.length > 1 && speck(out[out.length - 1])) out.pop();
    return out;
  };
  const l = trim(latin); const h = trim(hindi);
  const latinText = l.map(w => w.text).join(' ');
  const hindiText = h.map(w => w.text).join(' ');
  const goodLatin = l.length <= 6 && l.some(w => w.text.replace(/\W/g, '').length >= 3) && !NOT_A_NAME.test(latinText);
  const goodHindi = h.length <= 6 && h.some(w => w.text.length >= 2) && !NOT_A_NAME_HI.test(hindiText) && hindiText.length >= 3
    && !/^(?:मो|मु|मौ|श्री|श्रीमती|कु|सु)\.?$/.test(hindiText);
  if (!goodLatin && !goodHindi) return null;
  const used = goodLatin ? l : h;
  // "a. राकेश": a stray letter beside a Hindi name is a Hindi word that was not read, so it needs a closer look.
  const most = !goodLatin && l.length > 0 ? 60 : 100;
  return {
    latin: goodLatin ? latinText : '',
    hindi: goodHindi ? hindiText : '',
    conf: Math.min(most, ...used.map(w => w.conf)) / 100,
  };
}

const nameValue = (n: NameRead) => n.latin || n.hindi;

function readGender(text: string): string | null {
  if (/\bfe\s?mal|महिला|स्त्री/i.test(text)) return 'Female';
  if (/\bmale\b|पुरुष/i.test(text)) return 'Male';
  if (/transgender|उभयलिंगी/i.test(text)) return 'Other';
  return null;
}

/** "Male" standing by itself is the gender even when its label was not read. */
function loneGender(rows: Row[]): string | null {
  for (const row of rows) for (const cell of row.cells) {
    const m = cell.text.match(/^\W*(?:\S{2,8}\s*[=:/|.।]+\s*|\S{2,8}\s+)?(male|female|पुरुष|महिला|स्त्री)\W*$/i);
    const word = m && cell.words.find(w => w.text.toLowerCase().includes(m[1].toLowerCase()));
    if (m && word && word.conf >= 30) return readGender(m[1]);
  }
  return null;
}

// ---------------------------------------------------------------------------
// Label -> value lookup on rows
// ---------------------------------------------------------------------------

const ANY_LABEL = new RegExp(
  '^\\W*(?:(?:father|mother|husband|elector|holder|guardian)\\S*\\s*name|name\\b|date\\s*of|dob\\b|gender|sex\\b|address|blood|'
  + 'issue\\s*date|validity|son\\s*[/]|age\\b|organ|place\\s*of|consumer|distributor|नाम|पिता|माता|पति|लिंग|जन्म|पता|आयु)', 'i',
);

interface Found { words: OcrWord[]; text: string; conf: number; row: number; cell: Cell }

/** The part of a word after its first `skip` letters, with its position. */
const tailOf = (w: OcrWord, skip: number): OcrWord => ({ ...w, text: w.text.slice(skip), x0: w.x0 + ((w.x1 - w.x0) * skip) / Math.max(1, w.text.length) });

/** Everything that could be the value of a label: same cell, then to the right, then just below. */
function* valuesFor(rows: Row[], label: RegExp): Generator<Found> {
  for (let r = 0; r < rows.length; r += 1) {
    const row = rows[r];
    for (let c = 0; c < row.cells.length; c += 1) {
      const cell = row.cells[c];
      const m = cell.text.match(label);
      if (!m || m.index === undefined) continue;
      const end = m.index + m[0].length;
      let at = 0;
      const rest = cell.words.flatMap(w => {
        const start = at; at += w.text.length + 1;
        if (at - 1 <= end) return [];
        return [start < end ? tailOf(w, end - start) : w];
      });
      while (rest.length && !/[A-Za-z0-9\u0900-\u097f]/.test(rest[0].text)) rest.shift();
      const make = (words: Found['words'], source: Cell, rowIndex: number): Found => ({
        words, text: words.map(w => w.text).join(' ').replace(/^[\s:;.,=|-]+/, ''), conf: Math.min(...words.map(w => w.conf)) / 100, row: rowIndex, cell: source,
      });
      if (rest.length) yield make(rest, cell, r);
      const right = row.cells[c + 1];
      if (right && !ANY_LABEL.test(right.text)) yield make(right.words, right, r);
      const lineHeight = cell.y1 - cell.y0;
      for (let below = r + 1; below < Math.min(rows.length, r + 4); below += 1) {
        if (rows[below].y0 - cell.y1 > lineHeight * 3.2) break;
        const hit = rows[below].cells.find(o => o.x0 < cell.x1 && o.x1 > cell.x0 - lineHeight);
        if (!hit) continue;
        if (!ANY_LABEL.test(hit.text)) yield make(hit.words, hit, below);
        break;
      }
    }
  }
}

/** Letters read with less certainty than this are noise, not a name. */
const LEAST_CONF = 0.3;

class Reader {
  readonly out: PersonFacts = emptyPersonFacts();
  readonly spots: Spot[] = [];
  constructor(readonly rows: Row[], readonly source: FactSource, readonly keepFullIds = false, readonly width = 0) {}

  /** Remember where a value stands, so it can be read again enlarged. */
  spot(key: Spot['key'], kind: Spot['kind'], at: OcrWord[] | Box, conf: number): void {
    if (Array.isArray(at) && at.length === 0) return;
    this.spots.push(Array.isArray(at) ? { key, kind, box: boxOf(at), conf, count: at.length } : { key, kind, box: at, conf });
  }

  /** The label is there but its value was not read: look at the empty place to its right. */
  spotBeside(key: Spot['key'], kind: Spot['kind'], label: RegExp): void {
    for (const row of this.rows) {
      const i = row.cells.findIndex(c => label.test(c.text));
      if (i < 0) continue;
      const cell = row.cells[i]; const next = row.cells[i + 1];
      const h = cell.y1 - cell.y0;
      const x1 = next ? next.x1 : Math.min(this.width, cell.x1 + h * 16);
      if (x1 - cell.x1 > h * 2) this.spot(key, kind, { x0: cell.x1 + h * 0.2, x1, y0: cell.y0 - h * 0.1, y1: cell.y1 + h * 0.1 }, 0);
      return;
    }
  }

  /** How surely the words of a value were read, for values worked out from plain text. */
  confOf(value: string): number {
    const known = new Map<string, number>();
    for (const row of this.rows) for (const c of row.cells) for (const w of c.words) {
      const t = w.text.replace(/[^\p{L}\p{N}/]/gu, '').toLowerCase();
      if (t) known.set(t, Math.max(known.get(t) ?? 0, w.conf));
    }
    const list = value.split(/[\s,;]+/).map(t => known.get(t.replace(/[^\p{L}\p{N}/]/gu, '').toLowerCase())).filter((c): c is number => c !== undefined);
    if (list.length === 0) return 0.5;
    return (list.reduce((a, b) => a + b, 0) / list.length * 0.5 + Math.min(...list) * 0.5) / 100;
  }

  set(key: FactKey, value: string | null | undefined, conf: number): void {
    const clean = String(value ?? '').replace(/\s+/g, ' ').trim();
    if (!clean) return;
    const old = this.out.facts[key];
    if (old && old.conf >= conf) return;
    this.out.facts[key] = { value: clean, conf: Math.max(0.05, Math.min(1, conf)), source: this.source };
  }

  id(kind: IdKind, full: string | null, ok = true): void {
    if (!full || this.out.ids[kind]?.ok) return;
    this.out.ids[kind] = makeId(kind, full, ok, this.keepFullIds);
  }

  name(key: 'name' | 'fatherDetails' | 'motherDetails' | 'spouseName', label: RegExp, weight = 1): boolean {
    let hindi: NameRead | null = null; let hindiWords: OcrWord[] = [];
    for (const found of valuesFor(this.rows, label)) {
      const read = readName(found.words);
      if (!read) continue;
      // Cards print the Hindi line first; use the English line when it is the same name.
      if (!read.latin) { if (!hindi) { hindi = read; hindiWords = found.words; } continue; }
      if (hindi && compareNames(hindi.hindi, read.latin) < 0.6 && !confirmByHindi(read.latin, hindi.hindi)) continue;
      this.spot(key, 'name', found.words, read.conf);
      if (read.conf < LEAST_CONF) continue;
      const proof = confirmByHindi(read.latin, read.hindi || hindi?.hindi);
      this.set(key, proof?.name ?? read.latin, (proof ? Math.max(read.conf, 0.86) : read.conf) * weight);
      if (key === 'name' && (read.hindi || hindi)) this.out.otherName = read.hindi || hindi?.hindi;
      return true;
    }
    if (hindi) { this.set(key, hindi.hindi, hindi.conf * weight); this.spot(key, 'name', hindiWords, hindi.conf); }
    else if (!this.spots.some(s => s.key === key)) this.spotBeside(key, 'name', label);
    return Boolean(hindi);
  }

  dob(label: RegExp): boolean {
    for (const found of valuesFor(this.rows, label)) {
      const [date] = readDates(found.text);
      const digits = found.words.filter(w => /\d/.test(foldDigits(w.text)));
      if (!date) { if (digits.length) this.spot('dateOfBirth', 'date', digits, 0); continue; }
      const conf = Math.min(...digits.map(w => w.conf)) / 100;
      this.spot('dateOfBirth', 'date', digits, date.repaired ? 0 : conf);
      this.setDob(date.iso, conf * (date.repaired ? 0.7 : 1));
      return true;
    }
    if (!this.spots.some(s => s.key === 'dateOfBirth')) this.spotBeside('dateOfBirth', 'date', label);
    return false;
  }

  setDob(iso: string, conf: number): void {
    this.set('dateOfBirth', iso, conf);
    const age = ageFromDob(iso);
    if (age !== null) this.set('age', String(age), conf);
  }
}

// ---------------------------------------------------------------------------
// Shared pieces: relation words, address, Aadhaar number
// ---------------------------------------------------------------------------

const RELATION_MARKS: Array<{ kind: 'father' | 'spouse' | 'relative'; gender?: string; re: RegExp }> = [
  { kind: 'spouse', gender: 'Female', re: /(?:^|[\s,:‘'])W\s?[/|\\]\s?[O0oQ]\b\s*[:;.,-]*\s*|(?:^|[\s,:‘'])W[il1][O0]\s*[:;.,-]*\s+(?=[A-Z])|\bwife\s+of\b\s*[:.-]*\s*|(?:^|\s)W[O0]\s*[:.]?\s+(?=[A-Z][a-z]+\s[A-Z])/i },
  { kind: 'father', gender: 'Male', re: /(?:^|[\s,:‘'])[S$5]\s?[/|\\]\s?[O0oQ]\b\s*[:;.,-]*\s*|(?:^|[\s,:‘'])S[il1][O0]\s*[:;.,-]*\s+(?=[A-Z])|\bson\s+of\b\s*[:.-]*\s*|^\W*[S5$][O0]\s*:\s*/i },
  { kind: 'father', gender: 'Female', re: /(?:^|[\s,:])D\s?[/|\\]\s?[O0oQ]\b\s*[:;.,-]*\s*|\bdaughter\s+of\b\s*[:.-]*\s*/i },
  { kind: 'relative', re: /(?:^|[\s,:])C\s?[/|\\]\s?[O0oQ]\b\s*[:;.,-]*\s*|\bcare\s+of\b\s*[:.-]*\s*/i },
  { kind: 'spouse', gender: 'Female', re: /(?:अ\S{0,4}[धघ]\S{0,3}गिनी|पत्नी)\s*[:;.,-]*\s*/ },
  { kind: 'father', gender: 'Female', re: /(?:आत्मजा|पुत्री|सुपुत्री)\s*[:;.,-]*\s*/ },
  { kind: 'father', gender: 'Male', re: /(?:आत्मज|पुत्र|सुपुत्र)(?!ी|ा)\s*[:;.,-]*\s*/ },
];

/** Reads "W/O Saleem Parvez, 14/7 ..." and returns the text left after it. */
function readRelation(reader: Reader, words: OcrWord[], weight = 1): string | null {
  const text = words.map(w => w.text).join(' ');
  for (const mark of RELATION_MARKS) {
    const m = text.match(mark.re);
    if (!m || m.index === undefined) continue;
    const after = text.slice(m.index + m[0].length);
    // "Mohd, Aslam" is one name with a speck behind the first word.
    const part = after.replace(/^(\W*(?:mohd|mohammad|md|sri|shri|smt|late))\s?[,;:]/i, '$1.').split(/[,;:]|\s\d|\s{2,}/)[0];
    const start = m.index + m[0].length;
    let at = 0;
    const used = words.flatMap(w => {
      const s = at; at += w.text.length + 1;
      return at - 1 > start && s < start + part.length ? [s < start ? tailOf(w, start - s) : w] : [];
    });
    const read = readName(used.map(w => ({ ...w, text: w.text.replace(/[,;:].*$/, '') })).filter(w => w.text));
    if (!read || read.conf < LEAST_CONF) continue;
    const conf = read.conf * weight;
    reader.spot(mark.kind === 'spouse' ? 'spouseName' : 'fatherDetails', 'name', used, read.conf);
    if (mark.kind === 'spouse') {
      reader.set('spouseName', nameValue(read), conf);
      // A widow is still printed as "W/O", so this stays a suggestion.
      reader.set('maritalStatus', 'Currently married', 0.6);
    } else if (mark.kind === 'father') reader.set('fatherDetails', nameValue(read), conf);
    else reader.out.relative = { value: nameValue(read), conf, source: reader.source };
    if (mark.gender) reader.set('gender', mark.gender, 0.85 * weight);
    return after.slice(part.length).replace(/^[\s,;:]+/, '');
  }
  return null;
}

/**
 * Aadhaar prints an address as running text that wraps anywhere: "282/14, Civil / Lines, Kanpur".
 * Forms print one item on each line, without commas.
 */
function joinLines(lines: string[]): string[] {
  const running = lines.join(' ').split(',').length > lines.length;
  if (!running) return lines.map(l => l.replace(/[\s,;]+$/, ''));
  return [lines.reduce((all, line) => `${all} ${line}`.trim(), '')];
}

function tidyAddress(lines: string[]): string {
  // Forms print "KANPUR, KANPUR, KANPUR" for post office, tehsil and district.
  const parts = lines.join(', ').split(/\s*,\s*/).map(p => p.split(' ').filter(t => /[\p{L}\p{N}]/u.test(t) && !/^[a-z]$/.test(t)).join(' ')).filter((part, i, all) => /[\p{L}\p{N}]{2}/u.test(part) && part.toLowerCase() !== all[i - 1]?.toLowerCase());
  // Hindi digits are written as ordinary ones, so that one house has one number.
  return foldDigits(parts.join(', '))
    .replace(/\b(\p{L}{2,})(?:\s+\1\b)+/giu, '$1')
    .replace(/\s*,\s*/g, ', ')
    .replace(/(?:,\s*){2,}/g, ', ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s,:;.-]+|[\s,:;.-]+$/g, '');
}

const ADDRESS_STOP = /electoral|निर्वाचक|रजिस्ट्रीकरण|हस्ताक्षर|registration\s*officer|download|date\b|facsimile|signature|\bVID\b|aadhaar|help@|www\.|blood\s*group|issue|validity|\d{4}\s\d{4}\s\d{4}|XXXX|\b(?:name|time|address)\s*of\b|nominee/i;

/**
 * Collects an address from where it starts, following the lines below it in the same column.
 * Lines that could not be read are left out rather than stored as nonsense.
 */
function followAddress(reader: Reader, from: Cell, first: OcrWord[], weight: number, key: 'permanentAddress' | 'birthPlace' = 'permanentAddress'): boolean {
  const em = from.y1 - from.y0;
  const parts: string[] = []; const confs: number[] = [];
  let done = false;
  const left = from.words.find(w => /\p{L}{3}|\/[O0]/u.test(w.text))?.x0 ?? from.x0;
  const take = (line: OcrWord[]) => {
    // A mark from the edge of the card, left of where the lines start: "3 Nai Basti".
    const stray = line.length > 1 && line[0].text.replace(/[^\p{L}\p{N}]/gu, '').length <= 1
      && line[0].x0 < left - em * 0.3 && Math.abs(line[1].x0 - left) < em * 1.2;
    const words = stray ? line.slice(1) : line;
    let text = words.map(w => w.text).join(' ').replace(/^[\s:;.,-]+/, '');
    const conf = words.reduce((sum, w) => sum + w.conf, 0) / words.length;
    const rest = readRelation(reader, words, weight);
    if (rest !== null) text = rest;
    if (rest === null || rest) reader.spot('permanentAddress', 'text', words, conf / 100);
    if (conf < 45) {
      // The house number is often clear although the rest of its line is not.
      const clear = words.filter(w => w.conf >= 60 && /\d{2}|\p{L}{4}/u.test(w.text));
      if (rest !== null || clear.length === 0) return;
      text = clear.map(w => w.text).join(' ');
    } else if (rest === null) {
      // Specks and stamps between the words of a line that is otherwise clear.
      const good = words.filter(w => w.conf >= 25 || /\d/.test(w.text) || /^[A-Z][A-Za-z]{4,}\W*$/.test(w.text));
      if (good.length < words.length) text = good.map(w => w.text).join(' ').replace(/^[\s:;.,-]+/, '');
    }
    if (!/[A-Za-z0-9\u0900-\u097f]{2}/.test(text)) return;
    parts.push(text.trim());
    confs.push(conf);
    done = Boolean(readPin(text));
  };
  if (first.some(w => /[A-Za-z0-9\u0900-\u097f]/.test(w.text))) take(first);
  // Ordered by their own height, because on a tilted page a row's other columns stand higher or lower.
  const below = reader.rows.flatMap(r => r.cells)
    .filter(c => c !== from && c.x1 > from.x0 - em && c.x0 < Math.max(from.x1, from.x0 + em * 12) && c.x0 > from.x0 - em * 4 && c.y0 > from.y0 + em * 0.4)
    .sort((a, b) => a.y0 - b.y0);
  let last = from.y1; let lastLeft = from.x0;
  for (const cell of below) {
    if (done || parts.length >= 7 || cell.y0 - last > em * 2.6) break;
    // A second cell on the same line belongs to another column.
    if (cell.y0 < last - em * 0.6 && cell.x0 > lastLeft + em) continue;
    if (ADDRESS_STOP.test(cell.text)) break;
    // "W/O: Saleem Parvez, 14/7, Nai Basti" starts the address; it is not a new field.
    const newField = ANY_COLON.test(cell.text) && !PLACE_COLON.test(cell.text.split(':')[0].split(',').pop()!) && !RELATION_MARKS.some(m => m.re.test(cell.text));
    if (ANY_LABEL.test(cell.text) || newField) { if (parts.length) break; continue; }
    last = cell.y1; lastLeft = cell.x0;
    take(cell.words);
  }
  const address = tidyAddress(joinLines(parts));
  if (address.length < 8 || !/[A-Za-z\u0900-\u097f]{3}/.test(address) || !/\d/.test(address) && NOT_ADDRESS.test(address)) return false;
  const conf = (confs.reduce((a, b) => a + b, 0) / confs.length / 100) * weight;
  reader.set(key, address, done || key === 'birthPlace' ? conf : conf * 0.75);
  return true;
}

/** "Cust. E-Mail:" starts a new field; "District: Kanpur" is still part of an address. */
const ANY_COLON = /^[^:]{3,24}:/;
const PLACE_COLON = /^\W*(?:p\.?\s?o|dist\w*|state|pin\w*|teh\w*|vill\w*|h\.?\s?no|house\w*|land\s?mark|वार्ड|जिला|मकान)/i;

/** On a tilted page the value stands a little higher or lower than its label. */
function besideOnTilt(reader: Reader, label: Cell): Cell | undefined {
  const h = label.y1 - label.y0;
  return reader.rows.flatMap(r => r.cells)
    .filter(c => c.x0 >= label.x1 && c.x0 - label.x1 < h * 14 && Math.min(c.y1, label.y1 + h * 0.2) - Math.max(c.y0, label.y0 - h * 0.2) > h * 0.3)
    .sort((a, b) => Math.abs(a.y0 - label.y0) - Math.abs(b.y0 - label.y0))[0];
}

function readAddress(reader: Reader, label: RegExp, weight = 1): void {
  for (const row of reader.rows) {
    const i = row.cells.findIndex(c => label.test(c.text));
    if (i < 0) continue;
    const whole = row.cells[i];
    const m = whole.text.match(label)!;
    // Two labels printed close together were read as one: the column starts at this label.
    let from = 0;
    const lead = whole.words.find(w => { const s = from; from += w.text.length + 1; return s + w.text.length > (m.index ?? 0); });
    const cell = lead && lead.x0 > whole.x0 + (whole.y1 - whole.y0) * 6 ? { ...whole, x0: lead.x0 } : whole;
    const end = (m.index ?? 0) + m[0].length;
    let at = 0;
    const inline = cell.words.flatMap(w => {
      const s = at; at += w.text.length + 1;
      return at - 1 > end ? [s < end ? tailOf(w, end - s) : w] : [];
    });
    const beside = row.cells[i + 1] ?? besideOnTilt(reader, cell);
    if (inline.some(w => /[A-Za-z0-9\u0900-\u097f]/.test(w.text))) { if (followAddress(reader, cell, inline, weight)) return; }
    else if (beside && !ANY_LABEL.test(beside.text)) { if (followAddress(reader, beside, beside.words, weight)) return; }
    else if (followAddress(reader, cell, [], weight)) return;
  }
}

/** Last resort when neither label nor "S/O" was read: the lines that end in a PIN code. */
function readAddressBeforePin(reader: Reader, weight: number): void {
  const cells = reader.rows.flatMap(r => r.cells);
  const end = cells.find(c => readPin(c.text) && /[A-Za-z\u0900-\u097f]{4}/.test(c.text) && !/\d{4}\s\d{4}/.test(c.text) && c.conf >= 40);
  if (!end) return;
  const em = end.y1 - end.y0;
  let top = end;
  for (const cell of cells.filter(c => c.y0 < end.y0 && c.x0 < end.x1 && c.x1 > end.x0 && Math.abs(c.x0 - end.x0) < em * 3).sort((a, b) => b.y0 - a.y0)) {
    if (top.y0 - cell.y1 > em * 1.2 || ADDRESS_STOP.test(cell.text) || NOT_ADDRESS.test(cell.text)) break;
    top = cell;
  }
  followAddress(reader, top, top.words, weight);
}
const NOT_ADDRESS = /identification|authority|government|प्राधिकरण|commission|department|\bname\b|birth|\bdob\b/i;

/** Papers without an "Address" label print it straight after "S/O" or "W/O". */
function readAddressAfterRelation(reader: Reader, weight = 1): boolean {
  for (const row of reader.rows) {
    for (const cell of row.cells) {
      if (!RELATION_MARKS.some(mark => mark.re.test(cell.text))) continue;
      const before = reader.out.relative ?? reader.out.facts.spouseName ?? reader.out.facts.fatherDetails;
      if (followAddress(reader, cell, cell.words, weight)) return true;
      if (before !== (reader.out.relative ?? reader.out.facts.spouseName ?? reader.out.facts.fatherDetails)) return true;
    }
  }
  return false;
}

function readAadhaarNumber(reader: Reader): void {
  let masked: string | null = null;
  let unsure: string | null = null; let where: OcrWord[] = [];
  for (const row of reader.rows) {
    const text = foldDigits(row.text);
    if (/\bVID\b|enrol|transaction/i.test(text)) continue;
    const compact = text.replace(/[^\dA-Za-z| ]/g, ' ').replace(/\s+/g, ' ');
    // Sixteen digits in fours is a VID, not an Aadhaar number.
    if (/(?:^|\s)\d{4} \d{4} \d{4} \d{4}(?:\s|$)/.test(compact)) continue;
    for (const m of compact.matchAll(/(?:^|\s)([0-9OoIl|SBZ]{4}) ?([0-9OoIl|SBZ]{4}) ?([0-9OoIl|SBZ]{4})(?=\s|$)/g)) {
      const digits = asDigits(m[1] + m[2] + m[3]);
      if (!digits) continue;
      if (isValidAadhaar(digits)) { reader.id('aadhaar', digits); return; }
      if (!unsure) where = row.cells.flatMap(c => c.words).filter(w => /\d/.test(foldDigits(w.text)));
      unsure ??= digits;
    }
    const tail = compact.match(/X{3,4} ?X{3,4} ?(\d{4})(?:\s|$)/i);
    if (tail) masked ??= tail[1];
  }
  if (masked) reader.out.ids.aadhaar = { tail: masked, ok: true };
  else if (unsure) { reader.id('aadhaar', unsure, false); reader.spot('aadhaar', 'number', where, 0); }
}

function findToken(rows: Row[], read: (token: string) => string | null): { value: string; words: OcrWord[] } | null {
  for (const row of rows) {
    for (const cell of row.cells) {
      for (let i = 0; i < cell.words.length; i += 1) {
        const one = cell.words[i]; const two = cell.words[i + 1];
        const value = read(one.text);
        if (value) return { value, words: [one] };
        const joined = two ? read(one.text + two.text) : null;
        if (joined) return { value: joined, words: [one, two] };
      }
    }
  }
  return null;
}

/** Finds a card number of a fixed shape, or marks the nearest thing to one for a closer look. */
function readCardNumber(reader: Reader, kind: IdKind, read: (token: string) => string | null): string | null {
  const hit = findToken(reader.rows, read);
  if (hit) {
    reader.id(kind, hit.value);
    // These numbers have no check digit, so they are read twice unless they were very clear.
    reader.spot(kind, 'number', hit.words, Math.min(...hit.words.map(w => w.conf)) / 100);
    return hit.value;
  }
  for (const row of reader.rows) {
    for (const w of row.cells.flatMap(c => c.words)) {
      const t = w.text.replace(/[^A-Za-z0-9]/g, '');
      if (w.text.length >= 8 && w.text.length <= 13 && t.replace(/\D/g, '').length >= 3 && t.replace(/[^A-Z]/g, '').length >= 2 && !/[-:.]\d/.test(w.text)) {
        reader.spot(kind, 'number', [w], 0);
        return null;
      }
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Rules per document type
// ---------------------------------------------------------------------------

const DOB_LABEL = /(?:date\s*of\s*birth|d\s?[o0]\s?b\b|जन्म\s*(?:की\s*)?(?:तिथि|तारीख)|जन्म\s*ति\S*)(?:\s*[/|]\s*(?:date\s*of\s*birth|d\s?[o0]\s?b|age|आयु))*\s*[:;/.-]*\s*/i;

function aadhaarRules(reader: Reader): void {
  const { rows } = reader;
  readAadhaarNumber(reader);
  const dobRow = rows.findIndex(r => !/issue|download|print|enrol/i.test(r.text)
    && /d\s?[o0]\s?b|birth|जन्म/i.test(r.text) && (readDates(r.text).length > 0 || /(?:19|20)\d{2}|\d{2}[-/]\d{2}[-/]\d{2}/.test(foldDigits(r.text))));
  if (dobRow < 0) reader.dob(DOB_LABEL);
  if (dobRow >= 0) {
    const row = rows[dobRow];
    const [date] = readDates(row.text);
    const words = row.cells.flatMap(c => c.words);
    const dateConf = Math.min(...words.filter(w => /\d{2}/.test(foldDigits(w.text))).map(w => w.conf), 95) / 100;
    const dateWords = words.filter(w => /\d/.test(foldDigits(w.text)));
    reader.spot('dateOfBirth', 'date', dateWords, date && !date.repaired ? dateConf : 0);
    if (date) reader.setDob(date.iso, dateConf * (date.repaired ? 0.7 : 1));
    else {
      const year = foldDigits(row.text).match(/(?:19|20)\d{2}/);
      if (year) {
        const age = new Date().getFullYear() - Number(year[0]);
        if (age >= 0 && age <= OLDEST) reader.set('age', String(age), dateConf * 0.7);
      }
    }
    // The name is printed directly above the birth date, starting at the same left edge.
    const start = row.cells.find(c => /d\s?[o0]\s?b|birth|जन्म/i.test(c.text)) ?? row.cells[0];
    const em = start.y1 - start.y0;
    let latin: NameRead | null = null; let hindi = '';
    for (let r = dobRow - 1; r >= Math.max(0, dobRow - 5) && !latin; r -= 1) {
      if (start.y0 - rows[r].y1 > em * 7) break;
      const wordsAbove = rows[r].cells.flatMap(c => c.words).filter(w => w.x0 >= start.x0 - em * 2.5);
      if (wordsAbove.length === 0) continue;
      if (/father|पिता|husband|पति/i.test(rows[r].text)) continue;
      const read = readName(wordsAbove);
      if (!read) continue;
      if (read.latin) {
        reader.spot('name', 'name', wordsAbove, read.conf);
        if (read.conf < LEAST_CONF) continue;
        latin = read;
      }
      if (read.hindi && !hindi) hindi = read.hindi;
      if (latin) {
        const above = rows[r - 1]?.cells.flatMap(c => c.words).filter(w => w.x0 >= start.x0 - em * 2.5) ?? [];
        const other = above.length ? readName(above) : null;
        if (!hindi && other?.hindi) hindi = other.hindi;
      }
    }
    if (latin) {
      const proof = confirmByHindi(latin.latin, hindi);
      reader.set('name', proof?.name ?? latin.latin, proof ? Math.max(latin.conf, 0.86) : latin.conf);
      if (hindi && compareNames(latin.latin, hindi) >= 0.6) reader.out.otherName = hindi;
    } else if (hindi) reader.set('name', hindi, 0.6);
    for (const r of rows.slice(dobRow, dobRow + 4)) {
      const gender = readGender(r.text);
      if (gender) { reader.set('gender', gender, 0.95); break; }
    }
  }
  const alone = reader.out.facts.gender ? null : loneGender(rows);
  if (alone) reader.set('gender', alone, 0.85);
  reader.name('fatherDetails', /(?:पिता|father(?:'|’)?s?(?:\s*name)?)\s*[:/-]+\s*/i);
  readAddress(reader, /\baddress\b\s*[:;.-]*\s*/i);
  if (!reader.out.facts.permanentAddress) readAddress(reader, /(?:^|\s)पता\s*[:;.-]*\s*/, 0.9);
  if (!reader.out.facts.spouseName && !reader.out.facts.fatherDetails && !reader.out.relative) {
    if (!reader.out.facts.permanentAddress) { if (!readAddressAfterRelation(reader, 0.9)) readAddressBeforePin(reader, 0.8); }
    else for (const row of rows) for (const cell of row.cells) if (readRelation(reader, cell.words) !== null) return;
  }
}

function panRules(reader: Reader): void {
  const pan = readCardNumber(reader, 'pan', readPan);
  reader.name('fatherDetails', /(?:पिता\s*का\s*नाम\s*[/|]?\s*)?father\S*\s*name\s*[:.-]*\s*|पिता\s*का\s*नाम\s*[:.-]*\s*/i);
  reader.name('name', /(?:^|[/|\s])(?<!father\S{0,3}\s)(?<!का\s)name\s*[:.-]*\s*$|^\W*(?:नाम\s*[/|]?\s*)?name\s*[:.-]*\s*/i);
  reader.dob(DOB_LABEL);
  if (!reader.out.facts.name) {
    // Older PAN cards print no labels: holder, father, birth date, one below the other.
    const dobRow = reader.rows.findIndex(r => readDates(r.text).length > 0);
    if (dobRow > 0) {
      const names = reader.rows.slice(0, dobRow)
        .flatMap(r => r.cells)
        .filter(c => /^[A-Z][A-Z .]{3,}$/.test(c.text.trim()))
        .map(c => readName(c.words))
        .filter((n): n is NameRead => Boolean(n?.latin));
      const last = names.slice(-2);
      if (last[0]) reader.set('name', last[0].latin, last[0].conf * 0.9);
      if (last[1]) reader.set('fatherDetails', last[1].latin, last[1].conf * 0.9);
    }
  }
  if (!reader.out.facts.dateOfBirth) {
    // The only date on the front of a PAN card is the birth date.
    const dated = reader.rows.find(r => readDates(r.text).length > 0);
    const [date] = dated ? readDates(dated.text) : [];
    if (dated && date) {
      reader.setDob(date.iso, date.repaired ? 0.6 : 0.85);
      reader.spot('dateOfBirth', 'date', dated.cells.flatMap(c => c.words).filter(w => /\d/.test(w.text)), date.repaired ? 0 : 0.8);
    }
  }
  // The fifth letter of a PAN is the first letter of the holder's last name.
  const { name } = reader.out.facts;
  if (pan && name) {
    const words = name.value.toUpperCase().split(/\s+/);
    if (words.some(w => w[0] === pan[4])) name.conf = Math.max(name.conf, 0.9);
    else name.conf *= 0.75;
  }
}

function voterRules(reader: Reader): void {
  if (!readCardNumber(reader, 'epic', readEpic)) {
    for (const row of reader.rows) {
      const old = readOldEpic(row.text);
      if (!old) continue;
      reader.id('epic', old.value, old.whole);
      reader.spots.splice(0, reader.spots.length, ...reader.spots.filter(s => s.key !== 'epic'));
      reader.spot('epic', 'number', row.cells.flatMap(c => c.words).filter(w => /\d/.test(w.text)), old.whole ? 0.8 : 0);
      break;
    }
  }
  // Old cards print one label for all: "Father's/Mother's/Husband's Name". Which one it is, is not said.
  const oneLabel = reader.rows.find(r => /\S*ther\S{0,3}\s*\/\s*\S?[mno]\S?ther|(?:पिता|फिता)\s*[/\\ए]\s*माता/i.test(r.text));
  if (oneLabel) {
    const at = /(?:^|\s|\/)[a-z]us\w{2,5}\S*\s*name\s*[:;.+-]*\s*|ther\S{0,3}\s*\/\s*\S{0,4}us\w{2,5}\S*\s*name\s*[:;.+-]*\s*/i;
    for (const found of valuesFor(reader.rows, at)) {
      const read = readName(found.words);
      if (!read?.latin || read.conf < LEAST_CONF) continue;
      reader.spot('spouseName', 'name', found.words, read.conf);
      const hindi = [...valuesFor(reader.rows, /(?:पिता|फिता|माता|पति)\S*\s*(?:का\s*)?नाम[\s:;.-]*/)].map(f => readName(f.words)?.hindi).find(Boolean);
      const proof = confirmByHindi(read.latin, hindi);
      reader.out.relative = { value: proof?.name ?? read.latin, conf: proof ? Math.max(read.conf, 0.86) : read.conf, source: reader.source };
      break;
    }
    if (!reader.out.relative) reader.spotBeside('spouseName', 'name', at);
  } else {
    reader.name('fatherDetails', /father\S*\s*name\s*[:;.-]*\s*|पिता\s*का\s*नाम\s*[:;.-]*\s*/i);
    reader.name('motherDetails', /mother\S*\s*name\s*[:;.-]*\s*|माता\s*का\s*नाम\s*[:;.-]*\s*/i);
    if (reader.name('spouseName', /husband\S*\s*name\s*[:;.-]*\s*|पति\s*का\s*नाम\s*[:;.-]*\s*/i)) {
      reader.set('gender', 'Female', 0.9);
      reader.set('maritalStatus', 'Currently married', 0.6);
    }
    // Only one of the three is printed on a card, so a missing one is not a failure.
    if (reader.out.facts.fatherDetails || reader.out.facts.motherDetails || reader.out.facts.spouseName) {
      const { facts } = reader.out;
      reader.spots.splice(0, reader.spots.length, ...reader.spots.filter(s => s.conf > 0 || !['fatherDetails', 'motherDetails', 'spouseName'].includes(s.key) || Boolean(facts[s.key as FactKey])));
    }
  }
  if (!reader.name('name', /^\W*(?:elector\S*\s*)?name\s*[:;.-]*\s*/i)) reader.name('name', /^\W*(?:निर्वाचक\s*का\s*)?नाम\s*[:;.-]*\s*/, 0.9);
  else {
    for (const found of valuesFor(reader.rows, /^\W*(?:निर्वाचक\s*का\s*)?नाम\s*[:;.-]*\s*/)) {
      const read = readName(found.words);
      const { name } = reader.out.facts;
      const proof = name && confirmByHindi(name.value, read?.hindi);
      if (name && proof) { name.value = proof.name; name.conf = Math.max(name.conf, 0.86); }
      if (read?.hindi && compareNames(read.hindi, name?.value) >= 0.6) { reader.out.otherName = read.hindi; break; }
    }
  }
  for (const row of reader.rows) {
    const gender = /gender|sex\b|लिंग/i.test(row.text) ? readGender(row.text) : null;
    if (gender) { reader.set('gender', gender, 0.88); break; }
  }
  const alone = reader.out.facts.gender ? null : loneGender(reader.rows);
  if (alone) reader.set('gender', alone, 0.78);
  if (!reader.dob(DOB_LABEL)) {
    // An age printed on a voter card is from the day it was issued, so it is only a hint.
    for (const found of valuesFor(reader.rows, /(?:\bage\b|आयु)[^0-9]*$|(?:\bage\b|आयु)\s*[:;.-]*\s*/i)) {
      const age = foldDigits(found.text).match(/^\D{0,6}(\d{2,3})(?!\d|[-/.])/);
      if (age && +age[1] >= 18 && +age[1] < 120) {
        // "Age as on 1.1.1995: 32" is 63 in 2026.
        const text = reader.rows.map(r => r.text).join('\n');
        const from = foldDigits(text).match(/as\s*\w{1,2}\s*1[^\n]{0,4}1[^\n]{0,2}((?:19|20)\d{2})|1[.\s]*1[.\s]+((?:19|20)\d{2})/i);
        const years = from ? Math.max(0, new Date().getFullYear() - Number(from[1] ?? from[2])) : 0;
        if (+age[1] + years > OLDEST) continue;
        reader.set('age', String(+age[1] + years), found.conf * 0.6);
        break;
      }
    }
  }
  if (!reader.out.facts.dateOfBirth && !reader.out.facts.age) readOldAge(reader);
  readAddress(reader, /\baddress\b\s*[:;.-]*\s*/i);
  if (!reader.out.facts.permanentAddress) readAddress(reader, /(?:^|\s)पता\s*[:;.-]*\s*/, 0.9);
  // Only citizens are issued a voter card.
  reader.set('nationality', 'Indian', 0.9);
}

/** Old voter cards: "Age as on 1.1.1995" with the number to its right, often a little higher or lower. */
function readOldAge(reader: Reader): void {
  const cells = reader.rows.flatMap(r => r.cells);
  for (const label of cells) {
    const year = foldDigits(label.text).match(/(?:\bon\b|\bas\b|age|\bge\b).{0,12}?1[.\s]?1[.\s]?((?:19|20)\d{2})/i);
    if (!year) continue;
    const h = label.y1 - label.y0;
    const value = cells.filter(c => /^\W*\d{2}\W*$/.test(foldDigits(c.text)) && c.x0 > label.x0 + (label.x1 - label.x0) * 0.6 && Math.abs((c.y0 + c.y1) / 2 - (label.y0 + label.y1) / 2) < h * 3)
      .sort((a, b) => Math.abs(a.y0 - label.y0) - Math.abs(b.y0 - label.y0))[0];
    const age = value ? Number(foldDigits(value.text).replace(/\D/g, '')) : 0;
    const now = age + Math.max(0, new Date().getFullYear() - Number(year[1]));
    if (age >= 18 && now <= OLDEST) {
      reader.set('age', String(now), value.conf / 100 * 0.6);
      return;
    }
    reader.spot('age', 'number', { x0: label.x1 + h * 0.2, x1: Math.min(reader.width, label.x1 + h * 12), y0: label.y0 - h * 0.1, y1: label.y1 + h * 0.1 }, 0);
    return;
  }
}

function licenceRules(reader: Reader, side: string): void {
  const text = reader.rows.map(r => r.text).join('\n');
  const licence = readDrivingLicence(text);
  reader.id('dl', licence);
  reader.set('drivingLicence', 'Available', 0.95);
  if (side === 'back') return;
  reader.name('name', /^\W*(?:holder\S*\s*)?name\s*[:;.-]*\s*/i);
  for (const found of valuesFor(reader.rows, /(?:son|daughter|wife)\s*[/|,\s]\s*(?:daughter|wife|son)?\s*(?:[/|]\s*wife)?\s*(?:of)?\s*[:;.,-]*\s*|\bS\s?\/\s?D\s?\/\s?W\b(?:\s*of)?\s*[:;.-]*\s*/i)) {
    const read = readName(found.words);
    if (read) { reader.out.relative = { value: nameValue(read), conf: read.conf, source: reader.source }; break; }
  }
  // "Name:" of the issuing officer and labels read alone are not the holder.
  if (!reader.out.facts.name) {
    // Some cards are read as a column of labels, then a column of values. The holder and
    // then the parent or spouse are the only plain names, printed in capitals.
    const names = reader.rows.flatMap(r => r.cells)
      .filter(c => /^[A-Z][A-Z .]{4,}$/.test(c.text.trim()))
      .map(c => readName(c.words))
      .filter((n): n is NameRead => Boolean(n?.latin));
    if (names.length === 2) {
      reader.set('name', names[0].latin, names[0].conf * 0.8);
      reader.out.relative ??= { value: names[1].latin, conf: names[1].conf * 0.8, source: reader.source };
    }
  }
  if (!reader.dob(DOB_LABEL)) {
    // Birth date is the only date at least 16 years before the issue date.
    const dates = readDates(text).map(d => d.iso).sort();
    if (dates.length >= 2 && +dates[1].slice(0, 4) - +dates[0].slice(0, 4) >= 16) reader.setDob(dates[0], 0.8);
  }
  readAddress(reader, /^\W*(?:present\s*|permanent\s*)?address\s*[:;.-]*\s*/i);
}

function schoolRules(reader: Reader): void {
  reader.name('name', /(?:candidate|student)\S*\s*name\s*[:;.-]*\s*|^\W*name(?:\s*of\s*(?:the\s*)?(?:candidate|student))?\s*[:;.-]*\s*|certif(?:y|ied)\s*that\s*/i);
  if (!reader.out.facts.name) reader.name('name', /(?:छात्र|परीक्षार्थी|विद्यार्थी)\S*\s*(?:का\s*)?नाम\s*[:;.-]*\s*|^\W*नाम\s*[:;.-]*\s*/, 0.9);
  reader.name('fatherDetails', /father\S*\s*(?:\/\s*guardian\S*\s*)?name\s*[:;.-]*\s*|पिता\s*का\s*नाम\s*[:;.-]*\s*/i);
  reader.name('motherDetails', /mother\S*\s*name\s*[:;.-]*\s*|माता\s*का\s*नाम\s*[:;.-]*\s*/i);
  reader.dob(DOB_LABEL);
  const text = reader.rows.map(r => r.text).join('\n');
  if (/\bpass(?:ed)?\b|उत्तीर्ण|division|श्रेणी/i.test(text) && !/\bfail(?:ed)?\b|अनुत्तीर्ण/i.test(text)) {
    if (/intermediate\s*exam|senior\s*(?:school|secondary)|class\s*xii|इण्टरमीडिएट\s*परीक्षा/i.test(text)) reader.set('highestEducation', 'Intermediate (12th)', 0.7);
    else if (/high\s*school\s*exam|secondary\s*school|class\s*x\b|matric|हाई\s*स्कूल\s*परीक्षा/i.test(text)) reader.set('highestEducation', 'High School (10th)', 0.7);
  }
}

function bankRules(reader: Reader): void {
  // Passbooks are filled in by a worn printer, so "Name" may be read as "Nase".
  reader.name('name', /(?:account\s*(?:holder\S*\s*)?|customer\s*|a\/c\s*(?:holder\S*\s*)?|^\W*)n[a-z]{2}e\b\s*[:;.-]*\s*|(?:account|a\/c)\s*holder\S*\s*[:;.-]*\s*|^\W*नाम\s*[:;.-]*\s*/i);
  if (!reader.out.facts.name) {
    // Some print only "MR. Mohd Aslam" under the account number.
    for (const row of reader.rows) {
      const m = row.cells[0].text.match(/^\W*(?:mrs?|ms|miss|smt|shri|sri|km|kumari)\b[.\s]*/i);
      if (!m) continue;
      const next = row.cells[1];
      const words = row.cells[0].words.flatMap((w, i) => (i === 0 ? (w.text.length > m[0].trim().length ? [tailOf(w, m[0].trim().length)] : []) : [w]))
        .concat(next && !/[:\d]/.test(next.text) && next.x0 - row.cells[0].x1 < (row.y1 - row.y0) * 5 ? next.words : []);
      const read = readName(words);
      if (!read || read.conf < LEAST_CONF) continue;
      reader.set('name', nameValue(read), read.conf);
      reader.spot('name', 'name', words, read.conf);
      break;
    }
  }
  for (const row of reader.rows) {
    const label = row.text.match(/\b(?:a\/c|acc?ou?nt)\b/i);
    if (!label || label.index === undefined || /\bopen|aadha/i.test(row.text.slice(label.index, label.index + 20))) continue;
    const from = row.cells.findIndex(c => /\b(?:a\/c|acc?ou?nt)\b/i.test(c.text));
    const words = row.cells.slice(from, from + 2).flatMap(c => c.words).filter(w => foldDigits(w.text).replace(/\D/g, '').length >= 5);
    const number = asDigits(words.map(w => w.text.replace(/[^\dA-Za-z०-९]/g, '')).join('')) ?? '';
    if (number.length < 9 || number.length > 18) {
      // A letter among the digits: the number is there, but it needs a closer look.
      const longest = words.find(w => /^\d[\dA-Za-z]{8,19}$/.test(w.text));
      if (longest) reader.spot('account', 'number', [longest], 0);
      continue;
    }
    const conf = Math.min(...words.map(w => w.conf)) / 100;
    reader.id('account', number, conf >= 0.75);
    reader.spot('account', 'number', words, conf);
    break;
  }
  reader.dob(/^\W*(?:date\s*of\s*birth|d\s?[o0]\s?b)\b\s*[:;.-]*\s*/i);
  if (!readAddressAfterRelation(reader)) readAddress(reader, /^\W*(?:customer\s*|permanent\s*)?address\b\s*[:;.-]*\s*/i);
  else if (!reader.out.facts.permanentAddress) readAddress(reader, /^\W*(?:customer\s*|permanent\s*)?address\b\s*[:;.-]*\s*/i);
}

function birthRules(reader: Reader): void {
  const fields = parseBirthCertificateOcr(reader.rows.map(r => r.text).join('\n'));
  // Values next to or under their label, read with their positions, come first.
  reader.name('name', /(?:^|[/|\s])name\s*[:;]\s*/i);
  reader.name('motherDetails', /name\s*of\s*(?:the\s*)?mother\s*[:;.,-]*\s*|mother\S*\s*name\s*[:;.-]*\s*/i);
  reader.name('fatherDetails', /name\s*of\s*(?:the\s*)?[fe]ather\s*[:;.,-]*\s*|[fe]ather\S*\s*name\s*[:;.-]*\s*/i);
  const { facts } = reader.out;
  for (const key of ['name', 'motherDetails', 'fatherDetails'] as const) {
    const value = fields[key];
    if (!facts[key] && value && nameWords(value).length && !NOT_A_NAME.test(value)) reader.set(key, value, reader.confOf(value));
  }
  if (fields.gender) reader.set('gender', fields.gender, 0.9);
  else for (const row of reader.rows.slice(0, 40)) {
    const gender = /s[eu]x|gender|लिंग|name\s*[:;]/i.test(row.text) ? readGender(row.text) : null;
    if (gender) { reader.set('gender', gender, 0.85); break; }
  }
  reader.dob(/(?:date\s*of\s*birth|जन्म\s*(?:की\s*)?(?:तिथि|तारीख))\s*[:;/.-]*\s*/i);
  if (fields.dateOfBirth) reader.setDob(fields.dateOfBirth, 0.85);
  if (!facts.dateOfBirth) {
    // Registration and issue come after the birth, so the earliest date on the paper is the birth date.
    const dated = reader.rows.flatMap(row => row.cells.flatMap(c => readDates(c.text).map(d => ({ ...d, words: c.words }))))
      .sort((a, b) => a.iso.localeCompare(b.iso));
    if (dated.length >= 2) {
      const words = dated[0].words.filter(w => /\d/.test(foldDigits(w.text)));
      const conf = Math.min(...words.map(w => w.conf)) / 100;
      reader.setDob(dated[0].iso, Math.min(0.8, conf));
      reader.spot('dateOfBirth', 'date', words, conf);
    }
  }
  // The Hindi label stands first and marks the left edge of the column.
  readAddress(reader, /(?:\S*पिता\s*का\s*स्थायी\s*\S+\s*[/|]?\s*)?permanent\s*address\s*(?:of\s*(?:the\s*)?parents?)?\W*/i);
  for (const cell of reader.rows.flatMap(r => r.cells)) {
    if (!facts.birthPlace && /place\s*of\s*birth\W*$/i.test(cell.text)) followAddress(reader, cell, [], 1, 'birthPlace');
  }
  for (const key of ['birthPlace', 'permanentAddress'] as const) {
    const value = fields[key];
    if (facts[key] || !value || ANY_LABEL.test(value) || /\b(?:of birth|certificate|parents)\b/i.test(value)) continue;
    const conf = reader.confOf(value);
    if (conf >= 0.35) reader.set(key, value, Math.min(0.8, conf + 0.15));
  }
}

const HEAD_WORD = /मुखिया|स्वयं|\b(?:self|head)\b/i;

/** Rows of the member table on a ration card. */
function rationRows(rows: Row[], source: FactSource): PersonFacts[] {
  const header = rows.findIndex(r => /सदस्य|member/i.test(r.text) && /नाम|name|आयु|age|लिंग|gender|सम्बन्ध|संबंध|relation/i.test(r.text));
  const columns = header >= 0
    ? rows[header].cells.map(c => ({
      x0: c.x0, x1: c.x1,
      kind: /पिता|पति|father|husband/i.test(c.text) ? 'parent' as const
        : /नाम|name|सदस्य|member/i.test(c.text) ? 'name' as const : 'other' as const,
    }))
    : [];
  const found: PersonFacts[] = [];
  for (const row of rows.slice(header + 1)) {
    const text = foldDigits(row.text);
    if (/मुखिया\s*(?:का|की)\s*नाम|head\s*of\s*(?:the\s*)?family|transaction/i.test(text)) continue;
    const reader = new Reader([row], source);
    const [date] = readDates(text);
    const gender = readGender(text) ?? (/(?:^|\s)F(?:\s|$)/.test(text) ? 'Female' : /(?:^|\s)M(?:\s|$)/.test(text) ? 'Male' : null);
    const age = text.match(/(?:^|\s)(\d{1,2})(?:\s*(?:वर्ष|yrs?|years?))?(?=\s|$)/g)?.map(a => Number.parseInt(a, 10)) ?? [];
    let relation = '';
    for (const cell of row.cells) {
      if (/पिता\s*का|father'?s/i.test(cell.text)) continue;
      if (HEAD_WORD.test(cell.text)) relation = KINSHIP_LABELS.head;
      else {
        const role = cell.words.length <= 3 ? matchKinshipRole(cell.text.replace(/[^A-Za-z\u0900-\u097f\s-]/g, '').trim()) : null;
        if (role) relation = KINSHIP_LABELS[role];
      }
    }
    const looksLikeMember = Boolean(date) || Boolean(relation) || (Boolean(gender) && age.length > 0);
    if (!looksLikeMember) continue;
    const cells = row.cells.filter(c => !HEAD_WORD.test(c.text) && !matchKinshipRole(c.text.trim()));
    const kindOf = (c: Cell) => columns.reduce<{ kind: string; gap: number }>((best, col) => {
      const gap = Math.max(0, Math.max(col.x0 - c.x1, c.x0 - col.x1)) + Math.abs(col.x0 - c.x0) * 0.1;
      return gap < best.gap ? { kind: col.kind, gap } : best;
    }, { kind: 'name', gap: Infinity }).kind;
    const nameCell = cells.map(c => ({ c, n: readName(c.words) })).find(({ c, n }) => n && (columns.length === 0 || kindOf(c) === 'name'));
    if (!nameCell?.n) continue;
    reader.set('name', nameValue(nameCell.n), nameCell.n.conf * 0.9);
    if (relation) reader.set('relationToHead', relation, 0.8);
    if (gender) reader.set('gender', gender, 0.85);
    if (date) reader.setDob(date.iso, date.repaired ? 0.6 : 0.8);
    else {
      const plausible = age.slice(columns.length || age.length > 1 ? 1 : 0).find(a => a >= 0 && a < 110) ?? age[age.length - 1];
      if (plausible !== undefined) reader.set('age', String(plausible), 0.6);
    }
    const tail = text.match(/[X*•]{4,}\s?(?:[X*•]{4}\s?)?(\d{4})(?!\d)/);
    if (tail) reader.out.ids.aadhaar = { tail: tail[1], ok: true };
    found.push(reader.out);
  }
  return found;
}

/** Rows of a member table that was read column by column. */
export function rowsFromTable(columns: TableColumn[], source: FactSource = 'ocr'): PersonFacts[] {
  const count = columns[0]?.cells.length ?? 0;
  const rows = Array.from({ length: count }, emptyPersonFacts);
  const put = (i: number, key: FactKey, value: string, conf: number) => { rows[i].facts[key] = { value, conf: Math.min(conf, 0.95), source }; };
  const textOf = (words: OcrWord[]) => words.map(w => w.text).join(' ');
  const lowest = (words: OcrWord[]) => Math.min(...words.map(w => w.conf)) / 100;
  let named = false;
  for (const { cells } of columns) {
    const dates = cells.map(readings => readings.map(words => ({ date: readDates(textOf(words))[0], conf: lowest(words) })).find(r => r.date));
    if (dates.filter(Boolean).length > count / 2) {
      dates.forEach((d, i) => {
        if (!d) return;
        put(i, 'dateOfBirth', d.date.iso, d.date.repaired ? 0.6 : Math.max(d.conf, 0.7));
        const age = ageFromDob(d.date.iso);
        if (age !== null) put(i, 'age', String(age), d.conf);
      });
      continue;
    }
    const tails = cells.map(readings => readings.map(words => foldDigits(textOf(words)).match(/[X*•]{4,}\s?(?:[X*•]{4}\s?)?(\d{4})(?!\d)/)?.[1]).find(Boolean));
    if (tails.some(Boolean)) { tails.forEach((tail, i) => { if (tail) rows[i].ids.aadhaar = { tail, ok: true }; }); continue; }
    const roles = cells.map(readings => {
      for (const words of readings) for (const w of words) {
        const word = w.text.replace(/[^A-Za-z\u0900-\u097f-]/g, '');
        const role = w.conf >= 55 && word.length >= 2 ? (HEAD_WORD.test(word) ? 'head' as const : matchKinshipRole(word)) : null;
        if (role) return role;
      }
      return null;
    });
    const names = cells.map(tableName);
    if (roles.some(Boolean) && names.filter(Boolean).length <= count / 2) {
      roles.forEach((role, i) => { if (role) put(i, 'relationToHead', KINSHIP_LABELS[role], 0.8); });
      continue;
    }
    const genders = cells.map(readings => readings.map(words => readGender(textOf(words))).find(Boolean));
    if (genders.filter(Boolean).length > count / 2) { genders.forEach((g, i) => { if (g) put(i, 'gender', g, 0.85); }); continue; }
    if (names.filter(Boolean).length < count / 2) continue;
    // The first column of names is the member; the next one is the father or husband.
    names.forEach((name, i) => {
      if (!name) return;
      if (!named) put(i, 'name', name.value, name.conf);
      else if (!rows[i].relative && name.conf >= 0.5) rows[i].relative = { ...name, source };
    });
    named = true;
  }
  // The head of the family is printed first.
  if (rows.length && !rows.some(r => r.facts.relationToHead?.value === KINSHIP_LABELS.head) && !rows[0].facts.relationToHead) put(0, 'relationToHead', KINSHIP_LABELS.head, 0.6);
  return rows;
}

/** The best name from several readings of one table cell: for every place, the word read best. */
function tableName(readings: OcrWord[][]): { value: string; conf: number } | null {
  const best: OcrWord[] = [];
  const words = readings.flat().filter(w => {
    const letters = w.text.replace(/[^A-Za-z\u0900-\u097f]/g, '');
    // Misread Hindi looks like short words in small letters.
    return letters.length >= 3 && w.conf >= (letters === letters.toUpperCase() || HINDI.test(letters) ? 45 : 65);
  }).sort((a, b) => b.conf - a.conf);
  for (const w of words) if (!best.some(o => Math.min(o.x1, w.x1) - Math.max(o.x0, w.x0) > 0.3 * Math.min(o.x1 - o.x0, w.x1 - w.x0))) best.push(w);
  const capitals = best.some(w => /^[A-Z]{3,}$/.test(w.text));
  const read = readName(best.filter(w => !capitals || !/^[a-z]+$/.test(w.text)).sort((a, b) => a.x0 - b.x0));
  if (!read) return null;
  const value = nameValue(read);
  // One word is seldom the whole name; it still helps to find whose row it is.
  return { value, conf: read.conf * (value.includes(' ') ? 0.95 : 0.6) };
}

function householdRules(reader: Reader, type: DocumentType): PersonFacts[] {
  if (type === 'ration_card') {
    reader.name('name', /मुखिया\s*(?:का|की)\s*नाम\s*[:;.-]*\s*|head\s*of\s*(?:the\s*)?family(?:\s*name)?\s*[:;.-]*\s*|name\s*of\s*(?:the\s*)?head\s*[:;.-]*\s*/i);
    readAddress(reader, /\baddress\b\s*[:;.-]*\s*|(?:^|\s)पता\s*[:;.-]*\s*/i);
    return rationRows(reader.rows, reader.source);
  }
  const holder = /(?:consumer|customer)\s*name\s*[:;|.-]*\s*|उपभोक्ता\s*का\s*नाम\s*[:;.-]*\s*/i;
  // A plain "Name" may belong to another shop or form on the same paper.
  if (reader.rows.some(r => holder.test(r.text))) reader.name('name', holder);
  else reader.name('name', /^\W*name\s*[:;.-]*\s*/i);
  // The paper also prints the shop's address; the one after "W/O" or "S/O" is the customer's.
  if (!readAddressAfterRelation(reader, 0.9) || !reader.out.facts.permanentAddress) readAddress(reader, /(?:consumer|customer)\s*address\S?\s*[:;.-]*\s*/i);
  if (!reader.out.facts.permanentAddress && !reader.rows.some(r => /distributor|dealer|agency/i.test(r.text))) readAddress(reader, /^\W*address\S?\s*[:;.-]*\s*/i);
  return [];
}

function genericRules(reader: Reader): void {
  reader.name('name', /^\W*(?:full\s*)?name\s*[:;.-]+\s*|^\W*(?:व्यक्ति\s*का\s*)?नाम\s*[:;.-]+\s*/i);
  reader.name('fatherDetails', /father\S*\s*name\s*[:;.-]*\s*|पिता\s*का\s*नाम\s*[:;.-]*\s*/i);
  reader.name('motherDetails', /mother\S*\s*name\s*[:;.-]*\s*|माता\s*का\s*नाम\s*[:;.-]*\s*/i);
  reader.name('spouseName', /(?:husband|spouse|wife)\S*(?:\s*name)?\s*[:;.-]+\s*|पति\s*का\s*नाम\s*[:;.-]*\s*/i);
  for (const found of valuesFor(reader.rows, /gender\s*[:;.-]*\s*|sex\s*[:;.-]+\s*|लिंग\s*[:;.-]*\s*/i)) {
    const gender = readGender(found.text);
    if (gender) { reader.set('gender', gender, 0.9); break; }
  }
  reader.dob(DOB_LABEL);
  readAddress(reader, /\baddress\b\s*[:;.-]+\s*|(?:^|\s)पता\s*[:;.-]+\s*/i);
}

/** Labels people type themselves in pasted notes. */
function typedLabels(reader: Reader): void {
  for (const found of valuesFor(reader.rows, /^\W*(?:relation(?:ship)?(?:\s*to\s*head)?|मुखिया\s*से\s*संबंध)\s*[:;-]\s*/i)) {
    const role = matchKinshipRole(found.text);
    if (role) { reader.set('relationToHead', KINSHIP_LABELS[role], 0.95); break; }
  }
  for (const [key, label] of [
    ['occupation', /^\W*(?:occupation|व्यवसाय)\s*[:;-]\s*/i], ['birthPlace', /^\W*(?:birth\s*place|place\s*of\s*birth|जन्म\s*स्थान)\s*[:;-]\s*/i],
    ['religion', /^\W*(?:religion|धर्म)\s*[:;-]\s*/i], ['caste', /^\W*(?:caste|जाति)\s*[:;-]\s*/i],
    ['languages', /^\W*(?:languages?|मातृभाषा)\s*[:;-]\s*/i], ['age', /^\W*(?:age|आयु)\s*[:;-]\s*(?=\d)/i],
  ] as Array<[FactKey, RegExp]>) {
    for (const found of valuesFor(reader.rows, label)) {
      reader.set(key, key === 'age' ? foldDigits(found.text).match(/^\d{1,3}/)?.[0] : found.text, 0.95);
      break;
    }
  }
}

// ---------------------------------------------------------------------------
// Whole documents
// ---------------------------------------------------------------------------

function maskedNumber(type: DocumentType, ids: PersonFacts['ids']): string {
  const order: Partial<Record<DocumentType, IdKind>> = {
    aadhaar: 'aadhaar', voter_id: 'epic', pan_card: 'pan', passport: 'passport', driving_licence: 'dl', bank_passbook: 'account',
  };
  const kind = order[type];
  const id = kind ? ids[kind] : Object.values(ids)[0];
  if (!id) return '';
  return maskSensitiveIdentifier(kind === 'aadhaar' ? 'aadhaarNumber' : 'voterIdNumber', `00000000${id.tail}`);
}

const STATE_NAME = /PRADESH|BIHAR|DELHI|HARYANA|PUNJAB|RAJASTHAN|GUJARAT|MAHARASHTRA|BENGAL|ODISHA|ORISSA|KERALA|KARNATAKA|TAMIL|TELANGANA|ASSAM|JHARKHAND|CHHATTISGARH|UTTARAKHAND|KASHMIR|GOA|MANIPUR|TRIPURA|NAGALAND|MIZORAM|MEGHALAYA|SIKKIM|LADAKH|CHANDIGARH/;

/** What was found says more about the side than the small print around it. */
function aadhaarSide({ out, rows }: Reader, guess: ExtractedDoc['side']): ExtractedDoc['side'] {
  const { facts } = out;
  // Both halves of the card carry the number, so two of them mean the front is here too.
  const numbers = rows.filter(r => /(?:^|\s)\d{4} \d{4} \d{4}(?:\s|$)/.test(foldDigits(r.text)) && !/VID/i.test(r.text)).length;
  const back = Boolean(facts.permanentAddress || facts.spouseName || out.relative || guess === 'back' || guess === 'both');
  const front = Boolean(facts.name || facts.dateOfBirth || numbers >= 2 && back || guess === 'front' || guess === 'both');
  return front && back ? 'both' : front ? 'front' : back ? 'back' : 'unknown';
}

const hasIdentity = (p: PersonFacts) => Boolean(
  p.facts.name || p.facts.spouseName || p.facts.fatherDetails || p.relative || Object.values(p.ids).some(id => id?.ok),
);

/** `spots`, when given, collects the places that were read with doubt. */
export function extractFromOcr(page: OcrPage, info: DocMeta, source: FactSource = 'ocr', spots?: Spot[]): ExtractedDoc {
  const { keepFullIds, ...meta } = info;
  const guess = detectDocumentType(page.text);
  const rows = buildRows(page);
  const reader = new Reader(rows, source, keepFullIds, page.width);
  let members: PersonFacts[] = [];
  let side = guess.side;
  switch (guess.type) {
    case 'aadhaar':
      aadhaarRules(reader);
      side = aadhaarSide(reader, side);
      break;
    case 'pan_card': panRules(reader); side = 'front'; break;
    case 'voter_id': voterRules(reader); break;
    case 'driving_licence': licenceRules(reader, side); break;
    case 'birth_certificate': birthRules(reader); break;
    case 'marksheet': schoolRules(reader); break;
    case 'bank_passbook': bankRules(reader); break;
    case 'ration_card':
    case 'utility_bill': members = householdRules(reader, guess.type); break;
    case 'passport': {
      const mrz = parsePassportMrz(page.text.replace(/[«]/g, '<<'), true);
      if (mrz) {
        const doc = fromParsed(mrz, info, 'mrz', page.text);
        // Printed as "KANPUR NAGAR, UTTAR PRADESH"; the coded lines do not hold it.
        const place = rows.flatMap(r => r.cells).find(c => /^[A-Z][A-Z .]+,\s?[A-Z .]+$/.test(c.text) && STATE_NAME.test(c.text));
        if (place) doc.person.facts.birthPlace = { value: place.text.replace(/\s*,\s*/g, ', '), conf: place.conf / 100, source: 'ocr' };
        return doc;
      }
      genericRules(reader);
      readCardNumber(reader, 'passport', readPassportNumber);
      break;
    }
    default: genericRules(reader);
  }
  if (source === 'text') {
    typedLabels(reader);
    if (!reader.out.facts.name) genericRules(reader);
    if (!reader.out.ids.epic) reader.id('epic', findToken(rows, readEpic)?.value ?? null);
    if (!reader.out.ids.aadhaar) readAadhaarNumber(reader);
    if (!reader.out.facts.fatherDetails && !reader.out.facts.spouseName) {
      for (const row of rows) for (const cell of row.cells) if (readRelation(reader, cell.words) !== null) break;
    }
  }
  if (!reader.out.facts.mobileNumber && guess.type !== 'utility_bill') {
    for (const row of rows) {
      if (!/mobile|phone|मोबाइल|\bmob\b|\bph\b/i.test(row.text)) continue;
      const mobile = readMobile(row.text);
      if (mobile) reader.set('mobileNumber', mobile, 0.85);
    }
  }

  // A page read upside down or badly blurred still gives letters, but no real words.
  const words = page.text.match(/[A-Za-z]{4,}|[\u0900-\u097f]{4,}/g)?.length ?? 0;
  const household = HOUSEHOLD_TYPES.has(guess.type);
  const person = reader.out;
  const readable = guess.type !== 'other' || Object.keys(person.facts).length > 0;
  const useful = household || hasIdentity(person) || (guess.type === 'driving_licence' && side === 'back')
    || (guess.type === 'bank_passbook' && (guess.confidence === 'high' || Boolean(person.ids.account)));
  const scope = !readable || !useful ? 'unclear' : household ? 'household' : 'person';

  spots?.push(...reader.spots);
  const problems: string[] = [];
  if (scope === 'unclear') problems.push(words < 4 || page.conf < 50 ? 'Photo is not clear' : 'Could not tell what this paper is');
  if (guess.also) problems.push('Two cards may be in this photo');
  if (person.ids.aadhaar && !person.ids.aadhaar.ok) problems.push('Aadhaar number was not read clearly');
  return {
    ...meta, type: guess.type, typeConfidence: guess.confidence, side, scope,
    person, rows: members, documentNumber: maskedNumber(guess.type, person.ids),
    text: redactRawOcrText(page.text), problems, readBy: source === 'text' ? 'text' : 'ocr',
  };
}

const PARSED_KEYS: FactKey[] = [
  'name', 'gender', 'dateOfBirth', 'age', 'fatherDetails', 'motherDetails', 'spouseName', 'maritalStatus',
  'permanentAddress', 'mobileNumber', 'birthPlace', 'drivingLicence',
];

function fromParsed(parsed: ParsedDocumentResult, info: DocMeta, source: 'qr' | 'mrz', text: string): ExtractedDoc {
  const { keepFullIds, ...meta } = info;
  const person = emptyPersonFacts();
  const conf = source === 'qr' ? 1 : 0.9;
  for (const key of PARSED_KEYS) {
    const value = parsed.fields[key]?.trim();
    if (value) person.facts[key] = { value, conf: key === 'maritalStatus' ? 0.6 : conf, source };
  }
  if (parsed.careOf) person.relative = { value: parsed.careOf, conf, source };
  if (parsed.documentType === 'passport') person.facts.nationality = { value: 'Indian', conf, source };
  const add = (kind: IdKind, raw: string | undefined) => {
    const value = (raw || '').replace(/[\s-]/g, '').toUpperCase();
    if (!value) return;
    person.ids[kind] = /X{4}|•/.test(value)
      ? { tail: value.slice(-4), ok: true }
      : makeId(kind, value, true, keepFullIds);
  };
  add('aadhaar', parsed.fields.aadhaarNumber);
  add('epic', parsed.fields.voterIdNumber);
  add('passport', parsed.fields.passportNumber);
  return {
    ...meta, type: parsed.documentType, typeConfidence: 'high',
    side: parsed.documentType === 'aadhaar' ? 'both' : 'front',
    scope: HOUSEHOLD_TYPES.has(parsed.documentType) ? 'household' : hasIdentity(person) ? 'person' : 'unclear',
    person, rows: [], documentNumber: maskedNumber(parsed.documentType, person.ids),
    text: redactRawOcrText(text), problems: [], readBy: source,
  };
}

/** A complete document from a QR code, or null when the code holds nothing useful. */
export async function extractFromCodes(codes: DetectedCode[], meta: DocMeta): Promise<ExtractedDoc | null> {
  for (const code of codes) {
    const raw = code.rawValue.trim();
    const parsed = await parseAadhaarSecureQr(raw, true)
      ?? parseAadhaarXmlQr(raw, true)
      ?? parseStructuredQrPayload(raw, true);
    if (parsed && (parsed.fields.name || parsed.documentNumber)) {
      return fromParsed(parsed, meta, 'qr', parsed.extractedText);
    }
  }
  return null;
}

/** Adds ID numbers held in simple barcodes (voter cards, PAN) to a document read by OCR. */
export function addCodesToDoc(doc: ExtractedDoc, codes: DetectedCode[], keepFullIds = false): ExtractedDoc {
  for (const code of codes) {
    const raw = code.rawValue.trim();
    const epic = /^[A-Z]{3}\d{7}$/i.test(raw) ? raw.toUpperCase() : null;
    const aadhaar = /^\d{12}$/.test(raw) && isValidAadhaar(raw) ? raw : null;
    if (epic) doc.person.ids.epic = makeId('epic', epic, true, keepFullIds);
    if (aadhaar) doc.person.ids.aadhaar = makeId('aadhaar', aadhaar, true, keepFullIds);
    if ((epic || aadhaar) && doc.scope === 'unclear') doc.scope = 'person';
  }
  doc.documentNumber = maskedNumber(doc.type, doc.person.ids) || doc.documentNumber;
  return doc;
}

export async function extractFromText(text: string, meta: DocMeta): Promise<ExtractedDoc> {
  const structured = await extractFromCodes([{ format: 'text', rawValue: text }], meta);
  if (structured) return structured;
  return extractFromOcr(pageFromText(text), meta, 'text');
}

// ---------------------------------------------------------------------------
// Comparing and joining several reads of the same page
// ---------------------------------------------------------------------------

const WANTED: Partial<Record<DocumentType, { front: FactKey[]; back: FactKey[] }>> = {
  aadhaar: { front: ['name', 'dateOfBirth', 'gender'], back: ['permanentAddress'] },
  pan_card: { front: ['name', 'dateOfBirth', 'fatherDetails'], back: [] },
  voter_id: { front: ['name', 'gender'], back: ['permanentAddress'] },
  driving_licence: { front: ['name', 'dateOfBirth'], back: [] },
  birth_certificate: { front: ['name', 'dateOfBirth', 'fatherDetails', 'motherDetails'], back: [] },
  marksheet: { front: ['name', 'fatherDetails'], back: [] },
  passport: { front: ['name', 'dateOfBirth'], back: [] },
  bank_passbook: { front: ['name'], back: [] },
  utility_bill: { front: ['name', 'permanentAddress'], back: [] },
};

/** True when a fast English read already gave everything this document normally holds. */
export function isComplete(doc: ExtractedDoc): boolean {
  if (doc.scope === 'unclear' || doc.typeConfidence === 'low') return false;
  if (doc.type === 'ration_card') return doc.rows.length >= 2;
  const wanted = WANTED[doc.type];
  if (!wanted) return false;
  const back = doc.side === 'back';
  if (doc.type === 'aadhaar' && back && !doc.person.facts.spouseName && !doc.person.facts.fatherDetails && !doc.person.relative) return false;
  const keys = back ? wanted.back : wanted.front;
  return keys.every(k => (doc.person.facts[k]?.conf ?? 0) >= 0.6);
}

/**
 * What the slower second pass should use, or null when it would not help.
 *
 * Bank papers, gas papers, PAN cards and licences are printed in English, so Hindi adds only time.
 */
export function secondPass(doc: ExtractedDoc, full: string): string | null {
  if (isComplete(doc)) return null;
  const { facts } = doc.person;
  switch (doc.type) {
    case 'utility_bill': return facts.name ? null : 'eng';
    // A page that only lists payments has no name to find.
    case 'bank_passbook': return facts.name || doc.person.ids.account && !/\bname\b/i.test(doc.text) ? null : 'eng';
    case 'birth_certificate': return facts.name && facts.dateOfBirth && (facts.fatherDetails || facts.motherDetails) ? null : 'eng';
    case 'pan_card': case 'driving_licence': case 'passport': return 'eng';
    default: return full;
  }
}

/** The number every card of this kind carries was not found, so a part of the card may be missing. */
export function lacksNumber(doc: ExtractedDoc): boolean {
  const { ids } = doc.person;
  switch (doc.type) {
    case 'aadhaar': return !ids.aadhaar;
    case 'voter_id': return !ids.epic;
    case 'pan_card': return !ids.pan;
    case 'driving_licence': return !ids.dl;
    case 'passport': return !ids.passport;
    default: return false;
  }
}

/** How much trustworthy information a read produced. Used to pick the better of two reads. */
export function readScore(doc: ExtractedDoc): number {
  const facts = Object.values(doc.person.facts).reduce((sum, f) => sum + (f?.conf ?? 0), 0);
  const ids = Object.values(doc.person.ids).reduce((sum, id) => sum + (id?.ok ? 2 : 0.3), 0);
  const type = { high: 3, medium: 1.5, low: 0 }[doc.typeConfidence];
  return facts + ids + type + doc.rows.length;
}

/** A longer address is better, but only by different, well-read words. */
export function addressWorth(fact: Fact): number {
  const words = new Set(fact.value.toLowerCase().match(/[\p{L}\p{M}\d/-]{4,}/gu) ?? []);
  return (words.size + (/^\W*\S*\d+\/\d/.test(fact.value) ? 3 : 0) + (readPin(fact.value) ? 2 : 0)) * fact.conf;
}

/** Keeps the best value of every fact from two reads of the same page. */
export function joinReads(a: ExtractedDoc, b: ExtractedDoc): ExtractedDoc {
  const [main, other] = readScore(a) >= readScore(b) ? [a, b] : [b, a];
  if (other.type !== main.type) return main;
  const facts = { ...main.person.facts };
  for (const [key, fact] of Object.entries(other.person.facts) as Array<[FactKey, Fact]>) {
    const have = facts[key];
    const latin = (f?: Fact) => Boolean(f) && !HINDI.test(f!.value);
    if (key === 'permanentAddress' && have && latin(have) === latin(fact)) {
      // One read may have caught fewer lines of the same address.
      if (addressWorth(fact) > addressWorth(have)) facts[key] = fact;
      continue;
    }
    if (!have || (latin(fact) && !latin(have) && fact.conf >= 0.5) || (latin(fact) === latin(have) && fact.conf > have.conf)) facts[key] = fact;
  }
  const ids = { ...other.person.ids, ...main.person.ids };
  for (const [kind, id] of Object.entries(other.person.ids) as Array<[IdKind, PersonFacts['ids'][IdKind]]>) {
    if (id?.ok && !main.person.ids[kind]?.ok) ids[kind] = id;
  }
  const hindi = [facts.name?.value, main.person.facts.name?.value, other.person.facts.name?.value]
    .find(v => v && HINDI.test(v));
  const person: PersonFacts = {
    facts, ids,
    otherName: main.person.otherName ?? other.person.otherName ?? (facts.name && !HINDI.test(facts.name.value) ? hindi : undefined),
    relative: main.person.relative ?? other.person.relative,
  };
  const scope = main.scope !== 'unclear' ? main.scope : other.scope;
  return {
    ...main, person, scope,
    side: main.side !== 'unknown' ? main.side : other.side,
    rows: main.rows.length >= other.rows.length ? main.rows : other.rows,
    documentNumber: maskedNumber(main.type, ids),
    problems: scope === main.scope && !(ids.aadhaar?.ok) === !(main.person.ids.aadhaar?.ok) ? main.problems
      : main.problems.filter(p => !/Aadhaar number|not clear|Could not tell/.test(p)),
  };
}

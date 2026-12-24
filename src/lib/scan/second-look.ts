/**
 * A closer look at the few places that were read with doubt.
 *
 * Reading a whole page again costs seconds and usually repeats the same mistake. Enlarging one
 * line and reading only that takes a few hundredths of a second, and small print that was
 * misread at page size ("19-93-1984") is often read correctly ("19-03-1984").
 */
import type { Spot } from './extract';
import { cutStrip, enlarge, type Gray } from './image-core';
import { readDates, foldDigits, readEpic, readPan, readPassportNumber, isValidAadhaar } from './validators';
import { confirmByHindi, readHonorific } from './names';
import type { ExtractedDoc, Fact, OcrLine, OcrPage, OcrWord } from './types';

/** `line` is one enlarged line; `page` is a page or card; `sparse` finds scattered words. */
export type ReadMode = 'page' | 'sparse' | 'line';
export type ReadText = (image: Gray, langs: string, mode?: ReadMode) => Promise<OcrPage>;

/** Below this a value is looked at again. */
const DOUBT: Record<Spot['kind'], number> = { name: 0.82, date: 0.85, number: 0.85, text: 0.6 };
const MOST_SPOTS = 7;
const MOST_LINES = 5;
/** Line heights to try. Different sizes make different mistakes, which is what makes a vote useful. */
const HEIGHTS = [76, 48, 60];

const IMPORTANCE = ['aadhaar', 'dateOfBirth', 'name', 'epic', 'pan', 'passport', 'account', 'fatherDetails', 'spouseName', 'motherDetails'];

export function doubtful(spots: Spot[]): Spot[] {
  const rank = (s: Spot) => { const i = IMPORTANCE.indexOf(s.key); return i < 0 ? 99 : i; };
  const best = new Map<string, Spot>();
  const lines: Spot[] = [];
  for (const s of spots) {
    if (s.kind === 'text') { if (s.conf < DOUBT.text && !lines.some(l => Math.abs(l.box.y0 - s.box.y0) < 4)) lines.push(s); continue; }
    const old = best.get(s.key);
    // The place that was read best is the real one; an empty place only counts when there is no other.
    if (!old || s.conf > old.conf) best.set(s.key, s);
  }
  return [...best.values()].filter(s => s.conf < DOUBT[s.kind]).sort((a, b) => rank(a) - rank(b)).slice(0, MOST_SPOTS).concat(lines.slice(0, MOST_LINES));
}

function distance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const row = [i];
    for (let j = 1; j <= b.length; j += 1) row[j] = Math.min(row[j - 1] + 1, prev[j] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = row;
  }
  return prev[b.length];
}

/** Hindi vowel signs count; the dot below and joiners do not, because they come and go between reads. */
const plain = (s: string) => s.normalize('NFD').replace(/\u093c/g, '').toUpperCase().replace(/[^\p{L}\p{N}\u0900-\u094d]/gu, '');

interface Reading { words: OcrWord[] }

const HINDI = /[\u0900-\u097f]/;

/** The reading closest to all the others, with a confidence that rises when they agree. */
function vote(readings: Reading[]): OcrWord[] {
  const list = readings.filter(r => r.words.length > 0);
  if (list.length === 0) return [];
  const count = list[0].words.length;
  // Same number of words everywhere: vote on each word by itself.
  const aligned = list.length > 1 && list.every(r => r.words.length === count);
  const units = aligned ? Array.from({ length: count }, (_, i) => list.map(r => [r.words[i]])) : [list.map(r => r.words)];
  return units.flatMap(options => {
    const texts = options.map(o => plain(o.map(w => w.text).join('')));
    const confs = options.map(o => Math.min(...o.map(w => w.conf)));
    let best = 0; let bestCost = Infinity;
    options.forEach((_, i) => {
      const cost = texts.reduce((sum, t, j) => sum + (i === j ? 0 : distance(texts[i], t)), 0) - confs[i] / 100;
      if (cost < bestCost) { bestCost = cost; best = i; }
    });
    const agree = texts.filter(t => t === texts[best]).length;
    const top = Math.max(...confs.filter((_, i) => texts[i] === texts[best]));
    // Two that agree are still a doubt when two others say something else, or when both were
    // unsure: a worn digit is misread the same way each time.
    const conf = agree >= 3 ? Math.max(top, 88) : agree === 2 && texts.length < 4 && top >= 60 ? Math.max(top, 80) : Math.min(top, 72);
    return options[best].map(w => ({ ...w, conf }));
  });
}

const NUMBER_OK: Partial<Record<Spot['key'], (token: string) => boolean>> = {
  aadhaar: t => isValidAadhaar(foldDigits(t).replace(/\D/g, '')),
  pan: t => Boolean(readPan(t)),
  epic: t => Boolean(readEpic(t)) || /\/\d{1,3}\/\d{1,3}\/\d{4,7}$/.test(t),
  passport: t => Boolean(readPassportNumber(t)),
  age: t => /^\d{2}$/.test(t),
  account: t => /^\d{9,18}$/.test(t.replace(/\D/g, '')),
};

function usable(spot: Spot, words: OcrWord[]): OcrWord[] {
  // A piece of the label may be caught at the left edge: "e : Mohd Aslam".
  const colon = words.findIndex(w => /^[:;]$|[:;]$/.test(w.text));
  const rest = colon >= 0 && colon <= 2 && colon < words.length - 1 ? words.slice(colon + 1) : words;
  if (spot.kind === 'date') return readDates(rest.map(w => w.text).join(' ')).length > 0 ? rest.filter(w => /\d/.test(foldDigits(w.text))) : [];
  if (spot.kind === 'number') {
    const digits = rest.filter(w => /\d/.test(foldDigits(w.text)));
    const check = NUMBER_OK[spot.key];
    return digits.length > 0 && (!check || check(digits.map(w => w.text).join(''))) ? digits : [];
  }
  if (spot.kind === 'text') return words.filter(w => /[\p{L}\p{N}]/u.test(w.text));
  return rest.filter(w => /[A-Za-z\u0900-\u097f]{2}/.test(w.text));
}

const inside = (w: OcrWord, b: Spot['box']) => {
  const x = (w.x0 + w.x1) / 2; const y = (w.y0 + w.y1) / 2;
  return x >= b.x0 && x <= b.x1 && y >= b.y0 && y <= b.y1;
};

/** A line that holds only these words, with its outline drawn again around them. */
const lineOf = (line: OcrLine, words: OcrWord[]): OcrLine => ({
  ...line, words, text: words.map(w => w.text).join(' '),
  x0: Math.min(...words.map(w => w.x0)), x1: Math.max(...words.map(w => w.x1)), y0: Math.min(...words.map(w => w.y0)), y1: Math.max(...words.map(w => w.y1)),
});

/** The page with the doubtful places replaced by what the closer look found. */
export async function lookAgain(image: Gray, page: OcrPage, spots: Spot[], read: ReadText, langs = 'eng'): Promise<{ page: OcrPage; reads: number; changed: boolean }> {
  let { lines } = page; let reads = 0; let changed = false;
  for (const spot of spots) {
    const readings: Reading[] = [];
    const before = lines.flatMap(l => l.words).filter(w => inside(w, spot.box)).sort((a, b) => a.x0 - b.x0);
    // On a curved page the box of a long line also covers parts of the lines next to it.
    if (spot.kind === 'text' && before.length > (spot.count ?? 0)) continue;
    const first = spot.conf > 0 ? usable(spot, before) : [];
    if (first.length) readings.push({ words: first });
    const inHindi = first.some(w => HINDI.test(w.text));
    for (const height of HEIGHTS) {
      const strip = cutStrip(image, spot.box, height);
      if (!strip) break;
      const seen = await read(strip.image, inHindi ? langs : 'eng', 'line');
      reads += 1;
      const words = usable(spot, seen.lines.flatMap(l => l.words).filter(w => !inHindi || HINDI.test(w.text)).map(w => ({
        ...w, text: readHonorific(w.text), x0: strip.x + w.x0 / strip.scale, x1: strip.x + w.x1 / strip.scale, y0: spot.box.y0, y1: spot.box.y1,
      })));
      if (words.length) readings.push({ words });
      const texts = readings.map(r => plain(r.words.map(w => w.text).join('')));
      // Two readings that agree settle it.
      if (texts.some((t, i) => texts.indexOf(t) !== i)) break;
    }
    const best = vote(readings);
    if (best.length === 0) continue;
    const mean = best.reduce((sum, w) => sum + w.conf, 0) / best.length;
    if (spot.kind === 'text' && mean <= spot.conf * 100) continue;
    changed = true;
    const y = { y0: spot.box.y0, y1: spot.box.y1 };
    const line: OcrLine = {
      words: best.map(w => ({ ...w, ...y })), text: best.map(w => w.text).join(' '), conf: Math.min(...best.map(w => w.conf)),
      x0: Math.min(...best.map(w => w.x0)), x1: Math.max(...best.map(w => w.x1)), ...y,
    };
    const replaced = new Set(before.filter(w => spot.kind === 'name' || spot.kind === 'text' || /\d/.test(foldDigits(w.text))));
    lines = [...lines.flatMap(l => {
      if (!l.words.some(w => replaced.has(w))) return [l];
      // What stood left and right of the replaced words are separate pieces now.
      const pieces: OcrWord[][] = [[]];
      for (const w of l.words) { if (replaced.has(w)) pieces.push([]); else pieces[pieces.length - 1].push(w); }
      return pieces.filter(p => p.length > 0).map(p => lineOf(l, p));
    }), line];
  }
  return { page: { ...page, lines, text: lines.map(l => l.text).join('\n') }, reads, changed };
}

/** "Naseema" read as "Nascema": the reader is sure of it, but the letters hardly occur in names. */
const ODD_SPELLING = /[aeioun]c(?:e|a)|cc/i;

/**
 * Aadhaar and voter cards print each name in Hindi on the line above the English one. When the
 * English spelling looks doubtful, that line decides.
 */
export async function askHindiLine(image: Gray, doc: ExtractedDoc, spots: Spot[], read: ReadText, langs: string): Promise<number> {
  if (langs === 'eng' || doc.type !== 'aadhaar' && doc.type !== 'voter_id') return 0;
  const { person } = doc;
  const targets: Array<{ keys: Spot['key'][]; fact?: Fact }> = [
    { keys: ['name'], fact: person.facts.name },
    { keys: ['fatherDetails', 'spouseName'], fact: person.relative ?? person.facts.fatherDetails ?? person.facts.spouseName },
  ];
  let reads = 0;
  for (const { keys, fact } of targets) {
    if (!fact || /[\u0900-\u097f]/.test(fact.value) || !ODD_SPELLING.test(fact.value) && fact.conf >= DOUBT.name) continue;
    const at = spots.filter(s => keys.includes(s.key) && s.conf > 0).sort((a, b) => b.conf - a.conf)[0]?.box;
    if (!at) continue;
    const h = at.y1 - at.y0;
    const above = { x0: Math.max(0, at.x0 - h * 0.6), x1: Math.min(image.width, at.x1 + h * 2), y0: Math.max(0, at.y0 - h * 1.75), y1: at.y0 - h * 0.3 };
    for (const height of [60, 76]) {
      const strip = cutStrip(image, above, height);
      if (!strip) break;
      const seen = await read(strip.image, langs, 'line');
      reads += 1;
      const hindi = seen.lines.flatMap(l => l.words).filter(w => /[\u0900-\u097f]/.test(w.text)).map(w => w.text.replace(/[^\u0900-\u097f]/g, '')).filter(Boolean);
      const proof = confirmByHindi(fact.value, hindi.join(' '));
      if (!proof) continue;
      fact.value = proof.name;
      fact.conf = Math.max(fact.conf, 0.88);
      break;
    }
    // A spelling this odd is worth a look by the user when nothing confirmed it.
    if (ODD_SPELLING.test(fact.value)) fact.conf = Math.min(fact.conf, 0.7);
  }
  return reads;
}

/** One part of the picture read by itself, enlarged when the print is small. Places are given on the whole picture. */
export async function readPart(image: Gray, box: Spot['box'], read: ReadText, langs: string, mode: ReadMode, scale = 1): Promise<OcrPage> {
  const cut = {
    x0: Math.max(0, Math.floor(box.x0)), x1: Math.min(image.width, Math.ceil(box.x1)),
    y0: Math.max(0, Math.floor(box.y0)), y1: Math.min(image.height, Math.ceil(box.y1)),
  };
  const edge = 14;
  const part = await read(enlarge(image, cut, scale, edge), langs, mode);
  const x = (v: number) => cut.x0 + (v - edge) / scale; const y = (v: number) => cut.y0 + (v - edge) / scale;
  const move = <T extends { x0: number; x1: number; y0: number; y1: number }>(b: T): T => ({ ...b, x0: x(b.x0), x1: x(b.x1), y0: y(b.y0), y1: y(b.y1) });
  return { ...part, width: image.width, height: image.height, lines: part.lines.map(l => ({ ...move(l), words: l.words.map(move) })) };
}

/** From the first label to the registration number: the part of a birth certificate that holds the values. */
const FIRST_LABEL = /(?:^|[/|\s])name\s*[:;]|\bsex\b|date\s*of\s*birth/i;
const LAST_LABEL = /registration\s*(?:number|no)\b|date\s*of\s*registration/i;
const GOOD_HEIGHT = 26;
const LEAST_BODY = 6;

/**
 * The values of a birth certificate are small print, and hospitals often fill them in in Hindi.
 * One look at only that part, enlarged and with both languages, settles most of them.
 */
export async function readValues(image: Gray, page: OcrPage, read: ReadText, langs: string): Promise<OcrPage | null> {
  const lines = [...page.lines].sort((a, b) => a.y0 - b.y0);
  const first = lines.find(l => FIRST_LABEL.test(l.text));
  const last = first && lines.filter(l => l.y0 > first.y1 && LAST_LABEL.test(l.text)).pop();
  if (!first) return null;
  const heights = lines.filter(l => l.conf >= 60).map(l => l.y1 - l.y0).sort((a, b) => a - b);
  const em = heights[heights.length >> 1] || first.y1 - first.y0;
  const top = first.y0 - em; const bottom = last ? last.y0 - em * 0.2 : Math.min(image.height, first.y1 + em * 40);
  if (bottom - top < em * LEAST_BODY) return null;
  const scale = Math.min(2, Math.max(1, GOOD_HEIGHT / em));
  const body = await readPart(image, { x0: 0, x1: image.width, y0: top, y1: bottom }, read, langs, 'page', scale);
  const outside = lines.filter(l => (l.y0 + l.y1) / 2 < top || (l.y0 + l.y1) / 2 > bottom);
  const all = [...outside, ...body.lines].sort((a, b) => a.y0 - b.y0);
  return { ...page, lines: all, text: all.map(l => l.text).join('\n'), langs };
}

/** Words read this well are not read a second time in the slower Hindi + English pass. */
export const GOOD_WORD = 82;

/** Whites out what was read well, so the second pass spends its time on the rest. */
export function hideGoodWords(image: Gray, page: OcrPage): Gray {
  const data = new Uint8ClampedArray(image.data);
  for (const w of page.lines.flatMap(l => l.words)) {
    if (w.conf < GOOD_WORD || w.text.replace(/[^A-Za-z0-9]/g, '').length < 3) continue;
    const x0 = Math.max(0, Math.floor(w.x0) - 1); const x1 = Math.min(image.width, Math.ceil(w.x1) + 1);
    for (let y = Math.max(0, Math.floor(w.y0) - 1); y < Math.min(image.height, Math.ceil(w.y1) + 1); y += 1) data.fill(245, y * image.width + x0, y * image.width + x1);
  }
  return { width: image.width, height: image.height, data };
}

/** Joins two reads of one page: for every place, the words that were read with more certainty. */
export function mergePages(a: OcrPage, b: OcrPage): OcrPage {
  const touch = (p: OcrWord, q: OcrWord) => {
    const w = Math.min(p.x1, q.x1) - Math.max(p.x0, q.x0); const h = Math.min(p.y1, q.y1) - Math.max(p.y0, q.y0);
    return w > 0 && h > 0 && w * h > 0.3 * Math.min((p.x1 - p.x0) * (p.y1 - p.y0), (q.x1 - q.x0) * (q.y1 - q.y0));
  };
  const weight = (w: OcrWord) => w.conf * (w.text.length > 1 ? 1 : 0.6);
  const others = b.lines.flatMap(l => l.words); const mine = a.lines.flatMap(l => l.words);
  const lost = new Set<OcrWord>(); const dropped = new Set<OcrWord>();
  for (const w of mine) for (const o of others) if (touch(w, o)) (weight(o) > weight(w) + 8 ? lost.add(w) : dropped.add(o));
  // Keep a word of the second read only when nothing better stands in the same place.
  const lines = [
    ...a.lines.map(l => ({ ...l, words: l.words.filter(w => !lost.has(w)) })),
    ...b.lines.map(l => ({ ...l, words: l.words.filter(w => !dropped.has(w)) })),
  ].filter(l => l.words.length > 0).map(l => lineOf(l, l.words)).sort((p, q) => p.y0 - q.y0);
  const letters = lines.flatMap(l => l.words).filter(w => /[\p{L}\p{N}]/u.test(w.text));
  const total = letters.reduce((sum, w) => sum + w.text.length, 0);
  return { ...a, lines, text: lines.map(l => l.text).join('\n'), conf: total ? letters.reduce((s, w) => s + w.conf * w.text.length, 0) / total : 0, langs: b.langs };
}

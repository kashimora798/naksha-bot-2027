/**
 * Name matching across spelling, OCR slips and script (Mohd Rashid / मोहम्मद राशिद / MOHAMMAD RASHEED).
 */

const HONORIFICS = new Set([
  'shri', 'sri', 'shree', 'smt', 'mr', 'mrs', 'ms', 'miss', 'dr', 'km', 'late', 'prof', 'haji',
  'श्री', 'श्रीमती', 'कु', 'स्व', 'डॉ', 'सुश्री', 'हाजी',
]);

const MOHAMMAD = /^(?:mohd|mohammad|mohammed|mohamad|mohamed|muhammad|muhammed|mohammd|mohmd|md|mohd\.)$/;
const MOHAMMAD_HI = /^(?:मो|मौ|मोह|मोहम्मद|मुहम्मद|मोहमद|मोहब्मद|मोहम्मंद)$/;

const HI_CONSONANT: Record<string, string> = {
  क: 'k', ख: 'k', ग: 'g', घ: 'g', ङ: 'n', च: 'ch', छ: 'ch', ज: 'j', झ: 'j', ञ: 'n', ट: 't', ठ: 't',
  ड: 'd', ढ: 'd', ण: 'n', त: 't', थ: 't', द: 'd', ध: 'd', न: 'n', प: 'p', फ: 'f', ब: 'b', भ: 'b',
  म: 'm', य: 'y', र: 'r', ल: 'l', व: 'v', श: 's', ष: 's', स: 's', ह: 'h', ळ: 'l',
};
const HI_VOWEL: Record<string, string> = {
  अ: 'a', आ: 'a', इ: 'i', ई: 'i', उ: 'u', ऊ: 'u', ए: 'e', ऐ: 'e', ओ: 'o', औ: 'o', ऋ: 'ri',
};
const HI_MATRA: Record<string, string> = {
  'ा': 'a', 'ि': 'i', 'ी': 'i', 'ु': 'u', 'ू': 'u', 'े': 'e', 'ै': 'e', 'ो': 'o', 'ौ': 'o', 'ृ': 'ri', 'ॉ': 'o', 'ॅ': 'e',
};

function hindiToLatin(word: string): string {
  const chars = [...word.normalize('NFD').replace(/\u093c/g, '').replace(/सिंह$/, 'सिंग')];
  let out = '';
  for (let i = 0; i < chars.length; i += 1) {
    const c = chars[i];
    if (HI_CONSONANT[c]) {
      out += HI_CONSONANT[c];
      const next = chars[i + 1];
      // A bare consonant carries "a", but not at the end of a word.
      if (next && !HI_MATRA[next] && next !== '्') out += 'a';
      // ... except after a joined letter: "मौर्य" is Maurya, "चन्द्र" is Chandra.
      if (!next && chars[i - 1] === '्' && /[यरणव]/.test(c)) out += 'a';
    } else if (HI_VOWEL[c]) out += HI_VOWEL[c];
    else if (HI_MATRA[c]) out += HI_MATRA[c];
    else if (c === 'ं' || c === 'ँ') out += 'n';
  }
  return out;
}

const isHindi = (s: string) => /[\u0900-\u097f]/.test(s);

/** Sound of a word in a small Latin alphabet, the same for either script. */
function soundOf(word: string): string {
  const raw = isHindi(word) ? hindiToLatin(word) : word;
  return raw
    .replace(/0/g, 'o').replace(/1/g, 'i').replace(/5/g, 's').replace(/8/g, 'b')
    .replace(/[^a-z]/g, '')
    .replace(/ph/g, 'f').replace(/ck/g, 'k').replace(/q/g, 'k').replace(/x/g, 'ks')
    .replace(/w/g, 'v').replace(/z/g, 'j').replace(/c(?!h)/g, 'k').replace(/ch/g, 'c')
    .replace(/([bcdfgjkpst])h/g, '$1').replace(/iya/g, 'ia')
    .replace(/ee|ii|ea|ie/g, 'i').replace(/oo|uu/g, 'u').replace(/y$/g, 'i').replace(/ay|ai|ei/g, 'e').replace(/au|ow/g, 'o')
    .replace(/(.)\1+/g, '$1');
}

const skeletonOf = (sound: string) => sound.replace(/(?!^)[aeiou]/g, '');

function distance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const row = [i];
    for (let j = 1; j <= b.length; j += 1) {
      row[j] = Math.min(row[j - 1] + 1, prev[j] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = row;
  }
  return prev[b.length];
}

const ratio = (a: string, b: string) => 1 - distance(a, b) / Math.max(a.length, b.length, 1);

/** The reader often takes a small "e" for "c": "Nafees" becomes "Nafces". */
const withoutSlips = (word: string) => word.replace(/c(?=e)/g, 'e');

function wordSimilarity(a: string, b: string): number {
  const score = similarity(a, b);
  const x = withoutSlips(a); const y = withoutSlips(b);
  return score < 0.95 && (x !== a || y !== b) ? Math.max(score, similarity(x, y) * 0.95) : score;
}

function similarity(a: string, b: string): number {
  const sa = soundOf(a); const sb = soundOf(b);
  if (!sa || !sb) return 0;
  if (sa === sb) return 1;
  const full = ratio(sa, sb);
  const ka = skeletonOf(sa); const kb = skeletonOf(sb);
  let score = full * 0.95;
  if (ka === kb && ka.length >= 2) score = Math.max(score, 0.72 + 0.28 * full);
  // A final "a" often separates a woman's name from a man's (Zahid / Zahida, Shakil / Shakila).
  if (!isHindi(a) && !isHindi(b) && /a$/.test(sa) !== /a$/.test(sb)) score *= 0.82;
  return score;
}

/** Kumar / Kumari, Dev / Devi, Zahid / Zahida: the ending often tells a brother from a sister. */
function onlyEndingDiffers(a: string, b: string): boolean {
  const [short, long] = [soundOf(a), soundOf(b)].sort((x, y) => x.length - y.length);
  return short.length >= 3 && long.length === short.length + 1 && long.startsWith(short)
    // Hindi does not write a final "a" that is hardly spoken: श्रीवास्तव is Srivastava.
    && (isHindi(a) || isHindi(b) ? /i$/ : /[ai]$/).test(long);
}
/** Close, but not enough to join two papers by name and parents alone. */
const CLOSE_ONLY = 0.85;

/** "मो." (Mohammad) is often read as "भो", which is no name. */
export const readHonorific = (word: string): string => word.replace(/^[भम]ो[.,:]?$/, 'मो.');

export function nameWords(raw: string | undefined): string[] {
  return String(raw || '')
    .toLowerCase()
    .replace(/\(sample\)|\bunnamed member\b/g, ' ')
    .replace(/[^a-z0-9\u0900-\u097f\s.]/g, ' ')
    .split(/[\s.]+/)
    .filter(w => w && !HONORIFICS.has(w))
    .map(w => (MOHAMMAD.test(w) || MOHAMMAD_HI.test(w) ? 'mohd' : w))
    .filter(w => w.length >= 2);
}

function compareOne(a: string, b: string): number {
  const wa = nameWords(a); const wb = nameWords(b);
  if (wa.length === 0 || wb.length === 0) return -1;
  // "Mohd" alone never identifies anyone.
  const ga = wa.filter(w => w !== 'mohd'); const gb = wb.filter(w => w !== 'mohd');
  if (ga.length === 0 || gb.length === 0) return -1;
  if (ga.length === gb.length && ga.some((w, i) => onlyEndingDiffers(w, gb[i]))) {
    return Math.min(CLOSE_ONLY, ...ga.map((w, i) => (onlyEndingDiffers(w, gb[i]) ? CLOSE_ONLY : wordSimilarity(w, gb[i]))));
  }
  const first = wordSimilarity(ga[0], gb[0]);
  if (ga.length === 1 && gb.length === 1) {
    return (wa.includes('mohd') === wb.includes('mohd')) ? first : first * 0.95;
  }
  if (first < 0.72) {
    // "Sita Devi" / "Devi Sita": same words in another order.
    if (ga.length === gb.length && [...ga].every(x => gb.some(y => wordSimilarity(x, y) >= 0.9))) return 0.9;
    return first * 0.7;
  }
  const [short, long] = ga.length <= gb.length ? [ga, gb] : [gb, ga];
  const used = new Set<number>();
  let sum = 0; let worst = 1;
  for (const word of short) {
    let best = 0; let at = -1;
    long.forEach((other, i) => {
      const s = used.has(i) ? 0 : wordSimilarity(word, other);
      if (s > best) { best = s; at = i; }
    });
    if (at >= 0) used.add(at);
    sum += best; worst = Math.min(worst, best);
  }
  const avg = sum / short.length;
  // Any word that clearly differs means a different person ("Rahul Sharma" / "Rohit Sharma").
  if (worst < 0.7) return Math.min(avg, worst) * 0.85;
  // One card may leave out a surname: close, but not proof.
  return short.length === long.length ? avg : avg * 0.88;
}

/**
 * -1 = cannot tell, 0–1 otherwise. A name written "रामुआ / Ramua" matches on either half.
 */
export function compareNames(a: string | undefined, b: string | undefined): number {
  const split = (s: string | undefined) => String(s || '').split(/[/|]/).map(p => p.trim()).filter(Boolean);
  let best = -1;
  for (const x of split(a)) for (const y of split(b)) best = Math.max(best, compareOne(x, y));
  return best;
}

/** Letters that people swap when they spell one name: Rahman / Rehman, Usman / Osman, Vikas / Bikas. */
const SAME_LETTER = new Set(['ae', 'ei', 'ou', 'bv', 'js', 'gk', 'dt']);
const swapped = (x: string, y: string) => x.length === y.length && [...x].some((c, i) => c !== y[i] && !SAME_LETTER.has([c, y[i]].sort().join('')));

/**
 * Hasan / Husain, Rohan / Rehan, Arham / Arhan: they sound alike but are other names. Parents often
 * choose such names for brothers, sisters and twins. Only useful for names that were read clearly.
 */
export function isOtherName(a: string | undefined, b: string | undefined): boolean {
  const [wa, wb] = [a, b].map(n => nameWords(n).filter(w => w !== 'mohd').map(soundOf));
  if (wa.length !== wb.length) return false;
  return wa.some((x, i) => {
    const [kx, ky] = [skeletonOf(x), skeletonOf(wb[i])];
    return kx === ky ? swapped(x.replace(/[^aeiou]/g, ''), wb[i].replace(/[^aeiou]/g, '')) : swapped(kx, ky);
  });
}

/** Letters that a reader mixes up in small or worn print. */
const LOOK_ALIKE: Record<string, string> = {
  c: 'eo', e: 'co', o: 'eac', a: 'os', s: 'a', i: 'lt', l: 'it', t: 'fli', f: 't', n: 'mru', m: 'n', u: 'nv', v: 'uy', y: 'v',
  h: 'bn', b: 'h', r: 'n', q: 'g', g: 'q', k: 'h', d: 'l',
};

/**
 * Many cards print a name in Hindi and in English. When the English was misread by a letter or
 * two ("Mohd Nafces"), the version that sounds like the Hindi ("नफीस") is the right one.
 * Returns null when the Hindi does not settle it.
 */
export function confirmByHindi(latin: string, hindi: string | undefined): { name: string } | null {
  if (!hindi || !isHindi(hindi)) return null;
  const words = latin.split(/\s+/).filter(Boolean); const other = hindi.split(/\s+/).filter(Boolean);
  if (words.length !== other.length) return null;
  const out: string[] = [];
  for (let i = 0; i < words.length; i += 1) {
    const [a, b] = [nameWords(words[i])[0], nameWords(other[i])[0]];
    if (a && a === b) { out.push(words[i]); continue; }
    const target = soundOf(other[i]);
    if (!target || target.length < 2) return null;
    if (soundOf(words[i].toLowerCase()) === target) { out.push(words[i]); continue; }
    const swaps = (word: string): string[] => [...word].flatMap((c, at) => [...(LOOK_ALIKE[c.toLowerCase()] ?? '')]
      .map(d => word.slice(0, at) + (c === c.toLowerCase() ? d : d.toUpperCase()) + word.slice(at + 1)));
    const fits = (word: string) => soundOf(word.toLowerCase()) === target;
    // The commonest slip first: "e" read as "c".
    const slips = swaps(words[i]).filter((s, at, all) => all.indexOf(s) === at && /c/i.test(words[i]) && s.toLowerCase() !== words[i].toLowerCase()
      && [...s].every((c, k) => c === words[i][k] || words[i][k] === 'c' && c === 'e'));
    const agrees = (word: string) => skeletonOf(soundOf(word.toLowerCase())) === skeletonOf(target) && wordSimilarity(word.toLowerCase(), other[i]) >= 0.8;
    const slip = slips.find(fits) ?? (agrees(words[i]) ? undefined : slips.find(agrees));
    if (slip) { out.push(slip); continue; }
    // "Verma" / "वर्मा", "Begum" / "बेगम": the consonants agree, so this is only another way of
    // writing it. A name that may be right is never changed.
    if (agrees(words[i])) { out.push(words[i]); continue; }
    if (skeletonOf(soundOf(words[i].toLowerCase())) === skeletonOf(target)) return null;
    const once = swaps(words[i]);
    const hits = new Set(once.filter(fits));
    if (hits.size === 0 && words[i].length >= 5) once.flatMap(swaps).filter(fits).forEach(h => hits.add(h));
    // Two corrections that sound right: the Hindi does not say which one is printed.
    if (hits.size !== 1) return null;
    out.push([...hits][0]);
  }
  return { name: out.join(' ') };
}

/** True when every word of a name that was only partly read is found in the whole name. */
export function isPartOfName(part: string | undefined, whole: string | undefined): boolean {
  const words = nameWords(part).filter(w => w.length >= 3); const full = nameWords(whole);
  if (words.length === 0 || full.length === 0) return false;
  return words.every(w => full.some(f => f === w || Math.abs(f.length - w.length) <= 1 && w.length >= 4 && (f.endsWith(w) || f.startsWith(w) || w.endsWith(f) || w.startsWith(f))
    || compareNames(w, f) >= SAME_NAME));
}

export const SAME_NAME = 0.88;
export const DIFFERENT_NAME = 0.66;

/** Number of words that carry identity, counting "Mohd" as one. */
/** First name for a small label. "Mohd", or a first name two people share, needs the next word too. */
export function shortName(name: string, everyone: string[]): string {
  const [first = '', ...rest] = name.trim().split(/\s+/);
  const same = everyone.filter(n => n.trim().split(/\s+/)[0]?.toLowerCase() === first.toLowerCase()).length > 1;
  return rest.length > 0 && (same || nameWords(first)[0] === 'mohd' || first.length <= 2) ? `${first} ${rest[0]}` : first;
}

export const nameLength = (raw: string | undefined) => nameWords(raw).length;

export const sameName = (a: string | undefined, b: string | undefined) => compareNames(a, b) >= SAME_NAME;

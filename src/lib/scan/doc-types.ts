/**
 * Decides what kind of document a page is.
 *
 * Every clue adds points to a type and the highest total wins. One stray word
 * (an "Aadhaar number of mother" label on a birth certificate, for example) can
 * never decide the type alone, which is what the old first-match rules did.
 */
import { foldDigits, readDrivingLicence, readEpic, readOldEpic, readPan } from './validators';
import type { DocSide, DocumentType } from './types';

interface Clue {
  type: DocumentType;
  points: number;
  side?: DocSide;
  /** Printed phrase, matched with a small number of misread letters allowed. */
  phrase?: string;
  pattern?: RegExp;
}

const CLUES: Clue[] = [
  // Aadhaar
  { type: 'aadhaar', points: 6, side: 'back', phrase: 'unique identification authority' },
  { type: 'aadhaar', points: 6, pattern: /printletterbarcodedata|uidai/i },
  { type: 'aadhaar', points: 5, pattern: /मेरा\s*आधार|आम\s*आदमी\s*का\s*अधिकार|aam\s*admi|आधार\s*पहचान/i },
  { type: 'aadhaar', points: 5, side: 'back', pattern: /विशिष्ट\s*पहचान/ },
  { type: 'aadhaar', points: 5, side: 'front', phrase: 'aadhaar is proof of identity' },
  { type: 'aadhaar', points: 3, pattern: /\baadha+r\b|आधार/i },
  // Printed on both sides.
  { type: 'aadhaar', points: 4, pattern: /\bVID\b/ },
  { type: 'aadhaar', points: 3, pattern: /(?:^|[^\d])(?:\d{4}|XXXX)\s(?:\d{4}|XXXX)\s\d{4}(?!\s?\d)/m },
  { type: 'aadhaar', points: 2, side: 'front', pattern: /(?:जन्म\s*तिथि|DOB|year of birth)[^\n]{0,14}\d{2}[-/]\d{2}[-/]\d{4}[^]{0,40}(?:female|male|महिला|पुरुष)/i },
  { type: 'aadhaar', points: 1, side: 'front', phrase: 'government of india' },
  // PAN
  { type: 'pan_card', points: 6, phrase: 'income tax department' },
  { type: 'pan_card', points: 6, phrase: 'permanent account number' },
  { type: 'pan_card', points: 5, pattern: /आयकर\s*विभाग|स्थायी\s*लेखा/ },
  // Voter ID
  { type: 'voter_id', points: 6, phrase: 'election commission of india' },
  { type: 'voter_id', points: 5, pattern: /निर्वाचन\s*आयोग|मतदाता\s*पहचान/ },
  { type: 'voter_id', points: 5, phrase: 'electors photo identity card' },
  { type: 'voter_id', points: 5, side: 'back', phrase: 'electoral registration officer' },
  { type: 'voter_id', points: 4, side: 'back', pattern: /निर्वाचक\s*रजिस्ट्री/ },
  { type: 'voter_id', points: 3, pattern: /\bEPIC\b|elector(?:'|’)?s\s*name|voter\s*id/i },
  // Driving licence
  { type: 'driving_licence', points: 6, pattern: /driving\s*licen[cs]e|ड्राइविंग\s*लाइसेंस/i },
  { type: 'driving_licence', points: 4, side: 'front', phrase: 'indian union' },
  { type: 'driving_licence', points: 3, side: 'front', pattern: /son\/daughter|validity\s*\((?:NT|TR)\)|organ\s*donor/i },
  { type: 'driving_licence', points: 5, side: 'back', pattern: /hazardous\s*validity|hill\s*validity|invalid\s*carriage/i },
  { type: 'driving_licence', points: 4, side: 'back', pattern: /class\s*of[^]{0,60}vehicle|badge\s*(?:no|number|issued)/i },
  // Ration card
  { type: 'ration_card', points: 7, pattern: /ration\s*card|राशन\s*कार्ड/i },
  { type: 'ration_card', points: 5, pattern: /food\s*(?:and|&)\s*civil\s*supplies|खाद्य\s*(?:एवं|तथा)\s*रसद|अंत्योदय|antyodaya|\bNFSA\b|पात्र\s*गृहस्थी/i },
  { type: 'ration_card', points: 3, pattern: /मुखिया\s*(?:का|की)\s*नाम|head\s*of\s*(?:the\s*)?family/i },
  // Birth certificate
  { type: 'birth_certificate', points: 8, phrase: 'birth certificate' },
  { type: 'birth_certificate', points: 8, phrase: 'certificate of birth' },
  { type: 'birth_certificate', points: 8, pattern: /जन्म\s*प्रमाण[\s-]*पत्र/ },
  { type: 'birth_certificate', points: 6, phrase: 'registration of births and deaths' },
  { type: 'birth_certificate', points: 4, pattern: /name\s*of\s*(?:the\s*)?mother|place\s*of\s*birth/i },
  // Passport
  { type: 'passport', points: 9, pattern: /P[<«K]IND[A-Z<«]/ },
  { type: 'passport', points: 5, pattern: /\bpassport\b|पासपोर्ट/i },
  { type: 'passport', points: 3, phrase: 'republic of india' },
  // School papers
  { type: 'marksheet', points: 6, pattern: /mark\s*sheet|marks\s*statement|statement\s*of\s*marks|अंक\s*(?:पत्र|तालिका)/i },
  { type: 'marksheet', points: 5, phrase: 'board of secondary education' },
  { type: 'marksheet', points: 5, phrase: 'high school and intermediate education' },
  { type: 'marksheet', points: 4, pattern: /माध्यमिक\s*शिक्षा\s*परिषद|\bCBSE\b|\bICSE\b|transfer\s*certificate|स्थानांतरण\s*प्रमाण/i },
  { type: 'marksheet', points: 2, pattern: /\broll\s*(?:no|number)\b|अनुक्रमांक|\buniversity\b|विश्वविद्यालय|theory|practical/i },
  // Bank passbook
  { type: 'bank_passbook', points: 5, pattern: /pass\s*book|पासबुक/i },
  { type: 'bank_passbook', points: 4, pattern: /\bIFSC?\b|\bMICR\b|\bCIF\s*(?:no|number)/i },
  { type: 'bank_passbook', points: 3, pattern: /savings?\s*(?:bank\s*)?a(?:\/c|ccount)|\bbank\s+of\b|gramin\s*bank|बैंक/i },
  { type: 'bank_passbook', points: 4, phrase: 'savings bank account' },
  { type: 'bank_passbook', points: 3, pattern: /\bbranch\s*(?:code|name|address|manager|email)\b|\b(?:overseas|national|state|gramin|union|central|canara|punjab)\s+bank\b/i },
  { type: 'bank_passbook', points: 3, pattern: /\ba(?:\/c|ccount)\s*(?:no|number|name)\b/i },
  // Pages that list payments
  { type: 'bank_passbook', points: 3, phrase: 'withdrawals' },
  { type: 'bank_passbook', points: 2, phrase: 'particulars' },
  { type: 'bank_passbook', points: 2, pattern: /\b(?:UPI|IMPS|NEFT|RTGS)\s?\//i },
  // Gas, electricity, water
  { type: 'utility_bill', points: 7, pattern: /subscription\s*voucher|\bLPG\b|\bindane\b|bharat\s*gas|hp\s*gas/i },
  { type: 'utility_bill', points: 6, pattern: /electricity\s*(?:bill|board)|water\s*bill|gas\s*(?:bill|connection)|house\s*tax|बिजली\s*(?:का\s*)?बिल|vidyut|विद्युत/i },
  { type: 'utility_bill', points: 3, pattern: /consumer\s*(?:no|number|name)|connection\s*(?:no|date)|उपभोक्ता/i },
];

/** Lowest number of edits to turn `needle` into some part of `text`. */
function fuzzyDistance(text: string, needle: string): number {
  let prev = new Uint16Array(needle.length + 1);
  let row = new Uint16Array(needle.length + 1);
  for (let j = 0; j <= needle.length; j += 1) prev[j] = j;
  let best = needle.length;
  for (let i = 1; i <= text.length; i += 1) {
    row[0] = 0;
    for (let j = 1; j <= needle.length; j += 1) {
      const cost = text.charCodeAt(i - 1) === needle.charCodeAt(j - 1) ? 0 : 1;
      row[j] = Math.min(row[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
    }
    if (row[needle.length] < best) best = row[needle.length];
    [prev, row] = [row, prev];
  }
  return best;
}

export function hasPhrase(foldedText: string, phrase: string): boolean {
  const needle = phrase.replace(/[^a-z]/g, '');
  if (foldedText.includes(needle)) return true;
  return fuzzyDistance(foldedText, needle) <= Math.floor(needle.length * 0.2);
}

export interface TypeGuess {
  type: DocumentType;
  confidence: 'high' | 'medium' | 'low';
  side: DocSide;
  points: number;
  /** A second document type that also scored high: probably two papers in one photo. */
  also?: DocumentType;
}

export function detectDocumentType(rawText: string): TypeGuess {
  const text = foldDigits(rawText || '');
  const folded = text.toLowerCase().replace(/[^a-z]/g, '').slice(0, 4000);
  const points = new Map<DocumentType, number>();
  const sides = new Map<DocumentType, Set<DocSide>>();
  const add = (type: DocumentType, value: number, side?: DocSide) => {
    points.set(type, (points.get(type) || 0) + value);
    if (side) sides.set(type, (sides.get(type) || new Set()).add(side));
  };
  for (const clue of CLUES) {
    if ((clue.pattern && clue.pattern.test(text)) || (clue.phrase && hasPhrase(folded, clue.phrase))) {
      add(clue.type, clue.points, clue.side);
    }
  }
  // Numbers with a fixed shape are clues too.
  const tokens = text.split(/[\s:|]+/);
  if (tokens.some(t => readEpic(t))) add('voter_id', 4);
  if (tokens.some(t => /^[A-Z0-9]{10}$/.test(t) && readPan(t))) add('pan_card', 4, 'front');
  if (readOldEpic(text)) add('voter_id', 4);
  if (readDrivingLicence(text)) add('driving_licence', 4);

  const ranked = [...points.entries()].sort((a, b) => b[1] - a[1]);
  const [top, second] = ranked;
  if (!top || top[1] < 2) return { type: 'other', confidence: 'low', side: 'unknown', points: top?.[1] ?? 0 };

  const seen = sides.get(top[0]) || new Set<DocSide>();
  const side: DocSide = seen.has('front') && seen.has('back') ? 'both' : seen.has('front') ? 'front' : seen.has('back') ? 'back' : 'unknown';
  const lead = top[1] - (second?.[1] ?? 0);
  return {
    type: top[0],
    confidence: top[1] >= 6 && lead >= 3 ? 'high' : top[1] >= 4 && lead >= 1 ? 'medium' : 'low',
    side,
    points: top[1],
    ...(second && second[1] >= 6 && isCard(top[0]) && isCard(second[0]) ? { also: second[0] } : {}),
  };
}

const isCard = (type: DocumentType) =>
  type === 'aadhaar' || type === 'pan_card' || type === 'voter_id' || type === 'driving_licence';

export const HOUSEHOLD_TYPES: ReadonlySet<DocumentType> = new Set<DocumentType>(['ration_card', 'utility_bill']);

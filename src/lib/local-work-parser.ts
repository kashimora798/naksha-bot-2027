import {
  organiseRawDetails,
  parseDate,
  workOptionsForRawDetails,
  type DetailSuggestion,
} from './phase-two';
import { KINSHIP_LABELS } from './family-tree';
import { isSensitiveIdField, maskSensitiveIdentifier } from './phase-two-privacy';
import { QUESTION_BY_KEY } from './questions-schema';

export interface LocalSmartFillOptions {
  /** Only unmask sensitive identifiers if explicitly authorized by policy gate. */
  sensitiveIdRetentionAuthorized?: boolean;
}

export interface LocalSmartFillResult {
  fields: Record<string, string>;
  suggestions: DetailSuggestion[];
  workOptions: string[];
  detectedLanguages: string[];
  sensitiveIdsRedacted: number;
}

export type SpeechLocale = 'hi-IN' | 'en-IN';

export interface LocalSpeechCallbacks {
  onInterim?: (transcript: string) => void;
  onFinal?: (transcript: string) => void;
  onError?: (message: string) => void;
  onEnd?: () => void;
}

export interface LocalSpeechController {
  start: () => void;
  stop: () => void;
  abort: () => void;
}

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((event: any) => void) | null;
  onerror: ((event: any) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

function getSpeechRecognitionCtor(): (new () => SpeechRecognitionLike) | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as Record<string, unknown>;
  const ctor = win.SpeechRecognition || win.webkitSpeechRecognition;
  return typeof ctor === 'function' ? (ctor as new () => SpeechRecognitionLike) : null;
}

export function isSpeechRecognitionSupported(): boolean {
  return getSpeechRecognitionCtor() !== null;
}

/**
 * Create a browser Web Speech API controller (no cloud LLM or custom server).
 * Supports Hindi (`hi-IN`) and Indian English (`en-IN`) dictation with safe teardown.
 */
export function createLocalSpeechSession(
  locale: SpeechLocale,
  callbacks: LocalSpeechCallbacks,
  continuous = true,
): LocalSpeechController | null {
  const Ctor = getSpeechRecognitionCtor();
  if (!Ctor) return null;

  const recognition = new Ctor();
  recognition.lang = locale;
  recognition.continuous = continuous;
  recognition.interimResults = true;
  recognition.maxAlternatives = 1;

  recognition.onresult = (event: any) => {
    let interim = '';
    let finalChunk = '';
    const startIdx = typeof event?.resultIndex === 'number' ? event.resultIndex : 0;
    const results = event?.results || [];
    for (let i = startIdx; i < results.length; i += 1) {
      const result = results[i];
      const text = result?.[0]?.transcript || '';
      if (result?.isFinal) finalChunk += text;
      else interim += text;
    }
    if (interim.trim()) callbacks.onInterim?.(interim.trim());
    if (finalChunk.trim()) callbacks.onFinal?.(finalChunk.trim());
  };

  recognition.onerror = (event: any) => {
    const code = String(event?.error || 'unknown');
    if (code === 'aborted') return;
    const friendly: Record<string, string> = {
      'not-allowed': 'Microphone permission was denied. Allow mic access or type notes below.',
      'service-not-allowed': 'Speech recognition is blocked by browser settings. Type notes below instead.',
      'no-speech': 'No speech detected. Speak clearly closer to the mic or type notes below.',
      network: 'Browser speech engine needs connectivity on this device. You can type notes completely offline.',
      'audio-capture': 'No microphone detected on this device.',
    };
    callbacks.onError?.(friendly[code] || `Voice input stopped (${code}). You can type notes manually.`);
  };

  recognition.onend = () => {
    callbacks.onEnd?.();
  };

  return {
    start: () => {
      try {
        recognition.start();
      } catch (err) {
        callbacks.onError?.(err instanceof Error ? err.message : 'Unable to start voice input.');
      }
    },
    stop: () => {
      try {
        recognition.stop();
      } catch {
        // Already stopped
      }
    },
    abort: () => {
      try {
        recognition.abort();
      } catch {
        // Already aborted
      }
    },
  };
}

/**
 * Normalize Hindi Devanagari numerals (`०-९`) to ASCII digits (`0-9`) so numeric
 * parsing works seamlessly for spoken or typed Hindi notes.
 */
export function normalizeHindiDigits(input: string): string {
  return input.replace(/[०-९]/g, ch => String(ch.charCodeAt(0) - 0x0966));
}

interface WorkPatternRule {
  pattern: RegExp;
  occupation: string;
  economicCategory: string;
  industry?: string;
  workerClass?: string;
  workedLastYear: 'Yes' | 'No';
  nonEconomicActivity?: string;
  confidence: 'high' | 'medium';
}

const BILINGUAL_WORK_RULES: WorkPatternRule[] = [
  {
    pattern: /\b(?:farmer|cultivator|farming|agriculture|kisan|kheti)\b|किसान|खेती|कृषक/i,
    occupation: 'Farmer',
    economicCategory: 'Worker',
    industry: 'Agriculture / cultivation',
    workerClass: 'Self-employed',
    workedLastYear: 'Yes',
    confidence: 'high',
  },
  {
    pattern: /\b(?:agricultural\s+labou?rer|farm\s+labou?r|khet\s+mazdoor)\b|कृषि\s+मजदूर|खेत\s+मजदूर/i,
    occupation: 'Private worker',
    economicCategory: 'Worker',
    industry: 'Agriculture labour',
    workerClass: 'Casual worker',
    workedLastYear: 'Yes',
    confidence: 'high',
  },
  {
    pattern: /\b(?:daily\s+wage|dihadi|mazdoor|majdoor|labou?rer|beldar|mistri|mason)\b|दिहाड़ी|मजदूर|मिस्त्री|निर्माण/i,
    occupation: 'Private worker',
    economicCategory: 'Worker',
    industry: 'Construction / daily wage',
    workerClass: 'Casual worker',
    workedLastYear: 'Yes',
    confidence: 'high',
  },
  {
    pattern: /\b(?:factory\s+worker|works?\s+(?:in|at)\s+(?:a\s+)?factory|mill\s+worker)\b|फैक्ट्री|कारखाना/i,
    occupation: 'Factory worker',
    economicCategory: 'Worker',
    industry: 'Factory / manufacturing',
    workerClass: 'Private worker',
    workedLastYear: 'Yes',
    confidence: 'high',
  },
  {
    pattern: /\b(?:govt|government|sarkari)\s*(?:job|employee|service|teacher|clerk|officer|naukri)\b|सरकारी\s+(?:नौकरी|कर्मचारी|अध्यापक|शिक्षक)/i,
    occupation: 'Salaried employee',
    economicCategory: 'Worker',
    industry: 'Government / public service',
    workerClass: 'Regular employee',
    workedLastYear: 'Yes',
    confidence: 'high',
  },
  {
    pattern: /\b(?:teacher|master|shikshak|adhyapak|professor|tutor)\b|शिक्षक|अध्यापक|टीचर/i,
    occupation: 'Salaried employee',
    economicCategory: 'Worker',
    industry: 'Education services',
    workerClass: 'Regular employee',
    workedLastYear: 'Yes',
    confidence: 'high',
  },
  {
    pattern: /\b(?:shopkeeper|shop\s*owner|kirana|dukandar|dukaan|business|vyapar|trader|tailor|darji|barber|carpenter|badhai)\b|दुकान|किराना|व्यापार|दर्जी|सिलाई|बढ़ई|अपना\s+काम/i,
    occupation: 'Self-employed',
    economicCategory: 'Worker',
    industry: 'Retail trade / self-owned service',
    workerClass: 'Self-employed',
    workedLastYear: 'Yes',
    confidence: 'high',
  },
  {
    pattern: /\b(?:driver|auto\s*driver|tempo|e-?rickshaw|cab|taxi)\b|ड्राइवर|ऑटो\s+चलाते|रिक्शा/i,
    occupation: 'Self-employed',
    economicCategory: 'Worker',
    industry: 'Transport services',
    workerClass: 'Self-employed',
    workedLastYear: 'Yes',
    confidence: 'high',
  },
  {
    pattern: /\b(?:private\s+(?:worker|employee|job|naukri|sector)|salaried|office\s+job)\b|प्राइवेट\s+(?:नौकरी|काम|कर्मचारी)/i,
    occupation: 'Private worker',
    economicCategory: 'Worker',
    industry: 'Private sector service',
    workerClass: 'Private worker',
    workedLastYear: 'Yes',
    confidence: 'high',
  },
  {
    pattern: /\b(?:homemaker|housewife|grihini|household\s+duties)\b|गृहिणी|गृहणी|घर\s+का\s+काम|घरेलू\s+कार्य/i,
    occupation: 'Homemaker',
    economicCategory: 'Non-worker',
    workerClass: 'Not applicable',
    workedLastYear: 'No',
    nonEconomicActivity: 'Household duties',
    confidence: 'high',
  },
  {
    pattern: /\b(?:student|studying|school\s+going|college\s+student|padhai)\b|छात्र|छात्रा|विद्यार्थी|पढ़ाई|स्कूल\s+जाता|स्कूल\s+जाती/i,
    occupation: 'Student',
    economicCategory: 'Non-worker',
    workerClass: 'Not applicable',
    workedLastYear: 'No',
    nonEconomicActivity: 'Student',
    confidence: 'high',
  },
  {
    pattern: /\b(?:retired|pensioner|pension)\b|सेवानिवृत्त|पेंशनभोगी|पेंशन/i,
    occupation: 'Not working',
    economicCategory: 'Non-worker',
    workerClass: 'Not applicable',
    workedLastYear: 'No',
    nonEconomicActivity: 'Pensioner',
    confidence: 'high',
  },
  {
    pattern: /\b(?:unemployed|not\s+working|jobless|dependent|infant|toddler|baby)\b|बेरोजगार|काम\s+नहीं\s+करते|आश्रित|छोटा\s+बच्चा|शिशु/i,
    occupation: 'Not working',
    economicCategory: 'Non-worker',
    workerClass: 'Not applicable',
    workedLastYear: 'No',
    nonEconomicActivity: 'Dependent',
    confidence: 'medium',
  },
];

const COMMUTE_MODES: Array<{ pattern: RegExp; label: string }> = [
  { pattern: /\b(?:no\s+travel|work\s+from\s+home|wfh|at\s+home)\b|कोई\s+यात्रा\s+नहीं|घर\s+से\s+काम/i, label: 'No travel' },
  { pattern: /\b(?:walk|walking|on\s+foot|paidal)\b|पैदल/i, label: 'On foot' },
  { pattern: /\b(?:bicycle|cycle|saikil)\b|साइकिल/i, label: 'Bicycle' },
  { pattern: /\b(?:bike|motorcycle|scooter|scooty|moped|two-?wheeler)\b|बाइक|मोटरसाइकिल|स्कूटर|स्कूटी/i, label: 'Two-wheeler' },
  { pattern: /\b(?:train|metro|local\s+train)\b|ट्रेन|मेट्रो|रेल/i, label: 'Train / Metro' },
  { pattern: /\b(?:bus|roadways)\b|बस/i, label: 'Bus' },
  { pattern: /\b(?:auto|tempo|taxi|cab|e-?rickshaw|rickshaw)\b|ऑटो|टेम्पो|टैक्सी|रिक्शा/i, label: 'Auto / Tempo / Taxi' },
  { pattern: /\b(?:car|jeep|van)\b|कार|जीप|वैन/i, label: 'Car / Jeep / Van' },
];

const RELATION_PATTERNS: Array<{ pattern: RegExp; value: string; inferredGender?: 'Male' | 'Female' }> = [
  { pattern: /\b(?:head\s+of\s+(?:the\s+)?(?:household|family)|mukhiya|mukhya)\b|मुखिया/i, value: KINSHIP_LABELS.head },
  { pattern: /\b(?:daughter[- ]in[- ]law|bahu|putravadhu)\b|बहू|पुत्रवधू/i, value: KINSHIP_LABELS.daughter_in_law, inferredGender: 'Female' },
  { pattern: /\b(?:son[- ]in[- ]law|damad|jamai)\b|दामाद|जमाई/i, value: KINSHIP_LABELS.son_in_law, inferredGender: 'Male' },
  { pattern: /\b(?:father[- ]in[- ]law|sasur)\b|ससुर/i, value: KINSHIP_LABELS.father_in_law, inferredGender: 'Male' },
  { pattern: /\b(?:mother[- ]in[- ]law|saas)\b|सास/i, value: KINSHIP_LABELS.mother_in_law, inferredGender: 'Female' },
  { pattern: /\b(?:grandson|pota|nati)\b|पोता|नाती/i, value: KINSHIP_LABELS.grandson, inferredGender: 'Male' },
  { pattern: /\b(?:granddaughter|poti|potri|natin)\b|पोती|पोत्री|नातिन/i, value: KINSHIP_LABELS.granddaughter, inferredGender: 'Female' },
  { pattern: /\b(?:grandfather|dada|nana)\b|दादा|नाना/i, value: KINSHIP_LABELS.grandfather, inferredGender: 'Male' },
  { pattern: /\b(?:grandmother|dadi|nani)\b|दादी|नानी/i, value: KINSHIP_LABELS.grandmother, inferredGender: 'Female' },
  { pattern: /\b(?:wife|patni|biwi)\b|पत्नी/i, value: KINSHIP_LABELS.spouse, inferredGender: 'Female' },
  { pattern: /\b(?:husband|pati)\b|पति/i, value: KINSHIP_LABELS.spouse, inferredGender: 'Male' },
  { pattern: /\b(?:son|beta|putra)\b|बेटा|पुत्र/i, value: KINSHIP_LABELS.son, inferredGender: 'Male' },
  { pattern: /\b(?:daughter|beti|putri)\b|बेटी|पुत्री/i, value: KINSHIP_LABELS.daughter, inferredGender: 'Female' },
  { pattern: /\b(?:father|pita|pitaji)\b|पिता/i, value: KINSHIP_LABELS.father, inferredGender: 'Male' },
  { pattern: /\b(?:mother|mata|mataji)\b|माता/i, value: KINSHIP_LABELS.mother, inferredGender: 'Female' },
  { pattern: /\b(?:brother|bhai)\b|भाई/i, value: KINSHIP_LABELS.brother, inferredGender: 'Male' },
  { pattern: /\b(?:sister|bahan|behen)\b|बहन/i, value: KINSHIP_LABELS.sister, inferredGender: 'Female' },
];

/**
 * Deterministic, on-device bilingual parser (Hindi + English + Hinglish) covering
 * Q1–Q40 fields from raw text or Web Speech dictation. Always produces reviewable
 * suggestions and redacts sensitive identifiers unless retention is explicitly enabled.
 */
export function parseLocalWorkAndDetails(
  rawInput: string,
  options: LocalSmartFillOptions = {},
): LocalSmartFillResult {
  const normalized = normalizeHindiDigits(rawInput || '').trim();
  const base = organiseRawDetails(normalized);
  const fields: Record<string, string> = { ...base.fields };
  const suggestionMap = new Map<string, DetailSuggestion>(
    base.suggestions.map(s => [s.key, s]),
  );

  const setField = (
    key: string,
    value: string,
    confidence: DetailSuggestion['confidence'] = 'medium',
    overwrite = false,
  ) => {
    const trimmed = value.trim();
    if (!trimmed) return;
    if (fields[key] && !overwrite) return;
    fields[key] = trimmed;
    const q = QUESTION_BY_KEY[key];
    const label = q ? `${q.qCode} · ${q.english}` : key;
    suggestionMap.set(key, { key, label, value: trimmed, confidence });
  };

  // Enrich existing suggestion labels with Q-codes
  for (const [key, item] of suggestionMap.entries()) {
    const q = QUESTION_BY_KEY[key];
    if (q && !item.label.startsWith(q.qCode)) {
      suggestionMap.set(key, { ...item, label: `${q.qCode} · ${q.english}` });
    }
  }

  // 1. Hindi / spoken name patterns ("मेरा नाम रामुआ है", "नाम सीता देवी")
  if (!fields.name) {
    const hindiName = normalized.match(
      /(?:मेरा\s+नाम|व्यक्ति\s+का\s+नाम|नाम)\s*[:\-]?\s*([^\n\r,।]+?)(?:\s+(?:है|हैं|उम्र|आयु|वर्ष|साल|काम)|[,\n\r।]|$)/i,
    );
    if (hindiName?.[1]?.trim()) {
      setField('name', hindiName[1].trim(), 'high');
    }
  }

  // 2. Bilingual relation & gender inference
  for (const rule of RELATION_PATTERNS) {
    if (rule.pattern.test(normalized)) {
      setField('relationToHead', rule.value, 'high');
      if (rule.inferredGender && !fields.gender) {
        setField('gender', rule.inferredGender, 'medium');
      }
      break;
    }
  }
  if (!fields.gender) {
    if (/\b(?:transgender|tgp|third\s+gender)\b|ट्रांसजेंडर/i.test(normalized)) {
      setField('gender', 'Other', 'high');
    } else if (/\b(?:she|her|female|woman|girl|lady|mahila|aurat)\b|महिला|स्त्री|लड़की/i.test(normalized)) {
      setField('gender', 'Female', 'medium');
    } else if (/\b(?:he|his|male|man|boy|purush)\b|पुरुष|लड़का/i.test(normalized)) {
      setField('gender', 'Male', 'medium');
    }
  }

  // 3. Age & infant (<1 yr -> 0) + DOB
  if (!fields.dateOfBirth) {
    const parsed = parseDate(normalized);
    if (parsed) setField('dateOfBirth', parsed, 'high');
  }
  if (!fields.age) {
    const infantMatch = normalized.match(/\b(\d{1,2})\s*(?:months?|mahine|mahina)\b|(\d{1,2})\s*महीने|शिशु|नवजात/i);
    if (infantMatch) {
      const months = Number.parseInt(infantMatch[1] || infantMatch[2] || '0', 10);
      if (months < 12) {
        setField('age', '0', 'high');
      }
    }
  }
  if (!fields.age) {
    const hindiAge = normalized.match(/(?:उम्र|आयु)\s*[:\-]?\s*(\d{1,3})|(\d{1,3})\s*(?:साल|वर्ष|yrs?|years?)\s*(?:का|की|के|old)?/i);
    const val = hindiAge?.[1] || hindiAge?.[2];
    if (val) {
      const n = Number.parseInt(val, 10);
      if (n >= 0 && n < 130) setField('age', String(n), 'high');
    }
  }

  // 4. Marital status, marriage age, spouse name
  if (/\b(?:unmarried|single|bachelor|not\s+married)\b|अविवाहित|शादी\s+नहीं/i.test(normalized)) {
    setField('maritalStatus', 'Unmarried', 'high', true);
  } else if (/\b(?:widowed|widow|widower)\b|विधवा|विधुर/i.test(normalized)) {
    setField('maritalStatus', 'Widowed', 'high', true);
  } else if (/\b(?:divorced)\b|तलाकशुदा/i.test(normalized)) {
    setField('maritalStatus', 'Divorced', 'high', true);
  } else if (/\b(?:separated)\b|अलग\s+रहते/i.test(normalized)) {
    setField('maritalStatus', 'Separated', 'high', true);
  } else if (/\b(?:married|shaadi|shadi)\b|विवाहित|शादीशुदा/i.test(normalized)) {
    setField('maritalStatus', 'Currently married', 'high');
  }

  const marriageAge = normalized.match(
    /(?:married\s+at(?:\s+age)?|age\s+at\s+marriage|विवाह\s+के\s+समय\s+आयु|शादी\s+की\s+उम्र)\s*[:\-]?\s*(\d{1,2})/i,
  );
  if (marriageAge?.[1]) setField('ageAtMarriage', marriageAge[1], 'high');

  if (!fields.spouseName) {
    const marriedTo = normalized.match(
      /(?:married\s+to|spouse\s+name|wife\s+name|husband\s+name|पत्नी\s+का\s+नाम|पति\s+का\s+नाम)\s*[:\-]?\s*([A-Za-zऀ-ॿ][A-Za-zऀ-ॿ .'-]{1,40}?)(?:\s+(?:and|who|is|है|और)|[,\n\r।]|$)/i,
    );
    if (marriedTo?.[1]?.trim()) setField('spouseName', marriedTo[1].trim(), 'high');
  }

  // 5. Nationality, Religion, Caste/SC-ST
  if (/\b(?:indian|bharatiya)\b|भारतीय/i.test(normalized)) setField('nationality', 'Indian', 'high');
  const religions: Array<[RegExp, string]> = [
    [/\bhindu\b|हिंदू|हिन्दू/i, 'Hindu'],
    [/\bmuslim\b|\bislam\b|मुस्लिम|इस्लाम/i, 'Muslim'],
    [/\bchristian\b|ईसाई/i, 'Christian'],
    [/\bsikh\b|सिख/i, 'Sikh'],
    [/\bbuddhist\b|बौद्ध/i, 'Buddhist'],
    [/\bjain\b|जैन/i, 'Jain'],
  ];
  for (const [re, val] of religions) {
    if (re.test(normalized)) {
      setField('religion', val, 'high');
      break;
    }
  }
  if (/\b(?:scheduled\s+caste|sc\s+category|sc)\b|अनुसूचित\s+जाति|अ\.जा\./i.test(normalized)) {
    setField('caste', 'SC', 'medium');
  } else if (/\b(?:scheduled\s+tribe|st\s+category|st)\b|अनुसूचित\s+जनजाति|अ\.ज\.जा\./i.test(normalized)) {
    setField('caste', 'ST', 'medium');
  } else if (/\bobc\b|अन्य\s+पिछड़ा\s+वर्ग/i.test(normalized)) {
    setField('caste', 'OBC', 'medium');
  } else if (/\bgeneral\s+category\b|सामान्य\s+वर्ग/i.test(normalized)) {
    setField('caste', 'General', 'medium');
  }

  // 6. Parents details
  const fatherMatch = normalized.match(
    /(?:father(?:'s)?\s+name|s\/o|d\/o|पिता\s+का\s+नाम)\s*[:\-]?\s*([A-Za-zऀ-ॿ][A-Za-zऀ-ॿ .'-]{1,50}?)(?:\s+(?:and|mother|माता|है)|[,\n\r।]|$)/i,
  );
  if (fatherMatch?.[1]?.trim()) setField('fatherDetails', fatherMatch[1].trim(), 'high');
  const motherMatch = normalized.match(
    /(?:mother(?:'s)?\s+name|माता\s+का\s+नाम)\s*[:\-]?\s*([A-Za-zऀ-ॿ][A-Za-zऀ-ॿ .'-]{1,50}?)(?:\s+(?:and|father|पिता|है)|[,\n\r।]|$)/i,
  );
  if (motherMatch?.[1]?.trim()) setField('motherDetails', motherMatch[1].trim(), 'high');

  // 7. Disability
  if (/\bno\s+disability\b|कोई\s+दिव्यांगता\s+नहीं|दिव्यांग\s+नहीं/i.test(normalized)) {
    setField('disability', 'None', 'high');
  } else if (/\b(?:visual|blind|low\s+vision)\b|दृष्टि\s+बाधित|देखने\s+में\s+दिक्कत/i.test(normalized)) {
    setField('disability', 'Visual', 'medium');
  } else if (/\b(?:hearing|deaf)\b|सुनने\s+में\s+दिक्कत|बधिर/i.test(normalized)) {
    setField('disability', 'Hearing', 'medium');
  } else if (/\b(?:speech\s+disability|mute)\b|बोलने\s+में\s+दिक्कत/i.test(normalized)) {
    setField('disability', 'Speech', 'medium');
  } else if (/\b(?:locomotor|physical\s+disability|orthopedic)\b|गतिशीलता|शारीरिक\s+दिव्यांग/i.test(normalized)) {
    setField('disability', 'Physical', 'medium');
  }

  // 8. Languages
  const langCatalog: Array<[RegExp, string]> = [
    [/\bhindi\b|हिंदी|हिन्दी/i, 'Hindi'],
    [/\benglish\b|अंग्रेजी|इंग्लिश/i, 'English'],
    [/\burdu\b|उर्दू/i, 'Urdu'],
    [/\bbhojpuri\b|भोजपुरी/i, 'Bhojpuri'],
    [/\bawadhi\b|अवधी/i, 'Awadhi'],
    [/\bmarathi\b|मराठी/i, 'Marathi'],
    [/\bbengali\b|बंगाली/i, 'Bengali'],
    [/\bgujarati\b|गुजराती/i, 'Gujarati'],
    [/\bpunjabi\b|पंजाबी/i, 'Punjabi'],
    [/\btamil\b|तमिल/i, 'Tamil'],
    [/\btelugu\b|तेलुगु/i, 'Telugu'],
  ];
  const detectedLanguages = langCatalog.filter(([re]) => re.test(normalized)).map(([, name]) => name);
  if (detectedLanguages.length > 0) {
    setField('languages', detectedLanguages.join(', '), 'high', true);
  }

  // 9. Literacy & Digital literacy
  if (/\billiterate\b|निरक्षर|अनपढ़|पढ़ा\s+लिखा\s+नहीं/i.test(normalized)) {
    setField('literacy', 'Illiterate', 'high');
  } else if (/\bliterate\b|साक्षर|पढ़ा\s*-?\s*लिखा|पढ़ी\s*-?\s*लिखी/i.test(normalized)) {
    setField('literacy', 'Literate', 'high');
  }
  if (/\b(?:not\s+digitally\s+literate|no\s+smartphone|can't\s+use\s+phone)\b|डिजिटल\s+साक्षर\s+नहीं/i.test(normalized)) {
    setField('digitalLiteracy', 'Not digitally literate', 'high');
  } else if (/\b(?:digitally\s+literate|uses?\s+(?:smartphone|computer|internet|upi))\b|डिजिटल\s+साक्षर|स्मार्टफोन\s+चला/i.test(normalized)) {
    setField('digitalLiteracy', 'Digitally literate', 'high');
  }

  // 10. Education
  if (/\b(?:currently\s+attending|goes\s+to\s+school|studying\s+in|in\s+college)\b|स्कूल\s+जाता|स्कूल\s+जाती|कॉलेज\s+में\s+पढ़/i.test(normalized)) {
    setField('educationStatus', 'Currently attending', 'high');
  }
  const eduLevels: Array<[RegExp, string]> = [
    [/\b(?:ph\.?d|doctorate)\b|पीएच\.?डी/i, 'Doctorate (Ph.D.)'],
    [/\b(?:post\s*graduate|m\.?a\.?|m\.?sc\.?|m\.?com\.?|mba|m\.?tech)\b|परास्नातक|एम\.?ए|एम\.?एससी/i, 'Postgraduate'],
    [/\b(?:graduate|b\.?a\.?|b\.?sc\.?|b\.?com\.?|b\.?tech|b\.?e\.?|degree)\b|स्नातक|बी\.?ए|बी\.?एससी|बी\.?कॉम|ग्रेजुएट/i, 'Graduate'],
    [/\b(?:diploma|polytechnic)\b|डिप्लोमा/i, 'Diploma'],
    [/\b(?:iti)\b|आईटीआई/i, 'ITI'],
    [/\b(?:intermediate|12th|class\s*12|10th|high\s*school|matric)\b|इंटर|12वीं|10वीं|हाईस्कूल/i, 'Intermediate'],
    [/\b(?:primary|class\s*[1-8]|8th|5th)\b|प्राथमिक|8वीं|5वीं/i, 'Primary'],
  ];
  for (const [re, level] of eduLevels) {
    if (re.test(normalized)) {
      setField('highestEducation', level, 'high');
      if (!fields.literacy) setField('literacy', 'Literate', 'medium');
      break;
    }
  }
  const eduStreams: Array<[RegExp, string]> = [
    [/\b(?:engineering|b\.?tech|polytechnic)\b|अभियांत्रिकी|इंजीनियरिंग/i, 'Engineering'],
    [/\b(?:computer|it|software|bca|mca)\b|कंप्यूटर|आईटी/i, 'IT / Computer'],
    [/\b(?:science|b\.?sc|m\.?sc|physics|chemistry|biology)\b|विज्ञान/i, 'Science'],
    [/\b(?:commerce|b\.?com|m\.?com|accounting)\b|वाणिज्य|कॉमर्स/i, 'Commerce'],
    [/\b(?:arts|humanities|b\.?a\.?|m\.?a\.?)\b|कला/i, 'Arts'],
    [/\b(?:medicine|medical|mbbs|nursing|pharmacy)\b|चिकित्सा/i, 'Medicine'],
    [/\b(?:agriculture|b\.?sc\.?\s*ag)\b|कृषि\s+शिक्षा/i, 'Agriculture'],
  ];
  for (const [re, stream] of eduStreams) {
    if (re.test(normalized)) {
      setField('educationStream', stream, 'medium');
      break;
    }
  }

  // 11. Bilingual Work & Economic Activity (Q18–Q24)
  for (const rule of BILINGUAL_WORK_RULES) {
    if (rule.pattern.test(normalized)) {
      setField('workedLastYear', rule.workedLastYear, rule.confidence, true);
      setField('economicCategory', rule.economicCategory, rule.confidence, true);
      setField('occupation', rule.occupation, rule.confidence, true);
      if (rule.industry) setField('industry', rule.industry, rule.confidence);
      if (rule.workerClass) setField('workerClass', rule.workerClass, rule.confidence);
      if (rule.nonEconomicActivity) setField('nonEconomicActivity', rule.nonEconomicActivity, rule.confidence);
      break;
    }
  }
  // Marginal / semi-marginal duration modifiers
  if (/\b(?:3\s*(?:to|-)\s*6\s*months?|seasonal|marginal\s+worker)\b|सीमांत\s+कामगार|3\s*से\s*6\s*महीने/i.test(normalized)) {
    setField('workedLastYear', 'Yes', 'high', true);
    setField('economicCategory', 'Short-term worker', 'high', true);
  } else if (/\b(?:less\s+than\s+3\s*months?|semi-?marginal)\b|अर्ध-?सीमांत|3\s*महीने\s+से\s+कम/i.test(normalized)) {
    setField('workedLastYear', 'Yes', 'high', true);
    setField('economicCategory', 'Semi-short-term worker', 'high', true);
  }

  if (/\b(?:seeking\s+work|looking\s+for\s+(?:a\s+)?job|available\s+for\s+work)\b|काम\s+की\s+तलाश|नौकरी\s+खोज/i.test(normalized)) {
    setField('seekingWork', 'Yes (full-time)', 'high');
  }

  // 12. Commute (Q25: distance + duration + mode)
  const distanceMatch = normalized.match(/\b(\d{1,3}(?:\.\d+)?)\s*(?:km|kms|kilomet(?:er|re)s?)\b|(\d{1,3})\s*किमी|(\d{1,3})\s*किलोमीटर/i);
  const timeMatch = normalized.match(/\b(\d{1,3})\s*(?:mins?|minutes?|hrs?|hours?)\b|(\d{1,3})\s*(?:मिनट|घंटे|घंटा)/i);
  const modeMatch = COMMUTE_MODES.find(m => m.pattern.test(normalized));
  if (distanceMatch || timeMatch || modeMatch) {
    const parts: string[] = [];
    if (modeMatch) parts.push(modeMatch.label);
    const km = distanceMatch?.[1] || distanceMatch?.[2] || distanceMatch?.[3];
    if (km) parts.push(`${km} km`);
    if (timeMatch?.[0]) parts.push(timeMatch[0].trim());
    setField('commute', parts.join(', '), 'medium');
  }

  // 13. Places & Migration (Q26–Q30)
  const livesIn = normalized.match(
    /(?:lives?\s+in|staying\s+in|resident\s+of|निवासी|रहते\s+हैं|रहता\s+है)\s+([A-Za-zऀ-ॿ][A-Za-zऀ-ॿ ,.'-]{1,60}?)(?:\.|,|।|\n|$)/i,
  );
  if (livesIn?.[1]?.trim() && !fields.permanentAddress) {
    setField('permanentAddress', livesIn[1].trim(), 'medium');
  }
  const durationMatch = normalized.match(
    /(?:for\s+(?:the\s+last\s+)?|since\s+)(\d{1,2}\s*(?:years?|yrs?))|(\d{1,2})\s*(?:साल|वर्ष)\s+से\s+रह/i,
  );
  if (durationMatch) {
    const yrs = durationMatch[1] || `${durationMatch[2]} years`;
    setField('residenceDuration', yrs, 'medium');
  } else if (/\bsince\s+birth\b|जन्म\s+से\s+यहीं/i.test(normalized)) {
    setField('previousResidence', 'Not migrated', 'medium');
    setField('residenceDuration', 'Since birth', 'medium');
  }
  if (/\bmigrated\s+(?:for|due\s+to)\s+(?:work|job|employment)\b|रोजगार\s+के\s+लिए\s+आए/i.test(normalized)) {
    setField('migrationReason', 'Work / Employment', 'medium');
  } else if (/\b(?:moved|came)\s+after\s+marriage\b|शादी\s+के\s+बाद\s+आ/i.test(normalized)) {
    setField('migrationReason', 'Marriage', 'medium');
  }

  // 14. Children (Q31–Q33 — only when ever-married woman or clearly stated)
  const childrenMatch = normalized.match(/\b(\d{1,2})\s*(?:living\s+)?(?:children|kids)\b|(\d{1,2})\s*(?:जीवित\s+)?(?:बच्चे|संतान)/i);
  if (childrenMatch && fields.gender === 'Female' && fields.maritalStatus && fields.maritalStatus !== 'Unmarried') {
    const count = childrenMatch[1] || childrenMatch[2];
    if (count) setField('currentLivingChildren', count, 'medium');
  }

  // 15. Health & Documents (Q34–Q40)
  if (/\b(?:booster|precaution\s+dose|3rd\s+dose|third\s+dose)\b|बूस्टर\s+खुराक|सावधानी\s+खुराक/i.test(normalized)) {
    setField('covidVaccinationPlace', 'Booster dose', 'medium');
  } else if (/\b(?:2nd\s+dose|second\s+dose|both\s+doses|fully\s+vaccinated)\b|दूसरी\s+खुराक|दोनों\s+डोज/i.test(normalized)) {
    setField('covidVaccinationPlace', '2nd dose', 'medium');
  } else if (/\b(?:1st\s+dose|first\s+dose)\b|पहली\s+खुराक/i.test(normalized)) {
    setField('covidVaccinationPlace', '1st dose', 'medium');
  }
  const bankMatch = normalized.match(/\b(\d{1,2})\s*bank\s+accounts?\b|(\d{1,2})\s*बैंक\s+खात/i);
  if (bankMatch) {
    const count = bankMatch[1] || bankMatch[2];
    if (count) setField('bankAccounts', count, 'high');
  }
  if (/\b(?:no\s+driving\s+licen[cs]e|without\s+dl)\b|ड्राइविंग\s+लाइसेंस\s+नहीं/i.test(normalized)) {
    setField('drivingLicence', 'Not available', 'high');
  } else if (/\b(?:has\s+(?:a\s+)?driving\s+licen[cs]e|driving\s+licen[cs]e\s+available|valid\s+dl)\b|ड्राइविंग\s+लाइसेंस\s+है/i.test(normalized)) {
    setField('drivingLicence', 'Available', 'high');
  }

  // 16. Privacy safeguard: mask sensitive IDs unless retention is explicitly authorized
  let sensitiveIdsRedacted = 0;
  if (!options.sensitiveIdRetentionAuthorized) {
    for (const key of Object.keys(fields)) {
      if (isSensitiveIdField(key) && key !== 'bankAccounts' && key !== 'drivingLicence') {
        const masked = maskSensitiveIdentifier(key, fields[key]);
        if (masked !== fields[key]) sensitiveIdsRedacted += 1;
        fields[key] = masked;
        const existing = suggestionMap.get(key);
        if (existing) {
          suggestionMap.set(key, { ...existing, value: masked });
        }
      }
    }
  }

  // Ordered suggestions matching Q1..Q40 form order
  const suggestions = Array.from(suggestionMap.values()).sort((a, b) => {
    const qa = QUESTION_BY_KEY[a.key]?.questionNumber ?? 99;
    const qb = QUESTION_BY_KEY[b.key]?.questionNumber ?? 99;
    return qa - qb;
  });

  return {
    fields,
    suggestions,
    workOptions: workOptionsForRawDetails(normalized),
    detectedLanguages,
    sensitiveIdsRedacted,
  };
}

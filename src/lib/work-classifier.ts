import { supabase } from './supabase';
import {
  normalizeHindiDigits,
  parseLocalWorkAndDetails,
  type SpeechLocale,
} from './local-work-parser';
import { QUESTION_BY_KEY } from './questions-schema';

/**
 * Work-only dictation sorter (Q18–Q24).
 *
 * Sends a redacted, capped description to the `classify-work` Edge Function
 * (Anthropic model behind the server) and validates whatever comes back against
 * the option values the app already stores. Any failure — offline, timeout,
 * non-JSON, nothing valid — falls back to the on-device parser. Never throws.
 */

export const WORK_FIELD_KEYS = [
  'workedLastYear',
  'economicCategory',
  'occupation',
  'industry',
  'workerClass',
  'nonEconomicActivity',
  'seekingWork',
] as const;

export type WorkFieldKey = (typeof WORK_FIELD_KEYS)[number];

export interface WorkClassification {
  fields: Record<string, string>;
  source: 'ai' | 'local';
  summary: string;
  confidence: number;
}

export interface ClassifyWorkOptions {
  locale?: SpeechLocale;
  signal?: AbortSignal;
  /** Give up on the server after this many ms and sort on the phone. Default 8000. */
  timeoutMs?: number;
}

export const MAX_WORK_TEXT_CHARS = 600;
const MAX_FREE_TEXT_CHARS = 80;
const MAX_SUMMARY_CHARS = 160;
const DEFAULT_TIMEOUT_MS = 8000;

/** Free-text answers (short "English / हिंदी" descriptions); everything else is an enum. */
const FREE_TEXT_KEYS: ReadonlySet<string> = new Set(['occupation', 'industry']);

/** Values that contradict a filled work record and are never accepted from the sorter. */
const EXCLUDED_VALUES: Partial<Record<WorkFieldKey, string[]>> = {
  workerClass: ['Not applicable'],
};

const allowedCache = new Map<string, ReadonlySet<string>>();

/**
 * Allowed stored values for an enumerated work field, read from the question
 * schema (code chips + select options) so they never drift from the form.
 * Returns null for free-text fields.
 */
export function allowedWorkValues(key: string): ReadonlySet<string> | null {
  if (FREE_TEXT_KEYS.has(key)) return null;
  const cached = allowedCache.get(key);
  if (cached) return cached;
  const question = QUESTION_BY_KEY[key];
  const values = new Set<string>();
  question?.codeChips?.forEach(chip => values.add(chip.value));
  question?.options?.forEach(option => values.add(option));
  for (const excluded of EXCLUDED_VALUES[key as WorkFieldKey] ?? []) values.delete(excluded);
  allowedCache.set(key, values);
  return values;
}

/**
 * Remove anything that looks like a phone number, ID or email before the text
 * leaves the phone: Aadhaar (12 digits, spaced or not), PAN, Voter ID (EPIC),
 * emails, and any run of 4+ digits including spaced/dashed groups.
 */
export function redactWorkText(raw: string): string {
  return normalizeHindiDigits(String(raw || ''))
    .replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, '[email]')
    .replace(/\b[A-Za-z]{5}\s?\d{4}\s?[A-Za-z]\b/g, '[id]') // PAN: ABCDE1234F
    .replace(/\b[A-Za-z]{3}\s?\d{7}\b/g, '[id]') // Voter ID (EPIC): ABC1234567
    .replace(/\b\d{4}[\s-]?\d{4}[\s-]?\d{4}\b/g, '[id]') // Aadhaar
    .replace(/\+?\d(?:[\s\-.()/]*\d){3,}/g, '[number]'); // phones, account numbers, other IDs
}

function cleanText(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  const cleaned = value.replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim();
  return cleaned.length > max ? cleaned.slice(0, max).trim() : cleaned;
}

function clamp01(value: unknown, fallback: number): number {
  const n = typeof value === 'number' ? value : Number.NaN;
  if (!Number.isFinite(n)) return fallback;
  return Math.round(Math.min(1, Math.max(0, n)) * 100) / 100;
}

/**
 * Keep only work keys with valid values, then apply the Q18–Q24 skip rules
 * (same rules as `evaluateQuestionVisibility`): a Non-worker has no
 * occupation/industry/class of worker; a main Worker has no non-economic
 * activity / seeking-work answers; marginal workers may have both.
 */
export function sanitizeWorkFields(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const input = raw as Record<string, unknown>;
  const fields: Record<string, string> = {};

  for (const key of WORK_FIELD_KEYS) {
    const value = input[key];
    if (typeof value !== 'string') continue;
    if (FREE_TEXT_KEYS.has(key)) {
      const cleaned = cleanText(value, MAX_FREE_TEXT_CHARS);
      if (cleaned) fields[key] = cleaned;
      continue;
    }
    const trimmed = value.trim();
    if (allowedWorkValues(key)?.has(trimmed)) fields[key] = trimmed;
  }

  const category = fields.economicCategory;
  if (category === 'Non-worker') fields.workedLastYear = 'No';
  else if (category && category !== 'Not stated') fields.workedLastYear = 'Yes';
  else if (!category && fields.workedLastYear === 'No') fields.economicCategory = 'Non-worker';

  if (fields.economicCategory === 'Non-worker') {
    delete fields.occupation;
    delete fields.industry;
    delete fields.workerClass;
  } else if (fields.economicCategory === 'Worker') {
    delete fields.nonEconomicActivity;
    delete fields.seekingWork;
  }

  const ordered: Record<string, string> = {};
  for (const key of WORK_FIELD_KEYS) if (fields[key]) ordered[key] = fields[key];
  return ordered;
}

function summarize(fields: Record<string, string>): string {
  const parts = [
    fields.occupation || fields.nonEconomicActivity,
    fields.workerClass,
    fields.economicCategory,
  ].filter((part): part is string => Boolean(part));
  return Array.from(new Set(parts)).join(' · ');
}

const LOCAL_CONFIDENCE = { high: 0.7, medium: 0.5, low: 0.3 } as const;

/** On-device fallback: the existing bilingual parser, restricted to work keys. */
export function classifyWorkLocally(text: string): WorkClassification {
  try {
    const result = parseLocalWorkAndDetails(text);
    const fields = sanitizeWorkFields(result.fields);
    const scores = result.suggestions
      .filter(suggestion => suggestion.key in fields)
      .map(suggestion => LOCAL_CONFIDENCE[suggestion.confidence] ?? 0.3);
    const confidence = scores.length
      ? Math.round((scores.reduce((sum, n) => sum + n, 0) / scores.length) * 100) / 100
      : 0;
    return { fields, source: 'local', summary: summarize(fields), confidence };
  } catch {
    return { fields: {}, source: 'local', summary: '', confidence: 0 };
  }
}

function readAiPayload(data: unknown): WorkClassification | null {
  let payload = data;
  if (typeof payload === 'string') {
    try {
      payload = JSON.parse(payload);
    } catch {
      return null;
    }
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const body = payload as Record<string, unknown>;
  const fields = sanitizeWorkFields(body.fields);
  if (Object.keys(fields).length === 0) return null;
  return {
    fields,
    source: 'ai',
    summary: cleanText(body.summary, MAX_SUMMARY_CHARS) || summarize(fields),
    confidence: clamp01(body.confidence, 0.5),
  };
}

async function invokeClassifier(
  body: { text: string; locale?: SpeechLocale },
  timeoutMs: number,
  external?: AbortSignal,
): Promise<unknown> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (external?.aborted) abort();
  else external?.addEventListener('abort', abort, { once: true });

  const timer = setTimeout(abort, Math.max(0, timeoutMs));
  // Resolves the race even if the underlying fetch ignores the abort signal.
  const aborted = new Promise<never>((_, reject) => {
    if (controller.signal.aborted) reject(new Error('aborted'));
    else controller.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
  });

  try {
    const { data, error } = await Promise.race([
      supabase.functions.invoke('classify-work', { body, signal: controller.signal }),
      aborted,
    ]);
    if (error) throw error;
    return data;
  } finally {
    clearTimeout(timer);
    external?.removeEventListener('abort', abort);
  }
}

/**
 * Sort a spoken/typed work description into the Q18–Q24 work fields.
 * Tries the server (AI) first, falls back to the on-device parser. Never throws.
 */
export async function classifyWorkDescription(
  text: string,
  opts: ClassifyWorkOptions = {},
): Promise<WorkClassification> {
  try {
    const original = String(text || '').trim();
    if (!original) return { fields: {}, source: 'local', summary: '', confidence: 0 };

    const redacted = Array.from(redactWorkText(original).trim()).slice(0, MAX_WORK_TEXT_CHARS).join('').trim();
    if (redacted && !opts.signal?.aborted) {
      try {
        const body: { text: string; locale?: SpeechLocale } = { text: redacted };
        if (opts.locale === 'hi-IN' || opts.locale === 'en-IN') body.locale = opts.locale;
        const data = await invokeClassifier(body, opts.timeoutMs ?? DEFAULT_TIMEOUT_MS, opts.signal);
        const ai = readAiPayload(data);
        if (ai) return ai;
      } catch {
        // Offline, timeout, 4xx/5xx (e.g. 503 when the key is missing): sort on the phone.
      }
    }

    return classifyWorkLocally(original);
  } catch {
    return { fields: {}, source: 'local', summary: '', confidence: 0 };
  }
}

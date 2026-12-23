import { supabase } from './supabase';
import { isSensitiveIdField } from './phase-two-privacy';

export const TRANSLATION_LANGUAGES = [
  'English',
  'Hindi (हिन्दी)',
  'Bengali (বাংলা)',
  'Marathi (मराठी)',
  'Telugu (తెలుగు)',
  'Tamil (தமிழ்)',
  'Gujarati (ગુજરાતી)',
  'Kannada (ಕನ್ನಡ)',
  'Malayalam (മലയാളം)',
  'Punjabi (ਪੰਜਾਬੀ)',
  'Odia (ଓଡ଼ିଆ)',
  'Urdu (اردو)',
  'Assamese (অসমীয়া)',
  'Nepali (नेपाली)',
  'Sanskrit (संस्कृतम्)',
  'Arabic',
  'French',
  'Spanish',
  'Chinese',
  'Japanese',
] as const;

/** Fields never sent for translation (numeric codes, dates, phone, and government IDs). */
const SKIP_TRANSLATION_KEYS = new Set([
  'dateOfBirth',
  'age',
  'ageAtMarriage',
  'mobileNumber',
  'bankAccounts',
  'currentLivingChildren',
  'everBornChildren',
  'childrenLastYear',
]);

export interface TranslateResult {
  ok: boolean;
  fields: Record<string, string>;
  detectedLanguage?: string;
  error?: string;
}

/**
 * Translates non-sensitive extracted fields of one person from ANY source language
 * into ANY target language via the `translate-fields` Edge Function.
 * Government IDs, phone numbers, and dates never leave the device.
 */
export async function translateMemberFields(
  fields: Record<string, string>,
  targetLanguage: string,
): Promise<TranslateResult> {
  const safeInput: Record<string, string> = {};
  for (const [key, raw] of Object.entries(fields || {})) {
    const val = String(raw || '').trim();
    if (!val || isSensitiveIdField(key) || SKIP_TRANSLATION_KEYS.has(key)) continue;
    safeInput[key] = val;
  }

  if (Object.keys(safeInput).length === 0) {
    return { ok: true, fields: {} };
  }

  try {
    const { data, error } = await supabase.functions.invoke('translate-fields', {
      body: { fields: safeInput, targetLanguage: targetLanguage.trim() },
    });
    if (error || !data?.fields) {
      return {
        ok: false,
        fields: {},
        error: data?.error || error?.message || 'Translation unavailable right now (keeping original text).',
      };
    }
    return {
      ok: true,
      fields: data.fields as Record<string, string>,
      detectedLanguage: typeof data.detectedLanguage === 'string' ? data.detectedLanguage : undefined,
    };
  } catch {
    return {
      ok: false,
      fields: {},
      error: 'Offline — showing original extracted text.',
    };
  }
}

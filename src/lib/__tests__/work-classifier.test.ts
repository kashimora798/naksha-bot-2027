import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));

vi.mock('../supabase', () => ({
  supabase: { functions: { invoke: invokeMock } },
}));

import {
  allowedWorkValues,
  classifyWorkDescription,
  redactWorkText,
  WORK_FIELD_KEYS,
} from '../work-classifier';

const WORK_KEYS = new Set<string>(WORK_FIELD_KEYS);

beforeEach(() => {
  invokeMock.mockReset();
});

describe('classifyWorkDescription — AI path', () => {
  it('returns validated AI fields with source "ai"', async () => {
    invokeMock.mockResolvedValue({
      data: {
        fields: {
          workedLastYear: 'Yes',
          economicCategory: 'Worker',
          occupation: 'Vegetable street vendor / सब्ज़ी का ठेला',
          industry: 'Retail sale of vegetables / सब्ज़ी की खुदरा बिक्री',
          workerClass: 'Self-employed',
        },
        confidence: 0.92,
        summary: 'Self-employed vegetable vendor / सब्ज़ी का ठेला, अपना काम',
      },
      error: null,
    });

    const result = await classifyWorkDescription('सब्ज़ी का ठेला लगाते हैं, अपना काम', { locale: 'hi-IN' });

    expect(result.source).toBe('ai');
    expect(result.fields).toEqual({
      workedLastYear: 'Yes',
      economicCategory: 'Worker',
      occupation: 'Vegetable street vendor / सब्ज़ी का ठेला',
      industry: 'Retail sale of vegetables / सब्ज़ी की खुदरा बिक्री',
      workerClass: 'Self-employed',
    });
    expect(result.confidence).toBe(0.92);
    expect(result.summary).toBe('Self-employed vegetable vendor / सब्ज़ी का ठेला, अपना काम');

    expect(invokeMock).toHaveBeenCalledTimes(1);
    const [name, options] = invokeMock.mock.calls[0];
    expect(name).toBe('classify-work');
    expect(options.body).toEqual({ text: 'सब्ज़ी का ठेला लगाते हैं, अपना काम', locale: 'hi-IN' });
  });

  it('drops invalid enum values and keys, keeps the valid ones', async () => {
    invokeMock.mockResolvedValue({
      data: {
        fields: {
          workedLastYear: 'Yes',
          economicCategory: 'Worker',
          occupation: 'Brick kiln labourer / ईंट भट्ठा मज़दूर',
          workerClass: 'Freelancer', // not an allowed value
          seekingWork: 'Maybe', // not an allowed value
          name: 'Ramua', // not a work key
        },
        confidence: 7, // out of range → clamped
        summary: 'Brick kiln labourer',
      },
      error: null,
    });

    const result = await classifyWorkDescription('works in a brick kiln on daily wage');

    expect(result.source).toBe('ai');
    expect(result.fields).toEqual({
      workedLastYear: 'Yes',
      economicCategory: 'Worker',
      occupation: 'Brick kiln labourer / ईंट भट्ठा मज़दूर',
    });
    expect(result.fields).not.toHaveProperty('workerClass');
    expect(result.fields).not.toHaveProperty('name');
    expect(result.confidence).toBe(1);
  });

  it('enforces skip rules: a Non-worker has no occupation / industry / class of worker', async () => {
    invokeMock.mockResolvedValue({
      data: {
        fields: {
          workedLastYear: 'Yes', // contradicts Non-worker → corrected to "No"
          economicCategory: 'Non-worker',
          occupation: 'Homemaker',
          industry: 'Household',
          workerClass: 'Self-employed',
          nonEconomicActivity: 'Household duties',
          seekingWork: 'No',
        },
        confidence: 0.9,
        summary: 'Housewife / गृहिणी',
      },
      error: null,
    });

    const result = await classifyWorkDescription('housewife');

    expect(result.source).toBe('ai');
    expect(result.fields).toEqual({
      workedLastYear: 'No',
      economicCategory: 'Non-worker',
      nonEconomicActivity: 'Household duties',
      seekingWork: 'No',
    });
  });
});

describe('classifyWorkDescription — local fallback', () => {
  it('falls back to the on-device parser when the function returns an error', async () => {
    invokeMock.mockResolvedValue({ data: null, error: new Error('FunctionsHttpError: 503') });

    const result = await classifyWorkDescription('housewife');

    expect(result.source).toBe('local');
    expect(result.fields.economicCategory).toBe('Non-worker');
    expect(result.fields.workedLastYear).toBe('No');
    expect(result.fields.nonEconomicActivity).toBe('Household duties');
    expect(result.fields).not.toHaveProperty('occupation');
    expect(result.fields).not.toHaveProperty('workerClass');
    expect(Object.keys(result.fields).every(key => WORK_KEYS.has(key))).toBe(true);
  });

  it('falls back when invoke rejects (offline)', async () => {
    invokeMock.mockRejectedValue(new TypeError('Failed to fetch'));

    const result = await classifyWorkDescription('works in a brick kiln on daily wage');

    expect(result.source).toBe('local');
    expect(result.fields).toMatchObject({
      workedLastYear: 'Yes',
      economicCategory: 'Worker',
      workerClass: 'Casual worker',
    });
    expect(Object.keys(result.fields).every(key => WORK_KEYS.has(key))).toBe(true);
  });

  it('falls back on non-JSON or empty AI answers', async () => {
    invokeMock.mockResolvedValueOnce({ data: '<html>Bad gateway</html>', error: null });
    const nonJson = await classifyWorkDescription('class 8 student');
    expect(nonJson.source).toBe('local');
    expect(nonJson.fields.nonEconomicActivity).toBe('Student');

    invokeMock.mockResolvedValueOnce({ data: { fields: { workerClass: 'Astronaut' }, confidence: 0.4 }, error: null });
    const nothingValid = await classifyWorkDescription('class 8 student');
    expect(nothingValid.source).toBe('local');
  });

  it('falls back after the timeout without throwing', async () => {
    invokeMock.mockImplementation(() => new Promise(() => {})); // never settles

    const result = await classifyWorkDescription('housewife', { timeoutMs: 20 });

    expect(result.source).toBe('local');
    expect(result.fields.nonEconomicActivity).toBe('Household duties');
  });

  it('never calls the server for empty text', async () => {
    const result = await classifyWorkDescription('   ');
    expect(result).toEqual({ fields: {}, source: 'local', summary: '', confidence: 0 });
    expect(invokeMock).not.toHaveBeenCalled();
  });
});

describe('redaction before invoke', () => {
  it('strips a phone number and a 12-digit Aadhaar from the invoke body', async () => {
    invokeMock.mockResolvedValue({ data: null, error: new Error('unavailable') });

    await classifyWorkDescription(
      'Daily wage mazdoor, phone 98765 43210, aadhaar 1234 5678 9012, mail ram@example.com',
      { locale: 'en-IN' },
    );

    expect(invokeMock).toHaveBeenCalledTimes(1);
    const sent: string = invokeMock.mock.calls[0][1].body.text;
    expect(sent).toContain('Daily wage mazdoor');
    expect(sent).not.toMatch(/98765|43210/);
    expect(sent).not.toMatch(/1234|5678|9012/);
    expect(sent).not.toContain('ram@example.com');
    expect(sent).not.toMatch(/\d{4}/);
    expect(sent).toContain('[number]');
    expect(sent).toContain('[id]');
    expect(invokeMock.mock.calls[0][1].body.locale).toBe('en-IN');
  });

  it('handles unspaced, dashed, +91 and Devanagari-digit numbers and PAN / Voter ID', () => {
    const out = redactWorkText(
      'mob +91-98765-43210 / ९८७६५४३२१० aadhaar 123456789012 PAN ABCDE1234F EPIC XYZ1234567, works 8 hours',
    );
    expect(out).not.toMatch(/\d{4}/);
    expect(out).not.toMatch(/ABCDE|XYZ/);
    expect(out).toContain('works 8 hours');
  });

  it('caps the text sent to the server at 600 characters', async () => {
    invokeMock.mockResolvedValue({ data: null, error: new Error('unavailable') });
    await classifyWorkDescription(`farmer ${'खेती '.repeat(300)}`);
    const sent: string = invokeMock.mock.calls[0][1].body.text;
    expect(Array.from(sent).length).toBeLessThanOrEqual(600);
  });
});

describe('allowed values stay in sync with the edge function', () => {
  it('every stored option for an enumerated work field is offered to the model', () => {
    const source = readFileSync(
      fileURLToPath(new URL('../../../supabase/functions/classify-work/index.ts', import.meta.url)),
      'utf8',
    );
    // "Not sure" / "Not stated" are left for the enumerator to pick by hand.
    const manualOnly = new Set(['Not sure', 'Not stated']);
    for (const key of ['workedLastYear', 'economicCategory', 'workerClass', 'nonEconomicActivity', 'seekingWork']) {
      const allowed = allowedWorkValues(key);
      expect(allowed && allowed.size).toBeTruthy();
      for (const value of allowed ?? []) {
        if (manualOnly.has(value)) continue;
        expect(source, `${key}: "${value}" missing in classify-work`).toContain(`'${value}'`);
      }
    }
  });
});

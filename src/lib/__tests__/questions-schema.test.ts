import { describe, expect, it } from 'vitest';
import { createMember, MEMBER_SECTIONS } from '../phase-two';
import { KINSHIP_LABELS } from '../family-tree';
import {
  ALL_40_QUESTIONS,
  QUESTION_BY_KEY,
  QUESTION_SECTIONS,
  clearSkippedDependentFields,
  computeMemberCompletion,
  evaluateQuestionVisibility,
  verifySchemaAlignment,
} from '../questions-schema';
import {
  normalizeHindiDigits,
  parseLocalWorkAndDetails,
} from '../local-work-parser';

describe('Step 7: 40-question authoritative schema & skip rules', () => {
  it('aligns 100% with ALL_MEMBER_FIELDS with all 40 questions mapped', () => {
    const check = verifySchemaAlignment();
    expect(check.aligned).toBe(true);
    expect(check.missingInSchema).toEqual([]);
    expect(check.questionNumbersCovered).toHaveLength(40);
    expect(ALL_40_QUESTIONS.length).toBeGreaterThanOrEqual(40);
    expect(QUESTION_SECTIONS.length).toBe(MEMBER_SECTIONS.length);
    // Dictation is limited to the work section, so it must exist under this id.
    expect(QUESTION_SECTIONS.some(section => section.id === 'work')).toBe(true);
  });

  it('hides ever-married, education stream, fertility, worker/non-worker, and migration fields via skip rules', () => {
    const child = createMember(false);
    child.fields.name = 'Arjun Kumar';
    child.fields.gender = 'Male';
    child.fields.age = '0';
    child.fields.maritalStatus = 'Unmarried';
    child.fields.highestEducation = 'Pre-primary';
    child.fields.workedLastYear = 'No';
    child.fields.economicCategory = 'Non-worker';
    child.fields.previousResidence = 'Same as birth place';

    // Infant age 0 must be counted as answered
    expect(computeMemberCompletion(child).filledCount).toBeGreaterThanOrEqual(7);

    // Ever-married & fertility questions skipped for Unmarried Male
    expect(evaluateQuestionVisibility(QUESTION_BY_KEY.ageAtMarriage, child).visible).toBe(false);
    expect(evaluateQuestionVisibility(QUESTION_BY_KEY.everBornChildren, child).visible).toBe(false);
    expect(evaluateQuestionVisibility(QUESTION_BY_KEY.childrenLastYear, child).visible).toBe(false);

    // Education stream skipped for pre-primary
    expect(evaluateQuestionVisibility(QUESTION_BY_KEY.educationStream, child).visible).toBe(false);

    // Worker details skipped for Non-worker; non-worker details remain visible
    expect(evaluateQuestionVisibility(QUESTION_BY_KEY.occupation, child).visible).toBe(false);
    expect(evaluateQuestionVisibility(QUESTION_BY_KEY.industry, child).visible).toBe(false);
    expect(evaluateQuestionVisibility(QUESTION_BY_KEY.nonEconomicActivity, child).visible).toBe(true);
    expect(evaluateQuestionVisibility(QUESTION_BY_KEY.seekingWork, child).visible).toBe(true);
  });

  it('shows fertility Q31–Q33 for ever-married women and Q33 only for currently married women', () => {
    const marriedWoman = createMember(false);
    marriedWoman.fields.gender = 'Female';
    marriedWoman.fields.maritalStatus = 'Currently married';

    expect(evaluateQuestionVisibility(QUESTION_BY_KEY.ageAtMarriage, marriedWoman).visible).toBe(true);
    expect(evaluateQuestionVisibility(QUESTION_BY_KEY.currentLivingChildren, marriedWoman).visible).toBe(true);
    expect(evaluateQuestionVisibility(QUESTION_BY_KEY.everBornChildren, marriedWoman).visible).toBe(true);
    expect(evaluateQuestionVisibility(QUESTION_BY_KEY.childrenLastYear, marriedWoman).visible).toBe(true);

    const widowedWoman = createMember(false);
    widowedWoman.fields.gender = 'Female';
    widowedWoman.fields.maritalStatus = 'Widowed';

    expect(evaluateQuestionVisibility(QUESTION_BY_KEY.everBornChildren, widowedWoman).visible).toBe(true);
    expect(evaluateQuestionVisibility(QUESTION_BY_KEY.childrenLastYear, widowedWoman).visible).toBe(false);
  });

  it('clears stale marital/fertility dependent fields when marital status changes to Unmarried', () => {
    const member = createMember(false);
    member.fields.gender = 'Female';
    member.fields.maritalStatus = 'Unmarried';
    member.fields.ageAtMarriage = '21';
    member.fields.everBornChildren = '2';
    member.fields.currentLivingChildren = '2';
    member.fields.childrenLastYear = '1';

    // "Unmarried" contains the word "married"; it must still hide Q31–Q33.
    expect(evaluateQuestionVisibility(QUESTION_BY_KEY.everBornChildren, member).visible).toBe(false);
    const cleanedFields = clearSkippedDependentFields(member, 'maritalStatus');
    expect(cleanedFields.ageAtMarriage).toBe('');
    expect(cleanedFields.everBornChildren).toBe('');
    expect(cleanedFields.currentLivingChildren).toBe('');
    expect(cleanedFields.childrenLastYear).toBe('');
  });
});

describe('Step 7: On-device local Hindi/English/Hinglish work & speech parser', () => {
  it('normalizes Devanagari numerals into ASCII digits', () => {
    expect(normalizeHindiDigits('उम्र ४२ साल, पिन ११०००१')).toBe('उम्र 42 साल, पिन 110001');
  });

  it('extracts structured Q-fields from Hindi & Hinglish speech notes locally', () => {
    const parsed = parseLocalWorkAndDetails(
      'नाम सीता देवी, उम्र ३४ साल, महिला, पत्नी, विवाहित, हिंदी, स्नातक, घर पर सिलाई का काम, स्व-नियोजित, मोबाइल 9810012345',
    );
    expect(parsed.fields.name).toContain('सीता देवी');
    expect(parsed.fields.age).toBe('34');
    expect(parsed.fields.gender).toBe('Female');
    expect(parsed.fields.relationToHead).toBe(KINSHIP_LABELS.spouse);
    expect(parsed.fields.maritalStatus).toBe('Currently married');
    expect(parsed.fields.mobileNumber).toBe('9810012345');
    expect(parsed.suggestions.length).toBeGreaterThanOrEqual(6);
  });

  it('masks sensitive ID numbers by default unless explicitly authorized', () => {
    const text = 'Name: Ramesh Verma, Age 38, Male, Farmer, Aadhaar 2345 6789 0123, Voter ID ABC1234567';
    const redacted = parseLocalWorkAndDetails(text, { sensitiveIdRetentionAuthorized: false });
    expect(redacted.sensitiveIdsRedacted).toBeGreaterThanOrEqual(2);
    expect(redacted.fields.aadhaarNumber).not.toContain('234567890123');
    expect(redacted.fields.aadhaarNumber).toContain('0123');
    expect(redacted.fields.voterIdNumber).not.toBe('ABC1234567');

    const authorized = parseLocalWorkAndDetails(text, { sensitiveIdRetentionAuthorized: true });
    expect(authorized.sensitiveIdsRedacted).toBe(0);
    expect(authorized.fields.aadhaarNumber.replace(/\s/g, '')).toBe('234567890123');
    expect(authorized.fields.voterIdNumber).toBe('ABC1234567');
  });
});

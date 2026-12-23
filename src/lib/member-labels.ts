import { memberName, type FamilyMember } from './phase-two';
import {
  ALL_40_QUESTIONS,
  evaluateQuestionVisibility,
  type QuestionDefinition,
} from './questions-schema';

/** Short, plain labels for the member card table (English · हिंदी). */
export const SHORT_FIELD_LABELS: Record<string, string> = {
  name: 'Name · नाम',
  relationToHead: 'Relation · संबंध',
  gender: 'Gender · लिंग',
  dateOfBirth: 'Date of birth',
  age: 'Age · आयु',
  maritalStatus: 'Married? · वैवाहिक',
  ageAtMarriage: 'Age at marriage',
  spouseName: 'Husband / wife',
  nationality: 'Nationality',
  religion: 'Religion · धर्म',
  caste: 'SC / ST',
  fatherDetails: 'Father · पिता',
  motherDetails: 'Mother · माता',
  disability: 'Disability',
  languages: 'Languages · भाषा',
  literacy: 'Can read & write',
  digitalLiteracy: 'Uses phone / internet',
  educationStatus: 'Studying now',
  highestEducation: 'Education · शिक्षा',
  educationStream: 'Subject / stream',
  workedLastYear: 'Worked last year',
  economicCategory: 'Worker type',
  occupation: 'Work · काम',
  industry: 'Industry / trade',
  workerClass: 'Class of worker',
  nonEconomicActivity: 'If not working',
  seekingWork: 'Looking for work',
  commute: 'Travel to work',
  birthPlace: 'Place of birth',
  previousResidence: 'Lived before',
  migrationReason: 'Why moved',
  residenceDuration: 'Years living here',
  permanentAddress: 'Permanent address',
  currentLivingChildren: 'Children living',
  everBornChildren: 'Children born',
  childrenLastYear: 'Born last year',
  covidVaccinationPlace: 'Vaccination',
  bankAccounts: 'Bank accounts',
  mobileNumber: 'Mobile',
  aadhaarNumber: 'Aadhaar',
  voterIdNumber: 'Voter ID',
  passportNumber: 'Passport',
  drivingLicence: 'Driving licence',
};

/** Work questions filled by the "Describe work" dictation. */
export const WORK_FIELD_KEYS = [
  'workedLastYear',
  'economicCategory',
  'occupation',
  'industry',
  'workerClass',
  'nonEconomicActivity',
  'seekingWork',
] as const;

export function shortLabel(question: Pick<QuestionDefinition, 'key' | 'english'>): string {
  return SHORT_FIELD_LABELS[question.key] || question.english;
}

/** Shows "Son / पुत्र" style stored values as one short word ("Son"). */
export function displayValue(value: string | undefined): string {
  const raw = (value || '').trim();
  if (!raw || raw === '—') return '';
  const [first] = raw.split(' / ');
  return first.trim() || raw;
}

export interface MemberCardRow {
  key: string;
  label: string;
  value: string;
  question: QuestionDefinition;
  isWork: boolean;
}

/** Applicable questions (after skip rules) for this member, in form order. */
export function memberCardRows(member: FamilyMember): MemberCardRow[] {
  return ALL_40_QUESTIONS
    .filter(question => question.key !== 'name')
    .filter(question => evaluateQuestionVisibility(question, member).visible)
    .map(question => ({
      key: question.key,
      label: shortLabel(question),
      value: displayValue(member.fields[question.key]),
      question,
      isWork: question.sectionId === 'work',
    }));
}

export function memberSubtitle(member: FamilyMember): string {
  const relation = member.isHead ? 'Head · मुखिया' : displayValue(member.fields.relationToHead) || 'Relation?';
  const age = member.fields.age?.trim();
  const gender = displayValue(member.fields.gender);
  return [relation, gender, age !== undefined && age !== '' ? `${age} yrs` : ''].filter(Boolean).join(' · ');
}

export function isNamed(member: FamilyMember): boolean {
  return memberName(member) !== 'Unnamed member';
}

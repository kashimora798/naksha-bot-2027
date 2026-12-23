export interface PhaseTwoPlanConfig {
  planCode: string;
  displayName: string;
  pricePaise: number;
  priceInr: number;
  householdScans: number;
  /** Shared free-household pool across ALL HLBs on one account (max 3 HLBs). */
  trialHouseholdsPerHlb: number;
  membersPerHousehold: number;
  currency: string;
}

export const PHASE_TWO_PLAN: PhaseTwoPlanConfig = {
  planCode: 'pack_100',
  displayName: '100 Household Scan Pack',
  pricePaise: 29900,
  priceInr: 299,
  householdScans: 100,
  trialHouseholdsPerHlb: 10,
  membersPerHousehold: 10,
  currency: 'INR',
};

export function normalizeHlb(raw: string | null | undefined): string {
  const value = String(raw || '')
    .trim()
    .replace(/^HLB[\s\-_:]*/i, '')
    .replace(/\s+/g, '')
    .toUpperCase();
  // "42", "042" and "0042" are the same HLB — store 1–4 digit codes as 4 digits.
  return /^\d{1,4}$/.test(value) ? value.padStart(4, '0') : value;
}

export function formatInrFromPaise(pricePaise: number): string {
  const rupees = pricePaise / 100;
  return Number.isInteger(rupees) ? `₹${rupees}` : `₹${rupees.toFixed(2)}`;
}

export function planFromServer(record: any, fallback: PhaseTwoPlanConfig = PHASE_TWO_PLAN): PhaseTwoPlanConfig {
  if (!record || typeof record !== 'object') return fallback;
  const pricePaise = typeof record.price_paise === 'number' && record.price_paise > 0
    ? Math.round(record.price_paise)
    : fallback.pricePaise;
  return {
    planCode: typeof record.plan_code === 'string' && record.plan_code ? record.plan_code : fallback.planCode,
    displayName: typeof record.display_name === 'string' && record.display_name ? record.display_name : fallback.displayName,
    pricePaise,
    priceInr: Number((pricePaise / 100).toFixed(2)),
    householdScans: typeof record.households_per_pack === 'number' && record.households_per_pack > 0
      ? Math.round(record.households_per_pack)
      : fallback.householdScans,
    trialHouseholdsPerHlb: typeof record.trial_households_per_hlb === 'number' && record.trial_households_per_hlb >= 0
      ? Math.round(record.trial_households_per_hlb)
      : fallback.trialHouseholdsPerHlb,
    membersPerHousehold: typeof record.members_per_household === 'number' && record.members_per_household > 0
      ? Math.round(record.members_per_household)
      : fallback.membersPerHousehold,
    currency: typeof record.currency === 'string' && record.currency ? record.currency : fallback.currency,
  };
}

/** Allow only same-origin relative paths for post-auth redirects (blocks open redirects). */
export function safeReturnPath(raw: string | null | undefined, fallback = '/app'): string {
  if (!raw || typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.startsWith('/\\')) {
    return fallback;
  }
  return trimmed;
}

export type MemberSource = 'manual' | 'ocr' | 'ai' | 'sample';
export type FamilyStatus = 'draft' | 'reviewed';

export interface FamilyMember {
  id: string;
  isHead: boolean;
  source: MemberSource;
  fields: Record<string, string>;
  createdAt: string;
  updatedAt: string;
  /** Set when the enumerator confirmed this member's card (✓ / swipe right). */
  reviewedAt?: string;
}

export interface PhaseTwoDocument {
  id: string;
  hlb: string;
  familyId?: string;
  memberId?: string;
  documentNumber: string;
  documentType?: string;
  extractionTier?: string;
  fileName: string;
  extractedText: string;
  createdAt: string;
}

export interface AuditEntry {
  id: string;
  action: 'created' | 'updated' | 'scanned' | 'reviewed';
  at: string;
  note: string;
}

export interface FamilyRecord {
  id: string;
  hlb: string;
  name: string;
  headMemberId: string;
  members: FamilyMember[];
  documents: PhaseTwoDocument[];
  status: FamilyStatus;
  isSample?: boolean;
  createdAt: string;
  updatedAt: string;
  audit: AuditEntry[];
}

export interface HlbEntitlement {
  id?: string;
  trialUsed: number;
  trialLimit: number;
  paidCredits: number;
  paidCreditsUsed?: number;
  packsPurchased?: number;
  paid: boolean;
  paymentStatus?: string;
  updatedAt: string;
}

export const PHASE_TWO_CONSENT_VERSION = 2;
export const PHASE_TWO_POLICY_VERSION = '2026-12-phase2-v2';

export interface ConsentAcknowledgements {
  purposeArrangementNotVerification: boolean;
  onDeviceOcrAndVaultEncryption: boolean;
  sensitiveIdsRedactedByDefault: boolean;
  revocableAndRetentionBound: boolean;
}

export interface ConsentRecord {
  hlb: string;
  givenAt: string;
  version: number;
  policyVersion?: string;
  retentionDays?: number;
  acknowledgements?: ConsentAcknowledgements;
  respondentConsentConfirmed?: boolean;
  revokedAt?: string | null;
}

export function isActiveConsent(record: ConsentRecord | null | undefined): boolean {
  if (!record || record.revokedAt) return false;
  if ((record.version ?? 0) < PHASE_TWO_CONSENT_VERSION) return false;
  if (!record.respondentConsentConfirmed) return false;
  const ack = record.acknowledgements;
  if (!ack) return false;
  return Boolean(
    ack.purposeArrangementNotVerification &&
    ack.onDeviceOcrAndVaultEncryption &&
    ack.sensitiveIdsRedactedByDefault &&
    ack.revocableAndRetentionBound,
  );
}

export function createConsentRecord(
  hlb: string,
  retentionDays: number,
  acknowledgements: ConsentAcknowledgements,
  respondentConsentConfirmed: boolean,
): ConsentRecord {
  return {
    hlb: normalizeHlb(hlb) || hlb,
    givenAt: new Date().toISOString(),
    version: PHASE_TWO_CONSENT_VERSION,
    policyVersion: PHASE_TWO_POLICY_VERSION,
    retentionDays: Math.max(1, Math.min(365, Math.round(retentionDays || 30))),
    acknowledgements,
    respondentConsentConfirmed,
    revokedAt: null,
  };
}

export interface PhaseTwoState {
  families: FamilyRecord[];
  entitlements: Record<string, HlbEntitlement>;
  consents: Record<string, ConsentRecord>;
}

export interface FieldDefinition {
  key: string;
  hindi: string;
  english: string;
  type?: 'text' | 'date' | 'number' | 'select' | 'textarea';
  options?: string[];
  placeholder?: string;
  help?: string;
  conditional?: 'married-woman' | 'ever-married-woman';
}

export interface MemberSection {
  id: string;
  title: string;
  englishTitle: string;
  description: string;
  fields: FieldDefinition[];
}

const yesNo = ['Yes', 'No', 'Not sure'];
const genderOptions = ['Male', 'Female', 'Other', 'Prefer not to say'];
const relationOptions = [
  'Head / मुखिया',
  'Spouse / पति/पत्नी',
  'Son / पुत्र',
  'Daughter / पुत्री',
  'Father / पिता',
  'Mother / माता',
  'Brother / भाई',
  'Sister / बहन',
  'Daughter-in-law / बहू',
  'Son-in-law / दामाद',
  'Father-in-law / ससुर',
  'Mother-in-law / सास',
  'Grandson / पोता',
  'Granddaughter / पोती',
  'Grandchild / पोता/पोती',
  'Grandfather / दादा',
  'Grandmother / दादी',
  'Brother-in-law / देवर/जेठ/साला',
  'Sister-in-law / भाभी/ननद/साली',
  'Uncle / चाचा/ताऊ/मामा',
  'Aunt / चाची/ताई/मामी',
  'Nephew / भतीजा/भांजा',
  'Niece / भतीजी/भांजी',
  'Cousin / चचेरा/ममेरा भाई-बहन',
  'Other relative / अन्य रिश्तेदार',
  'Not related / संबंधित नहीं',
];

/**
 * The editor is intentionally organised by the question areas in the source
 * document. Keys are stable English identifiers; the Hindi labels are the
 * labels shown to the user.
 */
export const MEMBER_SECTIONS: MemberSection[] = [
  {
    id: 'identity',
    title: 'व्यक्ति की पहचान',
    englishTitle: 'Identity & family',
    description: 'Name, relationship to the head, and basic personal details.',
    fields: [
      { key: 'name', hindi: 'व्यक्ति का नाम', english: 'Name of the person', placeholder: 'Full name' },
      { key: 'relationToHead', hindi: 'मुखिया से संबंध', english: 'Relationship to the head', type: 'select', options: relationOptions },
      { key: 'gender', hindi: 'लिंग', english: 'Gender', type: 'select', options: genderOptions },
      { key: 'dateOfBirth', hindi: 'जन्म तिथि', english: 'Date of birth', type: 'date', help: 'Age in completed years is calculated automatically.' },
      { key: 'age', hindi: 'आयु (पूर्ण वर्षों में)', english: 'Age (completed years)', type: 'number', placeholder: 'Calculated from date of birth' },
      { key: 'maritalStatus', hindi: 'वर्तमान वैवाहिक स्थिति', english: 'Current marital status', type: 'select', options: ['Unmarried', 'Currently married', 'Widowed', 'Divorced', 'Separated'] },
      { key: 'ageAtMarriage', hindi: 'विवाह के समय आयु (पूर्ण वर्षों में)', english: 'Age at marriage (completed years)', type: 'number' },
      { key: 'spouseName', hindi: 'पति/पत्नी का नाम', english: 'Name of spouse', placeholder: 'If applicable' },
    ],
  },
  {
    id: 'personal',
    title: 'व्यक्तिगत एवं सामाजिक जानकारी',
    englishTitle: 'Personal & social details',
    description: 'Background, family details, languages and accessibility.',
    fields: [
      { key: 'nationality', hindi: 'घोषित राष्ट्रीयता', english: 'Declared nationality', placeholder: 'e.g. Indian' },
      { key: 'religion', hindi: 'धर्म', english: 'Religion', placeholder: 'Religion' },
      { key: 'caste', hindi: 'अनुसूचित जाति (अ.जा.)/अनुसूचित जनजाति (अ.ज.जा.)/जाति', english: 'SC / ST / caste', placeholder: 'Category or caste, if declared' },
      { key: 'fatherDetails', hindi: 'पिता का विवरण', english: 'Father’s details', type: 'textarea', placeholder: 'Name and other available details' },
      { key: 'motherDetails', hindi: 'माता का विवरण', english: 'Mother’s details', type: 'textarea', placeholder: 'Name and other available details' },
      { key: 'disability', hindi: 'निःशक्तता', english: 'Disability', type: 'select', options: ['None', 'Visual', 'Hearing', 'Speech', 'Physical', 'Intellectual', 'Multiple', 'Other', 'Not stated'] },
      { key: 'languages', hindi: 'मातृभाषा एवं अन्य भाषाओं का ज्ञान', english: 'Mother tongue and other languages known', type: 'textarea', placeholder: 'e.g. Hindi, English' },
      { key: 'literacy', hindi: 'साक्षरता', english: 'Literacy status', type: 'select', options: ['Literate', 'Illiterate', 'Not stated'] },
      { key: 'digitalLiteracy', hindi: 'डिजिटल साक्षरता की स्थिति', english: 'Digital literacy status', type: 'select', options: ['Digitally literate', 'Not digitally literate', 'Not stated'] },
    ],
  },
  {
    id: 'education',
    title: 'शिक्षा',
    englishTitle: 'Education',
    description: 'Current learning and the highest level completed.',
    fields: [
      { key: 'educationStatus', hindi: 'शैक्षणिक संस्थान में शिक्षा ग्रहण की स्थिति', english: 'Attendance at an educational institution', type: 'select', options: ['Currently attending', 'Not attending', 'Not applicable', 'Not stated'] },
      { key: 'highestEducation', hindi: 'प्राप्त शिक्षा का उच्चतम स्तर', english: 'Highest level of education obtained', placeholder: 'e.g. Intermediate, Graduate' },
      { key: 'educationStream', hindi: 'संकाय/विषय', english: 'Stream / subject', placeholder: 'e.g. Science, Commerce, Arts' },
    ],
  },
  {
    id: 'work',
    title: 'कामकाज एवं आर्थिक क्रियाकलाप',
    englishTitle: 'Work & economic activity',
    description: 'Work in the last year, occupation, and availability for work.',
    fields: [
      { key: 'workedLastYear', hindi: 'पिछले वर्ष किसी भी समय कोई कामकाज किया', english: 'Did any work at any time last year?', type: 'select', options: yesNo },
      { key: 'economicCategory', hindi: 'आर्थिक क्रियाकलाप की श्रेणी', english: 'Category of economic activity', type: 'select', options: ['Worker', 'Non-worker', 'Short-term worker', 'Semi-short-term worker', 'Not stated'] },
      { key: 'occupation', hindi: 'व्यवसाय', english: 'Occupation', type: 'select', options: ['Private worker', 'Factory worker', 'Salaried employee', 'Self-employed', 'Farmer', 'Homemaker', 'Student', 'Not working', 'Other'] },
      { key: 'industry', hindi: 'उद्योग, व्यापार अथवा सेवा का स्वरूप', english: 'Nature of industry, trade or service', placeholder: 'e.g. Factory / manufacturing' },
      { key: 'workerClass', hindi: 'कर्मी का वर्ग', english: 'Class of worker', type: 'select', options: ['Regular employee', 'Contract worker', 'Casual worker', 'Self-employed', 'Private worker', 'Not applicable'] },
      { key: 'nonEconomicActivity', hindi: 'गैर-आर्थिक क्रियाकलाप (अल्पकालिक, अर्ध-अल्पकालिक और गैर-कर्मी के लिए)', english: 'Non-economic activity (short-term, semi-short-term and non-workers)', type: 'textarea' },
      { key: 'seekingWork', hindi: 'काम की खोज में अथवा काम के लिए उपलब्ध (अल्पकालिक, अर्ध-अल्पकालिक और गैर-कर्मी के लिए)', english: 'Seeking or available for work (short-term, semi-short-term and non-workers)', type: 'textarea' },
      { key: 'commute', hindi: 'कार्यस्थल तक की यात्रा', english: 'Travel to workplace', placeholder: 'Mode and approximate distance' },
    ],
  },
  {
    id: 'places',
    title: 'जन्म एवं निवास',
    englishTitle: 'Places & migration',
    description: 'Birthplace, previous residence and migration history.',
    fields: [
      { key: 'birthPlace', hindi: 'जन्म स्थान', english: 'Place of birth', placeholder: 'Village/town and district' },
      { key: 'previousResidence', hindi: 'पूर्व निवास स्थान', english: 'Previous place of residence', placeholder: 'Previous village/town' },
      { key: 'migrationReason', hindi: 'स्थान परिवर्तन का कारण', english: 'Reason for change of residence', type: 'textarea' },
      { key: 'residenceDuration', hindi: 'स्थान परिवर्तन के पश्चात इस गाँव/नगर में निवास की अवधि', english: 'Duration of residence here after moving', placeholder: 'e.g. 5 years' },
      { key: 'permanentAddress', hindi: 'स्थायी निवास स्थान का पता', english: 'Permanent residential address', type: 'textarea' },
    ],
  },
  {
    id: 'family-children',
    title: 'बच्चे',
    englishTitle: 'Children',
    description: 'These questions apply only where the stated condition is met.',
    fields: [
      { key: 'currentLivingChildren', hindi: 'वर्तमान में जीवित बच्चों की संख्या', english: 'Currently living children', type: 'number', conditional: 'ever-married-woman', help: 'Only for currently married, widowed, divorced and separated women.' },
      { key: 'everBornChildren', hindi: 'कभी भी जीवित पैदा हुए बच्चों की संख्या', english: 'Children ever born alive', type: 'number', conditional: 'ever-married-woman', help: 'Only for currently married, widowed, divorced and separated women.' },
      { key: 'childrenLastYear', hindi: 'पिछले एक वर्ष के दौरान जीवित पैदा हुए बच्चों की संख्या', english: 'Children born alive in the last year', type: 'number', conditional: 'married-woman', help: 'Only for currently married women.' },
    ],
  },
  {
    id: 'identifiers',
    title: 'स्वास्थ्य एवं पहचान दस्तावेज',
    englishTitle: 'Health & identifiers',
    description: 'Vaccination, accounts and optional identity numbers.',
    fields: [
      { key: 'covidVaccinationPlace', hindi: 'कोविड-19 टीकाकरण का स्थान', english: 'Place of COVID-19 vaccination', placeholder: 'Vaccination centre, if known' },
      { key: 'bankAccounts', hindi: 'बैंक खातों की कुल संख्या', english: 'Total number of bank accounts', type: 'number' },
      { key: 'mobileNumber', hindi: 'मोबाइल नंबर (यदि उपलब्ध हो)', english: 'Mobile number (if available)', placeholder: '10-digit mobile number' },
      { key: 'aadhaarNumber', hindi: 'आधार नंबर (यदि उपलब्ध हो)', english: 'Aadhaar number (if available)', placeholder: '12 digits — handle with care' },
      { key: 'voterIdNumber', hindi: 'वोटर आईडी नंबर (यदि उपलब्ध हो)', english: 'Voter ID number (if available)', placeholder: 'If available' },
      { key: 'passportNumber', hindi: 'पासपोर्ट नंबर (यदि भारतीय पासपोर्ट धारक हैं)', english: 'Passport number (if an Indian passport holder)', placeholder: 'If applicable' },
      { key: 'drivingLicence', hindi: 'ड्राइविंग लाइसेंस की उपलब्धता', english: 'Driving licence availability', type: 'select', options: ['Available', 'Not available', 'Not stated'] },
    ],
  },
];

export const ALL_MEMBER_FIELDS = MEMBER_SECTIONS.flatMap(section => section.fields);

export function makeId(prefix = 'id'): string {
  const random = typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : Math.random().toString(36).slice(2) + Date.now().toString(36);
  return `${prefix}_${random}`;
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function emptyMemberFields(): Record<string, string> {
  return Object.fromEntries(ALL_MEMBER_FIELDS.map(field => [field.key, '']));
}

export function createMember(isHead = false, source: MemberSource = 'manual'): FamilyMember {
  const timestamp = nowIso();
  return {
    id: makeId('member'),
    isHead,
    source,
    fields: emptyMemberFields(),
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

export function memberName(member: FamilyMember): string {
  return member.fields.name?.trim() || 'Unnamed member';
}

export function memberAge(member: FamilyMember): string {
  const dob = member.fields.dateOfBirth?.trim();
  const fallbackAge = (): string => {
    const raw = member.fields.age?.trim();
    if (raw !== undefined && raw !== '' && /^\d{1,3}$/.test(raw)) {
      const n = Number.parseInt(raw, 10);
      if (n >= 0 && n < 130) return String(n);
    }
    return '—';
  };
  if (!dob) return fallbackAge();
  const iso = /^\d{4}-\d{2}-\d{2}$/.test(dob) ? dob : parseDate(dob);
  if (!iso) return fallbackAge();
  const birth = new Date(`${iso}T00:00:00`);
  if (Number.isNaN(birth.getTime())) return fallbackAge();
  const today = new Date();
  let age = today.getFullYear() - birth.getFullYear();
  const month = today.getMonth() - birth.getMonth();
  if (month < 0 || (month === 0 && today.getDate() < birth.getDate())) age -= 1;
  return age >= 0 && age < 130 ? String(age) : fallbackAge();
}

export function createFamily(hlb: string, head?: FamilyMember): FamilyRecord {
  const timestamp = nowIso();
  const headMember = head || createMember(true);
  headMember.isHead = true;
  return {
    id: makeId('family'),
    hlb,
    name: memberName(headMember) === 'Unnamed member' ? 'New household' : `${memberName(headMember)} family`,
    headMemberId: headMember.id,
    members: [headMember],
    documents: [],
    status: 'draft',
    createdAt: timestamp,
    updatedAt: timestamp,
    audit: [{ id: makeId('audit'), action: 'created', at: timestamp, note: `Household created for HLB ${hlb}` }],
  };
}

export function createSampleFamily(hlb = '0042'): FamilyRecord {
  const head = createMember(true, 'sample');
  head.fields = {
    ...head.fields,
    name: 'रामुआ / Ramua',
    relationToHead: 'Head / मुखिया',
    gender: 'Male',
    dateOfBirth: '1988-06-14',
    age: '38',
    maritalStatus: 'Currently married',
    ageAtMarriage: '24',
    spouseName: 'सीता / Sita',
    nationality: 'Indian',
    religion: 'Hindu',
    caste: 'General',
    fatherDetails: 'स्व. राम लाल (sample)',
    motherDetails: 'कमला देवी (sample)',
    disability: 'None',
    languages: 'Hindi, English',
    literacy: 'Literate',
    digitalLiteracy: 'Digitally literate',
    educationStatus: 'Not attending',
    highestEducation: 'Intermediate',
    educationStream: 'Science',
    workedLastYear: 'Yes',
    economicCategory: 'Worker',
    occupation: 'Private worker',
    industry: 'Factory / manufacturing',
    workerClass: 'Private worker',
    nonEconomicActivity: '—',
    seekingWork: 'No',
    commute: 'Walk, 10 minutes',
    birthPlace: 'सीतापुर, उत्तर प्रदेश (sample)',
    previousResidence: 'सीतापुर, उत्तर प्रदेश (sample)',
    migrationReason: 'Not migrated',
    residenceDuration: 'Since birth',
    permanentAddress: 'Sample address — replace with the household address',
    currentLivingChildren: '2',
    everBornChildren: '2',
    childrenLastYear: '0',
    covidVaccinationPlace: 'District hospital (sample)',
    bankAccounts: '1',
    mobileNumber: '98765 43210',
    aadhaarNumber: 'XXXX XXXX 1234',
    voterIdNumber: 'SMPL1234',
    passportNumber: '',
    drivingLicence: 'Available',
  };
  // Do not put a real-looking permanent address in the preview.
  head.fields.permanentAddress = 'Sample address — replace with the household address';

  const spouse = createMember(false, 'sample');
  spouse.fields = {
    ...spouse.fields,
    name: 'सीता / Sita',
    relationToHead: 'Spouse / पति/पत्नी',
    gender: 'Female',
    dateOfBirth: '1992-02-08',
    age: '34',
    maritalStatus: 'Currently married',
    ageAtMarriage: '24',
    spouseName: 'रामुआ / Ramua',
    nationality: 'Indian',
    religion: 'Hindu',
    caste: 'General',
    fatherDetails: 'राम प्रसाद (sample)',
    motherDetails: 'सावित्री देवी (sample)',
    disability: 'None',
    languages: 'Hindi',
    literacy: 'Literate',
    digitalLiteracy: 'Not digitally literate',
    educationStatus: 'Not attending',
    highestEducation: 'Primary',
    educationStream: '—',
    workedLastYear: 'No',
    economicCategory: 'Non-worker',
    occupation: 'Homemaker',
    industry: '—',
    workerClass: 'Not applicable',
    nonEconomicActivity: 'Household duties',
    seekingWork: 'No',
    commute: 'Not applicable',
    birthPlace: 'सीतापुर, उत्तर प्रदेश (sample)',
    previousResidence: 'सीतापुर, उत्तर प्रदेश (sample)',
    migrationReason: 'Not migrated',
    residenceDuration: 'Since birth',
    permanentAddress: 'Sample address — replace with the household address',
    currentLivingChildren: '2',
    everBornChildren: '2',
    childrenLastYear: '0',
    covidVaccinationPlace: 'District hospital (sample)',
    bankAccounts: '1',
    mobileNumber: '',
    aadhaarNumber: '',
    voterIdNumber: '',
    passportNumber: '',
    drivingLicence: 'Not available',
  };

  const child = createMember(false, 'sample');
  child.fields = {
    ...child.fields,
    name: 'अर्णव / Arnav',
    relationToHead: 'Son / पुत्र',
    gender: 'Male',
    dateOfBirth: '2018-09-20',
    age: '8',
    maritalStatus: 'Unmarried',
    nationality: 'Indian',
    religion: 'Hindu',
    caste: 'General',
    fatherDetails: 'रामुआ / Ramua',
    motherDetails: 'सीता / Sita',
    disability: 'None',
    languages: 'Hindi',
    literacy: 'Literate',
    digitalLiteracy: 'Not digitally literate',
    educationStatus: 'Currently attending',
    highestEducation: 'Primary',
    educationStream: 'General',
    workedLastYear: 'No',
    economicCategory: 'Non-worker',
    occupation: 'Student',
    industry: '—',
    workerClass: 'Not applicable',
    nonEconomicActivity: 'Study',
    seekingWork: 'Not applicable',
    commute: 'School, 5 minutes on foot',
    birthPlace: 'सीतापुर, उत्तर प्रदेश (sample)',
    previousResidence: 'सीतापुर, उत्तर प्रदेश (sample)',
    migrationReason: 'Not migrated',
    residenceDuration: 'Since birth',
    permanentAddress: 'Sample address — replace with the household address',
    covidVaccinationPlace: 'District hospital (sample)',
    bankAccounts: '0',
    drivingLicence: 'Not available',
  };

  const timestamp = nowIso();
  return {
    id: makeId('family'),
    hlb,
    name: 'रामुआ family · sample',
    headMemberId: head.id,
    members: [head, spouse, child],
    documents: [],
    status: 'reviewed',
    isSample: true,
    createdAt: timestamp,
    updatedAt: timestamp,
    audit: [{ id: makeId('audit'), action: 'created', at: timestamp, note: 'Fictional preview household — not a saved real record' }],
  };
}

export function emptyPhaseTwoState(): PhaseTwoState {
  return { families: [], entitlements: {}, consents: {} };
}

export function getEntitlement(
  state: PhaseTwoState,
  hlb: string,
  plan: PhaseTwoPlanConfig = PHASE_TWO_PLAN,
): HlbEntitlement {
  const norm = normalizeHlb(hlb) || hlb;
  const fallback: HlbEntitlement = {
    trialUsed: 0,
    trialLimit: plan.trialHouseholdsPerHlb,
    paidCredits: 0,
    paidCreditsUsed: 0,
    packsPurchased: 0,
    paid: false,
    paymentStatus: 'trial',
    updatedAt: nowIso(),
  };
  const existing = state.entitlements[norm] || state.entitlements[hlb];
  return existing ? { ...fallback, ...existing } : fallback;
}

export function entitlementFromServer(record: any, fallback: HlbEntitlement): HlbEntitlement {
  if (!record || typeof record !== 'object') return fallback;
  return {
    id: typeof record.id === 'string' ? record.id : fallback.id,
    trialUsed: typeof record.trial_used === 'number' ? Math.max(record.trial_used, fallback.trialUsed) : fallback.trialUsed,
    trialLimit: typeof record.trial_limit === 'number' ? record.trial_limit : fallback.trialLimit,
    paidCredits: typeof record.paid_credits === 'number' ? record.paid_credits : fallback.paidCredits,
    paidCreditsUsed: typeof record.paid_credits_used === 'number' ? record.paid_credits_used : (fallback.paidCreditsUsed ?? 0),
    packsPurchased: typeof record.packs_purchased === 'number' ? record.packs_purchased : (fallback.packsPurchased ?? 0),
    paid: Boolean(record.paid),
    paymentStatus: typeof record.payment_status === 'string' ? record.payment_status : fallback.paymentStatus,
    updatedAt: record.updated_at || fallback.updatedAt,
  };
}

export function trialRemaining(entitlement: HlbEntitlement): number {
  return Math.max(0, entitlement.trialLimit - entitlement.trialUsed);
}

/** Shared free-household pool limit for the entire user account (across all 3 HLBs). */
export function accountTrialLimit(plan: PhaseTwoPlanConfig = PHASE_TWO_PLAN): number {
  return Math.max(0, plan.trialHouseholdsPerHlb);
}

/** Total free households already consumed across EVERY HLB on this user account. */
export function accountTrialUsed(state: PhaseTwoState): number {
  const seen = new Set<string>();
  let total = 0;
  for (const [rawHlb, ent] of Object.entries(state.entitlements)) {
    const key = normalizeHlb(rawHlb) || rawHlb;
    if (seen.has(key)) continue;
    seen.add(key);
    total += Math.max(0, ent?.trialUsed ?? 0);
  }
  return total;
}

/** Remaining free households in the account's shared 10-household pool across all HLBs. */
export function accountTrialRemaining(
  state: PhaseTwoState,
  plan: PhaseTwoPlanConfig = PHASE_TWO_PLAN,
): number {
  return Math.max(0, accountTrialLimit(plan) - accountTrialUsed(state));
}

/** Remaining free households usable on a specific HLB (0 when account pool is spent or HLB trial_limit is 0). */
export function hlbAccountTrialRemaining(
  state: PhaseTwoState,
  hlb: string,
  plan: PhaseTwoPlanConfig = PHASE_TWO_PLAN,
): number {
  const entitlement = getEntitlement(state, hlb, plan);
  if (entitlement.trialLimit <= 0) return 0;
  return accountTrialRemaining(state, plan);
}

export function canStartHousehold(entitlement: HlbEntitlement): boolean {
  return entitlement.paidCredits > 0 || trialRemaining(entitlement) > 0;
}

/** Whether a new household can be started on `hlb` using the shared 10-free account pool or paid credits. */
export function canStartHouseholdForAccount(
  state: PhaseTwoState,
  hlb: string,
  plan: PhaseTwoPlanConfig = PHASE_TWO_PLAN,
): boolean {
  const entitlement = getEntitlement(state, hlb, plan);
  return entitlement.paidCredits > 0 || hlbAccountTrialRemaining(state, hlb, plan) > 0;
}

/** Each household covers up to `limit` distinct member records (default 10). Existing records are
 * never truncated; this only prevents adding another member to a full house. */
export function canAddMember(
  family: FamilyRecord,
  limit: number = PHASE_TWO_PLAN.membersPerHousehold,
): boolean {
  return family.members.length < limit;
}

/** Allocate one household from the account's shared 10-free pool first, then paid credits on `hlb`. */
export function allocateHouseholdForAccount(
  state: PhaseTwoState,
  hlb: string,
  plan: PhaseTwoPlanConfig = PHASE_TWO_PLAN,
): {
  entitlement: HlbEntitlement;
  method: 'trial' | 'paid';
  accountTrialUsed: number;
  accountTrialRemaining: number;
} | null {
  const entitlement = getEntitlement(state, hlb, plan);
  const usedBefore = accountTrialUsed(state);
  const limit = accountTrialLimit(plan);

  if (entitlement.trialLimit > 0 && usedBefore < limit) {
    return {
      entitlement: { ...entitlement, trialUsed: entitlement.trialUsed + 1, updatedAt: nowIso() },
      method: 'trial',
      accountTrialUsed: usedBefore + 1,
      accountTrialRemaining: Math.max(0, limit - (usedBefore + 1)),
    };
  }
  if (entitlement.paidCredits > 0) {
    return {
      entitlement: {
        ...entitlement,
        paidCredits: entitlement.paidCredits - 1,
        paidCreditsUsed: (entitlement.paidCreditsUsed ?? 0) + 1,
        updatedAt: nowIso(),
      },
      method: 'paid',
      accountTrialUsed: usedBefore,
      accountTrialRemaining: Math.max(0, limit - usedBefore),
    };
  }
  return null;
}

/** Legacy per-entitlement allocator kept for unit-test compatibility. */
export function allocateHousehold(entitlement: HlbEntitlement): { entitlement: HlbEntitlement; method: 'trial' | 'paid' } | null {
  if (trialRemaining(entitlement) > 0) {
    return {
      entitlement: { ...entitlement, trialUsed: entitlement.trialUsed + 1, updatedAt: nowIso() },
      method: 'trial',
    };
  }
  if (entitlement.paidCredits > 0) {
    return {
      entitlement: {
        ...entitlement,
        paidCredits: entitlement.paidCredits - 1,
        paidCreditsUsed: (entitlement.paidCreditsUsed ?? 0) + 1,
        updatedAt: nowIso(),
      },
      method: 'paid',
    };
  }
  return null;
}

// Register order has ONE source of truth: orderMembersForRegister in family-tree.ts
// (Head -> spouse -> children -> children-in-law -> grandchildren -> parents -> parents-in-law
// -> grandparents -> siblings -> other relatives -> not related; age-desc inside each group).
// This import closes a phase-two <-> family-tree ES-module cycle that is safe because neither
// module reads the other's bindings at evaluation time (only inside function bodies) — see the
// note at the top of family-tree.ts. It is placed here to keep this edit local to sortMembers.
import { orderMembersForRegister } from './family-tree';

export function sortMembers(members: FamilyMember[]): FamilyMember[] {
  return orderMembersForRegister(members);
}

export function familyHead(family: FamilyRecord): FamilyMember | undefined {
  return family.members.find(member => member.id === family.headMemberId) || family.members[0];
}

export function familyMemberCount(families: FamilyRecord[], hlb?: string): number {
  return families.filter(family => !hlb || family.hlb === hlb).reduce((total, family) => total + family.members.length, 0);
}

export function householdCount(families: FamilyRecord[], hlb?: string): number {
  return families.filter(family => (!hlb || family.hlb === hlb) && !family.isSample).length;
}

export function parseDate(value: string): string {
  const match = value.match(/\b(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})\b/);
  if (match) return `${match[1]}-${match[2].padStart(2, '0')}-${match[3].padStart(2, '0')}`;
  const indian = value.match(/\b(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})\b/);
  if (indian) return `${indian[3]}-${indian[2].padStart(2, '0')}-${indian[1].padStart(2, '0')}`;
  return '';
}

export interface DetailSuggestion {
  key: string;
  label: string;
  value: string;
  confidence: 'high' | 'medium' | 'low';
}

/**
 * A deterministic, on-device first pass for raw notes. It deliberately returns
 * suggestions instead of silently writing values; a person reviews them before
 * a member is saved. This also gives the UI a useful offline fallback.
 */
export function organiseRawDetails(raw: string): { fields: Record<string, string>; suggestions: DetailSuggestion[] } {
  const text = raw.trim();
  const lower = text.toLowerCase();
  const fields: Record<string, string> = {};
  const suggestions: DetailSuggestion[] = [];
  const add = (key: string, value: string, confidence: DetailSuggestion['confidence'] = 'medium') => {
    if (!value || fields[key]) return;
    fields[key] = value;
    const definition = ALL_MEMBER_FIELDS.find(field => field.key === key);
    suggestions.push({ key, label: definition?.english || key, value, confidence });
  };

  const isHeaderNoise = (value: string): boolean => {
    const v = value.trim();
    if (!v) return true;
    return /^(?:of\s+parents|permanent\s+address|address\s+of\s+parents|time\s+of\s+birth|at\s+the\s+time|date\s+of\s+(?:birth|registration|issue)|place\s+of\s+birth|name\s+of\s+(?:mother|father)|aadhaar\s+number\s+of|registration\s+number|remarks\s*\(if\s+any\))\b/i.test(v);
  };

  const labelled = (labels: string[]): string => {
    for (const label of labels) {
      const escapedLabel = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const expression = new RegExp(`(?:^|\\n|\\b)${escapedLabel}(?![A-Za-z])\\s*[:\\-]?\\s*([^\\n\\r]+)`, 'i');
      const match = text.match(expression);
      if (!match?.[1]?.trim()) continue;
      // Stop at wide multi-column gaps (3+ spaces) or pipe delimiters so right-column labels don't bleed in.
      const colValue = match[1].split(/\s{3,}|\s*\|\s*/)[0].trim().replace(/[.,;]+$/, '');
      if (colValue && !isHeaderNoise(colValue)) return colValue;
    }
    return '';
  };

  const named = labelled(['name', 'नाम', 'व्यक्ति का नाम']);
  if (named) add('name', named, 'high');
  else {
    const opening = text.match(/^\s*([A-Za-z\u0900-\u097F][A-Za-z\u0900-\u097F .'-]{1,50}?)\s+(?:works|work|is|का|की)\b/i);
    if (opening?.[1]) add('name', opening[1].trim(), 'medium');
  }

  const relation = labelled(['relation to head', 'relationship', 'relation', 'मुखिया से संबंध']);
  if (relation) add('relationToHead', relation, 'high');
  else if (/\bwife\b/i.test(lower)) add('relationToHead', 'Spouse / पति/पत्नी', 'high');
  else if (/\bhusband\b/i.test(lower)) add('relationToHead', 'Spouse / पति/पत्नी', 'high');
  else if (/\bson\b/i.test(lower)) add('relationToHead', 'Son / पुत्र', 'high');
  else if (/\bdaughter\b/i.test(lower)) add('relationToHead', 'Daughter / पुत्री', 'high');

  if (/\bfemale\b|\bwoman\b|\bwife\b|\bमहिला\b/i.test(lower)) add('gender', 'Female', 'medium');
  else if (/\bmale\b|\bman\b|\bhusband\b|\bपुरुष\b/i.test(lower)) add('gender', 'Male', 'medium');

  const dob = labelled(['dob', 'date of birth', 'birth date', 'जन्म तिथि']);
  const parsedDob = dob ? parseDate(dob) : parseDate(text);
  if (parsedDob) add('dateOfBirth', parsedDob, 'high');
  const ageMatch = text.match(/(?:age|आयु)\s*[:\-]?\s*(\d{1,3})\s*(?:years|yrs|वर्ष)?/i)
    || text.match(/\b(\d{1,3})\s*(?:years|yrs)\b/i);
  if (ageMatch?.[1]) add('age', ageMatch[1], 'high');

  const marital = labelled(['marital status', 'marital', 'वैवाहिक स्थिति']);
  if (marital) add('maritalStatus', marital, 'medium');
  else if (/\bmarried\b|\bशादी\b/i.test(lower)) add('maritalStatus', 'Currently married', 'medium');
  const spouse = labelled(['spouse', 'husband', 'wife', 'पति', 'पत्नी']);
  if (spouse) add('spouseName', spouse, 'medium');

  const address = labelled(['address', 'permanent address', 'स्थायी निवास', 'पता']);
  if (address) add('permanentAddress', address, 'medium');
  const birthPlace = labelled(['birth place', 'place of birth', 'जन्म स्थान']);
  if (birthPlace) add('birthPlace', birthPlace, 'medium');
  const phone = text.match(/\b(?:mobile|phone|मोबाइल)\s*[:\-]?\s*([6-9]\d{9})\b/i) || text.match(/\b[6-9]\d{9}\b/);
  if (phone?.[1] || phone?.[0]) add('mobileNumber', (phone[1] || phone[0]).replace(/\s/g, ''), 'high');
  const aadhaar = text.match(/\b(?:aadhaar|आधार)\s*[:\-]?\s*(\d{4}[ -]?\d{4}[ -]?\d{4})\b/i);
  if (aadhaar?.[1]) add('aadhaarNumber', aadhaar[1], 'high');
  const voter = labelled(['voter id number', 'voter id', 'वोटर आईडी']);
  if (voter) add('voterIdNumber', voter, 'medium');
  const passport = labelled(['passport number', 'passport', 'पासपोर्ट']);
  if (passport) add('passportNumber', passport, 'medium');

  const explicitOccupation = labelled(['occupation', 'व्यवसाय']);
  const workPhrase = labelled(['works as', 'work as']);
  const normaliseOccupation = (value: string): string => {
    const cleaned = value.replace(/^(works as|work as|is a|is an)\s+/i, '').replace(/[.,;]+$/, '');
    if (/private\s+(?:worker|employee)|private\s+sector/i.test(cleaned)) return 'Private worker';
    if (/factory\s+worker|factory|manufactur/i.test(cleaned)) return 'Factory worker';
    if (/self\s*employed/i.test(cleaned)) return 'Self-employed';
    if (/homemaker|housewife/i.test(cleaned)) return 'Homemaker';
    if (/student/i.test(cleaned)) return 'Student';
    return cleaned;
  };
  if (explicitOccupation) {
    add('occupation', normaliseOccupation(explicitOccupation), 'high');
  } else if (/private\s+(?:worker|employee)|private\s+sector/i.test(lower)) {
    add('occupation', 'Private worker', 'high');
  } else if (/factory\s+worker|works?\s+(?:in|at)\s+(?:a\s+)?factory/i.test(lower)) {
    add('occupation', 'Factory worker', 'high');
  } else if (workPhrase) {
    add('occupation', normaliseOccupation(workPhrase), 'medium');
  } else if (/self\s*employed|अपना\s+काम/i.test(lower)) {
    add('occupation', 'Self-employed', 'high');
  } else if (/homemaker|housewife|गृहणी/i.test(lower)) {
    add('occupation', 'Homemaker', 'high');
  } else if (/student|अध्ययन/i.test(lower)) {
    add('occupation', 'Student', 'high');
  }

  if (/factory|manufactur/i.test(lower)) add('industry', 'Factory / manufacturing', 'high');
  if (/private\s+(?:worker|employee)|private\s+sector/i.test(lower)) {
    add('workerClass', 'Private worker', 'high');
    add('economicCategory', 'Worker', 'high');
  }
  if (/factory\s+worker|works?\s+(?:in|at)\s+(?:a\s+)?factory/i.test(lower)) {
    add('economicCategory', 'Worker', 'high');
    add('workerClass', 'Contract worker', 'medium');
  }
  if (/\bworks?\b|\bworker\b|\bemployee\b|\bfactory\b/i.test(lower)) add('workedLastYear', 'Yes', 'high');
  if (/not working|unemployed|नहीं करता/i.test(lower)) {
    add('workedLastYear', 'No', 'high');
    add('economicCategory', 'Non-worker', 'medium');
  }
  if (/hindi/i.test(lower)) add('languages', 'Hindi', 'medium');
  if (/english/i.test(lower) && fields.languages) fields.languages = `${fields.languages}, English`;

  return { fields, suggestions };
}

export function workOptionsForRawDetails(raw: string): string[] {
  const lower = raw.toLowerCase();
  const options = ['Private worker', 'Factory worker', 'Salaried employee', 'Self-employed', 'Farmer', 'Homemaker', 'Student', 'Not working'];
  if (/private|factory|salaried|self|farmer|homemaker|student|not working/.test(lower)) {
    return options.sort((a, b) => {
      const aMatch = lower.includes(a.toLowerCase().split(' ')[0]) ? 0 : 1;
      const bMatch = lower.includes(b.toLowerCase().split(' ')[0]) ? 0 : 1;
      return aMatch - bMatch;
    });
  }
  return options;
}

export function sampleDocumentText(): string {
  return [
    'Name: रामुआ / Ramua',
    'Relation to head: Head',
    'Gender: Male',
    'Date of birth: 14-06-1988',
    'Marital status: Currently married',
    'Spouse: सीता / Sita',
    'Occupation: Private worker in a factory',
    'Address: Sitapur, Uttar Pradesh',
    'Mobile: 9876543210',
    'Document number: DOC-0042-001',
  ].join('\n');
}

export function emptyPhaseTwoStateWithSample(hlb = '0042'): PhaseTwoState {
  const sample = createSampleFamily(hlb);
  return {
    ...emptyPhaseTwoState(),
    families: [sample],
    entitlements: {
      [hlb]: { trialUsed: 0, trialLimit: PHASE_TWO_PLAN.trialHouseholdsPerHlb, paidCredits: 0, paid: false, updatedAt: nowIso() },
    },
  };
}

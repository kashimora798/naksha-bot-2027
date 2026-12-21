export const PHASE_TWO_PLAN = {
  priceInr: 299,
  householdScans: 100,
  trialHouseholdsPerHlb: 10,
  membersPerHousehold: 10,
} as const;

export type MemberSource = 'manual' | 'ocr' | 'ai' | 'sample';
export type FamilyStatus = 'draft' | 'reviewed';

export interface FamilyMember {
  id: string;
  isHead: boolean;
  source: MemberSource;
  fields: Record<string, string>;
  createdAt: string;
  updatedAt: string;
}

export interface PhaseTwoDocument {
  id: string;
  hlb: string;
  familyId?: string;
  memberId?: string;
  documentNumber: string;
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
  paid: boolean;
  updatedAt: string;
}

export interface ConsentRecord {
  hlb: string;
  givenAt: string;
  version: number;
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
  'Grandchild / पोता/पोत्री',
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
  const dob = member.fields.dateOfBirth;
  if (!dob) return member.fields.age || '—';
  const birth = new Date(`${dob}T00:00:00`);
  if (Number.isNaN(birth.getTime())) return member.fields.age || '—';
  const today = new Date();
  let age = today.getFullYear() - birth.getFullYear();
  const month = today.getMonth() - birth.getMonth();
  if (month < 0 || (month === 0 && today.getDate() < birth.getDate())) age -= 1;
  return age >= 0 && age < 130 ? String(age) : member.fields.age || '—';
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

export function getEntitlement(state: PhaseTwoState, hlb: string): HlbEntitlement {
  const fallback: HlbEntitlement = {
    trialUsed: 0,
    trialLimit: PHASE_TWO_PLAN.trialHouseholdsPerHlb,
    paidCredits: 0,
    paid: false,
    updatedAt: nowIso(),
  };
  return state.entitlements[hlb] ? { ...fallback, ...state.entitlements[hlb] } : fallback;
}

export function trialRemaining(entitlement: HlbEntitlement): number {
  return Math.max(0, entitlement.trialLimit - entitlement.trialUsed);
}

export function canStartHousehold(entitlement: HlbEntitlement): boolean {
  return entitlement.paidCredits > 0 || trialRemaining(entitlement) > 0;
}

/** Each household scan covers up to ten member records. Existing records are
 * never truncated; this only prevents adding another member to a full house. */
export function canAddMember(family: FamilyRecord): boolean {
  return family.members.length < PHASE_TWO_PLAN.membersPerHousehold;
}

/** Allocate one household to the trial first, then to the paid scan pack. */
export function allocateHousehold(entitlement: HlbEntitlement): { entitlement: HlbEntitlement; method: 'trial' | 'paid' } | null {
  if (trialRemaining(entitlement) > 0) {
    return {
      entitlement: { ...entitlement, trialUsed: entitlement.trialUsed + 1, updatedAt: nowIso() },
      method: 'trial',
    };
  }
  if (entitlement.paidCredits > 0) {
    return {
      entitlement: { ...entitlement, paidCredits: entitlement.paidCredits - 1, updatedAt: nowIso() },
      method: 'paid',
    };
  }
  return null;
}

export function sortMembers(members: FamilyMember[]): FamilyMember[] {
  const relationRank = (member: FamilyMember): number => {
    if (member.isHead) return 0;
    const relation = (member.fields.relationToHead || '').toLowerCase();
    if (relation.includes('spouse') || relation.includes('पति') || relation.includes('पत्नी')) return 1;
    if (relation.includes('son') || relation.includes('daughter') || relation.includes('पुत्र') || relation.includes('पुत्री') || relation.includes('grandchild')) return 2;
    if (relation.includes('father') || relation.includes('mother') || relation.includes('पिता') || relation.includes('माता')) return 3;
    if (relation.includes('brother') || relation.includes('sister') || relation.includes('भाई') || relation.includes('बहन')) return 4;
    return 5;
  };
  return [...members].sort((a, b) => {
    const rank = relationRank(a) - relationRank(b);
    if (rank !== 0) return rank;
    const ageA = Number(memberAge(a)) || -1;
    const ageB = Number(memberAge(b)) || -1;
    return ageB - ageA || memberName(a).localeCompare(memberName(b));
  });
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

  const labelled = (labels: string[]): string => {
    for (const label of labels) {
      const escapedLabel = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const expression = new RegExp(`(?:^|\\n|\\b)${escapedLabel}(?![A-Za-z])\\s*[:\\-]?\\s*([^\\n\\r]+)`, 'i');
      const match = text.match(expression);
      if (match?.[1]?.trim()) return match[1].trim().replace(/[.,;]+$/, '');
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

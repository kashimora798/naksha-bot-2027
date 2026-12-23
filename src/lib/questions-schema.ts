import {
  ALL_MEMBER_FIELDS,
  MEMBER_SECTIONS,
  type FamilyMember,
  type FieldDefinition,
} from './phase-two';
import { isSensitiveIdField } from './phase-two-privacy';
// Only used inside functions (never at module top level) — see the cycle note in family-tree.ts.
import {
  KINSHIP_LABELS,
  foldMatchText,
  matchKinshipRole,
  type KinshipRole,
} from './family-tree';

export type QuestionSkipRule =
  | 'ever-married'
  | 'education-stream'
  | 'worker-details'
  | 'non-worker-details'
  | 'migration-details'
  | 'ever-married-woman'
  | 'married-woman';

export interface QuestionCodeOption {
  code: string;
  hindi: string;
  english: string;
  /** Value stored into member.fields[key] so existing schema & exports remain compatible. */
  value: string;
}

export interface QuestionDefinition extends FieldDefinition {
  /** Official bilingual question badge, e.g. "Q1" / "प्र. 1". */
  qCode: string;
  qHindi: string;
  /** Primary question number (1..40) on the authoritative 3-page Legal-size form. */
  questionNumber: number;
  /** Page 1 = Demographics & Literacy (Q1–Q17); Page 2 = Economic, Migration, Fertility & Docs (Q18–Q40). */
  pdfPage: 1 | 2;
  sectionId: string;
  sectionTitle: string;
  sectionEnglishTitle: string;
  skipRule?: QuestionSkipRule;
  /** True for government/financial identifiers redacted by default unless retention is authorized. */
  sensitiveId?: boolean;
  /** Quick tap code chips aligned with Page 3 of the Legal-size questionnaire PDF. */
  codeChips?: QuestionCodeOption[];
  /** Voice dictation hint shown in mobile card editor. */
  voicePromptHint?: string;
}

export interface QuestionVisibility {
  visible: boolean;
  skipReason?: string;
}

export interface MemberCompletionSummary {
  totalQuestions: number;
  applicableCount: number;
  skippedCount: number;
  filledCount: number;
  percent: number;
  unansweredKeys: string[];
}

interface QuestionMetaOverlay {
  qCode: string;
  qHindi: string;
  questionNumber: number;
  pdfPage: 1 | 2;
  skipRule?: QuestionSkipRule;
  codeChips?: QuestionCodeOption[];
  voicePromptHint?: string;
}

const QUESTION_META: Record<string, QuestionMetaOverlay> = {
  // ── Page 1: Demographics & Literacy (Q1–Q17) ──────────────────────────────
  name: {
    qCode: 'Q1',
    qHindi: 'प्र. 1',
    questionNumber: 1,
    pdfPage: 1,
    voicePromptHint: 'व्यक्ति का पूरा नाम बोलें (मुखिया से शुरू करें)',
  },
  relationToHead: {
    qCode: 'Q2',
    qHindi: 'प्र. 2',
    questionNumber: 2,
    pdfPage: 1,
    codeChips: [
      { code: '1', hindi: 'मुखिया', english: 'Head', value: 'Head / मुखिया' },
      { code: '2', hindi: 'पति/पत्नी', english: 'Spouse', value: 'Spouse / पति/पत्नी' },
      { code: '3', hindi: 'पुत्र', english: 'Son', value: 'Son / पुत्र' },
      { code: '3', hindi: 'पुत्री', english: 'Daughter', value: 'Daughter / पुत्री' },
      { code: '4', hindi: 'पिता', english: 'Father', value: 'Father / पिता' },
      { code: '4', hindi: 'माता', english: 'Mother', value: 'Mother / माता' },
      { code: '5', hindi: 'भाई', english: 'Brother', value: 'Brother / भाई' },
      { code: '5', hindi: 'बहन', english: 'Sister', value: 'Sister / बहन' },
      { code: '6', hindi: 'बहू', english: 'Daughter-in-law', value: 'Daughter-in-law / बहू' },
      { code: '6', hindi: 'अन्य रिश्तेदार', english: 'Other relative', value: 'Other relative / अन्य रिश्तेदार' },
      { code: '7', hindi: 'गैर-रिश्तेदार', english: 'Not related', value: 'Not related / संबंधित नहीं' },
    ],
  },
  gender: {
    qCode: 'Q3',
    qHindi: 'प्र. 3',
    questionNumber: 3,
    pdfPage: 1,
    codeChips: [
      { code: '1', hindi: 'पुरुष', english: 'Male', value: 'Male' },
      { code: '2', hindi: 'महिला', english: 'Female', value: 'Female' },
      { code: '3', hindi: 'ट्रांसजेंडर (TGP)', english: 'Other / TGP', value: 'Other' },
    ],
  },
  dateOfBirth: {
    qCode: 'Q4a',
    qHindi: 'प्र. 4क',
    questionNumber: 4,
    pdfPage: 1,
  },
  age: {
    qCode: 'Q4b',
    qHindi: 'प्र. 4ख',
    questionNumber: 4,
    pdfPage: 1,
    voicePromptHint: 'पूर्ण वर्षों में आयु (शिशु <1 वर्ष के लिए 0)',
  },
  maritalStatus: {
    qCode: 'Q5',
    qHindi: 'प्र. 5',
    questionNumber: 5,
    pdfPage: 1,
    codeChips: [
      { code: '1', hindi: 'अविवाहित', english: 'Unmarried', value: 'Unmarried' },
      { code: '2', hindi: 'वर्तमान में विवाहित', english: 'Currently married', value: 'Currently married' },
      { code: '3', hindi: 'विधवा/विधुर', english: 'Widowed', value: 'Widowed' },
      { code: '4', hindi: 'अलग', english: 'Separated', value: 'Separated' },
      { code: '5', hindi: 'तलाकशुदा', english: 'Divorced', value: 'Divorced' },
    ],
  },
  ageAtMarriage: {
    qCode: 'Q6',
    qHindi: 'प्र. 6',
    questionNumber: 6,
    pdfPage: 1,
    skipRule: 'ever-married',
  },
  spouseName: {
    qCode: 'Q7',
    qHindi: 'प्र. 7',
    questionNumber: 7,
    pdfPage: 1,
    skipRule: 'ever-married',
    voicePromptHint: 'पति या पत्नी का नाम बोलें',
  },
  nationality: {
    qCode: 'Q8',
    qHindi: 'प्र. 8',
    questionNumber: 8,
    pdfPage: 1,
    codeChips: [
      { code: '1', hindi: 'भारतीय', english: 'Indian', value: 'Indian' },
    ],
  },
  religion: {
    qCode: 'Q9',
    qHindi: 'प्र. 9',
    questionNumber: 9,
    pdfPage: 1,
    codeChips: [
      { code: '1', hindi: 'हिंदू', english: 'Hindu', value: 'Hindu' },
      { code: '2', hindi: 'मुस्लिम', english: 'Muslim', value: 'Muslim' },
      { code: '3', hindi: 'ईसाई', english: 'Christian', value: 'Christian' },
      { code: '4', hindi: 'सिख', english: 'Sikh', value: 'Sikh' },
      { code: '5', hindi: 'बौद्ध', english: 'Buddhist', value: 'Buddhist' },
      { code: '6', hindi: 'जैन', english: 'Jain', value: 'Jain' },
      { code: '7', hindi: 'अन्य', english: 'Other', value: 'Other' },
    ],
  },
  caste: {
    qCode: 'Q10',
    qHindi: 'प्र. 10क-ग',
    questionNumber: 10,
    pdfPage: 1,
    codeChips: [
      { code: '10क', hindi: 'अ.जा. (SC)', english: 'SC', value: 'SC' },
      { code: '10ख', hindi: 'अ.ज.जा. (ST)', english: 'ST', value: 'ST' },
      { code: '10ग', hindi: 'सामान्य / अन्य', english: 'General / Other', value: 'General' },
    ],
    voicePromptHint: 'यदि SC/ST है तो जाति/जनजाति का नाम लिखें',
  },
  fatherDetails: {
    qCode: 'Q11',
    qHindi: 'प्र. 11क-ख',
    questionNumber: 11,
    pdfPage: 1,
    voicePromptHint: 'पिता का नाम, जन्मस्थान, धर्म और पता बोलें',
  },
  motherDetails: {
    qCode: 'Q12',
    qHindi: 'प्र. 12क-ख',
    questionNumber: 12,
    pdfPage: 1,
    voicePromptHint: 'माता का नाम, जन्मस्थान, धर्म और पता बोलें',
  },
  disability: {
    qCode: 'Q13',
    qHindi: 'प्र. 13क-ख',
    questionNumber: 13,
    pdfPage: 1,
    codeChips: [
      { code: '0', hindi: 'कोई नहीं', english: 'None', value: 'None' },
      { code: '1', hindi: 'देखना', english: 'Visual', value: 'Visual' },
      { code: '2', hindi: 'सुनना', english: 'Hearing', value: 'Hearing' },
      { code: '3', hindi: 'बोलना', english: 'Speech', value: 'Speech' },
      { code: '4', hindi: 'गतिशीलता', english: 'Physical', value: 'Physical' },
      { code: '5', hindi: 'बौद्धिक', english: 'Intellectual', value: 'Intellectual' },
      { code: '6', hindi: 'बहु-दिव्यांगता', english: 'Multiple', value: 'Multiple' },
      { code: '9', hindi: 'अन्य', english: 'Other', value: 'Other' },
    ],
  },
  languages: {
    qCode: 'Q14',
    qHindi: 'प्र. 14क-ग',
    questionNumber: 14,
    pdfPage: 1,
    codeChips: [
      { code: '14क', hindi: 'हिंदी', english: 'Hindi', value: 'Hindi' },
      { code: '14ख', hindi: 'हिंदी, अंग्रेजी', english: 'Hindi, English', value: 'Hindi, English' },
      { code: '14ग', hindi: 'हिंदी, उर्दू', english: 'Hindi, Urdu', value: 'Hindi, Urdu' },
    ],
    voicePromptHint: 'मातृभाषा और अन्य भाषाएं बोलें (जैसे: हिंदी, अंग्रेजी)',
  },
  literacy: {
    qCode: 'Q15a',
    qHindi: 'प्र. 15क',
    questionNumber: 15,
    pdfPage: 1,
    codeChips: [
      { code: '1', hindi: 'साक्षर', english: 'Literate', value: 'Literate' },
      { code: '2', hindi: 'निरक्षर', english: 'Illiterate', value: 'Illiterate' },
    ],
  },
  digitalLiteracy: {
    qCode: 'Q15b',
    qHindi: 'प्र. 15ख',
    questionNumber: 15,
    pdfPage: 1,
    codeChips: [
      { code: '1', hindi: 'हाँ (डिजिटल साक्षर)', english: 'Digitally literate', value: 'Digitally literate' },
      { code: '2', hindi: 'नहीं', english: 'Not digitally literate', value: 'Not digitally literate' },
    ],
  },
  educationStatus: {
    qCode: 'Q16',
    qHindi: 'प्र. 16',
    questionNumber: 16,
    pdfPage: 1,
    codeChips: [
      { code: '1', hindi: 'पढ़ रहे हैं (स्कूल/कॉलेज)', english: 'Currently attending', value: 'Currently attending' },
      { code: '2', hindi: 'नहीं पढ़ रहे हैं', english: 'Not attending', value: 'Not attending' },
      { code: '3', hindi: 'लागू नहीं', english: 'Not applicable', value: 'Not applicable' },
    ],
  },
  highestEducation: {
    qCode: 'Q17a',
    qHindi: 'प्र. 17क',
    questionNumber: 17,
    pdfPage: 1,
    codeChips: [
      { code: '1', hindi: 'पूर्व-प्राथमिक', english: 'Pre-primary', value: 'Pre-primary' },
      { code: '2', hindi: 'प्राथमिक/कक्षा 1-8', english: 'Primary', value: 'Primary' },
      { code: '2', hindi: 'हाईस्कूल/इंटर (10-12)', english: 'Intermediate', value: 'Intermediate' },
      { code: '3', hindi: 'आईटीआई', english: 'ITI', value: 'ITI' },
      { code: '4', hindi: 'डिप्लोमा', english: 'Diploma', value: 'Diploma' },
      { code: '5', hindi: 'स्नातक', english: 'Graduate', value: 'Graduate' },
      { code: '7', hindi: 'परास्नातक', english: 'Postgraduate', value: 'Postgraduate' },
      { code: '9', hindi: 'पीएच.डी.', english: 'Doctorate (Ph.D.)', value: 'Doctorate (Ph.D.)' },
    ],
  },
  educationStream: {
    qCode: 'Q17b',
    qHindi: 'प्र. 17ख',
    questionNumber: 17,
    pdfPage: 1,
    skipRule: 'education-stream',
    codeChips: [
      { code: '1', hindi: 'कला', english: 'Arts', value: 'Arts' },
      { code: '2', hindi: 'विज्ञान', english: 'Science', value: 'Science' },
      { code: '3', hindi: 'वाणिज्य', english: 'Commerce', value: 'Commerce' },
      { code: '4', hindi: 'अभियांत्रिकी', english: 'Engineering', value: 'Engineering' },
      { code: '5', hindi: 'आईटी/कंप्यूटर', english: 'IT / Computer', value: 'IT / Computer' },
      { code: '7', hindi: 'चिकित्सा', english: 'Medicine', value: 'Medicine' },
      { code: '8', hindi: 'शिक्षा', english: 'Education', value: 'Education' },
      { code: '11', hindi: 'कृषि', english: 'Agriculture', value: 'Agriculture' },
    ],
  },

  // ── Page 2: Economic, Migration, Fertility & Documents (Q18–Q40) ──────────
  workedLastYear: {
    qCode: 'Q18',
    qHindi: 'प्र. 18',
    questionNumber: 18,
    pdfPage: 2,
    codeChips: [
      { code: '1-3', hindi: 'हाँ (काम किया)', english: 'Yes', value: 'Yes' },
      { code: '4', hindi: 'नहीं (गैर-कामगार)', english: 'No', value: 'No' },
    ],
  },
  economicCategory: {
    qCode: 'Q19',
    qHindi: 'प्र. 19',
    questionNumber: 19,
    pdfPage: 2,
    codeChips: [
      { code: '1', hindi: 'मुख्य कामगार (≥6 माह)', english: 'Worker', value: 'Worker' },
      { code: '2', hindi: 'सीमांत (3-6 माह)', english: 'Short-term worker', value: 'Short-term worker' },
      { code: '3', hindi: 'अर्ध-सीमांत (<3 माह)', english: 'Semi-short-term worker', value: 'Semi-short-term worker' },
      { code: '4', hindi: 'गैर-कामगार', english: 'Non-worker', value: 'Non-worker' },
    ],
  },
  occupation: {
    qCode: 'Q20',
    qHindi: 'प्र. 20',
    questionNumber: 20,
    pdfPage: 2,
    skipRule: 'worker-details',
    codeChips: [
      { code: '1', hindi: 'कृषक', english: 'Farmer', value: 'Farmer' },
      { code: '2', hindi: 'प्राइवेट कामगार', english: 'Private worker', value: 'Private worker' },
      { code: '3', hindi: 'फैक्ट्री कामगार', english: 'Factory worker', value: 'Factory worker' },
      { code: '4', hindi: 'वेतनभोगी', english: 'Salaried employee', value: 'Salaried employee' },
      { code: '5', hindi: 'स्व-नियोजित', english: 'Self-employed', value: 'Self-employed' },
      { code: '6', hindi: 'गृहिणी', english: 'Homemaker', value: 'Homemaker' },
      { code: '7', hindi: 'विद्यार्थी', english: 'Student', value: 'Student' },
    ],
  },
  industry: {
    qCode: 'Q21',
    qHindi: 'प्र. 21',
    questionNumber: 21,
    pdfPage: 2,
    skipRule: 'worker-details',
    voicePromptHint: 'उद्योग, व्यापार या सेवा का स्वरूप बोलें (जैसे: कृषि, निर्माण, दुकान)',
  },
  workerClass: {
    qCode: 'Q22',
    qHindi: 'प्र. 22',
    questionNumber: 22,
    pdfPage: 2,
    skipRule: 'worker-details',
    codeChips: [
      { code: '1', hindi: 'नियोक्ता / स्व-नियोजित', english: 'Self-employed', value: 'Self-employed' },
      { code: '2', hindi: 'नियमित कर्मचारी', english: 'Regular employee', value: 'Regular employee' },
      { code: '3', hindi: 'संविदा / प्राइवेट', english: 'Private worker', value: 'Private worker' },
      { code: '4', hindi: 'दैनिक / आकस्मिक', english: 'Casual worker', value: 'Casual worker' },
    ],
  },
  nonEconomicActivity: {
    qCode: 'Q23',
    qHindi: 'प्र. 23',
    questionNumber: 23,
    pdfPage: 2,
    skipRule: 'non-worker-details',
    codeChips: [
      { code: '1', hindi: 'विद्यार्थी', english: 'Student', value: 'Student' },
      { code: '2', hindi: 'घरेलू कार्य', english: 'Household duties', value: 'Household duties' },
      { code: '3', hindi: 'आश्रित', english: 'Dependent', value: 'Dependent' },
      { code: '4', hindi: 'पेंशनभोगी', english: 'Pensioner', value: 'Pensioner' },
      { code: '5', hindi: 'किराये की आय', english: 'Rentier', value: 'Rentier' },
    ],
  },
  seekingWork: {
    qCode: 'Q24',
    qHindi: 'प्र. 24',
    questionNumber: 24,
    pdfPage: 2,
    skipRule: 'non-worker-details',
    codeChips: [
      { code: '1', hindi: 'हाँ: पूर्णकालिक', english: 'Yes: full-time', value: 'Yes (full-time)' },
      { code: '2', hindi: 'हाँ: अंशकालिक', english: 'Yes: part-time', value: 'Yes (part-time)' },
      { code: '3', hindi: 'नहीं', english: 'No', value: 'No' },
    ],
  },
  commute: {
    qCode: 'Q25',
    qHindi: 'प्र. 25क-ग',
    questionNumber: 25,
    pdfPage: 2,
    skipRule: 'worker-details',
    codeChips: [
      { code: '1', hindi: 'पैदल', english: 'On foot', value: 'On foot' },
      { code: '4', hindi: 'साइकिल', english: 'Bicycle', value: 'Bicycle' },
      { code: '7', hindi: 'बाइक/स्कूटर', english: 'Two-wheeler', value: 'Two-wheeler' },
      { code: '8', hindi: 'बस', english: 'Bus', value: 'Bus' },
      { code: '3', hindi: 'ट्रेन/मेट्रो', english: 'Train / Metro', value: 'Train / Metro' },
      { code: '10', hindi: 'कोई यात्रा नहीं', english: 'No travel', value: 'No travel' },
    ],
    voicePromptHint: 'दूरी (किमी), समय और साधन बोलें (जैसे: 5 किमी, 15 मिनट, बाइक)',
  },
  birthPlace: {
    qCode: 'Q26',
    qHindi: 'प्र. 26',
    questionNumber: 26,
    pdfPage: 2,
    voicePromptHint: 'जन्म का गाँव/नगर और जिला बोलें',
  },
  previousResidence: {
    qCode: 'Q27',
    qHindi: 'प्र. 27क-ख',
    questionNumber: 27,
    pdfPage: 2,
    codeChips: [
      { code: '0', hindi: 'प्रवास नहीं (जन्म से यहीं)', english: 'Not migrated', value: 'Not migrated' },
    ],
    voicePromptHint: 'अंतिम निवास स्थान और ग्रामीण/शहरी क्षेत्र बोलें',
  },
  migrationReason: {
    qCode: 'Q28',
    qHindi: 'प्र. 28',
    questionNumber: 28,
    pdfPage: 2,
    skipRule: 'migration-details',
    codeChips: [
      { code: '1', hindi: 'रोजगार/काम', english: 'Work / Employment', value: 'Work / Employment' },
      { code: '2', hindi: 'व्यवसाय', english: 'Business', value: 'Business' },
      { code: '3', hindi: 'शिक्षा', english: 'Education', value: 'Education' },
      { code: '4', hindi: 'विवाह', english: 'Marriage', value: 'Marriage' },
      { code: '5', hindi: 'जन्म के बाद स्थानांतरण', english: 'Moved after birth', value: 'Moved after birth' },
      { code: '6', hindi: 'परिवार के साथ', english: 'Moved with household', value: 'Moved with household' },
      { code: '7', hindi: 'प्राकृतिक आपदा', english: 'Natural calamity', value: 'Natural calamity' },
    ],
  },
  residenceDuration: {
    qCode: 'Q29',
    qHindi: 'प्र. 29',
    questionNumber: 29,
    pdfPage: 2,
    skipRule: 'migration-details',
    voicePromptHint: 'यहाँ कितने वर्षों से रह रहे हैं बोलें',
  },
  permanentAddress: {
    qCode: 'Q30',
    qHindi: 'प्र. 30',
    questionNumber: 30,
    pdfPage: 2,
    voicePromptHint: 'स्थायी पता बोलें',
  },
  currentLivingChildren: {
    qCode: 'Q31',
    qHindi: 'प्र. 31',
    questionNumber: 31,
    pdfPage: 2,
    skipRule: 'ever-married-woman',
  },
  everBornChildren: {
    qCode: 'Q32',
    qHindi: 'प्र. 32',
    questionNumber: 32,
    pdfPage: 2,
    skipRule: 'ever-married-woman',
  },
  childrenLastYear: {
    qCode: 'Q33',
    qHindi: 'प्र. 33',
    questionNumber: 33,
    pdfPage: 2,
    skipRule: 'married-woman',
  },
  covidVaccinationPlace: {
    qCode: 'Q34',
    qHindi: 'प्र. 34क-ख',
    questionNumber: 34,
    pdfPage: 2,
    codeChips: [
      { code: '1', hindi: 'पहली खुराक', english: '1st dose', value: '1st dose' },
      { code: '2', hindi: 'दूसरी खुराक', english: '2nd dose', value: '2nd dose' },
      { code: '3', hindi: 'बूस्टर खुराक', english: 'Precaution / Booster dose', value: 'Booster dose' },
      { code: '4', hindi: 'नहीं', english: 'Not vaccinated', value: 'Not vaccinated' },
    ],
  },
  bankAccounts: {
    qCode: 'Q35',
    qHindi: 'प्र. 35',
    questionNumber: 35,
    pdfPage: 2,
    codeChips: [
      { code: '0', hindi: '0', english: '0', value: '0' },
      { code: '1', hindi: '1', english: '1', value: '1' },
      { code: '2', hindi: '2', english: '2', value: '2' },
    ],
  },
  mobileNumber: {
    qCode: 'Q36',
    qHindi: 'प्र. 36',
    questionNumber: 36,
    pdfPage: 2,
  },
  aadhaarNumber: {
    qCode: 'Q37',
    qHindi: 'प्र. 37',
    questionNumber: 37,
    pdfPage: 2,
  },
  voterIdNumber: {
    qCode: 'Q38',
    qHindi: 'प्र. 38',
    questionNumber: 38,
    pdfPage: 2,
  },
  passportNumber: {
    qCode: 'Q39',
    qHindi: 'प्र. 39',
    questionNumber: 39,
    pdfPage: 2,
  },
  drivingLicence: {
    qCode: 'Q40',
    qHindi: 'प्र. 40',
    questionNumber: 40,
    pdfPage: 2,
    codeChips: [
      { code: '1', hindi: 'हाँ (उपलब्ध)', english: 'Available', value: 'Available' },
      { code: '2', hindi: 'नहीं', english: 'Not available', value: 'Not available' },
    ],
  },
};

export interface QuestionSectionGroup {
  id: string;
  title: string;
  englishTitle: string;
  description: string;
  pdfPage: 1 | 2;
  questionRange: string;
  questions: QuestionDefinition[];
}

export const QUESTION_SECTIONS: QuestionSectionGroup[] = MEMBER_SECTIONS.map(section => {
  const questions: QuestionDefinition[] = section.fields.map((field, index) => {
    const meta = QUESTION_META[field.key] || {
      qCode: `Q${index + 1}`,
      qHindi: `प्र. ${index + 1}`,
      questionNumber: index + 1,
      pdfPage: 1 as const,
    };
    return {
      ...field,
      ...meta,
      sectionId: section.id,
      sectionTitle: section.title,
      sectionEnglishTitle: section.englishTitle,
      sensitiveId: isSensitiveIdField(field.key),
    };
  });

  const minQ = Math.min(...questions.map(q => q.questionNumber));
  const maxQ = Math.max(...questions.map(q => q.questionNumber));
  const pdfPage: 1 | 2 = minQ >= 18 ? 2 : 1;

  return {
    id: section.id,
    title: section.title,
    englishTitle: section.englishTitle,
    description: section.description,
    pdfPage,
    questionRange: minQ === maxQ ? `Q${minQ}` : `Q${minQ}–Q${maxQ}`,
    questions,
  };
});

export const ALL_40_QUESTIONS: QuestionDefinition[] = QUESTION_SECTIONS.flatMap(s => s.questions);

export const QUESTION_BY_KEY: Record<string, QuestionDefinition> = Object.fromEntries(
  ALL_40_QUESTIONS.map(q => [q.key, q]),
);

// ---------------------------------------------------------------------------
// Answer -> census code / plain word helpers (used by register exports)
// ---------------------------------------------------------------------------

const DEVANAGARI_PATTERN = /[\u0900-\u097f]/;

/** Folded whole answer, with spacing around "/" removed ("Head / मुखिया" == "head/मुखिया"). */
function foldAnswer(text: string): string {
  return foldMatchText(text).replace(/\s*\/\s*/g, '/');
}

/** Folded "/"- or "|"-separated alternatives of a bilingual answer ("Son / बेटा" -> ["son", "बेटा"]). */
function foldAnswerParts(text: string): string[] {
  return foldMatchText(text)
    .split(/\s*[/|]\s*/)
    .map(part => part.trim())
    .filter(Boolean);
}

function chipLabels(chip: QuestionCodeOption): string[] {
  return [chip.value, chip.english, chip.hindi];
}

function relationChipForRole(chips: QuestionCodeOption[], role: KinshipRole | null): QuestionCodeOption | null {
  if (!role) return null;
  const chipRole = (chip: QuestionCodeOption) => matchKinshipRole(chip.value);
  const direct = chips.find(chip => chipRole(chip) === role);
  if (direct) return direct;
  if (role === 'not_related') return null;
  // Any relative without a chip of its own (son-in-law, grandchild, uncle, …) is an "Other relative".
  return chips.find(chip => chipRole(chip) === 'other_relative') ?? null;
}

/**
 * Finds the Page-3 code chip matching a stored answer, robustly:
 * 1. whole answer equals a chip's `value`, English or Hindi label (case/whitespace-insensitive,
 *    nukta/chandrabindu/diacritics folded);
 * 2. any "/"-separated part of the answer equals a "/"-separated part of a chip label
 *    ("Son / बेटा" -> Son, "पत्नी" -> "पति/पत्नी");
 * 3. Q2 relation only: the canonical relation parser (`matchKinshipRole`) maps the answer to a
 *    role; roles without their own chip fall under "Other relative".
 * Returns null for blank, unknown or unmatched answers and for questions without chips.
 */
export function matchAnswerChip(key: string, value: string): QuestionCodeOption | null {
  const chips = QUESTION_BY_KEY[key]?.codeChips;
  const raw = String(value ?? '').trim();
  if (!chips || chips.length === 0 || !raw || raw === '—' || raw === '-') return null;

  const whole = foldAnswer(raw);
  const exact = chips.find(chip => chipLabels(chip).some(label => foldAnswer(label) === whole));
  if (exact) return exact;

  const parts = foldAnswerParts(raw);
  const byPart = chips.find(chip =>
    chipLabels(chip).some(label => foldAnswerParts(label).some(labelPart => parts.includes(labelPart))),
  );
  if (byPart) return byPart;

  if (key === 'relationToHead') return relationChipForRole(chips, matchKinshipRole(raw));
  return null;
}

/**
 * Official census answer code for a stored answer (e.g. relationToHead "Son / पुत्र" -> "3",
 * gender "Male" -> "1", maritalStatus "Currently married" -> "2"). Pure.
 * Returns null when the question has no code chips or the answer cannot be matched.
 */
export function codeForAnswer(key: string, value: string): string | null {
  return matchAnswerChip(key, value)?.code ?? null;
}

/** English side of a bilingual "English / हिंदी" text; text without such a split is returned trimmed. */
function englishSideOf(text: string): string {
  const trimmed = text.trim();
  if (!DEVANAGARI_PATTERN.test(trimmed) || !trimmed.includes('/')) return trimmed;
  const latin = trimmed
    .split('/')
    .map(part => part.trim())
    .filter(part => part && !DEVANAGARI_PATTERN.test(part));
  return latin.length > 0 ? latin.join(' / ') : trimmed;
}

/**
 * Short plain English word for a stored answer, never a code:
 * relationToHead "Son / पुत्र" -> "Son", "Head / मुखिया" -> "Head", "बेटी" -> "Daughter",
 * "Wife / Husband (Spouse) / पति या पत्नी" -> "Spouse"; gender "पुरुष" -> "Male".
 * Unmatched answers keep their English side (or the original text). Blank -> "".
 */
export function plainLabelForAnswer(key: string, value: string): string {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  if (key === 'relationToHead') {
    const role = matchKinshipRole(raw);
    if (role) return englishSideOf(KINSHIP_LABELS[role]);
  }
  const chip = matchAnswerChip(key, raw);
  if (chip) return DEVANAGARI_PATTERN.test(chip.value) ? chip.english : chip.value;
  return englishSideOf(raw);
}

function isNonEmptyValue(val: string | undefined): boolean {
  const trimmed = String(val || '').trim();
  return trimmed !== '' && trimmed !== '—';
}

function isEverMarriedStatus(status: string): boolean {
  const normalized = status.trim().toLowerCase();
  // "Unmarried" / "never married" contain the word "married" but are not ever-married.
  if (!normalized || isExplicitlyUnmarried(normalized) || /\b(?:un|never[\s-]*)married\b/.test(normalized)) return false;
  return ['currently married', 'widowed', 'divorced', 'separated', 'married'].some(
    token => normalized.includes(token),
  );
}

function isExplicitlyUnmarried(status: string): boolean {
  const normalized = status.trim().toLowerCase();
  return normalized === 'unmarried' || normalized.includes('अविवाहित');
}

function isExplicitlyNonWorker(member: FamilyMember): boolean {
  const worked = (member.fields.workedLastYear || '').trim().toLowerCase();
  const econ = (member.fields.economicCategory || '').trim().toLowerCase();
  if (econ === 'non-worker' || econ.includes('गैर-कामगार')) return true;
  if ((worked === 'no' || worked.startsWith('4-') || worked.includes('नहीं')) && !econ.includes('worker')) {
    return true;
  }
  return false;
}

function isExplicitlyMainWorker(member: FamilyMember): boolean {
  const worked = (member.fields.workedLastYear || '').trim().toLowerCase();
  const econ = (member.fields.economicCategory || '').trim().toLowerCase();
  return (worked === 'yes' || worked.includes('हाँ')) && econ === 'worker';
}

function isExplicitlyNonMigrated(member: FamilyMember): boolean {
  const prev = (member.fields.previousResidence || '').trim().toLowerCase();
  if (!prev) return false;
  return (
    prev === 'not migrated' ||
    prev === 'none' ||
    prev === 'same' ||
    prev === 'same as birth place' ||
    prev === 'since birth' ||
    prev.includes('प्रवास नहीं') ||
    prev.includes('जन्म से')
  );
}

function isBelowSecondaryEducation(level: string): boolean {
  const norm = level.trim().toLowerCase();
  if (!norm) return false;
  return (
    norm === 'pre-primary' ||
    norm === 'primary' ||
    norm === 'illiterate' ||
    norm === 'none' ||
    norm.includes('पूर्व-प्राथमिक') ||
    norm.includes('प्राथमिक') ||
    norm.includes('निरक्षर')
  );
}

/**
 * Deterministic, transparent skip-rule evaluator for all 40 questions.
 * Never blocks a user from editing when upstream answers are still blank,
 * except for Q31–Q33 fertility questions which strictly apply to married/ever-married women.
 */
export function evaluateQuestionVisibility(
  question: Pick<QuestionDefinition, 'key' | 'skipRule' | 'conditional'>,
  member: FamilyMember,
): QuestionVisibility {
  const rule: QuestionSkipRule | undefined =
    question.skipRule ||
    (question.conditional === 'married-woman'
      ? 'married-woman'
      : question.conditional === 'ever-married-woman'
        ? 'ever-married-woman'
        : undefined);

  if (!rule) return { visible: true };

  const gender = (member.fields.gender || '').trim();
  const marital = (member.fields.maritalStatus || '').trim();

  switch (rule) {
    case 'ever-married': {
      if (isExplicitlyUnmarried(marital)) {
        return {
          visible: false,
          skipReason: 'Skipped (Q5: Unmarried / अविवाहित)',
        };
      }
      return { visible: true };
    }

    case 'education-stream': {
      const level = member.fields.highestEducation || '';
      if (isBelowSecondaryEducation(level)) {
        return {
          visible: false,
          skipReason: `Skipped (Q17a: ${level} does not require a stream)`,
        };
      }
      return { visible: true };
    }

    case 'worker-details': {
      if (isExplicitlyNonWorker(member)) {
        return {
          visible: false,
          skipReason: 'Skipped (Q18–Q19: Non-worker / गैर-कामगार)',
        };
      }
      return { visible: true };
    }

    case 'non-worker-details': {
      if (isExplicitlyMainWorker(member)) {
        return {
          visible: false,
          skipReason: 'Skipped (Q18–Q19: Main worker — applies only to marginal or non-workers)',
        };
      }
      return { visible: true };
    }

    case 'migration-details': {
      if (isExplicitlyNonMigrated(member)) {
        return {
          visible: false,
          skipReason: 'Skipped (Q27: Not migrated / प्रवास नहीं)',
        };
      }
      return { visible: true };
    }

    case 'ever-married-woman': {
      const isFemale = gender === 'Female';
      if (!isFemale || !isEverMarriedStatus(marital)) {
        return {
          visible: false,
          skipReason: 'Applies only to ever-married women (Q3 Female + Q5 Ever-married)',
        };
      }
      return { visible: true };
    }

    case 'married-woman': {
      const isFemale = gender === 'Female';
      if (!isFemale || marital !== 'Currently married') {
        return {
          visible: false,
          skipReason: 'Applies only to currently married women (Q3 Female + Q5 Currently married)',
        };
      }
      return { visible: true };
    }

    default:
      return { visible: true };
  }
}

/**
 * Clear field values that are no longer applicable after an upstream skip-trigger
 * field changes (only clears fertility and marital-skipped fields automatically so
 * accidental toggles do not silently destroy lengthy free-text notes).
 */
export function clearSkippedDependentFields(
  member: FamilyMember,
  changedKey: string,
): Record<string, string> {
  const next = { ...member.fields };
  const candidate: FamilyMember = { ...member, fields: next };

  if (changedKey === 'gender' || changedKey === 'maritalStatus') {
    for (const q of ALL_40_QUESTIONS) {
      if (
        q.skipRule === 'ever-married-woman' ||
        q.skipRule === 'married-woman' ||
        q.skipRule === 'ever-married'
      ) {
        const vis = evaluateQuestionVisibility(q, candidate);
        if (!vis.visible) {
          next[q.key] = '';
        }
      }
    }
  }

  return next;
}

/**
 * Compute completion progress across all 40 questions respecting active skip rules.
 */
export function computeMemberCompletion(member: FamilyMember): MemberCompletionSummary {
  let applicableCount = 0;
  let skippedCount = 0;
  let filledCount = 0;
  const unansweredKeys: string[] = [];

  for (const q of ALL_40_QUESTIONS) {
    const vis = evaluateQuestionVisibility(q, member);
    if (!vis.visible) {
      skippedCount += 1;
      continue;
    }
    applicableCount += 1;
    if (isNonEmptyValue(member.fields[q.key])) {
      filledCount += 1;
    } else {
      unansweredKeys.push(q.key);
    }
  }

  const percent = applicableCount === 0 ? 100 : Math.round((filledCount / applicableCount) * 100);

  return {
    totalQuestions: ALL_40_QUESTIONS.length,
    applicableCount,
    skippedCount,
    filledCount,
    percent,
    unansweredKeys,
  };
}

/** Sanity check helper verifying every ALL_MEMBER_FIELDS key has a Q1–Q40 definition. */
export function verifySchemaAlignment(): {
  aligned: boolean;
  missingInSchema: string[];
  questionNumbersCovered: number[];
} {
  const missingInSchema = ALL_MEMBER_FIELDS
    .map(f => f.key)
    .filter(k => !(k in QUESTION_BY_KEY));
  const questionNumbersCovered = Array.from(
    new Set(ALL_40_QUESTIONS.map(q => q.questionNumber)),
  ).sort((a, b) => a - b);

  return {
    aligned: missingInSchema.length === 0 && questionNumbersCovered.length === 40,
    missingInSchema,
    questionNumbersCovered,
  };
}

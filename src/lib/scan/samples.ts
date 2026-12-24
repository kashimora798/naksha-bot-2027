/** Pasted text and the built-in example family. */
import { sampleSyntheticQrPayload } from '../phase-two-doc-parser';

/** Splits pasted multi-document text (separated by `---` lines or `Document N` markers). */
export function splitBulkDocumentText(raw: string): string[] {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return [];
  const chunks = trimmed
    .split(/\r?\n\s*(?:---+|===+)\s*\r?\n/g)
    .map(c => c.trim())
    .filter(Boolean);
  return chunks.length > 0 ? chunks : [trimmed];
}

/**
 * Synthetic 4-document, 3-person Indian household sample so users can test
 * multi-document deduping (Ramua's Aadhaar + Voter ID merged into 1 person!)
 * and automatic local family-tree sorting immediately.
 */
export function sampleHouseholdDocuments(): Array<{ fileName: string; payload: string }> {
  return [
    {
      fileName: '01-ramua-aadhaar.txt',
      payload: [
        'Unique Identification Authority of India',
        'Name: Ramua Sample',
        'Gender: Male',
        'DOB: 14-06-1988',
        'S/O: Ram Lal Sample',
        'Address: House 12, Main Bazar, Sitapur, Uttar Pradesh 261001',
        'Aadhaar: 9999 0009 1111',
      ].join('\n'),
    },
    {
      fileName: '02-ramua-voter-id.txt',
      payload: [
        'Election Commission of India',
        'Name: Ramua Sample',
        'Gender: Male',
        'DOB: 14-06-1988',
        'Father Name: Ram Lal Sample',
        'Voter ID: ABC1234567',
        'Occupation: Factory worker',
        'Mobile: 9876543210',
      ].join('\n'),
    },
    {
      fileName: '03-sita-aadhaar-qr.xml',
      payload: sampleSyntheticQrPayload(),
    },
    {
      fileName: '04-arnav-birth-cert.txt',
      payload: [
        'Certificate of Birth',
        'Name: Arnav Sample',
        'Gender: Male',
        'DOB: 20-09-2018',
        'Father Name: Ramua Sample',
        'Mother Name: Sita Devi (Sample)',
        'Birth Place: Sitapur, Uttar Pradesh',
      ].join('\n'),
    },
  ];
}

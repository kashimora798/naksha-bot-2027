/**
 * Shared types for the document scan pipeline.
 *
 * Order of work (run by session.ts):
 *   1. store   – encrypt and save every original photo first (page-store.ts)
 *   2. image   – find the card, crop, straighten, clean (image-core.ts, image-task.ts)
 *   3. codes   – read QR codes and barcodes from the large photo (image-task.ts)
 *   4. ocr     – read the text on the phone (ocr-engine.ts, read-card.ts)
 *   5. extract – rules per document type (doc-types.ts, extract.ts)
 *   6. save    – keep the extracted facts with the encrypted photo (page-store.ts)
 *   7. people  – person table and linking, always over all pages (link.ts)
 *   8. tree    – relations to the head of the family (household-tree.ts)
 */
import type { DocumentType } from '../phase-two-doc-parser';

export type { DocumentType };

export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface OcrWord extends Box {
  text: string;
  /** 0–100 */
  conf: number;
}

export interface OcrLine extends Box {
  text: string;
  conf: number;
  words: OcrWord[];
}

export interface OcrPage {
  lines: OcrLine[];
  text: string;
  /** Average word confidence, 0–100. */
  conf: number;
  width: number;
  height: number;
  langs: string;
}

export interface DetectedCode {
  format: string;
  rawValue: string;
}

/** Where a fact came from. Earlier entries are more reliable. */
export type FactSource = 'qr' | 'mrz' | 'saved' | 'text' | 'ocr';

export interface Fact {
  value: string;
  /** 0–1 */
  conf: number;
  source: FactSource;
}

export type IdKind = 'aadhaar' | 'epic' | 'pan' | 'passport' | 'dl' | 'account';

export interface IdFact {
  /** Last four characters. This is all that is ever shown or saved on a member. */
  tail: string;
  /** One-way key of the whole number: lets two photos of one card match without keeping the number. */
  key?: string;
  /** The number passed its format / checksum test, so it can be trusted for matching. */
  ok: boolean;
  /** Only present when policy explicitly allows full numbers to be kept. */
  full?: string;
}

/** Member field keys (see MEMBER_SECTIONS) that the scanner can fill. */
export type FactKey =
  | 'name'
  | 'gender'
  | 'dateOfBirth'
  | 'age'
  | 'fatherDetails'
  | 'motherDetails'
  | 'spouseName'
  | 'maritalStatus'
  | 'permanentAddress'
  | 'mobileNumber'
  | 'birthPlace'
  | 'nationality'
  | 'highestEducation'
  | 'educationStatus'
  | 'drivingLicence'
  | 'relationToHead'
  | 'occupation'
  | 'languages'
  | 'religion'
  | 'caste';

export interface PersonFacts {
  facts: Partial<Record<FactKey, Fact>>;
  /** The same name in the other script, when the card prints both. */
  otherName?: string;
  /** "C/O" or an unticked "Son/Daughter/Wife of": a relative, but the relation is not printed. */
  relative?: Fact;
  ids: Partial<Record<IdKind, IdFact>>;
}

export type DocSide = 'front' | 'back' | 'both' | 'unknown';

export type DocScope =
  /** Belongs to one person. */
  | 'person'
  /** Belongs to the home (ration card, gas or electricity paper). */
  | 'household'
  /** Not enough readable text to tell. */
  | 'unclear';

export interface ExtractedDoc {
  id: string;
  /** The stored photo this came from. */
  pageId: string;
  fileName: string;
  /** Capture order; only ever used to suggest, never to decide. */
  order: number;
  type: DocumentType;
  typeConfidence: 'high' | 'medium' | 'low';
  side: DocSide;
  scope: DocScope;
  person: PersonFacts;
  /** People listed on a household paper such as a ration card. */
  rows: PersonFacts[];
  /** Masked document number for display and storage. */
  documentNumber: string;
  /** Masked text. */
  text: string;
  /** Plain-language problems for the user. */
  problems: string[];
  /** How it was read. */
  readBy: 'qr' | 'mrz' | 'ocr' | 'text' | 'none';
  /** The saved picture is upside down. */
  turned?: boolean;
}

export function emptyPersonFacts(): PersonFacts {
  return { facts: {}, ids: {} };
}

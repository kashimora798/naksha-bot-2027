/**
 * Step 1 of the pipeline: every photo is encrypted and written to the phone BEFORE any
 * processing, so a crash, a dead battery or a closed tab never loses a document.
 *
 * Photos show full ID numbers, so nothing here is stored in plain form: the photo, the
 * cropped cards and everything read from them are sealed with the vault's own AES-256-GCM
 * key. Only what is needed for clean-up (which family, which HLB, dates) is readable.
 */
import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import { makeId, normalizeHlb, type FamilyRecord } from '../phase-two';
import type { Decision } from './link';
import type { ExtractedDoc } from './types';

/** The part of an unlocked vault the page store needs. */
export interface PageKey {
  userScope: string;
  key: CryptoKey;
}

export type PageStatus =
  /** Photo is safe on the phone, not read yet. */
  | 'stored'
  /** Read; see `docs`. */
  | 'read'
  /** The file could not be opened as a picture. */
  | 'failed';

/** Everything about a page that must stay secret. */
export interface PageContent {
  fileName: string;
  docs: ExtractedDoc[];
  /** Documents still waiting for the user after the family was saved. Absent = all of them. */
  open?: string[];
  /** Answers given by the user, by document id (or `docId#row`). */
  decisions: Record<string, Decision>;
  problem?: string;
  /** Milliseconds spent on each step. */
  timing?: Record<string, number>;
}

export interface StoredPage extends PageContent {
  id: string;
  hlb: string;
  /** The family, or a draft id (see newDraftId) until the family is saved. */
  familyId: string;
  order: number;
  status: PageStatus;
  createdAt: string;
  updatedAt: string;
  /** Documents saved with the family. */
  savedDocIds: string[];
  hasPhoto: boolean;
}

interface Sealed {
  iv: Uint8Array<ArrayBuffer>;
  data: ArrayBuffer;
}

interface PageRow {
  id: string;
  userScope: string;
  hlb: string;
  familyId: string;
  order: number;
  status: PageStatus;
  createdAt: string;
  updatedAt: string;
  savedDocIds: string[];
  hasPhoto: boolean;
  content: Sealed;
}

interface ImageRow {
  /** `${pageId}/photo` for the original, `${pageId}/${docId}` for a cropped card. */
  id: string;
  pageId: string;
  type: string;
  sealed: Sealed;
}

interface ScanDB extends DBSchema {
  pages: { key: string; value: PageRow; indexes: { scope: string } };
  images: { key: string; value: ImageRow; indexes: { page: string } };
}

let dbPromise: Promise<IDBPDatabase<ScanDB>> | null = null;

function db(): Promise<IDBPDatabase<ScanDB>> {
  dbPromise ??= openDB<ScanDB>('nakshabot-phase2-scans', 1, {
    upgrade(d) {
      d.createObjectStore('pages', { keyPath: 'id' }).createIndex('scope', 'userScope');
      d.createObjectStore('images', { keyPath: 'id' }).createIndex('page', 'pageId');
    },
    terminated() { dbPromise = null; },
  }).catch(err => { dbPromise = null; throw err; });
  return dbPromise;
}

const DRAFT = 'draft_';
/** Every new scan gets its own draft, so photos of two homes never mix. */
export const newDraftId = () => `${DRAFT}${makeId('scan')}`;
export const isDraftId = (id: string) => id.startsWith(DRAFT);

const available = () => typeof indexedDB !== 'undefined';

// ---------------------------------------------------------------------------
// Encryption
// ---------------------------------------------------------------------------

/** Ties a sealed value to its owner and its place, so records cannot be swapped around. */
const label = (scope: string, id: string) => new TextEncoder().encode(`nakshabot-phase2-scan:v1:${scope}:${id}`);

export async function seal(session: PageKey, id: string, bytes: BufferSource): Promise<Sealed> {
  const iv = crypto.getRandomValues(new Uint8Array(new ArrayBuffer(12)));
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: label(session.userScope, id) }, session.key, bytes);
  return { iv, data };
}

export async function unseal(session: PageKey, id: string, sealed: Sealed): Promise<ArrayBuffer> {
  return crypto.subtle.decrypt({ name: 'AES-GCM', iv: sealed.iv, additionalData: label(session.userScope, id) }, session.key, sealed.data);
}

const pack = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));

function contentOf(page: StoredPage): PageContent {
  const { fileName, docs, open, decisions, problem, timing } = page;
  return { fileName, docs, open, decisions, problem, timing };
}

async function toRow(session: PageKey, page: StoredPage): Promise<PageRow> {
  const { id, hlb, familyId, order, status, createdAt, updatedAt, savedDocIds, hasPhoto } = page;
  return {
    id, userScope: session.userScope, hlb, familyId, order, status, createdAt, updatedAt, savedDocIds, hasPhoto,
    content: await seal(session, `${id}/content`, pack(contentOf(page))),
  };
}

// ---------------------------------------------------------------------------
// Saving and loading
// ---------------------------------------------------------------------------

export class StorageFullError extends Error {
  constructor() {
    super('The phone has no space left, so this photo was not saved. Free some space and add it again.');
    this.name = 'StorageFullError';
  }
}

function friendly(err: unknown): Error {
  const name = (err as { name?: string } | null)?.name || '';
  return name === 'QuotaExceededError' ? new StorageFullError() : err instanceof Error ? err : new Error('Could not save the photo.');
}

/** Asks the browser not to clear stored photos when the phone runs low on space. */
export async function keepStorage(): Promise<void> {
  try { await navigator.storage?.persist?.(); } catch { /* not supported */ }
}

/** Writes a new page with its original photo. Resolves only when both are on disk. */
export async function savePhoto(session: PageKey, page: StoredPage, photo: Blob): Promise<StoredPage> {
  const next = { ...page, hasPhoto: true };
  if (!available()) return next;
  try {
    const key = `${page.id}/photo`;
    const [row, sealed] = await Promise.all([toRow(session, next), photo.arrayBuffer().then(b => seal(session, key, b))]);
    const tx = (await db()).transaction(['pages', 'images'], 'readwrite', { durability: 'strict' });
    void tx.objectStore('images').put({ id: key, pageId: page.id, type: photo.type || 'image/jpeg', sealed });
    void tx.objectStore('pages').put(row);
    await tx.done;
    return next;
  } catch (err) {
    throw friendly(err);
  }
}

/** Saves what was read from a page and, optionally, the cropped cards. */
export async function savePage(session: PageKey, page: StoredPage, cards: Array<{ docId: string; image: Blob }> = []): Promise<void> {
  if (!available()) return;
  try {
    const row = await toRow(session, page);
    const images = await Promise.all(cards.map(async ({ docId, image }) => {
      const id = `${page.id}/${docId}`;
      return { id, pageId: page.id, type: image.type || 'image/jpeg', sealed: await seal(session, id, await image.arrayBuffer()) };
    }));
    const tx = (await db()).transaction(['pages', 'images'], 'readwrite');
    for (const image of images) void tx.objectStore('images').put(image);
    void tx.objectStore('pages').put(row);
    await tx.done;
  } catch (err) {
    throw friendly(err);
  }
}

export interface LoadedPages {
  pages: StoredPage[];
  /** Pages locked with an older key (for example after the vault was replaced). */
  unreadable: number;
}

export async function loadPages(session: PageKey, hlb: string, familyId: string): Promise<LoadedPages> {
  if (!available()) return { pages: [], unreadable: 0 };
  const rows = (await (await db()).getAllFromIndex('pages', 'scope', session.userScope))
    .filter(r => r.familyId === familyId && normalizeHlb(r.hlb) === normalizeHlb(hlb))
    .sort((a, b) => a.order - b.order);
  let unreadable = 0;
  const pages: StoredPage[] = [];
  for (const row of rows) {
    try {
      const content = JSON.parse(new TextDecoder().decode(await unseal(session, `${row.id}/content`, row.content))) as PageContent;
      const { id, familyId: family, order, status, createdAt, updatedAt, savedDocIds, hasPhoto } = row;
      pages.push({ ...content, id, hlb: row.hlb, familyId: family, order, status, createdAt, updatedAt, savedDocIds, hasPhoto });
    } catch {
      unreadable += 1;
    }
  }
  return { pages, unreadable };
}

export interface DraftScan { id: string; photos: number; updatedAt: string }

/** Scans that were started for this HLB but never saved as a family, newest first. */
export async function listDrafts(userScope: string, hlb: string, savedFamilyIds: string[] = []): Promise<DraftScan[]> {
  if (!available()) return [];
  const drafts = new Map<string, DraftScan>();
  for (const row of await (await db()).getAllFromIndex('pages', 'scope', userScope)) {
    if (savedFamilyIds.includes(row.familyId) || normalizeHlb(row.hlb) !== normalizeHlb(hlb)) continue;
    const draft = drafts.get(row.familyId) ?? { id: row.familyId, photos: 0, updatedAt: row.updatedAt };
    draft.photos += 1;
    if (row.updatedAt > draft.updatedAt) draft.updatedAt = row.updatedAt;
    drafts.set(row.familyId, draft);
  }
  return [...drafts.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/** `which` is a document id for the cropped card, or 'photo' for the original. */
export async function loadImage(session: PageKey, pageId: string, which: string): Promise<Blob | null> {
  if (!available()) return null;
  const id = `${pageId}/${which}`;
  const row = await (await db()).get('images', id);
  if (!row) return null;
  try {
    return new Blob([await unseal(session, id, row.sealed)], { type: row.type });
  } catch {
    return null;
  }
}

/** Removes the big original and keeps the cropped card. */
export async function dropOriginal(pageId: string): Promise<void> {
  if (available()) await (await db()).delete('images', `${pageId}/photo`);
}

// ---------------------------------------------------------------------------
// Deleting
// ---------------------------------------------------------------------------

export async function deletePages(ids: string[]): Promise<void> {
  if (!available() || ids.length === 0) return;
  const tx = (await db()).transaction(['pages', 'images'], 'readwrite');
  for (const id of ids) {
    void tx.objectStore('pages').delete(id);
    for (const key of await tx.objectStore('images').index('page').getAllKeys(id)) void tx.objectStore('images').delete(key);
  }
  await tx.done;
}

async function deleteWhere(userScope: string, match: (row: PageRow) => boolean): Promise<number> {
  if (!available()) return 0;
  const rows = await (await db()).getAllFromIndex('pages', 'scope', userScope);
  const ids = rows.filter(match).map(r => r.id);
  await deletePages(ids);
  return ids.length;
}

export const deleteFamilyPages = (userScope: string, familyId: string) => deleteWhere(userScope, r => r.familyId === familyId);
export const deleteHlbPages = (userScope: string, hlb: string) => deleteWhere(userScope, r => normalizeHlb(r.hlb) === normalizeHlb(hlb));
export const deleteAllPages = (userScope: string) => deleteWhere(userScope, () => true);

const HOUR = 60 * 60 * 1000;

/** Pages that no longer belong to anything and may be removed. Pure, for testing. */
export function staleRows<T extends Pick<PageRow, 'familyId' | 'updatedAt' | 'savedDocIds'>>(
  rows: T[],
  families: Array<Pick<FamilyRecord, 'id' | 'documents'>>,
  retentionDays: number,
  now = Date.now(),
): T[] {
  const byId = new Map(families.map(f => [f.id, new Set(f.documents.map(d => d.id))]));
  const keepFor = Math.max(1, Math.min(365, retentionDays || 30)) * 24 * HOUR;
  return rows.filter(row => {
    const age = now - Date.parse(row.updatedAt);
    // Just changed: the family may still be on its way to being saved.
    if (!(age > HOUR / 60)) return false;
    if (isDraftId(row.familyId)) return age > keepFor;
    const docs = byId.get(row.familyId);
    // Deleting a family removes its photos at once (deleteFamilyPages). A family that is missing for any
    // other reason, such as a save that failed or an older backup, must not cost the user the photos.
    if (!docs) return age > keepFor;
    return row.savedDocIds.length > 0 && !row.savedDocIds.some(id => docs.has(id));
  });
}

/** Removes photos of deleted or expired families, deleted people, and forgotten unfinished scans. */
export async function cleanUpPages(userScope: string, families: FamilyRecord[], retentionDays: number): Promise<number> {
  if (!available()) return 0;
  const rows = await (await db()).getAllFromIndex('pages', 'scope', userScope);
  const stale = staleRows(rows, families, retentionDays);
  await deletePages(stale.map(r => r.id));
  return stale.length;
}

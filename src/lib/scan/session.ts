/**
 * Runs the whole pipeline for one household and keeps the screen informed.
 *
 *   photos → 1 store all → 2 image → 3 codes → 4 read → 5 extract → 6 save → 7 people → 8 tree
 *
 * Step 1 finishes for every photo before step 2 starts for any. Steps 2–6 run for a few
 * photos at a time. Steps 7–8 are worked out again from all pages after each change, so the
 * result never depends on the order of the photos.
 */
import { makeId, nowIso, type FamilyMember, type FamilyRecord } from '../phase-two';
import { addCodesToDoc, extractFromCodes, extractFromText, lacksNumber, readScore, type DocMeta } from './extract';
import type { ImageEngine } from './image-engine';
import type { PreparedCard, PreparedPhoto } from './image-task';
import { BLURRY_BELOW } from './image-core';
import { linkPages, type Decision, type LinkResult } from './link';
import {
  deletePages, dropOriginal, loadImage, loadPages, savePage, savePhoto,
  type PageKey, type StoredPage,
} from './page-store';
import { readCard, type ReadText } from './read-card';
import { splitBulkDocumentText } from './samples';
import type { DetectedCode, ExtractedDoc } from './types';

export type Stage = 'saving' | 'waiting' | 'image' | 'reading' | 'done' | 'failed';

export interface PageView extends StoredPage {
  stage: Stage;
}

export interface ScanSnapshot {
  pages: PageView[];
  result: LinkResult;
  /** Photos not finished yet. */
  pending: number;
  /** True while photos are still being written to the phone. */
  storing: boolean;
  notice: string;
}

export interface SessionOptions {
  key: PageKey | null;
  hlb: string;
  /** The saved family, or a draft id. */
  familyId: string;
  /** The photos have no saved family: bring back every page, not only the unanswered ones. */
  isDraft?: boolean;
  existingMembers?: FamilyMember[];
  existingHeadId?: string;
  maxMembers: number;
  keepFullIds?: boolean;
  /** Second language to read, such as 'hin'. Empty for English only. */
  language: string;
  images: Pick<ImageEngine, 'prepare'>;
  read: ReadText;
  /** Photos worked on at the same time. */
  parallel?: number;
}

/** Below this share of the photo, a card that made no sense may be the wrong shape. */
const DOUBTFUL_AREA = 0.5;
const SHARP = 0.4;

const isUseful = (doc: ExtractedDoc) => doc.scope !== 'unclear';

export class ScanSession {
  private pages: PageView[] = [];
  private photos = new Map<string, Blob>();
  private views = new Map<string, Blob>();
  private waiting: string[] = [];
  private running = 0;
  private storing = 0;
  private closed = false;
  private notice = '';
  private listeners = new Set<() => void>();
  private snapshot: ScanSnapshot;

  constructor(private readonly options: SessionOptions) {
    this.snapshot = this.build();
  }

  // --- for the screen ---

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): ScanSnapshot => this.snapshot;

  private build(): ScanSnapshot {
    const docs = this.pages.flatMap(p => p.docs.filter(d => !p.open || p.open.includes(d.id)));
    const decisions: Record<string, Decision> = Object.assign({}, ...this.pages.map(p => p.decisions));
    const { hlb, existingMembers, existingHeadId, maxMembers } = this.options;
    return {
      pages: [...this.pages],
      result: linkPages({ hlb, docs, existingMembers, existingHeadId, maxMembers, decisions }),
      pending: this.pages.filter(p => p.stage !== 'done' && p.stage !== 'failed').length,
      storing: this.storing > 0,
      notice: this.notice,
    };
  }

  private changed(relink = true): void {
    if (this.closed) return;
    this.snapshot = relink ? this.build() : {
      ...this.snapshot,
      pages: [...this.pages],
      pending: this.pages.filter(p => p.stage !== 'done' && p.stage !== 'failed').length,
      storing: this.storing > 0,
      notice: this.notice,
    };
    for (const listener of this.listeners) listener();
  }

  private patch(id: string, change: Partial<PageView>, relink = false): PageView | undefined {
    let next: PageView | undefined;
    this.pages = this.pages.map(p => (p.id === id ? (next = { ...p, ...change, updatedAt: nowIso() }) : p));
    this.changed(relink);
    return next;
  }

  // --- opening and closing ---

  /** Brings back photos from a scan that was not finished. */
  async open(): Promise<void> {
    const { key, hlb, familyId, isDraft } = this.options;
    if (!key) return;
    const { pages, unreadable } = await loadPages(key, hlb, familyId);
    if (this.closed) return;
    const back = isDraft
      ? pages.map(p => ({ ...p, open: undefined, savedDocIds: [] }))
      : pages.filter(p => p.status !== 'read' || p.savedDocIds.length === 0 || (p.open?.length ?? 0) > 0);
    this.pages = [
      ...back.map((p): PageView => ({ ...p, stage: p.status === 'read' ? 'done' : p.status === 'failed' ? 'failed' : 'waiting' })),
      ...this.pages,
    ];
    if (unreadable > 0) this.notice = `${unreadable} older photo${unreadable === 1 ? '' : 's'} could not be opened with this vault.`;
    this.waiting.push(...back.filter(p => p.status === 'stored').map(p => p.id));
    this.changed();
    this.pump();
  }

  close(): void {
    this.closed = true;
    this.waiting = [];
    this.photos.clear();
    this.views.clear();
    this.listeners.clear();
  }

  // --- adding ---

  private blankPage(fileName: string): PageView {
    const at = nowIso();
    const order = Math.max(0, ...this.pages.map(p => p.order)) + 1;
    return {
      id: makeId('page'), hlb: this.options.hlb, familyId: this.options.familyId, order, status: 'stored', stage: 'saving',
      createdAt: at, updatedAt: at, savedDocIds: [], hasPhoto: false, fileName, docs: [], decisions: {},
    };
  }

  /** Step 1: every photo is saved before any of them is processed. */
  async addPhotos(files: Array<Blob & { name?: string }>): Promise<void> {
    this.notice = '';
    const added = files.map(file => {
      const page = this.blankPage(file.name || 'Photo');
      this.pages = [...this.pages, page];
      this.photos.set(page.id, file);
      return page.id;
    });
    if (added.length === 0) return;
    this.storing += 1;
    this.changed(false);
    for (const id of added) {
      const page = this.pages.find(p => p.id === id);
      const photo = this.photos.get(id);
      if (!page || !photo) continue;
      try {
        const { stage: _stage, ...record } = page;
        if (this.options.key) {
          await savePhoto(this.options.key, record, photo);
          if (!this.pages.some(p => p.id === id)) { await deletePages([id]); continue; }
        }
        this.patch(id, { hasPhoto: true, stage: 'waiting' });
      } catch (err) {
        // Still read it, so the information is not lost, but say clearly that the photo is not safe.
        this.notice = err instanceof Error ? err.message : 'A photo could not be saved on this phone.';
        this.patch(id, { stage: 'waiting', problem: 'Photo is not saved on this phone' });
      }
    }
    this.storing -= 1;
    this.waiting.push(...added.filter(id => this.pages.some(p => p.id === id)));
    this.changed(false);
    this.pump();
  }

  async addText(text: string): Promise<void> {
    for (const chunk of splitBulkDocumentText(text)) {
      const page = this.blankPage('Typed text');
      const doc = await extractFromText(chunk, this.metaFor(page, 0));
      const done: PageView = { ...page, fileName: doc.fileName, stage: 'done', status: 'read', docs: [doc] };
      this.pages = [...this.pages, done];
      await this.store(done);
    }
    this.changed();
  }

  // --- working through the photos ---

  private pump(): void {
    const limit = Math.max(1, this.options.parallel ?? 2);
    while (!this.closed && this.running < limit && this.waiting.length > 0) {
      const id = this.waiting.shift()!;
      this.running += 1;
      void this.process(id).finally(() => {
        this.running -= 1;
        this.pump();
      });
    }
  }

  private metaFor(page: StoredPage, index: number): DocMeta {
    return {
      id: `doc_${page.id.replace(/^page_/, '')}_${index}`, pageId: page.id, fileName: page.fileName,
      order: page.order + index / 10, keepFullIds: this.options.keepFullIds,
    };
  }

  private async readPrepared(page: StoredPage, prepared: PreparedPhoto, from = 0): Promise<Array<{ doc: ExtractedDoc; card: PreparedCard; words: number; cutOff?: boolean }>> {
    const langs = this.options.language ? `eng+${this.options.language}` : 'eng';
    return Promise.all(prepared.cards.map(async (card, i) => {
      const meta = this.metaFor(page, from + i);
      const codes: DetectedCode[] = prepared.codes.filter(c => c.card === i || prepared.cards.length === 1);
      const fromCode = await extractFromCodes(codes, meta);
      const f = fromCode?.person.facts;
      // An Aadhaar QR holds the full printed record, exactly: no need to read the card at all.
      if (fromCode && f?.name && (f.dateOfBirth || f.permanentAddress)) return { doc: fromCode, card, words: 99 };
      const { doc, upsideDown, words, cutOff } = await readCard(card.gray, meta, this.options.read, langs);
      const joined = addCodesToDoc(doc, codes, this.options.keepFullIds);
      if (fromCode && f) {
        Object.assign(joined.person.facts, f);
        Object.assign(joined.person.ids, fromCode.person.ids);
        if (joined.scope === 'unclear') joined.scope = fromCode.scope;
      }
      if (!isUseful(joined)) {
        if (card.sharpness < BLURRY_BELOW) joined.problems = ['Photo is blurred'];
        // Sharp ink, yet hardly a real word: handwriting. Another photo would not help.
        else if (card.sharpness >= SHARP && words >= 5 && joined.typeConfidence === 'low') joined.problems = ['Handwriting cannot be read. Choose whose page it is, and type the details after saving'];
      }
      return { doc: { ...joined, ...(upsideDown ? { turned: true } : {}) }, card, words, cutOff };
    }));
  }

  private async process(id: string): Promise<void> {
    const start = performance.now();
    const page = this.pages.find(p => p.id === id);
    if (!page || this.closed) return;
    try {
      const photo = this.photos.get(id) ?? (this.options.key ? await loadImage(this.options.key, id, 'photo') : null);
      if (!photo) throw new Error('The saved photo could not be opened.');
      this.patch(id, { stage: 'image' });
      const prepared = await this.options.images.prepare(photo);
      if (this.closed) return;
      this.patch(id, { stage: 'reading' });
      const t1 = performance.now();
      let reads = await this.readPrepared(page, prepared);

      // A second shape without words is a tile or a shadow, not a card.
      const useful = reads.filter(r => isUseful(r.doc));
      if (useful.length > 0) reads = reads.filter(r => isUseful(r.doc) || r.words >= 6);
      // Nothing made sense: the cut may be wrong, so read the whole photo once.
      const cut = prepared.cards.some(c => c.area < 0.97);
      if (useful.length === 0 && cut && (reads.every(r => r.card.area < DOUBTFUL_AREA) || reads.length > 1)) {
        const whole = await this.readPrepared(page, { ...(await this.options.images.prepare(photo, true)), codes: [] }, 5);
        if (isUseful(whole[0].doc) || whole[0].words > Math.max(...reads.map(r => r.words))) reads = whole;
      } else if (cut && reads.length === 1 && reads[0].card.area < DOUBTFUL_AREA && (reads[0].cutOff || lacksNumber(reads[0].doc))) {
        // Something was read, but the cut seems to run through the card.
        const whole = await this.readPrepared(page, { ...(await this.options.images.prepare(photo, true)), codes: prepared.codes.map(c => ({ ...c, card: 0 })) }, 5);
        const found = (doc: ExtractedDoc) => Object.keys(doc.person.facts).length + Object.values(doc.person.ids).filter(i => i?.ok).length;
        if (found(whole[0].doc) > found(reads[0].doc) && readScore(whole[0].doc) > readScore(reads[0].doc)) reads = whole;
      }
      if (this.closed) return;

      const docs = reads.map(r => r.doc);
      for (const r of reads) this.views.set(r.doc.id, r.card.view);
      const timing = {
        ...prepared.timing, read: performance.now() - t1, total: performance.now() - start,
      };
      const next = this.patch(id, {
        docs, stage: 'done', status: 'read', problem: page.problem,
        timing: Object.fromEntries(Object.entries(timing).map(([k, v]) => [k, Math.round(v)])),
      }, true);
      if (next) await this.store(next, reads.map(r => ({ docId: r.doc.id, image: r.card.view })));
      // The original is safe on disk; no need to hold it in memory too.
      if (next?.hasPhoto && this.options.key) this.photos.delete(id);
    } catch (err) {
      if (this.closed) return;
      const problem = err instanceof Error ? err.message : 'This photo could not be read.';
      const next = this.patch(id, { stage: 'failed', status: 'failed', problem });
      if (next) await this.store(next);
    }
  }

  private async store(page: PageView, cards: Array<{ docId: string; image: Blob }> = []): Promise<void> {
    if (!this.options.key || this.closed) return;
    const { stage: _stage, ...record } = page;
    try {
      await savePage(this.options.key, record, cards);
      // Deleted by the user while it was being written.
      if (!this.pages.some(p => p.id === page.id)) await deletePages([page.id]);
    } catch (err) {
      this.notice = err instanceof Error ? err.message : 'Could not save on this phone.';
      this.changed(false);
    }
  }

  // --- what the user can do ---

  /** `key` is a document id, or `docId#row` for a name on a ration card. */
  async decide(key: string, decision: Decision | null): Promise<void> {
    const docId = key.split('#')[0];
    const page = this.pages.find(p => p.docs.some(d => d.id === docId));
    if (!page) return;
    const decisions = { ...page.decisions };
    if (decision) decisions[key] = decision; else delete decisions[key];
    const next = this.patch(page.id, { decisions }, true);
    if (next) await this.store(next);
  }

  async removePage(id: string): Promise<void> {
    this.pages = this.pages.filter(p => p.id !== id);
    this.waiting = this.waiting.filter(w => w !== id);
    this.photos.delete(id);
    this.changed();
    await deletePages([id]);
  }

  /** A better photo of the same page: the new one is saved first, then the old one goes. */
  async replacePage(id: string, file: Blob & { name?: string }): Promise<void> {
    await this.addPhotos([file]);
    await this.removePage(id);
  }

  async clear(): Promise<void> {
    const ids = this.pages.map(p => p.id);
    this.pages = [];
    this.waiting = [];
    this.photos.clear();
    this.views.clear();
    this.notice = '';
    this.changed();
    await deletePages(ids);
  }

  /** The straightened card if there is one, else the original photo. */
  async picture(pageId: string, docId?: string): Promise<Blob | null> {
    const held = (docId && this.views.get(docId)) || (!docId && this.photos.get(pageId));
    if (held) return held;
    const { key } = this.options;
    if (!key) return this.photos.get(pageId) ?? null;
    return (docId ? await loadImage(key, pageId, docId) : null) ?? loadImage(key, pageId, 'photo');
  }

  /**
   * After the family is saved: photos now belong to it. Pages that still need an answer or a
   * new photo stay open and keep their original; the rest keep the straightened card only,
   * which is about ten times smaller.
   */
  async finish(family: Pick<FamilyRecord, 'id' | 'documents'>): Promise<void> {
    const { key } = this.options;
    if (!key) return;
    const saved = new Set(family.documents.map(d => d.id));
    const asked = new Set(this.snapshot.result.review.filter(r => r.kind !== 'same-person').map(r => r.docId));
    for (const page of this.pages) {
      const savedDocIds = page.docs.filter(d => saved.has(d.id)).map(d => d.id);
      const open = page.docs.filter(d => !saved.has(d.id) || asked.has(d.id)).map(d => d.id);
      const { stage: _stage, ...record } = page;
      // Written directly: this must also work when the scanner has just been closed.
      await savePage(key, { ...record, familyId: family.id, savedDocIds: [...new Set([...page.savedDocIds, ...savedDocIds])], open, updatedAt: nowIso() });
      if (page.status === 'read' && open.length === 0) await dropOriginal(page.id);
    }
  }
}

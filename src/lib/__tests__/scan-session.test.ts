import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FamilyRecord } from '../phase-two';
import { withAadhaarCheckDigit } from '../scan/validators';
import type { PreparedPhoto } from '../scan/image-task';
import { pageFromText } from '../scan/layout';
import {
  cleanUpPages, deleteAllPages, deleteFamilyPages, listDrafts, loadImage, loadPages, newDraftId, staleRows, type PageKey,
} from '../scan/page-store';
import { ScanSession, type SessionOptions } from '../scan/session';
import { sampleSyntheticQrPayload } from '../phase-two-doc-parser';

const HLB = '0042';
const makeKey = async (userScope = 'user:test'): Promise<PageKey> => ({
  userScope, key: await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']),
});
const photo = (text: string, name = 'photo.jpg') => new File([text], name, { type: 'image/jpeg' });

/** Stands in for the camera work: the "photo" is the text printed on the card. */
const prepare = async (file: Blob, codes: PreparedPhoto['codes'] = []): Promise<PreparedPhoto> => {
  const data = new Uint8ClampedArray(await file.arrayBuffer());
  return {
    cards: [{ gray: { width: data.length, height: 1, data }, view: new Blob(['cut:', data], { type: 'image/jpeg' }), area: 1, sharpness: 1 }],
    codes, timing: { open: 1, find: 1, codes: 1, flatten: 1 },
  };
};
const read: SessionOptions['read'] = async image => pageFromText(new TextDecoder().decode(image.data), 90);

const uid = (first11: string) => withAadhaarCheckDigit(first11).replace(/(\d{4})(?=\d)/g, '$1 ');
const FRONT = `Government of India\nMohan Verma\nDOB: 10/01/1985\nMALE\n${uid('31112222333')}`;
const BACK = `Unique Identification Authority of India\nAddress:\nS/O: Hari Verma, Ward 2, Lucknow - 226001\n${uid('31112222333')}`;
const STRAY = `Unique Identification Authority of India\nAddress:\nW/O: Someone Else, Kanpur - 208001\n${uid('51112222777')}`;

const make = (key: PageKey | null, familyId: string, more: Partial<SessionOptions> = {}) =>
  new ScanSession({ key, hlb: HLB, familyId, maxMembers: 10, language: 'hin', images: { prepare: f => prepare(f) }, read, ...more });
const settled = (s: ScanSession) => vi.waitFor(() => {
  const { pending, storing } = s.getSnapshot();
  if (pending || storing) throw new Error('still working');
}, { timeout: 4000 });
const blobText = async (b: Blob | null) => (b ? b.text() : null);

let key: PageKey;
beforeEach(async () => {
  key = await makeKey();
  await deleteAllPages(key.userScope);
});

describe('Scan session', () => {
  it('saves every photo before it starts work on any', async () => {
    const draft = newDraftId();
    const savedWhenWorkBegan: number[] = [];
    const s = make(key, draft, {
      images: { prepare: async f => { savedWhenWorkBegan.push((await loadPages(key, HLB, draft)).pages.length); return prepare(f); } },
    });
    await s.addPhotos([photo(FRONT), photo(BACK), photo(STRAY)]);
    await settled(s);
    expect(savedWhenWorkBegan).toEqual([3, 3, 3]);
  });

  it('goes from photos to linked people', async () => {
    const s = make(key, newDraftId());
    await s.addPhotos([photo(BACK), photo(FRONT)]);
    await settled(s);
    const { result } = s.getSnapshot();
    expect(result.people).toHaveLength(1);
    expect(result.people[0].docIds).toHaveLength(2);
    expect(result.people[0].member.fields).toMatchObject({ name: 'Mohan Verma', dateOfBirth: '1985-01-10' });
    expect(result.review).toHaveLength(0);
  });

  it('does not read the card at all when its QR holds everything', async () => {
    const reader = vi.fn(read);
    const s = make(key, newDraftId(), {
      read: reader,
      images: { prepare: f => prepare(f, [{ format: 'QRCode', rawValue: sampleSyntheticQrPayload(), card: 0 }]) },
    });
    await s.addPhotos([photo('unreadable')]);
    await settled(s);
    expect(reader).not.toHaveBeenCalled();
    expect(s.getSnapshot().result.people[0].member.fields.name).toContain('Sita Devi');
  });

  it('continues after the app is closed in the middle of a scan', async () => {
    const draft = newDraftId();
    const stuck = make(key, draft, { images: { prepare: () => new Promise(() => undefined) } });
    await stuck.addPhotos([photo(FRONT), photo(BACK)]);
    stuck.close();

    expect(await listDrafts(key.userScope, HLB)).toMatchObject([{ id: draft, photos: 2 }]);
    const again = make(key, draft);
    await again.open();
    await settled(again);
    expect(again.getSnapshot().result.people[0].docIds).toHaveLength(2);
  });

  it('keeps a page it cannot open and says so', async () => {
    const draft = newDraftId();
    const s = make(key, draft, { images: { prepare: async () => { throw new Error('Not a photo'); } } });
    await s.addPhotos([photo('???')]);
    await settled(s);
    expect(s.getSnapshot().pages[0]).toMatchObject({ stage: 'failed', problem: 'Not a photo' });
    expect((await loadPages(key, HLB, draft)).pages).toHaveLength(1);
  });

  it('remembers answers', async () => {
    const draft = newDraftId();
    const s = make(key, draft);
    await s.addPhotos([photo(FRONT), photo(STRAY)]);
    await settled(s);
    const { review, people } = s.getSnapshot().result;
    expect(review).toHaveLength(1);
    await s.decide(review[0].key, { kind: 'person', ref: people[0].ref });
    expect(s.getSnapshot().result.review).toHaveLength(0);
    s.close();
    const again = make(key, draft);
    await again.open();
    expect(again.getSnapshot().result.review).toHaveLength(0);
    expect(again.getSnapshot().result.people[0].docIds).toHaveLength(2);
  });

  it('after saving, keeps the small picture of finished pages and the original of open ones', async () => {
    const s = make(key, newDraftId());
    await s.addPhotos([photo(FRONT), photo(STRAY)]);
    await settled(s);
    const { result, pages } = s.getSnapshot();
    await s.finish({ id: 'family_1', documents: result.documents });
    s.close();

    const [front, stray] = pages;
    expect(await loadImage(key, front.id, 'photo')).toBeNull();
    expect(await blobText(await loadImage(key, front.id, front.docs[0].id))).toContain('cut:');
    expect(await blobText(await loadImage(key, stray.id, 'photo'))).toBe(STRAY);
    expect(await listDrafts(key.userScope, HLB, ['family_1'])).toHaveLength(0);

    const later = make(key, 'family_1', { existingMembers: result.members, existingHeadId: result.headMemberId });
    await later.open();
    expect(later.getSnapshot().pages.map(p => p.id)).toEqual([stray.id]);
    expect(later.getSnapshot().result.review).toHaveLength(1);
  });

  it('offers the photos again when their family was never written to the vault', async () => {
    const s = make(key, newDraftId());
    await s.addPhotos([photo(FRONT), photo(BACK)]);
    await settled(s);
    await s.finish({ id: 'family_lost', documents: s.getSnapshot().result.documents });
    s.close();
    expect(await listDrafts(key.userScope, HLB, ['family_lost'])).toHaveLength(0);
    expect(await listDrafts(key.userScope, HLB, ['family_other'])).toMatchObject([{ id: 'family_lost', photos: 2 }]);
    const again = make(key, 'family_lost', { isDraft: true });
    await again.open();
    expect(again.getSnapshot().result.people[0].member.fields.name).toBe('Mohan Verma');
    expect(again.getSnapshot().result.documents).toHaveLength(2);
  });

  it('does not bring back a page that was deleted while it was being read', async () => {
    const draft = newDraftId();
    let go = () => undefined as void;
    const s = make(key, draft, { images: { prepare: async f => { await new Promise<void>(r => { go = r; }); return prepare(f); } } });
    await s.addPhotos([photo(FRONT)]);
    await s.removePage(s.getSnapshot().pages[0].id);
    go();
    await new Promise(r => { setTimeout(r, 60); });
    expect(s.getSnapshot().pages).toHaveLength(0);
    expect((await loadPages(key, HLB, draft)).pages).toHaveLength(0);
  });
});

describe('Photo storage', () => {
  it('writes nothing readable to disk and opens only with the right key', async () => {
    const draft = newDraftId();
    const s = make(key, draft);
    await s.addPhotos([photo(FRONT)]);
    await settled(s);
    const db = await new Promise<IDBDatabase>((ok, no) => { const r = indexedDB.open('nakshabot-phase2-scans'); r.onsuccess = () => ok(r.result); r.onerror = no; });
    let raw = '';
    for (const name of db.objectStoreNames) {
      const rows = await new Promise<unknown[]>(ok => { const r = db.transaction(name).objectStore(name).getAll(); r.onsuccess = () => ok(r.result); });
      raw += JSON.stringify(rows, (_k, v) => (v instanceof ArrayBuffer ? new TextDecoder('latin1').decode(v) : ArrayBuffer.isView(v) ? new TextDecoder('latin1').decode(v) : v));
    }
    db.close();
    expect(raw).not.toContain('Mohan');
    expect(raw).not.toContain('3111 2222');

    const other = await makeKey();
    expect(await loadPages(other, HLB, draft)).toMatchObject({ pages: [], unreadable: 1 });
    // The row itself must survive a wrong key.
    expect((await loadPages(key, HLB, draft)).pages).toHaveLength(1);
  });

  it('deletes the photos of a deleted family and leaves the others', async () => {
    for (const id of ['family_a', 'family_b']) {
      const s = make(key, id);
      await s.addPhotos([photo(FRONT)]);
      await settled(s);
    }
    await deleteFamilyPages(key.userScope, 'family_a');
    expect((await loadPages(key, HLB, 'family_a')).pages).toHaveLength(0);
    expect((await loadPages(key, HLB, 'family_b')).pages).toHaveLength(1);
    // Just added: not removed by the clean-up even though the family is not saved yet.
    expect(await cleanUpPages(key.userScope, [], 30)).toBe(0);
  });

  it('finds photos whose family, person or time is gone', () => {
    const now = Date.parse('2026-12-23T10:00:00Z');
    const day = (n: number) => new Date(now - n * 86_400_000).toISOString();
    const families = [{ id: 'f1', documents: [{ id: 'd1' }] }] as unknown as FamilyRecord[];
    const row = (familyId: string, savedDocIds: string[], age: number) => ({ familyId, savedDocIds, updatedAt: day(age) });
    const keep = [row('f1', ['d1'], 5), row('f1', [], 5), row(newDraftId(), [], 5), row('gone', ['d9'], 5)];
    const drop = [row('gone', ['d9'], 31), row('f1', ['deleted'], 5), row(newDraftId(), [], 31)];
    expect(staleRows([...keep, ...drop], families, 30, now)).toEqual(drop);
  });
});

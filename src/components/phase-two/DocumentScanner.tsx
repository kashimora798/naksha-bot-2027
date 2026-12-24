import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Button, Sheet } from '../ui';
import { Icon } from './Icons';
import LiveCamera from './LiveCamera';
import { Choice, PagePicture, PersonCard, relationOf, ReviewCard } from './ScanParts';
import { memberName, PHASE_TWO_PLAN, type FamilyMember, type FamilyRecord } from '../../lib/phase-two';
import { DOCUMENT_TYPE_LABELS } from '../../lib/phase-two-doc-parser';
import type { LinkResult } from '../../lib/scan/link';
import { createImageEngine, type ImageEngine } from '../../lib/scan/image-engine';
import { createOcrEngine, DEFAULT_SCAN_LANGUAGE, SCAN_LANGUAGES, type OcrEngine } from '../../lib/scan/ocr-engine';
import { deletePages, keepStorage, listDrafts, loadPages, newDraftId, type DraftScan, type PageKey } from '../../lib/scan/page-store';
import { sampleHouseholdDocuments } from '../../lib/scan/samples';
import { ScanSession, type PageView, type ScanSnapshot, type Stage } from '../../lib/scan/session';

interface DocumentScannerProps {
  open: boolean;
  hlb: string;
  /** Key of the unlocked vault. Photos are sealed with it. */
  vaultKey?: PageKey | null;
  /** The saved family being added to; empty for a new family. */
  familyId?: string;
  /** Saved families of this HLB. Photos that belong to none of them are offered as an unfinished scan. */
  savedFamilyIds?: string[];
  existingMembers?: FamilyMember[];
  existingHeadId?: string;
  maxMembers?: number;
  realScansEnabled?: boolean;
  sensitiveIdRetentionAuthorized?: boolean;
  onClose: () => void;
  /** Saves the family. Returns the saved record, or null when it could not be saved. */
  onUseHousehold: (result: LinkResult) => FamilyRecord | null;
}

const LANGUAGE_KEY = 'nakshabot-scan-language';

function savedLanguage(): string {
  try {
    const code = localStorage.getItem(LANGUAGE_KEY);
    return code !== null && SCAN_LANGUAGES.some(l => l.code === code) ? code : DEFAULT_SCAN_LANGUAGE;
  } catch { return DEFAULT_SCAN_LANGUAGE; }
}

const STAGES: Record<Stage, string> = {
  saving: 'Saving…', waiting: 'Saved · waiting', image: 'Straightening…', reading: 'Reading…', done: 'Read', failed: 'Not opened',
};

const EMPTY: ScanSnapshot = {
  pages: [], pending: 0, storing: false, notice: '',
  result: { people: [], members: [], headMemberId: '', review: [], householdDocIds: [], skippedDocIds: [], documents: [], assigned: {} },
};
const noSubscribe = () => () => undefined;
const emptySnapshot = () => EMPTY;

const when = (iso: string) => new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export default function DocumentScanner({
  open,
  hlb,
  vaultKey = null,
  familyId = '',
  savedFamilyIds = [],
  existingMembers = [],
  existingHeadId,
  maxMembers = PHASE_TWO_PLAN.membersPerHousehold,
  realScansEnabled = false,
  sensitiveIdRetentionAuthorized = false,
  onClose,
  onUseHousehold,
}: DocumentScannerProps) {
  const [session, setSession] = useState<ScanSession | null>(null);
  const [language, setLanguage] = useState(savedLanguage);
  const [drafts, setDrafts] = useState<DraftScan[]>([]);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [zoom, setZoom] = useState<{ pageId: string; docId?: string } | null>(null);
  const [text, setText] = useState('');
  const [textOpen, setTextOpen] = useState(false);
  const [photosOpen, setPhotosOpen] = useState(false);
  const [message, setMessage] = useState('');
  const [finishing, setFinishing] = useState(false);
  const engines = useRef<{ images: ImageEngine; ocr: OcrEngine; language: string } | null>(null);
  const uploadRef = useRef<HTMLInputElement>(null);
  const cameraRef = useRef<HTMLInputElement>(null);
  const retakeRef = useRef<string | null>(null);
  const start = useRef({ existingMembers, existingHeadId });
  start.current = { existingMembers, existingHeadId };

  const { pages, result, pending, storing, notice } = useSyncExternalStore(session?.subscribe ?? noSubscribe, session?.getSnapshot ?? emptySnapshot, emptySnapshot);
  const scope = vaultKey?.userScope ?? '';

  /** Starts (or restarts) work on one batch of photos. */
  const begin = useCallback((batch: string, lang: string): ScanSession => {
    if (engines.current && engines.current.language !== lang) {
      engines.current.ocr.stop();
      engines.current.images.stop();
      engines.current = null;
    }
    engines.current ??= { images: createImageEngine(), ocr: createOcrEngine(lang || undefined), language: lang };
    const { images, ocr } = engines.current;
    const next = new ScanSession({
      key: vaultKey, hlb, familyId: batch, isDraft: !familyId, maxMembers, language: lang, images, read: ocr.read, parallel: ocr.size + 1,
      keepFullIds: sensitiveIdRetentionAuthorized, ...start.current,
    });
    setSession(old => { old?.close(); return next; });
    void next.open().catch(() => setMessage('Saved photos could not be opened. Close and open the scanner again.'));
    return next;
    // Existing people are read when the scanner opens; they cannot change while it is open.
  }, [vaultKey, hlb, familyId, maxMembers, sensitiveIdRetentionAuthorized]);

  useEffect(() => {
    if (!open) return;
    setMessage(''); setText(''); setTextOpen(false); setPhotosOpen(false); setZoom(null); setFinishing(false);
    begin(familyId || newDraftId(), savedLanguage());
    if (!familyId && scope) void listDrafts(scope, hlb, savedFamilyIds).then(setDrafts).catch(() => undefined);
    else setDrafts([]);
    void keepStorage();
    // Load the reader while the user aims the camera.
    if (realScansEnabled) void engines.current?.ocr.warmUp().catch(() => undefined);
    return () => {
      setSession(old => { old?.close(); return null; });
      setCameraOpen(false);
      engines.current?.ocr.stop();
      engines.current?.images.stop();
      engines.current = null;
    };
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const addFiles = (list: Iterable<File> | null) => {
    const files = Array.from(list ?? []);
    if (uploadRef.current) uploadRef.current.value = '';
    if (cameraRef.current) cameraRef.current.value = '';
    if (!session || files.length === 0) return;
    // Phones sometimes give photos without a type; the image step decides then.
    const photos = files.filter(f => f.type.startsWith('image/') || !f.type);
    const others = files.length - photos.length;
    setMessage(others > 0 ? `${plural(others, 'file')} not added: only photos can be read. For a PDF, take a photo or screenshot of the page.` : '');
    const old = retakeRef.current;
    retakeRef.current = null;
    if (old && photos.length > 0) void session.replacePage(old, photos[0]);
    else if (photos.length > 0) void session.addPhotos(photos);
  };

  const openCamera = (retake: string | null = null) => {
    setZoom(null);
    retakeRef.current = retake;
    if (typeof navigator !== 'undefined' && navigator.mediaDevices && 'getUserMedia' in navigator.mediaDevices) setCameraOpen(true);
    else cameraRef.current?.click();
  };

  const onLivePhoto = (photo: File) => {
    const wasRetake = Boolean(retakeRef.current);
    addFiles([photo]);
    if (wasRetake) setCameraOpen(false);
  };

  const addText = async () => {
    await session?.addText(text);
    setText(''); setTextOpen(false);
  };

  const addSample = async () => {
    for (const s of sampleHouseholdDocuments()) await session?.addText(s.payload);
  };

  const changeLanguage = (code: string) => {
    setLanguage(code);
    try { localStorage.setItem(LANGUAGE_KEY, code); } catch { /* private mode */ }
    if (pages.length === 0) begin(familyId || newDraftId(), code);
    else setMessage('The new language is used from the next scan.');
  };

  const deleteDraft = async (draft: DraftScan) => {
    if (!vaultKey || !window.confirm(`Delete ${plural(draft.photos, 'photo')} from this unfinished scan?`)) return;
    const { pages: old } = await loadPages(vaultKey, hlb, draft.id);
    await deletePages(old.map(p => p.id));
    setDrafts(list => list.filter(d => d.id !== draft.id));
  };

  const save = async () => {
    if (!session || finishing) return;
    setFinishing(true);
    const family = onUseHousehold(result);
    if (!family) { setFinishing(false); return; }
    try { await session.finish(family); } catch (err) { console.warn('Photos were not linked to the family', err); }
    onClose();
  };

  const busy = pending > 0 || storing;
  const doneCount = pages.length - pending;
  const changedPeople = result.people.filter(p => p.docIds.length > 0 || p.filled.length > 0);
  const failed = pages.filter(p => p.stage === 'failed');
  const household = result.householdDocIds.flatMap(id => pages.flatMap(p => p.docs.filter(d => d.id === id).map(doc => ({ page: p, doc }))));
  const canSave = !busy && !finishing && (changedPeople.length > 0 || household.length > 0) && result.members.length > 0;
  const zoomPage = zoom ? pages.find(p => p.id === zoom.pageId) : undefined;
  const zoomDoc = zoomPage?.docs.find(d => d.id === zoom?.docId);
  const ownerOf = (page: PageView): string => {
    if (page.stage !== 'done') return STAGES[page.stage];
    const names = page.docs.map(d => {
      const person = result.people.find(p => p.id === result.assigned[d.id]);
      return person ? memberName(person.member) : result.householdDocIds.includes(d.id) ? 'Whole family' : 'Needs you';
    });
    return [...new Set(names)].join(', ');
  };

  return (
    <>
      <Sheet open={open} onClose={onClose} title="Scan papers · कागज़ स्कैन करें" maxWidth="md" className="phase2-sheet" panelClassName="phase2-sheet-panel" closeIcon={<Icon name="close" size={18} />}>
        <div className="phase2-sheet-content space-y-4">
          <input ref={uploadRef} type="file" accept="image/*" multiple className="hidden" onChange={e => addFiles(e.target.files)} />
          <input ref={cameraRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={e => addFiles(e.target.files)} />

          {pages.length === 0 && drafts.map(draft => (
            <div key={draft.id} className="rounded-[var(--radius-lg)] border border-amber-300 bg-amber-50 p-3">
              <p className="text-sm font-bold text-amber-950">Unfinished scan: {plural(draft.photos, 'photo')}</p>
              <p className="text-sm text-amber-900">Saved {when(draft.updatedAt)}, not made into a family yet.</p>
              <div className="mt-2 flex gap-2">
                <Choice main onClick={() => { setDrafts([]); begin(draft.id, language); }}>Continue</Choice>
                <Choice danger onClick={() => void deleteDraft(draft)}>Delete</Choice>
              </div>
            </div>
          ))}

          <div className="grid grid-cols-2 gap-3">
            <Button size="lg" fullWidth disabled={!realScansEnabled || finishing} onClick={() => openCamera()} icon={<Icon name="camera" size={22} />} className="min-h-20 flex-col gap-1">
              {pages.length > 0 ? 'Scan more' : 'Camera'}
            </Button>
            <Button size="lg" variant="tinted" fullWidth disabled={!realScansEnabled || finishing} onClick={() => { retakeRef.current = null; uploadRef.current?.click(); }} icon={<Icon name="upload" size={22} />} className="min-h-20 flex-col gap-1">
              Upload photos
            </Button>
          </div>
          {!realScansEnabled && <p className="text-sm text-[var(--color-ink-secondary)]">Scanning is turned off in the admin settings.</p>}
          {pages.length === 0 && realScansEnabled && (
            <p className="text-sm text-[var(--color-ink-secondary)]">Scan all papers of one family, both sides, in any order. Photos are encrypted and saved on this phone only, then read.</p>
          )}

          {(message || notice) && <p role="alert" className="rounded-[var(--radius-md)] bg-rose-50 p-3 text-sm font-semibold text-[var(--color-danger)]">{message || notice}</p>}

          {busy && (
            <div className="space-y-1.5" role="status">
              <p className="text-sm font-bold text-[var(--color-ink)]">
                {storing ? `Saving ${plural(pages.length, 'photo')}…` : `Read ${doneCount} of ${pages.length}`}
              </p>
              <div className="h-2 overflow-hidden rounded-full bg-[var(--color-surface-2)]">
                <div className="h-full rounded-full bg-[var(--color-accent)] transition-[width]" style={{ width: `${Math.max(4, (doneCount / Math.max(1, pages.length)) * 100)}%` }} />
              </div>
            </div>
          )}

          {!busy && result.review.length + failed.length > 0 && (
            <section className="space-y-2">
              <h3 className="text-sm font-black text-[var(--color-ink)]">Needs your help ({result.review.length + failed.length})</h3>
              <ul className="space-y-3">
                {result.review.map(item => {
                  const page = pages.find(p => p.docs.some(d => d.id === item.docId));
                  return page && session ? (
                    <ReviewCard key={`${item.key}-${item.kind}`} session={session} item={item} page={page} people={result.people} onZoom={docId => setZoom({ pageId: page.id, docId })} onRetake={() => openCamera(page.id)} />
                  ) : null;
                })}
                {failed.map(page => (
                  <li key={page.id} className="space-y-2 rounded-[var(--radius-lg)] border border-amber-300 bg-[var(--color-surface)] p-3">
                    <p className="truncate text-sm font-bold text-[var(--color-ink)]">{page.fileName}</p>
                    <p className="text-sm text-[var(--color-ink-secondary)]">{page.problem}</p>
                    <div className="flex gap-2">
                      <Choice main onClick={() => openCamera(page.id)}>Take again</Choice>
                      <Choice danger onClick={() => void session?.removePage(page.id)}>Remove</Choice>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {result.people.length > 0 && pages.length > 0 && session && (
            <section className="space-y-2">
              <h3 className="text-sm font-black text-[var(--color-ink)]">People ({result.people.length} of {maxMembers})</h3>
              <ol className="space-y-2">
                {result.people.map((person, i) => (
                  <PersonCard key={person.id} session={session} person={person} number={i + 1} pages={pages} onZoom={(page, docId) => setZoom({ pageId: page.id, docId })} />
                ))}
              </ol>
              {household.length > 0 && (
                <p className="text-sm text-[var(--color-ink-secondary)]">
                  For the whole family: {household.map(h => DOCUMENT_TYPE_LABELS[h.doc.type]).join(', ')}
                </p>
              )}
            </section>
          )}

          {pages.length > 0 && session && (
            <section>
              <button type="button" onClick={() => setPhotosOpen(o => !o)} aria-expanded={photosOpen} className="flex min-h-11 w-full items-center justify-between text-sm font-black text-[var(--color-ink)]">
                <span>All pages ({pages.length})</span>
                <Icon name="chevron" size={18} className={`transition-transform ${photosOpen ? 'rotate-90' : ''}`} />
              </button>
              {photosOpen && (
                <ul className="grid grid-cols-3 gap-2">
                  {pages.map(page => (
                    <li key={page.id}>
                      <button type="button" onClick={() => setZoom({ pageId: page.id, docId: page.docs[0]?.id })} className="block w-full text-left">
                        {page.hasPhoto && page.stage !== 'saving'
                          ? <PagePicture session={session} pageId={page.id} docId={page.docs[0]?.id} turned={page.docs[0]?.turned} className="h-20 w-full rounded-[var(--radius-sm)] border border-[var(--color-hairline)] object-cover" />
                          : <div className="flex h-20 w-full items-center justify-center rounded-[var(--radius-sm)] bg-[var(--color-surface-2)] text-[var(--color-ink-tertiary)]"><Icon name="file" size={20} /></div>}
                        <span className="mt-1 block truncate text-xs font-bold text-[var(--color-ink)]">{page.docs.length ? page.docs.map(d => DOCUMENT_TYPE_LABELS[d.type]).join(' + ') : page.fileName}</span>
                        <span className="block truncate text-xs text-[var(--color-ink-secondary)]">{ownerOf(page)}{page.timing?.total ? ` · ${(page.timing.total / 1000).toFixed(1)} s` : ''}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}

          {textOpen && (
            <div className="space-y-2">
              <textarea value={text} onChange={e => setText(e.target.value)} rows={4} aria-label="Text from papers" placeholder="Paste text. Put --- on its own line between papers." className="phase2-field w-full rounded-[var(--radius-md)] border bg-[var(--color-surface)] p-3 text-sm outline-none" />
              <Button size="md" variant="tinted" fullWidth disabled={!text.trim()} onClick={() => void addText()}>Add text</Button>
            </div>
          )}

          {pages.length > 0 && (
            <div className="space-y-1.5">
              <Button fullWidth size="lg" disabled={!canSave} onClick={() => void save()} icon={<Icon name="check" size={18} />}>
                {finishing ? 'Saving…' : result.people.length > 0 ? `Save ${plural(result.people.length, 'person', 'people')}` : 'Save'}
              </Button>
              {!busy && result.review.length + failed.length > 0 && canSave && (
                <p className="text-center text-sm text-[var(--color-ink-secondary)]">Unanswered pages stay with this family. You can finish them later.</p>
              )}
              {!busy && result.people.length > 1 && result.people.some(p => !p.member.isHead && !relationOf(p)) && (
                <p className="text-center text-sm text-[var(--color-ink-secondary)]">Some relations are not printed on the papers. You will be asked for them next.</p>
              )}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-center gap-x-5 gap-y-1 text-sm font-semibold text-[var(--color-ink-secondary)]">
            <label className="flex min-h-11 items-center gap-1.5">
              <span>Card language</span>
              <select value={language} onChange={e => changeLanguage(e.target.value)} disabled={busy} className="rounded-md border border-[var(--color-hairline)] bg-[var(--color-surface)] px-2 py-1.5 text-sm">
                {SCAN_LANGUAGES.map(l => <option key={l.code} value={l.code}>{l.label}</option>)}
              </select>
            </label>
            <button type="button" className="min-h-11" onClick={() => setTextOpen(o => !o)}>Paste text</button>
            {pages.length === 0
              ? <button type="button" className="min-h-11" onClick={() => void addSample()}>Try a sample</button>
              : !busy && <button type="button" className="min-h-11 text-[var(--color-danger)]" onClick={() => { if (window.confirm(`Delete ${plural(pages.length, 'page')} from this scan?`)) void session?.clear(); }}>Delete all</button>}
          </div>
        </div>
      </Sheet>

      <Sheet open={open && Boolean(zoomPage)} onClose={() => setZoom(null)} title={zoomDoc ? DOCUMENT_TYPE_LABELS[zoomDoc.type] : 'Photo'} maxWidth="lg" className="phase2-sheet" panelClassName="phase2-sheet-panel" closeIcon={<Icon name="close" size={18} />}>
        {zoomPage && session && (
          <div className="space-y-3">
            {zoomPage.hasPhoto && (
              <div className="max-h-[55vh] overflow-auto rounded-[var(--radius-md)] bg-[var(--color-surface-2)]">
                <PagePicture session={session} pageId={zoomPage.id} docId={zoom?.docId} turned={zoomDoc?.turned} className="min-h-40 w-full object-contain" />
              </div>
            )}
            {zoomDoc && !busy && (
              <div className="space-y-2">
                <p className="text-sm font-bold text-[var(--color-ink)]">Belongs to</p>
                <div className="flex flex-wrap gap-2">
                  {result.people.map(p => (
                    <Choice key={p.id} main={result.assigned[zoomDoc.id] === p.id} onClick={() => { if (result.assigned[zoomDoc.id] !== p.id) void session.decide(zoomDoc.id, { kind: 'person', ref: p.ref, move: true }); }}>{memberName(p.member)}</Choice>
                  ))}
                  <Choice main={result.householdDocIds.includes(zoomDoc.id)} onClick={() => void session.decide(zoomDoc.id, { kind: 'household' })}>Whole family</Choice>
                  <Choice onClick={() => void session.decide(zoomDoc.id, { kind: 'new', move: true })}>Someone new</Choice>
                </div>
              </div>
            )}
            <div className="flex flex-wrap gap-2 border-t border-[var(--color-hairline)] pt-3">
              {zoomPage.hasPhoto && realScansEnabled && <Choice onClick={() => openCamera(zoomPage.id)}>Take again</Choice>}
              <Choice danger onClick={() => { if (window.confirm('Delete this page from the phone?')) { setZoom(null); void session.removePage(zoomPage.id); } }}>Delete page</Choice>
            </div>
            {zoomDoc?.text && (
              <details className="text-sm">
                <summary className="min-h-11 cursor-pointer py-2 font-semibold text-[var(--color-ink-secondary)]">Text that was read</summary>
                <pre className="whitespace-pre-wrap break-words rounded-[var(--radius-md)] bg-[var(--color-surface-2)] p-3 text-xs text-[var(--color-ink)]">{zoomDoc.text}</pre>
              </details>
            )}
          </div>
        )}
      </Sheet>

      {open && cameraOpen && (
        <LiveCamera
          count={pages.length}
          onPhoto={onLivePhoto}
          onClose={() => { retakeRef.current = null; setCameraOpen(false); }}
          onUnavailable={reason => { setCameraOpen(false); setMessage(`${reason} Use "Upload photos" instead.`); }}
        />
      )}
    </>
  );
}

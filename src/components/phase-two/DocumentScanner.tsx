import { useEffect, useRef, useState } from 'react';
import { Button, Sheet } from '../ui';
import { Icon } from './Icons';
import {
  makeId,
  memberName,
  PHASE_TWO_PLAN,
  type FamilyMember,
} from '../../lib/phase-two';
import {
  DOCUMENT_TYPE_LABELS,
  parseDocumentTier1First,
  type ParsedDocumentResult,
} from '../../lib/phase-two-doc-parser';
import {
  DEFAULT_OCR_LANGUAGE,
  getOcrWorkerPool,
  runBatchDocumentScan,
  terminateOcrWorkerPool,
  type BatchScanStatus,
  type OcrProgress,
} from '../../lib/phase-two-ocr';
import {
  HouseholdScanAccumulator,
  sampleHouseholdDocuments,
  splitBulkDocumentText,
  type DocProcessOutcome,
  type DocProcessResult,
  type HouseholdSortResult,
} from '../../lib/phase-two-household-sorter';
import ExtractedDebugPanel from './ExtractedDebugPanel';

interface QueueEntry {
  id: string;
  fileName: string;
  file?: File;
  previewUrl?: string;
  status: BatchScanStatus;
  progress: OcrProgress | null;
  elapsedMs?: number;
  result?: ParsedDocumentResult;
  outcome?: DocProcessOutcome;
  reason?: string;
  personLabel?: string;
  uniqueFieldsAdded?: string[];
  error?: string;
}

interface DocumentScannerProps {
  open: boolean;
  hlb: string;
  existingMembers?: FamilyMember[];
  existingHeadId?: string;
  maxMembers?: number;
  realScansEnabled?: boolean;
  sensitiveIdRetentionAuthorized?: boolean;
  onClose: () => void;
  onUseHousehold: (result: HouseholdSortResult) => void;
}

/**
 * Minimal, clutter-free document scanner:
 *  - Tap Camera (one by one) or Upload (all photos together).
 *  - Automatically detects document script/language (QR first, then on-device OSD + OCR).
 *  - Groups docs per person, merges only unique details, stops automatically at 10 people.
 */
export default function DocumentScanner({
  open,
  hlb,
  existingMembers = [],
  existingHeadId,
  maxMembers = PHASE_TWO_PLAN.membersPerHousehold,
  realScansEnabled = false,
  sensitiveIdRetentionAuthorized = false,
  onClose,
  onUseHousehold,
}: DocumentScannerProps) {
  const [queue, setQueue] = useState<QueueEntry[]>([]);
  const [text, setText] = useState('');
  const [textOpen, setTextOpen] = useState(false);
  const [debugOpen, setDebugOpen] = useState(false);
  const [sortResult, setSortResult] = useState<HouseholdSortResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const fileInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const previewUrlsRef = useRef<Set<string>>(new Set());
  const accumulatorRef = useRef<HouseholdScanAccumulator | null>(null);
  const processedOutcomesRef = useRef<Set<string>>(new Set());
  const outcomesByIdRef = useRef<Map<string, DocProcessResult>>(new Map());
  const itemStartTimesRef = useRef<Map<string, number>>(new Map());
  const isScanningRef = useRef(false);
  const queueRef = useRef<QueueEntry[]>([]);

  const ensureAccumulator = () => {
    if (!accumulatorRef.current) {
      accumulatorRef.current = new HouseholdScanAccumulator({
        hlb,
        existingMembers,
        existingHeadId,
        maxMembers,
        allowSensitiveIdRetention: sensitiveIdRetentionAuthorized,
      });
    }
    return accumulatorRef.current;
  };

  const syncResult = () => {
    if (accumulatorRef.current) setSortResult(accumulatorRef.current.buildResult());
  };

  const revokeAllPreviews = () => {
    for (const url of previewUrlsRef.current) URL.revokeObjectURL(url);
    previewUrlsRef.current.clear();
  };

  const stopScan = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    isScanningRef.current = false;
    void terminateOcrWorkerPool();
  };

  useEffect(() => {
    queueRef.current = queue;
  }, [queue]);

  useEffect(() => {
    if (!open) {
      stopScan();
      revokeAllPreviews();
      accumulatorRef.current = null;
      processedOutcomesRef.current.clear();
      outcomesByIdRef.current.clear();
      itemStartTimesRef.current.clear();
      setQueue([]);
      setText('');
      setTextOpen(false);
      setDebugOpen(false);
      setSortResult(null);
      setBusy(false);
      setError('');
    } else if (realScansEnabled) {
      // Pre-warm the single on-device OCR worker while the user aims the camera.
      void getOcrWorkerPool().warmUp(DEFAULT_OCR_LANGUAGE);
    }
  }, [open, realScansEnabled]);

  useEffect(() => () => {
    stopScan();
    revokeAllPreviews();
  }, []);

  const runFiles = async (entries: QueueEntry[]) => {
    if (isScanningRef.current || entries.length === 0) return;
    const acc = ensureAccumulator();
    const controller = new AbortController();
    abortRef.current = controller;
    isScanningRef.current = true;
    setBusy(true);
    setError('');

    try {
      await runBatchDocumentScan(
        entries.map(item => ({ id: item.id, fileName: item.fileName, file: item.file })),
        {
          language: 'auto',
          keepWorkerAlive: true,
          allowSensitiveIdRetention: sensitiveIdRetentionAuthorized,
          signal: controller.signal,
          onItemUpdate: update => {
            if (update.status === 'scanning' && !itemStartTimesRef.current.has(update.id)) {
              itemStartTimesRef.current.set(update.id, performance.now());
            }
            if (update.status === 'done' && update.result) {
              const startedAt = itemStartTimesRef.current.get(update.id);
              const elapsedMs = typeof startedAt === 'number' ? Math.max(0, Math.round(performance.now() - startedAt)) : undefined;
              let proc = outcomesByIdRef.current.get(update.id);
              if (!processedOutcomesRef.current.has(update.id)) {
                processedOutcomesRef.current.add(update.id);
                proc = acc.processDocument({ id: update.id, fileName: update.fileName, parsed: update.result });
                outcomesByIdRef.current.set(update.id, proc);
              }
              setQueue(prev =>
                prev.map(e => (e.id === update.id ? {
                  ...e,
                  status: 'done',
                  progress: update.progress,
                  elapsedMs: e.elapsedMs ?? elapsedMs,
                  result: update.result,
                  outcome: proc?.outcome ?? e.outcome,
                  reason: proc?.reason ?? e.reason,
                  personLabel: proc?.personLabel ?? e.personLabel,
                  uniqueFieldsAdded: proc?.uniqueFieldsAdded ?? e.uniqueFieldsAdded,
                } : e)),
              );
              syncResult();
              return;
            }
            if (update.status === 'cancelled' && acc.hasReachedLimit) {
              const target = queueRef.current.find(e => e.id === update.id);
              if (target) {
                acc.recordOverflow({
                  id: target.id,
                  fileName: target.fileName,
                  parsed: target.result || {
                    documentType: 'other',
                    documentTypeConfidence: 'low',
                    tier: 'tier2_ocr',
                    fields: {},
                    suggestions: [],
                    documentNumber: '',
                    extractedText: '',
                    warnings: [],
                  },
                });
              }
              setQueue(prev => prev.map(e => (e.id === update.id ? {
                ...e,
                status: 'cancelled',
                progress: null,
                outcome: 'limit_reached',
                reason: update.error || 'Skipped — household limit reached',
              } : e)));
              syncResult();
              return;
            }
            const startedAt = itemStartTimesRef.current.get(update.id);
            const elapsedMs = update.status === 'error' && typeof startedAt === 'number'
              ? Math.max(0, Math.round(performance.now() - startedAt))
              : undefined;
            setQueue(prev =>
              prev.map(e => (e.id === update.id ? {
                ...e,
                status: update.status,
                progress: update.progress,
                elapsedMs: e.elapsedMs ?? elapsedMs,
                error: update.error,
              } : e)),
            );
          },
          shouldStop: () => acc.buildResult().limitReached,
        },
      );
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      isScanningRef.current = false;
      setBusy(false);
      syncResult();
    }
  };

  const onPickFiles = (fileList: FileList | null) => {
    setError('');
    if (!realScansEnabled) {
      setError('Camera is currently turned off in admin settings.');
      return;
    }
    if (!fileList || fileList.length === 0) return;

    const valid: QueueEntry[] = [];
    for (const file of Array.from(fileList)) {
      if (!file.type.startsWith('image/')) continue;
      const previewUrl = URL.createObjectURL(file);
      previewUrlsRef.current.add(previewUrl);
      valid.push({ id: makeId('scan'), fileName: file.name, file, previewUrl, status: 'queued', progress: null });
    }
    if (fileInputRef.current) fileInputRef.current.value = '';
    if (cameraInputRef.current) cameraInputRef.current.value = '';
    if (valid.length === 0) return;

    setQueue(prev => [...prev, ...valid]);
    void runFiles(valid);
  };

  const ingestParsed = (items: Array<{ id: string; fileName: string; parsed: ParsedDocumentResult }>) => {
    const acc = ensureAccumulator();
    let stopped = false;
    const nextQueue: QueueEntry[] = [];
    for (const item of items) {
      if (stopped) {
        acc.recordOverflow(item);
        nextQueue.push({
          id: item.id,
          fileName: item.fileName,
          status: 'cancelled',
          progress: null,
          result: item.parsed,
          outcome: 'limit_reached',
          reason: 'Skipped — household limit reached',
        });
        continue;
      }
      const res = acc.processDocument(item);
      if (res.outcome === 'limit_reached') stopped = true;
      nextQueue.push({
        id: item.id,
        fileName: item.fileName,
        status: 'done',
        progress: { status: 'Done', progress: 1 },
        result: item.parsed,
        outcome: res.outcome,
        reason: res.reason,
        personLabel: res.personLabel,
        uniqueFieldsAdded: res.uniqueFieldsAdded,
      });
    }
    setQueue(prev => [...prev, ...nextQueue]);
    syncResult();
  };

  const handleSortText = async () => {
    const chunks = splitBulkDocumentText(text);
    if (chunks.length === 0) return;
    setBusy(true);
    try {
      const parsed: Array<{ id: string; fileName: string; parsed: ParsedDocumentResult }> = [];
      for (let i = 0; i < chunks.length; i += 1) {
        const res = await parseDocumentTier1First(chunks[i], { allowSensitiveIdRetention: sensitiveIdRetentionAuthorized, sourceTier: 'manual' });
        parsed.push({ id: makeId('scan'), fileName: DOCUMENT_TYPE_LABELS[res.documentType], parsed: res });
      }
      ingestParsed(parsed);
      setText('');
      setTextOpen(false);
    } finally {
      setBusy(false);
    }
  };

  const handleSample = async () => {
    setError('');
    setBusy(true);
    try {
      const samples = sampleHouseholdDocuments();
      const parsed = [];
      for (const s of samples) {
        const res = await parseDocumentTier1First(s.payload, { allowSensitiveIdRetention: sensitiveIdRetentionAuthorized, sourceTier: 'manual' });
        parsed.push({ id: makeId('scan'), fileName: s.fileName, parsed: res });
      }
      ingestParsed(parsed);
    } finally {
      setBusy(false);
    }
  };

  const handleDone = () => {
    const result = sortResult || accumulatorRef.current?.buildResult();
    if (!result || result.touchedPeople.length === 0) return;
    stopScan();
    revokeAllPreviews();
    onUseHousehold(result);
  };

  const handleClose = () => {
    stopScan();
    revokeAllPreviews();
    onClose();
  };

  const totalPeople = sortResult?.totalPeople ?? existingMembers.length;
  const touchedCount = sortResult?.touchedPeople.length ?? 0;
  const limitReached = Boolean(sortResult?.limitReached);
  const doneCount = queue.filter(q => q.status === 'done').length;
  const people = sortResult?.buckets ?? [];

  return (
    <Sheet
      open={open}
      onClose={handleClose}
      title="Scan"
      maxWidth="md"
      className="phase2-sheet"
      panelClassName="phase2-sheet-panel"
      closeIcon={<Icon name="close" size={18} />}
    >
      <div className="phase2-sheet-content space-y-4">
        <input ref={fileInputRef} type="file" accept="image/*" multiple disabled={!realScansEnabled || limitReached} className="hidden" onChange={e => onPickFiles(e.target.files)} />
        <input ref={cameraInputRef} type="file" accept="image/*" capture="environment" disabled={!realScansEnabled || limitReached} className="hidden" onChange={e => onPickFiles(e.target.files)} />

        {/* Single counter row */}
        <div className="flex items-center justify-between">
          <span className="text-sm font-bold text-[var(--color-ink)]">HLB {hlb}</span>
          <span className={`rounded-full px-3 py-1 text-xs font-black ${totalPeople >= maxMembers ? 'bg-emerald-50 text-emerald-700' : 'bg-[var(--color-accent-tint)] text-[var(--color-accent)]'}`}>
            {totalPeople} / {maxMembers}
          </span>
        </div>

        {/* Two big buttons only */}
        <div className="grid grid-cols-2 gap-3">
          <Button
            size="lg"
            fullWidth
            disabled={!realScansEnabled || busy || limitReached}
            onClick={() => cameraInputRef.current?.click()}
            icon={<Icon name="camera" size={22} />}
            className="min-h-20 flex-col gap-1"
          >
            {queue.length > 0 ? 'Next' : 'Camera'}
          </Button>
          <Button
            size="lg"
            variant="tinted"
            fullWidth
            disabled={!realScansEnabled || busy || limitReached}
            onClick={() => fileInputRef.current?.click()}
            icon={<Icon name="upload" size={22} />}
            className="min-h-20 flex-col gap-1"
          >
            Upload
          </Button>
        </div>

        {limitReached && (
          <p role="status" className="rounded-[var(--radius-md)] bg-emerald-50 px-3 py-2 text-center text-xs font-bold text-emerald-800">
            {maxMembers} / {maxMembers} reached — stopped automatically
          </p>
        )}

        {busy && (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs font-bold text-[var(--color-ink-secondary)]">
              <span>Reading {Math.min(doneCount + 1, queue.length)} / {queue.length}…</span>
              <button type="button" onClick={stopScan} className="text-[var(--color-danger)]">Stop</button>
            </div>
            <div className="h-1.5 overflow-hidden rounded-full bg-[var(--color-surface-2)]">
              <div
                className="h-full rounded-full bg-[var(--color-accent)] transition-all"
                style={{ width: `${Math.max(10, (doneCount / Math.max(1, queue.length)) * 100)}%` }}
              />
            </div>
          </div>
        )}

        {people.length > 0 && (
          <div className="space-y-1.5">
            {people.map((bucket, idx) => (
              <div key={bucket.id} className="flex items-center justify-between rounded-[var(--radius-md)] bg-[var(--color-surface-2)] px-3 py-2">
                <span className="truncate text-sm font-bold text-[var(--color-ink)]">
                  {idx + 1}. {memberName(bucket.member)}
                </span>
                <span className="shrink-0 text-xs font-semibold text-[var(--color-ink-secondary)]">
                  {bucket.member.isHead ? 'Head · ' : ''}
                  {bucket.documents.some(d => d.extractionTier === 'tier1_qr' || d.extractionTier === 'tier1_structured') ? 'QR · ' : ''}
                  {bucket.documents.length > 0 ? `${bucket.documents.length} doc${bucket.documents.length === 1 ? '' : 's'}` : ''}
                </span>
              </div>
            ))}
          </div>
        )}

        {textOpen && (
          <div className="space-y-2">
            <textarea
              value={text}
              onChange={e => setText(e.target.value)}
              rows={3}
              placeholder="Paste text (separate docs with ---)"
              className="phase2-field w-full rounded-[var(--radius-md)] border bg-[var(--color-surface)] p-2.5 text-xs outline-none"
            />
            <Button size="sm" variant="tinted" fullWidth disabled={busy || !text.trim()} onClick={() => void handleSortText()}>
              Sort text
            </Button>
          </div>
        )}

        {error && <p role="alert" className="text-xs font-semibold text-[var(--color-danger)]">{error}</p>}

        {/* Collapsible debug inspector for all extracted info */}
        <ExtractedDebugPanel
          entries={queue}
          open={debugOpen}
          onToggle={() => setDebugOpen(v => !v)}
        />

        {/* Main CTA */}
        <Button
          fullWidth
          size="lg"
          disabled={busy || touchedCount === 0}
          onClick={handleDone}
          icon={<Icon name="check" size={18} />}
        >
          {touchedCount > 0 ? `Review (${touchedCount})` : 'Review'}
        </Button>

        {/* Quiet utility links */}
        <div className="flex items-center justify-center gap-5 text-xs font-semibold text-[var(--color-ink-tertiary)]">
          <button type="button" disabled={busy} onClick={() => void handleSample()} className="hover:text-[var(--color-accent)]">
            Sample
          </button>
          <button type="button" onClick={() => setTextOpen(v => !v)} className="hover:text-[var(--color-accent)]">
            Paste text
          </button>
          {queue.length > 0 && !busy && (
            <button
              type="button"
              onClick={() => {
                revokeAllPreviews();
                accumulatorRef.current = null;
                processedOutcomesRef.current.clear();
                outcomesByIdRef.current.clear();
                itemStartTimesRef.current.clear();
                setQueue([]);
                setDebugOpen(false);
                setSortResult(null);
                setError('');
              }}
              className="hover:text-[var(--color-danger)]"
            >
              Clear
            </button>
          )}
        </div>
      </div>
    </Sheet>
  );
}

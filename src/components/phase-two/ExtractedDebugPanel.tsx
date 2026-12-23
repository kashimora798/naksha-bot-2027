import { useState } from 'react';
import { ALL_MEMBER_FIELDS } from '../../lib/phase-two';
import {
  DOCUMENT_TYPE_LABELS,
  type ExtractionTier,
  type ParsedDocumentResult,
} from '../../lib/phase-two-doc-parser';
import type { BatchScanStatus } from '../../lib/phase-two-ocr';
import type { DocProcessOutcome } from '../../lib/phase-two-household-sorter';

export interface DebugQueueEntry {
  id: string;
  fileName: string;
  status: BatchScanStatus;
  elapsedMs?: number;
  result?: ParsedDocumentResult;
  outcome?: DocProcessOutcome;
  reason?: string;
  personLabel?: string;
  uniqueFieldsAdded?: string[];
  error?: string;
}

interface ExtractedDebugPanelProps {
  entries: DebugQueueEntry[];
  open: boolean;
  onToggle: () => void;
}

const FIELD_LABELS: Record<string, string> = Object.fromEntries(
  ALL_MEMBER_FIELDS.map(field => [field.key, field.english]),
);

const TIER_LABELS: Record<ExtractionTier, string> = {
  tier1_qr: 'Tier 1 · QR',
  tier1_structured: 'Tier 1 · Barcode / MRZ',
  tier2_ocr: 'Tier 2 · On-device OCR',
  manual: 'Manual / Pasted text',
};

const OUTCOME_LABELS: Record<DocProcessOutcome, string> = {
  created_person: 'New person',
  merged_person: 'Merged',
  unassigned: 'Unassigned',
  limit_reached: 'Stopped (limit)',
};

function formatDuration(ms?: number): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return '—';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

function formatFieldLabel(key: string): string {
  return FIELD_LABELS[key] || key;
}

export default function ExtractedDebugPanel({ entries, open, onToggle }: ExtractedDebugPanelProps) {
  const [copied, setCopied] = useState(false);

  if (entries.length === 0) return null;

  const doneEntries = entries.filter(e => e.status === 'done' && e.result);
  const qrCount = doneEntries.filter(
    e => e.result?.tier === 'tier1_qr' || e.result?.tier === 'tier1_structured',
  ).length;
  const ocrCount = doneEntries.filter(e => e.result?.tier === 'tier2_ocr').length;
  const errCount = entries.filter(e => e.status === 'error').length;
  const timed = entries.filter(e => typeof e.elapsedMs === 'number');
  const avgMs = timed.length > 0
    ? timed.reduce((sum, e) => sum + (e.elapsedMs || 0), 0) / timed.length
    : undefined;

  const handleCopyJson = async () => {
    const payload = entries.map((entry, idx) => ({
      index: idx + 1,
      fileName: entry.fileName,
      status: entry.status,
      elapsedMs: entry.elapsedMs ?? null,
      outcome: entry.outcome ?? null,
      personLabel: entry.personLabel ?? null,
      reason: entry.reason ?? null,
      uniqueFieldsAdded: entry.uniqueFieldsAdded ?? [],
      error: entry.error ?? null,
      documentType: entry.result?.documentType ?? null,
      documentTypeConfidence: entry.result?.documentTypeConfidence ?? null,
      tier: entry.result?.tier ?? null,
      documentNumber: entry.result?.documentNumber || null,
      detectedCodes: entry.result?.detectedCodes ?? [],
      fields: entry.result?.fields ?? {},
      warnings: entry.result?.warnings ?? [],
      extractedText: entry.result?.extractedText ?? '',
    }));
    try {
      await navigator.clipboard.writeText(JSON.stringify(payload, null, 2));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="rounded-[var(--radius-md)] border border-[var(--color-hairline)] bg-[var(--color-surface)]">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="flex w-full items-center justify-between px-3 py-2 text-left text-xs font-bold text-[var(--color-ink-secondary)] hover:text-[var(--color-ink)]"
      >
        <span>
          Debug: Extracted info ({entries.length})
          {typeof avgMs === 'number' ? ` · avg ${formatDuration(avgMs)}` : ''}
        </span>
        <span className="shrink-0 font-mono text-[11px]">{open ? 'Hide ▲' : 'Show ▼'}</span>
      </button>

      {open && (
        <div className="space-y-3 border-t border-[var(--color-hairline)] p-3">
          {/* Summary + copy */}
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--color-ink-secondary)]">
            <span>
              {doneEntries.length} read · {qrCount} QR/barcode · {ocrCount} OCR
              {errCount > 0 ? ` · ${errCount} error${errCount === 1 ? '' : 's'}` : ''}
              {' · IDs masked'}
            </span>
            <button
              type="button"
              onClick={() => void handleCopyJson()}
              className="rounded-full border border-[var(--color-hairline)] px-2.5 py-0.5 font-bold text-[var(--color-accent)] hover:bg-[var(--color-accent-tint)]"
            >
              {copied ? 'Copied JSON!' : 'Copy JSON'}
            </button>
          </div>

          <div className="max-h-96 space-y-3 overflow-y-auto pr-0.5">
            {entries.map((entry, idx) => {
              const result = entry.result;
              const fieldRows = result
                ? Object.entries(result.fields).filter(([, val]) => String(val || '').trim() !== '')
                : [];
              const docLabel = result ? DOCUMENT_TYPE_LABELS[result.documentType] : '—';
              const statusTone =
                entry.status === 'done'
                  ? 'bg-emerald-50 text-emerald-700'
                  : entry.status === 'error'
                    ? 'bg-rose-50 text-rose-700'
                    : entry.status === 'cancelled'
                      ? 'bg-amber-50 text-amber-800'
                      : 'bg-[var(--color-surface-2)] text-[var(--color-ink-secondary)]';

              return (
                <div
                  key={entry.id}
                  className="space-y-2.5 rounded-[var(--radius-md)] border border-[var(--color-hairline)] bg-[var(--color-surface-2)]/50 p-2.5 text-xs"
                >
                  {/* Card header */}
                  <div className="flex items-start justify-between gap-2">
                    <p className="min-w-0 truncate font-bold text-[var(--color-ink)]">
                      {idx + 1}. {entry.fileName}
                    </p>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {typeof entry.elapsedMs === 'number' && (
                        <span className="rounded-full bg-[var(--color-surface)] px-2 py-0.5 font-mono text-[10px] font-bold text-[var(--color-ink-secondary)]">
                          {formatDuration(entry.elapsedMs)}
                        </span>
                      )}
                      <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${statusTone}`}>
                        {entry.status}
                      </span>
                    </div>
                  </div>

                  {entry.error && (
                    <p className="rounded bg-rose-50 px-2 py-1 text-[11px] font-semibold text-rose-700">
                      {entry.error}
                    </p>
                  )}

                  {result && (
                    <>
                      {/* Metadata grid */}
                      <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 rounded bg-[var(--color-surface)] p-2 text-[11px]">
                        <div>
                          <dt className="text-[var(--color-ink-tertiary)]">Document</dt>
                          <dd className="font-semibold text-[var(--color-ink)]">
                            {docLabel} ({result.documentTypeConfidence})
                          </dd>
                        </div>
                        <div>
                          <dt className="text-[var(--color-ink-tertiary)]">Method</dt>
                          <dd className="font-semibold text-[var(--color-ink)]">{TIER_LABELS[result.tier]}</dd>
                        </div>
                        <div>
                          <dt className="text-[var(--color-ink-tertiary)]">Doc number</dt>
                          <dd className="font-mono text-[var(--color-ink)]">{result.documentNumber || '—'}</dd>
                        </div>
                        <div>
                          <dt className="text-[var(--color-ink-tertiary)]">Sorting</dt>
                          <dd className="font-semibold text-[var(--color-ink)]">
                            {entry.outcome ? OUTCOME_LABELS[entry.outcome] : '—'}
                            {entry.personLabel ? ` · ${entry.personLabel}` : ''}
                          </dd>
                        </div>
                        {(entry.reason || (entry.uniqueFieldsAdded && entry.uniqueFieldsAdded.length > 0)) && (
                          <div className="col-span-2 border-t border-[var(--color-hairline)] pt-1">
                            {entry.reason && (
                              <p className="text-[var(--color-ink-secondary)]">
                                <span className="text-[var(--color-ink-tertiary)]">Reason: </span>
                                {entry.reason}
                              </p>
                            )}
                            {entry.uniqueFieldsAdded && entry.uniqueFieldsAdded.length > 0 && (
                              <p className="text-[var(--color-ink-secondary)]">
                                <span className="text-[var(--color-ink-tertiary)]">Added fields: </span>
                                {entry.uniqueFieldsAdded.map(formatFieldLabel).join(', ')}
                              </p>
                            )}
                          </div>
                        )}
                      </dl>

                      {/* Decoded QR / barcodes */}
                      {result.detectedCodes && result.detectedCodes.length > 0 && (
                        <div className="space-y-1">
                          <p className="text-[10px] font-bold uppercase tracking-wide text-[var(--color-ink-tertiary)]">
                            QR / Barcodes ({result.detectedCodes.length})
                          </p>
                          <div className="space-y-1">
                            {result.detectedCodes.map((code, codeIdx) => (
                              <div
                                key={`${entry.id}-code-${codeIdx}`}
                                className="flex items-start gap-2 rounded bg-[var(--color-surface)] px-2 py-1 text-[11px]"
                              >
                                <span className="shrink-0 rounded bg-[var(--color-accent-tint)] px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase text-[var(--color-accent)]">
                                  {code.format}
                                </span>
                                <span className="min-w-0 break-all font-mono text-[var(--color-ink)]">
                                  {code.rawValue}
                                </span>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      {/* Extracted Q1-Q40 fields table */}
                      <div className="space-y-1">
                        <p className="text-[10px] font-bold uppercase tracking-wide text-[var(--color-ink-tertiary)]">
                          Extracted fields ({fieldRows.length})
                        </p>
                        {fieldRows.length > 0 ? (
                          <div className="overflow-hidden rounded border border-[var(--color-hairline)] bg-[var(--color-surface)]">
                            <table className="w-full table-fixed border-collapse text-[11px]">
                              <tbody>
                                {fieldRows.map(([key, value]) => (
                                  <tr key={key} className="border-t border-[var(--color-hairline)] first:border-t-0">
                                    <th className="w-2/5 px-2 py-1 text-left align-top font-semibold text-[var(--color-ink-secondary)]">
                                      <div>{formatFieldLabel(key)}</div>
                                      <div className="font-mono text-[9px] font-normal text-[var(--color-ink-tertiary)]">{key}</div>
                                    </th>
                                    <td className="break-words px-2 py-1 align-top text-[var(--color-ink)]">
                                      {value}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        ) : (
                          <p className="rounded bg-[var(--color-surface)] px-2 py-1.5 text-[11px] text-[var(--color-ink-tertiary)]">
                            No structured fields matched.
                          </p>
                        )}
                      </div>

                      {/* Warnings */}
                      {result.warnings.length > 0 && (
                        <ul className="space-y-0.5 rounded bg-amber-50 px-2 py-1.5 text-[11px] text-amber-900">
                          {result.warnings.map((w, wIdx) => (
                            <li key={wIdx}>• {w}</li>
                          ))}
                        </ul>
                      )}

                      {/* Raw extracted text */}
                      {result.extractedText && (
                        <div className="space-y-1">
                          <p className="text-[10px] font-bold uppercase tracking-wide text-[var(--color-ink-tertiary)]">
                            Raw extracted text
                          </p>
                          <pre className="max-h-36 overflow-auto whitespace-pre-wrap break-words rounded border border-[var(--color-hairline)] bg-[var(--color-surface)] p-2 font-mono text-[10px] leading-relaxed text-[var(--color-ink)]">
                            {result.extractedText}
                          </pre>
                        </div>
                      )}
                    </>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

import { useEffect, useState } from 'react';
import { Badge, Button, Sheet } from '../ui';
import {
  formatModeLabel,
  type HlbCandidate,
  type HlbGroup,
  type HlbRegistryResult,
  type HlbSelectionStatus,
} from '../../lib/hlb-registry';

type CleanupTab = 'review' | 'ready' | 'hidden';

interface HlbCleanupSheetProps {
  open: boolean;
  registry: HlbRegistryResult;
  onClose: () => void;
  onKeepGroup: (group: HlbGroup, candidate?: HlbCandidate) => Promise<void> | void;
  onSetGroupStatus: (group: HlbGroup, status: HlbSelectionStatus) => Promise<void> | void;
  onOpenInPhaseTwo?: (hlbKey: string) => void;
}

export default function HlbCleanupSheet({
  open,
  registry,
  onClose,
  onKeepGroup,
  onSetGroupStatus,
  onOpenInPhaseTwo,
}: HlbCleanupSheetProps) {
  const [tab, setTab] = useState<CleanupTab>('review');
  const [busyKey, setBusyKey] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      if (registry.reviewQueue.length > 0) setTab('review');
      else if (registry.activeReady.length > 0) setTab('ready');
      else setTab('hidden');
    }
  }, [open, registry.reviewQueue.length, registry.activeReady.length]);

  const runAction = async (key: string, fn: () => Promise<void> | void) => {
    setBusyKey(key);
    try {
      await fn();
    } finally {
      setBusyKey(null);
    }
  };

  const groups =
    tab === 'review'
      ? registry.reviewQueue
      : tab === 'ready'
        ? registry.activeReady
        : registry.hiddenGroups;

  return (
    <Sheet open={open} onClose={onClose} title="Review & Clean Up HLBs" maxWidth="lg">
      <div className="space-y-4">
        <p className="text-xs leading-relaxed text-[var(--color-ink-secondary)]">
          Keep only clean, verified HLB maps on your Main Dashboard and Phase 2 selector. Pick one canonical copy for duplicate HLBs, or hide incomplete and failed drafts anytime (you can restore them here later).
        </p>

        {/* Filter Tabs */}
        <div className="flex flex-wrap gap-2 border-b border-[var(--color-hairline)] pb-3">
          <button
            type="button"
            onClick={() => setTab('review')}
            className={`rounded-full border px-3 py-1.5 text-xs font-bold transition-colors ${
              tab === 'review'
                ? 'border-[var(--color-accent)] bg-[var(--color-accent-tint)] text-[var(--color-accent)]'
                : 'border-[var(--color-hairline)] text-[var(--color-ink-secondary)]'
            }`}
          >
            Needs review ({registry.reviewQueue.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('ready')}
            className={`rounded-full border px-3 py-1.5 text-xs font-bold transition-colors ${
              tab === 'ready'
                ? 'border-emerald-600 bg-emerald-50 text-emerald-800'
                : 'border-[var(--color-hairline)] text-[var(--color-ink-secondary)]'
            }`}
          >
            Ready HLBs ({registry.activeReady.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('hidden')}
            className={`rounded-full border px-3 py-1.5 text-xs font-bold transition-colors ${
              tab === 'hidden'
                ? 'border-slate-500 bg-slate-100 text-slate-800'
                : 'border-[var(--color-hairline)] text-[var(--color-ink-secondary)]'
            }`}
          >
            Rejected / Archived ({registry.hiddenGroups.length})
          </button>
        </div>

        {/* Group Cards */}
        {groups.length === 0 ? (
          <div className="rounded-[var(--radius-lg)] border border-[var(--color-hairline)] bg-[var(--color-surface-2)] p-6 text-center">
            <p className="text-sm font-bold text-[var(--color-ink)]">
              {tab === 'review'
                ? 'All HLBs look clean!'
                : tab === 'ready'
                  ? 'No ready HLBs selected yet.'
                  : 'No rejected or archived HLBs.'}
            </p>
            <p className="mt-1 text-xs text-[var(--color-ink-secondary)]">
              {tab === 'review'
                ? 'Every active HLB is deduplicated and ready for your dashboard and Phase 2 workspace.'
                : tab === 'ready'
                  ? 'Review incomplete items or complete a Phase 1 map to add an HLB here.'
                  : 'Any incomplete, failed, or duplicate HLB you reject will appear here so you can restore it anytime.'}
            </p>
          </div>
        ) : (
          <div className="max-h-[60vh] space-y-3 overflow-y-auto pr-1">
            {groups.map(group => {
              const isBusy = busyKey === group.groupKey;
              return (
                <div
                  key={group.groupKey}
                  className="rounded-[var(--radius-lg)] border border-[var(--color-hairline)] bg-[var(--color-surface)] p-4 space-y-3"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-bold text-[var(--color-ink)]">
                          {group.isValidHlb ? `HLB ${group.hlbKey}` : group.canonical.name}
                        </span>
                        {group.hasDuplicates && (
                          <Badge variant="warning" size="sm">
                            {group.candidates.length} duplicates
                          </Badge>
                        )}
                        <Badge
                          variant={
                            group.canonical.quality === 'complete'
                              ? 'success'
                              : group.canonical.quality === 'incomplete'
                                ? 'warning'
                                : 'danger'
                          }
                          size="sm"
                        >
                          {group.canonical.quality === 'complete'
                            ? 'Complete'
                            : group.canonical.quality === 'incomplete'
                              ? 'Incomplete'
                              : 'Invalid / Failed'}
                        </Badge>
                      </div>
                      {group.reviewReasons.length > 0 && (
                        <p className="mt-1 text-xs text-[var(--color-ink-secondary)]">
                          {group.reviewReasons.join(' · ')}
                        </p>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {tab === 'hidden' ? (
                        <Button
                          size="sm"
                          variant="tinted"
                          disabled={isBusy}
                          onClick={() => void runAction(group.groupKey, () => onSetGroupStatus(group, 'active'))}
                        >
                          Restore
                        </Button>
                      ) : (
                        <>
                          {group.isValidHlb && tab === 'ready' && onOpenInPhaseTwo && (
                            <Button
                              size="sm"
                              onClick={() => {
                                onClose();
                                onOpenInPhaseTwo(group.hlbKey);
                              }}
                            >
                              Open Phase 2
                            </Button>
                          )}
                          {group.isValidHlb && tab === 'review' && !group.hasDuplicates && (
                            <Button
                              size="sm"
                              variant="tinted"
                              disabled={isBusy}
                              onClick={() => void runAction(group.groupKey, () => onKeepGroup(group, group.canonical))}
                            >
                              Keep on dashboard
                            </Button>
                          )}
                          <Button
                            size="sm"
                            variant="plain"
                            disabled={isBusy}
                            onClick={() => void runAction(group.groupKey, () => onSetGroupStatus(group, 'rejected'))}
                          >
                            Reject / Hide
                          </Button>
                        </>
                      )}
                    </div>
                  </div>

                  {/* Candidate rows (always show all copies for duplicates, or single summary row) */}
                  <div className="space-y-1.5">
                    {group.candidates.map((candidate, idx) => {
                      const isCanonical = candidate.sourceId === group.canonical.sourceId;
                      return (
                        <div
                          key={candidate.sourceId}
                          className={`flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-md)] border px-3 py-2 text-xs ${
                            isCanonical
                              ? 'border-[var(--color-accent)]/40 bg-[var(--color-accent-tint)]/50'
                              : 'border-[var(--color-hairline)] bg-[var(--color-surface-2)]'
                          }`}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-bold text-[var(--color-ink)] truncate">
                                {candidate.name}
                              </span>
                              <span className="rounded bg-white px-1.5 py-0.5 text-[10px] font-bold text-[var(--color-ink-secondary)]">
                                {formatModeLabel(candidate.mode)}
                              </span>
                              {idx === 0 && group.hasDuplicates && (
                                <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-bold text-emerald-700">
                                  Recommended
                                </span>
                              )}
                              {isCanonical && !group.needsReview && group.hasDuplicates && (
                                <span className="rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-bold text-indigo-700">
                                  Selected
                                </span>
                              )}
                            </div>
                            <p className="mt-0.5 text-[11px] text-[var(--color-ink-secondary)]">
                              {candidate.housesTotal > 0
                                ? `${candidate.housesNumbered}/${candidate.housesTotal} houses`
                                : '0 houses'}
                              {candidate.exportCount > 0 ? ` · ${candidate.exportCount} export${candidate.exportCount === 1 ? '' : 's'}` : ''}
                              {candidate.location ? ` · ${candidate.location}` : ''}
                              {candidate.updatedAtMs > 0 ? ` · ${new Date(candidate.updatedAtMs).toLocaleDateString()}` : ''}
                            </p>
                          </div>

                          {group.hasDuplicates && tab !== 'hidden' && (
                            <Button
                              size="sm"
                              variant={isCanonical ? 'tinted' : 'plain'}
                              disabled={isBusy}
                              onClick={() => void runAction(group.groupKey, () => onKeepGroup(group, candidate))}
                            >
                              {isCanonical ? 'Keep this copy' : 'Use instead'}
                            </Button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        <div className="flex justify-end pt-2">
          <Button variant="plain" onClick={onClose}>Done</Button>
        </div>
      </div>
    </Sheet>
  );
}

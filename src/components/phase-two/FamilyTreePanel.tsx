import { useMemo, useState } from 'react';
import { Button } from '../ui';
import { Icon } from './Icons';
import {
  buildAgeWiseFamilyTree,
  previewHeadSwap,
  type FamilyTreeNode,
  type FamilyTreeTier,
} from '../../lib/family-tree';
import { memberName, type FamilyMember, type FamilyRecord } from '../../lib/phase-two';

interface FamilyTreePanelProps {
  family: FamilyRecord;
  onEditMember: (member: FamilyMember) => void;
  onSwapHead: (newHeadId: string) => void;
}

export default function FamilyTreePanel({ family, onEditMember, onSwapHead }: FamilyTreePanelProps) {
  const [treeView, setTreeView] = useState<'generations' | 'age-wise'>('generations');
  const [pendingHeadId, setPendingHeadId] = useState<string | null>(null);

  const tree = useMemo(
    () => buildAgeWiseFamilyTree(family.members, family.headMemberId),
    [family.members, family.headMemberId],
  );

  const pendingCandidate = useMemo(
    () => (pendingHeadId ? family.members.find(m => m.id === pendingHeadId) || null : null),
    [family.members, pendingHeadId],
  );

  const swapPreview = useMemo(() => {
    if (!pendingCandidate) return [];
    return previewHeadSwap(family, pendingCandidate.id).filter(item => item.changed);
  }, [family, pendingCandidate]);

  const confirmHeadSwap = () => {
    if (!pendingCandidate) return;
    onSwapHead(pendingCandidate.id);
    setPendingHeadId(null);
  };

  if (family.members.length === 0) {
    return (
      <div className="phase2-panel p-5 text-center">
        <p className="text-xs text-[var(--color-ink-secondary)]">
          Add or scan the first member to build the age-wise family tree.
        </p>
      </div>
    );
  }

  return (
    <div className="phase2-panel p-4 sm:p-6">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2 text-[11px] text-[var(--color-ink-secondary)]">
          <span className="inline-flex items-center gap-1 rounded-full bg-[var(--color-surface-2)] px-2.5 py-1 font-bold text-[var(--color-ink)]">
            <Icon name="tree" size={13} className="text-[var(--color-accent)]" />
            {tree.tiers.length} {tree.tiers.length === 1 ? 'level' : 'levels'}
          </span>
          <span className="rounded-full bg-[var(--color-surface-2)] px-2.5 py-1 font-semibold">
            {tree.totalMembers} {tree.totalMembers === 1 ? 'member' : 'members'}
          </span>
          {tree.infantCount > 0 && (
            <span className="rounded-full bg-sky-50 px-2.5 py-1 font-bold text-sky-700">
              {tree.infantCount} {tree.infantCount === 1 ? 'infant (0 yr)' : 'infants (0 yr)'}
            </span>
          )}
        </div>

        <div className="phase2-view-toggle flex" role="tablist" aria-label="Family tree layout">
          <button
            type="button"
            role="tab"
            aria-selected={treeView === 'generations'}
            onClick={() => setTreeView('generations')}
            className={`phase2-view-button px-3 py-1.5 text-[11px] font-bold ${treeView === 'generations' ? 'phase2-view-button-active' : ''}`}
          >
            Generations
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={treeView === 'age-wise'}
            onClick={() => setTreeView('age-wise')}
            className={`phase2-view-button px-3 py-1.5 text-[11px] font-bold ${treeView === 'age-wise' ? 'phase2-view-button-active' : ''}`}
          >
            Age-wise
          </button>
        </div>
      </div>

      {pendingCandidate && (
        <div
          role="region"
          aria-label="Confirm head of family change"
          className="mb-5 rounded-[var(--radius-lg)] border border-[var(--color-accent)]/30 bg-[var(--color-accent-tint)]/60 p-4"
        >
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div className="min-w-0 flex-1">
              <p className="text-xs font-black text-[var(--color-ink)]">
                Make {memberName(pendingCandidate)} the head of the family?
              </p>
              <p className="mt-1 text-[11px] leading-relaxed text-[var(--color-ink-secondary)]">
                Relationships for {swapPreview.length} {swapPreview.length === 1 ? 'member' : 'members'} will recalculate locally on this device:
              </p>
              {swapPreview.length > 0 && (
                <ul className="mt-2.5 grid gap-1.5 sm:grid-cols-2">
                  {swapPreview.map(change => (
                    <li
                      key={change.memberId}
                      className="flex items-center justify-between gap-2 rounded-[var(--radius-md)] bg-white/90 px-2.5 py-1.5 text-[11px]"
                    >
                      <span className="truncate font-bold text-[var(--color-ink)]">{change.memberName}</span>
                      <span className="shrink-0 font-semibold text-[var(--color-accent)]">
                        {shortRelation(change.nextRelation)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div className="flex shrink-0 gap-2">
              <Button size="sm" variant="plain" onClick={() => setPendingHeadId(null)}>
                Cancel
              </Button>
              <Button size="sm" onClick={confirmHeadSwap} icon={<Icon name="check" size={14} />}>
                Confirm head
              </Button>
            </div>
          </div>
        </div>
      )}

      {treeView === 'generations' ? (
        <div className="space-y-0">
          {tree.tiers.map((tier, tierIndex) => (
            <div key={tier.id}>
              {tierIndex > 0 && (
                <div className="flex flex-col items-center py-1" aria-hidden="true">
                  <div className="h-4 w-px bg-[var(--color-hairline)]" />
                  <div className="h-1.5 w-1.5 rounded-full bg-[var(--color-hairline)]" />
                  <div className="h-4 w-px bg-[var(--color-hairline)]" />
                </div>
              )}
              <GenerationTierSection
                tier={tier}
                pendingHeadId={pendingHeadId}
                onEditMember={onEditMember}
                onRequestSwapHead={id => setPendingHeadId(id)}
              />
            </div>
          ))}
        </div>
      ) : (
        <div className="space-y-2">
          <p className="mb-2 text-[11px] text-[var(--color-ink-secondary)]">
            Ordered eldest to youngest (completed years; infants aged 0 appear above unrecorded ages).
          </p>
          <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
            {tree.ageWiseNodes.map(node => (
              <TreeMemberCard
                key={node.member.id}
                node={node}
                showRank
                isPendingHead={pendingHeadId === node.member.id}
                onEdit={() => onEditMember(node.member)}
                onRequestSwapHead={() => setPendingHeadId(node.member.id)}
              />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function GenerationTierSection({
  tier,
  pendingHeadId,
  onEditMember,
  onRequestSwapHead,
}: {
  tier: FamilyTreeTier;
  pendingHeadId: string | null;
  onEditMember: (member: FamilyMember) => void;
  onRequestSwapHead: (memberId: string) => void;
}) {
  const isHeadTier = tier.id === 'head-gen';
  return (
    <div
      className={`rounded-[var(--radius-lg)] border p-3.5 sm:p-4 ${
        isHeadTier
          ? 'border-[var(--color-accent)]/25 bg-[var(--color-accent-tint)]/25'
          : 'border-[var(--color-hairline)] bg-[var(--color-surface-2)]/40'
      }`}
    >
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <div className="flex flex-wrap items-baseline gap-2">
          <h3 className="text-xs font-black uppercase tracking-wider text-[var(--color-ink)]">
            {tier.label}
          </h3>
          <span className="text-[11px] text-[var(--color-ink-tertiary)]">{tier.hindiLabel}</span>
        </div>
        <span className="text-[10px] font-bold text-[var(--color-ink-tertiary)]">
          {tier.nodes.length} {tier.nodes.length === 1 ? 'person' : 'people'}
        </span>
      </div>

      <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
        {tier.nodes.map(node => (
          <TreeMemberCard
            key={node.member.id}
            node={node}
            showRank={false}
            isPendingHead={pendingHeadId === node.member.id}
            onEdit={() => onEditMember(node.member)}
            onRequestSwapHead={() => onRequestSwapHead(node.member.id)}
          />
        ))}
      </div>
    </div>
  );
}

function TreeMemberCard({
  node,
  showRank,
  isPendingHead,
  onEdit,
  onRequestSwapHead,
}: {
  node: FamilyTreeNode;
  showRank: boolean;
  isPendingHead: boolean;
  onEdit: () => void;
  onRequestSwapHead: () => void;
}) {
  const { member, ageLabel, isInfant, ageRank } = node;
  const isHead = member.isHead;

  return (
    <div
      className={`group flex flex-col justify-between rounded-[var(--radius-md)] border p-3 transition-colors ${
        isHead
          ? 'phase2-tree-head border-[var(--color-accent)]/40 bg-white'
          : isPendingHead
            ? 'border-[var(--color-accent)] bg-white ring-2 ring-[var(--color-accent)]/20'
            : 'phase2-tree-member border-[var(--color-hairline)] bg-[var(--color-surface)]'
      }`}
    >
      <button type="button" onClick={onEdit} className="w-full text-left">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              {showRank && (
                <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-[var(--color-surface-2)] px-1.5 text-[10px] font-black text-[var(--color-ink-secondary)]">
                  #{ageRank}
                </span>
              )}
              <span className="truncate text-xs font-black text-[var(--color-ink)] group-hover:text-[var(--color-accent)]">
                {memberName(member)}
              </span>
            </div>
            <span className="mt-1 block truncate text-[11px] font-medium text-[var(--color-ink-secondary)]">
              {member.fields.relationToHead || 'Relationship not recorded'}
            </span>
          </div>
          {isHead && (
            <span className="shrink-0 rounded-full bg-[var(--color-accent-tint)] px-2 py-0.5 text-[9px] font-black uppercase tracking-wide text-[var(--color-accent)]">
              Head
            </span>
          )}
        </div>

        <div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-[10px]">
          <span
            className={`rounded-full px-2 py-0.5 font-bold ${
              isInfant
                ? 'bg-sky-50 text-sky-700'
                : 'bg-[var(--color-surface-2)] text-[var(--color-ink-secondary)]'
            }`}
          >
            {ageLabel}
          </span>
          {member.fields.gender && (
            <span className="rounded-full bg-[var(--color-surface-2)] px-2 py-0.5 font-medium text-[var(--color-ink-secondary)]">
              {member.fields.gender}
            </span>
          )}
          {!showRank && (
            <span className="ml-auto text-[10px] font-semibold text-[var(--color-ink-tertiary)]">
              Age #{ageRank}
            </span>
          )}
        </div>
      </button>

      {!isHead && (
        <div className="mt-2.5 flex items-center justify-between border-t border-[var(--color-hairline)] pt-2">
          <button
            type="button"
            onClick={onEdit}
            className="text-[10px] font-semibold text-[var(--color-ink-tertiary)] hover:text-[var(--color-ink)]"
          >
            Edit details
          </button>
          <button
            type="button"
            onClick={onRequestSwapHead}
            className="inline-flex items-center gap-1 rounded-full bg-[var(--color-surface-2)] px-2.5 py-1 text-[10px] font-bold text-[var(--color-accent)] transition-colors hover:bg-[var(--color-accent-tint)]"
          >
            Make head
          </button>
        </div>
      )}
    </div>
  );
}

function shortRelation(label: string): string {
  return label.split('/')[0]?.trim() || label;
}

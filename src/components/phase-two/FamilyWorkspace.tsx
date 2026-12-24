import { useEffect, useMemo, useState } from 'react';
import { Button, Sheet } from '../ui';
import { Icon, type IconName } from './Icons';
import DocumentScanner from './DocumentScanner';
import { DOCUMENT_TYPE_LABELS, type DocumentType } from '../../lib/phase-two-doc-parser';
import type { LinkResult } from '../../lib/scan/link';
import type { PageKey } from '../../lib/scan/page-store';
import { shortName } from '../../lib/scan/names';
import { translateMemberFields, TRANSLATION_LANGUAGES } from '../../lib/phase-two-translate';
import MemberEditor from './MemberEditor';
import MemberFlashcard from './MemberFlashcard';
import FieldQuickEdit from './FieldQuickEdit';
import FamilyTreePanel from './FamilyTreePanel';
import QuickAddPerson from './QuickAddPerson';
import WorkDictation from './WorkDictation';
import { parseKinshipRole, KINSHIP_LABELS, swapHouseholdHead } from '../../lib/family-tree';
import {
  buildPiiFreeDeleteSummary,
  removeMemberSafely,
  type PiiFreeDeleteSummary,
} from '../../lib/phase-two-export';
import { isSensitiveIdField } from '../../lib/phase-two-privacy';
import { searchHouseholds } from '../../lib/family-search';
import { clearSkippedDependentFields } from '../../lib/questions-schema';
import { memberSubtitle } from '../../lib/member-labels';
import {
  canAddMember,
  createFamily,
  familyHead,
  makeId,
  memberAge,
  memberName,
  normalizeHlb,
  nowIso,
  PHASE_TWO_PLAN,
  sortMembers,
  type FamilyMember,
  type FamilyRecord,
  type HlbEntitlement,
} from '../../lib/phase-two';

/** "words" prints Son / Male / Hindu; "codes" prints the census code numbers. */
export type RegisterPdfFormat = 'words' | 'codes';

interface SaveResult {
  ok: boolean;
  error?: string;
  method?: 'trial' | 'paid';
  family?: FamilyRecord;
}

interface FamilyWorkspaceProps {
  hlb: string;
  families: FamilyRecord[];
  entitlement: HlbEntitlement;
  /** Shared free-household pool remaining across all 3 HLBs on this account. */
  accountTrialRemaining?: number;
  maxMembersPerHousehold?: number;
  realScansEnabled?: boolean;
  sensitiveIdRetentionAuthorized?: boolean;
  /** Key of the unlocked vault, used to seal scanned photos. */
  vaultKey?: PageKey | null;
  onBack: () => void;
  onSaveFamily: (family: FamilyRecord, isNew: boolean) => SaveResult;
  onDeleteFamily?: (familyId: string) => void;
  onRequestPayment: () => void;
  /** Encrypted backup file (.zip) for this HLB. */
  onExport: () => void;
  onExportFamilyPdf?: (family: FamilyRecord, format: RegisterPdfFormat) => void;
  onExportHlbPdf?: (format: RegisterPdfFormat) => void;
  onOpenVault?: () => void;
  onOpenHlbWipe?: () => void;
}

function isChecked(member: FamilyMember): boolean {
  return Boolean(member.reviewedAt);
}

export default function FamilyWorkspace({
  hlb,
  families,
  entitlement,
  accountTrialRemaining,
  maxMembersPerHousehold = PHASE_TWO_PLAN.membersPerHousehold,
  realScansEnabled = false,
  sensitiveIdRetentionAuthorized = false,
  vaultKey = null,
  onBack,
  onSaveFamily,
  onDeleteFamily,
  onRequestPayment,
  onExport,
  onExportFamilyPdf,
  onExportHlbPdf,
  onOpenVault,
  onOpenHlbWipe,
}: FamilyWorkspaceProps) {
  const limitMessage = `A family can have up to ${maxMembersPerHousehold} people.`;
  const effectiveFreeLeft = entitlement.trialLimit <= 0
    ? 0
    : (accountTrialRemaining ?? Math.max(0, entitlement.trialLimit - entitlement.trialUsed));
  const canStartNewHousehold = entitlement.paidCredits > 0 || effectiveFreeLeft > 0;
  const householdFamilies = useMemo(
    () => families.filter(family => normalizeHlb(family.hlb) === normalizeHlb(hlb)),
    [families, hlb],
  );
  const [query, setQuery] = useState('');
  const [activeFamily, setActiveFamily] = useState<FamilyRecord | null>(null);
  const [isNewFamily, setIsNewFamily] = useState(false);
  const [cardIndex, setCardIndex] = useState(0);

  const [scannerOpen, setScannerOpen] = useState(false);
  const [quickAdd, setQuickAdd] = useState<{ asHead: boolean } | null>(null);
  const [fieldKey, setFieldKey] = useState<string | null>(null);
  const [workOpen, setWorkOpen] = useState(false);
  const [personMenuOpen, setPersonMenuOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [treeOpen, setTreeOpen] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingMember, setEditingMember] = useState<FamilyMember | null>(null);
  const [pendingDeleteSummary, setPendingDeleteSummary] = useState<PiiFreeDeleteSummary | null>(null);
  const [confirmDeleteFamily, setConfirmDeleteFamily] = useState(false);
  const [translateOpen, setTranslateOpen] = useState(false);
  const [targetLang, setTargetLang] = useState<string>('English');
  const [customLang, setCustomLang] = useState('');
  const [translating, setTranslating] = useState(false);
  const [toast, setToast] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(''), 3000);
    return () => window.clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    setError('');
    setActiveFamily(null);
    setIsNewFamily(false);
    setQuery('');
  }, [hlb]);

  const orderedMembers = useMemo(() => (activeFamily ? sortMembers(activeFamily.members) : []), [activeFamily]);
  const checkedCount = orderedMembers.filter(isChecked).length;
  const showingDone = activeFamily !== null && cardIndex >= orderedMembers.length;
  const currentMember: FamilyMember | null = activeFamily && !showingDone ? orderedMembers[cardIndex] || null : null;

  const visibleFamilies = useMemo(
    () => (query.trim() ? searchHouseholds(householdFamilies, query) : householdFamilies),
    [householdFamilies, query],
  );

  const closeFamily = () => {
    setActiveFamily(null);
    setIsNewFamily(false);
    setError('');
  };

  const openFamily = (family: FamilyRecord) => {
    const ordered = sortMembers(family.members);
    const firstUnchecked = ordered.findIndex(member => !isChecked(member));
    setActiveFamily(family);
    setIsNewFamily(false);
    setCardIndex(firstUnchecked >= 0 ? firstUnchecked : ordered.length);
    setError('');
  };

  const saveFamily = (family: FamilyRecord, isNew = isNewFamily, message?: string): FamilyRecord | null => {
    const result = onSaveFamily(family, isNew);
    if (!result.ok) {
      setError(result.error || 'Could not save. Please try again.');
      return null;
    }
    const saved = result.family || family;
    setActiveFamily(saved);
    setIsNewFamily(false);
    setError('');
    if (result.method === 'trial') setToast('Family saved · 1 free household used');
    else if (result.method === 'paid') setToast('Family saved · 1 paid household used');
    else if (message) setToast(message);
    return saved;
  };

  /**
   * Put one person into the family and save it. Handles a new head
   * (relationships are re-worked) and attaches scanned documents.
   */
  const commitMember = (member: FamilyMember, options: { note?: string; message?: string } = {}): FamilyRecord | null => {
    const family = activeFamily || createFamily(hlb);
    const existingIndex = family.members.findIndex(item => item.id === member.id);
    if (existingIndex < 0 && !canAddMember(family, maxMembersPerHousehold)) {
      setError(limitMessage);
      return null;
    }
    const previousHead = familyHead(family);
    const chosenAsHead = parseKinshipRole(member.fields.relationToHead, false) === 'head';
    const isPromotingNewHead =
      family.members.length > 0 &&
      previousHead !== undefined &&
      previousHead.id !== member.id &&
      (member.isHead || chosenAsHead);
    const isHead = member.isHead || family.members.length === 0 || (existingIndex === 0 && !previousHead);
    const nextMember: FamilyMember = {
      ...member,
      isHead: isPromotingNewHead ? false : isHead,
      fields: {
        ...member.fields,
        relationToHead: isHead && !isPromotingNewHead && !member.fields.relationToHead ? KINSHIP_LABELS.head : member.fields.relationToHead,
      },
    };
    const members = existingIndex >= 0
      ? family.members.map(item => (item.id === member.id ? nextMember : item))
      : [...family.members, nextMember];

    const timestamp = nowIso();
    const audit = [...family.audit];
    if (options.note) audit.push({ id: makeId('audit'), action: existingIndex >= 0 ? 'updated' : 'created', at: timestamp, note: options.note });

    const head = members.find(item => item.isHead) || members[0];
    let nextFamily: FamilyRecord = {
      ...family,
      name: head && memberName(head) !== 'Unnamed member'
        ? (family.isSample ? `${memberName(head)} family · sample` : `${memberName(head)} family`)
        : family.name,
      headMemberId: head?.id || '',
      members,
      status: members.length > 0 && members.every(isChecked) ? 'reviewed' : 'draft',
      updatedAt: timestamp,
      audit,
    };
    if (isPromotingNewHead) nextFamily = swapHouseholdHead(nextFamily, nextMember.id);

    return saveFamily(nextFamily, activeFamily ? isNewFamily : true, options.message);
  };

  const goToMember = (family: FamilyRecord, memberId: string) => {
    const index = sortMembers(family.members).findIndex(member => member.id === memberId);
    setCardIndex(index >= 0 ? index : 0);
  };

  /** Next person still to check after the one just checked; the summary when all are done. */
  const goToNextUnchecked = (family: FamilyRecord, afterMemberId: string) => {
    const ordered = sortMembers(family.members);
    const from = ordered.findIndex(member => member.id === afterMemberId);
    const later = ordered.findIndex((member, index) => index > from && !isChecked(member));
    const any = ordered.findIndex(member => !isChecked(member));
    setCardIndex(later >= 0 ? later : any >= 0 ? any : ordered.length);
  };

  // ---------- Card actions ----------

  const markCorrect = () => {
    if (!currentMember) return;
    const reviewed: FamilyMember = { ...currentMember, reviewedAt: nowIso(), updatedAt: nowIso() };
    const saved = commitMember(reviewed, {
      note: `${memberName(reviewed)} checked`,
      message: `${memberName(reviewed)} ✓`,
    });
    if (!saved) return;
    goToNextUnchecked(saved, reviewed.id);
  };

  const skipCard = () => {
    setCardIndex(index => Math.min(index + 1, orderedMembers.length));
  };

  const updateCurrentMember = (patch: Record<string, string>) => {
    if (!currentMember) return;
    let fields = { ...currentMember.fields, ...patch };
    let next: FamilyMember = { ...currentMember, fields, updatedAt: nowIso() };
    if ('dateOfBirth' in patch) {
      const computed = memberAge(next);
      fields = { ...fields, age: !patch.dateOfBirth?.trim() || computed === '—' ? fields.age || '' : computed };
      next = { ...next, fields };
    }
    for (const key of Object.keys(patch)) {
      next = { ...next, fields: clearSkippedDependentFields(next, key) };
    }
    const saved = commitMember(next);
    if (saved) goToMember(saved, next.id);
  };

  const openField = (key: string) => {
    if (!currentMember) return;
    if (isSensitiveIdField(key)) {
      openFullEditor(currentMember);
      return;
    }
    setFieldKey(key);
  };

  const openFullEditor = (member: FamilyMember) => {
    setEditingMember(member);
    setEditorOpen(true);
  };

  const saveFromEditor = (member: FamilyMember) => {
    const saved = commitMember(member, { note: `${memberName(member)} edited` });
    if (!saved) return;
    setEditorOpen(false);
    setEditingMember(null);
    goToMember(saved, member.id);
  };

  const makeHead = (memberId = currentMember?.id) => {
    setPersonMenuOpen(false);
    const next = activeFamily?.members.find(member => member.id === memberId);
    if (!activeFamily || !next || next.isHead) return;
    const saved = saveFamily(swapHouseholdHead(activeFamily, next.id), false, `${memberName(next)} is now head · relations updated`);
    if (saved) goToMember(saved, next.id);
  };

  const requestDeleteMember = (member: FamilyMember) => {
    setPersonMenuOpen(false);
    if (!activeFamily) return;
    const summary = buildPiiFreeDeleteSummary(activeFamily, member.id);
    if (summary) setPendingDeleteSummary(summary);
  };

  const confirmDeleteMember = () => {
    if (!activeFamily || !pendingDeleteSummary) return;
    const result = removeMemberSafely(activeFamily, pendingDeleteSummary.memberId);
    setPendingDeleteSummary(null);
    setEditorOpen(false);
    setEditingMember(null);
    if (result.deletedHousehold) {
      onDeleteFamily?.(activeFamily.id);
      closeFamily();
      setToast('Family removed');
      return;
    }
    if (result.family) {
      const saved = saveFamily(result.family, false, result.promotedHeadName ? `Removed · ${result.promotedHeadName} is now head` : 'Person removed');
      if (saved) setCardIndex(index => Math.min(index, Math.max(0, saved.members.length - 1)));
    }
  };

  const deleteFamily = () => {
    setConfirmDeleteFamily(false);
    if (!activeFamily) return;
    if (!isNewFamily) onDeleteFamily?.(activeFamily.id);
    closeFamily();
    setToast('Family removed');
  };

  // ---------- Adding people ----------

  const startNewFamily = () => {
    if (!canStartNewHousehold) {
      onRequestPayment();
      return;
    }
    closeFamily();
    setQuickAdd({ asHead: true });
  };

  const startAddPerson = () => {
    if (!activeFamily) return startNewFamily();
    if (!canAddMember(activeFamily, maxMembersPerHousehold)) {
      setError(limitMessage);
      return;
    }
    setQuickAdd({ asHead: false });
  };

  const saveQuickPerson = (member: FamilyMember) => {
    const asHead = quickAdd?.asHead ?? false;
    setQuickAdd(null);
    if (asHead) {
      const family = createFamily(hlb, member);
      const saved = saveFamily(family, true);
      if (saved) {
        setCardIndex(0);
      }
      return;
    }
    const saved = commitMember(member, { note: `${memberName(member)} added` });
    if (saved) goToMember(saved, member.id);
  };

  const openScanner = () => {
    if (!activeFamily && !canStartNewHousehold) {
      onRequestPayment();
      return;
    }
    // A full family can still scan: more papers of the same people add their missing details.
    setScannerOpen(true);
  };

  /**
   * Saves the entire auto-sorted household (up to 10 distinct people, unique fields merged,
   * family tree inferred) as ONE household record consuming at most ONE household credit,
   * then opens the clean card-by-card review flow.
   */
  const useSortedHousehold = (result: LinkResult): FamilyRecord | null => {
    if (!activeFamily && !canStartNewHousehold) {
      onRequestPayment();
      return null;
    }
    const base = activeFamily || createFamily(hlb);
    const isCreating = !activeFamily || isNewFamily;
    if (result.members.length > maxMembersPerHousehold) {
      setError(limitMessage);
      return null;
    }
    const timestamp = nowIso();
    const attachedDocs = result.documents.map(doc => ({ ...doc, familyId: base.id }));
    const existingDocIds = new Set(base.documents.map(d => d.id));
    const mergedDocs = [
      ...base.documents,
      ...attachedDocs.filter(d => !existingDocIds.has(d.id)),
    ];
    const head = result.members.find(m => m.id === result.headMemberId)
      || result.members.find(m => m.isHead)
      || result.members[0];
    const nextFamily: FamilyRecord = {
      ...base,
      name: head && memberName(head) !== 'Unnamed member'
        ? (base.isSample ? `${memberName(head)} family · sample` : `${memberName(head)} family`)
        : base.name,
      headMemberId: head?.id || '',
      members: result.members,
      documents: mergedDocs,
      status: result.members.length > 0 && result.members.every(isChecked) ? 'reviewed' : 'draft',
      updatedAt: timestamp,
      audit: [
        ...base.audit,
        {
          id: makeId('audit'),
          action: 'scanned',
          at: timestamp,
          note: `Sorted ${attachedDocs.length} doc${attachedDocs.length === 1 ? '' : 's'} into ${result.members.length} person card${result.members.length === 1 ? '' : 's'}`,
        },
      ],
    };

    const saved = saveFamily(
      nextFamily,
      isCreating,
      `${result.members.length} ${result.members.length === 1 ? 'person' : 'people'} ready to check`,
    );
    if (!saved) {
      setScannerOpen(false);
      return null;
    }
    const ordered = sortMembers(saved.members);
    const firstUnchecked = ordered.findIndex(member => !isChecked(member));
    setCardIndex(firstUnchecked >= 0 ? firstUnchecked : 0);
    return saved;
  };

  // ---------- Render ----------

  const menuItems: { icon: IconName; label: string; hint?: string; onClick: () => void; danger?: boolean }[] = activeFamily
    ? [
        { icon: 'camera' as const, label: 'Scan papers', hint: 'Add papers or finish pages left open', onClick: openScanner },
        { icon: 'sparkles' as const, label: 'Translate card', hint: 'Convert details to any language', onClick: () => setTranslateOpen(true) },
        ...(onExportFamilyPdf && !isNewFamily ? [
          { icon: 'file' as const, label: 'Family PDF · words', hint: 'Son, Male, Hindu…', onClick: () => onExportFamilyPdf(activeFamily, 'words') },
          { icon: 'file' as const, label: 'Family PDF · code numbers', hint: 'Census codes 1, 2, 3…', onClick: () => onExportFamilyPdf(activeFamily, 'codes') },
        ] : []),
        ...(activeFamily.isSample ? [{
          icon: 'check' as const,
          label: 'Use as a real family',
          onClick: () => saveFamily({ ...activeFamily, isSample: false, name: activeFamily.name.replace(' · sample', '') }, true),
        }] : []),
        { icon: 'trash' as const, label: 'Delete this family', onClick: () => setConfirmDeleteFamily(true), danger: true },
      ]
    : [
        ...(onExportHlbPdf ? [
          { icon: 'file' as const, label: 'All families PDF · words', hint: 'Son, Male, Hindu…', onClick: () => onExportHlbPdf('words') },
          { icon: 'file' as const, label: 'All families PDF · code numbers', hint: 'Census codes 1, 2, 3…', onClick: () => onExportHlbPdf('codes') },
        ] : []),
        { icon: 'download' as const, label: 'Backup file (.zip)', onClick: onExport },
        ...(onOpenVault ? [{ icon: 'lock' as const, label: 'Backup & privacy', onClick: onOpenVault }] : []),
        ...(onOpenHlbWipe ? [{ icon: 'trash' as const, label: `Delete family records in folder ${hlb}`, onClick: onOpenHlbWipe, danger: true }] : []),
      ];

  const freeLabel = entitlement.paidCredits > 0
    ? `${entitlement.paidCredits} paid households left`
    : `${effectiveFreeLeft} free households left (all folders)`;

  return (
    <div className="phase2-workspace min-h-screen bg-[var(--color-canvas)]">
      <header className="phase2-workspace-header sticky top-0 z-30 border-b border-[var(--color-hairline)] backdrop-blur-xl">
        <div className="mx-auto flex max-w-2xl items-center gap-2 px-3 py-2.5">
          <button
            type="button"
            onClick={activeFamily ? closeFamily : onBack}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[var(--color-ink)] hover:bg-[var(--color-surface-2)]"
            aria-label={activeFamily ? 'Back to families' : 'Back to home'}
          >
            <Icon name="arrow-left" size={22} />
          </button>
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-lg font-black tracking-tight text-[var(--color-ink)]">
              {activeFamily ? (activeFamily.members.length ? activeFamily.name : 'New family') : `Folder ${hlb}`}
            </h1>
            <p className="truncate text-xs font-semibold text-[var(--color-ink-secondary)]">
              {activeFamily
                ? `${checkedCount} of ${orderedMembers.length} checked`
                : `${householdFamilies.length} ${householdFamilies.length === 1 ? 'family' : 'families'} · परिवार`}
            </p>
          </div>
          {activeFamily && activeFamily.members.length > 0 && (
            <button
              type="button"
              onClick={() => setTreeOpen(true)}
              className="flex h-11 shrink-0 items-center gap-1.5 rounded-full bg-[var(--color-accent-tint)] px-3.5 text-sm font-bold text-[var(--color-accent)]"
              aria-label="Family tree"
            >
              <Icon name="tree" size={18} /> Tree
            </button>
          )}
          {menuItems.length > 0 && (
            <button type="button" onClick={() => setMenuOpen(true)} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[var(--color-ink-secondary)] hover:bg-[var(--color-surface-2)]" aria-label="More options">
              <Icon name="more" size={22} />
            </button>
          )}
        </div>
      </header>

      <main className="mx-auto max-w-2xl px-3 pb-32 pt-4 sm:px-4">
        {error && <div role="alert" className="mb-3 rounded-[var(--radius-lg)] border border-rose-200 bg-rose-50 p-3 text-sm font-semibold text-[var(--color-danger)]">{error}</div>}

        {!activeFamily ? (
          <FamilyList
            families={visibleFamilies}
            totalFamilies={householdFamilies.length}
            query={query}
            onQuery={setQuery}
            freeLabel={freeLabel}
            onFreeLabel={onRequestPayment}
            onOpen={openFamily}
            onNew={startNewFamily}
            onScan={openScanner}
          />
        ) : (
          <>
            {orderedMembers.length > 0 && (
              <PeopleStrip
                members={orderedMembers}
                activeIndex={cardIndex}
                onSelect={setCardIndex}
                onAdd={startAddPerson}
                canAdd={canAddMember(activeFamily, maxMembersPerHousehold)}
              />
            )}

            {currentMember ? (
              <MemberFlashcard
                key={currentMember.id}
                member={currentMember}
                sourceDocLabels={
                  activeFamily
                    ? activeFamily.documents
                        .filter(doc => doc.memberId === currentMember.id)
                        .map(doc => DOCUMENT_TYPE_LABELS[(doc.documentType as DocumentType) || 'other'] || 'Document')
                    : []
                }
                onCorrect={markCorrect}
                onSkip={skipCard}
                onEditField={openField}
                onDescribeWork={() => setWorkOpen(true)}
                onMore={() => setPersonMenuOpen(true)}
              />
            ) : (
              <DoneCard
                total={orderedMembers.length}
                checked={checkedCount}
                canAdd={canAddMember(activeFamily, maxMembersPerHousehold)}
                onCheckNext={() => setCardIndex(Math.max(0, orderedMembers.findIndex(member => !isChecked(member))))}
                onAdd={startAddPerson}
                onScan={openScanner}
                onBack={closeFamily}
              />
            )}
          </>
        )}
      </main>

      {/* The one big action: tick when the card is correct. */}
      {activeFamily && currentMember && (
        <div className="fixed inset-x-0 bottom-0 z-30 border-t border-[var(--color-hairline)] bg-[var(--color-surface)]/95 backdrop-blur-xl">
          <div className="mx-auto flex max-w-2xl items-center gap-2 px-3 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
            <button
              type="button"
              onClick={() => setCardIndex(index => Math.max(0, index - 1))}
              disabled={cardIndex === 0}
              className="flex h-14 min-w-14 items-center justify-center rounded-full border border-[var(--color-hairline)] px-4 text-sm font-bold text-[var(--color-ink-secondary)] disabled:opacity-35"
              aria-label="Previous person"
            >
              <Icon name="arrow-left" size={20} />
            </button>
            <button
              type="button"
              onClick={markCorrect}
              className="flex h-14 flex-1 items-center justify-center gap-2 rounded-full bg-[var(--color-success)] text-lg font-black text-white shadow-[0_6px_18px_rgba(29,138,78,0.35)] active:scale-[0.98]"
            >
              <Icon name="check" size={24} strokeWidth={3} /> Correct
            </button>
            <button
              type="button"
              onClick={skipCard}
              className="flex h-14 min-w-14 items-center justify-center rounded-full border border-[var(--color-hairline)] px-4 text-[var(--color-ink-secondary)]"
              aria-label="Next person"
            >
              <Icon name="arrow-right" size={20} />
            </button>
          </div>
          <p className="pb-2 text-center text-[11px] text-[var(--color-ink-tertiary)]">Tip: swipe the card right when it is correct</p>
        </div>
      )}

      <QuickAddPerson open={Boolean(quickAdd)} asHead={quickAdd?.asHead ?? true} onClose={() => setQuickAdd(null)} onSave={saveQuickPerson} />

      <FieldQuickEdit
        member={currentMember}
        fieldKey={fieldKey}
        onClose={() => setFieldKey(null)}
        onSave={(key, value) => updateCurrentMember({ [key]: value })}
      />

      <Sheet open={workOpen} onClose={() => setWorkOpen(false)} title="Describe work · काम बताएं" maxWidth="md" className="phase2-sheet" panelClassName="phase2-sheet-panel" closeIcon={<Icon name="close" size={18} />}>
        {workOpen && currentMember && (
          <WorkDictation
            initialText={currentMember.fields.occupation || ''}
            onCancel={() => setWorkOpen(false)}
            onApply={fields => {
              setWorkOpen(false);
              updateCurrentMember(fields);
            }}
          />
        )}
      </Sheet>

      <Sheet open={personMenuOpen && Boolean(currentMember)} onClose={() => setPersonMenuOpen(false)} title={currentMember ? memberName(currentMember) : ''} maxWidth="sm" className="phase2-sheet" panelClassName="phase2-sheet-panel" closeIcon={<Icon name="close" size={18} />}>
        {currentMember && (
          <div className="space-y-2">
            <p className="text-sm text-[var(--color-ink-secondary)]">{memberSubtitle(currentMember)}</p>
            <MenuButton icon="edit" label="Edit all questions" onClick={() => { setPersonMenuOpen(false); openFullEditor(currentMember); }} />
            {!currentMember.isHead && <MenuButton icon="users" label="Make head of family" hint="Relations are changed automatically" onClick={() => makeHead()} />}
            <MenuButton icon="trash" label="Remove this person" danger onClick={() => requestDeleteMember(currentMember)} />
          </div>
        )}
      </Sheet>

      <Sheet open={menuOpen} onClose={() => setMenuOpen(false)} title={activeFamily ? 'Family options' : `Folder ${hlb}`} maxWidth="sm" className="phase2-sheet" panelClassName="phase2-sheet-panel" closeIcon={<Icon name="close" size={18} />}>
        <div className="space-y-2">
          {menuItems.map(item => (
            <MenuButton key={item.label} icon={item.icon} label={item.label} hint={item.hint} danger={item.danger} onClick={() => { setMenuOpen(false); item.onClick(); }} />
          ))}
        </div>
      </Sheet>

      <Sheet open={treeOpen && Boolean(activeFamily)} onClose={() => setTreeOpen(false)} title="Family tree · परिवार वृक्ष" maxWidth="3xl" className="phase2-sheet" panelClassName="phase2-sheet-panel" closeIcon={<Icon name="close" size={18} />}>
        {activeFamily && (
          <FamilyTreePanel
            family={activeFamily}
            onEditMember={member => { setTreeOpen(false); openFullEditor(member); }}
            onSwapHead={makeHead}
          />
        )}
      </Sheet>

      <DocumentScanner
        open={scannerOpen}
        hlb={hlb}
        vaultKey={vaultKey}
        familyId={activeFamily && !isNewFamily ? activeFamily.id : ''}
        savedFamilyIds={families.map(f => f.id)}
        existingMembers={activeFamily?.members || []}
        existingHeadId={activeFamily?.headMemberId}
        maxMembers={maxMembersPerHousehold}
        realScansEnabled={realScansEnabled}
        sensitiveIdRetentionAuthorized={sensitiveIdRetentionAuthorized}
        onClose={() => setScannerOpen(false)}
        onUseHousehold={useSortedHousehold}
      />

      <MemberEditor
        member={editingMember}
        open={editorOpen}
        sensitiveIdRetentionAuthorized={sensitiveIdRetentionAuthorized}
        canDelete={Boolean(activeFamily && editingMember && activeFamily.members.some(item => item.id === editingMember.id))}
        onClose={() => { setEditorOpen(false); setEditingMember(null); }}
        onSave={saveFromEditor}
        onDelete={requestDeleteMember}
      />

      <Sheet open={Boolean(pendingDeleteSummary)} onClose={() => setPendingDeleteSummary(null)} title="Remove this person?" maxWidth="sm" className="phase2-sheet" panelClassName="phase2-sheet-panel" closeIcon={<Icon name="close" size={18} />}>
        {pendingDeleteSummary && (
          <div className="space-y-4">
            <div className="rounded-[var(--radius-md)] bg-[var(--color-surface-2)] p-3.5">
              <p className="text-base font-bold text-[var(--color-ink)]">{pendingDeleteSummary.displayName}</p>
              <p className="mt-0.5 text-sm text-[var(--color-ink-secondary)]">{pendingDeleteSummary.roleLabel}</p>
            </div>
            {pendingDeleteSummary.willRemoveHousehold ? (
              <p className="text-sm text-amber-900">This is the last person, so the family will be removed too.</p>
            ) : pendingDeleteSummary.isHead && pendingDeleteSummary.fallbackHeadName ? (
              <p className="text-sm text-[var(--color-ink-secondary)]"><strong>{pendingDeleteSummary.fallbackHeadName}</strong> will become the head. Relations are changed automatically.</p>
            ) : null}
            {pendingDeleteSummary.attachedDocumentCount > 0 && (
              <p className="text-sm text-[var(--color-ink-secondary)]">{pendingDeleteSummary.attachedDocumentCount} scanned document{pendingDeleteSummary.attachedDocumentCount === 1 ? '' : 's'} will be removed too.</p>
            )}
            <div className="grid grid-cols-2 gap-2">
              <Button variant="plain" size="lg" onClick={() => setPendingDeleteSummary(null)}>Cancel</Button>
              <Button size="lg" onClick={confirmDeleteMember} className="!bg-rose-600 hover:!bg-rose-700">Remove</Button>
            </div>
          </div>
        )}
      </Sheet>

      <Sheet open={confirmDeleteFamily} onClose={() => setConfirmDeleteFamily(false)} title="Delete this family?" maxWidth="sm" className="phase2-sheet" panelClassName="phase2-sheet-panel" closeIcon={<Icon name="close" size={18} />}>
        <div className="space-y-4">
          <p className="text-sm text-[var(--color-ink-secondary)]">All people in <strong>{activeFamily?.name}</strong> will be removed from this phone. A used free household is not given back.</p>
          <div className="grid grid-cols-2 gap-2">
            <Button variant="plain" size="lg" onClick={() => setConfirmDeleteFamily(false)}>Cancel</Button>
            <Button size="lg" onClick={deleteFamily} className="!bg-rose-600 hover:!bg-rose-700">Delete</Button>
          </div>
        </div>
      </Sheet>

      <Sheet open={translateOpen && Boolean(currentMember)} onClose={() => setTranslateOpen(false)} title="Translate to any language" maxWidth="sm" className="phase2-sheet" panelClassName="phase2-sheet-panel" closeIcon={<Icon name="close" size={18} />}>
        <div className="space-y-3">
          <select
            value={targetLang}
            onChange={e => setTargetLang(e.target.value)}
            className="phase2-field min-h-12 w-full rounded-[var(--radius-md)] border bg-[var(--color-surface)] px-3 text-sm font-semibold outline-none"
          >
            {TRANSLATION_LANGUAGES.map(lang => (
              <option key={lang} value={lang}>{lang}</option>
            ))}
            <option value="__custom">Other language…</option>
          </select>
          {targetLang === '__custom' && (
            <input
              value={customLang}
              onChange={e => setCustomLang(e.target.value)}
              placeholder="Type any language (e.g. Swahili, Korean)"
              className="phase2-field min-h-11 w-full rounded-[var(--radius-md)] border bg-[var(--color-surface)] px-3 text-sm outline-none"
            />
          )}
          <Button
            fullWidth
            size="lg"
            disabled={translating || !currentMember || (targetLang === '__custom' && !customLang.trim())}
            onClick={async () => {
              if (!currentMember) return;
              const lang = targetLang === '__custom' ? customLang.trim() : targetLang;
              setTranslating(true);
              const res = await translateMemberFields(currentMember.fields, lang);
              setTranslating(false);
              if (!res.ok) {
                setError(res.error || 'Could not translate right now.');
                setTranslateOpen(false);
                return;
              }
              updateCurrentMember(res.fields);
              setTranslateOpen(false);
              setToast(`Translated to ${lang}`);
            }}
          >
            {translating ? 'Translating…' : 'Translate'}
          </Button>
        </div>
      </Sheet>

      {toast && (
        <div className={`fixed left-1/2 z-[6000] flex w-[calc(100%-2rem)] max-w-sm -translate-x-1/2 items-center justify-center gap-2 rounded-full bg-[var(--color-ink)] px-4 py-3 text-sm font-semibold text-white shadow-[var(--shadow-lg)] animate-fade-in ${currentMember ? 'bottom-32' : 'bottom-6'}`} role="status">
          <Icon name="check" size={16} className="shrink-0 text-emerald-300" /> {toast}
        </div>
      )}
    </div>
  );
}

function FamilyList({ families, totalFamilies, query, onQuery, freeLabel, onFreeLabel, onOpen, onNew, onScan }: {
  families: FamilyRecord[];
  totalFamilies: number;
  query: string;
  onQuery: (value: string) => void;
  freeLabel: string;
  onFreeLabel: () => void;
  onOpen: (family: FamilyRecord) => void;
  onNew: () => void;
  onScan: () => void;
}) {
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-[1fr_auto] gap-2">
        <Button size="lg" onClick={onNew} icon={<Icon name="plus" size={20} />}>New family</Button>
        <Button size="lg" variant="tinted" onClick={onScan} icon={<Icon name="camera" size={20} />}>Scan</Button>
      </div>
      <div className="flex justify-end">
        <button type="button" onClick={onFreeLabel} className="text-xs font-bold text-[var(--color-accent)]">{freeLabel}</button>
      </div>

      {totalFamilies > 3 && (
        <label className="flex min-h-12 items-center gap-2 rounded-[var(--radius-lg)] border border-[var(--color-hairline)] bg-[var(--color-surface)] px-3 focus-within:ring-2 focus-within:ring-[var(--color-accent)]">
          <Icon name="search" size={18} className="text-[var(--color-ink-tertiary)]" />
          <input
            value={query}
            onChange={event => onQuery(event.target.value)}
            placeholder="Find a family or person"
            className="min-w-0 flex-1 bg-transparent text-base outline-none"
            aria-label="Find a family or person"
          />
          {query && (
            <button type="button" onClick={() => onQuery('')} className="flex h-8 w-8 items-center justify-center rounded-full text-[var(--color-ink-tertiary)]" aria-label="Clear search">
              <Icon name="close" size={16} />
            </button>
          )}
        </label>
      )}

      {totalFamilies === 0 ? (
        <div className="rounded-[var(--radius-xl)] border border-dashed border-[var(--color-hairline)] px-5 py-12 text-center">
          <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-[var(--color-accent-tint)] text-[var(--color-accent)]"><Icon name="users" size={26} /></span>
          <p className="mt-3 text-base font-bold text-[var(--color-ink)]">No families yet</p>
          <p className="mt-1 text-sm text-[var(--color-ink-secondary)]">Tap <strong>New family</strong> or <strong>Scan</strong> to start.</p>
        </div>
      ) : families.length === 0 ? (
        <p className="py-8 text-center text-sm text-[var(--color-ink-secondary)]">No family or person matches “{query}”.</p>
      ) : (
        <ul className="overflow-hidden rounded-[var(--radius-xl)] border border-[var(--color-hairline)] bg-[var(--color-surface)]">
          {families.map((family, index) => {
            const head = familyHead(family);
            const toCheck = family.members.filter(member => !isChecked(member)).length;
            return (
              <li key={family.id} className={index > 0 ? 'border-t border-[var(--color-hairline)]' : ''}>
                <button type="button" onClick={() => onOpen(family)} className="flex min-h-16 w-full items-center gap-3 px-4 py-3 text-left hover:bg-[var(--color-surface-2)]">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-base font-bold text-[var(--color-ink)]">
                      {head ? memberName(head) : family.name}
                      {family.isSample && <span className="ml-2 rounded-full bg-amber-50 px-2 py-0.5 align-middle text-[10px] font-bold text-amber-700">SAMPLE</span>}
                    </p>
                    <p className="mt-0.5 text-sm text-[var(--color-ink-secondary)]">{family.members.length} {family.members.length === 1 ? 'person' : 'people'}</p>
                  </div>
                  {toCheck === 0 && family.members.length > 0 ? (
                    <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-bold text-emerald-700"><Icon name="check" size={13} /> Checked</span>
                  ) : (
                    <span className="shrink-0 rounded-full bg-amber-50 px-2.5 py-1 text-xs font-bold text-amber-800">{toCheck} to check</span>
                  )}
                  <Icon name="chevron" size={18} className="shrink-0 text-[var(--color-ink-tertiary)]" />
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function PeopleStrip({ members, activeIndex, onSelect, onAdd, canAdd }: {
  members: FamilyMember[];
  activeIndex: number;
  onSelect: (index: number) => void;
  onAdd: () => void;
  canAdd: boolean;
}) {
  return (
    <div className="-mx-3 mb-3 flex gap-2 overflow-x-auto px-3 pb-1 sm:mx-0 sm:px-0" role="tablist" aria-label="People in this family">
      {members.map((member, index) => {
        const active = index === activeIndex;
        const firstName = shortName(memberName(member), members.map(memberName)) || 'Person';
        return (
          <button
            key={member.id}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onSelect(index)}
            className={`flex h-10 shrink-0 items-center gap-1.5 rounded-full border px-3.5 text-sm font-bold ${active ? 'border-[var(--color-ink)] bg-[var(--color-ink)] text-white' : 'border-[var(--color-hairline)] bg-[var(--color-surface)] text-[var(--color-ink)]'}`}
          >
            {isChecked(member) && <Icon name="check" size={14} className={active ? 'text-emerald-300' : 'text-[var(--color-success)]'} />}
            {firstName}
          </button>
        );
      })}
      {canAdd && (
        <button type="button" onClick={onAdd} className="flex h-10 shrink-0 items-center gap-1 rounded-full border border-dashed border-[var(--color-accent)] px-3.5 text-sm font-bold text-[var(--color-accent)]">
          <Icon name="plus" size={15} /> Add person
        </button>
      )}
    </div>
  );
}

function DoneCard({ total, checked, canAdd, onCheckNext, onAdd, onScan, onBack }: {
  total: number;
  checked: number;
  canAdd: boolean;
  onCheckNext: () => void;
  onAdd: () => void;
  onScan: () => void;
  onBack: () => void;
}) {
  const allDone = total > 0 && checked === total;
  return (
    <div className="rounded-[var(--radius-xl)] border border-[var(--color-hairline)] bg-[var(--color-surface)] px-5 py-8 text-center">
      <span className={`mx-auto flex h-16 w-16 items-center justify-center rounded-full ${allDone ? 'bg-emerald-50 text-[var(--color-success)]' : 'bg-amber-50 text-amber-700'}`}>
        <Icon name={allDone ? 'check' : 'info'} size={32} strokeWidth={allDone ? 3 : 2} />
      </span>
      <p className="mt-3 text-xl font-black text-[var(--color-ink)]">
        {total === 0 ? 'No one in this family yet' : allDone ? `All ${total} checked` : `${total - checked} still to check`}
      </p>
      <div className="mx-auto mt-5 grid max-w-xs gap-2">
        {!allDone && total > 0 && <Button size="lg" onClick={onCheckNext}>Check next person</Button>}
        {canAdd && (
          <div className="grid grid-cols-2 gap-2">
            <Button size="lg" variant={allDone || total === 0 ? 'filled' : 'tinted'} onClick={onAdd} icon={<Icon name="plus" size={18} />}>Add person</Button>
            <Button size="lg" variant="tinted" onClick={onScan} icon={<Icon name="camera" size={18} />}>Scan</Button>
          </div>
        )}
        <Button size="lg" variant="plain" onClick={onBack}>Back to families</Button>
      </div>
    </div>
  );
}

function MenuButton({ icon, label, hint, danger, onClick }: { icon: IconName; label: string; hint?: string; danger?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex min-h-14 w-full items-center gap-3 rounded-[var(--radius-lg)] px-3 text-left hover:bg-[var(--color-surface-2)] ${danger ? 'text-[var(--color-danger)]' : 'text-[var(--color-ink)]'}`}
    >
      <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full ${danger ? 'bg-rose-50' : 'bg-[var(--color-surface-2)]'}`}><Icon name={icon} size={18} /></span>
      <span className="min-w-0 flex-1">
        <span className="block text-[15px] font-bold">{label}</span>
        {hint && <span className="block text-xs text-[var(--color-ink-secondary)]">{hint}</span>}
      </span>
    </button>
  );
}

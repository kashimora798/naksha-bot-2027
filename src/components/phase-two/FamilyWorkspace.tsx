import { useEffect, useMemo, useState } from 'react';
import { Button } from '../ui';
import { Icon } from './Icons';
import DocumentScanner, { type ExtractedDraft } from './DocumentScanner';
import SmartFillSheet from './SmartFillSheet';
import MemberEditor from './MemberEditor';
import {
  canAddMember,
  canStartHousehold,
  createFamily,
  createMember,
  emptyMemberFields,
  familyHead,
  makeId,
  memberAge,
  memberName,
  nowIso,
  PHASE_TWO_PLAN,
  sortMembers,
  trialRemaining,
  type FamilyMember,
  type FamilyRecord,
  type HlbEntitlement,
} from '../../lib/phase-two';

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
  onBack: () => void;
  onSaveFamily: (family: FamilyRecord, isNew: boolean) => SaveResult;
  onRequestPayment: () => void;
  onExport: () => void;
}

export default function FamilyWorkspace({
  hlb,
  families,
  entitlement,
  onBack,
  onSaveFamily,
  onRequestPayment,
  onExport,
}: FamilyWorkspaceProps) {
  const householdFamilies = useMemo(() => families.filter(family => family.hlb === hlb), [families, hlb]);
  const [activeFamily, setActiveFamily] = useState<FamilyRecord | null>(null);
  const [isNewFamily, setIsNewFamily] = useState(false);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [smartFillOpen, setSmartFillOpen] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingMember, setEditingMember] = useState<FamilyMember | null>(null);
  const [toast, setToast] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(''), 3500);
    return () => window.clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    setError('');
    setActiveFamily(null);
    setIsNewFamily(false);
  }, [hlb]);

  const showMessage = (message: string) => setToast(message);

  const openFamily = (family: FamilyRecord) => {
    setActiveFamily(family);
    setIsNewFamily(false);
    setError('');
  };

  const ensureDraftFamily = (): FamilyRecord => {
    if (activeFamily) return activeFamily;
    const family = createFamily(hlb);
    setActiveFamily(family);
    setIsNewFamily(true);
    return family;
  };

  const startNewHousehold = () => {
    if (!canStartHousehold(entitlement)) {
      onRequestPayment();
      return;
    }
    const family = createFamily(hlb);
    setActiveFamily(family);
    setIsNewFamily(true);
    setEditingMember(family.members[0]);
    setEditorOpen(true);
    setError('');
  };

  const addMember = () => {
    if (!activeFamily) {
      if (!canStartHousehold(entitlement)) {
        onRequestPayment();
        return;
      }
      // The first person in a new household is always the head.
      const family = createFamily(hlb);
      setActiveFamily(family);
      setIsNewFamily(true);
      setEditingMember(family.members[0]);
      setEditorOpen(true);
      return;
    }
    // Starting a new household and then cancelling can leave a blank head in
    // the unsaved draft. Continue editing that head instead of adding a second
    // person beside it.
    if (isNewFamily && activeFamily.members.length === 1 && memberName(activeFamily.members[0]) === 'Unnamed member') {
      setEditingMember(activeFamily.members[0]);
      setEditorOpen(true);
      return;
    }
    if (!canAddMember(activeFamily)) {
      setError(`This household already has ${PHASE_TWO_PLAN.membersPerHousehold} members. Edit an existing member or start another household.`);
      return;
    }
    const member = createMember(false);
    setEditingMember(member);
    setEditorOpen(true);
    // Keep the new member in the draft only after it is saved. The editor gets
    // the member directly, so cancelling does not create a blank record.
  };

  const saveActiveFamily = (family: FamilyRecord, isNew = isNewFamily): boolean => {
    const result = onSaveFamily(family, isNew);
    if (!result.ok) {
      setError(result.error || 'This household could not be saved. Please try again.');
      return false;
    }
    setActiveFamily(result.family || family);
    setIsNewFamily(false);
    setError('');
    showMessage(result.family?.isSample ? 'Sample updated · not counted as a household' : result.method === 'paid' ? 'Household saved · paid scan used' : result.method === 'trial' ? 'Household saved · free household used' : 'Family details saved');
    return true;
  };

  const saveMember = (member: FamilyMember) => {
    const family = activeFamily || ensureDraftFamily();
    const existingIndex = family.members.findIndex(item => item.id === member.id);
    if (existingIndex < 0 && !canAddMember(family)) {
      setError(`This household already has ${PHASE_TWO_PLAN.membersPerHousehold} members. Edit an existing member or start another household.`);
      return;
    }
    const isHead = member.isHead || (existingIndex === 0 && family.members.length === 0);
    const nextMember = { ...member, isHead };
    const members = existingIndex >= 0
      ? family.members.map(item => item.id === member.id ? nextMember : item)
      : [...family.members, nextMember];
    if (isHead) {
      members.forEach(item => { if (item.id !== nextMember.id) item.isHead = false; });
    }
    const head = members.find(item => item.isHead) || members[0];
    const timestamp = nowIso();
    const nextFamily: FamilyRecord = {
      ...family,
      name: head && memberName(head) !== 'Unnamed member' ? `${memberName(head)} family` : family.name === 'New household' ? 'New household' : family.name,
      headMemberId: head?.id || '',
      members,
      status: memberName(nextMember) === 'Unnamed member' && family.status !== 'reviewed' ? 'draft' : 'reviewed',
      updatedAt: timestamp,
      audit: [...family.audit, { id: makeId('audit'), action: existingIndex >= 0 ? 'updated' : 'created', at: timestamp, note: `${isHead ? 'Head' : 'Member'} ${memberName(nextMember)} saved for review` }],
    };
    if (saveActiveFamily(nextFamily)) {
      setEditorOpen(false);
      setEditingMember(null);
    }
  };

  const deleteMember = (member: FamilyMember) => {
    if (!activeFamily || member.isHead) return;
    if (!window.confirm(`Remove ${memberName(member)} from this household?`)) return;
    const timestamp = nowIso();
    const nextFamily: FamilyRecord = {
      ...activeFamily,
      members: activeFamily.members.filter(item => item.id !== member.id),
      updatedAt: timestamp,
      audit: [...activeFamily.audit, { id: makeId('audit'), action: 'updated', at: timestamp, note: `Removed ${memberName(member)}` }],
    };
    if (saveActiveFamily(nextFamily)) {
      setEditorOpen(false);
      setEditingMember(null);
    }
  };

  const useExtractedDraft = (draft: ExtractedDraft) => {
    setScannerOpen(false);
    if (!activeFamily && !canStartHousehold(entitlement)) {
      onRequestPayment();
      return;
    }
    let family = activeFamily;
    let isNew = isNewFamily;
    const blankHeadDraft = Boolean(
      family && isNew && family.members.length === 1 &&
      memberName(family.members[0]) === 'Unnamed member' && family.documents.length === 0,
    );
    if (!family || blankHeadDraft) {
      family = family || createFamily(hlb);
      // A scanned first person is the head, not an extra member beside a blank head.
      family = { ...family, members: [], headMemberId: '' };
      isNew = true;
      setActiveFamily(family);
      setIsNewFamily(true);
    }
    if (!canAddMember(family)) {
      setError(`This household already has ${PHASE_TWO_PLAN.membersPerHousehold} members. Edit an existing member or start another household.`);
      return;
    }
    const source = draft.source === 'ocr' ? 'ocr' : 'manual';
    const member = createMember(family.members.length === 0, source);
    member.fields = { ...emptyMemberFields(), ...draft.fields };
    if (!member.fields.relationToHead && !member.isHead) member.fields.relationToHead = 'Other relative / अन्य रिश्तेदार';
    const document = {
      id: makeId('document'),
      hlb,
      familyId: family.id,
      memberId: member.id,
      documentNumber: draft.documentNumber || 'Not recorded',
      fileName: draft.fileName,
      extractedText: draft.extractedText,
      createdAt: nowIso(),
    };
    const nextFamily: FamilyRecord = {
      ...family,
      documents: [...family.documents, document],
      updatedAt: nowIso(),
    };
    setActiveFamily(nextFamily);
    setIsNewFamily(isNew);
    setEditingMember(member);
    setEditorOpen(true);
    showMessage('Draft ready — review the details, then swipe to save');
  };

  const useSmartDraft = (fields: Record<string, string>) => {
    setSmartFillOpen(false);
    if (!activeFamily && !canStartHousehold(entitlement)) {
      onRequestPayment();
      return;
    }
    let family = activeFamily;
    let isNew = isNewFamily;
    const blankHeadDraft = Boolean(
      family && isNew && family.members.length === 1 &&
      memberName(family.members[0]) === 'Unnamed member' && family.documents.length === 0,
    );
    if (!family || blankHeadDraft) {
      family = family || createFamily(hlb);
      family = { ...family, members: [], headMemberId: '' };
      isNew = true;
      setActiveFamily(family);
      setIsNewFamily(true);
    }
    if (!canAddMember(family)) {
      setError(`This household already has ${PHASE_TWO_PLAN.membersPerHousehold} members. Edit an existing member or start another household.`);
      return;
    }
    const member = createMember(family.members.length === 0, 'ai');
    member.fields = { ...emptyMemberFields(), ...fields };
    if (!member.fields.relationToHead && !member.isHead) member.fields.relationToHead = 'Other relative / अन्य रिश्तेदार';
    setActiveFamily(family);
    setIsNewFamily(isNew);
    setEditingMember(member);
    setEditorOpen(true);
    showMessage('Smart draft ready — check every field before saving');
  };

  const openScanner = () => {
    if (!activeFamily && !canStartHousehold(entitlement)) {
      onRequestPayment();
      return;
    }
    setScannerOpen(true);
  };

  const openSmartFill = () => {
    if (!activeFamily && !canStartHousehold(entitlement)) {
      onRequestPayment();
      return;
    }
    setSmartFillOpen(true);
  };

  const head = activeFamily ? familyHead(activeFamily) : undefined;
  const orderedMembers = activeFamily ? sortMembers(activeFamily.members) : [];

  return (
    <div className="phase2-workspace min-h-screen bg-[var(--color-canvas)]">
      <header className="phase2-workspace-header sticky top-0 z-30 border-b border-[var(--color-hairline)] backdrop-blur-xl">
        <div className="mx-auto flex max-w-6xl items-center gap-3 px-4 py-3 sm:px-6">
          <button type="button" onClick={onBack} className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-[var(--color-ink-secondary)] transition-colors hover:bg-[var(--color-surface-2)]" aria-label="Back to dashboard">
            <Icon name="arrow-left" size={21} />
          </button>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <h1 className="truncate text-base font-black tracking-tight text-[var(--color-ink)]">Phase 2 · Family records</h1>
              <span className="hidden rounded-full bg-[var(--color-accent-tint)] px-2 py-0.5 text-[10px] font-bold text-[var(--color-accent)] sm:inline">HLB {hlb}</span>
            </div>
            <p className="mt-0.5 truncate text-[11px] text-[var(--color-ink-secondary)]">{activeFamily ? activeFamily.name : `Households in HLB ${hlb}`}</p>
          </div>
          <button type="button" onClick={onExport} className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-[var(--color-ink-secondary)] hover:bg-[var(--color-surface-2)]" aria-label="Export a backup" title="Export backup">
            <Icon name="download" size={19} />
          </button>
        </div>
      </header>

      <main className="phase2-workspace-main mx-auto max-w-6xl px-4 py-6 pb-12 sm:px-6 sm:py-8">
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <span className="phase2-status-badge phase2-status-success"><Icon name="shield" size={13} /> Consent given</span>
            <span className="phase2-status-badge phase2-status-neutral"><Icon name="hlb" size={13} /> HLB {hlb}</span>
          </div>
          <button type="button" onClick={onRequestPayment} className="text-xs font-bold text-[var(--color-accent)]">
            {entitlement.paidCredits > 0 ? `${entitlement.paidCredits} paid household scans left` : `${trialRemaining(entitlement)} free households left`}
          </button>
        </div>

        {error && <div role="alert" className="mb-4 rounded-[var(--radius-lg)] border border-rose-200 bg-rose-50 p-3 text-sm text-[var(--color-danger)]">{error}</div>}

        {!activeFamily ? (
          <HouseholdList
            families={householdFamilies}
            hlb={hlb}
            onOpen={openFamily}
            onNew={startNewHousehold}
            onScan={openScanner}
            onSmartFill={openSmartFill}
          />
        ) : (
          <FamilyDetail
            family={activeFamily}
            orderedMembers={orderedMembers}
            onBackToList={() => { setActiveFamily(null); setIsNewFamily(false); }}
            onAddMember={addMember}
            onScan={openScanner}
            onSmartFill={openSmartFill}
            onEditMember={member => { setEditingMember(member); setEditorOpen(true); }}
            onEditHead={() => { if (head) { setEditingMember(head); setEditorOpen(true); } }}
            onConvertSample={() => {
              if (!activeFamily) return;
              saveActiveFamily({
                ...activeFamily,
                isSample: false,
                name: activeFamily.name.replace(' · sample', ''),
                audit: [...activeFamily.audit, {
                  id: makeId('audit'),
                  action: 'reviewed',
                  at: nowIso(),
                  note: 'Fictional sample explicitly converted into a real household',
                }],
              }, true);
            }}
            onExport={onExport}
          />
        )}
      </main>

      <DocumentScanner open={scannerOpen} hlb={hlb} onClose={() => setScannerOpen(false)} onUseDraft={useExtractedDraft} />
      <SmartFillSheet open={smartFillOpen} onClose={() => setSmartFillOpen(false)} onApply={useSmartDraft} />
      <MemberEditor member={editingMember} open={editorOpen} onClose={() => { setEditorOpen(false); setEditingMember(null); }} onSave={saveMember} onDelete={deleteMember} />

      {toast && (
        <div className="fixed bottom-5 left-1/2 z-[6000] flex w-[calc(100%-2rem)] max-w-md -translate-x-1/2 items-center gap-2 rounded-full bg-[var(--color-ink)] px-4 py-3 text-xs font-semibold text-white shadow-[var(--shadow-lg)] animate-fade-in" role="status">
          <Icon name="check" size={16} className="shrink-0 text-emerald-300" /> {toast}
        </div>
      )}
    </div>
  );
}

function HouseholdList({ families, hlb, onOpen, onNew, onScan, onSmartFill }: {
  families: FamilyRecord[];
  hlb: string;
  onOpen: (family: FamilyRecord) => void;
  onNew: () => void;
  onScan: () => void;
  onSmartFill: () => void;
}) {
  return (
    <div className="phase2-household-list space-y-7">
      <section className="phase2-hero phase2-panel relative overflow-hidden p-5 sm:p-7">
        <div className="relative z-10 max-w-lg">
          <span className="phase2-eyebrow"><Icon name="tree" size={13} /> Family workspace</span>
          <h2 className="mt-4 text-2xl font-extrabold leading-tight tracking-[-0.035em] sm:text-3xl">One HLB.<br />Every family in order.</h2>
          <p className="mt-3 max-w-md text-sm leading-relaxed text-[var(--color-ink-secondary)]">Scan a document, check the extracted details, and build a clear family record from head to member.</p>
          <div className="mt-5 flex flex-col gap-2 sm:flex-row">
            <Button onClick={onScan} icon={<Icon name="camera" size={18} />}>Scan a document</Button>
            <Button onClick={onSmartFill} variant="plain" className="hover:bg-[var(--color-accent-tint)]" icon={<Icon name="sparkles" size={17} />}>Type raw details</Button>
          </div>
        </div>
        <div className="phase2-hero-art pointer-events-none absolute -right-8 -top-10 hidden h-56 w-56 sm:block" aria-hidden="true"><Icon name="tree" size={230} strokeWidth={1} /></div>
      </section>

      <section>
        <div className="mb-3 flex items-end justify-between gap-3">
          <div>
            <h2 className="phase2-section-title">Households</h2>
            <p className="phase2-section-copy">{families.length} {families.length === 1 ? 'family' : 'families'} in HLB {hlb}</p>
          </div>
          <Button size="sm" onClick={onNew} icon={<Icon name="plus" size={16} />}>Add household</Button>
        </div>

        {families.length === 0 ? (
          <div className="phase2-empty-state px-5 py-10 text-center">
            <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-[var(--color-accent-tint)] text-[var(--color-accent)]"><Icon name="users" size={27} /></span>
            <h3 className="mt-4 text-base font-bold text-[var(--color-ink)]">Start with one family</h3>
            <p className="mx-auto mt-2 max-w-sm text-xs leading-relaxed text-[var(--color-ink-secondary)]">Scan the head’s document or add a household manually. Try {PHASE_TWO_PLAN.trialHouseholdsPerHlb} free households in this HLB, with up to {PHASE_TWO_PLAN.membersPerHousehold} members each.</p>
            <div className="mt-5 flex flex-col justify-center gap-2 sm:flex-row">
              <Button onClick={onScan} icon={<Icon name="scan" size={17} />}>Scan first document</Button>
              <Button variant="tinted" onClick={onNew}>Add manually</Button>
            </div>
          </div>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {families.map(family => {
              const familyHeadMember = familyHead(family);
              return (
                <button type="button" key={family.id} onClick={() => onOpen(family)} className="phase2-card group p-4 text-left">
                  <div className="flex items-start gap-3">
                    <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[var(--color-accent-tint)] text-xs font-black text-[var(--color-accent)]">{initials(familyHeadMember ? memberName(familyHeadMember) : 'Unnamed member')}</span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <h3 className="truncate text-sm font-bold text-[var(--color-ink)]">{family.name}</h3>
                        {family.isSample && <span className="shrink-0 rounded-full bg-amber-50 px-2 py-0.5 text-[9px] font-bold text-amber-700">SAMPLE</span>}
                      </div>
                      <p className="mt-1 text-[11px] text-[var(--color-ink-secondary)]">{family.members.length} members · {family.documents.length} documents</p>
                    </div>
                    <Icon name="chevron" size={17} className="mt-1 shrink-0 text-[var(--color-ink-tertiary)] transition-transform group-hover:translate-x-0.5" />
                  </div>
                  <div className="mt-4 flex items-center justify-between border-t border-[var(--color-hairline)] pt-3 text-[10px] text-[var(--color-ink-tertiary)]">
                    <span className="inline-flex items-center gap-1"><Icon name="clock" size={12} /> {new Date(family.updatedAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}</span>
                    <span className={`rounded-full px-2 py-0.5 font-bold ${family.status === 'reviewed' ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700'}`}>{family.status === 'reviewed' ? 'Reviewed' : 'Draft'}</span>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}

function FamilyDetail({ family, orderedMembers, onBackToList, onAddMember, onScan, onSmartFill, onEditMember, onEditHead, onConvertSample, onExport }: {
  family: FamilyRecord;
  orderedMembers: FamilyMember[];
  onBackToList: () => void;
  onAddMember: () => void;
  onScan: () => void;
  onSmartFill: () => void;
  onEditMember: (member: FamilyMember) => void;
  onEditHead: () => void;
  onConvertSample: () => void;
  onExport: () => void;
}) {
  const [viewMode, setViewMode] = useState<'cards' | 'table'>('cards');
  const head = familyHead(family);
  const otherMembers = orderedMembers.filter(member => member.id !== head?.id);
  const atMemberLimit = !canAddMember(family);
  return (
    <div className="space-y-6">
      <button type="button" onClick={onBackToList} className="inline-flex items-center gap-1.5 text-xs font-bold text-[var(--color-ink-secondary)] hover:text-[var(--color-accent)]"><Icon name="arrow-left" size={15} /> All households</button>

      <section className="phase2-panel p-5 sm:p-6">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex items-start gap-3">
            <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-[var(--color-accent-tint)] text-sm font-black text-[var(--color-accent)]">{head ? initials(memberName(head)) : '—'}</span>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-xl font-black tracking-tight text-[var(--color-ink)]">{family.name}</h2>
                {family.isSample && <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[9px] font-bold text-amber-700">FICTIONAL SAMPLE</span>}
              </div>
              <p className="mt-1 text-xs text-[var(--color-ink-secondary)]">HLB {family.hlb} · {family.members.length}/{PHASE_TWO_PLAN.membersPerHousehold} members · {family.documents.length} scanned documents</p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="tinted" onClick={onEditHead} icon={<Icon name="edit" size={14} />}>Edit head</Button>
            {family.isSample && <Button size="sm" variant="tinted" onClick={onConvertSample} icon={<Icon name="check" size={14} />}>Use as a real household</Button>}
            <Button size="sm" onClick={onAddMember} disabled={atMemberLimit} icon={<Icon name="plus" size={15} />}>{atMemberLimit ? 'Member limit reached' : 'Add member'}</Button>
          </div>
        </div>
        <div className="mt-5 flex flex-col gap-2 sm:flex-row">
          <Button variant="tinted" fullWidth className="sm:w-auto" onClick={onScan} icon={<Icon name="camera" size={17} />}>Scan another document</Button>
          <Button variant="plain" fullWidth className="sm:w-auto" onClick={onSmartFill} icon={<Icon name="sparkles" size={16} />}>Add raw details</Button>
          <Button variant="plain" fullWidth className="sm:w-auto" onClick={onExport} icon={<Icon name="download" size={16} />}>Backup</Button>
        </div>
      </section>

      <section>
        <div className="mb-3 flex items-center justify-between">
          <div>
            <h2 className="phase2-section-title">Family tree</h2>
            <p className="phase2-section-copy">Head first, then relationships and age order</p>
          </div>
          <span className="rounded-full bg-[var(--color-surface-2)] px-2.5 py-1 text-[10px] font-bold text-[var(--color-ink-secondary)]">{orderedMembers.length} cards</span>
        </div>
        <FamilyTree head={head} others={otherMembers} onEdit={onEditMember} />
      </section>

      <section>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <div><h2 className="phase2-section-title">Member register</h2><p className="phase2-section-copy">Cards for review, or a compact table for checking the whole household.</p></div>
          <div className="phase2-view-toggle flex">
            <button type="button" onClick={() => setViewMode('cards')} className={`phase2-view-button px-3 py-1.5 text-[11px] font-bold ${viewMode === 'cards' ? 'phase2-view-button-active' : ''}`}>Cards</button>
            <button type="button" onClick={() => setViewMode('table')} className={`phase2-view-button px-3 py-1.5 text-[11px] font-bold ${viewMode === 'table' ? 'phase2-view-button-active' : ''}`}>Table</button>
          </div>
        </div>
        {viewMode === 'cards' ? (
          <div className="grid gap-3 md:grid-cols-2">
            {orderedMembers.map((member, index) => <MemberCard key={member.id} member={member} index={index} onEdit={() => onEditMember(member)} />)}
          </div>
        ) : (
          <MemberTable members={orderedMembers} documents={family.documents} onEdit={onEditMember} />
        )}
      </section>

      <section className="grid gap-4 lg:grid-cols-2">
        <div className="phase2-panel p-4 sm:p-5">
          <div className="flex items-center justify-between"><h2 className="text-base font-black text-[var(--color-ink)]">Documents</h2><Icon name="file" size={19} className="text-[var(--color-ink-tertiary)]" /></div>
          {family.documents.length === 0 ? <p className="mt-3 text-xs leading-relaxed text-[var(--color-ink-secondary)]">No documents attached yet. Scan a document to keep its number and extracted text with this household.</p> : (
            <div className="mt-3 space-y-2">
              {family.documents.map(document => (
                <details key={document.id} className="rounded-[var(--radius-md)] bg-[var(--color-surface-2)] p-3">
                  <summary className="cursor-pointer list-none">
                    <span className="block text-xs font-bold text-[var(--color-ink)]">{document.documentNumber}</span>
                    <span className="mt-1 block truncate text-[10px] text-[var(--color-ink-tertiary)]">{document.fileName} · {new Date(document.createdAt).toLocaleDateString('en-IN')}</span>
                  </summary>
                  <pre className="mt-3 max-h-40 overflow-auto whitespace-pre-wrap font-sans text-[11px] leading-relaxed text-[var(--color-ink-secondary)]">{document.extractedText}</pre>
                </details>
              ))}
            </div>
          )}
        </div>
        <div className="phase2-panel p-4 sm:p-5">
          <div className="flex items-center justify-between"><h2 className="text-base font-black text-[var(--color-ink)]">Accountability trail</h2><Icon name="shield" size={19} className="text-[var(--color-ink-tertiary)]" /></div>
          <p className="mt-1 text-[11px] text-[var(--color-ink-secondary)]">A local history of saves and scans for this household.</p>
          <div className="mt-3 max-h-56 space-y-3 overflow-auto">
            {[...family.audit].reverse().map(entry => (
              <div key={entry.id} className="flex gap-3 text-xs">
                <span className="mt-1 h-2 w-2 shrink-0 rounded-full bg-[var(--color-accent)]" />
                <div><p className="leading-relaxed text-[var(--color-ink-secondary)]">{entry.note}</p><p className="mt-0.5 text-[10px] text-[var(--color-ink-tertiary)]">{new Date(entry.at).toLocaleString('en-IN')}</p></div>
              </div>
            ))}
          </div>
        </div>
      </section>
    </div>
  );
}

function MemberTable({ members, documents, onEdit }: { members: FamilyMember[]; documents: FamilyRecord['documents']; onEdit: (member: FamilyMember) => void }) {
  return (
    <div className="phase2-table-wrap">
      <p className="phase2-table-mobile-note">Tap a name to review all details. Additional columns stay available on larger screens.</p>
      <table className="phase2-member-table w-full border-collapse text-left">
        <caption className="sr-only">Family members in head, relationship and age order</caption>
        <thead className="bg-[var(--color-surface-2)] text-[10px] font-bold uppercase tracking-wide text-[var(--color-ink-tertiary)]">
          <tr>
            <th scope="col" className="phase2-table-order px-4 py-3">Order</th>
            <th scope="col" className="phase2-table-name px-4 py-3">Name</th>
            <th scope="col" className="phase2-table-relation px-4 py-3">Relation to head</th>
            <th scope="col" className="phase2-table-age px-4 py-3">Age</th>
            <th scope="col" className="phase2-table-optional px-4 py-3">Gender</th>
            <th scope="col" className="phase2-table-optional px-4 py-3">Work</th>
            <th scope="col" className="phase2-table-optional px-4 py-3">Contact</th>
            <th scope="col" className="phase2-table-optional px-4 py-3">Document</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[var(--color-hairline)]">
          {members.map((member, index) => {
            const document = documents.find(item => item.memberId === member.id);
            return (
              <tr key={member.id} className="text-xs hover:bg-[var(--color-surface-2)]/60">
                <td className="phase2-table-order px-4 py-3 text-[var(--color-ink-tertiary)]">{String(index + 1).padStart(2, '0')}</td>
                <td className="phase2-table-name px-4 py-3"><button type="button" onClick={() => onEdit(member)} className="text-left font-bold text-[var(--color-ink)] hover:text-[var(--color-accent)]">{memberName(member)}{member.isHead && <span className="ml-2 rounded-full bg-[var(--color-accent-tint)] px-2 py-0.5 text-[9px] text-[var(--color-accent)]">HEAD</span>}</button></td>
                <td className="phase2-table-relation max-w-40 px-4 py-3 leading-relaxed text-[var(--color-ink-secondary)]">{member.fields.relationToHead || '—'}</td>
                <td className="phase2-table-age whitespace-nowrap px-4 py-3">{memberAge(member)}</td>
                <td className="phase2-table-optional px-4 py-3">{member.fields.gender || '—'}</td>
                <td className="phase2-table-optional max-w-36 truncate px-4 py-3 text-[var(--color-ink-secondary)]" title={member.fields.occupation}>{member.fields.occupation || '—'}</td>
                <td className="phase2-table-optional px-4 py-3 text-[var(--color-ink-secondary)]">{member.fields.mobileNumber || '—'}</td>
                <td className="phase2-table-optional px-4 py-3 text-[var(--color-ink-secondary)]">{document?.documentNumber || '—'}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function FamilyTree({ head, others, onEdit }: { head?: FamilyMember; others: FamilyMember[]; onEdit: (member: FamilyMember) => void }) {
  return (
    <div className="phase2-panel p-4 sm:p-6">
      <div className="flex justify-center">
        <button type="button" onClick={() => head && onEdit(head)} className="phase2-tree-head min-w-44 rounded-[var(--radius-lg)] px-5 py-3 text-center">
          <span className="block text-[10px] font-bold uppercase tracking-wider text-[var(--color-accent)]">Head of household</span>
          <span className="mt-1 block text-sm font-black text-[var(--color-ink)]">{head ? memberName(head) : 'Add the head'}</span>
          <span className="mt-1 block text-[11px] text-[var(--color-ink-secondary)]">{head ? `${memberAge(head)} years · ${head.fields.gender || 'Gender not recorded'}` : 'Start with a document or manual entry'}</span>
        </button>
      </div>
      {others.length > 0 && (
        <>
          <div className="mx-auto h-5 w-px bg-[var(--color-hairline)]" />
          <div className="mx-auto h-px w-3/4 bg-[var(--color-hairline)]" />
          <div className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {others.map(member => (
              <button type="button" key={member.id} onClick={() => onEdit(member)} className="phase2-tree-member rounded-[var(--radius-md)] border border-[var(--color-hairline)] px-3 py-2.5 text-left">
                <span className="block truncate text-xs font-bold text-[var(--color-ink)]">{memberName(member)}</span>
                <span className="mt-1 block text-[10px] leading-relaxed text-[var(--color-ink-secondary)]">{member.fields.relationToHead || 'Relationship not recorded'} · {memberAge(member)} yrs</span>
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

function MemberCard({ member, index, onEdit }: { member: FamilyMember; index: number; onEdit: () => void }) {
  return (
    <button type="button" onClick={onEdit} className="phase2-card group p-4 text-left">
      <div className="flex items-start gap-3">
        <span className="relative flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[var(--color-accent-tint)] text-xs font-black text-[var(--color-accent)]">
          {initials(memberName(member))}
          <span className="absolute -bottom-1 -right-1 flex h-5 w-5 items-center justify-center rounded-full border-2 border-white bg-[var(--color-surface-2)] text-[9px] font-black text-[var(--color-ink-secondary)]">{index + 1}</span>
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2"><h3 className="truncate text-sm font-bold text-[var(--color-ink)]">{memberName(member)}</h3>{member.isHead && <span className="rounded-full bg-[var(--color-accent-tint)] px-2 py-0.5 text-[9px] font-bold text-[var(--color-accent)]">HEAD</span>}</div>
          <p className="mt-1 text-[11px] leading-relaxed text-[var(--color-ink-secondary)]">{member.fields.relationToHead || 'Relationship not recorded'}</p>
        </div>
        <Icon name="edit" size={16} className="shrink-0 text-[var(--color-ink-tertiary)] group-hover:text-[var(--color-accent)]" />
      </div>
      <div className="mt-4 grid grid-cols-3 gap-2 border-t border-[var(--color-hairline)] pt-3">
        <Summary label="Age" value={memberAge(member)} />
        <Summary label="Gender" value={member.fields.gender || '—'} />
        <Summary label="Marital" value={member.fields.maritalStatus || '—'} />
      </div>
      <div className="mt-3 flex items-center justify-between gap-2 text-[10px] text-[var(--color-ink-tertiary)]">
        <span className="truncate">{member.fields.occupation || 'Occupation not recorded'}</span>
        <span className="inline-flex shrink-0 items-center gap-1 font-bold text-[var(--color-accent)]">View all details <Icon name="arrow-right" size={13} /></span>
      </div>
    </button>
  );
}

function Summary({ label, value }: { label: string; value: string }) {
  return <div className="min-w-0"><p className="text-[9px] font-bold uppercase tracking-wide text-[var(--color-ink-tertiary)]">{label}</p><p className="mt-1 truncate text-[11px] font-semibold text-[var(--color-ink-secondary)]" title={value}>{value}</p></div>;
}

function initials(name: string): string {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]).join('').toUpperCase() || '—';
}

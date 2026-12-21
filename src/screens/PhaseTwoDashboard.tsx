import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { Button, Sheet } from '../components/ui';
import { Icon, type IconName } from '../components/phase-two/Icons';
import ConsentSheet from '../components/phase-two/ConsentSheet';
import PlanSheet from '../components/phase-two/PlanSheet';
import FamilyWorkspace from '../components/phase-two/FamilyWorkspace';
import ProfileScreen from './ProfileScreen';
import {
  allocateHousehold,
  createSampleFamily,
  familyHead,
  getEntitlement,
  householdCount,
  memberName,
  PHASE_TWO_PLAN,
  trialRemaining,
  type FamilyRecord,
  type HlbEntitlement,
  type PhaseTwoState,
} from '../lib/phase-two';
import {
  downloadPhaseTwoBackup,
  loadPhaseTwoState,
  persistPhaseTwoState,
} from '../lib/phase-two-storage';

export interface DashboardProject {
  id: string;
  user_id: string;
  name: string;
  data?: any;
  created_at: string;
  updated_at: string;
  payment_status: string;
  export_count?: number;
}

export interface PhaseTwoDashboardProps {
  user?: any;
  userProfile?: any;
  onLoadProject?: (projectId: string, data: any) => void;
  onNewProject?: (initialData?: any) => void;
  onLiveSurvey?: (initialData?: any) => void;
  onResumeLiveSurvey?: (sessionId: string) => void;
  onDemoMap?: () => void;
  onCanvasBlockMap?: () => void;
  onProfileUpdated?: (profile: any) => void;
  onSatExtractorMap?: () => void;
}

type Section = 'overview' | 'hlbs' | 'scan' | 'plan' | 'phase1';
type PendingAction = 'workspace' | 'sample' | null;

const navItems: { id: Section; label: string; icon: IconName }[] = [
  { id: 'overview', label: 'Overview', icon: 'home' },
  { id: 'hlbs', label: 'HLBs', icon: 'hlb' },
  { id: 'scan', label: 'Scan', icon: 'scan' },
  { id: 'plan', label: 'Plan', icon: 'plan' },
  { id: 'phase1', label: 'Phase 1', icon: 'map' },
];

export default function PhaseTwoDashboard({
  user,
  userProfile,
  onLoadProject,
  onNewProject,
  onProfileUpdated,
}: PhaseTwoDashboardProps) {
  const navigate = useNavigate();
  const [projects, setProjects] = useState<DashboardProject[]>([]);
  const [projectError, setProjectError] = useState('');
  const [loadingProjects, setLoadingProjects] = useState(false);
  const [phaseState, setPhaseState] = useState<PhaseTwoState>(() => loadPhaseTwoState(user?.id));
  const [selectedHlb, setSelectedHlb] = useState('');
  const [hlbInput, setHlbInput] = useState('');
  const [hlbError, setHlbError] = useState('');
  const [workspaceOpen, setWorkspaceOpen] = useState(false);
  const [consentOpen, setConsentOpen] = useState(false);
  const [planOpen, setPlanOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [profileEditorOpen, setProfileEditorOpen] = useState(false);
  const [pendingAction, setPendingAction] = useState<PendingAction>(null);
  const [activeSection, setActiveSection] = useState<Section>('overview');
  const [paymentMessage, setPaymentMessage] = useState('');
  const paymentCheckStarted = useRef(false);

  const firstProjectHlb = projects.find(project => project.data?.hlbNumber)?.data?.hlbNumber;
  const activeHlb = String(selectedHlb || firstProjectHlb || '0042');
  const entitlement = getEntitlement(phaseState, activeHlb);
  const consentGiven = Boolean(phaseState.consents[activeHlb]);
  const familiesForHlb = phaseState.families.filter(family => family.hlb === activeHlb);
  const realHouseholdCount = householdCount(phaseState.families, activeHlb);
  const memberCount = phaseState.families
    .filter(family => family.hlb === activeHlb && !family.isSample)
    .reduce((total, family) => total + family.members.length, 0);
  const displayName = userProfile?.full_name || user?.user_metadata?.full_name || user?.email?.split('@')[0] || 'there';

  useEffect(() => {
    setPhaseState(loadPhaseTwoState(user?.id));
    setWorkspaceOpen(false);
    setConsentOpen(false);
  }, [user?.id]);

  useEffect(() => {
    if (!user?.id) {
      setLoadingProjects(false);
      return;
    }
    let cancelled = false;
    setLoadingProjects(true);
    supabase.from('projects').select('*').eq('user_id', user.id).order('updated_at', { ascending: false }).then(({ data, error }) => {
      if (cancelled) return;
      if (error) setProjectError(error.message || 'Phase 1 maps could not be loaded.');
      else {
        setProjects((data || []).filter((project: DashboardProject) => !project.data?.deletedUI));
        setProjectError('');
      }
      setLoadingProjects(false);
    });
    return () => { cancelled = true; };
  }, [user?.id]);

  useEffect(() => {
    setHlbInput(activeHlb);
  }, [activeHlb]);

  const hlbOptions = useMemo(() => {
    const options = new Map<string, { hlb: string; name: string; location: string; project?: DashboardProject; hasRecords: boolean }>();
    projects.forEach(project => {
      const hlb = String(project.data?.hlbNumber || '').trim();
      if (!hlb) return;
      options.set(hlb, {
        hlb,
        name: project.name || `HLB ${hlb}`,
        location: [project.data?.district, project.data?.state].filter(Boolean).join(', '),
        project,
        hasRecords: phaseState.families.some(family => family.hlb === hlb),
      });
    });
    phaseState.families.forEach(family => {
      if (!options.has(family.hlb)) options.set(family.hlb, { hlb: family.hlb, name: `HLB ${family.hlb}`, location: 'Phase 2 records', hasRecords: true });
    });
    if (!options.has(activeHlb)) options.set(activeHlb, { hlb: activeHlb, name: `HLB ${activeHlb}`, location: 'Selected workspace', hasRecords: familiesForHlb.length > 0 });
    return Array.from(options.values());
  }, [projects, phaseState.families, activeHlb, familiesForHlb.length]);

  const sampleFamily = useMemo(() => createSampleFamily(activeHlb), [activeHlb]);
  const sampleHead = familyHead(sampleFamily);

  const commitState = (next: PhaseTwoState) => {
    setPhaseState(next);
    persistPhaseTwoState(next, user?.id);
  };

  // A paid pack can be restored on another device after the server verifies it.
  useEffect(() => {
    if (!user?.id) return;
    let cancelled = false;
    supabase.from('phase2_entitlements').select('*').eq('user_id', user.id).eq('hlb', activeHlb).maybeSingle().then(({ data }) => {
      if (cancelled || !data?.paid || phaseState.entitlements[activeHlb]?.paid) return;
      const nextEntitlement = entitlementFromServer(data, getEntitlement(phaseState, activeHlb));
      commitState({
        ...phaseState,
        entitlements: { ...phaseState.entitlements, [activeHlb]: nextEntitlement },
      });
    });
    return () => { cancelled = true; };
  }, [user?.id, activeHlb]);

  // Cashfree returns here only after checkout. Verify with the server before
  // granting anything; a hand-edited success query string has no effect.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('payment') !== 'success' || params.get('kind') !== 'phase2') return;
    const entitlementId = params.get('entitlement_id');
    const paymentHlb = params.get('hlb');
    if (!user?.id) {
      setPaymentMessage('Please sign in to verify this payment. No scan credits have been added.');
      return;
    }
    if (paymentCheckStarted.current) return;
    paymentCheckStarted.current = true;
    if (paymentHlb) setSelectedHlb(paymentHlb);
    const verify = async () => {
      setPaymentMessage('Verifying your payment with the payment provider…');
      try {
        const { data, error } = await supabase.functions.invoke('verify-phase2-payment', {
          body: { entitlementId, hlb: paymentHlb },
        });
        if (error) throw new Error(error.message);
        if (!data?.paid) throw new Error(data?.error || 'Payment is not confirmed yet. Please contact support if you completed it.');
        const verifiedHlb = data.entitlement?.hlb || paymentHlb || activeHlb;
        const nextEntitlement = entitlementFromServer(data.entitlement, getEntitlement(phaseState, verifiedHlb));
        commitState({
          ...phaseState,
          entitlements: { ...phaseState.entitlements, [verifiedHlb]: nextEntitlement },
        });
        setSelectedHlb(verifiedHlb);
        setPaymentMessage('Payment confirmed · 100 household scans are ready for this HLB.');
      } catch (caught) {
        setPaymentMessage(caught instanceof Error ? caught.message : 'Payment could not be verified. No credits were added.');
      } finally {
        window.history.replaceState({}, document.title, window.location.pathname);
      }
    };
    void verify();
  }, [user?.id]);

  const openSample = (baseState = phaseState) => {
    const existing = baseState.families.find(family => family.hlb === activeHlb && family.isSample);
    const sample = existing || sampleFamily;
    const next: PhaseTwoState = {
      ...baseState,
      families: existing ? baseState.families : [sample, ...baseState.families],
      entitlements: {
        ...baseState.entitlements,
        // Opening a fictional preview is free; only saving it as a real
        // household allocates a free household or a paid scan.
        [activeHlb]: getEntitlement(baseState, activeHlb),
      },
    };
    commitState(next);
    setWorkspaceOpen(true);
    setPendingAction(null);
  };

  const beginPhaseTwo = (action: PendingAction = 'workspace') => {
    setPendingAction(action);
    setPaymentMessage('');
    if (!consentGiven) {
      setConsentOpen(true);
      return;
    }
    if (action === 'sample') openSample();
    else setWorkspaceOpen(true);
  };

  const grantConsent = () => {
    const next: PhaseTwoState = {
      ...phaseState,
      consents: {
        ...phaseState.consents,
        [activeHlb]: { hlb: activeHlb, givenAt: new Date().toISOString(), version: 1 },
      },
    };
    commitState(next);
    setConsentOpen(false);
    if (pendingAction === 'sample') openSample(next);
    else setWorkspaceOpen(true);
    setPendingAction(null);
  };

  const selectHlb = (hlb: string) => {
    setSelectedHlb(hlb);
    setHlbInput(hlb);
    setHlbError('');
    setWorkspaceOpen(false);
  };

  const useManualHlb = () => {
    const value = hlbInput.trim().replace(/^hlb\s*/i, '').replace(/\s+/g, '');
    if (!value) {
      setHlbError('Enter the HLB number from your Phase 1 map.');
      return;
    }
    setSelectedHlb(value);
    setHlbInput(value);
    setHlbError('');
    setPendingAction('workspace');
    if (phaseState.consents[value]) setWorkspaceOpen(true);
    else setConsentOpen(true);
  };

  const saveFamily = (family: FamilyRecord, isNew: boolean): { ok: boolean; error?: string; method?: 'trial' | 'paid'; family?: FamilyRecord } => {
    if ((isNew || family.isSample) && family.members.length > PHASE_TWO_PLAN.membersPerHousehold) {
      return { ok: false, error: `A household can contain up to ${PHASE_TWO_PLAN.membersPerHousehold} members. Remove a member before saving this household.` };
    }
    const existing = phaseState.families.find(item => item.id === family.id);
    const currentEntitlement = getEntitlement(phaseState, family.hlb);
    // Editing the fictional preview only updates the preview. Conversion to a
    // real household happens through the explicit conversion action below.
    const sampleEdit = Boolean(existing?.isSample && family.isSample);
    const allocating = !sampleEdit && (isNew || Boolean(family.isSample)) && (!existing || Boolean(existing.isSample));
    const allocation = allocating ? allocateHousehold(currentEntitlement) : null;
    if (allocating && !allocation) {
      return { ok: false, error: 'The 10 free households and paid household scans for this HLB are used up. Choose the ₹299 scan pack to continue.' };
    }
    const normalized: FamilyRecord = family.isSample && !sampleEdit ? {
      ...family,
      isSample: false,
      name: family.name.replace(' · sample', ''),
      audit: [...family.audit, { id: `audit_${Date.now()}`, action: 'reviewed', at: new Date().toISOString(), note: 'Fictional preview reviewed and copied into a real household draft' }],
    } : family;
    const nextEntitlement: HlbEntitlement = allocation ? allocation.entitlement : currentEntitlement;
    const nextFamilies = existing
      ? phaseState.families.map(item => item.id === family.id ? normalized : item)
      : [normalized, ...phaseState.families];
    commitState({
      ...phaseState,
      families: nextFamilies,
      entitlements: { ...phaseState.entitlements, [family.hlb]: nextEntitlement },
    });
    return { ok: true, method: allocation?.method, family: normalized };
  };

  const startTrial = () => {
    const current = getEntitlement(phaseState, activeHlb);
    commitState({
      ...phaseState,
      entitlements: {
        ...phaseState.entitlements,
        [activeHlb]: { ...current, trialLimit: PHASE_TWO_PLAN.trialHouseholdsPerHlb, updatedAt: new Date().toISOString() },
      },
    });
    setPlanOpen(false);
    setPaymentMessage('');
    beginPhaseTwo('workspace');
  };

  const handlePay = async () => {
    if (!user?.id) {
      setPaymentMessage('Please sign in before continuing to payment. Your trial is still available.');
      return;
    }
    setPaymentMessage('Opening secure checkout…');
    try {
      const { data, error } = await supabase.functions.invoke('create-phase2-payment', {
        body: { hlb: activeHlb, entitlementId: entitlement.id },
      });
      if (error) throw new Error(error.message);
      if (!data?.paymentSessionId) throw new Error(data?.error || 'The payment provider did not return a checkout session.');
      const { load } = await import('@cashfreepayments/cashfree-js');
      const cashfree = await load({ mode: data.cashfreeMode === 'production' ? 'production' : 'sandbox' });
      if (!cashfree) throw new Error('Secure checkout could not be loaded. Please try again.');
      await cashfree.checkout({ paymentSessionId: data.paymentSessionId, redirectTarget: '_self' });
    } catch (caught) {
      setPaymentMessage(caught instanceof Error ? caught.message : 'Checkout could not be started. No payment was taken; your trial is still available.');
    }
  };

  const goToSection = (section: Section) => {
    setActiveSection(section);
    if (section === 'scan') {
      beginPhaseTwo('workspace');
      return;
    }
    if (section === 'plan') {
      setPlanOpen(true);
      return;
    }
    const id = section === 'hlbs' ? 'phase2-hlbs' : section === 'phase1' ? 'phase1-maps' : 'phase2-overview';
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const openProject = (project: DashboardProject) => {
    if (onLoadProject) onLoadProject(project.id, project.data || {});
    else navigate('/app');
  };

  const createProject = () => {
    if (onNewProject) onNewProject();
    else navigate('/app');
  };

  const exportBackup = () => downloadPhaseTwoBackup(phaseState, activeHlb);

  const signOut = async () => {
    await supabase.auth.signOut();
    navigate('/');
  };

  return (
    <>
      {workspaceOpen ? (
        <FamilyWorkspace
          hlb={activeHlb}
          families={phaseState.families}
          entitlement={entitlement}
          onBack={() => setWorkspaceOpen(false)}
          onSaveFamily={saveFamily}
          onRequestPayment={() => setPlanOpen(true)}
          onExport={exportBackup}
        />
      ) : (
        <div className="phase2-dashboard min-h-screen bg-[var(--color-canvas)] text-[var(--color-ink)] lg:flex">
          <aside className="phase2-sidebar sticky top-0 hidden h-screen w-64 shrink-0 flex-col px-4 py-5 lg:flex">
            <Brand compact={false} />
            <nav className="mt-7 flex-1 space-y-1" aria-label="Phase 2 navigation">
              {navItems.map(item => <SidebarButton key={item.id} item={item} active={activeSection === item.id} onClick={() => goToSection(item.id)} />)}
            </nav>
            <div className="phase2-soft-panel mt-6 p-4">
              <p className="text-[10px] font-bold uppercase tracking-wider text-[var(--color-ink-tertiary)]">Phase 1 stays here</p>
              <button type="button" onClick={() => goToSection('phase1')} className="mt-2 flex w-full items-center justify-between text-xs font-bold text-[var(--color-accent)]">HLB maps <Icon name="arrow-right" size={15} /></button>
            </div>
            <button type="button" onClick={() => setProfileOpen(true)} className="mt-4 flex items-center gap-3 rounded-[var(--radius-md)] p-2 text-left hover:bg-[var(--color-surface-2)]">
              <Avatar name={displayName} />
              <span className="min-w-0"><span className="block truncate text-xs font-bold">{displayName}</span><span className="block truncate text-[10px] text-[var(--color-ink-tertiary)]">{user?.email || 'Guest preview'}</span></span>
            </button>
          </aside>

          <div className="min-w-0 flex-1">
            <header className="phase2-workspace-header sticky top-0 z-30 border-b border-[var(--color-hairline)] backdrop-blur-xl lg:hidden">
              <div className="flex items-center justify-between gap-3 px-4 py-3">
                <Brand compact />
                <button type="button" onClick={() => setProfileOpen(true)} aria-label="Open account"><Avatar name={displayName} small /></button>
              </div>
            </header>

            <main id="phase2-overview" className="mx-auto w-full max-w-6xl px-4 pb-32 pt-7 sm:px-6 sm:pt-9 lg:px-8 lg:pb-12">
              <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="phase2-eyebrow">Phase 2</span>
                    <span className="text-[11px] font-semibold text-[var(--color-ink-tertiary)]">Family data workspace</span>
                  </div>
                  <h1 className="mt-3 text-[28px] font-extrabold tracking-[-0.04em] text-[var(--color-ink)] sm:text-4xl">Namaste, {displayName}</h1>
                  <p className="mt-2 text-sm leading-relaxed text-[var(--color-ink-secondary)]">A calm place to scan, review and organise every family.</p>
                </div>
                <button type="button" onClick={() => setPlanOpen(true)} className="inline-flex w-fit items-center gap-2 rounded-full border border-[var(--color-hairline)] bg-[var(--color-surface)] px-3.5 py-2 text-xs font-bold text-[var(--color-ink-secondary)] shadow-sm"><Icon name="plan" size={15} className="text-[var(--color-accent)]" /> ₹{PHASE_TWO_PLAN.priceInr} scan pack</button>
              </div>

              {projectError && <p className="mt-4 rounded-[var(--radius-md)] bg-amber-50 p-3 text-xs text-amber-800">{projectError} You can still use a manually entered HLB.</p>}
              {paymentMessage && <p role="status" className="mt-4 rounded-[var(--radius-md)] bg-[var(--color-accent-tint)] p-3 text-xs leading-relaxed text-[var(--color-accent)]">{paymentMessage}</p>}

              <section className="phase2-hero phase2-panel relative mt-6 overflow-hidden p-5 sm:p-7">
                <div className="relative z-10 max-w-xl">
                  <span className="phase2-eyebrow"><Icon name="sparkles" size={13} /> Your workspace is ready</span>
                  <h2 className="mt-4 text-2xl font-extrabold leading-tight tracking-[-0.035em] sm:text-3xl">Family data, finally in order.</h2>
                  <p className="mt-3 max-w-md text-sm leading-relaxed text-[var(--color-ink-secondary)]">Turn scanned documents into clean family cards, with the head first and every relationship easy to review.</p>
                  <div className="mt-5 flex flex-col gap-2 sm:flex-row">
                    <Button onClick={() => beginPhaseTwo('workspace')} icon={<Icon name="arrow-right" size={18} />} iconPosition="right">Review consent & start</Button>
                    <Button onClick={() => beginPhaseTwo('sample')} variant="plain" className="hover:bg-[var(--color-accent-tint)]" icon={<Icon name="tree" size={17} />}>Preview a sample</Button>
                  </div>
                  <p className="mt-3 text-[11px] leading-relaxed text-[var(--color-ink-tertiary)]">{PHASE_TWO_PLAN.trialHouseholdsPerHlb} free households per HLB · up to {PHASE_TWO_PLAN.membersPerHousehold} members each · consent required first</p>
                </div>
                <div className="phase2-hero-art pointer-events-none absolute -right-5 bottom-0 hidden w-64 sm:block" aria-hidden="true"><PreviewTree /></div>
              </section>

              <section className="mt-5 grid grid-cols-2 gap-3 lg:grid-cols-4" aria-label="Phase 2 summary">
                <StatCard icon="hlb" label="Phase 1 HLB" value={activeHlb} detail={projects.length ? `${projects.length} map${projects.length === 1 ? '' : 's'}` : 'Preview / manual'} />
                <StatCard icon="users" label="Households" value={String(realHouseholdCount)} detail={`${memberCount} member cards`} />
                <StatCard icon="clock" label="Free households left" value={String(trialRemaining(entitlement))} detail={`of ${PHASE_TWO_PLAN.trialHouseholdsPerHlb} · ${PHASE_TWO_PLAN.membersPerHousehold} members each`} />
                <StatCard icon="scan" label="Paid scans" value={String(entitlement.paidCredits)} detail={entitlement.paid ? 'Pack unlocked' : '₹299 to unlock'} />
              </section>

              <section id="phase2-hlbs" className="mt-8 scroll-mt-24">
                <div className="mb-3 flex items-end justify-between gap-3">
                  <div><h2 className="phase2-section-title">Your HLB records</h2><p className="phase2-section-copy">Choose a Phase 1 HLB, or enter its number manually.</p></div>
                  <span className="hidden rounded-full bg-[var(--color-surface-2)] px-2.5 py-1 text-[10px] font-bold text-[var(--color-ink-secondary)] sm:inline">{hlbOptions.length} available</span>
                </div>
                <div className="phase2-panel p-4 sm:p-5">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
                    <div className="flex-1">
                      <label htmlFor="phase2-hlb-input" className="text-xs font-bold text-[var(--color-ink-secondary)]">Phase 1 HLB number</label>
                      <input id="phase2-hlb-input" value={hlbInput} onChange={event => { setHlbInput(event.target.value); setHlbError(''); }} placeholder="e.g. 0042" className="phase2-field mt-1.5 min-h-11 w-full rounded-[var(--radius-md)] border bg-[var(--color-surface)] px-3 text-sm outline-none focus:ring-2 focus:ring-[var(--color-accent)]" />
                      {hlbError && <p className="mt-1 text-[11px] text-[var(--color-danger)]">{hlbError}</p>}
                    </div>
                    <Button onClick={useManualHlb} className="shrink-0" icon={<Icon name="arrow-right" size={16} />} iconPosition="right">Use this HLB</Button>
                  </div>
                  <div className="phase2-soft-panel mt-4 flex items-center gap-2 p-3">
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-white text-[var(--color-accent)]"><Icon name="hlb" size={18} /></span>
                    <div className="min-w-0 flex-1"><p className="text-sm font-bold">HLB {activeHlb}</p><p className="mt-0.5 text-[11px] leading-relaxed text-[var(--color-ink-secondary)]">{realHouseholdCount ? `${realHouseholdCount} Phase 2 household${realHouseholdCount === 1 ? '' : 's'} saved here` : 'No Phase 2 households yet — start with a scan'}</p></div>
                    <Button size="sm" variant="tinted" onClick={() => beginPhaseTwo('workspace')}>Open</Button>
                  </div>
                  {hlbOptions.length > 1 && <div className="mt-3 flex gap-2 overflow-x-auto pb-1 scrollbar-thin">{hlbOptions.map(option => <button type="button" key={option.hlb} onClick={() => selectHlb(option.hlb)} className={`flex shrink-0 items-center gap-2 rounded-full border px-3 py-2 text-xs font-semibold transition-colors ${option.hlb === activeHlb ? 'border-[var(--color-accent)] bg-[var(--color-accent-tint)] text-[var(--color-accent)]' : 'border-[var(--color-hairline)] text-[var(--color-ink-secondary)]'}`}><Icon name="hlb" size={13} /> HLB {option.hlb}{option.hasRecords ? ' · records' : ''}</button>)}</div>}
                </div>
              </section>

              <section className="mt-8">
                <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between"><div><h2 className="phase2-section-title">See the family card flow</h2><p className="phase2-section-copy">A fictional preview — replace every detail with your own document.</p></div><button type="button" onClick={() => beginPhaseTwo('sample')} className="inline-flex shrink-0 items-center gap-1 self-start whitespace-nowrap text-xs font-bold text-[var(--color-accent)] sm:self-auto">Open sample <Icon name="arrow-right" size={14} /></button></div>
                <div className="grid gap-3 md:grid-cols-[1.1fr_1fr]">
                  <div className="phase2-panel p-4 sm:p-5">
                    <div className="flex items-center gap-3"><Avatar name={memberName(sampleHead || sampleFamily.members[0])} large /><div><div className="flex items-center gap-2"><h3 className="text-sm font-bold">{memberName(sampleHead || sampleFamily.members[0])}</h3><span className="rounded-full bg-amber-50 px-2 py-0.5 text-[9px] font-bold text-amber-700">SAMPLE</span></div><p className="mt-1 text-[11px] text-[var(--color-ink-secondary)]">Head of household · {sampleHead?.fields.occupation}</p></div></div>
                    <div className="mt-4 grid grid-cols-3 gap-2 border-t border-[var(--color-hairline)] pt-3"><MiniDetail label="Age" value="38 yrs" /><MiniDetail label="Relation" value="Head" /><MiniDetail label="Work" value="Private worker" /></div>
                  </div>
                  <div className="phase2-soft-panel p-4 sm:p-5">
                    <div className="flex items-center gap-2 text-xs font-bold text-[var(--color-ink-secondary)]"><Icon name="tree" size={17} className="text-[var(--color-accent)]" /> Head · spouse · child</div>
                    <div className="mt-3 flex flex-wrap gap-2">{sampleFamily.members.slice(1).map(member => <span key={member.id} className="rounded-full bg-white px-3 py-2 text-[11px] font-semibold text-[var(--color-ink-secondary)] shadow-sm">{memberName(member)} · {memberAgeLabel(member)}</span>)}</div>
                    <p className="mt-4 text-[11px] leading-relaxed text-[var(--color-ink-tertiary)]">Tap any card to edit, review all fields, then swipe right to save.</p>
                  </div>
                </div>
              </section>

              <section className="mt-8 grid gap-3 sm:grid-cols-3" aria-label="How Phase 2 works">
                <HowStep number="01" icon="scan" title="Scan" text="Choose a document image and extract text on your device." />
                <HowStep number="02" icon="edit" title="Review" text="Check every suggestion, edit fields, and add raw notes." />
                <HowStep number="03" icon="tree" title="Organise" text="Save ordered family cards with document and edit history." />
              </section>

              <section className="phase2-panel mt-8 overflow-hidden">
                <div className="grid md:grid-cols-[1fr_1.2fr]">
                  <div className="phase2-soft-panel p-5 sm:p-6"><p className="text-[10px] font-black uppercase tracking-widest text-[var(--color-accent)]">Simple, per-HLB pricing</p><div className="mt-2 flex items-end gap-1"><span className="text-4xl font-black tracking-tight">₹{PHASE_TWO_PLAN.priceInr}</span><span className="pb-1 text-xs text-[var(--color-ink-secondary)]">/ 100 households</span></div><p className="mt-3 text-xs leading-relaxed text-[var(--color-ink-secondary)]">Household scans and accountability history for the selected HLB. Try {PHASE_TWO_PLAN.trialHouseholdsPerHlb} free households first, with up to {PHASE_TWO_PLAN.membersPerHousehold} members each.</p></div>
                  <div className="p-5 sm:p-6"><div className="flex items-center justify-between gap-3"><h2 className="text-base font-black">A pack that stays accountable</h2><Icon name="shield" size={21} className="text-[var(--color-accent)]" /></div><div className="mt-4 grid gap-2 sm:grid-cols-2"><PlanFeature text="100 household scans" /><PlanFeature text="Per-HLB usage" /><PlanFeature text="Document numbers" /><PlanFeature text="Edit history" /></div><Button className="mt-5" onClick={() => setPlanOpen(true)} icon={<Icon name="arrow-right" size={16} />} iconPosition="right">View plan & trial</Button></div>
                </div>
              </section>

              <section id="phase1-maps" className="mt-8 scroll-mt-24">
                <div className="mb-3 flex items-end justify-between gap-3"><div><div className="flex items-center gap-2"><h2 className="text-lg font-black tracking-tight">Phase 1 · HLB maps</h2><span className="rounded-full bg-[var(--color-surface-2)] px-2 py-0.5 text-[9px] font-bold text-[var(--color-ink-tertiary)]">KEPT</span></div><p className="mt-0.5 text-xs text-[var(--color-ink-secondary)]">Your existing map work is still available.</p></div><Button size="sm" variant="tinted" onClick={createProject} icon={<Icon name="plus" size={15} />}>New map</Button></div>
                {loadingProjects ? <div className="phase2-panel p-5 text-xs text-[var(--color-ink-secondary)]">Loading Phase 1 maps…</div> : projects.length === 0 ? <div className="phase2-empty-state p-5 text-center"><p className="text-sm font-bold">No Phase 1 maps yet</p><p className="mt-1 text-xs text-[var(--color-ink-secondary)]">Create an HLB map first, then use its number in Phase 2.</p><Button className="mt-4" size="sm" onClick={createProject}>Create Phase 1 map</Button></div> : <div className="phase2-panel overflow-hidden">{projects.slice(0, 4).map(project => <div key={project.id} className="flex items-center gap-3 border-b border-[var(--color-hairline)] p-3.5 last:border-b-0"><span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[var(--color-surface-2)] text-[var(--color-accent)]"><Icon name="map" size={18} /></span><button type="button" onClick={() => openProject(project)} className="min-w-0 flex-1 text-left"><span className="block truncate text-sm font-bold">{project.name || `HLB ${project.data?.hlbNumber || ''}`}</span><span className="mt-0.5 block text-[11px] text-[var(--color-ink-tertiary)]">HLB {project.data?.hlbNumber || '—'} · {project.payment_status}</span></button><Button size="sm" variant="plain" onClick={() => openProject(project)}>Open</Button></div>)}</div>}
              </section>

              <footer className="mt-8 flex flex-col gap-2 border-t border-[var(--color-hairline)] pt-5 text-[11px] text-[var(--color-ink-tertiary)] sm:flex-row sm:items-center sm:justify-between"><span>NakshaBot · organise and manage data</span><span>Preview records stay on this device until you save them.</span></footer>
            </main>
          </div>

          <nav className="phase2-mobile-nav fixed inset-x-3 z-40 flex items-center justify-around px-1.5 py-1.5 lg:hidden" aria-label="Mobile navigation">
            {navItems.map(item => <button type="button" key={item.id} onClick={() => goToSection(item.id)} className={`phase2-nav-item flex min-w-0 flex-1 flex-col items-center rounded-[var(--radius-md)] px-1 py-2 text-[9px] font-semibold transition-colors ${activeSection === item.id ? 'phase2-nav-item-active' : ''}`}><Icon name={item.icon} size={18} /><span className="mt-1 truncate">{item.label}</span></button>)}
          </nav>
        </div>
      )}

      <ConsentSheet open={consentOpen} hlb={activeHlb} onClose={() => { setConsentOpen(false); setPendingAction(null); }} onConsent={grantConsent} />
      <PlanSheet open={planOpen} hlb={activeHlb} entitlement={entitlement} isSignedIn={Boolean(user?.id)} message={paymentMessage} onClose={() => setPlanOpen(false)} onStartTrial={startTrial} onPay={handlePay} />
      {profileEditorOpen && <ProfileScreen
        user={user}
        userProfile={userProfile}
        onClose={() => setProfileEditorOpen(false)}
        onSaved={profile => onProfileUpdated?.(profile)}
      />}
      <Sheet open={profileOpen} onClose={() => setProfileOpen(false)} title="Account & privacy" maxWidth="sm" className="phase2-sheet" panelClassName="phase2-sheet-panel" closeIcon={<Icon name="close" size={18} />}>
        <div className="space-y-4">
          <div className="flex items-center gap-3 rounded-[var(--radius-lg)] bg-[var(--color-surface-2)] p-4"><Avatar name={displayName} large /><div className="min-w-0"><p className="truncate text-sm font-bold">{displayName}</p><p className="mt-0.5 truncate text-xs text-[var(--color-ink-secondary)]">{user?.email || 'Guest preview'}</p></div></div>
          <p className="text-xs leading-relaxed text-[var(--color-ink-secondary)]">Phase 2 records in this preview are stored in this browser. Export a backup before clearing browser data or switching devices.</p>
          {user?.id && <Button fullWidth variant="tinted" onClick={() => { setProfileOpen(false); setProfileEditorOpen(true); }}>Edit profile details</Button>}
          <Button fullWidth variant="tinted" onClick={exportBackup} icon={<Icon name="download" size={16} />}>Export Phase 2 backup</Button>
          {user?.id && <Button fullWidth variant="plain" className="text-[var(--color-danger)]" onClick={signOut}>Sign out</Button>}
        </div>
      </Sheet>
    </>
  );
}

function Brand({ compact }: { compact: boolean }) {
  return (
    <div className="flex items-center gap-2.5 px-1">
      <img src="/logo.png" alt="NakshaBot" className="h-9 w-9 shrink-0 object-contain" />
      <div className="min-w-0"><div className="flex items-center gap-2"><span className="truncate text-base font-black tracking-tight">NakshaBot</span><span className="rounded-full bg-[var(--color-accent-tint)] px-2 py-0.5 text-[9px] font-black text-[var(--color-accent)]">P2</span></div><p className="mt-0.5 truncate text-[10px] text-[var(--color-ink-tertiary)]">Family data, organised</p></div>
    </div>
  );
}

function SidebarButton({ item, active, onClick }: { item: { id: Section; label: string; icon: IconName }; active: boolean; onClick: () => void }) {
  return <button type="button" onClick={onClick} className={`phase2-nav-item flex w-full items-center gap-3 rounded-[var(--radius-md)] px-3 py-3 text-left text-sm font-semibold ${active ? 'phase2-nav-item-active' : ''}`}><Icon name={item.icon} size={19} />{item.label}</button>;
}

function Avatar({ name, small = false, large = false }: { name: string; small?: boolean; large?: boolean }) {
  const size = large ? 'h-12 w-12 text-sm' : small ? 'h-8 w-8 text-[10px]' : 'h-9 w-9 text-xs';
  return <span className={`flex shrink-0 items-center justify-center rounded-full bg-[var(--color-accent-tint)] font-black text-[var(--color-accent)] ${size}`}>{initials(name)}</span>;
}

function StatCard({ icon, label, value, detail }: { icon: IconName; label: string; value: string; detail: string }) {
  return <div className="phase2-panel p-4 sm:p-5"><div className="flex items-center justify-between gap-2"><span className="phase2-icon-tile h-9 w-9 shrink-0"><Icon name={icon} size={17} /></span><span className="text-right text-[10px] font-bold uppercase leading-relaxed tracking-wide text-[var(--color-ink-tertiary)]">{label}</span></div><p className="mt-4 text-3xl font-extrabold tracking-[-0.04em]">{value}</p><p className="mt-1 text-[11px] leading-relaxed text-[var(--color-ink-tertiary)]">{detail}</p></div>;
}

function MiniDetail({ label, value }: { label: string; value: string }) {
  return <div className="min-w-0"><p className="text-[9px] font-bold uppercase tracking-wide text-[var(--color-ink-tertiary)]">{label}</p><p className="mt-1 truncate text-[11px] font-semibold text-[var(--color-ink-secondary)]">{value}</p></div>;
}

function HowStep({ number, icon, title, text }: { number: string; icon: IconName; title: string; text: string }) {
  return <div className="phase2-panel p-4"><div className="flex items-center justify-between"><span className="phase2-icon-tile h-9 w-9"><Icon name={icon} size={18} /></span><span className="text-[10px] font-black text-[var(--color-ink-tertiary)]">{number}</span></div><h3 className="mt-3 text-sm font-bold">{title}</h3><p className="mt-1 text-[11px] leading-relaxed text-[var(--color-ink-secondary)]">{text}</p></div>;
}

function PlanFeature({ text }: { text: string }) {
  return <span className="flex items-center gap-2 text-[11px] font-semibold text-[var(--color-ink-secondary)]"><span className="flex h-4 w-4 items-center justify-center rounded-full bg-[var(--color-accent-tint)] text-[var(--color-accent)]"><Icon name="check" size={11} /></span>{text}</span>;
}

function PreviewTree() {
  return <svg viewBox="0 0 260 220" fill="none" className="h-full w-full"><circle cx="130" cy="35" r="22" fill="currentColor" fillOpacity=".18" /><circle cx="55" cy="165" r="18" fill="currentColor" fillOpacity=".12" /><circle cx="130" cy="165" r="18" fill="currentColor" fillOpacity=".12" /><circle cx="205" cy="165" r="18" fill="currentColor" fillOpacity=".12" /><path d="M130 57v45M130 102H55v45M130 102v45M130 102h75v45" stroke="currentColor" strokeWidth="3" strokeLinecap="round" /><path d="M118 35h24M130 23v24" stroke="currentColor" strokeWidth="3" strokeLinecap="round" /></svg>;
}

function entitlementFromServer(record: any, fallback: HlbEntitlement): HlbEntitlement {
  if (!record) return fallback;
  return {
    id: record.id || fallback.id,
    // Trial usage is stored locally while the signed-in payment row is server-side.
    // Never replace a higher local count with the row's older zero/default value.
    trialUsed: typeof record.trial_used === 'number' ? Math.max(record.trial_used, fallback.trialUsed) : fallback.trialUsed,
    trialLimit: typeof record.trial_limit === 'number' ? record.trial_limit : fallback.trialLimit,
    paidCredits: typeof record.paid_credits === 'number' ? record.paid_credits : fallback.paidCredits,
    paid: Boolean(record.paid),
    updatedAt: record.updated_at || fallback.updatedAt,
  };
}

function initials(name: string): string {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]).join('').toUpperCase() || '—';
}

function memberAgeLabel(member: FamilyRecord['members'][number]): string {
  return member.fields.age ? `${member.fields.age} yrs` : 'Age —';
}

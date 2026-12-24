import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { idbStore, type SurveySession } from '../lib/idb';
import { Button, Sheet } from '../components/ui';
import PhaseToggle from '../components/PhaseToggle';
import { Icon, type IconName } from '../components/phase-two/Icons';
import HlbCleanupSheet from '../components/phase-two/HlbCleanupSheet';
import HlbWipeSheet from '../components/phase-two/HlbWipeSheet';
import PlanSheet from '../components/phase-two/PlanSheet';
import VaultSheet, { type VaultStatus } from '../components/phase-two/VaultSheet';
import FamilyWorkspace, { type RegisterPdfFormat } from '../components/phase-two/FamilyWorkspace';
import GeoPdfMapSheet from '../components/home/GeoPdfMapSheet';
import ProfileScreen from './ProfileScreen';
import {
  buildHlbRegistry,
  checkCanAddHlb,
  fetchUserHlbSelections,
  isValidHlbCode,
  loadLocalHlbSelections,
  MAX_HLBS_PER_ACCOUNT,
  ownedHlbKeys,
  persistUserHlbSelection,
  type HlbCandidate,
  type HlbGroup,
  type HlbSelectionRecord,
  type HlbSelectionStatus,
  type RegistryProjectInput,
} from '../lib/hlb-registry';
import {
  accountTrialLimit,
  accountTrialRemaining,
  accountTrialUsed,
  allocateHouseholdForAccount,
  createConsentRecord,
  emptyPhaseTwoState,
  entitlementFromServer,
  formatInrFromPaise,
  getEntitlement,
  hlbAccountTrialRemaining,
  isActiveConsent,
  normalizeHlb,
  PHASE_TWO_PLAN,
  planFromServer,
  type ConsentAcknowledgements,
  type FamilyRecord,
  type HlbEntitlement,
  type PhaseTwoPlanConfig,
  type PhaseTwoState,
} from '../lib/phase-two';
import {
  DEFAULT_PHASE_TWO_POLICY_GATE,
  policyGateFromServer,
  purgeExpiredFamilies,
  sanitizeFamilyForStorage,
  sanitizeStateForStorage,
  type PhaseTwoPolicyGate,
} from '../lib/phase-two-privacy';
import {
  clearPhaseTwoState,
  hasLegacyPlaintextState,
  loadLegacyPlaintextState,
  normalisePhaseTwoState,
} from '../lib/phase-two-storage';
import {
  addBackupPassphrase,
  buildEncryptedBackupEnvelope,
  createAutoVaultWithRecoveryKey,
  createEncryptedVault,
  deleteEncryptedVault,
  vaultUserScope,
  downloadEncryptedBackupFile,
  hasEncryptedVault,
  openVaultWithDeviceKey,
  rotateVaultPassphrase,
  saveEncryptedVaultState,
  sessionHasBackupPassphrase,
  sessionHasRecoveryKey,
  unlockEncryptedVault,
  unlockVaultWithRecoveryKey,
  type UnlockedVaultSession,
} from '../lib/phase-two-vault';
import {
  pullZeroKnowledgeVault,
  pushZeroKnowledgeVault,
  wipeRemoteHlbCiphertext,
} from '../lib/phase-two-sync';
import {
  buildEncryptedHlbZipBackup,
  downloadEncryptedHlbZipBackup,
  downloadFamilyRegisterPdf,
  downloadHlbRegisterPdf,
  restoreEncryptedHlbBackupBytes,
  wipeHlbFromState,
} from '../lib/phase-two-export';
import { cleanUpPages, deleteAllPages, deleteFamilyPages, deleteHlbPages } from '../lib/scan/page-store';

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
  onCanvasBlockMap?: (hlb?: string) => void;
  onProfileUpdated?: (profile: any) => void;
  onSatExtractorMap?: () => void;
  onSwitchPhase?: () => void;
}

type PendingOpen = { hlb: string } | null;

/** Interface for one row on the home screen: one HLB = one row, whatever made it. */
interface HlbRow {
  hlb: string;
  title: string;
  location: string;
  group?: HlbGroup;
  mapLabel: string;
  mapDone: boolean;
  hasMap: boolean;
  isAssigned: boolean;
  families: number;
  freeLeft: number;
  paidLeft: number;
  updatedAtMs: number;
}

const PENDING_ORDER_STORAGE_KEY = 'nakshabot_phase2_pending_order';
const ADDED_HLBS_PREFIX = 'nakshabot_added_hlbs_v1_';
const HELP_PHONES = ['9696240590', '8318810984'];

// Consent the enumerator gave at sign-in (AccountConsentGate) is applied to each
// HLB automatically — no extra consent screen before work.
const AUTO_CONSENT_ACKS: ConsentAcknowledgements = {
  purposeArrangementNotVerification: true,
  onDeviceOcrAndVaultEncryption: true,
  sensitiveIdsRedactedByDefault: true,
  revocableAndRetentionBound: true,
};

function readPendingOrderId(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.sessionStorage.getItem(PENDING_ORDER_STORAGE_KEY) || null;
  } catch {
    return null;
  }
}

function writePendingOrderId(orderId: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (orderId) window.sessionStorage.setItem(PENDING_ORDER_STORAGE_KEY, orderId);
    else window.sessionStorage.removeItem(PENDING_ORDER_STORAGE_KEY);
  } catch {
    // ignore storage errors in restricted browsing contexts
  }
}

function readInitialHlbFromUrl(): string {
  if (typeof window === 'undefined') return '';
  try {
    const raw = new URLSearchParams(window.location.search).get('hlb');
    return raw ? normalizeHlb(raw) : '';
  } catch {
    return '';
  }
}

function loadAddedHlbs(userId?: string | null): string[] {
  if (typeof window === 'undefined' || !userId) return [];
  try {
    const parsed = JSON.parse(window.localStorage.getItem(`${ADDED_HLBS_PREFIX}${userId}`) || '[]');
    return Array.isArray(parsed) ? parsed.map(item => normalizeHlb(String(item))).filter(Boolean) : [];
  } catch {
    return [];
  }
}

function saveAddedHlbs(userId: string | null | undefined, list: string[]): void {
  if (typeof window === 'undefined' || !userId) return;
  try {
    window.localStorage.setItem(`${ADDED_HLBS_PREFIX}${userId}`, JSON.stringify(Array.from(new Set(list))));
  } catch {
    // ignore
  }
}

/** Recovery wrap of the cloud keyring: null = none, undefined = could not check. */
async function fetchRemoteRecoveryWrap(userId: string): Promise<string | null | undefined> {
  try {
    const { data, error } = await supabase
      .from('phase2_vault_keyrings')
      .select('recovery_wrapped_dek')
      .eq('user_id', userId)
      .maybeSingle();
    if (error) return undefined;
    return data ? String(data.recovery_wrapped_dek || '') : null;
  } catch {
    return undefined;
  }
}

function mapStatusFor(candidate?: HlbCandidate): { label: string; done: boolean } {
  if (!candidate) return { label: 'No map yet', done: false };
  if (candidate.quality === 'complete') return { label: 'Map ready', done: true };
  if (candidate.housesTotal > 0) {
    return { label: `${candidate.housesNumbered}/${candidate.housesTotal} houses numbered`, done: false };
  }
  return { label: candidate.boundaryClosed ? 'Boundary drawn' : 'Map started', done: false };
}

export default function PhaseTwoDashboard({
  user,
  userProfile,
  onLoadProject,
  onNewProject,
  onDemoMap,
  onCanvasBlockMap,
  onProfileUpdated,
  onSwitchPhase,
}: PhaseTwoDashboardProps) {
  const navigate = useNavigate();
  const [projects, setProjects] = useState<DashboardProject[]>([]);
  const [assignedProjects, setAssignedProjects] = useState<DashboardProject[]>([]);
  const [liveSessions, setLiveSessions] = useState<SurveySession[]>([]);
  const [hlbSelections, setHlbSelections] = useState<Record<string, HlbSelectionRecord>>(() => loadLocalHlbSelections(user?.id));
  const [addedHlbs, setAddedHlbs] = useState<string[]>(() => loadAddedHlbs(user?.id));
  const [hlbCleanupOpen, setHlbCleanupOpen] = useState(false);
  const [hlbWipeOpen, setHlbWipeOpen] = useState(false);
  const [hlbWipeBusy, setHlbWipeBusy] = useState(false);
  const [hlbWipeError, setHlbWipeError] = useState('');
  const [projectError, setProjectError] = useState('');
  const [loadingProjects, setLoadingProjects] = useState(false);
  const [plan, setPlan] = useState<PhaseTwoPlanConfig>(PHASE_TWO_PLAN);
  const [policyGate, setPolicyGate] = useState<PhaseTwoPolicyGate>(DEFAULT_PHASE_TWO_POLICY_GATE);
  const [phaseState, setPhaseState] = useState<PhaseTwoState>(() => emptyPhaseTwoState());
  const [vaultStatus, setVaultStatus] = useState<VaultStatus>('checking');
  const [vaultOpen, setVaultOpen] = useState(false);
  const [vaultBusy, setVaultBusy] = useState(false);
  const [vaultError, setVaultError] = useState('');
  const [vaultNotice, setVaultNotice] = useState('');
  const [vaultRetentionDays, setVaultRetentionDays] = useState(DEFAULT_PHASE_TWO_POLICY_GATE.defaultRetentionDays);
  const [hasLegacyPlaintext, setHasLegacyPlaintext] = useState(false);
  const [hasCloudVault, setHasCloudVault] = useState(false);
  const [hasBackupPassphrase, setHasBackupPassphrase] = useState(false);
  const [hasRecoveryKey, setHasRecoveryKey] = useState(false);
  const [lastCloudSyncAt, setLastCloudSyncAt] = useState<string | null>(null);
  const [generatedRecoveryKey, setGeneratedRecoveryKey] = useState('');
  const vaultSessionRef = useRef<UnlockedVaultSession | null>(null);
  const pendingOpenRef = useRef<PendingOpen>(null);
  const [selectedHlb, setSelectedHlb] = useState<string>(() => readInitialHlbFromUrl());
  const [workspaceOpen, setWorkspaceOpen] = useState(false);
  const [planOpen, setPlanOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [profileEditorOpen, setProfileEditorOpen] = useState(false);
  const [addHlbOpen, setAddHlbOpen] = useState(false);
  const [addHlbInput, setAddHlbInput] = useState('');
  const [addHlbError, setAddHlbError] = useState('');
  const [mapChooserHlb, setMapChooserHlb] = useState<string | null>(null);
  const [geoPdfHlb, setGeoPdfHlb] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [paymentMessage, setPaymentMessage] = useState('');
  const [paying, setPaying] = useState(false);
  const [verifyingPayment, setVerifyingPayment] = useState(false);
  const [pendingOrderId, setPendingOrderId] = useState<string | null>(() => readPendingOrderId());
  const paymentCheckStarted = useRef(false);

  const hlbRegistry = useMemo(
    () => buildHlbRegistry({
      projects,
      assignedProjects,
      liveSessions,
      selections: hlbSelections,
    }),
    [projects, assignedProjects, liveSessions, hlbSelections],
  );

  const activeHlb = normalizeHlb(selectedHlb) || '0042';
  const entitlement = getEntitlement(phaseState, activeHlb, plan);
  const sharedTrialLimit = accountTrialLimit(plan);
  const sharedTrialUsed = accountTrialUsed(phaseState);
  const sharedTrialLeft = accountTrialRemaining(phaseState, plan);
  const activeHlbFreeLeft = hlbAccountTrialRemaining(phaseState, activeHlb, plan);
  const priceLabel = formatInrFromPaise(plan.pricePaise);
  const consentGiven = isActiveConsent(phaseState.consents[activeHlb]);
  const memberCount = phaseState.families
    .filter(family => normalizeHlb(family.hlb) === activeHlb && !family.isSample)
    .reduce((total, family) => total + family.members.length, 0);
  const displayName = userProfile?.full_name || user?.user_metadata?.full_name || user?.email?.split('@')[0] || '';
  const firstName = displayName.split(/[\s@]/)[0] || '';
  const signInHref = typeof window !== 'undefined'
    ? `/sign-in?returnTo=${encodeURIComponent(window.location.pathname + window.location.search)}`
    : '/sign-in?returnTo=%2Fapp';

  // ── Vault opens automatically for the signed-in user on this device ──────────
  const applyUnlocked = (session: UnlockedVaultSession, state: PhaseTwoState, notice = '') => {
    const normalised = normalisePhaseTwoState(state);
    const { state: pruned } = purgeExpiredFamilies(normalised, session.retentionDays);
    vaultSessionRef.current = session;
    setVaultRetentionDays(session.retentionDays);
    setHasBackupPassphrase(sessionHasBackupPassphrase(session));
    setHasRecoveryKey(sessionHasRecoveryKey(session));
    // Keep any server entitlements already fetched into memory.
    setPhaseState(prev => ({ ...pruned, entitlements: { ...pruned.entitlements, ...prev.entitlements } }));
    setVaultStatus('unlocked');
    if (notice) setVaultNotice(notice);
    return pruned;
  };

  const autoOpenVault = async (userId: string): Promise<boolean> => {
    const opened = await openVaultWithDeviceKey(userId);
    if (opened) {
      applyUnlocked(opened.session, opened.state);
      return true;
    }
    if (await hasEncryptedVault(userId)) {
      // A vault from before automatic safeguards: asks for its password once,
      // then it is bound to this device and opens by itself afterwards.
      setVaultStatus('locked');
      return false;
    }
    const remoteWrap = await fetchRemoteRecoveryWrap(userId);
    if (remoteWrap) {
      // A cloud backup exists for this account: restore it instead of starting empty.
      setHasCloudVault(true);
      setVaultStatus('uninitialized');
      return false;
    }
    const legacyPlain = hasLegacyPlaintextState(userId);
    const initial = legacyPlain ? loadLegacyPlaintextState(userId) : emptyPhaseTwoState();
    const created = await createAutoVaultWithRecoveryKey(
      userId,
      initial,
      DEFAULT_PHASE_TWO_POLICY_GATE.defaultRetentionDays,
      policyGate.sensitiveIdRetentionAuthorized,
    );
    if (legacyPlain) {
      clearPhaseTwoState(userId);
      setHasLegacyPlaintext(false);
    }
    const unlocked = applyUnlocked(created.session, created.state);
    // Automatically create the user's encrypted cloud backup bucket on first login.
    void safePushVault(userId, created.session, unlocked, policyGate.sensitiveIdRetentionAuthorized).then(res => {
      if (res.ok && res.syncedAt) {
        setHasCloudVault(true);
        setLastCloudSyncAt(res.syncedAt);
      }
    });
    // Show the secret recovery code ONCE so the user can save it safely.
    setGeneratedRecoveryKey(created.recoveryKey);
    setVaultOpen(true);
    return true;
  };

  useEffect(() => {
    let cancelled = false;
    vaultSessionRef.current = null;
    pendingOpenRef.current = null;
    setPhaseState(emptyPhaseTwoState());
    setWorkspaceOpen(false);
    setVaultError('');
    setVaultNotice('');
    setGeneratedRecoveryKey('');
    setLastCloudSyncAt(null);
    setHasCloudVault(false);
    setAddedHlbs(loadAddedHlbs(user?.id));
    setHasLegacyPlaintext(hasLegacyPlaintextState(user?.id));
    if (!user?.id) {
      setVaultStatus('locked');
      return;
    }
    setVaultStatus('checking');
    autoOpenVault(user.id)
      .then(opened => {
        if (cancelled || !opened) return;
        const pending = pendingOpenRef.current;
        if (pending) {
          pendingOpenRef.current = null;
          openFamiliesNow(pending.hlb);
        }
      })
      .catch(() => {
        if (!cancelled) setVaultStatus('uninitialized');
      });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id]);

  useEffect(() => {
    idbStore.getSessionsForUser(user?.id)
      .then(sessions => setLiveSessions(sessions.sort((a, b) => b.startTime - a.startTime)))
      .catch(() => {});
  }, [user?.id]);

  useEffect(() => {
    setHlbSelections(loadLocalHlbSelections(user?.id));
    if (!user?.id) return;
    let cancelled = false;
    fetchUserHlbSelections(user.id).then(merged => {
      if (!cancelled) setHlbSelections(merged);
    });
    return () => { cancelled = true; };
  }, [user?.id]);

  useEffect(() => {
    if (!user?.id) {
      setProjects([]);
      setAssignedProjects([]);
      setLoadingProjects(false);
      return;
    }
    let cancelled = false;
    setLoadingProjects(true);
    Promise.all([
      supabase.from('projects').select('*').eq('user_id', user.id).order('updated_at', { ascending: false }),
      supabase.from('project_assignments').select('project_id').eq('user_id', user.id),
    ]).then(async ([ownResult, assignmentsResult]) => {
      if (cancelled) return;
      if (ownResult.error) {
        setProjectError('Your maps could not be loaded. Check the internet and try again.');
      } else {
        setProjects((ownResult.data || []).filter((project: DashboardProject) => !project.data?.deletedUI));
        setProjectError('');
      }

      const assignedIds = (assignmentsResult.data || []).map((a: any) => a.project_id);
      if (assignedIds.length) {
        const { data: sharedData } = await supabase
          .from('projects')
          .select('*')
          .in('id', assignedIds)
          .order('updated_at', { ascending: false });
        if (!cancelled) {
          setAssignedProjects((sharedData || []).filter((project: DashboardProject) => !project.data?.deletedUI));
        }
      } else if (!cancelled) {
        setAssignedProjects([]);
      }
      if (!cancelled) setLoadingProjects(false);
    }).catch(() => {
      if (!cancelled) setLoadingProjects(false);
    });
    return () => { cancelled = true; };
  }, [user?.id]);

  const handleKeepHlbGroup = async (group: HlbGroup, candidate?: HlbCandidate) => {
    const chosen = candidate || group.canonical;
    const updated = await persistUserHlbSelection(user?.id, hlbSelections, {
      hlbKey: group.groupKey,
      status: 'active',
      canonicalSourceId: chosen.sourceId,
      canonicalMode: chosen.mode,
      updatedAt: new Date().toISOString(),
    });
    setHlbSelections(updated);
  };

  const handleSetHlbGroupStatus = async (group: HlbGroup, status: HlbSelectionStatus) => {
    const updated = await persistUserHlbSelection(user?.id, hlbSelections, {
      hlbKey: group.groupKey,
      status,
      canonicalSourceId: status === 'active' ? group.canonical.sourceId : null,
      canonicalMode: status === 'active' ? group.canonical.mode : null,
      updatedAt: new Date().toISOString(),
    });
    setHlbSelections(updated);
  };

  // Scanned photos follow their family: when a family or person is deleted or expires, so do its photos.
  useEffect(() => {
    const session = vaultSessionRef.current;
    if (vaultStatus !== 'unlocked' || !session) return;
    void cleanUpPages(session.userScope, phaseState.families, session.retentionDays).catch(err => console.warn('Photo clean-up failed', err));
  }, [vaultStatus, phaseState.families]);

  const persistToVault = (next: PhaseTwoState) => {
    const session = vaultSessionRef.current;
    if (!session) return;
    void saveEncryptedVaultState(session, next, policyGate.sensitiveIdRetentionAuthorized)
      .then(saved => {
        vaultSessionRef.current = saved.session;
      })
      .catch(err => {
        console.warn('Encrypted vault save failed', err);
      });
  };

  const commitState = (next: PhaseTwoState) => {
    const sanitized = sanitizeStateForStorage(next, policyGate.sensitiveIdRetentionAuthorized);
    setPhaseState(sanitized);
    persistToVault(sanitized);
  };

  const updateState = (updater: (prev: PhaseTwoState) => PhaseTwoState) => {
    setPhaseState(prev => {
      const sanitized = sanitizeStateForStorage(updater(prev), policyGate.sensitiveIdRetentionAuthorized);
      persistToVault(sanitized);
      return sanitized;
    });
  };

  /** Pushes the encrypted vault to the cloud, refusing to overwrite a different cloud vault. */
  const safePushVault = async (
    userId: string,
    session: UnlockedVaultSession,
    state: PhaseTwoState,
    allowSensitiveIdRetention: boolean,
  ): Promise<{ ok: boolean; syncedAt?: string; error?: string }> => {
    if (!sessionHasRecoveryKey(session) && !sessionHasBackupPassphrase(session)) {
      return { ok: false, error: 'Create your secret code first.' };
    }
    const remoteWrap = await fetchRemoteRecoveryWrap(userId);
    if (remoteWrap && remoteWrap !== session.recoveryWrappedDekB64) {
      return {
        ok: false,
        error: 'A different cloud backup already exists for this account. Restore it from Backup & privacy before syncing from this phone.',
      };
    }
    return pushZeroKnowledgeVault(userId, session, state, allowSensitiveIdRetention);
  };

  // Server pricing and policy gates (real scans & full ID retention stay OFF until approved).
  useEffect(() => {
    let cancelled = false;
    supabase
      .from('phase2_plans')
      .select('*')
      .eq('plan_code', 'pack_100')
      .eq('is_active', true)
      .maybeSingle()
      .then(({ data }) => {
        if (!cancelled && data) setPlan(planFromServer(data, PHASE_TWO_PLAN));
      });
    supabase
      .from('phase2_policy_gates')
      .select('*')
      .eq('scope', 'global')
      .maybeSingle()
      .then(({ data }) => {
        if (!cancelled && data) {
          const gate = policyGateFromServer(data, DEFAULT_PHASE_TWO_POLICY_GATE);
          setPolicyGate(gate);
          setVaultRetentionDays(prev => prev || gate.defaultRetentionDays);
        }
      });
    return () => { cancelled = true; };
  }, []);

  // Sync every HLB entitlement for this account (free trials, paid packs, the
  // server-side 3-HLB free-trial cap, and credits used on another device).
  useEffect(() => {
    if (!user?.id) return;
    let cancelled = false;
    supabase
      .from('phase2_entitlements')
      .select('*')
      .eq('user_id', user.id)
      .then(({ data }) => {
        if (cancelled || !Array.isArray(data) || data.length === 0) return;
        updateState(prev => {
          const entitlements = { ...prev.entitlements };
          for (const row of data) {
            const hlb = normalizeHlb(row.hlb);
            if (!hlb) continue;
            entitlements[hlb] = entitlementFromServer(row, getEntitlement(prev, hlb, plan));
          }
          return { ...prev, entitlements };
        });
      });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id, plan, vaultStatus === 'unlocked']);

  const verifyPaymentOrder = async (params: { orderId?: string | null; entitlementId?: string | null; hlb?: string | null; clearUrl?: boolean }) => {
    if (!user?.id) {
      setPaymentMessage('Please sign in to verify this payment. No scan credits have been added.');
      return;
    }
    setVerifyingPayment(true);
    setPaymentMessage('Verifying your payment with Cashfree…');
    try {
      const { data, error } = await supabase.functions.invoke('verify-phase2-payment', {
        body: {
          orderId: params.orderId || undefined,
          entitlementId: params.entitlementId || undefined,
          hlb: params.hlb || undefined,
        },
      });
      if (error) throw new Error(error.message);

      if (data?.paid) {
        const verifiedHlb = normalizeHlb(data.entitlement?.hlb || params.hlb || activeHlb) || activeHlb;
        updateState(prev => {
          const nextEntitlement = entitlementFromServer(data.entitlement, getEntitlement(prev, verifiedHlb, plan));
          return {
            ...prev,
            entitlements: { ...prev.entitlements, [verifiedHlb]: nextEntitlement },
          };
        });
        setSelectedHlb(verifiedHlb);
        setPendingOrderId(null);
        writePendingOrderId(null);
        const granted = typeof data.householdsGranted === 'number' ? data.householdsGranted : plan.householdScans;
        setPaymentMessage(`Payment confirmed · ${granted} household scans are ready for folder ${verifiedHlb}.`);
        if (params.clearUrl) window.history.replaceState({}, document.title, window.location.pathname);
        return;
      }

      const returnedOrderId = data?.orderId || params.orderId || null;
      if (data?.retryable) {
        if (returnedOrderId) {
          setPendingOrderId(returnedOrderId);
          writePendingOrderId(returnedOrderId);
        }
        setPaymentMessage('Payment is still pending confirmation from Cashfree. Wait a few seconds and tap "Retry payment verification".');
        if (params.clearUrl && returnedOrderId) {
          window.history.replaceState({}, document.title, window.location.pathname);
        }
        return;
      }

      setPendingOrderId(null);
      writePendingOrderId(null);
      setPaymentMessage(data?.error || `Payment was not completed (${data?.reason || 'unconfirmed'}). No credits were added.`);
      if (params.clearUrl) window.history.replaceState({}, document.title, window.location.pathname);
    } catch (caught) {
      const fallbackOrderId = params.orderId || pendingOrderId;
      if (fallbackOrderId) {
        setPendingOrderId(fallbackOrderId);
        writePendingOrderId(fallbackOrderId);
      }
      setPaymentMessage(caught instanceof Error ? caught.message : 'Payment could not be verified right now. Tap "Retry payment verification" to check again.');
    } finally {
      setVerifyingPayment(false);
    }
  };

  // Cashfree returns here after checkout. Verify with the server before
  // granting anything; a hand-edited query string has no effect.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const paymentFlag = params.get('payment');
    if ((paymentFlag !== 'return' && paymentFlag !== 'success') || params.get('kind') !== 'phase2') return;
    const orderId = params.get('order_id');
    const entitlementId = params.get('entitlement_id');
    const paymentHlb = normalizeHlb(params.get('hlb'));
    if (!user?.id) {
      setPaymentMessage('Please sign in to verify this payment. Your return URL will be preserved so credits unlock right after sign-in.');
      return;
    }
    if (paymentCheckStarted.current) return;
    paymentCheckStarted.current = true;
    if (paymentHlb) setSelectedHlb(paymentHlb);
    void verifyPaymentOrder({ orderId, entitlementId, hlb: paymentHlb || undefined, clearUrl: true });
  }, [user?.id]);

  // ── Consent from sign-in is applied to each HLB automatically ───────────────
  const withAutoConsent = (base: PhaseTwoState, hlb: string): PhaseTwoState => {
    if (isActiveConsent(base.consents[hlb])) return base;
    const record = createConsentRecord(hlb, vaultRetentionDays, AUTO_CONSENT_ACKS, true);
    if (user?.id) {
      void supabase.from('phase2_consents').upsert(
        {
          user_id: user.id,
          hlb,
          consent_version: record.version,
          policy_version: record.policyVersion,
          retention_days: record.retentionDays,
          acknowledgements: record.acknowledgements,
          respondent_consent_confirmed: record.respondentConsentConfirmed,
          granted_at: record.givenAt,
          revoked_at: null,
        },
        { onConflict: 'user_id,hlb' },
      );
    }
    return { ...base, consents: { ...base.consents, [hlb]: record } };
  };

  function openFamiliesNow(hlb: string, baseState?: PhaseTwoState) {
    setSelectedHlb(hlb);
    syncHlbQueryParam(hlb);
    if (baseState) {
      commitState(withAutoConsent(baseState, hlb));
    } else {
      setPhaseState(prev => {
        const next = sanitizeStateForStorage(withAutoConsent(prev, hlb), policyGate.sensitiveIdRetentionAuthorized);
        persistToVault(next);
        return next;
      });
    }
    setWorkspaceOpen(true);
  }

  const openFamilies = (rawHlb: string) => {
    if (!user?.id) {
      navigate(signInHref);
      return;
    }
    const hlb = normalizeHlb(rawHlb);
    setSelectedHlb(hlb);
    setPaymentMessage('');
    if (vaultStatus === 'unlocked' && vaultSessionRef.current) {
      openFamiliesNow(hlb);
      return;
    }
    pendingOpenRef.current = { hlb };
    if (vaultStatus === 'checking') return; // opens as soon as the vault is ready
    setVaultError('');
    setVaultOpen(true);
  };

  const continueAfterVaultUnlock = (unlockedState: PhaseTwoState) => {
    setVaultOpen(false);
    const pending = pendingOpenRef.current;
    pendingOpenRef.current = null;
    if (pending) openFamiliesNow(pending.hlb, unlockedState);
  };

  const handleCreateVault = async (passphrase: string, retentionDays: number) => {
    setVaultBusy(true);
    setVaultError('');
    setVaultNotice('');
    try {
      const legacyState = hasLegacyPlaintextState(user?.id)
        ? loadLegacyPlaintextState(user?.id)
        : emptyPhaseTwoState();
      // Merge any server entitlement already synced into memory before vault creation.
      const mergedInitial: PhaseTwoState = {
        families: legacyState.families,
        entitlements: { ...legacyState.entitlements, ...phaseState.entitlements },
        consents: { ...legacyState.consents, ...phaseState.consents },
      };
      const { session, state: savedState, recoveryKey } = await createEncryptedVault(
        user?.id,
        passphrase,
        mergedInitial,
        retentionDays,
        policyGate.sensitiveIdRetentionAuthorized,
      );
      if (hasLegacyPlaintextState(user?.id)) {
        clearPhaseTwoState(user?.id);
        setHasLegacyPlaintext(false);
      }
      vaultSessionRef.current = session;
      setHasBackupPassphrase(sessionHasBackupPassphrase(session));
      setHasRecoveryKey(sessionHasRecoveryKey(session));
      setVaultRetentionDays(session.retentionDays);
      setPhaseState(savedState);
      setVaultStatus('unlocked');
      setGeneratedRecoveryKey(recoveryKey);
      setVaultNotice('Zero-knowledge AES-256-GCM vault created. Save your Recovery Key offline before continuing.');
      if (user?.id) {
        void safePushVault(user.id, session, savedState, policyGate.sensitiveIdRetentionAuthorized).then(res => {
          if (res.ok && res.syncedAt) {
            setHasCloudVault(true);
            setLastCloudSyncAt(res.syncedAt);
          }
        });
      }
    } catch (caught) {
      setVaultError(caught instanceof Error ? caught.message : 'Could not create encrypted vault.');
    } finally {
      setVaultBusy(false);
    }
  };

  const handleAcknowledgeRecoveryKey = () => {
    setGeneratedRecoveryKey('');
    continueAfterVaultUnlock(phaseState);
  };

  const handleRecoverVault = async (recoveryKey: string, newPassphrase: string) => {
    setVaultBusy(true);
    setVaultError('');
    setVaultNotice('');
    try {
      const { session, state: rawDecrypted } = await unlockVaultWithRecoveryKey(user?.id, recoveryKey, newPassphrase);
      const normalised = normalisePhaseTwoState(rawDecrypted);
      const merged: PhaseTwoState = {
        ...normalised,
        entitlements: { ...normalised.entitlements, ...phaseState.entitlements },
      };
      const { state: pruned } = purgeExpiredFamilies(merged, session.retentionDays);
      vaultSessionRef.current = session;
      setHasBackupPassphrase(sessionHasBackupPassphrase(session));
      setHasRecoveryKey(sessionHasRecoveryKey(session));
      setVaultRetentionDays(session.retentionDays);
      setPhaseState(pruned);
      setVaultStatus('unlocked');
      setVaultNotice('Vault recovered with Recovery Key and re-wrapped under your new passphrase.');
      if (user?.id) {
        void safePushVault(user.id, session, pruned, policyGate.sensitiveIdRetentionAuthorized).then(res => {
          if (res.ok && res.syncedAt) {
            setHasCloudVault(true);
            setLastCloudSyncAt(res.syncedAt);
          }
        });
      }
      continueAfterVaultUnlock(pruned);
    } catch (caught) {
      setVaultError(caught instanceof Error ? caught.message : 'Could not recover vault.');
    } finally {
      setVaultBusy(false);
    }
  };

  const handleRotatePassphrase = async (currentPassphrase: string, newPassphrase: string) => {
    setVaultBusy(true);
    setVaultError('');
    setVaultNotice('');
    try {
      const { session, recoveryKey } = await rotateVaultPassphrase(user?.id, currentPassphrase, newPassphrase);
      vaultSessionRef.current = session;
      setHasBackupPassphrase(sessionHasBackupPassphrase(session));
      if (recoveryKey) {
        setGeneratedRecoveryKey(recoveryKey);
      }
      setVaultNotice('Vault passphrase rotated with a fresh salt and wrapped DEK.');
      if (user?.id) {
        const res = await safePushVault(user.id, session, phaseState, policyGate.sensitiveIdRetentionAuthorized);
        if (res.ok && res.syncedAt) {
          setHasCloudVault(true);
          setLastCloudSyncAt(res.syncedAt);
        }
      }
    } catch (caught) {
      setVaultError(caught instanceof Error ? caught.message : 'Could not rotate vault passphrase.');
    } finally {
      setVaultBusy(false);
    }
  };

  const handleSyncToCloud = async () => {
    const session = vaultSessionRef.current;
    if (!session || !user?.id) return;
    setVaultBusy(true);
    setVaultError('');
    setVaultNotice('');
    try {
      const res = await safePushVault(user.id, session, phaseState, policyGate.sensitiveIdRetentionAuthorized);
      if (!res.ok) {
        setVaultError(res.error || 'Could not sync encrypted ciphertext.');
      } else {
        setHasCloudVault(true);
        setLastCloudSyncAt(res.syncedAt || new Date().toISOString());
        setVaultNotice('Encrypted AES-256-GCM ciphertext synced to cloud. Zero plaintext left your device.');
      }
    } finally {
      setVaultBusy(false);
    }
  };

  const handlePullFromCloud = async (
    credentials: { mode: 'passphrase'; passphrase: string } | { mode: 'recovery'; recoveryKey: string; newPassphrase: string },
  ) => {
    if (!user?.id) return;
    setVaultBusy(true);
    setVaultError('');
    setVaultNotice('');
    try {
      const { session, state: rawDecrypted } = await pullZeroKnowledgeVault(user.id, credentials);
      const normalised = normalisePhaseTwoState(rawDecrypted);
      const merged: PhaseTwoState = {
        ...normalised,
        entitlements: { ...normalised.entitlements, ...phaseState.entitlements },
      };
      const { state: pruned } = purgeExpiredFamilies(merged, session.retentionDays);
      vaultSessionRef.current = session;
      setHasBackupPassphrase(sessionHasBackupPassphrase(session));
      setHasRecoveryKey(sessionHasRecoveryKey(session));
      setVaultRetentionDays(session.retentionDays);
      setPhaseState(pruned);
      setVaultStatus('unlocked');
      setLastCloudSyncAt(new Date().toISOString());
      setVaultNotice('Zero-knowledge cloud vault decrypted and saved locally on this device.');
      continueAfterVaultUnlock(pruned);
    } catch (caught) {
      setVaultError(caught instanceof Error ? caught.message : 'Could not restore cloud vault.');
    } finally {
      setVaultBusy(false);
    }
  };

  const handleRestoreBackupFile = async (file: File, passphrase: string) => {
    const session = vaultSessionRef.current;
    if (!session) return;
    setVaultBusy(true);
    setVaultError('');
    setVaultNotice('');
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const restored = await restoreEncryptedHlbBackupBytes(
        bytes,
        passphrase,
        user?.id,
        policyGate.sensitiveIdRetentionAuthorized,
      );
      const importedFamilies = restored.records;
      const existingById = new Map(phaseState.families.map(f => [f.id, f]));
      for (const fam of importedFamilies) {
        if (fam?.id) existingById.set(fam.id, fam);
      }
      const merged: PhaseTwoState = {
        families: Array.from(existingById.values()),
        entitlements: phaseState.entitlements,
        consents: { ...(restored.consents || {}), ...phaseState.consents },
      };
      const saved = await saveEncryptedVaultState(session, merged, policyGate.sensitiveIdRetentionAuthorized);
      vaultSessionRef.current = saved.session;
      setPhaseState(saved.state);
      setVaultNotice(
        `Restored ${importedFamilies.length} family record${importedFamilies.length === 1 ? '' : 's'} from encrypted ${restored.sourceFormat === 'zip' ? '.zip archive' : 'vault envelope'}.`,
      );
    } catch (caught) {
      setVaultError(caught instanceof Error ? caught.message : 'Could not decrypt backup file.');
    } finally {
      setVaultBusy(false);
    }
  };

  const handleUnlockVault = async (passphrase: string) => {
    setVaultBusy(true);
    setVaultError('');
    setVaultNotice('');
    try {
      const { session, state: rawDecrypted } = await unlockEncryptedVault(user?.id, passphrase);
      const normalised = normalisePhaseTwoState(rawDecrypted);
      const merged: PhaseTwoState = {
        ...normalised,
        entitlements: { ...normalised.entitlements, ...phaseState.entitlements },
      };
      const { state: pruned, purgedCount } = purgeExpiredFamilies(merged, session.retentionDays);
      vaultSessionRef.current = session;
      setHasBackupPassphrase(sessionHasBackupPassphrase(session));
      setHasRecoveryKey(sessionHasRecoveryKey(session));
      setVaultRetentionDays(session.retentionDays);
      setPhaseState(pruned);
      setVaultStatus('unlocked');
      if (purgedCount > 0) {
        await saveEncryptedVaultState(session, pruned, policyGate.sensitiveIdRetentionAuthorized);
        setVaultNotice(`Vault unlocked · ${purgedCount} expired draft${purgedCount === 1 ? '' : 's'} purged per retention policy.`);
      } else {
        setVaultNotice('Vault unlocked.');
      }
      continueAfterVaultUnlock(pruned);
    } catch (caught) {
      setVaultError(caught instanceof Error ? caught.message : 'Could not unlock vault.');
    } finally {
      setVaultBusy(false);
    }
  };

  const handleLockVault = () => {
    vaultSessionRef.current = null;
    setPhaseState(emptyPhaseTwoState());
    setWorkspaceOpen(false);
    setVaultStatus('locked');
    setVaultNotice('Vault locked and decrypted records cleared from memory.');
    setVaultOpen(false);
  };

  const handlePurgeExpired = async () => {
    const session = vaultSessionRef.current;
    if (!session) return;
    setVaultBusy(true);
    try {
      const { state: pruned, purgedCount } = purgeExpiredFamilies(phaseState, session.retentionDays);
      if (purgedCount > 0) {
        const saved = await saveEncryptedVaultState(session, pruned, policyGate.sensitiveIdRetentionAuthorized);
        vaultSessionRef.current = saved.session;
        setPhaseState(saved.state);
        setVaultNotice(`Purged ${purgedCount} draft${purgedCount === 1 ? '' : 's'} older than ${session.retentionDays} days.`);
      } else {
        setVaultNotice(`No drafts older than ${session.retentionDays} days found.`);
      }
    } finally {
      setVaultBusy(false);
    }
  };

  const handleResetVault = async () => {
    setVaultBusy(true);
    setVaultError('');
    try {
      // Photos first: without the vault's key they could never be opened again.
      await deleteAllPages(vaultUserScope(user?.id));
      await deleteEncryptedVault(user?.id);
      clearPhaseTwoState(user?.id);
      vaultSessionRef.current = null;
      setHasLegacyPlaintext(false);
      setPhaseState(emptyPhaseTwoState());
      setWorkspaceOpen(false);
      setHasBackupPassphrase(false);
      setHasRecoveryKey(false);
      setVaultStatus('checking');
      if (user?.id) await autoOpenVault(user.id);
      setVaultNotice('Records on this phone were erased. A fresh encrypted store is ready.');
    } catch (caught) {
      setVaultError(caught instanceof Error ? caught.message : 'Could not wipe local vault.');
    } finally {
      setVaultBusy(false);
    }
  };

  const handleAddBackupPassphrase = async (passphrase: string) => {
    const session = vaultSessionRef.current;
    if (!session) return;
    setVaultBusy(true);
    setVaultError('');
    setVaultNotice('');
    try {
      if (user?.id) {
        const remoteWrap = await fetchRemoteRecoveryWrap(user.id);
        if (remoteWrap && remoteWrap !== session.recoveryWrappedDekB64) {
          throw new Error('A cloud backup already exists for this account. Erase this phone\'s records and restore the cloud backup instead.');
        }
      }
      const { session: next, recoveryKey } = await addBackupPassphrase(session, passphrase);
      vaultSessionRef.current = next;
      setHasBackupPassphrase(true);
      setGeneratedRecoveryKey(recoveryKey);
      setVaultNotice('Backup password saved.');
      if (user?.id) {
        const res = await safePushVault(user.id, next, phaseState, policyGate.sensitiveIdRetentionAuthorized);
        if (res.ok && res.syncedAt) {
          setHasCloudVault(true);
          setLastCloudSyncAt(res.syncedAt);
        }
      }
    } catch (caught) {
      setVaultError(caught instanceof Error ? caught.message : 'Could not save the backup password.');
    } finally {
      setVaultBusy(false);
    }
  };

  const handleRevokeConsent = async () => {
    const existing = phaseState.consents[activeHlb];
    if (!existing) return;
    const revokedAt = new Date().toISOString();
    const next: PhaseTwoState = {
      ...phaseState,
      consents: {
        ...phaseState.consents,
        [activeHlb]: { ...existing, revokedAt },
      },
    };
    commitState(next);
    if (user?.id) {
      await supabase
        .from('phase2_consents')
        .update({ revoked_at: revokedAt })
        .eq('user_id', user.id)
        .eq('hlb', activeHlb);
    }
    setWorkspaceOpen(false);
    setVaultNotice(`Consent revoked for folder ${activeHlb}. Re-confirm consent before opening this folder again.`);
  };

  const syncHlbQueryParam = (hlb: string) => {
    if (typeof window === 'undefined') return;
    try {
      const url = new URL(window.location.href);
      url.searchParams.set('hlb', hlb);
      window.history.replaceState({}, '', url.pathname + url.search);
    } catch {
      // ignore history errors
    }
  };

  const saveFamily = (family: FamilyRecord, isNew: boolean): { ok: boolean; error?: string; method?: 'trial' | 'paid'; family?: FamilyRecord } => {
    if (vaultStatus !== 'unlocked' || !vaultSessionRef.current) {
      return { ok: false, error: 'Unlock your encrypted vault before saving household records.' };
    }
    const familyHlb = normalizeHlb(family.hlb) || activeHlb;
    if (family.members.length > plan.membersPerHousehold) {
      return { ok: false, error: `A household can contain up to ${plan.membersPerHousehold} people. Remove extra people before saving.` };
    }
    const existing = phaseState.families.find(item => item.id === family.id);
    const currentEntitlement = getEntitlement(phaseState, familyHlb, plan);
    // Editing the fictional preview only updates the preview. Conversion to a
    // real household happens through the explicit conversion action below.
    const sampleEdit = Boolean(existing?.isSample && family.isSample);
    const allocating = !sampleEdit && (isNew || Boolean(family.isSample)) && (!existing || Boolean(existing.isSample));
    const allocation = allocating ? allocateHouseholdForAccount(phaseState, familyHlb, plan) : null;
    if (allocating && !allocation) {
      return { ok: false, error: `Your ${sharedTrialLimit} free households across all ${MAX_HLBS_PER_ACCOUNT} folders and paid credits for folder ${familyHlb} are used up. Buy the ${priceLabel} pack to continue.` };
    }
    const normalized: FamilyRecord = sanitizeFamilyForStorage(
      family.isSample && !sampleEdit ? {
        ...family,
        hlb: familyHlb,
        isSample: false,
        name: family.name.replace(' · sample', ''),
        audit: [...family.audit, { id: `audit_${Date.now()}`, action: 'reviewed', at: new Date().toISOString(), note: 'Fictional preview reviewed and copied into a real household draft' }],
      } : { ...family, hlb: familyHlb },
      policyGate.sensitiveIdRetentionAuthorized,
    );
    const nextEntitlement: HlbEntitlement = allocation ? allocation.entitlement : currentEntitlement;
    const nextFamilies = existing
      ? phaseState.families.map(item => item.id === family.id ? normalized : item)
      : [normalized, ...phaseState.families];
    commitState({
      ...phaseState,
      families: nextFamilies,
      entitlements: { ...phaseState.entitlements, [familyHlb]: nextEntitlement },
    });

    // Sync credit consumption atomically on the server (idempotent by household ID,
    // serialized across ALL HLBs on this account so two devices can't double-spend).
    if (allocating && user?.id) {
      void supabase
        .rpc('consume_phase2_household_credit', {
          p_hlb: familyHlb,
          p_household_client_id: normalized.id,
        })
        .then(({ data }) => {
          if (!data) return;
          if (data.ok === false && data.error === 'credits_exhausted') {
            // Another device already spent the last credit — roll back cleanly.
            updateState(prev => ({
              ...prev,
              families: existing
                ? prev.families.map(item => item.id === normalized.id ? existing : item)
                : prev.families.filter(item => item.id !== normalized.id),
              entitlements: data.entitlement
                ? {
                  ...prev.entitlements,
                  [familyHlb]: entitlementFromServer(data.entitlement, getEntitlement(prev, familyHlb, plan)),
                }
                : prev.entitlements,
            }));
            setPaymentMessage(`Your ${sharedTrialLimit} free households across all ${MAX_HLBS_PER_ACCOUNT} folders are already used on another device. Buy the ${priceLabel} pack for folder ${familyHlb} to continue.`);
            setPlanOpen(true);
            return;
          }
          if (data.entitlement) {
            updateState(prev => ({
              ...prev,
              entitlements: {
                ...prev.entitlements,
                [familyHlb]: entitlementFromServer(data.entitlement, getEntitlement(prev, familyHlb, plan)),
              },
            }));
          }
        });
    }

    return { ok: true, method: allocation?.method, family: normalized };
  };

  const startTrial = () => {
    setPlanOpen(false);
    setPaymentMessage('');
    openFamilies(activeHlb);
  };

  const handlePay = async () => {
    if (!user?.id) {
      navigate(signInHref);
      return;
    }
    if (paying) return;
    setPaying(true);
    setPaymentMessage('Opening secure Cashfree sandbox checkout…');
    try {
      const { data, error } = await supabase.functions.invoke('create-phase2-payment', {
        body: { hlb: activeHlb, entitlementId: entitlement.id, planCode: plan.planCode },
      });
      if (error) throw new Error(error.message);
      if (!data?.paymentSessionId) throw new Error(data?.error || 'The payment provider did not return a checkout session.');
      if (data.orderId) {
        setPendingOrderId(data.orderId);
        writePendingOrderId(data.orderId);
      }
      const { load } = await import('@cashfreepayments/cashfree-js');
      const cashfree = await load({ mode: data.cashfreeMode === 'production' ? 'production' : 'sandbox' });
      if (!cashfree) throw new Error('Secure checkout could not be loaded. Please try again.');
      await cashfree.checkout({ paymentSessionId: data.paymentSessionId, redirectTarget: '_self' });
    } catch (caught) {
      setPaymentMessage(caught instanceof Error ? caught.message : 'Checkout could not be started. No payment was taken; your trial is still available.');
    } finally {
      setPaying(false);
    }
  };

  // ── HLB list: one row per HLB code, across maps, field surveys & families ────
  const phaseTwoHlbs = useMemo(() => {
    const keys = new Set<string>();
    phaseState.families.forEach(family => { if (!family.isSample) keys.add(normalizeHlb(family.hlb)); });
    Object.entries(phaseState.entitlements).forEach(([hlb, ent]) => {
      if ((ent.trialUsed || 0) > 0 || ent.paid || ent.paidCredits > 0) keys.add(normalizeHlb(hlb));
    });
    return Array.from(keys).filter(Boolean);
  }, [phaseState.families, phaseState.entitlements]);

  const ownedKeys = useMemo(
    () => ownedHlbKeys(hlbRegistry, [...phaseTwoHlbs, ...addedHlbs]),
    [hlbRegistry, phaseTwoHlbs, addedHlbs],
  );
  const atHlbLimit = ownedKeys.length >= MAX_HLBS_PER_ACCOUNT;

  const hlbRows = useMemo<HlbRow[]>(() => {
    const rows = new Map<string, HlbRow>();
    const rowFor = (hlb: string): HlbRow => {
      const existing = rows.get(hlb);
      if (existing) return existing;
      const ent = getEntitlement(phaseState, hlb, plan);
      const families = phaseState.families.filter(f => normalizeHlb(f.hlb) === hlb && !f.isSample);
      const row: HlbRow = {
        hlb,
        title: '',
        location: '',
        mapLabel: 'No map yet',
        mapDone: false,
        hasMap: false,
        isAssigned: false,
        families: families.length,
        freeLeft: hlbAccountTrialRemaining(phaseState, hlb, plan),
        paidLeft: ent.paidCredits,
        updatedAtMs: families.reduce((max, f) => Math.max(max, Date.parse(f.updatedAt) || 0), 0),
      };
      rows.set(hlb, row);
      return row;
    };
    for (const group of hlbRegistry.allGroups) {
      if (!group.isValidHlb || group.selectionStatus !== 'active') continue;
      const row = rowFor(group.hlbKey);
      const status = mapStatusFor(group.canonical);
      row.group = group;
      row.title = group.canonical.name && group.canonical.name !== `HLB ${group.hlbKey}` ? group.canonical.name : '';
      row.location = group.canonical.location;
      row.mapLabel = status.label;
      row.mapDone = status.done;
      row.hasMap = true;
      row.isAssigned = group.candidates.every(candidate => candidate.isAssigned);
      row.updatedAtMs = Math.max(row.updatedAtMs, group.canonical.updatedAtMs);
    }
    phaseTwoHlbs.forEach(hlb => rowFor(hlb));
    addedHlbs.forEach(hlb => { if (isValidHlbCode(hlb)) rowFor(normalizeHlb(hlb)); });
    return Array.from(rows.values()).sort((a, b) => b.updatedAtMs - a.updatedAtMs || a.hlb.localeCompare(b.hlb));
  }, [hlbRegistry, phaseState, plan, phaseTwoHlbs, addedHlbs]);

  const visibleRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return hlbRows;
    return hlbRows.filter(row =>
      row.hlb.toLowerCase().includes(q.replace(/^(hlb|folder)\s*/, '')) ||
      row.title.toLowerCase().includes(q) ||
      row.location.toLowerCase().includes(q),
    );
  }, [hlbRows, searchQuery]);

  const draftsWithoutHlb = hlbRegistry.allGroups.filter(group => !group.isValidHlb && group.selectionStatus === 'active').length;

  const submitAddHlb = () => {
    const result = checkCanAddHlb(ownedKeys, addHlbInput.replace(/^\s*folder[\s#:-]*/i, ''));
    if (!result.ok) {
      setAddHlbError(result.reason);
      return;
    }
    if (!result.isExisting) {
      const next = [...addedHlbs, result.hlb];
      setAddedHlbs(next);
      saveAddedHlbs(user?.id, next);
    }
    setAddHlbOpen(false);
    setAddHlbInput('');
    setAddHlbError('');
    setSelectedHlb(result.hlb);
    setSearchQuery('');
  };

  const openProject = (project: RegistryProjectInput) => {
    const data = { ...(project.data || {}), paymentStatus: project.payment_status, exportCount: project.export_count };
    if (onLoadProject) onLoadProject(project.id, data);
    else navigate(`/app?openProject=${encodeURIComponent(project.id)}`);
  };

  const startNewMap = (hlb: string, kind: 'draw' | 'block' | 'geopdf' | 'walk') => {
    setMapChooserHlb(null);
    if (kind === 'geopdf') {
      setGeoPdfHlb(hlb);
      return;
    }
    if (kind === 'walk') {
      navigate('/live-dashboard');
      return;
    }
    if (kind === 'block') {
      if (onCanvasBlockMap) onCanvasBlockMap(hlb);
      else navigate(`/app?newMapHlb=${encodeURIComponent(hlb)}&kind=block`);
      return;
    }
    if (onNewProject) onNewProject({ hlbNumber: hlb });
    else navigate(`/app?newMapHlb=${encodeURIComponent(hlb)}`);
  };

  const openMap = (row: HlbRow) => {
    const candidate = row.group?.canonical;
    if (candidate?.project) {
      openProject(candidate.project);
      return;
    }
    if (candidate?.liveSession) {
      navigate(`/live-session/${candidate.liveSession.session_id}`);
      return;
    }
    if (!user?.id) {
      navigate(signInHref);
      return;
    }
    setMapChooserHlb(row.hlb);
  };

  const exportBackup = async () => {
    const session = vaultSessionRef.current;
    if (!session || !sessionHasBackupPassphrase(session)) {
      setVaultError('');
      setVaultNotice('Set a backup password first — backup files are locked with it.');
      setVaultOpen(true);
      return;
    }
    const envelope = await buildEncryptedBackupEnvelope(
      session,
      phaseState,
      activeHlb,
      policyGate.sensitiveIdRetentionAuthorized,
    );
    downloadEncryptedBackupFile(envelope, activeHlb);
    setVaultNotice('Encrypted AES-256-GCM envelope (.nakshavault.json) downloaded.');
  };

  const exportHlbZip = async () => {
    const session = vaultSessionRef.current;
    if (!session || !sessionHasBackupPassphrase(session)) {
      setVaultError('');
      setVaultNotice('Set a backup password first — backup files are locked with it.');
      setVaultOpen(true);
      return;
    }
    const zipResult = await buildEncryptedHlbZipBackup(
      session,
      phaseState,
      activeHlb,
      policyGate.sensitiveIdRetentionAuthorized,
    );
    downloadEncryptedHlbZipBackup(zipResult);
    setVaultNotice(
      `Encrypted backup of folder ${activeHlb} (.zip) downloaded (${zipResult.manifest.householdCount} household${zipResult.manifest.householdCount === 1 ? '' : 's'}).`,
    );
  };

  const handleExportFamilyPdf = (family: FamilyRecord, format: RegisterPdfFormat = 'words') => {
    downloadFamilyRegisterPdf(family, policyGate.sensitiveIdRetentionAuthorized, { format });
  };

  const handleExportHlbPdf = (format: RegisterPdfFormat = 'words') => {
    downloadHlbRegisterPdf(phaseState.families, activeHlb, policyGate.sensitiveIdRetentionAuthorized, { format });
  };

  const handleDeleteFamily = (familyId: string) => {
    if (vaultStatus !== 'unlocked' || !vaultSessionRef.current) return;
    commitState({
      ...phaseState,
      families: phaseState.families.filter(item => item.id !== familyId),
    });
    void deleteFamilyPages(vaultSessionRef.current.userScope, familyId).catch(err => console.warn('Could not delete scanned photos', err));
  };

  const handleConfirmWipeHlb = async () => {
    const session = vaultSessionRef.current;
    if (!session) {
      setHlbWipeError('Unlock your encrypted vault before deleting records.');
      return;
    }
    setHlbWipeBusy(true);
    setHlbWipeError('');
    try {
      const { nextState, stats } = wipeHlbFromState(phaseState, activeHlb);
      const saved = await saveEncryptedVaultState(session, nextState, policyGate.sensitiveIdRetentionAuthorized);
      vaultSessionRef.current = saved.session;
      setPhaseState(saved.state);
      await deleteHlbPages(session.userScope, activeHlb);

      let remoteSummary = '';
      if (user?.id) {
        const revokedAt = new Date().toISOString();
        await supabase
          .from('phase2_consents')
          .update({ revoked_at: revokedAt })
          .eq('user_id', user.id)
          .eq('hlb', activeHlb);

        const remoteRes = sessionHasBackupPassphrase(saved.session)
          ? await wipeRemoteHlbCiphertext(
            user.id,
            saved.session,
            saved.state,
            activeHlb,
            policyGate.sensitiveIdRetentionAuthorized,
          )
          : { ok: false as const, error: '' };
        if (remoteRes.ok) {
          setLastCloudSyncAt(new Date().toISOString());
          remoteSummary = ' Remote encrypted records updated.';
        } else if (remoteRes.error) {
          remoteSummary = ` Local wipe succeeded (cloud sync pending: ${remoteRes.error}).`;
        }
      }

      setHlbWipeOpen(false);
      setWorkspaceOpen(false);
      setVaultNotice(
        `Folder ${stats.hlb} cleared: removed ${stats.removedHouseholds} household${stats.removedHouseholds === 1 ? '' : 's'}, ${stats.removedMembers} member${stats.removedMembers === 1 ? '' : 's'}, and ${stats.removedDocuments} document${stats.removedDocuments === 1 ? '' : 's'}.${remoteSummary}`,
      );
    } catch (caught) {
      setHlbWipeError(caught instanceof Error ? caught.message : 'Could not delete the records.');
    } finally {
      setHlbWipeBusy(false);
    }
  };

  const signOut = async () => {
    vaultSessionRef.current = null;
    setGeneratedRecoveryKey('');
    setPhaseState(emptyPhaseTwoState());
    setWorkspaceOpen(false);
    setVaultOpen(false);
    setVaultStatus('locked');
    await supabase.auth.signOut();
    navigate('/');
  };

  const openBackup = () => {
    setAccountOpen(false);
    setVaultError('');
    setVaultOpen(true);
  };

  return (
    <>
      {workspaceOpen ? (
        <FamilyWorkspace
          hlb={activeHlb}
          families={phaseState.families}
          entitlement={entitlement}
          accountTrialRemaining={activeHlbFreeLeft}
          maxMembersPerHousehold={plan.membersPerHousehold}
          realScansEnabled={policyGate.realScansEnabled}
          sensitiveIdRetentionAuthorized={policyGate.sensitiveIdRetentionAuthorized}
          vaultKey={vaultSessionRef.current}
          onBack={() => setWorkspaceOpen(false)}
          onSaveFamily={saveFamily}
          onDeleteFamily={handleDeleteFamily}
          onRequestPayment={() => setPlanOpen(true)}
          onExport={() => void exportHlbZip()}
          onExportFamilyPdf={handleExportFamilyPdf}
          onExportHlbPdf={handleExportHlbPdf}
          onOpenVault={openBackup}
          onOpenHlbWipe={() => { setHlbWipeError(''); setHlbWipeOpen(true); }}
        />
      ) : (
        <div className="home-screen min-h-screen bg-[var(--color-canvas)] text-[var(--color-ink)]">
          <header className="sticky top-0 z-30 border-b border-[var(--color-hairline)] bg-[var(--color-canvas)]/90 backdrop-blur-xl">
            <div className="mx-auto flex max-w-3xl items-center justify-between gap-3 px-4 py-3">
              <div className="flex min-w-0 items-center gap-2.5">
                <img src="/logo.png" alt="" className="h-9 w-9 shrink-0 object-contain" />
                <span className="truncate text-lg font-black tracking-tight">NakshaBot</span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {onSwitchPhase && (
                  <PhaseToggle
                    active="phase2"
                    onSwitch={phase => { if (phase === 'phase1') onSwitchPhase(); }}
                  />
                )}
                <button
                  type="button"
                  onClick={() => (user?.id ? setAccountOpen(true) : navigate(signInHref))}
                  className="flex min-h-11 items-center gap-2 rounded-full border border-[var(--color-hairline)] bg-[var(--color-surface)] py-1 pl-1 pr-3 text-sm font-semibold shadow-sm"
                  aria-label="Account and help"
                >
                  <Avatar name={displayName || 'Guest'} />
                  <span className="hidden sm:inline">{user?.id ? 'Account' : 'Sign in'}</span>
                  <Icon name="menu" size={16} className="sm:hidden" />
                </button>
              </div>
            </div>
          </header>

          <main className="mx-auto w-full max-w-3xl px-4 pb-24 pt-6">
            <h1 className="text-2xl font-extrabold tracking-tight sm:text-3xl">
              {firstName ? `Namaste, ${firstName}` : 'Namaste'}
            </h1>
            <p className="mt-1 text-[15px] text-[var(--color-ink-secondary)]">
              {user?.id ? 'Open a folder to add or see family details. · फ़ोल्डर खोलें और परिवार की जानकारी देखें या जोड़ें।' : 'Keep your family’s details in one place. · अपने परिवार की जानकारी एक ही जगह रखें।'}
            </p>

            {paymentMessage && (
              <div role="status" className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-md)] bg-[var(--color-accent-tint)] p-3 text-sm text-[var(--color-accent)]">
                <span>{paymentMessage}</span>
                {!user?.id && <a href={signInHref} className="rounded-full bg-white px-3 py-1 font-bold shadow-sm">Sign in</a>}
                {user?.id && pendingOrderId && (
                  <button
                    type="button"
                    disabled={verifyingPayment}
                    onClick={() => void verifyPaymentOrder({ orderId: pendingOrderId })}
                    className="rounded-full bg-white px-3 py-1 font-bold shadow-sm disabled:opacity-60"
                  >
                    {verifyingPayment ? 'Checking…' : 'Check payment again'}
                  </button>
                )}
              </div>
            )}
            {projectError && <p className="mt-4 rounded-[var(--radius-md)] bg-amber-50 p-3 text-sm text-amber-800">{projectError}</p>}

            {!user?.id ? (
              <section className="mt-6 rounded-[var(--radius-xl)] border border-[var(--color-hairline)] bg-[var(--color-surface)] p-6 text-center shadow-sm">
                <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-[var(--color-accent-tint)] text-[var(--color-accent)]"><Icon name="tree" size={28} /></span>
                <h2 className="mt-4 text-lg font-bold">Sort your data. See your family tree.</h2>
                <p className="mt-1 text-sm text-[var(--color-ink-secondary)]">Add each person once. NakshaBot arranges them by relation and age, shows the family as a tree, and saves it as a PDF.</p>
                <div className="mt-5 flex flex-col gap-2 sm:flex-row sm:justify-center">
                  <Button size="lg" onClick={() => navigate(signInHref)}>Sign in</Button>
                  {onDemoMap && <Button size="lg" variant="tinted" onClick={onDemoMap}>Try a demo map</Button>}
                </div>
              </section>
            ) : (
              <>
                <div className="mt-6 flex items-center justify-between gap-3">
                  <h2 className="text-base font-bold">
                    Your folders <span className="font-semibold text-[var(--color-ink-tertiary)]">{ownedKeys.length}/{MAX_HLBS_PER_ACCOUNT}</span>
                  </h2>
                  <Button
                    size="sm"
                    variant={hlbRows.length === 0 ? 'filled' : 'tinted'}
                    onClick={() => { setAddHlbError(atHlbLimit ? `You can have up to ${MAX_HLBS_PER_ACCOUNT} folders.` : ''); setAddHlbOpen(true); }}
                    icon={<Icon name="plus" size={16} />}
                  >
                    Add folder
                  </Button>
                </div>

                {hlbRows.length > 4 && (
                  <label className="mt-3 flex min-h-11 items-center gap-2 rounded-[var(--radius-md)] border border-[var(--color-hairline)] bg-[var(--color-surface)] px-3">
                    <Icon name="search" size={17} className="text-[var(--color-ink-tertiary)]" />
                    <input
                      value={searchQuery}
                      onChange={event => setSearchQuery(event.target.value)}
                      placeholder="Find a folder number or place"
                      className="min-w-0 flex-1 bg-transparent text-[15px] outline-none"
                      inputMode="search"
                    />
                  </label>
                )}

                <div className="mt-3 space-y-3">
                  {loadingProjects && hlbRows.length === 0 ? (
                    <div className="rounded-[var(--radius-xl)] border border-[var(--color-hairline)] bg-[var(--color-surface)] p-5 text-sm text-[var(--color-ink-secondary)]">Loading your folders…</div>
                  ) : hlbRows.length === 0 ? (
                    <div className="rounded-[var(--radius-xl)] border border-dashed border-[var(--color-hairline)] bg-[var(--color-surface)] p-6 text-center">
                      <p className="text-base font-bold">No folder yet</p>
                      <p className="mt-1 text-sm text-[var(--color-ink-secondary)]">A folder keeps related families together. Add one to begin.</p>
                      <Button className="mt-4" size="lg" onClick={() => { setAddHlbError(''); setAddHlbOpen(true); }} icon={<Icon name="plus" size={18} />}>Add folder</Button>
                    </div>
                  ) : visibleRows.length === 0 ? (
                    <p className="rounded-[var(--radius-md)] bg-[var(--color-surface-2)] p-4 text-sm text-[var(--color-ink-secondary)]">No folder matches “{searchQuery}”.</p>
                  ) : (
                    visibleRows.map(row => (
                      <HlbCard
                        key={row.hlb}
                        row={row}
                        highlighted={row.hlb === normalizeHlb(selectedHlb)}
                        onMap={() => openMap(row)}
                        onFamilies={() => openFamilies(row.hlb)}
                      />
                    ))
                  )}
                </div>

                {draftsWithoutHlb > 0 && (
                  <button type="button" onClick={() => setHlbCleanupOpen(true)} className="mt-4 text-sm font-semibold text-[var(--color-ink-secondary)] underline underline-offset-4">
                    {draftsWithoutHlb} map draft{draftsWithoutHlb === 1 ? '' : 's'} without a number
                  </button>
                )}
              </>
            )}
          </main>
        </div>
      )}

      {/* Add folder (stored under its HLB key) */}
      <Sheet open={addHlbOpen} onClose={() => setAddHlbOpen(false)} title="Add folder" maxWidth="sm">
        <div className="space-y-4">
          {atHlbLimit ? (
            <p className="rounded-[var(--radius-md)] bg-amber-50 p-3 text-sm leading-relaxed text-amber-900">
              You already have {ownedKeys.length} folders. Each account can have up to {MAX_HLBS_PER_ACCOUNT} folders with {sharedTrialLimit} free households total ({sharedTrialLeft} left). Open one of your folders instead.
            </p>
          ) : (
            <p className="text-sm text-[var(--color-ink-secondary)]">
              Choose any number, for example 1. If you made a map here, use its HLB number to keep both together. You can add {MAX_HLBS_PER_ACCOUNT - ownedKeys.length} more.
            </p>
          )}
          <input
            value={addHlbInput}
            onChange={event => { setAddHlbInput(event.target.value); setAddHlbError(''); }}
            onKeyDown={event => { if (event.key === 'Enter') submitAddHlb(); }}
            placeholder="e.g. 1"
            inputMode="numeric"
            autoFocus
            className="phase2-field min-h-14 w-full rounded-[var(--radius-md)] border bg-[var(--color-surface)] px-4 text-center text-2xl font-bold tracking-widest outline-none focus:ring-2 focus:ring-[var(--color-accent)]"
          />
          {addHlbError && <p className="text-sm font-semibold text-[var(--color-danger)]">{addHlbError}</p>}
          <Button fullWidth size="lg" onClick={submitAddHlb}>Add folder</Button>
        </div>
      </Sheet>

      {/* How to make a map for an HLB that has none yet */}
      <Sheet open={Boolean(mapChooserHlb)} onClose={() => setMapChooserHlb(null)} title={`Make map · Folder ${mapChooserHlb || ''}`} maxWidth="sm">
        {mapChooserHlb && (
          <div className="space-y-2.5">
            <ChoiceButton icon="map" title="Draw on the map" detail="Recommended · नक्शे पर बनाएं" onClick={() => startNewMap(mapChooserHlb, 'draw')} primary />
            <ChoiceButton icon="file" title="From GeoPDF" detail="Upload the official map PDF" onClick={() => startNewMap(mapChooserHlb, 'geopdf')} />
            <ChoiceButton icon="cards" title="Block map" detail="Draw blocks by hand · ब्लॉक नक्शा" onClick={() => startNewMap(mapChooserHlb, 'block')} />
            <ChoiceButton icon="users" title="Walk with GPS" detail="Field survey · फील्ड सर्वे" onClick={() => startNewMap(mapChooserHlb, 'walk')} />
          </div>
        )}
      </Sheet>

      <GeoPdfMapSheet
        open={Boolean(geoPdfHlb)}
        hlb={geoPdfHlb || ''}
        onClose={() => setGeoPdfHlb(null)}
        onExtracted={initialData => {
          setGeoPdfHlb(null);
          if (onNewProject) onNewProject(initialData);
          else navigate('/app');
        }}
      />

      {/* Account, help & backup */}
      <Sheet open={accountOpen} onClose={() => setAccountOpen(false)} title="Account" maxWidth="sm" className="phase2-sheet" panelClassName="phase2-sheet-panel" closeIcon={<Icon name="close" size={18} />}>
        <div className="space-y-2">
          <div className="mb-3 flex items-center gap-3 rounded-[var(--radius-lg)] bg-[var(--color-surface-2)] p-3">
            <Avatar name={displayName || 'You'} large />
            <div className="min-w-0">
              <p className="truncate text-base font-bold">{displayName || 'You'}</p>
              <p className="truncate text-sm text-[var(--color-ink-secondary)]">{user?.email}</p>
            </div>
          </div>
          <MenuRow icon="edit" label="Edit profile" onClick={() => { setAccountOpen(false); setProfileEditorOpen(true); }} />
          <MenuRow icon="lock" label="Safety & backup" detail="Locked automatically" onClick={openBackup} />
          <MenuRow icon="plan" label="Free households & scan packs" onClick={() => { setAccountOpen(false); setPlanOpen(true); }} />
          {(hlbRegistry.reviewQueue.length > 0 || hlbRegistry.hiddenGroups.length > 0) && (
            <MenuRow icon="map" label="Old map copies" onClick={() => { setAccountOpen(false); setHlbCleanupOpen(true); }} />
          )}
          {onDemoMap && <MenuRow icon="sparkles" label="Learn with a demo map" onClick={() => { setAccountOpen(false); onDemoMap(); }} />}
          <div className="rounded-[var(--radius-lg)] border border-[var(--color-hairline)] p-3">
            <p className="text-sm font-bold">Need help? · सहायता</p>
            <div className="mt-2 flex flex-wrap gap-2">
              {HELP_PHONES.map(phone => (
                <a key={phone} href={`tel:${phone}`} className="inline-flex min-h-11 items-center gap-2 rounded-full bg-[var(--color-accent-tint)] px-4 text-sm font-bold text-[var(--color-accent)]">
                  <Icon name="phone" size={16} /> {phone}
                </a>
              ))}
            </div>
          </div>
          <button type="button" onClick={() => void signOut()} className="mt-2 min-h-11 w-full rounded-[var(--radius-md)] text-sm font-bold text-[var(--color-danger)] hover:bg-rose-50">
            Sign out
          </button>
        </div>
      </Sheet>

      <HlbCleanupSheet
        open={hlbCleanupOpen}
        registry={hlbRegistry}
        onClose={() => setHlbCleanupOpen(false)}
        onKeepGroup={handleKeepHlbGroup}
        onSetGroupStatus={handleSetHlbGroupStatus}
        onOpenInPhaseTwo={(hlbKey) => { setHlbCleanupOpen(false); openFamilies(hlbKey); }}
      />
      <VaultSheet
        open={vaultOpen}
        status={vaultStatus}
        hlb={activeHlb}
        userEmail={user?.email}
        isSignedIn={Boolean(user?.id)}
        hasLegacyPlaintext={hasLegacyPlaintext}
        hasCloudVault={hasCloudVault}
        lastCloudSyncAt={lastCloudSyncAt}
        generatedRecoveryKey={generatedRecoveryKey}
        retentionDays={vaultRetentionDays}
        consentActive={consentGiven}
        busy={vaultBusy}
        error={vaultError}
        notice={vaultNotice}
        hasBackupPassphrase={hasBackupPassphrase}
        hasRecoveryKey={hasRecoveryKey}
        onAddBackupPassphrase={handleAddBackupPassphrase}
        onClose={() => { setVaultOpen(false); if (vaultStatus !== 'unlocked') pendingOpenRef.current = null; }}
        onAcknowledgeRecoveryKey={handleAcknowledgeRecoveryKey}
        onCreateVault={handleCreateVault}
        onUnlockVault={handleUnlockVault}
        onRecoverVault={handleRecoverVault}
        onRotatePassphrase={handleRotatePassphrase}
        onSyncToCloud={handleSyncToCloud}
        onPullFromCloud={handlePullFromCloud}
        onRestoreBackupFile={handleRestoreBackupFile}
        onLockVault={handleLockVault}
        onExportEncryptedBackup={exportBackup}
        onExportEncryptedZip={exportHlbZip}
        onOpenHlbWipe={() => { setHlbWipeError(''); setHlbWipeOpen(true); }}
        onPurgeExpired={handlePurgeExpired}
        onRevokeConsent={handleRevokeConsent}
        onResetVault={handleResetVault}
      />
      <HlbWipeSheet
        open={hlbWipeOpen}
        hlb={activeHlb}
        householdCount={phaseState.families.filter(f => normalizeHlb(f.hlb) === normalizeHlb(activeHlb)).length}
        memberCount={memberCount}
        documentCount={phaseState.families
          .filter(f => normalizeHlb(f.hlb) === normalizeHlb(activeHlb))
          .reduce((sum, f) => sum + f.documents.length, 0)}
        isSignedIn={Boolean(user?.id)}
        busy={hlbWipeBusy}
        error={hlbWipeError}
        onClose={() => setHlbWipeOpen(false)}
        onExportZipFirst={hasBackupPassphrase ? exportHlbZip : undefined}
        onConfirmWipe={handleConfirmWipeHlb}
      />
      <PlanSheet
        open={planOpen}
        hlb={activeHlb}
        entitlement={entitlement}
        accountTrialUsed={sharedTrialUsed}
        accountTrialLimit={sharedTrialLimit}
        plan={plan}
        isSignedIn={Boolean(user?.id)}
        paying={paying}
        verifying={verifyingPayment}
        pendingOrderId={pendingOrderId}
        signInHref={signInHref}
        message={paymentMessage}
        onClose={() => setPlanOpen(false)}
        onStartTrial={startTrial}
        onPay={handlePay}
        onRetryVerify={pendingOrderId ? () => void verifyPaymentOrder({ orderId: pendingOrderId }) : undefined}
      />
      {profileEditorOpen && <ProfileScreen
        user={user}
        userProfile={userProfile}
        onClose={() => setProfileEditorOpen(false)}
        onSaved={profile => onProfileUpdated?.(profile)}
      />}
    </>
  );
}

function HlbCard({ row, highlighted, onMap, onFamilies }: { row: HlbRow; highlighted: boolean; onMap: () => void; onFamilies: () => void }) {
  const familyLabel = row.families === 0 ? 'No families yet' : `${row.families} famil${row.families === 1 ? 'y' : 'ies'} saved`;
  const creditLabel = row.paidLeft > 0 ? `${row.paidLeft} paid left` : `${row.freeLeft} free left`;
  return (
    <article className={`rounded-[var(--radius-xl)] border bg-[var(--color-surface)] p-4 shadow-sm ${highlighted ? 'border-[var(--color-accent)]' : 'border-[var(--color-hairline)]'}`}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-2xl font-black tracking-tight">Folder {row.hlb}</p>
          {(row.title || row.location) && (
            <p className="mt-0.5 truncate text-sm text-[var(--color-ink-secondary)]">{[row.title, row.location].filter(Boolean).join(' · ')}</p>
          )}
        </div>
        {row.isAssigned && <span className="shrink-0 rounded-full bg-[var(--color-surface-2)] px-2.5 py-1 text-xs font-bold text-[var(--color-ink-secondary)]">Assigned</span>}
      </div>
      <div className="mt-4 grid grid-cols-2 gap-2.5">
        <button type="button" onClick={onMap} className="flex min-h-[72px] flex-col items-start justify-center rounded-[var(--radius-lg)] bg-[var(--color-surface-2)] px-3.5 py-3 text-left transition-colors hover:bg-[var(--color-accent-tint)]">
          <span className="flex items-center gap-2 text-[15px] font-bold"><Icon name="map" size={18} className="text-[var(--color-accent)]" /> Map · नक्शा</span>
          <span className={`mt-1 text-xs font-semibold ${row.mapDone ? 'text-emerald-700' : 'text-[var(--color-ink-secondary)]'}`}>{row.mapDone ? '✓ ' : ''}{row.hasMap ? row.mapLabel : 'Make the map'}</span>
        </button>
        <button type="button" onClick={onFamilies} className="flex min-h-[72px] flex-col items-start justify-center rounded-[var(--radius-lg)] bg-[var(--color-accent)] px-3.5 py-3 text-left text-white transition-opacity hover:opacity-90">
          <span className="flex items-center gap-2 text-[15px] font-bold"><Icon name="users" size={18} /> Families · परिवार</span>
          <span className="mt-1 text-xs font-semibold text-white/85">{familyLabel} · {creditLabel}</span>
        </button>
      </div>
    </article>
  );
}

function ChoiceButton({ icon, title, detail, onClick, primary = false }: { icon: IconName; title: string; detail: string; onClick: () => void; primary?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex min-h-16 w-full items-center gap-3 rounded-[var(--radius-lg)] border px-4 py-3 text-left transition-colors ${primary ? 'border-[var(--color-accent)] bg-[var(--color-accent-tint)]' : 'border-[var(--color-hairline)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-2)]'}`}
    >
      <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full ${primary ? 'bg-[var(--color-accent)] text-white' : 'bg-[var(--color-surface-2)] text-[var(--color-accent)]'}`}><Icon name={icon} size={19} /></span>
      <span className="min-w-0">
        <span className="block text-[15px] font-bold">{title}</span>
        <span className="block text-sm text-[var(--color-ink-secondary)]">{detail}</span>
      </span>
    </button>
  );
}

function MenuRow({ icon, label, detail, onClick }: { icon: IconName; label: string; detail?: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="flex min-h-12 w-full items-center gap-3 rounded-[var(--radius-md)] px-2 py-2 text-left hover:bg-[var(--color-surface-2)]">
      <Icon name={icon} size={19} className="shrink-0 text-[var(--color-accent)]" />
      <span className="min-w-0 flex-1">
        <span className="block text-[15px] font-semibold">{label}</span>
        {detail && <span className="block text-xs text-[var(--color-ink-tertiary)]">{detail}</span>}
      </span>
      <Icon name="chevron" size={16} className="shrink-0 text-[var(--color-ink-tertiary)]" />
    </button>
  );
}

function Avatar({ name, large = false }: { name: string; large?: boolean }) {
  const size = large ? 'h-12 w-12 text-sm' : 'h-9 w-9 text-xs';
  return <span className={`flex shrink-0 items-center justify-center rounded-full bg-[var(--color-accent-tint)] font-black text-[var(--color-accent)] ${size}`}>{initials(name)}</span>;
}

function initials(name: string): string {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]).join('').toUpperCase() || '—';
}

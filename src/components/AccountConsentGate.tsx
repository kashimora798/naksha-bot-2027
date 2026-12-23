import { useEffect, useState, type ReactNode } from 'react';
import { supabase } from '../lib/supabase';
import {
  ACCOUNT_CONSENT_ITEMS,
  ACCOUNT_CONSENT_VERSION,
  checkOrSyncAccountConsent,
  isCompleteAccountConsent,
  readCachedAccountConsent,
  recordAccountConsent,
  type AccountConsentAcknowledgements,
} from '../lib/account-consent';

interface AccountConsentGateProps {
  user: { id?: string; email?: string } | null | undefined;
  children: ReactNode;
}

const EMPTY_ACK: AccountConsentAcknowledgements = {
  arrangementOnlyNotVerification: false,
  voluntaryAndUserControlled: false,
  sensitiveIdsMaskedByDefault: false,
};

export default function AccountConsentGate({ user, children }: AccountConsentGateProps) {
  const userId = user?.id || '';
  const [status, setStatus] = useState<'checking' | 'accepted' | 'required'>(() =>
    !userId ? 'accepted' : readCachedAccountConsent(userId) ? 'accepted' : 'checking',
  );
  const [ack, setAck] = useState<AccountConsentAcknowledgements>(EMPTY_ACK);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!userId) {
      setStatus('accepted');
      return;
    }
    let cancelled = false;
    setError('');
    setAck(EMPTY_ACK);
    if (!readCachedAccountConsent(userId)) {
      setStatus('checking');
    }
    checkOrSyncAccountConsent(userId)
      .then(row => {
        if (cancelled) return;
        setStatus(row ? 'accepted' : 'required');
      })
      .catch(() => {
        if (cancelled) return;
        setStatus(readCachedAccountConsent(userId) ? 'accepted' : 'required');
      });
    return () => {
      cancelled = true;
    };
  }, [userId]);

  if (!userId || status === 'accepted') {
    return <>{children}</>;
  }

  if (status === 'checking') {
    return (
      <div className="min-h-screen bg-slate-50 flex flex-col items-center justify-center p-6">
        <div className="w-12 h-12 rounded-2xl bg-orange-100 flex items-center justify-center text-xl mb-3">🛡️</div>
        <p className="text-sm font-bold text-slate-600">Verifying privacy &amp; consent settings…</p>
      </div>
    );
  }

  const allChecked = isCompleteAccountConsent(ack);

  const handleAccept = async () => {
    if (!allChecked) return;
    setSaving(true);
    setError('');
    try {
      await recordAccountConsent(userId, ack);
      setStatus('accepted');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not record consent. Please try again.');
    } finally {
      setSaving(false);
    }
  };

  const handleSignOut = async () => {
    await supabase.auth.signOut();
    window.location.href = '/';
  };

  return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4 sm:p-6">
      <div className="w-full max-w-xl rounded-3xl border border-slate-200 bg-white p-6 sm:p-8 shadow-xl space-y-5">
        <div className="flex items-start gap-3">
          <img src="/logo.png" alt="NakshaBot" className="h-10 w-10 shrink-0 object-contain" />
          <div>
            <h1 className="text-xl font-black text-slate-900">
              Before you start · शुरू करने से पहले
            </h1>
            <p className="mt-1 text-sm leading-relaxed text-slate-600">
              Tick all three once. Safeguards then stay on for <span className="font-semibold text-slate-800">{user?.email || 'your account'}</span>.
            </p>
            <span className="sr-only">{ACCOUNT_CONSENT_VERSION}</span>
          </div>
        </div>

        <div className="space-y-3">
          {ACCOUNT_CONSENT_ITEMS.map(item => (
            <label
              key={item.key}
              className="flex items-start gap-3 rounded-2xl border border-slate-200 bg-slate-50/70 p-3.5 cursor-pointer hover:border-orange-300 transition-colors"
            >
              <input
                type="checkbox"
                checked={ack[item.key]}
                onChange={e => setAck(prev => ({ ...prev, [item.key]: e.target.checked }))}
                className="mt-1 h-5 w-5 shrink-0 rounded border-slate-300 text-orange-600 focus:ring-orange-500"
              />
              <span className="text-sm leading-relaxed text-slate-700">
                <strong className="block text-[15px] text-slate-900">{item.title}</strong>
                {item.detail}
              </span>
            </label>
          ))}
        </div>

        {error && (
          <p role="alert" className="rounded-xl bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-700">
            {error}
          </p>
        )}

        <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-between gap-2.5 pt-2">
          <button
            type="button"
            onClick={() => void handleSignOut()}
            disabled={saving}
            className="rounded-xl border border-slate-200 px-4 py-2.5 text-xs font-bold text-slate-600 hover:bg-slate-50 transition-colors"
          >
            Sign out
          </button>
          <button
            type="button"
            onClick={() => void handleAccept()}
            disabled={!allChecked || saving}
            className="rounded-xl bg-slate-900 px-5 py-2.5 text-xs font-bold text-white shadow-sm hover:bg-slate-800 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
          >
            {saving ? 'Saving…' : 'Agree & start'}
          </button>
        </div>
      </div>
    </div>
  );
}

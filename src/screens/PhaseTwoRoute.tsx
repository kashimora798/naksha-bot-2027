import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import AccountConsentGate from '../components/AccountConsentGate';
import PhaseTwoDashboard from './PhaseTwoDashboard';

/** The standalone preview route uses the same Supabase auth session as /app. */
export default function PhaseTwoRoute() {
  const navigate = useNavigate();
  const [user, setUser] = useState<any>(null);
  const [userProfile, setUserProfile] = useState<any>(null);

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setUser(data.session?.user || null));
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      setUser(session?.user || null);
    });
    return () => subscription.unsubscribe();
  }, []);

  useEffect(() => {
    if (!user?.id) {
      setUserProfile(null);
      return;
    }
    let cancelled = false;
    supabase.from('user_profiles').select('*').eq('id', user.id).maybeSingle().then(({ data }) => {
      if (!cancelled) setUserProfile(data);
    });
    return () => { cancelled = true; };
  }, [user?.id]);

  return (
    <AccountConsentGate user={user}>
      <PhaseTwoDashboard
        user={user}
        userProfile={userProfile}
        onProfileUpdated={setUserProfile}
        onSwitchPhase={() => {
          try {
            localStorage.setItem('nakshabot_dashboard_view', 'phase1');
          } catch {
            // ignore storage errors
          }
          navigate('/app');
        }}
      />
    </AccountConsentGate>
  );
}

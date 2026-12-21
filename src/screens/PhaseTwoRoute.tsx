import { useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import PhaseTwoDashboard from './PhaseTwoDashboard';

/** The standalone preview route uses the same Supabase auth session as /app. */
export default function PhaseTwoRoute() {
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

  return <PhaseTwoDashboard
    user={user}
    userProfile={userProfile}
    onProfileUpdated={setUserProfile}
  />;
}

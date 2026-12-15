import { useEffect, useState } from 'react';
import { Redirect } from 'expo-router';
import { useAuth } from '@/lib/auth';
import { reportPasswordChangeRequired } from '@/lib/api';
import { getCredentialStep, getEmcrAccount } from '@/lib/emcr';
import { getWelcomeSeen } from '@/lib/storage';
import { LoadingView } from '@/components/ui';

/**
 * Root routing: signed in → patient tabs (or first /create-password while the clinic's temporary
 * password hasn't been replaced); first launch → welcome; otherwise sign-in.
 */
export default function Index() {
  const { signedIn, loading } = useAuth();
  const [welcomeSeen, setWelcomeSeen] = useState<boolean | null>(null);

  useEffect(() => {
    getWelcomeSeen()
      .then(setWelcomeSeen)
      .catch(() => setWelcomeSeen(true));
  }, []);

  // Opened on a stored session: an account still on the clinic's temporary password must choose
  // its own first. Asked behind the first screen, so a weak signal doesn't hold the launch; the
  // root layout then opens /create-password. Offline or an error: fail open (the server still
  // refuses data until then, and the api layer opens /create-password when it does).
  useEffect(() => {
    if (!signedIn || getCredentialStep()) return;
    getEmcrAccount()
      .then((account) => {
        if (account?.mustChangePassword) reportPasswordChangeRequired();
      })
      .catch(() => {});
  }, [signedIn]);

  if (loading) return <LoadingView />;
  if (signedIn) return <Redirect href={getCredentialStep() ? '/create-password' : '/patient/home'} />;
  if (welcomeSeen === null) return <LoadingView />;
  return <Redirect href={welcomeSeen ? '/login' : '/welcome'} />;
}

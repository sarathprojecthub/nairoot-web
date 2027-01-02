'use client';

import { useEffect, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { useCurrentUser } from '@/hooks/useCurrentUser';

function FullScreenSpinner() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-stone-50">
      <span className="h-6 w-6 animate-spin rounded-full border-2 border-stone-300 border-t-stone-700" />
    </div>
  );
}

// Production access gate. Signed-out visitors go to /login. When `requireOnboarded`
// (default), members without a completed profile go to /onboarding. No anonymous
// sessions exist, so app pages only ever render for a real, signed-in member.
export function RequireAuth({
  children,
  requireOnboarded = true,
  enforceAccountStep = true,
}: {
  children: ReactNode;
  requireOnboarded?: boolean;
  /** Send members who still owe a contact number or the current policy acceptance to that step first (off only on those step pages). */
  enforceAccountStep?: boolean;
}) {
  const router = useRouter();
  const { uid, isOnboarded, loading, accountStep } = useCurrentUser();
  const pendingStep = enforceAccountStep ? accountStep : null;

  useEffect(() => {
    if (loading) return;
    if (!uid) router.replace('/login');
    else if (pendingStep) router.replace(`/${pendingStep}`);
    else if (requireOnboarded && !isOnboarded) router.replace('/onboarding');
  }, [loading, uid, isOnboarded, requireOnboarded, pendingStep, router]);

  if (loading || !uid || pendingStep) return <FullScreenSpinner />;
  if (requireOnboarded && !isOnboarded) return <FullScreenSpinner />;
  return <>{children}</>;
}

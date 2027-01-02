'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AccountStepCard } from '@/components/AccountStepCard';
import { ConsentNotice } from '@/components/ConsentNotice';
import { RequireAuth } from '@/components/RequireAuth';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { logout } from '@/lib/auth';
import { COMMUNITY_GUIDELINES_URL, POLICY_VERSION, PRIVACY_URL, TERMS_URL } from '@/lib/policyLinks';
import { acceptPolicies } from '@/lib/user';

// Blocking step for members whose stored policy version is missing or older than POLICY_VERSION (legacy members and anyone re-gated after a
// policy change, or who signed up with Google). Mirrors Android's accept-policies screen. RequireAuth sends members here and back out again.
export default function AcceptPoliciesPage() {
  return (
    <RequireAuth requireOnboarded={false} enforceAccountStep={false}>
      <AcceptPolicies />
    </RequireAuth>
  );
}

function AcceptPolicies() {
  const router = useRouter();
  const { uid, isOnboarded, accountStep, loading } = useCurrentUser();
  const [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  // Once the step is satisfied (or another one is now due) move on.
  // (Wait for this page's own read of the member's record first: until then the step is unknown, not finished.)
  useEffect(() => {
    if (loading) return;
    if (accountStep === 'complete-account') router.replace('/complete-account');
    else if (accountStep === null && uid) router.replace(isOnboarded ? '/discover' : '/onboarding');
  }, [loading, accountStep, uid, isOnboarded, router]);

  async function accept() {
    if (!accepted || busy || !uid) return;
    setBusy(true);
    setError('');
    try {
      await acceptPolicies(uid, POLICY_VERSION);
    } catch {
      setError('Could not save your acceptance. Please try again.');
      setBusy(false);
    }
  }

  const link = 'font-semibold text-maroon hover:underline';
  return (
    <AccountStepCard title="Updated policies" subtitle="Review our Terms of Use, Community Guidelines and Privacy Policy before continuing.">
      <ul className="mb-4 divide-y divide-line rounded-xl border border-line bg-ivory text-sm">
        <li><Link className={`${link} block px-4 py-3`} href={TERMS_URL} target="_blank">Terms of Use</Link></li>
        <li><Link className={`${link} block px-4 py-3`} href={COMMUNITY_GUIDELINES_URL} target="_blank">Community Guidelines</Link></li>
        <li><Link className={`${link} block px-4 py-3`} href={PRIVACY_URL} target="_blank">Privacy Policy</Link></li>
      </ul>
      <ConsentNotice />
      <label className="mt-4 flex items-start gap-2.5 text-xs leading-relaxed text-ink/75">
        <input type="checkbox" checked={accepted} onChange={e => setAccepted(e.target.checked)} className="mt-0.5 h-4 w-4 shrink-0 accent-maroon" />
        <span>I agree to the Terms of Use and Community Guidelines and acknowledge the Privacy Policy.</span>
      </label>
      {error && <p className="mt-3 text-center text-sm text-red-600" role="alert">{error}</p>}
      <button
        type="button" onClick={accept} disabled={!accepted || busy}
        className="mt-5 flex w-full items-center justify-center gap-2 rounded-full bg-maroon px-6 py-3.5 text-sm font-semibold text-cream shadow-soft transition hover:bg-maroon-deep disabled:cursor-not-allowed disabled:opacity-50"
      >
        {busy && <span className="h-4 w-4 animate-spin rounded-full border-2 border-cream/40 border-t-cream" />}
        Continue
      </button>
      <button type="button" onClick={() => { void logout(); }} className="mt-4 block w-full text-center text-xs font-semibold text-muted hover:text-ink">Sign out</button>
    </AccountStepCard>
  );
}

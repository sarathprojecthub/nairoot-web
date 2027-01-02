'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { AccountStepCard } from '@/components/AccountStepCard';
import { RequireAuth } from '@/components/RequireAuth';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { logout } from '@/lib/auth';
import { memberRequest } from '@/lib/memberApi';
import { INVALID_PHONE_ERROR_CODE, INVALID_PHONE_MESSAGE, normalizeIndianPhone } from '@/lib/phoneIndex';

// Contact-number step for Google sign-ups (and any new account without a number). Mirrors Android's complete-account screen.
// The number is stored as an unverified contact detail; it is never treated as proof of identity or account ownership.
export default function CompleteAccountPage() {
  return (
    <RequireAuth requireOnboarded={false} enforceAccountStep={false}>
      <CompleteAccount />
    </RequireAuth>
  );
}

function CompleteAccount() {
  const router = useRouter();
  const { uid, accountStep, loading } = useCurrentUser();
  const [phone, setPhone] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  // Wait for this page's own read of the member's record: until it loads the step is unknown, not finished.
  useEffect(() => {
    if (loading || !uid) return;
    if (accountStep === 'accept-policies') router.replace('/accept-policies');
    else if (accountStep === null) router.replace('/onboarding');
  }, [loading, uid, accountStep, router]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const normalized = normalizeIndianPhone(phone);
      await memberRequest('contact', JSON.stringify({ phone: normalized.phone }));
    } catch (e) {
      setError((e as { code?: string })?.code === INVALID_PHONE_ERROR_CODE ? INVALID_PHONE_MESSAGE : e instanceof Error ? e.message : 'Could not save your number.');
      setBusy(false);
    }
  }

  return (
    <AccountStepCard title="One more step" subtitle="Add a mobile number so we can reach you about your account.">
      <form onSubmit={submit} noValidate>
        <label htmlFor="contact-phone" className="mb-1.5 block text-sm font-medium text-ink/80">Mobile number</label>
        <div className="flex items-center gap-2.5 rounded-xl border border-line-strong bg-cream px-3.5 py-3 focus-within:border-gold focus-within:ring-2 focus-within:ring-gold/20">
          <span className="text-sm text-muted">+91</span>
          <input
            id="contact-phone" value={phone} inputMode="numeric" autoComplete="tel-national" placeholder="10-digit mobile number" maxLength={14}
            onChange={e => setPhone(e.target.value)} className="w-full bg-transparent text-sm text-ink outline-none placeholder:text-muted/70"
          />
        </div>
        <p className="mt-1.5 text-xs leading-relaxed text-muted">It stays private and is not shown on your profile.</p>
        {error && <p className="mt-3 text-center text-sm text-red-600" role="alert">{error}</p>}
        <button
          type="submit" disabled={busy}
          className="mt-5 flex w-full items-center justify-center gap-2 rounded-full bg-maroon px-6 py-3.5 text-sm font-semibold text-cream shadow-soft transition hover:bg-maroon-deep disabled:cursor-not-allowed disabled:opacity-50"
        >
          {busy && <span className="h-4 w-4 animate-spin rounded-full border-2 border-cream/40 border-t-cream" />}
          Continue
        </button>
      </form>
      <button type="button" onClick={() => { void logout(); }} className="mt-4 block w-full text-center text-xs font-semibold text-muted hover:text-ink">Sign out</button>
    </AccountStepCard>
  );
}

'use client';

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useAuth } from '@/components/AuthProvider';
import { PrimaryButton } from '@/components/onboarding/fields';
import { addPasswordToGoogleAccount, linkGoogleAccount } from '@/lib/auth';
import {
  addPasswordErrorMessage, canAddPassword, canLinkGoogle, emailVerificationErrorMessage, googleAuthMessage, providerIdsOf, shouldOfferEmailVerification,
} from '@/lib/authProviderPolicy';
import { DELETION_NOTE_MAX, canSubmitDeletionRequest, deletionStatusCopy, type DeletionRequestStatus } from '@/lib/deletionRequestPolicy';
import { refreshEmailVerified, sendVerificationEmail } from '@/lib/emailVerification';
import { fetchMyDeletionRequestStatus, submitDataRequest, submitDeletionRequest, type DataRequestType } from '@/lib/accountRequests';
import { COMMUNITY_GUIDELINES_URL, PRIVACY_URL, TERMS_URL } from '@/lib/policyLinks';

// Account, data and privacy: the website counterpart of Android's Profile → Account screen. Same requests, same server actions, same wording.
const MESSAGE_REVIEW_DISCLOSURE =
  'Messages are not end-to-end encrypted. Authorised administrators may review messages when needed for trust and safety, support, abuse prevention, troubleshooting, or legal compliance.';
const SUPPORT_EMAIL = 'hello@thenairroot.com';

const DATA_REQUEST_COPY: Record<DataRequestType, { button: string; title: string; body: string }> = {
  access: {
    button: 'Request a copy of my data', title: 'Request a copy of my data',
    body: 'We will prepare a copy of the information we hold about you and email it to your account address within 30 days.',
  },
  correction: {
    button: 'Request a correction', title: 'Request a correction',
    body: 'Most details can be changed in Edit Profile. For anything you cannot change yourself (for example your date of birth), send this request and we will contact you at your account email within 30 days.',
  },
};

function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mb-6 rounded-2xl border border-line-strong bg-ivory-deep p-4 sm:p-5">
      <h2 className="font-serif text-lg font-semibold text-charcoal">{title}</h2>
      <div className="mt-3 space-y-3 text-sm text-ink/80">{children}</div>
    </section>
  );
}
const quietButton = 'rounded-full border border-line-strong bg-cream px-4 py-2 text-sm font-semibold text-maroon transition hover:border-gold/60 disabled:cursor-not-allowed disabled:opacity-50';

export default function AccountPage() {
  const { user } = useAuth();
  const providerIds = providerIdsOf(user);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [checkedVerified, setVerified] = useState(false);
  const verified = checkedVerified || Boolean(user?.emailVerified);
  const [pendingData, setPendingData] = useState<DataRequestType | null>(null);
  const [status, setStatus] = useState<DeletionRequestStatus | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const [reason, setReason] = useState('');
  const [deleteError, setDeleteError] = useState('');

  useEffect(() => {
    if (!user) return;
    let active = true;
    fetchMyDeletionRequestStatus(user.uid).then(value => { if (active) setStatus(value); }).catch(() => {});
    return () => { active = false; };
  }, [user]);

  const run = useCallback(async (name: string, task: () => Promise<void>) => {
    if (busy) return;
    setBusy(name);
    setNotice('');
    try { await task(); } finally { setBusy(null); }
  }, [busy]);

  const verifyEmail = () => run('verify', async () => {
    try { await sendVerificationEmail(); setNotice('Verification email sent. Check your inbox and spam folder.'); }
    catch (error) { setNotice(emailVerificationErrorMessage((error as { code?: string })?.code)); }
  });
  const checkVerified = () => run('check', async () => {
    try {
      const ok = await refreshEmailVerified();
      setVerified(ok);
      setNotice(ok ? 'Your email is verified.' : 'Not verified yet. Open the link in the email we sent, then try again.');
    } catch { setNotice('Could not check right now. Please try again.'); }
  });
  const connectGoogle = () => run('google', async () => {
    try {
      const result = await linkGoogleAccount();
      if (result.status === 'linked') setNotice(`Google account${result.email ? ` ${result.email}` : ''} connected. You can now sign in with Google or with your password.`);
    } catch (error) {
      const code = (error as { code?: string })?.code;
      setNotice(code === 'auth/popup-blocked' ? 'Your browser blocked the Google window. Allow pop-ups for this site and try again.' : googleAuthMessage(code, 'link'));
    }
  });
  const addPassword = () => run('password', async () => {
    try {
      const result = await addPasswordToGoogleAccount(password, confirmation);
      if (result.status === 'added') {
        setPassword(''); setConfirmation(''); setPasswordOpen(false);
        setNotice('Password added. You can now sign in with your email and password too.');
      }
    } catch (error) {
      const code = (error as { code?: string })?.code;
      setNotice(code === 'auth/weak-password' ? (error as Error).message : addPasswordErrorMessage(code));
    }
  });
  const sendDataRequest = () => run('data', async () => {
    const type = pendingData;
    if (!type) return;
    try {
      await submitDataRequest(type);
      setPendingData(null);
      setNotice(`Request received. We will reply to your account email. You can also write to ${SUPPORT_EMAIL}.`);
    } catch (error) {
      setNotice(error instanceof Error && error.message ? error.message : 'Could not send the request. Please check your connection and try again.');
    }
  });
  const requestDeletion = () => run('delete', async () => {
    if (!acknowledged || !canSubmitDeletionRequest(status)) return;
    setDeleteError('');
    try {
      await submitDeletionRequest(reason);
      setStatus('requested');
      setDeleteOpen(false);
    } catch {
      setDeleteError(`We could not send your request. Check your connection and try again, or email ${SUPPORT_EMAIL} from your registered email address.`);
    }
  });

  const copy = status ? deletionStatusCopy(status) : null;
  return (
    <div className="mx-auto max-w-2xl pb-16">
      <div className="mb-6 flex items-center justify-between gap-3">
        <h1 className="font-serif text-2xl font-semibold text-charcoal">Account, data and privacy</h1>
        <Link href="/profile" className="text-sm font-semibold text-maroon hover:underline">Back to profile</Link>
      </div>
      {notice && <p role="status" className="mb-4 rounded-xl border border-line bg-cream px-4 py-3 text-sm text-ink">{notice}</p>}

      <Card title="Sign-in and email">
        <p>Signed in as <span className="font-semibold text-ink">{user?.email ?? 'your account'}</span>.</p>
        {user && shouldOfferEmailVerification({ providerIds, emailVerified: verified }) && (
          <div className="space-y-2">
            <p>Your email is not verified yet. Verify it to send introductions, accept them and message.</p>
            <div className="flex flex-wrap gap-2">
              <button type="button" className={quietButton} disabled={busy !== null} onClick={verifyEmail}>Send verification email</button>
              <button type="button" className={quietButton} disabled={busy !== null} onClick={checkVerified}>I’ve verified</button>
            </div>
          </div>
        )}
        {canLinkGoogle(providerIds) && (
          <div className="space-y-1.5">
            <p>Connect Google so you can sign in either way. It stays the same account; nothing is merged.</p>
            <button type="button" className={quietButton} disabled={busy !== null} onClick={connectGoogle}>Connect Google</button>
          </div>
        )}
        {canAddPassword(providerIds) && (
          <div className="space-y-2">
            <p>You sign in with Google. You can also add a password to use with your email.</p>
            {!passwordOpen
              ? <button type="button" className={quietButton} onClick={() => setPasswordOpen(true)}>Add a password</button>
              : (
                <div className="space-y-2">
                  <input type="password" autoComplete="new-password" value={password} onChange={e => setPassword(e.target.value)} placeholder="New password (8+ characters)" aria-label="New password"
                    className="w-full rounded-xl border border-line-strong bg-cream px-3.5 py-3 text-sm outline-none focus:border-gold focus:ring-2 focus:ring-gold/20" />
                  <input type="password" autoComplete="new-password" value={confirmation} onChange={e => setConfirmation(e.target.value)} placeholder="Repeat the password" aria-label="Repeat the password"
                    className="w-full rounded-xl border border-line-strong bg-cream px-3.5 py-3 text-sm outline-none focus:border-gold focus:ring-2 focus:ring-gold/20" />
                  <p className="text-xs text-muted">You will be asked to confirm your Google account again.</p>
                  <div className="w-48"><PrimaryButton onClick={addPassword} loading={busy === 'password'} disabled={!password || !confirmation}>Save password</PrimaryButton></div>
                </div>
              )}
          </div>
        )}
      </Card>

      <Card title="Your data">
        <p>You can ask for a copy of your data or a correction at any time. We reply within 30 days.</p>
        <div className="flex flex-wrap gap-2">
          {(['access', 'correction'] as const).map(type => (
            <button key={type} type="button" className={quietButton} disabled={busy !== null} onClick={() => setPendingData(pendingData === type ? null : type)}>
              {DATA_REQUEST_COPY[type].button}
            </button>
          ))}
        </div>
        {pendingData && (
          <div className="rounded-xl border border-line bg-cream p-3">
            <p className="font-semibold text-ink">{DATA_REQUEST_COPY[pendingData].title}</p>
            <p className="mt-1 text-muted">{DATA_REQUEST_COPY[pendingData].body}</p>
            <div className="mt-3 flex gap-2">
              <button type="button" className={quietButton} disabled={busy !== null} onClick={sendDataRequest}>Send request</button>
              <button type="button" className="px-3 py-2 text-sm font-semibold text-muted hover:text-ink" onClick={() => setPendingData(null)}>Cancel</button>
            </div>
          </div>
        )}
        <p className="text-xs text-muted">
          <Link className="font-semibold text-maroon hover:underline" href={PRIVACY_URL}>Privacy Policy</Link>{' · '}
          <Link className="font-semibold text-maroon hover:underline" href={TERMS_URL}>Terms of Use</Link>{' · '}
          <Link className="font-semibold text-maroon hover:underline" href={COMMUNITY_GUIDELINES_URL}>Community Guidelines</Link>
        </p>
      </Card>

      <Card title="Danger zone">
        {copy && (
          <div className="rounded-xl border border-line bg-cream p-3">
            <p className="font-semibold text-ink">{copy.title}</p>
            <p className="mt-1 text-muted">{copy.body}</p>
          </div>
        )}
        <p>Request deletion of your account and data from here. We check each request and complete it within 7 days.</p>
        {canSubmitDeletionRequest(status) && !deleteOpen && (
          <button type="button" className="rounded-full border border-red-300 bg-cream px-4 py-2 text-sm font-semibold text-red-700 hover:bg-red-50" onClick={() => { setDeleteOpen(true); setAcknowledged(false); setReason(''); setDeleteError(''); }}>
            Request account deletion
          </button>
        )}
        {deleteOpen && (
          <div className="space-y-3 rounded-xl border border-red-200 bg-cream p-4">
            <p className="font-semibold text-ink">Request account deletion?</p>
            <p>Your request is sent securely to The Nair Root team. Your profile is hidden from Discover straight away, and we complete deletion within 7 days. We may email you to confirm the request is yours.</p>
            <p>Deletion removes your account, sign-in details, mobile number, profile, photos and the text of messages you sent. Conversations are anonymised for the other member. Safety reports, moderation records and audit logs may be kept where needed for safety or legal reasons.</p>
            <p>Deletion cannot be undone. Once your request is received you will be signed out.</p>
            <p className="text-xs text-muted">{MESSAGE_REVIEW_DISCLOSURE}</p>
            <textarea value={reason} onChange={e => setReason(e.target.value.slice(0, DELETION_NOTE_MAX))} rows={3} maxLength={DELETION_NOTE_MAX} placeholder="Optional reason or note" aria-label="Optional reason or note"
              className="w-full rounded-xl border border-line-strong bg-ivory px-3.5 py-3 text-sm outline-none focus:border-gold focus:ring-2 focus:ring-gold/20" />
            <label className="flex items-start gap-2.5 text-xs leading-relaxed text-ink/75">
              <input type="checkbox" checked={acknowledged} onChange={e => setAcknowledged(e.target.checked)} className="mt-0.5 h-4 w-4 shrink-0 accent-maroon" />
              <span>I understand my account and data will be permanently deleted once the request is processed.</span>
            </label>
            {deleteError && <p role="alert" className="text-sm text-red-600">{deleteError}</p>}
            <div className="flex gap-2">
              <button type="button" disabled={!acknowledged || busy !== null} onClick={requestDeletion}
                className="rounded-full bg-red-700 px-5 py-2 text-sm font-semibold text-cream disabled:cursor-not-allowed disabled:opacity-50">
                {busy === 'delete' ? 'Sending…' : 'Send deletion request'}
              </button>
              <button type="button" className="px-3 py-2 text-sm font-semibold text-muted hover:text-ink" onClick={() => setDeleteOpen(false)}>Cancel</button>
            </div>
          </div>
        )}
        <div className="rounded-xl border border-line bg-cream p-3 text-xs leading-relaxed text-muted">
          <p className="font-semibold text-ink">What is deleted</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-4">
            <li>Your account, sign-in details (email, password, linked Google sign-in) and mobile number</li>
            <li>Your profile, photos, preferences and onboarding details</li>
            <li>Interests, matches, notifications, blocks and waitlist entries</li>
            <li>The text of messages you sent. Conversations are anonymised so the other member no longer sees your name or details</li>
          </ul>
          <p className="mt-2 font-semibold text-ink">What may be kept</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-4">
            <li>Safety reports, moderation decisions and appeals involving your account</li>
            <li>Admin audit logs and a minimal record that the deletion was completed</li>
            <li>Messages the other member sent in a shared conversation</li>
          </ul>
          <p className="mt-2">You can also <Link className="font-semibold text-maroon hover:underline" href="/delete-account">read how deletion requests work</Link>.</p>
        </div>
      </Card>
    </div>
  );
}

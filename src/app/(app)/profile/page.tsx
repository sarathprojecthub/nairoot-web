'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ProfilePhoto } from '@/components/ProfilePhoto';
import { memberRequest } from '@/lib/memberApi';
import { normalizeIndianPhone } from '@/lib/phoneIndex';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import {
  FieldLabel, Hint, TextField, TextArea, ChipGroup, PrimaryButton,
} from '@/components/onboarding/fields';
import { ProfileCombobox } from '@/components/onboarding/ProfileCombobox';
import {
  EDUCATION_OPTIONS, MARITAL_OPTIONS, INCOME_OPTIONS, STATE_OPTIONS,
  CITY_OPTIONS_BY_STATE, MAX_PHOTOS,
} from '@/lib/onboarding/options';
import {
  fetchEditableProfile, saveProfileEdits, setProfileVisibility, type LoadedProfile,
} from '@/lib/profileEdit';
import { uploadUserPhoto, isCloudinaryConfigured } from '@/lib/cloudinary';
import {
  VERIFY_EMAIL_TO_SHOW_PROFILE, confirmEmailVerification, emailVerificationErrorMessage,
  isPermissionDenied, sendVerificationEmail,
} from '@/lib/emailVerification';

const MARITAL_LABELS = MARITAL_OPTIONS.map((o) => o.label);
const maritalValue = (label: string) => MARITAL_OPTIONS.find((o) => o.label === label)?.value ?? '';

export default function ProfileEditPage() {
  const { uid, isOnboarded, loading, phone } = useCurrentUser();
  return <ProfileEdit key={uid ?? 'signed-out'} uid={uid} isOnboarded={isOnboarded} loading={loading} phone={phone} />;
}

function ProfileEdit({ uid, isOnboarded, loading, phone }: Pick<ReturnType<typeof useCurrentUser>, 'uid' | 'isOnboarded' | 'loading' | 'phone'>) {
  const router = useRouter();
  const [profile, setProfile] = useState<LoadedProfile | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  const [flash, setFlash] = useState<string | null>(null);
  const [uploadingSlot, setUploadingSlot] = useState<number | null>(null);
  const [holdBusy, setHoldBusy] = useState<'send' | 'check' | null>(null);
  const [holdNote, setHoldNote] = useState('');
  const fileRef = useRef<HTMLInputElement | null>(null);
  const targetPhotoSlot = useRef(0);

  const [dateOfBirth, setDateOfBirth] = useState('');
  const [eligibilityMessage, setEligibilityMessage] = useState('');
  const [eligibilityBusy, setEligibilityBusy] = useState(false);
  async function saveDateOfBirth() {
    if (eligibilityBusy) return;
    setEligibilityBusy(true);
    setEligibilityMessage('');
    try {
      const result = await memberRequest<{ dob: string; age: number }>('adult-profile', JSON.stringify({ dob: dateOfBirth }));
      setProfile(current => current ? { ...current, ...result } : current);
      setEligibilityMessage('Date of birth saved.');
    } catch (error) {
      setEligibilityMessage(error instanceof Error ? error.message : 'Could not save date of birth.');
    } finally {
      setEligibilityBusy(false);
    }
  }

  const [contactEdit, setContactEdit] = useState<string | null>(null);
  const [contactBusy, setContactBusy] = useState(false);
  const [contactError, setContactError] = useState('');
  const changingContact = useRef(false);
  async function saveContact() {
    if (changingContact.current) return;
    changingContact.current = true;
    setContactBusy(true);
    setContactError('');
    try {
      const { phone: value } = normalizeIndianPhone(contactEdit ?? phone ?? '');
      await memberRequest('contact', JSON.stringify({ phone: value }));
      setContactEdit(null);
      setFlash('Contact number saved.');
    } catch (error) {
      setContactError(error instanceof Error ? error.message : 'Could not save the contact number.');
    } finally {
      changingContact.current = false;
      setContactBusy(false);
    }
  }

  // Gate: must be a completed member to edit.
  useEffect(() => {
    if (loading || !uid) return;
    if (!isOnboarded) { router.replace('/onboarding'); return; }
    let active = true;
    fetchEditableProfile(uid).then(p => {
      if (!active) return;
      if (p) setProfile(p);
      else setNotFound(true);
    }).catch(() => { if (active) setLoadError(true); });
    return () => { active = false; };
  }, [loading, uid, isOnboarded, router, loadAttempt]);

  const set = useCallback(<K extends keyof LoadedProfile>(k: K, v: LoadedProfile[K]) => {
    setProfile((prev) => (prev ? { ...prev, [k]: v } : prev));
  }, []);

  // Changing state clears the city only when the current value isn't a valid
  // district for the newly selected state (same rule as onboarding) — this
  // preserves a custom/manual locality whenever it still applies.
  const setState = useCallback((state: string) => {
    setProfile((prev) => {
      if (!prev) return prev;
      const cityValid = (CITY_OPTIONS_BY_STATE[state] ?? []).some((option) => option.value === prev.city);
      return { ...prev, state, city: prev.city && !cityValid ? '' : prev.city };
    });
  }, []);

  const flashMsg = useCallback((m: string) => { setFlash(m); setTimeout(() => setFlash(null), 3000); }, []);
  const needsPrimaryPhoto = !!profile && profile.photos.length === 0;

  async function save() {
    if (!uid || !profile) return;
    setSaving(true);
    try {
      await saveProfileEdits(uid, profile);
      flashMsg('Saved');
    } catch (e) {
      flashMsg(e instanceof Error ? e.message : 'Save failed');
    } finally {
      setSaving(false);
    }
  }

  async function toggleVisibility() {
    if (!uid || !profile) return;
    const next = !profile.isVisible;
    try {
      await setProfileVisibility(uid, next);
      set('isVisible', next);
      set('discoverHold', undefined);
      flashMsg(next ? 'Profile is now visible' : 'Profile hidden from Discover');
    } catch (err) {
      if (next && isPermissionDenied(err)) setHoldNote(VERIFY_EMAIL_TO_SHOW_PROFILE);
      flashMsg(next && isPermissionDenied(err) ? 'Verify your email first' : 'Could not update visibility');
    }
  }

  async function resendVerification() {
    if (holdBusy) return;
    setHoldBusy('send');
    setHoldNote('');
    try {
      await sendVerificationEmail();
      setHoldNote('Verification email sent. Check your inbox and spam folder.');
    } catch (err) {
      setHoldNote(emailVerificationErrorMessage((err as { code?: string } | null)?.code));
    } finally {
      setHoldBusy(null);
    }
  }

  async function checkVerification() {
    if (holdBusy || !uid) return;
    setHoldBusy('check');
    setHoldNote('');
    try {
      const { verified, published } = await confirmEmailVerification(uid);
      if (published) {
        set('isVisible', true);
        set('discoverHold', undefined);
        flashMsg('Email verified. Your profile now appears in Discover.');
      } else {
        setHoldNote(verified
          ? 'Your email is verified. Use the Hidden/Visible button to appear in Discover.'
          : 'Not verified yet. Open the link in the email we sent, then try again.');
      }
    } catch {
      setHoldNote('Could not check verification status. Please try again.');
    } finally {
      setHoldBusy(null);
    }
  }

  async function addPhoto(file: File, slotIndex: number) {
    if (!uid || !profile || slotIndex >= MAX_PHOTOS || uploadingSlot !== null) return;
    const previousUrl = profile.photos[slotIndex];
    setUploadingSlot(slotIndex);
    try {
      const url = await uploadUserPhoto(file, uid);
      const next = [...profile.photos];
      next[slotIndex] = url;
      const photos = next.filter(Boolean);
      await saveProfileEdits(uid, { ...profile, photos });
      set('photos', photos);
      flashMsg(previousUrl ? 'Photo replaced' : 'Photo added');
    } catch (e) {
      flashMsg(e instanceof Error ? e.message : 'Upload failed');
    } finally {
      setUploadingSlot(null);
    }
  }

  async function removePhoto(i: number) {
    if (!uid || !profile) return;
    if (profile.photos.length <= 1) {
      flashMsg('Add a replacement before removing your only photo');
      return;
    }
    const photos = profile.photos.filter((_, idx) => idx !== i);
    try {
      await saveProfileEdits(uid, { ...profile, photos });
      set('photos', photos);
      flashMsg('Photo removed');
    } catch (e) {
      flashMsg(e instanceof Error ? e.message : 'Could not remove photo');
    }
  }

  if (loadError) return (
    <div className="mx-auto max-w-xl py-12">
      <p role="alert" className="text-sm text-ink">We could not load your profile. Check your connection and try again.</p>
      <button type="button" className="mt-3 underline" onClick={() => { setLoadError(false); setLoadAttempt(value => value + 1); }}>Retry</button>
    </div>
  );

  if (loading || (!profile && !notFound)) {
    return <div className="flex min-h-[50vh] items-center justify-center text-stone-400">Loading…</div>;
  }
  if (notFound) {
    return (
      <div className="mx-auto max-w-md py-16 text-center">
        <p className="text-stone-600">You don’t have a profile yet.</p>
        <button onClick={() => router.replace('/onboarding')} className="mt-4 rounded-full bg-maroon px-5 py-2.5 text-sm font-semibold text-cream">
          Complete onboarding
        </button>
      </div>
    );
  }
  if (!profile) return null;

  return (
    <div className="mx-auto max-w-3xl">
      <div className="mb-6 flex items-center justify-between">
        <div>
          <h1 className="font-serif text-2xl font-semibold text-charcoal">Edit profile</h1>
          <p className="text-sm text-muted">Changes appear in Discover for Android and Website users.</p>
        </div>
        <button
          onClick={toggleVisibility}
          className={`rounded-full px-4 py-2 text-sm font-semibold transition ${
            profile.isVisible ? 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100' : 'bg-ivory-deep text-ink/70 hover:bg-line-strong'
          }`}
        >
          {profile.isVisible ? '● Visible' : '○ Hidden'}
        </button>
      </div>

      {profile.discoverHold === 'email_verification' || holdNote ? (
        <section className="mb-8 rounded-2xl border border-line-strong bg-ivory-deep p-4">
          {profile.discoverHold === 'email_verification' ? (
            <>
              <p className="font-semibold text-charcoal">Verify your email to appear in Discover</p>
              <p className="mt-1 text-sm text-ink/70">
                Your profile is ready but hidden until you verify your email. Open the link we sent you, then choose “I’ve verified”.
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <button onClick={resendVerification} disabled={!!holdBusy} className="rounded-full border border-maroon px-4 py-2 text-sm font-semibold text-maroon disabled:opacity-60">
                  {holdBusy === 'send' ? 'Sending…' : 'Resend email'}
                </button>
                <button onClick={checkVerification} disabled={!!holdBusy} className="rounded-full border border-maroon px-4 py-2 text-sm font-semibold text-maroon disabled:opacity-60">
                  {holdBusy === 'check' ? 'Checking…' : 'I’ve verified'}
                </button>
              </div>
            </>
          ) : null}
          {holdNote ? <p className="mt-2 text-sm text-ink/70">{holdNote}</p> : null}
        </section>
      ) : null}

      {/* Photos */}
      <section className="mb-8">
        <FieldLabel>Photos</FieldLabel>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 sm:max-w-2xl">
          {Array.from({ length: MAX_PHOTOS }, (_, i) => {
            const url = profile.photos[i];
            const canUseSlot = i <= profile.photos.length;
            return url ? (
              <div key={i} className="relative">
                <ProfilePhoto src={url} name={i === 0 ? 'Primary profile photo' : `Photo ${i + 1}`} seed={String(i)} rounded="rounded-xl" className={`aspect-[4/5] w-full ${i === 0 ? 'ring-2 ring-gold' : ''}`} />
                {i === 0 ? (
                  <span className="absolute left-1.5 top-1.5 rounded-full bg-maroon/90 px-2 py-1 text-[10px] font-semibold text-cream">Primary</span>
                ) : (
                  <span className="absolute left-1.5 top-1.5 rounded-full bg-maroon/90 px-2 py-1 text-[10px] font-semibold text-cream">{`Photo ${i + 1}`}</span>
                )}
                <button onClick={() => removePhoto(i)} disabled={profile.photos.length <= 1} className="absolute right-1.5 top-1.5 flex h-6 w-6 items-center justify-center rounded-full bg-black/55 text-xs text-white disabled:opacity-35" aria-label={profile.photos.length <= 1 ? 'Add a replacement before removing your only photo' : `Remove photo ${i + 1}`}>x</button>
                <button onClick={() => { targetPhotoSlot.current = i; fileRef.current?.click(); }} disabled={!isCloudinaryConfigured() || uploadingSlot !== null} className="absolute inset-x-2 bottom-2 rounded-full bg-black/55 py-1.5 text-[11px] font-semibold text-white disabled:opacity-40">Replace</button>
              </div>
            ) : (
              <button
                key={i}
                onClick={() => { targetPhotoSlot.current = i; fileRef.current?.click(); }}
                disabled={!isCloudinaryConfigured() || uploadingSlot !== null || !canUseSlot}
                className="flex aspect-[4/5] flex-col items-center justify-center rounded-xl border border-dashed border-line-strong text-muted hover:border-gold/50 disabled:opacity-40"
              >
                {uploadingSlot === i ? <span className="h-5 w-5 animate-spin rounded-full border-2 border-line-strong border-t-maroon" /> : <><span className="text-2xl">+</span><span className="mt-1 text-xs font-semibold">{i === 0 ? 'Add primary photo' : `Add photo ${i + 1}`}</span>{i === 0 && needsPrimaryPhoto ? <span className="mt-1 rounded-full bg-maroon/90 px-2 py-1 text-[10px] font-semibold text-cream">Primary · Required</span> : null}</>}
              </button>
            );
          })}
        </div>
        <p className="mt-3 text-xs text-muted">Photo one is primary. Add up to four clear, recent photos.</p>
        <input ref={fileRef} type="file" accept="image/*" className="hidden"
          onChange={(e) => { const f = e.target.files?.[0]; if (f) void addPhoto(f, targetPhotoSlot.current); e.target.value = ''; }} />
        {!isCloudinaryConfigured() && <Hint>Photo upload is not configured (Cloudinary env not set).</Hint>}
      </section>

      {!profile.dob && (
        <section className="mb-6 space-y-2">
          <label htmlFor="eligibility-dob" className="block text-sm font-medium">Date of birth</label>
          <p className="text-sm text-muted">Add the profile holder’s date of birth to use matchmaking.</p>
          <input type="date" id="eligibility-dob" value={dateOfBirth} onChange={event => setDateOfBirth(event.target.value)} />
          <button type="button" className="ml-3 underline" onClick={saveDateOfBirth} disabled={eligibilityBusy || !dateOfBirth}>Save date of birth</button>
        </section>
      )}
      {eligibilityMessage && <p role="status" className="mb-3 text-sm">{eligibilityMessage}</p>}

      <section className="space-y-2">
        <label htmlFor="private-contact" className="block text-sm font-medium">Private contact number (unverified)</label>
        <input id="private-contact" type="tel" value={contactEdit ?? phone ?? ''} onChange={event => setContactEdit(event.target.value)}
          className="rounded-lg border border-line bg-cream px-3 py-2" disabled={contactBusy} />
        <button type="button" className="ml-3 text-sm text-maroon underline" disabled={contactBusy || !contactEdit?.trim()}
          onClick={saveContact}>{contactBusy ? 'Saving…' : 'Save contact number'}</button>
        {contactError && <p role="alert" className="text-sm text-red-700">{contactError}</p>}
      </section>

      {/* Fields */}
      <div className="grid grid-cols-1 gap-x-6 gap-y-6 sm:grid-cols-2">
        <div>
          <FieldLabel>Full name</FieldLabel>
          <TextField value={profile.name} onChange={(v) => set('name', v)} placeholder="Your name" />
        </div>
        <div>
          <FieldLabel>Height</FieldLabel>
          <TextField value={profile.height} onChange={(v) => set('height', v)} placeholder={`e.g. 5'6"`} />
        </div>
        <ProfileCombobox
          id="state"
          label="State / Union Territory"
          value={profile.state}
          options={STATE_OPTIONS}
          onChange={setState}
        />
        <div className="sm:col-span-2">
          <ProfileCombobox
            id="city"
            label="City / District"
            value={profile.city}
            options={CITY_OPTIONS_BY_STATE[profile.state] ?? []}
            allowManual
            onChange={(city) => set('city', city)}
          />
        </div>
        <div>
          <FieldLabel>Occupation</FieldLabel>
          <TextField value={profile.profession} onChange={(v) => set('profession', v)} placeholder="e.g. Software Engineer" />
        </div>
        <div>
          <FieldLabel>Mother tongue</FieldLabel>
          <TextField value={profile.motherTongue} onChange={(v) => set('motherTongue', v)} placeholder="e.g. Malayalam" />
        </div>
        <div className="sm:col-span-2">
          <FieldLabel>Education</FieldLabel>
          <ChipGroup options={EDUCATION_OPTIONS} value={profile.education} onChange={(v) => set('education', v)} />
        </div>
        <div className="sm:col-span-2">
          <FieldLabel>Marital status</FieldLabel>
          <ChipGroup
            options={MARITAL_LABELS}
            value={MARITAL_OPTIONS.find((o) => o.value === profile.maritalStatus)?.label ?? ''}
            onChange={(label) => set('maritalStatus', maritalValue(label))}
          />
        </div>
        <div className="sm:col-span-2">
          <FieldLabel optional>Annual income</FieldLabel>
          <ChipGroup options={INCOME_OPTIONS} value={profile.income} onChange={(v) => set('income', v)} toggleable />
        </div>
        <div className="sm:col-span-2">
          <FieldLabel>About you</FieldLabel>
          <TextArea value={profile.bio} onChange={(v) => set('bio', v)} maxLength={300} rows={5} placeholder="A few honest lines about who you are…" />
        </div>
        <div className="sm:col-span-2">
          <FieldLabel optional>Family</FieldLabel>
          <TextArea value={profile.family} onChange={(v) => set('family', v)} maxLength={280} rows={3} placeholder="A short note about your family…" />
        </div>
      </div>

      <section className="mt-10 rounded-2xl border border-line-strong bg-ivory-deep p-4">
        <h2 className="font-serif text-lg font-semibold text-charcoal">Account, data and privacy</h2>
        <p className="mt-1 text-sm text-muted">Connect Google, request a copy of your data, or request account deletion.</p>
        <Link href="/profile/account" className="mt-2 inline-block text-sm font-semibold text-maroon hover:underline">Open account settings</Link>
      </section>

      <div className="sticky bottom-0 mt-8 flex items-center gap-3 border-t border-line bg-ivory/90 py-4 backdrop-blur">
        <div className="w-40"><PrimaryButton onClick={save} loading={saving}>Save changes</PrimaryButton></div>
        {flash && <span className="text-sm text-emerald-600">{flash}</span>}
      </div>
    </div>
  );
}

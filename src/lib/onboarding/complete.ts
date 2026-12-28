import { doc, runTransaction } from 'firebase/firestore';
import { db } from '../firebase';
import { omitUndefined } from './firestore';
import { calculateProfileQuality } from './quality';
import { deleteOnboardingDraft } from './draft';
import type { OnboardingData } from './data';
import { normalizeProfilePhotosForWrite } from '../profileEdit';
import { refreshEmailVerified } from '../emailVerification';

const PROFILES = 'profiles';

// Build the "Looking for" sentence exactly as Android preview.tsx does.
function lookingForSentence(data: OnboardingData): string {
  if (data.lookingFor.gender === 'any') return 'Open to meeting anyone';
  const who = data.lookingFor.gender === 'male' ? 'A man' : 'A woman';
  const range = data.lookingFor.ageRange !== 'any'
    ? ` in the ${data.lookingFor.ageRange} age range`
    : '';
  return `${who}${range}`;
}

export async function completeProfile(uid: string, data: OnboardingData): Promise<void> {
  const emailVerified = await refreshEmailVerified().catch(() => false);
  const photoURLs = normalizeProfilePhotosForWrite(data.photos, { requirePhoto: true });

  const profileQuality = calculateProfileQuality({
    photos: photoURLs,
    bio: data.bio,
    profession: data.profession,
    education: data.education,
    city: data.city,
    height: data.height,
    familyType: data.familyType || undefined,
  });

  // Phase 1 + 2 mirror — write private user doc + public profile in parallel.
  const privateData = omitUndefined({
      name: data.name,
      dob: data.dob,
      age: data.age,
      gender: data.gender || undefined,
      city: data.city,
      state: data.state,
      profession: data.profession,
      religion: data.religion,
      bio: data.bio,
      photos: photoURLs,
      lookingFor: data.lookingFor,
      maritalStatus: data.maritalStatus || undefined,
      motherTongue: data.motherTongue,
      income: data.income,
      horoscopePreference: data.horoscopePreference || undefined,
      creatingFor: data.creatingFor || undefined,
    });
  const publicData = omitUndefined({
      name: data.name,
      dob: data.dob,
      age: data.age,
      height: data.height,
      gender: data.gender,
      city: data.city,
      state: data.state,
      profession: data.profession,
      education: data.education,
      religion: data.religion,
      bio: data.bio,
      family: data.familyDescription || data.familyType,
      lifestyle: [],
      lookingFor: lookingForSentence(data),
      photos: photoURLs,
      traits: [data.profession, data.city].filter(Boolean),
      verifiedFields: [],
      activityStatus: 'active-this-week',
      isPremium: false,
      isConcierge: false,
      // Discover requires a verified email (enforced by security rules).
      isVisible: emailVerified,
      discoverHold: emailVerified ? undefined : 'email_verification',
      profileQuality,
      maritalStatus: data.maritalStatus || undefined,
      motherTongue: data.motherTongue,
      subcaste: data.subcaste,
      star: data.star,
      horoscopePreference: data.horoscopePreference || undefined,
      employmentType: data.employmentType || undefined,
      income: data.income,
      familyType: data.familyType || undefined,
      fatherOccupation: data.fatherOccupation,
      motherOccupation: data.motherOccupation,
      brothers: data.brothers,
      sisters: data.sisters,
      prompt: data.promptQuestion
        ? { question: data.promptQuestion, answer: data.promptAnswer || '' }
        : undefined,
      creatingFor: data.creatingFor || undefined,
    });
  const userRef = doc(db, 'users', uid);
  const profileRef = doc(db, PROFILES, uid);
  await runTransaction(db, async tx => {
    const account = await tx.get(userRef);
    const existing = await tx.get(profileRef);
    if (!account.exists()) throw new Error('Sign in again to finish setting up your account.');
    if (account.data()?.isOnboarded && existing.exists()) return;
    const now = Date.now();
    if (existing.exists()) {
      const editable: Record<string, unknown> = { ...publicData, updatedAt: now };
      for (const key of ['isVisible', 'discoverHold', 'isPremium', 'isConcierge', 'verifiedFields', 'profileQuality']) delete editable[key];
      tx.update(profileRef, editable);
    } else {
      tx.set(profileRef, { ...publicData, uid, createdAt: now, updatedAt: now });
    }
    tx.update(userRef, { ...privateData, isOnboarded: true, lastActive: now });
  });
  await deleteOnboardingDraft(uid).catch(() => {});
}

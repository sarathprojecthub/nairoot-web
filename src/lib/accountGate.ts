import { buildAuthUser, type StoredUserFields } from './authProviderPolicy';
import { POLICY_VERSION } from './policyLinks';

// Which account step (if any) a signed-in member must finish before using the app. Same order as Android's AuthGuard:
// 1. a contact number (Google-only accounts, and any new account without one), 2. acceptance of the current policy version, 3. onboarding.
export type AccountStep = 'complete-account' | 'accept-policies' | null;

export function accountStep(input: {
  uid: string;
  user: (StoredUserFields & { policyAcceptedVersion?: number }) | null | undefined;
  providerIds: ReadonlyArray<string>;
}): AccountStep {
  if (!input.user) return null; // users/{uid} not loaded or created yet: the caller waits
  const member = buildAuthUser(input.uid, input.user, input.providerIds);
  if (member.needsPhone) return 'complete-account';
  if ((member.policyAcceptedVersion ?? 0) < POLICY_VERSION) return 'accept-policies';
  return null;
}

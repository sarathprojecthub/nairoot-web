// Urgent safety reports: the minimum launch feature for the IT Rules urgent-removal duties.
// A report in an urgent category may TEMPORARILY and REVERSIBLY hide the reported profile (moderationStatus 'hidden', isVisible false)
// until an administrator reviews it. Nothing here bans, suspends, deletes or revokes anything. The decision below is pure so it is unit-tested;
// every guard exists to stop malicious or repeated false reports from hiding members.
export const URGENT_CATEGORIES = {
  intimate_image: 'Intimate or morphed image shared without consent',
  impersonation: 'Someone is impersonating me or another person',
  minor: 'This person appears to be under 18',
  threat_or_extortion: 'Threats, blackmail or extortion',
} as const;
export type UrgentCategory = keyof typeof URGENT_CATEGORIES;

export const URGENT_LIMITS = {
  restrictingReportsPerDay: 3, // urgent reports per rolling day that may auto-restrict; further ones still reach human review (never rejected)
  hardCapPerDay: 20,           // storage-abuse ceiling only: beyond this the API refuses (429)
  restrictionsPerReporter7d: 2, // automatic restrictions one reporter may trigger per 7 days; further reports are queued for human review only
  dismissedStrikes: 2,         // reports an administrator dismissed as false; at this count the reporter's reports no longer auto-restrict
  breakerMinimum: 5,           // circuit breaker: never more than max(5, 10% of visible profiles) automatic restrictions active at once
  breakerShare: 0.1,
} as const;

export function isUrgentCategory(value: unknown): value is UrgentCategory {
  return typeof value === 'string' && Object.hasOwn(URGENT_CATEGORIES, value);
}

export interface RestrictionInput {
  reporter: { restrictionsLast7d: number; dismissedStrikes: number; reportsToday: number };
  target: { exists: boolean; isAdmin: boolean; alreadyHidden: boolean };
  activeAutoRestrictions: number;
  visibleProfiles: number;
}

export function decideRestriction(input: RestrictionInput): { restrict: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (!input.target.exists) reasons.push('target profile missing');
  if (input.target.isAdmin) reasons.push('target is an administrator');
  if (input.target.alreadyHidden) reasons.push('target already hidden');
  if (input.reporter.dismissedStrikes >= URGENT_LIMITS.dismissedStrikes) reasons.push('reporter has dismissed reports');
  if (input.reporter.reportsToday >= URGENT_LIMITS.restrictingReportsPerDay) reasons.push('reporter daily urgent limit reached (queued for review)');
  if (input.reporter.restrictionsLast7d >= URGENT_LIMITS.restrictionsPerReporter7d) reasons.push('reporter restriction limit reached');
  const ceiling = Math.max(URGENT_LIMITS.breakerMinimum, Math.ceil(input.visibleProfiles * URGENT_LIMITS.breakerShare));
  if (input.activeAutoRestrictions >= ceiling) reasons.push('circuit breaker: too many active automatic restrictions');
  return { restrict: reasons.length === 0, reasons };
}

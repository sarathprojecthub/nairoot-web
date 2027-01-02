import { minimumMarriageAge as clientMinimumMarriageAge } from '../marriageAge';
// Marriage-age eligibility. Minimum legal age to marry: 21 for men, 18 for women (Prohibition of Child Marriage Act, 2006).
// Anything that is not 'female' uses 21 until counsel confirms another rule. Set MARRIAGE_AGE_ENFORCEMENT=off to fall back to 18+ for everyone
// (documented rollback; the production data had no member under 21 when this was written).
export const ADULT_AGE = 18;
export const MAX_AGE = 120;

export function minimumMarriageAge(gender: unknown, env: Record<string, string | undefined> = process.env): number {
  if (env.MARRIAGE_AGE_ENFORCEMENT === 'off') return ADULT_AGE;
  return clientMinimumMarriageAge(gender);
}

export function meetsMarriageAge(gender: unknown, age: number, env: Record<string, string | undefined> = process.env): boolean {
  return age >= minimumMarriageAge(gender, env) && age <= MAX_AGE;
}

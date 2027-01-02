// Marriage-age rule shared by the browser (onboarding, profile edit) and the server (eligibility.ts). 21 for men and any other gender, 18 for women.
// Mirrors Android minimumMarriageAge and contracts/member-api.v1.json (marriageAge).
export function minimumMarriageAge(gender: unknown): number {
  return gender === 'female' ? 18 : 21;
}

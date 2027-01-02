import contract from '../../contracts/member-api.v1.json';

// The website and the Android app share contracts/member-api.v1.json. Both the server route and the client tests read it here,
// so an action, its fields or its email-verification rule cannot change in one place only.
export type ActionName = keyof typeof contract.actions;

export const MEMBER_ACTIONS = Object.keys(contract.actions) as ActionName[];
export const VERIFIED_EMAIL_ACTIONS = new Set<string>(MEMBER_ACTIONS.filter(name => contract.actions[name].verifiedEmail));
export const CONTRACT_VERSION = contract.version;

export function isMemberAction(value: string): value is ActionName {
  return Object.hasOwn(contract.actions, value);
}
export { contract as memberApiContract };

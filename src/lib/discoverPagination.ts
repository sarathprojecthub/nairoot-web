export function mergeDiscoverProfiles<T extends { id: string }>(existing: T[], page: T[]): T[] {
  const byId = new Map(existing.map(profile => [profile.id, profile]));
  for (const profile of page) byId.set(profile.id, profile);
  return [...byId.values()];
}

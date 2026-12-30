export const sharedStagingCloud = 'dxee0x4hf';
export const stagingMediaRoot = 'nairroot-staging';
export const productionMediaRoot = 'bandhan';

export function stagingMediaEnabled() {
  return process.env.APP_ENV === 'staging' || process.env.VERCEL_ENV === 'preview';
}

export function memberMediaRoot() {
  return stagingMediaEnabled() ? stagingMediaRoot : productionMediaRoot;
}

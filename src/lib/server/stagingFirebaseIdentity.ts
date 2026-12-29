export const stagingFirebaseIdentity = {
  projectId: 'nairroot-staging',
  projectNumber: '709778888904',
  poolId: 'vercel-staging',
  providerId: 'vercel-preview',
  serviceAccount: 'nairoot-staging-web-admin@nairroot-staging.iam.gserviceaccount.com',
  vercelProjectId: 'prj_DxJMWDwFSD1PD639NfxuV6fEnsDZ',
  issuer: 'https://oidc.vercel.com/sarathprojecthub',
  audience: 'https://vercel.com/sarathprojecthub',
  subject: 'owner:sarathprojecthub:project:nairoot-web-staging:environment:preview',
  // Cloud Run staging host: a separate billed project whose runtime service account holds two least-privilege custom roles on this project.
  cloudRunHostProject: 'nairoot-host-staging',
  cloudRunServiceAccount: 'web-runtime@nairoot-host-staging.iam.gserviceaccount.com',
} as const;

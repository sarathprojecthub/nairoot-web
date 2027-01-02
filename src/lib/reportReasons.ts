import { URGENT_CATEGORIES } from './server/urgentReportPolicy';

// Report choices, in the same words as the Android report sheet (reportReasons.test.ts compares them with that file).
// Urgent safety concerns may temporarily hide the reported profile until our team has reviewed the report; nothing permanent happens automatically.
export const URGENT_REPORT_OPTIONS = (Object.entries(URGENT_CATEGORIES) as [keyof typeof URGENT_CATEGORIES, string][])
  .map(([category, label]) => ({ category, label }));

export const GENERAL_REPORT_REASONS = [
  'Inappropriate communication',
  'Misleading profile',
  'Uncomfortable interaction',
  'Fake information',
  'Suspicious profile',
  'Other concern',
] as const;

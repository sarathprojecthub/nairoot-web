import { CONSENT_FOOTER, CONSENT_PURPOSES } from '@/lib/consentPurposes';

/** "How we use your information" notice shown beside every consent checkbox (same wording as the Android app). */
export function ConsentNotice() {
  return (
    <div className="rounded-xl border border-line bg-ivory px-4 py-3 text-xs leading-relaxed text-muted" role="note">
      <p className="mb-1.5 text-sm font-semibold text-ink">How we use your information</p>
      <ul className="list-disc space-y-1 pl-4">
        {CONSENT_PURPOSES.map(purpose => <li key={purpose}>{purpose}</li>)}
      </ul>
      <p className="mt-2">{CONSENT_FOOTER}</p>
    </div>
  );
}

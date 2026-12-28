'use client';

import { useEffect, useRef, useState } from 'react';
import { sendInterest } from '@/lib/introductions';
import { useSentInterests } from '@/hooks/useSentInterests';

export function SendInterestButton({ profileId }: { profileId: string }) {
  const { sentTo, ready } = useSentInterests();
  const [confirmed, setConfirmed] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const sent = confirmed === profileId || sentTo.has(profileId);

  useEffect(() => {
    if (!confirmed) return;
    const timer = setTimeout(() => setConfirmed(null), 10_000);
    return () => clearTimeout(timer);
  }, [confirmed]);

  async function handleSend() {
    if (sent || inFlight.current || !ready) return;
    inFlight.current = true;
    setSending(true);
    setError(null);
    try {
      await sendInterest(profileId);
      setConfirmed(profileId);
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Could not confirm interest. Please try again.');
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  }

  if (sent) {
    return (
      <span className="inline-flex items-center gap-2 rounded-full border border-emerald-200 bg-emerald-50 px-6 py-3 text-sm font-semibold text-emerald-700">
        ✓ Interest sent
      </span>
    );
  }

  return (
    <div>
      <button
        type="button" onClick={handleSend}
        disabled={sending || !ready}
        className="inline-flex items-center gap-2 rounded-full bg-maroon px-7 py-3 text-sm font-semibold text-cream shadow-soft transition hover:bg-maroon-deep disabled:cursor-not-allowed disabled:opacity-60"
      >
        {sending ? 'Sending…' : 'Express interest'}
      </button>
      {error && <p role="alert" className="mt-2 text-sm text-red-600">{error}</p>}
    </div>
  );
}

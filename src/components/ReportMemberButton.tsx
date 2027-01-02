'use client';

import { useRef, useState } from 'react';
import { memberRequest } from '@/lib/memberApi';
import { GENERAL_REPORT_REASONS, URGENT_REPORT_OPTIONS } from '@/lib/reportReasons';

type Choice = { kind: 'urgent'; category: (typeof URGENT_REPORT_OPTIONS)[number]['category']; label: string } | { kind: 'general'; label: string };

export function ReportMemberButton({ memberId }: { memberId: string }) {
  const [open, setOpen] = useState(false);
  const [choice, setChoice] = useState<Choice | null>(null);
  const [note, setNote] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);

  async function submit() {
    if (inFlight.current || !choice) return;
    inFlight.current = true;
    setBusy(true);
    setMessage('');
    try {
      // Urgent concerns use the same server category as the Android app; the rest are sent as a written reason plus any details.
      const body = choice.kind === 'urgent'
        ? { uid: memberId, category: choice.category }
        : { uid: memberId, note: (note.trim() ? `${choice.label}: ${note.trim()}` : choice.label).slice(0, 1000) };
      await memberRequest('report', JSON.stringify(body));
      setMessage('Report received. The safety team will review it.');
      setNote('');
      setChoice(null);
      setOpen(false);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not send your report. Try again.');
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  const option = (item: Choice) => (
    <label key={item.label} className="flex cursor-pointer items-start gap-2 text-xs text-ink">
      <input type="radio" name={`report-reason-${memberId}`} checked={choice?.label === item.label} onChange={() => setChoice(item)} className="mt-0.5 accent-maroon" />
      <span>{item.label}</span>
    </label>
  );

  return (
    <div>
      <button type="button" className="text-xs font-medium text-maroon underline" onClick={() => setOpen(value => !value)} aria-expanded={open}>
        Report member
      </button>
      {open && (
        <form className="mt-2 flex flex-col gap-2" onSubmit={event => { event.preventDefault(); void submit(); }}>
          <fieldset className="flex flex-col gap-1.5">
            <legend className="text-xs font-semibold text-ink">Urgent safety concerns</legend>
            <p className="text-xs text-muted">These may temporarily hide the profile while our team reviews your report.</p>
            {URGENT_REPORT_OPTIONS.map(item => option({ kind: 'urgent', ...item }))}
          </fieldset>
          <fieldset className="flex flex-col gap-1.5">
            <legend className="text-xs font-semibold text-ink">Other concerns</legend>
            {GENERAL_REPORT_REASONS.map(label => option({ kind: 'general', label }))}
          </fieldset>
          {choice?.kind === 'general' && (
            <label className="text-xs text-ink">
              Anything else we should know? (optional)
              <textarea value={note} maxLength={900} onChange={event => setNote(event.target.value)} className="mt-1 block w-full rounded-lg border border-line p-2" />
            </label>
          )}
          <button type="submit" disabled={busy || !choice} className="self-start text-xs font-semibold text-maroon underline disabled:opacity-50">
            {busy ? 'Sending…' : 'Send report'}
          </button>
        </form>
      )}
      {message && <p className="mt-1 text-xs text-ink" role="status">{message}</p>}
    </div>
  );
}

'use client';

import { useRef, useState } from 'react';
import { memberRequest } from '@/lib/memberApi';

export function ReportMemberButton({ memberId }: { memberId: string }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);

  async function submit() {
    if (inFlight.current || !note.trim()) return;
    inFlight.current = true;
    setBusy(true);
    setMessage('');
    try {
      await memberRequest('report', JSON.stringify({ uid: memberId, note }));
      setMessage('Report received. The safety team will review it.');
      setNote('');
      setOpen(false);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not send your report. Try again.');
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <div>
      <button type="button" className="text-xs font-medium text-maroon underline" onClick={() => setOpen(value => !value)} aria-expanded={open}>
        Report member
      </button>
      {open && (
        <form className="mt-2 flex flex-col gap-2" onSubmit={event => { event.preventDefault(); void submit(); }}>
          <label className="text-xs text-ink">
            What happened?
            <textarea value={note} maxLength={1000} onChange={event => setNote(event.target.value)} className="mt-1 block w-full rounded-lg border border-line p-2" required />
          </label>
          <button type="submit" disabled={busy || !note.trim()} className="self-start text-xs font-semibold text-maroon underline disabled:opacity-50">
            {busy ? 'Sending…' : 'Send report'}
          </button>
        </form>
      )}
      {message && <p className="mt-1 text-xs text-ink" role="status">{message}</p>}
    </div>
  );
}

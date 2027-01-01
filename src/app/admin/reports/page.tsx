'use client';

import { useEffect, useState } from 'react';
import { AdminShell } from '@/components/admin/AdminShell';
import {
  AdminLink,
  AdminPageHeader,
  AdminTable,
  ErrorState,
  RawJson,
  SearchBox,
  useFilteredDocs,
} from '@/components/admin/AdminPrimitives';
import { fetchCollectionDocs, readAdminEvidence, reviewUrgentReportAction, formatDate, formatValue, type AdminDoc } from '@/lib/admin';

export default function AdminReportsPage() {
  return (
    <AdminShell permission="viewReports">
      {() => <Reports />}
    </AdminShell>
  );
}

function Reports() {
  const [docs, setDocs] = useState<AdminDoc[]>([]);
  const [search, setSearch] = useState('');
  const [error, setError] = useState<string | null>(null);
  const filtered = useFilteredDocs(docs, search, ['reporterUid', 'reporterId', 'targetUid', 'targetId', 'conversationId', 'messageId', 'reason', 'status']);

  useEffect(() => {
    fetchCollectionDocs('reports', 50, ['createdAt', 'updatedAt']).then(setDocs).catch((err) => setError(err instanceof Error ? err.message : 'Reports collection not found or not readable yet.'));
  }, []);

  return (
    <>
      <AdminPageHeader title="Reports" eyebrow="Trust and safety queue">
        <SearchBox value={search} onChange={setSearch} placeholder="Search reporter, target, reason, status" />
      </AdminPageHeader>
      {error ? (
        <ErrorState message={`${error} If the reports collection is not implemented yet, this page is ready and will populate once reports exist.`} />
      ) : (
        <AdminTable
          docs={filtered}
          empty="No report documents found"
          columns={[
            { label: 'Reporter', render: (doc) => formatValue(doc.data.reporterUid || doc.data.reporterId) },
            { label: 'Target', render: (doc) => formatValue(doc.data.reportedUid || doc.data.targetUid || doc.data.targetId || doc.data.profileId || doc.data.messageId) },
            { label: 'Reason', render: (doc) => formatValue(doc.data.reason || doc.data.category) },
            { label: 'Status', render: (doc) => formatValue(doc.data.status) },
            { label: 'Created', render: (doc) => formatDate(doc.data.createdAt) },
            {
              label: 'Links',
              render: (doc) => (
                <div className="space-y-2">
                  {typeof doc.data.conversationId === 'string' && <AdminLink href={`/admin/conversations/${doc.data.conversationId}`}>Conversation</AdminLink>}
                  {doc.data.urgent === true && doc.data.status === 'pending' && <UrgentReview reportId={doc.id} restricted={doc.data.restrictionState === 'active'} onDone={() => setDocs(current => current.map(d => d.id === doc.id ? { ...d, data: { ...d.data, status: 'reviewed' } } : d))} />}
                  <CaseEvidence caseId={doc.id} />
                  <RawJson data={doc.data} />
                </div>
              ),
            },
          ]}
        />
      )}
    </>
  );
}

function UrgentReview({ reportId, restricted, onDone }: { reportId: string; restricted: boolean; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  async function decide(decision: 'dismissed' | 'upheld') {
    const note = window.prompt(decision === 'dismissed' ? 'Why is this report unfounded? (the profile is restored)' : 'Why is this report upheld? (the profile stays hidden)');
    if (!note) return;
    setBusy(true);
    try {
      const result = await reviewUrgentReportAction(reportId, decision, note);
      window.alert(result.restored ? 'Report dismissed and the profile was restored.' : 'Review recorded.');
      onDone();
    } catch (failure) {
      window.alert(failure instanceof Error ? failure.message : 'Could not record the review.');
    } finally {
      setBusy(false);
    }
  }
  return <div className="flex flex-wrap gap-2">
    <strong role="status">URGENT{restricted ? ' — profile temporarily hidden' : ' — queued for review'}</strong>
    <button type="button" disabled={busy} onClick={() => void decide('dismissed')} className="admin-secondary">Dismiss (unfounded)</button>
    <button type="button" disabled={busy} onClick={() => void decide('upheld')} className="admin-secondary">Uphold</button>
  </div>;
}

function CaseEvidence({ caseId }: { caseId: string }) {
  const [photo, setPhoto] = useState('');
  const [error, setError] = useState('');
  const [messages, setMessages] = useState<AdminDoc[]>([]);
  const [busy, setBusy] = useState(false);
  async function open(kind: 'photo' | 'messages', slot?: number) {
    setBusy(true);
    setError('');
    setPhoto('');
    setMessages([]);
    try {
      if (kind === 'photo') setPhoto((await readAdminEvidence<{ url: string }>({ kind, caseId, slot })).url);
      else setMessages(await readAdminEvidence<AdminDoc[]>({ kind, caseId }));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Review access is unavailable.');
    } finally {
      setBusy(false);
    }
  }

  return <div className="space-y-2">
    <div className="flex flex-wrap gap-2">
      {[0, 1, 2, 3].map(slot => <button key={slot} type="button" disabled={busy}
        onClick={() => void open('photo', slot)} className="admin-secondary">Photo {slot + 1}</button>)}
      <button type="button" disabled={busy} onClick={() => void open('messages')} className="admin-secondary">Case messages</button>
      {(photo || messages.length > 0) && <button type="button" onClick={() => { setPhoto(''); setMessages([]); }}>Close evidence</button>}
    </div>
    {error && <p role="alert">{error}</p>}
    {/* eslint-disable-next-line @next/next/no-img-element */}
    {photo && <img src={photo} referrerPolicy="no-referrer" alt="Assigned case evidence" onError={() => setError('Photo unavailable. Reopen the evidence to retry.')} />}
    {messages.map(message => <p key={message.id} className="whitespace-pre-wrap">{formatValue(message.data.text)}</p>)}
  </div>;
}

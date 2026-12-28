'use client';

import Link from 'next/link';
import { AdminShell } from '@/components/admin/AdminShell';
import { AdminPageHeader } from '@/components/admin/AdminPrimitives';

export default function AdminMessagesPage() {
  return <AdminShell permission="viewMessages">
    {() => <>
      <AdminPageHeader title="Message review" eyebrow="Trust and safety" />
      <Link href="/admin/reports" className="admin-primary">Open an assigned moderation case</Link>
    </>}
  </AdminShell>;
}

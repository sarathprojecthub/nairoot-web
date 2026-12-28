import { performance } from 'node:perf_hooks';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

async function main() {
  if (!/^127\.0\.0\.1:\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST ?? '')) throw new Error('Loopback emulator required.');
  const app = initializeApp({ projectId: 'demo-nairoot-perf' });
  const db = getFirestore(app);
  try {
    const messages = db.collection('conversations/benchmark/messages');
    for (let offset = 0; offset < 1000; offset += 250) {
      const batch = db.batch();
      for (let i = offset; i < offset + 250; i++) {
        batch.set(messages.doc(String(i).padStart(5, '0')), { senderId: 'fixture-member', createdAt: i, text: 'Sample message '.repeat(8), deleted: false });
      }
      await batch.commit();
    }
    for (const count of [1000, 30]) {
      const query = messages.orderBy('createdAt', 'desc').limit(count);
      const elapsed = [];
      let bytes = 0;
      for (let i = 0; i < 6; i++) {
        const start = performance.now();
        const result = await query.get();
        if (i > 0) elapsed.push(performance.now() - start);
        bytes = Buffer.byteLength(JSON.stringify(result.docs.map(doc => ({ id: doc.id, ...doc.data() }))));
      }
      console.log({ count, bytes, medianMs: elapsed.sort((a, b) => a - b)[2].toFixed(1) });
    }
  } finally { await deleteApp(app); }
}
void main();

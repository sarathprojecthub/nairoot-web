import { MemberError } from './memberSafety';

export async function readLimitedBody(request: Request, maxBytes: number): Promise<Buffer> {
  if (!request.body || Number(request.headers.get('content-length')) > maxBytes) {
    throw new MemberError(413, 'Upload exceeds the allowed size.');
  }
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const result = await reader.read();
      if (result.done) break;
      size += result.value.length;
      if (size > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new MemberError(413, 'Upload exceeds the allowed size.');
      }
      chunks.push(result.value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, size);
}

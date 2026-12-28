// Fetches a delivered photo from the provider and says WHY it failed, so the route can answer honestly:
//   unavailable: the provider answered and refused or has no such asset (never retried, HTTP 404 to the app)
//   transient:   timeout, network error, 408/429/5xx (retried once, then HTTP 503 so the app may retry)
export type PhotoFetchResult =
  | { kind: 'ok'; response: Response }
  | { kind: 'unavailable'; status: number }
  | { kind: 'transient'; reason: string };

export function isTransientProviderStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

export async function fetchProviderPhoto(
  url: string,
  { attempts = 2, timeoutMs = 7_000, fetchImpl = fetch }: { attempts?: number; timeoutMs?: number; fetchImpl?: typeof fetch } = {},
): Promise<PhotoFetchResult> {
  let reason = 'unknown';
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const response = await fetchImpl(url, { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
      if (response.ok) {
        if (response.headers.get('content-type')?.split(';')[0] === 'image/jpeg') return { kind: 'ok', response };
        await response.body?.cancel().catch(() => undefined);
        return { kind: 'unavailable', status: response.status };
      }
      await response.body?.cancel().catch(() => undefined);
      if (!isTransientProviderStatus(response.status)) return { kind: 'unavailable', status: response.status };
      reason = `status-${response.status}`;
    } catch (error) {
      reason = (error as Error)?.name === 'TimeoutError' ? 'timeout' : 'network';
    }
  }
  return { kind: 'transient', reason };
}

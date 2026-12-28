// Single-flight loader: callers that ask for the same key while a load is already in progress share that load.
// There is deliberately no time-to-live. Nothing is remembered once the load settles, so every request is
// served by a read that started no earlier than the concurrent request that began it (milliseconds),
// never by a stored result. Callers must share only raw data and evaluate their own authorization on it.
const pending = new Map<string, Promise<unknown>>();

export function singleFlight<T>(key: string, load: () => Promise<T>): Promise<T> {
  const existing = pending.get(key);
  if (existing) return existing as Promise<T>;
  const promise = load().finally(() => {
    if (pending.get(key) === promise) pending.delete(key);
  });
  pending.set(key, promise);
  return promise;
}

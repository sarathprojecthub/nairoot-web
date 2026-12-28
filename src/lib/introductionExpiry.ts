export function pendingExpired(expiresAt: unknown, now = Date.now()): boolean {
  return typeof expiresAt === 'number' && expiresAt <= now;
}

/** Re-emit pending entries when the nearest expiry arrives, even without a database write. */
export function expiryUpdates<T extends { expiresAt?: number; status: string }>(emit: (items: T[]) => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  function cancel() { if (timer !== undefined) clearTimeout(timer); }
  function update(items: T[]) {
    cancel();
    const now = Date.now();
    const current = items.filter(item => item.status !== 'pending' || !pendingExpired(item.expiresAt, now));
    emit(current);
    const next = Math.min(...current.flatMap(item =>
      item.status === 'pending' && typeof item.expiresAt === 'number' ? [item.expiresAt] : [],
    ));
    if (Number.isFinite(next)) timer = setTimeout(() => update(current), Math.min(next - now, 2_147_483_647));
  }
  return { update, cancel };
}

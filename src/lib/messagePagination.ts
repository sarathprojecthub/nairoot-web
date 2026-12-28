export const MESSAGE_PAGE_SIZE = 30;

export interface MessageCursor {
  id: string;
  createdAt: number;
}

export function mergeMessages<T extends MessageCursor>(history: T[], updates: T[]): T[] {
  const byId = new Map(history.map(message => [message.id, message]));
  for (const message of updates) byId.set(message.id, message);
  return [...byId.values()].sort((a, b) => a.createdAt - b.createdAt
    || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export function liveWindowChanged<T extends MessageCursor>(previous: T[], current: T[]): boolean {
  const ids = new Set(previous.map(message => message.id));
  return previous.length > 0 && !current.some(message => ids.has(message.id));
}

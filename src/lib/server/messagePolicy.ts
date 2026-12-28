const DAY = 86_400_000;
const MINUTE = 60_000;

function configuredLimit(name: string, fallback: number, maximum: number): number {
  const configured = process.env[name];
  if (configured === undefined) return fallback;
  const value = Number(configured);
  if (!Number.isSafeInteger(value) || value < 1 || value > maximum) {
    throw new Error(`Invalid message policy setting: ${name}`);
  }
  return value;
}

export function messagePolicy() {
  return {
    daily: configuredLimit('MEMBER_CHAT_DAILY_LIMIT', 200, 2000),
    unanswered: configuredLimit('MEMBER_CHAT_UNANSWERED_LIMIT', 5, 100),
    minute: configuredLimit('MEMBER_CHAT_MINUTE_LIMIT', 10, 100),
  };
}

export function withinWindow(timestamps: number[], now: number, window: 'day' | 'minute'): number[] {
  return timestamps.filter(time => time > now - (window === 'day' ? DAY : MINUTE));
}

export function isMemberMessage(id: string): boolean {
  return !id.startsWith('acceptance_');
}

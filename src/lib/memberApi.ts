import { auth } from './firebase';
import { memberApiUrl } from './memberApiUrl';

export class MemberApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export async function memberRequest<T>(
  action: string,
  body: BodyInit,
  contentType = 'application/json',
): Promise<T> {
  await auth.authStateReady();
  const user = auth.currentUser;
  if (!user) throw new MemberApiError(401, 'Sign in to continue.');
  const send = async (refresh: boolean, requestSignal: AbortSignal) => {
    const token = await user.getIdToken(refresh);
    if (auth.currentUser?.uid !== user.uid) throw new MemberApiError(401, 'Sign in to continue.');
    return fetch(memberApiUrl(action, process.env.NEXT_PUBLIC_MEMBER_API_ORIGIN), {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': contentType },
      body, signal: requestSignal,
    });
  };
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), action === 'photo' ? 30_000 : 15_000);
  try {
    let response = await send(false, controller.signal);
    if (response.status === 401) response = await send(true, controller.signal);
    const data = await response.json().catch(() => null);
    if (!response.ok || !data) {
      throw new MemberApiError(response.status, data?.error ?? 'Service temporarily unavailable. Please try again.');
    }
    return data as T;
  } catch (error) {
    if (error instanceof MemberApiError) throw error;
    throw new MemberApiError(0, 'Could not confirm the request. Check your connection and try again.');
  } finally {
    clearTimeout(timeout);
  }
}

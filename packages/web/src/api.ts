// The core's API as the shell uses it: the session cookie goes with every call, and the CSRF
// token the core handed out at sign-in goes with every change. Nothing here talks to any other host.

export type Me = { name: string; role: 'owner' | 'guest' | 'agent'; csrf: string | null };

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export const OFFLINE = "Can't reach the box. Check that this device is on the same network as the box, and that the box is on.";

let csrf: string | null = null;
export const setCsrf = (token: string | null) => {
  csrf = token;
};

type Fetch = typeof fetch;
let doFetch: Fetch = (...a) => fetch(...a);
/** For tests. */
export const setFetch = (f: Fetch) => {
  doFetch = f;
};

export async function api<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (method !== 'GET' && csrf) headers['x-csrf-token'] = csrf;
  let res: Response;
  try {
    res = await doFetch(path, { method, headers, credentials: 'same-origin', body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    // No answer at all: the device is offline or on another network (step 16: the installed app opens anyway).
    throw new ApiError(0, OFFLINE);
  }
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) throw new ApiError(res.status, typeof data?.error === 'string' ? data.error : `The box answered ${res.status}.`);
  return data as T;
}

/** The fetch Scott OS's httpHost uses: same cookie, plus the CSRF token on changes. */
export const scottFetch: Fetch = (input, init = {}) => {
  const headers = { ...(init.headers as Record<string, string>) };
  if ((init.method ?? 'GET') !== 'GET' && csrf) headers['x-csrf-token'] = csrf;
  return doFetch(input, { ...init, headers, credentials: 'same-origin' });
};

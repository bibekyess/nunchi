// The host's calls to the relay (`/api/broadcast`).
import type { z } from 'zod';
import { apiErrorBodySchema } from '@/lib/api/contract';
import { getAccessToken } from '@/lib/engines/server';
import { ACCESS_TOKEN_HEADER } from '@/lib/errors';
import {
  HOST_KEY_HEADER,
  LIVE_PATHS,
  publishResponseSchema,
  startResponseSchema,
  type PublishBody,
  type PublishResponse,
  type StartResponse,
} from './contract';

const TIMEOUT_MS = 10_000;

/** `status` 0 means the server couldn't be reached (or didn't answer in time). */
export class LiveApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'LiveApiError';
  }
}

export interface HostApi {
  start(hostKey?: string): Promise<StartResponse>;
  publish(hostKey: string, body: PublishBody): Promise<PublishResponse>;
  /** Last words while the page closes: sent even after it is gone, and not waited for. */
  leave(hostKey: string, body: PublishBody): void;
  stop(hostKey: string): Promise<void>;
}

async function call(init: RequestInit): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(LIVE_PATHS.host, {
      cache: 'no-store',
      signal: AbortSignal.timeout(TIMEOUT_MS),
      ...init,
    });
  } catch {
    throw new LiveApiError(0, "Couldn't reach the server.");
  }
  if (res.ok) return res;
  const body = apiErrorBodySchema.safeParse(await res.json().catch(() => null));
  throw new LiveApiError(
    res.status,
    body.success ? body.data.error.message : `Request failed (${res.status})`,
  );
}

async function json<S extends z.ZodType>(res: Response, schema: S): Promise<z.output<S>> {
  const parsed = schema.safeParse(await res.json().catch(() => null));
  if (!parsed.success) throw new LiveApiError(0, 'The server sent an unexpected answer.');
  return parsed.data;
}

const JSON_TYPE = { 'Content-Type': 'application/json' };

export const hostApi: HostApi = {
  async start(hostKey) {
    const token = getAccessToken();
    const res = await call({
      method: 'POST',
      headers: { ...JSON_TYPE, ...(token && { [ACCESS_TOKEN_HEADER]: token }) },
      body: JSON.stringify({ hostKey }),
    });
    return json(res, startResponseSchema);
  },
  async publish(hostKey, body) {
    const res = await call({
      method: 'PUT',
      headers: { ...JSON_TYPE, [HOST_KEY_HEADER]: hostKey },
      body: JSON.stringify(body),
    });
    return json(res, publishResponseSchema);
  },
  leave(hostKey, body) {
    void fetch(LIVE_PATHS.host, {
      method: 'PUT',
      keepalive: true,
      headers: { ...JSON_TYPE, [HOST_KEY_HEADER]: hostKey },
      body: JSON.stringify(body),
    }).catch(() => {}); // the server notices the silence by itself
  },
  async stop(hostKey) {
    await call({ method: 'DELETE', headers: { [HOST_KEY_HEADER]: hostKey } });
  },
};

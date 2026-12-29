import {
  HOST_KEY_HEADER,
  hostKeySchema,
  publishBodySchema,
  startBodySchema,
} from '@/lib/live/contract';
import { checkAccess } from '@/lib/server/auth';
import { jsonError, parseJsonBody } from '@/lib/server/http';
import { NO_STORE, relayError } from '@/lib/server/live';
import { withRequestLog } from '@/lib/server/log';
import { getRelay } from '@/lib/server/relay';

const MAX_START_BYTES = 1024;
/** The host sends at most ~60,000 characters at a time (3 bytes each in Korean) plus JSON. */
const MAX_PUBLISH_BYTES = 512 * 1024;

const badKey = () => jsonError('unauthorized', 'Missing or malformed host key.');

function hostKeyOf(request: Request): string | null {
  const parsed = hostKeySchema.safeParse(request.headers.get(HOST_KEY_HEADER));
  return parsed.success ? parsed.data : null;
}

/** Go live. Needs the passcode, unlike the calls below, which need this session's host key. */
export const POST = withRequestLog('live-start', async (request, log) => {
  const denied = checkAccess(request);
  if (denied) return denied;
  const { data, error } = await parseJsonBody(request, startBodySchema, MAX_START_BYTES);
  if (error) return error;
  const result = getRelay().start(data.hostKey);
  if ('error' in result) return relayError(result.error);
  log.done('ok', { resumed: data.hostKey !== undefined });
  return Response.json(result, { headers: NO_STORE });
});

/** Publishes what changed. Several a second while someone speaks, so successes log at debug. */
export const PUT = withRequestLog('live-publish', async (request) => {
  const key = hostKeyOf(request);
  if (!key) return badKey();
  const { data, error } = await parseJsonBody(request, publishBodySchema, MAX_PUBLISH_BYTES);
  if (error) return error;
  const result = getRelay().publish(key, data);
  if ('error' in result) return relayError(result.error);
  return Response.json(result, { headers: NO_STORE });
});

/** Stop sharing: viewers lose access at once. Fine to repeat. */
export const DELETE = withRequestLog('live-stop', async (request, log) => {
  const key = hostKeyOf(request);
  if (!key) return badKey();
  const stopped = getRelay().stop(key);
  log.done('ok', { stopped });
  return Response.json({ ok: true }, { headers: NO_STORE });
});

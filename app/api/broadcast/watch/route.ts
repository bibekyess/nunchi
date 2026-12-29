import { connection } from 'next/server';
import { LIVE_CODE_HEADER, liveCodeSchema } from '@/lib/live/contract';
import { relayError } from '@/lib/server/live';
import { withRequestLog } from '@/lib/server/log';
import { getRelay } from '@/lib/server/relay';

/** What a viewer reads: server-sent events. The link's code is all it takes, no passcode. */
export const GET = withRequestLog('live-watch', async (request) => {
  await connection(); // always answered by the running server, never prerendered
  const code = liveCodeSchema.safeParse(request.headers.get(LIVE_CODE_HEADER));
  if (!code.success) return relayError('not_found');
  const stream = getRelay().watch(code.data, request.signal);
  if ('error' in stream) return relayError(stream.error);
  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      // no-transform: compressing would hold small updates back.
      'Cache-Control': 'no-store, no-transform',
      'X-Accel-Buffering': 'no',
    },
  });
});

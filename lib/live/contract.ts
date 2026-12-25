// The wire format of a live session: host → server → viewers. Client- and server-safe.
// The schemas are also the privacy filter: a field that isn't listed here (glossary, meeting
// context, error text) is dropped by the server even if a host sends it.
import { z } from 'zod';
import { langOrAutoSchema, langSchema } from '@/lib/api/schemas';

/** `/api/live` is the container's liveness check, so these are named after the relay. */
export const LIVE_PATHS = { host: '/api/broadcast', watch: '/api/broadcast/watch' } as const;

// Both travel in headers rather than the URL, so request lines in logs never hold them.
/** The host's secret: publishes to and stops one live session. Never sent to viewers. */
export const HOST_KEY_HEADER = 'x-nunchi-host-key';
/** The code in the viewers' link. */
export const LIVE_CODE_HEADER = 'x-nunchi-live-code';

export const hostKeySchema = z.string().regex(/^[\w-]{43}$/);
export const liveCodeSchema = z.string().regex(/^[\w-]{22}$/);

export const livePagePath = (code: string) => `/live/${code}`;

/** How long the transcript stays readable after the host stops recording (or disappears). */
export const READABLE_MS = 60 * 60_000;
/** Longest one live session can run, whatever the host does. */
export const MAX_LIVE_MS = 12 * 60 * 60_000;

/** Longest texts of one line; the host cuts longer ones, the server refuses them. */
export const MAX_SOURCE_CHARS = 4_000;
export const MAX_TRANSLATION_CHARS = 8_000;
export const MAX_TITLE_CHARS = 200;
export const MAX_SUMMARY_CHARS = 40_000;
/** Most lines in one update; a longer transcript is sent in several. */
export const MAX_BATCH_LINES = 200;

/** One transcript line as viewers get it. */
export const liveLineSchema = z.object({
  id: z.string().min(1).max(64),
  seq: z.number().int().nonnegative(),
  durationMs: z.number().nonnegative(),
  status: z.enum(['transcribing', 'translating', 'done', 'skipped', 'error']),
  sourceLang: langSchema.optional(),
  targetLang: langSchema.optional(),
  sourceText: z.string().max(MAX_SOURCE_CHARS).optional(),
  translation: z.string().max(MAX_TRANSLATION_CHARS).optional(),
  draft: z.string().max(MAX_SOURCE_CHARS).optional(),
});
export type LiveLine = z.infer<typeof liveLineSchema>;

/** `waiting`: live, but the host isn't recording. `ended`: the host stopped recording. */
export const liveStatusSchema = z.enum(['waiting', 'listening', 'paused', 'ended']);
export type LiveStatus = z.infer<typeof liveStatusSchema>;

const modeSchema = z.object({ source: langOrAutoSchema, target: langSchema });

// ---- Host ----

/** Without a key: a new live session. With one: bring it back after a server restart. */
export const startBodySchema = z.object({ hostKey: hostKeySchema.optional() });

export const startResponseSchema = z.object({ hostKey: hostKeySchema, code: liveCodeSchema });
export type StartResponse = z.infer<typeof startResponseSchema>;

export const publishBodySchema = z.object({
  /** Grows with every update, so one that arrives late can't undo a newer one. */
  n: z.number().int().positive(),
  title: z.string().max(MAX_TITLE_CHARS),
  mode: modeSchema,
  status: liveStatusSchema,
  /** With `ended`: how long ago recording stopped. */
  endedMsAgo: z.number().nonnegative().optional(),
  /** Words of the line being spoken right now. */
  liveDraft: z.string().max(MAX_SOURCE_CHARS),
  /** Whole lines, not changes, so sending one twice is harmless. */
  lines: z.array(liveLineSchema).max(MAX_BATCH_LINES),
  /** Only when it was just shared (or on a full sync). */
  summary: z.string().max(MAX_SUMMARY_CHARS).optional(),
  /**
   * A full sync, possibly over several updates: lines the server has but the host didn't send
   * between `syncBegin` and `syncEnd` are removed.
   */
  syncBegin: z.boolean().optional(),
  syncEnd: z.boolean().optional(),
  /** The host is leaving the page. */
  away: z.boolean().optional(),
});
export type PublishBody = z.infer<typeof publishBodySchema>;

export const publishResponseSchema = z.object({
  viewers: z.number().int().nonnegative(),
  /** False when the update was ignored because the server already had `n` or newer. */
  accepted: z.boolean(),
  /** The newest update the server has. */
  n: z.number(),
});
export type PublishResponse = z.infer<typeof publishResponseSchema>;

// ---- Viewers (server-sent events, one JSON object each) ----

export const liveMetaSchema = z.object({
  title: z.string(),
  mode: modeSchema,
  status: liveStatusSchema,
  /** The host's browser went quiet or left. */
  hostAway: z.boolean(),
  /** Set once ended: how much longer the transcript can be read. */
  readableMs: z.number().optional(),
  /** The oldest lines were dropped because the transcript got too long. */
  trimmed: z.boolean(),
});
export type LiveMeta = z.infer<typeof liveMetaSchema>;

export const goneReasonSchema = z.enum(['stopped', 'expired']);
export type GoneReason = z.infer<typeof goneReasonSchema>;

export const liveEventSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('snapshot'),
    meta: liveMetaSchema,
    lines: z.array(liveLineSchema),
    liveDraft: z.string(),
    summary: z.string().optional(),
  }),
  z.object({
    type: z.literal('update'),
    meta: liveMetaSchema.optional(),
    lines: z.array(liveLineSchema).optional(),
    removed: z.array(z.string()).optional(),
    liveDraft: z.string().optional(),
    summary: z.string().optional(),
  }),
  z.object({ type: z.literal('gone'), reason: goneReasonSchema }),
  z.object({ type: z.literal('ping') }),
]);
export type LiveEvent = z.infer<typeof liveEventSchema>;

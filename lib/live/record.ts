// What this browser remembers about a live session, so a reload (or a server restart) continues
// on the same link. Holds the host key: whoever reads it could publish to that link.
import { z } from 'zod';
import { readJson, writeJson, writeString } from '@/lib/browser/storage';
import { hostKeySchema, liveCodeSchema, MAX_SUMMARY_CHARS } from './contract';

const recordSchema = z.object({
  hostKey: hostKeySchema,
  code: liveCodeSchema,
  startedAt: z.number(),
  /** When recording was stopped; cleared when it starts again. */
  endedAt: z.number().optional(),
  /** The host agreed that text made on the device goes through the server. */
  deviceOk: z.boolean().optional(),
  /** The summary as it was when the host shared it. */
  summary: z.string().max(MAX_SUMMARY_CHARS).optional(),
  /** Stop sharing was asked for, but the server hasn't confirmed it yet. */
  stopping: z.boolean().optional(),
});
export type LiveRecord = z.infer<typeof recordSchema>;

const PREFIX = 'nunchi.live.';

export interface RecordStore {
  load(sessionId: string): LiveRecord | null;
  save(sessionId: string, record: LiveRecord | null): void;
}

export const liveRecords: RecordStore = {
  load: (id) => readJson(PREFIX + id, (raw) => recordSchema.safeParse(raw).data ?? null),
  save: (id, record) => (record ? writeJson(PREFIX + id, record) : writeString(PREFIX + id, null)),
};

/** Sessions this browser has a live record for. */
export function recordedSessions(): string[] {
  try {
    return Object.keys(localStorage)
      .filter((k) => k.startsWith(PREFIX))
      .map((k) => k.slice(PREFIX.length));
  } catch {
    return []; // storage is blocked
  }
}

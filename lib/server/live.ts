import 'server-only';
import { jsonError } from './http';
import type { RelayError } from './relay';

/** What the relay refused, as a response. The same words for hosts and viewers. */
export function relayError(error: RelayError): Response {
  switch (error) {
    case 'not_found':
      return jsonError('not_found', 'There is no live session at this link.');
    case 'gone':
      return jsonError('gone', 'This live session is over.');
    case 'full':
      return jsonError('busy', 'The live server is full right now. Try again later.');
  }
}

export const NO_STORE = { 'Cache-Control': 'no-store' };

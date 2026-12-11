// #2076 / #2089 (spec 2043 §5.3) — the session-state table of a linked
// session chat, as far as reading goes. Delivery, reading and
// sending follow the same table; sending is enforced by the execution
// authorization, reading here.
//
//   scheduled   messages addressed to the facilitator   -> 'addressed'
//   live        every human message                     -> 'all'
//   confirming  every human message                     -> 'all'
//   closed      nothing (the reservation is released)   -> 'none'
//   cancelled   nothing (the reservation is released)   -> 'none'

import type { ChatMessageMode, LinkedChatState } from '@idaria/plugin-api';

/** What a session chat is read for in its state, released or not. */
export interface SessionRead {
  readonly state: LinkedChatState;
  readonly released: boolean;
}

const RANK: Readonly<Record<ChatMessageMode, number>> = { none: 0, addressed: 1, all: 2 };

/** The most a process reads of a session chat in this state. */
export function sessionReadMode(session: SessionRead): ChatMessageMode {
  if (session.released) return 'none';
  switch (session.state) {
    case 'scheduled':
      return 'addressed';
    case 'live':
    case 'confirming':
      return 'all';
    default:
      return 'none';
  }
}

/** Does the session's state allow reading in `mode`? */
export function sessionAllows(session: SessionRead, mode: ChatMessageMode): boolean {
  return RANK[mode] <= RANK[sessionReadMode(session)];
}

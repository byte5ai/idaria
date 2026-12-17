import { instanceTimeZone, setInstanceTimeZone } from '@idaria/orchestrator';

import { resolveTimeZone } from './zonedCron.js';

/**
 * ADR-0350 — sets the zone a turn without the speaker's zone reads its clock
 * in to the one its triggers and routines fall back to (`PROACTIVE_TIMEZONE`,
 * else UTC), so the answer and the routine it creates name one clock. Returns
 * the zone turns now use.
 */
export function applyInstanceTimeZone(
  configured: string | undefined,
  warn: (msg: string) => void = (msg) => {
    console.warn(msg);
  },
): string {
  const zone = resolveTimeZone(configured);
  if (zone !== configured) {
    warn(
      `[boot] PROACTIVE_TIMEZONE=${JSON.stringify(configured)} is not a valid IANA zone; turns, triggers and routines without a known zone use ${zone}`,
    );
  }
  if (!setInstanceTimeZone(zone)) {
    warn(
      `[boot] the turn clock refused the zone ${JSON.stringify(zone)}; turns without a known zone use ${instanceTimeZone()} while triggers and routines use ${zone}`,
    );
  }
  return instanceTimeZone();
}

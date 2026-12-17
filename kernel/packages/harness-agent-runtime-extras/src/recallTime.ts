/**
 * The time a recalled turn is shown with in the model's context.
 *
 * Turns are stored with a UTC ISO 8601 instant. The date header of the turn
 * names local time with its zone (ADR-0350), so a bare UTC value next to it
 * reads as local time to the model. Every recalled turn is therefore shown in
 * the zone of the turn that recalls it and names that zone:
 * `2026-12-11 09:28 (Europe/Berlin)`. Without a usable zone the value is
 * converted to and labelled as UTC. A value that is not a readable instant is
 * shown unchanged.
 */

const UTC = 'UTC';

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(zone: string): Intl.DateTimeFormat | undefined {
  const cached = formatters.get(zone);
  if (cached !== undefined) return cached;
  try {
    const formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    formatters.set(zone, formatter);
    return formatter;
  } catch {
    return undefined;
  }
}

export function formatRecallTime(iso: string, zone?: string): string {
  const at = new Date(iso);
  if (iso.length === 0 || Number.isNaN(at.getTime())) return iso;
  const requested = zone !== undefined && zone.length > 0 ? formatterFor(zone) : undefined;
  const usedZone = requested !== undefined ? (zone as string) : UTC;
  const formatter = requested ?? formatterFor(UTC);
  if (formatter === undefined) return iso;
  const parts = formatter.formatToParts(at);
  const part = (type: Intl.DateTimeFormatPartTypes): string => parts.find((p) => p.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')} ${part('hour')}:${part('minute')} (${usedZone})`;
}

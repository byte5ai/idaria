// ADR-0415 — `permissions.turn_uploads` of a manifest: the media types a
// plugin asks to read from files people hand its agents, and the largest
// size. A declaration, not an administrator grant (assigning the plugin to an
// agent is the consent, ADR-0415 "Declared"); the install step and the
// plugin's manifest panel show it, and an update that newly declares it or
// widens the types needs the update confirmation (`adds_turn_uploads`).
//
// Malformed = dropped with a warning: the safe direction, the plugin then
// reads nothing (`not_declared`).

import { TURN_UPLOAD_MAX_BYTES } from '@idaria/plugin-api';

import { canonicalMediaType } from './mediaSignature.js';

/** `permissions.turn_uploads` as the loader keeps it. */
export interface TurnUploadsDeclaration {
  readonly media_types: readonly string[];
  readonly max_bytes: number;
  /** ADR-0433 — read only in turns of an agent that keeps uploads from its model. */
  readonly requires_upload_ingest_off?: true;
}

const MEDIA_TYPE_PATTERN = /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/;
const MAX_MEDIA_TYPES = 20;

const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;

export function parseTurnUploadsDeclaration(raw: unknown, pluginId: string): TurnUploadsDeclaration | null {
  if (raw === undefined || raw === null) return null;
  const warn = (what: string): null => {
    console.warn(`[catalog] plugin '${pluginId}': permissions.turn_uploads ${what} — ignored.`);
    return null;
  };
  const block = asRecord(raw);
  if (!block) return warn('must be an object { media_types, max_bytes }');
  const rawTypes = block['media_types'];
  if (!Array.isArray(rawTypes) || rawTypes.length === 0) return warn('needs a non-empty list media_types');
  const mediaTypes: string[] = [];
  for (const entry of rawTypes) {
    // A wildcard (`image/*`) is not a type: the declaration names what it reads.
    if (typeof entry !== 'string' || !MEDIA_TYPE_PATTERN.test(entry.trim().toLowerCase())) {
      return warn(`media_types entry ${JSON.stringify(entry)} is not a media type`);
    }
    const type = canonicalMediaType(entry);
    if (!mediaTypes.includes(type)) mediaTypes.push(type);
  }
  if (mediaTypes.length > MAX_MEDIA_TYPES) return warn(`names more than ${String(MAX_MEDIA_TYPES)} media types`);
  const maxBytes = block['max_bytes'];
  if (typeof maxBytes !== 'number' || !Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
    return warn('needs max_bytes as a positive whole number');
  }
  // ADR-0433 — a restriction: a value that is not a boolean drops the whole
  // declaration (the plugin reads nothing), never the restriction alone.
  const requiresOff = block['requires_upload_ingest_off'];
  if (requiresOff !== undefined && typeof requiresOff !== 'boolean') {
    return warn('requires_upload_ingest_off must be true or false');
  }
  return {
    media_types: mediaTypes,
    max_bytes: Math.min(maxBytes, TURN_UPLOAD_MAX_BYTES),
    ...(requiresOff === true ? { requires_upload_ingest_off: true as const } : {}),
  };
}

/**
 * ADR-0415 — does the next version newly declare `turn_uploads`, or widen
 * its media types or its size (ADR-0433: or drop `requires_upload_ingest_off`)? A narrower or equal declaration needs no
 * confirmation.
 */
export function addsTurnUploads(
  installed: TurnUploadsDeclaration | null | undefined,
  next: TurnUploadsDeclaration | null | undefined,
): boolean {
  if (!next) return false;
  if (!installed) return true;
  const before = new Set(installed.media_types);
  // ADR-0433 — dropping `requires_upload_ingest_off` widens too: the plugin
  // then reads in turns whose model also reads the file.
  const dropsIngestOff = installed.requires_upload_ingest_off === true && next.requires_upload_ingest_off !== true;
  return next.media_types.some((type) => !before.has(type)) || next.max_bytes > installed.max_bytes || dropsIngestOff;
}

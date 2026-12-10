/**
 * ADR 0424 — how the deterministic checker reads Odoo within one check: HR
 * models only through the `hrReader` the kernel hands out for the readers of
 * the checked turn (the HR plugin's scoped tool), everything else through the
 * configured reader. Records whether the check read HR records, so a verdict
 * resting on them is marked `scoped`.
 */

import type { OdooReader } from './deterministicChecker.js';

/** Models whose records are HR data: read only through `hrReader`. */
export function isHrRecordModel(model: string): boolean {
  return model.startsWith('hr.') || model.startsWith('resource.');
}

/** An HR read without a reader for it. */
export class HrRecordsUnavailableError extends Error {
  constructor() {
    super('hr records need the access scope of the asking people');
    this.name = 'HrRecordsUnavailableError';
  }
}

/** The reader of one check, and whether it read HR records. */
export interface ScopedReading {
  readonly reader: OdooReader | undefined;
  hr: boolean;
}

export function scopedReading(base: OdooReader | undefined, hr: OdooReader | undefined): ScopedReading {
  const reading: ScopedReading = {
    reader:
      base || hr
        ? {
            execute: async (req) => {
              if (isHrRecordModel(req.model)) {
                reading.hr = true;
                if (!hr) throw new HrRecordsUnavailableError();
                return hr.execute(req);
              }
              if (!base) throw new Error('no odoo reader configured');
              return base.execute(req);
            },
          }
        : undefined,
    hr: false,
  };
  return reading;
}

import { describe, it, expect } from 'vitest';
import { checkTemplateManifest } from '../src/template.js';
import type { TemplateManifest } from '../src/types.js';

// #2892 (CON-37) — value slots are declaration types only. Until the
// substitution walk exists, a manifest that declares one or names a
// `slot:value:` token is refused instead of shipping a token nothing replaces.

function manifest(over: { input?: unknown; slots?: Record<string, unknown> } = {}): TemplateManifest {
  return {
    id: 'reminder',
    name: 'Reminder',
    description: 'Waits, then reminds.',
    defaultSlug: 'reminder',
    graph: {
      entryStepId: 'wait',
      steps: [{ id: 'wait', kind: 'timer', timer: { duration: 'PT1H' }, ...(over.input !== undefined ? { input: over.input } : {}) }],
      transitions: [],
    },
    slots: over.slots ?? {},
  } as unknown as TemplateManifest;
}

const codes = (m: TemplateManifest): string[] => checkTemplateManifest(m).errors.map((e) => e.code);

describe('checkTemplateManifest — value slots are refused (#2892)', () => {
  it('accepts the same manifest without value slots', () => {
    expect(codes(manifest())).not.toContain('template_value_slots_unsupported');
  });

  it('refuses a slots.values declaration', () => {
    const m = manifest({ slots: { values: [{ key: 'wait', type: 'duration', label: 'Wait' }] } });
    expect(codes(m)).toContain('template_value_slots_unsupported');
  });

  it('refuses a slot:value: token anywhere in the graph', () => {
    const m = manifest({ input: { mode: 'slot:value:mode' } });
    const result = checkTemplateManifest(m);
    expect(result.ok).toBe(false);
    const error = result.errors.find((e) => e.code === 'template_value_slots_unsupported');
    expect(error?.message).toContain('slot:value:mode');
  });

  it('answers deeply nested input with errors instead of throwing', () => {
    let deep: unknown = 'slot:value:deep';
    for (let i = 0; i < 200_000; i++) deep = [deep];
    const result = checkTemplateManifest(manifest({ input: { nested: deep } }));
    expect(result.ok).toBe(false);
    expect(result.errors.find((e) => e.code === 'template_value_slots_unsupported')?.message).toContain('slot:value:deep');
  });
});

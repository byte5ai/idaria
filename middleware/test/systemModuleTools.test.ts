/**
 * ADR 0413 — a system module brings no model-facing tools. The kernel keeps
 * the registration (published system modules call their tools as their own)
 * and names it once per plugin and tool.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import {
  createSystemModuleToolWarner,
  systemModuleToolNotice,
} from '../src/platform/systemModuleTools.js';

describe('ADR 0413 · model-facing tools of a system module', () => {
  it('names a system module (and a retired extension) that registers a tool', () => {
    const notice = systemModuleToolNotice('system-module', '@idaria/ui-orchestrator', 'canvas_publish_rows');
    assert.match(notice ?? '', /'@idaria\/ui-orchestrator'.*'canvas_publish_rows'.*ADR 0413/);
    assert.ok(systemModuleToolNotice('extension', '@acme/old', 'x'));
  });

  it('says nothing for capability plugins, other kinds, or an unknown kind', () => {
    for (const kind of ['tool', 'integration', 'skill', 'channel', 'model', 'archetype'] as const) {
      assert.equal(systemModuleToolNotice(kind, '@acme/p', 'x'), undefined, kind);
    }
    assert.equal(systemModuleToolNotice(undefined, '@acme/p', 'x'), undefined);
  });

  it('warns once per plugin and tool', () => {
    const lines: string[] = [];
    const warn = createSystemModuleToolWarner((line) => lines.push(line));
    warn('system-module', '@idaria/ui-orchestrator', 'canvas_publish_rows');
    warn('system-module', '@idaria/ui-orchestrator', 'canvas_publish_rows');
    warn('system-module', '@idaria/ui-orchestrator', 'canvas_publish_lumen');
    warn('tool', '@idaria/canvas-publish', 'canvas_publish_rows');
    assert.equal(lines.length, 2);
  });
});

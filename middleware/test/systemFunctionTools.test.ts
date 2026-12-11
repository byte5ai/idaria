/**
 * ADR 0413 — a system function brings no model-facing tools. The kernel keeps
 * the registration (published system functions call their tools as their own)
 * and names it once per plugin and tool.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import {
  createSystemFunctionToolWarner,
  systemFunctionToolNotice,
} from '../src/platform/systemFunctionTools.js';

describe('ADR 0413 · model-facing tools of a system function', () => {
  it('names a system function that registers a tool', () => {
    const notice = systemFunctionToolNotice('system-function', '@idaria/ui-orchestrator', 'canvas_publish_rows');
    assert.match(notice ?? '', /'@idaria\/ui-agent-runtime'.*'canvas_publish_rows'.*ADR 0413/);
  });

  it('says nothing for capability plugins, other kinds, or an unknown kind', () => {
    for (const kind of ['tool', 'integration', 'skill', 'channel', 'model', 'archetype'] as const) {
      assert.equal(systemFunctionToolNotice(kind, '@acme/p', 'x'), undefined, kind);
    }
    assert.equal(systemFunctionToolNotice(undefined, '@acme/p', 'x'), undefined);
  });

  it('warns once per plugin and tool', () => {
    const lines: string[] = [];
    const warn = createSystemFunctionToolWarner((line) => lines.push(line));
    warn('system-function', '@idaria/ui-orchestrator', 'canvas_publish_rows');
    warn('system-function', '@idaria/ui-orchestrator', 'canvas_publish_rows');
    warn('system-function', '@idaria/ui-orchestrator', 'canvas_publish_lumen');
    warn('tool', '@idaria/canvas-publish', 'canvas_publish_rows');
    assert.equal(lines.length, 2);
  });
});

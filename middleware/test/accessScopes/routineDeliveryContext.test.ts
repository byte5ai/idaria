/**
 * ADR 0424 §10 — a routine delivery that carries data of an access scope is
 * never given to a later turn as conversation context (ADR-0279): it would
 * reach that turn without its label.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import type { ChatMessage } from '@idaria/orchestrator';
import { routineDeliveriesHint } from '../../src/plugins/routines/routineDeliveryContext.js';

const now = Date.UTC(2026, 11, 8, 12, 0, 0);
const delivery = (content: string, accessScoped: boolean): ChatMessage =>
  ({
    id: content,
    role: 'assistant',
    content,
    proactive: { deliveredAt: now - 60_000, routineName: 'Report', ...(accessScoped ? { accessScoped: true } : {}) },
  }) as unknown as ChatMessage;

void describe('ADR 0424 — scoped routine deliveries are not conversation context', () => {
  void it('leaves a scoped delivery out of the hint and keeps the others', () => {
    const hint = routineDeliveriesHint([delivery('open report', false), delivery('restricted report', true)], 'UTC', now) ?? '';
    assert.match(hint, /open report/);
    assert.doesNotMatch(hint, /restricted report/);
    assert.equal(routineDeliveriesHint([delivery('restricted report', true)], 'UTC', now), undefined);
  });
});

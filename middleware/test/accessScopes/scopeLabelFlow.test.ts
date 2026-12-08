/**
 * ADR 0424 §10 — the result of a scoped tool keeps its scope as a discretion
 * label, and the flow rule asks for it at every egress.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import { checkFlow } from '../../packages/harness-orchestrator/src/discretion/flowRule.js';
import {
  EVERYONE,
  labelId,
  parseLabelSet,
  serializeLabelSet,
  unionLabels,
  type DiscretionLabel,
} from '../../packages/harness-orchestrator/src/discretion/labels.js';

const HR: DiscretionLabel = { kind: 'access_scope', plugin: '@acme/hr', scope: 'hr.absences' };
const CAP = 'scope:@acme/hr:hr.absences';
const labels = unionLabels([HR]);

void describe('ADR 0424 — the access_scope label', () => {
  void it('has a stable id and survives persistence', () => {
    assert.equal(labelId(HR), 'access_scope:@acme/hr:hr.absences');
    assert.deepEqual(parseLabelSet(serializeLabelSet(labels)), labels);
  });

  void it('reaches people only when every reader holds the scope', () => {
    assert.equal(checkFlow(labels, { kind: 'people', readers: EVERYONE }).allowed, false);
    assert.equal(
      checkFlow(labels, { kind: 'people', readers: EVERYONE, accessScopes: { held: new Set(['scope:@acme/hr:other']) } }).allowed,
      false,
    );
    assert.equal(checkFlow(labels, { kind: 'people', readers: EVERYONE, accessScopes: { held: new Set([CAP]) } }).allowed, true);
  });

  void it('passes into the destination an unattended run’s originator fixed', () => {
    assert.equal(checkFlow(labels, { kind: 'people', readers: EVERYONE, originatorDestination: true }).allowed, true);
  });

  void it('reaches another agent only when the readers it answers to hold the scope', () => {
    const base = { kind: 'agent' as const, agentId: 'b', grantedSystems: new Set<string>(), readers: EVERYONE };
    assert.equal(checkFlow(labels, base).allowed, false);
    assert.equal(checkFlow(labels, { ...base, accessScopes: { held: new Set([CAP]) } }).allowed, true);
  });

  void it('travels into memory and is asked again where it comes up', () => {
    assert.equal(checkFlow(labels, { kind: 'memory', readers: EVERYONE }).allowed, true);
  });

  void it('leaves through a tool only back into a tool registered with the same scope, or to a readership holding it', () => {
    assert.equal(checkFlow(labels, { kind: 'integration', system: '@acme/hr' }).allowed, false);
    assert.equal(checkFlow(labels, { kind: 'integration', system: '@acme/hr', toolScope: 'scope:@acme/hr:hr.birthdays' }).allowed, false);
    assert.equal(checkFlow(labels, { kind: 'integration', system: '@acme/hr', toolScope: CAP }).allowed, true);
    assert.equal(
      checkFlow(labels, {
        kind: 'integration',
        system: 'mcp:crm',
        readership: { readers: EVERYONE, acceptsSystems: [], acceptsClassifications: [] },
        readershipScopes: { held: new Set([CAP]) },
      }).allowed,
      true,
    );
  });
});

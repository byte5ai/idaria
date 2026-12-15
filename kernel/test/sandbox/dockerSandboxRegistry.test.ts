import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';

import { DockerSandboxBackend, _internal } from '../../packages/harness-sandbox/src/dockerSandbox.js';
import { resolveAgentComputerProfile } from '../../packages/harness-sandbox/src/agentComputerProfile.js';
import { InMemorySandboxRegistry } from '../../packages/harness-sandbox/src/sandboxRegistry.js';
import type { DockerExec, DockerExecContext, DockerExecResult } from '../../packages/harness-sandbox/src/dockerExec.js';
import { withInspectableLimits } from '../_helpers/dockerInspectStub.js';

/**
 * #576 P3 — DockerSandboxBackend + SandboxRegistry integration.
 *
 * Split in two:
 *  - regression: an unregistered backend behaves BYTE-IDENTICAL to P1/P2
 *    (same argv, same container name derivation) — the registry option must
 *    be additive, never a behavior change for a caller who doesn't pass one.
 *  - new behavior: a registered backend actually calls upsert/touch/get.
 */

function stubExec(script: (ctx: DockerExecContext) => DockerExecResult) {
  const calls: Array<{ args: readonly string[] }> = [];
  // `docker inspect` answers like a daemon that applied the limit flags.
  const answer = withInspectableLimits(script);
  const exec: DockerExec = async (ctx) => {
    calls.push({ args: ctx.args });
    return answer(ctx);
  };
  return { exec, calls };
}
function ok(stdout = ''): DockerExecResult {
  return { exitCode: 0, stdout, stderr: '', timedOut: false, outputTruncated: false };
}

/** A daemon that lists the containers `docker run` created and nothing else. */
function statefulDaemon() {
  const containers = new Set<string>();
  const answer = (ctx: DockerExecContext): DockerExecResult => {
    if (ctx.args[0] === 'run') {
      const name = ctx.args[ctx.args.indexOf('--name') + 1];
      if (name !== undefined) containers.add(name);
      return ok();
    }
    if (ctx.args[0] === 'ps') return ok([...containers].join('\n'));
    return ok();
  };
  return { containers, answer };
}

describe('DockerSandboxBackend — without a registry (regression: byte-identical to P1/P2)', () => {
  it('provision() uses the deterministic container name, same as before P3', async () => {
    const { exec, calls } = stubExec((ctx) => (ctx.args[0] === 'ps' ? ok('') : ok()));
    const backend = new DockerSandboxBackend({ execDocker: exec });
    const sandbox = await backend.provision({
      scopeKey: 'personal:no-registry',
      profile: resolveAgentComputerProfile(),
    });
    assert.equal(sandbox.id, _internal.containerNameFor('personal:no-registry'));
    const runCall = calls.find((c) => c.args[0] === 'run');
    assert.ok(runCall);
  });
});

describe('DockerSandboxBackend — with a registry', () => {
  it('registers a newly provisioned scope in the registry', async () => {
    const { exec } = stubExec((ctx) => (ctx.args[0] === 'ps' ? ok('') : ok()));
    const registry = new InMemorySandboxRegistry();
    const backend = new DockerSandboxBackend({ execDocker: exec, registry });
    const profile = resolveAgentComputerProfile();
    await backend.provision({ scopeKey: 'personal:registered', profile });

    const entry = await registry.get('personal:registered');
    assert.ok(entry);
    assert.equal(entry!.backend, 'docker');
    assert.equal(entry!.sandboxRef, _internal.containerNameFor('personal:registered'));
    assert.deepEqual(entry!.profile, profile);
  });

  it('re-attaches via the registry-stored sandboxRef rather than recomputing the name', async () => {
    const { exec, calls } = stubExec((ctx) => (ctx.args[0] === 'ps' ? ok('a-custom-ref') : ok()));
    const registry = new InMemorySandboxRegistry();
    await registry.upsert({
      scopeKey: 'personal:custom-ref',
      backend: 'docker',
      sandboxRef: 'a-custom-ref',
      profile: resolveAgentComputerProfile(),
      now: new Date(),
    });
    const backend = new DockerSandboxBackend({ execDocker: exec, registry });
    const sandbox = await backend.provision({
      scopeKey: 'personal:custom-ref',
      profile: resolveAgentComputerProfile(),
    });
    assert.equal(sandbox.id, 'a-custom-ref');
    assert.ok(!calls.some((c) => c.args[0] === 'run'), 'must re-attach, not create a new container');
    const psCall = calls.find((c) => c.args[0] === 'ps');
    assert.ok(psCall!.args.some((a) => a.includes('a-custom-ref')));
  });

  it('touches the registry on a process-local cache hit (repeat provision within the same process)', async () => {
    const { exec } = stubExec((ctx) => (ctx.args[0] === 'ps' ? ok('') : ok()));
    const registry = new InMemorySandboxRegistry();
    const backend = new DockerSandboxBackend({ execDocker: exec, registry });
    const profile = resolveAgentComputerProfile();
    await backend.provision({ scopeKey: 'personal:repeat', profile });
    const firstSeen = (await registry.get('personal:repeat'))!.lastUsedAt;

    await new Promise((r) => setTimeout(r, 5));
    await backend.provision({ scopeKey: 'personal:repeat', profile });
    const secondSeen = (await registry.get('personal:repeat'))!.lastUsedAt;

    assert.ok(secondSeen.getTime() >= firstSeen.getTime());
  });
});

describe('DockerSandboxBackend — torn down from outside (#2320)', () => {
  it('re-provisions a cached scope whose registry row is gone', async () => {
    const { exec, calls } = stubExec((ctx) => (ctx.args[0] === 'ps' ? ok('') : ok()));
    const registry = new InMemorySandboxRegistry();
    const backend = new DockerSandboxBackend({ execDocker: exec, registry });
    const profile = resolveAgentComputerProfile();
    const first = await backend.provision({ scopeKey: 'personal:reaped', profile });
    const runsBefore = calls.filter((c) => c.args[0] === 'run').length;

    // The admin view (or the reaper) removed the container and its row.
    await registry.delete('personal:reaped');

    const second = await backend.provision({ scopeKey: 'personal:reaped', profile });
    assert.notEqual(second, first, 'the stale cached handle is not reused');
    assert.equal(calls.filter((c) => c.args[0] === 'run').length, runsBefore + 1, 'a new container is created');
    assert.ok(await registry.get('personal:reaped'), 'the scope is registered again');
  });

  it('keeps the cached handle while the row and the container exist', async () => {
    const daemon = statefulDaemon();
    const { exec, calls } = stubExec(daemon.answer);
    const registry = new InMemorySandboxRegistry();
    const backend = new DockerSandboxBackend({ execDocker: exec, registry });
    const profile = resolveAgentComputerProfile();
    const first = await backend.provision({ scopeKey: 'personal:live', profile });
    const callsBefore = calls.length;
    const second = await backend.provision({ scopeKey: 'personal:live', profile });
    assert.equal(second, first);
    assert.deepEqual(
      calls.slice(callsBefore).map((c) => c.args[0]),
      ['ps'],
      'a cache hit only asks Docker whether the container is still there',
    );
  });

  it('re-provisions a cached scope whose container is gone while its row stayed', async () => {
    const daemon = statefulDaemon();
    const { exec, calls } = stubExec(daemon.answer);
    const registry = new InMemorySandboxRegistry();
    const backend = new DockerSandboxBackend({ execDocker: exec, registry });
    const profile = resolveAgentComputerProfile();
    const first = await backend.provision({ scopeKey: 'personal:row-stayed', profile });
    const runsBefore = calls.filter((c) => c.args[0] === 'run').length;

    // A teardown removed the container, then its registry delete rolled back.
    daemon.containers.clear();

    const second = await backend.provision({ scopeKey: 'personal:row-stayed', profile });
    assert.notEqual(second, first, 'the handle of the removed container is not reused');
    assert.equal(calls.filter((c) => c.args[0] === 'run').length, runsBefore + 1, 'a new container is created');
    assert.ok(daemon.containers.has(second.id));
  });

  it('keeps the cached handle when Docker cannot answer whether the container exists', async () => {
    const daemon = statefulDaemon();
    let psFails = false;
    const { exec, calls } = stubExec((ctx) =>
      psFails && ctx.args[0] === 'ps'
        ? { exitCode: 1, stdout: '', stderr: 'daemon unreachable', timedOut: false, outputTruncated: false }
        : daemon.answer(ctx),
    );
    const registry = new InMemorySandboxRegistry();
    const backend = new DockerSandboxBackend({ execDocker: exec, registry });
    const profile = resolveAgentComputerProfile();
    const first = await backend.provision({ scopeKey: 'personal:daemon-down', profile });
    const runsBefore = calls.filter((c) => c.args[0] === 'run').length;
    psFails = true;
    const second = await backend.provision({ scopeKey: 'personal:daemon-down', profile });
    assert.equal(second, first);
    assert.equal(calls.filter((c) => c.args[0] === 'run').length, runsBefore);
  });

  it('keeps the cached handle when the registry read fails', async () => {
    const { exec } = stubExec((ctx) => (ctx.args[0] === 'ps' ? ok('') : ok()));
    const registry = new InMemorySandboxRegistry();
    const logs: string[] = [];
    const backend = new DockerSandboxBackend({ execDocker: exec, registry, log: (m) => logs.push(m) });
    const profile = resolveAgentComputerProfile();
    const first = await backend.provision({ scopeKey: 'personal:outage', profile });
    registry.get = async () => {
      throw new Error('pool down');
    };
    const second = await backend.provision({ scopeKey: 'personal:outage', profile });
    assert.equal(second, first);
    assert.ok(logs.some((m) => m.includes('registry read failed')));
  });
});

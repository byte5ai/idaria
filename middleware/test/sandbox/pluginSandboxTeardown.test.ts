import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import type { DockerExec, DockerExecContext } from '../../packages/harness-sandbox/src/dockerExec.js';
import { resolveAgentComputerProfile } from '../../packages/harness-sandbox/src/agentComputerProfile.js';
import { InMemorySandboxRegistry } from '../../packages/harness-sandbox/src/sandboxRegistry.js';
import { removeSandboxContainer, tearDownScopeSandbox } from '../../packages/harness-sandbox/src/teardown.js';
import { createPluginSandboxTeardown } from '../../src/platform/pluginSandboxTeardown.js';

/** #2522 (ADR-0407) — a plugin's own sandbox is removed on uninstall and revoke. */

function fakeDocker(result: { exitCode: number; stderr?: string } = { exitCode: 0 }): DockerExec & {
  readonly calls: DockerExecContext[];
} {
  const calls: DockerExecContext[] = [];
  const exec = (ctx: DockerExecContext) => {
    calls.push(ctx);
    return Promise.resolve({
      exitCode: result.exitCode,
      stdout: '',
      stderr: result.stderr ?? '',
      timedOut: false,
      outputTruncated: false,
    });
  };
  return Object.assign(exec, { calls });
}

async function registryWith(scopeKey: string, sandboxRef: string): Promise<InMemorySandboxRegistry> {
  const registry = new InMemorySandboxRegistry();
  await registry.upsert({ scopeKey, backend: 'docker', sandboxRef, profile: resolveAgentComputerProfile(), now: new Date() });
  return registry;
}

describe('#2522 tearDownScopeSandbox', () => {
  it('removes the registered container and its row', async () => {
    const registry = await registryWith('plugin:@acme/p', 'idaria-sbx-abc');
    const docker = fakeDocker();
    assert.equal(await tearDownScopeSandbox({ registry, scopeKey: 'plugin:@acme/p', execDocker: docker }), 'removed');
    assert.deepEqual(docker.calls.map((c) => c.args), [['rm', '-f', 'idaria-sbx-abc']]);
    assert.equal(await registry.get('plugin:@acme/p'), undefined);
  });

  it('does nothing for a scope with no sandbox', async () => {
    const docker = fakeDocker();
    assert.equal(await tearDownScopeSandbox({ registry: new InMemorySandboxRegistry(), scopeKey: 'plugin:@acme/p', execDocker: docker }), 'none');
    assert.equal(docker.calls.length, 0);
  });

  it('keeps the row when the container could not be removed', async () => {
    const registry = await registryWith('plugin:@acme/p', 'idaria-sbx-abc');
    await assert.rejects(
      tearDownScopeSandbox({ registry, scopeKey: 'plugin:@acme/p', execDocker: fakeDocker({ exitCode: 1, stderr: 'daemon busy' }) }),
      /docker rm failed/,
    );
    assert.ok(await registry.get('plugin:@acme/p'));
  });

  it('counts a container Docker no longer knows as removed, and refuses a ref that is no container name', async () => {
    await removeSandboxContainer('idaria-sbx-gone', fakeDocker({ exitCode: 1, stderr: 'Error: No such container: idaria-sbx-gone' }));
    const docker = fakeDocker();
    await assert.rejects(removeSandboxContainer('--all', docker), /not a container name/);
    assert.equal(docker.calls.length, 0);
  });
});

describe('#2522 createPluginSandboxTeardown', () => {
  it("removes the sandbox of scope plugin:<id>, and only that one, and logs it", async () => {
    const registry = await registryWith('plugin:@acme/p', 'idaria-sbx-own');
    await registry.upsert({ scopeKey: 'personal:u1', backend: 'docker', sandboxRef: 'idaria-sbx-user', profile: resolveAgentComputerProfile(), now: new Date() });
    const docker = fakeDocker();
    const lines: string[] = [];
    const tearDown = createPluginSandboxTeardown({ registry: () => registry, execDocker: docker, log: (l) => lines.push(l) });
    await tearDown('@acme/p', 'revoke');
    assert.deepEqual(docker.calls.map((c) => c.args), [['rm', '-f', 'idaria-sbx-own']]);
    assert.ok(await registry.get('personal:u1'));
    assert.match(lines[0]!, /removed the own sandbox of plugin '@acme\/p' \(revoke\)/);
  });

  it('never throws: a failure is logged and the sandbox stays listed', async () => {
    const registry = await registryWith('plugin:@acme/p', 'idaria-sbx-own');
    const lines: string[] = [];
    const tearDown = createPluginSandboxTeardown({
      registry: () => registry,
      execDocker: fakeDocker({ exitCode: 125, stderr: 'daemon down' }),
      log: (l) => lines.push(l),
    });
    await tearDown('@acme/p', 'uninstall');
    assert.match(lines[0]!, /could not remove the own sandbox of plugin '@acme\/p' \(uninstall\)/);
    assert.ok(await registry.get('plugin:@acme/p'));
  });

  it('is silent where there is nothing to remove, and without a registry', async () => {
    const lines: string[] = [];
    const docker = fakeDocker();
    await createPluginSandboxTeardown({ registry: () => new InMemorySandboxRegistry(), execDocker: docker, log: (l) => lines.push(l) })('@acme/p', 'revoke');
    await createPluginSandboxTeardown({ registry: () => undefined, execDocker: docker, log: (l) => lines.push(l) })('@acme/p', 'revoke');
    assert.deepEqual(lines, []);
    assert.equal(docker.calls.length, 0);
  });
});

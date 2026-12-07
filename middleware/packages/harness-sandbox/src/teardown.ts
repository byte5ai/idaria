import { execDockerViaSpawn, type DockerExec } from './dockerExec.js';
import type { SandboxRegistry } from './sandboxRegistry.js';

/**
 * Removing one Docker sandbox container, shared by the admin view
 * (`/admin/sandboxes`, #2320) and the kernel's clean-up of a plugin's own
 * sandbox on uninstall and revoke (#2522, ADR-0407).
 *
 * A ref that is not a Docker container name is refused before it reaches the
 * CLI. A container Docker no longer knows counts as removed.
 */

/** Docker's own container-name charset; also keeps a ref from reading as a flag. */
const CONTAINER_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;
const TEARDOWN_TIMEOUT_MS = 30_000;
const TEARDOWN_MAX_OUTPUT_BYTES = 65_536;

export async function removeSandboxContainer(
  sandboxRef: string,
  execDocker: DockerExec = execDockerViaSpawn,
): Promise<void> {
  if (!CONTAINER_NAME_RE.test(sandboxRef)) {
    throw new Error('sandbox ref is not a container name');
  }
  const result = await execDocker({
    args: ['rm', '-f', sandboxRef],
    timeoutMs: TEARDOWN_TIMEOUT_MS,
    maxOutputBytes: TEARDOWN_MAX_OUTPUT_BYTES,
  });
  if (result.exitCode === 0) return;
  if (/no such container/i.test(result.stderr)) return;
  throw new Error(`docker rm failed (exit ${String(result.exitCode)})`);
}

/** `removed`: the scope had a sandbox and it is gone; `none`: it had none. */
export type ScopeTeardownOutcome = 'removed' | 'none';

/**
 * Tear down the sandbox registered for `scopeKey` and drop its registry row.
 * When removing the container fails, the row stays, so the admin view and the
 * next sweep still find it (the reaper's rule). Throws on failure; callers
 * that must not fail decide how to report it.
 */
export async function tearDownScopeSandbox(args: {
  readonly registry: SandboxRegistry;
  readonly scopeKey: string;
  readonly execDocker?: DockerExec;
}): Promise<ScopeTeardownOutcome> {
  const entry = await args.registry.get(args.scopeKey);
  if (!entry) return 'none';
  await removeSandboxContainer(entry.sandboxRef, args.execDocker);
  await args.registry.delete(args.scopeKey);
  return 'removed';
}

/**
 * The embeddings overlay: the `ollama-init` wait loop, run for real.
 *
 * A probe command the Ollama image does not ship fails with a "not found"
 * that a quiet loop discards; such a loop sleeps its full budget and then
 * pulls without knowing whether the server is up. This
 * suite takes the script out of the compose file and runs it in `sh` with a
 * stub `ollama` (and a stub `sleep`) first on PATH, so it pins the behaviour:
 * the only probe is the `ollama` CLI, the pull starts as soon as the server
 * answers and never before, and a server that stays away ends the step with a
 * clear message and a non-zero exit. That also holds for a server that takes
 * the connection and never answers: every probe has a deadline, so the count
 * of probes advances.
 *
 * It cannot tell whether the real image behaves like the stub; nothing here
 * starts a container.
 */

import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { parse } from 'yaml';

const OVERLAY = fileURLToPath(new URL('../../docker-compose.embeddings.yaml', import.meta.url));

type YamlMap = Readonly<Record<string, unknown>>;

function asMap(value: unknown, label: string): YamlMap {
  assert.ok(value !== null && typeof value === 'object' && !Array.isArray(value), `${label} is a map`);
  return value as YamlMap;
}

const doc = asMap(parse(readFileSync(OVERLAY, 'utf8')), 'overlay');
const services = asMap(doc['services'], 'services');
const init = asMap(services['ollama-init'], 'services.ollama-init');
const entrypoint = init['entrypoint'] as readonly string[];
// Compose turns `$$` into `$` before the shell sees the script.
const script = String(entrypoint[2]).replaceAll('$$', '$');

const dirs: string[] = [];
after(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

interface Stubs {
  /** `ollama list` fails this many times before it succeeds. */
  readonly failures: number;
  /** `ollama list` never returns: the server took the connection and stays silent. */
  readonly hangs?: boolean;
  /**
   * What the script's `sleep 3` really takes, in seconds. It is both the
   * probe's deadline and the pause between probes, so a run with a probe that
   * must succeed needs room for the stub to finish, and a run that only fails
   * can be short.
   */
  readonly tick: number;
}

/**
 * Runs the init script with stubs for `ollama` and `sleep`. Every call of a
 * stub is appended to a log; `ollama` calls and `sleep` calls of one round
 * run side by side, so their order in the log is only fixed per command.
 */
function run(stubs: Stubs): { status: number | null; stderr: string; ollama: string[]; sleeps: number } {
  const { failures, hangs = false, tick } = stubs;
  const dir = mkdtempSync(join(tmpdir(), 'ollama-init-'));
  dirs.push(dir);
  const log = join(dir, 'calls.log');
  const counter = join(dir, 'count');
  writeFileSync(counter, '');
  writeFileSync(
    join(dir, 'ollama'),
    [
      '#!/bin/sh',
      `echo "$OLLAMA_HOST $*" >> "${log}"`,
      'if [ "$1" = "list" ]; then',
      // exec: the deadline's kill must reach the process that hangs.
      ...(hangs ? ['  exec /bin/sleep 600'] : []),
      // One appended line per probe. The deadline may kill this stub at any
      // point; a rewritten counter could then be left empty, and the next
      // probe would read no number and report a server that answers.
      `  n=$(($(wc -l < "${counter}")))`,
      `  echo probe >> "${counter}"`,
      `  if [ "$n" -lt ${failures} ]; then echo "Error: could not connect to ollama server" >&2; exit 1; fi`,
      'fi',
      'exit 0',
      '',
    ].join('\n'),
  );
  writeFileSync(join(dir, 'sleep'), `#!/bin/sh\necho "sleep $*" >> "${log}"\nexec /bin/sleep ${tick}\n`);
  // A wget or curl that answers would hide a probe that the image cannot run.
  for (const tool of ['wget', 'curl']) {
    writeFileSync(join(dir, tool), `#!/bin/sh\necho "${tool} $*" >> "${log}"\nexit 0\n`);
  }
  for (const name of ['ollama', 'sleep', 'wget', 'curl']) chmodSync(join(dir, name), 0o755);

  const result = spawnSync('sh', ['-c', script], {
    env: { PATH: `${dir}:/usr/bin:/bin` },
    encoding: 'utf8',
    timeout: 30_000,
  });
  const calls = readFileSync(log, 'utf8').trim().split('\n');
  assert.ok(!calls.some((call) => /^(wget|curl) /.test(call)), 'no probe the image cannot run');
  const sleeps = calls.filter((call) => call.startsWith('sleep '));
  assert.ok(
    sleeps.every((call) => call === 'sleep 3'),
    'deadline and pause are 3 s',
  );
  return {
    status: result.status,
    stderr: result.stderr,
    ollama: calls.filter((call) => !call.startsWith('sleep ')),
    sleeps: sleeps.length,
  };
}

const HOST = 'http://ollama:11434';

describe('docker-compose.embeddings.yaml: ollama-init (#2968)', () => {
  it('runs the script through sh in the Ollama image', () => {
    assert.deepEqual(entrypoint.slice(0, 2), ['sh', '-c']);
    assert.match(String(init['image']), /^ollama\/ollama:/);
  });

  it('pulls at once when the server already answers', () => {
    const { status, ollama } = run({ failures: 0, tick: 2 });
    assert.equal(status, 0);
    assert.deepEqual(ollama, [`${HOST} list`, `${HOST} pull nomic-embed-text`]);
  });

  it('waits only until the server answers, then pulls', () => {
    const { status, ollama, sleeps } = run({ failures: 2, tick: 1 });
    assert.equal(status, 0);
    assert.deepEqual(ollama, [`${HOST} list`, `${HOST} list`, `${HOST} list`, `${HOST} pull nomic-embed-text`]);
    // One timer per probe; the third is stopped as soon as the probe answers.
    assert.ok(sleeps >= 2 && sleeps <= 3, `${sleeps} timers for three probes`);
  });

  it('fails with a clear message and no pull when the server never answers', () => {
    const { status, stderr, ollama, sleeps } = run({ failures: 1_000_000, tick: 0.05 });
    assert.equal(status, 1);
    assert.match(stderr, /ollama did not answer at http:\/\/ollama:11434 within 120 s, not pulling/);
    assert.match(stderr, /could not connect to ollama server/);
    // 40 probes, then one more whose error is shown.
    assert.deepEqual(ollama, Array.from({ length: 41 }, () => `${HOST} list`));
    // 39 pauses of 3 s are waited out before the 40th probe ends the step.
    assert.ok(sleeps >= 39 && sleeps <= 41, `${sleeps} timers for 41 probes`);
  });

  it('ends the same way when the server takes the connection and never answers', () => {
    const { status, stderr, ollama, sleeps } = run({ failures: 0, hangs: true, tick: 0.05 });
    assert.equal(status, 1);
    assert.match(stderr, /ollama did not answer at http:\/\/ollama:11434 within 120 s, not pulling/);
    // Every probe, the one for the error text included, is ended by its timer.
    assert.deepEqual(ollama, Array.from({ length: 41 }, () => `${HOST} list`));
    assert.equal(sleeps, 41);
  });
});

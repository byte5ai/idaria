/**
 * The embeddings overlay (#2968): the `ollama-init` wait loop, run for real.
 *
 * The loop probed the server with `wget`, which the Ollama image does not
 * ship. The "not found" was discarded, so the loop always slept its full
 * budget and then pulled without knowing whether the server was up. This
 * suite takes the script out of the compose file and runs it in `sh` with a
 * stub `ollama` (and a stub `sleep`) first on PATH, so it pins the behaviour:
 * the only probe is the `ollama` CLI, the pull starts as soon as the server
 * answers and never before, and a server that stays away ends the step with a
 * clear message and a non-zero exit.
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

/**
 * Runs the init script with a stub `ollama` whose `list` fails `failures`
 * times before it succeeds. Every call of a stub is appended to a log.
 */
function run(failures: number): { status: number | null; stderr: string; calls: string[] } {
  const dir = mkdtempSync(join(tmpdir(), 'ollama-init-'));
  dirs.push(dir);
  const log = join(dir, 'calls.log');
  const counter = join(dir, 'count');
  writeFileSync(counter, '0');
  writeFileSync(
    join(dir, 'ollama'),
    [
      '#!/bin/sh',
      `echo "$OLLAMA_HOST $*" >> "${log}"`,
      'if [ "$1" = "list" ]; then',
      `  n=$(cat "${counter}")`,
      `  echo $((n + 1)) > "${counter}"`,
      `  if [ "$n" -lt ${failures} ]; then echo "Error: could not connect to ollama server" >&2; exit 1; fi`,
      'fi',
      'exit 0',
      '',
    ].join('\n'),
  );
  writeFileSync(join(dir, 'sleep'), `#!/bin/sh\necho "sleep $*" >> "${log}"\n`);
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
  return { status: result.status, stderr: result.stderr, calls };
}

const HOST = 'http://ollama:11434';

describe('docker-compose.embeddings.yaml: ollama-init (#2968)', () => {
  it('runs the script through sh in the Ollama image', () => {
    assert.deepEqual(entrypoint.slice(0, 2), ['sh', '-c']);
    assert.match(String(init['image']), /^ollama\/ollama:/);
  });

  it('pulls at once when the server already answers', () => {
    const { status, calls } = run(0);
    assert.equal(status, 0);
    assert.deepEqual(calls, [`${HOST} list`, `${HOST} pull nomic-embed-text`]);
  });

  it('waits only until the server answers, then pulls', () => {
    const { status, calls } = run(2);
    assert.equal(status, 0);
    assert.deepEqual(calls, [
      `${HOST} list`,
      'sleep 3',
      `${HOST} list`,
      'sleep 3',
      `${HOST} list`,
      `${HOST} pull nomic-embed-text`,
    ]);
  });

  it('fails with a clear message and no pull when the server never answers', () => {
    const { status, stderr, calls } = run(1_000_000);
    assert.equal(status, 1);
    assert.match(stderr, /ollama did not answer at http:\/\/ollama:11434 within 120 s, not pulling/);
    assert.match(stderr, /could not connect to ollama server/);
    assert.ok(!calls.some((call) => call.includes('pull')), 'no pull without a server');
    assert.ok(!calls.some((call) => /^(wget|curl) /.test(call)), 'no probe the image cannot run');
    // 39 waits of 3 s before the 40th failed probe ends the step: under 120 s.
    assert.equal(calls.filter((call) => call === 'sleep 3').length, 39);
  });
});

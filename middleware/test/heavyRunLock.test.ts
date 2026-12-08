import { strict as assert } from 'node:assert';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('../scripts/heavy-run.mjs', import.meta.url));

describe('scripts/heavy-run.mjs', () => {
  let dir: string;
  const children: ChildProcessWithoutNullStreams[] = [];

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'heavy-run-'));
  });
  afterEach(() => {
    for (const child of children.splice(0)) child.kill('SIGTERM');
    rmSync(dir, { recursive: true, force: true });
  });

  function run(code: string, env: Record<string, string> = {}, extra: string[] = []) {
    const base: NodeJS.ProcessEnv = { ...process.env, IDARIA_HEAVY_RUN_DIR: dir, IDARIA_HEAVY_RUN_POLL_MS: '20' };
    // The suite itself runs under CI or under a held slot; neither applies here.
    delete base['CI'];
    delete base['IDARIA_HEAVY_RUN_HELD'];
    delete base['IDARIA_TEST_CONCURRENCY'];
    const child = spawn(process.execPath, [SCRIPT, process.execPath, '-e', code, '--', ...extra], {
      env: { ...base, ...env },
    });
    children.push(child);
    let output = '';
    child.stdout.on('data', (chunk) => (output += String(chunk)));
    child.stderr.on('data', (chunk) => (output += String(chunk)));
    const done = new Promise<number | null>((resolve) => child.on('close', resolve));
    return { child, done, output: () => output };
  }

  async function until(condition: () => boolean) {
    const deadline = Date.now() + 20_000;
    while (!condition()) {
      assert.ok(Date.now() < deadline, 'timed out');
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }

  const slots = () => (existsSync(dir) ? readdirSync(dir).filter((name) => name.startsWith('slot-')) : []);
  const sleeper = 'console.log("started"); setInterval(() => {}, 1000)';

  it('lets two runs in and makes the third wait for a free slot', async () => {
    const first = run(sleeper);
    const second = run(sleeper);
    await until(() => first.output().includes('started') && second.output().includes('started'));
    const third = run('console.log("third ran")');
    await until(() => third.output().includes('warte auf Slot'));
    assert.ok(!third.output().includes('third ran'));
    first.child.kill('SIGINT');
    assert.equal(await third.done, 0);
    assert.ok(third.output().includes('third ran'));
  });

  it('frees the slot after a failing command and after a signal', async () => {
    assert.equal(await run('process.exit(3)').done, 3);
    assert.deepEqual(slots(), []);
    const interrupted = run(sleeper);
    await until(() => interrupted.output().includes('started'));
    interrupted.child.kill('SIGTERM');
    await interrupted.done;
    assert.deepEqual(slots(), []);
  });

  it('takes over slots of dead processes and slots older than two hours', async () => {
    const dead = { token: 'a', pid: 2 ** 30, startedAt: Date.now() };
    const old = { token: 'b', pid: process.pid, startedAt: Date.now() - 3 * 60 * 60 * 1000 };
    writeFileSync(path.join(dir, 'slot-1.json'), JSON.stringify(dead));
    writeFileSync(path.join(dir, 'slot-2.json'), JSON.stringify(old));
    const next = run('0');
    assert.equal(await next.done, 0);
    assert.ok(!next.output().includes('warte'));
  });

  it('stays out of the image build, which has no scripts/heavy-run.mjs', () => {
    const dockerfile = readFileSync(new URL('../../Dockerfile', import.meta.url), 'utf8');
    assert.match(dockerfile, /^RUN npm run build:unlocked /m);
    assert.doesNotMatch(dockerfile, /^RUN .*npm run build(?![:\w])/m);
  });

  it('takes no slot in CI', async () => {
    assert.equal(await run('0', { CI: 'true' }).done, 0);
    assert.deepEqual(slots(), []);
  });

  it('limits the test concurrency locally, never for serial runs or in CI', async () => {
    const print = 'console.log(process.argv.slice(1).join(" "))';
    const args = ['--test-concurrency=4', '--test-concurrency=1'];
    const seen = async (env: Record<string, string>) => {
      const result = run(print, env, args);
      await result.done;
      return result.output();
    };
    assert.match(await seen({}), /--test-concurrency=2 --test-concurrency=1/);
    assert.match(await seen({ IDARIA_TEST_CONCURRENCY: '3' }), /--test-concurrency=3 /);
    assert.match(await seen({ IDARIA_TEST_CONCURRENCY: '16' }), /--test-concurrency=4 --test-concurrency=1/);
    assert.match(await seen({ CI: 'true' }), /--test-concurrency=4 --test-concurrency=1/);
  });
});

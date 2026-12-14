#!/usr/bin/env node
// Local counting semaphore for heavy runs (full test suite, test:pg, build).
//
//   node scripts/heavy-run.mjs [--no-lock] <command> [args…]
//
// At most two such runs at a time across ALL worktrees of this machine: parallel
// agent sessions each starting a suite drove a 16-core machine to load 309.
// Each run also gets a test concurrency of 2 instead of 4. `--no-lock` applies
// only that (targeted runs, `npm run test:file`). With CI=true there is neither
// lock nor change: the command runs as given.
//
// A slot is a file in ~/.cache/idaria-heavy-run/ holding the owning PIDs and the
// start time. It is freed when the run ends, when its processes are gone, or
// after two hours.

import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { linkSync, mkdirSync, readFileSync, rmdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { constants, homedir } from 'node:os';
import path from 'node:path';

const SLOTS = 2;
const DEFAULT_CONCURRENCY = 2;
const MAX_CONCURRENCY = 4;
const MAX_AGE_MS = 2 * 60 * 60 * 1000;
const REAP_MUTEX_MAX_AGE_MS = 30_000;
const POLL_MS = Number(process.env.IDARIA_HEAVY_RUN_POLL_MS) || 3000;
const REMIND_MS = 60_000;
const LOCK_DIR = process.env.IDARIA_HEAVY_RUN_DIR || path.join(homedir(), '.cache', 'idaria-heavy-run');

const inCi = ['true', '1'].includes(process.env.CI ?? '');
// A heavy run started from inside another one must not wait for a second slot.
const nested = process.env.IDARIA_HEAVY_RUN_HELD === '1';

const argv = process.argv.slice(2);
const noLock = argv[0] === '--no-lock';
const [command, ...rawArgs] = noLock ? argv.slice(1) : argv;
if (!command) {
  console.error('usage: node scripts/heavy-run.mjs [--no-lock] <command> [args…]');
  process.exit(2);
}

// An unlocked `node --test` without a file argument would run the whole suite.
if (noLock && (rawArgs.at(-1) ?? '--').startsWith('--')) {
  console.error('usage: npm run test:file -- <test files…>');
  process.exit(2);
}

/**
 * Local test concurrency: 2, or `IDARIA_TEST_CONCURRENCY` up to 4. Only the
 * pinned `--test-concurrency=4` is replaced, so serial runs (=1) stay serial.
 */
function withLocalConcurrency(args) {
  if (inCi) return args;
  const wanted = process.env.IDARIA_TEST_CONCURRENCY || String(DEFAULT_CONCURRENCY);
  if (!/^[1-9]\d*$/.test(wanted)) {
    console.error(`heavy-run: IDARIA_TEST_CONCURRENCY must be a positive integer, got "${wanted}"`);
    process.exit(2);
  }
  const concurrency = Math.min(Number(wanted), MAX_CONCURRENCY);
  return args.map((arg) =>
    arg === '--test-concurrency=4' ? `--test-concurrency=${concurrency}` : arg,
  );
}

function isAlive(pid) {
  if (!Number.isInteger(pid)) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

const slotFile = (slot) => path.join(LOCK_DIR, `slot-${slot}.json`);

function readSlot(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    if (error instanceof SyntaxError) return {};
    throw error;
  }
}

const isStale = (lock) =>
  !(Date.now() - lock.startedAt < MAX_AGE_MS) || !(isAlive(lock.pid) || isAlive(lock.childPid));

/** Removes a stale slot. The mutex keeps a second waiter from removing the new owner's file. */
function reap(file) {
  const mutex = path.join(LOCK_DIR, 'reap.mutex');
  try {
    mkdirSync(mutex);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const age = Date.now() - (statSync(mutex, { throwIfNoEntry: false })?.mtimeMs ?? Date.now());
    if (age > REAP_MUTEX_MAX_AGE_MS) rmSync(mutex, { recursive: true, force: true });
    return;
  }
  try {
    const lock = readSlot(file);
    if (lock && isStale(lock)) rmSync(file, { force: true });
  } finally {
    rmdirSync(mutex);
  }
}

/** Writes the slot file atomically: complete content or no file at all. */
function claim(file, lock) {
  const draft = path.join(LOCK_DIR, `${lock.token}.tmp`);
  writeFileSync(draft, JSON.stringify(lock));
  try {
    linkSync(draft, file);
    return true;
  } catch (error) {
    if (error.code === 'EEXIST') return false;
    throw error;
  } finally {
    rmSync(draft, { force: true });
  }
}

async function acquire() {
  mkdirSync(LOCK_DIR, { recursive: true });
  const lock = { token: randomUUID(), pid: process.pid, cwd: process.cwd() };
  let remindedAt = 0;
  for (;;) {
    const holders = [];
    for (let slot = 1; slot <= SLOTS; slot += 1) {
      const file = slotFile(slot);
      const current = readSlot(file);
      if (current && isStale(current)) reap(file);
      const owned = { ...lock, startedAt: Date.now() };
      if (claim(file, owned)) return { file, lock: owned };
      holders.push(readSlot(file));
    }
    if (Date.now() - remindedAt >= REMIND_MS) {
      remindedAt = Date.now();
      console.error(`heavy-run: warte auf Slot, ${SLOTS}/${SLOTS} belegt …`);
      for (const holder of holders) {
        if (holder?.pid) console.error(`heavy-run:   PID ${holder.pid} in ${holder.cwd}`);
      }
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}

function release(held) {
  if (held && readSlot(held.file)?.token === held.lock.token) rmSync(held.file, { force: true });
}

/** `npm` goes through the running npm's JS entry, which also works on Windows. */
function resolveCommand(name, args) {
  const npmCli = process.env.npm_execpath;
  return name === 'npm' && npmCli ? [process.execPath, [npmCli, ...args]] : [name, args];
}

let held = null;
let child = null;
let signalled = false;

// Registered before waiting, so Ctrl-C never leaves a slot behind.
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, () => {
    if (!child) process.exit(128 + constants.signals[signal]);
    // The slot is freed once the child is gone; a second signal forces that.
    child.kill(signalled ? 'SIGKILL' : signal);
    signalled = true;
  });
}
process.on('exit', () => release(held));

if (!inCi && !nested && !noLock) {
  held = await acquire();
  console.error(`heavy-run: Slot ${held.file.match(/slot-(\d+)/)[1]}/${SLOTS} belegt, starte Lauf`);
}

const [bin, args] = resolveCommand(command, withLocalConcurrency(rawArgs));
child = spawn(bin, args, {
  stdio: 'inherit',
  env: held ? { ...process.env, IDARIA_HEAVY_RUN_HELD: '1' } : process.env,
});
if (held) writeFileSync(held.file, JSON.stringify({ ...held.lock, childPid: child.pid }));

child.on('error', (error) => {
  console.error(`heavy-run: could not start ${command}: ${error.message}`);
  process.exit(127);
});
child.on('exit', (code, signal) => {
  process.exit(code ?? 128 + (constants.signals[signal] ?? 0));
});

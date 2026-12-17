/**
 * TRN-13 — `PostgresMemoryStore.writeFileIfUnchanged` swaps a file's content
 * only while it still holds what the caller read, so the in-place removal of
 * a withheld answer does not lose a turn another kernel instance appended to
 * the same transcript (each instance has its own store over the one table).
 */

import { strict as assert } from 'node:assert';
import { after, describe, it } from 'node:test';

import { Pool } from 'pg';

import { runMemoryMigrations } from '../packages/harness-memory-postgres/src/migrator.js';
import { PostgresMemoryStore } from '../packages/harness-memory-postgres/src/postgresMemoryStore.js';
import { AnswerRecordGate } from '../packages/harness-agent-runtime/src/identityGuard/answerRecordGate.js';
import { SessionLogger } from '../packages/harness-agent-runtime/src/sessionLogger.js';
import { runWithAnswerRecordGate } from './_helpers/kernelBootHandlesSrc.js';
import { probePgTest } from './_helpers/pgTestDb.js';

const { url: PG_URL, reachable: pgUp } = await probePgTest({
  label: 'postgresMemoryStoreWriteIfUnchanged',
  vars: ['MEMORY_PG_TEST_URL'],
});
const pool = pgUp ? new Pool({ connectionString: PG_URL }) : undefined;
const PREFIX = `/memories/sessions/cas-${String(process.pid)}`;

after(async () => {
  if (!pool) return;
  await pool.query("DELETE FROM memory_files WHERE virtual_path LIKE $1 ESCAPE '\\'", [
    `${PREFIX.replace(/[\\%_]/g, '\\$&')}%`,
  ]);
  await pool.end();
});

describe('PostgresMemoryStore — writeFileIfUnchanged', { skip: pool ? false : 'no reachable test Postgres' }, () => {
  it('writes while the content is unchanged, and not after another append or for a missing file', async () => {
    await runMemoryMigrations(pool!);
    const store = new PostgresMemoryStore(pool!);
    const other = new PostgresMemoryStore(pool!);
    const path = `${PREFIX}-a/2026-12-17.md`;
    await store.writeFile(path, 'one\n');

    assert.equal(await store.writeFileIfUnchanged(path, 'one\n', 'ONE\n'), true);
    assert.equal(await store.readFile(path), 'ONE\n');

    await other.appendFile(path, 'two\n');
    assert.equal(await store.writeFileIfUnchanged(path, 'ONE\n', 'lost\n'), false);
    assert.equal(await store.readFile(path), 'ONE\ntwo\n');
    const size = await pool!.query<{ size_bytes: number }>('SELECT size_bytes FROM memory_files WHERE virtual_path = $1', [
      path,
    ]);
    assert.equal(size.rows[0]?.size_bytes, Buffer.byteLength('ONE\ntwo\n'));

    assert.equal(await store.writeFileIfUnchanged(`${PREFIX}-a/missing.md`, '', 'x'), false);
    assert.equal(await store.fileExists(`${PREFIX}-a/missing.md`), false);
  });

  it('a turn another instance appends while a withheld answer is removed stays in the transcript', async () => {
    await runMemoryMigrations(pool!);
    const mine = new PostgresMemoryStore(pool!);
    const logger = new SessionLogger(mine);
    const scope = `cas-${String(process.pid)}-b`;
    const { turnExternalId } = await runWithAnswerRecordGate(new AnswerRecordGate(), () =>
      logger.log({ scope, userMessage: 'Frage', assistantAnswer: 'Entwurf mit RG-0815', entityRefs: [] }),
    );
    // The other instance appends between this instance's read and its write,
    // with its own store and past this process's write queue.
    const otherInstance = new PostgresMemoryStore(pool!);
    const readFile = mine.readFile.bind(mine);
    let appended = false;
    mine.readFile = async (path: string): Promise<string> => {
      const content = await readFile(path);
      if (!appended) {
        appended = true;
        await otherInstance.appendFile(path, '\n## Andere Frage\n\nAndere Antwort\n');
      }
      return content;
    };

    await logger.withdrawTranscriptAnswer(turnExternalId);

    const files = (await mine.list(`/memories/sessions/${scope}`)).filter((e) => !e.isDirectory);
    const md = await readFile(files[0]!.virtualPath);
    assert.ok(appended);
    assert.ok(!md.includes('RG-0815'), 'the draft is gone');
    assert.ok(md.includes('Frage'), "the user's message stays");
    assert.ok(md.includes('Andere Antwort'), "the other instance's turn stays");
  });
});

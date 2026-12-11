/**
 * Every hand mutant still finds the code it mutates.
 *
 * `scripts/mutation/handMutate.mjs` replaces `find` by `replace` in a source
 * file and expects a test to fail. A rename that changes the source line but
 * not the catalog (or the other way round) makes the mutant throw "find must
 * be unique (found 0)" and the layer it guards goes unchecked without anyone
 * noticing: the admin rename did that to GV05. The mutation run is manual, so
 * this suite checks the catalog against the sources on every test run.
 */
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { MUTANTS } from '../scripts/mutation/handCatalog.mjs';

const MIDDLEWARE = path.join(fileURLToPath(new URL('.', import.meta.url)), '..');

interface Edit {
  find: string;
  replace: string;
  after?: string;
}
interface Mutant extends Partial<Edit> {
  id: string;
  file: string;
  edits?: Edit[];
}

/**
 * Mutants that did not apply before this suite existed (their `find` matches
 * nothing on main either). Listed so they stay visible; fix the catalog entry
 * and remove the id.
 */
const KNOWN_STALE = new Set(['RT03', 'RT04']);

function occurrences(source: string, edit: Edit): number {
  const scope = edit.after === undefined ? source : source.slice(Math.max(0, source.indexOf(edit.after)));
  return scope.split(edit.find).length - 1;
}

describe('hand mutation catalog — every mutant finds its code', () => {
  const mutants = MUTANTS as Mutant[];

  it('each find string occurs in its file', () => {
    const stale: string[] = [];
    for (const m of mutants) {
      const source = readFileSync(path.join(MIDDLEWARE, m.file), 'utf8');
      const edits = m.edits ?? [m as Edit];
      if (edits.some((e) => occurrences(source, e) === 0)) stale.push(m.id);
    }
    assert.deepEqual(
      stale.filter((id) => !KNOWN_STALE.has(id)),
      [],
      'these mutants no longer find the code they mutate; update `find` in scripts/mutation/handCatalog.mjs',
    );
  });

  it('a mutant listed as stale is still stale', () => {
    for (const id of KNOWN_STALE) {
      const m = mutants.find((x) => x.id === id);
      assert.ok(m, `${id} is no longer in the catalog; remove it from KNOWN_STALE`);
      const source = readFileSync(path.join(MIDDLEWARE, m.file), 'utf8');
      const edits = m.edits ?? [m as Edit];
      assert.ok(
        edits.some((e) => occurrences(source, e) === 0),
        `${id} applies again; remove it from KNOWN_STALE`,
      );
    }
  });
});

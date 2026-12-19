import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { EntryImportUrls } from '../src/plugins/entryImportUrl.js';

/**
 * Seen on a running kernel: a plugin whose activation failed was fixed,
 * its package removed and uploaded again under the same version, and the
 * activation failed with the old error until the kernel restarted. The
 * package path is `<id>/<version>`, so the new entry file had the URL of the
 * module Node had already loaded.
 */
describe('EntryImportUrls', () => {
  async function entryIn(dir: string, marker: string): Promise<string> {
    const entry = path.join(dir, 'dist', 'plugin.mjs');
    await mkdir(path.dirname(entry), { recursive: true });
    await writeFile(entry, `export const marker = ${JSON.stringify(marker)};\n`);
    return entry;
  }

  async function markerAt(url: string): Promise<string> {
    return ((await import(url)) as { marker: string }).marker;
  }

  it('a package uploaded again under the same version runs its new entry module', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'entry-import-url-'));
    try {
      const urls = new EntryImportUrls();
      const entry = await entryIn(dir, 'first upload');
      assert.equal(await markerAt(urls.urlFor(entry, 'a'.repeat(64))), 'first upload');

      await entryIn(dir, 'second upload');
      // The reason the query exists: the plain URL still answers with the
      // module loaded before.
      assert.equal(await markerAt(pathToFileURL(entry).href), 'first upload');
      assert.equal(await markerAt(urls.urlFor(entry, 'b'.repeat(64))), 'second upload');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('keeps the plain file URL for the content first imported at a path', () => {
    const urls = new EntryImportUrls();
    const entry = path.resolve('/packages/@acme/tool/1.0.0/dist/plugin.js');
    const plain = pathToFileURL(entry).href;
    assert.equal(urls.urlFor(entry, 'a'.repeat(64)), plain);
    assert.equal(urls.urlFor(entry, 'a'.repeat(64)), plain, 're-activation of the same package');
  });

  it('gives other content at that path one URL per content, and the first content its plain URL again', () => {
    const urls = new EntryImportUrls();
    const entry = path.resolve('/packages/@acme/tool/1.0.0/dist/plugin.js');
    const plain = pathToFileURL(entry).href;
    urls.urlFor(entry, 'a'.repeat(64));
    const second = urls.urlFor(entry, 'b'.repeat(64));
    assert.equal(second, `${plain}?v=${'b'.repeat(16)}`);
    assert.equal(urls.urlFor(entry, 'b'.repeat(64)), second);
    assert.equal(urls.urlFor(entry, 'a'.repeat(64)), plain);
  });

  it('uses the plain file URL for a package without a content hash (built-in packages)', () => {
    const urls = new EntryImportUrls();
    const entry = path.resolve('/app/packages/built-in/dist/plugin.js');
    assert.equal(urls.urlFor(entry, undefined), pathToFileURL(entry).href);
    assert.equal(urls.urlFor(entry, undefined), pathToFileURL(entry).href);
  });
});

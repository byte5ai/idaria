import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { splitObjectKeys } from '../src/platform/pluginDataObjects.js';
import { KERNEL_SERVICE_CALLER } from '../src/platform/serviceRegistry.js';
import { configuredAttachmentKeyPrefix } from '../src/platform/teamsAttachmentKeyPrefix.js';
import { KERNEL_CALLER_PLUGIN_ID, loadManifestFromPath } from '../src/plugins/manifestLoader.js';

const manifest = (id: string): string =>
  ['schema_version: "1"', 'identity:', `  id: "${id}"`, '  name: "X"', '  version: "1.0.0"', 'kind: tool', ''].join('\n');

describe('ADR 0446 · the kernel caller id belongs to no plugin', () => {
  it('is the id the kernel calls its own services under', () => {
    assert.equal(KERNEL_CALLER_PLUGIN_ID, KERNEL_SERVICE_CALLER.pluginId);
  });

  it('a manifest that states it is rejected; a sibling id loads', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'kernel-id-'));
    try {
      const kernel = join(dir, 'kernel.yaml');
      const sibling = join(dir, 'sibling.yaml');
      await writeFile(kernel, manifest('@idaria/core'));
      await writeFile(sibling, manifest('@idaria/core-tools'));
      assert.equal(await loadManifestFromPath(kernel, () => {}), null);
      assert.equal((await loadManifestFromPath(sibling, () => {}))?.plugin.id, '@idaria/core-tools');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('ADR 0446 · the plugin-data deletion reads the Teams prefix as its key space', () => {
  it('a prefix that overlaps a kernel root names no key: nothing is deleted', () => {
    const keys = ['web-chat/s1/a.pdf', 'documents/t/x.docx'];
    for (const prefix of ['web-chat', 'documents', 'plugins']) {
      assert.deepEqual(splitObjectKeys(keys, prefix, new Set()).toDelete, [], prefix);
    }
  });

  it('keys under a valid prefix are deleted unless they climb or are referenced', () => {
    const plan = splitObjectKeys(
      ['teams-attachments/t/c/a.png', 'teams-attachments/../web-chat/x', 'teams-attachments/t/c/b.png', 'other/x'],
      'teams-attachments/',
      new Set(['teams-attachments/t/c/b.png']),
    );
    assert.deepEqual(plan.toDelete, ['teams-attachments/t/c/a.png']);
  });

  it('several prefixes (current and recorded at the uninstall): a key under any valid one is deleted', () => {
    const plan = splitObjectKeys(
      ['teams-attachments/a', 'own-files/t/b', 'documents/c', 'other/d'],
      ['teams-attachments', 'own-files/', 'documents'],
      new Set(),
    );
    assert.deepEqual(plan.toDelete, ['teams-attachments/a', 'own-files/t/b']);
    assert.deepEqual(plan.skipped, ['documents/c', 'other/d']);
  });

  it('the setup field names the prefix the uninstall records; blank names none', () => {
    assert.equal(configuredAttachmentKeyPrefix({ teams_attachment_key_prefix: ' own-files ' }), 'own-files');
    for (const config of [{}, { teams_attachment_key_prefix: '  ' }, { teams_attachment_key_prefix: 7 }, undefined]) {
      assert.equal(configuredAttachmentKeyPrefix(config), undefined);
    }
  });
});

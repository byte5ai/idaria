/**
 * Wave R3 — the names that said "conversation" are refused or moved BY NAME:
 *
 *   - an environment variable `CONVERSATION_MESSAGES_*` that is still set
 *     refuses boot and names its successor (`src/retiredChatEnv.ts`);
 *   - the stored disclosure frequency `per_conversation` is moved to
 *     `per_chat` before any plugin reads its configuration
 *     (`src/plugins/chatStoredConfig.ts`), so an instance keeps the marking its
 *     administrator chose; the reader itself knows the new value only;
 *   - a manifest that still requires or provides a kernel service under its
 *     old name, or asks for the old blueprint addition, is rejected by the
 *     loader, and `retiredManifestNameOf` gives upload, install and boot the
 *     named refusal (`package.retired_manifest_name`,
 *     `install.retired_manifest_name`, `manifest_name_retired`; the doors
 *     themselves are proven in `retiredManifestNames.test.ts`).
 *
 * The old names are spelled here only to prove they are refused or moved.
 */

import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { AI_DISCLOSURE_FREQUENCIES, isAiDisclosureFrequency } from '../packages/harness-channel-sdk/src/disclosureFrequency.js';
import { BLUEPRINT_ADDITIONS } from '../packages/harness-agent-runtime/src/registry/blueprint.js';
import { KERNEL_PUBLISHED_SERVICE_NAMES } from '../src/platform/kernelServiceNames.js';
import { CHAT_FREQUENCY, CHAT_FREQUENCY_KEY, RETIRED_CHAT_FREQUENCY, rewriteChatStoredConfig } from '../src/plugins/chatStoredConfig.js';
import { FileInstalledRegistry } from '../src/plugins/fileInstalledRegistry.js';
import { loadManifestFromPath } from '../src/plugins/manifestLoader.js';
import { RENAMED_CHAT_ADDITIONS, RENAMED_CHAT_CAPABILITIES, renamedChatNameOf } from '../src/plugins/retiredChatManifestNames.js';
import { retiredManifestNameOf } from '../src/plugins/retiredManifestNames.js';
import { RETIRED_CHAT_ENV, retiredChatEnvIssues } from '../src/retiredChatEnv.js';

const MIDDLEWARE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

describe('wave R3 — a retired chat environment variable refuses boot', () => {
  it('names every retired variable with its successor, and only while it is set', () => {
    assert.deepEqual(
      [...RETIRED_CHAT_ENV.entries()],
      [
        ['CONVERSATION_MESSAGES_GRACE_MS', 'CHAT_MESSAGES_GRACE_MS'],
        ['CONVERSATION_MESSAGES_MAX_AGE_DAYS', 'CHAT_MESSAGES_MAX_AGE_DAYS'],
        ['CONVERSATION_MESSAGES_PURGE_INTERVAL_MS', 'CHAT_MESSAGES_PURGE_INTERVAL_MS'],
        ['CONVERSATION_MESSAGES_LISTEN', 'CHAT_MESSAGES_LISTEN'],
        ['CONVERSATION_MESSAGES_RECONCILE_INTERVAL_MS', 'CHAT_MESSAGES_RECONCILE_INTERVAL_MS'],
      ],
    );
    assert.deepEqual(retiredChatEnvIssues({ CHAT_MESSAGES_LISTEN: 'false' }), []);
    for (const [retired, successor] of RETIRED_CHAT_ENV) {
      const issues = retiredChatEnvIssues({ [retired]: 'x' });
      assert.equal(issues.length, 1);
      assert.match(issues[0]!, new RegExp(`${retired}: renamed to ${successor}\\b`));
    }
    // Set but empty is still set: it is in the deployment's configuration.
    assert.equal(retiredChatEnvIssues({ CONVERSATION_MESSAGES_LISTEN: '' }).length, 1);
  });

  it('the kernel config does not load while one is set, and loads with the new name', () => {
    const load = (extra: Record<string, string>) =>
      spawnSync(process.execPath, ['--import', 'tsx', '-e', "await import('./src/config.ts')"], {
        cwd: MIDDLEWARE_ROOT,
        env: { PATH: process.env['PATH'] ?? '', HOME: process.env['HOME'] ?? '', ...extra },
        encoding: 'utf8',
      });
    // A deployment behind a transaction pooler that had switched LISTEN off
    // must not silently get the listener back.
    const refused = load({ CONVERSATION_MESSAGES_LISTEN: 'false' });
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /Invalid configuration/);
    assert.match(refused.stderr, /CONVERSATION_MESSAGES_LISTEN: renamed to CHAT_MESSAGES_LISTEN\b/);
    const ok = load({ CHAT_MESSAGES_LISTEN: 'false', CHAT_MESSAGES_MAX_AGE_DAYS: '7' });
    assert.equal(ok.status, 0, ok.stderr);
  });

  it('the documented example names the new variables only', async () => {
    const example = await fs.readFile(path.join(MIDDLEWARE_ROOT, '.env.example'), 'utf8');
    for (const [retired, successor] of RETIRED_CHAT_ENV) {
      assert.ok(!example.includes(retired), retired);
      assert.ok(example.includes(successor), successor);
    }
  });
});

describe('wave R3 — the stored disclosure frequency of the old name is moved at boot', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'chat-stored-config-'));
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('the reader knows the new value only, so an unmoved value would fall back to the channel default', () => {
    assert.deepEqual([...AI_DISCLOSURE_FREQUENCIES], ['channel_default', 'per_answer', 'per_chat']);
    assert.equal(isAiDisclosureFrequency(CHAT_FREQUENCY), true);
    assert.equal(isAiDisclosureFrequency(RETIRED_CHAT_FREQUENCY), false);
    assert.equal(RETIRED_CHAT_FREQUENCY, 'per_conversation');
  });

  it('rewrites installed.json once: the value is moved, every other key and plugin is kept', async () => {
    const file = path.join(dir, 'installed.json');
    const entry = (id: string, config: Record<string, unknown>) => ({
      id,
      installed_version: '1.0.0',
      installed_at: '2026-12-01T00:00:00.000Z',
      status: 'active',
      config,
    });
    await fs.writeFile(
      file,
      JSON.stringify({
        version: 1,
        agents: {
          '@idaria/orchestrator': entry('@idaria/orchestrator', {
            [CHAT_FREQUENCY_KEY]: 'per_conversation',
            ai_disclosure_pause_minutes: 45,
            ai_disclosure_level: 'full',
          }),
          '@test/other': entry('@test/other', { [CHAT_FREQUENCY_KEY]: 'per_answer', note: 'per_conversation' }),
        },
      }),
    );

    const registry = new FileInstalledRegistry(file);
    await registry.load();
    const lines: string[] = [];
    assert.deepEqual(await rewriteChatStoredConfig(registry, (line) => lines.push(line)), ['@idaria/orchestrator']);
    assert.match(lines[0]!, /ai_disclosure_frequency 'per_conversation' was renamed to 'per_chat'/);

    // What a restarted kernel reads from disk.
    const reloaded = new FileInstalledRegistry(file);
    await reloaded.load();
    assert.deepEqual(reloaded.get('@idaria/orchestrator')?.config, {
      [CHAT_FREQUENCY_KEY]: 'per_chat',
      ai_disclosure_pause_minutes: 45,
      ai_disclosure_level: 'full',
    });
    assert.equal(isAiDisclosureFrequency(reloaded.get('@idaria/orchestrator')?.config[CHAT_FREQUENCY_KEY]), true);
    // Another key that merely holds the same text is not a frequency.
    assert.deepEqual(reloaded.get('@test/other')?.config, { [CHAT_FREQUENCY_KEY]: 'per_answer', note: 'per_conversation' });

    // Idempotent: the next boot changes nothing.
    assert.deepEqual(await rewriteChatStoredConfig(reloaded), []);
  });
});

describe('wave R3 — a manifest that still names a chat service or addition by its old word is refused by name', () => {
  let dir: string;
  let warn: typeof console.warn;
  let warnings: string[];
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'chat-manifest-names-'));
    warn = console.warn;
    warnings = [];
    console.warn = (...args: unknown[]) => void warnings.push(args.map(String).join(' '));
  });
  afterEach(async () => {
    console.warn = warn;
    await fs.rm(dir, { recursive: true, force: true });
  });

  const manifest = (extra: string): string => `schema_version: "1"

identity:
  id: "@test/old-chat-words"
  name: "Old chat words"
  version: "1.0.0"
  kind: "tool"
  domain: "test.retired-chat-names"
  description: "Fixture."

compat:
  core: ">=2.0 <3.0"

lifecycle:
  entry: "dist/plugin.js"

${extra}`;

  it('every successor is a name this kernel knows', () => {
    for (const successor of RENAMED_CHAT_CAPABILITIES.values()) {
      assert.ok(KERNEL_PUBLISHED_SERVICE_NAMES.has(successor), successor);
    }
    for (const successor of RENAMED_CHAT_ADDITIONS.values()) {
      assert.ok((BLUEPRINT_ADDITIONS as readonly string[]).includes(successor), successor);
    }
  });

  it('names the service, where it stands and what to write, for each of the three lists', () => {
    for (const field of ['requires', 'optional_requires', 'provides'] as const) {
      for (const [retired, successor] of RENAMED_CHAT_CAPABILITIES) {
        const found = retiredManifestNameOf({ identity: { kind: 'tool' }, [field]: ['graphPool@1', `${retired}@^2`] });
        assert.deepEqual(
          { reason: found?.reason, field: found?.field, name: found?.name, renamedTo: found?.renamedTo },
          { reason: 'retired_manifest_name', field, name: retired, renamedTo: successor },
        );
        assert.match(found!.message, new RegExp(`${field} names the service '${retired}', which is called '${successor}' since plugin-api 2\\.0\\.0`));
      }
    }
    assert.equal(renamedChatNameOf({ requires: ['chatMessages@^2', 'chatSend@^2', 'chatRosters@1'] }), undefined);
  });

  it('names the blueprint addition', () => {
    const found = retiredManifestNameOf({ identity: { kind: 'blueprint' }, blueprint: { id: 'x', omits: [], adds: ['conversation_messages'] } });
    assert.deepEqual(
      { reason: found?.reason, field: found?.field, name: found?.name, renamedTo: found?.renamedTo },
      { reason: 'retired_manifest_name', field: 'blueprint.adds', name: 'conversation_messages', renamedTo: 'chat_messages' },
    );
    assert.equal(renamedChatNameOf({ blueprint: { adds: ['chat_messages'] } }), undefined);
  });

  it('the loader rejects the manifest and says why; the corrected manifest loads', async () => {
    const file = path.join(dir, 'manifest.yaml');
    await fs.writeFile(file, manifest('requires:\n  - "conversationSend@^2"\n'));
    assert.equal(await loadManifestFromPath(file), null);
    assert.ok(
      warnings.some((line) => /manifest rejected: plugin '@test\/old-chat-words': requires names the service 'conversationSend', which is called 'chatSend'/.test(line)),
      warnings.join('\n'),
    );

    await fs.writeFile(file, manifest('requires:\n  - "chatSend@^2"\n'));
    const loaded = await loadManifestFromPath(file);
    assert.equal(loaded?.plugin.id, '@test/old-chat-words');
  });
});

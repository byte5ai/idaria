import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { McpManager, type McpServerRow } from '@idaria/orchestrator';

import {
  mcpRowToConfig,
  stdioArgvFromRow,
  unfilledMcpPlaceholders,
  withStoredStdioArgv,
} from '../src/agents/subAgentToolHydration.js';

/**
 * #2531 — a stdio command line is split into arguments BEFORE config values
 * are substituted, and each value is substituted into its own argument. A
 * value with spaces, quotes or shell characters stays exactly one argument;
 * before, it was substituted into the whole line first and changed the split.
 */

const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'stdioMcpServer.mjs');

const HOSTILE_VALUES = {
  spaces: 'two words here',
  doubleQuotes: 'say "hi" --flag',
  singleQuotes: "it's 'quoted'",
  shell: '$(id); `id` | cat && echo $HOME > /tmp/x',
  dashes: '--inject --another',
  braces: '{other}',
} as const;

function stdioRow(endpoint: string, config: Record<string, unknown>): McpServerRow {
  return {
    id: '2531aaaa-0000-4000-8000-000000002531',
    name: 'argv-fixture',
    transport: 'stdio',
    endpoint,
    headers: {},
    config,
    configSchema: [],
    status: 'enabled',
    discoveredTools: [],
  } as unknown as McpServerRow;
}

describe('stdio MCP argv (#2531)', () => {
  it('keeps every config value one argument, whatever it contains', () => {
    for (const [name, value] of Object.entries(HOSTILE_VALUES)) {
      const argv = stdioArgvFromRow('npx -y @scope/pkg --value {v} --tail', { v: value });
      assert.deepEqual(argv, ['npx', '-y', '@scope/pkg', '--value', value, '--tail'], name);
    }
  });

  it('substitutes inside an argument and inside a quoted argument', () => {
    const argv = stdioArgvFromRow('srv --name={n} "--label {n}" \'{n}\'', { n: 'a b "c"' });
    assert.deepEqual(argv, ['srv', '--name=a b "c"', '--label a b "c"', 'a b "c"']);
  });

  it('leaves unknown placeholders and is a no-op without config', () => {
    assert.deepEqual(stdioArgvFromRow('srv {missing} x', { other: 'y' }), ['srv', '{missing}', 'x']);
    assert.deepEqual(stdioArgvFromRow('srv "a b"', undefined), ['srv', 'a b']);
  });

  it('drops an argument only an empty value made empty, keeps a literal empty one', () => {
    assert.deepEqual(stdioArgvFromRow('srv --flag {opt} tail', { opt: '' }), ['srv', '--flag', 'tail']);
    assert.deepEqual(stdioArgvFromRow('srv "" tail', {}), ['srv', '', 'tail']);
  });

  it('no longer lets one value stand for several arguments', () => {
    assert.deepEqual(stdioArgvFromRow('srv {args}', { args: '--a --b' }), ['srv', '--a --b']);
  });

  it('gives a plugin-built stdio config the stored row argv (ctx.mcp)', () => {
    const stored = stdioRow('srv --v {v}', { v: 'x y' });
    const pluginCfg = { id: stored.id, name: stored.name, transport: 'stdio' as const, endpoint: 'srv --v {v}' };
    assert.deepEqual(withStoredStdioArgv(pluginCfg, stored).argv, ['srv', '--v', 'x y']);
    assert.equal(withStoredStdioArgv(pluginCfg, undefined), pluginCfg);
    const httpCfg = { ...pluginCfg, transport: 'http' as const };
    assert.equal(withStoredStdioArgv(httpCfg, stored), httpCfg);
  });

  it('never fills a placeholder from Object.prototype', () => {
    assert.deepEqual(stdioArgvFromRow('srv {constructor} {toString}', {}), ['srv', '{constructor}', '{toString}']);
  });

  it('finds unfilled placeholders in the template, not in filled values', () => {
    // A JSON value has braces; it is data, not an unfilled placeholder.
    assert.deepEqual(unfilledMcpPlaceholders('srv --json {j}', { j: '{"a":1}' }, {}), []);
    assert.deepEqual(unfilledMcpPlaceholders('srv {a} {b} {a} {s}', { a: 'x' }, { s: true }), ['{b}']);
    assert.deepEqual(unfilledMcpPlaceholders('srv {a}', { a: null }, {}), ['{a}']);
    assert.deepEqual(unfilledMcpPlaceholders('srv {constructor}', {}, {}), ['{constructor}']);
  });

  it('does not substitute a value into another value', () => {
    // `{other}` inside a value is data, not a second placeholder.
    const argv = stdioArgvFromRow('srv {a}', { a: '{b}', b: 'secret' });
    assert.deepEqual(argv, ['srv', '{b}']);
  });

  it('mcpRowToConfig carries argv for stdio rows only', () => {
    const stdio = mcpRowToConfig(stdioRow('srv --v {v}', { v: 'x y' }));
    assert.deepEqual(stdio.argv, ['srv', '--v', 'x y']);
    const http = mcpRowToConfig({
      ...stdioRow('https://{h}.example.com/mcp', { h: 'acme' }),
      transport: 'http',
    } as McpServerRow);
    assert.equal(http.argv, undefined);
    assert.equal(http.endpoint, 'https://acme.example.com/mcp');
  });

  it('spawns the child with exactly the substituted argv', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'idaria-mcp-argv-'));
    const marker = join(dir, 'argv.log');
    const manager = new McpManager();
    const value = HOSTILE_VALUES.shell + ' ' + HOSTILE_VALUES.doubleQuotes;
    // Quoted: process.execPath may live under a path with spaces.
    const row = stdioRow(`"${process.execPath}" "${FIXTURE}" --value {v} --name={n}`, {
      v: value,
      n: HOSTILE_VALUES.singleQuotes,
    });
    try {
      const cfg = {
        ...mcpRowToConfig(row),
        env: { MCP_FIXTURE_MARKER: marker, MCP_FIXTURE_MODE: 'ok' },
      };
      assert.equal(await manager.callTool(cfg, 'ping', {}), 'pong');
      const line = (await readFile(marker, 'utf8')).split('\n').find((l) => l.startsWith('argv '));
      assert.ok(line, 'the fixture must report its argv');
      assert.deepEqual(JSON.parse(line.slice('argv '.length)), [
        '--value',
        value,
        `--name=${HOSTILE_VALUES.singleQuotes}`,
      ]);
    } finally {
      await manager.closeAll();
      await rm(dir, { recursive: true, force: true });
    }
  });
});

/**
 * #1451 — composition-root wiring for the uninstall of a provider plugin that
 * shadowed a BUILT-IN provider id.
 *
 * `llmProviderBuiltinShadowing.test.ts` proves the catalog restores the bundled
 * descriptor. That alone leaves the running consumers on whatever they resolved
 * while the plugin was installed, and the agent runtime is rebuilt on the next
 * setup save against a provider whose models just changed underneath it. The
 * kernel therefore has to refresh discovery and rebuild the class-ref consumers
 * on the uninstall path, exactly as it already does on the install path.
 *
 * `src/index.ts` boots the whole kernel on import, so — like
 * `providerPoolInvalidation.wiring.test.ts` — this pins the wiring from the
 * source text, with line comments stripped so a commented-out call cannot
 * satisfy the checks.
 */
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const kernelRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const src = readFileSync(resolve(kernelRoot, 'src', 'index.ts'), 'utf8')
  .split('\n')
  .map((line) => line.replace(/\/\/.*$/, ''))
  .join('\n');

function body(startAnchor: string, endAnchor: string): string {
  const start = src.indexOf(startAnchor);
  assert.notEqual(start, -1, `src/index.ts no longer contains ${startAnchor}`);
  const end = src.indexOf(endAnchor, start + startAnchor.length);
  assert.notEqual(end, -1, `src/index.ts no longer contains ${endAnchor}`);
  return src.slice(start, end);
}

describe('#1451 boot wiring — uninstalling a shadowing provider plugin heals the consumers', () => {
  it('refreshes discovery and rebuilds the class-ref consumers after the restore', () => {
    const unregister = body('const unregisterProviderFromPlugin = ', '\n  };');
    assert.match(
      unregister,
      /modelCatalogSync\.refresh\(id\)/,
      'a restored built-in must re-run discovery — it is a known provider again',
    );
    assert.match(
      unregister,
      /classDefaultRebuilder\.onDefaultsChanged\(id\)/,
      'the agent runtime, fact check and extras must be rebuilt off the restored catalog',
    );
  });

  it('logs a warning when a plugin registers under a bundled provider id', () => {
    const register = body(
      'const registerProviderFromPlugin = ',
      'const unregisterProviderFromPlugin = ',
    );
    const guarded = /if \(llmProviderCatalog\.isBundled\(descriptor\.id\)\) \{\s*console\.warn\(/;
    assert.match(
      register,
      guarded,
      'taking over a built-in id was silent — it must warn, not just be detected',
    );
  });
});

describe('#3112 boot wiring — a provider id another installed plugin still declares', () => {
  it('stays in the catalog, re-registered from that plugin, so the last uninstall purges it', () => {
    const uninstall = body('const declaredProviderId = ', 'const purgeBlocker');
    assert.match(
      uninstall,
      /if \(successor !== undefined\) registerProviderFromPlugin\(successor\);/,
      'the plugin that still declares the id must serve it after the other one leaves',
    );
    assert.match(
      uninstall,
      /successor === undefined \? unregisterProviderFromPlugin\(agentId\) : undefined/,
      'only the last plugin declaring the id may drop it — else the last uninstall finds nothing to purge',
    );
  });
});

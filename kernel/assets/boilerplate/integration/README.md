# Capability-Plugin-Boilerplate (kind `integration`)

Template des Plugin Builders für Capability-Plugins, die ein externes System
mit Zugangsdaten anbinden. Claude-Guide: [CLAUDE.md](./CLAUDE.md) (der
10-Punkte-Package-Contract). Schwester-Template ohne externes System:
`../tool/`.

Ein Capability-Plugin liefert Tools, die der Administrator einzelnen Agenten
gewährt. Es hat keine Identität und keinen System-Prompt.

Referenz-Implementierungen: `kernel/packages/agent-reference-maximum/`
(alle Patterns) und `kernel/packages/agent-seo-analyst/` (kompakt).

## Layout (flach, am Package-Root)

```
manifest.yaml      # kind: integration, setup.fields, playbook, capabilities
package.json       # name = identity.id, peerDependencies, type:module
tsconfig.json      # NodeNext, rootDir:./, outDir:./dist
types.ts           # lokales PluginContext-Duplikat (Pflicht!)
client.ts          # externe API (LLM-frei, testbar)
toolkit.ts         # Capability → ToolDescriptor (Zod-Input + run)
registerTools.ts   # jedes Tool → ctx.tools.register
plugin.ts          # activate(ctx) → registerToolkit → { close() }
index.ts           # Barrel
assets/admin-ui/   # optionale Admin-UI
scripts/build-zip.mjs
```

## Build

Für den Build brauchst du Node.js ab 20.6, npm und `zip`. Ersetze die Platzhalter vor dem ersten
Aufruf im Plugin-Verzeichnis, besonders Name und Version in `package.json`.

- **Im Core** (Node 26) einmal `npm ci` in `kernel/` ausführen, bevor du die
  Vorlage nach `kernel/packages/<slug>/` kopierst.
- **Im eigenen Repository** im Plugin-Verzeichnis die Build-Abhängigkeiten
  installieren. `--legacy-peer-deps` überspringt die vom Kernel bereitgestellten
  Peers. Die Vorlage importiert Zod direkt und braucht es für die Typprüfung.

```bash
npm install --legacy-peer-deps --save-dev typescript@^5.4.0 zod@^4
```

Danach im Plugin-Verzeichnis für beide Varianten

```bash
npm exec --no -- tsc --noEmit -p tsconfig.json
node scripts/build-zip.mjs
# → out/<id>-<version>.zip
```

## Was der Kernel macht (und das Plugin nicht)

Tool-Registry und -Dispatch (`ctx.tools.register`), Grants pro Agent,
Hot-Install/Uninstall, Secret-Chain-Resolution, Logging-Prefix. Das Plugin
liefert Manifest, Client und Toolkit und bindet sich bei `activate` an die
Ziel-API.

Runtime-Contract: `kernel/src/platform/pluginContext.ts`.

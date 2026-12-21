# Capability-Plugin-Boilerplate (kind `tool`)

Template des Plugin Builders für Capability-Plugins mit lokaler Logik: kein
externes System, keine Zugangsdaten. Claude-Guide: [CLAUDE.md](./CLAUDE.md);
der vollständige Package-Contract steht in `../integration/CLAUDE.md`.

Ein Capability-Plugin liefert Tools, die der Administrator einzelnen Agenten
gewährt. Es hat keine Identität und keinen System-Prompt.

## Layout

```
manifest.yaml      # kind: tool
package.json
tsconfig.json
types.ts           # lokales PluginContext-Duplikat
toolkit.ts         # Tools mit Zod-Input + run()
registerTools.ts   # jedes Tool → ctx.tools.register
plugin.ts          # activate(ctx) → { close() }
index.ts
assets/admin-ui/   # optional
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

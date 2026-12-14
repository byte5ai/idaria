# Capability-Plugin-Boilerplate (kind `tool`) — Claude Entwickler-Guide

Dieses Verzeichnis ist das **kanonische Template** für Capability-Plugins vom
kind `tool`: lokale Logik, **kein externes System, keine Zugangsdaten**
(Beispiele: Textstatistik, Einheiten umrechnen, Formate prüfen, Scores über
Daten berechnen, die der aufrufende Agent mitgibt). Kompakte Referenz:
`kernel/packages/agent-seo-analyst/`.

Der vollständige Package-Contract (10 Punkte, PluginContext, Zod-Matrix,
Lifecycle-Budgets, Admin-UI, UI-Routes, Service-Registry) steht im
Schwester-Template **`../integration/CLAUDE.md`** und gilt hier 1:1. Dieses
Dokument nennt nur die Unterschiede.

## Was ein Capability-Plugin ist — und was nicht

Ein Capability-Plugin liefert **Tools**, die der Administrator einzelnen Agenten
gewährt (Spec 2042 §5.10, ADR-0014). Es hat **keine Identität, keinen
System-Prompt, keine eigene Model-Loop** und spricht nie mit Menschen. Rolle,
Charakter und Tonfall gehören einem Agenten (Agent Builder, `/admin/builder`).
Kein `AGENT.md`, keine `prompt_partial`-Skills, keine Manifest-Keys
`persona`/`speaker`/`personality`/`system_prompt` — der Ingest lehnt sie ab.

## Unterschiede zu `integration`

- **Kein `client.ts`**: die Tools rechnen lokal in `toolkit.ts`
  (`createToolkit({ log })`). Kein `ctx.secrets.require(...)`, kein
  `depends_on`, `setup.self_test: false`.
- **Manifest** `identity.kind: "tool"` (Codegen schreibt den Kind aus der
  Spec).
- Braucht ein Tool eine authentifizierte externe API, wechsle auf das
  `integration`-Template — einen Client nachträglich hineinzubauen verliert
  dessen Garantien.

## Layout

```
manifest.yaml      # kind: tool, playbook, capabilities
package.json       # name = identity.id, peerDependencies (zod, express, …)
tsconfig.json
types.ts           # lokales PluginContext-Duplikat (inkl. ctx.tools)
toolkit.ts         # Tools: { id, description, input: Zod, piiFields?, run }
registerTools.ts   # fester Code: jedes Tool → ctx.tools.register
plugin.ts          # activate(ctx) → registerToolkit → { close }
index.ts
assets/admin-ui/   # optionale Admin-UI
scripts/build-zip.mjs
```

## Runtime-Contract

```ts
const toolkit = createToolkit({ log: ctx.log });
const disposeTools = registerToolkit(ctx, toolkit);
return { async close() { disposeTools(); await toolkit.close(); } };
```

Registriert wird nur, solange die Aktivierung lebt (ADR 0448): nach Rollback,
Timeout (10 s für `activate()`) oder Deactivate wirft jeder registrierende
`ctx`-Aufruf `ActivationRevokedError` (`code: 'activation_revoked'`).

`registerTools.ts` registriert jedes Tool unter seiner `id`, leitet das
Input-Schema mit `z.toJSONSchema` aus dem Zod-Schema ab, parst die Eingabe
damit und gibt das Ergebnis als Text zurück (Strings 1:1, sonst JSON). Die
`piiFields` eines Tools gehen mit der Registrierung an den Kernel: die Felder
des Ergebnisses mit Personendaten (`[{ path: '[].name', idPath: '[].id',
type: 'PERSON' }]`), die die Privacy Shield immer maskiert. Jedes Feld mit
Namen, E-Mail, Telefon o. Ä. deklarieren. Was
ein Agent über das Plugin weiß, steht in den Tool-Beschreibungen und im
`playbook:` (wann nutzen, wofür nicht).

**Fehlertext:** Ein Tool, das scheitert, wirft oder gibt `Error: …` zurück; der
Kernel hält geworfenen Text zurück und schwärzt zurückgegebenen (ADR 0078). In
ein strukturiertes Ergebnis (`message`, `detail`) gehört ein stabiler `code`
und ein fester, selbst geschriebener Satz, nie `err.message` oder ein
Antwort-Body einer Fremd-API; das Original geht ins Log (`ctx.log`). Für
Kanal-Plugins ist das Vertrag (ADR 0406). Den Fehler aus `activate()` zeigt der
Kernel dem Administrator als Diagnose an: Auch dieser Text enthält nie Secrets, Tokens
oder gespeicherte Werte.

## Remote-MCP-Dienste
ADR-0418: Ein Plugin, das Tools eines MCP-Servers
aus dem kuratierten Hub-Katalog ruft, deklariert sie im Manifest (braucht
`permissions.mcp`):

```yaml
permissions:
  mcp: true
mcp_dependencies:
  - catalog_id: pleo
    tools: [pleo_search_company_expenses, pleo_get_employees]
```

`mcp_dependencies` nennt die Katalog-Dienste und die exakten Tool-Namen, die
das Plugin ruft. Es gewährt selbst nichts: der Administrator vergibt eine Tool-Liste
auf der Zustimmungsfläche des Plugins (`PUT /api/v1/admin/runtime/installed/:id/grants`,
`mcp_tools`), nie mehr als deklariert. Auf einem Server, der Plugins vorbehalten
ist (`plugin_only`), ist die Deklaration Pflicht; jedes nicht gelistete Tool wird
abgelehnt (fail closed). Ein Update, das ein Tool streicht, entzieht dessen Grant.

Welchen verbundenen Server das Plugin nutzt, wählt der Administrator über ein
Setup-Feld vom Typ `mcp_server` (auch das gewährt nichts):

```yaml
setup:
  fields:
    - key: expenses_server
      type: mcp_server
      catalog_id: pleo   # nur Server, die aus diesem Katalog-Eintrag entstanden sind
      label: { en: "Expense server", de: "Spesen-Server" }
```

Beim Speichern lehnt der Kernel ab mit `mcp_server_unavailable`,
`mcp_server_not_found` oder `mcp_server_catalog_mismatch`.

## Kernel-Services und Speicher

Ein Tool-Plugin braucht selten Kernel-Services. Wenn doch, gelten dieselben
Grenzen wie für `integration` (dort ausführlicher):

- **`memoryStore@1` (ADR-0256):** liest `core` und `_*`, ändert nur Bäume aus
  `permissions.memory.trees` (im Manifest standardmäßig `[]`). Das erste Plugin,
  das einen Baum benutzt, besitzt ihn. Eine Datei behält die Diskretions-Labels
  des Turns, der sie schrieb; wer sie liest, trägt sie (#2637). Außerhalb eines
  Turns wirft das Lesen einer gelabelten Datei `MemoryPathError`
  (`memory.labelled_outside_turn`, ADR 0436).
- **`directoryPeople@1` (ADR-0416):** `optional_requires: [directoryPeople@^1]`
  plus `permissions.directory: { resolve: [email] }`; bestätigt Adressen, listet
  nichts, Antwort nur Ids. Absender des Turns über `currentTurnPerson()`.
- **`adminDirectSend@1` (ADR-0420):** `permissions.direct_messages: { channels,
  reason }`, Grant durch den Administrator. Empfänger und Text kommen nie aus
  der Ausgabe eines Modells oder eines Agent-Schritts: Empfänger aus dem
  angebundenen System und dem Verzeichnis, Text aus Vorlagen des
  Administrators und diesen Daten.
- **`graphPool` (ADR-0255):** nur mit `permissions.sql` und Administrator-Grant,
  und nur für die eigenen Tabellen; Kernel-Tabellen wirft `SqlTableRefusedError`.
- **Kernel-Capabilities ohne Agent (ADR-0407):** `permissions.kernel_capabilities`
  (heute nur `kernel:sandbox`) wirkt erst nach dem Administrator-Grant und nur zur
  Laufzeit. In `onMigrate` gilt kein Grant: der Hook läuft beim Update, bevor
  der Administrator die neue Version bestätigt hat, und ein Kernel-Tool wird dort
  abgelehnt.
- **Zugriffsbereiche (ADR-0424):** Daten nur für einen Teil der Organisation
  bekommen einen Scope in `permissions.access_scopes` (`id`, `label`,
  `reason`). Route `ctx.routes.register(prefix, router, { auth, scope })`
  (`session`, `teams-sso`, nie mit `body: 'raw'`), feiner im Handler mit
  `requireRouteScope(req, id)` bzw. `routeScopeGuard(id)`; Tool
  `ctx.tools.register(spec, handler, { accessScope })`. **Ein Feature-Test:**
  beides nur registrieren, wenn `ctx.accessScopes` vorhanden ist (ein Kernel,
  der Routen und Tools prüft, plugin-api ab 1.135.0). `compat.core` auf
  `>=1.135.0`; ein Kernel von 1.126.0 bis 1.134.x lehnt die Registrierung ab, die
  Aktivierung scheitert sichtbar.
  Wer Zugriff bekommt, bindet der Admin; das Plugin nennt nie Personen.
  Administratoren halten jeden Scope. In einem unbeaufsichtigten Lauf
  (Routine, Trigger, Workflow, API-Key) muss der Urheber des Laufs den Scope
  halten; ein Tool, dessen Daten dort nie fließen dürfen, fragt
  `ctx.accessScopes.turnAudienceHolds(id)` und bricht bei `by: 'originator'` ab.
  Das Ergebnis behält den Scope als Diskretions-Label; danach lässt der
  Kernel im selben Turn nur noch Tools mit demselben Scope und Systeme mit
  deklarierter Leserschaft zu. Ein Scope-Tool arbeitet im eigenen Backend und
  versendet nichts auf eigenem Weg (Mail, Webhook): Versand an Personen läuft
  über die Sende-Dienste des Kernels.
  **Im Builder:** Die Spec nennt den Scope, nicht der Code. `permissions.access_scopes`
  deklariert, `tools[].access_scope`, `external_reads[].access_scope` und
  `ui_routes[].access_scope` nennen ihn. Codegen schreibt die Datei
  `accessScopes.ts` (`TOOL_ACCESS_SCOPES`, nicht von Hand ändern);
  `registerToolkit` registriert damit und lehnt die Aktivierung ab, wenn die
  Map ein Tool nennt, das das Toolkit nicht hat. Seiten mit Scope prüft der
  generierte Wächter je Aufruf über `ctx.accessScopes.routeCallerHolds`; eine
  Seite liest nur Tools ihres Scopes oder ohne Scope (`__runToolFor`). Slots
  registrieren in so einem Plugin keine Tools und Routen selbst
  (`slot_registers_unscoped`). Die Vorschau prüft keine Zugriffsbereiche und
  registriert Tools und Seiten mit Scope nicht.
- **Recall- und Kurationsdienste (ADR-0257)** sind kernel-only;
  `entityRefBus` erlaubt nur `publish`.

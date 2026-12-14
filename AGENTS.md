# AGENTS.md — Regeln für jeden Agenten in diesem Repo

Du bist ein Agent, der an diesem Repo arbeitet. Diese Regeln gelten für jede Änderung an Code, Config, Secrets, Skills oder Docs.

Das Projekt wird von **mehreren parallelen Agents** weiterentwickelt (Claude Code in verschiedenen Chats, manchmal mehrere gleichzeitig). Ohne disziplinierte Dokumentation verlieren wir innerhalb von Stunden den Überblick, welcher Zustand produktionswirksam ist.

## Kernregel: Dokumentieren ist Teil der Aufgabe, nicht ein Nice-to-have

> **Jede Änderung an Code, Schema, Secrets, Skills, Agent-Configs, Dockerfile, fly.toml, Deploy-Pipeline oder Architektur muss im gleichen Arbeitsschritt dokumentiert werden — bevor die Aufgabe als erledigt gilt.**

Ohne Doku-Update ist eine Änderung **nicht fertig**, selbst wenn der Build grün und das Deploy live ist.

## Was wo dokumentiert wird (Entscheidungs-Baum)

| Art der Änderung | Ziel-Dokument | Granularität |
|---|---|---|
| Neue Feature / Architektur-Entscheidung | `docs/kernel-agent-handoff.md` aktualisieren | Abschnitts-Level |
| Architektur-Entscheidung (echte Alternativen, bleibender Trade-off) | neues oder geändertes ADR in `docs/adr/` + Zeile im Index von `docs/adr/README.md` + Link aus der Area-Spec — siehe „ADR-Abgleich“ unten | ein ADR pro Entscheidung |
| Regel, Vertrag, Default, Limit, Fehlerverhalten, akzeptiertes Restrisiko eines Bereichs | Regel in der Area-Spec `docs/areas/<bereich>.md` (nächste freie Id), im selben PR wie der Code | eine Regel pro Aussage |
| Bugfix / Ops-Vorfall / Build-Problem | Fragment `docs/changelog.d/<YYYY-MM-DD>-<slug>.md` anlegen (ADR 0380) — **nie** direkt in `docs/CHANGELOG.md` schreiben | `###`-Überschrift + ein Absatz |
| Security-Entscheidung / Credential-Verschiebung | `docs/security-architecture.md` aktualisieren | Abschnitt |
| Neue ENV-Variable / Secret | `kernel/.env.example` + `docs/kernel-agent-handoff.md` §10 | Zeile + Erklärung |
| Neue Route / Tool / Helfer | `docs/kernel-agent-handoff.md` §3 (Execution-Layer; Routen beim jeweiligen Feature-Abschnitt). §8 ist „Skills“, nur für neue Skills | Abschnitt |
| Neue SQL-Migration | Datei in `kernel/migrations/` (Core-Serie; Subsystem-Serien wie `packages/harness-knowledge-graph-neon/src/migrations/` oder `src/conductor/migrations/` nur für deren eigene Tabellen — **nie** `src/services/graph/migrations/`, das liest kein Runner) — **plus** Changelog-Fragment mit ID und Zweck | Migration-ID |
| Neue Skill-Version | die `SKILL.md` des Skills + Changelog-Fragment | Skill-Name + Kurzzusammenfassung |
| Offener Punkt / Backlog / TODO | GitHub-Issue in `byte5ai/idaria` (nicht mehr die Roadmap im Handoff-Doc) | ein Issue pro Punkt |

Wenn die Zuordnung unklar ist: lieber in einem Changelog-Fragment notieren als gar nicht — später konsolidieren.

**Changelog = Fragmente (ADR 0380).** Jeder PR legt seinen Eintrag als eigene Datei `docs/changelog.d/<YYYY-MM-DD>-<slug>.md` an (Datum des Schreibens + Branch-Slug; Inhalt wie früher ein `[Unreleased]`-Abschnitt: `###`-Überschrift + Absatz; Anleitung in `docs/changelog.d/README.md`). `docs/CHANGELOG.md` schreibt nur ein Fold-PR (`node .github/scripts/generate-changelog.mjs fold`, Label `changelog-fold`). Der CI-Job `changelog fragment` lässt einen direkten Eintrag in `docs/CHANGELOG.md` scheitern und warnt bei Code ohne Fragment (Label `no-changelog`, wenn nichts zu notieren ist). Zwei PRs mit je einem Fragment kollidieren nie; zwei PRs unter `[Unreleased]` kollidierten immer.

## Setup für Agenten (Core + Admin-UI)

Das Produkt besteht aus zwei Repos (ADR 0364): `byte5ai/idaria` (dieses, Backend) und
`byte5ai/idaria-admin` (Admin-UI). Der Core pinnt in `admin-ui.json` den UI-Commit, den er
ausliefert. Ein Agent kann die Entwicklungsumgebung vollständig selbst aufsetzen; die Schritte
sind so geschrieben, dass sie ohne Rückfrage durchlaufen.

**Voraussetzungen prüfen, nicht annehmen:** `node -v` (26.x, siehe `.nvmrc`),
`docker compose version` (v2), `git --version`. Fehlt etwas: stoppen und melden, nichts
systemweit installieren.

**Stack aus dem Quelltext starten** (aus dem Repo-Root, in einem Worktree oder frischen Klon):

~~~bash
node scripts/admin-ui-checkout.mjs      # klont byte5ai/idaria-admin am Pin nach ./web-ui (gitignored)
docker compose -f docker-compose.yaml -f docker-compose.build.yaml up -d --build
docker compose ps                       # middleware und web-ui müssen "healthy" werden
curl -fsS http://localhost:8080/health  # Kernel, meldet version
curl -fsS http://localhost:3333/health  # UI, meldet service "idaria-admin"
docker compose logs middleware | grep "setup token"
~~~

- `kernel/.env` ist optional (`cp kernel/.env.example kernel/.env`); der Kernel startet
  ohne LLM-Key. Secrets nie ausgeben, nie committen.
- Den ersten Admin legt der Mensch im Browser an (`http://localhost:3333`, Setup-Token aus dem
  Log). Der Agent meldet Token-Zeile und URLs und stoppt dort.
- Ports sind an `127.0.0.1` gebunden. Sind 3333, 8080 oder 5432 belegt: melden, keine fremden
  Prozesse beenden.
- Aufräumen: `docker compose down` (Daten bleiben) bzw. `down -v` nur auf ausdrücklichen Wunsch.

**Nur am Kernel arbeiten:** `cd kernel && npm install && npm run dev` (Port aus `PORT`,
Default 3979; Postgres z. B. über `docker compose up -d postgres`). Gates vor einem PR:
`npm run lint`, `npm run typecheck`, `npm test` in `kernel/`.
Lokal laufen höchstens zwei schwere Läufe (`npm test`, `test:pg`, `build`) gleichzeitig über alle
Worktrees (`kernel/scripts/heavy-run.mjs`, weitere warten), daher beim Arbeiten gezielt
`npm run test:file -- <testdateien>` und die volle Suite der CI des PRs überlassen (CI-first).

**An der UI arbeiten:** nie in `./web-ui` dieses Repos committen (das ist ein Checkout am Pin).
Eigener Klon bzw. Worktree von `byte5ai/idaria-admin`, dort `cp .env.example .env.local`
(`MIDDLEWARE_URL` zeigt auf den laufenden Kernel, ohne `/api`), `npm install`, `npm run dev`
(Port 3400). Regeln und Gates stehen in dessen `AGENTS.md`/`CLAUDE.md`.

**End-to-end lokal prüfen (Kernel + UI-Worktree + Seed + Teams-Dev-Bot):**
`scripts/dev-env/idaria-dev` mit eigenem Compose-Projekt und eigenen Ports, Runbook
[`docs/local-dev.md`](docs/local-dev.md).

**UI-Änderung ausliefern:** (1) PR in `idaria-admin` mergen, (2) hier einen PR öffnen, der `ref`
in `admin-ui.json` auf den vollen 40-stelligen Commit setzt. Der CI-Job `admin-ui pin` baut das
UI-Image aus genau diesem Commit. Ändert der PR nur `admin-ui.json` (und sein Fragment in `docs/changelog.d/`), überspringt `ci.yml` die Core-Suiten (ADR 0369); der `audit`-Check wartet dann auf `admin-ui pin` und ist rot, wenn das UI-Image nicht baut. Mit `feat:`/`fix:` im Titel landet die Änderung im nächsten Release, das ein Code Owner von Hand auslöst (ADR 0453).

## Einstiegsreihenfolge für eine neue Session

1. `AGENTS.md` (dieses Dokument)
2. `docs/README.md` — Index aller Docs
3. `docs/kernel-agent-handoff.md` — Architektur + Tech-Stack + Commands. Die Datei ist rund 1 MB groß: ihre `## `-Überschriften als Inhaltsverzeichnis nutzen und die Abschnitte zum betroffenen Bereich lesen.
4. Die neuesten Fragmente in `docs/changelog.d/` (`ls -r docs/changelog.d | head -20`), dann `docs/CHANGELOG.md` — zuletzt passierte Änderungen (bremst vor Fehlern, die andere schon hatten). Einträge vom 2026-07-06 bis 2026-12-03 stehen eingefroren in `docs/changelog-journal-2026-07-06-to-2026-12-03.md`.
5. `docs/areas/README.md` — die Bereiche mit ihren Area-Specs und ADRs; Spec und ADRs zum Thema des Tasks lesen (siehe „ADR-Abgleich“)
6. Spezifisches Doc für den aktuellen Task (Security, Graph, Frontend, …)

Vor einer Code-Änderung sind Punkt 1, 2 und die für die Aufgabe relevanten Abschnitte aus Punkt 3 gelesen.

## ADR-Abgleich (verbindlich, bei jeder Anfrage)

Seit [ADR-0451](docs/adr/0451-adrs-record-decisions-area-specs-hold-the-rules.md) (Owner-Entscheidung
vom 2026-12-09) hat jeder Bereich des Repos eine Area-Spec in `docs/areas/` mit den verbindlichen
Regeln (`<PREFIX>-<n>`) und ein paar kurze ADRs in `docs/adr/` mit den Entscheidungen dahinter.
Alles in `docs/` gilt: es gibt keine ADRs mit Status `Proposed` oder `Superseded` mehr. Die
Übersicht der Bereiche steht in [`docs/areas/README.md`](docs/areas/README.md). Jede Aufgabe —
Feature, Bugfix, Refactoring, Review, Plan, auch eine reine Analyse — wird dagegen abgeglichen:

1. **Vor der Arbeit:** in `docs/areas/README.md` den betroffenen Bereich suchen, seine Spec (alle
   Teile) und die dort verlinkten ADRs lesen. Zusätzlich nach dem Konzept *und* seinen
   Bezeichnern greppen: `rg -il '<begriff>' docs/areas/ docs/adr/`. Eine zitierte ADR-Nummer
   ohne Datei steht in `docs/adr/REDIRECTS.md`.
2. **Während der Arbeit:** die Änderung hält die Regeln der Spec und die ADRs ein. Ändert der Code
   eine Regel, ändert derselbe PR die Regel in der Spec (neue Regel: nächste freie Id des
   Bereichs; Ids werden nie umnummeriert oder wiederverwendet). Wird eine Sicherheits-, Privacy-
   oder Auth-Regel gelockert, ändert derselbe PR auch das ADR, das diese Haltung festhält;
   verschärfen oder präzisieren braucht das nicht. Verlangt die Aufgabe etwas, das ein ADR
   ausschließt: stoppen und den Widerspruch benennen, nicht still dagegen bauen.
3. **ADRs ändern:** eine geänderte Entscheidung wird im ADR selbst geändert (gleiche Nummer); der
   alte Ansatz wandert unter „Considered Options“ mit dem Grund, warum er verlor, und „Changes“
   bekommt eine Zeile (Datum, PR, Grund). Eine Entscheidung, die nicht mehr gilt, wird gelöscht
   und bekommt eine Zeile in `docs/adr/REDIRECTS.md`.
4. **Neue Entscheidung:** trifft die Änderung eine Architektur-Entscheidung, die kein ADR
   festhält, gehört das ADR in **denselben** PR. Kriterien (ADR-0451): echte Alternativen mit
   bleibendem Trade-off und mindestens eines von: bereichsübergreifend, außen sichtbarer Vertrag,
   schwer umkehrbar, Sicherheits- oder Privacy-Haltung, bewusst akzeptiertes Restrisiko. Höchstens
   700 Wörter, keine Dateipfade und internen Namen (die gehören in die Spec). Reine Bugfixes mit
   nur einer sinnvollen Lösung brauchen kein ADR; ihre Regel steht in der Spec.
5. **Im Ergebnis ausweisen:** PR-Beschreibung (Abschnitt „ADR check“ im Template) und
   Abschlussbericht nennen die geprüften Spec-Regeln und ADRs und eines von: „konform“, „ändert
   Regeln <Ids>“, „neues ADR NNNN“, „ändert ADR NNNN“, „entfernt ADR NNNN“. Fehlt die Angabe,
   ist die Aufgabe nicht fertig.
6. **Abweichungen melden:** fällt beim Lesen auf, dass Code und eine Regel oder ein ADR
   auseinanderlaufen, das als Issue festhalten — auch wenn es nicht zur Aufgabe gehört.

Neues ADR: `docs/adr/0000-template.md` kopieren, nächste freie Nummer, Englisch, Zeile im Index
von `docs/adr/README.md`, Link aus der **Decisions**-Zeile der Area-Spec.
`kernel/test/adrIndexGuard.test.ts` prüft Index, Wortbudgets (ADR 700, Spec 4.000), Regel-Ids,
die Links zwischen Specs und ADRs und `REDIRECTS.md`. Der `adr-check`-Sweep im pr-flow bleibt das
Netz für alles, was trotzdem durchrutscht; er ersetzt den Abgleich pro Aufgabe nicht.

**Agentenmodell (verbindlich):** Wer Agenten, Plugins, Kanäle, Modelle, Routing, Memory,
Trigger oder Antwortdarstellung anfasst, liest vorher `docs/terminology.md` und die ADRs
0012–0022 in `docs/adr/` (virtuelle Mitarbeiter, kein Orchestrator-Agent, Plugins nur als
Lieferform, Blueprints, Model-Gateway, Konsultation, Diskretion, Trigger, Deterministic
first, native Moderatoren). Wer Moderator-Sitzungen anfasst, liest zusätzlich ADR-0026
(Lesetabelle und Link-Anfrage liegen im Kernel, Sprechererkennung setzt nie Autorschaft). Änderungen zahlen auf diese Konzepte ein; wer eine andere
Richtung braucht, schreibt ein neues ADR, das das betroffene ablöst, statt dagegen zu bauen.

**Moderator-Entscheidungen (ADR 0023, #2060/#2066):** Moderatoren dürfen Arbeitsmodi als
Moderationsmethoden haben; Route und Build lehnen für jeden Nicht-`standard`-Blueprint
Identitätsersatz ab (`workingModeIdentity.ts`, `services/workingModeContract.ts`), dazu
Neutralitätsvertrag und `requires_tools`. Einstellungen pro Agent deklariert der Blueprint
(`blueprint.agent_settings`); der Kernel validiert, speichert (`agents.blueprint_settings`)
und gibt sie als `AgentProfile.blueprintSettings` ans Plugin; nicht gesetzt = Instanz-
Einstellung des Plugins. Readiness ist pro Bot (`own_bot_channels`), Teams
wird nur für Teams geprüft. Persönlichkeitsgrenzen bleiben im Kernel (`services/moderatorContract.ts`).

**Kanal-getriggerte Workflows (ADR 0028):** Eine Nachricht an einen Bot startet nur Workflows,
deren Agent-Schritte alle als der Agent dieses Bots laufen (`ConductorEventRouter` mit
`addressedAgentForEvent`, `channelBotOwnership.ts`). Andere werden übersprungen und geloggt,
statt einen Lauf zu starten, den `assertChannelOriginAllows` am Agent-Schritt ohnehin ablehnt.
Die Schritt-Regel bleibt als zweite Linie.

**Moderator-Abnahme und Audio (ADR 0029, ADR 0031, #2068):** Die Abnahmematrix für Spec B §9
(Kriterien 1–64) liegt in `idaria-agent-facilitator` (`docs/acceptance-matrix.md`, geprüft von
`scripts/check-acceptance-matrix.mjs` in dessen CI). Wer ein Kriterium ändert oder einen
Kernel-Test aus der Matrix umbenennt, passt die Matrix an. #584 (Audio-Meeting-Source: Sidecar
als Tenant-User mit eigener Lizenz pro Agent, GPT-Live-Transcribe) ist ein eigenes Vorhaben
außerhalb von Epic #2043.

**Aufrufer eines Tools (ADR 0032):** `NativeToolCallContext.callerPrincipalId` ist die
Gesprächs-Form `user:<Kanal-User-Id>`, dieselbe wie `author.principalId` gespeicherter
Nachrichten und die Teilnehmer der Mitgliederliste. Beide Wege nutzen den einen Helfer
`chatPrincipal` (`@idaria/orchestrator`); `buildToolCallContext` wendet ihn auf Sprecher bzw.
Kanal-Identität an. `TurnOrigin.principal` ist bei Discord, Slack und Telegram die
Routing-Form aus Spec 2042 §5.3 (`user:discord-user:<id>`, `user:<e-mail>`) und zählt nur ohne
Kanal-User (Web-Chat). Wer die Routing-Form im Tool braucht, bildet sie mit
`channelUserPrincipal` aus `callerUserRef`.
Eine Audio-Quelle deklariert nur `transcribed_speech` (Vertrag `transcription@1`,
Capability-Snapshot pro Sitzung, #2077); Moderator und Engine ändern sich dafür nicht.

**Execution-Scopes (ADR 0030, #2090):** Der Kernel begrenzt `closing`-Scopes selbst: 30 Tage ab
dem Ereignis (`eventAt` beim Öffnen, nicht ab dem Öffnen), nur `CLOSING_SCOPE_PURPOSES` (nie
Moderation). Der Deadline-Wait eines `active`-Scopes braucht einen offenen `closing`-Scope
desselben Prozesses und endet spätestens mit dessen absolutem Limit. Die Teile eines Closings
(Zustellung, Bestätigung, Versand) und ihre 7-Tage-Limits bleiben im Plugin. Private Antworten
tragen `replyToMessageId` (TurnOrigin → `PrivateMessageRequest`), damit „erledigt“/„stop“ an die
Erinnerung gebunden werden; Kanal-Adapter müssen das Feld füllen.

## Task-Routing: welches Werkzeug für welche Aufgabengröße

Bevor eine Aufgabe begonnen wird: welche Größenordnung hat sie, und passt eines der vorhandenen `scripts/*.workflow.mjs`-Pipelines besser als Ad-hoc-Arbeit in der aktuellen Session?

| Umfang | Beispiel | Werkzeug |
|---|---|---|
| Einzeldatei / triviale Änderung | Typo-Fix, eine Funktion anpassen | Inline in der aktuellen Session — kein Workflow nötig |
| Ein Issue, wenige Dateien, ein Package | Bugfix in einem `kernel/packages/@idaria/*`-Package | `issue-triage.workflow.mjs` (Plan/Checklist) → `issue-implement.workflow.mjs` (Umsetzung, worktree-isoliert, zwei unabhängige Reviewer) |
| Mehrere zusammenhängende Issues / Epic | Cross-Package-Feature | `issue-cluster.workflow.mjs` (Gruppierung nach Datei-Overlap) → `wave-decompose.workflow.mjs` → `wave-implement.workflow.mjs` (cross-family adversarial review, Cato für Security) → `wave-verify.workflow.mjs` |
| Feature von woanders adaptieren | Existierendes Muster aus anderem Projekt übernehmen | `issue-adapt-plan.workflow.mjs` → `issue-adapt-build.workflow.mjs` |

Alle Skripte in `scripts/*.workflow.mjs` laufen über das `Workflow`-Tool (`Workflow({ scriptPath: "scripts/<name>.workflow.mjs", args: {...} })`), nicht als eigenständige Node-Prozesse. Keines von ihnen pusht oder merged selbstständig nach GitHub — "PR erstellen" bzw. "mergen" bleibt immer ein expliziter, von einer Top-Level-Session oder einem Menschen ausgelöster Schritt.

**Review-Kriterien referenzieren statt duplizieren:**
- Plugin-Contract (PluginContext, 10-Punkte-Package-Checklist): `kernel/assets/boilerplate/{integration,tool}/CLAUDE.md` — das ist die kanonische Quelle; `docs/harness-platform/` ist nur lokales, gitignored Scratch und darf nicht als Referenz zitiert werden.
- i18n-Regeln für Frontend-Komponenten: gelten im Admin-UI-Repo `byte5ai/idaria-admin` (dessen `AGENTS.md`/`CLAUDE.md`). Das Admin-UI liegt seit ADR 0364 nicht mehr in diesem Repo; `admin-ui.json` pinnt den ausgelieferten Commit, `node scripts/admin-ui-checkout.mjs` holt ihn nach `./web-ui` (gitignored). Eine UI-Änderung erreicht Nutzer nur über einen Pin-Bump hier.

**Bekannte offene Baustelle beim Testen:** In der Kernel-Suite gibt es Cross-File-Test-Pollution (ein Test ist isoliert grün und scheitert im vollen `npm run test`-Lauf wegen State-Leak aus einer anderen Testdatei). Bevor Build-/Test-Caching (z. B. Turborepo) für die `kernel/packages/*`-Packages eingeführt wird, sollte diese Bug-Klasse behoben werden — sonst wird nur unzuverlässiges Grün schneller ausgeliefert.

## Working in a multi-session repo

**Convention (enforced):** the main clone never receives commits. Every change — even a single-line typo fix — lands in a worktree. This is branch-agnostic: an agent whose HEAD got switched to `main` by a parallel session is caught here too, not just one that created a feature branch in the wrong tree. Enforced by the `.hooks/pre-commit` hook shipped via the engineering-standards skill.

~~~bash
git worktree add ../<repo>-<feature> -b <branch> main   # create with new branch
git worktree add ../<repo>-<feature> <existing-branch>  # or attach existing
# work in ../<repo>-<feature>/
git worktree remove ../<repo>-<feature>                 # remove the tree
git branch -D <feature>                                 # remove the branch ref (after merge or discard)
git worktree list                                       # inspect
~~~

Build artefacts (`target/`, `node_modules/`, etc.) live per worktree — first build per tree is full cost, subsequent builds are independent.

**Bypass levels** (in increasing persistence):

| Level | Effect | How |
|---|---|---|
| One-off | this commit only | `ALLOW_MAIN_TREE_BRANCH=1 git commit ...` |
| Per repo | persistent disable, other standards still apply | `git config engineering-standards.main-tree-discipline false` |
| Repo exempt | all engineering-standards disabled for this repo | `status: exempt` in `.github/engineering-standards.yml` |

### Drift signals (for any unusual main-tree work that is allowed)

- Run `git branch --show-current` before each commit and confirm it matches what you intended.
- Treat `git status` anomalies as drift signals: directories you didn't touch showing as `??`, unexpected `M` on files you didn't edit. Don't commit through that — `git reflog | head -20` first to see who moved your HEAD.
- Don't reach for `git reset --hard` reflexively; another session may have uncommitted work in the shared tree. Inspect `git stash list` and `git diff --stat` first.

## Parallele Arbeit — Kollisionen vermeiden

- **Die Hauptinstanz gehört allen.** `idaria.byte5.net` ist byte5s eigene Instanz (siehe unten). Ein Update dort ist für alle sichtbar und nicht atomar: nicht parallel zu einem anderen Agenten aktualisieren, Plugins installieren oder Konfiguration ändern, ohne das in einem Changelog-Fragment oder im Task anzukündigen.
- **Secrets-Rotation synchronisieren.** Nicht unangekündigt Secrets überschreiben — ein Agent deployt einen Proxy-Token-Rename, ein anderer Agent hält noch den alten im Skill. Kommuniziere solche Änderungen in einem Changelog-Fragment, bevor du das Secret im Key Vault oder im Vault der Instanz änderst.
- **GitHub per REST abfragen, nicht per GraphQL.** Parallele Sessions teilen sich das GraphQL-Kontingent (5.000 Punkte/Stunde pro Account); am 2026-12-03 war es zweimal erschöpft, und dann scheitern auch `gh pr ready`, `gh pr merge` und `gh pr view` (`gh pr merge` wird zum Landen nicht mehr benutzt, ADR 0437). Lesen daher über `gh api repos/byte5ai/<repo>/…` (REST, eigenes Kontingent), z. B. `gh api repos/byte5ai/idaria/pulls/<n>`, `…/commits/<sha>/check-runs`, `…/actions/runs?branch=<b>`, Listen mit `--paginate`; Squash-Merge über `gh api -X PUT repos/byte5ai/<repo>/pulls/<n>/merge -f merge_method=squash -f sha=<head>`. `gh pr`/`gh issue`-Unterbefehle und `gh api graphql` nur, wo es keinen REST-Weg gibt (Draft→ready); Stand vorher mit `gh api rate_limit --jq .resources.graphql` prüfen.
- **Git-Workflow ernst nehmen.** Das Repo liegt seit `2026-05` öffentlich auf `github.com/byte5ai/idaria`. Keine direkten Pushes auf `main` (serverseitig vom Ruleset auf `main` verhindert, ADR 0454). Alle Änderungen über Feature-Branch + PR. Conventional-Commits-Konvention gilt (siehe unten). Niemals zwei große Änderungen in einem Commit mischen — kleine, verifizierbare Schritte sind weiterhin Pflicht.

### Unsere Hauptinstanz: `idaria.byte5.net`

byte5s eigene Instanz läuft seit dem 2026-11-30 auf Azure (UI `https://idaria.byte5.net`, API `https://api.idaria.byte5.net`), siehe [ADR-0363](docs/adr/0363-byte5s-own-instance-runs-released-images-on-azure.md). Die frühere Fly-Instanz (`odoo-bot-*`) ist abgeschaltet; `scripts/fly-deploy.sh` und `docs/fly-deploy.md` gibt es nicht mehr.

- **Es läuft nur, was veröffentlicht ist.** Die Instanz zieht die Release-Images (`ghcr.io/byte5ai/idaria-*`). Ein Fix ist erst live, wenn er auf `main` gemergt, in einem Release getaggt, das ein Code Owner von Hand auslöst (`auto-release`, ADR 0453), und auf der Instanz eingespielt ist. Einen Commit-Stand (`sha-<8>`) direkt zu deployen ist nicht mehr vorgesehen.
- **Ab wann installierbar:** Ein Release wird veröffentlicht, sobald seine drei Images in der Registry liegen (`publish-release` in `auto-release.yml`, ADR-0372); der Update-Check nimmt die höchste veröffentlichte Version aus der Release-Liste. GitHubs Latest-Flag setzt der Workflow danach nach bestem Bemühen auf diese Version; scheitert das, bleibt es mit einer Warnung im Lauf auf einem älteren Release, bis das nächste Release oder der Befehl aus DEP-6 (`docs/areas/deployment.md`) es repariert. Eine Desktop-App gibt es nicht mehr (ADR 0481).
- **Update:** Admin → Update (Self-Updater mit Health-Gate und Rollback, ADR-0156). Danach prüfen: `curl -s https://api.idaria.byte5.net/health` meldet `status: "ok"` und die erwartete `version`.
- **Infrastruktur:** Bicep, cloud-init und das Betriebs-Runbook liegen lokal unter `infra/azure/` (gitignored, nicht im öffentlichen Repo). Secrets liegen im Azure Key Vault der Instanz.
- **Fly bleibt ein Deploy-Ziel des Produkts** ([`fly/deploy.sh`](fly/deploy.sh), [`docs/deployment.md`](docs/deployment.md), Fly-Engine des Updaters). Das ist Code für Betreiber und hat mit der abgeschalteten byte5-Instanz nichts zu tun.

## Anti-Pattern, die wir schon bezahlt haben

- **Doc-less Schema-Änderung**: v20-Build hat `CLAUDE_AGENT_ID` aus dem Zod-Schema entfernt, das Deployment enthielt aber noch das alte Config-Verhalten — Crashloop. Fix: Schema-Änderungen ab jetzt immer zusammen mit Changelog-Fragment + `.env.example`-Update.
- **Token in Agent-Config-YAML**: Bearer-Tokens dürfen nie im System-Prompt einer Agent-Config landen. Policy: Credentials gehören **ausschließlich** in den Deployment-Vault — siehe `docs/security-architecture.md` §1.
- **Build-Artefakt vergessen**: `tsc` kopiert keine `.sql`-Files. Fix via `kernel/scripts/copy-build-assets.mjs`. Generell: Non-TS-Assets brauchen immer einen expliziten Build-Schritt.

## Git Workflow & Engineering Standards

Diese Regeln gelten für alle AI-Agenten (Claude, Codex, Copilot, …) und für menschliche Contributors gleichermaßen. Source of truth: das `engineering-standards`-Repo des Accounts (nicht öffentlich — die hier relevanten Regeln stehen vollständig unten). Status dieses Repos: `.github/engineering-standards.yml` (`status: applied`).

- **Niemals direkt auf `main` pushen.** Feature-Branch + PR. Das Ruleset auf `main` verhindert es serverseitig; einen lokalen pre-push-Hook gibt es nicht mehr (ADR 0454).
- **Branch-Naming:** `feat/<desc>`, `fix/<desc>`, `refactor/<desc>`, `docs/<desc>`, `chore/<desc>`, `test/<desc>`, `ci/<desc>`, `perf/<desc>`, `release/vX.Y`, `dev/vX.Y.devN`.
- **Conventional Commits:** `feat:`, `fix:`, `refactor:`, `docs:`, `chore:`, `test:`, `ci:`, `perf:`, `release:`, `dev:`. Subject < 70 Zeichen, Body erklärt das **Warum** (das *Was* steht im Diff).
- **Keine `Co-Authored-By:`-Trailer für Claude, Codex, Copilot oder andere KI-Agenten.** Commits werden unter der konfigurierten Git-Identität erstellt, ohne Model-Attribution-Footer. Auch nicht als empfohlenes Format in Templates oder Hilfetexten auftauchen lassen.
- **Niemals force-push** auf geteilte Branches (besonders `main`).
- **Niemals Secrets committen** (`.env`, API-Keys, Tokens). Bei Treffer: rotiert das betroffene Secret sofort.
- **Niemals `--no-verify`.** Wenn ein Hook fehlschlägt, erst die Ursache fixen.

### Hooks aktivieren

Versioniert ist nur noch `.hooks/pre-commit` (Worktree-Disziplin, siehe oben). Aktivierung pro
Working-Tree:

```bash
git config core.hooksPath .hooks   # erledigt auch script/setup
```

Den Schutz von `main` leistet allein das Ruleset auf dem Server (ADR 0454).

### PR-Regeln

- PR-Titel < 70 Zeichen, Conventional-Prefix.
- Eine logische Änderung pro PR — kein "While I'm at it…"-Stacking.
- **Ein Approval eines Code Owners** (`.github/CODEOWNERS`) ist Pflicht (ADR 0454). Ein Push nach
  dem Approval verwirft es; den letzten Push muss jemand anderes freigeben als die Person, die ihn
  gepusht hat.
- **Größere Features:** ein Branch, ein PR. Den Draft-PR am ersten Tag öffnen, `main` mindestens
  wöchentlich hineinmergen (bei mehreren Beteiligten mergen statt rebasen), gleiche Gates wie jeder
  andere PR (`CONTRIBUTING.md`, „Larger features“).
- **Releases macht ein Code Owner von Hand** (ADR 0453): `gh workflow run auto-release.yml --ref main`.
  Ein Merge auf `main` released nichts. Der Workflow bricht ab, wenn der Auslöser nicht in
  `.github/CODEOWNERS` steht oder der Ref nicht `main` ist.
- CI muss grün sein vor Merge. Required sind die Status-Checks `middleware`, `schema` und der `audit`-Job (middleware); die Check-Namen sind eingefroren, der Ordner dahinter heißt `kernel/` (ADR 0479). Der `web-ui`-Job und sein `audit`-Leg sind mit dem Admin-UI nach `byte5ai/idaria-admin` umgezogen (ADR 0364).
- Squash-Merge ist Default; der PR-Titel wird zur Commit-Subject-Zeile (Repo-Einstellung `PR_TITLE`, ADR 0158/0437).
- **Landen (ADR 0437): grün + reviewed → REST-Squash-Merge, kein Nachziehen auf `main`.** Seit 2026-12-08 verlangt `main` nicht mehr „up to date“ (`strict` aus im Ruleset „Protect Main“, seit 2026-12-11 dem einzigen Schutz von `main`; eine klassische Branch Protection gibt es nicht mehr); die drei Required Checks und die PR-Pflicht mit dem Approval eines Code Owners bleiben und gelten auch für Admins. Erlaubt ist nur Squash-Merge. Gemergt wird per `gh api -X PUT repos/byte5ai/idaria/pulls/<n>/merge -f merge_method=squash -f sha=<head>`, nicht über `gh pr merge`. Eine koordinierende Session landet seriell: nur mit grünen Required Checks auf dem aktuellen Head (`sha`-Guard), nie bei `mergeable_state` `dirty` oder `blocked`, nie mit `update-branch`, etwa 30 s Abstand zwischen zwei Merges. **Die Merge Queue (ADR 0381, abgelöst durch ADR 0437) ist aus** (Owner-Entscheidung 2026-12-08): Einreihen geht nur über GraphQL und scheiterte bei parallelen Sessions am sekundären GraphQL-Limit. Restrisiko: zwei einzeln grüne PRs können zusammen `main` brechen — nach jedem Schub den `push`-Lauf auf `main` prüfen; ist `main` rot, stoppt das Landen sofort und ein Fix-PR geht vor. Bypass nur durch den Owner im Notfall und nur als Merge eines PRs (kein direkter Push), mit Changelog-Fragment.

## Meta

Dieses Dokument wird selbst im Changelog geführt (Fragment), wenn sich die Regeln ändern. Kein stilles Ändern der Regeln ohne Doku.

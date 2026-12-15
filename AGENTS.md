# AGENTS.md — Regeln für jeden Agenten in diesem Repo

Gilt für jede Änderung an Code, Config, Secrets, Skills oder Docs. Mehrere Agents arbeiten parallel am Repo; ohne
Dokumentation im selben Schritt ist nach Stunden unklar, was gilt.

## Kernregel

**Eine Änderung ist erst fertig, wenn ihre Dokumentation im selben PR steht** — auch bei grünem Build.

## Was wo dokumentiert wird

| Art der Änderung | Ziel |
|---|---|
| Regel, Vertrag, Default, Limit, Fehlerverhalten, Route, Tool, akzeptiertes Restrisiko | Regel in `docs/areas/<bereich>.md` (nächste freie Id), im selben PR wie der Code |
| Architektur-Entscheidung (echte Alternativen, bleibender Trade-off) | ADR in `docs/adr/` + Index-Zeile in `docs/adr/README.md` + Link aus der Area-Spec |
| Neue Komponente oder geänderter Turn-Ablauf | `docs/architecture.md` (eine Zeile) |
| Was ein Betreiber beim Update tun oder wissen muss (ENV, Schema, Config-Key, Plugin-API, Rotation) | Abschnitt `## Next release — …` in `docs/upgrading.md` ([CIP-11](docs/areas/ci-process.md#cip-11)) |
| Neue ENV-Variable / Secret | `kernel/.env.example` (Kommentar erklärt); bindender Default zusätzlich als Regel |
| Neue SQL-Migration | `kernel/migrations/` (Subsystem-Serien nur für eigene Tabellen, **nie** `src/services/graph/migrations/`) |
| Offener Punkt / TODO | GitHub-Issue in `byte5ai/idaria` |

Das Changelog sind die GitHub Releases, erzeugt aus den Commit-Subjects: der PR-Titel ist die Changelog-Zeile, die
Commit-Bodies sagen warum (der Squash-Body sammelt sie, nicht den PR-Body). Das Root-`CHANGELOG.md` verweist nur
darauf; keine Einträge.
`docs/security-architecture.md` ist nur noch ein Index alter §-Nummern; neue Regeln gehören nie dorthin.

## Einstiegsreihenfolge

1. `AGENTS.md`
2. `docs/architecture.md`: Komponenten, Code-Layout, Turn-Ablauf, Commands
3. `docs/areas/README.md`, dann Spec (alle Teile) und ADRs des Bereichs; bei Agenten, Plugins, Kanälen, Modellen,
   Routing, Memory, Triggern oder Antwortdarstellung zusätzlich `docs/terminology.md` und ADRs 0012–0022
4. Die jüngsten Änderungen: `git log --oneline -15 origin/main`

## ADR-Abgleich (verbindlich, bei jeder Anfrage)

Jeder Bereich hat eine Area-Spec mit Regeln (`<PREFIX>-<n>`) und kurze ADRs (ADR-0451). Alles in `docs/` gilt.
1. **Vorher:** Spec und ADRs des Bereichs lesen; `rg -il '<begriff>' docs/areas/ docs/adr/`. Fehlende ADR-Nummern
   stehen in `docs/adr/REDIRECTS.md`.
2. **Während:** Regeln und ADRs einhalten. Ändert der Code eine Regel, ändert derselbe PR die Regel (Ids nie
   umnummerieren oder wiederverwenden). Lockert er eine Sicherheits-, Privacy- oder Auth-Regel, ändert er auch das
   ADR. Schließt ein ADR die Aufgabe aus: stoppen und den Widerspruch benennen.
3. **ADR ändern:** im ADR selbst; der alte Ansatz wandert unter „Considered Options“, „Changes“ bekommt eine Zeile.
   Eine nicht mehr geltende Entscheidung wird gelöscht und kommt in `REDIRECTS.md`.
4. **Neues ADR** im selben PR, wenn die Entscheidung echte Alternativen hat und bereichsübergreifend, außen sichtbar,
   schwer umkehrbar, sicherheits-/privacy-relevant oder ein akzeptiertes Restrisiko ist. `docs/adr/0000-template.md`,
   Englisch, ≤700 Wörter, keine Dateipfade. Reine Bugfixes brauchen keins.
5. **Ausweisen:** PR-Beschreibung („ADR check“) und Abschlussbericht nennen geprüfte Regeln/ADRs und „konform“,
   „ändert Regeln <Ids>“, „neues/ändert/entfernt ADR NNNN“.
6. **Abweichung** zwischen Code und Regel/ADR: als Issue festhalten, auch außerhalb der Aufgabe.

`kernel/test/adrIndexGuard.test.ts` prüft Index, Wortbudgets (ADR 700, Spec 4.000), Regel-Ids, Links und Redirects.

## Setup

Zwei Repos (ADR 0364): `byte5ai/idaria` (Backend) und `byte5ai/idaria-admin` (UI); `admin-ui.json` pinnt den
UI-Commit. Voraussetzungen prüfen, nichts systemweit installieren: `node -v` (26.x, `.nvmrc`), `docker compose
version` (v2).

~~~bash
node scripts/admin-ui-checkout.mjs      # UI am Pin nach ./web-ui (gitignored, nie dort committen)
docker compose -f docker-compose.yaml -f docker-compose.build.yaml up -d --build
curl -fsS http://localhost:8080/health && curl -fsS http://localhost:3333/health
docker compose logs middleware | grep "setup token"   # ersten Admin legt der Mensch an: Token + URL melden, stoppen
~~~

- Belegte Ports (3333, 8080, 5432): melden, keine fremden Prozesse beenden. `docker compose down -v` nur auf Wunsch.
- Nur Kernel: `cd kernel && npm install && npm run dev`. Gates: `npm run lint`, `npm run typecheck`; beim Arbeiten
  `npm run test:file -- <dateien>`, die volle Suite macht die CI (höchstens zwei schwere Läufe gleichzeitig,
  `kernel/scripts/heavy-run.mjs`).
- UI-Arbeit: eigener Klon von `idaria-admin` (dessen `AGENTS.md`). Ausliefern: PR dort mergen, hier `ref` in
  `admin-ui.json` auf den 40-stelligen Commit setzen (CI-Job `admin-ui pin`, ADR 0369).
- End-to-end mit Seed und Teams-Dev-Bot: `scripts/dev-env/idaria-dev`, Runbook `docs/local-dev.md`.
- Größere Aufgaben: `scripts/*.workflow.mjs` über das `Workflow`-Tool; keines pusht oder merged.
- Plugin-Contract: `kernel/assets/boilerplate/{integration,tool}/CLAUDE.md`.

## Git und PRs

- **Worktrees:** der Haupt-Klon bekommt nie Commits (`.hooks/pre-commit`, `git config core.hooksPath .hooks`).
  `git worktree add ../<repo>-<feature> -b <branch> main`. Vor jedem Commit `git branch --show-current`; fremde
  Änderungen in `git status` sind ein Drift-Signal (`git reflog`), kein `git reset --hard`.
- Nie auf `main` pushen (Ruleset, ADR 0454), nie force-push, nie `--no-verify`, nie Secrets committen.
- Branches `feat|fix|refactor|docs|chore|test|ci|perf/<desc>`; Conventional Commits, Subject < 70 Zeichen, Body
  sagt warum. **Keine `Co-Authored-By:`-Trailer für KI-Agenten.**
- Ein PR = eine logische Änderung. Approval eines Code Owners nötig; ein späterer Push verwirft es.
- Required Checks: `middleware`, `schema`, `audit`. Landen (ADR 0437): grün + reviewed →
  `gh api -X PUT repos/byte5ai/idaria/pulls/<n>/merge -f merge_method=squash -f sha=<head>`; seriell, ~30 s
  Abstand, nie bei `dirty`/`blocked`. Danach den `push`-Lauf auf `main` prüfen; rot → Landen stoppen, Fix-PR zuerst.
- Releases löst ein Code Owner von Hand aus: `gh workflow run auto-release.yml --ref main` (ADR 0453).
- **GitHub per REST** (`gh api repos/byte5ai/<repo>/…`), nicht GraphQL: parallele Sessions teilen das Kontingent.

## Hauptinstanz `idaria.byte5.net`

Azure, zieht nur veröffentlichte Release-Images (ADR 0363): ein Fix ist live nach Merge, Release und Update über
Admin → Update (ADR 0156); danach `curl -s https://api.idaria.byte5.net/health`. Updates, Plugin-Installationen,
Konfigurations- und Secret-Änderungen dort nie parallel zu einem anderen Agenten und nur angekündigt
(Issue oder PR-Body). Infra liegt gitignored unter `infra/azure/`.

## Schon bezahlte Fehler

- Schema- oder Config-Änderung ohne Upgrade-Notiz und `.env.example`-Update → Crashloop im Deploy.
- Credentials in Prompt oder Agent-Config: nie, nur im Vault ([AUT-100](docs/areas/auth-secrets.md#aut-100)).
- `tsc` kopiert keine `.sql`- oder anderen Nicht-TS-Assets: `kernel/scripts/copy-build-assets.mjs`.


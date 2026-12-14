# Lokale Testumgebung (`idaria-dev`)

Eine wiederverwendbare Umgebung, um Kernel- und Admin-UI-Änderungen lokal end-to-end zu
prüfen, auf Wunsch mit einem echten Teams-Bot. Alles liegt in [`scripts/dev-env/`](../scripts/dev-env/),
der Einstieg ist `scripts/dev-env/idaria-dev`. Die Skripte funktionieren aus jedem
idaria-Worktree.

| Teil | Wo | Port (nur 127.0.0.1) |
|---|---|---|
| Kernel (Vault im Volume) | Docker, Compose-Projekt `idaria-dev` | 8180 |
| Postgres + pgvector | Docker, gleiches Projekt | 5442 |
| Admin-UI | `next dev` aus einem beliebigen `idaria-admin`-Worktree | 3410 |
| Tunnel (optional, für Teams) | Microsoft Dev Tunnel mit fester URL → Pfad-Filter `tunnel-gate.mjs` | 8181 (Filter) |

Die Ports sind absichtlich andere als im Produkt-Stack (`docker-compose.yaml`: 8080/5432/3333),
damit beide nebeneinander laufen. Die Anmeldungen laufen trotzdem nicht getrennt: Browser trennen
Cookies nach Host, nicht nach Port, und jeder Stack setzt dasselbe Cookie `idaria_session` für
`localhost`. Wer sich in einem Browser-Profil an einem zweiten Stack auf `localhost` anmeldet,
überschreibt die Sitzung des ersten; der meldet beim nächsten Aufruf `401 auth.invalid` und
leitet auf `/login`. Abhilfe: einen der Stacks unter einem anderen Host-Namen öffnen
(`http://127.0.0.1:3333` neben `http://localhost:3410`) oder ein eigenes Browser-Profil
nehmen. Der andere Host-Name reicht für die Passwort-Anmeldung; OAuth-Rückleitungen (Entra,
MCP-OAuth) gehen weiter an `PUBLIC_BASE_URL`, also an `localhost`. Ein unter `127.0.0.1`
gestarteter MCP-OAuth-Ablauf kommt deshalb ohne das Cookie der startenden Sitzung zurück und
endet mit `403` (die Sitzung des Rückwegs ist nicht die des Starts). Wer OAuth braucht, öffnet
den Stack unter `localhost` in einem eigenen Browser-Profil.

## Einrichtung (einmalig)

Voraussetzungen: Docker mit Compose v2, Node 26 (`.nvmrc`; über nvm, das Skript findet es selbst),
`git`, `curl`, `openssl`, `zip`. Für Teams zusätzlich die `az`-CLI (angemeldet) und
`devtunnel` (`brew install --cask devtunnel`).

~~~bash
alias idaria-dev="$PWD/scripts/dev-env/idaria-dev"   # oder in ~/.zshrc mit absolutem Pfad
idaria-dev up                                          # legt ~/.idaria-dev/ an
$EDITOR ~/.idaria-dev/dev.env                          # ANTHROPIC_API_KEY eintragen
idaria-dev reset                                       # frischer Stand mit Seed
~~~

Alle Einstellungen und Geheimnisse liegen in `~/.idaria-dev/` (Verzeichnis 0700, Dateien 0600),
nie in einem Repository. `IDARIA_DEV_HOME` verlegt das Verzeichnis.

| Datei | Inhalt |
|---|---|
| `dev.env` | deine Einstellungen; Zeilen `IDARIA_DEV_*` steuern die Skripte, alles andere geht als Umgebung an den Kernel (wie `kernel/.env`). Vorlage: `scripts/dev-env/dev.env.example` |
| `admin.env` | generierter lokaler Admin (`admin@idaria-dev.local` + Passwort) |
| `runtime.env` | bei jedem `up` erzeugt, nicht bearbeiten |
| `kernel` | zuletzt gewählte Kernel-Quelle |
| `teams-app-id`, `teams-app/` | feste Teams-App-ID und gerendertes App-Paket |

`kernel/.env` eines Worktrees wird bewusst **nicht** gelesen: Dort steht oft eine echte
Datenbank-URL.

## Alltag

| Befehl | Wirkung |
|---|---|
| `idaria-dev up` | startet Kernel und Postgres; die Daten bleiben erhalten |
| `idaria-dev up --kernel 0.255.0` | ein Release-Image von GHCR (`latest` ist Standard) |
| `idaria-dev up --kernel ~/kepler/worktrees/<idaria-worktree>` | baut das Kernel-Image aus diesem Worktree (`idaria-dev/middleware:<sha>`, beim ersten Mal einige Minuten) |
| `idaria-dev down` | stoppt, Daten bleiben |
| `idaria-dev reset [--kernel …]` | löscht beide Volumes, startet neu, verbindet Teams (falls konfiguriert) und spielt den Seed ein |
| `idaria-dev seed [--skip-routine]` | Seed einspielen oder nachziehen (idempotent) |
| `idaria-dev scenario [--skip-odoo] [--refresh-avatars] [--only-for <slug>=<principal>] [--lead-for-everyone] [--teams]` | Szenario „Geschäftsführung mit Team“ anlegen (idempotent), siehe unten |
| `idaria-dev scenario --sales [--check] [--crm-read-only] [--teams] …` | Szenario „Sales-Funnel-Team“ (Vertrieb + Chancenbert) anlegen, siehe „Sales-Szenario“ |
| `idaria-dev ui <idaria-admin-worktree>` | Admin-UI per `next dev` gegen den lokalen Kernel |
| `idaria-dev status` / `logs [kernel]` / `psql` | Zustand, Logs, SQL-Konsole zum Lesen |

Die zuletzt gewählte Kernel-Quelle merkt sich das Skript; ein späteres `up` ohne `--kernel`
nimmt sie wieder.

### Admin-UI aus einem Feature-Branch

~~~bash
idaria-dev ui ~/kepler/worktrees/idaria-admin-<branch>
open -a "Google Chrome" http://localhost:3410     # Login: admin@idaria-dev.local, Passwort in ~/.idaria-dev/admin.env
~~~

Das Skript setzt `MIDDLEWARE_URL` nur für den Prozess; die `.env.local` des Worktrees bleibt
unberührt. Fehlt `node_modules`, läuft vorher `npm ci`. Laufen zwei Sessions im selben
Worktree `next dev`, stören sie sich am gemeinsamen `.next`; dann einen eigenen Worktree nehmen.

## Schwere Läufe auf diesem Rechner

`npm test`, `npm run test:pg` und `npm run build` in `kernel/` teilen sich zwei Plätze über alle
Worktrees (`scripts/heavy-run.mjs`, Lock-Dateien in `~/.cache/idaria-heavy-run/`). Ein dritter Lauf
meldet „warte auf Slot“ und startet, sobald ein Platz frei ist; Plätze toter Prozesse und solche
älter als zwei Stunden werden übernommen. In der CI (`CI=true`) gibt es keine Sperre, und der
Docker-Build ruft `npm run build:unlocked` auf (das Sperr-Skript liegt nicht im Build-Kontext).

| Befehl bzw. Variable | Wirkung |
|---|---|
| `npm run test:file -- <testdateien>` | nur diese Testdateien, ohne Sperre (Postgres-Suiten mit `IDARIA_TEST_CONCURRENCY=1`) |
| `IDARIA_TEST_CONCURRENCY=4 npm test` | Zahl paralleler Testdateien lokal (Standard 2, höchstens 4; `test:pg` bleibt seriell) |

## Seed „Belegschaft“

`scripts/dev-env/seed.mjs` legt alles über die Administrator-API an (kein SQL) und ist idempotent.
Die Daten stehen oben in der Datei (`WORKFORCE`).

| Agent | Rolle | Verfügbarkeit | Besonderheit |
|---|---|---|---|
| Karen | Empfang/Assistenz | alle, alle Kanäle | Standard-Ansprechpartnerin für `teams`, Routine „Freitags-Rückblick“, Schedule Montag 8:00 |
| Mira | Vertrieb | Rolle `vertrieb`, nur Teams | Schedule werktags 7:30 |
| Jonas | Buchhaltung | Rolle `buchhaltung`, alle Kanäle | wird gefragt, fragt selbst nicht |
| Lea | Kundenservice | alle, Teams + Telegram | |
| Paul | Recherche | niemand | nur über Rückfragen erreichbar |
| Runde | Moderator | alle, Teams | Blueprint `moderator` |
| Otto | IT-Betrieb | Rolle `it`, Teams | deaktiviert |

Die drei Rollen sind Gruppen (ADR 0424): der Seed legt `vertrieb`, `buchhaltung` und `it` über die
Conductor-Gruppenrouten an (`seed-groups.mjs`), je mit fiktiven Mitgliedern (`…@example.com`) und
dem lokalen Admin aus `dev.env`. Ohne Gruppe erreicht `group:<key>` niemanden.

Rückfrage-Freigaben: Karen → Paul (`full`), Karen → Jonas (`aggregate`, Kontext nur `existence`),
Mira → Jonas (`redacted`, nur Teams, 20/Tag), Mira → Paul (`full`), Lea → Karen (`redacted`,
Kontext `none`). Plugin-Freigaben nimmt der Seed aus dem, was der Kernel installiert hat;
Fehlendes überspringt er mit Warnung.

Zwei Eigenheiten des Kernels, die der Seed berücksichtigt:

- **Standard-Agent:** Der Instanz-Standard darf nur Basis-Module tragen (ADR 0366). Karen ist
  deshalb Standard für den Kanal `teams`, nicht für die ganze Instanz.
- **Routinen** haben keine Anlege-Route; ein Agent legt sie mit `manage_routine` an. Der Seed
  bittet Karen in einem Web-Chat darum (ein LLM-Turn). Den Chat `idaria-dev-seed`, in den die
  Routine liefert, legt der Seed vorher an; eine pausierte Routine setzt er wieder aktiv.
  `seed --skip-routine` lässt nur diesen einen LLM-Turn aus. Einen LLM-Key braucht der Seed
  trotzdem: jeder seiner Schritte nutzt die Agenten-Routen, und ohne Provider bricht er sofort
  ab, bevor er etwas anlegt.

Die Agenten-Routen antworten ohne LLM-Key mit 503. Ein Key, der erst nach dem ersten Start in
`dev.env` landet, erreicht den Agenten-Laufzeit-Vault nicht von selbst; `seed` speichert ihn
dann über die Admin-Einstellungen.

## Szenario „Geschäftsführung mit Team“

`scripts/dev-env/scenario.mjs` (`idaria-dev scenario`) legt drei Agenten über die Administrator-API
an und ist idempotent. Die Daten stehen oben in der Datei (`SCENARIO`).

| Agent | Bereich | Persönlichkeit | Odoo |
|---|---|---|---|
| Geschäftsführung (`geschaeftsfuehrung`) | Geschäftsführung | knapp, entscheidungsorientiert, fragt ihr Team | keins |
| Buchhalter (`buchhalter`) | Finanzen | genau, zahlenorientiert, nennt nichts ohne Beleg | `@idaria/agent-odoo-accounting` |
| HR (`hr`) | Personal | zugewandt, diskret bei Personaldaten | `@idaria/agent-odoo-hr`, dazu der Privacy Shield |

Die Geschäftsführung leitet das Team Buchhalter und HR (ADR 0384). Die Team-Zuordnung ist die
Rückfrage-Freigabe (ADR 0387): Das Skript setzt für die beiden Kanten weder Schalter noch
Freigaben und nimmt solche aus früheren Läufen zurück. Ein Mitglied antwortet als es selbst
(ADR 0379) mit seinen eigenen Rechten; die Leitung hält keine Systeme ihres Teams. Die
Geschäftsführung ist kein Erstkontakt: Erreichbar ist sie nur für benannte Personen (der lokale
Admin, dazu die E-Mail-Adressen aus `IDARIA_DEV_SCENARIO_LEAD_PEOPLE` in `dev.env`) und nur in
Teams und im Web-Chat. „Für alle, alle Kanäle“ gibt es nur mit dem Schalter
`--lead-for-everyone`. Buchhalter und HR sind für niemanden direkt erreichbar: Man erreicht
das Team über die Leitung. Auf einem Kernel ohne Team-Beziehung kann die Leitung
deshalb niemanden fragen.

Profilbilder: `scripts/dev-env/avatars.mjs` zeichnet je Agent eine schlichte Büste (PNG, ohne
Abhängigkeiten, keine Fotos, kein externer Dienst). Das Skript lädt sie als rohen Body nach
`POST …/agents/<slug>/identity/avatar` (PNG, JPEG oder WebP, höchstens 2 MB; der Kernel leitet
das 192-px-Icon ab). Hat ein Agent schon ein Bild, bleibt es; `--refresh-avatars` lädt neu.

Schalter für Prüfungen: `--only-for hr=user:<e-mail>` macht einen Szenario-Agenten nur für
diese eine Person erreichbar (ein Lauf ohne Schalter stellt den Standard wieder her). `--teams`
startet für alle drei die Teams-Identität im Team `IDARIA_DEV_TEAMS_TEAM_ID`
(`POST …/agents/<slug>/teams-identity`); das legt Entra-Apps und Bots im Tenant an und gehört
deshalb nie zum Standardlauf. Voraussetzungen: `docs/teams-multi-agent-identities.md` §2.

Odoo: Das Skript installiert `@idaria/integration-odoo` und die beiden Tool-Pakete aus der
Registry und trägt die Verbindung aus `IDARIA_DEV_ODOO_URL`, `_DB`, `_LOGIN`, `_API_KEY`
(`dev.env`) ein. Alle drei Pakete lesen nur; das HR-Paket sperrt Gehälter und private Daten
serverseitig. Ohne diese Werte, oder mit `--skip-odoo`, entstehen die Agenten ohne Odoo-Werkzeuge:
Der Connector lässt sich ohne Verbindung nicht installieren, und die Tool-Pakete hängen an ihm.
Sind die Werte später da, zieht ein erneuter Lauf Installation und Freigaben nach.

Das Skript gibt jeden schreibenden Administrator-Aufruf nummeriert aus (`[api] 01 POST …`). Die
Reihenfolge ist: Plugins installieren, dann je Agent anlegen → Identität → Plugin-Freigaben →
Erreichbarkeit, danach die Team-Beziehung Geschäftsführung → Buchhalter, HR
(`PUT …/agents/<leitung>/team/members/<mitglied>`), sofern der Kernel sie kennt; sonst meldet
es das. Die Seed-Agenten fasst es nicht an.

### Zweite Umgebung neben `idaria-dev`

Selten nötig. Eine weitere Umgebung bekommt ein eigenes Verzeichnis und in dessen `dev.env`
einen eigenen Compose-Projektnamen und eigene Ports:

~~~bash
export IDARIA_DEV_HOME=~/.idaria-zwei
idaria-dev up          # legt dev.env an und bricht ab, solange IDARIA_DEV_PROJECT fehlt;
                       # dort IDARIA_DEV_PROJECT=idaria-zwei und IDARIA_DEV_KERNEL_PORT /
                       # _PG_PORT / _UI_PORT eintragen, dann erneut up
~~~

Ein anderes Verzeichnis als `~/.idaria-dev` ohne `IDARIA_DEV_PROJECT` lehnt das Skript ab: Es
würde sonst die geteilte Instanz `idaria-dev` neu aufbauen (`up`) oder löschen (`reset`). Zwei
Verzeichnisse mit demselben Projektnamen teilen sich Container und Daten.

Eigene Ports trennen nicht die Anmeldung: Beide Umgebungen teilen sich auf `localhost` das
Sitzungs-Cookie (siehe oben). Die zweite unter `http://127.0.0.1:<_UI_PORT>` oder in einem
eigenen Browser-Profil öffnen.

## Teams-Anbindung „idaria-dev“

Ein eigener Bot mit eigener Entra-App, getrennt von jeder Produktivinstanz. v1 ist **ein** Bot
für den Standard-Ansprechpartner des Kanals `teams` (Karen). Eigene Bots pro Agent über den
M365-Provisionierer brauchen zusätzlich Graph-Anwendungsrechte mit Admin-Zustimmung,
Contributor auf einer Bot-Ressourcengruppe und eine Gerätecode-Anmeldung
(siehe [`teams-multi-agent-identities.md`](teams-multi-agent-identities.md)); das ist ein
Folgepunkt.

```
Teams ──▶ Azure Bot ──▶ https://<tunnel>-8181.<region>.devtunnels.ms/api/teams/messages
      ──devtunnel──▶ 127.0.0.1:8181 (tunnel-gate, nur Teams-Pfade) ──▶ 127.0.0.1:8180 (Kernel)
```

### 1. Entra-App

~~~bash
idaria-dev azure-bot --resource-group <eigene-dev-rg>          # Plan anzeigen (Trockenlauf)
idaria-dev azure-bot --resource-group <eigene-dev-rg> --yes    # ausführen
~~~

Ohne Tunnel-URL legt der erste Lauf nur die App-Registrierung `idaria-dev` (Single Tenant)
+ Service-Principal und ein Client-Secret an (1 Jahr; landet nur in `dev.env`, mit
`IDARIA_DEV_TEAMS_TENANT_ID` und `IDARIA_DEV_TEAMS_BOT_ID`).

### 2. Tunnel mit fester URL

~~~bash
idaria-dev tunnel setup      # einmalig: persistenter Dev Tunnel, schreibt IDARIA_DEV_PUBLIC_URL
idaria-dev tunnel            # eigenes Terminal, läuft im Vordergrund
idaria-dev status            # „tunnel …: 200“
~~~

`devtunnel` meldet sich als Service-Principal der Dev-App an (kein Browser, das Secret geht
über die Umgebung, nicht über die Kommandozeile). Der Tunnel `idaria-dev` behält seine URL
`https://idaria-dev-8181.<region>.devtunnels.ms`; ungenutzt verfällt er nach 30 Tagen, dann
erneut `tunnel setup` und `azure-bot` (Endpunkt). Der Tunnel zeigt nicht auf den Kernel, sondern
auf `scripts/dev-env/tunnel-gate.mjs` (Port 8181). Das lässt nur `/api/teams/*`,
`/api/messages`, `/p/channel-teams/*` und `/health` durch; Administrator-API und Login des lokalen
Kernels bleiben privat, auch bei Pfad-Tricks wie `%2e%2e`.

### Tunnel am Leben halten (macOS, optional)

Nach Netzabbruch oder Ruhezustand bleibt `idaria-dev tunnel` mitunter tot („No route to host“) und
Teams erreicht den Kernel nicht mehr. Ein LaunchAgent des Nutzers (kein Root) prüft jede Minute
und startet nur dann neu:

~~~bash
idaria-dev watchdog install      # aus dem Haupt-Checkout, nicht aus einem Worktree
idaria-dev watchdog status       # Job, eigener Tunnel, Probe, letzte Logzeilen
idaria-dev watchdog uninstall    # Job entfernen; ein vom Watchdog gestarteter Tunnel läuft weiter
~~~

| Punkt | Verhalten |
|---|---|
| Probe | `GET <IDARIA_DEV_PUBLIC_URL>/health` über das öffentliche Netz. 2xx = gesund. `502 kernel unreachable` (Filter antwortet, Kernel nicht) und `503 {"status":"error",…}` (Kernel ohne Datenbank) gelten auch als gesund: ein Neustart des Tunnels würde nichts ändern. |
| Neustart | erst nach 2 fehlgeschlagenen Proben innerhalb von 3 min (nach Ruhezustand zählt ein alter Fehlschlag nicht), dann `idaria-dev tunnel` in eigener Prozessgruppe. Ein vom Watchdog gestarteter, hängender Tunnel wird zuerst beendet: nur dessen Prozessgruppe, und nur wenn PID **und** Startzeit in `~/.idaria-dev/tunnel.pid` noch zu einem `idaria-dev tunnel`-Prozess passen. |
| Fremde Tunnel | Belegt ein anderer Prozess den Filter-Port (`IDARIA_DEV_GATE_PORT`, 8181) oder läuft schon ein `devtunnel host` für die Tunnel-ID (z. B. von Hand gestartet), startet und beendet der Watchdog nichts und schreibt nur eine Logzeile. |
| Parallelität | Sperre `~/.idaria-dev/watchdog.lock` (mkdir mit PID, veraltete Sperren werden erkannt). |
| Dateien | `watchdog.log` (Zeitstempel, rotiert bei 1 MB), `tunnel.log` (Ausgabe des Tunnels), `tunnel.pid`, `watchdog.launchd.log`; Plist `~/Library/LaunchAgents/net.byte5.idaria-dev-tunnel-watchdog.plist`. Weder Plist noch Log enthalten Secrets; `devtunnel` meldet sich beim Start wie sonst über `dev.env` an. |
| Grenzen | Nur macOS (auf anderen Systemen bricht jeder Unterbefehl mit Fehler ab). Der Job zeigt auf den Pfad des Skripts; wird der Checkout verschoben oder gelöscht, `install` erneut ausführen. Ein Neustart kann nach einem Ruhezustand 1–2 Minuten dauern. Eine ungültige Anmeldung (abgelaufenes Bot-Secret) macht jeden Start wirkungslos: dann sieht man es in `tunnel.log`, nach 3 erfolglosen Starts wartet der Watchdog zunehmend länger (bis 30 min, Logzeile „backing off“). |
| Test ohne Wirkung | `scripts/dev-env/watchdog.test.sh` (Fake-curl, Fake-Tunnel, Temp-Verzeichnis, kein `launchctl`). |

Alternative ngrok (`IDARIA_DEV_TUNNEL=ngrok`) nur mit einer **festen** ngrok-Domain in
`IDARIA_DEV_PUBLIC_URL`; ohne reservierte Domain vergibt ngrok bei jedem Start eine neue URL.

### 3. Azure Bot

~~~bash
idaria-dev azure-bot --resource-group <eigene-dev-rg> --yes
~~~

Der zweite Lauf (jetzt mit `IDARIA_DEV_PUBLIC_URL`) legt die Ressourcengruppe, die
Azure-Bot-Ressource `bot-idaria-dev` (F0, SingleTenant, Endpunkt
`$IDARIA_DEV_PUBLIC_URL/api/teams/messages`) und den Teams-Kanal an. Weitere Läufe setzen nur
den Endpunkt neu. Von Hand geht es ebenso im Portal; dann die drei `IDARIA_DEV_TEAMS_*`-Werte
in `dev.env` eintragen.

### 4. Plugins im Kernel

~~~bash
idaria-dev up       # übernimmt TEAMS_PUBLIC_BASE_URL und MICROSOFT_APP_TYPE=SingleTenant
idaria-dev teams    # M365-Connector + channel-teams aus der Registry, Bot-Daten im Connector
~~~

Versionen pinnen: `IDARIA_DEV_M365_VERSION`, `IDARIA_DEV_CHANNEL_TEAMS_VERSION` (leer = neueste).
`reset` führt diesen Schritt selbst aus, sobald `IDARIA_DEV_TEAMS_BOT_ID` gesetzt ist.

### 5. Teams-App-Paket

~~~bash
idaria-dev teams app   # → ~/.idaria-dev/teams-app/idaria-dev-1.<rev>.<n>.zip
~~~

Gerendert aus der kanonischen Vorlage in `byte5ai/idaria-channel-teams` (`appPackage/`,
Ref über `IDARIA_DEV_TEAMS_TEMPLATE_REF`). Die Teams-App-ID wird einmal erzeugt und bleibt in
`~/.idaria-dev/teams-app-id`, damit ein neues Paket die App ersetzt statt eine zweite
anzulegen.

Hochladen: Teams → *Apps* → *Apps verwalten* → *App hochladen* → *Benutzerdefinierte App
hochladen* (Sideload, nur für dich), oder im Teams Admin Center → *Teams-Apps* → *Apps
verwalten* → *Hochladen* (für den Tenant). **Neu hochladen** nach jeder Änderung an
Domain, Bot-ID oder Vorlage: `IDARIA_DEV_APP_REVISION` in `dev.env` erhöhen, `teams app`,
dann in Teams *Aktualisieren*; Teams ersetzt ein Paket nur durch eine höhere Version.

### 6. Prüfen

Dem Bot „idaria-dev“ in Teams schreiben. `idaria-dev logs middleware` zeigt den eingehenden
Turn; im Canvas der Admin-UI (`/agents/canvas`) leuchtet die Linie Teams → Karen, solange er
läuft.

## Typische Fehler

| Symptom | Ursache und Abhilfe |
|---|---|
| `port 8180 … is taken by another process` | anderer Dienst auf dem Port: `IDARIA_DEV_KERNEL_PORT` (bzw. `_PG_PORT`, `_UI_PORT`) in `dev.env` ändern |
| Seed: `503 management_layer_unavailable` / `no_llm_access` | kein LLM-Key: `ANTHROPIC_API_KEY` in `dev.env`, dann `seed` erneut |
| Seed: `409 default_agent_base_only` | ein Agent mit Freigaben soll Instanz-Standard werden (ADR 0366); nur pro Kanal möglich |
| Seed: Routine fehlt nach dem Turn | LLM-Antwort ohne Werkzeugaufruf; `seed` erneut oder Routine im Web-Chat mit Karen anlegen |
| Routine pausiert: „web chat 'idaria-dev-seed' no longer exists“ | der Chat, in den sie liefert, fehlt; `idaria-dev seed` legt ihn an und setzt die Routine wieder aktiv |
| UI-Login schlägt nach `reset` fehl | neue Datenbank, alte Sitzung: abmelden bzw. die Cookies des Hosts löschen, unter dem die Dev-UI geöffnet war (`localhost` oder `127.0.0.1`). Das Cookie gilt für den Host, nicht für Port 3410: das Löschen meldet auch jeden anderen Stack ab, der in diesem Profil unter demselben Host läuft |
| Nach der Anmeldung an einem zweiten Stack ist die Dev-UI abgemeldet (`401 auth.invalid`, Weiterleitung auf `/login`) | beide Stacks laufen auf `localhost` und teilen sich das Cookie `idaria_session`: einen unter `127.0.0.1` öffnen oder ein eigenes Browser-Profil nehmen (siehe oben) |
| `kernel not healthy after 240s` | `idaria-dev logs middleware`; beim Worktree-Build meist ein Build- oder Migrationsfehler |
| Teams: keine Antwort, im Log nichts | Tunnel aus (`idaria-dev status`), Endpunkt am Azure Bot falsch, oder Kernel ohne `TEAMS_PUBLIC_BASE_URL` (`up` nach Ändern von `dev.env`) |
| Teams: „On it. This will take a moment.“, die Antwort kommt später | normal: ein Turn über 15 s wird als Folge-Nachricht zugestellt |
| `devtunnel`: Tunnel nicht gefunden | 30 Tage ungenutzt verfallen: `idaria-dev tunnel setup`, dann `azure-bot … --yes` |
| ngrok: `ERR_NGROK_121` (agent too old) | `brew upgrade --cask ngrok` |
| Teams: `401` / `Invalid AppId passed on token` | Bot-ID/Secret im Connector passen nicht zur Azure-Bot-Ressource, oder `MICROSOFT_APP_TYPE` nicht SingleTenant: `idaria-dev up && idaria-dev teams` |
| Teams: App-Upload abgelehnt | Sideloading im Tenant aus, oder Version nicht erhöht (`IDARIA_DEV_APP_REVISION`) |
| Teams: Rückfrage endet mit `not_connected`, Tab-Dialog zeigt `public_path.not_granted`, Log „declares `permissions.sql` but the administrator has not granted it“ | dem Plugin `@idaria/channel-teams` fehlen die Freigaben für Datenbank und `/p/channel-teams`. Eine Installation oder ein Paket-Upload erteilt sie nicht: `idaria-dev teams` holt sie nach (`ensureDeclaredGrants`), sonst Store → Plugin → Permissions. Nach jedem Plugin-Upload prüfen: `GET /api/v1/admin/runtime/installed/<id>/grants`, Feld `missing` |
| Teams: Bot antwortet „nicht verfügbar“ | Standard-Agent für `teams` fehlt oder ist nicht für dich verfügbar: `idaria-dev seed` |
| `next dev` startet mit falscher Node-Version | Node 26 per nvm installieren (`nvm install 26`); das Skript nimmt die neueste Version der Major-Linie aus `.nvmrc` |

## Aufräumen

`idaria-dev down` behält die Daten, `idaria-dev reset` setzt sie zurück. Ganz entfernen:
`docker compose -p idaria-dev down -v`, dazu `devtunnel delete idaria-dev`, `~/.idaria-dev/`
löschen und die Azure-Ressourcen (Ressourcengruppe, App-Registrierung) im Portal bzw. mit
`az group delete` / `az ad app delete`.

## Sales-Szenario

`idaria-dev scenario --sales` legt das Sales-Funnel-Team an (ADR 0384–0390,
0421). Es nutzt dasselbe Skript und dieselben Schalter wie das Management-Szenario
(`--refresh-avatars`, `--only-for`, `--lead-for-everyone`, `--teams`); die Daten stehen im Objekt
`SALES` in `scenario.mjs`. Die `[api]`-Ausgabe ist wieder der Ablauf für die Anlage auf Azure.

| Agent | Rolle | Plugins | Erreichbar |
|---|---|---|---|
| Vertrieb (`vertrieb`) | Leitung: spricht mit Menschen, plant, schreibt Nachfass-Texte; fragt jede Kunden- und Chancenfrage neu ans Team, sagt nie, was der Kollege tun würde, setzt keine Kundennamen selbst ein (Platzhalter `[Ansprechpartner]`, die Leitung sieht Antworten maskiert, ADR 0387) | keine | nur benannte Personen (lokaler Admin + `IDARIA_DEV_SCENARIO_LEAD_PEOPLE`), Teams und Web |
| Chancenbert (`chancenbert`) | Mitglied, einziger mit CRM-Zugriff: liest Kunden und Chancen, legt Chancen an und hängt Log-Notizen an, nie ohne Vorschau, die die fragende Person bestätigt | `@idaria/agent-odoo-crm`, `@idaria/plugin-privacy-shield` (`confirmBroadReach`) | wie die Leitung |

Beide sind `standard`-Agenten; die Team-Kante `vertrieb → chancenbert` ist die Rückfrage-Freigabe
(`PUT …/agents/vertrieb/team/members/chancenbert`). Odoo ist die Quelle der Wahrheit, das Memory
hält höchstens Verweise.

Zusätzlich schreibt das Skript für dieses Paar `PUT …/agents/vertrieb/consultation/grants/chancenbert`
mit `{"maxCallsPerTurn": 1}` (nach dem Aufräumen alter Freigaben, damit sie nicht wieder gelöscht wird;
das Management-Szenario schreibt keine). Begründung (ADR 0421 Regel 4): die Leitung darf Chancenbert
pro Turn nur einmal fragen, damit aus einer Schreibanfrage keine Kette von Vorschau-Rückfragen wird.
Die Zeile steht in der `[api]`-Ausgabe und gehört in die Azure-Klickanleitung. Im Web-Chat schreibt man
direkt mit Chancenbert; über den Lead (Vertrieb) läuft das Schreiben nur in Teams.

**CRM-Verbindung.** Das Skript trägt nur die CRM-Felder von `@idaria/integration-odoo` ein
(`odoo_crm_url`, `_db`, `_login`, `_api_key`, `_writes_enabled`, `_write_hosts`) aus
`IDARIA_DEV_ODOO_CRM_URL/_DB/_LOGIN/_API_KEY`. Die Werte kommen aus der Shell oder aus
`~/.idaria-dev/odoo-crm-test.env` (nur diese Schlüssel, nie ausgegeben; Vorlage in
`scripts/dev-env/dev.env.example`). Die Haupt-Odoo-Verbindung (`IDARIA_DEV_ODOO_*`, Produktiv-Odoo,
nur lesend) bleibt unberührt.

| Prüfung vor jedem Lauf (nur Lesen, nichts wird gebaut, wenn eine scheitert) | Abbruch, wenn … |
|---|---|
| Einstellungen | URL, DB, Login oder API-Key der CRM-Verbindung fehlen |
| **Host-Guard** (`odoo-crm-guard.mjs`) | der Host von `IDARIA_DEV_ODOO_CRM_URL` der Host von `IDARIA_DEV_ODOO_URL` ist, oder nicht `localhost`, `127.x`, `host.docker.internal` oder ein Compose-Service-Name ist |
| Plugins | `@idaria/integration-odoo` fehlt oder ist älter als 0.9.0, `@idaria/agent-odoo-crm` fehlt oder ist nicht vergebbar. Das Skript installiert beides **nicht** |

Nach bestandenem Guard setzt das Skript `odoo_crm_write_hosts` genau auf diesen Host und
`odoo_crm_writes_enabled` auf `true`; `--crm-read-only` lässt das Schreiben aus. Danach wartet es
bis zu 30 s, bis `@idaria/agent-odoo-crm` `active` ist (vor der CRM-Verbindung steht das Plugin
erwartungsgemäß auf `errored`, der Katalog listet es trotzdem als vergebbar), und bricht sonst vor
dem Anlegen der Agenten mit dem Aktivierungsfehler ab. `--check` nennt den aktuellen Status.
Ein erneuter Lauf schreibt die Konsultations-Freigabe an Ort und Stelle neu, statt sie erst zu löschen.
`--sales --check` führt nur die Prüfungen aus (ohne Schreibaufruf, nur die Anmeldung am Kernel) und
meldet das Ergebnis. Tests ohne Kernel und ohne Odoo: `node --test scripts/dev-env/odoo-crm-guard.test.mjs scripts/dev-env/scenario-sales.test.mjs`
(Mock-Kernel im Test).

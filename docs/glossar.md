# Glossar-Vorschlag: einheitliche Benennungen

Stand 2026-12-08. Das ist ein Vorschlag. Verbindlich bleibt [`terminology.md`](terminology.md),
bis dieser Vorschlag dort eingearbeitet ist. Begriffe, die hier nicht vorkommen, gelten
unverändert aus `terminology.md`.

Grundlage sind `terminology.md`, die 7.868 deutschen UI-Texte des Operator-UI
(`byte5ai/idaria-admin`, `messages/de/`) und die Bezeichner im Kernel-Code. Zahlen in
Klammern sind Treffer in den UI-Texten.

## Regeln

1. Englisch bleibt, wo das Wort in der Branche üblich ist (Tool, Trigger, Secret, Vault,
   Turn, Tenant, Provider). Bereinigt werden Doppelungen und Mischformen: pro Sache ein Wort.
2. Ein Wort hat eine Bedeutung. Wo ein Wort heute mehrere Dinge meint, bekommt jede
   Bedeutung ein eigenes.
3. Die Namen gelten für UI, Hilfe, Doku, Specs und Glossar und später auch für den Code,
   bis in gespeicherte Daten. Am Code ändert sich vorerst nichts; hier wird nur gesammelt.
4. Reihenfolge der Umsetzung: Glossar, dann UI-Texte, dann Code.

## Das Glossar

Die Spalte „Code“ nennt den Bezeichner, der im Kernel dafür steht, und was mit ihm geschieht:

- **ÄNDERT SICH**: entschieden. Der Code-Name wechselt, sobald der Code an der Reihe ist. Der Pfeil zeigt von heute nach künftig.
- **OFFEN**: Das Produktwort weicht vom Code-Namen ab, aber ob der Code folgt, ist nicht entschieden. Der Name hinter dem Pfeil ist nur ein Kandidat.
- Ohne Label: Der Code-Name bleibt.

Die Spalte „English“ ist der Vorschlag für die englische UI (`messages/en/`) und die englische
Doku. Abgestimmt sind bisher nur die deutschen Wörter; die englischen folgen derselben Regel
(ein Wort pro Sache) und sind als Vorschlag zu lesen. Fünf Stellen weichen vom heutigen
`terminology.md` ab: „Moderator“ und „Moderation“ statt „Facilitator“ und „Facilitation“,
„Blueprint“ statt „Archetype“, „System function“ statt „System module“, „Chat“ statt
„Conversation“, und „Clarifying question“ als neuer Begriff für die Frage des Agenten an
den Menschen. Die englischen UI-Texte sind noch nicht ausgezählt.

### Menschen

| Deutsch | English | Bedeutung | Code |
|---|---|---|---|
| Administrator | Administrator | Die Person, die eine Instanz betreibt und einrichtet. | **OFFEN** `operator` → `admin`? |
| Nutzer | User | Ein Mensch, der über einen Kanal mit Agenten arbeitet. | `user` |
| Konto | Account | Der Zugang eines Menschen zur Verwaltung. Ein Nutzer in Teams hat nicht zwingend ein Konto. | `account`, `user` |
| Gruppe | Group | Eine benannte Menge von Menschen, die der Administrator pflegt. Wählbar überall, wo Menschen ausgewählt werden: Verfügbarkeit eines Agenten, Schritt und Genehmigung im Workflow, Zugriffsbereiche eines Plugins. | **ÄNDERT SICH** `role` → `group` |
| Belegschaft | Workforce | Alle Agenten einer Instanz, dargestellt als Organigramm. | `workforce` |

### Agenten

| Deutsch | English | Bedeutung | Code |
|---|---|---|---|
| Agent | Agent | Ein virtueller Kollege mit Name, Aufgabe und Persönlichkeit. | `agent` |
| Moderator | Moderator | Ein Agent, der eine Gruppe von Menschen unparteiisch durch einen gemeinsamen Prozess führt. | **OFFEN** `facilitator` → `moderator`? |
| Team | Team | Die Agenten, die der Administrator um einen von ihnen gruppiert, die Leitung. Nur das. | `agentTeams` |
| Bereich | Area | Ein Teil der Organisation, unter dem ein Agent einsortiert ist. Nur Ordnung, keine Wirkung. | `area` |
| Bot | Bot | Das Auftreten eines Agenten in einem Kanal: sein Konto dort, mit Name und Bild. | **OFFEN** `channel identity` → `bot`? |
| Helfer | Helper | Ein Lauf innerhalb eines Agenten, der einen Teil seiner Arbeit erledigt. Hat nach außen keinen Namen. | **ÄNDERT SICH** `sub-agent` → `helper` |
| Persönlichkeit | Personality | Die einstellbare Art, wie ein Agent spricht: Ton, Ausführlichkeit, Achsen. | **ÄNDERT SICH** `persona` → `personality` |
| Arbeitsmodus | Working mode | Ein Skill, den ein Agent pro Turn wählt, um seine Arbeitsweise anzupassen. Ändert nie Name oder Persönlichkeit. | **ÄNDERT SICH** `persona_skill` → `working_mode` |
| Blueprint | Blueprint | Die feste Grundform eines Agenten (heute: Standard oder Moderator). Sie steht fest, sobald der Agent angelegt ist, und wechselt nie. Hieß bisher „Archetyp“. | **OFFEN** `archetype` → `blueprint`? |

### Was Agenten bekommen

| Deutsch | English | Bedeutung | Code |
|---|---|---|---|
| Fähigkeit | Capability | Was ein Agent bekommen kann: ein Tool, der Zugriff auf ein System, ein Skill. | `capability` |
| Tool | Tool | Eine Funktion, die ein Agent aufrufen kann. | `tool` |
| Skill | Skill | Anweisungen und Wissen, die ein Agent laden kann. | `skill` |
| Integration | Integration | Die Verbindung zu einem Fremdsystem, mit Secrets im Vault. | `integration` |
| System | System | Das angebundene Fremdsystem selbst: Odoo, Jira, Confluence. | |
| Freigabe | Grant | Die Erlaubnis, die einem Agenten eine Fähigkeit gibt. | `grant` |
| MCP-Server | MCP server | Ein externer Tool-Anbieter über das Model Context Protocol. | `mcp` |

### Plugins

| Deutsch | English | Bedeutung | Code |
|---|---|---|---|
| Plugin | Plugin | Die Lieferform: ein installierbares Paket. Sagt, wie etwas geliefert wird, nie, was es tut. | `plugin` |
| Store | Store | Der Ort in der Verwaltung, an dem man Plugins und MCP-Server sucht und installiert. | `store` |
| Quelle | Source | Woraus der Store gespeist wird. Die Standardquelle heißt mit Eigennamen „idaria Hub“. | **OFFEN** `registry`, `hub` → `source`? |
| Systemfunktion | System function | Infrastruktur von idaria selbst, die allen Agenten und Administratoren dient, egal ob in den Kernel eingebaut oder als Plugin geliefert. Beispiele: Conductor, Gedächtnis, Faktenprüfung, idaria Proof. Die Plugin-Art im Store heißt „System“. | **ÄNDERT SICH** Plugin-Art `extension` entfällt<br>**OFFEN** `system-module` → `system-function`? |

### Plattform

| Deutsch | English | Bedeutung | Code |
|---|---|---|---|
| Kernel | Kernel | Die Kernsoftware von idaria. | `kernel`<br>**OFFEN** Ordner `middleware/` → `kernel/`? |
| Instanz | Instance | Eine Installation von idaria, betrieben von einem Administrator. | `instance` |
| Tenant | Tenant | Der Microsoft-Entra-Tenant, aus dem Menschen und Teams gelesen werden. | `tenant` |
| Modell | Model | Die KI, mit der ein Agent denkt. | `model` |
| Provider | Provider | Der Lieferant eines Modells: Anthropic, OpenAI, Mistral. Nur das. | `provider` |
| Secret | Secret | Jeder vertrauliche Wert, den der Administrator hinterlegt. | `secret` |
| API-Key | API key | Ein Secret in Form eines Schlüssels für eine Schnittstelle. | `api key` |
| Vault | Vault | Der verschlüsselte Speicher für Secrets. | `vault` |
| Privacy Shield | Privacy Shield | Die Funktion, die personenbezogene und klassifizierte Daten maskiert, bevor ein Modell sie sieht. | **OFFEN** `privacy-guard` → `privacy-shield`? |
| Faktenprüfung | Fact check | Die Prüfung einer Antwort gegen Belege, bevor sie rausgeht. | **OFFEN** `verifier` → `fact-check`? |
| Nachweis | Evidence | Der Datenschutz-Eintrag zu einem Turn: was maskiert wurde und was das Modell gesehen hat. | `privacy evidence` |
| Beleg | Excerpt | Ein wörtliches Zitat aus dem Wissensgraphen, auf das sich eine Aussage stützt. | `excerpt` |
| Bestätigung | Acknowledgement | Das ausdrückliche Ja des Administrators zu einem riskanten Tool oder einem importierten Skill. | **OFFEN** `ack`, `receipt` → `acknowledgement`? |

### Chats

| Deutsch | English | Bedeutung | Code |
|---|---|---|---|
| Kanal | Channel | Eine Plattform, über die Menschen Agenten erreichen: Microsoft Teams, Slack, Telegram, Web-Chat. | `channel` |
| Chat | Chat | Ein 1:1-Chat, ein Gruppenchat, ein Thread in einem Kanal oder ein Meeting-Chat. | **OFFEN** `conversation` → `chat`? |
| Turn | Turn | Eine eingehende Nachricht samt allem, was der Agent tut, bis seine Antwort draußen ist. Die UI erklärt das Wort beim ersten Auftreten. | `turn` |
| Zuordnung | Binding | Die feste Verbindung von einem Chat zu einem Agenten. | `binding` |
| Konsultation | Consultation | Ein Agent fragt einen anderen Agenten als Kollegen um einen Beitrag. | `consultation` |
| Rückfrage | Clarifying question | Ein Agent fragt den Menschen, bevor er weitermacht. | **OFFEN** `ask` → `clarifying_question`? |
| Anmeldung als Nutzer | Sign-in as the user | Ein Agent meldet sich bei einem MCP-Server mit der Identität des Nutzers an, für den er arbeitet. | **OFFEN** `delegation` → `sign_in_as_user`? |

### Abläufe

| Deutsch | English | Bedeutung | Code |
|---|---|---|---|
| Workflow | Workflow | Ein vom Administrator entworfener Ablauf mit Triggern, Schritten und Schritten für Menschen. | `workflow` |
| Lauf | Run | Eine einzelne Ausführung: eines Workflows, einer Routine, einer Wartung. | `run` |
| Vorgang | Process | Was ein Plugin wie der Moderator gerade mit einer Gruppe tut, mit Frist und Budget. | `process`, `execution scope` |
| Genehmigung | Approval | Das Ja eines Menschen an einem Schritt im Workflow. | `approval` |
| Trigger | Trigger | Was einen Agenten ungefragt handeln lässt. Arten: Hook (auf ein Ereignis), Weckruf (einmalig), Timer (kurzlebig). | `trigger`, `hook`, `wakeup`, `timer` |
| Routine | Routine | Ein Trigger, den ein Nutzer nach Zeitplan bestellt hat. | `routine` |
| Zeitplan | Schedule | Die Zeitregel einer Routine oder eines Workflows. Nur die Regel, nicht das Ding. | `schedule`, `cron` |
| Moderation | Moderation | Der Prozess, durch den ein Moderator eine Gruppe führt, von der Vorbereitung bis zur Nachverfolgung. | **OFFEN** `facilitation` → `moderation`? |
| Sitzung | Session | Ein Abschnitt einer Moderation: eine Chat-Phase oder ein Live-Meeting. Nur das. | `session` |

### Gedächtnis und Wissen

| Deutsch | English | Bedeutung | Code |
|---|---|---|---|
| Gedächtnis | Memory | Die Fähigkeit eines Agenten, über Turns hinweg etwas zu behalten. | `memory` |
| Erinnerung | Memory entry | Ein einzelner Eintrag im Gedächtnis. | `memory`, `MemorableKnowledge` |
| Wissensgraph | Knowledge graph | Gespeicherte Turns, Fakten und Einträge aus Systemen als Graph. | `knowledge graph` |
| Topic, Dataset, Tier, Excerpt | Topic, Dataset, Tier, Excerpt | Bausteine des Wissensgraphen. Bleiben englische Fachwörter und bekommen je eine Definition im Glossar. | gleich |

## Die Umbenennungen

### Zusammengelegt: mehrere Wörter, eine Sache

| Heute | Künftig | Was sich ändert |
|---|---|---|
| Admin (59), Operator (15), Administrator (5), Betreiber (2) | Administrator | „Admin“ bleibt nur im Produktnamen „idaria Admin“. |
| Benutzer (24), Nutzer (10), User (5) | Nutzer oder Konto | Je nach Stelle; die Navigation „Benutzer“ wird „Konten“. |
| Tool (147), Werkzeug (39) | Tool | Das Glossar wechselt seine deutsche Spalte von Werkzeug auf Tool. |
| Connector (37), Konnektor (2), Integration (5) | Integration | Passt zu Manifest-Art und Plugin-Namen (`idaria-integration-*`). |
| Chat (147), Gespräch (66), Unterhaltung (11), Konversation (1) | Chat | Das Glossar sagte bisher „Gespräch“. |
| Store (43), Katalog (35), Hub (6), Marketplace (3), Registries | Store und Quelle | Der MCP-Marketplace wird ein Reiter im Store, „Registries“ wird „Plugin-Quellen“. „Katalog“ bleibt nur für Microsofts Teams-App-Katalog; der Modell-Katalog wird „Modellliste“. |
| Middleware (50), Kern (3), Kernel (1) | Kernel | „Middleware-Log“ wird „Kernel-Log“. |
| Secret (30), Geheimnis (16), Zugangsdaten (41), Credential (8), Schlüssel (51) | Secret, API-Key | Die Navigation „Zugangsdaten“ wird „Secrets“. |
| Vault (13), Tresor (14) | Vault | |
| Gedächtnis (42), Memory (42), Memories | Gedächtnis, Erinnerung | Die Navigation „Memories“ wird „Erinnerungen“. |
| Trigger (10), Auslöser (10) | Trigger | Das Glossar sagte bisher „Auslöser“. |
| Modell (165), LLM (76) | Modell | „LLM-Zugang“ wird „Modell-Zugang“. |
| Provider (101), Anbieter (29) | Provider | Nur noch für den Modell-Lieferanten. Wo ein Plugin eine Fähigkeit liefert, heißt es „liefert“. |
| Facilitator (55), Moderator (2) | Moderator | Passt zum Prozess, der schon „Moderation“ heißt. |
| Privacy Shield, Privacy Guard (14) | Privacy Shield | Das Plugin heißt „Privacy-Shield-Plugin“. |
| Verifier (16), Antwort-Verifier, Faktenprüfung | Faktenprüfung | |
| Lauf (101), Run (6) | Lauf | |
| Instanz (49), Deployment (13) | Instanz | |
| Tenant (42), Mandant (5) | Tenant | So heißt es auch im Azure-Portal. |
| Zuordnung (46), Binding (1) | Zuordnung | |
| Fähigkeit (47), Capability (6) | Fähigkeit | Vorschlag, noch nicht bestätigt. |
| Graph-Explorer, Wissensgraph (15), Knowledge Graph (3) | Wissensgraph | |

### Getrennt: ein Wort, mehrere Sachen

| Heute | Meint heute | Künftig |
|---|---|---|
| Team (170) | Agenten um eine Leitung; das Produkt Microsoft Teams; ein Team in Teams; eine Skill-Stufe | „Team“ nur für die Agenten um eine Leitung. Sonst „Microsoft Teams“ und „Teams-Team“. Die Skill-Stufe wird „Gruppe“ (im Code heißt sie schon `group`). |
| Rolle (43) | Menschengruppe im Workflow; Entra-App-Rolle; Aufgabe eines Agenten | „Gruppe“ für die Menschengruppe. „Rolle“ nur noch für die Entra-App-Rolle. „Die Rolle des Standard-Ansprechpartners“ wird „die Aufgabe als Standard-Ansprechpartner“. |
| Freigabe (81) | Agent bekommt eine Fähigkeit; Ja im Workflow; belegter Chat wird frei | „Freigabe“, „Genehmigung“ (Navigation „Genehmigungen“), „frei machen“. „Grant“ (21) verschwindet aus der UI. |
| Sitzung (66) | Abschnitt einer Moderation; Anmeldung in der Verwaltung; Typ im Wissensgraphen | „Sitzung“ nur für die Moderation. Die Anmeldung zeigt „Angemeldet bis 14:00“ (noch nicht bestätigt), der Graph-Typ heißt „Session“. |
| Prozess (25), Ablauf (6) | Was ein Plugin gerade tut; Zeitleiste eines Laufs; Geschäftsprozess | „Vorgang“ für das, was ein Plugin gerade tut. „Abläufe“ bleibt nur als Überschrift der Navigationsgruppe. |
| Rückfrage (25), Konsultation (2) | Meist Agent fragt Agent, einmal Agent fragt Mensch | „Konsultation“ für Agent fragt Agent, „Rückfrage“ für Agent fragt Mensch. Gegenüber dem bisherigen Glossar tauschen die Wörter die Plätze. |
| Delegation (5) | MCP-Einstellung: Agent meldet sich als der Nutzer an | „Anmeldung als Nutzer“. Das Wort Delegation kommt nicht mehr vor, weil es zwischen Agenten keine Delegation gibt. |
| Systemmodul (6), Basis-Module (3), Erweiterung (2) | Infrastruktur; Grundausstattung des Instanz-Standards; alte Plugin-Art | „Systemfunktion“ für die Infrastruktur. „Basis-Module“ wird „Grundausstattung“. „Erweiterung“ und die Plugin-Art „Agent“ verschwinden aus dem Store-Filter. |
| Quittung (10), Beleg (9), Nachweis (28) | Abnicken eines riskanten Tools; Zitat aus dem Wissensgraphen; Datenschutz-Eintrag | „Bestätigung“, „Beleg“, „Nachweis“. |
| Zeitplan (15), Routine (41) | Teils dasselbe | „Routine“ ist das Bestellte, „Zeitplan“ nur seine Zeitregel. |
| Job (14), Task (3), Hintergrundaufgabe | Technische Wartung; Builder-Auftrag | „Hintergrundaufgabe“. Vorschlag, noch nicht bestätigt. |

### Abgelöst, aber noch sichtbar

| Heute | Künftig | Wo es noch steht |
|---|---|---|
| Sub-Agent (6) | Helfer | UI und Code (`sub-agent`, 1.354 Treffer). |
| Persona (5) | Persönlichkeit oder Arbeitsmodus, je nach Stelle | UI („Direktantwort-Persona“) und Code (`persona`, `persona_skill`, 1.175 Treffer). |
| Orchestrator | Agentenlaufzeit bzw. Verwaltungsebene | Nur noch im Code (`harness-orchestrator`, 2.908 Treffer) und im Plugin-Namen `idaria-ui-orchestrator`. |
| Fast Path | Schnellspur | Paket `harness-plugin-fast-path`, Schlüssel `fast_path`. |
| Kanalidentität als UI-Wort | Bot | Das bisherige Glossar verbot „Bot“; es wird das Nutzerwort. |
| Archetyp (35) | Blueprint | UI, `terminology.md` („Archetype“, „Archetype plugin“), Manifest-Art `archetype` und Code (`archetype`). Das Archetyp-Plugin wird das Blueprint-Plugin. |

## Offene Punkte

- Blueprint. Der Name ist entschieden (bisher „Archetyp“). Offen bleibt das Paar
  „Standard-Agent“ (Agent des eingebauten Blueprints) und „Standard-Ansprechpartner“
  (antwortet, wenn niemand angesprochen ist), das fast gleich klingt. Der Builder zeigt
  außerdem einen „Bauplan“ (UI-Schlüssel `blueprint`), der etwas anderes meint: die
  wachsende Beschreibung des Agenten, der gerade gebaut wird. Folgt der Code dem Wort,
  braucht dieser Schlüssel einen anderen Namen.
- Welche Code-Namen dem Produktwort folgen: `operator` (Administrator), `conversation`
  (Chat), `facilitator` (Moderator), `archetype` (Blueprint), `orchestrator`
  (Agentenlaufzeit). Zurückgestellt, bis der Code an der Reihe ist.
- Noch nicht bestätigte Vorschläge: „Angemeldet bis …“ statt „Sitzung bis …“, „Fähigkeit“
  statt „Capability“, „Hintergrundaufgabe“ statt Job und Task, „Startpaket“ statt „Profil“
  für den vorkonfigurierten Plugin-Satz, „Export“ statt „Bundle“.
- Nicht behandelt und deshalb unverändert: Canvas, Workbench bzw. Debug-Chat, Sandbox,
  Snapshot, Manifest, Slug, Scope, Embeddings, Webhook, Beförderung.

## Was das an bestehenden Regeln ändert

Der Vorschlag widerspricht dem heutigen `terminology.md` an fünf Stellen. Jede braucht ein
ADR im selben PR, in dem das Glossar umgestellt wird:

- Die Sprachregel. Die deutsche Spalte sagt heute Werkzeug, Auslöser, Gespräch, Kern und
  Administrator für Operator; künftig Tool, Trigger, Chat, Kernel.
- „Systemfunktion“ ersetzt „System module“, auf dem ADR 0215 und ADR 0413 aufbauen. Die
  Regel aus ADR 0014, dass „Plugin“ nur die Lieferform ist, bleibt erhalten.
- „Konsultation“ und „Rückfrage“ tauschen gegenüber `terminology.md` die Plätze.
- „Moderator“ ersetzt „Facilitator“ in den Nutzertexten. Betroffen sind ADR 0023, 0026,
  0029, `specs/2043-native-facilitators/spec.md` und die Abnahmematrix in
  `idaria-agent-facilitator`.
- „Blueprint“ ersetzt „Archetyp“ bzw. „Archetype“, in beiden Sprachen. Betroffen sind
  ADR 0015, 0022 und 0166 sowie die Einträge „Archetype“ und „Archetype plugin“ in
  `terminology.md`. Die Abgrenzung bleibt: Ein Blueprint ist keine Agentenvorlage.

Später, wenn der Code folgt: Die mit ÄNDERT SICH markierten Namen wechseln. `role` wird `group` und löst den Code-Teil von ADR 0424 ab;
gespeicherte Principals der Form `role:<key>` brauchen eine Migration.

## Umsetzung

1. Glossar: `terminology.md` und die Specs 2042 und 2043 auf diesen Stand bringen, mit den
   ADRs oben. Dieses Dokument geht darin auf.
2. UI: die Texte in `byte5ai/idaria-admin` (`messages/de/` und `messages/en/`) umstellen,
   danach hier der Pin-Bump in `admin-ui.json`.
3. Code: je Begriff ein eigener PR, mit ADR, wo ein Vertrag betroffen ist (plugin-api,
   channel-sdk, Manifest-Arten, HTTP-Felder, Migrationen).

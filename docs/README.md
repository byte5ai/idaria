# docs/

Die Arbeitsregeln stehen in [`/AGENTS.md`](../AGENTS.md); dort steht auch die Einstiegsreihenfolge.

| Pfad | Inhalt |
|---|---|
| [`architecture.md`](architecture.md) | Eine Seite: Komponenten, Code-Layout, Turn-Ablauf, Commands. Keine eigenen Regeln |
| [`areas/`](areas/README.md) | Die verbindlichen Regeln je Bereich (`<PREFIX>-<n>`), mit ihren ADRs |
| [`adr/`](adr/README.md) | Geltende Entscheidungen, je ≤700 Wörter; [`REDIRECTS.md`](adr/REDIRECTS.md) für entfernte Nummern |
| [`terminology.md`](terminology.md) | Begriffe des Agentenmodells |
| [`changelog.d/`](changelog.d/README.md), [`CHANGELOG.md`](CHANGELOG.md) | Ein Fragment pro PR; das Changelog schreibt nur der Fold |
| [`security-architecture.md`](security-architecture.md) | Index: alte Security-§-Nummern (`§10m`) → Regel-Ids |
| [`upgrading.md`](upgrading.md) | Upgrade-Schritte der nächsten und der letzten zwei Versionen |
| [`model-gateway-call-sites.md`](model-gateway-call-sites.md) | Jede Modell-Aufrufstelle mit Ausführungskontext (von einem Test gelesen) |

Öffentliche Anleitungen, vom Root-README oder von Tests gelesen, für Agenten nur bei Bedarf:
[`getting-started.md`](getting-started.md), [`deployment.md`](deployment.md),
[`creating-plugins.md`](creating-plugins.md), [`trust-and-privacy.md`](trust-and-privacy.md) (gelesen von
`docsClaimsGuard.test.ts`), [`teams-multi-agent-identities.md`](teams-multi-agent-identities.md),
[`provenance-verification.md`](provenance-verification.md), [`ai-act-transparency.md`](ai-act-transparency.md),
[`readme-guidelines.md`](readme-guidelines.md) (gelesen von `readmeShape.test.ts`), [`local-dev.md`](local-dev.md),
[`design.md`](design.md), [`plugin-ui-vocabulary.md`](plugin-ui-vocabulary.md) (gelesen von
`pluginUiVocabulary.test.ts`), [`testing/`](testing/memory-acl-mutation-record.md), `onboarding/`, `media/`.

Jede Datei direkt unter `docs/` bleibt bei höchstens 4.000 Wörtern, außer den in
[DOC-32](areas/product-docs.md#doc-32) genannten.

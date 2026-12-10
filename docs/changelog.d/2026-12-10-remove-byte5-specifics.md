### Chore — shipped runtime no longer names byte5 outside credits (2026-12-10)

Customer instances showed byte5 where it does not belong: LLM prompt examples (fact extractor,
plugin builder, conductor builder with a real employee name), the default developer name of
generated Teams app packages (`byte5` → `idaria`), the SEO analyst's default user agent
(`byte5-seo-bot/0.1` → `idaria-seo-bot/0.1`) and playbook, the diagram tool's logo hint, the
orchestrator identity-text examples, the entity registry descriptions ("byte5 employee"), the
Docker build banner pointing at byte5's own Fly deploy, npm package descriptions ("byte5
Harness"), the plugin boilerplate, and comments in shipped source that described byte5's tenant,
brand or private plugin repo. Kept on purpose: credits (LICENSE, copyright, manifest
`authors`, CITATION), the upstream repository and GHCR image names that updates and issue
reporting depend on, `de.byte5.*` plugin ids (stored state, unaffected per ADR-0362), the
`@byte5/*` legacy-scope handling in the builder, and applied migrations. The operator UI now
lives in `byte5ai/idaria-admin` (ADR-0364); its byte5 references are not part of this change.
Comments added on main since (people-lookup and identity-guard examples that used a real
employee's name, a comment naming byte5's instance) are neutralized the same way.

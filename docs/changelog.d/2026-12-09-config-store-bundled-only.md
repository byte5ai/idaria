### Fixed — kernel stores without a plugin contract are bundled-only (#2705, ADR 0444) (2026-12-09)

`configStore`, the agent store, is now bundled-only (`BUNDLED_ONLY_SERVICE_NAMES`): only a
module the image ships resolves, replaces or publishes it, whatever another plugin's manifest
declares. The bundled `@idaria/orchestrator` keeps publishing it and the bundled
`@idaria/orchestrator-extras` keeps reading it. ADR 0444 makes this the rule for every kernel
service without a plugin contract; the same set now also holds `agentIdentityStore`,
`agentTeamsIdentityStore`, `agentTeamsInstallStore`, `teamsDelegatedTokenStore`,
`teamsDelegatedSignInService`, `teamsProvisioningJobRunner`, `teamsProvisioningEventStore`,
`teamsAppPackageAssetLoader`, `installedPluginConfigReader`, `audienceGrants`,
`attachmentBindings`, `conductorChannelBindings`, `conductorEventRouter`, `turnHookRegistry`,
`eventCatalogRegistry`, `llmProviderCatalog` and `humanNames`. No plugin outside this
repository declares one of them; their readers are bundled. Further kernel services are
reviewed in #2707.

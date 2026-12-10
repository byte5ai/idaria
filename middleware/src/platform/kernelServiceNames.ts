/**
 * #2707 — the service names the kernel publishes itself.
 *
 * The kernel registers its services with `serviceRegistry.provide` during
 * boot, many of them only after the installed plugins have activated. Only a
 * bundled module may `provide` or `replace` one of these names; for every
 * other plugin the name is the kernel's, whether or not the kernel has
 * published it yet. A plugin that registered such a name first would answer
 * the kernel's own reads, and one that replaced it would sit in front of
 * every consumer.
 *
 * Reading stays the business of the grant gate (`pluginServiceGrants.ts`): a
 * name here may still be resolved by a plugin that declares it.
 *
 * Kept complete by `test/kernelServiceNames.test.ts`, which reads every
 * `serviceRegistry.provide` call in `src/` and fails on
 * a name that is missing here or listed here but no longer published.
 * Entries are capability names: `agentTurn@2` is listed as `agentTurn`.
 */
export const KERNEL_PUBLISHED_SERVICE_NAMES: ReadonlySet<string> = new Set([
  'agentDirectory',
  'agentEnvelope',
  'agentIdentityStore',
  'agentNames',
  'agentTeamsIdentityStore',
  'agentTeamsInstallStore',
  'agentTurn',
  'anthropicClient',
  'attachmentBindings',
  'attachmentKeyCheck',
  'attachmentStoreUrls',
  'audienceGrants',
  'batchJobRegistry',
  'canvasOutputRegistry',
  'channelDirectoryRegistry',
  'channelReadiness',
  'chatPeerAgents',
  'cliBinaryResolver',
  'conductorAwaitResolver',
  'conductorChannelBindings',
  'conductorDiscussions',
  'conductorEphemeralRuns',
  'conductorEventRouter',
  'consultation',
  'conversationContext',
  'conversationEvents',
  'conversationMessages',
  'conversationRosters',
  'conversationSend',
  'deterministicActionRegistry',
  'directoryPeople',
  'discretion',
  'eventCatalogRegistry',
  'executionAuthorization',
  'executionGrants',
  'facilitatorConversations',
  'fileLinkRenewal',
  'generatedObjects',
  'grantVerification',
  'graphTenantId',
  'humanNames',
  'installedPluginConfigReader',
  'installedPluginToolsReadyReader',
  'kernelBuiltMark',
  'llm',
  'llmProviderCatalog',
  'llmProviderPool',
  'maintenanceRun',
  'mcp',
  'modelPassthrough',
  'nativeToolRegistry',
  'operatorDirectSend',
  'operatorJobs',
  'pluginCapabilities',
  'publicMcpKeyBindings',
  'routineTurnOwnerGuard',
  'routinesIntegration',
  'sessionCapabilities',
  'targetedSend',
  'teamsAppPackageAssetLoader',
  'teamsDelegatedSignInService',
  'teamsDelegatedTokenStore',
  'teamsProvisioningEventStore',
  'teamsProvisioningJobRunner',
  'tigrisStore',
  'transcriptionProviderState',
  'turnContext',
  'turnHookRegistry',
  'turnIdentityDirectory',
  'turnReceiptStore',
  'turnUploads',
  'uiRouteCatalog',
]);

/**
 * Name families the kernel reads as its own, reserved whether or not anything
 * publishes under them. `ctx.subAgent` resolves an agent as
 * `subAgent:<agentId>` (plugin-api `SubAgentAccessor`); today nothing
 * publishes under that prefix, and only a bundled module may.
 */
export const KERNEL_SERVICE_NAME_PREFIXES: readonly string[] = Object.freeze(['subAgent:']);

/** Whether `name` (a capability name, not a versioned key) is the kernel's to publish. */
export function isKernelPublishedServiceName(name: string): boolean {
  return (
    KERNEL_PUBLISHED_SERVICE_NAMES.has(name) || KERNEL_SERVICE_NAME_PREFIXES.some((prefix) => name.startsWith(prefix))
  );
}

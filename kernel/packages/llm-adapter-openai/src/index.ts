/**
 * `@idaria/llm-adapter-openai` — the OpenAI wire-format adapter: the Responses
 * API for native OpenAI, Chat Completions for the OpenAI-compatible family
 * (Mistral/Ollama/vLLM/Azure/MiniMax).
 *
 * Confines all `openai` SDK knowledge to this package. The app registers it into
 * the LLM adapter registry at boot (`registerOpenAiAdapter`).
 */
export { openAiAdapter, registerOpenAiAdapter } from './adapter.js';

export {
  createOpenAiProvider,
  classifyOpenAiError,
  type OpenAiProviderOptions,
} from './openaiProvider.js';

export { OpenAiResponseFailedError } from './responsesApi.js';

export {
  createOpenAiClient,
  type OpenAiClient,
  type OpenAiClientOptions,
} from './openaiClient.js';

export {
  listOpenAiCompatibleModels,
  mapOpenAiCompatibleModel,
} from './modelDiscovery.js';

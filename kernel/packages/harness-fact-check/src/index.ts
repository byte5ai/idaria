/**
 * @idaria/fact-check — public barrel.
 *
 * Sub-Commit 2b: capability lifetime flipped. `activate()` constructs
 * the five-stage fact check pipeline (ClaimExtractor + DeterministicChecker
 * + GraphEvidenceFetcher + EvidenceJudge + FactCheckPipeline) plus an
 * optional FactCheckStore (only when `graphPool` is resolvable from the
 * registry — the in-memory KG variant has no Postgres pool), and
 * publishes the bundle as `factCheck@1`. See `plugin.ts` for the bundle
 * shape (`FactCheckBundle`).
 *
 * **The kernel-side `FactCheckService` wrapper is intentionally NOT
 * moved here.** It consumes seven kernel-internal symbols from
 * `src/services/agentRuntime.ts` (Agent runtime, ChatAgent,
 * ChatStreamEvent, ChatTurnInput, ChatTurnResult, FactCheckResultSummary,
 * toSemanticAnswer) plus `RunTracePayload` from
 * `src/services/runTraceCollector.ts`. Lifting the agent runtime surface
 * to `@idaria/plugin-api` is a separate refactor (S+10+ scope —
 * the agent runtime class is ~1k LOC and not yet plugin-extractable).
 * FactCheckService stays kernel-side as the agent-runtime-binding wrapper;
 * the kernel late-resolves `factCheck@1` after AgentRuntime construction
 * and wraps the bundle's pipeline + (optional) store with FactCheckService.
 */

export { activate } from './plugin.js';
export type { FactCheckBundle, FactCheckPluginHandle } from './plugin.js';

// ClaimExtractor
export {
  ClaimExtractor,
  EXTRACTION_WINDOW_CHARS,
  MAX_CLAIM_CHARS,
} from './claimExtractor.js';
export { claimContext } from './claimContext.js';
export type {
  ClaimExtractorOptions,
  ExtractInput,
} from './claimExtractor.js';

// claimTypes — shared vocabulary used by every other fact check file plus
// the kernel-side `factCheckService.ts` until sub-commit 2b moves it.
export {
  SOFT_ANCHOR_REF_FIELDS,
  contradictionBasis,
  hasOdooRecordAnchor,
  isEvidenceContradiction,
  hasVerificationEvidence,
  isBorderlineVerdict,
  isHardClaim,
  isSoftClaim,
} from './claimTypes.js';
export type {
  Aggregation,
  Claim,
  ClaimExtraction,
  ClaimSource,
  EvidenceSource,
  ClaimType,
  ClaimVerdict,
  ContradictionBasis,
  ExtractionGap,
  HardClaim,
  NonEmptyClaimVerdicts,
  OdooRecordRef,
  SoftClaim,
  UnverifiedCause,
  FactCheckBadge,
  FactCheckInput,
  FactCheckPrivacy,
  FactCheckSkipReason,
  FactCheckUnavailableReason,
  FactCheckVerdict,
} from './claimTypes.js';

// verdictBinding — holds an injected pipeline's verdict to what its claims
// show, before the kernel-side `FactCheckService` acts on, stores or streams it.
export { bindVerdictToClaims } from './verdictBinding.js';
export type { BoundVerdict } from './verdictBinding.js';

// correctionPrompt
export { buildCorrectionPrompt } from './correctionPrompt.js';
export type { CorrectionPromptOptions } from './correctionPrompt.js';

// DeterministicChecker
export { DeterministicChecker } from './deterministicChecker.js';
export { toTurnRecords } from './turnRecords.js';
export type { TurnRecord } from './turnRecords.js';
export type {
  CheckContext,
  DeterministicCheckerOptions,
  GraphReader,
  OdooReader,
} from './deterministicChecker.js';

// EvidenceJudge
export { EvidenceJudge } from './evidenceJudge.js';
export type {
  EvidenceFetcher,
  EvidenceJudgeOptions,
  EvidenceSnippet,
} from './evidenceJudge.js';

// failureReplayDetector
export { detectFailureReplay } from './failureReplayDetector.js';

// GraphEvidenceFetcher
export { GraphEvidenceFetcher } from './graphEvidenceFetcher.js';
export type { GraphEvidenceFetcherOptions } from './graphEvidenceFetcher.js';

// triggerRouter
export { shouldTriggerFactCheck } from './triggerRouter.js';
export type { TriggerDecision } from './triggerRouter.js';

// FactCheckPipeline
export { FactCheckPipeline } from './factCheckPipeline.js';
export type { FactCheckPipelineOptions } from './factCheckPipeline.js';

// FactCheckStore
export { FactCheckStore } from './factCheckStore.js';
export type {
  PersistVerdictInput,
  FactCheckStoreOptions,
} from './factCheckStore.js';

/**
 * Turn-hook execution contract (#133 plan-as-data, slice E0).
 *
 * The agent runtime fires these side-channel hooks during a chat turn:
 *   - `onBeforeTurn`    — before the first LLM inference
 *   - `onAfterToolCall` — after each top-level tool invocation in the tool loop
 *   - `onAfterTurn`     — after the turn produced its final answer
 *
 * A runner that satisfies `TurnHookRunner` is injected via
 * `AgentRuntimeOptions.turnHookRegistry`. The kernel's concrete implementation
 * lives in the app layer (`src/platform/turnHookRegistry.ts`) and structurally
 * satisfies this interface; the canonical shape is mirrored here so the
 * agent runtime package keeps no backward dependency on the app layer.
 *
 * Contract: a thrown hook MUST NOT abort the turn — the runner swallows and
 * logs hook errors, and the agent runtime defends with its own try/catch.
 * Hooks are observers, not gatekeepers.
 */

export type TurnHookPoint =
  | 'onBeforeTurn'
  | 'onAfterToolCall'
  | 'onAfterTurn'
  /** #133 (E6) — fired by FactCheckService when a verdict is `blocked`. The
   *  session scope is on ctx; the reason is in payload.blockReason. Observer:
   *  the fact check runs its own retry regardless. */
  | 'onFactCheckBlocked';

export interface TurnHookContext {
  readonly turnId: string;
  readonly sessionScope?: string;
  readonly userId?: string;
  /**
   * Per-agent isolation — the Agent (agent runtime) slug handling this
   * turn (= the agent runtime's `agentId`). Hooks that persist scope-keyed KG
   * artefacts (e.g. the plan-runner's Plan nodes) MUST qualify their scope
   * with it (`<agentSlug>::<sessionScope>`, via `qualifyScope`) so recall
   * stays per-Agent — matching what `SessionLogger` writes for Turns.
   * Undefined on legacy / single-agent boots → callers fall back to the raw
   * scope (the `default::` dual-clause keeps it reachable).
   */
  readonly agentSlug?: string;
}

/**
 * #133 (E9) — a serialisable annotation a hook returns for the agent runtime to
 * emit into the turn's event stream. The agent runtime forwards it OPAQUELY (it
 * stays plan-agnostic — it never inspects `payload`); the `channel` string lets
 * clients route it (e.g. the plan-runner emits `channel: 'plan'`). Only the
 * streaming path emits these; non-streaming turns ignore them.
 */
export interface TurnAnnotation {
  readonly channel: string;
  readonly payload: unknown;
}

export interface TurnHookPayload {
  readonly userMessage?: string;
  /**
   * Set on `onBeforeTurn` when the fast-lane triage already classified the
   * message (`ChatTurnInput.routeHint`): `simple` = one direct answer or a
   * single tool call. A hook that would spend a model call deciding the same
   * thing (the plan-runner's gate) can skip it. Absent when no triage ran.
   */
  readonly routeHint?: 'simple' | 'complex';
  /**
   * Set on `onBeforeTurn` when the fast lane's decision model answered
   * whether the turn needs an explicit multi-step plan
   * (`ChatTurnInput.planHint`). The plan-runner takes it instead of its own
   * gate call. Absent when none decided.
   */
  readonly planHint?: 'plan' | 'direct';
  readonly assistantAnswer?: string;
  readonly toolName?: string;
  readonly toolResult?: string;
  /**
   * #1502 — set on `onAfterToolCall`: the call failed. True for an `Error:`
   * result and for a helper whose every inner tool call failed (it still
   * answers in prose, so `toolResult` alone reads like a success).
   */
  readonly toolFailed?: boolean;
  /**
   * #1502 — set on `onAfterToolCall`: the tool serves the turn itself
   * (`memory`, `v4_render_answer`, `suggest_follow_ups`, `ask_user_choice`),
   * not the user's task. Hooks that track task progress skip these calls.
   */
  readonly toolIsBookkeeping?: boolean;
  /**
   * Set on `onAfterToolCall` for a helper (delegation) call: how many of its
   * inner tool calls succeeded. A delegation is one top-level call that does
   * several calls' worth of work; a hook that maps calls to task progress can
   * count these instead of one. Absent for a plain tool and for a helper
   * that made no successful inner call.
   */
  readonly toolInnerCalls?: number;
  /** #133 (E6) — fact check block reason, set on `onFactCheckBlocked`. */
  readonly blockReason?: string;
  /**
   * #133 (E8) — the persisted Turn node external id (`turn:<scope>:<time>`),
   * set on `onAfterTurn` once the session log has landed. The agent runtime
   * turn id (`ctx.turnId`) is a per-turn UUID and is NOT the Turn node id, so
   * a runner that wants to link its artefacts to the graph Turn (e.g. the
   * plan-runner's `PLAN_OF` edge) needs this. Absent until the turn is
   * persisted (so absent on the other hook points, and on a failed log).
   */
  readonly turnExternalId?: string;
}

/**
 * Minimal contract the agent runtime needs to fire hooks. The app-layer
 * `TurnHookRegistry` implements this (plus `register()` / `counts()`).
 */
export interface TurnHookRunner {
  /** Runs every hook at `point`; returns the annotations they emitted (E9),
   *  flattened across hooks in priority order. Empty when none emit. */
  run(
    point: TurnHookPoint,
    ctx: TurnHookContext,
    payload: TurnHookPayload,
  ): Promise<TurnAnnotation[]>;
}

/** A single hook callback. May return annotations for the agent runtime to emit
 *  into the stream (E9). Thrown errors are swallowed by the runner. */
export type TurnHook = (
  ctx: TurnHookContext,
  payload: TurnHookPayload,
) => void | TurnAnnotation[] | Promise<void | TurnAnnotation[]>;

export interface TurnHookRegistration {
  readonly hook: TurnHook;
  /** Lower priority runs first. Default 0. */
  readonly priority?: number;
  /** Diagnostic label shown when the hook throws. */
  readonly label: string;
}

/**
 * Register-capable view of the turn-hook registry, for plugins that want to
 * SUBSCRIBE to hook points (e.g. the #133 plan-runner). The kernel's concrete
 * `TurnHookRegistry` (app layer) satisfies this; plugins resolve it via
 * `ctx.services.get<TurnHookRegistrar>('turnHookRegistry')`. `register`
 * returns a dispose handle the plugin should call on deactivate.
 */
export interface TurnHookRegistrar extends TurnHookRunner {
  register(point: TurnHookPoint, reg: TurnHookRegistration): () => void;
}

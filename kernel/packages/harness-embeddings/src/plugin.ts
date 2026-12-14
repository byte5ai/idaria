import { admitModelCall } from '@idaria/llm-provider-api';
import {
  MAINTENANCE_RUN_SERVICE_NAME,
  withConcurrencyLimit,
  type EmbeddingClient,
  type MaintenanceRunService,
  type PluginContext,
} from '@idaria/plugin-api';

import {
  createEmbeddingClient,
  resolveOllamaDimensions,
} from './embeddingClient.js';

/**
 * @idaria/embeddings — plugin entry point.
 *
 * **S+9.1 Sub-Commit 2b: capability lifetime flipped.** activate() now
 * constructs the Ollama-wrapped EmbeddingClient (with a concurrency
 * limiter on top) and publishes it via
 * `ctx.services.provide('embeddingClient', client)`. Consumers that
 * declared `requires: ["embeddingClient@^1"]` in their manifest pick it
 * up via the regular `ctx.services.get` path. The Pre-S+8.5 kernel-side
 * bridge in `src/index.ts` is gone.
 *
 * Config (via ctx.config, seeded by `bootstrapEmbeddingsFromEnv` from
 * the legacy OLLAMA_BASE_URL / OLLAMA_EMBEDDING_MODEL etc. .env vars):
 *   - `ollama_base_url`     required for activation; empty → no client
 *   - `ollama_model`        default 'nomic-embed-text'
 *   - `ollama_timeout_ms`   default 30000
 *   - `max_concurrent`      default 4 (0 disables the limiter)
 *   - `embedding_dimensions` NO default — derived from the known-model table
 *     (nomic-embed-text 768, mxbai-embed-large 1024, bge-m3 1024, all-minilm
 *     384) and published as provider metadata for the KG dimension gate
 *     (#440). For a model we have not verified and no configured value, the
 *     width is measured with one probe embedding at activation, run as a
 *     maintenance run through the model gateway (#2834); only when no
 *     maintenance run is available or the probe fails is the client
 *     published WITHOUT metadata, the
 *     pre-#440 behaviour rather than a silent switch to FTS-only.
 *
 * Empty `ollama_base_url` → plugin activates without publishing a
 * client. The capability-resolver still sees `provides: embeddingClient@1`
 * in the manifest, so consumers pass the install-time gate; at runtime
 * `ctx.services.get` returns undefined and the consumers fall back to
 * their no-embedding paths (in-memory KG, FTS-only retrieval, no topic
 * detection). This preserves the pre-S+9 graceful-degradation behaviour
 * for dev / CI runs without an Ollama sidecar.
 */

const EMBEDDING_CLIENT_SERVICE = 'embeddingClient';

export interface EmbeddingsPluginHandle {
  close(): Promise<void>;
}

export async function activate(
  ctx: PluginContext,
): Promise<EmbeddingsPluginHandle> {
  const baseUrl = (ctx.config.get<string>('ollama_base_url') ?? '').trim();
  const model =
    (ctx.config.get<string>('ollama_model') ?? '').trim() || 'nomic-embed-text';
  const timeoutMs = parsePositiveInt(
    ctx.config.get<unknown>('ollama_timeout_ms'),
    30_000,
  );
  const maxConcurrent = parseIntOrDefault(
    ctx.config.get<unknown>('max_concurrent'),
    4,
  );
  const resolution = resolveOllamaDimensions(
    model,
    parseOptionalPositiveInt(ctx.config.get<unknown>('embedding_dimensions')),
  );

  if (!baseUrl) {
    ctx.log(
      '[harness-embeddings] no ollama_base_url configured — plugin active but capability not published; consumers will degrade to no-embedding paths',
    );
    return {
      async close(): Promise<void> {
        ctx.log('[harness-embeddings] deactivating (no client was built)');
      },
    };
  }

  if (resolution.kind === 'conflict') {
    // The administrator's number contradicts the model we know. Publishing either
    // one would be publishing a vector length nobody confirmed.
    ctx.log(
      `[harness-embeddings] '${model}' emits ${String(resolution.known)}-dimensional vectors but embedding_dimensions is set to ${String(resolution.configured)} — refusing to publish a contradictory vector size; fix one of the two. Capability not published`,
    );
    return {
      async close(): Promise<void> {
        ctx.log('[harness-embeddings] deactivating (no client was built)');
      },
    };
  }
  let dimensions =
    resolution.kind === 'resolved' ? resolution.dimensions : undefined;
  if (resolution.kind === 'unknown') {
    // #2834 — measure the width with one probe embedding instead of guessing:
    // the vector Ollama returns is the width this model writes. A failed probe
    // (sidecar not up yet, model not pulled) keeps the pre-#440 behaviour:
    // the client is published WITHOUT metadata and the KG gate reports
    // 'unknown-provider', rather than switching the deployment to FTS-only.
    // The probe is a model call outside any turn: it runs as a maintenance
    // run (embed only, maintenance budget) and passes the gateway like every
    // embed. Without `maintenanceRun@1` (the kernel publishes it after the boot
    // activation) there is no context, the gateway would refuse it, and no
    // probe is sent.
    const maintenance = ctx.services.getOptional<MaintenanceRunService>(MAINTENANCE_RUN_SERVICE_NAME);
    dimensions = maintenance ? await probeDimensions(maintenance, baseUrl, model, timeoutMs) : undefined;
    ctx.log(
      dimensions === undefined
        ? `[harness-embeddings] vector size of model '${model}' is not known here and ${maintenance ? 'the probe embedding failed' : 'no maintenance run is available for a probe embedding'} — set embedding_dimensions so the knowledge-graph dimension gate (#440) can protect the corpus; publishing without provider metadata for now`
        : `[harness-embeddings] vector size of model '${model}' measured by a probe embedding: ${String(dimensions)}`,
    );
  }

  const raw: EmbeddingClient = createEmbeddingClient({
    baseUrl,
    model,
    timeoutMs,
    ...(dimensions === undefined ? {} : { dimensions }),
  });
  const client: EmbeddingClient = withConcurrencyLimit(raw, maxConcurrent);

  const dispose = ctx.services.provide(EMBEDDING_CLIENT_SERVICE, client);
  ctx.log(
    `[harness-embeddings] ready (baseUrl=${baseUrl}, model=${model}, dimensions=${dimensions === undefined ? 'unknown' : String(dimensions)}, timeoutMs=${String(timeoutMs)}, maxConcurrent=${String(maxConcurrent)})`,
  );

  return {
    async close(): Promise<void> {
      ctx.log('[harness-embeddings] deactivating');
      dispose();
    },
  };
}

/**
 * #2834 — how long the probe may take. The kernel gives a tool plugin's
 * `activate()` 10 s (ADR-0046) and revokes its lease after that, so a probe
 * that waited out `ollama_timeout_ms` (30 s by default) would publish nothing
 * at all. Half the activation budget leaves room for publishing the fallback.
 */
export const PROBE_DEADLINE_MS = 5_000;

/** #2834 — the width of one probe embedding, measured in a maintenance run
 *  through the model gateway; `undefined` when the run or the probe fails or
 *  does not finish within {@link PROBE_DEADLINE_MS}. */
async function probeDimensions(
  maintenance: MaintenanceRunService,
  baseUrl: string,
  model: string,
  timeoutMs: number,
): Promise<number | undefined> {
  const deadlineMs = Math.min(timeoutMs, PROBE_DEADLINE_MS);
  // One absolute deadline for the run's admission and the request: a run that
  // is admitted late sends nothing, and the request gets only the time left,
  // so no probe reaches Ollama after activation has moved on.
  const deadline = Date.now() + deadlineMs;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const vector = await Promise.race([
      maintenance.run('embedding_width_probe', () => {
        const remainingMs = deadline - Date.now();
        if (remainingMs <= 0) throw new Error('probe deadline passed before the request');
        admitModelCall('embed');
        return createEmbeddingClient({ baseUrl, model, timeoutMs: remainingMs }).embed('dimension probe');
      }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('probe deadline')), deadlineMs);
      }),
    ]);
    return vector.length > 0 ? vector.length : undefined;
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

/** `undefined` when absent or not a positive integer — never a guess. */
function parseOptionalPositiveInt(raw: unknown): number | undefined {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return Math.floor(raw);
  }
  if (typeof raw === 'string' && raw.trim().length > 0) {
    const n = Number.parseInt(raw, 10);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return undefined;
}

function parsePositiveInt(raw: unknown, fallback: number): number {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return Math.floor(raw);
  }
  if (typeof raw === 'string') {
    const n = Number.parseInt(raw, 10);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return fallback;
}

function parseIntOrDefault(raw: unknown, fallback: number): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) return Math.floor(raw);
  if (typeof raw === 'string') {
    const n = Number.parseInt(raw, 10);
    if (Number.isFinite(n)) return n;
  }
  return fallback;
}

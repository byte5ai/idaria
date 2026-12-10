/**
 * ADR 0450 rule 3, ADR 0447 rule 7 — the model gateway's boot handles, taken
 * once per test process as the kernel takes them at boot. A test that needs one
 * imports it from here; a second take in the same process throws.
 *
 * This file loads nothing but `@idaria/usage-telemetry`. The setter of the
 * ambient context is not here: the agent runtime's plugin module takes it when
 * `@idaria/orchestrator` loads. The setter of the halts is the one
 * `src/execution/modelCallHalts.ts` takes, so a test imports either this file or
 * that module, not both.
 */
import {
  installModelCallHalts,
  installModelGatewayMode,
  installModelGatewayReset,
} from '@idaria/usage-telemetry/dist/modelCallMeter.js';

/** The setter of the gateway's mode (`observe` / `enforce`). */
export const setModelGatewayMode = installModelGatewayMode();

/** The setter of the kill switches the gate reads. */
export const setModelCallHalts = installModelCallHalts();

/** Back to the boot state (mode, halts, ambient context, listener). */
export const resetModelGatewayForTests = installModelGatewayReset();

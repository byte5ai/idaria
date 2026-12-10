# 0450 — The model gateway's state is module-private and its setters are boot handles; the gate slot stays process-wide

## Status

Accepted

- **Date:** 2026-12-10
- **Deciders:** Owner (byte5), kernel maintainers
- **Supersedes:** in part,
  [ADR-0442](0442-kernel-turn-state-is-module-private-and-unattended-work-is-the-kernels-mark.md)
  rule 3 and the last sentence of its rule 11, **for the gateway state only** (the words
  "gateway state" in the list of what stays under `Symbol.for`). Replaced by rules 1–4 here.
  For the slot of the model-call gate, the model-call meter and the cost meter, ADR-0442
  rule 3 stands (rules 5 and 6 here). Extends the list of
  [ADR-0447](0447-only-holders-the-kernel-built-write-kernel-turn-state.md) rule 6 by one
  module; ADR-0447 itself is unchanged.

## Context and Problem Statement

The model gateway (ADR-0017, ADR-0165) decides per model call: is there an execution context,
does it allow the operation, is it cancelled or past its deadline, is a kill switch set. The
host half of that decision is `modelCallMeter.ts` in `@idaria/usage-telemetry`. It keeps three
things:

| What | Holds | Kept today |
| --- | --- | --- |
| Gateway state | mode (`observe` / `enforce`), the instance and agent kill switches, the ambient context provider, the list of uncovered call sites and its listener | `globalThis`, under a `Symbol.for` key |
| Model-call meter | the `AsyncLocalStorage` with the execution contexts and call reservations around a call | `globalThis`, under a `Symbol.for` key |
| Gate slot | the check `admitModelCall()` of `@idaria/llm-provider-api` calls | `globalThis`, under a `Symbol.for` key |

ADR-0442 rule 3 left all three (and the cost meter) process-wide on purpose, with one reason
for all: a provider plugin that bundles its own copy of a package must still reach the host's
one check and one meter.

The check of the published packages (rule 7) found no such provider: none of the listed
plugins bundles one of these packages or names the slot, the state or a setter. The reason
of ADR-0442 rule 3 therefore describes what a provider could do, not what the listed ones do.

Apart from that, the reason does not hold for the gateway state. A provider reaches the host through the gate
slot, and the check in the slot is a function of the host's module: it reads the host's state
wherever that state is kept. No second copy has to find the state by a name. What the global
key adds is only that every module in the process can look the state up and change it. The
three setters of that state (`setModelGatewayMode`, `setModelCallHalts`,
`setAmbientExecutionContext`) are also repeatable exports of the package index, while
ADR-0442 rule 14 and ADR-0447 rule 6 made every other writer of state a kernel decision reads
a one-time boot handle. ADR-0447 moved the gateway's reset behind such a handle (rule 7) and
noted the rest as drift (#2737): a reset handle adds little while the state and its setters
stay reachable.

Where does the gateway state live, who writes it, and which of the three stays process-wide?

## Decision Drivers

- State a kernel decision reads must not be writable through a key every module in the
  process can look up, or through a repeatable export (ADR-0442 rules 1 and 14, ADR-0447
  rule 6).
- A provider compiled against `@idaria/llm-provider-api` must keep reaching the host's check,
  whatever copy of that package it loaded. No published provider may break.
- A second copy of a package must fail closed, not share or replace the host's state
  (ADR-0442 rule 2).
- One step at a time: a change to where the execution contexts or the cost of a call are
  kept touches every caller that opens a context or records usage, and needs its own review.
- Plugins run in the kernel's process (ADR-0411). This is a control, not isolation, and the
  record has to say so.

## Considered Options

- **A — Gateway state module-private, setters as boot handles, gate slot process-wide.**
  The meters stay as ADR-0442 rule 3 left them.
- **B — Everything module-private,** the gate slot and both meters included.
- **C — Keep the state process-wide, make only the setters handles.**
- **D — Status quo,** covered by ADR-0442 rule 3.

## Decision Outcome

Chosen option: **A** (owner decision, 2026-12-10). It closes the writers of the gateway's
decision state without touching the one path a provider needs. B breaks providers that load
their own copy of the contract package, or needs a new way for them to find the host. C
leaves the state object itself under a name. D leaves the drift ADR-0447 recorded.

**Gateway state**

1. **The gateway state is module-private.** Mode, instance halt, agent halts, the ambient
   context provider, the list of uncovered call sites and its listener are variables of
   `modelCallMeter.ts` in `@idaria/usage-telemetry`, under no global key. The check the
   kernel installs in the gate slot (rule 5) is a function of that module and reads that
   state.
2. **A second copy of `@idaria/usage-telemetry` decides nothing.** The kernel loads the
   package once. Another copy has a state of its own: its mode is the default, it knows no
   halt and no ambient provider, and what it sets there the kernel's check never reads. It
   also does not install its check over the kernel's (rule 5). Its readers
   (`modelGatewayMode`, `modelCallHaltFor`, the ambient part of `currentExecutionContext`)
   answer from that empty state, so only the kernel's instance is a source for them.
3. **The three setters are one-time boot handles.** `setModelGatewayMode`,
   `setModelCallHalts` and `setAmbientExecutionContext` are no longer exports of the package
   index or of the module. Each is returned by an installer that hands it out once and
   throws on a second call (the pattern of ADR-0442 rules 12 and 14 and ADR-0447 rule 6).
   The installers are not in the package index; a holder imports them from the module path
   (`@idaria/usage-telemetry/dist/modelCallMeter.js`), as `installModelGatewayReset` already
   is. Each setter has one holder:

   | Setter | Holder | Taken |
   | --- | --- | --- |
   | mode | the kernel's boot (`src/index.ts`, through `src/platform/bootHandles.ts`) | when `src/index.ts` loads |
   | halts | the kernel's mirror of the kill switches (`src/execution/modelCallHalts.ts`) | when that module loads, statically from `src/index.ts` |
   | ambient context provider | the orchestrator plugin module of `@idaria/orchestrator` (`plugin.ts`) | when that module loads, with the package index |

   All three are taken before `main()` loads an uploaded plugin. "One-time" is about taking
   the handle: its holder may call the setter as often as it needs (the halts are mirrored on
   every change).
4. **A handle is taken at module level, also where the caller runs more than once.** The
   orchestrator plugin's `activate()` sets the ambient provider and can run again when the
   plugin is re-activated. The module takes the handle once, into a module-private constant,
   and `activate()` calls the setter it holds. A handle taken inside `activate()` would throw
   on the second activation. The same holds for any later holder whose entry point repeats.

   The reset of ADR-0447 rule 7 (`installModelGatewayReset`) stays as it is and now resets
   the module's variables. The listener for uncovered call sites (`onUncoveredModelCall`)
   and the list it reports from are diagnostics: they decide nothing (in `enforce` mode an
   uncovered call is refused whether or not it is reported), so the setter stays an export,
   in the class ADR-0447 rule 7 leaves exported.

**What stays process-wide**

5. **The gate slot stays process-wide; the kernel installs its check at boot and the boot
   fails on a slot it does not own.** `admitModelCall()` of `@idaria/llm-provider-api` keeps
   reading the slot under its `Symbol.for` key. This is a precaution, not a need of the
   listed plugins: the check of rule 7 found no provider that loads a copy of the contract
   package of its own. A provider the check could not see (a ZIP uploaded directly, a
   version no longer listed, a later one) may do so, and with a private slot its calls would
   reach the backend without the gate: the open side. A process-wide slot keeps that case
   closed (ADR-0405). The kernel installs
   its check when `src/index.ts` loads, before any plugin. If the slot then already holds a
   check that is not the kernel module's own, the boot fails with an error that says so; it
   does not overwrite and does not run behind a check it did not install. Code that runs
   without a kernel (tests, tools) still gets the check on first use of the meter, and that
   lazy install fills an empty slot only; it never replaces a check.
6. **The model-call meter and the cost meter stay under ADR-0442 rule 3, for now.** The
   model-call meter (`idaria.llm.modelCallMeter`) carries the execution contexts and the
   call reservations the check reads; the cost meter (`idaria.usage.costMeter`) carries the
   cost a budget is settled with. They are not moved here, for three reasons:
   - they are entered, not set: about a dozen kernel modules and the orchestrator open
     execution contexts and reservations around their work. Closing that is a question of
     who may open a context (handles per holder, as ADR-0447 did for turn state), not of
     where a variable lives, and is a decision of its own;
   - the failure of a wrong move differs per meter and neither is acceptable unreviewed: a
     private model-call meter makes the calls of a second copy's context refused, a private
     cost meter makes a second copy's usage missing from a budget (the open side);
   - the check of rule 7 found no listed plugin that names either key, so nothing listed
     depends on them today; it cannot speak for packages it did not see, and for the cost
     meter the unseen case is the open side.

   A later record may move them; until then ADR-0442 rule 3 is the rule for both.

**Published packages**

7. **The published packages were checked before the implementation, and the check found
   nothing.** Precondition of this record, done on 2026-12-10 against the Hub index of
   2026-12-09:

   | | |
   | --- | --- |
   | Scope | every listed ZIP: 40 plugins, 78 versions; every `sha256` matched the index |
   | Searched for | the gateway state and its `Symbol.for` key, the keys of the two meters, the three setters, the gate slot and `admitModelCall` |
   | Result | 0 hits. The six `plugin-llm-*` packages import only `@idaria/plugin-api`; no ZIP bundles `node_modules` |
   | Not covered | versions no longer listed, ZIPs uploaded directly to an instance, names put together at run time |

   So no listed plugin breaks by rules 1–4, and no listed provider depends on the slot being
   process-wide. What the check does not cover is the reason for the precaution of rule 5
   and for the fail-closed behaviour of rule 2. A later change to the slot or the meters
   repeats the check for its own names.

### Consequences

- 🟢 **Good:** no global key leads to the gateway's mode or kill switches, and no repeatable
  export sets them. Turning the gateway back to `observe`, clearing a halt or replacing the
  ambient provider needs one of three handles, each held by one named module.
- 🟢 **Good:** the reset handle of ADR-0447 rule 7 now closes what it was meant to close.
- 🟢 **Good:** no listed plugin is affected (rule 7).
- 🟢 **Good:** no change for providers. `admitModelCall()` and the slot it reads are
  untouched; `@idaria/llm-provider-api` is not changed and needs no new version.
- 🟢 **Good:** a check installed before the kernel's is found at boot, not at the first call
  that is not refused.
- 🔴 **Bad:** a second copy of `@idaria/usage-telemetry` fails closed silently (rule 2). Its
  `modelCallHaltFor()` reports no halt and its `modelGatewayMode()` reports `observe`; the
  gate itself still refuses, but a loop that only polls would not see the switch. The
  package is private and not published to npm, and the one loop that polls (the
  subscription CLI turn) runs in the kernel's instance. No listed plugin bundles the
  package (rule 7).
- 🔴 **Bad:** tests that set mode, halts or the ambient provider take the handles through
  the kernel's handle helpers (`test/_helpers/modelGatewayHandles.ts`) and must import the
  same package instance as the modules they combine (ADR-0442 rule 2).
- 🔴 **Bad:** a second copy of `@idaria/orchestrator` that shares the host's
  `@idaria/usage-telemetry` throws when it loads, because the ambient handle is taken.
  ADR-0442 rule 2 let such a copy load and write to stores nobody reads; this is stricter
  and louder.
- 🔴 **Bad:** order matters. A holder that loads after plugins finds its handle open until
  then. `test/kernelStateBootHandles.test.ts` is extended: the three installers are taken,
  none is in the package index, and their holders are reached from `src/index.ts` through
  static imports.
- 🔴 **Bad (accepted residual risk):** the gate slot stays a property every module in the
  kernel's process can read and assign. Rule 5 finds a slot that was taken before the
  kernel's boot step, not one replaced afterwards. Same class as ADR-0411; a provider
  contract that hands the check to a provider instead of a shared slot would close it and
  is not part of this record.
- 🔴 **Bad (accepted):** the two meters stay reachable under their keys (rule 6). Code in
  the process can enter an execution context or feed the cost meter, as before.
- ⚪ **Neutral:** rules 1–4 are controls under ADR-0411, not isolation. Code in the kernel's
  process can still import a module path of the kernel's package instance before the
  handles are taken, or patch the runtime it shares.
- ⚪ **Neutral:** the header comment of `modelCallMeter.ts`, `docs/security-architecture.md`
  and the status line of ADR-0442 follow with the implementation.

## Pros and Cons of the Options

### A — Gateway state private, setters as handles, gate slot process-wide

- 🟢 Applies the rule the kernel already follows for turn state to the last decision state
  left outside it.
- 🟢 Providers and the contract package are untouched.
- 🟢 Small: one module, three holders, one boot check.
- 🔴 Leaves the slot and both meters where they were; the record has to name that.

### B — Everything module-private

- 🟢 One rule for all four pieces of state.
- 🔴 A provider that loaded its own copy of the contract package would find no check and
  call its backend ungated: the open side. No listed provider does (rule 7), but an
  uploaded or unlisted one cannot be ruled out.
- 🔴 Needs a new provider contract (the host hands the check over) and a new version of a
  published package, for a gain ADR-0411 bounds anyway.

### C — State process-wide, setters as handles

- 🟢 Smallest change to the module.
- 🔴 The state object stays under a name; assigning its fields needs no setter. The handles
  would close nothing.

### D — Status quo

- 🟢 No work; ADR-0442 rule 3 already describes it.
- 🔴 Its reason covers the slot and the meters, not the state.
- 🔴 Keeps the one decision state with repeatable exported setters, against ADR-0442
  rule 14 and ADR-0447 rules 6 and 7.

## More Information

- Issue: #2737 (follow-up of #2722 and ADR-0447, which noted the drift).
- Related: [ADR-0017](0017-model-gateway-and-execution-contexts.md) and
  [ADR-0165](0165-model-gateway-is-an-admission-check-per-adapter.md) (the gateway and its
  admission check),
  [ADR-0405](0405-sdk-packages-are-published-to-npm-plugins-run-against-the-hosts-copy.md)
  (`@idaria/llm-provider-api` is a published contract),
  [ADR-0411](0411-plugins-run-in-the-kernel-process-until-the-hub-opens-to-third-parties.md),
  [ADR-0442](0442-kernel-turn-state-is-module-private-and-unattended-work-is-the-kernels-mark.md)
  (rules 2, 3, 11, 12, 14),
  [ADR-0447](0447-only-holders-the-kernel-built-write-kernel-turn-state.md) (rules 6, 7).
- Code (today): `middleware/packages/harness-usage-telemetry/src/modelCallMeter.ts`
  (state, check, setters, `installModelGatewayReset`),
  `middleware/packages/harness-usage-telemetry/src/costMeter.ts`,
  `middleware/packages/llm-provider-api/src/modelCallGate.ts` (`admitModelCall`, the slot),
  `middleware/src/index.ts` (mode), `middleware/src/execution/modelCallHalts.ts` (halts),
  `middleware/packages/harness-orchestrator/src/plugin.ts` (ambient provider),
  `middleware/src/platform/bootHandles.ts`.
- Tests to extend: `middleware/test/kernelStateBootHandles.test.ts`,
  `middleware/test/modelGateway.test.ts`.
- Names of the installers are left to the implementation; the rules above bind what they
  return, who holds it and when it is taken.
- Implementation notes (2026-12-10):
  - The installers are `installModelGatewayMode()`, `installModelCallHalts()` and
    `installAmbientExecutionContext()`; the boot step of rule 5 is `claimModelCallGate()`.
    `src/index.ts` calls it at module level, before it takes the mode's handle.
  - The setters have no spare `kernel` slot (ADR-0442 rule 14): each has one holder. A test
    takes mode, halts and reset through `test/_helpers/modelGatewayHandles.ts`, a file of its
    own because `@idaria/orchestrator` takes the ambient handle when it loads.
  - The orchestrator's plugin module takes a handle of another package, so a process can load
    it once: a second copy of `@idaria/orchestrator` beside the first throws when it loads.
    Three tests that loaded `src/plugin.ts` beside `dist` now import `dist` (ADR-0442 rule 2).
  - A holder must not hand its setter on. The mirror of the kill switches writes what the
    store it is given says, so its factory is a one-time handle too
    (`installModelCallHaltMirror()`), taken by `src/index.ts` when it loads.
  - The listener for uncovered call sites is kept apart from the gateway state, and no
    function kept in the state is called as its method: the state would reach it as `this`.
    A listener that throws is logged and changes nothing about the call (rule 4).
  - The desktop app stages the `@idaria/*` packages as real copies, so each exists twice on
    disk; `BUILT_IN_PACKAGES_DIR` pointing at `node_modules/@idaria`
    (`desktop/src/kernelEnvDefaults.ts`) is what keeps the orchestrator one instance.
  - Rule 2 and rule 5 are tested in `test/modelGatewayState0450.test.ts`, the holder of the
    halts in `test/modelCallHaltMirror.test.ts`.

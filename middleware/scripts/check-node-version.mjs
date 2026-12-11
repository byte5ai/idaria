#!/usr/bin/env node
// Hard-fail when the wrong Node major is active, enforcing the `engines` range
// (>=26.0.0 <27) and .nvmrc at the earliest possible moment.
//
// The guard compares the Node major, not the native ABI
// (`process.versions.modules`). It once guarded the better-sqlite3 ABI saga: an
// install under another major rebuilt the v12 addon against the wrong ABI and
// the kernel crashed on boot. better-sqlite3 v13, argon2, sharp and
// onnxruntime-node are all N-API and ship ABI-stable prebuilds, so a Node major
// no longer breaks a binary. The pin stands on its own: `engines` (an install
// gate, `engine-strict` in .npmrc) and this guard keep the toolchain that
// installs, builds and tests the kernel on one major. tsx, CI, the docker base
// images and the desktop release build all run Node 26.
//
// The compiled kernel itself runs on a second major: the desktop app starts it,
// and the web-ui, under Electron's embedded Node (ELECTRON_RUN_AS_NODE,
// desktop/src/supervisor.ts), Node 24 since Electron 44. That runtime never
// goes through npm or this guard, so `engines` does not list it; the kernel
// compiles against `@types/node` 24 so it cannot call an API that Node lacks.
// The decision is recorded in docs/security-architecture.md §4a; the CI leg that
// would run this suite on Electron's Node is still open
// (docs/middleware-agent-handoff.md §13).
//
// The Docker build copies this file without .nvmrc, so the major is spelled out
// here. Keep it in step with .nvmrc and `engines`.

const requiredMajor = 26; // Node 26 (LTS, .nvmrc)
const actualMajor = Number(process.versions.node.split('.')[0]);

if (actualMajor !== requiredMajor) {
  console.error(
    `❌ Node ${requiredMajor}.x required. Got node=${process.version}.\n` +
      `   Run \`nvm use\` (or restart your shell after \`nvm alias default ${requiredMajor}\`) and try again.`,
  );
  process.exit(1);
}

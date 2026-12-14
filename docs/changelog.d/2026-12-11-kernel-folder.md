### Changed — the kernel's source lives in `kernel/` (2026-12-11)

**Breaking for source builds and for everyone who works in a checkout; an installed instance
notices nothing.** The top-level folder `middleware/` is `kernel/` (ADR 0479, rule DEP-16): 4,152
files moved, and every path follows, in the `Dockerfile`, `.dockerignore`, `.gitignore`, the Compose
files (`env_file` reads `kernel/compose.defaults.env` and the optional `kernel/.env`), the
workflows and CI scripts (`working-directory`, cache paths, path filters, Dependabot directories,
the composite action `.github/actions/kernel-setup`), `scripts/`, `desktop/` and the docs. A local
`middleware/.env` is **not** read any more and nothing warns about it: move it to `kernel/.env` by
hand. Internal names follow: the workspace's npm name is `idaria-kernel`, `MIDDLEWARE_ROOT` /
`middlewareRoot` / `MIDDLEWARE_DIR` are `KERNEL_ROOT` / `kernelRoot` / `KERNEL_DIR`, the log
prefix `[middleware]` is `[kernel]` (log filters on the old prefix stop matching), the instance
migration tool takes `--kernel-dir` / `REBRAND_KERNEL_DIR`, and
`docs/middleware-agent-handoff.md` is `docs/kernel-agent-handoff.md`. Comments, model-facing texts
and living docs say "kernel" where they meant the product's backend; "middleware" as an Express
request handler stays. No migration, no schema change, no plugin-api change; the four SDK packages
only carry a new `repository.directory`.

**Frozen, on purpose** (an installed instance or branch protection holds them): the Compose
service `middleware` and its DNS name, the volume `middleware-data`, the image
`ghcr.io/byte5ai/idaria-middleware`, the Render service and Fly app names with
`fly/middleware.fly.toml`, `UPDATER_SERVICES` and the `UPDATER_FLY_*_MIDDLEWARE` names derived
from it, `MIDDLEWARE_URL` of idaria Admin, the Teams template placeholder `MIDDLEWARE_HOST`, the
desktop bundle folder `idaria/middleware`, and the CI job ids and required check names
(`middleware (lint + typecheck + test)`, `audit (high+critical block) (middleware)`; the audit
matrix now names the directory `kernel` and keeps the check name through an explicit job name).
History is not rewritten (`docs/CHANGELOG.md`, the journal, earlier fragments, upgrade notes of
released versions, `specs/`, applied migrations, earlier ADR file names).

`kernel/test/kernelFolderVocabularyGuard.test.ts` fails when a tracked path starts with
`middleware/`, when a build file or living document names a path under it, or when the word
returns in `kernel/src`, `kernel/packages`, `kernel/test` or `kernel/migrations` outside its
allow-list; it also pins the frozen names where they are set. **For parallel sessions:** a pull
request opened before this move that *adds* a file under `middleware/` recreates the folder when
it merges; merge `main` into the branch first and move the file. Other repositories that name the
path (idaria Admin's comments and token script, plugin repositories that build the SDK from
`<clone>/middleware`, the moderator plugin's acceptance matrix, `infra/`) follow separately; the
list is in `docs/upgrading.md`.

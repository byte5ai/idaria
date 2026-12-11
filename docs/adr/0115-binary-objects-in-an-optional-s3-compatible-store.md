# 0115 — Binary objects live in one optional S3-compatible store; metadata stays in Postgres

- **Date:** 2026-11-25
- **Deciders:** idaria maintainers (recorded retroactively); storage overlay in #339, SeaweedFS
  instead of MinIO in #1506.
- **Replaces:** —

## Context

Chat attachments, rendered diagrams, office exports and uploaded dataset files are binary and can
be large. Postgres holds the graph and the scratch memory; the data volume holds install-local
state. A minimal install has no bucket and no wish to run one, yet several instances in production
must see the same objects, hosted, Compose and desktop installs should share one code path, and
stored user files need an expiry that does not depend on application code.

Where do binary objects go, what happens without object storage, and what stands in for the hosted
bucket locally?

## Considered Options

- **A — One optional kernel service with a small object contract:** S3-compatible storage first,
  a local directory second, nothing third.
- **B — Bytes in Postgres for all binary objects:** one store, transactional with the metadata;
  lost because it puts large objects in a serverless database with no built-in expiry.
- **C — Files on the data volume for all installs:** nothing to run; lost because the files are
  not shared between instances and tie attachments to one machine's volume.

## Decision

Chosen option: **A**, because the kernel boots without a bucket, the same contract serves hosted,
Compose and desktop installs with streaming reads, and expiry is enforced by the storage service
itself.

The kernel offers one object store with a small contract (exists, put, stream, no listing). At
boot it uses an S3-compatible bucket when the four bucket settings are present, else a local
directory when one is configured (the desktop app), else nothing; `/health` says which. Running
without a store is supported: the features that persist objects stay off. Postgres keeps only the
object key and metadata, never the bytes. One bucket carries one 90-day lifecycle rule, and
consumers separate themselves by key prefix. The Compose overlay stands in for the hosted bucket
with SeaweedFS (MinIO was replaced when its images left the public registries). The directory
fallback stores each object under a hash of its key, so a caller's key never becomes a path.
Profile bundles and snapshots stay as bytes in Postgres on purpose (ADR 0122).

## Consequences

- 🟢 **Good:** The kernel boots without a bucket; adding one is four settings.
- 🟢 **Good:** Retention is enforced by the storage service, also while the kernel is down.
- 🔴 **Bad (accepted residual):** Rows that point at an object outlive it: after 90 days a stored
  key in Postgres names nothing.
- 🔴 **Bad (accepted residual):** Objects that their consumer does not delete itself go only at
  expiry; the memory purge does not touch the bucket, so an erasure request does not remove such
  an object before then.
- 🔴 **Bad (accepted residual):** The directory fallback has no expiry and is not shared between
  instances.
- 🔴 **Bad (accepted residual):** A second store to back up. The Compose overlay's credentials are
  local-only defaults.

## Rules

The rules that implement this decision: [DEP-12](../areas/deployment.md#dep-12),
[MEM-9](../areas/memory.md#mem-9), [TLS-1](../areas/builtin-tools.md#tls-1).

## Changes

- 2026-12-11, #2978: wording follows the glossary (docs/terminology.md); no change of the decision.

### Docs — ADR 0446: plugin-facing services bind to the caller (2026-12-09)

ADR 0446 (accepted, owner decision of 2026-12-09) records the rule for a kernel service that a plugin outside the
image may resolve: it has an SDK contract, reaches a plugin as a facade with exactly that
contract (ADR 0408), and whatever a member acts on is bound to the calling plugin by the
kernel. It sets the contracts of five services under that rule: `tigrisStore@1` (one key space
per plugin), `conductorAwaitResolver` (channel plugins only; a second major in which the kernel
derives the responder, and the first major retired with the kernel release that brings it), `channelDirectoryRegistry@1` (register and remove only the directory
of a channel type the caller holds), and the read-only `uiRouteCatalog@1` and
`canvasOutputRegistry@1`. The record names the migration: a minor bump of `@idaria/plugin-api`
and of `@idaria/channel-sdk`; attachments, channel directories, the Teams hub and the canvas
tools keep working without a plugin release; the `@idaria/channel-teams` version that answers
approvals through the second major ships with the kernel release as one package; follow-up
releases move the plugins to the SDK contracts. No code changes in this entry; the
implementation follows in its own pull request. Follow-up of #2707.

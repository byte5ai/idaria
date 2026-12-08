### Fixed — a web chat turn's reader is its account for access-scope checks (ADR 0424)

A scoped tool in a web chat now runs for an administrator account without a binding, as ADR 0424
§4/§5 states ("web chat: the account, always"). The reader of a web chat turn was named by the
session's User-Cluster id (`idaria_user_id`), which names no `users` row, so the kernel found no
account, treated the administrator as an ordinary person and refused the call. The web chat routes
(`/api/chat`, `/api/chat/stream`) now state the account the session was minted for (claim `uid`,
`users.id`) in a kernel-only context (`runAsWebSessionAccount`), and the turn's reader takes its
account from there. A session without a `uid` states none: the reader is named by their principal
only and is no administrator (fail closed). Routines and triggers created in a web chat take the
same account as their originator; ones created on v0.302.0 before this fix carry the cluster id and
hold no scope through administrator status until they are created again. Workflow publishers and
API key owners were already recorded by `users.id`.

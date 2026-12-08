### Fixed — a web chat turn's reader is its account for access-scope checks (ADR 0424)

A scoped tool in a web chat now runs for an administrator account without a binding, as ADR 0424
§4/§5 states ("web chat: the account, always"). Since v0.302.0 (up to v0.304.1) the reader of a web
chat turn was named by the session's User-Cluster id (`idaria_user_id`), which names no `users`
row: the kernel found no account, treated the administrator as an ordinary person and refused the
call. The web chat routes (`/api/chat`, `/api/chat/stream`) now state the account the session was
minted for (claim `uid`, `users.id`), bound to the session's cluster id, in a kernel-only context
(`runAsWebSessionAccount`); the turn's reader takes the account from there, and only for the turn
whose user id is that cluster id. A session without a `uid` or a cluster id states none: the
reader is named by their principal only and is no administrator (fail closed).

Routines and triggers created in a web chat take the same account as their originator. Ones
created in a web chat on v0.302.0 to v0.304.1 stored the cluster id as originator; such an
originator resolves to no account, so their runs hold **no** scope at all, neither through
administrator status nor through bindings, until the routine or trigger is created again. An
operator finds them with `SELECT id, name FROM routines r WHERE r.originator ? 'accountUserId' AND
NOT EXISTS (SELECT 1 FROM users u WHERE u.id::text = r.originator->>'accountUserId')` (and the same
over `agent_triggers`). Workflow publishers and API key owners were already recorded by `users.id`;
the workflow publisher now reads it through the same helper (`sessionAccountIdOf`).

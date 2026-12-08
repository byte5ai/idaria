### Admin UI: automatic memory switch per agent

The admin UI pin moves to idaria-admin `22f82b94` (idaria-admin#69). The memory tab of an agent gets an "Automatic memory" switch for the kernel's `GET`/`PUT /api/v1/operator/agents/:slug/auto-memory` (#2582, ADR 0428); it reads anything but an explicit on as off, like the kernel, and saves with the expected revision.

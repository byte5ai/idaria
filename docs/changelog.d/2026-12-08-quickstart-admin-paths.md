### Fixed — quickstart names the real admin pages (#2642) (2026-12-08)

README, `docs/getting-started.md` and `docs/deployment.md` pointed operators to "Admin → LLM access", `/admin/users` and `/admin/audit`, none of which exist in the admin UI. They now name **System → LLM access** (`/system/llm`), **Access → Users** (`/access/users`) and **Access → Audit log** (`/access/audit`). ADR 0423 and 0433 are marked Accepted in the index and their Status lines, since they merged in #2625.

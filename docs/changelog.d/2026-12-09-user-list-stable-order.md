### Fixed — the account list pages in a stable order (#2712, 2026-12-09)

`GET /admin/users` orders by `created_at ASC, id ASC`. Accounts created in the same instant
(a bulk import) no longer swap places between pages, so no account shows twice or is skipped.

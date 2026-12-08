### Fixed — a failed sign-in with a non-ASCII address is audited under its own account (#2622)

The failed-sign-in audit (`auth.login_failed`, #1315) looked up the account with the limiter's folded key, which strips diacritics (`x-ö@example.com` → `x-o@example.com`). The row and the log line then named no account, or another person's account whose address folds the same way. The audit now looks the account up the way the sign-in does: the trimmed address as sent, and only a row in the same limiter bucket. The folded key stays the one-row-per-minute dedup key. No migration.

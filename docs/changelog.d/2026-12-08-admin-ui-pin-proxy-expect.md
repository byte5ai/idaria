### Admin UI: the API proxy relays requests with `Expect: 100-continue` and answers a failed relay with a 502 envelope

The admin UI pin moves to idaria-admin `0f45bd83` (idaria-admin#76, idaria-admin#73). Requests through the UI origin's `/bot-api` proxy that carry `Expect: 100-continue` (curl adds it to every body over 1 MB, some HTTP libraries always) reach the core again instead of ending in a bare 500. When the relay to the core fails, the proxy answers `502 {"code":"proxy.upstream_failed"}` in the core's envelope; the workbench chat shows its localized proxy text for it.

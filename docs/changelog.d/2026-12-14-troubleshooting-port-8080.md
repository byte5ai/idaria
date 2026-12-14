### Fixed — getting started names all three host ports (2026-12-14)

The troubleshooting entry "Port already in use" in `docs/getting-started.md`
named only `3333` and "the Postgres port". The default `docker-compose.yaml`
also publishes `8080` for the kernel API, a port local dev servers often
hold. The entry now lists `3333` (admin UI), `8080` (kernel API) and `5432`
(Postgres). Closes #2965.

### Fixed — `ollama-init` waits for the Ollama server with a probe the image has (2026-12-14)

The embeddings overlay (`docker-compose.embeddings.yaml`) waited for the Ollama server with
`wget`, which the `ollama/ollama` image does not ship according to #2968. The "not found" was
discarded, so the loop never saw the server as ready: every start slept the full 30 seconds,
and the pull then ran whether or not the server was up. On a host where Ollama needed longer,
the pull failed and `middleware`, which waits for `ollama-init`, did not start.

The loop now probes with the image's own CLI (`ollama list` against `http://ollama:11434`)
and pulls as soon as the server answers. If the server has not answered after 40 probes
(about 120 seconds instead of 30), `ollama-init` prints
`ollama did not answer at http://ollama:11434 within 120 s, not pulling` together with the
CLI's last error and exits 1, instead of running into a failed pull. Each probe has a
deadline of 3 seconds, set in plain `sh` (the script starts the probe in the background and
ends it from a timer, so it needs no `timeout` command): a server that takes the connection
and never answers counts as a failed probe instead of holding the step forever. The timer is
also the pause before the next probe, so the 40 probes take 120 seconds at most. An operator notices a
faster first start, and a readable reason in `docker compose logs ollama-init` when Ollama
stays down. `kernel/test/composeEmbeddingsOverlay.test.ts` runs the script against a stub
CLI. The `ollama` service still has no healthcheck. No new setting.

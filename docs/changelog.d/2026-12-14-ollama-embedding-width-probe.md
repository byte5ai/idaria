### Fixed — Ollama embeddings measure the width of an unknown model (2026-12-14)

`@idaria/embeddings` published an Ollama model it does not know (not `nomic-embed-text`, `mxbai-embed-large`,
`bge-m3`, `all-minilm`) without `modelId` and `dimensions` when `embedding_dimensions` was not set, so the
knowledge-graph dimension gate could not protect the corpus (#2834, MOD-14). Activation now sends one probe embedding
and publishes the width it measured. The probe is a model call outside a turn, so it runs as a maintenance run
(`maintenanceRun@1`, run `embedding_width_probe`, embed only) through the model gateway; the kernel publishes that
service after the boot activation, so at boot no probe is sent and the old behaviour applies until the plugin is
activated again (for example after a provider or setting change). A failed probe (sidecar down, model not pulled)
also keeps the old behaviour and logs it; a configured `embedding_dimensions` still wins and no probe is sent.
The probe gives up after 5 seconds (or `ollama_timeout_ms` when that is shorter), so activation still publishes the
fallback within the 10 seconds the kernel gives a plugin's activation.

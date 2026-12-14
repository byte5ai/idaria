### Fixed — Ollama embeddings measure the width of an unknown model (2026-12-14)

`@idaria/embeddings` published an Ollama model it does not know (not `nomic-embed-text`, `mxbai-embed-large`,
`bge-m3`, `all-minilm`) without `modelId` and `dimensions` when `embedding_dimensions` was not set, so the
knowledge-graph dimension gate could not protect the corpus (#2834, MOD-14). Activation now sends one probe embedding
and publishes the width it measured. A failed probe (sidecar down, model not pulled) keeps the old behaviour and logs
it; a configured `embedding_dimensions` still wins and no probe is sent. Activation can wait up to
`ollama_timeout_ms` for the probe.

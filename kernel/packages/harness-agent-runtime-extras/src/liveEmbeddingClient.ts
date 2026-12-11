/**
 * #1815 / ADR-0194 — the per-call embedding-client source lives in
 * `@idaria/embeddings` so agent-runtime-extras and the agent runtime share
 * one definition. Re-exported here for the existing imports.
 */
export type { EmbeddingClientSource } from '@idaria/embeddings';
export { currentEmbeddingClient } from '@idaria/embeddings';

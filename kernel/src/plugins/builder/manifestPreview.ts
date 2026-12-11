import type { AgentSpecSkeleton } from './types.js';
import { AgentSpecInvalidError, parseAgentSpec, type AgentSpec } from './agentSpec.js';
import { CodegenError, generate } from './codegen.js';

/** What the draft itself is missing for a manifest; `undefined` for any other failure. */
export function draftProblem(err: unknown): string | undefined {
  if (err instanceof AgentSpecInvalidError) return err.message;
  if (err instanceof CodegenError) return [err.message, ...err.issues.map((issue) => `${issue.code}: ${issue.detail}`)].join('; ');
  return undefined;
}

/** Generate the reviewed manifest without a sandbox build. */
export async function renderManifestPreview(
  skeleton: AgentSpecSkeleton,
  slots?: Record<string, string>,
): Promise<string> {
  const manifest = await generateManifestPreview(parseAgentSpec(skeleton), slots);
  if (manifest === undefined) throw new Error('Template generated no manifest');
  return manifest;
}

export async function generateManifestPreview(spec: AgentSpec, slots?: Record<string, string>): Promise<string | undefined> {
  const files = await generate({ spec, ...(slots ? { slots } : {}) });
  return files.get('manifest.yaml')?.toString('utf8');
}

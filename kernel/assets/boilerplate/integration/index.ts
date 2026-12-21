import { PLUGIN_ID, activate } from './plugin.js';

export { PLUGIN_ID, activate };
export default { PLUGIN_ID, activate };

// #region builder:connection-probe
import type { PluginContext } from './types.js';

/** The standalone example uses a bearer token and an authenticated GET /ping.
 *  Match the kernel's classifyHttpAuthFailure without a workspace dependency. */
export async function verifyConnection(ctx: PluginContext) {
  if (!ctx.http) return { status: 'inconclusive' } as const;
  try {
    const baseUrl = ctx.config.require<string>('base_url').replace(/\/+$/, '');
    const token = await ctx.secrets.require('API_TOKEN');
    const response = await ctx.http.fetch(`${baseUrl}/ping`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(4_500),
    });
    const detail = `HTTP ${response.status}`;
    if (response.status === 403) {
      const body = (await response.text()).toLowerCase();
      const auth = ['unauthenticated', 'authentication', 'invalid_token', 'invalid api key', 'invalid x-api-key'];
      if (auth.some((word) => body.includes(word))) {
        return { status: 'rejected', cause: 'http_403_auth', detail } as const;
      }
    } else {
      void response.body?.cancel().catch(() => {});
    }
    if (response.status === 401) {
      return { status: 'rejected', cause: 'http_401', detail } as const;
    }
    if (!response.ok) return { status: 'inconclusive', detail } as const;
    return { status: 'connected' } as const;
  } catch {
    return { status: 'inconclusive' } as const;
  }
}
// #endregion

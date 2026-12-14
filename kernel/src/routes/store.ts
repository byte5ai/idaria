import { Router } from 'express';
import type { Request, Response } from 'express';

import type {
  Plugin,
  PluginSetupField,
  PluginSourceStatus,
  StoreGetResponse,
  StoreListResponse,
} from '../api/admin-v1.js';
import { isInstallableKind } from '../api/admin-v1.js';
import type { InstalledRegistry } from '../plugins/installedRegistry.js';
import { BOOT_MANAGED_BUILT_IN_IDS } from '../plugins/builtInOptOuts.js';
import type {
  PluginCatalog,
  PluginCatalogEntry,
  RetiredKindPackage,
} from '../plugins/manifestLoader.js';
import type { UploadedPackageStore } from '../plugins/uploadedPackageStore.js';
import { uploadedBySource } from '../plugins/pluginSourceStoredNames.js';
import {
  extractPermissions,
  parseSetupProfile,
} from '../plugins/manifestLoader.js';
import type { PluginStatusRegistry } from '../platform/pluginStatusRegistry.js';
import type { PluginVerdictLookup } from '../services/pluginVerdict.js';
import {
  withReadiness,
  type ReadinessLlmProbe,
  type ReadinessVault,
} from '../plugins/readiness.js';
import {
  describeProviderCollision,
  findProvidesCollision,
} from '../plugins/capabilityResolver.js';
import type {
  PluginSourceClient,
  ResolvedSourcePlugin,
} from '../plugins/pluginSourceClient.js';
import { answerInternalError, READ_FAILED_TEXT, WRITE_FAILED_TEXT } from './internalErrorAnswer.js';
import { sessionOf } from '../auth/requestIdentity.js';
import { signedInEmail } from '../auth/signedInUser.js';

interface StoreDeps {
  catalog: PluginCatalog;
  registry: InstalledRegistry;
  hasBuilderDraft?: (email: string, pluginId: string) => Promise<boolean>;
  hasSelfExtensionTemplates?: (pluginId: string) => boolean;
  /** Optional remote sources. When present, their plugins are merged into
   *  the list with `install_state: 'available'` + a `source` marker so the
   *  administrator can install from the source. A local plugin of the same id wins,
   *  unless it is an uninstalled source download the source has since moved past;
   *  a source fetch failure never breaks the local listing. */
  client?: PluginSourceClient;
  /** Spec 004 — read-only access to plugins' pushed `ctx.status` so the list
   *  and detail responses can carry `action_status` for the badge/banner. */
  pluginStatusRegistry?: PluginStatusRegistry;
  /** Issue #453 — advisory code-scan verdicts for ingested packages. When
   *  present, the detail response carries a read-only `verdict` and the
   *  administrator acknowledgement endpoint is mounted. Lookup only — GET never scans. */
  verdicts?: PluginVerdictLookup;
  /** OM-16 — read-only access to the secret vault's KEY NAMES (never values)
   *  so `readiness` can tell "installed" from "actually configured". Optional:
   *  without it, secret-typed fields are assumed satisfied and readiness still
   *  reports config/errored state from the registry alone. */
  vault?: ReadinessVault;
  /** #884 — resolves whether the LLM provider a plugin routes through holds a
   *  VERIFIED credential. Without it the store counted a plugin as ready while
   *  every chat turn through it would fail on a missing key. Optional, so an
   *  older composition root keeps the pre-#884 behaviour. */
  llmReadiness?: ReadinessLlmProbe;
  /** #1490 — the upload store, read to flag a plugin whose package was
   *  uploaded or fetched but never installed (`removable_package`), so the UI
   *  can offer to remove it. Optional: without it no entry carries the flag.
   *
   *  #1459 — also where an ingested package came from. A local plugin whose
   *  id the source also lists carries the `source` only when its package was
   *  downloaded FROM that source (`uploaded_by: 'source:<name>'`); an
   *  administrator upload or a built-in keeps no `source`, whatever version it is.
   *  Without it no local entry is ever tagged with a `source`. */
  uploadedPackages?: Pick<UploadedPackageStore, 'get'>;
}

/** #1490 — flag an uploaded, NOT installed package as removable. An installed
 *  plugin is removed through the uninstall dialog, and the DELETE route
 *  refuses it with 409 `package.still_installed`. */
function withRemovablePackage(
  plugin: Plugin,
  uploaded: StoreDeps['uploadedPackages'],
): Plugin {
  if (plugin.install_state !== 'available' && plugin.install_state !== 'incompatible') {
    return plugin;
  }
  return uploaded?.get(plugin.id) ? { ...plugin, removable_package: true } : plugin;
}

/** Overlay the live `ctx.status` value (if any) onto a plugin record. Returns
 *  the input unchanged when no status is reported (the common case). */
function withActionStatus(
  plugin: Plugin,
  statusRegistry: PluginStatusRegistry | undefined,
): Plugin {
  const status = statusRegistry?.get(plugin.id);
  return status ? { ...plugin, action_status: status } : plugin;
}

/**
 * Plugin-Store endpoints — first vertical slice of the Admin API v1.
 *
 * Contract lives in `src/api/admin-v1.ts` (`Plugin`, `StoreListResponse`,
 * `StoreGetResponse`). Mounted at /api/v1/store/plugins.
 *
 *   GET /        — list all known plugins, local and source-only, sorted by
 *                  display name (#1471). `?search=` matches name, id and the
 *                  English and localized descriptions; `?category=` matches
 *                  a manifest category.
 *   GET /:id     — detail + parsed manifest for a single plugin
 *
 * Out of scope: pagination cursors, signed-package verification. The catalog
 * is small enough that we return it in full; cursor plumbing is wired but
 * inert until the catalog grows.
 *
 * #1469 / #1459 — `source` means "these bytes are (or would be) the source's
 * artifact": set on source-only entries and on local packages downloaded from
 * that source, never on uploads or built-ins. Together with `install_state`
 * that gives the store page a partition: installed, else source (`source` set),
 * else local.
 */
export function createStoreRouter(deps: StoreDeps): Router {
  const router = Router();

  router.get('/', async (req: Request, res: Response) => {
    try {
      const search = asOptionalString(req.query['search']);
      const category = asOptionalString(req.query['category']);

      const local: Plugin[] = [...deps.catalog.list(), ...retiredKindEntries(deps.catalog)]
        .map((entry) =>
          withRemovablePackage(
            applyInstallState(entry, deps.registry),
            deps.uploadedPackages,
          ),
        )
        // OB-29-0: builder-reference plugins (`is_reference_only: true`)
        // are not intended for administrator install — they are a pattern source
        // for the BuilderAgent via BUILDER_REFERENCE_ESSENTIALS.
        .filter((plugin) => plugin.is_reference_only !== true);
      // Every local id, BEFORE search/category: a source copy whose local twin
      // was filtered out must be dropped, not re-added as a source-only
      // `available` entry — that would list an installed plugin as
      // installable as soon as `?search=` matches only the source's text.
      const localIds = new Set(local.map((p) => p.id));
      const items: Plugin[] = local
        .filter((plugin) => matchesSearch(plugin, search))
        .filter((plugin) => matchesCategory(plugin, category));

      // Merge remote-source plugins (the "store sources"). On an id collision
      // the LOCAL entry wins on content (version, install_state, permissions).
      // It carries the `source` only when its package really is the source's
      // download (#1459), and an installed one leaves the sources tab for the
      // installed tab (#1469) — the page partitions on install_state first.
      // The exception is a source download nobody installed: once the source has a
      // newer version the store offers that one (`sourceOfferOverStaleDownload`).
      // A source hiccup degrades to local-only, never 500s.
      //
      // #1458 — "never breaks the local listing" used to hold for fast
      // failures only: a hanging source delayed this response past the web
      // UI's budget. The client now bounds every fetch below that budget and
      // caches outcomes; `sources` tells the UI which source answered.
      let sources: PluginSourceStatus[] | undefined;
      if (deps.client?.hasSources()) {
        // id → index into `items`, so a colliding remote entry can enrich the
        // local plugin in place rather than being dropped.
        const indexById = new Map(items.map((p, i) => [p.id, i]));
        try {
          const listed = await deps.client.listAll();
          const { plugins } = listed;
          sources = listed.sources;
          for (const resolved of plugins) {
            const existingIdx = indexById.get(resolved.entry.id);
            if (existingIdx !== undefined) {
              // Enrich the local entry with the `source` and, when the source
              // advertises a newer version than what's installed, flag it as
              // `update-available` (C6). Replace with a copy — catalog plugin
              // objects are shared across requests and must not be mutated.
              items[existingIdx] = enrichWithSource(
                items[existingIdx]!,
                resolved,
                deps.registry,
                deps.uploadedPackages,
              );
              continue;
            }
            if (localIds.has(resolved.entry.id)) continue;
            const remote = sourceEntryToPlugin(resolved);
            if (
              matchesSearch(remote, search) &&
              matchesCategory(remote, category)
            ) {
              indexById.set(remote.id, items.length);
              items.push(remote);
            }
          }
        } catch (err) {
          console.warn(
            `[store] remote source merge skipped: ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
        }
      }

      // OM-16 — decorate with the kernel-derived readiness alongside the
      // push-based action_status. Same insertion point, same "never breaks the
      // response" contract: `withReadiness` swallows its own failures.
      // #1471 — one order across local and source-only entries. The catalog sorts
      // its own entries, but source-only ones used to follow in index order.
      items.sort(byDisplayName);
      const decorated = await Promise.all(
        items.map((p) =>
          withReadiness(
            withActionStatus(p, deps.pluginStatusRegistry),
            deps.registry,
            deps.vault,
            deps.llmReadiness,
            // #1453 — the same pushed status, read a second time for a
            // different question: `withActionStatus` carries the plugin's own
            // copy for the pill, readiness turns an `error` into a state the
            // badge cannot render as healthy.
            deps.pluginStatusRegistry,
          ),
        ),
      );
      const body: StoreListResponse = {
        items: decorated,
        next_cursor: null,
        total: decorated.length,
        ...(sources ? { sources } : {}),
      };
      res.json(body);
    } catch (err) {
      answerInternalError(res, { code: 'store.list_failed', text: READ_FAILED_TEXT }, err, 'store');
    }
  });

  router.get('/:id', async (req: Request, res: Response) => {
    try {
      const rawId = req.params['id'];
      const id = typeof rawId === 'string' ? rawId : undefined;
      if (!id) {
        res.status(400).json({ code: 'store.invalid_id', message: 'missing id' });
        return;
      }

      const entry = deps.catalog.get(id) ?? retiredKindEntryOf(deps.catalog, id);
      if (!entry) {
        // Not local — try the remote sources so a source-only plugin's detail
        // page resolves (otherwise the store list would link to a 404).
        const remote = await resolveRemotePlugin(deps.client, id);
        if (remote) {
          // OM-06 / #671 — a source-only entry is exactly where this used to go
          // wrong: no local manifest, so nothing checked whether an active
          // plugin already provides the same capability, and the store
          // advertised an install that `InstallService.create` then refused
          // with 409. The source summary carries `provides`, so the same
          // rule applies here.
          // `?? []` is load-bearing: a source summary may omit `provides`
          // entirely (older source payloads, and every fixture that predates
          // this), and iterating undefined would 500 the detail page — a
          // strictly worse outcome than the button this is trying to fix.
          const remoteCollision = findProvidesCollision(
            id,
            remote.provides ?? [],
            deps.catalog,
            deps.registry,
          );
          const body: StoreGetResponse = {
            plugin: remote,
            manifest: remote.source ? { source: remote.source } : {},
            install_available: !remoteCollision,
            ...(remoteCollision
              ? {
                  blocking_reasons: [
                    alreadyProvidedReason(remoteCollision),
                  ],
                  blocked_by_active_provider: {
                    capability: remoteCollision.capability,
                    owner_id: remoteCollision.ownerId,
                  },
                }
              : {}),
          };
          res.json(body);
          return;
        }
        res
          .status(404)
          .json({ code: 'store.plugin_not_found', message: `no plugin with id '${id}'` });
        return;
      }

      // OB-29-0: hide reference-only plugins from the detail endpoint too,
      // not just the list. Admin UI must never surface them.
      if (entry.plugin.is_reference_only === true) {
        res
          .status(404)
          .json({ code: 'store.plugin_not_found', message: `no plugin with id '${id}'` });
        return;
      }

      let plugin = withRemovablePackage(
        applyInstallState(entry, deps.registry),
        deps.uploadedPackages,
      );
      let manifest = entry.manifest;
      // #1495 — a package fetched from the Hub and not installed (a cancelled
      // prerequisites wizard leaves exactly that) is a local catalog entry,
      // so this response used to carry no `source`. Without it the install
      // button skipped the Hub route, created the install job directly, and
      // an agent whose parent was missing got a raw 409
      // `install.missing_dependencies` instead of the prerequisites wizard.
      // Only for exactly that package: in the upload store, and byte-identical
      // (sha256) to a version the Hub offers. `source` makes the button go
      // through the Hub route, which then recognises the package as already
      // present. A bundled or built-in plugin the Hub mirrors, or an
      // administrator's own zip at the Hub's version, keeps installing directly —
      // through the Hub route the ingest would refuse both.
      const uploaded =
        plugin.install_state === 'available' && !plugin.source
          ? deps.uploadedPackages?.get(id)
          : undefined;
      if (uploaded) {
        const resolved = await resolveSourceEntry(deps.client, id);
        const offer = resolved
          ? sourceOfferOverStaleDownload(plugin, resolved, deps.uploadedPackages)
          : undefined;
        const same = resolved?.entry.versions.find(
          (v) =>
            v.version === uploaded.version &&
            v.sha256.toLowerCase() === uploaded.sha256.toLowerCase(),
        );
        if (offer) {
          plugin = offer;
          // The local manifest describes the older download.
          manifest = offer.source ? { source: offer.source } : {};
        } else if (resolved && same) {
          plugin = {
            ...plugin,
            source: {
              name: resolved.source,
              download_url: same.download_url,
              sha256: same.sha256,
            },
          };
        }
      }
      // C6 — update detection on the detail page: if this installed plugin is
      // also advertised by a source with a newer version, flag it (+ source).
      if (plugin.install_state === 'installed' && deps.client?.hasSources()) {
        try {
          const resolved = await resolveSourceEntry(deps.client, id);
          // #1459 — the same provenance + update rule as the list.
          if (resolved) {
            plugin = enrichWithSource(plugin, resolved, deps.registry, deps.uploadedPackages);
          }
        } catch {
          // source hiccup → keep the local 'installed' view, never 500
        }
      }
      // OM-06 / #671 — `install_state === 'available'` only says the plugin is
      // not already installed. It does not ask whether the CAPABILITY is
      // already covered, so the store offered "Install" for a provider whose
      // slot was taken, and `InstallService.create` then refused the click
      // with 409 `install.capability_already_provided`. Same check, same
      // helper, one turn earlier — the button now matches what the server
      // will actually do.
      const collision = findProvidesCollision(
        id,
        plugin.provides ?? [],
        deps.catalog,
        deps.registry,
      );
      const installAvailable = plugin.install_state === 'available' && !collision;
      plugin = withActionStatus(plugin, deps.pluginStatusRegistry);
      // OM-16 — see the list handler. Orthogonal to install_state.
      plugin = await withReadiness(
        plugin,
        deps.registry,
        deps.vault,
        deps.llmReadiness,
        deps.pluginStatusRegistry,
      );
      // Issue #453 — decorate with the advisory code-scan verdict. Pure
      // lookup (never triggers a scan); a store hiccup degrades to "no
      // verdict shown", never a 500.
      let verdict;
      if (deps.verdicts) {
        try {
          verdict = await deps.verdicts.getForPlugin(id);
        } catch {
          verdict = undefined;
        }
      }
      const viewerEmail = sessionOf(req)?.email;
      const body: StoreGetResponse = {
        plugin,
        manifest,
        install_available: installAvailable,
        ...(deps.registry.get(id) && viewerEmail && deps.hasBuilderDraft
          ? { has_builder_draft: await deps.hasBuilderDraft(viewerEmail, id) }
          : {}),
        ...(deps.registry.get(id) && deps.hasSelfExtensionTemplates
          ? { has_self_extension_templates: deps.hasSelfExtensionTemplates(id) }
          : {}),
        ...(plugin.incompatibility_reasons || collision
          ? {
              blocking_reasons: [
                ...(plugin.incompatibility_reasons ?? []),
                ...(collision ? [alreadyProvidedReason(collision)] : []),
              ],
            }
          : {}),
        ...(verdict ? { verdict } : {}),
        ...(collision
          ? {
              blocked_by_active_provider: {
                capability: collision.capability,
                owner_id: collision.ownerId,
              },
            }
          : {}),
      };
      res.json(body);
    } catch (err) {
      answerInternalError(res, { code: 'store.get_failed', text: READ_FAILED_TEXT }, err, 'store');
    }
  });

  // Issue #453 — administrator acknowledgement of a code-scan verdict. Advisory
  // model as in #452: any authenticated administrator may acknowledge (idaria has no role
  // differentiation yet — see the acknowledged gap in agentBuilder.ts), but
  // acknowledged_by/acknowledged_at are persisted for audit.
  router.post('/:id/verdict/acknowledgement', async (req: Request, res: Response) => {
    const acknowledgedBy = signedInEmail(req);
    try {
      const rawId = req.params['id'];
      const id = typeof rawId === 'string' ? rawId : undefined;
      if (!id) {
        res.status(400).json({ code: 'store.invalid_id', message: 'missing id' });
        return;
      }
      if (!deps.verdicts) {
        res.status(404).json({
          code: 'store.verdicts_unavailable',
          message: 'code-scan verdicts are not enabled on this deployment',
        });
        return;
      }
      const acknowledgement = await deps.verdicts.acknowledge(id, acknowledgedBy);
      if (!acknowledgement) {
        res.status(404).json({
          code: 'store.verdict_not_found',
          message: `no code-scan verdict recorded for plugin '${id}'`,
        });
        return;
      }
      res.json({ acknowledgement });
    } catch (err) {
      answerInternalError(res, { code: 'store.acknowledgement_failed', text: WRITE_FAILED_TEXT }, err, 'store');
    }
  });

  return router;
}

function asOptionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/** Overlay the installedRegistry onto the catalog-derived Plugin record. */
function applyInstallState(
  entry: PluginCatalogEntry,
  registry: InstalledRegistry,
): Plugin {
  // #1481 — what an uninstall of a package that ships in the image means:
  // it stays uninstalled, unless the boot selects it as a required provider.
  const plugin: Plugin =
    entry.origin === 'bundled'
      ? {
          ...entry.plugin,
          built_in_uninstall: BOOT_MANAGED_BUILT_IN_IDS.has(entry.plugin.id)
            ? 'reinstalled_at_boot'
            : 'persistent',
        }
      : entry.plugin;
  // Incompatible stays incompatible — registry state only overrides
  // "available" → "installed". Legacy plugins remain blocked.
  if (plugin.install_state === 'incompatible') return plugin;
  const installed = registry.get(plugin.id);
  if (installed) {
    // #1089 — `install_origin` rides along with the state it qualifies: both
    // come from the same registry entry, and every store response goes through
    // here. Absent when the entry predates the field (see the
    // `InstalledAgent.origin` doc comment), which readers must not read as
    // 'bundled'.
    return {
      ...plugin,
      install_state: 'installed',
      ...(installed.origin ? { install_origin: installed.origin } : {}),
    };
  }
  // Spec 2042 §5.10, the contract step — a package of a retired kind that is
  // not installed is never offered: the install would be refused.
  if (plugin.retired_kind !== undefined) return retiredKindEntry(plugin, plugin.retired_kind);
  if (!isInstallableKind(plugin.kind)) return retiredKindEntry(plugin, plugin.kind);
  return plugin;
}

/**
 * ADR 0458 — the store record of a package whose kind is gone. The catalog
 * has no entry for it, so without this an installed one would be missing from
 * the list and its page would answer 404. Built from what the manifest
 * declares (`RetiredKindPackage.declared`), marked with `retired_kind`. An
 * installed one carries readiness `errored` with `kind_retired` like any
 * plugin that did not start, and `update-available` when a Hub has a newer
 * version; one that is not installed is `incompatible` and removable. A
 * package whose manifest is unreadable beyond its kind has no record.
 */
function retiredKindEntryOf(
  catalog: Pick<PluginCatalog, 'retiredKindOf'>,
  id: string,
): PluginCatalogEntry | undefined {
  const retired = catalog.retiredKindOf(id);
  return retired ? retiredKindCatalogShape(retired) : undefined;
}

function retiredKindEntries(catalog: Pick<PluginCatalog, 'retiredPackages'>): PluginCatalogEntry[] {
  return catalog.retiredPackages().flatMap((retired) => retiredKindCatalogShape(retired) ?? []);
}

function retiredKindCatalogShape(retired: RetiredKindPackage): PluginCatalogEntry | undefined {
  if (!retired.declared) return undefined;
  return {
    plugin: retired.declared.plugin,
    manifest: retired.declared.manifest,
    source_path: retired.source_path,
    source_kind: 'manifest-v1',
    origin: 'installed',
  };
}

/** Spec 2042 §5.10 — an uninstalled package of a retired kind: listed, not
 *  offered, with the reason the install would be refused. */
function retiredKindEntry(plugin: Plugin, kind: string): Plugin {
  return {
    ...plugin,
    install_state: 'incompatible',
    incompatibility_reasons: [
      ...(plugin.incompatibility_reasons ?? []),
      `kind '${kind}' is retired: this version can no longer be installed`,
    ],
  };
}

function matchesSearch(plugin: Plugin, search: string | undefined): boolean {
  if (!search) return true;
  const needle = search.trim().toLowerCase();
  if (!needle) return true;
  // #1471 — the localized descriptions too: a word that only appears in the
  // German description is what a German-speaking administrator types.
  const haystack = [
    plugin.name,
    plugin.description,
    plugin.id,
    ...Object.values(plugin.description_localized ?? {}),
  ];
  return haystack.some(
    (text) => typeof text === 'string' && text.toLowerCase().includes(needle),
  );
}

/** #1471 — display-name order, case-insensitive; the id breaks ties so two
 *  plugins with the same name keep a stable order between requests. */
function byDisplayName(a: Plugin, b: Plugin): number {
  return (
    a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }) ||
    a.id.localeCompare(b.id)
  );
}

function matchesCategory(plugin: Plugin, category: string | undefined): boolean {
  if (!category) return true;
  return plugin.categories.includes(category);
}

/** Resolve a single plugin id against the remote sources (for the detail
 *  endpoint). Returns null if absent or any source is unreachable. */
/** The English fallback line for `blocking_reasons` (OM-06 / #671).
 *
 *  `blocking_reasons` is a list of server-authored strings the client can only
 *  print, so it is the SAME sentence the 409 of the install would return
 *  (#1814, `describeProviderCollision`). The actionable version, with a link
 *  to the page that manages the capability, is built client-side from
 *  `blocked_by_active_provider`. */
const alreadyProvidedReason = describeProviderCollision;

async function resolveRemotePlugin(
  client: PluginSourceClient | undefined,
  id: string,
): Promise<Plugin | null> {
  const resolved = await resolveSourceEntry(client, id);
  return resolved ? sourceEntryToPlugin(resolved) : null;
}

/** The source entry for `id`, or null — no sources, not listed, or a
 *  source hiccup (which must never fail a store response). */
async function resolveSourceEntry(
  client: PluginSourceClient | undefined,
  id: string,
): Promise<ResolvedSourcePlugin | null> {
  if (!client?.hasSources()) return null;
  try {
    const { plugins } = await client.listAll();
    return plugins.find((p) => p.entry.id === id) ?? null;
  } catch {
    return null;
  }
}

/** The `source` marker for a remote source entry: the download coordinates
 *  of its latest advertised version. */
function sourceRef(
  resolved: ResolvedSourcePlugin,
): NonNullable<Plugin['source']> {
  const { source, entry } = resolved;
  const ver =
    entry.versions.find((v) => v.version === entry.latest_version) ??
    entry.versions[0]!;
  return { name: source, download_url: ver.download_url, sha256: ver.sha256 };
}

/** #1459 — the `source` a LOCAL plugin may carry: only when its ingested
 *  package was downloaded from that very source. The coordinates are those
 *  of the downloaded version and the checksum is the one recorded at ingest,
 *  not the source's latest artifact. An administrator upload, a built-in or a
 *  local-dev package gets none: the source listing the same id says nothing about
 *  where these bytes came from. */
function sourceRefForLocal(
  id: string,
  resolved: ResolvedSourcePlugin,
  packages: StoreDeps['uploadedPackages'],
): Plugin['source'] | undefined {
  const pkg = packages?.get(id);
  if (!pkg || pkg.uploaded_by !== uploadedBySource(resolved.source)) return undefined;
  // A version the index no longer lists has no coordinates to name; pairing
  // the latest artifact's URL with this package's checksum would be wrong.
  const ver = resolved.entry.versions.find((v) => v.version === pkg.version);
  if (!ver) return undefined;
  return {
    name: resolved.source,
    download_url: ver.download_url,
    sha256: pkg.sha256 || ver.sha256,
  };
}

/** The source's entry for a plugin whose local package is an out-of-date source
 *  download nobody installed — opening the install dialog fetches the package,
 *  so cancelling it leaves one behind. That package is a download, not a
 *  choice: unlike an install or an administrator's own upload it must not hide the
 *  source's newer version. Stays `removable_package`, the old files are still
 *  there until the install replaces them. */
function sourceOfferOverStaleDownload(
  existing: Plugin,
  resolved: ResolvedSourcePlugin,
  packages: StoreDeps['uploadedPackages'],
): Plugin | undefined {
  // An uninstalled download of a retired kind (`agent`, or one that is gone:
  // `incompatible` for that reason alone) yields to the source's migrated
  // version too.
  const retiredOnly =
    existing.install_state === 'incompatible' &&
    (existing.retired_kind !== undefined || !isInstallableKind(existing.kind)) &&
    isInstallableKind(resolved.entry.kind);
  if (existing.install_state !== 'available' && !retiredOnly) return undefined;
  const pkg = packages?.get(existing.id);
  if (!pkg || pkg.uploaded_by !== uploadedBySource(resolved.source)) return undefined;
  if (!isNewerVersion(resolved.entry.latest_version, pkg.version)) return undefined;
  return { ...sourceEntryToPlugin(resolved), removable_package: true };
}

/** Enrich a local store entry with its `source` (when its package is the
 *  source's download, #1459), and flag it as `update-available` (C6) when the source
 *  advertises a newer version than the installed one — whatever the origin of
 *  the installed bytes. Only installed plugins are eligible — an `available`
 *  or `incompatible` entry keeps its state, except an out-of-date source download
 *  (`sourceOfferOverStaleDownload`). Returns a copy (catalog objects are shared
 *  across requests and must not be mutated). */
function enrichWithSource(
  existing: Plugin,
  resolved: ResolvedSourcePlugin,
  registry: InstalledRegistry,
  packages: StoreDeps['uploadedPackages'],
): Plugin {
  const offer = sourceOfferOverStaleDownload(existing, resolved, packages);
  if (offer) return offer;
  const source =
    existing.source ??
    sourceRefForLocal(existing.id, resolved, packages);
  const withSource = source ? { ...existing, source } : { ...existing };
  if (existing.install_state === 'installed') {
    const sourceLatest = resolved.entry.latest_version;
    const installedVersion =
      registry.get(existing.id)?.installed_version ?? existing.version;
    if (isNewerVersion(sourceLatest, installedVersion)) {
      return {
        ...withSource,
        install_state: 'update-available',
        available_version: sourceLatest,
      };
    }
  }
  return withSource;
}

/** Parse the numeric `X.Y.Z` core of a semver (pre-release/build stripped).
 *  Returns null when any segment is non-numeric — callers treat that as
 *  "can't compare" and never recommend an update. */
function parseSemver(v: string): number[] | null {
  const core = v.trim().split(/[-+]/)[0] ?? '';
  const parts = core.split('.');
  const nums = parts.map((p) => Number(p));
  if (nums.length === 0 || nums.some((n) => !Number.isInteger(n) || n < 0)) {
    return null;
  }
  return nums;
}

/** True iff `candidate` is a strictly newer version than `current`. Conservative:
 *  unparseable inputs → false (no spurious update prompts). */
function isNewerVersion(candidate: string, current: string): boolean {
  const a = parseSemver(candidate);
  const b = parseSemver(current);
  if (!a || !b) return false;
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x !== y) return x > y;
  }
  return false;
}

/** Map a remote source entry → the `Plugin` shape the store list returns.
 *  Uses the latest advertised version. The source's `manifest_summary` is a
 *  display teaser; the authoritative summary is computed from the real
 *  manifest once the package is fetched + ingested. The permissions are
 *  projected anyway (#1457): the detail page is where an administrator reviews them
 *  BEFORE installing, and the install flow never shows memory, graph or
 *  network access. They go through the same parser as a local manifest, so an
 *  untrusted or malformed block degrades to "declared none" field by field. */
export function sourceEntryToPlugin(resolved: ResolvedSourcePlugin): Plugin {
  const { entry } = resolved;
  const ver =
    entry.versions.find((v) => v.version === entry.latest_version) ??
    entry.versions[0]!;
  const summary = ver.manifest_summary ?? {};
  const setupFields = Array.isArray(summary.setup_fields)
    ? (summary.setup_fields as unknown as PluginSetupField[])
    : [];
  const setupGuide =
    summary.setup_guide && Object.keys(summary.setup_guide).length > 0
      ? summary.setup_guide
      : undefined;
  // OM-15 (#602) — re-validate the untrusted source teaser through the same
  // parser the local catalog uses, so a malformed remote profile degrades to
  // "no prerequisites row" instead of a raw/partial object on the card.
  const setupProfile = parseSetupProfile(summary.setup_profile);

  return {
    id: entry.id,
    kind: entry.kind,
    name: entry.name,
    version: ver.version,
    latest_version: entry.latest_version,
    description: entry.description,
    ...(entry.description_localized
      ? { description_localized: entry.description_localized }
      : {}),
    authors: entry.authors,
    license: entry.license,
    icon_url: entry.icon_url,
    categories: entry.categories,
    domain: entry.domain,
    compat_core: ver.compat_core,
    signed: false,
    signed_by: null,
    setup_fields: setupFields,
    permissions_summary: extractPermissions(
      asPermissionsRecord(summary.permissions),
      entry.id,
    ),
    integrations_summary: [],
    // Spec 2042 §5.10 — a source version of a retired kind is listed, never
    // offered: the install would be refused.
    install_state: isInstallableKind(entry.kind) ? 'available' : 'incompatible',
    ...(isInstallableKind(entry.kind)
      ? {}
      : { incompatibility_reasons: [`kind '${entry.kind}' is retired: this version can no longer be installed`] }),
    depends_on: Array.isArray(summary.depends_on) ? summary.depends_on : [],
    jobs: [],
    provides: Array.isArray(summary.provides) ? summary.provides : [],
    requires: Array.isArray(summary.requires) ? summary.requires : [],
    // #795 — optional prerequisites travel with the teaser so the consent UI
    // can list them as "optional" rather than silently omitting them. Same
    // defensive shape as the two above: an untrusted source payload that
    // sends a non-array is treated as "declared none".
    ...(Array.isArray(summary.optional_requires)
      ? { optional_requires: summary.optional_requires }
      : {}),
    multi_instance: true,
    privacy_class: 'default',
    ...(setupGuide ? { setup_guide: setupGuide } : {}),
    ...(setupProfile ? { setup_profile: setupProfile } : {}),
    source: sourceRef(resolved),
  };
}

/** The source payload is untrusted: anything but a plain object is
 *  "declared none". */
function asPermissionsRecord(
  value: unknown,
): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

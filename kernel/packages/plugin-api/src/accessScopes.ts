/**
 * ADR 0424 — access scopes: a plugin names what needs protecting, the administrator
 * decides who gets it, the kernel checks it.
 *
 * A plugin declares scopes in `permissions.access_scopes` of its manifest
 * ({@link AccessScopeDeclaration}). The administrator binds each scope to people
 * and groups on the plugin's consent surface. The kernel then checks a scope
 *
 *  - at a route registered with `{ scope }` (`RouteRegisterOptions.scope`),
 *    after authentication and before the plugin's router runs;
 *  - at a tool registered with `{ accessScope }`
 *    (`ToolRegistrationOptions.accessScope`), wherever its handler is called,
 *    for everyone the answer reaches. An unattended run (a schedule, a
 *    trigger, a workflow step, an API key call) has no readers; there the
 *    scope must be held by the run's originator, and the kernel records the
 *    run.
 *
 * A handler that decides more finely reads the caller the kernel stated
 * ({@link RouteCaller}, {@link requireRouteScope}) or asks
 * `ctx.accessScopes` ({@link AccessScopesAccessor}).
 *
 * Everything here refuses when the host said nothing: a kernel that does not
 * know access scopes sets no caller and publishes no accessor, so
 * {@link requireRouteScope} throws and a plugin that guards on
 * `ctx.accessScopes` registers nothing. A plugin that uses scopes also raises
 * the floor of `compat.core` to the plugin-api version of the first kernel
 * that publishes `ctx.accessScopes` (a later minor than 1.126.0, whose kernel
 * refuses every scoped registration).
 *
 * A scope protects against callers, not against plugin code: a plugin runs in
 * the kernel process (ADR 0411).
 */

/** Grammar of a scope id as a plugin declares it: lower-case dotted segments
 *  (`hr.absences`). No colon, so `<plugin id>:<scope id>` splits at the last
 *  one. */
export const ACCESS_SCOPE_ID_PATTERN = /^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)*$/;

/** Longest scope id the kernel reads. */
export const ACCESS_SCOPE_ID_MAX_LENGTH = 64;

/** Most scopes one manifest declares; entries after these are rejected. */
export const ACCESS_SCOPES_MAX_DECLARED = 16;

/** Longest label per locale. */
export const ACCESS_SCOPE_LABEL_MAX_LENGTH = 80;

/** Longest reason per locale. */
export const ACCESS_SCOPE_REASON_MAX_LENGTH = 400;

/** Prefix of the capability token a scope is granted as. */
export const ACCESS_SCOPE_CAPABILITY_PREFIX = 'scope:';

/** `code` of the refusal a caller without the scope gets, from the kernel and
 *  from {@link routeScopeGuard} alike. */
export const ACCESS_SCOPE_REQUIRED_CODE = 'access.scope_required';

/** HTTP status of that refusal. */
export const ACCESS_SCOPE_REQUIRED_STATUS = 403;

/** The request property the kernel states the caller on (`req.idariaCaller`). */
export const ROUTE_CALLER_REQUEST_KEY = 'idariaCaller';

/**
 * Text for the administrator: a locale map (`{ en: …, de: … }`), or a bare string,
 * which reads as English (the manifest rule of `identity.description`).
 */
export type AccessScopeText = string | Readonly<Record<string, string>>;

/**
 * One entry of `permissions.access_scopes` as written in `manifest.yaml`.
 *
 * ```yaml
 * permissions:
 *   access_scopes:
 *     - id: hr.absences
 *       label: { en: "Absences", de: "Abwesenheiten" }
 *       reason: { en: "Shows who is absent and why.", de: "Zeigt, wer warum abwesend ist." }
 * ```
 */
export interface AccessScopeDeclaration {
  /** Local id ({@link ACCESS_SCOPE_ID_PATTERN}). The kernel names the scope
   *  `<plugin id>:<id>`; a plugin cannot name another plugin's scope. */
  readonly id: string;
  /** What the administrator binds, in a few words. */
  readonly label: AccessScopeText;
  /** What a holder gets to see or do: the administrator decides on this sentence. */
  readonly reason: AccessScopeText;
}

/** A declared scope as the kernel keeps it: texts as locale maps. */
export interface DeclaredAccessScope {
  readonly id: string;
  readonly label: Readonly<Record<string, string>>;
  readonly reason: Readonly<Record<string, string>>;
}

/** Why an entry of the declaration was not read. */
export type AccessScopeDeclarationProblem =
  /** `permissions.access_scopes` is not a list. Nothing was read. */
  | 'not_a_list'
  /** The entry is not a mapping. */
  | 'not_an_entry'
  /** `id` is missing, too long, or not of the id grammar. */
  | 'invalid_id'
  /** An earlier entry has the same `id`; the first one counts. */
  | 'duplicate_id'
  /** `label` is missing, empty, too long, or not a string or locale map. */
  | 'invalid_label'
  /** `reason` is missing, empty, too long, or not a string or locale map. */
  | 'invalid_reason'
  /** More than {@link ACCESS_SCOPES_MAX_DECLARED} entries. */
  | 'too_many';

export interface RejectedAccessScope {
  /** Position in the list; `-1` for {@link AccessScopeDeclarationProblem} `not_a_list`. */
  readonly index: number;
  /** The entry's `id` when it was a string, for the warning line. */
  readonly id?: string;
  readonly problem: AccessScopeDeclarationProblem;
}

export interface ParsedAccessScopes {
  readonly scopes: readonly DeclaredAccessScope[];
  readonly rejected: readonly RejectedAccessScope[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A locale key of a text map: a language tag such as `en`, `de`, `pt-BR`. */
const ACCESS_SCOPE_LOCALE_PATTERN = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;

/** Most locales one text carries. */
const ACCESS_SCOPE_MAX_LOCALES = 32;

/**
 * The id grammar of a plugin, restated from the kernel's manifest loader
 * (`PLUGIN_ID_PATTERN`): npm-style, lower case, optionally scoped. It holds
 * no colon, so a capability token splits unambiguously.
 */
const PLUGIN_ID_PATTERN = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const PLUGIN_ID_MAX_LENGTH = 214;

function isPluginId(id: string): boolean {
  return id.length <= PLUGIN_ID_MAX_LENGTH && PLUGIN_ID_PATTERN.test(id);
}

/** A bare string reads as English; a locale map keeps its non-empty entries.
 *  `undefined` when nothing usable remains, a key is no language tag, there
 *  are too many locales, or one text is too long. */
function readScopeText(raw: unknown, maxLength: number): Readonly<Record<string, string>> | undefined {
  const entries: Array<readonly [string, unknown]> =
    typeof raw === 'string' ? [['en', raw]] : isRecord(raw) ? Object.entries(raw) : [];
  if (entries.length > ACCESS_SCOPE_MAX_LOCALES) return undefined;
  const texts: Record<string, string> = {};
  for (const [locale, value] of entries) {
    if (!ACCESS_SCOPE_LOCALE_PATTERN.test(locale)) return undefined;
    if (typeof value !== 'string') return undefined;
    const text = value.trim();
    if (text.length === 0) continue;
    if (text.length > maxLength) return undefined;
    texts[locale] = text;
  }
  return Object.keys(texts).length > 0 ? texts : undefined;
}

/** Whether `id` is a scope id a plugin may declare. */
export function isAccessScopeId(id: unknown): id is string {
  return (
    typeof id === 'string' &&
    id.length <= ACCESS_SCOPE_ID_MAX_LENGTH &&
    ACCESS_SCOPE_ID_PATTERN.test(id)
  );
}

/**
 * Read `permissions.access_scopes`. The one reader for the kernel's catalogue
 * loader and for tooling that checks a manifest before publishing, so both
 * accept the same declarations.
 *
 * An entry that is not valid is left out and reported; it is never repaired.
 * Leaving out is the closed direction: a route or tool that names a scope the
 * kernel did not read fails to register, it does not run unscoped.
 */
export function parseAccessScopesDeclaration(raw: unknown): ParsedAccessScopes {
  if (raw === undefined || raw === null) return { scopes: [], rejected: [] };
  if (!Array.isArray(raw)) {
    return { scopes: [], rejected: [{ index: -1, problem: 'not_a_list' }] };
  }
  const scopes: DeclaredAccessScope[] = [];
  const rejected: RejectedAccessScope[] = [];
  const seen = new Set<string>();
  raw.forEach((entry: unknown, index: number) => {
    const reject = (problem: AccessScopeDeclarationProblem): void => {
      const id = isRecord(entry) && typeof entry['id'] === 'string' ? entry['id'] : undefined;
      rejected.push({ index, ...(id !== undefined ? { id } : {}), problem });
    };
    if (index >= ACCESS_SCOPES_MAX_DECLARED) return reject('too_many');
    if (!isRecord(entry)) return reject('not_an_entry');
    const id = entry['id'];
    if (!isAccessScopeId(id)) return reject('invalid_id');
    if (seen.has(id)) return reject('duplicate_id');
    const label = readScopeText(entry['label'], ACCESS_SCOPE_LABEL_MAX_LENGTH);
    if (!label) return reject('invalid_label');
    const reason = readScopeText(entry['reason'], ACCESS_SCOPE_REASON_MAX_LENGTH);
    if (!reason) return reject('invalid_reason');
    seen.add(id);
    scopes.push({ id, label, reason });
  });
  return { scopes, rejected };
}

/**
 * The capability token a scope is granted as: `scope:<plugin id>:<scope id>`.
 * No wildcard covers it; there is no `scope:*`, and the `*` an API key's own
 * scopes know never answers an access scope. Throws for anything that is not
 * a plugin id and a scope id.
 */
export function accessScopeCapability(pluginId: string, scopeId: string): string {
  if (!isPluginId(pluginId) || !isAccessScopeId(scopeId)) {
    throw new Error(`accessScopeCapability: not a scope of a plugin (${JSON.stringify(pluginId)}, ${JSON.stringify(scopeId)})`);
  }
  return `${ACCESS_SCOPE_CAPABILITY_PREFIX}${pluginId}:${scopeId}`;
}

/** The plugin and scope a capability token names, or `undefined` when it is
 *  not a scope token. A scope id holds no colon, so the last one separates. */
export function parseAccessScopeCapability(
  capability: string,
): { readonly pluginId: string; readonly scopeId: string } | undefined {
  if (!capability.startsWith(ACCESS_SCOPE_CAPABILITY_PREFIX)) return undefined;
  const rest = capability.slice(ACCESS_SCOPE_CAPABILITY_PREFIX.length);
  const cut = rest.lastIndexOf(':');
  if (cut <= 0) return undefined;
  const pluginId = rest.slice(0, cut);
  const scopeId = rest.slice(cut + 1);
  if (!isPluginId(pluginId) || !isAccessScopeId(scopeId)) return undefined;
  return { pluginId, scopeId };
}

/** How the kernel authenticated the caller of a route: the route's auth mode.
 *  `public` and `custom` routes have no caller the kernel knows. */
export type RouteCallerKind = 'session' | 'teams-sso';

/**
 * Why a caller holds a scope.
 *
 *  - `binding`: the administrator bound the scope to this person, or to a group
 *    the person is in.
 *  - `administrator`: no binding covers the person; they hold the scope
 *    because the kernel resolved them to an administrator account
 *    (ADR 0424 "Administrators"). The kernel records such use.
 */
export type AccessScopeHolding = 'binding' | 'administrator';

export interface HeldAccessScope {
  /** Local scope id, as declared by this plugin. */
  readonly id: string;
  readonly via: AccessScopeHolding;
}

/**
 * The caller of a `session` or `teams-sso` route, as the kernel states it on
 * `req.idariaCaller` after authentication. On EVERY plugin route, whatever
 * its auth mode, the kernel first removes a value already there; it sets one
 * only on `session` and `teams-sso` routes. The value is frozen and the
 * property neither writable nor configurable, so nothing later in the chain
 * replaces it.
 */
export interface RouteCaller {
  readonly kind: RouteCallerKind;
  /**
   * The person, in the form agent availability uses (`user:<e-mail>`, lower
   * case). Absent when the kernel authenticated the request but can name no
   * person for it; such a caller holds no scope through a binding.
   */
  readonly principal?: string;
  /** Whether the kernel resolved the caller to an administrator account.
   *  On a `session` route that is every caller (ADR 0113). */
  readonly administrator: boolean;
  /** The scopes of THIS plugin the caller holds. Never another plugin's. */
  readonly scopes: readonly HeldAccessScope[];
}

function isHeldAccessScope(value: unknown): value is HeldAccessScope {
  return (
    isRecord(value) &&
    isAccessScopeId(value['id']) &&
    (value['via'] === 'binding' || value['via'] === 'administrator')
  );
}

function isRouteCaller(value: unknown): value is RouteCaller {
  if (!isRecord(value)) return false;
  if (value['kind'] !== 'session' && value['kind'] !== 'teams-sso') return false;
  if (value['principal'] !== undefined && typeof value['principal'] !== 'string') return false;
  if (typeof value['administrator'] !== 'boolean') return false;
  const scopes = value['scopes'];
  return Array.isArray(scopes) && scopes.every(isHeldAccessScope);
}

/**
 * The caller the kernel stated on this request, or `undefined`: on a kernel
 * that does not know access scopes, on a `public` or `custom` route, and for
 * a value that is not a well-formed {@link RouteCaller}.
 */
export function readRouteCaller(req: unknown): RouteCaller | undefined {
  if (typeof req !== 'object' || req === null) return undefined;
  const caller = (req as Record<string, unknown>)[ROUTE_CALLER_REQUEST_KEY];
  return isRouteCaller(caller) ? caller : undefined;
}

/** Why {@link requireRouteScope} refused. For the server log, never for the
 *  response. */
export type RouteScopeRefusal =
  /** The kernel stated no caller: it does not know access scopes, or the
   *  route is `public` or `custom`. */
  | 'no_caller'
  /** The caller does not hold the scope. */
  | 'not_held';

/**
 * The refusal of a caller without the scope. `status` and `code` are what the
 * response carries; the message names no scope and no group, so a caller
 * learns nothing about what exists. On a kernel that enforces scopes, a
 * handler that lets it escape still answers `403 access.scope_required`: the
 * terminal handler there maps the error by `code`. A kernel before that
 * answers a generic 403, so catch it, or use {@link routeScopeGuard}, which
 * sends {@link AccessScopeRequiredError.toResponseBody} itself.
 */
export class AccessScopeRequiredError extends Error {
  readonly status = ACCESS_SCOPE_REQUIRED_STATUS;
  readonly code = ACCESS_SCOPE_REQUIRED_CODE;
  /** For the server log only. Not enumerable: a serializer that walks the
   *  error's own properties does not echo it into a response. */
  declare readonly refusal: RouteScopeRefusal;
  /** For the server log only. Not enumerable, like {@link refusal}. */
  declare readonly scopeId: string;

  constructor(scopeId: string, refusal: RouteScopeRefusal) {
    super('You do not have access to this.');
    this.name = 'AccessScopeRequiredError';
    Object.defineProperty(this, 'scopeId', { value: scopeId, enumerable: false });
    Object.defineProperty(this, 'refusal', { value: refusal, enumerable: false });
  }

  /** The response body, the same one the kernel sends at a scoped route. */
  toResponseBody(): { readonly code: string; readonly message: string } {
    return { code: this.code, message: this.message };
  }
}

/**
 * The caller of this request if they hold `scopeId`; otherwise throws
 * {@link AccessScopeRequiredError}. For a handler that serves several scopes
 * under one prefix, or narrows inside a route the kernel already checked.
 *
 * Refuses without a caller, so a kernel that does not know access scopes
 * serves nothing through it.
 */
export function requireRouteScope(req: unknown, scopeId: string): RouteCaller {
  const caller = readRouteCaller(req);
  if (!caller) throw new AccessScopeRequiredError(scopeId, 'no_caller');
  if (!caller.scopes.some((held) => held.id === scopeId)) {
    throw new AccessScopeRequiredError(scopeId, 'not_held');
  }
  return caller;
}

/** As much of an Express response as {@link routeScopeGuard} uses. */
export interface RouteScopeGuardResponse {
  status(code: number): { json(body: unknown): unknown };
}

/**
 * {@link requireRouteScope} as a middleware for a router or a single path:
 * `router.use('/absences', routeScopeGuard('hr.absences'))`. A caller without
 * the scope gets `403 access.scope_required`; the handler behind it does not
 * run. This package imports no Express types; the shape is structural.
 */
export function routeScopeGuard(
  scopeId: string,
): (req: unknown, res: RouteScopeGuardResponse, next: (err?: unknown) => void) => void {
  return (req, res, next) => {
    try {
      requireRouteScope(req, scopeId);
    } catch (err) {
      if (err instanceof AccessScopeRequiredError) {
        res.status(err.status).json(err.toResponseBody());
        return;
      }
      // #2760 — Express reads a falsy value, 'route' or 'router' as "go on",
      // not as an error: anything thrown goes on as a real Error.
      next(err instanceof Error ? err : new Error('route scope check failed', { cause: err }));
      return;
    }
    next();
  };
}

/** Why a scope is not held, as far as plugin code learns it. Never who lacks
 *  it. For the plugin's log and its own wording, not for a response body. */
export type AccessScopeRefusalReason =
  /** This plugin's installed manifest declares no such scope. */
  | 'unknown_scope'
  /** Route check: the kernel stated no caller for this request. */
  | 'no_caller'
  /** Tool check: the kernel has no record of whom the call is for: neither a
   *  chat with readers nor an unattended run it started (a plugin
   *  job, a plugin route, work a turn left running). */
  | 'unattributed'
  /** Tool check: an unattended run whose originator the kernel did not
   *  record or can no longer resolve. */
  | 'no_originator'
  /** The caller, someone the answer reaches, or the originator of an
   *  unattended run does not hold the scope. */
  | 'not_held'
  /** Bindings, group membership or the readers of a chat could not
   *  be read in full, or the audit row of an unattended run could not be
   *  written. A partial answer is never a yes. */
  | 'unavailable';

/**
 * What an unattended run is: work no person's message started, so its answer
 * has no readers when the tool runs. The kernel states the kind from its own
 * record of the run; a plugin cannot declare one. Wider than the `unattended`
 * turn flag of ADR 0242 (routine and trigger turns, about interaction): it
 * also covers workflow steps and API key calls.
 */
export type UnattendedRunKind =
  /** A routine run. Originator: the person who created the routine. */
  | 'schedule'
  /** A trigger firing by time or by an event that is not a person's message.
   *  Originator: the person in whose turn the agent created the trigger. */
  | 'trigger'
  /** A workflow step of a run no person's channel message started.
   *  Originator: the account that saved the workflow version that runs. */
  | 'workflow'
  /** A call with an API key. Originator: the account that owns the key. */
  | 'api_key';

export type RouteScopeCheck =
  | { readonly outcome: 'held'; readonly via: AccessScopeHolding }
  | { readonly outcome: 'refused'; readonly reason: AccessScopeRefusalReason };

export type TurnScopeCheck =
  /** A person's message started the work and everyone its answer reaches
   *  holds the scope. */
  | { readonly outcome: 'held'; readonly by: 'readers' }
  /**
   * An unattended run whose originator holds the scope (ADR 0424, point 9).
   * The run's delivery to the destination its originator fixed is not
   * checked against the readers there; every other way out of the run is.
   * The kernel has recorded the run (`access_scope.unattended_use`).
   */
  | { readonly outcome: 'held'; readonly by: 'originator'; readonly run: UnattendedRunKind }
  | { readonly outcome: 'refused'; readonly reason: AccessScopeRefusalReason };

/**
 * `ctx.accessScopes` — the kernel's answers about this plugin's own scopes.
 * Present iff the kernel enforces access scopes in full, at routes and at
 * tools, and the installed manifest declares at least one. The kernel hands
 * it out as a facade with exactly these members (ADR 0408); it takes and
 * returns plain data and never throws.
 *
 * Its presence is the one feature test: a plugin registers a scoped route or
 * tool only when it is there, and otherwise registers nothing for that data.
 * A kernel that enforces only the route check publishes no accessor, so both
 * methods answer for a kernel that enforces both.
 */
export interface AccessScopesAccessor {
  /**
   * Whether the caller of this route request holds the scope now. Unlike
   * `req.idariaCaller`, which the kernel stated when the request arrived,
   * this reads bindings and group membership again: for a response that
   * stays open (a stream) and for a check long after the request began.
   *
   * The kernel recognises the request by its own record of it (kept beside
   * the request object when it authenticated the request), never by reading
   * `req.idariaCaller` back. A request it authenticated for another plugin's
   * route, or did not authenticate at all, is `refused` with `no_caller`.
   */
  routeCallerHolds(req: unknown, scopeId: string): Promise<RouteScopeCheck>;
  /**
   * The answer the kernel gives itself before it calls the handler of a tool
   * registered with `accessScope`, for a tool that serves data of more than
   * one scope and decides per call. It takes no argument but the scope: whom
   * the call is for comes from the kernel's own record of the running turn or
   * run (ADR 0409), never from the plugin.
   *
   *  - `held`, `by: 'readers'`: a person's message started the work and every
   *    reader of that chat holds the scope.
   *  - `held`, `by: 'originator'`: an unattended run ({@link UnattendedRunKind})
   *    whose originator holds the scope. Treat it as a refusal for data that
   *    must never leave without a reader who was checked.
   *  - `refused`: for a scope this plugin does not declare; when a reader or
   *    the originator does not hold it; when the originator is not on record
   *    (`no_originator`); when the kernel has no record of whom the call is
   *    for (`unattributed`); and when readers cannot be established
   *    (`unavailable`). Unreadable readers are never read as an unattended
   *    run.
   *
   * On `held` the kernel labels the running turn with the scope, as after a
   * scoped tool call (since 1.135.0): the data the plugin serves now keeps
   * its scope in what the turn writes and sends.
   */
  turnAudienceHolds(scopeId: string): Promise<TurnScopeCheck>;
}

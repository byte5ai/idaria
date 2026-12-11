/**
 * ADR 0452 rule 3 — the closed transition list of the channel route registry.
 *
 * A route registered through `core.registerRoute` or `core.registerRouter`
 * runs only with a verified session, unless its path is on the kernel's public
 * path list (`auth/publicPaths.ts`) or on this list. Each entry names one
 * registration that a published channel plugin made before the rule existed,
 * outside `/api`, and that its platform or client calls without a session. The
 * route authenticates itself (for example with a signed link) or serves nothing
 * private.
 *
 * An entry matches the registration, not a request URL: the channel that
 * registers, the kind of call, the exact path or prefix, and the methods it
 * serves.
 *
 * The list only shrinks. It leaves with the next major of `@idaria/channel-sdk`,
 * together with `registerRoute` and `registerRouter`; each entry goes earlier,
 * as soon as the plugin release named in `movesWith` serves the path through
 * `ctx.routes` (declared prefix, administrator grant, ADR 0052).
 * `test/channels/channelRouteSession.test.ts` pins it.
 */

/** `registerRoute` registers one method on one path; `registerRouter` a prefix. */
export type ChannelRouteKind = 'route' | 'router';

export interface ChannelRouteTransitionEntry {
  /** The channel (plugin id) whose registration the entry names. */
  readonly channelId: string;
  readonly kind: ChannelRouteKind;
  /** The path (`route`) or prefix (`router`) exactly as the plugin registers it. */
  readonly path: string;
  /** The request methods served without a session. */
  readonly methods: readonly string[];
  /** The plugin release that moves the path to `ctx.routes`. */
  readonly movesWith: string;
}

const READ_ONLY_METHODS: readonly string[] = Object.freeze(['GET', 'HEAD']);

export const CHANNEL_ROUTE_TRANSITION_LIST: readonly ChannelRouteTransitionEntry[] = Object.freeze([
  // Attachment downloads of the Teams channel. Each link carries an expiry and
  // a signature the handler checks; whoever holds the link opens it without a
  // session.
  Object.freeze({
    channelId: '@idaria/channel-teams',
    kind: 'router',
    path: '/attachments',
    methods: READ_ONLY_METHODS,
    movesWith: 'the @idaria/channel-teams release after 0.58.0',
  }),
  // Discovery alias of the UI channel. A desktop client reads it before sign-in
  // when a host has no `/.well-known/idaria-ui`; it describes the channel and
  // serves no data of a person.
  Object.freeze({
    channelId: '@idaria/ui-channel',
    kind: 'route',
    path: '/idaria-ui/info',
    methods: READ_ONLY_METHODS,
    movesWith: 'the @idaria/ui-channel release after 0.7.0',
  }),
] satisfies ChannelRouteTransitionEntry[]);

/** The entry for a registration, or `undefined` when it needs a session. */
export function transitionEntryFor(
  channelId: string,
  kind: ChannelRouteKind,
  path: string,
): ChannelRouteTransitionEntry | undefined {
  return CHANNEL_ROUTE_TRANSITION_LIST.find(
    (entry) => entry.channelId === channelId && entry.kind === kind && entry.path === path,
  );
}

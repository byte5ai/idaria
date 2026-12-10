import type { Express, RequestHandler } from 'express';

import { ExpressRouteRegistry } from '../../src/channels/routeRegistry.js';
import { signIn } from './requestIdentity.js';

/**
 * ADR 0452 — an `ExpressRouteRegistry` for tests that are not about
 * authentication. The session check is a required constructor dependency in
 * production; tests that do not care state their posture here, once and by
 * name. Tests that ARE about authentication pass the real `createSessionGate`
 * (`test/channels/channelRouteSession.test.ts`).
 */
export function newTestChannelRouteRegistry(
  app: Express,
  sessionGate: RequestHandler = signsEveryRequestIn,
): ExpressRouteRegistry {
  return new ExpressRouteRegistry(app, { sessionGate: () => sessionGate });
}

/** Named so a reader of a failing test sees that the suite signs every request in. */
const signsEveryRequestIn: RequestHandler = (req, _res, next) => {
  signIn(req, { sub: 'operator@example.com', email: 'operator@example.com' });
  next();
};

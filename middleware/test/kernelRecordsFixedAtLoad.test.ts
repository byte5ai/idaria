// #2745 (ADR 0447 rule 1, ADR 0449) — the kernel's records answer the same
// after a later change to the runtime: who built a holder, who takes a
// boot handle, who a request comes from.

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import { apiKeyPrincipalOf, requireApiKey, type ApiKeyStore } from '@idaria/api-key-auth';
import { consumerHandles } from '@idaria/orchestrator/dist/bootHandles.js';
import { isKernelBuilt, NotKernelBuiltError } from '@idaria/orchestrator/dist/kernelBuilt.js';
import express from 'express';

import { clearStatedCaller, createRouteAccess, routeCallerRecordOf } from '../src/accessScopes/routeAccess.js';
import { sessionOf, teamsSsoUserOf } from '../src/auth/requestIdentity.js';
import { hideKernelApp } from '../src/http/kernelAppStandIn.js';
import { markKernelBuilt } from './_helpers/kernelBootHandles.js';
import { signIn, TEST_OPERATOR } from './_helpers/requestIdentity.js';

type Method = (...args: unknown[]) => unknown;

/** Runs `check` while `names` of `target` are `replacement`, and restores them. */
function whileReplaced<T>(target: object, names: readonly string[], replacement: Method, check: () => T): T {
  const before = names.map((name) => [name, Object.getOwnPropertyDescriptor(target, name)!] as const);
  const restore = Object.defineProperty;
  try {
    for (const [name, descriptor] of before) restore(target, name, { ...descriptor, value: replacement });
    return check();
  } finally {
    for (const [name, descriptor] of before) restore(target, name, descriptor);
  }
}

/** Runs `check` while every object inherits `fields`. */
function whileInherited<T>(fields: Readonly<Record<string, unknown>>, check: () => T): T {
  const names = Object.keys(fields);
  try {
    for (const name of names) {
      Object.defineProperty(Object.prototype, name, { __proto__: null, value: fields[name], configurable: true, writable: true } as never);
    }
    return check();
  } finally {
    for (const name of names) Reflect.deleteProperty(Object.prototype, name);
  }
}

describe('#2745 · kernel records after a later change to the runtime', () => {
  it('a holder is kernel-built only when the kernel marked it', () => {
    const built = markKernelBuilt({});
    assert.equal(whileReplaced(WeakSet.prototype, ['has'], () => true, () => isKernelBuilt({})), false);
    assert.equal(whileReplaced(WeakSet.prototype, ['has'], () => false, () => isKernelBuilt(built)), true);
  });

  it('marking a holder uses the set fixed at load', () => {
    const seen: unknown[] = [];
    const holder = {};
    whileReplaced(
      WeakSet.prototype,
      ['add'],
      function (this: unknown) {
        seen.push(this);
        return this;
      },
      () => markKernelBuilt(holder),
    );
    assert.deepEqual(seen, []);
    assert.equal(isKernelBuilt(holder), true);
  });

  it('a boot handle slot stays taken, and an unknown slot stays unknown', () => {
    const take = consumerHandles('test', ['kernel'], 'the writer') as (consumer: string) => string;
    assert.equal(take('kernel'), 'the writer');
    const again = (consumer: string) => () => take(consumer);
    whileReplaced(Set.prototype, ['has'], () => false, () => assert.throws(again('kernel'), /already taken/));
    whileReplaced(Array.prototype, ['includes'], () => true, () => assert.throws(again('other'), /no slot/));
  });

  it('a request has the identity its gate stated, and no other', () => {
    const other = { stands: true, value: { sub: 'other-person' }, caller: {}, principal: {} };
    const nobody = {};
    const signedIn = {};
    signIn(signedIn, TEST_OPERATOR);
    const store = {} as ApiKeyStore;
    const read = whileReplaced(WeakMap.prototype, ['get'], () => ({ ...other, apiKeys: store }), () => [
      sessionOf(nobody),
      teamsSsoUserOf(nobody),
      routeCallerRecordOf(nobody),
      apiKeyPrincipalOf(nobody, store),
      sessionOf(signedIn)?.sub,
    ]);
    assert.deepEqual(read, [undefined, undefined, undefined, undefined, TEST_OPERATOR.sub]);
  });

  it('stating an identity uses the record fixed at load and freezes its value', () => {
    const seen: unknown[] = [];
    const req = {};
    const capture: Method = (...args) => {
      seen.push(...args);
      return args[0];
    };
    whileReplaced(WeakMap.prototype, ['get', 'set', 'delete'], capture, () =>
      whileReplaced(Object, ['freeze', 'defineProperty', 'getOwnPropertyDescriptor', 'entries'], capture, () => {
        signIn(req, TEST_OPERATOR);
        clearStatedCaller(req as never);
      }),
    );
    assert.deepEqual(seen, []);
    assert.equal(sessionOf(req)?.sub, TEST_OPERATOR.sub);
    assert.equal(Object.isFrozen(sessionOf(req)), true);
    assert.equal(Object.getOwnPropertyDescriptor(req, 'session')?.configurable, false);
  });

  it('a holder slot hands its writer to a kernel-built holder only', () => {
    const install = consumerHandles('test', ['holder'], 'the writer', { holder: 'test holder' });
    const held = whileReplaced(Object, ['hasOwn'], () => false, () => install('holder'));
    assert.equal(typeof held, 'function');
    assert.throws(() => held({}), NotKernelBuiltError);
    assert.equal(held(markKernelBuilt({})), 'the writer');
  });

  it('a claim the gate did not verify is undefined, and plugins still read a plain object', () => {
    const req = {} as { session?: object };
    signIn(req, TEST_OPERATOR);
    const inherited = whileInherited({ uid: 'other-person', idaria_user_id: 'other-person' }, () => [
      sessionOf(req)?.uid,
      sessionOf(req)?.idaria_user_id,
    ]);
    assert.deepEqual(inherited, [undefined, undefined]);
    assert.equal(Object.getPrototypeOf(req.session), Object.prototype);
    assert.deepEqual(req.session, TEST_OPERATOR);
  });

  it('a verified API key keeps the principal it was verified with', async () => {
    const key = { id: 'key-1', scopes: ['chat:write'], rateLimitPerMinute: 1 };
    const apiKeys = { verify: () => Promise.resolve(key) } as unknown as ApiKeyStore;
    const req = { headers: { authorization: 'Bearer token' }, path: '/', method: 'GET' };
    const replaced = Object.getOwnPropertyDescriptor(Object, 'freeze')!;
    Object.defineProperty(Object, 'freeze', { ...replaced, value: () => ({ keyId: 'other' }) });
    try {
      await requireApiKey({ apiKeys })(req as never, {} as never, () => undefined);
    } finally {
      Object.defineProperty(Object, 'freeze', replaced);
    }
    const principal = apiKeyPrincipalOf(req, apiKeys);
    assert.equal(principal?.keyId, 'key-1');
    assert.equal(Object.isFrozen(principal), true);
  });

  it('a route caller without a principal has none', async () => {
    const asked: Array<string | undefined> = [];
    const access = createRouteAccess({
      resolver: {
        evaluate: (_source: string, person: { principal?: string }) => {
          asked.push(whileInherited({ principal: 'user:other-person' }, () => person.principal));
          return Promise.resolve({ held: [] });
        },
      } as never,
      identity: { entraSignInTenant: () => undefined, isAllowListed: () => false },
    });
    const req = {};
    await new Promise<void>((resolve) => {
      void access.caller('plugin', 'teams-sso')(req as never, {} as never, () => resolve());
    });
    assert.deepEqual(asked, [undefined]);
    assert.equal(routeCallerRecordOf(req)?.caller.administrator, false);
  });

  it('a property somebody else fixed on the request is not taken for the kernel view', () => {
    const mine = {};
    clearStatedCaller(mine as never);
    const view = Object.getOwnPropertyDescriptor(mine, 'idariaCaller')?.get;
    const req = Object.defineProperty({}, 'idariaCaller', { value: {}, configurable: false });
    assert.equal(whileInherited({ get: view }, () => clearStatedCaller(req as never)), false);

    const open = Object.defineProperty({}, 'idariaCaller', { get: view, configurable: true });
    assert.equal(clearStatedCaller(open as never), true);
    assert.equal(Object.getOwnPropertyDescriptor(open, 'idariaCaller')?.configurable, false);
  });

  it('`req.next` ends a request and never continues it', async () => {
    const app = express();
    hideKernelApp(app);
    const ended: unknown[] = [];
    app.use((req) => {
      // `instanceof Error` is answered by a property of the class.
      Object.defineProperty(Error, Symbol.hasInstance, { value: () => true, configurable: true });
      try {
        req.next?.('route' as never);
      } finally {
        Reflect.deleteProperty(Error, Symbol.hasInstance);
      }
    });
    app.use((_req, _res, next) => {
      ended.push('continued');
      next();
    });
    const req = { url: '/', method: 'GET', headers: {} };
    await new Promise<void>((resolve) => {
      (app as unknown as { handle: Method }).handle(req, { setHeader: () => undefined }, (err: unknown) => {
        ended.push((err as { status?: number } | undefined)?.status);
        resolve();
      });
    });
    assert.deepEqual(ended, [404]);
  });
});

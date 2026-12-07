import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import type { AuditEntryInput } from '../../src/auth/adminAuditLog.js';
import { commonPasswordsOf } from '../../src/auth/commonPasswords.js';
import { hashPassword } from '../../src/auth/passwordHasher.js';
import {
  createPasswordPolicy,
  relaxedPasswordPolicy,
  type PasswordPolicy,
} from '../../src/auth/passwordPolicy.js';
import {
  LOCAL_PROVIDER_ID,
  LocalPasswordProvider,
} from '../../src/auth/providers/LocalPasswordProvider.js';
import type {
  PasswordPolicyVerdictChange,
  UserRecord,
  UserStore,
} from '../../src/auth/userStore.js';

/**
 * ADR 0396 — sign-in never refuses a stored password for being weak. It
 * compares the password that just verified with the active policy and keeps
 * the account's "below policy" mark in step. The store sets the mark and
 * writes its audit row in one statement
 * (`userStorePasswordBelowPolicy.pg.test.ts` pins that against Postgres);
 * this suite pins what the provider asks of it, and when.
 */

type Row = UserRecord & { passwordHash: string };
type Verdict = Parameters<UserStore['recordPasswordPolicyVerdict']>[0];

class Store
  implements Pick<UserStore, 'findByEmailWithHash' | 'markLoginNow' | 'recordPasswordPolicyVerdict'>
{
  rows = new Map<string, Row>();
  /** Audit rows the store wrote together with a mark. */
  audit: AuditEntryInput[] = [];
  verdicts = 0;
  failVerdict = false;

  async add(email: string, password: string, extra: Partial<Row> = {}): Promise<Row> {
    const now = new Date();
    const row: Row = {
      id: `user-${String(this.rows.size + 1)}`,
      email,
      provider: LOCAL_PROVIDER_ID,
      providerUserId: email.toLowerCase(),
      passwordHash: await hashPassword(password),
      displayName: email,
      role: 'admin',
      status: 'active',
      createdAt: now,
      updatedAt: now,
      lastLoginAt: null,
      sessionVersion: 0,
      passwordBelowPolicyAt: null,
      ...extra,
    };
    this.rows.set(email.toLowerCase(), row);
    return row;
  }

  async findByEmailWithHash(provider: string, email: string): Promise<UserRecord | null> {
    if (provider !== LOCAL_PROVIDER_ID) return null;
    return this.rows.get(email.toLowerCase()) ?? null;
  }

  async markLoginNow(): Promise<void> {}

  /** The same compare-and-set the SQL does: bound to the hash, mark and row together. */
  async recordPasswordPolicyVerdict(input: Verdict): Promise<PasswordPolicyVerdictChange> {
    this.verdicts += 1;
    if (this.failVerdict) throw new Error('database is away');
    const row = [...this.rows.values()].find((r) => r.id === input.id);
    if (!row || row.passwordHash !== input.passwordHash) return 'unchanged';
    const marked = row.passwordBelowPolicyAt != null;
    if (input.belowPolicy === marked) return 'unchanged';
    this.rows.set(row.email.toLowerCase(), {
      ...row,
      passwordBelowPolicyAt: input.belowPolicy ? new Date() : null,
    });
    if (!input.belowPolicy) return 'cleared';
    this.audit.push(input.audit);
    return 'marked';
  }
}

const strict = createPasswordPolicy({
  mode: 'strict',
  commonPasswords: commonPasswordsOf(['correcthorsebatterystaple']),
});

function harness(store: Store, policy: PasswordPolicy = strict) {
  const logs: string[] = [];
  const provider = new LocalPasswordProvider(store as unknown as UserStore, {
    policy,
    log: (m) => logs.push(m),
  });
  return { provider, logs };
}

const WEAK = 'summer-2024';
const STRONG = 'vexing-quartz-lumber';

describe('sign-in with a password below the policy (ADR 0396)', () => {
  it('signs in, and the store marks the account with its audit row', async () => {
    const store = new Store();
    const row = await store.add('ada@example.org', WEAK);
    const { provider, logs } = harness(store);

    const result = await provider.verify({ email: 'ada@example.org', password: WEAK });
    assert.equal(result.outcome, 'success', 'a weak stored password still signs in');

    assert.ok(store.rows.get('ada@example.org')?.passwordBelowPolicyAt instanceof Date);
    assert.deepEqual(store.audit, [
      {
        actor: { id: row.id, email: 'ada@example.org' },
        action: 'auth.password_below_policy',
        target: `user:${row.id}`,
        after: { provider: 'local', policy_mode: 'strict', min_length: 15 },
      },
    ]);
    assert.equal(logs.length, 1);
  });

  it('neither the audit row nor the log says why, or how long the password is', async () => {
    const store = new Store();
    await store.add('ada@example.org', WEAK);
    const { provider, logs } = harness(store);
    await provider.verify({ email: 'ada@example.org', password: WEAK });

    const written = JSON.stringify(store.audit) + logs.join('\n');
    assert.ok(!written.includes(WEAK));
    assert.ok(!/too_short|common|contains_identifier/.test(written));
    assert.ok(!written.includes(String(WEAK.length)));
  });

  it('the log names the account by id, not by address', async () => {
    const store = new Store();
    const row = await store.add('ada@example.org', WEAK);
    const { provider, logs } = harness(store);
    await provider.verify({ email: 'ada@example.org', password: WEAK });
    assert.ok(logs[0]?.includes(row.id));
    assert.ok(!logs.join('\n').includes('ada@example.org'));
  });

  it('the second sign-in asks nothing of the store and writes no second row', async () => {
    const store = new Store();
    await store.add('ada@example.org', WEAK);
    const { provider } = harness(store);
    await provider.verify({ email: 'ada@example.org', password: WEAK });
    await provider.verify({ email: 'ada@example.org', password: WEAK });
    assert.equal(store.audit.length, 1);
    assert.equal(store.verdicts, 1, 'the row just read already carries the mark');
  });

  it('judges by the account: its own address is no password', async () => {
    const store = new Store();
    await store.add('ada.lovelace@example.org', 'ada.lovelace@example.org');
    const { provider } = harness(store);
    const result = await provider.verify({
      email: 'ada.lovelace@example.org',
      password: 'ada.lovelace@example.org',
    });
    assert.equal(result.outcome, 'success');
    assert.equal(store.audit.length, 1);
  });

  it('a password that meets the policy costs no write', async () => {
    const store = new Store();
    await store.add('ada@example.org', STRONG);
    const { provider } = harness(store);
    await provider.verify({ email: 'ada@example.org', password: STRONG });
    assert.equal(store.rows.get('ada@example.org')?.passwordBelowPolicyAt, null);
    assert.equal(store.audit.length, 0);
    assert.equal(store.verdicts, 0);
  });

  it('a mark is cleared by a sign-in the active policy is content with', async () => {
    const store = new Store();
    // Marked under strict; the instance now runs relaxed.
    await store.add('ada@example.org', WEAK, { passwordBelowPolicyAt: new Date() });
    const { provider } = harness(store, relaxedPasswordPolicy());
    await provider.verify({ email: 'ada@example.org', password: WEAK });
    assert.equal(store.rows.get('ada@example.org')?.passwordBelowPolicyAt, null);
    assert.equal(store.audit.length, 0);
  });

  it('a wrong password, an unknown account and a disabled one learn and mark nothing', async () => {
    const store = new Store();
    await store.add('ada@example.org', WEAK);
    await store.add('off@example.org', WEAK, { status: 'disabled' });
    const { provider } = harness(store);

    await provider.verify({ email: 'ada@example.org', password: 'not-the-password' });
    await provider.verify({ email: 'nobody@example.org', password: WEAK });
    const disabled = await provider.verify({ email: 'off@example.org', password: WEAK });

    assert.equal(disabled.outcome, 'error');
    assert.equal(store.verdicts, 0, 'the policy is only asked after a sign-in succeeded');
    assert.equal(store.audit.length, 0);
  });

  it('a verdict that cannot be stored does not fail the sign-in, and the next one tries again', async () => {
    const store = new Store();
    await store.add('ada@example.org', WEAK);
    store.failVerdict = true;
    const { provider, logs } = harness(store);
    const result = await provider.verify({ email: 'ada@example.org', password: WEAK });
    assert.equal(result.outcome, 'success');
    assert.equal(store.audit.length, 0);
    assert.equal(logs.length, 0, 'nothing is announced that was not written');

    store.failVerdict = false;
    await provider.verify({ email: 'ada@example.org', password: WEAK });
    assert.ok(store.rows.get('ada@example.org')?.passwordBelowPolicyAt instanceof Date);
    assert.equal(store.audit.length, 1);
  });

  it('without a wired policy the provider verifies and marks nothing', async () => {
    const store = new Store();
    await store.add('ada@example.org', WEAK);
    const provider = new LocalPasswordProvider(store as unknown as UserStore);
    const result = await provider.verify({ email: 'ada@example.org', password: WEAK });
    assert.equal(result.outcome, 'success');
    assert.equal(store.verdicts, 0);
  });
});

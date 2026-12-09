import { strict as assert } from 'node:assert';
import type { AddressInfo } from 'node:net';
import { describe, it } from 'node:test';

import express from 'express';

import type { AuditEntryInput } from '../src/auth/adminAuditLog.js';
import type { InstallJob } from '../src/api/admin-v1.js';
import { InstallError, type InstallService } from '../src/plugins/installService.js';
import { NO_KEPT_DATA, type KeptDataSummary } from '../src/platform/pluginKeptData.js';
import { createInstallRouter } from '../src/routes/install.js';

/**
 * #2650 (ADR 0441) — a reinstall under a known id asks before it adopts kept
 * memory trees, owned kernel rows and object files.
 */
const KEPT: KeptDataSummary = {
  memory_trees: [{ path: '/memories/agents/@idaria/channel-teams', kind: 'plugin_wide' }],
  kernel_tables: [{ name: 'teams_attachments', rows: 3, estimated: true }],
  object_files: 3,
};

function job(id: string, state: InstallJob['state']): InstallJob {
  return {
    id,
    plugin_id: '@idaria/channel-teams',
    plugin_version: '1.0.0',
    state,
    current_step: '',
    step_code: 'awaiting_config',
    error: null,
    setup_schema: null,
    activation_state: null,
    created_at: '',
    updated_at: '',
  } as unknown as InstallJob;
}

interface Harness {
  call: (method: string, path: string, body?: unknown) => Promise<{ status: number; body: Record<string, unknown> }>;
  audit: AuditEntryInput[];
  created: string[];
  close: () => void;
}

async function harness(opts: {
  keptData?: () => Promise<KeptDataSummary>;
  gate?: () => void;
}): Promise<Harness & { cancelled: string[]; configured: string[] }> {
  const audit: AuditEntryInput[] = [];
  const created: string[] = [];
  const cancelled: string[] = [];
  const configured: string[] = [];
  const service = {
    assertInstallable: () => opts.gate?.(),
    create: (id: string) => {
      created.push(id);
      return job('job-1', 'awaiting_config');
    },
    get: (id: string) => job(id, 'awaiting_config'),
    configure: async (id: string) => {
      configured.push(id);
      return job(id, 'active');
    },
    cancel: (id: string) => void cancelled.push(id),
  } as unknown as InstallService;
  const app = express();
  app.use(express.json());
  app.use(
    '/install',
    createInstallRouter({
      service,
      audit: { record: async (e: AuditEntryInput) => void audit.push(e) } as never,
      ...(opts.keptData ? { keptData: opts.keptData } : {}),
    }),
  );
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const port = (server.address() as AddressInfo).port;
  return {
    audit,
    created,
    cancelled,
    configured,
    close: () => server.close(),
    call: async (method, path, body) => {
      const res = await fetch(`http://127.0.0.1:${String(port)}${path}`, {
        method,
        headers: { 'content-type': 'application/json' },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      const text = await res.text();
      return { status: res.status, body: text ? (JSON.parse(text) as Record<string, unknown>) : {} };
    },
  };
}

const PATH = `/install/plugins/${encodeURIComponent('@idaria/channel-teams')}`;

describe('#2650 — POST /install/plugins/:id asks about kept data (ADR 0441)', () => {
  it('answers 409 install.kept_data with the summary and creates no job', async () => {
    const h = await harness({ keptData: async () => KEPT });
    try {
      const res = await h.call('POST', PATH, {});
      assert.equal(res.status, 409);
      assert.equal(res.body['code'], 'install.kept_data');
      assert.deepEqual((res.body['details'] as { kept_data: unknown }).kept_data, KEPT);
      assert.deepEqual(h.created, []);
    } finally {
      h.close();
    }
  });

  it('creates the job on adopt_kept_data: true and records the adoption in the install audit row', async () => {
    const h = await harness({ keptData: async () => KEPT });
    try {
      const res = await h.call('POST', PATH, { adopt_kept_data: true });
      assert.equal(res.status, 201);
      assert.deepEqual(h.created, ['@idaria/channel-teams']);
      const done = await h.call('POST', '/install/jobs/job-1/configure', { values: {} });
      assert.equal(done.status, 200);
      const row = h.audit.find((e) => e.action === 'plugin.install');
      assert.deepEqual((row?.after as { adopted_kept_data?: unknown }).adopted_kept_data, KEPT);
    } finally {
      h.close();
    }
  });

  it('asks nothing and records no adoption when nothing was kept', async () => {
    const h = await harness({ keptData: async () => NO_KEPT_DATA });
    try {
      const res = await h.call('POST', PATH, { adopt_kept_data: true });
      assert.equal(res.status, 201);
      await h.call('POST', '/install/jobs/job-1/configure', { values: {} });
      const row = h.audit.find((e) => e.action === 'plugin.install');
      assert.equal((row?.after as Record<string, unknown>)['adopted_kept_data'], undefined);
    } finally {
      h.close();
    }
  });

  it('fails closed with 503 install.kept_data_unreadable when the read fails', async () => {
    const h = await harness({ keptData: () => Promise.reject(new Error('memory store down')) });
    try {
      const res = await h.call('POST', PATH, { adopt_kept_data: true });
      assert.equal(res.status, 503);
      assert.equal(res.body['code'], 'install.kept_data_unreadable');
      assert.deepEqual(h.created, []);
    } finally {
      h.close();
    }
  });

  it('treats an unknown file count as kept data', async () => {
    const h = await harness({ keptData: async () => ({ ...NO_KEPT_DATA, object_files: null }) });
    try {
      assert.equal((await h.call('POST', PATH, {})).status, 409);
    } finally {
      h.close();
    }
  });

  it('refuses an adoption flag that is not the boolean true', async () => {
    const h = await harness({ keptData: async () => KEPT });
    try {
      assert.equal((await h.call('POST', PATH, { adopt_kept_data: 'true' })).status, 409);
    } finally {
      h.close();
    }
  });

  it('asks again at configure: a job created while nothing was kept is cancelled, not adopted', async () => {
    let kept: KeptDataSummary = NO_KEPT_DATA;
    const h = await harness({ keptData: async () => kept });
    try {
      assert.equal((await h.call('POST', PATH, {})).status, 201);
      kept = KEPT; // another installation of the id came and went
      const res = await h.call('POST', '/install/jobs/job-1/configure', { values: {} });
      assert.equal(res.status, 409);
      assert.equal(res.body['code'], 'install.kept_data');
      assert.deepEqual(h.cancelled, ['job-1']);
      assert.deepEqual(h.configured, []);
      assert.equal(h.audit.length, 0);
    } finally {
      h.close();
    }
  });

  it('fails closed at configure when the second check cannot read', async () => {
    let fail = false;
    const h = await harness({
      keptData: async () => {
        if (fail) throw new Error('down');
        return KEPT;
      },
    });
    try {
      assert.equal((await h.call('POST', PATH, { adopt_kept_data: true })).status, 201);
      fail = true;
      const res = await h.call('POST', '/install/jobs/job-1/configure', { values: {} });
      assert.equal(res.status, 503);
      assert.deepEqual(h.configured, []);
      assert.deepEqual(h.cancelled, []);
    } finally {
      h.close();
    }
  });

  it('answers an earlier install gate first, without reading kept data', async () => {
    let read = false;
    const h = await harness({
      keptData: async () => {
        read = true;
        return KEPT;
      },
      gate: () => {
        throw new InstallError('install.already_installed', 'installed', 409);
      },
    });
    try {
      const res = await h.call('POST', PATH, {});
      assert.equal(res.body['code'], 'install.already_installed');
      assert.equal(read, false);
    } finally {
      h.close();
    }
  });
});

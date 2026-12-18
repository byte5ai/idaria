/**
 * `create_xlsx` and `create_docx` catch every exception themselves. What the
 * model reads depends on who wrote the text (PRV-27): the plugin's own
 * refusal of the input stays readable so the model can fix the call; an
 * exception from storage, a library or a bug is withheld behind a ref, and
 * the kernel then refuses an identical retry. Synthetic values throughout.
 */
import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import type { TigrisStore } from '@idaria/diagrams';
import { isUnknownOutcomeToolErrorNotice } from '@idaria/plugin-api';
import { OfficeService, OfficeTool } from '@idaria/plugin-office';

const HOST = 'storage-7f3a.internal';

/** A store whose every call fails the way an unreachable S3 host does. */
function unreachableStore(): TigrisStore {
  const fail = (): Promise<never> =>
    Promise.reject(Object.assign(new Error(`getaddrinfo ENOTFOUND ${HOST}`), { code: 'ENOTFOUND' }));
  return { exists: fail, put: fail, getStream: fail } as unknown as TigrisStore;
}

function toolWith(store: TigrisStore, logged: string[]): OfficeTool {
  const service = new OfficeService({
    store,
    secret: 'z'.repeat(32),
    publicBaseUrl: 'https://bot.example.com',
    tenantId: 'dev',
    signedUrlTtlSec: 60,
  });
  return new OfficeTool(service, 100_000, { log: (msg) => logged.push(msg) });
}

const XLSX_INPUT = {
  sheets: [
    {
      name: 'Reisekosten',
      columns: [
        { key: 'quartal', header: 'Quartal' },
        { key: 'betrag', header: 'Betrag', type: 'currency' },
      ],
      rows: [
        { quartal: 'Q1', betrag: 1200 },
        { quartal: 'Q2', betrag: 950 },
      ],
    },
  ],
};

const DOCX_INPUT = { blocks: [{ type: 'paragraph', text: 'Reisekosten Q1' }] };

/** The withheld notice of `toolName`, and the ref it names. */
function assertWithheld(out: string, toolName: string, logged: readonly string[]): void {
  assert.equal(out.includes(HOST), false, `the exception text reached the model: ${out}`);
  assert.match(
    out,
    new RegExp(`^Error: tool \`${toolName}\` failed with Error \\(code ENOTFOUND\\) \\[ref (err_[0-9a-f]{12})\\]`),
  );
  assert.ok(isUnknownOutcomeToolErrorNotice(out), 'the kernel refuses an identical retry');
  const ref = /\[ref (err_[0-9a-f]{12})\]/.exec(out)?.[1] ?? '?';
  assert.ok(
    logged.some((line) => line.includes(`ref=${ref}`) && line.includes(HOST)),
    `the full error goes to the log under the same ref: ${logged.join('\n')}`,
  );
}

describe('office tools — an exception the plugin did not author is withheld', () => {
  it('create_xlsx: storage down → withheld notice with a ref, full error in the log', async () => {
    const logged: string[] = [];
    const out = await toolWith(unreachableStore(), logged).handleXlsx(XLSX_INPUT);
    assertWithheld(out, 'create_xlsx', logged);
  });

  it('create_docx: storage down → withheld notice with a ref, full error in the log', async () => {
    const logged: string[] = [];
    const out = await toolWith(unreachableStore(), logged).handleDocx(DOCX_INPUT);
    assertWithheld(out, 'create_docx', logged);
  });

  it("keeps the plugin's own refusal of a formula readable", async () => {
    const logged: string[] = [];
    const out = await toolWith(unreachableStore(), logged).handleXlsx({
      sheets: [
        {
          name: 'Pivot',
          columns: [{ key: 'summe', header: 'Summe' }],
          rows: [{ summe: { formula: 'WEBSERVICE("https://example.com")' } }],
        },
      ],
    });
    assert.match(out, /^Error: formula in sheet "Pivot", cell A2 rejected: /);
    assert.equal(isUnknownOutcomeToolErrorNotice(out), false);
  });
});

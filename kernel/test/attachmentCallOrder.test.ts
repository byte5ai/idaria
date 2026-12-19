/**
 * Diagrams and files of one answer are delivered in the order of the model's
 * tool calls. The calls of one round run at the same time, so a handler that
 * finishes first must not put its output first.
 */
import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';
import type { NativeToolCallContext } from '@idaria/plugin-api';
import { DiagramTool, PerTurnBuffer, type DiagramService } from '@idaria/diagrams';
import { OfficeTool, type OfficeService } from '@idaria/plugin-office';

import { runAsNextToolCall, withCallSequence } from '../packages/harness-agent-runtime/src/toolCallSequence.js';

/** A promise and the function that settles it. */
function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe('PerTurnBuffer — drain order', () => {
  it('returns outputs by call sequence, not by arrival', () => {
    const buf = new PerTurnBuffer<string>();
    buf.push('t', 'third', 30);
    buf.push('t', 'first', 10);
    buf.push('t', 'second', 20);
    assert.deepEqual(buf.drain('t'), ['first', 'second', 'third']);
  });

  it('leaves an output without a sequence at the place it arrived', () => {
    const buf = new PerTurnBuffer<string>();
    buf.push('t', 'a');
    buf.push('t', 'late call', 7);
    buf.push('t', 'b');
    buf.push('t', 'early call', 3);
    assert.deepEqual(buf.drain('t'), ['a', 'early call', 'b', 'late call']);
  });

  it('does not move an unnumbered output of an earlier round behind a numbered one of a later round', () => {
    const buf = new PerTurnBuffer<string>();
    // Round 1: a helper agent builds a file; its handler got no call context.
    buf.push('t', 'file X');
    // Round 2: the model calls the tool itself.
    buf.push('t', 'file Y', 12);
    assert.deepEqual(buf.drain('t'), ['file X', 'file Y']);
  });

  it('keeps arrival order for outputs of the same call', () => {
    const buf = new PerTurnBuffer<string>();
    buf.push('t', 'x', 5);
    buf.push('t', 'y', 5);
    assert.deepEqual(buf.drain('t'), ['x', 'y']);
  });
});

describe('the tool loop numbers calls in the order it submits them', () => {
  it('a call that finishes first still carries the higher number', async () => {
    const gates = [deferred<undefined>(), deferred<undefined>()];
    const finished: number[] = [];
    const handler = async (i: number): Promise<NativeToolCallContext> => {
      await gates[i]!.promise;
      finished.push(i);
      return withCallSequence({ agentSlug: 'a' });
    };
    const calls = [0, 1].map((i) => runAsNextToolCall(() => handler(i)));
    gates[1]!.resolve(undefined);
    await calls[1];
    gates[0]!.resolve(undefined);
    const [first, second] = await Promise.all(calls);

    assert.deepEqual(finished, [1, 0]);
    assert.ok(first!.callSequence !== undefined && second!.callSequence !== undefined);
    assert.ok(first!.callSequence < second!.callSequence);
    assert.equal(first!.agentSlug, 'a', 'the rest of the context is passed on');
  });

  it('a call outside a numbered dispatch is ordered by its start', () => {
    const a = withCallSequence({}).callSequence;
    const b = withCallSequence({}).callSequence;
    assert.ok(a !== undefined && b !== undefined && a < b);
  });
});

describe('DiagramTool — renders of one round', () => {
  it('come out in call order when the second render finishes first', async () => {
    const slow = deferred<undefined>();
    const service = {
      render: async (input: { title?: string }) => {
        if (input.title === 'bar chart') await slow.promise;
        return { kind: 'mermaid', url: `https://x/${String(input.title)}.png`, cacheHit: false, title: input.title };
      },
    } as unknown as DiagramService;
    const tool = new DiagramTool(service, undefined, () => {}, undefined, () => 'turn-A');

    const first = tool.handle({ kind: 'mermaid', source: 'graph TD; A-->B', title: 'bar chart' }, 1);
    const second = tool.handle({ kind: 'mermaid', source: 'graph TD; B-->C', title: 'flow chart' }, 2);
    await second;
    slow.resolve(undefined);
    await first;

    assert.deepEqual(
      tool.takeRenders('turn-A')?.map((r) => r.title),
      ['bar chart', 'flow chart'],
    );
  });
});

describe('OfficeTool — files of one round', () => {
  it('come out in call order when the second file is built first', async () => {
    const slow = deferred<undefined>();
    const artifact = (filename: string) => ({
      filename,
      url: `https://x/${filename}`,
      mediaType: 'application/octet-stream',
      sizeBytes: 1,
      rowsWritten: 1,
    });
    const service = {
      createXlsx: async (d: { filename?: string }) => {
        await slow.promise;
        return artifact(d.filename ?? 'x.xlsx');
      },
      createDocx: (d: { filename?: string }) => Promise.resolve(artifact(d.filename ?? 'x.docx')),
    } as unknown as OfficeService;
    const tool = new OfficeTool(service, 1000, { currentTurnId: () => 'turn-A', log: () => {} });

    const first = tool.handleXlsx(
      { filename: 'costs.xlsx', sheets: [{ name: 'S', columns: [{ key: 'a', header: 'A' }], rows: [{ a: 1 }] }] },
      1,
    );
    const second = tool.handleDocx({ filename: 'report.docx', blocks: [{ type: 'paragraph', text: 'x' }] }, 2);
    assert.ok(!(await second).startsWith('Error:'), 'the docx call succeeded');
    slow.resolve(undefined);
    assert.ok(!(await first).startsWith('Error:'), 'the xlsx call succeeded');

    assert.deepEqual(
      tool.drain('turn-A')?.map((a) => (a.payload as { altText: string }).altText),
      ['costs.xlsx', 'report.docx'],
    );
  });
});

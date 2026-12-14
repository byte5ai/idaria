import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';
import { parseSessionTranscript } from '@idaria/orchestrator-extras';

// Minimal renderer matching SessionLogger.renderTurn() — kept tiny on purpose
// so the round-trip is obvious. Any drift between parser and renderer should
// surface here first.
function renderTurn(args: {
  time: string;
  user: string;
  assistant: string;
  tools?: number;
  iterations?: number;
  entities?: Array<Record<string, unknown>>;
}): string {
  const telemetry =
    args.tools !== undefined || args.iterations !== undefined
      ? `\n*Telemetrie: tools=${String(args.tools ?? '?')}, iterations=${String(args.iterations ?? '?')}*\n`
      : '';
  const entitiesComment =
    args.entities && args.entities.length > 0
      ? `\n<!-- entities: ${JSON.stringify(args.entities)} -->\n`
      : '';
  return [
    `### ${args.time}Z`,
    '',
    '**User:**',
    '',
    args.user,
    '',
    '**Assistant:**',
    '',
    args.assistant,
    telemetry,
    entitiesComment,
    '',
    '---',
    '',
    '',
  ].join('\n');
}

describe('parseSessionTranscript', () => {
  it('extracts a single turn with telemetry and entity refs', () => {
    const md = `# Header\n\n---\n\n${renderTurn({
      time: '10:00:00',
      user: 'Wer?',
      assistant: 'Anna.',
      tools: 3,
      iterations: 2,
      entities: [
        { s: 'odoo', m: 'hr.employee', id: 42, n: 'Anna' },
        { s: 'confluence', m: 'confluence.page', id: '100', n: 'Wiki' },
      ],
    })}`;
    const turns = parseSessionTranscript('2026-04-18', md);
    assert.equal(turns.length, 1);
    const t = turns[0];
    assert.ok(t);
    assert.equal(t.time, '2026-04-18T10:00:00Z');
    assert.equal(t.userMessage, 'Wer?');
    assert.equal(t.assistantAnswer, 'Anna.');
    assert.equal(t.toolCalls, 3);
    assert.equal(t.iterations, 2);
    assert.equal(t.entityRefs.length, 2);
    assert.equal(t.entityRefs[0]?.id, 42);
    assert.equal(t.entityRefs[0]?.displayName, 'Anna');
  });

  it('handles multiple turns separated by --- inside a file', () => {
    const md = `# Header\n\n---\n\n${renderTurn({
      time: '10:00:00', user: 'Q1', assistant: 'A1',
    })}${renderTurn({
      time: '11:00:00', user: 'Q2', assistant: 'A2',
    })}`;
    const turns = parseSessionTranscript('2026-04-18', md);
    assert.equal(turns.length, 2);
    assert.deepEqual(turns.map((t) => t.time), [
      '2026-04-18T10:00:00Z',
      '2026-04-18T11:00:00Z',
    ]);
  });

  it('skips turns without a recognizable heading', () => {
    const md = `# Header\n\n---\n\nJust prose with no turn heading.\n`;
    assert.deepEqual(parseSessionTranscript('2026-04-18', md), []);
  });

  it('preserves assistant answers that contain markdown tables', () => {
    const assistant = '| a | b |\n|---|---|\n| 1 | 2 |';
    const md = `# Header\n\n---\n\n${renderTurn({
      time: '12:00:00', user: 'Q', assistant,
    })}`;
    const turns = parseSessionTranscript('2026-04-18', md);
    assert.equal(turns.length, 1);
    assert.ok(turns[0]?.assistantAnswer.includes('| a | b |'));
    assert.ok(turns[0]?.assistantAnswer.includes('| 1 | 2 |'));
  });

  it('tolerates missing telemetry', () => {
    const md = `# Header\n\n---\n\n${renderTurn({
      time: '10:00:00', user: 'Q', assistant: 'A',
    })}`;
    const t = parseSessionTranscript('2026-04-18', md)[0];
    assert.ok(t);
    assert.equal(t.toolCalls, undefined);
    assert.equal(t.iterations, undefined);
    assert.deepEqual(t.entityRefs, []);
  });

  it('accepts any non-empty system, drops structurally malformed entries', () => {
    const md = `# Header\n\n---\n\n${renderTurn({
      time: '10:00:00', user: 'Q', assistant: 'A',
      entities: [
        { s: 'odoo', m: 'hr.employee', id: 1 },
        { s: 'github', m: 'repo', id: 2 },   // plugin system → accepted
        { s: '', m: 'x', id: 3 },            // empty system → dropped
        { m: 'only-model' },                 // missing system + id → dropped
      ],
    })}`;
    const t = parseSessionTranscript('2026-04-18', md)[0];
    assert.ok(t);
    assert.equal(t.entityRefs.length, 2);
    assert.deepEqual(
      t.entityRefs.map((r) => r.system).sort(),
      ['github', 'odoo'],
    );
  });
});

// #2612 / ADR-0428 — the tail-only mark of the renderer.
describe('parseSessionTranscript tail-only mark (#2612)', () => {
  const block = (mark: boolean, answer: string, extra = '') =>
    `### 10:00:00.000Z\n${mark ? '<!-- tail-only -->\n' : ''}\n**User:**\n\nQ\n\n**Assistant:**\n\n${answer}\n${extra}\n\n---\n\n`;

  it('reads the mark under the heading as tailOnly and drops entities', () => {
    const md = block(
      true,
      'answer text',
      `\n*Telemetrie: tools=1, iterations=1*\n\n<!-- entities: [{"s":"odoo","m":"hr.employee","id":9,"n":"E9"}] -->\n`,
    );
    const [turn] = parseSessionTranscript('2026-12-09', md);
    assert.ok(turn);
    assert.equal(turn.tailOnly, true);
    assert.equal(turn.userMessage, 'Q');
    assert.equal(turn.assistantAnswer, 'answer text');
    assert.deepEqual(turn.entityRefs, []);
    assert.equal(turn.toolCalls, 1);
  });

  it('an answer with a Markdown rule (---) stays tail-only', () => {
    const turns = parseSessionTranscript('2026-12-09', block(true, 'part one 85000\n\n---\n\npart two'));
    assert.ok(turns.length >= 1);
    assert.ok(turns.every((t) => t.tailOnly === true), 'no fragment replays as a normal turn');
  });

  it('a block without the mark is not tail-only, even if the answer quotes it', () => {
    const [turn] = parseSessionTranscript('2026-12-09', block(false, 'see <!-- tail-only -->\n<!-- tail-only -->'));
    assert.ok(turn);
    assert.equal(turn.tailOnly, undefined);
  });
});

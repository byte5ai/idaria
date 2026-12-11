import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import { CLARIFYING_QUESTION_TOOL_NAME, clarifyingQuestionToolSpec } from '@idaria/orchestrator';
import { PLAN_BOOKKEEPING_TOOL_NAMES } from '@idaria/plugin-api';

import { MIDDLEWARE, vocabularyGuardTests } from './_helpers/identifierVocabularyGuard.js';

// When an agent asks the person something before it goes on, that is a
// `clarifying question` in code (glossary of 2026-12-08). Before, the state
// and the plumbing were named after the tool: `PendingUserChoice`,
// `pendingUserChoice`, the in-band key `_pendingUserChoice`,
// `AskUserChoiceTool`, the builder's `UserChoiceCoordinator`, its routes
// `/user-choice/` and its events `user_choice_*`. The cut was hard, so this
// guard fails when one of those names comes back.
//
// Frozen, and pinned at the end of this file: the model-facing tool name
// `ask_user_choice`. The tool offers two to four buttons; a tool called
// `clarifying_question` would invite open questions it cannot express.
//
// Other things that ask stay as they are: `credential_ask` (the agent asks
// its owner for a credential), `AskObserver` / `.ask()` (the agent runtime
// queries a helper), the topic detector's `ask`, `pendingMcpInput`. The
// rendering shape keeps its name too (`OutgoingChoiceCard`, `choice_card_*`).

const RULES = [
  { name: 'tool class, spec or constant', pattern: /[aA]skUserChoice|ASK_USER_CHOICE/ },
  { name: 'pending state or coordinator', pattern: /[uU]serChoice/ },
  { name: 'builder event or error code', pattern: /(?<!ask_)user_choice|USER_CHOICE/ },
  { name: 'builder route', pattern: /user-choice/ },
  { name: 'agent runtime internals', pattern: /ToolEmittedChoice\b|drainPendingChoice|restorePendingChoiceForUser/ },
];

describe('the agent\'s question to the person is spelled clarifying question', () => {
  vocabularyGuardTests({
    self: 'test/clarifyingQuestionVocabularyGuard.test.ts',
    rules: RULES,
    hint: 'say clarifyingQuestion / clarifying_question (the tool name ask_user_choice stays), or add a false friend to the allow-list with its reason',
    allowed: {
      'packages/harness-agent-runtime/src/retiredClarifyingQuestionKey.ts': 'the one module that spells the retired in-band key, to name it in the log',
      'test/retiredClarifyingQuestionKey.test.ts': 'feeds a tool result with the retired key in',
    },
    old: [
      "import { AskUserChoiceTool, ASK_USER_CHOICE_TOOL_NAME } from './tools/askUserChoiceTool.js';",
      'pendingUserChoice?: PendingUserChoice;',
      'return { ok: true, _pendingUserChoice: { question, options } };',
      'const coordinator = new UserChoiceCoordinator({ bus });',
      "router.post('/drafts/:id/user-choice/:choiceId', handler);",
      "type: 'user_choice_required';",
      "code: 'builder.user_choice_not_found'",
      'const wire = this.drainPendingChoice() ?? this.extractToolEmittedChoice(results);',
      'parseToolEmittedChoice(content)',
    ],
    friends: [
      "export const CLARIFYING_QUESTION_TOOL_NAME = 'ask_user_choice';",
      "['ask_user_choice', 'offer interactive choice buttons'],",
      "allowedTools: ['mcp__idaria__ask_user_choice'],",
      "id: 'ask_user_choice',",
      "status: 'choice_card_scheduled'",
      'const card: OutgoingChoiceCard = { kind: \'choice\', question, options };',
      'export interface PendingChoice { choiceId: string }',
      "name: 'credential_ask',",
      'const answer = await helper.ask(question, observer as AskObserver);',
      'pendingMcpInput?: PendingMcpInput;',
      'pendingClarifyingQuestion?: PendingClarifyingQuestion;',
    ],
  });

  it('frozen: the model-facing tool is still called ask_user_choice', () => {
    assert.equal(CLARIFYING_QUESTION_TOOL_NAME, 'ask_user_choice');
    assert.equal(clarifyingQuestionToolSpec.name, 'ask_user_choice');
    assert.ok(PLAN_BOOKKEEPING_TOOL_NAMES.includes('ask_user_choice'));
    // The builder's own tool keeps the same name.
    const builderTool = readFileSync(join(MIDDLEWARE, 'src/plugins/builder/tools/clarifyingQuestion.ts'), 'utf8');
    assert.match(builderTool, /id: 'ask_user_choice'/);
  });

  it('frozen: the choice card keeps its name as a rendering shape', () => {
    const outgoing = readFileSync(join(MIDDLEWARE, 'packages/harness-channel-sdk/src/outgoing.ts'), 'utf8');
    assert.match(outgoing, /export interface OutgoingChoiceCard/);
  });
});

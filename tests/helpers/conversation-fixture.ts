import type { DraftReply } from '../../src/contracts/draft.js';
import type { ConversationDeliveryInput } from '../../src/export/review-export.js';

// Shared by tests/api/conversation-export.test.ts (where this was originally defined, plan
// 30-01) and tests/unit/review-markdown.test.ts (plan 30-05): one comment thread with a
// developer reply the agent answers, and a trailing developer reply the agent never answers
// before Finish. Lives in tests/helpers/ rather than inside a *.test.ts file on purpose —
// importing a *.test.ts file from another *.test.ts file re-executes every top-level
// `describe`/`test` call in the imported file under the importing file's own suite (confirmed
// empirically: Vitest gives each test file its own isolated module registry, so a cross-test
// import is not a cheap reference, it is a second full run of that file's suite). A plain
// non-test module has no such side effect.
export const CONVERSATION_FIXTURE_COMMENT_ID = 'comment_aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

export const CONVERSATION_FIXTURE_REPLY_IDS = {
  developerFirst: 'reply_aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  agent: 'reply_bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  developerTrailing: 'reply_cccccccc-cccc-4ccc-8ccc-cccccccccccc',
} as const;

export function conversationFixtureReplies(): DraftReply[] {
  return [
    {
      id: CONVERSATION_FIXTURE_REPLY_IDS.developerFirst,
      author: 'developer',
      body: 'Can you take a look at this?',
      createdAt: '2026-07-23T08:00:01.000Z',
    },
    {
      id: CONVERSATION_FIXTURE_REPLY_IDS.agent,
      author: 'agent',
      body: 'Looking into it now.',
      createdAt: '2026-07-23T08:00:02.000Z',
    },
    {
      id: CONVERSATION_FIXTURE_REPLY_IDS.developerTrailing,
      author: 'developer',
      body: 'Any update?',
      createdAt: '2026-07-23T08:00:03.000Z',
    },
  ];
}

// The comment itself and the first developer reply are acknowledged; the trailing developer
// reply is not — exercising both `received` outcomes and both `answered` outcomes at once.
export function conversationFixtureDelivery(
  overrides: Partial<ConversationDeliveryInput> = {},
): ConversationDeliveryInput {
  return {
    sessionId: 'session_fixture',
    lastCheckedAt: '2026-07-23T08:00:04.000Z',
    receivedMessageIds: new Set([CONVERSATION_FIXTURE_COMMENT_ID, CONVERSATION_FIXTURE_REPLY_IDS.developerFirst]),
    ...overrides,
  };
}

import { describe, expect, it } from 'vitest';

import { createSessionClient, SessionClientError } from '../../src/web/api/client.js';

describe('session client revision probe parse and failure mapping (D-07)', () => {
  const token = 'a'.repeat(43);

  it('a well-formed revision probe response parses and returns its revision', async () => {
    const client = createSessionClient({
      location: { hash: `#token=${token}`, pathname: '/', search: '' },
      history: { state: null, replaceState() {} },
      fetch: async () => new Response(JSON.stringify({ kind: 'current', revision: 3 }), { status: 200 }),
    });
    await expect(client.getConversationRevision()).resolves.toEqual({ kind: 'current', revision: 3 });
  });

  it('a malformed revision probe response surfaces as a failed read, not a value', async () => {
    const client = createSessionClient({
      location: { hash: `#token=${token}`, pathname: '/', search: '' },
      history: { state: null, replaceState() {} },
      fetch: async () => new Response(JSON.stringify({ kind: 'current' }), { status: 200 }),
    });
    await expect(client.getConversationRevision()).rejects.toThrow(SessionClientError);
  });
});

describe('mutate() 403 handling: conversation-unavailable vs generic security failure (D-07, Gap 3)', () => {
  const token = 'a'.repeat(43);
  const commentId = 'comment_00000000-0000-4000-8000-000000000001';

  it('a mutation 403 with a conversation-unavailable body resolves as that failure result', async () => {
    const client = createSessionClient({
      location: { hash: `#token=${token}`, pathname: '/', search: '' },
      history: { state: null, replaceState() {} },
      fetch: async () => new Response(JSON.stringify({ kind: 'conversationUnavailable' }), { status: 403 }),
    });
    await expect(
      client.mutate({ type: 'resolveComment', expectedRevision: 1, commentId }),
    ).resolves.toEqual({ kind: 'conversationUnavailable' });
  });

  it('a 403 on a non-mutation request still maps to the security failure', async () => {
    const client = createSessionClient({
      location: { hash: `#token=${token}`, pathname: '/', search: '' },
      history: { state: null, replaceState() {} },
      fetch: async () => new Response(JSON.stringify({ code: 'request-unavailable', message: 'nope' }), { status: 403 }),
    });
    await expect(client.getSupportStatus()).rejects.toMatchObject({ kind: 'security' });
  });

  it('a mutation 403 whose body does not parse as a mutation failure still surfaces as an error', async () => {
    const client = createSessionClient({
      location: { hash: `#token=${token}`, pathname: '/', search: '' },
      history: { state: null, replaceState() {} },
      fetch: async () => new Response(JSON.stringify({ unexpected: true }), { status: 403 }),
    });
    await expect(
      client.mutate({ type: 'resolveComment', expectedRevision: 1, commentId }),
    ).rejects.toThrow(SessionClientError);
  });
});

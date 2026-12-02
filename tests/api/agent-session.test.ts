import { afterEach, describe, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';

import type { PinnedComparison } from '../../src/contracts/comparison.js';
import { AgentSessionResponseSchema, type AgentSessionResponse } from '../../src/contracts/api.js';
import { createSessionApp } from '../../src/server/app.js';
import { AttachedCompletionCoordinator } from '../../src/server/attached-completion.js';
import { RENAME_MAP } from '../../src/domain/product-identity.js';

const token = 't'.repeat(43);
const agentToken = 'a'.repeat(43);
const expectedHost = '127.0.0.1:43127';
const expectedOrigin = `http://${expectedHost}`;
const fileId = `file_${'f'.repeat(43)}`;
const securityMessage =
  `This request is not available in the current session. Relaunch ${RENAME_MAP.displayName} from the terminal.`;

const comparison: PinnedComparison = {
  repositoryRoot: '/private/repository/that-must-not-leak',
  objectFormat: 'sha1',
  base: { label: 'main', oid: '1'.repeat(40) },
  head: { label: 'feature', oid: '2'.repeat(40) },
  mergeBaseOid: '3'.repeat(40),
  changedFiles: [
    {
      id: fileId,
      status: { code: 'M', kind: 'modified', similarity: null },
      oldMode: '100644',
      newMode: '100644',
      oldBlobOid: '4'.repeat(40),
      newBlobOid: '5'.repeat(40),
      oldPath: {
        bytesBase64url: Buffer.from('src/secret.ts').toString('base64url'),
        display: 'src/secret.ts',
        utf8: 'src/secret.ts',
      },
      newPath: {
        bytesBase64url: Buffer.from('src/secret.ts').toString('base64url'),
        display: 'src/secret.ts',
        utf8: 'src/secret.ts',
      },
      additions: 2,
      deletions: 1,
      availability: { kind: 'text' },
    },
  ],
  hasCommittedChanges: true,
};

interface SecurityAwareApp extends FastifyInstance {
  bindSessionSecurity(target: { readonly expectedHost: string; readonly expectedOrigin: string }): void;
}

const apps = new Set<FastifyInstance>();

afterEach(async () => {
  await Promise.all([...apps].map(async (app) => await app.close()));
  apps.clear();
});

// This is the status-mapping closure plan 03 builds for real in run.ts; here the test
// constructs it directly per the plan's "tests construct the closure directly" instruction.
// Exhaustive switch over the coordinator's kind with a never-typed default (Phase 26 D-16).
function statusFor(coordinator: AttachedCompletionCoordinator): AgentSessionResponse['status'] {
  if (coordinator.isTerminal()) return 'ended';
  const status = coordinator.status();
  switch (status.kind) {
    case 'waiting':
      return 'active';
    case 'finishing':
      return 'finishing';
    case 'completed':
      return 'ended';
    default: {
      const exhaustive: never = status;
      throw new Error(`Unhandled coordinator status: ${JSON.stringify(exhaustive)}`);
    }
  }
}

function buildApp(
  options: {
    readonly agentToken?: string;
    readonly coordinator?: AttachedCompletionCoordinator;
  } = {},
): SecurityAwareApp {
  const coordinator = options.coordinator;
  const agentSession = coordinator === undefined
    ? undefined
    : () => AgentSessionResponseSchema.parse({
        sessionId: 'session_test',
        mode: 'revisions' as const,
        status: statusFor(coordinator),
      });

  const app = createSessionApp(comparison, {
    sessionToken: token,
    ...(options.agentToken === undefined ? {} : { agentToken: options.agentToken }),
    ...(agentSession === undefined ? {} : {
      agentSession,
      attachedCompletion: {
        coordinator,
        storageScope: `agent-${'0'.repeat(32)}`,
        deliver: async () => true,
      },
    }),
  } as never) as SecurityAwareApp;
  apps.add(app);
  app.bindSessionSecurity({ expectedHost, expectedOrigin });
  return app;
}

function agentHeaders(bearer: string): Record<string, string> {
  return { host: expectedHost, authorization: `Bearer ${bearer}` };
}

function expectGenericDenial(response: { readonly statusCode: number; json(): unknown }): void {
  expect(response.statusCode).toBe(401);
  expect(response.json()).toEqual({ code: 'request-unavailable', message: securityMessage });
}

describe('GET /api/agent/session', () => {
  test('answers 200 with sessionId, mode, status for the agent token', async () => {
    const coordinator = new AttachedCompletionCoordinator();
    const app = buildApp({ agentToken, coordinator });

    const response = await app.inject({
      method: 'GET',
      url: '/api/agent/session',
      headers: agentHeaders(agentToken),
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      sessionId: 'session_test',
      mode: 'revisions',
      status: 'active',
    });
  });

  test('rejects the browser token with the generic denial body', async () => {
    const coordinator = new AttachedCompletionCoordinator();
    const app = buildApp({ agentToken, coordinator });

    const response = await app.inject({
      method: 'GET',
      url: '/api/agent/session',
      headers: agentHeaders(token),
    });

    expectGenericDenial(response);
  });

  test('rejects any bearer token when no agentToken is configured (401, not 404)', async () => {
    const app = buildApp();

    const response = await app.inject({
      method: 'GET',
      url: '/api/agent/session',
      headers: agentHeaders(token),
    });

    expectGenericDenial(response);
  });

  test('reports status "ended" after coordinator.cancel()', async () => {
    const coordinator = new AttachedCompletionCoordinator();
    const app = buildApp({ agentToken, coordinator });
    coordinator.cancel();

    const response = await app.inject({
      method: 'GET',
      url: '/api/agent/session',
      headers: agentHeaders(agentToken),
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ status: 'ended' });
  });

  test('reports status "finishing" while a finish operation is in flight', async () => {
    const coordinator = new AttachedCompletionCoordinator();
    const app = buildApp({ agentToken, coordinator });
    void coordinator.finish(1, () => new Promise(() => {}));

    const response = await app.inject({
      method: 'GET',
      url: '/api/agent/session',
      headers: agentHeaders(agentToken),
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ status: 'finishing' });
  });

  test('reports status "ended" after a successful finish', async () => {
    const coordinator = new AttachedCompletionCoordinator();
    const app = buildApp({ agentToken, coordinator });
    await coordinator.finish(1, async () => ({ kind: 'completed' as const, revision: 1 }));

    const response = await app.inject({
      method: 'GET',
      url: '/api/agent/session',
      headers: agentHeaders(agentToken),
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ status: 'ended' });
  });
});

describe('agent token is inert outside /api/agent/*', () => {
  test('rejects the agent token on POST /api/draft/mutations with the generic denial body', async () => {
    const coordinator = new AttachedCompletionCoordinator();
    const app = buildApp({ agentToken, coordinator });

    const response = await app.inject({
      method: 'POST',
      url: '/api/draft/mutations',
      headers: { ...agentHeaders(agentToken), 'content-type': 'application/json' },
      payload: JSON.stringify({ expectedRevision: 0, mutations: [] }),
    });

    expectGenericDenial(response);
  });
});

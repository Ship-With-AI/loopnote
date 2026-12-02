import { EventEmitter } from 'node:events';

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  AgentReviewRequestSchema,
  ExactPatchRequestSchema,
  MAX_AGENT_REQUEST_BYTES,
  MAX_GIT_ARGUMENT_BYTES,
  MAX_PATHSPEC_COUNT,
} from '../../src/contracts/request.js';
import {
  AgentRequestError,
  readAgentReviewRequest,
} from '../../src/cli/request.js';
import { runOrdinaryAction } from '../../src/cli/run.js';
import { AttachedCompletionCoordinator } from '../../src/server/attached-completion.js';
import type { AttachedCompletionOptions } from '../../src/server/capabilities.js';
import { createSessionApp as createRealSessionApp, type SessionApp } from '../../src/server/app.js';
import { SessionDescriptorError } from '../../src/server/session-descriptor.js';
import type { GroundedExactPatch, PinnedComparison } from '../../src/contracts/comparison.js';
import { createGitFixture, type GitFixture } from '../helpers/git-fixture.js';
import { LaunchError } from '../../src/domain/errors.js';
import { RENAME_MAP } from '../../src/domain/product-identity.js';

const encoder = new TextEncoder();

afterEach(() => {
  vi.unstubAllEnvs();
});

function request(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    kind: `${RENAME_MAP.kindPrefix}.review-request`,
    schemaVersion: 1,
    mode: 'revisions',
    revisions: { base: 'main', head: 'feature' },
    ...overrides,
  };
}

async function* chunks(...values: readonly Uint8Array[]): AsyncGenerator<Uint8Array> {
  yield* values;
}

function bytes(value: unknown): Uint8Array {
  return encoder.encode(JSON.stringify(value));
}

async function expectRequestError(
  input: AsyncIterable<Uint8Array>,
  kind: AgentRequestError['kind'],
  message: string,
): Promise<void> {
  await expect(readAgentReviewRequest(input)).rejects.toMatchObject({
    name: 'AgentRequestError',
    kind,
    message,
  });
}

describe('agent review request protocol', () => {
  it('accepts one request, preserves ordered pathspecs, and freezes the parsed value', async () => {
    const parsed = await readAgentReviewRequest(
      chunks(
        bytes(
          request({
            revisions: {
              base: 'refs/heads/main',
              head: 'feature',
              pathspecs: [':(icase)src', ':!generated', '--literal'],
            },
          }),
        ),
      ),
    );

    if (parsed.mode !== 'revisions') {
      throw new Error('Expected a revisions request');
    }

    expect(parsed.revisions).toEqual({
      base: 'refs/heads/main',
      head: 'feature',
      pathspecs: [':(icase)src', ':!generated', '--literal'],
    });
    expect(Object.isFrozen(parsed)).toBe(true);
    expect(Object.isFrozen(parsed.revisions)).toBe(true);
    expect(Object.isFrozen(parsed.revisions.pathspecs)).toBe(true);
  });

  it('defaults omitted pathspecs to a frozen empty array', async () => {
    const parsed = await readAgentReviewRequest(chunks(bytes(request())));
    const schemaParsed = AgentReviewRequestSchema.parse(request());

    if (parsed.mode !== 'revisions' || schemaParsed.mode !== 'revisions') {
      throw new Error('Expected revisions requests');
    }

    expect(parsed.revisions.pathspecs).toEqual([]);
    expect(Object.isFrozen(parsed.revisions.pathspecs)).toBe(true);
    expect(Object.isFrozen(schemaParsed.revisions.pathspecs)).toBe(true);
  });

  it('accepts exactly the raw byte ceiling before decoding', async () => {
    const document = JSON.stringify(request());
    const padding = ' '.repeat(MAX_AGENT_REQUEST_BYTES - encoder.encode(document).byteLength);

    await expect(
      readAgentReviewRequest(chunks(encoder.encode(`${document}${padding}`))),
    ).resolves.toMatchObject({ revisions: { base: 'main', head: 'feature' } });
  });

  it('rejects cap-plus-one input before reading a further chunk', async () => {
    const seen: number[] = [];
    const document = JSON.stringify(request());
    const padding = ' '.repeat(MAX_AGENT_REQUEST_BYTES - encoder.encode(document).byteLength);
    async function* oversized(): AsyncGenerator<Uint8Array> {
      seen.push(1);
      yield encoder.encode(`${document}${padding}`);
      seen.push(2);
      yield Uint8Array.of(0x20);
      seen.push(3);
      yield Uint8Array.of(0x20);
    }

    await expectRequestError(
      oversized(),
      'request-too-large',
      'Request input exceeds 1048576 bytes. Reduce the request and try again.',
    );
    expect(seen).toEqual([1, 2]);
  });

  it.each([
    ['empty-request', chunks(), `Request input is empty. Pipe one ${RENAME_MAP.kindPrefix}.review-request JSON document.`],
    ['malformed-json', chunks(encoder.encode('{')), 'Request input must contain one JSON document.'],
    ['malformed-json', chunks(encoder.encode(`${JSON.stringify(request())}\n{} `)), 'Request input must contain one JSON document.'],
    ['invalid-utf8', chunks(Uint8Array.of(0xe2), Uint8Array.of(0x28, 0xa1)), 'Request input must be valid UTF-8 JSON.'],
    ['invalid-request', chunks(encoder.encode('null')), `Request is invalid. Use kind "${RENAME_MAP.kindPrefix}.review-request", schemaVersion 1, and one supported source mode.`],
  ] as const)('reports safe %s failures without request data', async (kind, input, message) => {
    await expectRequestError(input, kind, message);
  });

  it.each([
    ['unknown root field', request({ cwd: '/secret' }), 'invalid-request'],
    ['unknown nested field', request({ revisions: { base: 'main', head: 'feature', host: '127.0.0.1' } }), 'invalid-request'],
    ['unsupported kind', request({ kind: 'cumpa.patch-request' }), 'invalid-request'],
    ['unsupported version', request({ schemaVersion: 2 }), 'unsupported-version'],
    ['unsupported mode', request({ mode: 'patch' }), 'invalid-request'],
    ['missing revisions', { kind: `${RENAME_MAP.kindPrefix}.review-request`, schemaVersion: 1, mode: 'revisions' }, 'invalid-request'],
    ['second source mode', request({ patch: { content: 'diff --git' } }), 'invalid-request'],
  ] as const)('strictly rejects %s', async (_name, value, kind) => {
    await expectRequestError(
      chunks(bytes(value)),
      kind,
      kind === 'unsupported-version'
        ? 'Request schema version is unsupported. Use schemaVersion 1.'
        : `Request is invalid. Use kind "${RENAME_MAP.kindPrefix}.review-request", schemaVersion 1, and one supported source mode.`,
    );
  });

  it('rejects the old literal kind "cumpa.review-request" with AgentRequestError kind "legacy-kind" naming the new kind', async () => {
    await expectRequestError(
      chunks(bytes(request({ kind: 'cumpa.review-request' }))),
      'legacy-kind',
      `Request kind is outdated. Use kind "${RENAME_MAP.kindPrefix}.review-request" instead.`,
    );
  });

  it('rejects an unrelated garbage kind with the pre-existing "invalid-request" fallback, not "legacy-kind"', async () => {
    await expectRequestError(
      chunks(bytes(request({ kind: 'bogus.kind' }))),
      'invalid-request',
      `Request is invalid. Use kind "${RENAME_MAP.kindPrefix}.review-request", schemaVersion 1, and one supported source mode.`,
    );
  });

  it.each([
    ['empty', ''],
    ['NUL', 'main\0feature'],
    ['lone surrogate', '\ud800'],
    ['over 4 KiB', 'a'.repeat(MAX_GIT_ARGUMENT_BYTES + 1)],
  ])('rejects %s Git arguments without echoing them', async (_name, value) => {
    await expectRequestError(
      chunks(bytes(request({ revisions: { base: value, head: 'feature' } }))),
      'invalid-request',
      `Request is invalid. Use kind "${RENAME_MAP.kindPrefix}.review-request", schemaVersion 1, and one supported source mode.`,
    );
  });

  it('rejects more than the maximum pathspec count', async () => {
    await expectRequestError(
      chunks(
        bytes(
          request({
            revisions: {
              base: 'main',
              head: 'feature',
              pathspecs: Array.from({ length: MAX_PATHSPEC_COUNT + 1 }, (_, index) => `src/${index}`),
            },
          }),
        ),
      ),
      'invalid-request',
      `Request is invalid. Use kind "${RENAME_MAP.kindPrefix}.review-request", schemaVersion 1, and one supported source mode.`,
    );
  });
});

describe('exact patch request protocol', () => {
  const patch = 'diff --git a/café.txt b/café.txt\r\nindex 1111111111111111111111111111111111111111..2222222222222222222222222222222222222222 100644\r\n';

  function patchRequest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      kind: `${RENAME_MAP.kindPrefix}.review-request`,
      schemaVersion: 1,
      mode: 'patch',
      patch: { content: patch, target: { kind: 'repository' } },
      ...overrides,
    };
  }

  it('accepts one exclusive patch request and preserves exact Unicode and line-ending bytes', async () => {
    const parsed = await readAgentReviewRequest(chunks(bytes(patchRequest())));
    const direct = ExactPatchRequestSchema.parse(patchRequest({ patch: { content: patch, target: { kind: 'worktree' } } }));

    if (parsed.mode !== 'patch' || direct.mode !== 'patch') {
      throw new Error('Expected patch requests');
    }

    expect(parsed).toEqual(patchRequest());
    expect(Buffer.from(parsed.patch.content, 'utf8')).toEqual(Buffer.from(patch, 'utf8'));
    expect(direct.patch.target).toEqual({ kind: 'worktree' });
    expect(Object.isFrozen(parsed)).toBe(true);
    expect(Object.isFrozen(parsed.patch)).toBe(true);
  });

  it.each([
    ['empty content', patchRequest({ patch: { content: '', target: { kind: 'repository' } } })],
    ['NUL content', patchRequest({ patch: { content: 'diff\0 --git', target: { kind: 'repository' } } })],
    ['lone surrogate', patchRequest({ patch: { content: '\ud800', target: { kind: 'repository' } } })],
    ['unknown patch authority', patchRequest({ patch: { content: patch, target: { kind: 'repository' }, cwd: '/secret' } })],
    ['unknown target authority', patchRequest({ patch: { content: patch, target: { kind: 'repository', oid: 'a'.repeat(40) } } })],
    ['unsupported target', patchRequest({ patch: { content: patch, target: { kind: 'branch' } } })],
    ['mixed revisions and patch', patchRequest({ revisions: { base: 'main', head: 'feature' } })],
    ['patch fields on revisions request', request({ patch: { content: patch, target: { kind: 'repository' } } })],
  ])('rejects %s without echoing patch content', async (_name, value) => {
    await expectRequestError(
      chunks(bytes(value)),
      'invalid-request',
      `Request is invalid. Use kind "${RENAME_MAP.kindPrefix}.review-request", schemaVersion 1, and one supported source mode.`,
    );
  });
});

describe('ordinary action request ownership', () => {
  const comparison = {
    repositoryRoot: '/repo',
    objectFormat: 'sha1',
    base: { label: 'main', oid: '1'.repeat(40) },
    head: { label: 'feature', oid: '2'.repeat(40) },
    mergeBaseOid: '1'.repeat(40),
    changedFiles: [],
    hasCommittedChanges: false,
    range: {
      kind: 'revisions',
      requestedBase: 'main',
      requestedHead: 'feature',
      baseOid: '1'.repeat(40),
      headOid: '2'.repeat(40),
      pathspecs: ['src', ':!generated'],
      reviewKey: 'f'.repeat(64),
    },
  } satisfies PinnedComparison;

  it('keeps TTY launch with the injected interactive owner', async () => {
    const runInteractive = vi.fn(async () => {});
    const readRequest = vi.fn();

    await runOrdinaryAction(
      { cwd: '/repo' },
      { isTTY: true, runCli: runInteractive, readRequest },
    );

    expect(runInteractive).toHaveBeenCalledExactlyOnceWith({ cwd: '/repo' });
    expect(readRequest).not.toHaveBeenCalled();
  });

  it('keeps a non-TTY range attached until Finish writes canonical bytes and its response settles', async () => {
    const events: string[] = [];
    const stdout: Uint8Array[] = [];
    let attached: AttachedCompletionOptions | undefined;
    const app = {
      listen: vi.fn(async () => {}),
      server: { address: () => ({ address: '127.0.0.1', port: 43123 }) },
      bindSessionSecurity: vi.fn(),
      close: vi.fn(async () => {
        events.push('shutdown');
      }),
    } as unknown as SessionApp;

    vi.stubEnv(`${RENAME_MAP.envPrefix}SUPPORT_SERVICE_URL`, '');

    const running = runOrdinaryAction(
      { cwd: '/repo' },
      {
        isTTY: false,
        input: chunks(),
        readRequest: async () => AgentReviewRequestSchema.parse(request()),
        createRangeComparison: async (options) => {
          expect(options).toEqual({
            cwd: '/repo',
            baseRevision: 'main',
            headRevision: 'feature',
            pathspecs: [],
          });
          return comparison;
        },
        createSessionApp: (_comparison, options) => {
          expect(options.support).toBeUndefined();
          attached = options.attachedCompletion;
          return app;
        },
        openBrowser: async () => {
          events.push('open');
        },
        output: (message) => {
          events.push(`stderr:${message}`);
        },
        stdout: async (bytes) => {
          events.push('stdout');
          stdout.push(bytes);
        },
        setExitStatus: (status) => {
          events.push(`exit:${status}`);
        },
      },
    );
    void running.catch(() => {});

    await vi.waitFor(() => {
      expect(attached).toBeDefined();
    });
    expect(attached).toBeDefined();
    if (attached === undefined) {
      throw new Error('Expected attached completion options');
    }
    const attachedCompletion = attached;
    expect(attached.storageScope).toMatch(/^agent-[0-9a-f]{32}$/u);
    expect(stdout).toEqual([]);
    expect(events).toContain('open');
    await attached.coordinator.finish(0, async () => ({
      kind: 'revisionConflict',
      expectedRevision: 0,
      actualRevision: 1,
    }));
    expect(attached.coordinator.status()).toEqual({ kind: 'waiting' });
    expect(stdout).toEqual([]);
    expect(events).not.toContain('shutdown');

    const canonical = new TextEncoder().encode('{"schemaVersion":2}');
    await attached.coordinator.finish(0, async () => {
      await attachedCompletion.deliver(canonical);
      return { kind: 'completed', revision: 0 };
    });
    attached.coordinator.markResponseSettled();
    await running;

    expect(stdout).toEqual([canonical]);
    expect(events[0]).toMatch(/^stderr:http:\/\/127\.0\.0\.1:43123\/#token=[A-Za-z0-9_-]{43}$/u);
    expect(events.slice(1)).toEqual([
      'stderr:Open the URL above if the browser did not open. Press Ctrl+C to stop.',
      'open',
      'stdout',
      'shutdown',
      'exit:0',
    ]);
  });

  it('prevents stdout from starting when cancellation wins at the delivery boundary', async () => {
    const signalSource = new EventEmitter();
    const events: string[] = [];
    const stdout: Uint8Array[] = [];
    const deliveryAuthorized = Promise.withResolvers<void>();
    const releaseDelivery = Promise.withResolvers<void>();
    let sessionToken = '';
    let app!: SessionApp;

    const running = runOrdinaryAction(
      { cwd: '/repo' },
      {
        isTTY: false,
        input: chunks(),
        readRequest: async () => AgentReviewRequestSchema.parse(request()),
        createRangeComparison: async () => comparison,
        createSessionApp: (pinned, options) => {
          sessionToken = options.sessionToken;
          if (options.attachedCompletion === undefined) {
            throw new Error('Expected attached completion options');
          }
          const attachedCompletion = options.attachedCompletion;
          const deliver = attachedCompletion.deliver;
          app = createRealSessionApp(pinned, {
            ...options,
            attachedCompletion: {
              ...attachedCompletion,
              deliver: async (bytes) => {
                deliveryAuthorized.resolve();
                await releaseDelivery.promise;
                return await deliver(bytes);
              },
            },
          });
          const close = app.close.bind(app);
          vi.spyOn(app, 'close').mockImplementation((closeListener) => {
            events.push('shutdown');
            void close().then(closeListener);
          });
          return app;
        },
        openBrowser: async () => {
          events.push('open');
        },
        output: () => {},
        stdout: async (bytes) => {
          events.push('stdout');
          stdout.push(bytes);
        },
        signalSource,
        setExitStatus: (status) => {
          events.push(`exit:${status}`);
        },
      },
    );

    await vi.waitFor(() => {
      expect(events).toContain('open');
    });
    const address = app.server.address();
    expect(address).toMatchObject({ address: '127.0.0.1' });
    if (address === null || typeof address === 'string') throw new Error('Expected loopback address');
    const authority = `127.0.0.1:${address.port}`;
    const finish = app.inject({
      method: 'POST',
      url: '/api/review-completion/finish',
      headers: {
        host: authority,
        origin: `http://${authority}`,
        authorization: `Bearer ${sessionToken}`,
      },
      payload: { expectedRevision: 0 },
    });

    await deliveryAuthorized.promise;
    signalSource.emit('SIGINT');
    await vi.waitFor(() => {
      expect(events).toContain('shutdown');
    });
    releaseDelivery.resolve();

    const response = await finish;
    await running;
    expect(response.json()).toEqual({ kind: 'deliveryFailed' });
    expect(stdout).toEqual([]);
    expect(events).toContain('exit:130');
    expect(events).not.toContain('exit:0');
  });

  it('treats exact-patch stdout failure as terminal without retrying delivery', async () => {
    const events: string[] = [];
    let attached: AttachedCompletionOptions | undefined;
    const app = {
      listen: vi.fn(async () => {}),
      server: { address: () => ({ address: '127.0.0.1', port: 43124 }) },
      bindSessionSecurity: vi.fn(),
      close: vi.fn(async () => {
        events.push('shutdown');
      }),
    } as unknown as SessionApp;
    vi.stubEnv(`${RENAME_MAP.envPrefix}SUPPORT_SERVICE_URL`, 'http://support.example.test');

    const running = runOrdinaryAction(
      { cwd: '/repo' },
      {
        isTTY: false,
        input: chunks(),
        readRequest: async () => ExactPatchRequestSchema.parse({
          kind: `${RENAME_MAP.kindPrefix}.review-request`,
          schemaVersion: 1,
          mode: 'patch',
          patch: { content: 'diff --git a/a b/a', target: { kind: 'repository' } },
        }),
        createGroundedExactPatch: async () => ({}) as never,
        createExactPatchSessionApp: async (_grounded, options) => {
          expect(options.support).toBeUndefined();
          attached = options.attachedCompletion;
          return app;
        },
        openBrowser: async () => {
          events.push('open');
        },
        output: (message) => {
          events.push(`stderr:${message}`);
        },
        stdout: async () => {
          events.push('stdout');
          throw new Error('EPIPE');
        },
        setExitStatus: (status) => {
          events.push(`exit:${status}`);
        },
      },
    );
    void running.catch(() => {});

    await vi.waitFor(() => {
      expect(attached).toBeDefined();
    });
    if (attached === undefined) {
      throw new Error('Expected attached completion options');
    }
    const attachedCompletion = attached;
    await attached.coordinator.finish(0, async () => {
      await attachedCompletion.deliver(new TextEncoder().encode('{"schemaVersion":3}'));
      return { kind: 'completed', revision: 0 };
    });
    await running;

    expect(events.filter((event) => event === 'stdout')).toHaveLength(1);
    expect(events).toContain('shutdown');
    expect(events).toContain('exit:1');
    expect(events).not.toContain('exit:0');
  });

  it.each([
    ['request', new AgentRequestError('invalid-request')],
    [
      'revision',
      new LaunchError('endpoint-unavailable', 'Requested revision is unavailable.', {
        recovery: { kind: 'exit' },
      }),
    ],
    [
      'ancestry',
      new LaunchError(
        'non-ancestor-range',
        'The requested base is not an ancestor of the requested head. Choose a contiguous range and try again.',
        { recovery: { kind: 'exit' } },
      ),
    ],
    [
      'invalid native pathspec',
      new LaunchError(
        'invalid-pathspec',
        'Git rejected the requested pathspec scope. Check native Git pathspec syntax and try again.',
        { recovery: { kind: 'exit' } },
      ),
    ],
  ])(
    'reports bounded %s failures before listener or browser launch',
    async (_name, error) => {
      const stderr: string[] = [];
      const stdout: Uint8Array[] = [];
      const setExitStatus = vi.fn();
      const rawGitStderr = 'fatal: invalid pathspec magic';
      const submittedPathspec = ':(invalid)secret';

      await runOrdinaryAction(
        { cwd: '/repo' },
        {
          isTTY: false,
          input: chunks(),
          readRequest: async () => {
            if (error instanceof AgentRequestError) {
              throw error;
            }
            return AgentReviewRequestSchema.parse(request());
          },
          createRangeComparison: async () => {
            throw error;
          },
          output: (message) => stderr.push(message),
          stdout: (bytes) => {
            stdout.push(bytes);
          },
          setExitStatus,
        },
      );

      expect(stderr).toHaveLength(1);
      expect(stderr[0]).toBeDefined();
      expect(stderr[0]!.length).toBeLessThan(256);
      expect(stderr[0]).not.toContain(rawGitStderr);
      expect(stderr[0]).not.toContain(submittedPathspec);
      expect(stdout).toEqual([]);
      expect(setExitStatus).toHaveBeenCalledExactlyOnceWith(1);
    },
  );
});

describe('conversation wiring (D-01, D-02, D-03, D-09)', () => {
  const comparison = {
    repositoryRoot: '/repo',
    objectFormat: 'sha1',
    base: { label: 'main', oid: '1'.repeat(40) },
    head: { label: 'feature', oid: '2'.repeat(40) },
    mergeBaseOid: '1'.repeat(40),
    changedFiles: [],
    hasCommittedChanges: false,
    range: {
      kind: 'revisions',
      requestedBase: 'main',
      requestedHead: 'feature',
      baseOid: '1'.repeat(40),
      headOid: '2'.repeat(40),
      pathspecs: ['src', ':!generated'],
      reviewKey: 'f'.repeat(64),
    },
  } satisfies PinnedComparison;
  const fixtures: GitFixture[] = [];

  afterEach(async () => {
    await Promise.all(fixtures.splice(0).map(async (fixture) => fixture.cleanup()));
  });

  async function makeFixture(): Promise<GitFixture> {
    const fixture = await createGitFixture();
    fixtures.push(fixture);
    return fixture;
  }

  function stubApp(port: number): SessionApp {
    return {
      listen: vi.fn(async () => {}),
      server: { address: () => ({ address: '127.0.0.1', port }) },
      bindSessionSecurity: vi.fn(),
      close: vi.fn(async () => {}),
    } as unknown as SessionApp;
  }

  async function driveToSigint(
    running: Promise<void>,
    signalSource: EventEmitter,
    isReady: () => boolean,
  ): Promise<void> {
    await vi.waitFor(() => {
      expect(isReady()).toBe(true);
    });
    signalSource.emit('SIGINT');
    await running;
  }

  it('revisions mode: conversation true passes agentToken, conversationCapable and agentSession; absent passes none', async () => {
    const withSignal = new EventEmitter();
    let withConversation: Record<string, unknown> | undefined;
    const withRunning = runOrdinaryAction(
      { cwd: '/repo' },
      {
        isTTY: false,
        input: chunks(),
        readRequest: async () => AgentReviewRequestSchema.parse(request({ conversation: true })),
        createRangeComparison: async () => comparison,
        createSessionApp: (_comparison, options) => {
          withConversation = options as unknown as Record<string, unknown>;
          return stubApp(43201);
        },
        openBrowser: async () => {},
        output: () => {},
        signalSource: withSignal,
        writeSessionDescriptor: async () => ({ remove: async () => {} }),
      },
    );
    await driveToSigint(withRunning, withSignal, () => withConversation !== undefined);

    expect(withConversation?.agentToken).toEqual(expect.any(String));
    expect(withConversation?.conversationCapable).toBe(true);
    expect(typeof withConversation?.agentSession).toBe('function');

    const withoutSignal = new EventEmitter();
    let withoutConversation: Record<string, unknown> | undefined;
    const withoutRunning = runOrdinaryAction(
      { cwd: '/repo' },
      {
        isTTY: false,
        input: chunks(),
        readRequest: async () => AgentReviewRequestSchema.parse(request()),
        createRangeComparison: async () => comparison,
        createSessionApp: (_comparison, options) => {
          withoutConversation = options as unknown as Record<string, unknown>;
          return stubApp(43202);
        },
        openBrowser: async () => {},
        output: () => {},
        signalSource: withoutSignal,
      },
    );
    await driveToSigint(withoutRunning, withoutSignal, () => withoutConversation !== undefined);

    expect(withoutConversation?.agentToken).toBeUndefined();
    expect(withoutConversation?.conversationCapable).toBeUndefined();
    expect(withoutConversation?.agentSession).toBeUndefined();
  });

  it('patch mode: conversation true passes agentToken, conversationCapable and agentSession; absent passes none', async () => {
    const grounded = { repositoryRoot: '/repo' } as unknown as GroundedExactPatch;
    const withSignal = new EventEmitter();
    let withConversation: Record<string, unknown> | undefined;
    const withRunning = runOrdinaryAction(
      { cwd: '/repo' },
      {
        isTTY: false,
        input: chunks(),
        readRequest: async () => ExactPatchRequestSchema.parse({
          kind: `${RENAME_MAP.kindPrefix}.review-request`,
          schemaVersion: 1,
          mode: 'patch',
          conversation: true,
          patch: { content: 'diff --git a/a b/a', target: { kind: 'repository' } },
        }),
        createGroundedExactPatch: async () => grounded,
        createExactPatchSessionApp: async (_grounded, options) => {
          withConversation = options as unknown as Record<string, unknown>;
          return stubApp(43203);
        },
        openBrowser: async () => {},
        output: () => {},
        signalSource: withSignal,
        writeSessionDescriptor: async () => ({ remove: async () => {} }),
      },
    );
    await driveToSigint(withRunning, withSignal, () => withConversation !== undefined);

    expect(withConversation?.agentToken).toEqual(expect.any(String));
    expect(withConversation?.conversationCapable).toBe(true);
    expect(typeof withConversation?.agentSession).toBe('function');

    const withoutSignal = new EventEmitter();
    let withoutConversation: Record<string, unknown> | undefined;
    const withoutRunning = runOrdinaryAction(
      { cwd: '/repo' },
      {
        isTTY: false,
        input: chunks(),
        readRequest: async () => ExactPatchRequestSchema.parse({
          kind: `${RENAME_MAP.kindPrefix}.review-request`,
          schemaVersion: 1,
          mode: 'patch',
          patch: { content: 'diff --git a/a b/a', target: { kind: 'repository' } },
        }),
        createGroundedExactPatch: async () => grounded,
        createExactPatchSessionApp: async (_grounded, options) => {
          withoutConversation = options as unknown as Record<string, unknown>;
          return stubApp(43204);
        },
        openBrowser: async () => {},
        output: () => {},
        signalSource: withoutSignal,
      },
    );
    await driveToSigint(withoutRunning, withoutSignal, () => withoutConversation !== undefined);

    expect(withoutConversation?.agentToken).toBeUndefined();
    expect(withoutConversation?.conversationCapable).toBeUndefined();
    expect(withoutConversation?.agentSession).toBeUndefined();
  });

  it('uncommitted mode: conversation true passes agentToken, conversationCapable and agentSession; absent passes none', async () => {
    const fixture = await makeFixture();
    const withSignal = new EventEmitter();
    let withConversation: Record<string, unknown> | undefined;
    const withRunning = runOrdinaryAction(
      { cwd: fixture.root },
      {
        isTTY: false,
        input: chunks(),
        readRequest: async () => AgentReviewRequestSchema.parse({
          kind: `${RENAME_MAP.kindPrefix}.review-request`,
          schemaVersion: 1,
          mode: 'uncommitted',
          conversation: true,
          uncommitted: { source: 'unstaged' },
        }),
        createUncommittedSessionApp: async (_scope, options) => {
          withConversation = options as unknown as Record<string, unknown>;
          return stubApp(43205);
        },
        openBrowser: async () => {},
        output: () => {},
        signalSource: withSignal,
        writeSessionDescriptor: async () => ({ remove: async () => {} }),
      },
    );
    await driveToSigint(withRunning, withSignal, () => withConversation !== undefined);

    expect(withConversation?.agentToken).toEqual(expect.any(String));
    expect(withConversation?.conversationCapable).toBe(true);
    expect(typeof withConversation?.agentSession).toBe('function');

    const withoutSignal = new EventEmitter();
    let withoutConversation: Record<string, unknown> | undefined;
    const withoutRunning = runOrdinaryAction(
      { cwd: fixture.root },
      {
        isTTY: false,
        input: chunks(),
        readRequest: async () => AgentReviewRequestSchema.parse({
          kind: `${RENAME_MAP.kindPrefix}.review-request`,
          schemaVersion: 1,
          mode: 'uncommitted',
          uncommitted: { source: 'unstaged' },
        }),
        createUncommittedSessionApp: async (_scope, options) => {
          withoutConversation = options as unknown as Record<string, unknown>;
          return stubApp(43206);
        },
        openBrowser: async () => {},
        output: () => {},
        signalSource: withoutSignal,
      },
    );
    await driveToSigint(withoutRunning, withoutSignal, () => withoutConversation !== undefined);

    expect(withoutConversation?.agentToken).toBeUndefined();
    expect(withoutConversation?.conversationCapable).toBeUndefined();
    expect(withoutConversation?.agentSession).toBeUndefined();
  });

  it('files mode: conversation true passes agentToken, conversationCapable and agentSession; absent passes none', async () => {
    const fixture = await makeFixture();
    const withSignal = new EventEmitter();
    let withConversation: Record<string, unknown> | undefined;
    const withRunning = runOrdinaryAction(
      { cwd: fixture.root },
      {
        isTTY: false,
        input: chunks(),
        readRequest: async () => AgentReviewRequestSchema.parse({
          kind: `${RENAME_MAP.kindPrefix}.review-request`,
          schemaVersion: 1,
          mode: 'files',
          conversation: true,
          files: { paths: ['tracked.txt'] },
        }),
        createStandaloneSessionApp: async (_scope, options) => {
          withConversation = options as unknown as Record<string, unknown>;
          return stubApp(43207);
        },
        openBrowser: async () => {},
        output: () => {},
        signalSource: withSignal,
        writeSessionDescriptor: async () => ({ remove: async () => {} }),
      },
    );
    await driveToSigint(withRunning, withSignal, () => withConversation !== undefined);

    expect(withConversation?.agentToken).toEqual(expect.any(String));
    expect(withConversation?.conversationCapable).toBe(true);
    expect(typeof withConversation?.agentSession).toBe('function');

    const withoutSignal = new EventEmitter();
    let withoutConversation: Record<string, unknown> | undefined;
    const withoutRunning = runOrdinaryAction(
      { cwd: fixture.root },
      {
        isTTY: false,
        input: chunks(),
        readRequest: async () => AgentReviewRequestSchema.parse({
          kind: `${RENAME_MAP.kindPrefix}.review-request`,
          schemaVersion: 1,
          mode: 'files',
          files: { paths: ['tracked.txt'] },
        }),
        createStandaloneSessionApp: async (_scope, options) => {
          withoutConversation = options as unknown as Record<string, unknown>;
          return stubApp(43208);
        },
        openBrowser: async () => {},
        output: () => {},
        signalSource: withoutSignal,
      },
    );
    await driveToSigint(withoutRunning, withoutSignal, () => withoutConversation !== undefined);

    expect(withoutConversation?.agentToken).toBeUndefined();
    expect(withoutConversation?.conversationCapable).toBeUndefined();
    expect(withoutConversation?.agentSession).toBeUndefined();
  });

  it('mints the agent token and sessionId independently from the browser token and storage scope (D-03, D-09)', async () => {
    const signalSource = new EventEmitter();
    let sessionToken = '';
    let agentToken = '';
    let storageScope = '';
    let sessionId = '';
    const running = runOrdinaryAction(
      { cwd: '/repo' },
      {
        isTTY: false,
        input: chunks(),
        readRequest: async () => AgentReviewRequestSchema.parse(request({ conversation: true })),
        createRangeComparison: async () => comparison,
        createSessionApp: (_comparison, options) => {
          sessionToken = options.sessionToken;
          agentToken = (options as unknown as { agentToken: string }).agentToken;
          storageScope = options.attachedCompletion!.storageScope;
          const agentSession = (options as unknown as { agentSession: () => { sessionId: string } }).agentSession;
          sessionId = agentSession().sessionId;
          return stubApp(43209);
        },
        openBrowser: async () => {},
        output: () => {},
        signalSource,
        writeSessionDescriptor: async () => ({ remove: async () => {} }),
      },
    );
    await driveToSigint(running, signalSource, () => sessionId !== '');

    expect(agentToken).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(sessionToken).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(agentToken).not.toBe(sessionToken);
    expect(agentToken).not.toContain(sessionToken);
    expect(sessionToken).not.toContain(agentToken);
    expect(sessionId).toMatch(/^session_[0-9a-f]{32}$/u);
    expect(sessionId).not.toBe(storageScope);
    expect(sessionId).not.toBe(sessionToken);
    expect(sessionId).not.toBe(agentToken);
    expect(storageScope).toMatch(/^agent-[0-9a-f]{32}$/u);
  });

  it('agentSession accessor maps waiting to active and a cancelled coordinator to ended (D-13)', async () => {
    const signalSource = new EventEmitter();
    let agentSession: (() => { status: string }) | undefined;
    let coordinator: AttachedCompletionCoordinator | undefined;
    const running = runOrdinaryAction(
      { cwd: '/repo' },
      {
        isTTY: false,
        input: chunks(),
        readRequest: async () => AgentReviewRequestSchema.parse(request({ conversation: true })),
        createRangeComparison: async () => comparison,
        createSessionApp: (_comparison, options) => {
          agentSession = (options as unknown as { agentSession: () => { status: string } }).agentSession;
          coordinator = options.attachedCompletion!.coordinator;
          return stubApp(43210);
        },
        openBrowser: async () => {},
        output: () => {},
        signalSource,
        writeSessionDescriptor: async () => ({ remove: async () => {} }),
      },
    );
    await vi.waitFor(() => {
      expect(agentSession).toBeDefined();
    });
    if (agentSession === undefined || coordinator === undefined) {
      throw new Error('Expected agentSession wiring');
    }

    expect(agentSession().status).toBe('active');

    const neverResolves = Promise.withResolvers<{ kind: 'completed'; revision: number }>();
    void coordinator.finish(1, () => neverResolves.promise);
    expect(agentSession().status).toBe('finishing');

    coordinator.cancel();
    expect(agentSession().status).toBe('ended');

    signalSource.emit('SIGINT');
    await running;
  });

  it('agentSession accessor maps a completed coordinator to ended (D-13)', async () => {
    const signalSource = new EventEmitter();
    let agentSession: (() => { status: string }) | undefined;
    let coordinator: AttachedCompletionCoordinator | undefined;
    const running = runOrdinaryAction(
      { cwd: '/repo' },
      {
        isTTY: false,
        input: chunks(),
        readRequest: async () => AgentReviewRequestSchema.parse(request({ conversation: true })),
        createRangeComparison: async () => comparison,
        createSessionApp: (_comparison, options) => {
          agentSession = (options as unknown as { agentSession: () => { status: string } }).agentSession;
          coordinator = options.attachedCompletion!.coordinator;
          return stubApp(43211);
        },
        openBrowser: async () => {},
        output: () => {},
        signalSource,
        writeSessionDescriptor: async () => ({ remove: async () => {} }),
      },
    );
    await vi.waitFor(() => {
      expect(agentSession).toBeDefined();
    });
    if (agentSession === undefined || coordinator === undefined) {
      throw new Error('Expected agentSession wiring');
    }

    await coordinator.finish(1, async () => ({ kind: 'completed' as const, revision: 1 }));
    expect(agentSession().status).toBe('ended');

    coordinator.markResponseSettled();
    await running;
  });
});

describe('descriptor lifecycle (D-06, D-08)', () => {
  const comparison = {
    repositoryRoot: '/repo',
    objectFormat: 'sha1',
    base: { label: 'main', oid: '1'.repeat(40) },
    head: { label: 'feature', oid: '2'.repeat(40) },
    mergeBaseOid: '1'.repeat(40),
    changedFiles: [],
    hasCommittedChanges: false,
    range: {
      kind: 'revisions',
      requestedBase: 'main',
      requestedHead: 'feature',
      baseOid: '1'.repeat(40),
      headOid: '2'.repeat(40),
      pathspecs: ['src', ':!generated'],
      reviewKey: 'f'.repeat(64),
    },
  } satisfies PinnedComparison;

  function stubApp(port: number): SessionApp {
    return {
      listen: vi.fn(async () => {}),
      server: { address: () => ({ address: '127.0.0.1', port }) },
      bindSessionSecurity: vi.fn(),
      close: vi.fn(async () => {}),
    } as unknown as SessionApp;
  }

  it('writes a descriptor carrying the bound port, pid, sessionId, agentToken and mode (D-06)', async () => {
    const signalSource = new EventEmitter();
    let writtenRoot: string | undefined;
    let written: Record<string, unknown> | undefined;
    const running = runOrdinaryAction(
      { cwd: '/repo' },
      {
        isTTY: false,
        input: chunks(),
        readRequest: async () => AgentReviewRequestSchema.parse(request({ conversation: true })),
        createRangeComparison: async () => comparison,
        createSessionApp: () => stubApp(43301),
        openBrowser: async () => {},
        output: () => {},
        signalSource,
        writeSessionDescriptor: async (repositoryRoot, descriptor) => {
          writtenRoot = repositoryRoot;
          written = descriptor as unknown as Record<string, unknown>;
          return { remove: async () => {} };
        },
      },
    );
    await vi.waitFor(() => {
      expect(written).toBeDefined();
    });
    signalSource.emit('SIGINT');
    await running;

    expect(writtenRoot).toBe('/repo');
    expect(written?.schemaVersion).toBe(1);
    expect(written?.port).toBe(43301);
    expect(written?.pid).toBe(process.pid);
    expect(written?.mode).toBe('revisions');
    expect(typeof written?.sessionId).toBe('string');
    expect(typeof written?.agentToken).toBe('string');
    expect(typeof written?.startedAt).toBe('string');
  });

  it('removes the descriptor after Finish completes normally', async () => {
    const signalSource = new EventEmitter();
    let removed = false;
    let attached: AttachedCompletionOptions | undefined;
    const running = runOrdinaryAction(
      { cwd: '/repo' },
      {
        isTTY: false,
        input: chunks(),
        readRequest: async () => AgentReviewRequestSchema.parse(request({ conversation: true })),
        createRangeComparison: async () => comparison,
        createSessionApp: (_comparison, options) => {
          attached = options.attachedCompletion;
          return stubApp(43302);
        },
        openBrowser: async () => {},
        output: () => {},
        stdout: async () => {},
        signalSource,
        writeSessionDescriptor: async () => ({
          remove: async () => {
            removed = true;
          },
        }),
      },
    );
    await vi.waitFor(() => {
      expect(attached).toBeDefined();
    });
    if (attached === undefined) {
      throw new Error('Expected attached completion options');
    }
    const attachedCompletion = attached;
    const canonical = new TextEncoder().encode('{"schemaVersion":2}');
    await attachedCompletion.coordinator.finish(0, async () => {
      await attachedCompletion.deliver(canonical);
      return { kind: 'completed', revision: 0 };
    });
    attachedCompletion.coordinator.markResponseSettled();
    await running;

    expect(removed).toBe(true);
  });

  it('removes the descriptor when the coordinator is cancelled', async () => {
    let removed = false;
    let coordinator: AttachedCompletionCoordinator | undefined;
    const running = runOrdinaryAction(
      { cwd: '/repo' },
      {
        isTTY: false,
        input: chunks(),
        readRequest: async () => AgentReviewRequestSchema.parse(request({ conversation: true })),
        createRangeComparison: async () => comparison,
        createSessionApp: (_comparison, options) => {
          coordinator = options.attachedCompletion!.coordinator;
          return stubApp(43303);
        },
        openBrowser: async () => {},
        output: () => {},
        writeSessionDescriptor: async () => ({
          remove: async () => {
            removed = true;
          },
        }),
      },
    );
    await vi.waitFor(() => {
      expect(coordinator).toBeDefined();
    });
    coordinator?.cancel();
    await running;

    expect(removed).toBe(true);
  });

  it('removes the descriptor when SIGINT arrives', async () => {
    const signalSource = new EventEmitter();
    let removed = false;
    let ready = false;
    const running = runOrdinaryAction(
      { cwd: '/repo' },
      {
        isTTY: false,
        input: chunks(),
        readRequest: async () => AgentReviewRequestSchema.parse(request({ conversation: true })),
        createRangeComparison: async () => comparison,
        createSessionApp: () => {
          ready = true;
          return stubApp(43304);
        },
        openBrowser: async () => {},
        output: () => {},
        signalSource,
        writeSessionDescriptor: async () => ({
          remove: async () => {
            removed = true;
          },
        }),
      },
    );
    await vi.waitFor(() => {
      expect(ready).toBe(true);
    });
    signalSource.emit('SIGINT');
    await running;

    expect(removed).toBe(true);
  });

  it('removes the descriptor when the launch throws after the write completes', async () => {
    let removed = false;
    const running = runOrdinaryAction(
      { cwd: '/repo' },
      {
        isTTY: false,
        input: chunks(),
        readRequest: async () => AgentReviewRequestSchema.parse(request({ conversation: true })),
        createRangeComparison: async () => comparison,
        createSessionApp: () => stubApp(43305),
        openBrowser: async () => {
          throw new Error('browser launch failed');
        },
        output: () => {},
        writeSessionDescriptor: async () => ({
          remove: async () => {
            removed = true;
          },
        }),
      },
    );
    await running;

    expect(removed).toBe(true);
  });

  it('fails closed when the descriptor write is refused — exit 1, no URL and no browser launch', async () => {
    const stderr: string[] = [];
    const stdout: Uint8Array[] = [];
    const setExitStatus = vi.fn();
    let opened = false;

    await runOrdinaryAction(
      { cwd: '/repo' },
      {
        isTTY: false,
        input: chunks(),
        readRequest: async () => AgentReviewRequestSchema.parse(request({ conversation: true })),
        createRangeComparison: async () => comparison,
        createSessionApp: () => stubApp(43307),
        openBrowser: async () => {
          opened = true;
        },
        output: (message) => stderr.push(message),
        stdout: (value) => {
          stdout.push(value);
        },
        setExitStatus,
        writeSessionDescriptor: async () => {
          throw new SessionDescriptorError('Session descriptor directory is not a trusted directory.');
        },
      },
    );

    expect(setExitStatus).toHaveBeenCalledExactlyOnceWith(1);
    expect(stderr).toEqual(['Attached review could not be completed.']);
    expect(stdout).toEqual([]);
    expect(opened).toBe(false);
  });

  it('never calls the descriptor port for a non-conversation run', async () => {
    const signalSource = new EventEmitter();
    const port = vi.fn(async () => ({ remove: async () => {} }));
    let ready = false;
    const running = runOrdinaryAction(
      { cwd: '/repo' },
      {
        isTTY: false,
        input: chunks(),
        readRequest: async () => AgentReviewRequestSchema.parse(request()),
        createRangeComparison: async () => comparison,
        createSessionApp: () => {
          ready = true;
          return stubApp(43306);
        },
        openBrowser: async () => {},
        output: () => {},
        signalSource,
        writeSessionDescriptor: port,
      },
    );
    await vi.waitFor(() => {
      expect(ready).toBe(true);
    });
    signalSource.emit('SIGINT');
    await running;

    expect(port).not.toHaveBeenCalled();
  });
});

describe('session-id stderr line (D-05, D-10)', () => {
  const comparison = {
    repositoryRoot: '/repo',
    objectFormat: 'sha1',
    base: { label: 'main', oid: '1'.repeat(40) },
    head: { label: 'feature', oid: '2'.repeat(40) },
    mergeBaseOid: '1'.repeat(40),
    changedFiles: [],
    hasCommittedChanges: false,
    range: {
      kind: 'revisions',
      requestedBase: 'main',
      requestedHead: 'feature',
      baseOid: '1'.repeat(40),
      headOid: '2'.repeat(40),
      pathspecs: ['src', ':!generated'],
      reviewKey: 'f'.repeat(64),
    },
  } satisfies PinnedComparison;

  function stubApp(port: number): SessionApp {
    return {
      listen: vi.fn(async () => {}),
      server: { address: () => ({ address: '127.0.0.1', port }) },
      bindSessionSecurity: vi.fn(),
      close: vi.fn(async () => {}),
    } as unknown as SessionApp;
  }

  it('prints exactly one additional line naming the session id and the wait hint (D-10)', async () => {
    const events: string[] = [];
    const stdout: Uint8Array[] = [];
    let attached: AttachedCompletionOptions | undefined;
    let sessionId: string | undefined;
    const running = runOrdinaryAction(
      { cwd: '/repo' },
      {
        isTTY: false,
        input: chunks(),
        readRequest: async () => AgentReviewRequestSchema.parse(request({ conversation: true })),
        createRangeComparison: async () => comparison,
        createSessionApp: (_comparison, options) => {
          const agentSession = (options as unknown as { agentSession: () => { sessionId: string } }).agentSession;
          sessionId = agentSession().sessionId;
          attached = options.attachedCompletion;
          return stubApp(43307);
        },
        openBrowser: async () => {
          events.push('open');
        },
        output: (message) => {
          events.push(`stderr:${message}`);
        },
        stdout: async (bytes) => {
          events.push('stdout');
          stdout.push(bytes);
        },
        writeSessionDescriptor: async () => ({ remove: async () => {} }),
      },
    );
    void running.catch(() => {});

    await vi.waitFor(() => {
      expect(sessionId).toBeDefined();
    });
    if (attached === undefined) {
      throw new Error('Expected attached completion options');
    }
    const attachedCompletion = attached;
    const canonical = new TextEncoder().encode('{"schemaVersion":2}');
    await attachedCompletion.coordinator.finish(0, async () => {
      await attachedCompletion.deliver(canonical);
      return { kind: 'completed', revision: 0 };
    });
    attachedCompletion.coordinator.markResponseSettled();
    await running;

    expect(stdout).toEqual([canonical]);
    expect(events[0]).toMatch(/^stderr:http:\/\/127\.0\.0\.1:43307\/#token=[A-Za-z0-9_-]{43}$/u);
    expect(events[1]).toBe('stderr:Open the URL above if the browser did not open. Press Ctrl+C to stop.');
    expect(events[2]).toBe(`stderr:${RENAME_MAP.binCommand} wait --session ${sessionId}`);
    expect(events.slice(3)).toEqual(['open', 'stdout']);
  });

  it('never prints the agent token; the browser token appears only in the URL fragment (D-05)', async () => {
    const signalSource = new EventEmitter();
    const events: string[] = [];
    let sessionToken = '';
    let agentToken = '';
    const running = runOrdinaryAction(
      { cwd: '/repo' },
      {
        isTTY: false,
        input: chunks(),
        readRequest: async () => AgentReviewRequestSchema.parse(request({ conversation: true })),
        createRangeComparison: async () => comparison,
        createSessionApp: (_comparison, options) => {
          sessionToken = options.sessionToken;
          agentToken = (options as unknown as { agentToken: string }).agentToken;
          return stubApp(43308);
        },
        openBrowser: async () => {
          events.push('open');
        },
        output: (message) => {
          events.push(`stderr:${message}`);
        },
        signalSource,
        writeSessionDescriptor: async () => ({ remove: async () => {} }),
      },
    );
    await vi.waitFor(() => {
      expect(agentToken).not.toBe('');
    });
    signalSource.emit('SIGINT');
    await running;

    expect(events[0]).toContain(sessionToken);
    for (const event of events.slice(1)) {
      expect(event).not.toContain(sessionToken);
    }
    for (const event of events) {
      expect(event).not.toContain(agentToken);
    }
  });
});

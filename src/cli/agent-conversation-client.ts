import {
  AgentReplyResultSchema,
  AgentWaitResponseSchema,
  type AgentReplyResult,
  type AgentWaitResponse,
} from '../contracts/api.js';

// A dead server must never hang the caller past its own requested bound: the client aborts its
// own request `SLACK_MS` after the timeout it asked the route for, on top of whatever the route
// itself enforces (28-RESEARCH.md Pattern 7, Pitfall 2).
const SLACK_MS = 5_000;

// A reply is never held open like a wait: this is simply a generous bound so a dead server
// cannot hang the CLI command past the SLACK_MS added on top of it.
const REPLY_TIMEOUT_MS = 30_000;

export type AgentConversationClient = Readonly<{
  wait(input: Readonly<{ readonly after?: string; readonly timeoutSeconds: number }>): Promise<AgentWaitResponse>;
  reply(input: Readonly<{ readonly commentId: string; readonly replyId: string; readonly body: string }>): Promise<AgentReplyResult>;
  close(): void;
}>;

export type AgentConversationClientDescriptor = Readonly<{
  readonly port: number;
  readonly agentToken: string;
}>;

/**
 * A small authenticated client built from a resolved session descriptor: it composes the
 * loopback origin from the descriptor's port, sends the agent token as a bearer header and never
 * elsewhere, and bounds every call with `AbortSignal.any` over a process-lifetime controller and
 * a per-call timer. No server-side request timeout is added here — the Fastify factory leaves the
 * Node request timeout disabled on purpose, which is exactly what makes a 600 second hold legal.
 */
export function createAgentConversationClient(
  descriptor: AgentConversationClientDescriptor,
  options: Readonly<{ readonly fetch?: typeof fetch; readonly slackMs?: number }> = {},
): AgentConversationClient {
  const fetcher = options.fetch ?? globalThis.fetch;
  const slackMs = options.slackMs ?? SLACK_MS;
  const origin = `http://127.0.0.1:${descriptor.port}`;
  const lifetimeController = new AbortController();

  return Object.freeze({
    async wait(input) {
      const url = new URL('/api/agent/wait', origin);
      if (input.after !== undefined) url.searchParams.set('after', input.after);
      url.searchParams.set('timeout', String(input.timeoutSeconds));

      const requestController = new AbortController();
      const timer = setTimeout(() => requestController.abort(), input.timeoutSeconds * 1000 + slackMs);
      try {
        const signal = AbortSignal.any([lifetimeController.signal, requestController.signal]);
        const response = await fetcher(url, {
          headers: { authorization: `Bearer ${descriptor.agentToken}` },
          signal,
        });
        const body: unknown = await response.json();
        return AgentWaitResponseSchema.parse(body);
      } finally {
        clearTimeout(timer);
      }
    },
    async reply(input) {
      const url = new URL('/api/agent/reply', origin);
      const requestController = new AbortController();
      const timer = setTimeout(() => requestController.abort(), REPLY_TIMEOUT_MS + slackMs);
      try {
        const signal = AbortSignal.any([lifetimeController.signal, requestController.signal]);
        const response = await fetcher(url, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${descriptor.agentToken}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify(input),
          signal,
        });
        const body: unknown = await response.json();
        return AgentReplyResultSchema.parse(body);
      } finally {
        clearTimeout(timer);
      }
    },
    close() {
      lifetimeController.abort();
    },
  });
}

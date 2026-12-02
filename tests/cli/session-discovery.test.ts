import { afterEach, describe, expect, test } from 'vitest';

import { RENAME_MAP } from '../../src/domain/product-identity.js';
import { writeSessionDescriptor, type SessionDescriptor } from '../../src/server/session-descriptor.js';
import { resolveConversationSession } from '../../src/cli/session-discovery.js';
import { createGitFixture, type GitFixture } from '../helpers/git-fixture.js';

const fixtures: GitFixture[] = [];

async function makeFixture(): Promise<GitFixture> {
  const fixture = await createGitFixture();
  fixtures.push(fixture);
  return fixture;
}

afterEach(async () => {
  await Promise.all(fixtures.splice(0).map(async (fixture) => fixture.cleanup()));
});

function descriptorFor(sessionId: string, overrides: Partial<SessionDescriptor> = {}): SessionDescriptor {
  return {
    schemaVersion: 1,
    sessionId,
    port: 43127,
    agentToken: 'a'.repeat(43),
    pid: process.pid,
    startedAt: new Date().toISOString(),
    mode: 'revisions',
    ...overrides,
  };
}

const sessionEnvKey = `${RENAME_MAP.envPrefix}SESSION`;

describe('resolveConversationSession — resolution order (D-11)', () => {
  test('an explicit session id matching one of two live descriptors resolves that descriptor', async () => {
    const fixture = await makeFixture();
    const first = descriptorFor('session_first00000000000000000000000000');
    const second = descriptorFor('session_second0000000000000000000000000');
    await writeSessionDescriptor(fixture.root, first);
    await writeSessionDescriptor(fixture.root, second);

    const result = await resolveConversationSession({ cwd: fixture.root, sessionId: second.sessionId });

    expect(result).toMatchObject({ kind: 'resolved', descriptor: second });
  });

  test('an explicit session id wins over a conflicting environment variable', async () => {
    const fixture = await makeFixture();
    const first = descriptorFor('session_first00000000000000000000000000');
    const second = descriptorFor('session_second0000000000000000000000000');
    await writeSessionDescriptor(fixture.root, first);
    await writeSessionDescriptor(fixture.root, second);

    const result = await resolveConversationSession({
      cwd: fixture.root,
      sessionId: first.sessionId,
      env: { [sessionEnvKey]: second.sessionId },
    });

    expect(result).toMatchObject({ kind: 'resolved', descriptor: first });
  });

  test('the environment variable resolves when it is the only selector set', async () => {
    const fixture = await makeFixture();
    const first = descriptorFor('session_first00000000000000000000000000');
    const second = descriptorFor('session_second0000000000000000000000000');
    await writeSessionDescriptor(fixture.root, first);
    await writeSessionDescriptor(fixture.root, second);

    const result = await resolveConversationSession({
      cwd: fixture.root,
      env: { [sessionEnvKey]: second.sessionId },
    });

    expect(result).toMatchObject({ kind: 'resolved', descriptor: second });
  });

  test('the single live descriptor resolves with neither selector', async () => {
    const fixture = await makeFixture();
    const only = descriptorFor('session_only000000000000000000000000000');
    await writeSessionDescriptor(fixture.root, only);

    const result = await resolveConversationSession({ cwd: fixture.root, env: {} });

    expect(result).toMatchObject({ kind: 'resolved', descriptor: only });
  });

  test('zero live sessions resolve to "none"', async () => {
    const fixture = await makeFixture();

    const result = await resolveConversationSession({ cwd: fixture.root, env: {} });

    expect(result).toEqual({ kind: 'none' });
  });

  test('an explicit session id naming a session that is not live resolves to "none"', async () => {
    const fixture = await makeFixture();
    const only = descriptorFor('session_only000000000000000000000000000');
    await writeSessionDescriptor(fixture.root, only);

    const result = await resolveConversationSession({
      cwd: fixture.root,
      sessionId: 'session_doesnotexist00000000000000000000',
    });

    expect(result).toEqual({ kind: 'none' });
  });

  test('an environment value naming a session that is not live resolves to "none"', async () => {
    const fixture = await makeFixture();
    const only = descriptorFor('session_only000000000000000000000000000');
    await writeSessionDescriptor(fixture.root, only);

    const result = await resolveConversationSession({
      cwd: fixture.root,
      env: { [sessionEnvKey]: 'session_doesnotexist00000000000000000000' },
    });

    expect(result).toEqual({ kind: 'none' });
  });

  test('two live descriptors with no selector resolve to "ambiguous" listing id, mode, start time and pid for each, with no token', async () => {
    const fixture = await makeFixture();
    const first = descriptorFor('session_first00000000000000000000000000', { mode: 'revisions' });
    const second = descriptorFor('session_second0000000000000000000000000', { mode: 'patch' });
    await writeSessionDescriptor(fixture.root, first);
    await writeSessionDescriptor(fixture.root, second);

    const result = await resolveConversationSession({ cwd: fixture.root, env: {} });

    expect(result.kind).toBe('ambiguous');
    if (result.kind !== 'ambiguous') throw new Error('Expected an ambiguous result.');
    expect(result.sessions.map((entry) => entry.sessionId).sort()).toEqual(
      [first.sessionId, second.sessionId].sort(),
    );
    const firstSummary = result.sessions.find((entry) => entry.sessionId === first.sessionId);
    expect(firstSummary).toEqual({
      sessionId: first.sessionId,
      mode: first.mode,
      startedAt: first.startedAt,
      pid: first.pid,
    });
    const serialized = JSON.stringify(result.sessions);
    expect(serialized).not.toContain(first.agentToken);
    expect(serialized).not.toContain('port');
  });

  test('discovery from a nested subdirectory resolves the session written at the repository root', async () => {
    const fixture = await makeFixture();
    const only = descriptorFor('session_only000000000000000000000000000');
    await writeSessionDescriptor(fixture.root, only);

    const result = await resolveConversationSession({ cwd: fixture.nestedCwd, env: {} });

    expect(result).toMatchObject({ kind: 'resolved', descriptor: only });
  });

  test('a descriptor whose pid is dead is neither resolved nor listed, and is removed from disk', async () => {
    const fixture = await makeFixture();
    const live = descriptorFor('session_live000000000000000000000000000');
    const stale = descriptorFor('session_stale00000000000000000000000000', { pid: 999_999_999 });
    await writeSessionDescriptor(fixture.root, live);
    const stalePath = await writeSessionDescriptor(fixture.root, stale);

    const result = await resolveConversationSession({ cwd: fixture.root, env: {} });

    expect(result).toMatchObject({ kind: 'resolved', descriptor: live });
    await expect(import('node:fs/promises').then((fs) => fs.stat(stalePath))).rejects.toThrow();
  });
});

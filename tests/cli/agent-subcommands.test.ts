import { execFileSync, spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import { RENAME_MAP } from '../../src/domain/product-identity.js';

const executablePath = fileURLToPath(
  new URL(`../../dist/bin/${RENAME_MAP.binCommand}.mjs`, import.meta.url),
);

const NO_SESSION_MESSAGE = 'No live session found. Launch a review session first, or pass --session <id>.';
const NOT_A_WORKTREE_MESSAGE =
  `This directory is not inside a Git worktree. Run ${RENAME_MAP.displayName} from a Git worktree.`;

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { force: true, recursive: true });
});

function track(dir: string): string {
  dirs.push(dir);
  return dir;
}

function spawnBinary(
  args: readonly string[],
  options: Readonly<{ cwd: string; input?: string }>,
): SpawnSyncReturns<string> {
  return spawnSync(process.execPath, [executablePath, ...args], {
    cwd: options.cwd,
    encoding: 'utf8',
    timeout: 10_000,
    input: options.input ?? '',
  });
}

// A real repository whose working tree happens to contain a file literally named for the
// subcommand (D-17) — dispatch must still reach the subcommand, not the file.
function repositoryWithFileNamed(name: string): string {
  const root = track(mkdtempSync(join(tmpdir(), `${RENAME_MAP.slug}-agent-subcommand-collision-`)));
  execFileSync('git', ['init', '--quiet'], { cwd: root });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: root });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: root });
  writeFileSync(join(root, name), 'Not a CLI invocation, just a file sharing the subcommand name.\n');
  execFileSync('git', ['add', '-A'], { cwd: root });
  execFileSync('git', ['commit', '--quiet', '-m', 'init'], { cwd: root });
  return root;
}

// A non-repository directory containing the same file, used to prove the path-qualified form
// (`./wait`, `./reply`) reaches the standalone review path instead of the subcommand.
function nonRepositoryDirectoryWithFileNamed(name: string): string {
  const root = track(mkdtempSync(join(tmpdir(), `${RENAME_MAP.slug}-agent-subcommand-pathqualified-`)));
  writeFileSync(join(root, name), 'Not a CLI invocation, just a file sharing the subcommand name.\n');
  return root;
}

describe.each(['wait', 'reply'] as const)('%s subcommand dispatch and exit discipline (D-02, D-17)', (name) => {
  // `reply` requires a positional <thread> and reads its body from stdin before touching session
  // resolution; feeding both lets the no-session failure (shared by both subcommands) surface
  // identically regardless of which subcommand is under test.
  const bareArgs = name === 'wait' ? [name] : [name, 'comment_dispatch-proof'];
  const bareInput = name === 'wait' ? undefined : 'An answer the server never sees.';

  it('a bare name collides with a same-named repository file: the subcommand wins, not the file', () => {
    const cwd = repositoryWithFileNamed(name);
    const result = spawnBinary(bareArgs, { cwd, input: bareInput });

    expect(result.status).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr.trim()).toBe(NO_SESSION_MESSAGE);
  });

  it('the path-qualified form reaches the standalone review path instead, proving dispatch did not swallow it', () => {
    const cwd = nonRepositoryDirectoryWithFileNamed(name);
    const result = spawnBinary([`./${name}`], { cwd });

    expect(result.stderr.trim()).toBe(NOT_A_WORKTREE_MESSAGE);
    expect(result.stderr.trim()).not.toBe(NO_SESSION_MESSAGE);
    expect(result.status).not.toBe(2);
  });

  it('--help exits 0', () => {
    const cwd = track(mkdtempSync(join(tmpdir(), `${RENAME_MAP.slug}-agent-subcommand-help-`)));
    const result = spawnBinary([name, '--help'], { cwd });

    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
    expect(result.stdout).toContain(`Usage: ${RENAME_MAP.binCommand} ${name}`);
  });

  it('an unknown option exits 2 through the explicit exit override, not Commander\'s default', () => {
    const cwd = track(mkdtempSync(join(tmpdir(), `${RENAME_MAP.slug}-agent-subcommand-unknown-option-`)));
    const result = spawnBinary([...bareArgs, '--bogus'], { cwd, input: bareInput });

    expect(result.status).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr.trim()).toBe("error: unknown option '--bogus'");
  });
});

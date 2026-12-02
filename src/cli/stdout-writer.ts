/** Writes raw bytes to the process's stdout, resolving once the write has fully drained or
 * erroring, never silently. Shared by the attached-review delivery path and the agent `wait`
 * action — a clean cutover of `run.ts`'s original local copy, not a second writer. */
export function writeStdout(bytes: Uint8Array): Promise<void> {
  const { promise, reject, resolve } = Promise.withResolvers<void>();
  process.stdout.write(bytes, (error) => {
    if (error === undefined || error === null) {
      resolve();
      return;
    }
    reject(error);
  });
  return promise;
}

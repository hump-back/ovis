/** Runs `read` with git taking every repository for another account's: git's own switch for its tests, read by each git it starts. */
export async function asAnotherAccounts<T>(read: () => Promise<T>): Promise<T> {
  const name = "GIT_TEST_ASSUME_DIFFERENT_OWNER";
  const before = process.env[name];
  process.env[name] = "1";
  try { return await read(); } finally { if (before === undefined) delete process.env[name]; else process.env[name] = before; }
}

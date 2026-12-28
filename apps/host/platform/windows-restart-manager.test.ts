import { expect, it } from "bun:test";
import { FileBusyError, setFilePoolOptions } from "./file-pool.ts";
import { type RestartManagerApi, windowsFileUsers, windowsFileUsersAsync } from "./windows-restart-manager.ts";

it("answers null when a holder query fails", () => {
  const failing: RestartManagerApi = {
    symbols: {
      RmStartSession: (session: Buffer) => { session.writeUInt32LE(1, 0); return 0; },
      RmRegisterResources: () => 0,
      RmGetList: () => 29, // ERROR_WRITE_FAULT
      RmEndSession: () => 0,
    },
  };
  expect(windowsFileUsers(["B"], failing)).toBeNull();
});

it.each([0, 2])("asks once when the answer of %i users fits the room it was given", (users) => {
  let calls = 0;
  const api: RestartManagerApi = {
    symbols: {
      RmStartSession: () => 0,
      RmRegisterResources: () => 0,
      RmGetList: (_handle, needed, count, list) => {
        calls += 1;
        needed.writeUInt32LE(users, 0);
        if (count.readUInt32LE(0) < users) return 234;
        count.writeUInt32LE(users, 0);
        for (let at = 0; at < users; at++) list!.writeUInt32LE(4242 + at, 668 * at);
        return 0;
      },
      RmEndSession: () => 0,
    },
  };
  expect(windowsFileUsers(["a.lock"], api)?.map(({ pid }) => pid)).toEqual([4242, 4243].slice(0, users));
  expect(calls).toBe(1);
});

it("retries and reallocates when RmGetList returns ERROR_MORE_DATA (234) with growing needed", () => {
  let callIndex = 0;
  const mockApi: RestartManagerApi = {
    symbols: {
      RmStartSession: (session: Buffer) => {
        session.writeUInt32LE(1234, 0);
        return 0;
      },
      RmRegisterResources: () => 0,
      RmGetList: (_handle: number, needed: Buffer, count: Buffer, list: Buffer | null) => {
        callIndex += 1;
        if (callIndex === 1) {
          needed.writeUInt32LE(1, 0);
          return 234;
        }
        if (callIndex === 2) {
          needed.writeUInt32LE(2, 0);
          return 234;
        }
        if (callIndex === 3) {
          needed.writeUInt32LE(2, 0);
          count.writeUInt32LE(2, 0);
          if (list) {
            list.writeUInt32LE(4242, 0);
            list.writeUInt32LE(4243, 668);
          }
          return 0;
        }
        return 0;
      },
      RmEndSession: () => 0,
    },
  };

  const users = windowsFileUsers(["C:\\path\\presence\\test.lock"], mockApi);
  expect(users?.map(({ pid }) => pid)).toEqual([4242, 4243]);
  expect(callIndex).toBe(3);
});

it("asks on a file thread, and takes a thread that does not answer for no answer", async () => {
  const asked: unknown[] = [];
  setFilePoolOptions({ inline: (task) => { asked.push(task); return [{ pid: 7, started: 9n }]; } });
  try {
    expect(await windowsFileUsersAsync(["a.lock"])).toEqual([{ pid: 7, started: 9n }]);
    expect(await windowsFileUsersAsync([])).toEqual([]);
    expect(asked).toEqual([{ op: "windows-file-users", paths: ["a.lock"] }]);
    setFilePoolOptions({ inline: () => { throw new FileBusyError("every file thread is busy"); } });
    expect(await windowsFileUsersAsync(["a.lock"])).toBeNull();
  } finally { setFilePoolOptions(); }
});

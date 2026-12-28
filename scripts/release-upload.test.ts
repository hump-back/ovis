import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { withTempDir } from "../packages/protocol/fs-test-helpers.ts";
import { FakeRelease } from "./fake-release.test-helpers.ts";
import { sha256 } from "./release-assets.ts";
import { parseWorkflow, root, runScript, type Step, type Workflow } from "./shell-workflow-rules.ts";

// each test drives a workflow's step through many short runs of bash
setDefaultTimeout(60_000);
const dir = join(root, ".github/workflows");
const SHARED = readFileSync(join(root, "scripts/release-upload.sh"), "utf8");
const TAG = "v1.2.3";
const load = (file: string): Workflow => parseWorkflow(join(dir, file));
const step = (file: string, job: string, name: string): Step => load(file).jobs[job]!.steps!.find((candidate) => candidate.name === name)!;
/** `name() { … }` as `text` defines it, each time. */
const definitions = (text: string, name: string): string[] => [...text.matchAll(new RegExp(`^${name}\\(\\) \\{\\n[\\s\\S]*?^\\}$`, "gm"))].map((match) => match[0]);
const env = (release: FakeRelease, at: string, attempt = 1): Record<string, string> =>
  ({ PATH: `${release.bin(at)}:${dirname(process.execPath)}:${process.env["PATH"]}`, GH_TOKEN: "t", GH_REPO: "o/r", RELEASE_TAG: TAG, GITHUB_RUN_ATTEMPT: String(attempt) });

/** What the job before the upload hands it: the release's files as release_files lists them. */
async function seen(release: FakeRelease, at: string): Promise<string> {
  const { code, output } = await runScript(`${SHARED}\nrelease_files "$RELEASE_TAG"`, at, env(release, at));
  expect(code, output).toBe(0);
  return output.trimEnd();
}

const HOSTS = ["ovis-pty-sidecar-linux-x64", "ovis-pty-sidecar-linux-arm64", "ovis-pty-sidecar-darwin-universal"];
const each = (names: string[], bytes: (name: string) => string): Record<string, string> => Object.fromEntries(names.map((name) => [name, bytes(name)]));
const sums = (files: Record<string, string>): string => Object.entries(files).map(([name, bytes]) => `${sha256(Buffer.from(bytes))}  ${name}`).join("\n");

/** One upload to a published release: the step that makes it, the folder and files it takes, and the release as the check before saw it. */
interface Upload { step: Step; folder: string; files: Record<string, string>; before: Record<string, string>; env?: Record<string, string>; digests?: boolean }
const DOCS = ["ovis-server.json", "ovis-server.json.sig", "ovis-launcher-server.json", "ovis-launcher-server.json.sig"];
const hostSet = { ...each(HOSTS, (name) => `new ${name}`), "SHA256SUMS": "new sums", "ovis-pty-sidecar.json": "new manifest" };
const UPLOADS: Record<string, Upload> = {
  "release.yml's hosted shell": {
    step: step("release.yml", "shell-attach", "Attach the shell tarball and its SHA-256 to the release"), folder: "shell", before: { "ovis-server.json": "server" },
    files: { "dist-shell.tar.gz": "new shell", "dist-shell.tar.gz.sha256": "new sum" }, env: { EXPECTED_SHA256: sha256(Buffer.from("new shell")) },
  },
  "pty-sidecar-attach.yml's Rust PTY host": {
    step: step("pty-sidecar-attach.yml", "attach", "Attach the Rust PTY host to the release"), folder: "pty-sidecar-attach", before: { "ovis-pty-sidecar-linux-x64": "old host", SHA256SUMS: "old sums" },
    files: hostSet, env: { SUMS: sums(hostSet), RELEASE_DOCS: DOCS.map((name) => `absent  ${name}`).join("\n") },
  },
};

/** Runs `upload`'s step against a release as the check before saw it; `arrange` changes the release between that check and the step. */
async function run<T>(upload: Upload, arrange: (release: FakeRelease) => void, then: (at: { release: FakeRelease; code: number; output: string; again: () => Promise<{ code: number; output: string }> }) => T | Promise<T>): Promise<T> {
  return await withTempDir("rar-", async (at) => {
    const release = new FakeRelease(TAG, upload.before, upload.digests);
    try {
      mkdirSync(join(at, upload.folder));
      for (const [name, bytes] of Object.entries(upload.files)) writeFileSync(join(at, upload.folder, name), bytes);
      const RELEASE_FILES = await seen(release, at);
      release.requests = 0;
      release.calls.length = 0;
      arrange(release);
      const attempt = (number: number) => runScript(upload.step.run!, at, { ...env(release, at, number), RELEASE_FILES, ...upload.env });
      const first = await attempt(1);
      return await then({ release, ...first, again: () => { release.dies = Infinity; release.between = undefined; return attempt(2); } });
    } finally { release.stop(); }
  });
}
/** How many requests an undisturbed run of `upload` makes, so another run's change can be put before each. */
const requests = (upload: Upload): Promise<number> => run(upload, () => {}, ({ release, code, output }) => { expect(code, output).toBe(0); return release.requests; });
const range = (count: number): number[] => Array.from({ length: count }, (_, index) => index);

describe.each(Object.entries(UPLOADS))("%s", (_, upload) => {
  const all = { ...upload.before, ...upload.files };

  test("go up, and replace what the check before saw", async () => {
    await run(upload, () => {}, ({ release, code, output }) => {
      expect(code, output).toBe(0);
      expect(release.held()).toEqual(all);
    });
  });

  test("stop, with nothing uploaded, when one of them was added, replaced or removed since that check", async () => {
    await Promise.all(Object.keys(upload.files).flatMap((name) => {
      const added = run(upload, (release) => { release.put(name, "another run's"); }, ({ release, code, output }) => {
        expect(code).not.toBe(0);
        expect(output).toContain("::error::");
        expect(release.deleted).toEqual([]);
        expect(release.held()).toEqual({ ...upload.before, [name]: "another run's" });
      });
      if (!(name in upload.before)) return [added];
      return [added, run(upload, (release) => { release.assets.delete(name); }, ({ release, code, output }) => {
        expect(code).not.toBe(0);
        expect(output).toContain(`is: no ${name}`);
        expect(release.calls.filter((call) => call.startsWith("release upload") && call.includes(name))).toEqual([]);
      })];
    }));
  });

  test("never take down a file another run puts there, whenever it does", async () => {
    const names = Object.keys(upload.files);
    const count = await requests(upload);
    await Promise.all(range(count).flatMap((at) => [names[0]!, names.at(-1)!].map((name) => run(upload, (release) => {
      release.between = (request) => { if (request === at) release.put(name, "another run's"); };
    }, ({ release }) => {
      expect(release.held()[name], `${name} at request ${at}: ${release.calls.join(" | ")}`).toBe("another run's");
    }))));
  });

  test("are finished by a rerun of the job, wherever it stopped", async () => {
    const count = await requests(upload);
    await Promise.all(range(count).map((at) => run(upload, (release) => { release.dies = at; }, async ({ release, code, again }) => {
      expect(code).not.toBe(0);
      const { code: rerun, output } = await again();
      expect(rerun, `stopped at request ${at}: ${output}`).toBe(0);
      expect(release.held()).toEqual(all);
    })));
  });

  test("are not finished by a rerun over another run's file", async () => {
    const name = Object.keys(upload.files).at(-1)!;
    const count = await requests(upload);
    await Promise.all(range(count).map((at) => run(upload, (release) => { release.dies = at; }, async ({ release, again }) => {
      release.put(name, "another run's");
      expect((await again()).code).not.toBe(0);
      expect(release.held()[name]).toBe("another run's");
    })));
  });

  test("are finished by a rerun where GitHub names no digest, by the bytes, and never over another run's file", async () => {
    const plain = { ...upload, digests: false };
    const name = Object.keys(upload.files).at(-1)!;
    const count = await requests(plain);
    await Promise.all(range(count).flatMap((at) => [false, true].map((replaced) => run(plain, (release) => { release.dies = at; }, async ({ release, again }) => {
      const whole = Object.entries(release.held()).filter(([file, bytes]) => upload.files[file] === bytes).map(([file]) => release.assets.get(file)!.id);
      if (replaced) release.put(name, "another run's");
      const { code: rerun, output } = await again();
      expect(rerun === 0, `stopped at request ${at}: ${output}`).toBe(!replaced);
      if (replaced) expect(release.held()[name]).toBe("another run's");
      else {
        expect(release.held()).toEqual(all);
        expect(release.deleted.filter(({ id }) => whole.includes(id))).toEqual([]);
      }
    }))));
  });

  test("stop when a file GitHub names no digest for cannot be read, also in a step without pipefail", async () => {
    const name = Object.keys(upload.files)[0]!;
    const plain = { ...upload, digests: false, before: { ...upload.before, [name]: "old" }, step: { ...upload.step, run: `set +o pipefail\n${upload.step.run!}` } };
    await run(plain, (release) => {
      release.between = () => { if (release.calls.at(-1)!.includes("application/octet-stream")) release.dies = 0; };
    }, ({ release, code, output }) => {
      expect(code).not.toBe(0);
      expect(output).toContain(`could not read ${TAG}'s ${name}`);
      expect(release.held()).toEqual(plain.before);
    });
  });

  test("stop when the release cannot be read", async () => {
    await run(upload, (release) => { release.dies = 0; }, ({ release, code }) => {
      expect(code).not.toBe(0);
      expect(release.held()).toEqual(upload.before);
    });
  });
});

describe("the check before the upload", () => {
  test("lists a release as GitHub answers for it", async () => {
    await withTempDir("rar-", async (at) => {
      const recorded = JSON.parse(readFileSync(join(root, "scripts/fixtures/release-v0.5.19.json"), "utf8")) as { assets: { id: number; name: string; size: number; digest: string; state: "uploaded" }[] };
      const release = new FakeRelease(TAG);
      try {
        for (const { name, ...asset } of recorded.assets) release.put(name, "", asset);
        // from before GitHub kept digests (cli/cli v2.0.0 answers so), and an upload that was cut off
        release.put("old.txt", "", { id: 43165783, size: 1376, digest: null });
        release.put("cut.txt", "", { id: 7, digest: null, state: "starter" });
        const lines = (await seen(release, at)).split("\n");
        expect(lines).toHaveLength(recorded.assets.length + 2);
        expect(lines).toContain("dist-shell.tar.gz 919274717 31380782 sha256:92009ed9cda6cc787cb8c26df5330b330915a2d1d0d45ad40c01c39480a6ef26");
        expect(lines.slice(-2)).toEqual(["old.txt 43165783 1376 no-digest", "cut.txt 7 0 unfinished"]);
      } finally { release.stop(); }
    });
  });

  test("reaches the PTY host's upload through a read-only job's output", () => {
    const { jobs, permissions } = load("pty-sidecar-attach.yml");
    expect(jobs["prepare"]!.outputs?.["release_files"]).toBe("${{ steps.stage.outputs.files }}");
    expect(jobs["prepare"]!.steps!.some((candidate) => candidate.id === "stage")).toBe(true);
    expect(jobs["prepare"]!.permissions ?? permissions).toEqual({ contents: "read" });
    expect(jobs["attach"]!.steps!.at(-1)!.env?.["RELEASE_FILES"]).toBe("${{ needs.prepare.outputs.release_files }}");
  });
});

test("an upload cut off by a job that stopped is not another run's, but only for a rerun", async () => {
  const upload = UPLOADS["release.yml's hosted shell"]!;
  await run(upload, (release) => { release.put("dist-shell.tar.gz", "", { state: "starter", digest: null }); }, async ({ release, code, again }) => {
    expect(code).not.toBe(0);
    expect((await again()).code).toBe(0);
    expect(release.held()).toEqual({ ...upload.before, ...upload.files });
  });
});

describe.each([["names their digests", true], ["names no digest", false]] as const)("the signing documents the PTY host was checked against, where GitHub %s", (_, digests) => {
  const host = UPLOADS["pty-sidecar-attach.yml's Rust PTY host"]!;
  const docs = each(DOCS, (name) => `signed ${name}`);
  const signed: Upload = { ...host, digests, before: { ...host.before, ...docs }, env: { ...host.env, RELEASE_DOCS: sums(docs) } };
  const reads = (calls: string[]): boolean => calls.some((call) => call.includes("/releases/tags/"));

  test("stop the upload when one changed before the last time the release is read", async () => {
    const count = await requests(signed);
    const changes: [string, Upload, (release: FakeRelease, name: string) => void][] = [
      ["replaced", signed, (release, name) => { release.put(name, "another run's"); }],
      ["removed", signed, (release, name) => { release.assets.delete(name); }],
      ["added", { ...host, digests }, (release, name) => { release.put(name, "another run's"); }],
    ];
    const seenBefore = await Promise.all(changes.flatMap(([what, upload, change]) => DOCS.flatMap((name) => range(count).map((at) => {
      let calls = Infinity;
      return run(upload, (release) => {
        release.between = (request) => { if (request === at) { calls = release.calls.length - 1; change(release, name); } };
      }, ({ release, code, output }) => {
        if (!reads(release.calls.slice(calls))) return false;
        expect(code, `${name} ${what} at request ${at}: ${release.calls.join(" | ")}`).not.toBe(0);
        expect(output).toContain(name);
        expect(release.deleted).toEqual([]);
        expect(release.calls.filter((call) => call.startsWith("release upload"))).toEqual([]);
        return true;
      });
    }))));
    expect(seenBefore).toContain(true);
  });

  test("do not stop it when one was put there again with the same bytes", async () => {
    await run(signed, (release) => { for (const [name, bytes] of Object.entries(docs)) release.put(name, bytes); }, ({ release, code, output }) => {
      expect(code, output).toBe(0);
      expect(release.held()).toEqual({ ...signed.before, ...signed.files });
    });
  });
});

describe("every workflow", () => {
  const scripts = readdirSync(dir).filter((name) => name.endsWith(".yml")).sort().flatMap((file) =>
    Object.entries(load(file).jobs).flatMap(([job, { steps }]) => (steps ?? []).flatMap((candidate) => (candidate.run ? [{ at: `${file} ${job}`, run: candidate.run }] : []))));
  const without = (run: string): string => ["release_files", "release_upload"].reduce((text, name) => text.replace(definitions(SHARED, name)[0]!, ""), run);

  test("that uses the shared functions holds them as scripts/release-upload.sh has them", () => {
    const holders: Record<string, string[]> = {};
    for (const name of ["release_files", "release_upload"]) {
      const [shared] = definitions(SHARED, name);
      expect(shared).toBeDefined();
      const calls = new RegExp(`(?:^|[\\s(])${name} "`, "m");
      for (const { at, run } of scripts.filter(({ run: text }) => calls.test(text) && !text.includes(". scripts/release-upload.sh"))) {
        expect([at, definitions(run, name)]).toEqual([at, [shared!]]);
        (holders[name] ??= []).push(at);
      }
    }
    const attach = ["pty-sidecar-attach.yml attach", "release.yml shell-attach"];
    expect(holders["release_upload"]).toEqual(attach);
    expect(holders["release_files"]!.sort()).toEqual([...attach, "pty-sidecar-attach.yml prepare"].sort());
  });

  test("uploads to a published release through them alone, but the beta prereleases, which replace their files on purpose", () => {
    expect([...new Set(scripts.filter(({ run }) => /\bgh release upload\b|--clobber\b/.test(without(run))).map(({ at }) => at))])
      .toEqual(["beta.yml host-publish", "beta.yml android-publish"]);
    expect(without(SHARED).replace(/^#.*$/gm, "")).not.toContain("gh ");
  });
});

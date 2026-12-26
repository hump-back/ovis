import { describe, expect, it } from "bun:test";
import { OPENCODE_LAST_SEEN_SOURCE } from "../protocol/opencode-session.ts";
import { paneAgent, paneSession, reportedStatus, titleStatus } from "./agent-identity.ts";
import { isHermesForeground } from "../../apps/host/agents/hermes/hermes-process.ts";
import { earlierHermesLauncher, hermesLauncherArgv, hermesRelaunchedArgv } from "../../apps/host/fixtures/hermes-installed-launcher.ts";

describe("which agent a pane runs", () => {
  it("takes the app the program reported, in herdr's names", () => {
    expect(paneAgent({ reported: "codex" }, "linux")).toBe("codex");
    expect(paneAgent({ reported: "claude-code" }, "linux")).toBe("claude");
    expect(paneAgent({ reported: "antigravity" }, "linux")).toBe("agy");
    expect(paneAgent({ reported: "qwen-code", foreground: ["qwen-payg"] }, "linux")).toBe("qwen");
    // Grok Build 1.0.67 reports itself as `grok-build` (old-desktop, 2026-11-08)
    expect(paneAgent({ reported: "grok-build" }, "linux")).toBe("grok");
  });

  it("prefers the report to the process in front", () => {
    expect(paneAgent({ reported: "claude-code", foreground: ["/usr/bin/letta"] }, "linux")).toBe("claude");
  });

  it("names an agent that reports nothing from its process in front", () => {
    // Letta Code 0.34.44 as npm installs it: node running the bin script (hc's foreground, old-desktop 2026-11-08)
    expect(paneAgent({ foreground: ["node", "/home/u/.npm-global/lib/node_modules/.bin/letta", "--backend", "local"] }, "linux")).toBe("letta");
    expect(paneAgent({ foreground: ["/home/u/.local/bin/hermes", "chat"] }, "macos")).toBe("hermes");
    expect(paneAgent({ foreground: ["C:\\Users\\u\\AppData\\Roaming\\npm\\letta.cmd"] }, "windows")).toBe("letta");
    expect(paneAgent({ foreground: ["bun", "/opt/x/node_modules/.bin/dsh-tui"] }, "linux")).toBe("dsh-tui");
    expect(paneAgent({ foreground: ["node", "--enable-source-maps", "--no-warnings", "/home/u/.bin/letta", "--backend", "local"] }, "linux")).toBe("letta");
    expect(paneAgent({ foreground: ["python3", "-u", "/home/u/.local/bin/hermes"] }, "linux")).toBe("hermes");
    expect(paneAgent({ foreground: ["C:\\Program Files\\Claude\\Claude.EXE"] }, "windows")).toBe("claude");
  });

  it("recognizes the official Hermes Python launcher, not arbitrary inline code (#4572)", () => {
    const [program, isolate, inline, source] = hermesLauncherArgv;
    const python = [program, isolate, inline];
    expect(paneAgent({ foreground: [...hermesLauncherArgv, "chat"] }, "linux")).toBe("hermes");
    expect(paneAgent({ foreground: [...python, earlierHermesLauncher, "chat"] }, "macos")).toBe("hermes");
    expect(paneAgent({ foreground: [...hermesLauncherArgv, "--run-module", "other"] }, "linux")).toBeNull();
    expect(paneAgent({ foreground: [...hermesLauncherArgv, "--print-runtime-command"] }, "linux")).toBeNull();
    expect(paneAgent({ foreground: [...python, "from hermes_cli.main import main; main()"] }, "linux")).toBeNull();
    expect(paneAgent({ foreground: ["node", "-I", "-c", source] }, "linux")).toBeNull();
  });

  it("names Hermes as it goes on after an update, and no other code run that way (#7040)", () => {
    const script = "/home/u/.hermes/hermes-agent/venv/bin/hermes";
    for (const argv of [hermesRelaunchedArgv(), hermesRelaunchedArgv(["chat"]), hermesRelaunchedArgv(["-q", "it's"]), hermesRelaunchedArgv([], { marked: false }),
      hermesRelaunchedArgv([], { script }), hermesRelaunchedArgv(["chat"], { script, marked: false })]) {
      expect([argv.at(-1)!.slice(0, 160), paneAgent({ foreground: argv }, "linux")]).toEqual([argv.at(-1)!.slice(0, 160), "hermes"]);
      expect(paneAgent({ foreground: argv }, "macos")).toBe("hermes");
    }
    const [python, , , , code] = hermesRelaunchedArgv();
    const byScript = hermesRelaunchedArgv([], { script }).at(-1)!;
    for (const argv of [
      hermesRelaunchedArgv(["--run-module", "http.server"]),
      hermesRelaunchedArgv([], { script: "/home/u/bin/forge" }),
      [python!, "-I", "-c", code!],
      [python!, "-I", "-I", "-c", `${code!}; print(1)`],
      [python!, "-I", "-I", "-c", code!.replace("sys._hermes_relaunched = True", "sys.exit(0)")],
      [python!, "-I", "-I", "-c", code!.replace("hermes_cli.main", "unrelated.main")],
      [python!, "-I", "-c", `${byScript}; print(1)`],
      [python!, "-I", "-c", byScript.replace("run_name='__main__'", "run_name='probe'")],
      ["/bin/bash", "-I", "-I", "-c", code!],
    ]) {
      expect([argv.at(-1)!.slice(-160), paneAgent({ foreground: argv }, "linux")]).toEqual([argv.at(-1)!.slice(-160), null]);
    }
  });

  // what `repr` makes of a word Hermes was started with, as real 1.0.7 wrote it: any character Python does not print is escaped
  it("names Hermes going on with a word Python writes in escapes (#7040)", () => {
    const relaunched = (word: string) => hermesRelaunchedArgv(["chat", "WORD"]).map((part) => part.replace("'WORD'", () => word));
    for (const word of [String.raw`'버그\u3000수정'`, String.raw`'family 👨\u200d👩\u200d👧'`, String.raw`'a\xa0b'`, String.raw`'one\rtwo'`, String.raw`'\x0c\x1b[0m'`,
      String.raw`'\U000e0067'`, String.raw`'\U0010ffff'`, String.raw`'caf\udce9'`, String.raw`'it\'s "fine"\n\tok'`]) {
      expect([word, paneAgent({ foreground: relaunched(word) }, "linux")]).toEqual([word, "hermes"]);
    }
    // nothing `repr` writes: a character it prints or has a shorter escape for, one there is none of, no escape at all
    for (const word of [String.raw`'\x41'`, String.raw`'\x20'`, String.raw`'\x0a'`, String.raw`'\u0041'`, String.raw`'\U00000041'`, String.raw`'\q'`, String.raw`'\x1'`, String.raw`'\xA0'`, String.raw`'\u30'`, String.raw`'\U00110000'`, String.raw`'\N{SPACE}'`, String.raw`'\101'`, String.raw`'\'`, "'a\nb'", "WORD"]) {
      expect([word, paneAgent({ foreground: relaunched(word) }, "linux")]).toEqual([word, null]);
    }
    const word = String.raw`'\x2d\x2drun-module'`;
    expect(paneAgent({ foreground: hermesRelaunchedArgv(["WORD", "http.server"]).map((part) => part.replace("'WORD'", () => word)) }, "linux")).toBeNull();
    const script = "/home/u/v\u3000/bin/hermes";
    const written = hermesRelaunchedArgv([], { script }).map((part) => part.replaceAll("\u3000", String.raw`\u3000`));
    expect(paneAgent({ foreground: written }, "linux")).toBe("hermes");
    expect(paneAgent({ foreground: written.map((part) => part.replace(String.raw`\u3000`, String.raw`\u3001`)) }, "linux")).toBeNull();
  });

  // Hermes writes its script twice: as it was started, and whole (venv_sync.py `Path(argv[0]).absolute()`)
  it("names Hermes going on from its entry script only where both places name the same one (#7040)", () => {
    const script = "/home/u/v/bin/hermes";
    const started = (word: string, runs = script) => {
      const argv = hermesRelaunchedArgv(["chat"], { script: runs });
      return [...argv.slice(0, -1), argv.at(-1)!.replace(`sys.argv = ['${runs}'`, `sys.argv = ['${word}'`)];
    };
    for (const word of [script, "hermes", "./hermes", "bin/hermes", "v/./bin//hermes", "/home/u/v//bin/hermes"]) {
      expect([word, paneAgent({ foreground: started(word) }, "linux")]).toEqual([word, "hermes"]);
    }
    expect(paneAgent({ foreground: started("../v/bin/hermes", "/home/u/x/../v/bin/hermes") }, "linux")).toBe("hermes");
    for (const word of ["x", "-c", "/tmp/hermes", "other/hermes", "ermes", "/bin/hermes", ""]) {
      expect([word, paneAgent({ foreground: started(word) }, "linux")]).toEqual([word, null]);
    }
  });

  it("names Hermes's entry script under any Python and behind Python's own options, as Chat's check before a send does (#7040)", () => {
    const script = "/home/u/v/bin/hermes";
    for (const words of [["/home/u/v/bin/python3.14", script], ["python3.9", script, "chat"], ["python3", "-X", "utf8", script], ["python3", "-W", "ignore", script],
      ["python3", "-u", script], ["python3", "-uX", "dev", script], ["python3", "--", script]]) {
      expect([words, paneAgent({ foreground: words }, "linux"), isHermesForeground({ argv: words })]).toEqual([words, "hermes", true]);
      expect(paneAgent({ foreground: words }, "macos")).toBe("hermes");
    }
    for (const words of [["C:\\v\\Scripts\\python3.14.exe", "C:\\v\\Scripts\\hermes"], ["C:\\v\\python.exe", "-X", "utf8", "C:\\v\\Hermes.exe"]]) {
      expect([words, paneAgent({ foreground: words }, "windows"), isHermesForeground({ argv: words })]).toEqual([words, "hermes", true]);
    }
    for (const words of [["python3.14", "-m", "http.server", script], ["python3.14", "-c", "print(1)", script], ["python3", "-uc", "print(1)", script], ["python3", "-X", script, "/v/other.py"],
      ["python3.14", "/v/other.py", script], ["python3.14", "--unknown", script], ["python3", "--unknown", script], ["python3.14", "/v/hermes.py"], ["python3.14", "/v/nothermes"], ["python3.14"], ["pythonic", script]]) {
      expect([words, paneAgent({ foreground: words }, "linux"), isHermesForeground({ argv: words })]).toEqual([words, null, false]);
    }
  });

  it("does not name a Python diagnostic that exits before the Hermes launcher code", () => {
    const [program, isolate, inline, source] = hermesLauncherArgv;
    const diagnostic = source.replace("import os, re, sys\n", "import os, re, sys\nif '--check-python' in sys.argv:\n    print(sys.version)\n    sys.exit(0)\n");
    expect(paneAgent({ foreground: [program, isolate, inline, diagnostic, "--check-python"] }, "linux")).toBeNull();
    const afterInsert = source.replace(
      "sys.path.insert(0, '/home/u/.hermes/hermes-agent')\n",
      "sys.path.insert(0, '/home/u/.hermes/hermes-agent')\nif '--check-python' in sys.argv:\n    print(sys.version)\n    sys.exit(0)\n",
    );
    expect(paneAgent({ foreground: [program, isolate, inline, afterInsert, "--check-python"] }, "linux")).toBeNull();
  });

  // herdr 43b36b6 (detect/mod.rs `hermes_installer_agent_name`): structural match survives launcher recovery edits
  it("matches newer Hermes installer variants structurally while rejecting tampered sources", () => {
    const [program, isolate, inline, source] = hermesLauncherArgv;
    const python = [program, isolate, inline];
    const adapted = source
      .replace("/home/u/.hermes/hermes-agent", "/opt/another install/hermes-agent")
      .replace(
        "import contextlib, hashlib, io, pathlib, shutil, subprocess",
        "import contextlib, hashlib, io, pathlib, shutil, subprocess, warnings",
      )
      .replace("sys._hermes_pin_default_home = True", "sys._hermes_pin_default_home = True\n_new_helper()");
    expect(paneAgent({ foreground: [...python, adapted, "--resume", "session-id"] }, "macos")).toBe("hermes");

    const topLevelBootstrap = adapted.replace("    import hermes_bootstrap", "import hermes_bootstrap");
    expect(paneAgent({ foreground: [...python, topLevelBootstrap] }, "linux")).toBe("hermes");

    const movedEarlier = earlierHermesLauncher.replaceAll("/home/u/.hermes/hermes-agent", "/opt/hermes-agent");
    expect(paneAgent({ foreground: [...python, movedEarlier, "--profile", "p"] }, "linux")).toBe("hermes");

    for (const rejected of [
      "print('hermes_cli.main')",
      `'''${source}'''`,
      source.split("\n").map((line) => `# ${line}`).join("\n"),
      source.replace("from hermes_cli.main import main", "from unrelated.main import main"),
      source.replace("sys.exit(main())", "sys.exit(0)"),
      source.replace("import hermes_bootstrap", "import unrelated_bootstrap"),
      source.replace("/home/u/.hermes/hermes-agent", "/home/u/has\\escape"),
      source.replace("/home/u/.hermes/hermes-agent", "/home/u/has'quote"),
      source.replace("/home/u/.hermes/hermes-agent", "relative/hermes-agent"),
      earlierHermesLauncher.replace("/home/u/.hermes/hermes-agent", "/opt/mismatched"),
    ]) {
      expect(paneAgent({ foreground: [...python, rejected] }, "linux")).toBeNull();
    }
    expect(paneAgent({ foreground: [program, "-m", inline, source] }, "linux")).toBeNull();
    expect(paneAgent({ foreground: [...python, adapted, "--run-module", "m"] }, "linux")).toBeNull();
    expect(paneAgent({ foreground: [...python, adapted, "--print-runtime-command"] }, "linux")).toBeNull();
  });

  it("names nothing a platform would decide when it is unknown, and no shim off Windows", () => {
    expect([["claude"], ["node", "/home/u/.bin/letta"], ["C:\\Users\\u\\letta.cmd"], ["C:\\Program Files\\Claude\\Claude.EXE"]].map((foreground) => paneAgent({ foreground }, null)))
      .toEqual(["claude", "letta", null, null]);
    expect(paneAgent({ foreground: ["/mnt/c/Users/u/letta.cmd"] }, "posix")).toBeNull();
  });

  // a backslash is part of a POSIX file name: only Windows reads it as a separator (#3319 review)
  it("splits a name at a backslash only where the platform does", () => {
    expect((["posix", "linux", "macos"] as const).map((platform) => paneAgent({ foreground: ["/home/u/a\\claude"] }, platform))).toEqual([null, null, null]);
    // Windows reads the same word as a folder `a` holding Claude
    expect(paneAgent({ foreground: ["/home/u/a\\claude"] }, "windows")).toBe("claude");
    expect(paneAgent({ foreground: ["/home/u/a\\claude"] }, null)).toBeNull();
  });

  // hc tells a terminal's own pid and the pid in front of it, never a process start (#3319 review)
  it("names a terminal from its start only while that same process is still in front", () => {
    expect(paneAgent({ foregroundPid: 7, launcher: { argv: ["node", "/home/u/.bin/letta"], pid: 7 } }, "linux")).toBe("letta");
    expect(paneAgent({ foreground: [], foregroundPid: 7, launcher: { argv: ["C:\\Users\\u\\letta.cmd"], pid: 7 } }, "windows")).toBe("letta");
    // a foreground the runtime names wins, even as the same pid: a claude start that exec()ed bash is bash now
    expect(paneAgent({ foreground: ["bash"], foregroundPid: 7, launcher: { argv: ["claude"], pid: 7 } }, "linux")).toBeNull();
    expect(paneAgent({ foreground: ["cmd.exe"], foregroundPid: 7, launcher: { argv: ["C:\\Users\\u\\letta.cmd"], pid: 7 } }, "windows")).toBeNull();
    expect(paneAgent({ launcher: { argv: ["claude"], pid: 7 }, foreground: ["codex"], foregroundPid: 9 }, "linux")).toBe("codex");
    expect(paneAgent({ launcher: { argv: ["claude"], pid: 7 }, foreground: ["bash"], foregroundPid: 9 }, "linux")).toBeNull();
    for (const facts of [
      { launcher: { argv: ["claude"], pid: 7 } },
      { launcher: { argv: ["claude"], pid: 7 }, foreground: null, foregroundPid: null },
      { launcher: { argv: ["claude"] }, foregroundPid: 7 },
    ]) expect(paneAgent(facts, "linux")).toBeNull();
    expect(paneAgent({ launcher: { argv: ["bash"], pid: 7 }, foregroundPid: 7 }, "linux")).toBeNull();
  });

  it("names none for a shell, an unknown program, or a program merely given an agent's name", () => {
    for (const foreground of [["bash"], ["-zsh"], ["vim", "letta"], ["sh", "-c", "letta"], ["node", "/srv/app/server.js"], ["python3", "-m", "letta"], ["node", "-e", "letta"], ["node", "--", "-letta"], ["node", "/srv/project/pi.js"], ["bun", "letta.ts"], ["/opt/x/letta.cmd"], []]) {
      expect(paneAgent({ foreground }, "linux")).toBeNull();
    }
    expect(paneAgent({}, "linux")).toBeNull();
    expect(paneAgent({ reported: "", foreground: null }, "linux")).toBeNull();
  });

  it("takes OpenCode's session as the one it named that alone carries the terminal's title", () => {
    expect(paneSession("opencode", { named: ["ses_a", "ses_b"], titled: ["ses_b"] })).toEqual({ agent: "opencode", source: "herdr:opencode", kind: "id", value: "ses_b" });
    expect(paneSession("opencode", { named: ["ses_a", "ses_b"], titled: ["ses_a", "ses_b"] })).toBeNull();
    expect(paneSession("opencode", { named: ["ses_a"], titled: ["ses_c"] })).toBeNull();
    expect(paneSession("opencode", { named: ["ses_a"] })).toBeNull();
    expect(paneSession("claude", { named: ["ses_a"], titled: ["ses_a"] })).toBeNull();
    // under the plain "OpenCode" title: the newest named top-level session, while it has no title of its own, and only as
    // the one last seen there, at work or at rest (a record names the family shown); nobody while several records name
    // sessions (#5423)
    const shown = (untitled: [string, boolean][]) => untitled.map(([id, flag]) => ({ id, untitled: flag }));
    const both = shown([["ses_a", true], ["ses_b", true]]);
    const lastSeen = { agent: "opencode", source: OPENCODE_LAST_SEEN_SOURCE, kind: "id", value: "ses_b" };
    expect(paneSession("opencode", { named: ["ses_a", "ses_b"], roots: both, pending: ["ses_b"] })).toEqual(lastSeen);
    expect(paneSession("opencode", { named: ["ses_a", "ses_b"], roots: both })).toEqual(lastSeen);
    expect(paneSession("opencode", { named: ["ses_a", "ses_b"], roots: both, pending: ["ses_a", "ses_b"] })).toBeNull();
    expect(paneSession("opencode", { named: ["ses_a", "ses_b"], roots: shown([["ses_a", true], ["ses_b", false]]) })).toBeNull();
    expect(paneSession("opencode", { named: ["ses_a"], roots: [] })).toBeNull();
    expect(paneSession("claude", { named: ["ses_a"], roots: shown([["ses_a", true]]) })).toBeNull();
  });

  it("reads a reported status in herdr's words, an error or an unknown word as none", () => {
    expect(["working", "blocked", "idle", "done", "error", "thinking", "", null, undefined].map(reportedStatus))
      .toEqual(["working", "blocked", "idle", "done", "unknown", "unknown", "unknown", "unknown", "unknown"]);
  });

  // letta-code 0.34.44's own titles on old-desktop, 2026-11-08: a spinner frame while a turn runs
  it("reads Letta's spinner title as work and its plain title as rest, and no other agent's title", () => {
    expect(["⠋ Tutor", "⠹ Tutor", "Tutor", "", null].map((title) => titleStatus("letta", title))).toEqual(["working", "working", "idle", null, null]);
    expect(titleStatus("claude", "⠋ Claude Code")).toBeNull();
    // while a tool call waits for the user's approval (standard permission mode), the title says so, blinking
    expect(titleStatus("letta", "[ . ] Action Required | Tutor")).toBe("blocked");
    expect(titleStatus("letta", "[ ! ] Action Required | Tutor")).toBe("blocked");
  });

  it("does not take a binary whose name proves nothing on that platform", () => {
    // Windows' own command prompt
    expect(paneAgent({ foreground: ["C:\\Windows\\System32\\cmd.exe"] }, "windows")).toBeNull();
  });
});

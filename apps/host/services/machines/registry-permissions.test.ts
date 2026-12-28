import { afterEach, describe, expect, it } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { shellQuote } from "../access/machine-security.ts";
import type { BridgeDescriptor } from "./bridge.ts";
import { homeUnsafe, MACOS_ACL, posixBridgesChecked, POSIX_REGISTRATIONS, refuseUnsafe, registryUnsafe, toolMissing } from "./registry-checks.ts";

const homes: string[] = [];
afterEach(async () => {
  for (const home of homes.splice(0)) {
    try { chmodSync(join(home, ".ovis"), 0o700); } catch {}
    // a macOS case puts deny entries on its home, as macOS does on real ones: they go before the folder can
    if (process.platform === "darwin") await Bun.$`chmod -R -N ${home}`.nothrow().quiet();
    rmSync(home, { recursive: true, force: true });
  }
});

const registration: BridgeDescriptor = { port: 31020, pid: 4242, socket_path: "/home/u/.config/herdr/herdr.sock" };

/** a PC's home with one bridge registration, as a bridge writes it: the home 0700, ~/.ovis and its bridges folder 0700, the file 0600 */
function pc() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "ovis-registry-")));
  homes.push(home);
  chmodSync(home, 0o700);
  const ovis = join(home, ".ovis"), bridges = join(ovis, "bridges");
  mkdirSync(bridges, { recursive: true, mode: 0o700 });
  chmodSync(ovis, 0o700);
  chmodSync(bridges, 0o700);
  const file = join(bridges, "a1.json");
  writeFileSync(file, JSON.stringify(registration), { mode: 0o600 });
  return { home, ovis, bridges, file };
}

/** the lines the PC's sh prints for `script`, the account's home being `home` and its PATH `path` */
const sh = (script: string, home: string, path = process.env["PATH"]!): string[] => {
  const { stdout, stderr, exitCode } = Bun.spawnSync(["/bin/sh", "-c", script], { env: { ...process.env, HOME: home, PATH: path } });
  const lines = stdout.toString().split("\n");
  // a script that broke off says neither a registration nor a refusal: never an empty registry
  if (exitCode !== 0 && !lines.some((line) => line.startsWith("UNSAFE ") || line.startsWith("HOMEUNSAFE "))) throw new Error(`the script exited ${exitCode}: ${stderr.toString()}`);
  return lines;
};
/** the registrations the read of ~/.ovis/bridges sends, or its refusal */
async function read(home: string, path?: string): Promise<unknown[] | string> {
  const lines = sh(POSIX_REGISTRATIONS, home, path);
  try { refuseUnsafe(lines); } catch (error) { return (error as Error).message; }
  return lines.filter((line) => line.startsWith("BODY ")).map((line) => JSON.parse(Buffer.from(line.split(" ")[2]!, "base64").toString("utf8")));
}

/** a PATH whose first folder holds commands that stand in for the PC's own, each given as its shell script */
function shims(home: string, commands: Record<string, string>): string {
  const dir = join(home, "shims");
  mkdirSync(dir, { recursive: true });
  for (const [name, script] of Object.entries(commands)) writeFileSync(join(dir, name), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  return `${dir}:${process.env["PATH"]}`;
}
/** a PATH that is one folder of links to this PC's own `commands`, but `missing` */
function without(home: string, missing: readonly string[], commands: readonly string[]): string {
  const bin = join(home, "bin");
  mkdirSync(bin);
  for (const command of commands) if (!missing.includes(command)) symlinkSync(Bun.which(command)!, join(bin, command));
  return bin;
}
/** `stat` that answers `answer` for the open registration (Linux names it /dev/fd/3, macOS reads it from stdin) and stats everything else for real */
const fdStat = (answer: string) => `last=; for a in "$@"; do last=$a; done; case "$last" in /dev/fd/3|%*) echo "${answer}"; exit 0;; esac; exec /usr/bin/stat "$@"`;

describe.skipIf(process.platform === "win32")("reading a PC's bridge registrations from ~/.ovis/bridges under one strict rule", () => {
  it("reads a registration whose home, folders and file are the account's own and writable by it alone", async () => {
    const { home } = pc();
    expect(await read(home)).toEqual([registration]);
  });

  it("refuses, naming the path, a registration file or folder another account could write", async () => {
    const group = pc();
    chmodSync(group.file, 0o620);
    expect(await read(group.home)).toBe(registryUnsafe(group.file));
    const world = pc();
    chmodSync(world.bridges, 0o707);
    expect(await read(world.home)).toBe(registryUnsafe(world.bridges));
    const ovis = pc();
    chmodSync(ovis.ovis, 0o770);
    expect(await read(ovis.home)).toBe(registryUnsafe(ovis.ovis));
  });

  it("refuses a home folder another account could change, with the advice to fix it", async () => {
    const shared = pc();
    chmodSync(shared.home, 0o770);
    expect(await read(shared.home)).toBe(homeUnsafe(shared.home));
  });

  it.skipIf(process.getuid?.() === 0)("refuses a home folder that is not the account's own", async () => {
    const { home } = pc();
    // the account as another uid sees it: the home is neither its own nor root's
    expect(await read(home, shims(home, { id: `if [ "$1" = "-u" ]; then echo 4242; else exec /usr/bin/id "$@"; fi` }))).toBe(homeUnsafe(home, "owner"));
  });

  it("refuses a home folder whose owner and mode it cannot read, saying that and no more", async () => {
    const { home } = pc();
    expect(await read(home, shims(home, { stat: "echo '  File: something else'" }))).toBe(homeUnsafe(home, "unread"));
  });

  it("advises chmod g-w,o-w only where the mode is the reason", () => {
    const advised = (["mode", "owner", "acl", "unread"] as const).map((why) => homeUnsafe("/home/u", why).includes("chmod g-w,o-w ~"));
    expect(advised).toEqual([true, false, false, false]);
  });

  it("refuses a link anywhere below the home folder: the registration, the bridges folder, ~/.ovis", async () => {
    const file = pc();
    writeFileSync(join(file.home, "elsewhere.json"), JSON.stringify(registration), { mode: 0o600 });
    rmSync(file.file);
    symlinkSync(join(file.home, "elsewhere.json"), file.file);
    expect(await read(file.home)).toBe(registryUnsafe(file.file));
    const bridges = pc();
    mkdirSync(join(bridges.home, "moved"), { mode: 0o700 });
    rmSync(bridges.bridges, { recursive: true });
    symlinkSync(join(bridges.home, "moved"), bridges.bridges);
    expect(await read(bridges.home)).toBe(registryUnsafe(bridges.bridges));
    const ovis = pc();
    rmSync(ovis.ovis, { recursive: true });
    mkdirSync(join(ovis.home, "ovis-moved", "bridges"), { recursive: true, mode: 0o700 });
    symlinkSync(join(ovis.home, "ovis-moved"), ovis.ovis);
    expect(await read(ovis.home)).toBe(registryUnsafe(ovis.ovis));
  });

  it("refuses a home folder that is itself a link, naming it", async () => {
    const { home } = pc();
    const link = `${home}-link`;
    symlinkSync(home, link);
    homes.push(link);
    expect(await read(link)).toBe(registryUnsafe(link));
  });

  it.skipIf(process.getuid?.() === 0)("refuses a bridges folder whose listing cannot be read, never taking it for empty", async () => {
    const { home, bridges } = pc();
    chmodSync(bridges, 0o300);
    try { expect(await read(home)).toBe(registryUnsafe(bridges)); } finally { chmodSync(bridges, 0o700); }
  });

  it("sends one byte past 16 KiB of a registration at most, which tells the reader it is too big", async () => {
    const { home, file } = pc();
    writeFileSync(file, "x".repeat(20 * 1024), { mode: 0o600 });
    const body = sh(POSIX_REGISTRATIONS, home).find((line) => line.startsWith(`BODY ${file} `))!;
    expect(Buffer.from(body.split(" ")[2]!, "base64")).toHaveLength(16 * 1024 + 1);
  });

  it("takes a readable, empty bridges folder for an empty registry", async () => {
    const { home, file } = pc();
    rmSync(file);
    expect(await read(home)).toEqual([]);
  });

  it("takes a ~/.ovis or bridges folder that is confirmed missing for an empty registry", async () => {
    const none = pc();
    rmSync(none.ovis, { recursive: true });
    expect(await read(none.home)).toEqual([]);
    const empty = pc();
    rmSync(empty.bridges, { recursive: true });
    expect(await read(empty.home)).toEqual([]);
  });

  it.skipIf(process.getuid?.() === 0)("refuses a bridges folder it cannot check, never taking it for missing", async () => {
    const hidden = pc();
    rmSync(hidden.bridges, { recursive: true });
    chmodSync(hidden.ovis, 0o000);
    expect(await read(hidden.home)).toBe(registryUnsafe(hidden.bridges));
  });

  it("refuses a registration whose open file cannot be read as a file, or is not the one its path names", async () => {
    const empty = pc();
    expect(await read(empty.home, shims(empty.home, { stat: fdStat("") }))).toBe(registryUnsafe(empty.file));
    const swapped = pc();
    const uid = (await Bun.$`id -u`.text()).trim();
    expect(await read(swapped.home, shims(swapped.home, { stat: fdStat(`1:1 600 ${uid}`) }))).toBe(registryUnsafe(swapped.file));
  });

  /** the PC's awk, reading `mounts` where the check reads /proc/self/mountinfo */
  function mounted(home: string, mounts: string): string {
    const table = join(home, "mountinfo");
    writeFileSync(table, mounts);
    return shims(home, { awk: `for a in "$@"; do shift; test "$a" != /proc/self/mountinfo || a=${shellQuote(table)}; set -- "$@" "$a"; done\nexec ${Bun.which("awk")} "$@"` });
  }
  /** a PC whose home folder is a mount of its own, of `type`, as the kernel lists it */
  const mount = (home: string, type: string) => mounted(home, `22 1 8:1 / / rw,relatime shared:1 - ext4 /dev/sda1 rw\n37 22 0:46 / ${home} rw,relatime shared:3 - ${type} server:/export rw,vers=4.0,sec=sys\n`);

  describe.skipIf(process.platform !== "linux")("on a network drive, whose access lists the mode does not show (#7569)", () => {
    it.each(["nfs4", "nfs", "cifs", "fuse.sshfs", "9p", "lustre", "ceph"])("reads a registration in a 755 home folder of the account's own on %s", async (type) => {
      const { home } = pc();
      chmodSync(home, 0o755);
      expect(await read(home, mount(home, type))).toEqual([registration]);
    });

    it("keeps every refusal the owner and the mode give on NFSv4", async () => {
      const shared = pc();
      chmodSync(shared.home, 0o775);
      expect(await read(shared.home, mount(shared.home, "nfs4"))).toBe(homeUnsafe(shared.home));
      const file = pc();
      chmodSync(file.file, 0o606);
      expect(await read(file.home, mount(file.home, "nfs4"))).toBe(registryUnsafe(file.file));
      const linked = pc();
      rmSync(linked.bridges, { recursive: true });
      symlinkSync(linked.home, linked.bridges);
      expect(await read(linked.home, mount(linked.home, "nfs4"))).toBe(registryUnsafe(linked.bridges));
    });

    it("reads it where the mount cannot be told: no mount point holds the path, or awk is missing", async () => {
      const outside = pc();
      expect(await read(outside.home, mounted(outside.home, "36 22 0:45 / /srv rw - xfs /dev/sdb1 rw\n"))).toEqual([registration]);
      const { home } = pc();
      expect(await read(home, without(home, ["awk"], ["id", "stat", "ls", "grep", "uname", "cut", "head", "base64", "tr"]))).toEqual([registration]);
    });
  });

  it.skipIf(process.platform !== "darwin")("refuses a path whose ls -led fails, whatever it printed", async () => {
    const { home } = pc();
    // ls prints a clean listing, then fails
    const shimmed = shims(home, { ls: 'case "$1" in -led) /bin/ls "$@"; exit 1;; *) exec /bin/ls "$@";; esac' });
    expect(await read(home, shimmed)).toBe(homeUnsafe(home, "unread"));
  });

  it.skipIf(process.platform !== "darwin")("refuses an ACL entry that allows another account anything, and nothing else on macOS", async () => {
    const allowed = pc();
    await Bun.$`chmod +a ${"group:everyone allow write"} ${allowed.file}`;
    expect(await read(allowed.home)).toBe(registryUnsafe(allowed.file));
    // a deny entry grants nothing: macOS puts one on every home folder
    const denied = pc();
    await Bun.$`chmod +a ${"group:everyone deny delete"} ${denied.home}`;
    await Bun.$`chmod +a ${"group:everyone deny delete"} ${denied.bridges}`;
    expect(await read(denied.home)).toEqual([registration]);
    // reading alone, or the owner's own rights, change nothing others could use
    const readable = pc();
    await Bun.$`chmod +a ${"group:everyone allow read"} ${readable.file}`;
    await Bun.$`chmod +a ${`user:${(await Bun.$`id -un`.text()).trim()} allow write,append`} ${readable.file}`;
    expect(await read(readable.home)).toEqual([registration]);
    // on the home folder, with the command that removes the list
    const home = pc();
    await Bun.$`chmod +a ${"group:everyone allow add_file"} ${home.home}`;
    expect(await read(home.home)).toBe(homeUnsafe(home.home, "acl"));
    // following the advice of each reason ends its refusal
    for (const [why, prepare, advice] of [["mode", ["775"], ["g-w,o-w"]], ["acl", ["+a", "group:everyone allow add_file"], ["-N"]], ["acl", ["+ai", "group:everyone allow delete_child"], ["-N"]]] as const) {
      const told = pc();
      await Bun.$`chmod ${prepare} ${told.home}`;
      expect(await read(told.home)).toBe(homeUnsafe(told.home, why));
      expect(homeUnsafe(told.home, why)).toContain(`Run chmod ${advice[0]} ~ on that PC`);
      await Bun.$`chmod ${advice} ${told.home}`;
      expect(await read(told.home)).toEqual([registration]);
    }
    // an inheritable allow on the bridges folder is refused there
    const inheriting = pc();
    await Bun.$`chmod +a ${"group:everyone allow add_file,file_inherit,directory_inherit"} ${inheriting.bridges}`;
    expect(await read(inheriting.home)).toBe(registryUnsafe(inheriting.bridges));
    // an @ is extended attributes, not rights
    const tagged = pc();
    await Bun.$`xattr -w sh.ovis.test 1 ${tagged.file}`;
    expect(await read(tagged.home)).toEqual([registration]);
  });
});

describe.skipIf(process.platform === "win32")("making ~/.ovis/bridges the account's own before a registration is written there (#6427)", () => {
  /** the writer's check of the folders in `home`: ready, or its refusal; the account's PATH lacks `missing`, where given */
  function check(home: string, missing?: readonly string[]): string {
    const lines = sh(posixBridgesChecked(process.platform), home, missing && without(home, missing, ["id", "stat", "awk", "ls", "mkdir", "base64"]));
    try { refuseUnsafe(lines); } catch (error) { return (error as Error).message; }
    return lines.some((line) => line.startsWith("READY ")) ? "ready" : "no answer";
  }

  it("refuses a bridges folder that is a link, and writes nothing through it", () => {
    const { home, bridges } = pc();
    const elsewhere = join(home, "elsewhere");
    mkdirSync(elsewhere, { mode: 0o700 });
    rmSync(bridges, { recursive: true });
    symlinkSync(elsewhere, bridges);
    expect(check(home)).toBe(registryUnsafe(bridges));
    expect(readdirSync(elsewhere)).toEqual([]);
  });

  it("refuses a bridges folder another account could write, and writes nothing in it", () => {
    const { home, bridges, file } = pc();
    rmSync(file);
    chmodSync(bridges, 0o770);
    expect(check(home)).toBe(registryUnsafe(bridges));
    expect(readdirSync(bridges)).toEqual([]);
  });

  it("makes a missing ~/.ovis and bridges folder the account's own", () => {
    const { home, ovis, bridges } = pc();
    rmSync(ovis, { recursive: true });
    expect(check(home)).toBe("ready");
    expect([statSync(ovis).mode & 0o777, statSync(bridges).mode & 0o777]).toEqual([0o700, 0o700]);
  });

  it("says which command the account's PATH lacks, never that its home folder is unsafe (#7044)", () => {
    const { home } = pc();
    expect(check(home, ["stat"])).toBe(toolMissing("stat"));
  });

  it("keeps a home folder others could change as the refusal when only a command its check does not run is missing", () => {
    const { home } = pc();
    chmodSync(home, 0o770);
    expect(check(home, ["base64"])).toBe(homeUnsafe(home));
  });

  it("names, of the commands missing, only those its check runs", () => {
    const { home } = pc();
    chmodSync(home, 0o770);
    expect(check(home, ["base64", "stat"])).toBe(toolMissing("stat"));
  });

  it("keeps a ~/.ovis that is a link as the refusal when mkdir is missing, refused before any mkdir runs", () => {
    const { home, ovis } = pc();
    rmSync(ovis, { recursive: true });
    mkdirSync(join(home, "ovis-moved", "bridges"), { recursive: true, mode: 0o700 });
    symlinkSync(join(home, "ovis-moved"), ovis);
    expect(check(home, ["mkdir"])).toBe(registryUnsafe(ovis));
  });
});

describe.skipIf(process.platform === "win32")("a macOS ACL, read from ls -led as macOS prints it", () => {
  // each listing as ls -led printed it on a Mac (macOS 27.0.1), owner ea
  const listings: [string, string, "safe" | "acl" | "unread"][] = [
    ["a home folder, with the deny entry macOS puts on every one", "drwxr-x---+ 83 ea  staff  2656 Dec 11 09:48 /Users/ea\n 0: group:everyone deny delete", "safe"],
    ["no ACL", "-rw-------  1 ea  staff  0 Dec 11 22:40 a1.json", "safe"],
    ["extended attributes alone", "-rw-r--r--@ 1 ea  wheel  0 Dec 11 22:40 xattr_only", "safe"],
    ["a deny entry and an allow of reading alone", "-rw-r--r--+ 1 ea  wheel  0 Dec 11 22:40 multi\n 0: group:everyone deny delete\n 1: group:everyone allow read", "safe"],
    ["the owner's own allow", "-rw-r--r--+ 1 ea  wheel  0 Dec 11 22:40 owner_write\n 0: user:ea allow write,append", "safe"],
    ["an allow of writing to everyone", "-rw-r--r--+ 1 ea  wheel  0 Dec 11 22:40 everyone_write\n 0: group:everyone allow write", "acl"],
    ["an allow of deleting, changing permissions and the owner to a group", "-rw-r--r--+ 1 ea  wheel  0 Dec 11 22:40 staff_delete\n 0: group:staff allow delete,writesecurity,chown", "acl"],
    ["a folder's inheritable allow of adding and deleting entries", "drwxr-xr-x+ 2 ea  wheel  64 Dec 11 22:40 inherit_dir\n 0: group:everyone allow add_file,delete_child,file_inherit,directory_inherit", "acl"],
    ["an inherited allow of writing", "-rw-r--r--+ 1 ea  wheel  0 Dec 11 22:40 inherit_dir/child\n 0: group:everyone inherited allow write", "acl"],
    ["an allow flagged limit_inherit", "drwxr-xr-x+ 2 ea  wheel  64 Dec 11 22:40 limit_dir\n 0: group:everyone allow add_file,file_inherit,limit_inherit", "acl"],
    ["an allow flagged only_inherit", "drwxr-xr-x+ 2 ea  wheel  64 Dec 11 22:40 only_dir\n 0: group:everyone allow add_file,file_inherit,only_inherit", "acl"],
    ["a refused entry among safe ones", "-rw-r--r--+ 1 ea  wheel  0 Dec 11 22:40 multi\n 0: group:everyone deny delete\n 1: group:everyone allow read\n 2: group:staff allow append", "acl"],
    // ls prints an account that is gone, or one its directory does not name now, by its ID alone (macOS 26.7.3)
    ["an allow of adding to an account that is gone", "drwxr-xr-x+ 2 ea  wheel  64 Dec 11 22:40 gone\n 0: AAAABBBB-CCCC-DDDD-EEEE-FFFF00001234 allow add_file", "acl"],
    ["an inherited allow of deleting to an account that is gone", "drwxr-xr-x+ 2 ea  wheel  64 Dec 11 22:40 gone\n 0: AAAABBBB-CCCC-DDDD-EEEE-FFFF00001234 inherited allow delete_child", "acl"],
    ["an allow of listing to an account that is gone", "drwxr-xr-x+ 2 ea  wheel  64 Dec 11 22:40 gone\n 0: AAAABBBB-CCCC-DDDD-EEEE-FFFF00001234 allow list", "safe"],
    ["an allow of adding to a directory's group, spaces in its name", "drwxr-xr-x+ 2 ea  wheel  64 Dec 11 22:40 shared\n 0: group:CORP\\domain admins inherited allow list,add_file", "acl"],
    ["an allow of listing to a directory's group, spaces in its name", "drwxr-xr-x+ 2 ea  wheel  64 Dec 11 22:40 shared\n 0: group:CORP\\domain admins allow list", "safe"],
    ["an allow of writing to a group whose name reads like an entry of reading", "drwxr-xr-x+ 2 ea  wheel  64 Dec 11 22:40 odd\n 0: group:a allow read allow add_file", "acl"],
    ["an allow of writing to an account whose name only starts as the owner's", "drwxr-xr-x+ 2 ea  wheel  64 Dec 11 22:40 odd\n 0: user:ea two allow add_file", "acl"],
    ["the owner's own inherited allow", "drwxr-xr-x+ 2 ea  wheel  64 Dec 11 22:40 own\n 0: user:ea inherited allow add_file", "safe"],
    ["an entry for nobody at all", "drwxr-xr-x+ 2 ea  wheel  64 Dec 11 22:40 odd\n 0: group: allow add_file", "unread"],
    ["a line that is not an entry", "-rw-r--r--+ 1 ea  wheel  0 Dec 11 22:40 odd\n 0: something unexpected here", "unread"],
    ["no listing at all (ls failed)", "", "unread"],
    ["an allow of a right macOS does not name", "-rw-r--r--+ 1 ea  wheel  0 Dec 11 22:40 odd\n 0: group:everyone allow frobnicate", "unread"],
    ["a deny of a right macOS does not name", "-rw-r--r--+ 1 ea  wheel  0 Dec 11 22:40 odd\n 0: group:everyone deny frobnicate", "unread"],
    ["an allow of reading, listing, searching and executing to everyone", "drwxr-xr-x+ 2 ea  wheel  64 Dec 11 22:40 dir\n 0: group:everyone allow list,search,read,execute,readattr,readextattr,readsecurity", "safe"],
    ["an allow of writing beside a line that is not an entry", "-rw-r--r--+ 1 ea  wheel  0 Dec 11 22:40 odd\n 0: group:everyone allow write\n 1: something unexpected here", "unread"],
    ["a first line that is not one ls -l prints", "something else entirely\n 0: group:everyone deny delete", "unread"],
  ];
  for (const [name, listing, verdict] of listings) it(`takes ${name} for ${verdict}`, async () => {
    const judged = await Bun.$`awk ${MACOS_ACL} < ${new Response(listing ? `${listing}\n` : "")}`.nothrow().quiet();
    expect(judged.exitCode === 0 ? "safe" : judged.exitCode === 3 ? "acl" : "unread").toBe(verdict);
  });

  /** the read of a home on a PC that answers as a Mac, whose `ls -led` prints `entries` under the home's own line */
  async function mac(entries: string, others: Record<string, string> = {}) {
    const { home } = pc();
    const stat = process.platform === "darwin" ? {} : { stat: `exec /usr/bin/stat -c '%d:%i %a %u' "$3"` };
    const ls = `case "$1" in -led) printf '%s\\n' 'drwx------+ 9 ea  staff  288 Dec 11 09:48 home' ${shellQuote(entries)};; *) exec /bin/ls "$@";; esac`;
    const answer = await read(home, shims(home, { uname: "echo Darwin", ls, ...stat, ...others }));
    return (["mode", "owner", "acl", "unread"] as const).find((why) => answer === homeUnsafe(home, why)) ?? answer;
  }

  it("advises removing the home folder's list only when it was seen to let another account change it", async () => {
    expect(await mac(" 0: group:everyone deny delete\n 1: group:staff allow add_file")).toBe("acl");
    // regression (fails before, #6512): told as an owner and mode Ovis could not read, with a command that shows both are fine
    expect(await mac(" 0: AAAABBBB-CCCC-DDDD-EEEE-FFFF00001234 allow add_file")).toBe("acl");
    expect(await mac(" 0: group:CORP\\domain admins allow add_file")).toBe("acl");
    // regression (fails before): each of these was told as a list that lets others in, with the command that removes it
    expect(await mac(" 0: group:everyone deny frobnicate")).toBe("unread");
    expect(await mac(" 0: something unexpected here")).toBe("unread");
    expect(await mac(" 0: group:everyone deny delete", { awk: "exit 2" })).toBe("unread");
  });
});

describe("the reason a PC gives for refusing its home folder", () => {
  // the phones' RegistryCheck tests hold the same answers to the same reasons
  const answers: [string, string, "mode" | "owner" | "acl"][] = [
    ["the one right after the refusal, whatever else names one", "HOMEWHY acl\nHOMEUNSAFE /home/u\nHOMEWHY owner\nHOMEWHY mode", "owner"],
    ["none where another line stands between", "HOMEUNSAFE /home/u\nlauncher=plugin\nHOMEWHY acl", "mode"],
    ["none where the one right after is not known", "HOMEUNSAFE /home/u\nHOMEWHY other\nHOMEWHY acl", "mode"],
    ["none where it stands before the refusal alone", "HOMEWHY acl\nHOMEUNSAFE /home/u", "mode"],
  ];
  for (const [name, answer, why] of answers) it(`takes ${name}`, () => {
    expect(() => refuseUnsafe(answer.split("\n"))).toThrow(homeUnsafe("/home/u", why));
  });
});

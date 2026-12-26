/**
 * The check of the folders a bridge registers in (~/.ovis/bridges, bridge.ts): made before anything is written there, and
 * by the phone apps' own SSH before they read a registration there, whose copy of the read is POSIX_REGISTRATIONS.
 */
import { psQuote } from "../../platform/powershell.ts";

/**
 * What the check of a home folder failed on (ovis_ok): group or world write, not this account's or root's, a
 * macOS access list seen to let others change it, or an owner, a mode or a macOS access list that could not be read.
 */
export const HOME_REFUSALS = ["mode", "owner", "acl", "unread"] as const;
export type HomeRefusal = typeof HOME_REFUSALS[number];
/**
 * The home folder above ~/.ovis/bridges that another account could change, or that could not be checked: nothing under it
 * is trusted. Each reason has the advice that ends it (#7569).
 */
export function homeUnsafe(path: string, why: HomeRefusal = "mode"): string {
  switch (why) {
    case "mode": return `This PC's home folder ${path} can be changed by other accounts, so Ovis did not trust it. Run chmod g-w,o-w ~ on that PC, then try again.`;
    case "owner": return `This PC's home folder ${path} belongs to another account, so Ovis did not trust it. Sign in as the account that owns it, or have its owner corrected, then try again.`;
    case "acl": return `This PC's home folder ${path} has an access list that lets other accounts change it, so Ovis did not trust it. Run chmod -N ~ on that PC to remove the list, then try again.`;
    case "unread": return `Ovis could not read the owner and permissions of this PC's home folder ${path}, so it did not trust it. Check that ls -ld ~ works on that PC, then try again.`;
  }
}
export class HomeUnsafe extends Error {
  constructor(path: string, why?: HomeRefusal) { super(homeUnsafe(path, why)); }
}
export class RegistryUnsafe extends Error {
  constructor(path: string) { super(registryUnsafe(path)); }
}
export const registryUnsafe = (path: string): string => `This PC's bridge registration at ${path} is a link, or other users could change it, so Ovis did not trust it. Fix the permissions on ${path}: owned by you, not writable by group or others, and not a link.`;
/**
 * A command the check of those folders runs that the PC's shell could not find (posixTools): the check
 * could not judge them, so nothing there was trusted. Told as that, never as a folder others could change (#7044).
 */
export const toolMissing = (commands: string): string => `Ovis could not check this PC's home folder and ~/.ovis/bridges, so it did not trust them: ${commands} cannot be found on that PC. Install ${commands} there, then try again.`;
export class ToolMissing extends Error {
  constructor(commands: readonly string[]) { super(toolMissing(commands.join(", "))); }
}

/**
 * Whether a macOS `ls -led` listing (its first line the file's, as ls -l prints it, then one line per ACL entry) shows no
 * right others may use to change the path: exit 0 only then, 3 when it shows one, any other status when it is not understood
 * (or awk could not run): never told as a right that was seen, whose advice removes the list. Every right named must be
 * one macOS knows (man chmod). Whose entry it is may hold spaces (a directory's group) or be an ID alone (an account that is
 * gone), so its kind and rights are read from the line's end. An allow entry for anyone but the owner may hold only those that change nothing
 * (reading, listing, searching, executing, and the inheritance flags). An allow entry, inherited or carrying inheritance flags, that gives anyone but the
 * file's owner a right that writes, appends, deletes, adds an entry, or changes attributes, permissions or the owner is
 * refused; a deny entry grants nothing (macOS puts `group:everyone deny delete` on every home folder); a line that is not
 * a well-formed entry, or no listing at all (ls failed), is refused.
 */
export const MACOS_ACL = "NR == 1 { if ($0 !~ /^[-bcdlps][-rwxsStT]{9}[+@]* +[0-9]+ +[^ ]+ /) bad = 1; owner = $3; next } { if ($0 !~ /^ *[0-9]+: ((user|group):[^ ].*|[0-9A-Fa-f-]+)( inherited)? (allow|deny) [a-z_,]+$/) { bad = 1; next } own = $2 == \"user:\" owner && (NF == 4 || NF == 5 && $3 == \"inherited\"); kind = $(NF - 1); n = split($NF, rights, \",\"); for (i = 1; i <= n; i++) { r = rights[i]; harmless = r ~ /^(read|readattr|readextattr|readsecurity|list|search|execute|file_inherit|directory_inherit|limit_inherit|only_inherit)$/; known = harmless || r ~ /^(write|append|delete|delete_child|writeattr|writeextattr|writesecurity|chown|add_file|add_subdirectory)$/; if (!known) bad = 1; else if (kind == \"allow\" && !own && !harmless) seen = 1 } } END { exit (NR < 1 || bad) ? 1 : seen ? 3 : 0 }";

/**
 * The checks both the registry read and the bridge's writer make, as shell functions: a path's own stat line (no link
 * followed) and an open file's, the macOS ACL check, the strict rule (ovis_ok: the account's or root's, no group or other
 * write, nothing granted through a macOS ACL; ovis_why names the part that failed, a HomeRefusal), a confirmed absence, and
 * the home folder (ovis_home_ok: not a link, and itself held to the rule, its refusal followed by `HOMEWHY <ovis_why>`).
 * One copy: whatever writes into ~/.ovis/bridges checks it as the read does. Each user sets ovis_os (uname -s, or this
 * server's platform) before calling them.
 */
const POSIX_CHECKS = `ovis_uid=$(id -u); ovis_stop=
ovis_pathstat() { if test "$ovis_os" = Darwin; then stat -f '%d:%i %Lp %u' "$1" 2>/dev/null; else stat -c '%d:%i %a %u' "$1" 2>/dev/null; fi; }
ovis_fdstat() { if test "$ovis_os" = Darwin; then stat -f '%d:%i %Lp %u' <&3 2>/dev/null; else stat -L -c '%d:%i %a %u' /dev/fd/3 2>/dev/null; fi; }
ovis_acl() { test "$ovis_os" = Darwin || return 0; ovis_l=$(ls -led "$1" 2>/dev/null) || return 1; printf '%s\n' "$ovis_l" | awk '${MACOS_ACL}' && return 0; test $? != 3 || ovis_why=acl; return 1; }
ovis_ok() { ovis_why=unread; set -- $1 "$2"; test $# = 4 || return 1; case "$1" in [0-9]*:[0-9]*) ;; *) return 1;; esac; case "$1$2$3" in *[!0-9:]*) return 1;; esac; ovis_why=owner; test "$3" = "$ovis_uid" || test "$3" = 0 || return 1; ovis_why=mode; case "$2" in *[2367][0-7]|*[2367]) return 1;; esac; ovis_why=unread; ovis_acl "$4"; }
ovis_absent() { ovis_l=$(ls -A "$1" 2>/dev/null) || return 1; ! printf '%s\n' "$ovis_l" | grep -qxF "$2"; }
ovis_unsafe() { printf 'UNSAFE %s\n' "$1"; ovis_stop=1; }
ovis_home_ok() { ovis_home=$(cd -P "$HOME" 2>/dev/null && pwd -P); if test -L "\${HOME%/}" || test -z "$ovis_home"; then ovis_unsafe "$HOME"; return 1; fi; ovis_s=$(ovis_pathstat "$ovis_home"); ovis_ids=\${ovis_s%% *}; ovis_ok "$ovis_s" "$ovis_home" && return 0; printf 'HOMEUNSAFE %s\nHOMEWHY %s\n' "$ovis_home" "$ovis_why"; ovis_stop=1; return 1; }`;

/**
 * The PC's bridge registrations in ~/.ovis/bridges (bridge.ts bridgeRegistry), read under one strict rule, in the same
 * command that reads them. The home folder (its real path; above it is trusted, as OpenSSH's own path check stops there),
 * ~/.ovis, the bridges folder and each registration must be no link, owned by the account or root, and writable by no
 * group or other account. On Linux that mode rule is the whole proof, since a POSIX ACL grants named accounts no more than
 * its mask, the group bits. An access list a network drive's server keeps (NFSv4, SMB) need not show in the mode: such a
 * home is held to its owner and mode alone, as sshd holds the login keys in it (StrictModes). On macOS, whose ACLs grant rights
 * whatever the mode, ls -led must answer and its ACL give no one but the owner a right that changes the path (MACOS_ACL;
 * an @ is extended attributes, not rights). A missing ~/.ovis or bridges folder is an empty registry only where the folder
 * above it can be listed and its listing has no such name (ovis_absent); a bridges folder that cannot be listed, a home
 * folder that is itself a link, and anything else that cannot be checked are refused. Each
 * registration is opened once (fd 3) under the resolved path, its open file's device, inode, mode and owner read the way
 * each platform reads an open file (ovis_fdstat), and read from it only while its path names that same file, its body
 * sent as BODY <path> <base64>, 16 KiB at most (one larger, or not a registration, is refused with its path). The first path refused is printed as `UNSAFE <path>` (`HOMEUNSAFE <path>` for
 * the home folder), and nothing after it is read.
 * The phone apps' SSH sends it (RegistryCheck.java, RegistryCheck.swift): their copies are this text.
 */
export const POSIX_REGISTRATIONS = `${POSIX_CHECKS}
ovis_os=$(uname -s)
ovis_read() { ovis_b=$(ovis_fdstat); ovis_a=$(ovis_pathstat "$1"); test -n "$ovis_a" && test "$(printf '%s' "$ovis_a" | cut -d ' ' -f 1)" = "$(printf '%s' "$ovis_b" | cut -d ' ' -f 1)" || return 1; ovis_ok "$ovis_b" "$1" || return 1; printf 'BODY %s %s\n' "$1" "$(head -c 16385 <&3 | base64 | tr -d '\n')"; }
if ovis_home_ok; then ovis_p=$ovis_home; for ovis_c in .ovis bridges; do ovis_q="$ovis_p/$ovis_c"; if test -L "$ovis_q"; then ovis_unsafe "$ovis_q"; break; fi; if ! test -e "$ovis_q"; then ovis_absent "$ovis_p" "$ovis_c" || ovis_unsafe "$ovis_q"; ovis_stop=1; break; fi; if ! test -d "$ovis_q" || ! ovis_ok "$(ovis_pathstat "$ovis_q")" "$ovis_q"; then ovis_unsafe "$ovis_q"; break; fi; ovis_p=$ovis_q; done
  if test -z "$ovis_stop" && ! ls -A "$ovis_p" >/dev/null 2>&1; then ovis_unsafe "$ovis_p"; fi
  if test -z "$ovis_stop"; then for ovis_f in "$ovis_p/"*.json; do test -e "$ovis_f" || test -L "$ovis_f" || continue; if test -L "$ovis_f" || ! test -f "$ovis_f"; then ovis_unsafe "$ovis_f"; break; fi; ovis_read "$ovis_f" 3<"$ovis_f" || { ovis_unsafe "$ovis_f"; break; }; done; fi
fi`;

/**
 * `NOTOOL <command>` for each of `commands` this shell cannot find: only commands the check's verdict rests on, without
 * which it prints a false HOMEUNSAFE or UNSAFE (it cannot read a folder's owner, mode, ACL or listing, or make a missing
 * one). When id, stat or awk is among them, its refusal is told as those missing (refuseUnsafe), not as a folder
 * others could change (#7044). Any other command a script runs is never named, so a refusal it cannot explain still names
 * the path to fix. It decides nothing itself.
 */
const posixTools = (commands: string): string => `for ovis_x in ${commands}; do command -v "$ovis_x" >/dev/null 2>&1 || printf 'NOTOOL %s\\n' "$ovis_x"; done`;

/**
 * Before the bridge writes anything: the home folder, ~/.ovis and the bridges folder
 * held to the same rule as the read (POSIX_CHECKS), only a missing folder made (0700, the umask of 077), never a link or a
 * folder another account could change. Prints the refusal as the read does, and nothing more, when one fails.
 */
const POSIX_BRIDGES_READY = (platform: string): string => `${POSIX_CHECKS}
${posixTools(platform.startsWith("darwin") ? "id stat awk ls mkdir" : "id stat mkdir")}
ovis_os=${platform.startsWith("darwin") ? "Darwin" : "Linux"}
if ovis_home_ok; then ovis_p=$ovis_home; for ovis_c in .ovis bridges; do ovis_q="$ovis_p/$ovis_c"; if test -L "$ovis_q"; then ovis_unsafe "$ovis_q"; break; fi; test -e "$ovis_q" || mkdir "$ovis_q" 2>/dev/null; ovis_s=$(ovis_pathstat "$ovis_q"); if test -L "$ovis_q" || ! test -d "$ovis_q" || ! ovis_ok "$ovis_s" "$ovis_q"; then ovis_unsafe "$ovis_q"; break; fi; ovis_ids="$ovis_ids \${ovis_s%% *}"; ovis_p=$ovis_q; done; fi
test -z "$ovis_stop"`;

/**
 * The same walk for the bridge's own writer (bridge.ts ensureBridgeRegistry), run on that PC before it creates or writes
 * anything in ~/.ovis/bridges: POSIX_BRIDGES_READY under a umask of 077, then, once every folder passed, the device and
 * inode it checked of each, home folder first, as `READY <home> <.ovis> <bridges>`, so each write can be bound to them.
 */
export const posixBridgesChecked = (platform: string): string => `umask 077
${POSIX_BRIDGES_READY(platform)} && printf 'READY %s\\n' "$ovis_ids"`;

/**
 * The writer's walk on Windows (bridge.ts ensureBridgeRegistry), by the read's own checks (WINDOWS_CHECKS): the profile
 * folder, then ~\\.ovis (made where missing) held to the rule for them, no other SID's right that changes them; then the
 * bridges folder, made where missing, refused when it is a link or not owned by this account, SYSTEM or Administrators,
 * given exactly the owner-only DACL (`ownerOnly`, bridge.ts) and held to the exact rule. READY once all passed.
 */
export const windowsBridgesChecked = (ownerOnly: string): string => `${WINDOWS_CHECKS}
function Set-OvisAcl($o,$a){if($ovisX){$ovisX::SetAccessControl($o,$a)}else{$o.SetAccessControl($a)}}
$ovisP=$env:USERPROFILE
foreach($c in @('','.ovis','bridges')){if($c){$ovisP=Join-Path $ovisP $c;if(-not(Test-Path -LiteralPath $ovisP)){New-Item -ItemType Directory -Path $ovisP | Out-Null}};if($c -eq 'bridges'){$i=Get-Item -LiteralPath $ovisP -Force;if((($i.Attributes -band 1040) -ne 16) -or ($ovisO -notcontains (Get-OvisAcl $i).GetOwner($ovisT).Value)){Write-Output "UNSAFE $ovisP";return};$env:OVIS_BRIDGES=$ovisP;if((& ([ScriptBlock]::Create(${psQuote(ownerOnly)}))) -ne 'owner-only'){Write-Output "UNSAFE $ovisP";return}};if((Get-OvisState $ovisP ($c -eq 'bridges')) -ne 'ok'){Write-Output "UNSAFE $ovisP";return}}
Write-Output 'READY'`;

/**
 * The rule for those folders on Windows. The profile folder, ~\\.ovis and the bridges folder must each be a folder and no
 * link (reparse point), and pass Test-OvisOwnerOnly: owned by this account, SYSTEM or Administrators. The profile folder
 * and ~\\.ovis may hold no allow entry giving any other SID a right that changes them (0x500D0156: write data, append,
 * extended attributes, delete child, attributes, delete, permissions, owner, generic all and write); a read-only one
 * passes, as Windows gives every profile folder one, to an AppContainer capability, with traverse and synchronize alone.
 * The bridges folder holds registrations, so there ($x) no other SID may have any allow entry at all, explicit or
 * inherited: exactly the DACL the bridge sets (bridge.ts ensureBridgeRegistry). SIDs, so any system language.
 * Every ACL is read and set through .NET alone (Get-OvisAcl, Set-OvisAcl: FileSystemAclExtensions where it exists,
 * PowerShell 7; the object's own method in Windows PowerShell 5.1), never Get-Acl: Windows PowerShell started with
 * PowerShell 7's modules first on PSModulePath (from a pwsh session) cannot load Get-Acl's module, and that check would refuse.
 */
const WINDOWS_CHECKS = `$ovisMe=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value;$ovisO=@($ovisMe,'S-1-5-18','S-1-5-32-544')
$ovisT=[Security.Principal.SecurityIdentifier];$ovisX='IO.FileSystemAclExtensions'-as[type]
function Get-OvisAcl($o){if($ovisX){$ovisX::GetAccessControl($o)}else{$o.GetAccessControl()}}
function Test-OvisOwnerOnly($a,$x){if($ovisO -notcontains $a.GetOwner($ovisT).Value){return $false};foreach($r in $a.GetAccessRules($true,$true,$ovisT)){if($r.AccessControlType -eq 'Allow' -and $ovisO -notcontains $r.IdentityReference.Value -and ($x -or ([int64]$r.FileSystemRights -band 0x500D0156))){return $false}};$true}
function Get-OvisState($p,$x){try{$i=Get-Item -LiteralPath $p -Force -ea Stop}catch [Management.Automation.ItemNotFoundException]{return 'absent'}catch{return 'unsafe'};try{if(($i.Attributes -band 1040) -ne 16){return 'unsafe'};if(Test-OvisOwnerOnly (Get-OvisAcl $i) $x){'ok'}else{'unsafe'}}catch{'unsafe'}}`;

/** the commands every verdict of POSIX_CHECKS is read through: a folder's owner and mode, the account, a Mac's ACL */
const VERDICT_COMMANDS = ["id", "stat", "awk"];

/**
 * Throws the refusal a check printed (POSIX_CHECKS, or the Windows ones): a home folder others may change, or another path;
 * told as every command it could not find instead (posixTools) when id, stat or awk is among them, as it could not judge
 * the path then. Any other command missing leaves the path's own refusal. A home folder's reason is the line right after
 * its refusal, where the check prints it, and no other line's (the phones' RegistryCheck copies read it the same way).
 */
export function refuseUnsafe(lines: string[]): void {
  const refused = lines.findIndex((line) => line.startsWith("HOMEUNSAFE ") && line.slice(11).trim() !== "");
  const home = lines[refused]?.slice(11).trim();
  const unsafe = lines.find((line) => line.startsWith("UNSAFE "))?.slice(7).trim();
  const missing = lines.filter((line) => line.startsWith("NOTOOL ")).map((line) => line.slice(7).trim());
  if ((home || unsafe) && missing.some((command) => VERDICT_COMMANDS.includes(command))) throw new ToolMissing(missing);
  const next = lines[refused + 1] ?? "";
  if (home) throw new HomeUnsafe(home, HOME_REFUSALS.find((why) => next.startsWith("HOMEWHY ") && next.slice(8).trim() === why));
  if (unsafe) throw new RegistryUnsafe(unsafe);
}

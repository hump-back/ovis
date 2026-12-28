package sh.ovis.app;

import java.nio.charset.StandardCharsets;
import java.util.Base64;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * How the phone reads the PC's bridge registry (apps/host/services/machines/registry-checks.ts POSIX_REGISTRATIONS,
 * carried here byte for byte; apps/host/services/machines/registry-script-copies.test.ts holds every copy to it): the new
 * folder, ~/.ovis/bridges, only from paths no other account can change, in the same command that reads it. A path the PC
 * finds unsafe refuses the whole PC before the phone sends anything there, as iOS's RegistryCheck.swift does.
 */
final class RegistryCheck {
    private RegistryCheck() {}

    static final String SCRIPT = "ovis_uid=$(id -u); ovis_stop=\novis_pathstat() { if test \"$ovis_os\" = Darwin; then stat -f '%d:%i %Lp %u' \"$1\" 2>/dev/null; else stat -c '%d:%i %a %u' \"$1\" 2>/dev/null; fi; }\novis_fdstat() { if test \"$ovis_os\" = Darwin; then stat -f '%d:%i %Lp %u' <&3 2>/dev/null; else stat -L -c '%d:%i %a %u' /dev/fd/3 2>/dev/null; fi; }\novis_acl() { test \"$ovis_os\" = Darwin || return 0; ovis_l=$(ls -led \"$1\" 2>/dev/null) || return 1; printf '%s\n' \"$ovis_l\" | awk 'NR == 1 { if ($0 !~ /^[-bcdlps][-rwxsStT]{9}[+@]* +[0-9]+ +[^ ]+ /) bad = 1; owner = $3; next } { if ($0 !~ /^ *[0-9]+: ((user|group):[^ ].*|[0-9A-Fa-f-]+)( inherited)? (allow|deny) [a-z_,]+$/) { bad = 1; next } own = $2 == \"user:\" owner && (NF == 4 || NF == 5 && $3 == \"inherited\"); kind = $(NF - 1); n = split($NF, rights, \",\"); for (i = 1; i <= n; i++) { r = rights[i]; harmless = r ~ /^(read|readattr|readextattr|readsecurity|list|search|execute|file_inherit|directory_inherit|limit_inherit|only_inherit)$/; known = harmless || r ~ /^(write|append|delete|delete_child|writeattr|writeextattr|writesecurity|chown|add_file|add_subdirectory)$/; if (!known) bad = 1; else if (kind == \"allow\" && !own && !harmless) seen = 1 } } END { exit (NR < 1 || bad) ? 1 : seen ? 3 : 0 }' && return 0; test $? != 3 || ovis_why=acl; return 1; }\novis_ok() { ovis_why=unread; set -- $1 \"$2\"; test $# = 4 || return 1; case \"$1\" in [0-9]*:[0-9]*) ;; *) return 1;; esac; case \"$1$2$3\" in *[!0-9:]*) return 1;; esac; ovis_why=owner; test \"$3\" = \"$ovis_uid\" || test \"$3\" = 0 || return 1; ovis_why=mode; case \"$2\" in *[2367][0-7]|*[2367]) return 1;; esac; ovis_why=unread; ovis_acl \"$4\"; }\novis_absent() { ovis_l=$(ls -A \"$1\" 2>/dev/null) || return 1; ! printf '%s\n' \"$ovis_l\" | grep -qxF \"$2\"; }\novis_unsafe() { printf 'UNSAFE %s\n' \"$1\"; ovis_stop=1; }\novis_home_ok() { ovis_home=$(cd -P \"$HOME\" 2>/dev/null && pwd -P); if test -L \"${HOME%/}\" || test -z \"$ovis_home\"; then ovis_unsafe \"$HOME\"; return 1; fi; ovis_s=$(ovis_pathstat \"$ovis_home\"); ovis_ids=${ovis_s%% *}; ovis_ok \"$ovis_s\" \"$ovis_home\" && return 0; printf 'HOMEUNSAFE %s\nHOMEWHY %s\n' \"$ovis_home\" \"$ovis_why\"; ovis_stop=1; return 1; }\novis_os=$(uname -s)\novis_read() { ovis_b=$(ovis_fdstat); ovis_a=$(ovis_pathstat \"$1\"); test -n \"$ovis_a\" && test \"$(printf '%s' \"$ovis_a\" | cut -d ' ' -f 1)\" = \"$(printf '%s' \"$ovis_b\" | cut -d ' ' -f 1)\" || return 1; ovis_ok \"$ovis_b\" \"$1\" || return 1; printf 'BODY %s %s\n' \"$1\" \"$(head -c 16385 <&3 | base64 | tr -d '\n')\"; }\nif ovis_home_ok; then ovis_p=$ovis_home; for ovis_c in .ovis bridges; do ovis_q=\"$ovis_p/$ovis_c\"; if test -L \"$ovis_q\"; then ovis_unsafe \"$ovis_q\"; break; fi; if ! test -e \"$ovis_q\"; then ovis_absent \"$ovis_p\" \"$ovis_c\" || ovis_unsafe \"$ovis_q\"; ovis_stop=1; break; fi; if ! test -d \"$ovis_q\" || ! ovis_ok \"$(ovis_pathstat \"$ovis_q\")\" \"$ovis_q\"; then ovis_unsafe \"$ovis_q\"; break; fi; ovis_p=$ovis_q; done\n  if test -z \"$ovis_stop\" && ! ls -A \"$ovis_p\" >/dev/null 2>&1; then ovis_unsafe \"$ovis_p\"; fi\n  if test -z \"$ovis_stop\"; then for ovis_f in \"$ovis_p/\"*.json; do test -e \"$ovis_f\" || test -L \"$ovis_f\" || continue; if test -L \"$ovis_f\" || ! test -f \"$ovis_f\"; then ovis_unsafe \"$ovis_f\"; break; fi; ovis_read \"$ovis_f\" 3<\"$ovis_f\" || { ovis_unsafe \"$ovis_f\"; break; }; done; fi\nfi";

    /** The phone's read of the PC's registrations: {@link #reading} with the PC's own script. */
    static final String READ = reading(SCRIPT);

    /**
     * An old bridge's registrations read as the phones read them before the new folder: a file that is not a link, its
     * bridge alive (kill -0), each as a `D <json>` line.
     */
    static final String LEGACY =
        "for f in \"$HOME/.config/herdr-web-ui/bridges/\"*.json; do test -f \"$f\" && test ! -L \"$f\" || continue; " +
        "c=$(head -c 16384 \"$f\" | tr -d '\\n'); pid=$(printf '%s' \"$c\" | sed -n 's/.*\"pid\":\\([0-9][0-9]*\\).*/\\1/p'); " +
        "test -n \"$pid\" && kill -0 \"$pid\" 2>/dev/null && printf 'D %s\\n' \"$c\"; done";

    /**
     * `strict`'s answer (the PC's own read of the new folder) as printed, with a `D <json>` line after each registration
     * (`BODY <path> <base64>`) whose bridge is alive; only when it printed no registration and refused nothing, an old
     * bridge's registrations ({@link #LEGACY}). A refused new folder never falls back to the old path. Run by
     * sh, whatever the account's login shell: zsh, a Mac's, would
     * neither split words as the script expects nor let a glob that matches nothing pass.
     */
    static String reading(String strict) {
        String inner = "{ " + strict + "\n} | { ovis_seen=; while IFS= read -r l; do case \"$l\" in " +
            "'BODY '*) ovis_seen=1; printf '%s\\n' \"$l\"; c=$(printf '%s' \"${l##* }\" | base64 -d 2>/dev/null | tr -d '\\n'); " +
            "pid=$(printf '%s' \"$c\" | sed -n 's/.*\"pid\":\\([0-9][0-9]*\\).*/\\1/p'); test -n \"$pid\" && kill -0 \"$pid\" 2>/dev/null && printf 'D %s\\n' \"$c\";; " +
            "'UNSAFE '*|'HOMEUNSAFE '*) ovis_seen=1; printf '%s\\n' \"$l\";; " +
            "*) printf '%s\\n' \"$l\";; esac; done; test -n \"$ovis_seen\" || " + LEGACY + "; }";
        return "sh -c '" + inner.replace("'", "'\\''") + "'; ";
    }

    /**
     * The command to run on the PC for a home folder it refused, by the reason it gave (`HOMEWHY`, as
     * apps/host/services/machines/registry-checks.ts homeUnsafe has its advice): for a Mac's access list or its mode, what
     * fixes it; for another owner, or an owner and mode that could not be read, what shows them. Never a chown: the folder
     * may be another account's.
     */
    static String homeFix(String why) {
        if ("acl".equals(why)) return "chmod -N ~";
        if ("owner".equals(why) || "unread".equals(why)) return "ls -ld ~";
        return "chmod g-w,o-w ~";
    }

    /** The most a registration's JSON may be. */
    static final int REGISTRATION_BYTES = 16 * 1024;

    /**
     * Refuses an answer that cannot be trusted: first a home folder other accounts
     * may change (`HOMEUNSAFE`) as `home-unsafe` with the command that fixes it, then any other path (`UNSAFE`) as
     * `registry-unsafe`, then a registration that is too big, no JSON object or names no slot (`socket_path`) as
     * `registry-invalid`, each of those two with its path.
     */
    static void require(String answer) throws SshFailure {
        String[] lines = answer.split("\n", -1);
        for (int at = 0; at < lines.length; at++) {
            String home = marked(lines[at], "HOMEUNSAFE ");
            // its reason is the line right after it, where the check prints it, and no other line's
            if (home != null) throw new SshFailure("home-unsafe", home, homeFix(at + 1 < lines.length ? marked(lines[at + 1], "HOMEWHY ") : null));
        }
        String path = marked(lines, "UNSAFE ");
        if (path != null) throw new SshFailure("registry-unsafe", path, path);
        for (String line : lines) {
            if (!line.startsWith("BODY ")) continue;
            String rest = line.substring(5).replaceAll("\r$", "");
            int at = rest.lastIndexOf(' ');
            String where = at < 0 ? "" : rest.substring(0, at);
            if (!registration(at < 0 ? rest : rest.substring(at + 1))) throw new SshFailure("registry-invalid", where, where);
        }
    }

    /** The path the first `marker` line with one names, or null. */
    private static String marked(String[] lines, String marker) {
        for (String line : lines) {
            String path = marked(line, marker);
            if (path != null) return path;
        }
        return null;
    }

    /** What `line` names after `marker`, or null when it is no such line or names nothing. */
    private static String marked(String line, String marker) {
        String named = line.startsWith(marker) ? line.substring(marker.length()).trim() : "";
        return named.isEmpty() ? null : named;
    }

    /** Whether `base64` carries a registration: at most REGISTRATION_BYTES of a JSON object naming its slot. */
    private static boolean registration(String base64) {
        try {
            byte[] bytes = Base64.getDecoder().decode(base64);
            if (bytes.length > REGISTRATION_BYTES) return false;
            Object slot = new JSONObject(new String(bytes, StandardCharsets.UTF_8)).opt("socket_path");
            return slot instanceof String && !((String) slot).isEmpty();
        } catch (IllegalArgumentException | JSONException notOne) {
            return false;
        }
    }
}

/** What browsers show as a picture by its name, though not each of them all: Safari alone has HEIC and TIFF. */
export const PICTURE = /\.(?:png|jpe?g|jfif|gif|webp|avif|bmp|tiff?|hei[cf]|ico|svg)$/i;

/**
 * A file that went with a message stands after its words, on a line of its own (next/server/talk.ts), several pictures with
 * their numbers: the whole path, by the name it was put there with (next/server/upload.ts). With anything else on the line,
 * before the path or behind it, these are somebody's words, `/review shop/.ovis/…` too: a folder may have blanks in its name,
 * but none at the very top of a disk without a letter.
 */
const LINE = /^(?:Image \d+: )?(?!.*[\s"'][\\/])((?:[A-Za-z]:|[\\/]{1,2}[^\s\\/]+)[\\/](?:.*[\\/])?\.ovis[\\/][\da-f]{8}-[\p{L}\p{N}._-]+)$/u;

/** The sign before that path, by which an agent takes the file in itself, and the quotes around one with a blank (`behindAt` in next/agents/agent.ts). */
const BEHIND = /^(Image \d+: )?@(?:"([^"]*)"|(?!")(\S*))$/;

/**
 * A picture that was sent from today's screens stands among the words, `@` before its path (apps/host/services/files/paste.ts).
 * A blank in the path is one of a folder only on the way to a `.ovis`: elsewhere `@/etc/hosts` and a file named later are two.
 */
const AMONG = /(^|\s)@((?:[A-Za-z]:)?[\\/](?:(?:(?!\s(?:@\S|~?[\\/]|[A-Za-z]:[\\/]))[^\r\n\t]){0,1024}?[\\/]\.ovis[\\/]|(?:\S{0,1024}[\\/])?)[^\s\\/]*-\d{8}-\d{6}-[\da-f]{8}\.(?:png|jpe?g|gif|webp))(?=\s|$)/g;

/**
 * What somebody wrote, and the files they sent along. One that stood among the words is called there as `called` says it by
 * its number, or stays as it is where that says nothing. `own`: the words with all that stood among them, as for a copy.
 */
export function attachedIn(text: string, called: (n: number, path: string) => string | null): { words: string; own: string; files: string[] } {
  const lines = text.trimEnd().split("\n"), behind: string[] = [], files: string[] = [];
  for (let file; (file = LINE.exec(lines.at(-1)?.trimEnd().replace(BEHIND, "$1$2$3") ?? "")); lines.pop()) behind.unshift(file[1]!);
  const own = behind.length > 0 ? lines.join("\n").trimEnd() : text;
  const words = own.replace(AMONG, (whole: string, gap: string, path: string) => {
    const n = files.includes(path) ? files.indexOf(path) : files.length, name = called(n + 1, path);
    if (name === null) return whole;
    files[n] = path;
    return gap + name;
  });
  // with nothing but pictures there are no words to say where they stood
  return { words: files.length > 0 && !own.replace(AMONG, "").trim() ? "" : words, own, files: [...files, ...behind] };
}
/** What Claude Code writes in place of pictures, where that is all: they are drawn, and need no second bubble. */
export const NAMED = /^\s*(?:\[Image #\d+\]\s*)+$/;
/** What it was called where it came from. */
export const sentAs = (path: string): string => path.replace(/^.*[\\/](?:[\da-f]{8}-)?/, "").replace(/(.)-\d{8}-\d{6}-[\da-f]{8}(?=\.\w+$)/, "$1");

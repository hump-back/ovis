"""Install the Herdr reporter on an explicitly selected DSH headless launcher."""
import os, shlex, subprocess, sys, tempfile
from pathlib import Path

def install(target, reporter, entry, check):
    if not entry.is_absolute() or not reporter.is_absolute() or not reporter.is_file() or not os.access(reporter, os.X_OK):
        raise SystemExit("Missing reporter or relative path")
    if target.is_symlink() or not target.is_file() or target.stat().st_uid != os.getuid():
        raise SystemExit("Unexpected launcher owner or type")
    raw = target.read_bytes()
    lines = raw.splitlines(keepends=True)
    cmd = ('node --heapsnapshot-near-heap-limit=1 --report-on-fatalerror ' +
           shlex.quote(str(entry)) + ' --profile ketus-ds-sushi "$@"\n').encode()
    expected = b'exec ' + cmd
    updated = b'exec ' + shlex.quote(str(reporter)).encode() + b' ' + cmd
    if lines and lines[-1] == updated:
        return
    if check or not lines or lines[-1] != expected:
        raise SystemExit("Review the changed DSH launcher before updating")
    with tempfile.NamedTemporaryFile(dir=target.parent, delete=False) as tmp:
        tmp.write(b''.join(lines[:-1]) + updated)
    path = Path(tmp.name)
    try:
        subprocess.run(['/bin/bash', '-n', path], check=True)
        path.chmod(target.stat().st_mode & 0o777)
        if target.read_bytes() != raw:
            raise SystemExit("Launcher changed")
        os.replace(path, target)
    finally:
        path.unlink(missing_ok=True)

if __name__ == "__main__":
    install(*(Path(arg) for arg in sys.argv[1:4]), check=sys.argv[4:] == ["--check"])

"""Restore the status extension only on an exact, tested Herdr plugin."""
import argparse
import hashlib
import os
from pathlib import Path
import tempfile

BASE = "62884f3e0f714f78bfc42722cddef3dd32a0a184502864d79d113329563deed2"
BRIDGE = Path(__file__).with_name("bridge.py").read_bytes()
ENTRY = b"def register(ctx):\n"
CALL = b"    _install_herdr_status()\n"


def apply(target, check=False):
    if target.is_symlink() or not target.is_file():
        raise ValueError("Expected a regular plugin file")
    old = target.read_bytes()
    base = old.removesuffix(BRIDGE).replace(ENTRY + CALL, ENTRY, 1)
    if hashlib.sha256(base).hexdigest() != BASE:
        raise ValueError("Unrecognized Herdr plugin. Review before updating.")
    patched = base.replace(ENTRY, ENTRY + CALL, 1) + BRIDGE
    compile(patched, str(target), "exec")
    if old == patched:
        return "current"
    if old != base or check:
        raise ValueError("Status bridge missing or modified")
    with tempfile.NamedTemporaryFile(dir=target.parent, delete=False) as f:
        temp = Path(f.name)
        f.write(patched)
    try:
        if target.read_bytes() != old:
            raise ValueError("Concurrent plugin update")
        os.replace(temp, target)
    finally:
        temp.unlink(missing_ok=True)
    return "installed"


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true")
    ap.add_argument("--target", type=Path, default=Path.home()/".hermes/plugins/herdr-agent-state/__init__.py")
    args = ap.parse_args()
    print(apply(args.target, args.check))

import os, subprocess, tempfile
from pathlib import Path
from install import install

reporter = Path(__file__).resolve().with_name("herdr-dsh")
with tempfile.TemporaryDirectory() as tmp:
    target = Path(tmp) / "launcher"
    entry = Path(tmp) / "bin.js"
    target.write_text(f'#!/bin/bash\nexec node --heapsnapshot-near-heap-limit=1 --report-on-fatalerror {entry} --profile ketus-ds-sushi "$@"\n')
    target.chmod(0o700)
    install(target, reporter, entry, False)
    saved = target.read_bytes()
    install(target, reporter, entry, False)
    install(target, reporter, entry, True)
    assert saved == target.read_bytes() and os.access(target, os.X_OK)
    target.write_text("exec other\n")
    try:
        install(target, reporter, entry, False)
    except SystemExit:
        assert target.read_text() == "exec other\n"
    else:
        raise AssertionError("unexpected launcher changed")
    assert subprocess.run([reporter, "/bin/bash", "-c", "exit 17"], env={}).returncode == 17

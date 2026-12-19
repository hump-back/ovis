import sys
import types
from unittest.mock import patch
from pathlib import Path
from tempfile import TemporaryDirectory
import install

ns = {"_pane_id": lambda: "example"}
exec(install.BRIDGE, ns)
notify = types.SimpleNamespace(program_status_sequence=lambda state, **kwargs: "original",
                               program_status_clear_sequence=lambda: "cleared")
modules = {"hermes_cli": types.SimpleNamespace(terminal_notify=notify)}
with patch.dict(sys.modules, modules), patch.object(sys.stdout, "isatty", return_value=False) as tty:
    setup = ns["_install_herdr_status"]
    setup()
    assert notify.program_status_sequence("working") == "original"
    tty.return_value = True
    setup()
    setup()
    for state, glyph in (("working","⏳"), ("blocked","⚠"), ("working","⏳"),
                         ("done","✓"), ("idle","✓"), ("error","✓")):
        assert notify.program_status_sequence(state, message="private", kind="permission") == (
            "original\033]2;" + glyph + " Hermes\007")
    assert notify.program_status_clear_sequence() == "cleared\033]2;Hermes\007"
with TemporaryDirectory() as tmp:
    path = Path(tmp)/"plugin.py"
    base = b"def register(ctx):\n    pass\n"
    path.write_bytes(base)
    with patch.object(install, "BASE", install.hashlib.sha256(base).hexdigest()):
        assert install.apply(path) == "installed"
        assert install.apply(path, True) == "current"
        path.write_bytes(b"other")
        try:
            install.apply(path)
        except ValueError:
            assert path.read_bytes() == b"other"
        else:
            raise AssertionError("unknown source was overwritten")
print("Hermes status bridge passed")

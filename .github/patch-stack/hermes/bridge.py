

# BEGIN ovis-hermes-status v1
def _install_herdr_status():
    """Mirror the CLI's OSC 7501 state through Herdr's Hermes OSC title rules."""
    import functools
    import sys
    if not _pane_id() or not sys.stdout.isatty():
        return
    try:
        from hermes_cli import terminal_notify as notify
    except ImportError:
        return
    encode = getattr(notify, "program_status_sequence", None)
    clear = getattr(notify, "program_status_clear_sequence", None)
    if not callable(encode) or not callable(clear) or getattr(encode, "_ovis_status", False):
        return
    titles = {"working": "⏳ Hermes", "blocked": "⚠ Hermes", "idle": "✓ Hermes",
              "done": "✓ Hermes", "error": "✓ Hermes"}

    @functools.wraps(encode)
    def with_title(state, *args, **kwargs):
        seq = encode(state, *args, **kwargs)
        title = titles.get(state)
        return seq + "\033]2;" + title + "\007" if title else seq

    @functools.wraps(clear)
    def with_clear(*args, **kwargs):
        return clear(*args, **kwargs) + "\033]2;Hermes\007"

    with_title._ovis_status = True
    notify.program_status_sequence = with_title
    notify.program_status_clear_sequence = with_clear
# END ovis-hermes-status

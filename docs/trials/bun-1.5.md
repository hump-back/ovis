# Bun 1.5 trial (branch `trial/bun-1.5`, not for main)

State on 2026-12-19, Bun 1.5.0 (released 2026-12-18). The branch sits on main after the move to Bun 1.4.5
(#7070, #7071, #7074) and moves every pin from 1.4.5 to 1.5.0, as step 2 of the runner README's "Bun bump" would.
The test results below were taken on the branch before it was rebuilt on that main (same pins, 1.4.4 → 1.5.0).

## What the branch changes

- Every Bun pin moves to 1.5.0. The runner image carries 1.5.0 in `BUN_MORE_VERSIONS`, and its own Bun stays 1.4.4.
- `@types/bun` moves to 1.5.0. `patches/bun-types@1.4.5.patch` is deleted: bun-types 1.5.0 types `.resolves` and
  `.rejects` matchers as promises itself (`AsyncMatchers`). Note that `bun install` on 1.5.0 silently dropped the
  patch entry from `bun.lock` when the patched version was gone.
- Seven helpers took `spawnSync().exitCode` as a `number`. @types/bun 1.5 types it `number | null` (null for a
  signal), so they now say `number | null`.

## Results on a remote VM (`dori heavy`, Bun 1.5.0)

- `bun run check fast`: workflow syntax, generated files and build are ok. Typecheck had the 7 errors above; with
  the fix, typecheck, lint and `scripts/typecheck.test.ts` (7 pass) are clean.
- Unit tests: 30,348 pass, 33 fail in 14 files. Each of those files was re-run alone, twice, on 1.4.4 (main) and
  on 1.5.0. On 1.4.4 every one of them passes both times.
- On 1.5.0, 11 files fail both times (26 tests). `portal.test.ts` failed 1 of 2 runs, and
  `App.pendingDevices.test.tsx` failed only inside the full run.

### Runtime behaviour (check before upgrading)

| Test | What 1.5.0 does |
|---|---|
| `apps/host/services/files/file-view.test.ts` "answers 200, HEAD and closed, open and suffix ranges with exact bytes" | **Fixed on this branch.** Bun 1.5 sends a streamed response's header block before the first chunk (oven-sh/bun#46528, the fix of #48449), so it sends every stream body chunked and drops the `content-length` we set. 1.4 kept it for a body that came in one chunk. Page media (`pageMediaResponse`) streamed even a 2-byte range, the first thing a browser asks for before it plays a video. `pageMediaReply` now reads a range of one chunk (256 KiB or less) first and sends it with its length, as the file viewer's file task already did; longer ranges stream chunked as on 1.4. The descriptor "left open" was the test stopping at that assertion before it read the body, not a leak. Passes on 1.4 and 1.5.0 (file-view 83, file-routes 10, page-media contract 6). |
| `packages/protocol/terminal-zstd.test.ts` "decodes each frame ... refers back across frames" | Decoding is byte for byte. The Rust zstd compresses this stream about 1% worse: 163,584 bytes against the 161,867 bound (8x). |

### Test runner behaviour (bun:test changes)

| File | Failing tests | Seen |
|---|---|---|
| `apps/host/terminal/mirror.test.ts` | 5 (#5616 backpressure) | With fake timers, the first pane read has not happened after 10 microtask turns (`reads` 0, expected 1) |
| `apps/web/src/components/ComposerModel.test.tsx` | 3 | `jest.advanceTimersByTime` does not fire the spinner or deadline timer |
| `apps/web/src/lib/account/account.test.ts` | 1 | `spyOn(indexedAccountService, "session")` no longer throws |
| `apps/web/src/lib/relay/shellFirstLink.test.tsx` | 7 | Each times out at 60 s waiting for a retry wait (timers likely) |
| `apps/web/src/components/ComposerUploadPlace.test.tsx` | 4 | Korean IME composition cases (not looked at yet) |
| `apps/web/src/lib/ws.test.ts` | 1 | Missed-heartbeat path (not looked at yet) |
| `apps/web/src/components/ChatView.scrollInput.test.tsx` | 1 | Minimap jump waiting for the list to settle (not looked at yet) |
| `apps/web/src/components/SettingsDevicesPage.myPcRow.test.tsx` | 1 | Held-touch menu (not looked at yet) |
| `apps/web/src/App.linkLanding.test.tsx` | 1 | Closes Settings for a desktop link (#3971) (not looked at yet) |

## Open Bun issues that touch us (2026-12-19)

- oven-sh/bun#51180: `mock.module()` drops already-loaded importers (regression from 1.4.5). We call
  `mock.module` in 22 files.
- oven-sh/bun#51158: on Windows, `bun install` fails with EBADF. `install.ps1` installs Bun for the user.

## Not tested yet

Integration and browser lanes, Windows (winvm: libuv is gone from 1.5 on Windows), the desktop build, and the
compiled server (`--compile` output is larger in 1.5; `--trim` is new).

## Logs

`~/.cache/ovis-tmp/bun15/` on home-server: `fast-1.5.0.log`, `perfile-1.4.4.log`, `perfile-1.5.0.log`,
`detail-1.5.0.log`, `types-1.5.0.log`.

# The way to a PC from any network

A phone that is paired with a PC reaches it from any network, with nothing to sign up for and nothing else to install;
so does another PC, added with the code that this one shows (`next/server/pc-code.ts`).
It is off unless `OVIS_TUNNEL=1` is set for a PC, and always on Windows: the file with the PC's secrets
(`next-tunnel.json`) is kept from the other people of a PC by its mode alone, by which Windows does not go. Ovis
takes from others the right to write to its folder, where the program lies too, or leaves this way off and says why.

- `tunnel/` is the line itself: listen, dial, who is it. [Tailcat](https://github.com/tailscale/tailcat) makes it, and no
  other folder knows that. What goes through is encrypted from end to end. A relay brings both ends together and carries
  the traffic until they have found a direct way.
- `pc/` and `cmd/ovis-tunnel` are the program that Ovis runs on the PC (`next/server/tunnel.ts`). It holds the line to
  each relay, lets in the keys that Ovis names and passes their requests on to Ovis with the key of who asks. It keeps
  nothing on the disk and ends when Ovis does.
- `phone/` is the other end, one for the Android and the iPhone app, which `gomobile` builds into them. It keeps the key
  and the PC's addresses, makes the line anew when it breaks and gives the app's page a door on `127.0.0.1`. The
  program on a PC reaches other PCs with it too (`phone.Held`); there Ovis keeps the keys. `./build-android.sh` and, on
  a Mac with Xcode, `./build-ios.sh` put it into the next build of the app; one that is built without it, as every
  release is, has no such way.

A release carries the program in the server's own file (`scripts/server-artifact.ts`), which unpacks it where it is
turned on. `./build.sh OUT` builds it, also for another system (`GOOS`, `GOARCH`). `go test -race ./...` tries it over a
relay that it starts by itself. Both need the Go version in `go.mod`. `OVIS_TUNNEL_BIN` names a program that you built;
`OVIS_TUNNEL_RELAYS` names the relays (`https://relay.example.com`, several with commas), where the nearest free one of
Tailcat is not wanted.

The apps in the stores come without `phone/`, and so without this way: neither `android-play.yml` nor
`ios-testflight.yml` builds it, and an app that was built without it shows nothing of it. For the Android app a step of
that workflow would run `./build-android.sh` before `cap sync`, with Go, a JDK and the Android NDK.

`./audit.sh` asks Go's vulnerability database about all of it, as `.github/workflows/deps.yml` does each day. A release has
the Go that `go.mod` names: after a fault in Go itself, that line moves.

Tailcat is pinned to a commit. Before moving it, run the tests: `tunnel.go` reaches into what Tailcat keeps to itself in
one place, `inside`.

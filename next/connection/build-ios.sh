#!/bin/sh
# Builds the phone's end into the iPhone app: the next build of apps/mobile/ios has it, and one without this file has no
# such way. Needs a Mac with Xcode.
set -e
cd "$(dirname "$0")"
go mod download github.com/tailscale/tailcat
tags=$(tr -d '\n' < "$(go list -m -f '{{.Dir}}' github.com/tailscale/tailcat)/build-tags.txt")
tools=$(mktemp -d); trap 'rm -rf "$tools"' EXIT
GOBIN=$tools go install golang.org/x/mobile/cmd/gomobile golang.org/x/mobile/cmd/gobind
PATH=$tools:$PATH gomobile bind -target=ios,iossimulator/arm64 -iosversion 15.0 -trimpath -ldflags="-s -w" -tags "$tags" \
  -o ../../apps/mobile/ios/OvisWay/Phone.xcframework ./phone

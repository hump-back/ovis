#!/bin/sh
# Builds the phone's end into the Android app: the next build of apps/mobile/android has it, and one without this file has
# no such way. Needs ANDROID_HOME, ANDROID_NDK_HOME (27) and JAVA_HOME. The page size is what Google Play asks of new apps.
set -e
cd "$(dirname "$0")"
go mod download github.com/tailscale/tailcat
tags=$(cat "$(go list -m -f '{{.Dir}}' github.com/tailscale/tailcat)/build-tags.txt")
tools=$(mktemp -d); trap 'rm -rf "$tools"' EXIT
GOBIN=$tools go install golang.org/x/mobile/cmd/gomobile golang.org/x/mobile/cmd/gobind
libs=$PWD/../../apps/mobile/android/app/libs
mkdir -p "$libs"
PATH=$tools:$JAVA_HOME/bin:$PATH gomobile bind -target=android/arm64,android/amd64 -androidapi 26 -javapkg sh.ovis -trimpath \
  -ldflags="-s -w -extldflags=-Wl,-z,max-page-size=16384" -tags "$tags" -o "$libs/ovis-way.aar" ./phone
rm "$libs/ovis-way-sources.jar"

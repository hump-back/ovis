#!/bin/sh
# Fails where a fault that the Go vulnerability database knows is in reach of what is built in, on any system: some of it is
# built in on one alone.
set -e
cd "$(dirname "$0")"
# the Go that go.mod names, in front of an older one that fetched it: govulncheck asks for the version where no go.mod and no
# GOTOOLCHAIN counts, and with the answer of the older one takes this one's own packages for faulty
root=$(go env GOROOT); PATH=$root/bin:$PATH
go mod download github.com/tailscale/tailcat
tags=$(cat "$(go list -m -f '{{.Dir}}' github.com/tailscale/tailcat)/build-tags.txt")
tools=$(mktemp -d); trap 'rm -rf "$tools"' EXIT
GOBIN=$tools go install golang.org/x/vuln/cmd/govulncheck@v1.11.0
for system in linux darwin android ios; do
  case $system in linux | darwin) what=./cmd/ovis-tunnel ;; *) what=./phone ;; esac
  echo "$system: $what"
  GOOS=$system GOARCH=arm64 "$tools/govulncheck" -test=false -tags "$tags" $what
done

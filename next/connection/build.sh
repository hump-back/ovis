#!/bin/sh
# Builds the PC's program as a release has it: small and static, for GOOS and GOARCH, here or for another system. The same
# source makes the same file, by whose content Ovis names it (apps/host/routes/tunnel.ts).
# Usage: build.sh OUT
set -e
case $1 in /*) out=$1 ;; *) out=$PWD/$1 ;; esac
cd "$(dirname "$0")"
go mod download github.com/tailscale/tailcat
tags=$(cat "$(go list -m -f '{{.Dir}}' github.com/tailscale/tailcat)/build-tags.txt")
CGO_ENABLED=0 go build -trimpath -buildvcs=false -ldflags="-s -w" -tags "$tags" -o "$out" ./cmd/ovis-tunnel

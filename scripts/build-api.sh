#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
version=$(node -p "require('./package.json').version")
CGO_ENABLED=0 GOOS=linux go build -buildvcs=false -trimpath -ldflags "-X main.playerVersion=v$version" -o "${1:-player-api}" ./gateway

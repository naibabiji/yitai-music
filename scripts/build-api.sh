#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
CGO_ENABLED=0 GOOS=linux go build -trimpath -o "${1:-player-api}" ./gateway

#!/usr/bin/env bash
# Run only with trusted local packages and a development Docker socket.
set -euo pipefail
old=$(realpath "$1")
new=$(realpath "$2")
tmp=$(mktemp -d "$PWD/artifacts/upgrade.XXXXXXXX")
cleanup_test() {
  if [[ ${browser:-} ]]; then kill "$browser" 2>/dev/null || true; fi
  rm -rf -- "$tmp"
}
trap cleanup_test EXIT
# Optionally exercise the exact release archive instead of a synthetic upgrade.
if [[ -n ${3:-} ]]; then
  archive=$(realpath "$3")
  (cd "$(dirname "$archive")" && sha256sum -c "$(basename "$archive").sha256")
  cp "$archive" "$tmp/"
fi
for v in v1.0.2 v1.0.3; do
  CGO_ENABLED=0 GOOS=linux go build -buildvcs=false -trimpath -ldflags "-X main.playerVersion=$v" -o "$tmp/$v" ./gateway
done
node tests/update-browser.mjs "$tmp/test.sock" &
browser=$!
for n in {1..80}; do [[ ! -S $tmp/test.sock ]] || break; sleep 0.1; done
test -S "$tmp/test.sock"
docker run --rm -i --network host -v /usr:/usr:ro --tmpfs /usr/local/bin:exec \
  -v /var/run/docker.sock:/var/run/docker.sock -v "$old:/old.run:ro" -v "$new:/new.run:ro" \
  -v "$PWD/tests/update.py:/test.py:ro" -v "$tmp:$tmp" -w "$tmp" debian:13 bash -se <<'TEST'
set -eu
owner=$(stat -c %u:%g .)
chown root:root .
cleanup() {
  if [[ -f app/.env ]] && grep -Eq '^COMPOSE_PROJECT_NAME=music-[a-f0-9-]+$' app/.env; then
    (cd app && docker compose --profile player down)
  fi
  chown -R "$owner" .
}
trap cleanup EXIT
python3 -I /test.py
TEST
wait "$browser"
browser=

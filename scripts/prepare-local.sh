#!/usr/bin/env bash
# Build an isolated local runtime without copying working data or credentials.
set -euo pipefail
cd "$(dirname "$0")/.."
umask 077
runtime=$(mktemp -d "${TMPDIR:-/tmp}/yitai-music.XXXXXXXX")
npm run build -- --outDir "$runtime/dist" --emptyOutDir >&2
bash scripts/build-api.sh "$runtime/player-api"
cp compose.yaml compose.proxy.yaml compose.ip.yaml ip.conf.template nginx.conf "$runtime/"
chmod -R a+rX "$runtime/dist"
chmod a+r "$runtime/nginx.conf"
cp scripts/start-local.sh "$runtime/start.sh"
cp scripts/update.py scripts/manage.sh scripts/menu.sh scripts/panel.py scripts/bootstrap.py "$runtime/"
cp docs/本机运行.md "$runtime/README.md"
cp LICENSE "$runtime/"
# Retain the notices from the actual build inputs. Docker images are not bundled.
goroot=$(go env GOROOT)
{
  printf 'Audio conversion licenses and source links: dist/audio-licenses.txt\n\n'
  printf 'Vue / @vue (runtime, reactivity, shared)\n'
  cat node_modules/vue/LICENSE
  printf '\n@lucide/vue\n'
  cat node_modules/@lucide/vue/LICENSE
  printf "\nQuickJS / quickjs-emscripten\n"
  cat node_modules/@jitl/quickjs-singlefile-cjs-release-sync/LICENSE
  printf "\njs-md5\n"
  cat node_modules/js-md5/LICENSE.txt
  printf '\nGo runtime and standard library (%s)\n' "$(go env GOVERSION)"
  cat "$goroot/LICENSE"
  for file in "$goroot"/src/vendor/golang.org/x/*/LICENSE; do
    [[ -f "$file" ]] || continue
    printf '\n%s\n' "${file#"$goroot"/src/vendor/}"
    cat "$file"
  done
} > "$runtime/THIRD_PARTY_NOTICES.txt"
(
  cd "$runtime"
  find dist -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum > SHA256SUMS
  sha256sum player-api compose.yaml compose.proxy.yaml compose.ip.yaml ip.conf.template nginx.conf start.sh manage.sh menu.sh panel.py bootstrap.py update.py README.md LICENSE THIRD_PARTY_NOTICES.txt >> SHA256SUMS
  # Include worker, backend, scripts and documentation even if HTML is unchanged.
  sha256sum SHA256SUMS | cut -c1-16 > BUILD_ID
  sha256sum BUILD_ID >> SHA256SUMS
)
printf '%s\n' "$runtime"

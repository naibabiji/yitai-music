#!/usr/bin/env bash
# Package only the verified isolated runtime. No site or account data.
set -euo pipefail
cd "$(dirname "$0")/.."
umask 077
runtime=$(bash scripts/prepare-local.sh)
arch=$(go env GOARCH)
id=$(cat "$runtime/BUILD_ID")
version=$(node -p "require('./package.json').version")
name="yitai-music-v$version-linux-$arch-$id.tar.gz"
mkdir -p artifacts
(
  cd "$runtime"
  sha256sum --check --quiet SHA256SUMS
  tar --sort=name --owner=0 --group=0 --numeric-owner --mtime=@0 -cf - .
) | gzip -n > "$runtime.tar.gz"
mv "$runtime.tar.gz" "artifacts/$name"
(cd artifacts && sha256sum "$name" > "$name.sha256" && sha256sum -c "$name.sha256" >&2)
printf '%s\n' "$PWD/artifacts/$name"
# Self-contained installer for the same target, no remote script execution.
case $arch in
  amd64) machine=x86_64 ;;
  arm64) machine=aarch64 ;;
  *) echo '此架构仅生成压缩包' >&2; exit 0 ;;
esac
installer=${name%.tar.gz}.run
digest=$(cut -d' ' -f1 "artifacts/$name.sha256")
{
  sed -e "s/@MACHINE@/$machine/g" -e "s/@DIGEST@/$digest/g" scripts/installer.sh
  cat "artifacts/$name"
} > "artifacts/$installer"
(cd artifacts && sha256sum "$installer" > "$installer.sha256" && sha256sum -c "$installer.sha256" >&2)

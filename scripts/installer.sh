#!/usr/bin/env bash
# The release archive follows this executable header.
set -euo pipefail
umask 077
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
(( EUID == 0 )) || { echo '请以 root 运行一键安装包。' >&2; exit 1; }
[[ $(uname -m) == '@MACHINE@' ]] || { echo '安装包的处理器架构不匹配。' >&2; exit 1; }
work=$(mktemp -d /root/ytmusic-install.XXXXXXXX)
trap 'rm -rf -- "$work"' EXIT
offset=$(awk '/^__ARCHIVE_BELOW__$/ {print NR+1; exit}' "$0")
tail -n +"$offset" "$0" > "$work/release.tar.gz"
echo "@DIGEST@  $work/release.tar.gz" | sha256sum -c --quiet -
tar --no-same-owner -xzf "$work/release.tar.gz" -C "$work"
(cd "$work" && sha256sum -c --quiet SHA256SUMS)
if [[ ${1:-} == update ]]; then
  cd "${2:-/opt/yitai-music}"
  python3 -I "$work/update.py" bootstrap
else
  bash "$work/menu.sh" install
fi
exit 0
__ARCHIVE_BELOW__

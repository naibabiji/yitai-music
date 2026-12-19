#!/usr/bin/env bash
# Exercise failure paths without network, host files or the Docker socket.
set -euo pipefail
docker run --rm -i --network none -v "$PWD/scripts/install.sh:/online.sh:ro" debian:13 bash -se <<'TEST'
set -euo pipefail
sed '$d' /online.sh >/functions
source /functions
apt-get() {
  echo "$*" >>/changes
  if [[ $1 == -s ]]; then echo "${simulation:-}"; fi
}
docker() {
  case "$1 ${2:-}" in
    'context inspect') echo "${endpoint_test:-unix:///var/run/docker.sock}" ;;
    'info '*) [[ ${offline:-no} == no ]] ;;
    'compose version') [[ ${plugin:-yes} == yes ]] ;;
    'compose up') echo '  --wait    wait for health' ;;
    *) exit 92 ;;
  esac
}
curl() {
  while [[ $1 != -o ]]; do shift; done
  [[ ${network:-yes} == yes ]] || return 1
  echo 'touch /executed' > "$2"
}
expect_error() {
  local message=$1 result=0
  shift
  (set -e; "$@") >/result 2>&1 || result=$?
  [[ $result == 1 ]] && grep -q "$message" /result || { cat /result; exit 1; }
  ! compgen -G '/root/ytmusic-online.*' || exit 1
}
network=no expect_error 下载失败 main
expect_error 校验失败 main
mkdir /opt/yitai-music
expect_error 未覆盖 main
touch /usr/local/bin/ytmusic
expect_error 已有 main
uname() { echo aarch64; }
expect_error AMD64 main
unset -f uname
ID=debian
apt_ready=no
check_docker
offline=yes expect_error 无法连接 check_docker
endpoint_test=tcp://example.invalid expect_error 本机 check_docker
ID=fedora plugin=no expect_error 不自动安装 check_docker
(confirm '继续？' <<< n; exit 93)
[[ ! -e /executed && ! -e /changes ]]
dpkg-query() { echo 'install ok installed'; }
simulation='Inst docker-ce [28]' plugin=no expect_error 需要升级 check_docker <<< y
plugin=no check_docker <<< y
grep -q 'docker-compose-plugin' /changes
unset -f docker
work=$(mktemp -d)
VERSION_CODENAME=bookworm
install_engine <<< y
grep -q 'docker-ce docker-ce-cli' /changes
grep -q 'linux/debian bookworm stable' /etc/apt/sources.list.d/yitai-docker.list
ID=ubuntu VERSION_CODENAME=noble
expect_error '输入中断' install_engine </dev/null
echo '下载、校验、重复安装、架构、Docker、取消及模拟 APT 检查通过'
TEST

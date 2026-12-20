#!/usr/bin/env bash
# Standalone online installer. Keep the release URL and digest together.
set -euo pipefail
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
version=v1.1.2
asset=yitai-music-v1.1.2-linux-amd64-04a87d013ecd56dd.run
digest=259ffc189149ff46d003056ef521912a54ccbcb26c3e5c3d30a5b01f7e8d12c1
url=https://github.com/naibabiji/yitai-music/releases/download/$version/$asset

fail() { echo "一台音乐 · $*" >&2; exit 1; }
has() { command -v "$1" >/dev/null; }
confirm() {
  local choice
  while true; do
    printf '\n%s\n  直接回车继续，输入 n 后按回车取消 > ' "$1"
    IFS= read -r choice || fail '输入中断，已停止。'
    case "$choice" in
      ''|y|Y|yes|YES) return ;;
      n|N|no|NO) echo '已取消。'; exit 0 ;;
      *) echo '回车继续，输入 n 取消。' ;;
    esac
  done
}
download() {
  if has curl; then
    curl -q -fSL --proto '=https' --connect-timeout 15 --max-time 600 --retry 2 -o "$2" "$1"
  elif has wget; then
    wget --https-only --timeout=30 --tries=3 -O "$2" "$1"
  else
    fail '请先安装 curl 或 wget 后重试。'
  fi
}

apt_refresh() {
  [[ $apt_ready == yes ]] && return 0
  apt-get -o Acquire::Retries=2 update || fail '软件源更新失败，请检查网络、系统时间和软件源后重试。'
  apt_ready=yes
}
apt_install() {
  apt_refresh
  DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=2 install -y --no-remove --no-install-recommends "$@" ||
    fail "安装 $* 失败。请检查上方软件源、磁盘空间及软件包冲突提示。"
}
need_apt() {
  [[ $ID == debian || $ID == ubuntu ]] && has apt-get ||
    fail "当前系统不自动安装 $*。请先通过面板或系统软件管理器安装，再执行本命令。"
}
base_tools() {
  local missing=()
  has ss || missing+=(iproute2)
  has python3 || missing+=(python3)
  has flock && has nologin || missing+=(util-linux)
  has useradd || missing+=(passwd)
  has awk || missing+=(mawk)
  has find || missing+=(findutils)
  has gzip || missing+=(gzip)
  has tar || missing+=(tar)
  if (( ${#missing[@]} )); then
    need_apt "${missing[*]}"
    confirm "缺少系统工具 ${missing[*]}，现在安装吗？"
    apt_install "${missing[@]}"
  fi
  python3 -I -c 'import sys; sys.exit(sys.version_info < (3,7))' ||
    fail '需要 Python 3.7 或更高版本，请更新后重试。'
}

install_engine() {
  need_apt 'Docker 和 Compose v2'
  case "$ID:${VERSION_CODENAME:-}" in
    debian:bullseye|debian:bookworm|debian:trixie|ubuntu:jammy|ubuntu:noble|ubuntu:resolute|ubuntu:stonking) ;;
    *) fail '此系统版本请先通过面板或 Docker 官方指南安装 Docker 和 Compose v2。' ;;
  esac
  if has dockerd || has containerd || has runc || [[ -S /var/run/docker.sock || -d /var/lib/docker ]]; then
    fail '发现已有容器环境，请先通过原面板或安装渠道检查 Docker，避免替换现有服务。'
  fi
  local repo=https://download.docker.com/linux/$ID
  local key=/etc/apt/keyrings/yitai-docker.asc source=/etc/apt/sources.list.d/yitai-docker.list
  local add_repo=yes
  if grep -qs 'download.docker.com/linux/' /etc/apt/sources.list /etc/apt/sources.list.d/*.{list,sources}; then
    add_repo=no
  fi
  echo '将使用 Docker 官方 APT 源安装并启动 Docker 和 Compose。缺少该源时会添加签名密钥及软件源。'
  echo 'Docker 会配置容器网络和防火墙规则。取消或卸载播放器不会移除系统软件和软件源。'
  confirm '继续安装 Docker 吗？'
  if [[ $add_repo == yes ]]; then
    [[ ! -e $source && ! -L $source && ! -e $key && ! -L $key ]] ||
      fail "已有软件源文件或密钥，请检查 $source 和 $key。"
    download "$repo/gpg" "$work/docker.asc" || fail '无法下载 Docker 官方签名密钥，请检查到 download.docker.com 的连接。'
    printf 'deb [arch=amd64 signed-by=%s] %s %s stable\n' "$key" "$repo" "$VERSION_CODENAME" > "$work/docker.list"
    install -Dm644 "$work/docker.asc" "$key"
    install -Dm644 "$work/docker.list" "$source"
    apt_ready=no
  fi
  apt_install docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
  if ! docker info >/dev/null 2>&1 && has systemctl; then
    systemctl start docker || fail 'Docker 启动失败，请查看 systemctl status docker。'
  fi
}
check_docker() {
  if ! has docker; then
    install_engine
  else
    echo '已找到 Docker，将复用现有服务。'
  fi
  local endpoint package plan
  endpoint=$(docker context inspect --format '{{.Endpoints.docker.Host}}') ||
    fail '无法读取 Docker 连接设置，请检查 docker context ls。'
  [[ ${DOCKER_HOST:-$endpoint} == unix:///var/run/docker.sock || ${DOCKER_HOST:-$endpoint} == unix:///run/docker.sock ]] &&
    [[ $endpoint == unix:///var/run/docker.sock || $endpoint == unix:///run/docker.sock ]] ||
    fail '安装需要本机 Docker，请检查 DOCKER_HOST 和 docker context ls。'
  docker info >/dev/null || fail '无法连接 Docker。请在面板检查服务是否启动，或运行 systemctl status docker。'
  if ! docker compose version >/dev/null 2>&1; then
    need_apt 'Docker Compose v2'
    confirm '缺少 Compose 插件，尝试从现有软件源安装吗？'
    apt_refresh
    if dpkg-query -W -f='${Status}' docker-ce-cli 2>/dev/null | grep -qx 'install ok installed'; then
      package=docker-compose-plugin
    elif dpkg-query -W -f='${Status}' docker.io 2>/dev/null | grep -qx 'install ok installed'; then
      if [[ $ID == ubuntu ]]; then package=docker-compose-v2
      elif apt-cache show docker-compose 2>/dev/null | grep -E '^Version: ([0-9]+:)?[2-9]\.' >/dev/null; then package=docker-compose
      else fail '当前软件源缺少 Compose v2，请按 Docker 官方指南安装 Compose 插件。'; fi
    else
      fail '请通过原 Docker 安装渠道补装 Compose v2 后重试。'
    fi
    plan=$(LC_ALL=C apt-get -s --no-remove --no-install-recommends install "$package") ||
      fail "当前软件源无法安装 $package，请从原 Docker 安装渠道补装 Compose v2。"
    if grep -Eq '^Inst (docker[^ ]*|containerd[^ ]*|runc) \[' <<< "$plan"; then
      fail '补装 Compose 需要升级已有容器组件，请先通过原安装渠道更新。'
    fi
    apt_install "$package"
  fi
  docker compose up --help | grep -E -- '--wait( |$)' >/dev/null ||
    fail '当前 Compose 不支持等待服务就绪，请更新 Docker Compose 插件。'
}
main() {
  echo "一台音乐 $version · 在线安装"
  [[ $(uname -s) == Linux && $(uname -m) == x86_64 ]] ||
    fail "当前正式包只支持 Linux x86_64（AMD64），本机为 $(uname -sm)。"
  (( EUID == 0 )) || fail '请先执行 sudo -i 切换到 root，再粘贴安装命令。'
  case ${1:-install} in
    install)
      if [[ -e /usr/local/bin/ytmusic || -L /usr/local/bin/ytmusic ]]; then
        fail '已有 ytmusic 命令。已安装请运行 ytmusic 管理，多实例请使用离线包并指定新目录。'
      fi
      if [[ -e /opt/yitai-music || -L /opt/yitai-music ]]; then
        fail '已有 /opt/yitai-music，未覆盖。请检查原目录和 manage.sh。首次建号中断可在该目录运行 bash manage.sh initialize。'
      fi
      ;;
    update)
      [[ $version != v1.0.0 ]] || fail '当前公开安装包还不支持首次接入，请等待新版正式发行。'
      [[ ${2:-/opt/yitai-music} == /* ]] || fail '请提供原安装目录的绝对路径。'
      echo '首次接入将保留原曲库和配置，切换程序时播放会短暂中断。'
      ;;
    *) fail '请使用 install 全新安装，或使用 update 首次升级。' ;;
  esac
  ID=unknown
  if [[ -r /etc/os-release ]]; then . /etc/os-release; fi
  echo "系统 ${PRETTY_NAME:-Linux} · x86_64"
  work=$(mktemp -d /root/ytmusic-online.XXXXXXXX) || fail '无法创建临时目录，请检查 /root 权限和磁盘空间。'
  trap 'rm -rf -- "$work"' EXIT
  cd /root
  echo '正在从 GitHub 下载正式安装包…'
  download "$url" "$work/music.run" ||
    fail "下载失败，请检查 GitHub 连接或改用离线安装。下载地址 $url"
  printf '%s  %s\n' "$digest" "$work/music.run" | sha256sum -c --quiet - ||
    fail '安装包校验失败，已停止。请检查网络或代理后重新下载。'
  if [[ ${1:-} == update ]]; then
    bash "$work/music.run" update "${2:-/opt/yitai-music}"
    return
  fi
  echo '安装包校验通过，正在检查运行环境…'
  apt_ready=no
  base_tools
  check_docker
  echo '已有面板或网站请选择 1，安装后把域名反代到显示的本机地址并配置 HTTPS。'
  echo '空白 VPS 无域名可选 2，需要公网 IPv4 和空闲的 80 端口。选 3 仅本机可访问。'
  echo '首次安装可回车采用推荐目录和端口。外部曲库留空即可。管理员账号留空会生成账号和密码，请保存。'
  bash "$work/music.run" || fail '安装未完成。请查看上方提示，拉取镜像失败时请检查 Docker 网络。'
}
# Keep the terminal available to the release menu even when the script is piped.
{ main "$@" </dev/tty; }

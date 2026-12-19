#!/usr/bin/env bash
# Installed runtimes own their Compose project and settings. Never source .env.
set -euo pipefail
umask 077
base=$(cd "$(dirname "$0")" && pwd -P)
export LOCAL_UID=$EUID LOCAL_GID=$(id -g)
unset MUSIC_IPV4 MUSIC_HTTPS_PORT COMPOSE_PROJECT_NAME COMPOSE_FILE COMPOSE_ENV_FILES COMPOSE_DISABLE_ENV_FILE \
      PLAYER_PORT NAVIDROME_PORT YITAI_RESTART YITAI_MUSIC_DIR PLAYER_ALIAS PROXY_NETWORK YITAI_ADMIN_URL ONLINE_MUSIC_ENABLED
die() { echo "$*" >&2; exit 1; }
# Privileged control files must stay outside all business-writable directories.
root_path() {
  local path=$1 owner mode
  while [[ $path != / ]]; do
    read -r owner mode < <(stat -c '%u %a' -- "$path")
    [[ ! -L $path && $owner == 0 ]] && (( (8#$mode & 022) == 0 )) ||
      die "请使用 root 独占写权限的安装路径，检查 $path"
    path=$(dirname -- "$path")
  done
}
runtime_identity() {
  local user file
  if (( EUID == 0 )); then
    root_path "$base"
    for file in "$base"/{manage.sh,menu.sh,panel.py,bootstrap.py,update.py,.env,.ip.env,compose*.yaml,SHA256SUMS}; do
      if [[ -e $file || -L $file ]]; then
        [[ -f $file && ! -L $file && $(stat -c %u "$file") == 0 && -z $(find "$file" -maxdepth 0 -perm /022 -print) ]] ||
          die "请检查管理文件的属主和写权限 $file"
      fi
    done
    if [[ -f $base/.env ]]; then
      user=$(sed -n 's/^YITAI_RUN_USER=//p' "$base/.env")
      [[ $user =~ ^ytm-[a-f0-9]{12}$ ]] || die '缺少运行身份，请使用原维护用户或通过新版升级到新目录'
      LOCAL_UID=$(id -u "$user")
      LOCAL_GID=$(id -g "$user")
      (( LOCAL_UID > 0 && LOCAL_GID > 0 )) || die '业务服务不能使用 root 身份'
    fi
  fi
}
runtime_identity
ip_file=$base/.ip.env
compose() (
  cd "$base"
  if [[ -f $ip_file ]]; then
    docker compose --env-file .env --env-file "$ip_file" -f compose.yaml -f compose.ip.yaml --profile player "$@"
  else
    docker compose --profile player "$@"
  fi
)
verify() { (cd "$1" && sha256sum --check --quiet SHA256SUMS); }
doctor() {
  verify "$base"
  command -v flock >/dev/null || die '需要 util-linux 提供的 flock'
  command -v docker >/dev/null || die '未找到 Docker，请先安装 Docker 和 Compose v2'
  docker compose version || die '未找到 Docker Compose v2'
  docker info --format 'Docker {{.ServerVersion}}' || die '无法连接 Docker，请检查服务和当前用户权限'
  compose config --quiet
  echo '程序校验与 Compose 配置检查通过'
}
action_error() {
  printf '{"success":false,"code":"%s"}\n' "$1"
  die "$2"
}
# Lock the directory inode, so neither backup nor a replaced file can move the lock.
lock_dir() {
  local fd
  shopt -u varredir_close 2>/dev/null || true
  exec {fd}<"$1" || action_error PERMISSION_DENIED '无法打开维护目录'
  flock -n -E 75 "$fd" || {
    if [[ $? == 75 ]]; then action_error APP_BUSY '实例正在维护，请稍后重试'; fi
    action_error ACTION_FAILED '无法锁定维护目录，请检查 flock'
  }
  # The open descriptor stays with this shell until exit, including the backup trap.
}
declare -A states=()
check_owner() {
  [[ -f "$base/.env" ]] || action_error APP_NOT_INSTALLED '请在安装目录执行此操作。新安装请选择菜单中的安装选项。'
  local id ids row service state health owner
  ids=$(compose ps --all -q) || action_error RUNTIME_UNAVAILABLE '请检查 Docker 服务、配置及维护用户权限'
  for id in $ids; do
    row=$(docker inspect --format '{{index .Config.Labels "com.docker.compose.service"}}|{{.State.Status}}|{{if .State.Health}}{{.State.Health.Status}}{{end}}|{{index .Config.Labels "com.docker.compose.project.working_dir"}}' "$id") ||
      action_error RUNTIME_UNAVAILABLE '无法读取容器状态'
    IFS='|' read -r service state health owner <<<"$row"
    [[ $owner == "$base" ]] || action_error INSTANCE_MISMATCH '项目名已被其他目录使用，请检查 .env'
    case $service in
      player|music-api|navidrome|ip-https|ip-renew)
        if [[ ${states[$service]+set} || ( $state == running && $health && $health != healthy ) ]]; then
          state=degraded
        fi
        states[$service]=$state ;;
    esac
  done
}
json_status() {
  local required=(player music-api navidrome) service result
  local running=0 stopped=0 missing=0
  if [[ -f $ip_file ]]; then required+=(ip-https ip-renew); fi
  for service in "${required[@]}"; do
    case ${states[$service]-missing} in
      running) ((++running)) ;;
      exited|created) ((++stopped)) ;;
      missing) ((++missing)) ;;
      paused|restarting|dead|removing|degraded) ;;
      *) printf '%s\n' '{"success":true,"status":"unknown"}'; return ;;
    esac
  done
  if ((running == ${#required[@]})); then result=running
  elif ((stopped == ${#required[@]} || missing == ${#required[@]})); then result=stopped
  else result=degraded
  fi
  printf '{"success":true,"status":"%s"}\n' "$result"
}
music_dir() {
  local path
  path=$(compose config --environment | sed -n 's/^YITAI_MUSIC_DIR=//p') || return 1
  printf '%s\n' "${path:-$base/music}"
}
paths() {
  local library
  library=$(music_dir)
  printf '安装目录  %s\n曲库目录  %s\n数据目录  %s/data\n' "$base" "$library" "$base"
}
addresses() {
  local player admin
  if player=$(compose port player 8080 2>/dev/null) && [[ $player ]]; then
    printf '播放器    http://%s/\n' "$player"
  fi
  if admin=$(compose port navidrome 4533 2>/dev/null) && [[ $admin ]]; then
    printf '初始管理  http://%s/\n' "$admin"
  fi
  if [[ $player || $admin ]]; then
    echo '以上地址仅限服务器本机。已有管理员可直接登录播放器。'
    if [[ $player && $admin ]]; then
      printf '远程访问可在个人电脑执行（替换用户名和服务器地址）\nssh -N -L 18863:%s -L 18862:%s 用户名@服务器地址\n' "$player" "$admin"
      echo '保持连接，在电脑访问 http://127.0.0.1:18863/，未初始化时可在 http://127.0.0.1:18862/ 创建管理员'
    fi
  fi
  entry_status "${player:-}"
}
outside() {
  [[ $1 != "$2" && $1 != "$2/"* && $2 != / ]]
}
destination() {
  dest=$(realpath -m -- "$1")
  outside "$dest" "$base" || die '目标需在运行目录之外'
  [[ ! -e $dest && ! -L $dest ]] || die '目标已存在，请改用新目录，原文件未改动'
  if (( EUID == 0 )); then root_path "$(dirname -- "$dest")"; fi
  mkdir -- "$dest"
  lock_dir "$dest"
}
copy_release() {
  verify "$base"
  cp -a "$base"/{player-api,compose.yaml,compose.proxy.yaml,compose.ip.yaml,ip.conf.template,nginx.conf,dist,start.sh,manage.sh,menu.sh,panel.py,bootstrap.py,update.py,README.md,LICENSE,THIRD_PARTY_NOTICES.txt,SHA256SUMS,BUILD_ID} "$dest/"
}
isolate() {
  local id user library_new=no
  id=$(cat /proc/sys/kernel/random/uuid)
  printf 'COMPOSE_PROJECT_NAME=music-%s\nCOMPOSE_FILE=compose.yaml\nNAVIDROME_PORT=0\nPLAYER_PORT=%s\nYITAI_RESTART=unless-stopped\n' "$id" "${1:-0}" > "$dest/.env"
  if [[ ${2:-} ]]; then
    printf "YITAI_MUSIC_DIR='%s'\n" "$2" >> "$dest/.env"
    if [[ ! -d $2 ]]; then library_new=yes; fi
    mkdir -p -- "$2"
  else
    mkdir -p "$dest/music"
  fi
  mkdir -p "$dest/data"
  verify "$dest"
  if (( EUID == 0 )); then
    [[ -f $dest/bootstrap.py ]] || die '旧版备份请使用 upgrade 导入业务数据'
    user="ytm-${id:0:8}${id:9:4}"
    /usr/sbin/useradd --system --user-group --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin "$user"
    printf 'YITAI_RUN_USER=%s\n' "$user" >> "$dest/.env"
    chmod 755 "$dest/player-api"
    mkdir -p "$dest/sessions"
    chown -hR "$user:$user" "$dest/data" "$dest/sessions"
    if [[ -z ${2:-} ]]; then
      chown -hR "$user:$user" "$dest/music"
    elif [[ $library_new == yes ]]; then
      chown -h "$user:$user" "$2"
    else
      echo "已有外部曲库保留原权限，请确保 $user 可读写该目录"
    fi
  fi
  printf '已准备独立目录 %s，尚未启动\n管理命令  bash %q\n' "$dest" "$dest/manage.sh"
}
valid_port() {
  [[ $1 =~ ^(0|[1-9][0-9]{0,4})$ ]] && (( $1 <= 65535 )) || die '端口应为 1 到 65535，输入 0 自动分配'
}
port_free() {
  if [[ $1 != 0 ]] && command -v ss >/dev/null; then
    local used
    used=$(ss -H -ltn "sport = :$1")
    [[ -z $used ]] || die "${2:-端口 $1 已占用，请换用其他端口}"
  fi
}
recommend_port() {
  local port=$1
  command -v ss >/dev/null || die '自动推荐端口需要 ss，请安装 iproute2'
  local listeners
  listeners=$(ss -H -ltn | awk '{print $4}' | sed 's/.*://')
  while grep -qx "$port" <<<"$listeners"; do
    ((++port <= 65535)) || die '未找到可用端口'
  done
  echo "$port"
}
entry_status() {
  local player=${1:-}
  if [[ -f $base/.ip.env ]]; then
    local ip port
    ip=$(sed -n 's/^MUSIC_IPV4=//p' "$base/.ip.env")
    port=$(sed -n 's/^MUSIC_HTTPS_PORT=//p' "$base/.ip.env")
    printf 'IP 入口配置  https://%s:%s/  请核对 ip-https 和 ip-renew 运行状态\n' "$ip" "$port"
  fi
  if [[ -n $player ]]; then
    printf '同机反代上游  http://%s  使用独立域名根路径 /，由反代提供 HTTPS\n' "$player"
    if grep -qx 'PLAYER_PORT=0' "$base/.env"; then
      echo '当前端口动态分配，接入前请选菜单 5 设置固定端口。'
    fi
  fi
}
enable_ip() {
  local ip=$1 port=$2 n
  [[ $ip =~ ^([1-9][0-9]{0,2})\.(0|[1-9][0-9]{0,2})\.(0|[1-9][0-9]{0,2})\.(0|[1-9][0-9]{0,2})$ ]] || die '请输入公网 IPv4 地址'
  for n in "${BASH_REMATCH[@]:1}"; do ((n <= 255)) || die 'IPv4 地址无效'; done
  case $ip in
    10.*|127.*|192.168.*|169.254.*|172.1[6-9].*|172.2[0-9].*|172.3[01].*) die '需要公网 IPv4，不能使用内网地址' ;;
  esac
  valid_port "$port"
  [[ $port != 0 && $port != 80 ]] || die '请选择固定 HTTPS 端口，80 用于签发证书'
  [[ $3 == --agree-tos ]] || die '使用 IP 证书需同意 Let’s Encrypt 服务条款'
  [[ ! -e $base/.ip.env ]] || die 'IP 入口已配置，重新配置前请先切回反代'
  grep -qx 'COMPOSE_FILE=compose.yaml' "$base/.env" || die '请先按文档解除其他 Compose 入口配置'
  [[ $(compose ps --status running --services player) == player ]] || die '请先启动播放器'
  port_free 80 "公网 80 已占用，IP 证书无法独立验证。保留已有服务，请使用面板反代。"
  port_free "$port"
  local pending
  pending=$(mktemp "$base/.ip.pending.XXXXXXXX")
  printf 'MUSIC_IPV4=%s\nMUSIC_HTTPS_PORT=%s\n' "$ip" "$port" >"$pending"
  ip_file=$pending
  if ! compose run -T --rm --no-deps --service-ports --entrypoint certbot ip-renew certonly \
      --standalone --non-interactive --agree-tos --register-unsafely-without-email \
      --preferred-profile shortlived --ip-address "$ip" --cert-name "music-$ip" --keep-until-expiring; then
    unlink "$pending"
    die 'IP 证书申请失败。请检查公网 80 和 IPv4，播放器仍可通过本机端口使用。'
  fi
  mv "$pending" "$base/.ip.env"
  ip_file=$base/.ip.env
  if ! compose up -d --wait --wait-timeout 45 ip-https ip-renew; then
    disable_ip
    die '公网入口启动失败，已恢复本机访问'
  fi
  entry_status
}
disable_ip() {
  if [[ -f $base/.ip.env ]]; then
    compose rm -sf ip-https ip-renew
    unlink "$base/.ip.env"
    echo '已撤下 IP 入口及自动续签，保留本实例的证书卷。'
  fi
}
panel() (
  cd "$base" || exit 1
  [[ -f .env ]] || die '请在安装目录运行。'
  command -v python3 >/dev/null || die 'WP Panel 接入需要 Python 3，播放器可独立运行。'
  if [[ $1 == unregister ]]; then
    python3 -I -X utf8 panel.py unregister ""
    exit $?
  fi
  local live=''
  live=$(compose port player 8080 2>/dev/null) || live=''
  compose config --format json | python3 -I -X utf8 panel.py "$1" "$live"
)
panel_sync() {
  if [[ $1 == unregister ]]; then
    if [[ -f $base/.panel-receipt ]]; then
      panel unregister || echo '请在 WP Panel 手动核对并清理旧候选。' >&2
    else
      echo '没有登记回执，如有旧候选请在 WP Panel 手动移除。' >&2
    fi
  elif command -v wpp >/dev/null; then
    panel register || echo '登记未确认，可稍后用菜单 15 重试或用 14 复制 JSON 导入。' >&2
  else
    echo '未找到 wpp，可独立使用，或用菜单 14 复制接入信息。' >&2
  fi
}
change_port() {
  local port=$1 active previous tmp
  valid_port "$port"
  check_owner
  active=$(compose ps --status running --services player)
  if [[ $port != 0 && $active == player && $(compose port player 8080) == "127.0.0.1:$port" ]]; then
    addresses
    return
  fi
  echo '请先核对 WP Panel 等反代的旧入口，修改后需在面板确认切换。'
  port_free "$port"
  previous=$(mktemp "$base/.env.old.XXXXXXXX")
  tmp=$(mktemp "$base/.env.new.XXXXXXXX")
  cp "$base/.env" "$previous"
  awk '!/^[[:space:]]*PLAYER_PORT[[:space:]]*=/' "$previous" > "$tmp"
  printf 'PLAYER_PORT=%s\n' "$port" >> "$tmp"
  mv "$tmp" "$base/.env"
  if ! compose config --quiet || { [[ $active == player ]] && ! compose up -d --no-deps player; }; then
    mv "$previous" "$base/.env"
    if [[ $active == player ]]; then
      compose up -d --no-deps player || die '原配置已恢复，启动未成功，请检查 status 和 logs'
    fi
    die '端口修改失败，已恢复原配置'
  fi
  unlink "$previous"
  if [[ $active == player ]]; then
    addresses
  else
    echo '已保存，下一次启动时生效。'
  fi
  if [[ $port == 0 ]]; then panel_sync unregister; else panel_sync register; fi
  echo '请在 WP Panel 更新或停用旧网站入口，候选变动不会自动修改转发地址。'
}
restart=0
finish() {
  if ((restart)); then
    restart=0
    echo '恢复原实例运行' >&2
    compose start navidrome music-api player >&2 || die '原实例未能重新启动，请检查容器状态'
  fi
}
# A menu owns no lock while waiting for input. Each selected operation takes it.
case ${1:-menu} in
  menu|recommend|update) ;;
  *) lock_dir "$base" ;;
esac
case ${1:-menu} in
  initialize|start|restart|stop|status|port|ip|proxy|panel-register|panel-info)
    [[ ! -e $base/.uninstalled ]] || action_error APP_NOT_INSTALLED '实例已卸载，请从备份恢复到新目录' ;;
esac
case ${1:-menu} in
  menu)
    verify "$base"
    exec bash "$base/menu.sh"
    ;;
  panel-info) panel info ;;
  panel-register) check_owner; panel register ;;
  panel-unregister) panel unregister ;;
  doctor) doctor ;;
  update)
    (( EUID == 0 )) || die '请使用安装时的 root 身份更新。'
    cd "$base"
    echo '更新将保留配置和曲库，切换程序时播放会短暂中断。'
    exec python3 -I ./update.py update
    ;;
  check-update)
    verify "$base"
    check_owner
    compose exec -T music-api /player-api check-update
    ;;
  recommend) recommend_port 8863 ;;
  ip|proxy)
    verify "$base"
    check_owner
    if [[ $1 == ip ]]; then
      [[ $# == 4 ]] || die 'ip 公网IPv4 HTTPS端口 --agree-tos'
      enable_ip "$2" "$3" "$4"
    else
      disable_ip
      addresses
    fi
    ;;
  install|prepare)
    [[ $# -ge 2 && $# -le 4 ]] || die 'install 新目录 [播放器端口 [外部曲库目录]]'
    port=${3:-0}
    valid_port "$port"
    port_free "$port"
    verify "$base"
    library=''
    if [[ ${4:-} ]]; then
      library=$(realpath -m -- "$4")
      target=$(realpath -m -- "$2")
      outside "$target" "$library" && outside "$library" "$target" && outside "$base" "$library" && outside "$library" "$base" || die '外部曲库、程序包和安装目录应相互独立'
      [[ $library != *"'"* && $library != *$'\n'* && $library != *$'\r'* ]] || die '目录名不能包含单引号或换行'
      [[ ! -e $library || ( -d $library && -r $library && -w $library && -x $library ) ]] || die '请选择可读写的曲库目录'
    fi
    destination "$2"
    copy_release
    isolate "$port" "$library"
    if [[ $1 == prepare ]]; then
      touch "$dest/.initializing"
    elif [[ $port != 0 ]]; then
      base=$dest
      ip_file=$base/.ip.env
      panel_sync register
    else
      echo '动态端口不登记，需接入 WP Panel 时请用菜单 5 固定端口。'
    fi
    ;;
  initialize|start|restart)
    verify "$base"
    check_owner
    library=$(music_dir)
    [[ -d "$library" && -r "$library" && -x "$library" ]] || die "曲库不可用，请检查挂载路径 $library"
    if [[ $1 == initialize ]]; then
      [[ -f $base/.initializing ]] || die '此实例不需要首次初始化'
    elif [[ -f $base/.initializing ]]; then
      die '请先执行 bash manage.sh initialize 完成安装'
    fi
    mkdir -p -m 700 "$base/data" "$base/sessions" "$base/data/yitai-sources" "$base/data/yitai-access"
    if (( EUID == 0 )); then chown -h "$LOCAL_UID:$LOCAL_GID" "$base/data" "$base/sessions" "$base/data/yitai-sources" "$base/data/yitai-access"; fi
    mkdir -p -m 755 "$base/.update"
    if (( EUID == 0 )) && [[ ! -S $base/.update/trigger.sock && -d /run/systemd/system ]]; then
      (cd "$base" && python3 -I ./update.py enable) || echo '网页更新服务未启用，可使用 ytmusic update。' >&2
    fi
    compose config --quiet
    if [[ $1 == initialize ]]; then
      compose up -d navidrome
      credentials=$(python3 -I -X utf8 "$base/bootstrap.py" create "$(compose port navidrome 4533)")
      trap 'printf "%s\n" "$credentials"' EXIT
      unlink "$base/.initializing"
    fi
    if [[ $1 == restart ]]; then compose stop; fi
    compose up -d player
    if [[ -f $ip_file ]]; then compose up -d --wait --wait-timeout 45 ip-renew ip-https; fi
    if [[ $1 == initialize ]]; then
      player=$(compose port player 8080)
      python3 -I -X utf8 "$base/bootstrap.py" health "$player"
      if ! grep -qx 'PLAYER_PORT=0' "$base/.env"; then panel_sync register; fi
      printf '\n========================================\n'
      echo '  一台音乐安装成功 · 播放器已就绪'
      echo '========================================'
      printf '\n【访问与存储】\n播放器地址  http://%s\n' "$player"
      echo '仅限服务器本机访问，可用于同机反向代理。'
      printf '安装目录    %s\n曲库目录    %s\n' "$base" "$library"
      echo '在线音乐    已包含，默认关闭，不附带音源。'
      printf '\n【管理员登录】\n'
      # The EXIT trap also preserves generated credentials if startup fails.
    else
      addresses
    fi
    ;;
  stop)
    check_owner
    compose stop
    ;;
  status)
    if [[ ${2:-} == --json ]]; then
      check_owner 2>/dev/null
      json_status
      exit 0
    fi
    check_owner
    cat "$base/BUILD_ID"
    paths
    compose ps --all
    addresses
    ;;
  paths) paths ;;
  port)
    [[ $# == 2 ]] || die 'port 新端口'
    change_port "$2"
    ;;
  logs)
    check_owner
    compose logs --no-color --tail 60
    ;;
  uninstall)
    check_owner
    echo '请先解除 WP Panel 等反代的网站入口，撤销候选不会关闭网站。'
    if (( EUID == 0 )) && [[ -d /run/systemd/system ]]; then
      (cd "$base" && python3 -I ./update.py disable)
    fi
    # Reserve the marker before teardown so a read-only install cannot lose the guard.
    touch "$base/.uninstalled"
    compose down
    panel_sync unregister
    if (( EUID == 0 )) && [[ -f /usr/local/bin/ytmusic && ! -L /usr/local/bin/ytmusic ]] &&
       printf '#!/bin/bash\nexec /usr/bin/bash %q "$@"\n' "$base/manage.sh" | cmp -s - /usr/local/bin/ytmusic; then
      unlink /usr/local/bin/ytmusic
    fi
    echo '本实例容器已移除，安装目录、曲库、账号和配置均保留。要恢复服务，请从备份恢复到新目录。'
    ;;
  backup)
    if [[ $# == 1 ]]; then set -- backup "$base-backup-$(date +%Y%m%d-%H%M%S)"; fi
    [[ $# == 2 ]] || die 'backup 新备份目录'
    verify "$base"
    check_owner
    library=$(music_dir)
    [[ -d $library && -d $base/data ]] || die '找不到曲库或数据库目录'
    [[ ! -L $library && ! -L $base/data ]] || die '外部链接目录需另行备份'
    [[ $library == /* && $(realpath -- "$library") == "$library" ]] || die '请核对曲库绝对路径'
    if [[ $library != "$base/music" ]]; then
      outside "$base" "$library" && outside "$library" "$base" || die '外部曲库与安装目录重叠'
    fi
    ids=$(compose ps --all -q navidrome music-api)
    for id in $ids; do
      mounted=$(docker inspect --format '{{range .Mounts}}{{if eq .Destination "/music"}}{{.Source}}{{end}}{{end}}' "$id")
      [[ $mounted == "$library" ]] || die '当前挂载与配置的曲库不同，请检查 .env 后再备份'
    done
    outside "$(realpath -m -- "$2")" "$library" || die '备份不能放在曲库内'
    running=$(compose ps --status running --services player music-api navidrome | LC_ALL=C sort)
    [[ -z $running || $running == $'music-api\nnavidrome\nplayer' ]] || die '请检查服务状态，三项服务需均运行或均停止'
    destination "$2"
    trap finish EXIT
    if [[ -n $running ]]; then
      restart=1
      compose stop player music-api navidrome
    fi
    tar --exclude=./.update --exclude=./.yt-upgrade --exclude=./.uninstalled --exclude='./.panel-receipt*' --exclude=./.ip.env --exclude=./.ip.pending.* --exclude=./sessions --exclude=./music -cf "$dest/runtime.tar" -C "$base" .
    # Always restore into a private music/ directory, never the live external mount.
    tar --transform='flags=rh;s,^\.,./music,' -rf "$dest/runtime.tar" -C "$library" .
    finish
    (cd "$dest" && sha256sum runtime.tar > SHA256SUMS)
    echo "已备份 $dest"
    ;;
  restore|upgrade)
    [[ $# == 3 ]] || die "$1 备份目录 新目录"
    backup=$(realpath -- "$2")
    (cd "$backup" && grep -Eq '^[[:xdigit:]]{64}  runtime\.tar$' SHA256SUMS && sha256sum --check --quiet SHA256SUMS) || die 'runtime.tar 校验失败，请检查备份'
    destination "$3"
    if [[ $1 == restore ]]; then
      tar --exclude=./.update --exclude=./.yt-upgrade --exclude=./.uninstalled --exclude='./.panel-receipt*' -xpf "$backup/runtime.tar" -C "$dest"
    else
      copy_release
      tar -xpf "$backup/runtime.tar" -C "$dest" ./music ./data
    fi
    # Keep the documented legacy switch when rebuilding .env. Never source a backup.
    legacy_online=$(tar --occurrence=1 -xOf "$backup/runtime.tar" ./.env | awk '
      /^[[:space:]]*ONLINE_MUSIC_ENABLED[[:space:]]*=/ {
        enabled = ($0 ~ /^[[:space:]]*ONLINE_MUSIC_ENABLED[[:space:]]*=[[:space:]]*true[[:space:]]*$/)
      }
      END { if (enabled) print "true" }')
    isolate
    if [[ $legacy_online == true && ! -e $dest/data/yitai-access/online.json ]]; then
      echo 'ONLINE_MUSIC_ENABLED=true' >> "$dest/.env"
    fi
    ;;
  *) die '用法 bash manage.sh menu|update|check-update|panel-info|panel-register|panel-unregister|doctor|install|start|status|stop|restart|paths|port|ip|proxy|logs|backup|restore|upgrade|uninstall' ;;
esac

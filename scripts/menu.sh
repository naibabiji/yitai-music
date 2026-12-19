#!/usr/bin/env bash
# Keep user interaction separate. Every operation uses the same CLI entry point.
set -eu
base=$(cd "$(dirname "$0")" && pwd -P)
ask() {
  local answer
  if [[ ${2:-} ]]; then
    printf '\n%s [%s]\n  直接回车使用默认值，或输入%s后按回车 > ' "$1" "$2" "${3:-新值}" >&2
  else
    printf '\n%s > ' "$1" >&2
  fi
  IFS= read -r answer || exit 1
  printf '%s' "${answer:-${2:-}}"
}
manage() { bash "$base/manage.sh" "$@"; }
open_copy() {
  started=no
  base=$(cd "$1" && pwd -P)
  if [[ $(ask '现在启动该目录的服务？输入 y 后按回车启动，回车暂不启动') == [yY] ]]; then
    manage start || return 1
    started=yes
  fi
}
choose_mode() {
  echo '1  现有面板或反向代理' >&2
  echo '2  公网 IPv4 + HTTPS 端口（需要空闲的公网 80）' >&2
  echo '3  仅本机访问' >&2
  mode=$(ask '选择访问方式' 1 '编号')
  [[ $mode == 1 || $mode == 2 || $mode == 3 ]] || { echo '请选择 1、2 或 3'; return 1; }
}
ip_setup() {
  echo '将对公网开放播放器，80 用于证书签发及续签。请确认防火墙和服务商允许访问。'
  ip=$(ask '输入服务器公网 IPv4 后按回车，直接回车取消')
  [[ $ip ]] || return 0
  https=$(ask '公网 HTTPS 端口' 9443 '其他端口')
  echo '将向 Let’s Encrypt 提交 IP 申请公开证书。服务条款见 https://letsencrypt.org/repository/'
  if [[ $(ask '同意条款并启用公网入口请输入 y 后按回车，直接回车取消') == [yY] ]]; then
    manage ip "$ip" "$https" --agree-tos
  fi
}
quick_install() {
  command -v python3 >/dev/null || { echo '请先安装 Python 3。'; return 1; }
  manage doctor
  if command -v wpp >/dev/null; then echo '检测到 WP Panel，安装后将尝试登记，管理权限需单独批准。'; fi
  target=$(ask '新安装目录' /opt/yitai-music '其他绝对路径')
  target=$(realpath -m -- "$target")
  choose_mode
  recommended=$(manage recommend)
  port=$(ask '本机播放器端口' "$recommended" '其他端口')
  music=$(ask '输入外部曲库路径后按回车，直接回车使用安装目录下的 music')
  manage prepare "$target" "$port" "$music"
  base=$target
  if ! manage initialize; then
    echo "安装未完成，请检查 $base 中的服务状态。未建号时可在该目录重试 bash manage.sh initialize。" >&2
    return 1
  fi
  local command shortcut=/usr/local/bin/ytmusic
  if [[ -e $shortcut || -L $shortcut ]]; then
    printf -v command 'bash %q' "$base/manage.sh"
    echo '已有 ytmusic 命令，请使用下方命令管理本实例。'
  else
    mkdir -p /usr/local/bin
    (set -C; printf '#!/bin/bash\nexec /usr/bin/bash %q "$@"\n' "$base/manage.sh" > "$shortcut")
    chmod 700 "$shortcut"
    command=ytmusic
  fi
  printf '\n【日常管理】\n管理菜单  %s\n查看状态  %s status\n' "$command" "$command"
  printf '\n【下一步】\n'
  case $mode in
    1)
      if [[ $port == 0 ]]; then echo '请先用管理菜单 5 固定端口，再用新地址配置反向代理。'
      else echo '在面板将域名反向代理到上方播放器地址，配置 HTTPS 后用域名登录。'; fi
      ;;
    2) ip_setup ;;
    3) echo '仅限服务器本机访问。远程试听请按查看状态中的 SSH 提示操作。' ;;
  esac
}
if [[ ${1:-} == install ]]; then
  echo '一台音乐 · 全新安装'
  quick_install
  exit 0
fi
while true; do
  printf '\n一台音乐 · Yitai Music   %s\n当前目录  %s\n' "$(cat "$base/BUILD_ID")" "$base"
  if [[ -f $base/.env ]]; then
    echo '  1  查看状态和访问地址      2  启动'
    echo '  3  停止                    4  重启'
    echo '  5  修改播放器端口          6  查看曲库和数据目录'
    echo '  7  查看最近日志            8  备份'
    echo '  9  从备份恢复到新目录     10  用新版升级到新目录'
    echo ' 11  移除服务，保留数据     12  检查运行环境'
    echo ' 13  配置或切换访问方式'
    echo ' 14  查看并复制 WP Panel 接入 JSON'
    echo ' 15  重新登记到 WP Panel'
    if (( EUID == 0 )); then echo ' 16  检查更新                17  更新到最新正式版'; fi
    echo '  0  退出'
    choice=$(ask '输入编号后按回车，输入 0 退出') || exit 0
  else
    echo '  1  安装一台音乐            2  检查运行环境'
    echo '  3  从备份恢复原版本        4  从备份升级到此版本'
    echo '  0  退出'
    number=$(ask '输入编号后按回车，输入 0 退出') || exit 0
    case $number in
      0) exit 0 ;;
      1) choice=install ;;
      2) choice=12 ;;
      3) choice=9 ;;
      4) choice=10 ;;
      *) echo '请输入菜单中的编号'; continue ;;
    esac
  fi
  case $choice in
    0) exit 0 ;;
    install)
      if (( EUID == 0 )); then quick_install; exit 0; fi
      manage doctor || continue
      target=$(ask '新安装目录' "$HOME/yitai-music" '其他绝对路径')
      choose_mode || continue
      recommended=$(manage recommend) || continue
      port=$(ask '本机播放器端口（输入 0 动态分配）' "$recommended")
      echo '曲库留空使用安装目录中的 music。选择已有目录后，管理员可直接修改、删除其中的歌曲。'
      music=$(ask '输入外部曲库路径后按回车，直接回车使用默认曲库')
      if manage install "$target" "$port" "$music"; then
        if ! open_copy "$target"; then echo '启动未成功，可检查日志后重试。'
        elif [[ $mode == 2 && $started == yes ]]; then ip_setup || continue
        elif [[ $mode == 2 ]]; then echo '启动后可通过菜单 13 启用 IP 入口。'; fi
      fi
      ;;
    1) manage status || continue ;;
    2) manage start || continue ;;
    3) manage stop || continue ;;
    4) manage restart || continue ;;
    5)
      echo '修改时会重建正在运行的网页服务，播放可能中断。请先核对 WP Panel 等反代的旧入口，改后需同步调整。'
      port=$(ask '输入新端口后按回车（0 自动分配），直接回车取消')
      if [[ $port ]]; then manage port "$port" || continue; fi
      ;;
    6) manage paths || continue ;;
    7) echo '日志可能包含个人信息，请勿直接公开。'; manage logs || continue ;;
    8)
      echo '备份期间将短暂停机，包含账号、配置和全部歌曲。'
      path=$(ask '新备份目录' "$base-backup-$(date +%Y%m%d-%H%M%S)")
      manage backup "$path" || continue
      ;;
    9|10)
      program=$base
      mode=restore
      if [[ $choice == 10 ]]; then
        mode=upgrade
        if [[ -f "$base/.env" ]]; then
          program=$(ask '输入已校验并解压的新版程序目录后按回车，直接回车取消')
          [[ $program ]] || continue
        fi
      fi
      echo '原目录保持不变。新副本使用独立曲库和随机本机端口，需预留完整副本空间。'
      archive=$(ask '输入可信备份目录后按回车，直接回车取消')
      [[ $archive ]] || continue
      target=$(ask '新副本目录' "$base-$mode-$(date +%Y%m%d-%H%M%S)")
      # The new release locks itself and the target. Also lock the source instance.
      if [[ ! "$program" -ef "$base" ]]; then
        flock -n -E 75 "$base" bash "$program/manage.sh" "$mode" "$archive" "$target" || {
          if [[ $? == 75 ]]; then echo '实例正在维护，请稍后重试'; fi
          continue
        }
      elif ! manage "$mode" "$archive" "$target"; then
        continue
      fi
      open_copy "$target" || echo '启动未成功，请检查运行环境。'
      ;;
    11)
      echo '卸载后旧目录不能再启动，保留歌曲和账号。请先备份并解除网站入口及管理授权。'
      manage uninstall || continue
      ;;
    12) manage doctor || continue ;;
    14) manage panel-info || continue ;;
    15) manage panel-register || continue ;;
    16) manage check-update || continue ;;
    17) manage update || continue ;;
    13)
      choose_mode || continue
      if [[ $mode == 2 ]]; then
        ip_setup || continue
      else
        if [[ -f $base/.ip.env ]]; then
          echo '将停止 IP 入口和续签。建议先验证新反代可用。'
          [[ $(ask '输入 y 后按回车切换，回车取消') == [yY] ]] || continue
        fi
        manage proxy || continue
      fi
      ;;
    *) echo '请输入菜单中的编号' ;;
  esac
done

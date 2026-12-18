#!/usr/bin/env bash
# Exercise a trusted extracted release using local test certificates and loopback ports only.
set -euo pipefail
release=$(realpath "$1")
root=$(mktemp -d)
export root
export docker_bin=$(command -v docker)
unset COMPOSE_FILE COMPOSE_PROJECT_NAME COMPOSE_ENV_FILES MUSIC_IPV4 MUSIC_HTTPS_PORT
app=$root/app
manage() { bash "$app/manage.sh" "$@"; }
cleanup() {
  if [[ -f $app/.env ]] && grep -Eq '^COMPOSE_PROJECT_NAME=music-[a-f0-9-]+$' "$app/.env"; then
    (cd "$app"; "$docker_bin" compose --profile player -f compose.yaml -f compose.ip.yaml --env-file .env --env-file "$root/settings" down -v --remove-orphans)
  fi
  rm -rf -- "$root"
}
trap cleanup EXIT
mkdir "$root/bin" "$root/certs"
printf '#!/bin/sh\nexit 1\n' > "$root/bin/wpp"
chmod +x "$root/bin/wpp"
cat >"$root/settings" <<'EOF'
MUSIC_IPV4=192.0.2.10
MUSIC_HTTPS_PORT=9443
EOF
cat >"$root/bin/docker" <<'EOF'
#!/usr/bin/env bash
set -eu
args=()
for arg; do
  args+=("$arg")
  if [[ $arg == compose.ip.yaml ]]; then args+=(-f "$root/offline.yaml"); fi
done
exec "$docker_bin" "${args[@]}"
EOF
cat >"$root/offline.yaml" <<EOF
services:
  ip-renew:
    ports: !override ["127.0.0.1:0:80"]
    volumes:
      - $root/mock:/usr/local/bin/certbot:ro
      - $root/certs:/test:ro
  ip-https:
    ports: !override ["127.0.0.1:0:443"]
EOF
cat >"$root/mock" <<'EOF'
#!/bin/sh
set -eu
case $1 in
  renew) test "$4" = "$CERT_NAME"; touch /etc/letsencrypt/checked; exit ;;
  certonly) test -e /test/allow || exit 2 ;;
  *) exit 1 ;;
esac
dest=/etc/letsencrypt/live/$CERT_NAME
mkdir -p "$dest"
cp /test/*.pem "$dest/"
EOF
chmod +x "$root/mock" "$root/bin/docker"
export PATH="$root/bin:$PATH"
issue() {
  openssl req -x509 -days 1 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -subj /CN=localhost \
    -addext 'subjectAltName=IP:127.0.0.1' -keyout "$root/certs/privkey.pem" -out "$root/certs/fullchain.pem" 2>/dev/null
}
issue
printf '1\n%s\n1\n\n\ny\n0\n' "$app" | bash "$release/manage.sh"
cd "$app"
grep -Eq '^PLAYER_PORT=[1-9][0-9]*$' .env
manage status | grep '同机反代上游'
if manage ip 10.0.0.1 9443 --agree-tos; then exit 1; fi
# The offline overlay maps BOTH ports to random loopback sockets.
cat >"$root/bin/ss" <<'EOF'
#!/bin/sh
exit 0
EOF
chmod +x "$root/bin/ss"
if manage ip 192.0.2.10 9443 --agree-tos 2>"$root/failed"; then exit 1; fi
grep '证书申请失败' "$root/failed" || { cat "$root/failed"; exit 1; }
test ! -e .ip.env
touch "$root/certs/allow"
printf '13\n2\n192.0.2.10\n9443\ny\n0\n' | manage
test -f .ip.env
entry() { docker compose --env-file .env --env-file .ip.env -f compose.yaml -f compose.ip.yaml --profile player "$@"; }
entry exec -T ip-renew test -e /etc/letsencrypt/checked
health() {
  local endpoint
  endpoint=$(entry port ip-https 443)
  [[ $endpoint == 127.0.0.1:* ]]
  curl -fsS --noproxy '*' --max-time 5 --cacert "$root/certs/fullchain.pem" "https://$endpoint/api/health" | grep -qx true
}
for n in {1..12}; do if health; then break; fi; sleep 1; done
health
echo 'IP 入口、固定上游、模拟签发失败回退、续签调用通过'
issue
entry exec -T ip-renew certbot certonly
manage backup "$root/backup"
tar tf "$root/backup/runtime.tar" >"$root/items"
if grep -E '(^|/)(\.ip.env|privkey.pem)$' "$root/items"; then exit 1; fi
for n in {1..36}; do if health 2>/dev/null; then break; fi; sleep 2; done
health
echo '换证自动重载和备份隔离通过'
manage proxy
test ! -e .ip.env
manage status | grep '同机反代上游'
test -s data/navidrome.db
echo '撤下公网入口并保留数据通过'

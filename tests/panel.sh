#!/usr/bin/env bash
# Run against an extracted release. Never contact a real panel.
set -euo pipefail
release=$(realpath "$1")
root=$(mktemp -d)
trap 'rm -rf -- "$root"' EXIT
export PATH="$root:$PATH"
app=$root/app
manage() { bash "$app/manage.sh" "$@"; }
cat > "$root/wpp" <<'PY'
#!/usr/bin/env python3
import json, os, sys
from pathlib import Path
assert sys.argv[1::2] == ['app','--stdin']
payload=json.load(sys.stdin)
state=Path('.mock')
rev=4503599627370489
if os.getenv('FAIL'):
    print('{"success":false,"code":"REGISTRATION_CONFLICT"}')
    sys.exit(1)
if sys.argv[2]=='register':
    if state.exists():
        old,rev=json.loads(state.read_text())
        rev+=int(old!=payload)
    state.write_text(json.dumps([payload,rev]))
else:
    old,rev=json.loads(state.read_text())
    assert payload==dict(app_id='yitai-music',instance_id=old['application']['instance_id'],revision=rev)
    state.unlink()
print(json.dumps(dict(success=True,id='reg-00000000-1111-2222-3333-444444444444',revision=rev)))
sys.exit(int(os.getenv('OFFLINE','0')))
PY
chmod +x "$root/wpp"
port=$(bash "$release/manage.sh" recommend)
bash "$release/manage.sh" install "$app" "$port"
receipt=$app/.panel-receipt
cp "$receipt" "$root/original"
manage panel-info > "$root/info"
python3 - "$root/info" "$port" "$app" <<'PY'
import json,sys,pwd,os
from pathlib import Path
p=Path(sys.argv[3])
m=json.load(open(sys.argv[1]))
assert m['upstream']==dict(host_mode='original',url='http://127.0.0.1:'+sys.argv[2])
assert m['application']['version']==(p/'BUILD_ID').read_text().strip()
assert m['health']['expect']['value'] is True
assert m['management']==dict(suggested_user=pwd.getpwuid(os.getuid()).pw_name,
    working_directory=str(p),program='/usr/bin/bash',arguments=['./manage.sh'],
    actions=dict(status=['status','--json'],start=['start'],stop=['stop'],restart=['restart']),
    status_format='json-v1')
assert json.loads((p/'.mock').read_text())[0]==m
PY
if [[ ${2:-} ]]; then
  python3 -c 'import json,jsonschema,sys; jsonschema.validate(*(json.load(open(p)) for p in sys.argv[1:]))' "$root/info" "$2"
fi
# Exercise future states and runtime failure without leaking diagnostic output.
mkdir "$root/mock-runtime"
cat > "$root/mock-runtime/docker" <<'MOCK'
#!/usr/bin/env bash
case "$1" in
  compose) echo player ;;
  inspect) printf 'player|future-state||%s\n' "$mock_app" ;;
esac
MOCK
chmod +x "$root/mock-runtime/docker"
status=$(mock_app=$app PATH="$root/mock-runtime:$PATH" manage status --json)
test "$status" = '{"success":true,"status":"unknown"}'
if DOCKER_HOST="unix://$root/missing.sock" DOCKER_CONTEXT='' manage status --json > "$root/result"; then exit 1; fi
test "$(cat "$root/result")" = '{"success":false,"code":"RUNTIME_UNAVAILABLE"}'
manage panel-register
cmp "$receipt" "$root/original"
OFFLINE=1 bash "$release/manage.sh" install "$root/offline" "$port"
test ! -e "$root/offline/.panel-receipt"
manage port "$(bash "$release/manage.sh" recommend | awk '{print $1+1000}')"
grep -q 4503599627370490 "$receipt"
manage backup "$root/bak"
for action in restore upgrade; do
  bash "$release/manage.sh" "$action" "$root/bak" "$root/$action"
  test ! -e "$root/$action/.panel-receipt"
  ! grep -Fx "$(head -1 "$app/.env")" "$root/$action/.env" || exit 1
  if bash "$root/$action/manage.sh" panel-info >"$root/out"; then exit 1; fi
  test ! -s "$root/out"
done
FAIL=1 manage uninstall
test -s "$receipt"
manage panel-unregister
test ! -e "$receipt"
test ! -e "$app/.mock"
if manage panel-register; then exit 1; fi
if manage start; then exit 1; fi
bash "$root/upgrade/manage.sh" port "$port"
test -s "$root/upgrade/.panel-receipt"
bash "$root/upgrade/manage.sh" uninstall
test ! -e "$root/upgrade/.panel-receipt"
test ! -e "$root/upgrade/.mock"
echo '登记、重复、离线、改端口、恢复、升级、冲突与撤销通过'

if [[ ${3:-} ]]; then
  previous=$(realpath "$3")
  app=$root/previous
  bash "$previous/manage.sh" install "$app" "$port"
  manage panel-info > "$root/before"
  for source in "$release" "$previous"; do
    # Rehearse an empty non-root M037 install with trusted unpacked releases.
    flock -n "$app" cp -a "$source"/. "$app/"
    (cd "$app"; sha256sum --check --quiet SHA256SUMS)
    manage panel-register
    manage panel-info > "$root/after"
    python3 - "$root" "$app" "$source" "$release" <<'PY'
import json,sys
from pathlib import Path
root,app,source,release=map(Path,sys.argv[1:])
old,new=[json.loads((root/f).read_text()) for f in ('before','after')]
assert old['application']['instance_id']==new['application']['instance_id']
assert old['upstream']==new['upstream']
assert new['application']['version']==(source/'BUILD_ID').read_text().strip()
assert ('management' in new)==(source==release)
assert json.loads((app/'.mock').read_text())[0]==new
PY
  done
  cmp "$root/before" "$root/after"
  manage uninstall
  echo '旧版原地更新、回退、实例身份和上游保持通过'
fi

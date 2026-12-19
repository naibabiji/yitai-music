#!/usr/bin/env bash
# Local development only. Trusted package and Docker daemon, isolated users and paths.
set -euo pipefail
installer=$(realpath "$1")
test -f "$installer"
# Optional end-to-end check with the pinned release and local download fixture.
online=${2:-no}
root=$(mktemp -d "$PWD/artifacts/root-rehearsal.XXXXXXXX")
trap 'rmdir "$root"' EXIT
docker run --rm -i --network host -v /usr:/usr:ro --tmpfs /usr/local/bin:exec \
  -v /var/run/docker.sock:/var/run/docker.sock -v "$installer:/installer.run:ro" \
  -v "$PWD/scripts/install.sh:/online.sh:ro" -e "online=$online" \
  -v "$root:$root" -e "testroot=$root" debian:13 bash -se <<'TEST'
set -euo pipefail
umask 077
owner=$(stat -c %u:%g "$testroot")
chown root:root "$testroot"
cleanup() {
  for path in "$testroot"/copy-*; do
    if [[ -f $path/.env ]] && grep -Eq '^COMPOSE_PROJECT_NAME=music-[a-f0-9-]+$' "$path/.env"; then
      bash "$path/manage.sh" uninstall >/dev/null
    fi
  done
  rm -rf -- "$testroot"/copy-*
  chown "$owner" "$testroot"
}
trap cleanup EXIT
if [[ $online == online ]]; then
  cat > /usr/local/bin/curl <<'CURL'
#!/bin/bash
while [[ $# -gt 1 && $1 != -o ]]; do shift; done
[[ $1 == -o ]] || exit 1
cp /installer.run "$2"
CURL
  chmod 755 /usr/local/bin/curl
fi
for mode in auto custom; do
  export app=$testroot/copy-$mode
  python3 - "$mode" <<'PY'
import http.client,json,os,re,secrets,subprocess as sp,sys
from pathlib import Path
app=Path(os.environ["app"])
password=secrets.token_urlsafe(18)
manual=sys.argv[1]=="custom"
answers=[str(app),"1" if manual else "","0" if manual else "",""]+(["testadmin",password,"wrong",password,password] if manual else [""])
cmd=["bash","/installer.run"]
if not manual and os.environ["online"]=="online":
    cmd=["script","-qec","cat /online.sh | bash","/dev/null"]
r=sp.run(cmd,input="\n".join(answers)+"\n",capture_output=True,text=True)
if r.returncode:
    print(r.stderr[-1100:])
    raise SystemExit("安装失败")
name=re.search(r"管理员账号  (\S+)",r.stdout)[1]
if manual:
    assert name=="testadmin" and password not in r.stdout+r.stderr
else:
    password=re.search(r"管理员密码  (\S+)",r.stdout)[1]
def run(*args):
    return sp.check_output(args,cwd=app,text=True).strip()
if not manual:
    m=json.loads(run("bash","manage.sh","panel-info"))
    assert m["management"]["suggested_user"]=="root" and m["management"]["working_directory"]==str(app)
port=int(run("docker","compose","--profile","player","port","player","8080").split(":")[-1])
if (app/"BUILD_ID").read_text().strip() != "f49bb9925607fde5":
    prompts=r.stdout+r.stderr
    for label,kind in [("新安装目录","其他绝对路径"),("选择访问方式","编号"),("本机播放器端口","其他端口")]:
        assert re.search(label+r" \[.+?\]\s+直接回车使用默认值，或输入"+kind+"后按回车 > ",prompts),label
    assert "直接回车自动生成账号和密码" in prompts
    if manual:
        assert "请再次输入相同密码后按回车" in prompts
        assert "两次输入不一致" in prompts and "先用管理菜单 5 固定端口" in prompts
    else:
        assert r.stdout.count(password)==1 and "在面板将域名反向代理" in r.stdout
    summary=r.stdout.split("一台音乐安装成功")[1]
    for label in ["【访问与存储】","【管理员登录】","【日常管理】","【下一步】",f"http://127.0.0.1:{port}",str(app/"music"),"在线音乐    已包含，默认关闭"]:
        assert label in summary,label
    assert "初始管理" not in summary and "ssh -N" not in summary
c=http.client.HTTPConnection("127.0.0.1",port,timeout=8)
c.request("POST","/api/login",json.dumps(dict(username=name,password=password)),{"X-Yitai":"1","Content-Type":"application/json"})
assert json.load(c.getresponse())["admin"] is True
assert run("bash","manage.sh","status","--json")=='{"success":true,"status":"running"}'
for f in [".env","compose.yaml","manage.sh","panel.py","bootstrap.py","player-api"]:
    st=(app/f).stat()
    assert st.st_uid==0 and not (st.st_mode & 0o022)
    assert password.encode() not in (app/f).read_bytes()
uid=(app/"data").stat().st_uid
assert uid and all((app/f).stat().st_uid==uid for f in ["music","sessions"])
for service in ["navidrome","music-api","player"]:
    cid=run("docker","compose","--profile","player","ps","-q",service)
    user=run("docker","inspect","--format","{{.Config.User}}",cid)
    assert int(user.split(":")[0]) == (101 if service=="player" else uid)
print(sys.argv[1],"管理员登录、目录属主、非 root 服务、状态 JSON 通过")
PY
  env -i PATH=/usr/local/bin:/usr/bin:/bin HOME=/root USER=root LOGNAME=root LANG=C.UTF-8 ytmusic status --json
  ytmusic stop >/dev/null
  ytmusic status --json | grep -q stopped
  ytmusic start >/dev/null
  ytmusic status --json | grep -q running
  ytmusic uninstall >/dev/null
  test ! -e /usr/local/bin/ytmusic
done
TEST

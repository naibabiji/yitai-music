"""Real local containers. Substitute GitHub package transport and systemd activation."""
import hashlib
import http.client
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import socket
import subprocess as sp
import tarfile

root = Path.cwd()
app = root / "app"
result = sp.run(["bash", "/old.run"], input=f"{app}\n1\n\n\n\n", text=True, capture_output=True)
if result.returncode:
    raise SystemExit("旧包安装失败")
user, password = [re.search(label+r"  (\S+)",result.stdout)[1] for label in ("管理员账号","管理员密码")]
os.chdir(app)
port = int(re.search(r"PLAYER_PORT=(\d+)",Path(".env").read_text())[1])
headers = {"X-Yitai":"1","Content-Type":"application/json"}
def api(action, data=None, expected=200):
    c=http.client.HTTPConnection("127.0.0.1",port,timeout=12)
    c.request("POST","/api/"+action,json.dumps(data or {}),headers)
    response=c.getresponse()
    assert response.status==expected,(action,response.status)
    if action=="login":
        headers["Cookie"]=response.getheader("Set-Cookie").split(";")[0]
    body=json.load(response)
    c.close()
    return body

headers["X-Yitai-Account"]=api("login",dict(username=user,password=password))["scope"]
settings=Path(".env").read_bytes()
Path("music/probe.lrc").write_text("test")
sp.run(["bash","/new.run","update",str(app)],check=True)
assert api("session")["playerVersion"]=="v1.0.1"
api("setOnline",{"enabled":True})
spec=importlib.util.spec_from_file_location("updater",app/"update.py")
u=importlib.util.module_from_spec(spec)
spec.loader.exec_module(u)
u.setup()
for suffix,contents in u.units().items():
    (root/(u.UNIT+suffix)).write_text(contents)

sock=socket.socket(socket.AF_UNIX,socket.SOCK_STREAM)
sock.bind(str(u.STATE/"trigger.sock"))
os.chown(u.STATE/"trigger.sock",int(u.ENV["LOCAL_UID"]),-1)
sock.listen()
assert api("updateStatus")["supported"]
api("startUpdate",{"version":"v1.0.0"},400)
api("startUpdate",{"version":"v1.0.2;command"},400)

def fixture(version):
    release=list(root.glob(f"yitai-music-{version}-linux-amd64-*.tar.gz"))
    if release:
        package,=release
        return dict(latest=version,asset=package.name,digest=hashlib.sha256(package.read_bytes()).hexdigest(),available=True)
    build=root/"build"
    build.mkdir(exist_ok=True)
    for name in u.FILES:
        shutil.copy2(name,build/name)
    if not (build/"dist").exists():
        shutil.copytree("dist",build/"dist")
    shutil.copy2(root/version,build/"player-api")
    manifest=build/"SHA256SUMS"
    lines=manifest.read_text().splitlines()
    def sha(path):
        return hashlib.sha256(path.read_bytes()).hexdigest()
    manifest.write_text("".join(sha(build/item)+"  "+item+"\n" for _,item in
        (line.split("  ",1) for line in lines) if item!="BUILD_ID"))
    tag=sha(manifest)[:16]
    (build/"BUILD_ID").write_text(tag+"\n")
    with manifest.open("a") as f:
        f.write(sha(build/"BUILD_ID")+"  BUILD_ID\n")
    package=root/f"yitai-music-{version}-linux-amd64-{tag}.tar.gz"
    with tarfile.open(package,"w:gz") as f:
        f.add(build,arcname=".")
    return dict(latest=version,asset=package.name,digest=sha(package),available=True)

real=u.run
def perform(version, failure):
    info=fixture(version)
    def run(*args,**kwargs):
        if args==("./player-api","release-info"):
            return json.dumps(info)
        if args[0]=="curl":
            assert args[-1].endswith("/"+info["asset"])
            shutil.copy2(root/info["asset"],args[-2])
            if failure=="digest":
                with args[-2].open("ab") as f:f.write(b"broken")
            return ""
        if failure=="health" and "health" in args and real("./player-api","version")==version:
            raise RuntimeError("模拟健康检查失败")
        return real(*args,**kwargs)
    u.run=run
    pid=os.fork()
    if pid==0:
        sock.settimeout(80)
        conn,_=sock.accept()
        os.dup2(conn.fileno(),0)
        try:
            u.main("serve")
        except RuntimeError as exc:
            print("演练拦截",exc,flush=True)
            os._exit(1)
        os._exit(0)
    if failure is None:
        with socket.socket(socket.AF_UNIX,socket.SOCK_STREAM) as browser:
            browser.settimeout(160)
            browser.connect(str(root/"test.sock"))
            browser.sendall(json.dumps(dict(port=port,cookie=headers["Cookie"])).encode())
            browser.shutdown(socket.SHUT_WR)
            assert browser.recv(16)==b"ok"
        print("Chrome 网页发起、重连、刷新后版本核对通过",flush=True)
    else:
        assert api("startUpdate",dict(version=version),202)
    _,code=os.waitpid(pid,0)
    assert (code==0)==(failure is None)
    status=api("updateStatus")
    assert status["state"]=={None:"success","health":"rollback","digest":"error"}[failure],status
    session=api("session")
    assert session["online"] and session["playerVersion"]=="v1.0.2"
    assert Path(".env").read_bytes()==settings and Path("music/probe.lrc").read_text()=="test"
    print(version, status["state"],"登录、在线设置、端口和曲库保持",flush=True)

perform("v1.0.2",None)
perform("v1.0.3","digest")
perform("v1.0.3","health")
sock.close()

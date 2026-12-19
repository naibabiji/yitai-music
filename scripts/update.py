"""Per-instance updater. Only the local root installer and systemd run this file."""
import fcntl
import hashlib
import http.client
import json
import os
from pathlib import Path
import pwd
import re
import shutil
import socket
import stat
import subprocess as sp
import sys
import tempfile
import time

BASE = Path.cwd()
STATE = BASE / ".update"
WORK = BASE / ".yt-upgrade"
OLD = WORK / "old"
PENDING = WORK / "pending"
UNITS = Path("/etc/systemd/system")
UNIT = "ytmusic-" + hashlib.sha256(os.fsencode(BASE)).hexdigest()[:20]
FILES = ("player-api compose.yaml compose.proxy.yaml compose.ip.yaml ip.conf.template "
         "nginx.conf start.sh manage.sh menu.sh panel.py bootstrap.py README.md "
         "LICENSE THIRD_PARTY_NOTICES.txt SHA256SUMS BUILD_ID update.py").split()
VERSION = re.compile(r"v(?:0|[1-9][0-9]{0,8})(?:\.(?:0|[1-9][0-9]{0,8})){2}")
ENV = dict(PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
           HOME="/root", LANG="C.UTF-8")


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def run(*args, cwd=BASE, timeout=120):
    return sp.check_output(args, env=ENV, cwd=cwd, stdin=sp.DEVNULL, timeout=timeout,
                           encoding="utf-8").strip()


def trusted(path):
    st = path.lstat()
    require(st.st_uid == 0 and not st.st_mode & 0o022 and
            (stat.S_ISREG(st.st_mode) or stat.S_ISDIR(st.st_mode)),
            "请检查程序属主和写权限")


def atomic(path, content, mode=0o644):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as f:
        f.write(content.encode())
        os.fchmod(f.fileno(), mode)
        f.flush()
        os.fsync(f.fileno())
    os.replace(f.name, path)


def report(state, message, version=""):
    atomic(STATE / "status.json", json.dumps(dict(state=state, message=message,
           target=version, time=int(time.time()))))
    print(message, flush=True)


def setup():
    require(os.geteuid() == 0, "请以 root 身份更新")
    for path in (BASE, *BASE.parents, BASE / ".env"):
        trusted(path)
    for name in (".ip.env", ".update", ".yt-upgrade"):
        if os.path.lexists(BASE / name):
            trusted(BASE / name)
    if WORK.exists():
        require((WORK / "instance").read_text() == UNIT, "更新目录冲突，请保留原文件")
    require(not (BASE / ".uninstalled").exists(), "该实例已卸载")
    users = re.findall(r"^YITAI_RUN_USER=(ytm-[a-f0-9]{12})$", Path(".env").read_text(), re.M)
    require(len(users) == 1, "仅支持一键安装的独立实例")
    user = pwd.getpwnam(users[0])
    require(user.pw_uid and user.pw_gid, "实例身份异常")
    ENV.update(LOCAL_UID=str(user.pw_uid), LOCAL_GID=str(user.pw_gid))
    STATE.mkdir(exist_ok=True)
    STATE.chmod(0o755)


def units():
    directory = str(BASE).replace("%", "%%")
    require(directory.isprintable() and "\\" not in directory and
            len(os.fsencode(STATE / "trigger.sock")) < 108, "安装路径不适用于网页更新")
    service = f"""[Service]
WorkingDirectory={directory}
ExecStart=/usr/bin/python3 -I ./update.py serve
StandardInput=socket
StandardOutput=journal
StandardError=journal
RuntimeMaxSec=30min
"""
    listener = f"""[Socket]
ListenStream={directory}/.update/trigger.sock
SocketUser={ENV['LOCAL_UID']}
SocketMode=0600
Accept=yes
MaxConnections=4
RemoveOnStop=yes

[Install]
WantedBy=sockets.target
"""
    recovery = f"""[Unit]
After=docker.service
Wants=docker.service
ConditionPathExists={directory}/.yt-upgrade/pending

[Service]
Type=oneshot
WorkingDirectory={directory}
ExecStart=/usr/bin/python3 -I ./update.py recover
TimeoutStartSec=10min

[Install]
WantedBy=multi-user.target
"""
    return {"@.service": service, ".socket": listener, "-recover.service": recovery}


def register(enable):
    names = [UNIT + ".socket", UNIT + "-recover.service"]
    if enable:
        for suffix, content in units().items():
            atomic(UNITS / (UNIT + suffix), content)
        run("systemctl", "daemon-reload")
        run("systemctl", "enable", *names)
        run("systemctl", "start", names[0])
    elif (UNITS / names[0]).exists():
        run("systemctl", "disable", *names)
        run("systemctl", "stop", names[0])
        for suffix in units():
            (UNITS / (UNIT + suffix)).unlink()
        run("systemctl", "daemon-reload")


def compose(*args):
    options = []
    if Path(".ip.env").is_file():
        options = ["--env-file", ".env", "--env-file", ".ip.env",
                   "-f", "compose.yaml", "-f", "compose.ip.yaml"]
    return run("docker", "compose", *options, "--profile", "player", *args)


def verify(root):
    for name in FILES + ["dist"]:
        if name != "update.py" or (root / name).exists():
            trusted(root / name)
    run("sha256sum", "--check", "--quiet", "SHA256SUMS", cwd=root)


def download(release, dest):
    name, version = release["asset"], release["latest"]
    require(VERSION.fullmatch(version) and re.fullmatch(
        r"yitai-music-" + re.escape(version) + r"-linux-(amd64|arm64)-[0-9a-f]{16}\.tar\.gz", name),
        "发行文件名无效")
    archive = WORK / "package.tar.gz"
    url = "https://github.com/naibabiji/yitai-music/releases/download/" + version + "/" + name
    if shutil.which("curl", path=ENV["PATH"]):
        run("curl", "-qfsSL", "--proto", "=https", "--connect-timeout", "15", "--retry", "2",
            "--max-time", "240", "-o", archive, url, timeout=780)
    else:
        run("wget", "--https-only", "--timeout=30", "--tries=3", "-O", archive, url, timeout=780)
    digest = hashlib.sha256()
    with archive.open("rb") as f:
        for chunk in iter(lambda: f.read(1024*1024), b""):
            digest.update(chunk)
    require(digest.hexdigest() == release["digest"], "正式包校验失败，未更改程序")
    dest.mkdir()
    run("tar", "--no-same-owner", "-xzf", archive, "-C", dest)
    require((dest / "BUILD_ID").read_text().strip() == name[-23:-7], "构建编号不匹配")


def activate():
    compose("up", "-d", "--no-deps", "--force-recreate", "music-api", "player")
    address = compose("port", "player", "8080")
    require(re.fullmatch(r"127\.0\.0\.1:[0-9]+", address), "无法核对播放器端口")
    run("python3", "-I", "bootstrap.py", "health", address, timeout=90)
    conn = http.client.HTTPConnection(address, timeout=8)
    try:
        conn.request("GET", "/")
        response = conn.getresponse()
        require(response.status == 200 and response.read() == Path("dist/index.html").read_bytes(),
                "播放器首页检查失败")
    finally:
        conn.close()


def replace_program(source):
    # Leave the backup intact so recovery is repeatable after interruption.
    stage = Path(tempfile.mkdtemp(dir=WORK))
    for name in FILES:
        if (source / name).exists():
            shutil.copy2(source / name, stage / name)
    shutil.copytree(source / "dist", stage / "dist")
    (stage / "dist").chmod(0o755)
    (stage / "player-api").chmod(0o755)
    if Path("dist").exists():
        os.rename("dist", stage / "previous-dist")
    os.rename(stage / "dist", "dist")
    for name in FILES:
        if (stage / name).exists():
            os.replace(stage / name, name)
    verify(BASE)
    shutil.rmtree(stage)


def recover():
    require(PENDING.is_file(), "没有中断的更新")
    report("running", "正在恢复上一版程序")
    try:
        verify(OLD)
        replace_program(OLD)
        activate()
        if not (OLD / "update.py").exists():
            if Path("/run/systemd/system").exists():
                register(False)
            Path("update.py").unlink()
        PENDING.unlink()
    except Exception:
        report("error", "自动恢复未完成，请保留 .yt-upgrade 并检查主机服务")
        raise
    report("rollback", "更新未完成，上一版已恢复")


def apply(source, version):
    verify(source)
    require(run("./player-api", "version", cwd=source) == version, "目标版本不匹配")
    # Restrict this updater to releases using the same database engine.
    current = json.loads(compose("config", "--format", "json"))
    candidate = json.loads(run("docker", "compose", "--env-file", ".env",
                               "-f", source / "compose.yaml", "--profile", "player",
                               "config", "--format", "json"))
    require(current["services"]["navidrome"]["image"] == candidate["services"]["navidrome"]["image"]
            == "deluan/navidrome:0.65.0",
            "数据库版本有变化，请按迁移指南操作")
    require({"player", "music-api", "navidrome"} <= set(compose("ps", "--status", "running", "--services").split()),
            "请先确保当前实例正常运行")
    require(current["services"]["player"]["ports"][0].get("published") not in (None, "0", "", 0),
            "请先在管理菜单 5 设置固定端口")
    for cid in compose("ps","-q").splitlines():
        owner = run("docker", "inspect", "--format",
                    '{{index .Config.Labels "com.docker.compose.project.working_dir"}}', cid)
        require(owner == str(BASE), "容器不属于当前目录")
    size = sum((root/name).stat().st_size for root in (source,BASE) for name in FILES if (root/name).exists())
    size += sum(f.stat().st_size for root in (source,BASE) for f in (root/"dist").rglob("*") if f.is_file())
    require(shutil.disk_usage(BASE).free > 2 * size, "可用空间不足，请清理后重试")
    report("running", "正在备份程序，保留曲库和设置", version)
    OLD.mkdir()
    for name in FILES:
        if Path(name).exists():
            shutil.copy2(name, OLD / name)
    shutil.copytree("dist", OLD / "dist")
    verify(OLD)
    atomic(PENDING, version)
    try:
        report("running", "正在切换版本，网页将短暂重连", version)
        replace_program(source)
        activate()
        if Path("/run/systemd/system").exists():
            register(True)
        PENDING.unlink()
    except Exception:
        recover()
        raise
    report("success", "更新成功，播放器已就绪", version)
    if source.parent == WORK:
        shutil.rmtree(source, ignore_errors=True)
        try:
            (WORK / "package.tar.gz").unlink()
        except OSError:
            pass


def update(action, requested):
    if PENDING.exists():
        recover()
        return
    report("running", "正在检查当前实例")
    require(not Path(".initializing").exists(), "请先完成首次安装")
    verify(BASE)
    if action == "bootstrap":
        require(Path("BUILD_ID").read_text().strip()=="f49bb9925607fde5", "首次接入仅适用于 v1.0.0 正式版")
        source = Path(__file__).resolve().parent
        version = run("./player-api", "version", cwd=source)
    else:
        report("running", "正在核对 GitHub 正式版本")
        info = json.loads(run("./player-api","release-info"))
        if not info["available"]:
            report("current", "暂无更高版本")
            return
        version = info["latest"]
        if requested:
            require(version == requested, "正式版本已变化，请重新检查")
    if WORK.exists():
        shutil.rmtree(WORK)
    WORK.mkdir(mode=0o700)
    atomic(WORK / "instance", UNIT, 0o600)
    if action != "bootstrap":
        report("running", "正在下载并校验正式包", version)
        source = WORK / "release"
        download(info, source)
    apply(source, version)


def main(action):
    setup()
    if action in ("enable", "disable"):
        register(action=="enable")
        return
    require(action in ("update","serve","bootstrap","recover"), "更新操作无效")
    conn = None
    version = None
    if action == "serve":
        conn = socket.fromfd(0, socket.AF_UNIX, socket.SOCK_STREAM)
        conn.settimeout(4)
        version = conn.makefile("rb").readline(64).decode("ascii").strip()
        require(VERSION.fullmatch(version), "版本号格式错误")
    lock = os.open(BASE, os.O_RDONLY | os.O_DIRECTORY)
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        if conn:
            conn.sendall(b"busy\n")
        raise RuntimeError("实例正在维护，请稍后再试")
    require(not Path(".uninstalled").exists(), "该实例已卸载")
    if conn:
        report("running", "已接受更新任务", version)
        conn.sendall(b"accepted\n")
        conn.close()
    if action=="recover":
        if PENDING.exists():
            recover()
        return
    try:
        update(action, version)
    except Exception as exc:
        last = json.loads((STATE/"status.json").read_text()) if (STATE/"status.json").exists() else {}
        if last.get("state") not in ("rollback","error"):
            report("error", str(exc) if isinstance(exc,RuntimeError) else "更新失败，请检查网络、空间和服务状态")
        raise


if __name__=="__main__":
    os.umask(0o077)
    try:
        main(sys.argv[1])
    except Exception as exc:
        sys.exit(str(exc) if isinstance(exc, RuntimeError) else "更新操作失败，请检查系统日志")

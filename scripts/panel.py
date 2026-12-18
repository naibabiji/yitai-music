"""Optional WP Panel candidate integration. Run from the installed directory."""
import json
import os
import pwd
from pathlib import Path
import re
import subprocess
import sys
import tempfile

receipt = Path(".panel-receipt")
app = "yitai-music"


def manifest(instance, live):
    version = Path("BUILD_ID").read_text().strip()
    if not re.fullmatch("[0-9a-f]{16}", version):
        sys.exit("无法确定构建版本，请检查 BUILD_ID。")
    config = json.load(sys.stdin)
    if config.get("name") != "music-" + instance:
        sys.exit("实例标识与 Compose 项目不一致。")
    ports = [p for p in config["services"]["player"]["ports"] if p["target"] == 8080]
    if len(ports) != 1 or ports[0].get("host_ip") != "127.0.0.1":
        sys.exit("需要唯一的播放器回环地址。")
    port = str(ports[0].get("published", ""))
    if not re.fullmatch("[1-9][0-9]{0,4}", port) or int(port) > 65535 or not re.search(
            rf"^PLAYER_PORT={port}$", Path(".env").read_text(), re.M):
        sys.exit("请先用菜单 5 设置固定播放器端口。")
    address = "127.0.0.1:" + port
    if live and live != address:
        sys.exit("播放器实际端口与配置不符，请核对服务状态。")
    description = {
        "schema_version": 1,
        "application": {"id": app, "name": "一台音乐", "version": version, "instance_id": instance},
        "upstream": {"url": "http://" + address, "host_mode": "original"},
        "requirements": {"https": True, "root_path": True},
        "proxy": {"request_buffering": False, "response_buffering": False, "max_request_body_mib": 0},
        "health": {"path": "/api/health", "expected_status": 200, "expect": {"type": "json", "value": True}},
    }
    # Only propose the actual installation owner. Registration grants no privileges.
    directory = Path.cwd()
    script = directory / "manage.sh"
    uid = directory.stat().st_uid
    user = pwd.getpwuid(uid).pw_name
    if (os.getuid() in (0, uid) and script.stat().st_uid == uid and not script.is_symlink()
            and not (directory.stat().st_mode | script.stat().st_mode) & 0o022
            and re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}", user)
            and len(str(directory).encode()) <= 1024 and str(directory).isprintable()):
        description["management"] = {
            "suggested_user": user, "working_directory": str(directory),
            "program": "/usr/bin/bash", "arguments": ["./manage.sh"],
            "actions": {"status": ["status", "--json"], "start": ["start"],
                        "stop": ["stop"], "restart": ["restart"]},
            "status_format": "json-v1",
        }
    return description


def valid(result):
    return (isinstance(result, dict) and type(result.get("revision")) is int
            and 0 < result["revision"] < 2**63 and isinstance(result.get("id"), str)
            and re.fullmatch(r"reg-[0-9a-f-]{36}", result["id"]))


def main(action, live):
    match = re.search(r"^COMPOSE_PROJECT_NAME=music-([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$",
                      Path(".env").read_text(), re.M)
    if not match:
        sys.exit("无法确定安装实例，请检查原安装目录的项目名。")
    instance = match[1]
    identity = {"instance_id": instance, "uid": os.getuid()}
    old = None
    if action != "info" and receipt.exists():
        old = json.loads(receipt.read_text())
        if not valid(old) or any(old.get(k) != v for k, v in identity.items()):
            sys.exit("登记回执或维护身份不匹配，请使用原安装用户并在面板核对候选。")
    if action == "unregister":
        if not old:
            sys.exit("没有本机回执，如有遗留候选请在面板核对并移除。")
        payload = {"app_id": app, "instance_id": instance, "revision": old["revision"]}
    else:
        payload = manifest(instance, live)
        if action == "info":
            print(json.dumps(payload, ensure_ascii=False))
            return
    cmd = subprocess.run(["wpp", "app", action, "--stdin"], timeout=8,
                         input=json.dumps(payload).encode(), stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    reply = json.loads(cmd.stdout)
    if isinstance(reply, dict) and reply.get("code") == "REGISTRATION_CONFLICT":
        sys.exit("登记版本冲突，已保留回执。请管理员核对并移除失效候选。")
    if cmd.returncode or not valid(reply) or reply.get("success") is not True:
        sys.exit("WP Panel 未确认操作，请检查面板状态和登记权限。")
    if action == "unregister":
        if any(reply[k] != old[k] for k in ("id", "revision")):
            sys.exit("撤销回执不一致，请管理员核对候选。")
        receipt.unlink()
        print("已撤销 WP Panel 候选。")
    else:
        with tempfile.NamedTemporaryFile(dir=".", prefix=".panel-receipt.", mode="w", delete=False) as f:
            json.dump(dict(identity, id=reply["id"], revision=reply["revision"]), f)
        os.replace(f.name, receipt)
        print("已登记到 WP Panel 自动发现，网站入口需在面板确认。", reply["id"], reply["revision"])


if __name__ == "__main__":
    try:
        main(*sys.argv[1:])
    except (OSError, subprocess.TimeoutExpired, ValueError, KeyError, TypeError):
        sys.exit("面板操作未完成，请检查安装配置、面板连接及本机回执。")

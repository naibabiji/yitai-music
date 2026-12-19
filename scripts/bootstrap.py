"""First administrator for a new Navidrome, reachable only on the loopback port."""
import getpass
import http.client
import json
import re
import secrets
import sys
import time


def ask(label, hidden=False):
    if hidden and sys.stdin.isatty():
        return getpass.getpass(label)
    print(label, end="", file=sys.stderr, flush=True)
    line = sys.stdin.readline()
    if not line:
        sys.exit("输入中断，请重新执行初始化。")
    return line.rstrip("\r\n")


def request(port, path, body=None):
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=6)
    try:
        conn.request("POST" if body else "GET", path, body,
                     {"Content-Type": "application/json", "X-Yitai": "1"})
        result = conn.getresponse()
        if result.status != 200:
            return None
        return json.loads(result.read(65536))
    finally:
        conn.close()


def local_port(address):
    match = re.fullmatch(r"127\.0\.0\.1:([0-9]+)", address)
    if not match:
        sys.exit("无法确认本机端口。")
    return int(match[1])


def health(address):
    port = local_port(address)
    for _ in range(60):
        try:
            if request(port, "/api/health") is True:
                return
        except (OSError, ValueError, http.client.HTTPException):
            pass
        time.sleep(1)
    sys.exit("播放器未就绪，请检查服务状态。")


def create(address):
    port = local_port(address)
    name = ask("\n输入管理员账号后按回车，直接回车自动生成账号和密码 > ").strip()
    if not name:
        name = "music-" + secrets.token_hex(4)
        password = ""
    else:
        while True:
            password = ask("输入管理员密码后按回车（输入不显示），直接回车自动生成 > ", True)
            if not password or password == ask("请再次输入相同密码后按回车（输入不显示） > ", True):
                break
            print("两次输入不一致，请重新输入。", file=sys.stderr)
    generated = not password
    if generated:
        password = secrets.token_urlsafe(18)
    payload = json.dumps(dict(username=name, password=password)).encode()
    for _ in range(60):
        try:
            result = request(port, "/auth/createAdmin", payload)
            break
        except (ConnectionRefusedError, ConnectionResetError):
            time.sleep(1)
    else:
        sys.exit("曲库未就绪，请重试初始化。")
    if not result or result.get("isAdmin") is not True or result.get("username") != name:
        sys.exit("未创建管理员，已有账号不会被覆盖。请检查初始化状态。")
    print("管理员账号  " + name)
    print("管理员密码  " + password if generated else "管理员密码  使用安装时设置的密码")
    if generated:
        print("随机密码仅显示一次，请立即保存。截图前请遮住账号和密码。")


if __name__ == "__main__":
    try:
        (create if sys.argv[1] == "create" else health)(sys.argv[2])
    except (OSError, ValueError, http.client.HTTPException):
        sys.exit("初始化未得到确认，请检查本机服务状态。")

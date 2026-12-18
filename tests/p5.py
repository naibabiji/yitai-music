"""Run against a trusted extracted package, using an empty local Compose instance."""
import fcntl
import json
import os
from pathlib import Path
import pwd
import shutil
import subprocess as sp
import sys
import tempfile
import time


def panel(*args, status=None, error=None):
    # Mirror the panel runner: sealed Bash input, fixed cwd, inherited maintenance groups.
    user = pwd.getpwuid(os.getuid())
    env = dict(USER=user.pw_name, LOGNAME=user.pw_name, HOME=user.pw_dir,
               PATH="/usr/local/bin:/usr/bin:/bin", LANG="C.UTF-8")
    fd = os.memfd_create("app-control", os.MFD_ALLOW_SEALING)
    try:
        os.write(fd, b'BASH_ARGV0=./manage.sh\n' + (app / "manage.sh").read_bytes())
        os.fchmod(fd, 0o444)
        fcntl.fcntl(fd, fcntl.F_ADD_SEALS, fcntl.F_SEAL_WRITE | fcntl.F_SEAL_GROW |
                    fcntl.F_SEAL_SHRINK | fcntl.F_SEAL_SEAL)
        os.lseek(fd, 0, 0)
        r = sp.run(["/usr/bin/bash", "--noprofile", "--norc", f"/proc/self/fd/{fd}", *args],
                   cwd=app, env=env, pass_fds=(fd,), stdin=sp.DEVNULL,
                   capture_output=True, timeout=15 if args[0] == "status" else 120)
    finally:
        os.close(fd)
    assert (r.returncode != 0) == bool(error), (args, r.returncode)
    if status or error:
        assert len(r.stdout) <= 16384
        assert json.loads(r.stdout) == (dict(success=False, code=error) if error else
                                        dict(success=True, status=status))


def manage(*args):
    return sp.run(["bash", "manage.sh", *args], cwd=app, check=True, capture_output=True)


release = Path(sys.argv[1]).resolve()
assert shutil.which("wpp") is None, "Run on a host without WP Panel"
with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp)
    app = root / "P5 副本"
    sp.run(["bash", "manage.sh", "install", app], cwd=release, check=True)
    try:
        panel("status", "--json", status="stopped")
        panel("start")
        panel("status", "--json", status="running")
        sp.run(["docker", "compose", "--profile", "player", "stop", "player"], cwd=app, check=True)
        panel("status", "--json", status="degraded")
        panel("stop")
        panel("status", "--json", status="stopped")
        panel("start")
        panel("restart")
        panel("status", "--json", status="running")
        print("密封脚本、精简环境、运行/部分停止/全部停止和重启通过", flush=True)

        # Hold an actual backup after Compose has stopped the services.
        archive = root / "backup"
        tar = root / "tar"
        tar.write_text("""#!/bin/bash
set -eu
cd "$(dirname "$0")"
touch archiving
for i in {1..300}; do
  if test -e resume; then exec /usr/bin/tar "$@"; fi
  sleep .1
done
exit 1
""")
        tar.chmod(0o700)
        with sp.Popen(["bash", "manage.sh", "backup", archive], cwd=app,
                      env=dict(os.environ, PATH=tmp + ":" + os.environ["PATH"])) as backup:
            try:
                for _ in range(1200):
                    if (root / "archiving").exists() or backup.poll() is not None:
                        break
                    time.sleep(.1)
                assert (root / "archiving").exists()
                for args in [("status", "--json"), ("start",), ("restart",), ("stop",),
                             ("port", "0"), ("upgrade", archive, root / "busy"), ("uninstall",)]:
                    panel(*args, error="APP_BUSY")
                menu = sp.run(["bash", "manage.sh"], cwd=app, input=b"2\n0\n",
                              capture_output=True, timeout=10, check=True)
                assert b'APP_BUSY' in menu.stdout
            finally:
                (root / "resume").touch()
            assert backup.wait(timeout=90) == 0
        panel("status", "--json", status="running")
        print("真实停机备份期间面板和菜单互斥，完成后恢复运行", flush=True)
        manage("uninstall")
        for args in [("status", "--json"), ("start",), ("restart",), ("panel-register",)]:
            panel(*args, error="APP_NOT_INSTALLED")
        manage("backup", root / "retained")
        manage("restore", root / "retained", root / "restored")
        assert not (root / "restored" / ".uninstalled").exists()
        print("卸载后旧实例不能重启，保留数据可备份到新目录")
    finally:
        manage("uninstall")

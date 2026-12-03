"""Private Unix socket endpoint for the vcobs host terminal."""
import json
import os
import tempfile
from pathlib import Path
import re
import socket
import socketserver
import subprocess

ROOT = Path("/srv/vcobs-projects")


def tmux(*args, check=True):
    return subprocess.run(["tmux", "-S", "/var/lib/vcobs-terminal/tmux.sock", *args], capture_output=True,
                          timeout=5, check=check, text=True, errors="replace")


MAX_PATCH = 8 * 1024 * 1024
MAX_WIRE = MAX_PATCH * 6 + 4096


def project_git(directory, action, data):
    def git(*args, limit=65536, allow_missing=False):
        # Keep large diffs off the service heap; never truncate a copied patch.
        env = os.environ.copy()
        env["EMAIL"] = env.get("EMAIL") or "vcobs@localhost"
        with tempfile.TemporaryFile() as output:
            result = subprocess.run(
                ["git", "-c", f"safe.directory={directory}", "-c", "core.hooksPath=/dev/null",
                 "-C", str(directory), *args], stdout=output, stderr=subprocess.PIPE,
                timeout=45, env=env)
            if result.returncode == 1 and allow_missing:
                return ""
            if result.returncode:
                raise RuntimeError(result.stderr.decode(errors="replace").strip()[:1500]
                                   or "Git не выполнил команду.")
            if output.tell() > limit:
                raise RuntimeError("Вывод слишком большой для буфера обмена (8 МиБ).")
            output.seek(0)
            return output.read().decode("utf-8")

    if git("rev-parse", "--show-toplevel").rstrip("\n") != str(directory):
        raise RuntimeError("В корне проекта нет Git-репозитория.")
    if action in ("diff", "workingDiff"):
        revision = ["HEAD~1"] if action == "diff" else []
        return {"text": git("diff", "--no-color", "--no-ext-diff", *revision, "--", limit=MAX_PATCH)}
    if action == "apply":
        patch = data.get("patch")
        if not isinstance(patch, str) or not patch.strip() or len(patch.encode()) > MAX_PATCH:
            raise RuntimeError("Нужен непустой патч размером до 8 МиБ.")
        with tempfile.NamedTemporaryFile(dir=directory, delete=False) as tmp:
            try:
                tmp.write(patch.encode())
                tmp.flush()
                os.fchmod(tmp.fileno(), 0o660)
                os.replace(tmp.name, directory / "diff.diff")
            finally:
                Path(tmp.name).unlink(missing_ok=True)
        git("apply", "--", "diff.diff")
        return {"ok": True}
    if action == "commit":
        message = data.get("message")
        if not isinstance(message, str) or not message.strip() or len(message) > 500:
            raise RuntimeError("Введите сообщение коммита до 500 символов.")
        git("add", "-A", "--", ".", ":(top,exclude)diff.diff")
        identity = []
        if not git("config", "--get", "user.name", allow_missing=True).strip():
            identity = ["-c", "user.name=vcobs"]
        git(*identity, "commit", "-m", message.strip())
        return {"text": git("rev-parse", "--short", "HEAD").strip()}
    offset = data.get("offset", 0)
    if type(offset) is not int or not 0 <= offset <= 10000000:
        raise RuntimeError("Некорректная страница истории.")
    if not git("rev-parse", "--verify", "--quiet", "HEAD", allow_missing=True):
        return {"entries": [], "more": False}
    rows = git("log", "--no-decorate", "--format=%h %as %s", "-21", f"--skip={offset}",
               limit=MAX_PATCH).splitlines()
    return {"entries": rows[:20], "more": len(rows) > 20}


def handle(data):
    project = data["projectId"]
    if not isinstance(project, str) or not re.fullmatch(r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}", project):
        raise ValueError("Некорректный проект.")
    directory = ROOT / project
    if directory.is_symlink() or not directory.is_dir():
        raise ValueError("Каталог проекта недоступен.")
    target = "p-" + project
    action = data["action"]
    if action in ("diff", "workingDiff", "apply", "commit", "history"):
        return project_git(directory, action, data)
    dimensions = []
    size = data.get("size")
    if size is not None:
        cols, rows = size["columns"], size["rows"]
        if type(cols) is not int or type(rows) is not int or not (1 <= cols <= 2000 and 1 <= rows <= 1000):
            raise ValueError("Некорректный размер терминала.")
        dimensions = ["-x", str(cols), "-y", str(rows)]
    if action == "open":
        if tmux("has-session", "-t", "=" + target, check=False).returncode:
            tmux("new-session", "-d", "-s", target, *dimensions,
                 "-c", str(directory), "/bin/bash", "--noprofile", "--norc", "-i")
    elif action == "command":
        line = data["command"]
        if not isinstance(line, str) or not line.strip() or len(line) > 8192 or "\0" in line:
            raise ValueError("Некорректная команда.")
        tmux("send-keys", "-t", target, "-l", "--", line)
        tmux("send-keys", "-t", target, "Enter")
        return {"ok": True}
    elif action == "interrupt":
        tmux("send-keys", "-t", target, "C-c")
        return {"ok": True}
    elif action != "read":
        raise ValueError("Неизвестное действие.")
    if dimensions:
        tmux("resize-window", "-t", target, *dimensions)
    screen = tmux("capture-pane", "-p", "-t", target, "-S", "-180")
    return {"screen": screen.stdout.rstrip()}


class Request(socketserver.StreamRequestHandler):
    def handle(self):
        try:
            self.request.settimeout(3)
            data = json.loads(self.rfile.readline(MAX_WIRE + 1))
            response = handle(data)
        except RuntimeError as error:
            response = {"error": str(error)}
        except subprocess.TimeoutExpired:
            response = {"error": "Истекло время ожидания команды."}
        except (ValueError, KeyError, TypeError):
            response = {"error": "Проверьте проект и команду."}
        except (OSError, subprocess.SubprocessError):
            response = {"error": "Сессия терминала недоступна. Закройте терминал и откройте снова."}
        self.wfile.write(json.dumps(response, ensure_ascii=False).encode() + b"\n")


with socketserver.UnixStreamServer("", Request, bind_and_activate=False) as server:
    server.socket.close()
    server.socket = socket.socket(fileno=3)
    server.serve_forever()

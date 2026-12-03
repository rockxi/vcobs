"""Private Unix socket endpoint for the vcobs host terminal."""
import json
import os
from pathlib import Path
import re
import socket
import socketserver
import subprocess

ROOT = Path("/srv/vcobs-projects")


def tmux(*args, check=True):
    return subprocess.run(["tmux", "-L", "vcobs", *args], capture_output=True,
                          timeout=5, check=check, text=True, errors="replace")


def handle(data):
    project = data["projectId"]
    if not isinstance(project, str) or not re.fullmatch(r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}", project):
        raise ValueError("Некорректный проект.")
    directory = ROOT / project
    if directory.is_symlink() or not directory.is_dir():
        raise ValueError("Каталог проекта недоступен.")
    target = "p-" + project
    action = data["action"]
    if action == "open":
        if tmux("has-session", "-t", "=" + target, check=False).returncode:
            tmux("new-session", "-d", "-s", target, "-x", "110", "-y", "28",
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
    screen = tmux("capture-pane", "-p", "-t", target, "-S", "-180")
    return {"screen": screen.stdout.rstrip()}


class Request(socketserver.StreamRequestHandler):
    def handle(self):
        try:
            self.request.settimeout(3)
            data = json.loads(self.rfile.readline(65537))
            response = handle(data)
        except (ValueError, KeyError, TypeError):
            response = {"error": "Проверьте проект и команду."}
        except (OSError, subprocess.SubprocessError):
            response = {"error": "Сессия терминала недоступна. Закройте терминал и откройте снова."}
        self.wfile.write(json.dumps(response, ensure_ascii=False).encode() + b"\n")


with socketserver.UnixStreamServer("", Request, bind_and_activate=False) as server:
    server.socket.close()
    server.socket = socket.socket(fileno=3)
    server.serve_forever()

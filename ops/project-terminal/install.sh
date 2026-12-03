#!/bin/sh
set -eu
cd "$(dirname "$0")"
command -v tmux >/dev/null
command -v setfacl >/dev/null
getent group vcobs-web-terminal >/dev/null || groupadd --gid 44873 vcobs-web-terminal
test "$(getent group vcobs-web-terminal | cut -d: -f3)" = 44873
id vcobs-terminal >/dev/null 2>&1 || useradd --system --user-group --home-dir /var/lib/vcobs-terminal --shell /usr/sbin/nologin vcobs-terminal
install -d -m 0750 -o root -g vcobs-terminal /srv/vcobs-projects
setfacl -m u:1000:rwx,d:u:1000:rwx,d:u:vcobs-terminal:rwx,d:o:--- /srv/vcobs-projects
install -D -m 0644 server.py /usr/local/lib/vcobs-terminal/server.py
install -m 0644 vcobs-terminal.socket vcobs-terminal.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now vcobs-terminal.socket
systemctl try-restart vcobs-terminal.service

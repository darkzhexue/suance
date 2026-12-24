#!/usr/bin/env bash
# Run from an unpacked, private staging directory as the deployment operator.
set -euo pipefail
cd "$(dirname "$0")/.."
[[ $(id -u) != 0 ]] || { echo '请用普通部署账号运行，由脚本按需调用 sudo'; exit 2; }
nodebin=$(command -v node)
node -e "const [major,minor]=process.versions.node.split('.').map(Number);if(major<24 || (major===24&&minor<14))throw Error('需要 Node 24.14+ 或 26')"
command -v npm >/dev/null
command -v curl >/dev/null
command -v python3 >/dev/null
if ! systemctl is-active --quiet compute-hub && ss -ltnH 'sport = :3867' | grep -q .; then
 echo '3867 正被其他服务使用，未做更改'; exit 2
fi
export NODE_OPTIONS=--max-old-space-size=384
npm ci --omit=dev --ignore-scripts --no-fund --no-audit
npm test
base=/opt/compute-hub
unit=/etc/systemd/system/compute-hub.service
envfile=/etc/compute-hub.env
stamp=$(date +%Y%m%d-%H%M%S)
release="$base/releases/$stamp"
backup="/var/backups/compute-hub/$stamp"
previous=$(readlink -f "$base/current" || true)
sudo install -d -m 700 "$backup"
if sudo test -e "$unit"; then sudo cp -a "$unit" "$backup/unit"; fi
if sudo test -e "$envfile"; then
 sudo cp -a "$envfile" "$backup/env"
else
 sudo install -m 600 /dev/null "$envfile"
 sudo python3 - "$envfile" <<'PY'
import secrets,sys
from pathlib import Path
s=Path('.env.example').read_text()
s=s.replace('APP_PASSWORD=\n','APP_PASSWORD='+secrets.token_urlsafe(24)+'\n')
s=s.replace('NODE_ENV=development','NODE_ENV=production').replace('COOKIE_SECURE=0','COOKIE_SECURE=1').replace('COOKIE_PATH=/','COOKIE_PATH=/compute/')
Path(sys.argv[1]).write_text(s)
PY
fi
if sudo test -f /var/lib/compute-hub/provider.json; then
 sudo install -m 600 /var/lib/compute-hub/provider.json "$backup/provider.json"
fi
if sudo test -d /var/lib/compute-hub/sessions; then
 sudo tar -czf "$backup/sessions.tar.gz" -C /var/lib/compute-hub sessions
fi
if sudo test -e /var/lib/compute-hub/hub.db; then
 sudo python3 - "$backup/backup.db" <<'PY'
import sys,sqlite3
with sqlite3.connect('file:/var/lib/compute-hub/hub.db?mode=ro',uri=True) as source, sqlite3.connect(sys.argv[1]) as dest:
    source.backup(dest)
PY
fi
sudo install -d -m 755 "$base" "$base/releases" "$release"
sudo cp -R catalog lib plugins public .dsh server.mjs harness.mjs package.json package-lock.json node_modules "$release/"
sudo install -m 755 "$nodebin" "$release/node"
sudo chmod -R a+rX,go-w "$release"
sudo chown -R root:root "$release"
sudo install -m 644 deploy/compute-hub.service "$unit"
sudo ln -sfn "$release" "$base/current"
sudo systemctl daemon-reload
if ! sudo systemctl restart compute-hub || ! curl -fsS --retry 6 --retry-delay 1 --retry-connrefused http://127.0.0.1:3867/healthz; then
 sudo systemctl stop compute-hub
 if [[ -f "$previous/server.mjs" ]]; then
  sudo ln -sfn "$previous" "$base/current"
  if sudo test -f "$backup/unit"; then sudo cp -a "$backup/unit" "$unit"; fi
  sudo systemctl daemon-reload
  sudo systemctl start compute-hub
 fi
 echo "服务启动失败。备份保存在 $backup" >&2
 exit 1
fi
sudo systemctl enable compute-hub
echo "本站已就绪。受限配置文件 $envfile，备份 $backup。首次上线需另接入 HTTPS。"

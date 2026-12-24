#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
host=${1:?请传入现有 HTTPS 站点的 IPv4 地址}
config=/etc/caddy/Caddyfile
test "$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3867/api/state)" = 401 || { echo '本站未启用登录或尚未启动'; exit 1; }
umask 077
stage=$(mktemp)
trap 'rm -f -- "$stage"' EXIT
hash=$(sudo sha256sum "$config")
sudo cat "$config" | python3 route.py "$host" > "$stage"
sudo caddy validate --config "$stage" --adapter caddyfile
before=$(curl -sS -o /dev/null -w '%{http_code}' "https://$host/stocks/")
test "$hash" = "$(sudo sha256sum "$config")" || { echo '共享配置发生变化，停止发布'; exit 1; }
backup="$config.compute-$(date +%Y%m%d-%H%M%S)"
sudo cp -a "$config" "$backup"
rollback(){
  echo "撤回本次路由修改，备份 $backup" >&2
  sudo cp -a "$backup" "$config"
  sudo caddy validate --config "$config" --adapter caddyfile
  sudo systemctl reload caddy
  exit 1
}
sudo tee "$config" < "$stage" >/dev/null || rollback
sudo caddy validate --config "$config" --adapter caddyfile || rollback
sudo systemctl reload caddy || rollback
curl -fsS "https://$host/compute/healthz" | grep -q '"ok":true' || rollback
test "$(curl -sS -o /dev/null -w '%{http_code}' "https://$host/compute/api/state")" = 401 || rollback
test "$before" = "$(curl -sS -o /dev/null -w '%{http_code}' "https://$host/stocks/")" || rollback
echo "HTTPS 已接入。原配置备份 $backup"

#!/usr/bin/env bash
# Installs a verified release on the existing nginx/systemd argo host.
set -euo pipefail
stage=$1
digest=$2
[[ "$digest" =~ ^[0-9a-f]{64}$ ]]
test "$(id -u)" = 0
exec 9>/run/lock/alphaarena-release.lock
flock -n 9
base=/opt/alphaarena
release="$base/releases/$digest"
unit=/etc/systemd/system/alphaarena.service
site=/etc/nginx/sites-available/alphaarena.store
enabled=/etc/nginx/sites-enabled/alphaarena.store
test -d /etc/nginx/sites-enabled
node -e "let [a,b]=process.versions.node.split('.').map(Number);process.exit((a===24&&b>=14)||a===26?0:1)"
command -v curl >/dev/null
previous=$(readlink "$base/current" || true)
if [[ -z "$previous" ]]; then
  test ! -e "$unit" && test ! -e "$site" && test ! -e "$enabled" || exit 1
  if ss -ltnH 'sport = :4186' | grep -q .; then exit 1; fi
  if nginx -T 2>/dev/null | grep -E 'server_name[^;]*alphaarena\.store' >/dev/null; then exit 1; fi
else
  [[ "$previous" == "$base/releases/"* ]] && test -d "$previous"
  # Preserve locally managed changes to the unit and certificate-enabled vhost.
  cmp -s "$unit" "$stage/deploy/alphaarena.service" || exit 1
fi
install -d -m 0755 "$base/releases" /var/www/letsencrypt
install -d -m 0700 /etc/alphaarena
if [[ ! -d "$release" ]]; then
  work=$(mktemp -d "$base/releases/.incoming.XXXXXXXX")
  cp -R --no-preserve=ownership "$stage/." "$work/"
  chown -R root:root "$work"
  chmod -R u=rwX,go=rX "$work"
  mv "$work" "$release"
fi
swap() {
  ln -s "$1" "$base/current.new.$$"
  mv -Tf "$base/current.new.$$" "$base/current"
}
rollback() {
  if [[ -n "$previous" ]]; then
    swap "$previous"
    systemctl restart alphaarena
  else
    systemctl disable --now alphaarena || true
    rm -f "$enabled" "$site" "$unit" "$base/current"
    systemctl daemon-reload
    nginx -t && systemctl reload nginx
  fi
}
trap rollback ERR
swap "$release"
if [[ -z "$previous" ]]; then
  install -m 0644 "$release/deploy/alphaarena.service" "$unit"
  systemctl daemon-reload
  systemctl enable alphaarena
  install -m 0644 "$release/deploy/alphaarena.nginx" "$site"
  ln -s "$site" "$enabled"
fi
systemctl restart alphaarena
curl --fail --silent --retry 8 --retry-connrefused --retry-delay 1 -H 'Host: alphaarena.store' http://127.0.0.1:4186/api/v1/health/ready >/dev/null
curl --fail --silent -H 'Host: alphaarena.store' http://127.0.0.1:4186/api/v1/agents | grep -F '"kestrel"' >/dev/null
nginx -t
systemctl reload nginx
sleep 1
curl --fail --silent --retry 5 --retry-delay 1 --retry-all-errors --resolve alphaarena.store:80:127.0.0.1 http://alphaarena.store/leaderboard >/dev/null
trap - ERR
echo "AlphaArena release $digest staged"

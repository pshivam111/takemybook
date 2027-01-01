#!/usr/bin/env bash
# Sets up TakeMyBook on a fresh Ubuntu 24.04 server, with HTTPS. Running it again updates the site.
#   sudo bash setup.sh takemybook.in
set -euo pipefail

REPO="${REPO:-https://github.com/pshivam111/takemybook.git}"
APP=/opt/takemybook
DATA=/var/lib/takemybook
SETTINGS=/etc/takemybook.env
NODE=/opt/takemybook-node

say() { printf '\n==> %s\n' "$*"; }
fail() { printf '\nStopped: %s\n' "$*" >&2; exit 1; }

install_node() {
  local arch base file tmp
  case "$(uname -m)" in x86_64) arch=x64 ;; aarch64) arch=arm64 ;; *) fail "this kind of processor is not supported" ;; esac
  base=https://nodejs.org/dist/latest-v24.x
  tmp="$(mktemp -d)"
  curl -fsSL "$base/SHASUMS256.txt" -o "$tmp/sums"
  file="$(awk -v end="-linux-$arch.tar.xz" 'index($2, end) {print $2}' "$tmp/sums")"
  [ -n "$file" ] || fail "could not find Node.js to download"
  if [ "$(cat "$NODE/.installed" 2>/dev/null || true)" != "$file" ]; then
    curl -fsSL "$base/$file" -o "$tmp/$file"
    (cd "$tmp" && grep " $file\$" sums | sha256sum --check --quiet) || fail "the Node.js download was damaged, please run this again"
    rm -rf "$NODE.new"
    mkdir "$NODE.new"
    tar -xJf "$tmp/$file" -C "$NODE.new" --strip-components=1 --no-same-owner
    echo "$file" > "$NODE.new/.installed"
    rm -rf "$NODE"
    mv "$NODE.new" "$NODE"
  fi
  rm -rf "$tmp"
}

main() {
  [ "$(id -u)" = 0 ] || fail "run this with sudo"
  local domain="${1:-}"
  if [ -z "$domain" ] && [ -f "$SETTINGS" ]; then domain="$(sed -n 's|^BASE_URL=https://||p' "$SETTINGS")"; fi
  [[ "$domain" =~ ^([a-z0-9-]+\.)+[a-z]{2,}$ ]] || fail "give your domain, like this: sudo bash setup.sh takemybook.in"

  say "Installing what the site needs"
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq
  apt-get install -y -qq caddy curl git xz-utils ca-certificates > /dev/null
  install_node
  export PATH="$NODE/bin:$PATH"

  # Small servers run out of memory while installing or resizing photos unless they have swap.
  if [ "$(awk '/MemTotal/ {print $2}' /proc/meminfo)" -lt 2500000 ] && [ -z "$(swapon --noheadings 2>/dev/null)" ] && [ ! -e /swapfile ]; then
    say "Adding 1 GB of swap"
    fallocate -l 1G /swapfile
    chmod 600 /swapfile
    mkswap /swapfile > /dev/null
    swapon /swapfile
    echo '/swapfile none swap sw 0 0' >> /etc/fstab
  fi

  say "Getting the site from GitHub"
  if [ -d "$APP/.git" ]; then git -C "$APP" pull --ff-only --quiet; else git clone --quiet "$REPO" "$APP"; fi
  (cd "$APP" && npm ci --omit=dev --no-audit --no-fund --loglevel=error)

  say "Starting the site"
  id takemybook > /dev/null 2>&1 || useradd --system --home-dir "$DATA" --shell /usr/sbin/nologin takemybook
  if [ ! -f "$SETTINGS" ]; then
    (umask 077; cat > "$SETTINGS" <<EOF
BASE_URL=https://$domain
# Email, for "forgot password" and new-message mails. Remove the # and fill in your mail account.
# In the username and password, write @ as %40.
#SMTP_URL=smtps://USER:PASSWORD@smtp.example.com:465
#MAIL_FROM=TakeMyBook <hello@$domain>
# Shown to everyone on the privacy page.
#CONTACT_EMAIL=hello@$domain
#SITE_OWNER=Your name
EOF
)
  else
    sed -i "s|^BASE_URL=.*|BASE_URL=https://$domain|" "$SETTINGS"
  fi
  cat > /etc/systemd/system/takemybook.service <<EOF
[Unit]
Description=TakeMyBook website
After=network-online.target
Wants=network-online.target

[Service]
User=takemybook
WorkingDirectory=$APP
Environment=NODE_ENV=production HOST=127.0.0.1 PORT=3000 TRUST_PROXY=1 DATA_DIR=$DATA
EnvironmentFile=$SETTINGS
ExecStart=$NODE/bin/node server.js
StateDirectory=takemybook
StateDirectoryMode=0750
Restart=always
RestartSec=3
NoNewPrivileges=true
PrivateTmp=true
ProtectHome=true
ProtectSystem=strict

[Install]
WantedBy=multi-user.target
EOF
  cat > /etc/caddy/Caddyfile <<EOF
# Caddy gets and renews the HTTPS certificate by itself.
$domain {
	encode gzip
	reverse_proxy 127.0.0.1:3000
}
www.$domain {
	redir https://$domain{uri} permanent
}
EOF
  cat > /usr/local/bin/takemybook <<EOF
#!/bin/sh
# Shortcuts for running the site. Use with sudo.
case "\$1" in
  update) exec bash $APP/deploy/setup.sh ;;
  restart) exec systemctl restart takemybook caddy ;;
  logs) exec journalctl -u takemybook -u caddy -n 100 --no-pager ;;
  admin) cd $APP && exec runuser -u takemybook -- env DATA_DIR=$DATA $NODE/bin/node scripts/make-admin.js "\$2" ;;
  *) echo "Usage: sudo takemybook update | restart | logs | admin you@example.com" ;;
esac
EOF
  chmod 755 /usr/local/bin/takemybook
  systemctl daemon-reload
  systemctl enable --quiet takemybook caddy
  systemctl restart takemybook
  systemctl reload-or-restart caddy

  for _ in $(seq 20); do
    if curl -fsS http://127.0.0.1:3000/healthz > /dev/null 2>&1; then
      say "Done. The site is running on this server."
      echo "Once $domain points to this server's static IP, open https://$domain"
      return
    fi
    sleep 1
  done
  fail "the site did not start. Run: sudo takemybook logs"
}

main "$@"
exit

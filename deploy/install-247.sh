#!/usr/bin/env bash
set -euo pipefail

# NordVard 24/7 installer (Linux: Debian / Ubuntu / Raspberry Pi OS)
# Provides: 24/7 uptime, auto-restart on crash, auto-start on boot,
# Node.js 22+, built-in SQLite (WAL), and optional Cloudflare Tunnel.

APP_DIR="/opt/nordvard"
echo "==> Kontrollerar Node.js..."
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js 22+ krävs. Installera t.ex. via https://nodejs.org/"
  exit 1
fi
node -v

echo "==> Bygger NordVärd..."
cd "$APP_DIR"
npm install --production=false
npm run build

echo "==> Installerar systemd-tjänst (autostart vid omstart + omstart vid krasch)..."
sudo cp "$APP_DIR/deploy/nordvard.service" /etc/systemd/system/nordvard.service
sudo systemctl daemon-reload
sudo systemctl enable --now nordvard

echo "==> Verifierar lokal hälsa..."
sleep 2
curl -fsS http://127.0.0.1:3000/api/health
echo ""

echo "==> Vill du även starta Cloudflare Tunnel 24/7? Kör:"
echo "    cloudflared tunnel login"
echo "    cloudflared tunnel create nordvard"
echo "    cloudflared tunnel route dns nordvard din-doman.se"
echo "    sudo cp $APP_DIR/deploy/cloudflared-config.yml /etc/cloudflared/config.yml"
echo "    sudo cloudflared service install"
echo "    sudo systemctl enable --now cloudflared"
echo ""
echo "Klart! NordVärd körs nu 24/7 utan automatisk avstängning vid inaktivitet."

#!/usr/bin/env bash
# ============================================================================
# Mind Sculptor — 1-Command Oracle Cloud Always Free (Ubuntu) Setup Script
# Usage:
#   Plain IP (HTTP/WS):
#     bash oracle-setup.sh
#   With Custom Domain (Automatic Free HTTPS/WSS):
#     DOMAIN=play.yourdomain.com bash oracle-setup.sh
# ============================================================================
set -euo pipefail

REPO_URL="${REPO_URL:-https://github.com/sephmojo-alt/Commander-Tabletop-Simulator.git}"
BRANCH="${BRANCH:-feat/mind-sculptor}"
APP_DIR="${APP_DIR:-$HOME/mind-sculptor}"
DOMAIN_VAL="${DOMAIN:-:80}"

echo "=== [1/4] Installing Docker & Compose plugin ==="
if ! command -v docker >/dev/null 2>&1; then
  sudo apt-get update -y
  sudo apt-get install -y ca-certificates curl gnupg git
  curl -fsSL https://get.docker.com | sudo sh
  sudo usermod -aG docker "$USER" || true
fi

echo "=== [2/4] Opening HTTP (80) & HTTPS (443) in Oracle Ubuntu iptables ==="
# Oracle Ubuntu images ship with a strict INPUT REJECT rule by default.
sudo iptables -C INPUT -p tcp --dport 80 -j ACCEPT 2>/dev/null || sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 80 -j ACCEPT
sudo iptables -C INPUT -p tcp --dport 443 -j ACCEPT 2>/dev/null || sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 443 -j ACCEPT
sudo iptables -C INPUT -p udp --dport 443 -j ACCEPT 2>/dev/null || sudo iptables -I INPUT 6 -m state --state NEW -p udp --dport 443 -j ACCEPT
if command -v netfilter-persistent >/dev/null 2>&1; then
  sudo netfilter-persistent save || true
fi

echo "=== [3/4] Cloning / Updating Mind Sculptor ($BRANCH) ==="
if [ -d "$APP_DIR/.git" ]; then
  cd "$APP_DIR"
  git fetch origin "$BRANCH"
  git checkout "$BRANCH"
  git pull --ff-only origin "$BRANCH"
else
  git clone --branch "$BRANCH" "$REPO_URL" "$APP_DIR"
  cd "$APP_DIR"
fi

printf "DOMAIN=%s\n" "$DOMAIN_VAL" > "$APP_DIR/.env"

echo "=== [4/4] Building & Starting Always-On Containers ==="
sudo docker compose up -d --build

echo ""
echo "✅ Mind Sculptor is LIVE!"
if [ "$DOMAIN_VAL" = ":80" ]; then
  PUB_IP=$(curl -s https://api.ipify.org || echo "<YOUR_ORACLE_PUBLIC_IP>")
  echo "   Open: http://${PUB_IP}/"
  echo "   Health: http://${PUB_IP}/health"
else
  echo "   Open: https://${DOMAIN_VAL}/"
  echo "   Health: https://${DOMAIN_VAL}/health"
fi
echo ""
echo "To update later:"
echo "   cd $APP_DIR && git pull && sudo docker compose up -d --build"

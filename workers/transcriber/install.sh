#!/usr/bin/env bash
# ============================================================
# Install the FreeFrame Whisper worker on a Mac (Apple Silicon).
# ============================================================
# Usage, from this folder on the Mac:
#   ./install.sh                     # first install, asks for the Redis URL
#   ./install.sh                     # again later: updates and restarts it
#
# Installs into ~/freeframe-transcriber (a Python virtualenv plus a copy of
# worker.py), keeps settings in ~/.freeframe-transcriber.env, and registers a
# LaunchAgent so the worker starts at login and restarts if it stops.
# Logs: ~/Library/Logs/freeframe-transcriber.log
# Remove: ./install.sh --uninstall
# ============================================================
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
APP_DIR="$HOME/freeframe-transcriber"
ENV_FILE="$HOME/.freeframe-transcriber.env"
LABEL="com.freeframe.transcriber"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG="$HOME/Library/Logs/freeframe-transcriber.log"

say()  { printf '\n==> %s\n' "$*"; }
fail() { printf '\nERROR: %s\n' "$*" >&2; exit 1; }

if [ "${1:-}" = "--uninstall" ]; then
  launchctl bootout "gui/$(id -u)" "$PLIST" 2>/dev/null || true
  rm -f "$PLIST"
  rm -rf "$APP_DIR"
  say "Removed. Settings kept in $ENV_FILE (delete it by hand if you want)."
  exit 0
fi

[ "$(uname -s)" = "Darwin" ] || fail "this installer is for macOS"
[ "$(uname -m)" = "arm64" ] || echo "Note: not Apple Silicon, so Whisper will run on the CPU (faster-whisper)."

# --- Homebrew tools: FFmpeg for audio, a current Python for MLX ---
command -v brew >/dev/null 2>&1 || fail "Homebrew is needed: https://brew.sh"
for pkg in ffmpeg python@3.12; do
  if ! brew list --versions "$pkg" >/dev/null 2>&1; then
    say "Installing $pkg with Homebrew"
    brew install "$pkg"
  fi
done
PY="$(brew --prefix python@3.12)/bin/python3.12"
[ -x "$PY" ] || fail "python3.12 not found at $PY"

# --- settings ---
if [ ! -f "$ENV_FILE" ]; then
  say "Settings"
  echo "The Redis URL is the same one your FreeFrame worker on this Mac uses,"
  echo "for example  redis://192.168.1.20:6379/0  (add :password@ if Redis has one)."
  read -r -p "Redis URL: " REDIS_URL
  [ -n "$REDIS_URL" ] || fail "a Redis URL is required"
  umask 077
  cat > "$ENV_FILE" <<CONF
FREEFRAME_REDIS_URL=$REDIS_URL
# WHISPER_BACKEND=mlx
CONF
  echo "Saved to $ENV_FILE"
fi

# --- app ---
say "Installing the worker into $APP_DIR"
mkdir -p "$APP_DIR" "$(dirname "$PLIST")" "$(dirname "$LOG")"
[ -d "$APP_DIR/.venv" ] || "$PY" -m venv "$APP_DIR/.venv"
"$APP_DIR/.venv/bin/pip" install --quiet --upgrade pip
"$APP_DIR/.venv/bin/pip" install --quiet --upgrade -r "$HERE/requirements.txt"
cp "$HERE/worker.py" "$APP_DIR/worker.py"

# --- trusted certificates for FFmpeg ---
# Homebrew's FFmpeg uses its own OpenSSL, which ignores the macOS keychain. If
# this Mac reaches FreeFrame's storage over the LAN (an /etc/hosts entry to the
# NAS) and trusts the NAS's certificate through the keychain, as a Cloudflare
# Origin certificate is trusted, FFmpeg would refuse it. Build one bundle from
# the public roots plus every certificate the keychains hold, so the worker
# trusts exactly what the Mac's browser and curl trust. Rebuilt on each install.
say "Collecting trusted certificates"
CA_BUNDLE="$APP_DIR/ca-bundle.pem"
{
  cat "$("$APP_DIR/.venv/bin/python" -c 'import certifi; print(certifi.where())')"
  for kc in /System/Library/Keychains/SystemRootCertificates.keychain \
            /Library/Keychains/System.keychain \
            "$HOME/Library/Keychains/login.keychain-db"; do
    [ -e "$kc" ] && security find-certificate -a -p "$kc" 2>/dev/null || true
  done
  # A keychain can trust the NAS's Origin *certificate* itself, which macOS
  # accepts but OpenSSL does not (a leaf is no trust anchor for it). The roots
  # that sign Cloudflare Origin certificates, published by Cloudflare:
  for alg in rsa ecc; do
    curl -fsSL "https://developers.cloudflare.com/ssl/static/origin_ca_${alg}_root.pem" 2>/dev/null && echo || true
  done
} > "$CA_BUNDLE.tmp"
mv "$CA_BUNDLE.tmp" "$CA_BUNDLE"
echo "$(grep -c 'BEGIN CERTIFICATE' "$CA_BUNDLE") certificates in $CA_BUNDLE"

cat > "$APP_DIR/run.sh" <<'RUN'
#!/bin/bash
# Started by launchd. Loads settings, then runs one Whisper job at a time.
set -a; . "$HOME/.freeframe-transcriber.env"; set +a
# FFmpeg and Python read this: public roots plus what the keychains trust.
export SSL_CERT_FILE="$HOME/freeframe-transcriber/ca-bundle.pem"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
cd "$HOME/freeframe-transcriber"
exec .venv/bin/celery -A worker worker -Q transcription -c 1 -n "whisper@%h" --loglevel=info
RUN
chmod 0755 "$APP_DIR/run.sh"

# --- LaunchAgent ---
cat > "$PLIST" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>$APP_DIR/run.sh</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>30</integer>
  <key>StandardOutPath</key><string>$LOG</string>
  <key>StandardErrorPath</key><string>$LOG</string>
</dict>
</plist>
PL

say "Starting it"
launchctl bootout "gui/$(id -u)" "$PLIST" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"
sleep 5
if launchctl print "gui/$(id -u)/$LABEL" 2>/dev/null | grep -q "state = running"; then
  say "Running. The first job downloads the Whisper model (about 1.6 GB), so it is slower."
else
  echo "It did not stay up. Last lines of the log:"
  tail -n 20 "$LOG" 2>/dev/null || true
  exit 1
fi
echo "    Log:  tail -f $LOG"

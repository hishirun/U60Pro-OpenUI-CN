#!/bin/sh
# Safe installer for unlock-free dual-SIM u60-imei on stock ZTE U60 Pro (MU5250 / sdx75)
# Usage:
#   sh install_u60_imei.sh [--with-isolated-deps]
#
# Place either a compiled 'u60-imei' binary or 'u60-imei-resources.tar.gz' in the
# same directory as this script (or /tmp/u60-imei-port).

set -eu

EXPECTED_UNLOCK_FREE_SHA256="31ba70fb4b96320f110e99e2da9157653e61b05cf806ca95e8cd1839c2015a61"

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
PKG_DIR="$SCRIPT_DIR"
if [ ! -f "$PKG_DIR/u60-imei" ] && [ ! -f "$PKG_DIR/u60-imei-resources.tar.gz" ]; then
  [ -d /tmp/u60-imei-port ] && PKG_DIR="/tmp/u60-imei-port"
fi

SRC_BIN="$PKG_DIR/u60-imei"
RES_TAR="$PKG_DIR/u60-imei-resources.tar.gz"
DEPS_TAR="$PKG_DIR/u60-imei-deps.tar.gz"
BASE_DIR="/data/ufi-tools"
TARGET_DIR="$BASE_DIR/imei"
TARGET_BIN="$TARGET_DIR/u60-imei"
DEPS_DIR="$TARGET_DIR/deps"
WRAPPER="$TARGET_DIR/u60-imei-run"
FORCE_DEPS="${1:-}"

if [ "$(id -u)" -ne 0 ]; then
  echo "ERROR: Please run as root." >&2
  exit 1
fi

if [ -n "$FORCE_DEPS" ] && [ "$FORCE_DEPS" != "--with-isolated-deps" ]; then
  echo "Usage: sh $0 [--with-isolated-deps]" >&2
  exit 1
fi

if [ ! -f "$SRC_BIN" ] && [ ! -f "$RES_TAR" ]; then
  echo "ERROR: Cannot find $SRC_BIN or $RES_TAR" >&2
  echo "       Cross-compile u60-imei-stock.c first (see README.zh-CN.md) and place 'u60-imei' next to this script." >&2
  exit 1
fi

echo "[1/4] Installing unlock-free u60-imei binary to $TARGET_BIN ..."
mkdir -p "$TARGET_DIR"
chmod 700 "$BASE_DIR" "$TARGET_DIR"

STAGING="$(mktemp -d /data/local/tmp/u60-imei-install.XXXXXX)"
trap 'rm -rf "$STAGING"' EXIT

if [ -f "$SRC_BIN" ]; then
  cp "$SRC_BIN" "$STAGING/u60-imei"
else
  tar -xzf "$RES_TAR" -C "$STAGING"
  if [ ! -f "$STAGING/data/ufi-tools/imei/u60-imei" ]; then
    echo "ERROR: $RES_TAR does not contain ./data/ufi-tools/imei/u60-imei" >&2
    exit 1
  fi
  mv "$STAGING/data/ufi-tools/imei/u60-imei" "$STAGING/u60-imei"
fi

NEW_SHA="$(sha256sum "$STAGING/u60-imei" | awk '{print $1}')"
echo "  -> Binary SHA-256: $NEW_SHA"
if [ "$NEW_SHA" != "$EXPECTED_UNLOCK_FREE_SHA256" ]; then
  echo "  [WARN] SHA-256 differs from release build ($EXPECTED_UNLOCK_FREE_SHA256); continuing as custom build."
fi

if [ -f "$TARGET_BIN" ]; then
  OLD_SHA="$(sha256sum "$TARGET_BIN" 2>/dev/null | awk '{print $1}' || true)"
  if [ -n "$OLD_SHA" ] && [ "$OLD_SHA" != "$NEW_SHA" ] && [ ! -e "$TARGET_BIN.prev.bak" ]; then
    cp "$TARGET_BIN" "$TARGET_BIN.prev.bak"
    chmod 700 "$TARGET_BIN.prev.bak"
    echo "  -> Backed up previous binary ($OLD_SHA) to $TARGET_BIN.prev.bak"
  fi
fi

chmod 755 "$STAGING/u60-imei"
chown root:root "$STAGING/u60-imei" 2>/dev/null || true
cp "$STAGING/u60-imei" "$TARGET_BIN.tmp.$$"
chmod 755 "$TARGET_BIN.tmp.$$"
mv -f "$TARGET_BIN.tmp.$$" "$TARGET_BIN"

echo "[2/4] Checking system libdiag dependency ..."
NEED_ISOLATED=0
if [ ! -e /usr/lib/libdiag.so.1 ] && [ ! -e /usr/lib/libdiag.so ]; then
  echo "  -> System libdiag.so.1 missing."
  NEED_ISOLATED=1
fi
if [ "$FORCE_DEPS" = "--with-isolated-deps" ]; then
  NEED_ISOLATED=1
fi

if [ "$NEED_ISOLATED" -eq 1 ]; then
  if [ ! -f "$DEPS_TAR" ]; then
    echo "WARNING: isolated deps requested or libdiag.so.1 missing, and $DEPS_TAR not found." >&2
  else
    echo "[3/4] Unpacking isolated dependencies to $DEPS_DIR (does NOT overwrite system /lib or /usr/lib) ..."
    mkdir -p "$DEPS_DIR"
    tar -xzf "$DEPS_TAR" -C "$DEPS_DIR"
    cat > "$WRAPPER.tmp.$$" << 'EOF'
#!/bin/sh
DEPS_DIR="/data/ufi-tools/imei/deps"
export LD_LIBRARY_PATH="$DEPS_DIR/usr/lib:$DEPS_DIR/lib${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
exec /data/ufi-tools/imei/u60-imei "$@"
EOF
    chmod 755 "$WRAPPER.tmp.$$"
    mv -f "$WRAPPER.tmp.$$" "$WRAPPER"
    echo "  -> Created isolated wrapper: $WRAPPER"
  fi
else
  echo "[3/4] System libdiag.so.1 and musl libc are present on target."
fi

echo "[4/4] Verifying u60-imei execution (read-only checks) ..."
RUNNER="$TARGET_BIN"
[ -x "$WRAPPER" ] && RUNNER="$WRAPPER"

echo "  -> Running: $RUNNER selftest"
"$RUNNER" selftest

echo "  -> Running: $RUNNER read --slot all"
"$RUNNER" read --slot all || echo "  [WARN] 'read' returned non-zero (check diag-router status)"

echo ""
echo "Installation complete."
echo "  Binary:  $TARGET_BIN"
[ -x "$WRAPPER" ] && echo "  Wrapper: $WRAPPER"

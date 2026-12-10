#!/bin/sh
# U60 Pro (MU5250 / sdx75) stock system pre-check for unlock-free u60-imei (read-only)

set -eu

EXPECTED_UNLOCK_FREE_SHA256="31ba70fb4b96320f110e99e2da9157653e61b05cf806ca95e8cd1839c2015a61"
EXPECTED_LEGACY_SHA256="b09ded57f45f0422765d122f108bd0758a0db2cbd1536f7bc9643517008a179d"

echo "=== 1. System & Architecture ==="
uname -a
[ -f /etc/openwrt_release ] && cat /etc/openwrt_release
[ -f /tmp/sysinfo/board_name ] && echo "board_name: $(cat /tmp/sysinfo/board_name)"

echo ""
echo "=== 2. Required ELF Interpreter & libdiag Dependency Chain ==="
for p in \
  /lib/ld-musl-aarch64.so.1 \
  /lib/libc.so \
  /lib/libgcc_s.so.1 \
  /usr/lib/libdiag.so.1 \
  /usr/lib/libgthread-2.0.so.0 \
  /usr/lib/libglib-2.0.so.0 \
  /usr/lib/libpcre2-8.so.0 \
  /usr/lib/liblog.so.0 \
  /usr/lib/libstdc++.so.6 \
  /usr/lib/libtime_genoff.so.1
do
  if [ -e "$p" ]; then
    echo "  [OK]      $p"
  else
    echo "  [MISSING] $p"
  fi
done

echo ""
echo "=== 3. Qualcomm DIAG Daemon & Lock Tool ==="
if pidof diag-router >/dev/null 2>&1; then
  echo "  [OK]      diag-router running (PID: $(pidof diag-router))"
else
  echo "  [WARN]    diag-router not detected via pidof (check 'ps | grep diag')"
fi
if command -v flock >/dev/null 2>&1; then
  echo "  [OK]      flock available ($(command -v flock))"
else
  echo "  [MISSING] flock"
fi

echo ""
echo "=== 4. Modem NV Partition Block Nodes (Read-Only Presence Check) ==="
for part in modemst1 modemst2 fsg; do
  node="/dev/block/bootdevice/by-name/$part"
  if [ -e "$node" ]; then
    echo "  [OK]      $node"
  else
    echo "  [MISSING] $node"
  fi
done

echo ""
echo "=== 5. /data Storage & Existing u60-imei Status ==="
df -h /data 2>/dev/null || true
bin="/data/ufi-tools/imei/u60-imei"
if [ -x "$bin" ]; then
  sum=$(sha256sum "$bin" 2>/dev/null | awk '{print $1}')
  if [ "$sum" = "$EXPECTED_UNLOCK_FREE_SHA256" ]; then
    echo "  [OK]      $bin (unlock-free dual-SIM edition, sha256=$sum)"
  elif [ "$sum" = "$EXPECTED_LEGACY_SHA256" ]; then
    echo "  [WARN]    $bin (legacy locked edition, sha256=$sum)"
  else
    echo "  [INFO]    $bin (custom edition, sha256=$sum)"
  fi
else
  echo "  [INFO]    $bin not installed yet"
fi

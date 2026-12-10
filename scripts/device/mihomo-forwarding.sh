#!/bin/sh
# Permit only LAN <-> active Mihomo TUN traffic and exempt LAN redirected TCP
# from OpenWrt INPUT syn_flood throttling; do not weaken WAN firewall policy.
set -eu
active=false
if [ "${1:-sync}" != stop ] && ip link show mihomo0 >/dev/null 2>&1; then active=true; fi
for fw in iptables ip6tables; do
 if [ "$active" = true ]; then
  "$fw" -C FORWARD -i br-lan -o mihomo0 -j ACCEPT 2>/dev/null || "$fw" -I FORWARD 1 -i br-lan -o mihomo0 -j ACCEPT
  "$fw" -C FORWARD -i mihomo0 -o br-lan -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT 2>/dev/null || "$fw" -I FORWARD 1 -i mihomo0 -o br-lan -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT
  # auto-redirect DNATs LAN TCP connections into local INPUT; bypass INPUT syn_flood
  # (25/s burst 50) for br-lan DNAT traffic so bursty apps (JD/Taobao) don't drop SYNs.
  "$fw" -C INPUT -i br-lan -p tcp -m conntrack --ctstate DNAT -j ACCEPT 2>/dev/null || "$fw" -I INPUT 1 -i br-lan -p tcp -m conntrack --ctstate DNAT -j ACCEPT
 else
  while "$fw" -D FORWARD -i br-lan -o mihomo0 -j ACCEPT 2>/dev/null; do :; done
  while "$fw" -D FORWARD -i mihomo0 -o br-lan -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT 2>/dev/null; do :; done
  while "$fw" -D INPUT -i br-lan -p tcp -m conntrack --ctstate DNAT -j ACCEPT 2>/dev/null; do :; done
 fi
done

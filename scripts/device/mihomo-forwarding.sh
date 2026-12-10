#!/bin/sh
# Permit LAN <-> active Mihomo TUN traffic, exempt LAN redirected TCP/DNS from
# OpenWrt INPUT syn_flood throttling, and steer LAN DNS directly into Mihomo
# (:1053) when TUN is active so ChinaIP kernel bypass never breaks DNS split;
# do not weaken WAN firewall policy.
set -eu
base=${MIHOMO_BASE:-/data/plugins/mihomo}
active=false
dns_redir=false
if [ "${1:-sync}" != stop ] && ip link show mihomo0 >/dev/null 2>&1; then
 active=true
 if [ -f "$base/config.yaml" ] && grep -Eq '^[[:space:]]*listen:[[:space:]]*"?(:1053|0\.0\.0\.0:1053|\[::\]:1053)"?[[:space:]]*$' "$base/config.yaml"; then
  dns_redir=true
 fi
fi
if [ "$active" = true ] && [ -w /proc/sys/net/ipv6/route/max_size ]; then
 echo 16384 > /proc/sys/net/ipv6/route/max_size 2>/dev/null || true
fi
for fw in iptables ip6tables; do
 if [ "$active" = true ]; then
  # Clean up legacy conntrack-restricted return rule if present before inserting full local TUN return rule.
  while "$fw" -D FORWARD -i mihomo0 -o br-lan -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT 2>/dev/null; do :; done
  "$fw" -C FORWARD -i br-lan -o mihomo0 -j ACCEPT 2>/dev/null || "$fw" -I FORWARD 1 -i br-lan -o mihomo0 -j ACCEPT
  "$fw" -C FORWARD -i mihomo0 -o br-lan -j ACCEPT 2>/dev/null || "$fw" -I FORWARD 1 -i mihomo0 -o br-lan -j ACCEPT
  "$fw" -C INPUT -i mihomo0 -j ACCEPT 2>/dev/null || "$fw" -I INPUT 1 -i mihomo0 -j ACCEPT
  # auto-redirect DNATs LAN TCP connections into local INPUT; bypass INPUT syn_flood
  # (25/s burst 50) for br-lan DNAT traffic so bursty apps (JD/Taobao/Douyin) don't drop SYNs.
  "$fw" -C INPUT -i br-lan -p tcp -m conntrack --ctstate DNAT -j ACCEPT 2>/dev/null || "$fw" -I INPUT 1 -i br-lan -p tcp -m conntrack --ctstate DNAT -j ACCEPT
  if [ "$dns_redir" = true ]; then
   "$fw" -C INPUT -i br-lan -p udp --dport 1053 -j ACCEPT 2>/dev/null || "$fw" -I INPUT 1 -i br-lan -p udp --dport 1053 -j ACCEPT
   "$fw" -C INPUT -i br-lan -p tcp --dport 1053 -j ACCEPT 2>/dev/null || "$fw" -I INPUT 1 -i br-lan -p tcp --dport 1053 -j ACCEPT
   "$fw" -t nat -C PREROUTING -i br-lan -p udp --dport 53 -j REDIRECT --to-ports 1053 2>/dev/null || "$fw" -t nat -I PREROUTING 1 -i br-lan -p udp --dport 53 -j REDIRECT --to-ports 1053
   "$fw" -t nat -C PREROUTING -i br-lan -p tcp --dport 53 -j REDIRECT --to-ports 1053 2>/dev/null || "$fw" -t nat -I PREROUTING 1 -i br-lan -p tcp --dport 53 -j REDIRECT --to-ports 1053
  else
   while "$fw" -t nat -D PREROUTING -i br-lan -p udp --dport 53 -j REDIRECT --to-ports 1053 2>/dev/null; do :; done
   while "$fw" -t nat -D PREROUTING -i br-lan -p tcp --dport 53 -j REDIRECT --to-ports 1053 2>/dev/null; do :; done
   while "$fw" -D INPUT -i br-lan -p udp --dport 1053 -j ACCEPT 2>/dev/null; do :; done
   while "$fw" -D INPUT -i br-lan -p tcp --dport 1053 -j ACCEPT 2>/dev/null; do :; done
  fi
 else
  while "$fw" -t nat -D PREROUTING -i br-lan -p udp --dport 53 -j REDIRECT --to-ports 1053 2>/dev/null; do :; done
  while "$fw" -t nat -D PREROUTING -i br-lan -p tcp --dport 53 -j REDIRECT --to-ports 1053 2>/dev/null; do :; done
  while "$fw" -D INPUT -i br-lan -p udp --dport 1053 -j ACCEPT 2>/dev/null; do :; done
  while "$fw" -D INPUT -i br-lan -p tcp --dport 1053 -j ACCEPT 2>/dev/null; do :; done
  while "$fw" -D INPUT -i br-lan -p tcp -m conntrack --ctstate DNAT -j ACCEPT 2>/dev/null; do :; done
  while "$fw" -D INPUT -i mihomo0 -j ACCEPT 2>/dev/null; do :; done
  while "$fw" -D FORWARD -i br-lan -o mihomo0 -j ACCEPT 2>/dev/null; do :; done
  while "$fw" -D FORWARD -i mihomo0 -o br-lan -j ACCEPT 2>/dev/null; do :; done
  while "$fw" -D FORWARD -i mihomo0 -o br-lan -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT 2>/dev/null; do :; done
 fi
done

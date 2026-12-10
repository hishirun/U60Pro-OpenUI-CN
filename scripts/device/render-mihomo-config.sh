#!/bin/sh
# Render a Mihomo config from a raw subscription YAML and optional preset template.
# Usage: render-config.sh <source_yaml> <target_yaml> [template_id]
set -eu
base=${MIHOMO_BASE:-/data/plugins/mihomo}
source=$1
target=$2
template_id=${3:-raw}

export MIHOMO_SECRET
MIHOMO_SECRET=$(sed -n 's/^secret: "\([A-Za-z0-9_-]*\)"$/\1/p' "$base/config.yaml")
[ -n "$MIHOMO_SECRET" ]

case "$template_id" in
  ""|raw)
    "$base/yq" 'pick(["proxies", "proxy-groups", "proxy-providers", "rule-providers", "rules", "sub-rules", "hosts", "sniffer", "dns"])' "$source" > "$target"
    ;;
  *)
    case "$template_id" in
      *[!A-Za-z0-9_-]*)
        echo "Invalid template id: $template_id" >&2
        exit 1
        ;;
    esac
    tpl_file="$base/templates/${template_id}.yaml"
    [ -f "$tpl_file" ] || { echo "Template not found: $tpl_file" >&2; exit 1; }
    "$base/yq" eval-all '
      (select(fileIndex == 0) | pick(["proxies", "proxy-providers", "hosts"])) *
      (select(fileIndex == 1) | pick(["proxy-groups", "rule-providers", "rules", "sniffer", "dns"]))
    ' "$source" "$tpl_file" > "$target"
    ;;
esac

if [ "$("$base/yq" '."proxy-groups" | length' "$target")" = 0 ]; then
    "$base/yq" -i '."proxy-groups" = [{"name":"节点选择","type":"select","proxies":(["自动选择","DIRECT"] + [.proxies[].name]),"use":((."proxy-providers" // {}) | keys)},{"name":"自动选择","type":"url-test","proxies":[.proxies[].name],"use":((."proxy-providers" // {}) | keys),"url":"https://www.gstatic.com/generate_204","interval":1800,"lazy":true}]' "$target"
fi
if [ "$("$base/yq" '.rules | length' "$target")" = 0 ]; then
    "$base/yq" -i '.rules = ["MATCH," + ."proxy-groups"[0].name]' "$target"
fi
"$base/yq" -i '
  ."mixed-port" = 7890 |
  ."allow-lan" = false |
  ."bind-address" = "127.0.0.1" |
  .mode = "rule" |
  ."log-level" = "warning" |
  ."external-controller" = "192.168.0.1:9091" |
  ."external-ui" = "/data/plugins/mihomo/ui" |
  .secret = strenv(MIHOMO_SECRET) |
  .ipv6 = true |
  ."find-process-mode" = "off" |
  ."tcp-concurrent" = true |
  .profile = {"store-selected":true,"store-fake-ip":true} |
  .tun = {"enable":true,"device":"mihomo0","stack":"mixed","auto-route":true,"auto-redirect":true,"auto-detect-interface":true,"mtu":1400,"dns-hijack":["any:53","tcp://any:53"],"route-exclude-address":["10.0.0.0/8","100.64.0.0/10","172.16.0.0/12","192.168.0.0/16","fc00::/7","fe80::/10"]} |
  with(."proxy-groups"[] | select(.type == "url-test" or .type == "fallback"); .lazy = true | with(select((.interval // 0) < 1800); .interval = 1800))
' "$target"
"$base/yq" -i '.secret style="double"' "$target"

# Keep sniffed domains for rule matching without reverse-mapping shared CDN IPs
# or discarding real HTTPDNS/direct IPs on domestic apps.
if [ "$("$base/yq" '.sniffer.enable // false' "$target")" = true ]; then
    "$base/yq" -i '
      .sniffer."force-dns-mapping" = false |
      .sniffer."parse-pure-ip" = true |
      .sniffer."override-destination" = false |
      (select(.sniffer.sniff.HTTP != null) | .sniffer.sniff.HTTP."override-destination" = false) |
      (select(.sniffer.sniff.TLS != null) | .sniffer.sniff.TLS."override-destination" = false) |
      (select(.sniffer.sniff.QUIC != null) | .sniffer.sniff.QUIC."override-destination" = false)
    ' "$target"
fi

# Apply the explicitly enabled device DNS policy after importing subscription settings.
if [ -f "$base/dns-split.enabled" ]; then
    sh "$base/apply-dns.sh" "$target"
fi
# Otherwise DNS policy and upstreams follow the subscription.
if [ "$("$base/yq" '.dns.enable' "$target")" = true ]; then
    "$base/yq" -i '.dns.listen = ":1053"' "$target"
else
    "$base/yq" -i '.tun."dns-hijack" = []' "$target"
fi

# Kernel-level China IP bypass: exclude mainland China IPv4/IPv6 CIDRs from TUN
# and auto-redirect so domestic TCP/UDP/QUIC traffic forwards natively in kernel
# (Qualcomm IPA hardware offload) instead of copying through userspace Mihomo.
CN_IP_SET=""
for rp in ChinaIP cn_ip CNIP; do
    if "$base/yq" -e '."rule-providers"."'"$rp"'".behavior == "ipcidr"' "$target" >/dev/null 2>&1; then
        CN_IP_SET="$rp"
        break
    fi
done
if [ -z "$CN_IP_SET" ]; then
    for cand in "$base/ruleset/tpl-666-ChinaIP.mrs" "$base/ruleset/tpl-mcx-cn-ip.mrs"; do
        if [ -s "$cand" ]; then
            export CN_IP_PATH="$cand"
            "$base/yq" -i '."rule-providers"."u60-cn-ip" = {"type":"file","behavior":"ipcidr","format":"mrs","path":strenv(CN_IP_PATH)}' "$target"
            CN_IP_SET="u60-cn-ip"
            break
        fi
    done
fi
if [ -n "$CN_IP_SET" ]; then
    export CN_IP_SET
    "$base/yq" -i '.tun."route-exclude-address-set" = [strenv(CN_IP_SET)]' "$target"
fi

# Ensure device-local direct-hosts / WireGuard endpoint hostnames bypass proxies directly.
prepend_direct_rule() {
    rule=$1
    export DIRECT_RULE="$rule"
    "$base/yq" -i '.rules = (if ((.rules // []) | contains([strenv(DIRECT_RULE)])) then (.rules // []) else ([strenv(DIRECT_RULE)] + (.rules // [])) end)' "$target"
}

DIRECT_HOSTS_FILE=${MIHOMO_DIRECT_HOSTS:-$base/direct-hosts}
if [ -s "$DIRECT_HOSTS_FILE" ]; then
    while IFS= read -r raw_line || [ -n "$raw_line" ]; do
        entry=$(printf '%s' "$raw_line" | sed 's/#.*//; s/^[[:space:]]*//; s/[[:space:]]*$//')
        [ -n "$entry" ] || continue
        case "$entry" in
            +.*)
                dom=${entry#+}
                dom=${dom#.}
                case "$dom" in ''|*[!A-Za-z0-9.-]*|*..*|.*|*.) continue ;; esac
                prepend_direct_rule "DOMAIN-SUFFIX,$dom,DIRECT"
                ;;
            *)
                case "$entry" in ''|*[!A-Za-z0-9.-]*|*..*|.*|*.) continue ;; esac
                prepend_direct_rule "DOMAIN,$entry,DIRECT"
                ;;
        esac
    done < "$DIRECT_HOSTS_FILE"
fi

WG_CONF=${WG_CONFIG:-/data/plugins/wireguard/profile.conf}
if [ -s "$WG_CONF" ]; then
    sed -n 's/^[[:space:]]*Endpoint[[:space:]]*=[[:space:]]*//p' "$WG_CONF" | while IFS= read -r ep; do
        ep=${ep%%#*}
        ep=$(printf '%s' "$ep" | tr -d ' \t\r')
        host=${ep%:*}
        case "$host" in
            ''|*[!A-Za-z0-9.-]*|*..*|.*|*.|*:*) continue ;;
        esac
        case "$host" in
            *[!0-9.]*) prepend_direct_rule "DOMAIN,$host,DIRECT" ;;
        esac
    done
fi

if [ -f "$base/transparent.disabled" ]; then
    "$base/yq" -i '.tun.enable = false' "$target"
fi
chmod 600 "$target"

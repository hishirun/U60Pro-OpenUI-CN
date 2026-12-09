#!/bin/sh
set -eu
base=${MIHOMO_BASE:-/data/plugins/mihomo}
source=$1
target=$2
template=${3:-raw}

export MIHOMO_SECRET
MIHOMO_SECRET=$(sed -n 's/^secret: "\([A-Za-z0-9_-]*\)"$/\1/p' "$base/config.yaml")
[ -n "$MIHOMO_SECRET" ]

if [ -z "$template" ] || [ "$template" = "raw" ]; then
    "$base/yq" 'pick(["proxies", "proxy-groups", "proxy-providers", "rule-providers", "rules", "sub-rules", "hosts", "sniffer", "dns"])' "$source" > "$target"
else
    case "$template" in
        *[!A-Za-z0-9_-]*) echo "Invalid template id: $template" >&2; exit 1 ;;
    esac
    tpl_file=""
    if [ -s "$base/templates/presets.json" ]; then
        tpl_file=$(TPL_ID="$template" "$base/yq" -p=json -r '(if kind == "seq" then . else (.presets // .templates // []) end)[] | select(.id == strenv(TPL_ID)) | .yaml_file // ""' "$base/templates/presets.json" 2>/dev/null || true)
    fi
    [ -n "$tpl_file" ] || tpl_file="$template.yaml"
    case "$tpl_file" in
        */*|*..*) echo "Invalid template file: $tpl_file" >&2; exit 1 ;;
    esac
    tpl="$base/templates/$tpl_file"
    [ -s "$tpl" ] || { echo "Template not found: $tpl" >&2; exit 1; }
    "$base/yq" eval-all '(select(fileIndex == 0) | pick(["proxies", "proxy-providers", "hosts"])) * (select(fileIndex == 1) | pick(["proxy-groups", "rule-providers", "rules", "sniffer", "dns"]))' "$source" "$tpl" > "$target"
fi

if [ "$("$base/yq" '."proxy-groups" | length' "$target")" = 0 ]; then
    "$base/yq" -i '."proxy-groups" = [{"name":"节点选择","type":"select","proxies":(["自动选择","DIRECT"] + [.proxies[].name]),"use":((."proxy-providers" // {}) | keys)},{"name":"自动选择","type":"url-test","proxies":[.proxies[].name],"use":((."proxy-providers" // {}) | keys),"url":"https://www.gstatic.com/generate_204","interval":300}]' "$target"
fi
if [ "$("$base/yq" '.rules | length' "$target")" = 0 ]; then
    "$base/yq" -i '.rules = ["MATCH," + ."proxy-groups"[0].name]' "$target"
fi
"$base/yq" -i '
  ."mixed-port" = 7890 |
  ."allow-lan" = false |
  ."bind-address" = "127.0.0.1" |
  .mode = "rule" |
  ."log-level" = "info" |
  ."external-controller" = "192.168.0.1:9091" |
  ."external-ui" = "/data/plugins/mihomo/ui" |
  .secret = strenv(MIHOMO_SECRET) |
  .ipv6 = true |
  .profile = {"store-selected":true} |
  .tun = {"enable":true,"device":"mihomo0","stack":"gvisor","auto-route":true,"auto-redirect":true,"auto-detect-interface":true,"mtu":1500,"dns-hijack":["any:53","tcp://any:53"],"route-exclude-address":["10.0.0.0/8","172.16.0.0/12","192.168.0.0/16","fc00::/7","fe80::/10"]}
' "$target"
"$base/yq" -i '.secret style="double"' "$target"
# Apply the explicitly enabled device DNS policy after importing subscription settings.
if [ -f "$base/dns-split.enabled" ]; then
    sh "$base/apply-dns.sh" "$target"
fi
# Otherwise DNS policy and upstreams follow the subscription.
if [ "$("$base/yq" '.dns.enable' "$target")" = true ]; then
    "$base/yq" -i '.dns.listen = "127.0.0.1:1053"' "$target"
else
    "$base/yq" -i '.tun."dns-hijack" = []' "$target"
fi
if [ -f "$base/transparent.disabled" ]; then
    "$base/yq" -i '.tun.enable = false' "$target"
fi
chmod 600 "$target"

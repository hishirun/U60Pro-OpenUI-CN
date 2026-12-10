#!/bin/sh
# Opt-in DNS split. Keep subscription nodes, routing and private node resolvers.
set -eu
base=${MIHOMO_BASE:-/data/plugins/mihomo}
target=$1
[ -s "$base/ruleset/u60-dns-cn.mrs" ] || { echo 'Missing mainland DNS domain ruleset' >&2; exit 1; }

DNS_PROXY_GROUP=""
if [ -s "$base/dns-proxy-group" ]; then
    cand=$(tr -d '\r\n' < "$base/dns-proxy-group")
    export DNS_PROXY_GROUP="$cand"
    if [ -n "$cand" ] && "$base/yq" -e '."proxy-groups"[] | select(.name == strenv(DNS_PROXY_GROUP))' "$target" >/dev/null 2>&1; then
        DNS_PROXY_GROUP="$cand"
    else
        DNS_PROXY_GROUP=""
    fi
fi

if [ -z "$DNS_PROXY_GROUP" ]; then
    DNS_PROXY_GROUP=$("$base/yq" '([."proxy-groups"[] | select(.type == "select" and .name != "DIRECT" and .name != "REJECT") | .name][0]) // ([."proxy-groups"[] | select(.name != "DIRECT" and .name != "REJECT") | .name][0]) // ""' "$target")
fi

export DNS_PROXY_GROUP
[ -n "$DNS_PROXY_GROUP" ] && [ "$DNS_PROXY_GROUP" != DIRECT ] && [ "$DNS_PROXY_GROUP" != REJECT ]
"$base/yq" -e '."proxy-groups"[] | select(.name == strenv(DNS_PROXY_GROUP))' "$target" >/dev/null
export DNS_CN_PATH="$base/ruleset/u60-dns-cn.mrs"
"$base/yq" -i '
 ."rule-providers"."u60-dns-cn" = {"type":"file","behavior":"domain","format":"mrs","path":strenv(DNS_CN_PATH)} |
 .dns.enable = true |
 .dns.ipv6 = true |
 .dns.listen = "127.0.0.1:1053" |
 .dns."cache-algorithm" = "arc" |
 .dns."enhanced-mode" = "fake-ip" |
 .dns."fake-ip-filter-mode" = "blacklist" |
 .dns."fake-ip-filter" = (((.dns."fake-ip-filter" // []) + [
   "rule-set:u60-dns-cn", "+.cn",
   "+.jd.com", "+.360buyimg.com", "+.taobao.com", "+.tmall.com",
   "+.alicdn.com", "+.alipay.com", "+.alipayobjects.com", "+.mmstat.com",
   "+.qq.com", "+.qqmusic.com", "+.tencent.com", "+.gtimg.com", "+.music.163.com",
   "+.douyinvod.com", "+.douyinpic.com", "+.byteimg.com", "+.amemv.com",
   "+.lan", "+.local"
 ]) | unique) |
 .dns."default-nameserver" = ["223.5.5.5", "119.29.29.29"] |
 .dns."proxy-server-nameserver" = (((.dns."proxy-server-nameserver" // []) | select(length > 0)) // ["https://223.5.5.5/dns-query", "https://1.12.12.12/dns-query"])
' "$target"
"$base/yq" -i '
 .dns.nameserver = [("https://1.1.1.1/dns-query#" + strenv(DNS_PROXY_GROUP)), ("https://8.8.8.8/dns-query#" + strenv(DNS_PROXY_GROUP))] |
 .dns."direct-nameserver" = ["https://223.5.5.5/dns-query", "https://1.12.12.12/dns-query"] |
 .dns."direct-nameserver-follow-policy" = false |
 .dns."nameserver-policy"."rule-set:u60-dns-cn" = ["https://223.5.5.5/dns-query", "https://1.12.12.12/dns-query"] |
 .dns."nameserver-policy"."+.cn" = ["https://223.5.5.5/dns-query", "https://1.12.12.12/dns-query"] |
 .dns."nameserver-policy"."+.jd.com" = ["https://223.5.5.5/dns-query", "https://1.12.12.12/dns-query"] |
 .dns."nameserver-policy"."+.360buyimg.com" = ["https://223.5.5.5/dns-query", "https://1.12.12.12/dns-query"] |
 .dns."nameserver-policy"."+.taobao.com" = ["https://223.5.5.5/dns-query", "https://1.12.12.12/dns-query"] |
 .dns."nameserver-policy"."+.tmall.com" = ["https://223.5.5.5/dns-query", "https://1.12.12.12/dns-query"] |
 .dns."nameserver-policy"."+.alicdn.com" = ["https://223.5.5.5/dns-query", "https://1.12.12.12/dns-query"] |
 .dns."nameserver-policy"."+.alipay.com" = ["https://223.5.5.5/dns-query", "https://1.12.12.12/dns-query"] |
 .dns."nameserver-policy"."+.alipayobjects.com" = ["https://223.5.5.5/dns-query", "https://1.12.12.12/dns-query"] |
 .dns."nameserver-policy"."+.mmstat.com" = ["https://223.5.5.5/dns-query", "https://1.12.12.12/dns-query"] |
 .dns."nameserver-policy"."+.qq.com" = ["https://1.12.12.12/dns-query", "https://223.5.5.5/dns-query"] |
 .dns."nameserver-policy"."+.qqmusic.com" = ["https://1.12.12.12/dns-query", "https://223.5.5.5/dns-query"] |
 .dns."nameserver-policy"."+.tencent.com" = ["https://1.12.12.12/dns-query", "https://223.5.5.5/dns-query"] |
 .dns."nameserver-policy"."+.gtimg.com" = ["https://1.12.12.12/dns-query", "https://223.5.5.5/dns-query"] |
 .dns."nameserver-policy"."+.music.163.com" = ["https://223.5.5.5/dns-query", "https://1.12.12.12/dns-query"] |
 .dns."nameserver-policy"."+.douyinvod.com" = ["https://223.5.5.5/dns-query", "https://1.12.12.12/dns-query"] |
 .dns."nameserver-policy"."+.douyinpic.com" = ["https://223.5.5.5/dns-query", "https://1.12.12.12/dns-query"] |
 .dns."nameserver-policy"."+.byteimg.com" = ["https://223.5.5.5/dns-query", "https://1.12.12.12/dns-query"] |
 .dns."nameserver-policy"."+.amemv.com" = ["https://223.5.5.5/dns-query", "https://1.12.12.12/dns-query"] |
 del(.dns.fallback, .dns."fallback-filter")
' "$target"

# Also bind any active template's domestic domain rule-providers to domestic DoH DNS
# so CDN domains present in China/Direct/AppleCN/cn_domain never fall through to overseas DoH
# or trigger cellular UDP:53 flood throttling.
for rp in China Direct AppleCN cn_domain private_domain; do
    if "$base/yq" -e '."rule-providers"."'"$rp"'".behavior == "domain"' "$target" >/dev/null 2>&1; then
        export RP_KEY="rule-set:$rp"
        "$base/yq" -i '
          .dns."fake-ip-filter" = ((.dns."fake-ip-filter" + [strenv(RP_KEY)]) | unique) |
          .dns."nameserver-policy".[strenv(RP_KEY)] = ["https://223.5.5.5/dns-query", "https://1.12.12.12/dns-query"]
        ' "$target"
    fi
done

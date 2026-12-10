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
 .dns.listen = ":1053" |
 .dns."cache-algorithm" = "arc" |
 .dns."enhanced-mode" = "fake-ip" |
 .dns."fake-ip-filter-mode" = "blacklist" |
 .dns."fake-ip-filter" = (((.dns."fake-ip-filter" // []) + [
   "rule-set:u60-dns-cn", "+.cn",
   "+.jd.com", "+.360buyimg.com", "+.jddebug.com",
   "+.taobao.com", "+.tmall.com", "+.alicdn.com", "+.tbcache.com",
   "+.alipay.com", "+.alipayobjects.com", "+.mmstat.com",
   "+.pinduoduo.com", "+.yangkeduo.com", "+.pddpic.com",
   "+.meituan.com", "+.meituan.net", "+.dianping.com", "+.ele.me",
   "+.amap.com", "+.autonavi.com",
   "+.qq.com", "+.qqmusic.com", "+.tencent.com", "+.tencent-cloud.net", "+.gtimg.com", "+.qpic.cn", "+.tdnsv6.com",
   "+.douyinvod.com", "+.douyinpic.com", "+.douyincdn.com", "+.byteimg.com", "+.amemv.com", "+.snssdk.com", "+.toutiao.com",
   "+.bilibili.com", "+.hdslb.com", "+.bilivideo.com",
   "+.xiaohongshu.com", "+.xhscdn.com",
   "+.kuaishou.com", "+.yximgs.com",
   "+.music.163.com", "+.163.com", "+.126.net",
   "+.weibo.com", "+.baidu.com", "+.bdstatic.com",
   "+.mi.com", "+.xiaomi.com", "+.huawei.com",
   "+.apple.com.cn", "+.icloud.com.cn",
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
 .dns."nameserver-policy"."+.jddebug.com" = ["https://223.5.5.5/dns-query", "https://1.12.12.12/dns-query"] |
 .dns."nameserver-policy"."+.taobao.com" = ["https://223.5.5.5/dns-query", "https://1.12.12.12/dns-query"] |
 .dns."nameserver-policy"."+.tmall.com" = ["https://223.5.5.5/dns-query", "https://1.12.12.12/dns-query"] |
 .dns."nameserver-policy"."+.alicdn.com" = ["https://223.5.5.5/dns-query", "https://1.12.12.12/dns-query"] |
 .dns."nameserver-policy"."+.tbcache.com" = ["https://223.5.5.5/dns-query", "https://1.12.12.12/dns-query"] |
 .dns."nameserver-policy"."+.alipay.com" = ["https://223.5.5.5/dns-query", "https://1.12.12.12/dns-query"] |
 .dns."nameserver-policy"."+.alipayobjects.com" = ["https://223.5.5.5/dns-query", "https://1.12.12.12/dns-query"] |
 .dns."nameserver-policy"."+.mmstat.com" = ["https://223.5.5.5/dns-query", "https://1.12.12.12/dns-query"] |
 .dns."nameserver-policy"."+.pinduoduo.com" = ["https://223.5.5.5/dns-query", "https://1.12.12.12/dns-query"] |
 .dns."nameserver-policy"."+.yangkeduo.com" = ["https://223.5.5.5/dns-query", "https://1.12.12.12/dns-query"] |
 .dns."nameserver-policy"."+.pddpic.com" = ["https://223.5.5.5/dns-query", "https://1.12.12.12/dns-query"] |
 .dns."nameserver-policy"."+.meituan.com" = ["https://223.5.5.5/dns-query", "https://1.12.12.12/dns-query"] |
 .dns."nameserver-policy"."+.meituan.net" = ["https://223.5.5.5/dns-query", "https://1.12.12.12/dns-query"] |
 .dns."nameserver-policy"."+.dianping.com" = ["https://223.5.5.5/dns-query", "https://1.12.12.12/dns-query"] |
 .dns."nameserver-policy"."+.ele.me" = ["https://223.5.5.5/dns-query", "https://1.12.12.12/dns-query"] |
 .dns."nameserver-policy"."+.amap.com" = ["https://223.5.5.5/dns-query", "https://1.12.12.12/dns-query"] |
 .dns."nameserver-policy"."+.autonavi.com" = ["https://223.5.5.5/dns-query", "https://1.12.12.12/dns-query"] |
 .dns."nameserver-policy"."+.qq.com" = ["https://1.12.12.12/dns-query", "https://223.5.5.5/dns-query"] |
 .dns."nameserver-policy"."+.qqmusic.com" = ["https://1.12.12.12/dns-query", "https://223.5.5.5/dns-query"] |
 .dns."nameserver-policy"."+.tencent.com" = ["https://1.12.12.12/dns-query", "https://223.5.5.5/dns-query"] |
 .dns."nameserver-policy"."+.tencent-cloud.net" = ["https://1.12.12.12/dns-query", "https://223.5.5.5/dns-query"] |
 .dns."nameserver-policy"."+.gtimg.com" = ["https://1.12.12.12/dns-query", "https://223.5.5.5/dns-query"] |
 .dns."nameserver-policy"."+.qpic.cn" = ["https://1.12.12.12/dns-query", "https://223.5.5.5/dns-query"] |
 .dns."nameserver-policy"."+.tdnsv6.com" = ["https://1.12.12.12/dns-query", "https://223.5.5.5/dns-query"] |
 .dns."nameserver-policy"."+.douyinvod.com" = ["https://223.5.5.5/dns-query", "https://1.12.12.12/dns-query"] |
 .dns."nameserver-policy"."+.douyinpic.com" = ["https://223.5.5.5/dns-query", "https://1.12.12.12/dns-query"] |
 .dns."nameserver-policy"."+.douyincdn.com" = ["https://223.5.5.5/dns-query", "https://1.12.12.12/dns-query"] |
 .dns."nameserver-policy"."+.byteimg.com" = ["https://223.5.5.5/dns-query", "https://1.12.12.12/dns-query"] |
 .dns."nameserver-policy"."+.amemv.com" = ["https://223.5.5.5/dns-query", "https://1.12.12.12/dns-query"] |
 .dns."nameserver-policy"."+.snssdk.com" = ["https://223.5.5.5/dns-query", "https://1.12.12.12/dns-query"] |
 .dns."nameserver-policy"."+.toutiao.com" = ["https://223.5.5.5/dns-query", "https://1.12.12.12/dns-query"] |
 .dns."nameserver-policy"."+.bilibili.com" = ["https://223.5.5.5/dns-query", "https://1.12.12.12/dns-query"] |
 .dns."nameserver-policy"."+.hdslb.com" = ["https://223.5.5.5/dns-query", "https://1.12.12.12/dns-query"] |
 .dns."nameserver-policy"."+.bilivideo.com" = ["https://223.5.5.5/dns-query", "https://1.12.12.12/dns-query"] |
 .dns."nameserver-policy"."+.xiaohongshu.com" = ["https://223.5.5.5/dns-query", "https://1.12.12.12/dns-query"] |
 .dns."nameserver-policy"."+.xhscdn.com" = ["https://223.5.5.5/dns-query", "https://1.12.12.12/dns-query"] |
 .dns."nameserver-policy"."+.kuaishou.com" = ["https://223.5.5.5/dns-query", "https://1.12.12.12/dns-query"] |
 .dns."nameserver-policy"."+.yximgs.com" = ["https://223.5.5.5/dns-query", "https://1.12.12.12/dns-query"] |
 .dns."nameserver-policy"."+.music.163.com" = ["https://223.5.5.5/dns-query", "https://1.12.12.12/dns-query"] |
 .dns."nameserver-policy"."+.163.com" = ["https://223.5.5.5/dns-query", "https://1.12.12.12/dns-query"] |
 .dns."nameserver-policy"."+.126.net" = ["https://223.5.5.5/dns-query", "https://1.12.12.12/dns-query"] |
 .dns."nameserver-policy"."+.weibo.com" = ["https://223.5.5.5/dns-query", "https://1.12.12.12/dns-query"] |
 .dns."nameserver-policy"."+.baidu.com" = ["https://223.5.5.5/dns-query", "https://1.12.12.12/dns-query"] |
 .dns."nameserver-policy"."+.bdstatic.com" = ["https://223.5.5.5/dns-query", "https://1.12.12.12/dns-query"] |
 .dns."nameserver-policy"."+.mi.com" = ["https://223.5.5.5/dns-query", "https://1.12.12.12/dns-query"] |
 .dns."nameserver-policy"."+.xiaomi.com" = ["https://223.5.5.5/dns-query", "https://1.12.12.12/dns-query"] |
 .dns."nameserver-policy"."+.huawei.com" = ["https://223.5.5.5/dns-query", "https://1.12.12.12/dns-query"] |
 .dns."nameserver-policy"."+.apple.com.cn" = ["https://223.5.5.5/dns-query", "https://1.12.12.12/dns-query"] |
 .dns."nameserver-policy"."+.icloud.com.cn" = ["https://223.5.5.5/dns-query", "https://1.12.12.12/dns-query"] |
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

add_real_dns_host() {
    pat=$1
    bind_domestic=$2
    export HOST_PAT="$pat"
    "$base/yq" -i '.dns."fake-ip-filter" = ((.dns."fake-ip-filter" + [strenv(HOST_PAT)]) | unique)' "$target"
    if [ "$bind_domestic" = true ]; then
        "$base/yq" -i '.dns."nameserver-policy".[strenv(HOST_PAT)] = ["https://223.5.5.5/dns-query", "https://1.12.12.12/dns-query"]' "$target"
    fi
}

# Never return Fake-IPs to device-hosted Tailscale / WireGuard endpoints or user direct-hosts.
TS_CONF=${TS_CONFIG:-/data/plugins/tailscale/config.json}
if [ -s "$TS_CONF" ]; then
    ts_url=$("$base/yq" -r '.control_url // ""' "$TS_CONF" 2>/dev/null || true)
    case "$ts_url" in
        https://*)
            ts_host=${ts_url#https://}
            ts_host=${ts_host%%/*}
            ts_host=${ts_host%%:*}
            case "$ts_host" in
                ''|*[!A-Za-z0-9.-]*|*..*|.*|*.) ;;
                *) add_real_dns_host "$ts_host" false ;;
            esac
            ;;
    esac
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
            *[!0-9.]*) add_real_dns_host "$host" true ;;
        esac
    done
fi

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
                add_real_dns_host "+.$dom" true
                ;;
            *)
                case "$entry" in ''|*[!A-Za-z0-9.-]*|*..*|.*|*.) continue ;; esac
                add_real_dns_host "$entry" true
                ;;
        esac
    done < "$DIRECT_HOSTS_FILE"
fi

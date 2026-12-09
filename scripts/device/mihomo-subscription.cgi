#!/bin/sh
# Backward-compatible subscription endpoint synced with multi-profile storage.
set -eu
umask 077

base=/data/plugins/mihomo
. "$base/profiles-lib.sh"

reply() {
    printf 'Status: %s\r\nContent-Type: application/json\r\nCache-Control: no-store\r\n\r\n%s\n' "$1" "$2"
}

if [ -z "${HTTP_AUTHORIZATION:-}" ] || ! /usr/bin/curl --fail --silent --connect-timeout 2 --max-time 5 -H "Authorization: $HTTP_AUTHORIZATION" http://192.168.0.1:9090/api/device >/dev/null 2>&1; then
    reply '401 Unauthorized' '{"ok":false,"error":"Unauthorized"}'
    exit 0
fi

case "${REQUEST_METHOD:-GET}" in
GET)
    mihomo_ensure_initialized
    configured=false
    [ ! -s "$base/subscription.url" ] || configured=true
    transparent=$(mihomo_transparent_active)
    summary=$(mihomo_summary_json "$base/config.yaml")
    reply '200 OK' "{\"ok\":true,\"data\":{\"configured\":$configured,\"transparent\":$transparent,\"summary\":$summary}}"
    exit 0
    ;;
POST)
    ;;
*)
    reply '405 Method Not Allowed' '{"ok":false,"error":"不支持此操作"}'
    exit 0
    ;;
esac

length=${CONTENT_LENGTH:-0}
case "$length" in ''|*[!0-9]*) length=0 ;; esac
if [ "$length" -le 0 ] || [ "$length" -gt 8192 ]; then
    reply '400 Bad Request' '{"ok":false,"error":"订阅请求大小无效"}'
    exit 0
fi

body=$(dd bs=1 count="$length" 2>/dev/null)
action=$(jsonfilter -s "$body" -e '@.action' 2>/dev/null || true)

if ! mkdir "$MIHOMO_LOCK_DIR" 2>/dev/null; then
    reply '409 Conflict' '{"ok":false,"error":"订阅正在更新，请稍后再试"}'
    exit 0
fi
work=$(mktemp -d "$base/.subscription.XXXXXX")
trap 'rm -rf "$work"; rmdir "$MIHOMO_LOCK_DIR" 2>/dev/null || true' EXIT

mihomo_ensure_initialized
active_id=$("$MIHOMO_YQ" -p=json -r '.active_id // ""' "$MIHOMO_INDEX")
cur_tpl="raw"
if [ -n "$active_id" ]; then
    cur_tpl=$(PID="$active_id" "$MIHOMO_YQ" -p=json -r '.profiles[] | select(.id == strenv(PID)) | .template // "raw"' "$MIHOMO_INDEX")
fi

case "$action" in
save)
    url=$(jsonfilter -s "$body" -e '@.url' 2>/dev/null || true)
    ;;
refresh)
    if [ -n "$active_id" ]; then
        url=$(PID="$active_id" "$MIHOMO_YQ" -p=json -r '.profiles[] | select(.id == strenv(PID)) | .url // ""' "$MIHOMO_INDEX")
    else
        url=$(cat "$base/subscription.url" 2>/dev/null || true)
    fi
    ;;
*)
    reply '400 Bad Request' '{"ok":false,"error":"操作无效"}'
    exit 0
    ;;
esac

if ! mihomo_valid_url "$url"; then
    reply '400 Bad Request' '{"ok":false,"error":"请填写 HTTP 或 HTTPS 的 Clash YAML 订阅链接"}'
    exit 0
fi

if ! mihomo_download_sub "$url" "$work/raw.yaml" "$work/download.log"; then
    [ -n "$active_id" ] && mihomo_set_profile_error "$active_id" '订阅下载失败，请检查链接或网络'
    reply '502 Bad Gateway' '{"ok":false,"error":"订阅下载失败，请检查链接或网络"}'
    exit 0
fi

if ! mihomo_validate_raw "$work/raw.yaml"; then
    [ -n "$active_id" ] && mihomo_set_profile_error "$active_id" '订阅未包含有效节点或代理提供商'
    reply '400 Bad Request' '{"ok":false,"error":"订阅未包含有效节点或代理提供商"}'
    exit 0
fi

rc=0
mihomo_render_and_check "$work/raw.yaml" "$work/rendered.yaml" "$cur_tpl" "$work" || rc=$?
if [ "$rc" -eq 2 ]; then
    reply '400 Bad Request' '{"ok":false,"error":"无法解析订阅配置，请使用 Clash YAML 格式"}'
    exit 0
elif [ "$rc" -ne 0 ]; then
    reply '400 Bad Request' '{"ok":false,"error":"配置校验失败，请使用含 proxies 节点列表的 Clash / Mihomo YAML 订阅"}'
    exit 0
fi

rc=0
mihomo_apply_live "$work/rendered.yaml" "$url" "$work" || rc=$?
if [ "$rc" -eq 4 ]; then
    reply '503 Service Unavailable' '{"ok":false,"error":"面板密钥不可用"}'
    exit 0
elif [ "$rc" -ne 0 ]; then
    reply '400 Bad Request' '{"ok":false,"error":"完整配置应用失败，已恢复原配置。请确认节点、分组和规则有效"}'
    exit 0
fi

# Sync active profile in index.json
if [ -z "$active_id" ]; then
    active_id="default"
fi
pdir="$MIHOMO_PROFILES_DIR/$active_id"
mkdir -p "$pdir"
chmod 700 "$pdir"
cp "$work/raw.yaml" "$pdir/raw.yaml"
cp "$work/rendered.yaml" "$pdir/rendered.yaml"
chmod 600 "$pdir/raw.yaml" "$pdir/rendered.yaml"
now=$(date +%s)
summary=$(mihomo_summary_json "$pdir/rendered.yaml")
tmp_idx="$MIHOMO_INDEX.new.$$"
if PID="$active_id" "$MIHOMO_YQ" -p=json -e '.profiles[] | select(.id == strenv(PID))' "$MIHOMO_INDEX" >/dev/null 2>&1; then
    PID="$active_id" PURL="$url" PNOW="$now" PSUM="$summary" \
    "$MIHOMO_YQ" -p=json -o=json -I=0 '
      .active_id = strenv(PID) |
      (.profiles[] | select(.id == strenv(PID))) |= (
        .url = strenv(PURL) |
        .updated_at = env(PNOW) |
        .last_error = "" |
        .summary = env(PSUM)
      )
    ' "$MIHOMO_INDEX" > "$tmp_idx"
else
    PID="$active_id" PURL="$url" PNOW="$now" PSUM="$summary" \
    "$MIHOMO_YQ" -p=json -o=json -I=0 '
      .active_id = strenv(PID) |
      .profiles += [{
        "id": strenv(PID),
        "name": "默认订阅",
        "url": strenv(PURL),
        "template": "raw",
        "auto_update": false,
        "update_interval_hours": 24,
        "updated_at": env(PNOW),
        "last_error": "",
        "summary": env(PSUM)
      }]
    ' "$MIHOMO_INDEX" > "$tmp_idx"
fi
chmod 600 "$tmp_idx"
mv "$tmp_idx" "$MIHOMO_INDEX"

reply '200 OK' '{"ok":true,"data":{"configured":true}}'

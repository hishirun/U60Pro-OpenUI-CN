#!/bin/sh
# Authenticated multi-profile Clash/Mihomo management CGI for ZTE U60 Pro.
set -eu
umask 077

base=/data/plugins/mihomo
. "$base/profiles-lib.sh"

reply() {
    printf 'Status: %s\r\nContent-Type: application/json\r\nCache-Control: no-store\r\n\r\n%s\n' "$1" "$2"
}

reply_err() {
    _status=$1
    _msg=$2
    _json=$(ERR_MSG="$_msg" "$MIHOMO_YQ" -n -o=json -I=0 '{"ok":false,"error":strenv(ERR_MSG)}')
    reply "$_status" "$_json"
    exit 0
}

reply_ok_state() {
    _focus="${1:-}"
    _inc="${2:-false}"
    _state=$(mihomo_state_json "$_focus" "$_inc")
    reply '200 OK' "{\"ok\":true,\"data\":$_state}"
    exit 0
}

# Auth check (identical to mihomo-subscription & mihomo-transparent)
if [ -z "${HTTP_AUTHORIZATION:-}" ] || ! /usr/bin/curl --fail --silent --connect-timeout 2 --max-time 5 -H "Authorization: $HTTP_AUTHORIZATION" http://192.168.0.1:9090/api/device >/dev/null 2>&1; then
    reply '401 Unauthorized' '{"ok":false,"error":"Unauthorized"}'
    exit 0
fi

case "${REQUEST_METHOD:-GET}" in
    GET)
        reply_ok_state "" "false"
        ;;
    POST)
        ;;
    *)
        reply_err '405 Method Not Allowed' '不支持此操作'
        ;;
esac

length=${CONTENT_LENGTH:-0}
case "$length" in ''|*[!0-9]*) length=0 ;; esac
if [ "$length" -le 0 ] || [ "$length" -gt 16384 ]; then
    reply_err '400 Bad Request' '请求大小无效'
fi

body=$(dd bs=1 count="$length" 2>/dev/null)
if ! printf '%s' "$body" | "$MIHOMO_YQ" -p=json -e 'kind == "map"' >/dev/null 2>&1; then
    reply_err '400 Bad Request' '请求体不是有效的 JSON 对象'
fi

req_str() {
    printf '%s' "$body" | "$MIHOMO_YQ" -p=json -r ".$1 // \"\"" 2>/dev/null || true
}

req_has() {
    _h=$(printf '%s' "$body" | "$MIHOMO_YQ" -p=json "has(\"$1\")" 2>/dev/null || echo false)
    [ "$_h" = "true" ]
}

req_bool() {
    printf '%s' "$body" | "$MIHOMO_YQ" -p=json "if .$1 == true then \"true\" else \"false\" end" 2>/dev/null || echo false
}

req_int() {
    _v=$(printf '%s' "$body" | "$MIHOMO_YQ" -p=json ".$1 // \"\"" 2>/dev/null || true)
    case "$_v" in
        ''|*[!0-9]*) echo "" ;;
        *) echo "$_v" ;;
    esac
}

validate_interval() {
    case "$1" in
        ''|*[!0-9]*) return 1 ;;
    esac
    [ "$1" -ge 1 ] && [ "$1" -le 720 ]
}

action=$(req_str action)

if ! mkdir "$MIHOMO_LOCK_DIR" 2>/dev/null; then
    reply_err '409 Conflict' '配置正在更新，请稍后再试'
fi
work=$(mktemp -d "$MIHOMO_BASE/.profiles.XXXXXX")
trap 'rm -rf "$work"; rmdir "$MIHOMO_LOCK_DIR" 2>/dev/null || true' EXIT

mihomo_ensure_initialized

case "$action" in
create)
    name=$(req_str name | sed 's/^[[:space:]]*//;s/[[:space:]]*$//')
    url=$(req_str url | sed 's/^[[:space:]]*//;s/[[:space:]]*$//')
    template=$(req_str template)
    [ -n "$template" ] || template="raw"
    auto_update="false"
    if req_has auto_update; then auto_update=$(req_bool auto_update); fi
    interval=24
    if req_has update_interval_hours; then
        interval=$(req_int update_interval_hours)
        validate_interval "$interval" || reply_err '400 Bad Request' '自动更新周期无效'
    fi
    activate="false"
    if req_has activate; then activate=$(req_bool activate); fi

    [ -n "$name" ] || reply_err '400 Bad Request' '请填写配置名称'
    [ "${#name}" -le 128 ] || reply_err '400 Bad Request' '配置名称过长'
    mihomo_valid_url "$url" || reply_err '400 Bad Request' '请填写有效的 HTTP/HTTPS Clash YAML 订阅链接'
    mihomo_valid_id "$template" && mihomo_template_exists "$template" || reply_err '400 Bad Request' '所选转换模板不存在'

    if ! mihomo_download_sub "$url" "$work/raw.yaml" "$work/download.log"; then
        reply_err '502 Bad Gateway' '订阅下载失败，请检查链接或网络'
    fi
    if ! mihomo_validate_raw "$work/raw.yaml"; then
        reply_err '400 Bad Request' '订阅未包含有效节点或代理提供商'
    fi
    rc=0
    mihomo_render_and_check "$work/raw.yaml" "$work/rendered.yaml" "$template" "$work" || rc=$?
    if [ "$rc" -eq 2 ]; then
        reply_err '400 Bad Request' '无法解析或转换订阅配置，请检查订阅格式与模板'
    elif [ "$rc" -ne 0 ]; then
        reply_err '400 Bad Request' '配置校验失败，请确认订阅节点有效'
    fi

    cur_active=$("$MIHOMO_YQ" -p=json -r '.active_id // ""' "$MIHOMO_INDEX")
    if [ -z "$cur_active" ]; then
        activate="true"
    fi

    if [ "$activate" = "true" ]; then
        rc=0
        mihomo_apply_live "$work/rendered.yaml" "$url" "$work" || rc=$?
        if [ "$rc" -eq 4 ]; then
            reply_err '503 Service Unavailable' '面板密钥不可用'
        elif [ "$rc" -ne 0 ]; then
            reply_err '400 Bad Request' '新配置应用失败，已保留原配置'
        fi
    fi

    pid=$(mihomo_new_id)
    pdir="$MIHOMO_PROFILES_DIR/$pid"
    mkdir -p "$pdir"
    chmod 700 "$pdir"
    cp "$work/raw.yaml" "$pdir/raw.yaml"
    cp "$work/rendered.yaml" "$pdir/rendered.yaml"
    chmod 600 "$pdir/raw.yaml" "$pdir/rendered.yaml"

    now=$(date +%s)
    summary=$(mihomo_summary_json "$pdir/rendered.yaml")
    tmp_idx="$MIHOMO_INDEX.new.$$"
    PID="$pid" PNAME="$name" PURL="$url" PTPL="$template" \
    PAUTO="$auto_update" PINT="$interval" PNOW="$now" \
    PSUM="$summary" PACT="$activate" \
    "$MIHOMO_YQ" -p=json -o=json -I=0 '
      .profiles += [{
        "id": strenv(PID),
        "name": strenv(PNAME),
        "url": strenv(PURL),
        "template": strenv(PTPL),
        "auto_update": (strenv(PAUTO) == "true"),
        "update_interval_hours": env(PINT),
        "updated_at": env(PNOW),
        "last_error": "",
        "summary": env(PSUM)
      }] |
      if strenv(PACT) == "true" then .active_id = strenv(PID) else . end
    ' "$MIHOMO_INDEX" > "$tmp_idx"
    chmod 600 "$tmp_idx"
    mv "$tmp_idx" "$MIHOMO_INDEX"

    reply_ok_state "$pid" "true"
    ;;

update)
    pid=$(req_str id)
    mihomo_valid_id "$pid" || reply_err '400 Bad Request' '配置 ID 无效'
    if ! PID="$pid" "$MIHOMO_YQ" -p=json -e '.profiles[] | select(.id == strenv(PID))' "$MIHOMO_INDEX" >/dev/null 2>&1; then
        reply_err '404 Not Found' '配置不存在'
    fi

    cur_name=$(PID="$pid" "$MIHOMO_YQ" -p=json -r '.profiles[] | select(.id == strenv(PID)) | .name // ""' "$MIHOMO_INDEX")
    cur_url=$(PID="$pid" "$MIHOMO_YQ" -p=json -r '.profiles[] | select(.id == strenv(PID)) | .url // ""' "$MIHOMO_INDEX")
    cur_tpl=$(PID="$pid" "$MIHOMO_YQ" -p=json -r '.profiles[] | select(.id == strenv(PID)) | .template // "raw"' "$MIHOMO_INDEX")
    cur_auto=$(PID="$pid" "$MIHOMO_YQ" -p=json -r '.profiles[] | select(.id == strenv(PID)) | if .auto_update == true then "true" else "false" end' "$MIHOMO_INDEX")
    cur_int=$(PID="$pid" "$MIHOMO_YQ" -p=json -r '.profiles[] | select(.id == strenv(PID)) | .update_interval_hours // 24' "$MIHOMO_INDEX")
    cur_upd=$(PID="$pid" "$MIHOMO_YQ" -p=json -r '.profiles[] | select(.id == strenv(PID)) | .updated_at // 0' "$MIHOMO_INDEX")
    cur_active=$("$MIHOMO_YQ" -p=json -r '.active_id // ""' "$MIHOMO_INDEX")

    new_name="$cur_name"
    if req_has name; then
        new_name=$(req_str name | sed 's/^[[:space:]]*//;s/[[:space:]]*$//')
        [ -n "$new_name" ] || reply_err '400 Bad Request' '配置名称不能为空'
        [ "${#new_name}" -le 128 ] || reply_err '400 Bad Request' '配置名称过长'
    fi

    new_url="$cur_url"
    url_changed=false
    if req_has url; then
        new_url=$(req_str url | sed 's/^[[:space:]]*//;s/[[:space:]]*$//')
        mihomo_valid_url "$new_url" || reply_err '400 Bad Request' '请填写有效的 HTTP/HTTPS Clash YAML 订阅链接'
        [ "$new_url" != "$cur_url" ] && url_changed=true
    fi

    new_tpl="$cur_tpl"
    tpl_changed=false
    if req_has template; then
        new_tpl=$(req_str template)
        [ -n "$new_tpl" ] || new_tpl="raw"
        mihomo_valid_id "$new_tpl" && mihomo_template_exists "$new_tpl" || reply_err '400 Bad Request' '所选转换模板不存在'
        [ "$new_tpl" != "$cur_tpl" ] && tpl_changed=true
    fi

    new_auto="$cur_auto"
    if req_has auto_update; then new_auto=$(req_bool auto_update); fi

    new_int="$cur_int"
    if req_has update_interval_hours; then
        new_int=$(req_int update_interval_hours)
        validate_interval "$new_int" || reply_err '400 Bad Request' '自动更新周期无效'
    fi

    pdir="$MIHOMO_PROFILES_DIR/$pid"
    mkdir -p "$pdir"
    chmod 700 "$pdir"

    new_upd="$cur_upd"
    need_rebuild=false
    if [ "$url_changed" = true ]; then
        need_rebuild=true
        if ! mihomo_download_sub "$new_url" "$work/raw.yaml" "$work/download.log"; then
            reply_err '502 Bad Gateway' '订阅下载失败，请检查链接或网络'
        fi
        if ! mihomo_validate_raw "$work/raw.yaml"; then
            reply_err '400 Bad Request' '订阅未包含有效节点或代理提供商'
        fi
        new_upd=$(date +%s)
    elif [ "$tpl_changed" = true ]; then
        need_rebuild=true
        if [ -s "$pdir/raw.yaml" ]; then
            cp "$pdir/raw.yaml" "$work/raw.yaml"
        elif [ -n "$new_url" ]; then
            if ! mihomo_download_sub "$new_url" "$work/raw.yaml" "$work/download.log"; then
                reply_err '502 Bad Gateway' '订阅下载失败，请检查链接或网络'
            fi
            if ! mihomo_validate_raw "$work/raw.yaml"; then
                reply_err '400 Bad Request' '订阅未包含有效节点或代理提供商'
            fi
            new_upd=$(date +%s)
        else
            reply_err '400 Bad Request' '缺少原始订阅文件，请填写订阅链接后重试'
        fi
    fi

    if [ "$need_rebuild" = true ]; then
        rc=0
        mihomo_render_and_check "$work/raw.yaml" "$work/rendered.yaml" "$new_tpl" "$work" || rc=$?
        if [ "$rc" -eq 2 ]; then
            reply_err '400 Bad Request' '无法解析或转换订阅配置，请检查订阅格式与模板'
        elif [ "$rc" -ne 0 ]; then
            reply_err '400 Bad Request' '配置校验失败，请确认订阅节点与模板有效'
        fi

        if [ "$pid" = "$cur_active" ]; then
            rc=0
            mihomo_apply_live "$work/rendered.yaml" "$new_url" "$work" || rc=$?
            if [ "$rc" -eq 4 ]; then
                reply_err '503 Service Unavailable' '面板密钥不可用'
            elif [ "$rc" -ne 0 ]; then
                reply_err '400 Bad Request' '配置热重载失败，已保留原配置'
            fi
        fi

        cp "$work/raw.yaml" "$pdir/raw.yaml"
        cp "$work/rendered.yaml" "$pdir/rendered.yaml"
        chmod 600 "$pdir/raw.yaml" "$pdir/rendered.yaml"
        new_sum=$(mihomo_summary_json "$pdir/rendered.yaml")
    else
        new_sum=$(PID="$pid" "$MIHOMO_YQ" -p=json -o=json -I=0 '.profiles[] | select(.id == strenv(PID)) | .summary // {"nodes":0,"groups":0,"rules":0}' "$MIHOMO_INDEX")
    fi

    tmp_idx="$MIHOMO_INDEX.new.$$"
    PID="$pid" PNAME="$new_name" PURL="$new_url" PTPL="$new_tpl" \
    PAUTO="$new_auto" PINT="$new_int" PNOW="$new_upd" PSUM="$new_sum" \
    REBUILT="$need_rebuild" \
    "$MIHOMO_YQ" -p=json -o=json -I=0 '
      (.profiles[] | select(.id == strenv(PID))) |= (
        .name = strenv(PNAME) |
        .url = strenv(PURL) |
        .template = strenv(PTPL) |
        .auto_update = (strenv(PAUTO) == "true") |
        .update_interval_hours = env(PINT) |
        .updated_at = env(PNOW) |
        .summary = env(PSUM) |
        if strenv(REBUILT) == "true" then .last_error = "" else . end
      )
    ' "$MIHOMO_INDEX" > "$tmp_idx"
    chmod 600 "$tmp_idx"
    mv "$tmp_idx" "$MIHOMO_INDEX"

    reply_ok_state "$pid" "true"
    ;;

activate)
    pid=$(req_str id)
    mihomo_valid_id "$pid" || reply_err '400 Bad Request' '配置 ID 无效'
    if ! PID="$pid" "$MIHOMO_YQ" -p=json -e '.profiles[] | select(.id == strenv(PID))' "$MIHOMO_INDEX" >/dev/null 2>&1; then
        reply_err '404 Not Found' '配置不存在'
    fi

    pdir="$MIHOMO_PROFILES_DIR/$pid"
    cur_url=$(PID="$pid" "$MIHOMO_YQ" -p=json -r '.profiles[] | select(.id == strenv(PID)) | .url // ""' "$MIHOMO_INDEX")
    cur_tpl=$(PID="$pid" "$MIHOMO_YQ" -p=json -r '.profiles[] | select(.id == strenv(PID)) | .template // "raw"' "$MIHOMO_INDEX")

    if [ -s "$pdir/raw.yaml" ]; then
        rc=0
        mihomo_render_and_check "$pdir/raw.yaml" "$work/rendered.yaml" "$cur_tpl" "$work" || rc=$?
        if [ "$rc" -ne 0 ]; then
            reply_err '400 Bad Request' '配置渲染或校验失败，无法切换'
        fi
    elif [ -s "$pdir/rendered.yaml" ]; then
        cp "$pdir/rendered.yaml" "$work/rendered.yaml"
        if ! "$MIHOMO_BASE/mihomo" -t -d "$MIHOMO_BASE" -f "$work/rendered.yaml" >"$work/check.log" 2>&1; then
            reply_err '400 Bad Request' '配置校验失败，无法切换'
        fi
    else
        reply_err '400 Bad Request' '配置文件缺失，请先刷新该配置'
    fi

    rc=0
    mihomo_apply_live "$work/rendered.yaml" "$cur_url" "$work" || rc=$?
    if [ "$rc" -eq 4 ]; then
        reply_err '503 Service Unavailable' '面板密钥不可用'
    elif [ "$rc" -ne 0 ]; then
        reply_err '400 Bad Request' '切换失败，已自动恢复原配置'
    fi

    mkdir -p "$pdir"
    cp "$work/rendered.yaml" "$pdir/rendered.yaml"
    chmod 600 "$pdir/rendered.yaml"
    summary=$(mihomo_summary_json "$pdir/rendered.yaml")

    tmp_idx="$MIHOMO_INDEX.new.$$"
    PID="$pid" PSUM="$summary" \
    "$MIHOMO_YQ" -p=json -o=json -I=0 '
      .active_id = strenv(PID) |
      (.profiles[] | select(.id == strenv(PID))).summary = env(PSUM) |
      (.profiles[] | select(.id == strenv(PID))).last_error = ""
    ' "$MIHOMO_INDEX" > "$tmp_idx"
    chmod 600 "$tmp_idx"
    mv "$tmp_idx" "$MIHOMO_INDEX"

    reply_ok_state "$pid" "true"
    ;;

refresh)
    pid=$(req_str id)
    mihomo_valid_id "$pid" || reply_err '400 Bad Request' '配置 ID 无效'
    if ! PID="$pid" "$MIHOMO_YQ" -p=json -e '.profiles[] | select(.id == strenv(PID))' "$MIHOMO_INDEX" >/dev/null 2>&1; then
        reply_err '404 Not Found' '配置不存在'
    fi

    cur_url=$(PID="$pid" "$MIHOMO_YQ" -p=json -r '.profiles[] | select(.id == strenv(PID)) | .url // ""' "$MIHOMO_INDEX")
    cur_tpl=$(PID="$pid" "$MIHOMO_YQ" -p=json -r '.profiles[] | select(.id == strenv(PID)) | .template // "raw"' "$MIHOMO_INDEX")
    cur_active=$("$MIHOMO_YQ" -p=json -r '.active_id // ""' "$MIHOMO_INDEX")

    mihomo_valid_url "$cur_url" || reply_err '400 Bad Request' '该配置未设置有效的订阅链接'

    if ! mihomo_download_sub "$cur_url" "$work/raw.yaml" "$work/download.log"; then
        mihomo_set_profile_error "$pid" '订阅下载失败，请检查链接或网络'
        reply_err '502 Bad Gateway' '订阅下载失败，请检查链接或网络'
    fi
    if ! mihomo_validate_raw "$work/raw.yaml"; then
        mihomo_set_profile_error "$pid" '订阅未包含有效节点或代理提供商'
        reply_err '400 Bad Request' '订阅未包含有效节点或代理提供商'
    fi
    rc=0
    mihomo_render_and_check "$work/raw.yaml" "$work/rendered.yaml" "$cur_tpl" "$work" || rc=$?
    if [ "$rc" -eq 2 ]; then
        mihomo_set_profile_error "$pid" '无法解析或转换订阅配置'
        reply_err '400 Bad Request' '无法解析或转换订阅配置，请检查订阅格式与模板'
    elif [ "$rc" -ne 0 ]; then
        mihomo_set_profile_error "$pid" '配置校验失败'
        reply_err '400 Bad Request' '配置校验失败，请确认订阅节点有效'
    fi

    if [ "$pid" = "$cur_active" ]; then
        rc=0
        mihomo_apply_live "$work/rendered.yaml" "$cur_url" "$work" || rc=$?
        if [ "$rc" -eq 4 ]; then
            mihomo_set_profile_error "$pid" '面板密钥不可用'
            reply_err '503 Service Unavailable' '面板密钥不可用'
        elif [ "$rc" -ne 0 ]; then
            mihomo_set_profile_error "$pid" '配置热重载失败，已保留原配置'
            reply_err '400 Bad Request' '配置热重载失败，已保留原配置'
        fi
    fi

    pdir="$MIHOMO_PROFILES_DIR/$pid"
    mkdir -p "$pdir"
    chmod 700 "$pdir"
    cp "$work/raw.yaml" "$pdir/raw.yaml"
    cp "$work/rendered.yaml" "$pdir/rendered.yaml"
    chmod 600 "$pdir/raw.yaml" "$pdir/rendered.yaml"

    now=$(date +%s)
    summary=$(mihomo_summary_json "$pdir/rendered.yaml")
    tmp_idx="$MIHOMO_INDEX.new.$$"
    PID="$pid" PNOW="$now" PSUM="$summary" \
    "$MIHOMO_YQ" -p=json -o=json -I=0 '
      (.profiles[] | select(.id == strenv(PID))) |= (
        .updated_at = env(PNOW) |
        .last_error = "" |
        .summary = env(PSUM)
      )
    ' "$MIHOMO_INDEX" > "$tmp_idx"
    chmod 600 "$tmp_idx"
    mv "$tmp_idx" "$MIHOMO_INDEX"

    reply_ok_state "$pid" "true"
    ;;

delete)
    pid=$(req_str id)
    mihomo_valid_id "$pid" || reply_err '400 Bad Request' '配置 ID 无效'
    if ! PID="$pid" "$MIHOMO_YQ" -p=json -e '.profiles[] | select(.id == strenv(PID))' "$MIHOMO_INDEX" >/dev/null 2>&1; then
        reply_err '404 Not Found' '配置不存在'
    fi
    cur_active=$("$MIHOMO_YQ" -p=json -r '.active_id // ""' "$MIHOMO_INDEX")
    if [ "$pid" = "$cur_active" ]; then
        reply_err '400 Bad Request' '不能删除当前启用中的配置，请先切换到其他配置'
    fi

    tmp_idx="$MIHOMO_INDEX.new.$$"
    PID="$pid" \
    "$MIHOMO_YQ" -p=json -o=json -I=0 '
      .profiles |= map(select(.id != strenv(PID)))
    ' "$MIHOMO_INDEX" > "$tmp_idx"
    chmod 600 "$tmp_idx"
    mv "$tmp_idx" "$MIHOMO_INDEX"

    rm -rf "$MIHOMO_PROFILES_DIR/$pid"
    reply_ok_state "" "true"
    ;;

*)
    reply_err '400 Bad Request' '操作无效'
    ;;
esac

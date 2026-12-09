#!/bin/sh
# Shared library for multi-profile Mihomo management on ZTE U60 Pro.
# Intended to be sourced by CGI scripts and auto-update.sh.

MIHOMO_BASE="${MIHOMO_BASE:-/data/plugins/mihomo}"
MIHOMO_PROFILES_DIR="$MIHOMO_BASE/profiles"
MIHOMO_INDEX="$MIHOMO_PROFILES_DIR/index.json"
MIHOMO_TEMPLATES_DIR="$MIHOMO_BASE/templates"
MIHOMO_PRESETS_JSON="$MIHOMO_TEMPLATES_DIR/presets.json"
MIHOMO_LOCK_DIR="$MIHOMO_BASE/.subscription-lock"
MIHOMO_YQ="$MIHOMO_BASE/yq"

mihomo_transparent_active() {
    if ip link show mihomo0 >/dev/null 2>&1; then
        printf 'true'
    else
        printf 'false'
    fi
}

mihomo_summary_json() {
    _file=$1
    if [ -s "$_file" ]; then
        "$MIHOMO_YQ" -o=json -I=0 '{"nodes":((.proxies // []) | length),"groups":((."proxy-groups" // []) | length),"rules":((.rules // []) | length)}' "$_file" 2>/dev/null || printf '{"nodes":0,"groups":0,"rules":0}'
    else
        printf '{"nodes":0,"groups":0,"rules":0}'
    fi
}

mihomo_templates_json() {
    if [ -s "$MIHOMO_PRESETS_JSON" ]; then
        _out=$("$MIHOMO_YQ" -p=json -o=json -I=0 'if kind == "seq" then . else (.presets // .templates // []) end' "$MIHOMO_PRESETS_JSON" 2>/dev/null || true)
        if [ -n "$_out" ] && [ "$_out" != "null" ] && [ "$_out" != "[]" ]; then
            printf '%s' "$_out"
            return 0
        fi
    fi
    printf '[{"id":"raw","name":"原样保留订阅","badge":"原样","description":"保留机场原订阅的分流规则与策略组，仅注入设备必需的面板、TUN 与 DNS 配置","tags":["原样","默认"],"source_ref":"","yaml_file":""}]'
}

mihomo_template_exists() {
    _tid=$1
    [ "$_tid" = "raw" ] && return 0
    [ -s "$MIHOMO_PRESETS_JSON" ] || return 1
    TPL_ID="$_tid" "$MIHOMO_YQ" -p=json -e '(if kind == "seq" then . else (.presets // .templates // []) end)[] | select(.id == strenv(TPL_ID))' "$MIHOMO_PRESETS_JSON" >/dev/null 2>&1
}

mihomo_valid_id() {
    case "$1" in
        ''|*[!A-Za-z0-9_-]*) return 1 ;;
    esac
    [ "${#1}" -le 64 ]
}

mihomo_valid_url() {
    case "$1" in
        http://?*|https://?*) ;;
        *) return 1 ;;
    esac
    if printf '%s' "$1" | grep -q '[[:space:]]'; then
        return 1
    fi
    return 0
}

mihomo_new_id() {
    printf 'p_%s_%s' "$(date +%s)" "$(head -c 4 /dev/urandom | hexdump -v -e '1/1 "%02x"')"
}

mihomo_ensure_initialized() {
    [ -s "$MIHOMO_INDEX" ] && return 0
    mkdir -p "$MIHOMO_PROFILES_DIR"
    chmod 700 "$MIHOMO_PROFILES_DIR"

    _url=""
    [ -s "$MIHOMO_BASE/subscription.url" ] && _url=$(tr -d '\r\n' < "$MIHOMO_BASE/subscription.url" 2>/dev/null || true)

    _has_cfg=false
    [ -s "$MIHOMO_BASE/config.yaml" ] && _has_cfg=true

    if [ -n "$_url" ] || [ "$_has_cfg" = true ]; then
        mkdir -p "$MIHOMO_PROFILES_DIR/default"
        chmod 700 "$MIHOMO_PROFILES_DIR/default"
        if [ "$_has_cfg" = true ]; then
            cp -p "$MIHOMO_BASE/config.yaml" "$MIHOMO_PROFILES_DIR/default/rendered.yaml"
            cp -p "$MIHOMO_BASE/config.yaml" "$MIHOMO_PROFILES_DIR/default/raw.yaml"
        fi
        _mtime=0
        if [ -s "$MIHOMO_BASE/subscription.url" ]; then
            _mtime=$(stat -c %Y "$MIHOMO_BASE/subscription.url" 2>/dev/null || date +%s)
        elif [ "$_has_cfg" = true ]; then
            _mtime=$(stat -c %Y "$MIHOMO_BASE/config.yaml" 2>/dev/null || date +%s)
        fi
        _summary=$(mihomo_summary_json "$MIHOMO_BASE/config.yaml")
        _tmp="$MIHOMO_INDEX.init.$$"
        MIG_URL="$_url" MIG_MTIME="$_mtime" MIG_SUMMARY="$_summary" \
        "$MIHOMO_YQ" -n -o=json -I=0 '
          .version = 1 |
          .active_id = "default" |
          .profiles = [{
            "id": "default",
            "name": "默认订阅",
            "url": strenv(MIG_URL),
            "template": "raw",
            "auto_update": false,
            "update_interval_hours": 24,
            "updated_at": env(MIG_MTIME),
            "last_error": "",
            "summary": env(MIG_SUMMARY)
          }]
        ' > "$_tmp"
        chmod 600 "$_tmp"
        mv "$_tmp" "$MIHOMO_INDEX"
    else
        _tmp="$MIHOMO_INDEX.init.$$"
        printf '{"version":1,"active_id":"","profiles":[]}\n' > "$_tmp"
        chmod 600 "$_tmp"
        mv "$_tmp" "$MIHOMO_INDEX"
    fi
}

mihomo_state_json() {
    _focus_id="${1:-}"
    _include_focus="${2:-false}"
    mihomo_ensure_initialized
    _trans=$(mihomo_transparent_active)
    _tpls=$(mihomo_templates_json)

    TRANS="$_trans" TPLS="$_tpls" FOCUS_ID="$_focus_id" INC_FOCUS="$_include_focus" \
    "$MIHOMO_YQ" -p=json -o=json -I=0 '
      .active_id as $aid |
      {
        "active_id": ($aid // ""),
        "transparent": (strenv(TRANS) == "true"),
        "profiles": [(.profiles // [])[] | . + {"active": (.id == $aid)}],
        "templates": env(TPLS)
      } |
      if strenv(INC_FOCUS) == "true" then
        . + {"profile": (if strenv(FOCUS_ID) == "" then null else ([.profiles[] | select(.id == strenv(FOCUS_ID))][0] // null) end)}
      else . end
    ' "$MIHOMO_INDEX"
}

mihomo_get_secret() {
    sed -n 's/^secret: "\([A-Za-z0-9_-]*\)"$/\1/p' "$MIHOMO_BASE/config.yaml" 2>/dev/null | head -n 1
}

mihomo_reload_live() {
    _secret=$1
    /usr/bin/curl --fail --silent --connect-timeout 2 --max-time 15 \
        -X PUT \
        -H "Authorization: Bearer $_secret" \
        -H 'Content-Type: application/json' \
        --data '{"path":"/data/plugins/mihomo/config.yaml"}' \
        http://192.168.0.1:9091/configs >/dev/null 2>&1
}

mihomo_download_sub() {
    _url=$1
    _dest=$2
    _log=$3
    /usr/bin/curl --fail --silent --location \
        --proto '=http,https' --proto-redir '=http,https' \
        --connect-timeout 10 --max-time 30 --max-filesize 8388608 \
        --user-agent 'clash.meta' \
        --url "$_url" -o "$_dest" 2>"$_log"
}

mihomo_validate_raw() {
    _raw=$1
    _nodes=$("$MIHOMO_YQ" '(.proxies // []) | length' "$_raw" 2>/dev/null || echo 0)
    _providers=$("$MIHOMO_YQ" '(."proxy-providers" // {}) | length' "$_raw" 2>/dev/null || echo 0)
    case "$_nodes:$_providers" in
        *[!0-9:]*|0:0) return 1 ;;
    esac
    return 0
}

mihomo_render_and_check() {
    _raw=$1
    _out=$2
    _tpl=$3
    _work=$4
    if ! sh "$MIHOMO_BASE/render-config.sh" "$_raw" "$_out" "$_tpl" >"$_work/render.log" 2>&1; then
        return 2
    fi
    if ! "$MIHOMO_BASE/mihomo" -t -d "$MIHOMO_BASE" -f "$_out" >"$_work/check.log" 2>&1; then
        return 3
    fi
    return 0
}

mihomo_apply_live() {
    _rendered=$1
    _url=$2
    _work=$3
    _secret=$(mihomo_get_secret)
    [ -n "$_secret" ] || return 4

    cp -p "$MIHOMO_BASE/config.yaml" "$_work/previous.yaml"
    cp "$_rendered" "$MIHOMO_BASE/config.yaml.new"
    chmod 600 "$MIHOMO_BASE/config.yaml.new"
    mv "$MIHOMO_BASE/config.yaml.new" "$MIHOMO_BASE/config.yaml"

    if ! mihomo_reload_live "$_secret"; then
        cp -p "$_work/previous.yaml" "$MIHOMO_BASE/config.yaml"
        mihomo_reload_live "$_secret" || true
        return 5
    fi

    if [ -n "$_url" ]; then
        printf '%s' "$_url" > "$MIHOMO_BASE/subscription.url.new"
        chmod 600 "$MIHOMO_BASE/subscription.url.new"
        mv "$MIHOMO_BASE/subscription.url.new" "$MIHOMO_BASE/subscription.url"
    fi
    sh "$MIHOMO_BASE/forwarding.sh" sync >/dev/null 2>&1 || true
    return 0
}

mihomo_set_profile_error() {
    _pid=$1
    _err=$2
    [ -s "$MIHOMO_INDEX" ] || return 0
    _tmp="$MIHOMO_INDEX.err.$$"
    PID="$_pid" ERR_MSG="$_err" \
    "$MIHOMO_YQ" -p=json -o=json -I=0 '
      (.profiles[] | select(.id == strenv(PID))).last_error = strenv(ERR_MSG)
    ' "$MIHOMO_INDEX" > "$_tmp" && chmod 600 "$_tmp" && mv "$_tmp" "$MIHOMO_INDEX" || rm -f "$_tmp"
}

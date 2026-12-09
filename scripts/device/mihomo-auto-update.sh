#!/bin/sh
# Hourly cron runner for auto-updating Clash/Mihomo profiles on ZTE U60 Pro.
set -eu
umask 077

base=/data/plugins/mihomo
. "$base/profiles-lib.sh"

log() {
    printf '[%s] %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*"
}

[ -f "$base/enabled" ] || exit 0
mihomo_ensure_initialized
[ -s "$MIHOMO_INDEX" ] || exit 0

# Collect IDs of profiles with auto_update == true
due_ids=$("$MIHOMO_YQ" -p=json -r '.profiles[] | select(.auto_update == true) | .id' "$MIHOMO_INDEX" 2>/dev/null || true)
[ -n "$due_ids" ] || exit 0

now=$(date +%s)

for pid in $due_ids; do
    mihomo_valid_id "$pid" || continue

    updated_at=$(PID="$pid" "$MIHOMO_YQ" -p=json -r '.profiles[] | select(.id == strenv(PID)) | .updated_at // 0' "$MIHOMO_INDEX" 2>/dev/null || echo 0)
    interval_h=$(PID="$pid" "$MIHOMO_YQ" -p=json -r '.profiles[] | select(.id == strenv(PID)) | .update_interval_hours // 24' "$MIHOMO_INDEX" 2>/dev/null || echo 24)
    case "$updated_at" in ''|*[!0-9]*) updated_at=0 ;; esac
    case "$interval_h" in ''|*[!0-9]*) interval_h=24 ;; esac
    [ "$interval_h" -ge 1 ] || interval_h=24

    due_sec=$((interval_h * 3600))
    elapsed=$((now - updated_at))
    if [ "$elapsed" -lt "$due_sec" ]; then
        continue
    fi

    # Acquire shared lock per profile so UI operations are never starved
    if ! mkdir "$MIHOMO_LOCK_DIR" 2>/dev/null; then
        log "skip $pid: lock busy"
        continue
    fi

    work=$(mktemp -d "$MIHOMO_BASE/.autoupdate.XXXXXX")
    cleanup_one() {
        rm -rf "$work"
        rmdir "$MIHOMO_LOCK_DIR" 2>/dev/null || true
    }

    url=$(PID="$pid" "$MIHOMO_YQ" -p=json -r '.profiles[] | select(.id == strenv(PID)) | .url // ""' "$MIHOMO_INDEX" 2>/dev/null || true)
    tpl=$(PID="$pid" "$MIHOMO_YQ" -p=json -r '.profiles[] | select(.id == strenv(PID)) | .template // "raw"' "$MIHOMO_INDEX" 2>/dev/null || echo raw)
    active_id=$("$MIHOMO_YQ" -p=json -r '.active_id // ""' "$MIHOMO_INDEX" 2>/dev/null || true)

    if ! mihomo_valid_url "$url"; then
        log "skip $pid: invalid url"
        cleanup_one
        continue
    fi

    log "updating profile $pid (template=$tpl, active=$([ "$pid" = "$active_id" ] && echo yes || echo no))"
    if ! mihomo_download_sub "$url" "$work/raw.yaml" "$work/download.log"; then
        log "fail $pid: download failed"
        mihomo_set_profile_error "$pid" '自动更新失败：订阅下载失败'
        cleanup_one
        continue
    fi

    if ! mihomo_validate_raw "$work/raw.yaml"; then
        log "fail $pid: no proxies"
        mihomo_set_profile_error "$pid" '自动更新失败：订阅无有效节点'
        cleanup_one
        continue
    fi

    rc=0
    mihomo_render_and_check "$work/raw.yaml" "$work/rendered.yaml" "$tpl" "$work" || rc=$?
    if [ "$rc" -ne 0 ]; then
        log "fail $pid: render/check failed (rc=$rc)"
        mihomo_set_profile_error "$pid" '自动更新失败：配置转换或校验失败'
        cleanup_one
        continue
    fi

    if [ "$pid" = "$active_id" ]; then
        rc=0
        mihomo_apply_live "$work/rendered.yaml" "$url" "$work" || rc=$?
        if [ "$rc" -ne 0 ]; then
            log "fail $pid: live reload failed (rc=$rc), rolled back"
            mihomo_set_profile_error "$pid" '自动更新失败：热重载失败，已保留原配置'
            cleanup_one
            continue
        fi
    fi

    pdir="$MIHOMO_PROFILES_DIR/$pid"
    mkdir -p "$pdir"
    chmod 700 "$pdir"
    cp "$work/raw.yaml" "$pdir/raw.yaml"
    cp "$work/rendered.yaml" "$pdir/rendered.yaml"
    chmod 600 "$pdir/raw.yaml" "$pdir/rendered.yaml"

    done_ts=$(date +%s)
    summary=$(mihomo_summary_json "$pdir/rendered.yaml")
    tmp_idx="$MIHOMO_INDEX.new.$$"
    PID="$pid" PNOW="$done_ts" PSUM="$summary" \
    "$MIHOMO_YQ" -p=json -o=json -I=0 '
      (.profiles[] | select(.id == strenv(PID))) |= (
        .updated_at = env(PNOW) |
        .last_error = "" |
        .summary = env(PSUM)
      )
    ' "$MIHOMO_INDEX" > "$tmp_idx"
    chmod 600 "$tmp_idx"
    mv "$tmp_idx" "$MIHOMO_INDEX"
    log "ok $pid: updated ($summary)"

    cleanup_one
done

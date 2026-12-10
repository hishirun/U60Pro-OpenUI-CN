#!/bin/sh
# Authenticated Dual-SIM & hardware identity CGI for ZTE U60 Pro.
# Supports read diagnostics, modem NV partition backups, dry-run simulation,
# and unlock-free NVEFS NV550 writes protected by flock + dual confirmation.
set -eu
umask 077

case "${REQUEST_METHOD:-GET}" in
    GET|POST) ;;
    *)
        printf 'Status: 405 Method Not Allowed\r\nContent-Type: application/json\r\nCache-Control: no-store\r\n\r\n{"ok":false,"error":"Method Not Allowed"}\n'
        exit 0
        ;;
esac

_cr=$(printf '\r.')
_cr=${_cr%.}
_nl=$(printf '\n.')
_nl=${_nl%.}
case "${HTTP_AUTHORIZATION:-}" in
    ''|*"$_cr"*|*"$_nl"*)
        printf 'Status: 401 Unauthorized\r\nContent-Type: application/json\r\nCache-Control: no-store\r\n\r\n{"ok":false,"error":"Unauthorized"}\n'
        exit 0
        ;;
esac

if ! /usr/bin/curl --fail --silent --connect-timeout 2 --max-time 5 -H "Authorization: $HTTP_AUTHORIZATION" http://192.168.0.1:9090/api/device >/dev/null 2>&1; then
    printf 'Status: 401 Unauthorized\r\nContent-Type: application/json\r\nCache-Control: no-store\r\n\r\n{"ok":false,"error":"Unauthorized"}\n'
    exit 0
fi

if [ "${REQUEST_METHOD:-GET}" = "POST" ]; then
    _len="${CONTENT_LENGTH:-0}"
    case "$_len" in
        ''|*[!0-9]*) _len=0 ;;
    esac
    if [ "$_len" -le 0 ] || [ "$_len" -gt 8192 ]; then
        printf 'Status: 400 Bad Request\r\nContent-Type: application/json\r\nCache-Control: no-store\r\n\r\n{"ok":false,"error":"请求体大小无效（仅支持 1-8192 字节）"}\n'
        exit 0
    fi
fi

exec /usr/bin/flock /tmp/.u60-imei-diag.lock /usr/bin/ucode -e '
import * as ubus from "ubus";
import * as fs from "fs";

const U60_IMEI_WRAPPER = "/data/ufi-tools/imei/u60-imei-run";
const U60_IMEI_BIN = "/data/ufi-tools/imei/u60-imei";
const EXPECTED_UNLOCK_FREE_SHA256 = "31ba70fb4b96320f110e99e2da9157653e61b05cf806ca95e8cd1839c2015a61";
const EXPECTED_LEGACY_SHA256 = "b09ded57f45f0422765d122f108bd0758a0db2cbd1536f7bc9643517008a179d";

const IMEI_BASE_DIR = "/data/ufi-tools/imei";
const BACKUPS_DIR = "/data/ufi-tools/imei/backups";
const PENDING_WRITE_FILE = "/data/ufi-tools/imei/pending-write.json";
const BOOT_ID_PATH = "/proc/sys/kernel/random/boot_id";
const BACKUP_MAX_KEEP = 5;
const MIN_FREE_KB = 65536;

const BACKUP_PARTS = [
    { name: "modemst1", dev: "/dev/block/bootdevice/by-name/modemst1", file: "modemst1.img" },
    { name: "modemst2", dev: "/dev/block/bootdevice/by-name/modemst2", file: "modemst2.img" },
    { name: "fsg", dev: "/dev/block/bootdevice/by-name/fsg", file: "fsg.img" }
];

function clean_str(v) {
    if (type(v) != "string") return "";
    return trim(v);
}

function cleanup_u60_tmp() {
    let entries = fs.lsdir("/tmp");
    if (!entries) return;
    for (let name in entries) {
        if (substr(name, 0, 8) == ".u60_fp." ||
            substr(name, 0, 8) == ".u60_hd_" ||
            substr(name, 0, 8) == ".u60_ho_" ||
            substr(name, 0, 9) == ".u60_tmp.") {
            fs.unlink("/tmp/" + name);
        }
    }
}

function send_json(status_line, payload) {
    cleanup_u60_tmp();
    if (status_line && status_line != "") {
        printf("Status: %s\r\n", status_line);
    }
    printf("Content-Type: application/json\r\nCache-Control: no-store\r\n\r\n%.J\n", payload);
    exit(0);
}

function send_error(status_line, msg) {
    send_json(status_line, {
        ok: false,
        error: msg
    });
}

function run_cmd(cmd) {
    let p = fs.popen(cmd, "r");
    if (!p) return { ok: false, code: -1, out: "" };
    let out = p.read("all") || "";
    let code = p.close();
    return { ok: (code == 0), code: code, out: out };
}

function parse_json_line(out) {
    let found = null;
    for (let line in split(out, "\n")) {
        let s = trim(line);
        if (substr(s, 0, 1) == "{" && substr(s, -1) == "}") {
            try {
                let parsed = json(s);
                if (type(parsed) == "object") found = parsed;
            } catch (e) {}
        }
    }
    return found;
}

function extract_error_detail(out) {
    let detail = "";
    for (let line in split(out, "\n")) {
        let s = trim(line);
        if (s != "" && substr(s, 0, 5) != "diag:") {
            detail = s;
        }
    }
    if (length(detail) > 200) detail = substr(detail, 0, 200);
    return detail;
}

function parse_ini_preview(out) {
    let lines = split(out, "\n");
    let collecting = false;
    let out_lines = [];
    for (let line in lines) {
        let clean = replace(line, "\r", "");
        if (!collecting) {
            if (index(clean, "--- /nvefs/nvconfig.ini preview ---") >= 0) {
                collecting = true;
            }
            continue;
        }
        push(out_lines, clean);
    }
    while (length(out_lines) > 0 && trim(out_lines[length(out_lines) - 1]) == "") {
        pop(out_lines);
    }
    return join("\n", out_lines);
}

function luhn_expected(imei14) {
    let sum = 0;
    for (let i = 0; i < 14; i++) {
        let d = ord(imei14, i) - 48;
        if ((i & 1) == 1) {
            d = d * 2;
            if (d > 9) d = d - 9;
        }
        sum = sum + d;
    }
    return (10 - (sum % 10)) % 10;
}

function validate_imei_strict(raw) {
    if (type(raw) != "string") {
        return { ok: false, error: "IMEI 必须为 15 位纯数字字符串" };
    }
    if (length(raw) != 15 || !match(raw, /^[0-9]{15}$/)) {
        return { ok: false, error: "IMEI 必须为精确 15 位 ASCII 数字（0-9）" };
    }
    let exp = luhn_expected(raw);
    let got = ord(raw, 14) - 48;
    if (got != exp) {
        return {
            ok: false,
            error: sprintf("IMEI Luhn 校验失败（末位为 %d，应为 %d）", got, exp)
        };
    }
    return { ok: true, imei: raw };
}

function parse_slot_strict(val) {
    if (type(val) == "int" && (val == 1 || val == 2)) return val;
    if (type(val) == "string") {
        if (val == "1") return 1;
        if (val == "2") return 2;
    }
    return null;
}

function query_confirm_state(qs) {
    if (type(qs) != "string" || qs == "") return "";
    let saw_true = false;
    for (let seg in split(qs, "&")) {
        if (seg == "confirm=true") {
            saw_true = true;
        } else if (substr(seg, 0, 8) == "confirm=" || seg == "confirm") {
            return "invalid";
        }
    }
    return saw_true ? "true" : "";
}

function check_same_origin() {
    let host = lc(clean_str(getenv("HTTP_HOST")));
    if (host == "") return;
    let origin = clean_str(getenv("HTTP_ORIGIN"));
    if (origin != "") {
        if (origin == "null") {
            send_error("403 Forbidden", "拒绝来自无效 Origin 的请求");
        }
        let m = match(lc(origin), /^https?:\/\/([^\/]+)$/);
        if (!m || m[1] != host) {
            send_error("403 Forbidden", "跨源请求被拒绝");
        }
        return;
    }
    let referer = clean_str(getenv("HTTP_REFERER"));
    if (referer != "") {
        let m = match(lc(referer), /^https?:\/\/([^\/?#]+)/);
        if (!m || m[1] != host) {
            send_error("403 Forbidden", "跨源 Referer 请求被拒绝");
        }
    }
}

function ensure_dir(path, mode) {
    let st = fs.stat(path);
    if (!st) {
        if (!fs.mkdir(path, mode)) return false;
        fs.chmod(path, mode);
        return true;
    }
    if (st.type != "directory") return false;
    fs.chmod(path, mode);
    return true;
}

function rm_tree_backup_entry(path) {
    let entries = fs.lsdir(path);
    if (entries) {
        for (let name in entries) {
            let child = path + "/" + name;
            let st = fs.lstat(child);
            if (st && st.type == "directory") {
                rm_tree_backup_entry(child);
            } else {
                fs.unlink(child);
            }
        }
    }
    fs.rmdir(path);
}

function read_boot_id() {
    let raw = fs.readfile(BOOT_ID_PATH);
    return clean_str(raw);
}

function read_pending_write(current_boot_id) {
    let empty_state = {
        exists: false,
        pending_reboot: false,
        rebooted: false,
        current_boot_id: current_boot_id,
        slot: null,
        imei: "",
        par: "",
        target: "",
        verified: false,
        synced: false,
        boot_id: "",
        written_at: 0,
        previous_imei: ""
    };

    let raw = fs.readfile(PENDING_WRITE_FILE);
    if (type(raw) != "string" || trim(raw) == "") {
        return empty_state;
    }

    let obj = null;
    try {
        obj = json(raw);
    } catch (e) {
        obj = null;
    }
    if (type(obj) != "object") {
        return empty_state;
    }

    let slot = parse_slot_strict(obj.slot);
    let imei = clean_str(obj.imei);
    let rec_boot = clean_str(obj.boot_id);
    if (!slot || !match(imei, /^[0-9]{15}$/)) {
        return empty_state;
    }

    let pending_reboot = (current_boot_id != "" && rec_boot != "" && rec_boot == current_boot_id);
    let rebooted = (current_boot_id != "" && rec_boot != "" && rec_boot != current_boot_id);

    return {
        exists: true,
        pending_reboot: pending_reboot,
        rebooted: rebooted,
        current_boot_id: current_boot_id,
        slot: slot,
        imei: imei,
        par: clean_str(obj.par),
        target: clean_str(obj.target),
        verified: (obj.verified == true),
        synced: (obj.synced == true),
        boot_id: rec_boot,
        written_at: (type(obj.written_at) == "int") ? obj.written_at : 0,
        previous_imei: clean_str(obj.previous_imei)
    };
}

function save_pending_write(record) {
    if (!ensure_dir("/data/ufi-tools", 0700) || !ensure_dir(IMEI_BASE_DIR, 0700)) {
        return false;
    }
    let tmp_path = PENDING_WRITE_FILE + ".tmp";
    let written = fs.writefile(tmp_path, sprintf("%.J\n", record));
    if (written === null || written === false) {
        fs.unlink(tmp_path);
        return false;
    }
    fs.chmod(tmp_path, 0600);
    if (!fs.rename(tmp_path, PENDING_WRITE_FILE)) {
        fs.unlink(tmp_path);
        return false;
    }
    fs.chmod(PENDING_WRITE_FILE, 0600);
    return true;
}

function inspect_backup_dir(id, verify_checksum) {
    let dir_path = BACKUPS_DIR + "/" + id;
    let dst = fs.stat(dir_path);
    if (!dst || dst.type != "directory") return null;

    let files = [];
    let total_bytes = 0;
    let all_meta_ok = true;

    for (let part in BACKUP_PARTS) {
        let img_path = dir_path + "/" + part.file;
        let sha_path = img_path + ".sha256";
        let ist = fs.stat(img_path);
        let sst = fs.stat(sha_path);
        let size = (ist && ist.type == "file" && ist.size > 0) ? ist.size : 0;
        let hash = "";
        if (sst && sst.type == "file") {
            let sraw = fs.readfile(sha_path);
            let m = match(lc(clean_str(sraw)), /^([0-9a-f]{64})/);
            if (m) hash = m[1];
        }
        if (size <= 0 || hash == "") {
            all_meta_ok = false;
        }
        total_bytes += size;
        push(files, {
            name: part.file,
            size: size,
            sha256: hash
        });
    }

    let sha256_ok = all_meta_ok;
    if (sha256_ok && verify_checksum) {
        let chk = run_cmd("cd \"" + dir_path + "\" && /usr/bin/sha256sum -c modemst1.img.sha256 modemst2.img.sha256 fsg.img.sha256 >/dev/null 2>&1");
        if (!chk.ok) sha256_ok = false;
    }

    return {
        id: id,
        path: dir_path,
        created_at: (type(dst.mtime) == "int") ? dst.mtime : 0,
        total_bytes: total_bytes,
        sha256_ok: sha256_ok,
        files: files
    };
}

function inspect_backups(verify_latest) {
    let summary = {
        dir: BACKUPS_DIR,
        count: 0,
        has_valid_backup: false,
        max_keep: BACKUP_MAX_KEEP,
        latest: null,
        items: []
    };

    let bst = fs.stat(BACKUPS_DIR);
    if (!bst || bst.type != "directory") {
        return summary;
    }

    let entries = fs.lsdir(BACKUPS_DIR);
    if (!entries) return summary;

    let ids = [];
    for (let name in entries) {
        if (match(name, /^[0-9]{8}-[0-9]{6}(-[0-9]+)?$/)) {
            push(ids, name);
        }
    }
    ids = reverse(sort(ids));

    let verified_first = false;
    for (let id in ids) {
        let verify_now = (verify_latest && !verified_first);
        let rec = inspect_backup_dir(id, verify_now);
        if (!rec) continue;
        if (rec.sha256_ok) {
            if (!verified_first) verified_first = true;
            if (!summary.latest) summary.latest = rec;
            summary.count += 1;
            if (length(summary.items) < BACKUP_MAX_KEEP) {
                push(summary.items, rec);
            }
        }
    }
    summary.has_valid_backup = (summary.count > 0);
    return summary;
}

function check_data_free_kb() {
    let res = run_cmd("/bin/df -Pk /data 2>/dev/null");
    if (!res.ok) return -1;
    let lines = split(trim(res.out), "\n");
    if (length(lines) < 2) return -1;
    let line = trim(lines[length(lines) - 1]);
    let cols = split(line, /[ \t]+/);
    if (length(cols) < 4 || !match(cols[3], /^[0-9]+$/)) return -1;
    return int(cols[3]);
}

function perform_backup() {
    for (let part in BACKUP_PARTS) {
        let st = fs.stat(part.dev);
        if (!st || st.type != "block") {
            return { ok: false, status: "503 Service Unavailable", error: "缺少基带分区节点: " + part.dev };
        }
    }

    let free_kb = check_data_free_kb();
    if (free_kb < 0) {
        return {
            ok: false,
            status: "500 Internal Server Error",
            error: "无法读取 /data 可用空间，已中止备份"
        };
    }
    if (free_kb < MIN_FREE_KB) {
        return {
            ok: false,
            status: "507 Insufficient Storage",
            error: sprintf("/data 可用空间不足（当前 %d KB，至少需要 %d KB）", free_kb, MIN_FREE_KB)
        };
    }

    if (!ensure_dir("/data/ufi-tools", 0700) ||
        !ensure_dir(IMEI_BASE_DIR, 0700) ||
        !ensure_dir(BACKUPS_DIR, 0700)) {
        return { ok: false, status: "500 Internal Server Error", error: "无法创建备份目录 /data/ufi-tools/imei/backups" };
    }

    let stage = BACKUPS_DIR + "/.tmp-backup";
    if (fs.stat(stage)) {
        rm_tree_backup_entry(stage);
    }
    if (!fs.mkdir(stage, 0700)) {
        return { ok: false, status: "500 Internal Server Error", error: "无法创建临时备份目录" };
    }
    fs.chmod(stage, 0700);

    let sum_lines = [];
    for (let part in BACKUP_PARTS) {
        let dst = stage + "/" + part.file;
        let dd_res = run_cmd("/bin/dd if=" + part.dev + " of=" + dst + " bs=65536 2>&1");
        let dst_st = fs.stat(dst);
        if (!dd_res.ok || !dst_st || dst_st.size <= 0) {
            rm_tree_backup_entry(stage);
            return { ok: false, status: "500 Internal Server Error", error: "备份分区失败: " + part.name };
        }
        fs.chmod(dst, 0600);

        let sha_res = run_cmd("cd \"" + stage + "\" && /usr/bin/sha256sum " + part.file + " 2>/dev/null");
        let sha_line = trim(sha_res.out);
        let m = match(lc(sha_line), /^([0-9a-f]{64})/);
        if (!sha_res.ok || !m) {
            rm_tree_backup_entry(stage);
            return { ok: false, status: "500 Internal Server Error", error: "生成分区校验和失败: " + part.file };
        }
        let norm_line = m[1] + "  " + part.file;
        let sha_file = dst + ".sha256";
        if (fs.writefile(sha_file, norm_line + "\n") === null) {
            rm_tree_backup_entry(stage);
            return { ok: false, status: "500 Internal Server Error", error: "写入校验文件失败: " + part.file + ".sha256" };
        }
        fs.chmod(sha_file, 0600);
        push(sum_lines, norm_line);
    }

    let sums_path = stage + "/SHA256SUMS";
    if (fs.writefile(sums_path, join("\n", sum_lines) + "\n") === null) {
        rm_tree_backup_entry(stage);
        return { ok: false, status: "500 Internal Server Error", error: "写入 SHA256SUMS 失败" };
    }
    fs.chmod(sums_path, 0600);

    let chk = run_cmd("cd \"" + stage + "\" && /usr/bin/sha256sum -c SHA256SUMS >/dev/null 2>&1");
    if (!chk.ok) {
        rm_tree_backup_entry(stage);
        return { ok: false, status: "500 Internal Server Error", error: "分区备份写入后 SHA-256 校验失败" };
    }

    let lt = localtime();
    let base_id = sprintf("%04d%02d%02d-%02d%02d%02d", lt.year, lt.mon, lt.mday, lt.hour, lt.min, lt.sec);
    let final_id = base_id;
    let final_dir = BACKUPS_DIR + "/" + final_id;
    if (fs.stat(final_dir)) {
        let found_slot = false;
        for (let idx = 1; idx <= 99; idx++) {
            let cand_id = sprintf("%s-%02d", base_id, idx);
            let cand_dir = BACKUPS_DIR + "/" + cand_id;
            if (!fs.stat(cand_dir)) {
                final_id = cand_id;
                final_dir = cand_dir;
                found_slot = true;
                break;
            }
        }
        if (!found_slot) {
            rm_tree_backup_entry(stage);
            return { ok: false, status: "500 Internal Server Error", error: "备份目录时间戳冲突" };
        }
    }

    if (!fs.rename(stage, final_dir)) {
        rm_tree_backup_entry(stage);
        return { ok: false, status: "500 Internal Server Error", error: "提交备份目录失败" };
    }
    fs.chmod(final_dir, 0700);

    /* Prune old timestamped backups beyond BACKUP_MAX_KEEP (keep newest first). */
    let all_entries = fs.lsdir(BACKUPS_DIR);
    if (all_entries) {
        let ts_ids = [];
        for (let name in all_entries) {
            if (match(name, /^[0-9]{8}-[0-9]{6}(-[0-9]+)?$/)) {
                push(ts_ids, name);
            }
        }
        ts_ids = reverse(sort(ts_ids));
        for (let i = BACKUP_MAX_KEEP; i < length(ts_ids); i++) {
            rm_tree_backup_entry(BACKUPS_DIR + "/" + ts_ids[i]);
        }
    }

    let rec = inspect_backup_dir(final_id, false);
    if (!rec || !rec.sha256_ok) {
        return { ok: false, status: "500 Internal Server Error", error: "读取新建备份记录失败" };
    }
    return { ok: true, backup: rec };
}

function inspect_u60_imei(imei1, imei2) {
    let binary_path = "";
    if (fs.access(U60_IMEI_WRAPPER, "x")) {
        binary_path = U60_IMEI_WRAPPER;
    } else if (fs.access(U60_IMEI_BIN, "x")) {
        binary_path = U60_IMEI_BIN;
    }
    let installed = (binary_path != "");

    let dr = run_cmd("pidof diag-router 2>/dev/null");
    let diag_router_running = (dr.ok && match(trim(dr.out), /[0-9]+/) != null);

    let sha256 = "";
    if (fs.access(U60_IMEI_BIN, "r")) {
        let sh = run_cmd("/usr/bin/sha256sum " + U60_IMEI_BIN + " 2>/dev/null");
        let m = match(lc(trim(sh.out)), /^([0-9a-f]{64})/);
        if (m) sha256 = m[1];
    }

    let edition = "";
    if (sha256 == EXPECTED_UNLOCK_FREE_SHA256) {
        edition = "unlock-free-dual-sim";
    } else if (sha256 == EXPECTED_LEGACY_SHA256) {
        edition = "legacy-locked";
    } else if (installed) {
        edition = "custom";
    }

    if (!installed) {
        return {
            installed: false,
            binary_path: "",
            edition: "",
            unlock_required: false,
            dual_sim_nv: false,
            sha256: sha256,
            sha256_ok: false,
            selftest_ok: false,
            selftest_cases: 0,
            diag_router_running: diag_router_running,
            nv550_imei: "",
            nv550_imei2: "",
            nv550_match_imei1: false,
            nv550_match_imei2: false,
            read_error: "",
            web_write_enabled: false,
            write_disabled_reason: "未安装 u60-imei 工具（缺少 /data/ufi-tools/imei/u60-imei）"
        };
    }

    let unlock_required = (edition == "legacy-locked");
    let dual_sim_nv = !unlock_required;
    let sha256_ok = (sha256 == EXPECTED_UNLOCK_FREE_SHA256);
    let selftest_ok = false;
    let selftest_cases = 0;
    let nv550_imei = "";
    let nv550_imei2 = "";
    let errors = [];

    if (dual_sim_nv) {
        let st = run_cmd(binary_path + " selftest 2>&1");
        let st_obj = parse_json_line(st.out);
        if (st.ok && st_obj && st_obj.ok == true && st_obj.selftest == "passed") {
            selftest_ok = true;
            selftest_cases = st_obj.cases ? int(st_obj.cases) : 11;
        } else {
            push(errors, "u60-imei selftest 未通过");
        }
    }

    if (!diag_router_running) {
        push(errors, "diag-router 未运行");
    } else if (dual_sim_nv) {
        let res_read = run_cmd(binary_path + " read --slot all 2>&1");
        let obj = parse_json_line(res_read.out);
        if (obj) {
            if (type(obj.slot1) == "string" && match(trim(obj.slot1), /^[0-9]{15}$/)) {
                nv550_imei = trim(obj.slot1);
            }
            if (type(obj.slot2) == "string" && match(trim(obj.slot2), /^[0-9]{15}$/)) {
                nv550_imei2 = trim(obj.slot2);
            }
        }
        if (!res_read.ok || (nv550_imei == "" && nv550_imei2 == "")) {
            let detail = extract_error_detail(res_read.out);
            push(errors, detail != "" ? ("u60-imei read 失败: " + detail) : ("u60-imei read --slot all 失败 (exit " + res_read.code + ")"));
        }
    } else {
        let res_read = run_cmd(binary_path + " read 2>&1");
        for (let line in split(res_read.out, "\n")) {
            let m = match(trim(line), /^([0-9]{15})$/);
            if (m) nv550_imei = m[1];
        }
        if (!res_read.ok || nv550_imei == "") {
            push(errors, "u60-imei read 失败 (exit " + res_read.code + ")");
        }
    }

    cleanup_u60_tmp();

    let web_write_enabled = (!unlock_required && sha256_ok && selftest_ok && diag_router_running);
    let write_disabled_reason = "";
    if (unlock_required) {
        write_disabled_reason = "当前为旧版需解锁码的 u60-imei，不支持网页免解锁写入，请升级至无解锁码双卡版";
    } else if (!sha256_ok) {
        write_disabled_reason = "u60-imei SHA-256 与无解锁码双卡版不匹配，已禁止网页写入";
    } else if (!selftest_ok) {
        write_disabled_reason = "u60-imei selftest 自检未通过，已禁止网页写入";
    } else if (!diag_router_running) {
        write_disabled_reason = "diag-router 服务未运行，无法执行基带 DIAG/EFS2 写入";
    }

    return {
        installed: true,
        binary_path: binary_path,
        edition: edition,
        unlock_required: unlock_required,
        dual_sim_nv: dual_sim_nv,
        sha256: sha256,
        sha256_ok: sha256_ok,
        selftest_ok: selftest_ok,
        selftest_cases: selftest_cases,
        diag_router_running: diag_router_running,
        nv550_imei: nv550_imei,
        nv550_imei2: nv550_imei2,
        nv550_match_imei1: (nv550_imei != "" && imei1 != "" && nv550_imei == imei1),
        nv550_match_imei2: (nv550_imei2 != "" && imei2 != "" && nv550_imei2 == imei2),
        read_error: join("; ", errors),
        web_write_enabled: web_write_enabled,
        write_disabled_reason: write_disabled_reason
    };
}

function read_ubus_data() {
    let conn = ubus.connect();
    if (!conn) return null;
    let im1 = conn.call("zwrt_zte_mdm.api", "get_imei", {}) || {};
    let im2 = conn.call("zwrt_zte_mdm.api", "get_imei2", {}) || {};
    let sim = conn.call("zwrt_zte_mdm.api", "get_sim_info", {}) || {};
    let cur = conn.call("zwrt_zte_mdm.api", "zte_get_current_slot_info", {}) || {};
    let com = conn.call("zwrt_zte_mdm.api", "get_zwrt_common_info", {}) || {};
    let msn = conn.call("zwrt_zte_mdm.api", "get_modem_msn", {}) || {};
    let net = conn.call("zte_nwinfo_api", "nwinfo_get_netinfo", {}) || {};
    conn.disconnect();
    return { im1: im1, im2: im2, sim: sim, cur: cur, com: com, msn: msn, net: net };
}

function build_get_payload(u) {
    let active_slot = clean_str(u.sim.current_sim_slot);
    if (active_slot != "1" && active_slot != "2") {
        let cur0 = clean_str(u.cur.current_sim_slot);
        if (cur0 == "0") active_slot = "1";
        else if (cur0 == "1") active_slot = "2";
    }

    let imei1_val = clean_str(u.im1.imei);
    let imei2_val = clean_str(u.im2.imei2);
    let boot_id = read_boot_id();
    let u60 = inspect_u60_imei(imei1_val, imei2_val);
    let backups = inspect_backups(true);
    let pending_write = read_pending_write(boot_id);

    return {
        read_only: !u60.web_write_enabled,
        support_dual_sim: (clean_str(u.sim.support_dual_sim) == "1"),
        active_slot: active_slot ? int(active_slot) : null,
        active_slot_raw: clean_str(u.cur.current_sim_slot),
        active_imei: clean_str(u.cur.imei) || imei1_val,
        imei1: imei1_val,
        imei2: imei2_val,
        imei_sv: clean_str(u.com.imei_sv),
        modem_main_state: clean_str(u.sim.modem_main_state),
        switch_card_status: clean_str(u.sim.switch_card_status),
        boot_id: boot_id,
        u60_imei: u60,
        backups: backups,
        pending_write: pending_write,
        device: {
            manufacturer: clean_str(u.com.manufacturer),
            market_name: clean_str(u.com.device_market_name) || clean_str(u.com.device_alias_name),
            model: clean_str(u.com.model_name),
            hardware_version: clean_str(u.com.hardware_version),
            inner_version: clean_str(u.com.wa_inner_version),
            integrate_version: clean_str(u.com.integrate_version),
            build_date: clean_str(u.com.build_date),
            modem_msn: clean_str(u.msn.modem_msn),
            wlan_mac: clean_str(u.sim.wlan_mac_address),
        },
        network: {
            provider: clean_str(u.net.network_provider_fullname) || clean_str(u.net.network_provider),
            roam: clean_str(u.net.simcard_roam),
            select_mode: clean_str(u.net.net_select_mode),
        },
        slots: [
            {
                slot: 1,
                active: (active_slot == "1"),
                provisioned: (clean_str(u.sim.sim1_provision_state) == "1"),
                state: clean_str(u.sim.sim_states),
                operator: clean_str(u.sim.Operator),
                spn_hex: clean_str(u.sim.spn_name_data),
                mcc: clean_str(u.sim.mdm_mcc),
                mnc: clean_str(u.sim.mdm_mnc),
                iccid: clean_str(u.sim.sim_iccid) || (active_slot == "1" ? clean_str(u.cur.iccid) : ""),
                imsi: clean_str(u.sim.sim_imsi),
                msisdn: clean_str(u.sim.msisdn),
                pin_status: clean_str(u.sim.pin_status),
                pin_retries: clean_str(u.sim.pinnumber),
                puk_retries: clean_str(u.sim.puknumber),
                carrier_type: clean_str(u.sim.seecom_card_carrier_type),
            },
            {
                slot: 2,
                active: (active_slot == "2"),
                provisioned: (clean_str(u.sim.sim2_provision_state) == "1"),
                state: clean_str(u.sim.sim2_states),
                operator: clean_str(u.sim.Operator2),
                spn_hex: "",
                mcc: clean_str(u.sim.sim2_mdm_mcc),
                mnc: clean_str(u.sim.sim2_mdm_mnc),
                iccid: clean_str(u.sim.sim2_iccid) || (active_slot == "2" ? clean_str(u.cur.iccid) : ""),
                imsi: clean_str(u.sim.sim2_imsi),
                msisdn: "",
                pin_status: clean_str(u.sim.sim2_pin_status),
                pin_retries: clean_str(u.sim.sim2_pinnumber),
                puk_retries: clean_str(u.sim.sim2_puknumber),
                carrier_type: "",
            }
        ]
    };
}

function handle_get() {
    let u = read_ubus_data();
    if (!u) {
        send_error("503 Service Unavailable", "无法连接系统 ubus 服务");
    }
    send_json("200 OK", {
        ok: true,
        data: build_get_payload(u)
    });
}

function read_post_json() {
    let cl_raw = clean_str(getenv("CONTENT_LENGTH"));
    if (!match(cl_raw, /^[0-9]+$/)) {
        send_error("400 Bad Request", "缺少有效的 Content-Length");
    }
    let content_len = int(cl_raw);
    if (content_len <= 0 || content_len > 8192) {
        send_error("400 Bad Request", "请求体大小超出限制（1-8192 字节）");
    }
    let raw = fs.stdin.read(content_len);
    if (type(raw) != "string" || length(raw) != content_len) {
        send_error("400 Bad Request", "读取请求体不完整");
    }
    let parsed = null;
    try {
        parsed = json(raw);
    } catch (e) {
        parsed = null;
    }
    if (type(parsed) != "object") {
        send_error("400 Bad Request", "请求体不是有效的 JSON 对象");
    }
    return parsed;
}

function handle_post() {
    check_same_origin();
    let body = read_post_json();
    let action = clean_str(body.action);

    if (action == "backup") {
        let bk = perform_backup();
        if (!bk.ok) {
            send_error(bk.status, bk.error);
        }
        let u = read_ubus_data();
        let imei1 = u ? clean_str(u.im1.imei) : "";
        let imei2 = u ? clean_str(u.im2.imei2) : "";
        let boot_id = read_boot_id();
        let u60 = inspect_u60_imei(imei1, imei2);
        let backups = inspect_backups(false);
        let pending_write = read_pending_write(boot_id);
        send_json("200 OK", {
            ok: true,
            data: {
                action: "backup",
                backup: bk.backup,
                backups: backups,
                u60_imei: u60,
                pending_write: pending_write,
                read_only: !u60.web_write_enabled
            }
        });
    }

    if (action == "simulate") {
        let slot = parse_slot_strict(body.slot);
        if (!slot) {
            send_error("400 Bad Request", "卡槽参数无效（仅支持 1 或 2）");
        }
        let v = validate_imei_strict(body.imei);
        if (!v.ok) {
            send_error("400 Bad Request", v.error);
        }

        let u60 = inspect_u60_imei("", "");
        if (!u60.installed) {
            send_error("503 Service Unavailable", u60.write_disabled_reason);
        }
        if (u60.unlock_required || !u60.sha256_ok || !u60.selftest_ok) {
            send_error("409 Conflict", u60.write_disabled_reason);
        }

        let cmd = sprintf("%s simulate %s --slot %d 2>&1", u60.binary_path, v.imei, slot);
        let res = run_cmd(cmd);
        let obj = parse_json_line(res.out);
        if (!res.ok || !obj || obj.ok != true) {
            let err_msg = (obj && type(obj.error) == "string") ? obj.error : extract_error_detail(res.out);
            send_error("400 Bad Request", err_msg != "" ? ("仿真失败: " + err_msg) : "u60-imei simulate 执行失败");
        }
        let ini_preview = parse_ini_preview(res.out);
        send_json("200 OK", {
            ok: true,
            data: {
                action: "simulate",
                simulation: {
                    ok: true,
                    dry_run: true,
                    slot: slot,
                    imei: v.imei,
                    par: clean_str(obj.par),
                    target: clean_str(obj.target),
                    ini_preview: ini_preview
                }
            }
        });
    }

    if (action == "write") {
        let x_confirm = clean_str(getenv("HTTP_X_CONFIRM"));
        if (x_confirm != "" && x_confirm != "true") {
            send_error("400 Bad Request", "非法的 X-Confirm 请求头");
        }
        let q_confirm = query_confirm_state(getenv("QUERY_STRING") || "");
        if (q_confirm == "invalid") {
            send_error("400 Bad Request", "非法的 URL confirm 查询参数");
        }
        if (!(x_confirm == "true" || q_confirm == "true")) {
            send_error("400 Bad Request", "缺少写入二次确认（需 X-Confirm: true 或 ?confirm=true）");
        }
        if (body.confirm !== true) {
            send_error("400 Bad Request", "缺少 JSON body confirm: true 二次确认");
        }

        let slot = parse_slot_strict(body.slot);
        if (!slot) {
            send_error("400 Bad Request", "卡槽参数无效（仅支持 1 或 2）");
        }
        let v = validate_imei_strict(body.imei);
        if (!v.ok) {
            send_error("400 Bad Request", v.error);
        }

        let u = read_ubus_data();
        let imei1 = u ? clean_str(u.im1.imei) : "";
        let imei2 = u ? clean_str(u.im2.imei2) : "";
        let prev_imei = (slot == 1) ? imei1 : imei2;

        let u60 = inspect_u60_imei(imei1, imei2);
        if (!u60.installed || !u60.diag_router_running) {
            send_error("503 Service Unavailable", u60.write_disabled_reason);
        }
        if (!u60.web_write_enabled) {
            send_error("409 Conflict", u60.write_disabled_reason);
        }

        let boot_id = read_boot_id();
        let pending_before = read_pending_write(boot_id);
        let overwrite_pending = (body.overwrite_pending === true);
        if (pending_before.pending_reboot && pending_before.slot != slot && !overwrite_pending) {
            send_error(
                "409 Conflict",
                sprintf(
                    "当前启动周期已写入卡槽 %d（尚未重启）；由于 /nvefs/nvconfig.ini 每次写入仅保留单个配置段，继续写入卡槽 %d 将覆盖未生效的变更。请先重启设备使卡槽 %d 生效后再修改另一卡槽。",
                    pending_before.slot, slot, pending_before.slot
                )
            );
        }

        let auto_backup = (body.auto_backup !== false);
        let backups_before = inspect_backups(true);
        let auto_backup_created = null;
        if (!backups_before.has_valid_backup && auto_backup) {
            let bk = perform_backup();
            if (!bk.ok) {
                send_error(bk.status, "写前自动备份失败，已中止写入: " + bk.error);
            }
            auto_backup_created = bk.backup;
        }

        /* Pre-write dry-run sanity check */
        let sim_cmd = sprintf("%s simulate %s --slot %d 2>&1", u60.binary_path, v.imei, slot);
        let sim_res = run_cmd(sim_cmd);
        let sim_obj = parse_json_line(sim_res.out);
        if (!sim_res.ok || !sim_obj || sim_obj.ok != true) {
            let serr = (sim_obj && type(sim_obj.error) == "string") ? sim_obj.error : extract_error_detail(sim_res.out);
            send_error("400 Bad Request", serr != "" ? ("写前仿真校验失败: " + serr) : "写前仿真校验失败");
        }

        let write_cmd = sprintf("%s write %s --slot %d 2>&1", u60.binary_path, v.imei, slot);
        let w_res = run_cmd(write_cmd);
        let w_obj = parse_json_line(w_res.out);
        if (!w_res.ok || !w_obj || w_obj.ok != true || w_obj.verified != true) {
            let werr = (w_obj && type(w_obj.error) == "string") ? w_obj.error : extract_error_detail(w_res.out);
            send_error("502 Bad Gateway", werr != "" ? ("写入基带 NVEFS 失败: " + werr) : "u60-imei write 执行失败");
        }

        let record = {
            slot: slot,
            imei: v.imei,
            par: clean_str(w_obj.par),
            target: clean_str(w_obj.target),
            verified: true,
            synced: (w_obj.synced == true),
            boot_id: boot_id,
            written_at: time(),
            previous_imei: prev_imei
        };
        if (!save_pending_write(record)) {
            send_error("500 Internal Server Error", "IMEI 已写入 NVEFS，但保存 pending-write.json 状态文件失败");
        }

        let u60_after = inspect_u60_imei(imei1, imei2);
        let backups_after = inspect_backups(false);
        let pending_after = read_pending_write(boot_id);

        send_json("200 OK", {
            ok: true,
            data: {
                action: "write",
                write_result: {
                    ok: true,
                    slot: slot,
                    imei: v.imei,
                    par: record.par,
                    target: record.target,
                    verified: true,
                    synced: record.synced,
                    reboot_required: true
                },
                auto_backup_created: auto_backup_created,
                backups: backups_after,
                pending_write: pending_after,
                u60_imei: u60_after,
                read_only: !u60_after.web_write_enabled
            }
        });
    }

    send_error("400 Bad Request", "不支持的操作 action");
}

try {
    let method = clean_str(getenv("REQUEST_METHOD")) || "GET";
    if (method == "GET") {
        handle_get();
    } else if (method == "POST") {
        handle_post();
    } else {
        send_error("405 Method Not Allowed", "Method Not Allowed");
    }
} catch (e) {
    cleanup_u60_tmp();
    send_error("500 Internal Server Error", "CGI 运行异常: " + (e ? ("" + e) : "unknown"));
}
'

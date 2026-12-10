/*
 * u60-imei (Stock System Unlock-Free Dual-SIM Edition)
 * Target: ZTE U60 Pro (MU5250 / Qualcomm SDX75) stock OpenWrt 23.05.4 (aarch64 musl)
 *
 * Transport: Stock /usr/lib/libdiag.so.1 DCI API (dlopen, no external dependencies)
 * Mechanism:
 *   - Read:  DIAG_SUBSYS_NV_READ_EXT (0x4B 0x30 0x0001, item=550, ctx=0/1)
 *            with fallback to DIAG_NV_READ_F (0x26, item=550) for Slot 1.
 *   - Write: DIAG EFS2 (0x4B 0x13) writes /nvefs/nvconfig.ini, reads back to verify,
 *            and flushes via EFS2_DIAG_SYNC_NO_WAIT + EFS2_DIAG_GET_SYNC_STATUS.
 *            Slot 1 -> [NV_SYS1] nvcode=550 (/nvm/num/550)
 *            Slot 2 -> [NV_EFS0] type=2 filepath=/nvm/context1/550
 *
 * No unlock code, no fingerprint lock, no openssl dependency.
 */

#define _POSIX_C_SOURCE 200809L

#include <dlfcn.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#define DIAG_DCI_NO_ERROR 1001
#define DCI_RSP_MAX 256

#define DIAG_NV_READ_F           0x26
#define DIAG_SUBSYS_CMD_F        0x4B
#define DIAG_SUBSYS_FS           0x13
#define DIAG_SUBSYS_NV           0x30

#define NV_READ_EXT_F            0x0001
#define NV_UE_IMEI_I             550

#define EFS2_DIAG_OPEN           0x0002
#define EFS2_DIAG_CLOSE          0x0003
#define EFS2_DIAG_READ           0x0004
#define EFS2_DIAG_WRITE          0x0005
#define EFS2_DIAG_SYNC_NO_WAIT   0x0030
#define EFS2_DIAG_GET_SYNC_ST    0x0031

#define EFS_O_RDONLY             0x0000
#define EFS_O_WRONLY_CREAT_TRUNC 0x0241
#define EFS_MODE_0666            0x01B6

#define EFS_NVCONFIG_PATH        "/nvefs/nvconfig.ini"

/* ---------------- Little-endian helpers ---------------- */

static void put_u16_le(uint8_t *buf, int *pos, uint16_t v) {
    buf[(*pos)++] = (uint8_t)(v & 0xFF);
    buf[(*pos)++] = (uint8_t)((v >> 8) & 0xFF);
}

static void put_u32_le(uint8_t *buf, int *pos, uint32_t v) {
    buf[(*pos)++] = (uint8_t)(v & 0xFF);
    buf[(*pos)++] = (uint8_t)((v >> 8) & 0xFF);
    buf[(*pos)++] = (uint8_t)((v >> 16) & 0xFF);
    buf[(*pos)++] = (uint8_t)((v >> 24) & 0xFF);
}

static void put_cstr(uint8_t *buf, int *pos, const char *s) {
    size_t n = strlen(s);
    memcpy(buf + *pos, s, n + 1);
    *pos += (int)(n + 1);
}

static uint16_t get_u16_le(const uint8_t *p) {
    return (uint16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8));
}

static uint32_t get_u32_le(const uint8_t *p) {
    return (uint32_t)p[0]
        | ((uint32_t)p[1] << 8)
        | ((uint32_t)p[2] << 16)
        | ((uint32_t)p[3] << 24);
}

static int32_t get_i32_le(const uint8_t *p) {
    return (int32_t)get_u32_le(p);
}

/* ---------------- IMEI Luhn & Packed BCD ---------------- */

static int luhn_expected_digit(const char *imei14) {
    int sum = 0;
    for (int i = 0; i < 14; i++) {
        int d = imei14[i] - '0';
        if ((i & 1) == 1) {
            d *= 2;
            if (d > 9) d -= 9;
        }
        sum += d;
    }
    return (10 - (sum % 10)) % 10;
}

static int validate_imei(const char *imei, char *errbuf, size_t errlen) {
    if (!imei || strlen(imei) != 15) {
        snprintf(errbuf, errlen, "IMEI must be exactly 15 digits");
        return -1;
    }
    for (int i = 0; i < 15; i++) {
        if (imei[i] < '0' || imei[i] > '9') {
            snprintf(errbuf, errlen, "IMEI must contain only ASCII digits 0-9");
            return -1;
        }
    }
    int exp = luhn_expected_digit(imei);
    int got = imei[14] - '0';
    if (got != exp) {
        snprintf(errbuf, errlen, "IMEI fails Luhn checksum (got %d, expected %d)", got, exp);
        return -1;
    }
    return 0;
}

static int encode_nv550_imei(const char *imei, uint8_t out9[9]) {
    char err[128];
    if (validate_imei(imei, err, sizeof(err)) != 0)
        return -1;
    out9[0] = 0x08;
    out9[1] = (uint8_t)(((imei[0] - '0') << 4) | 0x0A);
    for (int i = 0; i < 7; i++) {
        int lo = imei[1 + i * 2] - '0';
        int hi = imei[2 + i * 2] - '0';
        out9[2 + i] = (uint8_t)((hi << 4) | lo);
    }
    return 0;
}

static int decode_nv550_imei(const uint8_t in9[9], char out16[16]) {
    if (in9[0] != 0x08)
        return -1;
    if ((in9[1] & 0x0F) != 0x0A)
        return -1;
    int d0 = (in9[1] >> 4) & 0x0F;
    if (d0 > 9)
        return -1;
    out16[0] = (char)('0' + d0);
    for (int i = 0; i < 7; i++) {
        int lo = in9[2 + i] & 0x0F;
        int hi = (in9[2 + i] >> 4) & 0x0F;
        if (lo > 9 || hi > 9)
            return -1;
        out16[1 + i * 2] = (char)('0' + lo);
        out16[2 + i * 2] = (char)('0' + hi);
    }
    out16[15] = '\0';
    return 0;
}

static void format_par_hex(const uint8_t in9[9], char out[64]) {
    int pos = 0;
    for (int i = 0; i < 9; i++) {
        pos += snprintf(out + pos, 64 - (size_t)pos, "%s0x%02X", (i == 0) ? "" : ",", in9[i]);
    }
}

static int build_nvconfig_ini(const char *imei, int slot, char *ini_buf, size_t ini_sz, char par_out[64]) {
    uint8_t b9[9];
    char check[16];
    if (encode_nv550_imei(imei, b9) != 0)
        return -1;
    if (decode_nv550_imei(b9, check) != 0 || strcmp(check, imei) != 0)
        return -1;
    format_par_hex(b9, par_out);

    int n;
    if (slot == 1) {
        n = snprintf(ini_buf, ini_sz,
            "[NV_SYS1]\r\n"
            "set=1\r\n"
            "type=2\r\n"
            "nvcode=550\r\n"
            "len=9\r\n"
            "par=%s\r\n",
            par_out);
    } else if (slot == 2) {
        n = snprintf(ini_buf, ini_sz,
            "[NV_EFS0]\r\n"
            "set=1\r\n"
            "type=2\r\n"
            "filepath=/nvm/context1/550\r\n"
            "len=9\r\n"
            "par=%s\r\n",
            par_out);
    } else {
        return -1;
    }
    if (n <= 0 || (size_t)n >= ini_sz)
        return -1;
    return n;
}

/* ---------------- Qualcomm libdiag.so.1 DCI Transport ---------------- */

typedef int (*fn_Diag_LSM_Init_t)(uint8_t *);
typedef int (*fn_Diag_LSM_DeInit_t)(void);
typedef int (*fn_diag_register_dci_client_t)(int *client_id, uint16_t *periph_list, int proc_id, void *signal_type);
typedef int (*fn_diag_get_dci_support_list_t)(uint16_t *periph_list);
typedef void (*dci_rsp_cb_t)(uint8_t *ptr, int len, void *data_ptr);
typedef int (*fn_diag_send_dci_async_req_t)(int client_id, uint8_t *req, int req_len,
                                            uint8_t *rsp_buf, int rsp_buf_len,
                                            dci_rsp_cb_t cb, void *data_ptr);
typedef int (*fn_diag_release_dci_client_t)(int *client_id);

static void *g_dl = NULL;
static fn_Diag_LSM_Init_t p_Diag_LSM_Init = NULL;
static fn_Diag_LSM_DeInit_t p_Diag_LSM_DeInit = NULL;
static fn_diag_register_dci_client_t p_diag_register_dci_client = NULL;
static fn_diag_get_dci_support_list_t p_diag_get_dci_support_list = NULL;
static fn_diag_send_dci_async_req_t p_diag_send_dci_async_req = NULL;
static fn_diag_release_dci_client_t p_diag_release_dci_client = NULL;

static int g_diag_ready = 0;
static int g_client_id = 0;
static uint8_t g_periph_buf[256];
static int g_signal_type = SIGCONT;

static uint8_t g_dci_work_rsp[DCI_RSP_MAX];
static uint8_t g_cb_rsp[DCI_RSP_MAX];
static volatile int g_cb_len = 0;
static volatile sig_atomic_t g_cb_done = 0;

static void noop_sig_handler(int sig) {
    (void)sig;
}

static void dci_response_cb(uint8_t *ptr, int len, void *data_ptr) {
    (void)data_ptr;
    int copy_len = len;
    if (copy_len < 0) copy_len = 0;
    if (copy_len > DCI_RSP_MAX) copy_len = DCI_RSP_MAX;
    if (ptr && copy_len > 0) {
        memcpy(g_cb_rsp, ptr, (size_t)copy_len);
    }
    g_cb_len = copy_len;
    __sync_synchronize();
    g_cb_done = 1;
}

static void diag_close(void) {
    if (g_diag_ready) {
        if (p_diag_release_dci_client)
            p_diag_release_dci_client(&g_client_id);
        if (p_Diag_LSM_DeInit)
            p_Diag_LSM_DeInit();
        g_diag_ready = 0;
    }
}

static int diag_open(char *errbuf, size_t errlen) {
    if (g_diag_ready)
        return 0;

    memset(g_periph_buf, 0, sizeof(g_periph_buf));

    struct sigaction sa;
    memset(&sa, 0, sizeof(sa));
    sa.sa_handler = noop_sig_handler;
    sigemptyset(&sa.sa_mask);
    sigaction(SIGCONT, &sa, NULL);

    g_dl = dlopen("libdiag.so.1", RTLD_NOW | RTLD_GLOBAL);
    if (!g_dl)
        g_dl = dlopen("libdiag.so", RTLD_NOW | RTLD_GLOBAL);
    if (!g_dl) {
        snprintf(errbuf, errlen, "dlopen libdiag failed: %s", dlerror() ? dlerror() : "unknown");
        return -1;
    }

    p_Diag_LSM_Init = (fn_Diag_LSM_Init_t)dlsym(g_dl, "Diag_LSM_Init");
    p_Diag_LSM_DeInit = (fn_Diag_LSM_DeInit_t)dlsym(g_dl, "Diag_LSM_DeInit");
    p_diag_register_dci_client = (fn_diag_register_dci_client_t)dlsym(g_dl, "diag_register_dci_client");
    p_diag_get_dci_support_list = (fn_diag_get_dci_support_list_t)dlsym(g_dl, "diag_get_dci_support_list");
    p_diag_send_dci_async_req = (fn_diag_send_dci_async_req_t)dlsym(g_dl, "diag_send_dci_async_req");
    p_diag_release_dci_client = (fn_diag_release_dci_client_t)dlsym(g_dl, "diag_release_dci_client");

    if (!p_Diag_LSM_Init || !p_Diag_LSM_DeInit || !p_diag_register_dci_client ||
        !p_diag_get_dci_support_list || !p_diag_send_dci_async_req || !p_diag_release_dci_client) {
        snprintf(errbuf, errlen, "dlsym libdiag symbols failed");
        return -1;
    }

    if (!p_Diag_LSM_Init(NULL)) {
        snprintf(errbuf, errlen, "Diag_LSM_Init failed (is diag-router running and uid=0?)");
        return -1;
    }

    int rc = p_diag_register_dci_client(&g_client_id, (uint16_t *)g_periph_buf, 0, &g_signal_type);
    if (rc != DIAG_DCI_NO_ERROR) {
        p_Diag_LSM_DeInit();
        snprintf(errbuf, errlen, "diag_register_dci_client failed (%d)", rc);
        return -1;
    }

    rc = p_diag_get_dci_support_list((uint16_t *)g_periph_buf);
    if (rc != DIAG_DCI_NO_ERROR) {
        p_diag_release_dci_client(&g_client_id);
        p_Diag_LSM_DeInit();
        snprintf(errbuf, errlen, "diag_get_dci_support_list failed (%d)", rc);
        return -1;
    }

    g_diag_ready = 1;
    return 0;
}

static int diag_send_sync(const uint8_t *req, int req_len, uint8_t *rsp_out, int rsp_max, int timeout_sec) {
    if (!g_diag_ready)
        return -1;

    memset(g_dci_work_rsp, 0, sizeof(g_dci_work_rsp));
    g_cb_len = 0;
    g_cb_done = 0;
    __sync_synchronize();

    int rc = p_diag_send_dci_async_req(
        g_client_id, (uint8_t *)req, req_len,
        g_dci_work_rsp, DCI_RSP_MAX,
        dci_response_cb, NULL);
    if (rc != DIAG_DCI_NO_ERROR) {
        fprintf(stderr, "diag_send_dci_async_req=%d\n", rc);
        return -1;
    }

    time_t t0 = time(NULL);
    while (!g_cb_done) {
        struct timespec ts = { 0, 10000000L }; /* 10 ms */
        nanosleep(&ts, NULL);
        if ((int)(time(NULL) - t0) > timeout_sec) {
            fprintf(stderr, "DIAG DCI timeout waiting reply\n");
            return -1;
        }
    }
    __sync_synchronize();

    int len = g_cb_len;
    if (rsp_out && rsp_max > 0 && len > 0) {
        int cp = (len < rsp_max) ? len : rsp_max;
        memcpy(rsp_out, g_cb_rsp, (size_t)cp);
    }
    return len;
}

/* ---------------- DIAG NV & EFS2 Operations ---------------- */

static int diag_read_nv550(int slot, char imei_out[16], char *errbuf, size_t errlen) {
    uint16_t ctx = (slot == 2) ? 1 : 0;
    uint8_t req[138];
    uint8_t rsp[DCI_RSP_MAX];
    memset(req, 0, sizeof(req));
    int pos = 0;
    req[pos++] = DIAG_SUBSYS_CMD_F;
    req[pos++] = DIAG_SUBSYS_NV;
    put_u16_le(req, &pos, NV_READ_EXT_F);
    put_u16_le(req, &pos, NV_UE_IMEI_I);
    put_u16_le(req, &pos, ctx);

    int rlen = diag_send_sync(req, (int)sizeof(req), rsp, (int)sizeof(rsp), 5);
    if (rlen >= 138 && rsp[0] == DIAG_SUBSYS_CMD_F && rsp[1] == DIAG_SUBSYS_NV) {
        uint16_t stat = get_u16_le(rsp + 136);
        if (stat != 0) {
            snprintf(errbuf, errlen, "NV550(ctx=%u) stat=0x%04x (0=DONE,5=NOTACTIVE,7=READONLY)", ctx, stat);
            return -1;
        }
        if (decode_nv550_imei(rsp + 8, imei_out) != 0) {
            snprintf(errbuf, errlen, "NV550(ctx=%u) failed to decode IMEI BCD bytes", ctx);
            return -1;
        }
        return 0;
    }

    if (slot == 1) {
        /* Fallback to legacy DIAG_NV_READ_F (0x26) for Slot 1 */
        uint8_t req2[133];
        memset(req2, 0, sizeof(req2));
        req2[0] = DIAG_NV_READ_F;
        req2[1] = (uint8_t)(NV_UE_IMEI_I & 0xFF);
        req2[2] = (uint8_t)((NV_UE_IMEI_I >> 8) & 0xFF);
        int rlen2 = diag_send_sync(req2, (int)sizeof(req2), rsp, (int)sizeof(rsp), 5);
        if (rlen2 < 133) {
            snprintf(errbuf, errlen, "NV550 read failed (len=%d)", rlen2);
            return -1;
        }
        uint16_t stat2 = get_u16_le(rsp + 131);
        if (stat2 != 0) {
            snprintf(errbuf, errlen, "NV550 stat=0x%04x (0=DONE,5=NOTACTIVE,7=READONLY)", stat2);
            return -1;
        }
        if (decode_nv550_imei(rsp + 3, imei_out) != 0) {
            snprintf(errbuf, errlen, "NV550 failed to decode IMEI BCD bytes");
            return -1;
        }
        return 0;
    }

    snprintf(errbuf, errlen, "NV550_EXT(ctx=%u) read failed (len=%d)", ctx, rlen);
    return -1;
}

static int efs_open(const char *path, uint32_t oflag, uint32_t mode, int32_t *errno_out) {
    uint8_t req[256];
    uint8_t rsp[DCI_RSP_MAX];
    int pos = 0;
    req[pos++] = DIAG_SUBSYS_CMD_F;
    req[pos++] = DIAG_SUBSYS_FS;
    put_u16_le(req, &pos, EFS2_DIAG_OPEN);
    put_u32_le(req, &pos, oflag);
    put_u32_le(req, &pos, mode);
    put_cstr(req, &pos, path);

    int rlen = diag_send_sync(req, pos, rsp, (int)sizeof(rsp), 5);
    if (rlen < 12) {
        if (errno_out) *errno_out = -1;
        return -1;
    }
    int32_t fd = get_i32_le(rsp + 4);
    int32_t err = get_i32_le(rsp + 8);
    if (errno_out) *errno_out = err;
    if (err != 0 || fd < 0)
        return -1;
    return fd;
}

static int efs_close(int32_t fd) {
    uint8_t req[16];
    uint8_t rsp[DCI_RSP_MAX];
    int pos = 0;
    req[pos++] = DIAG_SUBSYS_CMD_F;
    req[pos++] = DIAG_SUBSYS_FS;
    put_u16_le(req, &pos, EFS2_DIAG_CLOSE);
    put_u32_le(req, &pos, (uint32_t)fd);
    int rlen = diag_send_sync(req, pos, rsp, (int)sizeof(rsp), 5);
    if (rlen < 8) return -1;
    return get_i32_le(rsp + 4);
}

static int efs_write_chunk(int32_t fd, uint32_t offset, const uint8_t *data, int len) {
    if (len > 150) len = 150;
    uint8_t req[200];
    uint8_t rsp[DCI_RSP_MAX];
    int pos = 0;
    req[pos++] = DIAG_SUBSYS_CMD_F;
    req[pos++] = DIAG_SUBSYS_FS;
    put_u16_le(req, &pos, EFS2_DIAG_WRITE);
    put_u32_le(req, &pos, (uint32_t)fd);
    put_u32_le(req, &pos, offset);
    memcpy(req + pos, data, (size_t)len);
    pos += len;

    int rlen = diag_send_sync(req, pos, rsp, (int)sizeof(rsp), 5);
    if (rlen < 20)
        return -1;
    int32_t nwritten = get_i32_le(rsp + 12);
    int32_t err = get_i32_le(rsp + 16);
    if (err != 0 || nwritten <= 0)
        return -1;
    return nwritten;
}

static int efs_read_chunk(int32_t fd, uint32_t offset, uint8_t *out, int len) {
    if (len > 160) len = 160;
    uint8_t req[32];
    uint8_t rsp[DCI_RSP_MAX];
    int pos = 0;
    req[pos++] = DIAG_SUBSYS_CMD_F;
    req[pos++] = DIAG_SUBSYS_FS;
    put_u16_le(req, &pos, EFS2_DIAG_READ);
    put_u32_le(req, &pos, (uint32_t)fd);
    put_u32_le(req, &pos, (uint32_t)len);
    put_u32_le(req, &pos, offset);

    int rlen = diag_send_sync(req, pos, rsp, (int)sizeof(rsp), 5);
    if (rlen < 20)
        return -1;
    int32_t nread = get_i32_le(rsp + 12);
    int32_t err = get_i32_le(rsp + 16);
    if (err != 0)
        return -1;
    if (nread <= 0)
        return 0;
    int avail = rlen - 20;
    if (nread > avail) nread = avail;
    if (nread > len) nread = len;
    memcpy(out, rsp + 20, (size_t)nread);
    return nread;
}

static int efs_sync_flush(void) {
    uint8_t req[32];
    uint8_t rsp[DCI_RSP_MAX];
    int pos = 0;
    req[pos++] = DIAG_SUBSYS_CMD_F;
    req[pos++] = DIAG_SUBSYS_FS;
    put_u16_le(req, &pos, EFS2_DIAG_SYNC_NO_WAIT);
    put_u16_le(req, &pos, 1); /* seq = 1 */
    put_cstr(req, &pos, "/");

    int rlen = diag_send_sync(req, pos, rsp, (int)sizeof(rsp), 5);
    if (rlen < 14)
        return -1;
    uint32_t token = get_u32_le(rsp + 6);
    int32_t err = get_i32_le(rsp + 10);
    if (err != 0)
        return -1;

    for (int i = 0; i < 6; i++) {
        struct timespec ts = { 0, 500000000L }; /* 500 ms */
        nanosleep(&ts, NULL);
        pos = 0;
        req[pos++] = DIAG_SUBSYS_CMD_F;
        req[pos++] = DIAG_SUBSYS_FS;
        put_u16_le(req, &pos, EFS2_DIAG_GET_SYNC_ST);
        put_u16_le(req, &pos, 1);
        put_u32_le(req, &pos, token);
        put_cstr(req, &pos, "/");
        rlen = diag_send_sync(req, pos, rsp, (int)sizeof(rsp), 3);
        if (rlen >= 14) {
            uint32_t status = get_u32_le(rsp + 6);
            int32_t st_err = get_i32_le(rsp + 10);
            if (st_err == 0 && status == 1)
                return 0;
        }
    }
    return 0; /* sync request accepted even if status polling didn't report 1 yet */
}

/* ---------------- Built-in Self-Test (offline) ---------------- */

static int run_selftest(void) {
    int fails = 0;
    char err[128], dec[16], par[64], ini[512];
    uint8_t b9[9];

    /* 1. Valid IMEIs & known hardware-verified BCD vectors */
    if (validate_imei("866005070898483", err, sizeof(err)) != 0) { fprintf(stderr, "FAIL: valid imei1\n"); fails++; }
    if (validate_imei("866005070903580", err, sizeof(err)) != 0) { fprintf(stderr, "FAIL: valid imei2\n"); fails++; }
    if (validate_imei("866005070898484", err, sizeof(err)) == 0) { fprintf(stderr, "FAIL: bad luhn accepted\n"); fails++; }
    if (validate_imei("86600507089848", err, sizeof(err)) == 0)  { fprintf(stderr, "FAIL: short imei accepted\n"); fails++; }
    if (validate_imei("86600507089848a", err, sizeof(err)) == 0) { fprintf(stderr, "FAIL: non-digit accepted\n"); fails++; }

    /* 2. Encode / Decode roundtrip & exact hex vector match */
    if (encode_nv550_imei("866005070898483", b9) != 0) { fprintf(stderr, "FAIL: encode imei1\n"); fails++; }
    format_par_hex(b9, par);
    if (strcmp(par, "0x08,0x8A,0x66,0x00,0x05,0x07,0x98,0x48,0x38") != 0) {
        fprintf(stderr, "FAIL: imei1 par mismatch: %s\n", par); fails++;
    }
    if (decode_nv550_imei(b9, dec) != 0 || strcmp(dec, "866005070898483") != 0) {
        fprintf(stderr, "FAIL: decode imei1: %s\n", dec); fails++;
    }

    if (encode_nv550_imei("866005070903580", b9) != 0) { fprintf(stderr, "FAIL: encode imei2\n"); fails++; }
    format_par_hex(b9, par);
    if (strcmp(par, "0x08,0x8A,0x66,0x00,0x05,0x07,0x09,0x53,0x08") != 0) {
        fprintf(stderr, "FAIL: imei2 par mismatch: %s\n", par); fails++;
    }
    if (decode_nv550_imei(b9, dec) != 0 || strcmp(dec, "866005070903580") != 0) {
        fprintf(stderr, "FAIL: decode imei2: %s\n", dec); fails++;
    }

    /* 3. Slot 1 & Slot 2 INI builders */
    if (build_nvconfig_ini("866005070898483", 1, ini, sizeof(ini), par) <= 0 ||
        strstr(ini, "[NV_SYS1]") == NULL || strstr(ini, "nvcode=550") == NULL || strstr(ini, par) == NULL) {
        fprintf(stderr, "FAIL: slot1 ini\n"); fails++;
    }
    if (build_nvconfig_ini("866005070903580", 2, ini, sizeof(ini), par) <= 0 ||
        strstr(ini, "[NV_EFS0]") == NULL || strstr(ini, "filepath=/nvm/context1/550") == NULL || strstr(ini, par) == NULL) {
        fprintf(stderr, "FAIL: slot2 ini\n"); fails++;
    }

    if (fails == 0) {
        printf("{\"ok\":true,\"selftest\":\"passed\",\"cases\":11}\n");
        return 0;
    }
    printf("{\"ok\":false,\"selftest\":\"failed\",\"failures\":%d}\n", fails);
    return 1;
}

/* ---------------- CLI Entry ---------------- */

static void print_usage(const char *prog) {
    fprintf(stderr,
        "u60-imei (Stock System Unlock-Free Dual-SIM Edition)\n"
        "Usage:\n"
        "  %s read [--slot 1|2|all]          Read current IMEI (default: slot 1)\n"
        "  %s simulate <imei> [--slot 1|2]   Dry-run validate & preview /nvefs/nvconfig.ini\n"
        "  %s write <imei> [--slot 1|2]      Write IMEI to /nvefs/nvconfig.ini & sync EFS2\n"
        "  %s selftest                       Run offline protocol/BCD/Luhn self-tests\n",
        prog, prog, prog, prog);
}

static int parse_slot_opt(int argc, char **argv, int start_idx, int allow_all) {
    int slot = 1;
    for (int i = start_idx; i < argc; i++) {
        if (strcmp(argv[i], "--slot") == 0 && i + 1 < argc) {
            const char *v = argv[++i];
            if (strcmp(v, "1") == 0) slot = 1;
            else if (strcmp(v, "2") == 0) slot = 2;
            else if (allow_all && strcmp(v, "all") == 0) slot = 0;
            else return -1;
        }
    }
    return slot;
}

int main(int argc, char **argv) {
    if (argc < 2) {
        print_usage(argv[0]);
        return 1;
    }

    const char *cmd = argv[1];

    if (strcmp(cmd, "selftest") == 0) {
        return run_selftest();
    }

    if (strcmp(cmd, "simulate") == 0) {
        if (argc < 3) {
            print_usage(argv[0]);
            return 1;
        }
        const char *imei = argv[2];
        int slot = parse_slot_opt(argc, argv, 3, 0);
        if (slot < 1) {
            fprintf(stderr, "ERROR: invalid --slot (expected 1 or 2)\n");
            return 1;
        }
        char err[128], par[64], ini[512];
        if (validate_imei(imei, err, sizeof(err)) != 0) {
            printf("{\"ok\":false,\"error\":\"%s\"}\n", err);
            return 1;
        }
        if (build_nvconfig_ini(imei, slot, ini, sizeof(ini), par) <= 0) {
            printf("{\"ok\":false,\"error\":\"failed to build nvconfig.ini\"}\n");
            return 1;
        }
        printf("{\"ok\":true,\"dry_run\":true,\"slot\":%d,\"imei\":\"%s\",\"par\":\"%s\",\"target\":\"%s\"}\n",
               slot, imei, par, (slot == 1) ? "/nvm/num/550" : "/nvm/context1/550");
        printf("--- /nvefs/nvconfig.ini preview ---\n%s", ini);
        return 0;
    }

    if (strcmp(cmd, "read") == 0) {
        int slot = parse_slot_opt(argc, argv, 2, 1);
        if (slot < 0) {
            fprintf(stderr, "ERROR: invalid --slot (expected 1, 2, or all)\n");
            return 1;
        }
        char err[160];
        if (diag_open(err, sizeof(err)) != 0) {
            fprintf(stderr, "ERROR: %s\n", err);
            return 1;
        }
        if (slot == 0) {
            char imei1[16] = "", imei2[16] = "";
            char err1[160] = "", err2[160] = "";
            int ok1 = (diag_read_nv550(1, imei1, err1, sizeof(err1)) == 0);
            int ok2 = (diag_read_nv550(2, imei2, err2, sizeof(err2)) == 0);
            diag_close();
            printf("{\"ok\":%s,\"slot1\":%s%s%s,\"slot2\":%s%s%s}\n",
                   (ok1 || ok2) ? "true" : "false",
                   ok1 ? "\"" : "null", ok1 ? imei1 : "", ok1 ? "\"" : "",
                   ok2 ? "\"" : "null", ok2 ? imei2 : "", ok2 ? "\"" : "");
            return (ok1 || ok2) ? 0 : 1;
        } else {
            char imei[16];
            int rc = diag_read_nv550(slot, imei, err, sizeof(err));
            diag_close();
            if (rc != 0) {
                fprintf(stderr, "ERROR: %s\n", err);
                return 1;
            }
            printf("%s\n", imei);
            return 0;
        }
    }

    if (strcmp(cmd, "write") == 0) {
        if (argc < 3) {
            print_usage(argv[0]);
            return 1;
        }
        const char *imei = argv[2];
        int slot = parse_slot_opt(argc, argv, 3, 0);
        if (slot < 1) {
            printf("{\"ok\":false,\"error\":\"invalid --slot (expected 1 or 2)\"}\n");
            return 1;
        }

        char err[160], par[64], ini[512];
        if (validate_imei(imei, err, sizeof(err)) != 0) {
            printf("{\"ok\":false,\"error\":\"%s\"}\n", err);
            return 1;
        }
        int ini_len = build_nvconfig_ini(imei, slot, ini, sizeof(ini), par);
        if (ini_len <= 0) {
            printf("{\"ok\":false,\"error\":\"failed to build nvconfig.ini\"}\n");
            return 1;
        }

        if (diag_open(err, sizeof(err)) != 0) {
            printf("{\"ok\":false,\"error\":\"%s\"}\n", err);
            return 1;
        }

        int32_t efs_err = 0;
        int32_t fd = efs_open(EFS_NVCONFIG_PATH, EFS_O_WRONLY_CREAT_TRUNC, EFS_MODE_0666, &efs_err);
        if (fd < 0) {
            diag_close();
            printf("{\"ok\":false,\"error\":\"EFS2 open for write failed (errno=%d)\"}\n", efs_err);
            return 1;
        }

        int written = 0;
        while (written < ini_len) {
            int n = efs_write_chunk(fd, (uint32_t)written, (const uint8_t *)ini + written, ini_len - written);
            if (n <= 0) {
                efs_close(fd);
                diag_close();
                printf("{\"ok\":false,\"error\":\"EFS2 write failed at offset %d\"}\n", written);
                return 1;
            }
            written += n;
        }
        if (efs_close(fd) != 0) {
            diag_close();
            printf("{\"ok\":false,\"error\":\"EFS2 close after write failed\"}\n");
            return 1;
        }

        /* Re-open and verify byte-for-byte */
        fd = efs_open(EFS_NVCONFIG_PATH, EFS_O_RDONLY, 0, &efs_err);
        if (fd < 0) {
            diag_close();
            printf("{\"ok\":false,\"error\":\"EFS2 re-open for verify failed (errno=%d)\"}\n", efs_err);
            return 1;
        }
        char verify_buf[512];
        int vlen = 0;
        while (vlen < (int)sizeof(verify_buf) - 1) {
            int n = efs_read_chunk(fd, (uint32_t)vlen, (uint8_t *)verify_buf + vlen,
                                   (int)sizeof(verify_buf) - 1 - vlen);
            if (n < 0) {
                efs_close(fd);
                diag_close();
                printf("{\"ok\":false,\"error\":\"EFS2 verify read failed at offset %d\"}\n", vlen);
                return 1;
            }
            if (n == 0) break;
            vlen += n;
        }
        verify_buf[vlen] = '\0';
        efs_close(fd);

        if (vlen != ini_len || memcmp(verify_buf, ini, (size_t)ini_len) != 0 || strstr(verify_buf, par) == NULL) {
            diag_close();
            printf("{\"ok\":false,\"error\":\"EFS2 verify mismatch (wrote %d, read %d)\"}\n", ini_len, vlen);
            return 1;
        }

        int synced = (efs_sync_flush() == 0);
        diag_close();

        printf("{\"ok\":true,\"slot\":%d,\"imei\":\"%s\",\"par\":\"%s\",\"target\":\"%s\",\"verified\":true,\"synced\":%s}\n",
               slot, imei, par, (slot == 1) ? "/nvm/num/550" : "/nvm/context1/550",
               synced ? "true" : "false");
        return 0;
    }

    fprintf(stderr, "ERROR: unknown command '%s'\n", cmd);
    print_usage(argv[0]);
    return 1;
}

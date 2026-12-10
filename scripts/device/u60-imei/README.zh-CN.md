# 中兴 U60 PRO（MU5250）原厂系统无解锁码双卡 `u60-imei`

本目录提供面向**中兴 U60 PRO 原厂系统**（OpenWrt 23.05.4 · `sdx75/generic` · `aarch64_cortex-a53` · `musl libc` · `/usr/lib/libdiag.so.1`）的无解锁码双卡 `u60-imei` 源码、环境预检与安全安装脚本。

- **无解锁码、无设备指纹绑定、无 `openssl` / `dd` / `/tmp` 临时文件依赖**；
- 直接通过原厂系统 `/usr/lib/libdiag.so.1` DCI 接口通信，不依赖 `ucode` 或第三方 `diag-router`；
- **支持双卡槽读写**：
  - 卡槽 1：`DIAG_SUBSYS_NV_READ_EXT` (`ctx=0`，回退 `DIAG_NV_READ_F`) / `[NV_SYS1]` (`nvcode=550` → `/nvm/num/550`)
  - 卡槽 2：`DIAG_SUBSYS_NV_READ_EXT` (`ctx=1`) / `[NV_EFS0]` (`filepath=/nvm/context1/550`)
- 写入 `/nvefs/nvconfig.ini` 后自动重新打开并**逐字节回读校验**，随后调用 `EFS2_DIAG_SYNC_NO_WAIT` + `EFS2_DIAG_GET_SYNC_ST` 刷盘落盘。

> 按照本仓库约定，Git 仓库内**不提交编译产物与专有共享库二进制**（例如 `u60-imei`、`u60-imei.orig`、`dependencies/`、`u60-imei-deps.tar.gz`）。如需从源码重编译或直接部署自用二进制，请按下方说明操作并核对 SHA-256。

---

## 一、目录清单

| 文件 | 说明 |
| --- | --- |
| `u60-imei-stock.c` | 完整可审计 C 源码（与实机已验证发行二进制完全对应） |
| `check_env.sh` | 目标机只读预检脚本（检查架构、动态库链、`diag-router`、`flock`、NV 分区节点与 `/data` 空间） |
| `install_u60_imei.sh` | 目标机安全安装脚本（绝不覆盖 `/lib` 或 `/usr/lib`；原子安装至 `/data/ufi-tools/imei/u60-imei` 并执行只读校验） |
| `README.zh-CN.md` | 本说明与安全规范 |
| `SHA256SUMS.txt` | 本目录源码与脚本的 SHA-256 校验摘要 |

已验证发行二进制参考摘要：

- **无解锁码双卡版**（由 `u60-imei-stock.c` 编译，15,064 字节，AArch64 musl 动态链接 PIE）：
  `31ba70fb4b96320f110e99e2da9157653e61b05cf806ca95e8cd1839c2015a61`
- **旧版受限原版（勿混用）**（`u60-imei.orig`，18,424 字节，需 `<unlock_code>` 与 `<fingerprint>`，依赖 `openssl` 与 `dd`，仅支持卡槽 1）：
  `b09ded57f45f0422765d122f108bd0758a0db2cbd1536f7bc9643517008a179d`

---

## 二、编译说明（AArch64 musl）

在开发机上可使用 Zig 或 `aarch64-linux-musl-gcc` 交叉编译 `u60-imei-stock.c`：

```sh
# 方式 1：使用 Zig（与发行版 15,064B 二进制同款参数）
zig build-exe -target aarch64-linux-musl -mcpu=cortex_a53 -dynamic -lc -OReleaseSmall -fstrip -fPIE -femit-bin=u60-imei u60-imei-stock.c

# 方式 2：使用 aarch64-linux-musl-gcc
aarch64-linux-musl-gcc -O2 -Wall -Wextra -fPIE -pie -ldl -s -o u60-imei u60-imei-stock.c
```

运行时依赖均由原厂 U60 PRO 固件内置：
- ELF 解释器：`/lib/ld-musl-aarch64.so.1`（指向 `/lib/libc.so`）
- 动态加载：`/usr/lib/libdiag.so.1`（及系统自带 `libgthread-2.0.so.0`、`libglib-2.0.so.0`、`libpcre2-8.so.0`、`liblog.so.0`、`libstdc++.so.6`、`libtime_genoff.so.1`、`/lib/libgcc_s.so.1`）
- 系统服务与权限：`diag-router` 正在运行，且以 `root` 身份执行

---

## 三、安装与验证步骤

### 步骤 1：上传文件到目标设备

```sh
ssh -p 2222 root@192.168.0.1 "mkdir -p /tmp/u60-imei-port"

scp -P 2222 \
  scripts/device/u60-imei/check_env.sh \
  scripts/device/u60-imei/install_u60_imei.sh \
  u60-imei \
  root@192.168.0.1:/tmp/u60-imei-port/
```

### 步骤 2：在目标设备执行环境预检（只读）

```sh
sh /tmp/u60-imei-port/check_env.sh
```

确认 `/lib/ld-musl-aarch64.so.1`、`/usr/lib/libdiag.so.1`、`diag-router` 与 `flock` 均为 `[OK]`。

### 步骤 3：安全安装 `u60-imei`

```sh
sh /tmp/u60-imei-port/install_u60_imei.sh
```

- 脚本会设置 `/data/ufi-tools` 与 `/data/ufi-tools/imei` 目录权限为 `700`，原子写入 `/data/ufi-tools/imei/u60-imei`（权限 `755`），并在存在旧版二进制时自动留存 `u60-imei.prev.bak`；
- 绝不覆盖 `/lib/libc.so` 或 `/usr/lib/`；仅在目标机缺失 `libdiag.so.1`（或显式传入 `--with-isolated-deps`）且同目录存在外部依赖包 `u60-imei-deps.tar.gz` 时，才解压至隔离目录 `/data/ufi-tools/imei/deps/` 并生成 `/data/ufi-tools/imei/u60-imei-run`；
- 安装完成后会自动执行 `selftest`（11/11 用例）与 `read --slot all`。

### 步骤 4：常用命令与协议说明

```sh
# 1. 离线自检（校验 Luhn / BCD 编解码 / 双卡 INI 生成）
/data/ufi-tools/imei/u60-imei selftest

# 2. 读取当前 NV550 IMEI（卡槽 1 / 卡槽 2 / 双卡 JSON）
/data/ufi-tools/imei/u60-imei read
/data/ufi-tools/imei/u60-imei read --slot 2
/data/ufi-tools/imei/u60-imei read --slot all

# 3. 仿真预览（不写入基带，校验 Luhn 并预览将写入的 /nvefs/nvconfig.ini）
/data/ufi-tools/imei/u60-imei simulate <15位IMEI> --slot 1
/data/ufi-tools/imei/u60-imei simulate <15位IMEI> --slot 2

# 4. 正式写入（无需解锁码，自动逐字节回读校验 + EFS2 刷盘）
/data/ufi-tools/imei/u60-imei write <15位IMEI> --slot 1
/data/ufi-tools/imei/u60-imei write <15位IMEI> --slot 2

# 5. 重启使基带加载 /nvefs/nvconfig.ini 生效
reboot
```

重启后再次执行 `/data/ufi-tools/imei/u60-imei read --slot all` 确认新 IMEI 已生效，并清理临时安装目录：

```sh
rm -rf /tmp/u60-imei-port
```

> **调用方注意（`stdout` 输出特性）**：原厂 `/usr/lib/libdiag.so.1` 在 `Diag_LSM_Init` / `Diag_LSM_DeInit` 期间会向 **`stdout`** 输出多行 `diag: ...` 日志；因此程序或 CGI 解析 `read --slot all` / `write` 输出时，必须按行扫描以 `{` 开头且以 `}` 结尾的 JSON 行，不能对整段 `stdout` 直接执行 `JSON.parse`。此外 CLI 参数需严格按照 `<cmd> <15位IMEI> --slot <1|2>` 顺序传递。

---

## 四、重要安全与协议注意事项

1. **写入前务必先备份本机 `modemst1`、`modemst2`、`fsg` 分区**（三者各 4 MiB），推荐将备份保存至 `/data/ufi-tools/imei/backups/`（目录 `700`、文件 `600`）并另存异地离线副本；建议拔掉对应卡槽 SIM 卡后再执行 `write`。
2. **同一重启周期内仅写入一个卡槽**：`u60-imei write` 每次以 `EFS_O_WRONLY_CREAT_TRUNC`（`0x0241`）截断重建 `/nvefs/nvconfig.ini`，仅写入单个卡槽对应的 `[NV_SYS1]` 或 `[NV_EFS0]` 段落。若在尚未重启使上一卡槽生效前继续写入另一卡槽，会直接截断覆盖 `/nvefs/nvconfig.ini` 导致前一卡槽的待生效变更丢失。修改双卡时请**先写一个卡槽 → 重启并验证生效 → 再写另一卡槽**。
3. **严禁直接覆盖目标机 `/lib/libc.so` 或 `/usr/lib/`**。
4. **切勿跨设备刷入 `modemst1` / `modemst2` / `fsg`**，以免导致射频校准丢失、基带异常或无信号。
5. 切勿混用旧版 `u60-imei.orig`（含解锁码限制、仅支持卡槽 1、依赖 `openssl` 与 `dd`）。

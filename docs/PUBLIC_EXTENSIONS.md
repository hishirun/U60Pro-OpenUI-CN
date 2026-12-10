# 扩展部署说明

本项目保留上游 agent / dashboard / installer，同时提供手动配置的设备扩展源码。
运行配置必须由使用者创建，不要提交到 GitHub。

| 组件 | 源码 | 目标路径 |
|---|---|---|
| 首页指标 | `scripts/device/home-qci.cgi` | dashboard `cgi-bin/home-qci` |
| 双卡与设备标识 / IMEI | `scripts/device/sim-identity.cgi` | dashboard `cgi-bin/sim-identity` |
| 无解锁码双卡 `u60-imei` | `scripts/device/u60-imei/` | `/data/ufi-tools/imei/`（源码与安全安装脚本，详见目录 README） |
| Mihomo 扩展 | `scripts/device/mihomo-*.cgi`、`mihomo-profiles-lib.sh`、`mihomo-auto-update.sh`、`render-mihomo-config.sh`、`mihomo-templates/` | dashboard `cgi-bin/mihomo-*`（去掉 `.cgi`）、`/data/plugins/mihomo/`（`profiles-lib.sh`、`auto-update.sh`、`render-config.sh`、`templates/`） |
| WireGuard API | `scripts/device/wireguard.cgi` | dashboard `cgi-bin/wireguard` |
| 短信转发 API | `scripts/device/sms-forward.cgi` | dashboard `cgi-bin/sms-forward` |
| WireGuard 服务 | `wireguard-service.sh`、`wireguard-parse.awk`、`wireguard-scope.sh`、`wireguard-watch.sh` | `/data/plugins/wireguard/` 下命名为 `service.sh`、`parse.awk`、`scope.sh`、`watch.sh` |
| Tailscale | `scripts/install-tailscale.py`、`scripts/device/tailscale/` | `/data/plugins/tailscale/`、面板 `cgi-bin/tailscale` |
| 访客 Wi-Fi API | `scripts/device/guest-wifi.cgi`、`guest-wifi/main.lua` | `cgi-bin/guest-wifi`、`/data/plugins/guest-wifi/main.lua` |
| 流量查询 API | `scripts/device/traffic-query.cgi`、`traffic-query/` | `cgi-bin/traffic-query`、`/data/plugins/traffic-query/` |
| 短信转发服务 | `scripts/device/sms-forward/` | `/data/plugins/sms-forward/` |

脚本应在审查并确认依赖后安装；CGI 需可执行。私有配置目录 700、文件 600。WireGuard 需要内核支持及 `wg`、`dig`；短信服务需要 Lua、luci.jsonc、nixio、curl 和原厂 WMS ubus。Mihomo 需要自行安装核心、yq、Web 面板，并按服务脚本准备配置。

所有开机钩子只能放在 `/etc/rc.local`，更新后必须执行 `sh -n /etc/rc.local`。不要添加 init.d / procd / firewall include，也不要停止原厂启动屏障进程。

短信转发默认关闭，首次开启建立历史基线。Bark 地址、Webhook token、表单中的 key 等都是敏感数据。不要上传 `/data/plugins/` 的运行目录。每日流量查询为手动启用的可选模块；自动退订不包含在此发布版本中。

已知限制：AMBR 日志尚未按 SIM 隔离；转发历史时间可能受设备本地时钟偏移影响；Mihomo 半关闭连接可能残留。依赖数据不完整时页面显示未知，不承诺所有固件适用。

## 附近小区

信号页新增“附近小区”标签，手动触发约 35 秒采集。安装
`scripts/device/neighbor-scan/` 到 `/data/plugins/neighbor-scan`，按其中 README
安装并校验官方离线解析器；将 `neighbor-scan.cgi` 放入面板的
`cgi-bin/neighbor-scan` 并赋可执行权限。不安装 datad HTTP 服务，不添加开机钩子。
运行结果和原始诊断文件不包含在仓库，临时原始文件采集后清理。

## 多路短信转发

短信转发 schema 2 支持最多 12 路通道，独立 URL、鉴权、格式、过滤和启停。
各通道独立排队重试，成功通道不会因其他通道失败而重发。新增通道默认关闭，
只接收此后匹配的新短信。停用暂停既有队列，编辑/移除前必须处理待投递任务；
也可明确确认后仅跳过该路待投递任务。任一路尚未完成的短信受到自动清理保护。
旧单路队列仅迁移到原通道，迁移保留去重、历史及清理统计。

Bark 检查 HTTP 和 JSON code；通用 Webhook 使用 HTTP 状态，接收端仍应使用
`event_id` 幂等。部分业务接口会拒绝合成测试消息，不能据此声称真实业务已验证。
运行配置中含凭据，不属于发布源码。

隔离集成测试（只使用合成短信和本地接收器，需已授权的设备 SSH）：

```sh
python3 scripts/test-sms-multi-device.py --ssh 'ssh my-device'
```

测试会在设备临时创建 `/data/plugins/sms-multi-test`，使用反向 SSH 转发端口 18887；
测试结束删除自身目录，不读取真实短信或向真实 Webhook 发送。

## 可选 WG 自动登录

`wg-login.cgi` 与 `trusted-login/main.lua` 提供 10.13.13.0/24 来源白名单登录。
这是可选的管理权限授予，只有信任整个 WG 子网时才部署。脚本仅信任 TCP 来源
REMOTE_ADDR，不使用转发 IP 请求头；要求同源 JSON POST，无跨域放行。
面板经设备数字 IP 访问时支持自动登录，其他来源仍使用密码。

Lua 放 `/data/plugins/trusted-login/main.lua`，CGI 放 `cgi-bin/wg-login`（755）。
由管理员在该私有目录内创建 `credentials.json`，JSON 中仅保存 `password` 字段，
值为自行设置的 agent 密码；目录 700、凭据 600。密码改变后需要同步更新此文件。
未部署该模块或校验失败时，前端回到普通登录。凭据永远不要提交到仓库。


## 访客 Wi-Fi

网络 → Wi-Fi 新增访客卡片，支持 2.4/5 GHz 的名称、密码、安全模式、广播、
接入数、PMF、二维码及隔离；总开关、开放时长和局域网权限使用原厂接口。
开放时长可选不限时或 2/4/8/12/24 小时。双频合一启用时跟随原厂同步关系，
5 GHz 设置从 2.4 GHz 修改。物理频段关闭时显示原因，不强制打开主 Wi-Fi。
保存前验证参数，写入后校验，失败尝试恢复。密码不回显，留空保留原密码。
原厂 WLAN 写接口可能成功但不返回 JSON，本模块仅对明确的写方法接受空响应。
需要固件提供对应 `zwrt_wlan` / `zwrt_router.api` 方法及 hostapd_cli。

## 流量查询与原厂限流

移动网络 → 数据新增查询按钮及“自动同步原厂限制”。流量模块须与本版本
短信转发 worker 一同安装；worker 负责检查新回复，不额外添加开机服务。
手动创建 `/data/plugins/traffic-query/config.json`：

```json
{"auto_sync": true}
```

首次运行仅建立历史基线。查询中国移动发送 `LLCX` 到 10086；联通、电信分别
发送 `CXLL` 到 10010、`108` 到 10001，命令与短信格式可能因地区而异。
只有短信明确给出本月国内/全国通用总量和已用/剩余时才自动应用；并非所有运营商
回复格式均支持。多流量包或口径不明的回复不会覆盖设置。

有效回复通过原厂接口校准月已用量、设置套餐总量，并持久开启原厂到量断网。
GB 按原厂 1024³ 字节换算；不改月重置日。回读失败恢复之前的计数和限额，
不能恢复则显示状态不明，不盲目重试。关闭自动同步只停止未来写入，不取消原厂
已经启用的限额。计数受固件统计及运营商短信时效影响，不作为精确计费保证。
换卡后重新查询。详情见 [模块说明](../scripts/device/traffic-query/README.md)。

## 可选每日流量查询

`sms-forward/daily-query.lua` 由现有 worker 加载，默认无配置即停用。
需要自行创建私有 `/data/plugins/sms-forward/daily-query.json`：

```json
{"enabled": true, "clock_mode": "firmware-local-hk"}
```

仅适用于需要每日向中国移动 10086 查询 `LLCX` 的 SIM，不自动识别或切换运营商。
设备香港本地时间每天 06:00 后首次可用时发送，每日发送意图先落盘，失败或状态
不明不自动重复发送；回复由已有转发通道推送，启用流量同步时同时更新限额。
其他真正使用 UTC 时钟的设备可设 `clock_mode: "utc"`。不要复制设备运行账本或
推送配置到仓库，也不要同时运行另一套每日查询任务，以免重复查询。

## 可选 Mihomo 多配置管理与模板转换

将 `mihomo-profiles.cgi`、`mihomo-subscription.cgi`、`mihomo-connect.cgi`、`mihomo-transparent.cgi` 安装至面板 `cgi-bin/`（去掉 `.cgi` 后缀，权限 755）；将 `mihomo-profiles-lib.sh`、`mihomo-auto-update.sh`、`render-mihomo-config.sh` 安装为 `/data/plugins/mihomo/` 下的 `profiles-lib.sh`、`auto-update.sh`、`render-config.sh`，并将 `scripts/device/mihomo-templates/` 复制到 `/data/plugins/mihomo/templates/`。

- **多配置与无损迁移**：首次调用自动将原有 `subscription.url` + `config.yaml` 迁移为默认配置，支持自定义名称、一键切换热重载与校验失败自动回滚。
- **内置模板自动转换**：内置 5 套预设（原样保留 + 4 套基于 [HenryChiao/MIHOMO_YAMLS](https://github.com/HenryChiao/MIHOMO_YAMLS) 与 MetaCubeX 官方规则集的 `.mrs` 轻量方案），保存或刷新时自动合并订阅节点并通过 `mihomo -t` 校验。
- **定时自动更新**：每个配置可独立设置自动更新周期（6h/12h/24h/72h/168h），设备端可按需通过 cron（如每小时执行 `/bin/sh /data/plugins/mihomo/auto-update.sh`）触发后台刷新。
- **多接口面板连接**：`mihomo-connect` 校验 `SERVER_ADDR` 属于本机任意网卡 IPv4（LAN / WireGuard / Tailscale 等），避免通过隧道访问时出现面板地址不匹配。
- **高并发与全量国内分流优化**：
  - **内核级国内 IP / Tailscale 网段直通与低功耗调优**：`render-mihomo-config.sh` 自动将当前模板或本地规则集的国内 IP 段（`ChinaIP`/`cn_ip`/`u60-cn-ip`）写入 `tun.route-exclude-address-set`，并在 `tun.route-exclude-address` 中默认包含 Tailscale CGNAT 网段 `100.64.0.0/10`（使 Mihomo 与 Tailscale 的启动顺序无关，避免 Mihomo `auto-redirect` 劫持入站/出站 `100.x` 连接）；同时启用 `tun.stack: mixed`、`mtu: 1400`、`find-process-mode: off`、`tcp-concurrent: true`、`profile.store-fake-ip: true`、`log-level: warning`，并为所有 `url-test`/`fallback` 分组开启 `lazy: true` 与 `interval >= 1800`，减少 5G 基带后台唤醒；以及 `sniffer.force-dns-mapping: false` / `override-destination: false`。支持可选的设备端私有域名清单 `/data/plugins/mihomo/direct-hosts`（`+.domain` 或主机名），与 WireGuard/Tailscale 端点域名一并自动跳过 Fake-IP 并写入直连规则。
  - **防限流 HTTP/2 DoH 与 LAN DNS 直达**：`apply-mihomo-dns.sh` 将国内直连解析统一为 IP 直连 HTTP/2 DoH（`https://223.5.5.5/dns-query`、`https://1.12.12.12/dns-query`），覆盖 `China`/`Direct`/`AppleCN` 规则集及主流国内 App/CDN 域名，避免蜂窝网络高并发 UDP:53 触发限流黑洞；`mihomo-forwarding.sh` 在 TUN 启用时将 `br-lan` IPv4/IPv6（含链路本地）53 端口重定向至 Mihomo `:1053`（消除 `dnsmasq` 双发放大与 IPv6 绕行漏解析），放行本机 `mihomo0` 双向回包与 `br-lan` DNAT 免 `syn_flood` 限速，并在停用时完整回收（公网侧 WAN 防火墙保持不变）。

## 可选 Mihomo DNS 分流

默认继续跟随订阅。启用本地覆盖前，将国内域名 MRS 规则集自行安装至
`/data/plugins/mihomo/ruleset/u60-dns-cn.mrs`，并把
`apply-mihomo-dns.sh` 安装为该目录的 `apply-dns.sh`。
在 `dns-proxy-group` 文本中填入配置中实际存在的代理组名；未填写则选首个代理组。
创建空标志 `dns-split.enabled` 后，订阅渲染才应用覆盖。

国内规则、`.cn` 及 QQ/腾讯/网易音乐使用国内直连 DNS 和真实 IP；通用 DoH
通过指定代理组，保留订阅中的专用节点解析器。覆盖会合并 fake-ip 过滤及域名
策略，并移除订阅 fallback/fallback-filter。删除标志后再次渲染恢复跟随订阅。
MRS 数据及订阅由用户自行提供，仓库不包含私人节点或运行配置。


## Tailscale

网络页增加 Tailscale 标签，提供官方或 Headscale 控制服务器配置、网页登录授权、
启停及开机自动连接（开机后若蜂窝 WAN 尚未就绪，后台有界重试最多 8 次并在手动停止时立即取消）；安装器只使用官方校验过的 ARM64 核心。默认不接管 DNS、
不接收子网路由或使用出口节点，不开启 Tailscale SSH。
详见 [安装、路由范围与恢复说明](TAILSCALE.zh-CN.md)。

### WireGuard DDNS 自动恢复

将 `scripts/device/wireguard-watch.sh` 部署为 `/data/plugins/wireguard/watch.sh`，
并同时更新 `service.sh`。服务启动时会确保只有一个后台检查器；手动停止隧道后检查器退出，
开机自启沿用现有 rc.local 中的 WireGuard `boot` 入口，不添加其他启动钩子。
每 60 秒检查一次；握手超过 180 秒未成功（或尚无握手），才通过 WAN 查询端点域名。
DNS 返回有效且不同的 IPv4 时仅更新对应 peer 的 Endpoint，不重建接口或改写配置/密钥。
DNS 失败或返回 Clash Fake-IP 时保留原地址。数字 IP 和 IPv6 字面量不做 DNS 恢复。

## 双卡与设备标识及无解锁码 IMEI 管理

侧边栏与移动端导航提供独立页面 **双卡标识**（`SimIdentityPage.tsx`），进入页面前先弹出高风险操作提示窗口并需手动确认（未确认前不请求或展示任何敏感标识与写入工作台，支持取消返回首页；全页与弹窗按 320px/375px/390px 移动端窄屏零横向溢出适配）；后端 CGI 为 `scripts/device/sim-identity.cgi`（部署至面板 `cgi-bin/sim-identity`，权限 `755`），并配套可审计的无解锁码双卡 `u60-imei` 源码与部署包（`scripts/device/u60-imei/`，详见 [u60-imei 说明](../scripts/device/u60-imei/README.zh-CN.md)）。

- **仓库发布边界**：公共仓库仅包含 `u60-imei-stock.c`、`check_env.sh`、`install_u60_imei.sh`、`SHA256SUMS.txt` 与说明文档；不包含编译产物、高通专有共享库（`libdiag.so*`、`libc.so`）或旧版受限二进制。已验证无解锁码双卡发行版二进制 SHA-256 为 `31ba70fb4b96320f110e99e2da9157653e61b05cf806ca95e8cd1839c2015a61`。
- **严格鉴权与防注入门控**：
  - `GET` 与 `POST /cgi-bin/sim-identity` 均在 CGI 入口通过本地 agent（`http://192.168.0.1:9090/api/device`）校验 Bearer Token（`401` fail-closed，拦截换行/回车注入）；`POST` 校验 `Content-Length`（`1..8192`）与同源 `Origin`/`Referer`。
  - 全部 DIAG / EFS2 与分区备份操作通过 `/usr/bin/flock`（`/tmp/.u60-imei-diag.lock`）串行化，并在每次退出时清理 `/tmp/.u60_*` 临时文件。
  - `simulate` 与 `write` 在 CGI 与 C 程序两侧均严格校验 `slot`（`1|2`）与 15 位纯数字 Luhn `imei`。
  - `write` 要求双重二次确认（JSON 体 `confirm: true`，且 `X-Confirm: true` 请求头或 URL `?confirm=true` 查询参数——兼容原厂 `dashboard-uhttpd` 过滤自定义头的特点）；若检测到未安装、旧版受限 `legacy-locked`（`b09ded57...`）、SHA-256 不匹配、`selftest` 失败或 `diag-router` 未运行，网页端自动禁用写入并拒绝写入请求。
- **双卡 NV550 读写与三分区备份**：
  - `GET` 汇总原厂 `zwrt_zte_mdm.api` / `zte_nwinfo_api` 双卡槽与硬件信息，以及 `u60-imei read --slot all` DCI 直读结果（卡槽 1 `[NV_SYS1] /nvm/num/550`、卡槽 2 `[NV_EFS0] /nvm/context1/550`），支持截图一键脱敏。
  - 网页工作台支持实时 Luhn 校验与末位校验位补全、本地 9 字节 NV550 BCD 编码预览、服务端 `simulate` 干跑预览、一键三分区备份（`modemst1`、`modemst2`、`fsg` 各 4 MiB 至 `/data/ufi-tools/imei/backups/`，目录 `700`/文件 `600`，附带 `.sha256` 与 `SHA256SUMS` 并滚动保留最新 5 份）、写入前自动备份保护，以及支持在写入并通过 EFS2 回读校验后自动重启生效的 **应用并重启** 动作（写入或校验失败时自动中止重启；若重启命令失败则保留待生效横幅与重试提示）。
- **单重启周期单卡槽写入保护**：`u60-imei write` 每次通过 DIAG EFS2 以截断模式（`EFS_O_WRONLY_CREAT_TRUNC`）重建 `/nvefs/nvconfig.ini` 并逐字节回读校验 + `EFS2_DIAG_SYNC` 刷盘，单文件仅写入单个卡槽节区。CGI 通过 `/data/ufi-tools/imei/pending-write.json` 与 `/proc/sys/kernel/random/boot_id` 跟踪待重启状态：同一启动周期内若已有未重启生效的卡槽写入记录，默认拒绝向另一卡槽覆盖写入（`409 Conflict`），提示用户先重启生效后再修改第二卡槽。

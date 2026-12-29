# Tandem

**中文** | [English](README.en.md)

Tandem 是基于 **Blood 0.0.26** 原生开发的轻量跨设备互联工具。同一服务器、同一账号的设备双向配对一次后默认互信。仓库包含 macOS 客户端、Windows x64 客户端（实验性）、Linux CLI、自托管 `tandem-relay` 与按需开启的 `tandem-web` 后台。

- **小体积**：macOS **2.95 MiB**，Windows **2.10 MiB**，Linux ARM64 **838 KiB**，无 Electron、Node.js 或 Go 运行时。
- **零网络侵入**：不建 TUN、不改系统代理、不接管默认路由、不劫持全局 DNS、不改 `hosts`。
- **AI 原生**：设置页单开关启用 `~/.tandem/agent.sock` RPC，配合内置 [skills/tandem/SKILL.md](skills/tandem/SKILL.md) 直接操作设备与域名。
- **单仓库交付**：客户端、CLI、Relay、Web 后台与基准工具都在本仓库。

---

## 软件截图

> 登录、设备、域名、Web 后台为示例数据；流量页为本机回环真实请求。

| 登录（暗色液态玻璃） | 加入已有服务器 |
| :---: | :---: |
| ![Tandem 登录界面](assets/screenshots/login-dark.png) | ![加入已有服务器引导](assets/screenshots/join-dark.png) |
| **设备列表** | **域名分配看板（`.tandem`）** |
| ![Tandem 设备列表](assets/screenshots/devices-dark.png) | ![Tandem 域名分配看板](assets/screenshots/domains-dark.png) |
| **域名编辑与路径预览（浅色）** | **流量日志（无正文与密钥）** |
| ![Tandem 域名编辑与预览](assets/screenshots/domain-edit-light.png) | ![Tandem 流量日志](assets/screenshots/traffic-dark.png) |
| **设置与 AI 操作** | **Tandem Web（临时管理后台）** |
| ![Tandem 设置与 AI 操作](assets/screenshots/settings-ai-dark.png) | ![Tandem Web 管理后台](assets/screenshots/web-admin-dark.png) |

桌面端采用 [bloodcn](https://github.com/dazacode/bloodcn) 组件（`desktop/shadcn/`）和 macOS `NSGlassEffectView`，图标与插画随包内置（`assets/app-icon.svg`、`assets/svg/`，部分来自 [Lucide](https://github.com/lucide-icons/lucide/tree/89204a69c8cfa63369fdf300cd89540144ec69be/icons)）。

---

## 核心差异

| 维度 | Tandem | 常见方案 |
| --- | --- | --- |
| 体积与运行时 | Blood 原生编译，桌面包 **2–3 MiB** | 常见附带 Chromium / 完整运行时 |
| 系统网络 | 不建 TUN，不改代理、路由、全局 DNS | 常创建虚拟网卡或接管 DNS |
| 与 Clash / FlClash 共存 | 互不争夺系统资源，普通流量保持原状 | 易与已有 TUN / 规则冲突 |
| 信任模型 | 账号登记公钥，双向确认一次即互信 | 常需复杂 ACL 或会员体系 |
| 服务域名（规划） | 默认 `.tandem`（避开 `.local`），HTTP 优先免根证书 | 多依赖 IP:端口或自建 CA |
| AI 操作 | 单开关 Unix Socket RPC + 内置 Skill | 需额外封装 |
| 服务端 | 轻量 Relay（单请求 ≤ 768 B）+ 按需 Web 后台 | 常驻重型控制面与数据库 |

---

## 包体积

| 产物 | 大小 | 内容 | 来源 |
| --- | ---: | --- | --- |
| `Tandem-macOS-arm64.zip` | **2.95 MiB** | `tandem-ui`、`tandem`、`Updater.app`、图标与 SVG | CI（`5a009b1`） |
| `Tandem-Windows-x64.zip` | **2.10 MiB** | `tandem-ui.exe`、`tandem.exe`、SVG | CI（`5a009b1`） |
| `Tandem-linux-arm64.tar.gz` | **838 KiB** | `tandem`、`authority.cgi`、`tandem-relay`、`tandem-lab` | 本地构建 |
| `Tandem-linux-x86_64.tar.gz` | **1.36 MiB** | 同上，静态链接 `libsodium 1.0.23` | 本地构建 |

单文件大小：
- **macOS ARM64**：`tandem-ui` 2.53 MiB、`tandem` 1.13 MiB、`Tandem.icns` 935 KiB、`updater` 493 KiB、`authority.cgi` 443 KiB、`tandem-lab` 624 KiB（不打入桌面包）。
- **Linux ARM64**：`tandem` 642 KiB、`authority.cgi` 322 KiB、`tandem-relay` 130 KiB、`tandem-lab` 578 KiB。
- **Linux x86_64（静态 libsodium）**：`tandem` 1.03 MiB、`authority.cgi` 688 KiB、`tandem-relay` 203 KiB、`tandem-lab` 956 KiB。

---

## 网络策略

```text
+-------------------------------------------------------------------------+
|                           Your Computer (Host)                          |
|                                                                         |
|  Ordinary Apps / Browser                                                |
|    |                                                                    |
|    +--> System DNS / Proxy / Route ---> Clash / FlClash / Existing VPN  |
|    |    (UNCHANGED by Tandem)           (Normal internet traffic)       |
|    |                                                                    |
|  Tandem (app-layer only, NO TUN, NO global DNS, NO hosts edit)          |
|    |                                                                    |
|    |-- [Control Plane - LIVE] ---------------------------------------+  |
|    |     tandem / tandem-ui                                          |  |
|    |       -- HTTPS POST (<= 768 B, Ed25519 signed) -->              |  |
|    |                                                                 v  |
|    |                                          [Tandem Relay]            |
|    |                                          - Account & pubkey check  |
|    |                                          - Pairing invite relay    |
|    |                                          - NO business payload     |
|    |                                                                    |
|    |-- [AI Local RPC - LIVE, opt-in] --------------------------------+  |
|    |     ~/.tandem/agent.sock (Unix Socket, NO TCP port)                |
|    |                                                                    |
|    |-- [Desktop Handoff - LIVE] -------------------------------------+  |
|    |     macOS: system Screen Sharing / Windows: system mstsc.exe (RDP) |
|    |     (Uses short hostname; system verifies target & credentials)    |
|    |                                                                    |
|    +-- [Service Domain & Data Plane - PLANNED] ----------------------+  |
|          *.tandem (Split DNS, NOT .local)                               |
|            --> Local HTTP Gateway (no root CA needed)                   |
|            --> E2EE Direct Peer Link (optional self-hosted relay)       |
|                                                                         |
+-------------------------------------------------------------------------+
```

| 系统资源 | 策略 |
| --- | --- |
| TUN / 系统代理 / 默认路由 / 全局 DNS / `hosts` | 均不修改 |
| 本机 AI RPC | 仅 `~/.tandem/agent.sock`，默认关闭，无 TCP 端口 |
| 账号服务 | `POST /account`（≤ 768 B），可挂在已有 HTTPS 反代后 |

---

## Benchmark

### 账号准入延迟（预热 5 次，串行 100 次）

| 路径 | 成功 | P50 | P95 | P99 |
| --- | ---: | ---: | ---: | ---: |
| Mac → Linux x86_64（HTTPS 经 SSH） | 100/100 | **69.67 ms** | 80.73 ms | 90.39 ms |
| Linux x86_64 → 本机（HTTPS） | 100/100 | **10.20 ms** | 13.82 ms | 25.94 ms |
| macOS ARM64 → 本机（HTTP） | 100/100 | **10.05 ms** | 11.38 ms | 11.71 ms |
| Linux ARM64 → 本机（HTTP） | 100/100 | **4.89 ms** | 5.18 ms | 5.38 ms |

控制面单次请求上限 **768 B**；流量日志实测单次上行 **372–458 B**、下行 **138–141 B**。

### 帧编解码与加解密（本地合成 1,000 帧）

`tandem-lab --bench`，320×180 RGBA 低变化率画面（不含画面生成），含增量编码、XChaCha20-Poly1305 加解密、传输与逐字节校验：

- **体积**：原始 **230.4 MB** → 增量 **463 KiB**（~**497:1**）→ 含帧头与 AEAD 标签 **519 KiB**（**0.23%**）

| 平台与路径 | P50 | P95 | P99 | FPS | 密文吞吐 |
| --- | ---: | ---: | ---: | ---: | ---: |
| macOS ARM64 内存 | **16.67 µs** | 19.42 µs | 22.63 µs | 58,672 | 30.5 MB/s |
| macOS ARM64 管道 | **28.04 µs** | 34.13 µs | 39.04 µs | 35,174 | 18.3 MB/s |
| Linux ARM64 内存 | **17.29 µs** | 21.04 µs | 29.50 µs | 55,656 | 28.9 MB/s |
| Linux ARM64 管道 | **48.33 µs** | 59.96 µs | 264.83 µs | 15,909 | 8.3 MB/s |
| Linux x86_64 内存 | **23.72 µs** | 31.50 µs | 41.30 µs | 39,826 | 20.7 MB/s |
| Linux x86_64 管道 | **50.06 µs** | 74.50 µs | 83.47 µs | 18,641 | 9.7 MB/s |

### CPU 与内存

| 指标 | 实测值 | 范围 |
| --- | ---: | --- |
| 耗时 | **0.13 s**（`0.11s user` / `0.01s sys`） | `tandem-lab --bench`（macOS） |
| 最大 RSS | **4.55 MiB** | 同上（非 GUI 常驻值） |
| 峰值 Footprint | **3.61 MiB** | 同上 |
| 控制面后台 | **无常驻进程** | 按需调用 CLI / CGI |

未测项：真实跨网转发带宽上限、GUI 常驻 CPU/内存、真实远程桌面延迟与丢包恢复、Relay 高并发压测。原始数据与复现步骤见 [benchmarks/README.md](benchmarks/README.md)。

---

## 功能状态

| 功能 | 状态 |
| --- | --- |
| 账号登记与签名核验 | 已上线 |
| 双向配对与撤销（单向邀请 10 分钟失效） | 已上线 |
| `.tandem` 域名看板、前缀重写与预览 | 已上线（DNS 与转发未接入） |
| macOS 屏幕共享交接 | 已上线 |
| Windows 远程桌面交接（`mstsc.exe`） | 实验性 |
| 流量日志（最近 128 次账号请求，无正文） | 已上线 |
| AI 操作 RPC（macOS / Linux） | 已上线（Windows 未开放） |
| macOS 自动更新（系统 `curl`，无需 `gh`） | 已上线 |
| Docker `tandem-relay` & 临时 `tandem-web` | 已上线 |
| 跨机数据中继 / Split DNS / HTTP 转发 | 未实现 |

---

## 快速上手

### 1. 登录或自建服务器

- **加入已有服务器**：登录页点「如何获取登录信息」，将本机配对卡发给管理员；收到「`https://... <服务器公钥>`」后整行粘贴登录。
- **自己部署**：用 [Docker Compose](SELF_HOSTING.md#docker-compose-部署) 启动 `ghcr.io/yee94/tandem-relay:latest`（`amd64` / `arm64`），或直接复制 [For AI 部署指令](SELF_HOSTING.md#for-ai--复制给你的-ai-助手)。
- **Web 后台**：按需[临时开启 `tandem-web`](SELF_HOSTING.md#临时开启-web-管理后台)登记或撤销设备。

### 2. 分配 `.tandem` 域名

「域名分配 → 分配域名」选择已配对设备并填写服务地址（`127.0.0.1` 指所选设备）。短名如 `magpie` 自动补全为 `magpie.tandem`，高级选项支持前缀重写与预览：

| 请求路径 | 重写规则 | 目标路径 |
| --- | --- | --- |
| `/` | 无 | `/magpie` |
| `/api/users?page=1` | `/api` → `/v1` | `/magpie/v1/users?page=1` |
| `/api/users?page=1` | `/api` → `/`，不保留查询串 | `/magpie/users` |
| `/apiv2/users` | `/api` → `/v1` | `/magpie/apiv2/users` |

```sh
build/tandem domain add Magpie "$OTHER_CARD" http://127.0.0.1:3456/magpie magpie --rewrite /api /v1
build/tandem domain list
build/tandem domain preview magpie '/api/users?page=1'
```

### 3. AI 操作

Mac 登录后开启「设置 → AI 操作」并点「复制给 AI」，发给可执行本机命令的 AI（内置 [skills/tandem/SKILL.md](skills/tandem/SKILL.md)）。macOS / Linux 也可手动运行 `tandem rpc serve`，通过 `tandem rpc call rpc.info`、`device.list` 等调用。接口仅监听 `~/.tandem/agent.sock`，关闭或退出即停止。

### 4. CLI 账号与配对命令

```sh
# 管理员
export TANDEM_SERVER_DIR="$HOME/.tandem-server"
build/tandem server init "https://auth.example.com/account"
build/tandem server add studio "$CARD_A"
build/tandem server add studio "$CARD_B"
build/tandem server list

# 客户端
build/tandem identity
build/tandem login "$URL" "$SERVER_PUBLIC_KEY"
build/tandem whoami
build/tandem check "$OTHER_CARD"
build/tandem pair "$OTHER_CARD"
build/tandem inbox
build/tandem list
build/tandem status "$OTHER_CARD"
build/tandem desktop "$OTHER_CARD"
build/tandem settings
build/tandem traffic
build/tandem traffic clear
```

---

## 构建与平台说明

### Windows x64（实验性）

解压 `Tandem-Windows-x64.zip` 运行 `Tandem\tandem-ui.exe`（保留同目录 `tandem.exe` 与 `svg`）。包未签名，身份目录为 `%LOCALAPPDATA%\.tandem`，调用系统 `curl.exe` 与 `mstsc.exe`。构建需 [Blood 0.0.26 Windows 工具链](https://github.com/anomalyco/blood/blob/v0.0.26/docs/windows-bootstrap.md)、PowerShell 7.3+ 与 vcpkg：

```powershell
pwsh -File scripts/windows.ps1 -VcpkgRoot C:\vcpkg
```

### macOS 和 Linux

需要 [Blood 0.0.26](https://github.com/anomalyco/blood/releases/tag/v0.0.26)、Clang（Linux 16+）、libsodium 和系统 `curl`（macOS 面向 Apple Silicon / macOS 27+）：

```sh
sh scripts/test.sh
sh scripts/build.sh
build/tandem demo
build/tandem-lab --bench
```

macOS 自动更新通过系统 `curl` 检查 [GitHub Releases](https://github.com/yee94/tandem/releases/latest)；首次安装或旧版升级需手动解压 ZIP。

---

## 安全边界

- 本地身份种子权限为目录 `0700`、文件 `0600`。
- 请求与响应使用 libsodium Ed25519 签名并绑定随机挑战，服务端校验时差（< 30 秒）、账号归属与双方确认；不可达时拒绝新操作。
- 服务端仅存设备名、公钥、账号与配对状态，不经手业务正文。
- 系统桌面交接仅传短主机名，未绑定 Tandem 公钥，需在系统窗口中复核目标与凭据。
- 尚未经过独立安全审计。

---

[自托管部署](SELF_HOSTING.md) · [构建与设计](DEVELOPMENT.md) · [Benchmark](benchmarks/README.md) · [AI Skill](skills/tandem/SKILL.md)

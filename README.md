# Tandem

**中文** | [English](README.en.md)

Tandem 是一款面向自有设备的轻量跨机互联工具，使用 **Blood 0.0.26** 原生开发。同一台账号服务器下的同一账号设备互相配对一次后默认互信，提供原生 macOS 液态玻璃客户端、Windows x64 客户端（实验性）、Linux 命令行、自托管账号中转（Tandem Relay）以及按需开启的 Web 管理后台（Tandem Web）。

- **极小体积**：macOS 安装包 **2.95 MiB**，Windows 包 **2.10 MiB**，Linux ARM64 包 **838 KiB**，无 Chromium、Node.js 或 Go 运行时。
- **不与现有 VPN 打架**：不建虚拟网卡（TUN）、不改系统代理、不接管默认路由、不劫持全局 DNS、不改 hosts。
- **简单配对与域名看板**：粘贴一行「地址 + 公钥」登录，支持 `.tandem` 独立域名分配与路径重写预览（转发与分域解析待接入）。
- **AI 原生操作**：设置页一键开启本机 Unix Socket RPC 并复制指令，配合 [skills/tandem/SKILL.md](skills/tandem/SKILL.md) 让 AI 直接管理设备与域名。
- **全开源 Monorepo**：客户端、CLI、Relay、Web 管理后台与基准工具同处一个仓库。

---

## 软件截图

> 登录、设备、域名、Web 后台截图使用示例数据；流量页为本机回环的真实账号请求记录。

| 登录（暗色液态玻璃） | 加入已有服务器（SVG 引导） |
| :---: | :---: |
| ![Tandem 登录界面](assets/screenshots/login-dark.png) | ![加入已有服务器引导](assets/screenshots/join-dark.png) |
| **设备列表（设置固定底部）** | **域名分配看板（`.tandem`）** |
| ![Tandem 设备列表](assets/screenshots/devices-dark.png) | ![Tandem 域名分配看板](assets/screenshots/domains-dark.png) |
| **服务地址与路径重写预览（浅色）** | **流量日志（不记录正文与密钥）** |
| ![Tandem 域名编辑与预览](assets/screenshots/domain-edit-light.png) | ![Tandem 流量日志](assets/screenshots/traffic-dark.png) |
| **设置与 AI 操作开关** | **Tandem Web 临时管理后台** |
| ![Tandem 设置与 AI 操作](assets/screenshots/settings-ai-dark.png) | ![Tandem Web 管理后台](assets/screenshots/web-admin-dark.png) |

桌面端基于 [bloodcn](https://github.com/dazacode/bloodcn) 的原生 shadcn 组件（源码与许可在 `desktop/shadcn/`）和 macOS 原生 `NSGlassEffectView`。图标与插画随包内置（`assets/app-icon.svg`、`assets/svg/`），来自自绘 SVG 与 [Lucide](https://github.com/lucide-icons/lucide/tree/89204a69c8cfa63369fdf300cd89540144ec69be/icons)，不依赖在线图片服务。

---

## 与常见方案的差异

| 维度 | Tandem | 常见组网 / 远程工具 |
| --- | --- | --- |
| 运行时与体积 | Blood 原生编译，桌面包 **2–3 MiB**，CLI **1 MiB** 级 | 常见桌面端常附带 Chromium / Electron 或完整运行时 |
| 网络侵入性 | 零接管：不建 TUN、不改代理、不改默认路由和全局 DNS | 常见方案需创建虚拟网卡或接管系统 DNS/路由 |
| 与 Clash / FlClash 共存 | 互不争夺系统网络资源，普通流量完全保持原状 | 易与已有 TUN / 分流规则冲突 |
| 信任模型 | 账号登记设备公钥，双向确认一次后默认互信，无需逐服务审批 | 常见需要复杂的 ACL 或会员体系 |
| 域名体验（规划中） | 默认 `.tandem`（避开 `.local` mDNS 冲突），HTTP 优先、免根证书 | 多依赖 IP/端口记忆或自定义 CA 证书 |
| AI 集成 | 内置单开关本机 RPC（Unix Socket）+ 一键复制指令 + 仓库 Skill | 通常需额外封装脚本或插件 |
| 服务端形态 | 无状态轻量化 Relay（单请求 ≤ 768 B），Web 后台按需临时开启 | 多为常驻重型控制面板与数据库 |
| 安全边界 | 公开标准算法（Ed25519 / XChaCha20-Poly1305）+ 透明流量日志 | 边界复杂，审计成本较高 |

---

## 包体积

以下为当前实测产物大小（无任何外部运行时依赖）：

| 产物 | 大小 | 包含内容 | 数据来源 |
| --- | ---: | --- | --- |
| `Tandem-macOS-arm64.zip` | **2.95 MiB** (3,096,361 B) | `tandem-ui`、`tandem`、`Updater.app`、SVG 与图标 | GitHub Actions CI（`5a009b1`） |
| `Tandem-Windows-x64.zip` | **2.10 MiB** (2,206,775 B) | `tandem-ui.exe`、`tandem.exe`、SVG | GitHub Actions CI（`5a009b1`） |
| `Tandem-linux-arm64.tar.gz` | **838 KiB** (857,673 B) | `tandem`、`authority.cgi`、`tandem-relay`、`tandem-lab` | 本地 ARM64 构建 |
| `Tandem-linux-x86_64.tar.gz` | **1.36 MiB** (1,421,575 B) | 同上，静态链接 `libsodium 1.0.23` | 本地 x86_64 构建 |

单文件细分（macOS ARM64 本地构建）：

| 文件 | 大小 | 说明 |
| --- | ---: | --- |
| `tandem-ui` | 2.53 MiB | 原生桌面界面 |
| `tandem` | 1.13 MiB | CLI 客户端与服务端管理工具 |
| `Tandem.icns` | 935 KiB | macOS 高清应用图标 |
| `updater` | 493 KiB | macOS 自动更新助手（不依赖 `gh`） |
| `authority.cgi` | 443 KiB | 账号核验与邀请中转 CGI |
| `tandem-lab` | 624 KiB | 本地合成帧基准工具（不打入桌面包） |

Linux ARM64 单文件：`tandem` 642 KiB、`authority.cgi` 322 KiB、`tandem-relay` 130 KiB、`tandem-lab` 578 KiB。  
Linux x86_64（静态链接 libsodium）：`tandem` 1.03 MiB、`authority.cgi` 688 KiB、`tandem-relay` 203 KiB、`tandem-lab` 956 KiB。

> 桌面包 `build/Tandem.app` 解压后约 **5.1 MB**（不含 `Updater.app`），安装包已移除实验程序与基准入口。

---

## 网络策略（ASCII 架构图）

Tandem 将**普通上网流量**、**账号控制面**和**设备数据面**彻底分离，不接管系统级网络资源：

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

系统资源边界：

| 系统资源 | Tandem 策略 | 对现有 VPN / 代理的影响 |
| --- | --- | --- |
| 虚拟网卡（TUN） | 不创建 | 无冲突 |
| 系统 HTTP / SOCKS 代理 | 不修改 | 无冲突 |
| 默认路由表 | 不修改 | 无冲突 |
| 系统全局 DNS | 不接管 | 无冲突 |
| `hosts` 文件 | 不修改 | 无冲突 |
| 本机 AI RPC | 仅 Unix Socket，默认关闭 | 不占用 TCP 端口 |
| 账号服务默认路径 | `POST /account`（≤ 768 B） | 可置于已有 HTTPS 反向代理后 |

> Tandem 使用公开标准密码算法（Ed25519、XChaCha20-Poly1305）和标准 HTTPS 传输。独立实现不等于不可识别，不提供隐藏进程或规避安全检测的能力。

---

## 性能与资源消耗

> 以下全部来自仓库 `benchmarks/` 中的实测原始文件，**明确标注测量边界，未测项不推算**。

### 1. 账号准入延迟与控制面流量

每组预热 5 次，串行测量 100 次（包含读配置、签名、启动系统 curl、TLS 握手、CGI 核验、签名回复和客户端验签）：

| 路径 | 成功 | P50 | P95 | P99 |
| --- | ---: | ---: | ---: | ---: |
| [Mac → Linux x86_64，HTTPS 经 SSH](benchmarks/macos-to-linux-x86_64-account.txt) | 100/100 | **69.67 ms** | 80.73 ms | 90.39 ms |
| [Linux x86_64 → 本机，HTTPS](benchmarks/linux-x86_64-account.txt) | 100/100 | **10.20 ms** | 13.82 ms | 25.94 ms |
| [macOS ARM64 → 本机回环 HTTP](benchmarks/macos-account.txt) | 100/100 | **10.05 ms** | 11.38 ms | 11.71 ms |
| [Linux ARM64 → 本机回环 HTTP](benchmarks/linux-account.txt) | 100/100 | **4.89 ms** | 5.18 ms | 5.38 ms |

控制面带宽极低：网关限制单次请求正文 **≤ 768 字节**。流量日志实测单次账号认证/核对请求约 **372–458 B 上行 / 138–141 B 下行**。

### 2. 桌面帧增量编码、加密与带宽压缩（本地合成实验）

`build/tandem-lab --bench` 在两种模式各预热 64 帧、测量 1,000 帧（320×180 RGBA，模拟光标和进度条变化）。计时包含增量编码、XChaCha20-Poly1305 认证加密、传递、解密、解码和逐字节校验（不含合成画面生成）：

| 指标 | 数值 | 说明 |
| --- | ---: | --- |
| 1,000 帧原始像素 | **230.4 MB** (230,400,000 B) | 230,400 B / 帧 |
| 增量编码后 | **463 KiB** (463,438 B) | 压缩比约 **497:1** |
| 加帧头与认证标签后 | **519 KiB** (519,438 B) | 仅为原始像素的 **0.23%** |

| 平台与路径 | P50 | P95 | P99 | 等效帧率 | 密文吞吐 |
| --- | ---: | ---: | ---: | ---: | ---: |
| [macOS ARM64 内存](benchmarks/macos-frame.txt) | **16.67 µs** | 19.42 µs | 22.63 µs | 58,672 FPS | 30.5 MB/s |
| macOS ARM64 本机管道 | **28.04 µs** | 34.13 µs | 39.04 µs | 35,174 FPS | 18.3 MB/s |
| [Linux ARM64 内存](benchmarks/linux-frame.txt) | **17.29 µs** | 21.04 µs | 29.50 µs | 55,656 FPS | 28.9 MB/s |
| Linux ARM64 本机管道 | **48.33 µs** | 59.96 µs | 264.83 µs | 15,909 FPS | 8.3 MB/s |
| [Linux x86_64 内存](benchmarks/linux-x86_64-frame.txt) | **23.72 µs** | 31.50 µs | 41.30 µs | 39,826 FPS | 20.7 MB/s |
| Linux x86_64 本机管道 | **50.06 µs** | 74.50 µs | 83.47 µs | 18,641 FPS | 9.7 MB/s |

> 上述压缩率与吞吐仅针对**低变化率合成画面**。视频播放、大面积滚动等像素剧烈变化场景会显著增加带宽与 CPU 开销。

### 3. CPU 与内存消耗

| 指标 | 实测值 | 边界说明 |
| --- | ---: | --- |
| 基准进程总耗时 | **0.13 s** (`0.11s user` / `0.01s sys`) | macOS `/usr/bin/time -l build/tandem-lab --bench` |
| 最大常驻内存（RSS） | **4.55 MiB** (4,767,744 B) | [原始采样](benchmarks/macos-memory.txt)，非 GUI 常驻值 |
| 峰值内存 Footprint | **3.61 MiB** (3,785,064 B) | 同上 |
| 控制面后台占用 | **无常驻守护进程** | 操作时按需调用 CLI / CGI，平时不轮询 |

### 4. 当前尚未测量的性能项

以下能力当前版本尚未实现或未完成压测，**不对实际跨网带宽上限或桌面 CPU 占用做猜测**：

- 真实跨网数据中继与 HTTP 转发吞吐量（能跑满多少 Mbps/Gbps）
- macOS / Windows GUI 长时间常驻的 CPU 与内存曲线
- 两台真实设备从点击到远程桌面首帧、操作延迟与弱网丢包恢复
- Relay 多用户高并发压测

详细测试环境与复现方法见 [benchmarks/README.md](benchmarks/README.md)。

---

## 当前版本能力与边界

| 功能 | 状态 | 说明 |
| --- | --- | --- |
| 账号登记与签名核验 | 已上线 | 管理员登记公钥并绑定账号，客户端粘贴一行「HTTPS 地址 + 公钥」登录 |
| 双向配对与撤销 | 已上线 | 服务器中转邀请，核对短码后确认；单向邀请 10 分钟失效，双方或管理员均可撤销 |
| 域名分配看板 | 已上线 | 支持 HTTP/HTTPS 服务地址、基础路径、路径前缀重写、查询参数开关与实时预览；暂未接入 DNS 与实际转发 |
| Mac 屏幕共享 | 已上线 | 核验账号与双向配对后，将短主机名交给 macOS「屏幕共享」，由系统完成认证与结束会话 |
| Windows 远程桌面 | 实验性 | 核验后以短主机名调用 `mstsc.exe`；需系统启用 RDP 并自行核对证书与凭据 |
| 流量日志 | 已上线 | 记录最近 128 次账号服务请求的路径、大小、耗时与速率；不含正文、地址、账号或密钥 |
| AI 操作 RPC | 已上线（macOS / Linux） | 设置页单开关启用 `~/.tandem/agent.sock`，支持查询/配对设备与域名管理；Windows 暂未开放 |
| macOS 自动更新 | 已上线 | 使用系统 `curl` 匿名检查 GitHub 正式版，SHA-256 + 签名校验后原子替换 |
| 自托管 Relay & Web 后台 | 已上线 | Docker Compose 部署 `tandem-relay`，`tandem-web` 通过 profile 按需临时开启 |
| 跨机数据中继 / Split DNS / HTTP 转发 | 未实现 | 后续架构目标，当前不包含真实跨网流量转发 |

---

## 快速上手

### 1. 登录或自建服务器

- **加入已有服务器**：打开 Tandem 登录页，点「如何获取登录信息」，复制本机配对卡发给管理员。收到一行「`https://... <服务器公钥>`」后粘贴并核对指纹登录。
- **自己部署**：使用 [Docker Compose 部署 Tandem Relay](SELF_HOSTING.md#docker-compose-部署)（镜像 `ghcr.io/yee94/tandem-relay:latest`，支持 `amd64` / `arm64`），也可直接复制 [For AI 部署指令](SELF_HOSTING.md#for-ai--复制给你的-ai-助手) 交给 AI 助手。
- **Web 管理后台**：管理员可[临时开启 Tandem Web 容器](SELF_HOSTING.md#临时开启-web-管理后台)在浏览器中登记或撤销设备，平时无需常驻。

### 2. 给服务分配 `.tandem` 域名

登录后打开「域名分配 → 分配域名」，选择已配对设备并填写服务地址（支持 HTTP/HTTPS、端口和基础路径，`127.0.0.1` 指所选设备）。短名如 `magpie` 自动补全为 `magpie.tandem`，展开「高级选项」可配置前缀重写与预览：

| 请求路径 | 重写规则 | 目标路径 |
| --- | --- | --- |
| `/` | 无 | `/magpie` |
| `/api/users?page=1` | `/api` → `/v1` | `/magpie/v1/users?page=1` |
| `/api/users?page=1` | `/api` → `/`，取消保留查询参数 | `/magpie/users` |
| `/apiv2/users` | `/api` → `/v1` | `/magpie/apiv2/users` |

CLI 对应命令：

```sh
build/tandem domain add Magpie "$OTHER_CARD" http://127.0.0.1:3456/magpie magpie --rewrite /api /v1
build/tandem domain list
build/tandem domain preview magpie '/api/users?page=1'
```

### 3. 让 AI 配置 Tandem

在 Mac 上登录后打开「设置 → AI 操作」，打开开关并点击「复制给 AI」，将说明连同需求发给能在本机执行命令的 AI（仓库已内置 [Tandem Skill](skills/tandem/SKILL.md)，无需另行安装）。

示例指令：
- 「查看 Tandem 里已记录的设备」
- 「给 Dev-Linux 的 `http://127.0.0.1:3456/magpie` 分配 `magpie.tandem`，把 `/api` 改写成 `/v1`，预览 `/api/users?page=1`」

macOS 和 Linux 也可手动运行 `tandem rpc serve`，在另一终端调用 `tandem rpc call rpc.info` 或 `tandem rpc call device.list`。开关默认关闭，关闭或退出应用即停止接口，仅监听 `~/.tandem/agent.sock`，不监听 TCP 端口，也不提供登录、管理员操作、命令执行或启动远程桌面。

### 4. CLI 账号与配对命令

```sh
# 管理员（独立账号下运行，与 CGI 共享 TANDEM_SERVER_DIR）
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

在 Windows 10/11 上完整解压 `Tandem-Windows-x64.zip`，运行 `Tandem\tandem-ui.exe`（保留同目录 `tandem.exe` 和 `svg`）。包未签名，设备身份保存在 `%LOCALAPPDATA%\.tandem`，升级时请保留该目录。客户端调用系统 `curl.exe` 和 `mstsc.exe`。

自行构建需要 [Blood 0.0.26 Windows 工具链](https://github.com/anomalyco/blood/blob/v0.0.26/docs/windows-bootstrap.md)、PowerShell 7.3+ 和 vcpkg：

```powershell
pwsh -File scripts/windows.ps1 -VcpkgRoot C:\vcpkg
```

### macOS 和 Linux

安装 [Blood 0.0.26](https://github.com/anomalyco/blood/releases/tag/v0.0.26)、Clang、libsodium 和系统 curl（macOS 面向 Apple Silicon、macOS 27 及以上，使用 Homebrew `/opt/homebrew/lib/libsodium.a`；Linux 需要 Clang 16+ 和 libsodium 开发包）：

```sh
sh scripts/test.sh
sh scripts/build.sh
build/tandem demo
build/tandem-lab --bench
```

macOS 自动更新使用系统 `curl` 匿名访问 [GitHub 正式版](https://github.com/yee94/tandem/releases/latest)，无网络时自动检查会安静退出。首次安装或从旧版升级需手动下载 ZIP 解压到可写目录。

---

## 安全边界

- 设备身份种子保存在本地私有文件（目录 `0700`，文件 `0600`），无法抵御已控制当前系统用户或管理员账户的程序。
- 通信采用 libsodium 的 Ed25519 签名，响应绑定原请求与随机挑战；服务端核对时间（需同步，时差 < 30 秒）、身份、账号归属和双方意愿，不可达时拒绝新操作。
- 服务端仅保存设备名、公钥、账号和配对关系，不经手桌面画面或业务数据。
- 系统桌面交接使用短主机名，未绑定 Tandem 公钥，必须在系统弹窗中再次确认目标与凭据。
- 合成帧基准使用 XChaCha20-Poly1305 与临时密钥，不代表真实跨机桌面已实现端到端加密。
- 项目使用早期 Blood 工具链，尚未经过独立安全审计。

---

[自托管部署与 AI 指令](SELF_HOSTING.md) · [构建结构与设计边界](DEVELOPMENT.md) · [基准测试与原始数据](benchmarks/README.md) · [AI Skill](skills/tandem/SKILL.md)

# Tandem

**中文** | [English](README.en.md)

**Tandem** 是基于 Blood 的轻量 Tailscale，将不同网络下的机器高效地连成可直接访问的节点（远程桌面、端口与服务），不改动系统网络，不影响现有的 Clash、FlClash 或 VPN。安装包：macOS **3.09 MiB**、Windows **2.15 MiB**、Linux ARM64 **838 KiB**。

![Tandem 域名分配看板](assets/screenshots/domains-light.png)

- **自研 TDP2 协议**：局域网 TCP 优先、IPv6 TCP 直连、可选 UDP 直连、TCP 中继自动回退；单会话复用 64 条并发流，切路不掉线。
- **零网络侵入**：不建 TUN、不改系统代理、不接管默认路由、不劫持全局 DNS、不改 `hosts`，与 Clash / FlClash 直接共存。
- **零运行时依赖**：Blood 0.0.26 原生编译，无 Electron、Node.js 或 Go 运行时。
- **AI 原生 + 实时速率**：设置页单开关启用本机 Unix Socket RPC（内置 Skill）；macOS 菜单栏常驻上下行速率。

---

## 软件截图

| 登录 | 设备列表（自动发现） |
| :---: | :---: |
| ![Tandem 登录界面](assets/screenshots/login-light.png) | ![Tandem 设备列表](assets/screenshots/devices-light.png) |
| **设备连接与桌面 / 端口转发** | **域名编辑与路径重写预览** |
| ![Tandem 设备连接弹窗](assets/screenshots/links-light.png) | ![Tandem 域名编辑与预览](assets/screenshots/domain-edit-light.png) |
| **流量日志（本机时区 / 四路径筛选）** | **设置（速率 / AI / UDP 开关）** |
| ![Tandem 流量日志](assets/screenshots/traffic-light.png) | ![Tandem 设置页面](assets/screenshots/settings-light.png) |

<p align="center"><img src="assets/screenshots/menubar-rates.png" width="520" alt="macOS 菜单栏实时速率图标（深浅模式）"></p>

> 以上均为 macOS 亮色模式实拍（示例数据）。桌面端基于 [bloodcn](https://github.com/dazacode/bloodcn) 组件（`desktop/shadcn/`）和 macOS `NSGlassEffectView`，图标随包内置（部分来自 [Lucide](https://github.com/lucide-icons/lucide/tree/89204a69c8cfa63369fdf300cd89540144ec69be/icons)）。

---

## 网络策略与 TDP2 协议

普通上网继续走系统原有的代理或 VPN，Tandem 只处理自己的请求，两路互不干扰。

```text
Existing network
  Browser / Apps  --->  System DNS & Proxy  --->  Clash / FlClash / VPN  --->  Internet

Tandem
  Login / Pair    --->  HTTPS /account (sealed box)  --->  Relay server
  TCP / Desktop   --->  TDP2 encrypted link          --->  LAN TCP > IPv6 TCP > UDP direct > TCP relay
  AI control      --->  ~/.tandem/agent.sock
  *.tandem        --->  Local HTTP gateway           --->  Peer device (planned)
```

自研应用层传输协议 **TDP2**（源码公开，细节见 [transport/README.md](transport/README.md)）：

| 维度 | 设计 |
| --- | --- |
| 加密与绑定 | `TDL1` 记录头（16 B，作 AAD）+ `XChaCha20-Poly1305`（随机 24 B nonce）；握手用临时 `X25519` + `Ed25519` 双向签名绑定账号、服务器公钥、端口与双方临时密钥 |
| 自动选路 | 优先局域网 TCP 直连（RFC 1918 + 三步加密挑战）→ IPv6 TCP 直连 → 可选 UDP 直连（`TDO2` 44 B 映射查询，支持 IPv6）→ 回退加密 TCP 中继；局域网恢复后自动切回 |
| 可选纯 TCP | 桌面端「设置 → 允许 UDP 直连」默认开启；任一端传 `--no-udp` 或使用 [compose.tcp.yaml](relay/compose.tcp.yaml) 即可跳过 UDP，保留局域网直连、IPv6 直连与中继 |
| 复用与窗口 | 单会话最多 **64 条**并发 TCP 流；**128 条**接收窗口与累计 ACK；UDP 数据报 ≤ 1,200 B（载荷 1,135 B），TCP 记录 ≤ 64 KiB（载荷 65,471 B） |
| 切路不断连 | 确认超时或链路中断时，按原序把未确认密文重发到 TCP 中继，保留已有本机连接 |
| 零侵入与配对联动 | 不碰 TUN / 代理 / 路由 / 全局 DNS / `hosts`；每 15 s 复核配对状态，撤销即断开 |

---

## 核心差异

| 维度 | Tandem | 常见方案 |
| --- | --- | --- |
| 体积与运行时 | Blood 原生编译，桌面包 **2–3 MiB** | 常附带 Chromium / 完整运行时 |
| 网络共存 | 零系统接管，与 Clash / FlClash / VPN 直接共存 | 常建虚拟网卡或接管 DNS，易冲突 |
| 协议与路径 | 自研 TDP2，LAN TCP → IPv6 TCP → 可选 UDP → TCP 中继自动切换 | 多依赖单一固定通道或重型协议栈 |
| 账号与信任 | 一次开户、多设备自动发现、配对一次即互信 | 常需复杂 ACL 或会员体系 |
| 服务域名（规划） | 默认 `.tandem`（避开 `.local`），HTTP 优先免根证书 | 多依赖 IP:端口或自建 CA |
| 运维与 AI | 轻量 Relay + 按需 Web 后台；内置 Unix Socket RPC 与 Skill | 常驻重型控制面，需额外封装 |

---

## 包体积

| 产物 | 大小 | 内容 | 来源 |
| --- | ---: | --- | --- |
| `Tandem-macOS-arm64.zip` | **3.09 MiB** | `tandem-ui`、`tandem`、`Updater.app`、图标与 SVG | 0.2.0 本地构建 |
| `Tandem-Windows-x64.zip` | **2.15 MiB** | `tandem-ui.exe`、`tandem.exe`、SVG | CI（`0dc76eb`） |
| `Tandem-linux-arm64.tar.gz` | **838 KiB** | `tandem`、`authority.cgi`、`tandem-relay`、`tandem-lab` | 0.1 本地构建 |
| `Tandem-linux-x86_64.tar.gz` | **1.36 MiB** | 同上，静态链接 `libsodium 1.0.23` | 0.1 本地构建 |

单文件大小：macOS ARM64（0.2.0）`tandem-ui` **2.63 MiB**、`tandem` **1.34 MiB**、`updater` **493 KiB**、`authority.cgi` **478 KiB**、`Tandem.icns` **935 KiB**；Linux ARM64（0.1）`tandem` **642 KiB**、`authority.cgi` **322 KiB**、`tandem-relay` **130 KiB**。

---

## Benchmark

### 加密记录转发与 Relay（macOS ARM64，64 KiB 记录）

经本机匿名管道往返真实 `build/tandem-relay`，端侧完成 XChaCha20-Poly1305 加解密与逐包校验，CPU 为单核占比：

| 场景 | 速率 | 端侧 CPU | Relay CPU | 合计 CPU | 端侧 / Relay RSS |
| --- | ---: | ---: | ---: | ---: | ---: |
| 串行限速（5 s） | **20.00 MiB/s** | 6.52% | **0.33%** | **6.85%** | 1.91 / 1.73 MiB |
| 并行限速（5 s） | **20.00 MiB/s** | 6.55% | **0.35%** | **6.90%** | 1.94 / 1.72 MiB |
| 串行不限速（中位数） | **311.98 MiB/s** | 96.24% | 3.47% | 99.70% | 1.89 / 1.73 MiB |
| 并行不限速（中位数） | **649.72 MiB/s** | 197.95% | 9.71% | 207.67% | 1.92 / 1.73 MiB |

### 账号准入延迟（预热 5 次，串行 100 次）

| 路径 | 成功 | P50 | P95 | P99 |
| --- | ---: | ---: | ---: | ---: |
| Mac → Linux x86_64（HTTPS 经 SSH） | 100/100 | **69.67 ms** | 80.73 ms | 90.39 ms |
| Linux x86_64 → 本机（HTTPS） | 100/100 | **10.20 ms** | 13.82 ms | 25.94 ms |
| macOS ARM64 → 本机（HTTP） | 100/100 | **10.05 ms** | 11.38 ms | 11.71 ms |
| Linux ARM64 → 本机（HTTP） | 100/100 | **4.89 ms** | 5.18 ms | 5.38 ms |

控制面单次请求上限 **768 B**（实测上行 372–458 B / 下行 138–141 B），平时无常驻守护进程。早期本地合成桌面帧实验（320×180 RGBA、RSS 4.55 MiB、与真实远程桌面无关）及全部原始数据与复现脚本见 [benchmarks/README.md](benchmarks/README.md)。

> 未测项：真实跨网 TCP/UDP 转发吞吐、GUI 常驻 CPU/内存、真实远程桌面首帧与延迟、Relay 多客户端高并发。

---

## 功能状态

| 功能 | 状态 |
| --- | --- |
| 一次开户、自动发现、双向配对与撤销（sealed box 加密） | 已上线 |
| [设备间传输（TDP2）](SELF_HOSTING.md#设备间传输)：局域网 TCP / IPv6 TCP / 可选 UDP 打洞 / TCP 中继 / 64 流复用 | 实验性（macOS / Linux / Windows） |
| 远程桌面：通过加密通道打开本机回环，交给系统屏幕共享 / RDP | 实验性（Windows 未做真机验收） |
| 流量日志（本机时区，区分局域网直连 / IPv6 直连 / UDP 直连 / 中继 / 失败，无正文） | 已上线 |
| macOS 菜单栏实时速率与已配对服务入口 | 已上线 |
| AI 操作 RPC（单开关 `~/.tandem/agent.sock` + 内置 Skill） | 已上线（macOS / Linux） |
| macOS 自动更新（系统 `curl`，无需 `gh`） | 已上线 |
| Docker `tandem-relay` & 按需开启 `tandem-web` | 已上线 |
| `.tandem` 域名看板、前缀重写与预览 | 已上线（DNS 与转发待接入） |
| Split DNS / 按域名转发 HTTP | 规划中 |

---

## 快速上手

### 1. 登录或自建服务器

- **试用节点**：登录页或设置中点「试用节点」，或直接[申请个人账号](https://tandem.useyuri.top/)（浏览器生成密钥，只提交公钥与签名）。保存好完整登录信息，在每台设备上复用。
- **已有服务器**：管理员开户一次，把完整登录信息通过加密渠道交付；设备登录后自动发现同账号设备，核对指纹即可配对。
- **自己部署**：用 [Docker Compose](SELF_HOSTING.md#docker-compose-部署) 部署 `ghcr.io/yee94/tandem-relay:latest`（`amd64` / `arm64`），启用设备间传输加 `--profile transport up -d relay link`（发布 `8082/TCP` 与 `8082/UDP`，纯 TCP 模式叠加 `compose.tcp.yaml`）；也可用 [For AI 部署指令](SELF_HOSTING.md#for-ai--复制给你的-ai-助手)。
- **Web 后台**：按需[临时开启 `tandem-web`](SELF_HOSTING.md#临时开启-web-管理后台)创建账号、重置密钥或撤销设备。

### 2. 设备间连接与端口转发

桌面端在「设备 → 连接」选定已配对设备，即可一键共享/打开对方桌面（macOS 5900 / Windows 3389）或转发任意本机 TCP 端口。CLI 示例：

```sh
# 协调与中继服务（加 --no-udp 仅监听 TCP）
tandem link serve 0.0.0.0:8082

# B 共享本机 3000 端口给 A
tandem link share "$CARD_A" 3000

# A 通过 http://127.0.0.1:13000 访问 B（任一端加 --no-udp 可跳过 UDP）
tandem link connect "$CARD_B" 3000 13000
```

### 3. 域名看板与 AI 操作

- **`.tandem` 域名**：在「域名分配 → 分配域名」选择设备并填服务地址（如 `http://127.0.0.1:3456/magpie`），短名 `magpie` 自动补全为 `magpie.tandem`，支持前缀重写与路径预览：
  ```sh
  build/tandem domain add Magpie "$OTHER_CARD" http://127.0.0.1:3456/magpie magpie --rewrite /api /v1
  build/tandem domain preview magpie '/api/users?page=1'
  ```
- **AI 操作**：Mac 登录后开启「设置 → AI 操作」并点「复制给 AI」，发给可执行本机命令的 AI（内置 [skills/tandem/SKILL.md](skills/tandem/SKILL.md)）。macOS / Linux 也可手动运行 `tandem rpc serve`，仅监听 `~/.tandem/agent.sock`，关闭即停。

### 4. CLI 账号与配对命令

```sh
# 管理员
export TANDEM_SERVER_DIR="$HOME/.tandem-server"
build/tandem server init "https://auth.example.com/account"
build/tandem server create studio https://auth.example.com/account
build/tandem server list

# 客户端
build/tandem identity
build/tandem login < "$PRIVATE_LOGIN_FILE"  # 登录信息含密钥，只走标准输入
build/tandem whoami
build/tandem discover
build/tandem check "$OTHER_CARD"
build/tandem pair "$OTHER_CARD"
build/tandem inbox
build/tandem list
build/tandem status "$OTHER_CARD"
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
```

macOS 自动更新通过系统 `curl` 检查 [GitHub Releases](https://github.com/yee94/tandem/releases/latest)；首次安装或旧版升级需手动解压 ZIP。

---

## 安全边界

- 本地身份种子权限为目录 `0700`、文件 `0600`。
- 客户端与 Relay 间除 HTTPS 外，请求和回复全部使用 libsodium sealed box 加密、Ed25519 签名并绑定随机挑战；拒绝旧明文协议，请同步升级客户端与服务端。远程 Web 管理请走 SSH 隧道。
- TDP2 端到端使用临时 X25519 协商与 XChaCha20-Poly1305 加密，会话签名绑定账号、服务器公钥、端口与双方临时密钥；中继只转发密文，看不到业务内容（可见设备、端口与流量时序）。
- 仅监听本机回环的业务端口仍可能被同机其他进程访问，请保留业务服务自身认证。
- 尚未经过独立安全审计。

---

[自托管部署](SELF_HOSTING.md) · [TDP2 协议说明](transport/README.md) · [构建与设计](DEVELOPMENT.md) · [Benchmark](benchmarks/README.md) · [AI Skill](skills/tandem/SKILL.md)

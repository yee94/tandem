# Tandem

**中文** | [English](README.en.md)

**Tandem** 是用 Blood 编写的跨网络设备互联工具，支持远程桌面和 TCP 服务访问，保留现有的系统代理和默认路由。

![Mac mini 和 MacBook 共用三条域名映射。ai.tandem 和 lab.tandem 分别通往两台设备上的 Magpie，logs.tandem 通往 Runmark。](assets/tandem-routing.webp)

**域名只需分配一次。** 在 Mac mini 上配置好 `logs.tandem`，换到同账号的 MacBook，打开同一个地址就能访问同一个 Runmark 服务。

- **自研 TDP2 协议**：内网 TCP 优先、IPv6 TCP 直连、可选 UDP 直连、TCP 中继自动回退；单会话复用 64 条并发流，切路不掉线。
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
  Login / Discover --->  HTTPS /account (sealed box)  --->  Relay server
  TCP / Desktop   --->  TDP2 encrypted link          --->  Direct IPv4 TCP > IPv6 TCP > UDP direct > TCP relay
  AI control      --->  ~/.tandem/agent.sock
  dev.tandem      --->  System resolver + loopback  --->  Peer TCP service
                  --->  Local SOCKS5 gateway         --->  Peer TCP service
```

自研应用层传输协议 **TDP2**（源码公开，细节见 [transport/README.md](transport/README.md)）：

| 维度 | 设计 |
| --- | --- |
| 加密与绑定 | `TDL1` 记录头（16 B，作 AAD）+ `XChaCha20-Poly1305`（随机 24 B nonce）；握手用临时 `X25519` + `Ed25519` 双向签名绑定账号、服务器公钥、会话范围与双方临时密钥 |
| 自动选路 | 内网直连（IPv4 TCP，支持企业内网和 VPN）→ IPv6 TCP 直连 → 可选 UDP 直连（`TDO2` 44 B 映射查询，支持 IPv6）→ 回退加密 TCP 中继；内网恢复后自动切回 |
| UDP 直连 | Linux 客户端和协调服务默认关闭，追加 `--udp` 开启。macOS 和 Windows 默认开启。任一端使用 `--no-udp` 即可跳过 UDP，保留内网直连、IPv6 直连与中继 |
| 复用与窗口 | 单会话最多 **64 条**并发 TCP 流；**128 条**接收窗口与累计 ACK；UDP 数据报 ≤ 1,200 B（载荷 1,135 B），TCP 记录 ≤ 64 KiB（载荷 65,471 B） |
| 切路不断连 | 确认超时或链路中断时，按原序把未确认密文重发到 TCP 中继，保留已有本机连接 |
| 访问与撤销 | 不碰 TUN / 代理 / 路由 / 全局 DNS / `hosts`；每 15 s 复核账号归属，撤销后在复核时断开 |

---

## 核心差异

| 维度 | Tandem | 常见方案 |
| --- | --- | --- |
| 体积与运行时 | Blood 原生编译，桌面包 **2–3 MiB** | 常附带 Chromium / 完整运行时 |
| 网络共存 | 零系统接管，与 Clash / FlClash / VPN 直接共存 | 常建虚拟网卡或接管 DNS，易冲突 |
| 协议与路径 | 自研 TDP2，Direct IPv4 TCP → IPv6 TCP → 可选 UDP → TCP 中继自动切换 | 多依赖单一固定通道或重型协议栈 |
| 账号与信任 | 一次开户、多设备自动发现并授权 | 常需复杂 ACL 或会员体系 |
| 设备域名 | 默认 `主机名.tandem`，按端口访问 TCP 服务 | 多依赖 IP:端口或自建 CA |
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

常规账号请求上限 **768 B**（实测上行 372–458 B / 下行 138–141 B），加密域名配置上传上限 **2 MiB**。桌面端登录后会运行设备访问进程。早期本地合成桌面帧实验（320×180 RGBA、RSS 4.55 MiB、与真实远程桌面无关）及全部原始数据与复现脚本见 [benchmarks/README.md](benchmarks/README.md)。

> 未测项：真实跨网 TCP/UDP 转发吞吐、GUI 常驻 CPU/内存、真实远程桌面首帧与延迟、Relay 多客户端高并发。

---

## 功能状态

| 功能 | 状态 |
| --- | --- |
| 一次开户、自动发现、自动授权与撤销（sealed box 加密） | 已上线 |
| [设备间传输（TDP2）](SELF_HOSTING.md#设备间传输)：内网 TCP / IPv6 TCP / 可选 UDP 打洞 / TCP 中继 / 64 流复用 | 实验性（macOS / Linux / Windows） |
| 远程桌面：在设备列表点「连接桌面」。Mac 之间自动启用隐私遮罩，Windows 使用系统 RDP | 实验性（Windows 未做真机验收） |
| 流量日志（本机时区，区分内网直连 / IPv6 直连 / UDP 直连 / 中继 / 失败，无正文） | 已上线 |
| macOS 菜单栏实时速率与同账号服务入口 | 已上线 |
| AI 操作 RPC（单开关 `~/.tandem/agent.sock` + 内置 Skill） | 已上线（macOS / Linux） |
| macOS 自动更新（系统 `curl`，无需 `gh`） | 已上线 |
| Docker `tandem-relay` & 按需开启 `tandem-web` | 已上线 |
| `.tandem` 域名看板、前缀重写与预览 | 设备域名可访问，自定义路径仅预览 |
| 系统名称解析 / 自定义服务路径转发 | macOS、Linux（glibc）、Windows 可启用系统解析，路径重写仅支持预览 |

---

## 快速上手

### 1. 登录或自建服务器

- **试用节点**：在登录页点「试用节点」，或直接[申请个人账号](https://tandem.useyuri.top/)（浏览器生成密钥，只提交公钥与签名）。新版节点支持开户、设备发现和加密域名同步。跨机访问需要在支持 TDP2 的自部署节点开户。
- **已有服务器**：管理员开户一次，把完整登录信息通过加密渠道交付；设备登录后自动发现同账号设备。
- 用 [Docker Compose](SELF_HOSTING.md#docker-compose-部署) 自行部署 `ghcr.io/yee94/tandem-relay:latest`（`amd64` / `arm64`），启用设备间传输加 `--profile transport up -d relay link`。默认发布 `8082/TCP`，叠加 [compose.udp.yaml](relay/compose.udp.yaml) 开启 UDP 并发布 `8082/UDP`。也可用 [For AI 部署指令](SELF_HOSTING.md#for-ai--复制给你的-ai-助手)。
- **Web 后台**：按需[临时开启 `tandem-web`](SELF_HOSTING.md#临时开启-web-管理后台)创建账号、重置密钥或撤销设备。

### 2. 设备间连接与端口转发

同账号设备自动获得 `主机名.tandem`。桌面端登录后自动运行设备访问服务，Linux CLI 运行 `tandem link up`。同账号的其他设备可访问本机 `127.0.0.1` 上所有 TCP 服务，请保留服务自身的登录验证。需要新版客户端、账号服务和 TDP2 协调服务。

在「设备 → 访问」复制完整的 HTTP 链接，Mac 还可用默认浏览器打开该链接。设备图标右下角的绿点表示在线，灰点表示离线，空心点表示状态尚未确认。自定义端口、HTTPS 和本地 TCP 映射在「设置 → TCP 端口转发」中设置。本地访问端口留空时自动分配。

在签名版 macOS 或 Windows 客户端的「设备」页点击「授权系统解析」。Linux（glibc + systemd）和 Windows 也可以运行 `tandem network install`。首次安装需要管理员授权，日常使用普通账号运行 `tandem link up` 或登录桌面端即可。

用普通浏览器打开 `http://dev.tandem:3000/`，或在终端运行 `ssh dev.tandem`，前提是对端已开启对应服务。Tandem 只解析已分配的完整域名，不更改默认路由或全局代理。运行 `tandem domain root team.test` 会同时修改同账号设备域名和已有别名的后缀。

根域名、服务别名、目标设备、地址和重写规则在同账号设备间端到端加密同步。新版只读取账号配置，旧版本机域名需重新分配。详见[升级和密钥重置](SELF_HOSTING.md#设备域名与访问)。

未启用系统解析时，可使用 SOCKS5 或本地端口映射。

```sh
tandem domain machines
curl --noproxy '' --proxy socks5h://127.0.0.1:17890 http://dev.tandem:3000/
# 不支持 SOCKS5 的客户端可改用下面的命令，使用期间保持进程运行
tandem link access dev.tandem 3000 13000
```

映射建立后连接 `127.0.0.1:13000`。`ready` 只表示同账号授权有效，连通性以目标服务的响应为准。详见[设备域名与访问](SELF_HOSTING.md#设备域名与访问)。

### 3. 域名看板与 AI 操作

![Tandem 域名分配看板](assets/screenshots/domains-light.png)

- **服务别名**。在「域名分配 → 分配域名」选择设备，填写短名和端口即可用别名的 80 端口访问服务。HTTPS 回环地址使用 443，证书由目标服务提供。别名由用户创建。带路径、重写规则或非回环地址的配置仅支持预览。
  ```sh
  build/tandem domain add Magpie "$OTHER_CARD" http://127.0.0.1:3456/magpie magpie --rewrite /api /v1
  build/tandem domain preview magpie '/api/users?page=1'
  ```
- **AI 操作**：Mac 登录后开启「设置 → AI 操作」并点「复制给 AI」，发给可执行本机命令的 AI（[操作指南 skills/tandem/SKILL.md](skills/tandem/SKILL.md)）。macOS / Linux 也可手动运行 `tandem rpc serve`，仅监听 `~/.tandem/agent.sock`，关闭即停。

### 4. CLI 账号与设备命令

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
build/tandem list
# 将 OTHER_CARD 设为列表中目标设备的完整标识。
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
- TDP2 端到端使用临时 X25519 协商与 XChaCha20-Poly1305 加密，会话签名绑定账号、服务器公钥、会话范围与双方临时密钥；中继只转发密文，看不到业务内容（可见设备、会话范围与流量时序）。
- 仅监听本机回环的业务端口仍可能被同机其他进程访问，请保留业务服务自身认证。
- 尚未经过独立安全审计。

---

[自托管部署](SELF_HOSTING.md) · [TDP2 协议说明](transport/README.md) · [构建与设计](DEVELOPMENT.md) · [Benchmark](benchmarks/README.md) · [AI Skill](skills/tandem/SKILL.md)

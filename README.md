# Tandem

**中文** | [English](README.en.md)

**Tandem** 是基于 Blood 的轻量 Tailscale，把不同网络下的机器连成可直接访问的节点。**用 `设备名.tandem` 打开远程桌面、访问对方本机端口与服务**，普通上网继续使用现有的代理或 VPN。安装包：macOS **3.53 MiB**、Windows **2.42 MiB**、Linux x86_64 **994 KiB**。

![多台设备共用同一组自定义域名，将 ai.tandem、lab.tandem 和 logs.tandem 分别指向不同设备上的服务](assets/tandem-routing.webp)

- **域名一次配置，全设备同步**：同账号设备自动获得 `主机名.tandem`，域名别名与根后缀在设备间端到端加密同步，换台电脑打开同一个地址即可访问。
- **自研 TDP2 加密传输**：内网 IPv4 TCP → IPv6 TCP → 可选 UDP 直连 → TCP 中继自动回退；单会话复用 64 条并发流，切路不掉线。
- **保留现有网络设置**：不建 TUN，不接管默认路由，不修改全局 DNS、`hosts` 或代理服务器地址。
- **零运行时依赖**：Blood 0.0.26 原生编译，无 Electron、Node.js 或 Go 运行时；内置 AI 操作 RPC 与 macOS 菜单栏速率。

---

## 软件截图

![Tandem 域名分配看板](assets/screenshots/domains-light.png)

| 登录 | 设备列表（自动发现） |
| :---: | :---: |
| ![Tandem 登录界面](assets/screenshots/login-light.png) | ![Tandem 设备列表](assets/screenshots/devices-light.png) |
| **流量日志（本机时区 / 四路径筛选）** | **域名编辑与路径重写预览** |
| ![Tandem 流量日志](assets/screenshots/traffic-light.png) | ![Tandem 域名编辑与预览](assets/screenshots/domain-edit-light.png) |

<p align="center"><img src="assets/screenshots/menubar-rates.png" width="520" alt="macOS 菜单栏实时速率图标（深浅模式）"></p>

> 以上均为 macOS 亮色模式实拍（示例数据）。桌面端基于 [bloodcn](https://github.com/dazacode/bloodcn) 组件（`desktop/shadcn/`）和 macOS `NSGlassEffectView`，图标随包内置（部分来自 [Lucide](https://github.com/lucide-icons/lucide/tree/89204a69c8cfa63369fdf300cd89540144ec69be/icons)）。

---

## 网络策略与 TDP2 协议

macOS 开启系统解析后，如果 Clash、FlClash 等应用把系统代理指向本机，Tandem 会将当前设备和服务的完整域名加入系统代理例外。切换根域名、删除服务或退出时，Tandem 会移除自己添加的旧条目。无需编辑 Clash 配置。旧版网络助手遇到冲突时，在「设备」页点「修复本机代理冲突」并确认系统授权即可升级。自动修复不适用于 PAC、远程代理或浏览器单独配置的代理。

```text
Existing network
  Browser / Apps  --->  System DNS & Proxy  --->  Clash / FlClash / VPN  --->  Internet

Tandem
  Login / Sync    --->  HTTPS /account (sealed box)  --->  Relay server
  TCP / Desktop   --->  TDP2 encrypted link          --->  Direct IPv4 TCP > IPv6 TCP > UDP direct > TCP relay
  AI control      --->  ~/.tandem/agent.sock
  dev.tandem      --->  System resolver + loopback   --->  Peer TCP service
                  --->  Local SOCKS5 (127.0.0.1:17890)
```

自研应用层传输协议 **TDP2**（源码公开，细节见 [transport/README.md](transport/README.md)）：

| 维度 | 设计 |
| --- | --- |
| 加密与绑定 | `TDL1` 记录头（16 B，作 AAD）+ `XChaCha20-Poly1305`（随机 24 B nonce）；临时 `X25519` + `Ed25519` 双向签名绑定账号、服务器公钥、会话范围与双方临时密钥 |
| 自动选路 | 内网 IPv4 TCP（支持路由内网与 VPN）→ IPv6 TCP → 可选 UDP 直连（`TDO2` 映射查询，支持 IPv6）→ 加密 TCP 中继；内网恢复后自动切回 |
| UDP 开关 | 协调服务始终开启 UDP。桌面应用默认开启，命令行客户端加 `--udp` 开启。双方都开启后才尝试 UDP 直连 |
| 复用与窗口 | 单会话最多 **64 条**并发 TCP 流；**128 条**接收窗口与累计 ACK；UDP ≤ 1,200 B，TCP 记录 ≤ 64 KiB |
| 切路不断连 | 确认超时或链路中断时，按原序把未确认密文重发到 TCP 中继，保留已有本机连接 |
| 撤销与隔离 | 仅为已发布的域名添加本机代理例外，每 15 s 复核账号归属，撤销即断开 |

---

## 核心差异

| 维度 | Tandem | 常见方案 |
| --- | --- | --- |
| 体积与运行时 | Blood 原生编译，**1–3.5 MiB** | 常附带 Chromium / 完整运行时 |
| 网络共存 | 零系统接管，与 Clash / FlClash / VPN 共存 | 常建虚拟网卡或接管 DNS，易冲突 |
| 协议与路径 | 自研 TDP2，四级路径自动选路与回退 | 多依赖单一通道或重型协议栈 |
| 账号与域名 | 一次开户、自动发现、域名加密跨设备同步 | 常需复杂 ACL 或手工配置每台设备 |
| 运维与 AI | 轻量 Relay + 按需 Web 后台；内置 RPC 与 Skill | 常驻重型控制面，需额外封装 |

---

## 包体积（v0.4.3 Release）

| 产物 | 大小 | 内容 |
| --- | ---: | --- |
| `Tandem-macOS-arm64.zip` | **3.53 MiB** | `tandem-ui`、`tandem`、`Updater.app`、图标与 SVG |
| `Tandem-Windows-x64.zip` | **2.42 MiB** | `tandem-ui.exe`、`tandem.exe`、SVG |
| `Tandem-linux-x86_64.tar.gz` | **994 KiB** | `tandem`、`authority.cgi` 等 CLI 与服务端程序 |

下载：[GitHub Releases](https://github.com/yee94/tandem/releases/latest)（附 SHA-256 校验文件）。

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

常规账号请求上限 **1 KiB**，设备撤销请求上限 **128 KiB**，加密域名配置上传上限 **2 MiB**。完整原始数据、复现脚本与早期合成帧实验见 [benchmarks/README.md](benchmarks/README.md)。

> 未测项：真实跨网 TCP/UDP 转发吞吐、GUI 常驻 CPU/内存、真实远程桌面首帧与延迟、Relay 多客户端高并发。

---

## 功能状态

| 功能 | 状态 |
| --- | --- |
| 一次开户、自动发现、新设备审批与撤销（sealed box 加密） | 支持 |
| 域名根后缀、服务别名与重写规则的端到端加密同步 | 已上线 |
| 系统解析（`主机名.tandem`）与本机 SOCKS5 / 端口映射 | macOS / Linux（glibc）/ Windows 可用 |
| [设备间传输（TDP2）](SELF_HOSTING.md#设备间传输)：IPv4 / IPv6 / 可选 UDP / 中继 / 64 流复用 | 实验性（macOS / Linux / Windows） |
| 远程桌面（Mac 间自动隐私遮罩，Windows 调用系统 RDP） | 实验性（Windows 未做真机验收） |
| 本机安全事件与可选的流量诊断 | 已上线 |
| macOS 菜单栏速率与服务快捷入口、自动更新（系统 `curl`） | 已上线 |
| AI 操作 RPC（`~/.tandem/agent.sock` + 内置 Skill） | 已上线（macOS / Linux） |
| Docker `tandem-relay` & 按需开启 `tandem-web` | 已上线 |
| 自定义服务路径重写实际转发 | 规划中（当前仅预览） |

---

## 快速上手

### 1. 登录或自建服务器

- **试用节点**：登录页点「试用节点」或[申请个人账号](https://tandem.useyuri.top/)（支持开户、设备发现和域名加密同步；跨机访问需在启用 TDP2 的自部署节点开户）。
- **已有服务器**：在可信电脑生成登录信息，管理员只登记账号公钥。各设备粘贴同一行，首台直接加入。后续新设备需在已登录设备的「设备」页核对指纹并点「允许」。升级旧版需重新登录。
- **自己部署**：用 [Docker Compose](SELF_HOSTING.md#docker-compose-部署) 启动 `ghcr.io/yee94/tandem-relay:latest`（`amd64` / `arm64`），启用设备间传输加 `--profile transport up -d relay link`，放行 `8082/TCP` 和 `8082/UDP`。也可用 [For AI 部署指令](SELF_HOSTING.md#for-ai--复制给你的-ai-助手)。
- **Web 后台**：按需[临时开启 `tandem-web`](SELF_HOSTING.md#临时开启-web-管理后台)创建账号、重置密钥或撤销设备。

### 2. 访问设备与配置域名

同账号设备登录后自动启动访问服务（Linux CLI 运行 `tandem link up`），并获得 `主机名.tandem`。只填端口时，目标设备会从本机连接 `127.0.0.1` 上的服务。Tandem 保留原始 `Host`，不会添加代理请求头。请保留服务自身的认证。浏览器访问有域名限制的服务时，请在服务端允许对应的别名，例如为 Magpie 设置 `MAGPIE_PUBLIC_URL=http://magpie.tandem`。

- **系统解析（推荐）**：在签名版 macOS / Windows 客户端的「设备」页点「授权系统解析」（Linux glibc + systemd 和 Windows 也可运行 `tandem network install`，首次需管理员授权）。之后可直接用浏览器打开 `http://dev.tandem:3000/` 或 `ssh dev.tandem`。
- **免系统解析**：使用本机 SOCKS5 或端口映射：
  ```sh
  tandem domain machines
  curl --noproxy '' --proxy socks5h://127.0.0.1:17890 http://dev.tandem:3000/
  tandem link access dev.tandem 3000 13000
  ```
- **服务别名与根域名**。在「域名分配 → 分配域名」选设备，填短名和端口，即可通过 `http://短名.tandem` 访问。别名只开放 HTTP 80，设备域名也不开放 443。旧 HTTPS 配置需改成服务实际提供的 HTTP 地址。配置会加密同步到同账号所有设备。可用 `tandem domain root team.test` 修改根后缀。路径重写规则目前仅支持预览。
  ```sh
  build/tandem domain add API "$OTHER_CARD" http://127.0.0.1:8080/api api --rewrite /api /v1
  build/tandem domain preview api '/api/users?page=1'
  ```

详见[设备域名与访问](SELF_HOSTING.md#设备域名与访问)。

### 3. AI 操作

Mac 登录后开启「设置 → AI 操作」并点「复制给 AI」，发给可执行本机命令的 AI（[skills/tandem/SKILL.md](skills/tandem/SKILL.md)）。macOS / Linux 也可手动运行 `tandem rpc serve`，仅监听 `~/.tandem/agent.sock`，关闭即停。

### 4. CLI 账号与设备命令

```sh
# 管理员
export TANDEM_SERVER_DIR="$HOME/.tandem-server"
build/tandem server init "https://auth.example.com/account"
# 在可信客户端执行，PIN 为上一步的服务器公钥，PRIVATE_LOGIN_FILE 指向新的私密文件
umask 077
build/tandem account keygen studio https://auth.example.com/account "$PIN" > "$PRIVATE_LOGIN_FILE"
build/tandem account public < "$PRIVATE_LOGIN_FILE"
# 管理员仅接收上一行输出的账号公钥
build/tandem server create studio "$ACCOUNT_PUBLIC_KEY"
build/tandem server list

# 客户端
build/tandem identity
build/tandem login < "$PRIVATE_LOGIN_FILE"  # 登录信息含密钥，只走标准输入
# 如返回 pending，在已登录设备运行 requests，核对后 approve 或 reject
build/tandem requests
build/tandem approve "$OTHER_CARD"
# 在申请设备查询并完成登录
build/tandem whoami
build/tandem discover
build/tandem list
build/tandem status "$OTHER_CARD"
build/tandem traffic
build/tandem traffic clear
```

默认只记录登录、设备授权、远程桌面权限检查及失败等事件的时间、类型和结果。排查连接问题时，可用 `tandem traffic on` 开启本机诊断，额外记录连接方式、收发字节数和耗时。用 `tandem traffic off` 或退出账号关闭诊断。两种模式合计最多保留最近 128 条，不记录地址、端口、设备标识或通信正文。

---

## 构建与平台说明

### Windows x64（实验性）

解压 `Tandem-Windows-x64.zip` 运行 `Tandem\tandem-ui.exe`（保留同目录 `tandem.exe` 与 `svg`）。包未签名，身份目录为 `%LOCALAPPDATA%\.tandem`，调用系统 `curl.exe` 与 `mstsc.exe`。构建需 [Blood 0.0.26 Windows 工具链](https://github.com/anomalyco/blood/blob/v0.0.26/docs/windows-bootstrap.md)、PowerShell 7.3+ 与 vcpkg：

```powershell
pwsh -File scripts/windows.ps1 -VcpkgRoot C:\vcpkg
```

### macOS 和 Linux

需要 [Blood 0.0.26](https://github.com/anomalyco/blood/releases/tag/v0.0.26)、Clang（Linux 16+）、libsodium 和系统 `curl`（macOS 面向 Apple Silicon / macOS 15+）：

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

# Tandem

Tandem 让同一台账号服务器上的同一账号设备互相发出配对邀请。双方确认一次后，Tandem 默认信任这对设备。macOS 和 Windows x64 有原生界面，Windows 支持处于实验阶段。Linux 使用命令行。项目独立运行，产品代码使用 Blood 0.0.26。

<img src="assets/svg/pair.svg" width="440" alt="两台设备配对">

**第一次使用**　已有服务器时，点登录框下的「如何获取登录信息」，把本机配对卡发给管理员。收到一行登录信息后粘贴并核对。自建账号和配对中转服务可用 [Docker Compose 部署 Tandem Relay](SELF_HOSTING.md#docker-compose-部署)，也可把[部署指令](SELF_HOSTING.md#for-ai--复制给你的-ai-助手)交给 AI 助手。管理员可以[临时开启 Web 后台](SELF_HOSTING.md#临时开启-web-管理后台)登记或撤销设备。

桌面端使用 [bloodcn](https://github.com/dazacode/bloodcn) 的原生 shadcn 组件。窄化后的组件源码与许可在 `desktop/shadcn/`。应用标识与设备插画源文件为 `assets/app-icon.svg` 和 `assets/svg/pair.svg`，其余小图标来自 [Lucide](https://github.com/lucide-icons/lucide/tree/89204a69c8cfa63369fdf300cd89540144ec69be/icons)，许可见 `assets/svg/LICENSE`。窗口按主题加载随包 SVG，不依赖在线图片服务。

## 当前版本能做什么

| 功能 | 当前边界 |
| --- | --- |
| 账号 | 服务器管理员登记设备公钥并指定账号。设备签名证明身份，用户不需要为每项服务申请权限。 |
| 邀请 | 服务器中转配对邀请，接收方核验并确认。单向邀请十分钟后失效。双方或管理员都能撤销。 |
| 域名分配 | 配置目标设备上的 HTTP 或 HTTPS 服务地址，支持路径重写、查询参数设置和映射预览。暂未接入 DNS 或转发。 |
| Mac 屏幕共享 | 核验账号、双向配对和本机记录后，把局域网目标交给 macOS「屏幕共享」。目标 Mac 须已允许系统屏幕共享。请在系统窗口独立核实目标并认证，关闭现有会话也由系统完成。 |
| Windows 远程桌面 | 核验账号、本机记录和双向配对后，以卡片中的短主机名启动系统远程桌面。目标须能解析、可达并允许 RDP。请核对目标及证书后登录。 |
| 桌面帧实验 | 独立开发命令仅测本机合成帧的编码、加密、进程间回传、解密、解码和逐字节校验。Mac 应用不包含实验程序和基准入口。 |

当前没有跨网桌面数据中继、自研真实屏幕采集与输入控制或任意端口转发。设备信任只控制 Tandem 发起的操作，无法接管系统已建立的会话。账号认证、设备在线和实际连通是三个不同的结果。

## Windows x64（实验性）

在 Windows 10/11 上完整解压 `Tandem-Windows-x64.zip`，打开 `Tandem\tandem-ui.exe`。请保留同目录的 `tandem.exe` 和 `svg`。Windows 包未签名，升级时手动下载并核对 SHA-256。设备身份保存在 `%LOCALAPPDATA%\.tandem`，更新时请保留该目录。

Windows 客户端使用系统 `curl.exe` 和 `mstsc.exe`。Tandem 不会启用远程桌面、修改防火墙或代填凭据。RDP 与 Mac 屏幕共享协议不同，配对成功不保证两端能互连。

## Mac 自动更新

Tandem 启动时会在后台检查 [GitHub 正式版](https://github.com/yee94/tandem/releases/latest)，也可以在「设置」中点「检查更新」。发现新版本后，确认下载并安装，退出再打开即可使用新版。首次安装以及从不带更新助手的旧版升级，需要手动下载 ZIP 并解压到可写目录。

更新使用 macOS 自带的 curl 匿名下载，无需登录 GitHub 或安装额外工具。无法连接时，自动检查会安静退出，手动检查会显示提示。

## 构建

Windows x64 需要 [Blood 0.0.26 的 Windows 工具链](https://github.com/anomalyco/blood/blob/v0.0.26/docs/windows-bootstrap.md)、PowerShell 7.3+ 和 vcpkg。在仓库根目录运行 `pwsh -File scripts/windows.ps1 -VcpkgRoot C:\vcpkg`，将路径换成实际安装目录。脚本构建静态 libsodium，运行测试并生成 `build/Tandem-Windows-x64.zip` 和校验文件。

### macOS 和 Linux

安装 [Blood 0.0.26](https://github.com/anomalyco/blood/releases/tag/v0.0.26)、Clang、libsodium 和系统 curl。macOS 构建使用 Apple Silicon、Xcode 命令行工具和 Homebrew 的 `/opt/homebrew/lib/libsodium.a`。Linux 构建需要 libsodium 开发包和 Clang 16 或更新版本。客户端运行时需要 `/usr/bin/curl`，动态链接的构建还需要 `libsodium` 动态库。

```sh
sh scripts/test.sh
build/tandem demo
build/tandem-lab --bench
```

`sh scripts/build.sh` 只构建并在 macOS 上打包。`build/Tandem.app` 为本地临时签名版本。本次 macOS 依赖按 27.0 编译，安装包仅面向 macOS 27 及以上的 Apple Silicon。Linux 已在 Debian 12 ARM64 容器和 Linux x86_64 开发机上验证。x86_64 测试包静态链接了 libsodium 1.0.23，仍需 glibc，实测版本为 2.38。使用解压后的 Linux 包时，将下文的 `build/tandem` 和 `build/authority.cgi` 分别换成 `./tandem` 和 `./authority.cgi`。

## 账号与配对

在各设备上运行 `build/tandem identity` 或从桌面应用复制公开配对卡。使用可信渠道核对设备名与公钥。管理员在独立的服务器账户下执行以下操作，`CARD_A` 和 `CARD_B` 是两台设备的公开配对卡。

```sh
export TANDEM_SERVER_DIR="$HOME/.tandem-server"
build/tandem server init
build/tandem server add studio "$CARD_A"
build/tandem server add studio "$CARD_B"
build/tandem server list
```

首次登记创建账号归属。`server init` 的输出是服务器公开密钥。用现有 HTTPS 服务仅托管 `build/authority.cgi`，为该 CGI 配置独立绝对路径 `TANDEM_SERVER_DIR`，与管理员命令指向同一个私有目录。禁止 Web 访问该目录或管理命令。网关只接受 POST，正文上限 768 字节，需由前端网关处理限流、请求超时与 TLS。仅本机测试允许显式回环地址。用受信渠道向用户分发 HTTPS 地址和服务器公钥。

两台设备都登录并核对 `whoami`，界面中可以将地址和公钥用一个空格分开粘贴。A 先执行 `check` 和 `pair`，B 运行 `inbox` 获取邀请卡，对照短码后再执行自己的 `pair`。以下命令中的环境变量只包含公开信息。

```sh
build/tandem login "$URL" "$SERVER_PUBLIC_KEY"
build/tandem whoami
build/tandem check "$OTHER_CARD"
build/tandem pair "$OTHER_CARD"
build/tandem inbox
build/tandem list
build/tandem status "$OTHER_CARD"
```

`list` 只列出本机记录，包含已发出的邀请。`status` 的 `ready` 表示服务端确认双方配对。`desktop CARD` 在 Mac 上启动屏幕共享，在 Windows 上启动远程桌面。「解除配对」或 `forget CARD` 清理本机记录并请求服务器撤销。离线时只清理本机并报告未完成。如果某设备丢失，管理员须运行 `build/tandem server remove studio "$CARD_A"`。`logout` 清除本机登录、配对、域名和流量日志，保留设备身份。

## 服务器设置与流量

「设置」和 `build/tandem settings` 可读取当前服务器的登录信息。地址和服务器公钥以空格分隔。管理员可用 `build/tandem server init "$URL"` 生成同一格式。切换前核对地址和指纹，验证新服务器成功后才会替换本机配置。

「流量」或 `build/tandem traffic` 显示最近 128 次账号服务请求。只保存时间、操作类型、路径分类、上下行正文大小、耗时和结果。速率为双向正文总量除以单次请求耗时，包含客户端进程启动和连接时间。日志不包含请求正文、服务器地址、IP、账号名或密钥。可在界面或用 `build/tandem traffic clear` 清空。

路径取自客户端实际连接。回环单列，链路本地地址标为局域网，客户端明确使用代理时标为代理，其余已确认无代理的请求标为直连。无法确认时显示未知。应用不能据此判断底层是否经过 VPN 或其他网关。中继筛选预留给设备数据中继，配对邀请不会被计为中继流量。

## 给一个服务分配域名

登录后打开「域名分配」，点「分配域名」。选择服务所在的设备，填写服务名称、域名和服务地址。域名填 `magpie` 会补全为 `magpie.tandem`，也可填写完整域名。服务地址支持 HTTP 和 HTTPS，可包含端口和基础路径，不含账号密码、查询参数或片段。`127.0.0.1` 指所选设备。只填 `3456` 或读取旧端口记录时，按 `http://127.0.0.1:3456` 处理。

例如将 `magpie.tandem` 映射到 `http://127.0.0.1:3456/magpie`。默认把请求路径接到服务地址后。展开「高级选项」可设置一条路径前缀重写规则，并用「预览路径」检查结果。匹配按完整路径段区分大小写，只替换一次。右侧留空或填 `/` 可移除匹配前缀。预览路径不会保存。

| 请求路径 | 重写规则 | 目标路径 |
| --- | --- | --- |
| `/` | 无 | `/magpie` |
| `/api/users?page=1` | `/api` → `/v1` | `/magpie/v1/users?page=1` |
| `/api/users?page=1` | `/api` → `/`，取消保留查询参数 | `/magpie/users` |
| `/apiv2/users` | `/api` → `/v1` | `/magpie/apiv2/users` |

```sh
build/tandem domain add Magpie "$OTHER_CARD" http://127.0.0.1:3456/magpie magpie --rewrite /api /v1
build/tandem domain list
build/tandem domain preview magpie '/api/users?page=1'
```

`domain edit ID NAME CARD URL DOMAIN` 和 `add` 都接受 `--rewrite FROM TO`、`--drop-query`。编辑时请传入要保留的选项，省略则恢复默认值。CLI 预览会核验当前账号，不向目标服务发送请求。

看板列出本机登记的配置，不探测端口或发布服务。编辑时保留设备身份，迁移到其他设备需要移除后重新分配。退出登录或更换账号服务器会清空本机配置。域名解析与跨设备 HTTP 传输尚未接入，保存后不能直接从浏览器访问。

## 让 AI 配置 Tandem

在 Mac 上登录后，打开「设置 → AI 操作」，点「复制给 AI」。把说明和要做的事一起发给能在这台电脑上执行命令的 AI。说明里包含本机可执行文件路径和 [Tandem Skill](skills/tandem/SKILL.md) 链接，不含密钥，无需另行安装 Skill。

可以直接对 AI 说「查看 Tandem 里已记录的设备」或「给 Dev-Linux 的 `http://127.0.0.1:3456/magpie` 分配 `magpie.tandem`，把 `/api` 改写成 `/v1`，预览 `/api/users?page=1`」。写入后如需立即在已打开的页面看到变化，按 `⌘R` 刷新。

macOS 和 Linux 也可以手动运行 `tandem rpc serve`。在另一个终端用 `tandem rpc call rpc.info` 查看当前版本支持的方法和参数，用 `tandem rpc call device.list` 查看设备。停止前台进程即可关闭。Windows 版暂未开放该接口。

开关默认关闭，关闭开关或退出应用即停止本次服务，重新登录后需再次开启。开启期间，同一系统用户下的程序可通过 `~/.tandem/agent.sock` 读取和修改设备配对与本机域名。请独立核对配对码。接口不监听 TCP 端口，不提供登录、管理员操作、执行命令或启动远程桌面。

## 安全边界

设备身份种子以本地私有文件保存，目录要求 `0700`，文件要求 `0600`。这不能抵御已控制本地用户或管理员账户的程序。设备和服务端使用 libsodium 的 Ed25519 签名，响应绑定原请求和随机挑战。服务器核对时间、身份、账号归属和双方意愿，变更请求还记录每个设备的最新签发时间。请保持系统时间同步。服务端不可达时拒绝新的跨机操作。

服务端知道设备名、公开密钥、账号和配对关系。系统桌面交接使用短主机名，系统连接未绑定到 Tandem 公钥，必须在系统内再次确认目标。测试帧使用 libsodium 的 XChaCha20-Poly1305，每轮使用新的本地临时密钥。此结果不能证明真实跨机桌面实现了端到端加密。项目使用早期 Blood 工具链，尚未经过独立安全审计。

[构建结构与设计边界](DEVELOPMENT.md) · [实测与复现](benchmarks/README.md)

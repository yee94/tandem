# Tandem

嵌入式网络 SDK 的目标接口、改动范围和验收见 [Tandem 001](specs/001-embedded-network.md)。`embedded/` 包实现 `tandem.network/1` 原生核心与版本化 C ABI（`embedded/tandem.h`、`sdk/build.sh`），`sdk/network.ts` 提供 Bun 绑定，`bindings/{c,swift,android,rust}` 与 `sdk/browser.ts` 提供跨端绑定与受限浏览器 WebSocket 接入。

## 嵌入式网络 SDK（`tandem.network/1`）

- 原生制品构建：`bash sdk/build.sh` 产出 `build/libtandem_sdk.{dylib,so,dll}`、`build/tandem.h` 与 `build/tandem-sdk-manifest.json`，使用 `--rt-prefix tandem_rt` 隔离 Blood 运行时符号（可与 `libfolio` 同进程共存），并校验不含任何 `td_tun_*` / `PacketTunnel` / `VpnService` 符号。
- 0.9.0 使用 ABI 1.1。原能力 `0x3f` 保留，新增 `adaptiveRouting | relaySet | relayChain`，完整掩码 `0x1ff`。调用前读取实际能力，网络协议按双方交集启用。见 [Tandem 002](specs/002-adaptive-routing.md#七090-宿主接入契约)。
- 验证入口：
  - Blood 核心与 CLI（含 `service-v1`）：`blood test --release embedded cli i18n routes web transport`
  - Bun 绑定、目录与中继、时序和适配测试使用 `TANDEM_LINK_BIN="$PWD/build/tandem-link" bun test --reporter=junit --reporter-outfile=build/tr-tests.xml ./sdk/*.test.ts`，随后执行 `python3 scripts/check-routing-tests.py build/tr-tests.xml`。`scripts/test.sh` 在构建后使用同源的 `build/tandem`。
  - C11 与多 Blood 库共存（TN08）：`FOLIO_LIB_PATH=/path/to/libfolio.dylib bash bindings/c/build-c.sh`
  - Swift / Rust 绑定：`swiftc` 编译执行 `bindings/swift/Tests/standalone_test.swift`，`cargo test --manifest-path bindings/rust/Cargo.toml`
  - 兼容矩阵：嵌入式 SDK 与旧版 `host-v1` / `screen-v1` CLI 共用同一协调协议栈；`service-v1` 永不降级为 `host-v1` 或 SOCKS，旧版 CLI 与 `relay/access.py` 保持完全兼容。

产品源码使用 `workspace.blood` 指定的 Blood 0.0.28。根 workspace 中的 `cli/` 和 `desktop/` 共用 `routes/` 的服务地址校验和路径重写。`lab/` 有独立的 workspace。Linux 只构建命令行、账号服务与实验程序。macOS 和 Linux 执行 `sh scripts/test.sh`，Windows x64 执行 `pwsh -File scripts/windows.ps1 -VcpkgRoot C:\vcpkg`。构建产物位于 `build/`。

## 组件接口

- `desktop/` 产出 `build/tandem-ui`，从同目录直接启动 `tandem` 命令行程序，使用参数数组和绝对路径。
- macOS 打包时，`scripts/vein.sh` 首次从 GitHub 拉取固定提交的 [Vein](https://github.com/atresnjo/vein)，用 Xcode 将 `mac/vein/` 构建为 `TandemControls.framework`。运行 `build/Tandem.app` 可查看原生控件。直接运行裸程序或框架不可用时使用 Blood 自绘控件。`sh scripts/test-controls.sh` 检查应用包中的原生控件与事件回传。
- `updater/` 产出 macOS 更新助手。它通过系统 curl 匿名读取 `releases/latest/download/macos.tsv`（版本号和 ZIP 的 `sha256:` 摘要，以制表符分隔），用 Blood `semver` 比较版本。用户确认后，助手从对应版本标签下载 ZIP，核对 SHA-256，在应用所在目录临时解压，验证 Developer ID 团队、应用标识、Gatekeeper 和版本，再原子交换目录。
- `cli/` 产出客户端与管理端 `build/tandem` 和服务端 `build/authority.cgi`。卡格式固定为 `td1.<小写64位十六进制公钥>.<主机名>`，主机名只接受 1–63 个 ASCII 字母、数字、连字符，不能以连字符开头或结尾。仅允许短主机名。`list` 返回当前同账号设备标识。`desktop` 在 macOS 上交给屏幕共享，在 Windows 上交给系统远程桌面。`demo` 运行本地合成帧实验。
- `lab/frames/` 包名 `frames`，实现独立的合成桌面帧编解码和基准测试。提供 `pub fn sample(index: u64) -> Vec<u8>` 固定 320×180 RGBA 合成桌面，`pub fn encode(previous: [u8], current: [u8]) -> Vec<u8>` 与 `pub fn decode(previous: [u8], packet: [u8]) -> Option<Vec<u8>>`，previous 为相同尺寸的 RGBA 缓冲，首帧全零。没有屏幕采集、键鼠注入或系统操作。
- `lab/` 用于本地可重复的隔离测试，只处理生成的合成帧。没有任意数据转发、远程命令、隐蔽执行或修改系统安全设置的能力。

项目仅在自有且授权的环境中使用。敏感数据不可进入版本库、测试夹具、输出或诊断。性能数据必须注明测量边界。

## 设备发现与服务访问

`discover` 返回同账号下的其他设备。`ready` 表示账号授权有效。`cli/devices.blood` 从设备标识生成小写的 `主机名.tandem`，按完整域名匹配。`tandem domain machines` 包含本机，RPC `device.list` 将本机放在 `local`，其他设备放在 `devices[]`。自定义别名不得占用设备域名。

桌面端登录后启动 `tandem link up --attached`。无桌面环境使用 `tandem link up`。`cli/host.blood` 维护同账号目录和连接进程，`cli/gateway.blood` 根据 SOCKS5 请求选择设备，`cli/link_mux.blood` 在同一条加密通道中按流选择端口。详见 [TDP2](transport/README.md#设备域名与端口)。

默认入口是 `127.0.0.1:17890`。Mac 的设备访问链接使用默认浏览器打开。macOS 网络助手按系统解析的实际发布名单维护本机手动代理的 `ExceptionsList`，在同一笔系统配置事务中记录新增条目，断开和重启时清理。`scripts/proxy-test.m` 使用隔离配置验证合并与撤销。路由、全局 DNS、`hosts` 和第三方代理配置文件保持不变。`domain.preview` 仅验证自定义 URL 重写。设备域名转发独立于 RPC 开关和自定义规则。

`sh scripts/test.sh` 包含 `python3 relay/access.py`。测试使用临时账号和不同主机名，检查跨端口访问、错误主机、未监听端口、并行映射以及撤销后断开活动流。macOS 图形会话还可用独立的 WebKit 测试程序验证代理访问。

```sh
clang -fmodules -framework AppKit -framework WebKit -framework Network scripts/web-test.m -o build/web-test
TANDEM_WEB_TEST=1 python3 relay/access.py
```

修改设备目录、RPC 或域名访问流程时，同步检查 [Tandem Skill](skills/tandem/SKILL.md)、`desktop/agent.blood` 的复制提示、`cli/rpc.blood` 的 `rpc.info` 和两份 README。账号协议变更还需覆盖 `web/trial/directory.test.js` 和 `relay/test.sh`。

## 内置远程桌面（macOS、Windows）

两台 Mac 登录同一账号并运行 Tandem 后，在设备列表点击目标设备的「连接桌面」。被控端自动使用隐私遮罩，无需手动开启共享。首次使用需要在被控端允许屏幕录制和辅助功能。本机可以点击遮罩上的断开按钮或连续按两次 Esc 收回控制权。虚拟屏或遮罩创建失败时终止连接。

`tandem link desktop HOST.tandem` 通过设备访问服务连接。两端签名验证 `screen-v1` 并核验桌面权限后才启动内置桌面。Windows 被控端共享真实屏幕，必须由本机用户明确同意。点击共享条上的停止按钮或按 `Ctrl+Alt+Esc` 可结束共享。Windows 上的 `tandem link desktop HOST.tandem --rdp` 可通过设备通道使用系统 RDP。`tandem desktop CARD` 保留旧版系统客户端登录流程。

双方启用 `--udp` 后，桌面会话可通过 UDP 发送 H.264，路径不可用时继续使用可靠通道。详见 [实时传输协议](transport/README.md#桌面实时传输)。`blood test --release cli transport` 使用本机套接字验证加密分片、丢包恢复、输入排序和路径切换。Windows 实机验收需要分别覆盖同意与拒绝共享、DXGI 硬编解码、软件回退、分辨率切换、跨端剪贴板和松键后断开。

`transport/screen*.blood` 实现消息校验、屏幕尺寸、旋转、键盘输入与视频序号管理。`cli/screen.blood` 连接 TDP2 与原生接口。`cli/native/capture.m` 和 `screen.m` 依赖 macOS 的显示、采集、输入、编解码和窗口 API，其中虚拟显示器及物理屏停用使用动态查找的非公开接口。手机和平板目前只有共用的 Blood 逻辑，没有独立客户端。

`sh scripts/build.sh` 包含原生模块构建。修改原生代码后可运行 `sh scripts/screen.sh` 重新生成静态库。登录图形桌面后可运行以下窗口测试，只显示本地合成帧，不请求录屏权限。

```sh
clang -fmodules -fobjc-arc -Wno-c23-extensions scripts/screen-test.m -o build/screen-test
build/screen-test
```

双机验收需分别检查三种显示模式、扩展屏与主屏隔离、遮罩不进入视频、失焦释放按键、全屏切换与工具栏收起、断网和撤销设备后的物理屏恢复。黑屏模式测试前确认本地退出手段可用。

## 构建与发布

`web/` 是根 workspace 下的 `tandem_web` 包。管理页面使用浏览器原生表单和桌面端的 SVG，Blood CGI 通过参数数组调用同一版本的 `tandem server`，支持 `accounts`、`create`、`rotate`、`list`、`init`、`add`、`remove`。管理 CGI 只打进 Web 镜像，仅通过本机回环或 SSH 隧道访问。

在 Linux 上从仓库根目录构建并验证两个容器。部署步骤见[自部署指南](SELF_HOSTING.md#临时开启-web-管理后台)。

```sh
docker build -f relay/Dockerfile --target relay -t relay:test .
docker build -f relay/Dockerfile --target web -t web:test .
sh relay/test.sh relay:test
sh web/test.sh relay:test web:test
```

推送到 `main`、发起 PR 或手动运行 CI 时，GitHub Actions 使用 Blood 官方 `setup-blood` 读取 `workspace.blood` 的工具链版本，在 macOS 和 Linux 上执行 `sh scripts/test.sh`。CI 保存的 macOS ZIP 只有临时签名。

Windows CI 使用固定版本的官方 PowerShell 安装脚本，按 workspace 版本安装 Blood。`cli/windows.c` 创建仅当前用户可访问的身份目录，并校验文件句柄的 ACL。`tandem-ui.exe --check-package` 在无窗口模式下调用同目录 CLI 并加载 SVG。打包脚本在临时用户目录检查身份持久化和权限异常，使用带空格和中文的解压路径。真机验收还需检查窗口、中文输入、Ctrl+V、Ctrl+R 和远程桌面登录提示。Windows ZIP 未签名，随正式版附带 SHA-256。

发布时更新 `scripts/Info.plist` 的 `CFBundleShortVersionString` 并推送对应的 `v主版本.次版本.修订号` 标签。Release 工作流复用该标签的 CI 产物，检查版本，签名并公证，附加公证票据后重新生成 `Tandem-macOS-arm64.zip` 和 `.sha256`，创建 GitHub Release。手动运行 Release 时，选择 `main` 可验证构建、签名和公证，不创建发布。选择标签则执行正式发布。已发布的版本不覆盖。

发布凭据由 GitHub Actions Secrets 提供，包括 `CSC_LINK`（Base64 编码的 Developer ID P12）、`CSC_KEY_PASSWORD`、`APP_STORE_CONNECT_KEY_ID`、`APP_STORE_CONNECT_ISSUER_ID` 和 `APP_STORE_CONNECT_PRIVATE_KEY_BASE64`。

## 账号约束

公共试用节点位于 `web/trial/`。在该目录执行 `npm ci`、`node --test directory.test.js`，使用已授权的 Cloudflare 账号执行 `npx wrangler@4 deploy`。`tandem.useyuri.top` 的 HTTPS 代理将试用页面、静态资源及 `/apply`、`/account`、`/node` 转发到 `trial-origin.useyuri.top`，同域名的 SDK 目录和中继由 VPS 提供。代理覆盖 `X-Tandem-Client-IP` 为实际访客 IP，Worker 只接受来自 `TRUSTED_PROXY_IPS` 的转发信息。更换代理主机时同步更新该配置。`POST /apply` 验证浏览器生成的账号公钥和签名，`POST /account` 兼容客户端的加密协议。`GET /node` 返回服务器公钥，可在部署前后比对。

`Directory` 的 `tandem-v1` 实例以 SQLite 持久保存节点身份、账号公钥、设备。升级时保留该实例、绑定和迁移历史。删除实例将使已有登录信息失效。按 IP 在各边缘节点限流，申请每分钟 5 次，设备请求每分钟 180 次。

可信客户端通过 `account keygen` 生成登录信息，`server create` 只登记账号公钥。`login` 从标准输入读取登录行并在本地签发设备证书。首台设备公钥是审批链起点。`requests` 列出待审设备，`approve` 用本机设备密钥签名，`reject` 拒绝申请。申请端用 `whoami` 验证审批链并完成登录。`discover` 和直接指定设备的会话都验证账号签名、设备审批链和已知撤销记录。`logout` 保留设备身份、首台设备公钥和撤销记录。

公网使用 HTTPS。客户端将签名请求用 libsodium sealed box 封给预先核对的服务器公钥，CGI 解密验签后把绑定该请求的签名回复加密给设备公钥。请求为二进制，回复使用十六进制。代理与 CGI 之间仍是密文。仅隔离测试可用字面回环地址 HTTP，消息加密不变。旧版明文协议不再接收。Relay 可读账号和设备状态，系统桌面会话独立协商安全性。

## 后续产品设计输入

以下为产品方向，未纳入当前版本验收。

- 常用入口关联服务器、账号、设备和服务的稳定身份。改名、改端口和暂停保留位置，迁移需要确认。切换账号或撤权后旧入口失效，同名站点隔离浏览器登录态。
- 自定义服务路径转发需保留业务认证。两端的本机 HTTP 仍为明文，跨设备传输使用 TDP2 加密。

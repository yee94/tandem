# Tandem

产品源码使用 Blood 0.0.26。根 workspace 中的 `cli/` 和 `desktop/` 共用 `routes/` 的服务地址校验和路径重写。`lab/` 有独立的 workspace。Linux 只构建命令行、账号服务与实验程序。macOS 和 Linux 执行 `sh scripts/test.sh`，Windows x64 执行 `pwsh -File scripts/windows.ps1 -VcpkgRoot C:\vcpkg`。构建产物位于 `build/`。

## 组件接口

- `desktop/` 产出 `build/tandem-ui`，从同目录直接启动 `tandem` 命令行程序，使用参数数组和绝对路径。
- `updater/` 产出 macOS 更新助手。它通过系统 curl 匿名读取 `releases/latest/download/macos.tsv`（版本号和 ZIP 的 `sha256:` 摘要，以制表符分隔），用 Blood `semver` 比较版本。用户确认后，助手从对应版本标签下载 ZIP，核对 SHA-256，在应用所在目录临时解压，验证 Developer ID 团队、应用标识、Gatekeeper 和版本，再原子交换目录。
- `cli/` 产出客户端与管理端 `build/tandem` 和服务端 `build/authority.cgi`。卡格式固定为 `td1.<小写64位十六进制公钥>.<主机名>`，主机名只接受 1–63 个 ASCII 字母、数字、连字符，不能以连字符开头或结尾。仅允许短主机名。`pair` 双向确认前为待处理邀请，`list` 返回本机卡片记录，`inbox` 返回最早的有效待确认邀请或 `none`。`desktop` 在 macOS 上交给屏幕共享，在 Windows 上交给系统远程桌面。`demo` 运行本地合成帧实验。
- `lab/frames/` 包名 `frames`，实现独立的合成桌面帧编解码和基准测试。提供 `pub fn sample(index: u64) -> Vec<u8>` 固定 320×180 RGBA 合成桌面，`pub fn encode(previous: [u8], current: [u8]) -> Vec<u8>` 与 `pub fn decode(previous: [u8], packet: [u8]) -> Option<Vec<u8>>`，previous 为相同尺寸的 RGBA 缓冲，首帧全零。没有屏幕采集、键鼠注入或系统操作。
- `lab/` 用于本地可重复的隔离测试，只处理生成的合成帧。没有任意数据转发、远程命令、隐蔽执行或修改系统安全设置的能力。

项目仅在自有且授权的环境中使用。敏感数据不可进入版本库、测试夹具、输出或诊断。性能数据必须注明测量边界。

## 内置远程桌面（macOS）

两台已配对的 Mac 在设备列表打开「连接」。共享方选择「扩展屏」「隐私遮罩」或「黑屏」，允许指定设备查看和控制本机。控制方选择「连接桌面」。首次共享需要在系统设置中允许屏幕录制和辅助功能。共享方可从菜单栏停止共享，接管模式还支持连续按两次 Esc。黑屏不可用时回退到隐私遮罩。虚拟屏创建失败时终止共享。

`tandem link extend CARD 5900`、`curtain`、`blackout` 对应三种共享方式，`tandem link view CARD 5900` 连接。5900 只用于协调服务匹配。双方握手签名绑定 `screen-v1`，不连接 VNC 或开启本地端口。原「屏幕共享」按钮和 `tandem desktop CARD` 保留系统客户端登录流程。

`transport/screen*.blood` 实现消息校验、屏幕尺寸、旋转、键盘输入与视频序号管理。`cli/screen.blood` 连接 TDP2 与原生接口。`cli/native/capture.m` 和 `screen.m` 依赖 macOS 的显示、采集、输入、编解码和窗口 API，其中虚拟显示器及物理屏停用使用动态查找的非公开接口。手机和平板目前只有共用的 Blood 逻辑，没有独立客户端。

`sh scripts/build.sh` 包含原生模块构建。修改原生代码后可运行 `sh scripts/screen.sh` 重新生成静态库。登录图形桌面后可运行以下窗口测试，只显示本地合成帧，不请求录屏权限。

```sh
clang -fmodules -fobjc-arc -Wno-c23-extensions scripts/screen-test.m -o build/screen-test
build/screen-test
```

双机验收需分别检查三种显示模式、扩展屏与主屏隔离、遮罩不进入视频、失焦释放按键、全屏切换与工具栏收起、断网和撤销配对后的物理屏恢复。黑屏模式测试前确认本地退出手段可用。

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

公共试用节点位于 `web/trial/`。在该目录执行 `npm ci`、`node --test directory.test.js`，使用已授权的 Cloudflare 账号执行 `npx wrangler@4 deploy`。仅 `public/` 服务于公网，原自部署 Web 管理端单独运行。`POST /apply` 验证浏览器生成的账号公钥和签名，`POST /account` 兼容原客户端的加密协议。`GET /node` 返回服务器公钥，可在部署前后比对。

`Directory` 的 `tandem-v1` 实例以 SQLite 持久保存节点身份、账号公钥、设备和配对。升级时保留该实例、绑定和迁移历史。删除实例将使已有登录信息失效。按 IP 在各边缘节点限流，申请每分钟 5 次，设备请求每分钟 180 次。

`server create` 生成随机账号密钥，仅持久化公钥。`login` 从标准输入读取登录行，使用账号签名证明新设备归属；撤销其他设备同样需要账号签名。已登记设备用自身密钥登录。`discover` 只返回同账号下的其他设备，发现和配对分开；`list` 仍为本地记录。`logout` 清理本地配置，保留设备身份。

公网使用 HTTPS。客户端将签名请求用 libsodium sealed box 封给预先核对的服务器公钥，CGI 解密验签后把绑定该请求的签名回复加密给设备公钥。请求为二进制，回复使用十六进制。代理与 CGI 之间仍是密文。仅隔离测试可用字面回环地址 HTTP，消息加密不变。旧版明文协议不再接收。Relay 可读账号、设备和配对状态，系统桌面会话独立协商安全性。

## 后续产品设计输入

以下为产品方向，未纳入当前版本验收。

- 「我的设备」按待我确认、等待对方确认、双方已确认、暂时无法核验分别提供操作。配对、在线、通道和系统交接各自报告。以配对后再次打开桌面所需的操作次数衡量体验。
- 常用入口关联服务器、账号、设备和服务的稳定身份。改名、改端口和暂停保留位置，迁移需要确认。切换账号或撤权后旧入口失效，同名站点隔离浏览器登录态。
- Web 服务只共享用户主动选择的应用。提供者可以暂停。考虑 `http://preview.tandem` 或自定义后缀，地址仅在当前设备有效且不含凭据。默认保留 Clash、FlClash、VPN、系统代理、路由与全局 DNS 的原设置。
- Web 入口首期仅考虑 HTTP，不引入根证书管理。两端本机 HTTP 为明文，不能依据请求来自本机就自动登录。账号安全要求不变，只有验证两端通信组件间完成认证与加密后才显示跨机段加密。

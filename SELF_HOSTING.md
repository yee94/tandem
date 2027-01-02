# 自己部署 Tandem Relay 账号服务器

## 嵌入式应用的多中继

`tandem.network/1` 的服务目录与下文独立客户端的账号服务器分别部署。嵌入式应用使用 [directory-host](directory-host/README.md) 和同一版本的 SDK。升级到 0.9.0 时保留签发身份、数据库和设备密钥。用可信来源核对 Linux 归档的 SHA-256，将摘要填入 `TANDEM_SDK_SHA256`。旧版固定摘要仅供旧包使用。

普通设备加入已授权的应用网络后，复用已有应用监听和认证事件通道。转发资格只在设备可接入时生效。调用端和目标端可关闭直接监听，按需出站接入中继。`allowRelay:false` 同时停止使用和提供中继，`serveRelay:false` 只停止代转。挂起时调用 `updatePolicy({suspended:true})`，恢复时传 `false`。不需要系统网络权限。

需要独立运行入口和出口时，在两个中继主机上分别解压 SDK。为每台设置独立的 `TANDEM_INSTANCE_ID`、私有持久目录 `TANDEM_STATE_DIR` 和可达的应用 TCP 端口 `TANDEM_SERVICE_PORT`。用现有网络资料配置 `TANDEM_DIRECTORY_URL`（HTTPS）、`TANDEM_ISSUER_ID`、`TANDEM_ACCOUNT_ID`、`TANDEM_NETWORK_ID`、`TANDEM_APP_ID`。可用 `TANDEM_LISTEN_HOST` 指定应用已有的服务地址。不要复制其他设备的身份目录。

1. 在解压目录执行 `bun sdk/relay-host.ts enroll`。在已授权设备上核对请求并完成审批，不需要把签发密钥交给中继。
2. 执行 `bun sdk/relay-host.ts serve`。若服务经已有端口映射对外提供，在目录的 `TANDEM_RELAY_OPERATORS` 中设置 JSON 对象，键为获批的设备公钥，值为可达的 `IPv4:端口` 或 `[IPv6]:端口`。只允许登记的运营中继时，设置 `TANDEM_ALLOW_DEVICE_RELAYS=false` 并重建目录容器。
3. 新旧设备并存时保留兼容服务 `TANDEM_LEGACY_LINK=true`。仅验证设备路径时可设为 `false`。程序化部署通过 `allowRelayEdge(from,to)` 限制有向边。默认从两端可达的共同中继开始，双中继需要全路径协商成功。
4. `SIGTERM` 先停止本地代转，再撤回资格。删除或撤权立即中断相关流。避免把转发主机作为业务服务或数据副本发布。

在仓库内运行 `bun benchmarks/operators.ts pool` 和 `bun benchmarks/operators.ts chain` 可用临时账号验证两个独立进程、停机重选与双跳传输。两组均关闭目录自带中继。

用户在可信电脑上生成登录信息，管理员登记账号公钥。首台设备直接加入。其他新设备粘贴同一行登录信息后，由任一已授权设备核对指纹并允许。协调服务支持加密中继。

**已有账号？** 在桌面端粘贴完整的 `HTTPS地址 服务器公钥 账号名 账号密钥`，核对服务器和账号后登录。设备页每 15 秒自动发现同账号设备，也可以立即刷新。登录信息含账号密钥，只通过加密渠道交付并保存在密码管理器里。设置页只复制公开的服务器信息，不能用它添加设备。

**旧版升级** 一起升级账号、协调、Web 管理端及所有客户端，保留原数据卷。旧登记不会自动获得信任。先在一台可信电脑上重新粘贴完整登录信息，再逐台批准其他设备。若旧密钥可能已泄漏，先在本地生成新密钥，登记新公钥后立即在持有原域名配置的可信设备上登录。只有服务器地址和公钥无法加入。

## For AI · 复制给你的 AI 助手

```text
请按 https://github.com/yee94/tandem/blob/main/SELF_HOSTING.md 部署 Tandem 账号服务器。
先检查目标 Linux 主机、已有 Tandem 数据、Docker Compose、端口和 HTTPS 反向代理。
只向我索取缺少的主机、服务地址和账号名。
已有服务器沿用原来的身份和数据目录。每个账号只开通一次，未经确认不要重置已有密钥。
新建优先使用本文的 Docker Compose，确认数据卷已持久化。账号服务的 8080 仅监听本机，在已授权的 HTTPS 站点代理 /account。需要设备访问时一并启动 transport 配置中的 link，允许 8082/TCP 和 8082/UDP 入站。没有 Docker 时再考虑独立 CGI。
用两个不同主机名的测试设备验证自动发现和错误密钥拒绝。启用传输时，通过设备域名访问已知回环测试服务，检查响应内容。分开汇报账号、发现和实际访问结果。清理临时服务与测试身份，保留已有设备。
账号登录信息只通过加密渠道单独交付，不能输出到聊天、日志或代码仓库。报告验证结果和领取方式。
```

## Docker Compose 部署

公开镜像 `ghcr.io/yee94/tandem-relay:latest` 支持 Linux amd64 和 arm64，无需登录或编译。准备 Docker Engine、Compose v2、一个指向服务器的域名，以及同机可用的 HTTPS 反向代理。已有部署请沿用原数据，启动空卷会生成不同的服务器公钥。

### 启动服务

```sh
mkdir -p tandem-relay
cd tandem-relay
curl -fsSL https://raw.githubusercontent.com/yee94/tandem/main/relay/compose.yaml -o compose.yaml
docker compose up -d
docker compose ps
docker compose exec -T relay tandem server init
```

这组命令只启动账号服务。要访问设备上的应用，还需按[设备间传输](#设备间传输)启动 `link`。

首次启动会在 `tandem-relay-data` 卷中初始化身份。最后一条命令应输出 64 位十六进制公钥。容器使用非特权账号，宿主机只监听 `127.0.0.1:8080`。若端口被占用，修改 `compose.yaml` 中的宿主机端口并同步修改下方代理地址。启动失败时运行 `docker compose logs --tail=50 relay`，检查端口和数据卷权限。

### 接入 HTTPS

示例使用已有的 Nginx HTTPS 站点。将域名改为自己的域名，保留已有证书配置。限流值可按共享出口的设备数调整。

```nginx
# 放入 http 块
limit_req_zone $binary_remote_addr zone=tandem:10m rate=10r/s;

# 放入对应的 HTTPS server 块
location = /account {
    limit_except POST { deny all; }
    client_max_body_size 2m;
    client_body_timeout 5s;
    limit_req zone=tandem burst=20 nodelay;
    proxy_read_timeout 5s;
    proxy_pass http://127.0.0.1:8080;
}
```

检查配置并重载站点。不要记录请求正文，服务器和客户端时差应小于 30 秒。若代理也在容器中，将两个服务接入同一私有 Docker 网络，改用 `http://relay:8080`，可移除 `ports`。

```sh
URL='https://auth.example.com/account'
curl -sS -o /dev/null -w '%{http_code}\n' -d probe "$URL"
```

无效请求应返回 `403`。这项检查只能验证拒绝行为，还需要执行下面的真实登录测试。

### 临时开启 Web 管理后台

`tandem-web` 是可选的独立容器，与 Relay 共用 `tandem-relay-data` 数据卷。普通 `docker compose up -d` 只启动 Relay。管理后台仅监听宿主机的 `127.0.0.1:8081`，每次启动生成新的临时管理码，30 分钟后自动停止。

在 Relay 所在的 Compose 目录执行以下命令。早期部署若提示 `no such service: tandem-web`，请从[最新 Compose 文件](relay/compose.yaml)合入 `tandem-web` 服务，保留原数据卷名和端口。如果固定了 `TANDEM_TAG`，请选用同时发布了两个镜像的版本。

```sh
docker compose up -d --wait tandem-web
docker compose exec -T tandem-web cat /tmp/tandem-key
```

在服务器本机打开 [http://127.0.0.1:8081](http://127.0.0.1:8081)。远程管理时，在自己的电脑上建立 SSH 隧道，保持终端打开，再访问同一地址。

```sh
ssh -N -L 127.0.0.1:8081:127.0.0.1:8081 user@relay.example.com
```

输入上面输出的 32 位管理码。在「账号管理」填写账号名和客户端使用的 HTTPS 账号服务地址，留空账号公钥并点击「创建账号」。浏览器会生成完整登录信息，请当场复制保存。如果已通过命令行生成登录信息，可以填写下节提取的账号公钥。请勿把登录行或私钥输入后台。设备管理仅支持移除登记，批准新设备请在已授权客户端操作。

**管理码只供管理员使用，不要发给设备用户，也不要将管理端口接到公网。** 刷新当前标签页时，页面通过 `sessionStorage` 暂存管理码并向后台重新验证，验证通过后恢复原来的管理页。刷新不会延长后台运行时间。点击「锁定后台」会清除本页的登录状态。要立即使管理码失效，请关闭管理容器。Relay 会继续运行。

```sh
docker compose stop tandem-web
```

### 用命令行开通账号

在可信客户端操作。账号名可用小写字母、数字和连字符，最多 32 个字符。`$URL` 为 HTTPS 端点，`$PIN` 为核对过的服务器公钥。`$PRIVATE_LOGIN_FILE` 指向新建的私密文件，妥善保管其中的登录信息。

```sh
ACCOUNT='studio'
umask 077
tandem account keygen "$ACCOUNT" "$URL" "$PIN" > "$PRIVATE_LOGIN_FILE"
tandem account public < "$PRIVATE_LOGIN_FILE"
```

管理员将上一步输出的公钥填入 `ACCOUNT_PUBLIC_KEY`，在服务器执行

```sh
docker compose exec -T relay tandem server create "$ACCOUNT" "$ACCOUNT_PUBLIC_KEY"
```

用 `tandem login < "$PRIVATE_LOGIN_FILE"` 登录。返回 `pending` 时，在已有设备运行 `tandem requests`，与申请机的 `tandem identity` 核对后运行 `tandem approve "$CARD"` 或 `tandem reject "$CARD"`。申请机运行 `tandem whoami` 查询并完成登录，桌面版自动查询。待审时可以用 `tandem logout` 取消。每个账号最多 256 台设备，主机名必须唯一。已批准的同一设备退出后重新登录可直接恢复。退出所有设备不会重置首台身份。

`tandem server accounts` 列出账号，`tandem server list` 列出登记。在已授权设备上运行 `tandem revoke "$CARD"` 可直接清退同账号设备。协调服务需支持设备签名的清退请求。客户端保留已验签的撤销记录，恶意服务器仍可向尚未收到记录的节点隐瞒撤销。管理员执行 `tandem server remove "$ACCOUNT" "$CARD"` 只能在该服务器上禁用登记。全部可信设备丢失或密钥泄漏时，在本地重新生成登录信息并运行 `docker compose exec -T relay tandem server rotate "$ACCOUNT" "$NEW_PUBLIC_KEY"` 更换公钥，所有设备需要重新登录并审批。

### 备份与升级

`latest` 跟随主分支中通过双架构测试的 Relay 构建。可在同目录的 `.env` 写入 `TANDEM_TAG=vX.Y.Z` 固定到已发布的版本。升级前记录原公钥，暂停写入并备份整个 `/data`。备份包含私钥，需加密保管。

```sh
umask 077
docker compose stop tandem-web link relay
docker compose run --rm --no-deps -T relay tar -C /data -czf - . > "tandem-$(date +%Y%m%d-%H%M%S).tar.gz"
docker compose pull relay link tandem-web
# 已启用设备访问的部署同时恢复 link。仅部署账号服务时执行 docker compose up -d relay
docker compose --profile transport up -d relay link
docker compose exec -T relay tandem server init
```

确认公钥与升级前一致，再验证登录。不要运行 `docker compose down -v`，它会删除数据卷。迁移时先停旧服务，将备份恢复到空卷，保留文件权限和属主，再启动新服务。同一份数据只运行一个实例。

## 设备间传输

### 自动连接

使用包含 `tandem link` 的同版客户端和镜像。管理员在 Compose 目录运行 `docker compose --profile transport up -d relay link`。协调服务同时发布 **8082/TCP 和 8082/UDP**，请在主机防火墙和云安全组放行两种协议。客户端默认连接账号域名的 8082 端口。传输端口直接使用 [TDP2](transport/README.md)，不要转给 HTTP 反向代理。服务端可用 `tandem link serve '[::]:8082'` 监听双栈，使用 IPv6 时还需确保容器网络与端口发布支持 IPv6。客户端可用 `TANDEM_LINK_ADDR` 指定其他 `IP:端口`。备份前停止 `link`，保留原账号卷。

**内网直连 → IPv6 直连 → UDP 直连 → 中继**。前两条路径均使用 TCP。共享端会在本机 IPv4 单播和可路由 IPv6 地址上监听临时端口，包括可能从公网访问的网卡，经过会话密钥验证后才传输业务数据。IPv6 直连需要两端 IPv6 可达且共享端防火墙允许该连接，协调服务可以只用 IPv4。内网恢复后自动切回。所有路径都需要先通过协调服务匹配设备。

协调服务始终监听 UDP。命令行客户端加 `--udp` 开启 UDP 直连。macOS 和 Windows 桌面应用默认开启，可在「设置 → 允许 UDP 直连」中切换。任一客户端关闭时，连接跳过 UDP 映射查询和打洞，保留内网直连、IPv6 直连和中继。

```sh
# 协调服务同时监听 TCP 和 UDP
tandem link serve 0.0.0.0:8082
# Linux 客户端开启 UDP
tandem link up --udp
```

### 设备域名与访问

**域名同步**　先升级账号服务和反向代理，再升级客户端。新版只读取账号配置，不导入旧版的本机根域名和别名。在「域名分配」粘贴完整账号登录信息，或通过标准输入运行 `tandem domain unlock < "$PRIVATE_LOGIN_FILE"`。在一台机器上重新分配即可。退出登录会清除本机密钥和缓存，保留账号端配置。

客户端从登录密钥派生专用密钥，用设备公钥封装后保存在本机。根域名和别名一起使用 XChaCha20-Poly1305 加密，认证信息绑定服务器公钥、账号和版本。服务端能看到账号、设备、版本、密文大小和时间，无法读取域名配置。`link up` 约每 15 秒检查更新，域名命令主动同步。写入冲突时重新读取再操作。服务不可用时无法提交修改。

**重置登录密钥**　保留一台可信、已启用同步的设备，重置后先在该设备上使用新登录信息执行 `tandem domain unlock`，再更新其他设备。它会用旧密钥解密并用新密钥重新加密。若所有设备都已丢失旧密钥且没有原登录信息，服务端无法恢复旧密文。移除设备会禁止后续同步，无法远程清除其已有数据。

设备使用同一账号登录后，Tandem 自动分配 `主机名.tandem`，名称不区分大小写。同账号内重名会拒绝登记。需要另取设备名时，在登录及之后的命令中使用相同的 `TANDEM_HOSTNAME`。升级时请一起更新账号服务、协调服务和客户端。已有设备继续使用原身份，旧邀请与本地设备清单不再决定访问权限。

**授权范围**　桌面应用运行并登录时，或 CLI 运行 `tandem link up` 时，同账号设备可以访问本机 `127.0.0.1` 上的全部 TCP 端口，包括开发服务器和管理端口。仅将可信设备加入账号，给敏感服务保留独立认证。macOS 的内置桌面控制另需系统录屏与辅助功能权限。退出应用或停止 `link up` 可停止设备服务。活动 TDP2 会话每 15 秒复核一次设备归属，核验失败即断开。

在「设备 → 访问」复制完整的 HTTP 链接，Mac 还可用默认浏览器打开该链接。要访问指定端口的服务，可选「分配服务与域名」，填写目标服务地址。

只在需要按域名访问其他设备的一端启用系统解析。客户端通过加密通道同步监听端口，在 `127.83.0.0/16` 的独立回环地址上转发 TCP。安装时需要管理员授权，平时用普通账号运行。只选用自己控制的后缀，避免与已有内网域名重名。其他本机用户也能访问这些回环端口，请保留服务自身认证。

| 平台 | 启用方法和范围 |
| --- | --- |
| macOS | 在签名应用的「设备」页点击「授权系统解析」。辅助服务临时注册完整域名。 |
| Linux | 在 glibc + systemd 主机解压完整客户端包，安装 `libsodium` 和 `curl`，用登录用户运行 `./tandem network install`，再运行 `./tandem link up`。安装器通过 sudo 在 `/etc/nsswitch.conf` 的 `hosts` 行加入 `tandem`，由 `tandem-network.service` 发布当前设备记录。仅使用 glibc 系统解析的应用可见，`dig` 和自带 DNS 的应用会绕过 NSS。 |
| Windows | 在「设备」页点击「授权系统解析」，或运行 `tandem.exe network install`。管理员授权安装 `dev.yee94.tandem.network` 计划任务。仅给已分配的完整域名添加 NRPT 规则，DNS 在 `127.84.0.1:53/UDP` 监听。要求该端口可用，且系统策略允许本地 NRPT 和安装脚本。 |

Linux 和 Windows 每台主机仅配置一个发布用户。关闭客户端后临时名称失效。要卸载系统集成，先退出客户端，再运行 `tandem network remove`。这两端均保留原有 `hosts` 内容、全局代理、默认路由和防火墙规则。若应用强制使用外部代理或自带 DNS，需让它对所选后缀使用系统解析并直连。

未启用系统解析时，可使用 SOCKS5 或本地映射。入口只监听 `127.0.0.1`，默认端口为 `17890`，本机其他进程也能使用。通过 `TANDEM_SOCKS_PORT` 调整端口时，设置 `TANDEM_SYSTEM_DOMAINS=1` 可继续启用系统解析。

```sh
# 两端分别查询域名和完整标识。以下假设目标设备名为 dev
tandem domain machines
# 纯 CLI 设备在独立终端保持运行。已登录的桌面应用会自动启动，无需重复运行
tandem link up
```

在访问端另开终端，按目标服务选择一种方式。以下假设 `dev` 的 `127.0.0.1:3000` 已提供 HTTP 服务。

```sh
# 多台设备、多个端口可共用同一入口
curl --noproxy '' --proxy socks5h://127.0.0.1:17890 http://dev.tandem:3000/
# 或在访问端单独建立映射。保持命令运行，客户端连接 127.0.0.1:13000
tandem link access dev.tandem 3000 13000
```

| 现象 | 检查方法 |
| --- | --- |
| 看不到目标域名 | 两端运行 `tandem whoami` 和 `tandem settings`，核对账号、服务器地址与公钥。公共试用节点和自部署节点各有独立目录。 |
| `ready` 但连接超时 | 确认目标应用或 `link up` 正在运行，双方能到达同一协调服务的 TCP 端口。单独部署 HTTPS 账号服务无法建立通道。 |
| 提示找不到主机 | 用 `tandem domain machines` 核对本机后缀和设备名。检查系统解析状态，或使用 `socks5h` 让本机入口解析。 |
| 连接被拒绝 | 先在目标设备验证 `127.0.0.1:3000`，再检查访问端 SOCKS5 端口或本地映射。仅监听其他地址的服务不在此访问范围内。 |
| 自定义别名无法访问 | 用 `tandem domain list` 检查规则。仅回环 HTTP 和 HTTPS 根路径支持 TCP 转发，分别访问别名的 80 和 443 端口。路径重写仅供预览。 |

### 手动指定地址的单连接模式

这个实验功能需要两端使用包含 `share`、`connect` 的同版 CLI。先登录同一账号，确认 `status` 返回 `ready`。在 A 上把 B 的设备卡保存为变量 `B`，在 B 上把 A 的设备卡保存为变量 `A`。两端在握手前后都会联网核验设备归属。

以下示例假设 B 的局域网 IP 是 `192.168.1.20`，本机有一个监听 `127.0.0.1:3000` 的 HTTP 服务。先在 B 运行第一行，60 秒内在 A 的两个终端分别运行后两行。

```sh
# B
tandem share "$A" 192.168.1.20:42000 3000
# A
tandem connect "$B" 192.168.1.20:42000 13000:3000
# A
curl --http1.0 http://127.0.0.1:13000/
```

每次只接受一条 TCP 连接，结束后两端退出。共享端只会连接自己指定的回环端口。访问端的本地监听仅限回环，但同机其他进程也可能先连入。请保留业务服务自身的登录验证。桌面按钮仍使用系统屏幕共享或 RDP。

也可以传输文件。先在 B 执行接收命令，成功后再使用文件。失败时临时文件可能只包含部分内容。

```sh
# B
tandem receive "$A" 192.168.1.20:42000 > received.part && mv -n received.part received.bin
# A
tandem send "$B" 192.168.1.20:42000 < input.bin
```

发送端和访问端可用逗号分隔最多四个 IP 地址与端口，例如 `192.168.1.20:42000,[2001:db8::20]:42000`。按给定顺序连接，每个地址最多等 800 毫秒。两端可在命令末尾追加同一个中继地址。接收端同时等待直连和中继，发起端仅在所有直连地址无法建立 TCP 连接时尝试中继。验签失败、传输中断都直接报错。没有自动交换 IP、UDP 打洞或会话迁移。

手动模式可用 `docker compose --profile legacy-bridge up -d bridge` 启动单连接中继，默认在服务器回环地址 `127.0.0.1:8083` 提供 TCP 服务。可从两台设备分别通过 SSH 隧道访问该端口。该实例一次仅支持一对设备。请限制在受控网络中使用。备份或升级前用 `docker compose stop bridge` 停止该服务。

双方使用设备签名绑定账号、服务器公钥、会话双方、服务端口和临时密钥，按方向派生会话密钥。每条 XChaCha20-Poly1305 记录最多 64 KiB，包含 16 字节认证头、24 字节随机数和 16 字节认证标签。中继能看到设备身份、流量大小和时序，无法解密业务内容。移出账号会阻止新会话，已建立的连接需另行关闭。`tandem traffic` 中的 `transfer` 记录统计成功会话的业务字节数，不含握手与加密开销。

## 手动部署 CGI

已有 CGI 站点或不使用 Docker 时，按以下步骤部署。

### 1. 准备 Linux 主机

需要能执行 CGI 的 HTTPS 站点和独立的非特权系统账号。使用匹配主机架构的 `tandem` 和 `authority.cgi`。如果手上只有源码，按 [构建说明](README.md#构建与平台说明) 在仓库根目录执行 `sh scripts/test.sh`，然后进入 `build/`。下面的命令均在两个程序所在目录执行。

### 2. 生成登录信息

用运行 CGI 的系统账号操作。将示例地址换成所有设备可访问的真实 HTTPS 端点。已有部署请沿用原来的 `TANDEM_SERVER_DIR`，换目录会创建另一份服务器身份。

```sh
umask 077
export TANDEM_SERVER_DIR="$HOME/.tandem-server"
URL='https://auth.example.com/account'
./tandem server init "$URL"
```

输出是一行 `HTTPS地址 服务器公钥`。重复执行会复用该目录中的身份。此命令不启动 Web 服务。运行 `./tandem server init` 只会输出公钥，适用于旧版管理工具。

### 3. 接入 HTTPS

将站点的 `/account` 映射到 `authority.cgi`，为 CGI 显式设置上一步数据目录的**绝对路径**。管理命令和 CGI 应使用同一个账号、同一个目录。数据目录放在站点根目录之外，权限为 `0700`，文件为 `0600`。只允许执行 `authority.cgi`，禁止通过网站访问 `tandem`、数据文件和目录列表。

站点应验证 HTTPS 配置，限制为 POST，正文最多 2 MiB，配置请求超时和限流。保留请求体、`CONTENT_LENGTH` 和 `REQUEST_METHOD`，将 CGI 的 `Status` 作为 HTTP 响应状态。关闭请求正文记录。客户端与服务器时钟相差不能超过 30 秒。

### 4. 创建账号

把示例中的 `studio` 换成实际账号名，同一用户的多台设备共用一次开户结果。

```sh
ACCOUNT='studio'
./tandem server create "$ACCOUNT" "$ACCOUNT_PUBLIC_KEY"
```

通过加密渠道交付登录信息。已绑定其他账号的设备不能直接覆盖绑定。

### 5. 验证与撤销

- 在新设备上粘贴完整登录信息。`./tandem whoami` 应返回预期账号名。只提供公开的服务器信息无法加入新设备。
- 在两台同账号设备上运行 `./tandem discover`，确认彼此可见。CGI 只处理账号请求。需要跨机访问时，使用相同的 `TANDEM_SERVER_DIR` 和系统账号另行启动 `./tandem link serve 0.0.0.0:8082`，按[设备域名与访问](#设备域名与访问)验证实际服务响应。
- 只有在确认要撤销该设备时，才在服务器上运行 `./tandem server remove "$ACCOUNT" "$CARD"`。撤销后该设备不能再登录。移除本次创建的测试身份时，保留真实用户的设备登记和服务器身份。

## 嵌入式 SDK 账号与服务目录（`tandem.network/1`）

- 使用嵌入式 SDK 的应用可按[账号目录与加密中继部署说明](directory-host/README.md)运行 `sdk/server.ts`，提供账号注册、设备审批与撤销、应用隔离服务目录和加密 `service-v1` WebSocket 中继。已有 `authority.cgi` 或 `tandem link serve` 部署需单独核对签发身份与设备授权。
- 自托管目录通过 `dataDir` 持久化发行方种子（`0600`）与目录状态，客户端只需普通应用出站 HTTP(S)/WebSocket/TCP 权限，无需系统 VPN、虚拟网卡或全局代理。
- 与旧客户端兼容：`tandem link serve` 同时接纳 `host-v1`、数值端口与 `service-v1`，不同范围严格隔离不交叉匹配；未升级旧客户端无法加入 `service-v1` 命名服务。

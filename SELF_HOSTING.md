# 自己部署 Tandem Relay 账号服务器

管理员为每位用户开通一次账号。用户在自己的设备上使用同一行登录信息，设备自动加入；用户自行核对并确认配对。服务器负责核验账号和中转配对邀请，桌面画面和 Web 服务流量不会经过它。

**已有账号？** 在桌面端粘贴完整的 `HTTPS地址 服务器公钥 账号名 账号密钥`，核对服务器和账号后登录。设备页每 15 秒自动发现同账号设备，也可以立即刷新。发起邀请后，在另一台设备上核对指纹并接受。登录信息含账号密钥，只通过加密渠道交付并保存在密码管理器里。设置页只复制公开的服务器信息，不能用它添加设备。

**旧版升级** 请一起升级 Relay、Web 和客户端。新协议拒绝明文请求，旧客户端无法连接新版 Relay。保留原数据卷，已登记设备仍可使用原服务器地址、公钥和本机身份登录。为原账号名执行一次「开通登录」即可让新设备自行加入。

## For AI · 复制给你的 AI 助手

```text
请按 https://github.com/yee94/tandem/blob/main/SELF_HOSTING.md 部署 Tandem 账号服务器。
先检查目标 Linux 主机、已有 Tandem 数据、Docker Compose、端口和 HTTPS 反向代理。
只向我索取缺少的主机、服务地址和账号名。
已有服务器沿用原来的身份和数据目录。每个账号只开通一次，未经确认不要重置已有密钥。
新建优先使用本文的 Docker Compose，确认数据卷已持久化。只向本机开放 8080，在已授权的 HTTPS 站点代理 /account。没有 Docker 时再考虑独立 CGI。
验证持有正确登录信息的两台测试设备能互相发现、双向配对，错误密钥被拒绝。验证后清理测试数据。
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

首次启动会在 `tandem-relay-data` 卷中初始化身份。最后一条命令应输出 64 位十六进制公钥。容器使用非特权账号，宿主机只监听 `127.0.0.1:8080`。若端口被占用，修改 `compose.yaml` 中的宿主机端口并同步修改下方代理地址。启动失败时运行 `docker compose logs --tail=50 relay`，检查端口和数据卷权限。

### 接入 HTTPS

示例使用已有的 Nginx HTTPS 站点。将域名改为自己的域名，保留已有证书配置。限流值可按共享出口的设备数调整。

```nginx
# 放入 http 块
limit_req_zone $binary_remote_addr zone=tandem:10m rate=10r/s;

# 放入对应的 HTTPS server 块
location = /account {
    limit_except POST { deny all; }
    client_max_body_size 768;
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

输入上面输出的 32 位管理码。在「账号管理」填写账号名和完整 HTTPS 端点，点击「创建账号」。立即保存并安全交付整行登录信息，离开页面后无法取回。选择已有账号可以重置密钥或查看设备。在「设备管理」可按账号筛选或撤销设备，撤销会同时解除相关配对。

**管理码只供管理员使用，不要发给设备用户，也不要将管理端口接到公网。** 刷新或锁定页面会清除浏览器中的管理码。要立即使该码失效，请关闭管理容器。Relay 会继续运行。

```sh
docker compose stop tandem-web
```

### 用命令行开通账号

在安全终端操作。账号名可用小写字母、数字和连字符，最多 32 个字符。将 `$URL` 换成上面配置好的 HTTPS 端点。

```sh
ACCOUNT='studio'
docker compose exec -T relay tandem server create "$ACCOUNT" "$URL"
```

这条命令只输出一次完整登录信息。客户端也可用密码管理器将它通过标准输入交给 `tandem login`。不要把密钥放在命令参数里。每个账号最多 256 台设备，同一账号内设备名必须唯一。`tandem discover` 返回其他设备的状态和配对卡，`new`、`sent`、`received`、`ready` 分别表示未配对、已发出、待接受和已配对。

`tandem server accounts` 列出已开通登录的账号，`tandem server list` 列出设备。用户可以在设备页撤回、拒绝或解除配对，也可以用完整登录信息验证后移出其他设备。管理员可运行 `docker compose exec -T relay tandem server remove "$ACCOUNT" "$CARD"` 撤销指定设备公钥。若设备丢失且可能保存了账号密钥，还须运行 `docker compose exec -T relay tandem server rotate "$ACCOUNT" "$URL"` 并安全交付新密钥。重置密钥不会自动撤销已登记设备，移出设备也不会自动重置密钥。

### 备份与升级

`latest` 跟随主分支中通过双架构测试的 Relay 构建。可在同目录的 `.env` 写入 `TANDEM_TAG=vX.Y.Z` 固定到已发布的版本。升级前记录原公钥，暂停写入并备份整个 `/data`。备份包含私钥，需加密保管。

```sh
umask 077
docker compose stop tandem-web relay
docker compose run --rm --no-deps -T relay tar -C /data -czf - . > "tandem-$(date +%Y%m%d-%H%M%S).tar.gz"
docker compose pull relay
docker compose up -d
docker compose exec -T relay tandem server init
```

确认公钥与升级前一致，再验证登录。不要运行 `docker compose down -v`，它会删除数据卷。迁移时先停旧服务，将备份恢复到空卷，保留文件权限和属主，再启动新服务。同一份数据只运行一个实例。

## 设备间传输

### 自动连接

使用包含 `tandem link` 的同版客户端和镜像。管理员在 Compose 目录运行 `docker compose --profile transport up -d relay link`。这会额外发布 **8082/TCP 和 8082/UDP**。客户端默认连接账号域名的这两个端口，需允许两种协议到达服务器。传输端口直接使用 [TDP2](transport/README.md)，不要转给 HTTP 反向代理。服务端可用 `tandem link serve '[::]:8082'` 监听双栈，使用 IPv6 时还需确保容器网络与端口发布支持 IPv6。客户端可用 `TANDEM_LINK_ADDR` 指定其他 `IP:端口`。备份前停止 `link`，保留原账号卷。

**局域网直连 → IPv6 直连 → UDP 直连 → 中继**。前两条路径均使用 TCP。共享端会在私有 IPv4 和可路由 IPv6 地址上监听临时端口，经过会话密钥验证后才传输业务数据。IPv6 直连需要两端 IPv6 可达且共享端防火墙允许该连接，协调服务可以只用 IPv4。局域网恢复后自动切回。所有路径都需要先通过协调服务匹配设备。

桌面端在「设置 → 允许 UDP 直连」中切换，默认开启，保存后对新连接生效。Linux 的 `link serve`、`link share`、`link connect` 和 `link desktop` 均可追加 `--no-udp`。三方任一端关闭即可跳过 UDP 映射查询和打洞，保留局域网直连、IPv6 直连和中继。关闭功能需要同版协调服务和客户端。

```sh
# Linux 协调服务，仅监听 TCP
tandem link serve 0.0.0.0:8082 --no-udp
# 也可以只在客户端关闭
tandem link share "$A" 3000 --no-udp
tandem link connect "$B" 3000 13000 --no-udp
```

使用 Compose 时，将 [compose.tcp.yaml](relay/compose.tcp.yaml) 放在 `compose.yaml` 旁，执行 `docker compose -f compose.yaml -f compose.tcp.yaml --profile transport up -d relay link`。该覆盖文件同时移除 UDP 端口发布。恢复默认时只使用 `compose.yaml` 重新启动服务。

1. 两端登录并完成双向配对。提供服务的一端在「设备 → 连接」选定对方，输入本机服务端口并点「共享本机服务」。只会开放该端口给选定设备。等待匹配最长 5 分钟。
2. 另一端打开同一入口，填写相同的服务端口并点「访问对方服务」。本地访问端口可留空，连接后使用窗口显示的 `127.0.0.1` 地址。桌面端可同时维持一个共享和一个访问会话，每个会话允许 64 条并发 TCP 连接。
3. 远程桌面使用「共享本机桌面」和「打开对方桌面」。请先启用系统屏幕共享或 Windows 远程桌面，保留系统登录验证。内置入口对应 macOS 的 5900 和 Windows 的 3389。跨系统访问可手动共享对应端口，再用兼容的客户端登录。
4. 关闭弹窗会保留通道，在「管理连接」中点「停止」即可断开。退出应用、退出账号或切换服务器会停止共享。连接期间约每 15 秒核验一次配对，核验失败会断开。请保留服务自身的认证，同一台机器上的其他进程也能访问回环端口。

CLI 示例中，`A` 和 `B` 分别是两台设备的配对卡。

```sh
# B 共享 3000 端口给 A
tandem link share "$A" 3000
# A 通过 http://127.0.0.1:13000 访问 B
tandem link connect "$B" 3000 13000
```

### 手动指定地址的单连接模式

这个实验功能需要两端使用包含 `share`、`connect` 的同版 CLI。先登录同一账号，双向配对，确认 `status` 返回 `ready`。在 A 上把 B 的设备卡保存为变量 `B`，在 B 上把 A 的设备卡保存为变量 `A`。两端在握手前后都会联网核验配对。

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

双方使用设备签名绑定账号、服务器公钥、会话双方、服务端口和临时密钥，按方向派生会话密钥。每条 XChaCha20-Poly1305 记录最多 64 KiB，包含 16 字节认证头、24 字节随机数和 16 字节认证标签。中继能看到配对身份、流量大小和时序，无法解密业务内容。解除配对会阻止新会话，已建立的连接需另行关闭。`tandem traffic` 中的 `transfer` 记录统计成功会话的业务字节数，不含握手与加密开销。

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

站点应验证 HTTPS 配置，限制为 POST，正文最多 768 字节，配置请求超时和限流。保留请求体、`CONTENT_LENGTH` 和 `REQUEST_METHOD`，将 CGI 的 `Status` 作为 HTTP 响应状态。关闭请求正文记录。客户端与服务器时钟相差不能超过 30 秒。

### 4. 创建账号

把示例中的 `studio` 换成实际账号名，同一用户的多台设备共用一次开户结果。

```sh
ACCOUNT='studio'
./tandem server create "$ACCOUNT" "$URL"
```

通过加密渠道交付登录信息。已绑定其他账号的设备不能直接覆盖绑定。

### 5. 验证与撤销

- 在新设备上粘贴完整登录信息。`./tandem whoami` 应返回预期账号名。只提供公开的服务器信息无法加入新设备。
- 在两台同账号的设备上按[配对步骤](README.md#4-cli-账号与配对命令)相互确认。单向邀请期间不能通过准入，双方确认后 `status` 应返回 `ready`。这个结果只证明配对成功。
- 只有在确认要撤销该设备时，才在服务器上运行 `./tandem server remove "$ACCOUNT" "$CARD"`。撤销后该设备不能再登录，旧配对失效。移除本次创建的测试身份时，保留真实用户的设备登记和服务器身份。

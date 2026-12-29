# 自己部署 Tandem Relay 账号服务器

服务器负责登记设备、核验账号和中转配对邀请。部署完成后，每位用户会收到一行登录信息，包含 HTTPS 地址和服务器公钥。桌面画面和 Web 服务流量不会经过这个服务。

**已有管理员？** 在 Mac 登录页点「如何获取登录信息」，复制配对卡发给管理员。管理员登记后，把对方发回的整行信息粘贴到登录框，核对地址和公钥指纹后登录。已登录设备可从「设置」复制同一行信息。每台新设备仍需单独登记。

## For AI · 复制给你的 AI 助手

```text
请按 https://github.com/yee94/tandem/blob/main/SELF_HOSTING.md 部署 Tandem 账号服务器。
先检查目标 Linux 主机、已有 Tandem 数据、Docker Compose、端口和 HTTPS 反向代理。
只向我索取缺少的主机、服务地址、账号名和已核对的公开配对卡。
如已有账号服务器，沿用原来的身份和数据目录，只登记新设备。
新建优先使用本文的 Docker Compose，确认数据卷已持久化。只向本机开放 8080，在已授权的 HTTPS 站点代理 /account。没有 Docker 时再考虑独立 CGI。
验证已登记设备能登录、未登记设备被拒绝。能访问两台设备时再验证双向配对。
最后把可粘贴到 Tandem 的一行登录信息单独放在代码块里，说明已验证和未验证的步骤。
私钥始终留在各自的机器上。不要把密钥文件、设备清单或请求正文发到聊天或代码仓库。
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

输入上面输出的 32 位管理码。在「设备登记」核对配对卡、填写账号名并登记。可按账号筛选、搜索设备或撤销登记。撤销会同时解除相关配对。在「登录信息」填入已配置好的 HTTPS 地址，生成并复制给设备用户。此处只生成登录信息，不会修改反向代理。

**管理码只供管理员使用，不要发给设备用户，也不要将管理端口接到公网。** 刷新或锁定页面会清除浏览器中的管理码。要立即使该码失效，请关闭管理容器。Relay 会继续运行。

```sh
docker compose stop tandem-web
```

### 用命令行登记设备并生成登录信息

在桌面客户端复制配对卡，或在设备上运行 `tandem identity`。核对设备名和公钥后，在服务器的 Compose 目录执行以下命令。账号名可用小写字母、数字和连字符，最多 32 个字符。

```sh
ACCOUNT='studio'
CARD='替换为已核对的公开配对卡'
docker compose exec -T relay tandem server add "$ACCOUNT" "$CARD"
docker compose exec -T relay tandem server init "$URL"
```

把最后输出的 `HTTPS地址 服务器公钥` 一整行通过可信渠道发给用户。每台设备分别登记。登录后核对账号名，未登记设备应无法登录。用两台同账号设备完成[双向配对](README.md#4-cli-账号与配对命令)，再检查 `tandem status 对方配对卡` 是否返回 `ready`。

查看登记记录用 `docker compose exec -T relay tandem server list`。确认要撤销某台设备后，运行 `docker compose exec -T relay tandem server remove "$ACCOUNT" "$CARD"`。撤销会使旧配对失效。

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

### 4. 登记设备

让用户从 Mac 复制本机配对卡，或在设备上运行 `./tandem identity`。通过可信渠道核对设备名和公钥后再登记。把示例中的 `studio` 换成实际账号名，使用小写字母、数字和连字符，最多 32 个字符。

```sh
ACCOUNT='studio'
CARD='替换为已核对的公开配对卡'
./tandem server add "$ACCOUNT" "$CARD"
./tandem server init "$URL"
```

将最后一行输出通过可信渠道交给用户。每台设备重复登记一次。已绑定其他账号的设备需要原管理员核对归属，不能直接覆盖绑定。

### 5. 验证与撤销

- 在已登记的设备上粘贴登录信息。命令行也可使用 `./tandem login "$URL" "$SERVER_PUBLIC_KEY"`，其中 `SERVER_PUBLIC_KEY` 为登录信息的第二项。`./tandem whoami` 应返回预期账号名。使用独立的未登记测试身份登录应失败。
- 在两台同账号的设备上按[配对步骤](README.md#4-cli-账号与配对命令)相互确认。单向邀请期间不能通过准入，双方确认后 `status` 应返回 `ready`。这个结果只证明配对成功。
- 只有在确认要撤销该设备时，才在服务器上运行 `./tandem server remove "$ACCOUNT" "$CARD"`。撤销后该设备不能再登录，旧配对失效。移除本次创建的测试身份时，保留真实用户的设备登记和服务器身份。

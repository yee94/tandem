# 自己部署 Tandem 账号服务器

服务器负责登记设备、核验账号和中转配对邀请。部署完成后，每位用户会收到一行登录信息，包含 HTTPS 地址和服务器公钥。桌面画面和 Web 服务流量不会经过这个服务。

**已有管理员？** 在 Mac 登录页点「如何获取登录信息」，复制配对卡发给管理员。管理员登记后，把对方发回的整行信息粘贴到登录框，核对地址和公钥指纹后登录。已登录设备可从「设置」复制同一行信息。每台新设备仍需单独登记。

## For AI · 复制给你的 AI 助手

```text
请按 https://github.com/yee94/tandem/blob/main/SELF_HOSTING.md 部署 Tandem 账号服务器。
先检查目标 Linux 主机、现有 HTTPS 站点、CGI 支持和已有的 Tandem 数据。
只向我索取缺少的主机、服务地址、账号名和已核对的公开配对卡。
如已有账号服务器，沿用原来的身份和数据目录，只登记新设备。
如需新建，只部署账号端点，在已授权的站点配置 HTTPS 和独立的 CGI 运行账号。
验证已登记设备能登录、未登记设备被拒绝。能访问两台设备时再验证双向配对。
最后把可粘贴到 Tandem 的一行登录信息单独放在代码块里，说明已验证和未验证的步骤。
私钥始终留在各自的机器上。不要把密钥文件、设备清单或请求正文发到聊天或代码仓库。
```

## 1. 准备 Linux 主机

需要能执行 CGI 的 HTTPS 站点和独立的非特权系统账号。使用匹配主机架构的 `tandem` 和 `authority.cgi`。如果手上只有源码，按 [构建说明](README.md#构建) 在仓库根目录执行 `sh scripts/test.sh`，然后进入 `build/`。下面的命令均在两个程序所在目录执行。

## 2. 生成登录信息

用运行 CGI 的系统账号操作。将示例地址换成所有设备可访问的真实 HTTPS 端点。已有部署请沿用原来的 `TANDEM_SERVER_DIR`，换目录会创建另一份服务器身份。

```sh
umask 077
export TANDEM_SERVER_DIR="$HOME/.tandem-server"
URL='https://auth.example.com/account'
./tandem server init "$URL"
```

输出是一行 `HTTPS地址 服务器公钥`。重复执行会复用该目录中的身份。此命令不启动 Web 服务。运行 `./tandem server init` 只会输出公钥，适用于旧版管理工具。

## 3. 接入 HTTPS

将站点的 `/account` 映射到 `authority.cgi`，为 CGI 显式设置上一步数据目录的**绝对路径**。管理命令和 CGI 应使用同一个账号、同一个目录。数据目录放在站点根目录之外，权限为 `0700`，文件为 `0600`。只允许执行 `authority.cgi`，禁止通过网站访问 `tandem`、数据文件和目录列表。

站点应验证 HTTPS 配置，限制为 POST，正文最多 768 字节，配置请求超时和限流。保留请求体、`CONTENT_LENGTH` 和 `REQUEST_METHOD`，将 CGI 的 `Status` 作为 HTTP 响应状态。关闭请求正文记录。客户端与服务器时钟相差不能超过 30 秒。

## 4. 登记设备

让用户从 Mac 复制本机配对卡，或在设备上运行 `./tandem identity`。通过可信渠道核对设备名和公钥后再登记。把示例中的 `studio` 换成实际账号名，使用小写字母、数字和连字符，最多 32 个字符。

```sh
ACCOUNT='studio'
CARD='替换为已核对的公开配对卡'
./tandem server add "$ACCOUNT" "$CARD"
./tandem server init "$URL"
```

将最后一行输出通过可信渠道交给用户。每台设备重复登记一次。已绑定其他账号的设备需要原管理员核对归属，不能直接覆盖绑定。

## 5. 验证与撤销

- 在已登记的设备上粘贴登录信息。命令行也可使用 `./tandem login "$URL" "$SERVER_PUBLIC_KEY"`，其中 `SERVER_PUBLIC_KEY` 为登录信息的第二项。`./tandem whoami` 应返回预期账号名。使用独立的未登记测试身份登录应失败。
- 在两台同账号的设备上按[配对步骤](README.md#账号与配对)相互确认。单向邀请期间不能通过准入，双方确认后 `status` 应返回 `ready`。这个结果只证明配对成功。
- 只有在确认要撤销该设备时，才在服务器上运行 `./tandem server remove "$ACCOUNT" "$CARD"`。撤销后该设备不能再登录，旧配对失效。移除本次创建的测试身份时，保留真实用户的设备登记和服务器身份。

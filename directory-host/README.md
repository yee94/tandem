# 自托管 Tandem 账号目录与加密中继

本服务为使用 `tandem.network/1` 的应用提供账号注册、设备审批、服务发现与加密中继。Docker 构建会在解压前核验归档摘要。每个实例使用独立的签发身份，升级时应保留 `directory_state` 卷。部署前请确认服务的开放注册范围和流量预算。独立运营中继的登记与退役见[多中继部署](../SELF_HOSTING.md#嵌入式应用的多中继)。

原生 SDK 从受信目录获取同一主机的 TCP 端口和中继公钥。部署时须同时转发 HTTPS 和 `TANDEM_LINK_PUBLIC_PORT`（默认 `8082/tcp`），TCP 入口按字节透传。`/v1/events` 传递设备通知。受限浏览器的 `/v1/relay/service-v1` WebSocket 只转换消息边界，配对和转发由同一 `tandem-link` 进程完成。客户端无须安装守护进程。

## 目录结构

| 路径 | 职责 |
| --- | --- |
| `Dockerfile` | 解包并校验 `Tandem-SDK-linux-*.tar.gz` 的 `SHA256SUMS.txt` 与 `ldd` 零动态 `libsodium` 依赖，配置非 root（`uid=1000`）只读兼容镜像 |
| `compose.yaml` | 生产编排：目录服务运行在内部隔离网络 `backend`；Nginx 默认仅在回环地址开放 8443（HTTPS/WSS）和 8082（原生 TCP） |
| `.env.example` | 环境变量模板（公开 HTTPS/WSS URL、受信反代网段、基础限流参数、TLS 证书路径） |
| `runtime/start.sh` | 非 root 校验与内核级 `flock -n /data/.directory.lock` 并发实例排他锁防护 |
| `runtime/entrypoint.ts` | 禁止 `http://`/`ws://` 公开配置、启动官方 `sdk/server.ts` `TandemDirectoryServer`、原子生成公开 `profile.json`、优雅处理 `SIGTERM`/`SIGINT` |
| `proxy/nginx.conf.template` | HTTPS/WSS + HTTP/2、HSTS、受信反代 `real_ip` 提取、基础速率与并发连接限流（超限 429）、精确路由白名单、明文 HTTP 拒绝（400） |
| `proxy/start-proxy.sh` | 非 root（`uid=101`）只读兼容反代启动脚本，将渲染配置写入 tmpfs `/tmp/nginx.conf` |
| `scripts/verify-isolated.sh` | Colima 临时 `--internal` 隔离网络端到端验证脚本（不暴露宿主机/公网端口，退出自动清理全部容器、网络与临时卷） |
| `scripts/client-verify.ts` | 使用同构官方 SDK 客户端通过 HTTPS/WSS 和原生 TCP 实测注册、加密中继通信及重启后凭据持久化 |

## 安全与运维设计要点

1. **禁止公网裸 HTTP**：
   - `runtime/entrypoint.ts` 在启动阶段强制校验 `TANDEM_PUBLIC_DIRECTORY_URL` 必须为 `https://`、`TANDEM_PUBLIC_RELAY_URL` 必须为 `wss://`，拒绝明文配置。
   - 前置 Nginx 仅监听 `8443 ssl`（`http2 on`），不监听 80 端口；若向 8443 发送明文 HTTP，直接返回 `400 {"ok":false,"error":"https_required"}`。
   - 目录服务本身不映射任何宿主机端口，仅在 `internal: true` 的 `backend` 网络内由反代转发。
2. **只读根文件系统 + 非 root + 最小权限**：
   - 目录服务以 `uid=1000` 运行，反代以 `uid=101` 运行；双容器均开启 `read_only: true`、`cap_drop: [ALL]`、`no-new-privileges:true`。
   - 持久化状态卷 `directory_state:/data` 仅挂载给目录服务（权限 `0700`，私钥 `issuer.seed` 与 `directory-state.json` 权限 `0600`），反代仅以只读方式挂载公开卷 `directory_public:/public:ro`，物理隔离私钥。
3. **持久化、并发实例防护与重启凭据不变**：
   - `runtime/start.sh` 使用内核级非阻塞排他锁 `flock -n -E 75 /data/.directory.lock`，防止多实例并发挂载同一数据卷损坏状态。
   - `SIGTERM`/`SIGINT` 触发优雅关闭并安全落盘；重启后 `issuerId`（来自持久化 `issuer.seed`）及已注册账号/设备/目录状态保持不变。
4. **公开客户端 `profile.json`**：
   - 启动就绪后原子写入 `/public/profile.json`，由反代通过 `GET /profile.json` 只读提供，**严格仅含三个公开字段**：
     ```json
     {
       "directoryUrl": "https://directory.example.internal",
       "issuerId": "<64-hex-ed25519-public-key>",
       "relayUrl": "wss://directory.example.internal/v1/relay/service-v1"
     }
     ```
5. **受信反代 h2/WebSocket 与基础限流**：
   - 支持通过 `TANDEM_TRUSTED_PROXY_CIDR` 与 `TANDEM_REAL_IP_HEADER` 提取上游反代真实客户端 IP。
   - 仅开放白名单路径：`GET /profile.json`、`GET /v1/issuer`、`POST /v1/directory/op`、`GET /v1/events`（WS）、`GET /v1/relay/service-v1`（WS）；其余路径返回 `404`。
   - 通过 `limit_req_zone` 与 `limit_conn_zone` 提供可配置的 API/WS 速率限制与单 IP 并发连接上限（超限返回 `429`）。

## 生产部署步骤（自托管）

自助开户默认关闭。仅当 `TANDEM_ALLOW_SELF_REGISTRATION=true` 时，远程客户端才能创建账号。关闭后，已有账号仍可申请加入新设备并审批。嵌入式宿主可通过受信任的进程内 `handleOp` 开户，请勿将它直接暴露给远程调用方。

请保留完整仓库目录并在 `directory-host/` 下执行以下命令。镜像使用校验过的 SDK 内的 `sdk/server.ts` 和原生库。升级到 0.9.0 需要重新构建并重建目录容器。原有 0.8.0 部署可继续使用镜像中固定的旧版摘要。

1. 发布后下载 `sdk/v0.9.0` 对应架构的归档与 `.sha256`，同已核验的发布清单比对。
   ```bash
   curl -fsSLO https://github.com/yee94/tandem/releases/download/sdk/v0.9.0/Tandem-SDK-linux-x86_64.tar.gz
   curl -fsSLO https://github.com/yee94/tandem/releases/download/sdk/v0.9.0/Tandem-SDK-linux-x86_64.tar.gz.sha256
   sha256sum -c Tandem-SDK-linux-x86_64.tar.gz.sha256
   ```
2. 准备配置文件与 TLS 证书：
   ```bash
   cp .env.example .env
   # 将核验过的 64 位十六进制摘要填入 TANDEM_SDK_SHA256。
   # 编辑 .env：填写公开 https:// 与 wss:// 地址、TANDEM_TRUSTED_PROXY_CIDR、TANDEM_SDK_ARCHIVE
   # 将 TLS 证书与私钥放置于 ${TANDEM_TLS_DIR}/tls.crt 与 ${TANDEM_TLS_DIR}/tls.key（权限需允许 uid=101 只读）
   ```
3. 启动服务并校验：
   ```bash
   docker compose up -d --build
   curl -fsS --http2 --resolve directory.example.org:8443:127.0.0.1 https://directory.example.org:8443/profile.json
   ```

   将示例域名换成 TLS 证书覆盖的服务域名。上线前核对公开地址与本机持久化的签发公钥。客户端构建时可将核验过的 `profile.json` 作为 `YURI_TANDEM_BUILD_PROFILE`，不应向终端用户分发私钥或目录状态文件。

## 本机隔离验证（Colima `--internal` 网络，无公网暴露）

```bash
bash scripts/verify-isolated.sh
```

脚本会在临时 `--internal` 网络中验证全部安全与运维契约，并在退出时自动清理所有容器、网络、临时卷与镜像。

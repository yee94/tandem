---
name: tandem
description: 用 Tandem 查找同账号设备、按主机名.tandem 和端口访问 TCP 服务、排查连接、连接 Mac 桌面，或通过本机 RPC 管理自定义服务域名和预览路径重写。适用于 macOS 和 Linux。
---

# Tandem

## 选择入口

优先使用用户从 Tandem 复制的可执行文件路径。没有路径时查找 `/Applications/Tandem.app/Contents/MacOS/tandem` 或 PATH 中的 `tandem`。下文用 `tandem` 代指该程序。

用户要访问 `dev.tandem:3000` 时，直接使用设备域名。只有用户要保存别名、修改路径或预览重写时才管理自定义配置。只操作用户指定的设备和服务，登录密钥不要放进命令参数、日志或回复。

## 按设备域名访问

1. 已开启 RPC 时，运行 `tandem rpc call device.list`，按 `result.devices[].domain` 不区分大小写匹配目标。也可直接运行 `tandem domain machines`，输出每行是域名和完整设备标识，包含本机。`ready` 只说明账号授权有效。
2. 确认目标端运行已登录的桌面端或 `tandem link up`。后者持续运行，允许同账号设备访问本机 `127.0.0.1` 上全部 TCP 服务。只有用户授权开放该设备时才启动，已有进程直接复用。跨机访问需要 TDP2 协调服务。
3. 访问端也运行桌面端或 `link up` 时，使用本机 SOCKS5 并让代理解析域名。下例的主机、协议、端口和路径按用户目标替换，端口按运行中的 `TANDEM_SOCKS_PORT` 调整。不要改系统 DNS、代理或 `hosts`。

```sh
curl --noproxy '' --proxy socks5h://127.0.0.1:17890 --max-time 15 http://dev.tandem:3000/
```

应用不支持 SOCKS5 时，可在访问端运行 `tandem link access dev.tandem 3000 13000`。看到 `local 13000` 后保持进程运行，用对应客户端连接 `127.0.0.1:13000`。省略最后一个端口可自动分配。只结束本次任务启动且不再需要的临时进程。

以目标服务的实际响应验收。域名缺失时核对两端账号、节点和主机名。连接失败时依次检查本机入口、目标回环服务和协调端口（默认 TCP 和 UDP 8082）。排查 UDP 直连时确认双方桌面开关已打开或命令行客户端带有 `--udp`。HTTP 认证失败时如实报告状态，不要把服务响应或端口监听等同于业务成功。

## 连接 Mac 桌面

仅在用户明确要求控制指定设备时使用。先核对目标域名和本机 `tandem help`。支持 `link desktop HOST.tandem` 的 Mac 可运行 `tandem link desktop dev.tandem`，或在「设备」选择「连接桌面」。目标 Mac 需运行兼容客户端并具备录屏和辅助功能权限。遇到系统授权提示交由设备持有人处理。以实际显示远端画面为连接成功依据。

## 通过 RPC 管理自定义服务域名

先运行 `tandem rpc call rpc.info`，按 `result.methods` 选择方法。仅使用已开启的本机 RPC。macOS 在「设置 → AI 操作」开启，Linux 用 `tandem rpc serve`。调用格式为 `tandem rpc call METHOD 'JSON'`，无参数时省略 JSON。动态值用 JSON 编码器编码，作为独立参数传入。读取 `result` 或 `error.message`。写入中断时先回读。

先查 `device.list` 和 `domain.list`。根域名和别名的增删改会加密同步到同账号所有设备。遇到版本冲突，重新读取后再判断是否需要修改。本机使用 `result.local`，远端使用匹配项的完整 `card`。复用相同配置，避开已分配的设备域名。短名按 `result.root_domain` 补全，`127.0.0.1` 指所选设备。服务地址可包含基础路径，不能包含凭据、查询串或片段。

```sh
tandem rpc call domain.add '{"service":"Magpie","card":"替换成完整设备标识","name":"magpie","url":"http://127.0.0.1:3456/magpie","match_path":"/api","replace_path":"/v1","keep_query":true}'
tandem rpc call domain.preview '{"name":"magpie.tandem","path":"/api/users?page=1"}'
```

编辑用 `domain.edit`，以列表中的完整记录为基础，保留 `id` 和未指定的字段。更换所在设备时，将 `card` 改为同账号目标设备的卡片。省略重写规则会清空规则，`keep_query` 默认为 `true`。填写匹配前缀后，替换为空或 `/` 会移除前缀。`domain.remove` 只传用户明确要移除的记录 `id`。

写入后回读列表。用 `domain.preview` 检查代表性请求，上例应返回 `http://127.0.0.1:3456/magpie/v1/users?page=1`。`rpc.info` 中的 `forwarding=false` 指自定义规则仅供预览。验证实际服务时使用设备域名、服务端口和预览得到的路径。

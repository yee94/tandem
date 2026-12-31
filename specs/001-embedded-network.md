# Tandem 001 · 账号、服务发现与嵌入式网络 SDK

状态为待实现。契约标识为 `tandem.network/1`。面向 Tandem 桌面、移动、CLI 及第三方宿主。Yuri 是首个外部验收宿主。下文的类型与调用均为伪代码，新增符号尚未发布。

## 目标与分工

用户在应用内登录一次。之后设备可以自行加入网络、发布服务、发现有权使用的服务，并优先直连。关掉第一台设备，其他设备仍然能互相调用。SDK 随应用分发，只处理应用主动交给 SDK 的连接。包括远控、媒体和中继在内，所有功能均须在没有系统 VPN 的环境中工作。

Tandem 负责身份、服务可见性、路径选择与安全传输。宿主判断哪些服务实例能互相替代、什么操作被允许、失败后能否重试。SDK 不解析业务消息、选择模型、保管 Provider 凭据、决定任务所有权或实现数据合并。

```mermaid
sequenceDiagram
    participant A as 调用应用
    participant L as 本机 Tandem SDK
    participant D as Tandem 账号与目录
    participant R as 目标 Tandem SDK
    participant B as 目标应用
    B->>R: publish 服务与本地处理函数
    R->>D: 登记带有效期的公告
    A->>L: watch 指定应用与服务
    L->>D: 获取当前快照和连续更新
    D-->>L: 已授权的候选
    L-->>A: 可用实例与路径观测
    A->>L: select 业务允许的实例集合
    L->>R: open 认证并请求打开命名服务
    R->>B: 校验用途、资源与调用者
    B-->>R: 接受
    R-->>L: ready 确认实例和版本
    L-->>A: 可用流
    A->>B: 经已选通道发送一次业务请求
```

目录服务不在业务数据路径上。`ready` 只表示对端允许开流，宿主需要自行确认业务是否受理。

## T1 · 账号与设备

复用 [账号操作](../cli/accounts.blood)、[审批](../cli/approval.blood)、[会话验证](../cli/session.blood) 和 [服务端准入](../cli/authority.blood)。把交互式 CLI 与账号实现拆开，提供应用内自助注册、登录、待审、拒绝、撤销、恢复与退出。托管部署提供默认发行方，自托管使用同一接口和独立信任域。

```text
Principal = { issuerId, accountId, networkId, appId, deviceId, instanceId }
Membership = { principal, membershipEpoch, allowedServices, issuedAt, expiresAt }
JoinRequest = { requestId, appId, networkId, deviceIdentity, displayName, expiresAt }
JoinDecision = { requestId, decision, approver, membershipEpoch, sealedGrant? }
```

- `issuerId` 绑定已核验的服务身份。设备名、IP 和别名可改，不可充当主键。实例 ID 由宿主持久化，同机多实例互不抢占。重新安装或恢复克隆件需重新登记写入身份。
- 账号服务对 `register(requestId)` 幂等开通账号与个人网络，创建者取得首个有效成员资格。重复注册不能产生第二个网络。不同部署的同名账号互不可见。
- 新设备 `signIn → pending → active | rejected | expired`。已有审批权的任一设备核验申请后批准一次。双方不同时在线时，服务只保留限时申请和交给申请设备的密封授权包。申请只能领取一次，重试按请求 ID 取同一决议。最后一个管理员退出前需转移审批权或确认恢复能力。
- 已审批设备可通过目录 `POST /v1/directory/op` 的 `create_login_ticket`（输入与 `list_pending` 相同）签发短期一次性登录票据 `{ ok: true, ticket, expiresAt }`（`ticket` 为 32 随机字节的 64 位小写 hex，`expiresAt` 为服务端毫秒时间戳，仅存内存不落盘）。新设备通过 `redeem_login_ticket`（输入 `{ ticket, requestId, appId, deviceId, instanceId, displayName }`，禁止客户端指定 `accountId`/`networkId`）兑换票据，返回与 `sign_in` 相同并附加顶层 `accountId`、`networkId`；兑换仅发起待审批申请，走原有 `approve`/`claimDecision` 流程，授权前不分配任何凭证或监听资源。签发者撤权、退出或账号 `membershipEpoch` 变化时，已有票据立即失效。自托管目录必须先通过已有受信配置确立 `directoryUrl` 与 `issuerId`，链接不可覆盖目录或签发方。
- 同账号登录多个应用时复用登录体验。应用加入需要绑定到已批准的应用实例凭证，不能只凭传入的 `appId`。默认跨应用不枚举服务、不读数据、不借用密钥。宿主仅获得当前应用的授权上下文。
- 签出关闭本实例的公告、流与订阅，清理敏感缓存。撤销改变成员代次，推送到所有在线实例并立即中断相关流。授权过期后不可凭缓存继续访问。遗失全部设备时，账号恢复只能重建网络资格，应用数据恢复由宿主负责。
- 多个账号服务实例共享有序的成员变更记录。审批、撤销、恢复携带预期代次和请求 ID，冲突返回 `stale_membership` 及最新代次。不能确认最新授权时拒绝扩权。

## T2 · 可嵌入宿主接口

把 [设备发现](../cli/host.blood)、[握手与会话](../cli/transport.blood)、[链路复用](../cli/link_mux.blood) 的通用逻辑提取到 Blood 库。桌面、移动和 CLI 共用实现，保持现有独立客户端功能。复用 [移动端原生接入](../mobile/native/td_mobile.h) 的流适配经验。连接文件描述符已创建时仍可能握手失败，必须等 `ready`。

```text
Tandem.open(appId, profile, keyStore, policy) → Network
Network.account.register | signIn | createLoginTicket | redeemLoginTicket | approve | reject | revoke | recover | signOut
Network.join(networkId) → Membership
Network.publish(service, version, opaqueMetadata, handler) → Lease
Lease.update(metadata) | renew() | withdraw()
Network.watch(service, version, cursor?) → Subscription
Network.select(eligibleOffers, preferLocal, preferDirect, affinity?) → Route[]
Network.open(route, purpose, callerGrant, cancel) → Stream | OpenError
Network.observe() → Subscription
Network.close() → closed
Stream.read | write | shutdownWrite | cancel | close
```

新增版本化 C ABI 与 C、Swift、Kotlin/JNI、Rust、Bun 绑定。库与宿主同时装载其他 Blood 库时，验证线程进入与退出、符号隔离和句柄归属。初始化检查 ABI 主版本与能力位 `account`、`services`、`stream`、`observe`、`media`、`offlineDirect`。缺少能力返回 `unsupported`，不自动拉起外部进程。

网络实例、租约、流与订阅均为带代次的不透明句柄。宿主提供密钥存取句柄。控制事件用批量拉取或可取消通知，数据收发使用字节缓冲区，明确已消费长度、缓冲区不足与 `would_block`。串行化同方向写入，禁止在主线程等待。`close` 可重入，返回后不再回调，排队中的操作只完成一次。移动端恢复时先刷新凭证与目录，再接收新请求。

### 嵌入版的网络边界

`Network.open` 直接返回进程内的双向流或绑定层持有的本地套接字。宿主将自己的 HTTP、SSE、WebSocket、文件和媒体接到这条流。SDK 用普通应用网络权限连接目录、对端或密文中继。应用内的服务寻址不需要系统解析 `.tandem`。不得创建虚拟网卡、改路由、开启本地全局代理或要求安装独立客户端。

现有 [td_connect](../mobile/native/td_connect.c#L578) 用 `socketpair` 向调用方返回文件描述符，[iOS 桌面入口](../mobile/swift/remote_desktop.swift#L141) 和 [Android 桌面入口](../mobile/android/native/android.c#L33) 已采用这种连接方式。将它扩展成通用的受限命名服务流，移出对原始端口、桌面专用调用和 VPN 生命周期的依赖。

| 制品 | 包含 | 必须隔离 |
| --- | --- | --- |
| 嵌入式 SDK | 账号、服务目录、普通套接字、认证流、可选媒体与观测 | 不链接 `td_tun_*`，不依赖 `tunnel.start`、iOS Packet Tunnel 扩展、Android `VpnService` 或 VPN 授权界面 |
| Tandem 独立客户端的系统接入 | 供其他应用使用的域名、IP 包转发与分流 | [iOS 系统扩展](../mobile/extensions/tunnel/PacketTunnelProvider.swift)、[Android VPN 服务](../mobile/android/java/dev/yee94/tandem/TandemVpnService.java) 与 [TUN 适配器](../mobile/native/td_tun.c) 单独构建，依赖方向只能从此层到 SDK |

设备已有的 VPN、代理和企业网络策略照常生效。局域网访问受限时仅选择其他获准路径，不修改用户设置或绕过系统策略。必要的本地网络访问权限由宿主在实际使用时处理。应用挂起后不依赖 VPN 保活，恢复时复核身份、重订阅并交给宿主补缺。

## T3 · 命名服务和目录协议

新增服务目录。复用账号准入和设备发现，服务生命周期独立于设备生命周期。可见范围由发行方、账号、网络和应用共同限定。公告由发布者签发，业务信息放在宿主提供的加密 `opaqueMetadata` 中。协调服务只处理路由所需的不透明标识、有效期和版本。

```text
OfferKey = (issuerId, accountId, networkId, appId, deviceId, instanceId, service, offerId)
Offer = { key, major, features, membershipEpoch, generation, revision,
          expiresAt, opaqueMetadata }
Route = { offerKey, generation, revision, path, observedAt, expiresAt }
```

| 新增消息 | 方向 | 关键字段与语义 |
| --- | --- | --- |
| `publish` / `renew` / `withdraw` | 发布端 → 目录 | `requestId, offer, expectedGeneration`。发布分配代次，续期不改变身份，撤回只影响该服务 |
| `watch` | 调用端 → 目录 | `networkId, appId, service, major, cursor?`。只返回已获准范围 |
| `snapshot` | 目录 → 调用端 | `snapshotId, items, page, next?, cursor`。固定切点分页，读完再切换并补事件 |
| `added` / `changed` / `removed` | 目录 → 调用端 | `previousCursor, cursor, key, generation, revision, offer?`。删除保留最后代次，防止迟到公告恢复服务 |
| `stale` | SDK → 宿主 | `lastCursor, reason`。断档、过期或权限变化分开报告，不合成空列表 |
| `open` / `ready` / `reject` | 两端 SDK，经认证通道 | `openId, offerKey, generation, revision, purpose, callerGrant`。返回实际实例、协商能力或失败原因 |

新发布者重启时使用新代次。租约续期必须来自同一授权主体和实例。在线目录按服务过滤并提供可续读游标，旧游标失效返回 `cursor_expired`。跨页断线保留旧视图，不将部分结果标为完整。已知撤销与有效期优先于展示缓存。服务公告到期后不再接受新调用，续期失败不等同设备被撤销。过期、主动撤回与撤权必须能在事件中区分。

## T4 · 实例选择和调用阶段

宿主在调用方过滤授权、版本、进度、资源与健康状态。SDK 只能从传入的 `eligibleOffers` 选择。集合为空时返回 `unavailable`。同一可用等级按本机、已验证内网 TCP、IPv6 TCP、获准 UDP 直连、加密中继排序，同档优先稳定且近期成功的路径，再比较延迟、失败率和负载。相同时用稳定实例 ID 打破平局。网络变化后过期旧观测，避免小幅波动引起频繁切换。

只允许并行验证少量路径，复用单次验证与短期观测。`open` 不携带真实业务 payload。开流后目标重新检查服务代次、成员、调用凭证、用途和本地策略。本机路径也要执行同样检查。Tandem 不在宿主背后重新发送业务请求。

| 返回状态 | SDK 行为 | 宿主能否改选 |
| --- | --- | --- |
| `transportFailedBeforeDispatch` | 确认尚未提交业务字节，返回路径原因 | 可在原候选集合重选 |
| `stale_offer` / `unsupported` | 重新发现或报告能力不匹配 | 重做业务过滤后才可以 |
| `denied` / `revoked` / `cancelled` | 终止调用并释放资源 | 不允许自动改选 |
| `ready` | 绑定该服务实例和流，允许写入 | 尚未写入时可关闭重新选择 |
| `delivery_unknown` | 首次业务写入后不能确认交付，返回最后已知位置 | 查询业务回执，网络层不重试 |
| `route_changed` | 保持对端、流和交付顺序，报告旧路径与新路径 | 不启动第二次业务调用 |

## T5 · 传输、断网与远控

1. [中继准入](../cli/bridge.blood) 当前只接受 `host-v1` 或数值端口。新增协商范围 `service-v1`，两端把应用授权、服务实例、用途和版本绑定到受保护会话。沿用现有认证和加密实现。中继只匹配已建立的双方连接，不能代表客户端拨号。私有应用服务不允许降级为 `host-v1`、端口枚举或 SOCKS。Tandem 自有的通用端口功能独立保留。
2. 沿用 [TDP2](../transport/README.md) 的窗口、确认与切路。独立管理交互流、批量传输、媒体和输入的发送预算，大块同步不能耗尽控制通道。慢接收方触发背压。可靠数据不丢弃，无界队列不可接受。保留半关闭、取消、连接建立超时与失联检测，不为应用响应设置全局固定截止时间。
3. 当前协调连接关闭会结束直连。新增 `offlineDirect`，在有效的离线授权内允许已验证成员通过已知地址或本地发现建立、维持直连。发现地址仅作候选，仍核验身份与服务。凭证不可离线展期，撤销已知立即断开，最晚在有效期结束时停止。时钟异常或重启无法证明仍有效时要求在线复核。在线专用服务不能走离线授权。中继不可用且不能直连时返回不可用。
4. 复用 `screen-v1` 的输入序号、媒体分片、纠错、反馈和关键帧恢复。新增宿主可接入的原生媒体接口，提供可靠控制、可丢过期帧的媒体与有序输入。端点先协商编码和功能，媒体不可用时回可靠流。屏幕选择、系统同意、输入注入与锁屏由宿主控制。浏览器需有同一身份与命名服务语义的加密 WebSocket 接入，不能假设具备原生 TCP 或 UDP。

## T6 · 观测、交付和验收

`observe` 以流 ID 关联 `selected / ready / route_changed / degraded / closed`，包含服务代号、节点别名、原因、握手耗时、路径、各向业务字节与线路字节、重传和队列占用。原始路径、凭据、消息、完整 URL 和密钥材料不得入日志。统计有界保留，订阅者变慢可合并速率样本，不能漏报撤权和终态。

交付可独立安装的 SDK 制品、头文件、能力表、五端示例、账号和协调服务升级、容器、自托管说明、旧客户端兼容矩阵。维护 [开发与验证入口](../DEVELOPMENT.md)、[部署说明](../SELF_HOSTING.md) 和 [传输契约](../transport/README.md)。先交付 T1–T3，再打通 T4，最后验证 T5 与跨端制品。T6 指标从首次开流即采集。

| 验收 ID | 操作 | 判定 |
| --- | --- | --- |
| TN01 | 同一账号加入五台设备，关掉首台，两个应用各发布同名服务 | 无逐对配对，跨应用不可见。伪报应用 ID 无效。其他设备继续发现并互调 |
| TN02 | 同机两个实例、公告乱序、租约到期、断档重连 | 旧代次不覆盖新代次，分页断档重建不误删。卸载一项服务不影响另一项 |
| TN03 | 本机、直连与中继三个候选，依次停用，并模拟开流拒绝 | 选择顺序符合 T4。拒绝即停止。并行验证没有发出业务 payload |
| TN04 | 限制网络、断协调、授权到期、撤销设备 | 有效直连按策略保留，撤销或过期终止。在线专用访问失败关闭。没有未经授权的端口访问 |
| TN05 | 同一流切换路径，首次写后断线，取消与关闭并发 | 字节有序且不重复，未知交付不改投其他实例，关闭后无回调或句柄泄漏 |
| TN06 | 同时大文件、交互与桌面，模拟丢包、断开、重连 | 独立预算可测，输入不重复、不粘键，画面可恢复，反馈与实际路径一致 |
| TN07 | macOS、Windows、Linux、iOS、Android 与受限浏览器互通 | 应用无需安装独立客户端。SDK 未修改系统网络。移动端恢复、服务重启、ABI 不兼容均有确定结果 |
| TN08 | 真实宿主同时加载 Tandem 与 Folio，另跑独立应用和旧 CLI | 线程与符号互不干扰，撤销和服务隔离生效。现有客户端与自托管功能无回归 |
| TN09 | iOS、Android 最小宿主只链接嵌入版，在无 VPN 配置的真机分别验证直连、强制中继、远控和恢复 | 制品不含 VPN 扩展、服务声明或 TUN 入口。无授权弹窗、系统配置或虚拟网卡，服务流和媒体均可用 |
| TN10 | 保持现有其他 VPN 运行，切换 Wi-Fi 与蜂窝，再拒绝局域网访问 | 不替换或关闭已有 VPN，不改变其他应用路由。网络允许时经加密中继继续，否则明确报告不可用 |

验收记录须包含 SDK、服务端与宿主版本、设备和网络条件、脱敏路径事件、收发字节和实际断言。现有 CLI 测试和单机管道吞吐不能单独证明第三方宿主通过。

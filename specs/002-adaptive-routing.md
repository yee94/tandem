# Tandem 002 · 多中继与按质量选路

## 一、结论

1. 在 [001 的 T4–T6](001-embedded-network.md#t4--实例选择和调用阶段) 上增量扩展。宿主仍限定合格服务实例，Tandem 负责到同一实例的路径。文件工具、交互终端和媒体应用都能独立使用。
2. 允许直连、经一个中继、经两个互通中继竞争。源端选定有序路径，转发端只执行获准的下一跳。无需分发全网拓扑或开放任意 IP 转发。
3. **具备转发能力的节点默认开启中继，调用端默认允许使用中继。** 直连优先只决定候选顺序。先用只观测模式验证质量策略，不能把灰度开关当成用户关闭中继。
4. **仅在应用内选择已授权服务流的下一段连接。系统网络零改动，选路新增空闲心跳、探测、常驻连接和周期唤醒均为零。** 这是发布条件，适用于所有策略、设备转发、媒体及诊断模式。

沿用 [001 嵌入版边界](001-embedded-network.md#嵌入版的网络边界)。只使用宿主明确交给 SDK 的普通套接字和认证流。中继按流引用转发，禁止接管 IP 包、创建虚拟网卡、申请 VPN 权限、修改系统路由、DNS、代理或防火墙。禁止通过强绑物理接口、绕过代理或另行解析来规避现有 VPN、分流和企业策略。独立客户端的可选系统接入与本能力隔离。策略禁止全部候选时返回不可用。

```mermaid
flowchart LR
    subgraph Endpoint[调用设备]
        App[宿主限定目标]:::same --> Plan[★变更 比较候选路径]:::change
    end
    subgraph Control[协调服务]
        Registry[★新增 中继租约和邻接摘要]:::new
    end
    subgraph Data[加密数据通路]
        R1[★新增 入口中继]:::new --> R2[★新增 出口中继]:::new
        R2 --> D[目标实例]:::same
        R1 --> D
    end
    Registry -.-> Plan
    Plan --> R1
    Plan --> D
    classDef same fill:none,stroke:#969696
    classDef change fill:none,stroke:#da8b35
    classDef new fill:none,stroke:#27965d
```

目标通过已有认证通道接收开流邀请，按真实需求向出口建立出站流，适用于 NAT 后的设备。没有可用控制通道时保持未知，不能靠新增保活维持可达。现有 `sdk/network.ts` 的 relay 候选使用 `profile.directoryUrl`，`sdk/server.ts` 承载 `service-v1`。新部署分开中继身份、地址和目录身份，旧地址继续作为兼容候选。

## 二、发现和建立通路

沿用 `allowRelay` 总开关，新增设备转发偏好 `serveRelay`，两者缺省为真。总开关关闭时禁止使用和提供中继。单独关闭 `serveRelay` 仍可使用其他中继。旧配置明确关闭、管理员禁用、授权失效优先于缺省值。配置尚未读取或读取失败时不按缺省放行。重启、升级、切网及恢复不得重置选择。

默认参与范围限定为同一已授权网络和应用。运营中继仍须登记。设备通过已有公告发布转发资格，只在有效许可和真实流量到来时转发。无须逐台手动打开，无额外监听端口、空闲保活或后台唤醒。平台挂起、容量耗尽、旧版不支持须报告具体不可用原因，不能改写持久偏好。关闭时先在本机拒绝新建和在途提交，终止相关转发并撤回公告。新代次开启后拒绝旧许可、旧回调和迟到的 `ready`。

下表是新增的逻辑消息，字段为伪代码。沿用已认证的目录、成员撤销、流打开与端到端记录协议。仅双方协商 `relaySet/1` 后交换新消息，双中继另需两端及沿途节点支持 `relayChain/1`。

| 消息及方向 | payload | 约束 |
| --- | --- | --- |
| `advertise` 中继 → 目录 | `{relayId, generation, endpoints, capacityClass, allowedNetworks, expiresAt}` | 设备默认参与，受网络策略约束。睡眠、退出或超额时撤回或让已有公告失效 |
| `attach` 目标 → 出口 | `{instanceRef, generation, leaseRef, expiresAt}` | 随真实开流握手提交，复用既有租期上限，断开立即失效，不独立续租 |
| `adjacency` 入口 → 目录 | `{from, to, generation, rttBucket, pressure, ageMs}` | 只随现有业务事件按需附带有变化的摘要。方向独立，不定时上报或全网广播 |
| `candidates` 目录 → 源端 | `{targetRef, generation, ingress[], exits[], edges[], ttlMs}` | 随已有发现或开流响应返回有限子图。出口可由已授权公告提名，须在真实开流时确认目标已接入才能转发 |
| `reserve` 源端 → 入口 → 可选出口 | `{routeRef, targetRef, orderedRelayIds, cursor, grantRef, expiry, byteLimit}` | 现有授权服务签发短期许可，绑定网络、应用、双方、方向、代次及完整路径。逐跳验证前驱、自身位置、下一跳、额度和有效期 |
| `ready` / `reject` 原路返回 | `{routeRef, status, reason, retryAfterMs?}` | 成功后复用流层端点认证。探测无业务内容，不得以转发成功代替目标授权 |

入口出口间复用认证连接，按流限队列、公平调度并传递背压、取消和半关闭。拒绝重复节点、超过两台中继、未知目标及路径改写。额度按租户、设备、流和总出口同时限制。转发只接触端到端密文及必要路由元数据。禁止中继时连探测也不发。撤权或策略收紧立即关闭相关流并释放预留。目录离线时仅沿用有效许可，保留原有离线直连规则。

## 三、比较和切换

复用 `select / open / observe`，为调用方增加可选 `intent` 和只读估计。路径句柄只在本进程、当前网络代次有效。

```text
Intent = { goal: directFirst | interactive | bulk | realtime,
           direction: send | receive | duplex, expectedBytes?, maxRelays: 0..2 }
estimate(eligibleOffers, intent) -> [{ offerRef, routeRef, relayCount,
  setupMs?, rttMs?, goodputBps?, lossRatio?, jitterMs?, ageMs, confidence, reason }]
open(routeRef, intent?) -> existingStream
```

1. 先过滤授权、服务代次、媒体能力、用户策略、流量预算与可达性。健康流直接复用，不重算候选。需要建流时按已有摘要枚举直连、共同中继和相邻中继对。每端最多取 3 个候选中继，保留原兜底。仅为选中的路径建立缺少的连接，禁止预热备用出口或常驻中继全连接。
2. `estimate / select / observe` 只读本地状态，不能触发 I/O、定时器或刷新。复用真实握手、传输确认、队列和媒体反馈，区分应用首包与网络 RTT。按网络代次和方向共享通道样本，服务处理耗时另计。未走过的线路可以未知。默认只开一条路径，失败或达到已有建连降级条件后才沿用原有后备机制，不增加并发探测预算。并发调用共享验证结果，业务授权和数据仍独立。
3. `interactive` 比较建连加首个往返的耗时，复用连接的建连成本为零。`bulk` 比较建连、排队、往返和 `8 × bytes / goodputBps`，链路吞吐取端到端观测，预估上限取各段最小值。`realtime` 先满足媒体传输能力、码率和丢包预算，再比较帧龄与抖动。样本不足保留当前健康路径，否则沿用 T4。相近时选中继少的路径。
4. 新候选连续 3 个有效窗口预计改善 ≥20% 且距上次切换 ≥30 秒才提升优先级。断链或撤权立即处理。优先影响新流，长流只有现有协议能确认序号连续、旧路径排空时才迁移，否则显式结束并报告最后确认阶段。绝不重发业务请求。媒体另验帧序与控制通道，不能把可靠字节流当作低延迟媒体通道。

## 四、性能准入

**所有窗口和冷却时间在事件到达时计算。** 不为凑足三个样本发包，不为过期或切换启动计时器。网络变化只失效相关样本，下一次真实调用重新评估。没有新样本时允许继续使用健康路径，无法保证随时发现最快线路。

| 位置 | 执行约束 |
| --- | --- |
| 控制通道 | `advertise` 复用已有发布、变更和撤回。中继能力不创建独立租约时钟。保留必要的成员到期、撤销、原有服务续租及失联检测，不把业务流量当作授权续期 |
| 宿主 | `sdk/network.ts` 的 `startInterfaceWatcher` 在启用直监听时默认每 5 秒核对本地接口，`scheduleNextRenew` 按服务续租。前者属于本地检查，后者涉及网络。分别计基线。优先复用系统变化通知，保留必要兼容回退，不加第二套监听 |
| 数据通道 | 不按包选路、序列化日志或跨语言回调。计数复用现有传输统计，采样与决策只在开流、状态变化或已有反馈时发生。最后一个使用者退出时按原连接生命周期释放，不为排名延长存活 |
| 诊断 | 只读取有界快照及变化事件。无订阅者不构造明细。打开面板不能触发测速、重连、续租或提高采样频率。历史未知和已过期分开显示 |

T7 前先固定旧版基线。相同设备、网络、租期和业务脚本分别运行旧版、新版关闭、新版只观测、新版启用。记录端点和中继两侧的连接创建、控制帧类型与字节、定时唤醒来源、CPU 时间、内存峰值、能耗及业务 P50/P95/P99。以下任一项不满足即不放量，不能用弱网收益抵消健康路径的回退。

| 验收 | 放行条件 |
| --- | --- |
| 无 VPN、全隧道 VPN、分流 VPN、拒绝局域网、切网与挂起恢复 | 对照 001 TN09/TN10。检查嵌入制品、权限、系统网络配置和其他应用连接。VPN 保持原状态，禁止的流量不外发，允许的服务按原策略工作 |
| 2、5、20 个候选，登录稳定后空闲至少 30 分钟且跨两个续租周期，分别打开和关闭面板 | 新选路归因的心跳、测速包、额外续租、周期回调、空闲连接、额外控制字节均为 0。比较同条件总量，单列原有续租和系统流量。不得把开销转移给中继 |
| 健康直连、持续传输、媒体与并发开流 | 复用命中时额外握手和探测为 0。无新增逐包分配、无持续内存增长，吞吐、尾延迟、帧龄、CPU、能耗无可重复回退。结果不确定时补测，不默认通过 |
| 路径失败和撤权 | 原有检测与撤权时效不退化。仅在有实际需求时重选，取消后不残留重试、连接或后台任务 |

## 五、观测、交付和撤回

沿用 T6 的 `streamId` 与终态。新增 `route_evaluated {attemptRef, routeRef, relayCount, goal, candidateCount, decision, reason, sampleAgeMs, confidence, setupMs?, rttMs?, goodputBps?, queueMs?}`。`decision` 区分预测、验证、采用、保留、拒绝。原因至少区分 `policy_denied / stale / no_exit / over_quota / insufficient_samples / lower_cost / hold_down / failed`。授权调试时可读取短期路径别名与分段排队，普通观测无地址、凭据或稳定设备标识。端点业务字节和各跳线路字节分开计量。无计量能力返回未知。

| 顺序 | 归属与改动 | 独立验收 |
| --- | --- | --- |
| T7 | `embedded/routing.blood`、`observe.blood`、`tandem.h`、`bindings/`、`sdk/network.ts` 增量能力和估计值 | 固定样本回放，交互与大流量选择不同路径。仅观测模式不改变旧选择，不主动增加探测 |
| T8 | `sdk/server.ts`、`directory-host/`、原生连接宿主和 `SELF_HOSTING.md` 支持独立中继池、出站注册与单中继 | 独立部署目录和两台中继，两个 NAT 后端点通过共同出口通信。停一台能重选，旧端仍可用 |
| T9 | 数据面增加中继互联、设备默认转发和策略执行，SDK 与原生宿主共用路由规则 | 两端无共同出口时经双中继完成文件校验。注入环路、撤权、带宽超额、断链和重复帧，验证拒绝、资源回收与无重复投递 |
| T10 | `benchmarks/`、`embedded/routing_tests.blood`、`sdk/lan-multipath.test.ts` 与各端绑定 | 用独立回显、文件和媒体样例比较真实首包、吞吐、帧龄、探测字节及空闲唤醒。旧端、新端、混合部署分别留证 |

先关设备转发或把 `maxRelays` 降为 1，再恢复 `directFirst`。运维下线时先撤公告再排空，撤权不等待排空。关闭新能力不能扩大原策略允许的路径范围。

## 六、T7–T10 必须先通过的时序测试

在 `embedded/routing_tests.blood` 用可控单调时钟和明确输入驱动公开选路行为，在 `sdk/lan-multipath.test.ts` 同级用独立端点验证公开策略、流、观测和实际线路。每个编号先保留一个预期行为失败的最小用例，再实现该行为。撤权、迟到、切换均需反向排列与同刻执行。以本地策略提交为界，不能要求撤回已经发出的字节。

| 编号 | 给定的事件顺序 | 每一步要检查的结果 |
| --- | --- | --- |
| TR01 | 无显式配置的 A、R、B 入网，阻断直连，A 请求 B | R 自动成为候选，首个业务流经 R 到达一次。R 无正文权限。关闭流后无残留保活 |
| TR02 | 读配置未完成 → 读取失败 → 读到旧版关闭 → 重启 → 用户开启 | 前四步不公告、不转发。开启后只接受本代授权。单关设备转发仍能作为调用端使用中继 |
| TR03 | `reserve` → 关闭或撤权 → 迟到 `ready` → 重开 → 重复旧帧 | 关闭生效后旧流不再提交或转发，新代流可用，旧许可始终失效。总开关关闭也覆盖双中继 |
| TR04 | A→R1→R2→B，出口分别在预留前、认证后、首写后断开 | 写前可按策略换路，写后未知结果不重发。无环路、无遗留额度。跨应用、越跳和重复路径均拒绝 |
| TR05 | 旧网络握手未完成 → 切网 → 新路径成功 → 旧成功或旧失败迟到 | 只有新代路径生效。旧事件不污染质量或关闭新流。保留独立 VPN 和原有系统策略 |
| TR06 | 注入 2、3 个连续有效窗口及中途劣化，比较改善 19%、20%、21% 与冷却 29999、30000、30001 ms | 固定当前试验参数，仅连续 3 次达到阈值且冷却结束才提升新流优先级。无事件不唤醒，断链可立即降级 |
| TR07 | 乱序分段 → 路径切换 → 重复旧段 → 半关闭与取消交错 | 接收字节严格有序且不重复，终态一次。无续接能力时报告中断。关闭后无迟到业务回调 |
| TR08 | 2、5、20 节点默认开启 → 反复读估计和观测 → 空闲跨续租 → 挂起恢复 | 在端点和中继逐项核对第四节零增量。无全网拨号。慢订阅者仍能收到撤权与终态 |
| TR09 | 旧客户端与新出口混用 → 额度耗尽 → 恢复 → 目录短暂失联 | 不向旧端发送新帧，超额不接新流，不永久关闭偏好。授权到期后拒绝继续转发 |
| TR10 | 大流量传输占满出口 → 交互和媒体到达 → 丢包 → 取消大流量 | 预算隔离、队列有界、输入不重复、末帧不回退，释放后恢复吞吐。真实时延和帧龄另跑第四节实测 |

核心回归入口 `blood test --release embedded cli transport`，宿主入口 `bun test sdk/lan-multipath.test.ts sdk/network.test.ts`。新增同级测试须加入 `scripts/test.sh` 实际调用的测试集合。每次变更保留编号、事件序列、失败断言、修复后结果及原 TN01–TN10 相关回归。未实现的行只能标为待开发。

## 七、0.9.0 宿主接入契约

沿用 `sdk/network.ts` 的 `TandemNetwork.open`、`select`、`open`、`openRoutes`、`observe`。ABI 1.1 保留 1.0 的 `0x3f`，`sdk/native.ts` 新增 `TANDEM_CAP_ADAPTIVE_ROUTING = 0x40n`、`TANDEM_CAP_RELAY_SET = 0x80n`、`TANDEM_CAP_RELAY_CHAIN = 0x100n`，完整掩码 `0x1ffn`。实例 `network.capabilities: bigint` 为本地库实值。旧宿主或缺少对应位时沿用原接口，线路协商由 SDK 完成。

```ts
interface RouteIntent {
  goal: 'directFirst' | 'interactive' | 'bulk' | 'realtime'
  direction: 'send' | 'receive' | 'duplex'
  expectedBytes?: number
  maxRelays?: 0 | 1 | 2
}
interface RouteEstimate {
  offerKey: OfferKey
  sharedBudgetRef?: string // 同一个本地网络代次、同方向、同一入口或传统出口共享，直连省略
  offerRef: string
  routeRef: string
  path: RoutePath
  relayCount: 0 | 1 | 2
  setupMs?: number
  rttMs?: number
  goodputBps?: number
  queueMs?: number
  lossRatio?: number
  jitterMs?: number
  ageMs?: number
  confidence: number // 0..1
  reason: string
}
// NetworkPolicy 和 updatePolicy 的新增可选字段
interface AdaptivePolicy {
  serveRelay?: boolean // 默认 true，仍受 allowRelay 约束
  suspended?: boolean // 临时停转，不覆盖偏好
  routingMode?: 'off' | 'observe' | 'adaptive' // 默认 observe，仅控制质量排序
}
const costs = network.estimate(eligibleOffers, intent) // 同步 RouteEstimate[]
const routes = network.select(eligibleOffers, { preferDirect: true, intent })
const stream = await network.openRoutes(routes, purpose, callerGrant, signal)
await network.updatePolicy({ serveRelay: false })
```

`intent` 可省略。`Route` 增加 `routeRef?`、`relayCount?`，开流原样传回 Route。`observe()` 原事件保留，`kind === 'route_evaluated'` 追加第五节同名扁平字段，`decision` 取 `predicted | validated | adopted | retained | rejected`。`streamId` 关联实际尝试与终态。未知测量省略，普通诊断仅使用短期引用，禁止导出 `offerKey`。`network.relayStatus()` 同步返回 `{allowRelay, serveRelay, available, reason, activeFlows, wireBytesTx, wireBytesRx}`，计数仅含本机代转。无直连联调时 A、B 使用 `enableDirectListen:false`，R 保持原监听，目录 `link:false` 排除兼容中继。双中继可由目录 `allowRelayEdge(from: Principal, to: Principal): boolean` 限制有向可达边。生产环境沿用现有目录与原生 link 默认配置。

`sharedBudgetRef` 只供本地并发调度。设备路径取首个中继，兼容路径取已知出口，再按 `direction` 区分。同一入口去往多个目标共用一个预算，换网或重新打开实例后别名失效。不要持久化、跨进程比较或将它当作授权依据。

### Swift 与 Java 调用端

iOS 归档的 `bindings/swift/Sources/Tandem/TandemTransit.swift` 和 Android 归档的 `bindings/android/java/dev/yee94/tandem/TandemTransit.java` 提供单跳与双跳调用能力。每条已认证的事件连接使用一个 `TandemTransit`，宿主提供当前身份、原生签名与密封操作，以及现有目录和套接字通道。调用端无需监听入站连接。

1. 将目录事件交给 `onEvent`，请求快照前调用 `prepareSnapshot`。通过 `route` 取得与目标、版本、修订和端点匹配的候选。旧目录按协商结果沿用原有连接方式。
2. 在 `Route.open` 的接入回调里调用 `prepareOpen`，提交目录请求，再用 `admit` 校验响应。Swift 传入原始响应字节，Java 的 JSON 编解码器保留字段顺序。连接许可中的首跳，发送 `attach`，用 `accept` 校验返回的证明。
3. 只有确认业务尚未派发的接入故障才返回 Swift `Failure.unavailable` 或抛出 Java `Unavailable`。绑定按顺序检查目录中的前 12 条路径，去重后按需尝试。取消、撤权、验签失败和交付状态未知都结束当前操作。业务发送放在成功接入之后，使用 `sealHello` 向最终设备发起服务握手。
4. 网络权限或中继偏好变化时调用 `networkChanged`。事件连接结束或应用挂起时调用 `invalidate`，由宿主释放流和套接字。恢复时重新认证，旧候选不可复用。

### 目录租期与缓冲区

事件认证双方协商 `leaseDelta:1` 后，订阅的首次 `snapshot` 带 `leaseWatch:1`。真正提交的 `renew` 通过原事件通道发送 `{type:"lease",ref,until,cursor}`，`ref` 绑定作用域、服务、实例、报价和代次。观察端按服务与主版本更新缓存和 `watch` 的 `changed` 事件，允许缩短租期。`getCachedOffers(service,major=1)` 在缓存未变化时复用已提交的数组。最后一个本地订阅关闭后发送 `unwatch`。旧观察端、旧目录或旧原生库仍走 `directory_changed`。首次发布、内容更新和撤回按变更刷新，撤权直接移除失效服务。

ABI 1.1 的 `tandem_directory_op`、`tandem_network_op` 返回 `TANDEM_ERR_BUFFER_TOO_SMALL` 时，在同一句柄上用相同请求和 `out_needed` 容量连续取回原结果。多线程宿主须串行保护这两次调用。每个句柄至多保留一个待取结果，成功取回、改用另一请求或关闭句柄即释放。待取内容不进入持久目录。Bun 最多扩容一次。

### 双中继并发与实测

两个中继都声明 `multiplex:true` 时，入口按有序身份、实例、端点和代次复用在用的中间连接。第一条预约走已有 TCP 记录。后续子流使用独立编号和签名，每条流分别准入、计量、暂停与取消。背压期间每轮每条可写流最多转发 64 KiB，单流排队上限为 256 段或 4 MiB。最后一条流释放时关闭中间连接。未协商时逐流建立连接。

首个子流记录入口到出口的 TCP 建连耗时分桶。出口将变化的 `setupBucket` 和 `pressure` 捎在已有预约上。目录在同一有向边的后续候选中附加摘要和 `ageMs`，按代次隔离，120 秒失效。建连耗时与端到端 RTT 分开计，摘要不参与路径标识。实测范围见[验收记录](../benchmarks/adaptive-routing.md)。

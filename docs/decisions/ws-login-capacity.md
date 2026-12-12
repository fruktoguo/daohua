# 登录收发与后台展示刷新分离

- 时间：2026-12-07（UTC+08）；冻结基线 `cfef40207c098f481b1229948a081d28b6c133ea`。
- 边界：主仓登录和社交投影，不调整战斗、协议、存档、配表、连接池或容量阈值，不操作正式服。

## 决定

1. **登录只等权威步骤**：鉴权、实时策略快照、风险和设备准入、会话吊销复核、旧连接交接、离线储备、角色装载、首份快照及在线登记仍走原路径。世界/附近传音回放、社交首份视图、邮件和签到摘要由该会话在首份快照后有界读取；单个展示读取失败记日志，不关闭已经完成握手的连接。退出取消并回收这批读取，等待出站位置时不占非关键数据库读取额度。显式命令回执仍可靠，较旧的首屏结果不得覆盖已入队的新结果。
2. **纯存在感更新不读社交关系**：按[总纲 21 §21.1](../design/总纲/21-同道与组队系统.md#211-定位与边界)，每个会话保留最近成功入队的关系视图。上下线、换地点、换形象合并为一批通知，只刷新在线状态和附近投影，组队仲裁和持久关系更新保持独立。附近列表每批、每节点共享权威登记、展示道行和宗门前缀投影。关系、席位或回执仍完整读取；满队列未交付的视图不记成基线。保持原有 `SocialStateDto`。
3. **仅在分数还会改变时串行处理公共来源**：设备、主体、其他风险信号仍持排他事务锁；同 IP、网段在尚未达到策略阈值时仍排他，计数精确。现有 `account_risk_signals` 对同种信号每账号仅一行，运行期只新增或更新，不回收关联；若库中已有 `threshold + 1` 个不同账号，排除任一请求者后仍命中阈值，同一请求中的并发写不会改变风险分数。Hello 的这些网络信号可用同键 PostgreSQL 共享事务锁；注册及口令登录保持原有排他口径。进程内有界提示只决定先试哪种锁，绝不决定风险结果；共有锁下仍读库验证排除申请人后达阈值，未达则回滚再取排他锁，不升级已持共享锁。所有观测仍使用实时策略、完整权重和审计，不用客户端字段替换可信来源。
4. **先等本机相同的排他键再取池连接**：跨进程同样靠 PostgreSQL 锁；当锁后查询计数时，以 ReadCommitted 的新语句快照读取先前提交。Hello 的关联、审计和事务提交批量执行且同事务。角色装载的四席位方案实测未消除尾延迟，不纳入最终变更。

## 证据与取舍

- 独立回环门禁：100 路收到 100 份首快照、仅 28 个 Pong；500 路收到 273 份首快照、50 个 Pong，HelloAck P99 10.55 秒；2,000 冷算全部成功。PostgreSQL 同一秒采样最多 30 个连接等待 advisory 锁。代码中登记存在感连带等待附近会话逐个重建完整社交视图，且附属视图未发完时不接收 Ping/命令。逐段插桩确认 500 路 P99 约 12.12 秒消耗在同键本机排队，取池等待约 10 毫秒；单独风控 2.11 秒，混跑下过长的串行链才是剩余瓶颈。
- 2026-12-07 核对 [.NET 10 有界 Channel 契约](https://learn.microsoft.com/en-us/dotnet/core/extensions/channels)及本仓的 `OutboundSync`、`RefCountedGateMap`；
  核对 [Npgsql 10.0.3 池实现](https://github.com/npgsql/npgsql/blob/v10.0.3/src/Npgsql/PoolingDataSource.cs)、[Npgsql 连接参数](https://www.npgsql.org/doc/connection-string-parameters.html)与 [PostgreSQL 18 事务级 advisory 锁](https://www.postgresql.org/docs/18/explicit-locking.html#ADVISORY-LOCKS)；
  核对 [Read Committed 语句快照](https://www.postgresql.org/docs/18/transaction-iso.html#XACT-READ-COMMITTED)、[共享/排他锁实现](https://github.com/postgres/postgres/blob/REL_18_STABLE/src/backend/utils/adt/lockfuncs.c)与 [Npgsql 批处理契约](https://www.npgsql.org/doc/basic-usage.html#batching)；
  同时对照固定版本 `NpgsqlBatch` 和 `NpgsqlTransaction` 源码（提交状态取 `ReadyForQuery` 返回的事务状态）。沿用现有 .NET 10.0.14 / SDK 10.0.114，不引入依赖。账号策略纪律以[账号检测 §4–5](../backend/anti-multi-open.md#4-注册与登录事务)为准。
- 不扩大连接池或延长超时：两者不能消除同键事务和附近重读；不缓存、绕过风控或延后权威装载；不删首屏数据、不加协议字段或依赖新客户端来修复服务器阻塞。

## 验收

- 初始展示读停住时，已认证连接仍能处理 Ping/命令；纯存在感变化不查持久关系，正确保留跨节点好友、队伍及附近显示，未入队帧不推进基线。
- 风控跨会话和注册并发仍按权威顺序决策，租约取消不泄漏，连接与事务约束不变。
- `scripts/verify.sh --full`、本机正式宿主烟测、原 `scripts/capacity-target.sh --link-regression` 全通过（100/500 认证收发、HelloAck P99 ≤5 秒、2,000 冷补算）；通过后将修复带入最新版 C，并用独立 A/C 逐事件和逐场对账。报告本机结果，不将其当作正式服在线容量。

## 本机容量结果

2026-12-07 11:52（UTC+08），Windows Runner、PostgreSQL 18 独立回环库，使用原 `scripts/capacity-target.sh --link-regression`。共享风控首次整轮碰到本机 Docker 中止，报告未完成；下表为 Docker 恢复后重新实际运行的完整报告。

| 目标 | 快照 | 心跳回执 | 玩法回执 / 发送 | HelloAck P99 |
| ---: | ---: | ---: | ---: | ---: |
| 100 | 100 | 100 | 4,853 / 4,853 | 1.100 秒 |
| 500 | 500 | 500 | 21,975 / 21,975 | 3.907 秒 |

2,000 个一小时欠债冷补算全部完成，活跃窗口 20.89 秒。真实 PostgreSQL 的 13 项定向门禁通过，包括共享锁并行／退回排他、跨数据源额度、审计回滚、后台读阻塞时照常收发以及关系列锁下的存在感更新。本机结果不代替正式服固定规格验收。

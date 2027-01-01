# 道化太初 · ECS 业务开发规约

本文档是**在《道化太初》全局唯一执行架构（ECS + System Tag）上开发业务逻辑的权威规约**。架构总览见 `docs/backend/logic-development-guide.md`、`docs/backend/domain-data-architecture.md` 与 [正式运行时 ECS System Tag 架构规约](../decisions/production-system-tag-port.md)；本文只管"怎么在 ECS 上正确写业务"。

> **全局唯一实现硬规则**：`src/Ecs` 的 ECS + System Tag 架构（142 个独立 System：13 个 `IUpdate` 帧主骨架 + 129 个经 93 种 `ISystemTag` 段内精确派发的业务 System，含 17 个 `YuoHybridSystem2C1S` 战斗反应）是《道化太初》全部玩法、行动、组队、PVE/PVP 战斗与冷挂机补算的唯一实现。后续全部玩法、战斗与行动改动必须直接落在现行 ECS 组件与 System Tag 上，**禁止新增过程式非-ECS 旁路、内联战斗备用路径或回写历史过程式逻辑**。

## 0. 分层定位速查

| 层 | 位置 | 职责 | 禁止 |
| --- | --- | --- | --- |
| 领域原语 | `src/Domain` | POCO 状态、配表、公式、编解码、聚合、持久化 DTO、触发器契约（`PendingCombatTrigger`/`ICombatTriggerSink` 接口） | ASP.NET/DB/宿主/`YuoEntity` 等运行时对象 |
| ECS 执行 | `src/Ecs` | 全局唯一执行层：组件、分片、行动管线与 142 个独立 System（13 个 `IUpdate` 主骨架 + 129 个经 93 种 `ISystemTag` 派发的业务 System，含 17 个 `YuoHybridSystem2C1S` 战斗反应）；行动与战斗规则本体全部驻留于此 | DB/网络/宿主引用、非-ECS 过程式旁路 |
| 宿主适配 | `src/Server`（`EcsPlayerRuntimeAdapter`、`Program`）| 命令路由、会话、持久化边界 | 直接持有 `PlayerAggregate`/`YuoEntity` |
| 共享边界 | `src/Server.Clean`（编译 `src/Server/Clean/**`）| 仓储、DTO 映射、Worker | 领域规则 |
| 内核 | `vendor/YuoCore`（唯一生产运行时内核 submodule）| ECS/Fiber/HybridSystem/Tag 框架原语 | 本仓任务默认不改 |
| 计算节点 | `src/ComputeNode` | 冷挂机补算：Decode→`EcsWorldShard`→`RunPlayerOnceAsync`→Encode | 生产数据库/宿主引用 |

依赖方向：`Server → src/Ecs + Server.Clean + Domain + Protocol + YuoCore`；`src/Ecs → Domain + YuoCore`；`Domain → YuoCore(Abstractions/Ecs)`。禁止反向与循环。

## 1. 实体与组件模型

### 1.1 实体分类（`EcsWorldShard` 内）

| 实体 | 组件集 | 生命周期 |
| --- | --- | --- |
| 玩家 | `PlayerIdentity`/`Progression`/`World`/`Combat`/`Resources`/`Stats`/`Loadout`/`Buff`/`ActionQueue`/`Inventory`/`Economy`/`Settings`/`Duel`/`PlayerStatsInbox`/`PlayerActionQueueMutation`/`EcsActionExecution`；战中加挂 `Combatant`/`SkillState`/`Buff`/`CombatTriggerInbox`/reactive buff 标记 | `CreatePlayer`/`RemovePlayer` |
| 地图节点 | `MapNode`/`NodeBuilding`/`NodePopulation` | `CreateMapNode` |
| 怪物 | `MonsterIdentity`/`Combatant`/`SkillState`/`Buff`/`DropProfile`/`CombatTriggerInbox`/reactive buff 标记 | `CreateMonster`/遭遇销毁 |
| 遭遇 | `CombatEncounter`/`CombatLog` | `CreateEncounter`/战斗结束销毁 |
| 世界主实体 | `EcsClockComponent`（`WorldMain`） | 分片构造即建 |

`CombatantComponent.State` 持有 `CombatantState` POCO 引用（战斗结算的权威运行态）；`CombatantState.EntityId` 在挂接时回填实体标识，`CombatEncounterState.TriggerSink` 装配实体派发器——两字段均为运行时不序列化。

`CombatantComponent.Stats`/`CombatantId`、`SkillStateComponent` 的技能/冷却/吟唱游标与 `BuffComponent.Active` 均直接读取这一份 `CombatantState`；刷新属性、恢复遭遇或替换单位状态后，组件视图自动跟随。不得另建列表、面板副本或双写同步。战内 Buff 变更只走 `CombatantState` 受控变更器（`SetBuff`/`AddBuff`/`RemoveBuffsWhere`/`ReplaceBuffs`，变更即失效通道聚合缓存与 `EffectiveStats` 折叠缓存）；`Buffs` 与 `BuffComponent.Active` 均为只读视图，禁止绕过变更器修改列表（效果通道模型见 [总纲 07 §7.9.5.3](../design/总纲/07-战斗数值与内视规约.md)）。

遭遇释放时一并移除玩家的战斗单位、技能/Buff 视图、触发信箱及反应能力标记；下一遭遇重新装配。玩家持久化分段 `PlayerCombat`/`PlayerBuff` 不受此运行时组件生命周期影响。

### 1.2 玩家组件 vs 聚合分段

- ECS 组件是**常驻权威状态**；`PlayerAggregate` 只在命令边界内经 `MutatePlayer` 包装为短命视图，分段与队列直接引用组件中的 POCO，仅回写头部标量；不存在完整快照往返。
- `PlayerSectionKind` 八分段与组件一一对应；`PlayerInventoryComponent`（资产余额镜像）不进聚合——资产真源仍是 `AssetWallet`+`economy.*`。
- 新增持久化玩家状态时：先决定归属 `PlayerSectionKind`，再在对应组件落字段，聚合↔组件映射在 `ApplyAggregateState`/`ExportSnapshotCore` 内维护。

## 2. 并发与所有权铁律

1. **分片单写者**。玩家按 `PlayerId` 稳定路由到 `EcsWorldShard`。同步命令和导出在 `ExecuteOwned` 中持有分片，推进及邮箱工作在同一份所有权下进入 `YuoFiber`。不要从外部直接读写组件，也不要在回调里再次向本分片申请所有权。System 直接使用传入的组件，命令回调使用传入的聚合。需要后续操作时等本次调用返回，再从外部投递。
   仅在分片已被占用时判断重入。同步所有者按线程识别，异步工作按当前 Fiber 识别。独立排空邮箱时若分片空闲，当前 Fiber 仍可同步建战。遇到自行等待时，在排队前失败。整服推进和释放前先检查涉及的分片，避免执行到一半才发现重入。释放所有权只通知等待者，恢复执行并成功领取分片后才能访问实体。
2. **跨边界不持引用**：`EcsPlayerRuntimeAdapter`、WS/HTTP 层、其它分片不得缓存 `YuoEntity`/`YuoComponent`/`PlayerAggregate` 引用；跨边界一律传数据（DTO、快照、值）。
3. **玩家级 gate**：适配器对同一 `playerId` 的命令与推进以 `SemaphoreSlim` 串行；分片所有权 gate 为兜底，不得依赖 Fiber 调度巧合。批次取得 gate 后必须重新确认玩家仍已加载且目标时刻晚于当前时钟；只能推进实际持有 gate 的玩家，不能用全世界 Tick 包含本批开始后新加载的实体。装载失败必须清理部分建立的缓存/实体并归还已知未隔离的租约，提交结局未知的 fenced 玩家例外保留恢复证据。
4. **多实例租约闸门**：`IPlayerOwnershipStore`/`game.player_runtime_leases` 是跨实例写保护——加载 `Acquire`、命令/推进/刷盘前去抖 `Renew`（lease/3）、卸载 `Release`；丢失即 `PlayerOwnershipLostException` fail-closed 并逐出实体。新增"加载玩家/遍历已加载玩家"的路径都必须走同一闸门，不得绕过。
5. **活动实体过滤**：逐玩家 Tick 前 `World.SetActiveEntities(玩家+遭遇)`、`finally` 清除；新增 `IUpdate` 系统必须遵守 `ShouldUpdate` 或战斗活动闸门。显式指定实体的同步业务 tag 只消费当前负载，不能套用 Update 的跳过闸门，否则命令和批量路径会漏执行。
6. **`EcsClockComponent` 三开关**：`ActivePlayerId`（当前活动玩家）、`SkipWorldUpdate`（本 tick 是否整体跳过世界系统）、`SkipWorldUpdateEntities`（批量管线计数）——语义由 shard 管理，业务代码只读不改。

## 3. 业务命令开发（`MutatePlayer` 通道）

命令路由在 `src/Server/EcsPlayerRuntimeAdapter.cs` `ExecuteAsync` 的 `switch (command)`。新增命令的标准形态：

```csharp
case "biz.someCommand":
    var touched = _runtime.MutatePlayer(playerId, aggregate =>
    {
        // 1) 领域校验（快速失败，异常向上抛）
        // 2) 领域操作：直接调 Domain 原语 / 聚合方法
        // 3) 需要钱包副作用时同步 wallet 并在事务内提交
        aggregate.MarkDirty(PlayerSectionKind.Xxx); // 精确到段
    });
    // touched = 本次变更新增脏标记差集 → 回执 delta 窄化编码
```

规则：

- **属性输入修订号随组件状态存活**：`MutatePlayer` 视图直接修改组件持有的分段；版本化集合与输入修订号不重建、不回退。`WireAttributesChanged` 与 `AttributeRevision` 依赖其单调性，不得绕过所有权通道手写头字段。
- **脏标记用 `MarkDirty`/`DirtySectionMarks` 流水号差集**，不是脏集合差集：已脏分段再次被触及也必须计入 `TouchedSections`（回执窄化依赖）。
- **资产副作用**（物品/灵石/装备实例）走 `AssetWallet` + `economy.*` 事务通道；消耗/奖励来源分段、模拟时钟与命令回执必须随资产事务原子写入 durable 队列。纯模拟时钟推进也必须留下 durable 状态，不依赖事后脏龄刷盘。提交只编码实际脏分段，禁止先全量编码再过滤造成无关分段热路径分配；该优化不改变 durable 提交频率、原子性或业务时钟。
- **失败恢复**：请求前冻结快照与 DirtySections 集合；确定未提交时恢复该快照和集合，DirtySectionMarks 流水号始终单调不回退。提交结果未知必须以原幂等键核验，仍不明确则 fail-closed，不能盲目回滚后继续写。成功事务仅确认真正写入的脏段。
- `SyncAssetBalances`/`SyncWalletAfterCommit` 对齐内存镜像；聚合内**永不**存资产。
- **幂等回执**：写命令必须接 `requestId` 幂等检查；`ShouldPersistReceipt` 语义与原聚合运行时一致（回执仅在携带脏段/状态变化时落库）。
- **决斗/遭遇副作用**：需要弃战路由时用 `destroyEncounters: true` + `RouteDuelForfeit`，不得手写销毁。
- **不确定性的新命令一律复用 `MutatePlayer`**；只有纯队列/状态操作（入队、移除、presence）才允许直接走 ECS 原语（`EnqueueAction`/`RemoveAction`/`SetPresence`）。
- 新增命令必须同步：`ExecuteAsync` 路由 → 协议 DTO（`src/Protocol`）→ 前端契约检查（`check-frontend-contracts.mjs`）→ `Ecs.Tests`/`Server.Tests` 回归。

## 4. 推进与管线

### 4.1 请求级管线（`EcsActionPipeline`）

一次玩家推进 = `BeginRequest(entity, catalog, target)` → Fiber Tick 内按边界驱动系统顺序：`ActionClock(100) → ActionQueue(200) → Gathering/Crafting → Boundary/Travel → TimedYield → CombatBoundary → CombatYield → PlayerClockCommit`。管线游标 `_cursor` 即玩家的业务时钟；规则实现由对应 ECS System、`ActionExecutionRules.*` 和 `CombatActionRules` 持有，`EcsActionPipeline` 只提供工作区和提交边界。

### 4.2 不变量（违反即 `DomainException`，不得静默）

- `NextBoundaryAt` 单调不退；单窗口队列转移超过 `MaxTransitionsPerAdvance`（`100,000`）或单次跨多窗口请求推进超过 `MaxRequestStepsPerAdvance`（`1,000,000`，含批量 `BulkStepCount`）即失败。
- **亚 tick 残差**：`DateTimeOffset` 是 100ns 量化，`double` 余量转时间戳可能零进展——步长按 `min(remaining, needed)` 逻辑量消费，`frameTarget >= windowEnd` 时亚 tick 残差强制归零。新增推进路径必须遵守同一口径，禁止从量化时间戳反复反推剩余预算。
- `RemainingRepeats == -1` 无限循环绝不出队。
- 随机数顺序、快照导出顺序、脏段语义与聚合运行时逐位一致。

### 4.3 批量推进资格（`CanBulkAdvance`）

仅"无战斗的计时行动"（Exploration/Alchemy，`ExecutionKind.Timed`，无存活遭遇、非战斗中）允许合并自然窗口直推；战斗/旅行/跨类型行动必须回到完整系统顺序。新增行动类型若在 `Timed` 家族，先评估是否可安全 bulk：凡会改随机数序列或边界次序的均不可。

## 5. 系统编写规则

```csharp
[SystemOrder(NNN)]   // 固定同一 tag 的订阅者顺序；跨 tag 的顺序由调用调度器决定
public sealed class MySystem : YuoSystem<MyComponent>, IUpdate
{
    public override void Run(MyComponent comp)
    {
        if (!EcsSystemContext.ShouldUpdate(comp.Entity)) return;          // 活动集/SkipWorldUpdate 闸门
        using var m = RuntimeInstrumentation.MeasureCurrent("ecs.system.run.MySystem"); // 编译期可剔除
        // ... comp.Entity.GetComponent<OtherComponent>()
    }
}
```

- Update 系统当前以一个主组件参与调度；需按实体能力选择的同步 tag System 可声明多个泛型组件，只有组件交集完整的实体参与。跨组件读取经 `Entity.GetComponent<T>`（稠密索引直查）。
- 系统内**禁止** `Dictionary<Type,…>` 派发、反射扫描、每实体分配；迭代期增删组件走内核待决缓冲（`AddComponent`/`RemoveComponent` 已安全），不得直接改 `Entities` 集合。
- 内核 `CloseSystemTry=false` 时隔离异常；道化分片显式设置 `CloseSystemTry=true`，System 异常必须向上传递给请求失败和事务恢复路径。业务不变量失败应抛 `DomainException`，不允许吞掉。
- 新阶段名同步 `BenchStageReports.Known`；观测埋点必须走 `RuntimeInstrumentation`/`YuoCoreTrace`（`DAOHUA_OBSERVE_OFF`/`YUOCORE_TRACE_OFF` 下零指令），禁止自造计时器。

## 5.5 战斗触发器域（`RunSystem<tag>` 段内派发，不进 Update 序列）

战斗命中等结算点产出的反应效果统一走**ECS 实体触发器派发**，不走每拍扫描，也不存在非-ECS 内联备用路径：

```text
ResolveAttack 落账
  → encounter.PendingTriggers 入队（先攻击者，再受击者。友伤仅入队攻击者）
  → EcsCombatTriggerSink.Drain：RunSystem<IOnHitTrigger>(unitEntity)
  → 按 SystemOrder 同步消费，敌方受击按持有者逐人响应
  → 主事件灵力回填 + 衍生事件按序并入
（UpdateOutcome 永远在触发器结算之后 → OnHitHeal 可救活自己）
```

- **唯一实体派发口径**：个人战斗、组队会话、PVP 斗法与冷挂机补算统一在所属 `YuoWorld` 内经 `EcsCombatTriggerSink` 与 `RunSystem<IOnHitTrigger>` 派发；主事件补写与衍生事件顺序由 `CombatHitEventSettlement` 统一维护，禁止任何非-ECS 旁路或过程式回调。
- **命中值标记与动态阵盘。** 每个独立反应在 `CombatReactionSystem<TMarker>` 中声明 `Side`、`Applies`、`React` 及对应 Tag。稳定资格在挂接、面板刷新和恢复时同步。天雷、血煞、镇岳各有标记，按作用侧更新。反伤可能被战中状态临时授予，订阅读取当时的有效面板。值标记不复制数值，不进存档。
- **共享事件的边界**：阵容逐人播种与第零秒开战分开；出手后先震击，再对主动术法末跳结算完成奖励。受击者在反伤、威胁之后通知敌方逐人响应 `ICombatEnemyHit`，最后自身镇岳反震。承伤走 `ICombatDamageSettled`，实扣气血、含盾外来受击与对侧有效受击分开，使用 `XuyiDamageComponent`、`JianjueDamageComponent`、`QingtianDamageComponent`。周期维持、整秒末、阵法执行在各自相位按单位共享派发。写入用 `ICombatStackBuff`，即时和波末共用叠层命令。
- **条件特质按需监听**：入战时定格特质 ID/等级并挂接 `CombatTraitListeners`；战中修改不改变本场特质与监听，下一场入战才生效。已挂接的遭遇始终发布实际存活人数变化，特质消费者仅通知已挂检查器，无绑定时不统计人数。单人战斗面板刷新与快照恢复统一使用本场 `CombatTraitState` 参与属性解析，恢复时从持久化定格重建绑定；新增条件特质按入战激活 ID 注册，不往死亡/复活入口追加全员 ID 检查。
- **新增触发器检查。** 先复用同一机制的规则与配表。已有时机和范围能表达的独立响应，增加匹配的 System 与组件即可。需要强制确认时使用该范围已有的回执机制。无需在派发点维护类型清单、资格枚举或固定位号。用真实效果、移除能力和禁用具体 System 的用例证明行为。
- **RNG 与顺序**：触发器随机数走 `context.NextRoll()`（通道 64+，与核心结算 0~15 隔离）；消费顺序 = 入队顺序 + `SystemOrder`，无字典序。
- **负载传递**：`CombatTriggerInboxComponent.Trigger` 是命中派发的唯一通道，`finally` 恢复外层负载与消费位。触发器不得直接改变边界时刻表（只可改数值与队列内容）。
- **`CombatEvent` 字段语义**：主事件在触发器结算完成后补写灵力，独立治疗事件由结算点写入。反伤与气血汲取事件按序跟在主事件之后，反伤记录结算时的灵力与护盾且不回流触发；气血汲取携带治疗量与原技能标识。

## 5.6 结算统计（同步 tag）

行动、战斗、消耗品和成长规则在完成结算后提交 `PlayerStatsDelta`，只携带实际入账量。禁止传入任意账本修改委托，禁止由统计 System 再次计算或发放奖励。

```text
结算完成 → IPlayerStatsSink.Record
  → PlayerStatsInboxComponent 借用增量和请求上下文
  → RunSystem<IRecordPlayerStats>(玩家实体)
  → ActionStatsSystem(100) → OfflineStatsSystem(200) → DailyStatsSystem(300)
  → finally 清空信箱引用
```

- 行动账本只有在已建账时写入；离线账本仅 `Presence == Offline` 写入；每日账本先按 UTC+8 自然日切桶，再写入。
- 三账本由 `IRecordPlayerStats` 扇出的 3 个 System 按同一源集合顺序累加（字段增量算法唯一收口于 `PlayerStatsDelta.ApplyTo`），最后标记 `Duel` 脏段。命令视图、普通推进与批量推进全部走同一同步 sink。
- 新统计字段必须同步补齐 `PlayerStatsDelta` 增量与账本序列化契约；信箱是运行时工作状态，不进入存档，也不得跨 tick 保留奖励集合或命令上下文。

## 5.7 战斗相位规则本体

`CombatEventAdvanceSystem` 保持自然边界与批量窗口。通用相位编排周期效果、出手、复活与终局，具体副作用通过强类型 `ISystemTag` 在段内同步派发给周期、技能、用品、写入及反应等专用 System。斗法的同刻波内先决策后落账，期间的 Buff 写入使用值型负载按原序在波末消费；禁止在 ECS 之外另写独立战斗调度循环。参见 [正式运行时 ECS System Tag 架构规约](../decisions/production-system-tag-port.md)。

玩家与怪物出手 System 共用 `CombatActSystem` 的技能起手、施放、普攻入账及命中反应规则。目标选择、随机抽样和纯伤害公式作为无副作用算法由 System 调用，不由外部过程式方法直接改写战态。

同刻顺序由边界调度器明确决定：Buff → 复活 → 玩家 → 按索引逐敌 → 倒地 → 终局。一次命中必须立即处理反应，再决定后续单位是否能出手。`PhaseContext` 只在同步派发期间挂在遭遇组件上，返回或异常时均清空；不得改成逐相位外层 tick。

## 5.8 队列变更（同步 tag）

`PlayerActionQueueMutation` 统一表达入队、优先插队、取消、调序、轮转和轮完成。命令视图与行动上下文均提交同一负载，不得直接增删 `Actions` 或另写次数裁决。

```text
PlayerActionQueueMutationComponent.Work.Begin
  → RunSystem<IPlayerActionQueueMutation>(玩家实体)
  → Prepare(100) → Recovery(110) → ReportArchive(120) → Apply(130) → CombatRelease(140)
  → finally Work.End
```

- `PlayerActionQueueRules` 持有唯一的参数校验/归一化、结构变更和轮完成裁决；`IPlayerActionQueueMutation` 扇出的 5 个阶段 System 分别承担预处理、最低气血恢复、账本归档、队首激活与版本/脏段提交、命令遭遇释放。
- 普通入队先保持 `Pending`，由行动准备激活；优先插队归一为一次，复制参数、归档同类旧实例并立即成为队首。`EnqueueAction` 复用同一规则，不能另留宽松校验。
- `RecordCompletedRound` 只递减正数重复；`FinishActionRound` 只有剩余次数为 0 才离队或循环。无限重复不得因轮完成出队，有限循环继续使用原实例和账本。
- 命令切换队首立即释放旧遭遇；正在推进的战斗会话继续在既有 Yield 清理点释放，不能提前销毁尚需消费结果的状态。
- 工作区按需建立并复用，返回后清空借用状态，不进入协议或存档。

## 6. 持久化与快照边界

- `ExportSnapshot`/`RestorePlayer`/`PlayerStateDocument` 是唯一序列化通道；新增持久化字段必须落 section 编码 + 文档字段 + 测试金色样本。
- `StateVersion`、`DirtyMarks`、`AttributeRevision` 与版本化列表计数随组件状态单调存活；快照恢复、视图命令和队列操作必须保住该语义。
- 签到等外部入账不推进 `StateVersion`。服务端在玩家门内采集 `PlayerRuntimeSnapshot` 时记录钱包顺序，`with` 只投影同一次采集，重读钱包须生成新快照。迟到的同版通知仍交付位置、队列和命令回执，但不能倒写已送达的余额。采集顺序只在进程内使用，不入存档或网络协议。
- 脏段写回失败要保留可恢复证据；`AcknowledgeDirtySections`/`RestoreDirtySections` 只调集合，**不回退流水号**。
- 刷盘死信退出调度，不退出权威判断。仍未被同玩家、同分段的更高版本代替的死信，阻断单人分段读取、完整加载及冷算冻结/写回；批量派生读取须隔离该玩家，不回退旧分段，也不阻断其他玩家。不能拿全局提交头或其他分段的版本当代替凭据。更高替代载荷必须满足当前 schema、完整性与 JSON 形状；仅当符合要求的更高版本实际落盘，留存任务才允许按龄清理旧死信。
- 资产检查点一旦确认 durable（含幂等命中），即越过本玩家和外层批次的回滚边界。已入账的缓冲不能恢复；后续钱包同步失败只能重读权威余额，不能重新提交旧缓冲。
- 续租在取得身份和租约行锁后按数据库墙钟判定；若已经到期，不得续活旧实体。过期租约留存以锁定后的行重新判定。
- 未知提交的恢复只查询既有持久化事实。查不到不是回滚凭据，不得自动补交旧请求；失租时淘汰本地实体，保留诊断。核实已提交后也必须重新取得有效所有权并重载，不能复用旧实体。
- `SnapshotUpdated` 推送仅在 `SimulationResult.Changed` 为真时发出；空闲玩家不得推 delta。

## 7. 新功能落地 checklist

| 场景 | 步骤 |
| --- | --- |
| 新命令 | 协议 DTO → `ExecuteAsync` case（`MutatePlayer`）→ 幂等/脏段差集 → 前端契约 → `Ecs.Tests`+`Server.Tests` |
| 新行动类型 | `config/game-data` 配表 + `ActionKind`/`ExecutionKind` → 管线边界接入 → bulk 资格评估 → parity/金色测试 |
| 新玩家持久化状态 | `PlayerSectionKind` 归属 → 组件字段 → 聚合映射双向 → `MarkDirty` 点 → 快照编码 → roundtrip 测试 |
| 新系统 | 组件归属 → `YuoSystem<T>`（优先走 `ISystemTag` 段内派发，非主骨架不进 `IUpdate`）+ `SystemOrder` → 埋点 → `Ecs.Tests` 系统级用例 |
| 新战斗触发器 | 先核对[时机和接收者](../decisions/production-system-tag-port.md)，再选择已有 Tag、状态组件、顺序和回执。参考 [SystemTagContractTests](../../tests/Ecs.Tests/SystemTagContractTests.cs) 验证按能力响应、遗漏和重入。 |
| 新实体类别 | 组件组合 + `CreateXxx`/`RemoveXxx` 分片 API + 生命周期测试 |
| 性能改动 | 先测 baseline（`bench-verify.sh`/`bench-matrix.sh`），结论必须附数据；热路径改动跑 `Ecs.Tests` 全量 |

## 8. 验证门禁

- `scripts/verify.sh`：最小完整门禁（构建+三测试套件+DataTool+compose）。
- `tests/Ecs.Tests`：ECS 运行时/适配器边界回归（30+ 用例）；`tests/Domain.Tests`：领域纯逻辑；`tests/Server.Tests`：宿主+PG 集成（需 `DAOHUA_MARKET_TEST_CONNECTION`）。
- 内核改动（`vendor/YuoCore`）先读其 `AGENTS.md` 规范链；内核测试 `YuoCore.Game.Tests`/`Runtime.Tests` 必须全绿；submodule 本地提交不推送，父仓只更新 gitlink + `CORE_SHA` 钉。

## 9. 行动参与会话（TASK-20261009-05）

- `ActionParticipationSessionEngine` 是独立会话的唯一战斗推进入口，持有冻结名册与当前战斗检查点；成员行动管线遇到参与引用时等待，不恢复/推进同场遭遇，也不重复计算战间回复。
- 会话与玩家分片各自串行；会话不得同步获取成员 gate。推进检查点和成员收件箱先 durable，再由 `EcsPlayerRuntimeAdapter` 在玩家门内消费个人增量。
- 消费只通过 `ApplyActionParticipationSettlement`，同序号不重奖；资产、玩家分段与收件箱回执原子提交。保留事件时刻、原账本统计入口与个人装配/设置。
- 会话独立于队长/队伍生命周期；服务重启从检查点恢复，成员加载必须先消费结束结算再推进后续个人行动。
- 战斗消耗品槽位只冻结配置与时钟，不冻结库存。会话引擎以显式工作钱包同步判定，Online 实耗由宿主随检查点提交，Offline 仅减检查点储备；药品、符箓、阵法统一处理。实时资产变更先推进在线会话，离线交易不逐笔唤醒批算。开场只判定一次，恢复/零时长同步不得重复判定；模式切换保留战斗、冷却和持续效果时钟，成员 inbox 不重复扣已由会话提交的物品。
- **事件驱动消耗品调度**：消耗品判定采用事件驱动（`ConsumableScheduleMode.EventDriven`，唯一生产口径），在战斗入场同刻及每个自然边界收尾相位落地后，经 `CombatBoundaryWakeWindow` 与 `ICombatBoundaryWakePhase`（`CombatBoundaryWakeSystem`）同刻级联复查，槽位冷却/持续到期入窗口唤醒边界；战外相位不判定。
  - 判定与扣血/回蓝/雷击符伤害直接读写存活 `CombatEncounterState`，不读窗口起点文档快照；单人 ECS 管线、斗法与组队会话共用同一边界集合。
- **统一触发器唤醒底座**（TASK-20261112-15）：技能槽与消耗品槽共用「条件 → 依赖事实 → 订阅唤醒 → 求值」一条实现——`TriggerWakePlanner` 将每条（对象, 条件）词表折算为 `SlotWakeMask` 订阅位（词表外一律全量兜底，防止漏注册导致永不唤醒）。
  - `CombatBoundaryWakeWindow` 内嵌 `CombatFactTracker` 逐边界 diff 存活战态产出 `CombatFactDelta`，首趟只唤醒订阅位命中的槽位，级联后续趟全量复查；消耗品每槽另带 `External` 兜底位与雷击符灵力门槛通道。
  - 技能槽判定缓存在 `CombatantState.SkillWakePending/SkillTriggerVerdicts` 上逐槽累积，仅 `encounter.WakeTracking` 为真时复用；目标按出手计数重掷，故 `SkillVerdictTargets` 引用不一致即重评。冷却/持续到期走 `PendingConsumableWake` 精确唤醒边界；战斗时钟条件订阅 `Elapsed` 位。新增条件须先注册 `SkillTriggerEvaluator` 词表并补齐 `TriggerWakePlanner.ResolveSingle` 映射（由 `TriggerWakeTests` 守门）。

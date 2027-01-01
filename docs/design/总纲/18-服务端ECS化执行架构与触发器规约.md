# 18 · 服务端 ECS 执行架构与触发器规约

> **全局唯一架构真源**：《道化太初》的全部角色行动、资源推进、旅行、组队协同、PVE 遭遇战、PVP 斗法与冷挂机补算统一运行在 `YuoCore` 单内核 `YuoWorld` 的 **ECS + System Tag** 架构之上（142 个独立 System：13 个 `IUpdate` 帧主骨架 + 129 个经 93 种 `ISystemTag` 段内派发的业务 System，含 17 个 `YuoHybridSystem2C1S` 战斗反应）。不存在非-ECS 过程式旁路或内联备用路径。

## 0. 核心定位与不可动红线

**核心定位**：`src/Ecs` 承载全部业务推进、结算与反应触发规则本体，状态常驻 Component，`src/Domain` 保持纯领域库（POCO、配表、无状态公式、市场模型与契约）。

**不可动红线**：

- 边界驱动调度：拍=自然边界跳转，不退化为固定帧率轮询。
- `AdvanceTo` 批量窗口推进：一拍消化整段窗口战斗段，禁止拆成逐边界外层 tick。
- 逐整秒浮点序列、`RemainingRepeats == -1` 无限循环保留、先校验后变更、窗口工作钱包语义。
- `MaxTransitionsPerAdvance` / `MaxEventsPerAdvance` 保险丝语义。
- 单写者：同一玩家全部变更在所属 `EcsWorldShard` 的 `YuoFiber` 内串行；跨边界不留实体/聚合引用。
- `double` 数值纪律与在线、组队、离线冷补算、重连逐位一致。
- 零旁路纪律：任何后续玩法、行动与战斗改动必须落在现行 ECS 组件与 System Tag 上，禁止新增过程式非-ECS 旁路。

## 1. 分层边界

```text
System（规则本体，142 个独立 System）→ Component（常驻权威状态）
Domain = 纯领域库：配表类型 / POCO 状态 / 无状态公式 / 市场模型 / 触发器契约
ComputeNode = 复用同一 EcsWorldShard + System Tag 执行环境
```

| 层 | 职责 | 禁止 |
|---|---|---|
| `src/Domain`（纯库） | `GameDataCatalog`、`ActionDefinition`、`ActiveBuff`/`CombatantState` 等 POCO、属性乘区与伤害等无状态公式、市场订单簿、契约 | 推进引擎、状态机调度、运行时实体引用 |
| `src/Ecs`（唯一执行层） | 实体、组件、分片、142 个独立 System（13 个 `IUpdate` 主骨架 + 129 个经 93 种 `ISystemTag` 派发的业务 System）、`EcsActionPipeline` 请求上下文 | 宿主、协议、存储、非-ECS 过程式旁路 |
| `src/Server` | ASP.NET Core 宿主、WebSocket、持久化适配（`SectionCodec`、`ProtocolSnapshotMapper`、`Postgres*Repository`） | 持有 `YuoEntity`/聚合引用、写游戏规则 |
| `src/ComputeNode` | 复用同一 `EcsWorldShard` 执行环境推进冷挂机补算（§8） | 权威状态、生产数据库权限 |

运行时状态 POCO 物理上驻留 `Domain` 程序集（供序列化与跨层契约共享），其中不承载推进规则方法，状态类是纯数据。

## 2. 组件划分：反应性粒度

拆分原则：**需要响应触发事件的独立成组件（命中能力使用无引用值标记组件）；纯被读取的数据按内聚域合并**。

### 玩家实体

| 组件 | 内容 | 反应性 | 持久化分段 |
|---|---|---|---|
| `PlayerIdentityComponent` | 版本/脏标记/在线态 | 元数据 | — |
| `PlayerResourcesComponent` | `Hitpoints`/`Mana`/资源游标 | 持久化资源（战斗内外同一份） | Combat |
| `PlayerStatsComponent` | 解析后战斗面板 + 输入修订号 | 被公式读 | 不落库（派生缓存） |
| `PlayerProgressionComponent` | 境界/经验/修为/统计 | 被写入 | Progression |
| `PlayerWorldComponent` | 位置/在途/建筑效果 | 非战斗行动属性域 | World |
| `PlayerActionQueueComponent` | `EcsActionState` 队列 | 调度数据 | ActionQueue |
| `PlayerLoadoutComponent` | 装备/法宝/技能装配 | 被公式读 | Loadout |
| `PassiveBuffsComponent` | 纯修饰 buff 容器（`ActiveBuff`，效果通道载荷 + StatRatios，通道模型见 [第七篇 §7.9.5.3](./07-战斗数值与内视规约.md)） | 被公式读 | Buffs |
| **战斗反应值标记组件族** | 汲取、反伤、威胁、燃魂、蓄意爆发、恶雷、三种反击、镇海、明灭、直接治疗和三种承伤响应按能力挂摘，实时读取组件和本次事实 | `YuoHybridSystem2C1S` 匹配单位、相应信箱和值标记，明灭蓄能与技能释放共用同一标记 | 不落库，装配和战态刷新时重建 |
| `PlayerInventoryComponent` | 资产余额镜像 | 数据 | 钱包 |
| `PlayerEconomyComponent` | 市场关联 | 数据 | — |
| `PlayerSettingsComponent` | 设置/`LoopEnabled`/`AutoTravelEnabled` | 数据 | Settings |
| `PlayerDuelComponent` | 斗法 | 数据 | Duel |
| `PlayerStatsInboxComponent` / `PlayerActionQueueMutationComponent` / `PlayerBuffExpiryInboxComponent` | 同步 Tag 派发工作区信箱 | 运行时 | 不落库 |
| `EcsActionExecutionComponent` | 请求工作区（窗口/钱包/账本/战斗句柄） | 运行时 | 不落库 |

### 战斗单位实体（玩家战斗单位 + 怪物共用结构）

`CombatantComponent`（HP/MP/出手游标）、`SkillStateComponent`、`BuffComponent`、`CombatTriggerInboxComponent`、上述 7 种无引用值标记命中反应组件、`MonsterIdentityComponent`/`DropProfileComponent`（怪物侧）。

### 遭遇 / 节点 / World

`CombatEncounterComponent`（状态+事件缓冲+触发队列）、`CombatLogComponent`；`MapNodeComponent`/`NodeBuildingComponent`/`EncounterProfileComponent`/`NodePopulationComponent`；`EcsClockComponent`（`World.Main`）。

## 3. System 拓扑（142 个独立 System）

### 3.1 `IUpdate` 帧主骨架（13 个 System）

仅以下 13 个骨架 System 参与每拍 `IUpdate` 调度（行动管线 10 个 + 战斗主骨架 3 个），并统一受活动实体集过滤：

| Order | System | 核心职责 |
|---|---|---|
| 100 | `ActionClockSystem` | 资源窗口开闭、帧目标与调度游标 |
| 200 | `ActionQueueSystem` | 队首准入：地点白名单、材料前置、Blocked 轮转/出队 |
| 300 | `GatheringActionSystem` | 采集本体：时长公式、逐秒产出、轮结算 |
| 310 | `CraftingActionSystem` | 制造本体 |
| 320 | `ActionBoundarySystem` | 其余计时行动本体（修炼乘区等） |
| 330 | `TravelActionSystem` | 旅行本体 |
| 400 | `TimedActionYieldSystem` | 计时轮结算：入账、材料扣除、repeats、出队 |
| 550 | `CombatActionBoundarySystem` | 搜寻/复活阶段推进与遭遇附着 |
| 600 | `CombatEventAdvanceSystem` | `AdvanceTo` 整段窗口推进与段内 Tag 精确派发 |
| 610 | `CombatTargetSystem` | 主目标实体索引 |
| 650 | `CombatEventSystem` | `LastEvents` → `CombatLogComponent` |
| 700 | `CombatActionYieldSystem` | 战斗段结算：预算折算、死亡/掉落/胜负、终局释放实体 |
| 800 | `PlayerClockCommitSystem` | 窗口末提交：游标/版本/脏标记/资源回复落账 |

### 3.2 `ISystemTag` 段内精确派发域（129 个 System / 93 种 Tag）

其余 129 个细粒度业务 System 全部通过 93 种强类型 `ISystemTag` 在段内经 `YuoWorld.RunSystem<T>(entity)` 同步精确派发，不进入 `IUpdate` 每拍扫描：

- **`IOnHitTrigger`** 先发给攻击者，再发给受击者。友伤只发给攻击者。攻击侧按燃魂、蓄意、恶雷、气血汲取、灵力汲取的顺序消费，受击侧按反伤、威胁、敌方受击通知、镇岳的顺序消费。八个能力响应独立挂摘，敌方通知无需受击者装备任何阵盘。
- **`ICombatEnemyHit`** 按阵容向敌侧存活且未被冻结的成员通知。天雷、血煞只在挂有相应能力时消费，受击者死亡立即中断后续掷点，之后才结算镇岳。
- **`ICombatHitpointsDeducted`** 在实际扣血后、记伤之前依次通知受损者和来源。两者为同一单位时只发一次。镇海、明灭可分别响应。
- **`ICombatDamageRecorded`** 逐笔先发给受损单位、再发给遭遇。水系法宝处理受损单位状态，幡的治疗依赖全场阵容。同刻预览不派发。
- **`ICombatHealthLossBatch`** 向遭遇提交可传播的整点失血，含自损和致死段。同刻逐笔取整后合并，血祭产生的伤害不再次传播。
- **`ICombatDamageSettled`** 按实扣、含盾外来受击、对侧有效受击分别匹配蓄意、坚决、擎天。即时按此顺序响应。同刻先清除旧层，在新授予前结算对侧受击，再依次结算实扣、直接治疗叠层、外来受击。受击时已满擎天的单位，即使同刻清层也不重新得层。
- **`IPlayerActionQueueMutation`（5 个 System）**：`Prepare(100)` → `Recovery(110)` → `ReportArchive(120)` → `Apply(130)` → `CombatRelease(140)`，统一承担入队、插队、取消、调序、轮转与轮完成；
- **`IRecordPlayerStats`（3 个 System）**：`ActionStatsSystem(100)` → `OfflineStatsSystem(200)` → `DailyStatsSystem(300)`，统一落账三本统计账本；
- **`IExpirePlayerBuffs`**：资源边界同步裁决玩家常驻 Buff 到期与脏段标记；
- **`ICombatTriggerActiveFormations`**：单个布阵者额外引动触发式事件，复用阵盘结算，不推进全场周期；
- **其余业务 Tag 家族**：精确拆分战斗相位、周期 Buff、持续消耗品、阵盘/技能/反应写入、行动阶段、组队参与会话及斗法同刻波次与回放等离散时点。

内核机制：`YuoWorld.RunSystem<T>(entity)` 通过稠密 `tagId` 紧凑索引直查并同步调用 `system.m_Run(entity)`，零反射、零 tick 延迟。

命中通过单位的 `CombatTriggerInboxComponent` 借用当前事实。嵌套派发在 `finally` 恢复外层负载和待确认步骤，最外层归还后不留战斗引用。实体、信箱或必需回执缺失均快速失败。同一遭遇的命中队列由最外层 `Drain` 顺序排空。响应可以同步发布独立的承伤和敌方受击事实，但禁止递归排空正在消费的命中队列，以免从队首重复结算。同一队列的后续条目依入队顺序处理。

## 4. 战斗内核：批量调度器 + 段内触发器

`AdvanceTo` 的边界循环保留批量窗口形态；段内规则按边界类型拆解，在固定序列点同步派发强类型 `ISystemTag`：

```text
AdvanceTo(state, windowTarget):
  while boundary := NextNaturalBoundary(state) <= windowTarget:
      ResolveBoundary(boundary)                // 经对应相位 ISystemTag 同步结算
      DrainTriggers(encounter.PendingTriggers) // 固定派发点
          foreach trigger in 入队顺序:
              RunSystem<trigger.Tag>(unitEntity) // 按单位能力和事件顺序同步派发
      UpdateOutcome()                          // 死亡/胜负永远在触发器结算之后
```

序列契约（确定性红线）：

- 触发器消费点固定在「本边界结算后、下一边界取数前」；`UpdateOutcome` 永远在触发器结算之后——**OnHitHeal 可以救活自己**。
- 命中反应（`OnHit`）在**每次命中结算后立即 drain**：确保同自然边界内多个单位先后出手时，反伤致死等衍生结算与后续出手的时序严格准确。
- 触发器内消耗 RNG 只能走 `encounter` 固定随机流，消费顺序 = `PendingTriggers` 入队顺序 + `SystemOrder`。
- 触发器不得直接改变边界时刻表（只可改数值与队列内容）；新增边界统一经正常 `Next*At` 计算。

个人战斗、组队参与会话、PVP 斗法与冷挂机补算全部共用同一套段内 `ISystemTag` 派发。队首准入、开场与入战、用品唤醒与切换、施法、Buff 实际写入和到期、命中反应、终局等均按各自边界派发，严禁用总 Tag 包裹过程式分发壳。组队由会话 gate 持有检查点，在所属分片临时装配战斗单位，不读写真实成员实体；调度保持检查点、结算、钱包及随机游标顺序一致。

伤害、治疗、支援、Buff 等相同执行机制复用同一消费者并按配表分流，不按技能/物品 ID 克隆 System；仅在出现独立时机、作用域或通用命令时新增强类型 Tag。Tag 表示何时、向谁派发或执行何种通用操作，组件表示能力与状态，System 表示具体响应，事件上下文只携带当次事实。已有事件可表达时禁止新增效果专属 Tag，禁止派发器维护效果名单或为调用单个效果嵌套派发。由组件资格和 SystemOrder 决定响应及顺序。只对必需操作逐项核验回执，纯事件可以没有匹配响应。不得改变逐单位顺序、存活中断、随机数消耗、同刻波提交与恢复语义。阵容播种与开战、命中与承伤、自身与敌方受击、不同周期边界分别建模。纯公式、快照编解码与只读目录查询保持为无副作用纯函数。完整布局与约束见 [正式运行时 ECS System Tag 架构规约](../../decisions/production-system-tag-port.md)。

**业务派发与消费验收。** 优先复用相同时点、作用域和提交边界的 Tag。主流程不得用某几种已有玩法的资格代替事实本身。命中与承伤分别考虑出手者、受击者和其他持有者，已挂接的逐单位响应使用各自单位实体。阵容初始化早于单位实体绑定，使用当前入场所有者和逐人上下文。对称阵法波仍按实际参加者决定是否同刻提交。可选能力由装配方按组件确定，已装配的必需业务响应独立确认，观测者不代签。队列结构变更、三账本统计不得把未执行当作合法空结果。命令信箱只在同步期间有效，嵌套恢复外层或在禁止重入的入口显式拒绝。

**单位与整场边界。** 复活、出手、倒地、下轮决策、技能施放、阵法额外引动由具体单位接收。阵容首轮计划、批量结算、终局、回放提交仍由聚合实体接收。燃魂与蓄意爆发各自挂载，按原先顺序响应同一次命中。整秒通道在自然回复之前结算。周期记账之前先检查供婴再处理法宝，状态衰减之后依次提交生机绽放、阵盘和天劫，最后做独立时钟复查和状态到期清理。独立响应不得挪到相邻阶段以复用名称。

**非直接命中的属性实伤。** 直接命中仍通过 `IOnHitTrigger` 响应。装备附伤、阵盘、符箓及其他独立属性打击在原记录点按段向来源发布 `ICombatExtraElementalDamage`，保留命中当时的元素、目标、实扣和时刻。不能伪造直接命中、递归汲取或改变同刻波的预览写入。两者共享组件和顺序的响应可实现两个 Tag。

**全场气血损失。** `ICombatHealthLossBatch` 在遭遇根接收可传播的整点失血。逐次向下取整，非波次按次结算，同刻波在存活变化通知后合并提交。它涵盖技能与用品自损、环境衰减、致死扣血，不含护盾吸收或标明禁止再传播的爆发。承伤目标上的 `ICombatDamageSettled` 按原时机处理存活者的失血、外来受击与对侧受击。

**阵容播种。** 独立单人和组队的 `Start`、`StartAllied` 先创建未播种阵容，借用同一隔离 World 的入场实体执行 `ICombatInitializeRosterTraits` 和逐单位的 `ICombatSeedUnitTraits`。随后挂接双方，经 `ICombatPveBattleStartPhase`、`ICombatPveInitialActionPhase` 顺序开战。纯领域构造器仅用于数据建模，不得代替 ECS 开战入口。

**召唤物退场。** 双方的临时召唤物都参与下一自然边界取最小值。两侧均须在同刻出手前移除到期时仍存活的召唤物，解除拥有者引用与单位挂接，避免时钟重复选中已到期的时刻。以 `SummonSourceId` 识别战中追加的临时成员。PvE 敌方与斗法遵循相同的 12 秒规则。已阵亡的 PvE 敌方单位保留原有阵容位置至同源替换或战局结束，不再提供到期边界。

**全场开战与逐人开场。** PvE、斗法和隔离入口在阵容完成装配后共用 `ICombatRosterOpening`。先按两侧同一份阵容结算窃影，再按原阵容序向每名存活者派发 `ICombatUnitOpening`。复活、跨窗口推进、从存档恢复均不重做全场开战。

**自然到期前。** 供婴按破境阶段起点计算，可能出现在非整秒。单位整秒结算时按原顺序先供婴、再结算法宝。全场在 `ICombatBeforeExpiryPhase` 先核对独立供婴时钟、再结算星陨。供婴游标已推进时不重复扣款。

**技能的共同响应。** 治疗、支援、打击三个分支各自先完成主效果，再由已装备明灭的施放者读取本次施放产生的事件范围。释放与扣血蓄能共用明灭值标记，只有实际匹配组件的施放者需要这一步回执。它在引导扣层和关闭该技能战报之前运行。不能移至每跳出手完成阶段，也不按三种分支各写一份装备逻辑。

**吟唱受袭。** 每个敌对攻击行为对每个存活且正在施法的目标只发布一次 `ICombatChannelingAttacked`，即使未命中、当前技能没有受袭增益或配置了多个增益。响应者读取受袭时的技能槽并按配表序授予，快照和实时战斗走同一单位 Tag。

**直接治疗。** 施疗者收到 `ICombatDirectHealing` 的额定量，包含满血溢出。技能按本次治疗人数计算，药品和波末血气化盾按原额定量发布。生机绽放在响应内逐笔取整，同刻在清层与实扣之后、外来受击之前统一写入。周期回复、汲取不发布此事实。快照态复用同一响应，仅回写变化后的状态。

**倒地清理。** `ICombatClearDownedBuffs` 只清除倒地单位的擎天、怒层与生机绽放。先清擎天再清生机，跨波保留规则与复活计时仍由原阶段负责。无特质的单位也可能带有旧层，两个步骤都必须执行。各原始扣减点保留护盾归零和人数通知顺序，同刻以最终存活状态为准。

**个人窗口操作。** PvE 即时用品复查和窗口权威结算的写入者是玩家行动执行组件。由玩家接收命令，负载借用当次战态，工作钱包、变更批次和剩余时长来自同一请求。战斗根只在自然边界提供复查时机。不得为复用单个字段在每次复查时重新分配整份战斗相位上下文。

**扣血与伤害记录。** 每段伤害真正从气血扣除后，先以 `ICombatHitpointsDeducted` 通知受损单位和来源，镇海先于明灭。纯代价不作受击，全盾不算扣血。伤害记录之后再以 `ICombatDamageRecorded` 处理目标状态与全场响应，先冰冻减速后幡治疗。波内预览不重复派发，波末每段使用实际损失和原始录制动作。两处均早于承伤累计与全场失血批次。

**周期查询的状态所有权。** 效果通道缓冲由单位持有。无状态时读取全零值，失效后按原列表、原通道顺序清空重算。只有同一单位且状态修订未变时才复用事实摘要，冻结顺延到期时间也要作废摘要。两个运行期缓存都不写入快照，不能代替原有资格或条件判定。

**条件求值与提交。** 即时用品复查在窗口中段直接读取当前战态，冷恢复才读取行动快照。定格特质、难度、建筑修正、怪物阶层、读条和有效威胁使用同一套求值规则。资源镜像按原边界同步，完整远征快照只在需要写入或提交的边界生成。条件未命中不会强制构造整场持久化对象。单人触发条件复用现有订阅位，仅在读取敌方或实际打击时构造敌方视图。每次消耗后废弃当次视图，下一槽重新按最新状态求值。单次推进窗口内按槽位与条件列表身份复用订阅位和读条条件标志。更换条件即重算，窗口结束即丢弃，禁止缓存命中结论、钱包和资源值。基础面板存在且当前特质顺序、等级与入战定格完全一致时，复用角色原有的属性修订缓存。任一项不同仍以入战特质和当前其他分段重新合成。

### 4.1 战斗反应与条件特质执行规约

- **命中能力装配。** 实现共享的业务 Tag，由 `CombatReactionSystem<TMarker>` 声明作用侧、能力条件和响应。单位战态、触发信箱与值标记在同一行匹配。所属 World 在首次装配时分配回执位，按作用侧建立共享的响应集合。每个单位仅记录已挂载的资格，发布任一作用侧前只刷新这一侧的动态资格。执行顺序只看时机和 `SystemOrder`。命中事件统一交给 `CombatHitEventSettlement` 归档。
- **特质载体**：`CombatantStats.Traits`（`trait.*` ID 集合，面板字段，不增加额外存档负担）。条件触发型特质按 ID 判定（如 `trait.bukandaowo` 开战授予 `buff.yinshen`）；数值型特质经 `CombatTraitRules` 折算进 `Stats.Effects` 点数通道（如 `trait.liweifanfou` → `ThreatOnTakenPoints = 100`）。
- **人数条件特质按需监听**：检查器注册表以特质 ID 直查，实例共享且无状态；`CombatTraitListeners` 仅保存入战定格激活特质的单位绑定。已挂接遭遇发生存活变化时在根上发布一次，未装备人数特质仍允许其他独立响应。特质消费者无绑定时跳过计数，有绑定时仅统计一次并同步通知已挂检查器，不遍历未装备单位。战中装配与等级变化不改变本场监听，普通面板刷新使用定格特质重算；快照保存定格 ID 与等级，恢复时据此重建本场绑定。
- **随机通道分配（目标抽取族）**：0~15 核心结算保留、3 玩家目标、16 单体兜底、17 AoE 多目标、18 敌方盟友目标（出手）、19 敌方盟友目标（决策）、20+chainIndex 连锁打击目标（`chainOnKillCount` 击杀连锁逐次抽选，命中未死即终止）、64+ 触发器专属。敌方出手与决策在 `PlayerAllies` 上按 `EffectiveThreat` 轮盘抽取——单存活成员提前返回不掷点。

### 4.2 特殊效果实现工作流

装备被动、技能附加效果、Buff/Debuff、怪物特性及其他玩法特殊效果的新增、修改、修复和评审，统一使用仓库级 [special-effects Skill](../../../.agents/skills/special-effects/SKILL.md)。效果数值与预算由 [data-designer Skill](../../../.agents/skills/data-designer/SKILL.md) 配合处理；纯视觉特效不属于此工作流。

新增效果须先明确触发时机、作用侧、结算口径、叠层与生命周期，再选择属性公式、已有计时边界或强类型 `ISystemTag` + `YuoHybridSystem` 消费者。所有冷却、次数、层数与到期时间由单位/遭遇/玩家状态持有，System 实例无战斗状态；并以启用实际效果与缺消费者必失败用例验证确定性。

## 5. 行动实现与请求工作区

行动推进规则直接由 `IUpdate` 行动骨架 System 及配套行动阶段 `ISystemTag` System 持有：

```csharp
// GatheringActionSystem（order 300）体内直接驱动规则：
//   准入检查 → 时长公式 → 逐秒产出循环 → 轮结算
// 组件直接读写：player.GetComponent<PlayerActionQueueComponent>() 等
// 账本经 IRecordPlayerStats 同步 Tag 写入，窗口变更汇入请求上下文
```

`EcsActionPipeline` 仅作为请求上下文工作区，承载窗口游标、剩余预算、工作钱包、账本事件尾与战斗句柄，不作为过程式逻辑转发层。

## 6. 持久化：分段不动，映射层扩展

进行中战报按行动实例保存，读取上限与行动队列总容量一致（个人队列加一个组队或天劫专用位）。满队列也必须能完整恢复和离线补算，不得截断战报；历史战报另计。

- 8 个 `PlayerSectionKind` 落库格式主体保持稳定；`ExportSnapshot`/`SectionCodec` 契约不变。
- 组件 ↔ 分段映射由 `ApplyAggregateState`/`ExportSnapshotCore` 维护（如 `PlayerResourcesComponent` → `Combat`）。
- 无引用值标记命中反应组件不入存档，入战或面板刷新时由 `CombatTriggerSurface` 从 `CombatantStats.Effects`/战态重建。
- `ActiveBuff` 如未来扩展触发器参数字段，随首个对应特性落地时同步推进 Buffs 分段、`PostgresSchema` 与 DataTool 校验。

## 7. 确定性与并发守则

- RNG：段内一切随机消费走 `encounter` 种子流；触发器按固定顺序消费。
- 模拟内自动赶路实例 ID 由被挂起行动 ID、触发 UTC tick、目的节点及用途标识派生，不消费随机流；命令入队可继续生成随机实例 ID。
- 同刻排序：`SystemOrder` 管控同 Tag / Update 序列；`PendingTriggers` 队列序管控段内触发器派发，均无字典序依赖。
- 数值顺序：先校验后变更、逐整秒累加、账本按实际入账量记录。
- 所有权守则：Fiber 单写者；跨实体只走 `entityId` 间接寻址，不留实体引用跨越方法边界。
- 同步快照、组件写入和异步整帧推进共用一个分片所有权。锁只保护所有权的领取和交还。唤醒等待者只表示状态有变化，恢复后需要再次确认所有权。尚未调度的等待者不能预先占住分片。单玩家顺序仍由玩家命令队列保证，已投递的消息按邮箱顺序消费。
- 已持有分片的调用方向该分片的 Fiber 投递同步工作，自行排空到本次消息被消费，再读结果或重抛原异常。不得持有分片等待另一条线程池回调传递已完成的结果。取消只影响本次调用，不能遗留未消费的命令或推进额外世界帧。
- `YuoCore` 内核红线：派发走稠密紧凑索引，不破坏内核生命周期派发语义。

## 8. ComputeNode 统一执行环境

`ComputeNode` 直接引用 `DaoHua.Ecs`（无宿主/数据库依赖），通过池化 `DeterministicCatchUpEngine` 复用与主服完全一致的 `EcsWorldShard` + System Tag 执行环境：

```text
DecodeAggregate → shard.CreatePlayer(state) → shard.RunPlayerOnceAsync(target)
              → ExportSnapshot → EncodeAggregate（脏分段）
```

在线推进与冷挂机补算的一致性由同一套 ECS 代码路径天然保证；ECS 层新增任意机制与 System Tag 均自动被冷挂机补算继承。

## 9. 依赖方向

```text
Server      -> src/Ecs + Server.Clean + Domain + Protocol + YuoCore(Abstractions/Ecs/Runtime) + Npgsql
src/Ecs     -> Domain + YuoCore(Abstractions/Ecs/Runtime)
Domain      -> YuoCore(Abstractions/Ecs)（纯库：POCO 状态 + 配表 + 公式 + 市场 + 契约）
ComputeNode -> src/Ecs + Domain（共用 ECS 执行环境，无宿主/存储）
```

## 10. 规则归属与 ECS 外边界

### 10.1 ECS 内规则归属

- `ActionExecutionRules.Pipeline/Resources/Timed/Travel`、`ActionClockSystem`、`ActionQueueSystem`、采集/制造/计时/旅行/结算 System 及 `IPlayerActionQueueMutation`（5 个 System）共同持有队列准入、资源边界、行动推进、产出、重复次数和 `-1` 无限循环语义。
- `CombatActionRules` 持有搜寻、复活、入场、持续用品、斗法回放、胜负、掉落、统计和战斗收尾；`CombatEventAdvanceSystem` 与战斗相位/技能/Buff/消耗品/战斗反应（17 个 `YuoHybridSystem2C1S`）等 Tag System 持有自然边界、批量推进与全部战斗副作用；`CombatSystems` 持有战斗实体推进、目标索引、日志和实体释放。
- 进行中的战斗换入新面板时，当前气血与灵力各自保留绝对值，仅超出新上限的部分裁去；上限增加不补充资源。快照恢复对合法资源值使用同一上限裁剪口径，拒绝负值与非有限值。
- Buff 到期通过 `PlayerBuffExpiryInboxComponent` 与 `IExpirePlayerBuffs` Tag System 在资源边界同步裁决，真实删除才产生 Buffs 脏标记。
- 统计落账通过 `PlayerStatsInboxComponent` 与 `IRecordPlayerStats`（3 个 System）同步写入行动、离线与每日三本账本。

### 10.2 明确保留在 ECS 之外的边界

纯属性/伤害/目标数学、配表选择器和编解码作为无副作用纯算法保留在领域/共享层；PostgreSQL、快照分段、资产事务、HTTP/WebSocket、认证、协议 DTO、ComputeNode 任务调度与宿主生命周期由 Domain/Server/Protocol/持久化适配层负责。它们通过 ECS 工作区与提交边界交互，不复制行动或战斗规则。

## 11. 可信冷补算与原子提交边界（TASK-20261008-10）

- 在线、节点和主服验证复用同一 ECS 确定性执行路径；验证使用独立世界，不改变在线宿主默认世界或静态调度开关。
- 节点仅提供候选结果。主服冻结一致快照中的身份、有效提交头、全集分段、耐久队列与资产余额版本，独立重演后严格比较分段集合、原始 JSON 字节、版本、实际模拟时钟与资产增量；传输 checksum 和节点自报 metrics 不构成可信证明。重复分段或额外字段结果必须拒绝。
- 接受结果时，同一数据库事务校验完整源基线、冷玩家状态、运行时所有权、钱包版本与任务租约；section/游标、可信资产增量与任务完成必须同生同灭。租约完结 CAS 失败必须回滚全部写入，不能仅忽略失败完成动作。
- 学习、跳过引导、模拟结算采用同一状态/经济事务核心；失败恢复遵循 ECS 开发指南的请求前脏集合与单调流水号纪律。公共建筑真源及原子性见总纲09。
- 主服本地执行（§14.4）复用同一独立重演产物直接写回，不再二次比较；写回仍走本节同一事务边界（租约、完整源基线、冷玩家状态、钱包版本、section CAS、资产入账、任务完结同生同灭）。

## 12. 验证门禁

- 全量测试套件：`scripts/verify.sh --full` 覆盖 `Domain.Tests`、`Ecs.Tests`、`Server.Tests`、DataTool 与前端构建。
- 确定性回归：`CombatRestoreReproTests`、golden vector 与真实存档回放，覆盖在线、组队、斗法与冷补算。
- 消费者守门：关闭任一关键 System Tag 消费者须能由单测直接检出缺失，杜绝静默旁路。
- 保险丝与性能：`MaxTransitionsPerAdvance`/`MaxEventsPerAdvance` 诊断语义完整保留，`AdvanceTo` 批量窗口粒度不退化。

## 13. 架构风险与守门对策

| 风险 | 对策 |
|---|---|
| 新增玩法绕过 ECS 写成过程式旁路 | 强制遵循 `AGENTS.md` 与 `ecs-development-guide.md` 零旁路红线，评审与单测校验真实 System Tag 消费 |
| 账本/RNG/逐秒时序漂移 | golden vector + 确定性重放回归守门，随机流按独立通道隔离 |
| 触发器热路径分配或反射开销 | `RunSystem<T>` 稠密直查 + 17 个 `YuoHybridSystem2C1S` 无引用值标记列匹配，禁止字典/反射 |
| 离线与在线补算分叉 | `ComputeNode` 直接复用 `DaoHua.Ecs` 同一执行环境与 System 集 |

## 14. 玩家三态生命周期执行规约（TASK-20261011-05）

总纲01 §1.2 第 5 条三态主旨的服务端执行口径。

### 14.1 离线锚点与在线状态

- 聚合持有离线锚点 `OfflineSinceAt`，随 settings 分段与 `Presence` 一同持久化：转离线时写入**断线时刻**，转在线时清空。
- **只有连接生命周期改变在线状态**：WebSocket 握手经 `AttachConnectionAsync` 转在线；断线宽限到期时转离线并以断线时刻为锚点。社交强拉、HTTP 快照、注册装载等非连接装载一律不改在线状态，实体以离线身份常驻或补算。
- 实体创建（运行时装载、冷算执行器、主服验证三路共用 `EcsWorldShard.CreatePlayer`）统一规范化：持久化为在线必为崩溃残留（装载即意味本进程刚取得所有权），按离线处理、锚点取 `LastSimulatedAt`；离线但缺锚点同样取 `LastSimulatedAt`；规范化标脏落盘，三路结果逐位一致。
- 读模型 `game.player_projection.offline_since` 随 settings 分段投影；离线时长的一切判定（会话离线截止、48h 逐出、冷扫描）只读该列。`last_active_at` 不参与生命周期判定。

### 14.2 收益封顶

- 离线收益上限为 Domain 常量 `PlayerLifecycleRules.OfflineIdleLimit`（48h），不可配置。
- 单次推进的实际计算终点 = `min(目标, 请求起点 + 48h 保险丝, OfflineSinceAt + 48h)`；在线玩家无锚点时只受保险丝约束。滚动批算任意切分的累计收益与一次性补算逐位一致，且不越过锚点 + 48h。
- 超出边界的尾段只清理过期态并推进时钟；`offline.capped` 事件只在跨越边界的那次请求（请求起点 ≤ 边界）产生一次。
- 会话引擎的单次推进 48h 仅为保险丝；会话的离线边界由名册离线成员最早的 `offline_since + 48h` 裁决（§21.13.2）。

### 14.3 在线宽限

- 拥有会话的连接断开后进入宽限（`OfflineIdle:GraceSeconds`，默认 300）：实体常驻、在线位保留、按在线实时推进；宽限内重连直接复用实体，不重载不补算。
- 转在线后，即使握手请求在上线审计期间取消，仍须完成连接交接并由断线路径收尾。开放模式下，同一角色的共存连接共享收尾责任：已接管的连接先断、其余连接都在装载前退出时，沿用最后一次真实断线锚点；从未接管且没有原锚点的排队连接不创建宽限。
- 宽限到期且无新连接：注销在线位，`RemoveAsync(flush, offlineSince: 断线时刻)` 先落盘离线态。队首仍是启用斗法、未停泊的个人讨伐时，实体保留运行时租约，在主服批推进中继续参与同节点斗法；其他情况卸载归还租约。新握手先取消或等待在途收尾，再复用或装载实体。
- 为斗法留驻的离线挂机角色可与在线或离线挂机角色撮合。对局须能在双方的离线收益封顶前结算；找不到可结算的对局时，本批剩余挂机时间仍按正常讨伐推进。队首不再继续斗法或达到收益封顶时，落盘并归还驻留租约。临时装载、单人历史补算和冷算不产生新对局（[总纲 §7.10.1](./07-战斗数值与内视规约.md#7101-遭遇与匹配)）。
- 离线斗法留驻角色重连时，先保留原离线锚点补算到握手时刻，再清锚转在线；临时 HTTP 收尾不卸载已交由斗法或组队留驻的实体。
- 优雅停机时立即执行全部在途宽限的到期收尾（锚点仍为各自断线时刻）。

### 14.4 离线挂机批算

- 冷扫描对象：投影离线、无存活运行时租约、无活跃会话绑定与待消费结算、且「距上次结算 ≥ 批算间隔（`OfflineIdle:BatchIntervalMinutes`，默认 60）」或「已到封顶边界仍有欠债」的玩家。批目标 = `min(当前, OfflineSinceAt + 48h)`；扫描入队不受计算节点配置门控。
- 计算节点收到主服 `drain` 或进入进程停机时，使用最长 10 秒的排空窗口：停止接纳新批次，已接纳计算结束后关闭出站写端，并等待发送循环完成最后一个 `SendAsync` 后再断开会话；窗口超时或真实断线立即取消剩余工作，由原任务租约、版本校验和原子提交恢复。
- 执行路由按「分布式节点优先、本地低负载兜底」分工：`compute_jobs` 到期任务由计算节点派发器即时领取派单（`minPendingAge=0`）；主服本地执行器（单路串行，与验证器共用独立 ECS 世界条带）仅在无计算节点接入且主服 CPU 低于 `ComputeNode:LocalFallbackMaxCpuPercent`（默认 50）时兜底领取。
  - 玩家上线即时补算强制本地执行（装载路径推进到当前），不经任务队列；结果写回统一经 §11 全量独立重演验证与同一事务边界。
  - 重演器按玩家哈希分条带（条带数 = `ProcessorCount` 夹在 2..4），每条带各自持有独立 ECS 世界与内部门；入队侧按 12 路并行装载冻结输入，派发侧与本地执行器队空时监听容量与任务入队信号即时唤醒。
- 冷结果写回使用 `RepeatableRead` 固定快照，并以玩家身份/投影/提交头/钱包/任务租约行锁、identity MVCC fence 与 section/economy CAS 组成同事务 fence；活跃会话探测须命中 `social.party_sessions` 活跃规格 partial GIN `jsonb_path_ops` 索引。禁止删除或弱化任何 fence，亦禁止用全局串行门代替。
- 回线抢占：玩家装载取得运行时租约后，在途任务写回因租约/版本漂移归档丢弃；装载路径即时补算到当前。
- 容量纪律：服务端托管堆以 `System.GC.HeapCount=2` 对齐 2c 生产宿主，`ConserveMemory=7` 偏置勤收集，不得为压堆继续调高而顶穿 500 连接 HelloAck P99 预算；压测侧命令闭环断言仅在剩余窗口覆盖 `CommandAckBudget` 时继续下发。

### 14.5 彻底离线

- 到达 `OfflineSinceAt + 48h` 时冷扫描入队终末批（目标 = 边界），补齐断线到边界的全部收益；此后玩家停止被扫描。
- **强制彻底离线**：当会话管理要求终止挂机时，先推进至下线时刻，再结束在线状态与离线挂机，重登不重复补算。
- 看门狗按 `offline_since + 48h` 逐出队伍（队长移交、空队清理、会话仲裁 `member-offline-timeout`）。
- 队列隐式暂停：登录时推进请求起点已在边界，直接封顶推进时钟到当前，不产收益、不再补算，队列随后照常续跑。

### 14.6 组队会话

- 活跃会话只要名册中有成员在线（含宽限期），离线成员实体常驻装载并在批推进中实时消费结算；会话散场或名册全员离线后卸载常驻实体。
- 名册全员离线的会话按批算间隔推进到当前，推进后逐成员经所有权通道强拉消费结算再卸载；会话推进不得越过名册离线成员最早的离线边界。
- 散场后未装载成员同样强拉消费终局结算，保证其持久化状态与个人冷算资格及时恢复。
- 全部非 durable 战斗消耗品采用 Online 真实钱包 / Offline 储备两种库存来源，共用战斗规则。切换、在线实耗、离线划拨/返还与检查点/inbox 原子提交；模式和判定游标随检查点恢复。会话不等待玩家 gate 或成员 Fiber，资产入口在会话门外层排序；缺货不是故障、不散场，提交未知则隔离并核验。详细资产与时序约束见总纲21 §21.13。

### 14.7 已知边界

- 服务器非优雅崩溃时，在线玩家的投影在线标记残留到其下次被装载（届时按 §14.1 规范化）。
- 宽限期内实体与租约留在原实例；离线斗法留驻也继续持租约。多实例部署下，由原实例接续，换实例重连需等原租约归还或失效。

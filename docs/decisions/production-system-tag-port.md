# 正式运行时 ECS System Tag 与内核布局架构规约

本文沉淀《道化太初》正式运行时的唯一架构定型与约束：服务端在线推进、组队参与会话、PVP 斗法与 `ComputeNode` 冷挂机补算统一运行在 `YuoCore` 单内核 `YuoWorld` 之上，全面采用 **ECS + System Tag** 架构。

## 1. 全局唯一执行架构

- **唯一运行时**：`src/Ecs` 与 `vendor/YuoCore` 构成全仓唯一的游戏执行内核，覆盖角色行动、资源推进、旅行、组队协同、PVE 遭遇战、PVP 斗法与离线冷补算。
- **零旁路 / 零双轨**：不存在内联非-ECS 战斗路径、过程式备用分支或第二套运行时内核；后续全部玩法、战斗与行动改动必须在现行 ECS 组件与 System Tag 上落地。
- **单内核直引**：`vendor/YuoCore` 作为唯一 submodule 经普通 `ProjectReference` 直接引用，严格保留其生命周期语义、`YuoFiber` 单写者模型与零成本观测编译开关（`YUOCORE_TRACE_OFF` / `DAOHUA_OBSERVE_OFF`）。

## 2. 142 个独立 System 与统一 System Tag 调度

全仓 `src/Ecs` 共包含 **142 个独立具象 System**，按调度层严格分离为帧主骨架与段内精确派发两层：

1. **13 个 `IUpdate` 帧主骨架 System**：
   - 行动推进管线 10 个：`ActionClockSystem`、`ActionQueueSystem`、`GatheringActionSystem`、`CraftingActionSystem`、`ActionBoundarySystem`、`TravelActionSystem`、`TimedActionYieldSystem`、`CombatActionBoundarySystem`、`CombatActionYieldSystem`、`PlayerClockCommitSystem`；
   - 战斗推进主骨架 3 个：`CombatEventAdvanceSystem`、`CombatTargetSystem`、`CombatEventSystem`。
   - 仅这 13 个骨架 System 参与每拍 `IUpdate` 调度，且一律遵守活动实体过滤与自然边界跳转，不退化为固定帧轮询。
2. **129 个细粒度业务 System（93 种强类型 `ISystemTag`）**：
   - 全部在对应自然边界或命令安全点内通过 `YuoWorld.RunSystem<T>(entity)` 同步精确派发，不进入 `IUpdate` 序列；
   - **`IOnHitTrigger`（8 个混合 System + 1 个敌方受击通知 System）**：攻击者先处理燃魂、蓄意、恶雷和两种汲取。非友伤时，受击者再按反伤、威胁、敌方受击通知、镇岳的顺序处理。通知不要求受击者自己有反击能力。
   - **`ICombatEnemyHit` 与 `ICombatDamageSettled`** 分别处理敌方受击和本单位承伤。含盾、实扣、受击次数的区别见总纲 §18。
   - **`ICombatHitpointsDeducted` 与 `ICombatDamageRecorded`** 保留记伤前后的不同顺序和接收者。非直接属性实伤单独通知来源，全场可传播失血按批交给遭遇。
   - **`IPlayerActionQueueMutation`（5 个 System）**：按固定顺序扇出队列变更（`Prepare` → `Recovery` → `ReportArchive` → `Apply` → `CombatRelease`）；
   - **`IRecordPlayerStats`（3 个 System）**：按固定顺序扇出三账本统计（`ActionStatsSystem` → `OfflineStatsSystem` → `DailyStatsSystem`）；
   - 其余 `ISystemTag` 家族分别承载战斗相位、周期 Buff、持续消耗品、阵盘/技能/反应写入、行动阶段、组队参与会话以及斗法同刻波次与回放等离散语义。

按具体生产类型去重，`RanhunOnHitSystem` 同时响应直接命中和非直接属性伤害，`CombatMingmieReleaseSystem` 同时响应技能治疗、支援与打击。当前 129 个业务 System 对应 132 条订阅。逐项接收者、代码和改动依据见 [System Tag 全量审查](../tasks/TASK-20261227-02-SystemTag全量审查与修正.md#逐项审查)。

### 新增业务的判断顺序

1. 先写清本次发生的事实、调用次数、接收者和提交点。公式用函数，数据差异用配表。只有时机、接收范围或可独立请求的操作确实不同才增加 Tag。
2. 技能由施放者接收，Buff 由目标接收，玩家资源由行动组件接收，双方同刻计划和全场提交由战斗根接收。原始阵容未装配时借用入场所有者。禁止借用默认 World 猜测实体归属。
3. 新增相同时间与范围的响应时，验证不用修改旧派发点即可命中。不能先检查现有几项效果，再决定是否让别的能力收到事实。时钟需求只控制何时醒来，不能充当消费者名单。
4. 单结果命令使用 `TagCommand` 或类型明确的专属工作槽区分未处理、拒绝和成功。多步必需写入使用 `RequiredTagSteps`，按当前 World 的实际 Tag 注册序逐一确认。队列和账本先检查必需 System 是否启用、当前实体是否仍匹配每个必需步骤，再允许首笔写入。依赖特定组件组合的后续步骤实现 `IMatchedTagStep`，只有匹配该 System 的实体才要求回执。命中与周期响应单独验证当次有资格的步骤，观测者不能代签。注册关系在本项目的 World 初始化后固定，首次使用建立步骤表。回执用于发现漏执行，回滚由调用者的事务或状态检查点负责。
5. 交付前运行 [SystemTagContractTests](../../tests/Ecs.Tests/SystemTagContractTests.cs)。用一个只在测试中挂载的组件证明准确接收，再覆盖未装备、禁用必需 System、嵌套恢复、逐人顺序和同刻提交。完整回归还需 `scripts/verify.sh --full`。

**回执的容量边界。** [战斗反应](../../src/Ecs/Combat/CombatReactionBindings.cs)按 World 为每个实现 `ICombatReactionBinding` 的 System 分一位。[单位周期](../../src/Ecs/Systems/CombatPeriodicDispatch.cs)按 World 和 Tag 为各自的 `CombatUnitTickSystem` 分位。两处各用一个 `ulong`，单个集合超过 64 项会在首次绑定时明确失败。位号只用于检查当次是否执行，不参与排序，不写入存档。业务 Tag 总数和普通 System 数量没有这项限制。

## 3. 组件与内核布局约束

1. **按语义区分值标记与引用组件**：
   - 无状态的命中与承伤能力使用独立值标记。战斗状态和同步信箱是两个引用组件，按 `YuoHybridSystem2C1S<CombatantComponent, CombatTriggerInboxComponent, TMarker>` 组合匹配。明灭释放在技能分支上匹配 `CombatSkillInboxComponent`，沿用同一个装备标记。标记不保存倍率、层数和冷却。
   - 共享战斗状态、玩家所有权聚合视图、容器与带身份生命周期的对象保持引用组件语义，禁止为了值类型复制状态或破坏生命周期一致性。
2. **同机制复用，禁止按 ID 克隆 System**：
   - 相同执行机制（如伤害、治疗、支援、Buff 写入、消耗品生效）复用同一消费者并按配表参数分流；
   - 遵循[总纲 §18](../design/总纲/18-服务端ECS化执行架构与触发器规约.md)：按时机、作用域和通用命令划分 Tag；不同效果复用同一事件，由有序 System 消费，不在派发器列举效果或嵌套派发单效果 Tag；
   - 严禁使用「一个总 Tag 包裹过程式分发壳」绕过真实 System Tag 派发。
3. **纯算法保留在无副作用库中**：
   - 常驻属性乘区公式、伤害数学、快照编解码与只读目录查询保留在无副作用纯函数层（`src/Domain` 及共享数学类），不强行包装为事件派发。
4. **段内派发零反射纪律**：
   - `YuoWorld.RunSystem<T>` 基于稠密 `tagId` 紧凑索引直接调用，热路径禁止反射扫描、`Dictionary<Type, ...>` 派发或每实体堆分配。

## 4. 规则与回归守门

- 架构与调用契约以 [ECS 业务开发规约](../backend/ecs-development-guide.md#55-战斗触发器域runsystemtag-段内派发不进-update-序列) 和 [总纲 18 §4](../design/总纲/18-服务端ECS化执行架构与触发器规约.md#4-战斗内核批量调度器--段内触发器) 为准。
- **必须完成的操作逐项验收**。命令没有结果、必需步骤被禁用、已装配且本次应执行的能力缺席，都必须报错，禁止静默回退。纯事件允许没有匹配响应。移除可选能力或旁听者时，其余响应和主流程仍应成立，旁听者也不能代替必需步骤确认完成。
- **全路径等价与确定性**：在线实时推进、组队参与会话、PVP 斗法与 `ComputeNode` 冷补算共享同一套 ECS System 与随机流通道；任何规则或布局修改需通过 `scripts/verify.sh --full` 及确定性回归验证。

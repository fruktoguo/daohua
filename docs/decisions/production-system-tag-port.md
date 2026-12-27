# 正式运行时 ECS System Tag 与内核布局架构规约

本文沉淀《道化太初》正式运行时的唯一架构定型与约束：服务端在线推进、组队参与会话、PVP 斗法与 `ComputeNode` 冷挂机补算统一运行在 `YuoCore` 单内核 `YuoWorld` 之上，全面采用 **ECS + System Tag** 架构。

## 1. 全局唯一执行架构

- **唯一运行时**：`src/Ecs` 与 `vendor/YuoCore` 构成全仓唯一的游戏执行内核，覆盖角色行动、资源推进、旅行、组队协同、PVE 遭遇战、PVP 斗法与离线冷补算。
- **零旁路 / 零双轨**：不存在内联非-ECS 战斗路径、过程式备用分支或第二套运行时内核；后续全部玩法、战斗与行动改动必须在现行 ECS 组件与 System Tag 上落地。
- **单内核直引**：`vendor/YuoCore` 作为唯一 submodule 经普通 `ProjectReference` 直接引用，严格保留其生命周期语义、`YuoFiber` 单写者模型与零成本观测编译开关（`YUOCORE_TRACE_OFF` / `DAOHUA_OBSERVE_OFF`）。

## 2. 122 个独立 System 与统一 System Tag 调度

全仓 `src/Ecs` 共包含 **122 个独立具象 System**，按调度层严格分离为帧主骨架与段内精确派发两层：

1. **13 个 `IUpdate` 帧主骨架 System**：
   - 行动推进管线 10 个：`ActionClockSystem`、`ActionQueueSystem`、`GatheringActionSystem`、`CraftingActionSystem`、`ActionBoundarySystem`、`TravelActionSystem`、`TimedActionYieldSystem`、`CombatActionBoundarySystem`、`CombatActionYieldSystem`、`PlayerClockCommitSystem`；
   - 战斗推进主骨架 3 个：`CombatEventAdvanceSystem`、`CombatTargetSystem`、`CombatEventSystem`。
   - 仅这 13 个骨架 System 参与每拍 `IUpdate` 调度，且一律遵守活动实体过滤与自然边界跳转，不退化为固定帧轮询。
2. **109 个细粒度业务 System（84 种强类型 `ISystemTag`）**：
   - 全部在对应自然边界或命令安全点内通过 `YuoWorld.RunSystem<T>(entity)` 同步精确派发，不进入 `IUpdate` 序列；
   - **`IOnHitTrigger`（7 个混合 System + 1 个敌方受击通知 System）**：配合无引用值标记组件处理热路径命中反应（气血汲取、灵力汲取、双抗反伤、受击威胁、阵盘反应打击、特质反应、装备反应）；
   - **`ICombatEnemyHit` 与 `ICombatDamageSettled`**：分别处理敌方受击和本单位承伤，作用侧、存活检查与提交边界见总纲 §18；
   - **`IPlayerActionQueueMutation`（5 个 System）**：按固定顺序扇出队列变更（`Prepare` → `Recovery` → `ReportArchive` → `Apply` → `CombatRelease`）；
   - **`IRecordPlayerStats`（3 个 System）**：按固定顺序扇出三账本统计（`ActionStatsSystem` → `OfflineStatsSystem` → `DailyStatsSystem`）；
   - 其余 `ISystemTag` 家族分别承载战斗相位、周期 Buff、持续消耗品、阵盘/技能/反应写入、行动阶段、组队参与会话以及斗法同刻波次与回放等离散语义。

## 3. 组件与内核布局约束

1. **按语义区分值标记与引用组件**：
   - 无状态、无生命周期回调的命中能力标记（如 `OnHitLeechComponent`、`ManaLeechComponent`、`ThornsComponent`、`ThreatOnTakenComponent`、`FormationReactiveStrikeComponent`、`TraitReactionComponent`、`EquipmentReactionComponent`）采用值类型组件，通过 `YuoHybridSystem` 在值列上直接匹配；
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
- **消费者缺失必失败**：已装配遭遇与玩家实体的业务 Tag 必须由对应 System 真实消费，关闭任一消费者时测试必须能够直接检出缺失，不允许静默回退。
- **全路径等价与确定性**：在线实时推进、组队参与会话、PVP 斗法与 `ComputeNode` 冷补算共享同一套 ECS System 与随机流通道；任何规则或布局修改需通过 `scripts/verify.sh --full` 及确定性回归验证。

---
name: special-effects
description: "负责道化太初特殊玩法效果的新增、修改、修复和评审：装备被动、技能附加效果、Buff/Debuff、怪物特性、命中/施法/击杀/死亡/到期反应，以及持续伤害、控制、护盾、汲取和反伤等机制。涉及 specialMechanics、CombatEffectProfile、CombatTriggerHandler、效果叠层、冷却或生命周期时使用。纯视觉粒子/动画/美术不适用；仅做通用数值配平使用 data-designer，效果机制伴随数值变化时两者配合。"
---

# 特殊效果实现

将特殊效果从规则定义落实到配表、共享结算、运行时接入和必要验证。以仓库当前源码和总纲为准，先读取根 `AGENTS.md`；本 Skill 不扩大用户授权范围，也不自动实现未提出的效果。

## 先确定效果语义

阅读相关配表、效果来源与真实调用路径，在任务详情和设计文档中记录本次需要明确的规则：

- 来源与资格：装备、技能、Buff 或怪物；生效对象是谁，何时激活或失效。
- 时机与作用侧：命中前/落账后、攻击方/受击方、施法开始/完成、击杀/死亡/到期；未命中、零伤害、目标已死是否生效。
- 结算口径：原始伤害、减免后伤害或实际扣血量；上限、溢出、资源不足、概率与冷却如何计算。读取现行规则，不能默认它们等价。
- 生命周期：叠加还是覆盖、层数和持续时间如何刷新、驱散/换装/离场如何处理；只有涉及这些机制才新增对应状态。
- 连锁语义：衍生伤害是否再次触发、是否消费次数、与同刻其他效果及死亡裁决的先后关系。

优先从总纲、配表和现有同类效果推导规则。仍有会改变玩家结算结果的歧义时，提出聚焦的澄清并继续不依赖答案的工作；不要擅自创造机制或把设计草案当成已实现能力。

## 选择真实执行入口

| 机制 | 实现入口 | 决策依据 |
| --- | --- | --- |
| 常驻属性、增减伤乘区、速度、治疗增幅 | 现有属性解析和公式/技能结算点 | 无离散反应事件时不创建触发器 |
| Buff/Debuff 携带的数值效果（回复、攻速、攻力、命中、暴击、增减伤、双抗与威胁点数等） | `BuffEffectRegistry` 通道注册表 + `BuffEffectParser` 配表解析 + 结算点读 `BuffTotal`/`EffectiveStats` 聚合（[总纲 07 §7.9.5.3](../../../docs/design/总纲/07-战斗数值与内视规约.md)） | 数值通道模型：新增通道 = 枚举**末尾追加** + 注册表一行 + 结算点接线；禁止回到平铺字段或旁路数值字典 |
| 直接命中后的汲取、反伤及同类反应 | 复用 IOnHitTrigger 与命中能力组件 | 分清攻击方、受击方；敌方受击另按阵容序通知 |
| 伤害落账 | 复用承伤事件 | 实扣气血与含盾受击次数分开，考虑衍生伤害和同刻波 |
| 出手完成、成功闪避、开战、人数变化 | 对应时机与作用域的 ECS System | 阵容播种、开战和快照恢复不能混用 |
| 周期与到期 | 自然边界内按单位或全场派发 | 不同相位即使同秒也不合并，不新增墙钟或每帧扫描 |
| 护盾、免死、打断等前置裁决 | 伤害落账前、施法状态转换或终局裁决 | 不用事后命中代替前置判定 |

## 接入统一 ECS 事件

1. 以[总纲 §18](../../../docs/design/总纲/18-服务端ECS化执行架构与触发器规约.md)为准。Tag 按时机、作用域或通用命令划分，组件承载能力与状态，System 实现响应。禁止效果专属 Tag、派发器硬编码效果列表、嵌套派发单个效果、非 ECS 备用路径或运行时回调总线。
2. 在 src/Ecs 中优先复用相同机制的 System 和配表；独立响应使用共享 Tag 与明确的 SystemOrder。热路径的无引用能力标记用 YuoHybridSystem，装配与刷新覆盖入场、恢复、能力变化和释放。业务判定留在消费者，不能把状态存在 System 实例中。
3. 命中按攻击方、受击方顺序处理，未命中也可能派发。检查所属侧、命中、伤害、存活与友伤资格。逐人顺序、死亡中断和随机通道不变；衍生事件用 CombatHitContext.Emit，消费后立即合并，不能再 drain 同一队列。
4. 共享事件对每个应运行的 System 独立验收，不能用单个布尔回执掩盖消费者缺失。同步信箱在 finally 恢复，支持嵌套与异常。只有新自然边界才修改 Next*At 并复核 CanBulkAdvance。

## 共享结算与数据闭环


- 装备 `specialMechanics`、怪物配表与 Buff 参数沿既有属性解析进入 `CombatEffectProfile` 或对应领域状态。只有同族反应参数才扩展该参数包，不能把所有效果强塞进它。同步配表读取、边界校验、属性缓存失效和实体能力标记刷新，防止参数已变而能力标记仍过期。
- 战内 Buff 视图为 `IReadOnlyList`，唯一合法变更通道是 `SetBuff`/`AddBuff`/`RemoveBuffsWhere`/`ReplaceBuffs` 受控变更器，变更即失效单位聚合缓存与 `EffectiveStats` 折叠缓存；四处 Buff 载体（战内/跨波/组队定格/战外）共享同一效果通道载荷，跨边界只传 `Effects` 引用，不得复制平铺字段或另建数值副本。
- 同刻波的 Buff 清除与消耗先于新增叠层；预览不得提前修改真实状态。直接提交与延迟提交复用相同写入命令，保留来源、上限、到期与回放归属。
- 当前 `OnHit` 在每次攻击伤害结算后立即 drain，包括未命中条目，具体效果自行检查生效资格；之后才裁决死亡/胜负。同刻多单位出手时不能推迟到边界末；新事件同样要规定精确消费点和事件顺序。
- 概率效果使用 `CombatHitContext.NextRoll()` 或当前事件的确定性随机通道，记录消费顺序；不使用 `Random`、`DateTime.Now`、`Task.Delay` 或异步回调推进结算。
- 有状态效果核对快照恢复、文档往返和分段脏标记。持久化规则状态写入对应分段；EntityId、pending 队列、sink、注册表实例等运行时引用不序列化。确实改变存档格式时同步 `SectionCodec`/`PostgresSchema` 版本与对应门禁，遵守仓库本地迁移和清零规则。
- 涉及强度、概率、时间或收益的配表数值时同时使用 [data-designer](../data-designer/SKILL.md)，推导预算与权重。现行数值统一为 `double`，百分比采用点数；公式曲线由效果语义决定，不复制旧示例中的历史字段或单位。
- 效果影响客户端可见状态、日志或物品描述时同步实际协议与呈现；需要新增界面时复用现有公共组件和词条。只展示玩家需要的信息，不将内部机制说明作为 UI 文案。

## 最小充分验证

先明确每个测试防止的独立回归，沿现有测试扩展：

1. 用启用真实效果的场景验证关键语义边界，例如作用侧、一次结算、资源上限、死亡先后或连锁终止；仅测试未启用效果不能证明接入成功。
2. 效果跨即时与同刻波路径时，比较终态资源、事件顺序及必要状态；有随机或持续状态时再覆盖窗口拆分推进与快照恢复，确认在线、补算和恢复一致。
3. 配表字段新增或解析改变时验证数据到实际效果的链路；真正涉及持久化/协议时才补对应往返门禁。不要为每个 getter、转发壳或同一规则的排列组合重复加测。

常用入口（按修改范围选择，不默认做全量长压测）：

```bash
dotnet test tests/Ecs.Tests/Ecs.Tests.csproj -c Release
dotnet test tests/Domain.Tests/Domain.Tests.csproj -c Release
dotnet build src/Ecs/Ecs.csproj -c Release
```

涉及宿主装配、协议、数据校验或前端时追加 `AGENTS.md` 要求的对应门禁。只汇报实际运行结果、效果行为和剩余限制，不能用编译成功代替语义验证。

## 按需读取源码

从本 Skill 目录按相对路径打开，先读本次涉及的入口，避免全仓无目的扫描。

| 需要确认的问题 | 权威入口 |
| --- | --- |
| 触发器设计与工作流 | [总纲 18](../../../docs/design/总纲/18-服务端ECS化执行架构与触发器规约.md)、[ECS 开发规约](../../../docs/backend/ecs-development-guide.md) |
| 命中能力、强类型派发与回执 | `src/Ecs/Combat/CombatTriggerDispatch.cs`、`src/Ecs/Combat/OnHitTriggerSystems.cs` |
| 事件、周期与写入 | `src/Ecs/Combat/CombatMomentTags.cs`、`src/Ecs/Systems/CombatBuffTickSystems.cs`、`src/Ecs/Combat/CombatBuffTags.cs` |
| 参数契约、事件上下文与随机通道 | [CombatHooks.cs](../../../src/Domain/Combat/CombatHooks.cs) |
| 共享效果本体与命中生产点 | [CombatTriggerMath.cs](../../../src/Ecs/Combat/CombatTriggerMath.cs)、[CombatActSystem.cs](../../../src/Ecs/Systems/CombatActSystem.cs) |
| 装备/怪物参数进入实际面板 | [PlayerAttributeResolver.cs](../../../src/Domain/Combat/PlayerAttributeResolver.cs)、[GameDataCatalog.cs](../../../src/Domain/GameData/GameDataCatalog.cs) |
| Buff 数值通道注册表、配表解析与聚合缓存 | [BuffEffects.cs](../../../src/Domain/Combat/BuffEffects.cs)、[总纲 07 §7.9.5.3](../../../docs/design/总纲/07-战斗数值与内视规约.md)、`CombatModels.cs` 聚合缓存段（`BuffTotal`/`EffectiveStats`） |
| 玩家 Buff 到期裁决 | [PlayerBuffExpirySystem.cs](../../../src/Ecs/Systems/PlayerBuffExpirySystem.cs)、[PlayerBuffExpiryDispatch.cs](../../../src/Ecs/PlayerBuffExpiryDispatch.cs) |
| 派发、结算时序、同刻波与恢复回归 | [CombatTriggerPipelineTests.cs](../../../tests/Ecs.Tests/CombatTriggerPipelineTests.cs)、[CombatPhaseStateTests.cs](../../../tests/Ecs.Tests/CombatPhaseStateTests.cs)、[EcsCombatParityTests.cs](../../../tests/Ecs.Tests/EcsCombatParityTests.cs)、[CombatRestoreReproTests.cs](../../../tests/Ecs.Tests/CombatRestoreReproTests.cs)、[CombatHookTests.cs](../../../tests/Domain.Tests/CombatHookTests.cs) |

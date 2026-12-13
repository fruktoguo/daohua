# 《道化太初》Gemini 全仓自动审查 · 待决定问题台账（需二次确认）

> **维护与联动规则（Gemini 全权维护）**：
> 1. 本台账专门收录全仓自动审查中发现的**涉及协议契约变更、玩法/数值语义裁定、数据库/持久化机制调整、跨层重构或历史测试去留**等需你二次确认的问题。
> 2. 每轮自动审查前，Gemini 会先检查本台账：
>    - 已存在于本台账且尚未批注的条目，**绝不重复提报**；
>    - 你可以在任意条目的「**用户裁定批注**」栏填写指令（例如：`同意修复`、`按方案A改`、`不是问题`、`暂不处理`），或在对话中直接告知编号；下一轮自动任务会立即按你的批注执行或排除，并将该条归档移入 [`docs/audits/gemini-audit-resolved.md`](./gemini-audit-resolved.md)。
> 3. **累计待裁定统计**（截至 2026-12-13 第 43 轮）：当前共 **54** 项活跃待裁定（`GA-PEND-001` ~ `GA-PEND-055`，其中 `GA-PEND-039` 已按方案 A 裁定落地并归档至 `gemini-audit-resolved.md`，其余保留原编号不重编；本轮新增 `GA-PEND-055`）。

---

## 待决定条目清单

### 1. `[GA-PEND-001]` WebSocket 连续 PVE 战斗增量包（`SnapshotDelta`）高频重复下发未变冷字段（网络传输损耗）

- **首次检出轮次**：2026-11-24 第 1 轮
- **类别**：可避免的网络传输损耗 / WebSocket 协议载荷设计
- **精确位置**：
  - `src/Server/Clean/ProtocolSnapshotMapper.cs:270-355`（`SectionPayload` 整段投影）
  - `src/Server/Clean/ProtocolSnapshotMapper.cs:544-592`（`ToCombatSection` 每次携带完整 `attributes`）
  - `src/Server/Clean/ProtocolSnapshotMapper.cs:343-353`（`PlayerSectionKind.Duel` 每次携带 `Reports`、`OfflineReport`、`DailyReport`）
  - `frontend/src/network/snapshot.ts:1464-1560`（前端增量分段覆盖合并）
- **现象与量化影响**：
  - 在持续 PVE 讨伐期间，每当战斗伤害、气血灵力或战报计数推进触发 `combat` 与 `duel` 分段标脏时，`ProtocolSnapshotMapper` 会按整段全量投影：
    1. `combat` 分段每次都重新投影并下发完整的玩家面板属性 `attributes`（即使 ` snapshot.WireAttributesChanged == false`、装备/Buff/境界在当帧均未改变）；
    2. `duel` 分段在 `CurrentReport` 每轮更新时，每次都顺带序列化并下发未发生变化的 `Reports`（最多 10 条历史战报列表）与 `OfflineReport`（离线挂机单例战报）。
  - 实测在连续单人 PVE 场景中，`reports` / `offlineReport` / `dailyReport` / 未变 `attributes` 占 WebSocket 下行应用层字节的 **26% ~ 35%**（约 `7.9 MB ~ 16.7 MB / 在线战斗小时 / 人`）。
- **需二次确认原因**：
  - 修改 `combat` / `duel` 分段在 `SnapshotDelta` 中的字段可选性属于前后端共享 WebSocket 协议结构调整，需同步约定断帧重同步（`DeltaResyncPending`）与首次全量 `Snapshot` 的基线合入规则。
- **候选根治方案**：
  - **方案 A（推荐，增量热冷字段按修订号裁剪）**：全量 `Snapshot` 保持全部字段不变；在增量 `SnapshotDelta` 中，当 `snapshot.WireAttributesChanged == false` 时 `combat.attributes` 置 `null`（前端 `snapshot.ts` 保留上一次 `combat.attributes`），`duel.reports` 与 `duel.offlineReport` 仅在列表引用/版本发生变化时随增量下发，未变时省略并由前端保留既有内存引用。
  - **方案 B**：保持当前整段幂等覆盖语义不变，仅依赖已启用的 WebSocket `permessage-deflate`（`ServerMaxWindowBits = 12`）在传输层压缩重复 JSON 子串。
- **用户裁定批注**：`[待决定]`

---

### 2. `[GA-PEND-002]` 持久化 Worker 空队列固定 1 秒轮询产生常驻 PostgreSQL 空事务流量（后端数据库与网络开销）

- **首次检出轮次**：2026-11-24 第 1 轮
- **类别**：可直接优化的性能问题 / 数据库空转开销
- **精确位置**：
  - `src/Server/Clean/PostgresOutboxRepository.cs:66-103`、`src/Server/Clean/OutboxDispatchHostedService.cs`
  - `src/Server/Clean/PostgresSectionRepository.cs:758-835`、`src/Server/Clean/SectionFlushHostedService.cs`
  - `src/Server/Clean/ServerOptions.cs:130-134`
- **现象与量化影响**：
  - `OutboxDispatchHostedService` 与 `SectionFlushHostedService` 默认以固定 `1s` 周期轮询 `platform.integration_outbox` 与 `platform.section_flush_queue`。
  - 即使线上处于无待刷分段、无待派发 outbox 的空闲窗口，两个 Worker 仍每秒各自执行一次 `BEGIN -> UPDATE ... RETURNING (0 rows) -> COMMIT -> 连接池重置`，在真实 PG 协议层产生约 `8.7 ~ 8.8 MB / 小时` 的恒定双向空轮询流量与数据库唤醒开销。
- **需二次确认原因**：
  - 调整刷盘与 Outbox 轮询节拍会影响跨进程入队时的最大可见延迟上限（SLA）。
- **候选根治方案**：
  - **方案 A（有界阶梯退避 + 进程内信号唤醒）**：队列命中记录时保持立即连刷；连续空轮询时从 `1s` 阶梯退避至 `3s ~ 5s` 上限，同时在进程内 `EnqueueSectionsAsync` / Outbox 入队处通过 `SemaphoreSlim` / `Channel` 信号立即唤醒本地 Worker（兼顾本地 0 延迟与空闲期减少 70%~80% 空事务）。
  - **方案 B**：保持固定 `1s` 轮询不变。
- **用户裁定批注**：`[待决定]`

---

### 3. `[GA-PEND-003]` 服务端下发的自由句式战斗/系统日志与前端静态更新日志在英文模式下仍为中文（多语言架构）

- **首次检出轮次**：2026-11-24 第 1 轮（承接历史巡检 `L02` / `L03` 未决架构项）
- **类别**：语言包与跨端协议设计
- **精确位置**：
  - `src/Server/Clean/SimulationLogMapper.cs:34-120`、`src/Ecs/Systems/CombatActionRules.cs`
  - `frontend/src/components/LogFeed.tsx:33-110`、`frontend/src/components/EntityReference.tsx:860-905`
  - `frontend/src/data/changelog.ts:35-420`
- **现象与影响**：
  - 英文（`en-US`）模式下，日志流中的实体标签 `{{item:...}}` / `{{ability:...}}` / `{{enemy:...}}` 已能正确解析为英文名，但服务端 `SimulationLogMapper` 拼接的外层模板句式（如 `完成行动 ...，获得 ...`、`开始搜寻：...`、`施放 ...，对你造成 ... 点伤害`）以及 `changelog.ts` 的版本公告正文仍为中文原文。
- **需二次确认原因**：
  - 若将服务端日志改为下发结构化 `templateKey + args`，会改动 `LogEventDto` 协议与前端日志折叠/正则解析契约；同时你也无需维护不必要的英文长篇公告，需确认英文国际化的目标边界。
- **候选根治方案**：
  - **方案 A**：为 `LogEventDto` 增加可选结构化模板键与参数字典（或在前端 `LogFeed` 对固定服务端句式做无损模式映射翻译），`changelog.ts` 保持中文开发日志不翻译。
  - **方案 B**：当前阶段游戏日志流与更新公告明确以中文为准，将此项直接移入 `gemini-audit-resolved.md` 排除列表，后续不再扫描提报。
- **用户裁定批注**：`[待决定]`

---

### 4. `[GA-PEND-004]` 前端模拟器特质静态表 `combatConstants.ts` 与 `simulator/engine/rules.ts` 双份维护及描述国际化

- **首次检出轮次**：2026-11-24 第 1 轮
- **类别**：前端代码结构 / 语言包覆盖
- **精确位置**：
  - `frontend/src/game/combatConstants.ts:1150-1340`（`TRAIT_METADATA_MAP` 与动态缩放描述拼接）
  - `frontend/src/game/simulator/engine/rules.ts:508-555`（模拟器独立硬编码特质名称与属性表）
- **现象与影响**：
  - `combatConstants.ts` 中的 `TRAIT_METADATA_MAP` 与 `simulator/engine/rules.ts` 各自维护了一份特质 ID、中文名、`quality`、`cost` 与数值映射；且 `combatConstants.ts:1298-1315` 在计算特质成长描述时使用中文 `.replace('10 点', ...)` 硬编码字符串替换，在英文界面下会产生中英混杂或替换失效。
  - 此外，`frontend/src/game/simulator/engine/validator.ts` 中的 `SimulatorValidationError` 领域规则校验消息目前仍保留硬编码中文文案（供同构校验断言比对），若需完整外语化需与模拟器校验错误码方案一并统筹。
- **需二次确认原因**：
  - 收拢特质元数据真源并改为参数化 i18n 模板（`{value}` 占位符）会触及模拟器同构校验测试（`parityResolve.test.mjs` / `traitDescriptions.test.mjs`）。
- **候选根治方案**：
  - **方案 A**：将特质数值系数统一收拢为单一纯数据表，展示层名称与成长描述全部走 `game.trait.<id>.name` / `game.trait.<id>.description` 参数化占位符，彻底消除 `.replace('10 点', ...)` 中文字符串替换。
  - **方案 B**：保持现有双表与中文替换逻辑不变。
- **用户裁定批注**：`[待决定]`

---

### 5. `[GA-PEND-005]` 外部宗门驻地或未展开节点在同道队伍卡片中的 `nodeId` 显示回退策略

- **首次检出轮次**：2026-11-24 第 1 轮
- **类别**：裸 ID 漏出边界 / 协议投影
- **精确位置**：
  - `frontend/src/components/SocialPage.tsx:46-49`（`nodeLabel(nodeId, nodeNames, anyLabel)`）
  - `src/Server/Clean/Social/SocialRuntime.cs`（队伍 `PartyProfileDto` 节点字段）
- **现象与影响**：
  - 本轮已在 `ZongmenPage.tsx` 修复了玩家处于**本宗**驻地 `node.zongmen.<guid>` 时的显示名称；但在 `SocialPage.tsx` 的公开队伍大厅或聊天分享卡片中，如果某支队伍的目标地点指向**其他宗门**的私有驻地 `node.zongmen.<guid>`（不在静态 `maps` 目录中，且非当前玩家所属宗门），`nodeNames.get(nodeId) ?? nodeId` 仍会回退为原始 `node.zongmen.<guid>`。
- **需二次确认原因**：
  - 涉及非本宗私有驻地在公开队伍列表中应展示为通用文案（「宗门驻地」）还是由服务端在 `PartyProfileDto` 下发 `nodeName`。
- **候选根治方案**：
  - **方案 A（前端零协议改动兜底）**：在 `SocialPage.tsx` 的 `nodeLabel` 与 `entityNames.ts` 中识别 `node.zongmen.*` 前缀，当静态地图与本宗信息均未命中时，统一展示本地化词条 `social.zongmen.residenceFallback`（「宗门驻地」/ `Sect Residence`），绝不向界面暴露 `node.zongmen.<guid>` 裸 ID。
  - **方案 B（服务端协议扩展）**：在 `PartyProfileDto` 中由服务端附带解析后的 `nodeDisplayName`。
- **用户裁定批注**：`[待决定]`

---

### 6. `[GA-PEND-006]` 源码文本正则断言测试与历史里程碑命名测试的清理与下沉（遵循 `AGENTS.md` §9 测试瘦身纪律）

- **首次检出轮次**：2026-11-24 第 1 轮
- **类别**：冗余门禁测试 / 历史过渡命名清理
- **精确位置**：
  1. `frontend/src/components/worldMapVisibility.test.mjs`（读取 `WorldMapPanel.tsx` 源码字符串，用正则断言局部变量名与 `AbortController` 书写形式，而非测试行为）
  2. `frontend/src/game/terminalIdleTelemetry.test.mjs`（读取 `TerminalIdleOverlay.tsx` 源码字符串做正则匹配）
  3. `tests/Server.Tests/PersistenceResilienceV59Tests.cs`（类名带历史版本号 `V59`，内部覆盖的是现行权威死信队列、租约续期与毒丸冷却不变量）
  4. `tests/Server.Tests/ParticipationPersistenceTests.cs:625-628`（测试内部直接硬编码读取 `migrations/0037_v36_to_v37.sql`，而 `AGENTS.md` §3 规定 `migrations/` 应满足“可整体删除而不影响任何编译与测试门禁”的约束）
- **现象与影响**：
  - 上述第 1、2 项在 `AGENTS.md` 规定的 `<ItemTile>` 核心标的网格契约之外使用源码字符串正则锁死组件内部实现细节，重构局部变量名即导致假红灯；第 4 项使 `Server.Tests` 反向依赖了 `migrations/0037_v36_to_v37.sql` 文件存在性，违背了“`migrations/` 可整体删除”的硬规则。
- **需二次确认原因**：
  - `AGENTS.md` §9 规定“禁止删除、跳过或放宽测试来掩盖问题”，清理或改写既有测试文件需你明确授权。
- **候选根治方案**：
  - **方案 A**：
    1. 将 `ParticipationPersistenceTests.cs` 中对 `migrations/0037_v36_to_v37.sql` 的文件读取测试移除或改为基于 `PostgresSchema.Sql` 权威空库结构的行为验证，恢复 `migrations/` 目录可随时整体清空的独立性；
    2. 将 `PersistenceResilienceV59Tests.cs` 重命名为 `PersistenceResilienceTests.cs`（去除历史过渡版本号 `V59`）；
    3. 将 `worldMapVisibility.test.mjs` 与 `terminalIdleTelemetry.test.mjs` 中的脆弱源码正则断言精简或替换为纯逻辑行为单测。
  - **方案 B**：保留现有测试文件与断言不动。
- **用户裁定批注**：`[待决定]`

---

### 7. `[GA-PEND-007]` 主动物理技能未读取 `EffectiveStats.AttackPower`，导致「养剑术 / 青冥剑意」（`buff.jianyi`）对全部物理技能 0 加成却散功，且「煞力」（`buff.sha-li`）未乘技能倍率（战斗数值平衡裁定）

- **首次检出轮次**：2026-12-04 第 8 轮（5 路并行）
- **类别**：战斗伤害公式 / 流派数值平衡
- **精确位置**：
  - `src/Ecs/Systems/CombatActSystem.cs:374-376, 520-533, 613-614`
  - `src/Ecs/Combat/DeterministicCombatEngine.cs:281-284`
  - `frontend/src/game/simulator/engine/combatEngine.ts:391-395, 2043-2045`
- **现象与影响**：
  1. `CombatModels.EffectiveStats.AttackPower` 将战内攻击力加成（`BuffEffectChannel.AttackPower`，如碎罡·煞力 `buff.sha-li`）与攻击后段比率（`BuffEffectChannel.AttackPowerPostRatio`，如养剑术 / 雾隐青冥剑的 `buff.jianyi` 每层 `+30%`）统一折叠；
  2. 但 `CombatActSystem.CastSkill`（C# 第 375 行 / TS 第 2044 行）取技能攻击基数时读取了未折叠战内 Buff 的静态面板 `caster.Stats.AttackPower`，导致所有主动物理技能完全吃不到 `buff.jianyi` 的每层 `+30%` 物理攻击乘区（实际加成为 **0%**），却在第 614 行 `ConsumeJianyiAfterDirectDamage` 造成直伤后立即清空全部剑意层数，使「养剑术 + 藏锋（禁普攻纯技能）」流派及 30 级天品武器「雾隐青冥剑」在技能端的攻击乘区失效；
  3. 同时 `DeterministicCombatEngine.cs:284`（及 TS `395` 行）将 `context.Attacker.BuffTotal(BuffEffectChannel.AttackPower)` 平加在已乘完倍率的 `attack.AttackPower` 末尾，既不随技能 `damageRatio` 缩放，也会向 `damageRatio == 0` 的纯生命/护盾倍率技能附加固定攻击值。
- **需二次确认原因**：
  - 修复该处会直接改变线上「养剑术 / 雾隐青冥剑 / 碎罡」流派在 PVE 与 PVP 中的物理技能伤害数值平衡，且与在途 `TASK-20261130-05`（剑意层数化结算改造）存在设计联动，按规则交由你拍板确认。
- **唯一推荐方案**：
  - 将 `CombatActSystem.cs:375` 与 `combatEngine.ts:2044` 的 `caster.Stats.AttackPower` 改为 `caster.EffectiveStats.AttackPower`（法系同理读 `caster.EffectiveStats.SpellAttack`），并同步移除 `DeterministicCombatEngine.cs:284` 与 `combatEngine.ts:395` 末尾多余的 `+ context.Attacker.BuffTotal(BuffEffectChannel.AttackPower)`，使主动物理技能与普攻同源吃 `EffectiveStats.AttackPower`（既享受 `buff.jianyi` 后段乘区，也使 `buff.sha-li` 正常进入技能倍率基数且不污染 `damageRatio == 0` 技能）。
- **用户裁定批注**：`[待决定]`

---

### 8. `[GA-PEND-008]` 单人 PVE 战中触发即时增益丹药（止血散/生肌膏/黄芽丹/玄元丹/顺气丸等）双写 `ActiveBuff` 与 `CombatBuffState`，导致下一次出手面板刷新后本波剩余时间产生 `2×` 双倍结算（战斗数值平衡与黄金基线重录裁定）

- **首次检出轮次**：2026-12-04 第 9 轮（5 路并行，结合在途 `TASK-20261204-01` 穿透发现）
- **类别**：单人战斗消耗品结算数值 / 在线与离线等价性 / 模拟器黄金基线
- **精确位置**：
  - `src/Ecs/Systems/ActionExecutionRules.Resources.cs:671-731`
  - `src/Ecs/EcsActionPipeline.cs:294-318`、`src/Ecs/Engine/SimulationEngine.cs:785-800`
  - `frontend/src/game/simulator/engine/resourceBoundaries.ts:1209-1278`、`frontend/src/game/simulator/engine/simulationEngine.ts:381-403`
- **现象与影响**：
  1. 波次入场 `InjectCombatOnlyActiveBuffs`（`CombatActionRules.cs:2576`）遵循「仅将 `OutOfCombatPanel == BuffOutOfCombatPanel.None` 的战内专属通道注入 `unit.Buffs`」的不变量，因为 `HpRegen`、`MpRegen`、`DamageAbsorptionPoints`、`AttackSpeedPoints` 等 `OutOfCombatPanel != None` 通道已由 `PlayerAttributeResolver.ResolveForCombat` 从 `player.Buffs.Active` 折入 `unit.Stats`；
  2. 但单人战斗中触发即时丹药时，`ActivateInstantConsumables`（C# 第 681–698 行 / TS `resourceBoundaries.ts:1223-1251`）既将完整 `Effects` 写入 `player.Buffs.Active`，又未过滤 `OutOfCombatPanel == None` 便将全量通道再次注入 `liveUnit.Buffs` 与 `PlayerState.Buffs`；
  3. 一旦到达下一出手边界刷新面板（`SimulationEngine.cs:796` / 下一步 `Pipeline.cs:187` / 重连 `RestoreCombatBattle`），`unit.Stats.HpRegen` 已折入丹药回血（如 Lv30 玄元丹 `+2280`），同时 `unit.Buffs` 仍携带 `CombatBuffState(HpRegen = 2280)`，导致本波剩余时间内 5s 回复网格、瞬回丹 `hitpointRestoreRegenRatio` 基数及战内面板全部按 **`2×` 双倍（`+4560`）** 结算（跨入下一波或组队会话又恢复 `1×`）；此外 `EcsActionPipeline.cs:316` 缺少 `SimulationEngine.cs:793-799` 的 `acted` 边界刷新分支。
- **需二次确认原因**：
  - 修复该双计问题会直接将单人 PVE 波中即时回血/回蓝/减伤丹药的实际续航收益从当前的 `2×` 收敛回配表标称的 `1×`，直接影响单人越级讨伐数值体感，且需同步重录当前工作区正在编辑的 `frontend/src/game/simulator/__golden__/parityCases.json`（其中 `solo_rich_traits_1h` 战中服用了 `止血散`）。
- **唯一推荐方案**：
  - 在 `ActionExecutionRules.Resources.cs:689-698` 与 `resourceBoundaries.ts:1235-1252` 构建 `battleBuffs` 时与 `InjectCombatOnlyActiveBuffs` 保持严格同构，仅保留 `OutOfCombatPanel == BuffOutOfCombatPanel.None` 的战内专属通道；同时在 `EcsActionPipeline.cs`、`SimulationEngine.cs` 与 `simulationEngine.ts` 的 `EvaluateConsumablesAt` 激活消耗品后按修订号即时调用 `RefreshStats`（并在 `EcsActionPipeline.cs` 补齐 `acted` 边界刷新），随后从 C# 权威引擎重录一次 `parityCases.json`。
- **用户裁定批注**：`[待决定]`

---

### 9. `[GA-PEND-009]` PVP 斗法镜像对 `Buffs.Active` 战前丹药永久烘焙致 `2×` 叠加，而战内专属 `ExternalBuffs`（神行符/隐身符/合气丹）为 `0×` 失效

- **首次检出轮次**：2026-12-05 第 10~11 轮（5 路并行）
- **类别**：PVP 战斗数值平衡 / 战前增益继承口径
- **精确位置**：
  - `src/Domain/Player/PlayerDuel.cs:735, 786`（`BuildDuelMirror` 静态烘焙 `Buffs.Active` 与拷入 `ExternalBuffs`）
  - `src/Ecs/Combat/DuelScriptEngine.cs:129-130, 249-260, 665-679`（开战未注入 `ExternalBuffs`、战内再服同款丹药独立叠加）
- **现象与量化影响**：
  1. `BuildDuelMirror` 调用 `PlayerAttributeResolver.Resolve` 将战外 `OutOfCombatPanel != None` 的 `Buffs.Active`（如仅剩 `1s` 的玄元丹 `+2280` 回血或防御/攻击丹）永久烘焙进冻结的 `DuelCombatant.Stats`，使其在 300s 斗法中永不过期；战内再自动服用同款丹药时写入 `DuelCombatant.Buffs`，触发 **`2×` 双倍属性/回复叠加**；
  2. 与之相反，`OutOfCombatPanel == None` 的战前增益（神行符、隐身符、合气丹）虽被拷入 `DuelCombatant.ExternalBuffs`，但 `DuelScriptEngine` 开战从未将其注入 `unit.Buffs`，在 PVP 中实际为 **`0×` 无效**。
- **需二次确认原因**：
  - 统一口径会直接改变 PVP 斗法中战前丹药与符箓的实际收益上限（消除 `2×` 叠加并激活战前神行/隐身/合气），属于玩法与数值平衡裁定。
- **唯一推荐方案**：
  - 构建斗法镜像时剥离 `Buffs.Active` 对静态 `DuelCombatant.Stats` 的烘焙，统一按各战前增益的真实剩余秒数（上限截断至 300s）注入开战初始 `DuelCombatant.Buffs`，使所有战前丹符均按真实剩余时间自然到期、且战内同源触发维持 `1×` 刷新。
- **用户裁定批注**：`[待决定]`

---

### 10. `[GA-PEND-010]` 瞬发直伤符箓（血剑符/雷击符/惊涛符）享受满层「剑意」增幅却不散功、且不打断「藏锋」叠层

- **首次检出轮次**：2026-12-05 第 10~11 轮（5 路并行）
- **类别**：战斗机制与流派平衡（养剑术 / 藏锋 / 符法联动）
- **精确位置**：
  - `src/Ecs/Systems/ActionExecutionRules.Resources.cs:625-650`
  - `src/Ecs/ActionParticipationSessionEngine.cs:885-915`
  - `src/Ecs/Combat/DuelScriptEngine.cs:568-606`
- **现象与量化影响**：
  - 瞬发直伤符箓结算直接读取 `caster.EffectiveStats`（血剑符作为物理直伤可吃满每层 `buff.jianyi` `+30%` 物攻/暴击/爆伤），但造成直伤后既未调用 `ConsumeJianyiAfterDirectDamage` 散去剑意，也未更新 `LastDirectDamageAtSeconds` 打断「藏锋」叠层，使玩家可常驻满层剑意白嫖高爆发符箓输出。
- **需二次确认原因**：
  - 若原本有意允许「养剑藏锋 + 符箓」作为特殊流派共存，则属机制保留；若要求与普攻/主动技能直伤同口径散功并重置藏锋计时，则会改变符法流派强度。
- **唯一推荐方案**：
  - 瞬发直伤符箓造成实际直伤后统一对齐普攻/主动技能直伤口径：更新 `LastDirectDamageAtSeconds` 并在物理直伤结算后调用 `ConsumeJianyiAfterDirectDamage`。
- **用户裁定批注**：`[待决定]`

---

### 11. `[GA-PEND-011]` `secret_art.convert`（残卷推演合书）混入公开墙钟毫秒时间戳，可被脚本暂停微调刷出 100% 合书率

- **首次检出轮次**：2026-12-05 第 12 轮（4 路并行）
- **类别**：安全防作弊 / 随机源确定性与存档结构裁定
- **精确位置**：
  - `src/Ecs/Systems/ActionExecutionRules.Timed.cs:1281-1289`
  - `src/Domain/Player/SecretArtRules.cs:49-55`
- **现象与量化影响**：
  - 装备强化与化灵均使用与墙钟无关的 `DeterministicRoll.Next(seed, 0, completedRepeats, channel)`，唯独 `secret_art.convert` 使用 `SHA256($"{action.Id:D}:{action.CompletedRepeats}:{target.ToUnixTimeMilliseconds()}")`。由于 `action.Id`、`CompletedRepeats` 与结算时刻对客户端公开且无服务端私有盐，外部脚本可本地穷举未来毫秒并通过 `queue.pause` / `resume` 微调 `target`，将标称 `5%` 的秘籍合成率刷成 `100%`（若仅去掉时间戳而不引入服务端私有盐，因 `action.Id` 公开且轮末才扣残卷，仍可通过读条中途取消重排刷首轮种子）。
- **需二次确认原因**：
  - 彻底根治需在服务端存档头或角色表引入不向客户端下发的私有随机盐（涉及数据库/持久化字段扩展或服务端密钥派生约定）。
- **唯一推荐方案**：
  - 以服务端环境变量 HMAC 密钥（或 `game.player_state_heads` 私有随机种子列）对 `(playerId, action.Id, completedRepeats)` 计算 HMAC-SHA256 替代墙钟毫秒哈希，既保持离线补算确定性，又令客户端无法本地预计算任何轮次结果。
- **用户裁定批注**：`[待决定]`

---

### 12. `[GA-PEND-012]` `NodeBuildings.SpeedRatioFor` 低等级采集建筑直接覆盖高等级探索建筑引发反向减速

- **首次检出轮次**：2026-12-05 第 12 轮（4 路并行）
- **类别**：节点/宗门建筑数值公式语义
- **精确位置**：
  - `src/Domain/World/NodeBuildings.cs:75, 88`
- **现象与量化影响**：
  - `SpeedRatioFor` 对 `"gathering"` 技艺与无技艺纯探索行动（`ActionKind.Exploration`）均写为 `GatheringSpeedRatio > 0 ? GatheringSpeedRatio : ExplorationSpeedRatio`。当某节点已有高等级探索建筑（如 `+20%`），后续新建 1 级采集建筑（如 `+5%`）后，`GatheringSpeedRatio > 0` 成立，导致采集与纯探索行动加速均从 `+20%` 跌落至 `+5%`。
- **需二次确认原因**：
  - 修改建筑加速叠算/保高口径直接影响全图公共建筑与宗门建筑的实际产出速率。
- **唯一推荐方案**：
  - `"gathering"` 分支改为 `Math.Max(GatheringSpeedRatio, ExplorationSpeedRatio)` 保高不降，第 `88` 行无技艺纯探索行动改为仅读取 `ExplorationSpeedRatio`。
- **用户裁定批注**：`[待决定]`

---

### 13. `[GA-PEND-013]` 追忆秘境单波 `600s` 战斗超时判负机制在前端模拟器与后端权威引擎间分叉

- **首次检出轮次**：2026-12-05 第 12 轮（4 路并行）
- **类别**：追忆秘境战斗规则 / 双端同构裁定
- **精确位置**：
  - `frontend/src/game/simulator/engine/rules.ts:296`（`DUNGEON_WAVE_TIMEOUT_SECONDS = 600.0`）
  - `frontend/src/game/simulator/engine/combatActionRules.ts:916, 1132, 2002`
  - `src/Ecs/Systems/CombatActionRules.cs:528-565`
- **现象与量化影响**：
  - 前端模拟器对追忆秘境单波强制注入 `600s` 超时判负，而后端 ECS 生产引擎对追忆秘境无单波超时上限：高坦低攻流派单波超过 10 分钟时，模拟器预测通关率为 `0%`，真服却可磨死通关（或遭遇高回血怪陷入无限卡波）。
- **需二次确认原因**：
  - 为真服补齐 `600s` 超时或移除模拟器超时均会直接改变龟甲续航流在追忆秘境中的胜负判定。
- **唯一推荐方案**：
  - 后端 `CombatActionRules` 同步实装追忆秘境单波 `600s` 超时判负，既消除高回血怪死锁风险，也与模拟器预测 1:1 对齐。
- **用户裁定批注**：`[待决定]`

---

### 14. `[GA-PEND-014]` 非符箓类战斗消耗品（丹药等）通过「先卸空槽位、再重新装入」两步操作绕过槽位级冷却（涉及分段持久化结构与 Schema 版本推进）

- **首次检出轮次**：2026-12-05 第 13 轮（5 路并行）
- **类别**：战斗消耗品冷却防作弊 / 玩家分段持久化结构裁定
- **精确位置**：
  - `src/Domain/Player/PlayerAggregate.cs:620-690`（`ConfigureAutoUse` 与 `PlayerSettingsState.AutoUseSlots`）
  - `src/Domain/Player/PlayerStateDocument.cs`（`PlayerCombatStateDocument` 仅持久化 `TalismanCooldowns`，无通用消耗品冷却字典）
  - `src/Ecs/Systems/ActionExecutionRules.Resources.cs` / `src/Ecs/Combat/DuelScriptEngine.cs`
- **现象与量化影响**：
  - 本轮 `GA-FIX-20261205-09` 已在不改动持久化 Schema 的前提下封堵了单条命令同栏换槽、互斥槽顶替、配装预设切换清零冷却以及符箓跨栏切换刷 CD 的路径；但普通战斗丹药（如 60s 冷却的疗伤丹）冷却仍仅挂在 `AutoUseSlot.CooldownUntilUnixSeconds` 槽位记录上。若客户端先发一条 `queue.auto_use.configure(itemId: null)` 将槽位卸空（此时槽位无归属物品），紧接着再发第二条命令重新装回同名丹药，因聚合内不存在跨命令留存的非符箓物品冷却表，仍可重置丹药冷却。
- **需二次确认原因**：
  - 彻底按 `UniqueEffect ?? ItemId` 跨槽位卸空保留冷却，需在 `PlayerCombatStateDocument` 新增持久化字典（如 `ConsumableCooldowns`）并按 `AGENTS.md` §3 硬规则同步推进 `PostgresSchema.Version`、`SectionCodec.CurrentSchemaVersion` 及编写 `migrations/` SQL 脚本。
- **唯一推荐方案**：
  - 在 `PlayerCombatState` / `PlayerCombatStateDocument` 新增可缺省解码的 `ConsumableCooldowns`（键为 `UniqueEffect ?? ItemId`，值为截止 Unix 秒），卸下/触发/恢复战斗消耗品统一读写该表并在离线封顶时清理过期键，同步递增 `SectionCodec.CurrentSchemaVersion` 与 `PostgresSchema.Version`。
- **用户裁定批注**：`[待决定]`

---

### 15. `[GA-PEND-015]` 角色名片移除消耗品数量展示后，`PlayerCardAutoUseSlotDto` 仍执行离线余额/储备查库并明文下发完整库存数量及遗留未引用词条

- **首次检出轮次**：2026-12-05 第 14 轮
- **类别**：协议契约精简 / 无效数据库查询损耗与隐私暴露面裁定
- **精确位置**：
  - `src/Protocol/Contracts.cs:1424`（`PlayerCardAutoUseSlotDto` 的 `Quantity` / `OfflineReserveQuantity` 字段）
  - `src/Server/Clean/Social/SocialRuntime.cs:565-585`（公开/已解锁名片每次请求触发 `_assetBalances.LoadBalancesAsync` 与 `_participation.LoadOfflineReservesAsync`）
  - `frontend/src/network/protocol.ts:979-988`
  - `frontend/src/i18n/domains/social.zh.ts:504-506`、`frontend/public/locales/template.csv`、`frontend/public/locales/en-US.csv`（遗留 `social.card.{availableQuantity,offlineReserveQuantity,offlineReserveHint}` 3 条零引用词条）
- **现象与量化影响**：
  - 提交 `b3de9dfb`（`TASK-20261205-05`）按界面设计移除了角色名片消耗品槽的数量与离线储备展示，当时为避免扩散协议改动保留了 `PlayerCardAutoUseSlotDto` 原字段；这导致每次查看任意公开装配角色名片时，后端仍无条件执行 `_participation.LoadOfflineReservesAsync`（及离线目标的 `_assetBalances.LoadBalancesAsync`）数据库查询，并在 WebSocket 响应中向查看者明文暴露目标玩家背包及离线储备的精确消耗品库存数量，同时前端词典残留 3 条死词条。
- **需二次确认原因**：
  - 涉及跨前后端共享协议 `PlayerCardAutoUseSlotDto` 字段删减及死词条同步清理，需确认近期是否不再恢复名片消耗品数量展示。
- **唯一推荐方案**：
  - 从 `PlayerCardAutoUseSlotDto`（`Contracts.cs` 与 `protocol.ts`）移除 `Quantity` 与 `OfflineReserveQuantity`，删除 `SocialRuntime.cs:567-577` 的余额与离线储备查库聚合逻辑，并同步清理 `social.zh.ts`、`template.csv`、`en-US.csv` 中 `social.card.{availableQuantity,offlineReserveQuantity,offlineReserveHint}` 3 条未引用词条。
- **用户裁定批注**：`[待决定]`

---

### 16. `[GA-PEND-016]` 全仓装备 `physicalDamageReductionPoints` 批量改为 `damageAbsorptionPoints` 后，「奇门星罗袍」词条叠加失衡且总纲第 04 篇设计真源未同步

- **首次检出轮次**：2026-12-06 第 15 轮
- **类别**：装备数值平衡 / 配表与总纲设计真源一致性裁定
- **精确位置**：
  - `config/game-data/equipment/armors.json:833-854`（`equipment.qimen-robe`「奇门星罗袍」）
  - `docs/design/总纲/04-装备标准化预算与锻造升阶体系.md:7, 27, 64-65`（重甲物理防御套与精铁盾等仍记载为物理伤害减免 `physicalDamageReductionPoints`）
- **现象与量化影响**：
  - 提交 `9d7a51a2` 将全仓装备配表中的 `physicalDamageReductionPoints` 统一批量替换为全伤吸收 `damageAbsorptionPoints` 后：
    1. `config/game-data/equipment/armors.json` 中的 `equipment.qimen-robe`「奇门星罗袍」（原本为双修均衡阵师袍，设计为物理减免 `2` + 法术减免 `2` 对称各减 2%）因原 `physicalDamageReductionPoints: 2` 被直接替换为全伤吸收 `damageAbsorptionPoints: 2` 且保留了原有的 `spellDamageReductionPoints: 2`，导致实际结算变成**物理减免 2% + 法术有效减免约 4%（2 点全伤吸收 + 2 点术法减免）**，偏离同阶防具对称预算；
    2. `docs/design/总纲/04-装备标准化预算与锻造升阶体系.md`（§4.1、§4.3、§4.5）仍记载物理防御/生存套每件附带 `+2% 物理伤害减免（physicalDamageReductionPoints: 2）` 及精铁盾/赤铜盾为「物减」，与当前线上配表全伤吸收口径不一致。
- **需二次确认原因**：
  - 修改 `config/game-data/equipment/armors.json` 会改变线上玩家穿戴「奇门星罗袍」的实际法术减伤数值并更新 `GameDataCatalog` 指纹，且需确认重甲/盾牌全伤吸收改动是否为正式定稿以同步修订总纲真源。
- **唯一推荐方案**：
  - 移除 `config/game-data/equipment/armors.json` 中 `equipment.qimen-robe` 多余的 `"spellDamageReductionPoints": 2`（仅保留 `"damageAbsorptionPoints": 2` 实现物法对称各吸收 2%，并同步刷新模拟器黄金目录 `simulatorCatalog.json`），同时将 `docs/design/总纲/04-装备标准化预算与锻造升阶体系.md` 中的装备 `physicalDamageReductionPoints` /「物减」统一更新为全伤吸收 `damageAbsorptionPoints`。
- **用户裁定批注**：`[待决定]`

---

### 17. `[GA-PEND-017]` 宗门驻地（`node.zongmen.*`）内建筑首建与升级立项权限边界裁定

- **首次检出轮次**：2026-12-06 第 16 轮
- **类别**：宗门玩法权限边界 / 社交治理规则裁定
- **精确位置**：
  - `src/Server/EcsPlayerRuntimeAdapter.cs`（`building.build` 与 `building.upgrade` 分支）
  - `src/Domain/World/ZongmenRules.cs:49`（`ZongmenRules.CanManage(int role)`）
- **现象与量化影响**：
  - 当前只要玩家进入本宗驻地（`node.zongmen.<guid>`），任何职位成员（含刚入宗的杂役 `role = 6`）均可发起宗门驻地内建筑的首次建造（`building.build`）与升级立项（`building.upgrade`，包括宗门大殿升级立项），无需满足管理层权限 `ZongmenRules.CanManage(role)`（宗主/副宗主/太上长老/长老，`role <= 3`）；一旦立项占住 `TargetLevel > 0`，同建筑在完工前处于工程占用态。
- **需二次确认原因**：
  - 收紧驻地立项权限会改变普通弟子（内门/外门/杂役）在宗门驻地的共建交互体验（且需同步调整现有 `ZongmenIntegrationTests` 中普通成员发起建造的用例断言），属于宗门治理玩法设计取舍。
- **候选根治方案**：
  - **方案 A（推荐，立项归管理层、捐献归全员）**：在宗门驻地节点发起 `building.build` / `building.upgrade` 时校验当前成员职位满足 `ZongmenRules.CanManage(role)`，而材料捐献 `building.contribute` 保持全宗成员开放共建。
  - **方案 B**：保持当前驻地全员皆可自由立项与升级的开放共建规则不变。
- **用户裁定批注**：`[待决定]`

---

### 18. `[GA-PEND-018]` 斗地主（`DouDiZhuGame.cs`）地主破产奇数平分产生 `.5` 小数灵石及全员持续不叫无限重发锁定托管金规则取舍

- **首次检出轮次**：2026-12-06 第 16 轮
- **类别**：休闲对弈结算数值 / 托管金生命周期规则裁定
- **精确位置**：
  - `src/Domain/Social/DouDiZhuGame.cs`（破产赔付分摊与全员 `pass` 重发牌逻辑）
  - `src/Server/Clean/Social/SocialRuntime.cs`（斗地主托管金冻结与结算落账）
- **现象与量化影响**：
  - 存在两处规则边界：
    1. 当地主输牌触发破产保护且剩余可赔付灵石为奇数时，两名农民对半平分会向 `economy.player_asset_balances` 写入 `.5` 小数灵石（与坊市、商店等全整数灵石口径不一致）；
    2. 当三名玩家（或托管）连续多轮全员不叫地主（`pass`）时，牌局会无限重新洗牌发牌（`dealNumber++`）而不设最大流局上限，期间三方入场托管金持续处于冻结态。
- **需二次确认原因**：
  - 涉及奇数余数归属（向下取整退还地主 1 灵石 vs 按出牌先后/座位给首农 +1）以及连续全员不叫是「满 3 轮流局原额退还托管金解散」还是「第 3 轮强制首家当选 1 倍地主」的经典棋牌玩法拍板。
- **候选根治方案**：
  - **方案 A（推荐）**：奇数破产赔付对每名农民 `Math.Floor(cap / 2.0)` 取整（地主实际扣减 `2 * farmerGain`，杜绝 `.5` 小数灵石）；连续 3 轮全员不叫时流局散场并全额退还三方托管金（或强制首家 1 倍坐庄）。
  - **方案 B**：保持现有对半浮点结算与无限重发机制不变。
- **用户裁定批注**：`[待决定]`

---

### 19. `[GA-PEND-019]` 雾梦泽「采摘 雾灵草」等 5 处地图节点 `availableActionIds` 双向挂载缺口及暂无配方的五图稀有材/丹香配表规划

- **首次检出轮次**：2026-12-06 第 16 轮
- **类别**：世界地图行动挂载 / 五图材料与丹香内容规划裁定
- **精确位置**：
  - `config/game-data/actions/gathering.json`、`config/game-data/world/*.json`（雾梦泽「采摘 雾灵草」等 5 处行动声明了 `availableNodeIds`，但对应地图节点的 `availableActionIds` 未反向列入）
  - `config/game-data/items/materials.json`（五图稀有材料 `玄玉兽核`、`紫霄雷晶`、`太古玄心` 及消耗品/辅材 `寻灵香`、`地火引` 当前暂无任何制造配方或使用出口）
- **现象与量化影响**：
  - 5 个采集/探索行动在各自 `availableNodeIds` 指向了目标地图节点，但因对应地图节点的 `availableActionIds` 未同步挂载，前端地点行动面板与双向门禁视角下形成单边悬空；同时五图产出的 `玄玉兽核`、`紫霄雷晶`、`太古玄心` 与 `寻灵香`、`地火引` 玩家获取后暂无下游炼器/炼丹配方承接。
- **需二次确认原因**：
  - 需确认这 5 处节点行动是立即补挂进对应地图 `availableActionIds` 开放采集（并在 `DataTool` 启用双向挂载强校验），还是属于尚未开放的后续版本预埋内容；下游配方同样涉及高阶装备/丹药数值设计。
- **候选根治方案**：
  - **方案 A**：确认开放节点清单后补齐地图 `availableActionIds` 双向挂载并在 `DataTool` 开启双向一致性校验；未开放预埋材料明确标记规划批次或补齐对应筑基/金丹配方。
  - **方案 B**：维持预埋现状留待后续章节版本统一实装。
- **用户裁定批注**：`[待决定]`

---

### 20. `[GA-PEND-020]` 玩家无月卡离线后由 Ops 后台直发月卡的 `48h~72h` 尾段补算路径取舍

- **首次检出轮次**：2026-12-06 第 17 轮
- **类别**：冷挂机派发契约（`compute.v2`） / 离线补算架构与总纲真源口径裁定
- **精确位置**：
  - `src/Server/Clean/ColdCatchUpWorker.cs`（`TryEnqueueAsync` 月卡到期时间核对与 `48h~72h` 尾段延迟策略）
  - `src/Server/Clean/PostgresComputeJobRepository.cs`（`ScanColdPlayersAsync` 投影列筛选）
  - `src/ComputeNode` / `src/Server/Clean/ComputeDispatchContract.cs`（`ComputeAdvanceJobRequest` 契约）
  - `docs/design/总纲/33-月卡系统规约.md`
- **现象与量化影响**：
  - 当玩家在**未持有有效月卡**的状态下离线（持久化 `settings.monthlyCardExpiresAtUnixSeconds = 0`），随后由运维人员通过 Ops 后台直发月卡时，`game.player_monthly_cards` 与 `game.player_projection.monthly_card_expires_at` 已立即更新，但冻结在库内的 `settings` 分段载荷不便在无运行时所有权租约下跨层改写。
  - 第 17 轮（`GA-FIX-20261206-09`）已消除 `ColdCatchUpWorker` 在 `48h` 后每 15s 空转重扫的死循环：前 `48h` 由冷挂机节点正常按基础上限批算推进，越过 `48h` 后仅剩的 `48h~72h` 尾段按 `(player_id, offline_since)` 暂停冷派发，待玩家重连时由主服 `LoadOwnedAsync` 先合并 `monthlyCards.LoadAsync` 再一次补足至 `72h`。唯一差异是该极端场景下 `48h~72h` 尾段不会在离线期间提前刷入排行榜/投影，而是在上线瞬间结算。
- **需二次确认原因**：
  - 若要求离线期间也由 `ComputeNode` 提前批算该 Ops 直发月卡的 `48h~72h` 尾段，需要升级主服与计算节点之间的 `compute.v2 -> compute.v3` 派发契约（新增投影侧权威月卡到期覆盖字段并在 `ComputeResultCommitter` 重演校验侧同步对齐）；需裁定是否值得为此低频运维场景升级跨进程计算协议。
- **候选根治方案**：
  - **方案 A（推荐，零协议改动 + 微调文档说明）**：保持 `ComputeNode` 现行 `compute.v2` 字节级纯存档重演契约不变，离线后 Ops 直发月卡的前 `48h` 走冷批算、`48h~72h` 尾段在玩家重连时由主服 `LoadOwnedAsync` 无损一次补足，并在《总纲》第 33 篇补充一行说明该运维直发边界。
  - **方案 B（扩展 `compute.v3` 派发契约）**：在 `ComputeAdvanceJobRequest` 中新增可选 `ProjectedMonthlyCardExpiresAtUnixMilliseconds` 字段，`ComputeNode` 与 `ComputeResultCommitter` 重演器统一取 `max(settings, projected)` 作为离线挂机上限，使 `48h~72h` 尾段也在离线期间由冷节点批算落盘。
- **用户裁定批注**：`[待决定]`

---

### 21. `[GA-PEND-021]` 破境自动升档修炼打坐行动（`TryUpgradeCultivationActions`）时灵石注灵参数 `spiritStone` 是否随新等阶倍率同步缩放

- **首次检出轮次**：2026-12-06 第 18 轮
- **类别**：修炼打坐数值结算 / 挂机自动扣费体验裁定
- **精确位置**：
  - `src/Domain/Player/PlayerAggregate.cs:1507-1567`（`TryUpgradeCultivationActions` 与 `ResolveCultivationSpiritStoneScale`）
  - `src/Ecs/Systems/ActionExecutionRules.Timed.cs:450-473`（修炼每轮灵石注灵档位判定与扣减）
  - `config/game-data/actions/cultivation.json`（`cultivation.draw-qi` Lv.1 `scale=1`/`2` → `cultivation.foundation-condense` Lv.18 `scale=4` → `cultivation.core-condense` Lv.28 `scale=4`）
- **现象与量化影响**：
  - `TASK-20261206-05` 实装筑基期「筑基凝元」（Lv.18，`stoneScale = 4`，注灵三档为 `4 / 40 / 400`）与半步金丹「凝丹归元」后，当玩家在凡俗/练气期开启「引气入体」灵石注灵（例如开启二档 `spiritStone = 20` 获 `+100%`，或开启一档 `spiritStone = 1 ~ 2` 获 `+20%`）并在挂机中破境进入筑基时，`TryUpgradeCultivationActions` 仅将队列条目的 `ActionId` 替换为 `cultivation.foundation-condense`，原样保留了旧 `Intent.Parameters["spiritStone"]` 绝对数值：
    1. 原一档参数（`1` 或 `2`）因 `< 4` 在升档后注灵直接静默失效（变 `+0%`）；
    2. 原二档参数（`10` 或 `20`）因 `< 40` 在升档后悄然掉回一档（每轮扣 `4` 灵石仅 `+20%`）；原三档（`100` 或 `200`）掉回二档。
- **需二次确认原因**：
  - 若自动按 `newScale / oldScale` 放大 `spiritStone` 参数，可在破境后无缝维持玩家原本选定的注灵加速倍率，但也会在玩家离线未手动确认的情况下将每轮灵石消耗翻倍（如 `200 -> 400`）；涉及挂机经济安全与便利性的产品交互取舍。
- **唯一推荐方案**：
  - 在 `PlayerAggregate.TryUpgradeCultivationActions` 跨等阶替换修炼行动时，若 `oldScale != newScale` 且存在正数 `spiritStone` 参数，按 `Math.Round(oldSpiritStone * ((double)newScale / oldScale))` 等比升级参数以保持玩家所选注灵档位不变（当背包灵石不足新档位时，`ActionExecutionRules.Timed.cs:467` 既有保护会自动无损回退为基础无注灵产出，不会卡停修炼）。
- **用户裁定批注**：`[待决定]`

---

### 22. `[GA-PEND-022]` 组队战斗模拟器档案接口（`SimulatorEndpoints`）向队友及导出 JSON 暴露完整非战斗钱包资产的隐私收敛与退役 C# 推演 DTO 清理

- **首次检出轮次**：2026-12-06 第 18 轮
- **类别**：接口数据最小化与隐私边界 / 退役协议代码清零裁定
- **精确位置**：
  - `src/Server/SimulatorEndpoints.cs:47-52`（`GET /api/v1/players/{playerId}/simulator-profile` 资产投影）
  - `src/Protocol/CombatSimulatorContracts.cs:165-278`（早期已退役 C# WASM 模拟器遗留的 11 个零引用推演请求/结果 record）
  - `docs/design/总纲/07-战斗数值与内视规约.md:915`
- **现象与量化影响**：
  1. `SimulatorEndpoints` 当前将 `economy.player_asset_balances` 中所有存在于 `gameData.Items` 的条目原样装入 `SimulatorProfileDto.Assets` 返回。同队任意成员拉取队友预演档案或导出分享 JSON 时，均可看到目标玩家精确的 `currency.spirit-stone`（灵石）、`item.gongde` / `item.gongde-bound`（付费/绑定功德）、`item.monthly-card`（太初月令）及全量秘籍材料库存；而前端模拟器引擎实际仅读取 `Category == Consumable && UsableInBars.Contains(AutoUseBar.Combat)` 的战斗消耗品。
  2. `src/Protocol/CombatSimulatorContracts.cs:165-278` 中的 `SimulatorRunRequestDto`、`SimulatorRunResultDto` 等 11 个类型在全仓 C# 侧引用数为 `0`（推演已完全由前端 TS Worker 独立承载），且字段已落后于 `frontend/src/game/simulator/engine/types.ts`（缺失 `DungeonId`、`DungeonSummary`、五行分项与来源明细）。
- **需二次确认原因**：
  - 过滤 `SimulatorEndpoints` 返回资产会缩小对外 HTTP 响应载荷语义并需同步微调《总纲》§7.14（“普通钱包资产” → “战斗可用消耗品库存”）；删除 `Protocol` 公共类型属于跨层协议清理。
- **唯一推荐方案**：
  - 在 `SimulatorEndpoints.cs` 将导出 `assets` 过滤为 `item.Category == ItemCategory.Consumable && item.Consumable?.UsableInBars.Contains(AutoUseBar.Combat) == true`（同步更新《总纲》§7.14 文字），并按 `AGENTS.md` 兼容清零规则删除 `CombatSimulatorContracts.cs:165-278` 全部 11 个零引用退役 DTO。
- **用户裁定批注**：`[待决定]`

---

### 23. `[GA-PEND-023]` 云游散修求购供货底价倍率（`minSellPriceRatio = 2.00`）低于秘法「化灵」（`3.0×`）与「残卷推演」（`2.90×` 期望），存在低阶物资无风险套利倒挂

- **首次检出轮次**：2026-12-07 第 19 轮
- **类别**：经济系统数值平衡 / 跨系统套利闭环裁定
- **精确位置**：
  - `config/game-data/market.json:31`（`"minSellPriceRatio": 2.00`）
  - `src/Domain/Market/MarketBailoutRules.cs:258-263, 340-353`
  - `src/Domain/Player/SecretArtRules.cs:17-20, 39-43, 76-80`
  - `docs/design/总纲/34-坊市云游散修托底与传音议价规约.md:53-58`
- **现象与量化影响**：
  1. **与秘法「化灵」倒挂**：无制造配方的 T1 基础材料（如 `item.beast-hide` 兽皮，回收底价 $V = 6$）在云游散修处的最低供货价 $P_{\text{sell\_min}} = \lceil 2.00 \times V \times (1 + j) \rceil \approx 1.88V \sim 2.12V$；而当新手秘法技艺等级不低于物品等级（Lv.1 物品仅需秘法 Lv.1）时，`secret_art.liquefy` 成功率为 **100%**，单轮 5 秒稳定产出 **$3.0 \times V$ 灵石**。落后新手每日可挂买单耗尽 `playerDailyBuyNotionalLimit = 12,000` 灵石向云游散修进货并转手化灵，单号每日无风险净印钞约 **`5,400 ~ 6,000` 灵石**；且买单成交累加 `buy_notional` 会反向抵消全服净流出 `NetOutflow = max(0, sell_notional - buy_notional)`，不受全服 20 万熔断限制。
  2. **与秘法「残卷推演」倒挂**：T1 初阶功法残卷（`tier: 1`，如 Lv.2 残卷 $V = 110$）当前满足 `IsEligibleInstrument` 准入；而 `secret_art.convert` 无需任何技艺等级门槛，单张残卷 5% 概率合成全本（店售 $20V$，期望 $1.0V$）+ 95% 概率返还 $2.0V$ 保底灵石（期望 $1.9V$），系统回收期望恒为 **$2.90 \times V$**，同样显著高于云游散修约 $2.0 \times V$ 的供货价。
- **需二次确认原因**：
  - 上调 `minSellPriceRatio` 或将 `manualFragment` 移出求购供货范围属于直接修改《总纲》§34.2.3 / §34.3.2 与 `market.json` 经济平衡参数，影响落后新手求购基础材料与残卷的入手成本。
- **唯一推荐方案**：
  - 将 `config/game-data/market.json` 与《总纲》§34.3.2 的 `minSellPriceRatio` 上调至 **`3.20`**（使负向抖动 $-6\%$ 下供货底价仍为 $3.20 \times 0.94 = 3.008V > 3.0V$，彻底高于化灵与残卷推演收益上限，而有制造配方的丹药/过渡装仍可按 `max(V * 2.00, C_raw * 2.30)` 维持亲民供货价且拆解仅返 70% 原料无法套利），或同步在 `IsEligibleInstrument` 中排除 `manualFragment` 求购供货。
- **用户裁定批注**：`[待决定]`

---

### 24. `[GA-PEND-024]` `TASK-20261206-09` 功法通用回收价上调后，《总纲》第 04 篇 §4.6.3 妖兽战利品 `Common EV : Rare EV` 比例说明口径对齐

- **首次检出轮次**：2026-12-07 第 19 轮
- **类别**：设计总纲数值文档口径对齐
- **精确位置**：
  - `docs/design/总纲/04-装备标准化预算与锻造升阶体系.md:190-212`（§4.6.3 妖兽战利品价值定义机制）
  - `docs/design/总纲/05-技能神通与秘籍残卷体系.md:55-60`
  - `config/game-data/items/manuals.json`
- **现象与量化影响**：
  - 《总纲》第 04 篇 §4.6.3 现行示例按旧功法回收价（全本 `100` / 残卷 `10`）记载：T1 魔化野兔 `Common EV = 6.0 灵石`，稀有秘籍/残卷掉落 `Rare EV = 0.3 灵石（比值严格 20:1）`；木/火/水灵 `Common EV = 12.0 / Rare EV = 0.6（20:1）`。
  - 在途 `TASK-20261206-09` 按通用公式将 Lv.2 T1 全本/残卷回收价统一调整为 `2,200 / 110` 灵石后，魔化野兔的功法书页掉落期望已升至 `0.001 × 2200 + 0.02 × 110 = 4.4 灵石`（与常规材料 `6.0 灵石` 比值变为 `1.36:1`），文档中的 `0.3 / 0.6 / 1.0 灵石` 示例数值与现行配表不再一致。
- **需二次确认原因**：
  - 需确认第 04 篇 §4.6.3 的 `20:1 / 3:1 / 1:1` 预算规则是仅约束「锻造/突破稀有材料（不含按第 05 篇 §5.2 独立定价的功法秘籍/残卷副产物）」，还是按新功法回收价重写该节全部期望数值。
- **唯一推荐方案**：
  - 在 `04-装备标准化预算与锻造升阶体系.md` §4.6.3 段首明确注明「本节 `Common EV : Rare EV` 配比针对常规材料与首领/精英专属稀有材料；功法秘籍与残卷作为通用副产物统一执行第五篇 §5.2 回收价公式，单列核算」，并同步刷新文中示例说明与 `index.html`。
- **用户裁定批注**：`[待决定]`

---

### 25. `[GA-PEND-025]` `en-US` 语言模式下 `<UnitNumber>` 大数缩写体系（西方千进位 `K / M / B / T` vs 东方万进位 `万 / 亿`）统一裁定

- **首次检出轮次**：2026-12-07 第 20 轮
- **类别**：前端多语言数字排版 / 产品体验决策
- **精确位置**：
  - `frontend/src/game/unitNumberFormat.ts`
  - `frontend/src/components/UnitNumber.tsx`
  - `frontend/src/game/unitNumberFormat.test.mjs`
- **现象与量化影响**：
  - 当前大数缩写工具按修仙题材万进位阶梯（`10^4` 万、`10^8` 亿、`10^12` 兆）切分数量级；在 `en-US` 语言模式下若直接映射词条或保留 `10^4` 步长，与英语玩家习惯的千进位（`10^3 K`、`10^6 M`、`10^9 B`、`10^12 T`）存在心算错位，而切换进位基数又会影响紧凑格子宽度与 `unitNumberFormat.test.mjs` 既有断言。
- **需二次确认原因**：
  - 涉及英文版全局数值阅读习惯与修仙风味取舍，且改动进位阶梯需同步修订大数格式化契约测试。
- **唯一推荐方案**：
  - 按当前语言环境分流进位阶梯：`zh-CN` 保持 `万 / 亿 / 兆`（`10^4` 步进），`en-US` 采用标准千进位 `K / M / B / T`（`10^3` 步进，保留相同有效数字位数），并在 `unitNumberFormat.test.mjs` 补充双语对照单测。
- **用户裁定批注**：`[待决定]`

---

### 26. `[GA-PEND-026]` `src/Domain/Domain.csproj` 清理未使用的 `YuoCore` 项目引用与 `src/Ecs/Ecs.csproj` 开启 `TreatWarningsAsErrors` 编译门禁

- **首次检出轮次**：2026-12-07 第 20 轮
- **类别**：后端工程边界与编译门禁配置
- **精确位置**：
  - `src/Domain/Domain.csproj`
  - `src/Ecs/Ecs.csproj`
  - `AGENTS.md:37-47`（依赖方向图）
- **现象与量化影响**：
  - 行动与战斗调度迁入 `src/Ecs` 后，`src/Domain` 源码已零引用 `YuoCore.Abstractions` 与 `YuoCore.Ecs` 命名空间，但 `Domain.csproj` 仍保留这两项 `ProjectReference`（使纯领域库在编译期仍可误触 ECS 内核类型）；同时 `src/Ecs/Ecs.csproj` 尚未像 `Domain.csproj` / `Server.csproj` 一样显式开启 `<TreatWarningsAsErrors>true</TreatWarningsAsErrors>`。
- **需二次确认原因**：
  - 移除 `Domain.csproj` 的内核引用需同步调整 `AGENTS.md` §2 权威依赖方向说明，属于跨项目工程契约变更。
- **唯一推荐方案**：
  - 从 `src/Domain/Domain.csproj` 移除未使用的 `YuoCore.Abstractions` 与 `YuoCore.Ecs` 引用以物理锁死纯领域边界，在 `src/Ecs/Ecs.csproj` 增补 `<TreatWarningsAsErrors>true</TreatWarningsAsErrors>`，并同步更新 `AGENTS.md` §2 依赖图。
- **用户裁定批注**：`[待决定]`

---

### 27. `[GA-PEND-027]` 单人 PVE `Phase == Combat` 交战相位同时运行外层 5s 墙钟 `CompleteResourceRegeneration` 与战内 `CombatBuffTickSystem` 自然回复，造成双倍回血回蓝与步长切分分叉

- **首次检出轮次**：2026-12-07 第 21 轮
- **类别**：单人 PVE 战斗数值语义 / 在线与离线确定性一致裁定
- **精确位置**：
  - `src/Ecs/Systems/ActionExecutionRules.Resources.cs:78-115, 290-335`（`PrepareResourceBoundaryCore` / `CompleteResourceRegeneration`）
  - `src/Ecs/Systems/CombatActionRules.cs`（`FlushCombatState` / `SyncLiveEncounterResources`）
  - `src/Ecs/Systems/CombatBuffTickSystem.cs`（战内 5s 周期气血/灵力自然回复）
  - `frontend/src/game/simulator/engine/resourceBoundaries.ts`
  - `frontend/src/game/simulator/engine/liveCombatBattle.ts`
- **现象与量化影响**：
  - 单人 PVE 处于 `Expedition.Phase == Combat` 期间，战内 `CombatBuffTickSystem` 已按 5s 战斗时钟结算角色自然回血回蓝；与此同时外层 `ActionExecutionRules.Resources` 仍未在 `Phase == Combat` 时冻结 `RegenCarrySeconds`，继续每 5s 墙钟触发一次 `CompleteResourceRegeneration` 并通过 `SyncLiveEncounterResources` 灌入活跃战斗实例，导致单人 PVE 战内实际自然回复速率达到设计值的 **2 倍**（组队战斗已暂停外层回复，故组队与单人回复口径不一致），且外层回复写入时机随外部切片步长产生微幅边界差异。
  - **第 33 轮补充取证（建议随本条一并收口，不另占新编号）**：① 野外遭遇 PVP 斗法回放窗口（`Expedition.Phase == Duel`）同样未被外层 `PrepareResourceBoundaryCore` 排除，回放驻留期间仍会运行外层 5s `CompleteResourceRegeneration` 抬高斗法结束后的残血/残蓝；② C# 侧 `FlushCombatState` 与 TS 模拟器 `LiveCombatBattle` 在外层自然回复灌入时机上存在 C# `2×` vs TS `1×` 实时气血/灵力同步分叉，待拍板冻结交战相位外层自然回复后可一次性彻底对齐。
- **需二次确认原因**：
  - 在 `Phase == Combat` 期间暂停外层 `CompleteResourceRegeneration` 会使单人 PVE 战内自然回血回蓝减半回归单份设计值，直接影响低境界开荒续航平衡与 `frontend/src/game/simulator/__golden__/` 黄金基线预期。
- **唯一推荐方案**：
  - 与组队远征保持同一口径：单人远征处于 `Expedition.Phase is Combat or Duel` 时统一暂停外层 `RegenCarrySeconds` 累加与 `CompleteResourceRegeneration`（仅在旅行/搜寻/复活等待等非交战相位执行外层 5s 自然回复），双端 C# 与 TS 模拟器同步切换并刷新黄金测试基线。
- **用户裁定批注**：`[待决定]`

---

### 28. `[GA-PEND-028]` 特殊道具 `item.monthly-card`（「太初月令」）缺失专属 `.webp` 图标资产，触发通用占位图回退

- **首次检出轮次**：2026-12-07 第 21 轮
- **类别**：前端美术资产完整性
- **精确位置**：
  - `config/game-data/items/special.json`（`item.monthly-card`「太初月令」）
  - `frontend/src/assets/items/`（缺失 `item.monthly-card.webp`）
  - `art/items/`
- **现象与量化影响**：
  - 配表中的正式道具 `item.monthly-card`（「太初月令」）在 `frontend/src/assets/items/` 下尚无对应的 `item.monthly-card.webp` 图标文件，背包、商店、邮件附件与图鉴悬浮卡渲染该物品时会回退为默认占位图标。
- **需二次确认原因**：
  - 生成正式美术资产需调用本地 ComfyUI `moss-art` 2D 水墨厚涂道具管线并由用户确认令牌牌面视觉构图。
- **唯一推荐方案**：
  - 使用 `moss-art` 技能生成「太初月令」高分辨率透明底 PNG 母模归档至 `art/items/item.monthly-card.png`，并按 `AGENTS.md` §2 规范导出 `48×48 WebP (q90)` 至 `frontend/src/assets/items/item.monthly-card.webp`。
- **用户裁定批注**：`[待决定]`

---

### 29. `[GA-PEND-029]` 传送道具 `item.mingshi`（「命石」）缺失专属 `.webp` 图标与 `art/items/` 母模资产，触发通用占位图回退

- **首次检出轮次**：2026-12-07 第 22 轮
- **类别**：前端美术资产完整性
- **精确位置**：
  - `config/game-data/items/materials.json:938-949`（`item.mingshi`「命石」）
  - `frontend/src/assets/items/`（缺失 `item.mingshi.webp`）
  - `art/items/`（缺失 `item.mingshi.png`）
- **现象与量化影响**：
  - `TASK-20261207-06` 新增的传送道具 `item.mingshi`（「命石」）在 `frontend/src/assets/items/` 与 `art/items/` 下尚无对应的专属图标与高分辨率母模，储物袋、命石传送点弹窗（`MingshiModal`）、坊市与图鉴渲染该物品时会回退为通用占位图标。
- **需二次确认原因**：
  - 生成正式美术资产需调用本地 ComfyUI `moss-art` 2D 水墨手绘厚涂道具管线，并由用户确认星纹灵玉/命石主体造型与构图。
- **唯一推荐方案**：
  - 使用 `moss-art` 技能生成「命石」高分辨率透明底 PNG 母模归档至 `art/items/item.mingshi.png`，并按 `AGENTS.md` §2 规范导出 `48×48 WebP (q90)` 至 `frontend/src/assets/items/item.mingshi.webp`。
- **用户裁定批注**：`[待决定]`

---

### 30. `[GA-PEND-030]` `90f9a436` 新增道具 `item.suiling-pill`（「碎灵丹」）与 `item.yunling-stone`（「蕴灵石」）缺失专属 `.webp` 图标与 `art/items/` 母模资产

- **首次检出轮次**：2026-12-08 第 23 轮
- **类别**：前端美术资产完整性
- **精确位置**：
  - `config/game-data/items/pills.json:325`（`item.suiling-pill`「碎灵丹」）
  - `config/game-data/items/materials.json:1241`（`item.yunling-stone`「蕴灵石」）
  - `frontend/src/assets/items/`（缺失 `item.suiling-pill.webp` 与 `item.yunling-stone.webp`）
  - `art/items/`（缺失 `item.suiling-pill.png` 与 `item.yunling-stone.png`）
- **现象与量化影响**：
  - `90f9a436` 新增的丹药 `item.suiling-pill`（「碎灵丹」）与异材分解核心材料 `item.yunling-stone`（「蕴灵石」）在 `frontend/src/assets/items/` 与 `art/items/` 下尚无专属 `48×48 WebP (q90)` 图标与高分辨率母模，储物袋、系统商店、秘法分解预览及物品图鉴渲染这两项物品时会回退为通用占位图标。
- **需二次确认原因**：
  - 生成正式美术资产需调用本地 ComfyUI `moss-art` 2D 水墨手绘厚涂管线，并由用户确认丹纹/灵石造型构图。
- **唯一推荐方案**：
  - 合并 `GA-PEND-028`（`item.monthly-card`）与 `GA-PEND-029`（`item.mingshi`），由本地 ComfyUI `moss-art` 2D 水墨厚涂道具管线一次性批量生成「碎灵丹」与「蕴灵石」高分辨率透明底 PNG 母模归档至 `art/items/`，确认后按 `AGENTS.md` §2 导出 `48×48 WebP (q90)` 至 `frontend/src/assets/items/`。
- **用户裁定批注**：`[待决定]`

---

### 31. `[GA-PEND-031]` 高境界（`Lv.19+` / `Lv.30+`）服用「碎灵丹」退回 `HeavenGate.Entered == false` 空窗期存在 `3.0× -> 1.0×` 灵根瓶颈乘区降费套利窗口

- **首次检出轮次**：2026-12-08 第 23 轮
- **类别**：核心养成数值防套利 / 跨系统业务规则裁定
- **精确位置**：
  - `src/Domain/Player/PlayerHeavenGate.cs:144-147`（`ResetBySuilingPill` 将 `Entered` 置回 `false` 并清空 `ConfirmedValues`）
  - `src/Domain/Player/HeavenGateRules.cs:389`（`ResolveExpCapWithLinggen` 在 `!entered` 时退化为 `1.0×` 基础修为瓶颈）
  - `src/Domain/Player/PlayerAggregate.cs:1474-1509`（`CondenseGenji` 按当前 `HeavenGate.Entered` 计算 `expCap` 与凝练修为消耗）
  - `src/Ecs/Systems/ActionExecutionRules.Timed.cs:643-650`（`ResolveActionFoundationCost` 按当前 `HeavenGate.Entered` 计算逆命丹等底蕴配方成本）
  - `src/Server/EcsPlayerRuntimeAdapter.cs:1718-1778`（`progression.genji` 命令入口）
- **现象与量化影响**：
  - 正常流程下角色须在 `Lv.18`（叩天门）完成入天门方可晋升 `Lv.19+` 及 `Lv.30+`（半步筑基），入天门后升级修为瓶颈与底蕴配方基数均乘上灵根破境乘区（最高约 `3.0×`）。
  - 引入「碎灵丹」后，已达 `Lv.19+` / `Lv.30+` 的高境界角色服用碎灵丹会进入 `RealmLevel > HeavenGateRealmLevel && !HeavenGate.Entered` 的特殊空窗态；在此空窗期内暂不重入天门，直接执行 `progression.genji`（凝练根基）或炼制消耗 `FoundationCostRatio` 的高阶底蕴配方（如逆命丹），其单次修为/底蕴成本会从含灵根乘区（如 `2.5×~3.0×`）骤降至 `1.0×` 凡俗无灵根基数，待批量低价凝练/炼制完毕后再重入天门即可完成跨乘区套利。
- **需二次确认原因**：
  - 阻断该空窗期的具体玩法交互口径（直接禁入相关养成操作 vs 保留重置前灵根乘区下界）属于核心养成规则裁定。
- **唯一推荐方案**：
  - 对处于 `RealmLevel > HeavenGateRules.HeavenGateRealmLevel && !HeavenGate.Entered`（碎灵重塑空窗期）的角色，在 `PlayerAggregate.CondenseGenji`（`progression.genji`）及 `FoundationCostRatio > 0` 的底蕴消耗型行动准入/轮末复核中统一前置拦截，提示「灵根重塑未定，请先前往内视重入天门后再执行此操作」（双端同步提示），从机制上彻底闭合 `1.0×` 空窗降费窗口且无需新增存档字段。
- **用户裁定批注**：`[待决定]`

---

### 32. `[GA-PEND-032]` 论坛写路径 `CreateCommentAsync` 单帖最大有效评论楼层上限及已解决 Bug 帖（`status == 'resolved'`）是否关闭追评的业务裁定

- **首次检出轮次**：2026-12-08 第 23 轮
- **类别**：社交论坛防滥用阈值 / 业务状态机裁定
- **精确位置**：
  - `src/Server/Clean/Social/PostgresGuideRepository.Forum.cs:17-19`（`MaxCommentListLimit = 1000`）
  - `src/Server/Clean/Social/PostgresGuideRepository.Forum.cs:335-377`（`CreateCommentAsync` 仅锁定检查了 `question` 非 `open` 与 `trade` 为 `closed`）
- **现象与量化影响**：
  - 读路径 `ListCommentsCoreAsync` 单帖最多返回 `1000` 条评论，但写路径 `CreateCommentAsync` 尚未对单帖未删除有效评论总数设硬上限，极端灌水下超过 `1000` 楼的评论落库后无法在常规详情页完整展示；
  - 同时，提问帖（`status != 'open'`）与交易帖（`status == 'closed'`）在结帖/关闭后均已拦截继续评论，但运维已标记为 `resolved` 的 Bug 帖目前仍允许普通玩家继续无限追评顶帖。
- **需二次确认原因**：
  - 单帖最大楼层配额及已解决 Bug 帖是否允许玩家补充复现反馈属于社区运营规则，需你确认交互口径。
- **唯一推荐方案**：
  - 在 `CreateCommentAsync`（`FOR UPDATE OF gp` 锁内）增加单帖有效评论数硬上限 `gp.comment_count >= MaxCommentListLimit (1000)` 校验（超限返回 `409 COMMENT_LIMIT_REACHED`），并对 `board == ForumBoards.Bug && status == ForumPostStatuses.Resolved` 默认关闭追评（返回 `409 POST_LOCKED`，如需反馈复现引导另发新 Bug 帖关联原帖）。
- **用户裁定批注**：`[待决定]`

---

### 33. `[GA-PEND-033]` 队首讨伐/秘境行动处于已暂停（`QueuePaused`）或受阻（`Blocked`）且无活跃 `Expedition`/`Participation` 时，命石传送 `IN_COMBAT` 拦截口径裁定

- **首次检出轮次**：2026-12-08 第 23 轮
- **类别**：行动队列与命石传送交互规则裁定
- **精确位置**：
  - `src/Server/EcsPlayerRuntimeAdapter.cs:4875-4891`（`IsPlayerInCombat`）
  - `frontend/src/game/gameStore.ts:1082-1101`（`selectIsPlayerInCombat`）
- **现象与量化影响**：
  - 当前前后端判定「战斗中禁止命石传送（`IN_COMBAT`）」时，只要队首行动类型为 `Combat` / `CombatEncounter` / `Dungeon` 即一律视为战斗中——即便玩家已主动点击「暂停队列」（`Settings.QueuePaused == true`）或该讨伐/秘境因地点/体力不符处于 `Blocked` 停泊态，且尚未生成任何活跃 `Expedition` 或组队 `Participation`（例如刚入队秘境因不在秘境节点受阻，恰想用命石传送过去时却被队首秘境自身拦住，需先移出或调序才能传送）。
- **需二次确认原因**：
  - 暂停队列或受阻停泊态下的队首战斗行动是否放行命石传送属于玩家操作体验与防脱战边界约定，需你拍板。
- **唯一推荐方案**：
  - 前后端同步在 `IsPlayerInCombat` 与 `selectIsPlayerInCombat` 中放行「无活跃 `ActiveDuelId`、无任何队列项持有非空 `Expedition` 且无活跃组队 `Participation`，同时（`QueuePaused == true` 或 `head.Status == Blocked`）」的非交战停泊场景，使玩家在讨伐/秘境因异地受阻或暂停待命时可直接用命石传送就位，而一旦已建档 `Expedition`（寻怪/交战/复活中）仍严格拦截。
- **用户裁定批注**：`[待决定]`

---

### 34. `[GA-PEND-034]` `PostgresAccountRepository.RegisterAsync` 创号初始道号格式校验是否严格收紧对齐领域层 `PlayerAggregate.DisplayNamePattern`（`^[\p{L}\p{N}_·]{2,12}$`）

- **首次检出轮次**：2026-12-08 第 24 轮
- **类别**：账号注册输入契约 / 富文本伪造防护与压测夹具兼容性裁定
- **精确位置**：
  - `src/Server/Clean/PostgresAccountRepository.cs:178-192`（`RegisterAsync` 当前仅校验去控后 `normalizedName.Length is >= 1 and <= 64`）
  - `src/Domain/Player/PlayerAggregate.cs`（`EnsureCanRename` / `DisplayNamePattern` 强制 `^[\p{L}\p{N}_·]{2,12}$`）
- **现象与量化影响**：
  - 本轮 `GA-FIX-20261208-06` 已在 `RegisterAsync` 拦截 `\0`、控制字符与孤立 UTF-16 代理项，阻断了 PostgreSQL `22021` 编码报错；但 `RegisterAsync` 仍维持历史 `1..64` 字符宽口径，未执行领域层改名规则 `PlayerAggregate.DisplayNamePattern`（`^[\p{L}\p{N}_·]{2,12}$`）。
  - 因此新注册角色（或未填 `displayName` 回退超 12 位 `account` 名时）可创建长达 64 字或包含花括号/标点（如 `{{item:item.spirit-stone}}` 伪造富文本实体胶囊标记、空白夹杂等）的初始道号，与游戏内改名口径不一致。
- **需二次确认原因**：
  - `src/LoadTests` 与 `tests/Server.Tests` 部分既有集成/压测夹具在调用 `RegisterAsync` 时未显式传 `displayName`（默认回退形如 `acc_<guid>` 的 13~32 位账号名）或使用了带连字符 `-` 的测试角色名；若直接在 `RegisterAsync` 强拦 `> 12` 字符或连字符，会改变注册 REST 接口契约并需同步调整测试/压测夹具创号前缀。
- **唯一推荐方案**：
  - 在 `PostgresAccountRepository.RegisterAsync` 中分两路对齐领域规则：① 当调用方**显式传入非空 `displayName`** 时，严格按 `PlayerAggregate.DisplayNamePattern`（`^[\p{L}\p{N}_·]{2,12}$`）校验，不合法返回 `400 INVALID_DISPLAY_NAME`（彻底阻断超长名与 `{{...}}` 富文本标记注入）；② 当 `displayName` 为空回退账号名且 `normalizedAccount.Length > 12` 时，自动生成形如 `道友_{shortHash}` 的合规 2~12 字初始道号（或同步将 `LoadTests`/`Server.Tests` 显式长测试名收敛至 12 字以内后全量统一执行 `DisplayNamePattern`）。
- **用户裁定批注**：`[待决定]`

---

### 35. `[GA-PEND-035]` 首领「雷炎麒麟」第 0 槽「狱火之王」显式配置 `"triggerHpRatio": 1.0` 覆盖默认燃烧层数触发器导致开局空吞空转 60s 冷却（怪物配表与战斗数值平衡裁定）

- **首次检出轮次**：2026-12-08 第 26 轮
- **类别**：首领 AI 技能触发配表 / 战斗数值平衡与金标夹具重导裁定
- **精确位置**：
  - `config/game-data/monsters/cangwu_ruins_monsters.json:642-646`（`enemy.leiyan-qilin` 的 `skills[0]` 配置了 `"abilityId": "ability.yuhuo-zhiwang", "level": 1, "triggerHpRatio": 1.0`）
  - `config/game-data/abilities/spell_abilities.json:557-565`（`ability.yuhuo-zhiwang` 的 `defaultTriggers` 为 `target-enemy` `buff.ranhun >= 20`）
- **现象与量化影响**：
  - 怪物技能槽显式声明 `"triggerHpRatio": 1.0` 时会生成 `self current-hp-ratio <= 100%` 覆盖型触发条件，直接顶掉 `ability.yuhuo-zhiwang` 自身定义的 `target-enemy buff.ranhun >= 20` 默认触发器。
  - 导致隐藏妖王「雷炎麒麟」每场开局第 `0s`（场上尚无任何「燃烧」层数）立即先读条施放第 0 槽【狱火之王】，在 `0.5s` 空吞 `0` 层燃烧（获得 `0` 层「狱火」）并白白消耗 `4600 MP`、空转长达 `60.0s` 冷却，使其「雷劫/火焰风暴铺火 → 狱火之王吞噬全场燃烧爆发」的核心机制在首分钟完全落空。
- **需二次确认原因**：
  - 修改 `config/game-data/monsters/cangwu_ruins_monsters.json` 会显著提升「雷炎麒麟」首轮循环的实际术攻爆发强度，且按契约需同步重导冻结金标夹具 `frontend/src/game/simulator/__golden__/simulatorCatalog.json`，需你拍板确认。
- **唯一推荐方案**：
  - 移除 `config/game-data/monsters/cangwu_ruins_monsters.json` 中 `enemy.leiyan-qilin` 第 0 槽 `ability.yuhuo-zhiwang` 的 `"triggerHpRatio": 1.0` 字段，使其自然继承技能配表的 `defaultTriggers`（目标敌方 `buff.ranhun >= 20` 层时才触发吞噬），并运行 `node scripts/gen-simulator-catalog.mjs` 同步重导生产模拟器快照。
- **用户裁定批注**：`[待决定]`

---

### 36. `[GA-PEND-036]` 个人 PVP 斗法进行中（`ActiveDuelId != null`）被同设备单活切号触发 `ForceCompletelyOfflineAsync` 强卸导致半场斗法悬空风险（PVP 切号胜负规则裁定）

- **首次检出轮次**：2026-12-08 第 26 轮
- **类别**：同设备单活切号生命周期 / 个人 PVP 斗法胜负结算规则裁定
- **精确位置**：
  - `src/Server/EcsPlayerRuntimeAdapter.cs`（`ForceCompletelyOfflineAsync` 推进至 `now` 后若 `ActiveDuelId` 仍未自然结束，直接执行 `_offlineDuelResidents.TryRemove` + `ecs.ForceCompletelyOffline` + `ClearLoadedPlayerStateOwned` 强卸）
- **现象与量化影响**：
  - 当账号 A 正处于一场尚未完结的个人 PVP 斗法（`ActiveDuelId != null`）中，玩家在同一设备登录账号 B 触发 `DeviceSingleActiveCoordinator.EnforceAsync` → `ForceCompletelyOfflineAsync(playerA, now)` 时，若推进至 `now` 该场斗法仍未打完，账号 A 会被直接摘除 `_offlineDuelResidents` 并强卸出内存，既不再随斗法批推进完赛，也未结算胜负。
  - 其结果是：① 账号 A 重登时残留未结清的半场 `ActiveDuelId` 状态；② 若期间对手主动调整队首触发弃战路由 `RouteDuelForfeitAsync`，还会出现异常悬空或双败风险。
- **需二次确认原因**：
  - 同设备切号强制下线在业务规则上应判为「被切走的旧号主动脱战弃败」还是「后台保留离线斗法留驻直至本场打完再封顶离线」涉及 PVP 胜负与收益博弈边界，需你裁定。
- **唯一推荐方案**：
  - 在 `ForceCompletelyOfflineAsync` 推进模拟至 `now` 后，若 `snapshot.State.Duel.ActiveDuelId` 仍未自然结束，按「同设备主动切号视同本场斗法主动弃战」语义执行 `ApplyDuelForfeit` + `CommitSimulationAsync` + `TryRecordDuelCompletionAsync(forfeited: true)`，写妥封顶离线卸载并在玩家门外异步调用 `RouteDuelForfeitAsync` 判对手获胜结清，确保双方斗法账本与落盘状态零悬空。
- **用户裁定批注**：`[待决定]`

---

### 37. `[GA-PEND-037]` 在途 `MaxActiveAccountsPerDevice` 与 `DeviceQuotaOverrides` 白名单未贯通前置登录风控 `EvaluateAsync` 与完整版在线准入 `IHelloAdmissionHook.Admit`（风控跨模块配额口径裁定）

- **首次检出轮次**：2026-12-09 第 27 轮
- **类别**：账号风控与多开防线 / 跨模块白名单配额贯通裁定
- **精确位置**：
  - `src/Server/Clean/AccountAbuse/PostgresAccountRiskRepository.cs:258-354`（`EvaluateAsync` 在 `registration == false` 登录路径仍按固定 `accountAssociation` 阈值与同设备软风险分判定）
  - `src/Server/Clean/WebSocketRuntime.cs`（调用 `IHelloAdmissionHook.Admit` 传入原始 `policy` 的 `onlineDeviceQuota.Threshold`）
  - `src/Server/Clean/AccountAbuse/DeviceSingleActiveCoordinator.cs:308-345`（`ResolveEffectiveLimit`）
- **现象与量化影响**：
  - 当运维将 `MaxActiveAccountsPerDevice` 调高或在 `DeviceQuotaOverrides` 为特定测试/家庭共享设备与账号配置 >2 的活跃白名单上限时，`DeviceSingleActiveCoordinator.EnforceAsync` 虽已放行对应活跃数，但第 3 个及以上账号在 HTTP `/login` 阶段仍可能被 `PostgresAccountRiskRepository.EvaluateAsync` 的固定 `accountAssociation` 上限（`403 SEC-P01`）或同设备软信号累加分拒止，或在完整版 WebSocket `Hello` 准入阶段被 `IHelloAdmissionHook.Admit` 的静态 `onlineDeviceQuota.Threshold`（默认 `2`）以 `4006` 拦截。
- **需二次确认原因**：
  - `DeviceQuotaOverrides` 是否仅调节「已关联账号间的单活/多活切换数量」，还是同步作为登录关联上限与私有准入模块 `onlineDeviceQuota` 的权威特例放行依据，涉及安全风控策略边界与私有模块联动契约，需你拍板。
- **唯一推荐方案**：
  - 在 `registration == false` 的登录风控 `EvaluateAsync` 与 WebSocket 握手路径统一复用 `DeviceSingleActiveCoordinator.ResolveEffectiveLimit`：放宽登录态关联账号上限并在显式命中 `DeviceQuotaOverrides` 白名单时豁免同设备软风险拒止，同时在 `WebSocketRuntime` 握手调用 `admission.Admit` 前将计算出的 `effectiveActiveLimit` 覆盖注入局部策略副本的 `onlineDeviceQuota.Threshold`，实现登录、单活淘汰与私有准入三处配额口径完全一致。
- **用户裁定批注**：`[待决定]`

---

### 38. `[GA-PEND-038]` 双端 PVE 战报生成器对特质触发伤害（`trait.xuyi`、`trait.qingtianzhinu`）输出裸中文 `"触发 XXX"` 而非 `{{trait:id|name}}` 富文本实体标签（战报格式与黄金夹具重录裁定）

- **首次检出轮次**：2026-12-09 第 27 轮
- **类别**：战斗日志富文本标记 / 外语本地化与模拟器黄金夹具裁定
- **精确位置**：
  - `src/Ecs/Systems/CombatActionRules.cs`（PVE 战斗事件文本拼装对 `trait.*` 来源输出裸中文 `"触发 蓄意"` / `"触发 擎天之怒"`）
  - `frontend/src/game/simulator/engine/combatActionRules.ts`（TS 模拟器同构战报文本拼装）
  - `frontend/src/game/simulator/__golden__/parityCases.json`（含 `trait.xuyi` 战报消息断言的冻结对拍基线）
- **现象与量化影响**：
  - PVE 战斗日志中技能与怪物均使用 `{{ability:...}}`、`{{enemy:...}}` 富文本胶囊标记（支持悬停查看详情卡并在 `en-US` 下自动译为英文名），唯独 `trait.xuyi` 与 `trait.qingtianzhinu` 爆发附伤仍输出纯文本中文 `"触发 蓄意"` / `"触发 擎天之怒"`，导致日志内缺失特质悬浮卡且英文界面穿透中文特质名。
- **需二次确认原因**：
  - 修改双端战报输出模板会改变 `parityCases.json` 中携带 `trait.xuyi` 用例的黄金事件快照字符串，按冻结夹具纪律需经你确认后统一重录。
- **唯一推荐方案**：
  - 经确认后在 C# `CombatActionRules.cs` 与 TS `combatActionRules.ts` 将 `trait.*` 触发伤害统一格式化为 `触发 {{trait:${abilityId}|${displayName}}}`（接入 `check-log-markup.mjs` 守护），并从权威引擎同步重录 `frontend/src/game/simulator/__golden__/parityCases.json` 中的战报事件文本。
- **用户裁定批注**：`[待决定]`

---

### 40. `[GA-PEND-040]` `frontend/src/assets/scenes/` 下存放 4 张零代码引用的 AI 横幅与纯背景图（`daohua-banner-ai-1/2.webp`、`daohua-pure-bg-1/2.webp`），需确认迁往 `art/` 母模库归档还是保留供后续页面接入（美术资产目录归属裁定）

- **首次检出轮次**：2026-12-09 第 29 轮
- **类别**：前端美术资产治理 / `AGENTS.md` §2 生产与母模目录边界裁定
- **精确位置**：
  - `frontend/src/assets/scenes/daohua-banner-ai-1.webp`
  - `frontend/src/assets/scenes/daohua-banner-ai-2.webp`
  - `frontend/src/assets/scenes/daohua-pure-bg-1.webp`
  - `frontend/src/assets/scenes/daohua-pure-bg-2.webp`
  - 规范对照：`AGENTS.md` §2（`art/` 归档 AI 原图与候选稿件，`frontend/src/assets/` 仅接收当前生产运行时实际消费的资源）与 `scripts/gen-asset-manifest.mjs:134`
- **现象与量化影响**：
  - 全仓检索 `assets/scenes`、`daohua-banner`、`daohua-pure-bg` 均为 **0 引用**（既无 TS/TSX `import` / `import.meta.glob`，也无 CSS `url(...)` 引用）。因 Vite 仅打包被引用的模块资源，当前这 4 张图片虽不会进入 `frontend/dist` 生产构建产物，但滞留在 `frontend/src/assets/scenes/` 中与 `AGENTS.md` §2「所有 AI 原图、候选分层稿归档于 `art/`，生产前端目录只放实际生效运行时资源」的目录治理约定存在偏差。
- **需二次确认原因**：
  - 这 4 张场景横幅/底图可能是你近期为登录页、官网落地页、TapTap 宣发横幅或大地图背景预留的待接入美术素材，擅自移动或删除可能打断你的在途美术管线，故严格保持原位不动并交由你拍板。
- **可选方案与推荐项**：
  - **方案 A（推荐 · 若暂不接入运行时 UI，归档至 `art/scenes/`）**：将 `frontend/src/assets/scenes/*.webp` 迁移归档至 `art/scenes/`（受 `.dockerignore` 隔离），待后续具体 UI 组件正式接入时再按目标尺寸导出至 `frontend/src/assets/scenes/`。
  - **方案 B（若近期即将接入登录页/横幅 UI，保留现状）**：保留在 `frontend/src/assets/scenes/` 原位不动，并在本台账标记排除归档。
- **用户裁定批注**：`[待决定]`

---

### 41. `[GA-PEND-041]` 全服排行榜实现与《总纲》第 26 篇存在 3 处规则与展示分叉：境界榜同级按当前剩余 `Experience` 而非累计 `LifetimeExperience` 裁决、斗法榜平手漏 `RealmLevel`、个人榜漏填 `ZongmenPrefix`（排行榜并列裁决与宗门冠名裁定）

- **首次检出轮次**：2026-12-09 第 29 轮
- **类别**：全服排行榜排名规则 / UI 宗门冠名与《总纲》第 26 篇一致性裁定
- **精确位置**：
  - `src/Server/Clean/Leaderboards/LeaderboardRuntime.cs:627-668, 721-748`
  - `src/Server/Clean/Leaderboards/LeaderboardAssembler.cs:15-31, 177-210, 239-257, 294-312, 336-352, 405-448, 454-461`
  - `src/Protocol/Contracts.cs:1581-1602`、`frontend/src/components/LeaderboardPage.tsx:354-356, 400-411`
  - 设计真源与单测对照：`docs/design/总纲/26-全服排行榜与整点快照投影.md:19, 24, 113, 127`、`tests/Server.Tests/LeaderboardTests.cs:70, 85-92`
- **现象与量化影响**：
  1. **境界榜同级平手惩罚「叩天门」修士**：《总纲》§26.2 规定境界榜并列裁决为 `lifetimeExperience 降序 → player_seq 升序`（`game.player_projection` 亦已维护 `lifetime_experience` 列），但 `LoadBasePlayersAsync` 与 `CompareRealm` 实际按当前层剩余 `Experience` 降序排序，导致同处大境界圆满（如 `Lv.18` / `Lv.30`）消耗修为执行「叩天门」的修士名次反而瞬间跌至同级末尾。
  2. **斗法榜平手裁决漏掉 `RealmLevel`**：《总纲》§26.2 规定斗法榜并列裁决为 `duelLosses 升序 → realmLevel 降序 → player_seq 升序`，`LeaderboardAssembler.cs:416-423` 在比较 `DuelLosses` 后直接跳到 `PlayerSeq`。
  3. **11 张个人榜漏填与漏渲染 `ZongmenPrefix`**：《总纲》§26.7/§26.8 与 `LeaderboardEntryDto` 均已定义个人榜 `ZongmenPrefix` 字段，且 `RebuildAsync` 已加载全量宗门及成员，但 `LeaderboardAssembler` 构造全部 11 张个人榜条目时恒传 `null`，前端 `LeaderboardPage.tsx` 个人行也未渲染宗门单字冠名。
- **需二次确认原因**：
  - 调整境界榜与斗法榜并列排序规则会直接改变线上玩家榜单名次及既有 `LeaderboardTests.cs:85-92` 语义断言，并在全部个人榜行新增可见宗门前缀徽章，需你拍板是否对齐《总纲》第 26 篇。
- **唯一推荐方案**：
  - 三处统一对齐《总纲》第 26 篇设计真源：境界榜同级改按 `Math.Max(LifetimeExperience, Experience)` 降序裁决（消除叩天门名次倒挂），斗法榜平手补入 `RealmLevel` 降序裁决，并在 `LeaderboardAssembler` 与 `LeaderboardPage.tsx` 补齐 11 张个人榜 `ZongmenPrefix` 填充与 `.leaderboard-zongmen-prefix` 冠名展示，同步更新 `LeaderboardTests.cs` 预期断言。
- **用户裁定批注**：`[待决定]`

---

### 42. `[GA-PEND-042]` 提交 `3604de7b` 修改 `deploy/postgres-local-roles.sql` 未同步推进 `PostgresSchema.Version` 与存量库 `REVOKE` 迁移（且漏授 `leaderboard` 最小权限），同时 `compose.prod.yaml` 仍强耦合内嵌 `compute-node`（数据库角色升版与生产容器拓扑裁定）

- **首次检出轮次**：2026-12-09 第 30 轮
- **类别**：数据库角色权限 DDL / 生产部署连接角色与持久化版本号裁定
- **精确位置**：
  - `deploy/postgres-local-roles.sql:16-18, 39-55`
  - `src/Server/Clean/PostgresSchema.cs`（当前 `Version = 86`）、`docs/backend/db-version-changes.md`、`migrations/`
  - `deploy/compose.prod.yaml:79, 98-100, 148, 224-273`、`deploy/apply-prod-release.sh:22, 111, 134-160`、`deploy/migrate-prod-db.sh:108, 119, 178`
- **现象与量化影响**：
  1. **存量库 `daohua_worker` 越权权限未实际回收且 `daohua_app` 漏授 `leaderboard` schema 权限**：提交 `3604de7b` 收紧了 `deploy/postgres-local-roles.sql` 中 `daohua_worker` 的表授权，但生产发布链（`deploy-prod.sh` / `migrate-prod-db.sh`）与本地 `migrate-local-db.sh` 仅执行 `migrations/*.sql` 而不重跑 `postgres-local-roles.sql`，存量库在 `0053~0080` 历史迁移中被授予的 17 张无关业务表 DML 权限依然保留；同时 `postgres-local-roles.sql` 对 `daohua_app` 漏补 `leaderboard` schema 读写权限。按 `AGENTS.md` §3 硬规则，角色权限变更须递增 `PostgresSchema.Version`（`86 -> 87`）并编写 `migrations/0087_v86_to_v87.sql`。
  2. **生产编排内嵌 `compute-node` 容器仍未停用解耦**：`3604de7b` 提交说明为「停用内嵌计算节点」，但仅移除了本就不装配计算链的 `persistence-worker` 容器环境变量，`deploy/compose.prod.yaml` 仍常驻运行内嵌 `compute-node` 且 `app` 声明了 `depends_on: compute-node: condition: service_healthy`，`deploy/apply-prod-release.sh` 亦强制启动并校验 `compute-node` 健康状态。
- **需二次确认原因**：
  - 推进 `PostgresSchema.Version` 至 `87` 及调整 `deploy/compose.prod.yaml` / `apply-prod-release.sh` 内嵌 `compute-node` 服务编排拓扑属于持久化版本推进与生产部署拓扑裁定，需你拍板确认。
- **唯一推荐方案**：
  - 推进 `PostgresSchema.Version` 至 `87` 并新增幂等角色判断的 `migrations/0087_v86_to_v87.sql`（对存量 `daohua_worker` 执行 `REVOKE` 回收无关业务表权限，并为 `daohua_app` 补齐 `leaderboard` schema 授权，同步登记 `docs/backend/db-version-changes.md`）；若正式服当前无需同机内嵌计算容器，将 `compose.prod.yaml` 中 `compute-node` 移入可选 `profiles: ["embedded-compute"]` 并解除 `app` 与 `apply-prod-release.sh` 对其的硬依赖。
- **用户裁定批注**：`[待决定]`

---

### 43. `[GA-PEND-043]` 斗地主「飞机带单翅膀」牌型判定（双端 `DouDiZhuRules`）禁止对子拆作两张单牌翅膀，却允许两组相连炸弹（如 `3333+4444`）拆成三顺带剩余同点单牌降级为普通飞机（斗地主飞机带单规则口径裁定）

- **首次检出轮次**：2026-12-09 第 30 轮
- **类别**：斗地主核心牌型规则 / 前后端双端协议语义裁定
- **精确位置**：
  - `src/Domain/Social/DouDiZhuRules.cs:245-275, 279-297`
  - `frontend/src/components/doudizhu/doudizhuRules.ts:59-75, 139-143`
- **现象与量化影响**：
  1. **对子拆双单翅膀被拒（与四带二单不一致）**：当前 C# `Evaluate` 与 TS `evaluateHand` 在判定 `AirplaneWithSingles` / `planeSingle` 时，从牌频表扣除 `k` 组相连三张后强制校验剩余牌 `remainder.All(value => value <= 1)` / `remainder.every(([, c]) => c === 1)`。当玩家打出 `333+444+55`（8 张，一对 `55` 作为两张单翅膀）时直接判为非法牌型无法出牌，而同文件的 `FourWithTwoSingles` / `fourSingle`（如 `3333+55`）却明确允许对子作为两张单牌带出。
  2. **双连炸静默降级为非炸弹飞机**：若玩家选中两组相连四张炸弹（如 `3333+4444` 共 8 张），扣除各 3 张三顺后 `remainder` 恰为 `[3:1, 4:1]`，满足 `value <= 1`，导致两组炸弹在无提示下按普通 `AirplaneWithSingles` 非炸弹牌型打出，既不能管住非同型小牌也丧失两次炸弹翻倍收益。
- **需二次确认原因**：
  - 放宽或收紧飞机带单翅膀约束直接改变线上玩家习惯的斗地主牌桌合法牌型集合（全国竞技规则与民间欢乐规则对 `33344455`、翅膀含三张/对王及连炸拆飞机有不同流派界定），需你拍板本游采用的标准牌型口径。
- **唯一推荐方案**：
  - 双端 `DouDiZhuRules.cs` 与 `doudizhuRules.ts` 同步对齐主流欢乐斗地主口径：允许普通对子拆作两张单牌翅膀（移除 `remainder` 单点 `<= 1` 限制），但禁止双王同时作为两张单牌翅膀、禁止翅膀与机身组成相连三顺歧义或同点凑成四张炸弹（即机身任一点数总张数不得为 4，阻断 `3333+4444` 误当飞机打出），并补充双端对称牌型单测。
- **用户裁定批注**：`[待决定]`
---

### 44. `[GA-PEND-044]` 生产/本地角色清档脚本付费形象与解锁功德孤儿表蒸发、30 天外商店功德漏退及旁路表漏清
- **发现轮次**：2026-12-10 第 31 轮
- **代码定位**：`scripts/reset-player-game-data.sh:9-10, 144-145, 231-238, 316-324, 350-361, 364-491, 501`、`scripts/reset-outdated-players.sh:191-254`；对照 `src/Server/EcsPlayerRuntimeAdapter.cs:347-396, 2524-2534`、`src/Server/Clean/PostgresRetentionWorker.cs:200-216`、`src/Server/Clean/PostgresSchema.cs`、`deploy/compose.prod.yaml:71, 149, 189`
- **根因与影响**：(1) `reset-player-game-data.sh` 私建不在 `PostgresSchema.Sql` 中的 `identity.player_preserved_avatars` 写入已解锁形象后删空 `player_state_heads`/`player_state_sections`，但 C# 服务端创建新角色时零读取该表，且补偿功德仅统计 `transaction_type = 'shop.buy'`，漏退 `player.unlock_avatar`（5000 功德）且未重置 `game.player_monthly_cards` 免费皮肤标记；(2) `PostgresRetentionWorker` 滚动清理超过 30 天的 `shop.buy` 热表流水导致早期消费漏退；(3) 两脚本漏清 `economy.transient_idempotency`、`game.player_daily_checkins`、`game.duel_logs`、`social.loadout_inspect_grants`（`reset-outdated-players.sh` 另漏清邮件/兑换码/月卡/表情包表），且末尾重启服务名提示与 `compose.prod.yaml`（`app`/`compute-node`/`persistence-worker`）不一致。
- **可选裁定方向**：A. 新角色初始化时读取并消费 `identity.player_preserved_avatars` 恢复形象，或统一改为按永久台账全额退还形象解锁+商店功德并重置月卡皮肤标记，同时补齐旁路表清理与生产服务名；B. 若内测阶段不再使用该清档脚本，归档停用并在脚本入口加显著阻断提示。
- **用户裁定批注**：`[待决定]`

---

### 45. `[GA-PEND-045]` 提交 `4201f417` 上线半步金丹（`Lv.42`）内测封顶与筑基丹配方临时 `Lv.99` 门槛后《总纲》及 `index.html` 未注记内测口径
- **发现轮次**：2026-12-10 第 31 轮
- **代码定位**：`docs/design/总纲/03-修仙境界与四乘区数值底座.md:38-88`、`docs/design/总纲/06-持续消耗品机制与生活制造体系.md:323`、`docs/design/总纲/07-战斗数值与内视规约.md:340`、`docs/design/总纲/19-名词术语对照表.md:87`、`docs/design/总纲/index.html:2316, 2623, 5187`；对照 `config/game-data/actions/alchemy.json:137`、`src/Domain/Player/GenjiRules.cs:67-68`、`src/Domain/Player/PlayerAggregate.cs:863, 1534-1537`
- **根因与影响**：主干代码已将突破上限暂封顶于 `Lv.42`（半步金丹）并将 `alchemy.refine-zhuji-pill` / `ZhujiPillRecipeRealmLevel` 临时上调至 `Lv.99`，而《总纲》第 03/06/07/19 篇与阅读器快照仍仅记载正式版 `Lv.31`（筑基一层）解锁口径。
- **可选裁定方向**：A. 保留《总纲》正式版 `Lv.31` 终态设计基准不动，在对应条目旁补充「内测阶段暂封顶 `Lv.42`、筑基丹配方临时锁定 `Lv.99`」注记并执行 `node scripts/sync-master-viewer.mjs`；B. 确认《总纲》仅记录正式版终态设定，无需注记内测临时闸门。
- **用户裁定批注**：`[待决定]`

---

### 46. `[GA-PEND-046]` 传音 `ChatRuntime.SendAsync` 未核验 `{{order}}`/`{{guide}}`/`{{party}}`/`{{item}}` 富文本胶囊真伪，且 `chatMarkup.ts` 将长度 `>10` 的任意 URL/文本识别为 `<ChatSticker>`（聊天防伪与外链表情边界裁定）

- **首次检出轮次**：2026-12-10 第 33 轮
- **类别**：传音富文本协议安全 / 社交防钓鱼与外链图片隐私边界
- **精确位置**：
  - `src/Server/Clean/Social/ChatRuntime.cs`（`SendAsync` 消息正文校验链）
  - `frontend/src/game/chatMarkup.ts:420-436`（表情标记解析 `|| trimmed.length > 10`）
  - `frontend/src/components/ChatMessageContent.tsx`（胶囊与 `<ChatSticker>` 渲染）
- **现象与量化影响**：
  - 服务端 `ChatRuntime.SendAsync` 当前仅校验消息字数、速率与敏感词，未对玩家手输报文中的 `{{order:...}}`、`{{guide:...}}`、`{{party:...}}`、`{{item:...}}` 胶囊参数与真实坊市挂单/攻略帖/队伍/持仓对账，恶意玩家可伪造低价极品挂单胶囊或虚假队伍招募卡片误导点击；
  - 同时前端 `chatMarkup.ts:429` 在解析贴纸标记时包含宽松条件 `|| trimmed.length > 10`，会将非白名单托管的任意外部 URL 渲染为 `<ChatSticker>`，可能被用于构造死链裂图刷屏或借助第三方图片地址探测在线玩家客户端出口 IP。
- **需二次确认原因**：
  - 限制玩家自由手敲未持有物品图鉴胶囊（如聊配装时引用未拥有的天阶装备）或收紧自定义贴纸外链白名单，直接改变聊天分享交互自由度与贴纸中继协议约定，需产品侧拍板边界。
- **唯一推荐方案**：
  - 允许 `{{item:...}}` 等纯图鉴知识引用免持仓发送（仅由服务端按权威配表校正 `itemId` 合法性并剥离伪造显示名），对含交易/社交诱导属性的 `{{order:...}}` 与 `{{party:...}}` 在 `ChatRuntime.SendAsync` 校验对应订单/队伍真实存在（否则降级为普通纯文本），并将前端贴纸 URL 限定为本站 `/api/v1/stickers/` 中继路径或显式白名单源（移除 `trimmed.length > 10` 无条件放行分支）。
- **用户裁定批注**：`[待决定]`

---

### 47. `[GA-PEND-047]` 英文模式（`en-US`）下 `<UnitNumber>` / `formatUnitNumber` / `formatChineseSplitNumber` 仍输出中文万进制汉字（`万` / `亿` / `兆`）及既有单测断言口径裁定

- **首次检出轮次**：2026-12-10 第 33 轮
- **类别**：多语言数值缩写规范 / 修仙风味与国际惯例取舍
- **精确位置**：
  - `frontend/src/components/UnitNumber.tsx`
  - `frontend/src/game/format.ts`（`formatUnitNumber` / `formatChineseSplitNumber`）
  - `frontend/src/i18n/runtimeLocalization.test.mjs:177, 186`（显式断言英文环境下输出 `500万`）
- **现象与量化影响**：
  - 切换为 `en-US` 语言后，全站修为、灵石、伤害与挂单总额经 `<UnitNumber>` / `formatUnitNumber` 缩写时仍按 `10^4` 万进制输出中文汉字 `万`、`亿`、`兆`（例如 `500万`），且 `runtimeLocalization.test.mjs:177, 186` 当前显式锁定了 `500万` 断言，英文母语玩家无法直读数量级。
- **需二次确认原因**：
  - 切换为西文千进制 `K / M / B / T` 会改变英文模式下的分段阈值（`10^3` vs `10^4`）与紧凑胶囊宽度预算，且需同步改写 `runtimeLocalization.test.mjs` 既有契约断言。
- **唯一推荐方案**：
  - 按当前激活语言分流：`zh-CN` / `zh-TW`（及 `ja-JP` / `ko-KR` 汉字文化圈或按各自万进制词条）保持 `万 / 亿 / 兆` 四位分节，而 `en-US` 等西文语言在 `formatUnitNumber` / `<UnitNumber>` 中自动切换为千进制 `K / M / B / T`（悬停完整数字采用对应 locale 的千分位分隔符），并同步更新 `runtimeLocalization.test.mjs` 断言。
- **用户裁定批注**：`[待决定]`

---

### 48. `[GA-PEND-048]` `[待决定]` 群体技能（`allEnemies`）与击杀连锁（`chainOnKillCount`）多目标复用同一随机序号 `count = SkillCastCount + 1` 导致同面板目标破招/闪避/暴击 100% 同步绑定

- **首次检出轮次**：2026-12-10 第 34 轮
- **类别**：战斗随机流独立性 / 双端确定性黄金向量契约
- **精确位置**：
  - `src/Ecs/Systems/CombatActSystem.cs:864-955`（`count = caster.SkillCastCount + 1` 在群体目标循环与 `chainOnKillCount` 连锁追击间复用）
  - `frontend/src/game/simulator/engine/combatEngine.ts:2480-2585`（前端模拟器同口径复用 `caster.skillCastCount + 1`）
  - `frontend/src/game/simulator/__golden__/parityCases.json`
- **现象与量化影响**：
  - 单次群体技能（`target == "allEnemies"`）对多名敌方结算、以及击杀连锁（`chainOnKillCount`）跳转下一存活目标追击时，双端均把同一整数 `count = caster.SkillCastCount + 1` 传入命中/破招/闪避/暴击骰子通道，导致同一波次内属性相同的多名敌方目标 **100% 同步暴击或同步闪避/化解**，统计方差退化为完全相关。
- **需二次确认原因**：
  - 调整群体技能与击杀连锁的随机序号推进方式会直接改变确定性战斗随机流序列，需要按维护规范同步重刷双端冻结黄金向量 `frontend/src/game/simulator/__golden__/parityCases.json`。
- **唯一推荐方案**：
  - 对齐多段技能与群体进攻符箓既有口径，在群体技能目标循环与 `chainOnKillCount` 每次目标独立结算时逐目标推进 `caster.AttackCount`（或按目标顺位派生子序号），确保每个受击目标拥有独立正交的破招/闪避/暴击随机采样，并在裁定同意后双端同步更新 `frontend/src/game/simulator/__golden__/parityCases.json`。
- **用户裁定批注**：`[待决定]`

---

### 49. `[GA-PEND-049]` `[待决定]` 权威配表 `config/game-data/` 与前端词典 `game.zh.ts` / `en-US.csv` 存在 5 组 15 处 `zh_source` 双向漂移并在 `zh-CN` 运行时被词典覆盖

- **首次检出轮次**：2026-12-10 第 34 轮
- **类别**：配表与多语言词典单一真源对齐 / 工程门禁策略
- **精确位置**：
  - `config/game-data/items/manuals.json`
  - `config/game-data/actions/cultivation.json`
  - `config/game-data/actions/gathering.json`
  - `config/game-data/actions/zongmen.json`
  - `config/game-data/items/materials.json`
  - `config/game-data/equipment/weapons.json`
  - `frontend/src/i18n/domains/game.zh.ts`
  - `frontend/public/locales/en-US.csv`
  - `scripts/check-i18n-keys.mjs`
- **现象与量化影响**：
  - 权威 JSON 配表与前端 `game.zh.ts`（及导出的 `en-US.csv` `zh_source` 列）存在 **5 组共 15 键**双向文案漂移，且在 `zh-CN` 运行时前端组件优先消费 `game.zh.ts` 词条导致配表修改被静默遮蔽：
    1. 功法典籍与残页描述（`config/game-data/items/manuals.json`，10 键）：`game.item.item.tome.qingxin-jue.description`、`game.item.item.fragment.qingxin-jue.description`、`game.item.item.tome.fenxue-gong.description`、`game.item.item.fragment.fenxue-gong.description`、`game.item.item.tome.xiaozhoutian-gong.description`、`game.item.item.fragment.xiaozhoutian-gong.description`、`game.item.item.tome.cunshen-jue.description`、`game.item.item.fragment.cunshen-jue.description`、`game.item.item.tome.lianjing-huaqi-jue.description`、`game.item.item.fragment.lianjing-huaqi-jue.description`；
    2. 修炼与采掘行动描述（`config/game-data/actions/cultivation.json` 与 `config/game-data/actions/gathering.json`，2 键）：`game.action.cultivation.draw-qi.description`、`game.action.explore.mine-spirit-stone.description`；
    3. 宗门令牌炼制行动名（`config/game-data/actions/zongmen.json`，1 键）：`game.action.forge.zongmen-lingpai.name`（配表 `炼制宗门令牌` vs 词典 `宗门令牌`）；
    4. 绑定功德描述（`config/game-data/items/materials.json`，1 键）：`game.item.item.gongde-bound.description`（词典含每日签到与论道采纳说明，配表仍为旧版仅邀友说明）；
    5. 雾隐灵剑描述（`config/game-data/equipment/weapons.json`，1 键）：`game.item.equipment.wuyin-spirit-sword.description`（配表 `古道天品灵剑` vs 词典 `古道灵剑`）。
- **需二次确认原因**：
  - 上述 5 组属于双向演进（部分是配表润色较新、部分如 `gongde-bound` 是词典补齐了新玩法来源），需确认各组以配表还是词典作为权威中文源及配套英文重译范围。
- **唯一推荐方案**：
  - 第 1、2、3、5 组以 `config/game-data/` 配表最新文案为准同步刷入 `game.zh.ts` 并微调 `en-US.csv` 对应译文，第 4 组 `item.gongde-bound` 以 `game.zh.ts` 完整来源描述回写 `config/game-data/items/materials.json`；对齐完成后在 `scripts/check-i18n-keys.mjs` 开启配表名称/描述与 `game.zh.ts` 一致性强校验阻断后续漂移。
- **用户裁定批注**：`[待决定]`

---

### 50. `[GA-PEND-050]` `[待决定]` 边上赶路途中（`World.EdgeId != null`）优先插队的落点/黑名单语义，以及取消或上移跨过前置 `world.travel` 时 `2556e297` 隐式推导默认 `AnchorNodeId` 是否自动解绑

- **首次检出轮次**：2026-12-11 第 36 轮
- **类别**：行动队列与大世界赶路交互语义 / 默认锚点生命周期裁定
- **精确位置**：
  - `src/Ecs/Systems/ActionAdmissionSystem.cs`（`EdgeId != null` 时对 `ExcludedNodeIds` 与节点准入的判定）
  - `src/Domain/Player/PlayerAggregate.cs`（`Enqueue` / 队列重排 / 删除 `world.travel` 时的 `AnchorNodeId` 维护）
  - `src/Server/EcsPlayerRuntimeAdapter.cs`（`action.enqueue` 赶路途中默认锚点推导）
  - `frontend/src/App.tsx`（队列追加、上移与取消交互）
- **现象与量化影响**：
  1. `ActionAdmissionSystem.cs` 当前在角色处于边段半途（`World.EdgeId != null`）时豁免了 `ExcludedNodeIds` 节点黑名单检查，并允许无 `AllowedNodeIds` 约束的普通行动直接在半路无节点悬停态下优先插队执行；
  2. 提交 `2556e297` 为修复赶路途中追加队列丢失目的地锚点，对排在 `world.travel(A -> B)` 之后的追加行动静态写入了 `AnchorNodeId = B`；但当玩家随后手动取消该前置 `world.travel(A -> B)` 或将该行动上移跨过 `world.travel`（意图留在原节点 `A` 执行）时，因静态 `AnchorNodeId == B` 未解绑，`AutoTravelEnabled` 会再次自动插队生成一条赶往 `B` 的旅行，与玩家取消赶路的直觉相悖。
- **需二次确认原因**：
  - 改变边上赶路途中「优先插队」的落点规则（半路悬停即刻执行 vs 走完当前边段/退回最近节点）以及引入「显式选点锚定 vs 隐式跟随锚定」双态解绑规则，会直接改变玩家旅途改道与队列编排的操作手感及既有队列协议语义，需你拍板交互口径。
- **唯一推荐方案**：
  - 区分「用户显式指定地点（`ExplicitAnchor`）」与「跟随前置 `world.travel` 隐式推导的默认锚点」：当前置 `world.travel` 被删除或条目上移跨过前置 `world.travel` 时，自动联动重算/解绑隐式默认锚点（显式选点则保留）；同时对边上赶路途中（`World.EdgeId != null`）的优先插队改为默认插入在当前边段抵站之后（或先退回/走完最近节点落位后再执行），不再在半路无节点态豁免 `ExcludedNodeIds` 黑名单。
- **用户裁定批注**：`[待决定]`

---

### 51. `[GA-PEND-051]` `[待决定]` 感悟消耗特殊丹方（`IsGanwuCostRecipe`：筑基丹与逆命丹）仍享受「地火引」与建筑产出倍率经 `Math.Ceiling` 稳定双倍产出 2 枚（特殊感悟丹方产出倍率边界裁定）

- **首次检出轮次**：2026-12-12 第 37 轮
- **类别**：核心养成数值边界 / 特殊感悟丹方产出乘区裁定
- **精确位置**：
  - `src/Ecs/Systems/ActionExecutionRules.Timed.cs`（`ScaleOutput` 与 `HasActiveConsumableEffect` 炼丹产出倍率计算）
  - `src/Domain/Combat/CombatTraitRules.cs`（`IsGanwuCostRecipe` 豁免 `IsSlowCraftEffective`「慢工出细活」）
  - `config/game-data/actions/alchemy.json`（`alchemy.refine-zhuji-pill`、`alchemy.refine-reverse-fate-pill`）
  - `frontend/src/game/actionCalculations.ts`（行动产出预览折算）
- **现象与量化影响**：
  - 感悟消耗特殊丹方（`IsGanwuCostRecipe`：筑基丹 `alchemy.refine-zhuji-pill` 与逆命丹 `alchemy.refine-reverse-fate-pill`）虽已在 `CombatTraitRules.cs` 豁免「慢工出细活」双倍产出，但在 `ActionExecutionRules.Timed.cs` 中仍享受 `Lv.1` 凡俗持续消耗品「地火引」（`item.alchemy-flame`，单价 22 灵石，`alchemyMultiplier: 1.25`）及节点建筑炼丹产出倍率，经 `ScaleOutput` `Math.Ceiling(1 * 1.25) = 2` 零耗时惩罚 **100% 稳定双倍产出 2 枚**，直接将筑基丹与逆命丹的感悟单价折半。
- **需二次确认原因**：
  - 剥离特殊感悟丹方的地火引与建筑产出倍率会直接将玩家单炉筑基丹/逆命丹实际产出从 `2` 枚收紧回基准 `1` 枚，属于核心突破与洗点资源投放数值决策，需你拍板边界。
- **唯一推荐方案**：
  - 与 `CombatTraitRules.IsSlowCraftEffective` 保持同一设计口径，对 `definition.IsGanwuCostRecipe` 固定单炉产出 `1` 枚（不叠加普通炼丹产出倍率药剂与节点建筑产出倍率），并在 `HasActiveConsumableEffect` 中对 `IsGanwuCostRecipe` 屏蔽纯产出倍率药剂激活以免白扣地火引库存与持续时长，`frontend/src/game/actionCalculations.ts` 收益预览同步对齐。
- **用户裁定批注**：`[待决定]`

---

### 52. `[GA-PEND-052]` `[待决定]` 新增核心绑定资源 `item.ganwu`（「感悟」）缺失专属 `48×48 WebP` 图标与 `art/items/` 高清母模（美术资产生产批次）

- **首次检出轮次**：2026-12-12 第 37 轮
- **类别**：前端美术资产完整性
- **精确位置**：
  - `config/game-data/items/materials.json`（`item.ganwu`「感悟」）
  - `frontend/src/assets/items/`（缺失 `item.ganwu.webp`）
  - `art/items/`（缺失 `item.ganwu.png`）
- **现象与量化影响**：
  - 新增核心绑定资源 `item.ganwu`（「感悟」）在 `frontend/src/assets/items/` 与 `art/items/` 下尚无专属图标与高分辨率母模，储物袋、独立图鉴及筑基丹/逆命丹炼丹配方原料芯片渲染该资源时退化为文字占位瓦片或空图标。
- **需二次确认原因**：
  - 生成正式美术资产需调用本地 ComfyUI `moss-art` 2D 水墨手绘厚涂道具管线，并由你确认灵光玉简/道韵气旋主体视觉构图。
- **唯一推荐方案**：
  - 并入 `GA-PEND-028` / `GA-PEND-029` / `GA-PEND-030` 同一批次 `moss-art` 2D 水墨手绘厚涂道具管线，生成高分辨率透明底母模归档至 `art/items/`（`item.ganwu.png`），视觉确认后按 `AGENTS.md` §2 规范降采样导出 `48×48 WebP (q90)` 至 `frontend/src/assets/items/`（`item.ganwu.webp`）。
- **用户裁定批注**：`[待决定]`

---

### 53. `[GA-PEND-053]` `[待决定]` 新建配装勾选「导入当前装配」时服务端 `PlayerLoadoutPresets.Capture` 将释放条件写死进配装，与《总纲》§2.4.5 及前端详情页「导入当前配装」三态契约相反

- **首次检出轮次**：2026-12-12 第 39 轮
- **类别**：配装预设三态释放条件契约 / 前后端与《总纲》语义对齐裁定
- **精确位置**：
  - `src/Domain/Player/PlayerLoadoutPresets.cs`
  - `src/Server/Clean/LoadoutPresetCommand.cs`
  - `tests/Ecs.Tests/LoadoutPresetTests.cs`
  - `frontend/src/game/loadoutPresets.ts`
  - `frontend/src/game/loadoutPresets.test.mjs`
  - `docs/design/总纲/02-角色核心与常驻实体设计.md`
- **现象与量化影响**：
  - 《总纲》§2.4.5 与前端详情页 `captureCurrentLoadoutPresetConfig`（`loadoutPresets.test.mjs:72-75`）明确规定：新建配装勾选「导入当前装配」及详情页点击「导入当前配装」均不拷贝释放条件（保持 `abilityTriggers` / `consumableTriggers` 为空，即默认「不修改（跟随当前）」）；
  - 但服务端 `LoadoutPresetCommand.Save` 在 `importCurrent: true` 时调用 `PlayerLoadoutPresets.Capture` 克隆了角色当前全部释放条件写死进配装（且 `LoadoutPresetTests.cs:223-236` 显式断言保留触发条件），导致「新建导入」与「详情页导入」行为相反，且后续玩家调整实时释放阈值后一旦切回该配装即被静默覆盖回创建时的旧阈值。
- **需二次确认原因**：
  - 修改服务端 `importCurrent: true` 的捕获范围会直接改变新建配装导入的默认触发器持久化行为，并需同步改写既有回归单测 `LoadoutPresetTests.cs:223-236` 的契约断言，需你拍板确认。
- **唯一推荐方案**：
  - 按《总纲》§2.4.5 三态权威设计统一：令服务端新建配装 `importCurrent: true` 时不克隆释放条件（`AbilityTriggers = null`、`ConsumableTriggers = null`，默认全部槽位「不修改（跟随当前）」，仅在配装详情页单独编辑某条目条件时才写入覆盖项），并同步更新 `tests/Ecs.Tests/LoadoutPresetTests.cs` 对应断言。
- **用户裁定批注**：`[待决定]`

---

### 54. `[GA-PEND-054]` `[待决定]` PVP 斗法撮合按开战快照余额预烘焙胜负但回放窗口未托管/锁定计划消耗品，玩家可借坊市挂单冻结库存实现「零消耗白嫖胜局」

- **首次检出轮次**：2026-12-12 第 40 轮
- **类别**：PVP 斗法预烘焙回放与背包可用余额托管锁定契约
- **精确位置**：
  - `src/Server/EcsPlayerRuntimeAdapter.cs`
  - `src/Domain/Player/PlayerDuel.cs`
  - `src/Ecs/Systems/CombatActionRules.cs`
- **现象与量化影响**：
  - 斗法撮合在 `t = 0` 读取双方可用余额一次性推演 `0 ~ 300s` 剧本并固化 `ViewerOutcome`，但未对剧本计划消耗的符箓/阵盘/丹药施加托管锁定；
  - 在 `0 ~ 300s` 回放期间玩家可将包内高阶消耗品挂高价卖单冻结或店售，`TryApplyDuelPlaybackItem` 遇余额 `< 1` 仅静默跳过扣费而不改判已烘焙的胜局，赛后撤单即可零成本拿回消耗品。
- **需二次确认原因**：
  - 引入斗法待回放消耗品锁定或缺件违约判负会改变斗法进行中的坊市/店售可用库存规则与胜负判定契约，需你拍板边界。
- **唯一推荐方案**：
  - 在 `ActiveDuelId != null` 斗法回放期间按本场剧本待回放消耗品数量施加背包可用余额托管锁定（与强化锁定 `CountEnhanceLocked` 同构，坊市挂单/店售/邮寄/捐献不可动用待回放锁定份额），若极端路径下回放帧扣件仍不足则直接触发本方违约弃战判负。
- **用户裁定批注**：`[待决定]`

---

### 55. `[GA-PEND-055]` `[待决定]` 修行指南（`app.help.chapters.craft.sections.consumables.body` 与 `foundation.body`）双语词条将个人生效的 `聚灵阵盘` 误述为「全队回蓝 / restores MP for the whole party」且未同步 `v0.3.29` 生活伴生 `感悟` 机制

- **首次检出轮次**：2026-12-13 第 43 轮
- **类别**：修行指南帮助文案与配表/版本机制对齐裁定
- **精确位置**：
  - `frontend/src/i18n/domains/app.zh.ts`
  - `frontend/public/locales/template.csv`
  - `frontend/public/locales/en-US.csv`
  - `config/game-data/items/materials.json`
- **现象与量化影响**：
  - 配表中 `item.juling-formation-disk`（聚灵阵盘）配置为仅个人生效（`teamWide: false`），但修行指南 `app.help.chapters.craft.sections.consumables.body` 中英文词条仍将其描述为「全队回蓝 / restores MP for the whole party」，与实际战斗结算语义相悖；
  - 同时 `app.help.chapters.craft.sections.foundation.body` 生活底蕴小节仍停留在旧版描述，未同步 `v0.3.29` 上线的百艺精进伴生 `60%` `{{item:item.ganwu|感悟}}` 机制。
- **需二次确认原因**：
  - 涉及确认 `聚灵阵盘` 是维持现行「仅个人回蓝」配表设计并修正指南文案，还是调整阵盘 `teamWide` 机制，同时涉及玩家向帮助长文案与双语词条改写。
- **唯一推荐方案**：
  - 就地将 `consumables.body` 中英文「全队回蓝 / restores MP for the whole party」修正为「持续回蓝 / provides sustained MP recovery」，并在 `foundation.body` 双语词条补入百艺精进等量伴生 `60%` `{{item:item.ganwu|感悟}}` 说明，同步刷新 `template.csv` 与 `en-US.csv`。
- **用户裁定批注**：`[待决定]`

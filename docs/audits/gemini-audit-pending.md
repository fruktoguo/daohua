# 《道化太初》Gemini 全仓自动审查 · 待决定问题台账（需二次确认）

> **维护与联动规则（Gemini 全权维护）**：
> 1. 本台账专门收录全仓自动审查中发现的**涉及协议契约变更、玩法/数值语义裁定、数据库/持久化机制调整、跨层重构或历史测试去留**等需你二次确认的问题。
> 2. 每轮自动审查前，Gemini 会先检查本台账：
>    - 已存在于本台账且尚未批注的条目，**绝不重复提报**；
>    - 你可以在任意条目的「**用户裁定批注**」栏填写指令（例如：`同意修复`、`按方案A改`、`不是问题`、`暂不处理`），或在对话中直接告知编号；下一轮自动任务会立即按你的批注执行或排除，并将该条归档移入 [`docs/audits/gemini-audit-resolved.md`](./gemini-audit-resolved.md)。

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

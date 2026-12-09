# 《道化太初》论坛玩家反馈 · 待裁定问题台账

> **用途与维护规则**：
> 1. 本台账用于自动化论坛 Bug 巡检收录**无法仅凭现行设计真源与代码直接断定属于「代码 Bug」还是「玩法/数值设定诉求」**的玩家反馈帖。
> 2. 已明确核实并修复的真实 Bug、或已确认属于误报/符合现行设定的帖子不在本表堆叠（防重状态统一记录于本地 `output/forum-bug-triage-state.json`）。
> 3. 开发者可在「**裁定批注**」栏填写结论（如：`按 Bug 修复`、`符合设定/不改`、`转需求排期`）；后续巡检按批注闭环处理并移出待裁定列表。

## 待裁定反馈汇总表

| 编号 | 帖子 ID (`postId`) | 反馈时间 (UTC+8) | 发帖玩家 | 标题摘要 | 争议点 / 设定歧义 | 建议选项 | 裁定批注 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `FB-PEND-001` | `718a80f5-128d-465f-85e0-4cc715d313ad` | `2026-12-09 15:19:46` | 叶天帝 (`89442d37-1bdb-476e-a7a5-a7ffc0962ae8`, Lv.30) | 模拟器是否可以增加导入配装的功能？ | 玩家挂生产配装时希望在战斗模拟器内直接导入已保存的战斗配装预设，无需先切角色实时配装；属功能与交互增强诉求，需裁定入口位置、数据合成口径与「不修改」触发器语义 | 方案 A：在模拟器成员栏新增「套用本人配装预设」下拉（纯前端按 `gameStore.loadoutPresets` + 本人已学等级/当前触发器合成覆盖当前选中成员）；方案 B：扩展后端 `simulator-profile?presetId=` 权威合成返回；方案 C：维持现状不新增 | `[待裁定]` |

## 详细取证记录

### `[FB-PEND-001]` 模拟器是否可以增加导入配装的功能？

- **帖子信息**：`postId = 718a80f5-128d-465f-85e0-4cc715d313ad` · 板块：`bug`（当前 `status = open`）· 作者：`叶天帝`（`player_id = 89442d37-1bdb-476e-a7a5-a7ffc0962ae8`，`player_seq = 515`，境界 Lv.30）· 发布时间：`2026-12-09 15:19:46 UTC+8`（`2026-12-09T07:19:46.951733+00:00`）
- **玩家反馈原文**：
  - 标题：`模拟器是否可以增加导入配装的功能？`
  - 正文：`有时候生产想要模拟战斗，还需要手动切换战斗配装导入`
- **线上存档与代码取证**：
  - **正式服玩家存档现场**：解码 `game.player_state_sections`（`schema_version = 60`）可见，该玩家在 `loadout.state.presets` 中共保存了 5 套命名配装预设——4 套百艺生产配装（`强化`、`丹器`、`符阵`、`采集`，均仅挂内功 `ability.xuanyuan-yiqi-gong` 与百艺特质如 `trait.baiyitongming` / `trait.baigongxianshu` / `trait.xunhuo` / `trait.tingchui`）与 1 套战斗配装（`常规`，挂满 `star-piercer` / `pojun` / `shunshan` / `zhanyu` 四门武修主动技、5 项战斗特质及定制释放条件）。玩家日常驻留生产节点挂百艺行动时，身上实时装配为生产预设；此时打开战斗模拟器点「导入本人属性」只会拉取身上当前的生产装备/特质/空主动技槽，若在游戏内先手动切回「常规」战斗配装再导入，则会打断或污染当前百艺装配（组队锁定期间甚至受 `PartyLoadoutLock` 限制无法切换）。
  - **本地关联代码与设计文档**：
    - `src/Server/SimulatorEndpoints.cs:18-53` 与 `src/Server/SimulatorProfileCapture.cs:20-72`：`GET /api/v1/players/{playerId}/simulator-profile` 仅按角色当前实时生效的 `state.Loadout`、`state.Progression.TraitIds` 与 `state.Settings.AutoUseSlots` 捕获快照，未接收 `presetId` 参数，也未下发 `loadout.Presets`。
    - `frontend/src/components/simulator/CombatSimulatorModal.tsx:359-395, 1144-1219`：模拟器操作栏目前提供「导入本人属性」「导入队友」「导出配置 / 导入配置（JSON）」，无读取玩家已保存配装预设的入口。
    - `frontend/src/game/loadoutPresets.ts:93-190` 与 `docs/design/总纲/02-角色核心与常驻实体设计.md:209-215`（§2.4.5）：角色配装预设仅保存装备槽位及强化等级、5 个功法槽 ID（不含技能等级）、特质 ID 列表（不含特质等级）、自动消耗品槽及显式覆盖的释放条件（未单独修改的条目按「不修改（跟随当前）」缺省不落盘）。
- **待裁定分歧**：
  - **方案 A（推荐 · 纯前端在模拟器内叠加套用本人配装预设）**：在 `CombatSimulatorModal.tsx` 操作栏「导入本人属性」旁（或 `SimulatorProfileEditor.tsx` 顶部）增加「导入本人配装」下拉菜单（当 `gameStore.loadoutPresets.length > 0` 时展示）；选中某套预设后，先确保拿到本人基础快照（六维、境界、灵根、`abilityExperiences`、`unlockedTraits`、当前触发器），再按 §2.4.5 同构规则将该预设的装备（含强化）、功法槽（等级由本人 `abilityExperiences` 推导）、特质、战斗栏自动消耗品及预设内显式覆盖的释放条件（标记「不修改」的条目保留本人当前触发器）应用到当前激活的模拟器成员槽位。零后端协议与持久化改动。
  - **方案 B（扩展后端 `simulator-profile` 端点支持 `?presetId=`）**：由服务端 `SimulatorEndpoints` 在内存中对克隆出的 `PlayerAggregateState` 先执行一次与 `ApplyLoadoutPreset` 同构的候选装配解析再调用 `SimulatorProfileCapture.Capture`，前后端完全复用服务端单点套用校验（含背包实际持有强化件与双轨穿戴门槛过滤），但若玩家背包中某件战斗装备暂时挂单在坊市不在包内，服务端严校验会自动留空该槽位（而沙盒模拟器通常期望按预设原样推演）。
  - **方案 C（维持现行设定不新增）**：战斗模拟器定位为「实时角色快照 + 沙盒自由编辑 + 本地 JSON 导入导出」，玩家可将常用战斗推演阵容用「导出配置」保存为本地 JSON 按需导入，不耦合角色配装预设系统。
- **裁定批注**：`[待裁定]`

## 详细取证记录模板

<!-- 新增待裁定条目时，在汇总表追加一行，并在下方按此结构补充线上存档/代码核查证据：

### `[FB-PEND-001]` <帖子标题>

- **帖子信息**：`postId = <uuid>` · 作者：`<displayName>`（`player_id = <uuid>`）· 发布时间：`<YYYY-MM-DD HH:mm:ss>`
- **玩家反馈摘录**：<一句话概括玩家反馈的现象与预期>
- **线上存档与代码取证**：
  - 存档/日志现场：<关键分段字段或结算现场>
  - 相关代码与设计文档：`<path:line>` / `<docs/design/...>`
- **待裁定分歧**：
  - **方案 A（视为 Bug 修复）**：<改动点与影响范围>
  - **方案 B（维持现行设定）**：<设定依据与回复口径>
- **裁定批注**：`[待裁定]`
-->

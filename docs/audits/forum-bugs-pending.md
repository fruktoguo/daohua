# 《道化太初》论坛玩家反馈 · 待裁定问题台账

> **用途与维护规则**：
> 1. 本台账用于自动化论坛 Bug 巡检收录**无法仅凭现行设计真源与代码直接断定属于「代码 Bug」还是「玩法/数值设定诉求」**的玩家反馈帖。
> 2. 已明确核实并修复的真实 Bug、或已确认属于误报/符合现行设定的帖子不在本表堆叠（防重状态统一记录于本地 `output/forum-bug-triage-state.json`）。
> 3. 开发者可在「**裁定批注**」栏填写结论（如：`按 Bug 修复`、`符合设定/不改`、`转需求排期`）；后续巡检按批注闭环处理并移出待裁定列表。

## 待裁定反馈汇总表

| 编号 | 帖子 ID (`postId`) | 反馈时间 (UTC+8) | 发帖玩家 | 标题摘要 | 争议点 / 设定歧义 | 建议选项 | 裁定批注 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `FB-PEND-002` | `d59416f0-29ba-4658-9eaa-07ed28252acb` | `2026-12-10 01:31:43` | 紫府剑仙31 (`eb4773ce-3fe4-4fb7-9239-bef2b88d0fdf`, Lv.21) | 字体太小看不清 | 玩家仅反馈「字体太小看不清」，未指明终端设备或具体界面；现行前端按 `8px~14px` 紧凑高密度字号标准设计且「设置 → 显示」无字号/界面缩放档位，直接改全局字号或新增缩放设置涉及排版密度与坐标换算取舍 | 方案 A：在「设置 → 显示」新增多档字号/界面缩放（`标准 / 大字 / 特大`，裁定采用 `--text-*` Token 阶梯覆写并收拢硬编码小字，或根节点 `zoom` 等比缩放）；方案 B：无开关直接上调全局低阶字号地板（消灭 `8px~9px`、优化小字回退字体栈）；方案 C：维持现行紧凑字号规范或先在帖内追问具体设备与页面 | `[待裁定]` |

## 已自动采纳并落地记录（`auto_adopted`）

| 编号 | 帖子 ID (`postId`) | 反馈时间 (UTC+8) | 发帖玩家 | 标题摘要 | 落地摘要 | 状态 |
| --- | --- | --- | --- | --- | --- | --- |
| `FB-PEND-001` | `718a80f5-128d-465f-85e0-4cc715d313ad` | `2026-12-09 15:19:46` | 叶天帝 (`89442d37-1bdb-476e-a7a5-a7ffc0962ae8`, Lv.30) | 模拟器是否可以增加导入配装的功能？ | 按方案 A 自动采纳落地：在 `CombatSimulatorModal` 桌面操作栏与移动端更多菜单新增「本人配装」选择与「导入配装」，拉取本人最新快照后经 `applyLoadoutPresetToSimulatorProfile` 无损叠加指定配装预设（装备强化、特质、功法等级、战斗消耗品与显式覆盖触发器） | `auto_adopted` |
| `FB-PEND-003` | `7c3af113-2307-42b3-b6e9-e152efc769ec` | `2026-12-10 16:32:48` | 叶天帝 (`89442d37-1bdb-476e-a7a5-a7ffc0962ae8`, Lv.30) | 配装重置问题 | 按方案 A 自动采纳落地：`useActionLoadout(scopeKey)` 按 `playerId` 与细粒度技艺/行动类别（炼丹 `alchemy`、炼器 `forging`、制符 `talisman`、阵法 `formation`、采摘 `gathering`、采矿 `mining`、修炼 `cultivation`、讨伐 `combat`、强化 `enhance`、秘术 `secret-art`、秘境 `dungeon`、赶路 `travel`、组队 `party`）独立记忆上次选择，配装删除自动回退「不使用」，并移除提交/关窗后的强制清零 | `auto_adopted` |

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
- **裁定批注**：`auto_adopted`（纯正向操作体验优化，零数值/平衡性影响，已按方案 A 自动采纳并完成纯前端实现）

### `[FB-PEND-002]` 字体太小看不清

- **帖子信息**：`postId = d59416f0-29ba-4658-9eaa-07ed28252acb` · 板块：`bug`（当前 `status = open`）· 作者：`紫府剑仙31`（`player_id = eb4773ce-3fe4-4fb7-9239-bef2b88d0fdf`，`player_seq = 71`，登录账号 `wldfc`，境界 Lv.21）· 发布时间：`2026-12-10 01:31:43 UTC+8`（`2026-12-09T17:31:43.829852+00:00`）
- **玩家反馈原文**：
  - 标题：`字体太小看不清`
  - 正文：`字体太小看不清`
- **线上存档与代码取证**：
  - **正式服玩家存档现场**：核查 `identity.auth_sessions`、`identity.audit_events` 与 `game.player_state_sections`（`schema_version = 60`）可见，该玩家自 `2026-12-01T19:43:49Z` 离线挂机后，于 `2026-12-09T17:14:15Z`（北京时间 `12-10 01:14:15`）重新登录上线（驻留 `node.yunxi-village`，`settings.locale = "zh-CN"`，`tutorialStep = 3`，`tutorialRewardsStep = 7`，穿戴基础凡器五件套，功法槽为空）；`17:22:25Z` 结算停止持续 21,245 轮的 `combat.hunt-qi-beast`（讨伐 青云仙山）并切回 `cultivation.ningqi-guiyuan`（凝气归元），随后在 `17:31:43Z` 提交本帖，但未附截图、终端类型（Android APK `DaoHuaNative` / 手机浏览器 / 桌面端）或具体页面（`17:51:18Z` 再次上线后陆续完成了采摘凝气草、炼制引气丹、锻造青锋剑与前往青云山巅赶路等引导悬赏任务）。此外，正式服 `daohua-app` 当前容器启动于 `2026-12-09T15:09:03Z`，本地 `16:48:26Z` 修复战场头顶 10px 血蓝条深色主题黑边吞字的提交 `8267a7f8` 尚未随镜像发版，但本帖明确指向字号过小而非深色描边变黑。
  - **本地关联代码与设计文档**：
    - `frontend/src/styles.css:6, 68-90, 138, 9597-9680` 与 `docs/frontend/common-components.md:628-646`（§37.1）：全局采用紧凑高密度字号阶梯（`--text-3xs: 8px`、`--text-2xs: 10px`、`--text-xs: 11px`、`--text-sm: 12px`、`--text-base: 13px`、`--text-md: 14px` 为 `body` 默认字号），并在 `@media (max-width: 520px)` 窄屏断点下将 `body` 压至 `13px`、`.queue-combat-vital > strong` 压至 `9px`；同时 `frontend/src/styles.css` 与 `frontend/src/styles/expedition.css` 等样式文件中仍散落大量硬编码 `8px`~`11px` 字号规则，且全局衬线字体栈（`"Noto Serif SC", "Source Han Serif SC", "Songti SC", STSong, SimSun, serif`）在未安装思源宋体的 Windows 设备回退 `SimSun` 时 9~12px 笔画偏细易发虚。
    - `frontend/src/components/SettingsPage.tsx:523-573`、`frontend/src/game/themeStore.ts:1-70`、`frontend/public/theme.js:1-13` 与 `frontend/index.html:5`：「设置 → 显示」页签目前仅提供主题配色（`light` / `dark`）、语言切换与挂机伪装模式，无任何字号大小或界面缩放设置项；移动端浏览器与 Android APK WebView 玩家无法像桌面浏览器一样通过 `Ctrl +` 便捷放大。
    - `frontend/src/components/FloatingPopover.tsx:638, 661`、`frontend/src/components/WorldMapPanel.tsx:807, 1179, 1225`、`frontend/src/components/CombatArena.tsx:151-152, 2426` 与 `frontend/src/components/doudizhu/DouDiZhuTable.tsx:139, 243-278`：多处浮层定位、大地图拖拽缩放与牌桌飞牌动画直接依赖 `getBoundingClientRect()` 与指针视口坐标。
- **待裁定分歧**：
  - **方案 A（推荐 · 在「设置 → 显示」新增多档字号 / 界面缩放偏好）**：在 `SettingsPage.tsx` 显示页签新增 `标准` / `大字` / `特大` 三档本地显示偏好（写入 `localStorage` 并由 `frontend/public/theme.js` 首屏恢复）。技术实现上需二选一裁定：**A1（Token 阶梯放大 + 硬编码小字收拢）**——通过 `:root[data-font-scale="large"|"xlarge"]` 将 `--text-3xs`~`--text-xl` 阶梯上调 `+1px~+3px`（最低地板抬至 `10px~11px`）并把样式表中硬编码的 `8px~11px` 收拢为 `--text-*` Token，完全不影响 `getBoundingClientRect()` 坐标体系，仅需对固定像素窄槽（如 `26px` 竖屏队列双血条）做防溢出校验；**A2（根节点 CSS `zoom` 等比缩放 `100% / 110% / 120%`）**——连同固定槽位与图标等比放大不撑破局部框体，但需逐一校准 `FloatingPopover`、`WorldMapPanel`、`CombatArena` 与斗地主飞牌的屏幕坐标换算。
  - **方案 B（无开关直接上调全局默认低阶字号地板与小字字体回退栈）**：直接修改 `:root` 与 §37.1 规范，淘汰 `8px~9px` 极小字号、将次要说明与列表紧凑正文整体上移 `1px`，并在小字号场景优化无衬线/清晰回退字体栈。
  - **方案 C（维持现行紧凑高密度排版或先在帖内追问具体设备与页面）**：暂不改动全局字号体系，待 `8267a7f8` 发版后观察，或由「尐妖」在帖内追问玩家使用的终端（手机 APK / 手机网页 / 电脑）及最看不清的具体模块后再定点优化。
- **裁定批注**：`[待裁定]`

### `[FB-PEND-003]` 配装重置问题

- **帖子信息**：`postId = 7c3af113-2307-42b3-b6e9-e152efc769ec` · 板块：`bug`（当前 `status = open`）· 作者：`叶天帝`（`player_id = 89442d37-1bdb-476e-a7a5-a7ffc0962ae8`，`player_seq = 515`，登录账号 `147532689`，境界 Lv.30）· 发布时间：`2026-12-10 16:32:48 UTC+8`（`2026-12-10T08:32:48.250610+00:00`）
- **玩家反馈原文**：
  - 标题：`配装重置问题`
  - 正文：
    > `![图片](https://beeimg.us.ci/temp/a8445746a5570a7b3a958bcb5b3dae4a.png)`
    > `每次安排完人物，配装设置都会自动重置为不使用，需修改为记忆上次选择。`
    > `例：上次炼丹选择配装1，以后炼丹默认选择配装1；上次炼器选择配置2，以后炼器默认选择配装2`
- **线上存档与代码取证**：
  - **正式服玩家存档现场**：解码 `game.player_state_sections`（`schema_version = 60`）可见，该玩家在 `loadout.state.presets` 中维护了 5 套职责分明的配装预设：`强化`、`丹器`、`符阵`、`采集&化灵`、`常规`；发帖前后其 `action_queue` 正在执行绑定了 `强化` 配装快照的 `enhance.equipment`（目标 `equipment.jiying-scarf` +20，携带 `trait.wanjizhishendecifu` / `trait.baiyitongming` / `trait.wencui`），且 `settings.autoUseSlots` 中 `alchemy` 栏仍留有剩余 `179.7s` 的 `item.xuanming-incense`（玄冥香），说明玩家高频在炼丹/炼器/制符/采集化灵/强化/讨伐之间排程切换，每次弹窗或提交后重选配装操作负担较重。
  - **本地关联代码与设计文档**：
    - `docs/design/总纲/02-角色核心与常驻实体设计.md:213`（§2.4.5「选择与生效」）与 `docs/tasks/TASK-20261201-02-配装预设与行动切换.md:15`：设计真源明确约定「通用行动、单人秘境、强化、秘术及地图主动赶路的现有配置／确认部位提供『使用配装』，默认『不使用』即保持现状」。
    - `frontend/src/components/ActionLoadoutSelect.tsx:7-12`：`useActionLoadout()` 以 `useState('')` 初始化为 `noPreset`（`不使用`），注释明确定义为「每次发起的局部选择」。
    - `frontend/src/App.tsx:1877, 2265, 2619, 2718-2778`：`ActionModal` 在关闭或提交入队后卸载，下次点开任意行动弹窗均重新初始化为「不使用」；另需注意 `ActionDefinition`（`frontend/src/game/types.ts:355-366`）中炼丹、炼器、制符、布阵、精炼同属 `action.type === 'alchemy'`，须通过 `action.technique`（`alchemy` / `forging` / `talisman` / `formation` / `gathering` / `mining` / `enhancement`）区分炼丹与炼器。
    - `frontend/src/components/EnhancementPage.tsx:159-161, 382`、`frontend/src/components/SecretArtOperations.tsx:133, 163, 284`、`frontend/src/components/DungeonModal.tsx:94, 185, 203, 212`、`frontend/src/components/WorldMapPanel.tsx:567-568, 1919`、`frontend/src/components/SocialPage.tsx:816, 850`：强化、秘术（化灵/分解/转换）、单人秘境与地图赶路在每次提交或关窗时均显式调用 `loadout.reset()` 复位回「不使用」。此外，强化页（`EnhancementPage.tsx:161`）与秘术页（`SecretArtOperations.tsx:163`）在 `loadout.id` 非空时会将 `wornAtSelection` 置为 `undefined`（允许玩家把当前穿在身上的装备选为强化/化灵/分解目标，前提是开场套用预设会换下该装备）。
- **待裁定分歧**：
  - **方案 A（推荐 · 纯前端 `localStorage` 按角色 + 技艺/玩法类别记忆上次配装）**：为 `useActionLoadout(scopeKey?: string)` 增加可选作用域记忆键（按 `playerId` 隔离存入 `localStorage`，预设被删时沿用既有 `presets.some(...)` 校验自动回退「不使用」；玩家主动选回「不使用」也同样更新记忆）：
    1. `ActionModal` 按 `action.technique ? "tech:" + action.technique : "type:" + action.type` 分桶记忆（天然实现炼丹 `tech:alchemy`、炼器 `tech:forging`、制符 `tech:talisman`、阵法 `tech:formation`、采药 `tech:gathering`、采矿 `tech:mining`、修炼 `type:cultivation`、讨伐 `type:combat` 各自独立记忆）；
    2. `EnhancementPage`（`tech:enhancement`）、`SecretArtOperations`（`secret_art` 或按 `operation` 细分）、`DungeonModal`（`dungeon`）、`SocialPage` 组队就绪（`party`）各自记忆并移除提交后的 `loadout.reset()`；
    3. 需一并拍板：`WorldMapPanel` 地图主动赶路是否**保持默认「不使用」不记忆**（防止日常跑图误触发换装），以及默认带出非空配装时是否在下拉旁予以高亮提示（避免玩家临时手改身上单件装备后未留意被开场配装覆盖）。零后端协议与数据库迁移改动。
  - **方案 B（服务端 `PlayerSettings` 分段持久化记忆字典以支持多端同步）**：在 `PlayerSettings` 新增 `LastLoadoutPresetByScope` 字典并随行动入队或设置命令更新，PC 与手机/APK 跨设备共享记忆，但需按 `AGENTS.md` §3 推进 `PostgresSchema.Version`（`v86 -> v87`）、`SectionCodec.CurrentSchemaVersion`（`v60 -> v61`）并编写 `migrations/` 增量脚本。
  - **方案 C（维持总纲 §2.4.5 默认「不使用」或仅保留常驻页会话内选择）**：严格维持打开弹窗默认「不使用」以防误覆盖玩家临时手改的身上装配，或仅在 `EnhancementPage` / `SecretArtOperations` 同页连续提交多件装备时不调 `loadout.reset()`。
- **裁定批注**：`auto_adopted`（按用户授权转为自动采纳，按方案 A 完成按角色与细粒度技艺/玩法类别的本地配装记忆）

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

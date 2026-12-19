# 《道化太初》论坛玩家反馈 · 待裁定问题台账

> **用途与维护规则**：
> 1. 本台账用于自动化论坛 Bug 巡检收录**无法仅凭现行设计真源与代码直接断定属于「代码 Bug」还是「玩法/数值设定诉求」**的玩家反馈帖。
> 2. 已明确核实并修复的真实 Bug、或已确认属于误报/符合现行设定的帖子不在本表堆叠（防重状态统一记录于本地 `output/forum-bug-triage-state.json`）。
> 3. 开发者可在「**裁定批注**」栏填写结论（如：`按 Bug 修复`、`符合设定/不改`、`转需求排期`）；后续巡检按批注闭环处理并移出待裁定列表。

## 待裁定反馈汇总表

| 编号 | 帖子 ID (`postId`) | 反馈时间 (UTC+8) | 发帖玩家 | 标题摘要 | 争议点 / 设定歧义 | 建议选项 | 裁定批注 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `FB-PEND-002` | `d59416f0-29ba-4658-9eaa-07ed28252acb` | `2026-12-10 01:31:43` | 紫府剑仙31 (`eb4773ce-3fe4-4fb7-9239-bef2b88d0fdf`, Lv.21) | 字体太小看不清 | 玩家仅反馈「字体太小看不清」，未指明终端设备或具体界面；现行前端按 `8px~14px` 紧凑高密度字号标准设计且「设置 → 显示」无字号/界面缩放档位，直接改全局字号或新增缩放设置涉及排版密度与坐标换算取舍 | 方案 A：在「设置 → 显示」新增多档字号/界面缩放（`标准 / 大字 / 特大`，裁定采用 `--text-*` Token 阶梯覆写并收拢硬编码小字，或根节点 `zoom` 等比缩放）；方案 B：无开关直接上调全局低阶字号地板（消灭 `8px~9px`、优化小字回退字体栈）；方案 C：维持现行紧凑字号规范或先在帖内追问具体设备与页面 | `[待裁定]` |
| `FB-PEND-004` | `ced25d1b-3526-46b9-843a-792981de816e` | `2026-12-10 21:21:13` | 孙悟色 (`f1ed6711-3697-47d8-a710-9550397b441c`, Lv.18) | 关于建筑升级的优化 | 玩家作为单人宗门门主将驻地 4 座生产建筑升至 15~17 级需中断挂机往返驻地跑图十余趟、逐级点升级并投料，诉求设立「堆料池」一次预缴超量材料自动连升；涉及离线连续升级成长节奏、`game.node_buildings` Schema/惰性多级递推改造、不可退还超量材料风险，以及「多级堆料池」与「宗门面板远程管理驻地建筑」的路线取舍 | 方案 A：新增建筑「堆料池 / 指定多级目标等级预缴连升」（扩展 `game.node_buildings` 与多级循环惰性完工推算）；方案 B（轻量解痛点）：保持单级双进度与表结构不变，开放「同道 → 宗门 → 建筑」页签远程查看本宗驻地全部建筑并远程发起首建/升级/投料（免跑图打断挂机）；方案 C：A+B 组合落地，或维持现行亲身赴驻地单级营造设定 | `[待裁定]` |
| `FB-PEND-005` | `c39eeff7-b674-47a9-b866-2d614e103125` | `2026-12-11 01:24:09` | 叶天帝 (`89442d37-1bdb-476e-a7a5-a7ffc0962ae8`, Lv.30) | 组队自然回复效果异常 | 高战力队友带队快刷（单波交战 `~1.98s < 5s`）时，战内 `CombatBuffTickSystem` 每波从 `ElapsedSeconds = 0` 起算永不触达 `5s` 跳点，而 `ActionParticipationSessionEngine` 在战中推进 `RegenCarrySeconds >= 5` 时直接归零却不发回复（对比单人战斗 `CompleteResourceRegeneration` 在战中满 5s 仍照发回复且与战内 5s 网格双通道并存）；改动直接影响全模式续航数值与 `parityCases.json` 对拍基线 | 方案 A：组队战中暂停推进（冻结保留）`RegenCarrySeconds` 而不空转归零，并对齐单人战中是否保留资源窗外层 `CompleteResourceRegeneration`；方案 B：将单人/组队 5s 面板自然回复统一收敛到连续个人 `RegenCarrySeconds` 时钟（跨搜寻与短波次不丢跳、长波次不双跳）；方案 C：在组队 `CompleteBattleAdvance` 满 `5s` 且本波 `ElapsedSeconds < 5s` 时补发或按现行双端对拍基线专项排期 | `[待裁定]` |
| `FB-PEND-006` | `1b566c90-3f41-47a0-9597-a533a44238fa` | `2026-12-11 16:21:50` | 叶天帝 (`89442d37-1bdb-476e-a7a5-a7ffc0962ae8`, Lv.30) | 阴阳转化异常 | 「双极转换·阳/阴」（吟唱 `1.0s`、冷却 `60s`、增益 `60s`）若已完成 `1.0s` 吟唱，其 Buff 可正常经 `SoloConversionCarry` 跨搜寻期延续至下一波；但在波末收尾窗口存在两条「未完成吟唱即进入寻怪阶段」路径（① 致死一击命中后 `ICombatPveNextActionPhase` 先于 `PlayerWon` 触发起手吟唱，② `1.0s` 吟唱读条期间由阵盘反击/燃烧 DoT/队友击杀清空怪物转入 `Search`），由于 `CombatSkillTags.Start` 在起手瞬间即预提交 `SkillCooldownUntil = castEndAt + 60s` 且 `PlayerCombatSkillState.AdvanceIdle` 明确规定“离开战斗取消吟唱；已支付的灵力不退还”，与总纲 §7.7.2“吟唱完成才扣蓝进冷却”存在口径冲突，改动直接影响全局 PvE 技能排程/DPS 与 `parityCases.json` 冻结黄金对拍基线 | 方案 A（推荐 · 对齐总纲 §7.7.2）：全敌方阵亡时跳过 `DecideNextAction`，且波次结束/脱战取消未完成吟唱时回退本次预锁冷却（及预扣灵力），同步更新双端引擎与 `parityCases.json`；方案 B：波间 `Search` 相位冻结并跨波保留未完成吟唱进度而非在 `AdvanceIdle` 取消；方案 C：维持现行 `AdvanceIdle` 脱战取消吟唱不退还约定并仅拦截全灭当拍的多余 `DecideNextAction` | `[待裁定]` |
| `FB-PEND-007` | `503c5fd6-d733-419f-a738-7686377e84b2` | `2026-12-12 09:04:33` | 孙悟色 (`f1ed6711-3697-47d8-a710-9550397b441c`, Lv.19) | 强化界面可视化 | 玩家在长线强化（`+5 → +15`、`protectLevel = 10`，已跑 `2,330` 轮冲到 `+10` 掉回 `+9` 未达起护线直接归零至 `+1`）时诉求：① 强化页下方增加「波动曲线」可视化；② 给出当前强化策略达成目标的「预算成本」。涉及两层关键取舍：(1) 波动曲线语义与持久化红线——服务端 `ActionEnhancementRecord` 仅存 `1..20` 各阶聚合频次而无逐轮序列，且 `AGENTS.md §3` 禁止 `player_state_sections` 沉淀单人高频过程历史：纯前端在线采样无法覆盖离线挂机/冷补算轮次，服务端加定长环形缓冲则涉及 `SectionCodec v60→v61` 与协议扩展，抑或做理论概率/成本分位分布曲线；(2) 预算成本口径与三栏紧凑版面——吸收态马尔可夫链仅展示分项期望均值（轮次/灵石/护材/耗时）还是含 `P50/P90` 欧非波动带、持续消耗品余量耗尽折算或总灵石等效折算，以及三栏紧凑布局（`frontend/AGENTS.md §1`）下通栏底卡 vs 第三栏子页签切换 | 方案 A（推荐 · 纯前端零协议改动）：吸收态马尔可夫链实时解算当前策略期望预算（轮次/灵石/护材/耗时 + `P50/P90` 分位区间，并提示更优起护线对比）+ 前端监听在线强化等级变化绘最近 `N` 轮走势折线（离线段标断点）置于右栏子页签或紧凑底栏；方案 B（全场景连续走势）：在 `ActionEnhancementRecord` 增定长 `byte[]` 环形缓冲（如最近 120 轮等级）随 `v60→v61` 同步离线/多端强化走势曲线 + 前端马尔可夫期望预算；方案 C：不记录历史轨迹，仅新增「策略预算与成本概率分布曲线（P10~P95 波动曲线）」纯前端推演面板 | `[待裁定]` |
| `FB-PEND-008` | `8e81aaef-f1ef-4e64-b64b-148e359466c3` | `2026-12-12 12:14:57` | 叶天帝 (`89442d37-1bdb-476e-a7a5-a7ffc0962ae8`, Lv.31) | 快捷挂队列 | 玩家在大地图（`WorldMapPanel`）点击地点「产出资源」胶囊（如荧石铜渊的赤铜矿，当前弹出 `ItemActionMenuPopover`：图鉴/交易/分享）时诉求新增「快速队列」选项。涉及跨前后端协议与三项核心设计取舍：(1) **异地节点入队与协议/准入规则**——玩家在地图页常浏览非当前驻留节点（含从图鉴跳转地点），但现行 `ActionIntentRequest`（`src/Protocol/Contracts.cs:525`）不含 `AnchorNodeId`，且 `EcsPlayerRuntimeAdapter.cs:770-776`（总纲 §8.3）在 `effectiveNodeId` 不属于 `AllowedNodeIds` 时直接拒绝 `WRONG_LOCATION`，而 `world.travel` 恒为 `EnqueuePriority` 会打断当前队首行动（如玩家正排队 333 轮炼器/精炼），`AutoTravelEnabled` 又默认关闭；(2) **「快速队列」交互形态**——是一键静默追加队尾（默认无限 `-1` 轮会阻断队列循环后续轮转，或固定轮次，且如何自动挂载 `useActionLoadout` 记忆配装），还是唤起 `ActionModal` 选次数/配装/立即开始或入队；(3) **覆盖范围**——仅地图「产出资源」采集/挖掘行动，还是同步支持地图「栖息生灵」快捷讨伐 | 方案 A（推荐 · 扩展协议支持显式 `AnchorNodeId` 异地锚定入队 + 地图资源菜单唤起 `ActionModal` / 一键入队）：`ActionIntentRequest` 新增可选 `AnchorNodeId`，服务端按显式锚点校验 `WRONG_LOCATION`（异地入队且未开自动移动时提示或联动开启 `AutoTravelEnabled`），地图资源菜单前置「采集/挖掘入队…」（唤起绑定该地点锚点的 `ActionModal` 可选次数与配装，或并列提供一键入队）；方案 B（零后端改动 · 仅驻留本地/队尾已规划赶往该地时可入队）：在 `WorldMapPanel` 注入 `ActionModal`，本地节点直接打开行动配置弹窗，异地节点菜单显示「前往此地」或先规划赶路；方案 C：支持将 `world.travel` 作为非优先队尾条目（`priority=false`）与采集行动成对顺序追加进队列 | `[待裁定]` |
| `FB-PEND-009` | `0ff24a50-02ae-450c-896a-845e4496a693` | `2026-12-12 22:38:07` | 孙悟色 (`f1ed6711-3697-47d8-a710-9550397b441c`) | 还是关于之前配装的问题 | 针对前帖 `f9b2dfa5` 机制说明的进一步追问与诉求：当原队列行动入队时选「不使用配装（`LoadoutPreset = null`）」、中途插队执行带生活配装的行动后，原队列恢复时是否应自动还原至插队前的配装状态（或将「不配置」视作入队时刻的隐藏配装快照）。涉及核心队列配装交互语义的正负取舍：① 若每个行动强制切入/切出快照，玩家挂机期间手动微调装备/技能/消耗品会被后续“切出还原”或“隐藏快照”覆盖导致反直觉；② 改变现行「未绑定配装 = 沿用当前穿戴」语义会影响习惯先切一次配装再续挂后续未绑配装队列的玩家，且涉及 `ActionIntent` / `ActionQueueEntry` 存档协议扩展 | 方案 A（推荐 · 仅对「优先插队抢占」增加可选回切，或保持现行显式绑定语义并在插队切装时二次提示）：若原队首无预设且即将被带预设的 `Priority` 插队抢占，可在插队时记录一次性临时回切快照（玩家期间手动换装则失效）或前端弹窗提示「原队列未绑定配装，插队切装后不会自动切回」；方案 B（全队列隐藏快照）：入队选「不使用」时自动 `Capture` 当前穿戴作为隐藏 `LoadoutPreset`（需裁定与手动换装/装备强化消耗的冲突处理）；方案 C：维持现行「仅显式绑定配装才自动切装」设定并补充界面文案提示 | `[待裁定]` |
| `FB-PEND-010` | `1c7cc247-0d39-4cf0-aada-7dda21bd44d2` | `2026-12-12 22:19:26` | 孙悟色 (`f1ed6711-3697-47d8-a710-9550397b441c`) | <战斗>频道的日志里，看不到符箓的释放和效果？ | 服务端 `CombatActionRules.cs:1977` 实际已为战斗符箓（雷击符/血剑符/怒焰符/玄盾符等）生成详细 `auto-use.activated` 伤害/护盾/异常日志并下发至 `combat` 频道；但前端 `gameLogService.ts:93-95` 的 `isSuppressedLogTemplate` 将所有 `自动使用 ` 前缀事件统一静默过滤不入库（仅透传 `subscribeRawBatch` 播放战斗 VFX 飘字，且 `gameLogService.test.mjs:356-374` 明确锁定了 `channel: 'combat'` 下 `自动使用 止血散` 亦须被过滤的契约）。放开战斗符箓日志展示 vs 保持防刷屏静默过滤存在体验正负取舍，且需调整既有单测契约 | 方案 A（推荐 · 精细化豁免战斗进攻/护盾/特效符箓日志）：保留 `system` 频道及普通回血/回蓝丹药的静默过滤防刷屏，仅放行战斗中带有直接伤害/护盾/状态效果的符箓（或提供「战斗日志显示消耗品/符箓」开关）并同步更新 `gameLogService.test.mjs`；方案 B（全量放开 `combat` 频道 `自动使用` 日志）：仅过滤 `system` 频道持续消耗品与耗尽提示；方案 C：维持现行「文本日志静默、仅播战斗画布 VFX/飘字」的防刷屏设定并回复说明 | `[待裁定]` |
| `FB-PEND-011` | `268cec65-3074-4995-901c-ddcb7dcdc7b8` | `2026-12-13 09:19:57` | 孙悟色 (`f1ed6711-3697-47d8-a710-9550397b441c`, Lv.21) | 关于坊市的品类 | 坊市一级主 Tab 仅有 `全部/材料/装备/消耗品/功法`，导致 `item.gongde`（功德，`category: currency`）、`item.storage-bag.broken`（破损的储物袋，`category: special`）、`item.mingshi`（命石，`category: special`）及 `item.monthly-card`（太初月令，`category: special`）4 件可交易物品在除「全部」外均隐身；另 `item.awakening-stone`（觉醒石）被 `marketFilters.ts:28` 硬编码归入 `isMaterial`、`item.zongmen-lingpai`（宗门令牌）配表为 `material/special`。储物袋分组 `ids.ts:401-428` 将上述特殊/货币类归在 `important`（重要）组，且坊市消耗品二级筛选 `resolveConsumableKind` 仅分 `战斗药品/战斗通用/技艺`，存在「新增坊市主 Tab（重要/奇珍）」vs「全部并入消耗品（并决定是否新增特殊子筛选，避免落入技艺）」的分类架构取舍 | 方案 A（推荐 · 与储物袋对齐）：坊市主 Tab 新增「重要/奇珍」（`important`）分类，统一收纳功德、破损的储物袋、命石、太初月令、觉醒石、宗门令牌，保持与背包分组同源且不污染消耗品/材料子筛选；方案 B（按玩家建议归入消耗品）：将上述 6 件统一归入 `consumable` 并移出 `isMaterial`，同时为 `ConsumableKindFilter` 新增第 4 子类「特殊/杂项」避免落入「技艺」；方案 C（仅最小补齐 4 件漏分项）：保留觉醒石与宗门令在材料，仅将 4 件隐身物品补入消耗品或新分类 | `[待裁定]` |
| `FB-PEND-012` | `f3148d0c-c44c-4ef7-9ed2-8585c68d6610` | `2026-12-13 19:51:38` | 叶天帝 (`89442d37-1bdb-476e-a7a5-a7ffc0962ae8`, Lv.31) | 增益持续时间异常 | 讨伐「重新搜寻」期间，持续消耗品（阵盘，总纲 §6.2.3）与技能战内 Buff（如双极转换，总纲 §7.9.5）均按战斗时钟冻结暂停；而神行符（`item.shenxing-talisman`，`isContinuous: false`、60s 冷却 / 60s 增益）作为即时消耗品复用了 `player.Buffs.Active` 战外墙钟管线（`ActionExecutionRules.Resources.cs:936-993` + `CombatActionRules.cs:2700-2726` `InjectCombatOnlyActiveBuffs`），在重新搜寻期继续按墙钟流逝。改动涉及符箓消耗速率、战内覆盖率及与 60s 墙钟冷却对齐关系的平衡性取舍，且总纲未明确裁定纯战内即时符箓 Buff 应随墙钟还是随战斗时钟 | 方案 A（维持现行墙钟机制并说明）：即时消耗品 Buff 与槽位冷却统一按真实墙钟流逝（神行符 60s 持续与 60s CD 同步），回复说明三类时钟口径并结案；方案 B（纯战内即时符箓 Buff 改为战斗时钟跨波冻结）：将 `OutOfCombatPanel == None` 的神行符/隐身符 Buff 改为跨波战内携带态（搜寻期暂停），需同步裁定是否将冷却亦改为战斗时钟以防搜寻期空转 CD 白嫖覆盖率；方案 C（改制为持续消耗品）：将神行符改为 `isContinuous: true` 阵盘式扣减模型（需评估与符法特质/术法槽装符的兼容） | `[待裁定]` |
| `FB-PEND-013` | `3243f099-e506-4d81-b722-52eacd460a7e` | `2026-12-14 00:38:14` | 孙悟色 (`f1ed6711-3697-47d8-a710-9550397b441c`, Lv.22) | 建议宗门里设个储物室 | 玩家诉求在宗门内新增「储物室」（每级宗门 20 格、可存任意物品并按单件设置拿取权限，支持存放升级宗门建筑材料与成员内部共享），以增强宗门粘性与功能性。现行宗门设计真源（`docs/design/总纲/25-宗门与专属驻地.md`）仅提供大殿、半价专属驻地建筑与 7 级职位，不含跨账号共享仓库；新增宗门公共仓库直接牵动小号倒货/绑定物品流转风控、PostgreSQL 新增表结构与并发存取锁语义、以及宗门核心玩法与经济平衡 | 方案 A（受限材料库）：仅允许存入「可交易材料 / 宗门营造材料」并按宗门职级（门主/长老/内门等）配置存取权限，配套存取审计日志与冷却上限，降低小号套利风险；方案 B（完整通用储物室）：按玩家建议支持任意可交易物品入库、每级扩容 20 格及按格/按件细粒度权限控制（需同步设计 DB Schema、迁移脚本与跨账号转移风控）；方案 C（维持无共享库设定）：强化宗门驻地既有功能（如驻地专属产出/远程营造），暂不开放跨账号共享仓库 | `[待裁定]` |
| `FB-PEND-014` | `04649b86-5cd9-4867-a05b-d9b7cd35c073` | `2026-12-14 01:02:03` | 孙悟色 (`f1ed6711-3697-47d8-a710-9550397b441c`, Lv.22) | 觉醒石应该绑定个人 | 玩家建议将觉醒石改为个人绑定并取消坊市交易。现行配表（`config/game-data/items/materials.json:874-885`）设 `isTradable: true`，总纲 §7.12.4（`07-战斗数值与内视规约.md:966`）明确约定「觉醒石可在坊市自由交易」，并配合功德商店阶梯每日限购（`24-系统商店与每日限购.md:36-42`）与签到发绑定功德（`28-每日签到系统规约.md:14`）约束小号套利；改为不可交易将直接重塑特质洗炼经济与坊市活跃挂单 | 方案 A（维持可交易设定）：沿用总纲 §7.12.4 自由交易口径，继续通过功德来源绑定与阶梯限购防小号刷货，回复说明设计考量并结案；方案 B（区分绑定/非绑定觉醒石）：功德商店/活动产出改为绑定版，仅高阶掉落或特定渠道产可交易版（需新增物品 ID 与消耗品优先级逻辑）；方案 C（全面绑定）：将 `item.awakening-stone` 改为 `isTradable: false`（需停市撤单/退还坊市存量挂单并同步修改总纲） | `[待裁定]` |
| `FB-PEND-015` | `5f07f99c-afe2-47ff-846a-d25f983e5e66` | `2026-12-14 01:07:36` | 孙悟色 (`f1ed6711-3697-47d8-a710-9550397b441c`, Lv.22) | 战斗中卡了 | **已定位真实死锁根因（涉单测断言与战斗确定性对拍需人工裁定落地）**：截图实证对手 `掠灵邪修` 血量停在 **`0.47/9924`**（`CombatModels.cs:500` `IsAlive => Hitpoints > 1e-12` 仍存活），而发帖玩家携带「藏锋」（`trait.cangfeng`，不再普攻）且 4 个主动术法均未配自定义条件，回落配表 `defaultTriggers`（全部 19 个进攻技能均为 `target-enemy current-hp > 1`），导致 `0.47 > 1` 全槽判定为 `false`；同时 `CombatActSystem.ResolvePending`（`CombatActSystem.cs:308`）在藏锋空过时未递增 `unit.AttackCount`（对比同处停普攻保护 `CombatActSystem.cs:317` 已 `AttackCount += 1` 防止锁死同一目标），令每秒重评 `SelectEnemyTarget(..., ally.AttackCount, 3)` 永久锁死在 `0.47 HP` 目标上。完整修复需同步改 19 门进攻功法 `defaultTriggers` 与 `SkillSlot.InferDefaultTriggers`（`CombatSkillState.cs:20-22`）从 `> 1` 改为 `> 0`（会直接击穿现有单测 `SkillTriggerEvaluatorTests.cs:174` `Assert.Equal(1.0, ...)` 及 `simulatorCatalog.json` 指纹），并裁定藏锋待机是否递增 `AttackCount`（影响双端战斗 RNG 对拍） | 方案 A（推荐 · 双管齐下彻底消除死锁）：① 将 19 门进攻功法 `defaultTriggers` 与 `SkillSlot.InferDefaultTriggers` 统一由 `current-hp > 1` 改为 `current-hp > 0`（同步更新 `SkillTriggerEvaluatorTests.cs:174` 与 `simulatorCatalog.json`）；② 藏锋待机空过时在 C# `CombatActSystem.cs` 与 TS `combatEngine.ts` 同步递增 `AttackCount += 1`（与停普攻保护口径一致），避免自定义条件在多怪场景下锁死单一残血/不匹配目标；方案 B（仅修触发门槛）：只将出厂 `defaultTriggers` 与 `InferDefaultTriggers` 改为 `> 0`，不改藏锋 `AttackCount` 序列（保留多怪自定义条件锁靶风险）；方案 C（仅改藏锋空过换靶）：不改 `> 1` 门槛，但单怪残留 `0 < HP <= 1` 时藏锋仍会死锁 | `[待裁定]` |
| `FB-PEND-016` | `afbfd0a7-aec7-43b3-9f65-a89b5c03e0ec` | `2026-12-14 05:59:13` | 孙悟色 (`f1ed6711-3697-47d8-a710-9550397b441c`, Lv.22) | `<综合>`和`<系统>`频道 红点提示的优化 | 玩家认为当前每完成一次循环子动作（采集/炼丹/修炼等）都会给 `<综合>` 与 `<系统>` 频道推送红点未读计数，造成信息轰炸与前端重绘开销，建议改为「仅在当前队列工作完结时给予一次性提示」。现行协议 `LogEventDto`（`src/Protocol/Contracts.cs:864`）与前端 `LogEvent`（`frontend/src/game/types.ts:1470-1483`）仅区分 `channel = "system" \| "combat"`，无事件重要度/静默标记，且 `logUnreadStore.ts:226-242` 与既有门禁单测（`gameLogService.test.mjs:244,290`、`logUnreadStore.test.mjs`）显式锁定了「每条 `system` 日志均递增未读计数」的契约；一刀切静默中间日志会影响在世界/宗门频道聊天时关注实时产出/坊市成交/突破/异常掉落提示的玩家，存在体验正负取舍与协议/单测调整 | 方案 A（推荐 · 协议扩展静默/重要度分级或客户端设置开关）：在 `LogEventDto` 增加可选 `Silent`/`Importance`（或前端设置项「循环子动作不触发系统红点」），保留 `<系统>` 完整逐轮日志但默认仅对队列完结/突破/坊市/死亡/稀有事件触发红点，同步更新前端未读单测；方案 B（仅前端按模板归类降噪）：不改协议，在 `logUnreadStore.ts` 按事件类型屏蔽常规循环产出红点并更新单测；方案 C（维持现行实时未读计数设定）：回复说明红点实时同步系统日志的设计目的，暂不改动 | `[待裁定]` |
| `FB-PEND-017` | `029b3671-411a-48a0-8a09-40c46e4a6ff0` | `2026-12-16 00:39:52` | 孙悟色 (`f1ed6711-3697-47d8-a710-9550397b441c`, Lv.23) | 完了，又卡了，卡追忆副本里了 | **与 `FB-PEND-015` 同源复现（追忆·星陨古墟内再次触发藏锋残血死锁）**：玩家 `duel.reports` 证实 `2026-12-15T16:26:07Z → 16:40:41Z`（耗时 `874s`）单人追忆·星陨古墟仅推进至第 5 波（`encounters=5, normalKills=8, eliteKills=1, bossKills=0, deaths=0`）即停滞干挨打，发帖 49s 后手动中止并重开恢复正常通关（其余 3 把均正常 `986s~1068s` 通关 10 波）；存档核实玩家仍携带「藏锋」（`trait.cangfeng`）且 4 门主动雷系术法（`惊蛰`/`天雷破`/`雷光引`/`掌心雷`）均无自定义触发条件，回落出厂 `defaultTriggers`（`target-enemy current-hp > 1`）并叠加 `CombatActSystem.cs:308` 藏锋待机未递增 `AttackCount`。完整修复仍涉及改动 `SkillSlot.InferDefaultTriggers`（击穿 `SkillTriggerEvaluatorTests.cs:174` 单测断言）、19 门进攻功法配表、`simulatorCatalog.json` 与双端战斗 RNG 对拍，需随 `FB-PEND-015` 一并拍板落地 | 随 `FB-PEND-015` 方案 A 一并落地修复：① 19 门进攻功法 `defaultTriggers` 与 `SkillSlot.InferDefaultTriggers` 由 `current-hp > 1` 改为 `> 0`（同步更新单测与 `simulatorCatalog.json`）；② C# `CombatActSystem.cs:308` 与 TS `combatEngine.ts:2884` 藏锋空过同步递增 `AttackCount += 1` | `[待裁定]` |
| `FB-PEND-018` | `94ca6daa-51aa-4404-8de0-38812bffca6d` | `2026-12-16 03:35:44` | 孙悟色 (`f1ed6711-3697-47d8-a710-9550397b441c`, Lv.23) | 宗门建筑显示的问题 | 玩家（单人宗门「东大」宗主，驻地已建 12 座建筑且当前 8 座在升）提出三项联动体验诉求：① `<宗门><建筑>` 当前按总纲 §25.1（`ZongmenPage.tsx:445-624`）仅展示宗门大殿，玩家希望同页展示驻地全部建筑及升级进度并保留前往驻地快捷入口（与 `FB-PEND-004` 远程查看 vs 远程营造范围交叉）；② 建筑升级完工后在 `<宗门>` / 青萍看板娘 / 系统消息给予红点或提醒（当前 `NodeBuildingRegistry.cs:970` 仅写服务端日志，无跨端完工推送/未读红点协议，且需权衡通知渠道与 `FB-PEND-016` 红点降噪口径）；③ 建筑投料弹窗（`NearbyPanel.tsx:867-921`、`ZongmenPage.tsx:796-838`）增加「一键提交」，因投料不可逆需裁定是「一键填满（仍走二次确认）」还是直投 | 方案 A（推荐 · 分项落地且无副作用）：① `<宗门><建筑>` 复用 `/api/v1/world/node-buildings` 展示驻地全部建筑与实时升级进度（只读+前往驻地，或随 `FB-PEND-004` 裁定是否开放远程升级/投料）；② 建筑完工接入青萍看板娘情报气泡（或 `<宗门>` 页签红点）并区分宗门/洞府；③ 投料弹窗增加「一键填满」按钮（自动按 `min(剩余需求, 背包持有)` 填入全部输入框，保留原二次确认防误点）；方案 B（全量含后端推送）：在方案 A 基础上为 `NodeBuildingRegistry` 增加完工事件推送至宗门成员系统日志/未读状态；方案 C：仅先落地投料「一键填满」与 `<宗门><建筑>` 只读全览，完工提醒暂缓 | `[待裁定]` |
| `FB-PEND-019` | `9a3a5a2b-d847-46c7-9620-f65c7e0dafaf` | `2026-12-19 13:33:53` | 孙悟色 (`f1ed6711-3697-47d8-a710-9550397b441c`, Lv.27) | 建议：将残卷图标中白色的部分改为黑色 | 玩家诉求将全部残卷图标的白色部分改为黑色以区分残卷与全本，并营造转化为全本时的“点亮”感；涉及批量替换 `frontend/src/assets/items/item.fragment.*.webp`（46 张）、`art/items/` 母模（24 张 + `base_fragment.webp`）并同步私有 CDN 清单，且深色主题下将白底改为纯黑可能导致图标轮廓丢失/辨识度下降的美术取舍 | 方案 A（前端角标/底色区分，零美术重绘）：为残卷格子叠加清晰「残」字角标或微弱去饱和/暗角滤镜；方案 B（重绘残卷图标底色）：按暗墨灰（非纯黑）或泛黄残页重制 `base_fragment` 及 46 张残卷图标并同步母模与 CDN；方案 C：维持现行图标设计并在文案中继续强调前缀与类别标签 | `[待裁定]` |
| `FB-PEND-020` | `f6a3fccf-fe79-4af1-aed2-69d08ccf35d4` | `2026-12-19 07:53:48` | 孙悟色 (`f1ed6711-3697-47d8-a710-9550397b441c`, Lv.27) | 建议：宗门界面优化 | 玩家提出 6 项宗门改版诉求 + 1 条追评（一键提交）：① 成员列表对标榜单（头像/境界/入门时间/点击弹名片）；② 成员点击发私信与便捷复制名字；③ 宗门管理移至上方分页签防误触；④ 入宗后仍可浏览其他宗门；⑤ 宗门设施明细与远程投料升级（交叉 `FB-PEND-004`/`FB-PEND-018`）；⑥ 每个设施增加成员贡献名单（需新增 DB 持久化表/迁移脚本与并发统计）；追评「一键提交」（交叉 `FB-PEND-018`） | 方案 A（分阶段排期）：第一阶段先做纯前端低风险项（管理独立分页签、名片弹窗/复制名字）；第二阶段随 `FB-PEND-004`/`FB-PEND-018` 落地驻地建筑全览、一键填满与浏览其他宗门；第三阶段评估是否新增建筑贡献账本表与迁移；方案 B：全量作为宗门 2.0 需求立项；方案 C：维持现行宗门范围 | `[待裁定]` |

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

### `[FB-PEND-004]` 关于建筑升级的优化

- **帖子信息**：`postId = ced25d1b-3526-46b9-843a-792981de816e` · 板块：`bug`（游戏内显示名「反馈」，当前 `status = open`）· 作者：`孙悟色`（`player_id = f1ed6711-3697-47d8-a710-9550397b441c`，境界 Lv.18，宗门「东大」`[唐]` 宗主，`zongmen_id = 9e57c929-1832-20ec-e740-ea7a34387ac9`，锚点 `node.cloud-peak` 青云山巅，当前宗门人数 `1`）· 发布时间：`2026-12-10 21:21:13 UTC+8`（`2026-12-10T13:21:13.370054+00:00`）
- **玩家反馈原文**：
  - 标题：`关于建筑升级的优化`
  - 正文：`建筑每升一级，都要提交一次材料，然后等升级完成，再去升级，累死了，我作为一个宗门门主，光升级建筑要来回跑无数次，能不能设置一个堆料池？一次提交超量的材料，建筑升完一级就自动升下一级，直到堆料池里的材料不够升下一级？`
- **线上存档与代码取证**：
  - **正式服玩家存档与宗门驻地现场**：
    1. 核查 `social.zongmen`、`social.zongmen_members` 与 `game.node_buildings` 可见，该玩家为单人宗门「东大」门主（驻地 `node.zongmen.9e57c929183220ece740ea7a34387ac9` 锚定于 `node.cloud-peak` 青云山巅）。就在发帖前 5~6 分钟（`2026-12-10 13:15:26Z ~ 13:16:07Z`，北京时间 `21:15:26 ~ 21:16:07`），玩家专程跑入宗门驻地依次为 4 座生产建筑手动发起新一轮单级升级并投满本级材料：`building.alchemy-hearth`（丹房 `Lv.15 → 16`，投 `item.dark-iron: 31, item.peach-wood: 20`）、`building.gathering-tent`（灵材坊 `Lv.16 → 17`，投 `item.beast-hide: 22, item.peach-wood: 45`）、`building.mining-workshop`（采石坊 `Lv.15 → 16`，投 `item.dark-iron: 41, item.beast-bone: 20`）、`building.meditation-circle`（蒲团 `Lv.16 → 17`，投 `item.morning-dew: 22, item.ningxue-grass: 34`），另有一座 `building.zongmen-dadian`（宗门大殿 `Lv.1 → 2`，未投料）；至 `13:24:14Z`（发帖后 3 分钟），`game.player_projection.current_node_id` 已跑回 `node.yunxi-village`（云溪村）继续日常挂机。
    2. 核查 `economy.player_asset_balances` 可见，玩家背包当前持有大量溢出基础建材：`item.ningxue-grass`（凝气草）`15,996`、`item.peach-wood`（桃木）`12,902`、`item.dark-iron`（玄铁）`5,981`、`item.beast-bone`（兽骨）`1,998`、`item.beast-hide`（兽皮）`1,463`、`item.morning-dew`（晨露）`91`。按驻地 0.5 倍材料折扣，单级仅消耗数十个材料、工期 `10~42 分钟`（`600 × (1 + 0.2 × (N - 1))` 秒），将 4 座建筑从 1 级升至 16~17 级累计需要中断当前挂机行动、跨图往返青云山巅进出驻地 **16 趟以上**（执行 60 余次单级立项+投料点击）。
  - **本地关联代码与设计文档**：
    - `docs/design/总纲/09-节点公共建筑系统.md:27-57, 122-138`（§9.3 / §9.5 / §9.6）与 `docs/design/总纲/25-宗门与专属驻地.md:29-55`（§25.3 / §25.4）：现行真源明确采用「单级立项（`TargetLevel = Level + 1`）+ 材料/时间双进度条 + 按本级剩余需求封顶且不可退还 + 宗门驻地复用公共节点在场营造机制」，无代码缺陷。
    - `src/Domain/World/NodeBuildings.cs:148-252` 与 `src/Server/Clean/NodeBuildingRegistry.cs:232-261, 295-323, 714-738`：`StartUpgradeAsync` 固定写入单步 `TargetLevel = live.Level + 1`；`ContributeCoreAsync` 在 `Serializable` 事务建筑行锁内严格按本级剩余需求 `Math.Max(0, need - contributed)` 封顶扣减并重锚定 `StartedAtUnixSeconds = now - effectiveElapsed`（防止囤积空转墙钟时间）；`NodeBuildingRules.FinalizeIfComplete` 为无后台定时器的单级惰性完工推算，落成后直接将 `TargetLevel` 置 `0` 并清空 `ContributedMaterials`。
    - `src/Server/EcsPlayerRuntimeAdapter.cs:2002-2081` 与 `frontend/src/components/ZongmenPage.tsx:486-501, 651, 706-715`：服务端 `building.upgrade` 与 `building.contribute` 强制取玩家当前所在节点 `before.State.World.NodeId`（旅途中返回 `WRONG_LOCATION`，不在驻地无法操作驻地建筑）；前端「同道 → 宗门 → 建筑」页签目前仅渲染「宗门大殿」单张卡片（不展示驻地其余已建/可建建筑），且当 `!atResidence` 时隐藏升级与提交材料按钮，强制引导点击「前往驻地」触发 `world.travel` 跑图。
- **待裁定分歧**：
  - **方案 A（新增建筑「堆料池 / 多级目标等级预缴连升」机制）**：扩展 `game.node_buildings` 表与 `NodeBuildingState`（新增持久化 `stockpile_materials` 堆料池或支持设定多级 `MaxTargetLevel` 预缴阶梯总材料，推进 `PostgresSchema.Version` v86→v87 及 `migrations/` 增量脚本），并将 `NodeBuildingRules` 升级为多级循环惰性完工推算——当上一级双进度在时刻 $t_k$ 满额落成时，自动从池内划拨下一级所需材料并以 $t_k$ 无缝起算下一级工期（若余料仅够下一级部分比例，则按既有双进度封顶规则停留在 `MaterialFraction` 等待补料），直至池内材料为 0 或达到设定目标等级。需一并裁定：是否同时对野外公共节点建筑生效，以及不可退还的池内超量材料在宗门解散、踢人或管理层想改投其他建筑时的资产争议边界。
  - **方案 B（轻量解痛点 · 开放「同道 → 宗门 → 建筑」页签远程管理本宗驻地全部建筑）**：保持单级双进度工期节奏、按本级剩余需求封顶及 `game.node_buildings` 表结构 100% 不变，仅在协议与「同道 → 宗门 → 建筑」面板完整下发并展示本宗驻地全部已建/可建建筑列表，支持本宗成员（可与 `GA-PEND-017` 联动：首建/升级立项限管理层 `ZongmenRules.CanManage(role)`，材料捐献全员开放）在任意节点或挂机途中远程对 `node.zongmen.<ownZongmenId>` 发起 `building.build` / `building.upgrade` / `building.contribute`（享受建筑增益仍须亲身驻留驻地执行对应行动）。零数据库迁移、不改变离线连升成长数值速度，直接消除「为了点一下升级和投料被迫中断挂机来回跑图十余趟」的核心痛点。
  - **方案 C（方案 A + 方案 B 组合落地，或维持现行亲身赴驻地单级营造设定）**：既开放宗门面板远程管理驻地建筑，又允许指定多级目标等级预缴材料连升；或维持总纲 §9.3 / §25.3 现行在场单级营造节奏不变。
- **裁定批注**：`[待裁定]`

### `[FB-PEND-005]` 组队自然回复效果异常

- **帖子信息**：`postId = c39eeff7-b674-47a9-b866-2d614e103125` · 板块：`bug`（游戏内显示名「反馈」，当前 `status = open`）· 作者：`叶天帝`（`player_id = 89442d37-1bdb-476e-a7a5-a7ffc0962ae8`，`player_seq = 515`，境界 Lv.30）· 发布时间：`2026-12-11 01:24:09 UTC+8`（`2026-12-10T17:24:09.294923+00:00`）
- **玩家反馈原文**：
  - 标题：`组队自然回复效果异常`
  - 正文：`单人战斗时，灵力值基本维持在90%以上，但组队战斗灵力值却在1%左右波动，几乎没有触发过自然回复`
- **线上存档与代码取证**：
  - **正式服组队会话现场（`social.party_sessions`）**：
    - 发帖前 3 分钟刚刚散场的组队讨伐会话 `action:6c9504e4d29f49e98e631787e9160203`（`16:59:34.933Z ~ 17:21:30.865Z`，历时 `1,316 秒`，地点 `node.sword-abyss` 剑渊，行动 `combat.sweep-wumeng-marsh` 难度 3，`searchSpeedPoints = 20`）由 `叶天帝`（Lv.30，`initMp = 20,683.6 / 20,790`，`mpRegen = 309.4 / 5s`，装配 `star-piercer` / `pojun` / `shunshan` / `zhanyu` 四门武修主动技及血煞/庚金/破军三阵盘、凝气散）与高境界队友 `白开水`（Lv.42，`86,950` MP）双人组队完成，共刷完 **214 波**（平均每轮仅 **`6.15 秒` = `4.17 秒` 搜寻 + `1.98 秒` 战斗秒怪**）；散场前第 215 波时 `叶天帝` 灵力已从开场 `99.5%` 跌至 **`43.8 / 20,790`（`0.21%`）**。
  - **本地关联代码与设计文档**：
    1. **组队短波次（`< 5s`）吞跳机制**：在 `src/Ecs/ActionParticipationSessionEngine.cs:528-548, 1420-1425` 与前端同构 `frontend/src/game/simulator/engine/partySessionEngine.ts:1842-1848` 中，组队会话在战斗相位同样将 `5 - member.Resources.RegenCarrySeconds` 作为窗口切分边界，并在 `CompleteBattleAdvance` 中执行 `RegenCarrySeconds += remaining - next; if (RegenCarrySeconds >= 5) RegenCarrySeconds = 0;`——**但战中归零时并未发放任何 `HpRegen / MpRegen`**，而是假定交由战内 `CombatBuffTickSystem`（`src/Ecs/Systems/CombatBuffTickSystems.cs:68, 213-239`）结算。然而 `CombatBuffTickSystem` 的 `regenTick` 锚定在**每波独立的 `battle.ElapsedSeconds = 5s, 10s, 15s...`**（每进新波次重置为 `0`）。当高战力队伍单波战斗仅耗时 `~1.98s`（恒 `< 5.0s`）时：战内 `battle.ElapsedSeconds` 永远达不到 `5.0s`（214 波战内自然回复触发 **0 次**），且每当成员的 `RegenCarrySeconds` 5 秒满额点恰好落在那 `1.98s` 的战斗窗口内时（若搜寻 `< 2.5s` + 战斗 `~2.6s` 甚至可连续 100% 落在战中），积攒了近 5 秒的回复进度会被静默清零而不给任何回血回蓝；同时每波开场角色仍照常起手施放高耗蓝主动技，导致灵力迅速见底。
    2. **单人战斗与组队战斗的双时钟口径差异**：在单人路径 `src/Ecs/Engine/SimulationEngine.cs:432` 与 `src/Ecs/Systems/ActionExecutionRules.Resources.cs:217, 295-379` 中，`CompleteResourceRegeneration` 在 `Expedition.Phase == Combat` 期间满 5 秒**仍会直接向 `expedition.PlayerHitpoints / PlayerManapoints` 注入一次面板自然回复**（在线每拍 `LiveCombatBattle.Flush()` 将其写回 `PlayerState`），叠加单人单波交战时长通常 `> 5s` 还会触发战内 `CombatBuffTickSystem` 的 `5s` 网格回复，形成单人续航显著高于组队快刷的体感落差。
    3. **涉及数值平衡与冻结对拍基线**：参见 `docs/design/总纲/07-战斗数值与内视规约.md:511, 628`（§7.9.2）与 `docs/design/总纲/21-同道与组队系统.md:247, 269`（§21.13.2），任何改动均会直接改变单人/组队/秘境续航平衡并影响 `tests/Domain.Tests/ActionParticipationSessionTests.cs:256-298` 与跨端冻结黄金对拍基线 `parityCases.json`（`GA-EXCL-05`），须由开发者拍板统一时钟模型后再联动更新双端引擎与对拍夹具。
- **待裁定分歧**：
  - **方案 A（推荐 · 连续个人 5 秒回复游标贯通战内战外，消除短波吞跳与长波双跳）**：将单人与组队的 5 秒面板/Buff 自然回复统一绑定到连续的个人 `RegenCarrySeconds` 周期（不再因进出波次重置 `battle.ElapsedSeconds = 0` 而丢弃不足 5 秒波次的回复进度，同时在单人战中移除外层 `CompleteResourceRegeneration` 与战内 `CombatBuffTickSystem` 的重复结算；庚金/血煞等阵盘 5 秒周期维持战内网格或同步对齐），同步更新 C# `SimulationEngine` / `ActionParticipationSessionEngine`、TS 模拟器与重录对拍测试基线。
  - **方案 B（最小改动保战内 5 秒网格 · 组队战中冻结保留 `RegenCarrySeconds` 不清零）**：维持战内 `battle.ElapsedSeconds = 5s, 10s...` 网格不变，但在组队 `Combat` 相位暂停累加/不归零 `member.Resources.RegenCarrySeconds`（保留搜寻期已攒秒数至下一波搜寻继续累加，杜绝短波次把将满 5 秒的回复余量静默清零），并同步审视单人战中 `CompleteResourceRegeneration` 是否同样在 `Phase == Combat` 时挂起以消除单人双跳。
  - **方案 C（仅在组队短波次跨过 `RegenCarrySeconds >= 5` 时按战内公式补发一次自然回复）**：当 `ActionParticipationSessionEngine` 在战中推进 `RegenCarrySeconds` 跨过 `5s` 且本波尚未由战内 `5s` 网格覆盖时按成员有效回复属性结算，不损失短波回复。
- **裁定批注**：`[待裁定]`

### `[FB-PEND-006]` 阴阳转化异常

- **帖子信息**：`postId = 1b566c90-3f41-47a0-9597-a533a44238fa` · 板块：`bug`（当前 `status = open`）· 作者：`叶天帝`（`player_id = 89442d37-1bdb-476e-a7a5-a7ffc0962ae8`，`player_seq = 515`，境界 Lv.30）· 发布时间：`2026-12-11 16:21:50 UTC+8`（`2026-12-11T08:21:50.899366+00:00`）
- **玩家反馈原文**：
  - 标题：`阴阳转化异常`
  - 正文：`若释放阴阳转化的下次攻击能够击杀当前怪物进入寻怪阶段，则本次技能buff效果会直接失效，但技能却会正常冷却`
- **线上存档与代码取证**：
  - **正式服玩家存档现场**：
    - `叶天帝` 当前在 `combat.sweep-cangwu-ruins` 单人讨伐（配装 `天枢灵台`：`[ability.taibai-jianjing Lv.5, ability.shuangji-yang Lv.1, ability.shunshan Lv.28, ability.zhanyu Lv.30, ability.jinghong Lv.8]`，战斗消耗品含 `item.xuesha-formation-disk` 血煞阵盘）。
    - 实测当 `ability.shuangji-yang`（`双极转换·阳`，`castMilliseconds = 1000`、`cooldownMilliseconds = 60000`、`manaCost = 455`、赋予 `60.0s` `buff.shuangji-yang` 与抑制态）**已完成 `1.0s` 吟唱**时，搜寻阶段会通过 `SoloConversionCarry` 完整跨波保留该转化增益（线上存档第 `710` 波 `Search` 相位实见 `soloConv` 持有 `buff.shuangji-yang` 剩余 `10.54s`、`stacks = 312`）；玩家后来在 `abilityTriggers["ability.shuangji-yang"]` 中手动追加了 `target-enemy casting-ability is-inactive-hold-basic` 试图规避空靶起手。
  - **本地关联代码与设计文档**：
    1. **路径一（致死命中同拍 `DecideNextAction` 抢在 `PlayerWon` 判定前起手预锁 60s 冷却）**：在 `src/Ecs/Systems/CombatEventAdvanceSystem.Boundaries.cs:332-338, 394` 与前端同构 `frontend/src/game/simulator/engine/combatEngine.ts:3801-3809` 中，当上一轮 `60s` 双极转换 Buff 与 `60s` 冷却恰好到期、本拍普攻/技能击杀场内最后一只存活怪物时，`ICombatPveNextActionPhase`（`DecideNextAction`）**早于** `ICombatOutcomePhase`（判定 `PlayerWon`）执行。若触发条件仅检查自身状态（如默认 `self buff-stacks == 0`），`PlanNextAction` 会在 `target == null` 下命中 `ability.shuangji-yang` 并调用 `CombatSkillTags.Start`，**在起手瞬间立即预扣 `455` 灵力、设置 `PendingSkillIndex = 0` 并预写 `SkillCooldownUntil[0] = castEndAt + 60s`**，随后同拍 `PlayerWon` 立即结束本波进入寻怪。
    2. **路径二（`1.0s` 吟唱读条期间怪物被异步伤害击杀进入 `Search`，`AdvanceIdle` 清空吟唱但不退冷却）**：即便配置了 `target-enemy` 触发条件，只要 `ability.shuangji-yang` 在怪物存活时开始 `1.0s` 吟唱（UI 已出现读条且 `CombatSkillTags.Start` 已预锁 `60s` 冷却），而在该 `1.0s` 吟唱尚未结算前，血煞阵盘反击、燃烧 DoT 或组队队友的下次攻击击杀了最后一只怪物转入 `Search` 寻怪阶段：`PlayerCombatSkillState.FromCombatant`（`src/Domain/Combat/CombatSkillState.cs:261-278`）将 `Cooldowns = [~60s]` 与 `CastingAbilityId = "ability.shuangji-yang"` 导出至角色状态，紧接着首个搜寻拍 `PlayerCombatSkillState.AdvanceIdle`（`src/Domain/Combat/CombatSkillState.cs:203-222` 及前端 `frontend/src/game/simulator/engine/simulationState.ts:241`）执行 `CastingAbilityId = null; CastRemainingSeconds = 0;`（代码注释显式写明：*“非战斗时间也扣减冷却，离开战斗取消吟唱；已支付的灵力不退还”*），导致 `CastSkill` 从未结算赋予 `buff.shuangji-yang`，但 `60s` 冷却却被完整保留。
    3. **代码契约与总纲规约冲突 + 冻结对拍基线影响**：`CombatSkillState.cs:203` 的现行实现（脱战取消吟唱且不退还已锁冷却/灵力）与 `docs/design/总纲/07-战斗数值与内视规约.md:196`（§7.7.2：*“灵力消耗与冷却的生效语义挂在『吟唱完成结算』上——吟唱中途被打断视为技能未释放，起手预扣的灵力全额退还且不进入冷却”*）存在直接口径张力；且任意修改均会改变全职业有冷却主动技在波末收尾拍的循环节奏、灵力消耗与 DPS，并直接改动跨端 2 小时冻结黄金对拍基线 `frontend/src/game/simulator/__golden__/parityCases.json`（如 `试炼剑修` `heavy-slash: []`、`焚焰法修` `blazing-blast: []` 等自触发/波末起手用例）。
- **待裁定分歧**：
  - **方案 A（推荐 · 严格对齐总纲 §7.7.2「吟唱完成才生效冷却与耗蓝」）**：① 在 `ICombatPveNextActionPhase` 中当敌方已无存活单位时不再发起新技能起手；② 将 `SkillCooldownUntil` 提交时机后移至 `ResolvePending` 吟唱完成结算（或在波次结束 `PlayerWon` / `AdvanceIdle` 取消未完成吟唱时回退该次未完成吟唱预写的冷却与预扣灵力），同步更新 C# 引擎、TS 模拟器并重录 `parityCases.json` 对拍基线。
  - **方案 B（跨寻怪阶段冻结延续未完成吟唱进度）**：不在 `AdvanceIdle` 清空 `CastingAbilityId / CastRemainingSeconds`，而是像 `SoloConversionCarry` 一样将未完成吟唱冻结携带至下一波遭遇开场继续读完剩余毫秒并结算 Buff（无需退蓝退冷却，但改变下一波开场起手帧行为）。
  - **方案 C（仅拦截全灭同拍的冗余起手，维持 `1.0s` 吟唱中怪死脱战作废设定）**：仅修复路径一（敌方全灭同拍禁止 `DecideNextAction` 新起手吟唱），保留 `CombatSkillState.AdvanceIdle`“离开战斗取消吟唱且不退还”的既有设定并补充界面说明。
- **裁定批注**：`[待裁定]`

### `[FB-PEND-007]` 强化界面可视化

- **帖子信息**：`postId = 503c5fd6-d733-419f-a738-7686377e84b2` · 板块：`bug`（当前 `status = open`）· 作者：`孙悟色`（`player_id = f1ed6711-3697-47d8-a710-9550397b441c`，境界 Lv.19）· 发布时间：`2026-12-12 09:04:33 UTC+8`（`2026-12-12T01:04:33.096419+00:00`）
- **玩家反馈原文**：
  - 标题：`强化界面可视化`
  - 正文：`建议给强化页面下方加一个波动曲线，有更直观的可视化；最好还能给当前强化策略达成目标给一个预算成本。这让我多少有点概念，估算太烧脑了。`
- **线上存档与代码取证**：
  - **正式服玩家存档现场**：
    - 解码 `daohua-db` 中该玩家 `action_queue` 与 `progression.stagedEnhancements`（`schema_version = 60`）可见：发帖前 16 分钟（`2026-12-12T00:48:11.827Z`）玩家入队了一条无限循环强化行动 `fb1bd6a4-7638-49cd-86f6-b11f857a9139`——目标物品 `equipment.tool-copper-hammer`（赤铜淬灵锤），参数 `initialLevel = 5`、`targetLevel = 15`、**`protectLevel = 10`**（以同名裸件代护），截至少数分钟后已累计执行 **`2,330` 轮**，当前 `enhancementCurrentLevel = 1`。
    - 分级暂存统计 `levels` 为：`+1: 605/968`、`+2: 345/604`、`+3: 204/345`、`+4: 99/204`、`+5: 53/99`、`+6: 30/54`、`+7: 16/30`、`+8: 6/16`、`+9: 2/6`、`+10: 1/3`、`+11: 0/1`。可见该装备曾冲上 `+10`，但在 `+10 → +11` 失败掉回 `+9` 后，因 `+9 < protectLevel(10)` 不受保护，下一次失败直接摔回 `+0`。
    - 按吸收态马尔可夫链对玩家当前实测成功率档位精确解算：在 `targetLevel = 15, protectLevel = 10` 策略下，从 `+5` 达成 `+15` 的期望轮次高达 **约 `29,425` 轮**（期望消耗 **约 `66.7 万` 灵石**、`82.4` 件保护材料）；而若将 `protectLevel` 下调至 `+7` 或 `+5`，期望轮次会骤降至 **`5,433` 轮**（`14.2 万` 灵石、`287.9` 件护材）或 **`1,762` 轮**（`6.95 万` 灵石、`508.0` 件护材）。由于界面缺少策略期望预算推演与过程走势可视化，玩家极难靠心算感知起护线变化带来的指数级成本差异。
  - **本地关联代码与设计文档**：
    1. **前端现行强化页结构**：`frontend/src/components/EnhancementPage.tsx:353-386, 413-715` 与 `frontend/src/styles.css:6317-6442` 采用三栏网格（`.enhancement-layout`：`1.15fr | 1fr | 0.95fr`），中栏仅展示**单次下一级**（`+current → +next`）的灵石消耗、成功率与单轮耗时预览，右栏「强化记录」（`enhancementRecordStore.ts`）仅按 `+20..+1` 倒序展示历史聚合成功次数/总尝试次数，无目标达成总期望预算，也无按轮次推进的等级波动折线。
    2. **过程轨迹数据源与持久化架构边界**：`src/Domain/Player/ActionEnhancementRecord.cs:22-43` 与 `src/Ecs/Systems/ActionExecutionRules.Timed.cs:875` 仅按目标等级字典累加 `{ attempts, successes }`，未记录逐轮结果序列；同时 `AGENTS.md §3`（第 70 行）硬规则明确约束 `game.player_state_sections` 只承载当前最新状态，禁止沉淀单人高频过程历史。若仅在前端监听在线 WebSocket 快照/日志采样绘制波动曲线，离线挂机与冷补算批量结算的数百至数千轮无法逐轮还原；若在服务端 `ActionEnhancementRecord` 维护定长环形缓冲（如最近 `120` 轮 `byte` 等级序列，结案 Ack 即清），则需推进 `SectionCodec`（`v60 → v61`）与协议字段。
    3. **策略预算建模口径与高密度版面约束**：吸收态马尔可夫链（`20×20` 线性方程组，覆盖 `protectLevel` 归零/掉级以及 `trait.wanjizhishendecifu`「万机之神的赐福」成功跳 `+2` 与失败 `10%` 扣 3 护材不掉级，真源 `docs/design/总纲/20-技艺体系与符箓阵法强化规约.md` §20.4.2）可在前端 `< 0.1ms` 精确求解，但需裁定是否展示 `P50 / P90` 分位波动区间、是否计入秘法栏持续消耗品余量耗尽与坊市参考价总折算，以及在 `frontend/AGENTS.md §1` 横竖屏高空间利用率规范下采用底部通栏卡片还是右栏子页签承载图表。
- **待裁定分歧**：
  - **方案 A（推荐 · 纯前端马尔可夫策略预算 + 在线实况/模拟波动曲线，零后端协议与 Schema 变更）**：① 在 `EnhancementPage`「强化预览」新增「达成 `+{target}` 预计成本」紧凑指标区（基于吸收态马尔可夫链实时算出期望轮次、期望灵石、期望保护材料件数、期望耗时及 `P50 / P90` 轮次区间，保持当前持续消耗品加成恒定口径）；② 在右栏「强化记录」增加「分级统计 / 走势曲线」紧凑子页签（或底部可折叠 SVG 折线面板），在线挂机时实时记录并绘制最近 `120` 轮强化等级波动曲线（离线补算跨段以虚线跃迁标示），零服务端存储负担并兼顾移动端竖屏高度。
  - **方案 B（前后端联动 · 定长环形缓冲支持离线/多端完整走势曲线 + 策略预算）**：在 `ActionEnhancementRecord` 新增定长上限（如最近 `120` 轮 `uint8` 等级轨迹，单条仅 ~120B，随 `enhancement.ack_records` 结案清理）并推进 `SectionCodec v60 → v61` 与 `migrations/` 脚本，使离线挂机上线后也能完整回看最近 120 轮冲级跌落曲线，前端同步落地马尔可夫策略期望预算面板。
  - **方案 C（纯策略推演可视化 · 预算成本 + 各起护等级/分位数成本对比曲线）**：不记录历史逐轮轨迹，而是在强化页下方用紧凑 SVG 曲线直观展示「当前装备从 `+current` 到 `+target` 在不同起护等级（`+2 ~ +target`）下的期望灵石 vs 保护材料权衡曲线」或「达成目标所需成本的 `P10 ~ P95` 概率波动曲线」，直接解决玩家选起护线“估算太烧脑”的核心痛点。
- **裁定批注**：`[待裁定]`

### `[FB-PEND-008]` 快捷挂队列

- **帖子信息**：`postId = 8e81aaef-f1ef-4e64-b64b-148e359466c3` · 板块：`bug`（当前 `status = open`）· 作者：`叶天帝`（`player_id = 89442d37-1bdb-476e-a7a5-a7ffc0962ae8`，`player_seq = 515`，境界 Lv.31）· 发布时间：`2026-12-12 12:14:57 UTC+8`（`2026-12-12T04:14:57.478944+00:00`）
- **玩家反馈原文**：
  - 标题：`快捷挂队列`
  - 正文：`单击地图中的赤铜会出现选项栏，里面可否添加快速队列选项？`（附地图节点产出资源点击菜单截图）
- **线上存档与代码取证**：
  - **正式服玩家存档现场**：
    - 解码 `daohua-db` 中该玩家 `world`、`action_queue` 与 `settings` 分段（`schema_version = 60`）可见：玩家当前驻留在 `node.fluorite-abyss`（荧石铜渊，该节点开放赤铜矿挖掘行动），行动队列队首正在执行 **333 轮**百艺精炼行动（`craft.refine-xuanyu-essence`，携带百艺生产配装预设），`loopEnabled = false`。玩家在挂机精炼期间切到「地图」查看节点产出资源并单击「赤铜矿」，希望直接从该悬浮操作菜单将该资源的采集/挖掘行动挂入队列，而无需再切回「探索」页翻找对应行动卡片。
  - **本地关联代码与设计文档**：
    1. **前端地图资源胶囊与通用物品菜单**：在 `frontend/src/components/WorldMapPanel.tsx:1319-1342, 1676-1695` 中，`nodeResources` 遍历 `selectedNode.availableActionIds` 提取产出物品，并以 `<ItemTooltipTarget className="world-resource-pill" ...>` 渲染；左键单击时由 `ItemActionMenuPopover`（`frontend/src/components/ItemActionMenu.tsx:114-136`）弹出操作菜单，现仅含通用的「图鉴 / 交易 / 分享」，尚未通过 `leadingItems` 注入地图产出行动的入队入口（且 `ItemTooltipTargetProps` 目前尚未透传 `leadingItems`，或需在 `WorldMapPanel` 外包 `ItemActionMenuPopover` + `disableActionMenu`）。
    2. **异地地图节点入队的跨层协议与 `WRONG_LOCATION` 门禁冲突**：玩家在大地图（以及从 `ItemCodexModal`「来源 → 点击地点跳转大地图」）点击的 `selectedNode` 往往**并非当前物理驻留节点**。但现行协议 `ActionIntentRequest`（`src/Protocol/Contracts.cs:525-536`）**没有 `AnchorNodeId` 字段**；服务端 `EcsPlayerRuntimeAdapter.cs:603-605, 746-777`（对应 `docs/design/总纲/08-大世界地图与质量预算遇怪系统.md:341`）在校验 `action.enqueue` 时仅按「队尾最后一条 `world.travel` 目标节点 ?? 当前 `World.NodeId`」判定 `AllowedNodeIds`，异地直接发 `action.enqueue` 会被拒绝 `WRONG_LOCATION`（“当前位置不允许执行该行动”）；同时 `world.travel`（`EcsPlayerRuntimeAdapter.cs:2204`）固定走 `EnqueuePriority` 抢占队首并打断当前生产行动，而 `AutoTravelEnabled`（总纲 §2.4，默认 `false`）在未开启时即便事后 `queue.set_anchor` 也会在轮转到该行动时进入 `Blocked`。
    3. **一键静默入队 vs 唤起 `ActionModal` 的交互语义分歧**：若菜单点击即「一键静默入队」，默认 `repeatCount = -1`（无限循环）会导致开启队列循环（`loopEnabled`）或后续还有排队任务的玩家永远卡在该采集行动不轮转，且必须决定是否静默套用 `useActionLoadout` 记忆的 `mining / gathering` 配装预设；若点击菜单项唤起该采集行动的 `ActionModal`（复用探索页配置弹窗，支持选 `1/10/100/∞` 次数、配装预设、「立即开始」或「添加到队列 #N」），则更稳妥但多一次弹窗确认。
- **待裁定分歧**：
  - **方案 A（推荐 · 扩展 `ActionIntentRequest.AnchorNodeId` 支持全图任意已解锁节点锚定入队 + 菜单唤起 `ActionModal`）**：① 在 `ActionIntentRequest` 与服务端 `action.enqueue` 新增可选 `AnchorNodeId`（校验节点存在、隐藏节点神识已感知且满足 `AllowedNodeIds / ExcludedNodeIds`，同步修订总纲 §2.4 / §8.3）；② `ItemTooltipTarget` 透传 `menuLeadingItems`（或 `WorldMapPanel` 外包 `ItemActionMenuPopover`），在地图「产出资源」菜单首项增加「配置队列 / 采集入队」（唤起预绑定 `anchorNodeId = selectedNode.nodeId` 的 `ActionModal`，若异地入队且 `autoTravelEnabled` 未开则自动开启或附勾选提示），兼顾当前节点与全图异地规划且不误打断在途生产。
  - **方案 B（纯前端零协议改动 · 区分当前节点与异地节点）**：不改后端协议；当 `selectedNode` 为当前驻留节点（或队列前方最后一条 `world.travel` 已指向 `selectedNode`）时，资源菜单首项直接提供「快速入队（唤起 `ActionModal` 或一键按记忆配装入队）」；当 `selectedNode` 为异地节点时，菜单项显示为「启程前往（抵达后可采集）」或灰显提示需先在当前地点。
  - **方案 C（支持 `world.travel` 队尾顺序排队 + 一键「赶路并采集」组合入队）**：扩展 `world.travel`（或 `action.enqueue` `actionId = "world.travel"`，`priority = false`）允许将赶路作为普通队尾条目排在现有 333 轮生产之后，大地图异地点击赤铜矿「快速队列」时一键向队尾顺序追加 `[赶路至荧石铜渊] + [挖掘赤铜矿]`（无需依赖全局 `AutoTravelEnabled` 开关）。
- **裁定批注**：`[待裁定]`

### `[FB-PEND-009]` 还是关于之前配装的问题

- **帖子信息**：`postId = 0ff24a50-02ae-450c-896a-845e4496a693` · 板块：`bug`（当前 `status = open`）· 作者：`孙悟色`（`player_id = f1ed6711-3697-47d8-a710-9550397b441c`）· 发布时间：`2026-12-12 22:38:07 UTC+8`（`2026-12-12T14:38:07.360813+00:00`）
- **玩家反馈原文**：
  - 标题：`还是关于之前配装的问题`
  - 正文：`我的意思是，插队的动作只管改变配装，不管恢复吗？如果之前没有配置配装，是否也应该切回没配置的状态呢？是否每一个队列动作，都应该有独立的配装切入和切出？这样整个队列的配装就不会互相干扰，不会因为某一个配装的问题，造成队列配装乱套。`
  - 追评补充：`如果不是因为我偶然发现配装被改了，等会遇到BOSS，挂了都不知道怎么挂的。这对于普通玩家来说，就有些理解困难了。` / `或者，既然<不配置>是默认配置，那<不配置>是否也应该视作是一种隐藏的配置，即将设定动作时的状态另存为一种隐藏配置？这样等于没有不赋值的变量，整个交互体验就会友好的多。`
- **线上存档与代码取证**：
  - **正式服玩家存档现场**：承接前帖 `f9b2dfa5-dede-4317-a362-62ee5657668e`，玩家挂机中的玄元古墟战斗条目（`combat.sweep-twilight-valley`）入队时 `LoadoutPreset = null`；中途插队 10 个铜精时带上了生活配装，插队完成后回归战斗条目未切回战斗装。
  - **本地关联代码**：`src/Server/EcsPlayerRuntimeAdapter.cs:782-792`（入队冻结 `LoadoutPreset`）、`src/Ecs/Systems/ActionExecutionRules.Timed.cs:25-64`（`ResolveLoadoutHandoff` / `CommitLoadoutHandoff`：仅当 `action.Intent.LoadoutPreset != null` 时切装并记录 `AppliedPresetActionId`，`null` 仅清空 `AppliedPresetActionId` 而沿用当前穿戴）、`src/Ecs/Systems/ActionAdmissionSystem.cs:219-225`。
- **待裁定分歧**：
  - **方案 A（推荐 · 仅针对优先插队做一次性回切保护或前端提示）**：保持「未绑定配装 = 沿用当前穿戴」的主语义，但在 `Priority` 插队切装打断未绑配装的原队首时，提供一次性临时快照回切（期间玩家手动换装则自动放弃回切）或前端明确提示。
  - **方案 B（全队列隐藏快照）**：入队选「不使用」时自动 `Capture` 当前穿戴作为隐藏 `LoadoutPreset`（需评估队列期间手动换装被下次轮转/恢复覆盖的负面体验及存档体积）。
  - **方案 C（维持现行机制）**：维持「仅显式绑定配装才自动切装」规则，通过 UI 提示引导玩家为常驻战斗/生产队列显式绑定预设。
- **裁定批注**：`[待裁定]`

### `[FB-PEND-010]` <战斗>频道的日志里，看不到符箓的释放和效果？

- **帖子信息**：`postId = 1c7cc247-0d39-4cf0-aada-7dda21bd44d2` · 板块：`bug`（当前 `status = open`）· 作者：`孙悟色`（`player_id = f1ed6711-3697-47d8-a710-9550397b441c`）· 发布时间：`2026-12-12 22:19:26 UTC+8`（`2026-12-12T14:19:26.17159+00:00`）
- **玩家反馈原文**：
  - 标题：`<战斗>频道的日志里，看不到符箓的释放和效果？`
  - 正文：`RT`
- **线上存档与代码取证**：
  - **本地关联代码**：
    1. 服务端 `src/Ecs/Systems/CombatActionRules.cs:1966-1979` 与 `src/Ecs/Systems/ActionExecutionRules.Resources.cs:829, 956` 已为战斗符箓/丹药生成详尽的 `auto-use.activated` 事件文案（例如 `自动使用 雷击符，造成 112.31 点伤害（暴击）。`、`自动使用 玄盾符，获得 1000 点护盾。`）并随 `combat` 频道下发至前端。
    2. 前端 `frontend/src/logging/gameLogService.ts:93-95` 的 `isSuppressedLogTemplate(template)` 将所有 `template.startsWith('自动使用 ')` 与 `template.endsWith('的持续时间已耗尽。')` 统一静默过滤不写入可见日志列表（仅经 `subscribeRawBatch` 送达 `useCombatVfx` 播放特效/飘字）。
    3. 既有单测 `frontend/src/logging/gameLogService.test.mjs:158-171, 356-374` 明确锁定了 `channel: 'combat'` 的 `自动使用 止血散，恢复 50 点气血。` 同样被过滤不展示的契约。
- **待裁定分歧**：
  - **方案 A（推荐 · 仅豁免战斗符箓/或新增战斗日志过滤开关）**：保持生活持续消耗品及高频回血/回蓝丹药静默防刷屏，允许战斗中符箓释放与效果（伤害/护盾/状态）展示在 `<战斗>` 频道，或提供「战斗日志显示自动消耗品/符箓」选项（同步修订 `gameLogService.test.mjs`）。
  - **方案 B（放开全部 `combat` 频道 `自动使用` 日志）**：仅过滤 `system` 频道持续消耗品激活与耗尽提示。
  - **方案 C（维持现行防刷屏设定）**：维持战斗消耗品/符箓仅在画布播放 VFX/飘字、不刷入文本日志的规则，并在原帖回复说明。
- **裁定批注**：`[待裁定]`

### `[FB-PEND-011]` 关于坊市的品类

- **帖子信息**：`postId = 268cec65-3074-4995-901c-ddcb7dcdc7b8` · 板块：`bug`（当前 `status = open`）· 作者：`孙悟色`（`player_id = f1ed6711-3697-47d8-a710-9550397b441c`，`player_seq = 1393`，境界 Lv.21）· 发布时间：`2026-12-13 09:19:57 UTC+8`（`2026-12-13T01:19:57.449159+00:00`）
- **玩家反馈原文**：
  - 标题：`关于坊市的品类`
  - 正文：
    > `发现坊市里两样物品不在任何分类里，一个是干粮袋（破损的储物袋）、一个是功德，建议都归类到<消耗品>里。`
    > `另外，觉醒石、宗门令，被归类于<材料>，个人感觉这两样似乎也应该归类为<消耗品>，因为它们都使用即直接消耗，不参加什么合成，逻辑上算不上是材料。`
  - 追评（`6c63edad-c3b6-4578-96b5-3207d9d2372f`，`2026-12-13 09:26:02 UTC+8`）：
    > `另外，再补充一个实际存在但没有在任何分类的物品：命石，这个显然也应该是归类到<消耗品>`
- **线上存档与代码取证**：
  - **正式服玩家存档现场**：核查 `economy.player_asset_balances` 与 `game.player_state_heads`（`schema_version = 60`），该玩家当前持有 `item.gongde = 1042`、`item.mingshi = 182`、`item.storage-bag.broken = 7`、`item.awakening-stone = 0`、`item.zongmen-lingpai = 0`。
  - **本地关联代码与配表**：
    1. `frontend/src/components/market/MarketBrowseGrid.tsx:43-49`（`PRIMARY_TABS`）与 `frontend/src/components/market/marketFilters.ts:26-49`：坊市一级主分类仅含 `all / material / equipment / consumable / manual`，`isMaterial` 仅匹配 `category === 'material' || itemId === 'item.awakening-stone'`，`isConsumable` 仅匹配 `category === 'consumable'`。
    2. 全仓 `config/game-data/items/*.json` 扫描确认，共有 **4 件可交易物品**在除「全部」外的 4 个主分类中均完全隐身：`item.gongde`（功德，`materials.json:848-854`，`category: "currency"`）、`item.storage-bag.broken`（破损的储物袋，`materials.json:955-965`，`category: "special"`）、`item.monthly-card`（太初月令，`materials.json:966-977`，`category: "special"`）、`item.mingshi`（命石，`materials.json:978-989`，`category: "special"`）。
    3. `item.awakening-stone`（觉醒石，`materials.json:874-885`，`category: "special", subCategory: "special"`）被 `marketFilters.ts:28` 特判归入 `isMaterial`；`item.zongmen-lingpai`（宗门令牌，`zongmen.json:1-13`，`category: "material", subCategory: "special"`）归在 `isMaterial`；两者仅在「全部材料」下可见，切换至灵材/矿石/异材/精材任意子页签均消失。
    4. `frontend/src/game/ids.ts:401-428`（`resolveInventoryGroup`）中，背包将 `currency.*`、`item.gongde`、`item.awakening-stone`、`item.monthly-card`、`item.mingshi`、`item.storage-bag.*` 统一归入 **`important`（重要）** 分组而非 `consumable`；且坊市消耗品二级筛选 `resolveConsumableKind`（`marketFilters.ts:153-159`）目前仅区分 `combatPotion`（战斗药品）、`combatGeneral`（战斗通用）、`technique`（技艺），无栏域声明的功能道具会默认落入「技艺」。
- **待裁定分歧**：
  - **方案 A（推荐 · 与储物袋对齐，新增坊市主分类「重要/奇珍」）**：在 `PRIMARY_TABS` 与 `MarketPrimaryCategory` 中新增 `important`（或 `special`）一级分类，将 `功德 / 破损的储物袋 / 命石 / 太初月令 / 觉醒石 / 宗门令牌` 统一归入该类（并从 `isMaterial` 移除觉醒石与宗门令特判），与背包分组口径完全一致，且不污染「消耗品 → 技艺」语义；代价是主 Tab 由 5 个增至 6 个。
  - **方案 B（按玩家建议统一归入「消耗品」并补齐子类）**：保持 5 个主 Tab 不变，将上述 6 件物品归入 `isConsumable`（移出 `isMaterial`），同时在 `ConsumableKindFilter` 中新增第 4 个子筛选（如「特殊/功能」，同步更新中英文词条），避免功德、太初月令、觉醒石、宗门令牌落入「技艺」子分类。
  - **方案 C（仅补齐 4 件隐身物品）**：仅解决破损的储物袋、功德、命石、太初月令在坊市主分类中隐身的问题，保留觉醒石与宗门令牌在材料分类中。
- **裁定批注**：`[待裁定]`

### `[FB-PEND-012]` 增益持续时间异常

- **帖子信息**：`postId = f3148d0c-c44c-4ef7-9ed2-8585c68d6610` · 板块：`bug`（当前 `status = open`）· 作者：`叶天帝`（`player_id = 89442d37-1bdb-476e-a7a5-a7ffc0962ae8`，`player_seq = 515`，境界 Lv.31）· 发布时间：`2026-12-13 19:51:38 UTC+8`（`2026-12-13T11:51:38.734899+00:00`）
- **玩家反馈原文**：
  - 标题：`增益持续时间异常`
  - 正文：
    > `在讨伐-重新搜寻期间，部分增益效果的时间会正常流转（如神行符），部分增益效果则会在期间暂停（如阵法类增益、阴阳转换技能）。`
    > `提问：神行符BUFF正常流转是否为BUG？`
    > `若是，请修复。`
- **线上存档与代码取证**：
  - **正式服玩家存档现场**：解码 `game.player_state_sections`（`schema_version = 60`）与 `economy.player_asset_balances` 可见，该玩家境界 Lv.31，当前正在苍梧遗迹（`combat.sweep-cangwu-ruins`）挂机讨伐，战斗通用栏装配了 `item.xuesha-formation-disk`（血煞阵盘，余 `112.45s`）、`item.gengjin-formation-disk`（庚金剑阵盘，余 `147.43s`）、`item.pojun-formation-disk`（破军杀阵盘，余 `112.45s`），背包持有 `item.shenxing-talisman`（神行符）× **1,076**。玩家实测对比神行符与阵盘/双极转换技能在讨伐波间「重新搜寻（`Search`）」期间的倒计时表现后提出本帖询问。
  - **本地关联代码与设计文档**：
    1. `config/game-data/items/materials.json:362-397` 与 `485-520`：`item.shenxing-talisman`（神行符，`isContinuous: false`、`cooldownSeconds: 60`、`buff.shenxing` 持续 `60s`、`actionSpeedPoints: 10`）与 `item.yinshen-talisman`（隐身符，`isContinuous: false`、`cooldownSeconds: 60`、`buff.yinshen` 持续 `10s`、`threatPoints: -100`）均为**战斗即时消耗品**；同文件 `604-837` 九座阵盘均为**持续消耗品**（`isContinuous: true`、`durationSeconds: 300`）。
    2. `src/Ecs/Systems/CombatActionRules.cs:2915-2934`（`DrainCombatSustainedSlots`）与 `docs/design/总纲/06-持续消耗品机制与生活制造体系.md:94-103`（§6.2.3）：持续消耗品（阵盘）按「遭遇战存活时钟」扣减，寻敌/重新搜寻期间时钟冻结不扣减。
    3. `docs/design/总纲/07-战斗数值与内视规约.md:580-586`（§7.9.5）：技能授予的战内 Buff（如双极转换·阳/阴）默认跨波存续，波次清空按战斗时钟剩余秒数定格携带、搜寻/复活等脱战相位时钟冻结不折算；同段注明「战外 Buff、持续消耗品槽注入、特质授予等由外部真源每波重新注入的 Buff 恒视为每波重置」。
    4. `src/Ecs/Systems/ActionExecutionRules.Resources.cs:936-993` 与 `src/Ecs/Systems/CombatActionRules.cs:2700-2726`（`InjectCombatOnlyActiveBuffs`）：所有即时消耗品（丹药与符箓）的 `buffs[]` 触发后统一写入 `player.Buffs.Active`（按真实墙钟 `ExpiresAtUnixSeconds = now + durationSeconds` 流逝），并在当前波次以 `ResetOnWave: true` 镜像注入战斗；波次结束进入重新搜寻时，因 `ResetOnWave: true` 不进入跨波携带态，而是留在 `player.Buffs.Active` 中继续走墙钟，下一波入场时由 `InjectCombatOnlyActiveBuffs`（代码注释已明确点名「如神行符行动速度、隐身符威胁修正」）按波次入场墙钟折算剩余秒数重注入。
- **待裁定分歧**：
  - **方案 A（维持现行墙钟机制并回复说明）**：即时消耗品（丹药/符箓）的 Buff 持续时间与槽位冷却（`cooldownUntilUnixSeconds`）统一走真实墙钟——神行符 60s 持续与 60s 墙钟 CD 对齐，在搜寻期 CD 与 Buff 同步流逝，不会出现「搜寻期 CD 照转而 Buff 冻结」导致每张神行符实际战内覆盖超过 60s 的消耗率失衡；向玩家说明三类增益的时钟口径差异并将帖子移入 `resolved`。
  - **方案 B（仅将纯战内即时符箓 Buff 改为战斗时钟跨波冻结）**：将 `OutOfCombatPanel == None` 的即时消耗品 Buff（神行符、隐身符）从 `player.Buffs.Active` 剥离，改为纯战内跨波携带 `CombatBuffState`（`ResetOnWave: false`），使其在重新搜寻期间与阵盘/技能 Buff 一致暂停；需同步裁定冷却时钟是否一并改为战斗时钟，避免搜寻期空转 CD 降低神行符消耗频率、改动经济与战斗平衡。
  - **方案 C（改制为持续消耗品模型）**：将神行符改配为 `isContinuous: true`、`durationSeconds: 60` 的阵盘式持续消耗品（无冷却、仅战中扣减、搜寻期暂停），但会改变其与「符法·疾」「符法·天命」（术法槽装符）等特质的联动语义，属玩法重构。
- **裁定批注**：`[待裁定]`

### `[FB-PEND-013]` 建议宗门里设个储物室

- **帖子信息**：`postId = 3243f099-e506-4d81-b722-52eacd460a7e` · 板块：`bug`（当前 `status = open`）· 作者：`孙悟色`（`player_id = f1ed6711-3697-47d8-a710-9550397b441c`，`player_seq = 1393`，境界 Lv.22）· 发布时间：`2026-12-14 00:38:14 UTC+8`（`2026-12-13T16:38:14.482044+00:00`）
- **玩家反馈原文**：
  - 标题：`建议宗门里设个储物室`
  - 正文：
    > `可以放任意物品可以设置每件物品的拿取权限，每级宗门有20个格子就可以了，可以放升级宗门建筑的材料，可以内部共享，提升宗门的粘性和功能性。毕竟现在宗门的建筑跟野外建筑不能叠加，宗门功能比较鸡肋。`
- **线上存档与代码取证**：
  - **正式服玩家存档现场**：该玩家为 Lv.22 筑基期玩家（截图与线上记录显示其隶属宗门 `[云]`），长期经营宗门驻地生产建筑（此前亦曾提交 `FB-PEND-004` 建筑升级堆料优化建议）。
  - **本地关联设计文档**：`docs/design/总纲/25-宗门与专属驻地.md` 当前定义了宗门大殿、专属驻地（建筑造价减半且与野外节点建筑效果按所在节点独立生效、不跨节点叠加）与 7 级宗门职位，未规划宗门共享仓库 / 储物室系统。新增跨账号公共储物室与单件拿取权限控制属于新系统设计与核心玩法/经济规则改动，涉及持久化表结构、并发存取原子锁以及多账号倒货/绑定物品转移防作弊边界。
- **待裁定分歧**：
  - **方案 A（受限宗门材料库）**：仅开放可交易的营造/技艺材料存入与按职级统一权限领用，附带存取流水与每日提取限额，兼顾宗门共建筑材协作与反小号倒货风控。
  - **方案 B（按建议实现通用宗门储物室）**：每级宗门扩容 20 格、允许存入任意可交易物品并支持按件/按格设置拿取权限，需同步设计新表 Schema、并发锁与迁移脚本。
  - **方案 C（维持无共享库设定）**：保持个人背包与坊市单一流转通道，通过增强宗门驻地玩法或远程营造体验来提升宗门粘性。
- **裁定批注**：`[待裁定]`

### `[FB-PEND-014]` 觉醒石应该绑定个人

- **帖子信息**：`postId = 04649b86-5cd9-4867-a05b-d9b7cd35c073` · 板块：`bug`（当前 `status = open`）· 作者：`孙悟色`（`player_id = f1ed6711-3697-47d8-a710-9550397b441c`，`player_seq = 1393`，境界 Lv.22）· 发布时间：`2026-12-14 01:02:03 UTC+8`（`2026-12-13T17:02:03.681856+00:00`）
- **玩家反馈原文**：
  - 标题：`觉醒石应该绑定个人`
  - 正文：
    > `RT`
    > `建议取消坊市交易觉醒石`
- **线上存档与代码取证**：
  - **正式服玩家存档现场**：核查 `economy.player_asset_balances`，该玩家当前持有 `item.awakening-stone = 0`（其余功德与命石均有结余），建议源于对游戏内坊市经济与特质洗炼产销规则的关切。
  - **本地关联配表与设计文档**：
    1. `config/game-data/items/materials.json:874-885`：`item.awakening-stone` 明确配置 `"isTradable": true`。
    2. `docs/design/总纲/07-战斗数值与内视规约.md:966`（§7.12.4）：设计真源显式约定觉醒石可在坊市自由交易。
    3. `docs/design/总纲/24-系统商店与每日限购.md:36-42` 与 `docs/design/总纲/28-每日签到系统规约.md:14`：现行防小号套利方案采用「每日签到发放绑定功德 `item.gongde-bound` + 系统商店觉醒石按 100/300/500/1000 功德阶梯限购」，而非直接禁售觉醒石。
- **待裁定分歧**：
  - **方案 A（维持可交易设定并说明）**：沿用总纲 §7.12.4 自由流通设计，保留功德绑定与阶梯限购作为经济阀，在帖内向玩家说明设计考量后结案。
  - **方案 B（拆分为绑定与非绑定两类觉醒石）**：商店/签到功德购入的觉醒石绑定个人，其余特定产出保留可交易，需新增绑定道具 ID 及洗炼优先消耗逻辑。
  - **方案 C（全面改为个人绑定）**：将 `item.awakening-stone` 改为 `isTradable: false` 并同步修订总纲，需先处理坊市在途挂单撤单与退还。
- **裁定批注**：`[待裁定]`

### `[FB-PEND-015]` 战斗中卡了

- **帖子信息**：`postId = 5f07f99c-afe2-47ff-846a-d25f983e5e66` · 板块：`bug`（当前 `status = open`）· 作者：`孙悟色`（`player_id = f1ed6711-3697-47d8-a710-9550397b441c`，`player_seq = 1393`，境界 Lv.22）· 发布时间：`2026-12-14 01:07:36 UTC+8`（`2026-12-13T17:07:36.950356+00:00`）
- **玩家反馈原文**：
  - 标题：`战斗中卡了`
  - 正文：
    > `我方卡在那里完全不出手了，干挨打，不明原因`
    > `![图片](https://beeimg.us.ci/temp/55962c6906e239ec6113ea0cb8ea0f55.jpg)`
  - 追评 1（`2026-12-14 01:08:10 UTC+8`）：`刷新了页面，也没用，照旧`
  - 追评 2（`2026-12-14 01:09:57 UTC+8`）：`手动终止战斗以后，重新开启战斗，又正常了。`
- **线上存档与代码取证**：
  - **截图与正式服存档交叉还原（100% 锁定死锁现场）**：
    1. 截图实拍：`孙悟色` 气血 `8710/8867`、灵力 `5832/5832`、行动条全空（藏锋待机态 `playerPendingActionKind === 'idle'`），底部装配内功 `玄元一气功 Lv.9` + 4 门主动雷系术法 `惊蛰 Lv.6`、`天雷破 Lv.5`、`雷光引 Lv.12`、`掌心雷 Lv.17`；敌方三怪分别为 `坠魔祭司`（`2745/1.66万`）、`掠灵邪修` #1（**`0.47/9924`**）、`掠灵邪修` #2（`831/9924`），敌方持续攻击触发 `闪避 / -4 / -154`，玩家端刷新页面仍卡死、手动中止并重开战斗后恢复。
    2. 正式服 `game.player_state_sections` 解码证实：玩家装备特质 `["trait.woyaodashige", "trait.cangfeng", "trait.ningshenfayan"]`（携带**「藏锋」：战斗中不再施展普通攻击**）；`loadout.state.abilityTriggers` 仅配置了 `ability.qingxin-jue` 与 `ability.tuna-gong`，**4 门已装配主动术法均未设自定义条件**，全部回落配表 `defaultTriggers`。
  - **双层代码根因**：
    1. **浮点残血与出厂 `defaultTriggers` 阈值冲突**：`src/Domain/Combat/CombatModels.cs:500` 定义 `IsAlive => Hitpoints > 1e-12`，允许敌怪以 **`0 < HP <= 1`**（本例为 `0.47`）存活并持续攻击；但 `config/game-data/abilities/physical_abilities.json`（9 门）与 `spell_abilities.json`（10 门）共 **19 门进攻功法**（含玩家全部 4 门术法，甚至 0 CD 填充技 `ability.palm-lightning` 掌心雷）及 `src/Domain/Combat/CombatSkillState.cs:20-22`（`SkillSlot.EnemyDefault` / `InferDefaultTriggers`）均将默认触发条件写为 `{"dependency":"target-enemy","condition":"current-hp","comparator":"greater-than","value":1}`。目标血量落入 `(1e-12, 1]` 时 `0.47 > 1` 恒为 `false`，导致所有技能均无法触发。
    2. **藏锋空过未递增 `AttackCount` 导致确定性永久锁靶**：`src/Ecs/Systems/CombatActSystem.cs:308-319` 与 `frontend/src/game/simulator/engine/combatEngine.ts:2884` 中，普通单位触发停普攻保护时显式执行 `unit.AttackCount += 1`（注释：「这拍无攻击或受击结算，但消耗抽样序号；下一拍不能卡在同一个受保护目标」），但携带 `trait.cangfeng` 无技能可放进入 1s 待机复查时，跳过整个普攻分支且**不递增 `unit.AttackCount`**；于是每秒 `CombatPveNextActionSystem` 调用 `SelectEnemyTarget(encounter, side, ally.AttackCount, 3)` 传入完全相同的 `AttackCount`，只要敌方威胁权重分布未发生大幅偏移，就会永久锁死在同一名 `0.47 HP` 敌怪上，形成刷新也无法解除的真死锁（即使仅剩 1 名 `0.47 HP` 敌怪，只要门槛仍为 `> 1` 且无普攻，同样会永久死锁）。
  - **为何暂入待裁定而非本次直接自动提交**：
    - 修改 `SkillSlot.InferDefaultTriggers`（`CombatSkillState.cs:20-22`）从 `1.0` 到 `0.0` 会直接破坏现有门禁单测 `tests/Domain.Tests/SkillTriggerEvaluatorTests.cs:174`（`Assert.Equal(1.0, dmgTriggers[0].GetProperty("value").GetDouble())`），且修改 19 门功法配表需同步重算 `frontend/src/game/simulator/__golden__/simulatorCatalog.json` 并校验双端对拍；本巡检严禁修改任何单测，而仅改其中一侧会留下 1v1 残血死锁或单测破坏，故整理完整根因交由开发者一次性拍板并同步更新单测与黄金基线。
- **待裁定分歧**：
  - **方案 A（推荐 · 彻底修复两层根因）**：① 将 19 门进攻功法 `defaultTriggers` 与 `SkillSlot.InferDefaultTriggers`（`CombatSkillState.cs:20-22`）统一由 `current-hp > 1` 改为 `current-hp > 0`，同步更新 `SkillTriggerEvaluatorTests.cs:174` 与 `simulatorCatalog.json`；② 在 `CombatActSystem.cs:308` 与 `frontend/src/game/simulator/engine/combatEngine.ts:2884` 中，藏锋待机空过同样递增 `unit.AttackCount += 1`（与停普攻保护保持一致），防止多怪场景下自定义条件锁死单一目标。
  - **方案 B（仅调整出厂默认门槛为 `> 0`）**：只修复 `defaultTriggers` 与 `InferDefaultTriggers`（更新单测与黄金目录），不改动藏锋待机 `AttackCount` 抽样序号（保留多怪自定义条件可能锁靶的边界问题）。
  - **方案 C（仅给藏锋增加空过换靶）**：维持 `defaultTriggers > 1` 不变，但一旦全场仅剩 1 名 `0 < HP <= 1` 敌怪时，藏锋流派仍将永久死锁。
- **裁定批注**：`[待裁定]`

### `[FB-PEND-016]` `<综合>`和`<系统>`频道 红点提示的优化

- **帖子信息**：`postId = afbfd0a7-aec7-43b3-9f65-a89b5c03e0ec` · 板块：`bug`（当前 `status = open`）· 作者：`孙悟色`（`player_id = f1ed6711-3697-47d8-a710-9550397b441c`，`player_seq = 1393`，境界 Lv.22）· 发布时间：`2026-12-14 05:59:13 UTC+8`（`2026-12-13T21:59:13.942308+00:00`）
- **玩家反馈原文**：
  - 标题：`<综合>和<系统>频道 红点提示的优化`
  - 正文：
    > `虽然现在两个频道的红点提示正常了，不会互相干扰了。`
    > `但提示的频率还是过度频繁`
    > `因为现在的提示是以每一次循环子动作完成就给一个提示，这不仅对玩家 造成信息轰炸，对整个系统的功耗也没好处，`
    > `建议，只在当前工作完结的时候给予一次性提示，就OK了。过程中不需要提示，提示也没有意义。`
- **线上存档与代码取证**：
  - **正式服玩家存档现场**：解码 `game.player_state_sections`（`schema_version = 62`），`progression` 显示 `realmLevel = 22`、`completedActions = 300,386`，长期挂机运行高频循环采集/制造/修炼行动；当玩家停留在 `<世界>` / `<宗门>` 等聊天频道时，每一轮循环子动作完成都会立即累加 `<系统>` 与 `<综合>` 的未读红点计数。
  - **本地关联代码与门禁契约**：
    1. `src/Protocol/Contracts.cs:864`（`LogEventDto`）与 `frontend/src/game/types.ts:1470-1483`（`LogEvent`）：日志事件仅携带 `Sequence`、`TimestampUnixMilliseconds`、`Template`、`Count`、`Channel ("system" | "combat")`、`StreamId`，尚无区分「常规循环子动作」与「队列完结/突破/坊市成交/战败等关键系统通知」的重要度或静默字段。
    2. `frontend/src/logging/logUnreadStore.ts:226-242`（`notifyIncomingLogEvents`）：对所有 `channel === 'system'` 的日志批次统一按 `event.count ?? 1` 累加 `unreadCounts.system`、`unreadCounts.all` 与 `systemUnreadInAll`（仅排除 `combat` 频道）。
    3. `frontend/src/logging/gameLogService.test.mjs:244, 290` 与 `frontend/src/logging/logUnreadStore.test.mjs`：既有前端门禁单测显式断言 `system` 日志批次会逐条累加 `unreadCounts.system` 与 `unreadCounts.all`。
- **待裁定分歧**：
  - **方案 A（推荐 · 协议分级 + 可选设置开关）**：在 `LogEventDto` / `LogEvent` 增设可选重要度或 `silentBadge` 标记（或在客户端设置页增加「循环子动作不触发系统红点」开关），保持 `<系统>` 完整逐轮日志记录的同时，仅对队列完结/坊市/突破/战败/异常掉落等关键事件触发红点，并同步更新前端未读单测。
  - **方案 B（仅前端静态规则降噪）**：不改动服务端协议，在 `logUnreadStore.ts` 中对常规循环产出模板跳过红点累加，同步调整 `gameLogService.test.mjs` 断言。
  - **方案 C（维持现行实时未读设定）**：保留「任何系统日志均计入未读」的现行规则，向玩家说明红点用于提醒最新系统产出与事件。
- **裁定批注**：`[待裁定]`

### `[FB-PEND-017]` 完了，又卡了，卡追忆副本里了

- **帖子信息**：`postId = 029b3671-411a-48a0-8a09-40c46e4a6ff0` · 板块：`bug`（当前 `status = open`）· 作者：`孙悟色`（`player_id = f1ed6711-3697-47d8-a710-9550397b441c`，境界 Lv.23）· 发布时间：`2026-12-16 00:39:52 UTC+8`（`2026-12-15T16:39:52.848513+00:00`）
- **玩家反馈原文**：
  - 标题：`完了，又卡了，卡追忆副本里了`
  - 正文：`干挨打，RT`（附战斗截图）
- **线上存档与代码取证**：
  - **正式服玩家存档与战报现场**：
    1. `duel.reports` 记录 `2026-12-15T16:26:07Z → 16:40:41Z`（持续 `874s`）单人挑战 `追忆·星陨古墟`（`dungeon.starfall-ancient-ruin`，难度 1）仅停留在第 5 波（`encounters = 5`、`normalKills = 8`、`eliteKills = 1`、`bossKills = 0`、`deaths = 0`、`experience = 12,426`），与同日晚间其余 3 把正常通关记录（`986s~1068s`、`experience = 316,050`）形成鲜明对比；玩家于 `16:39:52Z` 发帖后 49 秒手动中止该局，并于 `16:40:52Z` 重开恢复正常通关。
    2. `progression.traitIds` 仍为 `["trait.woyaodashige", "trait.cangfeng", "trait.ningshenfayan"]`（携带「藏锋」，禁止普攻）；`loadout.state.abilitySlots` 为内功 `玄元一气功 Lv.10` + 4 门主动雷系术法（`惊蛰 Lv.6`、`天雷破 Lv.5`、`雷光引 Lv.13`、`掌心雷 Lv.18`）；`loadout.state.abilityTriggers` 仍仅配置了 `ability.qingxin-jue` 与 `ability.tuna-gong`，**4 门主动进攻术法均无自定义条件**，全部回落出厂 `defaultTriggers`（`target-enemy current-hp > 1`）。
  - **本地关联代码（与 `FB-PEND-015` 完全同源）**：
    1. `src/Domain/Combat/CombatSkillState.cs:20-22`（`SkillSlot.EnemyDefault` / `InferDefaultTriggers`）与 19 门进攻功法配表默认触发条件为 `current-hp > 1`，敌怪浮点残血落入 `(1e-12, 1]` 时全技能判定 `false`。
    2. `src/Ecs/Systems/CombatActSystem.cs:308`（与 `frontend/src/game/simulator/engine/combatEngine.ts:2884`）在藏锋空过时未递增 `unit.AttackCount`，导致永久锁死在同一名残血敌怪上。
  - **为何保持 `open` 归入待裁定**：与 `FB-PEND-015` 为同一真实死锁根因在追忆副本中的复现；修复需同步修改 `SkillTriggerEvaluatorTests.cs:174` 单测断言、19 门功法配表、`simulatorCatalog.json` 与双端战斗 RNG 对拍，超出自动化巡检“严禁修改单测”的边界，需由开发者与 `FB-PEND-015` 一并拍板落地。
- **待裁定分歧**：同 `FB-PEND-015`，推荐方案 A（统一将 19 门进攻功法 `defaultTriggers` 与 `InferDefaultTriggers` 从 `> 1` 改为 `> 0` + 同步更新单测与黄金目录 + 双端藏锋待机空过递增 `AttackCount += 1`），合并关闭 `FB-PEND-015` 与 `FB-PEND-017`。
- **裁定批注**：`[待裁定]`

### `[FB-PEND-018]` 宗门建筑显示的问题

- **帖子信息**：`postId = 94ca6daa-51aa-4404-8de0-38812bffca6d` · 板块：`bug`（当前 `status = open`）· 作者：`孙悟色`（`player_id = f1ed6711-3697-47d8-a710-9550397b441c`，境界 Lv.23）· 发布时间：`2026-12-16 03:35:44 UTC+8`（`2026-12-15T19:35:44.230101+00:00`）
- **玩家反馈原文**：
  - 标题：`宗门建筑显示的问题`
  - 正文：
    > `<宗门><建筑>，里面应该显示当前宗门的所有建筑，而不是只显示一个宗门大殿，还得走到宗门所在地才能看到建筑，或者要手动移动地图，点到宗门上才能看到宗门建筑。不然每次宗门建筑升级是否完成都要来回看好多遍，徒做无用功。`
    > `建议：`
    > `1、<宗门><建筑>标签页显示当前所有建筑及升级状态，与点击地图上宗门地点的建筑标签显示相同，只是增加了前往宗门驻地的快捷链接；`
    > `2、宗门建筑升级有完成的，在<宗门 >(或青萍)（或系统消息）那里给予红点提示；`
    > `3、宗门建筑升级弹窗，建议加入<一键提交>按钮，每次输入数据太烦了。`
- **线上存档与代码取证**：
  - **正式服宗门与建筑现场**：`social.zongmen` 与 `game.node_buildings` 查询证实，玩家为宗门「东大」（`zongmen_id = 9e57c929-1832-20ec-e740-ea7a34387ac9`，挂靠 `node.cloud-peak`）宗主（`role = 0`），驻地 `node.zongmen.9e57c929183220ece740ea7a34387ac9` 已建 12 座建筑，其中 8 座处于升级中（丹炉 51→52、强化室 41→42、锻造台 42→43、阵台 40→41、打坐台 53→54、符室 42→43、镇魔阵 0→1、宗门大殿 1→2），高频查进度与逐项手输投料痛点真实存在。
  - **本地关联代码与设计文档**：
    1. `docs/design/总纲/25-宗门与专属驻地.md:16` 与 `frontend/src/components/ZongmenPage.tsx:445-624`（`ZongmenBuildingsSection`）：当前 `<宗门><建筑>` 仅展示 `building.zongmen-dadian`（宗门大殿）卡片与文字指引，未拉取 `/api/v1/world/node-buildings` 渲染驻地其余 11 座通用建筑及灵田；同时与 `FB-PEND-004`（是否开放宗门面板远程管理建筑）存在范围交叉。
    2. `src/Server/Clean/NodeBuildingRegistry.cs:970`：建筑完工仅写服务端 `LogInformation("节点建筑完工 ...")`，尚未建立面向宗门成员的完工推送、红点未读状态或青萍看板娘情报气泡触发通道（且与 `FB-PEND-016` 红点频率控制存在口径权衡）。
    3. `frontend/src/components/NearbyPanel.tsx:867-921` 与 `frontend/src/components/ZongmenPage.tsx:796-838`：建筑投料弹窗目前仅对每种材料提供独立 `<input type="number">`，缺少「一键填满」快捷按钮；因投料不可逆，需明确是否保留二次确认防误点。
- **待裁定分歧**：
  - **方案 A（推荐 · 三项协同平稳落地）**：① `<宗门><建筑>` 复用 `/api/v1/world/node-buildings` 完整展示驻地全部建筑与升级进度（附前往驻地快捷入口，并与 `FB-PEND-004` 合并裁定只读 vs 远程操作）；② 完工提醒接入青萍看板娘情报气泡（或 `<宗门>` 红点，避免刷屏 `<系统>`）；③ 投料弹窗增加「一键填满」按钮（自动填入 `min(剩余需求, 背包持有)`，保留原二次确认提交防误操作）。
  - **方案 B（全链路服务端推送）**：在方案 A 基础上扩展后端建筑完工广播事件至宗门成员 `<系统>` 日志与持久化未读红点。
  - **方案 C（轻量先行）**：仅先上线 `<宗门><建筑>` 只读全览与投料「一键填满」，完工提醒待红点治理（`FB-PEND-016`）定案后统一接入。
- **裁定批注**：`[待裁定]`

### `[FB-PEND-019]` 建议：将残卷图标中白色的部分改为黑色

- **帖子信息**：`postId = 9a3a5a2b-d847-46c7-9620-f65c7e0dafaf` · 板块：`bug`（当前 `status = open`）· 作者：`孙悟色`（`player_id = f1ed6711-3697-47d8-a710-9550397b441c`，境界 Lv.27）· 发布时间：`2026-12-19 13:33:53 UTC+8`（`2026-12-19T05:33:53.090554+00:00`）
- **玩家反馈原文**：
  - 标题：`建议：将残卷图标中白色的部分改为黑色`
  - 正文：`残卷和全本图标一模一样，很容易混淆、买错。修改了以后，不仅容易识别，残卷转化成全本时还有个点亮的情绪价值。`
- **线上存档与代码取证**：
  - `frontend/src/assets/items/item.fragment.*.webp` 共 46 张残卷图标、`item.tome.*.webp` 共 46 张全本图标，`art/items/` 含 24 张残卷母模及 `base_fragment.webp` / `base_tome.webp`。
  - 替换美术资产涉及同步运行 `node scripts/sync-cdn-assets.mjs --prune` 更新私有 CDN 清单；且深色主题下若直接将白色改为纯黑可能造成图标轮廓与深底融为一体。
- **待裁定分歧**：
  - **方案 A（前端角标/视觉滤镜）**：零美术重绘，在 `ItemIcon` 对 `manualFragment` 增加「残」字角标或轻度去饱和暗化区分。
  - **方案 B（批量重制残卷底色）**：按暗墨灰（非纯黑）或旧纸残色重绘 46 张残卷图标与母模并同步 CDN。
  - **方案 C（维持现行资产）**：仅维持现有图标与名称/分类区分。
- **裁定批注**：`[待裁定]`

### `[FB-PEND-020]` 建议：宗门界面优化

- **帖子信息**：`postId = f6a3fccf-fe79-4af1-aed2-69d08ccf35d4` · 板块：`bug`（当前 `status = open`）· 作者：`孙悟色`（`player_id = f1ed6711-3697-47d8-a710-9550397b441c`，境界 Lv.27）· 发布时间：`2026-12-19 07:53:48 UTC+8`（`2026-12-18T23:53:48.141647+00:00`）
- **玩家反馈原文**：
  - 标题：`建议：宗门界面优化`
  - 正文：6 项建议（成员列表对标榜单含头像/境界/入门时间/属性名片；私信与便捷复制名字加好友；宗门管理移至上方分页签防误触；入宗后仍可浏览其他宗门；宗门设施明细与远程投料升级；每个设施增加成员贡献名单）+ 追评（`2026-12-19 11:38:36 UTC+8`）：`另外，设施升级，建议增加<一键提交>按钮，每次输入数字太繁琐了。`
- **线上存档与代码取证**：
  - 玩家为宗门「东大」（前缀 `[唐]`）宗主（`role = 0`）。
  - 关联代码：`frontend/src/components/ZongmenPage.tsx`、`src/Server/Clean/NodeBuildingRegistry.cs`；多项诉求与既有待裁定条目 `FB-PEND-004`、`FB-PEND-018` 重叠，且「每个设施增加贡献名单」涉及新增数据库持久化表结构与迁移脚本（`PostgresSchema.Version` 递增）。
- **待裁定分歧**：
  - **方案 A（分阶段排期）**：优先落地纯前端低风险项（管理分页签、成员名片与复制名字），远程建筑管理/一键填满与 `FB-PEND-004`/`FB-PEND-018` 合并裁定，设施贡献名单另行评估 Schema 与性能成本。
  - **方案 B（全量立项）**：作为宗门系统 2.0 整体排期。
  - **方案 C（维持现行范围）**：暂不扩展跨成员贡献账本与远程建筑管理。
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

# 前端公共组件与统一模板速查手册

- 高清物品、装备与功法图集：继续用 `ItemIcon` / `ItemTile`；自定义图片用 `frontend/src/game/itemIcons.ts` 返回的完整地址作为 `<img src>`，保留片段。裁切见 `frontend/src/styles/item-atlas.css`，容灾见 `frontend/src/game/cdnAssets.ts`。

> **开发规范要求**：
> 1. 进行任何前端开发前，**必须先查阅本手册**，核对是否存在适用的公共组件或统一模板，避免重复造轮子或各写一套样式。
> 2. 凡是将某类 UI/交互收拢为统一模板，**必须同步登记至本手册**。
> 3. 本手册**不记录具体 CSS 样式实现代码**，仅作为**快速索引与场景查找表**；具体用法、参数和样式直接查阅所列路径。
> 4. **高布局空间利用率与横竖屏兼顾**：多档位选择优先使用 `FloatingPopover` Portal 紧凑下拉框（避免大卡片网格平铺占屏）；资金/门槛/速率等状态指标一律采用「极简短标签 + 小图标（`ItemIcon`/`Icon`）+ `UnitNumber` 紧凑数值」单行微型芯片，机制长句收进 `FloatingTooltip` 或说明弹窗；所有布局必须同步兼顾桌面横屏与移动竖屏（`≤960px` / `≤720px`）紧凑折行。

斗地主对弈与牌桌：同道「对弈」独立子页（`DouDiZhuPage`）采用单卡高密度匹配面板——顶栏集成八阶品级下拉框（`.ddz-tier-select`，基于 `FloatingPopover` Portal 展现凡~帝八品品质色、底注与实时匹配人数）与「玩法」规则入口，下方单行紧凑排布「底注 / 验资 / 可用」微型指标芯片（`.ddz-stat-pill`：`ItemIcon` + `UnitNumber`，悬停「验资」展示十倍底注托管 `FloatingTooltip`）及匹配操作按钮；真实牌局使用 `frontend/src/components/doudizhu/DouDiZhuTable.tsx`；固定坐标扑克牌图案与编号边界为 `doudizhuArt.ts`，手牌槽位布局为 `doudizhuLayout.ts`，表现动画为 `doudizhuMotion.ts`，样式为同目录 `doudizhu.css`。角色复用 `CharacterAvatar`，灵石复用显式携带 `itemId` 的 `ItemIcon` / `UnitNumber`，角色互动菜单复用 `FloatingPopover`，玩法窗口复用 `Modal`。

离线对弈试玩（非正式组件）：预览桌面三栏、移动竖屏和牌桌最大化时复用 [shell.html](../../tools/minigames/shell.html)、[shell.mjs](../../tools/minigames/shell.mjs)、[shell.css](../../tools/minigames/shell.css)；逐张发牌、落点、飞行和结算等可取消的当局表现复用 [motion.mjs](../../tools/minigames/motion.mjs)。[build.mjs](../../tools/minigames/build.mjs) 将其和玩法打包进独立单页。交付与范围见 [对弈小游戏离线试玩](../tasks/TASK-20261128-03-对弈小游戏离线试玩.md)。

---

竞技场、历史战斗与名片模拟切磋共用战斗画面和实时文字日志：[BattleViewer](../../frontend/src/arena/BattleViewer.tsx)、[时间轴](../../frontend/src/arena/battleViewerTimeline.ts)、[观战特效](../../frontend/src/arena/battleViewerFx.ts)、[样式](../../frontend/src/arena/battleViewer.css)。聊天与榜单展示冠军使用 [ArenaTitle](../../frontend/src/arena/ArenaTitle.tsx)。

报名预览与本人历史参赛卡共用 [ArenaProfileButton](../../frontend/src/arena/ArenaProfile.tsx)、[角色卡样式](../../frontend/src/arena/ArenaProfile.css) 和 [PNG 导出](../../frontend/src/arena/ArenaProfileImage.ts)。赛事晋级图与瑞士积分使用 [ArenaDraw](../../frontend/src/arena/ArenaDraw.tsx) 和 [签表布局](../../frontend/src/arena/arenaBracket.ts)。
战斗详情与独立观战的血蓝条、护盾、状态方块与行动条轨道统一用 [ArenaResource、ArenaShieldSquare、ArenaBuffSquare、ArenaActionTrack](../../frontend/src/components/CombatArena.tsx)；战斗日志分段与状态详情用 [RichContentSegmentView、BuffReference、useResolvedBuffCard](../../frontend/src/components/EntityReference.tsx)。

## 1. 悬浮提示、信息卡片与浮层菜单 (Hover / Click Floating Popovers)

### 拍卖行

- 商会与玩家竞价、玩家上架共用 [AuctionModal](../../frontend/src/components/AuctionModal.tsx) 的独立大弹窗和 [auction.css](../../frontend/src/styles/auction.css)。上架像强化页一样使用 [ItemUseSlot + ItemGridPicker](../../frontend/src/components/ItemGridPicker.tsx) 单槽按变体选物，数量复用 `QuantitySelector`。竞价复用 [坊市价格档位](../../frontend/src/game/marketPricing.ts) 与 `market-order-price-stepper`，按整包总价调档。

### 自选觉醒石特质选择界面 (`AwakeningChoiceDialog`)

- **适用场景**：背包点击 `item.awakening-stone-choice` 后打开独立选择弹窗。复用权威特质目录，与配置特质共用 [TraitFilters](../../frontend/src/components/TraitFilters.tsx) 和 [trait-config.css](../../frontend/src/styles/trait-config.css) 的名称/效果搜索、主副标签与重置，另可按觉醒状态筛选、单项选择和批量数量选择，批次内所有石头注入同一特质。
- **组件源码**：`frontend/src/components/AwakeningChoiceDialog.tsx`
- **复用约束**：结果沿用 `AwakeningSettlementButton`、`AwakenResultModal` 和现有觉醒幂等查询链，不在组件内直接修改玩家状态。

- 可关闭的操作提醒：`showFloatingHint(category, content, anchor?, tone?)` / `FloatingHint`（`frontend/src/components/FloatingHint.tsx`、`frontend/src/styles.css`）。仅在玩家编辑时使用，按冲突、警告、说明（`danger` / `warning` / `info`）择一展示；用稳定槽位或条件行锚定箭头，未指定目标才在底部展示。仅按钮接收点击。关闭仅本次，“不再提示”按类别在当前浏览器记忆，可在设置 → 引导恢复。规则见 `frontend/src/game/operationHints.ts`，接入示例见 `SkillHints.tsx`、`QueueHints.ts`、`LoadoutHints.tsx`、`CombatTriggerEditor.tsx`。

- **适用场景**：
  - 极简单行/短文文字悬浮提示，移走即消，点击穿透底层（0 阻碍） -> `FloatingTooltip`
  - **行内机制名词悬停说明 (Term Hint)**：面板设置行内只保留名词本体（`setting-label` + 虚线下划线 + `cursor: help`；竖排槽组标签使用 `.slot-group-label--hint` 左侧虚线提示），完整机制长句收进悬停 `FloatingInfoCard`（`FloatingPopover` + `interactive=false`，`size="small"`）或 `FloatingTooltip`；用于消灭「说明文本在窄栏折行、把双栏整体撑高导致对侧内容被裁切」的版面问题。首发落地于强化页「保护材料」「起护等级」（`EnhancementPage.TermHint`，`.enhancement-term`），并落地于开天门弹窗底部「逆天改命次数」展示（`HeavenGateModal`，`.hg-reroll-count-hint`，Hover 展示当前改命次数对应的期望总点数与成长机制）、战斗装配/模拟器双组消耗品槽标签（「消耗药品」「通用物品」）与配装「使用配装 / 物品使用」全栏域覆盖说明。
  - 标准法宝、装备、物品、功法、属性说明卡片（含品质色、境界徽章、属性键值网格、词条、副卡片组合） -> `FloatingInfoCard` / `FloatingPopover`
  - 非战斗消耗品栏的基础与增效数值对照：[`ItemUseSlot`](../../frontend/src/components/ItemGridPicker.tsx) 向 [`ItemTooltipTarget`](../../frontend/src/components/ItemDisplay.tsx) 传入 `sustainedPoints`，主卡与副卡共用。
  - 金丹装备专属与通用词条使用 `ItemDisplay.tsx` 的 `createEquipmentBonusAsideCard`；内视与战斗模拟器按各自穿戴交换属性顺位、预览加成使用 `frontend/src/components/EquipmentStatOrderEditor.tsx` 与 `frontend/src/styles/equipment-stat-order.css`，共用 `frontend/src/components/EquipmentRank.tsx` 徽记和 `frontend/src/game/equipmentStatOrder.ts` 数值格式。
  - **装备/道具属性加成修仙色系统一收拢**：装备与道具悬浮卡片中的属性加成条目统一收拢为 `PillBonusLabel`，通过 `STAT_TONE_MAP` 字典与内视属性面板（`InsightPage`）中的修仙色彩（`PillTone`）完全对齐（赤红物攻、靛紫法攻、翡翠绿气血、灵气青灵力、青铜护甲、紫罗兰抗性、天蓝命中、水绿闪避、道金暴击、玄岩灰免暴韧性、琥珀橙破招、银白化解等），避免原先因 `+` 加号统归为粉红色产生的歧义与误导。
  - **攻击间隔规则收拢**：修仙规则中装备不具备“攻击间隔”属性，服务端配表映射与前端悬浮展示已彻底移除。
  - **通用独立数量副气泡联动**：传入 `quantity={amount}` 属性，自动在主卡片旁附加独立的数量副气泡（标题为「数量」，内容为中文四位分段「具体数值」）。
  - **通用属性数值加成独立副气泡窗口 (Bonus Aside Cards)**：支持通过 `createBonusAsideCard`（入参 `id`, `mark`, `title`, `subtitle`, `tone`, `items: BonusAsideItem[]`）与 `BonusAsideList` 列表渲染组件，将**装备攻防与百分比加成（`createEquipmentBonusAsideCard`）**、**内功心法常驻增益与修为获取（`createInternalAbilityBonusAsideCard`）**、**丹药加成（修炼、采集、炼丹、药效时长）**以及**实时 Buff/Debuff（`createBuffAsideCard`）**彻底从主卡片中解耦抽离，作为独立的副气泡并排展示。每一行严格对齐装备属性经典规范：**[极简二值小图标 StatGlyph] + [圆角药丸属性名胶囊 capsule-label] + [专属下划线加成数值 underlined-value（固定数值或百分比均等宽粗体高亮右对齐）]**，全游戏视觉规范严整同构。
  - **功法书与招式残卷参悟副气泡联动 + 双形态「变招」独立技能副窗**：针对 `item.tome.*` 与 `item.fragment.*`（或 `manual`/`manualFragment` 类别），自动检索全局战技配置，通过 `describeAbility(ability, 1)` 生成 `[秘籍参悟]` / `[残卷参悟]` 副卡片（色调 `qi`），挂载于悬浮主卡片旁联动展示（`resolveManualAsideCard`）。功法悬浮详情统一结构：主描述 = 配表 `description` 招式描述 + 效果句（目标/伤害构成/五行伤害类别，如「对单个目标造成 60%术法攻击 +10.5 木属性术法伤害」，构成单元经 `[[ ]]` 标记由 `ValueText` 渲染为整组胶囊），词条行仅保留等级、冷却、吟唱、灵力消耗四项基础信息；涉及 Buff 的详细属性加成与规则统一由并排的独立 Buff 副窗承载。双形态技能（含 `yixingMorphName`，如《斩玉》→《踏云》）通过 `describeMorphAbility` 与 `createAbilityMorphAsideCard` 弹出右上角标 `[变招]`、与主功法卡完全同构的第二独立技能副窗（`tone: 'qi'`），并伴随关联状态完整独立窗。全游戏所有技能入口（功法槽、已学列表、选择器、图鉴、妖兽功法瓦片、名片技能瓦片、战报日志引用）一律挂载 `resolveAbilityAsideCards`。
  - **特质条目与全实体独立 Buff 悬浮副窗统一收拢 (`createStandaloneBuffAsideCard` / `resolveTraitAsideCards` / `resolveItemTooltipAsideCards`)**：全游戏凡涉及战内 Buff、状态赋予或触发效果的实体（功法技能、特质长条 `TraitBarItem`、万象图鉴、装备与消耗品、实时 Buff 方块等），一律通过结构统一的独立副卡片呈现：标题直接显示纯状态名（不加 `战内增益·`/`状态·` 前缀），右上角标统一为 `[增益]` / `[减益]` / `[状态]`，头部 `subtitle` 统一标明持续时间（`持续 X 秒` 或 `持续 X 秒 · 叠层刷新`）或机制触发条件（如 `战内常驻` / `受击叠层 · 跨波清除`），条目采用 `BonusAsideList` 对齐 `[StatGlyph] + [capsule-label] + [underlined-value]`。
  - **双极与擎天状态**：双极的单一方向状态用 [`resolveAbilityAsideCards`](../../frontend/src/components/EffectTooltip.tsx)，擎天的受击／普攻两阶段用 [`resolveTraitAsideCards`](../../frontend/src/components/TraitBarItem.tsx)，战报状态引用复用同一组副卡。
  - **内视与战斗详情的实时属性**：统一使用 [`CombatAttributePanel`](../../frontend/src/components/CombatAttributePanel.tsx) 展示有效面板，战内与跨波状态经 [`playerDisplayBuffs`](../../frontend/src/game/buffChannels.ts) 合并。
  - **内功心法六维资质雷达图统一收拢 (`RootAspectRadarChart`)**：内功心法的六维（体魄/经脉/力道/根骨/身法/神识）资质加成与经验重分配彻底告别生硬文本，统一收拢为纯 SVG 矢量雷达图（`RootAspectRadarChart`），展示金虚线 100% 基准环、灵光青动态多边形、中心点与环周百分比数值（随心法等级动态放大，超常特化青蓝高亮、削减暗淡、绝弃危红），并在气泡、Aside 副卡与图鉴中无缝挂载。
  - **通用技能与技艺升级进度附属副气泡窗口 (Progress Aside Card)**：支持通过 `createProgressAsideCard` 与 `createAbilityProgressAsideCard`，在功法技能瓦片（斗法槽位、已学功法目录、选择器网格、内视面板）及左侧技艺栏二级菜单（炼丹/炼器/符箓/阵法/强化）hover 时，并排挂载独立的「升级进度」副气泡窗口。主卡片保持精简的效果叙述与当前加成属性（彻底剥离主悬浮信息内杂糅的经验数字），副卡片统一展示徽记（`[参悟]` / `[技艺]`）、当前等级与百分比副标、格式化经验差额（`当前进度：current / max`，满级显`已达最高等级`）以及带有前缘高光光斑与修仙五行色彩的渐变进度条（`.daohua-floating-aside-progress`）。
  - **通用描述/说明独立副气泡窗口 (Description Aside Card)**：支持通过 `createDescriptionAsideCard`（入参 `id`, `mark`, `title`, `subtitle`, `description`, `lines`, `tone`），在主卡片旁并排挂载独立的机制/规则说明信息窗。样式类为 `.daohua-floating-aside-desc`，文本支持纯文本与 `ValueText` 自动高亮，并维持紧凑优雅的微光卡片排版。首发场景落地于**内功心法六维资质倾向说明**（`createInternalRootExpAsideCard` / `resolveAbilityAsideCards`）：在功法神通面板装配槽与已学列表、功法网格待选列表、主界面战斗面板槽位、战斗属性面板、万象图鉴及储物袋/坊市秘籍残卷等全链路，挂载徽记为「倾向」、标题为「六维倾向说明」的灵气青修仙副气泡，清晰提示战斗时获取的六维经验会按照内功标注的六维百分比去增幅入账。
  - **可交易物品与装备「市场价格」坊市行情副气泡联动**：针对所有可交易标的（`item.isTradable` 物品或装备类标的），自动通过 `resolveMarketStatsAsideCard` 命中 `gameStore.marketStats` 缓存（按 `itemId|强化等级` 索引），渲染「市场价格」副卡（金色调 `gold`、右上角标「坊市」）。**顶部 Header 右侧直接高亮呈现公允市场参考价**（`formatNumber(..., { showDecimals: false })` 通用中文万/亿单位 + 修仙金光微芒高亮，如 `参考价 1.65万 灵石`；无成交记录时自动优雅标示 `保底价 5 灵石`；彻底消除主卡片已有的冗余物品名重复展示）。内部全面采用修仙微光胶囊徽章与数值高亮（`.daohua-market-aside-*`）：展示最低在售价（暖赤橙色调胶囊 `ask` 与单价/总量）、最高收购价（翡翠碧青色调胶囊 `bid` 与单价/总量）、系统回收价格（道金琥珀色调胶囊 `recycle` 与官价保底，装备不可回收清晰反馈）以及成交统计（灵气青色调胶囊 `volume`，徽章「成交」，舒展展示今日/本周成交量）。数据源由 `gameClient` 在线期间以 15s 周期后台静默拉取 `GET /api/v1/market/stats`（小表全量读），悬浮渲染零即时网络开销，页面切后台跳过 tick。
  - **全物品动态来源反查独立副气泡窗口 (Item Sources Aside Card)**：通过 `resolveItemSourcesAsideCard`（源码 `frontend/src/game/itemSources.tsx`）在所有物品悬浮详情中挂载「获取途径」独立副卡片（碧玉色调 `jade`、右上角标「来源」）。内部基于全局 `encounters`（遭遇战怪物掉落）、`actions`（生活技艺配方与天地采集）、`maps`（大世界节点采集/妖兽/追忆地点映射，按当前神识自动过滤未感知隐藏秘境）与静态福袋规则（破损储物袋开启）构建高效倒排索引缓存（单次查询 $O(1)$）：结构化呈现【妖兽掉落】（怪物名、生命层次色彩、掉率、数量区间与出没地点摘要，超过 5 只核心妖兽自动截断折叠；传 `unlimited: true` 返回全量）、【生活技艺】（配方名、技艺门类与等级、单次产出数量及原料清单）、【天地采集】（含采集地点摘要）与【福袋开启】。针对全域流通通用货币（**灵石**、**功德**），特殊归纳为修仙四大核心产出通道（妖兽讨伐普遍掉落、破损储物袋固定与暴击区间、坊市全服流转商贾变现、宗门悬赏历练），彻底消灭全图怪物机械罗列导致的极度垂地溢出痛点。样式类 `.daohua-source-aside-*`（[`floating-popover.css`](../../frontend/src/styles/floating-popover.css)）。
  - **全游戏上下文感知物品交互菜单与独立图鉴（来源/用途）弹窗 (`ItemActionMenuPopover` / `ItemCodexModal`)**：
    - `ItemActionMenuPopover`（源码 [`frontend/src/components/ItemActionMenu.tsx`](../../frontend/src/components/ItemActionMenu.tsx)）统一收拢全游戏所有物品展示位的点击交互菜单，函数式惰性构建菜单内容（80+ 格密集列表零额外开销），按所处场景动态拼装前置/后置动作，且**全场景恒定包含「图鉴」入口**（背包附加使用/交易/回收/丢弃、坊市网格与强化行前置「查看盘口」、商店前置「购买」、图鉴页材料/技艺成品与全游戏只读 `ItemTooltipTarget`/`ItemReference`/`ItemDropReference`/`ActionDetailItem` 统一默认提供「图鉴」「去坊市交易」「分享到聊天」；装备穿戴槽保留左键换装选择器并经 `trigger="contextmenu"` 右键呼出菜单；强左键操作位传 `disableActionMenu` 防双层 Popover 冲突）。
    - `ItemCodexModal`（源码 [`frontend/src/components/ItemCodexModal.tsx`](../../frontend/src/components/ItemCodexModal.tsx)，样式 [`item-codex-modal.css`](../../frontend/src/styles/item-codex-modal.css)）于 `App.tsx` 顶层唯一挂载，由 `useUiStore.openItemCodex` 驱动，不打断底层页签；左侧竖栏（移动端折为顶部横排标签）切换「来源」（全量无截断获取途径，采集、妖兽掉落与追忆副本附可点击地点胶囊，点击经 `navigateToMapNode` 直达大地图并自动居中聚焦）与「用途」（[`frontend/src/game/itemUsages.ts`](../../frontend/src/game/itemUsages.ts) 动态倒排反推：技艺制造配方按门类归组、节点/宗门建筑材料、装备强化保护白名单、装备分解返材及通用机制说明），所有关联成品/原料/受护装备/储物袋支持悬停详情并点击链式跳转与历史栈返回。
  - **储物袋开启可能产出与掉率主卡片内联展示 (Storage Bag Loot Effects)**：通过 `describeStorageBagEffects`（源码 `frontend/src/game/storageBagLoot.ts` 与 `frontend/src/components/ItemDisplay.tsx`），在所有修仙储物袋/宝箱类手动物品（`item.storage-bag.*`）主卡片效果区域直接平铺全部 5 项物品掉落（如 `灵石 1-1000 100%`、`灵石 1-10000 10%`、`功德 10-20 20%`、`功德 100-300 1%`、`觉醒石 1 0.1%`），支持条目内嵌物品图标展示（已移除冗余的右侧「开启可能获得」副卡片）。
  - **命石传送点刻印/瞬移多槽位弹窗 (`MingshiModal`)**：源码 [`frontend/src/components/MingshiModal.tsx`](../../frontend/src/components/MingshiModal.tsx)，复用 `Modal`、`ItemIcon`、`UnitNumber` 与 `.mingshi-dialog` 样式（`styles.css`）；按 `world.teleportAnchorSlots` 动态渲染全部已开放槽位（当前 1 槽，兼容未来多槽位扩展），支持实时冷却倒计时、战斗禁传告警、免费刻印/覆盖与消耗 1 块瞬息传送，由 `InventoryItemCell` 背包菜单「刻印/传送」唤起。
  - **懒求值与密集长列表滚动性能保障**：`FloatingPopover` 具备 `isOpen` 短路懒计算机制，未展开时完全不执行 `content` 与 `mergedAsideCards` 的解析与 JSX 构建；在密集网格长列表（如坊市 `MarketBrowseGrid`）中，支持滚动抑制（`is-scrolling` 配合 `pointer-events: none`，命令式切换不经过 React 渲染）与视口渲染裁剪（`content-visibility: auto`）。非交互 hover 气泡（tooltip 语义）在**包含锚点的滚动容器**滚动时立即收起（等同原生 `title`）；与锚点无关的面板自滚（如底部日志 append 后自动滚底、侧栏滚动）不会触碰已打开的气泡。click/interactive 浮层滚动跟随则走 rAF 节流重定位，彻底消除滚动期间的逐事件 `getBoundingClientRect` 测量、整卡重渲染、`backdrop-filter` 重绘与高频 Hover 风暴。
  - **多副气泡双列高度均衡自动堆叠 (`balanceAsideColumns`)**：针对道具同时携带数量、战技参悟、内功增益、倾向说明、市场价格等多个副卡片时右侧单列极度垂地（超 780px+）且左侧主卡下方严重空洞的失衡痛点，`FloatingPopover` 实装双列均衡分发——当副卡 $\ge 2$ 时，单行数量卡与坊市价格行情卡语义吸附于左列主卡下方（宽度撐满 300px 舒展对齐），右列承载技能参悟与资质倾向等重型面板，多卡片按估算高度贪心分发，左右高度从 300px:780px 均衡压缩为 500px:550px，彻底消除长条拖尾与溢出风险；副卡 $\le 1$ 时保持经典左右单排；$\le 768\text{px}$ 自适应退化为单列垂直堆叠。
  - **竖屏与高度受限视口自适应等比缩放与滚动兜底**：当悬浮窗携带多副卡片在竖屏（$\le 768\text{px}$）单列纵向堆叠导致总高度超出屏幕时，`computeSafeFloatingPosition` 自动测量未缩放尺寸并解算等比缩放因子 `scale = Math.min(1.0, availableHeight / naturalHeight)`，硬性下限最多缩小到 **50%**（`scale: 0.5`）；视口翻转、对齐与边界 Clamp 均以物理缩放包围盒运算，配合 `transform-origin: top left` 杜绝漂移；极端情况下缩小至 50% 仍超视口时，由浮层整体容器（`.daohua-floating-layer`）无缝衔接 `overflow-y: auto` 滚动兜底，彻底消灭卡片溢出屏幕外的痛点。
  - **移动端触屏长按手势与捕获阶段防误触物理隔离**：全系统凡使用 `FloatingPopover` 体系的 Hover 标的（包括装备/道具/技能/怪物/状态等），触屏端按压 350ms 触发长按弹出悬浮详情卡并伴随轻微灵觉振动（`navigator.vibrate(15)`），手指滑屏（>10px）自动取消；长按松手后，在原生 DOM 捕获阶段（Capture Phase）彻底掐灭随后的模拟 `click` 事件（`stopImmediatePropagation` / `preventDefault`），确保绝对不会误触发装备槽更换、背包使用、购买或技能弹窗等底层子元素的业务点击；纯展示标的（无按钮包裹）在触屏下依旧支持轻触查看。
  - **生态生灵悬浮详情统一收拢 (`MonsterTooltipTarget` / `MonsterInfoCard`)**：大地图地点生灵（`MapMonsterPill`）、附近面板生灵（`NearbyPanel.MonsterCard`）、讨伐生态面板（`CombatEcologyPanel.EcologyMonsterTile`）、万象图鉴妖兽收录（`CodexPage.CodexMonsterEntry`）与日志敌怪引用（`LogFeed.EnemyReference`）全面统一收拢走 `frontend/src/components/MonsterDisplay.tsx`。共享最高规格统一浮层——生命层次品质徽记（普通金/精英紫/领主危红）、境界等阶副标、修仙伤害流派与五行属性描述、出没周期、击杀修为收益、施展功法瓦片行（`MonsterAbilityTile`，与玩家技能格子同构，具备元素/类别丝带、Lv 等级角标、WebP 图标/名称与独立参悟详情浮层）、掉落物图元复合胶囊（`ItemDropReference`，含概率与掉落区间且支持二次悬停查物品）、六维基础战斗属性网格（气血/灵力/双攻/双防，已剔除多余攻击间隔）；彻底消灭生态面板双层 Popover 的体验割裂与多处面板同怪不同展的断层。
  - **角色名片弹窗全局收拢 (`PlayerCardModal`)**：同道队伍成员、全服排行榜条目与地图人物附近修士点击事件统一唤起 `PlayerCardModal`，服务端按需投影白名单（形象、道号、境界牌匾、道行、六维根骨等级与进度、战斗六维与特殊属性、生活技艺等级以及全身装配）；目标玩家可在「设置 → 隐私」关闭非同队配装可见性（本人与当前同队成员恒定全量可见），关闭后非同队访客仍可开启名片查看基础/属性/六维/技艺等级/道行，但服务端裁撤装备/功法/特质/消耗品并下发 `loadoutHidden=true`，弹窗在「装配」子页展示隐私受限提示。弹窗于顶层唯一挂载。战斗消耗品复用 `ItemTile` / `ItemTooltipTarget` 只读展示已装配的物品，不展示可用数量或离线储备。
  - **道行构成悬浮窗 (`ValuationHoverTarget` / `ValuationDisplay`)**：全游戏凡展示「道行」之处（名片弹窗 `PlayerCardModal`、附近修士卡片 `NearbyPanel`、同道队伍成员与大厅散人卡片 `SocialPage`、全服排行榜 `LeaderboardPage` 等），统一挂载该组件。Hover 时弹出浮层，展示总道行及「境界根基」、「战斗装备」、「携带功法」、「携带特质」四项构成明细（保留对旧三分项数据的兜底展示）；源码 `frontend/src/components/ValuationDisplay.tsx`。
  - 点击/右键呼出的悬浮操作菜单、处置选项列表 -> `FloatingPopover`（菜单容器）、`FloatingMenuItem`、`FloatingMenuGroup`、`FloatingMenuDivider`
  - **右下角全局浮动气泡（自动 2.6s 消失）**：命令回执 `message` 是唯一服务端下发管道——成功文案按命令差异化（`EcsPlayerRuntimeAdapter.SuccessNotice`），高频或界面已自证的命令回空串静默；发送即知结果的操作（坊市挂单/撤单）在调用点就地 `setNotice` 即时提示。同文案重复提示经 `noticeSeq` 重置计时并重播入场动画 -> `Notice`（App.tsx）+ `.notice`（styles.css）
- **组件源码**：[`frontend/src/components/FloatingPopover.tsx`](../../frontend/src/components/FloatingPopover.tsx)
- **样式文件**：[`frontend/src/styles/floating-popover.css`](../../frontend/src/styles/floating-popover.css)
- **专项设计规范**：[`floating-popover.md`](./floating-popover.md)

---

## 2. 复合修仙标签与胶囊 (Pill Stat & Bonus Labels)

- **适用场景**：
  - **复合数值展示**（暗墨卡片底、图标、胶囊包裹名称、专属下划线高亮数值、可选内联经验进度文本与底边进度条、可选集成 Hover Tooltip；内视六维与角色名片六维叠加根基增幅时统一以 `{原始点数} (+{根基加成})` 呈现，根基常驻凝练面板 `.insight-genji-card` 内嵌于内视「六维」页签顶部） -> `PillStatLabel`
  - **属性加成/词缀标签**（无外边框轻量流式、胶囊名、专属色调下划线值、可选集成 Tooltip） -> `PillBonusLabel`
  - **建筑效果加成公式行**：图鉴「建造」悬浮卡内的建筑加成一律走 `PillBonusLabel`（`icon` 传 `StatGlyph` 属性小图标），并在其后追加「每级 +X%」成长小字；数据来源为 `frontend/src/game/buildingCalculations.ts` 的 `getBuildingBonusFormulas`（全量描述表 `BUILDING_BONUS_DESCRIPTORS` 驱动，新增修饰项字段只需在该表登记），样式类 `.codex-building-bonus-row` / `.codex-building-bonus-growth`（[`codex.css`](../../frontend/src/styles/codex.css)）。禁止在组件内手写字段 if 链拼加成文本。
  - 支持修仙色调 (`PillTone`)：`gold`, `jade`, `qi`, `purple`, `amber`, `crimson`, `emerald`, `cyan`, `violet`, `indigo`, `teal`, `bronze`, `silver`, `slate`, `sky`, `muted`, `default`
- **组件源码**：[`frontend/src/components/PillLabel.tsx`](../../frontend/src/components/PillLabel.tsx)
- **样式文件**：[`frontend/src/styles.css`](../../frontend/src/styles.css) (搜索 `.compound-stat-label`, `.compound-bonus-label`, `.pill-tone--*`)

---

## 3. 境界徽章与境界阶段牌匾 (Realm Badge)

- **适用场景**：
  - 角色/敌方境界标准牌匾展示（包含大境界牌匾框、境界阶段棱形徽章框【武/玄/天/初/中/后/极】、小境界灵气胶囊框，自带 Hover 弹出大境界与属性详情浮层） -> `RealmBadge`
- **组件源码**：[`frontend/src/components/RealmBadge.tsx`](../../frontend/src/components/RealmBadge.tsx)
  - **队伍角色卡惩罚角标 (`.party-malus-badge`)**：同道队伍成员卡片（`party-slot-card`）右上角展示触发队伍等级惩罚（MWI Level Malus）的醒目危红标签（如 `罚 -90%`），集成 `FloatingTooltip`（`tone="danger"`）展示具体说明；有队长踢人按钮时自动向左避让 24px。
- **样式文件**：[`frontend/src/styles.css`](../../frontend/src/styles.css) (搜索 `.insight-realm-*`)

---

## 4. 数值文本高亮与词条解析 (Value Highlighting & Diff)

- **适用场景**：
  - 战报日志、效果描述文本中自动识别正负数、百分比、数值单位，并自动包裹为修仙五行色彩的高亮小胶囊 -> `ValueText`
- **组件源码**：[`frontend/src/components/ValueText.tsx`](../../frontend/src/components/ValueText.tsx)
  - **特质悬浮卡**：[`TraitInfoCard`](../../frontend/src/components/TraitBarItem.tsx) 用 `ValueText` 展示当前等级的机制数值和百分比。
- **样式文件**：[`frontend/src/styles.css`](../../frontend/src/styles.css) (搜索 `.value-capsule`, `.value-capsule--*`)

---

## 4.1 主导航结构（桌面侧边栏 & 竖屏底部两级导航）

- **分级展示**：双端入口、按钮、设置 → 引导中的显示全部功能和帮助跳转共用 [featureGuide.ts](../../frontend/src/game/featureGuide.ts) 规则，主入口见 [App.tsx](../../frontend/src/App.tsx)。具体境界与展示范围见总纲 §22.8。

- **桌面端（横屏）左侧栏 (`Sidebar`)**：一级导航与可折叠二级分组（`.nav-group` + `.nav-sub-menu`）并行——直达入口（内视/历练/地图/详情）、折叠分组（坊市[坊市/商店]、技艺[炼丹/炼器/符箓/阵法/秘法]、同道[队伍/对弈/宗门/攻略/邀请]、其他[图鉴/数值表/签到/排行榜/更新日志/帮助]），底部 `.sidebar-footer` 吸底保留「记录 / 设置」。「坊市」与「其他」折叠状态常驻 `useUiStore`（`marketNavExpanded`、`otherNavExpanded`），展开切换与子项渲染共用可折叠分组样式。
- **竖屏底部导航与全局聊天**：`BottomNav` 按可见范围排列最多 7 个一级分组；主按钮直达各组本地记忆子页，独立展开按钮打开纵向悬浮列表，列表选择后切换并自动收起，不再常驻二级栏。快捷页签与技艺模式保存在本地。`MobileChatBubble` 作为全局浮动通讯入口展示未读数，点击打开约 80dvh 的抽屉并复用完整 `GameLogPanel`（含综合、世界、附近、系统、战斗、好友、宗门、队伍），关闭回到原页面；未读仍由 `logUnreadStore` 的面板可见语义清除。
- **分组真源**：`frontend/src/mobileNav.ts`（`MOBILE_NAV_GROUPS` / `MOBILE_NAV_GROUP_DEFS` / `GROUP_OF_TAB` / `TAB_ICON`）。新增页签必须同时登记 `GROUP_OF_TAB`，否则 `satisfies Record<TabId, …>` 编译失败——这是竖屏可达性的编译期兜底。
- **组件**：`BottomNav`（`frontend/src/App.tsx`）负责渲染与点击编排，`CraftingModeTabs` 与 `SocialSubTabs` 分别承载技艺与同道通用二级子行；点击语义与落点记忆规则见 [总纲 §13.1.2](../../docs/design/总纲/13-前端UI设计系统与修仙交互规范.md)。
- **顶栏右上角工具收拢菜单 (`TopbarActionsMenu`)**：顶栏右上角唯一常驻方向指示开关（横屏默认指左、竖屏默认指下，展开后反向旋转 180°），横竖屏初始均收起；点击后横屏向左横向展开、竖屏/窄屏（`orientation: portrait` / `≤960px`）向下纵向展开修仙浮动托盘，全量呈现体力胶囊、社区外链（QQ 群 / GitHub / APK）、仙门传书邮件与太极深浅色主题切换开关；收起态自动将邮件红点上提至展开开关角标，点击外部、按 `Esc` 或唤起邮件弹窗时自动收起。源码 [`frontend/src/components/TopbarActionsMenu.tsx`](../../frontend/src/components/TopbarActionsMenu.tsx)，样式 `.topbar-actions` / `.topbar-actions-toggle` / `.topbar-actions-drawer`（[`styles.css`](../../frontend/src/styles.css) 与 [`theme.css`](../../frontend/src/styles/theme.css)）。
- **样式类名**：`.bottom-nav`, `.bottom-nav-row`, `.bottom-glyph`, `.bottom-glyph-badge`, `.bottom-sub-nav`, `.bottom-sub-nav--social`, `.bottom-sub-tabs`, `.bottom-sub-tabs--social`, `.bottom-sub-tab-btn`, `.bottom-sub-tab-glyph`, `.bottom-sub-tab-text`, `.bottom-sub-tab-badge`
- **样式文件**：[`frontend/src/styles.css`](../../frontend/src/styles.css) (搜索 `.bottom-nav`)，浅色主题接管见 [`frontend/src/styles/theme.css`](../../frontend/src/styles/theme.css)

---

## 5. 面板二级导航与子选项卡 (Panel Sub-Tabs Navigation)

- 「其他 / 更多 → 数值表」：战斗公式、等级经验与基准属性查询复用 `.insight-sub-tabs`，见 `frontend/src/components/NumbersPage.tsx`、`frontend/src/styles/numbers.css`。

- **特质配置**：内视、配装和模拟器统一使用 [`TraitConfigButton`](../../frontend/src/components/TraitConfigButton.tsx) 打开独立弹窗，搜索与筛选特质、预览装配及加成，保存时一次提交完整选择；样式见 [`trait-config.css`](../../frontend/src/styles/trait-config.css)。
- **配装预设与行动选择**：[`LoadoutPresetPanel.tsx`](../../frontend/src/components/LoadoutPresetPanel.tsx) 沿用战场装配分组、实体瓦片、功法／物品网格；个人行动及队伍本人就绪使用 [`ActionLoadoutSelect.tsx`](../../frontend/src/components/ActionLoadoutSelect.tsx)，配装耗材栏域和队伍表单复用 [`DropdownSelect.tsx`](../../frontend/src/components/DropdownSelect.tsx)。

- **适用场景**：
  - 面板主分类下的二级切换栏（如内视根基下的「六维」与「基础」切换，采用紧凑暗墨胶囊按键与金色微光高亮）。
  - **坊市多级分类子导航与多维筛选体系 (`MarketBrowseGrid`)**：一级主 Tab 为（全部/材料/装备/消耗品/功法）。材料保留 `.insight-sub-tabs` 二级子分类（灵材/矿石/异材/精材），并叠加稀有度筛选。全部品类共用 `.filter-bar` 多维筛选栏：桌面横屏下每个维度为「任意 + 互斥选项」单选 Toggle（`.option-toggle-group` + `OptionToggle` 公共组件，首项「任意」表示该维不过滤），维度间 AND 联合；**竖屏或窄屏模式（`(orientation: portrait), (max-width: 960px)`）下通过 `FilterDimension` 自动将一级品类、材料子分类及全部筛选维度收拢为紧凑原生下拉框（`.filter-grade-field` + `.filter-grade-select`）**，并与「搜索框 + 角标模式切换」单行工具栏（`.market-browse.is-compact`）协同释放物品网格纵向空间；品阶为跨品类全局原生下拉（`.filter-grade-select`，`0` 表示任意，1~8 阶对应品质档）。装备维度为类型（物理/法术/防御）与部位（六部位 + 工具），选中「工具」时类型下拉/Toggle 自动置灰禁用并在过滤中忽略类型维度；消耗品维度为战斗药品/战斗通用/技艺；功法维度为门类/伤害大类/载体形式。筛选状态常驻 `useMarketStore`。
  - **坊市标的网格角标模式两态切换 Toggle (`MarketBrowseGrid.amountMode`)**：一级分类芯片最右侧设立修仙胶囊 Toggle 开关（`.market-amount-toggle` + `.market-amount-toggle-option`），支持在「持有」（背包自身拥有）与「在售」（全服活动挂单在售总量）两态间点击即时翻转；状态常驻 `useMarketStore.amountDisplayMode`；在售模式下角标文字与边框赋予道金色微光高亮（`.is-onsale-mode`），悬浮窗始终保持背包真实持有量不变。
  - **坊市云游散修传音议价卡片与 5 秒持续进度交割条 (`MarketOwnOrders`)**：落后新手冷清订单附带 `npcOffer` 时在订单行展示呼吸红点触发胶囊（`.market-npc-trigger` + `.market-npc-dot`）并联动桌面侧边栏/移动底栏坊市入口与「我的订单」Tab 角标（`.market-tab-badge`）；展开卡片（`.market-npc-panel`）以微型指标芯片（`ItemIcon` + `UnitNumber`）展示原价/实价/数量/补差或扣税净得，点击【按此价成交】后切换 5 秒平滑进度条（`.market-npc-progress`）并在到点自动完成交割。独立样式文件 [`frontend/src/styles/market-npc-offer.css`](../../frontend/src/styles/market-npc-offer.css)（含暗/浅双主题与竖屏适配）。
  - **万象图鉴多维筛选导航 (`CodexPage`)**：一级主分类（材料/技艺/建造/功法/妖兽/特质，材料居首）下挂同款 `.filter-bar` + `OptionToggle` 筛选栏，取代旧的独立子 Tab 条——每个主分类各自成组：材料（灵材/矿石/异材/精材，取配表 `subCategory`）、技艺（炼丹/炼器/阵法/符箓，取配表 `technique`）、建造（生产/战斗，取配表 `group`）、功法（门类 + 伤害大类）、妖兽（妖兽/精英/妖王，取配表 `rank`）、特质（凡品 ~ 天品），另叠等阶下拉与收录状态（全部/已收录/未收录）。**Toggle 选项支持 `count` 角标**展示该选项的「已收录/总数」，与一级页签及总进度胶囊同口径；筛选状态按主分类分别常驻 `useUiStore.codexFilters`。分类纯函数收拢在 `frontend/src/game/codexFilters.ts`。
  - **队伍复活时机策略设置行 (`SocialPage.RespawnPolicyField`)**：同道队伍头部档案摘要下方的一行本人设置——`OptionToggle` 三选一（直接复活 / 全员就绪 / 指定队友存活），选「指定队友存活」时联动展开 `DropdownSelect` 选取队友（排除自己）。这是**成员本人设置**，不受 `isLeader` 限制；无队友时不呈现第三项。当前值取本人 settings 分段（`gameStore.respawnPolicy` / `respawnTargetPlayerId`），改动经 `respawn.policy` 命令下发。样式类 `.party-respawn-row` / `.party-respawn-label` / `.party-respawn-target`（[`styles.css`](../../frontend/src/styles.css)）。
- **样式类名**：通用 `.filter-bar`, `.filter-label`, `.filter-grade-field`, `.filter-grade-select`, `.option-toggle-group`, `.option-toggle-btn`, `.option-toggle-count`；面板专用 `.insight-sub-tabs`, `.insight-sub-tab-btn`, `.market-sub-tabs`, `.codex-filter-bar`, `.market-category-bar`, `.market-amount-toggle`, `.market-amount-toggle-option`
- **样式文件**：[`frontend/src/styles.css`](../../frontend/src/styles.css) (搜索 `.insight-sub-tabs`)

---

## 6. 物品方块与图元展示 (Item Tile & Display)

- **强制规则**：物品、装备、材料、消耗品、功法技能的一切展示位必须使用图标组件（整块瓦片 `ItemTile`、行内 `ItemIcon`、文本行/复合胶囊 `ItemReference`），禁止仅用纯文本名称罗列。
- **适用场景**：
  - 行囊、交易、装备槽位中的单个物品方块（包含品质光晕色调与边框、数量角标、内置 Hover 悬浮信息） -> `ItemTile`, `ItemTooltipTarget`
  - **邮件附件与礼包兑换所获奖励紧凑横向卡**：左侧 `46px` 缩略瓦片复用 `ItemTooltipTarget` + `ItemTile`（锚点类 `.mail-attachment-anchor` / `.redeem-reward-anchor` 已登记进 `frontend/src/styles/selection-grid.css` 的共享 `:is()` 组，强制显式透传 `itemId` 与 `enhancementLevel`），右侧展示单行名称与 `×数量`（源码见 `MailModal.tsx` 与 `SettingsPage.tsx`）。
  - **左上品类丝带统一走 `resolveItemSubCategory`**：装备取穿戴槽位（武器/头部/衣服/下装/鞋履/饰品），其余取配表二级 `subCategory`（药材/矿石/丹药/秘籍/残卷/补给耗材等），功法书按 `item.tome./item.fragment.` 前缀兜底区分全本与残卷；所有展示位（背包、装备栏、选择器、坊市、悬浮详情）共享同一解析口径，装备栏不再叠加独立槽位角标。
  - **仅持有 itemId + 数量的行内场景**（账本物品得失、斗法暂存区、日志引用等）：统一渲染复合胶囊（行内小图标 + 名称胶囊 + `×数量` 下划线值 + 悬浮详情卡片） -> `ItemReference`（`amount` 提供时渲染 `item-reference-compound` 复合胶囊；`valueContent` 可覆写值区内容）
  - **消耗/产出条目（持有·需求对照）**：行动详情与强化预览的「物品 ×需求 / 持有/需求」行内条目统一用 `ActionDetailItem`（ItemDisplay 导出）；`current` 提供时显示 `持有 / 需求` 并在不足时以 `is-insufficient` 警示，缺省仅显示 `×需求`。
  - **怪物掉落条目（概率 + 数量区间）**：怪物悬浮/详情卡的掉落明细——同款复合胶囊，`×数量` 值区展示掉落区间（min=max 显示单值否则 `min-max`）+ 胶囊尾部 `（概率%）` dim 小字，对应「先按 dropChance 判定再抽数量区间」语义 -> `ItemDropReference`（薄封装 `ItemReference`，概率样式见 `expedition.css` `.world-monster-drop-chance`）
  - **制造配方中型长方形瓦片 (`.action-card--crafting`)**：技艺面板（炼丹、炼器、符箓、阵法）与历练生活行动配方展示为中型长方形瓦片（高度 58px / 移动端 50px）。左侧设立 44px×44px（移动端 38px）中型物品图标槽（`.action-card-thumb`，内置 48px WebP 物品图片，`pixelated` 硬边最近邻渲染，带品质外边框与技艺图标/法印首字兜底），右侧垂直居中展示配方名称（`.action-card-content` + `.action-card-name`），右上角遵循统一角标规范展示 `Lv. X` 等级角标（`.item-corner--top-right`，未解锁带 🔒 标识与灰度效果），Hover 联动品质光晕并完整弹出产出法宝/丹药详情浮层。
  - **图标（有图用图、无图回退文本）**：传入资源 ID 即可。该资源在
    `frontend/src/assets/items/<资源ID>.{webp,png}` 有图时，`ItemTile` 用图片整块替换中间的文本名称；
    没有图时自动保持原文本渲染。行内文本/列表行等不适合放整块方块的场合，改用
    `ItemIcon`（无图时不渲染任何节点）。新增图标只需往该目录丢文件，无需维护清单 -> `ItemIcon`, `resolveItemIconUrl`
    - 资源 ID 即配表 `id`，覆盖 **物品/材料（`item.*`、`currency.*`）、装备（`equipment.*`）、功法战技（`ability.*`）** 三类。
    - **功法战技是例外，必须显式接线**：物品与装备的 ID 会作为 `itemId` 流经既有展示位而自动生效，
      而战技面板走的是 `ability.name`，需调用方自己传 `ability.abilityId`
      （接入点：`AbilitiesPanel` 装配槽瓦片 + 已学功法列表，`AbilityGridPicker` 网格瓦片，`App.tsx` 战斗面板槽位）。
    - `.webp` 为运行时资源，**全项目只保留这一档：48×48 有损 q90**（由 `art/` 切图管线的 64px 产出经 LANCZOS 降采样重编码，2026-10-21 体积裁定）；
      `.png` 为早期历史图片，现已全部转出为 WebP 并移出该目录。注册表仍同时认两种后缀，同名时 `.webp` 优先。
    - **资产分层约定**：非运行时位置只留**原始分辨率** —— AI 原图在 `art/source/`，
      另有 26 张早期图标的**唯一高清副本**在 `art/legacy_128/`（其原图在本机已不存在，不可删）。
      切图中间档（256 工程母版）**不常驻**，需要时由 `art/sheets.json` 一条命令重建。
      详见 [`TASK-20260913-06.md`](../tasks/archive/archive-2026-09.md)。
    - **编码档位（2026-10-21 起）**：**48×48 有损 WebP q90**。151 张旧图标 64px 档 471 KB → 48px 档 318 KB（-32.4%），
      含二图新增共 178 张合计 371 KB。体积优先的取舍：有损 WebP 会让**边缘半透明像素的 RGB** 轻微带偏，
      如需极致纯净度可整体回退 64px 降色 256 + 无损档（历史实测对照见 [`TASK-20260913-07.md`](../tasks/archive/archive-2026-09.md)）。
  - **图标渲染统一关闭线性插值（`image-rendering: pixelated`）**：三处图标 `<img>` 都用最近邻缩放，
    保留像素质感（改动前是浏览器默认双线性，会发虚）。位置：
    `.item-tile-icon`（[`selection-grid.css`](../../frontend/src/styles/selection-grid.css)）、
    `.item-reference-icon`（[`styles.css`](../../frontend/src/styles.css)，16px）、
    `.daohua-floating-card-title-icon`（[`floating-popover.css`](../../frontend/src/styles/floating-popover.css)，24px）。
    瓦片绘制区固定为 52px，故 48×48 源在 DPR1 是**放大** 1.08×、在 DPR2 是**放大** 2.17× —— `pixelated` 下呈硬边放大，
    需要更锐利时可整体回退 64px 源（DPR1 0.81× / DPR2 1.63×，历史实测无走样）。
    **若源图升到 ≥128px，会反转为缩小场景，届时必须重新实测这三处。**
  - **hover 反馈零重绘架构**：瓦片子树不做任何 `transition`——实测密集网格 hover 时任意 transition（含 transform）都会逐帧主线程重绘（79 格扫过约 19fps）。动效全部由合成器线程承担：辉光为常驻 `.item-tile-glow` 叠加层做 `opacity` fade-in（`ItemTile` 内置；裸写 `.item-tile` 的功法槽/功法挑选器需手动补 `<span class="item-tile-glow" aria-hidden="true" />`），丝带与角标缩放走 keyframe `animation`（`item-ribbon-zoom-in` / `item-corner-zoom-in`），边缘扫光保持 transform+opacity keyframes；绘制类属性（丝带底色、角标 `box-shadow`）瞬时切换。选中态辉光为静态 `opacity: 1`。
  - **强化装备 `+N` 资产变体**：钱包以 `variant="+N"` 区分强化等级资产行。展示链路统一约定——`parseEnhancementVariant(variant)` 解析等级；`ItemCard`/候选条目名称显示 `装备名 +N`；`ItemTooltipTarget` 接收 `enhancementLevel`，`describeEquipmentEffects` 按 `enhancementBonus × level` 在主卡追加 `(+强化加成)` 后缀；已装备槽位名同样带 `+N`。任何新增装备展示位必须沿用该口径，不得自行拼字符串或丢等级。
  - **装备 +20 满级流光（全链路一致）**：物品格、穿戴槽及候选格（`ItemTile`）与聊天/日志行内物品胶囊（`ItemReference`）、聊天坊市订单胶囊（`ChatOrderReference`）在 `enhancementLevel >= 20` 时统一挂接满级流光——瓦片层（`.item-tile-max-light` + `.item-tile.is-max-enhanced`）采用平滑极光环晕 + 周期对角珠光平扫 + `+20` 角标流彩高光（已移除旋转斜横条，全合成器属性）；行内胶囊层（`.is-max-enhanced` + `.item-ref-max-sheen`）同步呈现流彩描边、渐变高光文字与珠光扫光，并适配深/浅双主题。样式入口：[`selection-grid.css`](../../frontend/src/styles/selection-grid.css) 与 [`styles.css`](../../frontend/src/styles.css) / [`theme.css`](../../frontend/src/styles/theme.css)。
  - **传音所见即所得富文本输入框 (`ChatRichInput`)**：[`frontend/src/components/ChatRichInput.tsx`](../../frontend/src/components/ChatRichInput.tsx) 配合结构化草稿 [`chatDraftStore.ts`](../../frontend/src/logging/chatDraftStore.ts)（`ChatDraftNode = text | token`），通过 `contentEditable` + `createPortal` 将分享插入的装备/物品、坊市订单、队伍、地点、攻略、QQ 表情与缩略表情包直接渲染为最终展示样式的不可编辑原子芯片（支持光标跳过、整块删芯片、中文 IME 与图片粘贴），纯文本手打或粘贴的 `{{...}}` 标记在序列化时自动防伪转义（`escapePlainChatMarkup`），解析强化等级同步钳制在 `0~20`。
  - **坊市装备强化等级盘口选择与开单弹窗联动**：装备标的在坊市选中后先进入 `MarketEnhancementPicker`（`market-enhance-*` 四列网格行：物品瓦片 + 悬浮详情按 `enhancementLevel` 缩放 + 该变体行持有量 | 最佳出售价+购买 | 最佳收购价+出售 | 查看全部进入该级盘口）；挂单弹窗（`MarketOrderModal`）在装备标的下内置强化等级字段与背包持存快捷芯片组，等级切换即时动态读取对应变体行背包库存与穿戴可用量（开单/持存/已装备拦截全部按 `(itemId, "+N")` 变体键对账），自动钳位最大可挂售量并异步拉取对应等级盘口深度，`market.place` 负载 `variant: "+N"`。
  - **多气泡联动、Buff/特殊机制副窗口与独立数量气泡**：
    - 主卡片展示品质、基础说明、即时回血回蓝、冷却时长与装备基础攻防；
    - 丹药持续 Buff、修炼/技艺效率加成提取为独立的 `[丹药增益]` / `[修炼增益]` 副卡片窗口；
    - 装备特殊机制提取为独立的 `[特殊机制]` 副卡片窗口；
    - 数量副气泡并排联动（标题为「数量」，内容为中文四位分段「具体数值」）。
- **组件源码**：[`frontend/src/components/ItemDisplay.tsx`](../../frontend/src/components/ItemDisplay.tsx)
- **图标注册表**：[`frontend/src/game/itemIcons.ts`](../../frontend/src/game/itemIcons.ts)（构建期 `import.meta.glob` 扫描 `frontend/src/assets/items/` 的 `*.png` 与 `*.webp`，去扩展名的文件名即资源 ID；官方完整部署经 [`cdnAssets.ts`](../../frontend/src/game/cdnAssets.ts) 优先加载私有 HD CDN 资源并启用 `data-hd-cdn` 平滑抗锯齿，单图失败或 CDN 熔断自动无重渲染回退同源 48px 标清图；开源部署默认纯走同源。新增/修改图片后须运行 `node scripts/sync-cdn-assets.mjs --prune`，完整流程见 [`cdn-assets.md`](./cdn-assets.md)）
- **构建约定**：[`frontend/vite.config.ts`](../../frontend/vite.config.ts) 的 `assetsInlineLimit` 对 `assets/items/` 下的资源返回 `false`（禁止内联成 base64）。原因：注册表是 eager 全量引用，默认 4KB 内联会让入口 JS 随图标数量线性膨胀（实测 64 张约 +240KB base64）。
- **样式文件**：[`frontend/src/styles.css`](../../frontend/src/styles.css) (搜索 `.item-tile`, `.item-reference-icon`, `.item-corner`), [`frontend/src/styles/selection-grid.css`](../../frontend/src/styles/selection-grid.css) (搜索 `.item-tile-icon`), [`frontend/src/styles/floating-popover.css`](../../frontend/src/styles/floating-popover.css) (搜索 `.daohua-floating-aside-*`, `.daohua-floating-card-title-icon`)

---

## 7. 网格选择器与目录拾取器 (Item Grid & Catalog Pickers)

- **适用场景**：
  - **通用待选列表**（贴靠目标槽位的浮层候选网格，取代全屏模态挑选：入参 = 设置目标锚点 `anchor` + 所有列表 `options`，`auto-fill` 自动判列，首格可带「空选/移除」，候选数超 `searchThreshold`（默认 12）才出现搜索框，选中/点外/ESC 即关闭，正在设置的槽位以 `is-picking` 高亮描边） -> `CandidatePicker`
  - **物品待选列表**（`ItemPickerEntry[]` 适配为候选：品质光晕瓦片 + 悬浮详情 + 持存 0 禁用；始终提供名称、品类、品阶、强化变体和描述的多词搜索，复用 `OptionToggle` 进行品类筛选。筛选栏与结果同属一个浮层，搜索、切换品类和重置不提交选择；筛选期间不显示卸下格。样式见 [item-picker.css](../../frontend/src/styles/item-picker.css)；传入 `ignoreQuantity` 时进入无限沙盒模式，隐藏库存数字与不足置灰） -> `ItemGridPicker`
  - **资产变体复合键纪律**：`ItemPickerEntry` 携带 `variant`（形如 `"+3"`）与 `enhancementLevel`；同 itemId 的多个强化等级资产行必须经 `itemPickerEntryKey(itemId, variant)` 复合键区分（与钱包 AssetKey 合入键同构），禁止仅以 itemId 去重或作选中态判定。`onSelect(itemId, entry)` 第二参回传完整条目，装备槽穿戴等需要保留强化等级的场景一律读取 `entry.enhancementLevel`，不得默认归 0。
  - **秘法即时转化收拢**：化灵、分解、转化三个工作台全面淘汰整屏平铺背包可用物品的旧网格，与装备强化同构收拢为目标槽位 `ItemUseSlot` + 点击浮动唤起 `ItemGridPicker`，配合 `QuantitySelector` 进行批量次数选择与多变体精准匹配。
  - 通用功法选择（背包研读等，允许心法与术法混选，无卸下格）复用 [AbilityGridPicker](../../frontend/src/components/AbilityGridPicker.tsx) 的无槽位模式，入口见 [InventoryItemCell](../../frontend/src/components/InventoryItemCell.tsx)。
  - **功法/战技待选列表**（功法装配槽位选择；按 `slotIndex` 过滤功法 `discipline`——0 号内功位只列内功心法，术法位只列术法；`levelFor` 提供参悟等级供瓦片角标与悬浮详情） -> `AbilityGridPicker`
  - **通用目录选择弹窗**（针对秘籍、配方、地图地点等条目的网格选择模板，仍为全屏 Modal；附带子导出 `PickerTrigger` 选择器触发按钮与 `ChoiceMenu` 下拉选项菜单，供触发条件编辑器等内嵌场景复用） -> `CatalogPicker`
  - **行动队列双列搜索地点选择器**（队列每项内联开始地点徽章，点击经 `FloatingPopover` Portal 弹出「顶部搜索框 + 左列区域 / 右列具体地图节点」双列选择器；自动按行动白/黑名单与隐藏节点神识门槛过滤可执行地点并隐藏空区域；赶路、组队会话及单点已选态自动呈只读胶囊） -> `QueueLocationPicker`
- **组件源码**：
  - [`frontend/src/components/CandidatePicker.tsx`](../../frontend/src/components/CandidatePicker.tsx)（经 `FloatingPopover` manual 受控 + `anchorEl` 外部锚点贴槽定位，顶部方向优先、自动翻转）
  - [`frontend/src/components/ItemGridPicker.tsx`](../../frontend/src/components/ItemGridPicker.tsx) (含 `ItemUseSlot` 消耗品槽位组件，支持持续消耗品旋转填充倒计时遮罩 `item-slot-duration-overlay`、`ignoreQuantity` 无数量/缺货限制沙盒模式；`onClick` 回传事件供调用方取锚点)
  - [`frontend/src/components/AbilityGridPicker.tsx`](../../frontend/src/components/AbilityGridPicker.tsx)
  - [`frontend/src/components/CatalogPicker.tsx`](../../frontend/src/components/CatalogPicker.tsx) (导出 `CatalogPicker` 主组件 + `PickerTrigger` / `ChoiceMenu` 子组件)
  - [`frontend/src/components/QueueLocationPicker.tsx`](../../frontend/src/components/QueueLocationPicker.tsx)（纯筛选与搜索逻辑收拢于 [`frontend/src/game/queueLocation.ts`](../../frontend/src/game/queueLocation.ts)）
- **样式文件**：[`frontend/src/styles/selection-grid.css`](../../frontend/src/styles/selection-grid.css)（`.candidate-picker-*` 面板与网格、`.is-picking` 目标槽位高亮；单元格复用 `.item-grid-picker-card*` 视觉体系）、[`frontend/src/styles/queue-location-picker.css`](../../frontend/src/styles/queue-location-picker.css)

---

## 8. 数量步进与快捷选择器 (Quantity Selector)

- **适用场景**：
  - 市场交易、批量制造、行囊使用、派遣探索次数的选择（包含数字输入框、输入框左侧 `leadingPresets` 档位钮、右侧快捷预设数量按钮 `presets`、右侧「最大」钮 `maxShortcut`（点击填入 `max`；需要「输入硬上限」与「一键填满值」分离时用 `maxShortcutValue` 覆盖，如坊市求购「最大」= 当前价位可成交卖盘量而非余额可买量）、可选无限 `∞` 按钮） -> `QuantitySelector`
- **组件源码**：[`frontend/src/components/QuantitySelector.tsx`](../../frontend/src/components/QuantitySelector.tsx)
  - 坊市挂单使用 `preserveInput`：超出余额或库存仍按手输数量预览，失焦不自动改量，避免以未经确认的数量成交。无效输入或超额时禁止提交；仅主动点「最大」才按可用量填入。
- **样式文件**：[`frontend/src/styles.css`](../../frontend/src/styles.css) (搜索 `.quantity-selector`)

---

## 9. 通用模态弹窗与确认对话框 (Modals & Confirm Dialogs)

- **适用场景**：
  - **通用全屏居中遮罩弹窗**（基于 React Portal 顶层挂载、Focus 焦点锁定陷阱、ESC 键响应、三种标准尺寸 `small`/`medium`/`large`） -> `Modal`
  - 新手引导回退时收拢非目标弹窗，复用 `Modal` 的 `requestModalClose`，仅响应允许关闭的弹窗 -> `frontend/src/components/Modal.tsx`
  - **开天门阵盘与独立规则说明叠层弹窗**（横屏左右双栏 / 竖屏 `orientation: portrait` 顶部「天门 / 加成」双页签切换；横竖屏均提供「说明」按钮弹出独立 `HeavenGateGuideModal`，首次打开当前浏览器自动叠层弹出并保持底层聚焦「天门」，文内 `逆命丹` 走 `RichTemplateText` 图标与悬浮详情，Esc/关闭仅退顶层，记忆状态由 `heavenGateGuide.ts` `localStorage` 持久化） -> `HeavenGateModal`, `HeavenGateGuideModal`
  - **每日签到独立高密度弹窗**（归属「其他/更多 → 签到」，复用 `Modal`、`ItemTile`/`ItemTooltipTarget`/`ItemIcon`；横屏双栏展示功德·绑定赏赐与持仓/领奖回执、今日气运与本周气运道劫签文、连续与累计签到、本周 7 日条与本月统计，竖屏单栏自适应；首次引导会话只提示红点，其余会话每日首次在线与在线跨 UTC+8 零点自动弹出，避让引导与公告弹窗） -> `CheckinModal`
  - **二次确认 / 高危操作对话框**（重置、遗忘功法、摧毁物品、批量购买等，带取消/确认与高危危险样式） -> `ConfirmDialog`
  - **单人和组队战斗装配编辑锁**：战斗详情、装备／功法、特质与储物袋的配装入口共用 `PartyLoadoutLock` 和 `useCombatLoadoutLocked`，解锁复用 `ConfirmDialog`。源码 [`PartyLoadoutLock.tsx`](../../frontend/src/components/PartyLoadoutLock.tsx)，布局见 [`styles.css`](../../frontend/src/styles.css)。
  - **讨伐分场配装**：个人讨伐和组队就绪的普通、妖王、斗法选择共用 [`ActionLoadoutGroup`](../../frontend/src/components/ActionLoadoutSelect.tsx)，布局见 [`styles.css`](../../frontend/src/styles.css)。
  - 战斗技能触发条件编辑器弹窗 `CombatTriggerEditor` 见 §22，此处不再重复登记。
- **组件源码**：
  - [`frontend/src/components/Modal.tsx`](../../frontend/src/components/Modal.tsx)
  - [`frontend/src/components/ConfirmDialog.tsx`](../../frontend/src/components/ConfirmDialog.tsx)
  - [`frontend/src/components/HeavenGateModal.tsx`](../../frontend/src/components/HeavenGateModal.tsx)
  - [`frontend/src/components/HeavenGateGuideModal.tsx`](../../frontend/src/components/HeavenGateGuideModal.tsx)
  - [`frontend/src/components/CheckinModal.tsx`](../../frontend/src/components/CheckinModal.tsx)
- **样式文件**：[`frontend/src/styles.css`](../../frontend/src/styles.css) (搜索 `.modal-backdrop`, `.modal-shell`, `.confirm-dialog`)、[`frontend/src/styles/heaven-gate-artifact.css`](../../frontend/src/styles/heaven-gate-artifact.css)、[`frontend/src/styles/checkin.css`](../../frontend/src/styles/checkin.css)

---

## 9.1 聊天图片灯箱 (ChatImageLightbox)

- **适用场景**：聊天消息内图片/表情包点击放大查看细节的全屏灯箱（Portal 顶层挂载）。PC 左键单击打开、滚轮以光标为锚缩放（1x~8x 钳位）、拖拽平移（边界钳位）、双击 1x/2x 切换、Esc/无位移单击/关闭按钮退出；移动端点按打开、双指捏合缩放、单指平移、双击切换、无位移单击关闭。Pointer Events 手势状态机统一实现双端；缩放平移经 `clampTranslation` 钳位保证图片不飞出视口。由 `ChatSticker` 的 `zoomable` 开关控制（消息正文启用，表情选择器内关闭以保留「选表情」点击语义）。
- **组件源码**：[`frontend/src/components/ChatImageLightbox.tsx`](../../frontend/src/components/ChatImageLightbox.tsx)
- **样式文件**：[`frontend/src/styles.css`](../../frontend/src/styles.css) (搜索 `.chat-image-lightbox-backdrop`, `.chat-image-lightbox-stage`)

---

## 10. 状态动效与平滑进度 Hooks (Smooth Progress Hook)

- **适用场景**：
  - 战斗气血/真元条、行动倒计时平滑插值动画（DOM Ref 直写，零 React 重渲染），防止卡顿跳跃 -> `useSmoothProgressRef`
- **源码路径**：[`frontend/src/game/useSmoothProgress.ts`](../../frontend/src/game/useSmoothProgress.ts)

---

## 11. 通用文本与数值格式化 (Format Helpers)

- **适用场景**：
  - 灵石/大额数值格式化（万、亿、兆）、时长格式化、百分比格式化 -> `formatNumber`, `formatDuration`, `formatPercent`
  - 通用进度描述文本（如 `5000/1万 (50%)`、`66万/100万 (66%)`、`已圆满 (100%)`）-> `formatProgressText`
  - 大数自动改后缀与万进制紧凑展示（最多6位数字、最多2位小数、默认向下取整；支持 `showDecimals?: boolean` 开关控制原始数值是否展示小数，`false` 时 `<1万` 与悬停四位分段不展示小数点而 `≥1万` 进位仍可按 `maxDecimals` 保留紧凑小数） -> `formatUnitNumber`
  - 中文大数完整四位分段格式化，默认最多展示小数点后两位，支持 `showDecimals?: boolean` 开关（如 `1234亿 7777万 5211`） -> `formatChineseSplitNumber`
  - 获取数值完整拆解信息 -> `getUnitNumberInfo`
- **源码路径**：[`frontend/src/game/format.ts`](../../frontend/src/game/format.ts)

---

## 12. 国际化与文本词典 (i18n & Localization)

- **适用场景**：
  - **任何新增 UI 文本**（按钮、标题、提示、aria-label、placeholder、模板消息）——禁止在组件内硬编码中文/英文字符串，一律登记词典并用 `t()` 取值
  - 需要随语言切换即时刷新的渲染路径 -> `useT()`；事件回调、非渲染辅助函数 -> `getT()`
  - 带参数的模板消息（如「选择使用物品 · 槽 {n}」）-> 词典值写 `{name}` 占位符，调用 `t(key, params)` 内插
  - 语言切换 UI 与偏好持久化（localStorage `daohua.locale`，默认 zh-CN）-> `useI18nStore` / `LOCALES`
- **内核源码**：[`frontend/src/i18n/index.ts`](../../frontend/src/i18n/index.ts)
- **词典结构与多语言架构**：
  - **中文 TS 强类型源**：[`frontend/src/i18n/domains/`](../../frontend/src/i18n/domains/) 按业务域维护 `<域>.zh.ts`（common/app/insight/market/combat/game 六域，根键互不重叠），聚合入口 [`locales/zh-CN.ts`](../../frontend/src/i18n/locales/zh-CN.ts) 作为全量 `Messages` 与点路径 `TranslationKey` 静态类型基准与首屏零延迟内置源。
  - **全自动生成翻译模板**：前端执行 `npm run dev` 或 `npm run build` 时，全自动从中文 TS 源生成最新 [`frontend/public/locales/template.csv`](../../frontend/public/locales/template.csv)（`key,zh_source,translation`），供外部/社区翻译对照。
  - **外语 CSV 动态扩展**：支持直接在 [`frontend/public/locales/`](../../frontend/public/locales/) 放入第三方 CSV 语言包（如 `ja-JP.csv`），构建时自动注册并显示到设置页，前端按需异步拉取并缓存；新增文件后需重新构建。空翻译或加载中回退至中文树状词典。
- **约定**：跨页面高频词只入 `common` 域（confirm/cancel/close 等），页面域不得重复定义；服务端协议原文不改写。持有实体 ID 的名称在渲染期复用已有词条与本地化目录；服务端自由文本、日志句式与玩家原文不做猜译。含译文的 `useMemo` 必须依赖 `useT()` 返回的翻译函数，以便语言切换和外语包就绪即时刷新。
- **英文标题布局**：战斗装配分组使用文档 `lang` 的 `:lang(en)` 作用域，将英文标题横排置于槽位上方并保留独立流空间；简中保留原竖排标签与内边距。英文逐字符竖排属于语言适配问题，与公共槽位裁切分别验收。
- **公共装配区布局**：桌面端不分语言，容器不足时依次让分组、组内槽位自然换行，窄主面板高度受限时在装配区内原生纵向滚动，使所有槽位可达；移动端保留上方消耗品、下方功法的分行布局，现有槽位尺寸不变。中英 1440×1000、390×844 与 961px 附近窄主面板均须检查标题完整、槽位无挤压和横向溢出，不能仅以静态词条门禁替代渲染验收。
- **实体标识 → 展示名（禁止裸显 ID）**：
  - 物品与装备混用的场合（行动消耗/产出、图鉴配方、掉落明细）统一走 [`resolveAssetLabel(id, items, equipment)`](../../frontend/src/game/ids.ts)：物品目录 → 装备目录 → 静态元数据词条 → 原标识，三级回退。只查 `findItemInCatalog` 会让 `equipment.*` 条目直接露出原始 ID（锻造升级链把成品装备当作输入）。
  - 单实体卡片/悬浮卡走 `resolveItemMetadata(itemId)`（含 `game.item.<id>.label/description`）。
  - 动态键族的枚举值必须与配表取值同形：`game.abilityStyle.<style>`（含 `mind`）、`game.abilityTarget.<kebab>`、`app.crafting.<technique>`（含 `gathering`/`mining`）、`game.category.<slot|tool>`、`combat.trigger.buff.<buffId>`（含 `formation.*` 非 `buff.` 前缀状态）。新增枚举值必须同步补词条。
  - 门禁：`node scripts/check-i18n-keys.mjs`（`scripts/verify.sh` 必跑）。源码字面量键与配表驱动键族任一缺失即失败，避免界面回退成 `game.item.xxx.label` 这类词条键或实体 ID。

---

## 13. 基础修仙单位数值与自动换算组件 (UnitNumber)

- **适用场景**：
  - **大额数值/灵石/修为/战力/Buff 层数紧凑展示**：支持万、亿、兆、京等阶梯自动改后缀，确保有效数字不超过 6 个字符，小数点后最多 2 位，默认向下取整；支持 `showDecimals?: boolean`（默认 `true`，传入 `false` 用于 Buff 层数、整数数量等无需小数场景，同步收敛 `<1万` 与悬停四位分段小数显示）。
  - **内置 Hover 气泡与四位分割**：鼠标悬停自动弹出轻量 Tooltip，以中文每四位分割清晰展示完整数字（如 `1234亿 7777万 5211`），继承主体的 `showDecimals`/`maxDecimals`/`roundMode`/`padDecimals` 精度口径。
- **组件源码**：[`frontend/src/components/UnitNumber.tsx`](../../frontend/src/components/UnitNumber.tsx)
- **样式文件**：[`frontend/src/styles.css`](../../frontend/src/styles.css) (搜索 `.unit-number`, `.unit-number-tooltip-*`)

---

## 14. 日志实体引用、复合物品胶囊与重复项乘数胶囊 (Log Entity Reference & Repeat Capsule)

- **适用场景**：
  - **实体名称兜底**：日志生产端传递 `{{kind:id|label}}`，不把内部 ID 当普通文本写入正文（强化成功和失败都引用目标装备）。前端公共实体引用、物品元数据与瓦片共享名称校验 `frontend/src/game/entityNames.ts`：跳过空白、原 ID 和缺失翻译键，优先使用已有可读名称，最终按类别显示「未知物品 / 未知功法」等；ID 仍用于图标、悬浮详情和导航。
  - **事件日志、更新日志与战报中的实体胶囊引用**（覆盖物品/装备 `item`、功法技能 `ability`、特质 `trait`、建筑 `building`、状态 `buff`、妖兽敌人 `enemy` / `encounter`、行动 `action`、地点 `location`、角色 `character`、机制 `mechanic`；统一由 `RichTemplateText` / `EntityReference` 复用万象图鉴同款 `FloatingPopover` + `FloatingInfoCard`、`MonsterTooltipTarget`、`resolveTraitAsideCards`、`BuildingInfoCard` 与 `extractBuffBonusItems` 渲染，并在 `LogTemplateText` 中复用；机制胶囊支持 `break` 破招橙、`crit` 暴击金、`dodge` 闪避水绿、`parry` 化解冰蓝等修仙专属色调；行内全部胶囊统一垂直居中对齐）。
  - **复合物品胶囊**（将物品名称与数量如 `灵石 × 41` 组合为一整个不可分割的紧凑修仙药丸胶囊，包含物品品质色调、微光背景与下划线数量，支持悬浮弹出物品属性卡片） -> `ItemReference`, `.item-reference-compound`。
  - **完全相同日志连续折叠与乘数胶囊**（挂机采集、连续战斗等产生的完全相同模板日志在尾部自动合并显示微光乘数胶囊形如 `× 3`，更新为最新触发时刻并保留历史缓冲容量） -> `.log-repeat-capsule`, `collapseLogEntries`。
  - **底部传音与日志未读数字角标**（世界、附近、系统、好友、队伍、宗门与综合频道新消息未读提醒红点角标，上限 99+，点击切换后自动清零；战斗频道高频推进严格排除；**角标脱离常规文档流绝对定位**于 Tab 右上角 `position: absolute; top: -3px; right: -2px`，配合 `.log-tabs .log-tab-btn` 基准宽度 `min-width: 54px` 与文字居中，角标进出零撑宽、零推挤、零抖动） -> `useLogUnreadStore`, `.log-tab-badge`, `.log-tab-btn`。
  - **桌面日志面板扩展/收起（覆盖主内容）**：标题栏（Tab 行）最右侧的方形按钮，常态为「向外扩展」双箭头符号、展开态切换为「向内收拢」双箭头（`aria-expanded` 与 `aria-label` 同步）。按钮独立于 `.log-tabs` 的 `role="tablist"` 之外——Tab 超宽时仅 Tab 行内部横向滚动，按钮恒定贴住标题栏右端不被滚走。点击后面板自底边向上长开占满中列整高、覆盖 `main-content`，再点收回停靠高度。实现要点：`.log-panel` 绝对定位锚定 `.center-column` 底边，高度在 `--log-dock-height`（`clamp(160px, 27vh, 280px)`）与 `100%` 之间插值，**两个端点都是确定长度，故展开/收起双向连续且主内容区零重排**；`.desktop-log` 只保留流内停靠高度。8 个分组 Tab 共用同一开关（`GameLogPanel` 层），竖屏日志本身是全屏 Tab，`expandable={false}` 且媒体查询隐藏按钮 -> `.log-expand-btn`, `.log-head`, `.desktop-log`, `GameLogPanel`
- **组件源码**：
  - [`frontend/src/components/ItemDisplay.tsx`](../../frontend/src/components/ItemDisplay.tsx)
  - [`frontend/src/components/GameLogPanel.tsx`](../../frontend/src/components/GameLogPanel.tsx)
  - [`frontend/src/logging/gameLogService.ts`](../../frontend/src/logging/gameLogService.ts)
  - [`frontend/src/logging/logUnreadStore.ts`](../../frontend/src/logging/logUnreadStore.ts)
- **样式文件**：[`frontend/src/styles.css`](../../frontend/src/styles.css) (搜索 `.log-reference`, `.item-reference-compound`, `.log-repeat-capsule`, `.log-tab-badge`, `.log-expand-btn`)
---

## 15. 改名/改密弹窗、登录界面与独立连接状态屏幕 (Modal Form, Login & Connection Screens)

- **适用场景**：
  - **小型表单模态窗统一范式**：`Modal`（`size="small"`，`className="modal-form-shell"`）内放 `.modal-form` 表单——`.modal-form-field`（`.modal-form-label` + `.modal-form-input` + `.modal-form-error`/`.modal-form-hint`）与 `.modal-form-actions`（`.modal-form-cancel` + `.modal-form-submit`）。修改道号与修改密码共用此范式。
  - **修改修士道号弹窗**（含 2~12 字符校验、正则无特殊字符校验、查重与 24 小时改名冷却） -> `RenameModal`
  - **修改登录密码弹窗**（当前密码 + 新密码 + 确认密码三段校验，走 `/api/v1/auth/change-password`，成功后吊销其他设备会话） -> `ChangePasswordModal`
  - **独立全屏登录/注册界面**（无账号或登出时展示，支持输入账号、道号与可选访问令牌，自带粒子与修仙太极光晕） -> `LoginPage`
  - **独立全屏连接中与断网重试屏幕**（避免未连接时渲染默认 3 任务测试界面引发数据丢失疑惑，提供连接动画、重试与登出/切换账号入口） -> `ConnectingPage`, `ConnectionErrorPage`
- **组件源码**：
  - [`frontend/src/components/RenameModal.tsx`](../../frontend/src/components/RenameModal.tsx)
  - [`frontend/src/components/ChangePasswordModal.tsx`](../../frontend/src/components/ChangePasswordModal.tsx)
  - [`frontend/src/components/LoginPage.tsx`](../../frontend/src/components/LoginPage.tsx)
  - [`frontend/src/components/ConnectingPage.tsx`](../../frontend/src/components/ConnectingPage.tsx)
- **样式文件**：[`frontend/src/styles.css`](../../frontend/src/styles.css) (搜索 `.modal-form`, `.login-screen`, `.status-screen`, `.status-card`)

---

## 16. 通用角色与妖兽立绘形象组件 (CharacterAvatar)

- **适用场景**：
  - **后缀无关智能形象加载**：仅需传入角色/妖兽标识 `actorId`（如 `demonized-rabbit`、`wood-spirit`、`fire-spirit`、`player`），组件自动在 WebP / PNG / SVG 格式间无缝回退加载。
  - **敌方左右镜像自适应**：支持 `isFlipped` 属性，敌方在战场卡片与属性详情模态窗（`CharacterAttributeModal`）中自动水平镜像翻转（`scaleX(-1)`）。
  - **三级优雅降级**：高清透明立绘图 (WebP/PNG/SVG) -> 原生纯 SVG 矢量修仙法相 (`VectorCharacter`) -> 单字徽章。
  - **阵亡状态置灰**：支持 `isDead` 状态半透明与灰度滤镜。
- **组件源码**：[`frontend/src/components/CharacterAvatar.tsx`](../../frontend/src/components/CharacterAvatar.tsx)
- **状态与解析引擎**：[`frontend/src/game/avatarStore.ts`](../../frontend/src/game/avatarStore.ts)
- **样式文件**：[`frontend/src/styles.css`](../../frontend/src/styles.css) (搜索 `.character-avatar`, `.character-attribute-avatar-stage`), [`frontend/src/styles/expedition.css`](../../frontend/src/styles/expedition.css) (搜索 `.arena-avatar .character-avatar`)

---

## 17. 角色虚影装备阵列与技艺工具面板 (Equipment & Phantom Stage)

- **适用场景**：
  - **角色虚影与六部位装备环绕**：中间展示修士角色立绘虚影与灵光法阵，左三（武器/头部/下装）右三（副手/衣服/饰品）竖排对称排列，支持穿脱交互与网格拾取 -> `EquipmentPanel`
  - **奇物与法宝分行**：装备、配装预设和战斗模拟器共用 [EquipmentExtraRows](../../frontend/src/components/EquipmentExtraRows.tsx) 与 [equipment-extra.css](../../frontend/src/styles/equipment-extra.css)，载具与普通奇物由 [equipmentPosition](../../frontend/src/game/qiwu.ts) 区分。
  - **技艺生活工具扩展槽位**：底部排布 7 个技艺工具专属槽位（采集/挖掘/炼丹/炼器/符箓/阵法/强化，槽位即 `tool-<techniqueId>`），点击呼出 `ItemGridPicker` 按槽位过滤穿脱，经 `loadout.replace` 上行；已装备工具为对应技艺行动提供 `techniqueBonus.speedRatio` 速度加成。
- **组件源码**：[`frontend/src/components/EquipmentPanel.tsx`](../../frontend/src/components/EquipmentPanel.tsx)
- **样式文件**：[`frontend/src/styles.css`](../../frontend/src/styles.css) (搜索 `.equipment-view-panel`, `.equipment-stage`, `.equipment-slot-btn`)

---

## 18. 右侧多 Tab 容器与功法神通面板 (Right Sidebar & Abilities Panel)

- **适用场景**：
  - **右侧多 Tab 顶层容器**（聚合储物袋、装备、功法三大核心面板，支持平滑切换） -> `RightSidebar`
  - **储物袋分段陈列**：`InventoryPanel` 按「重要/消耗品/装备法宝/功法/材料」五组小标题分段展示物品网格（非 Tab），分组判定统一走 `resolveInventoryGroup`（物品目录 kind/category + 装备目录命中，itemId 前缀兜底），空组不渲染。
  - **储物袋物品交互单元**（背包格子完整交互收拢：悬停保留 `ItemTooltipTarget` 详情卡片；左键弹出 `FloatingPopover` 操作菜单——秘籍/残卷「参悟」(`ability.learn` 数量弹窗批量研读)、装备「装备」(`loadout.replace` 槽位互斥剔除)、可交易物品「交易」跳转坊市标的详情、`sellPrice > 0` 物品「出售」(`item.sell`)、任意物品「丢弃」(`item.discard`)；右键触发使用——秘籍/残卷进批量研读弹窗、装备直接穿戴；使用/丢弃/出售经统一 `Modal` + `QuantitySelector` 数量确认弹窗执行；已装备物品禁用丢弃/出售） -> `InventoryItemCell`
  - **功法神通面板**（1 首位内功心法 + 动态扩展术法槽位横排装配与触发器/等级徽标，冷却倒计时仅限战斗详情行动槽展示；已习得功法按内功心法/神通术法两组方块瓦片网格分列（`item-tile` 方形瓦片：左上元素丝带、右上 Lv 参悟等级、右下装配槽位角标）；槽位与功法 `discipline` 双向互斥——内功位只收 internal、术法位只收 spell；装配等级恒等于已参悟等级（由 `abilityExperiences` 立方曲线导出）；重复装配按「移动」处理——`assignAbilityToSlot` 把功法从原槽位移至新槽位（触发条件按功法 ID 跟随，见 §22 末尾）；所有 `loadout.replace` 发送点统一经 `sendLoadoutReplace` 归一化） -> `AbilitiesPanel`
- **组件源码**：
  - [`frontend/src/components/RightSidebar.tsx`](../../frontend/src/components/RightSidebar.tsx)
  - [`frontend/src/components/InventoryItemCell.tsx`](../../frontend/src/components/InventoryItemCell.tsx)
  - [`frontend/src/components/AbilitiesPanel.tsx`](../../frontend/src/components/AbilitiesPanel.tsx)
- **样式文件**：[`frontend/src/styles.css`](../../frontend/src/styles.css) (搜索 `.right-sidebar-panel`, `.abilities-view-panel`)
---

## 19. 功法与效果悬浮气泡 (Effect Tooltip)

- **适用场景**：
  - 功法、词条、Buff/效果说明的 Hover 悬浮卡片（主标题 + 可选徽章 + 效果简述 + 详细词条行，词条行自动经 `ValueText` 做数值高亮） -> `EffectTooltipTarget`
  - 未提供 content 时自动降级为原生包裹 span，不产生额外 Popover 容器开销；`CatalogPicker` 目录选择弹窗已复用该组件展示条目提示。
- **组件源码**：[`frontend/src/components/EffectTooltip.tsx`](../../frontend/src/components/EffectTooltip.tsx)

---

## 20. 全局错误边界 (Error Boundary)

- **适用场景**：
  - React 子树渲染异常的全局兜底（捕获渲染期错误并展示降级界面，避免整页白屏）；已在 [`main.tsx`](../../frontend/src/main.tsx) 根级挂载，无需重复包裹。 -> `ErrorBoundary`
- **组件源码**：[`frontend/src/components/ErrorBoundary.tsx`](../../frontend/src/components/ErrorBoundary.tsx)

---

## 21. 原生矢量修仙立绘 (Vector Character)

- **适用场景**：
  - 缺少高清立绘资源时的纯 SVG 矢量人物/妖兽法相兜底渲染（`CharacterAvatar` 三级降级链路的中间层，见 §16；支持 `isDead` 阵亡置灰）。 -> `VectorCharacter`
- **组件源码**：[`frontend/src/components/VectorCharacter.tsx`](../../frontend/src/components/VectorCharacter.tsx)

---

## 22. 战斗技能触发条件编辑器 (Combat Trigger Editor)

- **适用场景**：
  - 功法自动施放触发条件的编辑与配置弹窗（支持自身/目标/友方与敌方单体及集合对象依赖，气血/真元比例或固定阈值条件，群体存活/阵亡数量聚合条件，生效/未生效状态比较，`equal` 浮点等值比较；条数上限与 Buff 词表均由服务端下发） -> `CombatTriggerEditor`
  - **两条独立存储通道，不可混用**：功法条件走 `combat.abilityTriggers`（`abilityId → CombatTrigger[]`），消耗品条件走 `combat.consumableTriggers`（`itemId → CombatTrigger[]`）。前者键必须是已习得功法，写消耗品 ID 会被服务端以「功法未习得」拒绝，故消耗品条件必须走后者。
  - **条件列表三态语义**：键**缺失** = 未配置（回退配表 `defaultTriggers` / `consumable.triggers` 出厂默认）；键存在且为 **空数组** = 玩家显式选择「无条件恒可用」，不回退默认；键存在且非空 = AND 约束。因此「清空全部」写入空数组而非删除键，命令层不得把空数组折叠为键缺失。消耗品与功法同构。
  - **状态目录与搜索**：`buff-stacks` 的可选状态取自 `GET /api/v1/catalog/buffs`，在「具体状态」下拉按名称或标识筛选；护盾也在此选择。生效来源与判断值见[总纲 §7.8.3](../design/总纲/07-战斗数值与内视规约.md#783-出手决策顺序与使用条件触发判定)；条数上限与 `equal` 容差取自 `GET /api/v1/catalog/triggers`。前端不另写候选列表或上限。
  - **读指定技能**：自身或目标可从已激活目录搜索并选择有读条的技能；功法的目标条件额外可选「未施放（停普攻）」。继续用 `CombatTriggerEditor`，用法和作用范围见[总纲 §7.8.3](../design/总纲/07-战斗数值与内视规约.md#783-出手决策顺序与使用条件触发判定)。
  - **触发条件跟随功法 ID 而非槽位**：`combat.abilityTriggers` 中的功法条件在卸下再装配、跨槽位移动同一功法时保留；已学功法目录瓦片与装配槽位均可打开同一功法维度的编辑器，编辑器标题用功法名。槽位字段 `CombatAbilitySlot` 不携带 `triggers`。消耗品条件同理按物品 ID 挂接，不随槽位走。
  - **未展开时 Hover 浮现与展开时弹窗大按钮接管互斥机制**：
    - **未展开选择时**：瓦片（功法槽、已学功法、战斗详情消耗品槽）鼠标 hover/focus-within 时从上缘/下缘外侧浮现暗金微光条件胶囊（11px 字号、3px 9px 内边距、`::before` 扩充 34px×60px 连续热区防滑脱）；
    - **展开选择弹窗时**：槽位进入 `.is-picking` 状态，CSS 强制彻底隐藏瓦片上的 hover 条件按钮（消除遮挡与双按钮混乱），由选择弹窗（`CandidatePicker` / `AbilityGridPicker` / `ItemGridPicker`）顶部 Header 右侧呈现的**放大一倍大号「⚙ 触发条件」胶囊按钮**（高度 32px / 触屏 36px，字号 13px，金边微光，`has-triggers` 态微光高亮）全权接管，点击直接打开条件编辑器并关闭选择弹窗。
  - **战斗详情消耗品物品条件支持**：
    - 仅战斗详情页面内的自动消耗品槽位（`AutoUseSlotGroup bar="combat"`：药品栏与通用栏）支持触发条件配置，支持 Hover 浮现及展开选药弹窗时顶部大按钮配置；
    - 探索、炼丹、炼器等非战斗行动窗口的持续增益物品及行囊背包物品属于挂机或存取流，一律不显示任何条件入口，纯净无冗余。
  - **已学功法目录瓦片点击直达**：在已学功法列表中，支持直接轻点任意已学功法瓦片直达该功法的触发条件编辑器，触屏与桌面体验完全闭环。
   - **编辑态抗快照刷新**：编辑器打开期间外部 `combat` 快照刷新（战斗进行中/结束）不会重置未保存的编辑内容——`initialTriggers` 经 ref 中转，仅在弹窗打开瞬间同步一次。
  - **微标签紧凑单行规整排布架构**：彻底消灭原先占用近 200px 的超大正方形选择块与二级 Modal 全屏遮罩。重构为微标签字段结构（上方 9px 语义微标签，下方 12px 粗体值 + 翻转微光小箭头，统一高度 40px），通过 `FloatingPopover` 原位展开轻量修仙暗金下拉选项菜单（点选即生效并顺畅收起，零全屏遮罩打扰）；单条条件参数（观察对象、判断属性、比较方式、数值阈值、可选 Buff）在同一水平行内规整排布，单卡片纵向高度从 260px 压缩至约 74px~80px（高度缩减超 70%），4 条条件在弹窗内一屏尽览零滚动，并支持根据条件类型自适应呈现动态单位（%、层、点）与移动端自适应两列折行。
 - **组件源码**：[`frontend/src/components/CombatTriggerEditor.tsx`](../../frontend/src/components/CombatTriggerEditor.tsx)、[`frontend/src/components/CandidatePicker.tsx`](../../frontend/src/components/CandidatePicker.tsx)、[`frontend/src/components/AbilityGridPicker.tsx`](../../frontend/src/components/AbilityGridPicker.tsx)、[`frontend/src/components/ItemGridPicker.tsx`](../../frontend/src/components/ItemGridPicker.tsx)、[`frontend/src/components/ConditionedTile.tsx`](../../frontend/src/components/ConditionedTile.tsx)
- **样式文件**：[`frontend/src/styles.css`](../../frontend/src/styles.css) (搜索 `.combat-trigger-editor`, `.combat-trigger-card`, `.combat-trigger-fields`)、待选弹窗大号条件按钮与瓦片框外互斥样式在 [`frontend/src/styles/selection-grid.css`](../../frontend/src/styles/selection-grid.css) (搜索 `.candidate-picker-condition-btn`、`.item-slot-inline-action--condition`)

---

## 23. 纯净行动卡片与品质等阶角标 (Action Card & Capsule Level Badge)

- **适用场景**：
  - 修炼、炼丹、炼器、采集与历练等交互行动的纯净微型展示卡片（标准每行 4 个网格排布，严格遵循“只显示名称，不展示多余图标或详情”规范，右上角复用标准 `item-corner item-corner--top-right` 内部胶囊角标，整张卡片与角标受 `data-rarity` 品质色彩驱动，点击唤起对应配置/执行弹窗） -> `ActionCard`
  - **真实等级解析**：优先读取行动自身显式 `level`，缺省时直读产出物（装备/物品）显式 `level` 或输入材料最大 `level`，最终默认 `1` 级（不经由等阶换算）。
  - **品质色彩联动**：由 `resolveActionRarity` 依据产出物/装备/遭遇解析品质色调（`mundane`/`spirit`/`mystic`/`earth`/`heaven`等），驱动边框微光与背景着色。
- **组件源码**：[`frontend/src/App.tsx`](../../frontend/src/App.tsx)
- **等级与品质解算引擎**：[`frontend/src/game/ids.ts`](../../frontend/src/game/ids.ts)
- **样式文件**：[`frontend/src/styles.css`](../../frontend/src/styles.css) (搜索 `.action-cards`, `.action-card`, `.item-corner--top-right`)

---

## 24. 行动统计/记录面板与账本分区 (Stats Panel / Records Panel & Report Blocks)

- **适用场景**：
  - **三个入口三块面板**：`StatsPanel`（详情页右上角「统计」）展示本次行动统计收益，支持「简要」（默认）与「详细」双 Tab 切换，并在队伍成员 > 1 时提供队友切换页签；`CombatStatsPanel`（战场详情左上角浮层「战斗统计」入口，仅队首为战斗行动时显示，按钮与弹窗均收拢在 `CombatArena` 内）包含「数据统计」与「斗法记录」双页签——「数据统计」展示当前行动的单位级战斗统计（「我方/敌方」阵营页签 ×「输出/承伤/减免/治疗」指标页签，条形图按所选指标总值降序横向对比），「斗法记录」按需请求 `GET /api/v1/players/{id}/duel-records` 拉取当前行动内最近 20 场 PVP 斗法紧凑记录（单场上限 1000 次行动）并经 `duelRecordFormatter` 结合本地配表拼装为带 `RichContentSegmentView` 图元引用的行动流；`RecordsPanel`（主区顶级页签 `'records'`：左侧栏底部「记录」按钮切换进入，移动端由详情页头部 `.records-open-mobile` 入口兜底）显示离线挂机 / 今日统计 / 近期战报历史。三本账后台照常记账，仅展示位置不同。战斗统计与斗法记录仅进行中账本携带，归档即弃。
  - **行动简要统计与速率换算 (`ReportBriefSection` / `statsCalculations.ts`)**：根据行动流逝时间（$T_{\text{hours}} = T_{\text{seconds}} / 3600$）进行纯逻辑速率换算——掉落物折算灵石日收益（「`+xxx万 灵石/天`」）、战斗行动展示战斗频次（`xx.x 场/时`）与击杀速率（生活行动换算轮次速率）、每小时修为与战斗经验速率（及每日预计收益）、前 6 项主要产物日产量与日价值估算。
  - **队伍成员收益协同查看**：组队时顶栏展示队伍成员选择器（`[我]` / `[道友A]` / ...），选择队友时复用 `PlayerCardRequest` 协议从服务端拉取目标当前行动账本 `CurrentReport`，同样支持简要与详细查看，未行动时友好展示空态；查队友战报走独立缓存链路，严格不误触发 `PlayerCardModal`。
  - **行动收益详细账本统一渲染**：共用组件收拢在 `reportSections.tsx`——`ReportBlock` 分区容器按固定顺序排三个 memo 小节且**不渲染节标题**：`ReportInfoSection`（行动信息：轮次/时长/遭遇/分级击杀/死亡/斗法胜负）→ `ReportItemsSection`（物品得失：获得与失去两列分组，复用 `ItemReference` 复合胶囊横排，与斗法暂存区同款）→ `ReportExpSection`（获取经验：修为/底蕴/六维/功法技能经验/等级提升）。
  - **空账本抑制**：`reportHasContent` 判定全零账本不渲染分区；`endedAtUnixSeconds` 决定时长口径（进行中=估算服务端当前时刻−开始，归档=结束−开始）。
  - **localStorage 历史缓存**：`battleReportStore` 读取时对旧缓存条目补齐账本新增字段默认值，防渲染崩溃。
- **组件源码**：[`frontend/src/components/StatsPanel.tsx`](../../frontend/src/components/StatsPanel.tsx)、[`frontend/src/components/ReportBriefSection.tsx`](../../frontend/src/components/ReportBriefSection.tsx)、[`frontend/src/components/CombatStatsPanel.tsx`](../../frontend/src/components/CombatStatsPanel.tsx)、[`frontend/src/components/RecordsPanel.tsx`](../../frontend/src/components/RecordsPanel.tsx)、[`frontend/src/components/reportSections.tsx`](../../frontend/src/components/reportSections.tsx)
- **计算与缓存层**：[`frontend/src/game/statsCalculations.ts`](../../frontend/src/game/statsCalculations.ts)、[`frontend/src/game/duelRecordFormatter.ts`](../../frontend/src/game/duelRecordFormatter.ts)、[`frontend/src/game/socialStore.ts`](../../frontend/src/game/socialStore.ts)、[`frontend/src/game/battleReportStore.ts`](../../frontend/src/game/battleReportStore.ts)
- **样式文件**：[`frontend/src/styles/expedition.css`](../../frontend/src/styles/expedition.css) (搜索 `.battle-report-`、`.combat-stats-`、`.records-page`)、[`frontend/src/styles/theme.css`](../../frontend/src/styles/theme.css)（浅色主题适配）；侧栏底部工具区 `.sidebar-footer` 在 `frontend/src/styles.css`

---

## 25. 斗法战斗属性统一面板 (CombatAttributePanel)

- **适用场景**：
  - 内视「斗法」Tab 与战场单位详情弹窗（`CharacterAttributeModal`，单击己方角色/敌怪头像呼出）共用同一属性面板，两组以 `.insight-sub-tabs` 二级导航 Tab 切换，外加可选「当前运转丹药与神通加持」Buff 分区：
  - **敌怪详情追加第三「掉落」Tab**：传入 `drops`（`MonsterDropDefinition[]`，由 `findCombatantInCatalog(encounters, maps, enemyId)` 从遭遇/节点生态静态目录解析）时渲染，内容为 `ItemDropReference` 复合胶囊列表（`图标 名称 ×数量区间（概率）`，容器复用 `.world-monster-drops-row`）；空列表展示「没有掉落物」空态，未传 `drops`（内视面板/玩家/斗法镜像）维持原两 Tab。
    - **基础**：气血/灵力/五秒回复、物理/术法攻击、护甲/法抗、命中/闪避/暴击/免暴/破招/化解（全部为点数原值，暴击/免暴不预折百分比）；
    - **特殊**：攻击速度/行动速度/冷却缩减（NonLinear 点数；怪物侧含同构基准分量，玩家仅装备/内功/特质/Buff 等获取来源）、暴击伤害（点数折算倍率显示）/普攻增幅/技能增幅/威胁增幅、治疗增幅/气血汲取/灵力汲取/伤害反弹（Linear 点数），**伤害增减**整组以 `insight-pill-group` 分组收在本 Tab 最下面（全部伤害/物理伤害/术法伤害 + 金/木/水/火/土 共 8 个条目，每条目以 `增伤 / 减伤` 成对显示）；出手间隔为系统常量机制，不上面板；
    - **默认值隐藏**：等于默认值的属性不渲染——点数类修饰与基础数值默认 0（1e-9 容差吸收浮点残差）；增减伤对两侧皆默认才隐藏、单边非零整对显示；整行默认整行不渲染、增减伤全默认整组隐藏；暴击伤害为例外恒显。
  - **服务端权威直渲**：面板直接接收 `CombatAttributes` 协议终值（全点数口径，玩家/敌怪/斗法镜像同一形状），不做任何本地估算或配表反查；格式化统一由面板渲染层完成（`linearText`/`nonLinearText`/`factorText`/`boostReduceText`），条目为数据驱动渲染（词条按 `insight.combat.{key}`/`{key}Tooltip` 约定派生）。
  - **敌方/盟友属性为按需一次性交付**：`enemies[].attributes`/`duel.opponentAttributes`/`allies[].attributes` 不随快照常驻下发——`CombatArena` 将 `inspectedActor`（`enemy:{下标}`/`ally:{memberIndex}`）经 `UnitInspect` 火忘帧登记为会话观察目标，服务端在下一份成功入队的快照帧中投影一次即自动解除武装（帧被丢弃则保留武装重投）；前端按 `enemy:{enemyId}`/`duel:{对手名}`/`ally:{playerId}` 缓存已交付属性，重复点开即显不触发加载态；盟友投影的是开打冻结面板（`ActionParticipantSnapshot.Stats`），与敌怪定义级静态值同一交付口径；图鉴/生态/地图等战前查看走 `CombatantDefinition.attributes` 本地目录反查，与战斗详情通道相互独立。
  - 新增战斗属性字段时只改协议字段集与面板一处，禁止在弹窗/其他页面另写属性行。
- **组件源码**：[`frontend/src/components/CombatAttributePanel.tsx`](../../frontend/src/components/CombatAttributePanel.tsx)
- **样式类名**：复用 `.insight-pill-group` / `.insight-base-layout` / `.insight-base-row` 与 `PillStatLabel` 胶囊体系

---

## 26. 日志/传音分组面板与传音流组件 (Log Groups & Chat Channels)

- **适用场景**：
  - **日志与传音的通用「时间 + 内容」渲染行**：服务端日志事件（含 `{{kind:id|label}}` 富文本引用胶囊与 `× N` 重复折叠胶囊）与传音消息共用同一网格排版 -> `LogFeed.tsx`（`FeedList` / `toLogFeedItems` / `toChatFeedItems` / `mergeFeedItems` / `useStickyScroll`）。
  - **8 个分组 Tab 的日志面板**（综合/世界/附近/系统/战斗/好友/宗门/队伍）-> `GameLogPanel`：综合 = 系统日志 + 好友私聊 + 队伍群聊按时间合并（只读）；系统/战斗 = 服务端日志事件按 `channel` 分流；世界/附近/好友/队伍 = 传音频道；宗门为占位。
  - **传音频道面板**（世界/附近/队伍共用单会话模板）-> `ChatChannelPanel`；**好友私聊面板**（好友列表 + 申请处理 + 道号检索 + 私聊会话）-> `FriendChannelPanel`；**队伍面板**（成员列表 + 邀请 + 队伍群聊）-> `PartyChannelPanel`；**综合只读合并面板** -> `AggregatePanel`。
  - **传音输入框**：按角色和会话持有草稿，路由/布局切换不清除，聊天列表高频刷新不重建输入框，输入焦点与选区保持稳定；左侧增设表情入口按钮呼出表情与表情包浮层 -> `ChatComposer`（`frontend/src/components/ChatPanel.tsx`）。
  - **内置动态表情 (`QqEmoji`)**：消息或表情选择器实际展示时按需读取图片，复用 IndexedDB 租约缓存；默认取同源 `/emotes/*`，仅缺图时回退外部图床。登录页与应用启动不全量预取 205 张未使用表情，自定义收藏图的跨域缓存与过期自愈另由 `ChatSticker` 处理。
  - **可选中的聊天气泡与点按菜单**：`ChatMessageActions.tsx` 复用 `FloatingPopover`（复制、复读 +1、引用、可撤销的共享点赞）；保留长按选择与内部链接操作。`ChatQuote.tsx` 同时用于输入框可移除的引用条与已发送引用。`chatShare.ts` 先写入对应会话草稿，竖屏再打开传音页。
  - **表情与表情包选择器浮层面板 (`ChatEmojiPicker`)**：包含「表情」与「表情包」双 Tab；原生 Emoji 与自定义表情包图片均按使用频次自适应实时排序（高频在先）；自定义表情包上限 `100` 个（顶部显示 `X/100`），支持多图批量上传、批量勾选删除（「管理」模式）、右键删除、底部添加链接与多端云端同步；点击表情包时自动探测云端有效性并在过期时从本地 IndexedDB 静默重传换链后插入输入框。
  - **表情包与离线缓存图像组件 (`ChatSticker`)**：智能识别消息内图片链接；未加载前渲染精致玄墨微光 `[图片]` 占位符；加载后通过浏览器 **IndexedDB**（`daohua_chat_stickers` v2，`blobs` 按 SHA-256 去重、`images` 按 URL 映射）离线持久化二进制 Blob，相同链接 0 网络请求瞬时秒开；鼠标右键（或触屏长按）支持一键「添加到表情包」（自动强制缓存二进制至本地，跨域受限时走服务端无状态中继）；若云端过期且本地存有原图，支持点击或发送时自动静默重传并同步刷新直链。
  - **聊天图片租约**：`ChatSticker`（含灯箱）与 `QqEmoji` 统一通过 `frontend/src/components/useChatImageLease.ts` 持有图像地址；换图、卸载与切会话时归还租约，避免缓存回收撤销仍在显示的图像。
  - **连续消息复读机 (+1 机制)**：在 `LogFeed.tsx` 的 `FeedList` / `ChatRow` 中线性扫描连续相同消息；当同一会话中连续出现 $\ge 2$ 句完全相同内容时，在最后一句消息底部渲染 `+1` 复读图标胶囊，点击自动替当前玩家在当前频道跟发相同消息（仅对已收藏表情包累加本地频次）。
  - **贴底滚动 Hook**：`useStickyScroll(revision, scope)`，玩家未向上翻查时新内容自动滚到最新行；贴底标记只由用户滚动行为决定；桌面从固定底边展开，收起恢复翻阅位置。
- **组件源码**：
  - [`frontend/src/components/GameLogPanel.tsx`](../../frontend/src/components/GameLogPanel.tsx)
  - [`frontend/src/components/LogFeed.tsx`](../../frontend/src/components/LogFeed.tsx)
  - [`frontend/src/components/ChatPanel.tsx`](../../frontend/src/components/ChatPanel.tsx)
  - [`frontend/src/components/ChatSticker.tsx`](../../frontend/src/components/ChatSticker.tsx)
  - [`frontend/src/components/ChatEmojiPicker.tsx`](../../frontend/src/components/ChatEmojiPicker.tsx)
- **玩家三态存在感徽标**：凡好友、队伍成员、组队大厅、角色名片等玩家在线状态展示，统一复用 `PresenceBadge`（`online` / `idle` / `offline` 三态，严格透传服务端 `presenceStatus` 与 `offlineIdleDeadlineUnixMilliseconds`，禁止再用 `online ? 在线 : 离线` 二态分支）；组件源码 [`frontend/src/components/PresenceBadge.tsx`](../../frontend/src/components/PresenceBadge.tsx)，纯状态推导见 [`frontend/src/game/presence.ts`](../../frontend/src/game/presence.ts)，样式沿用 `.chat-presence`。
- **状态服务**：[`frontend/src/logging/gameLogService.ts`](../../frontend/src/logging/gameLogService.ts)（日志事件，按 `channel` 过滤）、[`frontend/src/logging/chatService.ts`](../../frontend/src/logging/chatService.ts)（传音消息，按会话键分组）、[`frontend/src/game/chatStickerService.ts`](../../frontend/src/game/chatStickerService.ts)（表情与表情包 IndexedDB v2 离线持久化、100 上限管理、多端 LWW 同步与过期自动重传）、[`frontend/src/game/chatImageUploadService.ts`](../../frontend/src/game/chatImageUploadService.ts)（开放 CORS 临时图床动态策略直传、串行队列与自适应 WebP 压缩）、[`frontend/src/game/socialStore.ts`](../../frontend/src/game/socialStore.ts)（好友/申请/队伍/附近修士）
- **样式文件**：[`frontend/src/styles.css`](../../frontend/src/styles.css) (搜索 `.log-tabs`, `.chat-composer`, `.chat-sticker-*`, `.chat-repeat-*`, `.chat-picker-*`, `.chat-entry-list`, `.chat-presence`)
- **设计真源**：[`docs/design/总纲/14-传音频道与日志分组.md`](../design/总纲/14-传音频道与日志分组.md)



---

## 27. 战斗技能特效加载模块 (Combat VFX)

- **适用场景**：
  - 历练遭遇战/组队讨伐/斗法回放中功法出手（含 0ms 瞬发技与「斩玉→踏云」移形变招）、内功心法入战护体、战斗特质反应（`trait.xuyi` 蓄意爆发 / `trait.ranhun` 燃烧灼烧）、消耗品（雷击符/战斗丹药/常驻阵盘及反击 `.proc`）、普攻暴击、吟唱前摇、复活与尸体消散的双层 High-DPI Canvas 2D 流体粒子演出；统一走 `frontend/src/vfx/` 模块，禁止在 `CombatArena` 或其他业务组件内硬编码技能特效。
  - **单一真源**：双缓冲像素引擎内核（`pixelfx-core.js` + 正式生产桥接 `pixelfx-prod-adapter.js`，固定 `2x` 原版复古像素密度）与全部特效包位于 `docs/design/战斗演武画廊/v2/`（`engine/` + `fx/01..19.js`）；覆盖正式配表全部 55 门功法（含「踏云」、16 门内功心法、5 阶金丹渡劫雷劫）、21 项丹药/符箓、9 张常驻阵盘（含 5 种反击 `.proc`）、特质/装备反应、通用反馈与全部战内 Buff。前端经 `pixelCore.ts -> pixelModules.ts -> pixelAdapter.ts` 静态依赖链由 Vite `import.meta.glob(eager)` 确定性载入，以 `mount(..., { mode: 'production' })` 挂载。
  - **双层叠加架构**：底层地面画布 `.vfx-ground-overlay`（`z-index: 1`，位于 `.combat-arena-field` 下方）承接脚下法阵/阵盘/地裂/波纹；高层天幕画布 `.vfx-stage-overlay`（`z-index: 8`，位于角色上方、顶栏操作区 `.combat-arena-top-actions` 与弹窗下方）承接刀光/雷霆/流光飞弹/爆发粒子。
  - **模块化注册**：`v2/fx/*.js` 通过 `DaoHuaPixelFX.register(def)` 与 `registerAlias` 注册；新增功法时同步在 `v2/fx/` 注册并加入 `v2/index.html`，正式前端由 glob 自动发现。`frontend/src/vfx/vfxRouting.test.mjs` 以正式功法配表查漏并检查 2x 复古密度、持久句柄与横竖屏渲染。
  - **演出上下文 `VfxPlayContext`**：`{side, casterEl, targetEl, targetEls, allyEls, enemyEls, ability, castMs, morphed, formationHandle, after}` 由桥接层在出手时刻结合 `data-actor-key` 解析（兼容 `.arena-actor-card` `--arena-scale` 与竖屏纵列坐标系），技能模块只做纯粒子演出，不写结算。
  - **触发源**：玩家/盟友/敌方吟唱 `castingAbilityId`/`pendingAbilityId`（即播 `feedback.castRing`）；开战/进入斗法首帧为 0 号位装配心法的单位触发一次内功心法周天护体演出（`playInternalArtIntro`）；`recentCombatEvents` / `duel.events` 事件流驱动全部主动技（同拍多目标聚合、吸血自疗排重、`allAllies`/`lowestHitpointsAlly` 零伤辅疗目标展开）、变招踏云、特质事件（`trait.xuyi`/`trait.ranhun`）、天雷/血煞阵盘反击 `.proc` 及普攻/暴击/闪避；消耗品冷却跃迁与战内 Buff 同步驱动 6 种丹药、雷击符与 4 种常驻阵盘启停；全部按 signature 防重，未知 `abilityId` 回退 `feedback.burst`。
  - **结算边界**：伤害跳字/血条碎条/权威受击震颤/出手动作由服务端快照驱动的既有组件（`ArenaResource`/`ArenaActor`）承担；生产模式下引擎自动屏蔽演示性 `floatText`/`defeat`/`revive` 状态类突变，绝不篡改真实战斗状态。
  - **批次时序与击中帧锁步**：服务端按资源自然窗口（默认 5 秒）批量结算，一次快照可能携带窗口内多次出手。`frontend/src/game/combatFeedback.ts` 以稳定事件键（不随数组下标漂移）去重，并把同一批新事件压缩到 520ms 预算内按出手先后重放、同刻多段连击按 110ms 错峰；`ArenaActor` 的出手/受击/闪避与 `ArenaResource` 的浮字、血条落地共用该时间轴——有事件承接的掉血一律等击中帧（普攻 200ms / 施法 280ms）与数字同时落地，只有 DoT/反伤等无事件掉血才即时保底；浮字上限 24 条，伤害数字至少保留 1 点量级；连续浮字按当前仍活跃跳字的二维占位动态分配水平车道与纵向错位，避免密集命中叠在同一点，数字本体采用约 1px 细描边与轻投影保证复杂背景可读。灵力条只对消耗产浮字、不产切片，单位阵亡后冻结演出，尸体阵容保留战斗末值（`mp` 不再清零）。
  - **普攻与受击变体**：常态攻击/暴击/撞击复用共享 `vfx/feedback.js`；其中 `feedback.attack` 内置五式通用招式轮换（`0` 断岳斜劈 / `1` 惊鸿逆撩 / `2` 穿云疾刺 / `3` 残月横扫 / `4` 双绝交错，不区分武器与怪物，由 `CombatVfxRuntime` 按 `canonicalAttackerKey` 递增 `attackerKey`/`attackVariant` 独立推进连段，亦支持显式传入 `ctx.attackVariant`）；气血下降的局部反馈复用 `ArenaActor` 与 `expedition.css` 的 `.arena-impact-fx`。逐项查看使用画廊演武控制台。
  - **尸体消散**：波次清空转入搜寻相位后服务端即清空 `enemies[]`，`CombatArena` 缓存战斗相位末帧敌方阵容继续以尸体形态（`is-dead`、不可交互）展示至寻敌倒数 1 秒，到点调 `CombatVfxRuntime.playCorpseDissipate()` 对全部 `.arena-actor--enemy` 播 `feedback.defeat` Canvas 残魂碎片与灵雾，槽位 CSS 淡出（`arena-corpse-dissipate` + `--corpse-fade-ms`）同步收束至新一波入场。
  - **后台防积压与可见性基线同步**：`useCombatVfx`、`CombatVfxRuntime`、`core.js` 生产模式及 `ArenaActor`/`ArenaResource` 均接入页面页签隐藏态（`hidden`）与浏览器标签页可见性（`document.visibilityState`）联合门控；切至其它页签或浏览器切后台时立即停用调度并调用 `clearBattle()` 清空在途定时器/rAF/粒子/法阵，期间抵达的事件经 `markHandledCombatEvents` 静默推进基线；恢复可见时按最新快照重建基线（仅恢复实时吟唱与常驻阵盘，绝不补播切走期间积累的历史特效或动作）。
  - **左上角「特效」切换胶囊与无动画模式**：`CombatArena` 顶部左侧操作区（`.combat-arena-top-actions-left`）提供紧凑「特效」切换胶囊（`.combat-vfx-toggle`），状态由 `useCombatVfxStore` 持久化至 `localStorage`（`daohua.combatVfxEnabled`）。关闭时 `.combat-arena-shell.is-vfx-disabled` 立即停用 Canvas 双层覆盖层、角色出招/受击/闪避动作、血条断裂切片、尸体消散动画及暴击/破招光效标签，去除击中前摇等待，仅保留简洁正常的伤害/治疗/闪避数字飘字与常规血蓝/行动读条推进。
- **模块源码**：[`frontend/src/vfx/`](../../frontend/src/vfx/)（`pixelCore.ts` / `pixelModules.ts` / `pixelAdapter.ts` / `engine.ts` PixelFX V2 TS 门面 · `useCombatVfx.ts` React 全通道桥接 · `index.ts` 运行时与锚点/常驻阵管理 · `vfxRouting.ts` 纯规则映射）与 [`frontend/src/game/combatVfxStore.ts`](../../frontend/src/game/combatVfxStore.ts)；**脚本真源** [`docs/design/战斗演武画廊/v2/`](../../docs/design/战斗演武画廊/v2/)
- **样式文件**：[`frontend/src/styles/vfx.css`](../../frontend/src/styles/vfx.css)（`.vfx-ground-overlay`/`.vfx-stage-overlay`/`.pixelfx-canvas`/`.combat-vfx-toggle`/`.is-vfx-disabled`/顶栏层级保护）
- **接入方式**：`CombatArena` shell 挂 `ref` + 渲染 `<div className="vfx-ground-overlay"/>` 与 `<div className="vfx-stage-overlay"/>` + `useCombatVfx(shellRef, overlayRef, groundOverlayRef, { hidden, enabled })`；返回值是运行时 ref，供快照调度之外的一次性演出（尸体消散）主动触发。
- **注意**：`vite.config.ts` 的 `server.fs.allow: ['..']` 为 dev server serve 仓库根共享脚本所必需，勿删。

---

## 28. 讨伐行动节点生态面板 (CombatEcologyPanel)

- **适用场景**：
  - 讨伐/战斗行动配置弹窗（`ActionModal`）内的当前地点妖兽生态展示区：主体为怪物**图标瓦片网格**（立绘 + 生命层次角标 + 等级底标），**悬停**弹简要信息卡（生命层次徽记、境界·等级·等阶副标、气血/攻击威能/护甲三行核心值），**单击**弹详细信息卡（六维属性、攻速间隔、消耗预算、出没周期、击杀收益、施展功法与掉落物胶囊）。
  - **双层浮层嵌套结构**：外层 `FloatingPopover trigger="click"`（详卡，`placement="bottom"`）包内层 `FloatingPopover trigger="hover" interactive={false}`（简卡，`placement="top"`），均 `displayContents` 锚定同一瓦片按钮——hover 与 click 分侧展开互不遮挡，对齐 `InventoryItemCell` 既有嵌套模式。
  - **数据源即节点生态**：取静态目录 `maps[world.mapId].nodes[world.nodeId]` 的 `monsters`/`eliteEnemies`/`bossEnemies`（服务端 `StaticGameCatalogMapper.ToNode` 按节点 `encounterIds` 预解析的 `CombatantDefinition` 全字段），与服务端 `ResolveCombatEncounter` 实战遭遇同根同源；行进中或节点无生态时回退行动钉死 `combatEncounterId` 的遭遇怪群，禁止再按行动遭遇常驻展示。
  - **行动名按驻留地点本地化**：`localizeActionDisplayText(text, world, maps)`（`frontend/src/game/ids.ts`）把行动名/描述中内嵌的当前地图名替换为当前节点名（「讨伐 青云仙山」→「讨伐 漱玉溪」）；行进中（`nodeId=null`）不替换。已统一接入 `ActionCard`、`ActionModal`、行动队列显示名与 `CombatArena` 各显示点。
- **组件源码**：[`frontend/src/components/CombatEcologyPanel.tsx`](../../frontend/src/components/CombatEcologyPanel.tsx)
- **样式文件**：[`frontend/src/styles.css`](../../frontend/src/styles.css) (搜索 `.combat-ecology-panel`, `.ecology-monster-tile`, `.ecology-monster-rank`, `.ecology-monster-level`)

---

## 29. 设置页布局模板（左栏分类导航 + 分组设置行）

- **适用场景**：
  - 游戏设置中心及一切「多分类偏好/账号管理」页面：`.settings-layout` = 左侧竖排分类栏（`.settings-nav`，`.settings-nav-item` 图标格 + 楷体标签 + 金色内描边高亮，分类图标经 `SETTINGS_NAV_ICONS` 内联 SVG 按分类键注册）+ 右侧限宽 640px 的 `.settings-content` 内容列（`role="tablist"`/`role="tab"`/`role="tabpanel"` 语义齐备）。
  - 分组卡片 `.settings-group`（金色左边条小标题 `.settings-group-title`）内统一使用 `.setting-row`「`.setting-text`（`.setting-label` + `.setting-desc`）| 控件/`.setting-value`」设置行，行间虚线分隔；危险操作分组加 `.settings-group--danger`（红调边框与标题）。「隐私」(`privacy`) 子页签复用 `.settings-group` + `.setting-row` + `.presence-options` 控制角色名片非同队配装可见性（默认开放，对同队固定保持开放）。
  - 账号资料卡 `.settings-profile`（立绘 `.settings-profile-avatar` + 道号/序号 `.settings-profile-name` + 账号 `.settings-profile-meta` + 改名/冷却入口）；账号安全分组承载修改密码入口（`.inline-modify-btn` + `ChangePasswordModal`）；分段选项按钮复用 `.presence-options`。
  - 「形象」独立分类页：`.avatar-selection-grid` 内排列 `.avatar-tile` 紧凑瓦片（`.avatar-tile-icon` 立绘 + `.avatar-tile-name` 名称，选中态金色边框），扩展形象只需在 `AVATAR_OPTIONS` 追加条目。
  - **移动端（≤960px）自动降级**：左栏分类栏变顶部横向滚动分类条（active 态改下划线；`align-self: start` + 布局 `align-content: start` 防止网格行被剩余空间撑高），内容列解除限宽。
- **组件源码**：[`frontend/src/components/SettingsPage.tsx`](../../frontend/src/components/SettingsPage.tsx)
- **样式文件**：[`frontend/src/styles.css`](../../frontend/src/styles.css) (搜索 `.settings-layout`, `.settings-nav-item`, `.settings-group`, `.setting-row`, `.settings-profile`, `.avatar-tile`, `.modal-form-`)

---

## 30. 运维监控面板外壳与展示原语（Ops Panel）

- **适用场景**：
  - **运维监控后台页面**（路由 `/ops` 或动态随机路径 `/ops-<hex>`，按需懒加载分包）：`OpsApp` 提供「独立密码登录门禁页 + 顶部状态条 + 左侧竖排分组导航 + 内容区」外壳，视图涵盖概览 / 健康 / 调度 / 计算 / 日志 / 玩家 / 会话 / 存储 / 账号检测 / 盘口 / 挂单 / 成交 / 市场指标 / 系统下单 / 配置 / 运维操作。
  - **通用运维展示原语**（`opsUi.tsx`，任何后台或诊断页可直接复用）：
    - `OpsCard` 卡片容器（标题 + 右上角附加区）、`OpsStatGrid` + `OpsStat` 指标卡网格、`OpsTable` 通用数据表格（`OpsColumn<T>` 定义列，`numeric` 列右对齐等宽数字）、`OpsKeyValues` 键值清单、`OpsPill` 语义胶囊（`OpsTone` 七色）、`OpsAsyncView` 加载/失败/内容三态。
    - `useOpsData(load, deps, intervalMs)` 数据 Hook：首次加载 + 可选轮询 + 手动重试；每次加载新建 AbortController 并在卸载或重载时中止上一次请求，避免旧响应覆盖新数据。
    - 格式化辅助：`formatBytes` / `formatDuration` / `formatNumber` / `formatTime` / `formatMillis`；枚举中文化 `levelLabel` / `presenceLabel` / `healthLabel` 与色调 `levelTone` / `healthTone`。
  - **面板数据客户端**（`opsClient.ts`）：自动解析当前路由前缀（`/ops` 或 `/ops-<hex>`），`opsGet` 只读与 `opsPost` 写操作统一附带 `X-Ops-Token` 密码头（密码存 `sessionStorage`，通过登录门禁页校验后写入，支持一键退出锁定）。
- **复用约定**：颜色与控件外观全部取自 `frontend/src/styles.css` 游戏主题变量；面板只补充结构样式 `ops.css`（`.ops-*` 前缀），不新造配色体系。写操作统一经 `ConfirmDialog` 二次确认。
- **组件源码**：[`frontend/src/ops/`](../../frontend/src/ops/)（`OpsApp.tsx` 外壳 · `opsUi.tsx` 原语 · `opsClient.ts` 客户端 · `views/` 视图分组）
- **样式文件**：[`frontend/src/ops/ops.css`](../../frontend/src/ops/ops.css) (搜索 `.ops-root`, `.ops-topbar`, `.ops-nav`, `.ops-card`, `.ops-stat`, `.ops-table`)
- **设计真源**：[`docs/backend/ops-panel.md`](../backend/ops-panel.md)

---

## 31. 显示主题与配色 (Theme)

- **适用场景**：设置 → 显示的浅色/深色分段选择；各页面、公共组件、弹窗与 Portal 使用同一根节点主题（含配色与主题字重），默认浅色并在当前浏览器保存。
- **设置入口**：[`frontend/src/components/SettingsPage.tsx`](../../frontend/src/components/SettingsPage.tsx)（沿用 `settings-group` 与 `presence-options`）。
- **首屏恢复 / 状态**：[`frontend/public/theme.js`](../../frontend/public/theme.js)、[`frontend/src/game/themeStore.ts`](../../frontend/src/game/themeStore.ts)。
- **统一配色样式**：[`frontend/src/styles/theme.css`](../../frontend/src/styles/theme.css)。

---

## 32. 万象图鉴与百科展示模板 (Codex Page · Compendium Layout)

- **适用场景**：
  - **万象图鉴主页面**（六大分类：天地材料、技艺配方、建筑图谱、功法神通、大世界妖兽、特质志）：整合全景收集度进度胶囊、一级分类页签 + 二级多维 Toggle 筛选栏（见 §5）、未解锁条目的暗墨置灰与锁头遮罩。
  - **悬浮卡片解锁条件**：统一条目 Hover 悬浮卡（`FloatingPopover` + `FloatingInfoCard`），在卡内显著位置挂载 `.codex-unlock-condition-pill`，统一注明对应解锁方式（境界等级、秘籍研读、妖兽讨伐降服）。
- **组件源码**：[`frontend/src/components/CodexPage.tsx`](../../frontend/src/components/CodexPage.tsx)
- **样式文件**：[`frontend/src/styles/codex.css`](../../frontend/src/styles/codex.css)
- **设计真源**：[`docs/design/总纲/23-万象图鉴与解锁机制.md`](../design/总纲/23-万象图鉴与解锁机制.md)

---

## 33. 节点公共建筑卡片与工程角标模板 (Node Building Card)

- **适用场景**：
  - **地图附近面板公共建筑卡片**（`NearbyPanel.tsx`）：
    - **右上角工程状态角标**（`.building-corner-badge`）：针对处于施工期的公共建筑，右上角挂载专属状态徽标，解决列表层级状态不明显问题。
      - 建造中（`level === 0 && targetLevel > 0`）：`.is-constructing` 琥珀金色调微光胶囊（`#fbbf24`），文字为「建造中」；
      - 升级中（`level > 0 && targetLevel > 0`）：`.is-upgrading` 灵气紫色调微光胶囊（`#c084fc`），文字为「升级中」。
    - **加成状态视觉分层**：
      - 已建成建筑（`level > 0`）：金色高亮 `.building-card-bonus-tag` 呈现当前实际生效加成；
      - 未建成/建造中建筑（`level === 0`）：使用 `.building-card-bonus-tag.is-pending` 次级文本色，文案前缀统一规范为「建成生效: ...」，杜绝未建成时显示金色数值误导玩家以为加成已提前生效的视觉冲突。
    - **工程进度与材料投入引导**：在建建筑卡片展示 `材料 X% · 工期 Y%`，材料未满时右侧显示 `.building-card-progress-hint`（「待投材料」），直接引导玩家交互。
- **组件源码**：[`frontend/src/components/NearbyPanel.tsx`](../../frontend/src/components/NearbyPanel.tsx)
- **样式文件**：[`frontend/src/styles/expedition.css`](../../frontend/src/styles/expedition.css) (搜索 `.building-corner-badge`, `.building-card-bonus-tag.is-pending`, `.building-card-progress-wrapper`)
- **设计真源**：[`docs/design/总纲/09-节点公共建筑系统.md`](../design/总纲/09-节点公共建筑系统.md)

---

## 34. 本地离线确定性战斗模拟器 (Combat Simulator Modal)

- **适用场景**：
  - **战斗推演与数值验证**：在战场顶部操作区（「战斗统计」按钮旁）提供「模拟器」常驻入口，唤起战斗预演模态（`Modal` large，顶层拆分为「配置」与「结果」，配置区双列、≤960px 单列自适应）；
  - **会话级内存缓存**：经 [`simulatorStore.ts`](../../frontend/src/game/simulator/simulatorStore.ts) (`useSimulatorStore`) 在页面生命周期内持续缓存参演成员、环境快照、目标节点与难度/时长/种子、页签位置、属性预览及已完成结果；关闭弹窗仅调用 `cancelRun()` 取消在途批次，不会丢失配置与上一次完成结果（工具栏提供「重置为当前角色」显式清零）；
  - **参战阵容装配与五子页签**：支持 1~5 人阵容与一键导入本人/同队队友，配置区细分为 5 个子页签：
    1. `基础与特质`：展示/编辑名号、境界下拉选择（`1..127` 级全境界直接可选）、整数战斗经验（`combatExperience`）、复活策略、灵根、六维点数（`0..381` 整数编辑并经 `getRootPointsForExp` / `getRootCumulativeExpForLevel` 与累计经验无损互转）与特质（无道韵容量与解锁限制）；移除手写气血/灵力与下次回复秒数输入框，推演时按当前配置与境界解析出的上限满血满蓝入场并在「详细属性」页签预览；
    2. `详细属性`：独立子页签复用 `CombatAttributePanel` 展示经本地同构 TS 内核 `resolveProfiles` 解析的完整战斗属性（含目标节点建筑/阵法环境增益）；
    3. `装备`：复用右侧 `EquipmentPanel` 六部位三栏 `.equipment-stage`（左：武器/头部/下装；中：`CharacterAvatar` + `RealmBadge`；右：副手/衣服/饰品；不放生活工具），点击呼出 `ItemGridPicker` (`ignoreQuantity`) 选择配表全部装备（无背包与境界限制），舞台下方提供全装备 `+0~+20` 强化步进条及多饰品增补管理；
    4. `功法`：复用战斗详情 `CombatLoadoutPanel` 的 `.combat-slot-grid--abilities` 五槽布局（0 号内功 + 1~4 号神通）+ `ConditionedTile` + `AbilityGridPicker`（可选配表全部功法、同招式互换去重）+ `CombatTriggerEditor`，下方配置条支持自由调节 `1~127` 级（同步更新 `abilityExperiences`）及直击施法条件；
    5. `消耗品`：复用战斗详情 `AutoUseSlotGroup` 双组 6 槽布局（药品 0~2 + 通用 3~5）+ `ItemUseSlot`（`ignoreQuantity`）+ `ItemGridPicker`（`ignoreQuantity`）+ `CombatTriggerEditor`，与背包数量彻底解耦（隐藏库存角标与缺货置灰、无数量框），仅配置物品、启停与触发条件；
  - **高信息密度目标与参数区**：右栏「目标地点」将标题/已选数/区域筛选/全选清空压缩至顶部工具条并采用多列紧凑网格（卡片仅保留地名与 `加成×N` 徽记，完整环境加成与所属区域改为悬停复用 `FloatingPopover` + `FloatingInfoCard` 惰性展示），「难度」（默认/T1~T5 + 全选/仅默认）与「模拟时长」「随机种子」分别单行紧凑排列（移动端自动折行）；通过 Worker `listCombatNodeIds` 复用引擎 `resolveCombatAction` 的行动匹配规则，严格筛选具备讨伐行动的战斗节点与所属地图（自动排除无讨伐行动节点与纯非战斗地图）；
  - **综合报表展示（真实修为口径）**：
    - 修为总计与速率统一取纯净产出的真实修为 `lifetimeExperience`（剥离居底蕴 3 倍燃烧增幅且不受境界修为上限截断），完整呈现战斗经验、六维经验、遭遇/轮次/击杀（普/精/首领）/死亡、战利品与冻结行情净估值、Buff/冷却残留及事件日志与 `DroppedEventCount`；全表大型数值统一复用 `UnitNumber`（中文单位 + 悬停 4 位中文分段明细）。
    - **高信息密度对比页**：顶部「最高地点」卡片压缩为单行条带，移除地点表中的「建筑加成」列（悬停地点单元格复用 `FloatingPopover` + `FloatingInfoCard` 惰性展示所属区域与建筑/阵法/拥挤加成）及冗余「时长」显示，支持「场次/时」（讨伐成功完成场次速率）「修为/时」「六维/时」「净估值/时」「死亡」五项指标点击排序及正倒序切换。
    - **可搜索详细页与五行占比**：顶部全部地点改用复用 `FloatingPopover` 的可搜索下拉框（按地点/区域/难度筛选）；总览保留「击杀」并独立展示「场次/时（完成 N 场）」；「伤害与承伤」页签切换为每秒均值（`/s`），区分物理/术法/真伤三段占比条与治疗速率，悬停伤害或承伤单元可通过 `FloatingPopover` 展示五行占比（金/木/水/火/土/无属性）。
    - **详情页战斗效率实时条（`CombatHeaderRateBar`）**：位于主界面「详情」页头部右上角「统计」按钮旁，仅当当前队首行动为战斗任务且存在进行中战报 `duel.currentReport` 时展示，复用 `calculateBriefStats` 与 `UnitNumber` 实时呈现金/青/红三色装饰胶囊（`灵石/日`、`修为/日`、`场/时`）。
    - **详情页竖屏全屏专注按钮（`.combat-detail-expand-btn`）**：仅在 `@media (orientation: portrait)` 下出现于 `CombatDetailsPage` `.combat-detail-panel-header` 第一行最右侧（≤640px `.combat-detail-header-actions` 折行时不随之下移），切换 `.is-combat-detail-expanded` 令详情面板全屏铺满（`z-index: 55` 覆盖顶栏与底部导航、高于其下的界面但低于 `Modal`/`FloatingPopover`/`TutorialOverlay`/`Notice`），详细交互口径见 [总纲 §13.1.2](../../docs/design/总纲/13-前端UI设计系统与修仙交互规范.md)。
  - 主弹窗容器：[`frontend/src/components/simulator/CombatSimulatorModal.tsx`](../../frontend/src/components/simulator/CombatSimulatorModal.tsx)
  - 会话状态缓存：[`frontend/src/game/simulator/simulatorStore.ts`](../../frontend/src/game/simulator/simulatorStore.ts)
  - 阵容编辑：[`frontend/src/components/simulator/SimulatorProfileEditor.tsx`](../../frontend/src/components/simulator/SimulatorProfileEditor.tsx)
  - 报表展现：[`frontend/src/components/simulator/SimulatorResults.tsx`](../../frontend/src/components/simulator/SimulatorResults.tsx)
- **推演真源**：浏览器本地纯 TypeScript 同构实战引擎（`frontend/src/game/simulator/engine/`，经 `frontend/src/game/simulator/simulatorBridge.ts` 调度专用 module Worker `simulatorWorker.ts` 执行，配表通过 `import('./data/simulatorCatalog.json')` 懒加载，移动端限制单 Worker 并发、取消即 terminate）
- **配表产物**：`frontend/src/game/simulator/data/simulatorCatalog.json`（`scripts/gen-simulator-catalog.mjs` 从 `config/game-data/` 确定性派生，gitignored）
- **样式文件**：[`frontend/src/styles/wasm-simulator.css`](../../frontend/src/styles/wasm-simulator.css)

---

## 35. 特质长条展示与抽卡交互组件 (TraitBarItem & AwakenResultModal)

- **适用场景**：
  - **觉醒石选池**：原背包确认弹窗复用 `Modal`、`QuantitySelector` 与选项胶囊，在确认前多选主标签并显示候选数；弹窗与背包共用只读待查按钮 -> [`InventoryItemCell.tsx`](../../frontend/src/components/InventoryItemCell.tsx)、[`AwakeningSettlementButton.tsx`](../../frontend/src/components/AwakeningSettlementButton.tsx)、[`traitCatalog.ts`](../../frontend/src/game/traitCatalog.ts)
  - **觉醒石抽取结果展示**（`mode="awaken"`：特质名称、抽中数量 `×N`、品阶边框色彩与微光、新觉醒 `NEW` 斜角标、每秒 5 个逐个弹现动效、Hover 查看完整效果浮层） -> `AwakenResultModal`, `TraitBarItem`
  - **内视特质面板配置**（`mode="insight"`：名称、等级 `Lv.N`、底部升级经验细横条且 Hover 展示详细升级经验文本、面板内联直接点击装备/卸下无须二级弹窗） -> `InsightPage`, `TraitBarItem`
  - **万象图鉴特质志**（`mode="codex"`：按品阶、主/副标签和收录状态筛选，展示点数及当前领悟状态与等级）；共有特质详情通过 `TraitInfoCard` 展示主、副标签 -> `CodexPage`, `TraitBarItem`
- **组件源码**：
  - [`frontend/src/components/TraitBarItem.tsx`](../../frontend/src/components/TraitBarItem.tsx)
  - [`frontend/src/components/AwakenResultModal.tsx`](../../frontend/src/components/AwakenResultModal.tsx)
- **样式文件**：[`frontend/src/styles.css`](../../frontend/src/styles.css) (搜索 `.trait-bar-item`, `.awaken-result-*`, `.insight-panel--traits`)

---

## 36. 前端渲染性能约定（高频路径必读）
> 本节不是组件，而是**高频渲染路径的实现纪律**。凡是「每条服务端补丁都会跑」或「每个指针事件都会跑」的代码，必须满足以下四条，否则会与画面结果无关地空烧主线程。

1. **手势/动画驱动的几何变换一律命令式写 DOM，不进 React state**
   - 拖拽、滚轮缩放、运镜补间这类**每帧或每事件变化**的 `transform`，直接写 `element.style.transform`，只在**手势收尾**（`pointerup`、滚动静默 120ms、动画结束）把终值回填 `useState`。
   - 该属性**必须从 JSX `style` 中移除**：一旦 React 仍拥有它，任何补丁重渲染都会把手势中的视口拽回旧值。
   - 读取点（拖拽起点、缩放锚点、按钮）统一读 `ref`，不要读 state（手势期间 state 是旧值）。
   - 范例：[`WorldMapPanel`](../../frontend/src/components/WorldMapPanel.tsx) 的 `writeViewport` / `commitViewport` / `scheduleViewportCommit`；进度类另见 `useSmoothProgress`（WAAPI 合成器动画）。

2. **不进 React 的时钟：文本用 `textContent` + 内容比对**
   - 0.1s 精度的倒计时用 100ms `setInterval` 直接写 `textContent`，值未变化不落 DOM（见 `useSmoothProgress`、`ActionCountdownBadge`、`AbilityCooldownOverlay`）。禁止用 `setState` 驱动整块面板每秒重渲染。

3. **zustand selector 内禁止做 O(n) 建表**
   - selector 在**每次状态通知**都会重跑，且被每个订阅组件各跑一次。需要 Map/聚合时，用 `game/ids.ts` 的**按引用缓存**范式（`getItemMap` / `getEquipmentMap` / `getOccupiedEquipmentCounts`）：入参引用不变即直接返回同一张表，未命中才重建。
   - 同理，列表排序不要依赖高频切片：把 memo 拆成「重计算（配表 + 数据集）」与「轻过滤（占用/状态）」两阶段，见 [`RightSidebar`](../../frontend/src/components/RightSidebar.tsx) 的 `sortedGroups` / `groups`。

4. **常驻面板惰性挂载，首次可见才构建**
   - 非首屏页签的大体量面板（全图索引、观测器、测量）用 `hasBeenVisible` 范式延迟挂载，此后常驻不卸载（保留用户状态），范例见 `CombatDetailsPage`（战场）与 `MapPage`（大地图）。

---

## 37. 全局 Typography 排版与字号设计规范 (Design Tokens)

所有组件与样式**严禁散落硬编码像素值**（如 `11px`、`12px`、`13px`），更禁止随意书写微调离散值（如 `10.5px`、`11.5px`、`12.5px`、`0.85rem`）。凡定义字号，必须统一使用 `frontend/src/styles.css` `:root` 中声明的标准 Design Tokens。

### 37.1 阶梯尺度与语义功能查找表

| 尺度 Token | 像素等值 | 语义功能 Token | 规范适用场景（什么情况下使用） |
| :--- | :--- | :--- | :--- |
| `--text-3xs` | `8px` | `--font-size-micro` | 极小装备强化角标 (+20)、紧凑压缩微标 |
| `--text-2xs` | `10px` | `--font-size-badge` | 胶囊角标、状态微标签、进度条百分比微字、材料堆叠数量标签 |
| `--text-xs` | `11px` | `--font-size-caption` | 属性名 Label、次要提示副文本、Hover 浮层小字（配合 `--text-dim`） |
| `--text-sm` | `12px` | `--font-size-sub` | 列表项、日志消息正文、次级按钮、副卡片内容、下拉框选择项 |
| `--text-base` | `13px` | `--font-size-body` | 紧凑正文、主要按钮、选择器选项、Tab 页签、表单输入框 |
| `--text-md` | `14px` | `--font-size-regular` | 页面基准正文、全局 `body` 默认字号 |
| `--text-lg` | `16px` | `--font-size-title` | 卡片标题、模块二级小标题、金币与灵石重点金额高亮 |
| `--text-xl` | `18px` | `--font-size-header` | 页面级主标题、全屏/大模态弹窗 Header、境界突破标题 |
| `--text-2xl` | `20px` | `--font-size-display` | 核心大标题、核心境界大字 |
| `--text-hero` | `24px` | `--font-size-hero` | 战场特大暴击跳字、开卷立绘震撼大字 |

### 37.2 字重与字体规范联动
- **标准字重**：`font-weight: var(--font-weight-regular)` (暗色 400 / 浅色 600)、`font-weight: var(--font-weight-medium)` (暗色 500 / 浅色 600)。
- **等宽数值字体**：`font-family: var(--font-number)` / `var(--font-numeric)`（数字、收益率、坐标、时间倒计时一律使用）。
- **仙侠古典楷体**：`font-family: var(--font-kaiti)`（境界名、功法卷轴、空槽提示等古典仙侠语境）。

---

## 38. 顶栏社区外链与快捷操作组 (Topbar Actions & Community Links)

- **适用场景**：
  - **横版顶栏右上角快捷操作组**（`.topbar-actions`，常驻深浅色切换按钮 `<TaijiToggle />`，并在其左侧集成 QQ 交流群、GitHub 源码仓库与 GitHub 游戏安装包下载三枚修仙微光圆形按钮） -> `TopbarCommunityLinks`
  - **官方 QQ 交流群图标按钮**：点击优先调用 Clipboard API 将群号 `940886387` 复制到剪贴板（非安全上下文降级），并唤起全局提示气泡 `setNotice`；鼠标悬停通过 `FloatingTooltip`（`tone="gold"`）展示群号及点击复制说明。
  - **GitHub 源码仓库与安装包下载外链按钮**：分别安全新窗口跳转（`target="_blank" rel="noopener noreferrer"`）至代码主页及 Releases 发布页；鼠标悬停通过 `FloatingTooltip` 展示简练说明。
  - **响应式视口规则**：在横版（宽屏/桌面端）常驻呈现；竖屏移动端（$\le 960\text{px}$）自动隐藏外链按钮，保留纯粹顶栏道号展示空间。
- **组件源码**：[`frontend/src/components/TopbarCommunityLinks.tsx`](../../frontend/src/components/TopbarCommunityLinks.tsx)
- **样式文件**：[`frontend/src/styles.css`](../../frontend/src/styles.css) (搜索 `.topbar-actions`, `.topbar-link-btn`)，浅色主题见 [`frontend/src/styles/theme.css`](../../frontend/src/styles/theme.css)

- **侧栏可折叠二级导航**：技艺与同道使用同一 `nav-group` / `nav-sub-menu` 模板；入口与状态见 `frontend/src/App.tsx`、`frontend/src/uiStore.ts`，样式见 `frontend/src/styles.css`。

---

## 39. 大世界地图等比画布与节点图像牌匾 (WorldMapPanel & Node Icons)

- **适用场景**：
  - **大世界等比基准像素画布与无畸变重投影**：统一采用 `WORLD_UNIT_X = 14`、`WORLD_UNIT_Y = 10`（`100 × 100` 世界单位恒定等于 `1400 × 1000` 基准像素，固定 7:5 比例）与舒适视野（`820 × 560`）自动拉近聚焦，通过外层画布单一 `translate(panX, panY) scale(fitScale * relativeZoom)` 变换保证全 DPI/浏览器缩放下的相对构图与节点净空一致，容器尺寸变化时通过 `reprojectViewportOnResize` 保持焦点与相对缩放比 -> `WorldMapPanel`, `worldMapVisibility.ts`
  - **节点地标图像与翻倍修仙古匾**：采用翻倍尺寸（`--text-xl` 楷体字号、双层金线内衬）古风牌匾，支持无图纯牌匾与有图「上方折角灵境图像（`96 × 68`）+ 下方名称牌匾」双形态自动切换（基于 `frontend/src/assets/nodes/<nodeId>.{webp,png,svg}` 自动发现，`node.zongmen.*` 可回退 `node.zongmen`）；显式透传 `nodeId`，保留含妖王地点的朱红警示边框，并在顶部 `.world-map-node-badges` 按序显式展示「交界 / 精英 / 妖王」节点角标（`gatewayBadge` / `rankElite` / `rankBoss`），同时玩家驻留任一带角标节点时箭头自动抬升防遮挡 -> `MapNodeButton`, `resolveNodeIconUrl`
- **组件源码**：
  - [`frontend/src/components/WorldMapPanel.tsx`](../../frontend/src/components/WorldMapPanel.tsx)
  - [`frontend/src/components/worldMapVisibility.ts`](../../frontend/src/components/worldMapVisibility.ts)
  - [`frontend/src/game/nodeIcons.ts`](../../frontend/src/game/nodeIcons.ts)
  - [`frontend/src/game/zongmenMap.ts`](../../frontend/src/game/zongmenMap.ts)
- **资源目录**：`frontend/src/assets/nodes/`（构建期按独立资源缓存，不内联 base64）
- **样式文件**：[`frontend/src/styles/expedition.css`](../../frontend/src/styles/expedition.css)（搜索 `.expedition-content`, `.world-map-node`, `.world-map-node-media`, `.world-map-node-plaque`, `.world-player-marker`），浅色主题覆盖见 [`frontend/src/styles/theme.css`](../../frontend/src/styles/theme.css)

---

## 40. 全服排行榜视图模板 (LeaderboardPage)

- **适用场景**：
  - 全服 12 榜（境界 / 技艺 7 门 / 道行 / 灵石 / 宗门 / 斗法）整点快照浏览与本人排名定位，收拢于桌面侧边栏「其他」分组与移动端「更多」分组（页签 `leaderboard`）。
  - 复用 `OptionToggle` / 二级榜签栏 + 技艺子切换条 + 榜行列表（前三名次徽标 + `CharacterAvatar` + 道号/宗门前缀 + `RealmBadge` + `ValuationHoverTarget` 道行分项悬停）+ 「我的名次」常驻卡片 + 顶部快照时间/整点倒计时与手动刷新钮；点击玩家行通过 `useSocialStore.getState().requestPlayerCard(playerId)` 唤起 `PlayerCardModal`。
- **组件源码**：[`frontend/src/components/LeaderboardPage.tsx`](../../frontend/src/components/LeaderboardPage.tsx)
- **样式文件**：[`frontend/src/styles/leaderboard.css`](../../frontend/src/styles/leaderboard.css)，浅色主题覆盖见 [`frontend/src/styles/theme.css`](../../frontend/src/styles/theme.css)

---

## 41. 更新日志视图与独立更新提示首次弹窗 (ChangelogPage & ChangelogNoticeModal)

- **适用场景**：
  - 浏览历次版本更新日志（收拢于桌面侧边栏「其他」分组与移动端「更多」分组，页签 `changelog`），以及新发布更新日志时面向玩家自动弹出单期公告窗口（`ChangelogNoticeModal`）。
  - 正文复用 `RichTemplateText`（[`EntityReference.tsx`](../../frontend/src/components/EntityReference.tsx)）与 `ValueText` 解析 `{{kind:id|label}}` 词条，直接悬浮查看万象图鉴同款详情。
  - **独立更新提示机制**：基于 [`changelog.ts`](../../frontend/src/data/changelog.ts) 中日志条目的可选 `noticeId` 字段判定是否需要首次弹窗，与游戏版本检查 `CLIENT_VERSION` 完全解耦；客户端把已关闭的 `noticeId` 持久化至 `localStorage`（`daohua.changelog.dismissedNoticeIds`），确保仅发布代码热修复而未新增更新提示记录时不会重复打扰玩家；弹窗等待 `catalogReady && hasReceivedSnapshot && tutorialStep >= TUTORIAL_DONE` 后挂载，避免与新手引导遮罩互抢。
- **组件源码**：
  - [`frontend/src/data/changelog.ts`](../../frontend/src/data/changelog.ts)
  - [`frontend/src/components/EntityReference.tsx`](../../frontend/src/components/EntityReference.tsx)
  - [`frontend/src/components/ChangelogPage.tsx`](../../frontend/src/components/ChangelogPage.tsx)
  - [`frontend/src/components/ChangelogNoticeModal.tsx`](../../frontend/src/components/ChangelogNoticeModal.tsx)
- **样式文件**：[`frontend/src/styles/changelog.css`](../../frontend/src/styles/changelog.css)，行内引用样式见 [`frontend/src/styles.css`](../../frontend/src/styles.css)（搜索 `.log-reference`），浅色主题覆盖见 [`frontend/src/styles/theme.css`](../../frontend/src/styles/theme.css)

---

## 42. 顶栏传书按钮与邮件中心独立弹窗 (`TopbarMailButton` & `MailModal`)

- **适用场景**：
  - **顶栏右上角常驻传书角标**（置于 `.topbar-actions` 内、`TaijiToggle` 正左侧，横竖屏均常驻展示；当 `unreadCount > 0 || claimableCount > 0 || forceRedDot` 时点亮朱红未读角标圆点，竖屏窄屏下自适应压缩左侧 `.realm-progress` 境界进度条宽度防重叠） -> `TopbarMailButton`
  - **高密度独立响应式传书弹窗**（基于公共 `Modal` 挂载于 `App.tsx` 顶层弹窗层、由 `uiStore.mailOpen` 驱动，不替换或卸载底层 `.main-content` 主视区与导航高亮；合并标题/总数微标/分段筛选与批量操作于紧凑顶栏；加载或空列表渲染全宽居中单一空态；横屏与矮横屏锁高双栏独立滚动，竖屏窄屏单栏列表↔详情钻取；提供 `RichTemplateText` 富文本正文、`ItemTile` + `ItemTooltipTarget` 紧凑横向附件卡、`ItemIcon` 列表内联附件预览、单封领取/一键领取、单封删除/删除已读与未领附件 `ConfirmDialog`/禁用保护） -> `MailModal`, `useMailStore`
- **组件源码**：
  - [`frontend/src/components/TopbarMailButton.tsx`](../../frontend/src/components/TopbarMailButton.tsx)
  - [`frontend/src/components/MailModal.tsx`](../../frontend/src/components/MailModal.tsx)
  - [`frontend/src/game/mailStore.ts`](../../frontend/src/game/mailStore.ts)
- **样式文件**：[`frontend/src/styles/mail.css`](../../frontend/src/styles/mail.css)（外层零滚动锁定、显式 SVG 尺寸防撑爆、深浅双主题 `[data-theme="light"]`、横屏/矮横屏与竖屏全响应式规则），物品格焦点锚点见 [`frontend/src/styles/selection-grid.css`](../../frontend/src/styles/selection-grid.css)

## 43. 修行指南与升级指引 (`HelpModal` / `RealmMilestoneModal`)

- **适用场景**：
  - 点击「其他 → 帮助」（竖屏「更多 → 帮助」）后，独立挂载全局大尺寸弹窗展示五章十四节高密度分点教程（不替换底层浏览视图，桌面端固定顶栏与左目录、右正文独立滚动；`<= 960px` 章节目录置顶为横向切换条、下方正文独立滚动）；
  - 支持关键词实时检索、`RichTemplateText` 实体词条悬浮/点击直达大地图（点击后自动收起弹窗）与各节一键直达对应玩法页签；
  - 首个引导会话不自动弹出帮助、更新公告与签到。真实升境后按序弹出简短操作指引，关口说明并入同一张卡。首次物品提示在储物袋内展示。
- **组件与数据源码**：
  - [`frontend/src/components/HelpModal.tsx`](../../frontend/src/components/HelpModal.tsx)
  - [`frontend/src/components/RealmMilestoneModal.tsx`](../../frontend/src/components/RealmMilestoneModal.tsx)
  - [`frontend/src/data/helpGuide.ts`](../../frontend/src/data/helpGuide.ts)
- **样式文件**：[`frontend/src/styles/help.css`](../../frontend/src/styles/help.css)（严格采用 `--text-*` 阶梯字号 Token，包含 `.help-modal.modal-shell` 外层零滚动锁定、`.help-content` 独立滚动容器、高密度分点卡片、内聚 `[data-theme="light"]` 明亮主题覆盖与 `<= 960px` 顶部横向目录响应式断点）

---

## 44. 纯字符双语终端挂机模式遮罩 (`TerminalIdleOverlay`)

- **适用场景**：
  - 从「设置 → 显示」一键进入铺满整个视口的黑客模拟器 / CMD 命令行监控终端视图（由 `uiStore.idleModeOpen` 驱动，挂载于 `App.tsx` 最顶层）；
  - 严格执行**零图像**（无 `<img>`/`<svg>`/`<canvas>`/Emoji）约束，右上角提供中英文直译模式一键切换（`uiStore.idleTerminalLang`，持久化至 `localStorage`），直观展示玩家真实境界修为（`Realm / Experience`）、气血灵力（`HP / MP`）、灵石功德底蕴（`Spirit Stones / Merit / Foundation`）、当前行动进度与剩余耗时预估、每日灵石/修为效率、纯字符实时战斗敌我血条、行动队列与自动消耗品库存余量、生活技艺进度及 `gameLogService` 实时纯文本掉落日志流；支持断线原地重连、压制底层 `Notice` 与自动弹窗，仅通过右上角退出按钮返回常规界面。
- **组件与纯逻辑源码**：
  - [`frontend/src/components/TerminalIdleOverlay.tsx`](../../frontend/src/components/TerminalIdleOverlay.tsx)
  - [`frontend/src/game/terminalIdleTelemetry.ts`](../../frontend/src/game/terminalIdleTelemetry.ts)
- **样式文件**：[`frontend/src/styles/terminal-idle.css`](../../frontend/src/styles/terminal-idle.css)

---

## 45. 斗法暂存区待入袋共享区块 (`StagedLootSection`)

- **适用场景**：
  - 凡 `duel.stagedItems` 非空时（不受当前队首是否仍勾选斗法、或已切至其他行动/空闲影响），统一展示待自动入袋的暂存物品总量、冻结态/待入袋徽章、批次数与下一批/全部到账实时倒计时，以及悬浮机制说明；
  - 统一复用于储物袋顶部（`InventoryPanel`，`variant="card"`）、记录页顶部（`RecordsPanel`，`variant="card"`）与行动统计面板斗法区（`StatsPanel`，`variant="inline"`）；无暂存物品时直接返回 `null` 且零定时器开销；物品胶囊复用 `ItemReference`，倒计时文本复用 `formatRemainingSeconds`。
- **组件与纯逻辑源码**：
  - [`frontend/src/components/StagedLootSection.tsx`](../../frontend/src/components/StagedLootSection.tsx)
  - [`frontend/src/game/stagedLoot.ts`](../../frontend/src/game/stagedLoot.ts)
- **样式文件**：[`frontend/src/styles/expedition.css`](../../frontend/src/styles/expedition.css)（搜索 `.staged-loot-*` / `.inventory-staged-loot`），浅色主题覆盖见 [`frontend/src/styles/theme.css`](../../frontend/src/styles/theme.css)

---

## 46. 道友攻略富文本渲染器与横竖屏独立创作工作台 (`GuideRichContent` / `GuideEditorModal`)

- **适用场景**：
  - 长文攻略安全排版展示（支持一至三级标题、加粗、引用、无序/有序列表、代码块、分割线、内置 `QqEmoji` 动态表情、颜文字、三种图片链接自动展开并复用 `ChatImageLightbox` 缩放、以及显式携带 `itemId` 的 `ItemReference` 物品胶囊） -> `GuideRichContent`
  - 全功能独立长文创作弹窗（桌面端分栏实时预览 / 竖屏全视口「编辑 / 预览」切换，集成 `ChatEmojiPicker`、分类颜文字选择器、本地图片上传/直链插入、紧凑搜索随身物品胶囊插入、付费灵石门槛设置、`localStorage` 草稿防丢与「保存/发布并发送到聊天」） -> `GuideEditorModal`
  - **传音攻略超链接胶囊 (`ChatGuideReference`)**：攻略查看页与编辑器均支持经 `buildGuideChatMarkup` + `shareToChat` 发送 `{{guide:postId:unlockPrice:title}}` 至当前聊天草稿；传音流内渲染为 `.chat-guide-link` 交互胶囊（带免费/灵石价格标识与 `FloatingTooltip`），点击经 `useUiStore.getState().navigateToGuidePost(postId)` 直达对应攻略详情。
- **组件与纯逻辑源码**：
  - [`frontend/src/components/GuidePage.tsx`](../../frontend/src/components/GuidePage.tsx)
  - [`frontend/src/components/GuideEditorModal.tsx`](../../frontend/src/components/GuideEditorModal.tsx)
  - [`frontend/src/components/GuideRichContent.tsx`](../../frontend/src/components/GuideRichContent.tsx)
  - [`frontend/src/components/ChatMessageContent.tsx`](../../frontend/src/components/ChatMessageContent.tsx)
  - [`frontend/src/game/guideMarkup.ts`](../../frontend/src/game/guideMarkup.ts)
  - [`frontend/src/game/chatMarkup.ts`](../../frontend/src/game/chatMarkup.ts)
- **样式文件**：[`frontend/src/styles/guide.css`](../../frontend/src/styles/guide.css)、[`frontend/src/styles.css`](../../frontend/src/styles.css)（搜索 `.chat-guide-link`）、[`frontend/src/styles/theme.css`](../../frontend/src/styles/theme.css)

---

## 47. 全服排行榜二值图腾与最高排名荣誉徽标 (`LeaderboardGlyph` / `LeaderboardRankBadge`)

- **适用场景**：
  - **12 榜专属二值图腾**（`frontend/src/assets/glyphs/lb.<boardId>.webp`，64×64 无损纯白二值 WebP，采用 CSS `mask-image` + `currentColor` 动态单色染色，复用于排行榜页大类 Tab、7 项技艺 `OptionToggle` 子榜按钮与「我的名次」栏） -> `LeaderboardGlyph`、`resolveLeaderboardGlyphUrl`
  - **最高排名荣誉胶囊**（`variant="chat"` 用于 `LogFeed.tsx` 传音行头 `[时间] [境界] [宗门] [图腾 N] 道号：`——纯数字不带 `#`，内置 `FloatingTooltip` 悬停展示完整榜名与名次；`variant="guide"` 用于 `GuidePage` 作者上榜头衔；按 Top 1/2/3/常规分为金/银/铜/道金四档并完整适配深浅双主题） -> `LeaderboardRankBadge`
- **附带扩展**：`OptionToggle`（`OptionToggleOption<T>`）新增可选 `icon?: React.ReactNode` 前置图标槽位。
- **组件与纯逻辑源码**：
  - [`frontend/src/components/LeaderboardGlyph.tsx`](../../frontend/src/components/LeaderboardGlyph.tsx)
  - [`frontend/src/game/leaderboardHelpers.ts`](../../frontend/src/game/leaderboardHelpers.ts)
- **样式文件**：[`frontend/src/styles.css`](../../frontend/src/styles.css)（搜索 `.chat-rank-capsule`、`.option-toggle-btn`）、[`frontend/src/styles/leaderboard.css`](../../frontend/src/styles/leaderboard.css)、[`frontend/src/styles/guide.css`](../../frontend/src/styles/guide.css)、[`frontend/src/styles/theme.css`](../../frontend/src/styles/theme.css)

---

## 48. 秘境体力胶囊与竖屏历练标题栏迁移 (`TiliBadge`)

- **适用场景**：
  - 追忆副本秘境体力（`current / 1680`）的实时懒恢复推算与恢复速率/回满倒计时气泡展示，内置独立 1 秒刷新（隐藏面板停表）并按满体/常规/低于 30 点三态着色（深浅双主题同步覆盖）。
  - **横竖屏自适配挂载**：横屏时置于顶栏 `.topbar-actions` 最左侧（`variant="topbar"`，外层 `FloatingTooltip` 启用 `displayContents`，点击直达「历练」页）；竖屏（`@media (orientation: portrait)`）下隐藏顶栏胶囊避免挤压 `.topbar` 第一行，改为在「历练」页标题栏（`.exploration-header`）右侧渲染同款胶囊（`variant="panel"`，非按钮锚点以保证触屏轻触与桌面悬停均可直接唤起恢复倒计时浮层）。
- **组件源码**：[`frontend/src/App.tsx`](../../frontend/src/App.tsx)（`TiliBadge`、`TopBar`、`ExplorationPage`）
- **样式文件**：[`frontend/src/styles/dungeon.css`](../../frontend/src/styles/dungeon.css)（搜索 `.topbar-tili-btn`、`.exploration-header`）

---

## 49. 战斗释放条件编辑器与紧凑文本编解码器 (`CombatTriggerEditor` / `triggerTextCodec`)

- **适用场景**：
  - 功法槽、战斗消耗品（药品/通用/术法符箓）、角色配装预设与离线战斗预演统一复用的释放条件配置弹窗 -> `CombatTriggerEditor`
  - **支持特性**：
    - 全词表原位微标签下拉（含状态搜索、`casting-ability` 读条与停普攻、`casting-remaining-seconds` 剩余读条时间小数秒输入）；
    - 相邻条件「且（AND）/ 或（OR）」双态逻辑切换胶囊（`.combat-trigger-logic-toggle`，AND 优先级高于 OR，总览调用 `describeCombatTriggerList` 自动按组加括号）；
    - 每条条件独立「复制」与「粘贴替换」（保留该行原有 `logic` 连接符，无剪贴板读权限或内容校验失败时原地展开 `.combat-trigger-inline-paste` 微型兜底输入框）；
    - 顶部规则总览集成「复制全部」「粘贴全部」与可展开的完整文本编辑框（`.combat-trigger-text-panel`，双向同步、实时校验并定位到行号报中文错误）。
  - 纯函数文本编解码器（`formatSingleCombatTriggerText` / `formatCombatTriggersText` / `parseSingleCombatTriggerText` / `parseCombatTriggersText`）支持多行与分号单行拼接及重名 `名称|ID` 消歧，实现 100% 精确无损往返 -> `triggerTextCodec.ts`
- **组件与纯逻辑源码**：
  - [`frontend/src/components/CombatTriggerEditor.tsx`](../../frontend/src/components/CombatTriggerEditor.tsx)
  - [`frontend/src/game/triggerTextCodec.ts`](../../frontend/src/game/triggerTextCodec.ts)
  - [`frontend/src/game/format.ts`](../../frontend/src/game/format.ts)（`describeCombatTrigger` / `describeCombatTriggerList`）
- **样式文件**：[`frontend/src/styles.css`](../../frontend/src/styles.css)（搜索 `.combat-trigger-*`）、[`frontend/src/styles/theme.css`](../../frontend/src/styles/theme.css)

---

## 50. 金丹十五道途面板与突破直连渡劫弹窗 (`JindanPanel` / `JindanTribulationConfirmModal`)

- **适用场景**：
  - 内视顶部「凝成金丹」突破按钮（`Lv.42` 半步金丹满修为且未结丹时显现）：点击直接弹出 `JindanTribulationConfirmModal`（`allowPathSelection` 模式下支持弹窗内四脉筛选择定 15 道途 + 队列清空二次确认），确认后直接下发 `progression.jindan.tribulation` 并切入 `'combat'` 战斗舞台迎接天劫；天劫绝不进入历练或战斗快捷行动列表。
  - 内视「根基 → 金丹」子页（仅在已结丹或 `Lv.42` 满修为后显示）：复用 `OptionToggle`（四脉筛选：全部/攻伐/疾行/镇守/奇道）、`FloatingTooltip`（专属天劫磨炼与规则悬停长句收拢）与 `JindanTribulationConfirmModal` -> `JindanPanel`
  - 金丹道果牌匾徽章（内视头部与角色名片 `PlayerCardModal` 复用 `丹成九品·天诛` 牌匾） -> `.jindan-title-badge`
  - 战场九重天劫进度横幅（`CombatArena` 复用 `.arena-dungeon-banner` 结构，配 `.arena-tribulation-banner` 与九格进度灯珠；归寂时间冻结态挂接 `.arena-actor.is-time-frozen`）
- **组件与纯逻辑源码**：
  - [`frontend/src/components/JindanPanel.tsx`](../../frontend/src/components/JindanPanel.tsx)
  - [`frontend/src/game/jindanCalculations.ts`](../../frontend/src/game/jindanCalculations.ts)
- **样式文件**：[`frontend/src/styles/jindan.css`](../../frontend/src/styles/jindan.css)（含深/浅双主题与 `≤720px` 竖屏自适应）

---

- 法宝装配、金丹回补与法宝供灵阈值：装备页、战斗详情、配装预设、离线预演共用 `FabaoEditor` 与 `ItemGridPicker` 按强化等级选择。实时槽位用 `progress` 显示余灵；除装备页外，`ItemUseSlot` 通过 `extraAsideCards` 展示条件，悬停与选择弹窗共用条件入口；物品详情与强化目标共用 [describeFabao](../../frontend/src/game/fabaoPreview.ts) 预览对应等级的容量与威能；内视和战斗详情共用 `FabaoMeters`，战斗召唤物用 `SummonStrip`，三生镜复用主人的 `CharacterAvatar`。源码：[FabaoPanel.tsx](../../frontend/src/components/FabaoPanel.tsx)、[fabao.css](../../frontend/src/styles/fabao.css)。

- 碎丹、结婴与心魔：内视复用 [BreakthroughConfirmModal](../../frontend/src/components/BreakthroughConfirmModal.tsx) 确认收费，战场用 [PoJingBanner](../../frontend/src/components/PoJingBanner.tsx) 显示阶段、供灵与转场，样式见 [pojing.css](../../frontend/src/styles/pojing.css)。
- 元婴、元神第二队列：[YuanshenPanel](../../frontend/src/components/YuanshenPanel.tsx) 复用 [ActionCard、ActionModal](../../frontend/src/App.tsx)、[DungeonModal](../../frontend/src/components/DungeonModal.tsx)、[QueueLocationPicker](../../frontend/src/components/QueueLocationPicker.tsx) 和 [AbilitiesPanel](../../frontend/src/components/AbilitiesPanel.tsx)，样式见 [yuanshen.css](../../frontend/src/styles/yuanshen.css)。

## 51. 青玉莲灯少女 Live2D 悬浮看板娘 (`MascotWidget` / `Live2DAtlasEngine`)

- **适用场景**：
  - 全游戏右上/右下自由悬浮的青玉莲灯少女 Live2D 看板娘（`z-index: 60`，严守在 `Modal`/`FloatingPopover`/引导层之下），桌面端默认右下角展开、竖屏移动布局默认收起为 44px 青玉莲灯浮标（`.mascot-dock-orb`），命令行挂机伪装模式自动隐藏；关闭总开关时彻底卸载 WebGL2 上下文与动画循环，后台标签页经 `useDocumentVisible` 自动停帧零耗电。
  - **图集化 WebGL2 渲染与双档 CDN 容灾**：经 [`scripts/pack-mascot-atlas.py`](../../scripts/pack-mascot-atlas.py) 将 76 层散图打包为 2 张偶数对齐外扩合图（HD 母模 `art/mascot/qingdeng-{diffuse,normal}.webp` 同步至蜜蜂图床 `daohua-cdn` 的 `mascot:*` 键，同源 0.5x 标清兜底落盘 `frontend/public/mascot/`），共享归一化 UV，支持 CDN 跨域加载失败自动无缝切回同源。
  - **15° 黄金视觉角度硬约束**：模型参数边界、鼠标眼神微倾系数、53 通道物理与渲染投影四层联合收敛，确保头身转动幅度始终 ≤ 15° 零畸变。
  - **严格仅播报时张嘴 + 智能高价值多气泡堆栈 + 储物袋精确定位**：平时待机、表情切换、招式动作与六部位点击互动一律保持优雅闭嘴与轻柔物理反馈，零废话闲聊；仅在有实际价值的情报到达（坊市挂单部分/全部成交、云游散修传音议价、聊天 `@` 艾特/引用回复/好友私聊、新仙门传书、战斗/秘境真实稀世掉落、组队邀请/好友申请/论坛提问回复、境界突破/金丹证道/修为圆满、行动队列受阻中断、血危落败与每日未签到）时才开口播报；其中稀世掉落自动排除感悟/灵石/功德等货币资源、功法残卷、制造/强化/修炼产出以及买卖领奖静默窗，并动态读取怪物与副本 `dropChance <= 5%` 配表；涉及物品的播报直接内嵌系统原生 `<ItemReference>` 品质高亮胶囊（支持悬停预览详情卡），点击掉落或坊市购得气泡可经 `uiStore.navigateToInventoryItem` 自动切至储物袋、平滑滚动到对应格子并点亮 4.5s 修仙四角准星定位指示框；气泡堆栈同屏最多 3 条、平滑上推衰减与超容上飘渐隐，悬停暂停倒计时；收起态暂存最新未读并于青玉莲灯浮标展示未读角标，展开后自动回放；设置项收拢于 `SettingsPage`「显示 → 青灯伴修」。
- **组件与引擎源码**：
  - [`frontend/src/components/MascotWidget.tsx`](../../frontend/src/components/MascotWidget.tsx)
  - [`frontend/src/mascot/atlasMeshEngine.ts`](../../frontend/src/mascot/atlasMeshEngine.ts)
  - [`frontend/src/mascot/physics.ts`](../../frontend/src/mascot/physics.ts) / [`motions.ts`](../../frontend/src/mascot/motions.ts) / [`mascotEvents.ts`](../../frontend/src/mascot/mascotEvents.ts) / [`mascotBubbleQueue.ts`](../../frontend/src/mascot/mascotBubbleQueue.ts) / [`mascotLootGuard.ts`](../../frontend/src/mascot/mascotLootGuard.ts) / [`mascotStore.ts`](../../frontend/src/mascot/mascotStore.ts)
- **样式文件**：[`frontend/src/styles/mascot.css`](../../frontend/src/styles/mascot.css)（含暗墨/浅宣双主题与移动端触控适配）

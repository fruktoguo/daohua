# 道化太初 · 服务端领域数据架构规约（聚合单写者模型）

本文档定义《道化太初》服务端的领域模型设计、数据类型规范与并发所有权架构。当前全局唯一运行时为 **YuoCore 单内核 ECS + System Tag 运行时（`EcsGameRuntime`/`EcsWorldShard`/`YuoFiber`，142 个独立 System、13 个 `IUpdate` 主骨架 + 93 种 `ISystemTag` 段内派发）+ `EcsPlayerRuntimeAdapter` 玩家级单写者 + 命令边界 `PlayerAggregate` 分段视图**模型：玩家状态常驻 ECS 组件，业务命令经 `EcsWorldShard.MutatePlayer` 包装为聚合视图执行领域操作后原地回写。当前处于本地开发/内测阶段，数据模型、快照、Protocol 和部署拓扑采用一次性切换，不设计历史兼容层。

---

## 一、 核心设计哲学与所有权铁律

```text
┌────────────────────────────────────────────────────────────────────────┐
│                        聚合单写者核心设计铁律                          │
├────────────────────────────────────────────────────────────────────────┤
│ 1. 聚合非线程安全：PlayerAggregate 只在命令边界内独占重建与回写，跨边界不常驻 │
│ 2. 并发粒度是玩家：每个在线玩家路由到唯一 ECS 分片 Fiber，玩家级 gate 兜底串行 │
│ 3. 跨边界不持引用：命令以 (command, payload) 数据形式进入 MutatePlayer 通道执行 │
│ 4. 逻辑由唯一 ECS 管线驱动：src/Ecs 的 142 个 System + 93 种 Tag 是唯一确定性真源 │
│ 5. 状态同步与持久化解耦：MarkDirty 标记分段，latest-only 队列异步落盘    │
└────────────────────────────────────────────────────────────────────────┘
```

- 同一玩家的命令路由、模拟推进与快照导出全部在其 `PlayerId` 哈希路由的 ECS 分片 Fiber 内串行执行（`EcsWorldShard` 单写者）；`EcsPlayerRuntimeAdapter` 负责加载/卸载生命周期与 `game.player_runtime_leases` 所有权租约抢占、续期与释放。
- 领域层（`src/Domain`）是纯 C# 程序集，不引用 ASP.NET Core、Npgsql 或 Protocol；持久化与协议适配全部在 `src/Server` 完成。

---

## 二、 四层数据架构体系

```text
┌────────────────────────────────────────────────────────────────────────┐
│ 1. 策划静态配置 (GameData)      │ 内嵌资源、启动加载、只读字典           │
├────────────────────────────────────────────────────────────────────────┤
│ 2. 运行时领域聚合 (Player)      │ PlayerAggregate 八分段、MarkDirty 驱动 │
├────────────────────────────────────────────────────────────────────────┤
│ 3. 纯业务逻辑引擎 (Simulation/Combat/Market) │ 确定性推进与纯函数结算    │
├────────────────────────────────────────────────────────────────────────┤
│ 4. 持久化与协议投影 (Server)    │ SectionCodec、Postgres*、协议映射      │
└────────────────────────────────────────────────────────────────────────┘
```

### 1. 第一层：策划静态配置（`src/Domain/GameData/` + `config/game-data/`）
- **职责**：描述行动、功法、物品、装备、怪物、遭遇、地图等静态数值数据。
- **规范**：
  - 配置真源为 `config/game-data/` 下的 JSON 文件；`Domain.csproj` 将其编译期嵌入为程序集 `EmbeddedResource`，运行时由 `GameDataCatalog.LoadEmbedded` 统一加载、解析并计算数据指纹，**不再直读磁盘**。
  - 解析产物为 `GameDataCatalog` 持有的只读定义集合（`ItemDefinition`、`ConsumableDefinition`、`BuildingDefinition`、`ActionDefinition`、怪物/遭遇/地图定义、世界图 `WorldGraph` 等；功法技能定义保留为配表 `JsonElement` 透传），启动后全生命周期只读不可变。
  - 杜绝在配置类中混入运行时可变字段。

### 2. 第二层：运行时领域聚合（`src/Domain/Player/PlayerAggregate`）
- **职责**：在线玩家的唯一权威可变状态（常驻形态为 ECS 组件集，命令边界经 `PlayerAggregate` 重建执行领域操作后回写），由所在 ECS 分片单写者持有。
- **规范**：
  - `PlayerAggregate` 为单体聚合，内部按持久化边界划分为 **`PlayerSectionKind` 八分段**：
    - `Progression`（`PlayerProgression`）：境界等级、灵气修为、历史总修为；
    - `World`（`PlayerWorldState`）：所在节点/边、坐标与探索随机数种子，以及当前节点公共建筑投影（`NodeBuildings`/`NodeBuildingEffects`/`NodeBuildingNodeId`，仅最近已知副本，真源在服务端共享注册表）；
    - `Combat`（`PlayerCombatState`，含 `PlayerCombatSkillState` 技能冷却/吟唱）：当前生命/灵力、攻防与 `RegenCarrySeconds` 回复余量；
    - `Buffs`（`PlayerBuffState`）：当前生效 Buff 及到期边界；
    - `Loadout`（`PlayerLoadoutState`，含 `AutoUseSlotState`）：装备实例引用、已学功法与自动使用槽；
    - `Settings`（`PlayerSettingsState`）：低频偏好（循环开关 `LoopEnabled`、自动移动开关 `AutoTravelEnabled`、语言等）；
    - `ActionQueue`（`QueuedAction` 队列）：进行中与排队行动，`RemainingRepeats == -1` 为无限循环；
    - `Duel`（`PlayerDuelState`）：斗法遭遇计数、冷却、暂存区与战报账本（记账口径见 [总纲第十七篇 行动统计系统](../design/总纲/17-行动统计系统.md)）。
  - **脏标记驱动**：状态变更通过 `MarkDirty(PlayerSectionKind)` / `Touch` 记录脏分段；`DirtySections` 只读视图供宿主差量刷盘与增量协议投影使用。
  - **资产不进聚合**：灵石、可堆叠物品余额与唯一装备实例统一由 `AssetWallet`（运行时钱包视图）+ `economy.*` 关系表管理，聚合八分段不含 Inventory/Stats 切片。
  - **数值边界明确**：属性、收益、倍率和玩法时长遵循 `AGENTS.md` 的 `double` 规范；ID、版本、序列属于离散技术字段，使用强类型表示。

### 3. 第三层：ECS 执行与纯算法引擎（`src/Ecs/`；`src/Domain/` 保留 POCO/公式/契约/`Market/`）
- **职责**：驱动离散时间推进、战斗结算、反应触发与市场撮合。全部行动推进、战斗相位、队列变更、三账本统计与命中反应规则均由 `src/Ecs` 承载；Domain 只保留纯 POCO、无状态公式、结算契约、配表与市场订单簿。
- **规范**：
  - **ECS + System Tag 唯一真源铁律**：在线实时推进、组队会话、PVP 斗法与 `ComputeNode` 冷挂机补算统一运行在 `YuoCore` 单内核 `YuoWorld` 之上（142 个独立 System：13 个 `IUpdate` 主骨架 + 129 个经 93 种 `ISystemTag` 派发的业务 System，含 17 个 `YuoHybridSystem2C1S` 战斗反应），禁止新增过程式非-ECS 旁路。
  - `CombatSkillEngine` 负责技能施放/冷却/耗蓝计算，`EncounterWaveSelector` 按遭遇预算确定性抽选波次，`PlayerAttributeResolver` 解算面板属性。
  - `OrderBook`/`MarketPartitioner` 提供纯函数撮合与分片路由；市场写者边界在宿主 `MarketRuntime`。

### 4. 第四层：持久化与协议投影（`src/Server/Clean/`）
- **职责**：数据库异步落盘、协议快照/增量映射与冷计算传输。
- **规范**：
  - **快照不保存运行时引用**：禁止把 ECS 实体/组件、信号量、连接、缓存索引写入载荷。
  - **Section 编解码**：`SectionCodec`（Server 侧静态适配器）将分段载荷序列化为稳定 JSON 并计算 SHA-256；原始字节 ≥ 512B 且压缩有效时自适应使用 Brotli（落库 `codec` 为 `json` 或 `br-json`）。
  - **持久化记录**：`PlayerStateHead`（提交头：state_version、schema_version、last_simulated_at、game_data_fingerprint、checksum）+ `PlayerSectionSnapshot`（分段最新行：section_version、codec、raw/stored bytes、checksum），对应 `game.player_state_heads` / `game.player_state_sections`；待写载荷经 `platform.section_flush_queue` latest-only 合并落盘。
  - **协议投影**：`ProtocolSnapshotMapper` 将聚合状态映射为快照/增量 DTO，必须显式透传当前激活的 `GameDataCatalog`，禁止脱离配表伪造协议载荷。
  - schema 版本不一致直接拒绝载入，不提供运行时历史迁移；凡持久化/破档变更在完成时须按规在 [`db-version-changes.md`](db-version-changes.md) 登记并增量编写 `migrations/NNNN_vX_to_vY.sql`（`SectionCodec` bump 时 `PostgresSchema.Version` 同步 +1，`prod-release` 前再核查遗漏）；本地库漂移由 `reset-outdated-players.sh` 先尝试已有链式脚本，缺失或不可迁移版本才经控制台交互确认后清零。

---

## 三、 强类型 ID 规范（Strongly Typed IDs）

杜绝基本类型偏执，全系统使用 `readonly record struct` 包装业务标识符（`src/Domain/Common/Identifiers.cs`），提供编译期类型安全与零运行时分配：

```csharp
namespace Domain.Common;

public readonly record struct PlayerId(Guid Value) : IIdentifier;
public readonly record struct AccountId(Guid Value) : IIdentifier;
public readonly record struct ItemId(string Value) : IIdentifier;
public readonly record struct AbilityId(string Value) : IIdentifier;
public readonly record struct ActionId(string Value) : IIdentifier;
public readonly record struct OrderId(Guid Value) : IIdentifier;
public readonly record struct IdempotencyKey(string Value) : IIdentifier;
```

---

## 四、 撮合与纯函数计算规范（`src/Domain/Market/` & `src/Domain/Simulation/`）

对于市场撮合、伤害结算等瞬时计算逻辑：
- 严格遵循 **Functional Core, Imperative Shell** 模式。
- 输入与输出模型一律采用不可变 `record` / `readonly record struct`。
- 订单簿演进保持确定性：相同输入序列在任何进程/重放中产生相同撮合结果。

---

## 五、 事务模型与跨边界一致性规约

市场与资产事务**不使用跨边界实体消息或 Saga 补偿**，而是「市场本地单写者 + PostgreSQL 同步事务」：

```text
┌────────────────────────────────────────────────────────────────────────┐
│                        挂单事务流转（现行实现）                        │
├────────────────────────────────────────────────────────────────────────┤
│ 1. 玩家命令通道校验请求 ──► MarketRuntime（该分片唯一写者）              │
│ 2. 单个 PostgreSQL Serializable 事务内：                               │
│      校验 partition_leases fence ──► 冻结资产 ──► 落订单/成交/流水     │
│ 3. 确认提交后返回结果；明确回滚才按事务冲突策略重试，不做资产补偿       │
└────────────────────────────────────────────────────────────────────────┘
```

### 1. 玩家聚合内原子性
- 玩家级单写者串行执行天然保证聚合内原子性；跨聚合的资产变更通过 `AssetWallet` + `PostgresEconomyRepository` 在单事务中提交，失败时恢复内存快照证据。

### 2. 市场分片写者
- 每个 `partition_id` 只有一个逻辑写者；租约通过 `market.partition_leases` 行与 `fence_token` 管理，续租失败或 fence 不匹配立即拒绝写入。
- 市场事务使用 Serializable 隔离、分片租约行锁与 fence 校验；订单、冻结、余额和流水在同一事务原子提交。订单 `version` 是修订记录，不是独立的 CAS 比较入口。
- 订单簿是内存投影；重启时由活跃订单与未完成冻结重建。
- 新挂单 `COMMIT` 期间连接中断或超时，不能视为已回滚。保留分区与玩家写门，换连接锁定原租约行，核实 fence、订单和每笔成交事实；全部匹配才沿本次成交通知双方并更新盘口。无法核实则暂停分片写入；重获租约并重建盘口后、恢复接单前，标记该单涉及的在线钱包失效，由玩家门内重读，不补记成交或伪造成功回执。数据库明确拒绝的序列化冲突仍整笔重试。
- **同一玩家同一标的至多一笔活动挂单**（含同向多单、买卖双向共存）：`OrderBook.Place` 在写入前经属主索引校验，命中即以 `DomainErrorCode.OwnerOrderExists` 拒绝；撤单/成交/到期把订单移出索引后立即可换向重挂。约束作用域是单本订单簿，因此基础件（`variant=""`）与各 `"+N"` 强化簿互不挤占，跨 `itemId` 无限制。运维系统身份同样受约束，`OpsMarketActions` 每品种下单前先撤销同标的活动系统单以实现原位替换。
- 装备强化等级以 `"+N"` 变体开独立订单簿（基础簿变体为空串），钱包按 `(itemId, variant)` 行冻结互不挤占；`GET /api/v1/market/variants` 返回各变体簿卖一/买一价摘要，属分片局部视图（`_books` 仅含本进程分片品种）；`market.place` 服务端校验 `"+N"` 仅限装备且等级 ≤20（`EnhancementRules.MaxLevel`），`"+0"`/`"+03"` 等非规范写法归一到规范键。

### 3. 持久化原子性
- 玩家 section 使用版本条件更新 + latest-only 刷盘队列；命令幂等经 `platform.command_receipts` 回执去重；需要可靠外部副作用时在同一事务追加 `platform.integration_outbox`。

---

## 六、 代码目录拓扑（现行）

```text
src/Domain/
├── Common/                  # 基础值对象与强类型 ID
│   ├── Identifiers.cs       # PlayerId, ItemId, AbilityId, OrderId...
│   └── DomainErrors.cs      # DomainException / DomainErrorCode
│
├── GameData/                # 配置真源（内嵌资源 LoadEmbedded）
│   ├── GameDataCatalog.cs
│   ├── BaseAttributeCatalog.cs
│   └── CombatCatalogModels.cs
│
├── Player/                  # 玩家聚合与分段状态
│   ├── PlayerAggregate.cs   # 聚合根 + 各 PlayerXxxState 分段
│   ├── PlayerSection.cs     # PlayerSectionKind / PlayerStateHead / PlayerSectionSnapshot / SectionFlushItem
│   ├── PlayerLoadout.cs
│   ├── PlayerDuel.cs        # 斗法分段：遭遇计数/冷却/暂存区/战报账本/预约-挂载-弃战
│   └── PlayerStateDocument.cs # 分段持久化文档与恢复校验
│
├── Simulation/              # 行动契约与上下文接口（引擎本体在 src/Ecs/Engine）
│   ├── SimulationContracts.cs  # SimulationResult/SimulationEvent 结算契约
│   └── PlayerActionContext.cs  # IPlayerActionContext/IPlayerResourceContext 接口
│
├── Combat/                  # 战斗 POCO/契约与面板解算（调度引擎在 src/Ecs/Combat）
│   ├── CombatModels.cs
│   ├── DuelModels.cs        # 斗法剧本数据与单视角回放状态
│   ├── CombatHooks.cs       # CombatEffectProfile/CombatHitContext/触发器契约
│   ├── DeterministicRoll.cs # 战斗确定性随机单源
│   ├── CombatSkillEngine.cs
│   ├── EncounterWaveSelector.cs
│   └── PlayerAttributeResolver.cs
│
├── World/                   # 地图、节点、世界图与节点公共建筑
│   ├── WorldModels.cs
│   └── NodeBuildings.cs     # 节点公共建筑：进度推算、效果汇总与可建列表解析
│
├── Market/                  # 交易子域（盘口、撮合、分片）
│   ├── MarketModels.cs
│   ├── OrderBook.cs
│   └── MarketPartitioner.cs
│
└── Economy/                 # 资产钱包与账本模型
    └── AssetModels.cs       # AssetWallet / AssetBalance / AssetKey
```

> Domain 层按领域子域组织，不再设置顶层 `Constants` 或 `Models` 杂烩目录。

宿主侧（`src/Server/Clean/`）：`EcsPlayerRuntimeAdapter`（`src/Server`，`IPlayerRuntime` 实现）、`MarketRuntime`、`WebSocketRuntime`、`ProtocolSnapshotMapper`、`SectionCodec`、`Postgres*Repository`、`*Worker`/`*HostedService`。

---

## 七、持久化权威边界

本文件只定义领域模型、聚合所有权和确定性模拟边界，不再定义具体数据库表、快照载荷、队列或备份拓扑。

持久化的唯一目标方案、物理表模型、section 快照、资产/市场事务、latest-only 刷盘队列、Outbox、容量预算、恢复策略以及 Redis 选型，以《商业级持久化最终架构（清零历史包袱）与 Redis 选型决策》为唯一权威：

- [commercial-persistence-architecture.md](commercial-persistence-architecture.md)

当前持久化基线为 **schema v4**（`PostgresSchema.Sql` 直建）；不保留旧表、旧载荷、双读双写或兼容适配。

领域层仍只负责生成可持久化的纯数据投影；数据库连接、事务、压缩、重试、备份和 Redis（若未来经过门槛引入）均属于 Server 基础设施边界。

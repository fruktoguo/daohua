# 道化太初

高清图标同步：生成变动图集需 Python 3（`python` 命令）和支持 WebP 的 Pillow；本地预检 `node scripts/sync-cdn-assets.mjs --dry-run`。详见[分页与缓存](docs/frontend/cdn-assets.md)。

这是《道化太初》的内部开发基线。当前版本以 **YuoCore 单内核 ECS + System Tag** 为全局唯一运行时执行架构，配合纯领域库、固定二进制协议、PostgreSQL 共享分段持久化和同源前端构建；不存在历史兼容层，也不存在非-ECS 备用执行路径。

## 金丹与法宝

Lv.43 起可穿戴[金丹六套、野外四珍与追忆双器](docs/design/三境战斗装备.md)，内视通过 WebSocket 命令 `equipment.stat_order` 提交 `equipmentStatOrder`（十二个基础属性键的完整排列），全量和增量 `loadout` 分段返回同名字段。装备目录 `rankedFlatStats`、`rankedBaseStatRatios` 按顺位映射，低阶装备沿用指定属性。升级前先核对[存档变更台账](docs/backend/db-version-changes.md)中的金丹装备合并和配装分段变更。

Lv.43 起使用金丹储灵与一个独立法宝位。WebSocket `fabao.configure` 提交 `fabaoItemId`（空串卸下）、`fabaoEnhancementLevel`（0～20 整数，卸下为 0）、`jindanThreshold`、`fabaoThreshold`（百分比 0～100，−1 关闭对应自动行为）、`fabaoEnabled`（战斗自动发动）。快照与增量 `fabao` 另含 `jindanMana`、`maxJindanMana`、`fabaoMana`、`maxFabaoMana`。行动队列 `frozenFabaoKeys` 仅列本人冻结的法宝变体（`物品ID#强化等级`），与当前装配按变体去重计算占用，另计强化队列锁定。竞技场与模拟切磋每局金丹满、法宝空，不回写本体。新增战内法宝状态、召唤物和斗法资源投影；模拟器导出档版本 3。见[配表与收益基准](docs/design/金丹配表.md)和[存档升级](docs/backend/db-version-changes.md)。

## 最终架构

```text
浏览器
  └─ 同源 HTTPS / DHW1 WebSocket
       └─ daohua API（ASP.NET Core 10）
            ├─ YuoCore 单内核 ECS 运行时（EcsGameRuntime / EcsWorldShard）
            │    └─ 142 个独立 System（13 个 IUpdate 主骨架 + 93 种 ISystemTag 段内派发）
            ├─ WebSocket 状态投影
            ├─ 资产与市场 PostgreSQL 事务
            ├─ latest-only section 刷盘 Worker
            └─ 可选 ComputeNode 客户端（共用 ECS 执行环境的冷挂机补算）
                 └─ PostgreSQL 18（唯一 durable 真源）
```

核心原则：

- **ECS + System Tag 是全局唯一执行架构**：所有角色行动、资源推进、旅行、组队协同、PVE 遭遇战、PVP 斗法与冷挂机补算统一运行在 `YuoCore` 单内核 `YuoWorld` 之上。顶层仅保留 13 个 `IUpdate` 帧主骨架 System（行动管线 10 个 + 战斗推进/目标/日志 3 个），其余 129 个细粒度业务 System 通过 93 种强类型 `ISystemTag` 在段内精确派发（其中 `IOnHitTrigger` 由 8 个混合系统和 1 个敌方受击通知系统消费、`IPlayerActionQueueMutation` 扇出 5 个队列变更 System、`IRecordPlayerStats` 扇出 3 个账本统计 System）。
- Lv.54 与 Lv.66 满修后通过 `progression.breakthrough` 挑战破境，开关扣当级修为 50%，失败不退。元婴起 `world.yuanshen` 下发第二行动位，行动、队列、旅行和功法配置命令通过 `yuanshen: true` 定向；组队就绪用 `bringYuanshen`，竞技场自动带元神。详见[双境规则](docs/design/总纲/03-修仙境界与四乘区数值底座.md#327-金丹化婴与元婴化神)。
- 玩家在线时由所属 ECS 分片单写者持有权威组件状态，命令边界经 `MutatePlayer` 视图操作后原地回写；数据库不是每个字段一次一行，而是共享表中的少量稳定 section。
- 玩家状态分为 `progression`、`world`、`combat`、`buffs`、`loadout`、`settings`、`action_queue`、`duel` 八个 section。每个玩家对应共享表中的八行最新值，不建立“每个玩家一张表”。`action_queue` 中的讨伐行动保存搜寻/战斗阶段和确定性战斗标量，`durationSeconds=0` 仅表示由战斗状态机推进，不会被普通计时器丢弃。
- 单人高频模拟在内存推进；按 10 分钟检查点或关键生命周期边界，将余额、脏分段及推进时刻原子提交。`platform.section_flush_queue` 是追加式待写队列，不是逐 Tick 历史；未被更新有效状态覆盖的死信保留为恢复证据。
- 资产余额、唯一物品、订单冻结、成交、退款和幂等事务由 PostgreSQL 关系模型负责，并在一个事务内提交。
- WebSocket 帧、心跳和单人战斗 Tick 不持久化；聊天仅保存受限的作用域历史（`social.chat_messages`，含引用快照）和随消息裁剪的点赞状态（`social.chat_message_likes`），不归档传输帧。普通 `ChatSend` 成功后给发送会话可靠回显同一 `requestId` 的 `ChatMessage`，其余收件人仍走实时广播。
- Redis 不在基线中。选型依据和未来准入门槛见 [`docs/backend/commercial-persistence-architecture.md`](docs/backend/commercial-persistence-architecture.md)。

目标主机按 `2c4g/40g` 预算设计：5000+ 注册账号、100+ 持续网络收发、500+ 峰值收发和 2000+ 冷挂机补算。容量目标是门禁，不是未经实测的性能承诺。

## 目录边界

- `src/Domain`：纯领域库——POCO 状态、配表、公式、编解码、市场订单簿与触发器契约；不依赖 ASP.NET Core、数据库、浏览器或 `YuoEntity` 运行时对象。
- `src/Ecs`：全局唯一游戏执行层——组件、分片、行动管线与 142 个独立 System（13 个 `IUpdate` 主骨架 + 129 个经 93 种 `ISystemTag` 精确派发的业务 System，含 17 个 `YuoHybridSystem2C1S` 战斗反应），统一承载行动推进、组队会话、PVE/PVP 战斗与冷挂机补算。
- `src/Protocol`：HTTP/WebSocket/ComputeNode 共用的纯数据协议；不暴露领域聚合、运行时所有权或数据库对象。
- `src/Server`：ASP.NET Core 宿主、Cookie 会话、WebSocket、PostgreSQL 适配、市场写者和后台 Worker。
- `src/ComputeNode`：无状态的高延迟冷挂机批处理节点，复用 `DaoHua.Ecs` 同一套 ECS 执行环境推进确定性补算；没有生产数据库权限。
- `src/LoadTests`：独立容量与跨边界负载工具，不作为生产依赖。
- `src/DataTool`：游戏数据 JSON 校验与指纹工具。
- `frontend`：唯一正式 React/Vite 前端。
- `tests/Domain.Tests`、`tests/Ecs.Tests`、`tests/Server.Tests`：领域、ECS 运行时、协议、编解码与服务端回归门禁。
- `config/game-data`：版本化游戏数据；编译期内嵌为程序集资源，运行时经 `GameDataCatalog.LoadEmbedded` 加载并校验指纹。
- `tools/`：本地开发辅助工具（`config-editor` 可视化配表编辑器、`combat-simulator.html`）。
- `art/`：美术与图像资源源文件。
- `deploy/`：生产部署资产（`compose.prod.yaml`、systemd 单元、备份/归档/回滚脚本、Caddy 站点配置）。
- `data`：运行数据目录（如本地工具需要），不进 Git、不进镜像。
- `vendor/YuoCore`：固定版本 submodule；《道化太初》唯一生产运行时内核，为 `src/Ecs` 提供实体、稠密组件存储、`YuoHybridSystem` 与 `RunSystem<T>` 段内派发。

## 本地运行

环境要求：.NET SDK 10、Node.js 22、npm、Docker Engine/Compose/Buildx。首次克隆后执行：

```bash
git submodule update --init --recursive
npm --prefix frontend ci
```

**自建服运维**：开源版自带[运维面板](docs/backend/ops-panel.md)，无需私有仓库。根目录 `compose.yaml` 默认启用；本地启动后访问游戏同源的 `/ops`，使用 `OPS_TOKEN` 配置的面板密码。自行启动服务端时设置 `Ops__Enabled=true`、`Ops__Path=/ops` 和独立的 `Ops__Token`，只向管理员开放。专用扩展未安装时不显示对应控件。

可选私有扩展模块（反多开等，闭源子系统的兄弟仓库 `DaoHua-Private`）：克隆到本仓库同级目录即自动拼装为完整版（`dotnet build`/`dev.sh`/`verify.sh` 自动探测；前端挂载由 `scripts/sync-private-modules.mjs` 完成），缺失时构建纯开源版。详见 `docs/backend/private-modules.md`。

```bash
git clone <DaoHua-Private 地址> ../DaoHua-Private
```

先启动 PostgreSQL 18（本地使用独立命名卷 `daohua-local-postgres18`，原 PostgreSQL 17 卷保留）：

```bash
docker compose -f compose.yaml up -d db
```

本地直接启动 API：

```bash
Storage__ConnectionString='Host=127.0.0.1;Port=5432;Database=daohua;Username=daohua;Password=daohua-local-dev;Maximum Pool Size=32;Timeout=5;Command Timeout=30' \
Storage__EnableSchemaBootstrap=true \
dotnet run --project src/Server/Server.csproj
```

默认监听 `http://127.0.0.1:5128`。当前源码由 `PostgresSchema.Sql` 为全新库直建 **数据库 v114**，八分段载荷标签为 **v78**，客户端最低读者为 **v76**；三个版本含义不同。运行时不执行历史迁移，也不以旧标签继续加载。已有可保留的数据库按 [`migrations/README.md`](migrations/README.md) 在受控停写窗口迁移。相同载荷版本下，配表指纹变化不要求清库。

玩家快照 `stats` 新增 `jindanHasStarted`（是否已开过金丹渡劫）和 `jindanFailureStacks`（金丹各道途共享的累计失败层数）。

本地旧档先按版本链迁移。`scripts/reset-outdated-players.sh` 即使收到交互确认 `RESET`，也会在目标角色涉及活动组队会话（含冻结名册）、未领组队结算，或作为队长仍有名单外队员时中止。请先收尾、领取或转让队长；重置不删除历史组队会话和收件箱。

启动正式前端：

```bash
npm --prefix frontend run dev
```

也可以使用 `scripts/dev.sh` 一键启动前后端。终端中显示分区式 TUI 控制台：顶部显示阶段和运行时间，中部显示后端/前端状态卡，底部显示实时日志。按 `a` 查看全部、`s` 查看启动日志、`b` 查看后端、`f` 查看前端，按 `r` 刷新，按 `q` 或 `Ctrl+C` 停止服务；非交互终端自动退回普通日志输出。

Vite 默认监听 `http://127.0.0.1:15172`，把 `/api`、`/ops/api` 和 `/ws` 代理到 `127.0.0.1:5128`。浏览器认证使用服务端 `HttpOnly` Cookie；前端 localStorage 只保存非敏感的账号显示信息和 UI 偏好，不保存 token、玩家快照、日志或消息历史。

`scripts/dev.sh` 会在前端就绪后额外拉起本地域名入口：Docker 化的 Caddy（`deploy/caddy-local.Caddyfile`）绑定 80 端口，把 **`http://daohua.localhost`** 反代到前端 dev server，本地开发不必再记端口（面板在 `http://daohua.localhost/ops`）。`*.localhost` 由浏览器按 RFC 6761 自动解析到回环地址，无需修改 `/etc/hosts`；容器端口转发由 Docker Desktop 处理，不需要 `sudo`。Docker 不可用或 80 端口被占用时该步骤只提示并跳过，不影响 `127.0.0.1:15172` 直连；设 `DAOHUA_LOCAL_PROXY=0` 可显式关闭。

设置 → 显示支持浅色与深色主题，默认浅色；选择保存在当前浏览器，并在首屏恢复。主题配色统一见 `frontend/src/styles/theme.css`，布局、游戏状态与图像保持原有设计。

## HTTP 与 WebSocket

当前 HTTP 前缀为 `/api/v1`：

- `/api/v1/meta`：协议、schema 和游戏数据指纹。
- `/api/v1/catalog/actions`、`/api/v1/catalog/items`、`/api/v1/catalog/abilities`、`/api/v1/catalog/base-attributes`、`/api/v1/catalog/equipment`、`/api/v1/catalog/maps`、`/api/v1/catalog/encounters`、`/api/v1/catalog/buildings`：带 ETag（游戏数据指纹）的只读目录。
- `/api/v1/auth/register`、`/api/v1/auth/login`、`/api/v1/auth/logout`、`/api/v1/auth/session`：账号和会话；内测密码长度为 6-24 个字符。
- `/api/v1/players/{playerId}`：授权后的完整玩家快照。
- `/api/v1/players/{playerId}/commands`：带 `requestId`、`expectedStateVersion` 的通用命令入口。
- `ability.learn` 使用通用残卷时提交 `itemId=item.universal-fragment`、已习得的 `abilityId` 与 `quantity`。物品目录以 `disassembleOutputs` 和 `disassembleSuccessChance`（0 至 1）展示书卷分解产物和固定概率。
- `/api/v1/auction/lots`：GET 查询商会（`sellerPlayerId=null`）及玩家拍品，POST 上架（必填 `requestId` UUID，同次重试必须复用，参数冲突返回 409）；`POST /api/v1/auction/lots/{lotId}/bids` 按整包总价竞拍，首价不低于起拍价，后续至少加 1 灵石。商会北京时间每日 00:00 开拍、21:00 截止，移除商会直购接口。现有库停写备份后执行 `migrations/0109_v108_to_v109.sql`，玩家载荷不变。
- `/api/v1/market/book`、`/api/v1/market/metrics`、`/api/v1/players/{playerId}/market/orders`：市场读模型。
- `POST /api/v1/market/orders`、`DELETE /api/v1/market/orders/{orderId}`：授权后的市场挂单与撤单写入口。

实时通道是固定版本 `DHW1 / protocol.v1` 二进制信封，包含协议版本、消息类型、请求 ID、单调序列号、编码标识和载荷长度。当前浏览器载荷使用 JSON；PostgreSQL section 使用 JSON，载荷超过阈值时使用 Brotli `br-json`。未知版本、编码、长度、序列或文本帧直接拒绝，不尝试解析旧包格式。

讨伐 `action.enqueue` 与本人 `party.ready` 可分别传 `presetId`、`bossPresetId`、`duelPresetId` 固定普通、妖王和斗法预设版本。普通缺省时使用开场装配，特殊场次缺省时沿用普通装配；仅开启斗法时使用第三项。

强化 `action.enqueue` 使用 `parameters.batchCount` 指定成品件数（默认 1），`repeatCount` 限制整批尝试次数。队列行 `enhancementCompletedItems` 返回已达标件数，`enhancementCurrentLevel` 只表示当前在途装备等级。见[批量强化规则](docs/design/总纲/20-技艺体系与符箓阵法强化规约.md#2043-批量强化)。

## 冷挂机计算节点

`ComputeNode` 只接受带 `X-Compute-Token` 的内部批处理 HTTP 请求，或反向拨入主服的内部 WebSocket 链路。主服在 WebSocket 升级前核验令牌已配置，随后用 Hello 声明的节点名核验专属令牌；只有未配置专属令牌的节点才使用共享令牌。计算节点验证契约版本、配置指纹、任务数量和载荷大小后执行无状态确定性补算。它不接受公网业务流量，不处理账号、在线连接、市场写入，也不持有 PostgreSQL 凭据。令牌只提供节点鉴权，不提供传输加密。远程部署必须使用 `https`/`wss`；生产 Compose 的内部 HTTP/WS 仅在隔离容器网络并显式启用 `AllowInsecureLoopback` 时允许，不能暴露到公网或不可信网络。

```bash
ComputeNode__Token='<内部随机令牌>' \
ComputeNode__Urls=http://127.0.0.1:5129 \
dotnet run --project src/ComputeNode/ComputeNode.csproj
```

正式部署时，ComputeNode 位于隔离网络，反向拨入主服 `/internal/compute-link`；跨主机链路必须使用 `https`/`wss` 或受控加密隧道，并单独验证证书/隧道边界。`compute.v3` 任务冻结同一事务快照中的身份、提交头、全集分段、队列与钱包版本；节点返回候选结果后，主服以独立 ECS 世界重演，逐字节校验状态与资产增量。源基线、钱包、运行时所有权及任务租约全部有效才原子写入可信资产、分段和任务完成；合法上线/源漂移丢弃，不信任节点自报校验和。这里的本地 HTTP 示例不代表生产跨主机传输配置。

## 构建、测试与容量门禁

最小完整门禁：

```bash
dotnet build Game.slnx -c Release --disable-build-servers --nologo
dotnet test tests/Domain.Tests/Domain.Tests.csproj -c Release --no-build --disable-build-servers --nologo
scripts/verify.sh --with-postgres -- dotnet test tests/Server.Tests/Server.Tests.csproj -c Release --no-build --disable-build-servers --nologo
npm --prefix frontend run build
dotnet run --project src/DataTool/DataTool.csproj -c Release -- validate config/game-data --strict
```

统一入口：

```bash
scripts/verify.sh              # 日常快速门禁（默认，跳过 Compose 与 PostgresIntegration）
scripts/verify.sh --full       # 全量交付门禁（合并/发布前必跑，含 PG 集成与 Compose）
scripts/verify.sh --backend    # 仅后端面（可叠加 --full）
scripts/verify.sh --frontend   # 仅前端面
```

`--full` 为每轮集成测试自动供给新的回环 PostgreSQL 18，一次性库凭随机库名、独占所有者和服务端标识领取，退出后回收；不复用本地开发库。分级只服务日常迭代，不能替代交付前的全量门禁。

容量场景：

```bash
scripts/capacity-target.sh --link-regression
```

`scripts/capacity-target.sh --link-regression` 仅在本机运行，创建随机回环端口的独立 tmpfs PostgreSQL，不接受外部数据库、代理或已有服务地址，结束只回收本次容器。它验证 5000 账号存储、100/500 并发认证业务收发，以及 2000 名一小时冷挂机玩家经计算节点回写的整条链路；报告绑定本轮 Server/ComputeNode 产物 SHA-256。任一目标未通过即非零退出；估算不替代实测。固定 `2c4g/40g` 目标另行验收，本地链路绿灯不代表生产硬件达标。

`compute-link` 场景为本轮隔离主服单独生成运维凭据，仅在本机回环读取节点数、在飞批次与发送字节，不使用外部运维配置。综合容量回归若已成功回写任务却没有节点发送字节证据，判定失败。

压测工具支持的场景：`capacity-target`（容量综合门禁）、`websocket`（真实 WS 连接与协议握手）、`http-read`（只读 HTTP 端点）、`compute`（本地冷挂机补算）、`postgres`（PostgreSQL/WAL 真实探测）。各场景参数语义以 `src/LoadTests/LoadTestOptions.cs` 为准。

单独运行真实 WebSocket 或 HTTP 读压测：

```bash
dotnet run --project src/LoadTests/LoadTests.csproj -c Release -- \
  --scenario websocket --players 100 --duration-seconds 30 \
  --require-server --url ws://127.0.0.1:5128/ws

dotnet run --project src/LoadTests/LoadTests.csproj -c Release -- \
  --scenario http-read --players 500 --duration-seconds 30 \
  --url http://127.0.0.1:5128
```

`websocket` 场景的 `--players` 表示并发连接数，`--concurrency` 只限制同时握手的连接数；`/ws` 端点要求 Cookie 会话，`--require-server` 会先为每个连接注册 `loadtest-ws-*` 压测账号（注册接口限流为每源 IP 12 次/分钟，超出部分自动降级为 `authMode=anonymous` 的 Upgrade 探测）。`http-read` 场景的实际并发由 `--concurrency` 决定，`--players` 仅记录在报告中。

单独运行计算补算或数据库探测：

```bash
dotnet run --project src/LoadTests/LoadTests.csproj -c Release -- \
  --scenario compute --players 2000

dotnet run --project src/LoadTests/LoadTests.csproj -c Release -- \
  --scenario postgres --database 'Host=127.0.0.1;Port=5432;Database=daohua;Username=daohua;Password=daohua-local-dev'
```

`compute` 场景的 `--players` 表示补算玩家数，时间预算按 2000 人/30 秒线性缩放；`postgres` 场景在临时 schema 中探测，数据库不可达即报告失败。上述容量/数据库场景均为本地或受控环境验证，不能替代远程生产容量验收、发布验收或恢复演练。

`scripts/smoke-production.mjs` 验证健康、就绪、同源静态入口（容器模式）和 WebSocket 首帧。直接从源码启动 API 时如果没有 `wwwroot`，可用 `SMOKE_REQUIRE_STATIC=0` 只验证 API/WS 边界。当前工作区未执行远程发布、远程烟测或生产恢复；这些结果不能从本地门禁推断。

```bash
SMOKE_REQUIRE_STATIC=0 node scripts/smoke-production.mjs http://127.0.0.1:5128
```


## 架构文档入口

- 全仓文档总索引：[`docs/README.md`](docs/README.md)
- ECS 业务开发唯一权威规约：[`docs/backend/ecs-development-guide.md`](docs/backend/ecs-development-guide.md)
- 正式运行时 ECS System Tag 与内核布局规约：[`docs/decisions/production-system-tag-port.md`](docs/decisions/production-system-tag-port.md)
- 服务端 ECS 执行架构与触发器规约：[`docs/design/总纲/18-服务端ECS化执行架构与触发器规约.md`](docs/design/总纲/18-服务端ECS化执行架构与触发器规约.md)
- 持久化架构与 Redis 选型决策：[`docs/backend/commercial-persistence-architecture.md`](docs/backend/commercial-persistence-architecture.md)
- 工程协作与发布规则：[`AGENTS.md`](AGENTS.md)

## Docker 与生产部署

生产镜像由多阶段 Dockerfile 构建，只包含发布产物和前端 `dist`，以固定 UID `10001`、只读根文件系统和 `/tmp` tmpfs 运行。根 `compose.yaml` 是本地开发编排（app 以 `Development` 运行），本地容器化验证：

```bash
docker compose -f compose.yaml up -d --build
node scripts/smoke-production.mjs http://127.0.0.1:5128
docker compose -f compose.yaml down
```

生产同构拓扑以 `deploy/compose.prod.yaml` 为准（`Production` 环境、独立 `compute-node` 与 `persistence-worker` 服务、端口 `127.0.0.1:15128`，要求预先构建并按不可变 **digest** 固定的镜像；移动 `prod` 标签不得作为生产运行引用）。

正式 CCR 发布、服务器更新、备份、Caddy、回滚和持久卷规则见 [`docs/ops/deployment.md`](docs/ops/deployment.md)。完整持久化与 Redis ADR 见 [`docs/backend/commercial-persistence-architecture.md`](docs/backend/commercial-persistence-architecture.md)。

生产发布前必须确认：

- 工作区已提交且通过 Release 构建、领域/服务端测试、前端构建和适用的容量门禁；
- Server 与 ComputeNode 使用 `linux/amd64`、不可变 digest 固定的镜像引用（生产 Compose 固定 `@sha256:...`），CCR 仅写 `prod` 与 `rollback` 两个固定标签，详见 [CCR 构建与发布](docs/ops/deployment.md#ccr-构建与发布)；
- PostgreSQL 卷 `daohua_daohua-postgres` 未被替换，备份归档和 SHA-256 校验可恢复；
- Caddy 配置已 `caddy validate`，公网只暴露 HTTPS、HTTP API 和 WebSocket；
- 应用日志、WAL、队列和备份均有硬上限，禁止把 WebSocket 帧或单人战斗 Tick 变成持久化日志。

## 开发阶段兼容边界

本版本是内部开发阶段的唯一新基线。不会新增旧数据迁移器、双读双写、旧 DTO、legacy flag、旧字段回填、旧 API 别名或旧协议 fallback。需要改变 schema、快照或部署拓扑时，直接同步代码、测试、文档和全新本地数据库。

已有 v94 存档必须停写、备份并按 [0095 离线迁移步骤](migrations/README.md#0095-双极转换) 合并双极旧增益和压制；v95 执行 [0096 竞技场迁移](migrations/0096_v95_to_v96.sql)，不改玩家分段；v96 执行 [0097 战斗冻结与讨伐分场配装迁移](migrations/0097_v96_to_v97.sql)，仅推进三处玩家分段标签及库版本，不改写载荷。
v97 存档按 [0098 离线迁移步骤](migrations/README.md#0098-双极层数) 将双极单层状态转为阴 150 层、阳 50 层，保留剩余时间与方向锁，不能只推进标签。

同道 → [竞技场](docs/design/总纲/27-竞技场与通用观战.md)：登录后 `GET /api/v1/arena` 查报名和赛事，`POST /api/v1/arena/entry` 保存自动报名设置（realm、date、auto、presetId），18:00 自动分组，`POST /api/v1/arena/backup` 更新本届备份（realm、date、presetId），`GET /api/v1/arena/profile` 传 realm 查看备份、另传 presetId 实时预览，首页以 savedAtMs 标记保存时间，不再返回 locked/growthLocked，`GET /api/v1/arena/watch` 按 `cup` 和 `match` 看已发生的事件（回放保留 30 天）。`GET /api/v1/arena/titles` 查询冠军，`GET /api/v1/arena/access` 查询目标的公开状态和称号。名片 `POST /api/v1/arena/simulate` 只允许目标主动公开配装；原预演导入队友档案也须队友主动公开。正式参赛会公开实际战斗画面，不开放完整参赛配装。

观战与模拟切磋的 `games[].events[]` 使用 `kind` 区分动作、触发、汲取、消耗与同步，`damageKind`、`abilityNameOverride`、`break`、`parried` 标注伤害类别、变招及命中结果；`hpLost`、`shieldAbsorbed`、`hpCost`、`manaDrained`、`manaRestored` 分别为实际扣血、耗盾、主动气血代价、目标被抽走的灵力及施法者实际接收量。未记录的明细不代表零。只扩充限期留存的公开事件，不改玩家存档、赛事检查点或数据库表，不重写历史回放。

报名锁成长，18:00 截止后 `canChange` 为真时仍可用原 `entry` 更新配装，每场开赛锁至整场结束。`GET /api/v1/arena/preview?realm=true&presetId=` 预览本人道行，`GET /api/v1/arena/profile` 用相同参数查本人完整卡（空预设为当前配装），或用 `cup`、`match` 查本人的逐场历史卡，随回放保留 30 天。无指定他人身份的入口。

组队讨伐由独立会话权威推进一次，成员只消费个人结算；任一成员在线实时推进，非耐久战斗消耗品按合法边界使用真实可用钱包，缺物不停战、购入后下一合法边界续用。全员离线后将相关可用库存划为不可售储备，按小时批算且本批新购入物品不倒灌已经推演的时间；成员重连或散场时退回未耗储备，并保留持续效果和冷却时钟。会话检查点与结算收件箱落 PostgreSQL，重启从检查点恢复；队伍解散保留未消费结算。规则与验收见 [总纲 §21.13](docs/design/总纲/21-同道与组队系统.md#2113-同图共战行动参与讨伐)。

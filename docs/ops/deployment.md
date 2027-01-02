# daohua 生产构建与部署

本文描述当前源码的部署契约，不代表生产已升级。全新库由权威 `PostgresSchema.Sql` 直建 **数据库 v114**；当前源码基线为 **库 v114 / 玩家载荷 v78（快照最低读者 v76）**。服务端、计算节点与前端应同步更新，旧客户端先刷新到新版。运行时不执行迁移；删除迁移目录不影响空库初始化。近期迁移链摘要：

- `0114_v113_to_v114.sql` 为批量强化推进三处玩家载荷标签 v77 → v78，不改写载荷和校验和。
- `0113_v112_to_v113.sql` 在备份停写后将玩家状态头、分段及刷盘队列标签从 v76 升至 v77，保留原载荷与校验和。
- `0112_v111_to_v112.sql`：停写备份后转换竞技场自动参赛设置，保留本届名单与镜像，按[版本台账](../backend/db-version-changes.md#v111---v112)核验补录、种子与去重人数，玩家标签仍为 v76。
- `0111_v110_to_v111.sql`：金丹被动升级。停写备份、排空补算后，按[离线迁移说明](../../migrations/README.md#0111-金丹被动)先运行同名 `.mjs`，再进入仅执行 SQL 的发布链。核对旧归潮与明灭战内状态已清除，玩家标签和读者地板均为 v76。
- `0110_v109_to_v110.sql`：金丹装备合并及配装排序。停写备份后按[离线迁移说明](../../migrations/README.md)运行配套 `.mjs`，不可仅执行 SQL。核对资产、强化变体、穿戴等级与玩家分段 v75。
- `0109_v108_to_v109.sql`：停写备份后切换商会每日竞价，删除原直购库存与限购统计表；核对玩家拍品和出价仍在，玩家载荷不变。上架接口改为必传 `requestId`，与前端同步更新。
- `0106_v105_to_v106.sql`：停写备份后增加账号当前设备归属，初始为空，不从历史风控记录回填，玩家载荷不变。
- `0108_v107_to_v108.sql`：新增拍卖行拍品、竞价记录与商会周期库存表，不回填玩家资产或存档。
- `0105_v104_to_v105.sql`：停写备份后新增组队携带元神标记，双境关卡与第二队列玩家状态标签升至 v74，旧载荷无需改写。
- `0104_v103_to_v104.sql`：奇物消耗品快照字段可缺省。停写备份后将玩家状态头、分段和刷写队列标签升至 v73，不重写载荷与校验和。
- `0103_v102_to_v103.sql`：已有存档必须停写备份、等租约释放后执行[同名离线转换脚本](../../migrations/README.md#0103-法宝强化)，核对分段 v72；本地开发迁移入口自动调用配套 `.mjs`。
- `0102_v101_to_v102.sql`：停写备份，按冻结成员顺序初始化进行中及已结束但仍有未消费结算的组队检查点储灵，核对玩家标签 v71。
- `0101_v100_to_v101.sql`：停写备份，转换未结束组队和竞技场的冻结面板，核对玩家标签 v70；冻结等级缺失须中止并排查。
- `0100_v99_to_v100.sql`：停写备份后推进玩家状态头、分段与刷写队列标签至 v69。金丹开劫标记与失败层数可缺省，不重写载荷和校验和。
- `0099_v98_to_v99.sql`：停写备份后添加私有参赛卡列，只封存尚未开赛的预计算回放，保留原签位与已开赛对局；避开开赛时刻，核对切换前后场次数和首场时间。
- `0098_v97_to_v98.sql`：有存档时停写备份，按 [0098 离线步骤](../../migrations/README.md#0098-双极层数) 运行配套 `.mjs` 转换双极层数，核对三处玩家标签 v68 后启动。不可只执行 SQL。

- `0097_v96_to_v97.sql`：战斗冻结与讨伐分场配装可缺省。停写备份后将三处玩家分段标签升至 v67，不重写载荷，快照最低读者保持 v66。

- `0096_v95_to_v96.sql`：新增竞技场状态、分局回放和发奖幂等键表及权限。仅回放按 30 天回收，玩家载荷与最低读者均保持 v66。

- `0095_v94_to_v95.sql`：双极合并为单层方向状态。已有存档须停写备份，按 [0095 离线步骤](../../migrations/README.md#0095-双极转换) 运行配套 `.mjs`，不能只推进标签。玩家分段与读者地板升至 v66，无 DDL 变更。

- `0094_v93_to_v94.sql`：战斗消耗品与持续效果统一时钟分流——将 `social.party_sessions` 运行态与未消费 `social.party_session_inbox` 中的 `SessionConsumableSlot.sustainedExpiresAtUnixSeconds` 幂等折算为剩余秒数 `sustainedRemainingSeconds`，玩家八分段存档标签保持 v65，无 DDL 变更。
- `0093_v92_to_v93.sql`：金丹择道二段式凝丹与渡劫置顶插队优化（`TASK-20261215-04`）——`progression` 分段新增可缺省解码字段 `jindanSelectedPathId` 与 `jindanPendingWaves`，推进三处玩家八分段标签至 v65 且快照最低读者同步升至 v65（无 DDL 变更，不重写既有存档载荷或校验和）。
- `0092_v91_to_v92.sql`：全通用净化/挡伤战斗符丹与金丹七道磨炼重构（`TASK-20261215-03`）——新增 `debuff-count`/`debuff-stacks` 释放条件、3 个通用 Buff 通道（`NextHitDamageBlockRatio`/`NextHitDamageBlockMaxHpRatio`/`DelayedFlatHealOnExpire`）与三件全通用战斗符丹，重构金丹七道磨炼规则，推进三处玩家八分段标签至 v64 且快照最低读者同步升至 v64（无 DDL 变更，不重写既有存档载荷或校验和）。

- `0091_v90_to_v91.sql`：个人洞府、三域同锚点建筑叠加与专属建筑「灵田」（`TASK-20261215-02`）——`social.zongmen_members` 新增独立灵田权限列 `can_manage_lingtian`，新增 `game.dongfu` 与 `game.lingtian_slots` 表、索引及最小角色权限，推进三处玩家八分段标签至 v63 且快照最低读者同步升至 v63（不重写既有存档载荷或校验和）。
- `0090_v89_to_v90.sql`：突破金丹十五道途与九重天劫（`TASK-20261213-03`）——新增金丹多道途状态、配装金丹道途覆盖、血线转阶段与渡劫元数据及 7 个新战内 Buff 通道，推进三处玩家八分段标签至 v62 且快照最低读者同步升至 v62（无 DDL 变更，不重写存档载荷或校验和）。
- `0089_v88_to_v89.sql`：战斗释放条件升级（`TASK-20261213-02`）——新增 `casting-remaining-seconds` 剩余读条时间条件与可选 `logic`（`and`/`or`）逻辑连接符，推进三处玩家八分段标签至 v61 且快照最低读者同步升至 v61（无 DDL 变更，不重写存档载荷或校验和）。
- `0088_v87_to_v88.sql`：月卡会员传音表情包托管与配额淘汰——新增 `social.chat_image_uploads`（全服去重与 200 MB FIFO 淘汰账本）与 `social.chat_image_upload_events`（5/分、60/时、120/天 上传频控）及 `daohua_api` 最小权限，不触碰玩家载荷。
- `0087_v86_to_v87.sql`：扩展论坛反馈板块 `social.guide_posts.status` 约束纳入 `adopted`（已采纳）与 `fixed`（已修复）并回填存量反馈帖归类状态，不触碰玩家载荷。
- `0086_v85_to_v86.sql`：上线战斗流派与双极转换（`TASK-20261208-02`），新增两个战内 Buff 数值通道及 `actionQueue` 的单人波间双极携带、已排定动作时长字段，并将三处玩家八分段标签推进至 v60（无 DDL 变更，不重写存档载荷或校验和）。
- `0085_v84_to_v85.sql`：上线技艺特质与生产路线（`TASK-20261205-02`），为 `QueuedActionState` 新增可缺省解码字段 `lockedTechniqueTraits`，并将三处玩家八分段标签推进至 v59（快照最低读者保持 v56）。
- `0084_v83_to_v84.sql`：上线命石道具与多槽位兼容传送点系统，为 `world` 分段新增可缺省解码字段 `teleportAnchors` 与 `mingshiTeleportCooldownUntilUnixSeconds`，并将三处玩家八分段标签推进至 v58（快照最低读者保持 v56）。
- `0083_v82_to_v83.sql`：将道友攻略升级为多板块论坛（攻略/提问/Bug/交易），扩展 `social.guide_posts` 并新增四张论坛表及最小角色权限，不触碰玩家载荷。
- `0082_v81_to_v82.sql`：上线坊市云游散修动态新手托底与传音议价系统，新增 `market.npc_offers`、`market.npc_bailout_daily_usage`、`market.npc_virtual_pool` 三张旁路表及最小角色权限，不触碰玩家载荷。
- `0081_v80_to_v81.sql`：为 `economy.redeem_batches` 新增 `allow_multiple_per_player` 列与检查约束以支持单次卡密同批多兑，不触碰玩家载荷。
- `0080_v79_to_v80.sql`：上线月卡系统（「太初月令」），新增 `game.player_monthly_cards` 旁路状态表与 `game.player_projection.monthly_card_expires_at` 列，并将三处玩家八分段标签推进至 v57（快照最低读者保持 v56）。
- `0079_v78_to_v79.sql` 与 `0078_v77_to_v78.sql`：分别新增角色名片访问例外动态配置表（不触碰玩家载荷），以及为读条条件和停普攻推进三处玩家载荷标签（不重写存档载荷或校验和）。

## 拓扑与边界

```text
浏览器 -- HTTPS/WebSocket --> Caddy -- 127.0.0.1:15128 --> daohua API
                                                   |
                                                   +--> PostgreSQL 18（唯一 durable 真源）
                                                   <-- ComputeNode（反向 compute-link / Token，冷挂机）
```

API 使用 `daohua_session` HttpOnly Cookie 认证，服务端从会话声明取得 `player_id`；客户端不能在 URL 或请求体中声明另一个玩家取得权限。内测账号密码长度为 6-24 个字符。ComputeNode 仅接受 `X-Compute-Token` 头（无 `Authorization` 回退）；节点不连接生产数据库、不处理账号和市场写入。

角色名片「完全隐藏」例外的账号集合只存生产 PostgreSQL `social.player_card_access_accounts`，由 Ops 面板「数据 → 名片访问」维护；服务端按 WebSocket 会话账号 ID 在每次名片查询时读取当前数据库值，调整立即生效、无需重启。客户端不能声明或变更该权限。该例外不适用于「付费查阅」状态，不减免任何费用，协议与前端均无额外标识。公开仓库和镜像不保存真实账号名单。

宗门状态通过鉴权 `GET /api/v1/zongmen` 读取，写入复用 `zongmen.*` 玩家命令；私密节点建筑仅对本宗成员开放。schema v49 新增组织表并启用 `sect` 传音，完整备份/恢复须同时保留组织、节点建筑、聊天和经济流水；驻地角色由主服执行离宗时刻裁决与离线补算，详见[宗门设计](../design/总纲/25-宗门与专属驻地.md)。

完整客户端装配环境执行验证时，由操作者将已安装客户端的模块声明传入 `DAOHUA_LOADTEST_MODULE_DECLARATION`（容量压测）或 `SMOKE_MODULE_DECLARATION`（烟测）；开源环境单独验证可留空。正式容器发布只接收完整镜像：`release-prod.sh` 和 `deploy-prod.sh` 在 `full` / `public` 登录烟测下均会在发布写操作前检查声明非空；`SMOKE_EXPECT_PRIVATE=0` 仅跳过反向握手检查，不能替代正常登录的声明。`light`、`none` 和纯前端热更不要求该声明。验证客户端携带自身 User-Agent，仍经过正常鉴权与接入校验。

目标主机按 `2c4g/40g` 设计：5000+ 账号、100+ 持续连接、500+ 峰值收发和 2000+ 冷挂机补算。容量门禁见 `scripts/capacity-target.sh` 与 `src/LoadTests`。

API 的 GC 采用渐进式驻留策略（`src/Server/Server.csproj`）：`DynamicAdaptationMode=1` 自适应堆尺寸随真实负载伸缩，`ConserveMemory=7` 偏置小堆段勤收集使堆贴住存活数据，`HeapCount=4` 封顶按核堆数量（大内存开发机上默认十余个堆各自囤段是虚胖主因）。不设 `HeapHardLimit` 硬顶，本地运行与发布镜像使用同一设置；不强制 GC、不改容量采样窗口或通过阈值，实际工作集仍由容量门禁验收（768 MiB 预算不变）。

## 环境与凭据

- Ubuntu Server 24.04 LTS、linux/amd64。
- .NET SDK 10、Node.js 22、npm、Docker Engine/Compose/Buildx。
- 服务器 SSH 别名 `yuohira`，生产目录 `/opt/daohua`，Compose 项目名 `daohua`。
- `/opt/daohua/daohua.env` 保存 `DB_BOOTSTRAP_USER`/`DB_BOOTSTRAP_PASSWORD`（仅初始化与受控备份）、`DB_APP_USER`/`DB_APP_PASSWORD`、`DB_WORKER_USER`/`DB_WORKER_PASSWORD`、`COMPUTE_TOKEN`、`BACKUP_TOKEN`（至少 32 位高熵令牌，由 `install-caddy.sh` 同步注入 `/etc/caddy/daohua-secrets.env` 保护 `/internal/backups/*`）、可选 `TAPTAP_CLIENT_ID`/`TAPTAP_CLIENT_SECRET`/`TAPTAP_REDIRECT_URI`、`APP_IMAGE`、`COMPUTE_IMAGE`、`WAL_ARCHIVE_DIR` 等部署变量；业务运行账号不得具有超级用户或 bootstrap 权限。不保存玩家 token、快照或日志。`WAL_ARCHIVE_DIR` 默认 `/opt/daohua/wal-archive`；部署脚本以 `install -d -m 0700 -o 70 -g 70` 创建目录，压缩归档权限为 0600。
- CCR 登录只允许 `docker login --password-stdin`，不得把 auth 配置写入仓库或镜像。

首次克隆：

```bash
git clone --recurse-submodules <仓库地址>
cd daohua
git submodule update --init --recursive
npm --prefix frontend ci
```

## 本地运行与验证

启动 PostgreSQL 18（本地使用独立卷 `daohua-local-postgres18`，不修改原卷）：

```bash
docker compose -f compose.yaml up -d db
```

直接运行 API：

```bash
Storage__ConnectionString='Host=127.0.0.1;Port=5432;Database=daohua;Username=daohua;Password=daohua-local-dev;Maximum Pool Size=32;Timeout=5;Command Timeout=30' \
Storage__EnableSchemaBootstrap=true \
dotnet run --project src/Server/Server.csproj --no-launch-profile
```

API 默认监听 `127.0.0.1:5128`。启动时先建立或校验本文开头所列数据库 schema，再初始化 Data Protection key ring；不会在首个请求中触发建表竞态。本地版本漂移由 `scripts/reset-outdated-players.sh` 先调用 `scripts/migrate-local-db.sh`，按 `platform.schema_version` 链式执行可自动应用的独立 SQL；v36→v37 被明确拦截，须停服、全库备份、等待有效租约过期后人工应用。迁移失败直接中止，不进入清零；迁移成功后仍有不可迁移的玩家载荷时，必须在控制台输入 `RESET` 才允许重置，无 TTY 则中止。已有远程数据的替换须先备份并单独授权，恢复归档必须使用匹配 schema 的应用版本。

从 v62 升到 v63 须先应用 [`0063_v62_to_v63.sql`](../../migrations/0063_v62_to_v63.sql)，再启用传音引用和点赞。玩家载荷标签仍为 v44。全库备份和恢复应将 `social.chat_messages` 与 `social.chat_message_likes` 一并处理；新表只供 API 直接访问，裁剪消息时自动删除对应点赞。

启动正式前端：

```bash
npm --prefix frontend run dev
```

Vite 固定监听 `127.0.0.1:15172`，将 `/api`、`/ws` 代理到 API。前端只在 localStorage 保存非敏感账号显示信息和 UI 偏好；快照、WebSocket 帧、日志和消息不落浏览器磁盘。

全量交付门禁：

```bash
scripts/verify.sh --full
```

无参数的 `scripts/verify.sh` 是日常快速口径，跳过 PostgresIntegration 和 Compose。**交付前运行 `--full`**：每轮 PostgreSQL 18 测试库以独占回环端口、随机库名和服务端标识领取，不复用开发库。只定向检查数据库测试可用 `scripts/verify.sh --with-postgres -- <测试命令>`。

该入口同时覆盖 Release 构建、Domain/ECS/Server、配表、Compose 和前端门禁。容量另跑 `scripts/capacity-target.sh --link-regression`；本地链路证据不可代替目标硬件实测。禁止将集成测试或链路回归指向正在使用的数据库。

API 默认每个数据库连接自动预备最多 64 条高频语句，同一语句从第三次使用起预备。显式设置 `Max Auto Prepare` 时沿用连接串配置，包括设置为 0 关闭。持久化 Worker 不改变连接参数。API 的角色初次装载每个宿主最多并发 12 份，登录观测的并发按数据源连接池上限的一半分配（最少 1、最多 16），未调整连接池大小。容量复验时同时关注数据库内存、握手和首快照，详见[登录装载对照](../decisions/ws-login-capacity.md#本机对照)。

直接源码烟测且没有静态 `wwwroot` 时：

```bash
SMOKE_REQUIRE_STATIC=0 node scripts/smoke-production.mjs http://127.0.0.1:5128
```

`Server.csproj` 显式设 `<StaticWebAssetsEnabled>false</StaticWebAssetsEnabled>`：前端由 Vite 构建后整目录拷入 `wwwroot`（见 `Dockerfile`），不使用 SDK 静态资源管线。开启该管线会在 `WebApplication.CreateBuilder` 阶段就按 `staticwebassets.runtime.json` 构造 `PhysicalFileProvider`，一旦清单仍指向已被删除的 `wwwroot`（例如曾临时创建后清理），进程会在 `Program.cs` 之前抛 `DirectoryNotFoundException` 崩溃重启，代码里的目录守卫来不及生效。若从旧版本升级后仍遇到该异常，执行 `dotnet clean` 或用 `rm -rf src/Server/bin src/Server/obj` 清掉残留清单。

容器同构烟测：

```bash
docker compose -f compose.yaml up -d --build
node scripts/smoke-production.mjs http://127.0.0.1:5128
docker compose -f compose.yaml down
```

不要使用 `docker compose down --volumes`，除非明确要删除本地数据库。

## CCR 构建与发布

生产镜像是多阶段 `linux/amd64` 构建，运行层只有 .NET 发布产物和前端 `dist`，固定 UID/GID `10001`、只读根文件系统、`/tmp` tmpfs，不包含源码、SDK、`node_modules`、`data` 或测试产物。

```bash
scripts/verify.sh --full
scripts/docker-build-prod.sh --push
```

为避免 CCR 标签额度耗尽，两仓每次发布只写 `rollback` 和 `prod`。`--release-tag` 只标识本地镜像和应用版本，不再推送版本标签，也不自动删除历史标签。发布需串行执行。通过 `SSH_HOST`（默认 `yuohira`）读取当前两个健康容器的固定摘要；两仓 `rollback` 都与运行基线一致后才并发推送 `prod`。若目标已是运行版本，不轮换 `rollback`。任一仓失败或摘要不符都中止部署，修复后按同一输入重试，不能将未经部署的 `prod` 当成回滚基线。

本地使用支持 `.Descriptor.Digest` 的 Docker 镜像存储和 Buildx。首次空环境没有运行基线，应先手工只推两个 `prod`，核对摘要并按下节首次部署。已有环境完成容器验收后可使用：

```bash
scripts/docker-build-prod.sh --push-existing
```

常规发布拒绝 dirty worktree。服务端、YuoCore 和私有模块分别从固定提交归档，镜像对记录三方 revision 与应用支持的库/载荷标签；`--allow-dirty` 不会将工作区内容纳入镜像。

Web（npm/Docker）和 APK 基线清单均要求可读的 Vite manifest；其中的源路径以 Vite 项目根 `frontend/` 为基准，不以调用目录为基准。道具源文件缺失、不是可读取尺寸头的 48×48 WebP，或 manifest 缺失、不可解析时构建失败。独立 HD 画质包使用 `--no-vite-manifest`，不受 Web 道具图标尺寸限制。

## 首次部署与更新

```bash
scripts/deploy-prod.sh \
  --image ccr.ccs.tencentyun.com/yuohira/daohua@sha256:<Server digest> \
  --compute-image ccr.ccs.tencentyun.com/yuohira/daohua-compute@sha256:<ComputeNode digest>
```

受控更新固定 Server/ComputeNode 成对 digest，核对构建来源和两个 schema 标签，在共享备份锁中切入维护态、停写、备份、迁移并启动候选。只有健康、回环 `/readyz` 和配置的烟测通过后，才提交候选并解除维护。应用只绑定 `127.0.0.1:15128`，公网由 Caddy 转发；Caddy 验证或 reload 失败时自动还原本次改动的配置，不重启共享服务。

部署启用 `daohua-db-backup.timer`（每小时逻辑备份）、`daohua-base-backup.timer`（每日物理基线）和 `daohua-ledger-archive.timer`（每日清理超过 30 天的遗留归档分区）；单机 `2c4g/40g` 生产关闭连续 WAL 归档（`archive_mode=off`）并移除连续 WAL 定时安装，避免 WAL 积压占满 40G 根分区。任一启用的定时器失败都会保留 systemd journal 与原始归档文件，不能静默跳过。

部署脚本在替换镜像前会强制执行一次数据库迁移闸门（`/opt/daohua/migrate-prod-db.sh`）：

1. 从仓库源码读出两个独立目标：`EXPECTED_SCHEMA_VERSION`（`PostgresSchema.Version`）与 `EXPECTED_SECTION_VERSION`（`SectionCodec.CurrentSchemaVersion`）。两者**不相等**（例如库 v41 对应存档标签 v38），用错会把标签推进到解码器拒绝的值，脚本因此拒绝在缺少目标时继续。
2. 写入维护标记，并确认 API、Worker、计算节点均已停写。独立迁移脚本不会重新启动写者；只有外层发布流程可在校验通过后启动匹配的候选。
3. 全库 `pg_dump -Fc` 备份到 `/opt/daohua/backups/pre-migration/`（失败即中止，`--skip-backup` 可跳过）。
4. 按 `platform.schema_version` 链式应用 `migrations/` 中落后脚本（日常开发完成时应已逐版本增量编写，并在 `prod-release` 前依据 [`db-version-changes.md`](../backend/db-version-changes.md) 与 `git diff` 查漏补齐；若发版走停写人工迁移，则在此前已完成版本与标签收敛，此处闸门核对通过即放行），涉及真实资产退款的脚本拒绝自动执行。
5. 校验库版本达到代码要求，并要求 `game.player_state_heads` / `game.player_state_sections` / `platform.section_flush_queue` 的 `schema_version` **无任何一行**偏离当前解码器版本；不满足即非零退出，绝不带着旧标签启动新镜像。

跨 schema 的候选失败时保留维护与停写；不会自动启动旧镜像。优先修复前向部署；若需恢复到旧 schema，须另行授权并用迁移前的完整备份恢复，再启动与备份匹配的镜像。迁移脚本不进入运行镜像。

（`daohua-ccr-auto-update.timer` 已随受控发布单轨化下线，生产统一使用 `scripts/release-prod.sh` 或 `scripts/deploy-prod.sh` 按 `@sha256` 摘要发布与回滚。）

显式调用 [prod-release](../../.agents/skills/prod-release/SKILL.md) 默认从原子化提交、推送一直执行到正式服部署和观察验收。发布脚本返回成功后，技能还须执行 `bash .agents/skills/prod-release/watch-production.sh yuohira odin`，连续观察 5 分钟；命令仅输出脱敏统计，非零退出必须核查，不能把日志读取失败当成零异常。

查看状态：

```bash
ssh yuohira 'sudo docker inspect --format "{{.Config.Image}} {{.Image}} {{.State.Health.Status}}" daohua-app'
ssh yuohira 'curl -fsS http://127.0.0.1:15128/healthz'
ssh yuohira 'curl -fsS http://127.0.0.1:15128/readyz'
```

回滚前确认库和存档版本允许退回，核验两仓 `rollback` 对应同一已验收版本，解析为 `仓库@sha256:...` 后传给 `scripts/deploy-prod.sh`。镜像回滚不能撤销数据库迁移。不得删除或重建 `daohua_daohua-postgres` 卷。

## 备份、恢复与硬盘控制

当前备份链路保留两类本机热证据并同步到计算节点：`backup.sh` 每小时生成 custom dump（`pg_restore --list` + SHA-256，本地热保留最近 6 小时 / 3 天日备，完整历史由计算节点 `BackupArchiveWorker` / `backup-pull-sync.sh` 拉取长期归档）；`base-backup.sh` 每日生成带 `backup_manifest` 的物理基线。单机 `2c4g/40g` 生产默认关闭连续 WAL 归档（`archive_mode=off`）并移除旧的 `wal-archive` 挂载，禁止手动删除 `pg_wal`。

热备默认仅备份任务可读。若启用 Caddy 或 rsync 异地读取，在受控部署前配置已存在的专用 `BACKUP_READER_GROUP`，核对备份根与 Caddy 路径一致、现有 ACL，以及运行中的读取进程实际持有该组。受管理目录与归档分别使用 `0750`、`0640`；不对其他用户开放。脚本不自动创建组、调整成员或重启 Caddy；`reload` 不刷新进程组身份。迁移前快照另存且不对异地读取端开放。

验证入口为 `/opt/daohua/verify-backup.sh`：默认检查最新逻辑与物理备份的新鲜度、SHA-256 和逻辑备份的 `pg_restore --list`，不解压物理基线。设置 `VERIFY_BASE_BACKUP=1` 追加解压和 `pg_verifybackup`；设置 `VERIFY_BACKUP_ISOLATED_RESTORE=1` 则强制执行上述物理校验（即使 `VERIFY_BASE_BACKUP=0`），再启动隔离恢复实例并检查 ready 与最小业务 SQL，任一步失败均拒绝放行。

逻辑备份超过 3 小时、物理基线超过 36 小时即不通过新鲜度门禁；没有连续 WAL 时，物理基线可验证或恢复，但不宣称支持任意时间点恢复。隔离实例使用 `DB_BOOTSTRAP_USER`/`DB_BOOTSTRAP_PASSWORD`，库名与运行中数据库的 `POSTGRES_DB` 一致；恢复载荷挂载于 `/var/lib/postgresql/data` 时必须显式指定同路径的 `PGDATA`，不允许 PostgreSQL 18 默认新建 `18/docker` 空库冒充恢复。以下按时间点的演练命令仅适用于已具备连续 WAL 的独立归档：

```bash
sudo /opt/daohua/pitr-restore.sh \
  --base /opt/daohua/backups/base/daohua-postgres-base-<UTC>.tar.gz \
  --target-time 2026-08-28T00:00:00Z \
  --output /tmp/daohua-pitr-<编号> --confirm
```

脚本默认只准备恢复目录并暂停在目标时间；需要临时实例时追加 `--start`（`127.0.0.1:15432`），完成核对后手工 `docker rm -f daohua-pitr-restore`。任何生产恢复都必须单独获得明确许可，恢复前先制作当前状态备份、停止应用并验证目标归档。

线上传输与日志遵循严格 5 类白名单 + 统一 **30 天**滚动留存：历史遗留分区由 `market-ledger-archive.sh` 每日自动扫描清理超过 30 天的 `*_archive_*` 分区；实时热表统一交由 `PostgresRetentionWorker`（每 **5 分钟**执行多批排空）清理：即刻清理非白名单 `economy.transactions` 与超过 2 小时的 `economy.transient_idempotency`，并按 **30 天**滚动清理白名单流水、`game.duel_logs`、`market.trades`、无活跃引用且已完结 `market.orders`、终态 `economy.reservations`、`economy.shop_daily_purchases`、`identity.audit_events`、`identity.account_risk_events`、`market.settlement_claims`、`market.npc_bailout_daily_usage`，终态 `market.npc_offers` 保留 **7 天**，已结束冷挂机任务 `platform.compute_jobs` 保留 **2 天**。过期命令回执由 `CommandReceiptCleanupWorker` 独立清理。两类 worker 绝不删除当前余额、未完结订单或未投递 outbox。Docker `json-file` 日志与宿主机 systemd journal（`200M` 上限）均受配额约束，单人日常模拟与战斗 Tick 不直接写库。

## 健康与安全边界

- `/healthz` 只反映进程存活；`/readyz` 反映 PostgreSQL、schema 和市场分片租约是否可用，不泄漏连接串、token、堆栈或玩家数据。
- `/api/debug/*`、`/api/metrics` 与裸 `/ops`、`/ops/*` 由生产 Caddy 拦截；后台监控面板通过动态随机路径 `/ops-<16位hex>`（未配置 `OPS_PATH` 时每次进程启动自动生成并输出至容器日志）与全量 `X-Ops-Token` 密码门禁（可通过 `OPS_TOKEN` 配置，未配置时启动随机生成）对外提供监控与运维服务，服务端对任何未命中当前激活随机路径的 `/ops*` 请求直接返回 404。
- 正式页面与 `/ws` 默认同源。浏览器升级请求须匹配入口协议、主机和端口，额外允许来源须逐条设为 `Server__WebSocketAllowedOrigins__0` 等；无 Origin 的非浏览器工具仍须持有效 Cookie 或 Bearer。HTTP 与 WS 使用同一令牌撤销口径。
- ComputeNode 仅内部网络可达，令牌通过环境变量注入；节点镜像不包含 PostgreSQL 凭据。
- 当前主实例具备单写者玩家运行时和市场分片租约边界，但不宣称跨进程玩家无停机迁移；扩容前必须增加玩家分片路由和连接排空方案。计算链路侧已具备优雅排空（compute-link.v1.3 `drain`/`draining` 帧）：主服停机给在飞批次 12 秒收尾窗口并通知节点换上游，节点停机先上报停派再排空在飞——滚动升级/CCR 自动更新不再丢弃正在计算的批次。多主服就绪缺口与分期见 `docs/distributed-readiness.md`。

## 兼容边界

本部署基线是一次性重写后的唯一版本。空库永远由权威 `PostgresSchema.Sql` 直建当前 schema；唯一例外是 [`db-version-changes.md`](../backend/db-version-changes.md) 变更台账与 `migrations/` 兼容性迁移目录——凡持久化变更在完成时须在变更台账登记 `vX -> vY` 变更与处理方式，并增量编写 `migrations/NNNN_vX_to_vY.sql`（`prod-release` 前再核查是否有遗漏），可整体删除且无任何运行时依赖。除此之外不存在双读双写、legacy DTO、旧 API 别名、旧 WebSocket fallback 或共享 `ACCESS_TOKEN`。schema、协议或部署拓扑改变时，直接同步代码、测试、文档并重新初始化本地数据库。

## 本地 PostgreSQL 18 与权限验收

本地 `compose.yaml` 使用 PostgreSQL 18 和 `daohua-local-postgres18` 新卷。旧 `daohua_daohua-postgres` 卷保留，生产卷名不变；切换前先停止本地旧数据库容器，确认没有仍依赖它的开发进程。新卷不恢复历史开发数据，也不添加旧 schema 兼容层。

本地首次以初始化账号启动服务完成 schema 创建后，停止 API，执行 `scripts/init-local-db-roles.sh`。该脚本只能连接固定的 `daohua-local-db`，创建下列不可登录权限组：

| 权限组 | 实际用途 |
| --- | --- |
| `daohua_bootstrap` | schema 和表所有者，仅初始化/结构维护使用 |
| `daohua_api` | API、市场事务与当前内置后台 worker 的 DML，无 schema DDL 权限 |
| `daohua_worker` | section 刷盘、outbox 审计投递与这两类队列的留存；通过单用途函数锁玩家身份行，不获得身份表 DML、账号密码或资产余额权限 |
| `daohua_archive` | 只读删两个热流水表，在对应 schema 创建归档月分区 |
| `daohua_metrics` | PostgreSQL 统计视图，不授予业务表读取权限 |

用本地管理员通过交互式 `psql` 创建独立登录角色，并 `GRANT daohua_api TO <本地API登录角色>`，密码通过 `\password` 交互设置；worker 等进程按对应组授权。应用连接串使用该登录角色，并设置 `Storage__EnableSchemaBootstrap=false`。不要给运行账号授予 bootstrap 组。现有 Compose 的开发管理员连接仅供初次建库与普通本地开发；权限验收必须使用独立角色覆盖连接串，不能把默认管理员连接当作权限隔离已启用的证据。

schema v61 将身份/命令回执、租约、账本等留存集中在 API；独立 worker 只清理 outbox 和刷盘死信，不为这些敏感表扩大授权。

该方案未修改生产登录账号、密码、表所有权或部署配置。生产切换须先备份、明确授权，再使用对应登录角色运行及验证。归档组应以自身角色首次创建归档表；已有归档表的所有权处理属于单独受控操作。

`/healthz` 返回 `status`、`service`、`version` 和检查状态；`/readyz` 检查 PostgreSQL 可达性、schema 版本和市场分片租约（API 市场运行时就绪状态）。响应不返回内部异常或连接串。Caddy 模板拦截 `/api/metrics`、`/api/v1/metrics`、`/api/v1/market/metrics`、`/api/debug/*` 和 `/readyz`；接口自身的认证仍保留。

基础属性目录 `GET /api/v1/catalog/base-attributes` 返回当前配表境界锚点，复用目录 ETag 与缓存策略；前端不得自行按生命上限计算回复。

公开目录按端点缓存进程内生成的 UTF-8 JSON；`ETag` 是该响应表示的弱校验标签，对匹配的 `If-None-Match` 返回无正文 `304`，可跨 Caddy 的内容编码变体复用。`X-Game-Data-Fingerprint` 是游戏配表指纹，不得以 ETag 替代；浏览器只有在整批目录指纹一致时才提交该指纹用于 WS Hello，服务端拒绝过期指纹后强制重载目录。目录响应不含玩家数据。

技能目录 `GET /api/v1/catalog/abilities` 返回当前技能配表及前端协议字段；`manaCost` 已按战斗规约换算为实际灵力点数，前端直接显示，不再次乘倍率。默认触发条件与装配协议统一使用 kebab-case。目录包含设计配置，无伤害、治疗等已实现效果的技能不能装配；技能吟唱、冷却与施放计数属于战斗持久化状态。

特质目录 `GET /api/v1/catalog/traits` 提供主副标签及基础定义；觉醒专用 `trait.awaken` 经既有 HTTP/WS 命令信封提交 `quantity`、`catalogRevision` 与可选 `mainTagIds`。使用独立目录版本，过期拒绝且不扣觉醒石；初次发布该功能时应用和前端须一起更新，旧 `item.use` 不再消费觉醒石。标签变更不改变战斗配表指纹。结果不明时，`GET /api/v1/players/{playerId}/traits/awakening/{requestId}` 仅允许本角色只读查询，短期键缺失不代表回滚，不提供补写能力。

触发条件相关目录端点：

- `GET /api/v1/catalog/buffs`：查询条件可引用的 Buff 词表（`[{ buffId, name }]`，按键排序）。由服务端从当前配表派生——消耗品 `consumable.buffs[].buffId`、功法 `buff.buffId`（缺省时引擎合成 `ability-buff:<abilityId>`）、行动产出 Buff 与特质注入 Buff。前端条件编辑器只能从这里取项；引用配表中不存在的 Buff 会在 `loadout.replace` 命令期被拒绝，因为该条件的层数恒为 0。
- `GET /api/v1/catalog/triggers`：返回判定规约常量 `{ maxTriggersPerList, equalTolerance }`，与领域层 `SkillTriggerEvaluator.MaxTriggersPerList` / `EqualTolerance` 同源，前端不得另写一份。
- `GET /api/v1/catalog/items`：消耗品条目额外下发 `triggers`（配表出厂默认条件），前端据此区分「未配置（键缺失，回退默认）」与「显式无条件（空数组）」两种状态。

条件存储在 `loadout` 分段分两条互不通用的通道：功法条件 `abilityTriggers`（键为已习得功法 ID，写消耗品 ID 会被拒绝），消耗品条件 `consumableTriggers`（键为配表 `consumable` 物品 ID）。两条通道均为「键存在即覆盖」语义，空数组表示玩家显式选择无条件恒可用，命令层不得把空数组折叠为键缺失。存档标签 v37 新增 `consumableTriggers`，可缺省解码为 null。

## 账号保护与准入扩展（schema v10）

通用注册保护在开源版和完整版均保留。账号保护配置由 `platform.account_risk_policy` 保存，不再读取启动配置。

完整部署必须配套构建前后端，见[私有模块拼装](../backend/private-modules.md)及[准入边界](../backend/anti-multi-open.md)。

数据库备份必须包括 `identity.account_risk_signals`、`identity.account_risk_events`、`platform.account_risk_policy`、`platform.account_risk_key` 与现有 Data Protection key。丢失 HMAC 密钥会破坏历史关联匹配，关联数据与密钥不得独立清空。风险事件按独立 `Storage:AccountRiskEventRetentionDays`（默认 30 天、范围 1..365）小批量清理，每小时批次为普通清理批次的 16 倍且不超过 10000，稳定关联和风险密钥保留。API/worker 角色授权已同步 `deploy/postgres-local-roles.sql`。本任务未执行任何远端迁移或发布；生产升级 schema v10 须另行授权、先备份并显式应用独立迁移脚本。

## 组队权威会话与恢复（历史迁移与现行边界）

- `social.party_sessions` 同时保存冻结输入、权威战斗检查点、推进时刻与版本；`social.party_session_inbox` 保存各成员待消费结算。两者必须随全库备份/恢复，不可仅恢复玩家分段。
- 检查点与成员结算一次事务交付；成员消费时，资产、分段与消费回执一次事务提交。重启恢复会话，不再无条件标记 `server.restart` 散场。
- 队伍解散不会删除会话或未消费结算；离线成员下次装载先消费，再恢复个人行动。个人 ComputeNode 冷挂机扫描排除活跃会话成员与未消费收件箱。
- 本地 v23→v24 必须先停止全部服务，确认 `game.player_runtime_leases` 无有效租约，再人工执行 `node migrations/0024_v23_to_v24.mjs`；工具通过 `docker exec psql` 在单事务内校验并转换 `game.player_state_sections` 与 `platform.section_flush_queue` 的 Brotli/raw checksum，移除旧 participation 行动、按 Remove 规则激活原队列下一首，并把最后已结算远征血蓝折回 combat（倒地固定 1 血、不回蓝）。它随后 CAS 校验版本/checksum 后执行同一 `0024_v23_to_v24.sql`；失败自动回滚，不会清除角色、队伍、资产或经验。默认容器/用户/库为 `daohua-local-db`/`daohua`/`daohua`，可用 `DB_CONTAINER`、`DB_USER`、`DB_NAME` 覆盖。该 `.mjs` 仅供一次性离线手工运行，不参与启动链、编译或镜像；SQL 单独遇到旧 v23 `action_queue` 会拒绝并提示此路径。
- 检查点提交无法确认时保留会话与版本证据并拒绝继续写；成员资产提交无法确认沿用玩家 fence，不能靠重启或删除收件箱消除错误。
- v36→v37 切换在线钱包/全员离线储备：停止 API、worker、计算节点并完成全库备份，等待玩家、市场和计算任务有效租约过期后，显式执行 `migrations/0037_v36_to_v37.sql`。脚本在同一事务内按最后已提交检查点结束旧活跃会话，把旧 `ConsumableLedger` 按成员/物品归并后的未耗余量（含 durable 旧锁定量）退回普通钱包，同步递增余额版本并写入不可变经济流水；已结束会话的待消费奖励与退款不重复发放。每名已绑定成员追加连续序号的终局 inbox，保留原奖励和消耗品时钟，正常装载时消费并退出旧参与绑定；无检查点的未初始化组织占位行仅标记结束。全部会话检查点转换为新格式，不在运行时保留旧托管兼容层。脚本只推进数据库内容版本至 37，玩家八分段载荷及其 schema 标签仍为 36；整笔失败回滚，v37 重执行不退款。恢复必须同时恢复资产余额、经济流水、会话与 inbox，禁止只回放玩家分段或只回滚脚本。脚本不进入启动链或镜像，实际生产执行仍须另行授权。

## 本地计算节点异地灾备与存储瘦身

云服务器硬件规格为 2C4G/40G，主服磁盘空间受限；而本地计算节点（内网服务器/个人主机）具有大容量磁盘，通过「本地主动拉取 (Pull over SSH/rsync) + 主服热备缩容」实现自动异地灾备：

1. **网络与安全原则**：
   - **出站拉取，零穿透依赖**：本地计算节点位于内网 NAT 后，无需公网 IP 或反向穿透，主动通过 SSH 访问主服 `/opt/daohua/backups/`；
   - **零信任内网**：云端主服不存放任何连入本地内网的凭证，彻底杜绝逆向渗透风险；
   - **不侵入游戏计算链路**：大文件备份通过独立 rsync 传输，不走 `compute-link` WebSocket，避免游戏批次阻塞与主服内存抖动。

2. **计算节点一键部署**：
   在计算节点上执行一键安装脚本：
   ```bash
   sudo bash deploy/install-backup-sync.sh --remote-host yuohira --local-dir /data/daohua-backups --now
   ```
   脚本自动配置 `/etc/daohua-backup-sync.env`、安装 `/opt/daohua/backup-pull-sync.sh` 并激活 systemd timer（每小时第 15 分钟自动拉取，主服整点 :00 生成备份，错峰对账）。

3. **主服存储瘦身配置**：
   主服 `/opt/daohua/daohua.env` 支持环境变量控制留存：
   - `BACKUP_HOURLY_KEEP=6`：主服仅保留最近 6 小时热备；
   - `BACKUP_DAILY_KEEP=3`：主服仅保留最近 3 天天级快照；
   - `BASE_BACKUP_RETENTION_COUNT=1`：主服仅保留最新 1 份物理全备；
   - 超出部分由主服自动老化修剪，本地计算节点不带 `--delete` 增量留存，充当无限期全量历史灾备池。

4. **双层完整性校验**：
   每次拉取后，本地脚本自动扫描提取 `*.sha256` 独立比对，确保传输 100% 完整无损。

5. **方式二：ComputeNode 原生内置备份归档（推荐，免脚本零运维）**：
   计算节点已原生内置 `BackupArchiveWorker` 后台托管服务。任何新计算节点（无论 Windows、Linux、macOS 还是 Android PRoot）无需编写任何脚本或配置 crontab/systemd，只需在启动时配置本地存储路径即可自动启用：
   - **环境变量配置**：
     ```bash
     export DAOHUA_BACKUP_STORAGE_DIR=/data/daohua-backups
     export DAOHUA_BACKUP_TOKEN='<来自主服 /opt/daohua/daohua.env 的 BACKUP_TOKEN>'
     ```
   - **自适应行为**：
     - 自动复用上游 `DAOHUA_COMPUTE_UPSTREAM_URLS` 推导主服 443 HTTPS 安全凭据通道（`https://.../internal/backups/`）；
     - 每小时静默流式下载增量备份，自动执行 SHA-256 全量对账；
     - 状态在 `/healthz` 端点自动暴露（`backupArchive.verifiedCount`、`backupArchive.lastSyncCompletedAt` 等）。

## 单角色在线钱包修正

**默认关闭**。仅 API 实例在启用 Ops 且配置独立的 `Ops__WalletEditToken` 时注册 `POST /internal/wallet/{playerId}/preview`、`POST /internal/wallet/{playerId}/apply`。生产 Compose 从 `WALLET_EDIT_TOKEN` 注入；在受控密钥环境生成 32 字节随机数的 64 位十六进制编码，不得与 `OPS_TOKEN` 共用。配置或轮换后需受控重建 app；移除并重建即可关闭。只接受容器内直接回环连接和 `X-Wallet-Token`，拒绝代理、浏览器 Origin。不要配置公网转发。只向可信运维人员授予主机 SSH、Docker 权限，Docker 权限等价于主机管理员权限。

使用 Node.js 22.13+，在仓库根目录执行。脚本通过 SSH 别名 `yuohira` 与 `sudo -n docker exec` 调用 `daohua-app`，不需要本地保存密钥。**预览访问目标服务器并强制保存当前进度，但不发放资产。** 确认目标、原因、数量后再执行输出中的完整 apply 命令。

```bash
node scripts/online-wallet.mjs preview <角色UUID> scripts/fill-missing-consumables.sql '补发缺失消耗品'
node scripts/online-wallet.mjs apply <请求UUID> <预览摘要>
```

- 仅处理在线角色、空变体的配表材料、消耗品与货币，单批最多 512 项、请求和审计载荷各不超过 64 KiB。数量为 0 至 10¹⁵ 的整数。不会修改装备实例、其他存档分段、账号或其他角色。角色不在线时拒绝，不会代为登录。
- SQL 在本地 SQLite 内存副本 `wallet(asset_id, kind, quantity)` 执行，缺失按零处理。仅运行自行核实的可信脚本，不是 SQL 沙箱。只更新 quantity，例如 `UPDATE wallet SET quantity = quantity + 100 WHERE asset_id = 'currency.spirit-stone';`。不要直接改 PostgreSQL 余额表，普通 SQL 写入不会自动触发刷新。
- 预览把正余额备份、修改前后值、原因和请求号保存到 `data/private-ops/audits/wallet-<请求UUID>.json`，限授权人员访问，不入库。摘要用于防误选/误改，不替代身份认证。提交时再次刷盘，在同一 Serializable 事务核对所有待改项原值。10 分钟过期、余额冲突或下线时停止，确认未入账后重新预览。成功后在线推送资产差量。纠错时以备份为参考重新预览反向修正，切勿整包覆盖后续收益。
- 连接断开或 `CHECK_LEDGER`：先查 `economy.transactions`，`transaction_type='ops.wallet'`、`idempotency_key='ops.wallet:'` 拼接去掉连字符的小写请求 UUID；`result_payload` 为 UTF-8 JSON 审计，明细在 `economy.transaction_lines`，按现行 30 天账本留存。只允许在有效期内重试同一份原请求，禁止换号盲补。`refreshed=false` 表示已经提交、热刷新待补偿，后续门内推进补读，禁止重新发放。

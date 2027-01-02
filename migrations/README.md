# migrations/ · 兼容性迁移目录

本目录统一收拢 PostgreSQL 兼容性迁移脚本，供本地测试库与线上既有库就地升级使用。

> **开发与发布规范**：凡涉及 DDL/权限、`SectionCodec` 存档载荷或影响旧存档加载的配表删改，**在任务完成时必须**同步推进版本号、登记 [`docs/backend/db-version-changes.md`](../docs/backend/db-version-changes.md)，并**立即增量编写当前最新版本的迁移/修复脚本 `NNNN_v{from}_to_v{to}.sql`**（保障本地测试可平滑升级）；在执行 `prod-release` 正式发布时，由发布流程通读线上版本至目标版本之间的变更台账并交叉对账 `git diff` 与本目录链条，**检查是否有遗漏或断链**，如有缺口则先行补齐或采用生产停写人工迁移。

## 硬约束（可整体删除）

当前源码目标为库 v114 / 玩家载荷 v78（快照最低读者 v76）。跨版本升级按顺序执行：[0095 合并双极状态](#0095-双极转换)、0096 竞技场、0097 战斗冻结与分场配装、[0098 转换双极层数](#0098-双极层数)、0099 逐场锁定、0100 金丹渡劫记录、0101 攻击者等级减伤基数、0102 金丹储灵与法宝、[0103 法宝强化](#0103-法宝强化)、0104 奇物、0105 双境关卡与元神、0106 当前设备归属、0107 系统商店每周限购、0108 拍卖行与商会、0109 商会每日竞价、[0110 金丹装备](#0110-金丹装备)、[0111 金丹被动](#0111-金丹被动)、0112 竞技场自动参赛、0113 配装炼化顺位、0114 批量强化。**有存档时 0095、0098、0103、0110 和 0111 不能单独执行 SQL**，请保留配套 `.mjs` 及共用的 `shuangji-migration.mjs`。

<details>
<summary>历史基线与增量记录（截至 v94）</summary>

当前源码目标为库 v94 / 玩家载荷 v65（快照最低读者 v65）。`0094_v93_to_v94.sql` 上线战斗消耗品与持续效果统一时钟分流（回复类寻怪生效并扣减、纯战斗类寻怪冻结），将 `social.party_sessions` 运行态与未消费 `social.party_session_inbox` 中的 `SessionConsumableSlot.sustainedExpiresAtUnixSeconds` 幂等折算为剩余秒数 `sustainedRemainingSeconds`（玩家八分段存档标签保持 `v65`，无 DDL 变更，登记库版本 `94`）。`0093_v92_to_v93.sql` 上线金丹择道二段式凝丹与渡劫置顶插队优化（`progression` 分段新增可缺省字段 `jindanSelectedPathId` / `jindanPendingWaves`，仅推进三处玩家存档标签 `64 -> 65` 并登记库版本 `93`，无 DDL 变更、不重写载荷与校验和，快照最低读者同步升至 v65）。`0092_v91_to_v92.sql` 上线全通用净化/挡伤战斗符丹（净煞符/天罡护体符/太清化劫丹）、血祭阵盘、`debuff-count`/`debuff-stacks` 触发条件、3 项末尾追加 `BuffEffectChannel`（`41..43`）与金丹七道天劫磨炼重构，仅推进三处玩家存档标签 `63 -> 64` 并登记库版本 `92`（无 DDL 变更，不重写载荷与校验和，快照最低读者同步升至 v64）。`0091_v90_to_v91.sql` 上线个人洞府系统、宗门/洞府通用建筑 `1/4` 效果与大地图同锚点叠加、全历练/组队/斗法放行及专属建筑「灵田」（`social.zongmen_members` 新增独立灵田管理权限 `can_manage_lingtian`，新增 `game.dongfu` 与 `game.lingtian_slots` 表、索引及最小角色权限，推进三处玩家存档标签 `62 -> 63` 并登记库版本 `91`，快照最低读者同步升至 v63）。`0090_v89_to_v90.sql` 上线突破金丹系统（十五道途 `jindan` 永久品阶与激活道途、配装预设三态 `jindanPathId`、九重天劫远征字段及 7 项末尾追加 `BuffEffectChannel`），推进三处玩家存档标签 `61 -> 62` 并登记库版本 `90`（无 DDL 变更，不重写载荷与校验和，快照最低读者同步升至 v62）。`0089_v88_to_v89.sql` 上线战斗释放条件升级（`casting-remaining-seconds` 剩余读条时间与 `logic` 且/或逻辑组合），仅推进三处玩家存档标签 `60 -> 61` 并登记库版本 `89`（无 DDL 变更，不重写载荷或校验和；读者地板同步升至 v61 防旧客户端解新枚举报错或丢失 OR 语义）。`0088_v87_to_v88.sql` 新增月卡会员传音表情包托管配额账本表 `social.chat_image_uploads` 与上传频控窗口表 `social.chat_image_upload_events` 及 `daohua_api` 最小权限（玩家存档标签保持 v60 不变）。`0087_v86_to_v87.sql` 扩展论坛反馈板块 `social.guide_posts.status` 检查约束纳入 `adopted`（已采纳）与 `fixed`（已修复）五档分类，并按官方回复标识幂等回填历史反馈帖状态（玩家存档标签保持 v60 不变）。`0086_v85_to_v86.sql` 为战斗流派与双极转换增加两个战内 Buff 数值通道、单人波间携带与已排定动作时长字段，并推进三处玩家存档标签至 v60（无 DDL 变更，不重写载荷与校验和）。`0085_v84_to_v85.sql` 上线技艺特质与生产路线（16 项「技艺」主标签特质），为 `actionQueue` 分段 `QueuedActionState` 新增可缺省解码字段 `lockedTechniqueTraits` 并推进三处玩家存档标签至 v59（无 DDL 变更，快照最低读者保持 v56）。`0084_v83_to_v84.sql` 上线命石道具与多槽位兼容传送点系统，为 `world` 分段新增可缺省解码字段 `teleportAnchors` 与 `mingshiTeleportCooldownUntilUnixSeconds` 并推进三处玩家存档标签至 v58（无 DDL 变更，快照最低读者保持 v56）。`0083_v82_to_v83.sql` 将道友攻略升级为多板块论坛（攻略/提问/Bug/交易），扩展 `social.guide_posts` 并新增四张论坛表与 `daohua_api` 最小 DML 权限（玩家存档载荷标签保持 v57 不变）。`0082_v81_to_v82.sql` 上线坊市云游散修动态新手托底与传音议价系统，新增 `market.npc_offers`、`market.npc_bailout_daily_usage`、`market.npc_virtual_pool` 三张旁路表、索引及 `daohua_api` 最小 DML 权限（玩家存档载荷标签保持 v57 不变）。`0081_v80_to_v81.sql` 为 `economy.redeem_batches` 新增 `allow_multiple_per_player` 布尔列与 `ck_redeem_batches_multi_single_use` 约束以支持单次卡密同批多兑（玩家存档载荷标签保持 v57 不变）。`0080_v79_to_v80.sql` 上线月卡系统（「太初月令」），新增 `game.player_monthly_cards` 旁路状态表、`game.player_projection.monthly_card_expires_at` 投影列及最小角色权限，并为 `settings` 分段可缺省字段 `monthlyCardExpiresAtUnixSeconds` 推进三处玩家存档标签至 v57（快照最低读者保持 v56）。`0079_v78_to_v79.sql` 新增角色名片访问例外动态配置表及最小角色权限，不改玩家载荷标签。`0078_v77_to_v78.sql` 为技能读条条件推进存档标签，不重写载荷和校验和；快照最低读者同步推进至 v56。`0077_v76_to_v77.sql` 为战斗统计来源明细推进标签至 v55。

`0076_v75_to_v76.sql` 为 `actionQueue` 战斗单位快照 `CombatantSnapshot` 新增可缺省可选字段 `lastZhenyueTriggerAtSeconds` 并推进三处玩家存档载荷标签至 v54（无 DDL 变更）。`0075_v74_to_v75.sql` 新增定时与循环邮件计划表 `social.scheduled_mails`、到期/终态部分索引及最小角色权限（玩家载荷标签保持 v53 不变）。`0074_v73_to_v74.sql` 新增成员准备代次与私有配装字段，回填活跃会话的准备代次，并推进三处玩家载荷标签至 v53。`0073_v72_to_v73.sql` 推进追忆装备战内锚点（`lastEleiTriggerAtSeconds`/`starfallTriggered` 可缺省）标签至 v52；`0072_v71_to_v72.sql` 推进护盾与新流派特质/术法槽符箓冷却可缺省字段标签至 v51；`0071_v70_to_v71.sql` 落地双阵营完全对称战斗与 1~5v1~5 多方斗法回放载荷（`attackerUnitIndex`/`targetUnitIndex`/`selfUnitIndex`/`selfUnits`/`opponentUnits` 均可缺省解码）并推进玩家载荷标签至 v50；`0070_v69_to_v70.sql` 剥离队伍斗地主字段并将 `social.doudizhu_games` 重构为以 `game_id` 为主键的八阶全局匹配牌局表（含在途旧托管牌局无损退费守卫，玩家载荷标签保持 v49）；`0069_v68_to_v69.sql` 为战斗面板新增符箓/阵法伤害增幅点数并推进玩家载荷标签至 v49；`0068_v67_to_v68.sql` 为战斗统计新增紧凑 PVP 斗法记录并推进玩家载荷标签至 v48；`0067_v66_to_v67.sql` 升级追忆副本组队表结构并推进玩家载荷标签至 v47；`0066_v65_to_v66.sql` 新增道友攻略与配装付费查阅表结构及权限并推进玩家载荷标签至 v46；`0065_v64_to_v65.sql` 补齐 `integration_outbox` 与 `auth_sessions` 两处部分索引；`0064_v63_to_v64.sql` 推进筑基期根基字段载荷标签至 v45；`0063_v62_to_v63.sql` 新增传音引用快照和点赞状态，不改旧消息正文及玩家载荷。`0062_v61_to_v62.sql` 新增兑换码旁路表。`0061_v60_to_v61.sql` 推进三处玩家载荷标签（阵盘触发时刻可缺省；历史触发时刻不可回推），不改写载荷或校验和；增加刷盘身份行锁函数及 worker 必需的审计投递权限。`0060_v59_to_v60.sql` 新增传音自定义表情包多端同步旁路表 `social.player_stickers`（含活跃与软删除墓碑索引）并补齐 `daohua_bootstrap`/`daohua_api`/`daohua_worker` 属主与 DML 权限（玩家存档标签保持 `v43` 不变）；`0059_v58_to_v59.sql` 为 `section_flush_queue` / `integration_outbox` 增加 `status` 死信状态与部分索引、为 `compute_jobs` 增加 `dead_count` 判死计数防无限死复循环、补齐留存清理与订单反查索引并调优高频写表 `fillfactor`/`autovacuum`（玩家存档标签保持 `v43` 不变）；`0058_v57_to_v58.sql` 新增每日签到旁路状态表 `game.player_daily_checkins`（含周/月统计与 7 日位图）并补齐 `daohua_bootstrap`/`daohua_api`/`daohua_worker` 属主与 DML 权限（玩家存档标签保持 `v43` 不变）；`0057_v56_to_v57.sql` 新增 PVP 斗法完整收益日志表 `game.duel_logs` 及 4 个索引、系统商店每日限购时间清理索引 `economy.ix_shop_daily_purchases_updated`、四张高频热表 `fillfactor`/`autovacuum` 调优参数及 `daohua_bootstrap`/`daohua_api`/`daohua_worker` 权限授权（玩家存档标签保持 `v43` 不变）；`0056_v55_to_v56.sql` 新增双轨邮件系统三张表（`social.broadcast_mails` / `social.player_mail_states` / `social.player_mails`，支持可空 `expires_at` 永不过期）并补齐最小角色权限与序列授权；`0055_v54_to_v55.sql` 为 `identity.accounts` 新增 `is_bot boolean NOT NULL DEFAULT false` 列并将既有 `login_normalized LIKE 'bot\_%' ESCAPE '\'` 机器人账号标为 `true`（玩家载荷标签保持 `v43` 不变）；`0054_v53_to_v54.sql` 为 `game.player_projection` 扩充 `experience/lifetime_experience/duel_wins/duel_losses/avatar` 五列（回填 `codec='json'` 存量行），新增全服排行榜整点快照表 `game.leaderboard_snapshots` 与 `game.leaderboard_ranks` 并补齐 `daohua_api`/`daohua_bootstrap` 权限，同时把可缺省新增的 `duelWins`/`duelLosses` 与 `publicLoadoutVisible` 载荷标签推进至 v43。对不可缺省解码的旧载荷，启动链检测后仍须交互确认，拒绝或无 TTY 中止；恢复备份须配套匹配版本的应用，不可用新程序直接改写旧标签。

</details>

- 本目录**随时可整体删除**，不产生任何影响：不参与任何项目编译、不被运行时装配或启动门禁引用、不进入镜像构建上下文。
- 空库启动永远由权威 `src/Server/Clean/PostgresSchema.cs` 的 `PostgresSchema.Sql` 直建当前版本，不经过本目录。
- 代码中禁止实现 migration runner，禁止对 本目录的运行时依赖；本地开发启动链（`reset-outdated-players.sh` 经 `dev.sh`）可对本地回环库自动执行，其余场景由人工或运维流程显式执行（如 `psql -f` 或 `docker exec ... psql -f`）。
- **生产库统一走 `deploy/migrate-prod-db.sh`**（由 `scripts/deploy-prod.sh` 在替换镜像前自动调用）：它强制「停写 → 备份 → 链式迁移 → 标签校验」顺序。禁止在 `daohua-app` / `daohua-compute` 仍运行时手工执行迁移——旧版本进程会把已推进的分段标签写回旧值，新版本进程随即无法加载这些玩家（`section schema 版本不受支持`）。
- 迁移成功判据不仅是 `platform.schema_version` 达标，还要求 `game.player_state_heads`、`game.player_state_sections`、`platform.section_flush_queue` 的 `schema_version` 无任何一行偏离当前 `SectionCodec.CurrentSchemaVersion`。库版本与存档标签版本是两个独立数字（如库 v41 ↔ 标签 v38），不得互相替代。
- 若删除本目录且库版本落后：启动门禁照旧报 schema 版本不匹配，由使用者选择重建库（本地开发默认路径）。

## 本地库升级入口

跨越 0095、0098、0103、0110 或 0111 时，先停写、验证全库备份并等待租约释放。本地启动链与手动升级均自动调用对应的 Node.js 22+ 转换器，不单跑 SQL。提交头不匹配或缺失时仍会中止；应对照备份核查分段完整性，不能仅凭各分段校验通过就自动重建提交头。

本地开发库升级请用 `scripts/migrate-local-db.sh`（本地启动链自动调用，也可人工显式执行；运行时与门禁都不引用它）：
它读取 `platform.schema_version`，按序号链式执行本目录中可自动应用的脚本，最后与 `PostgresSchema.Version` 对账。首次实际执行迁移前会幂等补齐 `deploy/postgres-local-roles.sql` 定义的五个 NOLOGIN 权限组（`daohua_bootstrap`/`daohua_api`/`daohua_worker`/`daohua_archive`/`daohua_metrics`），保证迁移文件中面向生产的 OWNER/GRANT 语句在本地同样可执行；`--dry-run` 不产生任何库写入。`0037_v36_to_v37.sql` 涉及真实资产退款与会话散场，脚本会明确中止自动链；必须停止 API、worker、计算节点，备份全库并等待有效租约过期后，再以 `psql -v ON_ERROR_STOP=1 -f migrations/0037_v36_to_v37.sql` 显式执行。迁移失败中止启动，不自动清零。

```bash
scripts/migrate-local-db.sh            # 就地升级本地库
scripts/migrate-local-db.sh --dry-run  # 只打印将要执行的迁移
```

### 0095 双极转换

对已有存档的 v94 库，先停止 API、worker 和计算节点，备份并验证全库，等待有效玩家租约释放。使用 Node.js 22+ 在仓库根目录运行下列一种命令，`DB_USER`、`DB_NAME` 默认均为 `daohua`：

```bash
DB_CONTAINER=daohua-local-db node migrations/0095_v94_to_v95.mjs  # 容器内 psql
DB_PORT=5432 node migrations/0095_v94_to_v95.mjs                  # 本机 psql，DB_HOST 默认 127.0.0.1
```

脚本在同一事务中执行配套 SQL，校验 JSON/Brotli 分段和提交头，合并波中及跨波双极状态（压制时长优先），同步组队检查点与未消费结算。成功后核对库版本 95、三处分段标签 66，再继续后续迁移。可幂等重试；失败时保持停写并核对备份、库版本及载荷校验，禁止只改标签或清档。空库仍由服务端直接初始化。

### 0098 双极层数

已有 v97 库先停止 API、worker 和计算节点，备份并验证全库，等待玩家租约释放。在仓库根目录用 Node.js 22+ 任选一种方式执行（`DB_USER`、`DB_NAME` 默认均为 `daohua`）：

```bash
DB_CONTAINER=daohua-local-db node migrations/0098_v97_to_v98.mjs  # 容器内 psql
DB_PORT=5432 node migrations/0098_v97_to_v98.mjs                  # 本机 psql，DB_HOST 默认 127.0.0.1
```

脚本在同一事务内转换波中与跨波双极单层状态（阴 150、阳 50），保留方向锁和计时，不改冻结配装或触发条件。覆盖已落盘、待刷与死信分段、组队检查点和未消费结算。成功后核对库版本 98、提交头、分段和刷盘队列标签均为 68，再启动新版。可在 v98 重试；失败时保持停写，核对备份、版本和校验和，不可只改标签或清档。

### 0103 法宝强化

已有 v102 库须先停写、验证全库备份并等待玩家租约释放。本地 `scripts/migrate-local-db.sh` 自动调用同名 `.mjs`，沿用启动探测的容器或本机连接，实跑后复查原库版本。本机 `DB_HOST` 限 `127.0.0.1`（默认）、`localhost`、`::1`，原样传入 `psql`。手动迁移使用 Node.js 22+，任选一种：

```bash
DB_CONTAINER=daohua-local-db node migrations/0103_v102_to_v103.mjs
DB_PORT=5432 node migrations/0103_v102_to_v103.mjs
```

同事务校验并转换玩家战斗与行动分段（含待刷和死信）、组队检查点和未消费结算。核对库版本 103、状态头、分段和刷写队列标签 72。失败保持停写，检查校验和、租约和旧战斗状态，禁止只升标签。可在 v103 幂等重试。转换口径见[数据库台账](../docs/backend/db-version-changes.md#v102---v103)。

## 命名与书写规约

- 文件名：`NNNN_vX_to_vY.sql`，`NNNN` 为递增序号，`X`/`Y` 为 `platform.schema_version` 版本号（本地库内容版本，涵盖表结构与存档载荷标签）。日常开发完成数据库/存档/破档配表变更时应立即增量编写单步 `NNNN_vX_to_vY.sql`；若 `prod-release` 检查发现存在多步遗漏未覆盖跨度（例如线上在 `v55`，代码在 `v58`，且 `migrations/` 未覆盖），可**补齐单步或合并写成单个跨度脚本**（如 `0056_v55_to_v58.sql`），并**严禁在同一起始版本 `vX` 下保留多个分叉起始脚本**（`migrate-prod-db.sh` / `migrate-local-db.sh` 按文件名顺扫第一个 `from_version == current` 执行）。
- 存档版本联动：`SectionCodec.CurrentSchemaVersion` 升级时 `PostgresSchema.Version` 同步 +1，并在增量迁移脚本（或人工迁移步骤）里内嵌 `UPDATE game.player_state_heads / player_state_sections / platform.section_flush_queue SET schema_version` 标签推进；具体每步变动须同步在 [`docs/backend/db-version-changes.md`](../docs/backend/db-version-changes.md) 登记。
- 客户端读者地板：快照协议按 `minReaderSchemaVersion`（服务端声明的最老可读客户端版本）判定兼容性。可缺省解码的 additive 升级必须保持 `SectionCodec.MinReadableSchemaVersion` 不抬——旧客户端透明续用，不再整批锁定；仅字段语义/默认值发生破坏性变更的版本才推进 `MinReadableSchemaVersion` 至新版本号，且该次发布必须同步强制客户端更新。
- 仅数据库对象、独立会话 JSON 或配表调整（未改变玩家八分段载荷解码契约）时，数据库内容版本可以单独前进；v37 数据库配套的玩家八分段 `SectionCodec` 与存档标签仍为 v36，v55 仍为 v43，禁止用数据库版本直接替代 `SectionCodec.CurrentSchemaVersion` 重贴分段标签。
- 存档标签迁移成立的前提：`schema_version` 不参与任何校验和计算，且 PersistenceJson 反序列化对新增字段的缺失属性按类型默认值处理；若新版本变更了既有字段语义或默认值不再是正确初值，须在 `docs/backend/db-version-changes.md` 标明需离线脚本重算载荷校验和或停服手工处置（本地库走 `reset-outdated-players.sh` 交互确认清零）。
- 脚本必须自带事务边界（`BEGIN;`/`COMMIT;`），末尾将 `platform.schema_version` 写入目标版本。
- 存量行回填必须给出确定值并满足目标版本的 CHECK/NOT NULL 约束。
- 幂等优先：`ADD COLUMN IF NOT EXISTS`、`CREATE INDEX IF NOT EXISTS` 等；存档标签的 `UPDATE ... WHERE schema_version = X` 天然幂等。
- 本地开发/内测阶段仍以重建库为默认路径；本目录只是「想保住本地数据时」的可选通道。

## 现有迁移

下表按仓库实际文件列出全部迁移；当前目录有一个**文件序号**缺口（没有 `0009_*.sql`），但版本链没有缺口：`0008_v8_to_v9.sql` 后接实际存在的 `0010_v9_to_v10.sql`。不得按文件序号猜测迁移，必须按文件名中的 `vX_to_vY` 与 `platform.schema_version` 对账。若目标库版本不在下列链路中、链路执行失败，或 v20→v21 旧玩家载荷无法迁移，必须重建/清零，不得假装可升级。

| 文件 | 覆盖范围 |
| :--- | :--- |
| `0001_v1_to_v2.sql` | `market.orders` 增加到期时间与过期索引，schema_version 写入 2 |
| `0002_v2_to_v3.sql` | `platform.compute_jobs` 增加租约字段与未完结任务唯一索引，schema_version 写入 3 |
| `0003_v3_to_v4.sql` | 新增 `social` schema 及好友、队伍、邀请、传音表，schema_version 写入 4 |
| `0004_v4_to_v5.sql` | `identity.players` 增加 `player_seq`；推进 settings/ActionIntent 存档标签至 5 |
| `0005_v5_to_v6.sql` | 推进 loadout、ActionIntent、LoadoutDocument 存档标签至 6 |
| `0006_v6_to_v7.sql` | 扩展队伍档案、散人池和聊天队伍链接字段，schema_version 写入 7 |
| `0007_v7_to_v8.sql` | 推进 settings `queuePaused` 存档标签至 8 |
| `0008_v8_to_v9.sql` | 推进 progression `traitIds` 存档标签至 9 |
| `0010_v9_to_v10.sql` | 新增账号风控信号/事件表与索引，schema_version 写入 10 |
| `0011_v10_to_v11.sql` | 修复账号风控事件约束，schema_version 写入 11 |
| `0012_v11_to_v12.sql` | 推进 loadout `abilityTriggers` 存档标签至 12 |
| `0013_v12_to_v13.sql` | 新增邀请码与玩家邀请关系，schema_version 写入 13 |
| `0014_v13_to_v14.sql` | 推进 settings `tutorialStep` 存档标签至 14 |
| `0015_v14_to_v15.sql` | 推进 settings `tutorialRewardsStep` 存档标签至 15 |
| `0016_v15_to_v16.sql` | 推进 actionQueue `isPinned` 存档标签至 16 |
| `0017_v16_to_v17.sql` | 推进 world `nodeBuildingUsages` 存档标签至 17 |
| `0018_v17_to_v18.sql` | 推进战斗属性点数通道与 `criticalDamagePoints` 存档标签至 18 |
| `0019_v18_to_v19.sql` | 新增组队讨伐持久化字段与会话表，schema_version 写入 19 |
| `0020_v19_to_v20.sql` | 推进 actionQueue 组队讨伐参与载荷标签至 20 |
| `0021_v20_to_v21.sql` | 仅推进库级版本至 21；旧 partySession/party.expedition 玩家载荷不能无损迁移，须由 `reset-outdated-players.sh` 交互确认清零 |
| `0022_v21_to_v22.sql` | 推进 duel 分段行动账本 `combatants` 战斗单位统计标签至 22（可缺省解码，表结构未变） |
| `0023_v22_to_v23.sql` | 推进 actionQueue 装配展示载荷标签至 23：参与成员快照增 `equipment`、斗法回放增 `opponentSkills`/`opponentEquipment`（可缺省解码，表结构未变） |
| `0024_v23_to_v24.sql` | 组队讨伐会话唯一权威运行态与成员结算收件箱（`social.party_sessions`/`party_session_inbox`），schema_version 写入 24 |
| `0025_v24_to_v25.sql` | `economy.transactions` 增 (created_at, transaction_type) 时间窗索引，schema_version 写入 25 |
| `0026_v25_to_v26.sql` | `market.trades` 增 (buyer_id, traded_at)/(seller_id, traded_at) 复合索引，schema_version 写入 26 |
| `0027_v26_to_v27.sql` | `section_flush_queue` 改追加式收件箱（queue_id 自增主键），schema_version 写入 27 |
| `0028_v27_to_v28.sql` | 新增 `market.settlement_cursors` 每玩家结算游标，schema_version 写入 28 |
| `0029_v28_to_v29.sql` | `social.parties` 增 `pvp_enabled` 队伍斗法开关（§7.10.4），schema_version 写入 29 |
| `0030_v29_to_v30.sql` | 推进战内 Buff 跨波携带态 `combatBuffs`、组队讨伐参与载荷与阵法全队标记存档标签至 30（可缺省解码，表结构未变） |
| `0031_v30_to_v31.sql` | `game.player_projection` 增 `offline_since` 离线锚点投影列（存量离线行按提交头补锚），settings 分段增 `offlineSinceAt`（可缺省解码），schema_version 写入 31 |
| `0032_v31_to_v32.sql` | world 分段建筑效果增 `monsterWeakenRatio`（封魔阵怪物削弱，可缺省解码）、组队会话规格增 `MonsterWeakenRatio`，表结构未变，schema_version 写入 32 |
| `0037_v36_to_v37.sql` | 停服备份后显式执行；旧活跃全量托管会话按已提交检查点归并未耗余量退款并写经济流水，终局 inbox 保留奖励及槽时钟，未初始化行仅结束；会话 JSON 切换在线钱包/离线储备，数据库版本 37、玩家分段仍为 36；事务失败全回滚，重执行不重复退款 |
| `0038_v37_to_v38.sql` | 新增 `economy.shop_daily_purchases` 系统商店每日限购认领行（与经济事务同事务累加），数据库版本 38、玩家分段与存档标签仍为 36；纯表结构新增，可自动链执行 |
| `0039_v38_to_v39.sql` | `market.item_stats` 增 reference_price 字段（EMA 成交均价），schema_version 写入 39，存档标签未变 |
| `0040_v39_to_v40.sql` | loadout 分段新增 consumableTriggers 消耗品触发映射，存档标签推进至 37，schema_version 写入 40 |
| `0041_v40_to_v41.sql` | progression 分段新增 heavenGate 五行灵根状态，存档标签推进至 38，schema_version 写入 41 |
| `0042_v41_to_v42.sql` | 放宽 `party_session_inbox.consumed_transaction_id` 约束（允许 NULL，外键改 ON DELETE SET NULL），解绑历史推演流水；`ix_section_flush_ready` 优化为单列 (next_attempt_at) 恢复 HOT；schema_version 写入 42，存档标签未变 |
| `0043_v42_to_v43.sql` | `transaction_lines` 外键补充 ON DELETE CASCADE；落地两级流水留存体系（长期流水 market/shop.buy/player.unlock_avatar 留 14 天，短期易失性流水留 2 小时并级联删除）；schema_version 写入 43，存档标签未变 |
| `0048_v47_to_v48.sql` | 战斗面板特质等级、Buff 来源与真实伤害统计均可缺省解码；三处玩家分段标签由 40 推进至 41，数据库版本推进至 48，不改写载荷 |
| `0049_v48_to_v49.sql` | 宗门、成员、申请邀请与离宗时间，启用宗门传音；不改变个人分段载荷（已补齐幂等约束与最小角色权限） |
| `0050_v49_to_v50.sql` | `social.chat_messages` 增发送者境界列；`social.parties.open_slots` 默认槽位调整为 3 |
| `0051_v50_to_v51.sql` | 新增队伍斗地主底注、准备状态及权威牌局检查点表 `social.doudizhu_games`（已补幂等与 CONFLICT 守卫） |
| `0052_v51_to_v52.sql` | 推进玩家八分段载荷标签至 42（战斗快照入战定格特质，可缺省解码），schema_version 写入 52 |
| `0053_v52_to_v53.sql` | 新增瞬时经济幂等防重表 `economy.transient_idempotency` 及清理索引；补全 `daohua_api`/`daohua_worker` 遗漏表及全序列权限，schema_version 写入 53 |
| `0054_v53_to_v54.sql` | `game.player_projection` 扩五列并新增 `game.leaderboard_snapshots`/`leaderboard_ranks` 与索引权限；推进玩家载荷标签至 43（`duelWins`/`duelLosses`、`publicLoadoutVisible` 可缺省），schema_version 写入 54 |
| `0055_v54_to_v55.sql` | `identity.accounts` 增 `is_bot boolean NOT NULL DEFAULT false` 并将 `bot_%` 账号标为 `true`；存档标签保持 43，schema_version 写入 55 |
| `0056_v55_to_v56.sql` | 新增双轨邮件三张表（`social.broadcast_mails`/`player_mail_states`/`player_mails`，可空 `expires_at` 支持永不过期）及角色/序列权限；存档标签保持 43，schema_version 写入 56 |
| `0057_v56_to_v57.sql` | 新增 PVP 斗法完整收益日志表 `game.duel_logs` 及 4 个索引、`ix_shop_daily_purchases_updated` 索引、四张高频热表 `fillfactor`/`autovacuum` 调优参数及角色/序列权限；存档标签保持 43，schema_version 写入 57 |
| `0058_v57_to_v58.sql` | 新增每日签到旁路状态表 `game.player_daily_checkins`（含周/月统计与 7 日签到位图）及角色权限；存档标签保持 43，schema_version 写入 58 |
| `0059_v58_to_v59.sql` | 队列与 outbox 增加 `status` 死信收口、`compute_jobs` 增加 `dead_count`、补齐留存与订单反查索引并调优高频写表 `fillfactor`/`autovacuum`；存档标签保持 43，schema_version 写入 59 |
| `0060_v59_to_v60.sql` | 新增传音自定义表情包多端同步旁路表 `social.player_stickers`（含活跃与软删除墓碑索引）及角色权限；存档标签保持 43，schema_version 写入 60 |
| `0061_v60_to_v61.sql` | 天雷/血煞阵盘触发时刻随战斗快照持久化（可缺省解码）；推进三处 v43 标签到 v44，并加入刷盘身份行锁函数及最小 worker 审计权限，schema_version 写入 61 |
| `0062_v61_to_v62.sql` | 新增兑换码旁路三张表（`economy.redeem_batches`/`redeem_codes`/`player_redeem_claims`）及 `daohua_api` 表与序列权限；存档标签保持 44，schema_version 写入 62 |
| `0063_v62_to_v63.sql` | `social.chat_messages` 增引用快照及点赞版本；新增 `social.chat_message_likes`（随消息裁剪级联删除）及 API 权限；存档标签保持 44，schema_version 写入 63 |
| `0064_v63_to_v64.sql` | `progression` 分段新增筑基期根基字段 `genjiPoints`/`genjiUnlocked`（可缺省解码）；推进三处玩家存档标签 `44 -> 45`，schema_version 写入 64 |
| `0065_v64_to_v65.sql` | 补齐 `platform.integration_outbox(delivered_at) WHERE delivered_at IS NOT NULL` 与 `identity.auth_sessions(account_id) WHERE revoked_at IS NULL` 部分索引；存档标签保持 45，schema_version 写入 65 |
| `0066_v65_to_v66.sql` | 新增道友攻略与配装付费查阅 7 张表（`social.guide_*` / `social.loadout_inspect_grants`）及 `daohua_api` 授权；`settings` 分段新增 `loadoutInspectPrice`（可缺省解码为 0），推进三处存档标签 `45 -> 46`，schema_version 写入 66 |
| `0067_v66_to_v67.sql` | 秘境副本组队表结构升级（`social.parties` 纳 `'dungeon'`、难度 `0..10`、`dungeon_id`/`dungeon_repeat_count`、`party_members.assist_mode`、`party_seekers` 纳 `'dungeon'`）；`progression` 新增秘境体力锚点、`actionQueue` 远征新增秘境标记（均可缺省解码），推进三处存档标签 `46 -> 47`，schema_version 写入 67 |
| `0068_v67_to_v68.sql` | 战斗统计新增紧凑 PVP 斗法记录（`duel` 分段 `duelRecords` 与 `actionQueue` 分段 `viewerRecord`，均可缺省解码），推进三处存档标签 `47 -> 48`，schema_version 写入 68 |
| `0069_v68_to_v69.sql` | 符箓与阵法技艺每级提升 1% 对应伤害（`CombatantStats` 新增 `talismanDamageBonusPoints`/`formationDamageBonusPoints`，均可缺省解码为 0），推进三处存档标签 `48 -> 49`，schema_version 写入 69 |
| `0070_v69_to_v70.sql` | 对弈剥离队伍耦合（移除 `parties.doudizhu_stake`、`party_members.doudizhu_ready`），重建 `social.doudizhu_games` 为 `game_id` 主键的八阶全局匹配牌局表（含旧在途托管牌局无损退费），存档标签保持 49，schema_version 写入 70 |
| `0071_v70_to_v71.sql` | 双阵营对称战斗与 1~5v1~5 多方斗法协议（`DuelScriptEvent` 增 `attackerUnitIndex`/`targetUnitIndex`、`DuelPlaybackState` 增 `selfUnitIndex`/`selfUnits`/`opponentUnits`，均可缺省解码），推进三处存档标签 `49 -> 50`，schema_version 写入 71 |
| `0072_v71_to_v72.sql` | 新战斗流派特质、护盾与术法槽符箓冷却（`CombatantSnapshot` 增 `shield`/`lastShanshenbuTriggerAtSeconds`/`lastDirectDamageAtSeconds`，`PlayerCombatStateDocument` 增 `talismanCooldowns`，均可缺省解码），推进三处存档标签 `50 -> 51`，schema_version 写入 72 |
| `0073_v72_to_v73.sql` | 追忆装备四大机制特效（`CombatantSnapshot` 增 `lastEleiTriggerAtSeconds`/`starfallTriggered`、`CombatantStats` 增 `equipmentPassives`，均可缺省解码），推进三处存档标签 `51 -> 52`，schema_version 写入 73 |
| `0074_v73_to_v74.sql` | 角色预设与开场换装：组队就绪代次、私有配装及会话复位凭证；三处玩家载荷标签 `52 -> 53`，schema_version 写入 74 |
| `0075_v74_to_v75.sql` | 定时与循环邮件系统：新增 `social.scheduled_mails` 计划表、到期/终态部分索引及角色/序列权限；存档标签保持 `53`，schema_version 写入 75 |
| `0076_v75_to_v76.sql` | 筑基期 30 级消耗品与符阵体系拓展：`CombatantSnapshot` 新增可选字段 `lastZhenyueTriggerAtSeconds`（可缺省解码为 null），推进三处玩家存档标签 `53 -> 54`，schema_version 写入 76 |
| `0077_v76_to_v77.sql` | 战斗统计来源细分：`CombatUnitStatDocument` 新增可选 `damageSources`/`healingSources`（可缺省解码为 null），推进三处玩家存档标签 `54 -> 55`，schema_version 写入 77 |
| `0078_v77_to_v78.sql` | 读指定技能与停普攻，推进三处玩家存档标签 `55 -> 56`，schema_version 写入 78；不改写 JSON 或校验和 |
| `0079_v78_to_v79.sql` | 新增角色名片「完全隐藏」查看例外动态配置表 `social.player_card_access_accounts` 及 `daohua_api` 最小 DML 权限；存档标签保持 `56`，schema_version 写入 79 |
| `0080_v79_to_v80.sql` | 月卡系统（「太初月令」）：新增 `game.player_monthly_cards` 旁路状态表与角色最小权限、`game.player_projection` 增 `monthly_card_expires_at` 列、推进三处玩家存档标签 `56 -> 57`，schema_version 写入 80 |
| `0081_v80_to_v81.sql` | 单次兑换码同批多兑（卡密模式）：`economy.redeem_batches` 新增 `allow_multiple_per_player boolean NOT NULL DEFAULT false` 与 `ck_redeem_batches_multi_single_use` 约束（仅限 `single_use` 开启）；存档标签保持 `57`，schema_version 写入 81 |
| `0082_v81_to_v82.sql` | 坊市云游散修托底与传音议价：新增 `market.npc_offers`、`market.npc_bailout_daily_usage`、`market.npc_virtual_pool` 三张表、索引及 `daohua_api` 最小 DML 权限；存档标签保持 `57`，schema_version 写入 82 |
| `0083_v82_to_v83.sql` | 道友攻略升级为多板块论坛（攻略/提问/Bug/交易）：扩展 `social.guide_posts` 板块/状态/红点/采纳/解决列及索引，新增 `social.forum_comments`、`social.forum_general_daily_quotas`、`social.forum_general_weekly_quotas`、`social.forum_question_reward_pairs` 四张表及 `daohua_api` 最小 DML 权限；存档标签保持 `57`，schema_version 写入 83 |
| `0084_v83_to_v84.sql` | 命石道具与多槽位兼容传送点系统：`world` 分段新增可缺省解码字段 `teleportAnchors`（默认 `null`）与 `mingshiTeleportCooldownUntilUnixSeconds`（默认 `0`），推进三处玩家存档标签 `57 -> 58`，无 DDL 变更，schema_version 写入 84 |
| `0085_v84_to_v85.sql` | 技艺特质与生产路线（TASK-20261205-02）：`actionQueue` 分段 `QueuedActionState` 新增可缺省解码字段 `lockedTechniqueTraits`（默认 `null`），推进三处玩家存档标签 `58 -> 59`，无 DDL 变更，schema_version 写入 85 |
| `0086_v85_to_v86.sql` | 战斗流派与双极转换：增加双极两个 Buff 效果通道、单人波间携带与已排定动作时长字段；三处玩家存档标签 `59 -> 60`，不重写载荷或校验和，无 DDL 变更，schema_version 写入 86 |
| `0087_v86_to_v87.sql` | 论坛反馈板块五档状态分类：扩展 `social.guide_posts.status` 约束纳入 `adopted`（已采纳）与 `fixed`（已修复），并按官方回复标识幂等回填历史反馈帖归类状态；存档标签保持 `60`，schema_version 写入 87 |
| `0088_v87_to_v88.sql` | 月卡会员传音表情包托管与配额淘汰：新增 `social.chat_image_uploads`（全服去重与 200 MB FIFO 淘汰账本）与 `social.chat_image_upload_events`（5/分、60/时、120/天 上传频控）及 `daohua_api` 最小 DML/序列权限；存档标签保持 `60`，schema_version 写入 88 |
| `0089_v88_to_v89.sql` | 战斗释放条件升级（TASK-20261213-02）：新增剩余读条时间 `casting-remaining-seconds` 与可选 `logic`（`and`/`or`）连接符；三处玩家存档标签 `60 -> 61`，快照最低读者升至 `61`，无 DDL 变更，不重写载荷或校验和，schema_version 写入 89 |
| `0090_v89_to_v90.sql` | 突破金丹十五道途与九重天劫（TASK-20261213-03）：`progression` 新增金丹多道途与激活态、`loadout` 配装预设新增可选金丹道途、`actionQueue` 战斗快照新增血线转阶段与渡劫元数据及 7 个新战内 Buff 通道；三处玩家存档标签 `61 -> 62`，快照最低读者升至 `62`，无 DDL 变更，不重写载荷或校验和，schema_version 写入 90 |
| `0091_v90_to_v91.sql` | 洞府系统、三域建筑叠加与专属灵田（TASK-20261215-02）：`social.zongmen_members` 增 `can_manage_lingtian` 独立权限列，新增 `game.dongfu` 与 `game.lingtian_slots` 两张表及最小角色权限；`world` 分段新增可缺省锚点与灵田池投影，推进三处玩家存档标签 `62 -> 63`（快照最低读者升至 `63`），schema_version 写入 91 |
| `0092_v91_to_v92.sql` | 全通用净化/挡伤战斗符丹与金丹七道天劫磨炼重构（TASK-20261215-03）：新增 `debuff-count`/`debuff-stacks` 触发条件与 `BuffEffectChannel` 41..43，无 DDL 变更、不重写载荷与校验和，推进三处玩家存档标签 `63 -> 64`（快照最低读者升至 `64`），schema_version 写入 92 |
| `0093_v92_to_v93.sql` | 金丹择道二段式凝丹与渡劫置顶插队优化（TASK-20261215-04）：`progression` 分段新增可缺省解码字段 `jindanSelectedPathId` / `jindanPendingWaves`，无 DDL 变更、不重写载荷与校验和，推进三处玩家存档标签 `64 -> 65`（快照最低读者升至 `65`），schema_version 写入 93 |
| `0094_v93_to_v94.sql` | 战斗消耗品与持续效果统一时钟分流：将 `social.party_sessions` 运行态与未消费 `social.party_session_inbox` 中 `SessionConsumableSlot` 的 `sustainedExpiresAtUnixSeconds` 幂等折算为 `sustainedRemainingSeconds`，玩家八分段存档标签保持 `65`，无 DDL 变更，schema_version 写入 94 |
| `0095_v94_to_v95.sql` | 双极改为单层方向状态；[离线转换](#0095-双极转换)玩家及组队检查点，分段标签及读者地板 `65 → 66`，库版本 `95`。 |
| `0096_v95_to_v96.sql` | 新增竞技场状态、分局回放和发奖幂等键三张表及最小权限，不改写玩家存档。 |
| `0097_v96_to_v97.sql` | 战斗冻结与讨伐分场配装可缺省；三处玩家标签 `66 → 67`，快照最低读者保持 `66`，不重写载荷与校验和。 |
| `0098_v97_to_v98.sql` | [离线升级双极层数](#0098-双极层数)，三处玩家标签 `67 → 68`，快照最低读者保持 `66`。 |
| `0099_v98_to_v99.sql` | 停写备份后增加本人历史卡列，封存未开赛旧剧本、清空对应预计算比分，保留签位与已开赛记录。避开开赛时刻，核对场次后再恢复写入。 |
| `0101_v100_to_v101.sql` | 停写备份后转换进行中组队（含首领、斗法配装）和未完赛竞技场镜像；缺失有效冻结等级中止，先核查镜像或等待结算。状态头、分段、刷写队列 v69 → v70，读者地板 v66。 |
| `0102_v101_to_v102.sql` | 停写备份后为进行中或仍有未消费结算的组队检查点按冻结成员顺序补齐零储灵；状态头、分段、刷写队列 v70 → v71，读者地板 v66。玩家储灵缺省为零，法宝槽为空，不重写玩家分段。 |
| `0103_v102_to_v103.sql` | [离线升级法宝强化与实付威能](#0103-法宝强化)，三处玩家标签 v71 → v72，读者地板 v66。 |
| `0105_v104_to_v105.sql` | 停写备份后新增队员携带元神标记，三处玩家标签 v73 → v74，不改写载荷。 |
| `0106_v105_to_v106.sql` | 停写备份后新增账号当前设备摘要、归属时间与索引，不回填，不改玩家载荷。 |
| `0107_v106_to_v107.sql` | 新增系统商店每周限购认领表与留存索引，不回填玩家资产或存档。 |
| `0104_v103_to_v104.sql` | 奇物消耗品快照字段可缺省。停写备份后将状态头、分段与刷写队列标签 v72 → v73，新阵盘通道要求读者 v73，不重写载荷与校验和。 |
| `0100_v99_to_v100.sql` | 金丹开劫标记与失败层数可缺省，停写备份后将状态头、分段与刷写队列标签从 v68 推至 v69，最低读者仍为 v66，不重写载荷与校验和。 |
| `0108_v107_to_v108.sql` | 新增拍卖行拍品、竞价记录和商会周期库存表，无存量数据迁移。 |
| `0109_v108_to_v109.sql` | 商会每日整包竞拍。停写备份，保留玩家拍品和竞价，删除直购统计表。 |
| `0110_v109_to_v110.sql` | 金丹装备与锻造合并、穿戴门槛 Lv.43、装配全局顺位，见 [0110](#0110-金丹装备)。 |
| `0111_v110_to_v111.sql` | [金丹被动](#0111-金丹被动)清除旧归潮、明灭临时状态，玩家载荷和最低读者均升至 v76。 |
| `0112_v111_to_v112.sql` | 停写备份，转换竞技场报名及截止记录；[核对补录](../docs/backend/db-version-changes.md#v111---v112)。 |
| `0113_v112_to_v113.sql` | 命名配装可选炼化属性顺位覆盖，三处玩家载荷标签 v76 → v77，最低读者维持 v76；无 DDL 或载荷改写。 |
| `0114_v113_to_v114.sql` | 批量强化已达标件数，三处玩家载荷标签 v77 → v78，最低读者维持 v76；无 DDL 或载荷改写。 |

> 说明：节点公共建筑表 `game.node_buildings` 属于 v3 权威 DDL 的一部分，由 `PostgresSchema.Sql` 的 `CREATE TABLE IF NOT EXISTS` 在启用 schema bootstrap 的进程启动时自动补齐，因此不单独提供迁移脚本。仅在既有 v3 库且**全部**进程都关闭 schema bootstrap 时，才需要人工执行等价 `CREATE TABLE IF NOT EXISTS`（结构见 `src/Server/Clean/PostgresSchema.cs`）。

## 0110 金丹装备

- 库 v109 / 玩家载荷 v74 → 库 v110 / 玩家载荷 v75（快照最低读者 v73）。保留同名 SQL、Node 入口及共用的 `shuangji-migration.mjs`，需要 Node.js 22+。先在备份还原的隔离库演练，再停写、备份并执行 `DB_CONTAINER=<容器名> DB_USER=<用户名> DB_NAME=<库名> node migrations/0110_v109_to_v110.mjs`；不用 Docker 时改用本机回环 psql。禁止只改版本号。
- 先在旧版撤销或结清金丹装备活动挂单、预留、议价、竞拍，核对解冻资产。等待含金丹装备的竞技场赛事完成，结算相关队伍、未消费收件箱及发件箱，排空补算、核对死信、等待租约释放。遇到实例、未领邮件、兑换奖励引用删除编号，需先人工逐项归并并核对数量；不得清空资产或直接丢弃历史流水。异常数量、提交头或分段校验失败须从备份核实，未确认提交前保持停写。
- 编号表见[版本台账](../docs/backend/db-version-changes.md#v109---v110)。同一玩家、同一强化变体余额相加，商会虚拟库存同理；终态订单、成交及不可变流水维持历史标识。正式分段和排队分段（含死信）重算长度与校验和；以正式分段及严格更新的 pending 中的最新境界判定穿戴，同版本冲突或死信未被严格更新版本覆盖时阻断，低于 Lv.43 解除金丹六槽及冻结配装引用，不返还额外物品。预设与行动队列保留并改号，队列进度与次数不变。删除编号的派生行情从盘口移除。
- 锻造门槛仍为 42，穿戴门槛为 43。12 个改号配方和保留编号的丹羽两仪囊（42）前置材料不同，相关本体或元神队列自动暂停，玩家核对新配方后自行恢复或取消，避免按新材料直接扣款。
- 复查三处载荷标签、提交头、删除编号余额归零及合并前后分玩家分变体总量一致，抽查 Lv.42 与 Lv.43 穿戴、强化、锻造与预设后恢复写入。失败整事务回滚；不确定时先查版本和账实，禁止跳步。

## 0111 金丹被动

- 库 v110 / 玩家载荷 v75 → 库 v111 / 玩家载荷 v76（快照最低读者 v76）。先在隔离还原库演练。停写、备份、排空未完成补算、等待租约释放。保留同名 SQL、Node.js 22+ 入口与共用的 `shuangji-migration.mjs`。容器内 psql 使用 `DB_CONTAINER=<容器名> DB_USER=<用户名> DB_NAME=<库名> node migrations/0111_v110_to_v111.mjs`；本机 psql 仅限回环地址。本地迁移链自动调用；生产仅执行 SQL 的链路须先在停写窗口单独完成该步骤。
- 正式分段及刷写队列（含死信）只转换 combat、action_queue、world（元神）。同步检查进行中或仍待消费的组队冻结与运行态、未消费收件箱。按[台账](../docs/backend/db-version-changes.md#v110---v111)仅移除三个旧战内状态，保留其余条目、顺序和数字原值。已消费历史不改。核对三处标签均为 v76、库版本 v111、提交头校验和与本体/元神战斗进度后恢复写入；失败保持停写，查验备份和版本，不得跳步改标签。

# 数据库与存档版本变更台账（`vX -> vY`）

本文档是《道化太初》持久化演进的**唯一版本变更登记台账**。凡涉及可能影响存量数据库、玩家存档或旧资产加载的改动，**在任务完成时必须**：
1. 推进版本号并在本文档按 `## vX -> vY` 顺序滚动登记；
2. **同步增量编写当前最新版本的迁移/修复脚本 `migrations/NNNN_v{from}_to_v{to}.sql`**（并更新 `migrations/README.md`），保障本地测试库可就地平滑升级；
3. 在 `prod-release` 正式发布前，通读本台账并交叉对账 `git diff` 与 `migrations/` 链条，**检查是否有遗漏或断链**后再发布。

> 当前线上参考水位（以 `TASK-20261114-23` 发布为准）：`yuohira` 正式服数据库 `platform.schema_version = 54`、玩家八分段存档 `SectionCodec = 43`（`MinReadableSchemaVersion = 41`）。

---

## 一、强制登记与增量脚本触发条件（全部纳入）

凡代码或配置涉及以下**任意一类**改动，必须将 `PostgresSchema.Version` 单调 `+1`（全局统一版本号），同步更新空库权威脚本 `PostgresSchema.Sql`（如有 DDL 变动），在本文档末尾追加一节 `## vX -> vY`，并**在任务完成时增量编写 `migrations/NNNN_v{from}_to_v{to}.sql`**：

1. **数据库结构与权限（DDL / DCL）**
   - 新增/删除/修改 schema、表、列、默认值、`CHECK`/外键/唯一约束、索引、序列；
   - `deploy/postgres-local-roles.sql` 中 `daohua_bootstrap` / `daohua_api` / `daohua_worker` 等最小权限角色的授权变化。
2. **玩家存档与持久化载荷（`SectionCodec` / JSON 检查点）**
   - 玩家八分段（`progression` / `loadout` / `bag` / `combat` / `action_queue` / `duel` / `world` / `settings`）或 `game.player_action_queue`、`social.party_sessions` 等持久 JSON 的字段增删、改名、类型/单位变更；
   - `SectionCodec.CurrentSchemaVersion` 升级规则：仅玩家八分段结构或语义变化时 `+1`；可缺省解码的 additive 新增保持 `MinReadableSchemaVersion` 不抬（旧客户端透明续用），仅**破坏性变更**才将 `MinReadableSchemaVersion` 推进至 `CurrentSchemaVersion` 并要求客户端强更。
3. **影响存量存档加载的配表变更（`config/game-data/**`）**
   - 删除或重命名已持久化引用的 `item.*` / `equipment.*` / `ability.*` / `trait.*` / `action.*` / `forge.*` / `node.*` / `building.*` 等 ID；
   - 修改已有配表 ID 对应的堆叠/消耗语义或关键数值单位，导致老存档反序列化抛 `DomainException` 或结算错乱的改动。

---

## 二、日常开发与发版检查分工

1. **日常开发完成时**：
   - 修改 `src/Server/Clean/PostgresSchema.cs`（`Version` 与 `Sql`）、`src/Domain/Persistence/SectionCodec.cs`、`config/game-data/**` 等源码与配表，并在**本文档**完整填报 `## vX -> vY` 变更条目。
   - **必须增量编写 `migrations/NNNN_v{from}_to_v{to}.sql`**（含幂等 DDL、角色 `GRANT`/`OWNER`、存量回填/配表替换、必要时的存档标签推进以及 `platform.schema_version` 写入），同步更新 [`migrations/README.md`](../../migrations/README.md)，并在本地运行 `scripts/migrate-local-db.sh --dry-run`（或实际执行）验证，确保本地开发/测试库可直接就地升级。
   - 若极个别破坏性变更确实无法通过单步自动 SQL 完成（例如必须离线重编码 Brotli JSON 或涉及不可自动裁决的重置），须在对应条目与 `migrations/README.md` 明确标注不可自动迁移原因（本地走 `scripts/reset-outdated-players.sh` 交互确认 `RESET`）。
2. **正式服发布前（`prod-release` 查漏与收口）**：
   - 发布前在 **阶段 0** 核对生产库实际 `platform.schema_version`（记为 `v_prod`）与代码目标 `PostgresSchema.Version`（记为 `v_target`），**通读本文档 `[v_prod -> ... -> v_target]` 全部章节**并与 `git diff`、`migrations/` 链条交叉校验。
   - **重点检查是否有遗漏或断链**：
     - **正常路径（无遗漏且全链路连续覆盖 `v_prod -> target_ver`）**：复核已有 `migrations/NNNN_vX_to_vY.sql` 内容完整无误（DDL/权限/回填/存档标签齐备），直接走 `release-prod.sh` / `deploy-prod.sh` 链式迁移。
     - **遗漏补齐路线（发现某步缺失脚本或出现断链）**：针对尚未被 `migrations/` 连续覆盖的跨度 `[covered_ver -> target_ver]`，补齐单个或缺失的事务脚本 `migrations/NNNN_v{covered_ver}_to_v{target_ver}.sql`（汇总缺失的 DDL、权限 `GRANT`、回填、配表 ID 替换与存档标签推进），同步更新 [`migrations/README.md`](../../migrations/README.md) 并提交后再构建推送。
     - **停写手动迁移路线（特殊情况）**：对涉及真实资产退款/补偿、需离线重写 Brotli JSON 载荷重算 SHA-256、或需交互式核对的复杂配表删项，分步完成镜像推送与全库备份后，在阶段 2.5 停写窗口手工执行文档指引的 SQL / `.mjs` 脚本并验收版本与标签零不一致，再执行 `deploy-prod.sh`。

---

## 三、变更条目标准模板（复制使用）

```markdown
## v{from} -> v{to}

- **变更日期**：YYYY-MM-DD HH:mm:ss
- **关联任务**：`TASK-YYYYMMDD-XX`（简述）
- **数据库版本**：`PostgresSchema.Version` {from} -> {to}
- **存档载荷标签**：`SectionCodec.CurrentSchemaVersion` 未变（保持 {S}） / {S1} -> {S2}；`MinReadableSchemaVersion` 保持 {M} / 升至 {S2}
- **迁移脚本状态**：已完成 `migrations/NNNN_v{from}_to_v{to}.sql`（本地校验通过） / 需停写人工迁移（说明原因）
- **存量处理结论**：无需额外处理 / 仅推进版本号或存档标签 / 需执行 SQL 回填或清理 / 需离线重写存档载荷或人工介入

### 1. 变了什么
- 【库结构/权限】……（写明具体 schema.table.column、约束、索引、role GRANT）
- 【存档载荷】……（写明分段名、字段名、JSON 默认值兼容性；未变则写「无」）
- 【配表/持久化语义】……（写明删改/重命名的 ID 映射表，如 `old.id -> new.id`；未变则写「无」）

### 2. 是否需要处理存量数据
- 说明原因：……（例如：新字段可缺省解码为默认语义 / `NOT NULL` 无默认值必须回填 / 已删配表 ID 会导致 `DomainException` 需替换或回收……）

### 3. 如果要处理，怎么处理
- 【增量迁移脚本 `migrations/NNNN_v{from}_to_v{to}.sql` 要点 / 人工停服执行语句与校验 SQL】：
  ```sql
  -- 给出幂等 DDL、角色 GRANT、存量 UPDATE/替换逻辑、以及必要的校验语句
  ```
- 【离线脚本 / 人工步骤】（若不涉及可写「无」）：……
```

---

## 四、版本演进登记簿

> 按版本升序追加；**v54 为当前线上正式服运行基线，v55 起纳入本台账规范。**

## v54 -> v55

- **变更日期**：2026-11-14 23:42:27
- **关联任务**：`TASK-20261114-24`（机器人账号 `is_bot` 标记与附近玩家/排行榜屏蔽）
- **数据库版本**：`PostgresSchema.Version` 54 -> 55
- **存档载荷标签**：`SectionCodec.CurrentSchemaVersion` 保持 `43`；`MinReadableSchemaVersion` 保持 `41`
- **迁移脚本状态**：已有 `migrations/0055_v54_to_v55.sql`（新规切换前的最后一版随提交生成的独立脚本）
- **存量处理结论**：需执行 SQL 加列与存量机器人账号打标（已固化于 `0055` 脚本）

### 1. 变了什么
- 【库结构/权限】`identity.accounts` 新增 `is_bot boolean NOT NULL DEFAULT false` 列；不新增独立索引或额外表；现有 `daohua_api` / `daohua_bootstrap` 对 `identity.accounts` 的权限不变。
- 【存档载荷】无变更（玩家八分段载荷与标签保持 `v43`）。
- 【配表/持久化语义】认证会话透传 `is_bot`，`OnlinePresenceRegistry` 过滤附近机器人、`LeaderboardRuntime` 排行物化与宗门成员统计过滤 `NOT is_bot`。

### 2. 是否需要处理存量数据
- **需要**：线上已存在通过 `DaoHua-MarketBots` 注入的 `bot_%` 市场机器人账号；新注册账号默认 `is_bot = false`，若不把存量 `bot_%` 账号批量回填为 `is_bot = true`，既有机器人仍会出现在全服排行榜、附近玩家列表和宗门成员统计中。

### 3. 如果要处理，怎么处理
- 【合入合并迁移脚本的 SQL 指引】：
  ```sql
  ALTER TABLE identity.accounts
      ADD COLUMN IF NOT EXISTS is_bot boolean NOT NULL DEFAULT false;

  UPDATE identity.accounts
     SET is_bot = true
   WHERE is_bot = false
     AND login_normalized LIKE 'bot\_%' ESCAPE '\';
  ```
- 【离线脚本 / 人工步骤】：无（注意若 `prod` 存在前缀不是 `bot_` 的特殊测试/机器人账号，发版后按实际 `login_normalized` 清单补标 `is_bot = true` 并等待整点榜刷新或重启一次应用）。

---

## v55 -> v56

- **提交/阶段**：邮件系统与双轨优化上线（`TASK-20261115-06`、`TASK-20261116-05` 永不过期支持）
- **玩家分段载荷版本**：`43 -> 43`（无变化：邮件完全旁路 `player_state_sections`，不侵入八分段载荷）
- **迁移脚本状态**：已有 `migrations/0056_v55_to_v56.sql`

### 1. 变了什么
- 在 `PostgresSchema.Sql` 新增 3 张 `social.*` 邮件双轨表与对应索引，并在 `deploy/postgres-local-roles.sql` 向 `daohua_api`、`daohua_worker` 授予 `SELECT, INSERT, UPDATE, DELETE` 权限：
  1. `social.broadcast_mails`（全服群发公告只存 1 行：`broadcast_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY`、`title`、`body`、`sender_name`、`attachments jsonb`、`only_existing_players boolean`、`created_at`、`expires_at timestamptz NULL`、`revoked_at`）；
  2. `social.player_mail_states`（按玩家稀疏建行：`player_id uuid PRIMARY KEY`、`read_ids bigint[]`、`claimed_ids bigint[]`、`deleted_ids bigint[]`、`updated_at`）；
  3. `social.player_mails`（个人定向邮件：`mail_id uuid PRIMARY KEY`、`player_id uuid`、`title`、`body`、`sender_name`、`attachments jsonb`、`has_attachments boolean`、`is_read boolean`、`is_claimed boolean`、`created_at`、`expires_at timestamptz NULL`）。
- 同步更新 `PostgresRetentionWorker`：`mail.claim` 归入 14 天长期保留流水白名单，并定期分批清理 `expires_at IS NOT NULL AND expires_at < now()` 的过期个人邮件与过期群发公告（`expires_at IS NULL` 表示永不过期，不自动清理）。

### 2. 是否需要处理存量数据
- **无需迁移存量玩家数据**：全服首次新增三张空表与索引，存量玩家存档（`player_state_heads` / `player_state_sections`）与既有账号数据零改动、零回填；唯一需确保应用连接角色对新增表持有完整 DML 与 `social` 序列权限（已固化在 `migrations/0056_v55_to_v56.sql`）。

### 3. 如果要处理，怎么处理
- 【合入合并迁移脚本的 SQL 指引】（已收拢至 `migrations/0056_v55_to_v56.sql`）：
  ```sql
  CREATE TABLE IF NOT EXISTS social.broadcast_mails (
      broadcast_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      title text NOT NULL,
      body text NOT NULL,
      sender_name text NOT NULL,
      attachments jsonb NOT NULL DEFAULT '[]'::jsonb,
      only_existing_players boolean NOT NULL DEFAULT true,
      created_at timestamptz NOT NULL,
      expires_at timestamptz NULL,
      revoked_at timestamptz NULL
  );
  CREATE INDEX IF NOT EXISTS ix_broadcast_mails_active
      ON social.broadcast_mails(expires_at, created_at DESC)
      WHERE revoked_at IS NULL;

  CREATE TABLE IF NOT EXISTS social.player_mail_states (
      player_id uuid PRIMARY KEY,
      read_ids bigint[] NOT NULL DEFAULT '{}'::bigint[],
      claimed_ids bigint[] NOT NULL DEFAULT '{}'::bigint[],
      deleted_ids bigint[] NOT NULL DEFAULT '{}'::bigint[],
      updated_at timestamptz NOT NULL
  );

  CREATE TABLE IF NOT EXISTS social.player_mails (
      mail_id uuid PRIMARY KEY,
      player_id uuid NOT NULL,
      title text NOT NULL,
      body text NOT NULL,
      sender_name text NOT NULL,
      attachments jsonb NOT NULL DEFAULT '[]'::jsonb,
      has_attachments boolean NOT NULL DEFAULT false,
      is_read boolean NOT NULL DEFAULT false,
      is_claimed boolean NOT NULL DEFAULT false,
      created_at timestamptz NOT NULL,
      expires_at timestamptz NULL
  );
  CREATE INDEX IF NOT EXISTS ix_player_mails_player_created
      ON social.player_mails(player_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS ix_player_mails_expires
      ON social.player_mails(expires_at);

  DO $$
  BEGIN
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'daohua_bootstrap') THEN
          EXECUTE 'ALTER TABLE social.broadcast_mails OWNER TO daohua_bootstrap';
          EXECUTE 'ALTER TABLE social.player_mail_states OWNER TO daohua_bootstrap';
          EXECUTE 'ALTER TABLE social.player_mails OWNER TO daohua_bootstrap';
      END IF;
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'daohua_api') THEN
          EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON social.broadcast_mails, social.player_mail_states, social.player_mails TO daohua_api';
          EXECUTE 'GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA social TO daohua_api';
      END IF;
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'daohua_worker') THEN
          EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON social.broadcast_mails, social.player_mail_states, social.player_mails TO daohua_worker';
          EXECUTE 'GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA social TO daohua_worker';
      END IF;
  END $$;
  ```
- 【离线脚本 / 人工步骤】：无。

---

## v56 -> v57

- **提交/阶段**：持久化白名单规范与高频落盘根治（`TASK-20261116-06`）
- **玩家分段载荷版本**：`43 -> 43`（无变化：八分段结构与编码格式不变）
- **迁移脚本状态**：已有 `migrations/0057_v56_to_v57.sql`

### 1. 变了什么
- **新增结构**：
  1. `game.duel_logs`（PVP 斗法完整收益日志表）：记录 `duel_log_id`、`duel_id`（唯一索引保证同一场斗法幂等落库）、`initiator_player_id` / `target_player_id`（外键 `ON DELETE CASCADE`）、`initiator_name` / `target_name`、`initiator_power` / `target_power`、`node_id`、`winner_player_id`、`outcome`（`initiator_win` / `target_win` / `draw`）、`forfeited`、`initiator_gains jsonb` / `initiator_losses jsonb` / `target_gains jsonb` / `target_losses jsonb`、`duration_seconds`、`occurred_at`；并建 `ix_duel_logs_occurred`、`ix_duel_logs_initiator`、`ix_duel_logs_target` 与 `ux_duel_logs_duel_id`。
  2. `economy.shop_daily_purchases` 新增时间索引 `ix_shop_daily_purchases_updated(updated_at)`，支撑 30 天超期限购流水清理。
  3. 高频更新状态/队列/临时幂等表设置存储与清理参数（`player_state_heads` / `player_state_sections` `fillfactor = 80`，`section_flush_queue` / `transient_idempotency` `fillfactor = 70` 及更积极的 `autovacuum` 阈值），抑制 HOT 更新膨胀。
- **权限矩阵**：`deploy/postgres-local-roles.sql` 向 `daohua_api` 与 `daohua_worker` 授予 `game.duel_logs` 读写删权限。
- **行为与留存策略**：
  - 高频单人模拟/行动（采集、制造、强化、秘术、PVE、`ability.learn`、`item.use`、`heaven_gate`、`item.discard`、`item.sell`、`tutorial.skip`）统一 `PersistLedger = false`，不再写入 `economy.transactions`；在线 `AdvanceAllAsync` 在内存缓冲资产增量，于关键边界（登入补算、下线、停机、库交互前对账、斗法结束）或每 **10 分钟**（`OnlineCheckpointIntervalSeconds = 600`）原子刷盘。
  - `PostgresRetentionWorker` 改为每 **5 分钟**多批清理：`economy.transient_idempotency` 保留 **2 小时**，非白名单 `economy.transactions` 即刻排空，5 类白名单账本/日志（含 `market.trades`、`market.orders` 已完结无引用行、`game.duel_logs`、`identity.audit_events` 等）统一保留 **30 天**，已完结冷挂机任务 `platform.compute_jobs` 保留 **2 天**。

### 2. 是否需要处理存量数据
- **表结构与历史冗余流水清理**：
  - 既有库需要创建 `game.duel_logs`、索引与 `ix_shop_daily_purchases_updated`，并授予 `daohua_api` / `daohua_worker` 权限。
  - 存量历史上写入的 `simulation.reward`、`item.discard`、`item.sell`、`ability.learn`、`item.use`、`heaven_gate` 等非白名单 `economy.transactions` 行将在升级后由 `PostgresRetentionWorker` 每 5 分钟自动分批清理（级联清理 `economy.transaction_lines`），无需全表锁删；`market.trades_archive_*` / `audit_events_archive_*` 超 30 天历史归档分区由 `market-ledger-archive.sh` 自动清理。
  - 存量玩家八分段载荷保持 `v43`，无需转换或重置玩家存档。

### 3. 如果要处理，怎么处理
- 【合入合并迁移脚本的 SQL 指引】：
  ```sql
  CREATE TABLE IF NOT EXISTS game.duel_logs (
      duel_log_id uuid PRIMARY KEY,
      duel_id varchar(96) NOT NULL,
      initiator_player_id uuid NOT NULL REFERENCES identity.players(player_id) ON DELETE CASCADE,
      initiator_name varchar(64) NOT NULL,
      initiator_power double precision NOT NULL DEFAULT 0,
      target_player_id uuid NOT NULL REFERENCES identity.players(player_id) ON DELETE CASCADE,
      target_name varchar(64) NOT NULL,
      target_power double precision NOT NULL DEFAULT 0,
      node_id varchar(128) NOT NULL,
      winner_player_id uuid NULL,
      outcome varchar(24) NOT NULL CHECK (outcome IN ('initiator_win', 'target_win', 'draw')),
      forfeited boolean NOT NULL DEFAULT false,
      initiator_gains jsonb NOT NULL DEFAULT '[]'::jsonb,
      initiator_losses jsonb NOT NULL DEFAULT '[]'::jsonb,
      target_gains jsonb NOT NULL DEFAULT '[]'::jsonb,
      target_losses jsonb NOT NULL DEFAULT '[]'::jsonb,
      duration_seconds double precision NOT NULL DEFAULT 0,
      occurred_at timestamptz NOT NULL
  );
  CREATE UNIQUE INDEX IF NOT EXISTS ux_duel_logs_duel_id ON game.duel_logs(duel_id);
  CREATE INDEX IF NOT EXISTS ix_duel_logs_occurred ON game.duel_logs(occurred_at DESC);
  CREATE INDEX IF NOT EXISTS ix_duel_logs_initiator ON game.duel_logs(initiator_player_id, occurred_at DESC);
  CREATE INDEX IF NOT EXISTS ix_duel_logs_target ON game.duel_logs(target_player_id, occurred_at DESC);

  CREATE INDEX IF NOT EXISTS ix_shop_daily_purchases_updated
      ON economy.shop_daily_purchases(updated_at);

  ALTER TABLE game.player_state_heads SET (fillfactor = 80, autovacuum_vacuum_scale_factor = 0.05, autovacuum_analyze_scale_factor = 0.02);
  ALTER TABLE game.player_state_sections SET (fillfactor = 80, autovacuum_vacuum_scale_factor = 0.05, autovacuum_analyze_scale_factor = 0.02);
  ALTER TABLE platform.section_flush_queue SET (fillfactor = 70, autovacuum_vacuum_scale_factor = 0.02, autovacuum_vacuum_cost_limit = 1000);
  ALTER TABLE economy.transient_idempotency SET (fillfactor = 70, autovacuum_vacuum_scale_factor = 0.05, autovacuum_vacuum_cost_limit = 1000);

  DO $$
  BEGIN
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'daohua_bootstrap') THEN
          EXECUTE 'ALTER TABLE game.duel_logs OWNER TO daohua_bootstrap';
      END IF;
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'daohua_api') THEN
          EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON game.duel_logs TO daohua_api';
      END IF;
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'daohua_worker') THEN
          EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON game.duel_logs TO daohua_worker';
      END IF;
  END $$;
  ```
- 【离线脚本 / 人工步骤】：若生产此前运行历史大量积累导致 `economy.transactions` 存在数百万旧非白名单流水，可在发版低峰观察 `PostgresRetentionWorker` 5 分钟批次自然排空并触发一次 `VACUUM (ANALYZE) economy.transactions, economy.transaction_lines;` 回收物理页。

---

## v57 -> v58

- **变更日期**：2026-11-16 18:52:00
- **关联任务**：`TASK-20261116-09`（每日签到系统与高密度独立弹窗）
- **数据库版本**：`PostgresSchema.Version` 57 -> 58
- **存档载荷标签**：`SectionCodec.CurrentSchemaVersion` 保持 `43`；`MinReadableSchemaVersion` 保持 `41`
- **迁移脚本状态**：已有 `migrations/0058_v57_to_v58.sql`
- **存量处理结论**：新增独立空表与角色授权，存量玩家存档与账号数据无需回填

### 1. 变了什么
- 【库结构/权限】在 `PostgresSchema.Sql` 新增 `game.player_daily_checkins`（`player_id uuid PRIMARY KEY REFERENCES identity.players(player_id) ON DELETE CASCADE`、`last_claim_day_index bigint`、`last_claim_date char(10)`、`streak_days integer`、`total_days integer`、`last_reward_merit integer`、`week_start_day_index bigint`、`week_days integer`、`week_merit integer`、`week_days_mask smallint`、`month_key integer`、`month_days integer`、`month_merit integer`、`last_claimed_at timestamptz`、`updated_at timestamptz`），并在 `deploy/postgres-local-roles.sql` 向 `daohua_api`、`daohua_worker` 授予 `SELECT, INSERT, UPDATE, DELETE` 权限。
- 【存档载荷】无变更（签到状态独立于玩家八分段，保持 `v43`）。
- 【配表/持久化语义】签到领奖发放 `item.gongde-bound`（绑定功德），通过 `PostgresEconomyRepository.CommitCoreAsync`（`PersistLedger = false` + `economy.transient_idempotency`）与 `game.player_daily_checkins` 在同一 `Serializable` 事务内原子提交。

### 2. 是否需要处理存量数据
- **无需回填存量玩家数据**：首次上线新表为空表，存量玩家首次访问或登录时天然处于「未签到（可领取）」初始态；发版前只需执行幂等建表与权限授予。

### 3. 如果要处理，怎么处理
- 【合入合并迁移脚本的 SQL 指引】：
  ```sql
  CREATE TABLE IF NOT EXISTS game.player_daily_checkins (
      player_id uuid PRIMARY KEY REFERENCES identity.players(player_id) ON DELETE CASCADE,
      last_claim_day_index bigint NOT NULL,
      last_claim_date char(10) NOT NULL,
      streak_days integer NOT NULL CHECK (streak_days >= 1),
      total_days integer NOT NULL CHECK (total_days >= 1),
      last_reward_merit integer NOT NULL CHECK (last_reward_merit BETWEEN 10 AND 999),
      week_start_day_index bigint NOT NULL DEFAULT 0,
      week_days integer NOT NULL DEFAULT 0 CHECK (week_days >= 0),
      week_merit integer NOT NULL DEFAULT 0 CHECK (week_merit >= 0),
      week_days_mask smallint NOT NULL DEFAULT 0,
      month_key integer NOT NULL DEFAULT 0,
      month_days integer NOT NULL DEFAULT 0 CHECK (month_days >= 0),
      month_merit integer NOT NULL DEFAULT 0 CHECK (month_merit >= 0),
      last_claimed_at timestamptz NOT NULL,
      updated_at timestamptz NOT NULL
  );

  DO $$
  BEGIN
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'daohua_bootstrap') THEN
          EXECUTE 'ALTER TABLE game.player_daily_checkins OWNER TO daohua_bootstrap';
      END IF;
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'daohua_api') THEN
          EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON game.player_daily_checkins TO daohua_api';
      END IF;
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'daohua_worker') THEN
          EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON game.player_daily_checkins TO daohua_worker';
      END IF;
  END $$;
  ```
- 【离线脚本 / 人工步骤】：无。

---

## v58 -> v59

- **变更日期**：2026-11-17 03:30:00
- **关联任务**：全仓持久化死信收口、锁序对齐、索引补齐与留存短事务拆分（热修复加固批次四 / `TASK-20261117-02`）
- **数据库版本**：`PostgresSchema.Version` 58 -> 59
- **存档载荷标签**：`SectionCodec.CurrentSchemaVersion` 保持 `43`；`MinReadableSchemaVersion` 保持 `41`
- **迁移脚本状态**：已完成 `migrations/0059_v58_to_v59.sql`
- **存量处理结论**：幂等加列、重建部分索引与参数调优，存量行与玩家存档保持不变

### 1. 变了什么
- 【库结构/权限】
  1. `platform.section_flush_queue` 与 `platform.integration_outbox` 新增 `status varchar(16) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'dead'))`，将就绪索引收窄为 `WHERE status = 'pending'` 并新增死信清理索引（`ix_section_flush_dead`、`ix_outbox_dead`）。
  2. `platform.compute_jobs` 新增 `dead_count integer NOT NULL DEFAULT 0 CHECK (dead_count >= 0)` 与 `ix_compute_jobs_dead_player`（`WHERE status = 'dead'`），超过 5 次终态判死后进入 24 小时冷却闸门，防止坏玩家状态无限循环重演。
  3. 补齐清理与关联反查索引：`identity.auth_sessions(expires_at)` / `(revoked_at) WHERE revoked_at IS NOT NULL`、`economy.reservations(updated_at) WHERE status <> 'active'`、`market.orders(updated_at) WHERE status IN ('filled','cancelled','expired')`、`market.trades(buy_order_id)` / `(sell_order_id)`、`market.settlement_claims(claimed_at)`、`social.party_session_inbox(consumed_at) WHERE consumed_at IS NOT NULL`。
  4. 为高频写入表 `game.player_projection`、`game.player_runtime_leases`、`economy.player_asset_balances` 配置 `fillfactor` 与 `autovacuum` 阈值；无新增表或角色权限变更。
- 【存档载荷】无变更（玩家八分段结构与标签保持 `v43`）。
- 【配表/持久化语义】`PostgresRetentionRepository.PruneAsync` 改按逐表独立短事务分批清理并纳入过期运行时租约/7 天死信；`PostgresSectionRepository` 统一先锁 `identity.players` 并在冷挂机写入前桥接未落盘 `section_flush_queue` pending 行；`PostgresPlayerOwnershipRepository.RenewAsync` 增加 `lease_until > now()` 守卫。

### 2. 是否需要处理存量数据
- **无需回填或重置存量存档**：新增列均带有安全默认值 `'pending'` / `0`，存量表数据直接生效，不改变任何既有表语义，玩家八分段维持 `v43`。

### 3. 如果要处理，怎么处理
- 【合入合并迁移脚本的 SQL 指引】：见 [`migrations/0059_v58_to_v59.sql`](../../migrations/0059_v58_to_v59.sql)（单事务内幂等加列、加约束、重建索引、设置 `fillfactor`/`autovacuum` 并写入 `platform.schema_version = 59`）。
- 【离线脚本 / 人工步骤】：无。

---

## v59 -> v60

- **变更日期**：2026-11-17 04:45:00
- **关联任务**：`TASK-20261117-03`（表情包上限 100 个、多端同步与自动上传重传；与 `v0.3.12` 合流顺延自原草案 `v59`）
- **数据库版本**：`PostgresSchema.Version` 59 -> 60
- **存档载荷标签**：`SectionCodec.CurrentSchemaVersion` 保持 `43`；`MinReadableSchemaVersion` 保持 `41`
- **迁移脚本状态**：已完成 `migrations/0060_v59_to_v60.sql`
- **存量处理结论**：新增独立旁路空表与角色授权，存量玩家存档与账号数据无需回填

### 1. 变了什么
- 【库结构/权限】在 `PostgresSchema.Sql` 新增 `social.player_stickers`（`player_id uuid NOT NULL REFERENCES identity.players(player_id) ON DELETE CASCADE`、`sticker_id varchar(64) NOT NULL`、`url varchar(200) NOT NULL`、`sha256 char(64) NULL`、`mime varchar(32) NOT NULL DEFAULT ''`、`use_count integer NOT NULL DEFAULT 0`、`last_used_at bigint NOT NULL DEFAULT 0`、`added_at bigint NOT NULL`、`updated_at bigint NOT NULL`、`needs_reupload boolean NOT NULL DEFAULT false`、`deleted_at bigint NULL`、`PRIMARY KEY (player_id, sticker_id)`）及索引 `ix_player_stickers_player_active` / `ix_player_stickers_deleted_cleanup`，并在 `deploy/postgres-local-roles.sql` 向 `daohua_api`、`daohua_worker` 授予 `SELECT, INSERT, UPDATE, DELETE` 权限。
- 【清理策略】`PostgresRetentionWorker` 按独立短事务定期清理 `deleted_at IS NOT NULL` 超过 30 天的软删除墓碑行。
- 【存档载荷】无变更（表情包同步完全旁路玩家八分段与 ECS，保持 `v43`）。
- 【配表/持久化语义】单角色活跃表情包上限为 `100` 个（服务端按 `player_id` 事务建议锁串行校验）。

### 2. 是否需要处理存量数据
- **无需回填存量玩家数据**：首次上线新表为空表，存量玩家原存于浏览器本地的旧表情包会在首次登录同步时自动认领合并至云端。

### 3. 如果要处理，怎么处理
- 【合入合并迁移脚本的 SQL 指引】：见 [`migrations/0060_v59_to_v60.sql`](../../migrations/0060_v59_to_v60.sql)（建表、建索引、`OWNER`/`GRANT` 与写入 `platform.schema_version = 60`）：
  ```sql
  CREATE TABLE IF NOT EXISTS social.player_stickers (
      player_id uuid NOT NULL REFERENCES identity.players(player_id) ON DELETE CASCADE,
      sticker_id varchar(64) NOT NULL,
      url varchar(200) NOT NULL CHECK (char_length(url) > 0),
      sha256 char(64) NULL,
      mime varchar(32) NOT NULL DEFAULT '',
      use_count integer NOT NULL DEFAULT 0 CHECK (use_count >= 0),
      last_used_at bigint NOT NULL DEFAULT 0 CHECK (last_used_at >= 0),
      added_at bigint NOT NULL CHECK (added_at >= 0),
      updated_at bigint NOT NULL CHECK (updated_at >= 0),
      needs_reupload boolean NOT NULL DEFAULT false,
      deleted_at bigint NULL CHECK (deleted_at IS NULL OR deleted_at >= 0),
      PRIMARY KEY (player_id, sticker_id)
  );
  CREATE INDEX IF NOT EXISTS ix_player_stickers_player_active
      ON social.player_stickers(player_id, use_count DESC, last_used_at DESC, added_at DESC)
      WHERE deleted_at IS NULL;
  CREATE INDEX IF NOT EXISTS ix_player_stickers_deleted_cleanup
      ON social.player_stickers(deleted_at)
      WHERE deleted_at IS NOT NULL;

  DO $$
  BEGIN
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'daohua_bootstrap') THEN
          EXECUTE 'ALTER TABLE social.player_stickers OWNER TO daohua_bootstrap';
      END IF;
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'daohua_api') THEN
          EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON social.player_stickers TO daohua_api';
      END IF;
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'daohua_worker') THEN
          EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON social.player_stickers TO daohua_worker';
      END IF;
  END $$;
  ```
- 【离线脚本 / 人工步骤】：无。

## v60 -> v61

- **变更日期**：2026-11-17（America/New_York）
- **关联任务**：`TASK-20261117-14`（审查来源 `TASK-20261117-13` A4、B1、B3：阵盘内置冷却、死信、身份行锁与 worker 权限）
- **数据库版本**：`PostgresSchema.Version` 60 -> 61
- **存档载荷标签**：`SectionCodec.CurrentSchemaVersion` 43 -> 44；`MinReadableSchemaVersion` 保持 41
- **迁移脚本状态**：`migrations/0061_v60_to_v61.sql` 已用独立 PostgreSQL 18（基线 v60 DDL）完成 dry-run、执行和重执行，并核对三处标签与原始载荷、校验和。未在任何现有库运行。
- **存量处理结论**：只推进存档标签，不修改检查点、钱包或校验和，不清库。

### 1. 变了什么

- 【库结构/权限】新增 `game.lock_player_for_section_flush(uuid)`，只锁定指定身份行，不返回身份字段；固定 `search_path`、撤销 `PUBLIC` 执行，向 API/worker 授予执行。worker 另获 outbox 审计所需的指定列插入和 `event_id` 读取权限。身份、命令回执、租约、账本等留存只由 API 执行，不为 worker 扩权。无表或列变化；空库登记 schema v61。
- 【存档载荷】`action_queue` 远征状态及共享战斗检查点的战斗单位快照新增 `lastTianleiTriggerAtSeconds`、`lastXueshaTriggerAtSeconds`，各自使用战斗时钟秒。缺省或 null 表示无触发记录。
- 【配表/持久化语义】不改阵盘触发概率、冷却长度或结算顺序。

### 2. 是否需要处理存量数据

- v43 历史快照没有触发时刻，不能回推迁移瞬间尚未耗尽的内置冷却。此类在途战斗首次从旧快照恢复时仍按旧行为视为未记录；之后新快照保留真实触发时刻。战外存档无行为变化。
- 新字段可缺省解码，不重写 JSON、Brotli 字节或 SHA-256；持久队列与组队会话检查点无单独玩家载荷标签。

### 3. 如果要处理，怎么处理

- 停止所有写者、备份全库后，从 v60 应用独立 SQL；脚本在同一事务内将提交头、落盘分段及全部刷盘收件箱的 v43 标签改为 v44，校验没有其他标签残留后，部署刷盘加锁函数及上述权限再登记 v61；仅为已存在的权限组授权。检测到非预期标签即失败，不盲贴标签。
- 用隔离库验证迁移、重执行和标签零漂移，再由匹配版本的主服/worker/计算节点接管；旧镜像不能直接接管 v61 库。如需回退，须另行批准恢复停写前备份或前向修复，不只回滚镜像。

## v61 -> v62

- **变更日期**：2026-11-18 19:58:00
- **关联任务**：`TASK-20261118-03`（兑换码系统设计与全栈实装）
- **数据库版本**：`PostgresSchema.Version` 61 -> 62
- **存档载荷标签**：`SectionCodec.CurrentSchemaVersion` 未变（保持 `44`）；`MinReadableSchemaVersion` 保持 `41`
- **迁移脚本状态**：已完成 `migrations/0062_v61_to_v62.sql`（纯新增旁路表与角色授权，幂等安全）
- **存量处理结论**：无需处理存量玩家数据，仅建新表、授权 `daohua_api` 并登记 `schema_version = 62`

### 1. 变了什么
- 【库结构/权限】在 `economy` schema 下新增三张旁路表：`economy.redeem_batches`（批次主表，支持 `universal` 通用口令码与 `single_use` 批次单次码）、`economy.redeem_codes`（全服唯一归一化口令码池）、`economy.player_redeem_claims`（每玩家每批次永久防重记录），配套创建批次时间序、按批查码与核销明细索引；仅向 `daohua_api` 授予三张表的 DML 权限及 `redeem_batches_batch_id_seq` 的 `USAGE, SELECT`（独立 `daohua_worker` 不接触兑换码表，保持最小权限）。
- 【存档载荷】无变更（玩家八分段载荷与标签保持 `v44`）。
- 【配表/持久化语义】兑换码入账复用 `economy.transactions`（`transaction_type = 'ops.redeem'`，已被 `PostgresRetentionWorker` 的 `LIKE 'ops.%'` 白名单规则纳入 30 天留存清理），玩家已兑记录 `economy.player_redeem_claims` 永久留存防重复领取。

### 2. 是否需要处理存量数据
- **不需要**：三张新表初始为空，不涉及任何既有玩家八分段、钱包余额或市场挂单的结构改动，在线/离线存量存档零影响。

### 3. 如果要处理，怎么处理
- 【增量迁移脚本 `migrations/0062_v61_to_v62.sql` 要点】：
  ```sql
  CREATE TABLE IF NOT EXISTS economy.redeem_batches (...);
  CREATE TABLE IF NOT EXISTS economy.redeem_codes (...);
  CREATE TABLE IF NOT EXISTS economy.player_redeem_claims (...);
  GRANT SELECT, INSERT, UPDATE, DELETE
      ON economy.redeem_batches, economy.redeem_codes, economy.player_redeem_claims
      TO daohua_api;
  GRANT USAGE, SELECT ON SEQUENCE economy.redeem_batches_batch_id_seq TO daohua_api;
  INSERT INTO platform.schema_version(version, applied_at)
      VALUES (62, now()) ON CONFLICT (version) DO NOTHING;
  ```
- 【离线脚本 / 人工步骤】：无。

## v62 -> v63

- **变更日期**：2026-11-18 16:46:44
- **关联任务**：`TASK-20261118-04`（传音气泡交互与移动端分享）
- **数据库版本**：`PostgresSchema.Version` 62 -> 63
- **存档载荷标签**：保持 `44`，最低可读标签不变。
- **迁移脚本**：`migrations/0063_v62_to_v63.sql`，支持目标版本重试，不依赖运行时迁移器。

### 1. 变了什么

- `social.chat_messages` 增三列可空引用快照（原消息 ID、发送者、原始正文）和默认 0 的 `like_version`。引用不外键关联原消息，因此原消息裁剪不影响已有引用。
- `social.chat_message_likes` 按消息/玩家唯一，只保留当前点赞状态，随原消息级联删除。同一消息的点赞设置在父消息行锁内判定幂等并推进版本，历史在同一查询快照内得到计数、版本和查看者状态。仅为 `daohua_api` 授予新表查询、插入和删除权限。

### 2. 是否需要处理存量数据

- 不需要。旧消息引用为空、点赞为零、版本为 0；不改消息正文、队伍链接、玩家载荷或标签。

### 3. 如果要处理，怎么处理

- 备份后在停写窗口执行独立迁移，确认 `platform.schema_version` 为 63 且三处玩家载荷标签仍为 44，再启动匹配版本。空库由 `PostgresSchema.Sql` 直接初始化为 v63。回退不能只更换旧镜像，须经单独授权恢复备份或前向修复。

## v63 -> v64

- **变更日期**：2026-11-19 02:50:00
- **关联任务**：`TASK-20261119-01`（筑基期专属事件「根基」设计与全栈实装）
- **数据库版本**：`PostgresSchema.Version` 63 -> 64
- **存档载荷标签**：`SectionCodec.CurrentSchemaVersion` `44 -> 45`；`MinReadableSchemaVersion` 保持 `41`
- **迁移脚本状态**：已完成 `migrations/0064_v63_to_v64.sql`（支持目标版本幂等重试）
- **存量处理结论**：仅推进三处存档标签 `44 -> 45` 并登记 `schema_version = 64`，不修改载荷字节或校验和

### 1. 变了什么
- 【库结构/权限】无 DDL、索引或角色权限变更；`PostgresSchema.Sql` 空库初始化登记 `schema_version = 64`。
- 【存档载荷】玩家八分段 `progression`（`PlayerProgressionState`）新增 `genjiPoints: int = 0`（已凝练根基点数）与 `genjiUnlocked: bool = false`（根基常驻解锁标记），均为 additive 可缺省解码字段。
- 【配表/持久化语义】无已持久化配表 ID 删改；已处于 `Lv.31+` 的存量角色加载后由 `GenjiRules.IsUnlocked` 自动判定为已解锁根基，处于 `Lv.30` 满修为的存量角色同样立即可见并可凝练根基。

### 2. 是否需要处理存量数据
- **仅需推进存档标签**：旧 `v44` 载荷缺省反序列化 `genjiPoints = 0, genjiUnlocked = false` 完全符合尚未凝练根基的初始业务语义，无需重写 JSON/Brotli 字节或重算 `head.checksum`（`ComputeHeadChecksum` 不含 `schema_version`）。

### 3. 如果要处理，怎么处理
- 【增量迁移脚本 `migrations/0064_v63_to_v64.sql` 要点】：
  ```sql
  UPDATE game.player_state_heads SET schema_version = 45 WHERE schema_version = 44;
  UPDATE game.player_state_sections SET schema_version = 45 WHERE schema_version = 44;
  UPDATE platform.section_flush_queue SET schema_version = 45 WHERE schema_version = 44;
  -- 校验无非 45 标签残留后写入版本 64
  INSERT INTO platform.schema_version(version, applied_at)
      VALUES (64, now()) ON CONFLICT (version) DO NOTHING;
  ```
- 【离线脚本 / 人工步骤】：无。

## v64 -> v65

- **变更日期**：2026-11-22 01:18:00
- **关联任务**：全仓静态审查性能与索引加固（`P2-2`）
- **数据库版本**：`PostgresSchema.Version` 64 -> 65
- **存档载荷标签**：`SectionCodec.CurrentSchemaVersion` 保持 `45`；`MinReadableSchemaVersion` 保持 `41`
- **迁移脚本状态**：已完成 `migrations/0065_v64_to_v65.sql`（支持目标版本幂等重试）
- **存量处理结论**：仅补齐两个幂等部分索引并登记 `schema_version = 65`，无需改写存量行或玩家存档载荷

### 1. 变了什么
- 【库结构/权限】新增 `platform.ix_outbox_delivered`（`platform.integration_outbox(delivered_at) WHERE delivered_at IS NOT NULL`）与 `identity.ix_auth_sessions_account_active`（`identity.auth_sessions(account_id) WHERE revoked_at IS NULL`）；角色权限无变更。
- 【存档载荷】无变更（保持 `v45`）。
- 【配表/持久化语义】无变更。

### 2. 是否需要处理存量数据
- **无需改写业务数据**：索引建立自动覆盖现有数据行，纯增量 DDL。

### 3. 如果要处理，怎么处理
- 【增量迁移脚本 `migrations/0065_v64_to_v65.sql` 要点】：
  ```sql
  CREATE INDEX IF NOT EXISTS ix_outbox_delivered
      ON platform.integration_outbox(delivered_at)
      WHERE delivered_at IS NOT NULL;

  CREATE INDEX IF NOT EXISTS ix_auth_sessions_account_active
      ON identity.auth_sessions(account_id)
      WHERE revoked_at IS NULL;

  INSERT INTO platform.schema_version(version, applied_at)
      VALUES (65, now()) ON CONFLICT (version) DO NOTHING;
  ```
- 【离线脚本 / 人工步骤】：无。

## v65 -> v66

- **变更日期**：2026-11-24 20:12:00
- **关联任务**：`TASK-20261124-02`（道友攻略板块与配装付费查阅系统）
- **数据库版本**：`PostgresSchema.Version` 65 -> 66
- **存档载荷标签**：`SectionCodec.CurrentSchemaVersion` `45 -> 46`；`MinReadableSchemaVersion` 保持 `41`
- **迁移脚本状态**：已完成 `migrations/0066_v65_to_v66.sql`（支持目标版本幂等重试）
- **存量处理结论**：幂等创建 7 张 `social.*` 表并授权 `daohua_api`，推进三处玩家存档标签 `45 -> 46`，登记 `schema_version = 66`

### 1. 变了什么
- 【库结构/权限】在 `social` schema 下新增 7 张表及索引：`social.guide_posts`、`social.guide_daily_quotas`、`social.guide_post_views`、`social.guide_post_likes`、`social.guide_post_unlocks`、`social.guide_post_tips`、`social.loadout_inspect_grants`；在 `deploy/postgres-local-roles.sql` 与迁移脚本中将属主归于 `daohua_bootstrap` 并向 `daohua_api` 授予 `SELECT, INSERT, UPDATE, DELETE`；`PostgresRetentionWorker` 将 `'guide.reward'`、`'privacy.inspect'` 纳入 30 天白名单账本留存，并定期清理超期授权/每日额度/软删除帖子。
- 【存档载荷】玩家八分段 `settings`（`PlayerSettingsState` / `SettingsDocument`）新增 `loadoutInspectPrice: double = 0`（非公开配装时的付费查阅价格，additive 可缺省解码为 `0` 即完全隐藏）。
- 【配表/持久化语义】无配表 ID 删改。

### 2. 是否需要处理存量数据
- **仅需建表授权并推进存档标签**：旧 `v45` 存档载荷不含 `loadoutInspectPrice` 时缺省解码为 `0`，原本公开的角色维持公开，原本隐藏的角色维持完全隐藏，无需重写 JSON/Brotli 载荷或校验和。

### 3. 如果要处理，怎么处理
- 【增量迁移脚本 `migrations/0066_v65_to_v66.sql` 要点】：
  ```sql
  -- 1) CREATE TABLE IF NOT EXISTS social.guide_posts / guide_daily_quotas / guide_post_views /
  --    guide_post_likes / guide_post_unlocks / guide_post_tips / loadout_inspect_grants 及索引；
  -- 2) ALTER TABLE OWNER TO daohua_bootstrap + GRANT SELECT, INSERT, UPDATE, DELETE TO daohua_api；
  -- 3) 推进存档标签：
  UPDATE game.player_state_heads SET schema_version = 46 WHERE schema_version = 45;
  UPDATE game.player_state_sections SET schema_version = 46 WHERE schema_version = 45;
  UPDATE platform.section_flush_queue SET schema_version = 46 WHERE schema_version = 45;
  INSERT INTO platform.schema_version(version, applied_at)
      VALUES (66, now()) ON CONFLICT (version) DO NOTHING;
  ```
- 【离线脚本 / 人工步骤】：无。


## v66 -> v67

- **变更日期**：2026-11-25 17:45:00
- **关联任务**：`TASK-20261125-01`（追忆副本系统全栈实现）
- **数据库版本**：`PostgresSchema.Version` 66 -> 67
- **存档载荷标签**：`SectionCodec.CurrentSchemaVersion` `46 -> 47`；`MinReadableSchemaVersion` 保持 `41`
- **迁移脚本状态**：已完成 `migrations/0067_v66_to_v67.sql`（支持目标版本幂等重试）
- **存量处理结论**：幂等升级 `social.parties`、`social.party_members`、`social.party_seekers` 约束与列，推进三处玩家存档标签 `46 -> 47`，登记 `schema_version = 67`

### 1. 变了什么
- 【库结构/权限】
  - `social.parties`：`activity_kind` CHECK 新增 `'dungeon'`，`difficulty` CHECK 由 `0..5` 放宽为 `0..10`（虚境 3 档 + 现世 8 阶共 11 档），新增列 `dungeon_id varchar(128) NOT NULL DEFAULT ''` 与 `dungeon_repeat_count integer NOT NULL DEFAULT 1 CHECK (dungeon_repeat_count = -1 OR (dungeon_repeat_count >= 1 AND dungeon_repeat_count <= 99))`；
  - `social.party_members`：新增列 `assist_mode boolean NOT NULL DEFAULT false`（追忆副本助战标记）；
  - `social.party_seekers`：`activity_kind` CHECK 新增 `'dungeon'`。角色权限无变更（既有表授权自动覆盖新列）。
- 【存档载荷】
  - `progression`（`PlayerProgressionState`）新增 `tiliValue: int = 0`、`tiliUpdatedAtUnixSeconds: double = 0`（均为 additive 可缺省解码；旧存档解码得 `tiliUpdatedAtUnixSeconds = 0` 时，首次查询自动按首日初始额度 `240` 点激活）；
  - `actionQueue`（`CombatExpeditionState`）新增 `dungeonId: string? = null`、`dungeonTotalWaves: int? = null`、`dungeonEnergyCharged: bool = false`（均为 additive 可缺省解码）。
- 【配表/持久化语义】新增 `config/game-data/dungeons/dungeons.json`、4 种秘境专属特殊材料、4 件秘境专属装备与 4 条锻造配方，未删改任何既有配表 ID。

### 2. 是否需要处理存量数据
- **仅需升级表约束/加列并推进存档标签**：旧 `v46` 存档缺失体力锚点时按 `InitialEnergy = 240` 自动初始化，既有行动与队伍数据保持默认语义，无需重写存量 JSON/Brotli 载荷或校验和。

### 3. 如果要处理，怎么处理
- 【增量迁移脚本 `migrations/0067_v66_to_v67.sql` 要点】：
  - 动态移除旧 `social.parties` / `social.party_seekers` 的 `activity_kind`/`difficulty` CHECK 约束并重建新约束，幂等 `ADD COLUMN IF NOT EXISTS` 补齐 `dungeon_id`/`dungeon_repeat_count`/`assist_mode`；
  - 推进 `game.player_state_heads`、`game.player_state_sections`、`platform.section_flush_queue` 的 `schema_version` 由 `46 -> 47`；
  - `INSERT INTO platform.schema_version(version, applied_at) VALUES (67, now()) ON CONFLICT (version) DO NOTHING`。
- 【离线脚本 / 人工步骤】：无。


## v67 -> v68

- **变更日期**：2026-11-25 22:10:00
- **关联任务**：`TASK-20261125-02`（战斗统计新增紧凑 PVP 斗法记录）
- **数据库版本**：`PostgresSchema.Version` 67 -> 68
- **存档载荷标签**：`SectionCodec.CurrentSchemaVersion` `47 -> 48`；`MinReadableSchemaVersion` 保持 `41`
- **迁移脚本状态**：已完成 `migrations/0068_v67_to_v68.sql`（支持目标版本幂等重试）
- **存量处理结论**：无 DDL/权限变更，仅推进三处玩家存档标签 `47 -> 48` 并登记 `schema_version = 68`

### 1. 变了什么
- 【库结构/权限】无。
- 【存档载荷】
  - `duel`（`PlayerBattleReportDocument`）新增 `duelRecords: DuelBattleRecordDocument[]? = null`（当前行动内最近 20 场 PVP 斗法紧凑记录，additive 可缺省解码为 `null`）；
  - `actionQueue`（`DuelPlaybackState`）新增 `viewerRecord: DuelBattleRecordDocument? = null`（进行中斗法视角紧凑记录，additive 可缺省解码为 `null`）。
- 【配表/持久化语义】无。

### 2. 是否需要处理存量数据
- **仅需推进存档标签**：旧 `v47` 存档缺失 `duelRecords` / `viewerRecord` 时缺省解码为 `null`，无需重写存量 JSON/Brotli 载荷或校验和。

### 3. 如果要处理，怎么处理
- 【增量迁移脚本 `migrations/0068_v67_to_v68.sql` 要点】：
  - 推进 `game.player_state_heads`、`game.player_state_sections`、`platform.section_flush_queue` 的 `schema_version` 由 `47 -> 48`；
  - `INSERT INTO platform.schema_version(version, applied_at) VALUES (68, now()) ON CONFLICT (version) DO NOTHING`。
- 【离线脚本 / 人工步骤】：无。


## v68 -> v69

- **变更日期**：2026-11-26 18:43:00
- **关联任务**：`TASK-20261126-07`（符箓与阵法技艺每级提升 1% 对应伤害）
- **数据库版本**：`PostgresSchema.Version` 68 -> 69
- **存档载荷标签**：`SectionCodec.CurrentSchemaVersion` `48 -> 49`；`MinReadableSchemaVersion` 保持 `41`
- **迁移脚本状态**：已完成 `migrations/0069_v68_to_v69.sql`（支持目标版本幂等重试）
- **存量处理结论**：无 DDL/权限变更，仅推进三处玩家存档标签 `48 -> 49` 并登记 `schema_version = 69`

### 1. 变了什么
- 【库结构/权限】无。
- 【存档载荷】
  - `CombatantStats`（随 `actionQueue` 远征/参与成员与 `duel` 斗法镜像快照序列化）新增 `talismanDamageBonusPoints: double = 0`（符箓伤害增幅点数）与 `formationDamageBonusPoints: double = 0`（阵法伤害增幅点数），均为 additive 可缺省解码字段；在线与补算重算属性时自动由 `loadout.techniqueExperiences` 实时派生。
- 【配表/持久化语义】无配表 ID 删改；`DataTool` 属性点数授权词汇表新增 `talismanDamageBonusPoints`、`formationDamageBonusPoints`。

### 2. 是否需要处理存量数据
- **仅需推进存档标签**：旧 `v48` 存档缺失上述两字段时缺省解码为 `0`，玩家恢复在线或下次属性解析即按既有 `techniqueExperiences` 自动生效，无需重写存量 JSON/Brotli 载荷或校验和。

### 3. 如果要处理，怎么处理
- 【增量迁移脚本 `migrations/0069_v68_to_v69.sql` 要点】：
  - 推进 `game.player_state_heads`、`game.player_state_sections`、`platform.section_flush_queue` 的 `schema_version` 由 `48 -> 49`；
  - `INSERT INTO platform.schema_version(version, applied_at) VALUES (69, now()) ON CONFLICT (version) DO NOTHING`。
- 【离线脚本 / 人工步骤】：无。


## v69 -> v70

- **变更日期**：2026-11-26 21:30:00
- **关联任务**：`TASK-20261126-10`（对弈独立同道子页与八阶全局匹配重构）
- **数据库版本**：`PostgresSchema.Version` 69 -> 70
- **存档载荷标签**：`SectionCodec.CurrentSchemaVersion` 保持 `49`；`MinReadableSchemaVersion` 保持 `41`
- **迁移脚本状态**：已完成 `migrations/0070_v69_to_v70.sql`（幂等安全）
- **存量处理结论**：移除队伍斗地主冗余列并重建 `social.doudizhu_games`（若有在途未结算旧托管牌局先无损退还已预扣底注），玩家八分段存档零变更

### 1. 变了什么
- 【库结构/权限】
  - `social.parties`：删除 `doudizhu_stake` 列；
  - `social.party_members`：删除 `doudizhu_ready` 列；
  - `social.doudizhu_games`：移除 `party_id` 主键，改为以 `game_id uuid PRIMARY KEY` 为主键，新增 `tier smallint NOT NULL CHECK (tier BETWEEN 1 AND 8)`、`player_ids uuid[] NOT NULL CHECK (cardinality(player_ids) = 3)`、`dismissed_by uuid[] NOT NULL DEFAULT '{}'::uuid[]`，配套创建部分 GIN 索引 `ix_doudizhu_games_players` 及活跃/终态更新时间索引 `ix_doudizhu_games_active_updated` / `ix_doudizhu_games_finished_updated`；`daohua_bootstrap` 属主与 `daohua_api` DML 授权不变。
- 【清理策略】`PostgresRetentionWorker` 将 `'doudizhu.escrow'` 纳入 30 天白名单流水（与 `'doudizhu.settlement'` 成对留存），并新增 `FinishedDouDiZhuGames` 自动清理结束超过 2 小时的终态牌局检查点。
- 【存档载荷】无变更（玩家八分段载荷与标签保持 `v49`）。
- 【配表/持久化语义】`DouDiZhuGameState` 移除 `partyId`，改为记录 `tier`（1~8）与 `escrowedStake`（`10 × BaseStake`）。

### 2. 是否需要处理存量数据
- **玩家存档与钱包无需重算**：仅若停服迁移瞬间恰有旧版 `status = 0` 且已预扣 `stakeEscrowed = true` 的未完结队伍斗地主，需将预扣底注退回各参与者灵石余额后再重建 `social.doudizhu_games` 表。

### 3. 如果要处理，怎么处理
- 【增量迁移脚本 `migrations/0070_v69_to_v70.sql` 要点】：
  - 检测旧表含 `party_id` 列时，遍历 `status = 0` 且 `stakeEscrowed = true` 的在途牌局退回 `baseStake` 至 `economy.player_asset_balances`，随后 `DROP TABLE social.doudizhu_games` 并按新结构重建表、索引与 `daohua_bootstrap`/`daohua_api` 权限；
  - `ALTER TABLE social.parties DROP COLUMN IF EXISTS doudizhu_stake`、`ALTER TABLE social.party_members DROP COLUMN IF EXISTS doudizhu_ready`；
  - `INSERT INTO platform.schema_version(version, applied_at) VALUES (70, now()) ON CONFLICT (version) DO NOTHING`。
- 【离线脚本 / 人工步骤】：无。


## v70 -> v71

- **变更日期**：2026-11-26 23:14:00
- **关联任务**：`TASK-20261126-13`（双阵营完全对称战斗引擎与 1~5v1~5 多方斗法协议重构）
- **数据库版本**：`PostgresSchema.Version` 70 -> 71
- **存档载荷标签**：`SectionCodec.CurrentSchemaVersion` `49 -> 50`；`MinReadableSchemaVersion` 保持 `41`
- **迁移脚本状态**：已完成 `migrations/0071_v70_to_v71.sql`（支持目标版本幂等重试）
- **存量处理结论**：无 DDL/权限变更，仅推进三处玩家存档标签 `49 -> 50` 并登记 `schema_version = 71`

### 1. 变了什么
- 【库结构/权限】无。
- 【存档载荷】
  - `actionQueue`（`DuelScriptEvent`）新增 `attackerUnitIndex: int = 0`、`targetUnitIndex: int = 0`（双方阵营内参战单位下标 `0..4`，additive 可缺省解码为 `0`）；
  - `actionQueue`（`DuelPlaybackState`）新增 `selfUnitIndex: int = 0`、`selfUnits: DuelPlaybackUnit[]? = null`、`opponentUnits: DuelPlaybackUnit[]? = null`（多方 1~5v1~5 斗法双方参战单位实时与冻结镜像，additive 可缺省解码为 `0`/`null`，旧 1v1 存档透明回退至顶层对手字段）。
- 【配表/持久化语义】无。

### 2. 是否需要处理存量数据
- **仅需推进存档标签**：旧 `v49` 存档缺失上述字段时按默认 `0`/`null` 透明解码，既有进行中的 1v1 斗法回放完全兼容，无需重写存量 JSON/Brotli 载荷或校验和。

### 3. 如果要处理，怎么处理
- 【增量迁移脚本 `migrations/0071_v70_to_v71.sql` 要点】：
  - 推进 `game.player_state_heads`、`game.player_state_sections`、`platform.section_flush_queue` 的 `schema_version` 由 `49 -> 50`；
  - `INSERT INTO platform.schema_version(version, applied_at) VALUES (71, now()) ON CONFLICT (version) DO NOTHING`。
- 【离线脚本 / 人工步骤】：无。

## v71 -> v72

- **变更日期**：2026-11-27 12:50:00
- **关联任务**：`TASK-20261126-05`（新战斗流派特质、护盾系统、三门神通与六符矩阵全栈实装）
- **数据库版本**：`PostgresSchema.Version` 71 -> 72
- **存档载荷标签**：`SectionCodec.CurrentSchemaVersion` `50 -> 51`；`MinReadableSchemaVersion` 保持 `41`
- **迁移脚本状态**：已完成 `migrations/0072_v71_to_v72.sql`（支持目标版本幂等重试）
- **存量处理结论**：无 DDL/权限变更，仅推进三处玩家存档标签 `50 -> 51` 并登记 `schema_version = 72`

### 1. 变了什么
- 【库结构/权限】无。
- 【存档载荷】
  - `actionQueue`（`CombatantSnapshot`）新增 `shield: double = 0`、`lastShanshenbuTriggerAtSeconds: double? = null`、`lastDirectDamageAtSeconds: double? = null`（战内永久护盾与闪身步/养剑术时钟锚点，均可缺省解码）；
  - `combat`（`PlayerCombatStateDocument`）新增 `talismanCooldowns: Dictionary<string, double>? = null`（主动术法槽装配符箓的独立冷却截止时刻，可缺省解码为 `null`）。
- 【配表/持久化语义】新增 9 项特质、3 门神通（含 6 件秘籍/残卷）与 5 张符箓（含 5 条制符行动），不删改既有存档引用的旧 ID。

### 2. 是否需要处理存量数据
- **仅需推进存档标签**：旧 `v50` 存档缺失上述字段时按默认 `0`/`null` 透明解码，无需重写存量 JSON/Brotli 载荷或校验和。

### 3. 如果要处理，怎么处理
- 【增量迁移脚本 `migrations/0072_v71_to_v72.sql` 要点】：
  - 推进 `game.player_state_heads`、`game.player_state_sections`、`platform.section_flush_queue` 的 `schema_version` 由 `50 -> 51`；
  - `INSERT INTO platform.schema_version(version, applied_at) VALUES (72, now()) ON CONFLICT (version) DO NOTHING`。
- 【离线脚本 / 人工步骤】：无。

## v72 -> v73

- **变更日期**：2026-11-28 22:12:00
- **关联任务**：`TASK-20261128-05`（追忆装备品阶调整与专属特殊效果实装）
- **数据库版本**：`PostgresSchema.Version` 72 -> 73
- **存档载荷标签**：`SectionCodec.CurrentSchemaVersion` `51 -> 52`；`MinReadableSchemaVersion` 保持 `41`
- **迁移脚本状态**：已完成 `migrations/0073_v72_to_v73.sql`（支持目标版本幂等重试）
- **存量处理结论**：无 DDL/权限变更，仅推进三处玩家存档标签 `51 -> 52` 并登记 `schema_version = 73`

### 1. 变了什么
- 【库结构/权限】无。
- 【存档载荷】
  - `actionQueue`（`CombatantSnapshot`）新增 `lastEleiTriggerAtSeconds: double? = null`、`starfallTriggered: bool = false`（伥虎镇魂佩恶雷内置冷却锚点与星陨镇灵冠本波触发标记，均可缺省解码）；
  - `duel`（`DuelCombatant.Stats`）新增 `equipmentPassives: byte = 0`（装备机制被动位掩码，可缺省解码为 `None`）；
  - 战内 `BuffEffectChannel` 末尾新增 `defensePostRatio (24)` 与 `magicResistancePostRatio (25)`（字符串键序列化，向后兼容）。
- 【配表/持久化语义】调整 4 件追忆副本专属核心装备与 4 种追忆通关独占材料的品阶（`tier`/`quality` 升 1 阶）及白板属性数值，不删除或重命名任何既有 ID。

### 2. 是否需要处理存量数据
- **仅需推进存档标签**：旧 `v51` 存档缺失上述字段时按默认 `null`/`false`/`0` 透明解码，无需重写存量 JSON/Brotli 载荷或校验和。

### 3. 如果要处理，怎么处理
- 【增量迁移脚本 `migrations/0073_v72_to_v73.sql` 要点】：
  - 推进 `game.player_state_heads`、`game.player_state_sections`、`platform.section_flush_queue` 的 `schema_version` 由 `51 -> 52`；
  - `INSERT INTO platform.schema_version(version, applied_at) VALUES (73, now()) ON CONFLICT (version) DO NOTHING`。
- 【离线脚本 / 人工步骤】：无。

## v73 -> v74

- **关联任务**：`TASK-20261201-02`（角色配装预设与个人／组队开场）
- **数据库与存档版本**：数据库 `73 -> 74`；玩家载荷 `52 -> 53`；协议读者地板升为 `53`：旧客户端不携带就绪代次，须同版更新。

### 1. 变了什么

- 装配段新增本人预设，行动意图保存选定时的装配配置，设置段记录已应用预设的实际执行实例；单人远征存储本波技能身份。
- `social.party_members` 增准备代次与私有配装；`social.party_sessions` 记录本局引用的准备代次及同刻开场次序，开场应用结果随既有成员回执持久化。

### 2. 是否需要处理存量数据

- 旧玩家分段字段可缺省解码，仅更新三处 `schema_version`，不改载荷或校验和。
- 活跃旧会话无需换装，迁移以其已冻结成员当前尚就绪的准备代次填充终局复位依据。

### 3. 如果要处理，怎么处理

- 执行 `migrations/0074_v73_to_v74.sql`。该脚本事务内加列、回填活跃会话、更新标签并登记 `74`，可幂等重试；没有重置玩家数据的步骤。

## v74 -> v75

- **变更日期**：2026-12-01 21:13:00
- **关联任务**：`TASK-20261201-05`（定时邮件系统与循环调度 Ops API）
- **数据库版本**：`PostgresSchema.Version` 74 -> 75
- **存档载荷标签**：`SectionCodec.CurrentSchemaVersion` 保持 `53` 不变；`MinReadableSchemaVersion` 保持 `53`
- **迁移脚本状态**：已完成 `migrations/0075_v74_to_v75.sql`（支持目标版本幂等重试）
- **存量处理结论**：纯新增旁路表与索引及最小角色权限，无需处理存量玩家数据与存档标签

### 1. 变了什么
- 【库结构/权限】
  - 新增 `social.scheduled_mails` 定时与循环邮件计划表（支持 `broadcast`/`personal` 双轨、`once`/`daily`/`weekly`/`monthly` 四种周期、时区锚点 `time_zone_id`/`anchor_at`、截止条件 `end_at`/`max_runs` 及执行轨迹）；
  - 新增活跃到期部分索引 `ix_scheduled_mails_due(next_run_at, schedule_id) WHERE status = 'active' AND next_run_at IS NOT NULL` 与终态清理部分索引 `ix_scheduled_mails_terminal(updated_at) WHERE status IN ('completed', 'cancelled')`；
  - 补齐 `daohua_bootstrap` 属主与 `daohua_api` / `daohua_worker` DML 及 `social` 序列权限。
- 【存档载荷】无变更（玩家八分段载荷与标签保持 `v53`）。
- 【配表/持久化语义】无。

### 2. 是否需要处理存量数据
- **无需处理存量数据**：`social.scheduled_mails` 为全新空表，不影响既有邮件表与玩家存档。

### 3. 如果要处理，怎么处理
- 【增量迁移脚本 `migrations/0075_v74_to_v75.sql` 要点】：
  - 幂等创建 `social.scheduled_mails` 表及两张部分索引；
  - 设置表属主为 `daohua_bootstrap`，向 `daohua_api`/`daohua_worker` 授予 DML 与 `social` 序列权限；
  - `INSERT INTO platform.schema_version(version, applied_at) VALUES (75, now()) ON CONFLICT (version) DO NOTHING`。
- 【离线脚本 / 人工步骤】：无。


## v75 -> v76

- **变更日期**：2026-12-03 11:52:00
- **关联任务**：`TASK-20261203-01`（筑基期 30 级消耗品与符阵体系拓展及血剑符调级）
- **数据库版本**：`PostgresSchema.Version` 75 -> 76
- **存档载荷标签**：`SectionCodec.CurrentSchemaVersion` 53 -> 54；`MinReadableSchemaVersion` 保持不变
- **迁移脚本状态**：已完成 `migrations/0076_v75_to_v76.sql`
- **存量处理结论**：仅推进版本号与三处玩家存档标签（`53 -> 54`），无 DDL 变更、不改写存量载荷字节

### 1. 变了什么
- 【库结构/权限】无。
- 【存档载荷】`actionQueue` 战斗单位快照 `CombatantSnapshot` 新增可选属性 `lastZhenyueTriggerAtSeconds`（镇岳玄阵受击反震冷却锚点，可缺省解码为 `null` → 运行时 `-1`）。
- 【配表/持久化语义】新增 16 件物品（雾灵草、雾灵精华、玄元丹、培元丹、九转还灵丹、蕴灵丹、玄冥香、镇灵玄砂、惊涛符、玄盾符、破罡符、金刚阵盘、庚金剑阵盘、破军杀阵盘、焚天炎阵盘、镇岳玄阵盘）与对应配方；既有 `item.jian-talisman`（血剑符）ID 保持不变，仅调整等级/原料/卖价与移除固定伤害，不影响存量余额与冷却加载。

### 2. 是否需要处理存量数据
- 仅需将 `game.player_state_heads`、`game.player_state_sections`、`platform.section_flush_queue` 的 `schema_version` 标签由 `53` 推进至 `54`，并写入 `platform.schema_version = 76`。

### 3. 如何处理
- 正常执行自动链迁移脚本 `migrations/0076_v75_to_v76.sql` 即可无损完成升级。


## v76 -> v77

- **变更日期**：2026-12-05
- **关联任务**：战斗统计来源细分（输出侧伤害按来源拆分、非自动回复治疗按来源拆分）
- **数据库版本**：`PostgresSchema.Version` 76 -> 77
- **存档载荷标签**：`SectionCodec.CurrentSchemaVersion` 54 -> 55；`MinReadableSchemaVersion` 保持 53 不变（additive 可缺省解码）
- **迁移脚本状态**：已完成 `migrations/0077_v76_to_v77.sql`
- **存量处理结论**：仅推进版本号与三处玩家存档标签（`54 -> 55`），无 DDL 变更、不改写存量载荷字节

### 1. 变了什么
- 【库结构/权限】无。
- 【存档载荷】`duel` 分段行动账本战斗单位统计 `CombatUnitStatDocument` 新增可选字段 `damageSources`（输出侧伤害来源明细数组 `{sourceKey, physical, spell, trueDamage}`）与 `healingSources`（非自动回复治疗来源明细数组 `{sourceKey, amount}`），均可缺省解码为 `null`；来源键直用配表定义 ID（`ability.*`/`item.*`/`equipment.*`/`trait.*`），内建机制以 `$` 前缀保留键（`$basic` 普攻、`$reflect` 反伤、`$drain` 气血汲取）。
- 【配表/持久化语义】无。

### 2. 是否需要处理存量数据
- 仅需将 `game.player_state_heads`、`game.player_state_sections`、`platform.section_flush_queue` 的 `schema_version` 标签由 `54` 推进至 `55`，并写入 `platform.schema_version = 77`。
- 旧载荷无来源字段，解码后来源明细为空、单位总量统计完整保留；新记账自升级后开始累积来源明细，无需回填。

### 3. 如何处理
- 正常执行自动链迁移脚本 `migrations/0077_v76_to_v77.sql` 即可无损完成升级。

## v77 -> v78

- **变更日期**：2026-12-05
- **关联任务**：`TASK-20261205-03` 战斗施放条件（第二段）
- **数据库版本**：`PostgresSchema.Version` 77 -> 78
- **存档载荷标签与读者地板**：`SectionCodec.CurrentSchemaVersion` 55 -> 56，快照 `MinReadableSchemaVersion` 53 -> 56
- **迁移脚本**：`migrations/0078_v77_to_v78.sql`

### 1. 变了什么
- 【库结构/权限】无。
- 【存档载荷】原技能、消耗品、预设及战斗定格条件的 JSON 数组形状不变；新增 `casting-ability` 条件及 `abilityId` 技能引用，主动功法可声明 `is-inactive-hold-basic`。旧前端不认识这些比较词，整包与增量快照均要求 v56 读者。

### 2. 是否需要处理存量数据
- 原条件继续有效，不需要清空或改写任何载荷字节、编码或校验和。三处玩家存档的版本标签由 55 推进到 56。

### 3. 如何处理
- 先应用前序迁移使数据库到 v77，再运行 `0078_v77_to_v78.sql`。服务端、计算节点与前端随新版一并更新；v55 及以前的客户端需要刷新到新版。

## v78 -> v79

- **变更日期**：2026-12-06
- **关联任务**：`TASK-20261206-01`（角色名片访问动态配置）
- **数据库版本**：`PostgresSchema.Version` 78 -> 79
- **存档载荷标签**：`SectionCodec.CurrentSchemaVersion` 保持 `56` 不变；`MinReadableSchemaVersion` 保持 `56`
- **迁移脚本状态**：已完成 `migrations/0079_v78_to_v79.sql`（支持目标版本幂等重试）
- **存量处理结论**：纯新增旁路配置表与最小角色权限，无需处理存量玩家数据与存档标签

### 1. 变了什么
- 【库结构/权限】新增 `social.player_card_access_accounts` 角色名片「完全隐藏」查看例外动态配置表（`account_id` 主键、可选后台备注、创建/更新时间）；真实账号名单只存数据库，公开仓库与镜像不再保存静态名单。补齐 `daohua_bootstrap` 属主与 `daohua_api` 最小 DML 权限。
- 【存档载荷】无变更（玩家八分段载荷与标签保持 `v56`）。
- 【配表/持久化语义】无。

### 2. 是否需要处理存量数据
- **无需处理存量数据**：新表初始为空；服务端发布后即按空名单运行，名单由 Ops 面板写入后立即生效。

### 3. 如果要处理，怎么处理
- 正常执行自动链迁移脚本 `migrations/0079_v78_to_v79.sql` 即可无损完成升级。

---

## v79 -> v80

- **变更日期**：2026-12-06 11:42:00
- **关联任务**：`TASK-20261206-02`（月卡系统「太初月令」全栈实现）
- **数据库版本**：`PostgresSchema.Version` 79 -> 80
- **存档载荷标签**：`SectionCodec.CurrentSchemaVersion` 56 -> 57；`MinReadableSchemaVersion` 保持 `56`
- **迁移脚本状态**：已完成 `migrations/0080_v79_to_v80.sql`（支持目标版本幂等重试）
- **存量处理结论**：幂等建表、加列并推进三处存档标签 `56 -> 57`（不改写 JSON 或校验和）

### 1. 变了什么
- 【库结构/权限】
  - 新增 `game.player_monthly_cards` 旁路状态表（存储月卡到期时刻、首开时间、首开免费形象资格及每日功德零存储合并邮件计日锚点）；
  - `game.player_projection` 新增 `monthly_card_expires_at timestamptz NULL` 列；
  - 向 `daohua_api` 与 `daohua_worker` 授予 `game.player_monthly_cards` 的 `SELECT, INSERT, UPDATE, DELETE` 权限，表属主归入 `daohua_bootstrap`。
- 【存档载荷】`settings` 分段（`PlayerSettingsStateDocument`）新增可缺省解码字段 `monthlyCardExpiresAtUnixSeconds`（默认 `0`），推进 `SectionCodec.CurrentSchemaVersion` 至 `57`；读者地板 `MinReadableSchemaVersion` 保持 `56`。
- 【配表/持久化语义】`config/game-data/items/materials.json` 新增可交易道具 `item.monthly-card`（「太初月令」）；老存档无引用，无破坏性影响。

### 2. 是否需要处理存量数据
- **只需推进版本号与存档标签**：`monthlyCardExpiresAtUnixSeconds` 可缺省解码为 `0`（无月卡），`game.player_monthly_cards` 初始为空表、`monthly_card_expires_at` 缺省为 `NULL`，无需重写存量玩家分段 JSON 或校验和。

### 3. 如果要处理，怎么处理
- 【增量迁移脚本 `migrations/0080_v79_to_v80.sql` 要点】：
  - 幂等创建 `game.player_monthly_cards` 与 `game.player_projection.monthly_card_expires_at`；
  - 同步属主与 `daohua_api`/`daohua_worker` 权限；
  - 推进 `game.player_state_heads`、`game.player_state_sections`、`platform.section_flush_queue` 的 `schema_version` `56 -> 57`，写入 `platform.schema_version = 80`。
- 【离线脚本 / 人工步骤】：无。

---

## v80 -> v81

- **变更日期**：2026-12-06 17:43:00
- **关联任务**：`TASK-20261206-06`（单次兑换码同批多兑与卡密模式支持）
- **数据库版本**：`PostgresSchema.Version` 80 -> 81
- **存档载荷标签**：`SectionCodec.CurrentSchemaVersion` 保持 `57` 不变；`MinReadableSchemaVersion` 保持 `56`
- **迁移脚本状态**：已完成 `migrations/0081_v80_to_v81.sql`（支持目标版本幂等重试）
- **存量处理结论**：纯表列默认值扩展，无需处理存量数据与存档标签

### 1. 变了什么
- 【库结构/权限】
  - `economy.redeem_batches` 新增 `allow_multiple_per_player boolean NOT NULL DEFAULT false` 列；
  - 新增表级约束 `ck_redeem_batches_multi_single_use CHECK (NOT allow_multiple_per_player OR mode = 'single_use')`，物理禁止通用口令码开启同玩家多兑；
  - 不新增表或序列，`daohua_api` 既有对 `economy.redeem_batches` 的权限自动覆盖。
- 【存档载荷】无变更（玩家八分段载荷与标签保持 `v57`）。
- 【配表/持久化语义】单次码批次开启 `allow_multiple_per_player = true` 时，核销跳过 `economy.player_redeem_claims` 检查与写入，由 `economy.redeem_codes` 主键行锁永久防双花，经济流水幂等键按码区分（`ops.redeem:{playerId}:{batchId}:{code}`）。

### 2. 是否需要处理存量数据
- **无需处理存量数据**：存量兑换码批次 `allow_multiple_per_player` 自动取默认值 `false`，完全维持「同批次每玩家限兑 1 次」原有行为。

### 3. 如果要处理，怎么处理
- 【增量迁移脚本 `migrations/0081_v80_to_v81.sql` 要点】：
  - 幂等向 `economy.redeem_batches` 追加 `allow_multiple_per_player` 列与 `ck_redeem_batches_multi_single_use` 检查约束；
  - 写入 `platform.schema_version = 81`。
- 【离线脚本 / 人工步骤】：无。

---

## v81 -> v82

- **变更日期**：2026-12-06 21:52:00
- **关联任务**：`TASK-20261206-08`（坊市云游散修托底与传音议价系统）
- **数据库版本**：`PostgresSchema.Version` 81 -> 82
- **存档载荷标签**：`SectionCodec.CurrentSchemaVersion` 保持 `57` 不变；`MinReadableSchemaVersion` 保持 `56`
- **迁移脚本状态**：已完成 `migrations/0082_v81_to_v82.sql`（支持目标版本幂等重试）
- **存量处理结论**：纯新增旁路表，无需处理存量数据与存档标签

### 1. 变了什么
- 【库结构/权限】
  - 新增 `market.npc_offers`（每笔活跃订单至多 1 条云游散修传音议价单，承载 `pending -> accepting(5s) -> settled/declined/expired/invalidated` 状态流转与 4 个部分/复合索引）；
  - 新增 `market.npc_bailout_daily_usage`（按 UTC 自然日记录单人与全服每日托底限额与成交次数）；
  - 新增 `market.npc_virtual_pool`（云游散修虚拟中转仓库存池，按 `(asset_id, variant)` 建行）；
  - 向 `daohua_api` 授予三张新表 `SELECT, INSERT, UPDATE, DELETE` 最小权限，表属主收敛至 `daohua_bootstrap`；
  - `PostgresRetentionWorker` 纳入 7 天前终态 `market.npc_offers` 与 30 天前 `market.npc_bailout_daily_usage` 自动清理。
- 【存档载荷】无变更（玩家八分段载荷与标签保持 `v57`）。
- 【配表/持久化语义】`config/game-data/market.json` 的 `market.settings` 新增 `bailout` 调参节（可热配可开关）；云游散修使用保留身份 UUID（`f0000000-0000-4000-8000-000000000011` / `...0012`，`is_bot = true`），涉及该身份的成交不计入 `market.item_stats` 参考价与真实成交量。

### 2. 是否需要处理存量数据
- **无需处理存量数据**：三张新表初始为空表，不影响存量玩家订单、余额或存档加载。

### 3. 如果要处理，怎么处理
- 【增量迁移脚本 `migrations/0082_v81_to_v82.sql` 要点】：
  - 幂等创建 `market.npc_offers`、`market.npc_bailout_daily_usage`、`market.npc_virtual_pool` 与全部索引；
  - 同步 `daohua_bootstrap` 属主与 `daohua_api` DML 授权；
  - 写入 `platform.schema_version = 82`。
- 【离线脚本 / 人工步骤】：无。

---

## v82 -> v83

- **变更日期**：2026-12-07 14:37:00
- **关联任务**：`TASK-20261207-03`（道友攻略升级为多板块论坛：攻略/提问/Bug/交易）
- **数据库版本**：`PostgresSchema.Version` 82 -> 83
- **存档载荷标签**：`SectionCodec.CurrentSchemaVersion` 保持 `57` 不变；`MinReadableSchemaVersion` 保持 `56`
- **迁移脚本状态**：已完成 `migrations/0083_v82_to_v83.sql`（支持目标版本幂等重试）
- **存量处理结论**：存量攻略行经默认值透明延续为 `board='guide'`、`status='open'`，无需改写存档载荷

### 1. 变了什么
- 【库结构/权限】
  - `social.guide_posts` 新增 14 列：`board`（默认 `'guide'`）、`status`（默认 `'open'`）、`trade_side`、`comment_count`（默认 `0`）、`last_comment_at`、`last_other_comment_at`、`author_last_read_comment_at`、`accepted_comment_id`、`accepted_responder_id`、`accepted_at`、`system_merit_granted`（默认 `0`）、`total_merit_tipped`（默认 `0`）、`resolution_note`（默认 `''`）、`resolved_at`，并追加 `ix_guide_posts_board_created`、`ix_guide_posts_bug_open`、`ix_guide_posts_question_unread` 三个部分索引；
  - 新增 `social.forum_comments`（全论坛通用评论表）、`social.forum_general_daily_quotas`（非攻略板块每日共享额度）、`social.forum_general_weekly_quotas`（非攻略板块自然周共享额度）、`social.forum_question_reward_pairs`（提问系统奖励「两人每日冷却」表，PK `(asker_id, responder_id, reward_date)`）；
  - 向 `daohua_api` 授予四张新表 `SELECT, INSERT, UPDATE, DELETE` 最小权限，表属主收敛至 `daohua_bootstrap`；
  - `PostgresRetentionWorker` 将 `'forum.question_reward'`、`'forum.merit_tip'` 纳入 30 天白名单流水，并新增四项留存清理。
- 【存档载荷】无变更（玩家八分段载荷与标签保持 `v57`）。
- 【配表/持久化语义】无配表改动；提问采纳系统奖励发放 `item.gongde-bound`（10 功德，两人自然日限 1 次），手动打赏仅允许扣除流通功德 `item.gongde`（10% 税）。

### 2. 是否需要处理存量数据
- **无需处理存量数据**：存量 `social.guide_posts` 行自动补齐默认值 `board='guide'`、`status='open'`、`comment_count=0`，历史攻略展示、付费解锁、打赏与传音分享完全延续。

### 3. 如果要处理，怎么处理
- 【增量迁移脚本 `migrations/0083_v82_to_v83.sql` 要点】：
  - 幂等向 `social.guide_posts` 追加列、检查约束与部分索引；
  - 幂等创建 `social.forum_comments`、`social.forum_general_daily_quotas`、`social.forum_general_weekly_quotas`、`social.forum_question_reward_pairs` 及索引；
  - 同步 `daohua_bootstrap` 属主与 `daohua_api` DML 授权；
  - 写入 `platform.schema_version = 83`。
- 【离线脚本 / 人工步骤】：无。

---

## v83 -> v84

- **变更日期**：2026-12-07 15:50:00
- **关联任务**：`TASK-20261207-06`（新增命石道具与多槽位兼容传送点系统）
- **数据库版本**：`PostgresSchema.Version` 83 -> 84
- **存档载荷标签**：`SectionCodec.CurrentSchemaVersion` 57 -> 58；`MinReadableSchemaVersion` 保持 `56`
- **迁移脚本状态**：已完成 `migrations/0084_v83_to_v84.sql`（支持目标版本幂等重试）
- **存量处理结论**：仅推进三处玩家存档载荷标签 `57 -> 58` 与库版本号，不改写载荷字节与校验和

### 1. 变了什么
- 【库结构/权限】无变更。
- 【存档载荷】`world` 分段 `PlayerWorldStateDocument` 新增两个可缺省解码字段：
  - `teleportAnchors`（`TeleportAnchorState[]?`，缺省 `null`，表示尚未刻印任何传送点槽位；按 `slotIndex` 兼容多槽位，当前默认开放 1 槽）；
  - `mingshiTeleportCooldownUntilUnixSeconds`（`double`，缺省 `0`，命石传送独立冷却截止时刻）。
- 【配表/持久化语义】新增物品 `item.mingshi`（命石）与 1 阶制符配方 `talisman.draw-mingshi`，不影响存量存档与已有资产加载。

### 2. 是否需要处理存量数据
- **仅推进存档标签**：新增字段全部可缺省解码，存量 `world` 分段原始 JSON 字节与 SHA-256 校验和完全合法，只需将三处 `schema_version` 标签从 `57` 推进至 `58`。

### 3. 如果要处理，怎么处理
- 【增量迁移脚本 `migrations/0084_v83_to_v84.sql` 要点】：
  - 幂等校验 `platform.schema_version` 为 `83`（或重试时 `84`）；
  - 将 `game.player_state_heads`、`game.player_state_sections`、`platform.section_flush_queue` 中的 `schema_version = 57` 推进至 `58`；
  - 写入 `platform.schema_version = 84`。
- 【离线脚本 / 人工步骤】：无。

---

## v84 -> v85

- **变更日期**：2026-12-07 22:30:00
- **关联任务**：`TASK-20261205-02`（技艺特质与生产路线：16 项「技艺」主标签特质、装配互斥、轮内特质锁定与强化赐福）
- **数据库版本**：`PostgresSchema.Version` 84 -> 85
- **存档载荷标签**：`SectionCodec.CurrentSchemaVersion` 58 -> 59；`MinReadableSchemaVersion` 保持 `56`
- **迁移脚本状态**：已完成 `migrations/0085_v84_to_v85.sql`（支持目标版本幂等重试）
- **存量处理结论**：仅推进三处玩家存档载荷标签 `58 -> 59` 与库版本号，不改写载荷字节与校验和

### 1. 变了什么
- 【库结构/权限】无变更。
- 【存档载荷】`actionQueue` 分段 `QueuedActionState` 新增可缺省解码字段：
  - `lockedTechniqueTraits`（`IReadOnlyDictionary<string, int>?`，缺省 `null`，单轮开跑时定格当前已装配的技艺特质与等级快照，空字典表示明确锁定为无技艺特质，`null` 表示尚未锁定，单轮结算完毕自动清零）。
- 【配表/持久化语义】新增 16 项「技艺」主标签特质（`trait.xunhuo` ~ `trait.wanjizhishendecifu`），均为追加注册，不影响既有存档与资产加载。

### 2. 是否需要处理存量数据
- **仅推进存档标签**：新增字段可缺省解码为 `null`，存量 `actionQueue` 分段原始 JSON 字节与 SHA-256 校验和完全合法，只需将三处 `schema_version` 标签从 `58` 推进至 `59`。

### 3. 如果要处理，怎么处理
- 【增量迁移脚本 `migrations/0085_v84_to_v85.sql` 要点】：
  - 幂等校验 `platform.schema_version` 为 `84`（或重试时 `85`）；
  - 将 `game.player_state_heads`、`game.player_state_sections`、`platform.section_flush_queue` 中的 `schema_version = 58` 推进至 `59`；
  - 写入 `platform.schema_version = 85`。
- 【离线脚本 / 人工步骤】：无。

## v85 -> v86

- **变更**：战斗流派与双极转换（TASK-20261208-02）。既有战斗 Buff 效果数组追加 `convertedAttackPower`、`spellAttackPostRatio` 两个通道；战中通过原有 Buff 条目保存，单人波间通过 `actionQueue` 内远征的可缺省字段 `soloConversionCarry` 保存剩余战斗秒数，避免切换队首时串到其他行动。`CombatantSnapshot` 追加可缺省的 `pendingActionDurationSeconds`（缺省 0，未记录），保留普攻、普通吟唱和每跳引导排定时的总时长，恢复后不按后来变化的速度重算。斗法回放 `DuelScriptEvent` 增加可缺省的 `actionDurationSeconds`，动作事件携带排定时长，衍生事件记 0（不挂读条），旧事件缺省。真正的战斗复用入波特质快照，不追加资格字段；无数据库 DDL。
- **存量**：旧载荷不会引用新通道，解码语义不变；无须重写存档内容、校验和、资源或战报。玩家分段版本 `59 -> 60`，快照最低读者仍为 `56`。
- **处理**：停写后运行 `migrations/0086_v85_to_v86.sql`，事务内同步推进玩家头、分段与 flush queue 的三处标签至 `60`，再登记数据库版本 `86`。可在目标版本幂等重试，不改写存量载荷。

---

## v86 -> v87

- **变更日期**：2026-12-12 15:08:00
- **关联任务**：论坛反馈板块五档分类展示与自动归类优化（`全部 / 待解决 / 已采纳 / 已解决 / 已修复`）
- **数据库版本**：`PostgresSchema.Version` 86 -> 87
- **存档载荷标签**：`SectionCodec.CurrentSchemaVersion` 未变（保持 `60`）；`MinReadableSchemaVersion` 保持 `56`
- **迁移脚本状态**：已完成 `migrations/0087_v86_to_v87.sql`（支持目标版本幂等重试）
- **存量处理结论**：需执行 SQL 替换 `social.guide_posts.status` 检查约束并按官方回复前缀幂等回填历史反馈帖状态

### 1. 变了什么
- 【库结构/权限】`social.guide_posts` 表状态检查约束 `ck_guide_posts_status` 由 `('open', 'resolved', 'closed')` 扩展为 `('open', 'adopted', 'resolved', 'fixed', 'closed')`；无新增表或角色权限变更。
- 【存档载荷】无。
- 【配表/持久化语义】无。

### 2. 是否需要处理存量数据
- **需要 SQL 幂等回填**：将 `social.guide_posts`（`board = 'bug'` 且未软删）中已有官方角色（「小师妹」/「尐妖」）`【自动采纳】` 回复或备注以 `已采纳` 开头的帖子回填为 `adopted`（已采纳），将已有官方角色 `【自动修复回复】` 回复或备注以 `已修复` 开头的帖子回填为 `fixed`（已修复）；原机制答疑帖保持 `resolved`（已解决），其余未处理或待裁定帖保持 `open`（待解决）。

### 3. 如果要处理，怎么处理
- 【增量迁移脚本 `migrations/0087_v86_to_v87.sql` 要点】：
  - 幂等校验 `platform.schema_version` 为 `86`（或重试时 `87`）；
  - 动态卸载 `social.guide_posts` 上旧 `status` 检查约束（兼容 `ck_guide_posts_status` 与 `guide_posts_status_check`）并重建纳入 `adopted`、`fixed` 的 `ck_guide_posts_status`；
  - 按官方回复标识与处理说明回填历史 `adopted` 与 `fixed` 反馈帖及 `resolved_at`；
  - 写入 `platform.schema_version = 87`。
- 【离线脚本 / 人工步骤】：无。

---

## v87 -> v88

- **变更日期**：2026-12-13 16:05:00
- **关联任务**：月卡会员传音表情包托管、单张 1 MB 压缩、200 MB FIFO 淘汰与三层上传频控
- **数据库版本**：`PostgresSchema.Version` 87 -> 88
- **存档载荷标签**：`SectionCodec.CurrentSchemaVersion` 未变（保持 `60`）；`MinReadableSchemaVersion` 保持 `56`
- **迁移脚本状态**：已完成 `migrations/0088_v87_to_v88.sql`（支持目标版本幂等重试）
- **存量处理结论**：纯新增旁路表与索引，无需修改或回填任何存量业务数据

### 1. 变了什么
- 【库结构/权限】新增两张 `social` 旁路表及索引：
  - `social.chat_image_uploads`（主键 `sha256`，记录 `beeimg_photo_id`、`public_url`、`size_bytes <= 1048576`、`mime`、`uploader_player_id`、`uploaded_at` 及 `ix_chat_image_uploads_uploaded_at` 升序索引），用于月卡传音表情包全服去重与超出 200 MB 按上传时间顺序 FIFO 淘汰；
  - `social.chat_image_upload_events`（自增 `event_id`、`player_id`、`uploaded_at` 及查询/清理索引），持久化单玩家 5/分、60/时、120/天 滑动窗口限流计数；
  - 同步更新 `deploy/postgres-local-roles.sql` 为 `daohua_api` 授予两表 DML 与 `social` 序列权限，并从 `daohua_worker` 显式撤销。
- 【存档载荷】无。
- 【配表/持久化语义】无。

### 2. 是否需要处理存量数据
- **无需处理存量数据**：纯新增旁路表，不影响既有账号、玩家八分段存档与 `social.player_stickers` 已收藏表情包。

### 3. 如果要处理，怎么处理
- 【增量迁移脚本 `migrations/0088_v87_to_v88.sql` 要点】：
  - 幂等校验 `platform.schema_version` 为 `87`（或重试时 `88`）；
  - 幂等创建 `social.chat_image_uploads` 与 `social.chat_image_upload_events` 及索引；
  - 对 `daohua_bootstrap` / `daohua_api` / `daohua_worker` 对齐最小权限；
  - 写入 `platform.schema_version = 88`。
- 【离线脚本 / 人工步骤】：若生产启用会员传音图床托管，需在宿主机环境文件（如 `/opt/daohua/daohua.env`）配置 `BEEIMG_API_TOKEN`（推荐仅授予 `basic`、`upload:write`、`user:album:read/write`、`user:photo:read/write`）及可选 `BEEIMG_STORAGE_ID=18`、`BEEIMG_CHAT_ALBUM_ID`；未配置时自动以开源/临时图床口径运行。


---

## v88 -> v89

- **变更日期**：2026-12-13 22:09:38
- **关联任务**：`TASK-20261213-02`（战斗释放条件升级：新增 `casting-remaining-seconds` 剩余读条时间与 `logic` 且/或逻辑组合）
- **数据库版本**：`PostgresSchema.Version` 88 -> 89
- **存档载荷标签**：`SectionCodec.CurrentSchemaVersion` 60 -> 61；`MinReadableSchemaVersion` 56 -> 61
- **迁移脚本状态**：已完成 `migrations/0089_v88_to_v89.sql`（支持目标版本幂等重试）
- **存量处理结论**：仅推进三处玩家存档载荷标签 `60 -> 61` 与库版本号，不改写载荷字节与校验和

### 1. 变了什么
- 【库结构/权限】无变更。
- 【存档载荷】`loadout` 分段触发条件集合（`abilityTriggers` / `consumableTriggers` / `presets[*].config.*Triggers`）与 `actionQueue` 分段 `playerWaveAbilities[*].triggers` 中的单条触发条件对象：
  - 新增条件类型枚举值 `casting-remaining-seconds`（仅允许 `self` / `target` / `target-enemy` 配合数值比较符与非负秒数阈值）；
  - 新增可选字段 `logic`（`"and" | "or"`，缺省及首条恒按 `"and"` 解码，仅非首条 `"or"` 持久化落盘 `"logic": "or"`）。
  - 因旧版前端解码器 `COMBAT_TRIGGER_CONDITIONS` 白名单不含 `casting-remaining-seconds` 且会忽略 `logic: "or"` 导致保存覆盖丢失，同步将快照读者地板 `MinReadableSchemaVersion` 推进至 `61`，引导旧客户端刷新升级后再读新快照。
- 【配表/持久化语义】无破档配表改动；所有既有存档与配表 `defaultTriggers` / `consumable.triggers` 缺省 `logic` 一律按 `"and"` 解码，求值与既有行为 100% 一致。

### 2. 是否需要处理存量数据
- **仅推进存档标签**：既有 JSON 字节与 SHA-256 校验和在 v61 解码器下完全合法，只需在停写后把 `game.player_state_heads`、`game.player_state_sections`、`platform.section_flush_queue` 的 `schema_version` 从 `60` 推进至 `61` 并登记 `platform.schema_version = 89`。

### 3. 如果要处理，怎么处理
- 【增量迁移脚本 `migrations/0089_v88_to_v89.sql` 要点】：
  - 幂等校验 `platform.schema_version` 为 `88`（或重试时 `89`）；
  - 将 `game.player_state_heads`、`game.player_state_sections`、`platform.section_flush_queue` 中的 `schema_version = 60` 推进至 `61`；
  - 写入 `platform.schema_version = 89`。
- 【离线脚本 / 人工步骤】：无。

---

## v89 -> v90

- **变更日期**：2026-12-13 23:30:00
- **关联任务**：`TASK-20261213-03`（突破金丹：十五道途、多道途留存切换、九重天劫与三大通用底座）
- **数据库版本**：`PostgresSchema.Version` 89 -> 90
- **存档载荷标签**：`SectionCodec.CurrentSchemaVersion` 61 -> 62；`MinReadableSchemaVersion` 61 -> 62
- **迁移脚本状态**：已完成 `migrations/0090_v89_to_v90.sql`（支持目标版本幂等重试）
- **存量处理结论**：仅推进三处玩家存档载荷标签 `61 -> 62` 与库版本号，不改写载荷字节与校验和

### 1. 变了什么
- 【库结构/权限】无变更。
- 【存档载荷】全部为可缺省解码字段与末尾枚举追加：
  - `progression` 分段 `PlayerProgressionState` 新增 `jindanActivePathId`（`string?`，缺省 `null`）与 `jindanPathGrades`（`IReadOnlyDictionary<string, int>?`，缺省 `null`）；
  - `loadout` 分段 `PlayerLoadoutPresetConfig` 新增可选 `jindanPathId`（`string?`，缺省 `null`，表示跟随当前金丹不变）；
  - `actionQueue` 分段 `CombatantSnapshot` 新增 `phaseIndex`（缺省 `-1`）、`phaseRotationCursor`（缺省 `0`）、`phaseActionSpeedBonusPoints`（缺省 `0`）；`CombatExpeditionState` 新增 `tribulationPathId`、`tribulationStartWave`、`tribulationRealmLevel`（均缺省 `null`）；
  - `BuffEffectChannel` 末尾追加 `34..40`（`YehuoBurnPerSecond`、`HealingReceivedReductionPoints`、`DamageTakenBonusPoints`、`FreezeUnitClock`、`MaxHpDecayPerSecondRatio`、`MaxMpDrainPerSecondRatio`、`BasicAttackDamageTakenBonusPoints`）；
  - 因旧版客户端不含金丹界面、新 Buff 通道与渡劫行动视图，同步将快照读者地板 `MinReadableSchemaVersion` 推进至 `62`，引导旧客户端刷新升级。
- 【配表/持久化语义】新增 `config/game-data/abilities/tribulation_abilities.json`（5 阶 `monsterOnly: true` 天劫技能）与 `config/game-data/actions/combat.json` 中隐藏行动 `combat.jindan-tribulation`（`executionKind: "tribulation"`）；解除 `Lv.42 半步金丹` 内容闸门改为须凝成金丹突破，内测闸门顺延至 `Lv.54 半步元婴`。

### 2. 是否需要处理存量数据
- **仅推进存档标签**：既有 JSON 字节与 SHA-256 校验和在 v62 解码器下完全合法，只需在停写后把 `game.player_state_heads`、`game.player_state_sections`、`platform.section_flush_queue` 的 `schema_version` 从 `61` 推进至 `62` 并登记 `platform.schema_version = 90`。

### 3. 如果要处理，怎么处理
- 【增量迁移脚本 `migrations/0090_v89_to_v90.sql` 要点】：
  - 幂等校验 `platform.schema_version` 为 `89`（或重试时 `90`）；
  - 将 `game.player_state_heads`、`game.player_state_sections`、`platform.section_flush_queue` 中的 `schema_version = 61` 推进至 `62`；
  - 写入 `platform.schema_version = 90`。
- 【离线脚本 / 人工步骤】：无。

---

## v90 -> v91

- **变更日期**：2026-12-15 19:00:00
- **关联任务**：`TASK-20261215-02`（个人洞府系统、宗门/洞府建筑 `1/4` 效果同锚点叠加、专属灵田与宗门独立灵田权限）
- **数据库版本**：`PostgresSchema.Version` 90 -> 91
- **存档载荷标签**：`SectionCodec.CurrentSchemaVersion` 62 -> 63；`MinReadableSchemaVersion` 62 -> 63
- **迁移脚本状态**：已完成 `migrations/0091_v90_to_v91.sql`（支持目标版本幂等重试）
- **存量处理结论**：新增 `game.dongfu`、`game.lingtian_slots` 两张表及 `social.zongmen_members.can_manage_lingtian` 列，并推进三处玩家存档标签 `62 -> 63`（不重写载荷字节与校验和）

### 1. 变了什么
- 【库结构/权限】
  - `social.zongmen_members` 新增 `can_manage_lingtian boolean NOT NULL DEFAULT false` 列，承载宗门独立灵田开垦/铲除管理权限（宗主默认拥有，可对成员单独开关）；
  - 新增 `game.dongfu` 表（`player_id` 主键、`name`、`anchor_node_id`、`created_at`、`last_relocated_at` 及 `ix_dongfu_anchor` 索引）；
  - 新增 `game.lingtian_slots` 表（`(node_id, slot_index)` 主键、`(node_id, item_id)` 唯一约束，记录 `action_id`、`level`、`target_level`、`contributed_amount`、`stock`、`stock_updated_at`、`updated_at` 及 `ix_lingtian_slots_node` 索引）；
  - 同步更新 `deploy/postgres-local-roles.sql` 为 `daohua_api` 授予两张新表最小 DML 权限，并从 `daohua_worker` 显式撤销。
- 【存档载荷】`world` 分段 `PlayerWorldStateDocument` 新增三个可缺省解码字段：
  - `anchorNodeId`（`string?`，缺省 `null`，身处宗门/洞府时记录挂靠大地图锚点）；
  - `lingtianPools`（`IReadOnlyList<PlayerLingtianPoolState>?`，缺省 `null`，当前锚点下合并后的灵田可用池投影）；
  - `lingtianPoolAnchorNodeId`（`string?`，缺省 `null`，防跨锚点池投影泄漏）；
  - 同步推进快照读者地板 `MinReadableSchemaVersion` 至 `63`，确保前端切至洞府、灵田与 `1/4` 建筑效果展示口径。
- 【配表/持久化语义】`config/game-data/buildings/zongmen.json` 新增专属建筑 `building.lingtian`（灵田）；现有宗门建筑效果按新 `1/4` 口径实时推导，无破档改动。

### 2. 是否需要处理存量数据
- **仅执行增量 DDL 与存档标签推进**：既有 `social.zongmen_members` 行新增 `can_manage_lingtian = false` 默认值；既有 JSON 存档字节与 SHA-256 校验和在 v63 解码器下完全合法，停写后推进三处 `schema_version` `62 -> 63` 即可。

### 3. 如果要处理，怎么处理
- 【增量迁移脚本 `migrations/0091_v90_to_v91.sql` 要点】：
  - 幂等校验 `platform.schema_version` 为 `90`（或重试时 `91`）；
  - 幂等为 `social.zongmen_members` 增列 `can_manage_lingtian`，幂等创建 `game.dongfu`、`game.lingtian_slots` 及索引并收敛角色权限；
  - 将 `game.player_state_heads`、`game.player_state_sections`、`platform.section_flush_queue` 中的 `schema_version = 62` 推进至 `63`；
  - 写入 `platform.schema_version = 91`。
- 【离线脚本 / 人工步骤】：无。

---

## v91 -> v92

- **变更日期**：2026-12-15 20:00:00
- **关联任务**：`TASK-20261215-03`（全通用净化/挡伤战斗符丹与金丹七道天劫磨炼重构）
- **数据库版本**：`PostgresSchema.Version` 91 -> 92
- **存档载荷标签**：`SectionCodec.CurrentSchemaVersion` 63 -> 64；`MinReadableSchemaVersion` 63 -> 64
- **迁移脚本状态**：已完成 `migrations/0092_v91_to_v92.sql`（支持目标版本幂等重试）
- **存量处理结论**：仅推进三处玩家存档载荷标签 `63 -> 64` 与库版本号，不改写载荷字节与校验和

### 1. 变了什么
- 【库结构/权限】无变更。
- 【存档载荷】全部为可缺省解码扩展与枚举末尾追加：
  - `loadout` 分段触发条件集合与 `actionQueue` 分段 `playerWaveAbilities[*].triggers` 新增单体数值条件枚举 `debuff-count`（负面状态种类数）与 `debuff-stacks`（负面状态总层数）；
  - `BuffEffectChannel` 末尾追加 `41..43`（`NextHitDamageBlockRatio`、`NextHitDamageBlockMaxHpRatio`、`DelayedFlatHealOnExpire`）；
  - 因旧版前端解码器白名单不含 `debuff-count` / `debuff-stacks` 与新 Buff 通道，同步将快照读者地板 `MinReadableSchemaVersion` 推进至 `64`，引导旧客户端刷新升级。
- 【配表/持久化语义】新增 4 件全通用战斗消耗品（`item.jingsha-talisman`、`item.tiangang-huti-talisman`、`item.taiqing-huajie-pill`〔含 `currentManaCostRatio`〕、`item.xueji-formation-disk`〔`formation.xueji` + 战内蓄能 `buff.xueji`〕）及对应 4 条制造配方；重构金丹 7 条镇守/奇道磨炼规则（均运行时派生，无破档改动）。

### 2. 是否需要处理存量数据
- **仅推进存档标签**：既有 JSON 字节与 SHA-256 校验和在 v64 解码器下完全合法，停写后推进三处 `schema_version` `63 -> 64` 并登记 `platform.schema_version = 92` 即可。

### 3. 如果要处理，怎么处理
- 【增量迁移脚本 `migrations/0092_v91_to_v92.sql` 要点】：
  - 幂等校验 `platform.schema_version` 为 `91`（或重试时 `92`）；
  - 将 `game.player_state_heads`、`game.player_state_sections`、`platform.section_flush_queue` 中的 `schema_version = 63` 推进至 `64`；
  - 写入 `platform.schema_version = 92`。
- 【离线脚本 / 人工步骤】：无。

---

## v92 -> v93

- **变更日期**：2026-12-15 23:10:00
- **关联任务**：`TASK-20261215-04`（金丹择道二段式凝丹与渡劫置顶插队优化）
- **数据库版本**：`PostgresSchema.Version` 92 -> 93
- **存档载荷标签**：`SectionCodec.CurrentSchemaVersion` 64 -> 65；`MinReadableSchemaVersion` 64 -> 65
- **迁移脚本状态**：已完成 `migrations/0093_v92_to_v93.sql`（支持目标版本幂等重试）
- **存量处理结论**：仅推进三处玩家存档载荷标签 `64 -> 65` 与库版本号，不改写载荷字节与校验和

### 1. 变了什么
- 【库结构/权限】无变更。
- 【存档载荷】`progression` 分段 `PlayerProgressionStateDocument` 末尾追加两个可缺省解码字段：
  - `jindanSelectedPathId`（`string?`，缺省 `null`，首次凝丹前通过「选择道途 / 重新选择道途」锁定的当前备劫道途）；
  - `jindanPendingWaves`（`IReadOnlyDictionary<string, int>?`，缺省 `null`，首次凝丹前各道途已击破但尚未点击「突破」正式凝丹的重数 1..9，重选道途独立保留）；
  - 同步推进快照读者地板 `MinReadableSchemaVersion` 至 `65`，确保客户端切至「选择道途 → 重新选择道途 / 渡劫 → 突破凝丹」三阶段按钮流与新命令（`progression.jindan.choose` / `progression.jindan.condense`）。
- 【配表/持久化语义】无破档配表改动；渡劫行动 `combat.jindan-tribulation` 改为置顶插队不清空原队列。

### 2. 是否需要处理存量数据
- **仅推进存档标签**：既有 JSON 字节与 SHA-256 校验和在 v65 解码器下完全合法（已结丹玩家直接沿用 `jindanPathGrades` 与 `jindanActivePathId`，未结丹玩家缺省 `null`），停写后推进三处 `schema_version` `64 -> 65` 并登记 `platform.schema_version = 93` 即可。

### 3. 如果要处理，怎么处理
- 【增量迁移脚本 `migrations/0093_v92_to_v93.sql` 要点】：
  - 幂等校验 `platform.schema_version` 为 `92`（或重试时 `93`）；
  - 将 `game.player_state_heads`、`game.player_state_sections`、`platform.section_flush_queue` 中的 `schema_version = 64` 推进至 `65`；
  - 写入 `platform.schema_version = 93`。
- 【离线脚本 / 人工步骤】：无。

---

## v93 -> v94

- **变更日期**：2026-12-16 20:30:00
- **关联任务**：战斗消耗品与持续效果统一时钟分流（回复类寻怪生效并扣减、纯战斗类寻怪冻结）
- **数据库版本**：`PostgresSchema.Version` 93 -> 94
- **存档载荷标签**：`SectionCodec.CurrentSchemaVersion` 保持 `65`；`MinReadableSchemaVersion` 保持 `65`（玩家八分段无结构变更）
- **迁移脚本状态**：已完成 `migrations/0094_v93_to_v94.sql`（支持目标版本幂等重试）
- **存量处理结论**：幂等转换 `social.party_sessions` 活跃/存量运行态与 `social.party_session_inbox` 未消费结算中 `sustainedExpiresAtUnixSeconds -> sustainedRemainingSeconds`，并写入库版本号 `94`

### 1. 变了什么
- 【库结构/权限】无变更。
- 【存档载荷】玩家八分段载荷与标签保持 `v65` 不变；组队会话检查点（`social.party_sessions.runtime_state.consumableLedger[*]`）与个人结算收件箱（`social.party_session_inbox.payload.consumableSlots[*]`）中的 `SessionConsumableSlot` 字段由绝对墙钟 `sustainedExpiresAtUnixSeconds` 收口为剩余有效秒数 `sustainedRemainingSeconds`（与单人 `AutoUseSlotState.RemainingDurationSeconds` 和开打定格 `ActionConsumableSlot.SustainedRemainingSeconds` 语义完全对齐）。
- 【配表/持久化语义】新增 `BuffClockScope`（按 `Regen5s` 通道自动推导回复类墙钟 vs 纯战斗类战斗时钟，支持配表可选 `clockScope`/`resetOnWave`）；现有配表无破档改动。

### 2. 是否需要处理存量数据
- **需要（幂等 JSONB 键转换）**：若停服升级瞬间存在未结束的 `social.party_sessions` 检查点或尚未消费的 `social.party_session_inbox` 行，其 `sustainedExpiresAtUnixSeconds` 需按 `GREATEST(0, sustainedExpiresAtUnixSeconds - advancedAtUnixSeconds / toUnix)` 折算为 `sustainedRemainingSeconds`，避免存量组队成员恢复时丢失剩余阵盘时长。

### 3. 如果要处理，怎么处理
- 【增量迁移脚本 `migrations/0094_v93_to_v94.sql` 要点】：
  - 幂等校验 `platform.schema_version` 为 `93`（或重试时 `94`）；
  - 将 `social.party_sessions.runtime_state -> 'consumableLedger'` 中含 `sustainedExpiresAtUnixSeconds` 的条目折算为 `sustainedRemainingSeconds` 并移除旧键；
  - 将未消费 `social.party_session_inbox.payload -> 'consumableSlots'` 中含 `sustainedExpiresAtUnixSeconds` 的条目按 `to` 时刻折算为 `sustainedRemainingSeconds` 并移除旧键；
  - 写入 `platform.schema_version = 94`。
- 【离线脚本 / 人工步骤】：无。

## v94 -> v95

- **变更日期**：2026-12-18 13:54:14，关联 [TASK-20261218-01](../tasks/TASK-20261218-01-实时派生与适应装甲.md)。
- **版本**：`PostgresSchema.Version` 94 → 95，`SectionCodec.CurrentSchemaVersion` 和 `MinReadableSchemaVersion` 65 → 66，无 DDL 或权限变化。

### 1. 变了什么

双极转换由增益、源攻压制两条状态改为一条 `buff.shuangji-yin` 或 `buff.shuangji-yang`，仅一层、不存效果。双极与适应装甲的派生值只在战斗和展示时计算，不写回普通面板或组队定格输入。旧客户端对双极层数和效果的解释已不适用。

### 2. 是否需要处理存量数据

需要。检查 `game.player_state_sections` 和 `platform.section_flush_queue` 的 `combat`、`action_queue`、`loadout`（包括死信）；同步处理 `social.party_sessions` 的 `spec`、`runtime_state` 及 `social.party_session_inbox` 未消费载荷。保留压制的 `expiresAtSeconds` 或 `remainingSeconds`，即使没有增益也恢复方向；只有增益时沿用其时长。方向冲突或载荷校验失败则中止。功法、消耗品及配装预设引用旧压制的 `buff-stacks` 条件改指相应方向；原增益层数阈值保留，但双极现在只有 0/1 层，依赖高层数的条件需玩家重新设置。

### 3. 如果要处理，怎么处理

停写、备份并等待租约释放，按 [0095 离线迁移步骤](../../migrations/README.md#0095-双极转换) 执行 `node migrations/0095_v94_to_v95.mjs`。配套 SQL 与 JSON/Brotli 载荷改写共用同一事务，仅对命中行更新长度和 SHA-256；提交头只取已落盘分段校验和。三处玩家标签升为 66，登记库版本 95，保留原状态版本；可在 v95 幂等重试。

## v95 -> v96

### 1. 变了什么

新增 `game.arena_states`（赛事状态及历史）、`game.arena_replays`（分局事件与创建时间索引）及 `game.arena_rewards`（永久发奖幂等键）。仅分局事件随留存任务按 30 天回收。发奖键与个人邮件同事务写入，邮件领取、删除或过期均不释放键。API 仅能读写状态、插入和清理回放、查询和插入发奖键，独立 worker 不获授权。

### 2. 是否需要处理存量数据

无需回填。玩家分段与最低读者均保持 v66；既有邮件及资产不变。

### 3. 如果要处理，怎么处理

存量库停写备份后执行 [0096_v95_to_v96.sql](../../migrations/0096_v95_to_v96.sql) 建表、设置属主及权限并登记 v96，可在 v96 重试。恢复时赛事状态、幂等键与邮件须使用同一份全库备份。

## v96 -> v97

### 1. 变了什么

玩家 `actionQueue` 可保存战斗冻结数据；个人行动的 `loadoutPreset` 与组队成员的就绪预设支持 `bossPreset`、`duelPreset` 及 `useCurrent`，参与者可保存分场装配快照。新增字段均可缺省，玩家分段升至 v67，快照最低读者仍为 v66。无 DDL 或权限变更。

`frozenLoadout.combatClocks` 保存冻结用品的冷却和药效。队伍会话检查点增加遭遇计数、撮合资格、逐人斗法回放、冷却及暂存余额，记录对手会话和弃战证据；成员结算收件箱携带本人战绩与暂存终值。勾选斗法的会话期间由会话唯一结算到期掉落，个人不重复结算。

### 2. 是否需要处理存量数据

只需更新玩家分段版本标签。未指定特殊预设时沿用普通装配；不回填历史战斗或组队检查点，不改动载荷字节、校验和或玩家状态版本。

### 3. 如果要处理，怎么处理

停写备份后执行 [0097_v96_to_v97.sql](../../migrations/0097_v96_to_v97.sql)，在同一事务中将 `game.player_state_heads`、`game.player_state_sections`、`platform.section_flush_queue` 的 v66 标签升至 v67，登记库版本 v97，可在 v97 重试。

## v97 -> v98

### 1. 变了什么

双极转换以层数记录施放时的转化率，每层 0.5%。玩家分段 v67 → v68；快照沿用原数值字段，最低读者仍为 v66，无 DDL 或权限变更。

### 2. 是否需要处理存量数据

需要。原 `buff.shuangji-yin`、`buff.shuangji-yang` 单层状态分别按新版一级转为 150、50 层，不按当前功法等级追算。保留方向、互斥锁、到期时刻或跨波剩余秒数，不改冻结装配、施放条件、其他状态和历史战报。

### 3. 如果要处理，怎么处理

停写备份后按 [0098 离线步骤](../../migrations/README.md#0098-双极层数) 运行 `0098_v97_to_v98.mjs`。配套 SQL 同事务锁表，脚本校验并转换 `combat`、`action_queue` 分段（含待刷与死信）、组队规格与运行检查点、未消费结算，重算改写分段的长度、校验和与落盘提交头。三处标签推进至 v68，登记库版本 v98，可在目标版本重试。服务端无旧档兼容路径。

## v98 -> v99

1. `game.arena_replays.profiles` 独立保存仅本人可读的逐场角色卡，随回放 30 天过期。赛事报名状态新增成长基线，赛程可先发布空比分、再锁定整场镜像。玩家八分段仍为 v68。
2. 已开赛记录与已结算名次保留，旧回放不补造私有卡。旧版提前生成的未开赛剧本不能继续用于逐场换装。
3. 停写备份并核对开赛时间后执行 `migrations/0099_v98_to_v99.sql`，只将未来剧本置于 `v98:` 键下、重置其比分与调度时刻。保留原名单与种子，未完成赛事缺少成长时以切换时采集为准，跨大境界保留原镜像。复核后再开服；回滚须恢复升级前备份和对应镜像。

## v99 -> v100

1. 金丹渡劫重开门槛和失败增益需跨登录保留。`progression` 分段新增可缺省字段 `jindanHasStarted`（默认 false）和 `jindanFailureStacks`（默认 0）。玩家分段 v68 → v69，快照最低读者仍为 v66，无 DDL 或权限变化。
2. 存量角色有品阶、待凝丹重数或进行中的金丹远征即视为已开劫，仅择道不算。历史失败次数不追溯。不重写载荷、校验和或修为。
3. 停写备份后执行 `migrations/0100_v99_to_v100.sql`，核对状态头、分段和刷写队列标签均为 v69，库版本为 v100，再恢复写入。

## v100 -> v101

1. 战斗面板以 `resistanceBase`（攻击者等级的期望护甲）替代 `resistanceScale`。分段 v69 → v70，无 DDL、权限或对外快照结构变化，读者地板仍为 v66。
2. 进行中的组队冻结规格及检查点内副本、未完赛竞技场镜像需要按冻结等级换算。玩家分段内已结算的斗法按剧本回放，不重算，不改载荷和校验和。
3. 停写备份后执行 `migrations/0101_v100_to_v101.sql`，核对两份规格一致及三处标签均为 v70。无法确认冻结等级则事务中止，检查镜像或待赛事结束后重试；回滚恢复备份及对应镜像。

## v101 -> v102

1. `combat` 增加角色共用的 `jindanMana`、`fabaoMana`；`loadout` 及配装预设增加 `fabaoItemId`、`jindanThreshold`、`fabaoThreshold`、`fabaoEnabled`。冻结战斗与组队检查点随之记录配置和储灵。战斗单位快照可携带 `Summons`，记录召唤来源、阵位、属性、到期时间和单位状态；斗法战报上限扩至 50 个单位，`DuelScriptEvent` 新增可空的 `JindanManaAfter`、`FabaoManaAfter`，缺省时不覆盖余额。分段 v70 → v71，读者地板仍为 v66，无 DDL 或权限变化。
2. 玩家新增字段可缺省。存量角色从空槽、零余额开始，默认回补线 50%、供灵线 60%、允许发动；不改玩家载荷和校验和。进行中以及已结束但仍有未消费收件箱的组队会话，已有检查点必须补齐 `runtime_state.memberMana`，按 `runtime_state.spec.members` 原序每人双零。成员消费终局结算仍会经 `ProjectFor` 校验检查点；已结束且无待消费结算的场次不改动。
3. 停写并备份后执行 `migrations/0102_v101_to_v102.sql`，核对库版本 v102、状态头、分段与刷写队列标签均为 v71 后恢复写入。回滚须恢复对应备份与镜像。

## v102 -> v103

1. 配装、预设、冻结成员及战斗单位增加 `fabaoEnhancementLevel`（缺省 +0），单位新增持续实付 `fabaoPaidMana`、铃余数 `fabaoBellCarry` 和镜像实付 `mirrorMana`。法宝容量改为物品等级期望灵力乘强化倍率；旧余额保留绝对量，不按比例增发。玩家分段 v71 → v72，读者地板仍为 v66，无 DDL 或权限变化。
2. 旧持续法宝状态及铃相位解除，下个整秒重新支付，不追补；减速从每层 −5 改为 −1，层数乘五保留减速量和到期时间。旧三生镜分身按旧实付 10000 记录，撤去面板旧伤害 −100 点、吸收 −300 点，保留阵位、血量和时钟，术攻折算由出手结算。既有交易、已结算战报不改。
3. 停写备份并等待玩家租约释放，运行 `node migrations/0103_v102_to_v103.mjs` 与同名 SQL，覆盖 `combat`、`action_queue`、待刷与死信、进行中及待消费组队检查点、未消费收件箱。校验并重算变更分段与提交头校验和，确认三处标签 v72、库 v103；回滚恢复匹配备份和镜像。

## v103 -> v104

1. 奇物使用时冻结消耗品效果。`AutoUseSlotState`、`ActionConsumableSlot`、`SessionConsumableSlot`、`DuelConsumableSlotSnapshot` 新增 `ConsumableEffectPoints`；`CombatantStats` 新增 `ConsumableCooldownReductionPoints`、`ConsumableEffectPoints`、`ConsumableSavePoints`；`DuelScriptEvent` 新增 `ConsumableSaved`、`ConsumableEffectPoints`、`ConsumableCooldownSeconds`。玩家分段 v72 → v73。旧客户端会拒绝未知的 `formationEffectPoints` 效果通道，读者地板同步升至 v73，无 DDL 或权限变化。
2. 新字段均可缺省。旧记录无奇物加成、不免耗，不追溯修改既有冷却或回放结果。无需改写玩家载荷、校验和、组队检查点及斗法剧本。
3. 停写备份后执行 `migrations/0104_v103_to_v104.sql`，核对库版本 v104，玩家状态头、分段与刷写队列标签均为 v73 后恢复写入。回滚恢复对应备份与镜像。

## v104 -> v105

1. `social.party_members.bring_yuanshen` 记录携带元神的就绪选择。玩家分段 v73 → v74：`world.yuanshen` 保存第二队列、位置、战斗与独立功法配置；`action_queue` 增加破境阶段及队首携带标志。组队规格、结算、竞技场镜像与回放增加元神信息，`AutoAssist` 区分体力不足自动助战与手动助战。
2. 新字段可缺省，存量成员默认不携带，旧存档没有进行中的双境挑战或第二队列。最低读者保持 v73，不改写历史 JSON、资产或校验和。
3. 停写并备份后执行 `migrations/0105_v104_to_v105.sql`，检查库版本 v105、玩家状态头、分段及刷写队列标签 v74 后恢复写入；恢复须使用匹配备份及镜像。

## v105 -> v106

1. `identity.accounts` 增加 `active_device_hashes`、`active_device_at` 和 GIN 索引。
2. 历史风控信号原样保留，当前归属初始为空，由下次成功登录或握手建立。不改玩家载荷 v74 和读者地板 v73。
3. 停写备份后执行 `migrations/0106_v105_to_v106.sql`，核对库版本 v106、旧账号归属为空后恢复写入。回退使用配套备份及镜像。

## v106 -> v107

### 1. 变了什么

新增 `economy.shop_weekly_purchases`，记录系统商店每周限购商品按玩家、商品和 UTC+8 自然周的累计购买量，并建立 `updated_at` 留存清理索引。系统商店货架与购买事务新增 `weeklyLimit`、`purchasedThisWeek` 和周配额原子认领，玩家八分段与存档标签保持 v74 不变。

### 2. 是否需要处理存量数据

无需回填。旧商品均未配置 `weeklyLimit`，已有每日限购行继续由 `economy.shop_daily_purchases` 承载，新表从空集开始。

### 3. 如果要处理，怎么处理

停写并执行 `migrations/0107_v106_to_v107.sql`，确认 `economy.shop_weekly_purchases` 表、索引和最小权限已存在，平台库版本推进到 v107 后恢复写入。失败时保持停写并按备份回滚。
## v107 -> v108

1. **变了什么**：新增 `market.auction_lots`、`market.auction_bids` 和 `market.auction_shop_windows`，分别保存玩家拍品、竞价记录和商会周期库存。
2. **是否需要处理存量数据**：不需要。新增表为空，原有玩家存档、坊市订单和系统商店数据不变。
3. **如何处理**：执行 `migrations/0108_v107_to_v108.sql`，新库由 `PostgresSchema.Sql` 直接创建。

## v108 -> v109

1. **变了什么**：`market.auction_lots` 允许商会拍品无玩家卖家，新增 `offer_id`，按配置 ID 与开拍时间唯一；删除两张直购库存与限购表。
2. **是否处理存量**：保留玩家拍品、竞价及经济流水；直购统计不转为竞价，玩家分段仍为 v74。
3. **如何处理**：停写并备份后执行 `migrations/0109_v108_to_v109.sql`，核对版本与玩家拍品后恢复写入。商会按北京时间当日首次扫描或查询生成，重复启动不重置出价。

## v109 -> v110

1. **变了什么**：玩家载荷 v74 → v75，最低读者仍为 v73。装配分段 state.equipmentStatOrder 保存角色共用的十二项基础属性顺位，不属于配装预设；开场行动 frozenLoadout.frozenStatOrder 保存当场顺位。金丹六槽装备穿戴改为 Lv.43，44 件合并为 32 件。
2. **是否处理存量**：是。装备与锻造编号按 14→10、15→11、17→13、18→05、19→06、20→07、26→09、30→27、31→28、35→21、36→33、37→34 归并。余额按玩家及强化变体相加，低于 Lv.43 仅解除穿戴与冻结穿戴，不扣减或增发背包物品；预设保留并改号。锻造仍按 42 级，改号锻造及丹羽两仪囊锻造暂停待确认。终态交易与不可变账本保留原始标识。
3. **如何处理**：先按 [0110 迁移说明](../../migrations/README.md#0110-金丹装备) 清理在途任务和交易，停写、备份，执行同名 Node 入口。分段、行动索引、资产与校验和同事务更新。遇阻保持停写并人工核对，禁止跳过转换直接改标签。

## v110 -> v111

1. **变了什么**：玩家载荷 v75 → v76，最低读者 v73 → v76。镇海新增双减通道 48，装备被动数字掩码从 byte 扩至 ushort，新增位 7～10，归潮、明灭仍在位 5、6。旧读者不能识别新通道与高位，明灭同 ID 从灯数改为伤害层数。无表结构变化。
2. **是否处理存量**：是。仅清除战内与跨波携带中的旧 equipment.guichao、equipment.guichao-cooldown、equipment.mingmie；不折算旧灯、不补发资源，不重算冻结面板与被动掩码，不改触发条件、其他状态或历史记录。
3. **如何处理**：停写、备份并排空补算，按 [0111 迁移说明](../../migrations/README.md#0111-金丹被动) 运行同名 Node 入口。同事务转换本体、元神、组队、未消费结算及排队分段，重算改写分段长度、校验和与正式提交头，推进三处标签与库版本。重跑 v111 不清除新版明灭。

## v111 -> v112

1. **变了什么**：竞技场报名 JSON 移除成长基线和单届开关，分离长期设置与当届上传记录；截止记录区分错误和提示。玩家分段和读者仍为 v76。
2. **是否处理存量**：是。保留长期设置、当前或未来已报名以及显式跳过的本届，保留历史赛事、已生成的角色镜像与赛果。
3. **如何处理**：备份、停写后执行 [0112](../../migrations/0112_v111_to_v112.sql)。仅 2026-12-26 境界赛在首场前且存在旧拒绝记录时重新开放截止处理，按缺席名单补录，受影响组沿用种子重排；首场已到不改签。核验名单无重复及失败数。

## v112 -> v113

1. **变了什么**：命名配装配置新增可缺省 `equipmentStatOrder`（null 表示跟随当前），行动冻结普通/妖王/斗法可独立持有生效顺位。玩家载荷 v76 → v77，最低读者仍为 v76，无 DDL 变更。
2. **是否处理存量**：无需改写 JSON；旧配装缺省覆盖为 null，既有冻结顺位原样保留，不重写载荷、资源或校验和。
3. **如何处理**：停写并备份后执行 [0113](../../migrations/0113_v112_to_v113.sql)，三处玩家载荷标签递增，核验库版本及标签。不自动操作生产库。

## v113 -> v114

1. **变了什么**：强化行动用 `parameters.batchCount` 指定件数，队列新增可缺省 `enhancementCompletedItems` 保存已达标件数。玩家载荷 v77 → v78，最低读者仍为 v76，无 DDL 变动。
2. **是否处理存量**：不改写 JSON。未指定批量时仍为单件，已达标件数缺省为 0，不重算强化结果或扣料。
3. **如何处理**：停写并备份后执行 [0114](../../migrations/0114_v113_to_v114.sql)，核验库版本及状态头、分段、刷盘队列三处标签；保留原载荷和校验和。

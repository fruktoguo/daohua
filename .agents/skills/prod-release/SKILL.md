---
name: prod-release
description: >-
  正式服自适应分级发布：基于线上运行基线与本地 HEAD 的 git diff 复杂度自动路由四档通道——L0 纯前端零停机静态热更（~15s 直推 /opt/daohua/static/web 不断连接）、L1 极速编译快发（配表微调与简单逻辑修改，免单测/免备份/按需跳过 odin）、L2 常规功能发布（内存单测 + 逻辑备份）、L3 全量安全发布（数据库/存档迁移链查漏 + verify.sh --full + 双层烟测）；同时自动按 diff 裁剪 odin 交叉编译、HD 画质包与 Caddy 重载。适用于「正式服发布」「快发前端」「发布到生产」「更新主服」「prod release」等请求。
---

# 正式服自适应分级发布（L0 零停机热更 ～ L3 全量安全门禁）

本技能通过 `scripts/classify-release-scope.mjs` 与 `scripts/release-prod.sh --mode auto` 实现**按变更复杂度与物理耦合自动分级**的生产发布：不再对微小前端改动、配表数值微调或几行简单逻辑强跑数分钟的全套重型门禁，同时在触及持久化 Schema、核心大规模重构或配表删 ID 时自动升档守住生产数据安全线。

---

## 一、四档自适应分级总览

对比线上 `daohua-app` 当前运行的 `app_rev`（含私有仓/YuoCore revision、远端库/存档版本及 `/app/host-static` 热更挂载状态）与本地目标 `HEAD`：

| 档位 | `--mode` | 自动命中条件 | 本地门禁（`verify.sh`） | 远端构建与部署裁剪 | 预计耗时 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **L0 · 纯前端热更** | `fast` | 仅改 `frontend/**`、`docs/**`、`art/**` 等非后端文件，且远端容器已挂载 `/app/host-static` | `--frontend --quick`（仅词条/日志标记/`tsc + vite build` 零报错，跳过单测与全部 C#） | **不编 Docker、不推 CCR、不停容器、不断玩家 WS**；`deploy-web-hot.sh` 原子切换 `/opt/daohua/static/web` 软链并公网核验新入口分块 | **~12–20s** |
| **L1 · 极速编译快发** | `quick` | 配表增改（**无既有资产 ID 删除**），或小规模后端改动（≤6 个 `.cs` 文件且 ≤120 行，核心高危文件 ≤40 行），无 Schema 变更 | `--quick`（按影响面自动选 `--backend`/`--frontend`：仅编译零报错 + `DataTool --strict` + 按需打包，跳过单测与 PG 容器） | **跳过**发版前全库备份；Docker `--no-pull` 并发推镜像；**按需更新 `odin`**（未动 `Domain/Ecs/ComputeNode/game-data` 自动跳过）；`light` 免登录秒级探活 | **~45–90s** |
| **L2 · 常规标准发布** | `standard` | 后端改动 >6 个 `.cs` 文件或 >120 行、核心引擎/仓储文件 >40 行，或**配表删除/重命名了既有 ID**（无 Schema 版本推进） | 无参数 `verify.sh`（前后端内存单测 + 契约 + 打包，跳过临时 PG 容器与 Compose） | 执行远端逻辑备份 + 成对镜像并发推送 + 按需 `odin` + 公网单轮完整 WS 烟测 (`public`) | **~2–3m** |
| **L3 · 全量安全发布** | `full` | 远端库/存档 Schema 落后，或触及 `PostgresSchema.cs`、`SectionCodec.cs`、`migrations/**`、`deploy/**`、`Dockerfile`、`vendor/YuoCore/**` | 核对 `db-version-changes.md` 与 `migrations/` 链条 + `verify.sh --full`（含 PG 集成容器与 Compose） | 完整逻辑+物理基线备份校验 + 成对镜像推送 + `odin` 更新 + 停写迁移 + 内外网双层完整烟测 (`full`) | **全量标准** |

### 横切自动裁剪规则（全档位生效）
- **Odin 计算节点按闭包更新**：`ComputeNode` 仅依赖 `Domain + Ecs + YuoCore` 及内嵌 `config/game-data/**`。纯前端或纯 `src/Server/**` / `src/Protocol/**` 改动时，`gameDataFingerprint` 与补算逻辑不变，自动 `--skip-odin`。
- **HD 画质包按需同步**：仅当变更触及 `art/**`、`frontend/src/assets/{items,buildings}/**` 或 `scripts/gen-hd-pack.mjs` 时才重新生成并上传 `/hd/*`，其余发布自动跳过。
- **Caddy 按需重载**：仅当变更触及 `deploy/**` 或 `frontend/public/privacy.html` 时才同步重载 Caddy，其余自动 `--skip-caddy`。
- **镜像发版自动对齐热更层**：每次执行 L1/L2/L3 容器换代（`apply-prod-release.sh`）成功时，远端自动移除 `/opt/daohua/static/web` 软链，使流量无缝回归新容器内置 `wwwroot`，杜绝旧热更残留覆盖新镜像。
- **Android APK 默认跳过**：仅在原生壳/SDK/权限变更或用户明确要求时追加 `--with-apk`。

---

## 二、阶段 0：单回合并发预检与自适应档位裁决

**第一回合一次性执行以下只读探测与分类器预演**（不要串行摸索）：

```bash
# 1. 检查工作区与子模块状态（所有正式发布与热更均只打包已提交 Git commit，拒绝 dirty worktree）
git status --short && git submodule status && git rev-parse --short HEAD

# 2. 单次 SSH 拉取主服运行态并调用分类器输出自适应发布方案
eval "$(ssh -o BatchMode=yes yuohira '
  img=$(sudo docker inspect --format "{{.Image}}" daohua-app 2>/dev/null || true)
  printf "APP_REV=%s\n" "$(sudo docker image inspect "$img" --format "{{index .Config.Labels \"org.opencontainers.image.revision\"}}" 2>/dev/null || true)"
  printf "YUO_REV=%s\n" "$(sudo docker image inspect "$img" --format "{{index .Config.Labels \"io.daohua.yuocore-revision\"}}" 2>/dev/null || true)"
  printf "PRIV_REV=%s\n" "$(sudo docker image inspect "$img" --format "{{index .Config.Labels \"io.daohua.private-revision\"}}" 2>/dev/null || true)"
  printf "DB_VER=%s\n" "$(sudo docker exec daohua-db psql -XAt -U daohua -d daohua -c "SELECT coalesce(max(version),0) FROM platform.schema_version" 2>/dev/null || true)"
  printf "SEC_RANGE=%s\n" "$(sudo docker exec daohua-db psql -XAt -U daohua -d daohua -c "SELECT coalesce(min(schema_version),0)||'\'','\''||coalesce(max(schema_version),0) FROM game.player_state_heads" 2>/dev/null || true)"
  sudo docker exec daohua-app test -d /app/host-static 2>/dev/null && echo "HOT_READY=1" || echo "HOT_READY=0"
' | tr -d '\r')" && node scripts/classify-release-scope.mjs \
  --base "$APP_REV" --base-yuo "$YUO_REV" --base-private "$PRIV_REV" \
  --remote-db-schema "$DB_VER" --remote-section-min "${SEC_RANGE%%,*}" --remote-section-max "${SEC_RANGE##*,}" \
  --hot-mount-ready "$HOT_READY" --mode auto --format human
```

### 前置必查红线

1. **干净工作区**：`git status --short`（含主仓、`vendor/YuoCore`、`../DaoHua-Private`）必须为空。若有未提交改动，先询问用户是否按原子提交规范提交，严禁擅自丢弃。
2. **向用户透明简报裁决结果**：一句话说明命中的档位（L0 / L1 / L2 / L3）、本地门禁范围及自动跳过的子项；若用户明确口头指定「最快发/跳过测试」可传 `--mode fast` 或 `--mode quick`（分类器内置安全护栏：涉及后端/配表改动时会自动阻止误用 `fast`，涉及数据库迁移时强制保留备份）。
3. **仅当命中 L2（含配表删 ID）或 L3（含数据库/存档版本推进）时，执行深度核对**：
   - **配表删 ID 核查**（分类器报告 `removedCatalogIds` 非空时）：只读查询生产库 `economy.player_asset_balances` 与 `game.player_state_sections` 是否有存量玩家持有被删 ID，发布前向用户确认替换映射（见第五节）。
   - **数据库迁移链条查漏**（分类器报告 `schemaDrift` 或命中 L3 持久化变更时）：
     1. 通读 [`docs/backend/db-version-changes.md`](../../../docs/backend/db-version-changes.md) 中 `[db_ver -> ... -> target_ver]` 全部段落，与 `git diff <APP_REV>..HEAD -- src/Server/Clean/PostgresSchema.cs src/Domain/Persistence/SectionCodec.cs config/game-data/` 交叉对账。
     2. 核验 `migrations/NNNN_vX_to_vY.sql` 是否连续无分叉覆盖到 `target_ver`（含角色 `GRANT`/`OWNER` 与存档 `schema_version` 推进）：
        - **路线 A（自动链已完整覆盖，或补齐遗漏脚本并提交后）**：直接走一键 `bash scripts/release-prod.sh --mode full`。
        - **路线 B（需停写人工执行复杂 `.mjs` Brotli 重编码或资产退赔）**：严禁直接跑一体化 `release-prod.sh`；按第四节分步停写手动迁移执行。

---

## 三、一键执行自适应发布流水线（覆盖 L0 / L1 / L2 / L3 路线 A）

`scripts/release-prod.sh` 已完整内置「远端状态探测 → `classify-release-scope.mjs` 档位裁决 → 自动注入 `VITE_APP_VERSION` 执行对应档位 `verify.sh` → L0 静态热更或 L1~L3 容器并发部署」全链路闭环：

```bash
# 默认全自动按复杂度分流（推荐）：
bash scripts/release-prod.sh

# 常用显式覆盖示例：
bash scripts/release-prod.sh --mode fast       # 强制走 L0 纯前端零停机静态热更（~15s）
bash scripts/release-prod.sh --mode quick      # 强制走 L1 编译即发快道（跳过单测与发版前备份）
bash scripts/release-prod.sh --mode standard   # 强制走 L2 常规内存单测发布
bash scripts/release-prod.sh --mode full       # 强制走 L3 全量安全门禁与双层烟测
bash scripts/release-prod.sh --skip-verify     # 若阶段 0 已手动跑过门禁，跳过脚本内二次执行
bash scripts/release-prod.sh --with-apk        # 额外编译 Android 完全版安装包并上传 GitHub Releases
```

### Windows 本地环境注意事项
- **PowerShell 显式指定 Git Bash**：Windows 默认 `PATH` 中的 `C:\Windows\System32\bash.exe` 是 WSL 入口（WSL 未初始化时会无输出挂起）；在 PowerShell 中调用 `.sh` 脚本一律显式使用 `"C:\Program Files\Git\bin\bash.exe"`（多行脚本用 `@' ... '@ | & "C:\Program Files\Git\bin\bash.exe"` 通过标准输入执行，避免参数引号被剥离）。
- **前端依赖免锁冲突**：`verify.sh` 在 `package-lock.json` 未变更时自动跳过 `npm ci`，通常无需关闭本地 Vite 开发服；仅当锁文件更新报 `EPERM unlink esbuild.exe` 时执行 `taskkill //F //IM esbuild.exe`。
- **L3 全量门禁 PG 容器**：`verify.sh --full` 默认自动拉起独立随机端口 `postgres:18-alpine` 容器并在退出时清理；仅需确认本机 Docker Desktop 处于运行态（注：**L0 `fast` 模式无需本机运行 Docker**）。
- **Windows CCR 登录凭据**（仅 L1~L3 推镜像需要）：`~/.docker/config.json` 须无 `credsStore` 字段并保留 `.auths["ccr.ccs.tencentyun.com"].auth` Base64 凭据。缺失时让用户在 PowerShell 执行：
  ```powershell
  $p = Read-Host "CCR Password"
  $f = "$HOME\.docker\config.json"; $c = Get-Content $f -Raw | ConvertFrom-Json; $c.auths.'ccr.ccs.tencentyun.com'.auth = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes("100031264062:$p")); [IO.File]::WriteAllText($f, ($c | ConvertTo-Json -Depth 5))
  ```

---

## 四、特殊场景：L3 路线 B（停写手动数据库迁移）与 PRoot 排障

当变更涉及离线 Brotli/JSON 载荷重编码 `.mjs` 或复杂资产退赔、无法由纯 SQL 自动链完成时，获用户确认迁移计划后按分步流程执行：

1. **本地全量门禁**：`bash scripts/verify.sh --full`
2. **三路并发准备**（推送镜像 ∥ 远端备份 ∥ odin 预传）：
   - 流 A：`bash scripts/docker-build-prod.sh --push`
   - 流 B：`ssh -o BatchMode=yes yuohira 'sudo /opt/daohua/backup.sh && sudo /opt/daohua/verify-backup.sh'`
   - 流 C：交叉编译 `src/ComputeNode` (`linux-arm64`) 并传至 `odin:/root/daohua-compute.new/`
3. **远端预拉取、停写与手动迁移**：
   ```bash
   ssh -o BatchMode=yes yuohira '
     sudo docker pull <app@sha256> && sudo docker pull <compute@sha256>
     sudo touch /opt/daohua/maintenance.flag
     sudo docker stop daohua-app daohua-compute 2>/dev/null || sudo docker stop daohua-app
     sudo docker rm -f daohua-persistence-worker 2>/dev/null || true
   '
   ```
   确认 `SELECT count(*) FROM game.player_runtime_leases WHERE lease_until > clock_timestamp()` 归零后再次执行 `sudo /opt/daohua/backup.sh`，按 `docs/backend/db-version-changes.md` 顺序执行手动迁移并核验 `platform.schema_version` 与三张存档表 `schema_version` 全部收敛。
4. **双端切换与收尾**：执行 `scripts/deploy-prod.sh --image <app@sha256> --compute-image <compute@sha256>`，并切换 `odin` 目录。

**odin PRoot 必防坑**：
- 终止旧进程严禁用 `pkill -f`（会误杀当前 PRoot SSH 会话），且因 PRoot 截断 `/proc/<pid>/comm` 至 15 字符（`DaoHua.ComputeN`），必须固定写：`pkill -x DaoHua.ComputeNode 2>/dev/null || pkill -x DaoHua.ComputeN 2>/dev/null || true`。

---

## 五、发布后核验与快速回滚预案

### 发布后抽检（L1~L3 容器发布后可选核对）
```bash
ssh -o BatchMode=yes yuohira '
  sudo docker logs daohua-app --since 3m 2>&1 | grep -a -A1 -E "ComputeLinkEndpoint|OpsPanel|ops-|fail:" | tail -25
'
```
- 若主服启用了随机后台路径（`/ops-<16hex>`），从日志提取并告知用户。
- 主服日志无 `fail:` / `DomainException`；若更新了 `odin`，确认 `gameDataFingerprint` 与主服一致且 `upstreamConnected:true`。

### 分级回滚路径
- **L0 前端静态热更一键秒级回滚**（零停机立即恢复为当前容器镜像内置 `wwwroot`）：
  ```bash
  bash scripts/deploy-web-hot.sh --host yuohira --rollback
  ```
- **容器镜像回滚**（未执行跨版本不可逆 DB 迁移时）：
  ```bash
  bash scripts/deploy-prod.sh --image <旧app@sha256> --compute-image <旧compute@sha256> --smoke-level light
  ```
- **odin 回滚**：
  ```bash
  ssh odin 'rm -rf /root/daohua-compute && mv /root/daohua-compute.old /root/daohua-compute && (pkill -x DaoHua.ComputeNode 2>/dev/null || pkill -x DaoHua.ComputeN 2>/dev/null || true)'
  ```
- **数据回滚**（已执行不可逆 Schema 迁移时）：从 `/opt/daohua/backups/hourly/*.dump` 或 `/opt/daohua/pitr-restore.sh` 恢复——**必须先获得用户明确许可**。
- **存档配表旧 ID 在线无损替换**：若存量玩家持有已改名资产 ID，获用户确认映射后在单事务 `SHARE ROW EXCLUSIVE MODE` 锁表下同步更新 `economy.player_asset_balances`、`transaction_lines` 并解码重算 `game.player_state_sections` / `player_state_heads` 校验和。

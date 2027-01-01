#!/usr/bin/env bash
# ==============================================================================
# 脚本名称: release-prod.sh
# 主要职责: 正式服自适应分级打包与快速发布（L0 零停机前端热更 / L1~L3 容器与 odin 双端发布）
#
# 自适应分级策略 (--mode auto，默认):
#   • L0 (fast)    : 纯前端/静态/文档改动且远端已挂载热更目录 -> 仅打包校验 + 宿主机软链零停机直推 (~15s)
#   • L1 (quick)   : 配表增改（无删 ID）或轻量后端改动 -> 仅编译校验、免备份、Docker 增量并发推送、按需 odin、轻量探活
#   • L2 (standard): 较大规模核心逻辑改动或配表删 ID -> 快速内存单测、远端逻辑备份、成对更新、公网单轮全烟测
#   • L3 (full)    : 触及数据库/存档 Schema、migrations、deploy、Dockerfile、YuoCore -> 全量门禁 + 备份 + 迁移 + 双层烟测
# ==============================================================================

set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MODE="auto"
RUN_VERIFY=1
HOST_OVERRIDE=""
ODIN_HOST_OVERRIDE=""
EXPLICIT_SKIP_ODIN=""
SKIP_BACKUP=0
EXPLICIT_SKIP_BACKUP_GATE=""
REFRESH_BASE_BACKUP=0
VERIFY_BASE=0
EXPLICIT_SMOKE_LEVEL=""
PUSH_EXISTING=0
WITH_APK=0
SKIP_APK_UPLOAD=0
EXPLICIT_SKIP_HD_PACK=""
EXPLICIT_SKIP_CADDY=""
APK_BUILT=0
BUMP_TYPE=""
EXPLICIT_VERSION=""
EXPLICIT_TAG=""

usage() {
  printf '%s\n' \
    '用法：scripts/release-prod.sh [选项]' \
    '' \
    '自适应模式选项：' \
    '  --mode MODE          发布档位: auto（默认自动判定）| fast（L0 前端热更）| quick（L1 编译快发）| standard（L2 单测）| full（L3 全量）' \
    '  --skip-verify        跳过脚本内置门禁执行（已在外部手动跑过对应 verify.sh 时使用）' \
    '' \
    '子项覆盖选项（未指定时由分类器按 git diff 自动裁剪）：' \
    '  --skip-odin          强制跳过 odin 计算节点发布' \
    '  --force-odin         强制重新编译并更新 odin 计算节点' \
    '  --skip-backup        跳过本轮逻辑备份生成，仍要求新鲜逻辑/物理备份通过门禁' \
    '  --skip-backup-gate   完全跳过阶段 1 远端备份门禁（无数据库变更快发时使用）' \
    '  --refresh-base-backup 用本次提交的脚本新建物理基线（先确认磁盘与 WAL 保留预算）' \
    '  --verify-base        强制解压并运行 pg_verifybackup 校验物理基线' \
    '  --smoke-level LVL    覆盖烟测等级: full | public | light | none' \
    '  --skip-smoke         跳过部署后的内网与公网烟测（等价于 --smoke-level none）' \
    '  --skip-caddy         跳过远端 Caddy 站点配置安装与 reload' \
    '  --force-caddy        强制安装并 reload 远端 Caddy 配置' \
    '  --skip-hd-pack       跳过 HD 画质资源包上传至主服 /hd/*' \
    '  --force-hd-pack      强制重新生成并上传 HD 画质资源包' \
    '  --with-apk           构建 Android 安装包并发布 GitHub Releases（默认跳过）' \
    '  --skip-apk           显式跳过 APK 构建（与默认行为一致）' \
    '  --skip-apk-upload    跳过向 GitHub Releases 上传安装包（配合 --with-apk）' \
    '  --push-existing      跳过镜像重新构建，仅推送本机已有镜像' \
    '  --host HOST          主服 SSH 别名（默认 yuohira）' \
    '  --odin-host HOST     odin SSH 别名（默认 odin）' \
    '  --version VER        确认已提交的版本号（如 0.2.1）' \
    '  --tag TAG            显式覆盖应用版本（默认: v<version>）' \
    '  -h, --help           显示帮助信息'
}

while (($# > 0)); do
  case "$1" in
    --mode) MODE="${2:?--mode 缺少值}"; shift 2 ;;
    --skip-verify) RUN_VERIFY=0; shift ;;
    --run-verify) RUN_VERIFY=1; shift ;;
    --skip-odin) EXPLICIT_SKIP_ODIN=1; shift ;;
    --force-odin) EXPLICIT_SKIP_ODIN=0; shift ;;
    --skip-backup) SKIP_BACKUP=1; shift ;;
    --skip-backup-gate) EXPLICIT_SKIP_BACKUP_GATE=1; shift ;;
    --refresh-base-backup) REFRESH_BASE_BACKUP=1; shift ;;
    --verify-base) VERIFY_BASE=1; shift ;;
    --smoke-level) EXPLICIT_SMOKE_LEVEL="${2:?--smoke-level 缺少值}"; shift 2 ;;
    --skip-smoke) EXPLICIT_SMOKE_LEVEL="none"; shift ;;
    --skip-caddy) EXPLICIT_SKIP_CADDY=1; shift ;;
    --force-caddy) EXPLICIT_SKIP_CADDY=0; shift ;;
    --with-apk) WITH_APK=1; shift ;;
    --skip-apk) WITH_APK=0; shift ;;
    --skip-apk-upload) SKIP_APK_UPLOAD=1; shift ;;
    --skip-hd-pack) EXPLICIT_SKIP_HD_PACK=1; shift ;;
    --force-hd-pack) EXPLICIT_SKIP_HD_PACK=0; shift ;;
    --push-existing) PUSH_EXISTING=1; shift ;;
    --allow-dirty) printf '正式发布不允许 --allow-dirty。\n' >&2; exit 2 ;;
    --host) HOST_OVERRIDE="${2:?--host 缺少值}"; shift 2 ;;
    --odin-host) ODIN_HOST_OVERRIDE="${2:?--odin-host 缺少值}"; shift 2 ;;
    --bump) BUMP_TYPE="${2:?--bump 缺少类型 (patch|minor|major)}"; shift 2 ;;
    --version) EXPLICIT_VERSION="${2:?--version 缺少值}"; shift 2 ;;
    --tag) EXPLICIT_TAG="${2:?--tag 缺少值}"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) printf '未知参数: %s\n' "$1" >&2; usage >&2; exit 2 ;;
  esac
done

cd "$ROOT_DIR"

# 自动加载本机受控发布凭据文件（已被 .gitignore 忽略，不入库）
if [[ -f "$ROOT_DIR/.env.release.local" ]]; then
  # shellcheck disable=SC1091
  set -a
  source "$ROOT_DIR/.env.release.local"
  set +a
fi

REMOTE_HOST="${HOST_OVERRIDE:-${SSH_HOST:-yuohira}}"
ODIN_HOST="${ODIN_HOST_OVERRIDE:-${ODIN_HOST:-odin}}"
if [[ ! "$REMOTE_HOST" =~ ^[A-Za-z0-9_][A-Za-z0-9._-]*$ || ! "$ODIN_HOST" =~ ^[A-Za-z0-9_][A-Za-z0-9._-]*$ ]]; then
  printf 'SSH 主机别名非法。\n' >&2
  exit 2
fi

if [[ "$SKIP_BACKUP" != [01] || "$REFRESH_BASE_BACKUP" != [01] ]]; then
  printf '备份控制参数必须为 0 或 1。\n' >&2
  exit 2
fi

RELEASE_TMP="$(mktemp -d /tmp/daohua-release.XXXXXX 2>/dev/null || mktemp -d -t daohua-release.XXXXXX)"
pids=()
cleanup() {
  local rc=$? pid
  trap - EXIT
  trap '' HUP INT TERM
  for pid in "${pids[@]}"; do
    wait "$pid" 2>/dev/null || true
  done
  rm -rf -- "$RELEASE_TMP" || true
  exit "$rc"
}
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

printf '\n======================================================\n'
printf '     道化太初 · 自适应分级生产发布流水线 (%s)\n' "$MODE"
printf '======================================================\n\n'

# ------------------------------------------------------------------------------
# 阶段 0: 本机输入锁定、远端单次状态探测与自适应范围裁决
# ------------------------------------------------------------------------------
printf '==> [阶段 0] 锁定提交溯源并探测远端线上运行状态...\n'

for cmd in git node ssh tar openssl date; do
  command -v "$cmd" >/dev/null 2>&1 || { printf '错误: 缺少必要命令 %s\n' "$cmd" >&2; exit 1; }
done

source "$ROOT_DIR/deploy/release-source.sh"
release_sources "$ROOT_DIR"
export RELEASE_MAIN_REVISION="$main_revision" RELEASE_YUO_REVISION="$yuo_revision" RELEASE_PRIVATE_REVISION="$private_revision"
GIT_REV="$RELEASE_MAIN_REVISION"

# 若私有仓已启用 HD CDN 清单，发版前自动校验本地是否有新增/改动图片未同步，避免漏推 CDN
if [[ -f "$ROOT_DIR/../DaoHua-Private/frontend/cdn/manifest.json" ]]; then
  node "$ROOT_DIR/scripts/sync-cdn-assets.mjs" --check
fi

PKG_VERSION="$(git show "$GIT_REV:version.json" | node -p 'JSON.parse(require("fs").readFileSync(0,"utf8")).version')"
if [[ -n "$BUMP_TYPE" || ( -n "$EXPLICIT_VERSION" && "$EXPLICIT_VERSION" != "$PKG_VERSION" ) ]]; then
  printf '请先提交目标 version.json 后再发布；本脚本不改写版本文件。\n' >&2
  exit 1
fi
RELEASE_TAG="${EXPLICIT_TAG:-v${PKG_VERSION}}"
[[ "$RELEASE_TAG" =~ ^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$ ]] || { printf '非法发布标签。\n' >&2; exit 1; }
APP_BUILD_VERSION="${RELEASE_TAG}+${GIT_REV:0:8}"
printf '  - 本机目标提交: %s (版本 %s / Tag %s / 运行版本 %s)\n' "${GIT_REV:0:8}" "$PKG_VERSION" "$RELEASE_TAG" "$APP_BUILD_VERSION"

printf '  - 单次 SSH 探测主服 (%s) 运行态... ' "$REMOTE_HOST"
REMOTE_PROBE="$(ssh -o BatchMode=yes -o ConnectTimeout=8 "$REMOTE_HOST" '
  app_img="$(sudo docker inspect --format "{{.Image}}" daohua-app 2>/dev/null || true)"
  app_rev=""
  yuo_rev=""
  priv_rev=""
  if [[ -n "$app_img" ]]; then
    app_rev="$(sudo docker image inspect "$app_img" --format "{{index .Config.Labels \"org.opencontainers.image.revision\"}}" 2>/dev/null || true)"
    yuo_rev="$(sudo docker image inspect "$app_img" --format "{{index .Config.Labels \"io.daohua.yuocore-revision\"}}" 2>/dev/null || true)"
    priv_rev="$(sudo docker image inspect "$app_img" --format "{{index .Config.Labels \"io.daohua.private-revision\"}}" 2>/dev/null || true)"
  fi
  db_ver="$(sudo docker exec daohua-db psql -XAt -U daohua -d daohua -c "SELECT coalesce(max(version),0) FROM platform.schema_version" 2>/dev/null || true)"
  sec_range="$(sudo docker exec daohua-db psql -XAt -U daohua -d daohua -c "SELECT coalesce(min(schema_version),0) || '\'','\'' || coalesce(max(schema_version),0) FROM game.player_state_heads" 2>/dev/null || true)"
  hot_ready="0"
  if sudo docker exec daohua-app test -d /app/host-static 2>/dev/null; then hot_ready="1"; fi
  printf "app_rev=%s\nyuo_rev=%s\npriv_rev=%s\ndb_ver=%s\nsec_range=%s\nhot_ready=%s\n" "$app_rev" "$yuo_rev" "$priv_rev" "$db_ver" "$sec_range" "$hot_ready"
' | tr -d '\r')" || {
  printf '失败！无法免密连接主服 %s\n' "$REMOTE_HOST" >&2
  exit 1
}
printf '就绪\n'

REMOTE_APP_REV=""
REMOTE_YUO_REV=""
REMOTE_PRIV_REV=""
REMOTE_DB_SCHEMA=""
REMOTE_SEC_MIN=""
REMOTE_SEC_MAX=""
REMOTE_HOT_READY="0"
while IFS='=' read -r k v; do
  case "$k" in
    app_rev) REMOTE_APP_REV="$v" ;;
    yuo_rev) REMOTE_YUO_REV="$v" ;;
    priv_rev) REMOTE_PRIV_REV="$v" ;;
    db_ver) REMOTE_DB_SCHEMA="$v" ;;
    sec_range)
      REMOTE_SEC_MIN="${v%%,*}"
      REMOTE_SEC_MAX="${v##*,}"
      ;;
    hot_ready) REMOTE_HOT_READY="$v" ;;
  esac
done <<< "$REMOTE_PROBE"

printf '  - 线上运行基线: app=%s db=v%s section=v%s..%s hotMount=%s\n\n' \
  "${REMOTE_APP_REV:0:8}" "${REMOTE_DB_SCHEMA:-?}" "${REMOTE_SEC_MIN:-?}" "${REMOTE_SEC_MAX:-?}" "$REMOTE_HOT_READY"

CLASSIFY_ARGS=(
  "--head" "$GIT_REV"
  "--mode" "$MODE"
  "--hot-mount-ready" "$REMOTE_HOT_READY"
)
[[ -n "$REMOTE_APP_REV" ]] && CLASSIFY_ARGS+=("--base" "$REMOTE_APP_REV")
[[ -n "$REMOTE_YUO_REV" ]] && CLASSIFY_ARGS+=("--base-yuo" "$REMOTE_YUO_REV")
[[ -n "$REMOTE_PRIV_REV" ]] && CLASSIFY_ARGS+=("--base-private" "$REMOTE_PRIV_REV")
[[ "$REMOTE_DB_SCHEMA" =~ ^[0-9]+$ ]] && CLASSIFY_ARGS+=("--remote-db-schema" "$REMOTE_DB_SCHEMA")
[[ "$REMOTE_SEC_MIN" =~ ^[0-9]+$ ]] && CLASSIFY_ARGS+=("--remote-section-min" "$REMOTE_SEC_MIN")
[[ "$REMOTE_SEC_MAX" =~ ^[0-9]+$ ]] && CLASSIFY_ARGS+=("--remote-section-max" "$REMOTE_SEC_MAX")

node "$ROOT_DIR/scripts/classify-release-scope.mjs" "${CLASSIFY_ARGS[@]}" --format human
printf '\n'
eval "$(node "$ROOT_DIR/scripts/classify-release-scope.mjs" "${CLASSIFY_ARGS[@]}" --format shell)"

# 合成最终生效开关（显式 CLI 覆盖 > 分类器自动推导）
if [[ -n "$EXPLICIT_SKIP_ODIN" ]]; then
  SKIP_ODIN="$EXPLICIT_SKIP_ODIN"
else
  SKIP_ODIN=$(( 1 - PLAN_NEED_ODIN ))
fi

if [[ -n "$EXPLICIT_SKIP_HD_PACK" ]]; then
  SKIP_HD_PACK="$EXPLICIT_SKIP_HD_PACK"
else
  SKIP_HD_PACK=$(( 1 - PLAN_NEED_HD_PACK ))
fi

if [[ -n "$EXPLICIT_SKIP_CADDY" ]]; then
  SKIP_CADDY="$EXPLICIT_SKIP_CADDY"
else
  SKIP_CADDY=$(( 1 - PLAN_NEED_CADDY ))
fi

if [[ -n "$EXPLICIT_SMOKE_LEVEL" ]]; then
  EFFECTIVE_SMOKE_LEVEL="$EXPLICIT_SMOKE_LEVEL"
else
  EFFECTIVE_SMOKE_LEVEL="$PLAN_SMOKE_LEVEL"
fi

if [[ -n "$EXPLICIT_SKIP_BACKUP_GATE" ]]; then
  SKIP_BACKUP_GATE="$EXPLICIT_SKIP_BACKUP_GATE"
elif [[ "$REFRESH_BASE_BACKUP" == "1" || "$VERIFY_BASE" == "1" ]]; then
  SKIP_BACKUP_GATE=0
else
  SKIP_BACKUP_GATE=$(( 1 - PLAN_NEED_BACKUP ))
fi

# 分级完成后先校验登录烟测输入，不能等到备份、镜像推送或停写后才发现缺项。
if [[ "$PLAN_DEPLOY_STRATEGY" == "container" && "$EFFECTIVE_SMOKE_LEVEL" =~ ^(1|full|public)$ ]]; then
  if [[ ! "${SMOKE_MODULE_DECLARATION:-}" =~ [^[:space:]] ]]; then
    printf '错误: 完整镜像登录烟测 (%s) 必须提供 SMOKE_MODULE_DECLARATION。\n' "$EFFECTIVE_SMOKE_LEVEL" >&2
    exit 1
  fi
  if [[ -z "${SMOKE_COOKIE:-}" && -z "${SMOKE_SESSION_TOKEN:-}" ]]; then
    if [[ -z "${SMOKE_PASSWORD:-}" ]]; then
      printf '错误: 登录级烟测 (%s) 必须设置 SMOKE_PASSWORD（可在 .env.release.local 配置），或显式指定 --smoke-level light。\n' "$EFFECTIVE_SMOKE_LEVEL" >&2
      exit 1
    fi
    if [[ "${SMOKE_PASSWORD}" =~ ^(DaohuaSmoke#|change-me|replace-me|password|secret|verify-) ]]; then
      printf '错误: SMOKE_PASSWORD 仍使用已废弃口令或占位符，请轮换后再发布。\n' >&2
      exit 1
    fi
  fi
fi

if [[ "$PLAN_DEPLOY_STRATEGY" == "container" ]]; then
  command -v docker >/dev/null 2>&1 || { printf '错误: 容器发布缺少 docker 命令。\n' >&2; exit 1; }
  docker info >/dev/null 2>&1 || { printf '错误: Docker 守护进程未启动。\n' >&2; exit 1; }
fi

if [[ "$SKIP_ODIN" != "1" ]]; then
  printf '  - 探测 odin SSH (%s)... ' "$ODIN_HOST"
  if ssh -o BatchMode=yes -o ConnectTimeout=8 "$ODIN_HOST" 'true' >/dev/null 2>&1; then
    printf '就绪\n'
  else
    printf '失败！无法免密连接 %s（如需仅更新主服请显式传入 --skip-odin）。\n' "$ODIN_HOST" >&2
    exit 1
  fi
fi

# ------------------------------------------------------------------------------
# 阶段 0.5: 按档位执行自适应本地门禁
# ------------------------------------------------------------------------------
VERIFY_RAN_FRONTEND_BUILD=0
if [[ "$RUN_VERIFY" == "1" ]]; then
  printf '\n==> [阶段 0.5] 执行当前档位本地门禁: %s\n' "$PLAN_VERIFY_CMD"
  export VITE_APP_VERSION="$APP_BUILD_VERSION"
  eval "$PLAN_VERIFY_CMD"
  if [[ "$PLAN_VERIFY_CMD" != *"--backend"* ]]; then
    VERIFY_RAN_FRONTEND_BUILD=1
  fi
else
  printf '\n==> [阶段 0.5] 已显式指定 --skip-verify，跳过脚本内本地门禁。\n'
fi

# ==============================================================================
# 快速分支: L0 纯前端零停机静态热更（不建镜像、不停容器、不断 WebSocket）
# ==============================================================================
if [[ "$PLAN_DEPLOY_STRATEGY" == "web-hot" ]]; then
  printf '\n==> [L0 极速通道] 启动宿主机静态热更直推...\n'
  HOT_ARGS=("--host" "$REMOTE_HOST" "--release-tag" "$RELEASE_TAG" "--app-version" "$APP_BUILD_VERSION")
  if [[ "$VERIFY_RAN_FRONTEND_BUILD" == "1" ]]; then
    HOT_ARGS+=("--reuse-dist")
  fi
  bash "$ROOT_DIR/scripts/deploy-web-hot.sh" "${HOT_ARGS[@]}"

  if [[ "$SKIP_HD_PACK" != "1" ]]; then
    hd_pack="$RELEASE_TMP/hd-pack"
    node "$ROOT_DIR/scripts/gen-hd-pack.mjs" "$hd_pack" >/dev/null
    [[ -s "$hd_pack/asset-manifest.json" ]] || { printf '未生成本轮 HD 画质包。\n' >&2; exit 1; }
    printf '\n==> 同步上传本轮变更的 HD 画质资源包...\n'
    SSH_HOST="$REMOTE_HOST" bash "$ROOT_DIR/scripts/upload-hd-pack.sh" "$hd_pack"
  fi

  if [[ "$WITH_APK" == "1" ]]; then
    printf '\n==> 独占构建 Android 完全版安装包...\n'
    apk="$ROOT_DIR/artifacts/daohua.apk"
    apk_marker="$RELEASE_TMP/apk-start"
    touch "$apk_marker"
    bash "$ROOT_DIR/scripts/build-apk.sh" --require-full --tag "$RELEASE_TAG"
    [[ -s "$apk" && "$apk" -nt "$apk_marker" ]] || { printf 'APK 构建未生成本轮新产物。\n' >&2; exit 1; }
    if [[ "$SKIP_APK_UPLOAD" != "1" ]]; then
      bash "$ROOT_DIR/scripts/upload-release-apk.sh" --file "$apk" --tag "$RELEASE_TAG"
    fi
  fi

  printf '\n======================================================\n'
  printf '   L0 纯前端零停机静态热更完成 (Commit: %s)\n' "${GIT_REV:0:8}"
  printf '======================================================\n'
  printf '  • 发布档位     : %s\n' "$PLAN_TIER_LABEL"
  printf '  • 版本标签     : %s\n' "$RELEASE_TAG"
  printf '  • 容器/WS 状态 : 零停机（未重启容器、未中断玩家连接）\n'
  printf '  • HD 画质包    : %s\n' "$([[ "$SKIP_HD_PACK" == "1" ]] && echo '无变更自动跳过' || echo '已同步更新')"
  printf '  • 一键回滚命令 : bash scripts/deploy-web-hot.sh --host %s --rollback\n' "$REMOTE_HOST"
  printf '======================================================\n\n'
  exit 0
fi

# ==============================================================================
# 容器分支 (L1 / L2 / L3): 备份裁剪 -> 并发构建推送与 odin -> 受控换代 -> 核验
# ==============================================================================
if [[ "$SKIP_BACKUP_GATE" != "1" ]]; then
  printf '\n==> [阶段 1/4] 执行发布前远端数据库备份门禁...\n'
  EXPECTED_DB_SCHEMA="$(git show "$GIT_REV:src/Server/Clean/PostgresSchema.cs" | grep -E 'public const int Version =' | grep -oE '[0-9]+' | head -n1)"
  if [[ "$REFRESH_BASE_BACKUP" == "1" || ( -n "$EXPECTED_DB_SCHEMA" && -n "$REMOTE_DB_SCHEMA" && "$REMOTE_DB_SCHEMA" != "$EXPECTED_DB_SCHEMA" ) ]]; then
    VERIFY_BASE=1
  fi

  gate_command="$(cat <<'REMOTE_GATE'
set -Eeuo pipefail
gate="$(mktemp -d /tmp/daohua-release-gate.XXXXXX)"
trap "rm -rf -- \"$gate\"" EXIT
trap "exit 129" HUP
trap "exit 130" INT
trap "exit 143" TERM
tar --no-same-owner -xf - -C "$gate" deploy/backup.sh deploy/base-backup.sh deploy/backup-access.sh deploy/backup-checks.sh deploy/verify-backup.sh
if [[ "$1" == 0 ]]; then bash "$gate/deploy/backup.sh"; fi
if [[ "$2" == 1 ]]; then bash "$gate/deploy/base-backup.sh"; fi
VERIFY_BASE_BACKUP="$3" bash "$gate/deploy/verify-backup.sh"
REMOTE_GATE
  )"
  if ! git archive "$GIT_REV" -- deploy/backup.sh deploy/base-backup.sh deploy/backup-access.sh deploy/backup-checks.sh deploy/verify-backup.sh |
      ssh -T -o BatchMode=yes "$REMOTE_HOST" "sudo -n bash -c '$gate_command' bash '$SKIP_BACKUP' '$REFRESH_BASE_BACKUP' '$VERIFY_BASE'"; then
    printf '备份门禁失败：未推送镜像、未预传或部署。首次引入若缺新鲜物理基线，请先核对磁盘及 WAL 保留预算，再显式使用 --refresh-base-backup。\n' >&2
    exit 1
  fi
  printf '  ✔ 本次发布提交的备份门禁通过。\n'
else
  printf '\n==> [阶段 1/4] 跳过发版前全库备份（当前档位 %s 且无数据库/存档版本变更，由整点定时备份保障）。\n' "$PLAN_TIER"
fi

printf '==> 并发启动镜像构建推送%s...\n' "$([[ "$SKIP_ODIN" != "1" ]] && echo '与 Odin 交叉编译' || echo '（本次未触及 ComputeNode 闭包，自动跳过 Odin）')"

# 流 A: Docker 镜像构建并推送
STREAM_A_LOG="$RELEASE_TMP/stream_a_docker.log"
(
  set -Eeuo pipefail
  printf '[流 A] 开始构建与并发推送 CCR 镜像 (版本: %s)...\n' "$RELEASE_TAG"
  BUILD_ARGS=("--push" "--release-tag" "$RELEASE_TAG")
  if [[ "$PUSH_EXISTING" == "1" ]]; then
    BUILD_ARGS=("--push-existing" "--release-tag" "$RELEASE_TAG")
  elif [[ "$PLAN_DOCKER_NO_PULL" == "1" ]]; then
    BUILD_ARGS+=("--no-pull")
  fi
  SSH_HOST="$REMOTE_HOST" CCR_BASE_REVISION="$REMOTE_APP_REV" bash "$ROOT_DIR/scripts/docker-build-prod.sh" "${BUILD_ARGS[@]}" > "$STREAM_A_LOG" 2>&1
) &
PID_STREAM_A=$!
pids+=("$PID_STREAM_A")

# 流 C: odin 掌机 linux-arm64 交叉编译与预传（仅在闭包有改动或显式要求时执行）
STREAM_C_LOG="$RELEASE_TMP/stream_c_odin.log"
if [[ "$SKIP_ODIN" != "1" ]]; then
  (
    set -Eeuo pipefail
    printf '[流 C] 本地交叉编译 ComputeNode (linux-arm64) 并预传至 odin...\n'
    ODIN_PUBLISH_DIR="$RELEASE_TMP/daohua-compute-odin"
    ODIN_SOURCE="$RELEASE_TMP/odin-source"
    mkdir -p "$ODIN_SOURCE/vendor/YuoCore"
    # 掌机只编译冷算节点及其领域依赖，不解包前端、母图、服务端和测试。
    git archive "$GIT_REV" -- Directory.Build.props global.json config/game-data src/ComputeNode src/Domain src/Ecs |
      tar -x -C "$ODIN_SOURCE"
    git -C "$ROOT_DIR/vendor/YuoCore" archive "$RELEASE_YUO_REVISION" -- src README.md NuGet.config |
      tar -x -C "$ODIN_SOURCE/vendor/YuoCore"
    ODIN_OUT="$ODIN_PUBLISH_DIR"
    if command -v cygpath >/dev/null 2>&1; then
      ODIN_OUT="$(cygpath -w "$ODIN_PUBLISH_DIR")"
    fi
    dotnet publish "$ODIN_SOURCE/src/ComputeNode" -c Release -r linux-arm64 --self-contained -o "$ODIN_OUT" --nologo \
      -p:ContinuousIntegrationBuild=true -p:DaoHuaObservability=false -p:IncludeSourceRevisionInInformationalVersion=false -p:InformationalVersion="${APP_BUILD_VERSION}" > "$STREAM_C_LOG" 2>&1
    ssh -o BatchMode=yes "$ODIN_HOST" 'rm -rf /root/daohua-compute.new && mkdir -p /root/daohua-compute.new' >> "$STREAM_C_LOG" 2>&1
    tar -czf - -C "$ODIN_PUBLISH_DIR" . | ssh -o BatchMode=yes "$ODIN_HOST" 'tar -xzf - -C /root/daohua-compute.new/' >> "$STREAM_C_LOG" 2>&1
  ) &
  PID_STREAM_C=$!
  pids+=("$PID_STREAM_C")
else
  PID_STREAM_C=""
fi

wait "$PID_STREAM_A" || {
  printf '\n错误: [流 A] Docker 镜像构建或推送失败！日志摘要:\n' >&2
  tail -n 35 "$STREAM_A_LOG" >&2
  exit 1
}
printf '  ✔ [流 A] 镜像构建与推送完成。\n'

if [[ -n "$PID_STREAM_C" ]]; then
  wait "$PID_STREAM_C" || {
    printf '\n错误: [流 C] odin 交叉编译或预上传失败！日志摘要:\n' >&2
    tail -n 35 "$STREAM_C_LOG" >&2
    exit 1
  }
  printf '  ✔ [流 C] odin arm64 预传完成。\n'
fi

# ------------------------------------------------------------------------------
# 阶段 2: 提取镜像 Digest
# ------------------------------------------------------------------------------
printf '\n==> [阶段 2/4] 解析不可变 sha256 镜像引用...\n'

source "$ROOT_DIR/scripts/ccr-slots.sh"
PREFIX="${IMAGE_PREFIX:-${TENCENT_IMAGE_PREFIX:-ccr.ccs.tencentyun.com/yuohira}}"
APP_IMAGE_REF="$(ccr_verified_ref "${PREFIX%/}/${IMAGE_NAME:-daohua}")"
COMPUTE_IMAGE_REF="$(ccr_verified_ref "${PREFIX%/}/${COMPUTE_IMAGE_NAME:-daohua-compute}")"

printf '  - Server Image : %s\n' "$APP_IMAGE_REF"
printf '  - Compute Image: %s\n' "$COMPUTE_IMAGE_REF"

# ------------------------------------------------------------------------------
# 阶段 3: 主服受控部署与按需 odin 热切换
# ------------------------------------------------------------------------------
printf '\n==> [阶段 3/4] 部署主服 (smoke=%s, caddy=%s)...\n' \
  "$EFFECTIVE_SMOKE_LEVEL" "$([[ "$SKIP_CADDY" == "1" ]] && echo '跳过' || echo '同步')"

SMOKE_ACC="${SMOKE_ACCOUNT:-smoke_ci_verifier}"
SMOKE_PW="${SMOKE_PASSWORD:-}"

DEPLOY_FLAGS=(
  "--host" "$REMOTE_HOST"
  "--image" "$APP_IMAGE_REF"
  "--compute-image" "$COMPUTE_IMAGE_REF"
  "--smoke-level" "$EFFECTIVE_SMOKE_LEVEL"
)
if [[ "$SKIP_CADDY" == "1" ]]; then
  DEPLOY_FLAGS+=("--skip-caddy")
fi

release_sources "$ROOT_DIR"
[[ "$main_revision" == "$GIT_REV" && "$yuo_revision" == "$RELEASE_YUO_REVISION" && "$private_revision" == "$RELEASE_PRIVATE_REVISION" ]] || {
  printf '发布输入已变化，拒绝部署。\n' >&2
  exit 1
}
export SMOKE_ACCOUNT="$SMOKE_ACC"
export SMOKE_PASSWORD="$SMOKE_PW"
export SMOKE_REGISTER=1

bash "$ROOT_DIR/scripts/deploy-prod.sh" "${DEPLOY_FLAGS[@]}"

OLD_ODIN_PID=""
if [[ "$SKIP_ODIN" != "1" ]]; then
  printf '  - 原子切换 odin 目录并重启服务...\n'
  OLD_ODIN_PID="$(ssh -n -o BatchMode=yes "$ODIN_HOST" "(pgrep -x DaoHua.ComputeNode 2>/dev/null || pgrep -x DaoHua.ComputeN 2>/dev/null || true) | head -n1" 2>/dev/null || true)"
  ssh -n -o BatchMode=yes "$ODIN_HOST" '
    set -Eeuo pipefail
    rm -rf /root/daohua-compute.old
    [[ -d /root/daohua-compute ]] && mv /root/daohua-compute /root/daohua-compute.old
    mv /root/daohua-compute.new /root/daohua-compute
    chmod +x /root/daohua-compute/DaoHua.ComputeNode
    pkill -x DaoHua.ComputeNode 2>/dev/null || pkill -x DaoHua.ComputeN 2>/dev/null || true
  '
fi

# ------------------------------------------------------------------------------
# 阶段 3.5: Android 安装包编译与发布（显式 --with-apk 才执行）
# ------------------------------------------------------------------------------
RELEASE_DOWNLOAD_URL=""
if [[ "$WITH_APK" == "1" ]]; then
  printf '\n==> [阶段 3.5] 独占构建 Android 完全版安装包并发布到 GitHub Releases...\n'
  APK_ARGS=("--require-full" "--tag" "$RELEASE_TAG")
  apk="$ROOT_DIR/artifacts/daohua.apk"
  apk_marker="$RELEASE_TMP/apk-start"
  touch "$apk_marker"
  bash "$ROOT_DIR/scripts/build-apk.sh" "${APK_ARGS[@]}"
  [[ -s "$apk" && "$apk" -nt "$apk_marker" ]] || { printf 'APK 构建未生成本轮新产物。\n' >&2; exit 1; }
  APK_BUILT=1
  if [[ "$SKIP_APK_UPLOAD" != "1" ]]; then
    bash "$ROOT_DIR/scripts/upload-release-apk.sh" --file "$apk" --tag "$RELEASE_TAG"
    RELEASE_DOWNLOAD_URL="https://github.com/fruktoguo/daohua/releases/download/${RELEASE_TAG}/daohua.apk"
  fi
fi

# ------------------------------------------------------------------------------
# 阶段 3.6: HD 画质资源包按需上传主服（仅图像/图标变更或强制指定时执行）
# ------------------------------------------------------------------------------
if [[ "$SKIP_HD_PACK" != "1" ]]; then
  hd_pack="$RELEASE_TMP/hd-pack"
  node "$ROOT_DIR/scripts/gen-hd-pack.mjs" "$hd_pack" >/dev/null
  [[ -s "$hd_pack/asset-manifest.json" ]] || { printf '未生成本轮 HD 画质包。\n' >&2; exit 1; }
  printf '\n==> [阶段 3.6] 上传本轮变更的 HD 画质资源包...\n'
  SSH_HOST="$REMOTE_HOST" bash "$ROOT_DIR/scripts/upload-hd-pack.sh" "$hd_pack"
else
  printf '\n==> [阶段 3.6] 跳过 HD 画质包生成上传（本轮无图像/图标变更）。\n'
fi

# ------------------------------------------------------------------------------
# 阶段 4: 状态核验与汇总
# ------------------------------------------------------------------------------
printf '\n==> [阶段 4/4] 状态核验与发布汇总...\n'

if [[ "$SKIP_ODIN" != "1" ]]; then
  MAIN_FP="$(curl -s -m 5 https://daohua.yuohira.com/api/v1/meta | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{try{console.log(JSON.parse(s).gameDataFingerprint||'')}catch{}})" 2>/dev/null || true)"
  ODIN_STATUS='{"status":"offline"}'
  NEW_ODIN_PID=""
  ODIN_READY=0
  for _ in {1..30}; do
    NEW_ODIN_PID="$(ssh -n -o BatchMode=yes "$ODIN_HOST" "(pgrep -x DaoHua.ComputeNode 2>/dev/null || pgrep -x DaoHua.ComputeN 2>/dev/null || true) | head -n1" 2>/dev/null || true)"
    ODIN_STATUS="$(ssh -n -o BatchMode=yes "$ODIN_HOST" 'curl -s -m 2 http://127.0.0.1:8090/healthz' 2>/dev/null || printf '{"status":"offline"}')"
    if [[ -n "$NEW_ODIN_PID" && ( -z "$OLD_ODIN_PID" || "$NEW_ODIN_PID" != "$OLD_ODIN_PID" ) ]] \
       && [[ "$ODIN_STATUS" == *'"status":"ok"'* && "$ODIN_STATUS" == *"\"version\":\"${APP_BUILD_VERSION}\""* && "$ODIN_STATUS" == *'"upstreamConnected":true'* ]]; then
      ODIN_READY=1
      break
    fi
    sleep 2
  done
  printf '  - odin PID=%s (旧 %s) 状态: %s\n' "${NEW_ODIN_PID:-无}" "${OLD_ODIN_PID:-无}" "$ODIN_STATUS"
  if [[ "$ODIN_READY" != "1" ]]; then
    printf '错误: odin 未在 60 秒内完成重启并接入主服目标版本 %s！\n' "$APP_BUILD_VERSION" >&2
    exit 1
  fi
  if [[ -n "$MAIN_FP" && "$ODIN_STATUS" != *"\"gameDataFingerprint\":\"${MAIN_FP}\""* ]]; then
    printf '错误: odin 配表指纹与主服不一致 (主服=%s)！\n' "$MAIN_FP" >&2
    exit 1
  fi
fi

printf '\n======================================================\n'
printf '        正式服发布完成 (Commit: %s)\n' "${GIT_REV:0:8}"
printf '======================================================\n'
printf '  • 发布档位     : %s\n' "$PLAN_TIER_LABEL"
printf '  • 主服版本标签 : %s\n' "$RELEASE_TAG"
printf '  • Server 镜像  : %s\n' "$APP_IMAGE_REF"
printf '  • Compute 镜像 : %s\n' "$COMPUTE_IMAGE_REF"
printf '  • Odin 节点    : %s\n' "$([[ "$SKIP_ODIN" == "1" ]] && echo '闭包未变自动跳过（保持既有连接）' || echo "已同步更新 (PID=${NEW_ODIN_PID})")"
printf '  • HD 画质包    : %s\n' "$([[ "$SKIP_HD_PACK" == "1" ]] && echo '无图像变更自动跳过' || echo '已同步更新')"
printf '  • 烟测等级     : %s\n' "$EFFECTIVE_SMOKE_LEVEL"
if [[ "$APK_BUILT" == "1" && -f "$ROOT_DIR/artifacts/daohua.apk" ]]; then
  APK_SIZE="$(ls -lh "$ROOT_DIR/artifacts/daohua.apk" | awk '{print $5}')"
  printf '  • 安卓安装包   : artifacts/daohua.apk (%s, 完全版)\n' "$APK_SIZE"
  if [[ -n "$RELEASE_DOWNLOAD_URL" ]]; then
    printf '  • Release 直链 : %s\n' "$RELEASE_DOWNLOAD_URL"
  fi
fi
printf '======================================================\n\n'

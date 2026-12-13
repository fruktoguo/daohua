#!/usr/bin/env bash
# ==============================================================================
# 脚本名称: deploy-web-hot.sh
# 主要职责: L0 纯前端静态产物零停机热更（/opt/daohua/static/web 原子软链切换）
#
# 机制:
#   生产容器 daohua-app 只读挂载 /opt/daohua/static -> /app/host-static，
#   HotWebRootFileProvider 在 /app/host-static/web/index.html 存在时优先直出热更产物。
#   本脚本校验干净 Git 输入后构建（或复用同轮已构建）frontend/dist，流式上传至
#   /opt/daohua/static/web.releases/<release>/ 并通过 ln -sfn + mv -Tf 原子切换软链，
#   全程无需构建 Docker 镜像、无需重启容器、不断在线玩家 WebSocket 连接。
#
# 用法:
#   scripts/deploy-web-hot.sh [选项]
#
# 选项:
#   --host HOST          主服 SSH 别名（默认 yuohira）
#   --release-tag TAG    发布标签（默认从 version.json 读取 v<X.Y.Z>）
#   --app-version VER    前端与热更元数据版本标识（默认 <RELEASE_TAG>+<sha8>）
#   --public-url URL     公网验收地址（默认 https://daohua.yuohira.com）
#   --reuse-dist         复用本轮刚构建好的 frontend/dist（由 release-prod.sh 门禁后传入）
#   --rollback           一键移除热更软链，回退至当前运行容器镜像内置的 wwwroot
#   -h, --help           显示帮助
# ==============================================================================

set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REMOTE_HOST="${SSH_HOST:-yuohira}"
RELEASE_TAG=""
APP_VERSION=""
PUBLIC_URL="${PUBLIC_URL:-https://daohua.yuohira.com}"
REUSE_DIST=0
ROLLBACK=0

usage() {
  printf '%s\n' \
    '用法：scripts/deploy-web-hot.sh [选项]' \
    '' \
    '选项：' \
    '  --host HOST          主服 SSH 别名（默认 yuohira）' \
    '  --release-tag TAG    指定版本标签（默认读取 version.json）' \
    '  --app-version VER    指定运行期构建版本串（默认 <RELEASE_TAG>+<sha8>）' \
    '  --public-url URL     公网验收根地址（默认 https://daohua.yuohira.com，设为空跳过公网校验）' \
    '  --reuse-dist         复用本轮刚生成的 frontend/dist，不重复执行 vite build' \
    '  --rollback           移除远端 /opt/daohua/static/web 软链，即刻回退至容器内置 wwwroot' \
    '  -h, --help           显示帮助'
}

while (($# > 0)); do
  case "$1" in
    --host) REMOTE_HOST="${2:?--host 缺少值}"; shift 2 ;;
    --release-tag) RELEASE_TAG="${2:?--release-tag 缺少值}"; shift 2 ;;
    --app-version) APP_VERSION="${2:?--app-version 缺少值}"; shift 2 ;;
    --public-url) PUBLIC_URL="${2:-}"; shift 2 ;;
    --reuse-dist) REUSE_DIST=1; shift ;;
    --rollback) ROLLBACK=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) printf '未知参数: %s\n' "$1" >&2; usage >&2; exit 2 ;;
  esac
done

if [[ ! "$REMOTE_HOST" =~ ^[A-Za-z0-9_][A-Za-z0-9._-]*$ ]]; then
  printf 'SSH 主机别名非法: %s\n' "$REMOTE_HOST" >&2
  exit 2
fi

for cmd in git node ssh tar curl date; do
  command -v "$cmd" >/dev/null 2>&1 || { printf '错误: 缺少必要命令 %s\n' "$cmd" >&2; exit 1; }
done

cd "$ROOT_DIR"

if [[ "$ROLLBACK" == "1" ]]; then
  printf '==> 回滚远端前端静态热更覆盖层 (%s)...\n' "$REMOTE_HOST"
  ssh -o BatchMode=yes "$REMOTE_HOST" 'sudo rm -f /opt/daohua/static/web /opt/daohua/static/web.tmp'
  printf '✔ 已移除 /opt/daohua/static/web，线上已即时恢复为容器镜像内置 wwwroot。\n'
  exit 0
fi

# 1. 锁定干净的三仓 Git 提交溯源（拒绝未提交改动外溢到生产）
source "$ROOT_DIR/deploy/release-source.sh"
release_sources "$ROOT_DIR" 0

if [[ -z "$RELEASE_TAG" ]]; then
  PKG_VERSION="$(git show "${main_revision}:version.json" | node -p 'JSON.parse(require("fs").readFileSync(0,"utf8")).version')"
  RELEASE_TAG="v${PKG_VERSION}"
fi
SHORT_REV="${main_revision:0:8}"
if [[ -z "$APP_VERSION" ]]; then
  if [[ "$RELEASE_TAG" == *"+"* ]]; then
    APP_VERSION="$RELEASE_TAG"
  else
    APP_VERSION="${RELEASE_TAG}+${SHORT_REV}"
  fi
fi
[[ "$RELEASE_TAG" =~ ^[A-Za-z0-9_][A-Za-z0-9_.+-]{0,127}$ ]] || {
  printf '非法发布标签: %s\n' "$RELEASE_TAG" >&2
  exit 2
}
[[ "$APP_VERSION" =~ ^[A-Za-z0-9_][A-Za-z0-9_.+-]{0,127}$ ]] || {
  printf '非法运行期版本串: %s\n' "$APP_VERSION" >&2
  exit 2
}

# 2. 确认远端容器已具备 /app/host-static 只读挂载底座
printf '==> 检查远端 %s 容器静态热更挂载底座...\n' "$REMOTE_HOST"
if ! ssh -o BatchMode=yes "$REMOTE_HOST" 'sudo docker exec daohua-app test -d /app/host-static'; then
  printf '错误: 远端 daohua-app 尚未挂载 /app/host-static（或容器未运行）。请先执行一次 --mode quick 容器发布激活底座。\n' >&2
  exit 1
fi

# 3. 构建前端生产包（若上层门禁刚以同一 APP_VERSION 构建完成，可直接复用免二次打包）
if [[ "$REUSE_DIST" != "1" ]]; then
  printf '==> 本地极速构建前端生产包 (VITE_APP_VERSION=%s)...\n' "$APP_VERSION"
  if [[ -f "$ROOT_DIR/../DaoHua-Private/frontend/cdn/manifest.json" ]]; then
    node "$ROOT_DIR/scripts/sync-cdn-assets.mjs" --check
  fi
  node scripts/sync-private-modules.mjs
  if [[ -e frontend/src/private-impl/index.ts ]]; then
    (cd frontend && npx --no-install tsc -p tsconfig.private-impl.json --noEmit)
  fi
  VITE_APP_VERSION="$APP_VERSION" npm --prefix frontend run build
fi

DIST_DIR="$ROOT_DIR/frontend/dist"
[[ -s "$DIST_DIR/index.html" && -s "$DIST_DIR/asset-manifest.json" ]] || {
  printf '错误: 前端构建产物缺失 index.html 或 asset-manifest.json。\n' >&2
  exit 1
}
grep -rq "DaohuaVFX" "$DIST_DIR/assets/" || {
  printf '错误: 前端构建产物缺少战斗特效包 DaohuaVFX。\n' >&2
  exit 1
}

# 硬门禁：校验本地构建的离线模拟器配表指纹与线上主服运行中的配表指纹完全一致（防跨平台行尾符或错配版本导致战斗模拟器拒绝启动）
SIM_CATALOG_FILE="$ROOT_DIR/frontend/src/game/simulator/data/simulatorCatalog.json"
if [[ -s "$SIM_CATALOG_FILE" && -n "$PUBLIC_URL" ]]; then
  LOCAL_FP="$(node -e "process.stdout.write(JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')).fingerprint || '')" "$SIM_CATALOG_FILE")"
  REMOTE_FP="$(curl -fsSD - -o /dev/null --max-time 8 "${PUBLIC_URL%/}/api/v1/catalog/maps" 2>/dev/null | tr -d '\r' | awk 'BEGIN{IGNORECASE=1} /^x-game-data-fingerprint:/ {print $2; exit}' || true)"
  if [[ -n "$REMOTE_FP" && -n "$LOCAL_FP" && "$LOCAL_FP" != "$REMOTE_FP" ]]; then
    printf '错误: 前端离线模拟器配表指纹 (%s) 与线上服务端配表指纹 (%s) 不一致，已中止热更！\n' "$LOCAL_FP" "$REMOTE_FP" >&2
    exit 1
  fi
  printf '==> 配表指纹对账通过: local=%s remote=%s\n' "${LOCAL_FP:-unknown}" "${REMOTE_FP:-skipped}"
fi

# 提取主入口 JS 分块路径用于切换后公网实锤校验
ENTRY_ASSET="$(node -e "
  const html = require('fs').readFileSync(process.argv[1], 'utf8');
  const m = html.match(/\/assets\/[^\"'<>\\s]+\.js/);
  process.stdout.write(m ? m[0] : '');
" "$DIST_DIR/index.html")"
[[ -n "$ENTRY_ASSET" ]] || { printf '错误: 无法从 dist/index.html 解析入口 JS 分块路径。\n' >&2; exit 1; }

# 4. 组装临时发布目录并写入内部版本溯源元数据（HotWebRootFileProvider 与 Caddy 均对公网隐藏点文件）
HOT_TMP="$(mktemp -d "${TMPDIR:-/tmp}/daohua-web-hot.XXXXXX")"
trap 'rm -rf -- "$HOT_TMP"' EXIT
cp -R "$DIST_DIR"/. "$HOT_TMP"/
DEPLOYED_AT="$(date -u +'%Y-%m-%dT%H:%M:%SZ')"
node -e '
  const fs = require("fs");
  const [out, mainRevision, yuoRevision, privateRevision, releaseTag, appVersion, deployedAt] = process.argv.slice(1);
  fs.writeFileSync(out, JSON.stringify({ mainRevision, yuoRevision, privateRevision, releaseTag, appVersion, deployedAt }, null, 2) + "\n");
' "$HOT_TMP/.daohua-web-revision" "$main_revision" "$yuo_revision" "$private_revision" "$RELEASE_TAG" "$APP_VERSION" "$DEPLOYED_AT"

RELEASE_NAME="web-$(date -u +%Y%m%d%H%M%S)-${SHORT_REV}"
REMOTE_DIR="/opt/daohua/static/web"

# 5. 流式上传至远端并执行 POSIX 符号链接零停机原子切换
printf '==> 上传静态产物并原子切换 %s:%s -> %s ...\n' "$REMOTE_HOST" "$REMOTE_DIR" "$RELEASE_NAME"
tar -czf - -C "$HOT_TMP" . | ssh -o BatchMode=yes "$REMOTE_HOST" "
  set -Eeuo pipefail
  REMOTE_DIR='$REMOTE_DIR'
  REMOTE_PARENT=\"\$(dirname \"\$REMOTE_DIR\")\"
  STAGE_DIR=\"\${REMOTE_PARENT}/.web-hot.new.\$\$\"
  trap 'sudo rm -rf -- \"\$STAGE_DIR\"' EXIT
  sudo install -d -m 0755 \"\$REMOTE_PARENT\" \"\${REMOTE_PARENT}/web.releases\"
  sudo rm -rf -- \"\$STAGE_DIR\"
  sudo install -d -m 0755 \"\$STAGE_DIR\"
  sudo tar -xzf - -C \"\$STAGE_DIR\"
  sudo test -s \"\${STAGE_DIR}/index.html\" || { printf '远端 staging 缺少 index.html，放弃切换\n' >&2; exit 1; }
  sudo find \"\$STAGE_DIR\" -type d -exec chmod 0755 {} +
  sudo find \"\$STAGE_DIR\" -type f -exec chmod 0644 {} +
  sudo rm -rf -- \"\${REMOTE_PARENT}/web.releases/$RELEASE_NAME\"
  sudo mv -- \"\$STAGE_DIR\" \"\${REMOTE_PARENT}/web.releases/$RELEASE_NAME\"
  if sudo test -d \"\$REMOTE_DIR\" && ! sudo test -L \"\$REMOTE_DIR\"; then
    sudo rm -rf -- \"\$REMOTE_DIR\"
  fi
  sudo ln -sfn 'web.releases/$RELEASE_NAME' \"\${REMOTE_DIR}.tmp\"
  sudo mv -Tf \"\${REMOTE_DIR}.tmp\" \"\$REMOTE_DIR\"
  cd \"\${REMOTE_PARENT}/web.releases\"
  ls -1t | tail -n +4 | while IFS= read -r old; do
    [[ -n \"\$old\" ]] || continue
    sudo rm -rf -- \"\$old\"
  done
"

# 6. 公网实锤验证：首页返回新入口分块且新分块可访问、内部隐藏文件不可访问
if [[ -n "$PUBLIC_URL" ]]; then
  BASE_URL="${PUBLIC_URL%/}"
  printf '==> 校验公网生效状态 (%s, 入口分块 %s)...\n' "$BASE_URL" "$ENTRY_ASSET"
  LIVE_HTML="$(curl --max-time 10 --fail --silent --show-error "${BASE_URL}/")"
  if [[ "$LIVE_HTML" != *"$ENTRY_ASSET"* ]]; then
    printf '错误: 公网首页未包含本轮新入口分块 %s！\n' "$ENTRY_ASSET" >&2
    exit 1
  fi
  curl --max-time 10 --fail --silent --show-error "${BASE_URL}${ENTRY_ASSET}" >/dev/null
  HIDDEN_CODE="$(curl --max-time 5 --silent -o /dev/null -w '%{http_code}' "${BASE_URL}/.daohua-web-revision" || true)"
  if [[ "$HIDDEN_CODE" == "200" ]]; then
    printf '错误: 内部版本标记文件暴露为 HTTP 200，安全检查未通过！\n' >&2
    exit 1
  fi
fi

printf '✔ 前端零停机静态热更上线完成: %s (commit=%s, entry=%s)\n' "$RELEASE_NAME" "$SHORT_REV" "$ENTRY_ASSET"

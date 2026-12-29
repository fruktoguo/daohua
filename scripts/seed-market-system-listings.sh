#!/usr/bin/env bash
# ==============================================================================
# 脚本名称: seed-market-system-listings.sh
# 主要职责: 本地开发库坊市种子——以系统身份为全部可回收物品与装备挂 1 亿份卖单
#   （物品与白板装备按回收底价，+10/+20 计入强化折旧）。
#
# 硬约束（AGENTS.md §3）:
#   1. 仅作用于本地回环库（daohua-local-db），不涉及生产数据；
#   2. 幂等：系统身份与每张卖单按 assetId 确定性生成 UUID/幂等键，重复执行只为缺失品种补挂；
#   3. 落库事实链完整对齐 PostgresMarketRepository.CommitPlacementAsync
#      （订单 + 库存注入/冻结流水 + 冻结记录），成交/撤单/到期路径与正常挂单完全一致。
#
# 生效方式: 坊市盘口是内存投影（MarketRuntime 启动时从 market.orders 重建），
#   落库后需重启后端（dev-hot 守护会自动拉起）即可上架。
# ==============================================================================

set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

SEED_PARTITION_ID="${MARKET_PARTITION_ID:-0}"
# 系统身份固定 UUID：确定性生成保证脚本幂等，勿与真实注册账号冲突（f 前缀保留段）。
SYSTEM_ACCOUNT_ID="${SYSTEM_ACCOUNT_ID:-f0000000-0000-4000-8000-000000000001}"
SYSTEM_PLAYER_ID="${SYSTEM_PLAYER_ID:-f0000000-0000-4000-8000-000000000002}"
DRY_RUN=0
IF_MISSING=0

usage() {
  cat <<'EOF'
用法: scripts/seed-market-system-listings.sh [--dry-run] [--if-missing]

  --dry-run     只打印将要执行的 SQL，不改动数据库。
  --if-missing  仅当本地库缺失活跃系统卖单时补种；若已有活跃卖单或表未初始化则静默跳过（供启动链自愈使用）。
环境变量（默认值对齐本地 compose.yaml）:
  DB_CONTAINER         本地数据库容器名，默认 daohua-local-db
  DB_USER / DB_NAME    数据库角色与库名，默认 daohua / daohua
  MARKET_PARTITION_ID  市场分片序号，默认 0（须与服务端 Market:PartitionId 一致）

说明:
  - 「可回收物品」= config/game-data/items/*.json 中 sellPrice > 0 的非货币物品；
    灵石（currency.*）为货币本身不挂售。
  - 装备 = config/game-data/equipment/*.json 全部件，每件挂 +0/+10/+20 三档变体，
    统一按锻造配方材料成本价（actions/*.json 中产出的配方 inputs 按物品
    sellPrice×数量求和，equipment.* 投入递归展开）；配方缺失的装备跳过并告警。
  - 挂售价：物品与白板装备按回收底价且最低为 2，强化档计入折旧；数量 1 亿份，有效期 3650 天。
  - 幂等：重复执行只为缺失品种补挂；已成交/已撤销的系统订单不会自动重挂。
  - 落库后需重启后端重建坊市盘口。
EOF
}

for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=1 ;;
    --if-missing) IF_MISSING=1 ;;
    -h|--help) usage; exit 0 ;;
    *) printf '未知参数: %s\n\n' "$arg" >&2; usage >&2; exit 2 ;;
  esac
done

uuid_pattern='^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
if [[ ! "$SYSTEM_ACCOUNT_ID" =~ $uuid_pattern || ! "$SYSTEM_PLAYER_ID" =~ $uuid_pattern ]]; then
  printf '错误: 系统账号与角色必须使用完整的 UUID。\n' >&2
  exit 2
fi
if [[ ! "$SEED_PARTITION_ID" =~ ^[0-9]{1,10}$ ]] || (( 10#$SEED_PARTITION_ID > 2147483647 )); then
  printf '错误: 市场分区必须是非负整数。\n' >&2
  exit 2
fi
SYSTEM_PLAYER_ID="${SYSTEM_PLAYER_ID,,}"
source scripts/local-postgres.sh
bind_local_postgres
# 不能把不存在的表放进 SQL 的 CASE 分支。psql 在同一连接中按探测结果执行查询。
PROBE="$(run_psql -At -v "owner=$SYSTEM_PLAYER_ID" -v "partition=$SEED_PARTITION_ID" <<'SQL'
SELECT to_regclass('market.orders') IS NOT NULL AS ready
\gset
\if :ready
  SELECT 'true|' || EXISTS(SELECT 1 FROM market.orders
    WHERE owner_player_id = :'owner' AND partition_id = :'partition' AND side = 'sell'
      AND idempotency_key LIKE 'system-seed:%' AND status IN ('active','partially_filled'))::text;
\else
  SELECT 'false|false';
\endif
SQL
)" || { printf '错误: 查询本地系统卖单失败。\n' >&2; exit 1; }
if [[ "$PROBE" != false\|false && "$PROBE" != true\|false && "$PROBE" != true\|true ]]; then
  printf '错误: 无法确认本地坊市初始化状态。\n' >&2
  exit 1
fi
ORDERS_READY="${PROBE%|*}"
ACTIVE_SEEDS="${PROBE#*|}"
if [[ "$ORDERS_READY" != "true" ]]; then
  if [[ "$IF_MISSING" == "1" ]]; then
    # 启动自愈场景下若表尚未初始化，静默跳过（等服务端由 PostgresSchema.Sql 直建）
    exit 0
  fi
  printf '错误: 本地库尚未初始化（无 market.orders）。请先启动一次服务端，由 PostgresSchema.Sql 直建 schema。\n' >&2
  exit 1
fi

if [[ "$IF_MISSING" == "1" && "$ACTIVE_SEEDS" == "true" ]]; then
  # 已有活跃系统卖单，无需重新补种
  exit 0
fi
if [[ "$IF_MISSING" == "1" ]]; then
  printf '==> [坊市种子] 检测到本地库无活跃系统卖单，开始自动补种系统货架...\n'
fi
SQL_FILE="$(mktemp "${TMPDIR:-/tmp}/daohua-market-seed.XXXXXX.sql")"
trap 'rm -f "$SQL_FILE"' EXIT

SEED_PARTITION_ID="$SEED_PARTITION_ID" \
SYSTEM_ACCOUNT_ID="$SYSTEM_ACCOUNT_ID" \
SYSTEM_PLAYER_ID="$SYSTEM_PLAYER_ID" \
node <<'NODE' > "$SQL_FILE"
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const partitionId = parseInt(process.env.SEED_PARTITION_ID || '0', 10);
const accountId = process.env.SYSTEM_ACCOUNT_ID;
const playerId = process.env.SYSTEM_PLAYER_ID;
const systemLogin = 'system-market@daohua.internal';
const systemDisplayName = '系统坊市';
const listingQuantity = 100000000; // 1 亿份
const listingDays = 3650;          // 有效期 10 年，避免到期自动下架

const uuidNamespace = Buffer.from('daohua:market-system-seed:v1', 'utf8');
function deterministicUuid(name) {
  const digest = crypto.createHash('sha256').update(uuidNamespace).update('|').update(name, 'utf8').digest();
  const bytes = Buffer.from(digest.subarray(0, 16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

// 复刻 PostgresMarketRepository.ComputeMarketRequestHash 的规范化哈希（单行 delta 场景），
// 保证种子流水与运行时流水在幂等冲突校验口径上一致。
function marketRequestHash(assetId, variant, delta) {
  const canonical = `${playerId}\n${playerId}|${assetId}|${variant}|${delta}\n`;
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
}

const dataDir = path.join('config', 'game-data', 'items');
const items = [];
const sellPriceById = new Map();
for (const file of fs.readdirSync(dataDir).sort()) {
  if (!file.endsWith('.json')) continue;
  const list = JSON.parse(fs.readFileSync(path.join(dataDir, file), 'utf8'));
  for (const item of list) {
    const id = String(item.id ?? '');
    if (typeof item.sellPrice === 'number') sellPriceById.set(id, item.sellPrice);
    if (typeof item.sellPrice === 'number' && item.sellPrice > 0 && !id.startsWith('currency.')) {
      items.push({ id, name: String(item.name ?? id), sellPrice: item.sellPrice });
    }
  }
}
items.sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));

if (items.length === 0) {
  console.error('错误: 配表中没有可挂售物品（sellPrice > 0 的非货币物品为空）。');
  process.exit(1);
}

// 装备定价基准 = 锻造材料成本价：扫描全部行动配表，以 yields 产出定位配方；
// inputs 中 item.* 按回收价×数量计、equipment.* 投入递归展开（T2 配方含 T1 装备投入）。
const recipeByProduct = new Map();
const actionsDir = path.join('config', 'game-data', 'actions');
for (const file of fs.readdirSync(actionsDir).sort()) {
  if (!file.endsWith('.json')) continue;
  const list = JSON.parse(fs.readFileSync(path.join(actionsDir, file), 'utf8'));
  for (const action of list) {
    if (action.technique !== 'forging') continue;
    if (!action.inputs || typeof action.inputs !== 'object') continue;
    for (const yieldEntry of action.yields ?? []) {
      if (yieldEntry.kind === 'item' && typeof yieldEntry.id === 'string' && !recipeByProduct.has(yieldEntry.id)) {
        const outputAmount = typeof yieldEntry.amount === 'number' && Number.isFinite(yieldEntry.amount) && yieldEntry.amount > 0
          ? yieldEntry.amount
          : 1;
        recipeByProduct.set(yieldEntry.id, { inputs: action.inputs, outputAmount });
      }
    }
  }
}

const maxRecipeDepth = 4; // 配方链最深 T2→T1 两层，超限视为配表成环直接报错
const equipmentCostCache = new Map();
function equipmentMaterialCost(equipmentId, depth) {
  if (depth > maxRecipeDepth) {
    console.error(`错误: 装备配方递归超过深度上限 ${maxRecipeDepth}（疑似成环）：${equipmentId}`);
    process.exit(1);
  }
  if (equipmentCostCache.has(equipmentId)) return equipmentCostCache.get(equipmentId);
  const recipe = recipeByProduct.get(equipmentId);
  if (!recipe) return null;
  let cost = 0;
  for (const [inputId, quantity] of Object.entries(recipe.inputs)) {
    const amount = Number(quantity);
    if (!Number.isFinite(amount) || amount <= 0) return null;
    if (inputId.startsWith('equipment.')) {
      const nested = equipmentMaterialCost(inputId, depth + 1);
      if (nested === null) return null;
      cost += nested * amount;
    } else {
      const sellPrice = sellPriceById.get(inputId);
      if (typeof sellPrice !== 'number' || sellPrice <= 0) return null;
      cost += sellPrice * amount;
    }
  }
  cost /= recipe.outputAmount;
  equipmentCostCache.set(equipmentId, cost);
  return cost;
}

const equipments = [];
const equipmentDir = path.join('config', 'game-data', 'equipment');
for (const file of fs.readdirSync(equipmentDir).sort()) {
  if (!file.endsWith('.json')) continue;
  const list = JSON.parse(fs.readFileSync(path.join(equipmentDir, file), 'utf8'));
  for (const equipment of list) {
    const id = String(equipment.id ?? '');
    const cost = equipmentMaterialCost(id, 0);
    if (cost === null) {
      console.error(`警告: 装备 ${id} 缺少锻造配方或材料无回收价，跳过挂售。`);
      continue;
    }
    const protectionItems = Array.isArray(equipment.enhanceProtectionItems)
      ? equipment.enhanceProtectionItems.filter(entry => typeof entry === 'string' && entry.length > 0)
      : null;
    equipments.push({ id, name: String(equipment.name ?? id), cost, protectionItems });
  }
}
equipments.sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));

// 强化保护单价 P（总纲 §4.6.2）：配了 enhanceProtectionItems 取列表内最低回收价
//（item.* 按 sellPrice、equipment.* 按其白板回收价递归），未配置按白板价 V0 兜底（同装备裸件代护）。
function resolveProtectionUnitPrice(protectionItems, baseSellPrice) {
  if (!protectionItems || protectionItems.length === 0) return baseSellPrice;
  let min = Infinity;
  for (const id of protectionItems) {
    let price = null;
    if (id.startsWith('equipment.')) {
      const nested = equipmentMaterialCost(id, 0);
      price = nested === null ? null : nested * 2;
    } else {
      const sellPrice = sellPriceById.get(id);
      price = typeof sellPrice === 'number' && sellPrice > 0 ? sellPrice : null;
    }
    if (price !== null && price < min) min = price;
  }
  return Number.isFinite(min) ? min : baseSellPrice;
}

// 装备强化变体挂售档位：+10/+20 对齐 EnhancementRules.CalculateEquipmentSellPrice(2*cost, P, N) 地板定价，
// 避免按 +0 成本挂单导致套利倒挂。
const enhancedSeedLevels = [10, 20];
const enhancementDepreciation = {
  10: { beta: 7.687, fee: 739 },
  20: { beta: 19.353, fee: 3322 },
};
function calculateEnhancedEquipmentSeedPrice(baseMaterialCost, protectionUnitPrice, level) {
  const row = enhancementDepreciation[level];
  if (!row) return baseMaterialCost;
  const baseSellPrice = baseMaterialCost * 2;
  return Math.round(baseSellPrice + row.beta * protectionUnitPrice + row.fee);
}

// 统一挂售清单：物品价 = max(2, 回收价)、装备 +0 = max(2, 2*材料成本价)、强化变体 +10/+20 = 含强化折旧公式单价；定价基准写入 SQL 注释备查。
// 基础变体幂等键沿用 system-seed:{assetId}（与历史种子兼容），强化变体追加 :{variant} 后缀，
// 保证重复执行只为缺失变体补挂。
const listings = [
  ...items.map(item => {
    const price = Math.max(2, Math.ceil(item.sellPrice));
    return { id: item.id, variant: '', name: item.name, price, basis: `回收底价 max(2, ${item.sellPrice}) → 挂售价 ${price}` };
  }),
  ...equipments.flatMap(equipment => [
    { id: equipment.id, variant: '', name: equipment.name, price: Math.max(2, Math.ceil(equipment.cost * 2)), basis: `白板系统回收底价 max(2, 2*${equipment.cost})` },
    ...enhancedSeedLevels.map(level => {
      const protectionPrice = resolveProtectionUnitPrice(equipment.protectionItems, equipment.cost * 2);
      const price = calculateEnhancedEquipmentSeedPrice(equipment.cost, protectionPrice, level);
      return {
        id: equipment.id, variant: `+${level}`, name: `${equipment.name} +${level}`,
        price, basis: `含强化地板价 Math.round(2*${equipment.cost}+${enhancementDepreciation[level].beta}*${protectionPrice}+${enhancementDepreciation[level].fee}) = ${price}`,
      };
    }),
  ]),
];

const esc = (text) => String(text).replace(/'/g, "''");
const lines = [];
lines.push(`-- 由 scripts/seed-market-system-listings.sh 生成：系统身份坊市挂售种子`);
lines.push(`-- 分区 ${partitionId}，挂单 ${listings.length} 条（物品 ${items.length} + 装备 ${equipments.length}×3 档变体），每条 ${listingQuantity} 份`);
lines.push(`-- 挂售价口径：物品 = max(2, 回收价)，装备 +0 = max(2, 2*材料成本价)，+10/+20 = CalculateEquipmentSellPrice(2*cost, protectionPrice, level)`);
lines.push('BEGIN;');
lines.push('');
lines.push('-- 系统身份：不可登录账号 + 货架玩家（固定 UUID 幂等）');
lines.push(`INSERT INTO identity.accounts
    (account_id, login_normalized, password_hash, password_salt, password_iterations, status, is_bot, created_at, updated_at)
VALUES ('${accountId}', '${systemLogin}',
        sha256(random()::text::bytea), sha256(random()::text::bytea), 100000, 1, true, now(), now())
ON CONFLICT (account_id) DO NOTHING;`);
lines.push('');
lines.push(`INSERT INTO identity.players
    (player_id, account_id, display_name, display_name_normalized, created_at, last_seen_at, status)
VALUES ('${playerId}', '${accountId}', '${esc(systemDisplayName)}', '${esc(systemDisplayName)}', now(), now(), 1)
ON CONFLICT (player_id) DO NOTHING;`);

lines.push(`DO $identity$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM identity.accounts a JOIN identity.players p USING (account_id)
        WHERE a.account_id = '${accountId}' AND a.login_normalized = '${systemLogin}'
          AND a.is_bot AND p.player_id = '${playerId}'
    ) THEN
        RAISE EXCEPTION '系统账号或角色与已有身份冲突，已中止播种';
    END IF;
END $identity$;`);

// 一条语句插入全批，按原配表顺序只给缺失品种分配连续序号。
// 账本与冻结记录仅消费 INSERT RETURNING 的新单，已有订单不重建、不重复发货。
const seeds = listings.map((listing, index) => {
  const variant = listing.variant;
  const keySuffix = variant === '' ? '' : `:${variant}`;
  const uuidSuffix = variant === '' ? '' : `|${variant}`;
  const idFor = kind => deterministicUuid(`${kind}|${listing.id}${uuidSuffix}`);
  const key = esc(listing.id + keySuffix);
  const hash = delta => marketRequestHash(listing.id, variant, delta);
  const label = `${listing.name}（${listing.basis}）`.replace(/[\r\n]/g, ' ');
  return `    -- ${label}
    (${index}, '${esc(listing.id)}', '${esc(variant)}', ${listing.price}, '${key}', '${idFor('order')}'::uuid,
     '${idFor('reservation')}'::uuid, '${idFor('grant-tx')}'::uuid, '${idFor('order-tx')}'::uuid,
     '${hash(listingQuantity)}', '${hash(-listingQuantity)}')`;
});
lines.push(`WITH seed(ordinal, asset_id, variant, price, key_suffix, order_id, reservation_id,
          grant_id, freeze_id, grant_hash, freeze_hash) AS (VALUES
${seeds.join(',\n')}
), new_orders AS (
    INSERT INTO market.orders
        (order_id, partition_id, owner_player_id, side, asset_id, variant, price,
         quantity, filled_quantity, status, version, sequence, idempotency_key,
         created_at, expires_at, updated_at)
    SELECT s.order_id, ${partitionId}, '${playerId}', 'sell', s.asset_id, s.variant, s.price,
           ${listingQuantity}, 0, 'active', 1,
           (SELECT coalesce(max(sequence), 0) FROM market.orders WHERE partition_id = ${partitionId})
               + row_number() OVER (ORDER BY s.ordinal),
           'system-seed:' || s.key_suffix, now(), now() + interval '${listingDays} days', now()
    FROM seed s
    WHERE NOT EXISTS (SELECT FROM market.orders o WHERE o.idempotency_key = 'system-seed:' || s.key_suffix)
    ON CONFLICT (idempotency_key) DO NOTHING
    RETURNING order_id
), issued AS (
    SELECT s.* FROM seed s JOIN new_orders USING (order_id)
), entries AS (
    SELECT grant_id AS tx_id, 'system-grant:' || key_suffix AS key, grant_hash AS hash,
           'system-grant' AS kind, asset_id, variant, ${listingQuantity} AS delta FROM issued
    UNION ALL
    SELECT freeze_id, 'market-order:system-seed:' || key_suffix, freeze_hash,
           'market', asset_id, variant, -${listingQuantity} FROM issued
), written AS (
    INSERT INTO economy.transactions
        (transaction_id, idempotency_key, request_hash, transaction_type, actor_id, created_at)
    SELECT tx_id, key, hash, kind, '${playerId}', now() FROM entries
    RETURNING transaction_id
), recorded AS (
    INSERT INTO economy.transaction_lines
        (transaction_id, line_no, player_id, asset_id, variant, delta)
    SELECT e.tx_id, 0, '${playerId}', e.asset_id, e.variant, e.delta
    FROM entries e JOIN written w ON w.transaction_id = e.tx_id
)
INSERT INTO economy.reservations
    (reservation_id, order_id, player_id, asset_id, variant, instance_id, side,
     quantity, reserved_value, status, created_at, updated_at)
SELECT reservation_id, order_id, '${playerId}', asset_id, variant, NULL, 'sell',
       ${listingQuantity}, 0, 'active', now(), now()
FROM issued;`);

lines.push('');
lines.push('COMMIT;');
process.stdout.write(lines.join('\n') + '\n');
NODE

if [[ "$DRY_RUN" == "1" ]]; then
  printf -- '---- --dry-run：以下为将执行的 SQL ----\n'
  cat "$SQL_FILE"
  exit 0
fi

printf '正在批量写入系统身份与挂售种子（分区 %s）...\n' "$SEED_PARTITION_ID"
if ! run_psql < "$SQL_FILE" > /dev/null; then
  printf '错误: 种子 SQL 未确认提交，请检查本地事务结果。\n' >&2
  exit 1
fi

printf '种子落库完成。汇总：\n'
run_psql -At <<SQL
SELECT '系统卖单(活跃/全部): ' || count(*) FILTER (WHERE status IN ('active','partially_filled')) || '/' || count(*)
    FROM market.orders WHERE idempotency_key LIKE 'system-seed:%' AND owner_player_id = '$SYSTEM_PLAYER_ID';
SELECT '系统冻结记录(活跃): ' || count(*) FROM economy.reservations WHERE player_id = '$SYSTEM_PLAYER_ID' AND status = 'active';
SELECT '系统余额行: ' || count(*) FROM economy.player_asset_balances WHERE player_id = '$SYSTEM_PLAYER_ID';
SELECT '样本: ' || asset_id || variant || ' 挂售价 ' || price || ' × ' || quantity
    FROM market.orders WHERE idempotency_key LIKE 'system-seed:%' AND owner_player_id = '$SYSTEM_PLAYER_ID' AND status = 'active'
    ORDER BY asset_id, variant LIMIT 3;
SQL

printf '\n坊市盘口为内存投影：请重启后端（dev-hot 守护会自动拉起）以重建盘口上架。\n'

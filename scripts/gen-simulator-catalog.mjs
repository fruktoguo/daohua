import { createHash } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'

const repoRoot = resolve(import.meta.dirname, '..')
const gameDataDir = join(repoRoot, 'config', 'game-data')
const outFile = join(repoRoot, 'frontend', 'src', 'game', 'simulator', 'data', 'simulatorCatalog.json')

// 离线目录直接读原配表，不经过服务端 GameDataCatalog；生成时应用同一套装备防御缩放。
const equipmentDefenseStatKeys = [
  'maxHitpoints', 'physicalArmor', 'spellResistance', 'evasion',
  'criticalAvoidance', 'parry', 'parryResolve',
]

function normalizeEquipment(entry) {
  const normalized = { ...entry }
  for (const section of ['baseStatRatios', 'flatStats']) {
    const stats = entry[section]
    if (!stats) continue
    normalized[section] = { ...stats }
    for (const key of equipmentDefenseStatKeys) {
      if (typeof stats[key] === 'number') normalized[section][key] = stats[key] * 2
    }
  }
  return normalized
}

// 固定气血回复中境界阶梯倍率（总纲 §7.9.2）：与服务端 CombatGrowthCurve 同式。
function hitpointRegenLadderMultiplier(level) {
  const realmLevel = Math.max(1, Math.floor(Number(level) || 1))
  if (realmLevel <= 18) return 1 + Math.floor((realmLevel - 1) / 6)
  const layerIndex = realmLevel - 19
  return 3 + Math.floor(layerIndex / 12) * 3 + Math.floor((layerIndex % 12) / 3)
}

function scaleHpRegenEntry(buff, multiplier) {
  if (buff && typeof buff === 'object' && typeof buff.hpRegen === 'number') {
    return { ...buff, hpRegen: buff.hpRegen * multiplier }
  }
  return buff
}

// 消耗品 Buff 固定回血按物品自身等级在目录层预乘（总纲 §7.9.2），与服务端 GameDataCatalog 同口径。
function normalizeConsumableRegen(entry) {
  const consumable = entry?.consumable
  if (!consumable || typeof consumable !== 'object') return entry
  const multiplier = hitpointRegenLadderMultiplier(entry.level)
  if (multiplier === 1) return entry
  const hasBuffs = Array.isArray(consumable.buffs) && consumable.buffs.some((b) => typeof b?.hpRegen === 'number')
  const hasOnHit = typeof consumable.strike?.onHitBuff?.hpRegen === 'number'
  if (!hasBuffs && !hasOnHit) return entry
  const normalized = { ...entry, consumable: { ...consumable } }
  if (hasBuffs) {
    normalized.consumable.buffs = consumable.buffs.map((b) => scaleHpRegenEntry(b, multiplier))
  }
  if (hasOnHit) {
    normalized.consumable.strike = {
      ...consumable.strike,
      onHitBuff: scaleHpRegenEntry(consumable.strike.onHitBuff, multiplier),
    }
  }
  return normalized
}

function collectJsonFiles(dir) {
  const result = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue
    const fullPath = join(dir, entry.name)
    if (entry.isDirectory()) {
      result.push(...collectJsonFiles(fullPath))
    } else if (entry.name.endsWith('.json')) {
      const rel = relative(gameDataDir, fullPath).replace(/\\/g, '/')
      result.push({
        key: `Domain.Catalog.Defaults.${rel}`,
        rel,
        fullPath,
      })
    }
  }
  result.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
  return result
}

// 与服务端 ParseYields 使用相同的收益类型和扁平字段，不把非 Buff 的引用当成授予。
export function readActionYieldBuff(yieldEntry) {
  if (typeof yieldEntry?.kind !== 'string' || yieldEntry.kind.toLowerCase() !== 'buff') return null
  const { id, name } = yieldEntry
  return typeof id === 'string' && id.trim() ? { id, name: name || id } : null
}

export function buildSimulatorCatalogPayload() {
  const files = collectJsonFiles(gameDataDir)
  const digest = createHash('sha256')
  let contentVersion = 'unknown'
  let expectedConfig = null
  let duel = null
  const abilities = {}
  const combatActions = []
  const buildings = {}
  const encounters = []
  const dungeons = []
  const monsters = {}
  const maps = []
  const rawItems = {}
  const rawEquipments = {}
  const actionYieldBuffs = {}

  for (const file of files) {
    const rawBytes = readFileSync(file.fullPath)
    // 遵循 .gitattributes（*.json text eol=lf）：计算配表指纹前将 CRLF 规范化为 LF，
    // 防止 Windows 宿主本地静态热更时因工作区行尾符与 Linux 容器（git archive LF）分叉导致模拟器指纹失配。
    const bytes = rawBytes.includes(13)
      ? Buffer.from(rawBytes.toString('utf8').replace(/\r\n/g, '\n'), 'utf8')
      : rawBytes
    digest.update(bytes)
    const parsed = JSON.parse(bytes.toString('utf8'))
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      if (parsed.contentVersion) contentVersion = String(parsed.contentVersion)
      if (parsed.baseAttributeAnchors || parsed.baselineModel || parsed.levelExpected || parsed.realmProgression) {
        expectedConfig = {
          baseAttributeAnchors: parsed.baseAttributeAnchors ?? null,
          baselineModel: parsed.baselineModel ?? null,
          levelExpected: parsed.levelExpected ?? null,
          realmProgression: parsed.realmProgression ?? null,
        }
        continue
      }
      if (parsed.id === 'duel.settings') {
        duel = parsed
        continue
      }
      if (parsed.id === 'market.reference-price' || parsed.id === 'market.settings') continue
    }
    const entries = Array.isArray(parsed) ? parsed : [parsed]
    for (const entry of entries) {
      if (!entry || typeof entry !== 'object' || typeof entry.id !== 'string') continue
      const id = entry.id
      if (id.startsWith('item.') || id.startsWith('currency.')) {
        if (!rawItems[id]) rawItems[id] = normalizeConsumableRegen(entry)
      } else if (id.startsWith('ability.')) {
        abilities[id] = entry
      } else if (id.startsWith('equipment.')) {
        rawEquipments[id] = normalizeEquipment(entry)
      } else if (id.startsWith('enemy.')) {
        monsters[id] = entry
      } else if (id.startsWith('encounter.')) {
        encounters.push(entry)
      } else if (id.startsWith('dungeon.')) {
        dungeons.push(entry)
      } else if (id.startsWith('map.')) {
        maps.push(entry)
      } else if (id.startsWith('building.')) {
        buildings[id] = entry
      } else if (id.startsWith('shop.')) {
        // 模拟器无需系统商店直购目录
      } else if ('durationSeconds' in entry) {
        if (Array.isArray(entry.yields)) {
          for (const y of entry.yields) {
            const buff = readActionYieldBuff(y)
            if (buff && !actionYieldBuffs[buff.id]) actionYieldBuffs[buff.id] = buff.name
          }
        }
        const actionKind = entry.type ?? entry.kind
        const execKind = entry.executionKind ?? (actionKind === 'combat' ? 'combatEncounter' : undefined)
        if (actionKind === 'combat' && execKind === 'combatEncounter') {
          combatActions.push(entry)
        }
      }
    }
  }

  const fingerprint = digest.digest('hex').slice(0, 16)
  return {
    contentVersion,
    fingerprint,
    duel,
    expectedConfig,
    abilities,
    combatActions,
    buildings,
    encounters,
    dungeons,
    monsters,
    maps,
    rawItems,
    rawEquipments,
    actionYieldBuffs,
  }
}

if (import.meta.url === `file://${process.argv[1].replace(/\\/g, '/')}` || process.argv[1]?.endsWith('gen-simulator-catalog.mjs')) {
  const payload = buildSimulatorCatalogPayload()
  const json = JSON.stringify(payload)
  mkdirSync(dirname(outFile), { recursive: true })
  writeFileSync(outFile, json, 'utf8')
  console.log(`[gen-simulator-catalog] 已生成 ${outFile}（fingerprint=${payload.fingerprint}，${json.length} bytes）`)
}

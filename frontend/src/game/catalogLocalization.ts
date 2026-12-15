import { hasTranslation, type TFunction } from '../i18n/index.ts'
import { isDefaultDongfuResidenceLabel, isDefaultZongmenResidenceLabel, isExternalLocaleActive, resolveLocalizedEntityName } from './entityNames.ts'
import { DEFAULT_TRAVEL_LOCATION_ZH } from './ids.ts'
import type {
  ActionDefinition,
  BuildingDefinition,
  CombatAbilityDefinition,
  CombatEncounterDefinition,
  CombatEquipmentDefinition,
  CombatantDefinition,
  DungeonDefinition,
  ItemDefinition,
  NearbyEntity,
  NearbyMonsterDefinition,
  NodeBuilding,
  TriggerBuffOption,
  WorldMapDefinition,
  WorldNodeDefinition,
  WorldState,
} from './types'

/** 若词条存在且非空则使用当前语言译文，否则保留服务端原始文案 */
function tr(t: TFunction, key: string, fallback: string): string {
  if (!hasTranslation(key)) return fallback
  const translated = t(key)
  return translated && translated !== key ? translated : fallback
}

function trOptional(t: TFunction, key: string, fallback?: string): string | undefined {
  if (!hasTranslation(key)) return fallback
  const translated = t(key)
  return translated && translated !== key ? translated : fallback
}

/** 本地化行动目录 */
export function localizeActions(actions: readonly ActionDefinition[], t: TFunction): ActionDefinition[] {
  return actions.map(action => ({
    ...action,
    name: tr(t, `game.action.${action.id}.name`, action.name),
    description: tr(t, `game.action.${action.id}.description`, action.description),
  }))
}

/** 本地化物品目录 */
export function localizeItems(items: readonly ItemDefinition[], t: TFunction): ItemDefinition[] {
  return items.map(item => ({
    ...item,
    name: tr(t, `game.item.${item.itemId}.label`, item.name),
    description: tr(t, `game.item.${item.itemId}.description`, item.description),
  }))
}

/** 本地化装备目录 */
export function localizeEquipment(equipment: readonly CombatEquipmentDefinition[], t: TFunction): CombatEquipmentDefinition[] {
  return equipment.map(eq => ({
    ...eq,
    name: tr(t, `game.item.${eq.equipmentId}.label`, eq.name),
    description: trOptional(t, `game.item.${eq.equipmentId}.description`, eq.description),
  }))
}

/** 本地化功法目录 */
export function localizeAbilities(abilities: readonly CombatAbilityDefinition[], t: TFunction): CombatAbilityDefinition[] {
  return abilities.map(ab => ({
    ...ab,
    name: tr(t, `game.ability.${ab.abilityId}.name`, ab.name),
    description: trOptional(t, `game.ability.${ab.abilityId}.description`, ab.description),
    yixingMorphName: ab.yixingMorphName ? tr(t, `game.ability.${ab.abilityId}.morphName`, ab.yixingMorphName) : ab.yixingMorphName,
  }))
}

/** 本地化建筑目录 */
export function localizeBuildings(buildings: readonly BuildingDefinition[], t: TFunction): BuildingDefinition[] {
  return buildings.map(building => ({
    ...building,
    name: tr(t, `game.building.${building.buildingId}.name`, building.name),
    description: tr(t, `game.building.${building.buildingId}.description`, building.description),
    effect: tr(t, `game.building.${building.buildingId}.effect`, building.effect),
  }))
}

/** 本地化单个妖兽/战斗单位定义 */
export function localizeCombatant(combatant: CombatantDefinition, t: TFunction): CombatantDefinition {
  const name = tr(t, `game.monster.${combatant.enemyId}.name`, combatant.name)
  return name === combatant.name ? combatant : { ...combatant, name }
}

/** 本地化战斗遭遇目录（含遭遇名与下挂所有妖兽） */
export function localizeEncounters(encounters: readonly CombatEncounterDefinition[], t: TFunction): CombatEncounterDefinition[] {
  return encounters.map(enc => ({
    ...enc,
    name: tr(t, `game.encounter.${enc.encounterId}.name`, enc.name),
    enemy: localizeCombatant(enc.enemy, t),
    randomSpawns: enc.randomSpawns.map(spawn => ({
      ...spawn,
      enemy: localizeCombatant(spawn.enemy, t),
    })),
    eliteEnemies: enc.eliteEnemies?.map(enemy => localizeCombatant(enemy, t)),
    bossEnemies: enc.bossEnemies.map(enemy => localizeCombatant(enemy, t)),
  }))
}

function localizeNearbyEntity(entity: NearbyEntity, prefix: 'npc' | 'building', t: TFunction): NearbyEntity {
  const name = tr(t, `game.${prefix}.${entity.entityId}.name`, entity.name)
  const description = tr(t, `game.${prefix}.${entity.entityId}.description`, entity.description)
  const effect = tr(t, `game.${prefix}.${entity.entityId}.effect`, entity.effect)
  return name === entity.name && description === entity.description && effect === entity.effect
    ? entity
    : { ...entity, name, description, effect }
}

function localizeNearbyMonster(monster: NearbyMonsterDefinition, t: TFunction): NearbyMonsterDefinition {
  const name = tr(t, `game.monster.${monster.monsterId}.name`, monster.name)
  return name === monster.name ? monster : { ...monster, name }
}

function localizeNodeBuilding(building: NodeBuilding, t: TFunction): NodeBuilding {
  const name = tr(t, `game.building.${building.entityId}.name`, building.name)
  const description = tr(t, `game.building.${building.entityId}.description`, building.description)
  const effect = tr(t, `game.building.${building.entityId}.effect`, building.effect)
  return name === building.name && description === building.description && effect === building.effect
    ? building
    : { ...building, name, description, effect }
}

function mapIfChanged<T>(list: readonly T[] | undefined, fn: (item: T) => T): T[] | undefined {
  if (!Array.isArray(list) || list.length === 0) return list as T[] | undefined
  let changed = false
  const next = list.map(item => {
    const mapped = fn(item)
    if (mapped !== item) changed = true
    return mapped
  })
  return changed ? next : (list as T[])
}

function localizeWorldNode(node: WorldNodeDefinition, t: TFunction): WorldNodeDefinition {
  return {
    ...node,
    name: tr(t, `game.node.${node.nodeId}.name`, node.name),
    description: tr(t, `game.node.${node.nodeId}.description`, node.description),
    npcs: node.npcs.map(npc => localizeNearbyEntity(npc, 'npc', t)),
    buildings: node.buildings.map(b => localizeNearbyEntity(b, 'building', t)),
    monsters: node.monsters?.map(enemy => localizeCombatant(enemy, t)),
    eliteEnemies: node.eliteEnemies?.map(enemy => localizeCombatant(enemy, t)),
    bossEnemies: node.bossEnemies?.map(enemy => localizeCombatant(enemy, t)),
  }
}

/** 本地化世界地图目录（含地图、节点、NPC、建筑与生态妖兽） */
export function localizeMaps(maps: readonly WorldMapDefinition[], t: TFunction): WorldMapDefinition[] {
  return maps.map(map => ({
    ...map,
    name: tr(t, `game.map.${map.mapId}.name`, map.name),
    description: tr(t, `game.map.${map.mapId}.description`, map.description),
    nodes: map.nodes.map(node => localizeWorldNode(node, t)),
  }))
}

/** 本地化秘境副本目录（含秘境名、描述与各波次妖兽名） */
export function localizeDungeons(dungeons: readonly DungeonDefinition[], t: TFunction): DungeonDefinition[] {
  return dungeons.map(dungeon => ({
    ...dungeon,
    name: tr(t, `game.dungeon.${dungeon.dungeonId}.name`, dungeon.name),
    description: tr(t, `game.dungeon.${dungeon.dungeonId}.description`, dungeon.description),
    waves: dungeon.waves.map(wave => ({
      ...wave,
      enemies: wave.enemies.map(enemy => localizeCombatant(enemy, t)),
    })),
  }))
}

/** 本地化触发条件可选 Buff 词表 */
export function localizeTriggerBuffs(buffs: readonly TriggerBuffOption[], t: TFunction): TriggerBuffOption[] {
  return buffs.map(buff => {
    const name = resolveLocalizedEntityName(t, 'buff', buff.buffId, buff.name)
    return name === buff.name ? buff : { ...buff, name }
  })
}

/** 本地化实时世界位置快照（含地点名、周边 NPC、建筑、公共工程与栖息妖兽；全字段未变时保留原引用） */
export function localizeWorldState(world: WorldState, t: TFunction): WorldState {
  const locationName = world.nodeId === null
    ? (!world.locationName || (isExternalLocaleActive() && world.locationName === DEFAULT_TRAVEL_LOCATION_ZH)
        ? t('combat.travel.badgeMoving')
        : world.locationName)
    : world.nodeId.startsWith('node.zongmen.')
      ? (isExternalLocaleActive() || !world.locationName || world.locationName === world.nodeId || isDefaultZongmenResidenceLabel(world.locationName)
          ? tr(t, 'social.zongmen.residenceLabel', world.locationName)
          : world.locationName)
      : world.nodeId.startsWith('node.dongfu.')
        ? (isExternalLocaleActive() || !world.locationName || world.locationName === world.nodeId || isDefaultDongfuResidenceLabel(world.locationName)
            ? tr(t, 'social.dongfu.residenceLabel', world.locationName)
            : world.locationName)
        : tr(t, `game.node.${world.nodeId}.name`, world.locationName)
  const npcs = mapIfChanged(world.npcs, npc => localizeNearbyEntity(npc, 'npc', t)) ?? world.npcs
  const buildings = mapIfChanged(world.buildings, b => localizeNearbyEntity(b, 'building', t)) ?? world.buildings
  const nodeBuildings = mapIfChanged(world.nodeBuildings, b => localizeNodeBuilding(b, t))
  const monsters = mapIfChanged(world.monsters, m => localizeNearbyMonster(m, t))
  const eliteEnemies = mapIfChanged(world.eliteEnemies, m => localizeNearbyMonster(m, t))
  const bossEnemies = mapIfChanged(world.bossEnemies, m => localizeNearbyMonster(m, t))
  const teleportAnchors = mapIfChanged(world.teleportAnchors, anchor => {
    const nodeName = resolveLocalizedEntityName(t, 'location', anchor.nodeId, anchor.nodeName)
    return nodeName === anchor.nodeName ? anchor : { ...anchor, nodeName }
  })
  if (
    locationName === world.locationName
    && npcs === world.npcs
    && buildings === world.buildings
    && nodeBuildings === world.nodeBuildings
    && monsters === world.monsters
    && eliteEnemies === world.eliteEnemies
    && bossEnemies === world.bossEnemies
    && teleportAnchors === world.teleportAnchors
  ) {
    return world
  }
  return {
    ...world,
    locationName,
    npcs,
    buildings,
    nodeBuildings,
    monsters,
    eliteEnemies,
    bossEnemies,
    teleportAnchors,
  }
}

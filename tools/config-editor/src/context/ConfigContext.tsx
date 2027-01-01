// ==============================================================================
// 文件名称: ConfigContext.tsx
// 主要职责: 配置编辑器全局状态管理、跨表索引构建、未保存变更追踪与统一保存机制
// ==============================================================================

import React, { createContext, useContext, useState, useEffect, useLayoutEffect, useMemo, useCallback, useRef } from 'react';
import type {
  AllGameConfigFiles,
  ConfigFileName,
  ItemConfig,
  EquipmentConfig,
  AbilityConfig,
  CombatantConfig,
  CombatEncounterConfig,
  ActionConfig,
  WorldMapNodeDefinition
} from '../types/config';
import {
  fetchAllConfigs,
  saveSingleConfigFile,
  saveAllConfigFiles,
  validateDomainConfigs,
  createConfigBackup,
  type ApiResponse,
  type ConfigRevisions
} from '../api/client';
import { prepareChanges, remainingChanges } from './editSession';
import { actionYieldError, MONSTER_MODIFIER_KEYS } from '../types/enums';

/** 跨表引用索引：每张表提供 O(1) 的 id→完整配置 Map 与供下拉搜索的轻量条目列表；nodes 索引跨地图聚合并附 mapId/mapName 归属。全部由 configs 派生，随编辑实时重建。 */
export interface GlobalLookups {
  items: Map<string, ItemConfig>;
  itemList: { id: string; name: string; kind?: string; tier?: number; category?: string }[];
  equipment: Map<string, EquipmentConfig>;
  equipmentList: { id: string; name: string; slot?: string; level?: number; tier?: number }[];
  abilities: Map<string, AbilityConfig>;
  abilityList: { id: string; name: string; style?: string; category?: string; element?: string }[];
  monsters: Map<string, CombatantConfig>;
  monsterList: { id: string; name: string; rank?: string; level?: number }[];
  encounters: Map<string, CombatEncounterConfig>;
  encounterList: { id: string; name: string; bossCount?: number }[];
  actions: Map<string, ActionConfig>;
  actionList: { id: string; name: string; type?: string }[];
  nodes: Map<string, WorldMapNodeDefinition & { mapId: string; mapName: string }>;
  nodeList: { id: string; name: string; mapId: string; mapName: string; x: number; y: number }[];
  dungeons: Map<string, { id: string; name: string; nodeId?: string; tier?: number; baseLevel?: number }>;
  dungeonList: { id: string; name: string; nodeId?: string; tier?: number; baseLevel?: number }[];
  buildings: Map<string, { id: string; name: string; category?: string }>;
  buildingList: { id: string; name: string; category?: string }[];
}

/** 单条跨表死链告警：sourceFile 定位到出问题的逻辑文件供「前往修复」跳转，severity 区分阻断性错误与提示性警告。 */
export interface ValidationErrorItem {
  id: string;
  sourceFile: ConfigFileName;
  itemId?: string;
  field: string;
  message: string;
  severity: 'error' | 'warning';
}

interface ConfigContextValue {
  loading: boolean;
  error: string | null;
  configs: AllGameConfigFiles | null;
  dirtyFiles: Set<ConfigFileName>;
  activeFile: ConfigFileName;
  setActiveFile: (file: ConfigFileName) => void;
  lookups: GlobalLookups;
  validationErrors: ValidationErrorItem[];
  backendValidationResult: ApiResponse | null;
  validating: boolean;

  // Actions
  updateConfig: <K extends ConfigFileName>(filename: K, updater: (prev: AllGameConfigFiles[K]) => AllGameConfigFiles[K]) => void;
  saveCurrentFile: () => Promise<boolean>;
  saveAllFiles: () => Promise<boolean>;
  resetCurrentFile: () => void;
  saving: boolean;
  backingUp: boolean;
  reloadAllConfigs: () => Promise<void>;
  runFullValidation: () => Promise<void>;
  triggerBackup: () => Promise<boolean>;
}

const ConfigContext = createContext<ConfigContextValue | null>(null);

/** 配置编辑器全局状态 Provider：装载/编辑/脏标记/保存/重置/校验的唯一数据源。
 *  originalConfigs 始终保存最近一次与磁盘同步的深拷贝快照，作为「放弃修改」与脏检测的基准。 */
export function ConfigProvider({ children }: { children: React.ReactNode }) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [originalConfigs, setOriginalConfigs] = useState<AllGameConfigFiles | null>(null);
  const [configs, setConfigs] = useState<AllGameConfigFiles | null>(null);
  const [dirtyFiles, setDirtyFiles] = useState<Set<ConfigFileName>>(new Set());
  const [activeFile, setActiveFile] = useState<ConfigFileName>('items.json');
  const [validating, setValidating] = useState(false);
  const [backendValidationResult, setBackendValidationResult] = useState<ApiResponse | null>(null);
  const revisions = useRef<ConfigRevisions | null>(null);
  const [saving, setSaving] = useState(false);
  const [backingUp, setBackingUp] = useState(false);
  const editedDuringSave = useRef<Set<ConfigFileName> | null>(null);

  // StrictMode 重跑挂载副作用时，共用同一次读取，避免后到的旧结果覆盖已经开始的编辑。
  const pendingLoad = useRef<Promise<void> | null>(null);
  const loadData = useCallback(() => {
    if (pendingLoad.current) return pendingLoad.current;
    if (editedDuringSave.current) return Promise.resolve();
    setLoading(true);
    setError(null);
    pendingLoad.current = fetchAllConfigs().then(({ data, revisions: loaded }) => {
      revisions.current = loaded;
      setBackendValidationResult(null);
      // 深拷贝一份作为磁盘基准快照：originalConfigs 与 configs 必须不共享引用，
      // 否则编辑会原地污染基准，导致「放弃修改」失效、脏检测永远为假。
      setOriginalConfigs(structuredClone(data));
      setConfigs(data);
      setDirtyFiles(new Set());
    }).catch(err => {
      const message = err.message || '加载配置失败';
      if (revisions.current) alert('重载失败，已保留之前的编辑内容。' + message);
      else setError(message);
    }).finally(() => {
      pendingLoad.current = null;
      setLoading(false);
    });
    return pendingLoad.current;
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useLayoutEffect(() => {
    if (!dirtyFiles.size) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirtyFiles.size]);

  // 构建全局跨表索引字典
  const lookups = useMemo<GlobalLookups>(() => {
    const items = new Map<string, ItemConfig>();
    const itemList: GlobalLookups['itemList'] = [];
    if (configs?.['items.json']) {
      for (const item of configs['items.json']) {
        if (item.id) {
          items.set(item.id, item);
          itemList.push({
            id: item.id,
            name: item.name || item.id,
            kind: item.kind,
            tier: item.tier,
            category: item.category
          });
        }
      }
    }

    const abilities = new Map<string, AbilityConfig>();
    const equipment = new Map<string, EquipmentConfig>();
    const equipmentList: GlobalLookups['equipmentList'] = [];
    if (configs?.['equipment.json']) {
      for (const eq of configs['equipment.json']) {
        if (eq.id) {
          equipment.set(eq.id, eq);
          equipmentList.push({
            id: eq.id,
            name: eq.name || eq.id,
            slot: eq.slot,
            level: eq.level,
            tier: eq.tier
          });
        }
      }
    }

    const abilityList: GlobalLookups['abilityList'] = [];
    if (configs?.['abilities.json']) {
      for (const ab of configs['abilities.json']) {
        if (ab.id) {
          abilities.set(ab.id, ab);
          abilityList.push({
            id: ab.id,
            name: ab.name || ab.id,
            style: ab.style,
            category: ab.category,
            element: ab.element
          });
        }
      }
    }

    const monsters = new Map<string, CombatantConfig>();
    const monsterList: GlobalLookups['monsterList'] = [];
    if (configs?.['monsters.json']) {
      for (const m of configs['monsters.json']) {
        if (m.id) {
          monsters.set(m.id, m);
          monsterList.push({
            id: m.id,
            name: m.name || m.id,
            rank: m.rank,
            level: m.level
          });
        }
      }
    }

    const encounters = new Map<string, CombatEncounterConfig>();
    const encounterList: GlobalLookups['encounterList'] = [];
    if (configs?.['encounters.json']) {
      for (const enc of configs['encounters.json']) {
        if (enc.id) {
          encounters.set(enc.id, enc);
          encounterList.push({
            id: enc.id,
            name: enc.name || enc.id,
            bossCount: enc.bossEnemyIds?.length || 0
          });
        }
      }
    }

    const actions = new Map<string, ActionConfig>();
    const actionList: GlobalLookups['actionList'] = [];
    if (configs?.['actions.json']) {
      for (const act of configs['actions.json']) {
        if (act.id) {
          actions.set(act.id, act);
          actionList.push({
            id: act.id,
            name: act.name || act.id,
            type: act.type
          });
        }
      }
    }

    const nodes = new Map<string, WorldMapNodeDefinition & { mapId: string; mapName: string }>();
    const nodeList: GlobalLookups['nodeList'] = [];
    if (configs?.['maps.json']) {
      for (const map of configs['maps.json']) {
        for (const node of map.nodes || []) {
          if (node.id) {
            const enriched = { ...node, mapId: map.id, mapName: map.name };
            nodes.set(node.id, enriched);
            nodeList.push({
              id: node.id,
              name: node.name || node.id,
              mapId: map.id,
              mapName: map.name,
              x: node.x,
              y: node.y
            });
          }
        }
      }
    }

    const rawConfigs = configs as Record<string, any> | null;
    const dungeons = new Map<string, { id: string; name: string; nodeId?: string; tier?: number; baseLevel?: number }>();
    const dungeonList: GlobalLookups['dungeonList'] = [];
    if (Array.isArray(rawConfigs?.['dungeons.json'])) {
      for (const dg of rawConfigs['dungeons.json']) {
        if (dg?.id) {
          const entry = {
            id: String(dg.id),
            name: String(dg.name || dg.id),
            nodeId: dg.nodeId ? String(dg.nodeId) : undefined,
            tier: typeof dg.tier === 'number' ? dg.tier : undefined,
            baseLevel: typeof dg.baseLevel === 'number' ? dg.baseLevel : undefined,
          };
          dungeons.set(entry.id, entry);
          dungeonList.push(entry);
        }
      }
    }

    const buildings = new Map<string, { id: string; name: string; category?: string }>();
    const buildingList: GlobalLookups['buildingList'] = [];
    if (Array.isArray(rawConfigs?.['buildings.json'])) {
      for (const bd of rawConfigs['buildings.json']) {
        if (bd?.id) {
          const entry = {
            id: String(bd.id),
            name: String(bd.name || bd.id),
            category: bd.category ? String(bd.category) : undefined,
          };
          buildings.set(entry.id, entry);
          buildingList.push(entry);
        }
      }
    }

    return {
      items,
      itemList,
      equipment,
      equipmentList,
      abilities,
      abilityList,
      monsters,
      monsterList,
      encounters,
      encounterList,
      actions,
      actionList,
      nodes,
      nodeList,
      dungeons,
      dungeonList,
      buildings,
      buildingList
    };
  }, [configs]);

  // 前端实时跨表关联完整性校验
  const validationErrors = useMemo<ValidationErrorItem[]>(() => {
    if (!configs) return [];
    const errors: ValidationErrorItem[] = [];

    // 1. 检查 Actions
    const manufacturingTechniques = new Set(['alchemy', 'forging', 'talisman', 'formation']);
    if (configs['actions.json']) {
      for (const act of configs['actions.json']) {
        if (act.type === 'alchemy' && (!act.technique || !manufacturingTechniques.has(act.technique))) {
          errors.push({
            id: `act-${act.id}-mfg-tech`,
            sourceFile: 'actions.json',
            itemId: act.id,
            field: 'technique',
            message: `制造大类行动 [${act.name}] 的 technique (${act.technique || '未填'}) 必须为 alchemy / forging / talisman / formation 之一`,
            severity: 'error'
          });
        }
        if (act.combatEncounterId && !lookups.encounters.has(act.combatEncounterId)) {
          errors.push({
            id: `act-${act.id}-enc`,
            sourceFile: 'actions.json',
            itemId: act.id,
            field: 'combatEncounterId',
            message: `行动 [${act.name}] 引用的遭遇战 [${act.combatEncounterId}] 不存在于 encounters.json`,
            severity: 'error'
          });
        }
        if (act.availableNodeIds) {
          for (const nid of act.availableNodeIds) {
            if (!lookups.nodes.has(nid)) {
              errors.push({
                id: `act-${act.id}-node-${nid}`,
                sourceFile: 'actions.json',
                itemId: act.id,
                field: 'availableNodeIds',
                message: `行动 [${act.name}] 引用的地图节点 [${nid}] 不存在于 maps.json`,
                severity: 'error'
              });
            }
          }
        }
        if (act.excludedNodeIds) {
          for (const nid of act.excludedNodeIds) {
            if (!lookups.nodes.has(nid)) {
              errors.push({
                id: `act-${act.id}-excl-node-${nid}`,
                sourceFile: 'actions.json',
                itemId: act.id,
                field: 'excludedNodeIds',
                message: `行动 [${act.name}] 排除的地图节点 [${nid}] 不存在于 maps.json`,
                severity: 'error'
              });
            }
          }
        }
        if ((act.availableNodeIds?.length ?? 0) > 0 && (act.excludedNodeIds?.length ?? 0) > 0) {
          errors.push({
            id: `act-${act.id}-node-mutex`,
            sourceFile: 'actions.json',
            itemId: act.id,
            field: 'excludedNodeIds',
            message: `行动 [${act.name}] 的 availableNodeIds 与 excludedNodeIds 互斥，禁止同时配置`,
            severity: 'error'
          });
        }
        if (act.inputs) {
          for (const iid of Object.keys(act.inputs)) {
            if (!lookups.items.has(iid) && !lookups.equipment.has(iid)) {
              errors.push({
                id: `act-${act.id}-input-${iid}`,
                sourceFile: 'actions.json',
                itemId: act.id,
                field: 'inputs',
                message: `行动 [${act.name}] 消耗的材料/装备 [${iid}] 不存在于 items.json 或 equipment.json`,
                severity: 'error'
              });
            }
          }
        }
        if ((act.foundationCostRatio ?? 0) > 0 && (act.inputs?.['item.ganwu'] ?? 0) > 0) {
          errors.push({
            id: `act-${act.id}-ganwu-mutex`,
            sourceFile: 'actions.json',
            itemId: act.id,
            field: 'foundationCostRatio',
            message: `行动 [${act.name}] 的 foundationCostRatio 与 inputs['item.ganwu'] 双通道互斥，禁止同时配置`,
            severity: 'error'
          });
        }
        if (act.yields) {
          for (const [index, y] of act.yields.entries()) {
            const error = actionYieldError(y) ?? (y.kind.toLowerCase() === 'item' && y.id && !lookups.items.has(y.id) && !lookups.equipment.has(y.id)
              ? `产出的物品/装备 [${y.id}] 不存在于 items.json 或 equipment.json` : undefined);
            if (error) {
              errors.push({
                id: `act-${act.id}-yield-${index}`,
                sourceFile: 'actions.json',
                itemId: act.id,
                field: 'yields',
                message: `行动 [${act.name}] 收益 #${index + 1}：${error}`,
                severity: 'error'
              });
            }
          }
        }
      }
    }

    // 2. 检查 Monsters
    const allowedMonsterModifierKeys = new Set(MONSTER_MODIFIER_KEYS.map(k => k.key));
    if (configs['monsters.json']) {
      for (const m of configs['monsters.json']) {
        for (const topKey of Object.keys(m as unknown as Record<string, unknown>)) {
          if (allowedMonsterModifierKeys.has(topKey)) {
            errors.push({
              id: `mon-${m.id}-top-${topKey}`,
              sourceFile: 'monsters.json',
              itemId: m.id,
              field: topKey,
              message: `怪物 [${m.name}] 的字段 [${topKey}] 不得放在顶层，请移至 modifiers.${topKey}`,
              severity: 'error'
            });
          }
        }
        if (m.modifiers) {
          for (const modKey of Object.keys(m.modifiers)) {
            if (!allowedMonsterModifierKeys.has(modKey)) {
              errors.push({
                id: `mon-${m.id}-mod-${modKey}`,
                sourceFile: 'monsters.json',
                itemId: m.id,
                field: `modifiers.${modKey}`,
                message: `怪物 [${m.name}] 的 modifiers.${modKey} 不在 DataTool 授权词汇表内`,
                severity: 'error'
              });
            }
          }
        }
        if (m.skills) {
          for (const sk of m.skills) {
            if (sk.abilityId && !lookups.abilities.has(sk.abilityId)) {
              errors.push({
                id: `mon-${m.id}-sk-${sk.abilityId}`,
                sourceFile: 'monsters.json',
                itemId: m.id,
                field: 'skills',
                message: `怪物 [${m.name}] 装配的技能 [${sk.abilityId}] 不存在于 abilities.json`,
                severity: 'error'
              });
            }
          }
        }
        if (m.dropTable) {
          for (let dIdx = 0; dIdx < m.dropTable.length; dIdx++) {
            const drop = m.dropTable[dIdx];
            if (drop.itemId && !lookups.items.has(drop.itemId)) {
              errors.push({
                id: `mon-${m.id}-drop-${drop.itemId}-${dIdx}`,
                sourceFile: 'monsters.json',
                itemId: m.id,
                field: 'dropTable',
                message: `怪物 [${m.name}] 掉落表引用的物品 [${drop.itemId}] 不存在于 items.json（严禁引用 equipment.json）`,
                severity: 'error'
              });
            }
            if (!(typeof drop.dropChance === 'number' && Number.isFinite(drop.dropChance) && drop.dropChance > 0 && drop.dropChance <= 1)) {
              errors.push({
                id: `mon-${m.id}-drop-chance-${dIdx}`,
                sourceFile: 'monsters.json',
                itemId: m.id,
                field: 'dropTable',
                message: `怪物 [${m.name}] 掉落项 [${drop.itemId || `#${dIdx + 1}`}] 的 dropChance (${drop.dropChance}) 必须位于 (0, 1] 区间`,
                severity: 'error'
              });
            }
            const minQty = drop.minQuantity ?? 0;
            const maxQty = drop.maxQuantity ?? 0;
            if (minQty <= 0 || maxQty < minQty) {
              errors.push({
                id: `mon-${m.id}-drop-qty-${dIdx}`,
                sourceFile: 'monsters.json',
                itemId: m.id,
                field: 'dropTable',
                message: `怪物 [${m.name}] 掉落项 [${drop.itemId || `#${dIdx + 1}`}] 数量区间 [${minQty}, ${maxQty}] 无效（需 minQuantity > 0 且 maxQuantity >= minQuantity）`,
                severity: 'error'
              });
            }
          }
        }

      }
    }

    // 3. 检查 Encounters
    if (configs['encounters.json']) {
      for (const enc of configs['encounters.json']) {
        if (enc.randomSpawns) {
          for (const sp of enc.randomSpawns) {
            if (sp.enemyId && !lookups.monsters.has(sp.enemyId)) {
              errors.push({
                id: `enc-${enc.id}-sp-${sp.enemyId}`,
                sourceFile: 'encounters.json',
                itemId: enc.id,
                field: 'randomSpawns',
                message: `遭遇 [${enc.name}] 刷怪引用的怪物 [${sp.enemyId}] 不存在于 monsters.json`,
                severity: 'error'
              });
            }
          }
        }
        if (enc.bossEnemyIds) {
          for (const bid of enc.bossEnemyIds) {
            if (!lookups.monsters.has(bid)) {
              errors.push({
                id: `enc-${enc.id}-boss-${bid}`,
                sourceFile: 'encounters.json',
                itemId: enc.id,
                field: 'bossEnemyIds',
                message: `遭遇 [${enc.name}] 首领怪物 [${bid}] 不存在于 monsters.json`,
                severity: 'error'
              });
            }
          }
        }
        if (enc.eliteEnemyIds) {
          for (const eid of enc.eliteEnemyIds) {
            if (!lookups.monsters.has(eid)) {
              errors.push({
                id: `enc-${enc.id}-elite-${eid}`,
                sourceFile: 'encounters.json',
                itemId: enc.id,
                field: 'eliteEnemyIds',
                message: `遭遇 [${enc.name}] 精英怪物 [${eid}] 不存在于 monsters.json`,
                severity: 'error'
              });
            }
          }
        }

      }
    }

    // 4. 检查 Maps
    if (configs['maps.json']) {
      const seenEdgeIds = new Set<string>();
      const adjacency = new Map<string, Set<string>>();
      for (const nid of lookups.nodes.keys()) {
        adjacency.set(nid, new Set<string>());
      }

      for (const map of configs['maps.json']) {
        for (const node of map.nodes) {
          if (node.availableActionIds) {
            for (const aid of node.availableActionIds) {
              if (!lookups.actions.has(aid)) {
                errors.push({
                  id: `map-${map.id}-node-${node.id}-act-${aid}`,
                  sourceFile: 'maps.json',
                  itemId: map.id,
                  field: 'availableActionIds',
                  message: `地图 [${map.name}] 节点 [${node.name}] 可用行动 [${aid}] 不存在于 actions.json`,
                  severity: 'warning'
                });
              }
            }
          }
          if (node.encounterIds) {
            for (const eid of node.encounterIds) {
              if (!lookups.encounters.has(eid)) {
                errors.push({
                  id: `map-${map.id}-node-${node.id}-enc-${eid}`,
                  sourceFile: 'maps.json',
                  itemId: map.id,
                  field: 'encounterIds',
                  message: `地图 [${map.name}] 节点 [${node.name}] 关联遭遇 [${eid}] 不存在于 encounters.json`,
                  severity: 'error'
                });
              }
            }
          }
          if (node.dungeonIds) {
            for (const did of node.dungeonIds) {
              if (!did || (lookups.dungeons.size > 0 && !lookups.dungeons.has(did))) {
                errors.push({
                  id: `map-${map.id}-node-${node.id}-dungeon-${did || 'empty'}`,
                  sourceFile: 'maps.json',
                  itemId: map.id,
                  field: 'dungeonIds',
                  message: `地图 [${map.name}] 节点 [${node.name}] 关联秘境副本 [${did}] 不存在于 dungeons 配表中`,
                  severity: 'error'
                });
              }
            }
          }
          if (node.buildableList) {
            if (node.buildableList.length > 0 && node.buildableTemplate) {
              errors.push({
                id: `map-${map.id}-node-${node.id}-buildable-both`,
                sourceFile: 'maps.json',
                itemId: map.id,
                field: 'buildableList',
                message: `地图 [${map.name}] 节点 [${node.name}] 同时配置了 buildableList 与 buildableTemplate（将以 buildableList 优先）`,
                severity: 'warning'
              });
            }
            for (const bid of node.buildableList) {
              if (!bid || (lookups.buildings.size > 0 && !lookups.buildings.has(bid))) {
                errors.push({
                  id: `map-${map.id}-node-${node.id}-building-${bid || 'empty'}`,
                  sourceFile: 'maps.json',
                  itemId: map.id,
                  field: 'buildableList',
                  message: `地图 [${map.name}] 节点 [${node.name}] 可建建筑 [${bid}] 不存在于 buildings 配表中`,
                  severity: 'error'
                });
              }
            }
          }
        }
        for (let edgeIdx = 0; edgeIdx < (map.edges || []).length; edgeIdx++) {
          const edge = map.edges[edgeIdx];
          const edgeIdTrimmed = edge.id?.trim() || '';
          if (!edgeIdTrimmed) {
            errors.push({
              id: `map-${map.id}-edge-missing-id-${edgeIdx}`,
              sourceFile: 'maps.json',
              itemId: map.id,
              field: 'edges',
              message: `地图 [${map.name}] 第 ${edgeIdx + 1} 条路径缺少非空 id（引擎建图会丢弃无 id 边）`,
              severity: 'error'
            });
          } else if (seenEdgeIds.has(edgeIdTrimmed)) {
            errors.push({
              id: `map-${map.id}-edge-dup-id-${edgeIdTrimmed}-${edgeIdx}`,
              sourceFile: 'maps.json',
              itemId: map.id,
              field: 'edges',
              message: `地图 [${map.name}] 路径边 ID [${edgeIdTrimmed}] 在全局 maps.json 中重复`,
              severity: 'error'
            });
          } else {
            seenEdgeIds.add(edgeIdTrimmed);
          }
          const hasFrom = Boolean(edge.fromNodeId && lookups.nodes.has(edge.fromNodeId));
          const hasTo = Boolean(edge.toNodeId && lookups.nodes.has(edge.toNodeId));
          if (!hasFrom) {
            errors.push({
              id: `map-${map.id}-edge-from-${edge.fromNodeId || edgeIdx}`,
              sourceFile: 'maps.json',
              itemId: map.id,
              field: 'edges',
              message: `地图 [${map.name}] 路径起点 [${edge.fromNodeId}] 不存在于全局 maps.json 节点列表中`,
              severity: 'error'
            });
          }
          if (!hasTo) {
            errors.push({
              id: `map-${map.id}-edge-to-${edge.toNodeId || edgeIdx}`,
              sourceFile: 'maps.json',
              itemId: map.id,
              field: 'edges',
              message: `地图 [${map.name}] 路径终点 [${edge.toNodeId}] 不存在于全局 maps.json 节点列表中`,
              severity: 'error'
            });
          }
          if (hasFrom && hasTo) {
            if (edge.fromNodeId === edge.toNodeId) {
              errors.push({
                id: `map-${map.id}-edge-self-${edgeIdTrimmed || edgeIdx}`,
                sourceFile: 'maps.json',
                itemId: map.id,
                field: 'edges',
                message: `地图 [${map.name}] 路径边 [${edgeIdTrimmed || `#${edgeIdx + 1}`}] 起点与终点不能为同一节点 [${edge.fromNodeId}]`,
                severity: 'error'
              });
            } else if (edgeIdTrimmed) {
              adjacency.get(edge.fromNodeId)?.add(edge.toNodeId);
              adjacency.get(edge.toNodeId)?.add(edge.fromNodeId);
            }
          }
        }
      }

      if (lookups.nodes.size > 0) {
        const startAnchorId = 'node.yunxi-village';
        if (!lookups.nodes.has(startAnchorId)) {
          errors.push({
            id: 'map-missing-start-anchor',
            sourceFile: 'maps.json',
            field: 'nodes',
            message: `全局 maps.json 缺少起始锚点节点 [${startAnchorId}]，无法校验世界图连通性`,
            severity: 'error'
          });
        } else {
          const visited = new Set<string>([startAnchorId]);
          const queue: string[] = [startAnchorId];
          while (queue.length > 0) {
            const cur = queue.shift()!;
            for (const neighbor of adjacency.get(cur) || []) {
              if (!visited.has(neighbor)) {
                visited.add(neighbor);
                queue.push(neighbor);
              }
            }
          }
          for (const [nodeId, nodeInfo] of lookups.nodes.entries()) {
            if (!visited.has(nodeId)) {
              errors.push({
                id: `map-${nodeInfo.mapId}-node-unreachable-${nodeId}`,
                sourceFile: 'maps.json',
                itemId: nodeInfo.mapId,
                field: 'edges',
                message: `地图 [${nodeInfo.mapName}] 节点 [${nodeInfo.name} (${nodeId})] 无法从起始村 [${startAnchorId}] 经有效无向路径连通到达`,
                severity: 'error'
              });
            }
          }
        }
      }
    }

    if (configs['equipment.json']) {
      for (const eq of configs['equipment.json']) {
        if (eq.enhanceProtectionItems) {
          for (const pid of eq.enhanceProtectionItems) {
            if (pid && !lookups.items.has(pid) && !lookups.equipment.has(pid)) {
              errors.push({
                id: `eq-${eq.id}-prot-${pid}`,
                sourceFile: 'equipment.json',
                itemId: eq.id,
                field: 'enhanceProtectionItems',
                message: `装备 [${eq.name}] 强化保底道具 [${pid}] 不存在于 items.json 或 equipment.json`,
                severity: 'error'
              });
            }
          }
        }
      }
    }

    return errors;
  }, [configs, lookups]);

  // 更新配置并标记 dirty
  const updateConfig = useCallback(<K extends ConfigFileName>(
    filename: K,
    updater: (prev: AllGameConfigFiles[K]) => AllGameConfigFiles[K]
  ) => {
    editedDuringSave.current?.add(filename);
    setConfigs(prev => {
      if (!prev) return prev;
      const updated = updater(prev[filename]);
      return {
        ...prev,
        [filename]: updated
      };
    });
    setDirtyFiles(prev => {
      if (prev.has(filename)) return prev;
      const next = new Set(prev);
      next.add(filename);
      return next;
    });
  }, []);

  const save = useCallback(async (single?: ConfigFileName): Promise<boolean> => {
    if (editedDuringSave.current || pendingLoad.current || !configs || !originalConfigs || !revisions.current) return false;
    const names = single ? [single].filter(name => dirtyFiles.has(name)) : [...dirtyFiles];
    if (!names.length) return true;
    const edited = new Set<ConfigFileName>();
    editedDuringSave.current = edited;
    setSaving(true);
    try {
      const files = prepareChanges(configs, originalConfigs, names);
      const res = single
        ? await saveSingleConfigFile(single, files[single]!, revisions.current[single])
        : await saveAllConfigFiles(files, revisions.current);
      if (!res.ok || !res.revisions) {
        alert('保存失败：' + (res.error || '未收到保存版本'));
        return false;
      }
      revisions.current = { ...revisions.current, ...res.revisions };
      setOriginalConfigs(previous => previous && { ...previous, ...files });
      setDirtyFiles(current => remainingChanges(current, names, edited));
      setBackendValidationResult(null);
      return true;
    } catch (e: any) {
      alert('保存发生异常：' + e.message);
      return false;
    } finally {
      editedDuringSave.current = null;
      setSaving(false);
    }
  }, [configs, dirtyFiles, originalConfigs]);

  const saveCurrentFile = useCallback(() => save(activeFile), [activeFile, save]);
  const saveAllFiles = useCallback(() => save(), [save]);

  // 放弃单文件修改
  const resetCurrentFile = useCallback(() => {
    if (editedDuringSave.current || !originalConfigs || !dirtyFiles.has(activeFile)) return;
    if (!confirm(`确认放弃 ${activeFile} 未保存的改动？`)) return;
    setConfigs(prev => {
      if (!prev) return prev;
      return {
        ...prev,
        [activeFile]: structuredClone(originalConfigs[activeFile])
      };
    });
    setDirtyFiles(prev => {
      const next = new Set(prev);
      next.delete(activeFile);
      return next;
    });
  }, [activeFile, originalConfigs, dirtyFiles]);

  // 触发后端领域校验
  const runFullValidation = useCallback(async () => {
    const target = revisions.current;
    try {
      setValidating(true);
      const res = await validateDomainConfigs();
      if (target === revisions.current) setBackendValidationResult(res);
    } catch (e: any) {
      if (target === revisions.current) setBackendValidationResult({ ok: false, error: e.message });
    } finally {
      setValidating(false);
    }
  }, []);

  // 触发快照备份
  const triggerBackup = useCallback(async (): Promise<boolean> => {
    try {
      setBackingUp(true);
      const res = await createConfigBackup();
      if (res.ok) {
        alert(res.message || '备份成功');
        return true;
      }
      alert('备份失败: ' + res.error);
      return false;
    } catch (e: any) {
      alert('备份异常: ' + e.message);
      return false;
    } finally {
      setBackingUp(false);
    }
  }, []);

  return (
    <ConfigContext.Provider
      value={{
        loading,
        error,
        configs,
        dirtyFiles,
        activeFile,
        setActiveFile,
        lookups,
        validationErrors,
        backendValidationResult,
        validating,
        updateConfig,
        saveCurrentFile,
        saveAllFiles,
        resetCurrentFile,
        saving,
        backingUp,
        reloadAllConfigs: loadData,
        runFullValidation,
        triggerBackup
      }}
    >
      {children}
    </ConfigContext.Provider>
  );
}

/** 消费全局配置状态的唯一入口；在 ConfigProvider 之外调用会抛错，防止拿到空 context 静默失效。 */
export function useConfigContext() {
  const context = useContext(ConfigContext);
  if (!context) {
    throw new Error('useConfigContext must be used within a ConfigProvider');
  }
  return context;
}

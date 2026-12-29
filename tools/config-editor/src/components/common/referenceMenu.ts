import type { GlobalLookups } from '../../context/ConfigContext';

export type ReferenceKind = 'item' | 'itemOnly' | 'ability' | 'monster' | 'encounter' | 'action' | 'node' | 'dungeon' | 'building';

interface Option {
  id: string;
  title: string;
  subtitle: string;
  badge?: string;
  badgeColor: string;
}

function createOptions(lookups: GlobalLookups, kind: ReferenceKind): Option[] {
  switch (kind) {
    case 'itemOnly':
      return lookups.itemList.map(i => ({
        id: i.id,
        title: i.name,
        subtitle: `T${i.tier || 1} · ${i.category || i.kind || '物品'}`,
        badge: i.kind,
        badgeColor: 'bg-emerald-500/10 text-emerald-300 border-emerald-500/20'
      }));
    case 'item':
      return [
        ...referenceOptions(lookups, 'itemOnly').options,
        ...lookups.equipmentList.map(eq => ({
          id: eq.id,
          title: eq.name,
          subtitle: `Lv.${eq.level || 1} · ${eq.slot || '装备'}`,
          badge: 'equipment',
          badgeColor: 'bg-purple-500/10 text-purple-300 border-purple-500/20'
        }))
      ];
    case 'ability':
      return lookups.abilityList.map(a => ({
        id: a.id,
        title: a.name,
        subtitle: `${a.style || '五行'} · ${a.category || '物理'} · ${a.element || '无'}`,
        badge: a.style,
        badgeColor: 'bg-indigo-500/10 text-indigo-300 border-indigo-500/20'
      }));
    case 'monster':
      return lookups.monsterList.map(m => ({
        id: m.id,
        title: m.name,
        subtitle: `Lv.${m.level || 1} · ${m.rank || 'minion'}`,
        badge: m.rank,
        badgeColor: 'bg-rose-500/10 text-rose-300 border-rose-500/20'
      }));
    case 'encounter':
      return lookups.encounterList.map(e => ({
        id: e.id,
        title: e.name,
        subtitle: `遭遇战 · ${e.bossCount ? `包含 ${e.bossCount} 位首领` : '普通怪物群'}`,
        badge: '遭遇',
        badgeColor: 'bg-amber-500/10 text-amber-300 border-amber-500/20'
      }));
    case 'action':
      return lookups.actionList.map(a => ({
        id: a.id,
        title: a.name,
        subtitle: `类型: ${a.type || '常规'}`,
        badge: a.type,
        badgeColor: 'bg-cyan-500/10 text-cyan-300 border-cyan-500/20'
      }));
    case 'node':
      return lookups.nodeList.map(n => ({
        id: n.id,
        title: n.name,
        subtitle: `${n.mapName} · (${n.x}, ${n.y})`,
        badge: n.mapId,
        badgeColor: 'bg-blue-500/10 text-blue-300 border-blue-500/20'
      }));
    case 'dungeon':
      return lookups.dungeonList.map(d => ({
        id: d.id,
        title: d.name,
        subtitle: `秘境副本${d.baseLevel ? ` · Lv.${d.baseLevel}` : ''}${d.nodeId ? ` · ${d.nodeId}` : ''}`,
        badge: d.tier ? `T${d.tier}` : '秘境',
        badgeColor: 'bg-purple-500/10 text-purple-300 border-purple-500/20'
      }));
    case 'building':
      return lookups.buildingList.map(b => ({
        id: b.id,
        title: b.name,
        subtitle: `公共建筑${b.category ? ` · ${b.category}` : ''}`,
        badge: b.category || '建筑',
        badgeColor: 'bg-teal-500/10 text-teal-300 border-teal-500/20'
      }));
    default:
      return [];
  }
}

interface Index {
  options: Option[];
  byId: Map<string, Option>;
}

// 同一张配表可能有几十个掉落或技能选择器，每一份跨表快照只构建一次同类选项。
const indexes = new WeakMap<GlobalLookups, Map<ReferenceKind, Index>>();

export function referenceOptions(lookups: GlobalLookups, kind: ReferenceKind): Index {
  let groups = indexes.get(lookups);
  if (!groups) {
    groups = new Map();
    indexes.set(lookups, groups);
  }
  let index = groups.get(kind);
  if (!index) {
    const options = createOptions(lookups, kind);
    const byId = new Map<string, Option>();
    for (const option of options) if (!byId.has(option.id)) byId.set(option.id, option);
    index = { options, byId };
    groups.set(kind, index);
  }
  return index;
}

export function referenceMenuBounds(
  anchor: Pick<DOMRect, 'left' | 'width' | 'top' | 'bottom'>,
  viewport: Pick<VisualViewport, 'offsetLeft' | 'offsetTop' | 'width' | 'height'>,
) {
  const margin = 8;
  const gap = 6;
  const x = viewport.offsetLeft + margin;
  const y = viewport.offsetTop + margin;
  const availableWidth = Math.max(0, viewport.width - 2 * margin);
  const availableHeight = Math.max(0, viewport.height - 2 * margin);
  const width = Math.min(availableWidth, Math.max(anchor.width, 340));
  const left = Math.max(x, Math.min(anchor.left, x + availableWidth - width));
  const above = anchor.top - y - gap;
  const below = y + availableHeight - anchor.bottom - gap;
  // 软键盘挤压或触发器滚出可见区时，优先保留搜索框和可滚动的结果列表。
  if (above < 0 || below < 0 || Math.max(above, below) < 144) {
    return { left, width, top: y, maxHeight: Math.min(288, availableHeight), flip: false };
  }
  const flip = below < 288 && above > below;
  return {
    left, width, top: flip ? anchor.top - gap : anchor.bottom + gap,
    maxHeight: Math.min(288, flip ? above : below), flip,
  };
}

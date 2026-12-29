// ==============================================================================
// 文件名称: MapsEditor.tsx
// 主要职责: 现代扁平化 maps.json 专属编辑器，支持大地图元数据、节点与路径网络
// ==============================================================================

import { useState, useMemo } from 'react';
import { useConfigContext } from '../../context/ConfigContext';
import type { WorldMapDefinition, WorldMapNodeDefinition, WorldMapEdgeDefinition, WorldMapEntityDefinition } from '../../types/config';
import { BUILDABLE_TEMPLATES } from '../../types/enums';
import { EnumSelect } from '../common/EnumSelect';
import { NumberInput } from '../common/NumberInput';
import { MultiReferenceSelect } from '../common/ReferenceSelect';

/** maps.json 编辑器：管理大地图元数据、区域节点（行动/遭遇/建筑挂载点）与路径网络；删除节点时联动清理相关边，防止留下悬空死链。 */
export function MapsEditor() {
  const { configs, updateConfig } = useConfigContext();
  const maps = configs?.['maps.json'] || [];

  const [selectedMapId, setSelectedMapId] = useState<string>(maps[0]?.id || '');
  const [selectedNodeId, setSelectedNodeId] = useState<string>('');
  const [activeTab, setActiveTab] = useState<'nodes' | 'edges'>('nodes');

  // 当前正在编辑的地图
  const currentMap = useMemo(() => {
    return maps.find(m => m.id === selectedMapId) || maps[0];
  }, [maps, selectedMapId]);

  // 当前选中的节点
  const currentNode = useMemo(() => {
    if (!currentMap) return null;
    return currentMap.nodes.find(n => n.id === selectedNodeId) || currentMap.nodes[0];
  }, [currentMap, selectedNodeId]);

  const handleUpdateMap = (patch: Partial<WorldMapDefinition>) => {
    if (!currentMap) return;
    const targetMapId = currentMap.id;
    updateConfig('maps.json', prev =>
      prev.map(m => (m.id === targetMapId ? { ...m, ...patch } : m))
    );
    if (patch.id !== undefined && patch.id !== targetMapId) {
      setSelectedMapId(patch.id);
    }
  };

  const handleRenameNode = (oldId: string, nextId: string) => {
    if (!currentMap || nextId === oldId) return;
    const targetMapId = currentMap.id;
    updateConfig('maps.json', prev =>
      prev.map(m => {
        const nextNodes =
          m.id === targetMapId
            ? m.nodes.map(n => (n.id === oldId ? { ...n, id: nextId } : n))
            : m.nodes;
        const hasEdgeRef = (m.edges || []).some(
          e => e.fromNodeId === oldId || e.toNodeId === oldId
        );
        const nextEdges = hasEdgeRef
          ? (m.edges || []).map(e => ({
              ...e,
              fromNodeId: e.fromNodeId === oldId ? nextId : e.fromNodeId,
              toNodeId: e.toNodeId === oldId ? nextId : e.toNodeId
            }))
          : m.edges;
        if (nextNodes === m.nodes && nextEdges === m.edges) return m;
        return { ...m, nodes: nextNodes, edges: nextEdges };
      })
    );
    setSelectedNodeId(nextId);
  };

  const handleUpdateNode = (nodeId: string, patch: Partial<WorldMapNodeDefinition>) => {
    if (!currentMap) return;
    if (patch.id !== undefined && patch.id !== nodeId) {
      handleRenameNode(nodeId, patch.id);
      return;
    }
    const nextNodes = currentMap.nodes.map(n => (n.id === nodeId ? { ...n, ...patch } : n));
    handleUpdateMap({ nodes: nextNodes });
  };

  const handleAddNode = () => {
    if (!currentMap) return;
    const newId = `node.new-${Date.now().toString(36)}`;
    const newNode: WorldMapNodeDefinition = {
      id: newId,
      name: '新区域节点',
      description: '灵气缭绕的修行福地...',
      x: 100,
      y: 100,
      cultivationMultiplier: 1.0
    };
    handleUpdateMap({ nodes: [...currentMap.nodes, newNode] });
    setSelectedNodeId(newId);
  };

  const handleDeleteNode = (nodeId: string) => {
    if (!currentMap) return;
    if (!confirm(`确定要删除地图节点 [${nodeId}] 吗？相关的路径连线也将一并清理。`)) return;
    // 删除节点必须同步清理全图（含其他地图跨图界门边）引用它的边：残留悬空边会被 DataTool 判为「边端点不是已登记节点」而校验失败。
    const targetMapId = currentMap.id;
    const remainingNodes = currentMap.nodes.filter(n => n.id !== nodeId);
    updateConfig('maps.json', prev =>
      prev.map(m => {
        const hasDanglingEdge = (m.edges || []).some(
          e => e.fromNodeId === nodeId || e.toNodeId === nodeId
        );
        const cleanedEdges = hasDanglingEdge
          ? (m.edges || []).filter(e => e.fromNodeId !== nodeId && e.toNodeId !== nodeId)
          : m.edges;
        if (m.id === targetMapId) {
          return {
            ...m,
            nodes: m.nodes.filter(n => n.id !== nodeId),
            edges: cleanedEdges
          };
        }
        return hasDanglingEdge ? { ...m, edges: cleanedEdges } : m;
      })
    );
    setSelectedNodeId(remainingNodes[0]?.id || '');
  };

  const handleAddEdge = () => {
    if (!currentMap || currentMap.nodes.length < 2) {
      alert('地图至少需要 2 个节点才能创建路径连线');
      return;
    }
    const nextEdge: WorldMapEdgeDefinition = {
      id: `edge.new-${Date.now().toString(36)}`,
      fromNodeId: currentMap.nodes[0].id,
      toNodeId: currentMap.nodes[1].id,
      durationSeconds: 10
    };
    handleUpdateMap({ edges: [...(currentMap.edges || []), nextEdge] });
  };

  const handleUpdateEdge = (index: number, patch: Partial<WorldMapEdgeDefinition>) => {
    if (!currentMap) return;
    const nextEdges = [...(currentMap.edges || [])];
    nextEdges[index] = { ...nextEdges[index], ...patch };
    handleUpdateMap({ edges: nextEdges });
  };

  const handleDeleteEdge = (index: number) => {
    if (!currentMap) return;
    const nextEdges = (currentMap.edges || []).filter((_, i) => i !== index);
    handleUpdateMap({ edges: nextEdges });
  };

  return (
    <div className="editor-split flex-1 flex overflow-hidden h-full">
      {/* 左侧地图与节点列表栏 */}
      <div className="w-80 border-r border-zinc-800/80 bg-zinc-950 flex flex-col shrink-0 select-none">
        {/* 地图选择 */}
        <div className="p-3.5 border-b border-zinc-800/80 flex flex-col gap-2.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-zinc-300">当前地图</span>
            <span className="text-[11px] text-zinc-500 font-mono">共 {maps.length} 幅</span>
          </div>
          <select
            value={currentMap?.id || ''}
            onChange={e => setSelectedMapId(e.target.value)}
            className="w-full bg-zinc-900 border border-zinc-800 rounded-lg px-3 py-1.5 text-xs text-zinc-100 outline-none focus:border-indigo-500"
          >
            {maps.map(m => (
              <option key={m.id} value={m.id}>
                {m.name} ({m.id})
              </option>
            ))}
          </select>

          {/* 切换节点 / 连线 Tab */}
          <div className="flex p-0.5 bg-zinc-900 border border-zinc-800 rounded-lg mt-0.5">
            <button
              type="button"
              onClick={() => setActiveTab('nodes')}
              className={`flex-1 py-1 text-xs font-medium rounded-md transition-all ${
                activeTab === 'nodes' ? 'bg-zinc-800 text-zinc-100 shadow-sm' : 'text-zinc-500 hover:text-zinc-300'
              }`}
            >
              区域节点 ({currentMap?.nodes.length || 0})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('edges')}
              className={`flex-1 py-1 text-xs font-medium rounded-md transition-all ${
                activeTab === 'edges' ? 'bg-zinc-800 text-zinc-100 shadow-sm' : 'text-zinc-500 hover:text-zinc-300'
              }`}
            >
              路径网络 ({currentMap?.edges?.length || 0})
            </button>
          </div>
        </div>

        {/* 节点列表 */}
        {activeTab === 'nodes' ? (
          <div className="flex-1 flex flex-col overflow-hidden">
            <div className="p-2.5 border-b border-zinc-800/80 flex items-center justify-between">
              <span className="text-[11px] text-zinc-500 font-medium">区域列表</span>
              <button
                type="button"
                data-edit-entry
                onClick={handleAddNode}
                className="px-2 py-0.5 bg-indigo-600 hover:bg-indigo-500 text-white font-medium text-xs rounded-md transition-colors"
              >
                + 新增节点
              </button>
            </div>
            <div className="flex-1 overflow-y-auto divide-y divide-zinc-800/40 p-1.5">
              {currentMap?.nodes.map(node => {
                const isSelected = node.id === currentNode?.id;
                return (
                  <button
                    type="button"
                    data-edit-entry
                    aria-pressed={isSelected}
                    key={node.id}
                    onClick={() => setSelectedNodeId(node.id)}
                    className={`p-3 rounded-xl cursor-pointer flex flex-col gap-0.5 transition-all duration-150 ${
                      isSelected
                        ? 'bg-zinc-900 border border-zinc-700/80 shadow-sm'
                        : 'hover:bg-zinc-900/50 border border-transparent'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className={`text-xs font-semibold truncate ${isSelected ? 'text-white' : 'text-zinc-200'}`}>
                        {node.name}
                      </span>
                      <span className="text-[10px] text-zinc-500 font-mono">
                        ({node.x}, {node.y})
                      </span>
                    </div>
                    <span className="text-[11px] text-zinc-500 font-mono truncate">{node.id}</span>
                  </button>
                );
              })}
            </div>
          </div>
        ) : (
          <div className="flex-1 flex flex-col overflow-hidden">
            <div className="p-2.5 border-b border-zinc-800/80 flex items-center justify-between">
              <span className="text-[11px] text-zinc-500 font-medium">连线网络</span>
              <button
                type="button"
                onClick={handleAddEdge}
                className="px-2 py-0.5 bg-indigo-600 hover:bg-indigo-500 text-white font-medium text-xs rounded-md transition-colors"
              >
                + 添加路径
              </button>
            </div>
            <div className="flex-1 overflow-y-auto divide-y divide-zinc-800/40 p-2 flex flex-col gap-2">
              {(currentMap?.edges || []).map((edge, idx) => (
                <div key={idx} className="p-3 bg-zinc-900/90 border border-zinc-800 rounded-xl flex flex-col gap-2 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-indigo-300">路径 #{idx + 1}</span>
                    <button
                      type="button"
                      onClick={() => handleDeleteEdge(idx)}
                      className="text-zinc-500 hover:text-rose-400 leading-none"
                    >
                      ✕
                    </button>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-zinc-500 text-xs shrink-0">路径 ID:</span>
                    <input
                      type="text"
                      value={edge.id}
                      onChange={e => handleUpdateEdge(idx, { id: e.target.value })}
                      placeholder="edge.xxx（引擎要求非空）"
                      className="flex-1 bg-zinc-950 border border-zinc-800 focus:border-indigo-500 rounded-md px-2.5 py-0.5 text-xs font-mono text-zinc-100 outline-none"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <select
                      value={edge.fromNodeId}
                      onChange={e => handleUpdateEdge(idx, { fromNodeId: e.target.value })}
                      className="bg-zinc-950 border border-zinc-800 rounded-md px-2 py-1 text-xs text-zinc-200"
                    >
                      {maps.map(m => (
                        <optgroup key={m.id} label={`起点 · ${m.name}`}>
                          {(m.nodes || []).map(n => (
                            <option key={n.id} value={n.id}>{n.name}</option>
                          ))}
                        </optgroup>
                      ))}
                    </select>

                    <select
                      value={edge.toNodeId}
                      onChange={e => handleUpdateEdge(idx, { toNodeId: e.target.value })}
                      className="bg-zinc-950 border border-zinc-800 rounded-md px-2 py-1 text-xs text-zinc-200"
                    >
                      {maps.map(m => (
                        <optgroup key={m.id} label={`终点 · ${m.name}`}>
                          {(m.nodes || []).map(n => (
                            <option key={n.id} value={n.id}>{n.name}</option>
                          ))}
                        </optgroup>
                      ))}
                    </select>
                  </div>
                  <div className="flex items-center gap-2 pt-1">
                    <span className="text-zinc-500 text-xs">赶路耗时 (秒):</span>
                    <input
                      type="number"
                      min={1}
                      value={edge.durationSeconds}
                      onChange={e => handleUpdateEdge(idx, { durationSeconds: parseFloat(e.target.value) || 1 })}
                      className="w-20 bg-zinc-950 border border-zinc-800 focus:border-indigo-500 rounded-md px-2.5 py-0.5 text-xs text-right font-mono text-zinc-100 outline-none"
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* 右侧详细编辑表单 */}
      {currentMap && (
        <div className="flex-1 overflow-y-auto p-8 flex flex-col gap-6 bg-zinc-950">
          {/* 大地图全局元数据卡片 */}
          <div className="p-5 bg-zinc-900/40 border border-zinc-800/80 rounded-2xl flex flex-col gap-4">
            <div className="flex items-center gap-3">
              <h2 className="text-lg font-bold text-zinc-100 tracking-tight">地图: {currentMap.name}</h2>
              <span className="text-xs text-zinc-500 font-mono bg-zinc-900 px-2.5 py-0.5 rounded-md border border-zinc-800">
                {currentMap.id}
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="flex flex-col gap-1.5">
                <label className="text-xs font-medium text-zinc-300 tracking-tight">地图 ID</label>
                <input
                  type="text"
                  value={currentMap.id}
                  onChange={e => handleUpdateMap({ id: e.target.value })}
                  className="w-full bg-zinc-900/90 border border-zinc-800 focus:border-indigo-500 rounded-lg px-3 py-1.5 font-mono text-sm text-zinc-100 outline-none"
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <label className="text-xs font-medium text-zinc-300 tracking-tight">地图名称</label>
                <input
                  type="text"
                  value={currentMap.name}
                  onChange={e => handleUpdateMap({ name: e.target.value })}
                  className="w-full bg-zinc-900/90 border border-zinc-800 focus:border-indigo-500 rounded-lg px-3 py-1.5 text-sm font-semibold text-zinc-100 outline-none"
                />
              </div>

              <NumberInput
                label="背景随机种子 (BackgroundSeed)"
                value={currentMap.backgroundSeed}
                onChange={v => handleUpdateMap({ backgroundSeed: v })}
              />

              <div className="md:col-span-3 flex flex-col gap-1.5">
                <label className="text-xs font-medium text-zinc-300 tracking-tight">世界观生态描述</label>
                <textarea
                  rows={2}
                  value={currentMap.description || ''}
                  onChange={e => handleUpdateMap({ description: e.target.value })}
                  className="w-full bg-zinc-900/90 border border-zinc-800 focus:border-indigo-500 rounded-lg px-3 py-2 text-xs text-zinc-200 outline-none"
                />
              </div>
            </div>
          </div>

          {/* 节点详细编辑卡片 */}
          {currentNode && activeTab === 'nodes' && (
            <div className="p-5 bg-zinc-900/40 border border-zinc-800/80 rounded-2xl flex flex-col gap-5">
              <div className="flex items-center justify-between pb-3 border-b border-zinc-800/80">
                <div className="flex items-center gap-3">
                  <h3 className="text-sm font-bold text-zinc-100 tracking-tight">节点: {currentNode.name}</h3>
                  <span className="text-xs text-zinc-500 font-mono bg-zinc-900 px-2.5 py-0.5 rounded-md border border-zinc-800">
                    {currentNode.id}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => handleDeleteNode(currentNode.id)}
                  className="px-3 py-1 bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/30 text-xs font-medium text-rose-300 rounded-lg transition-colors"
                >
                  删除此节点
                </button>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
                <div className="flex flex-col gap-1.5">
                  <label className="text-xs font-medium text-zinc-300 tracking-tight">节点 ID</label>
                  <input
                    type="text"
                    value={currentNode.id}
                    onChange={e => handleUpdateNode(currentNode.id, { id: e.target.value })}
                    className="w-full bg-zinc-900/90 border border-zinc-800 focus:border-indigo-500 rounded-lg px-3 py-1.5 font-mono text-sm text-zinc-100 outline-none"
                  />
                </div>

                <div className="flex flex-col gap-1.5">
                  <label className="text-xs font-medium text-zinc-300 tracking-tight">节点名称</label>
                  <input
                    type="text"
                    value={currentNode.name}
                    onChange={e => handleUpdateNode(currentNode.id, { name: e.target.value })}
                    className="w-full bg-zinc-900/90 border border-zinc-800 focus:border-indigo-500 rounded-lg px-3 py-1.5 text-sm font-semibold text-zinc-100 outline-none"
                  />
                </div>

                <NumberInput
                  label="大地图 X 坐标"
                  value={currentNode.x}
                  onChange={v => handleUpdateNode(currentNode.id, { x: v ?? 0 })}
                  step={10}
                />

                <NumberInput
                  label="大地图 Y 坐标"
                  value={currentNode.y}
                  onChange={v => handleUpdateNode(currentNode.id, { y: v ?? 0 })}
                  step={10}
                />

                <NumberInput
                  label="灵气浓度倍率 (CultivationMultiplier)"
                  description="1.0 为基准 100%"
                  value={currentNode.cultivationMultiplier}
                  onChange={v => handleUpdateNode(currentNode.id, { cultivationMultiplier: v })}
                  step={0.1}
                  unit="×"
                />

                <EnumSelect
                  label="可建模板 (BuildableTemplate)"
                  description="与 BuildableList 二选一；皆空则不可建造"
                  value={currentNode.buildableTemplate}
                  options={BUILDABLE_TEMPLATES}
                  onChange={v => handleUpdateNode(currentNode.id, { buildableTemplate: v })}
                  clearLabel="— 不可建造 —"
                />

                <NumberInput
                  label="神识感知门槛 (Requirements.Consciousness)"
                  description="隐藏秘境节点需玩家有效神识高于此值方可感知"
                  value={currentNode.requirements?.consciousness}
                  min={0}
                  step={1}
                  onChange={v => {
                    const prevReq = currentNode.requirements ? { ...currentNode.requirements } : {};
                    if (v === undefined || v === null || Number.isNaN(v)) {
                      delete prevReq.consciousness;
                    } else {
                      prevReq.consciousness = Math.max(0, Math.floor(v));
                    }
                    handleUpdateNode(currentNode.id, {
                      requirements: Object.keys(prevReq).length > 0 ? prevReq : undefined,
                    });
                  }}
                />

                <div className="flex flex-col justify-end gap-1.5 pb-1">
                  <label className="inline-flex items-center gap-2.5 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={Boolean(currentNode.hidden)}
                      onChange={e =>
                        handleUpdateNode(currentNode.id, {
                          hidden: e.target.checked ? true : undefined,
                        })
                      }
                      className="w-4 h-4 rounded border-zinc-700 bg-zinc-900 text-indigo-500 focus:ring-indigo-500/30"
                    />
                    <span className="text-xs font-medium text-zinc-200">隐藏秘境节点 (Hidden)</span>
                  </label>
                  <span className="text-[11px] text-zinc-500">启用后未达神识门槛前在世界地图迷雾中隐匿</span>
                </div>

                <div className="md:col-span-3 flex flex-col gap-1.5">
                  <label className="text-xs font-medium text-zinc-300 tracking-tight">区域生态描述</label>
                  <input
                    type="text"
                    value={currentNode.description || ''}
                    onChange={e => handleUpdateNode(currentNode.id, { description: e.target.value })}
                    className="w-full bg-zinc-900/90 border border-zinc-800 focus:border-indigo-500 rounded-lg px-3 py-1.5 text-xs text-zinc-200 outline-none"
                  />
                </div>
              </div>

              {/* 节点卡片展示覆盖（StaticGameCatalogMapper 投影字段） */}
              <div className="grid grid-cols-2 md:grid-cols-4 gap-4 pt-2 border-t border-zinc-800/80">
                <NumberInput
                  label="展示预算下限 (MinBudget)"
                  value={currentNode.minBudget}
                  onChange={v => handleUpdateNode(currentNode.id, { minBudget: v })}
                  min={0}
                />
                <NumberInput
                  label="展示预算上限 (MaxBudget)"
                  value={currentNode.maxBudget}
                  onChange={v => handleUpdateNode(currentNode.id, { maxBudget: v })}
                  min={0}
                />
                <NumberInput
                  label="展示精英间隔 (EliteInterval)"
                  value={currentNode.eliteInterval}
                  onChange={v => handleUpdateNode(currentNode.id, { eliteInterval: v })}
                  min={0}
                />
                <NumberInput
                  label="展示首领间隔 (BossInterval)"
                  value={currentNode.bossInterval}
                  onChange={v => handleUpdateNode(currentNode.id, { bossInterval: v })}
                  min={0}
                />
              </div>

              {/* 关联可用行动与遭遇 */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-5 pt-2 border-t border-zinc-800/80">
                <MultiReferenceSelect
                  kind="action"
                  label="该节点可用行动 (AvailableActionIds)"
                  description="在当前地图节点允许执行的采集/打坐/历练行动"
                  values={currentNode.availableActionIds}
                  onChange={ids => handleUpdateNode(currentNode.id, { availableActionIds: ids.length > 0 ? ids : undefined })}
                  placeholder="+ 添加允许执行的行动..."
                />

                <MultiReferenceSelect
                  kind="encounter"
                  label="该节点包含遭遇战 (EncounterIds)"
                  description="在当前地图节点探索或历练时可触发的秘境遭遇"
                  values={currentNode.encounterIds}
                  onChange={ids => handleUpdateNode(currentNode.id, { encounterIds: ids.length > 0 ? ids : undefined })}
                  placeholder="+ 添加关联的秘境遭遇..."
                />

                <MultiReferenceSelect
                  kind="dungeon"
                  label="该节点关联秘境副本 (DungeonIds)"
                  description="在当前地图节点可开启的十波制追忆秘境副本"
                  values={currentNode.dungeonIds}
                  onChange={ids => handleUpdateNode(currentNode.id, { dungeonIds: ids.length > 0 ? ids : undefined })}
                  placeholder="+ 添加关联的秘境副本..."
                />

                <MultiReferenceSelect
                  kind="building"
                  label="自定义可建建筑白名单 (BuildableList)"
                  description="显式指定允许建造的公共建筑 ID（配置后优先于 BuildableTemplate）"
                  values={currentNode.buildableList}
                  onChange={ids => handleUpdateNode(currentNode.id, { buildableList: ids.length > 0 ? ids : undefined })}
                  placeholder="+ 添加允许建造的公共建筑..."
                />
              </div>

              {/* 节点 NPC 与建筑实体（对象数组：id/name/kind/description/effect） */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-5 pt-2 border-t border-zinc-800/80">
                <NodeEntityListEditor
                  label="节点 NPC (Npcs)"
                  entityKind="npc"
                  entities={currentNode.npcs}
                  onChange={list => handleUpdateNode(currentNode.id, { npcs: list })}
                />

                <NodeEntityListEditor
                  label="节点建筑 (Buildings)"
                  entityKind="building"
                  entities={currentNode.buildings}
                  onChange={list => handleUpdateNode(currentNode.id, { buildings: list })}
                />
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// 节点 NPC / 建筑实体列表编辑器：实体为对象数组 {id, name, kind, description, effect}
// kind 固定为传入的 entityKind，保证与 ReadEntities 的实体分类口径一致
function NodeEntityListEditor({
  label,
  entityKind,
  entities = [],
  onChange
}: {
  label: string;
  entityKind: 'npc' | 'building';
  entities?: WorldMapEntityDefinition[];
  onChange: (entities: WorldMapEntityDefinition[] | undefined) => void;
}) {
  const currentEntities = entities || [];

  const handleAdd = () => {
    const next: WorldMapEntityDefinition = {
      id: `${entityKind}.new-${Date.now().toString(36)}`,
      name: entityKind === 'npc' ? '新 NPC' : '新建筑',
      kind: entityKind,
      description: '',
      effect: ''
    };
    onChange([...currentEntities, next]);
  };

  const handleUpdate = (index: number, patch: Partial<WorldMapEntityDefinition>) => {
    const next = [...currentEntities];
    next[index] = { ...next[index], ...patch };
    onChange(next);
  };

  const handleRemove = (index: number) => {
    const next = currentEntities.filter((_, i) => i !== index);
    onChange(next.length > 0 ? next : undefined);
  };

  const inputCls =
    'w-full bg-zinc-950 border border-zinc-800 focus:border-indigo-500 rounded-md px-2.5 py-1 text-xs text-zinc-100 outline-none';

  return (
    <div className="p-4 bg-zinc-900/60 border border-zinc-800/80 rounded-xl flex flex-col gap-3">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <label className="text-xs font-semibold text-zinc-200 tracking-tight">{label}</label>
          <span className="px-2 py-0.5 text-[10px] font-mono font-medium rounded-full bg-zinc-800 text-zinc-400">
            {currentEntities.length} 项
          </span>
        </div>
      </div>

      <div className="flex flex-col gap-2.5">
        {currentEntities.map((entity, idx) => (
          <div
            key={idx}
            className="p-3 bg-zinc-900/90 border border-zinc-800 rounded-lg flex flex-col gap-2 text-xs hover:border-zinc-700 transition-colors"
          >
            <div className="flex items-center justify-between">
              <span className="font-semibold text-zinc-300">{entity.name || entity.id || `实体 #${idx + 1}`}</span>
              <button
                type="button"
                onClick={() => handleRemove(idx)}
                className="text-zinc-500 hover:text-rose-400 p-1 hover:bg-zinc-800 rounded transition-colors text-sm leading-none"
              >
                ✕
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
              <input
                type="text"
                value={entity.id}
                onChange={e => handleUpdate(idx, { id: e.target.value })}
                placeholder={`${entityKind}.xxx 唯一 ID`}
                className={`${inputCls} font-mono`}
              />
              <input
                type="text"
                value={entity.name || ''}
                onChange={e => handleUpdate(idx, { name: e.target.value })}
                placeholder="显示名称"
                className={inputCls}
              />
              <input
                type="text"
                value={entity.description || ''}
                onChange={e => handleUpdate(idx, { description: e.target.value })}
                placeholder="背景描述"
                className={`${inputCls} md:col-span-2`}
              />
              <input
                type="text"
                value={entity.effect || ''}
                onChange={e => handleUpdate(idx, { effect: e.target.value })}
                placeholder="作用说明（effect）"
                className={`${inputCls} md:col-span-2`}
              />
            </div>
          </div>
        ))}
      </div>

      <button
        type="button"
        onClick={handleAdd}
        className="w-full py-2 bg-zinc-900/40 hover:bg-zinc-800/80 border border-dashed border-zinc-700 text-xs font-medium text-zinc-400 hover:text-indigo-300 rounded-lg transition-all duration-150 flex items-center justify-center gap-1.5"
      >
        <span>+ 添加{entityKind === 'npc' ? ' NPC' : '建筑'}实体</span>
      </button>
    </div>
  );
}

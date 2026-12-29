// ==============================================================================
// 文件名称: EquipmentEditor.tsx
// 主要职责: 现代扁平化 equipment.json 专属编辑器，支持部位过滤与三段式属性字典
// ==============================================================================

import { useState, useMemo } from 'react';
import { useConfigContext } from '../../context/ConfigContext';
import type { EquipmentConfig } from '../../types/config';
import {
  EQUIPMENT_BASE_STAT_METADATA_LIST,
  EQUIPMENT_FLAT_STAT_METADATA_LIST,
  EQUIPMENT_SLOTS,
  QIWU_STATS,
  TECHNIQUE_OPTIONS,
  TIER_OPTIONS
} from '../../types/enums';
import { EnumSelect } from '../common/EnumSelect';
import { NumberInput } from '../common/NumberInput';
import { MultiReferenceSelect } from '../common/ReferenceSelect';
import { StatDictEditor } from '../common/StatDictEditor';

/** equipment.json 编辑器：左侧按槽位/等阶过滤法宝，右侧编辑基础属性与三段式属性字典（百分比加成/固定点数/特殊机制点数 + 强化附加）。 */
export function EquipmentEditor() {
  const { configs, updateConfig } = useConfigContext();
  const equipment = configs?.['equipment.json'] || [];

  const [selectedId, setSelectedId] = useState<string>(equipment[0]?.id || '');
  const [filterSlot, setFilterSlot] = useState<string>('all');
  const [filterTier, setFilterTier] = useState<number | 'all'>('all');
  const [searchTerm, setSearchTerm] = useState<string>('');

  // 过滤列表
  const filteredEquipment = useMemo(() => {
    return equipment.filter(eq => {
      if (filterSlot !== 'all' && eq.slot !== filterSlot) return false;
      if (filterTier !== 'all' && eq.tier !== filterTier) return false;
      if (searchTerm.trim()) {
        const term = searchTerm.toLowerCase();
        return eq.id.toLowerCase().includes(term) || eq.name.toLowerCase().includes(term);
      }
      return true;
    });
  }, [equipment, filterSlot, filterTier, searchTerm]);

  // 当前正在编辑的装备
  const currentEquipment = useMemo(() => {
    return equipment.find(e => e.id === selectedId) || filteredEquipment[0];
  }, [equipment, selectedId, filteredEquipment]);

  const handleUpdate = (patch: Partial<EquipmentConfig>) => {
    if (!currentEquipment) return;
    updateConfig('equipment.json', prev =>
      prev.map(e => (e.id === currentEquipment.id ? { ...e, ...patch } : e))
    );
  };

  const handleAdd = () => {
    const newId = `equipment.new-${Date.now().toString(36)}`;
    const inheritedSourceFile = currentEquipment?._sourceFile || equipment[0]?._sourceFile;
    const newEquip: EquipmentConfig = {
      id: newId,
      name: '新法宝神兵',
      description: '',
      slot: 'weapon',
      level: 1,
      tier: 1,
      quality: 1,
      baseStatRatios: { physicalAttack: 0.2 },
      ...(inheritedSourceFile ? { _sourceFile: inheritedSourceFile } : {})
    };
    updateConfig('equipment.json', prev => [newEquip, ...prev]);
    setSelectedId(newId);
  };

  const handleClone = () => {
    if (!currentEquipment) return;
    const baseId = currentEquipment.id.startsWith('equipment.')
      ? currentEquipment.id
      : `equipment.${currentEquipment.id}`;
    const clonedId = `${baseId}-copy-${Date.now().toString(36).slice(-4)}`;
    const cloned: EquipmentConfig = {
      ...JSON.parse(JSON.stringify(currentEquipment)),
      id: clonedId,
      name: `${currentEquipment.name} (副本)`
    };
    updateConfig('equipment.json', prev => [cloned, ...prev]);
    setSelectedId(clonedId);
  };

  const handleDelete = () => {
    if (!currentEquipment) return;
    if (!confirm(`确定要删除装备 [${currentEquipment.name}] (${currentEquipment.id}) 吗？`)) return;
    updateConfig('equipment.json', prev => prev.filter(e => e.id !== currentEquipment.id));
    const remaining = equipment.filter(e => e.id !== currentEquipment.id);
    if (remaining.length > 0) setSelectedId(remaining[0].id);
  };

  return (
    <div className="editor-split flex-1 flex overflow-hidden h-full">
      {/* 左侧列表栏 */}
      <div className="w-80 border-r border-zinc-800/80 bg-zinc-950 flex flex-col shrink-0 select-none">
        <div className="p-3.5 border-b border-zinc-800/80 flex flex-col gap-2.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-zinc-300">法宝列表 ({filteredEquipment.length})</span>
            <button
              type="button"
              data-edit-entry
              onClick={handleAdd}
              className="px-2.5 py-1 bg-indigo-600 hover:bg-indigo-500 text-white font-medium text-xs rounded-lg transition-colors shadow-sm"
            >
              + 新增
            </button>
          </div>

          <div className="relative">
            <input
              type="text"
              placeholder="搜索名称 / ID..."
              value={searchTerm}
              onChange={e => setSearchTerm(e.target.value)}
              className="w-full bg-zinc-900 border border-zinc-800 focus:border-indigo-500 rounded-lg px-3 py-1.5 text-xs text-zinc-100 placeholder-zinc-500 outline-none transition-all"
            />
          </div>

          <div className="flex flex-wrap gap-1">
            <button
              type="button"
              onClick={() => setFilterSlot('all')}
              className={`px-2 py-0.5 text-[11px] font-medium rounded-md transition-all ${
                filterSlot === 'all'
                  ? 'bg-zinc-800 text-zinc-100'
                  : 'text-zinc-500 hover:text-zinc-300'
              }`}
            >
              全部位
            </button>
            {EQUIPMENT_SLOTS.map(s => (
              <button
                key={s.value}
                type="button"
                onClick={() => setFilterSlot(s.value)}
                className={`px-2 py-0.5 text-[11px] font-medium rounded-md transition-all ${
                  filterSlot === s.value
                    ? 'bg-purple-500/20 text-purple-300 border border-purple-500/30'
                    : 'text-zinc-500 hover:text-zinc-300'
                }`}
              >
                {s.label.split(' ')[0]}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2 pt-0.5">
            <span className="text-[11px] text-zinc-500 font-medium shrink-0">等阶:</span>
            <select
              value={String(filterTier)}
              onChange={e => setFilterTier(e.target.value === 'all' ? 'all' : parseInt(e.target.value))}
              className="w-full bg-zinc-900 border border-zinc-800 text-[11px] text-zinc-300 rounded-md px-2 py-1 outline-none focus:border-indigo-500"
            >
              <option value="all">全等阶 (T1~T12)</option>
              {TIER_OPTIONS.map(t => (
                <option key={t.value} value={t.value}>
                  T{t.value} {t.label.split('·')[1]}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* 列表项 */}
        <div className="flex-1 overflow-y-auto divide-y divide-zinc-800/40 p-1.5">
          {filteredEquipment.map(eq => {
            const isSelected = eq.id === currentEquipment?.id;
            const slotOpt = EQUIPMENT_SLOTS.find(s => s.value === eq.slot);
            return (
              <button
                type="button"
                data-edit-entry
                aria-pressed={isSelected}
                key={eq.id}
                onClick={() => setSelectedId(eq.id)}
                className={`p-3 rounded-xl cursor-pointer flex flex-col gap-1 transition-all duration-150 ${
                  isSelected
                    ? 'bg-zinc-900 border border-zinc-700/80 shadow-sm'
                    : 'hover:bg-zinc-900/50 border border-transparent'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className={`text-xs font-semibold truncate ${isSelected ? 'text-white' : 'text-zinc-200'}`}>
                    {eq.name}
                  </span>
                  {eq.tier && (
                    <span className="px-2 py-0.2 text-[10px] rounded-full bg-zinc-800 text-zinc-300 font-mono font-medium border border-zinc-700/50">
                      T{eq.tier}
                    </span>
                  )}
                </div>
                <div className="flex items-center justify-between text-[11px] text-zinc-500 font-mono">
                  <span className="truncate">{eq.id}</span>
                  {slotOpt && <span>{slotOpt.label.split(' ')[0]}</span>}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* 右侧详细编辑表单 */}
      {currentEquipment ? (
        <div className="flex-1 overflow-y-auto p-8 flex flex-col gap-6 bg-zinc-950">
          {/* 顶部操作 */}
          <div className="flex items-center justify-between pb-4 border-b border-zinc-800/80">
            <div className="flex items-center gap-3">
              <h2 className="text-lg font-bold text-zinc-100 tracking-tight">{currentEquipment.name}</h2>
              <span className="text-xs text-zinc-500 font-mono bg-zinc-900 px-2.5 py-0.5 rounded-md border border-zinc-800">
                {currentEquipment.id}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleClone}
                className="px-3 py-1.5 bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-xs font-medium text-zinc-300 rounded-lg transition-colors"
              >
                克隆复制
              </button>
              <button
                type="button"
                onClick={handleDelete}
                className="px-3 py-1.5 bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/30 text-xs font-medium text-rose-300 rounded-lg transition-colors"
              >
                删除
              </button>
            </div>
          </div>

          {/* 基础信息卡片 */}
          <div className="p-5 bg-zinc-900/40 border border-zinc-800/80 rounded-2xl flex flex-col gap-4">
            <h3 className="text-xs font-semibold text-zinc-300 uppercase tracking-wider">基础属性</h3>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="flex flex-col gap-1.5">
                <label className="text-xs font-medium text-zinc-300 tracking-tight">唯一标识符 (ID)</label>
                <input
                  type="text"
                  value={currentEquipment.id}
                  onChange={e => handleUpdate({ id: e.target.value })}
                  className="w-full bg-zinc-900/90 border border-zinc-800 focus:border-indigo-500 rounded-lg px-3 py-1.5 font-mono text-sm text-zinc-100 outline-none"
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <label className="text-xs font-medium text-zinc-300 tracking-tight">法宝名称 (Name)</label>
                <input
                  type="text"
                  value={currentEquipment.name || ''}
                  onChange={e => handleUpdate({ name: e.target.value })}
                  className="w-full bg-zinc-900/90 border border-zinc-800 focus:border-indigo-500 rounded-lg px-3 py-1.5 text-sm font-semibold text-zinc-100 outline-none"
                />
              </div>

              <EnumSelect
                label="装备槽位 (Slot)"
                value={currentEquipment.slot}
                options={EQUIPMENT_SLOTS}
                onChange={v => handleUpdate({ slot: v || 'weapon' })}
                allowClear={false}
              />

              <div className="md:col-span-3 flex flex-col gap-1.5">
                <label className="text-xs font-medium text-zinc-300 tracking-tight">法宝描述 (Description)</label>
                <textarea
                  rows={2}
                  value={currentEquipment.description || ''}
                  onChange={e => handleUpdate({ description: e.target.value })}
                  className="w-full bg-zinc-900/90 border border-zinc-800 focus:border-indigo-500 rounded-lg px-3 py-2 text-xs text-zinc-200 outline-none"
                />
              </div>

              <EnumSelect
                label="装备等阶 (Tier)"
                value={currentEquipment.tier}
                options={TIER_OPTIONS}
                onChange={v => handleUpdate({ tier: v })}
              />

              <NumberInput
                label="穿戴境界等级 (Level)"
                description="DataTool 强制正整数 >= 1"
                value={currentEquipment.level ?? 1}
                onChange={v => handleUpdate({ level: Math.max(1, Math.round(v ?? 1)) })}
                min={1}
                step={1}
              />

              <NumberInput
                label="品质等级 (Quality)"
                description="配表品质标签（0=凡品起）"
                value={currentEquipment.quality}
                onChange={v => handleUpdate({ quality: v })}
                min={0}
              />

              <div className="md:col-span-3">
                <MultiReferenceSelect
                  kind="item"
                  label="强化保级材料 (EnhanceProtectionItems)"
                  description="强化失败免掉级可消耗的材料或同名胚体 ID（存在于 items 或 equipment）"
                  values={currentEquipment.enhanceProtectionItems || []}
                  onChange={ids => handleUpdate({ enhanceProtectionItems: ids.length > 0 ? ids : undefined })}
                />
              </div>
            </div>
          </div>

          {/* 技艺工具加成卡片 */}
          <div className="p-5 bg-zinc-900/40 border border-zinc-800/80 rounded-2xl flex flex-col gap-4">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold text-zinc-300 uppercase tracking-wider">技艺工具加成 (TechniqueBonus)</h3>
              {currentEquipment.techniqueBonus ? (
                <button
                  type="button"
                  onClick={() => handleUpdate({ techniqueBonus: undefined })}
                  className="px-2.5 py-1 text-xs bg-rose-500/10 hover:bg-rose-500/20 text-rose-300 border border-rose-500/30 rounded-lg"
                >
                  移除技艺加成
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => handleUpdate({ techniqueBonus: { technique: 'gathering', speedRatio: 0.1 } })}
                  className="px-2.5 py-1 text-xs bg-indigo-600/20 hover:bg-indigo-600/30 text-indigo-300 border border-indigo-500/30 rounded-lg"
                >
                  + 启用技艺工具加成
                </button>
              )}
            </div>
            {currentEquipment.techniqueBonus && (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <EnumSelect
                  label="适用技艺 (Technique)"
                  value={currentEquipment.techniqueBonus.technique}
                  options={TECHNIQUE_OPTIONS}
                  allowClear={false}
                  onChange={tech => {
                    const nextTech = tech || 'gathering';
                    handleUpdate({
                      techniqueBonus: {
                        technique: nextTech,
                        speedRatio: currentEquipment.techniqueBonus?.speedRatio ?? 0.1,
                        ...(nextTech === 'enhancement' && currentEquipment.techniqueBonus?.enhancementSuccessBonus
                          ? { enhancementSuccessBonus: currentEquipment.techniqueBonus.enhancementSuccessBonus }
                          : {})
                      }
                    });
                  }}
                />
                <NumberInput
                  label="技艺速度倍率 (SpeedRatio)"
                  description="非负有限数（如 0.15 = +15% 速度）"
                  value={currentEquipment.techniqueBonus.speedRatio}
                  min={0}
                  step={0.01}
                  onChange={v =>
                    handleUpdate({
                      techniqueBonus: {
                        ...currentEquipment.techniqueBonus!,
                        speedRatio: Math.max(0, v ?? 0)
                      }
                    })
                  }
                />
                {currentEquipment.techniqueBonus.technique === 'enhancement' && (
                  <NumberInput
                    label="强化成功率加成 (EnhancementSuccessBonus)"
                    description="仅强化工具可用，取值 (0, 1)"
                    value={currentEquipment.techniqueBonus.enhancementSuccessBonus}
                    min={0.001}
                    max={0.999}
                    step={0.01}
                    onChange={v =>
                      handleUpdate({
                        techniqueBonus: {
                          ...currentEquipment.techniqueBonus!,
                          enhancementSuccessBonus: v && v > 0 && v < 1 ? v : undefined
                        }
                      })
                    }
                  />
                )}
              </div>
            )}
          </div>

          {/* 三段区间属性字典 */}
          <div className="grid grid-cols-1 min-[1500px]:grid-cols-2 gap-5">
            <StatDictEditor
              label="基础属性百分比加成 (BaseStatRatios)"
              description="按 14 维基准属性百分比加成"
              value={currentEquipment.baseStatRatios}
              onChange={dict => handleUpdate({ baseStatRatios: dict })}
              allowedStats={EQUIPMENT_BASE_STAT_METADATA_LIST}
              unit="%"
              step={0.01}
            />

            <StatDictEditor
              label="固定附加属性点 (FlatStats)"
              description={currentEquipment.slot === 'qiwu' ? '奇物点数随强化增长，冷却缩减不直接减百分比' : '固定附加值；*Points 键为百分比点数（如 skillBonusPoints、threatBonusPoints），同受强化缩放'}
              value={currentEquipment.flatStats}
              onChange={dict => handleUpdate({ flatStats: dict })}
              allowedStats={currentEquipment.slot === 'qiwu' ? QIWU_STATS : EQUIPMENT_FLAT_STAT_METADATA_LIST}
              unit="点"
              step={currentEquipment.slot === 'qiwu' ? 0.5 : 1}
            />

            <StatDictEditor
              label="强化附加加成 (EnhancementBonus)"
              description="每级强化额外属性（映射层透传展示）"
              value={currentEquipment.enhancementBonus}
              onChange={dict => handleUpdate({ enhancementBonus: dict })}
              unit="%"
              step={0.01}
            />
          </div>
        </div>
      ) : (
        <div className="flex-1 flex items-center justify-center text-zinc-500 text-sm">
          请在左侧选择或新增一件法宝装备
        </div>
      )}
    </div>
  );
}

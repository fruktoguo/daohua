// ==============================================================================
// 文件名称: ExpectedAttributesEditor.tsx
// 主要职责: expected-attributes.json 三段式编辑器（baseAttributeAnchors / levelExpected / realmProgression）
// ==============================================================================

import { useMemo, useState } from 'react';
import { useConfigContext } from '../../context/ConfigContext';
import { EXPECTED_PANEL_LABELS, TIER_OPTIONS } from '../../types/enums';

type ExpectedSectionTab = 'anchors' | 'levels' | 'progression';

/** expected-attributes.json 编辑器：对齐现行三段式配表结构（baseAttributeAnchors 底座锚点、levelExpected 逐级期望面板、realmProgression 修为与寿元表），无损保留全部扩展字段。 */
export function ExpectedAttributesEditor() {
  const { configs, updateConfig } = useConfigContext();
  const expectedConfig = configs?.['expected-attributes.json'];

  const [activeTab, setActiveTab] = useState<ExpectedSectionTab>('anchors');
  const [selectedAnchorIdx, setSelectedAnchorIdx] = useState<number>(0);
  const [selectedLevel, setSelectedLevel] = useState<number>(1);

  if (!expectedConfig) {
    return <div className="p-8 text-center text-zinc-500 text-sm">正在加载期望属性矩阵配置...</div>;
  }

  const anchors = Array.isArray(expectedConfig.baseAttributeAnchors) ? expectedConfig.baseAttributeAnchors : [];
  const levelExpected = Array.isArray(expectedConfig.levelExpected) ? expectedConfig.levelExpected : [];
  const realmProgression = expectedConfig.realmProgression || { expToNext: [] };

  const currentAnchor = anchors[selectedAnchorIdx] || anchors[0] || null;
  const currentLevelEntry = useMemo(
    () => levelExpected.find(entry => entry.level === selectedLevel) || levelExpected[0] || null,
    [levelExpected, selectedLevel]
  );

  const handleUpdateAnchorField = (key: string, val: number) => {
    if (!currentAnchor) return;
    const targetLevel = currentAnchor.level;
    updateConfig('expected-attributes.json', prev => ({
      ...prev,
      baseAttributeAnchors: (prev.baseAttributeAnchors || []).map(item =>
        item.level === targetLevel ? { ...item, [key]: val } : item
      )
    }));
  };

  const handleUpdateLevelExpectedField = (key: string, val: number) => {
    if (!currentLevelEntry) return;
    const targetLevel = currentLevelEntry.level;
    updateConfig('expected-attributes.json', prev => ({
      ...prev,
      levelExpected: (prev.levelExpected || []).map(item =>
        item.level === targetLevel
          ? { ...item, finalExpected: { ...(item.finalExpected || {}), [key]: val } }
          : item
      )
    }));
  };

  const handleUpdateExpToNext = (index: number, val: number) => {
    updateConfig('expected-attributes.json', prev => {
      const list = [...(prev.realmProgression?.expToNext || [])];
      list[index] = Math.max(0, val);
      return {
        ...prev,
        realmProgression: {
          ...prev.realmProgression,
          expToNext: list
        }
      };
    });
  };

  return (
    <div className="editor-split flex-1 flex overflow-hidden h-full">
      {/* 左侧分段导航 */}
      <div className="w-72 border-r border-zinc-800/80 bg-zinc-950 flex flex-col shrink-0 select-none">
        <div className="p-3.5 border-b border-zinc-800/80 flex items-center justify-between">
          <span className="text-xs font-bold text-zinc-300">期望属性与境界底座</span>
          <span className="text-[11px] text-zinc-500 font-mono">v{expectedConfig.version || '1.0.0'}</span>
        </div>

        <div className="p-2 border-b border-zinc-800/80 grid grid-cols-3 gap-1">
          {([
            { id: 'anchors', label: `底座锚点 (${anchors.length})` },
            { id: 'levels', label: `逐级面板 (${levelExpected.length})` },
            { id: 'progression', label: '突破修为' }
          ] as const).map(tab => (
            <button
              key={tab.id}
              type="button"
              data-edit-entry={tab.id === 'progression' ? '' : undefined}
              onClick={() => setActiveTab(tab.id)}
              className={`px-2 py-1.5 text-[11px] font-medium rounded-lg transition-colors ${
                activeTab === tab.id
                  ? 'bg-indigo-600/20 text-indigo-300 border border-indigo-500/30'
                  : 'text-zinc-400 hover:text-zinc-200 bg-zinc-900/50'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="flex-1 overflow-y-auto divide-y divide-zinc-800/40 p-1.5">
          {activeTab === 'anchors' && anchors.map((anchor, idx) => {
            const isSelected = idx === selectedAnchorIdx;
            const tierOpt = TIER_OPTIONS[idx];
            return (
              <button
                type="button"
                data-edit-entry
                aria-pressed={isSelected}
                key={anchor.level}
                onClick={() => setSelectedAnchorIdx(idx)}
                className={`p-3 rounded-xl cursor-pointer flex flex-col gap-1 transition-all duration-150 ${
                  isSelected ? 'bg-zinc-900 border border-zinc-700/80 shadow-sm' : 'hover:bg-zinc-900/50 border border-transparent'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-zinc-200">
                    {tierOpt ? tierOpt.label : `锚点 #${idx + 1}`}
                  </span>
                  <span className="text-[11px] text-indigo-300 font-mono font-medium">Lv.{anchor.level}</span>
                </div>
                <div className="flex items-center justify-between text-[10px] text-zinc-500 font-mono">
                  <span>HP: {Math.round(anchor.hp || 0)}</span>
                  <span>AD/AP: {Math.round(anchor.ad || 0)}/{Math.round(anchor.ap || 0)}</span>
                </div>
              </button>
            );
          })}

          {activeTab === 'levels' && levelExpected.map(entry => {
            const isSelected = entry.level === (currentLevelEntry?.level ?? 1);
            return (
              <button
                type="button"
                data-edit-entry
                aria-pressed={isSelected}
                key={entry.level}
                onClick={() => setSelectedLevel(entry.level)}
                className={`px-3 py-2 rounded-lg cursor-pointer flex items-center justify-between text-xs ${
                  isSelected ? 'bg-zinc-900 border border-zinc-700 text-white' : 'text-zinc-400 hover:bg-zinc-900/40'
                }`}
              >
                <span className="font-mono font-semibold">Lv.{entry.level}</span>
                <span className="font-mono text-[11px] text-zinc-500">
                  HP {Math.round(entry.finalExpected?.maxHitpoints || 0)}
                </span>
              </button>
            );
          })}

          {activeTab === 'progression' && (
            <div className="p-3 text-xs text-zinc-400 leading-relaxed">
              {realmProgression.description || '编辑 Lv.1 ~ Lv.127 各层突破所需修为（expToNext）与等阶寿元表。'}
            </div>
          )}
        </div>
      </div>

      {/* 右侧编辑面板 */}
      <div className="flex-1 overflow-y-auto p-8 flex flex-col gap-6 bg-zinc-950">
        <div className="p-4 bg-zinc-900/40 border border-zinc-800/80 rounded-2xl flex flex-col gap-2">
          <label className="text-xs font-semibold text-zinc-300">矩阵配置说明 (Description)</label>
          <input
            type="text"
            value={expectedConfig.description || ''}
            onChange={e => updateConfig('expected-attributes.json', prev => ({ ...prev, description: e.target.value }))}
            className="w-full bg-zinc-950 border border-zinc-800 focus:border-indigo-500 rounded-lg px-3 py-1.5 text-xs text-zinc-200 outline-none"
          />
        </div>

        {activeTab === 'anchors' && currentAnchor && (
          <div className="p-5 bg-zinc-900/40 border border-zinc-800/80 rounded-2xl flex flex-col gap-3">
            <h3 className="text-xs font-semibold text-zinc-200 uppercase tracking-wider">
              裸属性底座锚点 · Lv.{currentAnchor.level}
            </h3>
            <div className="overflow-x-auto rounded-xl border border-zinc-800">
              <table className="w-full text-xs text-left">
                <thead className="bg-zinc-900/80 text-zinc-400 border-b border-zinc-800">
                  <tr>
                    <th className="p-3 font-semibold">字段键 (Key)</th>
                    <th className="p-3 text-right font-semibold">底座数值</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-800/60 font-mono bg-zinc-900/30">
                  {Object.entries(currentAnchor)
                    .filter(([key]) => key !== 'level')
                    .map(([key, val]) => (
                      <tr key={key} className="hover:bg-zinc-800/40">
                        <td className="p-3 font-sans text-zinc-200">{EXPECTED_PANEL_LABELS[key] || key}</td>
                        <td className="p-3 text-right">
                          <input
                            type="number"
                            step={0.01}
                            value={val}
                            onChange={e => handleUpdateAnchorField(key, parseFloat(e.target.value) || 0)}
                            className="w-28 bg-zinc-950 border border-zinc-800 focus:border-indigo-500 rounded-md px-2.5 py-1 text-right text-zinc-100 outline-none"
                          />
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {activeTab === 'levels' && currentLevelEntry && (
          <div className="p-5 bg-zinc-900/40 border border-zinc-800/80 rounded-2xl flex flex-col gap-3">
            <h3 className="text-xs font-semibold text-zinc-200 uppercase tracking-wider">
              逐级期望玩家完全体面板 · Lv.{currentLevelEntry.level}
            </h3>
            <div className="overflow-x-auto rounded-xl border border-zinc-800">
              <table className="w-full text-xs text-left">
                <thead className="bg-zinc-900/80 text-zinc-400 border-b border-zinc-800">
                  <tr>
                    <th className="p-3 font-semibold">面板属性 (Key)</th>
                    <th className="p-3 text-right font-semibold">期望数值 (finalExpected)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-800/60 font-mono bg-zinc-900/30">
                  {Object.entries(currentLevelEntry.finalExpected || {}).map(([key, val]) => (
                    <tr key={key} className="hover:bg-zinc-800/40">
                      <td className="p-3 font-sans text-zinc-200">{EXPECTED_PANEL_LABELS[key] || key}</td>
                      <td className="p-3 text-right">
                        <input
                          type="number"
                          step={0.01}
                          value={val}
                          onChange={e => handleUpdateLevelExpectedField(key, parseFloat(e.target.value) || 0)}
                          className="w-32 bg-zinc-950 border border-zinc-800 focus:border-indigo-500 rounded-md px-2.5 py-1 text-right text-indigo-300 outline-none"
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {activeTab === 'progression' && (
          <div className="p-5 bg-zinc-900/40 border border-zinc-800/80 rounded-2xl flex flex-col gap-4">
            <h3 className="text-xs font-semibold text-zinc-200 uppercase tracking-wider">
              各境界等级突破修为表 (realmProgression.expToNext · 共 {realmProgression.expToNext?.length || 0} 级)
            </h3>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-2.5 max-h-[60vh] overflow-y-auto pr-1">
              {(realmProgression.expToNext || []).map((expVal, idx) => (
                <div key={idx} className="p-2.5 bg-zinc-900/80 border border-zinc-800 rounded-lg flex items-center justify-between gap-2 text-xs font-mono">
                  <span className="text-zinc-400">Lv.{idx + 1}</span>
                  <input
                    type="number"
                    min={0}
                    step={100}
                    value={expVal}
                    onChange={e => handleUpdateExpToNext(idx, parseFloat(e.target.value) || 0)}
                    className="w-28 bg-zinc-950 border border-zinc-800 focus:border-indigo-500 rounded px-2 py-1 text-right text-zinc-100 outline-none"
                  />
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

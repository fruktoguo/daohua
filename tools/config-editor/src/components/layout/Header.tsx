// ==============================================================================
// 文件名称: Header.tsx
// 主要职责: 现代扁平化配置编辑器顶栏工具栏，支持快捷键提示、状态指示灯与批量保存
// ==============================================================================

import { useState } from 'react';
import { useConfigContext } from '../../context/ConfigContext';
import { CONFIG_FILE_LIST, type ConfigFileName } from '../../types/config';
import { GlobalValidator } from '../validation/GlobalValidator';
import { RawJsonModal } from './RawJsonModal';

/** 编辑器顶栏工具栏：当前文件与保存状态指示、跨表校验入口、JSON 源码预览、快照备份、重载与单文件/批量保存操作。 */
export function Header({ showList, onToggleList }: { showList: boolean; onToggleList: () => void }) {
  const {
    activeFile,
    setActiveFile,
    dirtyFiles,
    saveCurrentFile,
    saveAllFiles,
    saving,
    backingUp,
    resetCurrentFile,
    reloadAllConfigs,
    triggerBackup,
    validationErrors
  } = useConfigContext();

  const [isValidatorOpen, setIsValidatorOpen] = useState(false);
  const [isJsonModalOpen, setIsJsonModalOpen] = useState(false);

  const isCurrentDirty = dirtyFiles.has(activeFile);

  return (
    <>
      <header className="editor-header min-h-13 bg-zinc-950 border-b border-zinc-800/80 px-6 flex items-center gap-2 shrink-0 select-none">
        {/* 左侧文件标识与保存状态 */}
        <div className="editor-file flex items-center gap-3">
          <select
            aria-label="切换配表"
            value={activeFile}
            onChange={event => setActiveFile(event.currentTarget.value as ConfigFileName)}
            className="editor-file-select bg-zinc-900 rounded-lg border border-zinc-700 text-xs text-zinc-100 px-2"
          >
            {CONFIG_FILE_LIST.map(({ name, label }) => (
              <option key={name} value={name}>{dirtyFiles.has(name) ? '● ' : ''}{label.split(' (')[0]}</option>
            ))}
          </select>
          <div className="editor-filename flex items-center gap-2">
            <span className="text-xs text-zinc-500 font-mono">File:</span>
            <span className="text-xs font-semibold text-zinc-100 font-mono bg-zinc-900 px-2.5 py-1 rounded-md border border-zinc-800">
              {activeFile}
            </span>
          </div>

          {dirtyFiles.size > 0 ? (
            <span className="inline-flex items-center gap-1.5 px-2 py-0.5 text-[11px] font-medium rounded-full bg-amber-500/10 text-amber-300 border border-amber-500/20">
              <span className="w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse" />
              <span>{isCurrentDirty ? '未保存改动' : `另有 ${dirtyFiles.size} 张表未保存`}</span>
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 px-2 py-0.5 text-[11px] font-medium rounded-full bg-emerald-500/10 text-emerald-300 border border-emerald-500/20">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
              <span>已与磁盘同步</span>
            </span>
          )}
        </div>

        {/* 右侧全局操作按钮组 */}
        <div className="editor-tools flex items-center gap-2">
          {activeFile !== 'manifest.json' && (
            <button type="button" aria-expanded={showList} onClick={onToggleList}
              className="editor-list-switch bg-indigo-950 border border-indigo-700 text-xs text-indigo-200 rounded-lg">
              {showList ? '返回编辑' : '条目列表'}
            </button>
          )}
          {/* 全局完整性校验状态按钮 */}
          <button
            type="button"
            onClick={() => setIsValidatorOpen(true)}
            className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-all duration-150 flex items-center gap-1.5 ${
              validationErrors.length > 0
                ? 'bg-rose-500/10 border-rose-500/30 text-rose-300 hover:bg-rose-500/20'
                : 'bg-zinc-900 border-zinc-800 text-zinc-300 hover:bg-zinc-800 hover:text-zinc-100'
            }`}
          >
            {validationErrors.length === 0 ? (
              <>
                <span className="text-emerald-400 text-xs">✓</span>
                <span><span className="editor-wide">数据</span>校验<span className="editor-wide">正常</span></span>
              </>
            ) : (
              <>
                <span className="text-rose-400 text-xs">⚠</span>
                <span>{validationErrors.length}<span className="editor-wide"> 处外键告警</span></span>
              </>
            )}
          </button>

          {/* 原始 JSON 预览 */}
          <button
            type="button"
            onClick={() => setIsJsonModalOpen(true)}
            className="px-3 py-1.5 bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-xs font-medium text-zinc-300 hover:text-zinc-100 rounded-lg transition-colors"
          >
            JSON<span className="editor-wide"> 源码</span>
          </button>

          {/* 数据备份 */}
          <button
            type="button"
            onClick={triggerBackup}
            disabled={saving || backingUp}
            className="px-3 py-1.5 bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-xs font-medium text-zinc-300 hover:text-zinc-100 rounded-lg transition-colors"
            title="备份已写入磁盘的配置，不含未保存的编辑"
          >
            {backingUp ? '备份中…' : <><span className="editor-wide">快照</span>备份</>}
          </button>

          {/* 刷新重载 */}
          <button
            type="button"
            onClick={() => {
              if (dirtyFiles.size > 0 && !confirm('重载将丢弃所有未保存的改动，确定要重载吗？')) return;
              reloadAllConfigs();
            }}
            className="px-2.5 py-1.5 bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-xs font-medium text-zinc-400 hover:text-zinc-200 rounded-lg transition-colors"
            title="从磁盘重新加载全量配置"
            aria-label="从磁盘重载"
            disabled={saving}
          >
            ↻
          </button>
        </div>

        <div className="editor-save flex items-center gap-2">
          {/* 放弃改动 */}
          {isCurrentDirty && (
            <button
              type="button"
              onClick={resetCurrentFile}
              disabled={saving}
              className="px-3 py-1.5 bg-zinc-900 hover:bg-zinc-800 text-zinc-400 hover:text-rose-300 text-xs font-medium rounded-lg transition-colors"
            >
              放弃<span className="editor-wide">修改</span>
            </button>
          )}

          {/* 保存当前文件 */}
          <button
            type="button"
            disabled={saving || !isCurrentDirty}
            onClick={saveCurrentFile}
            className="px-3.5 py-1.5 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-30 text-white text-xs font-semibold rounded-lg transition-all duration-150 shadow-sm flex items-center gap-1.5"
          >
            <span>{saving ? '保存中...' : '保存'}</span>
            <kbd className="hidden sm:inline-block px-1.5 py-0.2 text-[10px] font-mono rounded bg-indigo-800 text-indigo-200">
              Ctrl+S
            </kbd>
          </button>

          {/* 保存全部修改 */}
          {(dirtyFiles.size > 1 || (dirtyFiles.size === 1 && !isCurrentDirty)) && (
            <button
              type="button"
              disabled={saving}
              onClick={saveAllFiles}
              className="px-3.5 py-1.5 bg-emerald-600 hover:bg-emerald-500 border border-emerald-500/40 text-white text-xs font-bold rounded-lg shadow-lg shadow-emerald-950/40 transition-colors"
            >
              <span className="editor-wide">保存</span>全部 ({dirtyFiles.size})
            </button>
          )}
        </div>
      </header>

      {/* 弹窗 */}
      <GlobalValidator isOpen={isValidatorOpen} onClose={() => setIsValidatorOpen(false)} />
      <RawJsonModal isOpen={isJsonModalOpen} onClose={() => setIsJsonModalOpen(false)} />
    </>
  );
}

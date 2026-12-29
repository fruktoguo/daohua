// ==============================================================================
// 文件名称: ReferenceSelect.tsx
// 主要职责: 现代扁平化跨表外键 ID 引用下拉搜索组件 (Raycast/Spotlight 风格 Popover)
// ==============================================================================

import { useState, useMemo, useRef, useLayoutEffect, useCallback, useId } from 'react';
import { createPortal } from 'react-dom';
import { referenceMenuBounds, referenceOptions, type ReferenceKind } from './referenceMenu';
import { useConfigContext } from '../../context/ConfigContext';

interface ReferenceSelectProps {
  kind: ReferenceKind;
  label?: string;
  description?: string;
  value?: string | null;
  onChange: (id: string | undefined) => void;
  allowClear?: boolean;
  placeholder?: string;
  className?: string;
  disabled?: boolean;
}

/** 跨表外键引用选择器：按 kind 从全局索引取候选，Popover 内支持按名称/ID/副标题模糊搜索；引用值在索引中不存在时以红色「无效外键」警示（实时死链提示）。 */
export function ReferenceSelect({
  kind,
  label,
  description,
  value,
  onChange,
  allowClear = true,
  placeholder = '选择关联目标...',
  className = '',
  disabled = false
}: ReferenceSelectProps) {
  const { lookups } = useConfigContext();
  const [searchTerm, setSearchTerm] = useState('');
  const [isOpen, setIsOpen] = useState(false);
  const menuId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [highlight, setHighlight] = useState(-1);
  const { options, byId } = referenceOptions(lookups, kind);
  const currentOption = value ? byId.get(value) : undefined;

  const close = useCallback((restore: boolean) => {
    setIsOpen(false);
    setSearchTerm('');
    setHighlight(-1);
    if (restore) triggerRef.current?.focus({ preventScroll: true });
  }, []);

  const choose = (id: string | undefined) => {
    close(true);
    onChange(id);
  };

  useLayoutEffect(() => {
    const trigger = triggerRef.current;
    const popup = popupRef.current;
    if (!isOpen || !trigger || !popup) return;
    const viewport = window.visualViewport;
    const place = () => {
      const rect = trigger.getBoundingClientRect();
      const pane = trigger.closest('.overflow-y-auto')?.getBoundingClientRect();
      if (disabled || !rect.width || (pane && (rect.bottom <= pane.top || rect.top >= pane.bottom))) return close(false);
      const box = referenceMenuBounds(rect, viewport ?? {
        offsetLeft: 0, offsetTop: 0, width: window.innerWidth, height: window.innerHeight,
      });
      Object.assign(popup.style, {
        left: box.left + 'px', width: box.width + 'px', top: box.top + 'px',
        maxHeight: box.maxHeight + 'px', transform: box.flip ? 'translateY(-100%)' : '',
      });
    };
    let frame = 0;
    const schedule = (event: Event) => {
      if (frame || (event.target instanceof Node && popup.contains(event.target))) return;
      frame = requestAnimationFrame(() => { frame = 0; place(); });
    };
    const outside = (event: Event) => {
      if (event.target instanceof Node && !trigger.contains(event.target) && !popup.contains(event.target)) close(false);
    };
    place();
    inputRef.current?.focus({ preventScroll: true });
    const observer = new ResizeObserver(place);
    observer.observe(trigger);
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('focusin', outside);
    window.addEventListener('scroll', schedule, true);
    window.addEventListener('resize', schedule);
    viewport?.addEventListener('resize', schedule);
    viewport?.addEventListener('scroll', schedule);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('focusin', outside);
      window.removeEventListener('scroll', schedule, true);
      window.removeEventListener('resize', schedule);
      viewport?.removeEventListener('resize', schedule);
      viewport?.removeEventListener('scroll', schedule);
    };
  }, [isOpen, disabled, close]);

  const filteredOptions = useMemo(() => {
    if (!searchTerm.trim()) return options;
    const term = searchTerm.trim().toLowerCase();
    return options.filter(
      o => o.id.toLowerCase().includes(term) || o.title.toLowerCase().includes(term) || o.subtitle.toLowerCase().includes(term)
    );
  }, [options, searchTerm]);

  return (
    <div className={`flex flex-col gap-1.5 ${className}`}>
      {label && (
        <div className="flex items-center justify-between">
          <label className="text-xs font-medium text-zinc-300 flex items-center gap-1.5 tracking-tight">
            {label}
            {value && !currentOption && (
              <span className="px-2 py-0.5 text-[10px] font-medium rounded-full bg-rose-500/10 text-rose-300 border border-rose-500/20">
                未找到 ID: {value}
              </span>
            )}
          </label>
          {description && <span className="text-[11px] text-zinc-500 font-normal">{description}</span>}
        </div>
      )}

      <div className="flex min-w-0 items-center gap-1.5">
        <button
          type="button"
          aria-label={[label, currentOption?.title || value || placeholder].filter(Boolean).join('，')}
          aria-expanded={isOpen}
          aria-haspopup="dialog"
          aria-controls={isOpen ? menuId : undefined}
          ref={triggerRef}
          disabled={disabled}
          onClick={() => isOpen ? close(false) : setIsOpen(true)}
          className={`editor-reference-toggle min-w-0 flex-1 min-h-[34px] px-3 py-1.5 bg-zinc-900/90 border rounded-lg flex items-center gap-2 justify-between text-left cursor-pointer text-sm disabled:opacity-50 disabled:cursor-not-allowed ${
            isOpen ? 'border-indigo-500 ring-2 ring-indigo-500/20'
              : !currentOption && value ? 'border-rose-500/50 bg-rose-500/5' : 'border-zinc-800 hover:border-zinc-700'
          }`}
        >
          {currentOption ? (
            <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 [overflow-wrap:anywhere]">
              <span className="font-medium text-zinc-100">{currentOption.title}</span>
              <span className="text-xs text-zinc-400 font-mono">{currentOption.id}</span>
              <span className="text-[11px] text-zinc-400 hidden sm:inline">{currentOption.subtitle}</span>
            </span>
          ) : value ? (
            <span className="text-rose-300 font-mono text-xs">无效外键: {value}</span>
          ) : (
            <span className="text-zinc-400 text-xs">{placeholder}</span>
          )}
          <svg aria-hidden="true" className={`w-4 h-4 shrink-0 text-zinc-400 ${isOpen ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5" d="M19 9l-7 7-7-7" />
          </svg>
        </button>
        {allowClear && value && !disabled && (
          <button type="button" onClick={() => choose(undefined)} className="shrink-0 p-2 text-zinc-400 hover:text-rose-400" aria-label="清空选择">✕</button>
        )}
      </div>

      {isOpen && createPortal(
        <div id={menuId} ref={popupRef} role="dialog" aria-label={label || placeholder}
          className="fixed z-50 bg-zinc-900 border border-zinc-700 rounded-xl shadow-2xl overflow-hidden flex flex-col [overflow-wrap:anywhere]"
          onKeyDown={event => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === 'Escape') {
              event.preventDefault();
              close(true);
            }
          }}
        >
          <div className="p-2 shrink-0 border-b border-zinc-800 bg-zinc-950/60 flex items-center gap-2">
            <input
              ref={inputRef}
              role="combobox"
              aria-label="搜索名称、ID、分类"
              aria-controls={menuId + '-options'}
              aria-expanded="true"
              aria-autocomplete="list"
              aria-activedescendant={highlight >= 0 ? menuId + '-' + highlight : undefined}
              type="text"
              placeholder={`搜索名称、ID、分类 (共 ${options.length} 条)...`}
              value={searchTerm}
              onChange={event => { setSearchTerm(event.target.value); setHighlight(-1); }}
              onKeyDown={event => {
                if (event.nativeEvent.isComposing || !filteredOptions.length) return;
                if (event.key === 'Enter') {
                  event.preventDefault();
                  choose(filteredOptions[highlight]?.id ?? filteredOptions[0].id);
                } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                  event.preventDefault();
                  const next = event.key === 'ArrowDown'
                    ? (highlight + 1) % filteredOptions.length
                    : (highlight <= 0 ? filteredOptions.length : highlight) - 1;
                  setHighlight(next);
                  document.getElementById(menuId + '-' + next)?.scrollIntoView({ block: 'nearest' });
                }
              }}
              className="min-w-0 flex-1 bg-transparent border-none text-sm text-zinc-100 placeholder:text-zinc-400 outline-none"
            />
            <button type="button" onClick={() => close(true)} aria-label="关闭搜索" className="px-2 py-1 text-zinc-300">✕</button>
          </div>
          <div id={menuId + '-options'} role="listbox" aria-label="匹配条目" className="overflow-y-auto overscroll-contain divide-y divide-zinc-800/40 min-h-0 p-1">
            {!filteredOptions.length && <div className="p-4 text-center text-xs text-zinc-400">未找到匹配条目</div>}
            {filteredOptions.map((opt, index) => (
              <button type="button" role="option" aria-selected={opt.id === value} tabIndex={-1}
                id={menuId + '-' + index} key={opt.id}
                onClick={() => choose(opt.id)}
                className={`w-full min-w-0 px-2.5 py-2 rounded-md text-left hover:bg-zinc-800 flex flex-wrap items-center justify-between gap-1.5 text-xs ${
                  highlight === index ? 'bg-indigo-700 text-white' : opt.id === value ? 'bg-indigo-500/20 text-indigo-200' : 'text-zinc-200'
                }`}
              >
                <span className="min-w-0 flex-1 basis-44 flex flex-col gap-0.5">
                  <span className="flex flex-wrap items-baseline gap-x-2">
                    <span className="font-medium">{opt.title}</span>
                    <span className="font-mono text-[11px] text-zinc-300">{opt.id}</span>
                  </span>
                  <span className="text-[11px] text-zinc-400">{opt.subtitle}</span>
                </span>
                {opt.badge && (
                  <span className={`px-2 py-0.5 text-[10px] rounded-full border ${opt.badgeColor}`}>{opt.badge}</span>
                )}
              </button>
            ))}
          </div>
        </div>, document.body
      )}
    </div>
  );
}

interface MultiReferenceSelectProps {
  kind: ReferenceKind;
  label?: string;
  description?: string;
  values?: string[];
  onChange: (ids: string[]) => void;
  placeholder?: string;
  className?: string;
}

/** 多值跨表引用编辑器：已选条目以可删除 Chip 展示，底部内嵌单选 ReferenceSelect 追加新引用；重复添加会被静默忽略。 */
export function MultiReferenceSelect({
  kind,
  label,
  description,
  values = [],
  onChange,
  placeholder = '+ 添加关联项...',
  className = ''
}: MultiReferenceSelectProps) {
  const { lookups } = useConfigContext();
  const currentSet = new Set(values || []);

  const add = (id: string | undefined) => {
    if (id && !currentSet.has(id)) {
      onChange([...(values || []), id]);
    }
  };

  const remove = (id: string) => {
    onChange((values || []).filter(v => v !== id));
  };

  const getName = (id: string) => {
    switch (kind) {
      case 'itemOnly': return lookups.items.get(id)?.name || id;
      case 'item': return lookups.items.get(id)?.name || lookups.equipment.get(id)?.name || id;
      case 'ability': return lookups.abilities.get(id)?.name || id;
      case 'monster': return lookups.monsters.get(id)?.name || id;
      case 'encounter': return lookups.encounters.get(id)?.name || id;
      case 'action': return lookups.actions.get(id)?.name || id;
      case 'node': return lookups.nodes.get(id)?.name || id;
      case 'dungeon': return lookups.dungeons.get(id)?.name || id;
      case 'building': return lookups.buildings.get(id)?.name || id;
      default: return id;
    }
  };

  return (
    <div className={`flex flex-col gap-1.5 ${className}`}>
      {label && (
        <div className="flex items-center justify-between">
          <label className="text-xs font-medium text-zinc-300 tracking-tight">
            {label} <span className="text-zinc-500 font-mono">({values.length})</span>
          </label>
          {description && <span className="text-[11px] text-zinc-500 font-normal">{description}</span>}
        </div>
      )}

      <div className="p-2 bg-zinc-900/60 border border-zinc-800/80 rounded-lg flex flex-col gap-2">
        <div className="flex flex-wrap gap-1.5 min-h-[28px] items-center">
          {values.length === 0 ? (
            <span className="text-xs text-zinc-500 italic pl-1">暂无关联项</span>
          ) : (
            values.map(id => (
              <span
                key={id}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-zinc-800/80 border border-zinc-700/60 text-xs text-zinc-200 shadow-sm"
              >
                <span className="font-medium text-zinc-100">{getName(id)}</span>
                <span className="font-mono text-[10px] text-zinc-400">({id})</span>
                <button
                  type="button"
                  onClick={() => remove(id)}
                  className="hover:text-rose-400 ml-1 text-zinc-500 transition-colors"
                >
                  ✕
                </button>
              </span>
            ))
          )}
        </div>

        <div className="pt-1.5 border-t border-zinc-800/60">
          <ReferenceSelect
            kind={kind}
            value={null}
            onChange={add}
            placeholder={placeholder}
            allowClear={false}
          />
        </div>
      </div>
    </div>
  );
}

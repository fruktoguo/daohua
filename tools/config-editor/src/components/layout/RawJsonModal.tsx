import { useEffect, useMemo, useRef, useState } from 'react';
import { useConfigContext } from '../../context/ConfigContext';
import { EditorDialog } from './EditorDialog';

/** 预览当前编辑内容，含未保存的改动和分表来源。 */
export function RawJsonModal({ onClose }: { onClose: () => void }) {
  const { configs, activeFile } = useConfigContext();
  const [copy, setCopy] = useState<'ready' | 'pending' | 'done' | 'failed'>('ready');
  const preview = useRef<HTMLPreElement>(null);
  const current = configs?.[activeFile];
  const jsonString = useMemo(() => JSON.stringify(current, null, 2), [current]);

  useEffect(() => {
    if (copy !== 'done') return;
    const timer = window.setTimeout(() => setCopy('ready'), 2000);
    return () => window.clearTimeout(timer);
  }, [copy]);

  const handleCopy = async () => {
    setCopy('pending');
    try {
      await navigator.clipboard.writeText(jsonString);
      setCopy('done');
    } catch {
      // 权限提示可能在用户已关窗后才返回，不能干预新页面的选区。
      if (!preview.current) return;
      document.getSelection()?.selectAllChildren(preview.current);
      setCopy('failed');
    }
  };

  return (
    <EditorDialog title="原始 JSON 预览" onClose={onClose}
      summary={<span className="text-xs text-zinc-300 font-mono">{activeFile}</span>}
      action={(
        <button type="button" onClick={handleCopy} disabled={copy === 'pending'} aria-live="polite"
          className="px-3 bg-indigo-600 hover:bg-indigo-500 rounded-lg text-xs text-white font-semibold">
          {copy === 'done' ? '已复制到剪贴板' : copy === 'pending' ? '正在复制…' : '复制完整 JSON'}
        </button>
      )}
    >
      {copy === 'failed' && <p role="alert" className="text-amber-300 text-xs">复制失败，请手动复制下方 JSON。</p>}
      <pre ref={preview} className="text-xs font-mono text-indigo-200/90 leading-relaxed select-text">{jsonString}</pre>
    </EditorDialog>
  );
}

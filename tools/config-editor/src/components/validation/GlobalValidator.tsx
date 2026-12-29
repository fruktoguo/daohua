import { useConfigContext } from '../../context/ConfigContext';
import type { ConfigFileName } from '../../types/config';
import { EditorDialog } from '../layout/EditorDialog';

/** 实时检查编辑中的引用，DataTool 结果单独列在前面，避免被大量跨表告警挤到末尾。 */
export function GlobalValidator({ onClose }: { onClose: () => void }) {
  const {
    validationErrors,
    backendValidationResult,
    validating,
    saving,
    dirtyFiles,
    runFullValidation,
    setActiveFile
  } = useConfigContext();

  const handleNavigate = (sourceFile: ConfigFileName) => {
    setActiveFile(sourceFile);
    onClose();
  };

  return (
    <EditorDialog title="跨表完整性校验与领域门禁" onClose={onClose}
      summary={(
        <span className={`text-xs font-medium ${validationErrors.length ? 'text-rose-300' : 'text-emerald-300'}`}>
          {validationErrors.length ? `发现 ${validationErrors.length} 处告警` : '全表外键有效'}
        </span>
      )}
      action={(
        <button type="button" disabled={validating || saving} onClick={runFullValidation}
          className="px-3 bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold rounded-lg disabled:opacity-40">
          {validating ? '校验中…' : '运行 .NET 后端校验'}
        </button>
      )}
    >
      {dirtyFiles.size > 0 && (
        <p className="text-xs text-amber-300">
          后端校验仅读取磁盘。还有 {dirtyFiles.size} 张表未保存，当前编辑内容只参与下方实时检测。
        </p>
      )}
      {/* 后端 DataTool 校验结果 */}
      {!validating && backendValidationResult && (
        <div className="p-4 bg-zinc-900/40 border border-zinc-800 rounded-xl flex flex-col gap-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold text-zinc-300">
              .NET 领域层装配与 Schema 校验报告 (DataTool)
            </span>
            <span
              className={`text-xs font-mono font-bold ${
                backendValidationResult.ok ? 'text-emerald-400' : 'text-rose-400'
              }`}
            >
              {backendValidationResult.ok ? '✓ PASS' : '✕ FAILED'}
            </span>
          </div>
          {backendValidationResult.output ? (
            <pre className="p-3.5 bg-zinc-950 border border-zinc-800/80 rounded-lg text-xs font-mono text-zinc-300">
              {JSON.stringify(backendValidationResult.output, null, 2)}
            </pre>
          ) : (
            <pre className="p-3.5 bg-zinc-950 border border-rose-900/40 rounded-lg text-xs font-mono text-rose-300">
              {backendValidationResult.error || backendValidationResult.stderr}
            </pre>
          )}
        </div>
      )}
      {/* 前端实时死链列表 */}
      <div className="flex flex-col gap-2.5">
        <h3 className="text-xs font-semibold text-zinc-400">
          跨表外键实时检测 (掉落物 / 技能装配 / 刷怪池 / 遭遇战 / 节点路径)
        </h3>

        {validationErrors.length === 0 ? (
          <div className="p-6 bg-zinc-900/40 border border-emerald-500/20 rounded-xl text-center flex flex-col items-center gap-2">
            <div className="w-8 h-8 rounded-full bg-emerald-500/10 text-emerald-400 flex items-center justify-center font-bold text-base">
              ✓
            </div>
            <span className="text-sm font-medium text-emerald-300">当前未发现无效引用</span>
            <p className="text-xs text-zinc-500">
              技能、道具、怪物、遭遇、行动和地图节点之间无任何死链或未声明的孤立 ID。
            </p>
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            {validationErrors.map(err => (
              <div
                key={err.id}
                className="p-3.5 rounded-xl border border-rose-500/30 bg-rose-500/5 text-xs flex flex-wrap items-start justify-between gap-3"
              >
                <div className="min-w-0 flex-1 basis-52 flex flex-col gap-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-bold text-zinc-100 font-mono">[{err.sourceFile}]</span>
                    {err.itemId && <span className="font-mono text-zinc-400">ID: {err.itemId}</span>}
                    <span className="px-2 py-0.2 rounded bg-zinc-800 text-[10px] text-zinc-400 font-mono">
                      字段: {err.field}
                    </span>
                  </div>
                  <p className="text-rose-200 mt-0.5">{err.message}</p>
                </div>

                <button
                  type="button"
                  onClick={() => handleNavigate(err.sourceFile)}
                  className="px-3 py-1 bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-xs font-medium rounded-lg shrink-0 transition-colors shadow-sm"
                >
                  前往修复 →
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </EditorDialog>
  );
}

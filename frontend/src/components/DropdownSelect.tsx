import { memo, useRef, useState } from 'react'
import { FloatingPopover, type FloatingPlacement } from './FloatingPopover'

/**
 * 细条内联下拉 (DropdownSelect)
 *
 * 点击触发器展开贴边选项列表，选项层经 FloatingPopover 以 Portal 挂载到 body
 * （fixed 定位 + 视口夹持 + 上下翻转 + 滚动跟随）——不会被 modal/overflow 容器
 * 裁剪，也不改变任何布局尺寸；点外部或 Esc 关闭。面向队伍表单的轻量单选场景。
 */
export const DropdownSelect = memo(function DropdownSelect({
  label,
  value,
  options,
  onSelect,
  className = '',
  disabled = false,
}: {
  /** 字段名（触发器无选中项时的占位文案） */
  label: string
  /** 当前选中项 id */
  value: string
  options: readonly { id: string; label: string; disabled?: boolean }[]
  onSelect: (id: string) => void
  className?: string
  disabled?: boolean
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  // 打开瞬间量取触发器宽度：选项列表至少与触发器等宽（内容更宽时卡片自适应放大）。
  const [triggerWidth, setTriggerWidth] = useState(0)
  const [placement, setPlacement] = useState<FloatingPlacement>('bottom-start')
  const rootRef = useRef<HTMLDivElement>(null)
  const selected = options.find(option => option.id === value)

  return (
    <div className={`party-select${open ? ' is-open' : ''} ${className}`.trim()} ref={rootRef}>
      <FloatingPopover
        className="party-select-popover-card"
        content={({ close }) => (
          <div
            className="party-select-options"
            role="listbox"
            style={triggerWidth > 0 ? { minWidth: triggerWidth } : undefined}
          >
            {options.map(option => (
              <button
                aria-selected={option.id === value}
                className={`party-select-option${option.id === value ? ' is-selected' : ''}`}
                disabled={option.disabled === true}
                key={option.id}
                onClick={() => {
                  onSelect(option.id)
                  close()
                }}
                role="option"
                type="button"
              >{option.label}</button>
            ))}
          </div>
        )}
        gap={3}
        onOpenChange={next => {
          setOpen(next)
          if (next && rootRef.current) setTriggerWidth(Math.ceil(rootRef.current.getBoundingClientRect().width))
        }}
        onPlacementChange={setPlacement}
        open={open && !disabled}
        disabled={disabled}
        placement="bottom-start"
        size="auto"
        trigger="click"
        triggerAs="button"
        triggerClassName="party-select-trigger"
        triggerLabel={label}
      >
        <span className="party-select-value">{selected?.label ?? label}</span>
        <span aria-hidden="true" className="party-select-arrow">{placement.startsWith('top') ? '▴' : '▾'}</span>
      </FloatingPopover>
    </div>
  )
})

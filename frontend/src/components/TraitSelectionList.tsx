import type { ReactNode } from 'react'
import { TraitBarItem, type TraitBarItemProps } from './TraitBarItem'

type TraitChoice = Pick<TraitBarItemProps, 'def' | 'level' | 'isEquipped' | 'disabled'>

/** 统一特质选择列表；由调用方提供资格和实际切换规则。 */
export function TraitSelectionList({ choices, empty, onToggle }: {
  choices: readonly TraitChoice[]
  empty?: ReactNode
  onToggle: (id: string) => void
}): React.JSX.Element {
  return (
    <div className="wasm-sim-trait-popover-list">
      {choices.length === 0 && empty}
      {choices.map(choice => <TraitBarItem key={choice.def.id} {...choice} mode="insight"
        onClick={() => { if (!choice.disabled) onToggle(choice.def.id) }} />)}
    </div>
  )
}

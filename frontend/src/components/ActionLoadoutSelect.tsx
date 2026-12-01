import { useState } from 'react'
import { useGameStore } from '../game/gameStore'
import { useT } from '../i18n'

const noPreset = ''

/** 每次发起的局部选择；预设失效时不会携带旧 ID。 */
export function useActionLoadout() {
  const [id, setId] = useState(noPreset)
  const valid = useGameStore(state => id !== noPreset && state.combat?.presets?.some(preset => preset.id === id) === true)
  return { id: valid ? id : noPreset, setId, reset: () => setId(noPreset), payload: valid ? { presetId: id } : {} }
}

/** 单人行动和组队就绪共用紧凑配装选择，不更改行动本身的确认布局。 */
export function ActionLoadoutSelect({ id, onSelect, disabled = false }: {
  id: string
  onSelect: (value: string) => void
  disabled?: boolean
}): React.JSX.Element {
  const t = useT()
  const presets = useGameStore(state => state.combat?.presets)
  const label = t('app.loadout.use')
  return (
    <label className="action-loadout-select" data-testid="action-loadout-select">
      <span className="setting-label">{label}</span>
      <select disabled={disabled} onChange={event => onSelect(event.target.value)} value={id}>
        <option value={noPreset}>{t('app.loadout.none')}</option>
        {presets?.map(preset => <option key={preset.id} value={preset.id}>{preset.name}</option>)}
      </select>
    </label>
  )
}

import type { ReactNode } from 'react'
import { useT } from '../i18n'
import '../styles/equipment-extra.css'

export const QIWU_SLOTS = [
  { slot: 'zaiju', labelKey: 'slotZaiju' },
  { slot: 'qiwu', labelKey: 'slotQiwu' },
] as const

/** 穿戴与预设共用解锁门槛和槽序，分别由调用方管理实时配置和草稿。 */
export function EquipmentExtraRows({ realm, renderQiwu, fabaoSlots }: {
  realm: number
  renderQiwu: (config: typeof QIWU_SLOTS[number]) => ReactNode
  fabaoSlots: readonly ReactNode[]
}) {
  const t = useT()
  if (realm < 19) return null
  return <div className="equipment-extra-rows">
    <div className="equipment-extra-row">
      <span className="equipment-tools-title">{t('app.equipmentPanel.slotQiwu')}</span>
      <div className="equipment-extra-slots">{QIWU_SLOTS.map(renderQiwu)}</div>
    </div>
    {realm >= 43 && <div className="equipment-extra-row">
      <span className="equipment-tools-title">{t('app.equipmentPanel.slotFabao')}</span>
      <div className="equipment-extra-slots">{fabaoSlots}</div>
    </div>}
  </div>
}

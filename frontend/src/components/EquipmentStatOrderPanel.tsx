import { useState } from 'react'
import { useGameStore } from '../game/gameStore'
import { useT } from '../i18n'
import { gameClient } from '../network/gameClient'
import { PartyLoadoutLock } from './PartyLoadoutLock'
import { EquipmentStatOrderEditor } from './EquipmentStatOrderEditor'

/** 仅切换角色或权威顺位变更时重建草稿，换装和经验推送不打断编辑。 */
export function EquipmentStatOrderPanel({ locked }: { locked: boolean }) {
  const saved = useGameStore(s => s.equipmentStatOrder)
  const playerId = useGameStore(s => s.playerId)
  return <OrderEditor key={`${playerId}:${saved.join(',')}`} saved={saved} locked={locked} />
}

function OrderEditor({ saved, locked }: { saved: string[]; locked: boolean }) {
  const t = useT()
  const [order, setOrder] = useState(saved)
  const worn = useGameStore(s => s.combat?.equipment)
  const [saving, setSaving] = useState(false)
  const disabled = saving || locked
  const dirty = order.some((key, index) => key !== saved[index])

  function save() {
    setSaving(true)
    // 成功由权威快照更新，拒绝或断线则保留原草稿供重试。
    const sent = gameClient.sendCommand('equipment.stat_order', { equipmentStatOrder: order }, 0, () => setSaving(false))
    if (!sent) setSaving(false)
  }

  return (
    <>
      <PartyLoadoutLock />
      <EquipmentStatOrderEditor order={order} worn={worn ?? []} disabled={disabled} onChange={setOrder}
        action={<button type="button" disabled={disabled || !dirty} onClick={save}>{t('insight.statOrder.save')}</button>} />
    </>
  )
}

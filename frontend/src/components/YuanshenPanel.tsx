import { memo, useId, useMemo, useState, type ComponentType } from 'react'
import { useGameStore } from '../game/gameStore'
import { useSocialStore } from '../game/socialStore'
import { actionTabLabel, resolveQueueActionName, resolveWorldLocationName } from '../game/ids'
import { isActionAvailableAtNode } from '../game/actionCalculations'
import { resolveEffectiveRootPoints } from '../game/genjiCalculations'
import { isResidenceNodeId, isWorldNodePerceived } from '../game/queueLocation'
import type { ActionDefinition, WorldState } from '../game/types'
import { gameClient } from '../network/gameClient'
import { useT } from '../i18n'
import { AbilitiesPanel } from './AbilitiesPanel'
import { ConfirmDialog } from './ConfirmDialog'
import { DropdownSelect } from './DropdownSelect'
import { DungeonModal } from './DungeonModal'
import { Modal } from './Modal'
import { QueueLocationPicker } from './QueueLocationPicker'
import { UnitNumber } from './UnitNumber'
import '../styles/yuanshen.css'

interface ActionViews {
  Card: ComponentType<{ action: ActionDefinition; nodeId?: string | null; onOpen: (action: ActionDefinition) => void }>
  Detail: ComponentType<{ action: ActionDefinition; yuanshen: boolean; onClose: () => void }>
}

type Unit = NonNullable<WorldState['yuanshen']>

export const YuanshenButton = memo(function YuanshenButton(views: ActionViews) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const count = useGameStore(s => s.world.yuanshen?.queue.entries.length)
  const shen = useGameStore(s => (s.stats.realmLevel ?? 1) >= 67)
  if (count == null) return null
  return <>
    <button className="ghost-button yuanshen-open" type="button" onClick={() => setOpen(true)}>
      {t(shen ? 'insight.unit.shen' : 'insight.unit.ying')} · {count}
    </button>
    {open && <YuanshenPanel {...views} shen={shen} onClose={() => setOpen(false)} />}
  </>
})

function YuanshenPanel({ Card, Detail, shen, onClose }: ActionViews & { shen: boolean; onClose: () => void }) {
  const title = useId()
  const t = useT()
  const unit = useGameStore(s => s.world.yuanshen)
  const maps = useGameStore(s => s.maps)
  const dungeons = useGameStore(s => s.dungeons)
  const actions = useGameStore(s => s.actions)
  const consciousness = useGameStore(s => resolveEffectiveRootPoints(s.combat?.consciousnessLevel ?? 0, s.stats.genjiPoints ?? 0))
  const following = useSocialStore(s => !!s.party?.activeSession && !!s.party.members.find(m => m.playerId === gameClient.playerId)?.bringYuanshen)
  const [skills, setSkills] = useState(false)
  const [destination, setDestination] = useState('')
  const [selected, setSelected] = useState<ActionDefinition | null>(null)
  const [kind, setKind] = useState('cultivation')
  const [search, setSearch] = useState('')
  const nodeId = unit?.world.nodeId
  const nodes = useMemo(() => maps.flatMap(map => map.nodes
    .filter(n => !isResidenceNodeId(n.nodeId) && isWorldNodePerceived(n, consciousness, nodeId))
    .map(n => ({ id: n.nodeId, label: `${map.name} · ${n.name}` }))), [maps, consciousness, nodeId])
  const available = useMemo(() => actions.filter(action => action.type === kind && !action.hiddenFromCatalog
    && action.executionKind !== 'travel' && action.executionKind !== 'tribulation'
    && isActionAvailableAtNode(action, nodeId ?? null) && action.name.includes(search.trim())), [actions, kind, nodeId, search])
  if (!unit) return null
  const res = unit.combatResources
  const dungeon = selected?.executionKind === 'dungeon' ? dungeons.find(d => d.dungeonId === selected.id) : null
  return <Modal className="yuanshen-panel" open labelledBy={title} onClose={onClose} size="large">
    <header className="yuanshen-row">
      <h2 id={title}>{t(shen ? 'insight.unit.shen' : 'insight.unit.ying')}</h2>
      {shen && <>
        <span>{resolveWorldLocationName(unit.world)}</span>
        <span>{t('combat.log.statHp')} <UnitNumber value={res.hitpoints} /> / <UnitNumber value={res.maxHitpoints} /></span>
        <span>{t('combat.log.statMp')} <UnitNumber value={res.manapoints} /> / <UnitNumber value={res.maxManapoints} /></span>
        <button type="button" onClick={() => setSkills(!skills)}>{t(skills ? 'insight.unit.queue' : 'insight.unit.skills')}</button>
      </>}
    </header>
    {skills ? <>
      <p>{t('insight.unit.rules')}</p>
      <AbilitiesPanel locked={following} yuanshen />
    </> : following ? <strong>{t('insight.unit.party')}</strong> : <>
      <UnitQueue unit={unit} shen={shen} />
      {shen ? <div className="yuanshen-row">
        <DropdownSelect label={t('insight.unit.travel')} value={destination || nodeId || ''} options={nodes} onSelect={setDestination} />
        <button type="button" disabled={!destination || destination === nodeId}
          onClick={() => gameClient.sendCommand('world.travel', { yuanshen: true, targetNodeId: destination })}>{t('insight.unit.travel')}</button>
        <DropdownSelect label={t('insight.unit.queue')} value={kind}
          options={(['cultivation', 'exploration', 'alchemy', 'combat'] as const).map(id => ({ id, label: actionTabLabel(id) }))}
          onSelect={id => { setKind(id); setSearch('') }} />
        <input aria-label={t('insight.unit.filter')} placeholder={t('insight.unit.filter')} type="search" value={search} onChange={event => setSearch(event.target.value)} />
      </div> : <p>{t('insight.unit.meditate')}</p>}
      <div className="action-group-list">
        {available.map(action => <Card key={action.id} action={action} nodeId={nodeId} onOpen={setSelected} />)}
        {!available.length && <p>{t('app.action.locationActionEmpty')}</p>}
      </div>
      {selected?.executionKind === 'dungeon'
        ? <DungeonModal open dungeon={dungeon ?? null} yuanshen onClose={() => setSelected(null)} />
        : selected && <Detail action={selected} yuanshen onClose={() => setSelected(null)} />}
    </>}
  </Modal>
}

function UnitQueue({ unit, shen }: { unit: Unit; shen: boolean }) {
  const t = useT()
  const { queue, world } = unit
  const actions = useGameStore(s => s.actions)
  const maps = useGameStore(s => s.maps)
  const [removeId, setRemoveId] = useState<string | null>(null)
  const [clearing, setClearing] = useState(false)
  const removal = queue.entries.find(entry => entry.entryId === removeId)
  const configure = (patch: Partial<Pick<Unit['queue'], 'loopEnabled' | 'autoTravelEnabled' | 'paused'>>) =>
    gameClient.sendCommand('queue.configure', { yuanshen: true, ...patch })
  return <section className="yuanshen-queue">
    <div className="yuanshen-row">
      <label><input type="checkbox" checked={queue.loopEnabled} onChange={e => configure({ loopEnabled: e.target.checked })} />{t('app.queue.loop')}</label>
      {shen && <label><input type="checkbox" checked={queue.autoTravelEnabled} onChange={e => configure({ autoTravelEnabled: e.target.checked })} />{t('app.queue.autoTravel')}</label>}
      <button type="button" onClick={() => configure({ paused: !queue.paused })}>{t(queue.paused ? 'app.queue.resume' : 'app.queue.pause')}</button>
      {queue.entries.length ? <button type="button" className="danger" onClick={() => setClearing(true)}>{t('app.queue.clearAll')}</button> : t('app.queue.idle')}
    </div>
    {queue.entries.map((entry, i) => {
      const battle = entry.expedition
      const move = (direction: number) => gameClient.sendCommand('queue.move', { yuanshen: true, actionInstanceId: entry.entryId, direction })
      return <div className="yuanshen-row" key={entry.entryId}>
        <strong>{i + 1}. {resolveQueueActionName(entry, actions, world, maps)} ×{entry.remainingRepeats < 0 ? '∞' : entry.remainingRepeats}</strong>
        {shen && <QueueLocationPicker yuanshen action={actions.find(a => a.id === entry.actionId)} entry={entry}
          onSelectNode={anchorNodeId => gameClient.sendCommand('queue.set_anchor', { yuanshen: true, actionInstanceId: entry.entryId, anchorNodeId })} />}
        {entry.status === 'blocked' && <span>{t('app.queue.blocked')}</span>}
        {battle?.phase === 'combat' ? battle.enemies?.map((enemy, index) => <span key={index}>{enemy.name} <UnitNumber value={enemy.hitpoints} /> / <UnitNumber value={enemy.maxHitpoints ?? 0} /></span>)
          : i === 0 && <progress aria-label={t('app.queue.progressAria')} max={1} value={battle?.progress ?? entry.progressSeconds / (entry.durationSeconds || 1)} />}
        <div className="queue-actions">
          <button type="button" aria-label={t('app.queue.moveUpAria')} disabled={!i} onClick={() => move(-1)}>↑</button>
          <button type="button" aria-label={t('app.queue.moveDownAria')} disabled={i === queue.entries.length - 1} onClick={() => move(1)}>↓</button>
          <button type="button" aria-label={t('app.queue.removeAria')} onClick={() => setRemoveId(entry.entryId)}>×</button>
        </div>
      </div>
    })}
    <ConfirmDialog open={!!removal || clearing} danger onClose={() => { setRemoveId(null); setClearing(false) }}
      title={t(clearing ? 'app.queue.clearAllConfirmTitle' : 'app.queue.removeConfirmTitle')}
      description={removal ? t('app.queue.removeConfirmDesc', { name: resolveQueueActionName(removal, actions, world, maps) }) : t('app.queue.clearAllConfirmDesc', { count: queue.entries.length })}
      onConfirm={() => removal ? gameClient.sendCommand('action.remove', { actionInstanceId: removal.entryId }) : gameClient.sendCommand('queue.clear', { yuanshen: true })} />
  </section>
}

import { useRef, useState } from 'react'
import { CharacterAvatar } from '../components/CharacterAvatar'
import { CombatAttributePanel } from '../components/CombatAttributePanel'
import { ItemIcon } from '../components/ItemIcon'
import { Modal } from '../components/Modal'
import { RealmBadge } from '../components/RealmBadge'
import { resolvePlayerActorId } from '../game/avatarStore'
import { calculateRealmInfo, formatTraitDescription } from '../game/combatConstants'
import { resolveAssetName, resolveLocalizedEntityName } from '../game/entityNames'
import { sortEquippedItemsBySlot } from '../game/equipmentOrder'
import { describeCombatTriggerList, formatNumber, formatValuation } from '../game/format'
import { useGameStore } from '../game/gameStore'
import { resolveGenjiBonusPoints } from '../game/genjiCalculations'
import { hasUnknownStaticTrait, resolveCatalogEquippedTraitViews } from '../game/traitCatalog'
import type { CombatAttributes, CombatTrigger } from '../game/types'
import { useTraitCatalogValue } from '../game/useTraitCatalog'
import { useT } from '../i18n'
import type { PlayerCardCoreDto, PlayerCardEquipmentDto } from '../network/protocol'
import { useArenaQuery } from './arenaShared'
import { exportProfile, type ProfileSection } from './ArenaProfileImage'
import type { Fighter } from './types'
import './ArenaProfile.css'

type Source = { realm: boolean; presetId: string; locked?: boolean } | { cup: string; match: string }
interface Slot { slot: number; group: string; id: string; level: number; triggers: CombatTrigger[] }
interface Profile {
  fighter: Fighter; realmLevel: number; combatExperience: number; core: PlayerCardCoreDto
  attributes: CombatAttributes; equipment: PlayerCardEquipmentDto[]; abilities: Slot[]; consumables: Slot[]
}
interface Result { profile: Profile; locked: boolean; warning: string }

export function ArenaProfileButton(source: Source) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const query = 'cup' in source ? new URLSearchParams({ cup: source.cup, match: source.match })
    : new URLSearchParams({ realm: String(source.realm), presetId: source.presetId })
  return <>
    <button type="button" className="arena-profile-button" onClick={() => setOpen(true)}>{t('social.arenaProfile.title')}</button>
    {open && <ProfileDialog key={`${query}:${'locked' in source && source.locked}`} query={query.toString()}
      history={'cup' in source} close={() => setOpen(false)} />}
  </>
}

function ProfileDialog({ query, history, close }: { query: string; history: boolean; close: () => void }) {
  const t = useT()
  const { data, error, refresh } = useArenaQuery<Result>(`/profile?${query}`)
  const status = history ? t('social.arenaProfile.history') : data?.locked ? t('social.arenaProfile.locked') : t('social.arenaProfile.preview')
  return <Modal open size="large" className="arena-profile" labelledBy="ap-title" onClose={close}>
    <header><h2 id="ap-title">{t('social.arenaProfile.title')}</h2><span>{status}</span></header>
    {error ? <div role="alert">{error} <button type="button" onClick={refresh}>{t('social.arenaProfile.retry')}</button></div>
      : data ? <Card {...data} status={status} /> : <p>{t('social.card.loading')}</p>}
  </Modal>
}

const dimensions = ['stamina', 'meridians', 'attack', 'bone', 'agility', 'consciousness'] as const

function Card({ profile, warning, status }: Result & { status: string }) {
  const t = useT()
  const stats = useRef<HTMLDivElement>(null)
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  const { fighter, core, attributes } = profile
  const actor = resolvePlayerActorId(fighter.avatar)
  const realm = calculateRealmInfo(0, profile.realmLevel)
  const score = `${t('social.card.valuation')}  ${formatValuation(fighter.score)}`
  const exp = `${t('social.card.combatExp')}  ${formatNumber(profile.combatExperience)}`
  const equipment = useGameStore(state => state.equipment)
  const catalog = useTraitCatalogValue(hasUnknownStaticTrait(attributes.traits))
  const traits = resolveCatalogEquippedTraitViews(catalog, attributes.traits, attributes.traitLevels)
  const roots = dimensions.map(id => {
    const base = core[`${id}Level`]
    const bonus = resolveGenjiBonusPoints(base, core.genjiPoints ?? 0)
    return { label: t(`insight.root.${id === 'attack' ? 'strength' : id}.name`), value: bonus ? `${base} + ${bonus}` : String(base) }
  })
  function slotRow(slot: Slot) {
    const passive = slot.group === 'internal'
    const label = slot.group === 'potion' ? t('social.card.potionGroup') : slot.group === 'general' ? t('social.arenaProfile.general') : ''
    return {
      id: slot.id, name: resolveAssetName(t, slot.id),
      prefix: passive ? t('social.arenaProfile.internal') : label ? `${label} ${slot.slot + 1}` : `#${slot.slot}`,
      value: slot.id.startsWith('item.') ? '×999' : t('social.card.abilityLevel', { level: slot.level }),
      detail: passive ? '' : describeCombatTriggerList(slot.triggers) || t('combat.trigger.unconditionalToken'),
    }
  }
  const sections: ProfileSection[] = [
    { title: t('social.arenaProfile.equipment'), columns: 3, rows: sortEquippedItemsBySlot(profile.equipment, equipment)
      .map(item => ({ id: item.itemId, name: resolveAssetName(t, item.itemId), value: `+${item.enhancementLevel}` })) },
    { title: t('social.arenaProfile.order'), columns: 2, rows: profile.abilities.map(slotRow) },
    { title: t('social.arenaProfile.traits'), columns: 2, rows: traits.map(({ id, level, def }) => ({
      name: resolveLocalizedEntityName(t, 'trait', id, def.name), value: t('social.card.abilityLevel', { level }),
      detail: formatTraitDescription(id, level) || def.description,
    })) },
    { title: t('social.card.consumables'), columns: 2, rows: profile.consumables.map(slotRow) },
  ]
  const empty = t('social.card.slotEmpty')
  async function save() {
    setSaving(true)
    setFailed(false)
    try {
      // 复用内视面板的最终百分比和增减伤文案，不另写一套点数换算。
      const values = Array.from(stats.current!.querySelectorAll('.compound-stat-main'), pill => ({
        label: pill.querySelector('.capsule-label')!.textContent!, value: pill.querySelector('.underlined-value')!.textContent!,
      }))
      await exportProfile({ actor, name: fighter.name, title: `${t('social.arenaProfile.title')} · ${status}`, warning,
        subtitle: `${realm.subStage}    ${score}    ${exp}`, roots, stats: values, sections, empty })
    } catch { setFailed(true) } finally { setSaving(false) }
  }
  return <>
    <div className="ap-actions">
      <button type="button" disabled={saving || traits.length !== (attributes.traits?.length ?? 0)} onClick={save}>
        {saving ? t('social.arenaProfile.saving') : t('social.arenaProfile.save')}
      </button>
    </div>
    <div className="ap-scroll">
      {failed && <div role="alert">{t('social.arenaProfile.failure')}</div>}
      {warning && <div role="alert">{warning}</div>}
      <div className="ap-hero">
        <div className="ap-face"><CharacterAvatar actorId={actor} name={fighter.name} role="player" /></div>
        <div className="ap-identity"><strong>{fighter.name}</strong><RealmBadge realmInfo={realm} disablePopover /></div>
        <div className="ap-score"><strong>{score}</strong><span>{exp}</span></div>
      </div>
      <div className="ap-roots">{roots.map(root => <div key={root.label}>{root.label}<b>{root.value}</b></div>)}</div>
      <h3>{t('social.card.combatAttributes')}</h3>
      <div className="ap-stats" ref={stats}>
        <CombatAttributePanel attributes={attributes} referenceLevel={profile.realmLevel} activeGroup="base" hideTabs />
        <CombatAttributePanel attributes={attributes} referenceLevel={profile.realmLevel} activeGroup="special" hideTabs />
      </div>
      {sections.map(section => <section key={section.title}>
        <h3>{section.title}</h3>
        <div className={`ap-grid ap-cols-${section.columns}`}>
          {section.rows.length === 0 && <span>{empty}</span>}
          {section.rows.map((row, i) => <div className="ap-row" key={i}>
            <div>{row.prefix && <small>{row.prefix}</small>}
              {row.id ? <ItemIcon itemId={row.id} size={29} /> : <span className="ap-seal">{row.name[0]}</span>}
              <strong>{row.name}</strong><b>{row.value}</b>
            </div>
            {row.detail && <p>{row.detail}</p>}
          </div>)}
        </div>
      </section>)}
    </div>
  </>
}

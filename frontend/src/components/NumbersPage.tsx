import { useState } from 'react'
import config from '../../../config/game-data/expected-attributes.json'
import {
  calculateRealmInfo, getAbilityCumulativeExpForLevel, MAX_REALM_LEVEL,
  REALM_LEVEL_CUMULATIVE_EXP, ROOT_CUMULATIVE_EXP, TECHNIQUE_EXP_TO_NEXT,
} from '../game/combatConstants'
import { BaseAttributeCatalog } from '../game/simulator/engine/catalog'
import { useT } from '../i18n'
import { OptionToggle } from './OptionToggle'
import '../styles/numbers.css'

const sections = ['combat', 'experience', 'baseline'] as const
const formulas = [
  'parryBreak', 'parryResolve', 'evasion', 'crit', 'critDamage', 'basicAttackBonus', 'skillBonus',
  'armor', 'magicRes', 'damage', 'attackSpeed', 'actionSpeed', 'cooldownReduction', 'healingBonus',
  'hpDrain', 'mpDrain', 'damageReflect', 'talismanDamageBonus', 'formationDamageBonus', 'threatBonus',
]
const format = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 })
const levels = Array.from({ length: MAX_REALM_LEVEL }, (_, index) => index + 1)
const base = BaseAttributeCatalog.parse(config.baseAttributeAnchors)
const expected = BaseAttributeCatalog.parseBaselineModel(base, config.baselineModel)
const attributes = {
  hp: 'hp', mp: 'mp', ad: 'physAtk', ap: 'spellAtk', armor: 'armor', mr: 'magicRes',
  acc: 'accuracy', eva: 'evasion', crit: 'crit', cavoid: 'critAvoid', breakPt: 'parryBreak', parry: 'parryResolve',
} as const
const columns = Object.keys(attributes) as Array<keyof typeof attributes>

// 技艺从零级起，末尾的零需求是封顶标记，不再生成下一级。
const technique = [0]
for (const cost of TECHNIQUE_EXP_TO_NEXT) {
  if (cost <= 0) break
  technique.push(technique[technique.length - 1] + cost)
}
const curves = {
  realm: REALM_LEVEL_CUMULATIVE_EXP.slice(1), technique,
  ability: levels.map(getAbilityCumulativeExpForLevel), root: ROOT_CUMULATIVE_EXP,
}

function ExperienceTable() {
  const t = useT()
  const [kind, setKind] = useState<keyof typeof curves>('realm')
  const values = curves[kind]
  const first = kind === 'realm' || kind === 'ability' ? 1 : 0
  return <>
    <div className="numbers-filter">
      <OptionToggle ariaLabel={t('app.numbers.experience')} value={kind} onChange={setKind}
        options={(['realm', 'technique', 'ability', 'root'] as const).map(value => ({ value, label: t(`app.numbers.${value}`) }))} />
      {kind === 'realm' && <small>{t('app.numbers.realmNote')}</small>}
    </div>
    <div className="numbers-scroll" key={kind}>
      <table aria-label={t(`app.numbers.${kind}`)}>
        <thead><tr><th>{kind === 'root' ? t('app.numbers.points') : t('app.numbers.level')}</th>
          <th>{t('app.numbers.cumulative')}</th><th>{t('app.numbers.next')}</th></tr></thead>
        <tbody>{values.map((total, i) => <tr key={i}>
          <th scope="row">{first + i}{kind === 'realm' && ` · ${calculateRealmInfo(0, first + i).minorName}`}</th>
          <td>{format.format(total)}</td><td>{i + 1 < values.length ? format.format(values[i + 1] - total) : '—'}</td>
        </tr>)}</tbody>
      </table>
    </div>
  </>
}

function BaselineTable() {
  const t = useT()
  const [kind, setKind] = useState<'base' | 'expected'>('base')
  const catalog = kind === 'base' ? base : expected
  return <>
    <OptionToggle ariaLabel={t('app.numbers.baseline')} value={kind} onChange={setKind}
      options={(['base', 'expected'] as const).map(value => ({ value, label: t(`app.numbers.${value}`) }))} />
    <div className="numbers-scroll">
      <table aria-label={t(`app.numbers.${kind}`)}>
        <thead><tr><th>{t('app.numbers.level')}</th><th>{t('app.numbers.tier')}</th>
          {columns.map(key => <th key={key}>{t(`insight.combat.${attributes[key]}`)}</th>)}</tr></thead>
        <tbody>{levels.map(level => {
          const row = catalog.at(level)
          return <tr key={level}><th scope="row">{level}</th><td>T{base.tierAt(level)}</td>
            {columns.map(key => <td key={key}>{format.format(row[key])}</td>)}</tr>
        })}</tbody>
      </table>
    </div>
  </>
}

export default function NumbersPage() {
  const t = useT()
  const [section, setSection] = useState<typeof sections[number]>('combat')
  return <section className="panel numbers-page" aria-label={t('app.nav.numbers')}>
    <div className="insight-sub-tabs">
      {sections.map(key => <button type="button" key={key} aria-pressed={section === key}
        className={`insight-sub-tab-btn${section === key ? ' active' : ''}`}
        onClick={() => setSection(key)}>{t(`app.numbers.${key}`)}</button>)}
    </div>
    {section === 'experience' ? <ExperienceTable /> : section === 'baseline' ? <BaselineTable /> :
      <dl className="numbers-scroll numbers-formulas">{formulas.map(key => {
        const label = key === 'damage' ? 'app.numbers.damage' : `insight.combat.${key}`
        return <div key={key}><dt>{t(label)}</dt><dd>{t(`${label}Tooltip`)}</dd></div>
      })}</dl>}
  </section>
}

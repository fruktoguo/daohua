import { useT } from '../i18n'
import type { PillTone } from './PillLabel'

/** 仙纹跟随顺位而非属性。前三位用展开的主纹，后续逐渐收成单笔小印。 */
const seals: readonly [PillTone, string][] = [
  // 飞剑、莲华、灵焰
  ['gold', 'M12 0 15 6 14 15 12 16 10 15 9 6ZM7 4Q0 10 7 15Q4 10 7 4M17 4Q24 10 17 15Q20 10 17 4M2 14L12 17 22 14 18 19 13.5 19 13.5 22 12 24 10.5 22 10.5 19 6 19Z'],
  ['amber', 'M12 1Q5 10 12 17Q19 10 12 1M2 6Q2 16 11 19Q7 14 7 10ZM22 6Q22 16 13 19Q17 14 17 10ZM0 15Q3 23 12 21Q21 23 24 15L12 20Z'],
  ['crimson', 'M11 1C13 8 5 8 7 15Q4 13 4 9Q0 19 11 23Q7 19 13 12Q12 16 15 17Q17 15 17 13Q20 19 14 23Q25 20 20 7L17 11Q18 5 11 1'],
  // 星芒、弦月、仙羽
  ['violet', 'M12 0 15 9 24 12 15 15 12 24 9 15 0 12 9 9ZM12 8 10 12 12 16 14 12ZM4 4 9 6 6 9ZM20 4 18 9 15 6ZM4 20 6 15 9 18ZM20 20 15 18 18 15Z'],
  ['indigo', 'M15 2A10 10 0 1 0 22 15A9 9 0 0 1 15 2M17 4 18.5 8.5 23 10 18.5 11.5 17 16 15.5 11.5 11 10 15.5 8.5Z'],
  ['cyan', 'M2 23Q11 11 18 6L7 14Q8 5 23 1L20 9 14 11 19 11 16 15 11 16 15 17 6 20Z'],
  // 流云、竹叶、远山
  ['teal', 'M1 12Q1 7 6 8C9 0 20 3 19 10Q23 10 23 15Q21 21 11 19C18 18 22 15 19 13Q17 12 15 14C18 6 9 5 8 11Q4 9 1 12M0 15Q4 11 13 14Q7 15 5 19Q5 15 0 15'],
  ['emerald', 'M3 22Q10 16 10 5L13 2Q13 16 3 22M13 14Q15 6 23 5Q21 12 13 14M8 15Q2 12 2 5Q8 8 8 15M11 16Q18 15 20 22Z'],
  ['jade', 'M0 19 7 8 9 12 14 2 23 19 14 10 10 17 7 13ZM4 21 14 14 20 20 14 18Z'],
  // 如意、玉璧、灵露
  ['bronze', 'M3 22Q3 15 13 11C4 12 6 3 12 5Q17-2 20 6Q26 11 18 14Q10 13 3 22M11 8Q14 12 19 9Q17 6 16 8Q14 6 11 8'],
  ['silver', 'M12 2a10 10 0 1 0 0 20a10 10 0 1 0 0-20M12 6a6 6 0 1 0 0 12a6 6 0 1 0 0-12M12 8 15 12 12 16 9 12Z'],
  ['slate', 'M12 1C11 6 5 10 5 15A7 7 0 0 0 19 15C19 10 13 6 12 1M12 20Q5 18 9 12Q9 17 12 20'],
]

const universalSeal: [PillTone, string] = ['sky', 'M12 1a11 11 0 1 0 0 22a11 11 0 1 0 0-22M12 3a9 9 0 0 1 0 18a4.5 4.5 0 0 0 0-9a4.5 4.5 0 0 1 0-9M12 6a1.5 1.5 0 1 0 0 3a1.5 1.5 0 1 0 0-3M12 15a1.5 1.5 0 1 0 0 3a1.5 1.5 0 1 0 0-3']

type Rank = number | 'universal'

function seal(rank: Rank) {
  return rank === 'universal' ? universalSeal : seals[rank]
}

export function rankTone(rank: Rank) {
  return seal(rank)[0]
}

export function EquipmentRank({ rank }: { rank: Rank }) {
  const t = useT()
  const label = rank === 'universal' ? t('market.stat.universal') : t('market.stat.ranked', { n: rank + 1 })
  return (
    <svg className="equipment-rank" role="img" aria-label={label} width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
      <title>{label}</title>
      <path d={seal(rank)[1]} fillRule="evenodd" />
    </svg>
  )
}

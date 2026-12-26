import { useT } from '../i18n'
import type { PillTone } from './PillLabel'

/** 印文和颜色只表示位置，不随属性交换。 */
const seals: readonly [PillTone, string][] = [
  ['gold', 'I'], ['amber', 'II'], ['crimson', 'III'], ['violet', 'IV'],
  ['indigo', 'V'], ['cyan', 'VI'], ['teal', 'VII'], ['emerald', 'VIII'],
  ['jade', 'IX'], ['bronze', 'X'], ['silver', 'XI'], ['slate', 'XII'],
]

type Rank = number | 'universal'

export function rankTone(rank: Rank): PillTone {
  return rank === 'universal' ? 'sky' : seals[rank][0]
}

export function EquipmentRank({ rank }: { rank: Rank }) {
  const t = useT()
  const label = rank === 'universal' ? t('market.stat.universal') : t('market.stat.ranked', { n: rank + 1 })
  return (
    <svg className="equipment-rank" role="img" aria-label={label} width="28" height="24" viewBox="0 0 28 24" fill="currentColor">
      <title>{label}</title>
      {rank === 'universal' ? (
        <path transform="translate(4 2) scale(.83)" fillRule="evenodd" d="M12 1a11 11 0 1 0 0 22a11 11 0 1 0 0-22M12 3a9 9 0 0 1 0 18a4.5 4.5 0 0 0 0-9a4.5 4.5 0 0 1 0-9M12 6a1.5 1.5 0 1 0 0 3a1.5 1.5 0 1 0 0-3M12 15a1.5 1.5 0 1 0 0 3a1.5 1.5 0 1 0 0-3" />
      ) : (
        <>
          <path d="M14 0l2 2.5L14 5l-2-2.5ZM11 2Q4 2 1 9Q5 4 11 3ZM17 2Q24 2 27 9Q23 4 17 3Z" />
          <text x="14" y="17" textAnchor="middle" fontFamily="'Times New Roman', serif" fontWeight="bold" fontSize="16"
            textLength={seals[rank][1].length >= 3 ? 21 : undefined} lengthAdjust="spacingAndGlyphs">{seals[rank][1]}</text>
          <path d="M14 18l3 3-3 3-3-3ZM12 19Q6 19 1 15Q4 21 10 21ZM16 19Q22 19 27 15Q24 21 18 21ZM11 23Q7 23 4 21Q8 21 11 23M17 23Q21 23 24 21Q20 21 17 23" />
        </>
      )}
    </svg>
  )
}

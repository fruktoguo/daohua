import type { FabaoState } from '../../fabaoTypes'

/** 五秒自回：提取只看旧余额，余量不足按实扣除，本拍注入下拍可用。 */
export function regenerateMana(storage: FabaoState | undefined, mana: number, maximum: number, regen: number): number {
  const normal = Math.min(maximum, mana + regen)
  if (!storage) return normal
  const reserve = Math.min(storage.jindanMana, storage.maxJindanMana)
  const draw = regen > 0 && mana * 100 < storage.jindanThreshold * maximum
    ? Math.min(4 * regen, reserve, maximum - normal) : 0
  storage.jindanMana = Math.min(storage.maxJindanMana, reserve - draw + Math.max(0, regen))
  return normal + draw
}

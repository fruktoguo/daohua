import type { GameDataCatalog } from './catalog.ts'
import { BUFF_CHANNELS, BuffEffectChannel, BuffEffectTickGroup, parseConsumableEffects, type BuffEffect } from './rules.ts'

/** 与正式战斗一致：显式声明优先，否则只有自然回复通道随寻怪时间推进。 */
export function usesWallClock(effects: readonly BuffEffect[] | null | undefined, scope?: unknown): boolean {
  const key = typeof scope === 'string' ? scope.toLowerCase() : undefined
  if (key === 'wall' || key === 'combat') return key === 'wall'
  return effects?.some(e => e.value !== 0 && BUFF_CHANNELS[e.channel].tickGroup === BuffEffectTickGroup.Regen5s) ?? false
}

export function recoveryBuffs(catalog: GameDataCatalog, itemId: string, effectPoints = 0) {
  const consumable = catalog.rawItems.get(itemId)?.consumable as { buffs?: Record<string, unknown>[] } | undefined
  const result = []
  for (const buff of consumable?.buffs ?? []) {
    const effects = parseConsumableEffects(buff, effectPoints, true)
    if (usesWallClock(effects, buff.clockScope)) {
      result.push({ buffId: String(buff.buffId), effects, teamWide: catalog.items.get(itemId)?.subCategory === 'formation' && buff.teamWide !== false })
    }
  }
  return result
}

/** 同名阵盘只贡献一次，先加固定值再乘回复比例。 */
export class PreparationRegen {
  private readonly seen = new Set<string>()
  hpFlat = 0
  mpFlat = 0
  hpPost = 0
  mpPost = 0

  add(buffId: string, effects: readonly BuffEffect[] | null | undefined, stacks = 1): void {
    if (!effects || this.seen.has(buffId)) return
    this.seen.add(buffId)
    for (const { channel, value } of effects) {
      switch (channel) {
        case BuffEffectChannel.HpRegen: this.hpFlat += value * stacks; break
        case BuffEffectChannel.MpRegen: this.mpFlat += value * stacks; break
        case BuffEffectChannel.HpRegenPostRatio: this.hpPost += value * stacks; break
        case BuffEffectChannel.MpRegenPostRatio: this.mpPost += value * stacks; break
      }
    }
  }
}

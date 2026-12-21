/** 非负配表数值：最小步长为一，千以上保留三位有效数字，与 GameNumber.Round 一致。 */
export function roundGameNumber(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0
  const step = value < 1000 ? 1 : 10 ** (Math.floor(Math.log10(value)) - 2)
  return Math.round(value / step) * step
}

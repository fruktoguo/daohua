/** 双极每层转化 0.5%，只按释放功法等级增长，预览与模拟器共用。 */
export function attackConversionStacks(yin: boolean, level: number): number {
  const offset = Math.max(1, level) - 1
  return yin ? 150 + 3 * offset : 50 + offset
}

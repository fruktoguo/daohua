/**
 * 看板娘掉落静默窗口（纯内存轻量时间戳，零外部依赖）：
 * 当玩家执行主动资产变更操作（商店购买、坊市下单/撤单/领账、物品使用、邮件领奖等）时，
 * 推迟 3.5 秒内的背包增量稀有掉落播报，避免把买来/领来/撤单退回的物品误判为「掉落稀世珍宝」。
 */
let suppressLootUntilMs = 0

/** 延长稀有掉落播报静默窗（单位：毫秒，默认 3500ms）。 */
export function suppressMascotLootAlert(durationMs = 3_500, nowMs = Date.now()): void {
  const until = nowMs + Math.max(0, durationMs)
  if (until > suppressLootUntilMs) {
    suppressLootUntilMs = until
  }
}

/** 读取当前稀有掉落静默截止时刻（Unix 毫秒）。 */
export function getMascotLootSuppressUntilMs(): number {
  return suppressLootUntilMs
}

/** 重置静默窗口（账号切换或测试重置用）。 */
export function resetMascotLootSuppress(): void {
  suppressLootUntilMs = 0
}

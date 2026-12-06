import '../../test-loader.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'

const { formatMonthlyCardRemaining, useCheckinStore } = await import('./checkinStore.ts')

test('formatMonthlyCardRemaining 正确格式化月卡剩余时长', () => {
  const dict = {
    'app.checkin.monthlyCardLessThanMinute': '不足1分',
    'app.checkin.monthlyCardRemainingDaysHours': '{days}天{hours}时',
    'app.checkin.monthlyCardRemainingHoursMinutes': '{hours}时{minutes}分',
    'app.checkin.monthlyCardRemainingMinutes': '{minutes}分',
  }
  const t = (key, params = {}) => {
    let text = dict[key] ?? key
    for (const [k, v] of Object.entries(params)) text = text.replace(`{${k}}`, String(v))
    return text
  }

  assert.equal(formatMonthlyCardRemaining(30, t), '不足1分')
  assert.equal(formatMonthlyCardRemaining(5 * 60, t), '5分')
  assert.equal(formatMonthlyCardRemaining(3 * 3600 + 15 * 60, t), '3时15分')
  assert.equal(formatMonthlyCardRemaining(29 * 86400 + 23 * 3600, t), '29天23时')
})

test('checkinStore 透传月卡到期时刻与首开免费皮肤标志', () => {
  useCheckinStore.getState().applySummary({
    canClaimToday: true,
    todayDate: '2026-12-06',
    dayIndex: 20793,
    streakDays: 1,
    totalDays: 1,
    lastRewardMerit: null,
    isBot: false,
    monthlyCardExpiresAtUnixSeconds: 1800000000,
    monthlyCardFreeAvatarAvailable: true,
  })
  const summary = useCheckinStore.getState().summary
  assert.equal(summary?.monthlyCardExpiresAtUnixSeconds, 1800000000)
  assert.equal(summary?.monthlyCardFreeAvatarAvailable, true)

  // 同日 status 已加载时，applySummary 必须同步刷新 status 中的月卡到期与免费皮肤标志，避免消费后被旧 status 遮蔽
  useCheckinStore.setState({
    status: {
      canClaimToday: false,
      todayDate: '2026-12-06',
      dayIndex: 20793,
      streakDays: 1,
      totalDays: 1,
      lastRewardMerit: 50,
      todayRewardMerit: 50,
      todayFortuneTier: 'good',
      weekFortuneTier: 'good',
      weekDays: 1,
      weekMerit: 50,
      weekDaysMask: 1,
      monthDays: 1,
      monthMerit: 50,
      nextResetUnixSeconds: 1800086400,
      isBot: false,
      monthlyCardExpiresAtUnixSeconds: 1800000000,
      monthlyCardFreeAvatarAvailable: true,
    },
  })
  useCheckinStore.getState().applySummary({
    canClaimToday: false,
    todayDate: '2026-12-06',
    dayIndex: 20793,
    streakDays: 1,
    totalDays: 1,
    lastRewardMerit: 50,
    isBot: false,
    monthlyCardExpiresAtUnixSeconds: 1802592000,
    monthlyCardFreeAvatarAvailable: false,
  })
  assert.equal(useCheckinStore.getState().status?.monthlyCardExpiresAtUnixSeconds, 1802592000)
  assert.equal(useCheckinStore.getState().status?.monthlyCardFreeAvatarAvailable, false)
})

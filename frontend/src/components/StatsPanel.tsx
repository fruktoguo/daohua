import { memo, useEffect, useState } from 'react'
import { useGameStore } from '../game/gameStore'
import { resolveQueueActionName } from '../game/ids'
import { useSocialStore } from '../game/socialStore'
import { useT } from '../i18n'
import { ItemReference } from './ItemDisplay'
import { ReportBlock } from './reportSections'
import { ReportBriefSection } from './ReportBriefSection'
import { StagedLootSection } from './StagedLootSection'

export type StatsViewMode = 'brief' | 'detailed'

/**
 * 行动统计面板 (StatsPanel)
 *
 * 展示当前队首行动或所选队伍成员的行动收益：
 * 1. 视图切换：简要 (Brief) 与 详细 (Detailed) 双模式 Tab，默认为简要；
 *    - 简要：基于已流逝时长换算为平均每日灵石收益估值、战斗频次/轮次效率、每小时修为与战斗经验速率；
 *    - 详细：保留既有行动账本结构（遭遇/击杀/死亡/斗法/物品得失/修为底蕴六维经验明细）；
 * 2. 队伍协同：队伍有其他队友时，顶栏支持在「本人」与「队友」间自由切换查看各自行动收益；
 * 3. 斗法暂存区：查看本人时只要 duel.stagedItems 非空即持续展示（不受队首是否仍勾选斗法限制）。
 */
/** 读取当前估算的服务端时间（秒），剥离对高频浮点同步时钟的响应式订阅 */
function readStatsServerNowSeconds(): number {
  const s = useGameStore.getState()
  return s.serverTimeUnixSeconds + Math.max(0, performance.now() - s.lastSyncPerformanceTime) / 1000
}

export const StatsPanel = memo(function StatsPanel(): React.JSX.Element {
  const t = useT()
  const myPlayerId = useGameStore(state => state.playerId)
  const myName = useGameStore(state => state.name)
  const selfCurrentReport = useGameStore(state => state.duel.currentReport)
  const hasStagedItems = useGameStore(state => state.duel.stagedItems.length > 0)
  const world = useGameStore(state => state.world)
  const maps = useGameStore(state => state.maps)
  const actions = useGameStore(state => state.actions)

  // 队伍信息与队友收益查询
  const party = useSocialStore(state => state.party)
  const teammateReports = useSocialStore(state => state.teammateReports)
  const requestTeammateReport = useSocialStore(state => state.requestTeammateReport)

  // 状态：选中的成员（空串或等于 myPlayerId 表示本人）
  const [selectedMemberId, setSelectedMemberId] = useState<string>(myPlayerId ?? '')
  // 状态：视图模式（简要 vs 详细），默认简要
  const [viewMode, setViewMode] = useState<StatsViewMode>('brief')

  const partyMembers = party?.members ?? []
  const hasTeammates = partyMembers.length > 1

  // 若无队友或选中的队友离开队伍，自动回退到本人并停止无效轮询
  const selectedMemberStillInParty = !selectedMemberId
    || selectedMemberId === myPlayerId
    || (hasTeammates && partyMembers.some(m => m.playerId === selectedMemberId))
  useEffect(() => {
    if ((!hasTeammates && selectedMemberId !== myPlayerId) || !selectedMemberStillInParty) {
      setSelectedMemberId(myPlayerId ?? '')
    }
  }, [hasTeammates, myPlayerId, selectedMemberId, selectedMemberStillInParty])

  const isSelf = !selectedMemberId || selectedMemberId === myPlayerId
  const selectedTeammate = !isSelf ? partyMembers.find(m => m.playerId === selectedMemberId) : null

  // 选中队友时自动拉取/刷新战报数据（若缓存为空或已超过 5 秒）
  useEffect(() => {
    if (!isSelf && selectedMemberId) {
      const cached = teammateReports[selectedMemberId]
      if (!cached || (Date.now() - cached.updatedAtMs > 5000 && !cached.loading && !cached.error)) {
        requestTeammateReport(selectedMemberId)
      }
    }
  }, [isSelf, selectedMemberId, teammateReports, requestTeammateReport])

  // 当前展示的账本
  const teammateEntry = !isSelf && selectedMemberId ? teammateReports[selectedMemberId] : null
  const current = isSelf ? selfCurrentReport : (teammateEntry?.report ?? null)
  const isLoadingTeammate = !isSelf && Boolean(teammateEntry?.loading && !teammateEntry.report)

  // 只要查看本人且存在待入袋暂存物品即持续展示，即使已关闭斗法或切去其他行动也不隐藏
  const showStaged = isSelf && hasStagedItems

  const duelGained = (isSelf ? current?.duelItemsGained : null) ?? []
  const duelLost = (isSelf ? current?.duelItemsLost : null) ?? []
  const showDuelResults = isSelf && (duelGained.length > 0 || duelLost.length > 0)
  const hasDuelSection = showStaged || showDuelResults

  // 「进行中」时长需要每秒刷新：仅当前账本存在时启用 tick，并在页面隐藏时暂停刷新
  const needsTick = Boolean(current)
  const [nowSeconds, setNowSeconds] = useState<number>(readStatsServerNowSeconds)
  useEffect(() => {
    if (!needsTick) return undefined
    const refresh = () => {
      if (document.visibilityState === 'hidden') return
      setNowSeconds(readStatsServerNowSeconds())
    }
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        setNowSeconds(readStatsServerNowSeconds())
      }
    }
    setNowSeconds(readStatsServerNowSeconds())
    const timer = window.setInterval(refresh, 1000)
    document.addEventListener('visibilitychange', handleVisibility)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', handleVisibility)
    }
  }, [needsTick])

  // 以「快照服务端时刻 + 距上次同步的本地流逝」估算当前服务端时间
  const estimatedServerNow = Math.max(nowSeconds, readStatsServerNowSeconds())

  const isEmpty = !isLoadingTeammate && !current && (!isSelf || !hasDuelSection)

  const actionTitle = current
    ? resolveQueueActionName(current, actions, world, maps)
    : ''

  return (
    <section aria-label={t('combat.report.title')} className="battle-report-panel">
      <header className="battle-report-header">
        <div className="battle-report-header-left">
          <span className="battle-report-title" id="battle-report-panel-title">{t('combat.report.title')}</span>
          {/* 简要 / 详细 模式切换页签 */}
          <nav aria-label={t('combat.report.viewModeAria')} className="expedition-tabs battle-report-mode-tabs" role="tablist">
            <button
              aria-selected={viewMode === 'brief'}
              className={viewMode === 'brief' ? 'active' : ''}
              onClick={() => setViewMode('brief')}
              role="tab"
              type="button"
            >{t('combat.report.modeBrief')}</button>
            <button
              aria-selected={viewMode === 'detailed'}
              className={viewMode === 'detailed' ? 'active' : ''}
              onClick={() => setViewMode('detailed')}
              role="tab"
              type="button"
            >{t('combat.report.modeDetailed')}</button>
          </nav>
        </div>

        {/* 队伍成员切换栏（组队且成员 > 1 时可见） */}
        {hasTeammates && (
          <nav aria-label={t('combat.report.membersAria')} className="expedition-tabs battle-report-member-tabs" role="tablist">
            {partyMembers.map(member => {
              const memberIsSelf = member.playerId === myPlayerId
              const active = memberIsSelf ? isSelf : member.playerId === selectedMemberId
              return (
                <button
                  aria-selected={active}
                  className={active ? 'active' : ''}
                  key={member.playerId}
                  onClick={() => setSelectedMemberId(member.playerId)}
                  role="tab"
                  type="button"
                >
                  {memberIsSelf
                    ? t('combat.report.selfTab', { name: myName || member.displayName })
                    : member.displayName}
                </button>
              )
            })}
          </nav>
        )}
      </header>

      {teammateEntry?.error && (
        <p role="status">
          {teammateEntry.error === 'timeout' ? t('common.net.requestTimeout') : t('social.card.errorGeneric')}{' '}
          <button type="button" onClick={() => requestTeammateReport(selectedMemberId)}>{t('app.mail.retry')}</button>
        </p>
      )}
      {isLoadingTeammate ? (
        <p className="battle-report-loading">{t('combat.report.loadingTeammate')}</p>
      ) : isEmpty ? (
        <p className="battle-report-empty">
          {isSelf ? t('combat.report.empty') : t('combat.report.teammateEmpty', { name: selectedTeammate?.displayName ?? '' })}
        </p>
      ) : (
        <div className="battle-report-body">
          {current && (
            viewMode === 'brief' ? (
              <ReportBriefSection
                badge={t('combat.report.ongoing')}
                className="battle-report-block--current"
                nowSeconds={estimatedServerNow}
                report={current}
                title={actionTitle}
              />
            ) : (
              <ReportBlock
                badge={t('combat.report.ongoing')}
                className="battle-report-block--current"
                nowSeconds={estimatedServerNow}
                report={current}
                title={actionTitle}
              />
            )
          )}
          {isSelf && hasDuelSection && (
            <div className="battle-report-staged">
              {showStaged && <StagedLootSection variant="inline" />}
              {showDuelResults && (
                <div className="battle-report-staged-group">
                  <div className="battle-report-item-columns">
                    {duelGained.length > 0 && (
                      <div className="battle-report-item-column">
                        <span className="battle-report-staged-title">{t('combat.report.duelItemsGained')}</span>
                        <div className="battle-report-items">
                          {duelGained.map(item => (
                            <ItemReference amount={item.quantity} itemId={item.itemId} key={item.itemId} />
                          ))}
                        </div>
                      </div>
                    )}
                    {duelLost.length > 0 && (
                      <div className="battle-report-item-column">
                        <span className="battle-report-staged-title">{t('combat.report.duelItemsLost')}</span>
                        <div className="battle-report-items">
                          {duelLost.map(item => (
                            <ItemReference amount={item.quantity} itemId={item.itemId} key={item.itemId} />
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  )
})

import { useState, type FormEvent } from 'react'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import { opsGet, opsPost } from '../opsClient'
import type {
  OpsPlayerCardAccessItem,
  OpsPlayerCardAccessList,
  OpsPlayerCardAccessUpsertResult,
} from '../opsTypes'
import {
  OpsAsyncView,
  OpsCard,
  OpsPill,
  OpsTable,
  formatTime,
  useOpsData,
} from '../opsUi'

/** 角色名片访问配置视图：增删数据库动态名单，玩家端不展示任何标识。 */
export function OpsPlayerCardAccessView({ intervalMs }: { intervalMs: number }): React.JSX.Element {
  const { data, error, loading, reload } = useOpsData<OpsPlayerCardAccessList>(
    signal => opsGet('/player-card-access', signal),
    [],
    intervalMs,
  )
  const [target, setTarget] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [actionResult, setActionResult] = useState<string | null>(null)
  const [pendingRemove, setPendingRemove] = useState<OpsPlayerCardAccessItem | null>(null)

  const upsert = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (!target.trim()) {
      setActionError('请输入账号/玩家 UUID、角色序号、登录名或道号。')
      setActionResult(null)
      return
    }
    setBusy(true)
    setActionError(null)
    setActionResult(null)
    try {
      const result = await opsPost<OpsPlayerCardAccessUpsertResult>('/actions/player-card-access-upsert', {
        target: target.trim(),
        note: note.trim(),
      })
      setActionResult(result.created
        ? `已添加 ${result.item.displayName} #${result.item.playerSeq}。`
        : `已更新 ${result.item.displayName} #${result.item.playerSeq} 的备注。`)
      setTarget('')
      setNote('')
      reload()
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  const remove = async (): Promise<void> => {
    if (!pendingRemove) return
    setBusy(true)
    setActionError(null)
    setActionResult(null)
    try {
      await opsPost('/actions/player-card-access-remove', { accountId: pendingRemove.accountId })
      setActionResult(`已移除 ${pendingRemove.displayName} #${pendingRemove.playerSeq}。`)
      reload()
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <OpsAsyncView loading={loading} error={error} hasData={data !== null} onRetry={reload}>
        {data && (
          <>
            <OpsCard
              title="名片访问配置"
              extra={<OpsPill tone="qi">{data.items.length} 个账号</OpsPill>}
            >
              <form className="ops-toolbar ops-player-card-access-form" onSubmit={event => void upsert(event)}>
                <label>
                  目标账号
                  <input
                    value={target}
                    placeholder="UUID / 序号 / 登录名 / 道号"
                    disabled={busy}
                    onChange={event => {
                      setTarget(event.target.value)
                      setActionError(null)
                      setActionResult(null)
                    }}
                  />
                </label>
                <label>
                  备注
                  <input
                    value={note}
                    maxLength={120}
                    placeholder="可选，仅后台可见"
                    disabled={busy}
                    onChange={event => setNote(event.target.value)}
                  />
                </label>
                <button type="submit" disabled={busy}>{busy ? '执行中…' : '添加或更新'}</button>
              </form>
              <p className="ops-note">调整后立即生效。仅对「完全隐藏」生效；「付费查阅」仍需按原价解锁。</p>
              {actionError && <div className="ops-error-text">{actionError}</div>}
              {actionResult && <p className="ops-result">{actionResult}</p>}
            </OpsCard>

            <OpsCard title="当前名单">
              <OpsTable
                rows={data.items}
                rowKey={item => item.accountId}
                empty="当前没有配置账号。"
                columns={[
                  { header: '角色', cell: item => `${item.displayName} #${item.playerSeq}` },
                  { header: '登录名', cell: item => item.loginName },
                  { header: '账号 ID', cell: item => <code>{item.accountId}</code> },
                  { header: '备注', cell: item => item.note || '—' },
                  { header: '创建时间', cell: item => formatTime(item.createdAt) },
                  { header: '更新时间', cell: item => formatTime(item.updatedAt) },
                  {
                    header: '操作',
                    cell: item => (
                      <button type="button" disabled={busy} onClick={() => setPendingRemove(item)}>
                        移除
                      </button>
                    ),
                  },
                ]}
              />
            </OpsCard>
          </>
        )}
      </OpsAsyncView>
      <ConfirmDialog
        open={pendingRemove !== null}
        title="移除名片访问配置"
        description={pendingRemove ? `确定移除 ${pendingRemove.displayName} #${pendingRemove.playerSeq} 吗？该账号之后查看完全隐藏的名片将不再直接开放。` : ''}
        confirmLabel="确认移除"
        danger
        onConfirm={() => { void remove() }}
        onClose={() => setPendingRemove(null)}
      />
    </>
  )
}

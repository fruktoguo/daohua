import { useEffect, useState } from 'react'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import { opsGetAccountAbuse, opsUpdateAccountAbusePolicy } from '../opsClient'
import type {
  OpsAccountAbuseOverview,
  OpsAccountAbusePolicy,
} from '../opsTypes'
import {
  OpsAsyncView,
  OpsCard,
  OpsPill,
  OpsStat,
  OpsStatGrid,
  OpsTable,
  formatNumber,
  formatTime,
  useOpsData,
} from '../opsUi'

const SOFT_RISK_MODULES = new Set(['deviceConfigHash', 'ipAddress', 'network', 'browserFingerprint', 'registrationVelocity'])
const QUOTA_MODULES = new Set(['deviceId', 'accountAssociation', 'onlineDeviceQuota'])
const MAX_DEVICE_QUOTA_OVERRIDES = 128
const REJECTED_QUOTA_PREFIX_RE = /^(device_config|ip|network|user_agent|headless):/i
const DEVICE_QUOTA_PREFIX_RE = /^(device|device_id|person):(.*)$/i
const HEX_PREFIX_RE = /^[0-9a-fA-F]{8,64}$/

function stripControlChars(input: string): string {
  let out = ''
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < input.length ? input.charCodeAt(i + 1) : 0
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += input[i] + input[i + 1]
        i++
      }
      continue
    }
    if ((code >= 0xdc00 && code <= 0xdfff) || code <= 0x1f || (code >= 0x7f && code <= 0x9f)) {
      continue
    }
    out += input[i]
  }
  return out.trim()
}

function canonicalQuotaTargetKey(rawTarget: string): string {
  const clean = stripControlChars(rawTarget)
  const deviceMatch = DEVICE_QUOTA_PREFIX_RE.exec(clean)
  if (deviceMatch) {
    return `device:${deviceMatch[2].trim().toLowerCase()}`
  }
  const account = /^account:/i.test(clean) ? clean.slice('account:'.length).trim() : clean
  return `account:${account.toLowerCase()}`
}

function parseQuotaOverrideTarget(rawTarget: string): {
  target: string
  canonicalKey: string
  error: string | null
} {
  const clean = stripControlChars(rawTarget)
  if (!clean) {
    return { target: '', canonicalKey: '', error: '请输入白名单目标（账号名或 device:哈希前缀）。' }
  }
  if (clean.length > 128) {
    return { target: '', canonicalKey: '', error: '白名单目标长度不得超过 128 个字符。' }
  }
  if (REJECTED_QUOTA_PREFIX_RE.test(clean)) {
    return {
      target: '',
      canonicalKey: '',
      error: '白名单不支持 device_config:/ip:/network: 软信号前缀，请填写账号名或 device:/device_id:/person: 哈希前缀。',
    }
  }
  const deviceMatch = DEVICE_QUOTA_PREFIX_RE.exec(clean)
  if (deviceMatch) {
    const hex = deviceMatch[2].trim()
    if (!HEX_PREFIX_RE.test(hex)) {
      return { target: '', canonicalKey: '', error: '设备/主体哈希前缀必须为 8~64 位十六进制字符。' }
    }
    const normalized = `device:${hex.toLowerCase()}`
    return { target: normalized, canonicalKey: normalized, error: null }
  }
  if (/^account:/i.test(clean)) {
    const account = clean.slice('account:'.length).trim()
    if (!account) {
      return { target: '', canonicalKey: '', error: 'account: 后必须填写有效登录账号名。' }
    }
    return { target: `account:${account}`, canonicalKey: `account:${account.toLowerCase()}`, error: null }
  }
  return { target: clean, canonicalKey: `account:${clean.toLowerCase()}`, error: null }
}

/** 账号检测视图：策略开关、风险计数、脱敏关联和近期事件。 */
export function OpsAccountAbuseView({ intervalMs }: { intervalMs: number }): React.JSX.Element {
  const { data, error, loading, reload } = useOpsData<OpsAccountAbuseOverview>(
    signal => opsGetAccountAbuse(signal),
    [],
    intervalMs,
  )
  const [draft, setDraft] = useState<OpsAccountAbusePolicy | null>(null)
  const [dirty, setDirty] = useState(false)
  const [pending, setPending] = useState(false)
  const [busy, setBusy] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [saveResult, setSaveResult] = useState<string | null>(null)
  const [newOverrideTarget, setNewOverrideTarget] = useState('')
  const [newOverrideLimit, setNewOverrideLimit] = useState(10)
  const [newOverrideNote, setNewOverrideNote] = useState('')

  useEffect(() => {
    if (data && !dirty) setDraft(clonePolicy(data.policy))
  }, [data, dirty])

  const updateDraft = (update: (policy: OpsAccountAbusePolicy) => OpsAccountAbusePolicy): void => {
    setDraft(current => current ? update(current) : current)
    setDirty(true)
    setSaveError(null)
    setSaveResult(null)
  }

  const savePolicy = async (): Promise<void> => {
    if (!draft) return
    setBusy(true)
    setSaveError(null)
    setSaveResult(null)
    try {
      await opsUpdateAccountAbusePolicy(toPolicyPayload(draft))
      setSaveResult('账号检测策略已更新。')
      setPending(false)
      setDirty(false)
      reload()
    } catch (cause) {
      setSaveError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <OpsAsyncView loading={loading} error={error} hasData={data !== null} onRetry={reload}>
        {data && draft && (
          <>
            <OpsCard
              title="账号检测策略"
              extra={<OpsPill tone={draft.enabled ? 'jade' : 'muted'}>{draft.enabled ? '检测已启用' : '检测已停用'}</OpsPill>}
            >
              <div className="ops-toolbar ops-account-policy-toolbar">
                <label>
                  <input
                    type="checkbox"
                    checked={draft.enabled}
                    onChange={event => updateDraft(policy => ({ ...policy, enabled: event.target.checked }))}
                  />
                  启用账号检测
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={draft.registrationEnabled}
                    onChange={event => updateDraft(policy => ({ ...policy, registrationEnabled: event.target.checked }))}
                  />
                  注册时检测
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={draft.requireDeviceSignal}
                    onChange={event => updateDraft(policy => ({ ...policy, requireDeviceSignal: event.target.checked }))}
                  />
                  必须提供设备信号
                </label>
                <label>
                  关联账号上限
                  <input
                    className="ops-number-input"
                    type="number"
                    min={1}
                    max={32}
                    value={draft.maxAccountsPerPerson}
                    onChange={event => updateDraft(policy => ({ ...policy, maxAccountsPerPerson: parseBoundedNumber(event.target.value, 1, 32, policy.maxAccountsPerPerson) }))}
                  />
                </label>
                <label>
                  设备注册上限
                  <input
                    className="ops-number-input"
                    type="number"
                    min={1}
                    max={16}
                    value={draft.maxAccountsPerDevice}
                    onChange={event => updateDraft(policy => ({ ...policy, maxAccountsPerDevice: parseBoundedNumber(event.target.value, 1, 16, policy.maxAccountsPerDevice) }))}
                  />
                </label>
                <label>
                  设备同时活跃上限
                  <input
                    className="ops-number-input"
                    type="number"
                    min={1}
                    max={32}
                    value={draft.maxActiveAccountsPerDevice}
                    onChange={event => updateDraft(policy => ({ ...policy, maxActiveAccountsPerDevice: parseBoundedNumber(event.target.value, 1, 32, policy.maxActiveAccountsPerDevice) }))}
                  />
                </label>
                <label>
                  高风险阈值
                  <input
                    className="ops-number-input"
                    type="number"
                    min={0}
                    max={100}
                    value={draft.riskThreshold}
                    onChange={event => updateDraft(policy => ({ ...policy, riskThreshold: parseBoundedNumber(event.target.value, 0, 100, policy.riskThreshold) }))}
                  />
                </label>
                <label>
                  高风险处置
                  <select value={draft.highRiskAction} onChange={event => updateDraft(policy => ({ ...policy, highRiskAction: event.target.value }))}>
                    <option value="allow">放行并记录</option>
                    <option value="review">人工复核</option>
                    <option value="deny">拒绝请求</option>
                  </select>
                </label>
                <button type="button" disabled={busy} onClick={() => setPending(true)}>保存策略</button>
              </div>
              <OpsTable
                rows={draft.modules}
                rowKey={module => module.id}
                empty="暂无检测模块。"
                columns={[
                  { header: '检测模块', cell: module => module.name || module.id },
                  {
                    header: '状态',
                    cell: module => (
                      <label className="ops-inline-check">
                        <input type="checkbox" checked={module.enabled} onChange={event => toggleModule(draft, module.id, event.target.checked, updateDraft)} />
                        {module.enabled ? <OpsPill tone="jade">启用</OpsPill> : <OpsPill tone="muted">停用</OpsPill>}
                      </label>
                    ),
                  },
                  {
                    header: '权重',
                    numeric: true,
                    cell: module => SOFT_RISK_MODULES.has(module.id) ? (
                      <input
                        className="ops-number-input"
                        type="number"
                        min={0}
                        max={100}
                        value={module.weight}
                        onChange={event => updateModule(draft, module.id, 'weight', parseBoundedNumber(event.target.value, 0, 100, module.weight), updateDraft)}
                      />
                    ) : '—',
                  },
                  {
                    header: '命中阈值',
                    numeric: true,
                    cell: module => SOFT_RISK_MODULES.has(module.id) ? (
                      <input
                        className="ops-number-input"
                        type="number"
                        min={1}
                        max={100}
                        value={module.threshold}
                        onChange={event => updateModule(draft, module.id, 'threshold', parseBoundedNumber(event.target.value, 1, 100, module.threshold), updateDraft)}
                      />
                    ) : QUOTA_MODULES.has(module.id) ? '额度限制' : '—',
                  },
                ]}
              />
              <div className="ops-toolbar ops-account-policy-toolbar" style={{ marginTop: 12 }}>
                <span className="ops-note">配额白名单（账号名或 device:哈希前缀）：</span>
                <input
                  type="text"
                  maxLength={128}
                  placeholder="如 waxl1992 或 device:a4bb518f9d71"
                  value={newOverrideTarget}
                  onChange={event => setNewOverrideTarget(event.target.value)}
                />
                <input
                  className="ops-number-input"
                  type="number"
                  min={1}
                  max={32}
                  value={newOverrideLimit}
                  onChange={event => setNewOverrideLimit(parseBoundedNumber(event.target.value, 1, 32, newOverrideLimit))}
                />
                <input
                  type="text"
                  maxLength={128}
                  placeholder="备注（可选）"
                  value={newOverrideNote}
                  onChange={event => setNewOverrideNote(event.target.value)}
                />
                <button
                  type="button"
                  disabled={busy || newOverrideTarget.trim().length === 0}
                  onClick={() => {
                    const parsed = parseQuotaOverrideTarget(newOverrideTarget)
                    if (parsed.error) {
                      setSaveError(parsed.error)
                      return
                    }
                    const hasExisting = draft.deviceQuotaOverrides.some(
                      item => canonicalQuotaTargetKey(item.target) === parsed.canonicalKey,
                    )
                    if (!hasExisting && draft.deviceQuotaOverrides.length >= MAX_DEVICE_QUOTA_OVERRIDES) {
                      setSaveError(`配额白名单最多配置 ${MAX_DEVICE_QUOTA_OVERRIDES} 条。`)
                      return
                    }
                    const cleanNote = stripControlChars(newOverrideNote)
                    const note = cleanNote.length > 0 ? cleanNote.slice(0, 128) : null
                    updateDraft(policy => ({
                      ...policy,
                      deviceQuotaOverrides: [
                        ...policy.deviceQuotaOverrides.filter(
                          item => canonicalQuotaTargetKey(item.target) !== parsed.canonicalKey,
                        ),
                        { target: parsed.target, maxActiveAccounts: newOverrideLimit, note },
                      ],
                    }))
                    setNewOverrideTarget('')
                    setNewOverrideNote('')
                  }}
                >
                  添加白名单
                </button>
              </div>
              {draft.deviceQuotaOverrides.length > 0 && (
                <OpsTable
                  rows={draft.deviceQuotaOverrides}
                  rowKey={item => canonicalQuotaTargetKey(item.target)}
                  empty="暂无白名单覆盖。"
                  columns={[
                    { header: '目标（账号 / 设备前缀）', cell: item => item.target },
                    { header: '允许活跃上限', numeric: true, cell: item => item.maxActiveAccounts },
                    { header: '备注', cell: item => item.note || '—' },
                    {
                      header: '操作',
                      cell: item => (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => updateDraft(policy => ({
                            ...policy,
                            deviceQuotaOverrides: policy.deviceQuotaOverrides.filter(
                              entry => canonicalQuotaTargetKey(entry.target) !== canonicalQuotaTargetKey(item.target),
                            ),
                          }))}
                        >
                          移除
                        </button>
                      ),
                    },
                  ]}
                />
              )}
              {saveError && <p className="ops-error-text">保存失败：{saveError}</p>}
              {saveResult && <p className="ops-note">{saveResult}</p>}
              {draft.updatedAt && <p className="ops-note">上次更新：{formatTime(draft.updatedAt)}</p>}
            </OpsCard>

            <OpsStatGrid>
              <OpsStat label="账号总数" value={formatNumber(data.stats.accountCount)} />
              <OpsStat label="关联主体" value={formatNumber(data.stats.linkedPersonCount)} />
              <OpsStat label="关联设备" value={formatNumber(data.stats.linkedDeviceCount)} />
              <OpsStat label="今日成功注册" value={formatNumber(data.stats.registrationsToday)} />
              <OpsStat label="今日放行判定次数" value={formatNumber(data.stats.allowedToday)} tone="jade" />
              <OpsStat label="今日复核判定次数" value={formatNumber(data.stats.reviewedToday)} tone={data.stats.reviewedToday > 0 ? 'warn' : 'muted'} />
              <OpsStat label="今日拦截判定次数" value={formatNumber(data.stats.blockedToday)} tone={data.stats.blockedToday > 0 ? 'danger' : 'muted'} />
              <OpsStat label="今日高风险判定次数" value={formatNumber(data.stats.highRiskToday)} tone={data.stats.highRiskToday > 0 ? 'warn' : 'muted'} />
            </OpsStatGrid>

            <OpsCard title="近期风险事件">
              <div className="ops-account-event-table">
              <OpsTable
                rows={data.recentEvents}
                rowKey={event => event.eventId}
                empty="近期没有账号检测事件。"
                columns={[
                  { header: '时间', cell: event => formatTime(event.occurredAt) },
                  { header: '类型', cell: event => formatEventKind(event.kind) },
                  { header: '处置', cell: event => <ActionPill action={event.action} /> },
                  { header: '风险分', numeric: true, cell: event => formatNumber(event.riskScore, 1) },
                  { header: '账号', cell: event => event.accountKey ?? '-' },
                  { header: '设备', cell: event => event.deviceKey ?? '-' },
                  { header: '网络', cell: event => event.networkKey ?? '-' },
                  { header: '命中原因', cell: event => event.reasons.join('、') || '-' },
                ]}
              />
              </div>
            </OpsCard>

            <OpsCard title="脱敏关联摘要">
              <div className="ops-account-association-table">
              <OpsTable
                rows={data.associations}
                rowKey={association => association.associationKey}
                empty="当前没有可展示的关联摘要。"
                columns={[
                  { header: '关联键', cell: association => association.associationKey },
                  { header: '账号', cell: association => association.accountKeys.join('、') || '-', numeric: false },
                  { header: '账号数', cell: association => formatNumber(association.accountCount), numeric: true },
                  { header: '设备数', cell: association => formatNumber(association.deviceCount), numeric: true },
                  { header: '网络数', cell: association => formatNumber(association.networkCount), numeric: true },
                  { header: '最高风险', cell: association => formatNumber(association.maxRiskScore, 1), numeric: true },
                  { header: '最近出现', cell: association => formatTime(association.lastSeenAt) },
                ]}
              />
              </div>
            </OpsCard>
          </>
        )}
      </OpsAsyncView>
      <ConfirmDialog
        open={pending}
        title="保存账号检测策略"
        description="保存后立即生效，影响后续注册、登录与连接。"
        confirmLabel="确认保存"
        danger
        onConfirm={() => void savePolicy()}
        onClose={() => setPending(false)}
      />
    </>
  )
}

/** 深拷贝策略，避免编辑控件直接改变服务端快照。 */
function clonePolicy(policy: OpsAccountAbusePolicy): OpsAccountAbusePolicy {
  return {
    ...policy,
    maxActiveAccountsPerDevice: policy.maxActiveAccountsPerDevice ?? 1,
    deviceQuotaOverrides: (policy.deviceQuotaOverrides ?? []).map(item => ({ ...item })),
    modules: policy.modules.map(module => ({ ...module })),
  }
}

/** 提交策略时只携带服务端需要的可变字段。 */
function toPolicyPayload(policy: OpsAccountAbusePolicy): Omit<OpsAccountAbusePolicy, 'updatedAt'> {
  return {
    enabled: policy.enabled,
    registrationEnabled: policy.registrationEnabled,
    requireDeviceSignal: policy.requireDeviceSignal,
    maxAccountsPerPerson: policy.maxAccountsPerPerson,
    maxAccountsPerDevice: policy.maxAccountsPerDevice,
    maxActiveAccountsPerDevice: policy.maxActiveAccountsPerDevice,
    deviceQuotaOverrides: policy.deviceQuotaOverrides,
    riskThreshold: policy.riskThreshold,
    highRiskAction: policy.highRiskAction,
    modules: policy.modules,
  }
}

function parseBoundedNumber(value: string, minimum: number, maximum: number, fallback: number): number {
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(maximum, Math.max(minimum, Math.round(parsed)))
}

function toggleModule(
  policy: OpsAccountAbusePolicy,
  moduleId: string,
  enabled: boolean,
  updateDraft: (update: (policy: OpsAccountAbusePolicy) => OpsAccountAbusePolicy) => void,
): void {
  updateDraft(current => current === policy ? {
    ...current,
    modules: current.modules.map(module => module.id === moduleId ? { ...module, enabled } : module),
  } : current)
}

function updateModule(
  policy: OpsAccountAbusePolicy,
  moduleId: string,
  key: 'weight' | 'threshold',
  value: number,
  updateDraft: (update: (policy: OpsAccountAbusePolicy) => OpsAccountAbusePolicy) => void,
): void {
  updateDraft(current => current === policy ? {
    ...current,
    modules: current.modules.map(module => module.id === moduleId ? { ...module, [key]: value } : module),
  } : current)
}

function ActionPill({ action }: { action: string }): React.JSX.Element {
  const tone = action === 'deny' ? 'danger' : action === 'review' ? 'warn' : action === 'allow' ? 'jade' : 'muted'
  const label = action === 'deny' ? '拦截' : action === 'review' ? '复核' : action === 'allow' ? '放行' : action
  return <OpsPill tone={tone}>{label}</OpsPill>
}

function formatEventKind(kind: string): string {
  if (kind === 'register') return '注册'
  if (kind === 'login') return '登录'
  if (kind === 'handshake') return '连接'
  return kind
}

import { unlock } from '../game/featureGuide'
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { useGameStore, useGameStoreWhenVisible } from '../game/gameStore'
import { hintPreset } from './LoadoutHints'
import { dismissFloatingHint } from './FloatingHint'
import type { ActionDefinition } from '../game/types'
import { useT } from '../i18n'
import { FloatingInfoCard, FloatingPopover } from './FloatingPopover'

const noPreset = ''
const STORAGE_PREFIX = 'daohua:action-loadout:'

/** 按角色 ID 缓存各玩法分类上次选择的配装预设 ID（空串/缺省表示「不使用」）。 */
const memoryCache = new Map<string, Record<string, string>>()
const listeners = new Set<() => void>()

function storageKeyForPlayer(playerId: string): string {
  return `${STORAGE_PREFIX}${playerId}`
}

function readPlayerLoadoutMap(playerId: string): Record<string, string> {
  if (!playerId) return {}
  const cached = memoryCache.get(playerId)
  if (cached) return cached
  let parsed: Record<string, string> = {}
  try {
    const raw = typeof window !== 'undefined' ? window.localStorage?.getItem?.(storageKeyForPlayer(playerId)) : null
    if (raw) {
      const obj = JSON.parse(raw) as unknown
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        for (const [key, val] of Object.entries(obj as Record<string, unknown>)) {
          if (typeof val === 'string' && val.trim().length > 0) {
            parsed[key] = val.trim()
          }
        }
      }
    }
  } catch {
    parsed = {}
  }
  memoryCache.set(playerId, parsed)
  return parsed
}

function writeScopedLoadout(playerId: string, scopeKey: string, presetId: string): void {
  if (!playerId || !scopeKey) return
  const current = readPlayerLoadoutMap(playerId)
  const normalized = presetId.trim()
  if ((current[scopeKey] ?? noPreset) === normalized) return
  const next = { ...current }
  if (normalized === noPreset) {
    delete next[scopeKey]
  } else {
    next[scopeKey] = normalized
  }
  memoryCache.set(playerId, next)
  try {
    if (typeof window !== 'undefined') {
      if (Object.keys(next).length === 0) {
        window.localStorage?.removeItem?.(storageKeyForPlayer(playerId))
      } else {
        window.localStorage?.setItem?.(storageKeyForPlayer(playerId), JSON.stringify(next))
      }
    }
  } catch {
    // 忽略受限环境或隐私模式下的存储异常，维持内存态记忆
  }
  for (const listener of listeners) listener()
}

function subscribeLoadoutMemory(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/**
 * 提取普通行动的配装记忆分类键：优先按具体技艺（炼丹 alchemy / 炼器 forging / 制符 talisman /
 * 阵法 formation / 采摘 gathering / 采矿 mining 等）独立记忆，无技艺字段的行动按大类（cultivation / combat）记忆。
 */
export function resolveActionLoadoutScope(action: Pick<ActionDefinition, 'type' | 'technique'>): string {
  const tech = action.technique?.trim()
  return tech && tech.length > 0 ? tech : action.type
}

/** 按角色与玩法分类记忆上次所选配装；预设被删除或失效时自动回退「不使用」且不携带旧 ID。 */
export function useActionLoadout(scopeKey?: string, hidden = false) {
  const normalizedScope = scopeKey?.trim() ?? ''
  const playerId = useGameStoreWhenVisible(hidden, state => state.playerId)
  const [fallbackId, setFallbackId] = useState(noPreset)
  const rememberedId = useSyncExternalStore(
    subscribeLoadoutMemory,
    () => (playerId && normalizedScope ? (readPlayerLoadoutMap(playerId)[normalizedScope] ?? noPreset) : noPreset),
    () => noPreset,
  )
  const usePersisted = Boolean(playerId && normalizedScope)
  const rawId = usePersisted ? rememberedId : fallbackId
  const presetsLoaded = useGameStoreWhenVisible(hidden, state => Array.isArray(state.combat?.presets))
  const valid = useGameStoreWhenVisible(
    hidden,
    state => rawId !== noPreset && state.combat?.presets?.some(preset => preset.id === rawId) === true,
  )

  useEffect(() => {
    if (!hidden && usePersisted && presetsLoaded && rawId !== noPreset && !valid) {
      writeScopedLoadout(playerId, normalizedScope, noPreset)
    }
  }, [hidden, normalizedScope, playerId, presetsLoaded, rawId, usePersisted, valid])

  const setId = useCallback((nextId: string) => {
    const livePlayerId = playerId || useGameStore.getState().playerId
    if (livePlayerId && normalizedScope) {
      writeScopedLoadout(livePlayerId, normalizedScope, nextId)
    } else {
      setFallbackId(nextId)
    }
  }, [normalizedScope, playerId])

  const reset = useCallback(() => {
    setId(noPreset)
  }, [setId])

  const effectiveId = valid ? rawId : noPreset
  return {
    id: effectiveId,
    setId,
    reset,
    payload: valid ? { presetId: effectiveId } : {},
  }
}

/** 特殊轮次独立记忆；隐藏项不得进入入队或本人就绪请求。 */
export function useActionLoadoutGroup(scope: string, combat: boolean, pvpEnabled: boolean) {
  const normal = useActionLoadout(scope)
  const boss = useActionLoadout(`${scope}:boss`, !combat)
  const duel = useActionLoadout(`${scope}:duel`, !combat || !pvpEnabled)
  return resolveActionLoadoutGroup(normal, boss, duel, combat, pvpEnabled)
}

type ActionLoadout = ReturnType<typeof useActionLoadout>

export function resolveActionLoadoutGroup(normal: ActionLoadout, boss: ActionLoadout, duel: ActionLoadout,
  combat: boolean, pvpEnabled: boolean) {
  const bossSelection = combat ? boss : null
  const duelSelection = combat && pvpEnabled ? duel : null
  return {
    normal,
    boss: bossSelection,
    duel: duelSelection,
    payload: {
      ...normal.payload,
      ...(bossSelection?.id ? { bossPresetId: bossSelection.id } : {}),
      ...(duelSelection?.id ? { duelPresetId: duelSelection.id } : {}),
    },
  }
}

export function showActionLoadout(level: number, { normal, boss, duel }: ReturnType<typeof useActionLoadoutGroup>) {
  // 已经选择的预设必须可见，便于玩家取消会改变实际行动的配置。
  return level >= unlock.loadout || !!(normal.id || boss?.id || duel?.id)
}

export function ActionLoadoutGroup({ loadout, disabled }: {
  loadout: ReturnType<typeof useActionLoadoutGroup>
  disabled?: boolean
}): React.JSX.Element {
  const { normal, boss, duel } = loadout
  if (!boss) return <ActionLoadoutSelect id={normal.id} onSelect={normal.setId} disabled={disabled} />
  return <div className="action-loadout-group">
    <ActionLoadoutSelect scene="normal" id={normal.id} onSelect={normal.setId} disabled={disabled} />
    <ActionLoadoutSelect scene="boss" id={boss.id} onSelect={boss.setId} disabled={disabled} />
    {duel && <ActionLoadoutSelect scene="duel" id={duel.id} onSelect={duel.setId} disabled={disabled} />}
  </div>
}

/** 单人行动和组队就绪共用紧凑配装选择，不更改行动本身的确认布局。 */
export function ActionLoadoutSelect({ id, onSelect, disabled = false, hidden = false, scene }: {
  id: string
  onSelect: (value: string) => void
  disabled?: boolean
  hidden?: boolean
  scene?: 'normal' | 'boss' | 'duel'
}): React.JSX.Element {
  const t = useT()
  const presets = useGameStoreWhenVisible(hidden, state => state.combat?.presets)
  const label = scene ? t(`app.loadout.${scene}`) : t('app.loadout.use')
  const empty = scene === 'normal' ? t('app.loadout.useCurrent') : scene ? t('app.loadout.inherit') : t('app.loadout.none')
  return (
    <div className="action-loadout-select" data-testid="action-loadout-select">
      <FloatingPopover
        closeDelay={80}
        content={<FloatingInfoCard description={scene && scene !== 'normal' ? t('app.loadout.specialHint') : t('app.loadout.autoUseOverwriteHint')} title={label} />}
        gap={6}
        interactive={false}
        openDelay={80}
        placement="top"
        size="small"
        trigger="hover"
        triggerClassName="enhancement-term-trigger"
      >
        <span className="setting-label enhancement-term">{label}</span>
      </FloatingPopover>
      <select aria-label={label} disabled={disabled} onChange={event => {
        const preset = presets?.find(p => p.id === event.target.value)
        dismissFloatingHint(event.currentTarget)
        if (preset) hintPreset(preset, event.currentTarget)
        onSelect(event.target.value)
      }} value={id}>
        <option value={noPreset}>{empty}</option>
        {presets?.map(preset => <option key={preset.id} value={preset.id}>{preset.name}</option>)}
      </select>
    </div>
  )
}

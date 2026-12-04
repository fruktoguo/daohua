import { useEffect, useSyncExternalStore } from 'react'
import { getApiUrl } from '../network/apiUrl'
import { readTraitCatalog, type TraitCatalog } from './traitCatalog'

interface TraitCatalogSnapshot {
  status: 'idle' | 'loading' | 'ready' | 'error'
  catalog: TraitCatalog | null
}

let snapshot: TraitCatalogSnapshot = { status: 'idle', catalog: null }
let cachedEtag: string | null = null
let inFlight: Promise<void> | null = null
let lastErrorAt = 0
const ERROR_RETRY_COOLDOWN_MS = 5_000
let checkedMissingRevision: string | null = null
const checkedMissingIds = new Set<string>()
const snapshotListeners = new Set<() => void>()
const catalogListeners = new Set<() => void>()
const noopSubscribe = (): (() => void) => () => {}

function getSnapshot(): TraitCatalogSnapshot {
  return snapshot
}

function getCatalog(): TraitCatalog | null {
  return snapshot.catalog
}

function subscribeSnapshot(listener: () => void): () => void {
  snapshotListeners.add(listener)
  return () => { snapshotListeners.delete(listener) }
}

function subscribeCatalog(listener: () => void): () => void {
  catalogListeners.add(listener)
  return () => { catalogListeners.delete(listener) }
}

function publish(next: TraitCatalogSnapshot): void {
  if (snapshot.status === next.status && snapshot.catalog === next.catalog) return
  const catalogChanged = snapshot.catalog !== next.catalog
  snapshot = next
  snapshotListeners.forEach(listener => listener())
  if (catalogChanged) catalogListeners.forEach(listener => listener())
}

/** 共用一次目录请求；重读时用既有 HTTP 目录缓存，失败不放行旧预览。 */
export function refreshTraitCatalog(missingId?: string): Promise<void> {
  if (inFlight) return inFlight
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (cachedEtag && snapshot.catalog) {
    headers['If-None-Match'] = cachedEtag
  }
  publish({ status: 'loading', catalog: snapshot.catalog })
  inFlight = fetch(getApiUrl('/api/v1/catalog/traits'), {
    method: 'GET',
    credentials: 'omit',
    cache: 'no-cache',
    headers,
  })
    .then(async response => {
      if (response.status === 304 && snapshot.catalog) {
        if (missingId) {
          if (checkedMissingRevision !== snapshot.catalog.revision) {
            checkedMissingRevision = snapshot.catalog.revision
            checkedMissingIds.clear()
          }
          checkedMissingIds.add(missingId)
        }
        publish({ status: 'ready', catalog: snapshot.catalog })
        return
      }
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const nextEtag = response.headers.get('ETag')
      const value: unknown = await response.json()
      const next = readTraitCatalog(value)
      cachedEtag = nextEtag
      const stableCatalog = snapshot.catalog?.revision === next.revision ? snapshot.catalog : next
      if (checkedMissingRevision !== stableCatalog.revision) {
        checkedMissingRevision = stableCatalog.revision
        checkedMissingIds.clear()
      }
      if (missingId && !stableCatalog.byId.has(missingId)) {
        checkedMissingIds.add(missingId)
      }
      publish({ status: 'ready', catalog: stableCatalog })
    })
    .catch(() => {
      lastErrorAt = Date.now()
      publish({ status: 'error', catalog: snapshot.catalog })
    })
    .finally(() => { inFlight = null })
  return inFlight
}

function ensureTraitCatalog(active: boolean, revalidate?: true | string): void {
  if (!active) return
  if (revalidate === true) {
    void refreshTraitCatalog()
    return
  }
  if (typeof revalidate === 'string') {
    if (snapshot.catalog?.byId.has(revalidate)) return
    if (
      snapshot.catalog
      && checkedMissingRevision === snapshot.catalog.revision
      && checkedMissingIds.has(revalidate)
    ) {
      return
    }
    if (snapshot.status === 'error' && Date.now() - lastErrorAt < ERROR_RETRY_COOLDOWN_MS) return
    void refreshTraitCatalog(revalidate)
    return
  }
  if (snapshot.status === 'idle') {
    void refreshTraitCatalog()
  }
}

/** 入口切回或遇到缺失的特质 ID 时重验；目录版本变化本身不会触发循环请求。 */
export function useTraitCatalog(active = true, revalidate?: true | string): TraitCatalogSnapshot {
  const state = useSyncExternalStore(active ? subscribeSnapshot : noopSubscribe, getSnapshot)
  useEffect(() => {
    ensureTraitCatalog(active, revalidate)
  }, [active, revalidate])
  return state
}

/** 仅订阅目录数据引用，避免加载状态 loading/ready 翻转引发非弹窗组件无变化双次重绘。 */
export function useTraitCatalogValue(active = true, revalidate?: true | string): TraitCatalog | null {
  const catalog = useSyncExternalStore(active ? subscribeCatalog : noopSubscribe, getCatalog)
  useEffect(() => {
    ensureTraitCatalog(active, revalidate)
  }, [active, revalidate])
  return catalog
}

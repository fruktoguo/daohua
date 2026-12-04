import { useEffect, useSyncExternalStore } from 'react'
import { requestJson } from '../network/apiClient'
import { readTraitCatalog, type TraitCatalog } from './traitCatalog'

interface TraitCatalogSnapshot {
  status: 'idle' | 'loading' | 'ready' | 'error'
  catalog: TraitCatalog | null
}

let snapshot: TraitCatalogSnapshot = { status: 'idle', catalog: null }
let inFlight: Promise<void> | null = null
const listeners = new Set<() => void>()

function getSnapshot(): TraitCatalogSnapshot {
  return snapshot
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

function publish(next: TraitCatalogSnapshot): void {
  snapshot = next
  listeners.forEach(listener => listener())
}

/** 共用一次目录请求；重读时用既有 HTTP 目录缓存，失败不放行旧预览。 */
export function refreshTraitCatalog(): Promise<void> {
  if (inFlight) return inFlight
  inFlight = requestJson<unknown>('/api/v1/catalog/traits', { credentials: 'omit', cache: 'no-cache' })
    .then(value => {
      const next = readTraitCatalog(value)
      publish({ status: 'ready', catalog: snapshot.catalog?.revision === next.revision ? snapshot.catalog : next })
    })
    .catch(() => publish({ status: 'error', catalog: snapshot.catalog }))
    .finally(() => { inFlight = null })
  publish({ status: 'loading', catalog: snapshot.catalog })
  return inFlight
}

/** 入口切回或遇到缺失的特质 ID 时重验；目录版本变化本身不会触发循环请求。 */
export function useTraitCatalog(active = true, revalidate?: true | string): TraitCatalogSnapshot {
  const state = useSyncExternalStore(subscribe, getSnapshot)
  useEffect(() => {
    if (active && (snapshot.status === 'idle' || revalidate === true
      || (typeof revalidate === 'string' && !snapshot.catalog?.byId.has(revalidate)))) void refreshTraitCatalog()
  }, [active, revalidate])
  return state
}

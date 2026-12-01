import type { PlayerPresenceStatus } from '../network/protocol'

/** 玩家三态存在感协议字段子集。 */
export interface PlayerPresenceFields {
  online?: boolean
  presenceStatus?: PlayerPresenceStatus | null
  offlineIdleDeadlineUnixMilliseconds?: number | null
}

/**
 * 归一化玩家三态存在感。在线位永远优先；服务端仍判定为挂机但截止时间已过时，
 * 前端按服务端下发截止时间做本地视觉翻转，不硬编码离线挂机上限。
 */
export function resolvePlayerPresenceStatus(
  fields: PlayerPresenceFields,
  serverNowUnixMilliseconds: number,
): PlayerPresenceStatus {
  if (fields.online || fields.presenceStatus === 'online') return 'online'
  if (fields.presenceStatus === 'idle') {
    const deadline = fields.offlineIdleDeadlineUnixMilliseconds
    if (typeof deadline === 'number' && Number.isFinite(deadline) && serverNowUnixMilliseconds >= deadline) {
      return 'offline'
    }
    return 'idle'
  }
  return 'offline'
}

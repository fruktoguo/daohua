export interface Fighter { id:string; name:string; avatar:string; realm:string; score:number; hp:number; mp:number; yuanshenHp?:number|null; yuanshenMp?:number|null }
export type ArenaEventKind = 'basic' | 'skill' | 'item' | 'passive' | 'periodic' | 'reflect' | 'hpDrain' | 'mpDrain' | 'hpCost' | 'sync' | 'unknown'
export interface ArenaEvent {
  attackerUnitIndex?: number; targetUnitIndex?: number; jindanManaAfter?: number | null; fabaoManaAfter?: number | null
  kind?:ArenaEventKind|null; damageKind?:'physical'|'spell'|'true'|null; abilityNameOverride?:string|null
  break?:boolean; parried?:boolean; manaDrained?:number|null; manaRestored?:number|null
  hpCost?:number|null; hpLost?:number|null; shieldAbsorbed?:number|null
  time:number; fromA:boolean; toA:boolean; damage:number; healing:number; hit:boolean; critical:boolean
  abilityId?:string|null; hp:number; mp:number; shield:number; sourceMp:number; sourceShield:number
  duration:number; sync?:boolean; buffs?:{id:string; name:string; stacks:number; until:number}[]|null
  effectiveDamageAfter?:number|null; castEnd?:number|null; castingId?:string|null
}
// 全部时间为现实秒，绝对时刻以 Unix 毫秒计。直播只含已发生事件，结束前 winner 为空。
export interface ArenaGame { startMs:number; seconds:number; events:ArenaEvent[]; winner:string }
export interface ArenaReplay { a:Fighter; b:Fighter; games:ArenaGame[]; nowMs:number; finished:boolean; round:string; bestOf:number }
export interface ArenaMatch { key:string; round:string; startMs:number; bestOf:number; a:string; b:string; winsA:number; winsB:number; winner:string; live:boolean }
export interface ArenaCup { key:string; date:string; group:string; realm:boolean; finished:boolean; players:Fighter[]; matches:ArenaMatch[]; places:Record<string,number> }
export interface ArenaEntry {
  realm:boolean; date:string; cutoffMs:number; count:number; enrolled:boolean; auto:boolean; presetId:string
  canChange:boolean; locked:boolean; growthLocked:boolean; error:string; preview?:Fighter|null
}
export interface ArenaHome { nowMs:number; entries:ArenaEntry[]; cups:ArenaCup[]; titles:Record<string,string[]> }
// GET /api/v1/arena 返回 ArenaHome；POST /api/v1/arena/entry {realm:boolean,presetId:string(当前配装传空串),auto:boolean,enrolled:boolean,date:string} 返回 ArenaHome
// GET /api/v1/arena/watch?cup=...&match=... 返回 ArenaReplay；POST /api/v1/arena/simulate {targetId:string,presetId:string} 返回 ArenaReplay
// GET /api/v1/arena/access?targetId=... 返回 {allowed:boolean,titles:string[]}。失败响应 {message:string}

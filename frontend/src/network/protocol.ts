import type { BattleReport, CombatAttributes, RespawnPolicy } from '../game/types'

/**
 * 道化太初客户端二进制信封协议（DHW1 = DaoHua Wire v1）。
 *
 * 核心机制：
 * 1. 报头固定 36 字节：Magic(4B) + Version(2B) + Type(1B) + Codec(1B) + RequestId(16B) + Sequence(8B) + PayloadLength(4B)；
 * 2. 大端序（Big Endian）数字打包，.NET Guid 混合端序转换以保证跨平台/语言 UUID 标识绝对一致；
 * 3. 业务载荷当前统一使用 UTF-8 JSON 编码，兼顾高性能与浏览器端 DevTools 可观测性。
 */

/** 当前信封协议版本 */
export const PROTOCOL_VERSION = 1 as const
/** 单帧最大允许字节数（1MB） */
export const MAX_FRAME_BYTES = 1_048_576
/** 二进制信封定长报头字节数 */
export const WIRE_HEADER_BYTES = 36

/** 信封消息类型枚举，与服务端 WireMessageType 严格一致 */
export const WireMessageType = {
  /** 客户端初次握手问候 */
  Hello: 1,
  /** 服务端握手确认与指纹应答 */
  HelloAck: 2,
  /** 全量快照下发 */
  Snapshot: 3,
  /** 增量快照下发 */
  SnapshotDelta: 4,
  /** 行动意图请求 */
  ActionIntent: 5,
  /** 行动意图响应 */
  ActionResult: 6,
  /** 资产视图同步 */
  AssetView: 7,
  /** 坊市盘口深度 */
  MarketBook: 8,
  /** 坊市挂单操作 */
  MarketOrder: 9,
  /** 通用协议错误 */
  Error: 10,
  /** 心跳探活 Ping */
  Ping: 11,
  /** 心跳应答 Pong */
  Pong: 12,
  /** 调度冷挂机计算请求 */
  ComputeAdvanceRequest: 13,
  /** 计算节点补算应答 */
  ComputeAdvanceResponse: 14,
  /** 通用玩家指令 */
  Command: 15,
  /** 通用玩家指令执行回执 */
  CommandResult: 16,
  /** 战报日志事件批次推送 */
  LogBatch: 17,
  /** 客户端传音发言 */
  ChatSend: 18,
  /** 服务端广播的单条传音消息 */
  ChatMessage: 19,
  /** 服务端回放频道最近 100 条传音 */
  ChatHistory: 20,
  /** 客户端社交指令（好友申请/队伍邀请等） */
  SocialAction: 21,
  /** 服务端下发社交状态（好友/申请/队伍/附近修士） */
  SocialState: 22,
  /** 客户端请求频道历史回放 */
  ChatHistoryRequest: 23,
  /** 客户端登记/清除单位详情观察目标（火忘帧，无回执） */
  UnitInspect: 24,
  /** 客户端请求组队大厅筛选结果 */
  PartyLobbyRequest: 25,
  /** 服务端下发组队大厅：公开队伍与匹配中散人列表 */
  PartyLobby: 26,
  /** 客户端请求队伍成员角色信息卡 */
  PlayerCardRequest: 27,
  /** 服务端下发角色信息卡（按需查询应答，不随社交状态常驻下发） */
  PlayerCard: 28,
  /** 服务端下发传书邮件红点摘要（含零扇出强制点亮标识） */
  MailSummary: 29,
  /** 服务端下发每日签到摘要（Hello 握手下行） */
  CheckinSummary: 30,
  ChatLikeSet: 31,
  ChatLikeChanged: 32,
  /** 服务端下发道友论坛未读提问回复红点摘要（仅下行） */
  ForumSummary: 33,
  /** 纯存在感变化，按上次社交帧的序号校验后合并。 */
  SocialPresenceDelta: 34,
} as const
/** WireMessageType 常量表对应的值联合类型（帧类型编号） */
export type WireMessageType = (typeof WireMessageType)[keyof typeof WireMessageType]

/** 载荷编码格式枚举 */
export const WireCodec = {
  None: 0,
  Json: 1,
  Protobuf: 2,
} as const
/** WireCodec 常量表对应的值联合类型 */
export type WireCodec = (typeof WireCodec)[keyof typeof WireCodec]

/** 解码后的统一网络信封结构 */
export interface WireEnvelope {
  /** 信封协议版本（当前恒为 1） */
  protocolVersion: number
  /** 消息类型 */
  messageType: WireMessageType
  /** 请求关联 ID（UUID；服务端回执/推送时原样回传用于配对） */
  requestId: string
  /** 服务端状态版本序号（玩家状态单调递增；心跳类帧为连接级序号） */
  sequence: number
  /** 载荷编码（当前业务恒为 Json） */
  codec: WireCodec
  /** 原始载荷字节 */
  payload: Uint8Array
}

/** Hello 握手请求载荷 */
export interface HelloRequest {
  /** 客户端构建版本标识 */
  clientVersion: string
  /** 客户端持有的配表指纹；与服务端不一致时服务端会要求重拉目录 */
  gameDataFingerprint?: string | null
  /** 辅助浏览器指纹，可缺失；稳定设备额度默认由设备 ID 提供 */
  deviceFingerprint?: string | null
  /** 设备配置摘要与持久设备标识，用于服务端账号关联。 */
  deviceConfigHash?: string | null
  deviceId?: string | null
  /** 客户端扩展模块声明；启用会话准入模块的服务端据此拒绝未携带声明的构建（缺省表示无模块） */
  moduleDeclaration?: string | null
}

/** 防多开子系统下发的功能开关 */
export interface AntiMultiOpenConfigDto {
  tabGuardEnabled: boolean
}

/** 在线与挂机修士统计 DTO */
export interface PresenceStatsDto {
  /** 当前在线挂机人数 */
  onlineCount: number
  /** 当前48小时内离线挂机人数 */
  offlineIdleCount: number
  /** 当前节点开启斗法并且正在战斗的队伍总数 */
  nodeDuelCombatTeamCount?: number
  /** 当前节点各难度区间斗法队伍数列表 [默认, T1~T3, T4~T5] */
  nodeDuelCombatTeamsByBracket?: readonly number[]
  /** 当前完全离线（非挂机）修士人数 */
  offlineCount?: number
}

/** 心跳应答 Pong 载荷 */
export interface PongResponse {
  /** 服务端当前时间戳 */
  serverTime?: string
  /** 当前在线挂机人数 */
  onlineCount?: number
  /** 当前48小时内离线挂机人数 */
  offlineIdleCount?: number
  /** 当前节点开启斗法并且正在战斗的队伍总数 */
  nodeDuelCombatTeamCount?: number
  /** 当前节点各难度区间斗法队伍数列表 [默认, T1~T3, T4~T5] */
  nodeDuelCombatTeamsByBracket?: readonly number[]
  /** 当前完全离线（非挂机）修士人数 */
  offlineCount?: number
}

/** 同设备单活限制下被强制下线（停止离线挂机）的同设备旧账号摘要 */
export interface EvictedDeviceAccountDto {
  /** 被下线的角色 ID */
  playerId: string
  /** 被下线的登录账号名 */
  account: string
  /** 被下线的角色道号 */
  displayName: string
}

/** HelloAck 握手应答载荷 */
export interface HelloResponse {
  /** 服务端构建版本标识 */
  serverVersion: string
  /** 服务端协商确认的信封协议版本 */
  protocolVersion: number
  /** 服务端当前配表指纹 */
  gameDataFingerprint: string
  /** 服务端推送序列基线 */
  serverSequence: number
  /** 防多开开关下发（缺省表示服务端未配置） */
  antiMultiOpen?: AntiMultiOpenConfigDto | null
  /** 在线与离线挂机修士统计（缺省表示服务端未附带） */
  presenceStats?: PresenceStatsDto | null
  /** 本次登录或握手触发同设备单活限制而被强制下线的同设备账号列表 */
  evictedAccounts?: EvictedDeviceAccountDto[] | null
}
/** 服务端应用版本信息 DTO */
export interface ServerVersionDto {
  /** 服务端构建或发布版本 */
  version: string
  /** 游戏数据指纹 */
  gameDataFingerprint: string
  /** 协议版本号 */
  protocolVersion: number
}


/** 玩家快照头（持久化元数据摘要） */
export interface PlayerHeadDto {
  playerId: string
  /** 玩家整体状态版本（乐观并发与增量对齐基准） */
  stateVersion: number
  /** 快照结构版本 */
  schemaVersion: number
  /** 可解码本快照的最老客户端 schema 版本（additive 升级不抬读者地板）；缺省等同 schemaVersion */
  minReaderSchemaVersion?: number
  /** 服务端最近模拟推进时刻（ISO 时间） */
  lastSimulatedAt: string
  /** 快照生成时配表指纹 */
  gameDataFingerprint: string
  /** 头部校验和 */
  checksum: string
  updatedAt: string
}

/** 玩家分段状态单元（聚合内 Progression/World/Combat 等独立版本化的切片） */
export interface PlayerSectionDto {
  /** 分段标识（对应服务端 PlayerSectionKind） */
  section: string
  /** 该分段独立版本号 */
  sectionVersion: number
  /** 分段载荷结构版本 */
  schemaVersion: number
  /** 可解码本分段的最老客户端 schema 版本；缺省等同 schemaVersion */
  minReaderSchemaVersion?: number
  /**
   * 分段业务载荷：规范化 JSON 直接内嵌（替代旧 Base64 二次编码）。
   * 信封 JSON 中该成员的原始字节区间即 checksum 哈希输入，解码器对线上字节逐位复算。
   */
  data: unknown
  /** 分段校验和（规范化 JSON 字节的 SHA-256 小写 hex） */
  checksum: string
  updatedAt: string
}

/** 资产余额条目（货币/材料等非物品资产） */
export interface AssetBalanceDto {
  /** 资产 ID */
  assetId: string
  /** 资产变体（如强化等级；null 表示无变体） */
  variant?: string | null
  /** 持有数量 */
  quantity: number
  /** 资产版本号 */
  version: number
}

/** 全量玩家快照载荷（Snapshot 帧） */
export interface PlayerSnapshotDto {
  fabao?: import('../game/types').FabaoState | null
  playerId: string
  /** 显示道号 */
  displayName: string
  /** 服务端权威模拟时刻（前端服务器时钟锚点基准） */
  lastSimulatedAt: string
  /** 快照对应的整体状态版本 */
  stateVersion: number
  /** 快照头元数据 */
  head: PlayerHeadDto
  /** 全量分段列表 */
  sections: PlayerSectionDto[]
  /** 全量资产列表 */
  assets: AssetBalanceDto[]
}

/** 增量快照载荷（SnapshotDelta 帧，仅携带变化的分段与资产） */
export interface PlayerSnapshotDeltaDto {
  /** 未变化时省略，卸下时显式发送空槽。 */
  fabao?: import('../game/types').FabaoState | null
  playerId: string
  /** 增量后的整体状态版本。严格更旧的版本丢弃，同版仍可更新钱包、内视、法宝及模拟时钟。 */
  stateVersion: number
  /** 本次增量的服务端权威模拟时刻，用于校准前端服务端时钟锚点 */
  lastSimulatedAt?: string
  /** 本次发生变化的分段 */
  changedSections: PlayerSectionDto[]
  /** 本次发生变化的资产（null/缺省表示无资产变更） */
  changedAssets?: AssetBalanceDto[] | null
  /** 道号不属任何分段，改名时显式发送。 */
  displayName?: string | null
  /** 可选头像立绘标识：仅变更或显式携带时随增量下发 */
  avatarId?: string | null
}

/** 行动计划执行次数上限（有限循环最大值，与服务端领域与协议对齐：1,000,000） */
export const MAX_ACTION_REPEATS = 1_000_000

/** ActionIntent 行动入队请求载荷 */
export interface ActionIntentRequest {
  /** 请求关联 ID（与 ActionResult 配对） */
  requestId: string
  /** 配表行动 ID */
  actionId: string
  /** 重复轮次；负值（约定 -1）为无限循环 */
  repeatCount?: number
  /** 目标世界节点（历练/远征类行动使用） */
  targetNodeId?: string | null
  /** 附加数值参数表 */
  parameters?: Record<string, number> | null
  /** 是否勾选斗法（PVP 匹配），仅战斗遭遇行动有效 */
  pvpEnabled?: boolean
  /** 讨伐难度等级（0~5）：默认 0，T1~T5 为 1~5 */
  difficulty?: number
  /** 目标物品标识，可选；强化行动必填目标装备 */
  targetItemId?: string | null
  /** 辅助物品标识，可选；强化行动用于指定护符等辅助消耗品 */
  auxItemId?: string | null
  /** 优先插队开关：为 true 时直接插入队首（Index 0），原队首行动挂起，后续队列完整保留 */
  priority?: boolean
  /** 入队锚点（行动开始地点）：缺省为入队时所在地；异地历练入队时指定目标节点，服务端自动赶路 */
  anchorNodeId?: string | null
  /** 发起人所选配装；缺省不切换。 */
  presetId?: string | null
  /** 讨伐特殊轮次；缺省沿用普通配装。 */
  bossPresetId?: string | null
  duelPresetId?: string | null
}

/** ActionResult 行动入队回执载荷 */
export interface ActionIntentResponse {
  /** 对应请求的关联 ID */
  requestId: string
  /** 服务端分配的队列条目实例 ID（后续移动/取消操作引用它） */
  actionInstanceId: string
  /** 配表行动 ID */
  actionId: string
  /** 入队时刻（ISO 时间） */
  enqueuedAt: string
  /** 剩余轮次；负值为无限循环 */
  remainingRepeats: number
}

/** Command 通用玩家指令请求载荷 */
export interface CommandRequest {
  /** 请求关联 ID（与 CommandResult 配对） */
  requestId: string
  /** 指令名（如 'action.enqueue'、'queue.move'） */
  command: string
  /** 指令业务载荷 */
  payload: unknown
  /** 乐观并发校验的期望状态版本；缺省/0 表示不校验 */
  expectedStateVersion?: number
}

/**
 * respawn.policy 命令载荷：本人复活时机策略（settings 分段随之变更并推增量快照）。
 * targetPlayerId 仅在 policy='target-ally-alive' 时下发，且必须是当前队伍中的其他成员。
 */
export interface RespawnPolicyCommandPayload {
  /** 复活时机策略（三值固定字符串，服务端严格校验） */
  policy: RespawnPolicy
  /** 「指定队友存活」的观察对象玩家 ID；其余策略省略 */
  targetPlayerId?: string
}

/** 命令回执快照形态：与服务端 CommandResultSnapshotForms 严格一一对应 */
export const CommandResultSnapshotForm = {
  /** 全量快照兜底：snapshot 字段为 PlayerSnapshotDto */
  Snapshot: 'snapshot',
  /** 增量快照：snapshot 字段为 PlayerSnapshotDeltaDto，与推送增量共用合并语义 */
  Delta: 'delta',
} as const
/** CommandResultSnapshotForm 常量表对应的值联合类型 */
export type CommandResultSnapshotForm = (typeof CommandResultSnapshotForm)[keyof typeof CommandResultSnapshotForm]

/** CommandResult 指令执行回执载荷 */
export interface CommandResultDto {
  /** 对应请求的关联 ID */
  requestId: string
  /** 指令是否执行成功 */
  succeeded: boolean
  /** 结果代码（成功为约定成功码，失败为服务端错误码） */
  code: string
  /** 可展示的结果/错误文案 */
  message: string
  /** 执行后的整体状态版本 */
  stateVersion: number
  /** 回执快照形态：snapshot=全量 / delta=触及分段增量 */
  snapshotForm: CommandResultSnapshotForm
  /** 快照由 snapshotForm 判定，状态已投递或回执版本落后时省略。 */
  snapshot?: unknown | null
  /** 业务附加数据，可选（如觉醒结果明细等） */
  data?: unknown | null
}

/** `trait.awaken`：指定目录版本，多选主标签按并集抽取。 */
export interface TraitAwakenRequestDto {
  quantity: number
  catalogRevision: string
  mainTagIds?: readonly string[]
}

/** `trait.awaken.choose`：指定目录版本与单一特质，批量逐颗注入同一特质。 */
export interface TraitAwakenChoiceRequestDto {
  quantity: number
  catalogRevision: string
  traitId: string
}

export interface TraitSecondaryTagDto {
  id: string
  name: string
}

export interface TraitCatalogEntryDto {
  traitId: string
  name: string
  quality: number
  cost: number
  description: string
  mainTagIds: readonly string[]
  secondaryTagIds: readonly string[]
}

/** 公开特质目录，独立更新，不依赖战斗配表版本。 */
export interface TraitCatalogDto {
  revision: string
  maxBatchQuantity: number
  mainTagIds: readonly string[]
  secondaryTags: readonly TraitSecondaryTagDto[]
  traits: readonly TraitCatalogEntryDto[]
}

/** Error 协议级错误帧载荷 */
export interface ErrorDto {
  /** 服务端错误码 */
  code: string
  /** 可展示错误文案 */
  message: string
  /** 关联的请求 ID（能定位时回传） */
  requestId?: string | null
}

/** 单条日志事件（传音道历原始记录） */
export interface LogEventDto {
  /** 当前内存日志流代际；缓冲重建后更换，流内序号独立去重 */
  streamId?: string | null
  /** 服务端日志序号 */
  sequence: number
  /** 发生时刻（Unix 毫秒） */
  timestampUnixMilliseconds: number
  /** 语义模板文本（含 {{kind:id|label}} 引用标记） */
  template: string
  /** 服务端侧已折叠的重复次数 */
  count?: number
  /** 日志分组频道：`system`（系统）或 `combat`（战斗），缺省视为 `system` */
  channel?: LogChannel
}

/** 日志分组频道（服务端 LogEventDto.channel） */
export type LogChannel = 'system' | 'combat'

/** 日志分组频道标识，与服务端 LogChannels 严格一致 */
export const LogChannel = {
  /** 系统分组 */
  System: 'system',
  /** 战斗分组 */
  Combat: 'combat',
} as const

/** LogBatch 日志批次推送载荷 */
export interface LogBatchDto {
  /** 同流批次只在这里携带一次标识，跨流批次由各行独立标识。 */
  streamId?: string | null
  events: LogEventDto[]
}

/** 传音频道标识，与服务端 ChatChannels 严格一致 */
export const ChatChannel = {
  /** 世界频道（全服在线修士） */
  World: 'world',
  /** 附近频道（同一地图节点在线修士） */
  Nearby: 'nearby',
  /** 好友私聊频道 */
  Friend: 'friend',
  /** 队伍频道 */
  Party: 'party',
  /** 宗门频道（占位未开放） */
  Sect: 'sect',
} as const
/** ChatChannel 常量表对应的值联合类型（传音频道标识） */
export type ChatChannel = (typeof ChatChannel)[keyof typeof ChatChannel]

/** ChatSend 传音发言请求载荷 */
export interface ChatSendDto {
  /** 请求唯一标识 */
  requestId: string
  /** 目标频道标识 */
  channel: ChatChannel
  /** 消息正文 */
  body: string
  /** 好友频道私聊对象玩家 ID */
  targetPlayerId?: string | null
  quoteMessageId?: string | null
}

export interface ChatQuoteDto {
  messageId: string
  senderName: string
  body: string
}

export interface ChatLikeSetDto {
  channel: ChatChannel
  targetPlayerId?: string | null
  messageId: string
  liked: boolean
}

export interface ChatLikeChangedDto {
  channel: ChatChannel
  scopeKey: string
  messageId: string
  actorId: string
  liked: boolean
  likeCount: number
  likeVersion: number
}

/** 传音消息内嵌的队伍卡片快照；队伍解散后缺席（party_ref 置空） */
export interface PartyLinkDto {
  /** 队伍唯一标识（点击加入的凭据） */
  partyId: string
  /** 队伍名称 */
  name: string
  /** 目标类型（见 PartyActivityKind） */
  activityKind: PartyActivityKind
  /** 目标节点 ID；空串表示不限 */
  nodeId: string
  /** 加入身家门槛；0 表示不设门槛 */
  minValuation: number
  /** 发布时刻的队伍人数 */
  memberCount: number
}

/** 单条传音消息 */
export interface ChatMessageDto {
  messageId: string
  channel: ChatChannel
  /** 频道作用域键 */
  scopeKey: string
  senderId: string
  senderName: string
  body: string
  sentAtUnixMilliseconds: number
  /** 内嵌队伍卡片；无链接或队伍已解散时为 null */
  partyLink?: PartyLinkDto | null
  /** 发送者境界等级（1~127，默认为 1：凡俗） */
  senderRealmLevel?: number
  quote?: ChatQuoteDto | null
  likeCount: number
  likedByMe: boolean
  likeVersion: number
  /** 发送者当前在个人排行榜（除宗门榜外 11 榜）Top 50 中的最高名次徽标；未上榜时为空 */
  senderTopRank?: GuideRankBadgeDto | null
}

/** ChatHistory 频道历史回放载荷 */
export interface ChatHistoryDto {
  channel: ChatChannel
  scopeKey: string
  /** 好友频道的私聊对象玩家 ID；其余频道为 null */
  targetPlayerId?: string | null
  messages: ChatMessageDto[]
}

/** ChatHistoryRequest 频道历史回放请求载荷 */
export interface ChatHistoryRequestDto {
  channel: ChatChannel
  targetPlayerId?: string | null
}

/** 队伍目标类型标识，与服务端 PartyActivityKinds 严格一致（招募标签口径，不参与战斗结算） */
export const PartyActivityKind = {
  /** 不限目标 */
  Any: 'any',
  /** 讨伐战斗 */
  Combat: 'combat',
  /** 历练采集 */
  Exploration: 'exploration',
  /** 吐纳修炼 */
  Cultivation: 'cultivation',
  /** 炼丹 */
  Alchemy: 'alchemy',
  /** 炼器 */
  Forging: 'forging',
  /** 符箓 */
  Talisman: 'talisman',
  /** 阵法 */
  Formation: 'formation',
  /** 强化 */
  Enhancement: 'enhancement',
  /** 秘境副本 */
  Dungeon: 'dungeon',
} as const
/** PartyActivityKind 常量表对应的值联合类型（队伍目标类型） */
export type PartyActivityKind = (typeof PartyActivityKind)[keyof typeof PartyActivityKind]

/** 社交动作标识，与服务端 SocialActions 严格一致 */
export const SocialAction = {
  FriendRequest: 'friend.request',
  FriendAccept: 'friend.accept',
  FriendReject: 'friend.reject',
  FriendRemove: 'friend.remove',
  PartyInvite: 'party.invite',
  PartyAccept: 'party.accept',
  PartyDecline: 'party.decline',
  PartyLeave: 'party.leave',
  /** 创建队伍并任队长（party 载荷必填） */
  PartyCreate: 'party.create',
  /** 更新队伍档案补丁（队长） */
  PartyUpdate: 'party.update',
  /** 解散队伍（队长） */
  PartyDisband: 'party.disband',
  /** 移出成员（队长；targetPlayerId 必填） */
  PartyKick: 'party.kick',
  /** 按队伍 ID 加入（大厅公开队伍与聊天链接共用；partyId 必填） */
  PartyJoin: 'party.join',
  /** 登记/更新匹配条件并尝试自动并入公开队伍 */
  PartyMatchSet: 'party.match.set',
  /** 撤下匹配登记 */
  PartyMatchClear: 'party.match.clear',
  /** 把当前队伍卡片发布到指定传音频道（channel 必填，好友频道附带 targetPlayerId） */
  PartyShare: 'party.share',
  /** 切换本人共战准备状态为已准备（无额外字段；§21.13 全员就绪+槽位占满自动开打） */
  PartyReady: 'party.ready',
  /** 取消本人共战准备状态（无额外字段；会话进行中取消即全队散场） */
  PartyUnready: 'party.unready',
  /** 队长设置开启槽位数（party 载荷携带 openSlots，2~5，不得低于当前队员数） */
  PartySlots: 'party.slots',
  /** 切换本人秘境助战模式开关（assistMode 必填；免耗体力且无收益） */
  PartyAssist: 'party.assist',
  DouDiZhuMatchJoin: 'doudizhu.match.join',
  DouDiZhuMatchCancel: 'doudizhu.match.cancel',
  DouDiZhuLeave: 'doudizhu.leave',
  DouDiZhuBid: 'doudizhu.bid',
  DouDiZhuPlay: 'doudizhu.play',
  DouDiZhuPass: 'doudizhu.pass',
  DouDiZhuHost: 'doudizhu.host',
  DouDiZhuUnhost: 'doudizhu.unhost',
  DouDiZhuInteract: 'doudizhu.interact',
} as const
/** SocialAction 常量表对应的值联合类型（社交指令标识） */
export type SocialAction = (typeof SocialAction)[keyof typeof SocialAction]

/** 队伍档案补丁：party.create 时五字段语义齐全，party.update 仅应用非空字段 */
export interface PartyProfileDto {
  /** 队伍名称（1~32 字符；创建时空值由服务端生成默认名） */
  name?: string | null
  /** 目标类型 */
  activityKind?: PartyActivityKind | null
  /** 目标节点 ID；空串表示不限 */
  nodeId?: string | null
  /** 身家门槛；0 表示不设门槛 */
  minValuation?: number | null
  /** 是否进入组队大厅 */
  isPublic?: boolean | null
  /** 队伍斗法开关（§7.10.4）：整队作为一个匹配单位参与 PVP 撮合；
   * 仅 activityKind='combat' 可为 true、仅队长经 party.update 修改，会话中修改触发散场重建 */
  pvpEnabled?: boolean | null
  /** 队伍设定的讨伐难度（0~5） */
  difficulty?: number | null
  /** 开启槽位数（2~5）；party.create 与 party.slots 使用 */
  openSlots?: number | null
  /** 秘境配置 ID（仅 activityKind='dungeon' 有效） */
  dungeonId?: string | null
  /** 秘境连刷次数（-1 表示刷至耗尽，1~99 表示指定把数） */
  dungeonRepeatCount?: number | null
}

/** SocialAction 社交指令请求载荷 */
export interface SocialActionDto {
  bringYuanshen?: boolean
  requestId: string
  action: SocialAction
  /** 目标玩家 ID；接受/拒绝队伍邀请时忽略；party.kick/party.share(friend) 必填 */
  targetPlayerId?: string | null
  /** 目标道号；仅在好友申请且未提供 targetPlayerId 时用于检索 */
  targetName?: string | null
  /** 目标队伍 ID；仅 party.join 使用 */
  partyId?: string | null
  /** 目标传音频道；仅 party.share 使用 */
  channel?: ChatChannel | null
  /** 队伍档案补丁；party.create/party.update/party.match.set 使用 */
  party?: PartyProfileDto | null
  gameId?: string | null
  gameVersion?: number | null
  bidAction?: 'pass' | 'call' | 'rob' | null
  cards?: number[] | null
  interaction?: string | null
  /** 秘境助战开关；仅 party.assist 使用 */
  assistMode?: boolean | null
  /** 斗地主匹配阶位（1~8）；仅 doudizhu.match.join 使用 */
  douDiZhuTier?: number | null
  /** 本人就绪所选配装，不随其他成员下发。 */
  presetId?: string | null
  bossPresetId?: string | null
  duelPresetId?: string | null
  /** 本人就绪或取消就绪所针对的准备代次。 */
  preparationGeneration?: string | null
}

/** 玩家三态存在感标识（由服务端按权威最大离线挂机时长裁定）。 */
export type PlayerPresenceStatus = 'online' | 'idle' | 'offline'

/** 好友条目 */
export interface FriendDto {
  playerId: string
  displayName: string
  online: boolean
  presenceStatus?: PlayerPresenceStatus
  offlineSinceUnixMilliseconds?: number | null
  offlineIdleDeadlineUnixMilliseconds?: number | null
}

/** 好友申请条目 */
export interface FriendRequestDto {
  requestId: string
  playerId: string
  displayName: string
  createdAtUnixMilliseconds: number
}
/** 道行（原身家）构成细分：境界根基、战斗装备、携带功法、携带特质 */
export interface ValuationBreakdownDto {
  /** 战斗装备折算（或旧身家口径战斗装备市场估值） */
  equipment: number
  /** 携带功法等级合计（或旧身家口径参悟功法估值） */
  abilities: number
  /** 生活技艺工具估值（旧身家口径兼容保留，道行口径为 0） */
  tools: number
  /** 境界与根基（境界等级×2 + 根基×1.5） */
  realmAndGenji?: number
  /** 携带特质折算（特质消耗点数×(1 + 对应特质等级×5%)） */
  traits?: number
}


/** 队伍成员条目 */
export interface PartyMemberDto {
  bringYuanshen?: boolean
  playerId: string
  displayName: string
  online: boolean
  avatar?: string
  /** 成员身家（服务端估值口径，非战斗属性） */
  valuation: number
  /** 共战准备状态（§21.13：成员自开关，队长不能代备） */
  ready: boolean
  /** 成员境界等级 */
  realmLevel?: number
  /** 成员受到的队伍等级惩罚比率（0~0.9） */
  levelMalus?: number
  valuationBreakdown?: ValuationBreakdownDto | null
  /** 秘境助战开关（true 表示免耗体力且无收益） */
  assistMode?: boolean
  /** 当前秘境有效体力 */
  tiliCurrent?: number
  /** 秘境体力上限（1680） */
  tiliMax?: number
  /** 仅本人收到，用于提交就绪代次。 */
  preparationGeneration?: string | null
  presenceStatus?: PlayerPresenceStatus
  offlineSinceUnixMilliseconds?: number | null
  offlineIdleDeadlineUnixMilliseconds?: number | null
}

/** 斗地主牌桌座位玩家信息投影 */
export interface DouDiZhuSeatDto {
  playerId: string
  displayName: string
  avatar: string
  spiritStones: number
}

/** 斗地主公共牌局状态与本人私有手牌。 */
export interface DouDiZhuGameDto {
  gameId: string
  tier: number
  playerIds: string[]
  baseStake: number
  phase: 'bidding' | 'playing' | 'finished' | 'cancelled'
  currentSeat: number
  hand: number[]
  handsRemaining: number[]
  bottomCards: number[]
  landlordSeat: number | null
  robCount: number
  bombCount: number
  currentTrickCards: number[]
  lastPlayedSeat: number | null
  consecutivePasses: number
  history: { seat: number; cards: number[]; isPass: boolean; version: number }[]
  version: number
  winnerSeat: number | null
  landlordWon: boolean | null
  spring: boolean
  finalMultiplier: number
  settlementDeltas: number[]
  turnDeadlineAtUnixMilliseconds: number
  hostedSeats: boolean[]
  dealNumber: number
  dealStartedAtUnixMilliseconds: number
  actionAvailableAtUnixMilliseconds: number
  landlordConfirmedAtUnixMilliseconds: number | null
  serverNowUnixMilliseconds: number
  /** 仅本人的初始 17 张发牌顺序，不包含他人手牌。 */
  dealHand: number[]
  bids: { seat: number; action: 'call' | 'rob' | 'pass'; version: number }[]
  seats: DouDiZhuSeatDto[]
}

/** 经过同桌与限频校验的短暂互动。 */
export interface DouDiZhuInteractionDto {
  id: string
  gameId: string
  senderId: string
  targetId: string
  kind: string
  createdAtUnixMilliseconds: number
}

/** 行动参与所属组织的活跃会话视图：开战裁决产生，成员变动即散场。 */
export interface PartySessionDto {
  /** 会话唯一标识（与行动参与队列 participation.sessionId 配对） */
  sessionId: string
  /** 钉死的战斗遭遇 ID */
  encounterId: string
  /** 共战节点 ID；空串表示以队长当前节点为准 */
  nodeId: string
  /** 开打时刻（Unix 毫秒） */
  startedAtUnixMilliseconds: number
  /** 在场成员玩家 ID 名单（倒地未离场仍计入） */
  memberIds: string[]
  /** 秘境配置 ID（仅秘境会话非空） */
  dungeonId?: string | null
}

/** 队伍状态 */
export interface PartyDto {
  partyId: string
  leaderId: string
  /** 队伍名称（空名由服务端回落默认名后下发，此处恒非空） */
  name: string
  /** 目标类型 */
  activityKind: PartyActivityKind
  /** 目标节点 ID；空串表示不限 */
  nodeId: string
  /** 身家门槛；0 表示不设门槛 */
  minValuation: number
  /** 是否进入组队大厅 */
  isPublic: boolean
  /** 队伍斗法开关（§7.10.4）：仅讨伐目标可为 true、仅队长可改、队员只读 */
  pvpEnabled: boolean
  /** 开启槽位数（2~5，默认 3）；开打条件要求成员数等于该值 */
  openSlots: number
  /** 进行中的组队讨伐会话；无会话为 null */
  activeSession?: PartySessionDto | null
  members: PartyMemberDto[]
  /** 队伍设定的讨伐/秘境难度等级（野外 0~5，秘境 0~11） */
  difficulty: number
  /** 秘境配置 ID（仅 activityKind='dungeon' 有效） */
  dungeonId?: string
  /** 秘境连刷次数（-1 表示刷至耗尽，1~99 表示指定把数） */
  dungeonRepeatCount?: number
}

/** 同节点在线修士条目 */
export interface NearbyPlayerDto {
  playerId: string
  displayName: string
  realmLevel?: number
  valuation?: number
  valuationBreakdown?: ValuationBreakdownDto | null
  avatar?: string
}

/** 待处理的队伍邀请条目 */
export interface PartyInvitationDto {
  partyId: string
  inviterId: string
  inviterName: string
  /** 邀请方队伍名称 */
  partyName?: string | null
}

/** 本人「匹配中」散人登记 */
export interface PartySeekerDto {
  /** 目标类型 */
  activityKind: PartyActivityKind
  /** 目标节点 ID；空串表示不限 */
  nodeId: string
  /** 期望队友的最低身家；0 表示不设要求 */
  minValuation: number
  /** 登记时刻（Unix 毫秒） */
  createdAtUnixMilliseconds: number
  valuationBreakdown?: ValuationBreakdownDto | null
}

/** SocialState 社交状态下发载荷 */
export interface SocialStateDto {
  /** 关联的社交指令请求 ID；主动推送时为 null */
  requestId?: string | null
  friends: FriendDto[]
  incomingRequests: FriendRequestDto[]
  outgoingRequests: FriendRequestDto[]
  party?: PartyDto | null
  partyInvitation?: PartyInvitationDto | null
  nearbyPlayers: NearbyPlayerDto[]
  /** 本人匹配中登记；未登记为 null */
  seeking?: PartySeekerDto | null
  douDiZhuInteractions?: DouDiZhuInteractionDto[] | null
  douDiZhuGame?: DouDiZhuGameDto | null
  douDiZhuMatchingTier?: number | null
  douDiZhuQueueCounts?: number[] | null
}

/** 从原列表的 start 起删除 removeCount 行并插入 items。各区间按原下标升序排列，不重叠。 */
export interface SocialListPatchDto<T> {
  start: number
  removeCount: number
  items: T[]
}

export interface SocialPresenceDeltaDto {
  baseSequence: number
  nearbyPlayers?: SocialListPatchDto<NearbyPlayerDto>[]
  friends?: SocialListPatchDto<FriendDto>[]
  partyMembers?: SocialListPatchDto<PartyMemberDto>[]
}

/** PartyLobbyRequest 组队大厅筛选请求载荷 */
export interface PartyLobbyRequestDto {
  /** 请求唯一标识（回执配对键） */
  requestId: string
  /** 目标类型筛选；空/缺省表示不限 */
  activityKind?: PartyActivityKind | null
  /** 目标节点筛选；空/缺省表示不限 */
  nodeId?: string | null
  /** 身家下限筛选：队伍按成员最低身家、散人按本人身家过滤；空/0 表示不限 */
  minValuation?: number | null
}

/** 大厅公开队伍的成员预览条目 */
export interface PartyLobbyMemberDto {
  bringYuanshen?: boolean
  playerId: string
  displayName: string
  online: boolean
  valuation: number
  valuationBreakdown?: ValuationBreakdownDto | null
  presenceStatus?: PlayerPresenceStatus
  offlineSinceUnixMilliseconds?: number | null
  offlineIdleDeadlineUnixMilliseconds?: number | null
}

/** 大厅公开队伍条目 */
export interface PartyLobbyEntryDto {
  /** 队伍唯一标识（加入凭据） */
  partyId: string
  name: string
  activityKind: PartyActivityKind
  nodeId: string
  leaderId: string
  leaderName: string
  minValuation: number
  /** 开启槽位数（2~5，§21.13）；快照缺省时按默认 3 展示 */
  openSlots?: number | null
  createdAtUnixMilliseconds: number
  members: PartyLobbyMemberDto[]
  dungeonId?: string
  difficulty?: number
}

/** 大厅「匹配中」散人条目 */
export interface PartyLobbySeekerDto {
  playerId: string
  displayName: string
  online: boolean
  valuation: number
  activityKind: PartyActivityKind
  nodeId: string
  minValuation: number
  createdAtUnixMilliseconds: number
  valuationBreakdown?: ValuationBreakdownDto | null
  presenceStatus?: PlayerPresenceStatus
  offlineSinceUnixMilliseconds?: number | null
  offlineIdleDeadlineUnixMilliseconds?: number | null
}

/** PartyLobby 组队大厅下发载荷 */
export interface PartyLobbyDto {
  /** 关联的 PartyLobbyRequest 请求 ID */
  requestId: string
  /** 请求者本人当前身家（判定加入可行性） */
  myValuation: number
  /** 公开队伍列表（按创建时间倒序，至多 50 条） */
  parties: PartyLobbyEntryDto[]
  /** 匹配中散人列表（按登记时间倒序，至多 50 条） */
  seekers: PartyLobbySeekerDto[]
  myValuationBreakdown?: ValuationBreakdownDto | null
}

/** PlayerCardRequest 角色信息卡查询请求载荷 */
export interface PlayerCardRequestDto {
  /** 本次请求唯一 ID，服务端应答原样回传 */
  requestId: string
  /** 目标玩家 ID（本人或同队成员，UUID） */
  playerId: string
}

/** 角色信息卡中的装配功法槽条目 */
export interface PlayerCardAbilitySlotDto {
  /** 功法 ID；null 为空槽 */
  abilityId: string | null
  level: number
}

/** 角色信息卡中的装备条目 */
export interface PlayerCardEquipmentDto {
  itemId: string
  enhancementLevel: number
}

/** 名片仅返回战斗自动使用栏位的配置，不包含库存和离线储备数量。 */
export interface PlayerCardAutoUseSlotDto {
  /** 栏内槽位下标（0~2） */
  slotIndex: number
  /** 配置物品 ID；null 为空槽 */
  itemId: string | null
  enabled: boolean
  /** 栏位分组：potion（丹药栏）/general（通用栏） */
  group: string
}

/** 角色信息卡六维投影：经验 + 服务端经境界修为表派生的等级（与 loadout 分段同形） */
export interface PlayerCardCoreDto {
  staminaExp: number
  meridiansExp: number
  attackExp: number
  boneExp: number
  agilityExp: number
  consciousnessExp: number
  staminaLevel: number
  meridiansLevel: number
  attackLevel: number
  boneLevel: number
  agilityLevel: number
  consciousnessLevel: number
  totalLevel: number
  genjiPoints?: number
}

/** PlayerCard 角色信息卡下发载荷（总纲 §21.14：展示白名单投影）；error 非空时其余字段为缺省值 */
export interface PlayerCardDto {
  /** 关联的 PlayerCardRequest 请求 ID */
  requestId: string
  /** 目标玩家 ID */
  playerId: string
  /** 失败错误码：forbidden（非本人非同队）/not-found（身份不存在）；成功时为空 */
  error?: string | null
  /** 道号 */
  displayName?: string | null
  /** 形象标识 */
  avatar?: string
  /** 角色序号（注册顺序） */
  playerSeq: number
  /** 当前是否在线 */
  online: boolean
  presenceStatus?: PlayerPresenceStatus
  offlineSinceUnixMilliseconds?: number | null
  offlineIdleDeadlineUnixMilliseconds?: number | null
  /** 境界等级 */
  realmLevel: number
  /** 当前修为 */
  experience: number
  /** 下一境界所需修为（0 表示已满/无表） */
  experienceToNext: number
  /** 战斗经验 */
  combatExperience: number
  /** 道行（原身家口径，内部协议键沿用 valuation） */
  valuation: number
  /** 道行构成细分 */
  valuationBreakdown?: ValuationBreakdownDto | null
  /** 六维经验与等级投影 */
  coreAttributes: PlayerCardCoreDto | null
  /** 已穿戴装备（战斗装备与技艺工具合并清单，槽位语义由配表 slot 判定） */
  equipment?: PlayerCardEquipmentDto[] | null
  /** 功法装配槽位 */
  abilitySlots?: PlayerCardAbilitySlotDto[] | null
  /** 已学功法 ID 列表 */
  learnedAbilityIds?: string[] | null
  /** 功法经验表（abilityId → 经验） */
  abilityExperiences?: Record<string, number> | null
  /** 战斗栏域消耗品配置（丹药栏 + 通用栏） */
  autoUseSlots?: PlayerCardAutoUseSlotDto[] | null
  /** 战斗六维/核心属性 */
  attributes?: CombatAttributes | null
  /** 生活技艺等级表（techniqueId → level） */
  techniqueLevels?: Record<string, number> | null
  /** 当前行动账本（若目标有进行中行动） */
  currentReport?: BattleReport | null
  /** 对非队友隐藏 copyable 配装明细（玩家在隐私设置关闭公开配装时下发 true） */
  loadoutHidden?: boolean
  /** 当 loadoutHidden 为 true 且目标开启付费查阅时下发所需灵石价格；完全隐藏时为 null/undefined */
  loadoutInspectPrice?: number | null
  /** 当查询方通过当日付费查阅获得可见权时，下发北京时间当日结束零点的 Unix 秒时间戳 */
  loadoutUnlockedUntilUnixSeconds?: number | null
  /** 目标玩家当前激活的金丹道途 ID（未结丹为空） */
  jindanActivePathId?: string | null
  /** 目标玩家各金丹道途已证品阶表（与后端 Contracts.PlayerCardDto.JindanPathGrades 对齐） */
  jindanPathGrades?: Record<string, number> | null
  /** 目标玩家当前激活金丹品阶（可选快捷字段，0 表示未结丹） */
  jindanActiveGrade?: number | null
  /** 目标玩家当前金丹道果称号（如「丹成九品·天诛」） */
  jindanTitle?: string | null
}

/** 全服排行榜单榜摘要元数据（GET /api/v1/leaderboards） */
export interface LeaderboardBoardSummaryDto {
  boardId: string
  kind: string
  techniqueId?: string | null
  participantCount: number
  topScore?: number | null
}

/** 全服排行榜总览索引（GET /api/v1/leaderboards） */
export interface LeaderboardIndexDto {
  computedAt: string
  nextComputeAt: string
  boards: LeaderboardBoardSummaryDto[]
}

/** 全服排行榜单条名次行（Top 50 条目，含道行细分） */
export interface LeaderboardEntryDto {
  rank: number
  score: number
  displayName: string
  avatar?: string
  playerId?: string | null
  realmLevel?: number | null
  experience?: number | null
  experienceToNext?: number | null
  valuation?: number | null
  valuationBreakdown?: ValuationBreakdownDto | null
  techniqueLevel?: number | null
  techniqueExp?: number | null
  duelWins?: number | null
  duelLosses?: number | null
  zongmenId?: string | null
  zongmenName?: string | null
  zongmenPrefix?: string | null
  memberCount?: number | null
  hallLevel?: number | null
  playerSeq: number
}

/** 当前认证玩家在本榜的名次条目 */
export interface LeaderboardMyRankDto {
  rank: number
  score: number
  duelLosses?: number | null
  techniqueLevel?: number | null
}

/** 全服排行榜单榜完整快照响应（GET /api/v1/leaderboards/{boardId}） */
export interface LeaderboardSnapshotDto {
  boardId: string
  computedAt: string
  nextComputeAt: string
  participantCount: number
  entries: LeaderboardEntryDto[]
  myRank?: LeaderboardMyRankDto | null
}

/** 传书邮件顶栏红点摘要（WS MailSummary 推送与 HTTP 操作回执共享） */
export interface MailSummaryDto {
  unreadCount: number
  claimableCount: number
  forceRedDot?: boolean
}

/** 邮件附件条目 */
export interface MailAttachmentDto {
  itemId: string
  quantity: number
}

/** 邮件轨道类型：全服群发 / 个人定向 */
export type MailKind = 'broadcast' | 'personal'

/** 邮件列表单行元数据（不含正文 body） */
export interface MailListItemDto {
  mailKey: string
  kind: MailKind
  title: string
  senderName: string
  createdAt: string
  expiresAt: string | null
  hasAttachments: boolean
  isRead: boolean
  isClaimed: boolean
  onlyExistingPlayers: boolean
  attachments: MailAttachmentDto[]
}

/** 单封邮件完整详情（按需拉取正文） */
export interface MailDetailDto extends MailListItemDto {
  body: string
}

/** GET /api/v1/mails 响应 */
export interface MailListResponseDto {
  mails: MailListItemDto[]
  summary: MailSummaryDto
}

/** GET /api/v1/mails/{mailKey} 响应 */
export interface MailDetailResponseDto {
  mail: MailDetailDto
  summary: MailSummaryDto
}

/** POST /api/v1/mails/{mailKey}/read 响应 */
export interface MailReadResponseDto {
  mailKey: string
  summary: MailSummaryDto
}

/** 单封/一键领取附件响应 */
export interface MailClaimResponseDto {
  claimedMailKeys: string[]
  grantedAttachments: MailAttachmentDto[]
  summary: MailSummaryDto
}

/** 删除/删除已读响应 */
export interface MailDeleteResponseDto {
  deletedMailKeys: string[]
  skippedUnclaimedCount: number
  summary: MailSummaryDto
}

/** 每日签到轻量摘要（WS Hello 握手下行） */
export interface CheckinSummaryDto {
  canClaimToday: boolean
  todayDate: string
  dayIndex: number
  streakDays: number
  totalDays: number
  lastRewardMerit: number | null
  isBot?: boolean
  monthlyCardExpiresAtUnixSeconds?: number | null
  monthlyCardFreeAvatarAvailable?: boolean
}

/** 每日签到完整状态响应（GET /api/v1/checkin） */
export interface CheckinStatusDto {
  canClaimToday: boolean
  todayDate: string
  dayIndex: number
  lastClaimDate: string | null
  streakDays: number
  totalDays: number
  todayRewardMerit: number | null
  lastRewardMerit: number | null
  todayFortuneTier: string | null
  weekDays: number
  weekMerit: number
  weekDaysMask: number
  weekFortuneTier: string | null
  monthDays: number
  monthMerit: number
  lastClaimedAt: string | null
  rewardItemId: string
  nextResetUnixSeconds: number
  monthlyCardExpiresAtUnixSeconds?: number | null
  monthlyCardFreeAvatarAvailable?: boolean
}

/** 每日签到领取响应（POST /api/v1/checkin/claim） */
export interface CheckinClaimResponseDto {
  claimed: boolean
  rewardMerit: number
  rewardItemId: string
  status: CheckinStatusDto
}

const MAGIC = new Uint8Array([0x44, 0x48, 0x57, 0x31]) // DHW1
const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder()

function assertSafeSequence(sequence: number): void {
  if (!Number.isSafeInteger(sequence) || sequence < 0) {
    throw new Error('协议序列号无效。')
  }
}

function normalizeUuid(value: string): string {
  const normalized = value.trim().toLowerCase()
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(normalized)) {
    throw new Error('协议请求 ID 必须是 UUID。')
  }
  if (/^0{8}-0{4}-0{4}-0{4}-0{12}$/.test(normalized)) {
    throw new Error('协议请求 ID 不能为全零 UUID。')
  }
  return normalized
}

/** 将 RFC 4122 文本 UUID 转换为 .NET Guid.TryWriteBytes 的混合端序布局。 */
function uuidToDotnetBytes(value: string): Uint8Array {
  const uuid = normalizeUuid(value).replaceAll('-', '')
  const bytes = new Uint8Array(16)
  const source = Array.from({ length: 16 }, (_, index) => Number.parseInt(uuid.slice(index * 2, index * 2 + 2), 16))
  bytes.set([source[3], source[2], source[1], source[0], source[5], source[4], source[7], source[6], ...source.slice(8)])
  return bytes
}

/** 将 .NET Guid 字节布局还原为浏览器标准 UUID 文本。 */
function dotnetBytesToUuid(bytes: Uint8Array): string {
  if (bytes.length !== 16) throw new Error('协议请求 ID 长度无效。')
  const source = [bytes[3], bytes[2], bytes[1], bytes[0], bytes[5], bytes[4], bytes[7], bytes[6], ...bytes.slice(8)]
  const hex = source.map(byte => byte.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

function isWireMessageType(value: number): value is WireMessageType {
  return Number.isInteger(value) && value >= WireMessageType.Hello && value <= WireMessageType.SocialPresenceDelta
}

function isWireCodec(value: number): value is WireCodec {
  return value === WireCodec.None || value === WireCodec.Json || value === WireCodec.Protobuf
}

/** 打包一帧二进制信封（大端序）；类型/编码/序列号/载荷长度非法时抛错 */
export function encodeEnvelope(
  messageType: WireMessageType,
  requestId: string,
  sequence: number,
  payload: Uint8Array,
  codec: WireCodec = WireCodec.Json,
): ArrayBuffer {
  if (!isWireMessageType(messageType)) throw new Error('协议消息类型无效。')
  if (!isWireCodec(codec)) throw new Error('协议编码类型无效。')
  if (payload.byteLength > MAX_FRAME_BYTES) throw new Error('协议载荷超过大小限制。')
  assertSafeSequence(sequence)
  const output = new ArrayBuffer(WIRE_HEADER_BYTES + payload.byteLength)
  const bytes = new Uint8Array(output)
  bytes.set(MAGIC, 0)
  const view = new DataView(output)
  view.setUint16(4, PROTOCOL_VERSION, false)
  view.setUint8(6, messageType)
  view.setUint8(7, codec)
  bytes.set(uuidToDotnetBytes(requestId), 8)
  view.setBigInt64(24, BigInt(sequence), false)
  view.setUint32(32, payload.byteLength, false)
  bytes.set(payload, WIRE_HEADER_BYTES)
  return output
}

/** 将业务对象序列化为 UTF-8 JSON 并打包为信封帧 */
export function encodeJsonEnvelope(
  messageType: WireMessageType,
  requestId: string,
  sequence: number,
  payload: unknown,
): ArrayBuffer {
  const serialized = JSON.stringify(payload)
  if (serialized === undefined) throw new Error('协议 JSON 载荷不能为空。')
  return encodeEnvelope(messageType, requestId, sequence, textEncoder.encode(serialized), WireCodec.Json)
}

/**
 * 合法信封头（魔数/版本/编码/UUID/序列号/长度均合法）但消息类型超出当前客户端已知上限时抛出的结构化异常。
 * 通常发生在服务端已上线新下行消息类型、而旧浏览器页签尚未刷新静态包的过渡窗口；
 * 携带已校验的 sequence 供 GameClient 推进序号防断层死循环并触发版本探测自愈。
 */
export class UnknownWireMessageTypeError extends Error {
  readonly rawType: number
  readonly sequence: number

  constructor(rawType: number, sequence: number) {
    super('协议消息类型或编码无效。')
    this.name = 'UnknownWireMessageTypeError'
    this.rawType = rawType
    this.sequence = sequence
  }
}

/**
 * 解包一帧二进制信封并做完整边界校验（魔数/版本/类型/UUID/序列号/长度一致性）。
 * 任何字段非法即抛错——调用方负责把解析失败计入渐进熔断统计而非静默吞掉。
 */
export function decodeEnvelope(input: ArrayBuffer | Uint8Array): WireEnvelope {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input)
  if (bytes.byteLength < WIRE_HEADER_BYTES || bytes.byteLength > WIRE_HEADER_BYTES + MAX_FRAME_BYTES) {
    throw new Error('协议帧长度无效。')
  }
  for (let index = 0; index < MAGIC.length; index += 1) {
    if (bytes[index] !== MAGIC[index]) throw new Error('协议帧魔数无效。')
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const protocolVersion = view.getUint16(4, false)
  if (protocolVersion !== PROTOCOL_VERSION) throw new Error(`不支持的协议版本: ${protocolVersion}。`)
  const rawType = view.getUint8(6)
  const rawCodec = view.getUint8(7)
  if (!isWireCodec(rawCodec) || !Number.isInteger(rawType) || rawType < WireMessageType.Hello) {
    throw new Error('协议消息类型或编码无效。')
  }
  // subarray 视图零拷贝：dotnetBytesToUuid 只读消费，WS 每帧独立 ArrayBuffer 无共享写风险。
  const requestBytes = bytes.subarray(8, 24)
  const requestId = dotnetBytesToUuid(requestBytes)
  if (/^0{8}-0{4}-0{4}-0{4}-0{12}$/.test(requestId)) throw new Error('协议请求 ID 不能为空。')
  const sequenceBig = view.getBigInt64(24, false)
  if (sequenceBig < 0n || sequenceBig > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('协议序列号超出安全范围。')
  const sequence = Number(sequenceBig)
  const payloadLength = view.getUint32(32, false)
  if (payloadLength > MAX_FRAME_BYTES || payloadLength !== bytes.byteLength - WIRE_HEADER_BYTES) {
    throw new Error('协议载荷长度无效。')
  }
  // 完整校验通过后若仅消息号超出本端已知枚举上限，抛出带 sequence 的前向未知类型异常供上层平滑降级。
  if (!isWireMessageType(rawType)) {
    throw new UnknownWireMessageTypeError(rawType, sequence)
  }
  return {
    protocolVersion,
    messageType: rawType,
    requestId,
    sequence,
    codec: rawCodec,
    // subarray 视图零拷贝：下游仅 decodeJsonPayload → TextDecoder.decode 只读消费。
    payload: bytes.subarray(WIRE_HEADER_BYTES),
  }
}

/** 将信封 JSON 载荷解码为业务对象（非 Json 编码直接抛错） */
export function decodeJsonPayload<T>(envelope: WireEnvelope): T {
  if (envelope.codec !== WireCodec.Json) throw new Error('当前客户端只接受 JSON 业务载荷。')
  const value: unknown = JSON.parse(textDecoder.decode(envelope.payload))
  return value as T
}

/** 生成新的请求关联 UUID（Command/ActionIntent/HTTP 命令统一入口） */
export function createRequestId(): string {
  return crypto.randomUUID()
}

/** 宗门成员三态存在感标识（由服务端按权威最大离线挂机时长裁定）。 */
export type ZongmenMemberPresenceStatus = PlayerPresenceStatus
/** 宗门独立读投影；字段与 Protocol/ZongmenContracts.cs 一致。 */
export interface ZongmenMemberDto {
  playerId: string
  displayName: string
  role: number
  online: boolean
  presenceStatus?: ZongmenMemberPresenceStatus
  offlineDurationSeconds?: number | null
  /** 是否拥有宗门灵田管理权限（开垦与铲除）；宗主恒为 true，其余成员由宗主独立授予。 */
  canManageLingtian?: boolean
}
export interface ZongmenRequestDto { zongmenId: string; zongmenName: string; playerId: string; displayName: string; kind: string }
export interface ZongmenSummaryDto { zongmenId: string; name: string; prefix: string; memberCount: number; capacity: number; anchorNodeId: string }
export interface ZongmenDto {
  zongmenId: string; name: string; prefix: string; leaderId: string; myRole: number
  anchorNodeId: string; nodeId: string; hallLevel: number; capacity: number
  members: ZongmenMemberDto[]; requests: ZongmenRequestDto[]
  /** 本人是否拥有该宗门的灵田管理权限。 */
  canManageLingtian?: boolean
}
export interface ZongmenStateDto { zongmen: ZongmenDto | null; directory: ZongmenSummaryDto[]; invitations: ZongmenRequestDto[]; applications: ZongmenRequestDto[] }

/** 个人洞府资料与挂靠信息；字段与 Protocol/DongfuContracts.cs 一致。 */
export interface DongfuDto {
  playerId: string
  name: string
  anchorNodeId: string
  nodeId: string
  createdAtUnixMs: number
  lastRelocatedAtUnixMs: number | null
  relocateCooldownRemainingSeconds: number
}
/** 洞府总览响应 DTO（GET /api/v1/dongfu）；尚未开辟时 dongfu 为 null。 */
export interface DongfuStateDto {
  dongfu: DongfuDto | null
}

/** 全局传音、地图和邀请共用的驻地投影，不含宗门名录、成员与管理请求。 */
export interface PlayerResidencesDto extends DongfuStateDto {
  zongmen: Pick<ZongmenDto, 'zongmenId' | 'name' | 'prefix' | 'anchorNodeId' | 'nodeId'> | null
  invitations: ZongmenRequestDto[]
}

/** 单个已开垦灵田槽位实时状态（GET /api/v1/lingtian/slots）。 */
export interface LingtianSlotDto {
  slotIndex: number
  itemId: string
  actionId: string
  level: number
  targetLevel: number
  contributedAmount: number
  upgradeRequiredAmount: number
  nextLevelCapacity: number
  stock: number
  capacity: number
  hourlyRecovery: number
  nextRecoveryUnixSeconds: number
}

/** 物理驻地节点的灵田槽位总览响应（GET /api/v1/lingtian/slots?nodeId=...）。 */
export interface LingtianNodeSlotsDto {
  nodeId: string
  lingtianLevel: number
  recoverySpeedMultiplier: number
  fullRecoveryHours: number
  canManageSlots: boolean
  slots: LingtianSlotDto[]
}

/** 兑换码单项奖励载荷（支持货币、绑定功德、普通物品与可选强化等级装备）。 */
export interface RedeemRewardDto {
  itemId: string
  quantity: number
  enhancementLevel?: number
}

/** 玩家兑换码核销成功响应（POST /api/v1/redeem）。 */
export interface RedeemCodeResponseDto {
  batchId: number
  title: string
  code: string
  rewards: RedeemRewardDto[]
}

/** 道友论坛板块标识。 */
export type ForumBoard = 'guide' | 'question' | 'bug' | 'trade'
/** 道友论坛帖子状态标识。 */
export type ForumPostStatus = 'open' | 'adopted' | 'resolved' | 'fixed' | 'closed'
/** 道友论坛交易板块方向标识。 */
export type ForumTradeSide = 'buy' | 'sell'

/** 道友论坛未读提问回复红点摘要（WS ForumSummary 推送与 HTTP 操作回执共享）。 */
export interface ForumSummaryDto {
  unreadQuestionCount: number
}

/** 攻略作者在个人排行榜（除宗门榜外）的上榜荣誉头衔投影。 */
export interface GuideRankBadgeDto {
  boardId: string
  kind: string
  techniqueId?: string | null
  rank: number
}

/** 当前修士在道友论坛的发帖资格、分板块配额与未读提问摘要。 */
export interface GuidePermissionsDto {
  canCreate: boolean
  isRanked: boolean
  isBot: boolean
  dailyLimit: number
  todayPublishedCount: number
  rankedBoards: GuideRankBadgeDto[]
  canCreateGeneral?: boolean
  generalDailyLimit?: number
  generalTodayPublishedCount?: number
  generalWeeklyLimit?: number
  generalWeekPublishedCount?: number
  unreadQuestionCount?: number
}

/** 论坛评论条目 DTO。 */
export interface ForumCommentDto {
  commentId: string
  postId: string
  authorId: string
  authorName: string
  authorAvatar: string
  authorRealmLevel: number
  authorZongmenPrefix?: string | null
  authorTopRank?: GuideRankBadgeDto | null
  body: string
  isAccepted: boolean
  meritTippedTotal: number
  createdAt: string
}

/** 道友论坛列表卡片摘要 DTO。 */
export interface GuidePostSummaryDto {
  postId: string
  authorId: string
  authorName: string
  authorAvatar: string
  authorRealmLevel: number
  authorZongmenPrefix?: string | null
  authorTopRank?: GuideRankBadgeDto | null
  title: string
  excerpt: string
  unlockPrice: number
  isUnlocked: boolean
  likedByMe: boolean
  viewCount: number
  likeCount: number
  tipperCount: number
  totalRewardStones: number
  hotScore: number
  createdAt: string
  updatedAt: string
  board?: ForumBoard
  status?: ForumPostStatus
  tradeSide?: ForumTradeSide | null
  commentCount?: number
  hasUnreadReplies?: boolean
  acceptedResponderName?: string | null
  systemMeritGranted?: number
  totalMeritTipped?: number
  resolutionNote?: string
  resolvedAt?: string | null
}

/** 道友论坛列表响应 DTO（GET /api/v1/guides）。 */
export interface GuideListResponseDto {
  sort: 'hot' | 'reward' | 'latest'
  mineOnly: boolean
  totalCount: number
  permissions: GuidePermissionsDto
  items: GuidePostSummaryDto[]
  board?: ForumBoard
  statusFilter?: string
  tradeSideFilter?: string
}

/** 道友论坛完整详情 DTO（GET /api/v1/guides/{postId}）；locked=true 时 body 为 null。 */
export interface GuidePostDetailDto {
  postId: string
  authorId: string
  authorName: string
  authorAvatar: string
  authorRealmLevel: number
  authorZongmenPrefix?: string | null
  authorTopRank?: GuideRankBadgeDto | null
  title: string
  summary: string
  body: string | null
  unlockPrice: number
  locked: boolean
  isUnlocked: boolean
  likedByMe: boolean
  myTippedStones: number
  viewCount: number
  likeCount: number
  tipperCount: number
  totalRewardStones: number
  hotScore: number
  createdAt: string
  updatedAt: string
  board?: ForumBoard
  status?: ForumPostStatus
  tradeSide?: ForumTradeSide | null
  commentCount?: number
  hasUnreadReplies?: boolean
  acceptedCommentId?: string | null
  acceptedResponderId?: string | null
  acceptedResponderName?: string | null
  acceptedAt?: string | null
  systemMeritGranted?: number
  totalMeritTipped?: number
  resolutionNote?: string
  resolvedAt?: string | null
  comments?: ForumCommentDto[] | null
  forumSummary?: ForumSummaryDto | null
}

export interface GuidePostUpsertPayload {
  title: string
  summary: string
  body: string
  unlockPrice: number
  board?: ForumBoard
  tradeSide?: ForumTradeSide | null
}

export interface SetGuideLikeResponseDto {
  postId: string
  liked: boolean
  likeCount: number
  hotScore: number
}

export interface TipGuidePostResponseDto {
  postId: string
  paidStones: number
  authorReceivedStones: number
  myTippedStones: number
  tipperCount: number
  totalRewardStones: number
  hotScore: number
}

export interface AcceptQuestionCommentResponseDto {
  detail: GuidePostDetailDto
  systemMeritGranted: number
  pairCooldownHit: boolean
  tipPaidMerit: number
  tipReceivedMerit: number
}

export interface TipForumCommentMeritResponseDto {
  postId: string
  commentId: string
  paidMerit: number
  recipientReceivedMerit: number
  commentMeritTippedTotal: number
  postTotalMeritTipped: number
}

export interface UnlockPlayerLoadoutResponseDto {
  targetPlayerId: string
  paidStones: number
  targetReceivedStones: number
  unlockedUntilUnixSeconds: number
}

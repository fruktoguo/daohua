using Domain.Simulation;

namespace Domain.Player;

/// <summary>会话生成的个人账本增量；保留发生时刻，消费延迟不能改变每日及离线归账。</summary>
public sealed record ActionParticipationTimedStats(double AtUnixSeconds, PlayerStatsDelta Delta);

/// <summary>
/// 唯一会话推演生成的成员投影。资产、经验与账本为增量，战斗资源及展示态为终值；
/// 仅首批可携带私有开场配装裁决；后续批次不包含个人配置或整个玩家聚合。
/// </summary>
public sealed record ActionParticipationMemberSettlement(
    string SessionId,
    long Sequence,
    PlayerId PlayerId,
    DateTimeOffset From,
    DateTimeOffset To,
    double Hitpoints,
    double Manapoints,
    double RegenCarrySeconds,
    PlayerCombatSkillState Skills,
    PlayerCombatBuffState Buffs,
    CombatExpeditionState? Expedition,
    double ProgressSeconds,
    double CompletedRepeats,
    IReadOnlyList<ActionParticipationTimedStats> Stats,
    IReadOnlyList<AssetDelta> AssetDeltas,
    IReadOnlyList<SimulationEvent> Events,
    IReadOnlyList<CombatUnitStatDocument>? CombatStats,
    long DroppedEventCount = 0,
    double? EndsAtUnixSeconds = null,
    IReadOnlyList<DuelStagedItem>? StagedItems = null,
    IReadOnlyList<SessionConsumableSlot>? ConsumableSlots = null,
    int? TiliValue = null,
    double? TiliUpdatedAtUnixSeconds = null,
    PlayerLoadoutPresetApplication? OpeningLoadout = null,
    double DuelCooldownUntil = 0,
    DuelBattleRecordDocument? DuelRecord = null,
    double JindanMana = 0,
    double FabaoMana = 0,
    PlayerCombatStateDocument? Yuanshen = null);

/// <summary>每个成员仅有一笔余额，波间、斗法回放和切换预设时不依赖开场定格值。</summary>
public readonly record struct SessionMemberMana(double JindanMana, double FabaoMana);

/// <summary>
/// 队伍会话的恢复检查点：冻结输入与唯一远征态共同恢复战斗，成员不持有可执行副本。
/// 自然回复余数按成员保存，不以队长周期覆盖个人进度。
/// 个人结算 inbox 由宿主持久化，与本检查点在同一事务中提交。
/// </summary>
public sealed record ActionParticipationSessionDocument(
    ActionParticipationSpec Spec,
    string GameDataFingerprint,
    double AdvancedAtUnixSeconds,
    long Sequence,
    CombatExpeditionState? Expedition,
    PlayerCombatSkillState Skills,
    PlayerCombatBuffState Buffs,
    IReadOnlyList<double> MemberRegenCarrySeconds,
    double CompletedRepeats,
    IReadOnlyList<CombatUnitStatDocument> CombatStats,
    IReadOnlyList<SessionMemberMana> MemberMana,
    double? EndsAtUnixSeconds = null,
    IReadOnlyList<SessionConsumableSlot>? ConsumableLedger = null,
    ActionParticipationInventoryMode InventoryMode = ActionParticipationInventoryMode.Online,
    double ModeSinceUnixSeconds = 0,
    double NextConsumableEvaluationAtUnixSeconds = 0,
    double OfflineBatchBoundaryUnixSeconds = 0,
    IReadOnlyList<SessionConsumableBalance>? OfflineReserves = null,
    IReadOnlyList<int>? MemberTiliValues = null,
    IReadOnlyList<double>? MemberTiliUpdatedAtUnixSeconds = null,
    double DuelCharges = 0,
    double DuelCooldownUntil = 0,
    IReadOnlyList<DuelPlaybackState>? DuelPlaybacks = null,
    IReadOnlyList<DuelStagedItem[]>? DuelStaged = null,
    double DuelElapsedSeconds = 0)
{
    /// <summary>跨会话恢复时用对方已提交的散场证据确认弃战，不凭在线状态猜测胜负。</summary>
    public string? OpponentSessionId { get; init; }
    public double OpponentPower { get; init; }
    public string? ForfeitedDuelId { get; init; }
    /// <summary>仅本次推进越过搜寻边界且入场前已有遭遇计数时可发起撮合。</summary>
    public bool DuelSeekReady { get; init; }
}

/// <summary>会话库存来源；在线只用工作钱包，离线只用检查点储备。</summary>
public enum ActionParticipationInventoryMode
{
    /// <summary>至少一名成员在线，按真实可用钱包结算。</summary>
    Online,
    /// <summary>全员离线，批内只消耗已提交储备。</summary>
    Offline
}

/// <summary>独立离线储备余额，按成员、物品与变体唯一；不与槽位数量绑定。</summary>
public sealed record SessionConsumableBalance(int MemberIndex, string ItemId, string Variant, double Quantity)
{
    /// <summary>持久化余额不变量。</summary>
    public bool IsValid => MemberIndex >= 0 && !string.IsNullOrWhiteSpace(ItemId) && ItemId.Length <= 128
        && Variant is not null && Variant.Length <= 128 && double.IsFinite(Quantity) && Quantity >= 0;
}

/// <summary>会话消耗槽的独立时钟；库存不在槽行中保存，散场时续写成员同配置槽。</summary>
/// <param name="SustainedRemainingSeconds">已充能持续消耗品的剩余有效秒数（纯战斗阵盘仅交战扣减、寻怪冻结；回复类阵盘寻怪亦扣减）；0 表示未生效。</param>
/// <param name="ConsumableEffectPoints">本次充能时冻结的奇物增效点数。</param>
public sealed record SessionConsumableSlot(
    int MemberIndex,
    string ItemId,
    string Group,
    int SlotIndex,
    double CooldownUntilUnixSeconds = 0,
    double SustainedRemainingSeconds = 0,
    double ConsumableEffectPoints = 0)
{
    /// <summary>持久化不变量。</summary>
    public bool IsValid => MemberIndex >= 0
        && !string.IsNullOrWhiteSpace(ItemId) && ItemId.Length <= 128
        && (Group == AutoUseSlotState.SlotGroupGeneral || Group == AutoUseSlotState.SlotGroupPotion || Group == AutoUseSlotState.SlotGroupAbility)
        && SlotIndex >= 0
        && double.IsFinite(CooldownUntilUnixSeconds) && CooldownUntilUnixSeconds >= 0
        && double.IsFinite(SustainedRemainingSeconds) && SustainedRemainingSeconds >= 0
        && double.IsFinite(ConsumableEffectPoints) && ConsumableEffectPoints >= 0;
}

/// <summary>配表指纹不一致时的安全收尾结果：不读取新配表、不产生收益，只关闭旧检查点。</summary>
public sealed record ActionParticipationSessionFinalization(
    ActionParticipationSessionDocument Document,
    IReadOnlyList<ActionParticipationMemberSettlement> Settlements,
    IReadOnlyList<AssetDelta> AssetDeltas);

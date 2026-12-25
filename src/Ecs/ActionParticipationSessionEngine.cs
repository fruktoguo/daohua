using System.Text.Json;
using DaoHua.Ecs.Combat;
using DaoHua.Ecs.Systems;
using Domain.Combat;
using Domain.Common;
using Domain.Economy;
using Domain.GameData;
using Domain.Market;
using Domain.Player;
using Domain.Simulation;
using YuoCore.Ecs;

namespace DaoHua.Ecs;

/// <summary>
/// 队伍会话唯一计算容器：全部成员共享一次战斗推进，结算阶段仅重标已有结果。
/// 宿主负责会话串行所有权及检查点/inbox 原子提交，本类型不访问真实成员或存储。
/// </summary>
public sealed partial class ActionParticipationSessionEngine
{
    private readonly ActionParticipationSpec _normalSpec;
    private readonly ActionParticipationSpec? _bossSpec;
    private ActionParticipationSpec _spec;
    private bool[]? _activeSlots;
    private readonly GameDataCatalog _catalog;
    private readonly PlayerAggregate[] _members;
    private readonly SettlementCollector[] _collectors;
    private readonly int[] _memberTiliValues;
    private readonly double[] _memberTiliUpdatedAt;
    private string? _naturalEndReason;
    private CombatEncounterState? _battle;
    private SessionConsumableSlot[]? _consumables;
    /// <summary>与 _consumables 平行的槽位唤醒掩码（TASK-20261112-15）：构建台账时按冻结条件编译。</summary>
    private SlotWakeMask[]? _wakeMasks;
    /// <summary>是否至少有一个冻结消耗品槽配置了「剩余读条时间」条件（O(1) 剪枝，避免常规战斗额外扫描）。</summary>
    private bool _hasCastingRemainingConsumableTrigger;
    /// <summary>共享钱包脏标记：余额自上次战斗推进后变更过时置位，下一边界以外部事实唤醒受库存门控的槽位。</summary>
    private bool _walletDirty;
    /// <summary>当前战局内已对持续消耗品槽完成扣减的战斗时钟游标。</summary>
    private double _battleSustainedDrainedUntil;
    /// <summary>本窗口内是否有持续消耗品槽在战斗扣减中耗尽归零，用于窗末立刻触发补能复查。</summary>
    private bool _sustainedDepletedThisWindow;
    private readonly Dictionary<(int MemberIndex, AssetKey Asset), double> _workingWallet = [];
    private readonly Dictionary<(int MemberIndex, AssetKey Asset), double> _offlineReserves = [];
    private readonly Dictionary<(int MemberIndex, AssetKey Asset), double> _assetDeltas = [];
    private ActionParticipationInventoryMode _inventoryMode;
    private readonly ConsumableScheduleMode _scheduleMode;
    private double _modeSince;
    private double _nextConsumableEvaluation;
    private double _offlineBatchBoundary;
    private DateTimeOffset _advancedAt;
    private long _sequence;
    private double? _endsAt;
    private PlayerAggregate Canonical => _members[0];
    private QueuedAction Action => Canonical.Actions[0];

    /// <summary>实际战斗推进调用次数；用于诊断同场战斗是否被重复计算。</summary>
    public long CombatAdvanceCount { get; private set; }
    /// <summary>会话因业务规则自然结束时的权威原因（如秘境通关、全员团灭、连刷体力不足）；未自然结束为 null。</summary>
    public string? NaturalEndReason => _naturalEndReason;
    /// <summary>会话是否已进入终局态。</summary>
    public bool IsEnded => _endsAt is not null;
    /// <summary>消耗品判定调用次数（一次调用扫全部槽位）。</summary>
    public long ConsumableEvaluationCount { get; private set; }
    /// <summary>消耗品实际激活次数。</summary>
    public long ConsumableActivationCount { get; private set; }
    /// <summary>唯一会话的下一可见自然边界；读取不会推进或创建成员战斗副本。</summary>
    public DateTimeOffset? NextVisibleBoundaryUtc
    {
        get
        {
            if (_endsAt is not null) return null;
            if (Action.Expedition?.Duel is { } playback)
                return NextDuelBoundary(playback);
            var now = ToUnix(_advancedAt);
            var wakeTicks = TicksUntilUnixBoundary(_advancedAt, now, ConsumableWakeUnix(now));
            var wake = wakeTicks == long.MaxValue
                ? double.PositiveInfinity
                : (double)wakeTicks / TimeSpan.TicksPerSecond;
            if (_battle is not null)
            {
                var next = CombatEventAdvanceSystem.NextBoundarySeconds(_battle, double.MaxValue);
                return CeilingToAdvanceMillisecond(_advancedAt, Math.Max(0, Math.Min(next - _battle.ElapsedSeconds, wake)));
            }
            var expedition = Action.Expedition!;
            var phaseRemaining = Math.Max(0, expedition.PhaseDurationSeconds - expedition.PhaseElapsedSeconds);
            var untilRegen = NextResourceBoundary();
            var seconds = phaseRemaining > 1e-9 ? Math.Min(phaseRemaining, untilRegen) : untilRegen;
            return CeilingToAdvanceMillisecond(_advancedAt, Math.Max(0, Math.Min(seconds, wake)));
        }
    }

    /// <summary>
    /// 将相对 <paramref name="baseAt"/> 的推进秒数向上进位到 <see cref="Advance"/> 的整毫秒时间网格：
    /// <paramref name="deltaSeconds"/> 非正时原样返回 <paramref name="baseAt"/>；为正时返回不小于 <c>baseAt.AddSecondsExact(deltaSeconds)</c>
    /// 且严格大于 <paramref name="baseAt"/>（至少 <c>(baseMs + 1) * 1ms</c>）的首个整毫秒 UTC 时间点。
    /// </summary>
    internal static DateTimeOffset CeilingToAdvanceMillisecond(DateTimeOffset baseAt, double deltaSeconds)
    {
        var utcBase = baseAt.ToUniversalTime();
        if (double.IsNaN(deltaSeconds) || deltaSeconds <= 0) return utcBase;
        var maxSeconds = (DateTimeOffset.MaxValue - utcBase).TotalSeconds;
        if (!double.IsFinite(deltaSeconds) || deltaSeconds >= maxSeconds) return DateTimeOffset.MaxValue;
        var raw = utcBase.AddSecondsExact(deltaSeconds);
        var rem = raw.UtcTicks % TimeSpan.TicksPerMillisecond;
        var ceilTicks = rem == 0 ? raw.UtcTicks : raw.UtcTicks + (TimeSpan.TicksPerMillisecond - rem);
        var minNextMsTicks = DateTimeOffset.FromUnixTimeMilliseconds(utcBase.ToUnixTimeMilliseconds() + 1L).UtcTicks;
        var targetTicks = Math.Max(ceilTicks, minNextMsTicks);
        return targetTicks >= DateTimeOffset.MaxValue.UtcTicks
            ? DateTimeOffset.MaxValue
            : new DateTimeOffset(targetTicks, TimeSpan.Zero);
    }

    private ActionParticipationSessionEngine(ActionParticipationSpec spec, GameDataCatalog catalog,
        ConsumableScheduleMode scheduleMode)
    {
        if (!spec.IsValid) throw new DomainException(DomainErrorCode.InvalidArgument, "队伍会话规格无效。");
        _normalSpec = _spec = spec;
        if (spec.DungeonId is null && spec.Members.Any(m => m.BossLoadout is not null))
            _bossSpec = spec with { Members = spec.Members.Select(m => m.BossLoadout ?? m).ToArray() };
        _catalog = catalog;
        _scheduleMode = scheduleMode;
        _advancedAt = FromUnix(spec.StartedAtUnixSeconds);
        _modeSince = spec.StartedAtUnixSeconds;
        _nextConsumableEvaluation = spec.StartedAtUnixSeconds + 5;
        _offlineBatchBoundary = spec.StartedAtUnixSeconds;
        _members = new PlayerAggregate[spec.Members.Count];
        _collectors = new SettlementCollector[spec.Members.Count];
        _memberTiliValues = new int[spec.Members.Count];
        _memberTiliUpdatedAt = new double[spec.Members.Count];
        for (var i = 0; i < _members.Length; i++)
        {
            var frozen = spec.Members[i];
            _memberTiliValues[i] = frozen.InitialTiliValue;
            _memberTiliUpdatedAt[i] = frozen.InitialTiliUpdatedAtUnixSeconds;
            var id = new PlayerId(Guid.Parse(frozen.PlayerId));
            // 容器只持有会话冻结输入和结算工作态；此处账号标识不承担任何认证或持久化职责。
            var member = PlayerAggregate.Create(id, new AccountId(id.Value), frozen.DisplayName,
                _advancedAt, catalog.Fingerprint);
            member.Progression.RealmLevel = frozen.RealmLevel;
            member.World.NodeId = spec.NodeId;
            // 封魔阵类怪物削弱经 spec 冻结注入会话成员建筑投影：后续波次入场/恢复/求值
            // 统一经 EffectiveNodeBuildingEffects 读取，各成员推演逐位一致。
            member.World.NodeBuildingEffects =
                new Domain.World.BuildingEffectSet(MonsterWeakenRatio: spec.MonsterWeakenRatio);
            member.World.NodeBuildingNodeId = spec.NodeId;
            member.Resources.JindanMana = frozen.InitialJindanMana;
            member.Resources.FabaoMana = frozen.InitialFabaoMana;
            ConfigureMember(member, frozen);
            member.Resources.Hitpoints = frozen.InitialHitpoints;
            member.Resources.Manapoints = frozen.InitialManapoints;
            member.Resources.RegenCarrySeconds = frozen.RegenCarrySeconds;
            member.Combat.Skills = frozen.CombatSkills ?? PlayerCombatSkillState.Empty;
            member.Combat.Buffs = frozen.CombatBuffs ?? PlayerCombatBuffState.Empty;
            member.StartActionParticipation(spec, _advancedAt, catalog.Actions);
            member.EnsureActionReport(member.Actions[0].Id, spec.ActionId, catalog.Actions.Get(spec.ActionId).Name,
                _advancedAt);
            var collector = new SettlementCollector();
            member.SetParticipationStatsSink(collector);
            _members[i] = member;
            _collectors[i] = collector;
            if (spec.PvpEnabled && frozen.InitialDuelStaged is { } staged)
                foreach (var item in staged) member.Duel.StagedItems.Add(item);
        }
        if (spec.PvpEnabled)
            Canonical.Duel.CooldownUntilUnixSeconds = spec.Members.Max(m => m.InitialDuelCooldownUntil);
        var initialization = new ActionMutationBatch();
        CombatActionRules.InitializeCombatAction(Canonical, Action, catalog.Actions.Get(spec.ActionId), catalog,
            _advancedAt, initialization);
        foreach (var collector in _collectors) collector.Add(initialization, Canonical.PlayerId, includeAssets: false);
        // 同一物品同一槽共用时钟；异物品即便占同一槽也不能把药效和冷却互相覆盖。
        List<SessionConsumableSlot>? ledger = null;
        for (var i = 0; i < spec.Members.Count; i++)
        {
            var slots = spec.Members[i].ConsumableSlots ?? [];
            var bossSlots = _bossSpec?.Members[i].ConsumableSlots ?? [];
            var duelSlots = spec.Members[i].DuelLoadout?.ConsumableSlots ?? [];
            foreach (var slot in slots.Concat(bossSlots).Concat(duelSlots).DistinctBy(s => (s.Group, s.SlotIndex, s.ItemId)))
                (ledger ??= []).Add(new SessionConsumableSlot(i, slot.ItemId, slot.Group, slot.SlotIndex,
                    slot.CooldownUntilUnixSeconds, slot.SustainedRemainingSeconds, slot.ConsumableEffectPoints));
        }
        _consumables = ledger?.ToArray();
        BuildWakeMasks();
        SynchronizeViews();
    }

    private void SelectRound(CombatExpeditionState? wave)
    {
        if (_bossSpec is null) return;
        var next = wave is not null && EncounterWaveSelector.IsBossRound(
            CombatActionRules.ResolveEncounter(_catalog, wave.EncounterId), wave.WaveNumber) ? _bossSpec : _normalSpec;
        if (ReferenceEquals(next, _spec)) return;
        _spec = next;
        for (var i = 0; i < _members.Length; i++)
        {
            var member = _members[i];
            var action = member.Actions[0];
            action.Participation = action.Participation! with { Spec = next };
            ConfigureMember(member, next.Members[i]);
        }
        BuildWakeMasks();
    }

    private void ConfigureMember(PlayerAggregate member, ActionParticipantSnapshot frozen)
    {
        member.Resources.MaxHitpoints = frozen.Stats.MaxHitpoints;
        member.Resources.MaxManapoints = frozen.Stats.MaxManapoints;
        member.Loadout.SetFabao(frozen.FabaoItemId, frozen.JindanThreshold, frozen.FabaoThreshold,
            frozen.FabaoEnabled, frozen.FabaoEnhancementLevel);
        member.Resources.JindanMana = Math.Min(member.Resources.JindanMana, frozen.MaxJindanMana);
        member.Resources.FabaoMana = FabaoRules.ClampBalance(member.Resources.FabaoMana,
            frozen.FabaoItemId, frozen.FabaoEnhancementLevel, _catalog);
        member.Loadout.ConsumableTriggers.Clear();
        if (frozen.ConsumableTriggers is { } consumableTriggers)
            foreach (var pair in consumableTriggers)
                member.Loadout.ConsumableTriggers[pair.Key] = pair.Value;
        member.Loadout.LearnedAbilities.Clear();
        member.Loadout.AbilitySlots.Clear();
        // 内功不进施放序列，但个人收益分配仍要读取本轮内功位。
        if (frozen.InternalArt is { } internalArt)
        {
            member.Loadout.AbilitySlots.Add(new(internalArt.AbilityId, internalArt.Level));
            member.Loadout.LearnedAbilities.Add(new AbilityId(internalArt.AbilityId));
        }
        foreach (var skill in frozen.Skills)
        {
            var abilityId = DeterministicCombatEngine.AbilityText(skill.Ability, "id");
            if (abilityId is null) continue;
            member.Loadout.AbilitySlots.Add(new(abilityId, skill.Level));
            member.Loadout.LearnedAbilities.Add(new AbilityId(abilityId));
        }
    }

    /// <summary>
    /// 按冻结台账编译每槽唤醒掩码（TASK-20261112-15）：条件→依赖事实订阅位 + 外部视图兜底 +
    /// 雷击符灵力门槛通道；成员自定义条件与求值路径同源解析，保证订阅位与判定输入一致。
    /// </summary>
    private void BuildWakeMasks()
    {
        _wakeMasks = null;
        _hasCastingRemainingConsumableTrigger = false;
        if (_consumables is null) return;
        var masks = new SlotWakeMask[_consumables.Length];
        _activeSlots = _bossSpec is null && !_normalSpec.Members.Any(m => m.DuelLoadout is not null)
            ? null : new bool[_consumables.Length];
        for (var s = 0; s < _consumables.Length; s++)
        {
            var row = _consumables[s];
            if (_activeSlots is not null)
            {
                _activeSlots[s] = ContainsSlot(_spec.Members[row.MemberIndex], row);
                if (!_activeSlots[s]) continue;
            }
            var mask = SlotWakeMask.None;
            if (_catalog.Items.TryGetValue(new ItemId(row.ItemId), out var item)
                && item.Consumable is { } consumable)
            {
                var triggers = ConsumableTriggerResolver.Resolve(row.ItemId, consumable,
                    _members[row.MemberIndex].Loadout.ConsumableTriggers);
                if (SkillTriggerEvaluator.HasCastingRemainingCondition(triggers))
                    _hasCastingRemainingConsumableTrigger = true;
                mask = TriggerWakePlanner.ResolveMask(triggers, selfInEnemies: false);
                if (consumable.Strike is not null || consumable.ManaCostRatio > 0)
                    mask = mask.Union(new SlotWakeMask { Self = UnitChannel.Mana });
                if (consumable.Strike is { HitpointCostRatio: > 0 })
                    mask = mask.Union(new SlotWakeMask { Self = UnitChannel.Hp });
            }
            // 词表外物品或未注册依赖一律退化为全量订阅；外部视图兜底覆盖钱包脏/面板刷新；全体消耗品均依赖施放者存活态（复活即刻唤醒）。
            masks[s] = mask.Union(new SlotWakeMask { Self = UnitChannel.Alive, Facts = BattleFact.External });
        }
        _wakeMasks = masks;
    }

    /// <summary>冻结配置并以显式钱包执行唯一一次开场判定；首批投影及资产差量必须随初始检查点提交。</summary>
    public static ActionParticipationSessionEngine Create(ActionParticipationSpec spec, GameDataCatalog catalog,
        IReadOnlyList<AssetBalance>? workingWallet = null,
        ConsumableScheduleMode scheduleMode = ConsumableScheduleMode.EventDriven)
    {
        var engine = new ActionParticipationSessionEngine(spec, catalog, scheduleMode);
        engine.PrepareInitialWallet(workingWallet ?? [], tags: null);
        return engine;
    }

    /// <summary>正式开场的首次判定与首批结算在同一所属分片内执行。</summary>
    internal static (ActionParticipationSessionEngine Engine, IReadOnlyList<ActionParticipationMemberSettlement> Settlements)
        StartIn(YuoWorld world, ActionParticipationSpec spec, GameDataCatalog catalog, IReadOnlyList<AssetBalance> wallet)
    {
        var engine = new ActionParticipationSessionEngine(spec, catalog, ConsumableScheduleMode.EventDriven);
        using var tags = new ParticipationSessionTags(world, engine);
        engine.PrepareInitialWallet(wallet, tags);
        return (engine, engine.Advance(engine._advancedAt, ending: false, tags));
    }

    private void PrepareInitialWallet(IReadOnlyList<AssetBalance> wallet, ParticipationSessionTags? tags)
    {
        SetWorkingWallet(wallet);
        EvaluateConsumables(_advancedAt, tags);
        SynchronizeViews();
    }

    internal Guid OwnerId => Canonical.PlayerId.Value;

    /// <summary>替换本批真实可用钱包快照；只同步数据，不访问存储、不推进或触发消耗品。</summary>
    public void SetWorkingWallet(IReadOnlyList<AssetBalance> balances)
    {
        _workingWallet.Clear();
        foreach (var balance in balances)
        {
            var memberIndex = _spec.SelfIndexOf(balance.PlayerId);
            if (memberIndex < 0 || !IsRelevantConsumable(memberIndex, balance.Asset.ItemId)) continue;
            if (!double.IsFinite(balance.Quantity) || balance.Quantity < 0)
                throw new DomainException(DomainErrorCode.InvalidArgument, "会话工作钱包余额无效。");
            _workingWallet.Add((memberIndex, balance.Asset), balance.Quantity);
        }
        _walletDirty = true;
    }

    /// <summary>取走本批真实资产净差量；宿主与检查点及 inbox 同事务提交，成员消费不再重复扣件。</summary>
    public AssetDelta[] TakeAssetDeltas()
    {
        var result = _assetDeltas.Where(pair => Math.Abs(pair.Value) > 1e-12)
            .OrderBy(pair => pair.Key.MemberIndex)
            .ThenBy(pair => pair.Key.Asset.ItemId.Value, StringComparer.Ordinal)
            .ThenBy(pair => pair.Key.Asset.Variant, StringComparer.Ordinal)
            .Select(pair => new AssetDelta(_members[pair.Key.MemberIndex].PlayerId, pair.Key.Asset,
                pair.Value, "simulation")).ToArray();
        _assetDeltas.Clear();
        return result;
    }

    /// <summary>在已推进时刻切为离线，将每个相关资产键不少于一件的全部可用量划入储备，不额外判定。</summary>
    public void SwitchToOffline()
    {
        if (_inventoryMode == ActionParticipationInventoryMode.Offline) return;
        EnsureActiveInventory();
        _inventoryMode = ActionParticipationInventoryMode.Offline;
        _modeSince = ToUnix(_advancedAt);
        _offlineBatchBoundary = _modeSince;
        ReplenishOfflineReserve();
    }

    /// <summary>在已推进时刻切为在线，只退未耗储备，已生效持续效果与冷却时钟保持不变。</summary>
    public void SwitchToOnline()
    {
        if (_inventoryMode == ActionParticipationInventoryMode.Online) return;
        EnsureActiveInventory();
        RefundReserves();
        _inventoryMode = ActionParticipationInventoryMode.Online;
        _modeSince = ToUnix(_advancedAt);
    }

    /// <summary>离线批末仅划入普通钱包新增净量；本段掉落不参与已经完成的判定，只供下一段使用。</summary>
    public void ReplenishOfflineReserve()
    {
        EnsureActiveInventory();
        if (_inventoryMode != ActionParticipationInventoryMode.Offline)
            throw new DomainException(DomainErrorCode.InvariantViolation, "只有离线会话可续入储备。");
        foreach (var pair in _workingWallet)
        {
            if (pair.Value < 1) continue;
            _offlineReserves[pair.Key] = _offlineReserves.GetValueOrDefault(pair.Key) + pair.Value;
            _workingWallet[pair.Key] = 0;
            AddAssetDelta(pair.Key, -pair.Value);
        }
        _walletDirty = true;
        _offlineBatchBoundary = ToUnix(_advancedAt);
    }

    private void EnsureActiveInventory()
    {
        if (_endsAt is not null)
            throw new DomainException(DomainErrorCode.InvariantViolation, "已散场会话不能切换库存来源。");
    }

    private void RefundReserves()
    {
        foreach (var pair in _offlineReserves)
        {
            if (pair.Value <= 0) continue;
            _workingWallet[pair.Key] = _workingWallet.GetValueOrDefault(pair.Key) + pair.Value;
            AddAssetDelta(pair.Key, pair.Value);
        }
        _offlineReserves.Clear();
        _walletDirty = true;
    }

    private void AddAssetDelta((int MemberIndex, AssetKey Asset) key, double quantity)
        => _assetDeltas[key] = _assetDeltas.GetValueOrDefault(key) + quantity;

    private bool IsRelevantConsumable(int memberIndex, ItemId itemId)
    {
        if (!_catalog.Items.TryGetValue(itemId, out var item) || item.Category != ItemDefinition.CategoryConsumable
            || item.Consumable is not { Durable: false } consumable
            || !consumable.UsableInBars.Contains(AutoUseBar.Combat)) return false;
        if (_consumables is null) return false;
        foreach (var slot in _consumables)
            if (slot.MemberIndex == memberIndex && slot.ItemId == itemId.Value) return true;
        return false;
    }

    private void CollectMutation(ActionMutationBatch mutation, int memberIndex)
    {
        var collector = _collectors[memberIndex];
        var playerId = _members[memberIndex].PlayerId;
        collector.Add(mutation, playerId, includeAssets: false);
        var ownerIndex = _spec.Members[memberIndex].IsYuanshen ? memberIndex - 1 : memberIndex;
        foreach (var delta in mutation.ToAssetDeltas(playerId, sortByItem: false))
        {
            if (IsRelevantConsumable(ownerIndex, delta.Asset.ItemId))
            {
                // 已归属的相关奖励直接入普通钱包；离线判定只读储备，不能把新掉落回补到历史。
                var key = (ownerIndex, delta.Asset);
                _workingWallet[key] = _workingWallet.GetValueOrDefault(key) + delta.QuantityDelta;
                AddAssetDelta(key, delta.QuantityDelta);
                _walletDirty = true;
            }
            else collector.Assets[delta.Asset] = collector.Assets.GetValueOrDefault(delta.Asset) + delta.QuantityDelta;
        }
    }

    /// <summary>纯检查点恢复，可供只读边界查询和无世界规则对照；不重放已提交战斗。</summary>
    public static ActionParticipationSessionEngine Restore(ActionParticipationSessionDocument document,
        GameDataCatalog catalog, ConsumableScheduleMode scheduleMode = ConsumableScheduleMode.EventDriven)
        => RestoreCore(document, catalog, scheduleMode, deferTraitReconciliation: false);

    private static ActionParticipationSessionEngine RestoreCore(ActionParticipationSessionDocument document,
        GameDataCatalog catalog, ConsumableScheduleMode scheduleMode, bool deferTraitReconciliation)
    {
        ValidateCheckpoint(document);
        if (!string.Equals(document.GameDataFingerprint, catalog.Fingerprint, StringComparison.Ordinal))
            throw new DomainException(DomainErrorCode.InvariantViolation, "队伍会话配表指纹不一致，必须按最后确定检查点收尾。");
        var engine = new ActionParticipationSessionEngine(document.Spec, catalog, scheduleMode)
        {
            _advancedAt = FromUnix(document.AdvancedAtUnixSeconds),
            _sequence = document.Sequence,
            _endsAt = document.EndsAtUnixSeconds,
            _consumables = document.ConsumableLedger?.ToArray(),
            _inventoryMode = document.InventoryMode,
            _modeSince = document.ModeSinceUnixSeconds,
            _nextConsumableEvaluation = document.NextConsumableEvaluationAtUnixSeconds,
            _offlineBatchBoundary = document.OfflineBatchBoundaryUnixSeconds
        };
        // 检查点恢复的台账在初始化器里注入——唤醒掩码按恢复后的台账与成员定格条件重建。
        engine.BuildWakeMasks();
        if (document.OfflineReserves is { } reserves)
            foreach (var row in reserves)
                engine._offlineReserves.Add((row.MemberIndex, new AssetKey(new ItemId(row.ItemId), row.Variant)), row.Quantity);
        engine.Action.CompletedRepeats = document.CompletedRepeats;
        engine.Action.Expedition = document.Expedition!;
        engine.Action.ProgressSeconds = document.Expedition!.Phase == CombatExpeditionPhase.Combat
            ? 0 : document.Expedition.PhaseElapsedSeconds;
        engine.Canonical.Resources.Hitpoints = document.Expedition!.PlayerHitpoints;
        engine.Canonical.Resources.Manapoints = document.Expedition!.PlayerManapoints;
        for (var i = 0; i < engine._members.Length; i++)
        {
            var resources = engine._members[i].Resources;
            resources.RegenCarrySeconds = document.MemberRegenCarrySeconds[i];
            resources.JindanMana = document.MemberMana[i].JindanMana;
            resources.FabaoMana = document.MemberMana[i].FabaoMana;
        }
        if (document.MemberTiliValues is { Count: > 0 } tiliValues
            && document.MemberTiliUpdatedAtUnixSeconds is { Count: > 0 } tiliTimes
            && tiliValues.Count == engine._members.Length
            && tiliTimes.Count == engine._members.Length)
        {
            for (var i = 0; i < engine._members.Length; i++)
            {
                engine._memberTiliValues[i] = tiliValues[i];
                engine._memberTiliUpdatedAt[i] = tiliTimes[i];
            }
        }
        engine.Canonical.Combat.Skills = document.Skills;
        engine.Canonical.Combat.Buffs = document.Buffs ?? PlayerCombatBuffState.Empty;
        var stats = engine.Canonical.Duel.ReportFor(engine.Action.Id)!.CombatStats;
        foreach (var row in document.CombatStats) stats.Import(row);
        if (document.DuelPlaybacks is null && document.EndsAtUnixSeconds is null && document.Expedition.Phase == CombatExpeditionPhase.Combat)
        {
            engine.SelectRound(document.Expedition);
            engine._battle = CombatActionRules.RestoreCombatBattle(engine.Canonical, engine.Action,
                CombatActionRules.ResolveEncounter(catalog, document.Expedition.EncounterId), catalog,
                deferTraitReconciliation);
            engine._battleSustainedDrainedUntil = engine._battle.ElapsedSeconds;
        }
        foreach (var collector in engine._collectors) collector.Reset();
        engine.SynchronizeViews();
        engine.RestoreDuel(document);
        return engine;
    }

    /// <summary>只用旧检查点安全收尾；不读取当前配表、不初始化或重演战斗。</summary>
    public static ActionParticipationSessionFinalization FinalizeIncompatibleCheckpoint(
        ActionParticipationSessionDocument document)
    {
        ValidateCheckpoint(document);
        if (document.EndsAtUnixSeconds is not null)
            throw new DomainException(DomainErrorCode.InvalidArgument, "已结束会话不能再次安全收尾。");
        var original = document.Expedition!;
        var expedition = original with
        {
            PlayerHitpoints = original.PlayerHitpoints <= 0 ? 1 : original.PlayerHitpoints,
            PlayerRespawnAtSeconds = null,
            PlayerState = original.PlayerState is { } self
                ? self with { Hitpoints = self.Hitpoints <= 0 ? 1 : self.Hitpoints, RespawnAtSeconds = null } : null,
            Allies = original.Allies?.Select(ally => ally with
            {
                State = ally.State with
                { Hitpoints = ally.State.Hitpoints <= 0 ? 1 : ally.State.Hitpoints, RespawnAtSeconds = null }
            }).ToArray()
        };
        var ended = document with { Sequence = checked(document.Sequence + 1), Expedition = expedition,
            DuelPlaybacks = null, DuelElapsedSeconds = 0,
            EndsAtUnixSeconds = document.AdvancedAtUnixSeconds, OfflineReserves = [] };
        var at = FromUnix(document.AdvancedAtUnixSeconds);
        var settlements = new ActionParticipationMemberSettlement[document.Spec.Members.Count];
        for (var i = 0; i < settlements.Length; i++)
        {
            var view = ProjectExpedition(expedition, i, document.Spec.Members[0], document.MemberMana[0], document.Skills, document.Buffs);
            var skills = i == 0 ? document.Skills
                : expedition.Allies!.First(ally => ally.MemberIndex == i).CombatSkills ?? PlayerCombatSkillState.Empty;
            var buffs = i == 0 ? document.Buffs
                : expedition.Allies!.First(ally => ally.MemberIndex == i).CombatBuffs ?? PlayerCombatBuffState.Empty;
            settlements[i] = new(document.Spec.SessionId, ended.Sequence,
                new PlayerId(Guid.Parse(document.Spec.Members[i].PlayerId)), at, at,
                view.PlayerHitpoints, view.PlayerManapoints, document.MemberRegenCarrySeconds[i], skills, buffs, view,
                view.Phase == CombatExpeditionPhase.Combat ? 0 : view.PhaseElapsedSeconds,
                document.CompletedRepeats, [], [], [], ProjectStats(document.CombatStats, i),
                EndsAtUnixSeconds: document.AdvancedAtUnixSeconds,
                StagedItems: document.DuelStaged?[i],
                ConsumableSlots: document.ConsumableLedger?.Where(row => row.MemberIndex == i).ToArray(),
                JindanMana: document.MemberMana[i].JindanMana, FabaoMana: document.MemberMana[i].FabaoMana);
        }
        return new(ended, ByOwner(document.Spec, settlements), RefundOfflineReserves(document));
    }

    /// <summary>不兼容收尾只退真实离线储备，在线普通钱包从未托管，不能凭槽时钟退款。</summary>
    private static AssetDelta[] RefundOfflineReserves(ActionParticipationSessionDocument document)
        => document.OfflineReserves?.Where(row => row.Quantity > 0).Select(row => new AssetDelta(
            new PlayerId(Guid.Parse(document.Spec.Members[row.MemberIndex].PlayerId)),
            new AssetKey(new ItemId(row.ItemId), row.Variant), row.Quantity, "simulation")).ToArray() ?? [];

    private static bool ContainsSlot(ActionParticipantSnapshot? member, SessionConsumableSlot row)
        => member?.ConsumableSlots?.Any(slot => slot.Group == row.Group
            && slot.SlotIndex == row.SlotIndex && slot.ItemId == row.ItemId) == true;

    private static void ValidateCheckpoint(ActionParticipationSessionDocument document)
    {
        if (!document.Spec.IsValid || string.IsNullOrWhiteSpace(document.GameDataFingerprint)
            || !ValidDuelCheckpoint(document)
            || !double.IsFinite(document.AdvancedAtUnixSeconds)
            || document.AdvancedAtUnixSeconds < document.Spec.StartedAtUnixSeconds || document.Sequence < 0
            || document.Expedition is not { IsValid: true, SelfIndex: 0 } || !document.Skills.IsValid
            || (document.Buffs is not null && !document.Buffs.IsValid)
            || (document.ConsumableLedger is { } ledger && (ledger.Any(row =>
                    !row.IsValid || row.MemberIndex >= document.Spec.Members.Count
                    || !ContainsSlot(document.Spec.Members[row.MemberIndex], row)
                        && !ContainsSlot(document.Spec.Members[row.MemberIndex].BossLoadout, row)
                        && !ContainsSlot(document.Spec.Members[row.MemberIndex].DuelLoadout, row))
                || ledger.Select(row => (row.MemberIndex, row.Group, row.SlotIndex, row.ItemId)).Distinct().Count() != ledger.Count))
            || !Enum.IsDefined(document.InventoryMode)
            || !double.IsFinite(document.ModeSinceUnixSeconds)
            || document.ModeSinceUnixSeconds < document.Spec.StartedAtUnixSeconds
            || document.ModeSinceUnixSeconds > document.AdvancedAtUnixSeconds
            || !double.IsFinite(document.NextConsumableEvaluationAtUnixSeconds)
            || document.NextConsumableEvaluationAtUnixSeconds <= document.AdvancedAtUnixSeconds
            || !double.IsFinite(document.OfflineBatchBoundaryUnixSeconds)
            || document.OfflineBatchBoundaryUnixSeconds < document.Spec.StartedAtUnixSeconds
            || document.OfflineBatchBoundaryUnixSeconds > document.AdvancedAtUnixSeconds
            || (document.OfflineReserves is { } reserves && (reserves.Any(row => !row.IsValid
                    || row.MemberIndex >= document.Spec.Members.Count)
                || reserves.Select(row => (row.MemberIndex, row.ItemId, row.Variant)).Distinct().Count() != reserves.Count
                || (document.InventoryMode == ActionParticipationInventoryMode.Online && reserves.Any(row => row.Quantity > 0))))
            || document.MemberRegenCarrySeconds is null || document.MemberRegenCarrySeconds.Count != document.Spec.Members.Count
            || document.MemberRegenCarrySeconds.Any(value => !double.IsFinite(value) || value < 0 || value >= 5)
            || document.MemberMana is null || document.MemberMana.Count != document.Spec.Members.Count
            || document.MemberMana.Any(value => !double.IsFinite(value.JindanMana) || value.JindanMana < 0
                || !double.IsFinite(value.FabaoMana) || value.FabaoMana < 0)
            || !double.IsFinite(document.CompletedRepeats) || document.CompletedRepeats < 0
            || document.CombatStats is null
            || (document.Expedition.Allies?.Count ?? 0) != document.Spec.Members.Count - 1
            || (document.Expedition.Allies is { } allies && allies.Any(ally =>
                ally.MemberIndex >= document.Spec.Members.Count
                || (ally.CombatSkills is not null && !ally.CombatSkills.IsValid)))
            || (document.EndsAtUnixSeconds is { } end && (!double.IsFinite(end) || end != document.AdvancedAtUnixSeconds)))
            throw new DomainException(DomainErrorCode.InvalidArgument, "队伍会话检查点无效。");
    }

    /// <summary>将唯一会话推进到墙钟目标，返回本次各成员的个人增量投影。</summary>
    public IReadOnlyList<ActionParticipationMemberSettlement> AdvanceTo(DateTimeOffset target)
        => Advance(target, ending: false, tags: null);

    /// <summary>无世界对照的散场门面；正式散场经所属分片执行。</summary>
    public IReadOnlyList<ActionParticipationMemberSettlement> EndAt(DateTimeOffset at)
        => Advance(at, ending: true, tags: null);

    /// <summary>在所属分片的 <see cref="YuoWorld"/> 内挂载临时会话实体并推进到目标时刻。</summary>
    internal IReadOnlyList<ActionParticipationMemberSettlement> AdvanceIn(YuoWorld world, DateTimeOffset target, bool ending)
    {
        using var tags = new ParticipationSessionTags(world, this);
        return Advance(target, ending, tags);
    }

    /// <summary>在所属分片内从检查点恢复会话、注入工作钱包、对账战内特质监听并推进到目标时刻。</summary>
    internal static (ActionParticipationSessionEngine Engine, IReadOnlyList<ActionParticipationMemberSettlement> Settlements)
        RestoreAndAdvanceIn(YuoWorld world, ActionParticipationSessionDocument document, GameDataCatalog catalog,
            IReadOnlyList<AssetBalance> wallet, DateTimeOffset target, bool ending)
    {
        var engine = RestoreCore(document, catalog, ConsumableScheduleMode.EventDriven, deferTraitReconciliation: true);
        engine.SetWorkingWallet(wallet);
        using var tags = new ParticipationSessionTags(world, engine);
        return (engine, engine.Advance(target, ending, tags, reconcileRestoredBattle: true));
    }

    private IReadOnlyList<ActionParticipationMemberSettlement> Advance(DateTimeOffset target, bool ending,
        ParticipationSessionTags? tags, bool reconcileRestoredBattle = false)
    {
        target = FromUnix(ToUnix(target.ToUniversalTime()));
        if (target < _advancedAt || _endsAt is not null)
            throw new DomainException(DomainErrorCode.InvalidArgument, "会话目标时间倒退或已经结束。");
        // 恢复不重做开场；在读取活动阵容和第一个自然边界前对账，包括零时长散场。
        if (reconcileRestoredBattle && _battle is { } restored)
            tags!.Bind(restored).State.ReconcileAttachedTraitListeners();
        // 回复周期与自动使用周期独立持久化；外部请求拆分不得额外制造消耗品判定。
        var from = _advancedAt;
        // 未撮合直接沿用本次推进的普通战斗，不重掷遭遇，也不在后续战斗帧重复发起。
        _duelSeekReady = false;
        var stagedVersions = _spec.PvpEnabled ? _members.Select(m => m.Duel.StagedItems.Version).ToArray() : null;
        var cappedTarget = target > from.Add(PlayerLifecycleRules.MaxOfflineIdleLimit)
            ? from.Add(PlayerLifecycleRules.MaxOfflineIdleLimit) : target;
        var cursor = from;
        if (Action.Expedition?.Duel is not null)
        {
            var budget = (cappedTarget - from).TotalSeconds;
            var left = tags is null ? AdvanceDuel(from, cappedTarget, budget)
                : tags.Prepare(new(from, cappedTarget, budget));
            cursor = cappedTarget.AddSecondsExact(-left);
            if (ending && Action.Expedition?.Duel is not null)
            {
                foreach (var member in _members)
                {
                    var action = member.Actions[0];
                    var duel = action.Expedition!.Duel!;
                    action.Expedition = action.Expedition with { Duel = duel with
                        { Resolved = true, ViewerOutcome = CombatOutcome.EnemyWon, Forfeited = true } };
                }
                if (tags is null) AdvanceDuel(cursor, cursor, 0);
                else tags.Prepare(new(cursor, cursor, 0));
            }
            SettleDuelStaged(cursor);
        }
        while (cursor < cappedTarget)
        {
            var cursorUnix = ToUnix(cursor);
            var untilRegen = NextResourceBoundary();
            // DateTimeOffset 只有 100ns 精度；回复步长按 AwayFromZero 向最近 tick 贴齐，
            // 消耗品唤醒边界推进至首个 ToUnix(candidate) >= wakeUnix 的整毫秒刻度，消除非线性冷却尾差引发的微步空转。
            var regenTicks = Math.Max(1L, checked((long)Math.Round(untilRegen * TimeSpan.TicksPerSecond, MidpointRounding.AwayFromZero)));
            var wakeTicks = TicksUntilUnixBoundary(cursor, cursorUnix, ConsumableWakeUnix(cursorUnix));
            var ticks = Math.Min((cappedTarget - cursor).Ticks, Math.Min(regenTicks, wakeTicks));
            var windowEnd = cursor.AddTicks(ticks);
            var remaining = (windowEnd - cursor).TotalSeconds;
            var transitions = 0;
            while (remaining > 1e-9 && _naturalEndReason is null)
            {
                if (++transitions > SimulationEngine.MaxTransitionsPerAdvance)
                    throw new DomainException(DomainErrorCode.InvariantViolation, "队伍会话超过单窗口转换上限。");
                if (Action.Expedition!.Phase == CombatExpeditionPhase.Combat)
                    remaining = AdvanceBattle(cursor, windowEnd, remaining, tags);
                else
                    remaining = tags is null
                        ? AdvancePreparationCore(cursor, windowEnd, remaining, tags: null)
                        : tags.Prepare(new(cursor, windowEnd, remaining));
            }
            if (_naturalEndReason is not null)
            {
                var stoppedAt = windowEnd.AddSecondsExact(-Math.Max(0, remaining));
                if (stoppedAt < cursor) stoppedAt = cursor;
                cursor = stoppedAt;
                _advancedAt = cursor;
                FlushBattle();
                SynchronizeViews();
                ending = true;
                target = cursor;
                break;
            }
            cursor = windowEnd;
            _advancedAt = cursor;
            SettleDuelStaged(cursor);
            if (_scheduleMode == ConsumableScheduleMode.PeriodicTick)
            {
                if (ToUnix(cursor) >= _nextConsumableEvaluation - 1e-9)
                {
                    _nextConsumableEvaluation += 5;
                    EvaluateConsumables(cursor, tags);
                }
            }
            // 事件驱动：窗口恰停在冷却/持续到期唤醒边界时同刻复查，战外由 EvaluateConsumables 内部闸回。
            else if (PendingConsumableWake(ToUnix(cursor)))
            {
                _sustainedDepletedThisWindow = false;
                EvaluateConsumableCascade(cursor, tags);
            }
            // 窗口末即时打击符箓清空本波末敌时，同刻执行零预算波次收尾与秘境终局裁决，防止残留非 Running 的 _battle 引发 0ms 空转或漏判通关。
            if (_battle is { Outcome: not CombatOutcome.Running } && Action.Expedition?.Phase == CombatExpeditionPhase.Combat)
            {
                AdvanceBattle(cursor, cursor, 0, tags);
                if (_naturalEndReason is not null)
                {
                    FlushBattle();
                    SynchronizeViews();
                    ending = true;
                    target = cursor;
                    break;
                }
            }
            FlushBattle();
            SynchronizeViews();
        }
        _advancedAt = target;
        SettleDuelStaged(target);
        if (_inventoryMode == ActionParticipationInventoryMode.Offline) _offlineBatchBoundary = ToUnix(target);
        if (_scheduleMode == ConsumableScheduleMode.PeriodicTick)
            while (_nextConsumableEvaluation <= ToUnix(target)) _nextConsumableEvaluation += 5;
        else
            // 事件驱动不消费该字段；保持检查点合法占位（校验要求有限且晚于已推进时刻）。
            _nextConsumableEvaluation = Math.Max(_nextConsumableEvaluation, ToUnix(target) + 5);
        if (target > cappedTarget)
            foreach (var collector in _collectors)
                collector.Events.Add(new(target, "offline.capped", "离线补算达到 48 小时上限，超出部分未累积收益。"));
        FlushBattle();
        SynchronizeViews();
        if (ending)
        {
            if (tags is null) FinishCore(target);
            else tags.Finish(target);
        }
        _sequence = checked(_sequence + 1);
        var canonicalStats = StatsDocuments(Canonical.Duel.ReportFor(Action.Id)!.CombatStats);
        var results = new ActionParticipationMemberSettlement[_members.Length];
        for (var i = 0; i < results.Length; i++)
        {
            var member = _members[i];
            var collector = _collectors[i];
            var action = member.Actions[0];
            var expedition = action.Expedition!;
            if (ending)
                expedition = expedition with { PlayerHitpoints = member.Resources.Hitpoints };
            results[i] = new(_spec.SessionId, _sequence, member.PlayerId, from, target,
                member.Resources.Hitpoints, member.Resources.Manapoints, member.Resources.RegenCarrySeconds, member.Combat.Skills,
                member.Combat.Buffs,
                expedition, action.ProgressSeconds, action.CompletedRepeats, collector.Stats.ToArray(),
                collector.Assets.Select(pair => new AssetDelta(member.PlayerId, pair.Key, pair.Value, "simulation")).ToArray(),
                collector.Events.View.ToArray(), ProjectStats(canonicalStats, i), collector.Events.Dropped, _endsAt,
                stagedVersions is not null && (_sequence == 1 || member.Duel.StagedItems.Version != stagedVersions[i])
                    ? member.Duel.StagedItems.ToArray() : null,
                _consumables?.Where(row => row.MemberIndex == i).ToArray(),
                _spec.DungeonId is not null ? _memberTiliValues[i] : null,
                _spec.DungeonId is not null ? _memberTiliUpdatedAt[i] : null,
                DuelCooldownUntil: collector.DuelCooldownUntil, DuelRecord: collector.DuelRecord,
                JindanMana: member.Resources.JindanMana, FabaoMana: member.Resources.FabaoMana);
            collector.Reset();
        }
        return ByOwner(_spec, results);
    }

    /// <summary>按单位分配后才合并。每位主人每序号仅有一个收件箱，场次和胜负不重复计数。</summary>
    private static ActionParticipationMemberSettlement[] ByOwner(ActionParticipationSpec spec,
        ActionParticipationMemberSettlement[] units)
    {
        if (!spec.Members.Any(m => m.IsYuanshen)) return units;
        var owners = new List<ActionParticipationMemberSettlement>(units.Length);
        for (var i = 0; i < units.Length; i++)
        {
            var owner = units[i];
            if (spec.HasYuanshen(i))
            {
                var spirit = units[++i];
                var frozen = spec.Members[i];
                var panel = spirit.Expedition?.Duel is null ? frozen.Stats : (frozen.DuelLoadout ?? frozen).Stats;
                var gains = spirit.Stats.Select(row => row with { Delta = row.Delta with
                {
                    Cycles = 0, Encounters = 0, NormalKills = 0, EliteKills = 0, BossKills = 0,
                    DuelWins = 0, DuelLosses = 0
                } });
                var events = owner.Events.Concat(spirit.Events.Where(e => e.ItemDeltas is { Count: > 0 })
                    .Select(e => e with { Message = "元神：" + e.Message })).OrderBy(e => e.At).ToArray();
                owner = owner with
                {
                    Stats = owner.Stats.Concat(gains).OrderBy(row => row.AtUnixSeconds).ToArray(),
                    Events = events.TakeLast(512).ToArray(),
                    DroppedEventCount = owner.DroppedEventCount + Math.Max(0, events.Length - 512),
                    AssetDeltas = [.. owner.AssetDeltas, .. spirit.AssetDeltas],
                    Yuanshen = new PlayerCombatStateDocument(spirit.Hitpoints, Math.Max(spirit.Hitpoints, panel.MaxHitpoints),
                        spirit.Manapoints, Math.Max(spirit.Manapoints, panel.MaxManapoints), panel.AttackPower, panel.Defense,
                        spirit.RegenCarrySeconds, spirit.JindanMana, spirit.FabaoMana)
                    { Skills = spirit.Skills, Buffs = AttackConversionRules.WithoutConversion(spirit.Buffs) }
                };
            }
            owners.Add(owner);
        }
        return owners.ToArray();
    }

    /// <summary>结束时仅退款和恢复倒地成员，不重做战斗或额外推进时间。</summary>
    internal void FinishCore(DateTimeOffset target)
    {
        _endsAt = ToUnix(target);
        RefundReserves();
        foreach (var member in _members)
            if (member.Resources.Hitpoints <= 0) member.Resources.Hitpoints = 1;
        if (_battle is not null)
        {
            foreach (var unit in _battle.PlayerAllies.Take(_battle.MemberCount))
                if (!unit.IsAlive)
                {
                    unit.Hitpoints = 1;
                    unit.RespawnAtSeconds = double.PositiveInfinity;
                }
            FlushBattle();
            _battle = null;
            SelectRound(null);
        }
        else
        {
            var expedition = Action.Expedition!;
            Action.Expedition = expedition with
            {
                PlayerHitpoints = Canonical.Resources.Hitpoints,
                PlayerRespawnAtSeconds = null,
                Allies = expedition.Allies?.Select(ally => ally.State.Hitpoints > 0 ? ally : ally with
                { State = ally.State with { Hitpoints = 1, RespawnAtSeconds = null } }).ToArray()
            };
        }
        Canonical.Combat.Buffs = PlayerCombatBuffState.Empty;
        Canonical.MarkDirty(PlayerSectionKind.Combat);
        foreach (var member in _members)
        {
            member.Combat.Buffs = PlayerCombatBuffState.Empty;
            member.MarkDirty(PlayerSectionKind.Combat);
        }
        if (Action.Expedition is { } finishedExpedition)
        {
            Action.Expedition = finishedExpedition with
            {
                Allies = finishedExpedition.Allies?.Select(ally => ally with { CombatBuffs = PlayerCombatBuffState.Empty }).ToArray()
            };
        }
        SynchronizeViews();
    }

    private void ResetConsumableCooldowns()
    {
        if (_consumables is null) return;
        for (var i = 0; i < _consumables.Length; i++)
            if (_consumables[i].CooldownUntilUnixSeconds != 0)
                _consumables[i] = _consumables[i] with { CooldownUntilUnixSeconds = 0 };
    }

    /// <summary>推进搜寻/复活准备相位、裁决秘境第 1 波开场体力，并在入战边界装配共享战斗。</summary>
    internal double AdvancePreparationCore(DateTimeOffset from, DateTimeOffset target, double remaining,
        ParticipationSessionTags? tags)
    {
        if (Action.Expedition?.Duel is not null) return AdvanceDuel(from, target, remaining);
        var mutation = new ActionMutationBatch();
        // 搜寻/复活时间必须在入场前折算资源；技能冷却由 AdvanceCombatPreparation 在实际非战步长上同步推进。
        var expedition = Action.Expedition!;
        var preparationSeconds = Math.Min(remaining,
            Math.Max(0, expedition.PhaseDurationSeconds - expedition.PhaseElapsedSeconds));
        // 秘境组队每把第 1 波即将开打时，原子检验并实扣全部非助战付费成员体力；任一不足则平滑停止连刷。
        if (_spec.DungeonId is { } dungeonId
            && expedition.Phase is CombatExpeditionPhase.InitialSearch or CombatExpeditionPhase.Search
            && expedition.WaveNumber == 1
            && !expedition.DungeonEnergyCharged
            && expedition.PhaseElapsedSeconds + remaining + 1e-9 >= expedition.PhaseDurationSeconds)
        {
            var entryAt = from.AddSecondsExact((target - from).TotalSeconds - (remaining - preparationSeconds));
            if (!TryChargeDungeonStartEnergy(dungeonId, entryAt))
            {
                AdvancePreparationResources(preparationSeconds, entryAt);
                SynchronizeViews();
                return Math.Max(0, remaining - preparationSeconds);
            }
            Action.Expedition = Action.Expedition! with { DungeonEnergyCharged = true };
        }
        var wasRespawning = expedition.Phase == CombatExpeditionPhase.Respawning;
        var prepEndAt = from.AddSecondsExact((target - from).TotalSeconds - (remaining - preparationSeconds));
        AdvancePreparationResources(preparationSeconds, prepEndAt);
        if (!wasRespawning && expedition.PhaseElapsedSeconds + preparationSeconds + 1e-9 >= expedition.PhaseDurationSeconds)
            SelectRound(expedition);
        var chargesBeforeEntry = Canonical.Duel.EncounterCharges;
        var step = CombatActionRules.AdvanceCombatPreparation(Canonical, Action,
            _catalog.Actions.Get(_spec.ActionId), _catalog, null, from, target, remaining, mutation,
            participation: tags, session: this);
        if (wasRespawning && Action.Expedition?.Phase != CombatExpeditionPhase.Respawning)
            ResetConsumableCooldowns();
        for (var i = 0; i < _collectors.Length; i++)
        {
            if (i == 0) CollectMutation(mutation, i);
            else
            {
                foreach (var entry in mutation.Events)
                    if (entry.Code is not ("combat.lost" or "combat.downed")) _collectors[i].Events.Add(entry);
                _collectors[i].Events.Fold(mutation.DroppedEventCount);
                if (step.Battle is { } entered && !entered.PlayerAllies[i].IsAlive)
                {
                    var names = string.Join("、", entered.Enemies.Select(enemy => _catalog.CombatMonsters[enemy.DefinitionId!].Name));
                    _collectors[i].Events.Add(new(from.AddSecondsExact((target - from).TotalSeconds - step.RemainingSeconds),
                        "combat.downed", $"你以倒地状态随队迎战：{names}。", _spec.ActionId));
                }
            }
            if (i > 0 && step.Battle is not null)
                _members[i].RecordStats(_members[i].Actions[0].Id,
                    ToUnix(from.AddSecondsExact((target - from).TotalSeconds - step.RemainingSeconds)),
                    new PlayerStatsDelta { Encounters = 1 });
        }
        _battle = step.Battle;
        if (_battle is { } enteredBattle)
        {
            _duelSeekReady = _spec.PvpEnabled && _inventoryMode == ActionParticipationInventoryMode.Online
                && chargesBeforeEntry > 0 && Canonical.Duel.CooldownUntilUnixSeconds <= ToUnix(prepEndAt);
            _battleSustainedDrainedUntil = enteredBattle.ElapsedSeconds;
            Canonical.Resources.Hitpoints = enteredBattle.Player.Hitpoints;
            Canonical.Resources.Manapoints = enteredBattle.Player.Manapoints;
            Canonical.Combat.Skills = PlayerCombatSkillState.FromCombatant(enteredBattle.Player, enteredBattle.ElapsedSeconds);
            Canonical.Combat.Buffs = PlayerCombatBuffState.FromCombatant(enteredBattle.Player, enteredBattle.ElapsedSeconds);
            // 入场是既有合法充能边界；恰逢周期边界时只判定一次。
            var entryAt = from.AddSecondsExact((target - from).TotalSeconds - step.RemainingSeconds);
            if (_scheduleMode == ConsumableScheduleMode.PeriodicTick
                && ToUnix(entryAt) >= _nextConsumableEvaluation - 1e-9) _nextConsumableEvaluation += 5;
            EvaluateConsumableCascade(entryAt, tags);
            OverlaySessionSustained();
        }
        SynchronizeViews();
        return step.RemainingSeconds;
    }

    /// <summary>
    /// 消耗品按独立模拟游标逐槽判定，战内用真实单位，战外用冻结面板与成员资源池。
    /// 在线扣本批工作钱包并输出真实差量；离线仅扣检查点储备，缺货只跳过使用。
    /// 事件驱动模式下战外相位整体不判定：搜寻、赶路、复活等待期间血蓝只经自然
    /// 回复变化，消耗品一律推迟到战斗自然边界落地后复查。返回本次激活槽数。
    /// </summary>
    private int EvaluateConsumables(DateTimeOffset at, ParticipationSessionTags? tags, CombatFactDelta? wakeDelta = null)
        => tags is null ? EvaluateConsumablesCore(at, wakeDelta) : tags.Consume(new(at, wakeDelta));

    /// <summary>逐槽执行组队消耗品判定核心逻辑（含订阅掩码门控与即时/持续分流），返回实际激活槽数。</summary>
    internal int EvaluateConsumablesCore(DateTimeOffset at, CombatFactDelta? wakeDelta)
    {
        ConsumableEvaluationCount++;
        Domain.Common.RuntimeInstrumentation.Count("consumable.eval_calls");
        if (_consumables is null) return 0;
        if (_scheduleMode == ConsumableScheduleMode.EventDriven && _battle is null) return 0;
        var activated = 0;
        var now = ToUnix(at);
        if (_battle is not null)
        {
            var pendingBattleSeconds = Math.Max(0, _battle.ElapsedSeconds - _battleSustainedDrainedUntil);
            if (pendingBattleSeconds > 0)
            {
                DrainSessionSustainedSlots(pendingBattleSeconds, at, wallClockOnly: false);
                _battleSustainedDrainedUntil = _battle.ElapsedSeconds;
            }
        }
        if (_battle is { Outcome: CombatOutcome.Running }
            && (wakeDelta is null || (wakeDelta.Value.AllyUnion & UnitChannel.Alive) != 0)
            && HasActiveSustainedConsumable())
        {
            OverlaySessionSustained();
        }
        for (var s = 0; s < _consumables.Length; s++)
        {
            var row = _consumables[s];
            if (_activeSlots?[s] == false) continue;
            // 订阅索引门控：边界增量未翻转本槽订阅事实时整槽跳过（掩码含外部视图兜底位）。
            if (wakeDelta is { } wd && _wakeMasks is { } masks && s < masks.Length
                && !masks[s].WakesOn(wd, row.MemberIndex)) continue;
            var itemId = new ItemId(row.ItemId);
            if (!_catalog.Items.TryGetValue(itemId, out var item)
                || item.Category != ItemDefinition.CategoryConsumable
                || item.Consumable is not { } consumable || consumable.Durable
                || !consumable.UsableInBars.Contains(AutoUseBar.Combat)) continue;
            if (consumable is { IsContinuous: true, DurationSeconds: > 0 })
            {
                if (EvaluateSustained(s, row, item, consumable, at, now)) activated++;
            }
            else if (EvaluateInstant(s, row, item, consumable, at, now)) activated++;
        }
        _sustainedDepletedThisWindow = false;
        return activated;
    }

    /// <summary>持续消耗品无冷却；已生效周期不受库存变化影响，合法边界有余额才再充能。</summary>
    private bool EvaluateSustained(int index, SessionConsumableSlot row, ItemDefinition item,
        ConsumableDefinition consumable, DateTimeOffset at, double now)
    {
        if (_battle is not null && _battle.PlayerAllies[row.MemberIndex].IsTimeFrozen) return false;
        if (_battle is not { Outcome: CombatOutcome.Running } || row.SustainedRemainingSeconds > 1e-7
            || AvailableQuantity(row.MemberIndex, row.ItemId) < 1) return false;
        var caster = _battle.PlayerAllies[row.MemberIndex];
        // 倒地成员不再充能新周期（与单人 Hitpoints<=0 跳过同口径）；已生效周期按对应时钟照常耗竭。
        if (!caster.IsAlive) return false;
        // 小组会话同样按物品 ID 读取该成员的自定义条件（组队冻结槽只冻结槽配置与时钟，不冻结条件本体）。
        var triggerList = ConsumableTriggerResolver.Resolve(item.Id.Value, consumable,
            _members[row.MemberIndex].Loadout.ConsumableTriggers);
        if (triggerList.Count > 0)
        {
            Domain.Common.RuntimeInstrumentation.Count("consumable.trigger_evals");
            if (!SkillTriggerEvaluator.MatchesAll(triggerList, caster, HighestThreatAlive(_battle.Enemies),
                    _battle.PlayerAllies, _battle.Enemies, _battle?.ElapsedSeconds ?? 0)) return false;
        }
        _consumables![index] = _consumables![index] with {
            SustainedRemainingSeconds = consumable.DurationSeconds,
            ConsumableEffectPoints = caster.Stats.ConsumableEffectPoints,
            CooldownUntilUnixSeconds = 0 };
        OverlaySessionSustained();
        SpendConsumable(index, caster.Stats, item, at, now,
            $"自动使用 {item.Name}，可生效 {consumable.DurationSeconds:0.######} 秒。");
        return true;
    }

    /// <summary>即时消耗品就地恢复、增益或打击；无有效目标或余额不足不占冷却。</summary>
    private bool EvaluateInstant(int index, SessionConsumableSlot row, ItemDefinition item,
        ConsumableDefinition consumable, DateTimeOffset at, double now)
    {
        if (row.CooldownUntilUnixSeconds > now
            || AvailableQuantity(row.MemberIndex, row.ItemId) < 1) return false;
        if (!_catalog.RawItems.TryGetValue(item.Id.Value, out var rawItem)
            || !rawItem.TryGetProperty("consumable", out var raw)) return false;
        var hp = Read(raw, "hitpointRestore");
        var hpRegenRatio = Read(raw, "hitpointRestoreRegenRatio");
        var mp = Read(raw, "manapointRestore");
        var shieldMaxHpRatio = Read(raw, "shieldMaxHpRatio");
        var hasCleanse = consumable.CleanseAllDebuffs || consumable.CleanseDebuffCount > 0;
        var hasBuffs = raw.TryGetProperty("buffs", out var buffs) && buffs.ValueKind == JsonValueKind.Array;
        var hasWallClockBuff = false;
        var hasCombatClockBuff = false;
        if (hasBuffs)
        {
            foreach (var buff in buffs.EnumerateArray())
            {
                if (buff.ValueKind != JsonValueKind.Object) continue;
                var parsedEffects = BuffEffectParser.Parse(buff, 1.0);
                if (BuffEffectRegistry.ResolveClockScope(buff, parsedEffects) == BuffClockScope.WallClock)
                    hasWallClockBuff = true;
                else
                    hasCombatClockBuff = true;
            }
        }
        var strike = consumable.Strike;
        if (!hasBuffs && hp == 0 && hpRegenRatio == 0 && mp == 0 && shieldMaxHpRatio == 0 && !hasCleanse && strike is null) return false;
        var memberIndex = row.MemberIndex;
        // 施放方与敌方上下文：战斗相位取 canonical 单位；非战斗相位以冻结面板+成员资源装配（无敌方目标）。
        // 求值单位只是只读替身，不能进入回血/Buff/打击的写路径——那些只认战内真单位或成员资源池。
        CombatantState? caster = _battle?.PlayerAllies[memberIndex];
        if ((shieldMaxHpRatio > 0 || hasCleanse || hasCombatClockBuff) && !hasWallClockBuff && hp == 0 && hpRegenRatio == 0 && mp == 0 && strike is null
            && _battle is not { Outcome: CombatOutcome.Running })
            return false;
        // 倒地或时间冻结单位不吃药、不打符，现有持续周期按单位冻结时钟顺延。
        if (caster is not null ? (!caster.IsAlive || caster.IsTimeFrozen) : _members[memberIndex].Resources.Hitpoints <= 0) return false;
        CombatantState? target = _battle is { } battle ? HighestThreatAlive(battle.Enemies) : null;
        var triggerList = ConsumableTriggerResolver.Resolve(item.Id.Value, consumable,
            _members[memberIndex].Loadout.ConsumableTriggers);
        if (triggerList.Count > 0)
        {
            var evalCaster = caster ?? BuildSessionEvalCaster(memberIndex);
            var allies = _battle?.PlayerAllies ?? (IReadOnlyList<CombatantState>)[evalCaster];
            var enemies = _battle?.Enemies ?? (IReadOnlyList<CombatantState>)[];
            Domain.Common.RuntimeInstrumentation.Count("consumable.trigger_evals");
            if (!SkillTriggerEvaluator.MatchesAll(triggerList, evalCaster, target, allies, enemies, _battle?.ElapsedSeconds ?? 0,
                    castingVisible: _battle is { Outcome: CombatOutcome.Running })) return false;
        }
        if (consumable.CooldownSeconds <= 0)
            throw new DomainException(DomainErrorCode.InvalidArgument, "自动即时消耗品必须配置正冷却。");
        var effectiveCasterStats = caster?.EffectiveStats ?? _spec.Members[memberIndex].Stats;
        var baseCasterStats = caster?.Stats ?? _spec.Members[memberIndex].Stats;
        var cooldown = DeterministicCombatEngine.ResolveConsumableCooldownSeconds(item, consumable,
            baseCasterStats.Traits, baseCasterStats.TraitLevels, baseCasterStats.ConsumableCooldownReductionPoints);
        if (strike is { } s)
        {
            if (caster is null || _battle is null) return false;
            var manaCost = DeterministicCombatEngine.ResolveConsumableManaCost(item, s.ManaCostRatio, caster.Stats);
            if (caster.Manapoints < manaCost - 1e-9) return false;
            var hpCost = DeterministicCombatEngine.ResolveConsumableHitpointCost(s.HitpointCostRatio, caster.Hitpoints);
            if (caster.Hitpoints < hpCost - 1e-9) return false;
            var isAoE = string.Equals(s.TargetType, "allEnemies", StringComparison.Ordinal);
            if (isAoE)
            {
                if (!_battle.Enemies.Any(static e => e.IsAlive)) return false;
            }
            else if (target is null || !target.IsAlive)
            {
                return false;
            }
            var hpSpent = CombatItemTags.PayTalisman(_battle, caster, null, hpCost, manaCost);
            if (hpSpent > 0)
                CombatFormationReactions.OnUnitHpLost(_battle, caster, hpSpent, _battle.ElapsedSeconds, allowXuejiAccumulate: true);
            if (hpCost > 0) effectiveCasterStats = caster.EffectiveStats;
            var hasDirectDamage = s.ManaDamageRatio > 0 || s.HitpointDamageRatio > 0 || s.SpellAttackRatio > 0
                || s.PhysicalAttackRatio > 0 || s.FlatDamage > 0;
            var ranhunStacks = DeterministicCombatEngine.ResolveConsumableRanhunStacks(item, s, effectiveCasterStats);
            var strikeElement = FabaoCombat.ResolveElement(caster, s.Element);
            var rawPower = hasDirectDamage
                ? DeterministicCombatEngine.ResolveConsumableStrikePower(item, s, effectiveCasterStats)
                : 0;
            var strikeStats = effectiveCasterStats with
            {
                AttackPower = rawPower,
                DamageKind = s.DamageKind,
                Element = strikeElement,
                TotalDamageBonusPoints = caster.Stats.TotalDamageBonusPoints + caster.BuffTotal(BuffEffectChannel.DamageBonusPoints)
            };
            var totalDamage = 0d;
            var anyHit = false;
            var anyCrit = false;
            var allySide = CombatActSystem.AllySide(memberIndex);
            var rollBase = caster.AttackCount + _battle.Sequence;
            for (var eIdx = 0; eIdx < _battle.Enemies.Count; eIdx++)
            {
                var foe = _battle.Enemies[eIdx];
                if (!foe.IsAlive) continue;
                if (!isAoE && !ReferenceEquals(foe, target)) continue;
                var strikeHit = true;
                if (hasDirectDamage)
                {
                    strikeHit = DeterministicCombatEngine.RollTalismanHit(_battle.Seed, allySide, rollBase + eIdx, caster, foe);
                    if (strikeHit)
                    {
                        anyHit = true;
                        var isCrit = DeterministicCombatEngine.RollTalismanCrit(_battle.Seed, allySide, rollBase + eIdx, caster, foe);
                        if (isCrit) anyCrit = true;
                        var isTalisman = string.Equals(item.DisplaySubCategory, Domain.GameData.TechniqueCatalog.Talisman, StringComparison.Ordinal);
                        var dmg = DeterministicCombatEngine.ResolveStrikeDamage(strikeStats, foe, out var incomingKind, isCrit, isTalisman);
                        var settled = CombatItemTags.LandTalisman(_battle, caster, foe, dmg);
                        dmg = settled.Damage;
                        totalDamage += dmg;
                        CombatTraitReactions.ApplyRanhun(caster, foe, strikeElement, settled.Actual, _battle.ElapsedSeconds, _battle);
                        if (foe.DefinitionId is { } monsterId
                            && Canonical.Duel.ReportFor(Action.Id) is { } strikeReport)
                        {
                            var book = strikeReport.CombatStats;
                            var attackerKey = memberIndex == 0 ? "player" : $"ally:{memberIndex}";
                            book.Register(attackerKey, _spec.Members[memberIndex].DisplayName);
                            book.Register($"monster:{monsterId}",
                                _catalog.CombatMonsters.TryGetValue(monsterId, out var monster) ? monster.Name : monsterId);
                            book.RecordHit(attackerKey, $"monster:{monsterId}", incomingKind,
                                dmg, Math.Max(0, rawPower - dmg), item.Id.Value);
                        }
                    }
                }
                if (strikeHit)
                {
                    if (ranhunStacks > 0)
                        CombatTraitReactions.AddRanhunStacks(caster, foe, ranhunStacks, _battle.ElapsedSeconds, _battle);
                    if (s.OnHitBuff is { ValueKind: JsonValueKind.Object } onHitBuffSpec && foe.IsAlive)
                        CombatActSystem.GrantBuff(onHitBuffSpec, caster, foe, _battle.ElapsedSeconds, 1.0, item.Id.Value, _battle, includeCasterSkillBonus: false);
                }
                CombatActSystem.NotifyUnitAttacked(_battle, caster, foe, _battle.ElapsedSeconds);
            }
            var triggerFormations = CombatConsumables.TriggersFormations(caster.Stats, item);
            if (!triggerFormations)
            {
                CombatActSystem.InterruptDeadUnits(_battle);
                CombatOutcomeSystem.ResolveConsumableClear(_battle);
            }
            CommitSessionInstantCooldown(memberIndex, item, consumable, now + cooldown);
            var strikeLog = hasDirectDamage
                ? anyHit
                    ? $"自动使用 {item.Name}，造成 {totalDamage:0.##} 点伤害{(anyCrit ? "（暴击）" : "")}。"
                    : $"自动使用 {item.Name}，被目标闪避。"
                : ranhunStacks > 0
                    ? $"自动使用 {item.Name}，施加 {ranhunStacks:0.##} 层燃烧。"
                    : $"自动使用 {item.Name}。";
            SpendConsumable(index, baseCasterStats, item, at, now, strikeLog);
            if (triggerFormations)
                CombatConsumables.TriggerPveFormations(_battle, caster, isAoE ? _battle.Enemies : [target!]);
            return true;
        }
        if (consumable.ManaCostRatio > 0 || consumable.CurrentManaCostRatio > 0)
        {
            var fixedManaCost = consumable.ManaCostRatio > 0
                ? DeterministicCombatEngine.ResolveConsumableManaCost(item, consumable.ManaCostRatio, baseCasterStats)
                : 0d;
            var availMp = caster is not null ? caster.Manapoints : _members[memberIndex].Resources.Manapoints;
            if (fixedManaCost > 0 && availMp < fixedManaCost - 1e-9) return false;
            var currentManaCost = consumable.CurrentManaCostRatio > 0
                ? Math.Max(0d, availMp) * consumable.CurrentManaCostRatio
                : 0d;
            var totalManaCost = fixedManaCost + currentManaCost;
            if (totalManaCost > 0)
            {
                if (caster is not null)
                {
                    caster.Manapoints = Math.Max(0, availMp - totalManaCost);
                    FabaoCombat.OnManaSpent(caster, availMp - caster.Manapoints);
                }
                else _members[memberIndex].Resources.Manapoints = Math.Max(0, _members[memberIndex].Resources.Manapoints - totalManaCost);
            }
        }
        // 恢复分支：战内写 canonical 单位，战外写成员资源池（并回写远征标量镜像）。
        var healUnit = hpRegenRatio > 0 ? (caster ?? BuildSessionEvalCaster(memberIndex)) : null;
        var multiplier = CombatConsumables.Multiplier(baseCasterStats.ConsumableEffectPoints);
        var totalHpRestore = DeterministicCombatEngine.ResolveConsumableHitpointRestore(hp, hpRegenRatio, healUnit) * multiplier;
        mp *= multiplier;
        var healed = 0d;
        var shieldGain = 0d;
        List<string>? cleansedNames = null;
        if (caster is not null)
        {
            (healed, _) = CombatItemTags.RestoreMedicine(_battle, caster, null, totalHpRestore, mp);
            if (totalHpRestore > 1e-9 && _battle is { Outcome: CombatOutcome.Running })
                CombatTraitReactions.AddShengjiZhanfangStacks(_battle, caster, totalHpRestore);
            if (shieldMaxHpRatio > 0 && caster.IsAlive && _battle is { Outcome: CombatOutcome.Running })
            {
                shieldGain = caster.Stats.MaxHitpoints * shieldMaxHpRatio * multiplier;
                CombatItemTags.GrantShield(_battle, caster, shieldGain);
            }
            if (hasCleanse && caster.IsAlive && _battle is { Outcome: CombatOutcome.Running })
                cleansedNames = caster.CleanseDebuffs(consumable.CleanseDebuffCount, consumable.CleanseAllDebuffs);
        }
        else
        {
            (healed, _) = CombatItemTags.RestoreMedicine(null, null, _members[memberIndex], totalHpRestore, mp);
            SyncSessionExpeditionResources(memberIndex);
        }
        if (healed > 0 && Canonical.Duel.ReportFor(Action.Id) is { } healReport)
            healReport.CombatStats.RecordHealing(memberIndex == 0 ? "player" : $"ally:{memberIndex}",
                _spec.Members[memberIndex].DisplayName, autoRegen: false, healed, item.Id.Value);
        if (hasBuffs)
            foreach (var buff in buffs.EnumerateArray())
            {
                if (buff.ValueKind != JsonValueKind.Object) continue;
                var buffId = buff.GetProperty("buffId").GetString()!;
                var duration = Read(buff, "durationSeconds");
                if (duration <= 0) continue;
                var effects = BuffEffectParser.ParseSustained(buff, baseCasterStats.ConsumableEffectPoints);
                var resetOnWave = BuffEffectRegistry.IsResetOnWave(buff, effects);
                if (caster is not null)
                {
                    CombatBuffTags.Refresh(_battle!, caster, new CombatBuffState(buffId, _battle!.ElapsedSeconds + duration,
                        1, BuffName(buff, buffId), ResetOnWave: resetOnWave, Effects: effects));
                }
                else if (!resetOnWave)
                {
                    AddCarryBuff(memberIndex, new CombatBuffCarry(buffId, duration, 1,
                        BuffName(buff, buffId), Effects: effects));
                }
            }
        CommitSessionInstantCooldown(memberIndex, item, consumable, now + cooldown);
        var potionLog = hpRegenRatio > 0 && healed > 0
            ? $"自动使用 {item.Name}，恢复 {healed:0.##} 点气血。"
            : shieldGain > 0
                ? $"自动使用 {item.Name}，获得 {shieldGain:0.##} 点护盾。"
                : cleansedNames is { Count: > 0 }
                    ? $"自动使用 {item.Name}，解除 {string.Join("、", cleansedNames)}。"
                    : $"自动使用 {item.Name}。";
        SpendConsumable(index, baseCasterStats, item, at, now, potionLog);
        if (caster is not null && CombatConsumables.TriggersFormations(caster.Stats, item))
            CombatConsumables.TriggerPveFormations(_battle!, caster, null);
        return true;
    }

    private void CommitSessionInstantCooldown(int memberIndex, ItemDefinition item, ConsumableDefinition consumable, double cooldownUntil)
    {
        if (_consumables is null) return;
        var uniqueEffect = consumable.UniqueEffect;
        for (var i = 0; i < _consumables.Length; i++)
        {
            var slot = _consumables[i];
            if (slot.MemberIndex != memberIndex) continue;
            var sameItem = string.Equals(slot.ItemId, item.Id.Value, StringComparison.Ordinal);
            var sameUniqueEffect = !sameItem
                && uniqueEffect != ConsumableUniqueEffect.None
                && _catalog.Items.TryGetValue(new ItemId(slot.ItemId), out var otherDef)
                && otherDef.Consumable?.UniqueEffect == uniqueEffect;
            if (!sameItem && !sameUniqueEffect) continue;
            var merged = Math.Max(slot.CooldownUntilUnixSeconds, cooldownUntil);
            if (merged != slot.CooldownUntilUnixSeconds)
                _consumables[i] = slot with { CooldownUntilUnixSeconds = merged };
        }
    }

    /// <summary>单成员时间冻结期间同步顺延该成员的战斗自动消耗品冷却与持续剩余时长（抵消本段战斗时钟扣减）。</summary>
    internal void ShiftFrozenMemberConsumableCooldowns(int memberIndex, double dt)
    {
        if (dt <= 0 || _consumables is null) return;
        for (var i = 0; i < _consumables.Length; i++)
        {
            var slot = _consumables[i];
            if (_activeSlots?[i] == false || slot.MemberIndex != memberIndex) continue;
            var cd = slot.CooldownUntilUnixSeconds > 0 ? slot.CooldownUntilUnixSeconds + dt : slot.CooldownUntilUnixSeconds;
            var sus = slot.SustainedRemainingSeconds > 0 ? slot.SustainedRemainingSeconds + dt : slot.SustainedRemainingSeconds;
            if (cd != slot.CooldownUntilUnixSeconds || sus != slot.SustainedRemainingSeconds)
                _consumables[i] = slot with { CooldownUntilUnixSeconds = cd, SustainedRemainingSeconds = sus };
        }
    }

    /// <summary>查询组队会话中就绪消耗品槽「剩余读条时间」条件的最早阈值跨越唤醒时刻（战斗时钟秒）。</summary>
    internal double NextConsumableCastingWakeSeconds(CombatEncounterState battle, double nowUnix)
    {
        if (!_hasCastingRemainingConsumableTrigger || _consumables is null || battle.Outcome != CombatOutcome.Running)
            return double.PositiveInfinity;
        var target = HighestThreatAlive(battle.Enemies);
        var next = double.PositiveInfinity;
        for (var s = 0; s < _consumables.Length; s++)
        {
            var row = _consumables[s];
            if (_activeSlots?[s] == false) continue;
            var caster = battle.PlayerAllies[row.MemberIndex];
            if (!caster.IsAlive || caster.IsTimeFrozen || AvailableQuantity(row.MemberIndex, row.ItemId) < 1) continue;
            var itemId = new ItemId(row.ItemId);
            if (!_catalog.Items.TryGetValue(itemId, out var item)
                || item.Category != ItemDefinition.CategoryConsumable
                || item.Consumable is not { Durable: false } consumable
                || !consumable.UsableInBars.Contains(AutoUseBar.Combat))
                continue;
            if (consumable is { IsContinuous: true, DurationSeconds: > 0 })
            {
                if (row.SustainedRemainingSeconds > 1e-7) continue;
            }
            else if (row.CooldownUntilUnixSeconds > nowUnix)
            {
                continue;
            }
            var triggers = ConsumableTriggerResolver.Resolve(item.Id.Value, consumable,
                _members[row.MemberIndex].Loadout.ConsumableTriggers);
            if (!SkillTriggerEvaluator.HasCastingRemainingCondition(triggers)) continue;
            var candidate = SkillTriggerEvaluator.NextCastingRemainingWakeSeconds(
                triggers, caster, target, battle.ElapsedSeconds, castingVisible: true);
            if (candidate < next) next = candidate;
        }
        return next;
    }

    /// <summary>
    /// 事件驱动唤醒边界：
    /// 仅当前装配参与唤醒；交战相位纳入冷却与启用中持续槽的到期时刻；
    /// 非交战准备相位（寻怪/复活等待）仅纳入回复类（WallClock）持续槽与回复类携带 Buff 的到期时刻，
    /// 纯战斗阵盘与纯战斗符咒 Buff 在寻怪期完全冻结不产生唤醒边界。
    /// </summary>
    private double ConsumableWakeUnix(double now)
    {
        if (_scheduleMode == ConsumableScheduleMode.PeriodicTick) return _nextConsumableEvaluation;
        var wake = double.PositiveInfinity;
        if (_battle is not null)
        {
            if (_consumables is { } rows)
            {
                var elapsedSinceDrain = Math.Max(0, _battle.ElapsedSeconds - _battleSustainedDrainedUntil);
                for (var i = 0; i < rows.Length; i++)
                {
                    if (_activeSlots?[i] == false) continue;
                    var row = rows[i];
                    if (row.CooldownUntilUnixSeconds > now) wake = Math.Min(wake, row.CooldownUntilUnixSeconds);
                    var remaining = row.SustainedRemainingSeconds - elapsedSinceDrain;
                    if (remaining > 1e-9)
                        wake = Math.Min(wake, now + Math.Max(remaining, TimeSpan.FromTicks(1).TotalSeconds));
                }
            }
            return wake;
        }
        // 非交战相位：仅回复类持续槽与回复类携带 Buff 继续流逝，需要按其到期点切分窗口以对齐 5 秒自然回复。
        if (_consumables is { } prepRows)
        {
            for (var i = 0; i < prepRows.Length; i++)
            {
                if (_activeSlots?[i] == false) continue;
                var row = prepRows[i];
                if (row.SustainedRemainingSeconds > 1e-9 && IsWallClockSustainedRow(row))
                    wake = Math.Min(wake, now + Math.Max(row.SustainedRemainingSeconds, TimeSpan.FromTicks(1).TotalSeconds));
            }
        }
        ConsiderWallClockCarryWake(Canonical.Combat.Buffs, now, ref wake);
        if (Action.Expedition?.Allies is { Count: > 0 } allies)
        {
            for (var i = 0; i < allies.Count; i++)
                ConsiderWallClockCarryWake(allies[i].CombatBuffs, now, ref wake);
        }
        return wake;
    }

    private static void ConsiderWallClockCarryWake(PlayerCombatBuffState? carried, double now, ref double wake)
    {
        if (carried is not { Buffs.Count: > 0 }) return;
        for (var i = 0; i < carried.Buffs.Count; i++)
        {
            var entry = carried.Buffs[i];
            if (entry.RemainingSeconds > 1e-9 && BuffEffectRegistry.ResolveClockScope(entry.Effects) == BuffClockScope.WallClock)
                wake = Math.Min(wake, now + Math.Max(entry.RemainingSeconds, TimeSpan.FromTicks(1).TotalSeconds));
        }
    }

    private bool IsWallClockSustainedRow(SessionConsumableSlot row)
        => _catalog.Items.TryGetValue(new ItemId(row.ItemId), out var item)
            && item.Consumable is { IsContinuous: true, DurationSeconds: > 0, Durable: false } consumable
            && CombatActionRules.IsWallClockSustainedItem(_catalog, item, consumable);

    /// <summary>
    /// 将消耗品唤醒墙钟秒数换算为推进至首个 <c>ToUnix(candidate) &gt;= targetUnix</c>（且 <c>candidate &gt; cursor</c>）
    /// 的整毫秒刻度所需 ticks；无待唤醒时返回 <see cref="long.MaxValue"/>。
    /// </summary>
    private static long TicksUntilUnixBoundary(DateTimeOffset cursor, double cursorUnix, double targetUnix)
    {
        if (Systems.ActionExecutionRules.IsInfiniteOrBeyondMaxUnixBoundary(targetUnix)) return long.MaxValue;
        if (targetUnix <= cursorUnix)
        {
            var rem = cursor.UtcTicks % TimeSpan.TicksPerMillisecond;
            return rem == 0 ? TimeSpan.TicksPerMillisecond : TimeSpan.TicksPerMillisecond - rem;
        }
        var candidate = cursor.AddSecondsExact(targetUnix - cursorUnix);
        while (candidate <= cursor || ToUnix(candidate) < targetUnix)
            candidate = DateTimeOffset.FromUnixTimeMilliseconds(candidate.ToUnixTimeMilliseconds() + 1);
        return (candidate - cursor).Ticks;
    }

    /// <summary>检查是否有槽位时钟已越过当前时刻（冷却到期或本窗刚耗尽持续槽），需要在交战窗口边界复查。</summary>
    private bool PendingConsumableWake(double now)
    {
        if (_battle is null || _consumables is not { } rows) return false;
        if (_sustainedDepletedThisWindow) return true;
        for (var i = 0; i < rows.Length; i++)
            if (_activeSlots?[i] != false && rows[i].CooldownUntilUnixSeconds > 0 && rows[i].CooldownUntilUnixSeconds <= now + 1e-9)
                return true;
        return false;
    }

    /// <summary>
    /// 同刻级联收敛：一次激活可能翻转其他槽的触发条件（回血抬过阈值、灵力消耗/回复），
    /// 重复全扫直到整轮无任何激活；上限兜底防止病态输入死循环（冷却要求保证自然收敛）。
    /// 首趟按边界事实增量订阅唤醒；自身激活翻转的事实不在该增量内，后续趟一律全量复查。
    /// </summary>
    private const int MaxConsumableCascadePasses = 256;
    internal void EvaluateConsumableCascade(DateTimeOffset at, ParticipationSessionTags? tags, CombatFactDelta? wakeDelta = null)
    {
        if (EvaluateConsumables(at, tags, wakeDelta) == 0) return;
        for (var pass = 1; pass < MaxConsumableCascadePasses && EvaluateConsumables(at, tags) > 0; pass++) { }
    }

    /// <summary>按成员、物品共享余额；变体按序消费，多个槽位不复制或透支同一余额。</summary>
    private double AvailableQuantity(int memberIndex, string itemId)
    {
        var balances = _inventoryMode == ActionParticipationInventoryMode.Online ? _workingWallet : _offlineReserves;
        var total = 0d;
        foreach (var pair in balances)
            if (pair.Key.MemberIndex == memberIndex && pair.Key.Asset.ItemId.Value == itemId)
                total += pair.Value;
        return total;
    }

    private void SpendBalance(int memberIndex, string itemId)
    {
        var balances = _inventoryMode == ActionParticipationInventoryMode.Online ? _workingWallet : _offlineReserves;
        var remaining = 1d;
        while (remaining > 1e-9)
        {
            (int MemberIndex, AssetKey Asset)? selected = null;
            foreach (var pair in balances)
                if (pair.Key.MemberIndex == memberIndex && pair.Key.Asset.ItemId.Value == itemId && pair.Value > 0
                    && (selected is null || StringComparer.Ordinal.Compare(pair.Key.Asset.Variant, selected.Value.Asset.Variant) < 0))
                    selected = pair.Key;
            if (selected is not { } key) break;
            var spent = Math.Min(remaining, balances[key]);
            balances[key] -= spent;
            if (_inventoryMode == ActionParticipationInventoryMode.Online) AddAssetDelta(key, -spent);
            remaining -= spent;
            if (remaining <= 1e-9) return;
        }
        throw new DomainException(DomainErrorCode.InvariantViolation, "会话消耗品共享余额不足。");
    }

    private bool HasActiveSustainedConsumable()
    {
        if (_consumables is null) return false;
        for (var i = 0; i < _consumables.Length; i++)
        {
            if (_activeSlots?[i] != false && _consumables[i].SustainedRemainingSeconds > 1e-7)
                return true;
        }
        return false;
    }

    /// <summary>
    /// 按已推进秒数扣减组队会话的持续消耗品剩余时长：
    /// 交战期扣减全部活跃槽（<paramref name="wallClockOnly"/>=false）；
    /// 寻怪/复活准备期仅扣减回复类持续槽（<paramref name="wallClockOnly"/>=true，如聚灵阵盘），纯战斗阵盘保持冻结。
    /// </summary>
    private bool DrainSessionSustainedSlots(double seconds, DateTimeOffset at, bool wallClockOnly)
    {
        if (seconds <= 0 || _consumables is null) return false;
        var anyDepleted = false;
        for (var i = 0; i < _consumables.Length; i++)
        {
            var row = _consumables[i];
            if (_activeSlots?[i] == false || row.SustainedRemainingSeconds <= 0) continue;
            if (!_catalog.Items.TryGetValue(new ItemId(row.ItemId), out var item)
                || item.Consumable is not { IsContinuous: true, DurationSeconds: > 0, Durable: false } consumable)
                continue;
            if (wallClockOnly && !CombatActionRules.IsWallClockSustainedItem(_catalog, item, consumable))
                continue;
            var remaining = row.SustainedRemainingSeconds - seconds;
            if (remaining <= 1e-7) remaining = 0d;
            _consumables[i] = row with { SustainedRemainingSeconds = remaining,
                ConsumableEffectPoints = remaining > 0 ? row.ConsumableEffectPoints : 0 };
            if (remaining > 0) continue;
            anyDepleted = true;
            _collectors[row.MemberIndex].Events.Add(new(at, "auto-use.depleted",
                $"{item.Name} 的持续时间已耗尽。", _spec.ActionId));
        }
        if (anyDepleted)
        {
            if (_battle is not null)
            {
                _sustainedDepletedThisWindow = true;
                OverlaySessionSustained();
            }
        }
        return anyDepleted;
    }

    /// <summary>
    /// 波次入场与耗尽/补能后的台账覆盖：台账剩余秒数是唯一权威——
    /// 仅对“当前没有任何有效槽位覆盖”的目标单位清理过期/未充能持续 Buff，
    /// 再把存续/新充能槽按剩余战斗秒数重注入（避免后序队友空槽反手抹除前序队友已激活的全队阵盘）。
    /// </summary>
    private void OverlaySessionSustained()
    {
        if (_consumables is null || _battle is null) return;
        var cleared = new HashSet<(int UnitIndex, string BuffId)>();
        var best = new Dictionary<(int UnitIndex, string BuffId), (string Name, double RemainingSeconds, IReadOnlyList<BuffEffect>? Effects)>();
        for (var s = 0; s < _consumables.Length; s++)
        {
            var row = _consumables[s];
            var remaining = _activeSlots?[s] == false ? 0 : row.SustainedRemainingSeconds;
            if (!TryGetSustainedBuffs(row.ItemId, out var baseTeamWide, out var buffs)) continue;
            foreach (var buff in buffs.EnumerateArray())
            {
                var buffId = buff.GetProperty("buffId").GetString()!;
                var teamWide = IsBuffTeamWide(baseTeamWide, buff);
                IReadOnlyList<BuffEffect>? parsedEffects = null;
                var parsedEffectsReady = false;
                string? parsedName = null;
                for (var u = 0; u < _battle.PlayerAllies.Count; u++)
                {
                    if (!teamWide && u != row.MemberIndex) continue;
                    var key = (u, buffId);
                    cleared.Add(key);
                    if (remaining <= 1e-7 || !_battle.PlayerAllies[u].IsAlive) continue;
                    if (!best.TryGetValue(key, out var prev) || remaining > prev.RemainingSeconds)
                    {
                        if (!parsedEffectsReady)
                        {
                            parsedEffects = BuffEffectParser.ParseSustained(buff, _spec.Members[row.MemberIndex].Stats.ConsumableEffectPoints);
                            parsedEffectsReady = true;
                        }
                        parsedName ??= BuffName(buff, buffId);
                        best[key] = (parsedName, remaining, parsedEffects);
                    }
                }
            }
        }

        foreach (var (u, buffId) in cleared)
        {
            CombatBuffTags.Remove(_battle, _battle.PlayerAllies[u], buffId);
        }

        foreach (var ((u, buffId), entry) in best)
        {
            if (!_battle.PlayerAllies[u].IsAlive) continue;
            CombatBuffTags.Set(_battle, _battle.PlayerAllies[u],
                new CombatBuffState(buffId, _battle.ElapsedSeconds + entry.RemainingSeconds, 1,
                    entry.Name, ResetOnWave: true, Effects: entry.Effects));
        }
    }

    private bool TryGetSustainedBuffs(string itemIdText, out bool baseTeamWide, out JsonElement buffs)
    {
        baseTeamWide = false;
        buffs = default;
        if (!_catalog.Items.TryGetValue(new ItemId(itemIdText), out var item)
            || item.Consumable is not { IsContinuous: true, DurationSeconds: > 0, Durable: false }
            || !_catalog.RawItems.TryGetValue(item.Id.Value, out var rawItem)
            || !rawItem.TryGetProperty("consumable", out var raw)
            || !raw.TryGetProperty("buffs", out buffs) || buffs.ValueKind != JsonValueKind.Array)
            return false;
        baseTeamWide = string.Equals(item.SubCategory, AutoUseBar.Formation, StringComparison.Ordinal);
        return true;
    }

    private static bool IsBuffTeamWide(bool baseTeamWide, JsonElement buff)
        => baseTeamWide && (!buff.TryGetProperty("teamWide", out var tw) || tw.GetBoolean());

    /// <summary>实耗记入个人失去账本与自动使用事件；资产扣件已由会话输出，不再进入成员资产投影。</summary>
    private void SpendConsumable(int index, CombatantStats stats, ItemDefinition item, DateTimeOffset at, double now, string message)
    {
        ConsumableActivationCount++;
        Domain.Common.RuntimeInstrumentation.Count("consumable.activations");
        var row = _consumables![index];
        var memberIndex = row.MemberIndex;
        var member = _members[memberIndex];
        var saved = _battle is { } battle
            ? CombatConsumables.Saved(battle, battle.PlayerAllies[memberIndex], row.SlotIndex, item.Id.Value)
            : stats.ConsumableSavePoints > 0 && DeterministicRoll.Next(at.ToUnixTimeMilliseconds(), (ulong)memberIndex,
                row.SlotIndex, DeterministicSequence.HashText(item.Id.Value)) < stats.ConsumableSavePoints / 100;
        if (!saved)
        {
            SpendBalance(memberIndex, item.Id.Value);
            member.RecordStats(member.Actions[0].Id, now, new PlayerStatsDelta { LostItem = item.Id, LostQuantity = 1 });
        }
        _collectors[memberIndex].Events.Add(new SimulationEvent(at, "auto-use.activated", message, _spec.ActionId));
    }

    /// <summary>非战斗相位求值单位：冻结面板 + 成员资源池当前值；外部 Buff 层数取定格视图。</summary>
    private CombatantState BuildSessionEvalCaster(int memberIndex)
    {
        var member = _members[memberIndex];
        var frozen = _spec.Members[memberIndex];
        var carried = memberIndex == 0
            ? Canonical.Combat.Buffs
            : Action.Expedition?.Allies?.FirstOrDefault(a => a.MemberIndex == memberIndex)?.CombatBuffs;
        var caster = CreateSessionEvalCaster(
            memberIndex == 0 ? "player" : $"ally:{memberIndex}",
            frozen.Stats,
            member.Resources.Hitpoints,
            member.Resources.Manapoints,
            frozen.ExternalBuffs,
            carried);
        FabaoResources.Enter(member, caster, _catalog);
        return caster;
    }

    /// <summary>构建组队波间非战斗相位触发器求值单位：完整保留携带 Buff 的 <c>StatRatios</c>、<c>MissingHitpointsPerStack</c> 与损血派生层数重算。</summary>
    internal static CombatantState CreateSessionEvalCaster(
        string unitId,
        CombatantStats frozenStats,
        double hitpoints,
        double manapoints,
        IReadOnlyDictionary<string, double>? frozenExternalBuffs,
        PlayerCombatBuffState? carriedCombatBuffs)
    {
        var caster = new CombatantState(unitId, frozenStats)
        {
            Hitpoints = hitpoints,
            Manapoints = manapoints
        };
        caster.ExternalBuffStacks = buffId => CombatActionRules.SumFrozenBuffStacks(frozenExternalBuffs, buffId);
        carriedCombatBuffs?.ApplyTo(caster, 0);
        return caster;
    }

    /// <summary>非战斗相位的恢复量回写远征标量镜像（与单人战外资源压回文档路径同口径）。</summary>
    private void SyncSessionExpeditionResources(int memberIndex)
    {
        if (Action.Expedition is not { } expedition) return;
        var member = _members[memberIndex];
        var frozenStats = _spec.Members[memberIndex].Stats;
        var clampedHp = Math.Clamp(member.Resources.Hitpoints, 0, frozenStats.MaxHitpoints);
        var clampedMp = Math.Clamp(member.Resources.Manapoints, 0, frozenStats.MaxManapoints);
        if (memberIndex == 0)
        {
            Action.Expedition = expedition with
            {
                PlayerHitpoints = clampedHp,
                PlayerManapoints = clampedMp,
                PlayerState = expedition.PlayerState is { } snapshot
                    ? snapshot with
                    {
                        Hitpoints = clampedHp,
                        Manapoints = clampedMp,
                        Buffs = Systems.ActionExecutionRules.SyncDerivedBuffStacks(
                            snapshot.Buffs, frozenStats.MaxHitpoints, clampedHp)
                    }
                    : expedition.PlayerState
            };
            return;
        }
        if (expedition.Allies is not { } allies) return;
        for (var i = 0; i < allies.Count; i++)
            if (allies[i].MemberIndex == memberIndex)
            {
                var updated = allies.ToArray();
                updated[i] = allies[i] with
                {
                    State = allies[i].State with
                    {
                        Hitpoints = clampedHp,
                        Manapoints = clampedMp,
                        Buffs = Systems.ActionExecutionRules.SyncDerivedBuffStacks(
                            allies[i].State.Buffs, frozenStats.MaxHitpoints, clampedHp)
                    }
                };
                Action.Expedition = expedition with { Allies = updated };
                return;
            }
    }

    /// <summary>非战斗相位的即时 Buff 按跨波携带记账：canonical 落 Combat.Buffs，成员落远征盟友镜像。</summary>
    private void AddCarryBuff(int memberIndex, CombatBuffCarry carry)
    {
        if (memberIndex == 0)
        {
            Canonical.Combat.Buffs = new PlayerCombatBuffState(
                [.. Canonical.Combat.Buffs.Buffs.Where(entry => entry.BuffId != carry.BuffId), carry]);
            return;
        }
        if (Action.Expedition?.Allies is not { } allies) return;
        for (var i = 0; i < allies.Count; i++)
            if (allies[i].MemberIndex == memberIndex)
            {
                var current = allies[i].CombatBuffs?.Buffs ?? (IReadOnlyList<CombatBuffCarry>)[];
                var updated = allies.ToArray();
                updated[i] = allies[i] with { CombatBuffs = new PlayerCombatBuffState(
                    [.. current.Where(entry => entry.BuffId != carry.BuffId), carry]) };
                Action.Expedition = Action.Expedition with { Allies = updated };
                return;
            }
    }

    /// <summary>存活敌中有效威胁最高者（与单人求值目标解析同口径：严格更大才替换，平局保留先见者）。</summary>
    private static CombatantState? HighestThreatAlive(IReadOnlyList<CombatantState> enemies)
    {
        CombatantState? best = null;
        for (var i = 0; i < enemies.Count; i++)
            if (enemies[i].IsAlive && (best is null || enemies[i].EffectiveThreat > best.EffectiveThreat))
                best = enemies[i];
        return best;
    }

    /// <summary>物品原始 JSON 数值字段读取（缺省 0）；与单人消耗品求值同口径。</summary>
    private static double Read(JsonElement obj, string key)
        => obj.TryGetProperty(key, out var value) && value.ValueKind == JsonValueKind.Number ? value.GetDouble() : 0;

    /// <summary>Buff 显示名读取（缺省回 BuffId）。</summary>
    private static string BuffName(JsonElement buff, string buffId)
        => buff.TryGetProperty("name", out var value) && value.ValueKind == JsonValueKind.String
            ? value.GetString() ?? buffId : buffId;

    private double NextResourceBoundary()
    {
        var next = 5d;
        foreach (var member in _members)
        {
            next = Math.Min(next, 5 - member.Resources.RegenCarrySeconds);
            if (_battle is null) next = Math.Min(next, FabaoResources.NextChargeIn(member, _catalog));
        }
        return next;
    }

    /// <summary>战斗结束可能在同一窗口内转入搜寻，按切回普通配装后的个人供灵边界再切分。</summary>
    private void AdvancePreparationResources(double seconds, DateTimeOffset endAt)
    {
        while (seconds > 0)
        {
            var step = Math.Min(seconds, NextResourceBoundary());
            seconds -= step;
            AdvanceResourceStep(step, endAt.AddSecondsExact(-seconds));
        }
    }

    private void AdvanceResourceStep(double seconds, DateTimeOffset endAt)
    {
        var expedition = Action.Expedition!;
        var allies = expedition.Allies?.ToArray() ?? [];
        for (var i = 0; i < _members.Length; i++)
        {
            var member = _members[i];
            var hpBefore = member.Resources.Hitpoints;
            var prepBonus = ComputeMemberPreparationRegenBonus(i, allies);
            ActionExecutionRules.CompleteResourceRegeneration(member, _catalog, seconds, regenerateAllies: false,
                searchSustainedRegen: prepBonus);
            if (i == 0)
            {
                if (member.Resources.Hitpoints <= 0 && expedition.PlayerRespawnAtSeconds is { } remainingSelf)
                {
                    var next = remainingSelf - seconds;
                    if (next <= 0)
                    {
                        member.Resources.Hitpoints = member.Resources.MaxHitpoints;
                        expedition = expedition with { PlayerHitpoints = member.Resources.MaxHitpoints, PlayerManapoints = member.Resources.Manapoints, PlayerRespawnAtSeconds = null };
                        _collectors[0].Events.Add(new(_advancedAt, "combat.respawned", "复活完成，气血与灵力恢复。", _spec.ActionId));
                    }
                    else
                    {
                        expedition = expedition with { PlayerHitpoints = member.Resources.Hitpoints, PlayerManapoints = member.Resources.Manapoints, PlayerRespawnAtSeconds = next };
                    }
                }
                else
                {
                    expedition = expedition with { PlayerHitpoints = member.Resources.Hitpoints, PlayerManapoints = member.Resources.Manapoints };
                }
                continue;
            }
            if (member.Resources.Hitpoints > hpBefore)
                Canonical.Duel.ReportFor(Action.Id)!.CombatStats.RecordHealing($"ally:{i}", member.DisplayName,
                    autoRegen: true, member.Resources.Hitpoints - hpBefore);
            var index = Array.FindIndex(allies, ally => ally.MemberIndex == i);
            if (index >= 0)
            {
                var allyState = allies[index].State;
                if (member.Resources.Hitpoints <= 0 && allyState.RespawnAtSeconds is { } remainingAlly)
                {
                    var next = remainingAlly - seconds;
                    if (next <= 0)
                    {
                        member.Resources.Hitpoints = member.Resources.MaxHitpoints;
                        allyState = allyState with { Hitpoints = member.Resources.MaxHitpoints, Manapoints = member.Resources.Manapoints, RespawnAtSeconds = null };
                        _collectors[i].Events.Add(new(_advancedAt, "combat.respawned", "复活完成，气血与灵力恢复。", _spec.ActionId));
                    }
                    else
                    {
                        allyState = allyState with { Hitpoints = member.Resources.Hitpoints, Manapoints = member.Resources.Manapoints, RespawnAtSeconds = next };
                    }
                }
                else
                {
                    allyState = allyState with { Hitpoints = member.Resources.Hitpoints, Manapoints = member.Resources.Manapoints };
                }
                allies[index] = allies[index] with { State = allyState };
            }
        }
        // 5 秒自然回复结算完毕后再扣减寻怪期回复类持续槽（如聚灵阵盘）与回复类携带 Buff（如止血散/顺气丸）：
        // 保证恰在 5 秒边界到期的回复效果仍计入该跳回复，与战外 ActiveBuff 及战内周期同序。
        if (seconds > 0)
        {
            DrainSessionSustainedSlots(seconds, endAt, wallClockOnly: true);
            if (!Canonical.Combat.Buffs.IsEmpty)
                Canonical.Combat.Buffs = DrainWallClockCarriedBuffs(Canonical.Combat.Buffs, seconds);
            for (var i = 0; i < allies.Length; i++)
            {
                if (allies[i].CombatBuffs is { IsEmpty: false } allyBuffs)
                    allies[i] = allies[i] with { CombatBuffs = DrainWallClockCarriedBuffs(allyBuffs, seconds) };
            }
        }
        Action.Expedition = allies.Length > 0 ? expedition with { Allies = allies } : expedition;
    }

    /// <summary>汇总单名成员在非交战准备期可享用的回复类（WallClock）持续消耗品槽与回复类携带 Buff 5 秒回复加成。</summary>
    private SustainedRegenBonus ComputeMemberPreparationRegenBonus(int memberIndex, ExpeditionAllyState[] allies)
    {
        double hpFlat = 0, mpFlat = 0, hpPost = 0, mpPost = 0;
        HashSet<string>? seenBuffs = null;
        if (_consumables is { Length: > 0 })
        {
            for (var s = 0; s < _consumables.Length; s++)
            {
                var row = _consumables[s];
                if (_activeSlots?[s] == false) continue;
                if (row.SustainedRemainingSeconds <= 1e-7) continue;
                if (!TryGetSustainedBuffs(row.ItemId, out var baseTeamWide, out var buffs)) continue;
                foreach (var buff in buffs.EnumerateArray())
                {
                    if (buff.ValueKind != JsonValueKind.Object) continue;
                    var teamWide = IsBuffTeamWide(baseTeamWide, buff);
                    if (!teamWide && row.MemberIndex != memberIndex) continue;
                    var effects = BuffEffectParser.ParseSustained(buff, _spec.Members[row.MemberIndex].Stats.ConsumableEffectPoints);
                    if (BuffEffectRegistry.ResolveClockScope(buff, effects) != BuffClockScope.WallClock || effects is not { Count: > 0 })
                        continue;
                    var buffId = buff.GetProperty("buffId").GetString()!;
                    seenBuffs ??= new HashSet<string>(StringComparer.Ordinal);
                    if (!seenBuffs.Add(buffId)) continue;
                    AccumulateRegenEffects(effects, 1.0, ref hpFlat, ref mpFlat, ref hpPost, ref mpPost);
                }
            }
        }
        var carried = memberIndex == 0
            ? Canonical.Combat.Buffs
            : allies.FirstOrDefault(a => a.MemberIndex == memberIndex)?.CombatBuffs;
        if (carried is { Buffs.Count: > 0 })
        {
            for (var i = 0; i < carried.Buffs.Count; i++)
            {
                var entry = carried.Buffs[i];
                if (entry.RemainingSeconds <= 1e-7 || entry.Effects is not { Count: > 0 }) continue;
                if (BuffEffectRegistry.ResolveClockScope(entry.Effects) != BuffClockScope.WallClock) continue;
                seenBuffs ??= new HashSet<string>(StringComparer.Ordinal);
                if (!seenBuffs.Add(entry.BuffId)) continue;
                AccumulateRegenEffects(entry.Effects, entry.Stacks, ref hpFlat, ref mpFlat, ref hpPost, ref mpPost);
            }
        }
        return new SustainedRegenBonus(hpFlat, mpFlat, hpPost, mpPost);
    }

    private static void AccumulateRegenEffects(IReadOnlyList<BuffEffect> effects, double stacks,
        ref double hpFlat, ref double mpFlat, ref double hpPost, ref double mpPost)
    {
        for (var i = 0; i < effects.Count; i++)
        {
            var effect = effects[i];
            var info = BuffEffectRegistry.Info(effect.Channel);
            var value = info.StackMode == BuffEffectStackMode.PerStack ? effect.Value * stacks : effect.Value;
            switch (effect.Channel)
            {
                case BuffEffectChannel.HpRegen: hpFlat += value; break;
                case BuffEffectChannel.MpRegen: mpFlat += value; break;
                case BuffEffectChannel.HpRegenPostRatio: hpPost += value; break;
                case BuffEffectChannel.MpRegenPostRatio: mpPost += value; break;
            }
        }
    }

    /// <summary>仅扣减回复类（WallClock）跨波携带 Buff 的剩余秒数并移除到期条目；纯战斗类（CombatClock）保持冻结。</summary>
    private static PlayerCombatBuffState DrainWallClockCarriedBuffs(PlayerCombatBuffState carried, double seconds)
    {
        if (carried.IsEmpty || seconds <= 0) return carried;
        List<CombatBuffCarry>? updated = null;
        for (var i = 0; i < carried.Buffs.Count; i++)
        {
            var entry = carried.Buffs[i];
            if (BuffEffectRegistry.ResolveClockScope(entry.Effects) != BuffClockScope.WallClock)
            {
                updated?.Add(entry);
                continue;
            }
            if (updated is null)
            {
                updated = new List<CombatBuffCarry>(carried.Buffs.Count);
                for (var j = 0; j < i; j++) updated.Add(carried.Buffs[j]);
            }
            var remaining = entry.RemainingSeconds - seconds;
            if (remaining > 1e-7)
                updated.Add(entry with { RemainingSeconds = remaining });
        }
        return updated is null
            ? carried
            : updated.Count == 0 ? PlayerCombatBuffState.Empty : new PlayerCombatBuffState(updated);
    }

    /// <summary>开场出手前注入当前成员余额，预设只提供配置和容量，不提供第二笔余额。</summary>
    internal void EnterBattleResources(CombatEncounterState battle)
    {
        for (var i = 0; i < _members.Length; i++)
            FabaoResources.Enter(_members[i], battle.PlayerAllies[i], _catalog);
    }

    private void ExitBattleResources(CombatEncounterState battle)
    {
        for (var i = 0; i < _members.Length; i++)
            FabaoResources.Exit(_members[i], battle.PlayerAllies[i]);
    }

    private double AdvanceBattle(DateTimeOffset from, DateTimeOffset target, double remaining, ParticipationSessionTags? tags)
    {
        var definition = _catalog.Actions.Get(_spec.ActionId);
        var encounter = CombatActionRules.ResolveEncounter(_catalog, Action.Expedition!.EncounterId);
        if (_battle is null)
        {
            _battle = CombatActionRules.RestoreCombatBattle(Canonical, Action, encounter, _catalog);
            _battleSustainedDrainedUntil = _battle.ElapsedSeconds;
        }
        var host = tags?.Bind(_battle);
        var dispatcher = tags is null ? null : EcsCombatPhaseDispatcher.Instance;
        var before = CombatActionRules.CaptureCombatState(_battle, Action.Expedition!);
        var completedRepeatsBefore = Action.CompletedRepeats;
        // 事件驱动：每个自然边界结算落地后同刻复查消耗品（伤害/治疗/增益落地即时响应），
        // 同刻用品经相位系统唤醒，保持派发次序与确定性随机流一致。
        CombatAdvanceResult result;
        if (_scheduleMode == ConsumableScheduleMode.EventDriven)
        {
            var battleFrom = _battle.ElapsedSeconds;
            // 订阅索引：每个自然边界产出事实增量后仅唤醒订阅位命中的槽位（首趟），
            // 级联后续趟全量复查；共享钱包变更经外部事实标记并入下一边界增量。
            var wake = new CombatBoundaryWakeWindow(_battle, this, tags, from);
            if (_walletDirty) { wake.MarkExternal(); _walletDirty = false; }
            result = CombatEventAdvanceSystem.AdvanceWindow(_battle, battleFrom + remaining, wake, dispatcher, host);
        }
        else
        {
            var battleFrom = _battle.ElapsedSeconds;
            result = CombatEventAdvanceSystem.AdvanceTo(_battle, battleFrom + remaining, dispatcher, host);
            if (_battle.Outcome == CombatOutcome.Running
                && ((result.PlayerRespawnTimestamps is { Count: > 0 }) || (result.AllyRespawnMarks is { Count: > 0 })))
            {
                if (HasActiveSustainedConsumable())
                    OverlaySessionSustained();
            }
        }
        CombatAdvanceCount++;
        var settlement = new ParticipationSettlement(from, target, remaining, before, completedRepeatsBefore, result,
            definition, encounter);
        return tags is null ? CompleteBattleAdvance(settlement) : tags.Settle(settlement);
    }

    /// <summary>
    /// 完成本段共享战斗的成员结算：先按各非队长成员视角投影并落账，再结算队长并推进全员回复游标与秘境终局判定。
    /// </summary>
    internal double CompleteBattleAdvance(ParticipationSettlement settlement)
    {
        var (from, target, remaining, before, completedRepeatsBefore, result, definition, encounter) = settlement;
        var battle = _battle ?? throw new InvalidOperationException("组队结算缺少共享战斗。");
        var tailDrain = Math.Max(0, battle.ElapsedSeconds - _battleSustainedDrainedUntil);
        if (tailDrain > 0)
        {
            var drainAt = from.AddSecondsExact(Math.Clamp(battle.ElapsedSeconds - before.BattleElapsedSeconds, 0, remaining));
            DrainSessionSustainedSlots(tailDrain, drainAt, wallClockOnly: false);
            _battleSustainedDrainedUntil = battle.ElapsedSeconds;
        }
        // 仅结算阶段创建成员视角；这些状态从不进入 AdvanceTo，不能再次消费随机流或触发器。
        for (var i = 1; i < _members.Length; i++)
        {
            var member = _members[i];
            var action = member.Actions[0];
            action.Expedition = ProjectExpedition(before, i);
            var view = ProjectBattle(battle, i);
            var mutation = new ActionMutationBatch();
            CombatActionRules.CompleteCombatAdvance(member, action, definition, encounter, _catalog,
                view, ProjectResult(result, i), from, target, remaining, mutation);
            CollectMutation(mutation, i);
        }
        var canonicalMutation = new ActionMutationBatch();
        var next = CombatActionRules.CompleteCombatAdvance(Canonical, Action, definition, encounter, _catalog,
            battle, result, from, target, remaining, canonicalMutation);
        CollectMutation(canonicalMutation, 0);
        if (_spec.PvpEnabled)
        {
            for (var i = 1; i < _members.Length; i++)
            {
                if (!_spec.Members[i].IsYuanshen || _members[i].Duel.StagedItems.Count == 0) continue;
                foreach (var item in _members[i].Duel.StagedItems)
                    ActionReportBook.MergeStagedItem(_members[i - 1].Duel.StagedItems,
                        new ItemId(item.ItemId), item.Quantity, item.AcquiredAtUnixSeconds);
                _members[i].Duel.StagedItems.Clear();
            }
        }
        foreach (var member in _members)
        {
            member.Resources.RegenCarrySeconds += remaining - next;
            if (member.Resources.RegenCarrySeconds >= 5 - 1d / TimeSpan.TicksPerSecond)
                member.Resources.RegenCarrySeconds = 0;
        }
        var outcome = battle.Outcome;
        if (outcome != CombatOutcome.Running)
        {
            ExitBattleResources(battle);
            _battle = null;
            SelectRound(null);
            _sustainedDepletedThisWindow = false;
        }
        if (_spec.DungeonId is { } dungeonId && outcome != CombatOutcome.Running)
        {
            var endAt = from.AddSecondsExact((target - from).TotalSeconds - next);
            if (outcome != CombatOutcome.PlayerWon)
            {
                _naturalEndReason = "dungeon-wiped";
            }
            else if (Action.CompletedRepeats > completedRepeatsBefore)
            {
                if (_spec.DungeonRepeatCount > 0 && Action.CompletedRepeats >= _spec.DungeonRepeatCount)
                {
                    _naturalEndReason = "dungeon-completed";
                }
                else if (!HasSufficientEnergyForNextDungeonRun(dungeonId, endAt, out var shortMembers))
                {
                    var dungeon = _catalog.Dungeons[dungeonId];
                    var cost = DungeonDifficultyRules.EnergyCost(_spec.Difficulty);
                    var msg = shortMembers.Count > 0
                        ? $"成员 {string.Join("、", shortMembers)} 体力不足（需 {cost} 点），已平滑结束连续挑战 {dungeon.Name}。"
                        : $"队内已无足够体力的付费成员，已平滑结束连续挑战 {dungeon.Name}。";
                    foreach (var collector in _collectors)
                        collector.Events.Add(new SimulationEvent(endAt, "dungeon.energy_insufficient", msg, _spec.ActionId));
                    _naturalEndReason = "dungeon-energy-insufficient";
                }
            }
        }
        FlushBattle();
        SynchronizeViews();
        return next;
    }

    /// <summary>在秘境开局边界原子扣减全部非助战付费成员体力；任一不足则记录自然结束原因并返回 false。</summary>
    private bool TryChargeDungeonStartEnergy(string dungeonId, DateTimeOffset at)
    {
        var dungeon = _catalog.Dungeons[dungeonId];
        var cost = DungeonDifficultyRules.EnergyCost(_spec.Difficulty);
        var nowUnix = ToUnix(at);
        if (!HasSufficientEnergyForNextDungeonRun(dungeonId, at, out var shortMembers))
        {
            var msg = shortMembers.Count > 0
                ? $"成员 {string.Join("、", shortMembers)} 体力不足（需 {cost} 点），无法开启 {dungeon.Name}。"
                : $"队内缺少付费成员，无法开启 {dungeon.Name}。";
            foreach (var collector in _collectors)
                collector.Events.Add(new SimulationEvent(at, "dungeon.energy_insufficient", msg, _spec.ActionId));
            _naturalEndReason = "dungeon-energy-insufficient";
            return false;
        }
        var diffName = DungeonDifficultyRules.DisplayName(_spec.Difficulty);
        for (var i = 0; i < _members.Length; i++)
        {
            if (_spec.Members[i].IsYuanshen) continue;
            if (_spec.Members[i].AssistMode)
            {
                _collectors[i].Events.Add(new SimulationEvent(at, "dungeon.started",
                    $"以助战身份踏入 {dungeon.Name}（{diffName}），不消耗体力且不获得收益。", _spec.ActionId));
                continue;
            }
            var charge = _spec.HasYuanshen(i) ? cost * 2 : cost;
            if (!DungeonEnergyRules.TryConsume(_memberTiliValues[i], _memberTiliUpdatedAt[i], charge, nowUnix,
                    out var nextVal, out var nextAt))
                throw new DomainException(DomainErrorCode.InvariantViolation, "秘境开局校验通过但体力扣费失败。");
            _memberTiliValues[i] = nextVal;
            _memberTiliUpdatedAt[i] = nextAt;
            _collectors[i].Events.Add(new SimulationEvent(at, "dungeon.started",
                $"消耗 {charge} 点体力，踏入 {dungeon.Name}（{diffName}）！", _spec.ActionId));
        }
        return true;
    }

    /// <summary>校验队内至少存在一名非助战付费成员且所有付费成员当前体力均满足本难度消耗。</summary>
    private bool HasSufficientEnergyForNextDungeonRun(string dungeonId, DateTimeOffset at, out List<string> insufficientMembers)
    {
        insufficientMembers = [];
        var cost = DungeonDifficultyRules.EnergyCost(_spec.Difficulty);
        var nowUnix = ToUnix(at);
        var paidCount = 0;
        for (var i = 0; i < _members.Length; i++)
        {
            if (_spec.Members[i].IsYuanshen || _spec.Members[i].AssistMode) continue;
            paidCount++;
            var current = DungeonEnergyRules.Compute(_memberTiliValues[i], _memberTiliUpdatedAt[i], nowUnix).Current;
            if (current < (_spec.HasYuanshen(i) ? cost * 2 : cost)) insufficientMembers.Add(_spec.Members[i].DisplayName);
        }
        return paidCount > 0 && insufficientMembers.Count == 0;
    }

    /// <summary>导出唯一可恢复状态；全部成员的血蓝/技能镜像位于同一远征态中。</summary>
    public ActionParticipationSessionDocument Export()
    {
        FlushBattle();
        return new(_normalSpec, _catalog.Fingerprint, ToUnix(_advancedAt), _sequence, _duelOrigin ?? Action.Expedition,
            Canonical.Combat.Skills, Canonical.Combat.Buffs,
            _members.Select(member => member.Resources.RegenCarrySeconds).ToArray(), Action.CompletedRepeats,
            StatsDocuments(Canonical.Duel.ReportFor(Action.Id)!.CombatStats),
            _members.Select(member => new SessionMemberMana(member.Resources.JindanMana, member.Resources.FabaoMana)).ToArray(),
            _endsAt, _consumables?.ToArray(),
            _inventoryMode, _modeSince, _nextConsumableEvaluation, _offlineBatchBoundary,
            _offlineReserves.Where(pair => pair.Value > 0).OrderBy(pair => pair.Key.MemberIndex)
                .ThenBy(pair => pair.Key.Asset.ItemId.Value, StringComparer.Ordinal)
                .ThenBy(pair => pair.Key.Asset.Variant, StringComparer.Ordinal)
                .Select(pair => new SessionConsumableBalance(pair.Key.MemberIndex, pair.Key.Asset.ItemId.Value,
                    pair.Key.Asset.Variant, pair.Value)).ToArray(),
            _spec.DungeonId is not null ? _memberTiliValues.ToArray() : null,
            _spec.DungeonId is not null ? _memberTiliUpdatedAt.ToArray() : null,
            Canonical.Duel.EncounterCharges, Canonical.Duel.CooldownUntilUnixSeconds,
            _duelOrigin is null ? null : _members.Select(m => m.Actions[0].Expedition!.Duel!).ToArray(),
            _spec.PvpEnabled ? _members.Select(m => m.Duel.StagedItems.ToArray()).ToArray() : null,
            _duelOrigin is null ? 0 : Action.Expedition!.BattleElapsedSeconds)
        {
            DuelSeekReady = _duelSeekReady && _endsAt is null && Action.Expedition?.Phase == CombatExpeditionPhase.Combat
        };
    }

    /// <summary>读取成员展示投影，不推进时钟或产生结算。</summary>
    public CombatExpeditionState ProjectFor(PlayerId playerId)
    {
        var index = _spec.SelfIndexOf(playerId);
        if (index < 0) throw new DomainException(DomainErrorCode.NotFound, "玩家不在会话中。");
        FlushBattle();
        if (_duelOrigin is not null) return _members[index].Actions[0].Expedition!;
        return ProjectExpedition(Action.Expedition!, index);
    }

    /// <summary>从唯一累计账本读取成员视角，供宿主在消费紧凑 inbox 时装配当前展示。</summary>
    public IReadOnlyList<CombatUnitStatDocument> ProjectCombatStatsFor(PlayerId playerId)
    {
        var index = _spec.SelfIndexOf(playerId);
        if (index < 0) throw new DomainException(DomainErrorCode.NotFound, "玩家不在会话中。");
        return ProjectStats(StatsDocuments(Canonical.Duel.ReportFor(Action.Id)!.CombatStats), index);
    }

    /// <summary>从检查点读取成员展示，不依赖当前配表，允许旧指纹终态装配收件箱。</summary>
    public static CombatExpeditionState ProjectFor(ActionParticipationSessionDocument document, PlayerId playerId)
    {
        ValidateCheckpoint(document);
        var index = document.Spec.SelfIndexOf(playerId);
        if (index < 0) throw new DomainException(DomainErrorCode.NotFound, "玩家不在会话中。");
        if (document.DuelPlaybacks is not null) return DuelView(document, index);
        return ProjectExpedition(document.Expedition!, index, document.Spec.Members[0], document.MemberMana[0], document.Skills, document.Buffs);
    }

    /// <summary>从检查点累计账本读取成员视角，不恢复或推进战斗。</summary>
    public static IReadOnlyList<CombatUnitStatDocument> ProjectCombatStatsFor(
        ActionParticipationSessionDocument document, PlayerId playerId)
    {
        ValidateCheckpoint(document);
        var index = document.Spec.SelfIndexOf(playerId);
        if (index < 0) throw new DomainException(DomainErrorCode.NotFound, "玩家不在会话中。");
        return ProjectStats(document.CombatStats, index);
    }

    private void FlushBattle()
    {
        if (_battle is null) return;
        Action.Expedition = CombatActionRules.CaptureCombatState(_battle, Action.Expedition!);
        ExitBattleResources(_battle);
        Canonical.Resources.Hitpoints = _battle.Player.Hitpoints;
        Canonical.Resources.Manapoints = _battle.Player.Manapoints;
        Canonical.Combat.Skills = PlayerCombatSkillState.FromCombatant(_battle.Player, _battle.ElapsedSeconds);
        Canonical.Combat.Buffs = PlayerCombatBuffState.FromCombatant(_battle.Player, _battle.ElapsedSeconds);
    }

    private void SynchronizeViews()
    {
        if (_duelOrigin is not null) return;
        var canonical = Action.Expedition!;
        // 搜寻、全队复活、斗法退场都会重建盟友镜像，统一用个人余额覆盖上一波战斗快照。
        if (canonical.Phase != CombatExpeditionPhase.Combat && canonical.Allies is { } allies)
        {
            ExpeditionAllyState[]? updated = null;
            for (var i = 0; i < allies.Count; i++)
            {
                var ally = allies[i];
                var member = _members[ally.MemberIndex];
                var frozen = _spec.Members[ally.MemberIndex];
                var state = ally.State;
                if (state.JindanMana == member.Resources.JindanMana && state.FabaoMana == member.Resources.FabaoMana
                    && state.MaxJindanMana == frozen.MaxJindanMana && state.FabaoItemId == frozen.FabaoItemId
                    && state.FabaoEnhancementLevel == frozen.FabaoEnhancementLevel
                    && state.FabaoPaidMana == 0 && state.FabaoBellCarry == 0) continue;
                updated ??= allies.ToArray();
                updated[i] = ally with { State = state with
                {
                    JindanMana = member.Resources.JindanMana, MaxJindanMana = frozen.MaxJindanMana,
                    FabaoMana = member.Resources.FabaoMana, FabaoItemId = frozen.FabaoItemId,
                    FabaoEnhancementLevel = frozen.FabaoEnhancementLevel,
                    FabaoPaidMana = 0, FabaoBellCarry = 0
                } };
            }
            if (updated is not null) canonical = canonical with { Allies = updated };
        }
        for (var i = 0; i < _members.Length; i++)
        {
            var member = _members[i];
            member.LastSimulatedAt = _advancedAt;
            var action = member.Actions[0];
            var view = ProjectExpedition(canonical, i);
            action.Expedition = view;
            action.ProgressSeconds = Action.ProgressSeconds;
            action.CompletedRepeats = Action.CompletedRepeats;
            if (i == 0) continue;
            member.Resources.Hitpoints = view.PlayerHitpoints;
            member.Resources.Manapoints = view.PlayerManapoints;
            member.Combat.Skills = canonical.Allies!.First(ally => ally.MemberIndex == i).CombatSkills
                ?? _spec.Members[i].CombatSkills ?? PlayerCombatSkillState.Empty;
            member.Combat.Buffs = canonical.Allies!.First(ally => ally.MemberIndex == i).CombatBuffs
                ?? _spec.Members[i].CombatBuffs ?? PlayerCombatBuffState.Empty;
        }
    }

    private CombatExpeditionState ProjectExpedition(CombatExpeditionState canonical, int memberIndex)
        => ProjectExpedition(canonical, memberIndex, _spec.Members[0],
            new(Canonical.Resources.JindanMana, Canonical.Resources.FabaoMana), Canonical.Combat.Skills, Canonical.Combat.Buffs);

    /// <summary>把队长视角的共享远征状态重标为指定成员视角（将该成员置为 Self，队长移入 Allies 列表并重映射 Buff 来源）。</summary>
    private static CombatExpeditionState ProjectExpedition(CombatExpeditionState canonical, int memberIndex,
        ActionParticipantSnapshot canonicalSpec, SessionMemberMana leaderMana, PlayerCombatSkillState canonicalSkills,
        PlayerCombatBuffState canonicalBuffs)
    {
        if (memberIndex == 0) return canonical;
        var self = canonical.Allies!.First(ally => ally.MemberIndex == memberIndex);
        var previousSelf = canonical.PlayerState ?? new CombatantSnapshot(canonical.PlayerHitpoints,
            canonical.PlayerManapoints, canonical.PlayerNextAttackAtSeconds, canonical.PlayerAttackCount,
            canonical.PlayerThreat, RespawnAtSeconds: canonical.PlayerRespawnAtSeconds)
        {
            JindanMana = leaderMana.JindanMana, MaxJindanMana = canonicalSpec.MaxJindanMana,
            FabaoMana = leaderMana.FabaoMana, FabaoItemId = canonicalSpec.FabaoItemId,
            FabaoEnhancementLevel = canonicalSpec.FabaoEnhancementLevel
        };
        var projectedLeader = ProjectSnapshot(previousSelf, memberIndex);
        var inCombat = canonical.Phase == CombatExpeditionPhase.Combat;
        var leaderPendingAbility = inCombat
            && projectedLeader.PendingSkillIndex >= 0 && projectedLeader.PendingSkillIndex < canonicalSpec.Skills.Count
            && canonicalSpec.Skills[projectedLeader.PendingSkillIndex].Ability.TryGetProperty("id", out var leaderSkillIdEl)
            ? leaderSkillIdEl.GetString()
            : null;
        var leaderPendingDuration = inCombat ? projectedLeader.PendingActionDurationSeconds : 0;
        if (inCombat && leaderPendingDuration == 0)
        {
            var leaderActionPoints = canonicalSpec.Stats.ActionSpeedPoints
                + CombatantState.SumBuffEffect(projectedLeader.Buffs, BuffEffectChannel.ActionSpeedPoints);
            if (projectedLeader.PendingSkillIndex >= 0 && projectedLeader.PendingSkillIndex < canonicalSpec.Skills.Count
                && canonicalSpec.Skills[projectedLeader.PendingSkillIndex].Ability.TryGetProperty("castMilliseconds", out var castEl)
                && castEl.TryGetDouble(out var castMs) && castMs > 0)
            {
                var ability = canonicalSpec.Skills[projectedLeader.PendingSkillIndex].Ability;
                var actionPoints = CombatTraitRules.ResolveBattleActionSpeed(leaderActionPoints,
                    projectedLeader.Traits.Ids, projectedLeader.Traits.Levels,
                    DeterministicCombatEngine.AbilityNumber(ability, "cooldownMilliseconds"));
                leaderPendingDuration = castMs / 1000d * PercentValue.Multiplier(actionPoints, PercentCurveMode.NonLinear);
            }
            else
            {
                leaderPendingDuration = canonicalSpec.Stats.AttackIntervalSeconds
                    * PercentValue.Multiplier(
                        canonicalSpec.Stats.AttackSpeedPoints + CombatantState.SumBuffEffect(projectedLeader.Buffs, BuffEffectChannel.AttackSpeedPoints),
                        PercentCurveMode.NonLinear)
                    * PercentValue.Multiplier(CombatTraitRules.ResolveBattleActionSpeed(leaderActionPoints,
                        projectedLeader.Traits.Ids, projectedLeader.Traits.Levels, 0),
                        PercentCurveMode.NonLinear);
            }
        }
        var others = canonical.Allies!
            .Where(ally => ally.MemberIndex != memberIndex)
            .Select(ally => ally with { State = ProjectSnapshot(ally.State, memberIndex) })
            .ToList();
        others.Add(new(0, projectedLeader,
            PendingAbilityId: leaderPendingAbility,
            PendingActionDurationSeconds: leaderPendingDuration,
            CombatSkills: canonicalSkills,
            CombatBuffs: canonicalBuffs));
        others.Sort((left, right) => left.MemberIndex.CompareTo(right.MemberIndex));
        return canonical with
        {
            SelfIndex = memberIndex,
            PlayerHitpoints = self.State.Hitpoints,
            PlayerManapoints = self.State.Manapoints,
            PlayerNextAttackAtSeconds = self.State.NextAttackAtSeconds,
            PlayerAttackCount = self.State.AttackCount,
            PlayerThreat = self.State.Threat,
            PlayerState = canonical.Phase == CombatExpeditionPhase.Combat ? ProjectSnapshot(self.State, memberIndex) : null,
            PlayerRespawnAtSeconds = canonical.Phase is CombatExpeditionPhase.Combat
                or CombatExpeditionPhase.InitialSearch or CombatExpeditionPhase.Search
                ? self.State.RespawnAtSeconds
                : null,
            Allies = others,
            Enemies = canonical.Enemies?.Select(enemy => enemy with { State = ProjectSnapshot(enemy.State, memberIndex) }).ToArray()
        };
    }

    /// <summary>按指定成员视角克隆只读战斗快照用于成员结算；该投影永不进入战斗推进，不消耗随机流。</summary>
    private CombatEncounterState ProjectBattle(CombatEncounterState canonical, int memberIndex)
    {
        var encounter = CombatEncounterState.RestoreAllied(canonical.EncounterId, canonical.Seed,
            _spec.Members.Select(member => new CombatantTemplate(member.Stats, member.Skills)).ToArray(),
            canonical.PlayerAllies.Take(canonical.MemberCount).Select(unit => ProjectSnapshot(CombatEncounterState.Snapshot(unit), memberIndex)).ToArray(), memberIndex,
            canonical.Enemies.Select(enemy => new CombatantTemplate(enemy.Stats, enemy.Skills)).ToArray(),
            canonical.Enemies.Select(enemy => ProjectSnapshot(CombatEncounterState.Snapshot(enemy), memberIndex)).ToArray(), canonical.ElapsedSeconds,
            canonical.Outcome, canonical.Sequence, canonical.PlayerRespawnSeconds, canonical.WipeEndsBattle);
        for (var i = 0; i < encounter.Enemies.Count; i++)
            encounter.Enemies[i].DefinitionId = canonical.Enemies[i].DefinitionId;
        return encounter;
    }

    /// <summary>按成员视角重映射单位快照中 Buff 的周期伤害来源标识（SourceUnitId），保证跨成员离线/重放恢复时能定位到对应战斗单位。</summary>
    private static CombatantSnapshot ProjectSnapshot(CombatantSnapshot snapshot, int memberIndex)
    {
        if (memberIndex == 0) return snapshot;
        if (snapshot.Summons is { Length: > 0 } summons)
            snapshot = snapshot with { Summons = summons.Select(summon => summon with
                { State = ProjectSnapshot(summon.State, memberIndex) }).ToArray() };
        if (snapshot.Buffs is not { Count: > 0 } buffs) return snapshot;
        CombatBuffState[]? remapped = null;
        for (var i = 0; i < buffs.Count; i++)
        {
            var buff = buffs[i];
            if (buff.SourceUnitId is null) continue;
            var projectedSource = ProjectUnitKey(buff.SourceUnitId, memberIndex);
            if (projectedSource == buff.SourceUnitId) continue;
            if (remapped is null)
            {
                remapped = new CombatBuffState[buffs.Count];
                for (var j = 0; j < i; j++) remapped[j] = buffs[j];
            }
            remapped[i] = buff with { SourceUnitId = projectedSource };
        }
        if (remapped is null) return snapshot;
        for (var i = 0; i < remapped.Length; i++)
            remapped[i] ??= buffs[i];
        return snapshot with { Buffs = remapped };
    }

    /// <summary>把共享战斗推进结果中的事件单位键与死亡/复活时间戳重标为指定成员的本人/队友视角。</summary>
    private static CombatAdvanceResult ProjectResult(CombatAdvanceResult canonical, int memberIndex)
    {
        var deaths = (canonical.AllyDeathMarks ?? []).ToList();
        deaths.AddRange((canonical.PlayerDeathTimestamps ?? []).Select(at => (0, at)));
        var respawns = (canonical.AllyRespawnMarks ?? []).ToList();
        respawns.AddRange((canonical.PlayerRespawnTimestamps ?? []).Select(at => (0, at)));
        return canonical with
        {
            Events = canonical.Events.Select(frame => frame with
            {
                AttackerId = ProjectUnitKey(frame.AttackerId, memberIndex),
                TargetId = ProjectUnitKey(frame.TargetId, memberIndex)
            }).ToArray(),
            PlayerDeathTimestamps = deaths.Where(mark => mark.MemberIndex == memberIndex).Select(mark => mark.AtSeconds).ToArray(),
            PlayerRespawnTimestamps = respawns.Where(mark => mark.MemberIndex == memberIndex).Select(mark => mark.AtSeconds).ToArray(),
            AllyDeathMarks = deaths.Where(mark => mark.MemberIndex != memberIndex).OrderBy(mark => mark.AtSeconds).ToArray(),
            AllyRespawnMarks = respawns.Where(mark => mark.MemberIndex != memberIndex).OrderBy(mark => mark.AtSeconds).ToArray()
        };
    }

    private static string ProjectUnitKey(string key, int memberIndex)
    {
        var index = key == "player" ? 0
            : key.StartsWith("ally:", StringComparison.Ordinal) && int.TryParse(key.AsSpan(5), out var ally) ? ally : -1;
        return index < 0 ? key : index == memberIndex ? "player" : $"ally:{index}";
    }

    private static CombatUnitStatDocument[] ProjectStats(IReadOnlyList<CombatUnitStatDocument> stats, int memberIndex)
        => stats.Select(row =>
        {
            var key = ProjectUnitKey(row.UnitKey, memberIndex);
            return row with { UnitKey = key, Kind = CombatUnitStatsBook.KindOf(key) };
        }).ToArray();

    private static CombatUnitStatDocument[] StatsDocuments(CombatUnitStatsBook book)
        => book.Entries.Select(CombatUnitStatsBook.ToDocument).ToArray();

    private static DateTimeOffset FromUnix(double seconds)
        => DateTimeOffset.FromUnixTimeMilliseconds(checked((long)Math.Round(seconds * 1000d)));
    private static double ToUnix(DateTimeOffset at) => at.ToUnixTimeMilliseconds() / 1000d;

    private sealed class SettlementCollector : IPlayerStatsSink
    {
        public readonly List<ActionParticipationTimedStats> Stats = [];
        public readonly Dictionary<AssetKey, double> Assets = [];
        public double DuelCooldownUntil;
        public DuelBattleRecordDocument? DuelRecord;
        public SimulationEngine.SimulationEventTail Events = new();

        public void Record(IPlayerResourceContext player, Guid? actionInstanceId, double atUnixSeconds,
            in PlayerStatsDelta delta)
        {
            // 容器只投递原始份额：个人修为瓶颈、底蕴兑换和升级记录须在成员单写者内结算。
            Stats.Add(new(atUnixSeconds, delta with { Experience = 0, Foundation = 0, LevelUp = null }));
            ActionReportBook.RecordActionStats(player, actionInstanceId, atUnixSeconds, delta);
        }

        public void Add(ActionMutationBatch mutation, PlayerId playerId, bool includeAssets = true)
        {
            Events.Fold(mutation.DroppedEventCount);
            // 自动使用的实扣走会话钱包和个人统计，收件箱日志只需完整文案，不重复序列化 ItemId 键字典。
            foreach (var entry in mutation.Events)
                Events.Add(entry is { Code: "auto-use.activated", ItemDeltas: not null } ? entry with { ItemDeltas = null } : entry);
            if (!includeAssets) return;
            foreach (var delta in mutation.ToAssetDeltas(playerId, sortByItem: false))
                Assets[delta.Asset] = Assets.GetValueOrDefault(delta.Asset) + delta.QuantityDelta;
        }

        public void Reset()
        {
            Stats.Clear();
            Assets.Clear();
            DuelCooldownUntil = 0;
            DuelRecord = null;
            Events = new();
        }
    }
}

using System.Text.Json;
using DaoHua.Ecs.Components;
using DaoHua.Ecs.Systems;
using Domain.Combat;
using Domain.Common;
using Domain.Economy;
using Domain.GameData;
using Domain.Player;
using Domain.Simulation;
using YuoCore.Ecs;
using static DaoHua.Ecs.SimulationEngine;

namespace DaoHua.Ecs.Combat;

/// <summary>
/// 边界唤醒相位 Tag：在推进窗口起点或每个自然边界终局裁决落地后折叠事实增量，
/// 将变化通道投递给技能条件缓存，并唤醒所属玩法的即时消耗品级联判定。
/// </summary>
internal interface ICombatBoundaryWakePhase : ISystemTag;

/// <summary>只复用同一推进窗口内未变化的条件定义。是否满足条件仍由实时战态决定。</summary>
internal sealed class CombatConsumableSubscriptions
{
    private readonly record struct Entry(IReadOnlyList<JsonElement> Triggers, SlotWakeMask Mask, bool CastingThreshold);
    private Entry[] _slots = [];

    internal (SlotWakeMask Mask, bool CastingThreshold) Resolve(int index, int count, IReadOnlyList<JsonElement> triggers)
    {
        if (triggers.Count == 0) return default;
        if (index >= _slots.Length) Array.Resize(ref _slots, count);
        ref var current = ref _slots[index];
        if (!ReferenceEquals(current.Triggers, triggers))
            current = new(triggers, TriggerWakePlanner.ResolveMask(triggers, selfInEnemies: false),
                SkillTriggerEvaluator.HasCastingRemainingCondition(triggers));
        return (current.Mask, current.CastingThreshold);
    }
}

/// <summary>
/// 单次战斗推进窗口的事实追踪与业务唤醒适配器。
/// 内部以强类型成员区分单人正式分片、组队参与会话与离线模拟窗口三类消费者，不捕获闭包委托。
/// </summary>
internal sealed class CombatBoundaryWakeWindow
{
    private readonly CombatFactTracker _tracker;
    private readonly EcsActionExecutionComponent? _solo;
    private readonly CombatConsumableSubscriptions? _subscriptions;
    private readonly ParticipationSessionTags? _partyTags;
    private readonly ReferenceCombatConsumableWindow? _simulation;
    private readonly DateTimeOffset _wallStart;
    private readonly double _battleStart;
    private UnitChannel[] _accAllies = [];
    private UnitChannel[] _accEnemies = [];
    private UnitChannel _accAllyUnion;
    private UnitChannel _accEnemyUnion;
    private BattleFact _accFacts;
    private bool _accIsFull;

    /// <summary>为单人常驻 ECS 行动分片创建边界唤醒窗口。</summary>
    internal CombatBoundaryWakeWindow(CombatEncounterState battle, EcsActionExecutionComponent solo)
        : this(battle) => (_solo, _subscriptions) = (solo, new CombatConsumableSubscriptions());

    /// <summary>为组队参与会话创建边界唤醒窗口。</summary>
    internal CombatBoundaryWakeWindow(CombatEncounterState battle, ParticipationSessionTags partyTags,
        DateTimeOffset wallStart) : this(battle) => (_partyTags, _wallStart) = (partyTags, wallStart);

    /// <summary>为离线模拟推进入口创建边界唤醒窗口。</summary>
    internal CombatBoundaryWakeWindow(CombatEncounterState battle, ReferenceCombatConsumableWindow simulation,
        DateTimeOffset wallStart) : this(battle) => (_simulation, _wallStart) = (simulation, wallStart);

    private CombatBoundaryWakeWindow(CombatEncounterState battle)
    {
        _tracker = new(battle);
        _battleStart = battle.ElapsedSeconds;
    }

    /// <summary>标记发生过外部事实变化（如钱包库存或外部装备变动），合并入下一次边界增量唤醒。</summary>
    internal void MarkExternal() => _tracker.MarkExternal();

    /// <summary>只读预估单人战斗中「剩余读条时间」消耗品最早唤醒时刻（战斗时钟秒），供在线推送调度器合并边界。</summary>
    internal static double PeekNextSoloConsumableWakeSeconds(
        IPlayerResourceContext player,
        GameDataCatalog catalog,
        CombatEncounterState battle,
        double nowUnix,
        IReadOnlyDictionary<AssetKey, double>? assetBalances = null)
        => ActionExecutionRules.NextSoloConsumableCastingWakeSeconds(
            player, catalog, wallet: null, battle, nowUnix, assetBalances: assetBalances);

    /// <summary>查询所属玩法中配置了「剩余读条时间」条件的消耗品最早阈值跨越唤醒时刻（战斗时钟秒）；无相关配置返回 +∞。</summary>
    internal double NextConsumableCastingWakeSeconds(CombatEncounterState battle)
    {
        if (battle.Outcome != CombatOutcome.Running) return double.PositiveInfinity;
        if (_solo is { } solo)
        {
            if (battle.Player.IsTimeFrozen) return double.PositiveInfinity;
            var nowUnix = EcsActionSession.CombatBoundaryAt(solo, battle.ElapsedSeconds).ToUnixTimeMilliseconds() / 1000d;
            return ActionExecutionRules.NextSoloConsumableCastingWakeSeconds(
                solo.Player, solo.Catalog, solo.WorkingWallet, battle, nowUnix, subscriptions: _subscriptions);
        }
        var atUnix = _wallStart.AddSecondsExact(battle.ElapsedSeconds - _battleStart).ToUnixTimeMilliseconds() / 1000d;
        if (_partyTags?.Engine is { } party) return party.NextConsumableCastingWakeSeconds(battle, atUnix);
        if (_simulation is { } sim)
        {
            if (battle.Player.IsTimeFrozen) return double.PositiveInfinity;
            return sim.NextCastingWakeSeconds(battle, atUnix);
        }
        return double.PositiveInfinity;
    }

    /// <summary>通用单位级时间冻结（如「归寂」）推进时钟时，按被冻结成员粒度顺延战斗自动用品槽、持续扣减游标与符箓冷却。</summary>
    internal void ShiftFrozenPlayerConsumableCooldowns(double dt, int allyIndex = -1, bool isSelf = true)
    {
        if (dt <= 0) return;
        if (_partyTags?.Engine is { } party && allyIndex >= 0)
        {
            party.ShiftFrozenMemberConsumableCooldowns(allyIndex, dt);
            return;
        }
        if (!isSelf) return;
        if (_solo is not null) _solo.BattleSustainedDrainedUntil += dt;
        if (_simulation is not null) _simulation.SustainedDrainedUntil += dt;
        IPlayerResourceContext? player = (IPlayerResourceContext?)_solo?.Player ?? _simulation?.Player;
        if (player is null) return;
        var slotsChanged = false;
        for (var i = 0; i < player.Settings.AutoUseSlots.Count; i++)
        {
            var slot = player.Settings.AutoUseSlots[i];
            if (slot.CooldownUntilUnixSeconds > 0
                && string.Equals(slot.ActionType, AutoUseBar.Combat, StringComparison.OrdinalIgnoreCase))
            {
                player.Settings.AutoUseSlots[i] = slot with { CooldownUntilUnixSeconds = slot.CooldownUntilUnixSeconds + dt };
                slotsChanged = true;
            }
        }
        if (slotsChanged) player.MarkDirty(PlayerSectionKind.Settings);
        if (player.Combat.TalismanCooldowns.Count > 0)
        {
            var keys = player.Combat.TalismanCooldowns.Keys.ToArray();
            for (var i = 0; i < keys.Length; i++)
            {
                if (player.Combat.TalismanCooldowns[keys[i]] > 0)
                    player.Combat.TalismanCooldowns[keys[i]] += dt;
            }
            player.MarkDirty(PlayerSectionKind.Combat);
        }
    }

    /// <summary>计算自上次采样以来的战斗事实增量，折叠进双方单位的技能唤醒位，再驱动对应玩法的消耗品级联。</summary>
    /// <summary>即时采样并折叠当前边界内的战斗事实增量进双方单位技能唤醒位，同时按位并集累积供边界末尾消耗品唤醒消费。</summary>
    internal void FoldFacts(CombatEncounterState battle)
    {
        var delta = _tracker.Advance(battle);
        FoldSide(battle.PlayerAllies, delta.Allies, in delta);
        FoldSide(battle.Enemies, delta.Enemies, in delta);
        if (delta.IsFull) _accIsFull = true;
        if (delta.Allies is { } da)
        {
            if (_accAllies.Length < da.Length) Array.Resize(ref _accAllies, da.Length);
            for (var i = 0; i < da.Length; i++) _accAllies[i] |= da[i];
        }
        if (delta.Enemies is { } de)
        {
            if (_accEnemies.Length < de.Length) Array.Resize(ref _accEnemies, de.Length);
            for (var i = 0; i < de.Length; i++) _accEnemies[i] |= de[i];
        }
        _accAllyUnion |= delta.AllyUnion;
        _accEnemyUnion |= delta.EnemyUnion;
        _accFacts |= delta.Facts;
    }

    private CombatFactDelta DrainAccumulatedDelta(int allyCount, int enemyCount)
    {
        if (_accIsFull)
        {
            Array.Clear(_accAllies);
            Array.Clear(_accEnemies);
            _accAllyUnion = UnitChannel.None;
            _accEnemyUnion = UnitChannel.None;
            _accFacts = BattleFact.None;
            _accIsFull = false;
            return CombatFactDelta.Full;
        }
        if (_accAllies.Length != allyCount) Array.Resize(ref _accAllies, allyCount);
        if (_accEnemies.Length != enemyCount) Array.Resize(ref _accEnemies, enemyCount);
        var result = new CombatFactDelta
        {
            Allies = _accAllies,
            Enemies = _accEnemies,
            AllyUnion = _accAllyUnion,
            EnemyUnion = _accEnemyUnion,
            Facts = _accFacts,
        };
        // 转移本次只读借用。级联期间若再次采样，将写入另一份累计区。
        _accAllies = [];
        _accEnemies = [];
        _accAllyUnion = UnitChannel.None;
        _accEnemyUnion = UnitChannel.None;
        _accFacts = BattleFact.None;
        return result;
    }

    internal void Wake(CombatPhaseContext context)
    {
        var battle = context.Encounter;
        FoldFacts(battle);
        var delta = DrainAccumulatedDelta(battle.PlayerAllies.Count, battle.Enemies.Count);
        try
        {
            if (_solo is { } solo)
            {
                CombatPveConsumableSystem.Wake(solo, battle, EcsActionSession.CombatBoundaryAt(solo, battle.ElapsedSeconds), delta, _subscriptions);
            }
            else
            {
                var at = _wallStart.AddSecondsExact(battle.ElapsedSeconds - _battleStart);
                if (_partyTags is { } tags) tags.Engine.EvaluateConsumableCascade(at, tags, delta);
                else _simulation!.AfterBoundary(at, battle, in delta, context.BoundaryActed);
            }
        }
        finally
        {
            ReturnBuffer(ref _accAllies, delta.Allies);
            ReturnBuffer(ref _accEnemies, delta.Enemies);
        }
        context.BoundaryActed = false;
    }

    private static void ReturnBuffer(ref UnitChannel[] accumulated, UnitChannel[]? borrowed)
    {
        // 同步 Tag 结束才回收。若嵌套采样已累积下一批事实，就不能清掉或替换它。
        if (borrowed is null || accumulated.Length != 0) return;
        Array.Clear(borrowed);
        accumulated = borrowed;
    }

    private static void FoldSide(IReadOnlyList<CombatantState> units, UnitChannel[]? selfDelta, in CombatFactDelta delta)
    {
        if (selfDelta is null) return;
        for (var i = 0; i < selfDelta.Length && i < units.Count; i++)
        {
            if (units[i].SkillWakePending is not { } pending) continue;
            var folded = new SlotWakeMask
            {
                Self = selfDelta[i],
                AllySide = delta.AllyUnion,
                EnemySide = delta.EnemyUnion,
                Facts = delta.Facts
            };
            for (var s = 0; s < pending.Length; s++) pending[s] = pending[s].Union(folded);
        }
    }
}

/// <summary>消费 <see cref="ICombatBoundaryWakePhase"/>，在遭遇宿主实体上执行边界事实折叠与消耗品级联唤醒。</summary>
[SystemOrder(100)]
internal sealed class CombatBoundaryWakeSystem : YuoSystem<CombatEncounterComponent>, ICombatBoundaryWakePhase
{
    /// <summary>调用当前相位上下文绑定的唤醒窗口并回执完成。</summary>
    public override void Run(CombatEncounterComponent host)
    {
        var context = host.PhaseContext!;
        context.BoundaryWake!.Wake(context);
        context.PhaseConsumed = true;
    }
}

/// <summary>
/// 离线模拟推进入口的即时消耗品差量与面板修订窗口：记录资产变动差量并在真实出手边界后按修订号重算玩家面板。
/// 正式常驻分片使用自身工作钱包，不经过本窗口。
/// </summary>
internal sealed class ReferenceCombatConsumableWindow(PlayerAggregate player, GameDataCatalog catalog,
    AssetWallet wallet, SimulationEngine.LiveCombatBattle? live, bool panelFrozen, SimulationEventTail events,
    Dictionary<AssetKey, double> deltas, Guid actionInstanceId, ActionId actionId, double initialBattleSeconds)
{
    private readonly CombatConsumableSubscriptions _subscriptions = new();

    /// <summary>本窗口内已对持续消耗品槽完成时长扣减的战斗内时钟游标。</summary>
    internal double SustainedDrainedUntil { get; set; } = initialBattleSeconds;
    /// <summary>离线模拟窗口关联的玩家聚合，供时间冻结顺延消耗品冷却。</summary>
    internal PlayerAggregate Player => player;

    /// <summary>查询离线模拟窗口中消耗品「剩余读条时间」条件最早阈值跨越时刻（战斗时钟秒）。</summary>
    internal double NextCastingWakeSeconds(CombatEncounterState battle, double nowUnix)
        => ActionExecutionRules.NextSoloConsumableCastingWakeSeconds(player, catalog, wallet, battle, nowUnix, deltas, subscriptions: _subscriptions);

    /// <summary>以双向级联循环（上限 256 趟防异常配表死循环）依次评估持续消耗品耗尽补能与即时消耗品触发，并累加资产差量。</summary>
    internal void Evaluate(DateTimeOffset at, CombatEncounterState battle, CombatFactDelta? wake = null)
    {
        for (var pass = 0; pass < 256; pass++)
        {
            var progressed = false;
            var pendingBattleSeconds = Math.Max(0, battle.ElapsedSeconds - SustainedDrainedUntil);
            if (!panelFrozen && CombatActionRules.HasRechargeableCombatSustainedCandidate(player, catalog, battle, pendingBattleSeconds))
            {
                Dictionary<AssetKey, double>? sustainedDeltas = deltas;
                SimulationEventTail? eventTail = events;
                var recharged = CombatSustainedItemSystem.Apply(null, player, catalog, wallet, battle,
                    actionInstanceId, actionId, at, ref sustainedDeltas, ref eventTail, pendingBattleSeconds);
                SustainedDrainedUntil = battle.ElapsedSeconds;
                if (recharged)
                    progressed = true;
            }
            // 首趟且持续槽未注入新状态时按边界事实增量定向唤醒；后续趟为级联自触发，执行全量条件复查。
            var spent = ActionExecutionRules.ActivateInstantConsumables(player, catalog, wallet, at, events, out var activated, live, battle, deltas,
                pass == 0 && !progressed ? wake : null, _subscriptions);
            for (var i = 0; i < spent.Count; i++)
            {
                var delta = spent[i];
                deltas[delta.Asset] = deltas.GetValueOrDefault(delta.Asset) + delta.QuantityDelta;
            }
            if (!progressed && !activated) break;
        }
    }

    /// <summary>自然边界落地后先按事实增量求值消耗品；若发生过实际出手且属性输入修订号推进，则刷新面板并同步触发器面。</summary>
    internal void AfterBoundary(DateTimeOffset at, CombatEncounterState battle, in CombatFactDelta delta, bool acted)
    {
        Evaluate(at, battle, delta);
        // 与正式管线可见步对齐：纯周期回复或 Buff 跳动不提前引入新的属性输入修订。
        if (!acted || panelFrozen || battle.PoJing is not null || live?.Current is not { } entry
            || (catalog.BaseAttributes is not null && entry.AttributeRevision == player.AttributeInputRevision)) return;
        battle.Player.RefreshStats(PlayerAttributeResolver.ResolveForCombat(player, catalog, battle.Player.TraitState)
            .ToCombatant(player.Progression.CombatExperience));
        // 隔离 ECS 宿主下刷新面板后必须同步能力标记组件，保证汲取/嘲讽等命中消费者掩码实时一致。
        if (battle.TriggerSink is EcsCombatTriggerSink sink)
            CombatTriggerSurface.Sync(sink.RequireReactionEntity(battle, battle.Player), battle.Player);
        entry.AttributeRevision = player.AttributeInputRevision;
        Evaluate(at, battle);
    }
}

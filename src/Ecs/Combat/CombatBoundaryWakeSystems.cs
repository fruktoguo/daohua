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

/// <summary>在起点或自然边界胜负落地后折叠事实，按原时刻唤醒所属玩法的用品槽。</summary>
internal interface ICombatBoundaryWakePhase : ISystemTag;

/// <summary>一次实际推进的事实快照和固定业务拥有者，不持有边界委托。</summary>
internal sealed class CombatBoundaryWakeWindow
{
    private readonly CombatFactTracker _tracker;
    private readonly EcsActionExecutionComponent? _solo;
    private readonly ActionParticipationSessionEngine? _party;
    private readonly ParticipationSessionTags? _partyTags;
    private readonly ReferenceCombatConsumableWindow? _reference;
    private readonly DateTimeOffset _wallStart;
    private readonly double _battleStart;

    internal CombatBoundaryWakeWindow(CombatEncounterState battle, EcsActionExecutionComponent solo)
        : this(battle) => _solo = solo;

    internal CombatBoundaryWakeWindow(CombatEncounterState battle, ActionParticipationSessionEngine party,
        ParticipationSessionTags? partyTags, DateTimeOffset wallStart) : this(battle)
        => (_party, _partyTags, _wallStart) = (party, partyTags, wallStart);

    internal CombatBoundaryWakeWindow(CombatEncounterState battle, ReferenceCombatConsumableWindow reference,
        DateTimeOffset wallStart) : this(battle) => (_reference, _wallStart) = (reference, wallStart);

    private CombatBoundaryWakeWindow(CombatEncounterState battle)
    {
        _tracker = new(battle);
        _battleStart = battle.ElapsedSeconds;
    }

    internal void MarkExternal() => _tracker.MarkExternal();

    internal void Wake(CombatEncounterComponent? host, CombatPhaseContext context)
    {
        var battle = context.Encounter;
        var delta = _tracker.Advance(battle);
        FoldSide(battle.PlayerAllies, delta.Allies, in delta);
        FoldSide(battle.Enemies, delta.Enemies, in delta);
        if (_solo is { } solo)
        {
            CombatPveConsumableSystem.Wake(host!, context, solo, EcsActionSession.CombatBoundaryAt(solo, battle.ElapsedSeconds), delta);
        }
        else
        {
            var at = _wallStart.AddSecondsExact(battle.ElapsedSeconds - _battleStart);
            if (_party is { } party) party.EvaluateConsumableCascade(at, _partyTags, delta);
            else _reference!.AfterBoundary(at, battle, in delta, context.BoundaryActed);
        }
        context.BoundaryActed = false;
    }

    private static void FoldSide(IReadOnlyList<CombatantState> units, UnitChannel[]? selfDelta, in CombatFactDelta delta)
    {
        if (selfDelta is null) return;
        for (var i = 0; i < selfDelta.Length && i < units.Count; i++)
        {
            if (units[i].SkillWakePending is not { } pending) continue;
            var folded = new SlotWakeMask { Self = selfDelta[i], AllySide = delta.AllyUnion,
                EnemySide = delta.EnemyUnion, Facts = delta.Facts };
            for (var s = 0; s < pending.Length; s++) pending[s] = pending[s].Union(folded);
        }
    }
}

[SystemOrder(100)]
internal sealed class CombatBoundaryWakeSystem : YuoSystem<CombatEncounterComponent>, ICombatBoundaryWakePhase
{
    public override void Run(CombatEncounterComponent host)
    {
        var context = host.PhaseContext!;
        context.BoundaryWake!.Wake(host, context);
        context.PhaseConsumed = true;
    }
}

/// <summary>无 World 参考推进的用品差量与面板修订；正式分片不借用参考钱包。</summary>
internal sealed class ReferenceCombatConsumableWindow(PlayerAggregate player, GameDataCatalog catalog,
    AssetWallet wallet, SimulationEngine.LiveCombatBattle? live, bool panelFrozen, SimulationEventTail events,
    Dictionary<AssetKey, double> deltas)
{
    internal void Evaluate(DateTimeOffset at, CombatEncounterState battle, CombatFactDelta? wake = null)
    {
        for (var pass = 0; pass < 256; pass++)
        {
            var spent = ActionExecutionRules.ActivateInstantConsumables(player, catalog, wallet, at, events, live, battle, deltas,
                pass == 0 ? wake : null);
            if (spent.Count == 0) break;
            foreach (var delta in spent) deltas[delta.Asset] = deltas.GetValueOrDefault(delta.Asset) + delta.QuantityDelta;
        }
    }

    internal void AfterBoundary(DateTimeOffset at, CombatEncounterState battle, in CombatFactDelta delta, bool acted)
    {
        Evaluate(at, battle, delta);
        // 与管线可见步对齐：单纯的周期 Buff 或回复不提前引入新的属性修订。
        if (!acted || panelFrozen || live?.Current is not { } entry
            || (catalog.BaseAttributes is not null && entry.AttributeRevision == player.AttributeInputRevision)) return;
        battle.Player.RefreshStats(PlayerAttributeResolver.ResolveForCombat(player, catalog, battle.Player.TraitState)
            .ToCombatant(player.Progression.CombatExperience));
        entry.AttributeRevision = player.AttributeInputRevision;
        Evaluate(at, battle);
    }
}

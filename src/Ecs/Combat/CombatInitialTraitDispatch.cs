using DaoHua.Ecs.Components;
using DaoHua.Ecs.Systems;
using Domain.Combat;
using YuoCore.Ecs;

namespace DaoHua.Ecs;

/// <summary>新阵容的最早特质授予，与后置零秒反应分开；不用于快照恢复。</summary>
internal interface ICombatInitializeRosterTraits : ISystemTag;
internal interface ICombatGrantFirstSight : ISystemTag;
internal interface ICombatGrantHaste : ISystemTag;
internal interface ICombatGrantUnseen : ISystemTag;

internal sealed class CombatInitialTraitsInboxComponent : YuoComponent
{
    internal CombatEncounterState? Encounter;
    internal CombatantState? Unit;
    internal bool UnitConsumed;
    internal bool Consumed;
}

[SystemOrder(100)]
internal sealed class CombatInitialTraitsSystem : YuoSystem<CombatInitialTraitsInboxComponent>, ICombatInitializeRosterTraits
{
    public override void Run(CombatInitialTraitsInboxComponent inbox)
    {
        var encounter = inbox.Encounter!;
        encounter.RequireUnseededRoster();
        SeedSide(inbox, encounter.PlayerAllies);
        SeedSide(inbox, encounter.Enemies);
        encounter.TraitListeners.RebuildBindings();
        CombatAliveCountsChangedSystem.Refresh(inbox.Entity, encounter);
        encounter.MarkRosterTraitsApplied();
        inbox.Consumed = true;
    }

    private static void SeedSide(CombatInitialTraitsInboxComponent inbox, IReadOnlyList<CombatantState> units)
    {
        for (var i = 0; i < units.Count; i++)
        {
            var unit = units[i];
            var traits = unit.Stats.Traits;
            if (CombatTraitRules.ContainsTrait(traits, CombatTraitRules.FirstSightTraitId)) Grant<ICombatGrantFirstSight>(inbox, unit);
            if (CombatTraitRules.ContainsTrait(traits, CombatTraitRules.HasteTraitId)) Grant<ICombatGrantHaste>(inbox, unit);
            if (CombatTraitRules.ContainsTrait(traits, CombatTraitRules.UnseenTraitId)) Grant<ICombatGrantUnseen>(inbox, unit);
        }
    }

    private static void Grant<TTag>(CombatInitialTraitsInboxComponent inbox, CombatantState unit) where TTag : ISystemTag
    {
        var previous = (inbox.Unit, inbox.UnitConsumed);
        inbox.Unit = unit;
        inbox.UnitConsumed = false;
        try
        {
            YuoWorld.RunSystem<TTag>(inbox.Entity);
            if (!inbox.UnitConsumed) throw new InvalidOperationException($"原始特质 Tag {typeof(TTag).Name} 未被消费。");
        }
        finally { (inbox.Unit, inbox.UnitConsumed) = previous; }
    }
}

[SystemOrder(100)]
internal sealed class CombatGrantFirstSightSystem : YuoSystem<CombatInitialTraitsInboxComponent>, ICombatGrantFirstSight
{
    public override void Run(CombatInitialTraitsInboxComponent inbox)
    {
        CombatTraitRules.GrantFirstSight(inbox.Unit!);
        inbox.UnitConsumed = true;
    }
}

[SystemOrder(100)]
internal sealed class CombatGrantHasteSystem : YuoSystem<CombatInitialTraitsInboxComponent>, ICombatGrantHaste
{
    public override void Run(CombatInitialTraitsInboxComponent inbox)
    {
        CombatTraitRules.GrantHaste(inbox.Unit!);
        inbox.UnitConsumed = true;
    }
}

[SystemOrder(100)]
internal sealed class CombatGrantUnseenSystem : YuoSystem<CombatInitialTraitsInboxComponent>, ICombatGrantUnseen
{
    public override void Run(CombatInitialTraitsInboxComponent inbox)
    {
        CombatTraitRules.GrantUnseen(inbox.Unit!);
        inbox.UnitConsumed = true;
    }
}

internal static class CombatInitialTraitDispatch
{
    /// <summary>在正式阵容所属实体同步授予；作用于同一份战态，不提前发布活动遭遇。</summary>
    internal static void Initialize(YuoEntity owner, CombatEncounterState encounter)
    {
        var inbox = owner.GetOrAddComponent<CombatInitialTraitsInboxComponent>();
        var previous = inbox.Encounter;
        var consumed = inbox.Consumed;
        inbox.Encounter = encounter;
        inbox.Consumed = false;
        try
        {
            YuoWorld.RunSystem<ICombatInitializeRosterTraits>(owner);
            if (!inbox.Consumed) throw new InvalidOperationException("原始特质初始化 Tag 未被消费。");
        }
        finally
        {
            inbox.Encounter = previous;
            inbox.Consumed = consumed;
        }
    }

    /// <summary>真实队首或会话入场先对账最终阵容，再启动零秒反应与首次决策。</summary>
    internal static void StartPve(CombatEncounterComponent host)
    {
        host.State.ReconcileAttachedTraitListeners();
        CombatEventAdvanceSystem.StartPve(host);
    }

    /// <summary>显式单人遭遇的工厂接缝，只构造状态和初始化特质，不负责附着或发布。</summary>
    internal static CombatEncounterState CreateSingle(YuoEntity player, string id, long seed, CombatantTemplate unit,
        IReadOnlyList<CombatantTemplate> enemies, double respawnSeconds)
    {
        var encounter = CombatEncounterState.CreateAlliedRoster(id, seed, [unit], 0, enemies, respawnSeconds);
        Initialize(player, encounter);
        return encounter;
    }
}

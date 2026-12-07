using DaoHua.Ecs.Components;
using DaoHua.Ecs.Systems;
using Domain.Combat;
using YuoCore.Ecs;

namespace DaoHua.Ecs;

/// <summary>新参战阵容的初始特质播种 Tag（初见、欲速则不达、看不到我及存活人数条件绑定）；不用于快照恢复。</summary>
internal interface ICombatInitializeRosterTraits : ISystemTag;

/// <summary>授予「初见」初始开场闪避增益的 ECS Tag。</summary>
internal interface ICombatGrantFirstSight : ISystemTag;

/// <summary>授予「欲速则不达」初始行动速度与留一增益的 ECS Tag。</summary>
internal interface ICombatGrantHaste : ISystemTag;

/// <summary>授予「看不到我」初始隐身威胁修正增益的 ECS Tag。</summary>
internal interface ICombatGrantUnseen : ISystemTag;

/// <summary>
/// 阵容初始特质播种的同步信箱组件：承载待播种遭遇、当前单个单位引用与两层消费回执。
/// </summary>
internal sealed class CombatInitialTraitsInboxComponent : YuoComponent
{
    /// <summary>当前正在初始化阵容特质的遭遇战状态。</summary>
    internal CombatEncounterState? Encounter;

    /// <summary>当前待授予单个初始特质 Buff 的战斗单位。</summary>
    internal CombatantState? Unit;

    /// <summary>单个单位特质授予 Tag 的消费回执标记。</summary>
    internal bool UnitConsumed;

    /// <summary>整场阵容特质初始化 Tag 的消费回执标记。</summary>
    internal bool Consumed;
}

/// <summary>
/// 消费 <see cref="ICombatInitializeRosterTraits"/>：为新阵容全体成员播种固有开场特质 Buff，
/// 重建并首刷存活人数条件特质绑定，最后封存阵容播种标记以防重复初始化。
/// </summary>
[SystemOrder(100)]
internal sealed class CombatInitialTraitsSystem : YuoSystem<CombatInitialTraitsInboxComponent>, ICombatInitializeRosterTraits
{
    /// <summary>按友方、敌方顺序完成全体成员特质播种与存活人数绑定刷新。</summary>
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

/// <summary>消费 <see cref="ICombatGrantFirstSight"/>，向目标单位授予「初见」Buff。</summary>
[SystemOrder(100)]
internal sealed class CombatGrantFirstSightSystem : YuoSystem<CombatInitialTraitsInboxComponent>, ICombatGrantFirstSight
{
    /// <summary>写入初见 Buff 并回执完成。</summary>
    public override void Run(CombatInitialTraitsInboxComponent inbox)
    {
        CombatTraitRules.GrantFirstSight(inbox.Unit!);
        inbox.UnitConsumed = true;
    }
}

/// <summary>消费 <see cref="ICombatGrantHaste"/>，向目标单位授予「欲速则不达」Buff。</summary>
[SystemOrder(100)]
internal sealed class CombatGrantHasteSystem : YuoSystem<CombatInitialTraitsInboxComponent>, ICombatGrantHaste
{
    /// <summary>写入欲速则不达 Buff 并回执完成。</summary>
    public override void Run(CombatInitialTraitsInboxComponent inbox)
    {
        CombatTraitRules.GrantHaste(inbox.Unit!);
        inbox.UnitConsumed = true;
    }
}

/// <summary>消费 <see cref="ICombatGrantUnseen"/>，向目标单位授予「看不到我」Buff。</summary>
[SystemOrder(100)]
internal sealed class CombatGrantUnseenSystem : YuoSystem<CombatInitialTraitsInboxComponent>, ICombatGrantUnseen
{
    /// <summary>写入看不到我 Buff 并回执完成。</summary>
    public override void Run(CombatInitialTraitsInboxComponent inbox)
    {
        CombatTraitRules.GrantUnseen(inbox.Unit!);
        inbox.UnitConsumed = true;
    }
}

/// <summary>
/// 战斗初始特质播种与新 PvE 入场启动的 ECS 调度工具。
/// 在正式实体上同步完成阵容特质播种，避免遭遇发布前出现未播种或重复播种窗口。
/// </summary>
internal static class CombatInitialTraitDispatch
{
    /// <summary>在拥有者实体上同步派发 <see cref="ICombatInitializeRosterTraits"/>；直接作用于传入战态，不提前发布活跃遭遇。</summary>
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

    /// <summary>新 PvE 遭遇挂接完成后先对账特质监听绑定，再触发第 0 秒入场反应与首次出手决策。</summary>
    internal static void StartPve(CombatEncounterComponent host)
    {
        host.State.ReconcileAttachedTraitListeners();
        CombatEventAdvanceSystem.StartPve(host);
    }

    /// <summary>单人遭遇构造与特质初始化便捷入口：在玩家实体所属世界中完成播种，但不负责挂接遭遇实体或发布。</summary>
    internal static CombatEncounterState CreateSingle(YuoEntity player, string id, long seed, CombatantTemplate unit,
        IReadOnlyList<CombatantTemplate> enemies, double respawnSeconds)
    {
        var encounter = CombatEncounterState.CreateAlliedRoster(id, seed, [unit], 0, enemies, respawnSeconds);
        Initialize(player, encounter);
        return encounter;
    }
}

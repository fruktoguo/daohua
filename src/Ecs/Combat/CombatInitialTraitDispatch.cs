using DaoHua.Ecs.Components;
using DaoHua.Ecs.Systems;
using Domain.Combat;
using YuoCore.Ecs;

namespace DaoHua.Ecs;

/// <summary>新参战阵容的初始特质播种 Tag（初见、欲速则不达、看不到我及存活人数条件绑定）；不用于快照恢复。</summary>
internal interface ICombatInitializeRosterTraits : ISystemTag;

/// <summary>阵容发布前在拥有者实体上逐单位播种；此时参战单位还未挂接实体。</summary>
internal interface ICombatSeedUnitTraits : ISystemTag;

/// <summary>
/// 阵容初始特质播种的同步信箱组件：承载待播种遭遇、当前单个单位引用与两层消费回执。
/// </summary>
internal sealed class CombatInitialTraitsInboxComponent : YuoComponent
{
    /// <summary>当前正在初始化阵容特质的遭遇战状态。</summary>
    internal CombatEncounterState? Encounter;

    /// <summary>当前待播种的战斗单位。</summary>
    internal CombatantState? Unit;

    /// <summary>单个单位特质授予 Tag 的消费回执标记。</summary>
    internal TagProgress UnitConsumed;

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
        var previous = (inbox.Unit, inbox.UnitConsumed);
        try
        {
            for (var i = 0; i < units.Count; i++)
            {
                inbox.Unit = units[i];
                inbox.UnitConsumed = RequiredTagSteps<ICombatSeedUnitTraits>.Begin(inbox.Entity);
                YuoWorld.RunSystem<ICombatSeedUnitTraits>(inbox.Entity);
                if (inbox.UnitConsumed.Missing is { } missing)
                    throw new InvalidOperationException($"单位特质播种缺少回执：{missing}。");
            }
        }
        finally { (inbox.Unit, inbox.UnitConsumed) = previous; }
    }
}

/// <summary>消费 <see cref="ICombatSeedUnitTraits"/>，向目标单位授予「初见」Buff。</summary>
[SystemOrder(100)]
internal sealed class CombatGrantFirstSightSystem : YuoSystem<CombatInitialTraitsInboxComponent>, ICombatSeedUnitTraits, IRequiredTagStep
{
    string IRequiredTagStep.StepName => "FirstSight";

    /// <summary>写入初见 Buff 并回执完成。</summary>
    public override void Run(CombatInitialTraitsInboxComponent inbox)
    {
        var unit = inbox.Unit!;
        if (CombatTraitRules.ContainsTrait(unit.Stats.Traits, CombatTraitRules.FirstSightTraitId))
            CombatTraitRules.GrantFirstSight(unit);
        inbox.UnitConsumed.Complete(this);
    }
}

/// <summary>消费 <see cref="ICombatSeedUnitTraits"/>，向目标单位授予「欲速则不达」Buff。</summary>
[SystemOrder(200)]
internal sealed class CombatGrantHasteSystem : YuoSystem<CombatInitialTraitsInboxComponent>, ICombatSeedUnitTraits, IRequiredTagStep
{
    string IRequiredTagStep.StepName => "Haste";

    /// <summary>写入欲速则不达 Buff 并回执完成。</summary>
    public override void Run(CombatInitialTraitsInboxComponent inbox)
    {
        var unit = inbox.Unit!;
        if (CombatTraitRules.ContainsTrait(unit.Stats.Traits, CombatTraitRules.HasteTraitId))
            CombatTraitRules.GrantHaste(unit);
        inbox.UnitConsumed.Complete(this);
    }
}

/// <summary>消费 <see cref="ICombatSeedUnitTraits"/>，向目标单位授予「看不到我」Buff。</summary>
[SystemOrder(300)]
internal sealed class CombatGrantUnseenSystem : YuoSystem<CombatInitialTraitsInboxComponent>, ICombatSeedUnitTraits, IRequiredTagStep
{
    string IRequiredTagStep.StepName => "Unseen";

    /// <summary>写入看不到我 Buff 并回执完成。</summary>
    public override void Run(CombatInitialTraitsInboxComponent inbox)
    {
        var unit = inbox.Unit!;
        if (CombatTraitRules.ContainsTrait(unit.Stats.Traits, CombatTraitRules.UnseenTraitId))
            CombatTraitRules.GrantUnseen(unit);
        inbox.UnitConsumed.Complete(this);
    }
}

/// <summary>
/// 战斗初始特质播种与新 PvE 入场启动的 ECS 调度工具。
/// 在正式实体上同步完成阵容特质播种，避免遭遇发布前出现未播种或重复播种窗口。
/// </summary>
internal static class CombatInitialTraitDispatch
{
    /// <summary>入场未发布、玩家无法应战或遭遇结束时，摘掉只服务于战斗的准备信箱。</summary>
    internal static void DetachEntryInboxes(YuoEntity owner)
    {
        owner.RemoveComponent<CombatInitialTraitsInboxComponent>();
        owner.RemoveComponent<CombatAliveTraitInboxComponent>();
        owner.RemoveComponent<CombatBuffInboxComponent>();
    }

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

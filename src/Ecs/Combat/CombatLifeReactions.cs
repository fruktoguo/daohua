using DaoHua.Ecs.Components;
using Domain.Combat;
using YuoCore.Ecs;

namespace DaoHua.Ecs;

/// <summary>按施疗者发布额定直接治疗量，包含满血溢出。汲取与周期回复没有此时机。</summary>
internal interface ICombatDirectHealing : ISystemTag;

/// <summary>战斗单位倒地后清理不可保留的状态，独立于后续的复活倒计时和战斗终局。</summary>
internal interface ICombatClearDownedBuffs : ISystemTag;

internal readonly record struct CombatDirectHealing(CombatEncounterState? Encounter, double First,
    IReadOnlyList<double>? Further = null)
{
    internal static void Record(CombatEncounterState? encounter, CombatantState source, double nominal)
    {
        if (!double.IsFinite(nominal) || nominal <= 1e-9 || !CombatDamageSettlement.IsTargetAlive(encounter, source)) return;
        if (encounter?.ActiveWave is SimultaneousCombatWave wave)
            wave.RecordDirectHealing(source, nominal);
        else
            new CombatDirectHealing(encounter, nominal).Publish(source);
    }

    internal void Publish(CombatantState source)
        => CombatUnitDispatch.Send(Encounter, source, this, static (inbox, unit, healing) =>
            CombatReactionDispatch<ICombatDirectHealing>.Run(
                inbox, unit, CombatReactionSide.DirectHealing, ref inbox.Healing, healing, "直接治疗"));

    /// <summary>快照按已经同步血线的状态求值，只在响应确实改写状态时替换原列表。</summary>
    internal static IReadOnlyList<CombatBuffState>? ApplySnapshot(IReadOnlyList<CombatBuffState>? buffs,
        CombatantState unit, double nominal)
    {
        unit.ReplaceBuffs(buffs);
        var before = unit.BuffRevision;
        Record(null, unit, nominal);
        return before == unit.BuffRevision ? buffs : unit.Buffs.ToArray();
    }
}

internal readonly struct ShengjiHealingComponent : IYuoStructComponent;

[SystemOrder(100)]
internal sealed class CombatShengjiHealingSystem : CombatReactionSystem<ShengjiHealingComponent>, ICombatDirectHealing
{
    internal override CombatReactionSide Side => CombatReactionSide.DirectHealing;
    internal override bool Applies(CombatantState unit)
        => CombatTraitRules.ContainsTrait(unit.Stats.Traits, CombatTraitRules.ShengjiZhanfangTraitId);

    internal override void React(CombatantState unit, CombatTriggerInboxComponent inbox)
    {
        var healing = inbox.Healing;
        var scale = CombatTraitRules.LevelScale(unit, CombatTraitRules.ShengjiZhanfangTraitId);
        var gain = CombatBuffState.NormalizeStacks(healing.First * scale);
        if (healing.Further is { } rest)
            for (var i = 0; i < rest.Count; i++) gain += CombatBuffState.NormalizeStacks(rest[i] * scale);
        CombatTraitReactions.ApplyShengjiZhanfangStacks(healing.Encounter, unit, gain);
    }
}

internal readonly record struct CombatDownedCleanup(CombatEncounterState? Encounter)
{
    internal static void Run(CombatEncounterState? encounter, CombatantState target)
        => CombatUnitDispatch.Send(encounter, target, new CombatDownedCleanup(encounter), Dispatch);

    private static void Dispatch(CombatTriggerInboxComponent inbox, CombatantState unit, CombatDownedCleanup cleanup)
    {
        var previous = inbox.Downed;
        inbox.Downed = (cleanup.Encounter, RequiredTagSteps<ICombatClearDownedBuffs>.Begin(inbox.Entity));
        try
        {
            YuoWorld.RunSystem<ICombatClearDownedBuffs>(inbox.Entity);
            if (inbox.Downed.Progress.Missing is { } missing)
                throw new InvalidOperationException($"倒地清理缺少响应：{missing}（{unit.Id}）。");
        }
        finally { inbox.Downed = previous; }
    }
}

// 倒地时必须清理残留状态。即使当前已不具备产生该状态的能力，也要执行清除。
[SystemOrder(100)]
internal sealed class CombatClearDownedGuardSystem : YuoSystem<CombatantComponent, CombatTriggerInboxComponent>,
    ICombatClearDownedBuffs, IRequiredTagStep
{
    public override void Run(CombatantComponent unit, CombatTriggerInboxComponent inbox)
    {
        CombatQingtianRules.ClearStacks(inbox.Downed.Encounter, unit.State);
        inbox.Downed.Progress.Complete(this);
    }
}

[SystemOrder(200)]
internal sealed class CombatClearDownedHealingSystem : YuoSystem<CombatantComponent, CombatTriggerInboxComponent>,
    ICombatClearDownedBuffs, IRequiredTagStep
{
    public override void Run(CombatantComponent unit, CombatTriggerInboxComponent inbox)
    {
        CombatTraitReactions.ClearShengjiZhanfangStacks(inbox.Downed.Encounter, unit.State);
        inbox.Downed.Progress.Complete(this);
    }
}

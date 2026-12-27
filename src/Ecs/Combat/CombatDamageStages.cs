using DaoHua.Ecs.Components;
using DaoHua.Ecs.Systems;
using Domain.Combat;
using YuoCore.Ecs;

namespace DaoHua.Ecs;

/// <summary>伤害实际扣除气血，先通知受损者再通知来源。尚未写入伤害记录，致死段也要发布。</summary>
internal interface ICombatHitpointsDeducted : ISystemTag;

/// <summary>本段实际伤害已记录。先处理受损者状态，再处理依赖整场阵容的响应。</summary>
internal interface ICombatDamageRecorded : ISystemTag;

internal readonly record struct CombatHitpointDeduction(CombatantState Source, CombatantState Target,
    double Actual, bool Basic, bool HealthCost)
{
    internal static void Publish(CombatEncounterState? encounter, CombatantState source, CombatantState target,
        double actual, bool basic, bool healthCost)
    {
        if (actual <= 0 || (healthCost && !basic)) return;
        var loss = new CombatHitpointDeduction(source, target, actual, basic, healthCost);
        CombatUnitDispatch.Send(encounter, target, loss, Dispatch);
        if (!ReferenceEquals(source, target)) CombatUnitDispatch.Send(encounter, source, loss, Dispatch);
    }

    private static void Dispatch(CombatTriggerInboxComponent inbox, CombatantState unit, CombatHitpointDeduction loss)
    {
        var side = !loss.HealthCost && ReferenceEquals(unit, loss.Target) ? CombatReactionSide.DeductedTarget : 0;
        if (ReferenceEquals(unit, loss.Source)) side |= CombatReactionSide.DeductedSource;
        CombatReactionDispatch<ICombatHitpointsDeducted>.Run(inbox, unit, side, ref inbox.Deduction, loss, "扣血反应");
    }
}

internal readonly struct ZhenhaiDamageComponent : IYuoStructComponent;
internal readonly struct MingmieDamageComponent : IYuoStructComponent;

[SystemOrder(100)]
internal sealed class CombatZhenhaiDamageSystem : CombatReactionSystem<ZhenhaiDamageComponent>, ICombatHitpointsDeducted
{
    internal override CombatReactionSide Side => CombatReactionSide.DeductedTarget;
    internal override bool Applies(CombatantState unit) => (unit.Stats.EquipmentPassives & EquipmentPassives.Zhenhai) != 0;
    internal override void React(CombatantState unit, CombatTriggerInboxComponent inbox)
        => JindanReactions.Zhenhai(inbox.Deduction.Source, unit, inbox.Deduction.Actual);
}

[SystemOrder(200)]
internal sealed class CombatMingmieDamageSystem : CombatReactionSystem<MingmieDamageComponent>, ICombatHitpointsDeducted
{
    internal override CombatReactionSide Side => CombatReactionSide.DeductedSource;
    internal override bool Applies(CombatantState unit) => (unit.Stats.EquipmentPassives & EquipmentPassives.Mingmie) != 0;
    internal override void React(CombatantState unit, CombatTriggerInboxComponent inbox)
    {
        if (inbox.Deduction.Basic) CombatEquipmentReactions.LightMingmie(unit, inbox.Deduction.Actual);
    }
}

internal readonly record struct CombatRecordedDamage(CombatantState Source, CombatantState Target,
    double Actual, bool Elemental, double At, SimultaneousCombatWave? Wave, object? Action)
{
    internal static void Publish(CombatEncounterState encounter, CombatantState source, CombatantState target,
        double actual, bool elemental, SimultaneousCombatWave? wave = null, object? action = null)
    {
        if (actual <= 0) return;
        var damage = new CombatRecordedDamage(source, target, actual, elemental, encounter.ElapsedSeconds, wave, action);
        if (encounter.TriggerSink is EcsCombatTriggerSink sink)
            Dispatch(sink, encounter, damage);
        else
            Isolated(encounter, damage);
    }

    private static void Isolated(CombatEncounterState encounter, CombatRecordedDamage damage)
        => CombatEventAdvanceSystem.RunInIsolatedHost(encounter,
            _ => Dispatch((EcsCombatTriggerSink)encounter.TriggerSink!, encounter, damage));

    private static void Dispatch(EcsCombatTriggerSink sink, CombatEncounterState encounter, CombatRecordedDamage damage)
    {
        var (_, inbox) = sink.RequireReactionTarget(encounter, damage.Target);
        inbox.Recorded.Dispatch(inbox, damage, "单位伤害记录");
        var host = sink.RequireHost(encounter);
        host.Recorded.Dispatch(host, damage, "全场伤害记录");
    }
}

/// <summary>减速与冻结写入受损者，读取来源在本段造成伤害时的法宝状态。</summary>
[SystemOrder(100)]
internal sealed class CombatWaterDamageSystem : YuoSystem<CombatantComponent, CombatTriggerInboxComponent>, ICombatDamageRecorded
{
    public override void Run(CombatantComponent target, CombatTriggerInboxComponent inbox)
    {
        var damage = inbox.Recorded.Input;
        if (damage.Elemental) FabaoCombat.ApplyWaterDamage(damage.Source, target.State, damage.At);
        inbox.Recorded.Complete(true);
    }
}

/// <summary>幡的治疗按双方原阵容序执行，同刻时只提交治疗计划。</summary>
[SystemOrder(200)]
internal sealed class CombatBannerHealSystem : YuoSystem<CombatEncounterComponent>, ICombatDamageRecorded
{
    public override void Run(CombatEncounterComponent host)
    {
        var damage = host.Recorded.Input;
        FabaoCombat.HealBanners(host.State, damage.Actual, damage.Wave, damage.Action);
        host.Recorded.Complete(true);
    }
}

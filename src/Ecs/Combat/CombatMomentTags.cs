using DaoHua.Ecs.Systems;
using Domain.Combat;
using YuoCore.Ecs;

namespace DaoHua.Ecs;

/// <summary>开战第 0 秒「血气化盾」转换反应 Tag。</summary>
internal interface ICombatXueqihuadunOpening : ISystemTag;

/// <summary>开战第 0 秒「青冥剑意」起手授层反应 Tag。</summary>
internal interface ICombatQingmingOpening : ISystemTag;

/// <summary>波次战斗终局的「血气化盾」余盾转疗与全场清盾 Tag。</summary>
internal interface ICombatWaveEndShields : ISystemTag;

/// <summary>「蓄意」满阈爆发（主目标真伤 + 敌方物理溅射）的反应 Tag。</summary>
internal interface ICombatXuyiRelease : ISystemTag;

/// <summary>「天雷阵」受击触发反击的反应 Tag。</summary>
internal interface ICombatTianleiCounterstrike : ISystemTag;

/// <summary>「血煞阵」受击触发反击与吸血的反应 Tag。</summary>
internal interface ICombatXueshaCounterstrike : ISystemTag;

/// <summary>「镇岳阵」受击触发双抗反震的反应 Tag。</summary>
internal interface ICombatZhenyueCounterstrike : ISystemTag;

/// <summary>战斗时机反应的瞬时工作负载，涵盖入场、逐击衍生与终局收盾。</summary>
internal readonly record struct CombatMoment(CombatEncounterState Encounter, CombatantState? Unit,
    CombatHitContext? Hit, List<CombatEvent>? Events, double Stacks = 0);

/// <summary>遭遇宿主上的时机反应同步信箱组件：在同步派发期间借用负载并校验消费回执。</summary>
internal sealed class CombatMomentInboxComponent : YuoComponent
{
    /// <summary>当前待消费的时机反应负载。</summary>
    internal CombatMoment Work;

    /// <summary>对应时机反应系统的消费回执位。</summary>
    internal bool Consumed;
}

/// <summary>
/// 战斗关键时机（第 0 秒入场、逐击衍生反击/爆发、终局清盾）的统一 ECS Tag 派发门面。
/// 所有时机均交由遭遇宿主实体经 <see cref="YuoWorld.RunSystem{T}(YuoEntity)"/> 同步消费。
/// </summary>
internal static class CombatMomentTags
{
    /// <summary>派发单个单位的第 0 秒入场反应（血气化盾与青冥剑意）。</summary>
    internal static void Opening(CombatEncounterState encounter, CombatantState unit)
    {
        if (unit.IsAlive && CombatTraitRules.ContainsTrait(unit.Stats.Traits, CombatTraitRules.XueqihuadunTraitId))
            Dispatch<ICombatXueqihuadunOpening>(new(encounter, unit, null, null));
        if (unit.IsAlive && (unit.Stats.EquipmentPassives & EquipmentPassives.QingmingJianyi) != 0)
            Dispatch<ICombatQingmingOpening>(new(encounter, unit, null, null));
    }

    /// <summary>在战局结束时派发终局收盾与血气化盾余盾转疗，并写回可能新增的治疗事件。</summary>
    internal static void EndShields(CombatEncounterState encounter, ref List<CombatEvent>? events)
    {
        if (encounter.WaveEndShieldsSettled || encounter.Outcome == CombatOutcome.Running) return;
        events = Dispatch<ICombatWaveEndShields>(new(encounter, null, null, events));
    }

    /// <summary>派发「蓄意」阈值突破爆发反应。</summary>
    internal static void ReleaseXuyi(CombatHitContext context, double stacks)
        => Dispatch<ICombatXuyiRelease>(new(context.Encounter, context.Attacker, context, null, stacks));

    /// <summary>派发己方「天雷阵」持有者的受击反击判定。</summary>
    internal static void TianleiCounterstrike(CombatHitContext hit, CombatantState source)
        => Dispatch<ICombatTianleiCounterstrike>(new(hit.Encounter, source, hit, null));

    /// <summary>派发己方「血煞阵」持有者的受击反击判定。</summary>
    internal static void XueshaCounterstrike(CombatHitContext hit, CombatantState source)
        => Dispatch<ICombatXueshaCounterstrike>(new(hit.Encounter, source, hit, null));

    /// <summary>派发受击方自身「镇岳阵」的反震判定。</summary>
    internal static void ZhenyueCounterstrike(CombatHitContext hit)
        => Dispatch<ICombatZhenyueCounterstrike>(new(hit.Encounter, hit.Target, hit, null));

    private static List<CombatEvent>? Dispatch<TTag>(in CombatMoment work) where TTag : ISystemTag
    {
        if (work.Encounter.TriggerSink is EcsCombatTriggerSink sink)
            return DispatchOnOwner<TTag>(sink.RequireHost(work.Encounter).Entity, in work);
        if (work.Encounter.HasAnyAttachedEntity)
            throw new InvalidOperationException("已挂接战斗缺少效果派发宿主。");
        var localWork = work;
        return CombatEventAdvanceSystem.RunInIsolatedHost(work.Encounter,
            host => DispatchOnOwner<TTag>(host.Entity, in localWork));
    }

    private static List<CombatEvent>? DispatchOnOwner<TTag>(YuoEntity owner, in CombatMoment work) where TTag : ISystemTag
    {
        var inbox = owner.GetOrAddComponent<CombatMomentInboxComponent>();
        var previous = (inbox.Work, inbox.Consumed);
        inbox.Work = work;
        inbox.Consumed = false;
        try
        {
            YuoWorld.RunSystem<TTag>(owner);
            if (!inbox.Consumed) throw new InvalidOperationException($"战斗效果 Tag {typeof(TTag).Name} 未被消费。");
            return inbox.Work.Events;
        }
        finally { (inbox.Work, inbox.Consumed) = previous; }
    }
}

/// <summary>消费 <see cref="ICombatXueqihuadunOpening"/>，执行开战第 0 秒血气化盾转换。</summary>
[SystemOrder(100)]
internal sealed class CombatXueqihuadunOpeningSystem : YuoSystem<CombatMomentInboxComponent>, ICombatXueqihuadunOpening
{
    /// <summary>执行开场血气化盾并回执完成。</summary>
    public override void Run(CombatMomentInboxComponent inbox)
    {
        CombatTraitReactions.ApplyXueqihuadun(inbox.Work.Encounter, inbox.Work.Unit!, 0);
        inbox.Consumed = true;
    }
}

/// <summary>消费 <see cref="ICombatQingmingOpening"/>，执行雾隐青冥剑第 0 秒剑意授予。</summary>
[SystemOrder(100)]
internal sealed class CombatQingmingOpeningSystem : YuoSystem<CombatMomentInboxComponent>, ICombatQingmingOpening
{
    /// <summary>执行青冥剑意起手授予并回执完成。</summary>
    public override void Run(CombatMomentInboxComponent inbox)
    {
        CombatEquipmentReactions.ApplyBattleStart(inbox.Work.Encounter, inbox.Work.Unit!);
        inbox.Consumed = true;
    }
}

/// <summary>消费 <see cref="ICombatWaveEndShields"/>，执行波次终局余盾转疗与护盾清零。</summary>
[SystemOrder(100)]
internal sealed class CombatWaveEndShieldsSystem : YuoSystem<CombatMomentInboxComponent>, ICombatWaveEndShields
{
    /// <summary>结算全场终局护盾、写回事件列表并回执完成。</summary>
    public override void Run(CombatMomentInboxComponent inbox)
    {
        var work = inbox.Work;
        var events = work.Events;
        CombatTraitReactions.SettleWaveEndShields(work.Encounter, ref events);
        inbox.Work = work with { Events = events };
        inbox.Consumed = true;
    }
}

/// <summary>消费 <see cref="ICombatXuyiRelease"/>，执行「蓄意」主目标真伤与副目标物理溅射。</summary>
[SystemOrder(100)]
internal sealed class CombatXuyiReleaseSystem : YuoSystem<CombatMomentInboxComponent>, ICombatXuyiRelease
{
    /// <summary>结算蓄意爆发并回执完成。</summary>
    public override void Run(CombatMomentInboxComponent inbox)
    {
        CombatTraitReactions.ApplyXuyiRelease(inbox.Work.Hit!, inbox.Work.Stacks);
        inbox.Consumed = true;
    }
}

/// <summary>消费 <see cref="ICombatTianleiCounterstrike"/>，执行天雷阵受击反击判定与落账。</summary>
[SystemOrder(100)]
internal sealed class CombatTianleiCounterstrikeSystem : YuoSystem<CombatMomentInboxComponent>, ICombatTianleiCounterstrike
{
    /// <summary>执行天雷阵反击并回执完成。</summary>
    public override void Run(CombatMomentInboxComponent inbox)
    {
        CombatTriggerMath.ApplyTianleiCounterstrike(inbox.Work.Hit!, inbox.Work.Unit!);
        inbox.Consumed = true;
    }
}

/// <summary>消费 <see cref="ICombatXueshaCounterstrike"/>，执行血煞阵受击反击与吸血落账。</summary>
[SystemOrder(100)]
internal sealed class CombatXueshaCounterstrikeSystem : YuoSystem<CombatMomentInboxComponent>, ICombatXueshaCounterstrike
{
    /// <summary>执行血煞阵反击并回执完成。</summary>
    public override void Run(CombatMomentInboxComponent inbox)
    {
        CombatTriggerMath.ApplyXueshaCounterstrike(inbox.Work.Hit!, inbox.Work.Unit!);
        inbox.Consumed = true;
    }
}

/// <summary>消费 <see cref="ICombatZhenyueCounterstrike"/>，执行镇岳阵受击反震落账。</summary>
[SystemOrder(100)]
internal sealed class CombatZhenyueCounterstrikeSystem : YuoSystem<CombatMomentInboxComponent>, ICombatZhenyueCounterstrike
{
    /// <summary>执行镇岳阵反震并回执完成。</summary>
    public override void Run(CombatMomentInboxComponent inbox)
    {
        CombatTriggerMath.ApplyZhenyueCounterstrike(inbox.Work.Hit!);
        inbox.Consumed = true;
    }
}

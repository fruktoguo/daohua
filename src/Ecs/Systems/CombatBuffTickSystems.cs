using DaoHua.Ecs.Combat;
using DaoHua.Ecs.Components;
using Domain.Combat;
using YuoCore.Ecs;

namespace DaoHua.Ecs.Systems;

/// <summary>整秒威胁增长相位（如威压/嘲讽类周期威胁 Buff）。</summary>
internal interface ICombatBuffThreatTickPhase : ISystemTag;
/// <summary>整秒持续回血相位（独立于 5 秒自然回复网格）。</summary>
internal interface ICombatBuffHealTickPhase : ISystemTag;
/// <summary>5 秒气血与灵力自然回复相位。</summary>
internal interface ICombatBuffRecoveryPhase : ISystemTag;
/// <summary>五秒自然回复后、供婴和法宝前的逐人阵法维持。</summary>
internal interface ICombatFormationUpkeepPhase : ISystemTag;
/// <summary>五秒周期资源与回放记录完成后，存活变化通知前。</summary>
internal interface ICombatAfterRecoveryPhase : ISystemTag;
/// <summary>逐人整秒末尾，所有单位自然减层前。</summary>
internal interface ICombatUnitSecondEndPhase : ISystemTag;
/// <summary>战内 Buff 逐秒自然减层相位。</summary>
internal interface ICombatBuffDecayPhase : ISystemTag;
/// <summary>双方逐人结算及当次减层完成后的全场周期波，先后独立提交。</summary>
internal interface ICombatAfterDecayPhase : ISystemTag;
/// <summary>全场周期波次结束后、状态到期前，先处理供婴独立时钟，再处理星陨。</summary>
internal interface ICombatBeforeExpiryPhase : ISystemTag;
/// <summary>战内 Buff 到期移除相位。</summary>
internal interface ICombatBuffExpiryPhase : ISystemTag;

/// <summary>借用当前成员与其周期动作的记录增量；不进入快照，也不跨单位保留。</summary>
internal struct CombatBuffTickWork(CombatantState unit)
{
    internal readonly CombatantState Unit = unit;
    internal CombatUnitTickSystem[] Steps = [];
    internal ulong Pending;
    internal bool Second;
    internal double ThreatPoints;
    internal double HealPerSecond;
    internal double Healed;
    internal double ManaRestored;
    internal double FormationMultiplier;
    internal bool ExternallyTriggered;
    internal IReadOnlyList<CombatantState>? FormationTargets;
}

/// <summary>只编排战内自然边界；同一时点的效果按 SystemOrder 有序消费。</summary>
[SystemOrder(100)]
public sealed class CombatBuffTickSystem : YuoSystem<CombatEncounterComponent>, ICombatBuffTickPhase
{
    internal const double TickSeconds = 5;
    internal const double ThreatTickSeconds = 1;

    /// <summary>相位入口：驱动本自然边界上的全部周期效果与 Buff 到期裁决并标记相位已消费。</summary>
    public override void Run(CombatEncounterComponent encounter)
    {
        var context = encounter.PhaseContext!;
        AdvanceBoundary(encounter, context, EcsCombatPhaseDispatcher.Instance);
        context.PhaseConsumed = true;
    }

    /// <summary>
    /// 按固定顺序结算当前时刻的 1 秒/5 秒周期反应、周期阵法、星陨触发与 Buff 到期移除；
    /// 对称斗法期间延迟存活人数特质刷新，防止先手侧单边触发人数差增益。
    /// </summary>
    internal static void AdvanceBoundary(CombatEncounterComponent host, CombatPhaseContext context,
        ICombatPhaseDispatcher dispatcher)
    {
        var encounter = context.Encounter;
        var at = context.EffectAt;
        var regenTick = at > 1e-9 && Math.Abs(at / TickSeconds - Math.Round(at / TickSeconds)) <= 1e-9;
        var secondTick = at > 1e-9 && Math.Abs(at / ThreatTickSeconds - Math.Round(at / ThreatTickSeconds)) <= 1e-9;
        var flipSides = encounter.IsSymmetric && (encounter.Seed & 1L) != 0;
        var firstSide = flipSides ? encounter.Enemies : encounter.PlayerAllies;
        var secondSide = flipSides ? encounter.PlayerAllies : encounter.Enemies;
        var deferAlive = encounter.IsSymmetric;
        if (deferAlive) encounter.DeferAliveCountNotifications = true;
        try
        {
            // 一名单位的全部周期反应先落地，下一名才读取变化后的战况。
            if (regenTick || secondTick)
            {
                AdvanceSide(firstSide, host, context, regenTick, secondTick);
                AdvanceSide(secondSide, host, context, regenTick, secondTick);
                if (secondTick)
                {
                    DecaySide(firstSide, host, context);
                    DecaySide(secondSide, host, context);
                }
                CombatPeriodicWaveSystem.Dispatch<ICombatAfterDecayPhase>(host, context, dispatcher, secondTick, regenTick);
                context.BuffTick = default;
            }
            CombatPeriodicWaveSystem.Dispatch<ICombatBeforeExpiryPhase>(host, context, dispatcher, secondTick, regenTick);
            // 到期同刻的最后一跳仍然有效，包括该时刻的星陨反应。
            dispatcher.Dispatch<ICombatBuffExpiryPhase>(host, context);
        }
        finally
        {
            context.BuffTick = default;
            context.Upkeep?.Clear();
            if (deferAlive) encounter.FlushAliveCountNotifications();
        }
    }

    private static void AdvanceSide(IReadOnlyList<CombatantState> side, CombatEncounterComponent host,
        CombatPhaseContext context, bool regenTick, bool secondTick)
    {
        for (var i = 0; i < side.Count; i++)
        {
            var unit = side[i];
            if (unit.IsTimeFrozen) continue;
            var alive = unit.IsAlive;
            context.BuffTick = new(unit) { Second = secondTick };
            if (secondTick && unit.Buffs.Count > 0)
                CombatPeriodicDispatch<ICombatUnitSecondChannelsPhase>.For(host).Run(context);
            if (regenTick)
            {
                if (unit.Stats.HpRegen != 0 || unit.Stats.MpRegen != 0 || unit.BuffRegenTickPending)
                    CombatPeriodicDispatch<ICombatBuffRecoveryPhase>.For(host).Run(context);
                if (unit.IsAlive)
                    CombatPeriodicDispatch<ICombatFormationUpkeepPhase>.For(host).Run(context);
            }
            CombatPeriodicDispatch<ICombatBeforePeriodicRecordPhase>.For(host).Run(context);
            RecordPeriodic(context);
            context.Upkeep?.Clear();
            if (regenTick)
                CombatPeriodicDispatch<ICombatAfterRecoveryPhase>.For(host).Run(context);
            if (alive != unit.IsAlive) context.Encounter.NotifyAliveCountsChanged();
            if (secondTick && unit.IsAlive)
                CombatPeriodicDispatch<ICombatUnitSecondEndPhase>.For(host).Run(context);
        }
        context.BuffTick = default;
    }

    private static void DecaySide(IReadOnlyList<CombatantState> side, CombatEncounterComponent host,
        CombatPhaseContext context)
    {
        for (var i = 0; i < side.Count; i++)
        {
            var unit = side[i];
            if (unit.Buffs.Count == 0 || unit.IsTimeFrozen) continue;
            context.BuffTick = new(unit);
            CombatPeriodicDispatch<ICombatBuffDecayPhase>.For(host).Run(context);
        }
        context.BuffTick = default;
    }

    private static void RecordPeriodic(CombatPhaseContext context)
    {
        var recorder = context.Encounter.ActionRecorder;
        ref var tick = ref context.BuffTick;
        if (recorder is null || !(tick.Healed > 1e-9 || tick.ManaRestored > 1e-9 || context.Upkeep is { Count: > 0 })) return;
        var unit = tick.Unit;
        // 仍是一名成员一条周期动作，不把新增 System 边界写成多段回放。
        recorder.BeginAction(context.EffectAt, unit, DuelRecordActionKind.Periodic);
        try
        {
            if (tick.Healed > 1e-9) recorder.RecordHeal(unit, unit, DuelRecordEffectKind.Heal, tick.Healed);
            if (tick.ManaRestored > 1e-9) recorder.RecordMana(unit, unit, DuelRecordEffectKind.ManaRestore, tick.ManaRestored);
            if (context.Upkeep is { } costs)
                foreach (var (source, amount) in costs) recorder.RecordUpkeep(unit, amount, source);
        }
        finally
        {
            recorder.EndAction();
        }
    }
}

/// <summary>整秒威胁通道，倒地仍照常累计。</summary>
internal sealed class CombatBuffThreatTickSystem : CombatUnitTickSystem, ICombatBuffThreatTickPhase
{
    protected override void Consume(CombatPhaseContext context) => Apply(context);

    internal static void Apply(CombatPhaseContext context)
    {
        var unit = context.BuffTick.Unit;
        unit.Threat = Math.Max(0, unit.Threat + unit.Stats.MaxHitpoints * context.BuffTick.ThreatPoints / 100);
    }
}

/// <summary>整秒回血（如甘露），独立于面板五秒回复。</summary>
internal sealed class CombatBuffHealTickSystem : CombatUnitTickSystem, ICombatBuffHealTickPhase
{
    protected override void Consume(CombatPhaseContext context) => Apply(context);

    internal static void Apply(CombatPhaseContext context)
    {
        var heal = context.BuffTick.HealPerSecond;
        if (heal > 0)
            heal *= DeterministicCombatEngine.HealingReceivedMultiplier(context.BuffTick.Unit);
        CombatBuffTickResources.RestoreHitpoints(context, heal);
    }
}

/// <summary>五秒回复：按 Buff 列表顺序累加面板与增益通道，最后乘入后段回复比率。</summary>
internal sealed class CombatBuffRecoverySystem : CombatUnitTickSystem, ICombatBuffRecoveryPhase
{
    protected override void Consume(CombatPhaseContext context) => Apply(context);

    internal static void Apply(CombatPhaseContext context)
    {
        var unit = context.BuffTick.Unit;
        var buffs = unit.Buffs;
        double hp = unit.Stats.HpRegen, mp = unit.Stats.MpRegen;
        double hpPost = 0, mpPost = 0;
        for (var i = 0; i < buffs.Count; i++)
        {
            CombatBuffTickResources.Accumulate(buffs[i], BuffEffectChannel.HpRegen, ref hp, BuffEffectChannel.HpRegenPostRatio, ref hpPost);
            CombatBuffTickResources.Accumulate(buffs[i], BuffEffectChannel.MpRegen, ref mp, BuffEffectChannel.MpRegenPostRatio, ref mpPost);
        }
        hp *= 1 + hpPost;
        mp *= 1 + mpPost;
        if (context.Encounter.PoJing is { Threshold: 80, WindowSeconds: > 0 } && unit == context.Encounter.Player && mp > 0)
            mp = 0;
        if (hp > 0)
            hp *= DeterministicCombatEngine.HealingReceivedMultiplier(unit);
        CombatBuffTickResources.RestoreHitpoints(context, hp);
        // 倒地气血锁为 0，灵力仍照常回复。
        if (mp != 0)
        {
            var mpBefore = unit.Manapoints;
            if (mp > 0 && context.Encounter.PoJing?.Stage == PoJingTrial.JieYing)
                unit.Manapoints = Math.Min(unit.Stats.MaxManapoints, unit.Manapoints + mp);
            else if (mp > 0) FabaoResources.Recover(unit, mp);
            else unit.Manapoints = Math.Max(0, unit.Manapoints + mp);
            if (unit.Manapoints > mpBefore)
                context.BuffTick.ManaRestored += unit.Manapoints - mpBefore;
        }
    }
}

/// <summary>战内周期效果共享的资源读写与通道累加工具。</summary>
internal static class CombatBuffTickResources
{
    /// <summary>按列表序汇总单名单位的全部整秒威胁与整秒回血 Buff 通道。</summary>
    internal static void ReadSecondChannels(IReadOnlyList<CombatBuffState> buffs, ref CombatBuffTickWork tick)
    {
        for (var i = 0; i < buffs.Count; i++)
            Accumulate(buffs[i], BuffEffectChannel.ThreatPerSecondMaxHpPoints, ref tick.ThreatPoints,
                BuffEffectChannel.HpRegenPerSecond, ref tick.HealPerSecond);
    }

    /// <summary>向存活单位应用周期气血增减、登记自动回复统计并同步派生 Buff 层数。</summary>
    internal static void RestoreHitpoints(CombatPhaseContext context, double amount)
    {
        var unit = context.BuffTick.Unit;
        if (amount == 0 || !unit.IsAlive) return;
        var before = unit.Hitpoints;
        if (amount > 0) amount = PvpSettlement.FinalAmount(context.Encounter, amount);
        unit.Hitpoints = Math.Clamp(unit.Hitpoints + amount, 0, unit.Stats.MaxHitpoints);
        if (!unit.IsAlive)
        {
            unit.Shield = 0;
            CombatDownedCleanup.Run(context.Encounter, unit);
        }
        // 负回复扣血，不计为自动治疗。
        if (unit.Hitpoints > before)
        {
            var healed = unit.Hitpoints - before;
            context.BuffTick.Healed += healed;
            context.Encounter.StatsBook?.RecordHealing(unit, autoRegen: true, healed);
        }
        unit.SyncDerivedStacks();
    }

    /// <summary>按 Buff 实例列表序累加；不能改用预聚合而改变浮点结合顺序。</summary>
    internal static void Accumulate(CombatBuffState buff, BuffEffectChannel channel, ref double first,
        BuffEffectChannel secondChannel, ref double second)
    {
        if (buff.Effects is null) return;
        for (var i = 0; i < buff.Effects.Count; i++)
        {
            var effect = buff.Effects[i];
            if (effect.Channel == channel) first += effect.Value * buff.Stacks;
            else if (effect.Channel == secondChannel) second += effect.Value * buff.Stacks;
        }
    }
}

/// <summary>天雷阵按五秒从存活持有者扣灵力。</summary>
[SystemOrder(100)]
internal sealed class CombatTianleiUpkeepSystem : CombatUnitTickSystem, ICombatFormationUpkeepPhase
{
    internal override string StepName => "Tianlei";
    internal override bool Applies(CombatantState unit, bool directed) => unit.BuffStacks("formation.tianlei") > 0;
    protected override void Consume(CombatPhaseContext context) => Apply(context);

    internal static void Apply(CombatPhaseContext context)
    {
        var unit = context.BuffTick.Unit;
        var before = unit.Manapoints;
        unit.Manapoints = Math.Max(0, unit.Manapoints - unit.Stats.MaxManapoints * 0.01);
        var paid = before - unit.Manapoints;
        context.RecordUpkeep("item.tianlei-formation-disk", paid);
        FabaoCombat.OnManaSpent(unit, paid);
    }
}

/// <summary>血煞阵按五秒从存活持有者扣气血，保底一气血。</summary>
[SystemOrder(200)]
internal sealed class CombatXueshaUpkeepSystem : CombatUnitTickSystem, ICombatFormationUpkeepPhase
{
    internal override string StepName => "Xuesha";
    internal override bool Applies(CombatantState unit, bool directed) => unit.BuffStacks("formation.xuesha") > 0;
    protected override void Consume(CombatPhaseContext context) => Apply(context);

    internal static void Apply(CombatPhaseContext context)
    {
        var unit = context.BuffTick.Unit;
        var before = unit.Hitpoints;
        if (before <= 1d) return;
        unit.Hitpoints = Math.Max(1d, before - unit.Stats.MaxHitpoints * 0.01);
        var paid = before - unit.Hitpoints;
        context.RecordUpkeep("item.xuesha-formation-disk", paid);
        if (paid > 0)
        {
            unit.SyncDerivedStacks();
            CombatHealthLossBatch.Record(context.Encounter, unit, paid, context.EffectAt);
        }
    }
}

/// <summary>五秒回复与阵盘维持都落账后，才转换超过门槛的气血。</summary>
[SystemOrder(100)]
internal sealed class CombatXueqihuadunTickSystem : CombatUnitTickSystem, ICombatAfterRecoveryPhase
{
    protected override void Consume(CombatPhaseContext context) => Apply(context);

    internal static void Apply(CombatPhaseContext context)
        => CombatTraitReactions.ApplyXueqihuadun(context.Encounter, context.BuffTick.Unit, context.EffectAt);
}

/// <summary>整秒燃烧落账，不制造新的命中反应。</summary>
[SystemOrder(100)]
internal sealed class CombatBurnTickSystem : CombatUnitTickSystem, ICombatUnitSecondEndPhase
{
    internal override string StepName => "Burn";
    internal override bool Applies(CombatantState unit, bool directed) => unit.Buffs.Count > 0;
    protected override void Consume(CombatPhaseContext context) => Apply(context);

    internal static void Apply(CombatPhaseContext context)
        => CombatTraitReactions.TickBurn(context.Encounter, context.BuffTick.Unit, context.EffectAt, ref context.Events);
}

/// <summary>养剑术等本秒伤害实际落账后，再读取存活与停手时长。</summary>
[SystemOrder(200)]
internal sealed class CombatYangjianshuTickSystem : CombatUnitTickSystem, ICombatUnitSecondEndPhase
{
    internal override string StepName => "Yangjianshu";
    internal override bool Applies(CombatantState unit, bool directed) => CombatTraitRules.ContainsTrait(unit.Stats.Traits, CombatTraitRules.YangjianshuTraitId);
    protected override void Consume(CombatPhaseContext context) => Apply(context);

    internal static void Apply(CombatPhaseContext context)
        => CombatTraitReactions.TickYangjianshu(context.Encounter, context.BuffTick.Unit, context.EffectAt);
}

/// <summary>周期反应完成后的逐秒自然减层，不改变普通到期时刻。</summary>
internal sealed class CombatBuffDecaySystem : CombatUnitTickSystem, ICombatBuffDecayPhase
{
    protected override void Consume(CombatPhaseContext context) => Apply(context);

    internal static void Apply(CombatPhaseContext context) => context.BuffTick.Unit.DecayBuffStacksPerSecond();
}

/// <summary>整秒结算「生机绽放」全部蓄能层数，对全体存活敌方造成等额术法威力伤害。</summary>
[SystemOrder(100)]
internal sealed class CombatShengjizhanfangTickSystem : CombatPeriodicWaveSystem, ICombatAfterDecayPhase
{
    protected override void Consume(CombatEncounterComponent host, CombatPhaseContext context)
    {
        if (!context.WaveTick.Second) return;
        var encounter = context.Encounter;
        var flipSides = encounter.IsSymmetric && (encounter.Seed & 1L) != 0;
        var firstSide = flipSides ? encounter.Enemies : encounter.PlayerAllies;
        var secondSide = flipSides ? encounter.PlayerAllies : encounter.Enemies;
        List<CombatantState>? casters = null;
        CollectShengjiCasters(encounter, firstSide, ref casters);
        CollectShengjiCasters(encounter, secondSide, ref casters);
        if (casters is null) return;

        // 对称斗法多名施放者同刻引爆生机绽放时开启同刻波次，保证互杀判平且无阵营先手偏向。
        if (encounter.IsSymmetric && casters.Count > 1 && encounter.ActiveWave is null)
        {
            var wave = new SimultaneousCombatWave(context.Events?.Count ?? 0);
            encounter.ActiveWave = wave;
            try
            {
                for (var i = 0; i < casters.Count; i++)
                {
                    wave.BeginActor();
                    CombatTraitReactions.TickShengjiZhanfang(encounter, casters[i], context.EffectAt, ref context.Events);
                }
            }
            finally
            {
                encounter.ActiveWave = null;
            }
            wave.Commit(encounter, ref context.Events);
            return;
        }

        for (var i = 0; i < casters.Count; i++)
        {
            CombatTraitReactions.TickShengjiZhanfang(encounter, casters[i], context.EffectAt, ref context.Events);
        }
    }

    private static void CollectShengjiCasters(CombatEncounterState encounter, IReadOnlyList<CombatantState> units,
        ref List<CombatantState>? casters)
    {
        for (var i = 0; i < units.Count; i++)
        {
            var unit = units[i];
            if (!unit.IsAlive || unit.IsTimeFrozen || unit.BuffStacks(CombatTraitRules.ShengjiZhanfangBuffId) <= 0) continue;
            if (!CombatTraitRules.ContainsTrait(unit.Stats.Traits, CombatTraitRules.ShengjiZhanfangTraitId))
            {
                CombatTraitReactions.ClearShengjiZhanfangStacks(encounter, unit);
                continue;
            }
            (casters ??= new List<CombatantState>(2)).Add(unit);
        }
    }
}

/// <summary>星陨独立的定时装备反应，读取本时刻已完成的单位周期效果。</summary>
[SystemOrder(100)]
internal sealed class CombatXingyunTickSystem : CombatPeriodicWaveSystem, ICombatBeforeExpiryPhase
{
    protected override void Consume(CombatEncounterComponent host, CombatPhaseContext context)
        => CombatEquipmentReactions.TickXingyun(context.Encounter, context.EffectAt, ref context.Events);
}

/// <summary>效果和装备都落账后才移除到期状态；下一个出手相位读取清理后的 Buff。</summary>
internal sealed class CombatBuffExpirySystem : YuoSystem<CombatEncounterComponent>, ICombatBuffExpiryPhase
{
    public override void Run(CombatEncounterComponent host)
    {
        var context = host.PhaseContext!;
        Apply(context);
        context.PhaseConsumed = true;
    }

    internal static void Apply(CombatPhaseContext context)
    {
        Expire(context.Encounter.PlayerAllies, context.EffectAt, ref context.Events);
        Expire(context.Encounter.Enemies, context.EffectAt, ref context.Events);
    }

    private static void Expire(IReadOnlyList<CombatantState> side, double at, ref List<CombatEvent>? events)
    {
        for (var i = 0; i < side.Count; i++)
        {
            var unit = side[i];
            if (unit.Buffs.Count == 0) continue;
            if (unit.IsTimeFrozen)
            {
                // 时间冻结单位仅允许冻结状态自身（如「归寂」）到期解除；若解除后已不再冻结，同刻到期的常规状态一并清理。
                unit.RemoveBuffsWhere(buff => buff.EffectValue(BuffEffectChannel.FreezeUnitClock) > 0 && buff.ExpiresAtSeconds <= at + 1e-9);
                if (unit.IsTimeFrozen) continue;
            }
            // 到期直接返还气血通道（如长生道途「长生返元」）：不吃治疗增幅、不受减疗影响、不触发生机绽放。
            if (unit.IsAlive)
            {
                var delayedHeal = 0d;
                for (var b = 0; b < unit.Buffs.Count; b++)
                {
                    var buff = unit.Buffs[b];
                    if (buff.ExpiresAtSeconds > at + 1e-9) continue;
                    var amount = buff.EffectValue(BuffEffectChannel.DelayedFlatHealOnExpire);
                    if (amount > 0) delayedHeal += amount;
                }
                if (delayedHeal > 1e-9)
                {
                    var healed = Math.Min(unit.Stats.MaxHitpoints - unit.Hitpoints, delayedHeal);
                    if (healed > 1e-9)
                    {
                        unit.Hitpoints = Math.Min(unit.Stats.MaxHitpoints, unit.Hitpoints + healed);
                        unit.SyncDerivedStacks();
                        (events ??= []).Add(new CombatEvent(at, unit.Id, unit.Id, 0, true, CombatDamageKind.True, unit.Hitpoints)
                        {
                            AbilityId = CombatDebuffRules.ChangshengReturnBuffId,
                            Healing = healed,
                            AttackerManapointsAfter = unit.Manapoints,
                            TargetManapointsAfter = unit.Manapoints,
                            AttackerShieldAfter = unit.Shield,
                            TargetShieldAfter = unit.Shield
                        });
                    }
                }
            }
            unit.RemoveBuffsWhere(buff => buff.ExpiresAtSeconds <= at + 1e-9);
        }
    }
}

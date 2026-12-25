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
/// <summary>天雷阵 5 秒灵力维持扣费相位。</summary>
internal interface ICombatTianleiUpkeepPhase : ISystemTag;
/// <summary>血煞阵 5 秒气血维持扣费相位。</summary>
internal interface ICombatXueshaUpkeepPhase : ISystemTag;
/// <summary>「血气化盾」特质 5 秒溢血转盾相位。</summary>
internal interface ICombatXueqihuadunTickPhase : ISystemTag;
/// <summary>燃魂/燃烧整秒持续伤害相位。</summary>
internal interface ICombatBurnTickPhase : ISystemTag;
/// <summary>「养剑术」特质整秒蓄势叠层相位。</summary>
internal interface ICombatYangjianshuTickPhase : ISystemTag;
/// <summary>战内 Buff 逐秒自然减层相位。</summary>
internal interface ICombatBuffDecayPhase : ISystemTag;
/// <summary>「生机绽放」特质整秒消耗叠层术法群伤相位。</summary>
internal interface ICombatShengjizhanfangTickPhase : ISystemTag;
/// <summary>「星陨」装备定时触发相位。</summary>
internal interface ICombatXingyunTickPhase : ISystemTag;
/// <summary>战内 Buff 到期移除相位。</summary>
internal interface ICombatBuffExpiryPhase : ISystemTag;

/// <summary>借用当前成员与其周期动作的记录增量；不进入快照，也不跨单位保留。</summary>
internal struct CombatBuffTickWork(CombatantState unit)
{
    internal readonly CombatantState Unit = unit;
    internal double ThreatPoints;
    internal double HealPerSecond;
    internal double Healed;
    internal double ManaRestored;
    internal double TianleiUpkeep;
    internal double XueshaUpkeep;
    internal double FormationMultiplier;
    internal bool ExternallyTriggered;
    internal IReadOnlyList<CombatantState>? FormationTargets;
}

/// <summary>只编排战内效果的自然边界；具体效果由专用 Tag 消费。</summary>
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
    internal static void AdvanceBoundary(CombatEncounterComponent? host, CombatPhaseContext context,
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
                AdvanceSide(firstSide, host, context, dispatcher, regenTick, secondTick);
                AdvanceSide(secondSide, host, context, dispatcher, regenTick, secondTick);
                if (secondTick)
                {
                    DecaySide(firstSide, host, context, dispatcher);
                    DecaySide(secondSide, host, context, dispatcher);
                    AdvanceShengjiZhanfang(firstSide, secondSide, host, context, dispatcher);
                }
                // 两侧的回复、燃烧与减层先完成；新阵盘保留独立的同刻阵法波，仍在星陨和到期之前。
                if (regenTick)
                    CombatPeriodicFormations.Advance(host, context, dispatcher);
                // 金丹天劫道途周期磨炼（常规战斗 TribulationTrial 为 null 零开销）：流光 10s 叠疾雷、长生 5s 降固定真伤。
                if (encounter.TribulationTrial is { } trial)
                    AdvanceTribulationTrialTicks(encounter, trial, at, regenTick, secondTick, ref context.Events);
                context.BuffTick = default;
            }
            // 转场可能在非整秒；独立供婴网格与自然回复网格重合时，先在单位回复后、法宝前处理。
            if (encounter.PoJing is { Stage: PoJingTrial.JieYing } gate && at >= PoJingCombat.NextBoundary(gate))
                PoJingCombat.Supply(encounter, gate);
            if (at >= CombatEquipmentRules.XingyunTriggerAtSeconds - 1e-9)
                dispatcher.Dispatch<ICombatXingyunTickPhase>(host, context);
            // 到期同刻的最后一跳仍然有效，包括该时刻的星陨反应。
            dispatcher.Dispatch<ICombatBuffExpiryPhase>(host, context);
        }
        finally
        {
            context.BuffTick = default;
            if (deferAlive) encounter.FlushAliveCountNotifications();
        }
    }

    private static void AdvanceSide(IReadOnlyList<CombatantState> side, CombatEncounterComponent? host,
        CombatPhaseContext context, ICombatPhaseDispatcher dispatcher, bool regenTick, bool secondTick)
    {
        for (var i = 0; i < side.Count; i++)
        {
            var unit = side[i];
            if (unit.IsTimeFrozen) continue;
            var alive = unit.IsAlive;
            context.BuffTick = new(unit);
            if (secondTick && unit.Buffs.Count > 0)
            {
                // 两个通道在同一份效果列表上取值；先派发威胁，再派发会改气血的效果。
                CombatBuffTickResources.ReadSecondChannels(unit.Buffs, ref context.BuffTick);
                if (context.BuffTick.ThreatPoints != 0)
                    dispatcher.Dispatch<ICombatBuffThreatTickPhase>(host, context);
                if (context.BuffTick.HealPerSecond != 0 && unit.IsAlive)
                    dispatcher.Dispatch<ICombatBuffHealTickPhase>(host, context);
                // 天象环境规则每秒结算：劫气消散 / 枯荣劫气扣最大生命比例、噬灵雷域扣最大灵力比例。
                ApplyEnvironmentSecondChannels(context.Encounter, unit, context.EffectAt, ref context.Events);
            }
            if (regenTick)
            {
                if (unit.Stats.HpRegen != 0 || unit.Stats.MpRegen != 0 || unit.BuffRegenTickPending)
                    dispatcher.Dispatch<ICombatBuffRecoveryPhase>(host, context);
                if (unit.IsAlive && unit.BuffStacks("formation.tianlei") > 0)
                    dispatcher.Dispatch<ICombatTianleiUpkeepPhase>(host, context);
                if (unit.IsAlive && unit.BuffStacks("formation.xuesha") > 0)
                    dispatcher.Dispatch<ICombatXueshaUpkeepPhase>(host, context);
            }
            if (unit == context.Encounter.Player && context.Encounter.PoJing is { Stage: PoJingTrial.JieYing } trial
                && context.EffectAt >= PoJingCombat.NextBoundary(trial))
                PoJingCombat.Supply(context.Encounter, trial);
            if (secondTick && unit.IsAlive && unit.FabaoItemId.Length > 0)
            {
                // 开罩时若尚有本秒燃烧，改结算同拍甘露；原有甘露已跳，只补 maxKeep 多出的部分。
                var convert = unit.FabaoItemId == "item.fabao-bihuozhao" && unit.BuffStacks(CombatTraitRules.RanhunBuffId) > 0;
                var dewBefore = convert ? unit.BuffStacks("buff.ganlu") : 0;
                FabaoCombat.Tick(context.Encounter, unit);
                if (convert && unit.BuffStacks("buff.ganlu") > dewBefore)
                {
                    context.BuffTick.HealPerSecond = unit.BuffStacks("buff.ganlu") - dewBefore;
                    dispatcher.Dispatch<ICombatBuffHealTickPhase>(host, context);
                }
            }
            RecordPeriodic(context.Encounter.ActionRecorder, context.EffectAt, in context.BuffTick);
            if (regenTick && CombatTraitRules.ContainsTrait(unit.Stats.Traits, CombatTraitRules.XueqihuadunTraitId))
                dispatcher.Dispatch<ICombatXueqihuadunTickPhase>(host, context);
            if (alive != unit.IsAlive) context.Encounter.NotifyAliveCountsChanged();
            if (!secondTick) continue;

            if (unit.IsAlive && unit.Buffs.Count > 0)
                dispatcher.Dispatch<ICombatBurnTickPhase>(host, context);
            if (unit.IsAlive && CombatTraitRules.ContainsTrait(unit.Stats.Traits, CombatTraitRules.YangjianshuTraitId))
                dispatcher.Dispatch<ICombatYangjianshuTickPhase>(host, context);
        }
        context.BuffTick = default;
    }

    private static void DecaySide(IReadOnlyList<CombatantState> side, CombatEncounterComponent? host,
        CombatPhaseContext context, ICombatPhaseDispatcher dispatcher)
    {
        for (var i = 0; i < side.Count; i++)
        {
            var unit = side[i];
            if (unit.Buffs.Count == 0 || unit.IsTimeFrozen) continue;
            context.BuffTick = new(unit);
            dispatcher.Dispatch<ICombatBuffDecayPhase>(host, context);
        }
        context.BuffTick = default;
    }

    private static void AdvanceShengjiZhanfang(IReadOnlyList<CombatantState> firstSide,
        IReadOnlyList<CombatantState> secondSide, CombatEncounterComponent? host,
        CombatPhaseContext context, ICombatPhaseDispatcher dispatcher)
    {
        var encounter = context.Encounter;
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
                    context.BuffTick = new(casters[i]);
                    dispatcher.Dispatch<ICombatShengjizhanfangTickPhase>(host, context);
                }
            }
            finally
            {
                encounter.ActiveWave = null;
            }
            wave.Commit(encounter, ref context.Events);
            context.BuffTick = default;
            return;
        }

        for (var i = 0; i < casters.Count; i++)
        {
            context.BuffTick = new(casters[i]);
            dispatcher.Dispatch<ICombatShengjizhanfangTickPhase>(host, context);
        }
        context.BuffTick = default;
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

    private static void RecordPeriodic(ICombatActionRecorder? recorder, double at, in CombatBuffTickWork tick)
    {
        if (recorder is null || !(tick.Healed > 1e-9 || tick.ManaRestored > 1e-9
            || tick.TianleiUpkeep > 1e-9 || tick.XueshaUpkeep > 1e-9)) return;
        var unit = tick.Unit;
        // 仍是一名成员一条周期动作，不把新增 System 边界写成多段回放。
        recorder.BeginAction(at, unit, DuelRecordActionKind.Periodic);
        try
        {
            if (tick.Healed > 1e-9) recorder.RecordHeal(unit, unit, DuelRecordEffectKind.Heal, tick.Healed);
            if (tick.ManaRestored > 1e-9) recorder.RecordMana(unit, unit, DuelRecordEffectKind.ManaRestore, tick.ManaRestored);
            if (tick.TianleiUpkeep > 1e-9) recorder.RecordUpkeep(unit, tick.TianleiUpkeep, "item.tianlei-formation-disk");
            if (tick.XueshaUpkeep > 1e-9) recorder.RecordUpkeep(unit, tick.XueshaUpkeep, "item.xuesha-formation-disk");
        }
        finally
        {
            recorder.EndAction();
        }
    }

    /// <summary>
    /// 结算单位身上的天象环境规则每秒通道（劫气消散 -1% MaxHP、枯荣劫气扣血、噬灵雷域抽蓝）：
    /// 纯天象衰减不触发反伤、蓄意、擎天或欲速则不达留一血。
    /// </summary>
    private static void ApplyEnvironmentSecondChannels(CombatEncounterState encounter, CombatantState unit,
        double at, ref List<CombatEvent>? events)
    {
        if (!unit.IsAlive || unit.Buffs.Count == 0) return;
        var hpDecayRatio = unit.BuffTotal(BuffEffectChannel.MaxHpDecayPerSecondRatio);
        if (hpDecayRatio > 0)
        {
            var loss = Math.Min(unit.Hitpoints, unit.Stats.MaxHitpoints * hpDecayRatio);
            if (loss > 0)
            {
                unit.Hitpoints = Math.Max(0, unit.Hitpoints - loss);
                if (!unit.IsAlive)
                {
                    unit.Shield = 0;
                    CombatQingtianRules.ClearStacks(encounter, unit);
                    CombatTraitReactions.ClearShengjiZhanfangStacks(encounter, unit);
                    encounter.NotifyAliveCountsChanged();
                }
                unit.SyncDerivedStacks();
                var envId = unit.BuffStacks(CombatDebuffRules.JieyunDecayBuffId) > 0
                    ? CombatDebuffRules.JieyunDecayBuffId
                    : CombatDebuffRules.KurongJieqiBuffId;
                (events ??= []).Add(new CombatEvent(at, unit.Id, unit.Id, loss, true, CombatDamageKind.True, unit.Hitpoints)
                {
                    Arena = encounter.ArenaEffectiveDamage is null ? null : new("periodic") { HpLost = loss, ShieldAbsorbed = 0 },
                    AbilityId = envId,
                    AttackerManapointsAfter = unit.Manapoints,
                    TargetManapointsAfter = unit.Manapoints,
                    AttackerShieldAfter = unit.Shield,
                    TargetShieldAfter = unit.Shield
                });
                CombatFormationReactions.OnUnitHpLost(encounter, unit, loss, at, allowXuejiAccumulate: true, directEvents: events);
            }
        }
        var mpDrainRatio = unit.BuffTotal(BuffEffectChannel.MaxMpDrainPerSecondRatio);
        if (mpDrainRatio > 0 && unit.IsAlive && unit.Manapoints > 0)
        {
            unit.Manapoints = Math.Max(0, unit.Manapoints - unit.Stats.MaxManapoints * mpDrainRatio);
        }
    }

    /// <summary>结算金丹天劫道途周期磨炼：流光每 10 秒叠「疾雷」、长生每 5 秒双方真伤并 2 秒后玩家全额返还、青华每秒 10% 当前血镜像伤劫云、沧溟劫云有蓝时每秒 10% 当前蓝镜像抽劫云蓝。</summary>
    private static void AdvanceTribulationTrialTicks(CombatEncounterState encounter, CombatTribulationTrial trial,
        double at, bool regenTick, bool secondTick, ref List<CombatEvent>? events)
    {
        if (encounter.Enemies.Count == 0) return;
        var cloud = encounter.Enemies[0];
        var player = encounter.Player;
        if (secondTick && trial.GainJileiEvery10Seconds && at > 1e-9
            && Math.Abs(at / 10.0 - Math.Round(at / 10.0)) <= 1e-9
            && cloud.IsAlive)
        {
            var cur = cloud.BuffStacks(CombatDebuffRules.JileiBuffId);
            var next = Math.Min(99.0, cur + 1.0);
            cloud.SetBuff(new CombatBuffState(
                CombatDebuffRules.JileiBuffId,
                CombatTraitRules.BattleLifetimeSeconds,
                next,
                "疾雷",
                ResetOnWave: true,
                Effects: [new BuffEffect(BuffEffectChannel.ActionSpeedPoints, 10.0)]));
        }
        // 青华道途（治疗）：每秒扣除玩家 10% 当前生命（绕盾不致死、不触发蓄意/反伤），将实际扣除量等额同步扣除劫云生命（无视劫云免伤）。
        if (secondTick && trial.PlayerCurrentHpMirrorDrainPerSecondRatio > 0
            && player.IsAlive && cloud.IsAlive)
        {
            var loss = player.Hitpoints * trial.PlayerCurrentHpMirrorDrainPerSecondRatio;
            if (loss > 1e-9)
            {
                var playerBefore = player.Hitpoints;
                player.Hitpoints = Math.Max(0, playerBefore - loss);
                var actualLoss = playerBefore - player.Hitpoints;
                player.SyncDerivedStacks();
                if (actualLoss > 1e-9)
                {
                    encounter.StatsBook?.RecordHit(cloud, player, CombatDamageKind.True, actualLoss, 0, CombatDebuffRules.KurongJieqiBuffId);
                    (events ??= []).Add(new CombatEvent(at, cloud.Id, player.Id, actualLoss, true, CombatDamageKind.True, player.Hitpoints)
                    {
                        AbilityId = CombatDebuffRules.KurongJieqiBuffId,
                        AttackerManapointsAfter = cloud.Manapoints,
                        TargetManapointsAfter = player.Manapoints,
                        AttackerShieldAfter = cloud.Shield,
                        TargetShieldAfter = player.Shield
                    });
                    CombatFormationReactions.OnUnitHpLost(encounter, player, actualLoss, at, allowXuejiAccumulate: true, directEvents: events);
                    if (!cloud.IsAlive) return;
                    var cloudBefore = cloud.Hitpoints;
                    cloud.Hitpoints = Math.Max(0, cloudBefore - actualLoss);
                    var cloudLoss = cloudBefore - cloud.Hitpoints;
                    if (!cloud.IsAlive)
                    {
                        cloud.Shield = 0;
                        CombatQingtianRules.ClearStacks(encounter, cloud);
                        CombatTraitReactions.ClearShengjiZhanfangStacks(encounter, cloud);
                        encounter.NotifyAliveCountsChanged();
                    }
                    cloud.SyncDerivedStacks();
                    if (cloudLoss > 1e-9)
                    {
                        encounter.StatsBook?.RecordHit(player, cloud, CombatDamageKind.True, cloudLoss, 0, CombatDebuffRules.KurongJieqiBuffId);
                        events.Add(new CombatEvent(at, player.Id, cloud.Id, cloudLoss, true, CombatDamageKind.True, cloud.Hitpoints)
                        {
                            AbilityId = CombatDebuffRules.KurongJieqiBuffId,
                            AttackerManapointsAfter = player.Manapoints,
                            TargetManapointsAfter = cloud.Manapoints,
                            AttackerShieldAfter = player.Shield,
                            TargetShieldAfter = cloud.Shield
                        });
                        CombatFormationReactions.OnUnitHpLost(encounter, cloud, cloudLoss, at, allowXuejiAccumulate: true, directEvents: events);
                    }
                }
            }
        }
        // 沧溟道途（灵力）：劫云当前灵力 > 0 时每秒扣除玩家 10% 当前灵力并等额同步扣除劫云灵力；劫云灵力归零后噬灵雷域立即失效。
        if (secondTick && trial.PlayerCurrentMpMirrorDrainPerSecondRatio > 0
            && player.IsAlive && cloud.IsAlive)
        {
            if (cloud.Manapoints <= 1e-9)
            {
                player.RemoveBuffsWhere(static b => CombatDebuffRules.BaseBuffId(b.BuffId) == CombatDebuffRules.ShilingLeiyuBuffId);
            }
            else if (player.Manapoints > 1e-9)
            {
                var drain = player.Manapoints * trial.PlayerCurrentMpMirrorDrainPerSecondRatio;
                var beforeMp = player.Manapoints;
                player.Manapoints = Math.Max(0, beforeMp - drain);
                var actualDrain = beforeMp - player.Manapoints;
                if (actualDrain > 1e-9)
                    cloud.Manapoints = Math.Max(0, cloud.Manapoints - actualDrain);
                if (cloud.Manapoints <= 1e-9)
                    player.RemoveBuffsWhere(static b => CombatDebuffRules.BaseBuffId(b.BuffId) == CombatDebuffRules.ShilingLeiyuBuffId);
            }
        }
        // 长生道途（生命）：每 5 秒对双方各造成 N×基准生命值真实伤害（绕盾、不触发蓄意/反伤），对玩家造成的伤害 2 秒后全额返还。
        if (regenTick && trial.PeriodicTrueDamageEvery5Seconds > 0
            && player.IsAlive && cloud.IsAlive)
        {
            var amount = trial.PeriodicTrueDamageEvery5Seconds;
            var playerSettled = CombatDamageSettlement.Apply(encounter, cloud, player, amount,
                accumulateXuyi: false, bypassShield: true, countQingtian: false, isDirectHit: false, elemental: false);
            if (playerSettled.Damage > 0)
            {
                encounter.StatsBook?.RecordHit(cloud, player, CombatDamageKind.True, playerSettled.Damage, 0, trial.PathId);
                (events ??= []).Add(new CombatEvent(at, cloud.Id, player.Id, playerSettled.Damage, true, CombatDamageKind.True, player.Hitpoints)
                {
                    AbilityId = trial.PathId,
                    AttackerManapointsAfter = cloud.Manapoints,
                    TargetManapointsAfter = player.Manapoints,
                    AttackerShieldAfter = cloud.Shield,
                    TargetShieldAfter = player.Shield
                });
            }
            if (player.IsAlive && playerSettled.Actual > 1e-9 && trial.PeriodicTrueDamageReturnDelaySeconds > 0)
            {
                var seq = (int)Math.Round(at);
                player.SetBuff(JindanTribulationRules.CreateChangshengReturnBuff(
                    playerSettled.Actual, at + trial.PeriodicTrueDamageReturnDelaySeconds, seq));
            }
            if (cloud.IsAlive)
            {
                var cloudSettled = CombatDamageSettlement.Apply(encounter, player, cloud, amount,
                    accumulateXuyi: false, bypassShield: true, countQingtian: false, isDirectHit: false, elemental: false);
                if (cloudSettled.Damage > 0)
                {
                    encounter.StatsBook?.RecordHit(player, cloud, CombatDamageKind.True, cloudSettled.Damage, 0, trial.PathId);
                    (events ??= []).Add(new CombatEvent(at, player.Id, cloud.Id, cloudSettled.Damage, true, CombatDamageKind.True, cloud.Hitpoints)
                    {
                        AbilityId = trial.PathId,
                        AttackerManapointsAfter = player.Manapoints,
                        TargetManapointsAfter = cloud.Manapoints,
                        AttackerShieldAfter = player.Shield,
                        TargetShieldAfter = cloud.Shield
                    });
                }
            }
        }
    }
}

/// <summary>每个具体周期消费者只给自己的同步派发回执，不持有战态。</summary>
internal abstract class CombatBuffEffectSystem : YuoSystem<CombatEncounterComponent>
{
    public sealed override void Run(CombatEncounterComponent encounter)
    {
        var context = encounter.PhaseContext!;
        Consume(context);
        context.PhaseConsumed = true;
    }

    protected abstract void Consume(CombatPhaseContext context);
}

/// <summary>整秒威胁通道，倒地仍照常累计。</summary>
internal sealed class CombatBuffThreatTickSystem : CombatBuffEffectSystem, ICombatBuffThreatTickPhase
{
    protected override void Consume(CombatPhaseContext context) => Apply(context);

    internal static void Apply(CombatPhaseContext context)
    {
        var unit = context.BuffTick.Unit;
        unit.Threat = Math.Max(0, unit.Threat + unit.Stats.MaxHitpoints * context.BuffTick.ThreatPoints / 100);
    }
}

/// <summary>整秒回血（如甘露），独立于面板五秒回复。</summary>
internal sealed class CombatBuffHealTickSystem : CombatBuffEffectSystem, ICombatBuffHealTickPhase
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
internal sealed class CombatBuffRecoverySystem : CombatBuffEffectSystem, ICombatBuffRecoveryPhase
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
            CombatQingtianRules.ClearStacks(context.Encounter, unit);
            CombatTraitReactions.ClearShengjiZhanfangStacks(context.Encounter, unit);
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
internal sealed class CombatTianleiUpkeepSystem : CombatBuffEffectSystem, ICombatTianleiUpkeepPhase
{
    protected override void Consume(CombatPhaseContext context) => Apply(context);

    internal static void Apply(CombatPhaseContext context)
    {
        var unit = context.BuffTick.Unit;
        var before = unit.Manapoints;
        unit.Manapoints = Math.Max(0, unit.Manapoints - unit.Stats.MaxManapoints * 0.01);
        context.BuffTick.TianleiUpkeep = before - unit.Manapoints;
        FabaoCombat.OnManaSpent(unit, context.BuffTick.TianleiUpkeep);
    }
}

/// <summary>血煞阵按五秒从存活持有者扣气血，保底一气血。</summary>
internal sealed class CombatXueshaUpkeepSystem : CombatBuffEffectSystem, ICombatXueshaUpkeepPhase
{
    protected override void Consume(CombatPhaseContext context) => Apply(context);

    internal static void Apply(CombatPhaseContext context)
    {
        var unit = context.BuffTick.Unit;
        var before = unit.Hitpoints;
        if (before <= 1d)
        {
            context.BuffTick.XueshaUpkeep = 0d;
            return;
        }
        unit.Hitpoints = Math.Max(1d, before - unit.Stats.MaxHitpoints * 0.01);
        context.BuffTick.XueshaUpkeep = before - unit.Hitpoints;
        if (context.BuffTick.XueshaUpkeep > 0)
        {
            unit.SyncDerivedStacks();
            CombatFormationReactions.OnUnitHpLost(context.Encounter, unit, context.BuffTick.XueshaUpkeep, context.EffectAt, allowXuejiAccumulate: true);
        }
    }
}

/// <summary>五秒回复与阵盘维持都落账后，才转换超过门槛的气血。</summary>
internal sealed class CombatXueqihuadunTickSystem : CombatBuffEffectSystem, ICombatXueqihuadunTickPhase
{
    protected override void Consume(CombatPhaseContext context) => Apply(context);

    internal static void Apply(CombatPhaseContext context)
        => CombatTraitReactions.ApplyXueqihuadun(context.Encounter, context.BuffTick.Unit, context.EffectAt);
}

/// <summary>整秒燃烧落账，不制造新的命中反应。</summary>
internal sealed class CombatBurnTickSystem : CombatBuffEffectSystem, ICombatBurnTickPhase
{
    protected override void Consume(CombatPhaseContext context) => Apply(context);

    internal static void Apply(CombatPhaseContext context)
        => CombatTraitReactions.TickBurn(context.Encounter, context.BuffTick.Unit, context.EffectAt, ref context.Events);
}

/// <summary>养剑术等本秒伤害实际落账后，再读取存活与停手时长。</summary>
internal sealed class CombatYangjianshuTickSystem : CombatBuffEffectSystem, ICombatYangjianshuTickPhase
{
    protected override void Consume(CombatPhaseContext context) => Apply(context);

    internal static void Apply(CombatPhaseContext context)
        => CombatTraitReactions.TickYangjianshu(context.Encounter, context.BuffTick.Unit, context.EffectAt);
}

/// <summary>周期反应完成后的逐秒自然减层，不改变普通到期时刻。</summary>
internal sealed class CombatBuffDecaySystem : CombatBuffEffectSystem, ICombatBuffDecayPhase
{
    protected override void Consume(CombatPhaseContext context) => Apply(context);

    internal static void Apply(CombatPhaseContext context) => context.BuffTick.Unit.DecayBuffStacksPerSecond();
}

/// <summary>整秒结算「生机绽放」全部蓄能层数，对全体存活敌方造成等额术法威力伤害。</summary>
internal sealed class CombatShengjizhanfangTickSystem : CombatBuffEffectSystem, ICombatShengjizhanfangTickPhase
{
    protected override void Consume(CombatPhaseContext context) => Apply(context);

    internal static void Apply(CombatPhaseContext context)
        => CombatTraitReactions.TickShengjiZhanfang(context.Encounter, context.BuffTick.Unit, context.EffectAt, ref context.Events);
}

/// <summary>星陨独立的定时装备反应，读取本时刻已完成的单位周期效果。</summary>
internal sealed class CombatXingyunTickSystem : CombatBuffEffectSystem, ICombatXingyunTickPhase
{
    protected override void Consume(CombatPhaseContext context) => Apply(context);

    internal static void Apply(CombatPhaseContext context)
        => CombatEquipmentReactions.TickXingyun(context.Encounter, context.EffectAt, ref context.Events);
}

/// <summary>效果和装备都落账后才移除到期状态；下一个出手相位读取清理后的 Buff。</summary>
internal sealed class CombatBuffExpirySystem : CombatBuffEffectSystem, ICombatBuffExpiryPhase
{
    protected override void Consume(CombatPhaseContext context) => Apply(context);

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

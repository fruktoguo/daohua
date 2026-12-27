using DaoHua.Ecs.Combat;
using DaoHua.Ecs.Components;
using Domain.Combat;
using YuoCore.Ecs;

namespace DaoHua.Ecs.Systems;

/// <summary>持有战内状态的单位到达整秒。先结算当次威胁和治疗，再处理环境衰减，早于五秒自然回复。</summary>
internal interface ICombatUnitSecondChannelsPhase : ISystemTag;

/// <summary>单个单位的回复和维持费已落账，即将合并记录本次周期动作。</summary>
internal interface ICombatBeforePeriodicRecordPhase : ISystemTag;

[SystemOrder(100)]
internal sealed class CombatSecondChannelsSystem : CombatUnitTickSystem, ICombatUnitSecondChannelsPhase
{
    protected override void Consume(CombatPhaseContext context)
    {
        ref var tick = ref context.BuffTick;
        var unit = tick.Unit;
        // 同一份状态只扫描一次。先派发威胁，再派发可能改变气血的命令。
        CombatBuffTickResources.ReadSecondChannels(unit.Buffs, ref tick);
        var host = ((EcsCombatTriggerSink)context.Encounter.TriggerSink!).RequireHost(context.Encounter);
        if (tick.ThreatPoints != 0)
            CombatPeriodicDispatch<ICombatBuffThreatTickPhase>.For(host).Run(context);
        if (tick.HealPerSecond != 0 && unit.IsAlive)
            CombatPeriodicDispatch<ICombatBuffHealTickPhase>.For(host).Run(context);
    }
}

[SystemOrder(200)]
internal sealed class CombatEnvironmentTickSystem : CombatUnitTickSystem, ICombatUnitSecondChannelsPhase
{
    protected override void Consume(CombatPhaseContext context)
        => ApplyEnvironmentSecondChannels(context.Encounter, context.BuffTick.Unit, context.EffectAt, ref context.Events);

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
                    CombatDownedCleanup.Run(encounter, unit);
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
                CombatHealthLossBatch.Record(encounter, unit, loss, at, directEvents: events);
            }
        }
        var mpDrainRatio = unit.BuffTotal(BuffEffectChannel.MaxMpDrainPerSecondRatio);
        if (mpDrainRatio > 0 && unit.IsAlive && unit.Manapoints > 0)
        {
            unit.Manapoints = Math.Max(0, unit.Manapoints - unit.Stats.MaxManapoints * mpDrainRatio);
        }
    }
}

[SystemOrder(100)]
internal sealed class CombatSupplyTickSystem : CombatUnitTickSystem, ICombatBeforePeriodicRecordPhase
{
    protected override void Consume(CombatPhaseContext context)
    {
        if (context.BuffTick.Unit == context.Encounter.Player)
            PoJingCombat.SupplyIfDue(context.Encounter, context.EffectAt);
    }
}

/// <summary>转场可能在非整秒。全部周期波完成后复查独立供婴网格，早于星陨和到期清理。</summary>
[SystemOrder(50)]
internal sealed class CombatSupplyBoundarySystem : CombatPeriodicWaveSystem, ICombatBeforeExpiryPhase
{
    protected override void Consume(CombatEncounterComponent host, CombatPhaseContext context)
        => PoJingCombat.SupplyIfDue(context.Encounter, context.EffectAt);
}

[SystemOrder(200)]
internal sealed class CombatFabaoTickSystem : CombatUnitTickSystem, ICombatBeforePeriodicRecordPhase
{
    internal override bool Applies(CombatantState unit, bool directed) => unit.FabaoItemId.Length > 0;

    protected override void Consume(CombatPhaseContext context)
    {
        ref var tick = ref context.BuffTick;
        var unit = tick.Unit;
        if (!tick.Second || !unit.IsAlive) return;
        // 开罩时若尚有本秒燃烧，改结算同拍甘露。原有甘露已跳，只补 maxKeep 多出的部分。
        var convert = unit.FabaoItemId == "item.fabao-bihuozhao" && unit.BuffStacks(CombatTraitRules.RanhunBuffId) > 0;
        var dewBefore = convert ? unit.BuffStacks("buff.ganlu") : 0;
        FabaoCombat.Tick(context.Encounter, unit);
        if (convert && unit.BuffStacks("buff.ganlu") > dewBefore)
        {
            tick.HealPerSecond = unit.BuffStacks("buff.ganlu") - dewBefore;
            var host = ((EcsCombatTriggerSink)context.Encounter.TriggerSink!).RequireHost(context.Encounter);
            CombatPeriodicDispatch<ICombatBuffHealTickPhase>.For(host).Run(context);
        }
    }
}

/// <summary>每个全场周期波拥有自己的同刻提交边界，后一个波读取前一个波的提交结果。</summary>
internal abstract class CombatPeriodicWaveSystem : YuoSystem<CombatEncounterComponent>, IRequiredTagStep
{
    internal static void Dispatch<TTag>(CombatEncounterComponent host, CombatPhaseContext context,
        ICombatPhaseDispatcher dispatcher, bool second, bool recovery) where TTag : ISystemTag
    {
        var previous = context.WaveTick;
        context.WaveTick = (second, recovery, RequiredTagSteps<TTag>.Begin(host.Entity));
        try
        {
            dispatcher.Dispatch<TTag>(host, context);
            if (context.WaveTick.Progress.Missing is { } missing)
                throw new InvalidOperationException($"战斗相位 {typeof(TTag).Name} 缺少消费回执：{missing}。");
        }
        finally { context.WaveTick = previous; }
    }

    public sealed override void Run(CombatEncounterComponent host)
    {
        var context = host.PhaseContext!;
        Consume(host, context);
        context.WaveTick.Progress.Complete(this);
        context.PhaseConsumed = true;
    }

    protected abstract void Consume(CombatEncounterComponent host, CombatPhaseContext context);
}

[SystemOrder(200)]
internal sealed class CombatFormationWaveSystem : CombatPeriodicWaveSystem, ICombatAfterDecayPhase
{
    protected override void Consume(CombatEncounterComponent host, CombatPhaseContext context)
    {
        if (!context.WaveTick.Recovery) return;
        var outer = context.BuffTick;
        try { CombatPeriodicFormations.Advance(host, context); }
        finally { context.BuffTick = outer; }
    }
}

[SystemOrder(300)]
internal sealed class CombatTribulationTickSystem : CombatPeriodicWaveSystem, ICombatAfterDecayPhase
{
    protected override void Consume(CombatEncounterComponent host, CombatPhaseContext context)
    {
        if (context.Encounter.TribulationTrial is { } trial)
            AdvanceTribulationTrialTicks(context.Encounter, trial, context.EffectAt,
                context.WaveTick.Recovery, context.WaveTick.Second, ref context.Events);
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
                    CombatHealthLossBatch.Record(encounter, player, actualLoss, at, directEvents: events);
                    if (!cloud.IsAlive) return;
                    var cloudBefore = cloud.Hitpoints;
                    cloud.Hitpoints = Math.Max(0, cloudBefore - actualLoss);
                    var cloudLoss = cloudBefore - cloud.Hitpoints;
                    if (!cloud.IsAlive)
                    {
                        cloud.Shield = 0;
                        CombatDownedCleanup.Run(encounter, cloud);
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
                        CombatHealthLossBatch.Record(encounter, cloud, cloudLoss, at, directEvents: events);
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
                accumulateLoss: false, bypassShield: true, countOpposingHit: false, isDirectHit: false, elemental: false);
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
                    accumulateLoss: false, bypassShield: true, countOpposingHit: false, isDirectHit: false, elemental: false);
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

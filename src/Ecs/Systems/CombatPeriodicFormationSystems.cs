using DaoHua.Ecs.Combat;
using DaoHua.Ecs.Components;
using Domain.Combat;
using YuoCore.Ecs;

namespace DaoHua.Ecs.Systems;

/// <summary>单个布阵者执行全部周期阵法；自然五秒与额外引动共享消费顺序。</summary>
internal interface ICombatExecuteFormations : ISystemTag;

/// <summary>单个布阵者的额外引动，不推进五秒时钟，也不模拟受击。</summary>
internal interface ICombatTriggerActiveFormations : ISystemTag;

internal sealed class CombatTriggerActiveFormationsSystem : YuoSystem<CombatEncounterComponent>, ICombatTriggerActiveFormations
{
    internal static void TriggerActiveFormations(CombatEncounterState encounter, CombatantState caster,
        IReadOnlyList<CombatantState>? targets, ref List<CombatEvent>? events)
    {
        if (!caster.IsAlive || caster.IsTimeFrozen) return;
        var context = new CombatPhaseContext
        {
            Encounter = encounter, EffectAt = encounter.ElapsedSeconds, Events = events,
            BuffTick = new(caster) { FormationTargets = targets }
        };
        void Dispatch(CombatEncounterComponent host)
            => EcsCombatPhaseDispatcher.Instance.Dispatch<ICombatTriggerActiveFormations>(host, context);
        if (encounter.TriggerSink is EcsCombatTriggerSink sink) Dispatch(sink.RequireHost(encounter));
        else CombatEventAdvanceSystem.RunInIsolatedHost(encounter, Dispatch);
        events = context.Events;
    }

    public override void Run(CombatEncounterComponent host)
    {
        var context = host.PhaseContext!;
        CombatPeriodicFormations.DispatchForUnit(context.BuffTick.Unit, host, context,
            EcsCombatPhaseDispatcher.Instance, externallyTriggered: true);
        context.PhaseConsumed = true;
    }
}

/// <summary>额外引动只按本次指定目标或最高威胁选敌，不占用自然反击冷却。前一次打击后重新选敌。</summary>
internal abstract class CombatDirectedFormationSystem : CombatBuffEffectSystem
{
    protected abstract string ItemId { get; }
    protected abstract void Strike(CombatPhaseContext context, CombatantState target);

    protected sealed override void Consume(CombatPhaseContext context)
    {
        var encounter = context.Encounter;
        var caster = context.BuffTick.Unit;
        var opponents = encounter.OpponentsOf(caster);
        CombatantState? SelectTarget()
        {
            if (context.BuffTick.FormationTargets is { } targets)
                foreach (var target in targets)
                    if (opponents.Contains(target) && CombatDamageSettlement.IsTargetAlive(encounter, target)) return target;
            return CombatGengjinTickSystem.PickHighestThreatAlive(encounter, opponents);
        }

        if (SelectTarget() is not { } target) return;
        encounter.ActionRecorder?.BeginAction(context.EffectAt, caster, DuelRecordActionKind.Formation, ItemId);
        try { Strike(context, target); }
        finally { encounter.ActionRecorder?.EndAction(); }
    }
}

[SystemOrder(50)]
internal sealed class CombatTianleiDirectedSystem : CombatDirectedFormationSystem, ICombatExecuteFormations
{
    protected override CombatPeriodicConsumer Receipt => CombatPeriodicConsumer.Tianlei;
    protected override string ItemId => "item.tianlei-formation-disk";
    protected override void Strike(CombatPhaseContext context, CombatantState target)
        => CombatTriggerMath.StrikeTianlei(context.Encounter, context.BuffTick.Unit, target, context.EffectAt, ref context.Events);
}

[SystemOrder(60)]
internal sealed class CombatXueshaDirectedSystem : CombatDirectedFormationSystem, ICombatExecuteFormations
{
    protected override CombatPeriodicConsumer Receipt => CombatPeriodicConsumer.Xuesha;
    protected override string ItemId => "item.xuesha-formation-disk";
    protected override void Strike(CombatPhaseContext context, CombatantState target)
        => CombatTriggerMath.StrikeXuesha(context.Encounter, context.BuffTick.Unit, target, context.EffectAt, ref context.Events);
}

/// <summary>5 秒周期阵法调度器：按种子奇偶决定阵营先后序收集施放者；对称斗法多施放者并入同刻波次，不在途中裁决胜负。</summary>
internal static class CombatPeriodicFormations
{
    /// <summary>在 5 秒网格点执行全场存活阵法持有者的周期打击与授盾。</summary>
    internal static void Advance(CombatEncounterComponent? host, CombatPhaseContext context, ICombatPhaseDispatcher dispatcher)
    {
        var encounter = context.Encounter;
        List<CombatantState>? casters = null;
        var flipOrder = encounter.IsSymmetric && (encounter.Seed & 1L) != 0;
        CollectPeriodicFormationCasters(flipOrder ? encounter.Enemies : encounter.PlayerAllies, ref casters);
        CollectPeriodicFormationCasters(flipOrder ? encounter.PlayerAllies : encounter.Enemies, ref casters);
        if (casters is null) return;

        if (encounter.IsSymmetric && casters.Count > 1 && encounter.ActiveWave is null)
        {
            var wave = new SimultaneousCombatWave(context.Events?.Count ?? 0);
            encounter.ActiveWave = wave;
            try
            {
                for (var i = 0; i < casters.Count; i++)
                {
                    wave.BeginActor();
                    DispatchForUnit(casters[i], host, context, dispatcher);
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
            DispatchForUnit(casters[i], host, context, dispatcher);
    }

    internal static void DispatchForUnit(CombatantState caster, CombatEncounterComponent? host,
        CombatPhaseContext context, ICombatPhaseDispatcher dispatcher, bool externallyTriggered = false)
    {
        if (!caster.IsAlive) return;
        context.BuffTick = new(caster)
        {
            ExternallyTriggered = externallyTriggered,
            FormationTargets = externallyTriggered ? context.BuffTick.FormationTargets : null,
            FormationMultiplier = PercentValue.Multiplier(caster.Stats.FormationDamageBonusPoints, PercentCurveMode.Linear)
        };
        CombatPeriodicDispatch.Run<ICombatExecuteFormations>(host, context, dispatcher,
            CombatPeriodicEligibility.Formations(caster)
            | (externallyTriggered ? CombatPeriodicEligibility.Upkeep(caster) : CombatPeriodicConsumer.None));
    }

    private static void CollectPeriodicFormationCasters(IReadOnlyList<CombatantState> units, ref List<CombatantState>? casters)
    {
        for (var i = 0; i < units.Count; i++)
        {
            var unit = units[i];
            if (!unit.IsAlive || unit.IsTimeFrozen) continue;
            if (CombatPeriodicEligibility.Formations(unit) != CombatPeriodicConsumer.None)
            {
                (casters ??= new List<CombatantState>(2)).Add(unit);
            }
        }
    }
}

/// <summary>庚金按最高威胁选一个存活敌人，实际落账后触发燃魂与威胁。</summary>
[SystemOrder(100)]
internal sealed class CombatGengjinTickSystem : CombatBuffEffectSystem, ICombatExecuteFormations
{
    protected override CombatPeriodicConsumer Receipt => CombatPeriodicConsumer.Gengjin;
    protected override void Consume(CombatPhaseContext context) => Apply(context);

    internal static void Apply(CombatPhaseContext context)
    {
        var encounter = context.Encounter;
        var caster = context.BuffTick.Unit;
        var at = context.EffectAt;
        var wave = encounter.ActiveWave as SimultaneousCombatWave;
        var recorder = encounter.ActionRecorder;
        var opponents = encounter.OpponentsOf(caster);
        var formationMult = context.BuffTick.FormationMultiplier;

        var manaCost = context.BuffTick.ExternallyTriggered ? 0 : caster.Stats.MaxManapoints * 0.02;
        var availMana = wave is not null ? wave.GetEffectiveMana(caster) : caster.Manapoints;
        var target = PickHighestThreatAlive(encounter, opponents);
        if (target is not null && availMana >= manaCost - 1e-9)
        {
            if (manaCost > 0)
            {
                if (wave is not null) wave.AddManaDelta(caster, -manaCost);
                else caster.Manapoints = Math.Max(0, caster.Manapoints - manaCost);
                FabaoCombat.OnManaSpent(caster, manaCost, wave);
            }

            var eff = caster.EffectiveStats;
            var rawDamage = (eff.AttackPower * 1.80 + 25.0) * formationMult
                * CombatConsumables.FormationMultiplier(caster, "formation.gengjin");
            var strikeElement = FabaoCombat.ResolveElement(caster, CombatElement.Metal);
            var strikeStats = eff with
            {
                AttackPower = rawDamage,
                DamageKind = CombatDamageKind.Physical,
                Element = strikeElement,
                TotalDamageBonusPoints = caster.Stats.TotalDamageBonusPoints + caster.BuffTotal(BuffEffectChannel.DamageBonusPoints)
            };
            var damage = Math.Max(0, DeterministicCombatEngine.ResolveStrikeDamage(strikeStats, target, isTalismanOrFormation: true, encounter: encounter));
            recorder?.BeginAction(at, caster, DuelRecordActionKind.Periodic, "item.gengjin-formation-disk");
            try
            {
                if (manaCost > 0)
                    recorder?.RecordUpkeep(caster, manaCost, "item.gengjin-formation-disk");
                if (damage > 0)
                {
                    var wasAlive = CombatDamageSettlement.IsTargetAlive(encounter, target);
                    var arena = ArenaBattle.Detail(encounter, "periodic");
                    var settled = CombatDamageSettlement.Apply(encounter, caster, target, damage, arena: arena);
                    var dealtDamage = settled.Damage;
                    CombatTraitReactions.ApplyRanhun(caster, target, strikeElement, settled.Actual, at, encounter);
                    if (wave is not null) wave.AddThreatDelta(caster, dealtDamage);
                    else caster.Threat += dealtDamage;
                    encounter.StatsBook?.RecordHit(caster, target, CombatDamageKind.Physical, dealtDamage, Math.Max(0, rawDamage - dealtDamage), "item.gengjin-formation-disk");
                    recorder?.RecordDamage(caster, target, DuelRecordEffectKind.FormationStrike,
                        CombatDamageKind.Physical, strikeElement, DuelRecordHitMark.Hit, dealtDamage,
                        "item.gengjin-formation-disk", targetDowned: wasAlive && !CombatDamageSettlement.IsTargetAlive(encounter, target));
                    (context.Events ??= []).Add(new CombatEvent(at, caster.Id, target.Id,
                        dealtDamage, true, CombatDamageKind.Physical, target.Hitpoints)
                    {
                        Arena = arena, AbilityId = "item.gengjin-formation-disk",
                        AttackerManapointsAfter = caster.Manapoints,
                        TargetManapointsAfter = target.Manapoints,
                        AttackerShieldAfter = caster.Shield,
                        TargetShieldAfter = target.Shield
                    });
                }
            }
            finally
            {
                recorder?.EndAction();
            }
        }
    }

    internal static CombatantState? PickHighestThreatAlive(CombatEncounterState encounter, IReadOnlyList<CombatantState> units)
    {
        CombatantState? best = null;
        for (var i = 0; i < units.Count; i++)
        {
            var unit = units[i];
            if (!CombatDamageSettlement.IsTargetAlive(encounter, unit)) continue;
            if (best is null || unit.EffectiveThreat > best.EffectiveThreat)
                best = unit;
        }
        return best;
    }
}

/// <summary>焚天阵按敌方阵容顺序逐个结算火行法术群攻，并合并记录为单条周期动作。</summary>
[SystemOrder(200)]
internal sealed class CombatFentianTickSystem : CombatBuffEffectSystem, ICombatExecuteFormations
{
    protected override CombatPeriodicConsumer Receipt => CombatPeriodicConsumer.Fentian;
    protected override void Consume(CombatPhaseContext context) => Apply(context);

    internal static void Apply(CombatPhaseContext context)
    {
        var encounter = context.Encounter;
        var caster = context.BuffTick.Unit;
        var at = context.EffectAt;
        var wave = encounter.ActiveWave as SimultaneousCombatWave;
        var recorder = encounter.ActionRecorder;
        var opponents = encounter.OpponentsOf(caster);
        var formationMult = context.BuffTick.FormationMultiplier;

        var manaCost = context.BuffTick.ExternallyTriggered ? 0 : caster.Stats.MaxManapoints * 0.04;
        var availMana = wave is not null ? wave.GetEffectiveMana(caster) : caster.Manapoints;
        var hasAliveOpponent = false;
        for (var i = 0; i < opponents.Count; i++)
            if (CombatDamageSettlement.IsTargetAlive(encounter, opponents[i])) { hasAliveOpponent = true; break; }
        if (hasAliveOpponent && availMana >= manaCost - 1e-9)
        {
            if (manaCost > 0)
            {
                if (wave is not null) wave.AddManaDelta(caster, -manaCost);
                else caster.Manapoints = Math.Max(0, caster.Manapoints - manaCost);
                FabaoCombat.OnManaSpent(caster, manaCost, wave);
            }

            var eff = caster.EffectiveStats;
            var rawDamage = (eff.SpellAttack * 1.20 + caster.Stats.MaxManapoints * 0.10) * formationMult
                * CombatConsumables.FormationMultiplier(caster, "formation.fentian");
            var strikeElement = FabaoCombat.ResolveElement(caster, CombatElement.Fire);
            var strikeStats = eff with
            {
                AttackPower = rawDamage,
                DamageKind = CombatDamageKind.Spell,
                Element = strikeElement,
                TotalDamageBonusPoints = caster.Stats.TotalDamageBonusPoints + caster.BuffTotal(BuffEffectChannel.DamageBonusPoints)
            };
            recorder?.BeginAction(at, caster, DuelRecordActionKind.Periodic, "item.fentian-formation-disk");
            try
            {
                if (manaCost > 0)
                    recorder?.RecordUpkeep(caster, manaCost, "item.fentian-formation-disk");
                for (var i = 0; i < opponents.Count; i++)
                {
                    var foe = opponents[i];
                    if (!CombatDamageSettlement.IsTargetAlive(encounter, foe)) continue;
                    var damage = DeterministicCombatEngine.ResolveStrikeDamage(
                        strikeStats, foe, out var incomingKind, isTalismanOrFormation: true, encounter: encounter);
                    if (damage <= 0) continue;
                    var wasAlive = CombatDamageSettlement.IsTargetAlive(encounter, foe);
                    var arena = ArenaBattle.Detail(encounter, "periodic");
                    var settled = CombatDamageSettlement.Apply(encounter, caster, foe, damage, arena: arena);
                    var dealtDamage = settled.Damage;
                    CombatTraitReactions.ApplyRanhun(caster, foe, strikeElement, settled.Actual, at, encounter);
                    if (wave is not null) wave.AddThreatDelta(caster, dealtDamage);
                    else caster.Threat += dealtDamage;
                    encounter.StatsBook?.RecordHit(caster, foe, incomingKind, dealtDamage, Math.Max(0, rawDamage - dealtDamage), "item.fentian-formation-disk");
                    recorder?.RecordDamage(caster, foe, DuelRecordEffectKind.FormationStrike,
                        incomingKind, strikeElement, DuelRecordHitMark.Hit, dealtDamage,
                        "item.fentian-formation-disk", targetDowned: wasAlive && !CombatDamageSettlement.IsTargetAlive(encounter, foe));
                    (context.Events ??= []).Add(new CombatEvent(at, caster.Id, foe.Id,
                        dealtDamage, true, incomingKind, foe.Hitpoints)
                    {
                        Arena = arena, AbilityId = "item.fentian-formation-disk",
                        AttackerManapointsAfter = caster.Manapoints,
                        TargetManapointsAfter = foe.Manapoints,
                        AttackerShieldAfter = caster.Shield,
                        TargetShieldAfter = foe.Shield
                    });
                }
            }
            finally
            {
                recorder?.EndAction();
            }
        }
    }
}

/// <summary>镇岳的周期自盾与受击反震是两件事，按五秒网格扣蓝后授盾。</summary>
[SystemOrder(300)]
internal sealed class CombatZhenyueShieldTickSystem : CombatBuffEffectSystem, ICombatExecuteFormations
{
    protected override CombatPeriodicConsumer Receipt => CombatPeriodicConsumer.Zhenyue;
    protected override void Consume(CombatPhaseContext context) => Apply(context);

    internal static void Apply(CombatPhaseContext context)
    {
        var encounter = context.Encounter;
        var caster = context.BuffTick.Unit;
        var at = context.EffectAt;
        var wave = encounter.ActiveWave as SimultaneousCombatWave;
        var recorder = encounter.ActionRecorder;

        var manaCost = context.BuffTick.ExternallyTriggered ? 0 : caster.Stats.MaxManapoints * 0.02;
        var availMana = wave is not null ? wave.GetEffectiveMana(caster) : caster.Manapoints;
        var shieldGain = caster.Stats.MaxHitpoints * 0.05 * CombatConsumables.FormationMultiplier(caster, "formation.zhenyue");
        if (shieldGain > 0 && availMana >= manaCost - 1e-9)
        {
            if (manaCost > 0)
            {
                if (wave is not null) wave.AddManaDelta(caster, -manaCost);
                else caster.Manapoints = Math.Max(0, caster.Manapoints - manaCost);
                FabaoCombat.OnManaSpent(caster, manaCost, wave);
            }
            if (wave is not null) wave.AddShieldGain(caster, shieldGain);
            else caster.Shield += shieldGain;
            recorder?.BeginAction(at, caster, DuelRecordActionKind.Periodic, "item.zhenyue-formation-disk");
            try
            {
                if (manaCost > 0)
                    recorder?.RecordUpkeep(caster, manaCost, "item.zhenyue-formation-disk");
                recorder?.RecordBuff(caster, caster, "formation.zhenyue", 1, DuelRecordActionKind.Periodic, at, "item.zhenyue-formation-disk");
            }
            finally
            {
                recorder?.EndAction();
            }
        }
    }
}

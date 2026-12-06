using DaoHua.Ecs.Combat;
using DaoHua.Ecs.Components;
using Domain.Combat;
using YuoCore.Ecs;

namespace DaoHua.Ecs.Systems;

internal interface ICombatGengjinTickPhase : ISystemTag;
internal interface ICombatFentianTickPhase : ISystemTag;
internal interface ICombatZhenyueShieldTickPhase : ISystemTag;

/// <summary>同刻按原种子侧序收集施放者；对称多施放保留同一波，不在途中裁决胜负。</summary>
internal static class CombatPeriodicFormations
{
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

    private static void DispatchForUnit(CombatantState caster, CombatEncounterComponent? host,
        CombatPhaseContext context, ICombatPhaseDispatcher dispatcher)
    {
        if (!caster.IsAlive) return;
        context.BuffTick = new(caster)
        {
            FormationMultiplier = PercentValue.Multiplier(caster.Stats.FormationDamageBonusPoints, PercentCurveMode.Linear)
        };
        if (caster.BuffStacks("formation.gengjin") > 0)
            dispatcher.Dispatch<ICombatGengjinTickPhase>(host, context);
        if (caster.BuffStacks("formation.fentian") > 0)
            dispatcher.Dispatch<ICombatFentianTickPhase>(host, context);
        if (caster.BuffStacks("formation.zhenyue") > 0)
            dispatcher.Dispatch<ICombatZhenyueShieldTickPhase>(host, context);
    }

    private static void CollectPeriodicFormationCasters(IReadOnlyList<CombatantState> units, ref List<CombatantState>? casters)
    {
        for (var i = 0; i < units.Count; i++)
        {
            var unit = units[i];
            if (!unit.IsAlive) continue;
            if (unit.BuffStacks("formation.gengjin") > 0
                || unit.BuffStacks("formation.fentian") > 0
                || unit.BuffStacks("formation.zhenyue") > 0)
            {
                (casters ??= new List<CombatantState>(2)).Add(unit);
            }
        }
    }
}

/// <summary>庚金按最高威胁选一个存活敌人，实际落账后触发燃魂与威胁。</summary>
internal sealed class CombatGengjinTickSystem : CombatBuffEffectSystem, ICombatGengjinTickPhase
{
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

        var manaCost = caster.Stats.MaxManapoints * 0.02;
        var availMana = wave is not null ? wave.GetEffectiveMana(caster) : caster.Manapoints;
        var target = PickHighestThreatAlive(encounter, opponents);
        if (target is not null && availMana >= manaCost - 1e-9)
        {
            if (wave is not null) wave.AddManaDelta(caster, -manaCost);
            else caster.Manapoints = Math.Max(0, caster.Manapoints - manaCost);

            var eff = caster.EffectiveStats;
            var rawDamage = (eff.AttackPower * 1.80 + 25.0) * formationMult;
            var strikeElement = CombatTraitRules.ResolveDamageElement(caster.Stats.Traits, CombatElement.Metal);
            var strikeStats = eff with
            {
                AttackPower = rawDamage,
                DamageKind = CombatDamageKind.Physical,
                Element = strikeElement,
                TotalDamageBonusPoints = caster.Stats.TotalDamageBonusPoints + caster.BuffTotal(BuffEffectChannel.DamageBonusPoints)
            };
            var damage = Math.Max(0, DeterministicCombatEngine.ResolveStrikeDamage(strikeStats, target, isTalismanOrFormation: true));
            recorder?.BeginAction(at, caster, DuelRecordActionKind.Periodic, "item.gengjin-formation-disk");
            try
            {
                if (manaCost > 0)
                    recorder?.RecordUpkeep(caster, manaCost, "item.gengjin-formation-disk");
                if (damage > 0)
                {
                    var wasAlive = CombatDamageSettlement.IsTargetAlive(encounter, target);
                    var settled = CombatDamageSettlement.Apply(encounter, caster, target, damage);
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
                        AbilityId = "item.gengjin-formation-disk",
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

    private static CombatantState? PickHighestThreatAlive(CombatEncounterState encounter, IReadOnlyList<CombatantState> units)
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

/// <summary>焚天在原阵容次序内逐个给敌方结算，并为本次群攻记一条周期动作。</summary>
internal sealed class CombatFentianTickSystem : CombatBuffEffectSystem, ICombatFentianTickPhase
{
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

        var manaCost = caster.Stats.MaxManapoints * 0.04;
        var availMana = wave is not null ? wave.GetEffectiveMana(caster) : caster.Manapoints;
        var hasAliveOpponent = false;
        for (var i = 0; i < opponents.Count; i++)
            if (CombatDamageSettlement.IsTargetAlive(encounter, opponents[i])) { hasAliveOpponent = true; break; }
        if (hasAliveOpponent && availMana >= manaCost - 1e-9)
        {
            if (wave is not null) wave.AddManaDelta(caster, -manaCost);
            else caster.Manapoints = Math.Max(0, caster.Manapoints - manaCost);

            var eff = caster.EffectiveStats;
            var rawDamage = (eff.SpellAttack * 1.20 + caster.Stats.MaxManapoints * 0.10) * formationMult;
            var strikeElement = CombatTraitRules.ResolveDamageElement(caster.Stats.Traits, CombatElement.Fire);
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
                    var damage = Math.Max(0, DeterministicCombatEngine.ResolveStrikeDamage(strikeStats, foe, isTalismanOrFormation: true));
                    if (damage <= 0) continue;
                    var wasAlive = CombatDamageSettlement.IsTargetAlive(encounter, foe);
                    var settled = CombatDamageSettlement.Apply(encounter, caster, foe, damage);
                    var dealtDamage = settled.Damage;
                    CombatTraitReactions.ApplyRanhun(caster, foe, strikeElement, settled.Actual, at, encounter);
                    if (wave is not null) wave.AddThreatDelta(caster, dealtDamage);
                    else caster.Threat += dealtDamage;
                    encounter.StatsBook?.RecordHit(caster, foe, CombatDamageKind.Spell, dealtDamage, Math.Max(0, rawDamage - dealtDamage), "item.fentian-formation-disk");
                    recorder?.RecordDamage(caster, foe, DuelRecordEffectKind.FormationStrike,
                        CombatDamageKind.Spell, strikeElement, DuelRecordHitMark.Hit, dealtDamage,
                        "item.fentian-formation-disk", targetDowned: wasAlive && !CombatDamageSettlement.IsTargetAlive(encounter, foe));
                    (context.Events ??= []).Add(new CombatEvent(at, caster.Id, foe.Id,
                        dealtDamage, true, CombatDamageKind.Spell, foe.Hitpoints)
                    {
                        AbilityId = "item.fentian-formation-disk",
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
internal sealed class CombatZhenyueShieldTickSystem : CombatBuffEffectSystem, ICombatZhenyueShieldTickPhase
{
    protected override void Consume(CombatPhaseContext context) => Apply(context);

    internal static void Apply(CombatPhaseContext context)
    {
        var encounter = context.Encounter;
        var caster = context.BuffTick.Unit;
        var at = context.EffectAt;
        var wave = encounter.ActiveWave as SimultaneousCombatWave;
        var recorder = encounter.ActionRecorder;

        var manaCost = caster.Stats.MaxManapoints * 0.02;
        var availMana = wave is not null ? wave.GetEffectiveMana(caster) : caster.Manapoints;
        var shieldGain = caster.Stats.MaxHitpoints * 0.05;
        if (shieldGain > 0 && availMana >= manaCost - 1e-9)
        {
            if (wave is not null) wave.AddManaDelta(caster, -manaCost);
            else caster.Manapoints = Math.Max(0, caster.Manapoints - manaCost);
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

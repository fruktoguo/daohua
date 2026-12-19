using Domain.Combat;

namespace DaoHua.Ecs;

/// <summary>擎天的固定层量子；逐段扣减由伤害裁决供给，所有状态写入沿用 Buff Tag。</summary>
internal static class CombatQingtianRules
{
    internal const double GuardCap = 50;
    internal const double RageCap = 10;

    private static readonly IReadOnlyList<BuffEffect> GuardEffects = Array.AsReadOnly(new BuffEffect[]
    {
        new(BuffEffectChannel.DefensePostRatio, 0.01),
        new(BuffEffectChannel.MagicResistancePostRatio, 0.01)
    });

    /// <summary>一次实际气血/护盾损失必须来自敌侧；同刻调用方在实际提交后批量加层。</summary>
    internal static bool CountsHit(CombatantState source, CombatantState target, double loss)
        => loss > 0 && target.IsAlive && source.Side != target.Side
            && CombatTraitRules.ContainsTrait(target.Stats.Traits, CombatTraitRules.QingtianZhinuTraitId)
            && target.BuffStacks(CombatTraitRules.QingtianBuffId) < GuardCap;

    /// <summary>到达 50 层时给 1 层初怒，不消费擎天双抗。</summary>
    internal static void AddGuard(CombatEncounterState? encounter, CombatantState unit, double hits)
    {
        var before = unit.BuffStacks(CombatTraitRules.QingtianBuffId);
        if (before >= GuardCap) return;
        var guard = new CombatBuffState(CombatTraitRules.QingtianBuffId,
            CombatTraitRules.BattleLifetimeSeconds, hits, "擎天", ResetOnWave: true, Effects: GuardEffects);
        var applied = CombatBuffTags.GrantAbility(encounter, unit, unit, guard, GuardCap, keepMax: false);
        if (encounter?.ActiveWave is null && applied > 0)
        {
            encounter?.ActionRecorder?.RecordBuff(unit, unit, CombatTraitRules.QingtianBuffId, applied,
                DuelRecordActionKind.Trait, encounter.ElapsedSeconds, CombatTraitRules.QingtianZhinuTraitId);
        }
        if (applied >= GuardCap || (encounter?.ActiveWave is not null && Math.Min(GuardCap, before + hits) >= GuardCap))
            AddRage(encounter, unit);
    }

    /// <summary>普攻完成后发放新怒层；同刻延迟写入，不改变本次攻击的旧层。</summary>
    internal static void AddRage(CombatEncounterState? encounter, CombatantState unit)
    {
        if (unit.BuffStacks(CombatTraitRules.QingtianRageBuffId) >= RageCap) return;
        var rage = new CombatBuffState(CombatTraitRules.QingtianRageBuffId,
            CombatTraitRules.BattleLifetimeSeconds, 1, "擎天之怒", ResetOnWave: true);
        var applied = CombatBuffTags.GrantAbility(encounter, unit, unit, rage, RageCap, keepMax: false);
        if (encounter?.ActiveWave is null && applied > 0)
        {
            encounter?.ActionRecorder?.RecordBuff(unit, unit, CombatTraitRules.QingtianRageBuffId, applied,
                DuelRecordActionKind.Trait, encounter.ElapsedSeconds, CombatTraitRules.QingtianZhinuTraitId);
        }
    }

    /// <summary>阵亡或波次结束时清除两种状态。</summary>
    internal static void ClearStacks(CombatEncounterState? encounter, CombatantState unit)
    {
        if (unit.Buffs.Count == 0) return;
        if (unit.BuffStacks(CombatTraitRules.QingtianBuffId) > 0)
            CombatBuffTags.Commit(encounter, new(CombatBuffWriteKind.Remove, unit, CombatTraitRules.QingtianBuffId));
        if (unit.BuffStacks(CombatTraitRules.QingtianRageBuffId) > 0)
            CombatBuffTags.Commit(encounter, new(CombatBuffWriteKind.Remove, unit, CombatTraitRules.QingtianRageBuffId));
    }

    /// <summary>以本次普攻视角的旧怒层与双抗计算独立物理威力，不能合并进非线性的主段威力。</summary>
    internal static (double Raw, double Mitigated) RageDamage(CombatantState attacker, CombatantState target, double rage)
    {
        var source = attacker.EffectiveStats;
        var defense = target.EffectiveStats;
        var raw = (source.Defense + source.MagicResistance) * 0.10 * rage;
        var mitigated = DeterministicCombatEngine.ApplyCategoryResistance(raw, defense.Defense, defense.ResistanceScale)
            * PercentValue.Multiplier(defense.PhysicalDamageReductionPoints, PercentCurveMode.NonLinear)
            * PercentValue.Multiplier(defense.DamageAbsorptionPoints + target.BonusAbsorptionPoints
                + target.BuffTotal(BuffEffectChannel.DamageAbsorptionPoints), PercentCurveMode.NonLinear);
        var fixedReduction = defense.FixedDamageReduction + defense.FixedPhysicalDamageReduction;
        return (raw, Math.Max(0, mitigated - fixedReduction));
    }

    /// <summary>附伤落账与战报：不再进入吸血、反伤或其他命中钩子。</summary>
    internal static bool LandRageDamage(CombatEncounterState encounter, CombatantState attacker, CombatantState target,
        double at, (double Raw, double Mitigated) power, bool mainDealtDamage, List<CombatEvent> events)
    {
        if (power.Mitigated <= 0 || !CombatDamageSettlement.IsTargetAlive(encounter, target)) return false;
        var arena = ArenaBattle.Detail(encounter, "passive");
        var dealt = CombatDamageSettlement.Apply(encounter, attacker, target, power.Mitigated,
            accumulateXuyi: false, rageFollowup: true, countQingtian: !mainDealtDamage, arena: arena).Damage;
        if (dealt <= 0) return false;

        const string id = CombatTraitRules.QingtianZhinuTraitId;
        if (encounter.ActiveWave is SimultaneousCombatWave wave) wave.AddThreatDelta(attacker, dealt);
        else attacker.Threat += dealt;
        encounter.StatsBook?.RecordHit(attacker, target, CombatDamageKind.Physical, dealt, Math.Max(0, power.Raw - dealt), id);
        encounter.ActionRecorder?.RecordDamage(attacker, target, DuelRecordEffectKind.TraitBurst, CombatDamageKind.Physical,
            CombatElement.None, DuelRecordHitMark.Hit, dealt, id, targetDowned: !CombatDamageSettlement.IsTargetAlive(encounter, target));
        events.Add(new CombatEvent(at, attacker.Id, target.Id, dealt, true, CombatDamageKind.Physical, target.Hitpoints)
        {
            Arena = arena, AbilityId = id,
            AttackerShieldAfter = attacker.Shield,
            TargetShieldAfter = target.Shield
        });
        return true;
    }
}

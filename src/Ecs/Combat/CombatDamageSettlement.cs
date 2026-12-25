using Domain.Combat;

namespace DaoHua.Ecs;

/// <summary>斗法和竞技场的独立最终乘区。治疗只缩放入账量，不改生机绽放等机制读取的额定量。</summary>
internal static class PvpSettlement
{
    internal static double FinalAmount(CombatEncounterState? encounter, double amount)
        => encounter is { IsSymmetric: true, PoJing: null } ? amount * 0.25 : amount;
}

/// <summary>各类战斗伤害共用的最终扣血裁决，统一留一、实际损失、蓄意与存活人数变化。</summary>
internal static class CombatDamageSettlement
{
    /// <summary>已定额的物理附伤只走物理减免，不再叠乘攻方增伤或暴击。</summary>
    internal static double ExtraPhysicalDamage(double raw, double resistanceBase, CombatantState target)
    {
        var defense = target.EffectiveStats;
        var mitigated = DeterministicCombatEngine.ApplyCategoryResistance(raw, defense.Defense, resistanceBase)
            * PercentValue.Multiplier(defense.PhysicalDamageReductionPoints, PercentCurveMode.NonLinear)
            * PercentValue.Multiplier(defense.DamageAbsorptionPoints + target.BonusAbsorptionPoints
                + target.BuffTotal(BuffEffectChannel.DamageAbsorptionPoints), PercentCurveMode.NonLinear);
        var fixedReduction = defense.FixedDamageReduction + defense.FixedPhysicalDamageReduction;
        return Math.Max(0, mitigated - fixedReduction);
    }

    /// <summary>按来源特质限制致死伤害；不改变其他伤害乘区。</summary>
    internal static double Limit(CombatantState attacker, double hitpoints, double damage)
        => hitpoints > 1 && damage >= hitpoints
            && CombatTraitRules.ContainsTrait(attacker.Stats.Traits, CombatTraitRules.HasteTraitId)
            ? hitpoints - 1 : damage;

    /// <summary>扣除护盾与生命并返回裁决总伤害及实际扣血；对称同刻波次期间暂存至波次缓冲区统一落账。</summary>
    internal static (double Damage, double Actual) Apply(CombatEncounterState? encounter,
        CombatantState attacker, CombatantState target, double damage, bool accumulateXuyi = true, bool bypassShield = false,
        bool rageFollowup = false, bool countQingtian = true, double shieldDamageMultiplier = 1.0,
        bool isDirectHit = true, bool accumulateXueji = true, bool isHealthCost = false, ArenaEventDetail? arena = null,
        bool elemental = true, bool basicHit = false)
    {
        // 进入伤害裁决即是攻击；同刻目标先行倒地、未命中或零伤也要区别于纯增益和治疗。
        if (arena is not null) arena.HpLost = arena.ShieldAbsorbed = 0;
        // 三生镜倍率不进面板，落伤前仅应用一次，同刻波次的预览与提交沿用同一结果。
        if (!isHealthCost)
        {
            if (attacker.MirrorMana > 0) damage *= attacker.MirrorMana / (attacker.MirrorMana + 165000);
            if (target.MirrorMana > 0) damage *= 1 + 495000 / target.MirrorMana;
        }
        if (encounter?.ArenaEffectiveDamage is not null && attacker.Side != target.Side)
            damage *= ArenaBattle.DamageMultiplier(encounter.ElapsedSeconds);
        if (encounter?.ActiveWave is SimultaneousCombatWave wave)
        {
            var deferred = wave.RecordDamage(encounter, attacker, target, damage, accumulateXuyi, bypassShield,
                rageFollowup, countQingtian, isDirectHit, accumulateXueji, isHealthCost, arena, elemental, basicHit);
            return (deferred.Damage, deferred.Actual);
        }
        CombatantState? dan = null;
        if (!isHealthCost && encounter?.PoJing is { Stage: not PoJingTrial.XinMo } trial && target == encounter.Enemies[0])
        {
            if (trial.Stage == PoJingTrial.JieYing || !target.IsAlive) return (0, 0);
            dan = target;
            target = encounter.Player;
        }
        if (!target.IsAlive) return (0, 0);
        var remainingDamage = Math.Max(0, damage);
        // 单次直接打击护体抵挡（如「天罡护体符」：抵挡 80%，单次抵挡上限为自身 MaxHP × 200%，抵挡后消散；不被持续伤害消耗）。
        if (isDirectHit && remainingDamage > 0 && target.Buffs.Count > 0)
        {
            var blockRatio = Math.Clamp(target.BuffTotal(BuffEffectChannel.NextHitDamageBlockRatio), 0d, 1d);
            if (blockRatio > 1e-12)
            {
                var maxHpRatio = Math.Max(0d, target.BuffTotal(BuffEffectChannel.NextHitDamageBlockMaxHpRatio));
                var maxBlock = maxHpRatio > 0d ? target.Stats.MaxHitpoints * maxHpRatio : remainingDamage;
                var blocked = Math.Min(remainingDamage * blockRatio, maxBlock);
                remainingDamage = Math.Max(0d, remainingDamage - blocked);
                target.RemoveBuffsWhere(static b => b.EffectValue(BuffEffectChannel.NextHitDamageBlockRatio) > 0);
            }
        }
        if (!isHealthCost) remainingDamage = PvpSettlement.FinalAmount(encounter, remainingDamage);
        var shieldAbsorbed = 0d;
        if (!bypassShield && target.Shield > 0 && remainingDamage > 0)
        {
            if (shieldDamageMultiplier > 1.0 + 1e-12)
            {
                // 破盾增效（如四阶都天神雷 2×）：每 1 点原伤可消耗 multiplier 点护盾；击碎护盾后仅未耗尽原伤按 1× 扣血。
                var maxShieldBreak = remainingDamage * shieldDamageMultiplier;
                shieldAbsorbed = Math.Min(target.Shield, maxShieldBreak);
                target.Shield = Math.Max(0, target.Shield - shieldAbsorbed);
                remainingDamage = Math.Max(0, remainingDamage - shieldAbsorbed / shieldDamageMultiplier);
            }
            else
            {
                shieldAbsorbed = Math.Min(target.Shield, remainingDamage);
                target.Shield = Math.Max(0, target.Shield - shieldAbsorbed);
                remainingDamage -= shieldAbsorbed;
            }
        }
        var hpDamage = remainingDamage > 0 ? Limit(attacker, target.Hitpoints, remainingDamage) : 0;
        var before = target.Hitpoints;
        target.Hitpoints = Math.Max(0, before - hpDamage);
        var actual = before - target.Hitpoints;
        if (!isHealthCost) JindanReactions.Zhenhai(attacker, target, actual);
        if (basicHit && actual > 0) CombatEquipmentReactions.LightMingmie(attacker, actual);
        // 转嫁段只派发一次命中。丹体扣血不进护盾、吸血、反伤或新的命中链。
        if (dan is not null) dan.Hitpoints = Math.Max(0, dan.Hitpoints - actual);
        ArenaBattle.Record(encounter, attacker, target, actual, shieldAbsorbed, arena);
        if (!target.IsAlive) target.Shield = 0;
        target.SyncDerivedStacks();
        if (!isHealthCost && encounter is not null)
            FabaoCombat.OnDamage(encounter, attacker, target, actual, elemental && !rageFollowup);
        if (accumulateXuyi && actual > 0 && target.IsAlive
            && CombatTraitRules.ContainsTrait(target.Stats.Traits, CombatTraitRules.XuyiTraitId))
        {
            var gain = CombatBuffState.NormalizeStacks(actual * CombatTraitRules.LevelScale(target, CombatTraitRules.XuyiTraitId));
            if (gain > 0) CombatTraitReactions.AddXuyiStacks(encounter, target, gain);
        }
        var totalDealt = dan is null ? shieldAbsorbed + hpDamage : actual;
        if (!rageFollowup && !ReferenceEquals(attacker, target) && totalDealt > 0 && target.IsAlive)
            CombatEquipmentReactions.AddJianjueStacks(encounter, target, 1);
        if (countQingtian && CombatQingtianRules.CountsHit(attacker, target, shieldAbsorbed + actual))
            CombatQingtianRules.AddGuard(encounter, target, 1);
        if (!target.IsAlive)
        {
            CombatQingtianRules.ClearStacks(encounter, target);
            CombatTraitReactions.ClearShengjiZhanfangStacks(encounter, target);
            encounter?.NotifyAliveCountsChanged();
        }
        if (accumulateXueji && actual > 0 && encounter is not null)
            CombatFormationReactions.OnUnitHpLost(encounter, target, actual, encounter.ElapsedSeconds, allowXuejiAccumulate: true);
        return (totalDealt, actual);
    }

    /// <summary>读取当前上下文下目标是否存活（同刻波次内读当前出手者视角虚拟存活，常规读真实存活）。</summary>
    internal static bool IsTargetAlive(CombatEncounterState? encounter, CombatantState target)
        => encounter?.ActiveWave is SimultaneousCombatWave wave ? wave.IsLocallyAlive(target) : target.IsAlive;

    /// <summary>即时与衍生伤害使用实时增伤 Buff，避免只读静态面板遗漏欲速则不达等修饰。</summary>
    internal static CombatantStats StrikeStats(CombatantState unit, double power, CombatDamageKind kind, CombatElement element)
        => unit.EffectiveStats with
        {
            AttackPower = power, DamageKind = kind, Element = element,
            TotalDamageBonusPoints = unit.Stats.TotalDamageBonusPoints + unit.BuffTotal(BuffEffectChannel.DamageBonusPoints)
        };
}

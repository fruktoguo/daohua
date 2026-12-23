using Domain.Combat;

namespace DaoHua.Ecs;

/// <summary>
/// 战斗阵盘反应结算（总纲 §20.3.2）：
/// 承载「血祭阵」（<c>formation.xueji</c>）的全场掉血蓄层（「血祭」<c>buff.xueji</c>）与满额术法爆发。
/// 规则边界：
/// 1) 仅记录实际气血扣除（护盾抵挡不计），全场敌我任意单位掉血均按 <c>floor(实际扣血)</c> 为存活且未时间冻结的布阵者叠层；
/// 2) 当层数严格超过布阵者最大生命值且存在存活敌方时，立即清空层数并对当前绝对生命值最高的存活敌方造成等同层数的标准阵法术法直伤；
/// 3) 血祭阵自身爆发伤害永不再为任何单位的「血祭」充能，杜绝嵌套循环；
/// 4) 「血祭」为单场战斗内蓄能状态（<c>ResetOnWave = true</c>），每场战斗（波次）结束后自动清空。
/// </summary>
internal static class CombatFormationReactions
{
    private readonly record struct PlannedXuejiBurst(
        CombatantState Caster,
        CombatantState Target,
        double Damage,
        double Unmitigated,
        CombatDamageKind IncomingKind,
        CombatElement Element);

    /// <summary>
    /// 任意战斗单位发生实际气血损失后调用：驱动全场所有存活、未时间冻结的「血祭阵」布阵者叠层，并在超限时立即爆发。
    /// 对称同刻波次期间仅累计整层增量至波次缓冲区，交由 <see cref="CommitWaveXueji"/> 在波末对称结算。
    /// </summary>
    internal static void OnUnitHpLost(
        CombatEncounterState? encounter,
        CombatantState victim,
        double actualLoss,
        double atSeconds,
        bool allowXuejiAccumulate = true,
        List<CombatEvent>? directEvents = null)
    {
        if (!allowXuejiAccumulate || encounter is null || !(actualLoss > 0)) return;
        var gain = CombatBuffState.NormalizeStacks(actualLoss);
        if (gain <= 0) return;

        if (encounter.ActiveWave is SimultaneousCombatWave wave)
        {
            wave.AddXuejiGain(gain);
            return;
        }

        // 先遍历与确定性对称顺序一致，避免无血祭阵战斗产生额外集合分配。
        var flip = encounter.IsSymmetric && (encounter.Seed & 1L) != 0;
        var firstSide = flip ? encounter.SideB : encounter.SideA;
        var secondSide = flip ? encounter.SideA : encounter.SideB;
        ProcessSide(encounter, firstSide, gain, atSeconds, directEvents);
        ProcessSide(encounter, secondSide, gain, atSeconds, directEvents);
    }

    /// <summary>
    /// 对称同刻波次收尾时统一结算本波累积的全场血祭层数：
    /// 若双方均在同一刻越过阈值，先按波末冻结快照共同锁定目标并计算各自爆发伤害，再统一落账，保证镜像对称。
    /// </summary>
    internal static void CommitWaveXueji(
        CombatEncounterState encounter,
        double totalGain,
        double atSeconds,
        ref List<CombatEvent>? events)
    {
        if (!(totalGain > 0)) return;
        var flip = encounter.IsSymmetric && (encounter.Seed & 1L) != 0;
        var firstSide = flip ? encounter.SideB : encounter.SideA;
        var secondSide = flip ? encounter.SideA : encounter.SideB;

        List<PlannedXuejiBurst>? planned = null;
        CollectWaveBursts(encounter, firstSide, totalGain, atSeconds, ref planned);
        CollectWaveBursts(encounter, secondSide, totalGain, atSeconds, ref planned);

        if (planned is not { Count: > 0 }) return;
        for (var i = 0; i < planned.Count; i++)
        {
            var burst = planned[i];
            if (!burst.Target.IsAlive) continue;
            ExecutePlannedBurst(encounter, burst, atSeconds, ref events, forceAppendToEvents: true);
        }
    }

    private static void ProcessSide(
        CombatEncounterState encounter,
        IReadOnlyList<CombatantState> side,
        double gain,
        double atSeconds,
        List<CombatEvent>? directEvents)
    {
        for (var i = 0; i < side.Count; i++)
        {
            var caster = side[i];
            if (!caster.IsAlive || caster.IsTimeFrozen
                || caster.BuffStacks(CombatFormationRules.XuejiFormationBuffId) <= 0)
                continue;
            var nextStacks = AddXuejiStacks(encounter, caster, gain, atSeconds);
            if (!(nextStacks > caster.Stats.MaxHitpoints)) continue;

            var target = SelectHighestAbsoluteHpOpponent(encounter, caster);
            if (target is null) continue;

            var burst = PrepareBurst(encounter, caster, target, nextStacks);
            var emitList = directEvents;
            ExecutePlannedBurst(encounter, burst, atSeconds, ref emitList, forceAppendToEvents: false);
        }
    }

    private static void CollectWaveBursts(
        CombatEncounterState encounter,
        IReadOnlyList<CombatantState> side,
        double totalGain,
        double atSeconds,
        ref List<PlannedXuejiBurst>? planned)
    {
        for (var i = 0; i < side.Count; i++)
        {
            var caster = side[i];
            if (!caster.IsAlive || caster.IsTimeFrozen
                || caster.BuffStacks(CombatFormationRules.XuejiFormationBuffId) <= 0)
                continue;
            var nextStacks = AddXuejiStacks(encounter, caster, totalGain, atSeconds);
            if (!(nextStacks > caster.Stats.MaxHitpoints)) continue;

            var target = SelectHighestAbsoluteHpOpponent(encounter, caster);
            if (target is null) continue;
            (planned ??= []).Add(PrepareBurst(encounter, caster, target, nextStacks));
        }
    }

    /// <summary>向布阵者叠加「血祭」战内层数，并返回叠层后的总层数。</summary>
    private static double AddXuejiStacks(CombatEncounterState encounter, CombatantState caster, double gain, double atSeconds)
    {
        var nextStacks = caster.BuffStacks(CombatFormationRules.XuejiStackBuffId) + gain;
        var state = new CombatBuffState(
            CombatFormationRules.XuejiStackBuffId,
            CombatTraitRules.BattleLifetimeSeconds,
            nextStacks,
            CombatFormationRules.XuejiStackBuffName,
            ResetOnWave: true);
        CombatBuffTags.Commit(encounter, new(CombatBuffWriteKind.Set, caster, Buff: state));
        encounter.ActionRecorder?.RecordBuff(caster, caster, CombatFormationRules.XuejiStackBuffId, nextStacks,
            DuelRecordActionKind.Formation, atSeconds, CombatFormationRules.XuejiFormationItemId);
        return nextStacks;
    }

    /// <summary>从对方存活单位中选取当前绝对生命值最高者（同血量取列表先出现者）。</summary>
    private static CombatantState? SelectHighestAbsoluteHpOpponent(CombatEncounterState encounter, CombatantState caster)
    {
        var opponents = encounter.OpponentsOf(caster);
        CombatantState? best = null;
        var highestHp = -1d;
        for (var i = 0; i < opponents.Count; i++)
        {
            var foe = opponents[i];
            if (!foe.IsAlive) continue;
            if (foe.Hitpoints > highestHp)
            {
                highestHp = foe.Hitpoints;
                best = foe;
            }
        }
        return best;
    }

    /// <summary>先清零布阵者的「血祭」层数（防重入），再按标准阵法术法直伤口径计算本次爆发威力。</summary>
    private static PlannedXuejiBurst PrepareBurst(
        CombatEncounterState encounter,
        CombatantState caster,
        CombatantState target,
        double stacks)
    {
        CombatBuffTags.Commit(encounter, new(CombatBuffWriteKind.Remove, caster, CombatFormationRules.XuejiStackBuffId));
        var rawDamage = stacks * CombatConsumables.FormationMultiplier(caster, CombatFormationRules.XuejiFormationBuffId)
            * PercentValue.Multiplier(caster.Stats.FormationDamageBonusPoints, PercentCurveMode.Linear);
        var strikeElement = FabaoCombat.ResolveElement(caster, CombatElement.None);
        var damageBonusPoints = caster.Stats.TotalDamageBonusPoints + caster.BuffTotal(BuffEffectChannel.DamageBonusPoints);
        var strikeStats = caster.EffectiveStats with
        {
            AttackPower = rawDamage,
            DamageKind = CombatDamageKind.Spell,
            Element = strikeElement,
            TotalDamageBonusPoints = damageBonusPoints
        };
        var unmitigated = rawDamage * PercentValue.Multiplier(damageBonusPoints, PercentCurveMode.Linear);
        var damage = DeterministicCombatEngine.ResolveStrikeDamage(
            strikeStats, target, out var incomingKind, isTalismanOrFormation: true, encounter: encounter);
        return new PlannedXuejiBurst(caster, target, damage, unmitigated, incomingKind, strikeElement);
    }

    /// <summary>将一次已快照的血祭爆发落账，禁止为任何单位的「血祭」再次充能。</summary>
    private static void ExecutePlannedBurst(
        CombatEncounterState encounter,
        in PlannedXuejiBurst burst,
        double atSeconds,
        ref List<CombatEvent>? events,
        bool forceAppendToEvents)
    {
        if (!(burst.Damage > 0)) return;
        var caster = burst.Caster;
        var target = burst.Target;
        var wasTargetAlive = target.IsAlive;
        encounter.ActionRecorder?.BeginAction(atSeconds, caster, DuelRecordActionKind.Formation, CombatFormationRules.XuejiFormationItemId);
        try
        {
            var arena = ArenaBattle.Detail(encounter, "passive");
            var settled = CombatDamageSettlement.Apply(
                encounter, caster, target, burst.Damage,
                accumulateXuyi: true,
                bypassShield: false,
                rageFollowup: false,
                countQingtian: true,
                shieldDamageMultiplier: 1.0,
                isDirectHit: true,
                accumulateXueji: false, arena: arena);
            CombatTraitReactions.ApplyRanhun(caster, target, burst.Element, settled.Actual, atSeconds, encounter);
            caster.Threat += settled.Damage;
            encounter.StatsBook?.RecordHit(caster, target, burst.IncomingKind,
                settled.Damage, Math.Max(0, burst.Unmitigated - settled.Damage), CombatFormationRules.XuejiFormationItemId);
            encounter.ActionRecorder?.RecordDamage(caster, target, DuelRecordEffectKind.FormationStrike,
                burst.IncomingKind, burst.Element, DuelRecordHitMark.Hit, settled.Damage,
                CombatFormationRules.XuejiFormationItemId,
                targetDowned: wasTargetAlive && !target.IsAlive);
            var ev = new CombatEvent(atSeconds, caster.Id, target.Id,
                settled.Damage, true, burst.IncomingKind, target.Hitpoints)
            {
                Arena = arena, AbilityId = CombatFormationRules.XuejiFormationItemId,
                AttackerManapointsAfter = caster.Manapoints,
                TargetManapointsAfter = target.Manapoints,
                AttackerShieldAfter = caster.Shield,
                TargetShieldAfter = target.Shield
            };
            if (forceAppendToEvents) (events ??= []).Add(ev);
            else if (events is not null) events.Add(ev);
            else (encounter.DerivedEvents ??= []).Add(ev);
        }
        finally
        {
            encounter.ActionRecorder?.EndAction();
        }
    }
}

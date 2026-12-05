using Domain.Combat;

namespace DaoHua.Ecs;

/// <summary>
/// 战斗触发器效果数学：内联分发与 RunSystem 实体分发两条路径共用同一实现，
/// 保证无实体宿主（纯领域测试、斗法推演）与实体宿主的结算逐位一致。
/// 参数点数由调用方实时读取 Stats.Effects 传入——实体路径的标记组件只是
/// 「该效果开启」的能力开关，不携带参数；挂摘由 CombatTriggerSurface.Sync 按 Effects 重评估。
/// </summary>
public static class CombatTriggerMath
{
    /// <summary>气血汲取：命中后攻击方按实际伤害比例回复气血，产出治疗衍生事件。</summary>
    public static void HpDrain(CombatHitContext context, double points)
    {
        if (!context.Hit || context.Damage <= 0 || !context.Attacker.IsAlive) return;
        if (points <= 0) return;
        var rawHeal = context.Damage * points / 100
            * PercentValue.Multiplier(context.Attacker.EffectiveStats.Effects.HealingBonusPoints, PercentCurveMode.Linear);
        if (rawHeal <= 0) return;
        if (context.Encounter.ActiveWave is SimultaneousCombatWave wave)
        {
            wave.RecordHeal(context.Encounter, context.Attacker, context.Attacker, DuelRecordEffectKind.HpDrain, rawHeal);
            context.Emit(new CombatEvent(context.AtSeconds, context.Attacker.Id, context.Attacker.Id,
                0, true, context.AttackStats.DamageKind, context.Attacker.Hitpoints)
            { AbilityId = context.AbilityId, Healing = rawHeal });
            return;
        }
        var healing = Math.Min(context.Attacker.Stats.MaxHitpoints - context.Attacker.Hitpoints, rawHeal);
        if (healing <= 0) return;
        context.Attacker.Hitpoints += healing;
        // 气血汲取按攻击方归属计入「其他治疗」输出。
        context.Encounter.StatsBook?.RecordHealing(context.Attacker, autoRegen: false, healing, CombatStatSources.HpDrain);
        context.Encounter.ActionRecorder?.RecordHeal(context.Attacker, context.Attacker, DuelRecordEffectKind.HpDrain, healing);
        context.Emit(new CombatEvent(context.AtSeconds, context.Attacker.Id, context.Attacker.Id,
            0, true, context.AttackStats.DamageKind, context.Attacker.Hitpoints)
        { AbilityId = context.AbilityId, Healing = healing });
    }

    /// <summary>灵力汲取：命中后按实际伤害从目标灵力池偷取；目标减多少算多少，攻击方只装得下的部分。</summary>
    public static void ManaDrain(CombatHitContext context, double points)
    {
        if (!context.Hit || context.Damage <= 0 || !context.Attacker.IsAlive) return;
        if (points <= 0) return;
        if (context.Encounter.ActiveWave is SimultaneousCombatWave wave)
        {
            var drainedWave = Math.Min(wave.GetEffectiveMana(context.Target), context.Damage * points / 100);
            if (drainedWave <= 0) return;
            wave.AddManaDelta(context.Target, -drainedWave);
            wave.AddManaDelta(context.Attacker, drainedWave);
            context.Encounter.ActionRecorder?.RecordMana(context.Attacker, context.Target, DuelRecordEffectKind.ManaDrain, drainedWave);
            return;
        }
        var drained = Math.Min(context.Target.Manapoints, context.Damage * points / 100);
        if (drained <= 0) return;
        context.Target.Manapoints -= drained;
        context.Attacker.Manapoints = Math.Min(context.Attacker.Stats.MaxManapoints,
            context.Attacker.Manapoints + drained);
        context.Encounter.ActionRecorder?.RecordMana(context.Attacker, context.Target, DuelRecordEffectKind.ManaDrain, drained);
    }

    /// <summary>受击后以自身有效双抗反弹物理伤害，经过攻击方护甲与物理减伤，不再判定命中和暴击。</summary>
    public static void DamageReflect(CombatHitContext context)
    {
        if (!context.Hit || context.Damage <= 0) return;
        var reflectorStats = context.Target.EffectiveStats;
        var points = reflectorStats.Effects.DamageReflectPoints;
        if (points <= 0) return;
        if (!CombatDamageSettlement.IsTargetAlive(context.Encounter, context.Attacker)) return;
        var rawDamage = (reflectorStats.Defense + reflectorStats.MagicResistance) * points / 100;
        var attackerStats = context.Attacker.EffectiveStats;
        var damage = DeterministicCombatEngine.ApplyCategoryResistance(rawDamage, attackerStats.Defense, attackerStats.ResistanceScale)
            * PercentValue.Multiplier(attackerStats.PhysicalDamageReductionPoints, PercentCurveMode.NonLinear);
        if (damage <= 0) return;
        var reflected = CombatDamageSettlement.Apply(context.Encounter, context.Target, context.Attacker, damage).Damage;
        if (context.Encounter.ActiveWave is SimultaneousCombatWave wave)
            wave.AddThreatDelta(context.Target, reflected);
        else
            context.Target.Threat += reflected;
        // 原受击方计物理输出，原攻击方计物理承伤与减免。
        context.Encounter.StatsBook?.RecordHit(context.Target, context.Attacker,
            CombatDamageKind.Physical, reflected, Math.Max(0, rawDamage - reflected), CombatStatSources.Reflect);
        context.Encounter.ActionRecorder?.RecordDamage(context.Target, context.Attacker, DuelRecordEffectKind.Reflect,
            CombatDamageKind.Physical, CombatElement.None, DuelRecordHitMark.Hit, reflected,
            targetDowned: !CombatDamageSettlement.IsTargetAlive(context.Encounter, context.Attacker));
        context.Emit(new CombatEvent(context.AtSeconds, context.Target.Id, context.Attacker.Id,
            reflected, true, CombatDamageKind.Physical, context.Attacker.Hitpoints)
        {
            AttackerManapointsAfter = context.Target.Manapoints,
            TargetManapointsAfter = context.Attacker.Manapoints,
            AttackerShieldAfter = context.Target.Shield,
            TargetShieldAfter = context.Attacker.Shield
        });
    }

    /// <summary>
    /// 受击涨威胁（力微饭否类嘲讽）：受击方按减免链前原始威力 <see cref="CombatHitContext.RawDamage"/>
    /// 折算点数累积自身威胁；未命中不算「受到伤害」，零原始伤害不产生威胁。
    /// </summary>
    public static void ThreatOnTaken(CombatHitContext context, double points)
    {
        if (!context.Hit || points <= 0) return;
        var gained = context.RawDamage * points / 100;
        if (gained <= 0) return;
        if (context.Encounter.ActiveWave is SimultaneousCombatWave wave)
            wave.AddThreatDelta(context.Target, gained);
        else
            context.Target.Threat += gained;
    }

    /// <summary>
    /// 阵盘受击反击反应：任意单位受到有效伤害时，敌对阵营在场存活且持有天雷阵/血煞阵的单位
    /// 各自独立判定 20% 概率触发天雷或血煞反击（通过 OpponentsOf 原生支持双侧对称触发）。
    /// </summary>
    public static void FormationReactiveStrike(CombatHitContext context)
    {
        var encounter = context.Encounter;
        if (!context.Hit || context.Damage <= 0 || !CombatDamageSettlement.IsTargetAlive(encounter, context.Target)) return;
        var wave = encounter.ActiveWave as SimultaneousCombatWave;
        var allies = encounter.OpponentsOf(context.Target);

        for (var i = 0; i < allies.Count; i++)
        {
            var ally = allies[i];
            if (!ally.IsAlive || !CombatDamageSettlement.IsTargetAlive(encounter, context.Target)) continue;

            // 1. 天雷阵盘：20% 几率触发木系雷击，每秒最多 1 次，耗蓝 1%
            if (ally.BuffStacks("formation.tianlei") > 0)
            {
                var canTrigger = ally.LastTianleiTriggerAtSeconds < 0
                    || (context.AtSeconds - ally.LastTianleiTriggerAtSeconds) >= 1.0 - 1e-9;
                var manaCost = ally.Stats.MaxManapoints * 0.01;
                var availMana = wave is not null ? wave.GetEffectiveMana(ally) : ally.Manapoints;
                if (canTrigger && availMana >= manaCost && context.NextRoll() < 0.20)
                {
                    if (wave is not null) wave.AddManaDelta(ally, -manaCost);
                    else ally.Manapoints = Math.Max(0, ally.Manapoints - manaCost);
                    ally.LastTianleiTriggerAtSeconds = context.AtSeconds;

                    // 阵法伤害增幅在抗性穿甲前并入第一层原始威力（总纲 §7.7.1 / §20.1.3，阵法技艺每级 +1 点）；不放大耗蓝代价。
                    var rawDamage = (ally.EffectiveStats.SpellAttack * 0.5 + 10)
                        * PercentValue.Multiplier(ally.Stats.FormationDamageBonusPoints, PercentCurveMode.Linear);
                    var strikeElement = CombatTraitRules.ResolveDamageElement(ally.Stats.Traits, CombatElement.Wood);
                    var strikeStats = ally.EffectiveStats with
                    {
                        AttackPower = rawDamage,
                        DamageKind = CombatDamageKind.Spell,
                        Element = strikeElement
                    };
                    var damageBonusPoints = ally.Stats.TotalDamageBonusPoints + ally.BuffTotal(BuffEffectChannel.DamageBonusPoints);
                    strikeStats = strikeStats with { TotalDamageBonusPoints = damageBonusPoints };
                    var unmitigatedTianlei = rawDamage * PercentValue.Multiplier(damageBonusPoints, PercentCurveMode.Linear);
                    var damage = Math.Max(0, DeterministicCombatEngine.ResolveStrikeDamage(strikeStats, context.Target, isTalismanOrFormation: true));
                    if (damage > 0)
                    {
                        var wasTargetAlive = CombatDamageSettlement.IsTargetAlive(encounter, context.Target);
                        var settled = CombatDamageSettlement.Apply(encounter, ally, context.Target, damage);
                        CombatTraitReactions.ApplyRanhun(ally, context.Target, strikeElement, settled.Actual, context.AtSeconds, encounter);
                        if (wave is not null) wave.AddThreatDelta(ally, settled.Damage);
                        else ally.Threat += settled.Damage;
                        encounter.StatsBook?.RecordHit(ally, context.Target, CombatDamageKind.Spell,
                            settled.Damage, Math.Max(0, unmitigatedTianlei - settled.Damage), "item.tianlei-formation-disk");
                        encounter.ActionRecorder?.RecordDamage(ally, context.Target, DuelRecordEffectKind.FormationStrike,
                            CombatDamageKind.Spell, strikeElement, DuelRecordHitMark.Hit, settled.Damage,
                            "item.tianlei-formation-disk", targetDowned: wasTargetAlive && !CombatDamageSettlement.IsTargetAlive(encounter, context.Target));
                        context.Emit(new CombatEvent(context.AtSeconds, ally.Id, context.Target.Id,
                            settled.Damage, true, CombatDamageKind.Spell, context.Target.Hitpoints)
                        {
                            AbilityId = "item.tianlei-formation-disk",
                            AttackerManapointsAfter = ally.Manapoints,
                            TargetManapointsAfter = context.Target.Manapoints,
                            AttackerShieldAfter = ally.Shield,
                            TargetShieldAfter = context.Target.Shield
                        });
                    }
                }
            }

            if (!CombatDamageSettlement.IsTargetAlive(encounter, context.Target)) break;

            // 2. 血煞阵盘：20% 几率触发物理无五行血煞，每秒最多 1 次，10% 最大生命伤害并 100% 吸血
            if (ally.BuffStacks("formation.xuesha") > 0)
            {
                var canTrigger = ally.LastXueshaTriggerAtSeconds < 0
                    || (context.AtSeconds - ally.LastXueshaTriggerAtSeconds) >= 1.0 - 1e-9;
                if (canTrigger && context.NextRoll() < 0.20)
                {
                    ally.LastXueshaTriggerAtSeconds = context.AtSeconds;

                    // 阵法伤害增幅在抗性穿甲前并入第一层原始威力（总纲 §7.7.1 / §20.1.3，阵法技艺每级 +1 点）；不放大自损气血代价，吸血按最终实伤自然联动。
                    var rawDamage = (ally.Stats.MaxHitpoints * 0.10)
                        * PercentValue.Multiplier(ally.Stats.FormationDamageBonusPoints, PercentCurveMode.Linear);
                    var strikeElement = CombatTraitRules.ResolveDamageElement(ally.Stats.Traits, CombatElement.None);
                    var strikeStats = ally.EffectiveStats with
                    {
                        AttackPower = rawDamage,
                        DamageKind = CombatDamageKind.Physical,
                        Element = strikeElement
                    };
                    strikeStats = strikeStats with { TotalDamageBonusPoints = ally.Stats.TotalDamageBonusPoints + ally.BuffTotal(BuffEffectChannel.DamageBonusPoints) };
                    var damage = Math.Max(0, DeterministicCombatEngine.ResolveStrikeDamage(strikeStats, context.Target, isTalismanOrFormation: true));
                    if (damage > 0)
                    {
                        var wasTargetAlive = CombatDamageSettlement.IsTargetAlive(encounter, context.Target);
                        var settled = CombatDamageSettlement.Apply(encounter, ally, context.Target, damage);
                        var actualDamage = settled.Actual;
                        CombatTraitReactions.ApplyRanhun(ally, context.Target, strikeElement, actualDamage, context.AtSeconds, encounter);

                        var rawHeal = actualDamage * PercentValue.Multiplier(ally.EffectiveStats.Effects.HealingBonusPoints, PercentCurveMode.Linear);
                        double heal;
                        if (wave is not null)
                        {
                            heal = rawHeal;
                            wave.RecordHeal(encounter, ally, ally, DuelRecordEffectKind.HpDrain, rawHeal, "item.xuesha-formation-disk");
                        }
                        else
                        {
                            heal = Math.Min(ally.Stats.MaxHitpoints - ally.Hitpoints, rawHeal);
                            if (heal > 0)
                            {
                                ally.Hitpoints += heal;
                                encounter.StatsBook?.RecordHealing(ally, autoRegen: false, heal, "item.xuesha-formation-disk");
                            }
                        }

                        if (wave is not null) wave.AddThreatDelta(ally, settled.Damage);
                        else ally.Threat += settled.Damage;
                        var unmitigatedXuesha = rawDamage * PercentValue.Multiplier(strikeStats.TotalDamageBonusPoints, PercentCurveMode.Linear);
                        encounter.StatsBook?.RecordHit(ally, context.Target, CombatDamageKind.Physical,
                            settled.Damage, Math.Max(0, unmitigatedXuesha - settled.Damage), "item.xuesha-formation-disk");
                        encounter.ActionRecorder?.RecordDamage(ally, context.Target, DuelRecordEffectKind.FormationStrike,
                            CombatDamageKind.Physical, strikeElement, DuelRecordHitMark.Hit, settled.Damage,
                            "item.xuesha-formation-disk", targetDowned: wasTargetAlive && !CombatDamageSettlement.IsTargetAlive(encounter, context.Target));
                        if (wave is null && heal > 0)
                            encounter.ActionRecorder?.RecordHeal(ally, ally, DuelRecordEffectKind.HpDrain, heal, "item.xuesha-formation-disk");
                        context.Emit(new CombatEvent(context.AtSeconds, ally.Id, context.Target.Id,
                            settled.Damage, true, CombatDamageKind.Physical, context.Target.Hitpoints)
                        {
                            AbilityId = "item.xuesha-formation-disk",
                            Healing = heal,
                            AttackerManapointsAfter = ally.Manapoints,
                            TargetManapointsAfter = context.Target.Manapoints,
                            AttackerShieldAfter = ally.Shield,
                            TargetShieldAfter = context.Target.Shield
                        });
                    }
                }
            }
        }

        // 3. 镇岳玄阵盘：自身存活受击时（1s 内置 CD），对攻击方触发土系物理阵法反震 (60% Armor + 40% MagicResistance) × 阵法增伤
        var defender = context.Target;
        var attacker = context.Attacker;
        if (defender.IsAlive
            && defender.BuffStacks("formation.zhenyue") > 0
            && !ReferenceEquals(defender, attacker)
            && CombatDamageSettlement.IsTargetAlive(encounter, attacker))
        {
            var canTrigger = defender.LastZhenyueTriggerAtSeconds < 0
                || (context.AtSeconds - defender.LastZhenyueTriggerAtSeconds) >= 1.0 - 1e-9;
            if (canTrigger)
            {
                defender.LastZhenyueTriggerAtSeconds = context.AtSeconds;
                var eff = defender.EffectiveStats;
                var rawDamage = (eff.Defense * 0.60 + eff.MagicResistance * 0.40)
                    * PercentValue.Multiplier(defender.Stats.FormationDamageBonusPoints, PercentCurveMode.Linear);
                if (rawDamage > 0)
                {
                    var strikeElement = CombatTraitRules.ResolveDamageElement(defender.Stats.Traits, CombatElement.Earth);
                    var strikeStats = eff with
                    {
                        AttackPower = rawDamage,
                        DamageKind = CombatDamageKind.Physical,
                        Element = strikeElement,
                        TotalDamageBonusPoints = defender.Stats.TotalDamageBonusPoints + defender.BuffTotal(BuffEffectChannel.DamageBonusPoints)
                    };
                    var damage = Math.Max(0, DeterministicCombatEngine.ResolveStrikeDamage(strikeStats, attacker, isTalismanOrFormation: true));
                    if (damage > 0)
                    {
                        var wasAttackerAlive = CombatDamageSettlement.IsTargetAlive(encounter, attacker);
                        var settled = CombatDamageSettlement.Apply(encounter, defender, attacker, damage);
                        var dealtDamage = settled.Damage;
                        CombatTraitReactions.ApplyRanhun(defender, attacker, strikeElement, settled.Actual, context.AtSeconds, encounter);
                        if (wave is not null) wave.AddThreatDelta(defender, dealtDamage);
                        else defender.Threat += dealtDamage;
                        encounter.StatsBook?.RecordHit(defender, attacker, CombatDamageKind.Physical, dealtDamage, Math.Max(0, rawDamage - dealtDamage), "item.zhenyue-formation-disk");
                        encounter.ActionRecorder?.RecordDamage(defender, attacker, DuelRecordEffectKind.FormationStrike,
                            CombatDamageKind.Physical, strikeElement, DuelRecordHitMark.Hit, dealtDamage,
                            "item.zhenyue-formation-disk", targetDowned: wasAttackerAlive && !CombatDamageSettlement.IsTargetAlive(encounter, attacker));
                        context.Emit(new CombatEvent(context.AtSeconds, defender.Id, attacker.Id,
                            dealtDamage, true, CombatDamageKind.Physical, attacker.Hitpoints)
                        {
                            AbilityId = "item.zhenyue-formation-disk",
                            AttackerManapointsAfter = defender.Manapoints,
                            TargetManapointsAfter = attacker.Manapoints,
                            AttackerShieldAfter = defender.Shield,
                            TargetShieldAfter = attacker.Shield
                        });
                    }
                }
            }
        }
    }

    /// <summary>
    /// 周期性阵盘 5 秒网格结算（庚金剑阵 / 焚天炎阵 / 镇岳玄阵护盾）：
    /// 沿战内 5 秒回复网格双阵营对称执行；对称模式下多施放者共用同刻波次缓冲，允许互杀判平。
    /// </summary>
    internal static void TickPeriodicFormations(CombatEncounterState encounter, double at, ref List<CombatEvent>? events)
    {
        List<CombatantState>? casters = null;
        var flipOrder = encounter.IsSymmetric && (encounter.Seed & 1L) != 0;
        var firstSide = flipOrder ? encounter.Enemies : encounter.PlayerAllies;
        var secondSide = flipOrder ? encounter.PlayerAllies : encounter.Enemies;
        CollectPeriodicFormationCasters(firstSide, ref casters);
        CollectPeriodicFormationCasters(secondSide, ref casters);
        if (casters is null || casters.Count == 0) return;

        if (encounter.IsSymmetric && casters.Count > 1 && encounter.ActiveWave is null)
        {
            var startEventIndex = events?.Count ?? 0;
            var wave = new SimultaneousCombatWave(startEventIndex);
            encounter.ActiveWave = wave;
            try
            {
                for (var i = 0; i < casters.Count; i++)
                {
                    wave.BeginActor();
                    ExecutePeriodicFormationsForUnit(encounter, casters[i], at, ref events);
                }
            }
            finally
            {
                encounter.ActiveWave = null;
            }
            wave.Commit(encounter, ref events);
            return;
        }

        for (var i = 0; i < casters.Count; i++)
            ExecutePeriodicFormationsForUnit(encounter, casters[i], at, ref events);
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

    private static void ExecutePeriodicFormationsForUnit(CombatEncounterState encounter, CombatantState caster,
        double at, ref List<CombatEvent>? events)
    {
        if (!caster.IsAlive) return;
        var wave = encounter.ActiveWave as SimultaneousCombatWave;
        var opponents = encounter.OpponentsOf(caster);
        var recorder = encounter.ActionRecorder;
        var formationMult = PercentValue.Multiplier(caster.Stats.FormationDamageBonusPoints, PercentCurveMode.Linear);

        // 1. 庚金剑阵盘：每 5s 耗 2% MaxMP，对最高威胁存活敌方斩出 (180% AD + 25) × 阵法增伤 金系物理重击
        if (caster.BuffStacks("formation.gengjin") > 0)
        {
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
                        (events ??= []).Add(new CombatEvent(at, caster.Id, target.Id,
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

        // 2. 焚天炎阵盘：每 5s 耗 4% MaxMP，对全体存活敌方降下 (120% AP + 10% MaxMP) × 阵法增伤 火系术法轰击
        if (caster.BuffStacks("formation.fentian") > 0)
        {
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
                        (events ??= []).Add(new CombatEvent(at, caster.Id, foe.Id,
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

        // 3. 镇岳玄阵盘：每 5s 耗 2% MaxMP，为自身凝结 5% MaxHP 永久战内护盾
        if (caster.BuffStacks("formation.zhenyue") > 0)
        {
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

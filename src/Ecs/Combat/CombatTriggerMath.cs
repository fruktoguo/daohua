using Domain.Combat;

namespace DaoHua.Ecs;

/// <summary>
/// 战斗触发器效果数学：承接各战斗反应 System 的核心数值结算（吸血、吸蓝、反伤、受击涨威胁、阵盘反击）。
/// 参数点数由调用方实时读取 Stats.Effects 传入——实体上的标记组件作为效果启用开关，
/// 挂摘由 CombatTriggerSurface.Sync 按当前 Effects 重评估。
/// </summary>
public static class CombatTriggerMath
{
    /// <summary>气血汲取：命中后攻击方按实际伤害比例回复气血，产出治疗衍生事件。</summary>
    public static void HpDrain(CombatHitContext context, double points)
    {
        if (!context.Hit || context.Damage <= 0 || !context.Attacker.IsAlive) return;
        points += context.Attacker.BuffStacks("buff.zhuyingjue") * 0.5;
        if (points <= 0) return;
        var rawHeal = context.Damage * points / 100
            * PercentValue.Multiplier(context.Attacker.EffectiveStats.Effects.HealingBonusPoints, PercentCurveMode.Linear)
            * DeterministicCombatEngine.HealingReceivedMultiplier(context.Attacker);
        rawHeal = PvpSettlement.FinalAmount(context.Encounter, rawHeal);
        if (rawHeal <= 0) return;
        if (context.Encounter.ActiveWave is SimultaneousCombatWave wave)
        {
            wave.RecordHeal(context.Encounter, context.Attacker, context.Attacker, DuelRecordEffectKind.HpDrain, rawHeal);
            context.Emit(new CombatEvent(context.AtSeconds, context.Attacker.Id, context.Attacker.Id,
                0, true, context.AttackStats.DamageKind, context.Attacker.Hitpoints)
            { Arena = ArenaBattle.Detail(context.Encounter, "hpDrain"), AbilityId = context.AbilityId, Healing = rawHeal });
            return;
        }
        var healing = Math.Min(context.Attacker.Stats.MaxHitpoints - context.Attacker.Hitpoints, rawHeal);
        if (healing <= 0) return;
        context.Attacker.Hitpoints = Math.Min(context.Attacker.Stats.MaxHitpoints, context.Attacker.Hitpoints + healing);
        context.Attacker.SyncDerivedStacks();
        // 气血汲取按攻击方归属计入「其他治疗」输出。
        context.Encounter.StatsBook?.RecordHealing(context.Attacker, autoRegen: false, healing, CombatStatSources.HpDrain);
        context.Encounter.ActionRecorder?.RecordHeal(context.Attacker, context.Attacker, DuelRecordEffectKind.HpDrain, healing);
        context.Emit(new CombatEvent(context.AtSeconds, context.Attacker.Id, context.Attacker.Id,
            0, true, context.AttackStats.DamageKind, context.Attacker.Hitpoints)
        { Arena = ArenaBattle.Detail(context.Encounter, "hpDrain"), AbilityId = context.AbilityId, Healing = healing });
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
            if (context.Arena is { } detail)
            {
                detail.ManaDrained += drainedWave;
                // 同刻还可能被抽蓝或支付阵法代价，波末才知道实际溢出。
                detail.ManaRestored += drainedWave;
            }
            context.Encounter.ActionRecorder?.RecordMana(context.Attacker, context.Target, DuelRecordEffectKind.ManaDrain, drainedWave);
            return;
        }
        var drained = Math.Min(context.Target.Manapoints, context.Damage * points / 100);
        if (drained <= 0) return;
        context.Target.Manapoints = Math.Max(0, context.Target.Manapoints - drained);
        var before = context.Attacker.Manapoints;
        context.Attacker.Manapoints = Math.Min(context.Attacker.Stats.MaxManapoints,
            context.Attacker.Manapoints + drained);
        if (context.Arena is { } arena)
        {
            arena.ManaDrained += drained;
            arena.ManaRestored += context.Attacker.Manapoints - before;
        }
        context.Encounter.ActionRecorder?.RecordMana(context.Attacker, context.Target, DuelRecordEffectKind.ManaDrain, drained);
    }

    /// <summary>受击后以自身有效双抗反弹物理伤害，经过攻击方护甲与物理减伤，不再判定命中和暴击。</summary>
    public static void DamageReflect(CombatHitContext context)
    {
        if (!context.Hit || context.Damage <= 0 || context.FriendlyFire) return;
        var reflectorStats = context.Target.EffectiveStats;
        var points = reflectorStats.Effects.DamageReflectPoints;
        if (points <= 0) return;
        if (!CombatDamageSettlement.IsTargetAlive(context.Encounter, context.Attacker)) return;
        var rawDamage = (reflectorStats.Defense + reflectorStats.MagicResistance) * points / 100;
        var attackerStats = context.Attacker.EffectiveStats;
        var damage = DeterministicCombatEngine.ApplyCategoryResistance(rawDamage, attackerStats.Defense, reflectorStats.ResistanceBase)
            * PercentValue.Multiplier(attackerStats.PhysicalDamageReductionPoints, PercentCurveMode.NonLinear);
        if (context.Encounter.TribulationTrial is { } trial && context.Attacker.Side == CombatSide.SideB)
        {
            if (trial.NonActiveSkillDamageTakenRatio != 1.0)
                damage *= trial.NonActiveSkillDamageTakenRatio;
            if (trial.NonCritDamageTakenRatio != 1.0)
                damage *= trial.NonCritDamageTakenRatio;
        }
        if (damage <= 0) return;
        var arena = ArenaBattle.Detail(context.Encounter, "reflect");
        var reflected = CombatDamageSettlement.Apply(context.Encounter, context.Target, context.Attacker, damage, arena: arena, elemental: false).Damage;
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
            Arena = arena,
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
        if (!context.Hit || points <= 0 || context.FriendlyFire) return;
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
        if (!context.Hit || context.Damage <= 0 || context.FriendlyFire || !CombatDamageSettlement.IsTargetAlive(encounter, context.Target)) return;
        var allies = encounter.OpponentsOf(context.Target);
        for (var i = 0; i < allies.Count; i++)
        {
            var ally = allies[i];
            if (ally.IsTimeFrozen || !CombatDamageSettlement.IsTargetAlive(encounter, ally) || !CombatDamageSettlement.IsTargetAlive(encounter, context.Target)) continue;
            if (ally.BuffStacks("formation.tianlei") > 0)
                CombatMomentTags.TianleiCounterstrike(context, ally);
            // 第一种反击可能击倒目标；不能提前掷第二种或把不同成员的阵盘分批执行。
            if (!CombatDamageSettlement.IsTargetAlive(encounter, context.Target)) break;
            if (ally.BuffStacks("formation.xuesha") > 0)
                CombatMomentTags.XueshaCounterstrike(context, ally);
        }
        var defender = context.Target;
        if (!defender.IsTimeFrozen && CombatDamageSettlement.IsTargetAlive(encounter, defender) && defender.BuffStacks("formation.zhenyue") > 0
            && !ReferenceEquals(defender, context.Attacker)
            && CombatDamageSettlement.IsTargetAlive(encounter, context.Attacker))
            CombatMomentTags.ZhenyueCounterstrike(context);
    }

    /// <summary>
    /// 结算天雷阵受击反击：1 秒内置冷却、消耗 1% 最大灵力并判定 20% 触发概率，
    /// 以法攻与阵法增伤造成木行法术伤害并触发燃魂与威胁累积。
    /// </summary>
    internal static void ApplyTianleiCounterstrike(CombatHitContext context, CombatantState ally)
    {
        var encounter = context.Encounter;
        var wave = encounter.ActiveWave as SimultaneousCombatWave;
        var canTrigger = ally.LastTianleiTriggerAtSeconds < 0
            || (context.AtSeconds - ally.LastTianleiTriggerAtSeconds) >= 1.0 - 1e-9;
        var manaCost = ally.Stats.MaxManapoints * 0.01;
        var availMana = wave is not null ? wave.GetEffectiveMana(ally) : ally.Manapoints;
        if (canTrigger && availMana >= manaCost && context.NextRoll() < 0.20)
        {
            if (wave is not null) wave.AddManaDelta(ally, -manaCost);
            else ally.Manapoints = Math.Max(0, ally.Manapoints - manaCost);
            FabaoCombat.OnManaSpent(ally, manaCost, wave);
            ally.LastTianleiTriggerAtSeconds = context.AtSeconds;

            var events = context.DerivedEvents;
            StrikeTianlei(encounter, ally, context.Target, context.AtSeconds, ref events);
            context.DerivedEvents = events;
        }
    }

    internal static void StrikeTianlei(CombatEncounterState encounter, CombatantState ally,
        CombatantState target, double at, ref List<CombatEvent>? events)
    {
        var wave = encounter.ActiveWave as SimultaneousCombatWave;
        // 阵法伤害增幅在抗性减伤前并入第一层原始威力（总纲 §7.7.1 / §20.1.3，阵法技艺每级 +1 点）；不放大耗蓝代价。
        var rawDamage = (ally.EffectiveStats.SpellAttack * 0.5 + 10)
            * PercentValue.Multiplier(ally.Stats.FormationDamageBonusPoints, PercentCurveMode.Linear)
            * CombatConsumables.FormationMultiplier(ally, "formation.tianlei");
        var strikeElement = FabaoCombat.ResolveElement(ally, CombatElement.Wood);
        var strikeStats = ally.EffectiveStats with
        {
            AttackPower = rawDamage,
            DamageKind = CombatDamageKind.Spell,
            Element = strikeElement
        };
        var damageBonusPoints = ally.Stats.TotalDamageBonusPoints + ally.BuffTotal(BuffEffectChannel.DamageBonusPoints);
        strikeStats = strikeStats with { TotalDamageBonusPoints = damageBonusPoints };
        var unmitigatedTianlei = rawDamage * PercentValue.Multiplier(damageBonusPoints, PercentCurveMode.Linear);
        var damage = DeterministicCombatEngine.ResolveStrikeDamage(
            strikeStats, target, out var incomingKind, isTalismanOrFormation: true, encounter: encounter);
        if (damage > 0)
        {
            var wasTargetAlive = CombatDamageSettlement.IsTargetAlive(encounter, target);
            var arena = ArenaBattle.Detail(encounter, "passive");
            var settled = CombatDamageSettlement.Apply(encounter, ally, target, damage, arena: arena);
            CombatTraitReactions.ApplyRanhun(ally, target, strikeElement, settled.Actual, at, encounter);
            if (wave is not null) wave.AddThreatDelta(ally, settled.Damage);
            else ally.Threat += settled.Damage;
            encounter.StatsBook?.RecordHit(ally, target, incomingKind,
                settled.Damage, Math.Max(0, unmitigatedTianlei - settled.Damage), "item.tianlei-formation-disk");
            encounter.ActionRecorder?.RecordDamage(ally, target, DuelRecordEffectKind.FormationStrike,
                incomingKind, strikeElement, DuelRecordHitMark.Hit, settled.Damage,
                "item.tianlei-formation-disk", targetDowned: wasTargetAlive && !CombatDamageSettlement.IsTargetAlive(encounter, target));
            (events ??= []).Add(new CombatEvent(at, ally.Id, target.Id,
                settled.Damage, true, incomingKind, target.Hitpoints)
            {
                Arena = arena, AbilityId = "item.tianlei-formation-disk",
                AttackerManapointsAfter = ally.Manapoints,
                TargetManapointsAfter = target.Manapoints,
                AttackerShieldAfter = ally.Shield,
                TargetShieldAfter = target.Shield
            });
        }
    }

    /// <summary>
    /// 结算血煞阵受击反击：1 秒内置冷却、判定 20% 触发概率，
    /// 以施放者最大气血 10% 与阵法增伤造成物理伤害，并按实际扣血比例等额吸血。
    /// </summary>
    internal static void ApplyXueshaCounterstrike(CombatHitContext context, CombatantState ally)
    {
        var encounter = context.Encounter;
        var canTrigger = ally.LastXueshaTriggerAtSeconds < 0
            || (context.AtSeconds - ally.LastXueshaTriggerAtSeconds) >= 1.0 - 1e-9;
        if (canTrigger && context.NextRoll() < 0.20)
        {
            ally.LastXueshaTriggerAtSeconds = context.AtSeconds;

            var events = context.DerivedEvents;
            StrikeXuesha(encounter, ally, context.Target, context.AtSeconds, ref events);
            context.DerivedEvents = events;
        }
    }

    internal static void StrikeXuesha(CombatEncounterState encounter, CombatantState ally,
        CombatantState target, double at, ref List<CombatEvent>? events)
    {
        var wave = encounter.ActiveWave as SimultaneousCombatWave;
        // 阵法伤害增幅在抗性减伤前并入第一层原始威力（总纲 §7.7.1 / §20.1.3，阵法技艺每级 +1 点）；不放大自损气血代价，吸血按最终实伤自然联动。
        var rawDamage = (ally.Stats.MaxHitpoints * 0.10)
            * PercentValue.Multiplier(ally.Stats.FormationDamageBonusPoints, PercentCurveMode.Linear)
            * CombatConsumables.FormationMultiplier(ally, "formation.xuesha");
        var strikeElement = FabaoCombat.ResolveElement(ally, CombatElement.None);
        var strikeStats = ally.EffectiveStats with
        {
            AttackPower = rawDamage,
            DamageKind = CombatDamageKind.Physical,
            Element = strikeElement
        };
        strikeStats = strikeStats with { TotalDamageBonusPoints = ally.Stats.TotalDamageBonusPoints + ally.BuffTotal(BuffEffectChannel.DamageBonusPoints) };
        var damage = Math.Max(0, DeterministicCombatEngine.ResolveStrikeDamage(strikeStats, target, isTalismanOrFormation: true, encounter: encounter));
        if (damage > 0)
        {
            var wasTargetAlive = CombatDamageSettlement.IsTargetAlive(encounter, target);
            var arena = ArenaBattle.Detail(encounter, "passive");
            var settled = CombatDamageSettlement.Apply(encounter, ally, target, damage, arena: arena);
            var actualDamage = settled.Actual;
            CombatTraitReactions.ApplyRanhun(ally, target, strikeElement, actualDamage, at, encounter);

            var rawHeal = actualDamage * PercentValue.Multiplier(ally.EffectiveStats.Effects.HealingBonusPoints, PercentCurveMode.Linear)
                * DeterministicCombatEngine.HealingReceivedMultiplier(ally);
            rawHeal = PvpSettlement.FinalAmount(encounter, rawHeal);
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
                    ally.Hitpoints = Math.Min(ally.Stats.MaxHitpoints, ally.Hitpoints + heal);
                    ally.SyncDerivedStacks();
                    encounter.StatsBook?.RecordHealing(ally, autoRegen: false, heal, "item.xuesha-formation-disk");
                }
            }

            if (wave is not null) wave.AddThreatDelta(ally, settled.Damage);
            else ally.Threat += settled.Damage;
            var unmitigatedXuesha = rawDamage * PercentValue.Multiplier(strikeStats.TotalDamageBonusPoints, PercentCurveMode.Linear);
            encounter.StatsBook?.RecordHit(ally, target, CombatDamageKind.Physical,
                settled.Damage, Math.Max(0, unmitigatedXuesha - settled.Damage), "item.xuesha-formation-disk");
            encounter.ActionRecorder?.RecordDamage(ally, target, DuelRecordEffectKind.FormationStrike,
                CombatDamageKind.Physical, strikeElement, DuelRecordHitMark.Hit, settled.Damage,
                "item.xuesha-formation-disk", targetDowned: wasTargetAlive && !CombatDamageSettlement.IsTargetAlive(encounter, target));
            if (wave is null && heal > 0)
                encounter.ActionRecorder?.RecordHeal(ally, ally, DuelRecordEffectKind.HpDrain, heal, "item.xuesha-formation-disk");
            // 伤害与自疗分帧发出（与气血汲取同口径）：避免战报合行时将回血套用到受击目标名，
            // 并让波次延迟治疗与斗法回放都能直接锚定施放者自身血量。
            (events ??= []).Add(new CombatEvent(at, ally.Id, target.Id,
                settled.Damage, true, CombatDamageKind.Physical, target.Hitpoints)
            {
                Arena = arena, AbilityId = "item.xuesha-formation-disk",
                AttackerManapointsAfter = ally.Manapoints,
                TargetManapointsAfter = target.Manapoints,
                AttackerShieldAfter = ally.Shield,
                TargetShieldAfter = target.Shield
            });
            if (heal > 0)
            {
                (events ??= []).Add(new CombatEvent(at, ally.Id, ally.Id,
                    0, true, CombatDamageKind.Physical, ally.Hitpoints)
                {
                    Arena = ArenaBattle.Detail(encounter, "hpDrain"), AbilityId = "item.xuesha-formation-disk",
                    Healing = heal,
                    AttackerManapointsAfter = ally.Manapoints,
                    TargetManapointsAfter = ally.Manapoints,
                    AttackerShieldAfter = ally.Shield,
                    TargetShieldAfter = ally.Shield
                });
            }
        }
    }

    /// <summary>
    /// 结算镇岳阵受击反击：受击方存活且非自伤时按 1 秒内置冷却必触发，
    /// 以自身有效双抗（60% 护甲 + 40% 法抗）与阵法增伤反击原攻击方土行物理伤害。
    /// </summary>
    internal static void ApplyZhenyueCounterstrike(CombatHitContext context)
    {
        var encounter = context.Encounter;
        var wave = encounter.ActiveWave as SimultaneousCombatWave;
        var defender = context.Target;
        var attacker = context.Attacker;
        if (CombatDamageSettlement.IsTargetAlive(encounter, defender)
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
                    * PercentValue.Multiplier(defender.Stats.FormationDamageBonusPoints, PercentCurveMode.Linear)
                    * CombatConsumables.FormationMultiplier(defender, "formation.zhenyue");
                if (rawDamage > 0)
                {
                    var strikeElement = FabaoCombat.ResolveElement(defender, CombatElement.Earth);
                    var strikeStats = eff with
                    {
                        AttackPower = rawDamage,
                        DamageKind = CombatDamageKind.Physical,
                        Element = strikeElement,
                        TotalDamageBonusPoints = defender.Stats.TotalDamageBonusPoints + defender.BuffTotal(BuffEffectChannel.DamageBonusPoints)
                    };
                    var damage = Math.Max(0, DeterministicCombatEngine.ResolveStrikeDamage(strikeStats, attacker, isTalismanOrFormation: true, encounter: encounter));
                    if (damage > 0)
                    {
                        var wasAttackerAlive = CombatDamageSettlement.IsTargetAlive(encounter, attacker);
                        var arena = ArenaBattle.Detail(encounter, "passive");
                        var settled = CombatDamageSettlement.Apply(encounter, defender, attacker, damage, arena: arena);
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
                            Arena = arena, AbilityId = "item.zhenyue-formation-disk",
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
}

using DaoHua.Ecs.Systems;
using Domain.Combat;
using Domain.Common;

namespace DaoHua.Ecs;

/// <summary>
/// 战斗特质命中、入场、终局与周期反应的唯一结算规则。
/// 所有战斗触发均由 ECS System Tag 驱动至本类静态方法，确保全仓只有一套确定性规则。
/// </summary>
internal static class CombatTraitReactions
{
    /// <summary>直接命中落账后的特质反应：先按火属性实伤施加燃魂，再判定蓄意阈值释放；衍生伤害不重新派发命中。</summary>
    internal static void OnHit(CombatHitContext context)
    {
        if (!context.Hit || !context.Attacker.IsAlive) return;
        ApplyRanhun(context.Attacker, context.Target, context.AttackStats.Element, context.ActualDamage, context.AtSeconds, context.Encounter);
        var attacker = context.Attacker;
        if (!CombatTraitRules.ContainsTrait(attacker.Stats.Traits, CombatTraitRules.XuyiTraitId)) return;
        var buff = attacker.Buffs.FirstOrDefault(current => current.BuffId == CombatTraitRules.XuyiBuffId);
        // 蓄意严格要求层数超过最大生命值（> MaxHitpoints）才触发爆发。
        if (buff is null || buff.Stacks <= attacker.Stats.MaxHitpoints) return;
        if (context.Encounter.ActiveWave is SimultaneousCombatWave wave && !wave.TryConsumeXuyi(attacker)) return;
        CombatMomentTags.ReleaseXuyi(context, buff.Stacks);
    }

    /// <summary>结算蓄意爆发：清零蓄意层数，对主目标造成真实伤害并按敌方阵容顺序溅射物理伤害，爆发本身不重新积蓄意。</summary>
    internal static void ApplyXuyiRelease(CombatHitContext context, double stacks)
    {
        var attacker = context.Attacker;
        var wave = context.Encounter.ActiveWave as SimultaneousCombatWave;
        CombatBuffTags.Remove(context.Encounter, attacker, CombatTraitRules.XuyiBuffId);
        var opponents = context.Encounter.OpponentsOf(attacker);
        // 先结算主目标真伤，再按阵容序溅射其余存活敌方，避免受击方状态变更影响溅射顺序。
        if (CombatDamageSettlement.IsTargetAlive(context.Encounter, context.Target)) Burst(context.Target, true);
        for (var i = 0; i < opponents.Count; i++)
        {
            var target = opponents[i];
            if (CombatDamageSettlement.IsTargetAlive(context.Encounter, target) && !ReferenceEquals(target, context.Target))
                Burst(target, false);
        }

        void Burst(CombatantState target, bool primary)
        {
            var wasAlive = CombatDamageSettlement.IsTargetAlive(context.Encounter, target);
            var strikeElement = primary ? CombatElement.None : FabaoCombat.ResolveElement(attacker, CombatElement.None);
            var damage = primary ? stacks : DeterministicCombatEngine.ResolveStrikeDamage(
                CombatDamageSettlement.StrikeStats(attacker, stacks, CombatDamageKind.Physical, strikeElement),
                target, encounter: context.Encounter, attacker: attacker);
            var arena = ArenaBattle.Detail(context.Encounter, "passive");
            var settled = CombatDamageSettlement.Apply(context.Encounter, attacker, target, damage, accumulateXuyi: false, arena: arena, elemental: !primary);
            if (attacker.Side != target.Side)
            {
                if (wave is not null) wave.AddThreatDelta(attacker, settled.Damage);
                else attacker.Threat += settled.Damage;
            }
            context.Encounter.StatsBook?.RecordHit(attacker, target, primary ? CombatDamageKind.True : CombatDamageKind.Physical,
                settled.Damage, primary ? 0 : Math.Max(0, stacks - settled.Damage), CombatTraitRules.XuyiTraitId);
            context.Encounter.ActionRecorder?.RecordDamage(attacker, target, DuelRecordEffectKind.TraitBurst,
                primary ? CombatDamageKind.True : CombatDamageKind.Physical,
                strikeElement, DuelRecordHitMark.Hit, settled.Damage, CombatTraitRules.XuyiTraitId,
                targetDowned: wasAlive && !CombatDamageSettlement.IsTargetAlive(context.Encounter, target));
            context.Emit(new CombatEvent(context.AtSeconds, attacker.Id, target.Id, settled.Damage, true,
                primary ? CombatDamageKind.True : CombatDamageKind.Physical, target.Hitpoints)
            {
                Arena = arena, AbilityId = CombatTraitRules.XuyiTraitId,
                AttackerManapointsAfter = attacker.Manapoints,
                TargetManapointsAfter = target.Manapoints,
                AttackerShieldAfter = attacker.Shield,
                TargetShieldAfter = target.Shield
            });
        }
    }

    /// <summary>
    /// 蓄意受击叠层入口：在有效遭遇上下文中经 <see cref="EcsCombatTriggerSink.XuyiDamageTaken"/> 走实体 Tag 消费；
    /// 仅无遭遇快照运算（<paramref name="encounter"/> 为 <see langword="null"/>）直接执行纯状态叠层。
    /// </summary>
    internal static void AddXuyiStacks(CombatEncounterState? encounter, CombatantState target, double stacks)
    {
        if (encounter is null)
        {
            ApplyXuyiStacks(target, stacks);
            return;
        }
        if (encounter.TriggerSink is { } sink)
        {
            sink.XuyiDamageTaken(encounter, target, stacks);
            return;
        }
        if (target.EntityId != -1 || encounter.HasAnyAttachedEntity)
            throw new InvalidOperationException("已挂接战斗缺少蓄意受击派发器。");
        CombatEventAdvanceSystem.RunInIsolatedHost(encounter,
            _ => encounter.TriggerSink!.XuyiDamageTaken(encounter, target, stacks));
    }

    /// <summary>向目标累加「蓄意」层数；由 <see cref="CombatXuyiDamageTakenSystem"/> 消费调用。</summary>
    internal static void ApplyXuyiStacks(CombatantState target, double stacks)
    {
        var existing = target.Buffs.FirstOrDefault(buff => buff.BuffId == CombatTraitRules.XuyiBuffId);
        target.SetBuff(new CombatBuffState(CombatTraitRules.XuyiBuffId, CombatTraitRules.BattleLifetimeSeconds,
            (existing?.Stacks ?? 0) + stacks, "蓄意", ResetOnWave: true));
    }

    /// <summary>
    /// 燃魂燃烧叠层入口：先将层数规范化为整数并校验目标存活，再在有效遭遇内经 <see cref="EcsCombatTriggerSink.RanhunApplied"/> 走实体 Tag 消费；
    /// 无遭遇上下文时直接经 <see cref="CombatBuffTags.Burn"/> 在隔离实体上提交燃烧状态。
    /// </summary>
    internal static void AddRanhunStacks(CombatantState attacker, CombatantState target, double stacks, double at,
        CombatEncounterState? encounter = null)
    {
        stacks = CombatBuffState.NormalizeStacks(stacks);
        if (stacks <= 0 || !CombatDamageSettlement.IsTargetAlive(encounter, target)) return;
        if (encounter is null)
        {
            ApplyRanhunStacks(attacker, target, stacks, at, null);
            return;
        }
        if (encounter.TriggerSink is { } sink)
        {
            sink.RanhunApplied(new(encounter, attacker, target, stacks, at));
            return;
        }
        if (target.EntityId != -1 || encounter.HasAnyAttachedEntity)
            throw new InvalidOperationException("已挂接战斗缺少燃魂生效派发器。");
        CombatEventAdvanceSystem.RunInIsolatedHost(encounter,
            _ => encounter.TriggerSink!.RanhunApplied(new(encounter, attacker, target, stacks, at)));
    }

    /// <summary>提交燃烧层数并刷新伤害来源归属与 5 秒持续时间；对称同刻波次下自动保留预览与波末延迟写入语义。</summary>
    internal static void ApplyRanhunStacks(CombatantState attacker, CombatantState target, double stacks, double at,
        CombatEncounterState? encounter)
    {
        var stacksAfter = CombatBuffTags.Burn(encounter, attacker, target, at, stacks);
        if (stacksAfter > 0)
        {
            var appliedId = target.BuffTotal(BuffEffectChannel.FireDamageReductionPoints) > 0 ? "buff.ganlu" : CombatTraitRules.RanhunBuffId;
            encounter?.ActionRecorder?.RecordBuff(attacker, target, appliedId, target.BuffStacks(appliedId),
                DuelRecordActionKind.Trait, at, CombatTraitRules.RanhunTraitId);
        }
    }

    /// <summary>火属性实际扣血触发燃魂：按实伤 2% × 等级系数向下取整（保底 1 层）叠加燃烧，最后施加者获得持续伤害归属。</summary>
    internal static void ApplyRanhun(CombatantState attacker, CombatantState target, CombatElement element, double actual, double at,
        CombatEncounterState? encounter = null)
    {
        if (actual <= 0 || !CombatDamageSettlement.IsTargetAlive(encounter, target) || element != CombatElement.Fire
            || !CombatTraitRules.ContainsTrait(attacker.Stats.Traits, CombatTraitRules.RanhunTraitId)) return;
        var stacks = Math.Max(1, Math.Floor(actual * 0.02 * CombatTraitRules.LevelScale(attacker, CombatTraitRules.RanhunTraitId)));
        AddRanhunStacks(attacker, target, stacks, at, encounter);
    }

    /// <summary>开战第 0 秒特质与装备反应统一执行（血气化盾、青冥剑意等依赖真实入场状态的机制）；从快照恢复的战斗不重复触发。</summary>
    internal static void ApplyBattleStartReactions(CombatEncounterState encounter)
    {
        if (encounter.BattleStartReactionsApplied || encounter.ElapsedSeconds > 1e-12) return;
        encounter.BattleStartReactionsApplied = true;
        for (var i = 0; i < encounter.PlayerAllies.Count; i++) CombatMomentTags.Opening(encounter, encounter.PlayerAllies[i]);
        for (var i = 0; i < encounter.Enemies.Count; i++) CombatMomentTags.Opening(encounter, encounter.Enemies[i]);
    }

    /// <summary>血气化盾：将超出 20% 最大生命值的气血作为绕过护盾的受击伤害扣除（联动蓄意与受击涨威胁），按转换率化为战内永久护盾。</summary>
    internal static double ApplyXueqihuadun(CombatEncounterState? encounter, CombatantState unit, double at)
    {
        if (!unit.IsAlive || !CombatTraitRules.ContainsTrait(unit.Stats.Traits, CombatTraitRules.XueqihuadunTraitId))
            return 0;
        var threshold = unit.Stats.MaxHitpoints * 0.20;
        if (unit.Hitpoints <= threshold + 1e-9) return 0;
        var excess = unit.Hitpoints - threshold;
        var settled = CombatDamageSettlement.Apply(encounter, unit, unit, excess, accumulateXuyi: true,
            bypassShield: true, isDirectHit: false, isHealthCost: true);
        if (settled.Actual <= 0 || !unit.IsAlive) return 0;
        var threatOnTaken = unit.Stats.Effects.ThreatOnTakenPoints;
        if (threatOnTaken > 0)
            unit.Threat += excess * threatOnTaken / 100.0;
        var shieldGain = settled.Actual * CombatTraitRules.XueqihuadunConversionRatio(unit.Stats.Traits, unit.Stats.TraitLevels);
        unit.Shield += shieldGain;
        if (encounter?.ActionRecorder is { } recorder)
        {
            recorder.BeginAction(at, unit, DuelRecordActionKind.Trait, CombatTraitRules.XueqihuadunTraitId);
            try
            {
                recorder.RecordUpkeep(unit, settled.Actual, CombatTraitRules.XueqihuadunTraitId);
            }
            finally
            {
                recorder.EndAction();
            }
        }
        return shieldGain;
    }

    /// <summary>波次终结收尾：清零限当波的擎天、结束斗法双极，结算血气化盾并清空护盾。</summary>
    internal static void SettleWaveEndShields(CombatEncounterState encounter, ref List<CombatEvent>? events)
    {
        if (encounter.WaveEndShieldsSettled || encounter.Outcome == CombatOutcome.Running) return;
        encounter.WaveEndShieldsSettled = true;
        SettleSide(encounter, encounter.PlayerAllies, ref events);
        SettleSide(encounter, encounter.Enemies, ref events);

        static void SettleSide(CombatEncounterState enc, IReadOnlyList<CombatantState> units, ref List<CombatEvent>? ev)
        {
            for (var i = 0; i < units.Count; i++)
            {
                var unit = units[i];
                CombatQingtianRules.ClearStacks(enc, unit);
                if ((unit.Stats.EquipmentPassives & EquipmentPassives.Mingmie) != 0) unit.ClearMingmie();
                if (enc.IsSymmetric)
                    for (var j = unit.Buffs.Count - 1; j >= 0; j--)
                    {
                        var id = unit.Buffs[j].BuffId;
                        if (AttackConversionRules.IsConversionBuff(id) || id == CombatEquipmentRules.GuichaoCooldownId)
                            CombatBuffTags.Commit(enc, new(CombatBuffWriteKind.Remove, unit, id));
                    }
                var remainingShield = unit.Shield;
                unit.Shield = 0;
                if (remainingShield <= 1e-9 || !unit.IsAlive
                    || !CombatTraitRules.ContainsTrait(unit.Stats.Traits, CombatTraitRules.XueqihuadunTraitId))
                    continue;
                var rawHeal = remainingShield;
                var healed = Math.Min(unit.Stats.MaxHitpoints - unit.Hitpoints, PvpSettlement.FinalAmount(enc, rawHeal));
                if (healed > 1e-9)
                {
                    unit.Hitpoints = Math.Min(unit.Stats.MaxHitpoints, unit.Hitpoints + healed);
                    unit.SyncDerivedStacks();
                    enc.StatsBook?.RecordHealing(unit, autoRegen: false, healed, CombatTraitRules.XueqihuadunTraitId);
                    if (enc.ActionRecorder is { } recorder)
                    {
                        recorder.BeginAction(enc.ElapsedSeconds, unit, DuelRecordActionKind.Trait, CombatTraitRules.XueqihuadunTraitId);
                        try
                        {
                            recorder.RecordHeal(unit, unit, DuelRecordEffectKind.Heal, healed, CombatTraitRules.XueqihuadunTraitId);
                        }
                        finally
                        {
                            recorder.EndAction();
                        }
                    }
                    (ev ??= []).Add(new CombatEvent(enc.ElapsedSeconds, unit.Id, unit.Id, 0, true, CombatDamageKind.Physical, unit.Hitpoints)
                    {
                        AbilityId = CombatTraitRules.XueqihuadunTraitId,
                        Healing = healed,
                        AttackerManapointsAfter = unit.Manapoints,
                        TargetManapointsAfter = unit.Manapoints,
                        AttackerShieldAfter = 0,
                        TargetShieldAfter = 0
                    });
                }
                // 血气化盾波末治疗为直接治疗，按额定盾值（含满血溢出，不吃治疗增幅）叠加生机绽放层数并跨波保留。
                AddShengjiZhanfangStacks(enc, unit, rawHeal);
            }
        }
    }

    /// <summary>整秒自然边界结算首条有效火属性术法持续伤害（燃烧），落账不回流命中触发器。</summary>
    internal static void TickBurn(CombatEncounterState encounter, CombatantState target, double at, ref List<CombatEvent>? events)
    {
        if (!target.IsAlive) return;
        foreach (var buff in target.Buffs)
        {
            var power = buff.EffectValue(BuffEffectChannel.FireSpellDamagePerSecond) * buff.Stacks;
            if (power <= 0 || buff.ExpiresAtSeconds + 1e-9 < at) continue;
            var source = encounter.FindUnit(buff.SourceUnitId)
                ?? throw new DomainException(DomainErrorCode.InvariantViolation, "持续伤害缺少战斗来源。");
            var wasAlive = target.IsAlive;
            var attack = CombatDamageSettlement.StrikeStats(source, power, CombatDamageKind.Spell, FabaoCombat.ResolveElement(source, CombatElement.Fire));
            var damage = DeterministicCombatEngine.ResolveStrikeDamage(attack, target, out var incomingKind, encounter: encounter, attacker: source);
            var arena = ArenaBattle.Detail(encounter, "periodic");
            var settled = CombatDamageSettlement.Apply(encounter, source, target, damage, isDirectHit: false, arena: arena);
            // 友方燃烧（如雷劫友伤施加）跳伤不计威胁（总纲 §7.8.1）。
            if (source.Side != target.Side) source.Threat += settled.Damage;
            encounter.StatsBook?.RecordHit(source, target, incomingKind, settled.Damage, Math.Max(0, power - settled.Damage), CombatTraitRules.RanhunTraitId);
            if (encounter.ActionRecorder is { } recorder)
            {
                recorder.BeginAction(at, source, DuelRecordActionKind.Trait, CombatTraitRules.RanhunTraitId);
                try
                {
                    recorder.RecordDamage(source, target, DuelRecordEffectKind.Damage,
                        incomingKind, attack.Element, DuelRecordHitMark.Hit,
                        settled.Damage, CombatTraitRules.RanhunTraitId, targetDowned: wasAlive && !target.IsAlive);
                }
                finally
                {
                    recorder.EndAction();
                }
            }
            (events ??= []).Add(new CombatEvent(at, source.Id, target.Id, settled.Damage, true, incomingKind, target.Hitpoints)
            {
                Arena = arena, AbilityId = CombatTraitRules.RanhunTraitId,
                AttackerManapointsAfter = source.Manapoints,
                TargetManapointsAfter = target.Manapoints,
                AttackerShieldAfter = source.Shield,
                TargetShieldAfter = target.Shield
            });
            // 受击积蓄意可能修改目标 Buff 列表；燃烧当前仅单条生效，落账后立即跳出以防枚举器失效。
            break;
        }
        TickYehuo(encounter, target, at, ref events);
    }

    /// <summary>
    /// 二阶丙火劫雷「业火」整秒灼伤（总纲 §7.9.5.4）：
    /// 按受击者实时有效面板 (物攻 + 法攻 + 护甲 + 法抗) × 10% × 层数 结算火属性术法伤害（受火抗/减伤/护盾影响）。
    /// </summary>
    internal static void TickYehuo(CombatEncounterState encounter, CombatantState target, double at, ref List<CombatEvent>? events)
    {
        if (!target.IsAlive || target.Buffs.Count == 0) return;
        CombatBuffState? yehuo = null;
        for (var i = 0; i < target.Buffs.Count; i++)
        {
            var b = target.Buffs[i];
            if (b.Stacks > 0 && b.EffectValue(BuffEffectChannel.YehuoBurnPerSecond) > 0 && b.ExpiresAtSeconds + 1e-9 >= at)
            {
                yehuo = b;
                break;
            }
        }
        if (yehuo is null) return;
        var ratio = yehuo.EffectValue(BuffEffectChannel.YehuoBurnPerSecond);
        var eff = target.EffectiveStats;
        var power = (eff.AttackPower + eff.SpellAttack + eff.Defense + eff.MagicResistance) * ratio * yehuo.Stacks;
        if (power <= 0) return;
        var source = encounter.FindUnit(yehuo.SourceUnitId) ?? (encounter.Enemies.Count > 0 ? encounter.Enemies[0] : target);
        var wasAlive = target.IsAlive;
        var attack = CombatDamageSettlement.StrikeStats(source, power, CombatDamageKind.Spell, FabaoCombat.ResolveElement(source, CombatElement.Fire));
        var damage = DeterministicCombatEngine.ResolveStrikeDamage(attack, target, out var incomingKind, encounter: encounter, attacker: source);
        var arena = ArenaBattle.Detail(encounter, "periodic");
        var settled = CombatDamageSettlement.Apply(encounter, source, target, damage, isDirectHit: false, arena: arena);
        if (source.Side != target.Side) source.Threat += settled.Damage;
        encounter.StatsBook?.RecordHit(source, target, incomingKind, settled.Damage, Math.Max(0, power - settled.Damage), yehuo.BuffId);
        (events ??= []).Add(new CombatEvent(at, source.Id, target.Id, settled.Damage, true, incomingKind, target.Hitpoints)
        {
            Arena = arena, AbilityId = yehuo.BuffId,
            AttackerManapointsAfter = source.Manapoints,
            TargetManapointsAfter = target.Manapoints,
            AttackerShieldAfter = source.Shield,
            TargetShieldAfter = target.Shield
        });
    }

    /// <summary>
    /// 生机绽放直接治疗叠层入口：按额定直接治疗量（含满血溢出）乘以特质等级成长向下取整累积整数层数；
    /// 对称同刻波次内暂存至波末落账，确保阵亡者不残留层数且与同波释放严格解耦。
    /// </summary>
    internal static void AddShengjiZhanfangStacks(CombatEncounterState? encounter, CombatantState caster, double nominalHealAmount)
    {
        if (!double.IsFinite(nominalHealAmount) || nominalHealAmount <= 1e-9
            || !CombatDamageSettlement.IsTargetAlive(encounter, caster)
            || !CombatTraitRules.ContainsTrait(caster.Stats.Traits, CombatTraitRules.ShengjiZhanfangTraitId))
            return;
        var gain = CombatBuffState.NormalizeStacks(
            nominalHealAmount * CombatTraitRules.LevelScale(caster, CombatTraitRules.ShengjiZhanfangTraitId));
        if (gain <= 0) return;
        if (encounter?.ActiveWave is SimultaneousCombatWave wave)
        {
            wave.AddShengjiZhanfangGain(caster, gain);
            return;
        }
        ApplyShengjiZhanfangStacks(encounter, caster, gain);
    }

    /// <summary>向存活单位提交「生机绽放」跨波层数并同步写入战报记录。</summary>
    internal static void ApplyShengjiZhanfangStacks(CombatEncounterState? encounter, CombatantState caster, double gain)
    {
        if (gain <= 0 || !caster.IsAlive) return;
        var existing = caster.Buffs.FirstOrDefault(buff => buff.BuffId == CombatTraitRules.ShengjiZhanfangBuffId);
        var nextStacks = (existing?.Stacks ?? 0) + gain;
        var state = new CombatBuffState(CombatTraitRules.ShengjiZhanfangBuffId, CombatTraitRules.BattleLifetimeSeconds,
            nextStacks, "生机绽放", ResetOnWave: false);
        if (encounter is not null)
            CombatBuffTags.Commit(encounter, new(CombatBuffWriteKind.Set, caster, Buff: state));
        else
            caster.SetBuff(state);
        encounter?.ActionRecorder?.RecordBuff(caster, caster, CombatTraitRules.ShengjiZhanfangBuffId, nextStacks,
            DuelRecordActionKind.Trait, encounter.ElapsedSeconds, CombatTraitRules.ShengjiZhanfangTraitId);
    }

    /// <summary>单位阵亡时清空「生机绽放」层数，防止倒地起身或同波阵亡残留旧蓄能。</summary>
    internal static void ClearShengjiZhanfangStacks(CombatEncounterState? encounter, CombatantState unit)
    {
        if (unit.BuffStacks(CombatTraitRules.ShengjiZhanfangBuffId) <= 0) return;
        if (encounter is not null)
            CombatBuffTags.Commit(encounter, new(CombatBuffWriteKind.Remove, unit, CombatTraitRules.ShengjiZhanfangBuffId));
        else
            unit.RemoveBuffsWhere(buff => buff.BuffId == CombatTraitRules.ShengjiZhanfangBuffId);
    }

    /// <summary>
    /// 整秒自然边界结算「生机绽放」爆发：消费全部层数，对全体存活敌方造成等额术法威力伤害
    /// （走「其他伤害」链路：不暴击、不吃技能/普攻/吟唱增幅，正常吃术法/元素/总增减伤与火神转火并联动燃魂）。
    /// 无存活敌方时不消耗层数。
    /// </summary>
    internal static void TickShengjiZhanfang(CombatEncounterState encounter, CombatantState caster,
        double at, ref List<CombatEvent>? events)
    {
        if (!caster.IsAlive) return;
        if (!CombatTraitRules.ContainsTrait(caster.Stats.Traits, CombatTraitRules.ShengjiZhanfangTraitId))
        {
            ClearShengjiZhanfangStacks(encounter, caster);
            return;
        }
        var stacks = caster.BuffStacks(CombatTraitRules.ShengjiZhanfangBuffId);
        if (stacks <= 0) return;
        var opponents = encounter.OpponentsOf(caster);
        var hasAliveOpponent = false;
        for (var i = 0; i < opponents.Count; i++)
            if (CombatDamageSettlement.IsTargetAlive(encounter, opponents[i])) { hasAliveOpponent = true; break; }
        if (!hasAliveOpponent) return;

        var wave = encounter.ActiveWave as SimultaneousCombatWave;
        CombatBuffTags.Remove(encounter, caster, CombatTraitRules.ShengjiZhanfangBuffId);
        var strikeElement = FabaoCombat.ResolveElement(caster, CombatElement.None);
        var strikeStats = CombatDamageSettlement.StrikeStats(caster, stacks, CombatDamageKind.Spell, strikeElement);
        var recorder = encounter.ActionRecorder;
        recorder?.BeginAction(at, caster, DuelRecordActionKind.Trait, CombatTraitRules.ShengjiZhanfangTraitId);
        try
        {
            for (var i = 0; i < opponents.Count; i++)
            {
                var foe = opponents[i];
                if (!CombatDamageSettlement.IsTargetAlive(encounter, foe)) continue;
                var damage = DeterministicCombatEngine.ResolveStrikeDamage(strikeStats, foe, out var incomingKind, encounter: encounter, attacker: caster);
                var wasAlive = CombatDamageSettlement.IsTargetAlive(encounter, foe);
                var arena = ArenaBattle.Detail(encounter, "passive");
                var settled = CombatDamageSettlement.Apply(encounter, caster, foe, damage, arena: arena);
                ApplyRanhun(caster, foe, strikeElement, settled.Actual, at, encounter);
                if (wave is not null) wave.AddThreatDelta(caster, settled.Damage);
                else caster.Threat += settled.Damage;
                encounter.StatsBook?.RecordHit(caster, foe, incomingKind,
                    settled.Damage, Math.Max(0, stacks - settled.Damage), CombatTraitRules.ShengjiZhanfangTraitId);
                recorder?.RecordDamage(caster, foe, DuelRecordEffectKind.TraitBurst,
                    incomingKind, strikeElement, DuelRecordHitMark.Hit, settled.Damage,
                    CombatTraitRules.ShengjiZhanfangTraitId,
                    targetDowned: wasAlive && !CombatDamageSettlement.IsTargetAlive(encounter, foe));
                (events ??= []).Add(new CombatEvent(at, caster.Id, foe.Id,
                    settled.Damage, true, incomingKind, foe.Hitpoints)
                {
                    Arena = arena, AbilityId = CombatTraitRules.ShengjiZhanfangTraitId,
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

    /// <summary>在本秒持续伤害结算完毕后检查存活状态与停手时长，满足条件时按养剑术叠加 1 层「剑意」。</summary>
    internal static void TickYangjianshu(CombatEncounterState encounter, CombatantState target, double at)
    {
        if (at > 1e-9 && target.IsAlive
            && CombatTraitRules.ContainsTrait(target.Stats.Traits, CombatTraitRules.YangjianshuTraitId)
            && (target.LastDirectDamageAtSeconds < 0 || at - target.LastDirectDamageAtSeconds >= 1.0 - 1e-9))
        {
            var scale = CombatTraitRules.LevelScale(target, CombatTraitRules.YangjianshuTraitId);
            var existing = target.Buffs.FirstOrDefault(buff => buff.BuffId == CombatTraitRules.JianyiBuffId);
            var nextStacks = (existing?.Stacks ?? 0) + 1;
            var expiresAt = CombatTraitRules.MergeBuffExpiry(existing?.ExpiresAtSeconds, at + 10.0);
            target.SetBuff(new CombatBuffState(CombatTraitRules.JianyiBuffId, expiresAt, nextStacks, "剑意",
                ResetOnWave: true,
                Effects:
                [
                    new(BuffEffectChannel.AttackPowerPostRatio, 0.30 * scale),
                    new(BuffEffectChannel.CriticalPostRatio, 0.30 * scale),
                    new(BuffEffectChannel.CriticalDamagePoints, 30.0 * scale)
                ]));
            encounter.ActionRecorder?.RecordBuff(target, target, CombatTraitRules.JianyiBuffId, nextStacks,
                DuelRecordActionKind.Trait, at, CombatTraitRules.YangjianshuTraitId);
        }
    }
}

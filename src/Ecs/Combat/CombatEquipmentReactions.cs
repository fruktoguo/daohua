using Domain.Combat;

namespace DaoHua.Ecs;

/// <summary>
/// 追忆副本专属核心装备机制被动反应（恶雷 / 坚决·参天决意 / 星陨 / 青冥剑意 / 玄枢衍法）。
/// 实体路径与内联路径共用唯一结算规则，对称模式下自动接入同刻波次缓冲。
/// </summary>
internal static class CombatEquipmentReactions
{
    /// <summary>开战第 0 秒反应：雾隐青冥剑【青冥剑意】直接获得 2 层剑意（持续 10s，造成直伤后散去）。</summary>
    internal static void ApplyBattleStart(CombatEncounterState encounter, CombatantState unit)
    {
        if (!unit.IsAlive || (unit.Stats.EquipmentPassives & EquipmentPassives.QingmingJianyi) == 0)
            return;
        var scale = CombatTraitRules.LevelScale(unit, CombatTraitRules.YangjianshuTraitId);
        var existing = unit.Buffs.FirstOrDefault(buff => buff.BuffId == CombatTraitRules.JianyiBuffId);
        var nextStacks = (existing?.Stacks ?? 0) + CombatEquipmentRules.QingmingInitialJianyiStacks;
        var expiresAt = CombatTraitRules.MergeBuffExpiry(existing?.ExpiresAtSeconds, 10.0);
        unit.SetBuff(new CombatBuffState(CombatTraitRules.JianyiBuffId, expiresAt, nextStacks, "剑意",
            ResetOnWave: true,
            Effects:
            [
                new(BuffEffectChannel.AttackPowerPostRatio, 0.30 * scale),
                new(BuffEffectChannel.CriticalPostRatio, 0.30 * scale),
                new(BuffEffectChannel.CriticalDamagePoints, 30.0 * scale)
            ]));
        encounter.ActionRecorder?.RecordBuff(unit, unit, CombatTraitRules.JianyiBuffId, nextStacks,
            DuelRecordActionKind.Trait, 0, CombatEquipmentRules.WuyinSpiritSwordId);
    }

    /// <summary>直接命中暴击反应：伥虎镇魂佩【恶雷】对目标附加 100%AD+50%AP 木属性术法伤害（固定 5s 冷却）。</summary>
    internal static void OnHit(CombatHitContext context)
    {
        var attacker = context.Attacker;
        if (!context.Hit || !context.Critical || !attacker.IsAlive
            || (attacker.Stats.EquipmentPassives & EquipmentPassives.Elei) == 0)
            return;
        var encounter = context.Encounter;
        if (!CombatDamageSettlement.IsTargetAlive(encounter, context.Target)) return;
        if (attacker.LastEleiTriggerAtSeconds >= 0
            && context.AtSeconds - attacker.LastEleiTriggerAtSeconds < CombatEquipmentRules.EleiCooldownSeconds - 1e-9)
            return;

        attacker.LastEleiTriggerAtSeconds = context.AtSeconds;
        var eff = attacker.EffectiveStats;
        var power = eff.AttackPower * CombatEquipmentRules.EleiAdRatio
            + eff.SpellAttack * CombatEquipmentRules.EleiApRatio;
        if (power <= 0) return;

        var wave = encounter.ActiveWave as SimultaneousCombatWave;
        var strikeElement = CombatTraitRules.ResolveDamageElement(attacker.Stats.Traits, CombatElement.Wood);
        var strikeStats = CombatDamageSettlement.StrikeStats(attacker, power, CombatDamageKind.Spell, strikeElement);
        var damage = Math.Max(0, DeterministicCombatEngine.ResolveStrikeDamage(strikeStats, context.Target));
        var wasAlive = CombatDamageSettlement.IsTargetAlive(encounter, context.Target);
        var settled = CombatDamageSettlement.Apply(encounter, attacker, context.Target, damage);
        CombatTraitReactions.ApplyRanhun(attacker, context.Target, strikeElement, settled.Actual, context.AtSeconds, encounter);
        if (wave is not null) wave.AddThreatDelta(attacker, settled.Damage);
        else attacker.Threat += settled.Damage;
        encounter.StatsBook?.RecordHit(attacker, context.Target, CombatDamageKind.Spell,
            settled.Damage, Math.Max(0, power - settled.Damage), CombatEquipmentRules.ChanghuPendantId);
        encounter.ActionRecorder?.RecordDamage(attacker, context.Target, DuelRecordEffectKind.Damage,
            CombatDamageKind.Spell, strikeElement, DuelRecordHitMark.Hit, settled.Damage,
            CombatEquipmentRules.ChanghuPendantId,
            targetDowned: wasAlive && !CombatDamageSettlement.IsTargetAlive(encounter, context.Target));
        context.Emit(new CombatEvent(context.AtSeconds, attacker.Id, context.Target.Id,
            settled.Damage, true, CombatDamageKind.Spell, context.Target.Hitpoints)
        {
            AbilityId = CombatEquipmentRules.ChanghuPendantId,
            AttackerManapointsAfter = attacker.Manapoints,
            TargetManapointsAfter = context.Target.Manapoints,
            AttackerShieldAfter = attacker.Shield,
            TargetShieldAfter = context.Target.Shield
        });
    }

    /// <summary>受击叠层：金背撼岳甲【坚决】每次受击 +1 层（上限 30 层），满 30 层同步授予【参天决意】。</summary>
    internal static void AddJianjueStacks(CombatEncounterState? encounter, CombatantState target, int addedStacks)
    {
        if (addedStacks <= 0 || !target.IsAlive
            || (target.Stats.EquipmentPassives & EquipmentPassives.Jianjue) == 0)
            return;
        var existing = target.Buffs.FirstOrDefault(buff => buff.BuffId == CombatEquipmentRules.JianjueBuffId);
        var cur = existing?.Stacks ?? 0;
        var next = Math.Min(CombatEquipmentRules.JianjueMaxStacks, cur + addedStacks);
        if (next > cur)
        {
            target.SetBuff(new CombatBuffState(CombatEquipmentRules.JianjueBuffId, CombatTraitRules.BattleLifetimeSeconds,
                next, "坚决", ResetOnWave: true,
                Effects:
                [
                    new(BuffEffectChannel.DefensePostRatio, CombatEquipmentRules.JianjuePerStackRatio),
                    new(BuffEffectChannel.MagicResistancePostRatio, CombatEquipmentRules.JianjuePerStackRatio)
                ]));
        }
        if (next >= CombatEquipmentRules.JianjueMaxStacks
            && target.BuffStacks(CombatEquipmentRules.CantianJueyiBuffId) <= 0)
        {
            target.SetBuff(new CombatBuffState(CombatEquipmentRules.CantianJueyiBuffId,
                CombatTraitRules.BattleLifetimeSeconds, 1, "参天决意", ResetOnWave: true));
            if (encounter is not null)
            {
                encounter.ActionRecorder?.RecordBuff(target, target, CombatEquipmentRules.CantianJueyiBuffId, 1,
                    DuelRecordActionKind.Trait, encounter.ElapsedSeconds, CombatEquipmentRules.GoldenApeCloakId);
            }
        }
    }

    /// <summary>行动完成震击：持有【参天决意】者在普攻出手或技能吟唱完成时对全体存活敌方造成 20%护甲+20%法抗 土属性物理伤害。</summary>
    internal static void TriggerCantianJueyi(CombatEncounterState encounter, CombatantState caster,
        IReadOnlyList<CombatantState> opponents, ref List<CombatEvent>? events)
    {
        if (!CombatDamageSettlement.IsTargetAlive(encounter, caster) || caster.BuffStacks(CombatEquipmentRules.CantianJueyiBuffId) <= 0)
            return;
        var eff = caster.EffectiveStats;
        var power = eff.Defense * CombatEquipmentRules.CantianDefenseRatio
            + eff.MagicResistance * CombatEquipmentRules.CantianMagicResistanceRatio;
        if (power <= 0) return;

        var hasAnyAliveOpponent = false;
        for (var i = 0; i < opponents.Count; i++)
            if (CombatDamageSettlement.IsTargetAlive(encounter, opponents[i])) { hasAnyAliveOpponent = true; break; }
        if (!hasAnyAliveOpponent) return;

        var wave = encounter.ActiveWave as SimultaneousCombatWave;
        var strikeElement = CombatTraitRules.ResolveDamageElement(caster.Stats.Traits, CombatElement.Earth);
        var at = encounter.ElapsedSeconds;
        var recorder = encounter.ActionRecorder;
        recorder?.BeginAction(at, caster, DuelRecordActionKind.Trait, CombatEquipmentRules.GoldenApeCloakId);
        try
        {
            for (var i = 0; i < opponents.Count; i++)
            {
                var foe = opponents[i];
                if (!CombatDamageSettlement.IsTargetAlive(encounter, foe)) continue;
                var strikeStats = CombatDamageSettlement.StrikeStats(caster, power, CombatDamageKind.Physical, strikeElement);
                var damage = Math.Max(0, DeterministicCombatEngine.ResolveStrikeDamage(strikeStats, foe));
                var wasAlive = CombatDamageSettlement.IsTargetAlive(encounter, foe);
                var settled = CombatDamageSettlement.Apply(encounter, caster, foe, damage);
                CombatTraitReactions.ApplyRanhun(caster, foe, strikeElement, settled.Actual, at, encounter);
                if (wave is not null) wave.AddThreatDelta(caster, settled.Damage);
                else caster.Threat += settled.Damage;
                encounter.StatsBook?.RecordHit(caster, foe, CombatDamageKind.Physical,
                    settled.Damage, Math.Max(0, power - settled.Damage), CombatEquipmentRules.GoldenApeCloakId);
                recorder?.RecordDamage(caster, foe, DuelRecordEffectKind.Damage,
                    CombatDamageKind.Physical, strikeElement, DuelRecordHitMark.Hit, settled.Damage,
                    CombatEquipmentRules.GoldenApeCloakId,
                    targetDowned: wasAlive && !CombatDamageSettlement.IsTargetAlive(encounter, foe));
                (events ??= []).Add(new CombatEvent(at, caster.Id, foe.Id,
                    settled.Damage, true, CombatDamageKind.Physical, foe.Hitpoints)
                {
                    AbilityId = CombatEquipmentRules.CantianJueyiBuffId,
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

    /// <summary>10 秒自然边界结算：星陨镇灵冠【星陨】对全体存活敌方造成 200%AD+100%AP 火属性物理伤害并施加燃烧。</summary>
    internal static void TickXingyun(CombatEncounterState encounter, double at, ref List<CombatEvent>? events)
    {
        if (at < CombatEquipmentRules.XingyunTriggerAtSeconds - 1e-9) return;

        List<CombatantState>? casters = null;
        var flipOrder = encounter.IsSymmetric && (encounter.Seed & 1L) != 0;
        var firstSide = flipOrder ? encounter.Enemies : encounter.PlayerAllies;
        var secondSide = flipOrder ? encounter.PlayerAllies : encounter.Enemies;
        CollectXingyunCasters(firstSide, ref casters);
        CollectXingyunCasters(secondSide, ref casters);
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
                    ExecuteSingleXingyun(encounter, casters[i], at, ref events);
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
            ExecuteSingleXingyun(encounter, casters[i], at, ref events);
    }

    private static void CollectXingyunCasters(IReadOnlyList<CombatantState> units, ref List<CombatantState>? casters)
    {
        for (var i = 0; i < units.Count; i++)
        {
            var unit = units[i];
            if (unit.StarfallTriggered || (unit.Stats.EquipmentPassives & EquipmentPassives.Xingyun) == 0)
                continue;
            unit.StarfallTriggered = true;
            if (unit.IsAlive)
                (casters ??= new List<CombatantState>(2)).Add(unit);
        }
    }

    private static void ExecuteSingleXingyun(CombatEncounterState encounter, CombatantState caster,
        double at, ref List<CombatEvent>? events)
    {
        if (!caster.IsAlive) return;
        var opponents = encounter.OpponentsOf(caster);
        var hasAnyAliveOpponent = false;
        for (var i = 0; i < opponents.Count; i++)
            if (CombatDamageSettlement.IsTargetAlive(encounter, opponents[i])) { hasAnyAliveOpponent = true; break; }
        if (!hasAnyAliveOpponent) return;

        var eff = caster.EffectiveStats;
        var ad = eff.AttackPower;
        var ap = eff.SpellAttack;
        var power = ad * CombatEquipmentRules.XingyunAdRatio + ap * CombatEquipmentRules.XingyunApRatio;
        var burnStacks = Math.Max(1, Math.Floor(
            ad * CombatEquipmentRules.XingyunBurnAdRatio + ap * CombatEquipmentRules.XingyunBurnApRatio + 1e-9));
        var wave = encounter.ActiveWave as SimultaneousCombatWave;
        var strikeElement = CombatTraitRules.ResolveDamageElement(caster.Stats.Traits, CombatElement.Fire);
        var recorder = encounter.ActionRecorder;
        recorder?.BeginAction(at, caster, DuelRecordActionKind.Trait, CombatEquipmentRules.StarfallCrownId);
        try
        {
            for (var i = 0; i < opponents.Count; i++)
            {
                var foe = opponents[i];
                if (!CombatDamageSettlement.IsTargetAlive(encounter, foe)) continue;
                var strikeStats = CombatDamageSettlement.StrikeStats(caster, Math.Max(0, power), CombatDamageKind.Physical, strikeElement);
                var damage = power > 0 ? Math.Max(0, DeterministicCombatEngine.ResolveStrikeDamage(strikeStats, foe)) : 0;
                var wasAlive = CombatDamageSettlement.IsTargetAlive(encounter, foe);
                var settled = CombatDamageSettlement.Apply(encounter, caster, foe, damage);
                CombatTraitReactions.ApplyRanhun(caster, foe, strikeElement, settled.Actual, at, encounter);
                if (wave is not null) wave.AddThreatDelta(caster, settled.Damage);
                else caster.Threat += settled.Damage;
                encounter.StatsBook?.RecordHit(caster, foe, CombatDamageKind.Physical,
                    settled.Damage, Math.Max(0, power - settled.Damage), CombatEquipmentRules.StarfallCrownId);
                recorder?.RecordDamage(caster, foe, DuelRecordEffectKind.Damage,
                    CombatDamageKind.Physical, strikeElement, DuelRecordHitMark.Hit, settled.Damage,
                    CombatEquipmentRules.StarfallCrownId,
                    targetDowned: wasAlive && !CombatDamageSettlement.IsTargetAlive(encounter, foe));
                (events ??= []).Add(new CombatEvent(at, caster.Id, foe.Id,
                    settled.Damage, true, CombatDamageKind.Physical, foe.Hitpoints)
                {
                    AbilityId = CombatEquipmentRules.StarfallCrownId,
                    AttackerManapointsAfter = caster.Manapoints,
                    TargetManapointsAfter = foe.Manapoints,
                    AttackerShieldAfter = caster.Shield,
                    TargetShieldAfter = foe.Shield
                });
                if (CombatDamageSettlement.IsTargetAlive(encounter, foe))
                    CombatTraitReactions.AddRanhunStacks(caster, foe, burnStacks, at, encounter);
            }
        }
        finally
        {
            recorder?.EndAction();
        }
    }

    /// <summary>
    /// 主动术法神通施放完成反应：苍梧天枢杖【玄枢衍法】为施法者叠加 1 层「天枢」（上限 10 层，持续至本波结束，每层 +5% 技能增幅）。
    /// 在本次术法伤害/治疗结算完毕后触发，确保从下一发术法起生效。
    /// </summary>
    internal static void ApplyXuanshuYanfa(CombatEncounterState encounter, CombatantState caster)
    {
        if (!CombatDamageSettlement.IsTargetAlive(encounter, caster) || (caster.Stats.EquipmentPassives & EquipmentPassives.XuanshuYanfa) == 0)
            return;
        if (encounter.ActiveWave is SimultaneousCombatWave wave)
        {
            wave.DeferBuffOp(() =>
            {
                if (!caster.IsAlive) return;
                var cur = caster.BuffStacks(CombatEquipmentRules.TianshuBuffId);
                var next = Math.Min(CombatEquipmentRules.XuanshuMaxStacks, cur + 1);
                if (next <= cur) return;
                caster.SetBuff(new CombatBuffState(CombatEquipmentRules.TianshuBuffId,
                    CombatTraitRules.BattleLifetimeSeconds, next, "天枢", ResetOnWave: true,
                    Effects: [new(BuffEffectChannel.SkillBonusPoints, CombatEquipmentRules.XuanshuPerStackSkillBonusPoints)]));
                encounter.ActionRecorder?.RecordBuff(caster, caster, CombatEquipmentRules.TianshuBuffId, next,
                    DuelRecordActionKind.Trait, encounter.ElapsedSeconds, CombatEquipmentRules.CangwuTianshuStaffId);
            });
            return;
        }
        var currentStacks = caster.BuffStacks(CombatEquipmentRules.TianshuBuffId);
        var nextStacks = Math.Min(CombatEquipmentRules.XuanshuMaxStacks, currentStacks + 1);
        if (nextStacks <= currentStacks) return;
        caster.SetBuff(new CombatBuffState(CombatEquipmentRules.TianshuBuffId,
            CombatTraitRules.BattleLifetimeSeconds, nextStacks, "天枢", ResetOnWave: true,
            Effects: [new(BuffEffectChannel.SkillBonusPoints, CombatEquipmentRules.XuanshuPerStackSkillBonusPoints)]));
        encounter.ActionRecorder?.RecordBuff(caster, caster, CombatEquipmentRules.TianshuBuffId, nextStacks,
            DuelRecordActionKind.Trait, encounter.ElapsedSeconds, CombatEquipmentRules.CangwuTianshuStaffId);
    }
}

/// <summary>内联装备被动命中反应（恶雷），紧随特质反应之后、汲取与反伤之前。</summary>
[CombatTriggerOrder(60)]
public sealed class InlineEquipmentReactionHandler : CombatTriggerHandler, IInlineOnHitTrigger
{
    /// <summary>只消费攻击方的命中条目。</summary>
    public void OnHit(PendingCombatTrigger trigger)
    {
        if (ReferenceEquals(trigger.Unit, trigger.Context.Attacker))
            CombatEquipmentReactions.OnHit(trigger.Context);
    }
}

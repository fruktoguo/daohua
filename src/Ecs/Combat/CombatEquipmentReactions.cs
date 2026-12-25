using DaoHua.Ecs.Systems;
using Domain.Combat;

namespace DaoHua.Ecs;

/// <summary>
/// 追忆副本核心装备机制被动反应结算规则。
/// 所有反应均由对应的 ECS System Tag 驱动执行，并在对称同刻波次下自动接入波次缓冲以消除先后手偏差。
/// </summary>
internal static class CombatEquipmentReactions
{
    /// <summary>只计算普攻直接扣除的生命值，护盾和附伤不蓄层。</summary>
    internal static void LightMingmie(CombatantState unit, double actual)
    {
        if (!unit.IsAlive || unit.IsSummon || (unit.Stats.EquipmentPassives & EquipmentPassives.Mingmie) == 0) return;
        var gained = CombatBuffState.NormalizeStacks(actual * 0.30);
        if (gained > 0)
            unit.SetBuff(new(CombatEquipmentRules.MingmieId, CombatTraitRules.BattleLifetimeSeconds,
                unit.BuffStacks(CombatEquipmentRules.MingmieId) + gained, "明灭"));
    }

    /// <summary>技能出手后只结算一次。辅助技能取首名活敌，攻击主目标已死则不转移。</summary>
    internal static void ReleaseMingmie(CombatEncounterState encounter, CombatantState caster,
        IReadOnlyList<CombatantState> opponents, List<CombatEvent> events, int firstEvent, string skillId)
    {
        var power = caster.BuffStacks(CombatEquipmentRules.MingmieId);
        if (power <= 0) return;
        caster.ClearMingmie();
        CombatantState? target = null;
        for (var i = firstEvent; i < events.Count && target is null; i++)
        {
            var hit = events[i];
            if (hit.AttackerId != caster.Id || hit.AbilityId != skillId) continue;
            foreach (var foe in opponents)
                if (foe.Id == hit.TargetId) { target = foe; break; }
        }
        if (target is null)
            foreach (var foe in opponents)
                if (CombatDamageSettlement.IsTargetAlive(encounter, foe)) { target = foe; break; }
        if (target is null || !CombatDamageSettlement.IsTargetAlive(encounter, target)) return;
        events.Add(EquipmentStrike(encounter, caster, target, power,
            CombatDamageSettlement.ExtraPhysicalDamage(power, caster.EffectiveStats.ResistanceBase, target), CombatDamageKind.Physical,
            CombatElement.None, CombatEquipmentRules.BuyeXiandengRingId, encounter.ElapsedSeconds, false));
    }

    /// <summary>开战第 0 秒反应：雾隐青冥剑【青冥剑意】直接授予 2 层剑意（持续 10s，造成直伤后散去）。</summary>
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

    /// <summary>直接命中暴击反应：伥虎镇魂佩【恶雷】对目标附加 100% 物攻 + 50% 法攻的木属性术法伤害（固定 5s 冷却）。</summary>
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

        var strikeElement = FabaoCombat.ResolveElement(attacker, CombatElement.Wood);
        var strikeStats = CombatDamageSettlement.StrikeStats(attacker, power, CombatDamageKind.Spell, strikeElement);
        var damage = DeterministicCombatEngine.ResolveStrikeDamage(strikeStats, context.Target, out var incomingKind, encounter: encounter);
        context.Emit(EquipmentStrike(encounter, attacker, context.Target, power, damage, incomingKind,
            strikeElement, CombatEquipmentRules.ChanghuPendantId, context.AtSeconds, context.FriendlyFire));
    }

    private static CombatEvent EquipmentStrike(CombatEncounterState encounter, CombatantState attacker,
        CombatantState target, double power, double damage, CombatDamageKind incomingKind, CombatElement strikeElement,
        string itemId, double at, bool friendlyFire)
    {
        var wave = encounter.ActiveWave as SimultaneousCombatWave;
        var wasAlive = CombatDamageSettlement.IsTargetAlive(encounter, target);
        var arena = ArenaBattle.Detail(encounter, "passive");
        var settled = CombatDamageSettlement.Apply(encounter, attacker, target, damage, arena: arena);
        if (strikeElement != CombatElement.None) CombatTraitReactions.ApplyRanhun(attacker, target, strikeElement, settled.Actual, at, encounter);
        // 友伤衍生伤害同样不计威胁（总纲 §7.8.1）。
        if (!friendlyFire)
        {
            if (wave is not null) wave.AddThreatDelta(attacker, settled.Damage);
            else attacker.Threat += settled.Damage;
        }
        encounter.StatsBook?.RecordHit(attacker, target, incomingKind,
            settled.Damage, Math.Max(0, power - settled.Damage), itemId);
        encounter.ActionRecorder?.RecordDamage(attacker, target, DuelRecordEffectKind.Damage,
            incomingKind, strikeElement, DuelRecordHitMark.Hit, settled.Damage,
            itemId,
            targetDowned: wasAlive && !CombatDamageSettlement.IsTargetAlive(encounter, target));
        return new CombatEvent(at, attacker.Id, target.Id,
            settled.Damage, true, incomingKind, target.Hitpoints)
        {
            Arena = arena, AbilityId = itemId,
            AttackerManapointsAfter = attacker.Manapoints,
            TargetManapointsAfter = target.Manapoints,
            AttackerShieldAfter = attacker.Shield,
            TargetShieldAfter = target.Shield
        };
    }

    /// <summary>
    /// 受击叠层入口：金背撼岳甲【坚决】每次受击叠加层数（上限 30 层），满 30 层同步授予【参天决意】。
    /// 在有效遭遇上下文中统一经 <see cref="EcsCombatTriggerSink.JianjueDamageTaken"/> 走实体 Tag 消费；
    /// 仅无遭遇快照运算（<paramref name="encounter"/> 为 <see langword="null"/>）直接执行纯状态叠层。
    /// </summary>
    internal static void AddJianjueStacks(CombatEncounterState? encounter, CombatantState target, int addedStacks)
    {
        if (addedStacks <= 0 || !target.IsAlive
            || (target.Stats.EquipmentPassives & EquipmentPassives.Jianjue) == 0)
            return;
        if (encounter is null)
        {
            ApplyJianjueStacks(null, target, addedStacks);
            return;
        }
        if (encounter.TriggerSink is { } sink)
        {
            sink.JianjueDamageTaken(encounter, target, addedStacks);
            return;
        }
        if (target.EntityId != -1 || encounter.HasAnyAttachedEntity)
            throw new InvalidOperationException("已挂接战斗缺少坚决受击派发器。");
        CombatEventAdvanceSystem.RunInIsolatedHost(encounter,
            _ => encounter.TriggerSink!.JianjueDamageTaken(encounter, target, addedStacks));
    }

    /// <summary>执行【坚决】层数递增与满层【参天决意】授予；由 <see cref="JianjueDamageTakenSystem"/> 消费调用。</summary>
    internal static void ApplyJianjueStacks(CombatEncounterState? encounter, CombatantState target, int addedStacks)
    {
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

    /// <summary>行动完成震击：持有【参天决意】者在普攻出手或技能吟唱完成时对全体存活敌方造成 20% 护甲 + 20% 法抗的土属性物理伤害。</summary>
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
        var strikeElement = FabaoCombat.ResolveElement(caster, CombatElement.Earth);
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
                var damage = Math.Max(0, DeterministicCombatEngine.ResolveStrikeDamage(strikeStats, foe, encounter: encounter));
                var wasAlive = CombatDamageSettlement.IsTargetAlive(encounter, foe);
                var arena = ArenaBattle.Detail(encounter, "passive");
                var settled = CombatDamageSettlement.Apply(encounter, caster, foe, damage, arena: arena);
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
                    Arena = arena, AbilityId = CombatEquipmentRules.CantianJueyiBuffId,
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

    /// <summary>10 秒自然边界定时结算：星陨镇灵冠【星陨】对全体存活敌方造成 200% 物攻 + 100% 法攻的火属性物理伤害并施加燃烧。</summary>
    internal static void TickXingyun(CombatEncounterState encounter, double at, ref List<CombatEvent>? events)
    {
        if (at < CombatEquipmentRules.XingyunTriggerAtSeconds - 1e-9) return;

        List<CombatantState>? casters = null;
        // 对称模式下按种子奇偶决定先收集侧，防止双方同刻星陨产生阵营先后偏向。
        var flipOrder = encounter.IsSymmetric && (encounter.Seed & 1L) != 0;
        var firstSide = flipOrder ? encounter.Enemies : encounter.PlayerAllies;
        var secondSide = flipOrder ? encounter.PlayerAllies : encounter.Enemies;
        CollectXingyunCasters(firstSide, ref casters);
        CollectXingyunCasters(secondSide, ref casters);
        if (casters is null || casters.Count == 0) return;

        // 对称模式存在多名星陨施放者时开启同刻波次，保证双方基于同一波初快照互打。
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
            if (unit.StarfallTriggered || unit.IsTimeFrozen || (unit.Stats.EquipmentPassives & EquipmentPassives.Xingyun) == 0)
                continue;
            // 到达 10 秒节点即标记已消耗触发机会，即便此刻阵亡也不在后续复活时补发。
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
        var strikeElement = FabaoCombat.ResolveElement(caster, CombatElement.Fire);
        var recorder = encounter.ActionRecorder;
        recorder?.BeginAction(at, caster, DuelRecordActionKind.Trait, CombatEquipmentRules.StarfallCrownId);
        try
        {
            for (var i = 0; i < opponents.Count; i++)
            {
                var foe = opponents[i];
                if (!CombatDamageSettlement.IsTargetAlive(encounter, foe)) continue;
                var strikeStats = CombatDamageSettlement.StrikeStats(caster, Math.Max(0, power), CombatDamageKind.Physical, strikeElement);
                var damage = power > 0 ? Math.Max(0, DeterministicCombatEngine.ResolveStrikeDamage(strikeStats, foe, encounter: encounter)) : 0;
                var wasAlive = CombatDamageSettlement.IsTargetAlive(encounter, foe);
                var arena = ArenaBattle.Detail(encounter, "passive");
                var settled = CombatDamageSettlement.Apply(encounter, caster, foe, damage, arena: arena);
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
                    Arena = arena, AbilityId = CombatEquipmentRules.StarfallCrownId,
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
}

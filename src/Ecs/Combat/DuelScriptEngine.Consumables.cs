using System.Text.Json;
using Domain.Combat;
using Domain.Common;
using Domain.GameData;
using Domain.Player;
using DaoHua.Ecs.Systems;

namespace DaoHua.Ecs;

public static partial class DuelScriptEngine
{
    /// <summary>同刻消耗品收敛。持续槽必须先提交，双方即时槽才读更新后的同一份战态；下一轮从实账重读。</summary>
    private static void EvaluateSymmetricConsumables(DuelBattleComponent battle, bool evaluateInstant)
    {
        var work = battle.Consumables!;
        for (var wave = 0; wave < 256 && battle.Encounter.Outcome == CombatOutcome.Running; wave++)
        {
            battle.Dispatch<IDuelPlanSustained>();
            var hasSustained = work.HasSustained;
            if (hasSustained) battle.Dispatch<IDuelCommitSustained>();

            if (evaluateInstant)
            {
                battle.Dispatch<IDuelPlanInstant>();
                if (work.HasInstant)
                {
                    battle.Dispatch<IDuelCommitInstant>();
                    continue;
                }
            }
            if (!hasSustained) break;
        }
    }

    /// <summary>同一场斗法的槽位账和单波计划；不复制单位状态。打击写入前已冻结双方伤害、目标及资格。</summary>
    internal sealed class ConsumableWork(
        CombatEncounterState encounter,
        CombatSide initiatorCombatSide,
        DuelConsumableRuntime?[] sideARuntimes,
        DuelConsumableRuntime?[] sideBRuntimes,
        CombatUnitStatsBook statsBook,
        List<DuelScriptEvent> events,
        double[] trackedSideAHp,
        double[] trackedSideBHp,
        TrackedMana[] trackedSideAMp,
        TrackedMana[] trackedSideBMp,
        double[] trackedSideAShield,
        double[] trackedSideBShield)
    {
        private List<PlannedSustained>? plannedSustained;
        private List<PlannedStrike>? plannedStrikes;
        private List<PlannedPotion>? plannedPotions;

        /// <summary>本波计划中是否存在待提交的持续消耗品激活。</summary>
        internal bool HasSustained => plannedSustained is { Count: > 0 };
        /// <summary>本波计划中是否存在待提交的即时消耗品（打击符箓或恢复丹药）。</summary>
        internal bool HasInstant => plannedStrikes is { Count: > 0 } || plannedPotions is { Count: > 0 };

        /// <summary>开场注入双方已处于存续期的持续消耗品与阵盘 Buff。</summary>
        internal void InjectActiveSlots()
        {
            InjectSideActiveSustainedBuffs(encounter, encounter.SideA, sideARuntimes, 0, encounter.ActionRecorder);
            InjectSideActiveSustainedBuffs(encounter, encounter.SideB, sideBRuntimes, 0, encounter.ActionRecorder);
        }

        /// <summary>按当前战斗时钟清理双方已到期的持续消耗品槽位计时。</summary>
        internal void ExpireSustained()
        {
            ExpireSideSustainedSlots(sideARuntimes, encounter.ElapsedSeconds);
            ExpireSideSustainedSlots(sideBRuntimes, encounter.ElapsedSeconds);
        }

        // 以种子奇偶决定同刻扫描先手侧，消除固定阵营顺序偏向。
        private CombatSide FirstSide => (encounter.Seed & 1L) != 0 ? CombatSide.SideB : CombatSide.SideA;

        /// <summary>基于当前统一战态冻结收集双方本拍可激活的持续消耗品计划。</summary>
        internal void PlanSustained()
        {
            PlanSideSustained(FirstSide);
            PlanSideSustained(CombatEncounterState.Opposite(FirstSide));
        }

        /// <summary>扣减库存、刷新持续到期时刻并向对应单位或全队注入持续 Buff 与剧本事件。</summary>
        internal void CommitSustained()
        {
            for (var p = 0; p < plannedSustained!.Count; p++)
            {
                var plan = plannedSustained[p];
                var itemId = plan.Slot.Item.Id.Value;
                if (plan.Runtime.Balances.GetValueOrDefault(itemId) < 1d) continue;
                var saved = CombatConsumables.Saved(encounter, plan.Caster, plan.Slot.SlotIndex, itemId);
                if (!saved) plan.Runtime.Balances[itemId]--;
                plan.Slot.ConsumableEffectPoints = plan.Caster.Stats.ConsumableEffectPoints;
                plan.Slot.SustainedExpiresAtSeconds = encounter.ElapsedSeconds + plan.Slot.Consumable.DurationSeconds;
                var isFormation = string.Equals(plan.Slot.Item.SubCategory, AutoUseBar.Formation, StringComparison.Ordinal);
                var sustainedKind = isFormation ? DuelRecordActionKind.Formation : DuelRecordActionKind.Item;
                encounter.ActionRecorder?.BeginAction(encounter.ElapsedSeconds, plan.Caster, sustainedKind, itemId);
                try
                {
                    InjectSustainedSlotBuffs(encounter, plan.Caster, isFormation ? encounter.AlliesOf(plan.Caster) : null,
                        plan.Slot, plan.Slot.SustainedExpiresAtSeconds, encounter.ActionRecorder);
                }
                finally
                {
                    encounter.ActionRecorder?.EndAction();
                }
                var isInitiator = plan.Caster.Side == initiatorCombatSide;
                events.Add(new DuelScriptEvent(
                    encounter.ElapsedSeconds,
                    isInitiator,
                    isInitiator,
                    0,
                    true,
                    false,
                    plan.Caster.Hitpoints,
                    itemId,
                    0,
                    plan.Caster.Manapoints,
                    plan.Caster.Manapoints,
                    AbilityNameOverride: DuelScriptEvent.SustainedActivateMarker,
                    AttackerUnitIndex: plan.Caster.SideIndex,
                    TargetUnitIndex: plan.Caster.SideIndex,
                    AttackerShieldAfter: plan.Caster.Shield,
                    TargetShieldAfter: plan.Caster.Shield)
                {
                    ConsumableSaved = saved,
                    ConsumableEffectPoints = plan.Slot.ConsumableEffectPoints,
                    ArenaKind = encounter.ArenaEffectiveDamage is null ? null : "item"
                });
            }
            plannedSustained = null;
        }

        /// <summary>基于当前统一战态冻结收集双方本拍可施放的即时打击与恢复丹药计划（每单位每波最多一槽）。</summary>
        internal void PlanInstant()
        {
            PlanSideInstant(FirstSide);
            PlanSideInstant(CombatEncounterState.Opposite(FirstSide));
        }

        /// <summary>
        /// 原子落账已冻结的即时消耗品计划：延迟存活人数通知，先统一下发全部打击伤害，
        /// 再仅对仍存活施放者结算丹药与增益，最后刷新存活人数特质并检查胜负与终局护盾。
        /// </summary>
        internal void CommitInstant()
        {
            List<(CombatantState Caster, IReadOnlyList<CombatantState>? Targets)>? formations = null;
            encounter.DeferAliveCountNotifications = true;
            try
            {
                if (plannedStrikes is { Count: > 0 })
                {
                    var strikeCount = plannedStrikes.Count;
                    var activeStrikes = new bool[strikeCount];
                    var hpSpents = new double[strikeCount];
                    var rawPowers = new double[strikeCount];
                    var ranhunStacksByStrike = new double[strikeCount];
                    var effectiveCasters = new CombatantStats[strikeCount];
                    var allTargetDamages = new (bool Hit, double Damage, bool Critical, CombatDamageKind IncomingKind)[strikeCount][];

                    // 阶段 2a：在任何敌方 LandTalisman 落伤前，统一扣除全部候选施放者的波初百分比气血/灵力代价并同步损血派生层数（如「罡锋」）。
                    for (var s = 0; s < strikeCount; s++)
                    {
                        var strike = plannedStrikes[s];
                        if (!HasAnyAliveTarget(strike.Targets)) continue;
                        activeStrikes[s] = true;
                        hpSpents[s] = CombatItemTags.PayTalisman(encounter, strike.Caster, null,
                            strike.HitpointCost, strike.ManaCost, resolveDuelHealthCost: true);
                        // 血剑符可与技能同刻支付气血。按实际用物单列，不能归给随后公开的读条。
                        if (hpSpents[s] > 0 && encounter.ArenaEffectiveDamage is not null)
                        {
                            var caster = strike.Caster;
                            var side = caster.Side == initiatorCombatSide;
                            events.Add(new DuelScriptEvent(encounter.ElapsedSeconds, side, side, 0, true, false,
                                caster.Hitpoints, strike.Slot.Item.Id.Value, AttackerManapointsAfter: caster.Manapoints,
                                TargetManapointsAfter: caster.Manapoints, AttackerShieldAfter: caster.Shield,
                                TargetShieldAfter: caster.Shield) { ArenaKind = "hpCost", HpCost = hpSpents[s] });
                        }
                    }

                    // 阶段 2b：基于自损血已生效、敌方打击尚未落伤的对称快照统一求值 rawPower 与各目标命中/暴击/伤害。
                    for (var s = 0; s < strikeCount; s++)
                    {
                        if (!activeStrikes[s]) continue;
                        var strike = plannedStrikes[s];
                        var targetDamages = new (bool Hit, double Damage, bool Critical, CombatDamageKind IncomingKind)[strike.Targets.Count];
                        var effectiveCaster = strike.Caster.EffectiveStats;
                        effectiveCasters[s] = effectiveCaster;
                        var strikeSpec = strike.Slot.Consumable.Strike!;
                        ranhunStacksByStrike[s] = DeterministicCombatEngine.ResolveConsumableRanhunStacks(
                            strike.Slot.Item, strikeSpec, effectiveCaster);
                        var rawPower = 0d;
                        if (strike.HasDirectDamage)
                        {
                            rawPower = DeterministicCombatEngine.ResolveConsumableStrikePower(
                                strike.Slot.Item, strikeSpec, effectiveCaster);
                            var strikeStats = effectiveCaster with
                            {
                                AttackPower = rawPower,
                                DamageKind = strike.DamageKind,
                                Element = strike.Element,
                                TotalDamageBonusPoints = strike.Caster.Stats.TotalDamageBonusPoints
                                    + strike.Caster.BuffTotal(BuffEffectChannel.DamageBonusPoints)
                            };
                            var sideTag = Systems.CombatActSystem.SymmetricUnitSide(encounter.Seed, strike.Caster.Side, strike.Caster.SideIndex);
                            var rollBase = strike.Caster.AttackCount + strike.Runtime.StrikeUseCount;
                            var isTalisman = string.Equals(strike.Slot.Item.DisplaySubCategory, TechniqueCatalog.Talisman, StringComparison.Ordinal);
                            for (var t = 0; t < strike.Targets.Count; t++)
                            {
                                var isHit = DeterministicCombatEngine.RollTalismanHit(
                                    encounter.Seed, sideTag, rollBase + t, strike.Caster, strike.Targets[t]);
                                if (!isHit)
                                {
                                    targetDamages[t] = (false, 0, false, CombatTraitRules.IncomingDamageKind(strike.Targets[t], strike.DamageKind));
                                    continue;
                                }
                                var isCrit = DeterministicCombatEngine.RollTalismanCrit(
                                    encounter.Seed, sideTag, rollBase + t, strike.Caster, strike.Targets[t]);
                                var dmg = DeterministicCombatEngine.ResolveStrikeDamage(strikeStats, strike.Targets[t], out var incomingKind, isCrit, isTalisman);
                                targetDamages[t] = (true, dmg, isCrit, incomingKind);
                            }
                        }
                        rawPowers[s] = rawPower;
                        allTargetDamages[s] = targetDamages;
                    }

                    // 阶段 3：统一落账打击伤害与战报事件。
                    for (var s = 0; s < strikeCount; s++)
                    {
                        if (!activeStrikes[s]) continue;
                        var strike = plannedStrikes[s];
                        var itemId = strike.Slot.Item.Id.Value;
                        var saved = CombatConsumables.Saved(encounter, strike.Caster, strike.Slot.SlotIndex, itemId);
                        var hpSpent = hpSpents[s];
                        var rawPower = rawPowers[s];
                        var ranhunStacks = ranhunStacksByStrike[s];
                        var targetDamages = allTargetDamages[s];
                        encounter.ActionRecorder?.BeginAction(encounter.ElapsedSeconds, strike.Caster, DuelRecordActionKind.Item, itemId);
                        try
                        {
                            if (strike.ManaCost > 0)
                                encounter.ActionRecorder?.RecordUpkeep(strike.Caster, strike.ManaCost, itemId);
                            if (hpSpent > 0)
                            {
                                encounter.ActionRecorder?.RecordDamage(strike.Caster, strike.Caster, DuelRecordEffectKind.Damage,
                                    CombatDamageKind.True, CombatElement.None, DuelRecordHitMark.Hit,
                                    hpSpent, itemId, targetDowned: false);
                                CombatFormationReactions.OnUnitHpLost(encounter, strike.Caster, hpSpent, encounter.ElapsedSeconds, allowXuejiAccumulate: true);
                            }
                            var emittedAnyTargetEvent = false;
                            for (var tIdx = 0; tIdx < strike.Targets.Count; tIdx++)
                            {
                                var foe = strike.Targets[tIdx];
                                if (!foe.IsAlive) continue;
                                emittedAnyTargetEvent = true;
                                var hit = true;
                                var damage = 0d;
                                var isCrit = false;
                                var arena = ArenaBattle.Detail(encounter, "item");
                                if (strike.HasDirectDamage)
                                {
                                    var precomputed = targetDamages[tIdx];
                                    hit = precomputed.Hit;
                                    if (hit)
                                    {
                                        isCrit = precomputed.Critical;
                                        var settled = CombatItemTags.LandTalisman(encounter, strike.Caster, foe, precomputed.Damage, arena);
                                        damage = settled.Damage;
                                        var hitFlags = DuelRecordHitMark.Hit | (isCrit ? DuelRecordHitMark.Crit : DuelRecordHitMark.None);
                                        encounter.ActionRecorder?.RecordDamage(strike.Caster, foe, DuelRecordEffectKind.Damage,
                                            precomputed.IncomingKind, strike.Element, hitFlags,
                                            damage, itemId, targetDowned: !foe.IsAlive);
                                        CombatTraitReactions.ApplyRanhun(strike.Caster, foe, strike.Element, settled.Actual, encounter.ElapsedSeconds, encounter);
                                        statsBook.RecordHit(strike.Caster, foe, precomputed.IncomingKind,
                                            damage, Math.Max(0, rawPower - damage), itemId);
                                    }
                                    else
                                    {
                                        encounter.ActionRecorder?.RecordDamage(strike.Caster, foe, DuelRecordEffectKind.Damage,
                                            precomputed.IncomingKind, strike.Element, DuelRecordHitMark.Dodge,
                                            0, itemId, targetDowned: false);
                                    }
                                }
                                if (hit)
                                {
                                    if (ranhunStacks > 0 && foe.IsAlive)
                                        CombatTraitReactions.AddRanhunStacks(strike.Caster, foe, ranhunStacks, encounter.ElapsedSeconds, encounter);
                                    if (strike.OnHitBuff is { ValueKind: JsonValueKind.Object } onHitSpec && foe.IsAlive)
                                        Systems.CombatActSystem.GrantBuff(onHitSpec, strike.Caster, foe, encounter.ElapsedSeconds, 1.0, itemId, encounter, includeCasterSkillBonus: false, casterEffectiveStatsOverride: effectiveCasters[s]);
                                }
                                Systems.CombatActSystem.NotifyUnitAttacked(encounter, strike.Caster, foe, encounter.ElapsedSeconds);
                                if (hpSpent <= 0)
                                    SyncTrackedUnit(strike.Caster, trackedSideAHp, trackedSideBHp, trackedSideAMp, trackedSideBMp, trackedSideAShield, trackedSideBShield);
                                else
                                {
                                    var casterMpArr = strike.Caster.Side == CombatSide.SideA ? trackedSideAMp : trackedSideBMp;
                                    var casterShieldArr = strike.Caster.Side == CombatSide.SideA ? trackedSideAShield : trackedSideBShield;
                                    casterMpArr[strike.Caster.SideIndex].Mana = strike.Caster.Manapoints;
                                    casterShieldArr[strike.Caster.SideIndex] = strike.Caster.Shield;
                                }
                                SyncTrackedUnit(foe, trackedSideAHp, trackedSideBHp, trackedSideAMp, trackedSideBMp, trackedSideAShield, trackedSideBShield);
                                events.Add(new DuelScriptEvent(
                                    encounter.ElapsedSeconds,
                                    strike.Caster.Side == initiatorCombatSide,
                                    foe.Side == initiatorCombatSide,
                                    damage,
                                    hit,
                                    isCrit,
                                    foe.Hitpoints,
                                    itemId,
                                    0,
                                    strike.Caster.Manapoints,
                                    foe.Manapoints,
                                    AttackerUnitIndex: strike.Caster.SideIndex,
                                    TargetUnitIndex: foe.SideIndex,
                                    AttackerShieldAfter: strike.Caster.Shield,
                                    TargetShieldAfter: foe.Shield)
                                {
                                    ConsumableSaved = saved,
                                    ConsumableCooldownSeconds = CooldownOverride(strike.Slot, strike.CooldownSeconds),
                                    ArenaKind = arena?.Kind,
                                    HpLost = arena?.HpLost,
                                    ShieldAbsorbed = arena?.ShieldAbsorbed,
                                    DamageKind = arena is not null && strike.HasDirectDamage
                                        ? targetDamages[tIdx].IncomingKind : null
                                });
                            }
                            if (!emittedAnyTargetEvent && strike.Targets.Count > 0)
                            {
                                // 同波先手队友已将目标集火击倒，但阶段 2a 已扣除本符箓气血/灵力代价并落扣件冷却：
                                // 补发一帧针对首目标的落空帧，确保回放端（CombatActionRules）1:1 扣减物品并写入冷却。
                                var fallbackFoe = strike.Targets[0];
                                if (strike.HasDirectDamage)
                                {
                                    encounter.ActionRecorder?.RecordDamage(strike.Caster, fallbackFoe, DuelRecordEffectKind.Damage,
                                        targetDamages[0].IncomingKind, strike.Element, DuelRecordHitMark.Dodge,
                                        0, itemId, targetDowned: false);
                                }
                                if (hpSpent <= 0)
                                    SyncTrackedUnit(strike.Caster, trackedSideAHp, trackedSideBHp, trackedSideAMp, trackedSideBMp, trackedSideAShield, trackedSideBShield);
                                else
                                {
                                    var casterMpArr = strike.Caster.Side == CombatSide.SideA ? trackedSideAMp : trackedSideBMp;
                                    var casterShieldArr = strike.Caster.Side == CombatSide.SideA ? trackedSideAShield : trackedSideBShield;
                                    casterMpArr[strike.Caster.SideIndex].Mana = strike.Caster.Manapoints;
                                    casterShieldArr[strike.Caster.SideIndex] = strike.Caster.Shield;
                                }
                                SyncTrackedUnit(fallbackFoe, trackedSideAHp, trackedSideBHp, trackedSideAMp, trackedSideBMp, trackedSideAShield, trackedSideBShield);
                                events.Add(new DuelScriptEvent(
                                    encounter.ElapsedSeconds,
                                    strike.Caster.Side == initiatorCombatSide,
                                    fallbackFoe.Side == initiatorCombatSide,
                                    0,
                                    false,
                                    false,
                                    fallbackFoe.Hitpoints,
                                    itemId,
                                    0,
                                    strike.Caster.Manapoints,
                                    fallbackFoe.Manapoints,
                                    AttackerUnitIndex: strike.Caster.SideIndex,
                                    TargetUnitIndex: fallbackFoe.SideIndex,
                                    AttackerShieldAfter: strike.Caster.Shield,
                                    TargetShieldAfter: fallbackFoe.Shield)
                                {
                                    ConsumableSaved = saved,
                                    ConsumableCooldownSeconds = CooldownOverride(strike.Slot, strike.CooldownSeconds),
                                    ArenaKind = encounter.ArenaEffectiveDamage is null ? null : "item",
                                    DamageKind = encounter.ArenaEffectiveDamage is not null && strike.HasDirectDamage
                                        ? targetDamages[0].IncomingKind : null
                                });
                            }
                        }
                        finally
                        {
                            encounter.ActionRecorder?.EndAction();
                        }
                        if (hpSpent > 0 || strike.ManaCost > 0)
                            EmitResourceSyncIfChanged(encounter, initiatorCombatSide, events,
                                trackedSideAHp, trackedSideBHp, trackedSideAMp, trackedSideBMp, trackedSideAShield, trackedSideBShield);
                        if (!saved) strike.Runtime.Balances[itemId]--;
                        ApplySharedInstantCooldown(strike.Runtime, strike.Slot, encounter.ElapsedSeconds + strike.CooldownSeconds);
                        strike.Runtime.StrikeUseCount += 1;
                        if (CombatConsumables.TriggersFormations(strike.Caster.Stats, strike.Slot.Item))
                            (formations ??= []).Add((strike.Caster, strike.Targets));
                    }
                    if (formations is not null)
                    {
                        CommitFormations(formations);
                        formations = null;
                    }
                    if (encounter.DerivedEvents is { Count: > 0 })
                    {
                        List<CombatEvent>? xuejiEvents = null;
                        encounter.DrainDerivedEvents(ref xuejiEvents);
                        if (xuejiEvents is { Count: > 0 })
                            AppendCombatEvents(encounter, initiatorCombatSide, xuejiEvents, events,
                                trackedSideAHp, trackedSideBHp, trackedSideAMp, trackedSideBMp, trackedSideAShield, trackedSideBShield);
                    }
                    Systems.CombatActSystem.InterruptDeadUnits(encounter);
                    EmitResourceSyncIfChanged(encounter, initiatorCombatSide, events,
                        trackedSideAHp, trackedSideBHp, trackedSideAMp, trackedSideBMp, trackedSideAShield, trackedSideBShield);
                }

                // 4. 同步落账丹药/增益（仅对本波打击后仍存活的施放者生效，防止同刻暴毙者空耗丹药）。
                if (plannedPotions is { Count: > 0 })
                {
                    for (var p = 0; p < plannedPotions.Count; p++)
                    {
                        var potion = plannedPotions[p];
                        if (!potion.Caster.IsAlive) continue;
                        var actualManaCost = potion.ManaCost;
                        if (potion.Slot.Consumable.CurrentManaCostRatio > 0)
                        {
                            var fixedCost = potion.Slot.Consumable.ManaCostRatio > 0
                                ? DeterministicCombatEngine.ResolveConsumableManaCost(potion.Slot.Item, potion.Slot.Consumable.ManaCostRatio, potion.Caster.Stats)
                                : 0d;
                            if (fixedCost > 0 && potion.Caster.Manapoints < fixedCost - 1e-9) continue;
                            actualManaCost = fixedCost + Math.Max(0d, potion.Caster.Manapoints) * potion.Slot.Consumable.CurrentManaCostRatio;
                        }
                        else if (actualManaCost > 0 && potion.Caster.Manapoints < actualManaCost - 1e-9)
                        {
                            continue;
                        }
                        var itemId = potion.Slot.Item.Id.Value;
                        if (actualManaCost > 0)
                            CombatItemTags.PayTalisman(encounter, potion.Caster, null, 0, actualManaCost);
                        var (healed, mpRestored) = CombatItemTags.RestoreMedicine(encounter, potion.Caster, null,
                            potion.HpRestore, potion.MpRestore, syncDerivedOnHealing: false);
                        if (potion.ShieldGain > 0)
                            CombatItemTags.GrantShield(encounter, potion.Caster, potion.ShieldGain);
                        if (potion.CleanseAllDebuffs || potion.CleanseDebuffCount > 0)
                            potion.Caster.CleanseDebuffs(potion.CleanseDebuffCount, potion.CleanseAllDebuffs);
                        potion.Caster.SyncDerivedStacks();
                        if (healed > 0)
                            statsBook.RecordHealing(potion.Caster, autoRegen: false, healed, itemId);
                        encounter.ActionRecorder?.BeginAction(encounter.ElapsedSeconds, potion.Caster, DuelRecordActionKind.Item, itemId);
                        try
                        {
                            if (actualManaCost > 0) encounter.ActionRecorder?.RecordUpkeep(potion.Caster, actualManaCost, itemId);
                            if (healed > 0) encounter.ActionRecorder?.RecordHeal(potion.Caster, potion.Caster, DuelRecordEffectKind.Heal, healed, itemId);
                            if (mpRestored > 0) encounter.ActionRecorder?.RecordMana(potion.Caster, potion.Caster, DuelRecordEffectKind.ManaRestore, mpRestored, itemId);
                            if (potion.HpRestore > 1e-9)
                                CombatTraitReactions.AddShengjiZhanfangStacks(encounter, potion.Caster, potion.HpRestore);
                            if (potion.HasBuffs)
                            {
                                foreach (var buff in potion.BuffsEl.EnumerateArray())
                                {
                                    var buffId = buff.GetProperty("buffId").GetString()!;
                                    var duration = JsonRead.Number(buff, "durationSeconds");
                                    if (duration <= 0) continue;
                                    var effects = BuffEffectParser.ParseSustained(buff, potion.Caster.Stats.ConsumableEffectPoints);
                                    CombatBuffTags.Refresh(encounter, potion.Caster, new CombatBuffState(buffId,
                                        encounter.ElapsedSeconds + duration, 1, JsonRead.Text(buff, "name") ?? buffId,
                                        ResetOnWave: true, Effects: effects));
                                    encounter.ActionRecorder?.RecordBuff(potion.Caster, potion.Caster, buffId, 1);
                                }
                            }
                        }
                        finally
                        {
                            encounter.ActionRecorder?.EndAction();
                        }
                        var saved = CombatConsumables.Saved(encounter, potion.Caster, potion.Slot.SlotIndex, itemId);
                        if (!saved) potion.Runtime.Balances[itemId]--;
                        ApplySharedInstantCooldown(potion.Runtime, potion.Slot, encounter.ElapsedSeconds + potion.CooldownSeconds);
                        SyncTrackedUnit(potion.Caster, trackedSideAHp, trackedSideBHp, trackedSideAMp, trackedSideBMp, trackedSideAShield, trackedSideBShield);
                        var isInitiator = potion.Caster.Side == initiatorCombatSide;
                        events.Add(new DuelScriptEvent(
                            encounter.ElapsedSeconds,
                            isInitiator,
                            isInitiator,
                            0,
                            true,
                            false,
                            potion.Caster.Hitpoints,
                            itemId,
                            healed,
                            potion.Caster.Manapoints,
                            potion.Caster.Manapoints,
                            AttackerUnitIndex: potion.Caster.SideIndex,
                            TargetUnitIndex: potion.Caster.SideIndex,
                            AttackerShieldAfter: potion.Caster.Shield,
                            TargetShieldAfter: potion.Caster.Shield)
                        {
                            ConsumableSaved = saved,
                            ConsumableEffectPoints = potion.Caster.Stats.ConsumableEffectPoints,
                            ConsumableCooldownSeconds = CooldownOverride(potion.Slot, potion.CooldownSeconds),
                            ArenaKind = encounter.ArenaEffectiveDamage is null ? null : "item"
                        });
                        if (CombatConsumables.TriggersFormations(potion.Caster.Stats, potion.Slot.Item))
                            (formations ??= []).Add((potion.Caster, null));
                    }
                    if (formations is not null) CommitFormations(formations);
                }
            }
            finally
            {
                encounter.FlushAliveCountNotifications();
            }
            plannedStrikes = null;
            plannedPotions = null;

            CheckOutcome();
            if (encounter.Outcome != CombatOutcome.Running)
            {
                List<CombatEvent>? endEvents = null;
                CombatMomentTags.EndShields(encounter, ref endEvents);
                if (endEvents is { Count: > 0 })
                    AppendCombatEvents(encounter, initiatorCombatSide, endEvents, events,
                        trackedSideAHp, trackedSideBHp, trackedSideAMp, trackedSideBMp, trackedSideAShield, trackedSideBShield);
                EmitResourceSyncIfChanged(encounter, initiatorCombatSide, events,
                    trackedSideAHp, trackedSideBHp, trackedSideAMp, trackedSideBMp, trackedSideAShield, trackedSideBShield);
            }
        }

        /// <summary>同刻用符双方先完成同一类用品落账，再据同一战态引阵，避免先结算的一方压掉对方引动。</summary>
        private void CommitFormations(List<(CombatantState Caster, IReadOnlyList<CombatantState>? Targets)> formations)
        {
            List<CombatEvent>? frames = null;
            encounter.DrainDerivedEvents(ref frames);
            var wave = new SimultaneousCombatWave(frames?.Count ?? 0);
            encounter.ActiveWave = wave;
            try
            {
                foreach (var (caster, targets) in formations)
                {
                    wave.BeginActor();
                    CombatTriggerActiveFormationsSystem.TriggerActiveFormations(encounter, caster, targets, ref frames);
                }
            }
            finally { encounter.ActiveWave = null; }
            wave.Commit(encounter, ref frames);
            encounter.DrainDerivedEvents(ref frames);
            if (frames is { Count: > 0 })
                AppendCombatEvents(encounter, initiatorCombatSide, frames, events,
                    trackedSideAHp, trackedSideBHp, trackedSideAMp, trackedSideBMp, trackedSideAShield, trackedSideBShield);
            Systems.CombatActSystem.InterruptDeadUnits(encounter);
            EmitResourceSyncIfChanged(encounter, initiatorCombatSide, events,
                trackedSideAHp, trackedSideBHp, trackedSideAMp, trackedSideBMp, trackedSideAShield, trackedSideBShield);
        }

        private static bool HasAnyAliveTarget(IReadOnlyList<CombatantState> targets)
        {
            for (var i = 0; i < targets.Count; i++)
                if (targets[i].IsAlive) return true;
            return false;
        }

        // 配表原值无需逐帧重复写入；特质或回转改变时才冻结覆盖值。
        private static double? CooldownOverride(DuelSlotRuntime slot, double seconds)
            => seconds == slot.Consumable.CooldownSeconds ? null : seconds;

        private static void ApplySharedInstantCooldown(DuelConsumableRuntime runtime, DuelSlotRuntime triggeredSlot, double availableAt)
        {
            var triggeredItemId = triggeredSlot.Item.Id;
            var uniqueEffect = triggeredSlot.Consumable.UniqueEffect;
            for (var i = 0; i < runtime.InstantSlots.Count; i++)
            {
                var slot = runtime.InstantSlots[i];
                if (slot.Item.Id == triggeredItemId
                    || (uniqueEffect != ConsumableUniqueEffect.None && slot.Consumable.UniqueEffect == uniqueEffect))
                {
                    slot.AvailableAtSeconds = Math.Max(slot.AvailableAtSeconds, availableAt);
                }
            }
        }

        /// <summary>按双方存活状态刷新斗法胜负裁决。</summary>
        internal void CheckOutcome() => UpdateDuelOutcome(encounter);

        private void PlanSideSustained(CombatSide side)
        {
            var units = encounter.UnitsOf(side);
            var runtimes = side == CombatSide.SideA ? sideARuntimes : sideBRuntimes;
            var opponents = encounter.UnitsOf(CombatEncounterState.Opposite(side));
            for (var u = 0; u < runtimes.Length; u++)
            {
                var caster = units[u];
                var runtime = runtimes[u];
                if (!caster.IsAlive || caster.IsTimeFrozen || runtime is null) continue;
                var primaryOpponent = PickConsumableTarget(encounter, caster, opponents, runtime.StrikeUseCount);
                for (var i = 0; i < runtime.SustainedSlots.Count; i++)
                {
                    var slot = runtime.SustainedSlots[i];
                    if (slot.SustainedExpiresAtSeconds > encounter.ElapsedSeconds + 1e-9) continue;
                    var itemId = slot.Item.Id.Value;
                    if (runtime.Balances.GetValueOrDefault(itemId) < 1d) continue;
                    var triggers = ConsumableTriggerResolver.Resolve(itemId, slot.Consumable, runtime.Triggers);
                    if (triggers.Count > 0 && !SkillTriggerEvaluator.MatchesAll(triggers, caster,
                            primaryOpponent, units, opponents, encounter.ElapsedSeconds))
                        continue;
                    (plannedSustained ??= []).Add(new PlannedSustained(caster, runtime, slot));
                }
            }
        }

        private void PlanSideInstant(CombatSide side)
        {
            var units = encounter.UnitsOf(side);
            var runtimes = side == CombatSide.SideA ? sideARuntimes : sideBRuntimes;
            var opponents = encounter.UnitsOf(CombatEncounterState.Opposite(side));
            for (var u = 0; u < runtimes.Length; u++)
            {
                var caster = units[u];
                var runtime = runtimes[u];
                if (!caster.IsAlive || caster.IsTimeFrozen || runtime is null) continue;
                var opponent = PickConsumableTarget(encounter, caster, opponents, runtime.StrikeUseCount);
                for (var i = 0; i < runtime.InstantSlots.Count; i++)
                {
                    var slot = runtime.InstantSlots[i];
                    if (slot.AvailableAtSeconds > encounter.ElapsedSeconds + 1e-9) continue;
                    var itemId = slot.Item.Id.Value;
                    if (runtime.Balances.GetValueOrDefault(itemId) < 1d) continue;
                    var triggers = ConsumableTriggerResolver.Resolve(itemId, slot.Consumable, runtime.Triggers);
                    if (triggers.Count > 0 && !SkillTriggerEvaluator.MatchesAll(triggers, caster,
                            opponent, units, opponents, encounter.ElapsedSeconds))
                        continue;

                    var effectiveCooldown = DeterministicCombatEngine.ResolveConsumableCooldownSeconds(
                        slot.Item, slot.Consumable, caster.Stats.Traits, caster.Stats.TraitLevels, caster.Stats.ConsumableCooldownReductionPoints);

                    if (slot.Consumable.Strike is { } strike)
                    {
                        var manaCost = DeterministicCombatEngine.ResolveConsumableManaCost(
                            slot.Item, strike.ManaCostRatio, caster.Stats);
                        if (caster.Manapoints < manaCost - 1e-9) continue;
                        var hpCost = DeterministicCombatEngine.ResolveConsumableHitpointCost(strike.HitpointCostRatio, caster.Hitpoints);
                        if (caster.Hitpoints < hpCost - 1e-9) continue;
                        var isAoE = string.Equals(strike.TargetType, "allEnemies", StringComparison.Ordinal);
                        List<CombatantState> targets;
                        if (isAoE)
                        {
                            targets = new List<CombatantState>(opponents.Count);
                            for (var o = 0; o < opponents.Count; o++)
                                if (opponents[o].IsAlive) targets.Add(opponents[o]);
                            if (targets.Count == 0) continue;
                        }
                        else
                        {
                            if (opponent is null || !opponent.IsAlive) continue;
                            targets = [opponent];
                        }
                        var hasDirectDamage = strike.ManaDamageRatio > 0 || strike.HitpointDamageRatio > 0
                            || strike.SpellAttackRatio > 0 || strike.PhysicalAttackRatio > 0 || strike.FlatDamage > 0;
                        var strikeElement = FabaoCombat.ResolveElement(caster, strike.Element);
                        (plannedStrikes ??= []).Add(new PlannedStrike(
                            caster, targets, runtime, slot, manaCost, hpCost, effectiveCooldown,
                            strike.DamageKind, strikeElement, hasDirectDamage,
                            strike.OnHitBuff));
                        break;
                    }

                    var fixedManaCost = slot.Consumable.ManaCostRatio > 0
                        ? DeterministicCombatEngine.ResolveConsumableManaCost(slot.Item, slot.Consumable.ManaCostRatio, caster.Stats)
                        : 0d;
                    if (fixedManaCost > 0 && caster.Manapoints < fixedManaCost - 1e-9) continue;
                    var currentManaCost = slot.Consumable.CurrentManaCostRatio > 0
                        ? Math.Max(0d, caster.Manapoints) * slot.Consumable.CurrentManaCostRatio
                        : 0d;
                    var selfManaCost = fixedManaCost + currentManaCost;
                    var flatHpRestore = JsonRead.Number(slot.RawConsumable, "hitpointRestore");
                    var hpRegenRatio = JsonRead.Number(slot.RawConsumable, "hitpointRestoreRegenRatio");
                    var mpRestore = JsonRead.Number(slot.RawConsumable, "manapointRestore");
                    var shieldMaxHpRatio = JsonRead.Number(slot.RawConsumable, "shieldMaxHpRatio");
                    var hasCleanse = slot.Consumable.CleanseAllDebuffs || slot.Consumable.CleanseDebuffCount > 0;
                    var hasBuffs = slot.RawConsumable.TryGetProperty("buffs", out var buffsEl)
                        && buffsEl.ValueKind == JsonValueKind.Array;
                    if (!hasBuffs && flatHpRestore == 0 && hpRegenRatio == 0 && mpRestore == 0 && shieldMaxHpRatio == 0 && !hasCleanse) continue;
                    var multiplier = CombatConsumables.Multiplier(caster.Stats.ConsumableEffectPoints);
                    mpRestore *= multiplier;
                    var hpRestore = DeterministicCombatEngine.ResolveConsumableHitpointRestore(
                        flatHpRestore, hpRegenRatio, caster) * multiplier;
                    var shieldGain = shieldMaxHpRatio > 0 ? caster.Stats.MaxHitpoints * shieldMaxHpRatio * multiplier : 0;
                    (plannedPotions ??= []).Add(new PlannedPotion(caster, runtime, slot, selfManaCost, effectiveCooldown, hpRestore, mpRestore, shieldGain, slot.Consumable.CleanseDebuffCount, slot.Consumable.CleanseAllDebuffs, hasBuffs, buffsEl));
                    break;
                }
            }
        }
    }
}

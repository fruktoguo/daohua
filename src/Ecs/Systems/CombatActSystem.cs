using System.Text.Json;
using DaoHua.Ecs.Combat;
using DaoHua.Ecs.Components;
using Domain.Combat;
using Domain.Common;
using Domain.GameData;
using YuoCore.Ecs;
using static DaoHua.Ecs.DeterministicCombatEngine;

namespace DaoHua.Ecs.Systems;

/// <summary>
/// 玩家与怪物出手 System 共用的规则基类：承载技能起手决策、技能施放结算、普攻落账与命中触发器派发。
/// 双方阵营只通过派发上下文选择各自的友敌集合与确定性随机侧位，全仓共享唯一 ECS 结算管线。
/// </summary>
public abstract class CombatActSystem : YuoSystem<CombatEncounterComponent>
{
    /// <summary>技能随机侧位与普攻隔离，偏移保持既有确定性流。</summary>
    private const ulong SkillSideOffset = 0x1000;
    /// <summary>非本机盟友随机侧位基底：成员下标 ≥1 的盟友用 0x400+下标，与敌侧位（1..8）和技能偏移域隔离。</summary>
    private const ulong AllySideBase = 0x400;
    /// <summary>对称双阵营甲侧随机侧位基底（与 PVE 侧位空间隔离，双侧对称分配）。</summary>
    private const ulong SymmetricSideAOffset = 0x2000;
    /// <summary>对称双阵营乙侧随机侧位基底。</summary>
    private const ulong SymmetricSideBOffset = 0x3000;
    /// <summary>对称双阵营统一的出手目标抽取通道（双侧共用同一通道号）。</summary>
    internal const ulong SymmetricResolveTargetChannel = 18;
    /// <summary>对称双阵营统一的决策目标抽取通道（双侧共用同一通道号）。</summary>
    internal const ulong SymmetricDecideTargetChannel = 19;
    /// <summary>全场随机技能（<c>randomAllUnits</c>）的目标抽取通道，与 16/17+/20+ 技能选敌通道及 64 起的触发器通道隔离。</summary>
    private const ulong RandomAllUnitsTargetChannel = 40;
    private const ulong WanjianTargetChannel = 41;

    /// <summary>
    /// 盟友随机侧位：成员 0 沿用单人位 0（单人路径位级不变），其余成员高位偏移，
    /// 只依赖共享剧本成员下标——与成员所在分片/在线状态无关，各端重放逐位一致。
    /// </summary>
    internal static ulong AllySide(int memberIndex) => memberIndex == 0 ? 0UL : AllySideBase + (ulong)memberIndex;

    /// <summary>
    /// 对称双阵营随机侧位：由遭遇种子奇偶决定甲/乙两翼对 0x2000/0x3000 标签的映射归属，
    /// 配合外层规范化归序同时消除「发起方偏向」与「UUID 字典序偏向」。
    /// </summary>
    internal static ulong SymmetricUnitSide(long seed, CombatSide side, int sideIndex)
    {
        var flip = (seed & 1L) != 0;
        var useB = (side == CombatSide.SideB) ^ flip;
        return (useB ? SymmetricSideBOffset : SymmetricSideAOffset) + (ulong)sideIndex;
    }

    /// <summary>单名单位下一动作的只读决策方案（用于单体即时提交与对称双侧两阶段并行提交）。</summary>
    internal readonly record struct ActionDecisionPlan(
        CombatantState Unit,
        int SkillIndex,
        double ManaCost,
        double HpCost,
        double NextAttackAtSeconds,
        double DurationSeconds,
        double CooldownUntil,
        bool ChannelStart = false);

    /// <summary>
    /// 开战即决策各单位的首次出手动作：先结算第 0 秒入场特质，再为尚未处于吟唱中的存活单位安排首次动作。
    /// 若遭遇尚未挂接外部 ECS 宿主，自动在隔离 ECS 宿主内完成入场反应与起手技能 Tag 派发。
    /// </summary>
    internal static void DecideInitialActions(CombatEncounterState encounter)
    {
        if (encounter.TriggerSink is null)
        {
            if (encounter.HasAnyAttachedEntity)
                throw new InvalidOperationException("已挂接战斗缺少开战初始化派发宿主。");
            CombatEventAdvanceSystem.RunInIsolatedHost(encounter, _ => DecideInitialActionsCore(encounter));
            return;
        }
        DecideInitialActionsCore(encounter);
    }

    private static void DecideInitialActionsCore(CombatEncounterState encounter)
    {
        CombatTraitReactions.ApplyBattleStartReactions(encounter);
        DecideInitialActionsAfterReactions(encounter);
    }

    /// <summary>按既有阵营与侧位序执行首次动作决策；PvE 实体入口在入场特质 Tag 完成后调用。</summary>
    internal static void DecideInitialActionsAfterReactions(CombatEncounterState encounter)
    {
        if (encounter.IsSymmetric)
        {
            var pending = new List<CombatantState>(encounter.SideA.Count + encounter.SideB.Count);
            for (var i = 0; i < encounter.SideA.Count; i++)
                if (encounter.SideA[i].IsAlive && encounter.SideA[i].PendingSkillIndex < 0)
                    pending.Add(encounter.SideA[i]);
            for (var i = 0; i < encounter.SideB.Count; i++)
                if (encounter.SideB[i].IsAlive && encounter.SideB[i].PendingSkillIndex < 0)
                    pending.Add(encounter.SideB[i]);
            if (pending.Count > 0)
                DecideNextActionsSimultaneously(encounter, pending);
            return;
        }
        // 复活起身重蓄势也走本入口：已阵亡单位不再排动作，尸体不得携带吟唱标记或预扣灵力。
        // 敌方起手目标同样在玩家方友军威胁轮盘上抽取（决策通道 19）：单盟友提前返回零掷点。
        for (var i = 0; i < encounter.Enemies.Count; i++)
            if (encounter.Enemies[i].IsAlive && encounter.Enemies[i].PendingSkillIndex < 0)
                DecideNextAction(encounter, encounter.Enemies[i], encounter.Enemies, encounter.PlayerAllies,
                    SelectTarget(encounter.PlayerAllies, encounter.Seed, (ulong)(1 + i), encounter.Enemies[i].AttackCount, 19));
        // 盟友按成员序逐个决策：目标抽样沿用计数 0/通道 3 口径，成员 0 与单人逐位一致。
        for (var i = 0; i < encounter.PlayerAllies.Count; i++)
            if (encounter.PlayerAllies[i].IsAlive && encounter.PlayerAllies[i].PendingSkillIndex < 0)
                DecideNextAction(encounter, encounter.PlayerAllies[i], encounter.PlayerAllies, encounter.Enemies,
                    SelectEnemyTarget(encounter, AllySide(i), 0, 3));
    }

    /// <summary>对称模式单名到点单位的直接出手与下轮决策（零同刻争用，无需开波次缓冲）。</summary>
    internal static void ResolveSymmetricSingle(CombatEncounterState encounter, CombatantState unit,
        ref List<CombatEvent>? events)
    {
        var allies = encounter.AlliesOf(unit);
        var opponents = encounter.OpponentsOf(unit);
        var side = SymmetricUnitSide(encounter.Seed, unit.Side, unit.SideIndex);
        var target = SelectTarget(opponents, encounter.Seed, side, unit.AttackCount, SymmetricResolveTargetChannel);
        ResolvePending(encounter, unit, allies, opponents, target, side, ref events);
        InterruptDeadUnits(encounter);
        if (unit.IsAlive)
        {
            DecideNextAction(encounter, unit, allies, opponents,
                SelectTarget(opponents, encounter.Seed, side, unit.AttackCount, SymmetricDecideTargetChannel));
        }
    }

    /// <summary>
    /// 对称模式同刻多单位同时出手波次：基于波初快照结算全部到点单位的攻防/吸血/反伤/阵盘/特质/Buff，
    /// 波末统一落账并刷新存活人数特质，最后对本波所有仍存活单位两阶段并行决策下一次出手。
    /// </summary>
    internal static void ResolveSymmetricWave(CombatEncounterState encounter, IReadOnlyList<CombatantState> dueUnits,
        ref List<CombatEvent>? events)
    {
        var startEventIndex = events?.Count ?? 0;
        var wave = new SimultaneousCombatWave(startEventIndex);
        // 同刻到期单位在进入遍历前统一提取并清空 PendingSkillIndex：
        // 既令停普攻按 waveCasting 读到波初待施放槽，也防止同刻完成吟唱的「天罡断岳」因遍历顺序差异残留 1 层吟唱受袭增益。
        var pendingSkills = new int[dueUnits.Count];
        Dictionary<CombatantState, int>? waveCasting = null;
        for (var i = 0; i < dueUnits.Count; i++)
        {
            var unit = dueUnits[i];
            var pending = unit.PendingSkillIndex;
            pendingSkills[i] = pending;
            if (pending >= 0)
                (waveCasting ??= new()).Add(unit, pending);
            unit.PendingSkillIndex = -1;
        }
        encounter.ActiveWave = wave;
        encounter.DeferAliveCountNotifications = true;
        try
        {
            for (var i = 0; i < dueUnits.Count; i++)
            {
                var unit = dueUnits[i];
                wave.BeginActor();
                var allies = encounter.AlliesOf(unit);
                var opponents = encounter.OpponentsOf(unit);
                var side = SymmetricUnitSide(encounter.Seed, unit.Side, unit.SideIndex);
                var target = SelectTarget(opponents, encounter.Seed, side, unit.AttackCount, SymmetricResolveTargetChannel,
                    encounter: encounter);
                ResolvePending(encounter, unit, allies, opponents, target, side, ref events, waveCasting, pendingSkills[i]);
            }
        }
        finally
        {
            encounter.ActiveWave = null;
        }
        wave.Commit(encounter, ref events);
        encounter.FlushAliveCountNotifications();
        InterruptDeadUnits(encounter);
        DecideNextActionsSimultaneously(encounter, dueUnits);
    }

    /// <summary>判断单位是否仍挂有待施放吟唱槽位或未耗尽的引导状态。</summary>
    internal static bool HasPendingCastOrChannel(CombatantState unit)
    {
        if (unit.PendingSkillIndex >= 0) return true;
        if (unit.Buffs.Count == 0 || unit.Skills.Count == 0) return false;
        for (var i = 0; i < unit.Skills.Count; i++)
        {
            if (CombatBuffSpec.ReadChannel(unit.Skills[i].Ability) is { } channel
                && unit.BuffStacks(channel.BuffId) > 0)
                return true;
        }
        return false;
    }

    /// <summary>对全场新阵亡且仍有待施放吟唱或残留引导状态的单位统一执行中断结算（总纲 §7.8.4）。</summary>
    internal static void InterruptDeadUnits(CombatEncounterState encounter)
    {
        var firstSide = encounter.IsSymmetric ? encounter.SideA : encounter.PlayerAllies;
        var secondSide = encounter.IsSymmetric ? encounter.SideB : encounter.Enemies;
        for (var i = 0; i < firstSide.Count; i++)
            if (!firstSide[i].IsAlive && HasPendingCastOrChannel(firstSide[i]))
                InterruptCast(firstSide[i]);
        for (var i = 0; i < secondSide.Count; i++)
            if (!secondSide[i].IsAlive && HasPendingCastOrChannel(secondSide[i]))
                InterruptCast(secondSide[i]);
    }

    /// <summary>我方全灭瞬间作废全场未完成吟唱（先全体盟友后敌人），退还起手预扣资源并清零该槽冷却。</summary>
    internal static void InterruptCasts(CombatEncounterState encounter)
    {
        for (var i = 0; i < encounter.PlayerAllies.Count; i++) InterruptCast(encounter.PlayerAllies[i]);
        for (var i = 0; i < encounter.Enemies.Count; i++) InterruptCast(encounter.Enemies[i]);
    }

    /// <summary>
    /// 作废单个单位未完成的吟唱：退还起手预扣的灵力与气血代价，且该技能槽不进入冷却。
    /// 引导技能（总纲 §7.8.4）同时移除引导状态；已结算至少 1 跳时不退还、冷却照常。
    /// </summary>
    internal static void InterruptCast(CombatantState unit)
    {
        CombatEquipmentReactions.MarkGuichao(unit, 0);
        var pending = unit.PendingSkillIndex;
        unit.PendingSkillIndex = -1;
        if (pending >= 0) unit.PendingActionDurationSeconds = 0;
        var channelStarted = false;
        for (var i = 0; i < unit.Skills.Count; i++)
        {
            if (CombatBuffSpec.ReadChannel(unit.Skills[i].Ability) is not { } channel) continue;
            var remaining = unit.BuffStacks(channel.BuffId);
            if (remaining <= 0) continue;
            if (i == pending && remaining < channel.Ticks) channelStarted = true;
            unit.RemoveBuffsWhere(buff => buff.BuffId == channel.BuffId);
        }
        if (pending < 0 || pending >= unit.Skills.Count || channelStarted) return;
        var ability = unit.Skills[pending].Ability;
        var refund = AbilityText(ability, "id") == "ability.tunri" ? unit.TunriMana : AbilityNumber(ability, "manaCost");
        unit.Manapoints = Math.Min(unit.Stats.MaxManapoints, unit.Manapoints + refund);
        unit.TunriMana = 0;
        var hpCostRatio = AbilityNumber(ability, "hpCostMaxHpRatio");
        if (hpCostRatio > 0 && unit.IsAlive)
        {
            unit.Hitpoints = Math.Min(unit.Stats.MaxHitpoints, unit.Hitpoints + unit.Stats.MaxHitpoints * hpCostRatio);
            unit.SyncDerivedStacks();
        }
        if (unit.SkillCooldownUntil is { } cooldowns && pending < cooldowns.Length)
            cooldowns[pending] = 0;
    }

    /// <summary>对称两阶段动作决策：先基于同一冻结状态并行求值全部存活单位的下一动作，再统一落账预扣灵力与冷却。</summary>
    internal static void DecideNextActionsSimultaneously(CombatEncounterState encounter, IReadOnlyList<CombatantState> units)
    {
        var plans = new List<ActionDecisionPlan>(units.Count);
        for (var i = 0; i < units.Count; i++)
        {
            var unit = units[i];
            if (!unit.IsAlive) continue;
            if (FabaoCombat.ActionPaused(unit))
            {
                FabaoCombat.RequireDecision(encounter, unit);
                continue;
            }
            var allies = encounter.AlliesOf(unit);
            var opponents = encounter.OpponentsOf(unit);
            var side = SymmetricUnitSide(encounter.Seed, unit.Side, unit.SideIndex);
            var target = SelectTarget(opponents, encounter.Seed, side, unit.AttackCount, SymmetricDecideTargetChannel);
            plans.Add(PlanNextAction(encounter, unit, allies, opponents, target));
        }
        for (var i = 0; i < plans.Count; i++)
            CommitActionPlan(encounter, plans[i]);
    }

    /// <summary>
    /// 结算出手边界上已决定的动作：吟唱中的技能在此刻结算（目标在结算时按威胁重新抽取），
    /// 否则按实际目标的读条决定停手或结算普通攻击。技能走独立随机流，与普攻流隔离。
    /// </summary>
    internal static void ResolvePending(CombatEncounterState encounter, CombatantState unit,
        IReadOnlyList<CombatantState> allies, IReadOnlyList<CombatantState> opponents,
        CombatantState? target, ulong side, ref List<CombatEvent>? events,
        IReadOnlyDictionary<CombatantState, int>? waveCasting = null,
        int? preclearedPendingSkillIndex = null)
    {
        var pending = preclearedPendingSkillIndex ?? unit.PendingSkillIndex;
        if (IsNursing(encounter) && (pending < 0 || !IsSupport(unit.Skills[pending].Ability)))
        {
            CombatEquipmentReactions.MarkGuichao(unit, 0);
            unit.PendingSkillIndex = -1;
            return;
        }
        unit.PendingSkillIndex = -1;
        var firstEvent = events?.Count ?? 0;
        if (pending >= 0 && pending < unit.Skills.Count)
        {
            var slot = unit.Skills[pending];
            var abilityId = AbilityText(slot.Ability, "id") ?? string.Empty;
            // 常规功法全额预扣且引导续跳不再扣款；吞日按起手余额实付，打击时会清空该值。
            var tunriMana = unit.TunriMana;
            var hasYixing = unit.BuffStacks(CombatTraitRules.YixingBuffId) > 0;
            var morphOverride = hasYixing ? AbilityText(slot.Ability, "yixingMorphName") : null;
            encounter.ActionRecorder?.BeginAction(encounter.ElapsedSeconds, unit, DuelRecordActionKind.Skill, abilityId, morphOverride);
            try
            {
                CastSkill(encounter, unit, allies, opponents, target, slot, pending, side + SkillSideOffset, ref events);
                MarkDuelAction(events);
            }
            finally
            {
                encounter.ActionRecorder?.EndAction();
            }
            // 引导技能每跳扣 1 层引导状态；仅最后一跳视为「术法完成」。
            // 对称同刻波次内先基于波初层数判定是否末跳，再经 ConsumeOne 延迟至波末扣层，防止同拍受击丢失引导期状态。
            var castCompleted = true;
            if (CombatBuffSpec.ReadChannel(slot.Ability) is { } channel)
            {
                var remaining = unit.BuffStacks(channel.BuffId);
                if (remaining > 0)
                {
                    castCompleted = remaining <= 1 + 1e-12;
                    CombatBuffTags.ConsumeOne(encounter, unit, channel.BuffId);
                }
            }
            unit.SkillCastCount += 1;
            if (castCompleted && (unit.Stats.EquipmentPassives & EquipmentPassives.Guichao) != 0
                && unit.BuffStacks(CombatEquipmentRules.GuichaoId) > 0)
            {
                var paid = abilityId == "ability.tunri" ? tunriMana : AbilityNumber(slot.Ability, "manaCost");
                // 三个成功分支都产生主事件（包括未命中和零治疗）；无目标取消不产生。
                if (events is null || events.Count == firstEvent) CombatEquipmentReactions.MarkGuichao(unit, 0);
                else if (encounter.ActiveWave is SimultaneousCombatWave wave) wave.RecordGuichao(unit, paid);
                else
                {
                    CombatEquipmentReactions.CompleteGuichao(unit, paid, encounter.ElapsedSeconds);
                    var tail = events[^1];
                    events[^1] = tail with
                    {
                        AttackerManapointsAfter = tail.AttackerId == unit.Id ? unit.Manapoints : tail.AttackerManapointsAfter,
                        TargetManapointsAfter = tail.TargetId == unit.Id ? unit.Manapoints : tail.TargetManapointsAfter
                    };
                }
            }
            CombatPostActionTags.CantianJueyiCompleted(encounter, unit, opponents, ref events);
            if (castCompleted && AbilityText(slot.Ability, "category") == "spell")
                CombatBuffTags.StackXuanshu(encounter, unit);
            return;
        }
        if (target is not null && !CombatTraitRules.ContainsTrait(unit.Stats.Traits, CombatTraitRules.CangfengTraitId))
        {
            if (unit.Skills.Count > 0
                && (unit.BasicAttackHoldAbilityIds ??= SkillTriggerEvaluator.ResolveBasicAttackHolds(unit.Skills)) is { Length: > 0 } holds
                && SkillTriggerEvaluator.ReadPendingCastingAbilityId(target.Skills,
                    waveCasting?.GetValueOrDefault(target, target.PendingSkillIndex) ?? target.PendingSkillIndex) is { } casting
                && Array.IndexOf(holds, casting) >= 0)
            {
                // 这拍无攻击或受击结算，但消耗抽样序号；下一拍不能卡在同一个受保护目标。
                unit.AttackCount += 1;
                return;
            }
            var dealtBasicDamage = false;
            encounter.ActionRecorder?.BeginAction(encounter.ElapsedSeconds, unit, DuelRecordActionKind.BasicAttack);
            try
            {
                ResolveAttack(encounter, unit, target, side, encounter.ElapsedSeconds, ref events,
                    dealtDirectDamage: out dealtBasicDamage, postFinalDamageMultiplier: CombatBuildTraits.ChantDamageMultiplier(unit));
                MarkDuelAction(events);
                NotifyUnitAttacked(encounter, unit, target, encounter.ElapsedSeconds);
            }
            finally
            {
                encounter.ActionRecorder?.EndAction();
            }
            if (dealtBasicDamage)
            {
                ConsumeJianyiAfterDirectDamage(encounter, unit);
                // 千刃道途天劫磨炼：玩家每次普攻命中劫云叠 1 层「碎云」（每层受普攻伤害 +2%，上限 50）。
                if (encounter.TribulationTrial is { ApplySuiyunOnBasicAttack: true }
                    && unit.Side == CombatSide.SideA && target.Side == CombatSide.SideB && target.IsAlive)
                {
                    var cur = target.BuffStacks(CombatDebuffRules.SuiyunBuffId);
                    var next = Math.Min(CombatDebuffRules.MaxStacksFor(CombatDebuffRules.SuiyunBuffId), cur + 1.0);
                    target.SetBuff(new CombatBuffState(
                        CombatDebuffRules.SuiyunBuffId,
                        CombatTraitRules.BattleLifetimeSeconds,
                        next,
                        "碎云",
                        ResetOnWave: true,
                        Effects: [new BuffEffect(BuffEffectChannel.BasicAttackDamageTakenBonusPoints, 2.0)]));
                }
            }
            CombatPostActionTags.CantianJueyiCompleted(encounter, unit, opponents, ref events);
        }

        void MarkDuelAction(List<CombatEvent>? settled)
        {
            if (encounter.IsSymmetric && settled is not null && settled.Count > firstEvent)
                settled[firstEvent].ActionDurationSeconds = unit.PendingActionDurationSeconds;
        }
    }

    /// <summary>
    /// 出手决策：按槽位顺序挑选首个可用技能进入吟唱——触发条件（统一求值器）、冷却就绪与
    /// 灵力/气血消耗在起手时判定并预扣；吟唱占用整条动作时间线，时长 = castMilliseconds ÷(1+行动速度点数/100)，
    /// 冷却自吟唱完成时刻起算。无可用技能时下一次出手回落为普通攻击（携带「藏锋」则收剑待机）。
    /// </summary>
    internal static void DecideNextAction(CombatEncounterState encounter, CombatantState unit,
        IReadOnlyList<CombatantState> allies, IReadOnlyList<CombatantState> opponents, CombatantState? target)
    {
        if (FabaoCombat.ActionPaused(unit))
            FabaoCombat.RequireDecision(encounter, unit);
        else
            CommitActionPlan(encounter, PlanNextAction(encounter, unit, allies, opponents, target));
    }

    /// <summary>只读求值单位的下一次动作方案（不修改灵力/冷却/待施放槽，供单单位与对称两阶段决策共用）。</summary>
    private static bool IsNursing(CombatEncounterState encounter) => encounter.PoJing is { Stage: not PoJingTrial.XinMo }
        && (encounter.PoJing.Stage == PoJingTrial.JieYing || !encounter.Enemies[0].IsAlive);

    private static bool IsSupport(JsonElement ability)
        => AbilityText(ability, "targetType") is "self" or "lowestHitpointsAlly" or "allAllies" || CombatBuffSpec.IsDirectHeal(ability);

    private static ActionDecisionPlan PlanNextAction(CombatEncounterState encounter, CombatantState unit,
        IReadOnlyList<CombatantState> allies, IReadOnlyList<CombatantState> opponents, CombatantState? target)
    {
        var skills = unit.Skills;
        // 引导中（引导状态仍有剩余跳数）不再评估任何技能或普攻，直接续排下一跳（总纲 §7.8.4）。
        if (unit.Side == CombatSide.SideB && encounter.PoJing is { Stage: not PoJingTrial.XinMo })
            return new ActionDecisionPlan(unit, -1, 0, 0, 1000, 1000, 0);
        if (skills.Count > 0 && unit.Buffs.Count > 0 && TryPlanChannelContinuation(encounter, unit, out var channelPlan)
            && (!IsNursing(encounter) || IsSupport(skills[channelPlan.SkillIndex].Ability)))
            return channelPlan;
        // 通用怪物血线转阶段与 0 冷却序列轮转（总纲 §7.9.5.4，如金丹九重劫云；普通单位 SkillPhases 恒为 null 零开销）。
        if (skills.Count > 0 && unit.SkillPhases is { Count: > 0 } phases)
        {
            var hpRatio = unit.Stats.MaxHitpoints > 0 ? unit.Hitpoints / unit.Stats.MaxHitpoints : 0d;
            var matchedIndex = 0;
            var bestMaxRatio = double.PositiveInfinity;
            for (var p = 0; p < phases.Count; p++)
            {
                if (hpRatio <= phases[p].MaxHpRatio + 1e-9 && phases[p].MaxHpRatio < bestMaxRatio)
                {
                    bestMaxRatio = phases[p].MaxHpRatio;
                    matchedIndex = p;
                }
            }
            var phase = phases[matchedIndex];
            var cursor = unit.PhaseIndex == matchedIndex ? unit.PhaseRotationCursor : 0;
            var skillIdx = phase.SkillIndices[cursor % phase.SkillIndices.Count];
            unit.SetPhaseState(matchedIndex, cursor + 1, phase.BonusActionSpeedPoints);
            var phaseSlot = skills[skillIdx];
            var phaseCdMs = AbilityNumber(phaseSlot.Ability, "cooldownMilliseconds");
            var phaseCastSeconds = Math.Max(1e-9, CombatBuildTraits.CastSeconds(unit, phaseSlot.Ability, phaseCdMs));
            var phaseNextAt = encounter.ElapsedSeconds + phaseCastSeconds;
            var phaseChannel = CombatBuffSpec.ReadChannel(phaseSlot.Ability);
            var phaseCastEndAt = phaseChannel is { } pSpec ? encounter.ElapsedSeconds + phaseCastSeconds * pSpec.Ticks : phaseNextAt;
            var phaseCdMult = PercentValue.Multiplier(CombatBuildTraits.CooldownPoints(unit, phaseCdMs), PercentCurveMode.NonLinear);
            var phaseCdUntil = phaseCastEndAt + phaseCdMs / 1000d * phaseCdMult;
            return new ActionDecisionPlan(unit, skillIdx, 0, 0, phaseNextAt, phaseCastSeconds, phaseCdUntil, phaseChannel is not null);
        }
        if (skills.Count > 0)
        {
            var cooldowns = unit.SkillCooldownUntil ??= new double[skills.Count];
            // 订阅底座（TASK-20261112-15）：技能与消耗品共用「条件→依赖→唤醒」实现——
            // 每槽条件折算订阅掩码，边界事实增量由钩子折叠进逐槽待判定位；未翻转的槽位
            // 直接复用上次判定（求值纯读无随机副作用，复用结果与重评逐位一致）。
            var selfInEnemies = unit.Side == CombatSide.SideB;
            var masks = unit.SkillWakeMasks ??= BuildSkillWakeMasks(skills, selfInEnemies);
            var pending = unit.SkillWakePending ??= BuildFullPending(skills.Count);
            var verdicts = unit.SkillTriggerVerdicts ??= new bool?[skills.Count];
            var verdictTargets = unit.SkillVerdictTargets ??= new CombatantState?[skills.Count];
            // 判定缓存仅在事实追踪接入时有效；藏锋静默整秒重检与同边界剑意叠层同拍，跳过缓存直取实时层数。
            var tracking = encounter.WakeTracking
                && !CombatTraitRules.ContainsTrait(unit.Stats.Traits, CombatTraitRules.CangfengTraitId);
            var conversionActive = unit.Buffs.Count > 0 && AttackConversionRules.IsActive(unit);
            for (var i = 0; i < skills.Count; i++)
            {
                var slot = skills[i];
                if (cooldowns[i] > encounter.ElapsedSeconds + 1e-12) continue;
                if (IsNursing(encounter) && !IsSupport(slot.Ability)) continue;
                if (conversionActive && AttackConversionRules.Read(slot.Ability).HasValue) continue;
                // 施放条件仍保留三态；双极状态锁不会被手动条件绕过。
                if (slot.Triggers is { Count: > 0 } triggers)
                {
                    if (verdicts[i] is bool cached && tracking
                        && !masks[i].RequiresLiveSkillCheck
                        && ReferenceEquals(verdictTargets[i], target)
                        && !masks[i].Intersects(pending[i]))
                    {
                        // 订阅事实未翻转且目标引用不变：判定结果与上次逐位一致，直接复用。
                        if (!cached) continue;
                    }
                    else
                    {
                        RuntimeInstrumentation.Count("skill.trigger_evals");
                        var matched = SkillTriggerEvaluator.MatchesAll(triggers, unit, target, allies,
                            opponents, encounter.ElapsedSeconds);
                        verdicts[i] = matched;
                        verdictTargets[i] = target;
                        pending[i] = SlotWakeMask.None;
                        if (!matched) continue;
                    }
                }
                var manaCost = AbilityNumber(slot.Ability, "manaCost");
                if (AbilityText(slot.Ability, "id") == "ability.tunri")
                {
                    manaCost = unit.Manapoints * 0.30;
                    if (manaCost <= 0) continue;
                }
                if (unit.Manapoints < manaCost) continue;
                var hpCostRatio = AbilityNumber(slot.Ability, "hpCostMaxHpRatio");
                var hpCost = hpCostRatio > 0 ? unit.Stats.MaxHitpoints * hpCostRatio : 0;
                if (hpCost > 0 && unit.Hitpoints <= hpCost + 1e-9) continue;
                // 吟唱时长 = 配表 ÷ 行动速度除数（NonLinear 点数，境界成长已注入本通道）。
                var cdMs = AbilityNumber(slot.Ability, "cooldownMilliseconds");
                var castSeconds = Math.Max(1e-9, CombatBuildTraits.CastSeconds(unit, slot.Ability, cdMs));
                var nextAttackAt = encounter.ElapsedSeconds + castSeconds;
                // 冷却自吟唱完成起算：配表 ÷ 冷却缩减除数（NonLinear 点数，境界成长已注入本通道）；
                // 引导技能以「单跳间隔 × 总跳数」的预计引导结束时刻起算。
                var channel = CombatBuffSpec.ReadChannel(slot.Ability);
                var castEndAt = channel is { } spec ? encounter.ElapsedSeconds + castSeconds * spec.Ticks : nextAttackAt;
                var cdMult = PercentValue.Multiplier(CombatBuildTraits.CooldownPoints(unit, cdMs), PercentCurveMode.NonLinear);
                var cdUntil = castEndAt + cdMs / 1000d * cdMult;
                return new ActionDecisionPlan(unit, i, manaCost, hpCost, nextAttackAt, castSeconds, cdUntil, channel is not null);
            }
        }
        // 携带「藏锋」的单位不再进行普通攻击，推进至下一整秒或最近技能冷却就绪时刻重评。
        if (IsNursing(encounter) || CombatTraitRules.ContainsTrait(unit.Stats.Traits, CombatTraitRules.CangfengTraitId))
        {
            var idleNextAt = Math.Floor(encounter.ElapsedSeconds + 1e-9) + 1.0;
            if (unit.SkillCooldownUntil is { } cds)
            {
                for (var i = 0; i < cds.Length && i < skills.Count; i++)
                    if (cds[i] > encounter.ElapsedSeconds + 1e-9 && cds[i] < idleNextAt)
                        idleNextAt = cds[i];
            }
            idleNextAt = Math.Max(encounter.ElapsedSeconds + 1e-6, idleNextAt);
            return new ActionDecisionPlan(unit, -1, 0, 0, idleNextAt, idleNextAt - encounter.ElapsedSeconds, 0);
        }
        // 普攻读条双重除数：攻击速度（面板+战内 Buff 合并）× 行动速度（NonLinear 点数）。
        var attackSeconds = Math.Max(1e-9, CombatBuildTraits.BasicAttackSeconds(unit));
        return new ActionDecisionPlan(unit, -1, 0, 0, encounter.ElapsedSeconds + attackSeconds, attackSeconds, 0);
    }

    /// <summary>
    /// 引导续跳规划：单位持有某引导技能的引导状态且仍有剩余跳数时，按实时行动速度排定下一跳；
    /// 不重复扣蓝、不改写起手时已记录的冷却。
    /// </summary>
    private static bool TryPlanChannelContinuation(CombatEncounterState encounter, CombatantState unit, out ActionDecisionPlan plan)
    {
        var skills = unit.Skills;
        for (var i = 0; i < skills.Count; i++)
        {
            if (CombatBuffSpec.ReadChannel(skills[i].Ability) is not { } channel || unit.BuffStacks(channel.BuffId) <= 0) continue;
            var cooldowns = unit.SkillCooldownUntil ??= new double[skills.Count];
            var ability = skills[i].Ability;
            var tickSeconds = Math.Max(1e-9,
                CombatBuildTraits.CastSeconds(unit, ability, AbilityNumber(ability, "cooldownMilliseconds")));
            plan = new ActionDecisionPlan(unit, i, 0, 0, encounter.ElapsedSeconds + tickSeconds, tickSeconds, cooldowns[i]);
            return true;
        }
        plan = default;
        return false;
    }

    /// <summary>提交单条动作决策方案：落账灵力/气血预扣、待施放槽、下一次出手时刻与技能冷却。</summary>
    private static void CommitActionPlan(CombatEncounterState encounter, in ActionDecisionPlan plan)
    {
        if (plan.SkillIndex >= 0)
        {
            CombatSkillTags.Start(encounter, in plan);
            return;
        }
        plan.Unit.PendingSkillIndex = -1;
        plan.Unit.NextAttackAtSeconds = plan.NextAttackAtSeconds;
        plan.Unit.PendingActionDurationSeconds = plan.DurationSeconds;
    }

    /// <summary>落账一次技能起手决策：预扣灵力与气血代价、写入待施放槽位、下一次出手时刻及技能冷却。</summary>
    internal static void ApplySkillStart(in ActionDecisionPlan plan, CombatEncounterState? encounter = null)
    {
        var unit = plan.Unit;
        unit.TunriMana = AbilityText(unit.Skills[plan.SkillIndex].Ability, "id") == "ability.tunri" ? plan.ManaCost : 0;
        var manaBefore = unit.Manapoints;
        unit.Manapoints = Math.Max(0, manaBefore - plan.ManaCost);
        if (plan.ManaCost > 0) CombatEquipmentReactions.MarkGuichao(unit, manaBefore - unit.Manapoints);
        if (plan.ManaCost > 0) FabaoCombat.OnManaSpent(unit, plan.ManaCost);
        if (plan.HpCost > 0)
        {
            var hpBefore = unit.Hitpoints;
            unit.Hitpoints = Math.Max(1e-9, unit.Hitpoints - plan.HpCost);
            var hpLoss = hpBefore - unit.Hitpoints;
            if (encounter?.ArenaEffectiveDamage is not null) unit.ArenaHpCost += hpLoss;
            unit.SyncDerivedStacks();
            if (hpLoss > 0 && encounter is not null)
                CombatFormationReactions.OnUnitHpLost(encounter, unit, hpLoss, encounter.ElapsedSeconds, allowXuejiAccumulate: true);
        }
        unit.PendingSkillIndex = plan.SkillIndex;
        unit.NextAttackAtSeconds = plan.NextAttackAtSeconds;
        unit.PendingActionDurationSeconds = plan.DurationSeconds;
        var cooldowns = unit.SkillCooldownUntil ??= new double[unit.Skills.Count];
        cooldowns[plan.SkillIndex] = plan.CooldownUntil;
        // 引导起手：挂上引导状态，层数 = 剩余跳数（波次清零、无数值效果，只承载进度）。
        if (plan.ChannelStart && CombatBuffSpec.ReadChannel(unit.Skills[plan.SkillIndex].Ability) is { } channel)
            unit.SetBuff(new CombatBuffState(channel.BuffId, CombatTraitRules.BattleLifetimeSeconds, channel.Ticks,
                channel.Name, ResetOnWave: true, SourceUnitId: unit.Id));
    }

    /// <summary>按施放方阵营编译逐槽订阅掩码；无条件槽置空掩码（永不唤醒，本就不参与条件门控）。</summary>
    private static SlotWakeMask[] BuildSkillWakeMasks(IReadOnlyList<SkillSlot> skills, bool selfInEnemies)
    {
        var masks = new SlotWakeMask[skills.Count];
        for (var i = 0; i < skills.Count; i++)
            masks[i] = skills[i].Triggers is { Count: > 0 } triggers
                ? TriggerWakePlanner.ResolveMask(triggers, selfInEnemies)
                : SlotWakeMask.None;
        return masks;
    }

    /// <summary>逐槽待判定位初始全量：保证首评必然执行（判定缓存的冷启动语义）。</summary>
    private static SlotWakeMask[] BuildFullPending(int count)
    {
        var pending = new SlotWakeMask[count];
        Array.Fill(pending, SlotWakeMask.Full);
        return pending;
    }

    /// <summary>造成普攻或伤害型技能直伤后记录时刻并散去全部「剑意」。</summary>
    private static void ConsumeJianyiAfterDirectDamage(CombatEncounterState encounter, CombatantState caster)
    {
        caster.LastDirectDamageAtSeconds = encounter.ElapsedSeconds;
        if (caster.BuffStacks(CombatTraitRules.JianyiBuffId) <= 0) return;
        CombatBuffTags.Remove(encounter, caster, CombatTraitRules.JianyiBuffId);
    }

    /// <summary>
    /// 独立敌对攻击行为通知（普攻/进攻技能/进攻符箓每个被攻击目标调用 1 次，不受多段连击或衍生伤害次数影响）：
    /// 若受击目标正在吟唱配置了 <c>channelingAttackedBuff</c> 的技能（如「天罡断岳」），为其叠 1 层对应增益。
    /// </summary>
    internal static void NotifyUnitAttacked(CombatEncounterState encounter, CombatantState attacker,
        CombatantState target, double at)
    {
        if (!CombatDamageSettlement.IsTargetAlive(encounter, target)) return;
        var pending = target.PendingSkillIndex;
        if (pending < 0 || pending >= target.Skills.Count) return;
        var slot = target.Skills[pending];
        var buffSpecs = CombatBuffSpec.ReadAbilityGroup(slot.Ability, "channelingAttackedBuff", "channelingAttackedBuffs");
        if (buffSpecs.Count == 0) return;
        var abilityId = AbilityText(slot.Ability, "id") ?? string.Empty;
        var levelGrowth = CombatGrowthCurve.AbilityLevelGrowth(slot.Level);
        if (encounter.TriggerSink is { } sink)
        {
            DispatchChannelingAttacked(sink, encounter, attacker, target, buffSpecs, at, levelGrowth, abilityId);
            return;
        }
        if (target.EntityId != -1 || encounter.HasAnyAttachedEntity)
            throw new InvalidOperationException("已挂接战斗缺少吟唱受袭派发器。");
        CombatEventAdvanceSystem.RunInIsolatedHost(encounter, _ =>
            DispatchChannelingAttacked(encounter.TriggerSink!, encounter, attacker, target, buffSpecs, at, levelGrowth, abilityId));
    }

    private static void DispatchChannelingAttacked(ICombatTriggerSink sink, CombatEncounterState encounter,
        CombatantState attacker, CombatantState target, IReadOnlyList<JsonElement> buffSpecs,
        double at, double levelGrowth, string abilityId)
    {
        foreach (var buffSpec in buffSpecs)
        {
            var reaction = new CombatChannelingAttacked(encounter, attacker, target, buffSpec, at, levelGrowth, abilityId);
            sink.ChannelingAttacked(in reaction);
        }
    }

    /// <summary>消费吟唱受袭反应并向目标授予对应增益；由 <see cref="CombatChannelingAttackedSystem"/> 调用，对称波次下经 <see cref="GrantBuff"/> 延后写回。</summary>
    internal static void ApplyChannelingAttacked(in CombatChannelingAttacked reaction)
        => GrantBuff(reaction.BuffSpec, reaction.Target, reaction.Target, reaction.AtSeconds,
            reaction.LevelGrowth, reaction.AbilityId, reaction.Encounter);

    /// <summary>
    /// 技能施放统一结算：伤害/治疗/支援（护盾、威胁修正与战内 Buff）走同一条管线，玩家、怪物与斗法镜像完全同构。
    /// 灵力与气血消耗及冷却已在起手决策时预扣，此处只负责完成结算。
    /// </summary>
    private static void CastSkill(CombatEncounterState encounter, CombatantState caster,
        IReadOnlyList<CombatantState> allies, IReadOnlyList<CombatantState> opponents,
        CombatantState? target, SkillSlot slot, int slotIndex, ulong side, ref List<CombatEvent>? events)
    {
        var ability = slot.Ability;
        var spell = AbilityText(ability, "category") == "spell";
        // 身化五岳也必须使用归零后的攻击，不能在技能命中时补回固定物攻。
        var conversionActive = CombatTraitRules.ContainsTrait(caster.Stats.Traits, CombatTraitRules.ShenhuaWuyueTraitId)
            || caster.Buffs.Count > 0 && AttackConversionRules.IsActive(caster);
        var work = new CombatSkillCast(encounter, caster, allies, opponents, target, ability, slotIndex, side, events)
        {
            Id = AbilityText(ability, "id") ?? string.Empty,
            TargetType = AbilityText(ability, "targetType"),
            Spell = spell,
            UsesConvertedAttack = conversionActive,
            AttackBase = spell ? caster.EffectiveStats.SpellAttack
                : conversionActive ? caster.EffectiveStats.AttackPower : caster.Stats.AttackPower,
            LevelGrowth = CombatGrowthCurve.AbilityLevelGrowth(slot.Level),
        };
        work.ThreatGain = AbilityNumber(ability, "threatGain") * work.LevelGrowth;
        work.ThreatPoints = AbilityNumber(ability, "threatPoints") * work.LevelGrowth;
        CombatSkillTags.Cast<ICombatSkillThreat>(ref work);
        work.SkillBonusMult = PercentValue.Multiplier(caster.EffectiveStats.SkillBonusPoints, PercentCurveMode.Linear);
        // 保留原乘法结合顺序；治疗一旦命中分支，不再解析进攻或支援载荷。
        work.HealOutput = work.AttackBase * work.SkillBonusMult
            * AbilityNumber(ability, "healingRatio") * work.LevelGrowth
            + AbilityNumber(ability, "flatHealing") * work.LevelGrowth;
        if (AbilityText(ability, "effectType") == "heal" || work.HealOutput > 0)
        {
            CombatSkillTags.Cast<ICombatSkillHeal>(ref work);
        }
        else
        {
            work.MaxHpDamageRatio = AbilityNumber(ability, "maxHpDamageRatio");
            work.ShieldDamageRatio = AbilityNumber(ability, "shieldDamageRatio");
            work.HasDamage = AbilityNumber(ability, "damageRatio") + AbilityNumber(ability, "flatDamage")
                + work.MaxHpDamageRatio + work.ShieldDamageRatio > 0;
            work.RanhunBase = AbilityNumber(ability, "ranhunBaseStacks");
            work.RanhunRatio = AbilityNumber(ability, "ranhunSpellAttackRatio");
            work.OnHitBuffSpecs = CombatBuffSpec.ReadAbilityGroup(ability, "onHitBuff", "onHitBuffs");
            work.SelfBuffSpecs = CombatBuffSpec.ReadAbilityGroup(ability, "selfBuff", "selfBuffs");
            var offensive = work.HasDamage || work.RanhunBase > 0 || work.RanhunRatio > 0 || work.OnHitBuffSpecs.Count > 0;
            if (CombatBuffSpec.UsesSupportBranch(work.TargetType, offensive))
                CombatSkillTags.Cast<ICombatSkillSupport>(ref work);
            else
                CombatSkillTags.Cast<ICombatSkillStrike>(ref work);
        }
        events = work.Events;
    }

    /// <summary>直接威胁和后续威胁点数在治疗、支援或攻击之前入原通道。</summary>
    internal static void ApplySkillThreat(in CombatSkillCast work)
    {
        if (work.Wave is { } wave)
        {
            wave.AddThreatDelta(work.Caster, work.ThreatGain);
            wave.AddThreatBonusDelta(work.Caster, work.ThreatPoints);
        }
        else
        {
            work.Caster.Threat += work.ThreatGain;
            work.Caster.ThreatBonusPoints += work.ThreatPoints;
        }
    }

    /// <summary>按技能目标范围结算治疗输出（支持自身、全体存活友方或当前血量比例最低的存活友方）。</summary>
    internal static void ApplySkillHeal(ref CombatSkillCast work)
    {
        var (encounter, caster, allies, targetType, spell, id, wave, healOutput) =
            (work.Encounter, work.Caster, work.Allies, work.TargetType, work.Spell, work.Id, work.Wave, work.HealOutput);
        ref var events = ref work.Events;
        // 治疗目标范围按 targetType 解析；治疗增益（healingBonusRatio）对一切施放单位通用。
        // 免分配展开：self 单目标 / allAllies 顺序遍历存活友方 / 缺省稳定选取血量比例最低的存活友方（平局保留先见者）。
        var output = healOutput * PercentValue.Multiplier(caster.EffectiveStats.Effects.HealingBonusPoints, PercentCurveMode.Linear);
        // 局部函数不能捕获外层 ref 参数：events 以 ref 形参传递，语义与原先一致。
        void ApplyHeal(CombatantState ally, ref List<CombatEvent>? ev)
        {
            var effectiveOutput = PvpSettlement.FinalAmount(encounter,
                Math.Max(0, output) * DeterministicCombatEngine.HealingReceivedMultiplier(ally));
            if (wave is not null)
            {
                ev ??= new List<CombatEvent>();
                var evIndex = ev.Count;
                wave.RecordHeal(encounter, caster, ally, DuelRecordEffectKind.Heal, effectiveOutput, id, combatEventIndex: evIndex);
                ev.Add(new CombatEvent(encounter.ElapsedSeconds, caster.Id, ally.Id, 0, true,
                    spell ? CombatDamageKind.Spell : CombatDamageKind.Physical, ally.Hitpoints)
                {
                    Arena = ArenaBattle.Detail(encounter, "skill"),
                    AbilityId = id, Healing = effectiveOutput,
                    AttackerManapointsAfter = caster.Manapoints,
                    TargetManapointsAfter = ally.Manapoints,
                    AttackerShieldAfter = caster.Shield,
                    TargetShieldAfter = ally.Shield
                });
                return;
            }
            var healed = Math.Min(ally.Stats.MaxHitpoints - ally.Hitpoints, effectiveOutput);
            ally.Hitpoints = Math.Min(ally.Stats.MaxHitpoints, ally.Hitpoints + healed);
            ally.SyncDerivedStacks();
            // 治疗按施放方归属计入「其他治疗」输出。
            if (healed > 0)
            {
                encounter.StatsBook?.RecordHealing(caster, autoRegen: false, healed, id);
                encounter.ActionRecorder?.RecordHeal(caster, ally, DuelRecordEffectKind.Heal, healed);
            }
            ev ??= new List<CombatEvent>();
            ev.Add(new CombatEvent(encounter.ElapsedSeconds, caster.Id, ally.Id, 0, true,
                spell ? CombatDamageKind.Spell : CombatDamageKind.Physical, ally.Hitpoints)
            {
                Arena = ArenaBattle.Detail(encounter, "skill"),
                AbilityId = id, Healing = healed,
                AttackerManapointsAfter = caster.Manapoints,
                TargetManapointsAfter = ally.Manapoints,
                AttackerShieldAfter = caster.Shield,
                TargetShieldAfter = ally.Shield
            });
        }
        var recipients = 0;
        if (targetType == "self")
        {
            ApplyHeal(caster, ref events);
            recipients = 1;
        }
        else if (targetType == "allAllies")
        {
            for (var i = 0; i < allies.Count; i++)
            {
                if (!allies[i].IsAlive) continue;
                ApplyHeal(allies[i], ref events);
                recipients++;
            }
        }
        else if (LowestHitpointsRatioAlly(allies) is { } weakest)
        {
            ApplyHeal(weakest, ref events);
            recipients = 1;
        }
        if (recipients > 0 && output > 1e-9)
            CombatTraitReactions.AddShengjiZhanfangStacks(encounter, caster, output * recipients);
    }

    /// <summary>结算零伤害支援技能（护盾赋予及面向自身、最低血友方或全队的战内增益 Buff）。</summary>
    internal static void ApplySkillSupport(ref CombatSkillCast work)
    {
        var (encounter, caster, allies, targetType, spell, id, wave, ability, levelGrowth, skillBonusMult) =
            (work.Encounter, work.Caster, work.Allies, work.TargetType, work.Spell, work.Id, work.Wave,
            work.Ability, work.LevelGrowth, work.SkillBonusMult);
        ref var events = ref work.Events;
        if (id is "ability.huanchaojia" or "ability.zhaoyingya")
            FabaoSummons.Summon(encounter, caster, id);
        if (id == "ability.guilanyin" && LowestHitpointsRatioAlly(allies) is { } protectedAlly)
        {
            var amount = caster.EffectiveStats.SpellAttack * 2.4 * levelGrowth * skillBonusMult;
            if (wave is not null) wave.AddShieldGain(protectedAlly, amount);
            else protectedAlly.Shield += amount;
        }
        if (AttackConversionRules.Read(ability) is { } conversion)
        {
            var expiration = encounter.ElapsedSeconds + AttackConversionRules.DurationSeconds;
            // 每级固定增加 3 / 1 层，只取功法成长，不乘技能或治疗增幅。
            var stacks = CombatBuffState.NormalizeStacks(conversion.BaseStacks * levelGrowth);
            var direction = new CombatBuffState(conversion.BuffId, expiration, stacks, conversion.Name, SourceUnitId: caster.Id);
            var granted = CombatBuffTags.GrantAbility(encounter, caster, caster, direction, stacks, keepMax: false);
            if (granted > 0)
                encounter.ActionRecorder?.RecordBuff(caster, caster, direction.BuffId, granted, atSeconds: encounter.ElapsedSeconds, fallbackDefId: id);
        }
        // 支援技：以自身/友方为目标的零伤害技能（含护盾赋予如「罡气护体」及战内 Buff）。
        var shieldMaxHpRatio = AbilityNumber(ability, "shieldMaxHpRatio");
        if (shieldMaxHpRatio > 0)
        {
            var shieldGain = caster.Stats.MaxHitpoints * shieldMaxHpRatio * levelGrowth * skillBonusMult;
            if (shieldGain > 0)
            {
                if (wave is not null) wave.AddShieldGain(caster, shieldGain);
                else caster.Shield += shieldGain;
            }
        }
        var buffSpecs = CombatBuffSpec.ReadAbilityGroup(ability);
        // 吞噬状态技能（总纲 §7.8.5）：先清除全场存活单位身上的指定状态，再以吞噬总层数折算自身 Buff 层数。
        double? devouredStacks = null;
        if (AbilityText(ability, "devourBuffId") is { Length: > 0 } devourBuffId)
            devouredStacks = DevourBuff(encounter, caster, devourBuffId)
                * AbilityNumber(ability, "devourStackRatio") * levelGrowth * skillBonusMult;
        if (buffSpecs.Count > 0)
        {
            if (devouredStacks is { } devoured)
            {
                var stacks = Math.Floor(devoured + 1e-9);
                if (stacks >= 1)
                    foreach (var spec in buffSpecs) GrantBuff(spec, caster, caster, encounter.ElapsedSeconds, levelGrowth, id, encounter, stacksOverride: stacks);
            }
            else if (targetType == "lowestHitpointsAlly")
            {
                if (LowestHitpointsRatioAlly(allies) is { } weakest)
                    foreach (var spec in buffSpecs) GrantBuff(spec, caster, weakest, encounter.ElapsedSeconds, levelGrowth, id, encounter);
            }
            else if (targetType == "allAllies")
            {
                for (var i = 0; i < allies.Count; i++)
                    if (allies[i].IsAlive)
                        foreach (var spec in buffSpecs) GrantBuff(spec, caster, allies[i], encounter.ElapsedSeconds, levelGrowth, id, encounter);
            }
            else
            {
                foreach (var spec in buffSpecs) GrantBuff(spec, caster, caster, encounter.ElapsedSeconds, levelGrowth, id, encounter);
            }
        }
        events ??= new List<CombatEvent>();
        events.Add(new CombatEvent(encounter.ElapsedSeconds, caster.Id, caster.Id, 0, true,
            spell ? CombatDamageKind.Spell : CombatDamageKind.Physical, caster.Hitpoints)
        {
            Arena = ArenaBattle.Detail(encounter, "skill"),
            AbilityId = id,
            AttackerManapointsAfter = caster.Manapoints,
            TargetManapointsAfter = caster.Manapoints,
            AttackerShieldAfter = caster.Shield,
            TargetShieldAfter = caster.Shield
        });
    }

    /// <summary>
    /// 吞噬状态（总纲 §7.8.5）：统计并移除施法者己方与对方全部存活单位身上指定状态的层数，返回吞噬总层数。
    /// 对称同刻波次内按波初层数统计，移除随波末队列落账。
    /// </summary>
    private static double DevourBuff(CombatEncounterState encounter, CombatantState caster, string buffId)
    {
        if (AttackConversionRules.IsConversionBuff(buffId) || buffId is CombatEquipmentRules.GuichaoId
            or CombatEquipmentRules.GuichaoCooldownId or CombatEquipmentRules.MingmieId) return 0;
        var total = 0d;
        Collect(encounter.AlliesOf(caster));
        Collect(encounter.OpponentsOf(caster));
        return total;

        void Collect(IReadOnlyList<CombatantState> units)
        {
            for (var i = 0; i < units.Count; i++)
            {
                var unit = units[i];
                if (!CombatDamageSettlement.IsTargetAlive(encounter, unit)) continue;
                var stacks = unit.BuffStacks(buffId);
                if (stacks <= 0) continue;
                total += stacks;
                CombatBuffTags.Remove(encounter, unit, buffId);
            }
        }
    }

    /// <summary>结算进攻型技能（含护盾消耗增威、移形切态、单体多段/击杀连锁/群体打击/全场随机友伤、附加燃烧与自增益）。</summary>
    internal static void ApplySkillStrike(ref CombatSkillCast work)
    {
        var (encounter, caster, allies, opponents, target, targetType, spell, id, wave, ability, levelGrowth, skillBonusMult) =
            (work.Encounter, work.Caster, work.Allies, work.Opponents, work.Target, work.TargetType, work.Spell, work.Id,
            work.Wave, work.Ability, work.LevelGrowth, work.SkillBonusMult);
        var (slotIndex, side, attackBase, maxHpDamageRatio, shieldDamageRatio, hasDamage, ranhunBase, ranhunRatio, onHitBuffSpecs, selfBuffSpecs) =
            (work.SlotIndex, work.Side, work.AttackBase, work.MaxHpDamageRatio, work.ShieldDamageRatio, work.HasDamage,
            work.RanhunBase, work.RanhunRatio, work.OnHitBuffSpecs, work.SelfBuffSpecs);
        ref var events = ref work.Events;
        // 五阶「寂灭黑雷」引导蓄力机制：每跳按目标不同 Debuff 种类数为施法者叠「因果」，仅末跳劈落并清空因果。
        var channelStrikeFinalOnly = AbilityFlag(ability, "channelStrikeOnFinalTickOnly");
        var channelKarmaPerKind = AbilityFlag(ability, "channelKarmaPerDebuffKind");
        var clearKarmaAfterStrike = false;
        if (channelStrikeFinalOnly || channelKarmaPerKind)
        {
            var channelSpec = CombatBuffSpec.ReadChannel(ability);
            var remainingTicks = channelSpec is { } cs ? caster.BuffStacks(cs.BuffId) : 1.0;
            if (channelKarmaPerKind)
            {
                var karmaTarget = target is not null && CombatDamageSettlement.IsTargetAlive(encounter, target)
                    ? target
                    : opponents.FirstOrDefault(u => CombatDamageSettlement.IsTargetAlive(encounter, u));
                if (karmaTarget is not null)
                {
                    var distinctKinds = karmaTarget.CountDistinctDebuffKinds();
                    if (distinctKinds > 0)
                    {
                        var curKarma = caster.BuffStacks(CombatDebuffRules.YinguoBuffId);
                        caster.SetBuff(JindanTribulationRules.CreateKarmaBuff(curKarma + distinctKinds, encounter.ElapsedSeconds));
                    }
                }
                // 重新采集叠加本跳「因果」后的最新有效双攻。
                attackBase = spell ? caster.EffectiveStats.SpellAttack
                    : work.UsesConvertedAttack ? caster.EffectiveStats.AttackPower : caster.Stats.AttackPower;
            }
            if (channelStrikeFinalOnly && remainingTicks > 1 + 1e-12)
                return;
            clearKarmaAfterStrike = channelKarmaPerKind;
        }
        var finalSkillPower = work.UsesConvertedAttack;
        var consumeAllShield = AbilityFlag(ability, "consumeAllShield");
        var currentShield = caster.Shield;
        if (consumeAllShield && currentShield > 0)
        {
            if (wave is not null) wave.ConsumeAllShield(caster);
            else caster.Shield = 0;
        }
        // 技能单发威力 = 攻基 ×(1+技能增幅/100) × 技能倍率 + 固定值（保持既有乘法结合序防 1-ULP 漂移）；
        // 含生命/护盾威力项（如「迸裂」）时额外叠加对应基数。
        var skillPower = attackBase * skillBonusMult
            * AbilityNumber(ability, "damageRatio") * levelGrowth
            + AbilityNumber(ability, "flatDamage") * levelGrowth;
        if (maxHpDamageRatio > 0 || shieldDamageRatio > 0)
        {
            skillPower += (caster.Stats.MaxHitpoints * maxHpDamageRatio
                + (consumeAllShield ? currentShield : caster.Shield) * shieldDamageRatio) * skillBonusMult * levelGrowth;
        }
        if (id == "ability.chenbeizhang")
            skillPower += caster.EffectiveStats.Defense * 1.2 * skillBonusMult * levelGrowth;
        if (id == "ability.tunri")
        {
            skillPower += caster.TunriMana * skillBonusMult * levelGrowth;
            caster.TunriMana = 0;
        }
        var stats = caster.Stats with
        {
            AttackPower = skillPower,
            DamageKind = spell ? CombatDamageKind.Spell : CombatDamageKind.Physical,
            Element = AbilityElement(ability)
        };
        var consumeBuffId = AbilityText(ability, "consumeBuffId");
        var consumeBuffExtraPerStack = AbilityNumber(ability, "consumeBuffExtraDamagePerStack");
        var consumedBuffStacks = !string.IsNullOrEmpty(consumeBuffId) ? caster.BuffStacks(consumeBuffId) : 0;
        var postFinalDamageMultiplier = consumedBuffStacks > 0 && consumeBuffExtraPerStack > 0
            ? 1.0 + consumeBuffExtraPerStack * consumedBuffStacks
            : 1.0;
        postFinalDamageMultiplier *= CombatBuildTraits.ChantDamageMultiplier(caster, ability);
        var cannotEvade = AbilityFlag(ability, "cannotEvade");
        var shieldDamageMultiplier = AbilityNumber(ability, "shieldDamageMultiplier");
        if (shieldDamageMultiplier <= 0) shieldDamageMultiplier = 1.0;
        var burnCurrentManaRatio = AbilityNumber(ability, "burnCurrentManaRatio");
        var extendAllDebuffs = AbilityFlag(ability, "extendAllDebuffs");
        var extraDamagePerTribulationStack = AbilityNumber(ability, "extraDamagePerTribulationDebuffStack");
        var friendlyDamageRatio = AbilityNumber(ability, "friendlyDamageRatio");
        // 技能出手以施放方累计完成次数为抽样计数，保证确定性随机流不依赖槽位语义。
        var count = caster.SkillCastCount + 1;
        var hasYixing = caster.BuffStacks(CombatTraitRules.YixingBuffId) > 0;
        var abilityNameOverride = hasYixing ? AbilityText(ability, "yixingMorphName") : null;
        var effectiveTargetType = hasYixing ? (AbilityText(ability, "yixingMorphTargetType") ?? targetType) : targetType;
        var ignorePrimaryThreat = hasYixing && CombatTraitRules.ContainsTrait(caster.Stats.Traits, CombatTraitRules.JianyuxinTraitId);
        var extraRanhunStacks = ranhunBase > 0 || ranhunRatio > 0
            ? Math.Max(1, Math.Floor((Math.Max(0, attackBase) * skillBonusMult * ranhunRatio + ranhunBase) * levelGrowth + 1e-9))
            : 0;
        var maxTargets = ability.TryGetProperty("maxTargets", out var maxTargetsProperty)
            && maxTargetsProperty.TryGetInt32(out var parsed) ? parsed : 0;
        var zeroDirectDamage = !hasDamage;
        var killedAnyTarget = false;
        var dealtAnyDirectDamage = false;
        List<CombatantState>? attackedTargets = null;
        void Strike(CombatantState foe, double? rollCountOverride, ref List<CombatEvent>? ev, bool friendly = false)
        {
            var firstStrike = attackedTargets is null;
            // 友伤不是敌对攻击行为：不计入吟唱受袭通知。
            if (!friendly)
            {
                attackedTargets ??= new List<CombatantState>(4);
                var alreadyNoted = false;
                for (var k = 0; k < attackedTargets.Count; k++)
                    if (ReferenceEquals(attackedTargets[k], foe)) { alreadyNoted = true; break; }
                if (!alreadyNoted) attackedTargets.Add(foe);
            }
            var wasAlive = CombatDamageSettlement.IsTargetAlive(encounter, foe);
            var strikePostMult = friendly ? postFinalDamageMultiplier * friendlyDamageRatio : postFinalDamageMultiplier;
            if (extraDamagePerTribulationStack > 0)
            {
                var tribStacks = foe.GetTribulationDebuffTotalStacks();
                if (tribStacks > 0)
                    strikePostMult *= 1.0 + extraDamagePerTribulationStack * tribStacks;
            }
            var mingmie = firstStrike && !friendly && hasDamage
                && (caster.Stats.EquipmentPassives & EquipmentPassives.Mingmie) != 0
                && caster.BuffStacks(CombatEquipmentRules.MingmieId) == CombatEquipmentRules.MingmieMaxStacks;
            if (mingmie) caster.ClearMingmie();
            ResolveAttack(encounter, caster, foe, side, encounter.ElapsedSeconds, ref ev,
                out var dealtThisStrike, stats, rollCountOverride, id,
                doubleAccuracy: hasYixing, abilityNameOverride: abilityNameOverride,
                extraRanhunStacks: extraRanhunStacks, zeroDirectDamage: zeroDirectDamage,
                onHitBuffs: onHitBuffSpecs, levelGrowth: levelGrowth,
                postFinalDamageMultiplier: strikePostMult,
                friendlyFire: friendly, finalSkillPower: finalSkillPower,
                cannotEvade: cannotEvade, shieldDamageMultiplier: shieldDamageMultiplier,
                burnCurrentManaRatio: burnCurrentManaRatio, extendAllDebuffs: extendAllDebuffs, mingmie: mingmie);
            if (dealtThisStrike) dealtAnyDirectDamage = true;
            if (wasAlive && !CombatDamageSettlement.IsTargetAlive(encounter, foe)) killedAnyTarget = true;
        }
        if (id == "ability.wanjianguizong")
        {
            // 结算时一次定剑数（含召唤物），每剑按当下存活敌方的仇恨重抽，允许重复命中。
            var swords = 0;
            for (var i = 0; i < allies.Count; i++)
                if (CombatDamageSettlement.IsTargetAlive(encounter, allies[i])) swords++;
            for (var i = 0; i < opponents.Count; i++)
                if (CombatDamageSettlement.IsTargetAlive(encounter, opponents[i])) swords++;
            for (var i = 0; i < swords; i++)
            {
                var foe = SelectTarget(opponents, encounter.Seed, side, caster.AttackCount,
                    WanjianTargetChannel, encounter: encounter);
                if (foe is null) break;
                Strike(foe, null, ref events);
            }
        }
        else if (effectiveTargetType == "randomAllUnits")
        {
            // 全场随机（总纲 §7.8.2-3）：对方阵列在前、己方阵列（含自身）在后，无视威胁等概率抽取 1 名存活单位。
            var pool = new List<CombatantState>(opponents.Count + allies.Count);
            for (var i = 0; i < opponents.Count; i++) pool.Add(opponents[i]);
            for (var i = 0; i < allies.Count; i++) pool.Add(allies[i]);
            var picked = SelectTarget(pool, encounter.Seed, side, count, RandomAllUnitsTargetChannel,
                ignoreThreat: true, encounter: encounter);
            if (picked is null) return;
            Strike(picked, count, ref events, friendly: picked.Side == caster.Side);
        }
        else if (effectiveTargetType == "allEnemies")
        {
            // AoE 对一切施放单位通用：按威胁顺序（剑与心+移形时主目标无视仇恨随机）不可重复抽取至多 maxTargets 个敌方目标。
            var pickedList = SelectTargets(opponents, maxTargets > 0 ? maxTargets : int.MaxValue,
                encounter.Seed, side, count, 17, ignorePrimaryThreat, encounter);
            if (pickedList.Count == 0) return;
            for (var i = 0; i < pickedList.Count; i++)
                Strike(pickedList[i], count, ref events);
        }
        else
        {
            // 触发剑与心+移形时必须跳过外层按仇恨预选的 target，强制等概率重新抽取主要目标。
            var single = !ignorePrimaryThreat && target is not null && CombatDamageSettlement.IsTargetAlive(encounter, target)
                ? target
                : SelectTarget(opponents, encounter.Seed, side, count, 16, ignorePrimaryThreat, encounter);
            if (single is null) return;
            // 双刀、五刀从首刀起统一用逐击序号，避免首刀施法序号与第二刀攻击序号重合。
            Strike(single, id is "ability.duanlangzhan" or "ability.zhuifengwulianzhan" ? null : count, ref events);
            // 多段打击（hitCount>1，连环等）：对同一目标逐段独立结算完整技能伤害。
            var hitCount = Math.Max(1, (int)AbilityNumber(ability, "hitCount"));
            for (var hitIndex = 1; hitIndex < hitCount && CombatDamageSettlement.IsTargetAlive(encounter, single); hitIndex++)
                Strike(single, null, ref events);
            // 击杀连锁（chainOnKillCount）：目标阵亡后按威胁轮盘抽另一存活敌方再结算一次完整技能伤害。
            var chainMax = (int)AbilityNumber(ability, "chainOnKillCount");
            for (var chainIndex = 0; chainIndex < chainMax && !CombatDamageSettlement.IsTargetAlive(encounter, single); chainIndex++)
            {
                single = SelectTarget(opponents, encounter.Seed, side, count, 20 + (ulong)chainIndex, encounter: encounter);
                if (single is null || !CombatDamageSettlement.IsTargetAlive(encounter, single)) break;
                Strike(single, count, ref events);
            }
        }
        // 全体打击结算完成后：通知各受击目标一次独立攻击行为（天罡断岳蓄层），并移除施法者自身已消耗的天罡与剑意。
        if (attackedTargets is not null)
        {
            for (var i = 0; i < attackedTargets.Count; i++)
                NotifyUnitAttacked(encounter, caster, attackedTargets[i], encounter.ElapsedSeconds);
        }
        if (!string.IsNullOrEmpty(consumeBuffId) && consumedBuffStacks > 0)
            CombatBuffTags.Remove(encounter, caster, consumeBuffId);
        if (dealtAnyDirectDamage)
            ConsumeJianyiAfterDirectDamage(encounter, caster);
        // 移形按伤害/进攻型技能施放次数固定消耗 1 层（不论命中几次或几个目标）。
        if (hasYixing)
            CombatBuffTags.ConsumeOne(encounter, caster, CombatTraitRules.YixingBuffId);
        // 先导移形击杀刷新：起手已持有「移形」且本次进攻击杀至少一名目标时，立即清零当前技能冷却。
        if (hasYixing && killedAnyTarget && AbilityFlag(ability, "resetCooldownOnYixingKill")
            && caster.SkillCooldownUntil is { } cooldowns && (uint)slotIndex < (uint)cooldowns.Length)
            cooldowns[slotIndex] = 0;
        // 进攻技能附加自我增益（如瞬闪仅在起手无移形时获 1 层移形；破军恒获 1 层移形与 5 层势不可挡）。
        if (CombatDamageSettlement.IsTargetAlive(encounter, caster) && selfBuffSpecs.Count > 0)
        {
            for (var i = 0; i < selfBuffSpecs.Count; i++)
            {
                var spec = selfBuffSpecs[i];
                if (AbilityFlag(spec, "skipIfHasYixing") && hasYixing) continue;
                GrantBuff(spec, caster, caster, encounter.ElapsedSeconds, levelGrowth, id, encounter);
            }
        }
        if (clearKarmaAfterStrike)
            caster.ClearKarmaBuff();
    }

    /// <summary>按破招化解、闪避、暴击顺序判定后，沿「大类抗性穿甲 → 攻方分类增伤 → 守方分类减伤 → 暴击 → 总免伤收口」结算链结算；
    /// 抽样仅依赖已持久化的种子与出手序号。判定前、伤害落账前、落账后三个点位依次驱动钩子管线；钩子衍生伤害直接落账不再回流。</summary>
    internal static void ResolveAttack(CombatEncounterState encounter, CombatantState attacker, CombatantState target,
        ulong side, double at, ref List<CombatEvent>? events, out bool dealtDirectDamage,
        CombatantStats? statsOverride = null, double? countOverride = null, string? abilityId = null,
        bool doubleAccuracy = false, string? abilityNameOverride = null, double extraRanhunStacks = 0,
        bool zeroDirectDamage = false, IReadOnlyList<JsonElement>? onHitBuffs = null, double levelGrowth = 1,
        double postFinalDamageMultiplier = 1.0, bool friendlyFire = false, bool finalSkillPower = false,
        bool cannotEvade = false, double shieldDamageMultiplier = 1.0,
        double burnCurrentManaRatio = 0, bool extendAllDebuffs = false, bool followup = false, bool mingmie = false)
    {
        dealtDirectDamage = false;
        var wave = encounter.ActiveWave as SimultaneousCombatWave;
        if (!attacker.IsAlive || !CombatDamageSettlement.IsTargetAlive(encounter, target)) return;
        var rawAttackStats = statsOverride ?? attacker.Stats;
        var resolvedElement = FabaoCombat.ResolveElement(attacker, rawAttackStats.Element);
        // 先读取旧燃烧，命中后才消费；本击触发的燃魂留给下一次引爆。
        var burn = abilityId == "ability.weihaijue" ? target.BuffStacks(CombatTraitRules.RanhunBuffId) : 0;
        if (burn > 0) rawAttackStats = rawAttackStats with { AttackPower = rawAttackStats.AttackPower + 3 * burn };
        if (mingmie) rawAttackStats = rawAttackStats with { AttackPower = rawAttackStats.AttackPower * 1.18 };
        var attackStats = resolvedElement == rawAttackStats.Element
            ? rawAttackStats
            : rawAttackStats with { Element = resolvedElement };
        var context = new CombatHitContext
        {
            Encounter = encounter,
            Attacker = attacker,
            Target = target,
            AttackStats = attackStats,
            AbilityId = abilityId,
            DoubleAccuracy = doubleAccuracy,
            CannotEvade = cannotEvade,
            ShieldDamageMultiplier = shieldDamageMultiplier,
            ZeroDirectDamage = zeroDirectDamage,
            FinalSkillPower = finalSkillPower,
            PostFinalDamageMultiplier = postFinalDamageMultiplier,
            FriendlyFire = friendlyFire,
            Side = side,
            Count = countOverride ?? attacker.AttackCount,
            AtSeconds = at
        };
        var wasTargetAlive = CombatDamageSettlement.IsTargetAlive(encounter, target);
        var incomingKind = ResolveHit(context);
        if (burn > 0 && context.Hit)
            target.RemoveBuffsWhere(static b => b.BuffId == CombatTraitRules.RanhunBuffId);
        var rage = abilityId is null && attacker.Buffs.Count > 0
            ? attacker.BuffStacks(CombatTraitRules.QingtianRageBuffId) : 0;
        var ragePower = context.Hit && rage > 0 ? CombatQingtianRules.RageDamage(attacker, target, rage) : default;
        context.Arena = ArenaBattle.Detail(encounter, abilityId is null ? "basic" : "skill");
        var settled = CombatDamageSettlement.Apply(encounter, attacker, target, context.Damage,
            shieldDamageMultiplier: shieldDamageMultiplier, arena: context.Arena,
            basicHit: abilityId is null && context.Hit && attacker.Side != target.Side);
        context.Damage = settled.Damage;
        context.ActualDamage = settled.Actual;
        dealtDirectDamage = context.Hit && context.Damage > 0;
        // 行动级战斗统计：攻方按伤害类别计输出、守方计实收与减免（减免 = 原始威力 − 实收，未命中不落账）。
        encounter.StatsBook?.RecordHit(attacker, target, incomingKind,
            context.Damage, context.Hit ? Math.Max(0, context.RawDamage - context.Damage) : 0,
            abilityId ?? CombatStatSources.BasicAttack);
        if (encounter.ActionRecorder is { } recorder)
        {
            var flags = context.Hit ? DuelRecordHitMark.Hit : DuelRecordHitMark.Dodge;
            if (context.Critical) flags |= DuelRecordHitMark.Crit;
            if (context.Broken) flags |= DuelRecordHitMark.Break;
            if (context.Parried) flags |= DuelRecordHitMark.Parry;
            recorder.RecordDamage(attacker, target, DuelRecordEffectKind.Damage,
                incomingKind, context.AttackStats.Element, flags,
                context.Damage, abilityId, targetDowned: wasTargetAlive && !CombatDamageSettlement.IsTargetAlive(encounter, target));
        }
        attacker.AttackCount += 1;
        // 友伤不累积威胁（总纲 §7.8.1）。
        if (!friendlyFire)
        {
            if (wave is not null) wave.AddThreatDelta(attacker, context.Damage);
            else attacker.Threat += context.Damage;
        }
        events ??= new List<CombatEvent>();
        // 主事件先行占位，Aftermath（吸血/吸蓝/反伤）结算完成后回填双方灵力真值；
        // 衍生事件追加在主事件之后，保持战斗日志时序不变。
        var mainEventIndex = events.Count;
        events.Add(new CombatEvent(at, attacker.Id, target.Id, context.Damage, context.Hit, incomingKind, target.Hitpoints)
        {
            Arena = context.Arena,
            Critical = context.Critical, Break = context.Broken, Parried = context.Parried,
            AbilityId = abilityId, AbilityNameOverride = abilityNameOverride,
            AttackerShieldAfter = attacker.Shield, TargetShieldAfter = target.Shield
        });
        if (rage > 0)
        {
            dealtDirectDamage |= CombatQingtianRules.LandRageDamage(encounter, attacker, target, at, ragePower,
                settled.Damage > 0, events);
        }
        EmitHitTriggers(encounter, context, events, mainEventIndex);
        if (rage > 0 && CombatDamageSettlement.IsTargetAlive(encounter, attacker))
            CombatQingtianRules.AddRage(encounter, attacker);
        if (!context.Hit && !friendlyFire)
            CombatPostActionTags.ShanshenbuAfterDodge(encounter, target, at);
        if (context.Hit && extraRanhunStacks > 0)
            CombatTraitReactions.AddRanhunStacks(attacker, target, extraRanhunStacks, at, encounter);
        if (context.Hit && CombatDamageSettlement.IsTargetAlive(encounter, target) && onHitBuffs is { Count: > 0 })
            for (var i = 0; i < onHitBuffs.Count; i++)
                GrantBuff(onHitBuffs[i], attacker, target, at, levelGrowth, abilityId ?? string.Empty, encounter);
        // 四阶「都天神雷」附带：扣除目标当前 20% 灵力并追加等额真实伤害 + 目标全部 Debuff 叠层刷新。
        if (context.Hit && CombatDamageSettlement.IsTargetAlive(encounter, target))
        {
            if (abilityId == "ability.jieliuzhan") FabaoCombat.Stun(encounter, target, 1);
            if (burnCurrentManaRatio > 0 && target.Manapoints > 1e-9)
            {
                var burnedMana = target.Manapoints * burnCurrentManaRatio;
                target.Manapoints = Math.Max(0, target.Manapoints - burnedMana);
                if (burnedMana > 1e-9)
                {
                    var extra = ArenaBattle.Detail(encounter, "passive");
                    var trueSettled = CombatDamageSettlement.Apply(encounter, attacker, target, burnedMana, isDirectHit: false, arena: extra, elemental: false);
                    encounter.StatsBook?.RecordHit(attacker, target, CombatDamageKind.True,
                        trueSettled.Damage, 0, abilityId ?? CombatStatSources.BasicAttack);
                    events.Add(new CombatEvent(at, attacker.Id, target.Id, trueSettled.Damage, true,
                        CombatDamageKind.True, target.Hitpoints)
                    {
                        Arena = extra, AbilityId = abilityId,
                        AttackerManapointsAfter = attacker.Manapoints,
                        TargetManapointsAfter = target.Manapoints,
                        AttackerShieldAfter = attacker.Shield,
                        TargetShieldAfter = target.Shield
                    });
                }
            }
            if (extendAllDebuffs && CombatDamageSettlement.IsTargetAlive(encounter, target))
                target.ExtendAndRefreshAllDebuffs(at);
            if (abilityId == "ability.sanhua" && !followup && FabaoCombat.DispelOne(target))
                ResolveAttack(encounter, attacker, target, side, at, ref events, out _, statsOverride,
                    context.Count + 1, abilityId, finalSkillPower: finalSkillPower, followup: true);
        }
    }

    /// <summary>
    /// 授予单条 Buff 规格：层数由施法者属性（法攻百分比 / 双抗总和按比例）、目标状态
    /// （每损失 N 点气血 1 层）或固定 <c>baseStacks</c> 派生；标记 <c>noLevelGrowth</c> 者层数豁免技能等级与技能增幅放大。
    /// 层数承载强度时每层效果值恒定，重复授予持续时间遵循「保高不降」原则。
    /// </summary>
    internal static void GrantBuff(JsonElement buff, CombatantState caster, CombatantState target,
        double grantedAtSeconds, double levelGrowth, string abilityId, CombatEncounterState? encounter = null,
        bool includeCasterSkillBonus = true, double? stacksOverride = null,
        CombatantStats? casterEffectiveStatsOverride = null)
    {
        var casterEffective = casterEffectiveStatsOverride ?? caster.EffectiveStats;
        var baseBuffId = CombatBuffSpec.ResolveGrantedId(buff, abilityId);
        var policy = AbilityText(buff, "stackPolicy") ?? "capped";
        var buffId = policy == "perCaster" ? $"{baseBuffId}:{caster.Id}" : baseBuffId;
        var missingPerStack = AbilityNumber(buff, "missingHitpointsPerStack");
        var spellStackPercent = AbilityNumber(buff, "spellAttackStackPercent");
        var resistancePerStack = AbilityNumber(buff, "resistancePerStack");
        var hasFixedBaseStacks = buff.TryGetProperty("baseStacks", out _);
        var hasStackDerivation = missingPerStack > 0 || spellStackPercent > 0 || resistancePerStack > 0 || hasFixedBaseStacks;
        var noLevelGrowth = AbilityFlag(buff, "noLevelGrowth");
        var effectiveLevelGrowth = noLevelGrowth ? 1.0 : levelGrowth;
        var skillMult = includeCasterSkillBonus && !noLevelGrowth
            ? PercentValue.Multiplier(casterEffective.SkillBonusPoints, PercentCurveMode.Linear)
            : 1.0;
        var growth = effectiveLevelGrowth * skillMult;
        var effectGrowth = hasStackDerivation ? 1.0 : effectiveLevelGrowth;
        var initialStacks = stacksOverride ?? InitialStacks(buff, caster, casterEffective, target, growth);
        var proposedExpiry = grantedAtSeconds + Math.Max(0, AbilityNumber(buff, "durationSeconds"));
        var grant = new CombatBuffState(buffId,
            proposedExpiry, initialStacks,
            AbilityText(buff, "name") ?? baseBuffId,
            ResetOnWave: buff.TryGetProperty("resetOnWave", out var resetFlag) && resetFlag.ValueKind == JsonValueKind.True,
            MissingHitpointsPerStack: missingPerStack > 0 ? missingPerStack / growth : 0,
            Effects: BuffEffectParser.Parse(buff, effectGrowth), SourceUnitId: caster.Id);
        var stackCap = Math.Max(1, CombatBuffState.NormalizeStacks(AbilityNumber(buff, "maxStacks")));
        // replace（新值覆盖）：以本次授予层数作为封顶，累加后恒为新层数（§7.9.5.1）。
        if (policy == "replace") stackCap = initialStacks;
        var stacks = CombatBuffTags.GrantAbility(encounter, caster, target, grant, stackCap, policy == "maxKeep", baseBuffId);
        if (stacks > 0)
            encounter?.ActionRecorder?.RecordBuff(caster, target, baseBuffId, stacks,
                atSeconds: grantedAtSeconds,
                fallbackDefId: string.IsNullOrEmpty(abilityId) ? null : abilityId);
    }

    /// <summary>
    /// 派生授予层数：<c>missingHitpointsPerStack</c> &gt; 0 时层数由目标已损气血与
    /// <paramref name="growth"/> 折算（每 N 点已损 1 层，满血 0 层）；否则
    /// <c>spellAttackStackPercent</c> 按「(基础层数 + 施法者术法攻击百分比) × 施法者治疗增幅向下取整（保底 1 层）」；
    /// 否则 <c>resistancePerStack</c> 按「基础层数 + 施法者双抗总和比例向下取整」；
    /// 均无动态派生时显式 <c>baseStacks</c> 作为强度基底乘 <paramref name="growth"/> 并向上取整，未显式配置时为固定 1 层。
    /// </summary>
    /// <param name="growth">等级成长 × 技能增幅；已损气血阈值与层数百分比共用同一成长乘区。</param>
    private static double InitialStacks(JsonElement buff, CombatantState caster, CombatantStats casterEffective,
        CombatantState target, double growth)
    {
        var hasFixedBaseStacks = buff.TryGetProperty("baseStacks", out _);
        var baseStacks = hasFixedBaseStacks
            ? Math.Max(1, CombatBuffState.NormalizeStacks(AbilityNumber(buff, "baseStacks")))
            : 1.0;
        var missingPerStack = AbilityNumber(buff, "missingHitpointsPerStack");
        if (missingPerStack > 0)
        {
            var missing = Math.Max(0, target.Stats.MaxHitpoints - target.Hitpoints);
            return Math.Floor(missing * growth / missingPerStack + 1e-9);
        }
        var spellAttackPercent = AbilityNumber(buff, "spellAttackStackPercent");
        if (spellAttackPercent > 0)
        {
            // 基础层数（缺省 1，山鬼谣为 5）+ 百分比额外层数；等级与技能增幅只提升百分比，不改变每层回血量；
            // 施法者实时治疗增幅（Linear）作为独立乘区放大总基础层数，严格向下取整并保底 1 层。
            // epsilon 吸收二进制浮点在整数边界上的下偏。
            var extraStacks = Math.Max(0, casterEffective.SpellAttack) * spellAttackPercent * growth;
            var healingMult = PercentValue.Multiplier(casterEffective.Effects.HealingBonusPoints, PercentCurveMode.Linear);
            var totalStacks = (baseStacks + extraStacks) * healingMult;
            return Math.Max(1, Math.Floor(totalStacks + 1e-9));
        }
        var resistancePerStack = AbilityNumber(buff, "resistancePerStack");
        if (resistancePerStack > 0)
        {
            // 层数锚定施法者「自身双抗总和」的原始面板语义，故读 Stats 而非 EffectiveStats：
            // EffectiveStats 会把该技能自身的碎罡破防折叠进来，语义上不再等于「自身双抗」。
            var resistance = caster.Stats.Defense + caster.Stats.MagicResistance;
            var ratio = AbilityNumber(buff, "resistanceStackRatio");
            return baseStacks + Math.Floor(resistance * ratio * growth / resistancePerStack + 1e-9);
        }
        // 纯固定层数型 Buff 的强度由层数承载：成长乘区只放大最终总层数并向上取整，
        // 每层效果值保持配置量子，不再经 effectGrowth 二次缩放。
        return hasFixedBaseStacks
            ? Math.Max(1, Math.Ceiling(baseStacks * growth - 1e-9))
            : baseStacks;
    }

    /// <summary>将攻击方与受击方命中触发器入队，并立即经当前遭遇的 ECS 触发器派发器同步消费；友伤只入队攻击方侧。</summary>
    private static void EmitHitTriggers(CombatEncounterState encounter, CombatHitContext context,
        List<CombatEvent> events, int mainEventIndex)
    {
        var pending = encounter.PendingTriggers;
        pending.Add(new PendingCombatTrigger(CombatTriggerKind.OnHit,
            context.Attacker.EntityId, context.Attacker, context, events, mainEventIndex));
        if (!context.FriendlyFire)
            pending.Add(new PendingCombatTrigger(CombatTriggerKind.OnHit,
                context.Target.EntityId, context.Target, context, events, mainEventIndex));
        var sink = encounter.TriggerSink
            ?? throw new InvalidOperationException("战斗遭遇缺少 ECS 命中触发派发器。");
        sink.Drain(encounter);
    }
}

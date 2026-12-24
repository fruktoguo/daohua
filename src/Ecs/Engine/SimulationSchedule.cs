using System.Collections.ObjectModel;
using Domain.Common;
using Domain.Combat;
using Domain.Economy;
using Domain.GameData;
using Domain.Market;
using Domain.Player;
using Domain.Simulation;
using Domain.World;

using DaoHua.Ecs.Systems;

namespace DaoHua.Ecs;

/// <summary>
/// 在线推送调度辅助：从聚合状态推导「下一个用户可见事件」的墙钟时刻。
/// 战斗出手、相位切换、行动完成、Buff 到期等边界都是确定性可知的；
/// 宿主服务在边界时刻醒来推进并推送，事件到达时间≈发生时刻，
/// 避免每秒批量节拍让结算表现晚于客户端动作动画。
/// 只读状态、不产生副作用，可独立单测。
/// </summary>
public static class SimulationSchedule
{
    /// <summary>
    /// 推导下一个可见事件边界的墙钟时刻；无可见边界（空闲/受阻/斗法等待撮合）返回 null。
    /// 返回值为估计下界：推进器到达该时刻后按真实结算重算，误差只影响推送早晚，不影响结果。
    /// </summary>
    public static DateTimeOffset? NextVisibleBoundaryUtc(
        IPlayerResourceContext player,
        GameDataCatalog gameData,
        CombatEncounterState? liveBattle = null,
        IReadOnlyDictionary<AssetKey, double>? assetBalances = null)
    {
        var from = player.LastSimulatedAt;
        var fromUnix = from.ToUnixTimeMilliseconds() / 1000d;
        var best = double.PositiveInfinity;

        void Consider(double secondsFromNow)
        {
            if (secondsFromNow < best) best = secondsFromNow;
        }
        void ConsiderUnix(double unixSeconds)
        {
            // durable 消耗品 Buff 用 double.MaxValue 占位：超过安全上限时视作永不过期，
            // 避免 AddSecondsExact * TicksPerSecond 溢出成 long.MinValue 打崩宿主推进循环。
            if (ActionExecutionRules.IsInfiniteOrBeyondMaxUnixBoundary(unixSeconds)) return;
            if (unixSeconds > fromUnix) Consider(ActionExecutionRules.SecondsUntilUnixBoundary(from, fromUnix, unixSeconds));
        }

        var action = player.Actions.Count > 0 ? player.Actions[0] : null;
        // 队首尚处 Pending（如刚入队到空队列或暂停队列）时须立即唤醒一拍将其激活为 Running。
        if (action is not null && action.Participation is null && action.Status == ActionQueueStatus.Pending)
            Consider(0);

        // 队列暂停时行动侧推进边界全部冻结；Buff/技能/自动使用等墙钟边界照常参与调度。
        if (action is not null && action.Participation is null
            && action.Status != ActionQueueStatus.Blocked && !player.Settings.QueuePaused)
        {
            var definition = gameData.Actions.Get(action.Intent.ActionId);
            // 队首设置了异地 AnchorNodeId 且处于可立即触发自动赶路（如讨伐刚回落搜寻相位、计时行动开轮前改锚点）
            // 或当前位置不满足行动地点门禁时，立即唤醒准入，避免休眠跳过整段搜寻/读条时长。
            if (ActionAdmissionSystem.NeedsImmediateLocationAdmission(player, action, definition, gameData))
                Consider(0);

            if (action.Expedition is { } expedition)
            {
                switch (expedition.Phase)
                {
                    case CombatExpeditionPhase.InitialSearch
                        or CombatExpeditionPhase.Search
                        or CombatExpeditionPhase.Respawning:
                        Consider(Math.Max(0, expedition.PhaseDurationSeconds - expedition.PhaseElapsedSeconds));
                        break;
                    case CombatExpeditionPhase.Duel:
                        if (expedition.Duel is { Resolved: true })
                        {
                            // 对手弃战只先标记胜局；及时唤醒权威回放入账，清掉进行中标记。
                            Consider(0);
                        }
                        else if (expedition.Duel is { } playback)
                        {
                            // 回放按剧本时间轴推进：下一事件或终局结算。
                            var cursor = (int)playback.EventCursor;
                            var nextEventAt = cursor < playback.Events.Count
                                ? playback.Events[cursor].AtSeconds
                                : double.PositiveInfinity;
                            var playbackBoundary = Math.Min(nextEventAt, playback.DurationSeconds);
                            if (double.IsFinite(playbackBoundary))
                                Consider(Math.Max(0, playbackBoundary - expedition.BattleElapsedSeconds));
                        }
                        break;
                    case CombatExpeditionPhase.Combat:
                        if (liveBattle is { Outcome: CombatOutcome.Running }
                            && string.Equals(liveBattle.EncounterId, expedition.EncounterId, StringComparison.Ordinal)
                            && liveBattle.Seed == expedition.Seed
                            && Math.Abs(liveBattle.ElapsedSeconds - expedition.BattleElapsedSeconds) <= 1e-9)
                        {
                            var nextCombatAt = CombatEventAdvanceSystem.NextBoundarySeconds(liveBattle, double.MaxValue);
                            var consumableWakeAt = Combat.CombatBoundaryWakeWindow.PeekNextSoloConsumableWakeSeconds(
                                player, gameData, liveBattle, fromUnix, assetBalances);
                            if (consumableWakeAt < nextCombatAt)
                                nextCombatAt = consumableWakeAt;
                            if (double.IsFinite(nextCombatAt))
                                Consider(Math.Max(0, nextCombatAt - liveBattle.ElapsedSeconds));
                            var liveSkillBoundary = player.Combat.Skills.NextBoundarySeconds;
                            if (double.IsFinite(liveSkillBoundary))
                                Consider(Math.Max(0, liveSkillBoundary));
                            break;
                        }
                        // 倒地窗口（原地复活）：双方停手，唯一可见边界是复活截止点；回复静默推进不推送。
                        if (expedition.PlayerRespawnAtSeconds is { } respawnAt)
                        {
                            Consider(Math.Max(0, respawnAt - expedition.BattleElapsedSeconds));
                            ConsiderFallbackCombatEffects(player, action, expedition, gameData, Consider);
                            break;
                        }
                        // 出手边界：存活方最早出手时刻（战斗时钟 → 墙钟换算按相位不变前提）。
                        var nextAttack = expedition.PlayerHitpoints > 0
                            ? expedition.PlayerNextAttackAtSeconds
                            : double.PositiveInfinity;
                        if (expedition.Enemies is not null)
                            foreach (var enemy in expedition.Enemies)
                                if (enemy.State.Hitpoints > 0)
                                    nextAttack = Math.Min(nextAttack, enemy.State.NextAttackAtSeconds);
                        if (expedition.Allies is not null)
                            foreach (var ally in expedition.Allies)
                            {
                                if (ally.State.RespawnAtSeconds is { } allyRespawn)
                                    Consider(Math.Max(0, allyRespawn - expedition.BattleElapsedSeconds));
                                else if (ally.State.Hitpoints > 0)
                                    nextAttack = Math.Min(nextAttack, ally.State.NextAttackAtSeconds);
                                var allySkillBoundary = ally.CombatSkills?.NextBoundarySeconds;
                                if (allySkillBoundary is { } boundary && double.IsFinite(boundary))
                                    Consider(Math.Max(0, boundary));
                            }
                        if (double.IsFinite(nextAttack))
                            Consider(Math.Max(0, nextAttack - expedition.BattleElapsedSeconds));
                        // 战斗内技能边界（吟唱/冷却按战斗时钟扣减）。
                        var battleSkillBoundary = player.Combat.Skills.NextBoundarySeconds;
                        if (double.IsFinite(battleSkillBoundary)) Consider(Math.Max(0, battleSkillBoundary));
                        ConsiderFallbackCombatEffects(player, action, expedition, gameData, Consider);
                        break;
                    // DuelPending 不排边界：撮合由每拍兜底处理。
                }
            }
            else if (action.Travel is { } travel)
            {
                // 路段切换会改变地图展示，先排到当前路段终点，再兜底全程终点。
                if (travel.Segments is { Count: > 0 } segments
                    && travel.CurrentSegmentIndex >= 0 && travel.CurrentSegmentIndex < segments.Count)
                    Consider(Math.Max(0, segments[travel.CurrentSegmentIndex].DurationSeconds - travel.SegmentElapsedSeconds));
                else
                    Consider(Math.Max(0, travel.TotalDurationSeconds - travel.ProgressSeconds));
            }
            else
            {
                if (definition.ExecutionKind is ActionExecutionKind.CombatEncounter or ActionExecutionKind.Dungeon or ActionExecutionKind.Tribulation or ActionExecutionKind.Travel)
                {
                    // 刚入队尚未初始化 Expedition/Travel 子状态时立即唤醒完成首帧建档。
                    Consider(0);
                }
                else
                {
                    if (action.Status == ActionQueueStatus.Running
                        && action.ProgressSeconds <= 0
                        && ActionAdmissionSystem.NeedsImmediateTimedAdmission(player, action, definition, gameData, assetBalances))
                    {
                        Consider(0);
                    }
                    else
                    {
                        var duration = TimedActionDurationRules.Calculate(player, action, definition, gameData, assets: null);
                        if (duration > 0)
                        {
                            Consider(Math.Max(0, duration - action.ProgressSeconds));
                        }
                        else
                        {
                            // 强化背包物品首次未锁定 EnhancementCurrentLevel 时需立即唤醒完成准入锁定。
                            Consider(0);
                        }
                    }
                }
            }
        }

        // 脱战技能冷却：非交战相位按墙钟扣减（AdvanceIdle 口径）。
        if (action?.Participation is null && action?.Expedition?.Phase != CombatExpeditionPhase.Combat)
        {
            if (action?.Expedition?.Phase != CombatExpeditionPhase.Duel && player.Progression.RealmLevel >= 43)
            {
                var chargeIn = FabaoResources.NextChargeIn(player, gameData);
                if (double.IsFinite(chargeIn)) Consider(chargeIn);
                if (player.Resources.JindanMana < FabaoRules.MaxJindanMana(player, player.Resources.MaxManapoints))
                    Consider(Math.Max(0, 5 - player.Resources.RegenCarrySeconds));
            }
            var idleSkillBoundary = player.Combat.Skills.NextBoundarySeconds;
            if (double.IsFinite(idleSkillBoundary)) Consider(Math.Max(0, idleSkillBoundary));
            if (player is not PlayerAggregate { IsParticipationSessionContainer: true }
                && ((player.Resources.Hitpoints > 0 && player.Resources.Hitpoints < player.Resources.MaxHitpoints - 1e-9)
                    || player.Resources.Manapoints < player.Resources.MaxManapoints - 1e-9))
            {
                Consider(Math.Max(0, 5 - player.Resources.RegenCarrySeconds));
            }
        }

        // 成员展示态不参与个人战斗调度；仅权威散场截止点需要唤醒个人队列收尾。
        if (action?.Participation is { } participation && double.IsFinite(participation.EndsAtUnixSeconds))
        {
            if (participation.EndsAtUnixSeconds <= fromUnix) Consider(0);
            else ConsiderUnix(participation.EndsAtUnixSeconds);
        }

        // 战外暂存区物品到期自动结算为墙钟可见事件；孤儿预约冻结也保留调度，
        // 保证推进能抵达结算点触发自愈（SettleStagedItems 内清理），否则空队列玩家永不被唤醒。
        if (player.Duel.StagedItems.Count > 0 && action is not { Participation: not null, Intent.PvpEnabled: true })
        {
            var settleAt = player.Duel.StagedItems[0].AcquiredAtUnixSeconds + gameData.Duel.StagedSettleSeconds;
            if (settleAt <= fromUnix)
            {
                if (player.Duel.ActiveDuelId is null || ActionReportBook.HasOrphanDuelReservation(player))
                    Consider(0);
            }
            else
            {
                ConsiderUnix(settleAt);
            }
        }

        // Buff 到期与自动使用冷却到点均为墙钟事件且影响界面展示。
        foreach (var buff in player.Buffs.Active)
        {
            if (ActionExecutionRules.IsInfiniteOrBeyondMaxUnixBoundary(buff.ExpiresAtUnixSeconds)) continue;
            if (buff.ExpiresAtUnixSeconds <= fromUnix) Consider(0);
            else ConsiderUnix(buff.ExpiresAtUnixSeconds);
        }
        var inSoloActiveCombat = player is not PlayerAggregate { IsParticipationSessionContainer: true }
            && !player.Settings.QueuePaused
            && action is { Participation: null, Status: not ActionQueueStatus.Blocked, Expedition.Phase: CombatExpeditionPhase.Combat };
        var inSoloSearchOrRespawn = player is not PlayerAggregate { IsParticipationSessionContainer: true }
            && !player.Settings.QueuePaused
            && action is { Participation: null, Status: not ActionQueueStatus.Blocked }
            && (action.Expedition is
                {
                    Phase: CombatExpeditionPhase.InitialSearch or CombatExpeditionPhase.Search or CombatExpeditionPhase.Respawning
                }
                || (action.Expedition is null
                    && gameData.Actions.TryGet(action.Intent.ActionId, out var headActionDef)
                    && headActionDef.ExecutionKind is ActionExecutionKind.CombatEncounter or ActionExecutionKind.Dungeon or ActionExecutionKind.Tribulation));
        for (var i = 0; i < player.Settings.AutoUseSlots.Count; i++)
        {
            var slot = player.Settings.AutoUseSlots[i];
            if (!slot.Enabled) continue;
            ConsiderUnix(slot.CooldownUntilUnixSeconds);
            if ((inSoloActiveCombat || inSoloSearchOrRespawn)
                && slot.RemainingDurationSeconds > 1e-9
                && CombatActionRules.TryGetCombatSustainedSlot(player, gameData, i, out _, out var sustainedItem, out var sustainedConsumable)
                && (inSoloActiveCombat || CombatActionRules.IsWallClockSustainedItem(gameData, sustainedItem, sustainedConsumable)))
            {
                Consider(slot.RemainingDurationSeconds);
            }
        }
        foreach (var talismanCdUntil in player.Combat.TalismanCooldowns.Values)
        {
            if (ActionExecutionRules.IsInfiniteOrBeyondMaxUnixBoundary(talismanCdUntil)) continue;
            if (talismanCdUntil <= fromUnix + 1e-9) Consider(0);
            else ConsiderUnix(talismanCdUntil);
        }

        if (!double.IsFinite(best)) return null;
        var boundedSeconds = Math.Max(0, best);
        var maxRemainingSeconds = (DateTimeOffset.MaxValue - from).TotalSeconds;
        if (boundedSeconds >= maxRemainingSeconds) return DateTimeOffset.MaxValue;
        var candidate = from.AddSecondsExact(boundedSeconds);
        if (boundedSeconds > 0
            && (candidate <= from || (candidate - from).TotalSeconds + 1e-9 < boundedSeconds)
            && candidate < DateTimeOffset.MaxValue)
        {
            candidate = candidate.AddTicks(1);
        }
        return candidate;
    }

    /// <summary>
    /// 在无存活内存战斗对象时，从远征快照兜底扫描双方战内 Buff 到期、5 秒回复/阵法、1 秒威压/养剑术以及星陨等周期性效果，
    /// 将其下次触发时刻纳入可见边界估算，避免后台时钟跨过战内周期结算点。
    /// </summary>
    private static void ConsiderFallbackCombatEffects(
        IPlayerResourceContext player,
        IPlayerActionState action,
        CombatExpeditionState expedition,
        GameDataCatalog gameData,
        Action<double> consider)
    {
        var elapsed = expedition.BattleElapsedSeconds;
        var regenPending = false;
        var threatTickPending = false;

        void ScanBuffList(IReadOnlyList<CombatBuffState>? buffs)
        {
            if (buffs is null || buffs.Count == 0) return;
            for (var i = 0; i < buffs.Count; i++)
            {
                var buff = buffs[i];
                if (double.IsFinite(buff.ExpiresAtSeconds))
                    consider(Math.Max(0, buff.ExpiresAtSeconds - elapsed));
                if (buff.Stacks > 0 && IsFormationRegenBuff(buff.BuffId))
                    regenPending = true;
                if (buff.Stacks > 0 && buff.BuffId == CombatTraitRules.ShengjiZhanfangBuffId)
                    threatTickPending = true;
                if (buff.Effects is not { Count: > 0 } effects) continue;
                for (var j = 0; j < effects.Count; j++)
                {
                    var effect = effects[j];
                    if (effect.Value == 0) continue;
                    var info = BuffEffectRegistry.Info(effect.Channel);
                    if (info.TickGroup == BuffEffectTickGroup.Regen5s) regenPending = true;
                    else if (info.TickGroup == BuffEffectTickGroup.Tick1s) threatTickPending = true;
                }
            }
        }

        for (var i = 0; i < player.Buffs.Active.Count; i++)
        {
            var active = player.Buffs.Active[i];
            if (active.Stacks > 0 && IsFormationRegenBuff(active.BuffId))
                regenPending = true;
        }

        var playerState = expedition.PlayerState;
        ScanBuffList(playerState?.Buffs);
        var playerTraits = playerState is { Traits.Ids.Count: > 0 } ? playerState.Traits.Ids : player.Progression.TraitIds;
        if (CombatTraitRules.ContainsTrait(playerTraits, CombatTraitRules.XueqihuadunTraitId))
            regenPending = true;
        if (CombatTraitRules.ContainsTrait(playerTraits, CombatTraitRules.YangjianshuTraitId))
            threatTickPending = true;
        var playerAttrs = playerState is not null
            ? PlayerAttributeResolver.ResolveForCombat(player, gameData, playerState.Traits)
            : player.ResolveAttributes(gameData);
        if (playerAttrs.HpRegen != 0 || playerAttrs.MpRegen != 0)
            regenPending = true;
        if (expedition.PlayerHitpoints > 0
            && !(playerState?.StarfallTriggered ?? false)
            && elapsed < CombatEquipmentRules.XingyunTriggerAtSeconds - 1e-9
            && (playerAttrs.EquipmentPassives & EquipmentPassives.Xingyun) != 0)
        {
            consider(Math.Max(0, CombatEquipmentRules.XingyunTriggerAtSeconds - elapsed));
        }

        if (expedition.Allies is { Count: > 0 } allies)
        {
            var specMembers = action.Participation?.Spec?.Members;
            for (var i = 0; i < allies.Count; i++)
            {
                var ally = allies[i];
                ScanBuffList(ally.State.Buffs);
                if (CombatTraitRules.ContainsTrait(ally.State.Traits.Ids, CombatTraitRules.XueqihuadunTraitId))
                    regenPending = true;
                if (CombatTraitRules.ContainsTrait(ally.State.Traits.Ids, CombatTraitRules.YangjianshuTraitId))
                    threatTickPending = true;
                if (specMembers is not null && ally.MemberIndex >= 0 && ally.MemberIndex < specMembers.Count)
                {
                    var mStats = specMembers[ally.MemberIndex].Stats;
                    if (mStats.HpRegen != 0 || mStats.MpRegen != 0) regenPending = true;
                    if (ally.State.Hitpoints > 0
                        && !ally.State.StarfallTriggered
                        && elapsed < CombatEquipmentRules.XingyunTriggerAtSeconds - 1e-9
                        && (mStats.EquipmentPassives & EquipmentPassives.Xingyun) != 0)
                    {
                        consider(Math.Max(0, CombatEquipmentRules.XingyunTriggerAtSeconds - elapsed));
                    }
                }
            }
        }

        if (expedition.Enemies is { Count: > 0 } enemies)
        {
            var isTribulation = Systems.CombatActionRules.TryGetTribulation(expedition, out var tribPathId);
            if (expedition.PoJing is not null) threatTickPending = true;
            if (isTribulation)
            {
                // 天劫劫云自带每秒劫气消散与流光疾雷 1s 脉动；长生道途另含每 5s 固定真伤。
                threatTickPending = true;
                if (string.Equals(tribPathId, Domain.Player.JindanRules.PathChangsheng, StringComparison.Ordinal))
                    regenPending = true;
            }
            var isDungeon = gameData.Dungeons.TryGetValue(expedition.EncounterId, out var dungeon);
            var difficulty = action.Participation?.Spec?.Difficulty ?? action.Intent.Difficulty;
            var maxRealm = player.Progression.RealmLevel;
            if (action.Participation?.Spec is { Members.Count: > 0 } spec)
            {
                for (var m = 0; m < spec.Members.Count; m++)
                    if (spec.Members[m].RealmLevel > maxRealm) maxRealm = spec.Members[m].RealmLevel;
            }
            for (var i = 0; i < enemies.Count; i++)
            {
                var enemy = enemies[i];
                ScanBuffList(enemy.State.Buffs);
                if (CombatTraitRules.ContainsTrait(enemy.State.Traits.Ids, CombatTraitRules.XueqihuadunTraitId))
                    regenPending = true;
                if (CombatTraitRules.ContainsTrait(enemy.State.Traits.Ids, CombatTraitRules.YangjianshuTraitId))
                    threatTickPending = true;
                CombatMonsterDefinition? monster = isDungeon
                    ? gameData.ResolveDungeonMonster(dungeon!, enemy.EnemyId, difficulty, maxRealm)
                    : gameData.CombatMonsters.GetValueOrDefault(enemy.EnemyId);
                if (monster is null) continue;
                if (monster.Stats.HpRegen != 0 || monster.Stats.MpRegen != 0) regenPending = true;
                if (CombatTraitRules.ContainsTrait(monster.Stats.Traits, CombatTraitRules.XueqihuadunTraitId))
                    regenPending = true;
                if (CombatTraitRules.ContainsTrait(monster.Stats.Traits, CombatTraitRules.YangjianshuTraitId))
                    threatTickPending = true;
                if (enemy.State.Hitpoints > 0
                    && !enemy.State.StarfallTriggered
                    && elapsed < CombatEquipmentRules.XingyunTriggerAtSeconds - 1e-9
                    && (monster.Stats.EquipmentPassives & EquipmentPassives.Xingyun) != 0)
                {
                    consider(Math.Max(0, CombatEquipmentRules.XingyunTriggerAtSeconds - elapsed));
                }
            }
        }

        if (regenPending)
        {
            var nextRegenAt = (Math.Floor(elapsed / CombatBuffTickSystem.TickSeconds) + 1) * CombatBuffTickSystem.TickSeconds;
            consider(Math.Max(0, nextRegenAt - elapsed));
        }
        if (threatTickPending || !string.IsNullOrEmpty(player.Loadout.FabaoItemId))
        {
            var nextTickAt = (Math.Floor(elapsed / CombatBuffTickSystem.ThreatTickSeconds) + 1) * CombatBuffTickSystem.ThreatTickSeconds;
            consider(Math.Max(0, nextTickAt - elapsed));
        }
    }

    private static bool IsFormationRegenBuff(string? buffId)
        => buffId is "formation.tianlei"
            or "formation.xuesha"
            or "formation.gengjin"
            or "formation.fentian"
            or "formation.zhenyue";
}

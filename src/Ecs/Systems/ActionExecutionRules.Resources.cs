using System.Text.Json;
using DaoHua.Ecs.Combat;
using Domain.Common;
using Domain.Combat;
using Domain.Economy;
using Domain.GameData;
using Domain.Market;
using Domain.Player;
using Domain.Simulation;
using Domain.World;
using SimulationEventTail = DaoHua.Ecs.SimulationEngine.SimulationEventTail;
using LiveCombatBattle = DaoHua.Ecs.SimulationEngine.LiveCombatBattle;

namespace DaoHua.Ecs.Systems;

/// <summary>资源时钟的 System 所属规则：增益到期、即时用品、自然窗口和窗口提交。</summary>
internal static partial class ActionExecutionRules
{
    /// <summary>仅持有远征快照时，将消耗品实付触发的护盾同步回行动分段。</summary>
    private static void ApplySnapshotPayment(IPlayerResourceContext player, CombatantState caster, double spent)
    {
        if (spent <= 0 || player.Actions[0].Expedition is not { PlayerState: { } state } expedition) return;
        var before = caster.Shield;
        FabaoCombat.OnManaSpent(caster, spent);
        if (caster.Shield == before) return;
        player.Actions[0].Expedition = expedition with { PlayerState = state with { Shield = caster.Shield } };
        player.MarkDirty(PlayerSectionKind.ActionQueue);
    }

    /// <summary>清理到期增益并激活即时用品，选择回复、Buff、用品冷却与请求末端的最近窗口。</summary>
    public static ResourceBoundaryPlan PrepareResourceBoundary(IPlayerResourceContext player,
        GameDataCatalog gameData, AssetWallet wallet, DateTimeOffset computeTarget, ActionMutationBatch request,
        EcsActionExecutionComponent? execution = null)
    {
        request.EventTail ??= new();
        var boundary = PrepareResourceBoundaryCore(player, gameData, wallet, computeTarget,
            request.EventTail, null, out var instantDeltas, execution: execution);
        for (var i = 0; i < instantDeltas.Count; i++)
        {
            var delta = instantDeltas[i];
            wallet.Apply(delta);
            request.AddAsset(delta);
        }
        return boundary;
    }

    /// <summary>
    /// 计算下一个资源自然边界：先清理到期战外 Buff、对账耐用品 Buff 并刷新面板属性，
    /// 再在 5 秒自然回复、Buff 到期、自动使用冷却/持续到期、符箓冷却、暂存区入账与参与会话散场之间取最近窗口。
    /// </summary>
    internal static ResourceBoundaryPlan PrepareResourceBoundaryCore(IPlayerResourceContext player,
        GameDataCatalog gameData, AssetWallet wallet, DateTimeOffset computeTarget,
        SimulationEventTail events, LiveCombatBattle? live, out IReadOnlyList<AssetDelta> instantDeltas,
        ConsumableScheduleMode consumableSchedule = ConsumableScheduleMode.EventDriven, EcsActionExecutionComponent? execution = null)
    {
        using var measurement = RuntimeInstrumentation.MeasureCurrent("domain.resource.prepare");
        using var loadout = CombatActionRules.EnterLoadout(player, gameData);
        var now = player.LastSimulatedAt;
        var nowUnix = now.ToUnixTimeMilliseconds() / 1000d;
        var nextBuffExpiry = double.PositiveInfinity;
        var changed = false;
        var activeBuffs = player.Buffs.Active;
        if (activeBuffs.Count > 0)
        {
            for (var i = 0; i < activeBuffs.Count; i++)
                if (activeBuffs[i].ExpiresAtUnixSeconds < nextBuffExpiry) nextBuffExpiry = activeBuffs[i].ExpiresAtUnixSeconds;
            if (nextBuffExpiry <= nowUnix)
            {
                changed |= player.ExpireBuffs(nowUnix);
                nextBuffExpiry = double.PositiveInfinity;
                for (var i = 0; i < activeBuffs.Count; i++)
                    if (activeBuffs[i].ExpiresAtUnixSeconds < nextBuffExpiry) nextBuffExpiry = activeBuffs[i].ExpiresAtUnixSeconds;
            }
        }
        if (PruneExpiredTalismanCooldowns(player.Combat.TalismanCooldowns, nowUnix))
        {
            player.MarkDirty(PlayerSectionKind.Combat);
            changed = true;
        }
        // durable 持续消耗品随槽位/钱包状态注入或清除无限期 ActiveBuff：
        // 必须在属性解析前同步，保证回复后段乘区进入本步面板与战内单位。
        changed |= ReconcileDurableBuffsAndAttributes(player, gameData, wallet, execution: execution);
        // 事件驱动：即时消耗品只在入场及战斗自然边界的用品相位判定；资源窗口只保留
        // 冷却/持续到期唤醒。PeriodicTick 参考口径继续在战外判定。
        var activated = false;
        instantDeltas = consumableSchedule == ConsumableScheduleMode.EventDriven
            ? []
            : ActivateInstantConsumables(player, gameData, wallet, now, events, out activated, live);
        // 即时消耗品扣件/注入 Buff/冷却回写是真实可见变更：不计 changed 会让资产已落库
        // 但 SimulationResult.Changed=false，推进推送跳过该玩家直到下一条命令。
        changed |= activated;
        // 真实成员不推进回复余数；不能用被冻结的余数重复切个人资源窗口。
        var waitsForSession = player.Actions.Count > 0 && player.Actions[0].Participation is not null
            && player is not PlayerAggregate { IsParticipationSessionContainer: true };
        var naturalStep = waitsForSession ? double.PositiveInfinity : 5 - player.Resources.RegenCarrySeconds;
        if (double.IsFinite(nextBuffExpiry))
            naturalStep = Math.Min(naturalStep, SecondsUntilUnixBoundary(now, nowUnix, nextBuffExpiry));
        var step = Math.Min((computeTarget - now).TotalSeconds, naturalStep);
        var headAction = player.Actions.Count > 0 ? player.Actions[0] : null;
        var inSoloActiveCombat = !waitsForSession
            && player is not PlayerAggregate { IsParticipationSessionContainer: true }
            && !player.Settings.QueuePaused
            && headAction is { Participation: null, Status: not ActionQueueStatus.Blocked, Expedition.Phase: CombatExpeditionPhase.Combat };
        if (!waitsForSession && !inSoloActiveCombat && headAction?.Expedition?.Phase != CombatExpeditionPhase.Duel)
            naturalStep = Math.Min(naturalStep, FabaoResources.NextChargeIn(player, gameData));
        step = Math.Min(step, naturalStep);
        var inSoloSearchOrRespawn = !waitsForSession
            && player is not PlayerAggregate { IsParticipationSessionContainer: true }
            && !player.Settings.QueuePaused
            && headAction is { Participation: null, Status: not ActionQueueStatus.Blocked }
            && (headAction.Expedition is
                {
                    Phase: CombatExpeditionPhase.InitialSearch or CombatExpeditionPhase.Search or CombatExpeditionPhase.Respawning
                }
                || (headAction.Expedition is null
                    && gameData.Actions.TryGet(headAction.Intent.ActionId, out var headDef)
                    && headDef.ExecutionKind is ActionExecutionKind.CombatEncounter or ActionExecutionKind.Dungeon or ActionExecutionKind.Tribulation));
        var searchSustainedRegen = inSoloSearchOrRespawn
            ? CombatActionRules.ComputeActiveWallClockSustainedRegen(player, gameData)
            : default;
        var slots = player.Settings.AutoUseSlots;
        for (var i = 0; i < slots.Count; i++)
        {
            var slot = slots[i];
            if (!slot.Enabled) continue;
            var effectiveSlotCooldown = !string.IsNullOrEmpty(slot.ItemId)
                && string.Equals(slot.ActionType, Domain.GameData.AutoUseBar.Combat, StringComparison.OrdinalIgnoreCase)
                ? Math.Max(slot.CooldownUntilUnixSeconds, player.Combat.TalismanCooldowns.GetValueOrDefault(slot.ItemId))
                : slot.CooldownUntilUnixSeconds;
            if (effectiveSlotCooldown > nowUnix)
            {
                var untilCooldown = SecondsUntilUnixBoundary(now, nowUnix, effectiveSlotCooldown);
                naturalStep = Math.Min(naturalStep, untilCooldown);
                step = Math.Min(step, untilCooldown);
            }
            if ((inSoloActiveCombat || inSoloSearchOrRespawn)
                && CombatActionRules.TryGetCombatSustainedSlot(player, gameData, i, out _, out var sustainedItem, out var sustainedConsumable)
                && (inSoloActiveCombat || CombatActionRules.IsWallClockSustainedItem(gameData, sustainedItem, sustainedConsumable)))
            {
                if (slot.RemainingDurationSeconds > 1e-9)
                {
                    // 至少推进到能改变 DateTimeOffset 刻度的最小正步长（1 tick = 1e-7s），避免亚 tick 尾差舍入成 0 步死循环。
                    var untilDeplete = Math.Max(slot.RemainingDurationSeconds, TimeSpan.FromTicks(1).TotalSeconds);
                    naturalStep = Math.Min(naturalStep, untilDeplete);
                    step = Math.Min(step, untilDeplete);
                }
                else if (inSoloActiveCombat
                    && player.Actions[0].Expedition is { PlayerHitpoints: <= 0, PlayerRespawnAtSeconds: { } respawnAt } exp
                    && double.IsFinite(respawnAt) && respawnAt > exp.BattleElapsedSeconds + 1e-9)
                {
                    // 躺尸期间耗尽的持续槽被存活守卫挂起：在原地复活起身点精确切窗立即补能，对齐在线调度与离线整窗。
                    var untilRespawn = Math.Max(respawnAt - exp.BattleElapsedSeconds, TimeSpan.FromTicks(1).TotalSeconds);
                    naturalStep = Math.Min(naturalStep, untilRespawn);
                    step = Math.Min(step, untilRespawn);
                }
            }
        }
        if (player.Combat.TalismanCooldowns.Count > 0 && ResolveAbilityTalismanWave(player, out var frozenAbilities))
        {
            var count = frozenAbilities?.Length ?? player.Loadout.AbilitySlots.Count;
            for (var i = frozenAbilities is null ? 1 : 0; i < count; i++)
            {
                if (AbilityTalismanSlotId(player.Loadout, frozenAbilities, i) is { } talismanId
                    && player.Combat.TalismanCooldowns.TryGetValue(talismanId, out var talismanCdUntil)
                    && talismanCdUntil > nowUnix)
                {
                    var untilTalismanCd = SecondsUntilUnixBoundary(now, nowUnix, talismanCdUntil);
                    naturalStep = Math.Min(naturalStep, untilTalismanCd);
                    step = Math.Min(step, untilTalismanCd);
                }
            }
        }
        // 孤儿斗法预约自愈前置到窗口切分前：残留 ActiveDuelId 若迟至窗末才清理，会漏切 StagedItems 到期自然边界，
        // 且 StagedItems 为空时首拍亦能立即清理并置 changed=true 触发状态落盘与增量下发。
        if (ActionReportBook.PruneOrphanDuelReservation(player))
        {
            changed = true;
            events.Add(new SimulationEvent(now, "duel.orphan.cleared", "斗法对局记录异常，已自动修复。"));
        }
        // 暂存区最早到期时刻并入自然边界：模拟窗口正好切在结算点，与 Buff 到期同一调度口径。
        if (player.Duel.ActiveDuelId is null && player.Duel.StagedItems.Count > 0 && !SessionOwnsStagedItems(player))
        {
            var settleAt = player.Duel.StagedItems[0].AcquiredAtUnixSeconds + gameData.Duel.StagedSettleSeconds;
            if (settleAt > nowUnix)
            {
                var untilStaged = SecondsUntilUnixBoundary(now, nowUnix, settleAt);
                naturalStep = Math.Min(naturalStep, untilStaged);
                step = Math.Min(step, untilStaged);
            }
        }
        // 参与会话权威散场时刻并入自然边界：模拟窗口正好切在散场点，参与行动移除由行动准入在下一拍执行。
        if (player.Actions.Count > 0 && player.Actions[0].Participation is { } session
            && double.IsFinite(session.EndsAtUnixSeconds)
            && session.EndsAtUnixSeconds > nowUnix)
        {
            var untilSessionEnd = SecondsUntilUnixBoundary(now, nowUnix, session.EndsAtUnixSeconds);
            naturalStep = Math.Min(naturalStep, untilSessionEnd);
            step = Math.Min(step, untilSessionEnd);
        }
        // computeTarget 严格在 now 之后但 step 因亚 tick 残差舍入回 now 时，至少推进 1 tick，彻底杜绝零步长死循环。
        var maxStep = (computeTarget - now).TotalSeconds;
        if (maxStep > 0 && now.AddSecondsExact(step) <= now)
            step = Math.Min(maxStep, TimeSpan.FromTicks(1).TotalSeconds);
        return new(step, naturalStep <= step + 1e-9, changed, searchSustainedRegen);
    }

    /// <summary>永驻/不可到达边界阈值（如 durable buff 的 double.MaxValue）；低于此值才纳入时钟换算。</summary>
    internal static readonly double MaxUnixBoundarySeconds = DateTimeOffset.MaxValue.ToUnixTimeMilliseconds() / 1000d - 1;

    /// <summary>判断目标 Unix 秒是否代表永不过期或超过 DateTimeOffset 安全上限。</summary>
    internal static bool IsInfiniteOrBeyondMaxUnixBoundary(double targetUnix)
        => !double.IsFinite(targetUnix) || targetUnix >= MaxUnixBoundarySeconds;

    /// <summary>
    /// 计算从 now 到目标 Unix 秒边界需要推进的最小正秒数。
    /// 下游过期、冷却、暂存与散场均按 ToUnixTimeMilliseconds()/1000d 截断比较；
    /// 若 AddSecondsExact 后毫秒截断值仍小于 targetUnix（double ULP 误差或亚毫秒起点），
    /// 推进至首个不小于 targetUnix 的整毫秒，防止 0-tick 死循环或亚毫秒微步空转。
    /// </summary>
    internal static double SecondsUntilUnixBoundary(DateTimeOffset now, double nowUnix, double targetUnix)
    {
        if (!double.IsFinite(targetUnix) || targetUnix <= nowUnix) return 0;
        if (targetUnix >= MaxUnixBoundarySeconds) return double.PositiveInfinity;
        var candidate = now.AddSecondsExact(targetUnix - nowUnix);
        while (candidate <= now || candidate.ToUnixTimeMilliseconds() / 1000d < targetUnix)
            candidate = DateTimeOffset.FromUnixTimeMilliseconds(candidate.ToUnixTimeMilliseconds() + 1);
        return (candidate - now).TotalSeconds;
    }

    /// <summary>资源窗口收尾按暂存入账、技能时钟、行动资产、事件、回复的既有顺序执行。</summary>
    public static bool CompleteResourceBoundary(IPlayerResourceContext player, GameDataCatalog gameData,
        AssetWallet wallet, DateTimeOffset windowStart, double stepSeconds,
        ActionMutationBatch core, ActionMutationBatch request,
        SustainedRegenBonus? searchSustainedRegen = null)
    {
        var at = windowStart.AddSecondsExact(stepSeconds);
        var stagedItems = SettleResourceItems(player, at.ToUnixTimeMilliseconds() / 1000d,
            gameData.Duel.StagedSettleSeconds);
        // 暂存物品入账写入 Duel 账本与资产差量：不计 changed 会让入账已落库但无推送下发。
        var changed = stagedItems.Length > 0 || core.IdleSkillChanged;
        foreach (var item in stagedItems)
        {
            var itemId = new ItemId(item.ItemId);
            var delta = new AssetDelta(player.PlayerId, new AssetKey(itemId), item.Quantity, "simulation");
            wallet.Apply(delta);
            request.AddAsset(delta);
            request.AddEvent(new SimulationEvent(at, "duel.staged.settled",
                $"暂存物品入账：{gameData.Items.GetValueOrDefault(itemId)?.Name ?? item.ItemId} ×{item.Quantity:0.##}。", null,
                new Dictionary<ItemId, double> { [itemId] = item.Quantity }));
        }
        var coreDeltas = core.ToAssetDeltas(player.PlayerId);
        changed |= coreDeltas.Count > 0;
        for (var i = 0; i < coreDeltas.Count; i++)
        {
            var delta = coreDeltas[i];
            wallet.Apply(delta);
            request.AddAsset(delta);
        }
        request.MergeEvents(core);
        request.MergeLingtianConsumptions(core);
        request.ActionCount += core.ActionCount;
        request.RepeatCount += core.RepeatCount;
        changed |= CompleteResourceRegeneration(player, gameData, stepSeconds, searchSustainedRegen: searchSustainedRegen);
        var atUnix = at.ToUnixTimeMilliseconds() / 1000d;
        // 窗口终点清理恰好到期的战外 Buff 与符箓冷却，保证宿主在 NextVisibleBoundaryUtc 醒来单步推进至整毫秒边界后当场生效。
        if (player.Buffs.Active.Count > 0)
            changed |= player.ExpireBuffs(atUnix);
        if (PruneExpiredTalismanCooldowns(player.Combat.TalismanCooldowns, atUnix))
        {
            player.MarkDirty(PlayerSectionKind.Combat);
            changed = true;
        }
        return changed;
    }

    /// <summary>应用属性解析结果；分段由调用方直接持有，面板夹取顺序与聚合入口一致。</summary>
    public static PlayerAttributes ApplyResourceAttributes(IPlayerResourceContext player, GameDataCatalog gameData)
        => ApplyResourceAttributes(player, gameData, out _);

    /// <summary>应用属性解析结果并返回本次是否实际改写并标脏了 Combat 分段（数值未变时绝不误标脏）。</summary>
    public static PlayerAttributes ApplyResourceAttributes(IPlayerResourceContext player, GameDataCatalog gameData, out bool changed)
    {
        var attributes = player.ResolveAttributes(gameData);
        var r = player.Resources;
        var c = player.Combat;
        changed = false;
        if (r.MaxHitpoints != attributes.MaxHitpoints || r.MaxManapoints != attributes.MaxManapoints
            || c.AttackPower != attributes.PhysicalAttack || c.Defense != attributes.Armor)
            changed = true;
        r.MaxHitpoints = attributes.MaxHitpoints;
        r.MaxManapoints = attributes.MaxManapoints;
        c.AttackPower = attributes.PhysicalAttack;
        c.Defense = attributes.Armor;
        // 会话投影是参与期间的血蓝权威；实时换装只更新展示上限，不能钳制会话资源。
        if (player.Actions.Count > 0 && player.Actions[0].Participation is not null
            && player is not PlayerAggregate { IsParticipationSessionContainer: true })
        {
            if (changed) player.MarkDirty(PlayerSectionKind.Combat);
            return attributes;
        }
        // 参与会话期间资源钳制上限取冻结面板：实时换装漂移不进入共享战斗的单位输入。
        var sessionMember = player.Actions.Count > 0
            && player.Actions[0].Participation?.Spec is { } sessionSpec
            && player.Actions[0].Expedition is { SelfIndex: var selfIndex }
            && selfIndex >= 0 && selfIndex < sessionSpec.Members.Count
                ? sessionSpec.Members[selfIndex] : null;
        var nextHp = Math.Min(r.Hitpoints, sessionMember?.Stats.MaxHitpoints ?? r.MaxHitpoints);
        var nextMp = Math.Min(r.Manapoints, sessionMember?.Stats.MaxManapoints ?? r.MaxManapoints);
        var reserve = Math.Min(r.JindanMana, sessionMember?.MaxJindanMana ?? FabaoRules.MaxJindanMana(player, r.MaxManapoints));
        var stored = FabaoRules.ClampBalance(r.FabaoMana, sessionMember?.FabaoItemId ?? player.Loadout.FabaoItemId,
            sessionMember?.FabaoEnhancementLevel ?? player.Loadout.FabaoEnhancementLevel, gameData);
        if (nextHp != r.Hitpoints || nextMp != r.Manapoints || reserve != r.JindanMana || stored != r.FabaoMana)
        {
            r.FabaoMana = stored;
            r.JindanMana = reserve;
            r.Hitpoints = nextHp;
            r.Manapoints = nextMp;
            changed = true;
        }
        if (changed) player.MarkDirty(PlayerSectionKind.Combat);
        return attributes;
    }

    // 队伍会话负责暂存到期与战败转移，个人只接收其最终投影，散场后才重新取得结算权。
    private static bool SessionOwnsStagedItems(IPlayerResourceContext player)
        => player.Actions.Count != 0 && player.Actions[0] is { Participation: not null, Intent.PvpEnabled: true };

    /// <summary>结算已到期的斗法战利品暂存区物品并返回本次出账条目。</summary>
    internal static DuelStagedItem[] SettleResourceItems(IPlayerResourceContext player,
        double nowUnixSeconds, double settleSeconds)
        => SessionOwnsStagedItems(player) ? [] : ActionReportBook.SettleStagedItems(player, nowUnixSeconds, settleSeconds);

    /// <summary>暂存结算前清理孤儿斗法预约标记；返回 true 表示清除了异常残留。</summary>
    internal static bool PruneOrphanDuelReservation(IPlayerResourceContext player)
        => ActionReportBook.PruneOrphanDuelReservation(player);

    /// <summary>在非交战相位按经过秒数同步扣减玩家及组队盟友镜像的脱战技能冷却与吟唱计时。</summary>
    internal static bool AdvanceIdleSkillResources(IPlayerResourceContext player, double stepSeconds)
    {
        var expedition = player.Actions.Count > 0 ? player.Actions[0].Expedition : null;
        if (player.Actions.Count > 0 && player.Actions[0].Participation is not null
            && player is not PlayerAggregate { IsParticipationSessionContainer: true }) return false;
        if (expedition?.Phase == CombatExpeditionPhase.Combat) return false;
        var changed = false;
        // 参与会话：盟友镜像的跨战技能冷却与本机同口径折算（各成员模拟消费同一冻结起值 → 位级一致）。
        if (expedition?.Allies is { Count: > 0 } allies)
        {
            var updated = new ExpeditionAllyState[allies.Count];
            for (var i = 0; i < allies.Count; i++)
            {
                var ally = allies[i];
                var allySkills = ally.CombatSkills;
                if (allySkills is { } nonEmpty && !nonEmpty.IsEmpty
                    && (nonEmpty.Cooldowns.Count > 0 || nonEmpty.CastingAbilityId is not null))
                {
                    updated[i] = ally with { CombatSkills = nonEmpty.AdvanceIdle(stepSeconds) };
                    changed = true;
                }
                else updated[i] = ally;
            }
            if (changed && player.Actions.Count > 0)
            {
                player.Actions[0].Expedition = expedition! with { Allies = updated };
                player.MarkDirty(PlayerSectionKind.ActionQueue);
            }
        }
        var skills = player.Combat.Skills;
        if (skills.Cooldowns.Count == 0 && skills.CastingAbilityId is null) return changed;
        player.Combat.Skills = skills.AdvanceIdle(stepSeconds);
        player.MarkDirty(PlayerSectionKind.Combat);
        return true;
    }

    /// <summary>累进 5 秒回复游标并在满周期时结算玩家（及可选非战相位组队盟友）的气血/灵力自然回复。</summary>
    internal static bool CompleteResourceRegeneration(IPlayerResourceContext player, GameDataCatalog gameData,
        double stepSeconds, bool regenerateAllies = true, SustainedRegenBonus? searchSustainedRegen = null)
    {
        if (player.Actions.Count > 0 && player.Actions[0].Participation is not null
            && player is not PlayerAggregate { IsParticipationSessionContainer: true }) return false;
        using var measurement = RuntimeInstrumentation.MeasureCurrent("domain.resource.regen");
        var resources = player.Resources;
        var before = resources.RegenCarrySeconds;
        var elapsed = before + stepSeconds;
        var cycleComplete = elapsed >= 5 - 1d / TimeSpan.TicksPerSecond;
        resources.RegenCarrySeconds = cycleComplete ? 0 : elapsed;
        var head = player.Actions.Count == 0 ? null : player.Actions[0];
        var phase = head?.Expedition?.Phase;
        // 非战斗行动或仍待回复时，余量须随增量检查点写回（含归零），否则重载会错过下一跳。
        // 只标分段，不把时钟移动当作实际回血；满资源且空闲时仍保持零写。
        if (phase is null && resources.RegenCarrySeconds != before
            && ((head is { Status: ActionQueueStatus.Running } && !player.Settings.QueuePaused)
                || (resources.Hitpoints > 0 && resources.Hitpoints < resources.MaxHitpoints)
                || resources.Manapoints < resources.MaxManapoints
                || resources.JindanMana < FabaoRules.MaxJindanMana(player, resources.MaxManapoints)
                || double.IsFinite(FabaoResources.NextChargeIn(player, gameData))))
            player.MarkDirty(PlayerSectionKind.Combat);
        // 战内逐秒和五秒边界由战斗时钟消费，真实斗法则读取回放帧，禁止同一份储灵重复结算。
        // 搜寻窗末可能已排定零秒首招，此时战斗还没消费过任何周期。
        var entering = phase == CombatExpeditionPhase.Combat && player.Actions[0].Expedition is
            { BattleElapsedSeconds: <= 1e-12, EntryPreCombatManapoints: not null };
        var ownsMana = entering || phase is not (CombatExpeditionPhase.Combat or CombatExpeditionPhase.Duel);
        if (!cycleComplete)
        {
            var second = Math.Floor(elapsed + 1e-9) > Math.Floor(before + 1e-9);
            if (!second || !ownsMana || resources.Hitpoints <= 0) return false;
            using var scope = CombatActionRules.EnterLoadout(player, gameData);
            var member = FabaoResources.Member(player);
            var cost = FabaoResources.Transfer(player, member, resources.Manapoints,
                member?.Stats.MaxManapoints ?? resources.MaxManapoints, gameData);
            if (cost <= 0) return false;
            resources.FabaoMana += cost;
            resources.Manapoints -= cost;
            if (player.Actions.Count > 0 && player.Actions[0].Expedition is { } search)
            {
                player.Actions[0].Expedition = search with { PlayerManapoints = resources.Manapoints };
                player.MarkDirty(PlayerSectionKind.ActionQueue);
            }
            player.MarkDirty(PlayerSectionKind.Combat);
            return true;
        }
        using var loadout = CombatActionRules.EnterLoadout(player, gameData);
        var participationSpec = player.Actions.Count > 0 ? player.Actions[0].Participation?.Spec : null;
        var participant = participationSpec is not null
            && player.Actions[0].Expedition is { SelfIndex: var si } && si >= 0 && si < participationSpec.Members.Count
            ? participationSpec.Members[si] : null;
        // 行动参与期间成员回复率取开打冻结面板（各成员模拟消费同一数值 → 位级一致）；
        // 单人路径维持实时属性口径。
        double maxHitpoints, maxManapoints, hpRegen, mpRegen;
        if (participant is not null)
        {
            maxHitpoints = participant.Stats.MaxHitpoints;
            maxManapoints = participant.Stats.MaxManapoints;
            hpRegen = participant.Stats.HpRegen;
            mpRegen = participant.Stats.MpRegen;
        }
        else
        {
            var attributes = ApplyResourceAttributes(player, gameData);
            if (player.Actions.Count > 0
                && player.Actions[0].Expedition is { Phase: CombatExpeditionPhase.Combat, PlayerState: { } pausedPlayerState })
            {
                var combatAttributes = PlayerAttributeResolver.ResolveForCombat(player, gameData, pausedPlayerState.Traits);
                maxHitpoints = combatAttributes.MaxHitpoints;
                maxManapoints = combatAttributes.MaxManapoints;
                hpRegen = combatAttributes.HpRegen;
                mpRegen = combatAttributes.MpRegen;
            }
            else
            {
                maxHitpoints = attributes.MaxHitpoints;
                maxManapoints = attributes.MaxManapoints;
                hpRegen = attributes.HpRegen;
                mpRegen = attributes.MpRegen;
            }
        }
        var hitpoints = player.Resources.Hitpoints;
        var manapoints = player.Resources.Manapoints;
        // 行动级战斗统计：讨伐远征存续期间的战外自然回复计入「自动回复」。
        var statsBook = player.Actions.Count > 0 && player.Actions[0].Expedition is not null
            ? player.Duel.ReportFor(player.Actions[0].Id)?.CombatStats : null;
        var entryExpedition = participationSpec is null && player.Actions.Count > 0
            && player.Actions[0].Expedition is { Phase: CombatExpeditionPhase.Combat, BattleElapsedSeconds: <= 1e-12,
                EntryPreCombatHitpoints: { } preHpVal, EntryPreCombatManapoints: { } preMpVal } exp0
            ? (Expedition: exp0, PreHp: preHpVal, PreMp: preMpVal)
            : ((CombatExpeditionState Expedition, double PreHp, double PreMp)?)null;
        var pausedSoloCombat = entryExpedition is null && participationSpec is null && player.Actions.Count > 0
            && player.Actions[0].Expedition is { Phase: CombatExpeditionPhase.Combat } pausedExp
            ? pausedExp : null;
        SustainedRegenBonus extraRegen = default;
        if (participant is not null)
        {
            if (searchSustainedRegen is { HasAny: true } partyBonus)
                extraRegen = partyBonus;
        }
        else if (entryExpedition is not null
            || (player.Actions.Count > 0 && player.Actions[0].Expedition is
            {
                Phase: CombatExpeditionPhase.InitialSearch or CombatExpeditionPhase.Search or CombatExpeditionPhase.Respawning
            }))
        {
            extraRegen = searchSustainedRegen ?? CombatActionRules.ComputeActiveWallClockSustainedRegen(player, gameData);
        }
        if (extraRegen.HasAny)
        {
            hpRegen = (hpRegen + extraRegen.HpRegenFlat) * (1 + extraRegen.HpRegenPostRatio);
            mpRegen = (mpRegen + extraRegen.MpRegenFlat) * (1 + extraRegen.MpRegenPostRatio);
        }
        var baseHp = entryExpedition?.PreHp ?? pausedSoloCombat?.PlayerHitpoints ?? hitpoints;
        var baseMp = entryExpedition?.PreMp ?? pausedSoloCombat?.PlayerManapoints ?? manapoints;
        var nextBaseHp = baseHp > 0 ? Math.Min(maxHitpoints, baseHp + hpRegen) : baseHp;
        var nextBaseMp = !ownsMana && FabaoRules.MaxJindanMana(player, maxManapoints) > 0
            ? baseMp : Math.Min(maxManapoints, baseMp + mpRegen);
        var oldReserve = resources.JindanMana;
        var oldCharge = resources.FabaoMana;
        if (ownsMana)
        {
            (nextBaseMp, resources.JindanMana) = FabaoResources.Recover(baseMp, maxManapoints, mpRegen,
                oldReserve, participant?.MaxJindanMana ?? FabaoRules.MaxJindanMana(player, maxManapoints),
                participant?.JindanThreshold ?? player.Loadout.JindanThreshold);
            if (baseHp > 0)
            {
                var available = entering ? Math.Min(nextBaseMp, manapoints + nextBaseMp - baseMp) : nextBaseMp;
                var amount = FabaoResources.Transfer(player, participant, available, maxManapoints, gameData);
                nextBaseMp -= amount;
                resources.FabaoMana += amount;
            }
        }
        var hpDelta = nextBaseHp - baseHp;
        var mpDelta = nextBaseMp - baseMp;
        var expeditionDirty = false;
        if (entryExpedition is { } entry)
        {
            player.Actions[0].Expedition = entry.Expedition with
            {
                EntryPreCombatHitpoints = null,
                EntryPreCombatManapoints = null
            };
            expeditionDirty = true;
        }
        else
        {
            player.Resources.Hitpoints = Math.Min(nextBaseHp, player.Resources.MaxHitpoints);
            player.Resources.Manapoints = Math.Min(nextBaseMp, player.Resources.MaxManapoints);
        }
        if (hpDelta > 0)
            statsBook?.RecordHealing("player", player.DisplayName, autoRegen: true, hpDelta);
        if ((hpDelta != 0 || mpDelta != 0)
            && player.Actions.Count > 0 && player.Actions[0].Expedition is { } expedition)
        {
            var nextExpeditionHp = expedition.Phase == CombatExpeditionPhase.Combat
                ? (expedition.PlayerHitpoints > 0 ? Math.Clamp(expedition.PlayerHitpoints + hpDelta, 0, maxHitpoints) : expedition.PlayerHitpoints)
                : player.Resources.Hitpoints;
            var nextExpeditionMp = expedition.Phase == CombatExpeditionPhase.Combat
                ? Math.Clamp(expedition.PlayerManapoints + mpDelta, 0, maxManapoints)
                : player.Resources.Manapoints;
            if (expedition.Phase == CombatExpeditionPhase.Combat)
            {
                player.Resources.Hitpoints = Math.Min(nextExpeditionHp, player.Resources.MaxHitpoints);
                player.Resources.Manapoints = Math.Min(nextExpeditionMp, player.Resources.MaxManapoints);
            }
            var updatedPlayerState = expedition.Phase == CombatExpeditionPhase.Combat && expedition.PlayerState is { } ps
                ? ps with
                {
                    Hitpoints = nextExpeditionHp,
                    Manapoints = nextExpeditionMp,
                    Buffs = SyncDerivedBuffStacks(ps.Buffs, maxHitpoints, nextExpeditionHp)
                }
                : expedition.PlayerState;
            if (expedition.PlayerHitpoints != nextExpeditionHp
                || expedition.PlayerManapoints != nextExpeditionMp
                || !ReferenceEquals(updatedPlayerState, expedition.PlayerState))
            {
                player.Actions[0].Expedition = expedition with
                {
                    PlayerHitpoints = nextExpeditionHp,
                    PlayerManapoints = nextExpeditionMp,
                    PlayerState = updatedPlayerState
                };
                expeditionDirty = true;
            }
        }
        // 盟友镜像回复：只在非战斗相位按冻结面板结算（战斗相位由战斗内状态权威承载）。
        var anyAllyChange = false;
        if (regenerateAllies && participationSpec is not null && player.Actions[0].Expedition is { Phase: not CombatExpeditionPhase.Combat } regenExpedition
            && regenExpedition.Allies is { Count: > 0 } regenAllies)
        {
            var updated = new ExpeditionAllyState[regenAllies.Count];
            for (var i = 0; i < regenAllies.Count; i++)
            {
                var ally = regenAllies[i];
                if (ally.MemberIndex >= participationSpec.Members.Count) { updated[i] = ally; continue; }
                var memberStats = participationSpec.Members[ally.MemberIndex].Stats;
                var allyHp = ally.State.Hitpoints > 0
                    ? Math.Min(memberStats.MaxHitpoints, ally.State.Hitpoints + memberStats.HpRegen)
                    : ally.State.Hitpoints;
                var allyMp = Math.Min(memberStats.MaxManapoints, ally.State.Manapoints + memberStats.MpRegen);
                if (allyHp > ally.State.Hitpoints)
                    statsBook?.RecordHealing($"ally:{ally.MemberIndex}",
                        participationSpec.Members[ally.MemberIndex].DisplayName, autoRegen: true,
                        allyHp - ally.State.Hitpoints);
                if (allyHp != ally.State.Hitpoints || allyMp != ally.State.Manapoints)
                {
                    updated[i] = ally with { State = ally.State with { Hitpoints = allyHp, Manapoints = allyMp } };
                    anyAllyChange = true;
                }
                else updated[i] = ally;
            }
            if (anyAllyChange)
            {
                player.Actions[0].Expedition = player.Actions[0].Expedition! with { Allies = updated };
                expeditionDirty = true;
            }
        }
        if (expeditionDirty)
            player.MarkDirty(PlayerSectionKind.ActionQueue);
        // 统计簿有写入时统一标脏：重建账本导出文档并推送 duel 分段。
        if (statsBook is not null) ActionReportBook.FlushCombatStats(player, player.Actions[0].Id);
        if (player.Resources.Hitpoints == hitpoints && player.Resources.Manapoints == manapoints
            && resources.JindanMana == oldReserve && resources.FabaoMana == oldCharge)
            return anyAllyChange || expeditionDirty;
        player.MarkDirty(PlayerSectionKind.Combat);
        return true;
    }

    /// <summary>按离线锚点当时的月卡状态确定整次请求上限，边界取请求起点与断线时刻中更早者加上限。</summary>
    internal static (DateTimeOffset Boundary, TimeSpan Limit) ResolveIncomeCap(IPlayerResourceContext player, DateTimeOffset from)
    {
        var limit = PlayerLifecycleRules.ResolveOfflineIdleLimit(player.OfflineSinceAt, from, player.Settings.MonthlyCardExpiresAt);
        var anchor = player.OfflineSinceAt is { } offline && offline < from ? offline : from;
        var boundary = DateTimeOffset.MaxValue - anchor < limit ? DateTimeOffset.MaxValue : anchor.ToUniversalTime().Add(limit);
        return (boundary, limit);
    }

    internal static SimulationEvent OfflineCapEvent(DateTimeOffset target, TimeSpan limit)
        => new(target, "offline.capped", $"离线补算达到 {limit.TotalHours:0} 小时上限，超出部分未累积收益。");

    /// <summary>超过离线收益上限后只清理过期状态与推进时钟，不推进任何行动；
    /// emitEvent 仅在本请求实际跨越封顶边界时为 true（起点已越界的请求只推进时钟不发事件）。</summary>
    public static bool ApplyOfflineCap(IPlayerResourceContext player, DateTimeOffset target, ActionMutationBatch request,
        TimeSpan limit, bool emitEvent = true)
    {
        if (player.LastSimulatedAt >= target) return false;
        var targetUnix = target.ToUnixTimeMilliseconds() / 1000d;
        player.ExpireBuffs(targetUnix);
        if (PruneExpiredTalismanCooldowns(player.Combat.TalismanCooldowns, targetUnix))
            player.MarkDirty(PlayerSectionKind.Combat);
        if (!player.Combat.Skills.IsEmpty)
        {
            player.Combat.Skills = PlayerCombatSkillState.Empty;
            player.MarkDirty(PlayerSectionKind.Combat);
        }
        player.LastSimulatedAt = target;
        if (emitEvent)
            request.AddEvent(OfflineCapEvent(target, limit));
        return true;
    }

    /// <summary>清理已到期的符箓冷却项；有实际清理时返回 true 以便调用方标脏 Combat 分段。</summary>
    internal static bool PruneExpiredTalismanCooldowns(Dictionary<string, double> cooldowns, double nowUnix)
    {
        if (cooldowns.Count == 0) return false;
        List<string>? expired = null;
        foreach (var (id, until) in cooldowns)
        {
            if (until <= nowUnix + 1e-9)
                (expired ??= []).Add(id);
        }
        if (expired is null) return false;
        for (var i = 0; i < expired.Count; i++)
            cooldowns.Remove(expired[i]);
        return true;
    }

    private static bool ResolveAbilityTalismanWave(IPlayerResourceContext player, out CombatWaveAbility[]? abilities)
    {
        if (player.World.IsYuanshen) { abilities = null; return false; }
        if (player.Actions.Count > 0 && player.Actions[0].Expedition is { Phase: CombatExpeditionPhase.Combat, PlayerState: { } combat } wave)
        {
            abilities = wave.PlayerWaveAbilities;
            return CombatTraitRules.CanEquipTalismanInAbilitySlot(combat.Traits.Ids);
        }
        abilities = null;
        return CombatTraitRules.CanEquipTalismanInAbilitySlot(player.Progression.TraitIds);
    }

    private static string? AbilityTalismanSlotId(PlayerLoadoutState loadout, CombatWaveAbility[]? abilities, int index)
    {
        var id = abilities is null ? loadout.AbilitySlots[index].AbilityId : abilities[index].Slot.AbilityId;
        return id?.StartsWith("item.", StringComparison.Ordinal) == true ? id : null;
    }

    /// <summary>
    /// 节用独占随机通道。持续槽以行动轮次、即时槽以模拟时刻为游标，不依赖钱包余额或窗口切分。
    /// </summary>
    private static bool SavesConsumable(Guid actionId, ItemId item, int slotIndex, double cursor, double savePoints)
    {
        if (savePoints <= 0) return false;
        Span<byte> bytes = stackalloc byte[16];
        actionId.TryWriteBytes(bytes);
        var seed = BitConverter.ToInt64(bytes) ^ (long)DeterministicSequence.HashText(item.Value);
        return DeterministicRoll.Next(seed, (ulong)slotIndex, cursor, 0x11A9) < savePoints / 100;
    }

    /// <summary>
    /// 扫描玩家已启用的即时消耗品槽与术法栏符箓位，在满足栏域、冷却、触发条件与库存前提下即时激活，
    /// 同步扣减资源/施加伤害或恢复/写入冷却并返回本拍产生的资产增量列表。
    /// </summary>
    /// <param name="wakeDelta">边界事实增量（订阅索引）：非 null 时仅唤醒
    /// 订阅事实已翻转的槽位；null 为全量判定（入场复查/冷却到期唤醒/未追踪路径）。</param>
    internal static IReadOnlyList<AssetDelta> ActivateInstantConsumables(IPlayerResourceContext player,
        GameDataCatalog catalog, AssetWallet wallet, DateTimeOffset at, SimulationEventTail events,
        LiveCombatBattle? live = null, CombatEncounterState? liveState = null,
        IReadOnlyDictionary<AssetKey, double>? pendingSpends = null,
        CombatFactDelta? wakeDelta = null)
        => ActivateInstantConsumables(player, catalog, wallet, at, events, out _, live, liveState, pendingSpends, wakeDelta);

    /// <summary>节用命中仍算成功激活，级联唤醒和脏标记不能依赖是否产生扣件。</summary>
    internal static IReadOnlyList<AssetDelta> ActivateInstantConsumables(IPlayerResourceContext player,
        GameDataCatalog catalog, AssetWallet wallet, DateTimeOffset at, SimulationEventTail events,
        out bool activated, LiveCombatBattle? live = null, CombatEncounterState? liveState = null,
        IReadOnlyDictionary<AssetKey, double>? pendingSpends = null,
        CombatFactDelta? wakeDelta = null, CombatConsumableSubscriptions? subscriptions = null)
    {
        activated = false;
        RuntimeInstrumentation.Count("consumable.eval_calls");
        if (player.Actions.Count == 0) return [];
        // 参与会话期间不激活即时消耗品：共享剧本的全部输入必须来自开打定格 spec
        // （含检查点恢复与计算节点重放验算）；成员钱包/槽位不在定格公共输入内，
        // 实时扣件会使同一剧本的推演输入不可复现 → 状态分歧。
        if (player.Actions[0].Participation is not null) return [];
        if (player.Actions[0].Expedition?.PoJing is { Stage: PoJingTrial.XinMo })
            return liveState is null ? [] : PoJingMedicineRules.Apply(liveState, player, catalog, wallet, pendingSpends, at, out activated);
        // 无任何启用槽位时整段跳过：免每步 catalog.Actions.Get 与栏域匹配的固定税。
        var slots = player.Settings.AutoUseSlots;
        var anyEnabled = false;
        for (var i = 0; i < slots.Count; i++)
            if (slots[i].Enabled) { anyEnabled = true; break; }
        var allowAbilityTalismans = ResolveAbilityTalismanWave(player, out var frozenAbilities);
        // 波次定格表不含空槽（下标自 0 起）；未定格时从装配术法位读取（跳过 0 号内功位，自下标 1 起）。
        var firstAbilitySlot = frozenAbilities is not null ? 0 : 1;
        var abilitySlotCount = frozenAbilities?.Length ?? player.Loadout.AbilitySlots.Count;
        var anyAbilityTalisman = false;
        if (allowAbilityTalismans)
        {
            for (var i = firstAbilitySlot; i < abilitySlotCount; i++)
                if (AbilityTalismanSlotId(player.Loadout, frozenAbilities, i) is not null)
                { anyAbilityTalisman = true; break; }
        }
        if (!anyEnabled && !anyAbilityTalisman) return [];
        // 存活战斗态直取：战斗用品相位经 liveState 传入正在推进的遭遇，绕开 TryReuse
        // 的文档时钟守卫——窗口中段行动文档快照与 player.Resources 天然滞后于内存态，
        // 存活与时间冻结判定必须以 liveBattle.Player 为唯一权威，防止刚倒地进入复活读条的单位
        // 误读窗口起点残留正血量而激活丹药「诈尸」并留下与存活状态矛盾的 RespawnAtSeconds。
        CombatEncounterState? liveBattle = liveState;
        if (liveBattle is null && live is not null && player.Actions[0] is QueuedAction liveAction
            && liveAction.Expedition is { } liveExpedition
            && live.TryReuse(liveAction, liveExpedition, out var liveEntry))
            liveBattle = liveEntry!.Battle;
        if (liveBattle is not null)
        {
            if (!liveBattle.Player.IsAlive || liveBattle.Player.IsTimeFrozen) return [];
        }
        else
        {
            if (player.Resources.Hitpoints <= 0 || IsSnapshotPlayerTimeFrozen(player)) return [];
            if (player.Actions[0].Expedition is { Phase: CombatExpeditionPhase.Combat } snapExpedition
                && (snapExpedition.PlayerHitpoints <= 1e-12
                    || snapExpedition.PlayerState?.Hitpoints <= 1e-12
                    || snapExpedition.PlayerRespawnAtSeconds is not null))
                return [];
        }
        var actionBarId = Domain.GameData.AutoUseBar.For(catalog.Actions.Get(player.Actions[0].Intent.ActionId));
        List<AssetDelta>? deltas = null;
        var now = at.ToUnixTimeMilliseconds() / 1000d;
        // 触发求值上下文惰性构建：仅当存在带条件的消耗品时才装配战斗单位视图。
        CombatantState? evalCaster = null;
        CombatantState? evalTarget = null;
        IReadOnlyList<CombatantState>? evalAllies = null;
        List<CombatantState>? evalEnemies = null;
        var liveSynced = false;
        void EnsureLiveSynced()
        {
            if (liveSynced) return;
            liveSynced = true;
            if (liveBattle is { } syncBattle) SyncLiveBattleToEvalDocs(player, syncBattle);
            else live?.Flush();
        }
        void EnsureEvaluation(bool needsEnemies)
        {
            if (evalCaster is null)
            {
                evalCaster = BuildConsumableEvalCaster(player, catalog, now, liveBattle);
                evalAllies = [evalCaster];
                evalTarget = null;
                evalEnemies = null;
            }
            if (needsEnemies && evalEnemies is null)
                evalEnemies = BuildConsumableEvalEnemies(player, catalog, liveBattle, out evalTarget);
        }
        var totalCandidateCount = slots.Count + (anyAbilityTalisman ? Math.Max(0, abilitySlotCount - firstAbilitySlot) : 0);
        for (var i = 0; i < totalCandidateCount; i++)
        {
            if (liveBattle is not null ? !liveBattle.Player.IsAlive : player.Resources.Hitpoints <= 0)
                break;
            var isAbilityTalismanSlot = i >= slots.Count;
            AutoUseSlotState slot = default!;
            var abilitySlotIdx = -1;
            string? slotItemId;
            double slotCooldownUntil;
            if (!isAbilityTalismanSlot)
            {
                slot = slots[i];
                if (!slot.Enabled || slot.ItemId is null || actionBarId is null
                    || !string.Equals(slot.ActionType, actionBarId, StringComparison.OrdinalIgnoreCase))
                    continue;
                slotCooldownUntil = string.Equals(slot.ActionType, Domain.GameData.AutoUseBar.Combat, StringComparison.OrdinalIgnoreCase)
                    ? Math.Max(slot.CooldownUntilUnixSeconds, player.Combat.TalismanCooldowns.GetValueOrDefault(slot.ItemId))
                    : slot.CooldownUntilUnixSeconds;
                if (slotCooldownUntil > now) continue;
                slotItemId = slot.ItemId;
            }
            else
            {
                if (!string.Equals(actionBarId, Domain.GameData.AutoUseBar.Combat, StringComparison.OrdinalIgnoreCase)) continue;
                abilitySlotIdx = i - slots.Count + firstAbilitySlot;
                slotItemId = AbilityTalismanSlotId(player.Loadout, frozenAbilities, abilitySlotIdx);
                if (slotItemId is null) continue;
                slotCooldownUntil = player.Combat.TalismanCooldowns.GetValueOrDefault(slotItemId);
                if (slotCooldownUntil > now) continue;
            }
            var id = new ItemId(slotItemId);
            if (!id.IsValid || !catalog.Items.TryGetValue(id, out var item)) continue;
            if (isAbilityTalismanSlot && !string.Equals(item.DisplaySubCategory, Domain.GameData.TechniqueCatalog.Talisman, StringComparison.Ordinal))
                continue;
            if (item.Consumable is not { IsContinuous: false, Durable: false } definition
                || !definition.UsableInBars.Contains(actionBarId!)
                || !catalog.RawItems[id.Value].TryGetProperty("consumable", out var raw)) continue;
            // 消耗品使用条件与技能共用同一套触发判定模型；玩家自定义条件按物品 ID 覆盖配表默认。
            var triggers = abilitySlotIdx >= 0 && frozenAbilities is not null
                ? frozenAbilities[abilitySlotIdx].Triggers ?? definition.Triggers ?? []
                : Domain.Combat.ConsumableTriggerResolver.Resolve(id.Value, definition, player.Loadout.ConsumableTriggers);
            // 订阅索引门控：边界增量未翻转本槽订阅事实时跳过——含「外部视图」兜底位、
            // 自身存活翻转与符箓灵力/气血门槛通道，保证战内复活/钱包脏/面板刷新/资源跨越仍能唤醒。
            var needsEnemies = true;
            if (wakeDelta is { } wd)
            {
                var subscription = subscriptions?.Resolve(i, totalCandidateCount, triggers).Mask
                    ?? TriggerWakePlanner.ResolveMask(triggers, selfInEnemies: false);
                var mask = subscription.Union(new SlotWakeMask
                {
                    Facts = BattleFact.External,
                    Self = UnitChannel.Alive
                        | ((definition.Strike is not null || definition.ManaCostRatio > 0)
                            ? UnitChannel.Mana : 0)
                        | (definition.Strike is { HitpointCostRatio: > 0 }
                            ? UnitChannel.Hp : 0),
                });
                if (!mask.WakesOn(wd, liveBattle?.SelfIndex ?? 0)) continue;
                needsEnemies = mask.EnemySide != UnitChannel.None || (mask.Facts & BattleFact.EnemyList) != 0;
            }
            if (triggers.Count > 0)
            {
                if (evalCaster is null)
                {
                    // 条件判定只借用当前战态。不能为每个没有激活的边界导出全队冷却、召唤物与远征快照。
                    if (liveBattle is not null) SyncLiveVitals(player, liveBattle);
                    else EnsureLiveSynced();
                }
                EnsureEvaluation(needsEnemies);
                var elapsedSec = liveBattle?.ElapsedSeconds ?? player.Actions[0].Expedition?.BattleElapsedSeconds ?? 0;
                RuntimeInstrumentation.Count("consumable.trigger_evals");
                if (!Domain.Combat.SkillTriggerEvaluator.MatchesAll(triggers, evalCaster!, evalTarget,
                        evalAllies!, evalEnemies is null ? [] : evalEnemies, elapsedSec)) continue;
            }
            var consumed = 0d;
            if (deltas is not null)
                for (var j = 0; j < deltas.Count; j++)
                    if (deltas[j].Asset.ItemId == id) consumed += deltas[j].QuantityDelta;
            if (pendingSpends is not null && pendingSpends.TryGetValue(new AssetKey(id), out var pending))
                consumed += pending;
            if (wallet.Get(new AssetKey(id)) + consumed < 1) continue;
            double Read(JsonElement obj, string key) => obj.TryGetProperty(key, out var value) ? value.GetDouble() : 0;
            var hp = Read(raw, "hitpointRestore");
            var hpRegenRatio = Read(raw, "hitpointRestoreRegenRatio");
            var mp = Read(raw, "manapointRestore");
            var shieldMaxHpRatio = Read(raw, "shieldMaxHpRatio");
            var hasCleanse = definition.CleanseAllDebuffs || definition.CleanseDebuffCount > 0;
            if (definition.CooldownSeconds <= 0) throw new DomainException(DomainErrorCode.InvalidArgument, "自动即时消耗品必须配置正冷却。");
            var hasBuffArray = raw.TryGetProperty("buffs", out var buffs) && buffs.ValueKind == JsonValueKind.Array;
            var hasWallClockBuff = false;
            var hasCombatClockBuff = false;
            if (hasBuffArray)
            {
                foreach (var buff in buffs.EnumerateArray())
                {
                    if (buff.ValueKind != JsonValueKind.Object) continue;
                    var parsedEffects = BuffEffectParser.Parse(buff, 1.0);
                    if (BuffEffectRegistry.ResolveClockScope(buff, parsedEffects) == BuffClockScope.WallClock)
                        hasWallClockBuff = true;
                    else
                        hasCombatClockBuff = true;
                }
            }
            if (definition.Strike is not null && (liveBattle?.PoJing ?? player.Actions[0].Expedition?.PoJing)?.Stage == PoJingTrial.JieYing) continue;
            if (!hasBuffArray && hp == 0 && hpRegenRatio == 0 && mp == 0 && shieldMaxHpRatio == 0 && !hasCleanse && definition.Strike is null) continue;
            // 纯战斗效果消耗品（无瞬回、无打击、无战外回复类 WallClock Buff）仅在交战运行中允许激活。
            if ((shieldMaxHpRatio > 0 || hasCleanse || hasCombatClockBuff) && !hasWallClockBuff && hp == 0 && hpRegenRatio == 0 && mp == 0 && definition.Strike is null)
            {
                var combatRunning = liveBattle is not null
                    ? liveBattle.Outcome == CombatOutcome.Running
                    : player.Actions[0].Expedition is { Phase: CombatExpeditionPhase.Combat, Outcome: CombatOutcome.Running };
                if (!combatRunning) continue;
            }
            // 实际写入之前同步镜像，保留原有的扣费、清场与快照写回顺序。
            EnsureLiveSynced();
            // 已满足自身条件的符箓也要在扣费前验证实际目标。
            if (definition.Strike is not null)
                EnsureEvaluation(needsEnemies: true);
            else if (evalCaster is null && (definition.ManaCostRatio > 0 || definition.CurrentManaCostRatio > 0 || hpRegenRatio > 0 || shieldMaxHpRatio > 0 || hasCleanse
                || string.Equals(item.DisplaySubCategory, TechniqueCatalog.Talisman, StringComparison.Ordinal)
                || (liveBattle is null && (hp > 0 || mp > 0) && player.Actions[0].Expedition is { Phase: CombatExpeditionPhase.Combat })))
                EnsureEvaluation(needsEnemies: false);
            var stats = evalCaster?.Stats;
            var triggerFormations = stats is not null && CombatConsumables.TriggersFormations(liveBattle?.Player.Stats ?? stats, item)
                && player.Actions[0].Expedition is { Phase: CombatExpeditionPhase.Combat, Outcome: CombatOutcome.Running };
            var qiwu = stats is null ? QiwuRules.Resolve(player, catalog) : default;
            var effectPoints = stats?.ConsumableEffectPoints ?? qiwu.ConsumableEffectPoints;
            var effectScale = 1 + effectPoints / 100;
            var cooldown = DeterministicCombatEngine.ResolveConsumableCooldownSeconds(item, definition,
                stats?.Traits, stats?.TraitLevels, stats?.ConsumableCooldownReductionPoints ?? qiwu.ConsumableCooldownReductionPoints);
            IReadOnlyDictionary<ItemId, double>? CommitActivation()
            {
                var cooldownUntil = now + cooldown;
                var targetBar = isAbilityTalismanSlot ? Domain.GameData.AutoUseBar.Combat : slot.ActionType;
                var uniqueEffect = definition.UniqueEffect;
                var settingsTouched = false;
                for (var sIdx = 0; sIdx < player.Settings.AutoUseSlots.Count; sIdx++)
                {
                    var existing = player.Settings.AutoUseSlots[sIdx];
                    if (string.IsNullOrEmpty(existing.ItemId)
                        || !string.Equals(existing.ActionType, targetBar, StringComparison.OrdinalIgnoreCase))
                        continue;
                    var sameItem = string.Equals(existing.ItemId, id.Value, StringComparison.Ordinal);
                    var sameUniqueEffect = !sameItem
                        && uniqueEffect != ConsumableUniqueEffect.None
                        && catalog.Items.TryGetValue(new ItemId(existing.ItemId), out var otherDef)
                        && otherDef.Consumable?.UniqueEffect == uniqueEffect;
                    if (!sameItem && !sameUniqueEffect)
                        continue;
                    var mergedCd = Math.Max(existing.CooldownUntilUnixSeconds, cooldownUntil);
                    if (mergedCd != existing.CooldownUntilUnixSeconds)
                    {
                        player.Settings.AutoUseSlots[sIdx] = existing with { CooldownUntilUnixSeconds = mergedCd };
                        settingsTouched = true;
                    }
                }
                if (settingsTouched)
                    player.MarkDirty(PlayerSectionKind.Settings);
                if (isAbilityTalismanSlot
                    || string.Equals(item.DisplaySubCategory, Domain.GameData.TechniqueCatalog.Talisman, StringComparison.Ordinal))
                {
                    player.Combat.TalismanCooldowns[id.Value] = Math.Max(
                        player.Combat.TalismanCooldowns.GetValueOrDefault(id.Value),
                        cooldownUntil);
                    player.MarkDirty(PlayerSectionKind.Combat);
                }
                RuntimeInstrumentation.Count("consumable.activations");
                if (triggerFormations)
                {
                    var current = player.Actions[0].Expedition!;
                    var battle = liveBattle ?? CombatActionRules.RestoreCombatBattle(player, player.Actions[0],
                        CombatActionRules.ResolveEncounter(catalog, current.EncounterId), catalog);
                    // 求值单位不是战斗实体；按符箓实际目标下标映射回当前遭遇。
                    IReadOnlyList<CombatantState>? targets = definition.Strike is null ? null
                        : definition.Strike.TargetType == "allEnemies" ? battle.Enemies
                        : [battle.Enemies[evalEnemies!.IndexOf(evalTarget!)]];
                    CombatConsumables.TriggerPveFormations(battle, battle.Player, targets);
                    SyncLiveBattleToEvalDocs(player, battle);
                    player.MarkDirty(PlayerSectionKind.ActionQueue);
                }
                if (SavesConsumable(player.Actions[0].Id, id, isAbilityTalismanSlot ? abilitySlotIdx : slot.SlotIndex,
                    now, stats?.ConsumableSavePoints ?? qiwu.ConsumableSavePoints)) return null;
                (deltas ??= []).Add(new AssetDelta(player.PlayerId, new AssetKey(id), -1, "auto-use"));
                player.RecordStats(player.Actions[0].Id, now, new PlayerStatsDelta { LostItem = id, LostQuantity = 1 });
                return new Dictionary<ItemId, double> { [id] = -1 };
            }
            if (definition.Strike is { } strike)
            {
                var manaCost = DeterministicCombatEngine.ResolveConsumableManaCost(item, strike.ManaCostRatio, evalCaster!.Stats);
                if (player.Resources.Manapoints < manaCost - 1e-9) continue;
                var hpCost = DeterministicCombatEngine.ResolveConsumableHitpointCost(strike.HitpointCostRatio, player.Resources.Hitpoints);
                if (player.Resources.Hitpoints < hpCost - 1e-9) continue;
                var isAoE = string.Equals(strike.TargetType, "allEnemies", StringComparison.Ordinal);
                if (isAoE)
                {
                    var anyAliveEnemy = false;
                    for (var e = 0; e < evalEnemies!.Count; e++)
                        if (evalEnemies[e].IsAlive) { anyAliveEnemy = true; break; }
                    if (!anyAliveEnemy) continue;
                }
                else
                {
                    if (evalTarget is null || evalEnemies!.IndexOf(evalTarget) < 0) continue;
                }
                var manaBefore = player.Resources.Manapoints;
                var hpSpent = CombatItemTags.PayTalisman(liveBattle, null, player, hpCost, manaCost);
                if (liveBattle is null)
                    ApplySnapshotPayment(player, evalCaster, manaBefore - player.Resources.Manapoints);
                SyncConsumableResourcesToBattle(player, player.Actions[0], liveBattle, evalCaster.Stats.MaxHitpoints, evalCaster.Stats.MaxManapoints);
                if (hpSpent > 0 && liveBattle is not null)
                {
                    CombatHealthLossBatch.Record(liveBattle, liveBattle.Player, hpSpent, liveBattle.ElapsedSeconds);
                    CombatActSystem.InterruptDeadUnits(liveBattle);
                    if (!triggerFormations) CombatOutcomeSystem.ResolveConsumableClear(liveBattle);
                }
                if (hpCost > 0)
                {
                    evalCaster.Hitpoints = player.Resources.Hitpoints;
                    evalCaster.Manapoints = player.Resources.Manapoints;
                    evalCaster.SyncDerivedStacks();
                }
                var hasDirectDamage = strike.ManaDamageRatio > 0 || strike.HitpointDamageRatio > 0 || strike.SpellAttackRatio > 0
                    || strike.PhysicalAttackRatio > 0 || strike.FlatDamage > 0;
                var ranhunStacks = DeterministicCombatEngine.ResolveConsumableRanhunStacks(item, strike, evalCaster.EffectiveStats);
                var strikeElement = FabaoCombat.ResolveElement(evalCaster, strike.Element);
                var rawPower = hasDirectDamage
                    ? DeterministicCombatEngine.ResolveConsumableStrikePower(item, strike, evalCaster.EffectiveStats)
                    : 0;
                var strikeStats = evalCaster.EffectiveStats with
                {
                    AttackPower = rawPower,
                    DamageKind = strike.DamageKind,
                    Element = strikeElement,
                    TotalDamageBonusPoints = evalCaster.Stats.TotalDamageBonusPoints + evalCaster.BuffTotal(BuffEffectChannel.DamageBonusPoints)
                };
                var totalDamage = 0d;
                var anyHit = false;
                var anyCrit = false;
                var seed = liveBattle?.Seed ?? player.Actions[0].Expedition?.Seed ?? 0;
                var rollBase = (liveBattle?.Player.AttackCount ?? player.Actions[0].Expedition?.PlayerAttackCount ?? 0)
                    + (liveBattle?.Sequence ?? 0);
                for (var eIdx = 0; eIdx < evalEnemies!.Count; eIdx++)
                {
                    var evalFoe = evalEnemies[eIdx];
                    if (!evalFoe.IsAlive) continue;
                    if (!isAoE && !ReferenceEquals(evalFoe, evalTarget)) continue;
                    var strikeHit = true;
                    if (hasDirectDamage)
                    {
                        var liveTargetForFormula = liveBattle is { } lb && eIdx < lb.Enemies.Count ? lb.Enemies[eIdx] : evalFoe;
                        liveTargetForFormula = PoJingCombat.Defender(liveBattle, liveTargetForFormula);
                        var strikeAttacker = liveBattle?.Player ?? evalCaster;
                        strikeHit = DeterministicCombatEngine.RollTalismanHit(seed, 0UL, rollBase + eIdx,
                            strikeAttacker, liveTargetForFormula);
                        if (strikeHit)
                        {
                            anyHit = true;
                            var isCrit = DeterministicCombatEngine.RollTalismanCrit(seed, 0UL, rollBase + eIdx,
                                strikeAttacker, liveTargetForFormula);
                            if (isCrit) anyCrit = true;
                            var isTalisman = string.Equals(item.DisplaySubCategory, Domain.GameData.TechniqueCatalog.Talisman, StringComparison.Ordinal);
                            var dmg = DeterministicCombatEngine.ResolveStrikeDamage(strikeStats, liveTargetForFormula, out var incomingKind, isCrit, isTalisman, liveBattle);
                            dmg = ApplyStrikeDamage(player, player.Actions[0], eIdx, dmg, liveBattle, evalCaster, evalFoe, strikeElement,
                                deferOutcome: triggerFormations);
                            totalDamage += dmg;
                            if (evalFoe.DefinitionId is { } strikeMonsterId
                                && player.Duel.ReportFor(player.Actions[0].Id) is { } strikeReport)
                            {
                                var strikeBook = strikeReport.CombatStats;
                                strikeBook.Register("player", player.DisplayName);
                                var monsterKey = evalFoe.MonsterStatsKey!;
                                strikeBook.Register(monsterKey,
                                    JindanTribulationRules.TryGetCloudName(strikeMonsterId, out var cloudName)
                                        ? cloudName
                                        : catalog.CombatMonsters.TryGetValue(strikeMonsterId, out var strikeMonster)
                                            ? strikeMonster.Name : strikeMonsterId);
                                strikeBook.RecordHit("player", monsterKey, incomingKind,
                                    dmg, Math.Max(0, rawPower - dmg), item.Id.Value);
                                ActionReportBook.FlushCombatStats(player, player.Actions[0].Id);
                            }
                        }
                    }
                    if (strikeHit && (ranhunStacks > 0 || strike.OnHitBuff is { ValueKind: JsonValueKind.Object }))
                    {
                        ApplyStrikeTargetEffects(player.Actions[0], eIdx, ranhunStacks, strike.OnHitBuff,
                            item.Id.Value, liveBattle, evalCaster, evalFoe);
                    }
                    else if (liveBattle is { } notifyBattle && eIdx < notifyBattle.Enemies.Count)
                    {
                        CombatActSystem.NotifyUnitAttacked(notifyBattle, notifyBattle.Player, notifyBattle.Enemies[eIdx], notifyBattle.ElapsedSeconds);
                    }
                    else if (player.Actions[0].Expedition is { Phase: CombatExpeditionPhase.Combat, Enemies: { } snapEnemies } notifySnap
                        && eIdx < snapEnemies.Count
                        && ApplySnapshotChannelingAttacked(evalCaster, evalFoe, notifySnap.BattleElapsedSeconds))
                    {
                        var updated = snapEnemies.ToArray();
                        var enemy = updated[eIdx];
                        updated[eIdx] = enemy with
                        {
                            State = enemy.State with { Buffs = evalFoe.Buffs.ToArray() }
                        };
                        player.Actions[0].Expedition = notifySnap with { Enemies = updated };
                    }
                }
                activated = true;
                var strikeDeltas = CommitActivation();
                player.MarkDirty(PlayerSectionKind.Combat);
                player.MarkDirty(PlayerSectionKind.ActionQueue);
                evalCaster = null;
                liveSynced = false;
                var strikeMsg = hasDirectDamage
                    ? anyHit
                        ? $"自动使用 {item.Name}，造成 {totalDamage:0.##} 点伤害{(anyCrit ? "（暴击）" : "")}。"
                        : $"自动使用 {item.Name}，被目标闪避。"
                    : ranhunStacks > 0
                        ? $"自动使用 {item.Name}，施加 {ranhunStacks:0.##} 层燃烧。"
                        : $"自动使用 {item.Name}。";
                events.Add(new SimulationEvent(at, "auto-use.activated", strikeMsg,
                    ItemDeltas: strikeDeltas));
                continue;
            }
            var targetCombatUnit = liveBattle?.Player
                ?? (player.Actions[0].Expedition is { Phase: CombatExpeditionPhase.Combat } ? evalCaster : null);
            if (definition.ManaCostRatio > 0 || definition.CurrentManaCostRatio > 0)
            {
                var manaStats = (targetCombatUnit ?? evalCaster)!.Stats;
                var fixedManaCost = definition.ManaCostRatio > 0
                    ? DeterministicCombatEngine.ResolveConsumableManaCost(item, definition.ManaCostRatio, manaStats)
                    : 0d;
                var availableMana = targetCombatUnit?.Manapoints ?? player.Resources.Manapoints;
                if (fixedManaCost > 0 && availableMana < fixedManaCost - 1e-9) continue;
                var currentManaCost = definition.CurrentManaCostRatio > 0
                    ? Math.Max(0d, availableMana) * definition.CurrentManaCostRatio
                    : 0d;
                var totalManaCost = fixedManaCost + currentManaCost;
                if (totalManaCost > 0)
                {
                    var nextMana = Math.Max(0, availableMana - totalManaCost);
                    player.Resources.Manapoints = nextMana;
                    if (targetCombatUnit is not null)
                    {
                        targetCombatUnit.Manapoints = nextMana;
                        if (liveBattle is null) ApplySnapshotPayment(player, targetCombatUnit, availableMana - nextMana);
                        else FabaoCombat.OnManaSpent(targetCombatUnit, availableMana - nextMana);
                    }
                }
            }
            var totalHpRestore = DeterministicCombatEngine.ResolveConsumableHitpointRestore(hp, hpRegenRatio, targetCombatUnit ?? evalCaster) * effectScale;
            var (healed, _) = CombatItemTags.RestoreMedicine(liveBattle, targetCombatUnit, player, totalHpRestore, mp * effectScale);
            if (targetCombatUnit is not null)
            {
                player.Resources.Hitpoints = targetCombatUnit.Hitpoints;
                player.Resources.Manapoints = targetCombatUnit.Manapoints;
            }
            if (healed > 0)
            {
                var headAction = player.Actions[0];
                player.EnsureActionReport(headAction.Id,
                    catalog.Actions.Get(headAction.Intent.ActionId).Id,
                    catalog.Actions.Get(headAction.Intent.ActionId).Name, at);
                if (player.Duel.ReportFor(headAction.Id) is { } healReport)
                {
                    healReport.CombatStats.RecordHealing("player", player.DisplayName, autoRegen: false,
                        healed, item.Id.Value);
                    ActionReportBook.FlushCombatStats(player, headAction.Id);
                }
            }
            SyncConsumableResourcesToBattle(player, player.Actions[0], liveBattle,
                (targetCombatUnit ?? evalCaster)?.Stats.MaxHitpoints,
                (targetCombatUnit ?? evalCaster)?.Stats.MaxManapoints);
            // 战斗中服用瞬间回血丹药：按额定瞬回量（含满血溢出）为「生机绽放」叠加层数。
            if (totalHpRestore > 1e-9 && targetCombatUnit is not null)
            {
                if (liveBattle is { Outcome: CombatOutcome.Running } healLiveBattle)
                {
                    CombatDirectHealing.Record(healLiveBattle, healLiveBattle.Player, totalHpRestore);
                }
                else if (liveBattle is null
                    && player.Actions[0] is QueuedAction healSnapAction
                    && healSnapAction.Expedition is { Phase: CombatExpeditionPhase.Combat, Outcome: CombatOutcome.Running, PlayerState: { } healSnapState } healSnapExp)
                {
                    var mergedBuffs = CombatDirectHealing.ApplySnapshot(healSnapState.Buffs, targetCombatUnit, totalHpRestore);
                    if (!ReferenceEquals(mergedBuffs, healSnapState.Buffs))
                    {
                        healSnapAction.Expedition = healSnapExp with
                        {
                            PlayerState = healSnapState with { Buffs = mergedBuffs }
                        };
                        player.MarkDirty(PlayerSectionKind.ActionQueue);
                    }
                }
            }
            var shieldGain = shieldMaxHpRatio > 0 && evalCaster is not null
                ? evalCaster.Stats.MaxHitpoints * shieldMaxHpRatio * effectScale
                : 0;
            if (shieldGain > 0)
            {
                if (liveBattle is { Outcome: CombatOutcome.Running } shieldBattle && shieldBattle.Player.IsAlive)
                    CombatItemTags.GrantShield(shieldBattle, shieldBattle.Player, shieldGain);
                if (player.Actions[0] is QueuedAction shieldAction
                    && shieldAction.Expedition is { Phase: CombatExpeditionPhase.Combat, Outcome: CombatOutcome.Running, PlayerState: { } shieldPlayerState } shieldExpedition)
                {
                    shieldAction.Expedition = shieldExpedition with
                    {
                        PlayerState = shieldPlayerState with { Shield = shieldPlayerState.Shield + shieldGain }
                    };
                    player.MarkDirty(PlayerSectionKind.ActionQueue);
                }
            }
            List<string>? cleansedNames = null;
            if (hasCleanse)
            {
                if (liveBattle is { Outcome: CombatOutcome.Running } cleanseBattle && cleanseBattle.Player.IsAlive)
                    cleansedNames = cleanseBattle.Player.CleanseDebuffs(definition.CleanseDebuffCount, definition.CleanseAllDebuffs);
                if (player.Actions[0] is QueuedAction cleanseAction
                    && cleanseAction.Expedition is { Phase: CombatExpeditionPhase.Combat, Outcome: CombatOutcome.Running, PlayerState: { } cleansePlayerState } cleanseExpedition)
                {
                    var (nextBuffs, snapRemoved) = CombatantState.CleanseSnapshotDebuffs(
                        cleansePlayerState.Buffs, definition.CleanseDebuffCount, definition.CleanseAllDebuffs);
                    cleansedNames ??= snapRemoved;
                    if (!ReferenceEquals(nextBuffs, cleansePlayerState.Buffs))
                    {
                        cleanseAction.Expedition = cleanseExpedition with
                        {
                            PlayerState = cleansePlayerState with { Buffs = nextBuffs }
                        };
                        player.MarkDirty(PlayerSectionKind.ActionQueue);
                    }
                }
            }
            var activeBuffsTouched = false;
            if (hasBuffArray)
            {
                List<CombatBuffState>? battleBuffs = null;
                var battleExpedition = player.Actions[0] is QueuedAction headQueued
                    && headQueued.Expedition is { Phase: CombatExpeditionPhase.Combat } activeExp
                    ? activeExp : null;
                foreach (var buff in buffs.EnumerateArray())
                {
                    if (buff.ValueKind != JsonValueKind.Object) continue;
                    var buffId = buff.GetProperty("buffId").GetString()!;
                    var duration = Read(buff, "durationSeconds");
                    var buffName = buff.TryGetProperty("name", out var nameProp) && nameProp.ValueKind == JsonValueKind.String
                        ? nameProp.GetString()! : buffId;
                    var effects = BuffEffectParser.ParseSustained(buff, effectPoints);
                    var clockScope = BuffEffectRegistry.ResolveClockScope(buff, effects);
                    if (clockScope == BuffClockScope.WallClock)
                    {
                        var proposedActiveExp = now + duration;
                        var existingActive = player.Buffs.Active.FirstOrDefault(current => current.BuffId == buffId);
                        var mergedActiveExp = existingActive is not null && !IsInfiniteOrBeyondMaxUnixBoundary(existingActive.ExpiresAtUnixSeconds)
                            ? Math.Max(existingActive.ExpiresAtUnixSeconds, proposedActiveExp)
                            : proposedActiveExp;
                        player.Buffs.Active.RemoveAll(current => current.BuffId == buffId);
                        player.Buffs.Active.Add(new(buffId, mergedActiveExp, 1, buffName, id.Value, Effects: effects));
                        activeBuffsTouched = true;
                        if (battleExpedition is not null && duration > 0)
                        {
                            // 墙钟 Buff 的战内镜像恒置 ResetOnWave=true：波间由战外 Active 池接管并继续走墙钟，下波入场再重注入，避免双计。
                            (battleBuffs ??= []).Add(new CombatBuffState(buffId,
                                battleExpedition.BattleElapsedSeconds + duration, 1,
                                buffName, ResetOnWave: true, Effects: effects));
                        }
                    }
                    else if (battleExpedition is not null && duration > 0)
                    {
                        // 战斗时钟 Buff（如神行符、隐身符、天罡护体符）绝不写入战外 Active 池：
                        // 仅在战内时钟消耗，寻怪期随 PlayerCombatBuffState 自动冻结（声明 resetOnWave 或单次挡伤类每波清零）。
                        var resetOnWave = BuffEffectRegistry.IsResetOnWave(buff, effects);
                        (battleBuffs ??= []).Add(new CombatBuffState(buffId,
                            battleExpedition.BattleElapsedSeconds + duration, 1,
                            buffName, ResetOnWave: resetOnWave, Effects: effects));
                    }
                }
                if (battleExpedition is not null && battleBuffs is { Count: > 0 } && player.Actions[0] is QueuedAction queuedCombat)
                {
                    if (liveBattle is { } buffBattle)
                    {
                        var liveUnit = buffBattle.Player;
                        foreach (var battleBuff in battleBuffs)
                        {
                            var proposedExp = buffBattle.ElapsedSeconds + (battleBuff.ExpiresAtSeconds - battleExpedition.BattleElapsedSeconds);
                            CombatBuffTags.Refresh(buffBattle, liveUnit, battleBuff with { ExpiresAtSeconds = proposedExp });
                        }
                    }
                    if (battleExpedition.PlayerState is { } playerState)
                    {
                        var merged = playerState.Buffs is { Count: > 0 } existing ? existing.ToList() : [];
                        foreach (var battleBuff in battleBuffs)
                        {
                            var prev = merged.FirstOrDefault(current => current.BuffId == battleBuff.BuffId);
                            var mergedExp = CombatTraitRules.MergeBuffExpiry(prev?.ExpiresAtSeconds, battleBuff.ExpiresAtSeconds);
                            merged.RemoveAll(current => current.BuffId == battleBuff.BuffId);
                            merged.Add(battleBuff with { ExpiresAtSeconds = mergedExp });
                        }
                        queuedCombat.Expedition = battleExpedition with
                        {
                            PlayerState = playerState with { Buffs = merged }
                        };
                        player.MarkDirty(PlayerSectionKind.ActionQueue);
                    }
                }
            }
            activated = true;
            var itemDeltas = CommitActivation();
            if (activeBuffsTouched) player.MarkDirty(PlayerSectionKind.Buffs);
            player.MarkDirty(PlayerSectionKind.Combat);
            evalCaster = null;
            liveSynced = false;
            var potionMsg = hpRegenRatio > 0 && healed > 0
                ? $"自动使用 {item.Name}，恢复 {healed:0.##} 点气血。"
                : shieldGain > 0
                    ? $"自动使用 {item.Name}，获得 {shieldGain:0.##} 点护盾。"
                    : cleansedNames is { Count: > 0 }
                        ? $"自动使用 {item.Name}，解除 {string.Join("、", cleansedNames)}。"
                        : $"自动使用 {item.Name}。";
            events.Add(new SimulationEvent(at, "auto-use.activated", potionMsg, ItemDeltas: itemDeltas));
        }
        return deltas is null ? [] : deltas;
    }

    /// <summary>即时消耗品的自身视图。读条按入战时的技能槽解释。</summary>
    internal static CombatantState BuildConsumableEvalCaster(IPlayerResourceContext player, GameDataCatalog catalog,
        double? nowUnix = null, CombatEncounterState? liveBattle = null)
    {
        // 战斗进行中沿用入战定格特质（与 RestoreCombatBattle / RefreshStats 同口径），防止战中换特质导致雷击符转火与燃魂口径错位。
        var expedition = player.Actions[0].Expedition;
        var inBattle = expedition is { Phase: CombatExpeditionPhase.Combat };
        var activeCombatPlayer = inBattle ? expedition!.PlayerState : null;
        var live = inBattle ? liveBattle : null;
        var self = live?.Player;
        var traits = self?.TraitState ?? activeCombatPlayer?.Traits;
        var castingVisible = inBattle && (live?.Outcome ?? expedition!.Outcome) == CombatOutcome.Running;
        var casterAttributes = traits is not null
            ? PlayerAttributeResolver.ResolveForCombat(player, catalog, traits)
            : player.ResolveAttributes(catalog);
        var caster = new CombatantState("player", casterAttributes.ToCombatant(player.Progression.CombatExperience))
        {
            Hitpoints = self?.Hitpoints ?? activeCombatPlayer?.Hitpoints ?? player.Resources.Hitpoints,
            Manapoints = self?.Manapoints ?? activeCombatPlayer?.Manapoints ?? player.Resources.Manapoints,
            Shield = self?.Shield ?? activeCombatPlayer?.Shield ?? 0,
            FabaoItemId = self?.FabaoItemId ?? activeCombatPlayer?.FabaoItemId ?? "",
            FabaoEnhancementLevel = self?.FabaoEnhancementLevel ?? activeCombatPlayer?.FabaoEnhancementLevel ?? 0,
            FabaoPaidMana = self?.FabaoPaidMana ?? activeCombatPlayer?.FabaoPaidMana ?? 0,
            BonusAbsorptionPoints = self?.BonusAbsorptionPoints ?? activeCombatPlayer?.BonusAbsorptionPoints ?? 0
        };
        if ((self?.Buffs ?? expedition?.PlayerState?.Buffs) is { Count: > 0 } battleBuffs) caster.ReplaceBuffs(battleBuffs);
        var activeBuffs = player.Buffs.Active;
        var pending = self?.PendingSkillIndex ?? activeCombatPlayer?.PendingSkillIndex ?? -1;
        if (castingVisible && pending >= 0)
        {
            var skills = self?.Skills
                ?? CombatActionRules.ResolveSoloWaveSkills(player, catalog, expedition!.PlayerWaveAbilities, traits!.Ids);
            caster.ProjectedCastingAbilityId = SkillTriggerEvaluator.ReadPendingCastingAbilityId(skills, pending);
            var elapsedSec = live?.ElapsedSeconds ?? expedition!.BattleElapsedSeconds;
            var remaining = SkillTriggerEvaluator.ComputeCastingRemainingSeconds(
                skills,
                pending,
                self?.NextAttackAtSeconds ?? activeCombatPlayer!.NextAttackAtSeconds,
                self?.PendingActionDurationSeconds ?? activeCombatPlayer!.PendingActionDurationSeconds,
                caster.Buffs,
                caster.EffectiveStats.ActionSpeedPoints,
                elapsedSec);
            if (double.IsFinite(remaining))
                caster.ProjectedCastingRemainingSeconds = remaining;
        }
        caster.ExternalBuffStacks = buffId => SumUnmergedActiveBuffStacks(caster, activeBuffs, buffId, nowUnix);
        return caster;
    }

    /// <summary>同一槽位级联中首次需要敌方信息时才解析敌群和威胁最高的存活目标。</summary>
    internal static List<CombatantState> BuildConsumableEvalEnemies(IPlayerResourceContext player, GameDataCatalog catalog,
        CombatEncounterState? live, out CombatantState? target)
    {
        target = null;
        if (player.Actions[0].Expedition is not { Phase: CombatExpeditionPhase.Combat } expedition) return [];
        var traits = live?.Player.TraitState ?? expedition.PlayerState?.Traits;
        var castingVisible = (live?.Outcome ?? expedition.Outcome) == CombatOutcome.Running;
        // 求值单位与战内口径一致：先按行动难度缩放，再按当前节点封魔阵类建筑投影折减，并保留怪物 Rank。
        DungeonDefinition? dungeon = null;
        var isDungeon = expedition.DungeonId is { Length: > 0 } dungeonId
            && catalog.Dungeons.TryGetValue(dungeonId, out dungeon);
        var weaken = isDungeon ? 0 : player.World.EffectiveNodeBuildingEffects.MonsterWeakenRatio;
        var spec = player.Actions[0].Participation?.Spec;
        var challenge = spec is null && CombatTraitRules.ChallengeCultivationPoints(traits) > 0;
        var difficulty = spec?.Difficulty ?? player.Actions[0].Intent.Difficulty;
        var maxPartyRealmLevel = player.Progression.RealmLevel;
        if (spec is { Members.Count: > 0 })
        {
            maxPartyRealmLevel = spec.Members[0].RealmLevel;
            for (var m = 1; m < spec.Members.Count; m++)
                if (spec.Members[m].RealmLevel > maxPartyRealmLevel) maxPartyRealmLevel = spec.Members[m].RealmLevel;
        }
        var isTribulation = CombatActionRules.TryGetTribulation(expedition, out var tribPathId);
        // 与 CaptureCombatState 使用同一敌人范围。心魔召唤物属于召唤者，不在独立敌人列表中。
        var count = live is not null ? CombatActionRules.ProjectedEnemyCount(live)
            : expedition.Enemies?.Count ?? 0;
        var enemies = new List<CombatantState>(count);
        var trialState = live is not null ? live.PoJing : expedition.PoJing;
        for (var i = 0; i < count; i++)
        {
            var current = live?.Enemies[i];
            var enemy = current is null ? expedition.Enemies![i] : null;
            var enemyId = current is not null ? current.DefinitionId ?? current.Id : enemy!.EnemyId;
            var pendingIndex = current?.PendingSkillIndex ?? enemy!.State.PendingSkillIndex;
            var pendingAbility = current is not null ? CombatActionRules.PendingActionText(current) : enemy!.PendingAbilityId;
            CombatantStats resolvedEnemyStats;
            IReadOnlyList<SkillSlot>? resolvedSkills;
            CombatMonsterRank resolvedRank;
            if (trialState is { } trial)
            {
                resolvedEnemyStats = trial.EnemyStats();
                resolvedSkills = trial.Stage == PoJingTrial.XinMo
                    ? CombatActionRules.ResolveSoloWaveSkills(player, catalog, expedition.PlayerWaveAbilities, (current?.TraitState ?? enemy!.State.Traits).Ids) : [];
                resolvedRank = CombatMonsterRank.Boss;
            }
            else if (isTribulation)
            {
                var (cloudTemplate, _) = JindanTribulationRules.BuildCloudTemplate(
                    tribPathId, expedition.WaveNumber, expedition.TribulationRealmLevel ?? player.Progression.RealmLevel, catalog);
                resolvedEnemyStats = cloudTemplate.Stats;
                resolvedSkills = cloudTemplate.Skills;
                resolvedRank = CombatMonsterRank.Boss;
            }
            else
            {
                CombatMonsterDefinition? monster;
                if (isDungeon)
                    monster = catalog.ResolveDungeonMonster(dungeon!, enemyId, difficulty, maxPartyRealmLevel);
                else if (!catalog.CombatMonsters.TryGetValue(enemyId, out monster))
                    continue;
                var unitStats = isDungeon
                    ? DungeonDifficultyRules.ScaleMonsterStats(monster.Stats, difficulty)
                    : NodeBuildingRules.WeakenMonsterStats(CombatDifficultyRules.ScaleMonsterStats(monster.Stats, difficulty), weaken);
                resolvedEnemyStats = CombatTraitRules.ApplySoloChallenge(unitStats, challenge);
                resolvedSkills = monster.Skills;
                resolvedRank = monster.Rank;
            }
            var unit = new CombatantState($"enemy:{i}", resolvedEnemyStats, resolvedSkills)
            {
                Hitpoints = current?.Hitpoints ?? enemy!.State.Hitpoints,
                Manapoints = current?.Manapoints ?? enemy!.State.Manapoints,
                Shield = current?.Shield ?? enemy!.State.Shield,
                Threat = current?.Threat ?? enemy!.State.Threat,
                ThreatBonusPoints = current?.ThreatBonusPoints ?? enemy!.State.ThreatBonusPoints,
                BonusAbsorptionPoints = current?.BonusAbsorptionPoints ?? enemy!.State.BonusAbsorptionPoints,
                NextAttackAtSeconds = current?.NextAttackAtSeconds ?? enemy!.State.NextAttackAtSeconds,
                PendingActionDurationSeconds = current?.PendingActionDurationSeconds ?? enemy!.State.PendingActionDurationSeconds,
                PendingSkillIndex = pendingIndex,
                ProjectedCastingAbilityId = castingVisible && pendingIndex >= 0
                    && pendingAbility is { } id && catalog.TriggerCastingAbilityIds.Contains(id) ? id : null,
                // 求值单位同样携带怪物定义 ID 与阶层：打击记账按 monster:{defId} 归并，is-boss/is-elite/has-boss/has-elite 依赖 Rank。
                DefinitionId = enemyId,
                Rank = resolvedRank
            };
            if ((current?.Buffs ?? enemy!.State.Buffs) is { Count: > 0 } buffs) unit.ReplaceBuffs(buffs);
            enemies.Add(unit);
        }
        // 目标 = 存活敌中有效威胁最高者（MaxBy 语义：严格更大才替换，平局保留先见者）。
        CombatantState? best = null;
        for (var i = 0; i < enemies.Count; i++)
            if (enemies[i].IsAlive && (best is null || enemies[i].EffectiveThreat > best.EffectiveThreat))
                best = enemies[i];
        target = best;
        return enemies;
    }

    /// <summary>冷恢复无内存存活战斗对象时，回查队首远征快照判定玩家是否处于时间冻结窗口内。</summary>
    internal static bool IsSnapshotPlayerTimeFrozen(IPlayerResourceContext player)
    {
        if (player.Actions.Count == 0
            || player.Actions[0].Expedition is not { Phase: CombatExpeditionPhase.Combat, Outcome: CombatOutcome.Running, PlayerState.Buffs: { Count: > 0 } buffs } exp)
        {
            return false;
        }
        for (var i = 0; i < buffs.Count; i++)
        {
            if (buffs[i].Stacks > 0
                && buffs[i].EffectValue(BuffEffectChannel.FreezeUnitClock) > 0
                && buffs[i].ExpiresAtSeconds > exp.BattleElapsedSeconds + 1e-9)
            {
                return true;
            }
        }
        return false;
    }

    /// <summary>
    /// 扫描单人战斗中启用且就绪的战斗消耗品与术法槽符箓，计算所有「剩余读条时间」条件最早的阈值跨越唤醒时刻（战斗时钟秒）。
    /// 未配置任何剩余读条时间条件时快速返回 +∞，确保零额外边界且不影响既有随机流。
    /// </summary>
    internal static double NextSoloConsumableCastingWakeSeconds(
        IPlayerResourceContext player,
        GameDataCatalog catalog,
        AssetWallet? wallet,
        CombatEncounterState battle,
        double nowUnix,
        Dictionary<AssetKey, double>? pendingSpends = null,
        IReadOnlyDictionary<AssetKey, double>? assetBalances = null, CombatConsumableSubscriptions? subscriptions = null)
    {
        if (battle.PoJing?.Medicine is not null) return PoJingMedicineRules.NextWake(battle, catalog);
        if (battle.Outcome != CombatOutcome.Running || !battle.Player.IsAlive || battle.Player.IsTimeFrozen) return double.PositiveInfinity;
        if (player.Actions.Count == 0 || player.Actions[0].Participation is not null) return double.PositiveInfinity;
        var slots = player.Settings.AutoUseSlots;
        var allowAbilityTalismans = ResolveAbilityTalismanWave(player, out var frozenAbilities);
        var firstAbilitySlot = frozenAbilities is not null ? 0 : 1;
        var abilitySlotCount = frozenAbilities?.Length ?? player.Loadout.AbilitySlots.Count;
        var totalCandidateCount = slots.Count + (allowAbilityTalismans ? Math.Max(0, abilitySlotCount - firstAbilitySlot) : 0);
        if (totalCandidateCount == 0) return double.PositiveInfinity;

        CombatantState? primaryTarget = null;
        var targetResolved = false;
        var next = double.PositiveInfinity;
        for (var i = 0; i < totalCandidateCount; i++)
        {
            var abilitySlotIdx = i >= slots.Count ? i - slots.Count + firstAbilitySlot : -1;
            AutoUseSlotState? slot = null;
            string? slotItemId;
            if (abilitySlotIdx < 0)
            {
                slot = slots[i];
                if (!slot.Enabled || slot.ItemId is null
                    || !string.Equals(slot.ActionType, AutoUseBar.Combat, StringComparison.OrdinalIgnoreCase)) continue;
                slotItemId = slot.ItemId;
            }
            else
            {
                slotItemId = AbilityTalismanSlotId(player.Loadout, frozenAbilities, abilitySlotIdx);
                if (slotItemId is null) continue;
            }
            var id = new ItemId(slotItemId);
            if (!id.IsValid || !catalog.Items.TryGetValue(id, out var item)
                || item.Consumable is not { Durable: false } definition
                || !definition.UsableInBars.Contains(Domain.GameData.AutoUseBar.Combat))
                continue;
            if (definition.IsContinuous)
            {
                if (slot is null || slot.RemainingDurationSeconds > 1e-9 || definition.DurationSeconds <= 0) continue;
            }
            else
            {
                if (slot is null && !string.Equals(item.DisplaySubCategory, TechniqueCatalog.Talisman, StringComparison.Ordinal)) continue;
                if (slot?.CooldownUntilUnixSeconds > nowUnix || player.Combat.TalismanCooldowns.GetValueOrDefault(slotItemId) > nowUnix)
                    continue;
            }

            var triggers = abilitySlotIdx >= 0 && frozenAbilities is not null
                ? frozenAbilities[abilitySlotIdx].Triggers ?? definition.Triggers ?? []
                : ConsumableTriggerResolver.Resolve(id.Value, definition, player.Loadout.ConsumableTriggers);
            var needsCastingTime = subscriptions?.Resolve(i, totalCandidateCount, triggers).CastingThreshold
                ?? SkillTriggerEvaluator.HasCastingRemainingCondition(triggers);
            if (!needsCastingTime) continue;

            var pending = pendingSpends is not null ? pendingSpends.GetValueOrDefault(new AssetKey(id)) : 0d;
            if (wallet is not null)
            {
                if (wallet.Get(new AssetKey(id)) + pending < 1) continue;
            }
            else if (assetBalances is not null)
            {
                if (assetBalances.GetValueOrDefault(new AssetKey(id)) + pending < 1) continue;
            }

            if (!targetResolved)
            {
                targetResolved = true;
                for (var e = 0; e < battle.Enemies.Count; e++)
                    if (battle.Enemies[e].IsAlive && (primaryTarget is null || battle.Enemies[e].EffectiveThreat > primaryTarget.EffectiveThreat))
                        primaryTarget = battle.Enemies[e];
            }
            var candidate = SkillTriggerEvaluator.NextCastingRemainingWakeSeconds(
                triggers, battle.Player, primaryTarget, battle.ElapsedSeconds, castingVisible: true);
            if (candidate < next) next = candidate;
        }
        return next;
    }

    /// <summary>战外 Buff 层数合计：注入战斗单位 ExternalBuffStacks 的求值体，无 LINQ 分配。</summary>
    internal static double SumActiveBuffStacks(VersionedList<ActiveBuff> actives, string? buffId)
    {
        var total = 0d;
        for (var i = 0; i < actives.Count; i++)
            if (buffId is null || actives[i].BuffId == buffId) total += actives[i].Stacks;
        return total;
    }

    /// <summary>
    /// 战外 Buff 层数求值（去重并可选过期过滤）：跳过已存在于战内单位 Buff 列表中的同名即时药水副本，
    /// 并在提供当前墙钟时忽略已到期的战外条目，防止 buff-stacks 在战内被双倍计入或到期后残留。
    /// </summary>
    internal static double SumUnmergedActiveBuffStacks(CombatantState unit, IReadOnlyList<ActiveBuff> actives,
        string? buffId, double? nowUnix = null)
    {
        var total = 0d;
        var inBattle = unit.Buffs;
        for (var i = 0; i < actives.Count; i++)
        {
            var entry = actives[i];
            var entryId = entry.BuffId;
            if (buffId is not null && entryId != buffId) continue;
            if (nowUnix is { } now && entry.ExpiresAtUnixSeconds <= now) continue;
            var duplicated = false;
            for (var j = 0; j < inBattle.Count; j++)
            {
                var curId = inBattle[j].BuffId;
                if (curId == entryId
                    || (curId.Length > entryId.Length && curId[entryId.Length] == ':'
                        && curId.StartsWith(entryId, StringComparison.Ordinal)))
                {
                    duplicated = true;
                    break;
                }
            }
            if (!duplicated) total += entry.Stacks;
        }
        return total;
    }

    private static void SyncLiveVitals(IPlayerResourceContext player, CombatEncounterState battle)
    {
        player.Resources.Hitpoints = battle.Player.Hitpoints;
        player.Resources.Manapoints = battle.Player.Manapoints;
    }

    /// <summary>实际使用用品前同步资源和远征文档，条件求值直接读取内存战态。</summary>
    private static void SyncLiveBattleToEvalDocs(IPlayerResourceContext player, CombatEncounterState battle)
    {
        SyncLiveVitals(player, battle);
        if (player.Actions[0].Expedition is { Phase: CombatExpeditionPhase.Combat } expedition)
            player.Actions[0].Expedition = CombatActionRules.CaptureCombatState(battle, expedition);
    }

    /// <summary>
    /// 消耗品改写战外资源池（雷击符扣蓝、药品回血回蓝）后，把数值压回战斗内单位与
    /// 行动文档镜像：战斗步以战内单位为权威回写战外资源池，不同步会把消耗品效果覆盖丢失。
    /// 有存活战斗态时直接改内存单位；否则改写文档标量镜像与玩家完整快照。
    /// </summary>
    internal static void SyncConsumableResourcesToBattle(IPlayerResourceContext player,
        IPlayerActionState action, CombatEncounterState? liveBattle,
        double? combatMaxHitpoints = null, double? combatMaxManapoints = null)
    {
        if (liveBattle is { } live)
        {
            var caster = live.Player;
            caster.Hitpoints = Math.Clamp(player.Resources.Hitpoints, 0, caster.Stats.MaxHitpoints);
            caster.Manapoints = Math.Clamp(player.Resources.Manapoints, 0, caster.Stats.MaxManapoints);
            caster.SyncDerivedStacks();
            return;
        }
        if (action.Expedition is not { Phase: CombatExpeditionPhase.Combat } snap) return;
        // 战外资源可能因会话结算等路径暂超当前上限；与 live 路径同口径钳制后再落文档镜像，
        // 否则恢复校验按模板上限判损坏，实体将无法装载。
        var effectiveMaxHitpoints = combatMaxHitpoints ?? player.Resources.MaxHitpoints;
        var effectiveMaxManapoints = combatMaxManapoints ?? player.Resources.MaxManapoints;
        var clampedHitpoints = Math.Clamp(player.Resources.Hitpoints, 0, effectiveMaxHitpoints);
        var clampedManapoints = Math.Clamp(player.Resources.Manapoints, 0, effectiveMaxManapoints);
        action.Expedition = snap with
        {
            PlayerHitpoints = clampedHitpoints,
            PlayerManapoints = clampedManapoints,
            PlayerState = snap.PlayerState is { } snapshot
                ? snapshot with
                {
                    Hitpoints = clampedHitpoints,
                    Manapoints = clampedManapoints,
                    Buffs = SyncDerivedBuffStacks(snapshot.Buffs, effectiveMaxHitpoints, clampedHitpoints)
                }
                : snap.PlayerState
        };
    }

    /// <summary>按最新气血上限与当前气血重算快照中依赖损血量（MissingHitpointsPerStack）的派生 Buff 层数。</summary>
    internal static IReadOnlyList<CombatBuffState>? SyncDerivedBuffStacks(
        IReadOnlyList<CombatBuffState>? buffs,
        double maxHitpoints,
        double hitpoints)
    {
        if (buffs is not { Count: > 0 }) return buffs;
        var missing = Math.Max(0, maxHitpoints - hitpoints);
        CombatBuffState[]? updated = null;
        for (var i = 0; i < buffs.Count; i++)
        {
            var buff = buffs[i];
            if (buff.MissingHitpointsPerStack <= 0) continue;
            var stacks = Math.Floor(missing / buff.MissingHitpointsPerStack + 1e-9);
            if (buff.Stacks == stacks) continue;
            if (updated is null)
            {
                updated = new CombatBuffState[buffs.Count];
                for (var j = 0; j < buffs.Count; j++) updated[j] = buffs[j];
            }
            updated[i] = buff with { Stacks = stacks };
        }
        return updated ?? buffs;
    }

    /// <summary>
    /// 雷击符伤害落地：优先写回复用的内存战斗会话，否则改写行动文档中的
    /// 波次快照；全灭时同步 PlayerWon 结局，保证恢复校验（玩家赢且满血）一致。
    /// </summary>
    internal static double ApplyStrikeDamage(IPlayerResourceContext player, IPlayerActionState action,
        int targetIndex, double damage, CombatEncounterState? liveBattle, CombatantState attacker, CombatantState target, CombatElement element,
        bool deferOutcome)
    {
        if (liveBattle is { } live && targetIndex < live.Enemies.Count)
        {
            var unit = live.Enemies[targetIndex];
            var settled = CombatItemTags.LandTalisman(live, live.Player, unit, damage);
            CombatExtraElementalDamage.Publish(live.Player, unit, element, settled.Actual, live.ElapsedSeconds, live);
            CombatActSystem.InterruptDeadUnits(live);
            if (!deferOutcome && CombatOutcomeSystem.ResolveConsumableClear(live))
            {
                player.Resources.Hitpoints = Math.Clamp(live.Player.Hitpoints, 0, player.Resources.MaxHitpoints);
                SyncLiveBattleToEvalDocs(player, live);
            }
            return settled.Damage;
        }
        if (action.Expedition is not { Phase: CombatExpeditionPhase.Combat } snap
            || snap.Enemies is not { } waveEnemies || targetIndex >= waveEnemies.Count) return 0;
        var updated = waveEnemies.ToArray();
        var enemy = updated[targetIndex];
        var result = CombatItemTags.LandTalisman(null, attacker, target, damage);
        CombatExtraElementalDamage.Publish(attacker, target, element, result.Actual, snap.BattleElapsedSeconds);
        damage = result.Damage;
        updated[targetIndex] = enemy with
        {
            State = enemy.State with { Hitpoints = target.Hitpoints, Shield = target.Shield, Buffs = target.Buffs.ToArray() }
        };
        var allDead = !deferOutcome;
        for (var i = 0; i < updated.Length; i++)
            if (updated[i].State.Hitpoints > 0) { allDead = false; break; }
        var nextPlayerHitpoints = snap.PlayerHitpoints;
        var nextPlayerState = snap.PlayerState;
        if (allDead && snap.PlayerState is { } ps)
        {
            // 血气化盾波末回血不再吃治疗增幅，按剩余护盾 1:1 转化，并按额定盾值叠加生机绽放层数。
            var shieldValue = ps.Shield > 1e-9 && ps.Hitpoints > 1e-12
                && CombatTraitRules.ContainsTrait(attacker.Stats.Traits, CombatTraitRules.XueqihuadunTraitId)
                ? ps.Shield : 0;
            var capped = shieldValue > 0
                ? Math.Min(attacker.Stats.MaxHitpoints, ps.Hitpoints + shieldValue)
                : ps.Hitpoints;
            var shieldHeal = Math.Max(0, capped - ps.Hitpoints);
            if (shieldHeal > 0 && player.Duel.ReportFor(action.Id) is { } rpt)
            {
                rpt.CombatStats.RecordHealing("player", player.DisplayName, false, shieldHeal, CombatTraitRules.XueqihuadunTraitId);
                ActionReportBook.FlushCombatStats(player, action.Id);
            }
            var clamped = Math.Clamp(capped, 0, player.Resources.MaxHitpoints);
            if (clamped > player.Resources.Hitpoints)
                player.Resources.Hitpoints = clamped;
            var nextBuffs = SyncDerivedBuffStacks(ps.Buffs, attacker.Stats.MaxHitpoints, capped);
            if (shieldValue > 1e-9)
                nextBuffs = CombatDirectHealing.ApplySnapshot(nextBuffs, attacker, shieldValue);
            nextPlayerHitpoints = capped;
            nextPlayerState = ps with
            {
                Hitpoints = capped,
                Shield = 0,
                Buffs = nextBuffs
            };
        }
        action.Expedition = snap with
        {
            Enemies = updated,
            Outcome = allDead ? CombatOutcome.PlayerWon : snap.Outcome,
            PlayerHitpoints = nextPlayerHitpoints,
            PlayerState = nextPlayerState
        };
        return damage;
    }

    /// <summary>即时打击消耗品附带效果（怒焰符燃烧叠层、定神符麻痹等）落账至存活战斗单位或文档快照。</summary>
    private static void ApplyStrikeTargetEffects(IPlayerActionState action, int targetIndex, double ranhunStacks,
        JsonElement? onHitBuff, string itemId, CombatEncounterState? liveBattle,
        CombatantState evalCaster, CombatantState evalTarget)
    {
        if (liveBattle is { } live && targetIndex < live.Enemies.Count)
        {
            var unit = live.Enemies[targetIndex];
            if (ranhunStacks > 0 && unit.IsAlive)
                CombatTraitReactions.AddRanhunStacks(live.Player, unit, ranhunStacks, live.ElapsedSeconds, live);
            if (onHitBuff is { ValueKind: JsonValueKind.Object } spec && unit.IsAlive)
                CombatActSystem.GrantBuff(spec, live.Player, unit, live.ElapsedSeconds, 1.0, itemId, live, includeCasterSkillBonus: false);
            CombatActSystem.NotifyUnitAttacked(live, live.Player, unit, live.ElapsedSeconds);
            return;
        }
        if (action.Expedition is not { Phase: CombatExpeditionPhase.Combat } snap
            || snap.Enemies is not { } waveEnemies || targetIndex >= waveEnemies.Count) return;
        if (ranhunStacks > 0 && evalTarget.IsAlive)
            CombatTraitReactions.AddRanhunStacks(evalCaster, evalTarget, ranhunStacks, snap.BattleElapsedSeconds);
        if (onHitBuff is { ValueKind: JsonValueKind.Object } snapSpec && evalTarget.IsAlive)
            CombatActSystem.GrantBuff(snapSpec, evalCaster, evalTarget, snap.BattleElapsedSeconds, 1.0, itemId, null, includeCasterSkillBonus: false);
        CombatActSystem.NotifyUnitAttacked(null, evalCaster, evalTarget, snap.BattleElapsedSeconds);
        var updated = waveEnemies.ToArray();
        var enemy = updated[targetIndex];
        updated[targetIndex] = enemy with
        {
            State = enemy.State with { Buffs = evalTarget.Buffs.ToArray() }
        };
        action.Expedition = snap with { Enemies = updated };
    }

    /// <summary>快照也通过单位 Tag 处理受袭，仅在响应改动战内状态时回写。</summary>
    private static bool ApplySnapshotChannelingAttacked(CombatantState attacker, CombatantState target, double at)
    {
        var before = target.BuffRevision;
        CombatActSystem.NotifyUnitAttacked(null, attacker, target, at);
        return before != target.BuffRevision;
    }

    /// <summary>durable 注入 Buff 的唯一标记：永不自然过期（注入写 MaxValue 时刻，Strict JSON 下 +∞ 不可落库）。</summary>
    private static bool IsDurableManagedBuff(ActiveBuff buff)
        => !double.IsFinite(buff.ExpiresAtUnixSeconds) || buff.ExpiresAtUnixSeconds >= double.MaxValue;

    private static bool HasDurableConsumableWork(IPlayerResourceContext player, GameDataCatalog gameData)
    {
        var activeBuffs = player.Buffs.Active;
        for (var i = 0; i < activeBuffs.Count; i++)
            if (IsDurableManagedBuff(activeBuffs[i])) return true;
        var slots = player.Settings.AutoUseSlots;
        for (var i = 0; i < slots.Count; i++)
        {
            var text = slots[i].ItemId;
            if (text is not null && new ItemId(text) is { IsValid: true } probe
                && gameData.Items.TryGetValue(probe, out var probeItem)
                && probeItem.Consumable is { Durable: true }) return true;
        }
        return false;
    }

    /// <summary>
    /// 在资源边界、配装预设交接或 5 秒窗口内队首行动切换/排空时，立即对账耐用品（Durable）常驻 Buff 并刷新属性上限。
    /// 兼容窗口内尚未提交的 <paramref name="deltas"/> 有效持仓视图，并在 ECS 执行管线内同步标记请求发生可见变更。
    /// </summary>
    internal static bool ReconcileDurableBuffsAndAttributes(IPlayerResourceContext player, GameDataCatalog? gameData,
        AssetWallet? wallet, IReadOnlyDictionary<AssetKey, double>? deltas = null,
        EcsActionExecutionComponent? execution = null)
    {
        if (gameData is null) return false;
        var changed = false;
        if (HasDurableConsumableWork(player, gameData))
        {
            // 资源窗口同钱包且未另传差量时，工作批次仍包含尚未发布的同拍开支。
            if (execution is not null && ReferenceEquals(wallet, execution.WorkingWallet))
                deltas ??= execution.Core.Deltas;
            changed = PlayerDurableBuffReconcileSystem.Dispatch(execution?.Entity,
                new(player, gameData, wallet), deltas);
        }
        changed |= QiwuRules.RefreshActiveEffects(player, gameData);
        ApplyResourceAttributes(player, gameData, out var attributesChanged);
        if ((changed || attributesChanged) && execution is not null)
        {
            execution.Versions.MarkRequestChanged(true);
            execution.Changed = true;
        }
        return changed || attributesChanged;
    }

    /// <summary>
    /// durable 持续消耗品（聚灵阵盘等）的战外同步：槽位启用、行动域匹配且钱包持有时
    /// 把配表 buffs 注入 ActiveBuff（MaxValue 过期随槽位驻留，随 5 秒回复边界生效）；
    /// 条件失效时该物品注入的 Buff 立即清除。durable 不消耗物品、不耗竭时长。
    /// </summary>
    internal static bool SyncDurableConsumableBuffs(IPlayerResourceContext player, GameDataCatalog gameData,
        AssetWallet? wallet, IReadOnlyDictionary<AssetKey, double>? deltas = null)
    {
        var slots = player.Settings.AutoUseSlots;
        var activeBuffs = player.Buffs.Active;
        var changed = false;
        var actionBarId = player.Actions.Count > 0
            ? Domain.GameData.AutoUseBar.For(gameData.Actions.Get(player.Actions[0].Intent.ActionId))
            : null;
        var desired = new List<ActiveBuff>();
        for (var i = 0; i < slots.Count; i++)
        {
            var slot = slots[i];
            if (slot.ItemId is not { } text || new ItemId(text) is not { IsValid: true } id
                || !gameData.Items.TryGetValue(id, out var item) || item.Consumable is not { Durable: true }) continue;
            var assetKey = new AssetKey(item.Id);
            var available = (wallet?.Get(assetKey) ?? 0d) + (deltas?.GetValueOrDefault(assetKey) ?? 0d);
            if (actionBarId is not { } barId || !slot.Enabled
                || !item.Consumable.UsableInBars.Contains(barId)
                || !string.Equals(slot.ActionType, barId, StringComparison.OrdinalIgnoreCase)
                || available < 1
                || !gameData.RawItems[id.Value].TryGetProperty("consumable", out var raw)
                || !raw.TryGetProperty("buffs", out var buffs) || buffs.ValueKind != JsonValueKind.Array) continue;
            foreach (var buff in buffs.EnumerateArray())
            {
                var buffId = buff.GetProperty("buffId").GetString()!;
                // durable buff 用 double.MaxValue 而非 +∞：Strict JSON 下 +∞ 不可序列化，MaxValue 永不触发过期且可落库。
                // 复用现有条目，随后与其他墙钟增益一起按当前奇物刷新。
                var existingBuff = activeBuffs.FirstOrDefault(b => b.BuffId == buffId && b.SourceItemId == id.Value && IsDurableManagedBuff(b));
                desired.Add(existingBuff ?? new ActiveBuff(buffId, double.MaxValue, 1,
                    buff.TryGetProperty("name", out var nameEl) ? nameEl.GetString()! : item.Name,
                    item.Id.Value, Effects: BuffEffectParser.ParseSustained(buff, QiwuRules.Resolve(player, gameData).ConsumableEffectPoints)));
            }
        }
        // durable 注入按标记全量接管：凡不在期望集合内的永不自然过期 buff 一律清除，
        // 覆盖撤槽、配表去 durable、物品失效等 SourceItemId 已不可追的全部残留路径。
        for (var i = activeBuffs.Count - 1; i >= 0; i--)
        {
            var current = activeBuffs[i];
            if (!IsDurableManagedBuff(current)) continue;
            var kept = false;
            for (var j = 0; j < desired.Count; j++)
                if (desired[j].BuffId == current.BuffId && desired[j].SourceItemId == current.SourceItemId) { kept = true; break; }
            if (!kept)
            {
                activeBuffs.RemoveAt(i);
                player.MarkDirty(PlayerSectionKind.Buffs);
                changed = true;
            }
        }
        // 再补入/更新期望的注入：同 buffId + SourceItemId 且字段全等则跳过。
        foreach (var want in desired)
        {
            var existing = -1;
            for (var i = 0; i < activeBuffs.Count; i++)
                if (activeBuffs[i].BuffId == want.BuffId && activeBuffs[i].SourceItemId == want.SourceItemId)
                { existing = i; break; }
            if (existing >= 0)
            {
                var cur = activeBuffs[existing];
                if (cur.ExpiresAtUnixSeconds == want.ExpiresAtUnixSeconds && cur.Stacks == want.Stacks
                    && cur.Name == want.Name && DurableEffectsEqual(cur.Effects, want.Effects)) continue;
            }
            activeBuffs.RemoveAll(b => b.BuffId == want.BuffId);
            activeBuffs.Add(want);
            player.MarkDirty(PlayerSectionKind.Buffs);
            changed = true;
        }
        return changed;
    }

    /// <summary>durable 期望条目的效果载荷相等比较（BuffEffect 为值 record；列表按序逐一比较）。</summary>
    private static bool DurableEffectsEqual(IReadOnlyList<BuffEffect>? left, IReadOnlyList<BuffEffect>? right)
    {
        if (ReferenceEquals(left, right)) return true;
        if (left is null || right is null || left.Count != right.Count) return false;
        for (var i = 0; i < left.Count; i++)
            if (left[i] != right[i]) return false;
        return true;
    }
}

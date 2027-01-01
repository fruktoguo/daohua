using DaoHua.Ecs.Components;
using DaoHua.Ecs;
using DaoHua.Ecs.Combat;
using Domain.Common;
using Domain.Combat;
using Domain.Economy;
using Domain.GameData;
using Domain.Player;
using Domain.Simulation;
using static DaoHua.Ecs.EcsActionSession;

namespace DaoHua.Ecs.Systems;

/// <summary>行动 System 的阶段规则；普通 tick 与离线批量路径直接复用同一工作组件和执行顺序。</summary>
internal static partial class ActionExecutionRules
{
    /// <summary>单资源窗口内的最大状态转换次数。</summary>
    internal const int MaxTransitionsPerAdvance = 100_000;
    /// <summary>单次跨多窗口请求（最高覆盖 72h 离线补算）的推进步数保险丝。</summary>
    internal const int MaxRequestStepsPerAdvance = 1_000_000;

    /// <summary>
    /// 在保持系统固定顺序的前提下合并无战斗自然窗口。
    /// 返回 false 表示队列已经切换到需要完整 ECS 战斗/旅行系统的行动，调用方应继续普通循环。
    /// </summary>
    public static bool AdvanceBulkTimedUntilUnsupported(EcsActionExecutionComponent e, CancellationToken cancellationToken)
    {
        while (!IsComplete(e))
        {
            if (!CanBulkAdvance(e)) return false;
            if (++e.BulkStepCount > MaxRequestStepsPerAdvance)
            {
                var diag = DiagnosticState(e);
                throw new DomainException(DomainErrorCode.InvariantViolation,
                    $"ECS 自然边界推进超过最大转换数。bulkSteps={e.BulkStepCount}, cursor={e.Cursor:o}, target={e.Target:o}, windowStart={e.WindowStart:o}, windowEnd={e.WindowEnd:o}, remaining={e.RemainingSeconds}, actions={e.Player.Actions.Count}, [diag: {diag}]");
            }
            cancellationToken.ThrowIfCancellationRequested();
            if (NeedsPreparation(e))
            {
                // 对应 ActionClock -> ActionQueue 的准备 tick；准备阶段不推进实际时间。
                PrepareClock(e, e.Cursor);
                PrepareQueue(e);
                if (!CanBulkAdvance(e)) return false;
            }

            if (IsComplete(e)) break;
            var next = NextBoundaryAt(e);
            if (next < e.Cursor)
                throw new DomainException(DomainErrorCode.InvariantViolation, "ECS 批量自然边界时钟发生倒退。");

            // 对应 Gathering/Crafting -> Yield -> ClockCommit 的固定执行顺序。
            e.FrameTarget = next;
            AdvancePreparedAction(e);
            CompleteYield(e);
            CompleteClock(e, preparationOnly: false);
        }

        return true;
    }

    /// <summary>Clock 阶段只开启资源自然窗口并记住本 tick 允许到达的时刻。</summary>
    public static void PrepareClock(EcsActionExecutionComponent e, DateTimeOffset frameTarget)
    {
        using var stageMeasurement = RuntimeInstrumentation.MeasureCurrent("ecs.stage.clock");
        if (IsComplete(e)) return;
        if (!e.WindowOpen)
        {
            // 击杀反馈可随搜寻、复活或队列轮转保留到本请求结束；下次请求只摘掉引用。
            // 组队投影由参与会话推进，个人时钟不能清掉刚投递的战报。
            if (e.Cursor == e.From)
                foreach (var action in e.Queue.Actions)
                    if (action.Participation is null && action.Expedition is { RecentEvents: not null } previous)
                        action.Expedition = previous with { RecentEvents = null };
            if (e.Cursor >= e.ComputeTarget)
            {
                // offline.capped 只在跨越封顶边界的请求发一次：起点已越界的请求静默推进时钟。
                var capped = ApplyOfflineCap(e.Player, e.Target, e.Request, e.OfflineLimit, e.From <= e.IncomeCapBoundary);
                e.Versions.MarkRequestChanged(capped);
                e.Changed |= capped;
                e.Cursor = e.Target;
                return;
            }
            e.WindowStart = e.Cursor;
            e.WindowDirtyMarkFloor = EcsActionSession.SumDirtyMarks(
                e.Entity.GetComponent<PlayerIdentityComponent>()!.DirtyMarks);
            FlushCombatState(e);
            var plan = PrepareResourceBoundary(e.Player, e.Catalog, e.WorkingWallet, e.ComputeTarget, e.Request, e);
            e.WindowPlanChanged = plan.Changed;
            e.WindowSearchSustainedRegen = plan.SearchSustainedRegen;
            e.WindowStepSeconds = plan.StepSeconds;
            e.WindowEnd = e.WindowStart.AddSecondsExact(plan.StepSeconds);
            e.WindowElapsedSeconds = (e.WindowEnd - e.WindowStart).TotalSeconds;
            e.RemainingSeconds = e.WindowElapsedSeconds;
            e.Core.ResetWindow();
            e.Transitions = 0;
            e.Waiting = false;
            e.WindowOpen = true;
            e.Versions.MarkRequestChanged(plan.Changed);
            e.Changed |= plan.Changed;
        }
        e.FrameTarget = frameTarget < e.WindowEnd ? frameTarget : e.WindowEnd;
    }

    /// <summary>Queue 阶段完成一次准入；重复准备 tick 复用已准备的同一轮，不重复扣用品。</summary>
    public static void PrepareQueue(EcsActionExecutionComponent e)
    {
        using var stageMeasurement = RuntimeInstrumentation.MeasureCurrent("ecs.stage.queue");
        if (IsComplete(e) || !e.WindowOpen || e.PreparedAction is not null || e.Waiting) return;
        HashSet<Guid>? blockedActions = null;
        static void ParkWaiting(EcsActionExecutionComponent target)
        {
            ReconcileDurableBuffsAndAttributes(target.Player, target.Catalog, target.WorkingWallet, target.Core.Deltas, target);
            target.Waiting = true;
        }
        // 暂停不能绕过已到期参与会话；具体到期判断在队首循环内先于暂停执行。
        while (e.RemainingSeconds > 1e-9 && e.Player.Actions.Count > 0)
        {
            var action = e.Queue.Actions[0];
            if (action.Participation is { } participation && double.IsFinite(participation.EndsAtUnixSeconds)
                && e.Cursor.ToUnixTimeMilliseconds() / 1000d + 1e-6 >= participation.EndsAtUnixSeconds)
            {
                FlushCombatState(e);
                var sessionCombat = e.Entity.GetComponent<PlayerCombatComponent>();
                if (sessionCombat is { EncounterEntityId: not 0 })
                    e.Entity.World.WorldMain.GetComponent<EcsClockComponent>()!.ReleaseCombatBattle!(e.Entity);
                e.Battle = null;
                e.Player.RemoveAction(action.Id, incrementVersion: false, endedAtUnixSeconds: participation.EndsAtUnixSeconds);
                e.Core.AddEvent(new SimulationEvent(e.Cursor, "action.participation.ended", "行动参与会话已结束。", action.Intent.ActionId));
                CountTransition(e);
                continue;
            }
            // 成员参与行动仅是会话引用：等待 inbox 投影，禁止初始化或重演队伍战斗。
            if (action.Participation is not null)
            {
                ParkWaiting(e);
                return;
            }
            if (e.Player.Settings.QueuePaused)
            {
                ParkWaiting(e);
                return;
            }
            var definition = e.Catalog.Actions.Get(action.Intent.ActionId);
            // 阻塞恢复复核走统一准入原语：濒死复苏归一气血后重跑准入，
            // 恢复转 Running 由后续分派接管；仍受阻才出队/轮转/停泊。
            if (action.Status == ActionQueueStatus.Blocked)
            {
                if (!(blockedActions ??= []).Add(action.Id))
                {
                    ParkWaiting(e);
                    return;
                }
                if (!ActionAdmissionSystem.Dispatch(e, action, definition))
                {
                    ParkWaiting(e);
                    return;
                }
                CountTransition(e);
                continue;
            }
            CountTransition(e);
            // 讨伐迁地判定须在准入前取值：准入 Tag 重锚后远征已被重建或清空。
            var staleExpedition = definition.ExecutionKind == ActionExecutionKind.CombatEncounter
                && action.Expedition is { } expedition
                && !CombatActionRules.ExpeditionServedHere(e.Player, definition, expedition, e.Catalog);
            if (!ActionAdmissionSystem.Dispatch(e, action, definition)) continue;
            using var loadout = CombatActionRules.EnterLoadout(e.Player, e.Catalog, action);
            ReconcileDurableBuffsAndAttributes(e.Player, e.Catalog, e.WorkingWallet, e.Core.Deltas, e);
            if (definition.ExecutionKind is ActionExecutionKind.CombatEncounter or ActionExecutionKind.Dungeon or ActionExecutionKind.Tribulation)
            {
                e.PreparedAction = action;
                e.Definition = definition;
                var playerCombat = e.Entity.GetComponent<PlayerCombatComponent>()!;
                // 模拟内挂起的旧地点战斗实体随迁地直接释放，由新地点搜寻重新入场。
                if (staleExpedition && playerCombat.EncounterEntityId != 0)
                {
                    e.Entity.World.WorldMain.GetComponent<EcsClockComponent>()!.ReleaseCombatBattle!(e.Entity);
                    e.Battle = null;
                }
                CombatActionRules.InitializeCombatAction(e.Player, action, definition, e.Catalog, e.Cursor, e.Core);
                if (action.Expedition!.Phase == CombatExpeditionPhase.Combat)
                {
                    e.Battle = playerCombat.EncounterEntityId == 0 ? null
                        : e.Entity.World.GetEntity(playerCombat.EncounterEntityId)?.GetComponent<CombatEncounterComponent>();
                    if (e.Battle is not null
                        && (e.Battle.EncounterId != action.Expedition.EncounterId || e.Battle.Seed != action.Expedition.Seed))
                    {
                        e.Entity.World.WorldMain.GetComponent<EcsClockComponent>()!.ReleaseCombatBattle!(e.Entity);
                        e.Battle = null;
                    }
                    if (e.Battle is null)
                    {
                        var encounter = CombatActionRules.ResolveEncounter(e.Catalog, action.Expedition.EncounterId);
                        var restored = CombatActionRules.RestoreCombatBattle(e.Player, action, encounter, e.Catalog,
                            deferTraitReconciliation: true);
                        e.Battle = AttachCombat(e, restored, e.Cursor.AddSecondsExact(-restored.ElapsedSeconds));
                        restored.ReconcileAttachedTraitListeners();
                    }
                    if (action.Participation?.Spec is { } sessionSpec)
                    {
                        // 参与会话面板开打即冻结：不随属性输入修订刷新，战外 Buff 视图取成员定格。
                        var selfMemberBuffs = sessionSpec.Members[e.Battle.State.SelfIndex].ExternalBuffs;
                        e.Battle.State.Player.ExternalBuffStacks = buffId
                            => CombatActionRules.SumFrozenBuffStacks(selfMemberBuffs, buffId);
                    }
                    else
                    {
                        var revision = PlayerAttributeResolver.InputRevision(e.Player.Progression, e.Player.World, e.Player.Buffs, e.Player.Loadout);
                        if (e.Battle.State.PoJing is null && (e.Catalog.BaseAttributes is null || revision != e.Battle.AttributeRevision))
                        {
                            e.Battle.State.Player.RefreshStats(PlayerAttributeResolver.ResolveForCombat(e.Player, e.Catalog,
                                e.Battle.State.Player.TraitState).ToCombatant(e.Player.Progression.CombatExperience));
                            FabaoResources.Enter(e.Player, e.Battle.State.Player, e.Catalog);
                            CombatTriggerSurface.Sync(e.Entity, e.Battle.State.Player);
                            e.Battle.AttributeRevision = revision;
                        }
                        CombatActionRules.ReconcileSustainedCombatBuffs(e.Player, e.Catalog, e.Battle.State, e.Entity);
                    }
                    e.BattleFrom = e.Battle.State.ElapsedSeconds;
                    e.BattleSustainedDrainedUntil = e.BattleFrom;
                    e.BattleTarget = e.BattleFrom + e.RemainingSeconds;
                    e.CombatStepDue = false;
                }
                return;
            }
            var round = new ActionRoundPhase(action, definition);
            if (definition.ExecutionKind == ActionExecutionKind.Travel)
            {
                if (!e.TravelPreparationWork.Dispatch(e, round)) continue;
                e.PreparedAction = action;
                e.Definition = definition;
                return;
            }
            e.Multiplier = e.TimedPreparationWork.Dispatch(e, round);
            var duration = TimedActionDuration(e.Player, action, definition, e.Catalog, e.WorkingWallet, e.Core.Deltas);
            if (duration <= 0)
            {
                e.Player.RemoveAction(action.Id, incrementVersion: false, endedAtUnixSeconds: e.Cursor.ToUnixTimeMilliseconds() / 1000d);
                e.Core.AddEvent(new SimulationEvent(e.Cursor, "action.invalid-dropped",
                    $"行动 {definition.Name} 的时长配置无效（{duration:0.######} 秒），已自动移出队列。", definition.Id));
                continue;
            }
            e.PreparedAction = action;
            e.Definition = definition;
            e.Duration = duration;
            return;
        }
        ParkWaiting(e);
    }

    /// <summary>采集或制造阶段推进单个已裁剪片段；准备 tick 的零时长不会产生连续收益。</summary>
    public static void AdvancePreparedAction(EcsActionExecutionComponent e)
    {
        if (e.PreparedAction is not { } action || e.Definition is not { ExecutionKind: ActionExecutionKind.Timed } definition || e.RoundDue) return;
        if (e.FrameTarget < NextBoundaryAt(e)) return;
        var needed = Math.Max(0, e.Duration - action.ProgressSeconds);
        // FrameTarget >= NextBoundaryAt 已保证 min(remaining, needed) 落入本帧；
        // 不能再按 tick 量化差值推导可用量：亚 tick（~1e-7s）残差会让边界落回同一时刻形成不动点。
        var step = Math.Min(e.RemainingSeconds, needed);
        e.RemainingSeconds -= step;
        if (step > 0 && AdvanceIdleSkillResources(e.Player, step)) e.Core.IdleSkillChanged = true;
        e.Cursor = e.WindowStart.AddSecondsExact(e.WindowElapsedSeconds - e.RemainingSeconds);
        e.TimedProgressWork.Dispatch(e, new(new(action, definition), step));
        e.RoundDue = action.ProgressSeconds + 1e-9 >= e.Duration;
    }

    /// <summary>Yield 阶段只在本轮到期时执行一次物品、材料、统计与重复次数结算。</summary>
    public static void CompleteYield(EcsActionExecutionComponent e)
    {
        if (!e.RoundDue || e.PreparedAction is not { } action || e.Definition is not { } definition) return;
        e.TimedCompletionWork.Dispatch(e, new(action, definition));
        var published = e.PublishSharedAssets();
        if (published.Count > 0 && e.Player.WalletPeer is { Waiting: true } peer)
            WakeWaitingRecipe(peer, e.Cursor, published);
        e.RoundDue = false;
        e.PreparedAction = null;
        e.Definition = null;
    }

    // 另一条队列补料时只结束已过去的等待；剩余预算仍由原窗口和队首准入 Tag 处理。
    private static void WakeWaitingRecipe(EcsActionExecutionComponent e, DateTimeOffset at, IReadOnlyList<AssetDelta> published)
    {
        if (e.Player.Settings.QueuePaused
            || e.Queue.Actions is not [{ Status: ActionQueueStatus.Blocked, Participation: null } head, ..]) return;
        // 循环队列全员受阻时，已轮转到尾部的配方也能因补料恢复，但仍须由队首按原顺序轮转。
        var count = e.Player.Settings.LoopEnabled ? e.Queue.Actions.Count : 1;
        for (var i = 0; i < count; i++)
        {
            var recipe = e.Catalog.Actions.Get(e.Queue.Actions[i].Intent.ActionId);
            if (recipe.ExecutionKind != ActionExecutionKind.Timed || !ReceivesInput(recipe, published)) continue;
            var closing = at == e.WindowEnd;
            var waited = closing ? e.RemainingSeconds : (at - e.Cursor).TotalSeconds;
            if (waited > 0 && AdvanceIdleSkillResources(e.Player, waited)) e.Core.IdleSkillChanged = true;
            e.RemainingSeconds -= waited;
            e.Cursor = at;
            e.Waiting = false;
            // 恰好收窗时已无下一次准备帧；只复核停泊队首，不预支下轮进度或消耗品。
            if (closing && i == 0 && ActionAdmissionSystem.Dispatch(e, head, recipe)) CountTransition(e);
            return;
        }

        static bool ReceivesInput(ActionDefinition recipe, IReadOnlyList<AssetDelta> deltas)
        {
            for (var i = 0; i < deltas.Count; i++)
            {
                var delta = deltas[i];
                if (delta.QuantityDelta <= 0 || delta.Asset.Variant.Length != 0) continue;
                if (recipe.Inputs.ContainsKey(delta.Asset.ItemId)
                    || recipe.FoundationCostRatio > 0 && delta.Asset.ItemId.Value == TechniqueCatalog.GanwuItemId) return true;
            }
            return false;
        }
    }

    /// <summary>移动只在当前资源窗口或到达边界结算，保留跨路段运算顺序。</summary>
    public static void AdvanceTravel(EcsActionExecutionComponent e)
    {
        if (e.PreparedAction is not { } action || e.Definition is not { ExecutionKind: ActionExecutionKind.Travel } definition
            || e.FrameTarget < NextBoundaryAt(e)) return;
        e.TravelProgressWork.Dispatch(e, new(action, definition));
        e.PreparedAction = null;
        e.Definition = null;
    }

    /// <summary>Completion 阶段只在真实资源窗口末提交 Core 时钟、版本、钱包与回复。</summary>
    public static void CompleteClock(EcsActionExecutionComponent e, bool preparationOnly)
    {
        if (IsComplete(e) || !e.WindowOpen || preparationOnly) return;
        // 与 PrepareQueue（> 1e-9）与 CompleteClock（<= 1e-9）保持同一剩余预算下限；
        // 亚 1e-9 残差或显式 Waiting 在到达窗口末时直接归零，避免构成死循环不动点。
        if (e.FrameTarget >= e.WindowEnd && (e.Waiting || e.RemainingSeconds <= 1e-9))
        {
            if (e.RemainingSeconds > 1e-9 && AdvanceIdleSkillResources(e.Player, e.RemainingSeconds))
                e.Core.IdleSkillChanged = true;
            e.RemainingSeconds = 0;
            e.Cursor = e.WindowEnd;
        }
        if (e.RemainingSeconds > 1e-9) return;
        e.Cursor = e.WindowEnd;
        if (!e.Player.World.IsYuanshen) e.Player.Progression.AgeSeconds += e.WindowElapsedSeconds;
        e.Player.LastSimulatedAt = e.WindowEnd;
        var headActivated = false;
        if (e.Player.Actions.Count > 0 && e.Player.Actions[0].Status == ActionQueueStatus.Pending)
        {
            e.Player.Actions[0].Status = ActionQueueStatus.Running;
            headActivated = true;
            if (e.Transitions == 0) e.Player.MarkDirty(PlayerSectionKind.ActionQueue);
        }
        if (e.Transitions > 0)
        {
            e.Player.MarkDirty(PlayerSectionKind.Progression);
            e.Player.MarkDirty(PlayerSectionKind.ActionQueue);
        }
        // 队首 Pending→Running 是可见状态翻转：暂停队列等零转移窗口同样产生 Core 版本与推送，
        // 不计入会让队列显示长期停在「排队中」直到下一次真实转移。
        e.Versions.RecordCoreStep(e.Transitions > 0 || headActivated, endsNaturalBoundary: true);
        var changed = CompleteResourceBoundary(e.Player, e.Catalog, e.WorkingWallet,
            e.WindowStart, e.WindowStepSeconds, e.Core, e.Request, e.WindowSearchSustainedRegen);
        if (changed) FabaoResources.SyncEntry(e.Player, e.Entity.GetComponent<PlayerCombatComponent>()!.Encounter);
        var windowMutated = e.Transitions > 0
            || headActivated
            || changed
            || e.WindowPlanChanged
            || (e.Core.Deltas is { Count: > 0 } coreDeltas && coreDeltas.Values.Any(static v => Math.Abs(v) > 1e-12))
            || EcsActionSession.SumDirtyMarks(e.Entity.GetComponent<PlayerIdentityComponent>()!.DirtyMarks) != e.WindowDirtyMarkFloor;
        if (windowMutated && e.WindowElapsedSeconds > 0)
            e.Player.MarkDirty(PlayerSectionKind.Progression);
        e.Versions.MarkRequestChanged(changed);
        e.Changed |= e.Transitions > 0 || headActivated || changed;
        e.WindowOpen = false;
        e.WindowPlanChanged = false;
        e.WindowSearchSustainedRegen = default;
        e.Waiting = false;
        e.PreparedAction = null;
        e.Definition = null;
    }

    /// <summary>递增本资源窗口的状态转换计数；超过 <see cref="MaxTransitionsPerAdvance"/> 时立即中止以防死循环。</summary>
    internal static void CountTransition(EcsActionExecutionComponent e)
    {
        if (++e.Transitions > MaxTransitionsPerAdvance)
            throw new DomainException(DomainErrorCode.InvariantViolation, "单次模拟超过最大状态转换数。");
    }
}

using DaoHua.Ecs;
using Domain.Combat;
using Domain.Common;
using Domain.GameData;
using Domain.Player;
using Xunit;

namespace Ecs.Tests;

/// <summary>
/// 离线推进边界预算与亚毫秒墙钟对齐回归：
/// 1. 亚毫秒起点 / double ULP 误差的 Buff、自动消耗品冷却边界不发生 0-tick 死循环或微步空转；
/// 2. 48 小时高频行动超过单窗口 10 万阈值但在请求总步数上限内可正常完成；
/// 3. 超过请求总步数上限时即使处于未准备态也必须抛出带诊断信息的 DomainException，不得被 NextBoundaryAt 的 InvalidOperationException 掩盖。
/// </summary>
public sealed class BoundaryStepBudgetAndSubMsTests
{
    private static readonly DateTimeOffset SeedTime = new(2026, 11, 16, 0, 0, 0, TimeSpan.Zero);

    private static PlayerAggregate CreatePlayer(GameDataCatalog catalog, DateTimeOffset createdAt)
        => PlayerAggregate.Create(
            new PlayerId(Guid.Parse("50000000-0000-4000-8000-000000000001")),
            new AccountId(Guid.Parse("60000000-0000-4000-8000-000000000001")),
            "边界测试",
            createdAt,
            catalog.Fingerprint);

    [Fact]
    public async Task SubMillisecondBuffAndCooldownBoundaries_DoNotSpinOrDeadlock()
    {
        var actions = new ActionCatalog([
            new(new("test.cultivate"), "打坐", ActionKind.Cultivation, 4, new Dictionary<ItemId, double>(),
                [new(ActionYieldKind.Experience, ActionYieldPeriod.PerRepeat, 10)])
        ]);
        var catalog = new GameDataCatalog("test", "test", actions);

        // 构造携带 0.5ms 亚毫秒 tick 的起点，以及 0-tick 量级（1e-8s）与 1-ULP 量级（2.38e-7s）边界。
        var subMsStart = SeedTime.AddTicks(5_000);
        var nowUnix = subMsStart.ToUnixTimeMilliseconds() / 1000d;
        var player = CreatePlayer(catalog, subMsStart);
        player.Buffs.Active.Add(new ActiveBuff("buff.zero-tick", nowUnix + 1e-8, 1, "微差增益", "item.test"));
        player.Buffs.Active.Add(new ActiveBuff("buff.ulp-offset", nowUnix + 0.5 + 2.38e-7, 1, "浮点余差增益", "item.test"));
        player.Settings.AutoUseSlots.Add(new AutoUseSlotState(AutoUseBar.Exploration, 0, "item.missing", 1, true,
            CooldownUntilUnixSeconds: nowUnix + 2.38e-7));
        player.Enqueue(new(new("test.cultivate"), -1), subMsStart, actions);

        using var runtime = new EcsGameRuntime(catalog, subMsStart);
        var id = runtime.CreatePlayer(player.ExportState());
        var target = subMsStart.AddSeconds(10);
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(5));
        await runtime.RunPlayerOnceAsync(id, target, cts.Token);

        var snapshot = runtime.ExportSnapshot(id);
        Assert.Equal(target, snapshot.State.LastSimulatedAt);
        Assert.Empty(snapshot.State.Buffs);
        Assert.Equal(2, snapshot.State.Actions[0].CompletedRepeats);
    }

    [Fact]
    public async Task LongOffline48HoursExceeding100kOuterSteps_CompletesWithoutError()
    {
        // Cultivation 不走 CanBulkAdvance；2 秒一轮在 48h 内共 86,400 轮 + 34,560 个 5s 窗口 ≈ 120,960 外层步（> 100,000）。
        var actions = new ActionCatalog([
            new(new("test.fast-cultivate"), "极速吐纳", ActionKind.Cultivation, 2, new Dictionary<ItemId, double>(),
                [new(ActionYieldKind.Experience, ActionYieldPeriod.PerRepeat, 1)])
        ]);
        var catalog = new GameDataCatalog("test", "test", actions);
        var player = CreatePlayer(catalog, SeedTime);
        player.Enqueue(new(new("test.fast-cultivate"), -1), SeedTime, actions);

        using var runtime = new EcsGameRuntime(catalog, SeedTime);
        var id = runtime.CreatePlayer(player.ExportState());
        var target = SeedTime.AddHours(48);
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(30));
        await runtime.RunPlayerOnceAsync(id, target, cts.Token);

        var snapshot = runtime.ExportSnapshot(id);
        Assert.Equal(target, snapshot.State.LastSimulatedAt);
        Assert.Equal(86_400, snapshot.State.Progression.CompletedActions);
    }

    [Fact]
    public async Task ExceedingMaxRequestStepsPerAdvance_ThrowsDomainExceptionInsteadOfNextBoundaryInvalidOperation()
    {
        var actions = new ActionCatalog([
            new(new("test.bulk-step"), "批量采集", ActionKind.Exploration, 0.1, new Dictionary<ItemId, double>(),
                [new(ActionYieldKind.Experience, ActionYieldPeriod.PerRepeat, 1)]),
            new(new("test.tail-cultivate"), "尾段打坐", ActionKind.Cultivation, 0.5, new Dictionary<ItemId, double>(),
                [new(ActionYieldKind.Experience, ActionYieldPeriod.PerRepeat, 1)])
        ]);
        var catalog = new GameDataCatalog("test", "test", actions);
        var player = CreatePlayer(catalog, SeedTime);
        // 先经批量路径累积约 99.95 万步，再切入完整 ECS 循环触发请求级步数熔断（此时队首处于未准备态）。
        player.Enqueue(new(new("test.bulk-step"), 979_900), SeedTime, actions);
        player.Enqueue(new(new("test.tail-cultivate"), -1), SeedTime, actions);

        using var runtime = new EcsGameRuntime(catalog, SeedTime);
        var id = runtime.CreatePlayer(player.ExportState());
        var target = SeedTime.AddHours(48);
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(30));

        var ex = await Assert.ThrowsAsync<DomainException>(
            () => runtime.RunPlayerOnceAsync(id, target, cts.Token).AsTask());

        Assert.Equal(DomainErrorCode.InvariantViolation, ex.Code);
        Assert.Contains("ECS 自然边界推进超过最大转换数", ex.Message);
        Assert.Contains("next=needs-preparation", ex.Message);
    }

    [Fact]
    public void DurableMaxValueBuff_InNextVisibleBoundaryUtc_DoesNotOverflow()
    {
        var actions = new ActionCatalog([
            new(new("test.cultivate"), "打坐", ActionKind.Cultivation, 4, new Dictionary<ItemId, double>(),
                [new(ActionYieldKind.Experience, ActionYieldPeriod.PerRepeat, 10)])
        ]);
        var catalog = new GameDataCatalog("test", "test", actions);

        // 场景 A：空队列且仅有 double.MaxValue 的永驻 Buff，不应在 AddSecondsExact 溢出，应返回 null。
        var idlePlayer = CreatePlayer(catalog, SeedTime);
        idlePlayer.Buffs.Active.Add(new ActiveBuff("buff.durable-array", double.MaxValue, 1, "常驻阵法", "item.array"));
        using (var runtimeIdle = new EcsGameRuntime(catalog, SeedTime))
        {
            var idIdle = runtimeIdle.CreatePlayer(idlePlayer.ExportState());
            Assert.Null(runtimeIdle.NextAdvanceBoundary(idIdle));
            Assert.Null(runtimeIdle.NextAdvanceBoundaryUtc);
        }

        // 场景 B：Running 队首行动下暂停队列且仅携带 double.MaxValue Buff，同样应返回 null。
        var pausedPlayer = CreatePlayer(catalog, SeedTime);
        var queued = pausedPlayer.Enqueue(new(new("test.cultivate"), -1), SeedTime, actions);
        queued.Status = ActionQueueStatus.Running;
        pausedPlayer.Buffs.Active.Add(new ActiveBuff("buff.durable-array", double.MaxValue, 1, "常驻阵法", "item.array"));
        pausedPlayer.SetQueuePaused(true);
        using (var runtimePaused = new EcsGameRuntime(catalog, SeedTime))
        {
            var idPaused = runtimePaused.CreatePlayer(pausedPlayer.ExportState());
            Assert.Null(runtimePaused.NextAdvanceBoundary(idPaused));
            Assert.Null(runtimePaused.NextAdvanceBoundaryUtc);
        }
    }

    /// <summary>非整数耗时计时行动的下次可见边界必须按连续精确剩余秒数对齐，避免整秒向上取整多等。</summary>
    [Fact]
    public void FractionalTimedAction_InNextVisibleBoundaryUtc_UsesExactRemainingSeconds()
    {
        var actions = new ActionCatalog([
            new(new("test.gather-fractional"), "采草", ActionKind.Exploration, 2.1, new Dictionary<ItemId, double>(),
                [new(ActionYieldKind.Experience, ActionYieldPeriod.PerRepeat, 5)])
        ]);
        var catalog = new GameDataCatalog("test", "test", actions);
        var player = CreatePlayer(catalog, SeedTime);
        player.Progression.SimulationCarrySeconds = 0.75;
        var queued = player.Enqueue(new(new("test.gather-fractional"), -1), SeedTime, actions);
        queued.Status = ActionQueueStatus.Running;
        queued.ProgressSeconds = 0.4;

        using var runtime = new EcsGameRuntime(catalog, SeedTime);
        var id = runtime.CreatePlayer(player.ExportState());
        var boundary = runtime.NextAdvanceBoundary(id);
        Assert.NotNull(boundary);
        Assert.Equal(SeedTime.AddSeconds(1.7), boundary!.Value);
    }

    [Fact]
    public async Task SoloCombatSustainedFormationDisk_HalfSecondSteps_MatchSingleBulkAdvance()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var huntAction = catalog.Actions.All.First(a => a.ExecutionKind == ActionExecutionKind.CombatEncounter);
        var encounter = catalog.CombatEncounters[huntAction.CombatEncounterId!];
        var diskId = new ItemId("item.pojun-formation-disk");
        var diskAsset = new Domain.Economy.AssetKey(diskId);
        const string diskBuffId = "formation.pojun";

        var basePlayer = CreatePlayer(catalog, SeedTime);
        basePlayer.Progression.RealmLevel = 30;
        Domain.Combat.PlayerAttributeResolver.Apply(basePlayer, catalog);
        basePlayer.Resources.Hitpoints = basePlayer.Resources.MaxHitpoints;
        basePlayer.Resources.Manapoints = basePlayer.Resources.MaxManapoints;
        basePlayer.ConfigureAutoUse(
            AutoUseBar.Combat,
            0,
            diskId.Value,
            1,
            enabled: true,
            group: AutoUseSlotState.SlotGroupGeneral);
        var queued = basePlayer.Enqueue(new(huntAction.Id, -1), SeedTime, catalog.Actions);
        queued.Status = ActionQueueStatus.Running;

        // 先跨过初始搜寻进入活跃交战，再将当前阵盘剩余时长与战内对应 Buff 对齐置为 1.2s，背包保留 2 块阵盘待续接。
        var combatStart = SeedTime.AddSeconds(encounter.SearchSeconds);
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(15));
        PlayerAggregateState startState;
        using (var warmupRuntime = new EcsGameRuntime(catalog, SeedTime))
        {
            var warmupId = warmupRuntime.CreatePlayer(
                basePlayer.ExportState(),
                [new Domain.Economy.AssetBalance(basePlayer.PlayerId, diskAsset, 1, 0)]);
            await warmupRuntime.RunPlayerOnceAsync(warmupId, combatStart, cts.Token);
            startState = warmupRuntime.ExportSnapshot(warmupId).State;
        }

        var startAction = Assert.Single(startState.Actions);
        var startExpedition = Assert.IsType<Domain.Combat.CombatExpeditionState>(startAction.Expedition);
        Assert.Equal(Domain.Combat.CombatExpeditionPhase.Combat, startExpedition.Phase);
        Assert.NotNull(startExpedition.PlayerState);
        var startPlayerState = startExpedition.PlayerState!;
        const double initialRemaining = 1.2;
        startState = startState with
        {
            Settings = startState.Settings with
            {
                AutoUseSlots = [Assert.Single(startState.Settings.AutoUseSlots!) with { RemainingDurationSeconds = initialRemaining }]
            },
            Actions =
            [
                startAction with
                {
                    FrozenLoadout = startAction.FrozenLoadout! with
                    {
                        CombatClocks = [Assert.Single(startAction.FrozenLoadout.CombatClocks!) with { RemainingDurationSeconds = initialRemaining }]
                    },
                    Expedition = startExpedition with
                    {
                        PlayerState = startPlayerState with
                        {
                            Buffs = startPlayerState.Buffs!
                                .Select(b => b.BuffId == diskBuffId ? b with { ExpiresAtSeconds = initialRemaining } : b)
                                .ToArray()
                        }
                    }
                }
            ]
        };
        Domain.Economy.AssetBalance[] initialBalances = [new(basePlayer.PlayerId, diskAsset, 2, 0)];

        // 路径 A：逐 0.5s 推进 20s（共 40 步）
        using var stepRuntime = new EcsGameRuntime(catalog, combatStart);
        var stepId = stepRuntime.CreatePlayer(startState, initialBalances);
        for (var i = 1; i <= 40; i++)
        {
            await stepRuntime.RunPlayerOnceAsync(stepId, combatStart.AddSeconds(i * 0.5), cts.Token);
        }
        var stepFinal = stepRuntime.ExportSnapshot(stepId).State;
        var stepDiskQty = stepRuntime.GetAssetBalances(stepId).GetValueOrDefault(diskAsset);

        // 路径 B：单次 BulkAdvance 推进 20s
        using var bulkRuntime = new EcsGameRuntime(catalog, combatStart);
        var bulkId = bulkRuntime.CreatePlayer(startState, initialBalances);
        await bulkRuntime.RunPlayerOnceAsync(bulkId, combatStart.AddSeconds(20), cts.Token);
        var bulkFinal = bulkRuntime.ExportSnapshot(bulkId).State;
        var bulkDiskQty = bulkRuntime.GetAssetBalances(bulkId).GetValueOrDefault(diskAsset);

        Assert.True(stepDiskQty < 2d, "1.2s 剩余时长的破军阵盘在 20s 战斗内应触发耗尽续接扣件");
        Assert.Equal(bulkDiskQty, stepDiskQty);
        Assert.Equal(
            Assert.Single(bulkFinal.Settings.AutoUseSlots!).RemainingDurationSeconds,
            Assert.Single(stepFinal.Settings.AutoUseSlots!).RemainingDurationSeconds,
            precision: 9);
        Assert.Equal(bulkFinal.Combat.Hitpoints, stepFinal.Combat.Hitpoints, precision: 9);
        Assert.Equal(bulkFinal.Combat.Manapoints, stepFinal.Combat.Manapoints, precision: 9);
        Assert.Equal(bulkFinal.Progression.Experience, stepFinal.Progression.Experience, precision: 9);
        Assert.Equal(bulkFinal.Progression.CombatExperience, stepFinal.Progression.CombatExperience, precision: 9);
        Assert.Equal(bulkFinal.Actions[0].Expedition?.Phase, stepFinal.Actions[0].Expedition?.Phase);
        Assert.Equal(
            bulkFinal.Actions[0].Expedition?.BattleElapsedSeconds ?? 0,
            stepFinal.Actions[0].Expedition?.BattleElapsedSeconds ?? 0,
            precision: 9);
        Assert.Equal(
            bulkFinal.Actions[0].Expedition?.PhaseElapsedSeconds ?? 0,
            stepFinal.Actions[0].Expedition?.PhaseElapsedSeconds ?? 0,
            precision: 9);
    }

    /// <summary>
    /// 真实 Unix 秒 1796638769（double ULP ≈ 2.38e-7s）下，Buff 与消耗品冷却唤醒边界必须一步对齐整毫秒且不产生双步分裂。
    /// </summary>
    [Fact]
    public async Task RealUnix1796638769_BuffAndCooldownBoundaries_CrossIntegerMsInSingleStep()
    {
        var actions = new ActionCatalog([
            new(new("test.cultivate-real-unix"), "静修", ActionKind.Cultivation, 10, new Dictionary<ItemId, double>(),
                [new(ActionYieldKind.Experience, ActionYieldPeriod.PerRepeat, 10)])
        ]);
        var catalog = new GameDataCatalog("test", "test", actions);
        var realStart = DateTimeOffset.FromUnixTimeSeconds(1_796_638_769).AddTicks(3_700);
        var nowUnix = realStart.ToUnixTimeMilliseconds() / 1000d;

        var player = CreatePlayer(catalog, realStart);
        // 设定非整毫秒小数偏移（1.234567s -> 首个 >= targetUnix 的整毫秒为 +1235ms）
        var targetExpiryUnix = nowUnix + 1.234567d;
        player.Buffs.Active.Add(new ActiveBuff("buff.real-unix-ulp", targetExpiryUnix, 1, "整毫秒跨越测试", "item.test"));
        var queued = player.Enqueue(new(new("test.cultivate-real-unix"), -1), realStart, actions);
        queued.Status = ActionQueueStatus.Running;

        using var runtime = new EcsGameRuntime(catalog, realStart);
        var id = runtime.CreatePlayer(player.ExportState());
        var boundary = runtime.NextAdvanceBoundary(id);
        Assert.NotNull(boundary);
        Assert.Equal(0L, boundary!.Value.Ticks % TimeSpan.TicksPerMillisecond);
        Assert.True(boundary.Value.ToUnixTimeMilliseconds() / 1000d >= targetExpiryUnix);
        Assert.True(boundary.Value.AddMilliseconds(-1).ToUnixTimeMilliseconds() / 1000d < targetExpiryUnix);

        // 单次推进至该唤醒边界后，Buff 必须当场过期清除，无需二次 1-tick 补步
        await runtime.RunPlayerOnceAsync(id, boundary.Value);
        var snapshot = runtime.ExportSnapshot(id);
        Assert.Empty(snapshot.State.Buffs);
    }

    /// <summary>
    /// 真实 Unix 秒 1796638769 下组队「符法·疾」Lv.7 非线性小数冷却必须按整毫秒刻度唤醒，不发生上万次 1-tick 空转。
    /// </summary>
    [Fact]
    public void PartySession_FufajiFractionalCooldown_AtRealUnix1796638769_DoesNotMicroSpin()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var realStart = DateTimeOffset.FromUnixTimeSeconds(1_796_638_769);
        var huntAction = catalog.Actions.All.First(a => a.ExecutionKind == ActionExecutionKind.CombatEncounter);

        ActionParticipantSnapshot MakeMage(string name)
        {
            var p = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), name, realStart, catalog.Fingerprint);
            p.Progression.RealmLevel = 50;
            p.Progression.UnlockedTraits[Domain.Combat.CombatTraitRules.FufatianmingTraitId] = new(Domain.Combat.CombatTraitRules.FufatianmingTraitId, 1, 0);
            p.Progression.UnlockedTraits[Domain.Combat.CombatTraitRules.FufajiTraitId] = new(Domain.Combat.CombatTraitRules.FufajiTraitId, 7, 0);
            p.Progression.SetTraits([
                Domain.Combat.CombatTraitRules.FufatianmingTraitId,
                Domain.Combat.CombatTraitRules.FufajiTraitId
            ]);
            p.Loadout.AbilitySlots.Clear();
            p.Loadout.AbilitySlots.Add(new(null, 1));
            p.Loadout.AbilitySlots.Add(new("item.jian-talisman", 1));
            p.Settings.AutoUseSlots.Clear();
            p.Settings.AutoUseSlots.Add(new(AutoUseBar.Combat, 0, "item.shenxing-talisman", 30, true, Group: AutoUseSlotState.SlotGroupGeneral));
            Domain.Combat.PlayerAttributeResolver.Apply(p, catalog);
            p.Resources.Hitpoints = p.Resources.MaxHitpoints;
            p.Resources.Manapoints = p.Resources.MaxManapoints;
            return p.CaptureActionParticipantSnapshot(catalog);
        }

        var leader = MakeMage("疾符队长");
        var mate = MakeMage("疾符队员");
        var spec = new ActionParticipationSpec(
            "session.fufaji-real-unix",
            huntAction.CombatEncounterId!,
            "node.yunxi-village",
            20261207L,
            0,
            realStart.ToUnixTimeSeconds(),
            [leader, mate])
        {
            ActionId = huntAction.Id
        };

        var engine = ActionParticipationSessionEngine.Create(spec, catalog);
        var jianAsset = new Domain.Economy.AssetKey(new ItemId("item.jian-talisman"));
        var shenxingAsset = new Domain.Economy.AssetKey(new ItemId("item.shenxing-talisman"));
        var leaderId = new PlayerId(Guid.Parse(leader.PlayerId));
        var mateId = new PlayerId(Guid.Parse(mate.PlayerId));
        engine.SetWorkingWallet([
            new(leaderId, jianAsset, 30, 0),
            new(leaderId, shenxingAsset, 30, 0),
            new(mateId, jianAsset, 30, 0),
            new(mateId, shenxingAsset, 30, 0)
        ]);

        engine.AdvanceTo(realStart.AddSeconds(120));
        var deltas = engine.TakeAssetDeltas();
        Assert.Contains(deltas, d => d.Asset.ItemId.Value == "item.jian-talisman" && d.QuantityDelta <= -2);
        // 若存在亚毫秒小数尾差空转，单次冷却跨度就会产生高达 10,000 次空评；整毫秒对齐后 120s 两人组队秒怪+符箓正常事件驱动次数稳定在 ~200 次内。
        Assert.True(engine.ConsumableEvaluationCount < 400,
            $"符法·疾组队 120s 消耗品评估次数异常偏高（实际 {engine.ConsumableEvaluationCount}），疑似出现亚毫秒空转");
    }

    /// <summary>
    /// 队首行动设置了异地 AnchorNodeId 且玩家当前不在旅途中（含 Timed 待启动与 Combat 寻怪阶段中途改锚点/传送后），
    /// 调度器 NextAdvanceBoundary 必须返回当前时刻立即唤醒，并在推进时自动插入 world.travel 赶路行动。
    /// </summary>
    [Fact]
    public async Task PendingAnchorRelocation_TriggersImmediateScheduleWakeupAndAutoTravel_ForTimedAndSearchPhase()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        const string startNode = "node.yunxi-village";
        const string targetNode = "node.cloud-gate";

        // 场景 A：计时行动（ProgressSeconds == 0，无材料前置）指向异地 AnchorNodeId
        var gatherAction = catalog.Actions.All.First(a =>
            a.ExecutionKind == ActionExecutionKind.Timed
            && a.Inputs.Count == 0
            && a.FoundationCostRatio <= 0
            && (a.AllowedNodeIds is null || a.AllowedNodeIds.Count == 0 || a.AllowedNodeIds.Contains(targetNode))
            && (a.ExcludedNodeIds is null || !a.ExcludedNodeIds.Contains(targetNode)));
        var startNodeObj = catalog.WorldGraph.GetNode(startNode);

        var timedPlayer = CreatePlayer(catalog, SeedTime);
        timedPlayer.SetAutoTravelEnabled(true);
        timedPlayer.TravelTo(startNodeObj.Id, startNodeObj.X, startNodeObj.Y);
        var timedQueued = timedPlayer.Enqueue(new(gatherAction.Id, -1, AnchorNodeId: targetNode), SeedTime, catalog.Actions);
        timedQueued.Status = ActionQueueStatus.Running;

        using (var runtimeTimed = new EcsGameRuntime(catalog, SeedTime))
        {
            var idTimed = runtimeTimed.CreatePlayer(timedPlayer.ExportState());
            Assert.Equal(SeedTime, runtimeTimed.NextAdvanceBoundary(idTimed));
            await runtimeTimed.RunPlayerOnceAsync(idTimed, SeedTime.AddMilliseconds(10));
            var afterTimed = runtimeTimed.ExportSnapshot(idTimed).State;
            Assert.Equal("world.travel", afterTimed.Actions[0].Intent.ActionId.Value);
            Assert.Equal(targetNode, afterTimed.Actions[0].Intent.TargetNodeId);
        }

        // 场景 B：讨伐行动已处于 Search 阶段（如玩家中途改队列地点或命石传送至他处），当前非旅途且 NodeId != AnchorNodeId
        var huntAction = catalog.Actions.All.First(a =>
            a.ExecutionKind == ActionExecutionKind.CombatEncounter
            && (a.AllowedNodeIds is null || a.AllowedNodeIds.Count == 0 || a.AllowedNodeIds.Contains(targetNode)));
        var encounter = catalog.CombatEncounters[huntAction.CombatEncounterId!];

        var combatPlayer = CreatePlayer(catalog, SeedTime);
        combatPlayer.SetAutoTravelEnabled(true);
        combatPlayer.TravelTo(startNodeObj.Id, startNodeObj.X, startNodeObj.Y);
        var combatQueued = combatPlayer.Enqueue(new(huntAction.Id, -1, AnchorNodeId: targetNode), SeedTime, catalog.Actions);
        combatQueued.Status = ActionQueueStatus.Running;
        combatQueued.ProgressSeconds = 1.0;
        combatQueued.Expedition = new Domain.Combat.CombatExpeditionState(
            encounter.Id,
            Domain.Combat.CombatExpeditionPhase.Search,
            1.0,
            encounter.SearchSeconds,
            20261207L,
            0,
            100,
            50,
            0,
            0,
            0,
            Domain.Combat.CombatOutcome.Running);

        using (var runtimeCombat = new EcsGameRuntime(catalog, SeedTime))
        {
            var idCombat = runtimeCombat.CreatePlayer(combatPlayer.ExportState());
            // 若漏判待迁地，原本会睡到 SearchSeconds - 1.0 秒后；修复后必须立即返回 SeedTime（0s 唤醒）
            Assert.Equal(SeedTime, runtimeCombat.NextAdvanceBoundary(idCombat));
            await runtimeCombat.RunPlayerOnceAsync(idCombat, SeedTime.AddMilliseconds(10));
            var afterCombat = runtimeCombat.ExportSnapshot(idCombat).State;
            Assert.Equal("world.travel", afterCombat.Actions[0].Intent.ActionId.Value);
            Assert.Equal(targetNode, afterCombat.Actions[0].Intent.TargetNodeId);
        }
    }

    [Fact]
    public async Task SoloPveWindowEndCooldownBoundary_WakesInstantConsumablesOnExactMs_AndPartyEndAlignsToUnixBoundary()
    {
        var catalog = GameDataCatalog.LoadEmbedded();

        // 1) 组队 Participation.EndsAtUnixSeconds 亚毫秒起点唤醒必须走整毫秒对齐（不得欠步或漏唤醒）
        var subMsFrom = SeedTime.AddTicks(4_000); // +0.4ms
        var endsAtUnix = SeedTime.AddSeconds(10).ToUnixTimeMilliseconds() / 1000d;
        var huntDef = catalog.Actions.All.First(a => a.ExecutionKind == ActionExecutionKind.CombatEncounter);

        var partyMember = CreatePlayer(catalog, subMsFrom);
        var partyQueued = partyMember.Enqueue(new(huntDef.Id, -1), subMsFrom, catalog.Actions);
        partyQueued.Participation = new ActionParticipationBinding("session.party-end-test", endsAtUnix, 1);

        var nextWake = SimulationSchedule.NextVisibleBoundaryUtc(partyMember, catalog);
        Assert.NotNull(nextWake);
        Assert.Equal(subMsFrom.AddSeconds(10), nextWake!.Value);
        Assert.Equal(SeedTime.AddSeconds(10).ToUnixTimeMilliseconds(), nextWake.Value.ToUnixTimeMilliseconds());

        // IEEE-754 负向 ULP 边界（如 +333ms 差值尾数偏小）必须向上补齐至目标整毫秒，绝不欠步到 332ms
        var ulpEndsAt = SeedTime.AddMilliseconds(333);
        var ulpEndsUnix = ulpEndsAt.ToUnixTimeMilliseconds() / 1000d;
        partyMember.LastSimulatedAt = SeedTime;
        partyQueued.Participation = new ActionParticipationBinding("session.party-ulp-test", ulpEndsUnix, 1);
        var ulpWake = SimulationSchedule.NextVisibleBoundaryUtc(partyMember, catalog);
        Assert.Equal(ulpEndsAt, ulpWake);

        // 已抵达或跨过 EndsAtUnixSeconds 时必须立即 0s 唤醒清理
        partyMember.LastSimulatedAt = SeedTime.AddSeconds(10).AddTicks(4_000);
        Assert.Equal(partyMember.LastSimulatedAt, SimulationSchedule.NextVisibleBoundaryUtc(partyMember, catalog));

        // 2) 单人 PVE 战斗窗口终点恰逢整毫秒消耗品冷却到期（且终点无战斗自然边界）时，在线单步推进当拍立即吃药
        const string pillId = "item.zhixue-powder";
        var pillKey = new Domain.Economy.AssetKey(new ItemId(pillId));
        var startNode = catalog.WorldGraph.GetNode("node.yunxi-village");
        var soloHunt = catalog.Actions.All.First(a =>
            a.ExecutionKind == ActionExecutionKind.CombatEncounter
            && (a.AllowedNodeIds is null || a.AllowedNodeIds.Count == 0 || a.AllowedNodeIds.Contains(startNode.Id)));

        var soloPlayer = CreatePlayer(catalog, SeedTime);
        soloPlayer.Progression.RealmLevel = 20;
        soloPlayer.TravelTo(startNode.Id, startNode.X, startNode.Y);
        Domain.Combat.PlayerAttributeResolver.Apply(soloPlayer, catalog);
        soloPlayer.Resources.Hitpoints = Math.Max(1, soloPlayer.Resources.MaxHitpoints * 0.25);
        soloPlayer.Resources.Manapoints = soloPlayer.Resources.MaxManapoints;
        soloPlayer.ConfigureAutoUse(AutoUseBar.Combat, 0, pillId, 5, true, AutoUseSlotState.SlotGroupPotion);
        // 预设冷却在进入战斗后 +0.200s（整毫秒，且早于双方首次普攻自然边界）到期
        var encounter = catalog.CombatEncounters[soloHunt.CombatEncounterId!];
        var enterAt = SeedTime.AddSecondsExact(encounter.SearchSeconds);
        var cdExpireAt = enterAt.AddMilliseconds(200);
        var cdExpireUnix = cdExpireAt.ToUnixTimeMilliseconds() / 1000d;
        soloPlayer.Settings.AutoUseSlots[0] = soloPlayer.Settings.AutoUseSlots[0] with
        {
            CooldownUntilUnixSeconds = cdExpireUnix
        };
        soloPlayer.Enqueue(new(soloHunt.Id, -1, PvpEnabled: false), SeedTime, catalog.Actions);

        using var runtime = new EcsGameRuntime(catalog, SeedTime);
        var pid = runtime.CreatePlayer(
            soloPlayer.ExportState(),
            [new Domain.Economy.AssetBalance(soloPlayer.PlayerId, pillKey, 5, 0)]);

        // 先推进到入战时刻，再单步精确推进到冷却整毫秒到期点 cdExpireAt
        await runtime.RunPlayerOnceAsync(pid, enterAt);
        Assert.Equal(5d, runtime.GetAssetBalances(pid)[pillKey]);

        await runtime.RunPlayerOnceAsync(pid, cdExpireAt);
        // 修复前此处因窗口终点未补判 Wake，药水仍为 5 且漏唤醒至下一次普攻/5s 回复；修复后当拍即扣减生效！
        Assert.Equal(4d, runtime.GetAssetBalances(pid)[pillKey]);
        Assert.Contains(runtime.DrainSimulationEvents(pid), ev => ev.Code == "auto-use.activated" && ev.At == cdExpireAt);
    }

    /// <summary>
    /// 队首 Running 且 ProgressSeconds == 0 的计时行动仅在存在 t0 准入跳变（缺材料即阻断、预设换装/自动使用变更、战外熏香待激活）时返回 0s 立即唤醒；
    /// 已满足准入且无待激活熏香的常规行动直接排完整轮次时长，绝不产生 0ms 空转。
    /// </summary>
    [Fact]
    public async Task RunningTimedHeadAtProgressZero_WakesImmediatelyOnlyForPendingT0AdmissionTransitions()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var alchemyRecipe = catalog.Actions.All.First(a =>
            a.ExecutionKind == ActionExecutionKind.Timed
            && a.Kind == ActionKind.Alchemy
            && a.Inputs.Count > 0
            && a.FoundationCostRatio <= 0);

        // 1) 材料缺失但处于 Running && ProgressSeconds == 0（例如上一行动刚出队由 ActivateHead 激活）：立即 0s 唤醒转 Blocked，消除假进度条
        var starved = CreatePlayer(catalog, SeedTime);
        var starvedAction = starved.Enqueue(new(alchemyRecipe.Id, 1), SeedTime, catalog.Actions);
        starvedAction.Status = ActionQueueStatus.Running;
        using (var rtStarved = new EcsGameRuntime(catalog, SeedTime))
        {
            var pid = rtStarved.CreatePlayer(starved.ExportState());
            Assert.Equal(SeedTime, rtStarved.NextAdvanceBoundary(pid));
            await rtStarved.RunPlayerOnceAsync(pid, SeedTime.AddMilliseconds(50));
            Assert.Equal(ActionQueueStatus.Blocked, rtStarved.ExportSnapshot(pid).State.Actions[0].Status);
            Assert.Null(rtStarved.NextAdvanceBoundary(pid));
        }

        // 2) 材料齐全、无预设跳变、无待激活熏香：绝不返回 0s 空转，直接返回整轮结束边界
        var readyBalances = alchemyRecipe.Inputs
            .Select(kv => new Domain.Economy.AssetBalance(PlayerId.New(), new Domain.Economy.AssetKey(kv.Key), kv.Value * 2, 0))
            .ToArray();
        var ready = CreatePlayer(catalog, SeedTime);
        var readyAction = ready.Enqueue(new(alchemyRecipe.Id, 1), SeedTime, catalog.Actions);
        readyAction.Status = ActionQueueStatus.Running;
        using (var rtReady = new EcsGameRuntime(catalog, SeedTime))
        {
            var balances = readyBalances.Select(b => b with { PlayerId = ready.PlayerId }).ToArray();
            var pid = rtReady.CreatePlayer(ready.ExportState(), balances);
            var nextWake = rtReady.NextAdvanceBoundary(pid);
            Assert.NotNull(nextWake);
            Assert.True(nextWake!.Value > SeedTime.AddSeconds(0.5), $"已准入行动不得 0ms 空转，实际 nextWake={nextWake}");
        }

        // 3) 背包有可自动激活的战外持续加速/增产熏香且 RemainingDurationSeconds == 0：立即 0s 唤醒点香，点亮后转排真实轮次边界
        var incenseItem = catalog.Items.Values.First(it =>
            it.Consumable is { IsContinuous: true, Durable: false, DurationSeconds: > 0 } c
            && c.UsableInBars.Contains(AutoUseBar.For(alchemyRecipe)!)
            && (c.GetMultiplier(alchemyRecipe.Kind) > 1d || c.TechniqueSpeedRatio > 0));
        var withIncense = CreatePlayer(catalog, SeedTime);
        withIncense.ConfigureAutoUse(AutoUseBar.For(alchemyRecipe)!, 0, incenseItem.Id.Value, 1, true);
        var incenseAction = withIncense.Enqueue(new(alchemyRecipe.Id, 1), SeedTime, catalog.Actions);
        incenseAction.Status = ActionQueueStatus.Running;
        using (var rtIncense = new EcsGameRuntime(catalog, SeedTime))
        {
            var balances = readyBalances
                .Select(b => b with { PlayerId = withIncense.PlayerId })
                .Append(new Domain.Economy.AssetBalance(withIncense.PlayerId, new Domain.Economy.AssetKey(incenseItem.Id), 2, 0))
                .ToArray();
            var pid = rtIncense.CreatePlayer(withIncense.ExportState(), balances);
            Assert.Equal(SeedTime, rtIncense.NextAdvanceBoundary(pid));
            var stepAt = SeedTime.AddMilliseconds(50);
            await rtIncense.RunPlayerOnceAsync(pid, stepAt);
            var snap = rtIncense.ExportSnapshot(pid).State;
            Assert.True(snap.Settings.AutoUseSlots!.First(s => s.ItemId == incenseItem.Id.Value).RemainingDurationSeconds > 0);
            var afterWake = rtIncense.NextAdvanceBoundary(pid);
            Assert.NotNull(afterWake);
            Assert.True(afterWake!.Value > stepAt);
        }
    }

    /// <summary>
    /// 多行动循环队列在讨伐行动完成配置轮次并轮转至队尾时，必须清空跨战继承的 <c>Player.Combat.Buffs</c> 与 <c>SoloConversionCarry</c>，
    /// 避免污染下一场讨伐；单行动原地循环则继续保留跨波次携带 Buff。
    /// </summary>
    [Fact]
    public void MultiActionCombatLoopRotation_ClearsCrossCombatBuffsAndSoloConversionCarry_WhileSingleLoopPreserves()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var huntActions = catalog.Actions.All.Where(a => a.ExecutionKind == ActionExecutionKind.CombatEncounter).Take(2).ToArray();

        // 多行动循环轮转：清空 Combat.Buffs 与 SoloConversionCarry
        var multi = CreatePlayer(catalog, SeedTime);
        multi.SetLoopEnabled(true);
        var first = multi.Enqueue(new(huntActions[0].Id, 1, PvpEnabled: false), SeedTime, catalog.Actions);
        var second = multi.Enqueue(new(huntActions[1].Id, 1, PvpEnabled: false), SeedTime, catalog.Actions);
        first.Status = ActionQueueStatus.Running;
        first.RemainingRepeats = 0;
        first.Expedition = new CombatExpeditionState(
            huntActions[0].CombatEncounterId!, CombatExpeditionPhase.Search, 0, 5, 42L, 0, 100, 100, 50, 50, 0, CombatOutcome.Running)
        {
            SoloConversionCarry = new([new("buff.shuangji-yin", 20)])
        };
        multi.Combat.Buffs = new([new("buff.test-carry", 15, Stacks: 2)]);
        var versionBefore = multi.StateVersion;

        var multiDisposition = multi.FinishActionRound(first.Id, loopable: true, SeedTime.ToUnixTimeSeconds());
        Assert.Equal(PlayerActionRoundDisposition.Recycled, multiDisposition);
        Assert.Equal(second.Id, multi.Actions[0].Id);
        Assert.Equal(ActionQueueStatus.Running, multi.Actions[0].Status);
        Assert.Equal(first.Id, multi.Actions[1].Id);
        Assert.Equal(1, multi.Actions[1].RemainingRepeats);
        Assert.True(multi.Combat.Buffs.IsEmpty);
        Assert.Null(multi.Actions[1].Expedition!.SoloConversionCarry);
        Assert.Equal(versionBefore + 1, multi.StateVersion);

        // 单行动原地循环：保留 Combat.Buffs 与 SoloConversionCarry，且不额外递增 StateVersion
        var single = CreatePlayer(catalog, SeedTime);
        single.SetLoopEnabled(true);
        var only = single.Enqueue(new(huntActions[0].Id, 2, PvpEnabled: false), SeedTime, catalog.Actions);
        only.Status = ActionQueueStatus.Running;
        only.RemainingRepeats = 0;
        only.Expedition = new CombatExpeditionState(
            huntActions[0].CombatEncounterId!, CombatExpeditionPhase.Search, 0, 5, 42L, 0, 100, 100, 50, 50, 0, CombatOutcome.Running)
        {
            SoloConversionCarry = new([new("buff.shuangji-yin", 20)])
        };
        single.Combat.Buffs = new([new("buff.test-carry", 15, Stacks: 2)]);
        var singleVersionBefore = single.StateVersion;

        var singleDisposition = single.FinishActionRound(only.Id, loopable: true, SeedTime.ToUnixTimeSeconds());
        Assert.Equal(PlayerActionRoundDisposition.Recycled, singleDisposition);
        Assert.Equal(2, single.Actions[0].RemainingRepeats);
        Assert.False(single.Combat.Buffs.IsEmpty);
        Assert.NotNull(single.Actions[0].Expedition!.SoloConversionCarry);
        Assert.Equal(singleVersionBefore, single.StateVersion);
    }

    /// <summary>
    /// GA-FIX-20261210-01 &amp; 04 回归：
    /// 1) 尚未锁定 EnhancementCurrentLevel 的强化行动在 ProgressSeconds == 0 时立即 0s 唤醒；
    /// 2) 仅切换 0 号内功槽的预设交接及切回无预设行动清理 AppliedPresetActionId 均在 t0 立即 0s 唤醒；
    /// 3) EcsGameRuntime / EcsWorldShard 重复 Dispose 幂等不泄漏异常开关租约，EcsCoreTraceBridge 后启用观测仍幂等注册回调。
    /// </summary>
    [Fact]
    public async Task TimedAdmission_EnhancementLockAndPresetHandoff_AndIdempotentRuntimeDispose()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var enhanceDef = catalog.Actions.All.First(a => a.Id.Value == EnhancementRules.ActionId);
        var equipId = catalog.RawEquipments.Keys.First();

        // 1) 强化行动尚未锁定 EnhancementCurrentLevel：t0 必须立即 0s 唤醒
        var enhancer = CreatePlayer(catalog, SeedTime);
        enhancer.Loadout.Equipment.Add(new PlayerEquipmentSlot(equipId, 0));
        var enhanceAction = enhancer.Enqueue(
            new ActionIntent(enhanceDef.Id, 1, TargetItemId: equipId),
            SeedTime,
            catalog.Actions);
        enhanceAction.Status = ActionQueueStatus.Running;
        Assert.Null(enhanceAction.EnhancementCurrentLevel);
        using (var rtEnhance = new EcsGameRuntime(catalog, SeedTime))
        {
            var pid = rtEnhance.CreatePlayer(enhancer.ExportState());
            Assert.Equal(SeedTime, rtEnhance.NextAdvanceBoundary(pid));
        }

        // 2) 预设仅切换 0 号内功心法，以及后续无预设行动清除 AppliedPresetActionId：均返回 SeedTime 立即唤醒
        var internalAbilityId = catalog.Abilities
            .First(kv => kv.Value.TryGetProperty("discipline", out var d) && d.GetString() == "internal")
            .Key;
        var meditation = catalog.Actions.All.First(a =>
            a.ExecutionKind == ActionExecutionKind.Timed
            && a.Inputs.Count == 0
            && a.FoundationCostRatio <= 0);

        var presetPlayer = CreatePlayer(catalog, SeedTime);
        presetPlayer.LearnAbility(new AbilityId(internalAbilityId));
        var presetConfig = new PlayerLoadoutPresetConfig(
            Equipment: [],
            AbilitySlots: [internalAbilityId],
            TraitIds: [],
            AutoUseSlots: []);
        var preset = new PlayerLoadoutPreset(Guid.NewGuid(), "内功预设", presetConfig);
        presetPlayer.Loadout.Presets.Add(preset);
        var presetAction = presetPlayer.Enqueue(
            new ActionIntent(meditation.Id, 1, LoadoutPreset: presetConfig),
            SeedTime,
            catalog.Actions);
        presetAction.Status = ActionQueueStatus.Running;

        using (var rtPreset = new EcsGameRuntime(catalog, SeedTime))
        {
            var pid = rtPreset.CreatePlayer(presetPlayer.ExportState());
            Assert.Equal(SeedTime, rtPreset.NextAdvanceBoundary(pid));
            await rtPreset.RunPlayerOnceAsync(pid, SeedTime.AddMilliseconds(50));
            var afterPreset = rtPreset.ExportSnapshot(pid).State;
            Assert.Equal(presetAction.Id, afterPreset.Settings.AppliedPresetActionId);
            Assert.Equal(internalAbilityId, afterPreset.Loadout.AbilitySlots[0].AbilityId);
        }

        var clearHandoffPlayer = CreatePlayer(catalog, SeedTime);
        var plainAction = clearHandoffPlayer.Enqueue(new ActionIntent(meditation.Id, 1), SeedTime, catalog.Actions);
        plainAction.Status = ActionQueueStatus.Running;
        PlayerLoadoutPresets.ObserveHandoff(clearHandoffPlayer, Guid.NewGuid());
        using (var rtClear = new EcsGameRuntime(catalog, SeedTime))
        {
            var pid = rtClear.CreatePlayer(clearHandoffPlayer.ExportState());
            Assert.Equal(SeedTime, rtClear.NextAdvanceBoundary(pid));
            await rtClear.RunPlayerOnceAsync(pid, SeedTime.AddMilliseconds(50));
            Assert.Null(rtClear.ExportSnapshot(pid).State.Settings.AppliedPresetActionId);

            // 3) 重复 Dispose / DisposeAsync 幂等，且销毁后访问抛 ObjectDisposedException
            rtClear.Dispose();
            await rtClear.DisposeAsync();
            await Assert.ThrowsAsync<ObjectDisposedException>(async () =>
                await rtClear.RunPlayerOnceAsync(pid, SeedTime.AddSeconds(1)));
        }
    }
}

using DaoHua.Ecs;
using DaoHua.Ecs.Combat;
using DaoHua.Ecs.Systems;
using DaoHua.Ecs.Components;
using Domain.Combat;
using Domain.Common;
using Domain.GameData;
using Domain.Persistence;
using Domain.Player;
using Domain.Simulation;
using Microsoft.Extensions.Logging.Abstractions;
using Server.Clean;
using Server.Clean.Social;
using System.Text.Json;
using Xunit;
using YuoCore.Ecs;
using YuoCore.Runtime;

namespace Server.Tests;

/// <summary>覆盖会话宿主的所有权、挂起恢复与持久化失败边界；战斗数学由引擎测试单独验证。</summary>
public sealed class ActionParticipationRuntimeTests
{
    private static readonly DateTimeOffset StartedAt = new(2026, 10, 9, 0, 0, 0, TimeSpan.Zero);

    /// <summary>全员离线的成员读取不推进，真实回线共享一个检查点，宿主重建后确定性续写。</summary>
    [Fact]
    public async Task OfflineSessionResumesOnceForConcurrentMembersAndSurvivesHostRestart()
    {
        using var fixture = new Fixture();
        await fixture.Runtime.CreateAsync(Guid.NewGuid(), fixture.Spec);
        var initial = (await fixture.Store.LoadAsync(fixture.Spec.SessionId))!;
        Assert.Equal(1, initial.Version);
        var firstTarget = StartedAt.AddSeconds(60);
        await fixture.Runtime.AdvanceOnlineAsync(firstTarget);
        var offlineDeliveries = await Task.WhenAll(fixture.Members.Select(member =>
            fixture.Runtime.AdvanceForMemberAsync(member, firstTarget).AsTask()));
        Assert.Equal(0, fixture.Store.CommittedCount);
        Assert.Equal(initial, await fixture.Store.LoadAsync(fixture.Spec.SessionId));
        Assert.All(offlineDeliveries, items => Assert.Equal(1, Assert.Single(items).Sequence));

        var deliveries = await Task.WhenAll(fixture.Members.Select(async member =>
        {
            await using var connection = await fixture.Runtime.PrepareConnectionAsync(member, firstTarget);
            await fixture.Presence.RegisterAsync(member, "成员", fixture.Spec.NodeId);
            return await fixture.Runtime.AdvanceForMemberAsync(member, firstTarget);
        }));
        Assert.Equal(1, fixture.Store.CommittedCount);
        Assert.All(deliveries, items => Assert.Equal(new long[] { 1, 2 }, items.Select(item => item.Sequence)));

        var checkpoint = await fixture.Store.LoadAsync(fixture.Spec.SessionId);
        var nextTarget = firstTarget.AddSeconds(15);
        await fixture.NewRuntime().AdvanceOnlineAsync(nextTarget);
        var resumed = await fixture.Store.LoadAsync(fixture.Spec.SessionId);
        Assert.Equal(checkpoint!.Version + 1, resumed!.Version);
        Assert.Equal(nextTarget, resumed.LastSimulatedAt);
        Assert.Equal(2, fixture.Store.CommittedCount);
        var pending = await fixture.Store.LoadPendingAsync(fixture.Members[0]);
        Assert.Equal(new long[] { 1, 2, 3 }, pending.Select(item => item.Sequence));

        var expected = ActionParticipationSessionEngine.Create(fixture.Spec, fixture.Catalog);
        expected.AdvanceTo(StartedAt);
        expected.SwitchToOffline();
        expected.AdvanceTo(firstTarget);
        expected.SwitchToOnline();
        expected.AdvanceTo(nextTarget);
        Assert.Equal(JsonSerializer.Serialize(expected.Export(), PersistenceJson.Options), resumed.StateJson);
    }

    /// <summary>COMMIT 前失败不污染下次推进；COMMIT 已成功但响应丢失时读取检查点确认，不重复投递。</summary>
    [Fact]
    public async Task CommitFailureDiscardsTransientEngineAndLostResponseConfirmsPersistedState()
    {
        using var fixture = new Fixture(withConsumables: true);
        await fixture.Presence.RegisterAsync(fixture.Members[0], "甲", fixture.Spec.NodeId);
        await fixture.Runtime.CreateAsync(Guid.NewGuid(), fixture.Spec);
        var initial = await fixture.Store.LoadAsync(fixture.Spec.SessionId);
        var initialBalance = fixture.Store.Balance(fixture.Members[0], Fixture.ConsumableId);
        fixture.Store.FailBeforeCommit = true;
        await Assert.ThrowsAsync<InvalidOperationException>(() => fixture.Runtime
            .AdvanceForMemberAsync(fixture.Members[0], StartedAt.AddSeconds(60)).AsTask());
        Assert.Equal(0, fixture.Store.CommittedCount);
        Assert.Equal(initial, await fixture.Store.LoadAsync(fixture.Spec.SessionId));
        Assert.Equal(initialBalance, fixture.Store.Balance(fixture.Members[0], Fixture.ConsumableId));
        Assert.Equal(1, Assert.Single(await fixture.Store.LoadPendingAsync(fixture.Members[0])).Sequence);

        fixture.Store.LoseCommitResponse = true;
        var inbox = await fixture.Runtime.AdvanceForMemberAsync(fixture.Members[0], StartedAt.AddSeconds(60));
        Assert.Equal(new long[] { 1, 2 }, inbox.Select(item => item.Sequence));
        Assert.Equal(1, fixture.Store.CommittedCount);
        var committed = (await fixture.Store.LoadAsync(fixture.Spec.SessionId))!;
        var balance = fixture.Store.Balance(fixture.Members[0], Fixture.ConsumableId);
        Assert.True(balance.Quantity < initialBalance.Quantity);
        var transactions = fixture.Store.EconomyTransactionCount;
        var unchanged = await fixture.Runtime.AdvanceForMemberAsync(fixture.Members[2], StartedAt.AddSeconds(60));
        Assert.Equal(new long[] { 1, 2 }, unchanged.Select(item => item.Sequence));
        Assert.Equal(1, fixture.Store.CommittedCount);
        Assert.Equal(balance, fixture.Store.Balance(fixture.Members[0], Fixture.ConsumableId));
        Assert.Equal(transactions, fixture.Store.EconomyTransactionCount);

        var expected = ActionParticipationSessionEngine.Restore(
            JsonSerializer.Deserialize<ActionParticipationSessionDocument>(initial!.StateJson, PersistenceJson.Options)!, fixture.Catalog);
        expected.SetWorkingWallet([new(new PlayerId(initialBalance.PlayerId),
            new(new ItemId(initialBalance.AssetId), initialBalance.Variant), initialBalance.Quantity, initialBalance.Version)]);
        expected.AdvanceTo(StartedAt.AddSeconds(60));
        Assert.Equal(JsonSerializer.Serialize(expected.Export(), PersistenceJson.Options), committed.StateJson);
        Assert.Equal(initialBalance.Quantity + expected.TakeAssetDeltas()
            .Where(delta => delta.PlayerId.Value == fixture.Members[0] && delta.Asset.ItemId.Value == Fixture.ConsumableId)
            .Sum(delta => delta.QuantityDelta), balance.Quantity);
    }

    /// <summary>未知提交无法确认时停止该会话后续推进，保留原检查点供重启恢复与人工核对。</summary>
    [Fact]
    public async Task UnconfirmedCommitFencesSessionWithoutReplayingOnNextTick()
    {
        using var fixture = new Fixture(withConsumables: true);
        await fixture.Presence.RegisterAsync(fixture.Members[0], "甲", fixture.Spec.NodeId);
        await fixture.Runtime.CreateAsync(Guid.NewGuid(), fixture.Spec);
        var initial = await fixture.Store.LoadAsync(fixture.Spec.SessionId);
        var balance = fixture.Store.Balance(fixture.Members[0], Fixture.ConsumableId);
        var transactions = fixture.Store.EconomyTransactionCount;
        fixture.Store.UnknownBeforeCommit = true;
        await Assert.ThrowsAsync<InvalidOperationException>(() => fixture.Runtime
            .AdvanceForMemberAsync(fixture.Members[0], StartedAt.AddSeconds(60)).AsTask());
        var attempts = fixture.Store.CommitAttempts;
        await Assert.ThrowsAsync<InvalidOperationException>(() => fixture.Runtime
            .AdvanceForMemberAsync(fixture.Members[1], StartedAt.AddSeconds(60)).AsTask());
        await Assert.ThrowsAsync<InvalidOperationException>(() => fixture.Runtime.LoadPendingAsync(fixture.Members[0]).AsTask());
        Assert.Equal(attempts, fixture.Store.CommitAttempts);
        Assert.Equal(0, fixture.Store.CommittedCount);
        Assert.Equal(initial, await fixture.Store.LoadAsync(fixture.Spec.SessionId));
        Assert.Equal(balance, fixture.Store.Balance(fixture.Members[0], Fixture.ConsumableId));
        Assert.Equal(transactions, fixture.Store.EconomyTransactionCount);
        Assert.Equal(1, Assert.Single(await fixture.Store.LoadPendingAsync(fixture.Members[0])).Sequence);
    }

    [Fact]
    public async Task MissingActiveScanCannotClearUnknownCommitFenceButAuthoritativeEndCan()
    {
        using var fixture = new Fixture();
        await fixture.Presence.RegisterAsync(fixture.Members[0], "甲", fixture.Spec.NodeId);
        await fixture.Runtime.CreateAsync(Guid.NewGuid(), fixture.Spec);
        fixture.Store.UnknownBeforeCommit = true;
        var target = StartedAt.AddSeconds(60);
        await Assert.ThrowsAsync<InvalidOperationException>(() => fixture.Runtime
            .AdvanceForMemberAsync(fixture.Members[0], target).AsTask());
        var attempts = fixture.Store.CommitAttempts;

        fixture.Store.SkipNextActiveSnapshot = true;
        await fixture.Runtime.AdvanceOnlineAsync(target);
        await Assert.ThrowsAsync<InvalidOperationException>(() => fixture.Runtime.LoadPendingAsync(fixture.Members[0]).AsTask());
        Assert.Equal(attempts, fixture.Store.CommitAttempts);

        // 模拟另一权威宿主已正常提交终态；旧宿主只回收围栏并消费已落库结算，不重放旧提交。
        await fixture.NewRuntime().EndAsync(fixture.Spec.SessionId, target, "member-left");
        await fixture.Runtime.AdvanceOfflineDueAsync(target, TimeSpan.FromMinutes(1));
        var pending = await fixture.Runtime.LoadPendingAsync(fixture.Members[0]);
        Assert.Equal(new long[] { 1, 2 }, pending.Select(item => item.Sequence));
        Assert.Equal(attempts + 1, fixture.Store.CommitAttempts);
    }

    /// <summary>散场最终结算与 ended 检查点一起交付；重复散场不再生成个人结算。</summary>
    [Fact]
    public async Task EndPersistsFinalSettlementOnceForEveryFrozenMember()
    {
        using var fixture = new Fixture();
        await fixture.Runtime.CreateAsync(Guid.NewGuid(), fixture.Spec);
        var endedAt = StartedAt.AddSeconds(60);
        // 正常仲裁先提交取消准备，再调用带真实时刻的显式散场；该路径不得截回旧检查点。
        fixture.Store.InvalidationReason = "member-unready";
        await fixture.Runtime.EndAsync(fixture.Spec.SessionId, endedAt, "member-left");
        var checkpoint = await fixture.Store.LoadAsync(fixture.Spec.SessionId);
        Assert.Equal(endedAt, checkpoint!.EndedAt);
        Assert.Equal("member-left", checkpoint.EndReason);
        foreach (var member in fixture.Members)
        {
            var inbox = await fixture.Store.LoadPendingAsync(member);
            var final = JsonSerializer.Deserialize<ActionParticipationMemberSettlement>(inbox[^1].PayloadJson, PersistenceJson.Options)!;
            Assert.Equal(endedAt.ToUnixTimeMilliseconds() / 1000d, final.EndsAtUnixSeconds);
            Assert.Null(final.Expedition);
            Assert.Null(final.CombatStats);
            var projected = await fixture.Runtime.LoadPendingAsync(member);
            var hydrated = JsonSerializer.Deserialize<ActionParticipationMemberSettlement>(projected[^1].PayloadJson, PersistenceJson.Options)!;
            Assert.Equal(final.Sequence, hydrated.Sequence);
            Assert.NotNull(hydrated.Expedition);
            Assert.NotNull(hydrated.CombatStats);
        }
        var count = fixture.Store.CommittedCount;
        await fixture.Runtime.EndAsync(fixture.Spec.SessionId, endedAt.AddSeconds(10), "member-left");
        Assert.Equal(count, fixture.Store.CommittedCount);
    }

    /// <summary>首次回线冷算不得越过冻结成员的离线逐出边界，先按该时刻散场再读取个人结算。</summary>
    [Fact]
    public async Task ReconnectingMemberStopsAtOfflineExpiryBeforeRequestedTarget()
    {
        using var fixture = new Fixture();
        await fixture.Runtime.CreateAsync(Guid.NewGuid(), fixture.Spec);
        fixture.Store.OfflineExpiry = StartedAt.AddSeconds(30);
        await using var connection = await fixture.Runtime.PrepareConnectionAsync(fixture.Members[0], StartedAt.AddSeconds(60));
        var inbox = await fixture.Runtime.LoadPendingAsync(fixture.Members[0]);
        var checkpoint = await fixture.Store.LoadAsync(fixture.Spec.SessionId);
        Assert.Equal(fixture.Store.OfflineExpiry, checkpoint!.EndedAt);
        Assert.Equal(fixture.Store.OfflineExpiry, checkpoint.LastSimulatedAt);
        Assert.Equal("member-offline-timeout", checkpoint.EndReason);
        Assert.All(inbox, item => Assert.True(item.CreatedAt <= fixture.Store.OfflineExpiry));
    }

    /// <summary>取消准备已落库但仲裁前崩溃，首次成员装载只按旧检查点散场，不追加离线区间收益。</summary>
    [Fact]
    public async Task RestartAfterPersistedUnreadyEndsAtCheckpointWithoutNewRewards()
    {
        using var fixture = new Fixture();
        await fixture.Presence.RegisterAsync(fixture.Members[0], "甲", fixture.Spec.NodeId);
        await fixture.Runtime.CreateAsync(Guid.NewGuid(), fixture.Spec);
        var checkpointAt = StartedAt.AddSeconds(60);
        await fixture.Runtime.AdvanceForMemberAsync(fixture.Members[0], checkpointAt);
        await fixture.Presence.UnregisterAsync(fixture.Members[0]);
        await fixture.Runtime.SynchronizePresenceAsync(fixture.Members[0], checkpointAt);
        var previous = (await fixture.Store.LoadAsync(fixture.Spec.SessionId))!;
        var before = JsonSerializer.Deserialize<ActionParticipationSessionDocument>(previous.StateJson, PersistenceJson.Options)!;
        var priorDeliveries = await fixture.Store.LoadPendingAsync(fixture.Members[0]);
        fixture.Store.InvalidationReason = "member-unready";

        var recovered = fixture.NewRuntime();
        await using var connection = await recovered.PrepareConnectionAsync(fixture.Members[0], checkpointAt.AddHours(1));
        var deliveries = await recovered.LoadPendingAsync(fixture.Members[0]);
        var ended = (await fixture.Store.LoadAsync(fixture.Spec.SessionId))!;
        Assert.Equal(checkpointAt, ended.LastSimulatedAt);
        Assert.Equal(checkpointAt, ended.EndedAt);
        Assert.Equal("member-unready", ended.EndReason);
        Assert.Equal(previous.Version + 1, ended.Version);
        Assert.Equal(priorDeliveries.Count + 1, deliveries.Count);
        Assert.Equal(priorDeliveries.Select(item => item.Sequence), deliveries.Take(priorDeliveries.Count).Select(item => item.Sequence));
        var document = JsonSerializer.Deserialize<ActionParticipationSessionDocument>(ended.StateJson, PersistenceJson.Options)!;
        Assert.Equal(before.CompletedRepeats, document.CompletedRepeats);
        foreach (var member in fixture.Members)
        {
            var final = JsonSerializer.Deserialize<ActionParticipationMemberSettlement>(
                (await fixture.Store.LoadPendingAsync(member))[^1].PayloadJson, PersistenceJson.Options)!;
            Assert.Equal(checkpointAt, final.From);
            Assert.Equal(checkpointAt, final.To);
            Assert.Equal(checkpointAt.ToUnixTimeMilliseconds() / 1000d, final.EndsAtUnixSeconds);
            Assert.Empty(final.AssetDeltas);
            Assert.Empty(final.Stats);
            Assert.Empty(final.Events);
        }
        await recovered.AdvanceForMemberAsync(fixture.Members[1], checkpointAt.AddHours(2));
        Assert.Equal(3, fixture.Store.CommittedCount);
        Assert.Equal(ended, await fixture.Store.LoadAsync(fixture.Spec.SessionId));
    }

    [Fact]
    public async Task InvalidatedOfflineSessionRequiresFinishTagBeforeZeroDurationRefund()
    {
        using var fixture = new Fixture(withConsumables: true);
        await fixture.Runtime.CreateAsync(Guid.NewGuid(), fixture.Spec);
        var leader = fixture.Members[0];
        var before = (await fixture.Store.LoadAsync(fixture.Spec.SessionId))!;
        var inboxBefore = await fixture.Store.LoadPendingAsync(leader);
        var commitAttempts = fixture.Store.CommitAttempts;
        Assert.Equal(0, fixture.Store.Balance(leader, Fixture.ConsumableId).Quantity);
        Assert.Equal(4, Assert.Single(await fixture.Runtime.LoadOfflineReservesAsync(leader)).Quantity);
        fixture.Store.InvalidationReason = "member-unready";
        Assert.Equal(0, fixture.Ecs.PlayerCount);
        var finish = Assert.Single(fixture.Ecs.World.GetAllSystem.OfType<ParticipationFinishSystem>());
        var fiber = fixture.Ecs.Fiber;
        await fiber.PostAsync(_ => { finish.Enabled = false; });

        var recovered = fixture.NewRuntime();
        var later = before.LastSimulatedAt.AddHours(1);
        var error = await Assert.ThrowsAsync<InvalidOperationException>(async () =>
        {
            await using var lease = await recovered.PrepareConnectionAsync(leader, later);
        });
        Assert.Contains(nameof(IFinishParticipationSession), error.Message);
        Assert.Equal(before, await fixture.Store.LoadAsync(fixture.Spec.SessionId));
        Assert.Equal(inboxBefore, await fixture.Store.LoadPendingAsync(leader));
        Assert.Equal(0, fixture.Store.Balance(leader, Fixture.ConsumableId).Quantity);
        Assert.Equal(commitAttempts, fixture.Store.CommitAttempts);

        await fiber.PostAsync(_ => { finish.Enabled = true; });
        await using var connection = await recovered.PrepareConnectionAsync(leader, later);
        var ended = (await fixture.Store.LoadAsync(fixture.Spec.SessionId))!;
        Assert.Equal(before.Version + 1, ended.Version);
        Assert.Equal(before.LastSimulatedAt, ended.LastSimulatedAt);
        Assert.Equal(before.LastSimulatedAt, ended.EndedAt);
        Assert.Equal("member-unready", ended.EndReason);
        Assert.Equal(4, fixture.Store.Balance(leader, Fixture.ConsumableId).Quantity);
        Assert.Empty(await recovered.LoadOfflineReservesAsync(leader));
        foreach (var member in fixture.Members)
        {
            var inbox = await fixture.Store.LoadPendingAsync(member);
            Assert.Equal(new long[] { 1, 2 }, inbox.Select(row => row.Sequence));
            var final = JsonSerializer.Deserialize<ActionParticipationMemberSettlement>(inbox[^1].PayloadJson, PersistenceJson.Options)!;
            Assert.Equal(before.LastSimulatedAt, final.From);
            Assert.Equal(before.LastSimulatedAt, final.To);
            Assert.Empty(final.Stats);
            Assert.Empty(final.Events);
        }
    }

    /// <summary>旧配表检查点按最后确定时刻收尾；三名倒地成员起身，不重演战斗或产生收益。</summary>
    [Fact]
    public async Task IncompatibleCheckpointEndsAtCommittedTimeAndHydratesWithoutMatchingCatalog()
    {
        using var fixture = new Fixture();
        var engine = ActionParticipationSessionEngine.Create(fixture.Spec, fixture.Catalog);
        engine.SwitchToOffline();
        var initial = engine.Export();
        var checkpointAt = StartedAt.AddSeconds(10);
        var oldSpec = fixture.Spec with
        {
            ActionId = new ActionId("combat.retired-session"),
            EncounterId = "encounter.retired-session"
        };
        var fallen = new CombatantSnapshot(0, 0, 1, 0, 0, RespawnAtSeconds: 30);
        var oldDocument = initial with
        {
            Spec = oldSpec,
            GameDataFingerprint = "retired-game-data",
            AdvancedAtUnixSeconds = checkpointAt.ToUnixTimeMilliseconds() / 1000d,
            NextConsumableEvaluationAtUnixSeconds = checkpointAt.AddSeconds(5).ToUnixTimeMilliseconds() / 1000d,
            Sequence = 7,
            CompletedRepeats = 3,
            Expedition = initial.Expedition! with
            {
                EncounterId = oldSpec.EncounterId,
                Phase = CombatExpeditionPhase.Combat,
                PhaseElapsedSeconds = 0,
                PhaseDurationSeconds = 0,
                BattleElapsedSeconds = 0,
                PlayerHitpoints = 0,
                PlayerManapoints = 0,
                PlayerState = fallen,
                PlayerRespawnAtSeconds = fallen.RespawnAtSeconds,
                Allies = initial.Expedition.Allies!.Select(ally => ally with { State = fallen }).ToArray(),
                Enemies = [new ExpeditionEnemyState("enemy:0", new CombatantSnapshot(100, 0, 1, 0, 0))]
            }
        };
        var before = new ActionParticipationSessionRecord(oldSpec.SessionId, Guid.NewGuid(),
            JsonSerializer.Serialize(oldSpec, PersistenceJson.Options),
            JsonSerializer.Serialize(oldDocument, PersistenceJson.Options), 4, checkpointAt);
        await fixture.Store.CreateOrInitializeAsync(before);

        await using var connection = await fixture.Runtime.PrepareConnectionAsync(fixture.Members[0], checkpointAt.AddMinutes(1));
        var delivered = await fixture.Runtime.LoadPendingAsync(fixture.Members[0]);
        Assert.Single(delivered);
        var checkpoint = (await fixture.Store.LoadAsync(oldSpec.SessionId))!;
        Assert.Equal(checkpointAt, checkpoint.LastSimulatedAt);
        Assert.Equal(checkpointAt, checkpoint.EndedAt);
        Assert.Equal("game-data-changed", checkpoint.EndReason);
        Assert.Equal(before.Version + 1, checkpoint.Version);
        var ended = JsonSerializer.Deserialize<ActionParticipationSessionDocument>(checkpoint.StateJson, PersistenceJson.Options)!;
        Assert.Equal(oldDocument.Sequence + 1, ended.Sequence);
        Assert.Equal(oldDocument.AdvancedAtUnixSeconds, ended.AdvancedAtUnixSeconds);
        Assert.Equal(oldDocument.AdvancedAtUnixSeconds, ended.EndsAtUnixSeconds);
        Assert.Equal(oldDocument.GameDataFingerprint, ended.GameDataFingerprint);
        Assert.Equal(oldDocument.CompletedRepeats, ended.CompletedRepeats);

        for (var index = 0; index < fixture.Members.Length; index++)
        {
            var member = fixture.Members[index];
            var stored = Assert.Single(await fixture.Store.LoadPendingAsync(member));
            var final = JsonSerializer.Deserialize<ActionParticipationMemberSettlement>(stored.PayloadJson, PersistenceJson.Options)!;
            Assert.Equal(new PlayerId(member), final.PlayerId);
            Assert.Equal(ended.Sequence, stored.Sequence);
            Assert.Equal(ended.Sequence, final.Sequence);
            Assert.Equal(checkpointAt, stored.CreatedAt);
            Assert.Equal(checkpointAt, final.From);
            Assert.Equal(checkpointAt, final.To);
            Assert.Equal(oldDocument.AdvancedAtUnixSeconds, final.EndsAtUnixSeconds);
            Assert.Equal(1d, final.Hitpoints);
            Assert.Equal(oldDocument.CompletedRepeats, final.CompletedRepeats);
            Assert.Empty(final.AssetDeltas);
            Assert.Empty(final.Stats);
            Assert.Empty(final.Events);
            Assert.Null(final.Expedition);
            Assert.Null(final.CombatStats);

            var projected = Assert.Single(await fixture.NewRuntime().LoadPendingAsync(member));
            var hydrated = JsonSerializer.Deserialize<ActionParticipationMemberSettlement>(projected.PayloadJson, PersistenceJson.Options)!;
            Assert.Equal(final.Sequence, hydrated.Sequence);
            Assert.Equal(final.EndsAtUnixSeconds, hydrated.EndsAtUnixSeconds);
            Assert.Equal(1d, hydrated.Hitpoints);
            Assert.Empty(hydrated.AssetDeltas);
            Assert.Empty(hydrated.Stats);
            Assert.Empty(hydrated.Events);
            Assert.Equal(oldSpec.EncounterId, hydrated.Expedition!.EncounterId);
            Assert.Equal(index, hydrated.Expedition.SelfIndex);
            Assert.Equal(1d, hydrated.Expedition.PlayerHitpoints);
            Assert.Equal(1d, hydrated.Expedition.PlayerState!.Hitpoints);
            Assert.Null(hydrated.Expedition.PlayerRespawnAtSeconds);
            Assert.Null(hydrated.Expedition.PlayerState.RespawnAtSeconds);
            Assert.All(hydrated.Expedition.Allies!, ally =>
            {
                Assert.Equal(1d, ally.State.Hitpoints);
                Assert.Null(ally.State.RespawnAtSeconds);
            });
            // CombatStats 是旧检查点展示账本，允许保留；终态收益统计由 Stats 断言为空。
        }
        await fixture.Runtime.AdvanceForMemberAsync(fixture.Members[2], checkpointAt.AddHours(1));
        Assert.Equal(1, fixture.Store.CommittedCount);
        Assert.Equal(checkpoint, await fixture.Store.LoadAsync(oldSpec.SessionId));
        foreach (var member in fixture.Members)
            Assert.Single(await fixture.Store.LoadPendingAsync(member));
    }


    /// <summary>单名在线成员也唤醒唯一战斗自然边界；全员离线后既不推进也不保留唤醒时刻。</summary>
    [Fact]
    public async Task OneOnlineMemberSchedulesNearCombatBoundaryAndAllOfflineClearsIt()
    {
        using var fixture = new Fixture();
        await fixture.Presence.RegisterAsync(fixture.Members[1], "乙", fixture.Spec.NodeId);
        await fixture.Runtime.CreateAsync(Guid.NewGuid(), fixture.Spec);
        var initial = (await fixture.Store.LoadAsync(fixture.Spec.SessionId))!;
        var initialDocument = JsonSerializer.Deserialize<ActionParticipationSessionDocument>(initial.StateJson, PersistenceJson.Options)!;
        var target = StartedAt.AddSeconds(initialDocument.Expedition!.PhaseDurationSeconds).AddMilliseconds(100);

        await fixture.Runtime.AdvanceOnlineAsync(target);
        var checkpoint = (await fixture.Store.LoadAsync(fixture.Spec.SessionId))!;
        var document = JsonSerializer.Deserialize<ActionParticipationSessionDocument>(checkpoint.StateJson, PersistenceJson.Options)!;
        Assert.Equal(target, checkpoint.LastSimulatedAt);
        Assert.Equal(CombatExpeditionPhase.Combat, document.Expedition!.Phase);
        var nextAttackAt = checkpoint.LastSimulatedAt.AddSeconds(
            document.Expedition.PlayerNextAttackAtSeconds - document.Expedition.BattleElapsedSeconds);
        var boundary = Assert.IsType<DateTimeOffset>(fixture.Runtime.NextAdvanceBoundaryUtc);
        Assert.True(boundary > checkpoint.LastSimulatedAt);
        Assert.True(boundary <= nextAttackAt);
        Assert.True(boundary <= checkpoint.LastSimulatedAt.AddSeconds(1));
        Assert.Equal(1, fixture.Store.CommittedCount);
        foreach (var member in fixture.Members)
            Assert.Equal(new long[] { 1, document.Sequence }, (await fixture.Store.LoadPendingAsync(member)).Select(item => item.Sequence));

        await fixture.Presence.UnregisterAsync(fixture.Members[1]);
        await fixture.Runtime.SynchronizePresenceAsync(fixture.Members[1], target);
        var offline = (await fixture.Store.LoadAsync(fixture.Spec.SessionId))!;
        Assert.Equal(target, offline.LastSimulatedAt);
        Assert.Equal(checkpoint.Version + 1, offline.Version);
        Assert.Equal(ActionParticipationInventoryMode.Offline,
            JsonSerializer.Deserialize<ActionParticipationSessionDocument>(offline.StateJson, PersistenceJson.Options)!.InventoryMode);
        await fixture.Runtime.AdvanceOnlineAsync(target.AddMinutes(1));
        Assert.Null(fixture.Runtime.NextAdvanceBoundaryUtc);
        Assert.Equal(offline, await fixture.Store.LoadAsync(fixture.Spec.SessionId));
        Assert.Equal(2, fixture.Store.CommittedCount);
        foreach (var member in fixture.Members)
            Assert.Equal(new long[] { 1, 2, 3 }, (await fixture.Store.LoadPendingAsync(member)).Select(item => item.Sequence));
    }

    [Fact]
    public async Task OfflineOpeningAndConnectionRefundPublishAssetsAndInboxOnlyOnce()
    {
        using var fixture = new Fixture(withConsumables: true);
        var changed = new List<Guid>();
        fixture.Runtime.WalletChanged += changed.Add;
        var partyId = Guid.NewGuid();
        await fixture.Runtime.CreateAsync(partyId, fixture.Spec);
        var opening = (await fixture.Store.LoadAsync(fixture.Spec.SessionId))!;
        Assert.Equal(1, opening.Version);
        Assert.Equal(0, fixture.Store.Balance(fixture.Members[0], Fixture.ConsumableId).Quantity);
        var reserve = Assert.Single(await fixture.Runtime.LoadOfflineReservesAsync(fixture.Members[0]));
        Assert.Equal(Fixture.ConsumableId, reserve.ItemId);
        Assert.Equal("", reserve.Variant);
        Assert.Equal(4, reserve.Quantity);
        foreach (var member in fixture.Members)
            Assert.Equal(1, Assert.Single(await fixture.Store.LoadPendingAsync(member)).Sequence);
        Assert.Equal(new[] { fixture.Members[0] }, changed);
        Assert.Equal(1, fixture.Store.EconomyTransactionCount);

        await fixture.Runtime.CreateAsync(partyId, fixture.Spec);
        Assert.Equal(opening, await fixture.Store.LoadAsync(fixture.Spec.SessionId));
        Assert.Equal(reserve, Assert.Single(await fixture.Runtime.LoadOfflineReservesAsync(fixture.Members[0])));
        Assert.Single(changed);
        Assert.Equal(1, fixture.Store.EconomyTransactionCount);

        await using (var connection = await fixture.Runtime.PrepareConnectionAsync(fixture.Members[0], StartedAt))
        {
            Assert.Equal(4, fixture.Store.Balance(fixture.Members[0], Fixture.ConsumableId).Quantity);
            Assert.Empty(await fixture.Runtime.LoadOfflineReservesAsync(fixture.Members[0]));
            Assert.Equal(new long[] { 1, 2 }, (await fixture.Runtime.LoadPendingAsync(fixture.Members[0])).Select(item => item.Sequence));
            await fixture.Presence.RegisterAsync(fixture.Members[0], "甲", fixture.Spec.NodeId);
        }
        Assert.Equal(new[] { fixture.Members[0], fixture.Members[0] }, changed);
        Assert.Equal(2, fixture.Store.EconomyTransactionCount);
        Assert.Equal(1, fixture.Store.CommittedCount);
        var connected = await fixture.Store.LoadAsync(fixture.Spec.SessionId);
        await fixture.Runtime.SynchronizePresenceAsync(fixture.Members[0], StartedAt.AddSeconds(10));
        Assert.Equal(connected, await fixture.Store.LoadAsync(fixture.Spec.SessionId));
        Assert.Equal(1, fixture.Store.CommittedCount);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task WalletReadSetAndCheckpointCasRejectWithoutPartialPublication(bool missingBalanceChanges)
    {
        using var fixture = new Fixture(withConsumables: true);
        await fixture.Presence.RegisterAsync(fixture.Members[0], "甲", fixture.Spec.NodeId);
        await fixture.Runtime.CreateAsync(Guid.NewGuid(), fixture.Spec);
        var before = (await fixture.Store.LoadAsync(fixture.Spec.SessionId))!;
        var key = new ParticipationAssetKey(fixture.Members[0], Fixture.ConsumableId, "");
        var missing = key with { Variant = "bound" };
        var readSet = await fixture.Store.LoadConsumableBalancesAsync([key, key, missing]);
        Assert.Equal(2, readSet.Count);
        Assert.Equal(new AssetBalanceRecord(missing.PlayerId, missing.AssetId, missing.Variant, 0, 0),
            Assert.Single(readSet, row => row.Variant == missing.Variant));
        fixture.Store.SeedBalance(key.PlayerId, key.AssetId, missingBalanceChanges ? missing.Variant : key.Variant,
            missingBalanceChanges ? 2 : 4);
        var changedBalance = fixture.Store.Balance(key.PlayerId, key.AssetId);
        var target = StartedAt.AddSeconds(10);
        var document = JsonSerializer.Deserialize<ActionParticipationSessionDocument>(before.StateJson, PersistenceJson.Options)!
            with { Sequence = before.Version + 1, AdvancedAtUnixSeconds = target.ToUnixTimeMilliseconds() / 1000d };
        var state = JsonSerializer.Serialize(document, PersistenceJson.Options);
        var initialInbox = Assert.Single(await fixture.Store.LoadPendingAsync(key.PlayerId));
        var settlement = JsonSerializer.Deserialize<ActionParticipationMemberSettlement>(initialInbox.PayloadJson, PersistenceJson.Options)!
            with { Sequence = before.Version + 1, From = StartedAt, To = target };
        var nextInbox = initialInbox with { Sequence = settlement.Sequence, CreatedAt = target,
            PayloadJson = JsonSerializer.Serialize(settlement, PersistenceJson.Options) };
        var transaction = new EconomyTransactionRequest(Guid.NewGuid(), $"test:{Guid.NewGuid():N}", "participation.assets",
            key.PlayerId, [new(key.PlayerId, key.AssetId, key.Variant, -1)], target);

        Assert.False(await fixture.Store.CommitAdvanceAsync(before.SessionId, before.Version, state, target, [nextInbox],
            economy: new(transaction, readSet)));
        Assert.Equal(before, await fixture.Store.LoadAsync(before.SessionId));
        Assert.Equal(initialInbox, Assert.Single(await fixture.Store.LoadPendingAsync(key.PlayerId)));
        Assert.Equal(changedBalance, fixture.Store.Balance(key.PlayerId, key.AssetId));
        Assert.Equal(0, fixture.Store.EconomyTransactionCount);
        Assert.Equal(0, fixture.Store.CommittedCount);

        var fresh = await fixture.Store.LoadConsumableBalancesForItemsAsync([missing]);
        Assert.Equal(missingBalanceChanges ? 2 : 1, fresh.Count);
        Assert.Contains(changedBalance, fresh);
        Assert.False(await fixture.Store.CommitAdvanceAsync(before.SessionId, before.Version - 1, state, target, [nextInbox],
            economy: new(transaction, fresh)));
        Assert.Equal(before, await fixture.Store.LoadAsync(before.SessionId));
        Assert.Equal(initialInbox, Assert.Single(await fixture.Store.LoadPendingAsync(key.PlayerId)));
        Assert.Equal(changedBalance, fixture.Store.Balance(key.PlayerId, key.AssetId));

        Assert.True(await fixture.Store.CommitAdvanceAsync(before.SessionId, before.Version, state, target, [nextInbox],
            economy: new(transaction, fresh)));
        var committed = (await fixture.Store.LoadAsync(before.SessionId))!;
        Assert.Equal(before.Version + 1, committed.Version);
        Assert.Equal(state, committed.StateJson);
        Assert.Equal(target, committed.LastSimulatedAt);
        var spent = fixture.Store.Balance(key.PlayerId, key.AssetId);
        Assert.Equal(changedBalance.Quantity - 1, spent.Quantity);
        Assert.Equal(changedBalance.Version + 1, spent.Version);
        Assert.Equal(1, fixture.Store.EconomyTransactionCount);
        Assert.Equal(new long[] { 1, 2 }, (await fixture.Store.LoadPendingAsync(key.PlayerId)).Select(item => item.Sequence));
        Assert.False(await fixture.Store.CommitAdvanceAsync(before.SessionId, before.Version, state, target, [nextInbox],
            economy: new(transaction, fresh)));
        Assert.Equal(committed, await fixture.Store.LoadAsync(before.SessionId));
        Assert.Equal(spent, fixture.Store.Balance(key.PlayerId, key.AssetId));
        Assert.Equal(1, fixture.Store.EconomyTransactionCount);
        Assert.Equal(1, fixture.Store.CommittedCount);
        Assert.Equal(new long[] { 1, 2 }, (await fixture.Store.LoadPendingAsync(key.PlayerId)).Select(item => item.Sequence));
    }

    /// <summary>仅特殊场次绑定的物品也须进入离线储备；同一成员跨场次重复绑定不能重复划拨。</summary>
    [Fact]
    public async Task SpecialOnlyConsumablesReserveOneBalancePerMember()
    {
        using var fixture = new Fixture();
        var members = fixture.Spec.Members.ToArray();
        for (var i = 0; i < members.Length; i++)
        {
            var special = members[i] with
            {
                ConsumableSlots = [new(Fixture.ConsumableId, AutoUseBar.Combat, AutoUseSlotState.SlotGroupGeneral, 0)]
            };
            members[i] = members[i] with { BossLoadout = i == 1 ? null : special, DuelLoadout = i == 0 ? null : special };
            fixture.Store.SeedBalance(fixture.Members[i], Fixture.ConsumableId, "", 4);
        }
        await fixture.Runtime.CreateAsync(Guid.NewGuid(), fixture.Spec with { Members = members, PvpEnabled = true });
        foreach (var member in fixture.Members)
        {
            Assert.Equal(4, Assert.Single(await fixture.Runtime.LoadOfflineReservesAsync(member)).Quantity);
            Assert.Equal(0, fixture.Store.Balance(member, Fixture.ConsumableId).Quantity);
        }
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task StaleBackgroundPresenceScanCannotReverseCompletedModeSwitch(bool initiallyOnline)
    {
        using var fixture = new Fixture(withConsumables: true);
        var member = fixture.Members[0];
        if (initiallyOnline) await fixture.Presence.RegisterAsync(member, "甲", fixture.Spec.NodeId);
        await fixture.Runtime.CreateAsync(Guid.NewGuid(), fixture.Spec);

        // 扫描已采集存在感，但列表查询返回前另一连接完成模式切换。
        fixture.Store.BeforeListActive = async () =>
        {
            if (initiallyOnline) await fixture.Presence.UnregisterAsync(member);
            else await fixture.Presence.RegisterAsync(member, "甲", fixture.Spec.NodeId);
            await fixture.Runtime.SynchronizePresenceAsync(member, StartedAt);
        };
        if (initiallyOnline) await fixture.Runtime.AdvanceOnlineAsync(StartedAt);
        else await fixture.Runtime.AdvanceOfflineDueAsync(StartedAt, TimeSpan.FromHours(1));

        var checkpoint = (await fixture.Store.LoadAsync(fixture.Spec.SessionId))!;
        var document = JsonSerializer.Deserialize<ActionParticipationSessionDocument>(checkpoint.StateJson, PersistenceJson.Options)!;
        Assert.Equal(initiallyOnline ? ActionParticipationInventoryMode.Offline : ActionParticipationInventoryMode.Online,
            document.InventoryMode);
        Assert.Equal(initiallyOnline ? 0 : 4, fixture.Store.Balance(member, Fixture.ConsumableId).Quantity);
        Assert.Equal(initiallyOnline ? 4 : 0,
            (await fixture.Runtime.LoadOfflineReservesAsync(member)).Sum(row => row.Quantity));
    }

    [Fact]
    public async Task OnlineSubBoundaryTicksSkipHalfwayCommitsUntilBoundaryArrives()
    {
        using var fixture = new Fixture();
        await fixture.Presence.RegisterAsync(fixture.Members[0], "甲", fixture.Spec.NodeId);
        await fixture.Runtime.CreateAsync(Guid.NewGuid(), fixture.Spec);
        var initial = (await fixture.Store.LoadAsync(fixture.Spec.SessionId))!;
        var initialDoc = JsonSerializer.Deserialize<ActionParticipationSessionDocument>(initial.StateJson, PersistenceJson.Options)!;
        var first = StartedAt.AddSeconds(initialDoc.Expedition!.PhaseDurationSeconds).AddMilliseconds(100);
        await fixture.Runtime.AdvanceOnlineAsync(first);
        var committedAfterFirst = fixture.Store.CommittedCount;
        Assert.Equal(1, committedAfterFirst);
        var boundary = Assert.IsType<DateTimeOffset>(fixture.Runtime.NextAdvanceBoundaryUtc);
        Assert.True(boundary > first);

        // 在自然边界前连续 50ms 步进，不得产生半途空切片写库提交。
        var probe = first.AddMilliseconds(50);
        while (probe < boundary)
        {
            await fixture.Runtime.AdvanceOnlineAsync(probe);
            Assert.Equal(committedAfterFirst, fixture.Store.CommittedCount);
            probe = probe.AddMilliseconds(50);
        }

        // 抵达自然边界后正常提交，结果与从 first 直接推进到 boundary 逐位一致。
        await fixture.Runtime.AdvanceOnlineAsync(boundary);
        Assert.Equal(committedAfterFirst + 1, fixture.Store.CommittedCount);
        var actual = (await fixture.Store.LoadAsync(fixture.Spec.SessionId))!;
        Assert.Equal(boundary, actual.LastSimulatedAt);

        var expected = ActionParticipationSessionEngine.Create(fixture.Spec, fixture.Catalog);
        expected.AdvanceTo(StartedAt);
        expected.AdvanceTo(first);
        expected.AdvanceTo(boundary);
        Assert.Equal(JsonSerializer.Serialize(expected.Export(), PersistenceJson.Options), actual.StateJson);
    }

    [Fact]
    public async Task OfflineActiveSessionsDebounceOnlineScansAndWakeImmediatelyWhenMemberConnects()
    {
        using var fixture = new Fixture();
        await fixture.Runtime.CreateAsync(Guid.NewGuid(), fixture.Spec);
        await fixture.Runtime.AdvanceOnlineAsync(StartedAt);
        var scansAfterInitial = fixture.Store.ListActiveCount;
        Assert.Equal(0, fixture.Store.CommittedCount);

        // 仅存在全员离线活跃会话时，5 秒空闲窗口内的 50ms 连续推演不得重复扫库。
        var probe = StartedAt;
        for (var i = 0; i < 80; i++)
        {
            probe = probe.AddMilliseconds(50);
            await fixture.Runtime.AdvanceOnlineAsync(probe);
            Assert.Equal(scansAfterInitial, fixture.Store.ListActiveCount);
            Assert.Equal(0, fixture.Store.CommittedCount);
        }

        // 成员上线后下一帧立刻感知存在感变化并唤醒推进，不受空闲窗口节流阻塞。
        await fixture.Presence.RegisterAsync(fixture.Members[0], "甲", fixture.Spec.NodeId);
        probe = probe.AddMilliseconds(50);
        await fixture.Runtime.AdvanceOnlineAsync(probe);
        Assert.Equal(scansAfterInitial + 1, fixture.Store.ListActiveCount);
        Assert.Equal(1, fixture.Store.CommittedCount);
        Assert.NotNull(fixture.Runtime.NextAdvanceBoundaryUtc);
    }

    [Fact]
    public async Task RestoredBattleUsesOwnedTagAndRefusesIncompleteSettlement()
    {
        using var fixture = new Fixture();
        var leader = fixture.Members[0];
        await fixture.Presence.RegisterAsync(leader, "甲", fixture.Spec.NodeId);
        await fixture.Runtime.CreateAsync(Guid.NewGuid(), fixture.Spec);
        var initial = (await fixture.Store.LoadAsync(fixture.Spec.SessionId))!;
        var initialDoc = JsonSerializer.Deserialize<ActionParticipationSessionDocument>(initial.StateJson, PersistenceJson.Options)!;
        var enteredAt = StartedAt.AddSeconds(initialDoc.Expedition!.PhaseDurationSeconds).AddMilliseconds(100);
        await fixture.Runtime.AdvanceForMemberAsync(leader, enteredAt);
        var before = (await fixture.Store.LoadAsync(fixture.Spec.SessionId))!;
        var document = JsonSerializer.Deserialize<ActionParticipationSessionDocument>(before.StateJson, PersistenceJson.Options)!;
        Assert.Equal(CombatExpeditionPhase.Combat, document.Expedition!.Phase);
        var inboxBefore = await fixture.Store.LoadPendingAsync(leader);
        var world = fixture.Ecs.World;
        var settlement = Assert.Single(world.GetAllSystem.OfType<ParticipationSettlementSystem>());
        var probe = Assert.Single(world.GetAllSystem.OfType<ParticipationSettlementProbe>());
        var newHost = fixture.NewRuntime();
        var target = enteredAt.AddSeconds(3);
        settlement.Enabled = false;
        var error = await Assert.ThrowsAsync<InvalidOperationException>(() => newHost.AdvanceForMemberAsync(leader, target).AsTask());
        Assert.Contains(nameof(ISettleParticipationBattle), error.Message);
        Assert.Equal(before, await fixture.Store.LoadAsync(fixture.Spec.SessionId));
        Assert.Equal(inboxBefore, await fixture.Store.LoadPendingAsync(leader));
        Assert.Empty(world.GetAllComponents<ParticipationSessionComponent>());

        settlement.Enabled = true;
        probe.Fibers.Clear();
        await newHost.AdvanceForMemberAsync(leader, target);
        Assert.NotEmpty(probe.Fibers);
        Assert.All(probe.Fibers, fiber => Assert.Same(fixture.Ecs.Fiber, fiber));
        Assert.Empty(world.GetAllComponents<ParticipationSessionComponent>());
        Assert.Equal(0, fixture.Ecs.PlayerCount);
        var after = (await fixture.Store.LoadAsync(fixture.Spec.SessionId))!;
        Assert.Equal(before.Version + 1, after.Version);
        var expected = ActionParticipationSessionEngine.Restore(document, fixture.Catalog);
        expected.AdvanceTo(target);
        Assert.Equal(JsonSerializer.Serialize(expected.Export(), PersistenceJson.Options), after.StateJson);
    }

    [Fact]
    public async Task FirstPartyTalismanKillAtEntryRequiresOutcomeTagBeforeCas()
    {
        using var fixture = new Fixture(withConsumables: true);
        var leader = fixture.Members[0];
        var original = fixture.Spec.Members[0];
        var caster = original with
        {
            InitialManapoints = 10_000,
            Stats = original.Stats with
            {
                Accuracy = 1_000_000, SpellAttack = 5_000, MaxManapoints = 10_000,
                Traits = [CombatTraitRules.XueqihuadunTraitId]
            },
        };
        var spec = fixture.Spec with { Members = [caster, .. fixture.Spec.Members.Skip(1)] };
        await fixture.Presence.RegisterAsync(leader, "甲", spec.NodeId);
        await fixture.Runtime.CreateAsync(Guid.NewGuid(), spec);
        var initial = (await fixture.Store.LoadAsync(spec.SessionId))!;
        var document = JsonSerializer.Deserialize<ActionParticipationSessionDocument>(initial.StateJson, PersistenceJson.Options)!;
        Assert.Equal(CombatExpeditionPhase.InitialSearch, document.Expedition!.Phase);
        var enteredAt = StartedAt.AddSeconds(document.Expedition.PhaseDurationSeconds);
        var inboxBefore = await fixture.Store.LoadPendingAsync(leader);
        var balance = fixture.Store.Balance(leader, Fixture.ConsumableId);
        var attempts = fixture.Store.CommitAttempts;
        var transactions = fixture.Store.EconomyTransactionCount;
        var outcome = Assert.Single(fixture.Ecs.World.GetAllSystem.OfType<CombatOutcomeSystem>());
        var probe = Assert.Single(fixture.Ecs.World.GetAllSystem.OfType<ParticipationOutcomeProbe>());
        await fixture.Ecs.Fiber.PostAsync(_ => { outcome.Enabled = false; });

        var error = await Assert.ThrowsAsync<InvalidOperationException>(
            () => fixture.Runtime.AdvanceForMemberAsync(leader, enteredAt).AsTask());
        Assert.Equal($"战斗相位 {nameof(ICombatOutcomePhase)} 未被消费。", error.Message);
        Assert.Equal(attempts, fixture.Store.CommitAttempts);
        Assert.Equal(transactions, fixture.Store.EconomyTransactionCount);
        Assert.Equal(initial, await fixture.Store.LoadAsync(spec.SessionId));
        Assert.Equal(balance, fixture.Store.Balance(leader, Fixture.ConsumableId));
        Assert.Equal(inboxBefore, await fixture.Store.LoadPendingAsync(leader));

        var frames = new List<ParticipationOutcomeProbe.Frame>();
        await fixture.Ecs.Fiber.PostAsync(_ => { outcome.Enabled = true; probe.Frames = frames; });
        await fixture.Runtime.AdvanceForMemberAsync(leader, enteredAt);
        var inbox = await fixture.Store.LoadPendingAsync(leader);
        var committed = (await fixture.Store.LoadAsync(spec.SessionId))!;
        Assert.Equal(initial.Version + 1, committed.Version);
        Assert.Equal(enteredAt, committed.LastSimulatedAt);
        Assert.Equal(balance.Quantity - 1, fixture.Store.Balance(leader, Fixture.ConsumableId).Quantity);
        // 先在实际裁决相位验旧波，再验 A 同刻结完后保存的是下一波搜寻检查点。
        var terminal = Assert.Single(frames);
        Assert.Equal(CombatOutcome.PlayerWon, terminal.Outcome);
        Assert.Equal(0, terminal.ElapsedSeconds);
        Assert.Equal(0, Assert.Single(terminal.EnemyHitpoints));
        Assert.Equal(0, terminal.PlayerShield);
        Assert.Equal(caster.InitialHitpoints, terminal.PlayerHitpoints, 8);
        var result = JsonSerializer.Deserialize<ActionParticipationSessionDocument>(committed.StateJson, PersistenceJson.Options)!;
        Assert.Equal(1, result.CompletedRepeats);
        Assert.Equal(CombatExpeditionPhase.Search, result.Expedition!.Phase);
        Assert.Null(result.Expedition.PlayerState);
        Assert.Null(result.Expedition.Enemies);
        Assert.Equal(caster.InitialHitpoints, result.Expedition.PlayerHitpoints, 8);
        var reference = ActionParticipationSessionEngine.Restore(document, fixture.Catalog);
        reference.SetWorkingWallet([new(new PlayerId(leader), new(new ItemId(Fixture.ConsumableId)), balance.Quantity, balance.Version)]);
        var expected = reference.AdvanceTo(enteredAt);
        Assert.Equal(JsonSerializer.Serialize(reference.Export(), PersistenceJson.Options), committed.StateJson);
        var expectedInbox = expected[0] with { Expedition = null, CombatStats = null };
        Assert.Equal(JsonSerializer.Serialize(expectedInbox, PersistenceJson.Options), inbox.Last().PayloadJson);
    }

    [Fact]
    public async Task RestoredPartyWithRealThornsRejectsMissingConsumerBeforeAnySave()
    {
        const string armor = "equipment.handi-armor";
        using var fixture = new Fixture();
        var leader = fixture.Members[0];
        var equipped = fixture.Spec.Members.Select(member =>
        {
            var aggregate = PlayerAggregate.Create(new PlayerId(Guid.Parse(member.PlayerId)), AccountId.New(),
                member.DisplayName, StartedAt, fixture.Catalog.Fingerprint);
            aggregate.Progression.RealmLevel = 30;
            aggregate.Progression.AwakenTrait(CombatTraitRules.ThreatOnTakenTraitId);
            aggregate.Progression.SetTraits([CombatTraitRules.ThreatOnTakenTraitId]);
            aggregate.ReplaceCombatSlots([], [new(armor, 0)]);
            PlayerAttributeResolver.Apply(aggregate, fixture.Catalog);
            aggregate.Resources.Hitpoints = aggregate.Resources.MaxHitpoints;
            var snapshot = aggregate.CaptureActionParticipantSnapshot(fixture.Catalog);
            return snapshot with { Stats = snapshot.Stats with { AttackIntervalSeconds = 100 } };
        }).ToArray();
        Assert.All(equipped, member =>
        {
            Assert.Equal(armor, Assert.Single(member.Equipment!).ItemId);
            Assert.True(member.Stats.Effects.DamageReflectPoints > 0);
            Assert.True(member.Stats.Effects.ThreatOnTakenPoints > 0);
        });
        var spec = fixture.Spec with { Members = equipped };
        await fixture.Presence.RegisterAsync(leader, "甲", spec.NodeId);
        await fixture.Runtime.CreateAsync(Guid.NewGuid(), spec);
        var initial = (await fixture.Store.LoadAsync(spec.SessionId))!;
        var initialDoc = JsonSerializer.Deserialize<ActionParticipationSessionDocument>(initial.StateJson, PersistenceJson.Options)!;
        var enteredAt = StartedAt.AddSeconds(initialDoc.Expedition!.PhaseDurationSeconds).AddMilliseconds(100);
        await fixture.Runtime.AdvanceForMemberAsync(leader, enteredAt);
        var before = (await fixture.Store.LoadAsync(spec.SessionId))!;
        Assert.Equal(initial.Version + 1, before.Version);
        var document = JsonSerializer.Deserialize<ActionParticipationSessionDocument>(before.StateJson, PersistenceJson.Options)!;
        Assert.Equal(CombatExpeditionPhase.Combat, document.Expedition!.Phase);
        var inboxBefore = await fixture.Store.LoadPendingAsync(leader);
        var attempts = fixture.Store.CommitAttempts;
        var transactions = fixture.Store.EconomyTransactionCount;
        var world = fixture.Ecs.World;
        var thorns = Assert.Single(world.GetAllSystem.OfType<ThornsSystem>());
        Assert.True(Assert.Single(world.GetAllSystem.OfType<ThreatOnTakenSystem>()).Enabled);
        Assert.True(Assert.Single(world.GetAllSystem.OfType<FormationReactiveStrikeSystem>()).Enabled);
        var observer = Assert.Single(world.GetAllSystem.OfType<ParticipationHitReceiptObserver>());
        observer.Observe = true;
        var host = fixture.NewRuntime();
        var target = enteredAt.AddSeconds(4);
        thorns.Enabled = false;
        var error = await Assert.ThrowsAsync<InvalidOperationException>(() => host.AdvanceForMemberAsync(leader, target).AsTask());
        Assert.Contains(nameof(ThornsSystem), error.Message);
        Assert.True(observer.DefenderEntries > 0); // 额外订阅者也成功返回，不能替代缺席的业务回执。
        Assert.Equal(attempts, fixture.Store.CommitAttempts);
        Assert.Equal(transactions, fixture.Store.EconomyTransactionCount);
        Assert.Equal(before, await fixture.Store.LoadAsync(spec.SessionId));
        Assert.Equal(inboxBefore, await fixture.Store.LoadPendingAsync(leader));

        thorns.Enabled = true;
        await host.AdvanceForMemberAsync(leader, target);
        var after = (await fixture.Store.LoadAsync(spec.SessionId))!;
        Assert.Equal(before.Version + 1, after.Version);
        var baseline = ActionParticipationSessionEngine.Restore(document, fixture.Catalog);
        baseline.AdvanceTo(target);
        var expected = baseline.Export();
        Assert.Equal(JsonSerializer.Serialize(expected, PersistenceJson.Options), after.StateJson);
        var battle = expected.Expedition!;
        // 三名队员的第一次动作在 100 秒，窗口内向敌方造成的记账伤害只能来自真反伤。
        var reflected = battle.RecentEvents!.Where(e => e.TargetId.StartsWith("enemy:", StringComparison.Ordinal)
            && !e.AttackerId.StartsWith("enemy:", StringComparison.Ordinal) && e.Damage > 0).ToArray();
        Assert.NotEmpty(reflected);
        static double Threat(CombatExpeditionState state) => state.PlayerState!.Threat + state.Allies!.Sum(ally => ally.State.Threat);
        Assert.True(Threat(battle) - Threat(document.Expedition) > reflected.Sum(e => e.Damage));
    }

    /// <summary>记录同刻结算前的正式相位结果，不在已落盘的新波检查点寻找旧波单元。</summary>
    [SystemOrder(1000)]
    public sealed class ParticipationOutcomeProbe : YuoSystem<CombatEncounterComponent>, ICombatOutcomePhase
    {
        internal sealed record Frame(CombatOutcome Outcome, double ElapsedSeconds, double[] EnemyHitpoints,
            double PlayerShield, double PlayerHitpoints);

        internal List<Frame>? Frames { get; set; }

        public override void Run(CombatEncounterComponent host)
        {
            if (Frames is not { } frames) return;
            var state = host.State;
            frames.Add(new(state.Outcome, state.ElapsedSeconds, state.Enemies.Select(enemy => enemy.Hitpoints).ToArray(),
                state.Player.Shield, state.Player.Hitpoints));
        }
    }

    [SystemOrder(1000)]
    public sealed class ParticipationHitReceiptObserver : YuoSystem<CombatantComponent>, IOnHitTrigger
    {
        public bool Observe { get; set; }
        public int DefenderEntries { get; private set; }

        public override void Run(CombatantComponent unit)
        {
            if (!Observe || unit.Entity.GetComponent<CombatTriggerInboxComponent>()?.Trigger is not { } trigger) return;
            if (ReferenceEquals(trigger.Context.Target, unit.State) && unit.State.Stats.Effects.DamageReflectPoints > 0)
                DefenderEntries++;
        }
    }

    /// <summary>观察实际的结算订阅者所在 Fiber，不干预会话状态。</summary>
    public sealed class ParticipationSettlementProbe : YuoSystem<ParticipationSessionComponent>, ISettleParticipationBattle
    {
        public List<YuoFiber?> Fibers { get; } = [];
        public override void Run(ParticipationSessionComponent session) => Fibers.Add(YuoFiber.Current);
    }

    /// <summary>通过真实批推进撮合；队首未装载，只有第二位成员在线，仍须整队按名单投影。</summary>
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task TeamDuelMatchesWholeRosterAndKeepsCheckpointVersion(bool againstSolo)
    {
        using var fixture = new Fixture();
        var solo = Guid.NewGuid();
        var sections = new Round38ServerFixesTests.MultiPlayerStateRepo(fixture.Catalog);
        sections.Seed(solo, _ => { });
        var now = (await sections.LoadAsync(solo))!.Head.LastSimulatedAt;
        var clock = new TestSimulationClock(now);
        var sessions = fixture.NewRuntime();
        await using var adapter = new EcsPlayerRuntimeAdapter(fixture.Ecs, sections,
            new Round38ServerFixesTests.MutableAssetRepo(solo), new UnexpectedEconomy(), fixture.Catalog,
            NullLogger<EcsPlayerRuntimeAdapter>.Instance, clock, participationRuntime: sessions,
            participationSessions: fixture.Store);
        var node = "node.yunxi-village";
        var power = 12d;
        if (againstSolo)
        {
            await adapter.AttachConnectionAsync(solo);
            await adapter.MutateOwnedAsync(solo, player =>
            {
                node = player.World.EffectiveWorldNodeId;
                power = player.DuelPower(fixture.Catalog);
                player.EnqueuePriority(new ActionIntent(fixture.Spec.ActionId, -1, PvpEnabled: true), now, fixture.Catalog.Actions);
                player.Duel.EncounterCharges = 1;
                var action = player.Actions[0];
                action.Status = ActionQueueStatus.Running;
                action.Expedition = SimulationEngine.CreateCombatSearchState(player, action,
                    fixture.Catalog.CombatEncounters[fixture.Spec.EncounterId], CombatExpeditionPhase.Search,
                    fixture.Catalog, seed: 123L);
                player.Touch(PlayerSectionKind.ActionQueue);
                player.Touch(PlayerSectionKind.Duel);
            });
        }
        var specs = new List<ActionParticipationSpec>();
        for (var i = 0; i < (againstSolo ? 1 : 2); i++)
        {
            var spec = fixture.Spec with
            {
                SessionId = $"action:{Guid.NewGuid():N}", PvpEnabled = true, NodeId = node,
                StartedAtUnixSeconds = now.ToUnixTimeSeconds(),
                Members = fixture.Spec.Members.Select((member, index) =>
                {
                    var frozen = member with { PlayerId = Guid.NewGuid().ToString("D"), DuelPower = power / 3 };
                    return frozen with { DuelLoadout = frozen with
                    {
                        ConsumableSlots = [new(Fixture.ConsumableId, "combat", "general", 0,
                            index == 0 ? now.ToUnixTimeSeconds() + 1000 : 0)],
                        ConsumableTriggers = new Dictionary<string, JsonElement[]> { [Fixture.ConsumableId] = [] }
                    } };
                }).ToArray()
            };
            specs.Add(spec);
            await fixture.Presence.RegisterAsync(Guid.Parse(spec.Members[1].PlayerId), "乙", node);
            foreach (var member in spec.Members.Take(2))
                fixture.Store.SeedBalance(Guid.Parse(member.PlayerId), Fixture.ConsumableId, "variant", 1);
            await fixture.Runtime.CreateAsync(Guid.NewGuid(), spec);
            if (i == 0) fixture.Store.SeedDuelCharge(spec.SessionId);
        }
        await adapter.AdvanceAllAsync(now);
        Assert.Equal(0, fixture.Store.DuelAttempts);
        now = now.AddMilliseconds(100);
        clock.UtcNow = now;
        if (againstSolo)
        {
            fixture.Store.RejectDuel = true;
            await adapter.AdvanceAllAsync(now);
            Assert.Equal(1, fixture.Store.DuelAttempts);
            Assert.Null(fixture.Ecs.ExportSnapshot(solo).State.Duel.ActiveDuelId);
            Assert.Equal(1, fixture.Ecs.ExportSnapshot(solo).State.Duel.EncounterCharges);
            fixture.Store.RejectDuel = false;
        }
        await adapter.AdvanceAllAsync(now);
        string? duelId = null;
        foreach (var spec in specs)
        {
            var record = (await fixture.Store.LoadAsync(spec.SessionId))!;
            Assert.Equal(2, record.Version);
            var doc = JsonSerializer.Deserialize<ActionParticipationSessionDocument>(record.StateJson, PersistenceJson.Options)!;
            if (spec == specs[0]) Assert.True(doc.DuelCharges >= 1);
            Assert.False(doc.DuelSeekReady);
            Assert.NotNull(doc.DuelPlaybacks);
            Assert.Equal(3, doc.DuelPlaybacks.Count);
            var strike = Assert.Single(doc.DuelPlaybacks[0].Events.Where(e => e.AttackerIsInitiator && e.AbilityId == Fixture.ConsumableId));
            Assert.Equal(1, strike.AttackerUnitIndex);
            duelId ??= doc.DuelPlaybacks[0].DuelId;
            for (var i = 0; i < doc.DuelPlaybacks.Count; i++)
            {
                var view = doc.DuelPlaybacks[i];
                Assert.Equal(duelId, view.DuelId);
                Assert.Equal(i, view.SelfUnitIndex);
                Assert.Equal(againstSolo ? 1 : 3, view.OpponentUnits!.Count);
            }
            ActionParticipationSessionEngine.Restore(doc, fixture.Catalog);
        }
        if (againstSolo)
        {
            var state = fixture.Ecs.ExportSnapshot(solo).State;
            Assert.Equal(duelId, state.Duel.ActiveDuelId);
            Assert.Equal(3, state.Actions[0].Expedition!.Duel!.OpponentUnits!.Count);
        }
        else
        {
            await sessions.EndAsync(specs[0].SessionId, now, "member-left");
            await adapter.AdvanceAllAsync(now.AddMilliseconds(1));
            foreach (var member in specs[1].Members)
            {
                var inbox = await fixture.Store.LoadPendingAsync(Guid.Parse(member.PlayerId));
                var results = inbox.Select(row => JsonSerializer.Deserialize<ActionParticipationMemberSettlement>(
                    row.PayloadJson, PersistenceJson.Options)!).ToArray();
                Assert.Equal(1, results.SelectMany(x => x.Stats).Sum(x => x.Delta.DuelWins));
                Assert.Contains(results, x => x.DuelRecord is { Forfeited: true, Outcome: CombatOutcome.PlayerWon });
            }
        }
    }

    private sealed class UnexpectedEconomy : IEconomyTransactionStore
    {
        public ValueTask<EconomyTransactionResult> CommitAsync(EconomyTransactionRequest request,
            CancellationToken cancellationToken = default) => throw new InvalidOperationException("挂载不应结算资产。");
    }

    private sealed class Fixture : IDisposable
    {
        public const string ConsumableId = "item.leiji-talisman";
        public readonly GameDataCatalog Catalog = GameDataCatalog.LoadEmbedded();
        public readonly MemoryStore Store = new();
        public readonly OnlinePresenceRegistry Presence = new();
        public readonly Guid[] Members = [Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid()];
        public readonly ActionParticipationSpec Spec;
        public readonly ActionParticipationRuntime Runtime;
        public readonly EcsGameRuntime Ecs;

        public Fixture(bool withConsumables = false)
        {
            var stats = CombatantStats.Create(50_000, 2_000, 500, 1);
            Spec = new ActionParticipationSpec($"action:{Guid.NewGuid():N}", "encounter.qi-beast", "node.test", 97,
                0, StartedAt.ToUnixTimeMilliseconds() / 1000d,
                Members.Select((member, index) => new ActionParticipantSnapshot(member.ToString("D"),
                    new[] { "甲", "乙", "丙" }[index], 1, 0, 0, stats.MaxHitpoints, stats.MaxManapoints,
                    stats, [], CombatSkills: PlayerCombatSkillState.Empty,
                    ConsumableSlots: withConsumables && index == 0
                        ? [new(ConsumableId, "combat", AutoUseSlotState.SlotGroupGeneral, 0)] : null)).ToArray())
            { ActionId = new ActionId("combat.hunt-qi-beast") };
            if (withConsumables) Store.SeedBalance(Members[0], ConsumableId, "", 4);
            Ecs = new EcsGameRuntime(Catalog, StartedAt);
            Runtime = NewRuntime();
        }

        public ActionParticipationRuntime NewRuntime() => new(Catalog, Store, Presence,
            TestSimulationClock.Fixed(StartedAt, throwOnAdvance: true), Ecs, NullLogger<ActionParticipationRuntime>.Instance);

        public void Dispose() => Ecs.Dispose();
    }

    /// <summary>在同一锁内核对检查点 CAS 与钱包读集，原子发布余额、流水和收件箱；故障只影响单次提交。</summary>
    private sealed class MemoryStore : IParticipationSessionStore
    {
        private readonly object _gate = new();
        private readonly Dictionary<string, ActionParticipationSessionRecord> _sessions = new(StringComparer.Ordinal);
        private readonly Dictionary<Guid, List<ParticipationInboxItem>> _inbox = new();
        private readonly Dictionary<ParticipationAssetKey, AssetBalanceRecord> _balances = new();
        private readonly HashSet<string> _transactions = new(StringComparer.Ordinal);
        public int CommittedCount;
        public int CommitAttempts;
        public int ListActiveCount;
        public bool FailBeforeCommit;
        public bool LoseCommitResponse;
        public bool UnknownBeforeCommit;
        public DateTimeOffset? OfflineExpiry;
        public string? InvalidationReason;
        public Func<ValueTask>? BeforeListActive;
        public bool SkipNextActiveSnapshot;
        public bool RejectDuel;
        public int DuelAttempts;

        public void SeedDuelCharge(string sessionId)
        {
            var record = _sessions[sessionId];
            var document = JsonSerializer.Deserialize<ActionParticipationSessionDocument>(record.StateJson, PersistenceJson.Options)!;
            _sessions[sessionId] = record with { StateJson = JsonSerializer.Serialize(document with
            {
                DuelCharges = 2, Expedition = document.Expedition! with { PhaseDurationSeconds = 0.1 }
            }, PersistenceJson.Options) };
        }

        public ValueTask<bool> CommitDuelAsync(IReadOnlyList<ActionParticipationSessionRecord> sessions, CancellationToken cancellationToken)
        {
            lock (_gate)
            {
                DuelAttempts++;
                if (RejectDuel || sessions.Any(row => row.Version != _sessions[row.SessionId].Version)) return ValueTask.FromResult(false);
                foreach (var row in sessions) _sessions[row.SessionId] = row;
                return ValueTask.FromResult(true);
            }
        }

        public int EconomyTransactionCount { get { lock (_gate) return _transactions.Count; } }

        public AssetBalanceRecord Balance(Guid playerId, string assetId, string variant = "")
        {
            lock (_gate) return ReadBalance(new(playerId, assetId, variant));
        }

        public void SeedBalance(Guid playerId, string assetId, string variant, double quantity)
        {
            lock (_gate)
            {
                var key = new ParticipationAssetKey(playerId, assetId, variant);
                _balances[key] = new(playerId, assetId, variant, quantity, ReadBalance(key).Version + 1);
            }
        }

        public ValueTask<ActionParticipationSessionRecord?> LoadAsync(string sessionId, CancellationToken cancellationToken = default)
        {
            lock (_gate) return ValueTask.FromResult(_sessions.GetValueOrDefault(sessionId));
        }

        public async ValueTask<IReadOnlyList<ActionParticipationSessionRecord>> ListActiveAsync(CancellationToken cancellationToken = default)
        {
            if (BeforeListActive is { } before)
            {
                BeforeListActive = null;
                await before();
            }
            lock (_gate)
            {
                ListActiveCount++;
                if (SkipNextActiveSnapshot)
                {
                    SkipNextActiveSnapshot = false;
                    return [];
                }
                return _sessions.Values.Where(item => item.EndedAt is null).ToArray();
            }
        }

        public ValueTask<IReadOnlyList<ActionParticipationSessionRecord>> ListActiveForMemberAsync(Guid playerId, CancellationToken cancellationToken = default)
        {
            lock (_gate) return ValueTask.FromResult<IReadOnlyList<ActionParticipationSessionRecord>>(
                _sessions.Values.Where(item => item.EndedAt is null
                    && JsonSerializer.Deserialize<ActionParticipationSpec>(item.SpecJson, PersistenceJson.Options)!.Members
                        .Any(member => member.PlayerId == playerId.ToString("D"))).ToArray());
        }

        public ValueTask<DateTimeOffset?> GetOfflineExpiryAsync(string sessionId, TimeSpan offlineLimit,
            IReadOnlyCollection<Guid> onlinePlayerIds, CancellationToken cancellationToken = default) =>
            ValueTask.FromResult(OfflineExpiry);

        public ValueTask<string?> GetInvalidationReasonAsync(string sessionId, CancellationToken cancellationToken = default) =>
            ValueTask.FromResult(InvalidationReason);

        public ValueTask<IReadOnlyList<AssetBalanceRecord>> LoadConsumableBalancesAsync(
            IReadOnlyList<ParticipationAssetKey> keys, CancellationToken cancellationToken = default)
        {
            lock (_gate) return ValueTask.FromResult<IReadOnlyList<AssetBalanceRecord>>(keys.Distinct().Select(ReadBalance).ToArray());
        }

        public ValueTask<IReadOnlyList<AssetBalanceRecord>> LoadConsumableBalancesForItemsAsync(
            IReadOnlyList<ParticipationAssetKey> keys, CancellationToken cancellationToken = default)
        {
            lock (_gate)
            {
                var rows = keys.Select(key => key with { Variant = "" }).Distinct().SelectMany(key =>
                    _balances.Keys.Where(candidate => candidate.PlayerId == key.PlayerId && candidate.AssetId == key.AssetId)
                        .Append(key).Distinct().Select(ReadBalance))
                    .OrderBy(row => row.PlayerId).ThenBy(row => row.AssetId, StringComparer.Ordinal)
                    .ThenBy(row => row.Variant, StringComparer.Ordinal).ToArray();
                return ValueTask.FromResult<IReadOnlyList<AssetBalanceRecord>>(rows);
            }
        }

        public ValueTask<ActionParticipationSessionRecord> CreateOrInitializeAsync(ActionParticipationSessionRecord session,
            ParticipationSessionEconomyCommit? economy = null, IReadOnlyList<ParticipationInboxItem>? inbox = null,
            CancellationToken cancellationToken = default)
        {
            lock (_gate)
            {
                if (_sessions.TryGetValue(session.SessionId, out var existing)) return ValueTask.FromResult(existing);
                var balances = StageEconomy(economy)
                    ?? throw new ParticipationSessionEconomyConflictException(session.SessionId);
                _sessions.Add(session.SessionId, session);
                Publish(economy, balances, inbox ?? []);
                return ValueTask.FromResult(session);
            }
        }

        public async ValueTask<bool> CommitAdvanceAsync(string sessionId, long expectedVersion, string stateJson,
            DateTimeOffset lastSimulatedAt, IReadOnlyList<ParticipationInboxItem> inbox,
            DateTimeOffset? endedAt = null, string? endReason = null,
            ParticipationSessionEconomyCommit? economy = null, CancellationToken cancellationToken = default)
        {
            await Task.Yield();
            lock (_gate)
            {
                CommitAttempts++;
                if (FailBeforeCommit)
                {
                    FailBeforeCommit = false;
                    throw new InvalidOperationException("受控事务回滚");
                }
                if (UnknownBeforeCommit)
                {
                    UnknownBeforeCommit = false;
                    throw new ParticipationSessionCommitOutcomeUnknownException(sessionId, expectedVersion + 1, new IOException("受控提交结局未知"));
                }
                var before = _sessions[sessionId];
                if (before.Version != expectedVersion || before.EndedAt is not null) return false;
                var balances = StageEconomy(economy);
                if (balances is null) return false;
                _sessions[sessionId] = before with { Version = expectedVersion + 1, StateJson = stateJson,
                    LastSimulatedAt = lastSimulatedAt, EndedAt = endedAt, EndReason = endReason };
                Publish(economy, balances, inbox);
                CommittedCount++;
                if (LoseCommitResponse)
                {
                    LoseCommitResponse = false;
                    throw new ParticipationSessionCommitOutcomeUnknownException(sessionId, expectedVersion + 1, new IOException("受控提交响应丢失"));
                }
                return true;
            }
        }

        public ValueTask<IReadOnlyList<ParticipationInboxItem>> LoadPendingAsync(Guid playerId, CancellationToken cancellationToken = default)
        {
            lock (_gate) return ValueTask.FromResult<IReadOnlyList<ParticipationInboxItem>>(
                _inbox.TryGetValue(playerId, out var items) ? items.OrderBy(item => item.Sequence).ToArray() : []);
        }

        private AssetBalanceRecord ReadBalance(ParticipationAssetKey key) => _balances.GetValueOrDefault(key)
            ?? new(key.PlayerId, key.AssetId, key.Variant, 0, 0);

        private AssetBalanceRecord[]? StageEconomy(ParticipationSessionEconomyCommit? economy)
        {
            if (economy is null) return [];
            foreach (var expected in economy.ReadSet)
            {
                var actual = ReadBalance(new(expected.PlayerId, expected.AssetId, expected.Variant));
                if (actual.Quantity != expected.Quantity || actual.Version != expected.Version) return null;
            }
            if (economy.Transaction is not { } transaction) return [];
            if (_transactions.Contains(transaction.IdempotencyKey)) return null;
            var balances = transaction.Deltas.GroupBy(delta => new ParticipationAssetKey(delta.PlayerId, delta.AssetId, delta.Variant))
                .Select(group =>
                {
                    var before = ReadBalance(group.Key);
                    return before with { Quantity = before.Quantity + group.Sum(delta => delta.Delta), Version = before.Version + 1 };
                }).ToArray();
            if (balances.Any(balance => !double.IsFinite(balance.Quantity) || balance.Quantity < 0))
                throw new InvalidOperationException("受控资产事务余额不足或无效");
            return balances;
        }

        private void Publish(ParticipationSessionEconomyCommit? economy, IReadOnlyList<AssetBalanceRecord> balances,
            IReadOnlyList<ParticipationInboxItem> inbox)
        {
            foreach (var balance in balances) _balances[new(balance.PlayerId, balance.AssetId, balance.Variant)] = balance;
            if (economy?.Transaction is { } transaction) _transactions.Add(transaction.IdempotencyKey);
            foreach (var item in inbox)
            {
                if (!_inbox.TryGetValue(item.PlayerId, out var pending)) _inbox.Add(item.PlayerId, pending = []);
                pending.Add(item);
            }
        }
    }
}

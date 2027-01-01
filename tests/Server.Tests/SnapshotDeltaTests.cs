using Domain.Combat;
using Domain.Common;
using Domain.GameData;
using Domain.Player;
using Protocol;
using Server.Clean;
using System.Text.Json;
using Xunit;

namespace Server.Tests;

public sealed class SnapshotDeltaTests
{
    private static PlayerRuntimeSnapshot Snapshot(GameDataCatalog catalog)
    {
        var id = Guid.NewGuid();
        var state = PlayerAggregate.Create(new PlayerId(id), new AccountId(id), "测试", DateTimeOffset.UnixEpoch,
            catalog.Fingerprint).ExportState();
        return new PlayerRuntimeSnapshot(id, id.ToString("D"), state.DisplayName, 1, state.LastSimulatedAt, state, 0, []);
    }

    [Fact]
    public void InspectDelivery_OnlyClearsItsOwnRegistrationAndNeverImmediatelyStripsProjectedAttributes()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var basis = Snapshot(catalog);
        var expedition = new CombatExpeditionState("encounter.qi-beast", CombatExpeditionPhase.Combat,
            0, 0, 123456L, 100, 100, 10, 1, 10, 100, CombatOutcome.Running, 1,
            [new ExpeditionEnemyState("enemy.wood-spirit", new CombatantSnapshot(100, 10, 2, 0, 10, 1))]);
        var action = new QueuedActionState(Guid.NewGuid(), new ActionIntent(new ActionId("combat.hunt-qi-beast"), -1),
            DateTimeOffset.UnixEpoch, ActionQueueStatus.Running, 0, -1, 0, expedition);
        var snapshot = basis with { State = basis.State with { Actions = [action] }, QueuedActionCount = 1,
            TouchedSections = new HashSet<PlayerSectionKind>(), WireAttributesChanged = false };
        var session = new WebSocketSession(snapshot.PlayerId, 1);
        session.CommitFullSnapshot(ProtocolSnapshotMapper.ToSnapshot(snapshot, catalog.Fingerprint, catalog));
        var old = new UnitInspectDto("enemy", 0);
        var current = new UnitInspectDto("enemy", 0);
        session.SetInspectedUnit(old);
        session.SetInspectedUnit(null);
        session.SetInspectedUnit(current);
        session.MarkInspectedAttributesDelivered(old);
        Assert.Same(current, session.PendingInspectedUnit);
        Assert.True(WebSocketEndpoint.TryPushInspection(session, snapshot, catalog, old));
        Assert.False(session.Outbound.TryRead(out _));

        // 模拟线程在接收循环立即推送前先交付属性。队满和队空时重入都不能登记重投或反发空面板。
        Assert.True(WebSocketEndpoint.TryPushDelta(session, snapshot, catalog, snapshot.TouchedSections));
        Assert.Null(session.PendingInspectedUnit);
        Assert.Same(current, session.InspectedUnit);
        Assert.True(WebSocketEndpoint.TryPushInspection(session, snapshot, catalog, current));
        Assert.False(session.DeltaResyncPending);
        Assert.True(session.Outbound.TryRead(out var packet));
        var envelope = WireEnvelopeCodec.Decode(packet);
        Assert.True(WireEnvelopeCodec.TryDeserializeJson<PlayerSnapshotDeltaDto>(envelope, out var delta));
        var queue = Assert.Single(delta!.ChangedSections);
        Assert.Equal("action_queue", queue.Section);
        var data = Assert.IsType<JsonElement>(queue.Data);
        Assert.True(data[0].GetProperty("expedition").GetProperty("enemies")[0].TryGetProperty("attributes", out _));
        Assert.True(WebSocketEndpoint.TryPushInspection(session, snapshot, catalog, current));
        Assert.False(session.Outbound.TryRead(out _));
        session.SetInspectedUnit(null);
        Assert.Null(session.InspectedUnit);

        var retry = new WebSocketSession(snapshot.PlayerId, 1);
        retry.CommitFullSnapshot(ProtocolSnapshotMapper.ToSnapshot(snapshot, catalog.Fingerprint, catalog));
        retry.SetInspectedUnit(current);
        Assert.True(retry.TrySend([0]));
        Assert.False(WebSocketEndpoint.TryPushInspection(retry, snapshot, catalog, current));
        Assert.Same(current, retry.PendingInspectedUnit);
        Assert.True(retry.DeltaResyncPending);
        Assert.True(retry.Outbound.TryRead(out _));
        Assert.True(WebSocketEndpoint.TryPushInspection(retry, snapshot, catalog, current));
        Assert.Null(retry.PendingInspectedUnit);
        Assert.True(retry.Outbound.TryRead(out _));
    }

    [Fact]
    public void RepeatedPushAndCommand_KeepOnlyTheReceiptButDeliverSameVersionChanges()
    {
        var catalog = GameDataCatalog.BuiltIn;
        var snapshot = Snapshot(catalog);
        var session = new WebSocketSession(snapshot.PlayerId, 8);
        session.CommitFullSnapshot(ProtocolSnapshotMapper.ToSnapshot(snapshot, catalog.Fingerprint, catalog));

        CommandResultDto SendCommand(PlayerRuntimeSnapshot current)
        {
            var id = Guid.NewGuid();
            lock (session.OutboundSync)
                WebSocketEndpoint.EnqueueCommandResult(session, id.ToString("D"), id,
                    new PlayerCommandResult(true, "OK", "完成", current, Data: new { reward = 7 }), catalog);
            Assert.True(session.Outbound.TryRead(out var frame));
            var envelope = WireEnvelopeCodec.Decode(frame);
            Assert.Equal(id, envelope.RequestId);
            Assert.True(WireEnvelopeCodec.TryDeserializeJson<CommandResultDto>(envelope, out var result));
            Assert.True(result!.Succeeded);
            Assert.Equal(7, result.Data!.Value.GetProperty("reward").GetInt32());
            return result;
        }

        Assert.True(WebSocketEndpoint.TryPushDelta(session, snapshot, catalog, null));
        Assert.Equal(0, session.Outbound.Count);
        Assert.Null(SendCommand(snapshot).Snapshot);
        var renamed = snapshot with { DisplayName = "新道号", Assets = [new(snapshot.PlayerId, "a", "", 5, 1)] };
        var receipt = SendCommand(renamed);
        Assert.Equal(CommandResultSnapshotForms.Delta, receipt.SnapshotForm);
        var delta = receipt.Snapshot!.Value;
        Assert.Equal("新道号", delta.GetProperty("displayName").GetString());
        Assert.Equal(5, delta.GetProperty("changedAssets")[0].GetProperty("quantity").GetInt32());
        Assert.False(delta.TryGetProperty("fabao", out _));
        Assert.Null(SendCommand(renamed).Snapshot);

        var advanced = renamed with { StateVersion = 3, LastSimulatedAt = renamed.LastSimulatedAt.AddSeconds(2) };
        Assert.True(WebSocketEndpoint.TryPushDelta(session, advanced, catalog, null));
        Assert.True(session.Outbound.TryRead(out var frame));
        var envelope = WireEnvelopeCodec.Decode(frame);
        Assert.Equal(4, envelope.Sequence);
        using var payload = JsonDocument.Parse(envelope.Payload);
        Assert.False(payload.RootElement.TryGetProperty("displayName", out _));
        Assert.False(payload.RootElement.TryGetProperty("fabao", out _));
        Assert.Equal(advanced.LastSimulatedAt, payload.RootElement.GetProperty("lastSimulatedAt").GetDateTimeOffset());

        // 旧回执仍确认业务结果，但不能覆盖新基线。补投前的下一次可靠回执须携带完整状态。
        Assert.Null(SendCommand(snapshot).Snapshot);
        Assert.True(session.DeltaResyncPending);
        Assert.Equal(3, session.LastPushedStateVersion);
        var resync = SendCommand(advanced);
        Assert.Equal(CommandResultSnapshotForms.Snapshot, resync.SnapshotForm);
        Assert.True(resync.Snapshot!.Value.TryGetProperty("fabao", out _));
        Assert.False(session.DeltaResyncPending);
    }

    [Fact]
    public void FabaoProjection_ChangesOnBalanceEquipAndUnequipAndOnlyCommitsAfterEnqueue()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var initial = Snapshot(catalog);
        var session = new WebSocketSession(initial.PlayerId, 1);
        var full = ProtocolSnapshotMapper.ToSnapshot(initial, catalog.Fingerprint, catalog);
        session.CommitFullSnapshot(full);
        var state = initial.State;
        var equipped = initial with
        {
            State = state with { Loadout = state.Loadout with { FabaoItemId = "item.fabao-zijinhulu", FabaoEnhancementLevel = 7 } }
        };
        PlayerSnapshotDeltaDto Push(PlayerRuntimeSnapshot current)
        {
            Assert.True(WebSocketEndpoint.TryPushDelta(session, current, catalog, null));
            Assert.True(session.Outbound.TryRead(out var frame));
            Assert.True(WireEnvelopeCodec.TryDeserializeJson<PlayerSnapshotDeltaDto>(WireEnvelopeCodec.Decode(frame), out var delta));
            return delta!;
        }

        Assert.True(session.TrySend([1]));
        Assert.False(WebSocketEndpoint.TryPushDelta(session, equipped, catalog, null));
        Assert.Equal(full.Fabao, session.LastPushedFabao);
        Assert.True(session.Outbound.TryRead(out _));
        equipped = equipped with { StateVersion = 2 };
        var first = Push(equipped);
        Assert.Equal(7, first.Fabao!.FabaoEnhancementLevel);
        Assert.False(session.DeltaResyncPending);
        var charged = equipped with { State = equipped.State with { Combat = state.Combat with { FabaoMana = 25 } } };
        Assert.Equal(25, Push(charged).Fabao!.FabaoMana);
        var clockOnly = charged with { LastSimulatedAt = charged.LastSimulatedAt.AddSeconds(1) };
        Assert.Null(Push(clockOnly).Fabao);
        Assert.Equal(full.Fabao, Push(clockOnly with { State = initial.State }).Fabao);
    }

    [Fact]
    public void WalletReturningToBaselineBeforeDelayedCredit_DoesNotRedisplaySpentBalance()
    {
        var catalog = GameDataCatalog.BuiltIn;
        var initial = Snapshot(catalog);
        var session = new WebSocketSession(initial.PlayerId, 4);
        session.CommitFullSnapshot(ProtocolSnapshotMapper.ToSnapshot(initial, catalog.Fingerprint, catalog), initial.WalletCapture);
        PlayerRuntimeSnapshot Capture(double amount) => new(initial.PlayerId, initial.AccountId, initial.DisplayName,
            initial.StateVersion, initial.LastSimulatedAt, initial.State, 0,
            amount == 0 ? [] : [new(initial.PlayerId, "a", "", amount, 1)]);

        var credit = Capture(5);
        var spent = Capture(0);
        // 结清帧与已送达的空钱包一样，不发包；比它更早的入账帧也不能再显示 5。
        Assert.True(WebSocketEndpoint.TryPushDelta(session, spent, catalog, null));
        Assert.True(WebSocketEndpoint.TryPushDelta(session, credit, catalog, null));
        Assert.Equal(0, session.Outbound.Count);
        Assert.True(WebSocketEndpoint.TryPushDelta(session, Capture(3), catalog, null));
        Assert.Equal(3, Assert.Single(session.ReadPushBaseline().Assets!).Quantity);
    }

    [Fact]
    public void WalletDelta_TracksVersionsAndVariantsWithoutMutatingTheEnqueuedBaseline()
    {
        var catalog = GameDataCatalog.BuiltIn;
        var initial = Snapshot(catalog);
        var id = initial.PlayerId;
        var runtime = initial with { Assets = [new(id, "a", "", 3, 1), new(id, "a", "2", 7, 2)] };
        var full = ProtocolSnapshotMapper.ToSnapshot(runtime, catalog.Fingerprint, catalog);
        var checksums = full.Sections.ToDictionary(s => s.Section, s => s.Checksum);
        IReadOnlyList<AssetBalanceDto> baseline = full.Assets;

        IReadOnlyList<AssetBalanceDto>? Advance(params AssetBalanceRecord[] assets)
        {
            var delta = ProtocolSnapshotMapper.BuildDelta(runtime with { Assets = assets }, catalog.Fingerprint,
                catalog, null, checksums, baseline, out _, out var next);
            baseline = next;
            return delta.ChangedAssets;
        }

        var a = runtime.Assets[0];
        var enhanced = runtime.Assets[1];
        Assert.Null(Advance(a, enhanced));
        Assert.Same(full.Assets, baseline);
        Assert.Null(Advance(a with { Version = 5 }, enhanced));
        Assert.Equal(5, baseline[0].Version);
        Assert.Equal(1, full.Assets[0].Version);
        Assert.Equal(new AssetBalanceDto("a", "2", 4, 3),
            Assert.Single(Advance(a with { Version = 5 }, enhanced with { Quantity = 4, Version = 3 })!));
        Assert.Equal(7, full.Assets[1].Quantity);

        // 键总数不变，但普通品种消失，强化品种前移并新增另一品种。
        var b = new AssetBalanceRecord(id, "b", "", 8, 1);
        var changed = Advance(enhanced with { Quantity = 4, Version = 3 }, b);
        Assert.Equal([new AssetBalanceDto("b", null, 8, 1), new AssetBalanceDto("a", null, 0, 5)], changed);
        Assert.Equal(new AssetBalanceDto("a", "2", 0, 3), Assert.Single(Advance(b)!));
        Assert.Equal(new AssetBalanceDto("b", null, 0, 1), Assert.Single(Advance()!));
        Assert.Null(Advance());
    }
}

using System.Text.Json;
using Domain.Common;
using Domain.GameData;
using Domain.Player;
using Microsoft.Extensions.Logging.Abstractions;
using Protocol;
using Server.Clean;
using Server.Clean.Social;
using Xunit;
using StoredHead = Domain.Persistence.PlayerStateHead;

namespace Server.Tests;

/// <summary>
/// 对抗性并发验证：针对多客户端 WebSocket 并发会话的数据隔离、快照广播与防串号保护进行严格检验。
/// </summary>
public sealed class AdversarialConcurrencyTests
{
    /// <summary>
    /// 50 客户端并发挂载与推进下：每个会话只能收到自身 PlayerId 的快照增量与日志批次；
    /// 未发生模拟变更的会话不得收到任何增量（防串号/串包门禁）。
    /// </summary>
    [Fact]
    public async Task MultiClientConcurrentBroadcast_ZeroDataContaminationAcrossSessions()
    {
        const int clientCount = 50;
        var clients = new List<(Guid PlayerId, WebSocketSession Session, List<PlayerSnapshotDeltaDto> ReceivedDeltas, List<LogBatchDto> ReceivedLogs)>();
        var players = new List<PlayerIdentity>();
        var stateMap = new Dictionary<Guid, FakeStateRepository>();

        var registry = new SessionRegistry();
        var gameData = GameDataCatalog.BuiltIn;

        for (var i = 0; i < clientCount; i++)
        {
            var playerId = Guid.NewGuid();
            var accountId = Guid.NewGuid();
            var identity = new PlayerIdentity(playerId, accountId, $"修仙者_{i}", DateTimeOffset.UtcNow);
            players.Add(identity);

            var session = new WebSocketSession(playerId, 1000);
            registry.TryAdd(session);
            clients.Add((playerId, session, new List<PlayerSnapshotDeltaDto>(), new List<LogBatchDto>()));

            var bundle = new PlayerStateBundle(
                identity,
                new StoredHead(playerId, 0, 1, DateTimeOffset.UtcNow, string.Empty, string.Empty, DateTimeOffset.UtcNow),
                new Dictionary<string, StoredSection>(),
                []);
            stateMap[playerId] = new FakeStateRepository(bundle);
        }

        var multiRepo = new MultiPlayerStateRepository(stateMap);
        await using var runtime = EcsRuntimeFactory.Create(
            multiRepo,
            new EmptyAssetRepository(),
            new NoopEconomyRepository(),
            gameData);

        var social = new SocialRuntime(null!, new OnlinePresenceRegistry(), null!, null!, gameData,
            NullLogger<SocialRuntime>.Instance, runtime);
        var emittedSnapshots = 0;
        var emittedLogs = 0;
        var deliveredSnapshots = 0;
        var deliveredLogs = 0;
        runtime.SnapshotUpdated += _ => { Interlocked.Increment(ref emittedSnapshots); return ValueTask.CompletedTask; };
        runtime.LogBatchEmitted += (_, _) => { Interlocked.Increment(ref emittedLogs); return ValueTask.CompletedTask; };

        // 使用正式会话索引和增量入队路径。回调不再自行按玩家筛选，串发会直接暴露在帧和回调计数中。
        foreach (var client in clients)
        {
            var session = client.Session;
            var playerId = client.PlayerId;

            // 初始化基线
            var initialSnapshot = await runtime.LoadAsync(playerId);
            var initialDto = ProtocolSnapshotMapper.ToSnapshot(initialSnapshot, gameData.Fingerprint, gameData);
            session.CommitFullSnapshot(initialDto);
            session.Admitted = true;

            ValueTask OnSnapshotUpdated(PlayerRuntimeSnapshot snapshot)
            {
                Interlocked.Increment(ref deliveredSnapshots);
                WebSocketEndpoint.TryPushDelta(session, snapshot, gameData, snapshot.TouchedSections);
                return ValueTask.CompletedTask;
            }

            ValueTask OnLogBatchEmitted(IReadOnlyList<LogEventDto> events)
            {
                Interlocked.Increment(ref deliveredLogs);
                var batch = new LogBatchDto(events);
                var envelope = WireEnvelope.Json(
                    WireMessageType.LogBatch,
                    Guid.NewGuid(),
                    session.NextOutboundSequence(),
                    batch);
                var bytes = WireEnvelopeCodec.Encode(envelope);
                session.TrySend(bytes);
                return ValueTask.CompletedTask;
            }

            registry.SubscribePlayerUpdates(session, new(OnSnapshotUpdated, OnLogBatchEmitted,
                static () => ValueTask.CompletedTask, NullLogger.Instance), runtime, social);
        }

        // 同一玩家的异常副连接不得阻断后续共存连接。退订后的连接不会继续收到通知。
        var player = clients[1].PlayerId;
        var siblingCalls = 0;
        var broken = new WebSocketSession(player, 1) { Admitted = true };
        var sibling = new WebSocketSession(player, 1) { Admitted = true };
        registry.TrackSession(broken);
        registry.TrackSession(sibling);
        registry.SubscribePlayerUpdates(broken, new(
            static _ => throw new OperationCanceledException(), static _ => throw new InvalidOperationException(),
            static () => ValueTask.CompletedTask, NullLogger.Instance), runtime, social);
        registry.SubscribePlayerUpdates(sibling, new(
            _ => { Interlocked.Increment(ref siblingCalls); return ValueTask.CompletedTask; },
            static _ => ValueTask.CompletedTask, static () => ValueTask.CompletedTask, NullLogger.Instance), runtime, social);

        // 并发向奇数序号的玩家队列添加行动
        var tasks = new List<Task>();
        for (var i = 0; i < clientCount; i++)
        {
            var idx = i;
            var client = clients[idx];
            tasks.Add(Task.Run(async () =>
            {
                if (idx % 2 == 1)
                {
                    var requestId = Guid.NewGuid();
                    var payload = JsonSerializer.SerializeToElement(new ActionIntentRequest(requestId.ToString("D"), "cultivation.draw-qi", 3), ProtocolJson.Options);
                    await runtime.ExecuteAsync(client.PlayerId, "action.enqueue", payload, 0, requestId);
                }
            }));
        }
        await Task.WhenAll(tasks);
        Assert.True(siblingCalls > 0);
        var callsBeforeUnsubscribe = siblingCalls;
        registry.UnsubscribePlayerUpdates(broken, runtime, social);
        registry.UnsubscribePlayerUpdates(sibling, runtime, social);

        // 并发推进 5 次模拟
        for (var tick = 1; tick <= 5; tick++)
        {
            await runtime.AdvanceAllAsync(DateTimeOffset.UtcNow.AddSeconds(tick * 5));
        }

        Assert.Equal(callsBeforeUnsubscribe, siblingCalls);
        Assert.Equal(emittedSnapshots, deliveredSnapshots);
        Assert.Equal(emittedLogs, deliveredLogs);

        // 验证每个 Session 接收到的通道数据
        for (var i = 0; i < clientCount; i++)
        {
            var client = clients[i];
            var session = client.Session;
            registry.UnsubscribePlayerUpdates(session, runtime, social);
            session.Complete();

            while (session.Outbound.TryRead(out var packet))
            {
                Assert.True(WireEnvelopeCodec.TryDecode(packet, out var envelope));

                if (envelope.MessageType == WireMessageType.SnapshotDelta)
                {
                    Assert.True(WireEnvelopeCodec.TryDeserializeJson<PlayerSnapshotDeltaDto>(envelope, out var delta));
                    Assert.NotNull(delta);
                    // 核心断言：绝不允许收到非自身 PlayerId 的快照增量！
                    Assert.Equal(client.PlayerId.ToString("D"), delta!.PlayerId);
                    client.ReceivedDeltas.Add(delta);
                }
                else if (envelope.MessageType == WireMessageType.LogBatch)
                {
                    Assert.True(WireEnvelopeCodec.TryDeserializeJson<LogBatchDto>(envelope, out var logBatch));
                    Assert.NotNull(logBatch);
                    client.ReceivedLogs.Add(logBatch!);
                }
            }

            if (i % 2 == 0)
            {
                // 偶数玩家未添加行动，模拟未变更，不应收到任何增量快照
                Assert.Empty(client.ReceivedDeltas);
            }
            else
            {
                // 奇数玩家有行动进行，必须收到且仅收到自己的增量快照
                Assert.NotEmpty(client.ReceivedDeltas);
                Assert.All(client.ReceivedDeltas, d => Assert.Equal(client.PlayerId.ToString("D"), d.PlayerId));
            }
        }
    }

    /// <summary>按玩家路由到各自假仓库的多租户内存状态仓库。</summary>
    private sealed class MultiPlayerStateRepository(Dictionary<Guid, FakeStateRepository> repos) : IPlayerStateRepository
    {
        public ValueTask<PlayerStateBundle?> LoadAsync(Guid playerId, CancellationToken cancellationToken = default) =>
            repos.TryGetValue(playerId, out var repo) ? repo.LoadAsync(playerId, cancellationToken) : ValueTask.FromResult<PlayerStateBundle?>(null);

        public ValueTask EnqueueSectionsAsync(IReadOnlyCollection<SectionWrite> sections, CancellationToken cancellationToken = default) => ValueTask.CompletedTask;
        public ValueTask EnqueueSectionsAsync(IReadOnlyCollection<SectionWrite> sections, IReadOnlyCollection<CommandReceipt> receipts, CancellationToken cancellationToken = default) => ValueTask.CompletedTask;
        public ValueTask<FlushBatchResult> FlushPendingAsync(int maxRows, TimeSpan lease, CancellationToken cancellationToken = default) => ValueTask.FromResult(new FlushBatchResult(0, 0, 0, TimeSpan.Zero));
    }

    /// <summary>固定返回一份 PlayerStateBundle 的内存假仓库。</summary>
    private class FakeStateRepository(PlayerStateBundle bundle) : IPlayerStateRepository
    {
        public virtual ValueTask<PlayerStateBundle?> LoadAsync(Guid playerId, CancellationToken cancellationToken = default) => ValueTask.FromResult<PlayerStateBundle?>(bundle);
        public ValueTask EnqueueSectionsAsync(IReadOnlyCollection<SectionWrite> sections, CancellationToken cancellationToken = default) => ValueTask.CompletedTask;
        public ValueTask EnqueueSectionsAsync(IReadOnlyCollection<SectionWrite> sections, IReadOnlyCollection<CommandReceipt> receipts, CancellationToken cancellationToken = default) => ValueTask.CompletedTask;
        public ValueTask<FlushBatchResult> FlushPendingAsync(int maxRows, TimeSpan lease, CancellationToken cancellationToken = default) => ValueTask.FromResult(new FlushBatchResult(0, 0, 0, TimeSpan.Zero));
    }

    /// <summary>空资产假仓库。</summary>
    private sealed class EmptyAssetRepository : IAssetBalanceRepository
    {
        public ValueTask<IReadOnlyList<AssetBalanceRecord>> LoadBalancesAsync(Guid playerId, CancellationToken cancellationToken = default) => ValueTask.FromResult<IReadOnlyList<AssetBalanceRecord>>([]);
    }

    /// <summary>直接返回成功回执的经济事务假实现。</summary>
    private sealed class NoopEconomyRepository : IEconomyTransactionStore
    {
        public ValueTask<EconomyTransactionResult> CommitAsync(EconomyTransactionRequest request, CancellationToken cancellationToken = default) => ValueTask.FromResult(new EconomyTransactionResult(request.TransactionId, request.IdempotencyKey, true, false, DateTimeOffset.UtcNow, request.ResultPayload));
    }
}

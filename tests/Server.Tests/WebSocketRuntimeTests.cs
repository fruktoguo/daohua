using System.Net.WebSockets;
using System.Text.Json;
using Microsoft.Extensions.Logging;
using Protocol;
using Server.Clean;
using Server.Clean.Social;
using Xunit;

namespace Server.Tests;

/// <summary>
/// WebSocketEndpoint 异常处理与正常断开降级日志门禁：
/// 验证客户端断开或 socket 进入 Aborted 状态时，SendLoopAsync 与 WebSocket 异常不会向外抛出致命错误，
/// 且日志被降级为 Debug 级别，杜绝线上巡检捕获到 fail: 误报。
/// </summary>
public sealed class WebSocketRuntimeTests
{
    private sealed class TestLogger : ILogger
    {
        public List<(LogLevel Level, Exception? Exception, string Message)> Logs { get; } = new();

        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;

        public bool IsEnabled(LogLevel logLevel) => true;

        public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter)
        {
            Logs.Add((logLevel, exception, formatter(state, exception)));
        }
    }

    private sealed class FaultyWebSocket : WebSocket
    {
        private WebSocketState _state;
        private readonly Exception? _exceptionOnSend;

        public FaultyWebSocket(WebSocketState state, Exception? exceptionOnSend = null)
        {
            _state = state;
            _exceptionOnSend = exceptionOnSend;
        }

        public override WebSocketCloseStatus? CloseStatus => null;
        internal List<byte[]> Sent { get; } = [];
        public override string? CloseStatusDescription => null;
        public override WebSocketState State => _state;
        public override string? SubProtocol => null;

        public override void Abort()
        {
            _state = WebSocketState.Aborted;
        }

        public override Task CloseAsync(WebSocketCloseStatus closeStatus, string? statusDescription, CancellationToken cancellationToken)
        {
            _state = WebSocketState.Closed;
            return Task.CompletedTask;
        }

        public override Task CloseOutputAsync(WebSocketCloseStatus closeStatus, string? statusDescription, CancellationToken cancellationToken)
        {
            _state = WebSocketState.Closed;
            return Task.CompletedTask;
        }

        public override void Dispose() { }

        public override Task<WebSocketReceiveResult> ReceiveAsync(ArraySegment<byte> buffer, CancellationToken cancellationToken)
        {
            return Task.FromException<WebSocketReceiveResult>(new WebSocketException("Receive faulted"));
        }

        public override Task SendAsync(ArraySegment<byte> buffer, WebSocketMessageType messageType, bool endOfMessage, CancellationToken cancellationToken)
        {
            if (_exceptionOnSend is not null)
            {
                return Task.FromException(_exceptionOnSend);
            }
            Sent.Add(buffer.ToArray());
            return Task.CompletedTask;
        }
    }

    [Fact]
    public async Task SendLoopAsync_WhenWebSocketExceptionThrown_LogsDebugAndCompletesGracefully()
    {
        var playerId = Guid.NewGuid();
        var session = new WebSocketSession(playerId, 10);
        var logger = new TestLogger();
        var wsEx = new WebSocketException("The WebSocket is in an invalid state ('Aborted') for this operation.");
        var socket = new FaultyWebSocket(WebSocketState.Aborted, wsEx);

        Assert.True(session.TrySend(new byte[] { 1, 2, 3 }));

        // SendLoopAsync 必须优雅捕获 WebSocketException 并退出，而不是向调用方抛出未捕获异常
        await WebSocketEndpoint.SendLoopAsync(socket, session, () => { }, CancellationToken.None, logger);

        // 验证日志中记录了 Debug，且没有产生 Error/Critical
        Assert.Contains(logger.Logs, l => l.Level == LogLevel.Debug && l.Exception == wsEx);
        Assert.DoesNotContain(logger.Logs, l => l.Level >= LogLevel.Error);
    }

    [Fact]
    public async Task FragmentedInput_AllowsExactLimitAndReusesReaderForNextMessage()
    {
        var payload = new byte[4096];
        payload[0] = 0x42;
        payload[^1] = 0x2A;
        using var frames = new MemoryStream();
        // 不带掩码的服务器帧：未结束的二进制分片、空结束分片、下一条消息。
        frames.Write(new byte[] { 0x02, 126, 0x10, 0x00 });
        frames.Write(payload);
        frames.Write(new byte[] { 0x80, 0x00, 0x82, 0x01, 0x55 });
        frames.Position = 0;
        using var socket = WebSocket.CreateFromStream(frames, false, null, Timeout.InfiniteTimeSpan);
        using var reader = new PlayerWebSocketMessageReader(payload.Length);
        Assert.Equal(payload, (await reader.ReadAsync(socket, CancellationToken.None))!.Value.ToArray());
        Assert.Equal(new byte[] { 0x55 }, (await reader.ReadAsync(socket, CancellationToken.None))!.Value.ToArray());

        frames.Position = 0;
        using var socketAgain = WebSocket.CreateFromStream(frames, false, null, Timeout.InfiniteTimeSpan);
        using var smallerReader = new PlayerWebSocketMessageReader(payload.Length - 1);
        await Assert.ThrowsAsync<WebSocketException>(() => smallerReader.ReadAsync(socketAgain, CancellationToken.None).AsTask());
    }

    [Fact]
    public async Task SaturatedQueue_DoesNotEncodeDroppedFrames_AndKeepsReliableOrder()
    {
        var session = new WebSocketSession(Guid.NewGuid(), 1);
        session.CommitHelloAck();
        var first = Guid.NewGuid();
        var required = Guid.NewGuid();
        var last = Guid.NewGuid();
        Assert.True(session.TrySendJsonDroppable(WireMessageType.LogBatch, first, new { }));
        var write = session.SendJsonAsync(WireMessageType.Pong, required, new { }, CancellationToken.None);
        Assert.False(write.IsCompleted);
        // 这个负载若被投影/编码会抛异常；不应为注定丢弃的帧消耗 CPU。
        Assert.False(session.TrySendJsonDroppable(WireMessageType.LogBatch, Guid.NewGuid(), new MustNotSerialize()));
        Assert.True(session.Outbound.TryRead(out var firstPacket));
        await write.AsTask().WaitAsync(TimeSpan.FromSeconds(3));
        Assert.True(session.Outbound.TryRead(out var requiredPacket));
        Assert.True(session.TrySendJsonDroppable(WireMessageType.LogBatch, last, new { }));
        Assert.True(session.Outbound.TryRead(out var lastPacket));
        var envelopes = new[] { firstPacket, requiredPacket, lastPacket }.Select(packet => WireEnvelopeCodec.Decode(packet)).ToArray();
        Assert.Equal(new[] { first, required, last }, envelopes.Select(e => e.RequestId));
        Assert.Equal(new long[] { 1, 2, 3 }, envelopes.Select(e => e.Sequence));
    }

    private static ValueTask Acknowledge(WebSocketSession session) =>
        session.SendReliableAsync(Guid.NewGuid(), static (target, request) =>
        {
            var sequence = target.NextOutboundSequence();
            var hello = new HelloResponse("test", ProtocolConstants.CurrentVersion, "fixture", sequence);
            Assert.True(target.TrySend(WireEnvelopeCodec.EncodeJson(WireMessageType.HelloAck, request, sequence, hello)));
            target.CommitHelloAck();
        }, CancellationToken.None);

    [Fact]
    public async Task HelloAck_PrecedesEarlyPushesAndResumesQueuedLogsAndBroadcastsInOrder()
    {
        var session = new WebSocketSession(Guid.NewGuid(), 3) { Admitted = true };
        var log = new LogEventDto(1, 1, "提前到达", StreamId: "stream");
        var chatRequest = Guid.NewGuid();
        Assert.True(session.TrySendDroppableEnvelope(WireMessageType.ChatMessage, chatRequest, "{}"u8.ToArray()));
        Assert.True(session.TryPublishLogs([log]));
        Assert.True(session.TrySendDroppableEnvelope(WireMessageType.MailSummary, Guid.NewGuid(), "{}"u8.ToArray()));
        session.FlushEarlyPushes();
        Assert.False(session.Outbound.TryRead(out _));
        await Acknowledge(session);
        Assert.False(session.TrySendDroppableEnvelope(WireMessageType.CheckinSummary, Guid.NewGuid(), "{}"u8.ToArray()));
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(3));
        var finish = session.FinishHelloAsync(timeout.Token);
        Assert.False(finish.IsCompleted);
        var packets = new List<WireEnvelope>();
        for (var i = 0; i < 4; i++)
            packets.Add(WireEnvelopeCodec.Decode(await session.Outbound.ReadAsync(timeout.Token)));
        Assert.True(await finish);
        Assert.True(session.TrySendDroppableEnvelope(WireMessageType.CheckinSummary, Guid.NewGuid(), "{}"u8.ToArray()));
        packets.Add(WireEnvelopeCodec.Decode(await session.Outbound.ReadAsync(timeout.Token)));
        CommitHandshake(session);
        session.ReplayLogs(_ => [log], initial: true);
        Assert.False(session.Outbound.TryRead(out _));
        Assert.Equal([WireMessageType.HelloAck, WireMessageType.ChatMessage, WireMessageType.LogBatch,
            WireMessageType.MailSummary, WireMessageType.CheckinSummary], packets.Select(packet => packet.MessageType));
        Assert.Equal([1L, 2L, 3L, 4L, 5L], packets.Select(packet => packet.Sequence));
        Assert.Equal(chatRequest, packets[1].RequestId);
        Assert.True(WireEnvelopeCodec.TryDeserializeJson<HelloResponse>(packets[0], out var ack));
        Assert.Equal(packets[0].Sequence, ack!.ServerSequence);
        Assert.False(session.LogReplayPending);
    }

    [Fact]
    public async Task HelloAck_ReservedEarlyFrameDrainsEvenIfLaterReliableSendIsWaiting()
    {
        var session = new WebSocketSession(Guid.NewGuid(), 1);
        Assert.True(session.TryPublishLogs([new(1, 1, "先到", StreamId: "stream")]));
        await Acknowledge(session);
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(3));
        var later = session.SendJsonAsync(WireMessageType.Pong, Guid.NewGuid(), new { }, timeout.Token);
        Assert.False(later.IsCompleted);
        lock (session.OutboundSync)
        {
            Assert.True(session.Outbound.TryRead(out var ack));
            Assert.Equal(WireMessageType.HelloAck, WireEnvelopeCodec.Decode(ack).MessageType);
            session.FlushEarlyPushes();
            Assert.Equal("先到", Assert.Single(ReadLogs(session, 2)).Template);
        }
        Assert.True(await session.FinishHelloAsync(timeout.Token));
        await later;
        Assert.True(session.Outbound.TryRead(out var pong));
        Assert.Equal(3, WireEnvelopeCodec.Decode(pong).Sequence);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task HelloAck_ClosingOrCancellingWhileFullStopsDrain(bool cancel)
    {
        var session = new WebSocketSession(Guid.NewGuid(), 1);
        Assert.True(session.TrySendDroppableEnvelope(WireMessageType.ChatMessage, Guid.NewGuid(), "{}"u8.ToArray()));
        await Acknowledge(session);
        using var cancellation = new CancellationTokenSource();
        var finish = session.FinishHelloAsync(cancellation.Token).AsTask();
        Assert.False(finish.IsCompleted);
        if (cancel)
        {
            cancellation.Cancel();
            await Assert.ThrowsAnyAsync<OperationCanceledException>(() => finish.WaitAsync(TimeSpan.FromSeconds(3)));
            session.Complete();
        }
        else
        {
            session.RequestClose(1008, "会话已过期");
            Assert.False(await finish.WaitAsync(TimeSpan.FromSeconds(3)));
        }
        Assert.True(session.Outbound.TryRead(out var ack));
        Assert.Equal(WireMessageType.HelloAck, WireEnvelopeCodec.Decode(ack).MessageType);
        Assert.False(session.Outbound.TryRead(out _));
    }

    [Fact]
    public async Task HelloRejected_DiscardsBoundedEarlyMessagesButStillDeliversCloseNotice()
    {
        var session = new WebSocketSession(Guid.NewGuid(), 1) { Admitted = true };
        Assert.True(session.TryPublishLogs([new(1, 1, "私有战报", StreamId: "stream")]));
        Assert.False(session.TrySendDroppableEnvelope(WireMessageType.ChatMessage, Guid.NewGuid(), "{}"u8.ToArray()));
        Assert.False(session.Outbound.TryRead(out _));
        var error = WireEnvelopeCodec.EncodeJson(WireMessageType.Error, Guid.NewGuid(), session.NextOutboundSequence(),
            new ErrorDto("UNAUTHORIZED", "会话已过期"));
        session.RequestClose(1008, "会话已过期", error);
        await Acknowledge(session);
        session.FlushEarlyPushes();
        Assert.False(await session.FinishHelloAsync(CancellationToken.None));
        Assert.True(session.Outbound.TryRead(out var notice));
        Assert.Equal(error, notice);
        Assert.False(session.Outbound.TryRead(out _));
        Assert.False(session.TrySendDroppableEnvelope(WireMessageType.ForumSummary, Guid.NewGuid(), "{}"u8.ToArray()));
    }

    [Fact]
    public async Task HelloAck_ConcurrentBroadcastsNeverOvertakeTheAcknowledgement()
    {
        var session = new WebSocketSession(Guid.NewGuid(), 128) { Admitted = true };
        var requests = Enumerable.Range(0, 100).Select(_ => Guid.NewGuid()).ToArray();
        using var start = new ManualResetEventSlim();
        var pushes = Task.Run(() =>
        {
            start.Wait();
            Parallel.ForEach(requests, id =>
                Assert.True(session.TrySendDroppableEnvelope(WireMessageType.ChatMessage, id, "{}"u8.ToArray())));
        });
        start.Set();
        await Acknowledge(session);
        await pushes;
        Assert.True(session.Outbound.TryRead(out var first));
        Assert.Equal(WireMessageType.HelloAck, WireEnvelopeCodec.Decode(first).MessageType);
        var seen = new HashSet<Guid>();
        while (session.Outbound.TryRead(out var frame))
        {
            var message = WireEnvelopeCodec.Decode(frame);
            Assert.True(seen.Add(message.RequestId));
            Assert.Equal(seen.Count + 1, message.Sequence);
        }
        Assert.True(seen.SetEquals(requests));
    }

    private static void CommitHandshake(WebSocketSession session)
    {
        session.CommitHelloAck();
        var id = session.PlayerId.ToString("D");
        session.CommitFullSnapshot(new(id, "道友", DateTimeOffset.UnixEpoch, 1,
            new(id, 1, 1, DateTimeOffset.UnixEpoch, "fingerprint", "checksum", DateTimeOffset.UnixEpoch),
            [], [], new("", 0, 0, false, 0, 0, 0, 0)));
    }

    private static IReadOnlyList<LogEventDto> ReadLogs(WebSocketSession session, long expectedSequence)
    {
        Assert.True(session.Outbound.TryRead(out var packet));
        var envelope = WireEnvelopeCodec.Decode(packet);
        Assert.Equal(WireMessageType.LogBatch, envelope.MessageType);
        Assert.Equal(expectedSequence, envelope.Sequence);
        Assert.True(WireEnvelopeCodec.TryDeserializeJson<LogBatchDto>(envelope, out var batch));
        return batch!.Events;
    }

    [Fact]
    public void HandshakeLogReplay_SkipsDeliveredRowsAndLateCallbacksButPreservesGapsAndOtherStreams()
    {
        var session = new WebSocketSession(Guid.NewGuid(), 8);
        session.CommitHelloAck();
        var rows = Enumerable.Range(1, 400).Select(i => new LogEventDto(i, i, $"事件{i}", 1,
            i % 2 == 0 ? LogChannels.System : LogChannels.Combat, "first")).ToArray();
        Assert.True(session.TryPublishLogs(rows));
        Assert.Equal(rows, ReadLogs(session, 1));
        CommitHandshake(session);
        session.ReplayLogs(_ => rows, initial: true);
        Assert.False(session.Outbound.TryRead(out _));
        Assert.True(session.TryPublishLogs([rows[1], rows[200]]));
        Assert.False(session.Outbound.TryRead(out _));
        var end = new LogEventDto(404, 404, "后到", 1, LogChannels.Combat, "first");
        var gap = end with { Sequence = 402, Count = 2 };
        var other = end with { Sequence = 1, StreamId = "second" };
        Assert.True(session.TryPublishLogs([end, rows[8], other]));
        Assert.Equal(new[] { end, other }, ReadLogs(session, 2));
        Assert.True(session.TryPublishLogs([gap, rows[12]]));
        Assert.Equal(gap, Assert.Single(ReadLogs(session, 3)));
        var partial = end with { Count = 4 };
        Assert.True(session.TryPublishLogs([partial]));
        Assert.Equal(partial, Assert.Single(ReadLogs(session, 4)));
        Assert.True(session.TryPublishLogs([partial, end, other, gap]));
        Assert.False(session.Outbound.TryRead(out _));

        var reconnected = new WebSocketSession(session.PlayerId, 1);
        CommitHandshake(reconnected);
        reconnected.ReplayLogs(_ => rows, initial: true);
        Assert.Equal(rows, ReadLogs(reconnected, 1));
        Assert.True(reconnected.TryPublishLogs(rows));
        Assert.False(reconnected.Outbound.TryRead(out _));
    }

    [Fact]
    public void LogReplay_WhenQueueIsFull_ResumesFromCurrentBufferWithoutAdvancingOnDrop()
    {
        var session = new WebSocketSession(Guid.NewGuid(), 1);
        session.CommitHelloAck();
        var buffer = new PlayerLogBuffer(2);
        var first = new LogEventDto(1, 1, "折叠", StreamId: buffer.StreamId);
        var second = first with { Sequence = 2 };
        var combat = first with { Sequence = 3, Template = "战报", Channel = LogChannels.Combat };
        buffer.Append(first);
        Assert.True(session.TryPublishLogs([first]));
        buffer.Append(second);
        Assert.False(session.TryPublishLogs([second]));
        Assert.True(session.LogReplayPending);
        Assert.Equal(first, Assert.Single(ReadLogs(session, 1)));
        session.ReplayLogs(_ => throw new InvalidOperationException("握手前不能回放"));
        CommitHandshake(session);
        Assert.True(session.TrySend([0]));
        session.ReplayLogs(_ => buffer.SnapshotRecent(), initial: true);
        buffer.Append(combat);
        Assert.False(session.TryPublishLogs([combat]));
        Assert.True(session.Outbound.TryRead(out _));
        session.ReplayLogs(_ => buffer.SnapshotRecent());
        Assert.False(session.LogReplayPending);
        Assert.Equal(new[] { second with { Count = 2 }, combat }, ReadLogs(session, 2));
        Assert.True(session.TryPublishLogs([second, combat]));
        Assert.False(session.Outbound.TryRead(out _));
    }

    [Fact]
    public void LogReplay_LimitsRangesWithoutTreatingEvictedSequencesAsDelivered()
    {
        var window = new DeliveredLogRanges();
        var rows = Enumerable.Range(1, 2 * PlayerLogBuffer.DefaultChannelCapacity + 1)
            .Select(i => new LogEventDto(i * 2, i, "空洞", StreamId: "one")).ToArray();
        window.Commit(rows);
        Assert.Equal(rows[0], Assert.Single(window.Unseen(rows)));
        Assert.Empty(window.Unseen([rows[^1]]));
    }

    [Fact]
    public async Task SendLoop_DrainedQueueReplaysPendingLogsWithoutWaitingForAnotherEvent()
    {
        var session = new WebSocketSession(Guid.NewGuid(), 1);
        var socket = new FaultyWebSocket(WebSocketState.Open);
        CommitHandshake(session);
        var row = new LogEventDto(1, 1, "静止时最后一条", StreamId: "stream");
        Assert.True(session.TrySend([0]));
        Assert.False(session.TryPublishLogs([row]));
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(3));
        await WebSocketEndpoint.SendLoopAsync(socket, session, () =>
        {
            session.ReplayLogs(_ => [row]);
            session.Complete();
        }, timeout.Token, new TestLogger());
        Assert.Equal(2, socket.Sent.Count);
        Assert.True(WireEnvelopeCodec.TryDeserializeJson<LogBatchDto>(
            WireEnvelopeCodec.Decode(socket.Sent[1]), out var batch));
        Assert.Equal(row, Assert.Single(batch!.Events));
        Assert.False(session.LogReplayPending);
    }

    [Fact]
    public async Task PresenceDelta_UsesLastSocialSequenceAndOnlyCarriesChangedRanges()
    {
        var session = new WebSocketSession(Guid.NewGuid(), 4);
        var nearby = Enumerable.Range(0, 500).Select(i =>
            new NearbyPlayerDto(Guid.NewGuid().ToString("D"), $"道友{i}")).ToArray();
        var friend = new FriendDto(nearby[0].PlayerId, "道友0", true);
        var member = new PartyMemberDto(friend.PlayerId, friend.DisplayName, true, 100, true);
        var party = new PartyDto("party", friend.PlayerId, "同行", "combat", "node", 0, false, false, [member], 2);
        var initial = new SocialRuntime.SocialView(new(null, [friend], [], [], party, null, nearby),
            new Dictionary<Guid, DateTimeOffset?>(), new Dictionary<Guid, DateTimeOffset?>());
        await session.SendSocialViewAsync(Guid.NewGuid(), initial, CancellationToken.None);
        Assert.True(session.Outbound.TryRead(out var full));
        var first = WireEnvelopeCodec.Decode(full);
        Assert.Equal(WireMessageType.SocialState, first.MessageType);
        var shared = nearby.ToArray();
        Assert.True(session.TryPublishSocialView(initial with
        {
            State = initial.State with { NearbyPlayers = shared }
        }, new SocialPresenceDeltaMapper()));
        Assert.False(session.Outbound.TryRead(out _));
        Assert.Same(shared, session.LastSocialView!.State.NearbyPlayers);

        await session.SendJsonAsync(WireMessageType.Pong, Guid.NewGuid(), new { }, CancellationToken.None);
        Assert.True(session.Outbound.TryRead(out _));
        var newcomer = new NearbyPlayerDto(Guid.NewGuid().ToString("D"), "新道友");
        var changed = initial with
        {
            State = initial.State with
            {
                NearbyPlayers = [.. nearby[..250], newcomer, .. nearby[250..]],
                Friends = [friend with { Online = false }],
                Party = party with { Members = [member with { Avatar = "other" }] }
            }
        };
        Assert.True(session.TryPublishSocialView(changed, new SocialPresenceDeltaMapper()));
        Assert.True(session.Outbound.TryRead(out var packet));
        Assert.True(packet.Length < full.Length / 50);
        var envelope = WireEnvelopeCodec.Decode(packet);
        Assert.Equal(WireMessageType.SocialPresenceDelta, envelope.MessageType);
        Assert.True(WireEnvelopeCodec.TryDeserializeJson<SocialPresenceDeltaDto>(envelope, out var delta));
        Assert.Equal(first.Sequence, delta!.BaseSequence);
        var arrival = Assert.Single(delta.NearbyPlayers!);
        Assert.Equal(250, arrival.Start);
        Assert.Equal(0, arrival.RemoveCount);
        Assert.Equal(newcomer, Assert.Single(arrival.Items));
        Assert.False(Assert.Single(Assert.Single(delta.Friends!).Items).Online);
        Assert.Equal("other", Assert.Single(Assert.Single(delta.PartyMembers!).Items).Avatar);

        Assert.True(session.TryPublishSocialView(changed with { State = changed.State with { NearbyPlayers = nearby } },
            new SocialPresenceDeltaMapper()));
        Assert.True(session.Outbound.TryRead(out var departed));
        Assert.True(WireEnvelopeCodec.TryDeserializeJson<SocialPresenceDeltaDto>(WireEnvelopeCodec.Decode(departed), out var removed));
        Assert.Equal(envelope.Sequence, removed!.BaseSequence);
        var departure = Assert.Single(removed.NearbyPlayers!);
        Assert.Equal(250, departure.Start);
        Assert.Equal(1, departure.RemoveCount);
        Assert.Empty(departure.Items);
        Assert.Null(removed.Friends);
        Assert.Null(removed.PartyMembers);

        var ends = nearby.ToArray();
        ends[0] = ends[0] with { Avatar = "left" };
        ends[^1] = ends[^1] with { Avatar = "right" };
        Assert.True(session.TryPublishSocialView(changed with { State = changed.State with { NearbyPlayers = ends } },
            new SocialPresenceDeltaMapper()));
        Assert.True(session.Outbound.TryRead(out var both));
        Assert.True(both.Length < full.Length / 50);
        Assert.True(WireEnvelopeCodec.TryDeserializeJson<SocialPresenceDeltaDto>(WireEnvelopeCodec.Decode(both), out var two));
        Assert.Equal([0, 499], two!.NearbyPlayers!.Select(range => range.Start));
        Assert.Equal(ends, Apply(nearby, two.NearbyPlayers!));
    }

    [Fact]
    public void PresenceBatch_ReusesOnlyIdenticalNearbyPairsAndKeepsEachEnvelopeIndependent()
    {
        var batch = new SocialPresenceDeltaMapper();
        var oldRows = new[] { new NearbyPlayerDto("a", "甲"), new NearbyPlayerDto("b", "乙") };
        var newRows = new[] { oldRows[0], new NearbyPlayerDto("c", "丙") };
        var oldView = new SocialStateDto(null, [], [], [], null, null, oldRows);
        var current = oldView with { NearbyPlayers = newRows };
        var first = batch.Build(1, oldView, current)!.Value;
        Assert.Null(first.SharedNearby);
        var shared = batch.Build(2, oldView, current)!.Value;
        Assert.NotNull(shared.SharedNearby);
        Assert.False(shared.SharedNearby.IsValueCreated);
        Assert.Same(first.Delta.NearbyPlayers, shared.Delta.NearbyPlayers);

        Parallel.For(0, 500, i =>
        {
            var id = Guid.NewGuid().ToString("D");
            var self = new PartyMemberDto(id, $"队员{i}", true, 100, true);
            var party = new PartyDto("party", id, "同行", "combat", "node", 0, false, false, [self], 2);
            var personal = oldView with { Friends = [new FriendDto(id, $"好友{i}", false)], Party = party };
            var updated = current with
            {
                Friends = [personal.Friends[0] with { Online = true }],
                Party = party with { Members = [self with { Avatar = $"avatar{i}" }] }
            };
            var projection = batch.Build(10 + i, personal, updated)!.Value;
            Assert.Same(shared.SharedNearby, projection.SharedNearby);
            var request = Guid.NewGuid();
            var frame = projection.Encode(request, 1000 + i);
            var independent = new SocialPresenceDeltaMapper().Build(10 + i, personal, updated)!.Value;
            Assert.Equal(WireEnvelopeCodec.EncodeJson(WireMessageType.SocialPresenceDelta, request,
                1000 + i, independent.Delta), frame);
        });
        Assert.True(shared.SharedNearby.IsValueCreated);
    }

    [Fact]
    public void PresenceBatch_IndependentBaselinesAndMovingNodesCannotReuseAnUnrelatedPatch()
    {
        var batch = new SocialPresenceDeltaMapper();
        var row = new NearbyPlayerDto("a", "甲");
        var oldView = new SocialStateDto(null, [], [], [], null, null, [row]);
        var current = oldView with { NearbyPlayers = [row, new NearbyPlayerDto("b", "乙")] };
        var first = batch.Build(1, oldView, current)!.Value;
        var waiting = batch.Build(2, oldView, current)!.Value;
        var moved = batch.Build(3, oldView, current with { NearbyPlayers = [] })!.Value;
        Assert.Null(moved.SharedNearby);
        Assert.Empty(Apply(oldView.NearbyPlayers, moved.Delta.NearbyPlayers!));
        Parallel.For(0, 500, i =>
        {
            var prior = oldView with { NearbyPlayers = [new NearbyPlayerDto($"private{i}", "独立基线"), row] };
            var projection = batch.Build(i + 10, prior, current)!.Value;
            Assert.Null(projection.SharedNearby);
            Assert.NotSame(first.Delta.NearbyPlayers, projection.Delta.NearbyPlayers);
            Assert.Equal(current.NearbyPlayers, Apply(prior.NearbyPlayers, projection.Delta.NearbyPlayers!));
        });
        // 模拟入队前被并发收件人换掉槽内基线，原投影仍须使用原来的区间。
        Assert.False(waiting.SharedNearby!.IsValueCreated);
        var request = Guid.NewGuid();
        Assert.Equal(WireEnvelopeCodec.EncodeJson(WireMessageType.SocialPresenceDelta, request, 12,
            first.Delta with { BaseSequence = 2 }), waiting.Encode(request, 12));
    }

    [Fact]
    public void PresenceRanges_ReconstructMultipleInsertionsMovesAndRemovalsInServerOrder()
    {
        var random = new Random(674);
        var all = Enumerable.Range(0, 30).Select(i => new NearbyPlayerDto(i.ToString(), $"同道{i}")).ToArray();
        var previous = new SocialStateDto(null, [], [], [], null, null, all);
        for (var step = 0; step < 100; step++)
        {
            var next = previous with
            {
                NearbyPlayers = all.OrderBy(_ => random.Next()).Take(random.Next(all.Length + 1)).ToArray()
            };
            var changes = new SocialPresenceDeltaMapper().Build(step + 1, previous, next);
            Assert.Equal(next.NearbyPlayers, Apply(previous.NearbyPlayers, changes?.Delta.NearbyPlayers ?? []));
            previous = next;
        }
    }

    private static IReadOnlyList<NearbyPlayerDto> Apply(IReadOnlyList<NearbyPlayerDto> rows,
        IReadOnlyList<SocialListPatchDto<NearbyPlayerDto>> changes)
    {
        var result = rows.ToList();
        foreach (var patch in changes.Reverse())
        {
            result.RemoveRange(patch.Start, patch.RemoveCount);
            result.InsertRange(patch.Start, patch.Items);
        }
        return result;
    }

    [Fact]
    public async Task SocialCongestion_CoalescesUntilDrainAndNeverOverwritesNewerReceipt()
    {
        var session = new WebSocketSession(Guid.NewGuid(), 1);
        var original = new SocialRuntime.SocialView(new(null, [], [], [], null, null, []),
            new Dictionary<Guid, DateTimeOffset?>(), new Dictionary<Guid, DateTimeOffset?>());
        await session.SendSocialViewAsync(Guid.NewGuid(), original, CancellationToken.None);
        var pending = original with { State = original.State with { NearbyPlayers = [new("peer", "同城")] } };
        Assert.False(session.TryPublishSocialView(pending, new SocialPresenceDeltaMapper()));
        Assert.Same(pending, session.SocialProjectionSource);
        var latest = pending with { State = pending.State with { Friends = [new("friend", "道友", false)] } };
        Assert.False(session.TryPublishSocialView(latest));
        Assert.Same(original, session.LastSocialView);
        Assert.True(session.Outbound.TryRead(out _));
        session.FlushPendingSocialView();
        Assert.True(session.Outbound.TryRead(out var recovery));
        Assert.Equal(WireMessageType.SocialState, WireEnvelopeCodec.Decode(recovery).MessageType);
        Assert.Same(latest, session.LastSocialView);
        Assert.True(session.TrySend([1]));
        Assert.False(session.TryPublishSocialView(pending));
        Assert.True(session.Outbound.TryRead(out _));
        var request = Guid.NewGuid();
        await session.SendSocialViewAsync(request, original, CancellationToken.None);
        Assert.True(session.Outbound.TryRead(out var receipt));
        Assert.Equal(request, WireEnvelopeCodec.Decode(receipt).RequestId);
        session.FlushPendingSocialView();
        Assert.False(session.Outbound.TryRead(out _));
        Assert.Same(original, session.LastSocialView);
    }

    [Fact]
    public async Task SocialBaselineAndInitialReplacementAdvanceOnlyAfterEnqueue()
    {
        var session = new WebSocketSession(Guid.NewGuid(), 1);
        var baseline = new SocialRuntime.SocialView(new(null, [], [], [], null, null, []),
            new Dictionary<Guid, DateTimeOffset?>(), new Dictionary<Guid, DateTimeOffset?>());
        await session.SendSocialViewAsync(Guid.NewGuid(), baseline, CancellationToken.None);
        Assert.False(session.TryPublishSocialView(baseline with { State = baseline.State with { Friends = [new("peer", "道友", true)] } }));
        Assert.Same(baseline, session.LastSocialView);
        Assert.True(session.Outbound.TryRead(out _));

        var explicitHistory = new ChatHistoryDto(ChatChannels.World, "", null, []);
        var request = Guid.NewGuid();
        await session.SendChatHistoryAsync(request, explicitHistory, CancellationToken.None);
        Assert.True(session.Outbound.TryRead(out var history));
        Assert.Equal(request, WireEnvelopeCodec.Decode(history).RequestId);
        await session.SendInitialViewAsync(WebSocketSession.InitialViewKind.WorldHistory, WireMessageType.ChatHistory,
            explicitHistory, CancellationToken.None);
        Assert.False(session.Outbound.TryRead(out _));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ChatSendSuccess_EchoesOriginalRequestOnceAndDoesNotBlockPeerBroadcast(bool senderQueueFull)
    {
        var sender = new WebSocketSession(Guid.NewGuid(), 1);
        var peer = new WebSocketSession(Guid.NewGuid(), 1);
        sender.CommitHelloAck();
        peer.CommitHelloAck();
        var sessions = new SessionRegistry();
        Assert.True(sessions.TryAdd(sender));
        Assert.True(sessions.TryAdd(peer));
        var requestId = Guid.NewGuid();
        var message = new ChatMessageDto(Guid.NewGuid().ToString("D"), ChatChannels.World, "", sender.PlayerId.ToString("D"),
            "发言者", "回复", 100, Quote: new(Guid.NewGuid().ToString("D"), "原作者", "原文"));
        if (senderQueueFull)
            Assert.True(sender.TrySendJsonDroppable(WireMessageType.LogBatch, Guid.NewGuid(), new { }));

        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(3));
        var completion = WebSocketEndpoint.CompleteChatSendAsync(sender, sessions, requestId,
            new(ChatSendStatus.Ok, message, [sender.PlayerId, peer.PlayerId]), timeout.Token);
        Assert.True(peer.Outbound.TryRead(out var broadcastPacket));
        var broadcast = WireEnvelopeCodec.Decode(broadcastPacket);
        Assert.Equal(WireMessageType.ChatMessage, broadcast.MessageType);
        Assert.NotEqual(requestId, broadcast.RequestId);
        Assert.True(WireEnvelopeCodec.TryDeserializeJson<ChatMessageDto>(broadcast, out var broadcastMessage));
        Assert.Equal(message, broadcastMessage);

        if (senderQueueFull)
        {
            Assert.False(completion.IsCompleted);
            Assert.True(sender.Outbound.TryRead(out var queuedPacket));
            Assert.Equal(WireMessageType.LogBatch, WireEnvelopeCodec.Decode(queuedPacket).MessageType);
        }
        else
        {
            // 空队列若先收到一份给自己的广播，可靠回显会等待，且编号错误。
            Assert.True(completion.IsCompletedSuccessfully);
        }
        await completion;
        Assert.True(sender.Outbound.TryRead(out var echoPacket));
        var echo = WireEnvelopeCodec.Decode(echoPacket);
        Assert.Equal(WireMessageType.ChatMessage, echo.MessageType);
        Assert.Equal(requestId, echo.RequestId);
        Assert.True(WireEnvelopeCodec.TryDeserializeJson<ChatMessageDto>(echo, out var echoMessage));
        Assert.Equal(message, echoMessage);
        Assert.False(sender.Outbound.TryRead(out _));
        Assert.False(peer.Outbound.TryRead(out _));
    }

    private sealed class MustNotSerialize
    {
        public int Value => throw new InvalidOperationException();
    }

    [Fact]
    public async Task SendLoopAsync_WhenOperationCanceled_ExitsWithoutError()
    {
        var playerId = Guid.NewGuid();
        var session = new WebSocketSession(playerId, 10);
        var logger = new TestLogger();
        var socket = new FaultyWebSocket(WebSocketState.Open);
        using var cts = new CancellationTokenSource();
        cts.Cancel();

        await WebSocketEndpoint.SendLoopAsync(socket, session, () => { }, cts.Token, logger);

        Assert.DoesNotContain(logger.Logs, l => l.Level >= LogLevel.Error);
    }

    /// <summary>ActionIntentResponse 拒绝应答不得伪造 accepted=true/status=queued；PartyLobbyEntryDto 正确序列化 openSlots。</summary>
    [Fact]
    public void ProtocolContracts_ActionIntentResponseAndPartyLobbyEntry_SerializeRejectionAndOpenSlots()
    {
        var queued = new ActionIntentResponse("req-1", "act-1", "cultivation.draw-qi", DateTimeOffset.UnixEpoch, 5);
        var queuedJson = JsonSerializer.Serialize(queued, ProtocolJson.Options);
        using (var queuedDoc = JsonDocument.Parse(queuedJson))
        {
            Assert.True(queuedDoc.RootElement.GetProperty("accepted").GetBoolean());
            Assert.Equal("queued", queuedDoc.RootElement.GetProperty("status").GetString());
        }

        var rejected = new ActionIntentResponse(
            "req-2", string.Empty, "secret_art.liquefy", DateTimeOffset.UnixEpoch, 0,
            Accepted: false, Status: "rejected", Message: "目标物品无效");
        var rejectedJson = JsonSerializer.Serialize(rejected, ProtocolJson.Options);
        using (var rejectedDoc = JsonDocument.Parse(rejectedJson))
        {
            Assert.False(rejectedDoc.RootElement.GetProperty("accepted").GetBoolean());
            Assert.Equal("rejected", rejectedDoc.RootElement.GetProperty("status").GetString());
            Assert.Equal("目标物品无效", rejectedDoc.RootElement.GetProperty("message").GetString());
        }

        var lobbyEntry = new PartyLobbyEntryDto(
            Guid.NewGuid().ToString("D"),
            "青云小队",
            "combat",
            "node.cloud-creek",
            Guid.NewGuid().ToString("D"),
            "队长",
            100,
            1_700_000_000_000L,
            [],
            OpenSlots: 2);
        var lobbyJson = JsonSerializer.Serialize(lobbyEntry, ProtocolJson.Options);
        using var lobbyDoc = JsonDocument.Parse(lobbyJson);
        Assert.Equal(2, lobbyDoc.RootElement.GetProperty("openSlots").GetInt32());
    }

    [Fact]
    public void PlayerSessionSnapshots_IsolateConcurrentReplacementAndSecondaryTeardown()
    {
        var registry = new SessionRegistry();
        var playerId = Guid.NewGuid();
        var original = new WebSocketSession(playerId, 1);
        var secondary = new WebSocketSession(playerId, 1);
        var unrelated = new WebSocketSession(Guid.NewGuid(), 1);
        Assert.True(registry.TryAdd(original));
        Assert.True(registry.TryAdd(unrelated));
        registry.TrackSession(secondary);
        var before = registry.SnapshotSessions(playerId);

        Parallel.For(0, 32, _ =>
        {
            var incoming = new WebSocketSession(playerId, 1);
            registry.AddOrKick(incoming, out var replaced);
            Assert.NotNull(replaced);
            Assert.False(registry.Remove(playerId, replaced));
        });

        Assert.Contains(original, before);
        Assert.Equal(2, before.Count);
        Assert.True(registry.TryGet(playerId, out var active));
        var after = registry.FindByPlayer(playerId);
        Assert.Equal(2, after.Count);
        Assert.Contains(secondary, after);
        Assert.Contains(active, after);
        registry.UntrackSession(secondary);
        Assert.Same(active, Assert.Single(registry.SnapshotSessions(playerId)));
        Assert.True(registry.Remove(playerId, active));
        Assert.Empty(registry.SnapshotSessions(playerId));
        Assert.Same(unrelated, Assert.Single(registry.SnapshotSessions()));
    }

    [Fact]
    public void CoexistingSessions_CloseByPlayerClosesAllTabs_AndMailSummaryPushesToAllTabs()
    {
        var sessions = new SessionRegistry();
        var admission = new Server.Clean.Admission.OpenHelloAdmissionHook(sessions);
        var policy = new Server.Clean.AccountAbuse.AccountRiskPolicy(Enabled: false);
        var playerId = Guid.NewGuid();
        var tab1 = new WebSocketSession(playerId, 1);
        var tab2 = new WebSocketSession(playerId, 1);

        Assert.True(admission.Admit(tab1, "dev-1", null, policy).Accepted);
        Assert.True(admission.Admit(tab2, "dev-2", null, policy).Accepted);

        var trackedForPlayer = sessions.SnapshotSessions(playerId);
        Assert.Equal(2, trackedForPlayer.Count);
        Assert.Equal(2, sessions.SnapshotSessions().Count);

        var mail = new MailRuntime(null!, Domain.GameData.GameDataCatalog.LoadEmbedded(), sessions);
        mail.PushSummaryToSession(playerId, new MailSummaryDto(3, 1));
        Assert.False(tab1.Outbound.TryRead(out _));
        Assert.False(tab2.Outbound.TryRead(out _));
        tab1.CommitHelloAck();
        Assert.False(tab2.Outbound.TryRead(out _));
        tab2.CommitHelloAck();
        Assert.True(tab1.Outbound.TryRead(out var frame1));
        Assert.True(tab2.Outbound.TryRead(out var frame2));
        Assert.Equal(WireMessageType.MailSummary, WireEnvelopeCodec.Decode(frame1).MessageType);
        Assert.Equal(WireMessageType.MailSummary, WireEnvelopeCodec.Decode(frame2).MessageType);

        var closed = sessions.CloseByPlayer(playerId, 4001, "ops kick");
        Assert.Equal(2, closed);
        Assert.NotNull(tab1.CloseHint);
        Assert.NotNull(tab2.CloseHint);
    }

    [Fact]
    public void MailReplyHint_DoesNotSilenceAmbiguousUnknownOrOtherPlayersConnections()
    {
        var sessions = new SessionRegistry();
        var admission = new Server.Clean.Admission.OpenHelloAdmissionHook(sessions);
        var policy = new Server.Clean.AccountAbuse.AccountRiskPolicy(Enabled: false);
        var player = Guid.NewGuid();
        var duplicate = Guid.NewGuid();
        var another = Guid.NewGuid();
        var first = new WebSocketSession(player, 4);
        var second = new WebSocketSession(player, 4);
        var other = new WebSocketSession(Guid.NewGuid(), 4);
        Assert.True(admission.Admit(first, "first", null, policy).Accepted);
        Assert.True(admission.Admit(second, "second", null, policy).Accepted);
        Assert.True(admission.Admit(other, "other", null, policy).Accepted);
        first.CommitHelloAck(duplicate);
        second.CommitHelloAck(duplicate);
        other.CommitHelloAck(another);
        var mail = new MailRuntime(null!, Domain.GameData.GameDataCatalog.LoadEmbedded(), sessions);
        foreach (var hint in new[] { duplicate, another, Guid.NewGuid(), Guid.Empty })
        {
            mail.PushSummaryToSession(player, new MailSummaryDto(1, 2), hint);
            Assert.True(first.Outbound.TryRead(out _));
            Assert.True(second.Outbound.TryRead(out _));
            Assert.False(other.Outbound.TryRead(out _));
        }
    }

    [Fact]
    public void MailRuntime_ValidateContent_SanitizesTextAndRejectsFractionalOrMergedOverflowQuantities()
    {
        var catalog = Domain.GameData.GameDataCatalog.LoadEmbedded();
        var mail = new MailRuntime(null!, catalog);
        var validItemId = "item.jian-talisman";

        var valid = mail.ValidateContent(
            "宗门\0嘉奖\uD83D",
            "正文第一行\r\n第二行\0\uDE00",
            "天机\0阁",
            [new MailAttachmentDto(validItemId, 100), new MailAttachmentDto(validItemId, 250)],
            rawExpireDays: 7,
            neverExpire: false,
            out _);
        Assert.Equal("宗门嘉奖", valid.Title);
        Assert.Equal("正文第一行\n第二行", valid.Body);
        Assert.Equal("天机阁", valid.SenderName);
        Assert.Equal(350d, Assert.Single(valid.Attachments).Quantity);

        // 小数附件数量必须拒绝
        Assert.Throws<MailOperationException>(() =>
            mail.ValidateContent("标题", "正文", null, [new MailAttachmentDto(validItemId, 1.5)], 7, false, out _));

        // 同名物品分多行累加突破 1_000_000_000 上限必须拒绝
        Assert.Throws<MailOperationException>(() =>
            mail.ValidateContent("标题", "正文", null,
                [new MailAttachmentDto(validItemId, 600_000_000), new MailAttachmentDto(validItemId, 500_000_000)],
                7, false, out _));
    }

    [Fact]
    public async Task BackupArchiveWorker_FailedCount_IncrementsConsecutivelyAndSaturatesWithoutOverflow()
    {
        var tempDir = Path.Combine(Path.GetTempPath(), $"daohua-backup-test-{Guid.NewGuid():N}");
        try
        {
            var state = new DaoHua.ComputeNode.BackupArchiveState { Enabled = true, LocalDirectory = tempDir };
            var options = new DaoHua.ComputeNode.BackupArchiveOptions(tempDir, "https://backup.invalid", "tok");
            using var http = new HttpClient(new AlwaysFailHttpHandler());
            using var worker = new DaoHua.ComputeNode.BackupArchiveWorker(
                options, state, Microsoft.Extensions.Logging.Abstractions.NullLogger<DaoHua.ComputeNode.BackupArchiveWorker>.Instance, http);

            await Assert.ThrowsAsync<HttpRequestException>(() => worker.SyncOnceAsync(CancellationToken.None));
            Assert.Equal(1, state.FailedCount);
            await Assert.ThrowsAsync<HttpRequestException>(() => worker.SyncOnceAsync(CancellationToken.None));
            Assert.Equal(2, state.FailedCount);

            typeof(DaoHua.ComputeNode.BackupArchiveState)
                .GetProperty(nameof(DaoHua.ComputeNode.BackupArchiveState.FailedCount))!
                .SetValue(state, int.MaxValue);
            await Assert.ThrowsAsync<HttpRequestException>(() => worker.SyncOnceAsync(CancellationToken.None));
            Assert.Equal(int.MaxValue, state.FailedCount);
        }
        finally
        {
            if (Directory.Exists(tempDir)) Directory.Delete(tempDir, recursive: true);
        }
    }

    private sealed class AlwaysFailHttpHandler : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
            => Task.FromException<HttpResponseMessage>(new HttpRequestException("upstream 502", null, System.Net.HttpStatusCode.BadGateway));
    }

    [Fact]
    public void TruncateCloseReasonUtf8_PreservesRuneBoundariesWithin123Bytes()
    {
        Assert.Equal(string.Empty, WebSocketEndpoint.TruncateCloseReasonUtf8(null));
        Assert.Equal("正常短原因", WebSocketEndpoint.TruncateCloseReasonUtf8("正常短原因"));

        // 42 个中文字符 = 126 UTF-8 字节，截断后应恰好保留 41 个完整汉字（123 字节）。
        var longChinese = new string('道', 42);
        var truncatedChinese = WebSocketEndpoint.TruncateCloseReasonUtf8(longChinese);
        Assert.Equal(41, truncatedChinese.Length);
        Assert.Equal(123, System.Text.Encoding.UTF8.GetByteCount(truncatedChinese));

        // 121 字节前缀 + 4 字节补充平面字符（剑 Emoji），不得切出半截代理对。
        var prefix121 = new string('a', 121);
        var withAstral = prefix121 + "\U0001F5E1";
        var truncatedAstral = WebSocketEndpoint.TruncateCloseReasonUtf8(withAstral);
        Assert.Equal(121, System.Text.Encoding.UTF8.GetByteCount(truncatedAstral));
        Assert.Equal(prefix121, truncatedAstral);
    }
}

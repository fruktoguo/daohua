using System.Net.WebSockets;
using System.Reflection;
using System.Text;
using System.Threading.Channels;
using DaoHua.ComputeNode;
using Domain.GameData;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Server.Clean;
using Xunit;
using ServerLinkContract = Server.Clean.ComputeLinkContract;

namespace Server.Tests;

public sealed class ComputeLinkTransportTests
{
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ExactLimitTextWithEmptyFinalFragmentIsDecodedAcrossBufferGrowth(bool serverSide)
    {
        const int limit = 32 * 1024;
        var prefix = Encoding.UTF8.GetBytes("{\"type\":\"draining\",\"reason\":\"完成\"}");
        var payload = new byte[limit];
        payload.AsSpan().Fill((byte)' ');
        prefix.CopyTo(payload, 0);
        // 将 UTF-8 字符拆到两次读取，并使用空结束分片验证准确上限。
        using var socket = new ScriptedSocket(payload, new[] { 30, limit - 30, 0 });
        var message = await ReceiveAsync(serverSide, socket, limit, CancellationToken.None);
        var reason = serverSide
            ? Assert.IsType<ComputeLinkDraining>(message).Reason
            : Assert.IsType<LinkDraining>(message).Reason;
        Assert.Equal("完成", reason);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task OversizedTextIsRejectedBeforeReadingBeyondProbeByte(bool serverSide)
    {
        const int limit = 32 * 1024;
        using var socket = new ScriptedSocket(new byte[limit + 128], new[] { limit, 128 });
        await Assert.ThrowsAsync<InvalidDataException>(() => ReceiveAsync(serverSide, socket, limit, CancellationToken.None));
        Assert.Equal(limit + 1, socket.BytesRead);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task CancellingAFragmentedReceiveEndsTheSocketRead(bool serverSide)
    {
        using var deadline = new CancellationTokenSource();
        using var socket = new ScriptedSocket("{"u8.ToArray(), new[] { 1, 1 });
        var pending = ReceiveAsync(serverSide, socket, 32 * 1024, deadline.Token);
        Assert.False(pending.IsCompleted);
        deadline.Cancel();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => pending.WaitAsync(TimeSpan.FromSeconds(5)));
    }

    [Fact]
    public async Task ServerRejectsOversizedHelloAndDoesNotWaitForCloseAcknowledgment()
    {
        using var services = new ServiceCollection().AddLogging()
            .AddSingleton(GameDataCatalog.LoadEmbedded())
            .AddSingleton<ComputeLinkRegistry>()
            .AddSingleton(ServerOptions.From(new ConfigurationBuilder().AddInMemoryCollection(
                new Dictionary<string, string?>
                {
                    ["Storage:ConnectionString"] = "unused",
                    ["ComputeNode:Token"] = "unit-test"
                }).Build()))
            .BuildServiceProvider();
        var hello = ComputeLinkCodec.Encode(new ComputeLinkHello(ServerLinkContract.Version, "node-test", 1,
            services.GetRequiredService<GameDataCatalog>().Fingerprint));
        Array.Resize(ref hello, 16 * 1024 + 1);
        hello.AsSpan(hello.AsSpan().IndexOf((byte)0)).Fill((byte)' ');
        using var socket = new ScriptedSocket(hello, new[] { hello.Length });
        var context = new DefaultHttpContext { RequestServices = services };
        context.Request.Headers[ServerLinkContract.TokenHeader] = "unit-test";
        context.Features.Set<IHttpWebSocketFeature>(new AcceptSocket(socket));

        await ComputeLinkEndpoint.HandleAsync(context).WaitAsync(TimeSpan.FromSeconds(5));

        Assert.Equal(StatusCodes.Status200OK, context.Response.StatusCode);
        Assert.Equal(0, services.GetRequiredService<ComputeLinkRegistry>().NodeCount);
        Assert.Equal("LINK_ERROR", Assert.IsType<ComputeLinkError>(ComputeLinkCodec.Decode(Assert.Single(socket.Sent))).Code);
        Assert.True(socket.CloseOutputSent);
    }

    [Fact]
    public async Task TimedOutQueueWriteCannotBeSentAfterCapacityReturns()
    {
        var queue = Channel.CreateBounded<byte[]>(1);
        byte[] first = [1];
        byte[] stale = [2];
        byte[] next = [3];
        Assert.True(queue.Writer.TryWrite(first));

        await Assert.ThrowsAsync<TimeoutException>(() => ComputeDispatcherWorker.WriteBatchFrameAsync(
            queue.Writer, stale, TimeSpan.FromMilliseconds(20), CancellationToken.None).AsTask());

        Assert.Same(first, await queue.Reader.ReadAsync());
        Assert.False(queue.Reader.TryRead(out _));
        await ComputeDispatcherWorker.WriteBatchFrameAsync(queue.Writer, next, TimeSpan.FromSeconds(1), CancellationToken.None);
        Assert.Same(next, await queue.Reader.ReadAsync());
    }

    [Fact]
    public async Task PostHandshakeDuplicateHello_PropagatesProtocolErrorAndSendsLinkErrorClose()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        using var services = new ServiceCollection().AddLogging()
            .AddSingleton(catalog)
            .AddSingleton<ComputeLinkRegistry>()
            .AddSingleton(ServerOptions.From(new ConfigurationBuilder().AddInMemoryCollection(
                new Dictionary<string, string?>
                {
                    ["Storage:ConnectionString"] = "unused",
                    ["ComputeNode:Token"] = "unit-test"
                }).Build()))
            .BuildServiceProvider();
        var hello = ComputeLinkCodec.Encode(new ComputeLinkHello(ServerLinkContract.Version, "node-dup", 1, catalog.Fingerprint));
        var combined = new byte[hello.Length * 2];
        hello.CopyTo(combined, 0);
        hello.CopyTo(combined, hello.Length);
        using var socket = new MultiFrameSocket([hello, hello]);
        var context = new DefaultHttpContext { RequestServices = services };
        context.Request.Headers[ServerLinkContract.TokenHeader] = "unit-test";
        context.Features.Set<IHttpWebSocketFeature>(new AcceptSocket(socket));

        await ComputeLinkEndpoint.HandleAsync(context).WaitAsync(TimeSpan.FromSeconds(5));

        Assert.Equal(0, services.GetRequiredService<ComputeLinkRegistry>().NodeCount);
        Assert.Contains(socket.Sent, frame => ComputeLinkCodec.Decode(frame) is ComputeLinkError { Code: "LINK_ERROR" });
        Assert.True(socket.CloseOutputSent);
    }

    [Fact]
    public async Task UpstreamLinkWorker_NullBatchRequest_ReturnsEmptyRejectedBatchWithoutFaulting()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var metrics = new ComputeMetrics();
        using var gate = new SemaphoreSlim(1, 1);
        await gate.WaitAsync();
        using var engine = new DeterministicBatchEngine(catalog);
        using var worker = new UpstreamLinkWorker(
            ["http://127.0.0.1:1"], "local-test", "null-req-test", true,
            engine, catalog, metrics, gate, 64, 1,
            Microsoft.Extensions.Logging.Abstractions.NullLoggerFactory.Instance);
        using var session = new CancellationTokenSource();
        using var work = new CancellationTokenSource();
        var outbound = Channel.CreateBounded<byte[]>(8);
        var process = typeof(UpstreamLinkWorker).GetMethod("ProcessBatchAsync", BindingFlags.Instance | BindingFlags.NonPublic)!;
        var batchId = Guid.NewGuid();

        var task = (Task)process.Invoke(worker, [new LinkBatch(batchId, null!), outbound.Writer, session, work])!;
        await task.WaitAsync(TimeSpan.FromSeconds(3));

        Assert.Equal(1, metrics.FailedBatches);
        Assert.False(session.IsCancellationRequested);
        Assert.True(outbound.Reader.TryRead(out var encoded));
        var decoded = Assert.IsType<LinkResult>(LinkCodec.Decode(encoded!));
        Assert.Equal(batchId, decoded.BatchId);
        Assert.Empty(decoded.Response.Jobs);
    }

    [Fact]
    public void DeterministicBatchEngine_MergeDeltas_ThrowsInvalidDataOnNonFiniteOverflow()
    {
        var merge = typeof(DeterministicBatchEngine).GetMethod("MergeDeltas", BindingFlags.Static | BindingFlags.NonPublic)!;
        var playerId = Domain.Common.PlayerId.New();
        var key = new Domain.Economy.AssetKey(new Domain.Common.ItemId("currency.spirit-stone"));
        IReadOnlyList<Domain.Economy.AssetDelta> overflow =
        [
            new(playerId, key, double.MaxValue, "test"),
            new(playerId, key, double.MaxValue, "test")
        ];
        var ex = Assert.Throws<TargetInvocationException>(() => merge.Invoke(null, [overflow]));
        Assert.IsType<InvalidDataException>(ex.InnerException);
    }

    private static Task<object> ReceiveAsync(bool serverSide, WebSocket socket, int maxBytes, CancellationToken token)
    {
        if (serverSide) return ComputeLinkEndpoint.ReceiveMessageAsync(socket, maxBytes, token);
        var receive = typeof(UpstreamLinkWorker).GetMethod("ReceiveMessageAsync", BindingFlags.Static | BindingFlags.NonPublic)!;
        return (Task<object>)receive.Invoke(null, [socket, maxBytes, token])!;
    }

    private sealed class AcceptSocket(WebSocket socket) : IHttpWebSocketFeature
    {
        public bool IsWebSocketRequest => true;
        public Task<WebSocket> AcceptAsync(WebSocketAcceptContext context) => Task.FromResult(socket);
    }

    private sealed class ScriptedSocket(byte[] payload, int[] fragmentLengths) : WebSocket
    {
        private int _fragment;
        private int _fragmentRead;
        public int BytesRead { get; private set; }
        public List<byte[]> Sent { get; } = [];
        public bool CloseOutputSent { get; private set; }
        public override WebSocketCloseStatus? CloseStatus => null;
        public override string? CloseStatusDescription => null;
        public override WebSocketState State => WebSocketState.Open;
        public override string? SubProtocol => null;

        public override async ValueTask<ValueWebSocketReceiveResult> ReceiveAsync(Memory<byte> buffer, CancellationToken cancellationToken)
        {
            if (BytesRead == payload.Length && fragmentLengths[_fragment] != _fragmentRead)
                await Task.Delay(Timeout.InfiniteTimeSpan, cancellationToken);
            var count = Math.Min(buffer.Length, fragmentLengths[_fragment] - _fragmentRead);
            payload.AsMemory(BytesRead, count).CopyTo(buffer);
            BytesRead += count;
            _fragmentRead += count;
            if (_fragmentRead == fragmentLengths[_fragment])
            {
                _fragment++;
                _fragmentRead = 0;
            }
            return new ValueWebSocketReceiveResult(count, WebSocketMessageType.Text, _fragment == fragmentLengths.Length);
        }

        public override ValueTask SendAsync(ReadOnlyMemory<byte> buffer, WebSocketMessageType messageType, bool endOfMessage, CancellationToken cancellationToken)
        {
            Sent.Add(buffer.ToArray());
            return ValueTask.CompletedTask;
        }

        public override Task CloseOutputAsync(WebSocketCloseStatus closeStatus, string? statusDescription, CancellationToken cancellationToken)
        {
            CloseOutputSent = true;
            return Task.CompletedTask;
        }

        public override Task CloseAsync(WebSocketCloseStatus closeStatus, string? statusDescription, CancellationToken cancellationToken)
            => Task.Delay(Timeout.InfiniteTimeSpan, cancellationToken);
        public override void Abort() { }
        public override void Dispose() { }
        public override Task<WebSocketReceiveResult> ReceiveAsync(ArraySegment<byte> buffer, CancellationToken cancellationToken) => throw new NotSupportedException();
        public override Task SendAsync(ArraySegment<byte> buffer, WebSocketMessageType messageType, bool endOfMessage, CancellationToken cancellationToken) => throw new NotSupportedException();
    }

    private sealed class MultiFrameSocket(IReadOnlyList<byte[]> frames) : WebSocket
    {
        private int _index;
        public List<byte[]> Sent { get; } = [];
        public bool CloseOutputSent { get; private set; }
        public override WebSocketCloseStatus? CloseStatus => null;
        public override string? CloseStatusDescription => null;
        public override WebSocketState State => WebSocketState.Open;
        public override string? SubProtocol => null;

        public override async ValueTask<ValueWebSocketReceiveResult> ReceiveAsync(Memory<byte> buffer, CancellationToken cancellationToken)
        {
            if (_index >= frames.Count)
                await Task.Delay(Timeout.InfiniteTimeSpan, cancellationToken);
            var frame = frames[_index++];
            frame.CopyTo(buffer);
            return new ValueWebSocketReceiveResult(frame.Length, WebSocketMessageType.Text, endOfMessage: true);
        }

        public override ValueTask SendAsync(ReadOnlyMemory<byte> buffer, WebSocketMessageType messageType, bool endOfMessage, CancellationToken cancellationToken)
        {
            Sent.Add(buffer.ToArray());
            return ValueTask.CompletedTask;
        }

        public override Task CloseOutputAsync(WebSocketCloseStatus closeStatus, string? statusDescription, CancellationToken cancellationToken)
        {
            CloseOutputSent = true;
            return Task.CompletedTask;
        }

        public override Task CloseAsync(WebSocketCloseStatus closeStatus, string? statusDescription, CancellationToken cancellationToken)
            => Task.Delay(Timeout.InfiniteTimeSpan, cancellationToken);
        public override void Abort() { }
        public override void Dispose() { }
        public override Task<WebSocketReceiveResult> ReceiveAsync(ArraySegment<byte> buffer, CancellationToken cancellationToken) => throw new NotSupportedException();
        public override Task SendAsync(ArraySegment<byte> buffer, WebSocketMessageType messageType, bool endOfMessage, CancellationToken cancellationToken) => throw new NotSupportedException();
    }
}

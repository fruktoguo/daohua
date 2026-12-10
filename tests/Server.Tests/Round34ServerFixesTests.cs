using System.Net;
using Domain.GameData;
using Domain.Simulation;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.HttpOverrides;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Protocol;
using Server.Clean;
using Xunit;

namespace Server.Tests;

/// <summary>
/// 第 34 轮服务端日志裁剪与代理信任边界安全修复回归单测：
/// 1. <c>SimulationLogMapper.ToLogEvents</c> 在跳过已满频道事件时重置折叠锚点，且按 <c>bufferCapacity * 2</c> 原地折叠不误合并异序事件；
/// 2. <c>ForwardedHeadersSecurity</c> 拒绝公网直连伪造 <c>X-Forwarded-For</c>、放行受信任容器网桥，并把 <c>/internal</c> 免限流严格绑定真实物理回环。
/// </summary>
public sealed class Round34ServerFixesTests
{
    /// <summary>
    /// <c>[system("采集"), combat("挥击")] × 300</c> 交替爆发时，每对同频道事件之间都隔着一条异频道事件；
    /// 反向扫描在某频道满额跳过时必须清空折叠锚点，产出的 400 条（各频道最新 200 条）<c>Count</c> 必须恒为 1，严禁把被隔开的历史条目误折叠为 101 次。
    /// </summary>
    [Fact]
    public void ToLogEvents_InterleavedSystemAndCombatBurst_ResetsFoldAnchorOnSkippedFullChannel()
    {
        var catalog = GameDataCatalog.BuiltIn;
        var buffer = new PlayerLogBuffer(200);
        var start = new DateTimeOffset(2026, 12, 10, 0, 0, 0, TimeSpan.Zero);
        var events = new List<SimulationEvent>(600);
        for (var pair = 0; pair < 300; pair++)
        {
            events.Add(new SimulationEvent(start.AddSeconds(pair * 2), "action.blocked", "采集"));
            events.Add(new SimulationEvent(start.AddSeconds(pair * 2 + 1), "combat.hit", "挥击"));
        }

        var logs = SimulationLogMapper.ToLogEvents(events, catalog, buffer, bufferCapacity: 200);

        Assert.Equal(400, logs.Count);
        Assert.Equal(200, logs.Count(l => l.Channel == LogChannels.System && l.Template == "采集"));
        Assert.Equal(200, logs.Count(l => l.Channel == LogChannels.Combat && l.Template == "挥击"));
        Assert.All(logs, l => Assert.Equal(1, l.Count));
        // 保留的第一条应对应第 100 对（索引 200，时间 +200s），最末一条对应第 299 对战斗事件（时间 +599s）。
        Assert.Equal(start.AddSeconds(200).ToUnixTimeMilliseconds(), logs[0].TimestampUnixMilliseconds);
        Assert.Equal(start.AddSeconds(599).ToUnixTimeMilliseconds(), logs[^1].TimestampUnixMilliseconds);

        var buffered = buffer.SnapshotRecent();
        Assert.Equal(400, buffered.Count);
        Assert.All(buffered, l => Assert.Equal(1, l.Count));

        // 连续同模板大突发原地折叠：序号推进与最大时间戳保持与逐条 Append 完全一致。
        var foldBuffer = new PlayerLogBuffer(200);
        var consecutive = new List<SimulationEvent>(501)
        {
            new(start, "offline.capped", "离线封顶提示")
        };
        for (var i = 1; i <= 500; i++)
            consecutive.Add(new SimulationEvent(start.AddSeconds(i), "action.blocked", "连续打坐"));

        var folded = SimulationLogMapper.ToLogEvents(consecutive, catalog, foldBuffer, bufferCapacity: 200);
        Assert.Equal(2, folded.Count);
        Assert.Equal((1L, 1, start.ToUnixTimeMilliseconds()), (folded[0].Sequence, folded[0].Count, folded[0].TimestampUnixMilliseconds));
        Assert.Equal((501L, 500, start.AddSeconds(500).ToUnixTimeMilliseconds()),
            (folded[1].Sequence, folded[1].Count, folded[1].TimestampUnixMilliseconds));
    }

    /// <summary>
    /// 转发头信任网段与 <c>/internal</c> 物理回环校验：
    /// 1. 公网 IP <c>203.0.113.10</c> 直连伪造 <c>X-Forwarded-For: 127.0.0.1</c> 被忽略且绝不获免限流；
    /// 2. Docker 网桥 <c>172.18.0.2</c> 正常还原真实客户端 IP，且即便透传 <c>X-Forwarded-For: 127.0.0.1</c> 也因物理源非回环被拒绝 <c>/internal</c> 豁免；
    /// 3. 真实物理回环（含 IPv4-mapped IPv6）与无代理头 <c>TestServer</c> 内存连接正常通过，附加 <c>Server:TrustedProxyCidrs</c> 生效。
    /// </summary>
    [Fact]
    public async Task ForwardedHeadersSecurity_RejectsPublicIpSpoof_TrustsDockerBridge_AndEnforcesPhysicalLoopbackForInternal()
    {
        var config = new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?>
            {
                ["Server:TrustedProxyCidrs"] = "100.64.0.0/10"
            })
            .Build();
        var options = new ForwardedHeadersOptions();
        ForwardedHeadersSecurity.ConfigureTrustedProxies(options, config);

        async Task RunPipelineAsync(HttpContext ctx)
        {
            var middleware = new ForwardedHeadersMiddleware(
                _ => Task.CompletedTask,
                NullLoggerFactory.Instance,
                Options.Create(options));
            await ForwardedHeadersSecurity.CapturePhysicalRemoteIpAsync(ctx, () => middleware.Invoke(ctx));
        }

        // 1. 公网直连伪造 X-Forwarded-For: 127.0.0.1 -> RemoteIpAddress 保持公网地址，且不具备 /internal 回环豁免。
        var spoofedPublic = new DefaultHttpContext();
        spoofedPublic.Request.Path = "/internal/v1/compute/advance-batch";
        spoofedPublic.Connection.RemoteIpAddress = IPAddress.Parse("203.0.113.10");
        spoofedPublic.Request.Headers["X-Forwarded-For"] = "127.0.0.1";
        await RunPipelineAsync(spoofedPublic);
        Assert.Equal(IPAddress.Parse("203.0.113.10"), spoofedPublic.Connection.RemoteIpAddress);
        Assert.False(ForwardedHeadersSecurity.IsPhysicalLoopbackRequest(spoofedPublic));

        // 2. Docker 网桥 172.18.0.2 转发公网客户端 198.51.100.88 -> 正确还原客户端 IP。
        var bridgeNormal = new DefaultHttpContext();
        bridgeNormal.Connection.RemoteIpAddress = IPAddress.Parse("172.18.0.2");
        bridgeNormal.Request.Headers["X-Forwarded-For"] = "198.51.100.88";
        bridgeNormal.Request.Headers["X-Forwarded-Proto"] = "https";
        await RunPipelineAsync(bridgeNormal);
        Assert.Equal(IPAddress.Parse("198.51.100.88"), bridgeNormal.Connection.RemoteIpAddress);
        Assert.Equal("https", bridgeNormal.Request.Scheme);
        Assert.False(ForwardedHeadersSecurity.IsPhysicalLoopbackRequest(bridgeNormal));

        // 3. Docker 网桥 172.18.0.2 透传伪造 X-Forwarded-For: 127.0.0.1 访问 /internal -> 物理源为 172.18.0.2 且留有 X-Original-For，拒绝豁免。
        var bridgeSpoofLoopback = new DefaultHttpContext();
        bridgeSpoofLoopback.Request.Path = "/internal/v1/compute/advance-batch";
        bridgeSpoofLoopback.Connection.RemoteIpAddress = IPAddress.Parse("172.18.0.2");
        bridgeSpoofLoopback.Request.Headers["X-Forwarded-For"] = "127.0.0.1";
        await RunPipelineAsync(bridgeSpoofLoopback);
        Assert.Equal(IPAddress.Loopback, bridgeSpoofLoopback.Connection.RemoteIpAddress);
        Assert.False(ForwardedHeadersSecurity.IsPhysicalLoopbackRequest(bridgeSpoofLoopback));

        // 4. 显式配置的 Server:TrustedProxyCidrs (100.64.0.0/10) 生效。
        var customCgnatProxy = new DefaultHttpContext();
        customCgnatProxy.Connection.RemoteIpAddress = IPAddress.Parse("100.64.1.5");
        customCgnatProxy.Request.Headers["X-Forwarded-For"] = "198.51.100.99";
        await RunPipelineAsync(customCgnatProxy);
        Assert.Equal(IPAddress.Parse("198.51.100.99"), customCgnatProxy.Connection.RemoteIpAddress);

        // 5. 真实物理回环（127.0.0.1 / ::ffff:127.0.0.1）与无代理头 TestServer 通过，带代理头的 TestServer 拒绝。
        var genuineLoopback = new DefaultHttpContext();
        genuineLoopback.Connection.RemoteIpAddress = IPAddress.Loopback.MapToIPv6();
        await RunPipelineAsync(genuineLoopback);
        Assert.True(ForwardedHeadersSecurity.IsPhysicalLoopbackRequest(genuineLoopback));

        var testServerInMemory = new DefaultHttpContext();
        await RunPipelineAsync(testServerInMemory);
        Assert.True(ForwardedHeadersSecurity.IsPhysicalLoopbackRequest(testServerInMemory));

        var testServerSpoofed = new DefaultHttpContext();
        testServerSpoofed.Request.Headers["X-Forwarded-For"] = "127.0.0.1";
        await RunPipelineAsync(testServerSpoofed);
        Assert.False(ForwardedHeadersSecurity.IsPhysicalLoopbackRequest(testServerSpoofed));
    }
}

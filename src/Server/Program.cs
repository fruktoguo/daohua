using System.Net;
using System.Diagnostics;
using System.Reflection;
using System.Text.Json.Nodes;
using System.Globalization;
using Microsoft.AspNetCore.HttpOverrides;
using System.Threading.RateLimiting;
using Microsoft.AspNetCore.RateLimiting;
using Domain.Combat;
using Domain.Common;
using Domain.Economy;
using Domain.GameData;
using Domain.Market;
using Protocol;
using Server.Clean;
using Server.Clean.Ops;
using Server.Clean.Admission;
using Server.Clean.AccountAbuse;
using DaoHua.Ecs;
using Server;

var builder = WebApplication.CreateBuilder(args);
var processRole = ResolveProcessRole(args);
var startedAt = DateTimeOffset.UtcNow;
var opsOptions = OpsOptions.From(builder.Configuration);
// 运维面板在 API 角色且 Ops:Enabled 时装配（支持本地开发与正式生产环境）。
var opsPanelEnabled = opsOptions.Enabled && processRole == ServerProcessRole.Api;
OpsLogBuffer? opsLogBuffer = null;
if (opsPanelEnabled)
{
    opsLogBuffer = new OpsLogBuffer(opsOptions.LogBufferCapacity);
    builder.Logging.AddProvider(opsLogBuffer);
}

builder.WebHost.ConfigureKestrel(options =>
{
    options.AddServerHeader = false;
    options.Limits.MaxRequestBodySize = ProtocolConstants.MaxFrameBytes;
    options.Limits.KeepAliveTimeout = TimeSpan.FromSeconds(30);
    options.Limits.RequestHeadersTimeout = TimeSpan.FromSeconds(10);
});
if (processRole == ServerProcessRole.PersistenceWorker
    && string.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable("ASPNETCORE_URLS")))
{
    // 持久化 worker 不接受公网流量；保留本地健康端点便于容器探针使用。
    builder.WebHost.UseUrls("http://127.0.0.1:0");
}
else if (processRole == ServerProcessRole.Api)
{
    var explicitUrls = builder.Configuration["Server:Urls"] ?? Environment.GetEnvironmentVariable("ASPNETCORE_URLS");
    var hasExplicitPorts = !string.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable("ASPNETCORE_HTTP_PORTS"));
    // 未显式配置时绑定本地回环默认端口；运维面板已并入该端口（页面由前端承载），不再单独监听。
    if (string.IsNullOrWhiteSpace(explicitUrls) && !hasExplicitPorts)
        builder.WebHost.UseUrls("http://127.0.0.1:5128");
}

builder.Services.AddProblemDetails();
builder.Services.AddRateLimiter(rateLimiterOptions =>
{
    rateLimiterOptions.RejectionStatusCode = StatusCodes.Status429TooManyRequests;
    rateLimiterOptions.OnRejected = async (rejectedContext, token) =>
    {
        rejectedContext.HttpContext.Response.StatusCode = StatusCodes.Status429TooManyRequests;
        if (rejectedContext.Lease.TryGetMetadata(MetadataName.RetryAfter, out var retryAfter)
            && retryAfter > TimeSpan.Zero)
        {
            var retrySeconds = Math.Max(1, (int)Math.Ceiling(retryAfter.TotalSeconds));
            rejectedContext.HttpContext.Response.Headers.RetryAfter =
                retrySeconds.ToString(CultureInfo.InvariantCulture);
        }
        await rejectedContext.HttpContext.Response.WriteAsJsonAsync(
            Problem(StatusCodes.Status429TooManyRequests, "TOO_MANY_REQUESTS", "请求过于频繁，请稍后再试。"),
            ProtocolJson.Options,
            contentType: "application/problem+json",
            cancellationToken: token);
    };
    rateLimiterOptions.GlobalLimiter = PartitionedRateLimiter.Create<HttpContext, string>(context =>
    {
        if (context.Request.Path.StartsWithSegments("/healthz")
            || context.Request.Path.StartsWithSegments("/readyz"))
            return RateLimitPartition.GetNoLimiter("health");
        if (context.Request.Path.StartsWithSegments("/internal/compute-link"))
        {
            var computeIp = context.Connection.RemoteIpAddress?.ToString() ?? "unknown";
            return RateLimitPartition.GetFixedWindowLimiter($"compute-link:{computeIp}", _ => new FixedWindowRateLimiterOptions
            {
                PermitLimit = 60,
                Window = TimeSpan.FromMinutes(1),
                QueueLimit = 0,
                AutoReplenishment = true
            });
        }
        if (context.Request.Path.StartsWithSegments("/internal")
            && ForwardedHeadersSecurity.IsPhysicalLoopbackRequest(context))
            return RateLimitPartition.GetNoLimiter("internal-loopback");
        var key = context.User.FindFirstValue("player_id")
            ?? context.Connection.RemoteIpAddress?.ToString()
            ?? "unknown";
        return RateLimitPartition.GetTokenBucketLimiter(key, _ => new TokenBucketRateLimiterOptions
        {
            TokenLimit = 300,
            TokensPerPeriod = 150,
            ReplenishmentPeriod = TimeSpan.FromSeconds(1),
            QueueLimit = 0,
            AutoReplenishment = true
        });
    });
    rateLimiterOptions.AddPolicy("auth", context => RateLimitPartition.GetFixedWindowLimiter(
        context.Connection.RemoteIpAddress?.ToString() ?? "unknown",
        _ => new FixedWindowRateLimiterOptions
        {
            PermitLimit = 12,
            Window = TimeSpan.FromMinutes(1),
            QueueLimit = 0,
            AutoReplenishment = true
        }));
    rateLimiterOptions.AddPolicy("arena-simulation", context => RateLimitPartition.GetTokenBucketLimiter(
        context.User.FindFirstValue("player_id") ?? context.Connection.RemoteIpAddress?.ToString() ?? "unknown",
        _ => new TokenBucketRateLimiterOptions
        {
            TokenLimit = 3, TokensPerPeriod = 1, ReplenishmentPeriod = TimeSpan.FromSeconds(2), QueueLimit = 0
        }));
    rateLimiterOptions.AddPolicy("command", context => RateLimitPartition.GetTokenBucketLimiter(
        context.User.FindFirstValue("player_id") ?? context.Connection.RemoteIpAddress?.ToString() ?? "unknown",
        _ => new TokenBucketRateLimiterOptions
        {
            TokenLimit = 120,
            TokensPerPeriod = 60,
            ReplenishmentPeriod = TimeSpan.FromSeconds(1),
            QueueLimit = 0,
            AutoReplenishment = true
        }));
    // 全量快照端点专用自适应桶：该端点单次响应数十 KB，且在线状态同步已由 WebSocket 增量推送覆盖，
    // 仅剩初次载入兜底用途；每 10 秒回 1 个令牌、上限攒一小时（360 个），持续速率 6 次/分钟，
    // 正常玩家页面加载远远低于此限；持续撞到 429 的抓取方回补档逐级降级至 60 秒一个。
    rateLimiterOptions.AddPolicy("player-snapshot", context => RateLimitPartition.Get(
        context.User.FindFirstValue("player_id") ?? context.Connection.RemoteIpAddress?.ToString() ?? "unknown",
        _ => (RateLimiter)new AdaptiveTokenBucketRateLimiter()));
    rateLimiterOptions.AddPolicy("ws", context => RateLimitPartition.GetFixedWindowLimiter(
        context.User.FindFirstValue("player_id") ?? context.Connection.RemoteIpAddress?.ToString() ?? "unknown",
        _ => new FixedWindowRateLimiterOptions
        {
            PermitLimit = 30,
            Window = TimeSpan.FromMinutes(1),
            QueueLimit = 0,
            AutoReplenishment = true
        }));
    rateLimiterOptions.AddPolicy("ops", context => RateLimitPartition.GetFixedWindowLimiter(
        context.Connection.RemoteIpAddress?.ToString() ?? "unknown",
        _ => new FixedWindowRateLimiterOptions
        {
            PermitLimit = 60,
            Window = TimeSpan.FromMinutes(1),
            QueueLimit = 0,
            AutoReplenishment = true
        }));
    rateLimiterOptions.AddPolicy("upload", context => RateLimitPartition.GetFixedWindowLimiter(
        context.User.FindFirstValue(ClaimTypes.NameIdentifier) ?? context.User.FindFirstValue("player_id") ?? context.Connection.RemoteIpAddress?.ToString() ?? "unknown",
        _ => new FixedWindowRateLimiterOptions
        {
            PermitLimit = 20,
            Window = TimeSpan.FromMinutes(1),
            QueueLimit = 0,
            AutoReplenishment = true
        }));
    rateLimiterOptions.AddPolicy("redeem", context => RateLimitPartition.GetFixedWindowLimiter(
        context.User.FindFirstValue("player_id") ?? context.Connection.RemoteIpAddress?.ToString() ?? "unknown",
        _ => new FixedWindowRateLimiterOptions
        {
            PermitLimit = 10,
            Window = TimeSpan.FromMinutes(1),
            QueueLimit = 0,
            AutoReplenishment = true
        }));
    rateLimiterOptions.AddPolicy("public-forum", context => RateLimitPartition.GetFixedWindowLimiter(
        context.Connection.RemoteIpAddress?.ToString() ?? "unknown",
        _ => new FixedWindowRateLimiterOptions
        {
            PermitLimit = 60,
            Window = TimeSpan.FromMinutes(1),
            QueueLimit = 0,
            AutoReplenishment = true
        }));
});
builder.Services.Configure<ForwardedHeadersOptions>(forwardedOptions =>
    ForwardedHeadersSecurity.ConfigureTrustedProxies(forwardedOptions, builder.Configuration));

var options = ServerOptions.From(builder.Configuration) with { ProcessRole = processRole };
builder.Services.AddSingleton(options);
var benchmark = BenchmarkHost.FromEnvironment(builder.Environment, options);
if (benchmark?.Mode == "replay")
    builder.Services.AddSingleton<ISimulationTransactionIdentity, DeterministicSimulationTransactionIdentity>();
// 显式先实例化监听器，确保 bootstrap、首次载入和实体创建都进入同一观测窗口。
using var benchmarkTelemetry = benchmark is null ? null : new BenchmarkTelemetry(benchmark.ObservabilityEnabled);
if (benchmarkTelemetry is not null) builder.Services.AddSingleton(benchmarkTelemetry);
// schema 必须先于 Data Protection/认证服务解析，避免首次请求在建表 HostedService
// 之前触发 key ring 查询。worker 角色在 bootstrap 关闭时也会 fail-fast 校验版本。
var dataSource = NpgsqlDataSource.Create(options.BuildRuntimeConnectionString());
// 启动阶段数据库不可达时快速失败，避免容器探针长期卡在 starting 状态且无法自动恢复。
using (var bootstrapTimeout = new CancellationTokenSource(TimeSpan.FromSeconds(30)))
    await PostgresSchemaBootstrap.EnsureAsync(dataSource, options.EnableSchemaBootstrap, bootstrapTimeout.Token);
builder.Services.AddSingleton(dataSource);
if (processRole == ServerProcessRole.Api)
{
    builder.Services.AddSingleton(GameDataCatalog.LoadEmbedded());
    builder.Services.AddDaohuaPostgresDataProtection();
    using (var riskKeyTimeout = new CancellationTokenSource(TimeSpan.FromSeconds(15)))
        builder.Services.AddSingleton(await AccountRiskHasher.CreateAsync(dataSource, riskKeyTimeout.Token));
    builder.Services.AddSingleton<AccountRiskPolicyRegistry>();
    builder.Services.AddSingleton<PostgresAccountRiskRepository>();
    builder.Services.AddSingleton<AccountRiskRequestContext>();
    builder.Services.AddSingleton<ILoginAdmission, OpenLoginAdmission>();
    builder.Services.AddSingleton<IAccountRepository, PostgresAccountRepository>();
    builder.Services.AddSingleton<IAssetBalanceRepository, PostgresAssetRepository>();
    builder.Services.AddSingleton<IEconomyTransactionStore, PostgresEconomyRepository>();
    builder.Services.AddSingleton<IPlayerOwnershipStore, PostgresPlayerOwnershipRepository>();
    builder.Services.AddSingleton<IPlayerLifecycleAuditStore, PostgresPlayerLifecycleAuditRepository>();
    builder.Services.AddSingleton<IDuelLogRepository, PostgresDuelLogRepository>();
    builder.Services.AddSingleton<PostgresMarketRepository>();
    builder.Services.AddSingleton<ShopPurchaseRepository>();
    builder.Services.AddSingleton<IMarketTransactionStore>(sp => sp.GetRequiredService<PostgresMarketRepository>());
    builder.Services.AddSingleton<MarketRuntime>();
    builder.Services.AddSingleton<MarketStatsCache>();
    builder.Services.AddSingleton<MarketBailoutRepository>();
    builder.Services.AddSingleton<MarketBailoutService>();
    builder.Services.AddSingleton<AuctionRepository>();
    builder.Services.AddSingleton<AuctionService>();
    builder.Services.AddSingleton<IAuctionPlayerGateway>(sp => sp.GetRequiredService<EcsPlayerRuntimeAdapter>());
    builder.Services.AddSingleton<IPlayerSimulationClock>(_ => PlayerSimulationClock.FromEnvironment());
    builder.Services.AddSingleton<EcsGameRuntime>(sp =>
    {
        var catalog = sp.GetRequiredService<GameDataCatalog>();
        var simulationClock = sp.GetRequiredService<IPlayerSimulationClock>();
        var rawEpoch = Environment.GetEnvironmentVariable("DAOHUA_BENCH_EPOCH");
        var epoch = DateTimeOffset.TryParse(rawEpoch, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out var parsed)
            ? parsed.ToUniversalTime() : simulationClock.UtcNow;
        // 主服批推进为在线和驻留离线玩家开启斗法撮合：持有遭遇计数者可在搜寻结束进入等待，由 AdvanceAllAsync 配对。
        return new EcsGameRuntime(catalog, epoch, options.EcsShardCount, new DuelAdvanceOptions(MatchingEnabled: true));
    });
    builder.Services.AddSingleton<Server.Clean.Social.IParticipationSessionStore, Server.Clean.Social.PostgresParticipationSessionStore>();
    builder.Services.AddSingleton<ActionParticipationRuntime>();
    builder.Services.AddSingleton<Server.Clean.Social.IActionParticipationRuntime>(sp => sp.GetRequiredService<ActionParticipationRuntime>());
    builder.Services.AddSingleton<Server.Clean.Social.IParticipationAssetBoundary>(sp => sp.GetRequiredService<ActionParticipationRuntime>());
    builder.Services.AddSingleton<EcsPlayerRuntimeAdapter>();
    builder.Services.AddSingleton<IPlayerRuntime>(sp => sp.GetRequiredService<EcsPlayerRuntimeAdapter>());
    builder.Services.AddSingleton<IMarketPlayerOrderGateway>(sp => sp.GetRequiredService<EcsPlayerRuntimeAdapter>());
    // 节点建筑注册表与 TapTap 授权链只服务在线 API：PersistenceWorker 不解析它们，免建空转单例。
    builder.Services.AddSingleton<NodeBuildingRegistry>();
    builder.Services.AddSingleton<PostgresLingtianRepository>();
    builder.Services.AddSingleton<LingtianRegistry>();
    builder.Services.Configure<DaoHua.Server.Clean.TapTap.TapTapOptions>(
        builder.Configuration.GetSection(DaoHua.Server.Clean.TapTap.TapTapOptions.SectionName));
    builder.Services.AddSingleton<DaoHua.Server.Clean.TapTap.TapTapOAuthStateProtector>();
    builder.Services.AddHttpClient<DaoHua.Server.Clean.TapTap.TapTapAuthService>();
    builder.Services.AddSingleton<SessionRegistry>();
    // 传音与社交：不属于玩家聚合，独立单例运行时；聊天记录落 PostgreSQL（每作用域保留 100 条）。
    builder.Services.AddSingleton<Server.Clean.Social.OnlinePresenceRegistry>();
    builder.Services.AddSingleton<Server.Clean.Social.PostgresZongmenRepository>();
    builder.Services.AddSingleton<Server.Clean.Social.PostgresDongfuRepository>();
    // 在线断线宽限（总纲18 §14.3）：断线后在线位与实体常驻宽限期，到期按断线时刻收尾。
    builder.Services.AddSingleton<Server.Clean.DisconnectGraceRegistry>();
    builder.Services.AddSingleton<Server.Clean.Social.ISocialRepository>(sp =>
        new Server.Clean.Social.PostgresSocialRepository(
            sp.GetRequiredService<Npgsql.NpgsqlDataSource>(),
            sp.GetRequiredService<Server.Clean.Social.IParticipationAssetBoundary>()));
    builder.Services.AddSingleton<Server.Clean.Social.IInvitationRepository, Server.Clean.Social.PostgresInvitationRepository>();
    builder.Services.AddSingleton<Server.Clean.Social.IChatRepository, Server.Clean.Social.PostgresChatRepository>();
    builder.Services.AddSingleton<Server.Clean.Social.PartyValuationService>();
    builder.Services.AddSingleton<Server.Clean.Social.ChatRuntime>();
    builder.Services.AddSingleton<Server.Clean.Social.SocialRuntime>();
    builder.Services.AddSingleton<Server.Clean.Social.PostgresMailRepository>();
    builder.Services.AddSingleton(TimeProvider.System);
    builder.Services.AddSingleton<PostgresArenaRepository>();
    builder.Services.AddSingleton<ArenaBattles>();
    builder.Services.AddSingleton<ArenaRuntime>();
    builder.Services.AddSingleton<Server.Clean.Social.MailRuntime>();
    builder.Services.AddSingleton<Server.Clean.MonthlyCard.PostgresMonthlyCardRepository>();
    builder.Services.AddSingleton<Server.Clean.MonthlyCard.MonthlyCardRuntime>();
    builder.Services.AddSingleton<Server.Clean.Checkin.PostgresCheckinRepository>();
    builder.Services.AddSingleton<Server.Clean.Checkin.CheckinRuntime>();
    builder.Services.AddSingleton<Server.Clean.Redeem.PostgresRedeemRepository>();
    builder.Services.AddSingleton<Server.Clean.Redeem.RedeemRuntime>();
    builder.Services.AddSingleton<Server.Clean.Leaderboards.LeaderboardRuntime>();
    builder.Services.AddSingleton<Server.Clean.Social.PostgresGuideRepository>();
    builder.Services.AddSingleton<Server.Clean.Social.PostgresPlayerCardAccessRepository>();
    builder.Services.AddSingleton<Server.Clean.Social.GuideRuntime>();
    builder.Services.AddSingleton<Server.Clean.Social.IPlayerPresenceStatsService, Server.Clean.Social.PlayerPresenceStatsService>();
    builder.Services.AddSingleton<Server.Clean.Social.PostgresStickerRepository>();
    builder.Services.AddSingleton(Server.Clean.Social.BeeImgOptions.From(builder.Configuration));
    builder.Services.AddSingleton<Server.Clean.Social.PostgresChatImageRepository>();
    builder.Services.AddSingleton<Server.Clean.Social.IChatImageUploadStore>(sp => sp.GetRequiredService<Server.Clean.Social.PostgresChatImageRepository>());
    builder.Services.AddSingleton<Server.Clean.Social.IBeeImgClient, Server.Clean.Social.BeeImgClient>();
    builder.Services.AddSingleton<Server.Clean.Social.ChatImageUploadService>();
    // 会话准入默认开放语义；构建期注入的私有准入模块（IHostModuleStartup 实现）随后发现并覆盖注册。
    builder.Services.AddSingleton<Server.Clean.Admission.OpenHelloAdmissionHook>();
    builder.Services.AddSingleton<Server.Clean.Admission.IHelloAdmissionHook>(sp => sp.GetRequiredService<Server.Clean.Admission.OpenHelloAdmissionHook>());
    foreach (var module in Server.Clean.Admission.HostModuleDiscovery.EnumerateStartups(typeof(ServerOptions).Assembly))
        module.ConfigureServices(builder.Services);
    builder.Services.AddDaohuaAuthentication();
    if (opsLogBuffer is not null) builder.Services.AddSingleton(opsLogBuffer);
    if (opsPanelEnabled)
    {
        // 面板配置与存储侧只读查询：在 API 角色且面板启用时装配。
        builder.Services.AddSingleton(opsOptions);
        builder.Services.AddSingleton<Server.Clean.Ops.OpsStorageInsights>();
    }
}

// 两种进程都需要 section/outbox 存储；worker 只装配这两个后台消费边界。
builder.Services.AddSingleton<PostgresSectionRepository>();
builder.Services.AddSingleton<IPlayerStateRepository>(sp => sp.GetRequiredService<PostgresSectionRepository>());
builder.Services.AddSingleton<PostgresNodeBuildingRepository>();
builder.Services.AddSingleton<PostgresNodeActivityRepository>();
builder.Services.AddSingleton<IOutboxRepository, PostgresOutboxRepository>();
builder.Services.AddSingleton<ICommandReceiptStore, PostgresCommandReceiptRepository>();
builder.Services.AddSingleton<PostgresRetentionRepository>();
builder.Services.AddSingleton<IIntegrationEventDispatcher, AuditIntegrationEventDispatcher>();
// 冷挂机派发链仅 Api 角色装配：/internal/compute-link 只在 Api map，PersistenceWorker
// 装配注册表只会空转，ColdCatchUpWorker 还会与 Api 重复生产任务。
if (processRole == ServerProcessRole.Api)
{
    builder.Services.AddSingleton<IComputeResultVerifier>(sp => new EcsComputeResultVerifier(
        sp.GetRequiredService<GameDataCatalog>(),
        sp.GetRequiredService<ServerOptions>().ComputeVerifySampleRate));
    if (benchmark is null) builder.Services.AddComputeDispatch();
    else
    {
        // 基准只保留链路依赖供路由/健康检查解析，冷挂机不得提前消费未加载种子。
        builder.Services.AddSingleton<PostgresComputeJobRepository>();
        builder.Services.AddSingleton<ComputeLinkMetrics>();
        builder.Services.AddSingleton<ComputeLinkRegistry>();
    }
}
builder.Services.AddHealthChecks()
    .AddCheck("process", () => HealthCheckResult.Healthy(), tags: ["live"])
    .AddCheck<PostgresHealthCheck>("postgres", tags: ["ready"]);
if (processRole == ServerProcessRole.Api)
{
    builder.Services.AddHealthChecks().AddCheck<MarketHealthCheck>("market", tags: ["ready"]);
    // compute-link 不挂 ready 标签：节点未接入是容量事实而非服务不就绪，避免干扰 /readyz；
    // 运维面板 /api/health 全量执行所有检查，节点组健康在面板侧可见。
    builder.Services.AddHealthChecks().AddCheck<ComputeLinkHealthCheck>("compute-link");
}

builder.Services.Configure<HostOptions>(host => host.ShutdownTimeout = TimeSpan.FromSeconds(30));
builder.Services.AddHostedService<PostgresSchemaHostedService>();
builder.Services.AddHostedService<SectionFlushWorker>();
builder.Services.AddHostedService<OutboxWorker>();
if (processRole == ServerProcessRole.Api)
{
    builder.Services.AddHostedService<CommandReceiptCleanupWorker>();
    builder.Services.AddHostedService<PostgresRetentionWorker>();
    if (benchmark?.IsReplay != true)
    {
        builder.Services.AddHostedService<PlayerFlushHostedService>();
        builder.Services.AddHostedService<PlayerSimulationHostedService>();
        // 组队讨伐看门狗（总纲 §21.13）：周期逐出 48h 离线成员并对账参与绑定；重启保留检查点。
        builder.Services.AddHostedService<Server.Clean.Social.PartySessionWatchdog>();
        builder.Services.AddHostedService<Server.Clean.Social.DouDiZhuTurnWatchdog>();
        builder.Services.AddHostedService<Server.Clean.Social.ScheduledMailWorker>();
        builder.Services.AddHostedService<AuctionSettlementWorker>();
        builder.Services.AddHostedService(sp => sp.GetRequiredService<ArenaRuntime>());
        builder.Services.AddHostedService<Server.Clean.Leaderboards.LeaderboardSnapshotWorker>();
    }
    builder.Services.AddHostedService<LingtianFlushWorker>();
    // 同一宽限注册表单例兼任 hosted service：停机时立即收尾全部在途宽限条目。
    builder.Services.AddHostedService(sp => sp.GetRequiredService<Server.Clean.DisconnectGraceRegistry>());
    builder.Services.AddHostedService(sp => sp.GetRequiredService<MarketRuntime>());
    if (benchmark?.IsReplay != true)
    {
        builder.Services.AddHostedService(sp => sp.GetRequiredService<MarketBailoutService>());
    }
    builder.Services.AddSingleton(_ =>
    {
        var webRootPath = builder.Environment.WebRootPath ?? Path.Combine(builder.Environment.ContentRootPath, "wwwroot");
        var hotWebRootPath = builder.Configuration["Server:HotWebRootPath"];
        return new HotWebRootFileProvider(hotWebRootPath, webRootPath);
    });
}

var app = builder.Build();
var releaseVersion = typeof(Program).Assembly.GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion ?? "dev";

app.UseApiExceptionHandler();
app.Use(ForwardedHeadersSecurity.CapturePhysicalRemoteIpAsync);
app.UseForwardedHeaders();

app.MapHealthChecks("/healthz", new HealthCheckOptions
{
    Predicate = check => check.Tags.Contains("live"),
    ResponseWriter = (context, report) => WriteHealthResponse(context, report, releaseVersion)
});
app.MapHealthChecks("/readyz", new HealthCheckOptions
{
    Predicate = check => check.Tags.Contains("ready"),
    ResponseWriter = (context, report) => WriteHealthResponse(context, report, releaseVersion)
});

if (processRole == ServerProcessRole.Api)
{
    // 市场入账事件 → 在线玩家钱包失效：成交对手方/退款属主的余额差量
    // 由下一次玩家门内推进经推送带给客户端（DisposeAsync 中解绑）。
    var marketRuntime = app.Services.GetRequiredService<MarketRuntime>();
    var playerRuntimeAdapter = app.Services.GetRequiredService<EcsPlayerRuntimeAdapter>();
    if (opsPanelEnabled) WalletEditEndpoints.Map(app, builder.Configuration["Ops:WalletEditToken"], opsOptions.Token);
    marketRuntime.WalletCredited += playerRuntimeAdapter.NotifyMarketWalletCredited;
    playerRuntimeAdapter.MarketBailout = app.Services.GetRequiredService<MarketBailoutService>();
    app.Services.GetRequiredService<Server.Clean.Social.IActionParticipationRuntime>().WalletChanged +=
        playerRuntimeAdapter.NotifyMarketWalletCredited;
    app.Services.GetRequiredService<Server.Clean.Social.IActionParticipationRuntime>().SessionNaturallyEnded +=
        app.Services.GetRequiredService<Server.Clean.Social.SocialRuntime>().HandleSessionNaturallyEndedAsync;
    var socialRuntime = app.Services.GetRequiredService<Server.Clean.Social.SocialRuntime>();
    socialRuntime.WalletChanged +=
        playerRuntimeAdapter.NotifyMarketWalletCredited;
    playerRuntimeAdapter.IsResidentPartyMember = socialRuntime.IsResidentMember;
    var mailRuntime = app.Services.GetRequiredService<Server.Clean.Social.MailRuntime>();
    var checkinRuntime = app.Services.GetRequiredService<Server.Clean.Checkin.CheckinRuntime>();
    playerRuntimeAdapter.MonthlyCardStateChanged += changedPlayerId =>
    {
        _ = Task.Run(async () =>
        {
            try
            {
                await mailRuntime.PushSummaryAsync(changedPlayerId, CancellationToken.None).ConfigureAwait(false);
                await checkinRuntime.PushSummaryAsync(changedPlayerId, CancellationToken.None).ConfigureAwait(false);
            }
            catch
            {
                // 在线推流失败不影响已提交的月卡事务；玩家重连或打开弹窗时自动对齐。
            }
        });
    };
    // 断线宽限到期后，仍在有人在线的会话名册中的玩家由组队会话常驻（总纲18 §14.6）；
    // 在装配处订阅避免 SocialRuntime 构造依赖环。
    var disconnectGrace = app.Services.GetRequiredService<Server.Clean.DisconnectGraceRegistry>();
    disconnectGrace.Expired += _ => app.Services.GetRequiredService<Server.Clean.Social.SocialRuntime>()
        .ReconcileResidentMembersAsync(CancellationToken.None);

    // 生产镜像把前端构建产物拷入 wwwroot，同时支持宿主机只读热更覆盖层（Server:HotWebRootPath）；
    // 本地开发由 Vite 提供前端，两者均未配置/不存在时不装配静态中间件，避免刷出 WebRootPath 告警。
    var webRootProvider = app.Services.GetRequiredService<HotWebRootFileProvider>();
    var hasWebRoot = webRootProvider.HasAnySource;
    var staticFileOptions = new StaticFileOptions
    {
        FileProvider = hasWebRoot ? webRootProvider : null,
        OnPrepareResponse = ctx =>
        {
            // index.html 为应用入口：禁止一切缓存，保证每次启动加载的都是最新前端。
            if (ctx.File.Name.Equals("index.html", StringComparison.OrdinalIgnoreCase))
            {
                ctx.Context.Response.Headers.CacheControl = "no-cache, no-store, must-revalidate";
                ctx.Context.Response.Headers.Pragma = "no-cache";
                return;
            }
            // /assets/* 为 Vite 内容 hash 产物：文件名即内容指纹，允许永久缓存。
            if (ctx.Context.Request.Path.StartsWithSegments("/assets"))
            {
                ctx.Context.Response.Headers.CacheControl = "public, max-age=31536000, immutable";
                return;
            }
            // 可变静态资源（avatars/emotes/locales/theme.js）与 asset-manifest.json：
            // 必须每次重新校验（ETag/Last-Modified 支撑 304），保证服务端发布即时生效。
            ctx.Context.Response.Headers.CacheControl = "no-cache";
        }
    };
    if (hasWebRoot) app.UseStaticFiles(staticFileOptions);
    // 全局 WS 心跳口径：20s 主动 ping、60s 无回应判定半开断开。
    // 同时作用于 /ws 玩家连接与 /internal/compute-link 节点链路：
    // 60s 容忍窗足以覆盖弱网抖动，又能让 NAT 后半开的计算链路在分钟级内被回收。
    app.UseWebSockets(new WebSocketOptions
    {
        KeepAliveInterval = TimeSpan.FromSeconds(20),
        KeepAliveTimeout = TimeSpan.FromSeconds(60)
    });
    app.UseAuthentication();
    app.UseAuthorization();
    // 限流分区键需要读取认证后的 player_id；因此必须位于认证中间件之后。
    app.UseRateLimiter();

    app.MapGet("/api/v1/meta", (GameDataCatalog gameData) => Results.Ok(new
    {
        service = "daohua",
        version = webRootProvider.ResolveEffectiveVersion(releaseVersion),
        protocolVersion = ProtocolConstants.CurrentVersion,
        schemaVersion = PostgresSchema.Version,
        gameDataVersion = gameData.ContentVersion,
        gameDataFingerprint = gameData.Fingerprint
    }));

    // /api/v1/version 按当前有效版本缓存响应体与弱 ETag；L0 静态热更或回滚切换时自动刷新，确保旧前端 45s 探针即时感知。
    var versionCacheLock = new Lock();
    (string Version, Microsoft.Net.Http.Headers.EntityTagHeaderValue Tag, byte[] Body)? cachedVersionResponse = null;
    app.MapGet("/api/v1/version", (HttpContext context, GameDataCatalog gameData) =>
    {
        var effectiveVersion = webRootProvider.ResolveEffectiveVersion(releaseVersion);
        (string Version, Microsoft.Net.Http.Headers.EntityTagHeaderValue Tag, byte[] Body) current;
        lock (versionCacheLock)
        {
            if (cachedVersionResponse is not { } existing || !string.Equals(existing.Version, effectiveVersion, StringComparison.Ordinal))
            {
                var body = JsonSerializer.SerializeToUtf8Bytes(
                    new ServerVersionDto(effectiveVersion, gameData.Fingerprint, ProtocolConstants.CurrentVersion),
                    ProtocolJson.Options);
                cachedVersionResponse = (effectiveVersion, CatalogHttpCache.ComputeWeakETag(body), body);
            }
            current = cachedVersionResponse.Value;
        }
        return CatalogHttpCache.WriteConditionalJson(context, current.Tag, current.Body, "no-cache, max-age=0, must-revalidate");
    });

    var catalog = app.MapGroup("/api/v1/catalog");
    catalog.MapCatalogGet("/abilities", (GameDataCatalog gameData) =>
    {
        var result = gameData.Abilities.OrderBy(pair => pair.Key, StringComparer.Ordinal)
            .Select(pair => ToAbilityDto(pair.Key, pair.Value)).ToArray();
        return result;
    });
    catalog.MapCatalogGet("/base-attributes", (GameDataCatalog gameData) =>
    {
        return gameData.BaseAttributes!.Anchors;
    });
    catalog.MapCatalogGet("/actions", (GameDataCatalog gameData) =>
    {
        return gameData.Actions.All
            .OrderBy(action => action.Id.Value, StringComparer.Ordinal)
            .Select(action => new
            {
                id = action.Id.Value,
                name = action.Name,
                description = string.Empty,
                type = action.Kind.ToString().ToLowerInvariant(),
                technique = action.Technique,
                durationSeconds = action.DurationSeconds,
                level = action.Level,
                executionKind = action.ExecutionKind switch
                {
                    ActionExecutionKind.CombatEncounter => "combat-encounter",
                    ActionExecutionKind.Travel => "travel",
                    ActionExecutionKind.Dungeon => "dungeon",
                    ActionExecutionKind.Tribulation => "tribulation",
                    _ => "timed"
                },
                combatEncounterId = action.CombatEncounterId,
                hiddenFromCatalog = action.HiddenFromCatalog,
                inputs = action.Inputs.ToDictionary(pair => pair.Key.Value, pair => pair.Value, StringComparer.Ordinal),
                // 底蕴成本比例：逆命丹等特殊配方以「升级所需修为 × 比例」额外扣底蕴，
                // 前端据此展示成本提示，准入与扣除一律由服务端裁决。
                foundationCostRatio = action.FoundationCostRatio,
                yields = action.Yields.Select(entry => new
                {
                    kind = entry.Kind.ToString().ToLowerInvariant(),
                    per = entry.Period == ActionYieldPeriod.PerRepeat ? "repeat" : "second",
                    amount = entry.Amount,
                    ratio = entry.Ratio,
                    percentage = entry.Ratio is not null ? entry.Ratio.Value * 100 : (double?)null,
                    aspect = entry.Aspect?.ToString().ToLowerInvariant(),
                    id = entry.Item?.Value ?? entry.Buff?.BuffId,
                    name = entry.Buff?.Name,
                    durationSeconds = entry.Buff?.DurationSeconds,
                    // Buff 修饰器唯一形状（总纲 §7.9.5.3）：效果通道载荷 + statRatios 通用比率字典。
                    modifiers = entry.Buff is null ? null : new
                    {
                        effects = ProtocolSnapshotMapper.ToBuffEffectsDto(entry.Buff.Effects),
                        statRatios = entry.Buff.StatRatios
                    }
                }).ToArray(),
                availableNodeIds = action.AllowedNodeIds?.OrderBy(value => value, StringComparer.Ordinal).ToArray(),
                excludedNodeIds = action.ExcludedNodeIds?.OrderBy(value => value, StringComparer.Ordinal).ToArray()
            });
    });
    catalog.MapCatalogGet("/items", (GameDataCatalog gameData) =>
    {
        return StaticGameCatalogMapper.Items(gameData);
    });
    catalog.MapCatalogGet("/traits", _ => TraitAwakeningCatalog.Value);
    // 触发条件候选：实际授予的 Buff 以及可观察的护盾状态，命令校验读取同一词表。
    catalog.MapCatalogGet("/buffs", (GameDataCatalog gameData) =>
    {
        return gameData.TriggerBuffs
            .OrderBy(pair => pair.Key, StringComparer.Ordinal)
            .Select(pair => new { buffId = pair.Key, name = pair.Value })
            .ToArray();
    });
    // 触发条件判定规约常量：条数上限与等值容差由领域层单源给出，前端不得另写一份。
    catalog.MapCatalogGet("/triggers", (GameDataCatalog gameData) =>
    {
        return new
        {
            maxTriggersPerList = SkillTriggerEvaluator.MaxTriggersPerList,
            equalTolerance = SkillTriggerEvaluator.EqualTolerance
        };
    });
    catalog.MapCatalogGet("/equipment", (GameDataCatalog gameData) =>
    {
        return StaticGameCatalogMapper.Equipments(gameData);
    });
    catalog.MapCatalogGet("/maps", (GameDataCatalog gameData) =>
    {
        return StaticGameCatalogMapper.Maps(gameData);
    });
    catalog.MapCatalogGet("/encounters", (GameDataCatalog gameData) =>
    {
        return StaticGameCatalogMapper.Encounters(gameData);
    });
    catalog.MapCatalogGet("/dungeons", (GameDataCatalog gameData) =>
    {
        return StaticGameCatalogMapper.Dungeons(gameData);
    });
    catalog.MapCatalogGet("/buildings", (GameDataCatalog gameData) =>
    {
        return StaticGameCatalogMapper.Buildings(gameData);
    });

    // 全图节点公共建筑索引：地图地点详情合并展示玩家建筑；
    // 数据来自注册表读路径（含惰性完工结算），不落任何玩家分段。
    app.MapGet("/api/v1/world/node-buildings", async (ClaimsPrincipal user, NodeBuildingRegistry nodeBuildings, GameDataCatalog gameData, Server.Clean.Social.PostgresZongmenRepository zongmen, CancellationToken ct) =>
    {
        if (!Guid.TryParse(user.FindFirstValue("player_id"), out var playerId)) return Results.Unauthorized();
        var now = DateTimeOffset.UtcNow;
        var own = await zongmen.ResidencesAsync(playerId, now, ct);
        var index = await nodeBuildings.VisibleBuildingsAsync(own.Zongmen?.NodeId, own.Dongfu?.NodeId, now, ct);
        var nowUnixSeconds = now.ToUnixTimeMilliseconds() / 1000d;
        var result = new Dictionary<string, object[]>(StringComparer.Ordinal);
        foreach (var (nodeId, snapshot) in index)
        {
            if (snapshot.Buildings.Count == 0) continue;
            var entries = snapshot.Buildings
                .Select(state => gameData.Buildings.TryGetValue(state.BuildingId, out var definition)
                    ? new
                    {
                        buildingId = state.BuildingId,
                        level = Domain.World.NodeBuildingRules.EffectiveLevel(state, definition, nowUnixSeconds, nodeId),
                        targetLevel = state.TargetLevel
                    }
                    : null)
                .Where(entry => entry is not null)
                .ToArray();
            if (entries.Length > 0) result[nodeId] = entries!;
        }
        return Results.Ok(result);
    }).RequireAuthorization().RequireRateLimiting("command");

    var auth = app.MapGroup("/api/v1/auth");
    auth.MapGet("/client-policy", (PostgresAccountRiskRepository risk, IHelloAdmissionHook admission, HttpContext context) =>
    {
        context.Response.Headers.CacheControl = "no-store";
        // 客户端策略只读进程内注册表快照：注册表在加载/替换时已回写，匿名端点不得每次直连查库。
        var policy = risk.CurrentPolicy;
        return Results.Ok(new { tabGuardEnabled = admission.TabGuardEnabled(policy) });
    }).RequireRateLimiting("auth");
    auth.MapPost("/register", async (RegisterRequest request, IAccountRepository accounts, PostgresAccountRiskRepository risk, AccountRiskRequestContext riskContext, ILoginAdmission loginAdmission, IPlayerRuntime runtime, EcsPlayerRuntimeAdapter adapter, ServerOptions serverOptions, HttpContext context, CancellationToken ct) =>
    {
        AccountRiskSignals signals;
        try { signals = riskContext.Collect(context, request.RiskSignals); }
        catch (ArgumentException)
        {
            await risk.RecordInvalidSignalsAsync("register", null, ct);
            return Results.BadRequest(Problem(400, "INVALID_RISK_SIGNALS", "设备校验信息无效。"));
        }
        var policy = await risk.LoadPolicyAsync(ct);
        var result = await accounts.RegisterAsync(request.Account, request.Password, request.DisplayName, request.InvitationCode, signals, ct, policy);
        if (!result.Success)
            return Results.BadRequest(Problem(400, result.ErrorCode ?? "REGISTRATION_FAILED", result.Message ?? "注册失败。"));
        // 邀请者的注册奖励已随注册事务入账：在线邀请者标记钱包失效并推送入账日志。
        if (result.InviterPlayerId is { } inviterId)
            await adapter.NotifyInvitationRewardAsync(inviterId,
                Server.Clean.Social.InvitationRewards.InviterRewardLogTemplate(
                    Server.Clean.Social.InvitationRewards.MilestoneSignup, result.DisplayName!));
        var registeredPlayerId = result.PlayerId!.Value;
        var wasLoaded = runtime.TryGetLoaded(registeredPlayerId) is not null;
        try
        {
            await runtime.LoadAsync(registeredPlayerId, ct);
            await runtime.FlushAsync(registeredPlayerId, true, ct);
        }
        finally
        {
            if (runtime is EcsPlayerRuntimeAdapter runtimeAdapter)
                await runtimeAdapter.UnloadTransientOfflineIfNeededAsync(registeredPlayerId, wasLoaded);
        }
        var registerEvicted = await loginAdmission.EnforceAsync(
            result.AccountId!.Value, registeredPlayerId, signals, policy, ct, result.Account);
        StampSessionCookie(context, result.SessionToken!, serverOptions.SessionLifetime);
        return Results.Created($"/api/v1/players/{result.PlayerId:D}", new
        {
            result.AccountId,
            result.PlayerId,
            result.Account,
            result.DisplayName,
            result.SequenceId,
            evictedAccounts = registerEvicted
        });
    }).RequireRateLimiting("auth");
    auth.MapPost("/login", async (LoginRequest request, IAccountRepository accounts, PostgresAccountRiskRepository risk, AccountRiskRequestContext riskContext, ILoginAdmission loginAdmission, ServerOptions serverOptions, HttpContext context, CancellationToken ct) =>
    {
        AccountRiskSignals signals;
        try { signals = riskContext.Collect(context, request.RiskSignals); }
        catch (ArgumentException)
        {
            await risk.RecordInvalidSignalsAsync("login", null, ct);
            return Results.BadRequest(Problem(400, "INVALID_RISK_SIGNALS", "设备校验信息无效。"));
        }
        var policy = await risk.LoadPolicyAsync(ct);
        var result = await accounts.LoginAsync(request.Account, request.Password, signals, ct, policy);
        if (!result.Success)
        {
            var status = result.ErrorCode == "INVALID_CREDENTIALS" ? 401 : 403;
            return Results.Json(Problem(status, result.ErrorCode!, result.Message!), statusCode: status);
        }
        var loginEvicted = await loginAdmission.EnforceAsync(
            result.AccountId!.Value, result.PlayerId!.Value, signals, policy, ct, result.Account);
        StampSessionCookie(context, result.SessionToken!, serverOptions.SessionLifetime);
        return Results.Ok(new { result.AccountId, result.PlayerId, result.Account, result.DisplayName, result.SequenceId, evictedAccounts = loginEvicted });
    }).RequireRateLimiting("auth");
    auth.MapPost("/logout", async (IAccountRepository accounts, SessionRegistry sessions, HttpContext context, CancellationToken ct) =>
    {
        var token = SessionAuthenticationDefaults.ReadPresentedToken(context);
        if (!string.IsNullOrWhiteSpace(token))
        {
            await accounts.RevokeSessionAsync(token, ct);
            // 登出即踢线：Cookie 与 Bearer 会话都按本次实际令牌精确关闭其命令通道。
            sessions.CloseByTokenHash(SHA256.HashData(Encoding.UTF8.GetBytes(token)), 1008, "会话已吊销，请重新登录。");
        }
        context.Response.Cookies.Delete(SessionAuthenticationDefaults.CookieName, new CookieOptions { Path = "/", HttpOnly = true, SameSite = SameSiteMode.Lax });
        return Results.NoContent();
    });
    auth.MapPost("/change-password", async (ChangePasswordRequest request, ClaimsPrincipal user, IAccountRepository accounts, SessionRegistry sessions, HttpContext context, CancellationToken ct) =>
    {
        if (!Guid.TryParse(user.FindFirstValue(ClaimTypes.NameIdentifier), out var accountId))
            return Results.Json(Problem(401, "UNAUTHENTICATED", "当前没有有效会话。"), statusCode: 401);
        // 改密吊销其他会话：当前会话令牌哈希作为豁免项传入仓储。
        byte[]? keepTokenHash = null;
        var currentToken = SessionAuthenticationDefaults.ReadPresentedToken(context);
        if (!string.IsNullOrWhiteSpace(currentToken))
            keepTokenHash = SHA256.HashData(Encoding.UTF8.GetBytes(currentToken));
        var result = await accounts.ChangePasswordAsync(accountId, request.CurrentPassword, request.NewPassword, keepTokenHash, ct);
        if (!result.Success)
            return Results.BadRequest(Problem(400, result.ErrorCode ?? "CHANGE_PASSWORD_FAILED", result.Message ?? "密码修改失败。"));
        // 被吊销会话若仍持有 WebSocket（挂机长连接），随吊销同步踢线；当前会话按令牌哈希豁免。
        sessions.CloseByAccountExcept(accountId, keepTokenHash, 1008, "密码已变更，当前连接的会话已被吊销。");
        return Results.NoContent();
    }).RequireAuthorization().RequireRateLimiting("auth");
    auth.MapGet("/session", (ClaimsPrincipal user) =>
    {
        if (user.Identity?.IsAuthenticated != true || !Guid.TryParse(user.FindFirstValue("player_id"), out var playerId))
            return Results.Json(Problem(401, "UNAUTHENTICATED", "当前没有有效会话。"), statusCode: 401);
        return Results.Ok(new
        {
            accountId = user.FindFirstValue(ClaimTypes.NameIdentifier),
            account = user.FindFirstValue(ClaimTypes.Name),
            playerId,
            displayName = user.FindFirstValue("display_name"),
            sequenceId = long.TryParse(user.FindFirstValue("sequence_id"), out var sequenceId) ? sequenceId : 0L
        });
    }).RequireAuthorization().RequireRateLimiting("command");

    // TapTap 授权与一人一号登录
    auth.MapGet("/taptap/url", (
        DaoHua.Server.Clean.TapTap.TapTapAuthService tapAuth,
        DaoHua.Server.Clean.TapTap.TapTapOAuthStateProtector stateProtector,
        HttpContext context,
        string? redirectUri) =>
    {
        if (!tapAuth.IsConfigured)
            return Results.Json(Problem(503, "TAPTAP_NOT_CONFIGURED", "当前环境未配置 TapTap 网页授权凭据。"), statusCode: 503);
        if (!tapAuth.TryResolveAllowedRedirectUri(redirectUri, out var resolvedRedirectUri))
            return Results.BadRequest(Problem(400, "INVALID_REDIRECT_URI", "TapTap 回调地址不在允许白名单内。"));
        var state = stateProtector.IssueStateCookie(context, resolvedRedirectUri);
        var url = tapAuth.BuildAuthorizeUrl(state, resolvedRedirectUri);
        return Results.Ok(new { url, state });
    }).RequireRateLimiting("auth");
    auth.MapGet("/taptap/authorize", (
        DaoHua.Server.Clean.TapTap.TapTapAuthService tapAuth,
        DaoHua.Server.Clean.TapTap.TapTapOAuthStateProtector stateProtector,
        HttpContext context,
        string? redirectUri) =>
    {
        if (!tapAuth.IsConfigured)
            return Results.Redirect("/?login_error=taptap_not_configured");
        if (!tapAuth.TryResolveAllowedRedirectUri(redirectUri, out var resolvedRedirectUri))
            return Results.Redirect("/?login_error=invalid_redirect_uri");
        // 严禁直接回显客户端传入的 state，始终由服务端生成高熵 state 并绑定 HttpOnly Cookie。
        var state = stateProtector.IssueStateCookie(context, resolvedRedirectUri);
        var url = tapAuth.BuildAuthorizeUrl(state, resolvedRedirectUri);
        return Results.Redirect(url);
    }).RequireRateLimiting("auth");
    auth.MapGet("/taptap/callback", async (
        string? code,
        string? state,
        string? error,
        DaoHua.Server.Clean.TapTap.TapTapAuthService tapAuth,
        DaoHua.Server.Clean.TapTap.TapTapOAuthStateProtector stateProtector,
        IAccountRepository accounts,
        PostgresAccountRiskRepository risk,
        AccountRiskRequestContext riskContext,
        ILoginAdmission loginAdmission,
        IPlayerRuntime runtime,
        ServerOptions serverOptions,
        HttpContext context,
        CancellationToken ct) =>
    {
        context.Request.Cookies.TryGetValue(DaoHua.Server.Clean.TapTap.TapTapOAuthStateProtector.CookieName, out var stateCookie);
        DaoHua.Server.Clean.TapTap.TapTapOAuthStateProtector.ClearStateCookie(context);

        if (!string.IsNullOrWhiteSpace(error) || string.IsNullOrWhiteSpace(code))
        {
            return Results.Redirect("/?login_error=taptap_canceled");
        }

        if (!stateProtector.ValidateState(state, stateCookie, out var boundRedirectUri))
        {
            return Results.Redirect("/?login_error=taptap_invalid_state");
        }

        if (!tapAuth.IsConfigured)
        {
            return Results.Redirect("/?login_error=taptap_not_configured");
        }

        AccountRiskSignals signals;
        try { signals = riskContext.Collect(context, null); }
        catch (ArgumentException)
        {
            await risk.RecordInvalidSignalsAsync("login", null, ct);
            return Results.Redirect("/?login_error=INVALID_RISK_SIGNALS");
        }
        var policy = await risk.LoadPolicyAsync(ct);

        var token = await tapAuth.ExchangeCodeForTokenAsync(code, boundRedirectUri, ct);
        if (token is null)
        {
            return Results.Redirect("/?login_error=token_exchange_failed");
        }

        var profile = await tapAuth.GetUserProfileAsync(token, ct);
        if (profile is null || string.IsNullOrWhiteSpace(profile.OpenId))
        {
            return Results.Redirect("/?login_error=profile_fetch_failed");
        }

        var result = await accounts.LoginOrRegisterTapTapAsync(profile.OpenId, profile.Name, signals, ct, policy);
        if (!result.Success)
        {
            return Results.Redirect($"/?login_error={Uri.EscapeDataString(result.ErrorCode ?? "LOGIN_FAILED")}");
        }

        var callbackPlayerId = result.PlayerId!.Value;
        var callbackWasLoaded = runtime.TryGetLoaded(callbackPlayerId) is not null;
        try
        {
            await runtime.LoadAsync(callbackPlayerId, ct);
            await runtime.FlushAsync(callbackPlayerId, true, ct);
        }
        finally
        {
            if (runtime is EcsPlayerRuntimeAdapter runtimeAdapter)
                await runtimeAdapter.UnloadTransientOfflineIfNeededAsync(callbackPlayerId, callbackWasLoaded);
        }

        await loginAdmission.EnforceAsync(
            result.AccountId!.Value, callbackPlayerId, signals, policy, ct, result.Account);
        StampSessionCookie(context, result.SessionToken!, serverOptions.SessionLifetime);
        return Results.Redirect("/?login_success=taptap");
    }).RequireRateLimiting("auth");
    auth.MapPost("/taptap/native-login", async (
        NativeTapTapLoginRequest request,
        DaoHua.Server.Clean.TapTap.TapTapAuthService tapAuth,
        IAccountRepository accounts,
        PostgresAccountRiskRepository risk,
        AccountRiskRequestContext riskContext,
        ILoginAdmission loginAdmission,
        IPlayerRuntime runtime,
        ServerOptions serverOptions,
        HttpContext context,
        CancellationToken ct) =>
    {
        if (string.IsNullOrWhiteSpace(request.Kid) || string.IsNullOrWhiteSpace(request.MacKey))
        {
            return Results.Json(Problem(401, "TAPTAP_INVALID_CREDENTIALS", "缺少 TapTap 原生凭据（kid / macKey）。"), statusCode: 401);
        }

        AccountRiskSignals signals;
        try { signals = riskContext.Collect(context, request.RiskSignals); }
        catch (ArgumentException)
        {
            await risk.RecordInvalidSignalsAsync("login", null, ct);
            return Results.BadRequest(Problem(400, "INVALID_RISK_SIGNALS", "设备校验信息无效。"));
        }

        // 强制向 TapTap 官方服务端验签换取权威 OpenId，绝不信任客户端明文自报 OpenId。
        var profile = await tapAuth.GetUserProfileAsync(
            new DaoHua.Server.Clean.TapTap.TapTapAccessToken(request.Kid.Trim(), "mac", request.MacKey.Trim(), "hmac-sha-1"),
            ct);
        if (profile is null || string.IsNullOrWhiteSpace(profile.OpenId))
        {
            return Results.Json(Problem(401, "TAPTAP_UNAUTHORIZED", "TapTap 凭据验签失败。"), statusCode: 401);
        }
        if (!string.IsNullOrWhiteSpace(request.OpenId)
            && !string.Equals(request.OpenId.Trim(), profile.OpenId, StringComparison.Ordinal))
        {
            return Results.Json(Problem(401, "TAPTAP_OPENID_MISMATCH", "TapTap OpenID 与官方凭据不一致。"), statusCode: 401);
        }

        var policy = await risk.LoadPolicyAsync(ct);
        var resolvedName = !string.IsNullOrWhiteSpace(profile.Name) ? profile.Name : request.Name;
        var result = await accounts.LoginOrRegisterTapTapAsync(profile.OpenId, resolvedName, signals, ct, policy);
        if (!result.Success)
        {
            var status = result.ErrorCode is "INVALID_OPENID" or "TAPTAP_DUPLICATE" ? 400 : 403;
            return Results.Json(Problem(status, result.ErrorCode ?? "LOGIN_FAILED", result.Message ?? "TapTap 登录失败。"), statusCode: status);
        }

        var nativePlayerId = result.PlayerId!.Value;
        var nativeWasLoaded = runtime.TryGetLoaded(nativePlayerId) is not null;
        try
        {
            await runtime.LoadAsync(nativePlayerId, ct);
            await runtime.FlushAsync(nativePlayerId, true, ct);
        }
        finally
        {
            if (runtime is EcsPlayerRuntimeAdapter runtimeAdapter)
                await runtimeAdapter.UnloadTransientOfflineIfNeededAsync(nativePlayerId, nativeWasLoaded);
        }

        var nativeEvicted = await loginAdmission.EnforceAsync(
            result.AccountId!.Value, nativePlayerId, signals, policy, ct, result.Account);
        StampSessionCookie(context, result.SessionToken!, serverOptions.SessionLifetime);
        return Results.Ok(new
        {
            success = true,
            accountId = result.AccountId,
            playerId = result.PlayerId,
            account = result.Account,
            displayName = result.DisplayName,
            sequenceId = result.SequenceId,
            evictedAccounts = nativeEvicted
        });
    }).RequireRateLimiting("auth");
    auth.MapPost("/taptap/bind", async (
        BindTapTapRequest request,
        ClaimsPrincipal user,
        DaoHua.Server.Clean.TapTap.TapTapAuthService tapAuth,
        DaoHua.Server.Clean.TapTap.TapTapOAuthStateProtector stateProtector,
        IAccountRepository accounts,
        HttpContext context,
        CancellationToken ct) =>
    {
        context.Request.Cookies.TryGetValue(DaoHua.Server.Clean.TapTap.TapTapOAuthStateProtector.CookieName, out var stateCookie);
        DaoHua.Server.Clean.TapTap.TapTapOAuthStateProtector.ClearStateCookie(context);

        if (!Guid.TryParse(user.FindFirstValue(ClaimTypes.NameIdentifier), out var accountId))
            return Results.Json(Problem(401, "UNAUTHENTICATED", "当前没有有效会话。"), statusCode: 401);

        if (string.IsNullOrWhiteSpace(request.Code))
            return Results.BadRequest(Problem(400, "MISSING_CODE", "缺少 TapTap 授权码。"));

        if (!stateProtector.ValidateState(request.State, stateCookie, out var boundRedirectUri))
            return Results.BadRequest(Problem(400, "TAPTAP_INVALID_STATE", "TapTap 授权状态校验失败或已过期，请重新发起绑定。"));

        if (!tapAuth.TryResolveAllowedRedirectUri(request.RedirectUri, out var resolvedRedirectUri))
            return Results.BadRequest(Problem(400, "INVALID_REDIRECT_URI", "TapTap 回调地址不在允许白名单内。"));

        if (!string.IsNullOrWhiteSpace(boundRedirectUri)
            && (request.RedirectUri is not null && !string.Equals(boundRedirectUri, resolvedRedirectUri, StringComparison.Ordinal)))
            return Results.BadRequest(Problem(400, "TAPTAP_INVALID_STATE", "TapTap 回调地址与授权会话不一致。"));

        var effectiveRedirectUri = !string.IsNullOrWhiteSpace(boundRedirectUri) ? boundRedirectUri : resolvedRedirectUri;
        var token = await tapAuth.ExchangeCodeForTokenAsync(request.Code, effectiveRedirectUri, ct);
        if (token is null)
            return Results.BadRequest(Problem(400, "TOKEN_EXCHANGE_FAILED", "TapTap 授权码换取凭据失败。"));

        var profile = await tapAuth.GetUserProfileAsync(token, ct);
        if (profile is null || string.IsNullOrWhiteSpace(profile.OpenId))
            return Results.BadRequest(Problem(400, "PROFILE_FETCH_FAILED", "获取 TapTap 用户信息失败。"));

        var ok = await accounts.BindTapTapOpenIdAsync(accountId, profile.OpenId, ct);
        if (!ok)
            return Results.BadRequest(Problem(400, "TAPTAP_ALREADY_BOUND", "该 TapTap 账号已被其他修仙角色绑定，或当前账号已有绑定。"));

        return Results.Ok(new { success = true, openId = profile.OpenId, name = profile.Name });
    }).RequireAuthorization().RequireRateLimiting("auth");

    app.MapGet("/api/v1/world/residences", async (ClaimsPrincipal user,
        Server.Clean.Social.PostgresZongmenRepository zongmen, Server.Clean.IPlayerSimulationClock clock, CancellationToken ct) =>
    {
        if (!Guid.TryParse(user.FindFirstValue("player_id"), out var playerId)) return Results.Unauthorized();
        return Results.Ok(await zongmen.ResidencesAsync(playerId, clock.UtcNow, ct, includeInvitations: true));
    }).RequireAuthorization().RequireRateLimiting("command");

    app.MapGet("/api/v1/zongmen", async (ClaimsPrincipal user, string? search,
        Server.Clean.Social.PostgresZongmenRepository zongmen,
        Server.Clean.Social.OnlinePresenceRegistry presence,
        Server.Clean.IPlayerSimulationClock clock, CancellationToken ct) =>
    {
        if (!Guid.TryParse(user.FindFirstValue("player_id"), out var playerId)) return Results.Unauthorized();
        return Results.Ok(await zongmen.StateAsync(playerId, presence, search ?? "", ct, clock.UtcNow));
    }).RequireAuthorization().RequireRateLimiting("command");

    // 个人洞府总览：名称、挂靠点、动态节点与 24h 搬迁剩余冷却。
    app.MapGet("/api/v1/dongfu", async (ClaimsPrincipal user,
        Server.Clean.Social.PostgresDongfuRepository dongfu,
        Server.Clean.IPlayerSimulationClock clock, CancellationToken ct) =>
    {
        if (!Guid.TryParse(user.FindFirstValue("player_id"), out var playerId)) return Results.Unauthorized();
        return Results.Ok(await dongfu.StateAsync(playerId, clock.UtcNow, ct));
    }).RequireAuthorization().RequireRateLimiting("command");

    // 专属灵田槽位详情：仅允许查询本人洞府或本宗门驻地，返回灵田等级、权限与全部已开垦槽位实时状态。
    app.MapGet("/api/v1/lingtian/slots", async (ClaimsPrincipal user, string? nodeId,
        LingtianRegistry lingtian,
        NodeBuildingRegistry nodeBuildings,
        Server.Clean.Social.PostgresZongmenRepository zongmen,
        Server.Clean.Social.PostgresDongfuRepository dongfu,
        Server.Clean.IPlayerSimulationClock clock, CancellationToken ct) =>
    {
        if (!Guid.TryParse(user.FindFirstValue("player_id"), out var playerId)) return Results.Unauthorized();
        if (string.IsNullOrWhiteSpace(nodeId)) return Results.BadRequest(new { code = "INVALID_NODE", message = "节点标识无效。" });
        var trimmed = nodeId.Trim();
        bool canManage;
        if (DongfuRules.TryResidenceId(trimmed, out var ownerId))
        {
            if (ownerId != playerId) return Results.Forbid();
            var ownDongfu = await dongfu.FindForPlayerAsync(playerId, ct);
            if (ownDongfu is null || ownDongfu.NodeId != trimmed) return Results.NotFound();
            canManage = true;
        }
        else if (ZongmenRules.TryResidenceId(trimmed, out var zongmenId))
        {
            var ownZongmen = await zongmen.FindForPlayerAsync(playerId, ct);
            if (ownZongmen is null || ownZongmen.Disbanded || ownZongmen.NodeId != trimmed) return Results.Forbid();
            canManage = await zongmen.CanManageLingtianAsync(playerId, zongmenId, ct);
        }
        else
        {
            return Results.BadRequest(new { code = "INVALID_NODE", message = "只有宗门驻地与个人洞府支持灵田。" });
        }

        var now = clock.UtcNow;
        var nowUnix = now.ToUnixTimeMilliseconds() / 1000d;
        var buildingLevel = await nodeBuildings.EffectiveBuildingLevelAsync(trimmed, LingtianRules.BuildingId, now, ct);
        var slots = await lingtian.SlotsForAsync(trimmed, buildingLevel, now, ct);
        return Results.Ok(new
        {
            nodeId = trimmed,
            lingtianLevel = buildingLevel,
            recoverySpeedMultiplier = LingtianRules.RecoverySpeedMultiplier(buildingLevel),
            fullRecoveryHours = LingtianRules.FullRecoveryHours(buildingLevel),
            canManageSlots = canManage,
            slots = slots.Select(slot =>
            {
                var (adv, capacity, hourly, nextRecovery) = LingtianRules.AdvanceSlot(slot, buildingLevel, nowUnix);
                var nextTarget = adv.TargetLevel > adv.Level ? adv.TargetLevel : adv.Level + 1;
                return new
                {
                    slotIndex = adv.SlotIndex,
                    itemId = adv.ItemId,
                    actionId = adv.ActionId,
                    level = adv.Level,
                    targetLevel = adv.TargetLevel,
                    contributedAmount = adv.ContributedAmount,
                    upgradeRequiredAmount = LingtianRules.SlotUpgradeCost(nextTarget),
                    nextLevelCapacity = LingtianRules.SlotCapacity(nextTarget),
                    stock = LingtianRules.AvailableIntegerStock(adv.Stock),
                    capacity,
                    hourlyRecovery = hourly,
                    nextRecoveryUnixSeconds = nextRecovery
                };
            }).ToArray()
        });
    }).RequireAuthorization().RequireRateLimiting("command");

    // 邀请总览：本人邀请码 + 被邀请人进度列表；低频拉取，不走 WebSocket 帧。
    app.MapGet("/api/v1/invitation", async (ClaimsPrincipal user, Server.Clean.Social.IInvitationRepository invitations, CancellationToken ct) =>
    {
        if (user.Identity?.IsAuthenticated != true || !Guid.TryParse(user.FindFirstValue("player_id"), out var playerId))
            return Results.Json(Problem(401, "UNAUTHENTICATED", "当前没有有效会话。"), statusCode: 401);
        var overview = await invitations.GetOverviewAsync(playerId, ct);
        if (overview is null) return Results.NotFound(Problem(404, "PLAYER_NOT_FOUND", "玩家不存在。"));
        return Results.Ok(new
        {
            overview.InviteCode,
            InviteeCount = overview.Invitees.Count,
            Invitees = overview.Invitees.Select(row => new
            {
                row.DisplayName,
                row.HighestRealmLevel,
                row.QiRewarded,
                row.FoundationRewarded,
                row.CreatedAt,
            }).ToArray(),
            overview.InvitedByName,
        });
    }).RequireAuthorization().RequireRateLimiting("command");
    Server.Clean.Leaderboards.LeaderboardEndpoints.Map(app);
    Server.Clean.Social.MailEndpoints.Map(app);
    Server.Clean.Social.GuideEndpoints.Map(app);
    Server.Clean.Checkin.CheckinEndpoints.Map(app);
    Server.Clean.Redeem.RedeemEndpoints.Map(app);
    Server.Clean.Social.StickerEndpoints.Map(app);
    ArenaEndpoints.Map(app);

    // 对弈八阶匹配池实时人数快照：纯内存零锁读取，供前端对弈大厅刷新各阶人数与本人排队阶位。
    app.MapGet("/api/v1/doudizhu/queues", (ClaimsPrincipal user, Server.Clean.Social.SocialRuntime social) =>
    {
        if (user.Identity?.IsAuthenticated != true || !Guid.TryParse(user.FindFirstValue("player_id"), out var playerId))
            return Results.Unauthorized();
        return Results.Ok(new
        {
            matchingTier = social.GetDouDiZhuMatchingTier(playerId),
            queueCounts = social.GetDouDiZhuQueueCounts()
        });
    }).RequireAuthorization().RequireRateLimiting("command");



    var players = app.MapGroup("/api/v1/players").RequireAuthorization();
    players.MapGet("/{playerId:guid}", async (Guid playerId, ClaimsPrincipal user, IPlayerRuntime runtime, GameDataCatalog gameData, CancellationToken ct) =>
    {
        if (!IsPlayer(user, playerId)) return Results.Forbid();
        var wasLoaded = runtime.TryGetLoaded(playerId) is not null;
        try
        {
            var snapshot = await runtime.LoadAsync(playerId, ct);
            return Results.Ok(ProtocolSnapshotMapper.ToSnapshot(snapshot, gameData.Fingerprint, gameData));
        }
        finally
        {
            if (runtime is EcsPlayerRuntimeAdapter runtimeAdapter)
                await runtimeAdapter.UnloadTransientOfflineIfNeededAsync(playerId, wasLoaded);
        }
    }).RequireRateLimiting("player-snapshot");
    DuelRecordEndpoints.Map(players);
    SimulatorEndpoints.Map(players);
    CombatStatsEndpoints.Map(players);
    players.MapGet("/{playerId:guid}/traits/awakening/{requestId:guid}", async (Guid playerId, Guid requestId,
        ClaimsPrincipal user, HttpContext context, IPlayerRuntime runtime, CancellationToken ct) =>
    {
        context.Response.Headers.CacheControl = "no-store";
        if (!IsPlayer(user, playerId)) return Results.Forbid();
        if (requestId == Guid.Empty) return Results.BadRequest(Problem(400, "INVALID_REQUEST_ID", "请求标识不能为空。"));
        try
        {
            var confirmed = await runtime.IsTraitAwakeningConfirmedAsync(playerId, requestId, ct);
            return Results.Ok(new { confirmed });
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            return Results.Json(Problem(503, TraitAwakeningCatalog.SettlementUnknown, TraitAwakeningCatalog.SettlementUnknownMessage), statusCode: 503);
        }
    }).RequireRateLimiting("command");
    players.MapPost("/{playerId:guid}/commands", async (Guid playerId, CommandEnvelopeDto request, ClaimsPrincipal user, IPlayerRuntime runtime, GameDataCatalog gameData, CancellationToken ct) =>
    {
        if (!IsPlayer(user, playerId)) return Results.Forbid();
        if (!Guid.TryParse(request.RequestId, out var requestId) || requestId == Guid.Empty || string.IsNullOrWhiteSpace(request.Command)
            || request.Command.Length > 96 || request.ExpectedStateVersion < 0
            || request.Payload.ValueKind is JsonValueKind.Undefined or JsonValueKind.Null)
            return Results.BadRequest(Problem(400, "INVALID_COMMAND", "命令信封无效。"));
        var wasLoaded = runtime.TryGetLoaded(playerId) is not null;
        PlayerCommandResult result;
        try
        {
            result = await runtime.ExecuteAsync(playerId, request.Command, request.Payload, request.ExpectedStateVersion, requestId, ct);
        }
        catch (EconomyCommitOutcomeUnknownException) when (request.Command == TraitAwakeningCatalog.Command)
        {
            return Results.Json(Problem(503, TraitAwakeningCatalog.SettlementUnknown, TraitAwakeningCatalog.SettlementUnknownMessage), statusCode: 503);
        }
        catch (ObjectDisposedException)
        {
            // actor 已随 WebSocket 会话销毁：把释放竞态映射为明确领域错误，而不是 500。
            return Results.Json(Problem(409, "SESSION_CLOSED", "玩家会话已关闭，请重新连接。"), statusCode: 409);
        }
        finally
        {
            if (runtime is EcsPlayerRuntimeAdapter runtimeAdapter)
                await runtimeAdapter.UnloadTransientOfflineIfNeededAsync(playerId, wasLoaded);
        }
        var dto = ToCommandResult(requestId, result, gameData);
        return result.Success
            ? Results.Ok(dto)
            : Results.Json(dto, statusCode: result.Code == "STATE_VERSION_CONFLICT" ? 409 : 400);
    }).RequireRateLimiting("command");
    // 系统商店货架：官价直售与每日/每周限购进度；价格与限购由服务端配表裁决，客户端只读展示。
    players.MapGet("/{playerId:guid}/shop", async (Guid playerId, ClaimsPrincipal user, GameDataCatalog gameData,
        ShopPurchaseRepository shopPurchases, Server.Clean.MonthlyCard.PostgresMonthlyCardRepository monthlyCards,
        IPlayerSimulationClock clock, CancellationToken ct) =>
    {
        if (!IsPlayer(user, playerId)) return Results.Forbid();
        var now = clock.UtcNow;
        var dayIndex = ShopDailyWindow.DayIndexOf(now);
        var weekIndex = ShopWeeklyWindow.WeekIndexOf(now);
        var purchased = await shopPurchases.LoadDailyAsync(playerId, dayIndex, ct);
        var purchasedWeekly = await shopPurchases.LoadWeeklyAsync(playerId, weekIndex, ct);
        var hasMonthlyCard = await monthlyCards.IsActiveAsync(playerId, now, ct);
        var offers = gameData.ShopOffers.All
            .Select(offer => new ShopOfferDto(
                offer.Id,
                offer.ItemId,
                offer.UnitPrice,
                offer.EffectiveDailyLimit(hasMonthlyCard),
                purchased.GetValueOrDefault(offer.Id),
                offer.DailyLimit,
                offer.EffectiveWeeklyLimit(),
                purchasedWeekly.GetValueOrDefault(offer.Id),
                offer.WeeklyLimit))
            .ToArray();
        return Results.Ok(new ShopStateDto(dayIndex, weekIndex, offers, hasMonthlyCard));
    }).RequireRateLimiting("command");
    players.MapGet("/{playerId:guid}/market/orders", async (HttpContext context, Guid playerId, ClaimsPrincipal user, MarketRuntime marketRuntime, MarketBailoutService bailoutService, CancellationToken ct) =>
    {
        if (!IsPlayer(user, playerId)) return Results.Forbid();
        try
        {
            var orders = marketRuntime.GetOrders(new PlayerId(playerId), 100);
            if (orders.Count == 0)
                return CatalogHttpCache.WritePrivatePollingJson(context, Array.Empty<MarketOrderDto>());
            var offers = await bailoutService.GetActiveOfferDtosByPlayerAsync(playerId, ct);
            var rows = orders.Select(order => MarketDtoMapper.ToOrder(
                order,
                offers.TryGetValue(order.OrderId.Value, out var offer) ? offer : null)).ToArray();
            // 议价倒计时依赖每次读取时的 serverNow，必须连同新时间下发。
            if (offers.Count == 0) return CatalogHttpCache.WritePrivatePollingJson(context, rows);
            context.Response.Headers.CacheControl = "private, no-store";
            return Results.Ok(rows);
        }
        catch (InvalidOperationException exception)
        {
            return Results.Json(Problem(503, "MARKET_NOT_READY", exception.Message), statusCode: 503);
        }
    }).RequireRateLimiting("command");
    players.MapGet("/{playerId:guid}/market/npc-offers/summary", async (Guid playerId, ClaimsPrincipal user, MarketBailoutService bailoutService, CancellationToken ct) =>
    {
        if (!IsPlayer(user, playerId)) return Results.Forbid();
        return Results.Ok(await bailoutService.GetOfferSummaryAsync(playerId, ct));
    }).RequireRateLimiting("command");

    players.MapGet("/{playerId:guid}/auction/mine", async (HttpContext context, Guid playerId, ClaimsPrincipal user, AuctionService auction, CancellationToken ct) =>
    {
        if (!IsPlayer(user, playerId)) return Results.Forbid();
        var lots = await auction.GetMineAsync(playerId, ct);
        return CatalogHttpCache.WritePrivatePollingJson(context, lots.Select(lot => MarketDtoMapper.ToAuctionLot(lot, playerId)));
    }).RequireRateLimiting("command");

    var market = app.MapGroup("/api/v1/market");
    var auction = app.MapGroup("/api/v1/auction").RequireAuthorization().RequireRateLimiting("command");
    auction.MapGet("/lots", async (HttpContext context, string? source, ClaimsPrincipal user, AuctionService service, CancellationToken ct) =>
    {
        if (!Guid.TryParse(user.FindFirstValue("player_id"), out var playerId)) return Results.Unauthorized();
        if (source is not ("guild" or "players")) return Results.BadRequest(Problem(400, "INVALID_SOURCE", "拍品来源无效。"));
        var lots = await service.GetActiveLotsAsync(source == "guild", ct);
        return CatalogHttpCache.WritePrivatePollingJson(context, lots.Select(lot => MarketDtoMapper.ToAuctionLot(lot, playerId)));
    });
    auction.MapPost("/lots", async (AuctionCreateRequest request, ClaimsPrincipal user, AuctionService service, CancellationToken ct) =>
    {
        if (!Guid.TryParse(user.FindFirstValue("player_id"), out var playerId)) return Results.Unauthorized();
        try
        {
            var lot = await service.CreateAsync(playerId, request.RequestId, request.AssetId, request.Variant ?? string.Empty,
                request.Quantity, request.StartingPrice, request.DurationHours ?? AuctionRules.DefaultDurationHours, ct);
            return Results.Ok(MarketDtoMapper.ToAuctionLot(lot, playerId));
        }
        catch (DomainException exception) { return Results.BadRequest(Problem(400, exception.Code.ToString().ToUpperInvariant(), exception.Message)); }
        catch (EconomyIdempotencyConflictException) { return Results.Conflict(Problem(409, "IDEMPOTENCY_CONFLICT", "同一次上架不能更改拍品或拍卖条件。")); }
        catch (EconomyInsufficientBalanceException) { return Results.Conflict(Problem(409, "INSUFFICIENT_BALANCE", "资产余额不足。")); }
    });
    auction.MapPost("/lots/{lotId:guid}/bids", async (Guid lotId, AuctionBidRequest request, ClaimsPrincipal user, AuctionService service, CancellationToken ct) =>
    {
        if (!Guid.TryParse(user.FindFirstValue("player_id"), out var playerId)) return Results.Unauthorized();
        try { return Results.Ok(MarketDtoMapper.ToAuctionLot(await service.BidAsync(playerId, lotId, request.Amount, ct), playerId)); }
        catch (DomainException exception) { return Results.BadRequest(Problem(400, exception.Code.ToString().ToUpperInvariant(), exception.Message)); }
        catch (EconomyInsufficientBalanceException) { return Results.Conflict(Problem(409, "INSUFFICIENT_BALANCE", "灵石余额不足。")); }
    });
    market.MapGet("/book", (HttpContext context, string assetId, string? variant, int? depth, MarketRuntime marketRuntime, Domain.GameData.GameDataCatalog gameData) =>
    {
        // 品种与变体口径与挂单一致：幻影品种/异形变体会催生永不回收的幽灵盘口簿（读端点同防线）。
        if (string.IsNullOrWhiteSpace(assetId) || assetId.Length > 128
            || (!gameData.Items.ContainsKey(new ItemId(assetId)) && !gameData.RawEquipments.ContainsKey(assetId)))
            return Results.BadRequest(Problem(400, "INVALID_INSTRUMENT", "市场品种无效。"));
        if (EnhancementRules.ParseLevel(variant ?? string.Empty) is not { } variantLevel
            || variantLevel > EnhancementRules.MaxLevel
            || (variantLevel > 0 && !EnhancementRules.CanEnhance(gameData, assetId)))
            return Results.BadRequest(Problem(400, "INVALID_VARIANT", "市场变体无效。"));
        var instrument = new MarketInstrument(new ItemId(assetId),
            EnhancementRules.KeyFor(new ItemId(assetId), variantLevel).Variant);
        if (!marketRuntime.Owns(instrument)) return Results.Conflict(new { code = "WRONG_PARTITION", partition = marketRuntime.PartitionId });
        try
        {
            var snapshot = marketRuntime.GetBook(instrument, Math.Clamp(depth ?? 20, 1, 200));
            return CatalogHttpCache.WritePrivatePollingJson(context, new MarketBookDto(
                snapshot.Instrument.ItemId.Value,
                string.IsNullOrEmpty(snapshot.Instrument.Variant) ? null : snapshot.Instrument.Variant,
                snapshot.Asks.Select(level => new MarketLevelDto(level.Price, level.Quantity, level.OrderCount)).ToArray(),
                snapshot.Bids.Select(level => new MarketLevelDto(level.Price, level.Quantity, level.OrderCount)).ToArray(),
                snapshot.Version));
        }
        catch (InvalidOperationException exception)
        {
            return Results.Conflict(Problem(409, "MARKET_NOT_READY", exception.Message));
        }
    }).RequireRateLimiting("command");
    market.MapGet("/variants", (HttpContext context, string assetId, MarketRuntime marketRuntime) =>
    {
        if (string.IsNullOrWhiteSpace(assetId) || assetId.Length > 128)
            return Results.BadRequest(Problem(400, "INVALID_INSTRUMENT", "市场品种无效。"));
        try
        {
            // 不做 Owns 前置校验：_books 本身只含本进程分片品种，返回天然是分片局部视图。
            var summaries = marketRuntime.GetVariantSummaries(new ItemId(assetId));
            return CatalogHttpCache.WritePrivatePollingJson(context, summaries.Select(summary => new MarketVariantSummaryDto(
                summary.Variant.Length == 0 ? null : summary.Variant,
                summary.BestAskPrice,
                summary.BestBidPrice)));
        }
        catch (InvalidOperationException exception)
        {
            return Results.Conflict(Problem(409, "MARKET_NOT_READY", exception.Message));
        }
    }).RequireRateLimiting("command");
    market.MapGet("/stats", async (HttpContext context, string? assetId, PostgresMarketRepository marketStore, MarketStatsCache statsCache, CancellationToken ct) =>
    {
        // 行情统计直读 market.item_stats 小表：悬浮行情卡轮询走全表（数百行内），单品种传 assetId 过滤。
        // 全表经 10 秒共享缓存并复用预序列化 JSON + 弱 ETag，行情未变化时直接回 304 免重复分配与传输。
        if (assetId is not null && (assetId.Length == 0 || assetId.Length > 128))
            return Results.BadRequest(Problem(400, "INVALID_INSTRUMENT", "市场品种无效。"));
        var payload = await statsCache.GetPayloadAsync(marketStore, ct);
        if (assetId is null)
            return CatalogHttpCache.WriteConditionalJson(context, payload.ETag, payload.AllStatsJsonUtf8, "private, no-cache");
        return Results.Ok(payload.Rows.Where(row => row.AssetId == assetId).Select(MarketDtoMapper.ToStats).ToArray());
    }).RequireRateLimiting("command");
    market.MapGet("/metrics", (ClaimsPrincipal user, MarketRuntime marketRuntime) =>
    {
        if (user.Identity?.IsAuthenticated != true) return Results.Unauthorized();
        return Results.Ok(marketRuntime.GetMetrics());
    }).RequireAuthorization().RequireRateLimiting("command");
    market.MapPost("/orders", async (MarketOrderRequestDto request, ClaimsPrincipal user, EcsPlayerRuntimeAdapter playerAdapter, Domain.GameData.GameDataCatalog gameData, CancellationToken ct) =>
    {
        if (!Guid.TryParse(user.FindFirstValue("player_id"), out var playerId)
            || !Guid.TryParse(request.OrderId, out var orderId) || orderId == Guid.Empty)
            return Results.BadRequest(Problem(400, "INVALID_ORDER", "订单标识无效。"));
        if (!Guid.TryParse(request.RequestId, out var requestId) || requestId == Guid.Empty)
            return Results.BadRequest(Problem(400, "INVALID_REQUEST_ID", "请求 ID 无效。"));
        if (!Enum.TryParse<MarketSide>(request.Side, true, out var side))
            return Results.BadRequest(Problem(400, "INVALID_SIDE", "订单方向无效。"));
        if (!double.IsFinite(request.Price) || request.Price <= 0 || request.Price != Math.Floor(request.Price)
            || !double.IsFinite(request.Quantity) || request.Quantity <= 0 || request.Quantity != Math.Floor(request.Quantity))
            return Results.BadRequest(Problem(400, "INVALID_ORDER", "订单价格与数量必须为正整数。"));
        var totalNotional = request.Price * request.Quantity;
        if (request.Price > OrderBook.MaxOrderNotional || !double.IsFinite(totalNotional) || totalNotional <= 0 || totalNotional > OrderBook.MaxOrderNotional)
            return Results.BadRequest(Problem(400, "INVALID_ORDER", "订单单价或总金额超出安全上限。"));
        // 品种与变体必须在配表口径内：幻影品种/异形变体会在撮合器催生永不回收的幽灵盘口簿（与 WS market.place 同防线）。
        if (string.IsNullOrWhiteSpace(request.AssetId)
            || (!gameData.Items.ContainsKey(new ItemId(request.AssetId)) && !gameData.RawEquipments.ContainsKey(request.AssetId)))
            return Results.BadRequest(Problem(400, "INVALID_INSTRUMENT", "订单品种不存在。"));
        if (!MarketInstrumentRules.IsTradable(request.AssetId, gameData))
            return Results.BadRequest(Problem(400, "ITEM_NOT_TRADABLE", "该物品不可交易。"));
        if (EnhancementRules.ParseLevel(request.Variant ?? string.Empty) is not { } variantLevel
            || variantLevel > EnhancementRules.MaxLevel
            || (variantLevel > 0 && !EnhancementRules.CanEnhance(gameData, request.AssetId)))
            return Results.BadRequest(Problem(400, "INVALID_VARIANT", "订单变体无效。"));
        var instrument = new MarketInstrument(new ItemId(request.AssetId),
            EnhancementRules.KeyFor(new ItemId(request.AssetId), variantLevel).Variant);
        var minPrice = ReferencePriceRules.CalculateMinimumOrderPrice(request.AssetId, instrument.Variant, gameData);
        if (request.Price < minPrice)
            return Results.BadRequest(Problem(400, "PRICE_BELOW_VENDOR_FLOOR", $"挂单单价不得低于系统回收底价（最低 {minPrice} 灵石）。"));
        try
        {
            var result = await playerAdapter.PlaceMarketOrderAsync(new PlaceOrderRequest(
                new OrderId(orderId),
                new PlayerId(playerId),
                instrument,
                side,
                request.Price,
                request.Quantity,
                DateTimeOffset.UtcNow,
                new IdempotencyKey($"market:{playerId:D}:{orderId:D}")), ct);
            return Results.Ok(MarketDtoMapper.ToPlacement(result));
        }
        catch (DomainException exception) { return Results.BadRequest(Problem(400, exception.Code.ToString().ToUpperInvariant(), exception.Message)); }
        catch (EconomyInsufficientBalanceException) { return Results.Conflict(Problem(409, "INSUFFICIENT_BALANCE", "资产余额不足。")); }
        catch (MarketLeaseLostException exception) { return Results.Conflict(Problem(409, "MARKET_LEASE_LOST", exception.Message)); }
        catch (InvalidOperationException exception) { return Results.Conflict(Problem(409, "MARKET_NOT_READY", exception.Message)); }
    }).RequireAuthorization().RequireRateLimiting("command");
    market.MapDelete("/orders/{orderId:guid}", async (Guid orderId, string assetId, string? variant, ClaimsPrincipal user, EcsPlayerRuntimeAdapter playerAdapter, CancellationToken ct) =>
    {
        if (!Guid.TryParse(user.FindFirstValue("player_id"), out var playerId)) return Results.Unauthorized();
        // 撤单归一化变体到规范 "+N" 键形，防止异形变体在盘口键空间制造幽灵簿；
        // 不校验配表存在性：已下架品种的历史挂单必须仍可撤销。
        if (string.IsNullOrWhiteSpace(assetId) || assetId.Length > 128
            || EnhancementRules.ParseLevel(variant ?? string.Empty) is not { } variantLevel
            || variantLevel > EnhancementRules.MaxLevel)
            return Results.BadRequest(Problem(400, "INVALID_INSTRUMENT", "市场品种无效。"));
        var instrument = new MarketInstrument(new ItemId(assetId),
            EnhancementRules.KeyFor(new ItemId(assetId), variantLevel).Variant);
        try
        {
            var result = await playerAdapter.CancelMarketOrderAsync(
                new OrderId(orderId), new PlayerId(playerId), instrument, $"market-cancel:{playerId:D}:{orderId:D}", ct);
            return Results.Ok(MarketDtoMapper.ToCancellation(result));
        }
        catch (DomainException exception) { return Results.BadRequest(Problem(400, exception.Code.ToString().ToUpperInvariant(), exception.Message)); }
        catch (EconomyInsufficientBalanceException) { return Results.Conflict(Problem(409, "BALANCE_UPDATE_FAILED", "资产退款未能完成。")); }
        catch (MarketLeaseLostException exception) { return Results.Conflict(Problem(409, "MARKET_LEASE_LOST", exception.Message)); }
        catch (InvalidOperationException exception) { return Results.Conflict(Problem(409, "MARKET_NOT_READY", exception.Message)); }
    }).RequireAuthorization().RequireRateLimiting("command");
    market.MapPost("/npc-offers/{orderId:guid}/accept", async (Guid orderId, ClaimsPrincipal user, MarketBailoutService bailoutService, CancellationToken ct) =>
    {
        if (!Guid.TryParse(user.FindFirstValue("player_id"), out var playerId)) return Results.Unauthorized();
        try
        {
            return Results.Ok(await bailoutService.AcceptOfferAsync(playerId, orderId, ct));
        }
        catch (DomainException exception)
        {
            var status = exception.Code == DomainErrorCode.NotFound ? 404
                : exception.Code is DomainErrorCode.Conflict or DomainErrorCode.OwnerOrderExists or DomainErrorCode.Duplicate ? 409
                : 400;
            return Results.Json(Problem(status, exception.Code.ToString().ToUpperInvariant(), exception.Message), statusCode: status);
        }
        catch (InvalidOperationException exception) { return Results.Conflict(Problem(409, "MARKET_NOT_READY", exception.Message)); }
    }).RequireAuthorization().RequireRateLimiting("command");
    market.MapPost("/npc-offers/{orderId:guid}/settle", async (Guid orderId, ClaimsPrincipal user, MarketBailoutService bailoutService, CancellationToken ct) =>
    {
        if (!Guid.TryParse(user.FindFirstValue("player_id"), out var playerId)) return Results.Unauthorized();
        try
        {
            return Results.Ok(await bailoutService.SettleOfferAsync(playerId, orderId, ct));
        }
        catch (DomainException exception)
        {
            var status = exception.Code == DomainErrorCode.NotFound ? 404
                : exception.Code is DomainErrorCode.Conflict or DomainErrorCode.OwnerOrderExists or DomainErrorCode.Duplicate ? 409
                : 400;
            return Results.Json(Problem(status, exception.Code.ToString().ToUpperInvariant(), exception.Message), statusCode: status);
        }
        catch (InvalidOperationException exception) { return Results.Conflict(Problem(409, "MARKET_NOT_READY", exception.Message)); }
    }).RequireAuthorization().RequireRateLimiting("command");
    market.MapPost("/npc-offers/{orderId:guid}/decline", async (Guid orderId, ClaimsPrincipal user, MarketBailoutService bailoutService, CancellationToken ct) =>
    {
        if (!Guid.TryParse(user.FindFirstValue("player_id"), out var playerId)) return Results.Unauthorized();
        try
        {
            await bailoutService.DeclineOfferAsync(playerId, orderId, ct);
            return Results.Ok(new { declined = true });
        }
        catch (DomainException exception)
        {
            var status = exception.Code == DomainErrorCode.NotFound ? 404
                : exception.Code is DomainErrorCode.Conflict or DomainErrorCode.OwnerOrderExists or DomainErrorCode.Duplicate ? 409
                : 400;
            return Results.Json(Problem(status, exception.Code.ToString().ToUpperInvariant(), exception.Message), statusCode: status);
        }
    }).RequireAuthorization().RequireRateLimiting("command");

    app.MapGet("/api/v1/metrics", (ClaimsPrincipal user, IPlayerRuntime playerRuntime, SessionRegistry sessions, MarketRuntime marketRuntime) =>
    {
        if (user.Identity?.IsAuthenticated != true) return Results.Unauthorized();
        return Results.Ok(new
        {
            loadedPlayers = playerRuntime.LoadedCount,
            sessions = sessions.Count,
            market = marketRuntime.GetMetrics()
        });
    }).RequireAuthorization().RequireRateLimiting("command");
    benchmark?.MapEndpoints(app);
    app.Map("/ws", WebSocketEndpoint.HandleAsync).RequireRateLimiting("ws");
    // 计算节点反向拨入链路：节点主动 WebSocket 注册，主服经连接下发冷挂机批次。
    app.Map(Server.Clean.ComputeLinkContract.Path, Server.Clean.ComputeLinkEndpoint.HandleAsync);
    if (opsPanelEnabled)
    {
        app.MapOpsPanel(opsOptions, releaseVersion, startedAt);
        app.Logger.LogWarning("运维面板已启用，访问路径：{Path}", opsOptions.Path);
        // 密码未配置时本进程随机生成，必须在控制台可见一次；已显式配置时不再回显明文。
        if (string.IsNullOrWhiteSpace(builder.Configuration["Ops:Token"]))
            app.Logger.LogWarning("运维面板访问密码（本进程随机生成）：{Token}", opsOptions.Token);
    }
    // 拦截所有未命中当前激活 Ops 路径的 /ops 与 /ops-* 请求，防止落入 SPA fallback 暴露后台入口。
    app.Use(async (context, next) =>
    {
        if (OpsPanel.IsBlockedOpsPath(context.Request.Path, opsOptions, app.Environment.IsDevelopment()))
        {
            context.Response.StatusCode = StatusCodes.Status404NotFound;
            return;
        }
        await next();
    });
    app.MapFallback("/api/{**path}", () => Results.NotFound(Problem(404, "NOT_FOUND", "接口不存在。")));
    if (hasWebRoot) app.MapFallbackToFile("index.html", staticFileOptions);

    // 首次凝成九品金丹全服传音贺道（单例级事件监听，确保同玩家多连接也仅发一条全服传音）。
    var hostPlayerRuntime = app.Services.GetService<IPlayerRuntime>() as EcsPlayerRuntimeAdapter;
    var hostChatRuntime = app.Services.GetService<Server.Clean.Social.ChatRuntime>();
    var hostSessions = app.Services.GetService<SessionRegistry>();
    if (hostPlayerRuntime is not null && hostChatRuntime is not null && hostSessions is not null)
    {
        hostPlayerRuntime.WorldAnnouncementEmitted += async (evPlayerId, evMessage) =>
        {
            try
            {
                var announcement = await hostChatRuntime.SendSystemWorldAnnouncementAsync(evPlayerId, evMessage);
                if (announcement.Status == Server.Clean.Social.ChatSendStatus.Ok)
                    Server.Clean.WebSocketEndpoint.BroadcastChat(hostSessions, announcement);
            }
            catch (Exception ex)
            {
                app.Logger.LogWarning(ex, "九品金丹全服传音贺道发送失败 playerId={PlayerId}", evPlayerId);
            }
        };
    }
}

app.Run();

static ServerProcessRole ResolveProcessRole(string[] args)
{
    var raw = Environment.GetEnvironmentVariable("DAOHUA_PROCESS_ROLE");
    for (var index = 0; index < args.Length - 1; index++)
    {
        if (string.Equals(args[index], "--role", StringComparison.OrdinalIgnoreCase)) raw = args[index + 1];
    }
    return raw?.Trim().ToLowerInvariant() switch
    {
        null or "" or "api" => ServerProcessRole.Api,
        "persistence-worker" => ServerProcessRole.PersistenceWorker,
        _ => throw new InvalidOperationException("DAOHUA_PROCESS_ROLE/--role 只支持 api 或 persistence-worker。")
    };
}

static bool IsPlayer(ClaimsPrincipal principal, Guid playerId) =>
    Guid.TryParse(principal.FindFirstValue("player_id"), out var current) && current == playerId;

static ProblemDetails Problem(int status, string title, string detail) => new()
{
    Status = status,
    Title = title,
    Detail = detail
};

// HTTP 命令回执无会话推送基线可借用，固定全量快照形态；前端按 snapshotForm 分派合并。
static CommandResultDto ToCommandResult(Guid requestId, PlayerCommandResult result, GameDataCatalog gameData) =>
    new(
        requestId.ToString("D"),
        result.Success,
        result.Code,
        result.Message,
        result.Snapshot.StateVersion,
        CommandResultSnapshotForms.Snapshot,
        JsonSerializer.SerializeToElement(ProtocolSnapshotMapper.ToSnapshot(result.Snapshot, gameData.Fingerprint, gameData), ProtocolJson.Options),
        Data: result.Data is not null ? JsonSerializer.SerializeToElement(result.Data, ProtocolJson.Options) : null);

static void StampSessionCookie(HttpContext context, string token, TimeSpan lifetime)
{
    context.Response.Cookies.Append(SessionAuthenticationDefaults.CookieName, token, new CookieOptions
    {
        HttpOnly = true,
        Secure = context.Request.IsHttps,
        SameSite = SameSiteMode.Lax,
        IsEssential = true,
        MaxAge = lifetime,
        Path = "/"
    });
}

static object ToAbilityDto(string id, JsonElement raw)
{
    var node = JsonNode.Parse(raw.GetRawText())!.AsObject();
    node["abilityId"] = id;
    if (node["style"] is JsonValue style)
        node["style"] = style.GetValue<string>() switch { "fiveElements" => "five-elements", _ => style.GetValue<string>() };
    node["manaCost"] ??= 0;
    node["cooldownMilliseconds"] ??= 0;
    node["castMilliseconds"] ??= 0;
    node["flatDamage"] ??= 0;
    node["damageRatio"] ??= 0;
    if (node["targetType"] is JsonValue target)
        node["targetType"] = target.GetValue<string>() switch { "allEnemies" => "all-enemies", "allAllies" => "all-allies", "lowestHitpointsAlly" => "lowest-hp-ally", "randomAllUnits" => "random-all-units", "self" => "self", _ => "enemy" };
    return node;
}

static async Task WriteHealthResponse(HttpContext context, HealthReport report, string version)
{
    context.Response.ContentType = "application/json; charset=utf-8";
    context.Response.Headers.CacheControl = "no-store, no-cache, max-age=0";
    context.Response.Headers.Pragma = "no-cache";
    var status = report.Status == HealthStatus.Healthy ? "ok" : report.Status == HealthStatus.Degraded ? "degraded" : "unhealthy";
    await JsonSerializer.SerializeAsync(context.Response.Body, new
    {
        status,
        service = "daohua",
        version,
        checks = report.Entries.ToDictionary(entry => entry.Key, entry => entry.Value.Status.ToString().ToLowerInvariant(), StringComparer.Ordinal)
    }, ProtocolJson.Options, context.RequestAborted);
}

/// <summary>注册请求体。DisplayName 缺省时服务端回退使用账号名作为初始道号。</summary>
/// <param name="Account">登录账号（3-32 位字母、数字或下划线，大小写不敏感）。</param>
/// <param name="Password">明文密码，仅在传输层出现；服务端 PBKDF2 哈希后入库。</param>
/// <param name="DisplayName">可选初始道号。</param>
/// <param name="InvitationCode">可选邀请码；无效码使注册失败（INVALID_INVITATION_CODE）。</param>
/// <param name="RiskSignals">客户端采集的设备摘要；IP 和主体键由服务端生成。</param>
public sealed record RegisterRequest(string Account, string Password, string? DisplayName = null, string? InvitationCode = null, AccountRiskClientSignals? RiskSignals = null);
/// <summary>登录请求体。</summary>
/// <param name="Account">登录账号。</param>
/// <param name="Password">明文密码，仅用于与服务端哈希比对。</param>
/// <param name="RiskSignals">客户端采集的设备摘要，用于登录账号关联。</param>
public sealed record LoginRequest(string Account, string Password, AccountRiskClientSignals? RiskSignals = null);
/// <summary>修改密码请求体；CurrentPassword 为改密前的身份二次确认，明文仅存在于传输层。</summary>
/// <param name="CurrentPassword">当前密码明文。</param>
/// <param name="NewPassword">新密码明文。</param>
public sealed record ChangePasswordRequest(string CurrentPassword, string NewPassword);
/// <summary>TapTap 账号绑定请求体。</summary>
/// <param name="Code">TapTap OAuth 授权码。</param>
/// <param name="RedirectUri">用于换取凭据的回调重定向地址。</param>
public sealed record BindTapTapRequest(string Code, string? RedirectUri = null, string? State = null);
/// <summary>TapTap 原生 SDK 授权登录请求体。</summary>
public sealed record NativeTapTapLoginRequest(
    string? OpenId = null,
    string? Name = null,
    string? UnionId = null,
    string? Kid = null,
    string? MacKey = null,
    AccountRiskClientSignals? RiskSignals = null);
public sealed record AuctionCreateRequest(Guid RequestId, string AssetId, int Quantity, double StartingPrice, int? DurationHours = null, string? Variant = null);
public sealed record AuctionBidRequest(double Amount);

/// <summary>顶级语句入口的 Program 类型占位，供测试项目引用入口程序集。</summary>
public partial class Program;

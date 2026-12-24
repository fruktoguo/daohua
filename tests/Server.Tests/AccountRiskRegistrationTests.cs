using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;
using Server.Clean;
using Server.Clean.AccountAbuse;
using Xunit;

namespace Server.Tests;

/// <summary>注册风控的真实事务边界：配额、并发、动态开关与拒绝审计。</summary>
[Collection("PostgresIntegration")]
[Trait("Category", "PostgresIntegration")]
public sealed class AccountRiskRegistrationTests
{
    /// <summary>历史代登不能导致跨设备互踢；当前设备仍匹配，换机后旧候选在执行前失效。</summary>
    [Fact]
    public async Task DeviceQuotaFollowsCurrentOwnerWithoutErasingRiskHistory()
    {
        await using var fixture = await OpenRepositoryAsync();
        var risk = new PostgresAccountRiskRepository(fixture.Source, fixture.Registry, fixture.Hasher);
        var old = new AccountRiskSignals(DeviceId: Guid.NewGuid().ToString("D"), PersonKey: $"fp:{Guid.NewGuid():N}");
        var registered = await fixture.Repository.RegisterAsync(UniqueAccount(), "risk-pass-1", null, null, old);
        Assert.True(registered.Success);
        var account = registered.AccountId!.Value;
        var player = registered.PlayerId!.Value;
        var previous = risk.GetDeviceHashes(old);
        var current = risk.GetDeviceHashes(old with { DeviceId = Guid.NewGuid().ToString("D") });
        var other = Guid.NewGuid();
        ValueTask<PostgresAccountRiskRepository.ActiveDeviceAccountsSnapshot> Find(string[] hashes) =>
            risk.FindActiveDeviceAccountsAsync(other, hashes, DateTimeOffset.UtcNow, inMemoryActivePlayerIds: [player]);

        Assert.Empty((await Find(previous)).ActiveOthers);
        Assert.Empty(risk.GetDeviceHashes(old with { DeviceId = null }));
        // 线上已有同时记录设备和指纹的归属，不清库也必须立即消除指纹误踢。
        var fingerprint = fixture.Hasher.HashValue(AccountRiskSignalKind.Person, old.PersonKey!.ToUpperInvariant());
        await risk.SetActiveDeviceAsync(account, [Assert.Single(previous), fingerprint], default);
        Assert.Empty((await Find(current)).ActiveOthers);
        Assert.Equal(player, Assert.Single((await Find(previous)).ActiveOthers).Account.PlayerId);
        await risk.SetActiveDeviceAsync(account, current, default);
        Assert.False(await risk.MatchesActiveDeviceAsync(player, previous, default));
        Assert.Empty((await Find(previous)).AssociatedAccountNames);
        Assert.Equal(player, Assert.Single((await Find(current)).ActiveOthers).Account.PlayerId);
        Assert.True(await risk.MatchesActiveDeviceAsync(player, current, default));
        Assert.Equal(1, await CountAssociatedAccountsAsync(fixture, old, AccountRiskSignalKind.DeviceId));
    }

    /// <summary>已有注册关联的设备不能再次注册，拒绝不会写入第二份账号关联。</summary>
    [Fact]
    public async Task SameDeviceRejectsSecondRegistration()
    {
        await using var fixture = await OpenRepositoryAsync();
        var signals = new AccountRiskSignals(DeviceId: Guid.NewGuid().ToString("N"));

        var first = await fixture.Repository.RegisterAsync(UniqueAccount(), "risk-pass-1", null, null, signals);
        var second = await fixture.Repository.RegisterAsync(UniqueAccount(), "risk-pass-1", null, null, signals);

        Assert.True(first.Success);
        Assert.False(second.Success);
        Assert.Equal(AccountRiskErrorCodes.DeviceAlreadyRegistered, second.ErrorCode);
        Assert.Contains("SEC-D01", second.Message);
        Assert.Equal(1, await CountAssociatedAccountsAsync(fixture, signals, AccountRiskSignalKind.DeviceId));
    }

    /// <summary>同一身份可关联两个不同设备的账号，第三次注册必须拒绝。</summary>
    [Fact]
    public async Task SamePersonRejectsThirdRegistration()
    {
        await using var fixture = await OpenRepositoryAsync();
        var person = Guid.NewGuid().ToString("N");
        var results = new List<AccountRegistrationResult>();
        for (var index = 0; index < 3; index++)
        {
            var signals = new AccountRiskSignals(DeviceId: Guid.NewGuid().ToString("N"), PersonKey: person);
            results.Add(await fixture.Repository.RegisterAsync(UniqueAccount(), "risk-pass-1", null, null, signals));
        }

        Assert.True(results[0].Success);
        Assert.True(results[1].Success);
        Assert.False(results[2].Success);
        Assert.Equal(AccountRiskErrorCodes.PersonAccountLimit, results[2].ErrorCode);
        Assert.Contains("SEC-P01", results[2].Message);
        Assert.Equal(2, await CountAssociatedAccountsAsync(
            fixture, new AccountRiskSignals(PersonKey: person), AccountRiskSignalKind.Person));
    }

    /// <summary>两个请求同时争用尚无关联行的设备时，事务锁保证只有一份注册成功。</summary>
    [Fact]
    public async Task ConcurrentSameDeviceCreatesOnlyOneAccount()
    {
        await using var fixture = await OpenRepositoryAsync();
        var signals = new AccountRiskSignals(DeviceId: Guid.NewGuid().ToString("N"));
        // 两路独立数据源不共享进程内等待门，确实覆盖数据库锁等待后的快照。
        var connectionString = PostgresTestSchema.RequireConnectionString("注册跨连接风控集成测试");
        await using var otherSource = NpgsqlDataSource.Create(connectionString);
        var otherRepository = CreateRepository(otherSource, connectionString, fixture.Registry, fixture.Hasher);
        var start = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var registrations = new[] { fixture.Repository, otherRepository }.Select(repository => Task.Run(async () =>
        {
            await start.Task;
            return await repository.RegisterAsync(UniqueAccount(), "risk-pass-1", null, null, signals);
        })).ToArray();

        start.SetResult();
        var results = await Task.WhenAll(registrations);

        Assert.Single(results, result => result.Success);
        var rejected = Assert.Single(results, result => !result.Success);
        Assert.Equal(AccountRiskErrorCodes.DeviceAlreadyRegistered, rejected.ErrorCode);
        Assert.Equal(1, await CountAssociatedAccountsAsync(fixture, signals, AccountRiskSignalKind.DeviceId));
    }

    /// <summary>运行中关闭设备配置模块后，同配置不同设备的下一次注册立即放行。</summary>
    [Fact]
    public async Task DisabledDeviceConfigModuleStopsApplyingItsQuota()
    {
        await using var fixture = await OpenRepositoryAsync();
        var deviceConfig = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(Guid.NewGuid().ToString("N"))));
        var firstSignals = new AccountRiskSignals(DeviceConfigHash: deviceConfig, DeviceId: Guid.NewGuid().ToString("N"));
        var first = await fixture.Repository.RegisterAsync(UniqueAccount(), "risk-pass-1", null, null, firstSignals);
        Assert.True(first.Success);

        var current = fixture.Registry.Current;
        fixture.Registry.Replace(current with
        {
            Modules = current.Modules.Select(module => module.Id == "deviceConfigHash"
                ? module with { Enabled = false }
                : module).ToArray()
        });
        var secondSignals = firstSignals with { DeviceId = Guid.NewGuid().ToString("N") };
        var second = await fixture.Repository.RegisterAsync(UniqueAccount(), "risk-pass-1", null, null, secondSignals);

        Assert.True(second.Success);
        Assert.DoesNotContain(fixture.Hasher.Hash(secondSignals, fixture.Registry.Current),
            signal => signal.Kind == AccountRiskSignalKind.DeviceConfig);
    }

    /// <summary>缺少设备信号的拒绝也落库，防止无信号绕过尝试在运维审计中消失。</summary>
    [Fact]
    public async Task MissingSignalsStillPersistDenyAudit()
    {
        await using var fixture = await OpenRepositoryAsync();
        var before = await CountMissingSignalDenialsAsync(fixture.Source);

        var result = await fixture.Repository.RegisterAsync(UniqueAccount(), "risk-pass-1", null, null, null);

        Assert.False(result.Success);
        Assert.Equal(AccountRiskErrorCodes.RiskSignalRequired, result.ErrorCode);
        Assert.Equal(before + 1, await CountMissingSignalDenialsAsync(fixture.Source));
    }

    /// <summary>软关联命中复核阈值时仍允许注册，并准确保存复核分数和原因。</summary>
    [Fact]
    public async Task SoftIpRiskPersistsReviewScoreAndReasons()
    {
        await using var fixture = await OpenRepositoryAsync();
        var current = fixture.Registry.Current;
        fixture.Registry.Replace(current with
        {
            RiskThreshold = 80,
            HighRiskAction = "review",
            Modules = current.Modules.Select(module => module.Id switch
            {
                "ipAddress" => module with { Enabled = true, Weight = 85, Threshold = 1 },
                "network" or "browserFingerprint" or "registrationVelocity" => module with { Enabled = false },
                _ => module
            }).ToArray()
        });
        var ip = new System.Net.IPAddress(Guid.NewGuid().ToByteArray()).ToString();
        var first = await fixture.Repository.RegisterAsync(UniqueAccount(), "risk-pass-1", null,
            null, new AccountRiskSignals(DeviceId: Guid.NewGuid().ToString("N"), IpAddress: ip));
        var second = await fixture.Repository.RegisterAsync(UniqueAccount(), "risk-pass-1", null,
            null, new AccountRiskSignals(DeviceId: Guid.NewGuid().ToString("N"), IpAddress: ip));
        Assert.True(first.Success);
        Assert.True(second.Success);

        await using var connection = await fixture.Source.OpenConnectionAsync();
        await using var command = new NpgsqlCommand("""
            SELECT decision, risk_score, reasons::text FROM identity.account_risk_events
            WHERE account_id = $1 AND event_kind = 'register'
            """, connection);
        command.Parameters.Add(new NpgsqlParameter { Value = second.AccountId!.Value });
        await using var reader = await command.ExecuteReaderAsync();
        Assert.True(await reader.ReadAsync());
        Assert.Equal("review", reader.GetString(0));
        Assert.Equal(85, reader.GetInt32(1));
        using var reasons = JsonDocument.Parse(reader.GetString(2));
        Assert.NotEmpty(reasons.RootElement.EnumerateArray());
    }

    private static string UniqueAccount() => $"risk_{Guid.NewGuid():N}"[..24];

    private static async Task<int> CountAssociatedAccountsAsync(
        RiskFixture fixture,
        AccountRiskSignals signals,
        string kind)
    {
        var signal = Assert.Single(fixture.Hasher.Hash(signals, fixture.Registry.Current), value => value.Kind == kind);
        await using var connection = await fixture.Source.OpenConnectionAsync();
        await using var command = new NpgsqlCommand("""
            SELECT count(DISTINCT account_id)
            FROM identity.account_risk_signals
            WHERE signal_kind = $1 AND signal_hash = $2
            """, connection);
        command.Parameters.Add(new NpgsqlParameter { Value = kind });
        command.Parameters.Add(new NpgsqlParameter { Value = signal.Hash });
        return Convert.ToInt32(await command.ExecuteScalarAsync());
    }

    private static async Task<long> CountMissingSignalDenialsAsync(NpgsqlDataSource source)
    {
        await using var connection = await source.OpenConnectionAsync();
        await using var command = new NpgsqlCommand("""
            SELECT count(*) FROM identity.account_risk_events
            WHERE account_id IS NULL AND decision = 'deny' AND error_code = $1
            """, connection);
        command.Parameters.Add(new NpgsqlParameter { Value = AccountRiskErrorCodes.RiskSignalRequired });
        return Convert.ToInt64(await command.ExecuteScalarAsync());
    }

    private static async Task<RiskFixture> OpenRepositoryAsync()
    {
        var connectionString = PostgresTestSchema.RequireConnectionString("注册风控集成测试");
        var source = PostgresTestSchema.GetSharedDataSource(connectionString);
        await PostgresTestSchema.EnsureAsync(source);
        var registry = new AccountRiskPolicyRegistry();
        var hasher = new AccountRiskHasher("account-risk-registration-tests");
        return new RiskFixture(source, CreateRepository(source, connectionString, registry, hasher), registry, hasher);
    }

    private static PostgresAccountRepository CreateRepository(NpgsqlDataSource source, string connectionString,
        AccountRiskPolicyRegistry registry, AccountRiskHasher hasher) => new(
            source, new ServerOptions("test", connectionString, 128, TimeSpan.FromSeconds(1), TimeSpan.FromSeconds(30),
                64, TimeSpan.FromSeconds(1), TimeSpan.FromDays(30), 64 * 1024, 128, 1, 0, EnableSchemaBootstrap: false),
            NullLogger<PostgresAccountRepository>.Instance, new PostgresOutboxRepository(source), registry, hasher,
            PostgresTestSchema.TestPbkdf2Iterations);

    private sealed record RiskFixture(
        NpgsqlDataSource Source,
        PostgresAccountRepository Repository,
        AccountRiskPolicyRegistry Registry,
        AccountRiskHasher Hasher) : IAsyncDisposable
    {
        public ValueTask DisposeAsync() => ValueTask.CompletedTask;
    }
}

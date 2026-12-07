using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;
using Server.Clean;
using Server.Clean.AccountAbuse;
using Xunit;

namespace Server.Tests;

/// <summary>登录签发事务边界：拒绝风险账号时只留下风险审计，不生成成功凭据或事件。</summary>
[Collection("PostgresIntegration")]
[Trait("Category", "PostgresIntegration")]
public sealed class AccountRiskLoginTests
{
    /// <summary>第三个账号争用已有两个关联账号的设备时，登录拒绝不能先签发再吊销会话。</summary>
    [Fact]
    public async Task DeniedLoginDoesNotIssueSessionOrSuccessOutbox()
    {
        var connectionString = PostgresTestSchema.RequireConnectionString("登录风控集成测试");
        var source = PostgresTestSchema.GetSharedDataSource(connectionString);
        await PostgresTestSchema.EnsureAsync(source);
        var options = new ServerOptions(
            "test", connectionString, 128,
            TimeSpan.FromSeconds(1), TimeSpan.FromSeconds(30),
            64, TimeSpan.FromSeconds(1), TimeSpan.FromDays(30),
            64 * 1024, 128, 1, 0, EnableSchemaBootstrap: false);
        var repository = new PostgresAccountRepository(
            source, options, NullLogger<PostgresAccountRepository>.Instance, new PostgresOutboxRepository(source),
            new AccountRiskPolicyRegistry(), new AccountRiskHasher("account-risk-login-tests"),
            PostgresTestSchema.TestPbkdf2Iterations);
        var accounts = Enumerable.Range(0, 3).Select(_ => $"risklogin_{Guid.NewGuid():N}"[..24]).ToArray();
        var registrations = new List<AccountRegistrationResult>();
        foreach (var account in accounts)
        {
            var registration = await repository.RegisterAsync(account, "risk-pass-1", null,
                null, new AccountRiskSignals(DeviceId: Guid.NewGuid().ToString("N")));
            Assert.True(registration.Success);
            registrations.Add(registration);
        }

        var sharedDevice = new AccountRiskSignals(DeviceId: Guid.NewGuid().ToString("N"));
        Assert.True((await repository.LoginAsync(accounts[0], "risk-pass-1", sharedDevice)).Success);
        Assert.True((await repository.LoginAsync(accounts[1], "risk-pass-1", sharedDevice)).Success);
        var rejectedAccountId = registrations[2].AccountId!.Value;
        var before = await ReadLoginEffectsAsync(source, rejectedAccountId);

        var rejected = await repository.LoginAsync(accounts[2], "risk-pass-1", sharedDevice);

        Assert.False(rejected.Success);
        Assert.Equal(AccountRiskErrorCodes.PersonAccountLimit, rejected.ErrorCode);
        Assert.Null(rejected.SessionToken);
        var after = await ReadLoginEffectsAsync(source, rejectedAccountId);
        Assert.Equal(before.Sessions, after.Sessions);
        Assert.Equal(before.SuccessEvents, after.SuccessEvents);
        Assert.Equal(before.Denials + 1, after.Denials);
    }

    /// <summary>同键握手等待前驱租约时不占数据库连接；取消等待后同键仍可重新申请。</summary>
    [Fact]
    public async Task ContendingHandshakeWaitsBeforeCheckoutAndCancellationReleasesItsWait()
    {
        var connectionString = PostgresTestSchema.RequireConnectionString("握手风控等待集成测试");
        var shared = PostgresTestSchema.GetSharedDataSource(connectionString);
        await PostgresTestSchema.EnsureAsync(shared);
        var oneConnection = new NpgsqlConnectionStringBuilder(connectionString) { MaxPoolSize = 1 };
        await using var source = NpgsqlDataSource.Create(oneConnection.ConnectionString);
        var policy = AccountRiskPolicy.Default;
        var registry = new AccountRiskPolicyRegistry();
        var hasher = new AccountRiskHasher("account-risk-wait-tests");
        var risk = new PostgresAccountRiskRepository(source, registry, hasher);
        var account = new PostgresAccountRepository(source, new ServerOptions(
            "test", connectionString, 128, TimeSpan.FromSeconds(1), TimeSpan.FromSeconds(30), 64,
            TimeSpan.FromSeconds(1), TimeSpan.FromDays(30), 64 * 1024, 128, 1, 0, EnableSchemaBootstrap: false),
            NullLogger<PostgresAccountRepository>.Instance, new PostgresOutboxRepository(source), registry, hasher,
            PostgresTestSchema.TestPbkdf2Iterations);
        var signals = new AccountRiskSignals(DeviceId: Guid.NewGuid().ToString("N"));
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(10));
        var token = timeout.Token;
        var registered = await account.RegisterAsync($"riskwait_{Guid.NewGuid():N}"[..24], "risk-pass-1", null, null, signals, token, policy);
        Assert.True(registered.Success);
        using var first = await PostgresAccountRiskRepository.AcquireSignalLeaseAsync(
            source, hasher.Hash(signals, policy), policy, registration: false, token);
        using var cancelWait = CancellationTokenSource.CreateLinkedTokenSource(token);
        var awaitingSignal = risk.ObserveLoginAsync(registered.AccountId!.Value, signals, cancelWait.Token, policy, "handshake").AsTask();
        await using (var stillAvailable = await source.OpenConnectionAsync(token))
        {
            Assert.False(awaitingSignal.IsCompleted);
            await cancelWait.CancelAsync();
            await Assert.ThrowsAnyAsync<OperationCanceledException>(() => awaitingSignal);
        }
        first!.Dispose();
        Assert.True((await risk.ObserveLoginAsync(registered.AccountId.Value, signals, token, policy, "handshake")).Allowed);
    }

    /// <summary>同批的审计插入失败时，先执行的关联写入也不能提交。</summary>
    [Fact]
    public async Task FailedHandshakeAuditRollsBackSignalWrite()
    {
        var connectionString = PostgresTestSchema.RequireConnectionString("握手审计原子性集成测试");
        var source = PostgresTestSchema.GetSharedDataSource(connectionString);
        await PostgresTestSchema.EnsureAsync(source);
        var registry = new AccountRiskPolicyRegistry();
        var hasher = new AccountRiskHasher("account-risk-batch-tests");
        var account = new PostgresAccountRepository(source, new ServerOptions(
            "test", connectionString, 128, TimeSpan.FromSeconds(1), TimeSpan.FromSeconds(30), 64,
            TimeSpan.FromSeconds(1), TimeSpan.FromDays(30), 64 * 1024, 128, 1, 0, EnableSchemaBootstrap: false),
            NullLogger<PostgresAccountRepository>.Instance, new PostgresOutboxRepository(source), registry, hasher,
            PostgresTestSchema.TestPbkdf2Iterations);
        var initial = new AccountRiskSignals(DeviceId: Guid.NewGuid().ToString("N"));
        var registered = await account.RegisterAsync($"riskbatch_{Guid.NewGuid():N}"[..24], "risk-pass-1", null, null, initial);
        Assert.True(registered.Success);
        var newSignals = new AccountRiskSignals(DeviceId: Guid.NewGuid().ToString("N"));
        var accountId = registered.AccountId!.Value;
        var risk = new PostgresAccountRiskRepository(source, registry, hasher);
        var rejectedWrite = await Assert.ThrowsAsync<PostgresException>(() => risk.ObserveLoginAsync(accountId, newSignals,
            policySnapshot: AccountRiskPolicy.Default, eventKind: "invalid_event").AsTask());
        Assert.Equal(PostgresErrorCodes.CheckViolation, rejectedWrite.SqlState);
        await using var verify = source.CreateCommand("""
            SELECT EXISTS(SELECT 1 FROM identity.account_risk_signals WHERE account_id = $1 AND signal_hash = $2)
            """);
        var signal = Assert.Single(hasher.Hash(newSignals, AccountRiskPolicy.Default));
        verify.Parameters.AddWithValue(accountId);
        verify.Parameters.AddWithValue(signal.Hash);
        Assert.Equal(false, await verify.ExecuteScalarAsync());
    }

    /// <summary>热门 IP 不等另一路共享事务；已有提示失效时仍按库中实际关联数评分。</summary>
    [Fact]
    public async Task SaturatedSourceUsesSharedLockButStillReadsCurrentScore()
    {
        var connectionString = PostgresTestSchema.RequireConnectionString("热门来源风控集成测试");
        var source = PostgresTestSchema.GetSharedDataSource(connectionString);
        await PostgresTestSchema.EnsureAsync(source);
        var registry = new AccountRiskPolicyRegistry();
        var hasher = new AccountRiskHasher("account-risk-saturated-ip-tests");
        var repository = new PostgresAccountRepository(source, new ServerOptions(
            "test", connectionString, 128, TimeSpan.FromSeconds(1), TimeSpan.FromSeconds(30), 64,
            TimeSpan.FromSeconds(1), TimeSpan.FromDays(30), 64 * 1024, 128, 1, 0, EnableSchemaBootstrap: false),
            NullLogger<PostgresAccountRepository>.Instance, new PostgresOutboxRepository(source), registry, hasher,
            PostgresTestSchema.TestPbkdf2Iterations);
        var risk = new PostgresAccountRiskRepository(source, registry, hasher);
        var policy = AccountRiskPolicy.Default;
        const string ip = "192.0.2.213";
        var accounts = new List<(Guid Id, string Device)>();
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(10));
        var token = timeout.Token;
        for (var i = 0; i < 5; i++)
        {
            var device = Guid.NewGuid().ToString("N");
            var registered = await repository.RegisterAsync($"riskip_{Guid.NewGuid():N}"[..24], "risk-pass-1", null, null,
                new AccountRiskSignals(DeviceId: device), token, policy);
            Assert.True(registered.Success);
            accounts.Add((registered.AccountId!.Value, device));
            if (i < 4)
                await risk.ObserveLoginAsync(accounts[i].Id, new(DeviceId: device, IpAddress: ip), token, policy, "handshake");
        }

        var ipHash = Assert.Single(hasher.Hash(new(IpAddress: ip), policy)).Hash;
        var subject = accounts[4];
        await using var connection = await source.OpenConnectionAsync(token);
        await using (var transaction = await connection.BeginTransactionAsync(token))
        {
            await using var hold = new NpgsqlCommand("SELECT pg_advisory_xact_lock_shared(hashtextextended($1, 0))", connection, transaction);
            hold.Parameters.AddWithValue($"{AccountRiskSignalKind.Ip}:{ipHash}");
            await hold.ExecuteNonQueryAsync(token);
            var observed = await risk.ObserveLoginAsync(subject.Id, new(DeviceId: subject.Device, IpAddress: ip), token, policy, "handshake");
            Assert.True(observed.Allowed);
            Assert.Equal(40, observed.RiskScore);
        }
        await using (var removeOnlyFixture = new NpgsqlCommand("""
            DELETE FROM identity.account_risk_signals WHERE account_id = ANY($1) AND signal_kind = $2 AND signal_hash = $3
            """, connection))
        {
            removeOnlyFixture.Parameters.AddWithValue(accounts.Take(4).Select(account => account.Id).ToArray());
            removeOnlyFixture.Parameters.AddWithValue(AccountRiskSignalKind.Ip);
            removeOnlyFixture.Parameters.AddWithValue(ipHash);
            Assert.Equal(4, await removeOnlyFixture.ExecuteNonQueryAsync(token));
        }
        var after = await risk.ObserveLoginAsync(subject.Id, new(DeviceId: subject.Device, IpAddress: ip), token, policy, "handshake");
        Assert.Equal(0, after.RiskScore);
    }

    private static async Task<(long Sessions, long SuccessEvents, long Denials)> ReadLoginEffectsAsync(
        NpgsqlDataSource source, Guid accountId)
    {
        await using var connection = await source.OpenConnectionAsync();
        await using var command = new NpgsqlCommand("""
            SELECT
              (SELECT count(*) FROM identity.auth_sessions WHERE account_id = $1),
              (SELECT count(*) FROM platform.integration_outbox WHERE aggregate_id = $1 AND event_type = 'auth.account.login'),
              (SELECT count(*) FROM identity.account_risk_events WHERE account_id = $1 AND event_kind = 'login' AND decision = 'deny')
            """, connection);
        command.Parameters.AddWithValue(accountId);
        await using var reader = await command.ExecuteReaderAsync();
        Assert.True(await reader.ReadAsync());
        return (reader.GetInt64(0), reader.GetInt64(1), reader.GetInt64(2));
    }
}

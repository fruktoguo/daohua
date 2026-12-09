using System.Security.Cryptography;
using System.Text;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;
using Server.Clean;
using Server.Clean.AccountAbuse;
using Xunit;

namespace Server.Tests;

/// <summary>
/// identity.accounts 认证仓库级回归：注册/登录之外重点覆盖改密链路——
/// 旧密码校验、新密码约束、改密后其他会话吊销与当前会话豁免。依赖 DAOHUA_MARKET_TEST_CONNECTION 指向的专用库。
/// </summary>
[Collection("PostgresIntegration")]
[Trait("Category", "PostgresIntegration")]
public sealed class AccountAuthTests
{
    /// <summary>当前密码错误时改密被拒绝，且原密码仍可正常登录。</summary>
    [Fact]
    public async Task ChangePasswordRejectsWrongCurrentPassword()
    {
        var (source, repository) = await OpenRepositoryAsync();
        var account = UniqueAccount();
        var registered = await repository.RegisterAsync(account, "old-pass-1", null, null, new AccountRiskSignals(DeviceId: account));
        Assert.True(registered.Success);

        var result = await repository.ChangePasswordAsync(
            registered.AccountId!.Value, "wrong-pass", "new-pass-2", keepSessionTokenHash: null);

        Assert.False(result.Success);
        Assert.Equal("INVALID_CREDENTIALS", result.ErrorCode);
        var relogin = await repository.LoginAsync(account, "old-pass-1", new AccountRiskSignals(DeviceId: account));
        Assert.True(relogin.Success);
    }

    /// <summary>新密码不满足长度约束时直接拒绝，不触碰既有凭据。</summary>
    [Fact]
    public async Task ChangePasswordRejectsInvalidNewPassword()
    {
        var (source, repository) = await OpenRepositoryAsync();
        var account = UniqueAccount();
        var registered = await repository.RegisterAsync(account, "old-pass-1", null, null, new AccountRiskSignals(DeviceId: account));
        Assert.True(registered.Success);

        var result = await repository.ChangePasswordAsync(
            registered.AccountId!.Value, "old-pass-1", "abc", keepSessionTokenHash: null);

        Assert.False(result.Success);
        Assert.Equal("INVALID_PASSWORD", result.ErrorCode);
    }

    /// <summary>
    /// 改密成功后：旧密码登录失败、新密码可登录；
    /// 未豁免的存活会话被吊销，keepSessionTokenHash 指向的当前会话继续有效。
    /// </summary>
    [Fact]
    public async Task ChangePasswordRevokesOtherSessionsAndKeepsCurrent()
    {
        var (source, repository) = await OpenRepositoryAsync();
        var account = UniqueAccount();
        var registered = await repository.RegisterAsync(account, "old-pass-1", null, null, new AccountRiskSignals(DeviceId: account));
        Assert.True(registered.Success);
        var firstToken = registered.SessionToken!;
        var secondLogin = await repository.LoginAsync(account, "old-pass-1", new AccountRiskSignals(DeviceId: account));
        Assert.True(secondLogin.Success);
        var secondToken = secondLogin.SessionToken!;

        var keepHash = SHA256.HashData(Encoding.UTF8.GetBytes(firstToken));
        var result = await repository.ChangePasswordAsync(
            registered.AccountId!.Value, "old-pass-1", "new-pass-2", keepHash);

        Assert.True(result.Success);
        Assert.NotNull(await repository.ValidateSessionAsync(firstToken));
        Assert.Null(await repository.ValidateSessionAsync(secondToken));
        Assert.False((await repository.LoginAsync(account, "old-pass-1", new AccountRiskSignals(DeviceId: account))).Success);
        Assert.True((await repository.LoginAsync(account, "new-pass-2", new AccountRiskSignals(DeviceId: account))).Success);
    }

    /// <summary>运维只读查询能正确关联玩家的真实登录名与角色自增序号。</summary>
    [Fact]
    public async Task OpsStorageInsights_GetPlayerIdentities_RetrievesLoginAndSeq()
    {
        var (source, repository) = await OpenRepositoryAsync();
        var account = UniqueAccount();
        var registered = await repository.RegisterAsync(account, "test-pass-1", null, null, new AccountRiskSignals(DeviceId: account));
        Assert.True(registered.Success);

        var insights = new Server.Clean.Ops.OpsStorageInsights(source);
        var identities = await insights.GetPlayerIdentitiesAsync([registered.PlayerId!.Value]);

        Assert.True(identities.TryGetValue(registered.PlayerId.Value, out var info));
        Assert.Equal(account, info.LoginName);
        Assert.True(info.PlayerSeq > 0);
    }

    /// <summary>新建账号 is_bot 默认 false，标记为 true 后 ValidateSessionAsync 必须透传 IsBot。</summary>
    [Fact]
    public async Task IsBotDefaultsToFalseAndPropagatesToSessionIdentity()
    {
        var (source, repository) = await OpenRepositoryAsync();
        var account = UniqueAccount();
        var registered = await repository.RegisterAsync(account, "bot-pass-1", null, null, new AccountRiskSignals(DeviceId: account));
        Assert.True(registered.Success);

        var normalIdentity = await repository.ValidateSessionAsync(registered.SessionToken!);
        Assert.NotNull(normalIdentity);
        Assert.False(normalIdentity!.IsBot);

        await using (var conn = await source.OpenConnectionAsync())
        {
            await using var cmd = new NpgsqlCommand("UPDATE identity.accounts SET is_bot = true WHERE account_id = $1", conn);
            cmd.Parameters.Add(new NpgsqlParameter { Value = registered.AccountId!.Value });
            Assert.Equal(1, await cmd.ExecuteNonQueryAsync());
        }

        // 重新登录签发新令牌绕开旧令牌短缓存，确认 ValidateSessionAsync 读取最新 a.is_bot。
        var botLogin = await repository.LoginAsync(account, "bot-pass-1", new AccountRiskSignals(DeviceId: account));
        Assert.True(botLogin.Success);
        var botIdentity = await repository.ValidateSessionAsync(botLogin.SessionToken!);
        Assert.NotNull(botIdentity);
        Assert.True(botIdentity!.IsBot);
    }

    /// <summary>默认公开构造函数必须保持 600,000 次 PBKDF2-SHA512 基线，不能被测试加速参数影响。</summary>
    [Fact]
    public void DefaultConstructorUses600kPbkdf2Iterations()
    {
        var connectionString = PostgresTestSchema.RequireConnectionString("默认 PBKDF2 基线校验");
        var source = PostgresTestSchema.GetSharedDataSource(connectionString);
        var options = new ServerOptions(
            "test", connectionString, 128,
            TimeSpan.FromSeconds(1), TimeSpan.FromSeconds(30),
            64, TimeSpan.FromSeconds(1), TimeSpan.FromDays(30),
            64 * 1024, 128, 1, 0, EnableSchemaBootstrap: false);
        var repository = new PostgresAccountRepository(
            source, options, NullLogger<PostgresAccountRepository>.Instance, new PostgresOutboxRepository(source),
            new AccountRiskPolicyRegistry(), new AccountRiskHasher("baseline-check"));
        Assert.Equal(600_000, repository.Pbkdf2Iterations);
    }

    /// <summary>超长密码早退防 PBKDF2 放大，TapTap OpenID 特殊字符清洗为合法账号名，且禁用/机器人账号禁止绑定 OpenID。</summary>
    [Fact]
    public async Task OversizedPasswordsAndTapTapOpenIdSanitizationAreEnforced()
    {
        var (source, repository) = await OpenRepositoryAsync();
        var account = UniqueAccount();
        var signals = new AccountRiskSignals(DeviceId: account);
        var registered = await repository.RegisterAsync(account, "valid-pass-1", null, null, signals);
        Assert.True(registered.Success);

        var oversized = new string('x', 129);
        var overLogin = await repository.LoginAsync(account, oversized, signals);
        Assert.False(overLogin.Success);
        Assert.Equal("INVALID_CREDENTIALS", overLogin.ErrorCode);

        var overChange = await repository.ChangePasswordAsync(registered.AccountId!.Value, oversized, "valid-pass-2", null);
        Assert.False(overChange.Success);
        Assert.Equal("INVALID_CREDENTIALS", overChange.ErrorCode);

        var badNewPw = await repository.ChangePasswordAsync(registered.AccountId!.Value, "valid-pass-1", "bad\0pass", null);
        Assert.False(badNewPw.Success);
        Assert.Equal("INVALID_PASSWORD", badNewPw.ErrorCode);

        var overOpenId = await repository.LoginOrRegisterTapTapAsync(new string('t', 129), "道友测试", signals);
        Assert.False(overOpenId.Success);
        Assert.Equal("INVALID_OPENID", overOpenId.ErrorCode);

        var specialOpenId = $"tap-id/+{Guid.NewGuid():N}==";
        var tapLogin = await repository.LoginOrRegisterTapTapAsync(specialOpenId, "太初测试客", new AccountRiskSignals(DeviceId: $"tap_{Guid.NewGuid():N}"));
        Assert.True(tapLogin.Success);
        Assert.Matches("^[a-z0-9_]{3,32}$", tapLogin.Account!);

        Assert.False(await repository.BindTapTapOpenIdAsync(registered.AccountId.Value, new string('b', 129)));
        Assert.False(await repository.BindTapTapOpenIdAsync(registered.AccountId.Value, "bad\0openid"));

        await using (var conn = await source.OpenConnectionAsync())
        {
            await using var disableCmd = new NpgsqlCommand("UPDATE identity.accounts SET is_bot = true WHERE account_id = $1", conn);
            disableCmd.Parameters.Add(new NpgsqlParameter { Value = registered.AccountId.Value });
            await disableCmd.ExecuteNonQueryAsync();
        }
        Assert.False(await repository.BindTapTapOpenIdAsync(registered.AccountId.Value, $"bind_{Guid.NewGuid():N}"));
    }

    private static string UniqueAccount() => $"pwtest_{Guid.NewGuid():N}"[..16];

    private static async Task<(NpgsqlDataSource Source, PostgresAccountRepository Repository)> OpenRepositoryAsync()
    {
        var connectionString = PostgresTestSchema.RequireConnectionString("账号认证仓库集成测试");
        var source = PostgresTestSchema.GetSharedDataSource(connectionString);
        await PostgresTestSchema.EnsureAsync(source);
        var options = new ServerOptions(
            "test", connectionString, 128,
            TimeSpan.FromSeconds(1), TimeSpan.FromSeconds(30),
            64, TimeSpan.FromSeconds(1), TimeSpan.FromDays(30),
            64 * 1024, 128, 1, 0, EnableSchemaBootstrap: false);
        return (source, new PostgresAccountRepository(
            source, options, NullLogger<PostgresAccountRepository>.Instance, new PostgresOutboxRepository(source),
            new AccountRiskPolicyRegistry(), new AccountRiskHasher("account-auth-tests"),
            PostgresTestSchema.TestPbkdf2Iterations));
    }
}

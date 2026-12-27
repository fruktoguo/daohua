using Microsoft.Extensions.Configuration;
using Npgsql;
using Server.Clean;
using Xunit;

namespace Server.Tests;

public sealed class ServerOptionsTests
{
    [Fact]
    public void OnlyTheApiDefaultsToPreparedStatementsAndHonorsExplicitDriverSettings()
    {
        const string raw = "Host=localhost;Database=game;Maximum Pool Size=17;Command Timeout=11";
        var api = ServerOptions.From(new ConfigurationBuilder().AddInMemoryCollection(
            new Dictionary<string, string?> { ["Storage:ConnectionString"] = raw }).Build());
        var settings = new NpgsqlConnectionStringBuilder(api.BuildRuntimeConnectionString());
        Assert.Equal(64, settings.MaxAutoPrepare);
        Assert.Equal(3, settings.AutoPrepareMinUsages);
        Assert.Equal(17, settings.MaxPoolSize);
        Assert.Equal(11, settings.CommandTimeout);
        Assert.Equal(raw, (api with { ProcessRole = ServerProcessRole.PersistenceWorker }).BuildRuntimeConnectionString());

        // 驱动还接受无空格的键名。显式的 0 必须与未配置区分开。
        var disabled = api with { ConnectionString = raw + ";MaxAutoPrepare=0" };
        Assert.Equal(disabled.ConnectionString, disabled.BuildRuntimeConnectionString());
        var tuned = api with { ConnectionString = raw + ";Max Auto Prepare=10;Auto Prepare Min Usages=7" };
        Assert.Equal(tuned.ConnectionString, tuned.BuildRuntimeConnectionString());
        var threshold = api with { ConnectionString = raw + ";AutoPrepareMinUsages=8" };
        Assert.Equal(8, new NpgsqlConnectionStringBuilder(threshold.BuildRuntimeConnectionString()).AutoPrepareMinUsages);
    }
}

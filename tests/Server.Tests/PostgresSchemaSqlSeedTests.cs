using System.IO;
using Domain.Persistence;
using Server.Clean;
using Xunit;

namespace Server.Tests;

/// <summary>
/// 空库直建守护:PostgresSchema.Sql 尾部必须为当前 <see cref="PostgresSchema.Version"/> 携带版本种子行。
/// 版本推进时若只改 Version 常量与 migrations/ 而漏改 Sql 种子,全新空库启动会在
/// PostgresSchemaBootstrap.VerifyAsync fail-fast(2026-10-27 容量门禁 tmpfs 空库实测回归);
/// 存量库靠迁移链推进不会暴露,故以此纯文本断言锚定两者的同步耦合。
/// </summary>
public sealed class PostgresSchemaSqlSeedTests
{
    [Fact]
    public void Sql_SeedsCurrentSchemaVersion_ForFreshDatabaseBootstrap()
    {
        Assert.Contains($"({PostgresSchema.Version}, now())", PostgresSchema.Sql, StringComparison.Ordinal);
    }

    [Fact]
    public void Docs_And_MigrationsReadme_StaySyncedWithCurrentPostgresSchemaVersion()
    {
        var repoRoot = Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "..", "..", "..", "..", ".."));
        var migrationsReadme = File.ReadAllText(Path.Combine(repoRoot, "migrations", "README.md"));
        var deploymentDoc = File.ReadAllText(Path.Combine(repoRoot, "docs", "ops", "deployment.md"));

        var baseline = $"库 v{PostgresSchema.Version} / 玩家载荷 v{SectionCodec.CurrentSchemaVersion}（快照最低读者 v{SectionCodec.MinReadableSchemaVersion}）";
        Assert.Contains($"当前源码目标为{baseline}", migrationsReadme, StringComparison.Ordinal);
        Assert.Contains(baseline, deploymentDoc, StringComparison.Ordinal);
        Assert.Contains($"_to_v{PostgresSchema.Version}.sql", migrationsReadme, StringComparison.Ordinal);
        Assert.Contains($"数据库 v{PostgresSchema.Version}", deploymentDoc, StringComparison.Ordinal);
    }
}

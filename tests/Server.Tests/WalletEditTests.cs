using System.Net;
using DaoHua.Ecs;
using Domain.Common;
using Domain.GameData;
using Domain.Persistence;
using Domain.Player;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Logging.Abstractions;
using Server.Clean;
using Xunit;

namespace Server.Tests;

[Collection("PostgresIntegration")]
public sealed class WalletEditTests
{
    [Fact]
    public void RequiresIndependentTokenAndDirectLoopback()
    {
        var context = new DefaultHttpContext();
        var token = new string('a', 64);
        context.Connection.RemoteIpAddress = IPAddress.Loopback;
        context.Request.Headers["X-Ops-Token"] = token;
        Assert.False(WalletEditEndpoints.Authorized(context, token));
        context.Request.Headers["X-Wallet-Token"] = token;
        Assert.True(WalletEditEndpoints.Authorized(context, token));
        context.Request.Headers["X-Forwarded-For"] = "127.0.0.1";
        Assert.False(WalletEditEndpoints.Authorized(context, token));
        context.Request.Headers.Clear();
        context.Request.Headers["X-Wallet-Token"] = token;
        context.Connection.RemoteIpAddress = IPAddress.Parse("192.0.2.1");
        ForwardedHeadersSecurity.RecordPhysicalRemoteIp(context);
        context.Connection.RemoteIpAddress = IPAddress.Loopback;
        Assert.False(WalletEditEndpoints.Authorized(context, token));
    }

    [Theory]
    [InlineData("{\"AssetId\":\"a\",\"Before\":42}")]
    [InlineData("{\"AssetId\":\"a\",\"Before\":0,\"After\":999999999999999.99}")]
    public void RejectsMissingOrRoundedTarget(string json)
        => Assert.Throws<System.Text.Json.JsonException>(() => System.Text.Json.JsonSerializer.Deserialize<WalletChange>(json));

    [Fact, Trait("Category", "PostgresIntegration")]
    public async Task OnlineCorrectionRollsBackStaleBatchAndPublishesWithoutDisconnectingOrRepeating()
    {
        var source = PostgresTestSchema.GetSharedDataSource(PostgresTestSchema.RequireConnectionString("在线钱包测试"));
        await PostgresTestSchema.EnsureAsync(source);
        var player = Guid.NewGuid();
        var catalog = GameDataCatalog.LoadEmbedded();
        var now = DateTimeOffset.UtcNow;
        var name = player.ToString("N");
        await using (var seed = source.CreateCommand("""
            INSERT INTO identity.accounts VALUES (@id,@name,'\x00','\x00',100000,1,now(),now());
            INSERT INTO identity.players(player_id,account_id,display_name,display_name_normalized,invite_code,created_at,last_seen_at,status)
            VALUES (@id,@id,@name,@name,left(@name,16),now(),now(),1);
            """))
        {
            seed.Parameters.AddWithValue("id", player);
            seed.Parameters.AddWithValue("name", name);
            await seed.ExecuteNonQueryAsync();
        }
        var sections = new PostgresSectionRepository(source, NullLogger<PostgresSectionRepository>.Instance);
        var aggregate = PlayerAggregate.Create(new PlayerId(player), new AccountId(player), name, now, catalog.Fingerprint);
        await sections.EnqueueSectionsAsync(SectionCodec.EncodeAggregateFull(aggregate.ExportState(), now));
        var assets = new PostgresAssetRepository(source);
        var economy = new PostgresEconomyRepository(source, NullLogger<PostgresEconomyRepository>.Instance);
        await using var runtime = new EcsPlayerRuntimeAdapter(new EcsGameRuntime(catalog, now), sections, assets, economy,
            catalog, NullLogger<EcsPlayerRuntimeAdapter>.Instance, TestSimulationClock.Fixed(now), ownership: new PostgresPlayerOwnershipRepository(source));
        const string stone = "currency.spirit-stone", item = "item.awakening-stone";
        var edit = new WalletEdit(Guid.NewGuid(), DateTimeOffset.UtcNow, "补发", [new(stone, 0, 10), new(item, 0, 5)]);
        Task<object> Apply(WalletEdit request) => runtime.EditWalletAsync(player, request, default).AsTask();
        await Assert.ThrowsAsync<DomainException>(() => Apply(edit));
        await runtime.AttachConnectionAsync(player);
        await runtime.EditWalletAsync(player, null, default);
        await economy.CommitAsync(new(Guid.NewGuid(), Guid.NewGuid().ToString(), "ops.test", player, [new(player, item, "", 2)]));
        await Assert.ThrowsAsync<DomainException>(() => Apply(edit));
        Assert.Equal(2, Assert.Single(await assets.LoadBalancesAsync(player)).Quantity);
        var published = new List<PlayerRuntimeSnapshot>();
        runtime.SnapshotUpdated += snapshot => { published.Add(snapshot); return ValueTask.CompletedTask; };
        var valid = edit with { Changes = [new(stone, 0, 10), new(item, 2, 0)] };
        await Apply(valid);
        var snapshot = Assert.Single(published);
        Assert.Equal(PresenceState.Online, snapshot.State.Presence);
        Assert.Empty(snapshot.TouchedSections!);
        Assert.Equal(10, Assert.Single(snapshot.Assets).Quantity);
        await Apply(valid);
        Assert.Equal(10, Assert.Single(await assets.LoadBalancesAsync(player)).Quantity);
        await Assert.ThrowsAsync<EconomyIdempotencyConflictException>(() => Apply(valid with { Reason = "不同请求" }));
        await Assert.ThrowsAsync<InvalidDataException>(() => Apply(valid with { Changes = [new(item, 0, 1), new(item, 0, 2)] }));
    }
}

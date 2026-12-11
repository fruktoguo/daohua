using System.Text.Json;
using DaoHua.Ecs;
using Domain.Common;
using Domain.GameData;
using Domain.Persistence;
using Domain.Player;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;
using Protocol;
using Server.Clean;
using Xunit;

namespace Server.Tests;

[Collection("PostgresIntegration")]
[Trait("Category", "PostgresIntegration")]
public sealed class TraitAwakeningPostgresTests
{
    private const string Stone = "item.awakening-stone";
    private static readonly GameDataCatalog Catalog = GameDataCatalog.LoadEmbedded();

    [Fact]
    public async Task ExpiredReceiptWithTransientKeyReplaysBeforeCatalogAndWalletChecks()
    {
        var source = await OpenTestDatabaseAsync();
        var (player, now) = await SeedAsync(source);
        var requestId = Guid.NewGuid();
        var sections = new PostgresSectionRepository(source, NullLogger<PostgresSectionRepository>.Instance);
        var receipts = new PostgresCommandReceiptRepository(source);
        var economy = new PostgresEconomyRepository(source, NullLogger<PostgresEconomyRepository>.Instance);
        string firstTrait;
        await using (var runtime = CreateRuntime(source, sections, receipts, economy, now))
        {
            var first = await ExecuteAsync(runtime, player, requestId, TraitAwakeningCatalog.Value.Revision);
            Assert.True(first.Success, first.Message);
            firstTrait = Assert.Single(first.Snapshot.State.Progression.UnlockedTraits!).Id;
            Assert.NotNull(await receipts.FindAsync(player, requestId));
            Assert.Equal(0d, await ReadStonesAsync(source, player));
        }

        await SqlAsync(source, """
            UPDATE platform.command_receipts SET created_at = now() - interval '2 hours', expires_at = now() - interval '1 hour'
            WHERE player_id = $1 AND request_id = $2
            """, player, requestId);
        Assert.Null(await receipts.FindAsync(player, requestId));

        await using var reloaded = CreateRuntime(source, sections, receipts, economy, now);
        var replay = await ExecuteAsync(reloaded, player, requestId, "previous-catalog");
        Assert.True(replay.Success);
        Assert.Equal("IDEMPOTENT_REPLAY", replay.Code);
        Assert.Null(replay.Data);
        var trait = Assert.Single(replay.Snapshot.State.Progression.UnlockedTraits!);
        Assert.Equal((firstTrait, 1, 0), (trait.Id, trait.Level, trait.Exp));
        Assert.Equal(0d, await ReadStonesAsync(source, player));
        Assert.Equal(0L, await SqlAsync(source, "SELECT count(*) FROM economy.transactions WHERE transaction_id = $1", requestId));
    }

    [Theory]
    [InlineData(false, false)]
    [InlineData(true, false)]
    [InlineData(true, true)]
    public async Task DisconnectedCommitDoesNotPublishTemporaryProgressionOrResetOnlineLifecycle(
        bool committedBeforeDisconnect, bool lookupImmediately)
    {
        var source = await OpenTestDatabaseAsync();
        var (player, now) = await SeedAsync(source);
        var requestId = Guid.NewGuid();
        var sections = new PostgresSectionRepository(source, NullLogger<PostgresSectionRepository>.Instance);
        var receipts = new PostgresCommandReceiptRepository(source);
        var repository = new PostgresEconomyRepository(source, NullLogger<PostgresEconomyRepository>.Instance);
        var economy = new FaultEconomy(repository, committedBeforeDisconnect, lookupImmediately);
        await using var runtime = CreateRuntime(source, sections, receipts, economy, now);
        await runtime.AttachConnectionAsync(player);
        var before = await runtime.MutateOwnedAsync(player, aggregate =>
        {
            aggregate.Duel.OfflineReport = new PlayerBattleReport
            {
                ReportId = "offline",
                StartedAtUnixSeconds = now.AddMinutes(-1).ToUnixTimeSeconds(),
                EndedAtUnixSeconds = now.ToUnixTimeSeconds(),
                DuelWins = 3
            };
            aggregate.Touch(PlayerSectionKind.Duel);
        });
        var published = new List<PlayerRuntimeSnapshot>();
        runtime.SnapshotUpdated += snapshot =>
        {
            published.Add(snapshot);
            return ValueTask.CompletedTask;
        };

        if (!committedBeforeDisconnect)
        {
            var rejected = await ExecuteAsync(runtime, player, requestId, TraitAwakeningCatalog.Value.Revision);
            Assert.False(rejected.Success);
            Assert.Equal("AWAKENING_NOT_APPLIED", rejected.Code);
            Assert.Empty((await runtime.LoadAsync(player)).State.Progression.UnlockedTraits ?? []);
            var stored = SectionCodec.DecodeAggregate((await sections.LoadAsync(player))!);
            Assert.Empty(stored.Progression.UnlockedTraits ?? []);
            Assert.Null(await receipts.FindAsync(player, requestId));
            Assert.Equal(1d, await ReadStonesAsync(source, player));
            return;
        }

        PlayerRuntimeSnapshot authoritative;
        if (lookupImmediately)
        {
            var replay = await ExecuteAsync(runtime, player, requestId, TraitAwakeningCatalog.Value.Revision);
            Assert.True(replay.Success);
            Assert.Equal("IDEMPOTENT_REPLAY", replay.Code);
            Assert.Null(replay.Data);
            Assert.Equal(0d, await ReadStonesAsync(source, player));
            authoritative = replay.Snapshot;
        }
        else
        {
            await Assert.ThrowsAsync<EconomyCommitOutcomeUnknownException>(async () =>
                await ExecuteAsync(runtime, player, requestId, TraitAwakeningCatalog.Value.Revision));
            Assert.Equal(0d, await ReadStonesAsync(source, player));
            // 钱包热刷模拟邮件入账：驻留快照也是 WS 丢帧补发的来源，必须保持已确认版本。
            var creditId = Guid.NewGuid();
            await repository.CommitAsync(new EconomyTransactionRequest(creditId, $"test:{creditId:D}", "mail.claim", player,
                [new Server.Clean.AssetDelta(player, Stone, string.Empty, 2)]));
            await runtime.ReloadWalletAndNotifyAsync(player);
            var publicSnapshot = runtime.TryGetLoaded(player)!;
            Assert.Equal(before.StateVersion, publicSnapshot.StateVersion);
            Assert.Empty(publicSnapshot.State.Progression.UnlockedTraits ?? []);
            Assert.Empty(published);

            economy.AllowLookup = true;
            authoritative = await runtime.LoadAsync(player);
            Assert.Equal(2d, Assert.Single(authoritative.Assets, row => row.AssetId == Stone).Quantity);
        }

        Assert.Single(authoritative.State.Progression.UnlockedTraits!);
        Assert.Equal(PresenceState.Online, authoritative.State.Presence);
        Assert.Null(authoritative.State.OfflineSinceAt);
        Assert.Equal(3d, authoritative.State.Duel!.OfflineReport!.DuelWins);
        Assert.Equal(authoritative.StateVersion, Assert.Single(published).StateVersion);
        Assert.NotNull(await receipts.FindAsync(player, requestId));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ConfirmationAfterDisconnectGraceFinishesUnloadUnlessAConnectionReattaches(bool reconnect)
    {
        var source = await OpenTestDatabaseAsync();
        var (player, now) = await SeedAsync(source);
        var sections = new PostgresSectionRepository(source, NullLogger<PostgresSectionRepository>.Instance);
        var receipts = new PostgresCommandReceiptRepository(source);
        var economy = new FaultEconomy(new PostgresEconomyRepository(source, NullLogger<PostgresEconomyRepository>.Instance),
            committedBeforeDisconnect: true, lookupImmediately: false);
        await using var runtime = CreateRuntime(source, sections, receipts, economy, now);
        await runtime.AttachConnectionAsync(player);
        await Assert.ThrowsAsync<EconomyCommitOutcomeUnknownException>(async () =>
            await ExecuteAsync(runtime, player, Guid.NewGuid(), TraitAwakeningCatalog.Value.Revision));

        var disconnectedAt = now.AddSeconds(1);
        await runtime.RemoveAsync(player, flush: true, offlineSince: disconnectedAt);
        // 未能接管的连接再次经过宽限，不得覆盖第一次真实断线时刻。
        await runtime.RemoveAsync(player, flush: true, offlineSince: disconnectedAt.AddSeconds(3));
        economy.AllowLookup = true;
        if (reconnect) await runtime.AttachConnectionAsync(player);
        await runtime.AdvanceAllAsync(disconnectedAt.AddSeconds(5));

        if (reconnect)
        {
            var online = runtime.TryGetLoaded(player)!;
            Assert.Equal(PresenceState.Online, online.State.Presence);
            Assert.Null(online.State.OfflineSinceAt);
            Assert.Single(online.State.Progression.UnlockedTraits!);
        }
        else
        {
            Assert.Null(runtime.TryGetLoaded(player));
            var offline = SectionCodec.DecodeAggregate((await sections.LoadAsync(player))!);
            Assert.Equal(PresenceState.Offline, offline.Presence);
            Assert.Equal(disconnectedAt, offline.OfflineSinceAt);
            Assert.Single(offline.Progression.UnlockedTraits!);
        }
        Assert.Equal(0d, await ReadStonesAsync(source, player));
    }

    [Fact]
    public async Task ConfirmedTemporaryAwakeningReleasesResidentLeaseAfterHttpTeardown()
    {
        var source = await OpenTestDatabaseAsync();
        var (player, now) = await SeedAsync(source);
        var sections = new PostgresSectionRepository(source, NullLogger<PostgresSectionRepository>.Instance);
        var receipts = new PostgresCommandReceiptRepository(source);
        var ownership = new PostgresPlayerOwnershipRepository(source);
        var economy = new FaultEconomy(new PostgresEconomyRepository(source, NullLogger<PostgresEconomyRepository>.Instance),
            committedBeforeDisconnect: true, lookupImmediately: false);
        await using var runtime = CreateRuntime(source, sections, receipts, economy, now, ownership);

        await Assert.ThrowsAsync<EconomyCommitOutcomeUnknownException>(async () =>
            await ExecuteAsync(runtime, player, Guid.NewGuid(), TraitAwakeningCatalog.Value.Revision));
        await runtime.UnloadTransientOfflineIfNeededAsync(player, wasLoaded: false);
        Assert.NotNull(runtime.TryGetLoaded(player));
        var otherOwner = Guid.NewGuid();
        Assert.False(await ownership.AcquireAsync(player, otherOwner, TimeSpan.FromSeconds(30)));

        economy.AllowLookup = true;
        await runtime.AdvanceAllAsync(now.AddSeconds(1));
        Assert.Null(runtime.TryGetLoaded(player));
        Assert.True(await ownership.AcquireAsync(player, otherOwner, TimeSpan.FromSeconds(30)));
        await ownership.ReleaseAsync(player, otherOwner);
        var persisted = SectionCodec.DecodeAggregate((await sections.LoadAsync(player))!);
        Assert.Equal(PresenceState.Offline, persisted.Presence);
        Assert.Single(persisted.Progression.UnlockedTraits!);
        Assert.Equal(0d, await ReadStonesAsync(source, player));
    }

    private static async Task<NpgsqlDataSource> OpenTestDatabaseAsync()
    {
        var source = PostgresTestSchema.GetSharedDataSource(PostgresTestSchema.RequireConnectionString("定向觉醒集成测试"));
        await PostgresTestSchema.EnsureAsync(source);
        return source;
    }

    private static async Task<(Guid Player, DateTimeOffset Now)> SeedAsync(NpgsqlDataSource source)
    {
        var player = Guid.NewGuid();
        var now = DateTimeOffset.FromUnixTimeSeconds(DateTimeOffset.UtcNow.ToUnixTimeSeconds());
        await SqlAsync(source, "INSERT INTO identity.accounts VALUES ($1,$2,'\\x00','\\x00',100000,1,now(),now())", player, player.ToString("N"));
        await SqlAsync(source, """
            INSERT INTO identity.players(player_id,account_id,display_name,display_name_normalized,invite_code,created_at,last_seen_at,status)
            VALUES ($1,$1,$2,$2,left(replace($1::text,'-',''),16),$3,$3,1)
            """, player, player.ToString("N"), now);
        await SqlAsync(source, "INSERT INTO economy.player_asset_balances VALUES ($1,$2,'',1,1,now())", player, Stone);
        var sections = new PostgresSectionRepository(source, NullLogger<PostgresSectionRepository>.Instance);
        var aggregate = PlayerAggregate.Create(new PlayerId(player), new AccountId(player), player.ToString("N"), now, Catalog.Fingerprint);
        await sections.EnqueueSectionsAsync(SectionCodec.EncodeAggregateFull(aggregate.ExportState(), now));
        return (player, now);
    }

    private static EcsPlayerRuntimeAdapter CreateRuntime(NpgsqlDataSource source, PostgresSectionRepository sections,
        PostgresCommandReceiptRepository receipts, IEconomyTransactionStore economy, DateTimeOffset now, IPlayerOwnershipStore? ownership = null)
        => new(new EcsGameRuntime(Catalog, now), sections, new PostgresAssetRepository(source), economy, Catalog,
            NullLogger<EcsPlayerRuntimeAdapter>.Instance, TestSimulationClock.Fixed(now), commandReceipts: receipts, ownership: ownership);

    private static ValueTask<PlayerCommandResult> ExecuteAsync(EcsPlayerRuntimeAdapter runtime, Guid player, Guid requestId, string revision)
        => runtime.ExecuteAsync(player, TraitAwakeningCatalog.Command,
            JsonSerializer.SerializeToElement(new TraitAwakenRequestDto(1, revision, ["qimen"]), ProtocolJson.Options), 0, requestId);

    private static async Task<double> ReadStonesAsync(NpgsqlDataSource source, Guid player)
        => Convert.ToDouble(await SqlAsync(source, """
            SELECT coalesce((SELECT quantity FROM economy.player_asset_balances WHERE player_id=$1 AND asset_id=$2), 0)
            """, player, Stone));

    private static async Task<object?> SqlAsync(NpgsqlDataSource source, string sql, params object[] values)
    {
        await using var command = source.CreateCommand(sql);
        foreach (var value in values) command.Parameters.Add(new NpgsqlParameter { Value = value });
        return await command.ExecuteScalarAsync();
    }

    private sealed class FaultEconomy(PostgresEconomyRepository repository, bool committedBeforeDisconnect, bool lookupImmediately)
        : IEconomyTransactionStore
    {
        public bool AllowLookup { get; set; } = true;

        public async ValueTask<EconomyTransactionResult> CommitAsync(EconomyTransactionRequest request, CancellationToken cancellationToken = default)
        {
            if (request.TransactionType != TraitAwakeningCatalog.Command)
                return await repository.CommitAsync(request, cancellationToken);
            if (!committedBeforeDisconnect)
            {
                Assert.NotEmpty(request.Sections!);
                return await repository.CommitAsync(request with
                {
                    Sections = request.Sections!.Select(s => s with { PlayerId = Guid.NewGuid() }).ToArray()
                }, cancellationToken);
            }
            await repository.CommitAsync(request, cancellationToken);
            AllowLookup = lookupImmediately;
            throw new EconomyCommitOutcomeUnknownException(request.TransactionId, new IOException("测试模拟提交后断开"));
        }

        public ValueTask<EconomyTransactionResult?> FindCommittedAsync(EconomyTransactionRequest request, CancellationToken cancellationToken = default)
            => AllowLookup ? repository.FindCommittedAsync(request, cancellationToken) : ValueTask.FromResult<EconomyTransactionResult?>(null);
    }
}

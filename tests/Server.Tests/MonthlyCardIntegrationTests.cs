using Domain.Economy;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;
using Server.Clean;
using Server.Clean.MonthlyCard;
using Server.Clean.Social;
using Xunit;
using CleanAssetDelta = Server.Clean.AssetDelta;

namespace Server.Tests;

[Collection("PostgresIntegration")]
[Trait("Category", "PostgresIntegration")]
public sealed class MonthlyCardIntegrationTests
{
    [Fact]
    public async Task MonthlyCard_Activation_ZeroStorageMergedMail_ShopLimitPlusOne_AndFreeAvatar()
    {
        var connectionString = PostgresTestSchema.RequireConnectionString("月卡全链路集成测试");
        await using var source = NpgsqlDataSource.Create(connectionString);
        await PostgresTestSchema.EnsureAsync(source);

        var playerId = Guid.NewGuid();
        await InsertPlayerAsync(source, playerId);

        var economyRepo = new PostgresEconomyRepository(source, NullLogger<PostgresEconomyRepository>.Instance);
        var cardRepo = new PostgresMonthlyCardRepository(source);
        var mailSettings = new NpgsqlConnectionStringBuilder(connectionString) { MaxPoolSize = 1, MinPoolSize = 0, Timeout = 3 };
        await using var mailSource = NpgsqlDataSource.Create(mailSettings.ConnectionString);
        var mailRepo = new PostgresMailRepository(mailSource);

        var day0 = new DateTimeOffset(2026, 12, 6, 4, 0, 0, TimeSpan.Zero); // UTC+8 12:00
        var day0Index = ShopDailyWindow.DayIndexOf(day0);

        // 1. 发一张太初月令并消耗激活 30 天
        await CommitGrantAsync(economyRepo, playerId, MonthlyCardRules.CardItemId, 1, day0);
        var activateTx = Guid.NewGuid();
        var activateRes = await economyRepo.CommitAsync(new EconomyTransactionRequest(
            activateTx,
            $"mc-activate:{activateTx:D}",
            "monthly_card.activate",
            playerId,
            [new CleanAssetDelta(playerId, MonthlyCardRules.CardItemId, string.Empty, -1)],
            day0,
            PersistLedger: true,
            MonthlyCardActivation: new MonthlyCardActivationClaim(playerId, 30)));
        Assert.True(activateRes.Applied);
        Assert.Equal(0d, await BalanceAsync(source, playerId, MonthlyCardRules.CardItemId));
        Assert.True(await cardRepo.IsActiveAsync(playerId, day0));
        Assert.True(await cardRepo.HasFreeAvatarUnlockAsync(playerId));

        // 2. 验证零存储合并邮件：social.player_mails 行数为 0，列表中有 1 封 mc:0（100 流通功德）
        Assert.Equal(0L, Convert.ToInt64(await ScalarAsync(source, "SELECT count(*) FROM social.player_mails WHERE player_id=$1", playerId)));
        var listDay0 = await mailRepo.ListMailsAsync(playerId, [], day0);
        var cardMail0 = Assert.Single(listDay0.Mails, m => m.MailKey == "mc:0");
        Assert.Equal(100d, Assert.Single(cardMail0.Attachments).Quantity);
        var readDay0 = await mailRepo.GetDetailAndMarkReadAsync(playerId, "mc:0", [], day0);
        Assert.Equal(0, readDay0.Summary.UnreadCount);
        Assert.Equal(1, readDay0.Summary.ClaimableCount);

        // 3. 模拟推进 3 天后打开列表，自动合并为 4 日（400 流通功德），且仍只占 1 封、social.player_mails 仍 0 行
        var day3 = day0.AddDays(3);
        var listDay3 = await mailRepo.ListMailsAsync(playerId, [], day3);
        var cardMail3 = Assert.Single(listDay3.Mails, m => m.MailKey == "mc:0");
        Assert.False(cardMail3.IsRead);
        Assert.Equal(listDay3.Summary, await mailRepo.GetSummaryAsync(playerId, [], day3));
        Assert.Equal(400d, Assert.Single(cardMail3.Attachments).Quantity);
        Assert.Equal(0L, Convert.ToInt64(await ScalarAsync(source, "SELECT count(*) FROM social.player_mails WHERE player_id=$1", playerId)));

        // 未领附件前禁止删除（409 对应 HasUnclaimedAttachments）
        var delEx = await Assert.ThrowsAsync<MailOperationException>(async () =>
            await mailRepo.DeleteSingleAsync(playerId, "mc:0", [], day3));
        Assert.Equal(MailOperationFailure.HasUnclaimedAttachments, delEx.Failure);

        // 4. 领取后发放精确 400 流通功德（item.gongde），邮箱清空，序号推进
        var claimRes = await mailRepo.ClaimSingleAsync(playerId, "mc:0", [], day3);
        Assert.Single(claimRes.ClaimedMailKeys, "mc:0");
        Assert.Equal(400d, await BalanceAsync(source, playerId, MonthlyCardRules.DailyRewardItemId));
        var listAfterClaim = await mailRepo.ListMailsAsync(playerId, [], day3);
        Assert.Empty(listAfterClaim.Mails);

        // 5. 商店 100 功德觉醒石（基础限购 1）：有月卡可买 2 件，第 3 件被限购拦截
        await CommitGrantAsync(economyRepo, playerId, MonthlyCardRules.DailyRewardItemId, 500, day0);
        const string offer100 = "shop.awakening-stone.daily-100";
        var effectiveLimit = 1 + MonthlyCardRules.ShopDailyLimitBonus;
        for (var i = 0; i < effectiveLimit; i++)
        {
            var shopTx = Guid.NewGuid();
            var shopRes = await economyRepo.CommitAsync(new EconomyTransactionRequest(
                shopTx,
                $"shop:{shopTx:D}",
                "shop.buy",
                playerId,
                [
                    new CleanAssetDelta(playerId, MonthlyCardRules.DailyRewardItemId, string.Empty, -100),
                    new CleanAssetDelta(playerId, "item.awakening-stone", string.Empty, 1),
                ],
                day0,
                ShopPurchase: new ShopPurchaseClaim(playerId, offer100, day0Index, 1, effectiveLimit)));
            Assert.True(shopRes.Applied);
        }
        var overTx = Guid.NewGuid();
        await Assert.ThrowsAsync<ShopDailyLimitExceededException>(async () => await economyRepo.CommitAsync(
            new EconomyTransactionRequest(
                overTx, $"shop:{overTx:D}", "shop.buy", playerId,
                [
                    new CleanAssetDelta(playerId, MonthlyCardRules.DailyRewardItemId, string.Empty, -100),
                    new CleanAssetDelta(playerId, "item.awakening-stone", string.Empty, 1),
                ],
                day0,
                ShopPurchase: new ShopPurchaseClaim(playerId, offer100, day0Index, 1, effectiveLimit))));

        // 6. 免费皮肤机会：第一次 0 功德成功，第二次抛 MonthlyCardFreeAvatarUnavailableException，续期月卡不再重复赠
        var avatarTx = Guid.NewGuid();
        var avatarRes = await economyRepo.CommitAsync(new EconomyTransactionRequest(
            avatarTx, $"avatar:{avatarTx:D}", "player.unlock_avatar", playerId,
            [], day0, PersistLedger: true,
            MonthlyCardFreeAvatar: new MonthlyCardFreeAvatarClaim(playerId)));
        Assert.True(avatarRes.Applied);
        Assert.False(await cardRepo.HasFreeAvatarUnlockAsync(playerId));

        var avatarTx2 = Guid.NewGuid();
        await Assert.ThrowsAsync<MonthlyCardFreeAvatarUnavailableException>(async () => await economyRepo.CommitAsync(
            new EconomyTransactionRequest(
                avatarTx2, $"avatar:{avatarTx2:D}", "player.unlock_avatar", playerId,
                [], day0, PersistLedger: true,
                MonthlyCardFreeAvatar: new MonthlyCardFreeAvatarClaim(playerId))));

        var (_, renewOutcome) = await cardRepo.GrantDaysByOpsAsync(playerId, null, 30, day0);
        Assert.False(renewOutcome.GrantedFreeAvatar);
        Assert.False(await cardRepo.HasFreeAvatarUnlockAsync(playerId));
    }

    [Fact]
    public async Task OfflinePresenceAndColdScan_Respect72hWithActiveMonthlyCard()
    {
        var connectionString = PostgresTestSchema.RequireConnectionString("月卡 72h 离线集成测试");
        await using var source = NpgsqlDataSource.Create(connectionString);
        await PostgresTestSchema.EnsureAsync(source);

        var playerId = Guid.NewGuid();
        await InsertPlayerAsync(source, playerId);

        var now = DateTimeOffset.UtcNow;
        var offlineSince = now.AddHours(-60);
        var cardExpiresAt = now.AddDays(10);

        await ScalarAsync(source, """
            INSERT INTO game.player_state_heads(player_id, state_version, schema_version, last_simulated_at, game_data_fingerprint, checksum, updated_at)
            VALUES ($1, 1, 57, $2, 'fp', repeat('a', 64), now())
            """, playerId, offlineSince);
        await ScalarAsync(source, """
            INSERT INTO game.player_projection(player_id, presence, offline_since, monthly_card_expires_at, last_active_at, updated_at)
            VALUES ($1, 'offline', $2, $3, now(), now())
            """, playerId, offlineSince, cardExpiresAt);

        // 1. 存在感解析：离线 60h 有月卡仍处于 Idle（未彻底离线）
        var resolved = PlayerPresenceResolver.Resolve(online: false, offlineSince, now, cardExpiresAt);
        Assert.Equal(Protocol.PlayerPresenceStates.Idle, resolved.Status);

        // 2. 冷挂机扫描：即使已离线 60h，仍有月卡 72h 资格可被扫描出
        var jobsRepo = new PostgresComputeJobRepository(source);
        var candidates = await jobsRepo.ScanColdPlayersAsync(TimeSpan.FromMinutes(10), 100);
        Assert.Contains(candidates, c => c.PlayerId == playerId && c.MonthlyCardExpiresAt is not null);
    }

    private static async Task CommitGrantAsync(PostgresEconomyRepository repo, Guid playerId, string assetId, double amount, DateTimeOffset at)
    {
        var id = Guid.NewGuid();
        var res = await repo.CommitAsync(new EconomyTransactionRequest(
            id, $"grant:{id:D}", "system-grant", playerId,
            [new CleanAssetDelta(playerId, assetId, string.Empty, amount)], at));
        Assert.True(res.Applied);
    }

    private static async Task InsertPlayerAsync(NpgsqlDataSource source, Guid playerId)
    {
        await ScalarAsync(source, "INSERT INTO identity.accounts VALUES ($1,$2,'\\x00','\\x00',100000,1,now(),now())",
            playerId, playerId.ToString());
        await ScalarAsync(source,
            "INSERT INTO identity.players(player_id,account_id,display_name,display_name_normalized,invite_code,created_at,last_seen_at,status) VALUES ($1,$1,$2,$2,(left(replace($1::text,'-',''),16)),now(),now(),1)",
            playerId, playerId.ToString());
    }

    private static async Task<double> BalanceAsync(NpgsqlDataSource source, Guid playerId, string assetId)
    {
        var value = await ScalarAsync(source,
            "SELECT quantity FROM economy.player_asset_balances WHERE player_id=$1 AND asset_id=$2 AND variant=''",
            playerId, assetId);
        return value is null ? 0d : Convert.ToDouble(value);
    }

    private static async Task<object?> ScalarAsync(NpgsqlDataSource source, string sql, params object[] values)
    {
        await using var command = source.CreateCommand(sql);
        foreach (var value in values) command.Parameters.Add(new NpgsqlParameter { Value = value });
        return await command.ExecuteScalarAsync();
    }
}

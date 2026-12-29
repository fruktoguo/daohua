using System.Net;
using System.Net.Http.Json;
using System.Security.Claims;
using System.Text.Json;
using Domain.GameData;
using Domain.Player;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;
using Protocol;
using Server.Clean;
using Server.Clean.Ops;
using Server.Clean.Social;
using Xunit;

namespace Server.Tests;

/// <summary>
/// 双轨邮件系统集成回归测试：
/// 验证零人行群发存储、历史存量/新号可见性、Bot 隔离、Serializable 原子领奖与幂等性、
/// 未领附件删除保护、过期状态位图压缩、个人 100 封上限裁剪及 REST/Ops 鉴权端点。
/// </summary>
[Collection("PostgresIntegration")]
[Trait("Category", "PostgresIntegration")]
public sealed class MailIntegrationTests
{
    private const string OpsToken = "test-mail-ops-token-123456";

    private sealed class CupClock(DateTimeOffset now) : TimeProvider
    {
        public DateTimeOffset Now = now;
        public override DateTimeOffset GetUtcNow() => Now;
    }

    [Fact]
    public async Task Arena_OfflineDraw_LiveBackupDoesNotChangeMatch_ResumesAndAwardsOnce()
    {
        await using var fixture = await MailFixture.CreateAsync();
        await fixture.Sql("TRUNCATE game.arena_states, game.arena_replays, game.arena_rewards");
        var clock = new CupClock(new DateTimeOffset(2030, 1, 6, 17, 59, 0, ArenaDay.Zone));
        var a = await fixture.CreatePlayerAsync("问道甲", TimeSpan.Zero, false);
        var b = await fixture.CreatePlayerAsync("问道乙", TimeSpan.Zero, false);
        using var ecs = new DaoHua.Ecs.EcsGameRuntime(fixture.Catalog, clock.Now);
        var battles = new ArenaBattles(fixture, new PostgresSectionRepository(fixture.Source, NullLogger<PostgresSectionRepository>.Instance),
            new PostgresAssetRepository(fixture.Source), fixture.Catalog, ecs);
        ArenaRuntime Start() => new(new PostgresArenaRepository(fixture.Source), battles, clock, NullLogger<ArenaRuntime>.Instance, fixture.Runtime);
        var arena = Start();
        await arena.TickAsync(default);
        var entry = new ArenaRegistrationDto(false, "2030-01-06", true, "");
        var backup = new ArenaBackupDto(false, entry.Date, "");
        foreach (var id in new[] { a, b }) await arena.RegisterAsync(id, entry, default);
        var simulated = await battles.SimulateAsync(a, new(b, ""), default);
        Assert.NotEmpty(Assert.Single(simulated.Games).Events);
        var hidden = PlayerAggregate.Create(new Domain.Common.PlayerId(b), new Domain.Common.AccountId(b), "问道乙", clock.Now, fixture.Catalog.Fingerprint);
        hidden.SetPublicLoadoutVisible(false);
        var state = hidden.ExportState();
        fixture.Online = new(b, b.ToString(), "问道乙", state.StateVersion, clock.Now, state with
            { Settings = state.Settings with { LoadoutInspectPrice = 500 } }, 0, []);
        Assert.False(await battles.AllowedAsync(b, default));
        await Assert.ThrowsAsync<ArenaError>(() => battles.SimulateAsync(a, new(b, ""), default));
        fixture.Online = null;
        var before = await arena.HomeAsync(a, default);
        Assert.DoesNotContain(before.Cups, x => x.Date == entry.Date);
        var pending = Assert.Single(before.Entries, e => !e.Realm);
        Assert.True(pending.Enrolled);
        Assert.Null(pending.Preview);
        Assert.False(pending.CanChange);
        await Assert.ThrowsAsync<ArenaError>(() => arena.SaveBackupAsync(a, backup, default));
        await Assert.ThrowsAsync<ArenaError>(() => arena.ProfileAsync(a, false, null, null, null, default));
        clock.Now = clock.Now.AddMinutes(1);
        await arena.TickAsync(default);
        await arena.RegisterAsync(a, entry with { Auto = false }, default);
        arena.Dispose();
        arena = Start();
        await arena.TickAsync(default);
        var cup = Assert.Single((await arena.HomeAsync(a, default)).Cups, x => x.Date == entry.Date);
        var match = Assert.Single(cup.Matches);
        Assert.False(match.Live);
        Assert.Null(await new PostgresArenaRepository(fixture.Source).ReplayAsync($"{cup.Key}:{match.Key}", default));
        var drawn = Assert.Single((await arena.HomeAsync(a, default)).Entries, e => !e.Realm);
        Assert.False(drawn.Auto);
        Assert.True(drawn.Enrolled);
        Assert.True(drawn.CanChange);
        Assert.Equal(pending.CutoffMs, drawn.SavedAtMs);
        var original = (await arena.ProfileAsync(a, false, null, null, null, default)).Profile;
        Assert.Equal(original.Fighter, drawn.Preview);
        await Assert.ThrowsAsync<ArenaError>(() => arena.WatchAsync(cup.Key, match.Key, default));
        clock.Now = clock.Now.AddHours(3);
        await arena.TickAsync(default);
        var advanced = PlayerAggregate.Create(new(a), new(a), "问道甲", clock.Now, fixture.Catalog.Fingerprint).ExportState();
        fixture.Online = new(a, a.ToString(), "问道甲", advanced.StateVersion, clock.Now, advanced with
        {
            Progression = advanced.Progression with { RealmLevel = 40, CombatExperience = 12345 }
        }, 0, []);
        Assert.True(Assert.Single((await arena.HomeAsync(a, default)).Entries, e => !e.Realm).CanChange);
        var preview = (await arena.ProfileAsync(a, false, "", null, null, default)).Profile;
        Assert.Equal(40, preview.RealmLevel);
        Assert.NotEqual(original.Fighter.Realm, preview.Fighter.Realm);
        Assert.Equal(original.Fighter, (await arena.ProfileAsync(a, false, null, null, null, default)).Profile.Fighter);
        await arena.SaveBackupAsync(a, backup, default);
        fixture.Online = null;
        var updated = Assert.Single((await arena.HomeAsync(a, default)).Entries, e => !e.Realm);
        Assert.Equal(clock.Now.ToUnixTimeMilliseconds(), updated.SavedAtMs);
        Assert.Equal(preview.Fighter, updated.Preview);
        Assert.Equal(12345, (await arena.ProfileAsync(a, false, null, null, null, default)).Profile.CombatExperience);
        Assert.Equal(original.Fighter, (await arena.ProfileAsync(a, null, null, cup.Key, match.Key, default)).Profile.Fighter);
        await Assert.ThrowsAsync<ArenaError>(() => arena.ProfileAsync(Guid.NewGuid(), null, null, cup.Key, match.Key, default));
        var live = await arena.WatchAsync(cup.Key, match.Key, default);
        Assert.False(live.Finished);
        var game = Assert.Single(live.Games);
        Assert.Empty(game.Winner);
        Assert.All(game.Events, e => Assert.Equal(0, e.Time));
        var increment = await arena.WatchAsync(cup.Key, match.Key, default, game.Events.Length);
        Assert.Empty(Assert.Single(increment.Games).Events);
        clock.Now = clock.Now.AddMinutes(16);
        await arena.TickAsync(default);
        var replay = await arena.WatchAsync(cup.Key, match.Key, default);
        var history = await arena.ProfileAsync(b, null, null, cup.Key, match.Key, default);
        Assert.Equal(b.ToString(), history.Profile.Fighter.Id);
        Assert.True(replay.Finished);
        Assert.Equal(original.Fighter, replay.A.Id == a.ToString() ? replay.A : replay.B);
        await arena.RegisterAsync(a, entry, default);
        Assert.True(Assert.Single((await arena.HomeAsync(a, default)).Entries, e => !e.Realm).Auto);
        Assert.InRange(replay.Games.Length, 3, 5);
        var champion = replay.Games[^1].Winner;
        Assert.Contains("万道之巅·天下独尊", arena.Titles()[champion]);
        await Start().TickAsync(default);
        Assert.Single((await fixture.Runtime.ListMailsAsync(Guid.Parse(champion))).Mails);
    }

    [Fact]
    public async Task Arena_RealmWinner_RefreshesFullBackupWithoutChangingGroupOrHistory()
    {
        await using var fixture = await MailFixture.CreateAsync();
        await fixture.Sql("TRUNCATE game.arena_states, game.arena_replays, game.arena_rewards");
        var clock = new CupClock(new DateTimeOffset(2030, 1, 8, 17, 59, 0, ArenaDay.Zone));
        using var ecs = new DaoHua.Ecs.EcsGameRuntime(fixture.Catalog, clock.Now);
        var battles = new ArenaBattles(fixture, new PostgresSectionRepository(fixture.Source, NullLogger<PostgresSectionRepository>.Instance),
            new PostgresAssetRepository(fixture.Source), fixture.Catalog, ecs);
        using var arena = new ArenaRuntime(new PostgresArenaRepository(fixture.Source), battles, clock, NullLogger<ArenaRuntime>.Instance, fixture.Runtime);
        await arena.TickAsync(default);
        var entry = new ArenaRegistrationDto(true, "2030-01-08", true, "");
        var backup = new ArenaBackupDto(true, entry.Date, "");
        var entrant = Guid.Empty;
        foreach (var name in new[] { "逐场甲", "逐场乙", "逐场丙", "逐场丁" })
        {
            entrant = await fixture.CreatePlayerAsync(name, TimeSpan.Zero, false);
            await arena.RegisterAsync(entrant, entry, default);
        }
        clock.Now = clock.Now.AddMinutes(1);
        await arena.TickAsync(default);
        clock.Now = clock.Now.AddHours(2);
        await arena.TickAsync(default);
        clock.Now = clock.Now.AddMinutes(4);
        await arena.TickAsync(default);
        var cup = Assert.Single((await arena.HomeAsync(entrant, default)).Cups);
        var semi = cup.Matches.First(f => f.Key == "s4-0");
        var winner = Guid.Parse(semi.Winner);
        var loser = Guid.Parse(semi.A == semi.Winner ? semi.B : semi.A);
        await Assert.ThrowsAsync<ArenaError>(() => arena.SaveBackupAsync(loser, backup, default));
        var first = await arena.ProfileAsync(winner, null, null, cup.Key, semi.Key, default);
        var state = PlayerAggregate.Create(new(winner), new(winner), "晋级者", clock.Now, fixture.Catalog.Fingerprint).ExportState();
        fixture.Online = new(winner, winner.ToString(), "晋级者", state.StateVersion, clock.Now, state with
        {
            Progression = state.Progression with { CombatExperience = 99999 },
            Settings = state.Settings with { AutoUseSlots = [new(AutoUseBar.Combat, 0, "item.zhixue-powder", 1, true, 0, 0)] }
        }, 0, []);
        await arena.SaveBackupAsync(winner, backup, default);
        fixture.Online = new(winner, winner.ToString(), "晋级者", state.StateVersion, clock.Now, state with
        {
            Progression = state.Progression with { RealmLevel = 40 }
        }, 0, []);
        await Assert.ThrowsAsync<ArenaError>(() => arena.SaveBackupAsync(winner, backup, default));
        Assert.Equal(99999, (await arena.ProfileAsync(winner, true, null, null, null, default)).Profile.CombatExperience);
        fixture.Online = null;
        clock.Now = clock.Now.AddMinutes(6);
        await arena.TickAsync(default);
        var final = await arena.ProfileAsync(winner, null, null, cup.Key, "s2-0", default);
        Assert.Equal(99999, final.Profile.CombatExperience);
        Assert.NotEqual(first.Profile.CombatExperience, final.Profile.CombatExperience);
        Assert.Equal("item.zhixue-powder", Assert.Single(final.Profile.Consumables).Id);
        Assert.Empty((await arena.ProfileAsync(winner, null, null, cup.Key, semi.Key, default)).Profile.Consumables);
    }

    [Fact]
    public async Task Arena_PendingEnrollmentPreservesDrawSeedAndMirrors_AndLateTicksUseEachStartTime()
    {
        await using var fixture = await MailFixture.CreateAsync();
        await fixture.Sql("TRUNCATE game.arena_states, game.arena_replays, game.arena_rewards");
        var clock = new CupClock(new DateTimeOffset(2030, 1, 8, 17, 59, 0, ArenaDay.Zone));
        using var ecs = new DaoHua.Ecs.EcsGameRuntime(fixture.Catalog, clock.Now);
        var battles = new ArenaBattles(fixture, new PostgresSectionRepository(fixture.Source, NullLogger<PostgresSectionRepository>.Instance),
            new PostgresAssetRepository(fixture.Source), fixture.Catalog, ecs);
        var repo = new PostgresArenaRepository(fixture.Source);
        ArenaRuntime Start() => new(repo, battles, clock, NullLogger<ArenaRuntime>.Instance, fixture.Runtime);
        using var arena = Start();
        await arena.TickAsync(default);
        var entry = new ArenaRegistrationDto(true, "2030-01-08", true, "");
        var ids = new List<Guid>();
        foreach (var name in new[] { "补签甲", "补签乙", "补签丙", "补签丁" })
        {
            var id = await fixture.CreatePlayerAsync(name, TimeSpan.Zero, false);
            ids.Add(id);
            if (ids.Count < 4) await arena.RegisterAsync(id, entry, default);
        }
        clock.Now = clock.Now.AddMinutes(1);
        await arena.TickAsync(default);
        var original = Assert.Single((await arena.HomeAsync(ids[0], default)).Cups);
        var key = "cup:" + original.Key;
        var originalCup = JsonSerializer.Deserialize<ArenaSeason>((await repo.LoadAsync(default))[key], Domain.Persistence.PersistenceJson.Options)!;
        var late = ids[^1];
        await arena.RegisterAsync(late, entry, default);
        await repo.SaveAsync("closed:" + entry.Date, JsonSerializer.Serialize(new ArenaClose(new() { [late] = "配装失效：功法" }, [], [late]),
            Domain.Persistence.PersistenceJson.Options), default);
        Assert.False(await repo.SaveBatchAsync(new() { [key] = "{}" }, default, 1));
        void Online(Guid id, double experience, bool invalid = false)
        {
            var state = PlayerAggregate.Create(new(id), new(id), "备份", clock.Now, fixture.Catalog.Fingerprint).ExportState();
            fixture.Online = new(id, id.ToString(), "备份", state.StateVersion, clock.Now, state with
            {
                Progression = state.Progression with { CombatExperience = experience },
                Loadout = invalid ? state.Loadout with { AbilitySlots = [new(null, 1), new("ability.heavy-slash", 1)] } : state.Loadout,
                LearnedAbilities = []
            }, 0, []);
        }
        Online(late, 300, true);
        using var resumed = Start();
        await resumed.TickAsync(default);
        var amended = JsonSerializer.Deserialize<ArenaSeason>((await repo.LoadAsync(default))[key], Domain.Persistence.PersistenceJson.Options)!;
        Assert.Equal(originalCup.Seed, amended.Seed);
        Assert.Equal(4, amended.Mirrors.Count);
        foreach (var (id, mirror) in originalCup.Mirrors) Assert.Equal(mirror.Fighter, amended.Mirrors[id].Fighter);
        Assert.Contains("已跳过", (await resumed.HomeAsync(late, default)).Entries.Single(e => e.Realm).Error);
        var backup = new ArenaBackupDto(true, entry.Date, "");
        await Assert.ThrowsAsync<ArenaError>(() => resumed.SaveBackupAsync(late, backup, default));
        foreach (var minute in new[] { 115, 125, 131 })
        {
            clock.Now = new DateTimeOffset(2030, 1, 8, 18, 0, 0, ArenaDay.Zone).AddMinutes(minute);
            foreach (var id in ids)
            {
                Online(id, minute);
                await resumed.SaveBackupAsync(id, backup, default);
            }
        }
        using var catchingUp = Start();
        await catchingUp.TickAsync(default);
        var semi = (await catchingUp.HomeAsync(late, default)).Cups.Single().Matches.First();
        var winner = Guid.Parse(semi.Winner);
        Assert.Equal(115, (await catchingUp.ProfileAsync(winner, null, null, original.Key, semi.Key, default)).Profile.CombatExperience);
        clock.Now = clock.Now.AddMinutes(1);
        Online(winner, 132);
        await catchingUp.SaveBackupAsync(winner, backup, default);
        await catchingUp.TickAsync(default);
        Assert.Equal(125, (await catchingUp.ProfileAsync(winner, null, null, original.Key, "s2-0", default)).Profile.CombatExperience);
        clock.Now = clock.Now.AddMinutes(5);
        await catchingUp.TickAsync(default);
        Assert.DoesNotContain("uploads", (await repo.LoadAsync(default))[$"signup:{winner:D}:True"]);
    }

    [Fact]
    public async Task Arena_ThreeWayDoubleElimination_RebuildsNextRoundAfterRestart()
    {
        await using var fixture = await MailFixture.CreateAsync();
        await fixture.Sql("TRUNCATE game.arena_states, game.arena_replays, game.arena_rewards");
        var clock = new CupClock(new DateTimeOffset(2030, 1, 13, 17, 59, 0, ArenaDay.Zone));
        using var ecs = new DaoHua.Ecs.EcsGameRuntime(fixture.Catalog, clock.Now);
        var battles = new ArenaBattles(fixture, new PostgresSectionRepository(fixture.Source, NullLogger<PostgresSectionRepository>.Instance),
            new PostgresAssetRepository(fixture.Source), fixture.Catalog, ecs);
        ArenaRuntime Start() => new(new PostgresArenaRepository(fixture.Source), battles, clock, NullLogger<ArenaRuntime>.Instance, fixture.Runtime);
        using var arena = Start();
        await arena.TickAsync(default);
        var entry = new ArenaRegistrationDto(false, "2030-01-13", true, "");
        var id = Guid.Empty;
        foreach (var name in new[] { "论剑甲", "论剑乙", "论剑丙", "论剑丁" })
        {
            id = await fixture.CreatePlayerAsync(name, TimeSpan.Zero, false);
            await arena.RegisterAsync(id, entry, default);
        }
        await arena.RegisterAsync(id, entry with { Auto = false }, default);
        clock.Now = clock.Now.AddMinutes(1);
        await arena.TickAsync(default);
        using var restarted = Start();
        clock.Now = clock.Now.AddHours(4);
        for (var i = 0; i < 7; i++) await restarted.TickAsync(default);
        var cup = Assert.Single((await restarted.HomeAsync(id, default)).Cups, x => x.Date == entry.Date);
        Assert.True(cup.Finished);
        Assert.Equal(3, cup.Players.Length);
        Assert.InRange(cup.Matches.Length, 4, 5);
        Assert.DoesNotContain(id.ToString(), cup.Places.Keys);
        clock.Now = clock.Now.AddDays(1);
        var automatic = (await restarted.HomeAsync(id, default)).Entries.Single(e => !e.Realm);
        Assert.False(automatic.Enrolled);
        Assert.Null(automatic.Preview);
        var player = PlayerAggregate.Create(new(id), new(id), "论剑丁", clock.Now, fixture.Catalog.Fingerprint).ExportState();
        var preset = Guid.NewGuid();
        fixture.Online = new(id, id.ToString(), "论剑丁", player.StateVersion, clock.Now, player with
        {
            Progression = player.Progression with { CombatExperience = 100 },
            Loadout = player.Loadout with { Presets = [new(preset, "下届", PlayerLoadoutPresets.Empty)] }
        }, 0, []);
        await restarted.RegisterAsync(id, entry with { Date = automatic.Date, PresetId = preset.ToString() }, default);
        clock.Now = DateTimeOffset.FromUnixTimeMilliseconds(automatic.CutoffMs);
        // 截止时预设已删除，应按此时的当前角色参赛并明确提示，而非沿用设置时的镜像。
        fixture.Online = new(id, id.ToString(), "论剑丁", player.StateVersion, clock.Now, player with
        {
            Progression = player.Progression with { CombatExperience = 200 },
            Settings = player.Settings with { AutoUseSlots = [new(AutoUseBar.Combat, 0, "item.zhixue-powder", 1, true, 0, 0)] }
        }, 0, []);
        await restarted.TickAsync(default);
        fixture.Online = null;
        var grouped = Assert.Single((await restarted.HomeAsync(id, default)).Entries, e => !e.Realm);
        Assert.True(grouped.Enrolled);
        Assert.NotEmpty(grouped.Error);
        var saved = (await restarted.ProfileAsync(id, false, null, null, null, default)).Profile;
        Assert.Equal(200, saved.CombatExperience);
        Assert.Equal("item.zhixue-powder", Assert.Single(saved.Consumables).Id);
        var autoId = Guid.Parse(cup.Players[0].Id);
        Assert.NotNull(Assert.Single((await restarted.HomeAsync(autoId, default)).Entries, e => !e.Realm).Preview);
    }

    [Fact]
    public async Task ArenaReward_RollsBackOnFailure_AndCannotResendAfterClaimAndDeletion()
    {
        await using var fixture = await MailFixture.CreateAsync();
        var player = await fixture.CreatePlayerAsync("论道魁首", TimeSpan.Zero, isBot: false);
        var key = $"realm:{player:D}";
        Task Send(PostgresArenaRepository arena, Guid recipient) =>
            arena.RewardAsync(key, recipient.ToString("D"), "境界论道冠军", 1500, 2, 3, CancellationToken.None);

        var repo = new PostgresArenaRepository(fixture.Source);
        var failure = await Assert.ThrowsAsync<MailOperationException>(() => Send(repo, Guid.NewGuid()));
        Assert.Equal(MailOperationFailure.NotFound, failure.Failure);
        await Send(repo, player);
        await Send(repo, player);
        var mail = Assert.Single((await fixture.Runtime.ListMailsAsync(player)).Mails);
        Assert.Equal("境界论道冠军", mail.Title);
        await fixture.Runtime.ClaimSingleAsync(player, mail.MailKey);
        Assert.Equal(1500d, await fixture.GetAssetBalanceAsync(player, "item.gongde-bound"));
        Assert.Equal(2d, await fixture.GetAssetBalanceAsync(player, "item.awakening-stone"));
        Assert.Equal(3d, await fixture.GetAssetBalanceAsync(player, "item.zhuji-pill"));
        await fixture.Runtime.DeleteSingleAsync(player, mail.MailKey);
        await Send(new PostgresArenaRepository(fixture.Source), player);
        Assert.Empty((await fixture.Runtime.ListMailsAsync(player)).Mails);
    }

    /// <summary>
    /// 1. 群发公告全服仅写 1 行，未读未领玩家在 player_mail_states 为 0 行；
    /// 2. 列表省略正文 body，点击详情按需加载并标已读且不产生未领取冲突；
    /// 3. onlyExistingPlayers 严格区分存量老号与公告后注册新号；
    /// 4. Bot 账号在摘要、列表和领奖上彻底隔离。
    /// </summary>
    [Fact]
    public async Task DualTrackBroadcast_ZeroIdleStateRows_ExistingScope_AndBotIsolation()
    {
        await using var fixture = await MailFixture.CreateAsync();
        var oldHuman = await fixture.CreatePlayerAsync("老修士", createdAtOffset: TimeSpan.FromHours(-2), isBot: false);
        var idleHuman = await fixture.CreatePlayerAsync("挂机修士", createdAtOffset: TimeSpan.FromHours(-3), isBot: false);
        var botPlayer = await fixture.CreatePlayerAsync("试炼傀儡", createdAtOffset: TimeSpan.FromHours(-3), isBot: true);

        // 1. 发两条全服群发：一条仅存量老玩家（带灵石奖励），一条面向包含未来新号的所有人。
        var existingOnly = await fixture.Runtime.SendBroadcastMailAsync(new OpsSendBroadcastMailRequest(
            Title: "老修士补偿",
            Body: "仅停服前已创角修士可见，含 {{item:currency.spirit-stone|灵石}}。",
            SenderName: "仙门执事",
            Attachments: [new MailAttachmentDto("currency.spirit-stone", 300)],
            OnlyExistingPlayers: true,
            ExpireDays: 7));

        // 随后创一个晚于第一条广播、早于第二条广播的新号。
        await Task.Delay(30);
        var newcomer = await fixture.CreatePlayerAsync("新飞升修士", createdAtOffset: TimeSpan.Zero, isBot: false);

        var openAll = await fixture.Runtime.SendBroadcastMailAsync(new OpsSendBroadcastMailRequest(
            Title: "全员欢迎函",
            Body: "新老修士皆可见。",
            SenderName: "道化司",
            Attachments: [],
            OnlyExistingPlayers: false,
            ExpireDays: 7));

        // 物理存储验证：broadcast_mails 仅 2 行，player_mail_states 此时必须为 0 行（零按人写放大）。
        Assert.Equal(2L, await fixture.CountAsync("SELECT count(*) FROM social.broadcast_mails"));
        Assert.Equal(0L, await fixture.CountAsync("SELECT count(*) FROM social.player_mail_states"));

        // 老玩家与挂机不打开邮件的玩家均可算得红点摘要；Bot 恒为 0。
        var oldSummary = await fixture.Runtime.GetSummaryAsync(oldHuman);
        Assert.Equal(2, oldSummary.UnreadCount);
        Assert.Equal(1, oldSummary.ClaimableCount);

        var idleSummary = await fixture.Runtime.GetSummaryAsync(idleHuman);
        Assert.Equal(2, idleSummary.UnreadCount);
        Assert.Equal(1, idleSummary.ClaimableCount);
        Assert.Equal(0L, await fixture.CountAsync("SELECT count(*) FROM social.player_mail_states"));

        var botSummary = await fixture.Runtime.GetSummaryAsync(botPlayer);
        Assert.Equal(0, botSummary.UnreadCount);
        Assert.Equal(0, botSummary.ClaimableCount);
        Assert.Empty((await fixture.Runtime.ListMailsAsync(botPlayer)).Mails);

        // 新号只能看到 openAll，看不到 existingOnly。
        var newcomerList = await fixture.Runtime.ListMailsAsync(newcomer);
        var newcomerMail = Assert.Single(newcomerList.Mails);
        Assert.Equal(openAll.MailKey, newcomerMail.MailKey);
        Assert.Equal(newcomerList.Summary, await fixture.Runtime.GetSummaryAsync(newcomer));

        // 老玩家在列表中看到 2 封，点击 details 后懒建 1 行 state 并标记已读；未交互玩家依然是 0 行。
        var oldDetail = await fixture.Runtime.GetDetailAndMarkReadAsync(oldHuman, existingOnly.MailKey);
        Assert.Contains("currency.spirit-stone", oldDetail.Mail.Body);
        Assert.True(oldDetail.Mail.IsRead);
        Assert.Equal(1, oldDetail.Summary.UnreadCount);
        Assert.Equal(1, oldDetail.Summary.ClaimableCount);
        Assert.Equal(oldDetail.Summary, (await fixture.Runtime.ListMailsAsync(oldHuman)).Summary);
        Assert.Equal(oldDetail.Summary, await fixture.Runtime.GetSummaryAsync(oldHuman, false, DateTimeOffset.UtcNow.AddHours(-2)));
        Assert.Equal(1L, await fixture.CountAsync("SELECT count(*) FROM social.player_mail_states WHERE player_id = $1", oldHuman));
        Assert.Equal(0L, await fixture.CountAsync("SELECT count(*) FROM social.player_mail_states WHERE player_id = $1", idleHuman));

        // Bot 强行领奖必须被拒绝。
        var ex = await Assert.ThrowsAsync<MailOperationException>(async () =>
            await fixture.Runtime.ClaimSingleAsync(botPlayer, existingOnly.MailKey));
        Assert.Equal(MailOperationFailure.BotRestricted, ex.Failure);
        Assert.Equal(0d, await fixture.GetAssetBalanceAsync(botPlayer, "currency.spirit-stone"));
    }

    /// <summary>
    /// 领奖原子性、幂等性（重复领取不重复发奖）、Wallet 热同步回调、
    /// 未领附件禁止删除（409）、批量删除已读跳过未领，以及过期广播状态位图紧缩回收。
    /// </summary>
    [Fact]
    public async Task MailReplies_ReadSummaryWithoutRentingASecondConnection()
    {
        await using var fixture = await MailFixture.CreateAsync();
        var player = await fixture.CreatePlayerAsync("单连接传书", TimeSpan.FromHours(-1), isBot: false);
        var settings = new NpgsqlConnectionStringBuilder(PostgresTestSchema.RequireConnectionString("传书单连接回执"))
        {
            MaxPoolSize = 1, MinPoolSize = 0, Timeout = 3
        };
        await using var source = NpgsqlDataSource.Create(settings.ConnectionString);
        var runtime = new MailRuntime(new PostgresMailRepository(source, fixture), fixture.Catalog);
        var broadcast = await runtime.SendBroadcastMailAsync(new OpsSendBroadcastMailRequest(
            Title: "群发", Body: "已读后删除", SenderName: "司库", Attachments: null,
            OnlyExistingPlayers: true, ExpireDays: 7));
        var personal = await runtime.SendPlayerMailAsync(new OpsSendPlayerMailRequest(
            TargetPlayerId: player.ToString("D"), TargetDisplayName: null, Title: "私信", Body: "无附件",
            SenderName: "司库", Attachments: null, ExpireDays: 7));
        var personalKey = MailKeyCodec.FormatPersonal(personal.MailId);
        Assert.Equal(2, personal.Summary.UnreadCount);
        Assert.Empty((await runtime.ClaimSingleAsync(player, personalKey)).ClaimedMailKeys);
        Assert.Equal(1, (await runtime.GetDetailAndMarkReadAsync(player, personalKey)).Summary.UnreadCount);
        Assert.Equal(1, (await runtime.DeleteSingleAsync(player, personalKey)).Summary.UnreadCount);
        Assert.Equal(0, (await runtime.GetDetailAndMarkReadAsync(player, broadcast.MailKey)).Summary.UnreadCount);
        Assert.Equal(0, (await runtime.DeleteSingleAsync(player, broadcast.MailKey)).Summary.UnreadCount);
        Assert.Empty((await runtime.ClaimSingleAsync(player, "mc:0")).ClaimedMailKeys);
        Assert.Equal(0, (await runtime.DeleteSingleAsync(player, "mc:0")).Summary.UnreadCount);
        Assert.Equal(0, (await runtime.DeleteAllReadAsync(player)).Summary.UnreadCount);
    }

    [Fact]
    public async Task ClaimIdempotency_WalletSync_DeleteProtection_AndStateCompaction()
    {
        await using var fixture = await MailFixture.CreateAsync();
        var playerId = await fixture.CreatePlayerAsync("领奖测试", createdAtOffset: TimeSpan.FromHours(-1), isBot: false);

        var broadcast = await fixture.Runtime.SendBroadcastMailAsync(new OpsSendBroadcastMailRequest(
            Title: "全服灵石",
            Body: "全服补贴",
            SenderName: "道化司",
            Attachments: [new MailAttachmentDto("currency.spirit-stone", 250)],
            OnlyExistingPlayers: true,
            ExpireDays: 7));

        var personal = await fixture.Runtime.SendPlayerMailAsync(new OpsSendPlayerMailRequest(
            TargetPlayerId: playerId.ToString("D"),
            TargetDisplayName: null,
            Title: "私信丹药",
            Body: "凝气草补偿",
            SenderName: "宗门执事",
            Attachments: [new MailAttachmentDto("item.ningxue-grass", 5)],
            ExpireDays: 7));
        var personalKey = MailKeyCodec.FormatPersonal(personal.MailId);

        var personalNoAttach = await fixture.Runtime.SendPlayerMailAsync(new OpsSendPlayerMailRequest(
            TargetPlayerId: null,
            TargetDisplayName: "领奖测试",
            Title: "纯文本通知",
            Body: "无附件纯文",
            SenderName: "道化司",
            Attachments: null,
            ExpireDays: 7));
        var noAttachKey = MailKeyCodec.FormatPersonal(personalNoAttach.MailId);

        // 先读 personalNoAttach 与 personal（后者保留未领附件），再执行删除拦截与删除已读验证。
        await fixture.Runtime.MarkReadAsync(playerId, noAttachKey);
        await fixture.Runtime.MarkReadAsync(playerId, personalKey);

        // 未领附件单封删除必须抛出 HasUnclaimedAttachments。
        var blocked = await Assert.ThrowsAsync<MailOperationException>(async () =>
            await fixture.Runtime.DeleteSingleAsync(playerId, personalKey));
        Assert.Equal(MailOperationFailure.HasUnclaimedAttachments, blocked.Failure);

        // 批量删除已读：应当删掉已读无附件的 noAttachKey，保留已读但未领附件的 personalKey。
        var delRead = await fixture.Runtime.DeleteAllReadAsync(playerId);
        Assert.Equal([noAttachKey], delRead.DeletedMailKeys);
        Assert.Equal(1, delRead.SkippedUnclaimedCount);

        // 单封领取广播附件并二次重复领（幂等）：余额精确 250，且触发 1 次 Wallet 热同步。
        var claim1 = await fixture.Runtime.ClaimSingleAsync(playerId, broadcast.MailKey);
        Assert.Equal([broadcast.MailKey], claim1.ClaimedMailKeys);
        Assert.Equal(250d, await fixture.GetAssetBalanceAsync(playerId, "currency.spirit-stone"));
        Assert.Contains(playerId, fixture.WalletReloadedPlayers);
        Assert.Contains(playerId, fixture.ParticipationEnteredPlayers);

        var claimReplay = await fixture.Runtime.ClaimSingleAsync(playerId, broadcast.MailKey);
        Assert.Empty(claimReplay.ClaimedMailKeys);
        Assert.Equal(250d, await fixture.GetAssetBalanceAsync(playerId, "currency.spirit-stone"));

        // 一键领取剩余的 personalKey：精确发 5 株凝气草，并写入 economy.transactions(transaction_type='mail.claim')。
        var claimAll = await fixture.Runtime.ClaimAllAsync(playerId);
        Assert.Equal([personalKey], claimAll.ClaimedMailKeys);
        Assert.Equal(5d, await fixture.GetAssetBalanceAsync(playerId, "item.ningxue-grass"));
        Assert.True(await fixture.CountAsync(
            "SELECT count(*) FROM economy.transactions WHERE actor_id = $1 AND transaction_type = 'mail.claim'", playerId) >= 2);

        // 领取完毕后，允许删除已读且已领的 personalKey。
        var delClaimed = await fixture.Runtime.DeleteSingleAsync(playerId, personalKey);
        Assert.Equal([personalKey], delClaimed.DeletedMailKeys);

        // 使广播在数据库中过期并失效缓存：player_mail_states 中的旧广播 ID 应在下一次状态写入时被紧缩清除。
        await fixture.Sql("UPDATE social.broadcast_mails SET expires_at = now() - interval '1 second' WHERE broadcast_id = $1", broadcast.BroadcastId);
        await fixture.Runtime.ForceRefreshBroadcastCacheAsync();

        var b2 = await fixture.Runtime.SendBroadcastMailAsync(new OpsSendBroadcastMailRequest(
            Title: "触发紧缩",
            Body: "触发 state 数组按活跃 ID 交集压实",
            SenderName: null,
            Attachments: null,
            OnlyExistingPlayers: true,
            ExpireDays: 7));
        await fixture.Runtime.MarkReadAsync(playerId, b2.MailKey);
        // MarkRead 会按当前活跃广播压实数组，已过期的 broadcast.BroadcastId 必须从 claimed_ids 移除。
        Assert.Equal(0L, await fixture.CountAsync("SELECT cardinality(claimed_ids)::bigint FROM social.player_mail_states WHERE player_id = $1", playerId));

        // 撤销 b2 后通过「删除已读」触发滞留状态压实，此时全部交集为空，稀疏状态行应被物理回收。
        Assert.True(await fixture.Runtime.RevokeBroadcastMailAsync(b2.BroadcastId));
        await fixture.Runtime.DeleteAllReadAsync(playerId);
        Assert.Equal(0L, await fixture.CountAsync("SELECT count(*) FROM social.player_mail_states WHERE player_id = $1", playerId));
    }

    /// <summary>
    /// 单玩家超过 100 封个人邮件时自动按「最老且无待领附件（已读优先）」顺序修剪，保留待领奖励及最新邮件。
    /// </summary>
    [Fact]
    public async Task PersonalMailbox_Enforces100MailCap_PreservingUnreadOrUnclaimedFirst()
    {
        await using var fixture = await MailFixture.CreateAsync();
        var playerId = await fixture.CreatePlayerAsync("邮箱满上限", createdAtOffset: TimeSpan.FromHours(-1), isBot: false);

        // 插入 100 封测试个人邮件：第 1 封未领附件且较旧（应被保留），第 2 封已读无附件（应被优先修剪）。
        var now = DateTimeOffset.UtcNow;
        Guid protectedAttachmentId = Guid.Empty;
        Guid prunableReadId = Guid.Empty;

        await using (var conn = await fixture.Source.OpenConnectionAsync())
        {
            for (var i = 0; i < MailRules.MaxPlayerMails; i++)
            {
                var mailId = Guid.NewGuid();
                var createdAt = now.AddMinutes(-200 + i);
                var isFirstWithAttachment = i == 0;
                var isSecondReadNoAttach = i == 1;
                if (isFirstWithAttachment) protectedAttachmentId = mailId;
                if (isSecondReadNoAttach) prunableReadId = mailId;

                var attachmentsJson = isFirstWithAttachment
                    ? """[{"itemId":"currency.spirit-stone","quantity":50}]"""
                    : "[]";
                var isRead = !isFirstWithAttachment;

                await using var cmd = new NpgsqlCommand("""
                    INSERT INTO social.player_mails
                        (mail_id, player_id, title, body, sender_name, attachments, has_attachments, is_read, is_claimed, created_at, expires_at)
                    VALUES ($1, $2, $3, '正文', '道化司', $4::jsonb, $5, $6, false, $7, $8);
                    """, conn);
                cmd.Parameters.AddWithValue(mailId);
                cmd.Parameters.AddWithValue(playerId);
                cmd.Parameters.AddWithValue($"历史#{i}");
                cmd.Parameters.AddWithValue(attachmentsJson);
                cmd.Parameters.AddWithValue(isFirstWithAttachment);
                cmd.Parameters.AddWithValue(isRead);
                cmd.Parameters.AddWithValue(createdAt);
                cmd.Parameters.AddWithValue(now.AddDays(10));
                await cmd.ExecuteNonQueryAsync();
            }
        }

        // 发入第 101 封，触发修剪回 100 封。
        await fixture.Runtime.SendPlayerMailAsync(new OpsSendPlayerMailRequest(
            TargetPlayerId: playerId.ToString("D"),
            TargetDisplayName: null,
            Title: "第101封新邮件",
            Body: "最新邮件",
            SenderName: "道化司",
            Attachments: null,
            ExpireDays: 7));

        Assert.Equal(100L, await fixture.CountAsync("SELECT count(*) FROM social.player_mails WHERE player_id = $1", playerId));
        // 最老已读无附件的第 2 封被优先裁剪；未领附件的第 1 封虽然更早但保留。
        Assert.Equal(0L, await fixture.CountAsync("SELECT count(*) FROM social.player_mails WHERE mail_id = $1", prunableReadId));
        Assert.Equal(1L, await fixture.CountAsync("SELECT count(*) FROM social.player_mails WHERE mail_id = $1", protectedAttachmentId));
        var mailbox = await fixture.Runtime.ListMailsAsync(playerId);
        Assert.Equal(100, mailbox.Mails.Count);
        Assert.Equal(new MailSummaryDto(2, 1, false), mailbox.Summary);
        Assert.Equal(mailbox.Summary, await fixture.Runtime.GetSummaryAsync(playerId));
    }

    /// <summary>
    /// 真实 HTTP 端点集成测试：玩家 /api/v1/mails/* 列表省略正文、详情标已读、409 未领删拦，
    /// 以及 /ops/api/actions/mail-* 未携带 X-Ops-Token 返回 401、带合法令牌成功发信与撤销公告。
    /// </summary>
    [Fact]
    public async Task RestAndOpsEndpoints_EnforceAuthListProjectionAndRevocation()
    {
        await using var fixture = await MailFixture.CreateAsync();
        var playerId = await fixture.CreatePlayerAsync("端点验证号", createdAtOffset: TimeSpan.FromHours(-1), isBot: false);
        var sessions = new SessionRegistry();

        var builder = WebApplication.CreateBuilder();
        builder.WebHost.UseUrls("http://127.0.0.1:0");
        builder.Services.AddAuthentication("test")
            .AddScheme<AuthenticationSchemeOptions, TestAuthHandler>("test", _ => { });
        builder.Services.AddAuthorization();
        builder.Services.AddRateLimiter(options =>
            options.AddFixedWindowLimiter("command", opt => { opt.PermitLimit = 100; opt.Window = TimeSpan.FromMinutes(1); }));
        builder.Services.AddSingleton(new MailRuntime(new PostgresMailRepository(fixture.Source, fixture), fixture.Catalog, sessions, fixture));
        builder.Services.AddSingleton(new OpsOptions(true, "/ops", 500, OpsToken));

        var app = builder.Build();
        app.UseAuthentication();
        app.UseAuthorization();
        app.UseRateLimiter();
        MailEndpoints.Map(app);
        var opsGroup = app.MapGroup("/ops");
        opsGroup.AddEndpointFilter(async (ctx, next) =>
        {
            if (OpsPanel.RejectUnauthorized(ctx.HttpContext, new OpsOptions(true, "/ops", 500, OpsToken)) is { } rejected)
                return rejected;
            return await next(ctx);
        });
        opsGroup.MapOpsMailActions();
        await app.StartAsync();

        try
        {
            using var client = new HttpClient { BaseAddress = new Uri(app.Urls.Single()) };

            // 1. Ops 未传令牌拒绝 401。
            var unauthorizedOps = await client.PostAsJsonAsync("/ops/api/actions/mail-send-broadcast", new
            {
                title = "未鉴权公告",
                body = "不应通过",
                onlyExistingPlayers = true,
                attachments = Array.Empty<object>(),
            });
            Assert.Equal(HttpStatusCode.Unauthorized, unauthorizedOps.StatusCode);

            // 2. 带正确令牌发布带附件的全服公告。
            client.DefaultRequestHeaders.Add(OpsPanel.TokenHeader, OpsToken);
            var sendBroadcastResp = await client.PostAsJsonAsync("/ops/api/actions/mail-send-broadcast", new
            {
                title = "HTTP 测试群发",
                body = "请领取灵石",
                senderName = "司库长老",
                onlyExistingPlayers = true,
                expireDays = 7,
                attachments = new[] { new { itemId = "currency.spirit-stone", quantity = 88 } },
            });
            Assert.Equal(HttpStatusCode.OK, sendBroadcastResp.StatusCode);
            var sentJson = await sendBroadcastResp.Content.ReadFromJsonAsync<JsonElement>();
            var broadcastId = sentJson.GetProperty("broadcastId").GetInt64();
            var mailKey = MailKeyCodec.FormatBroadcast(broadcastId);

            // 3. 玩家端点：未登录 401；登录后 GET 列表不带 body。
            Assert.Equal(HttpStatusCode.Unauthorized, (await client.GetAsync("/api/v1/mails/")).StatusCode);
            Assert.Equal(HttpStatusCode.Unauthorized, (await client.GetAsync("/api/v1/mails/summary")).StatusCode);
            client.DefaultRequestHeaders.Add("x-test-player", playerId.ToString("D"));

            var listResp = await client.GetAsync("/api/v1/mails/");
            Assert.Equal(HttpStatusCode.OK, listResp.StatusCode);
            using var summaryResp = await client.GetAsync("/api/v1/mails/summary");
            Assert.True(summaryResp.Headers.CacheControl?.Private);
            Assert.True(summaryResp.Headers.CacheControl?.NoStore);
            var summary = await summaryResp.Content.ReadFromJsonAsync<JsonElement>();
            Assert.Equal(3, summary.EnumerateObject().Count());
            Assert.Equal(1, summary.GetProperty("unreadCount").GetInt32());
            using (var doc = JsonDocument.Parse(await listResp.Content.ReadAsStringAsync()))
            {
                Assert.True(JsonElement.DeepEquals(doc.RootElement.GetProperty("summary"), summary));
                var row = doc.RootElement.GetProperty("mails")[0];
                Assert.Equal(mailKey, row.GetProperty("mailKey").GetString());
                Assert.False(row.TryGetProperty("body", out _));
            }

            async Task<HttpResponseMessage> RecheckList()
            {
                using var request = new HttpRequestMessage(HttpMethod.Get, "/api/v1/mails/");
                request.Headers.IfNoneMatch.Add(listResp.Headers.ETag!);
                return await client.SendAsync(request);
            }
            using var unchanged = await RecheckList();
            Assert.Equal(HttpStatusCode.NotModified, unchanged.StatusCode);
            Assert.Empty(await unchanged.Content.ReadAsByteArrayAsync());

            // 4. 点开详情（同步标已读并下发 body），未领时 DELETE 必须返回 409 Conflict。
            var caller = new WebSocketSession(playerId, 4);
            var peer = new WebSocketSession(playerId, 4);
            var admission = new Server.Clean.Admission.OpenHelloAdmissionHook(sessions);
            var policy = new Server.Clean.AccountAbuse.AccountRiskPolicy(Enabled: false);
            Assert.True(admission.Admit(caller, "caller", null, policy).Accepted);
            Assert.True(admission.Admit(peer, "peer", null, policy).Accepted);
            var hello = Guid.NewGuid();
            caller.CommitHelloAck(hello);
            peer.CommitHelloAck(Guid.NewGuid());
            client.DefaultRequestHeaders.Add("X-DaoHua-Hello", hello.ToString("D"));
            var detailResp = await client.GetAsync($"/api/v1/mails/{Uri.EscapeDataString(mailKey)}");
            Assert.Equal(HttpStatusCode.OK, detailResp.StatusCode);
            Assert.False(caller.Outbound.TryRead(out _));
            Assert.True(peer.Outbound.TryRead(out var pushed));
            Assert.Equal(WireMessageType.MailSummary, WireEnvelopeCodec.Decode(pushed).MessageType);
            client.DefaultRequestHeaders.Remove("X-DaoHua-Hello");
            Assert.True(detailResp.Headers.CacheControl?.NoStore);
            using var readList = await RecheckList();
            Assert.Equal(HttpStatusCode.OK, readList.StatusCode);
            Assert.NotEqual(listResp.Headers.ETag, readList.Headers.ETag);
            var readSummary = await client.GetFromJsonAsync<MailSummaryDto>("/api/v1/mails/summary");
            Assert.Equal(new MailSummaryDto(0, 1, false), readSummary);
            using (var doc = JsonDocument.Parse(await detailResp.Content.ReadAsStringAsync()))
            {
                Assert.Equal("请领取灵石", doc.RootElement.GetProperty("mail").GetProperty("body").GetString());
                Assert.True(doc.RootElement.GetProperty("mail").GetProperty("isRead").GetBoolean());
            }

            var conflictDelete = await client.DeleteAsync($"/api/v1/mails/{Uri.EscapeDataString(mailKey)}");
            Assert.Equal(HttpStatusCode.Conflict, conflictDelete.StatusCode);

            // 5. Ops 列表查询 & 撤销公告后玩家列表中立即消失。
            var listOpsResp = await client.GetAsync("/ops/api/mails/broadcasts");
            Assert.Equal(HttpStatusCode.OK, listOpsResp.StatusCode);
            var revokeResp = await client.PostAsJsonAsync("/ops/api/actions/mail-revoke-broadcast", new { broadcastId });
            Assert.Equal(HttpStatusCode.OK, revokeResp.StatusCode);

            var afterRevoke = await client.GetFromJsonAsync<MailListResponseDto>("/api/v1/mails/", ProtocolJson.Options);
            Assert.DoesNotContain(afterRevoke!.Mails, m => m.MailKey == mailKey);

            // 6. 永不过期 + 面向含未来新号（onlyExistingPlayers=false, neverExpire=true）接口端到端校验
            var permanentResp = await client.PostAsJsonAsync("/ops/api/actions/mail-send-broadcast", new
            {
                title = "永不过期全员功德",
                body = "所有账号可领",
                senderName = "道化司",
                onlyExistingPlayers = false,
                neverExpire = true,
                attachments = new[] { new { itemId = "item.gongde-bound", quantity = 1000 } },
            });
            Assert.Equal(HttpStatusCode.OK, permanentResp.StatusCode);
            var permJson = await permanentResp.Content.ReadFromJsonAsync<JsonElement>();
            Assert.Equal(JsonValueKind.Null, permJson.GetProperty("expiresAt").ValueKind);

            var listWithPerm = await client.GetFromJsonAsync<MailListResponseDto>("/api/v1/mails/", ProtocolJson.Options);
            var permItem = Assert.Single(listWithPerm!.Mails);
            Assert.Null(permItem.ExpiresAt);
            Assert.False(permItem.OnlyExistingPlayers);
        }
        finally
        {
            await app.StopAsync();
        }
    }

    /// <summary>
    /// 永不过期邮件（NeverExpire=true, OnlyExistingPlayers=false）：
    /// 1. 既对历史账号生效，也对邮件发出之后注册的新账号生效且均可领取 1000 绑定功德；
    /// 2. 留存清理任务（PruneAsync）只清理有限过期邮件，绝不删除永不过期邮件。
    /// </summary>
    [Fact]
    public async Task NeverExpireBroadcast_CoversFutureAccounts_AndSurvivesRetentionPrune()
    {
        await using var fixture = await MailFixture.CreateAsync();
        var veteran = await fixture.CreatePlayerAsync("先行修士", createdAtOffset: TimeSpan.FromDays(-10), isBot: false);

        var permBroadcast = await fixture.Runtime.SendBroadcastMailAsync(new OpsSendBroadcastMailRequest(
            Title: "太初长存馈赠",
            Body: "奉上 {{item:item.gongde-bound|功德·绑定}} ×1000。",
            SenderName: "道化司",
            Attachments: [new MailAttachmentDto("item.gongde-bound", 1000)],
            OnlyExistingPlayers: false,
            ExpireDays: null,
            NeverExpire: true));
        Assert.Null(permBroadcast.ExpiresAt);

        await Task.Delay(30);
        var futurePlayer = await fixture.CreatePlayerAsync("后起新秀", createdAtOffset: TimeSpan.Zero, isBot: false);

        var retention = new PostgresRetentionRepository(
            fixture.Source,
            new ServerOptions(
                "test",
                "Host=unused;Database=unused",
                128,
                TimeSpan.FromSeconds(1),
                TimeSpan.FromSeconds(30),
                64,
                TimeSpan.FromSeconds(1),
                TimeSpan.FromDays(30),
                64 * 1024,
                128,
                1,
                0,
                EnableSchemaBootstrap: false),
            NullLogger<PostgresRetentionRepository>.Instance);
        await retention.PruneAsync(DateTimeOffset.UtcNow.AddYears(10));

        await fixture.Runtime.ForceRefreshBroadcastCacheAsync();
        var active = await fixture.Runtime.GetActiveBroadcastsAsync();
        Assert.Contains(active, b => b.BroadcastId == permBroadcast.BroadcastId && b.ExpiresAt is null);

        var veteranClaim = await fixture.Runtime.ClaimSingleAsync(veteran, permBroadcast.MailKey);
        Assert.Equal([permBroadcast.MailKey], veteranClaim.ClaimedMailKeys);
        Assert.Equal(1000d, await fixture.GetAssetBalanceAsync(veteran, "item.gongde-bound"));

        var futureList = await fixture.Runtime.ListMailsAsync(futurePlayer);
        var futureMail = Assert.Single(futureList.Mails);
        Assert.Null(futureMail.ExpiresAt);
        var futureClaim = await fixture.Runtime.ClaimAllAsync(futurePlayer);
        Assert.Equal([permBroadcast.MailKey], futureClaim.ClaimedMailKeys);
        Assert.Equal(1000d, await fixture.GetAssetBalanceAsync(futurePlayer, "item.gongde-bound"));
    }

    /// <summary>
    /// 定时与循环邮件集成校验：
    /// 1. 未到点前对玩家完全不可见，到点单事务原子派发且不重复；
    /// 2. 每日循环按 maxRuns 自动推进与终结，onlyExistingPlayers 以实际派发时刻为准；
    /// 3. 个人每周定时邮件正常投递，若目标角色失效则自动暂停并落盘 lastError（不死循环报错）；
    /// 4. 留存清理仅清理超期终态计划，绝不删除 active/paused 计划。
    /// </summary>
    [Fact]
    public async Task ScheduledMails_OnceRecurringPersonalAndRetention_WorkAtomically()
    {
        await using var fixture = await MailFixture.CreateAsync();
        var baseNow = new DateTimeOffset(DateTimeOffset.UtcNow.UtcDateTime.Date.AddDays(1), TimeSpan.Zero); // 明日 00:00 UTC（东八区 08:00），永晚于 veteran 创建时刻
        var veteran = await fixture.CreatePlayerAsync("定时老修", createdAtOffset: TimeSpan.FromDays(-1), isBot: false);

        // 1. 单次全服定时邮件（预约 1 小时后）
        var onceSchedule = await fixture.Runtime.CreateScheduledMailAsync(new OpsCreateScheduledMailRequest(
            MailKind: "broadcast",
            TargetPlayerId: null,
            TargetDisplayName: null,
            Title: "预约维护补偿",
            Body: "停服补偿已到账。",
            SenderName: "道化司",
            Attachments: [new MailAttachmentDto("currency.spirit-stone", 200)],
            ScheduledAt: baseNow.AddHours(1),
            Recurrence: "once",
            TimeZoneId: "Asia/Shanghai",
            OnlyExistingPlayers: true,
            ExpireDays: 7), nowOverride: baseNow);
        Assert.Equal("active", onceSchedule.Status);
        Assert.Equal(baseNow.AddHours(1), onceSchedule.NextRunAt);

        // 未到点：派发 0 条，玩家邮箱仍为空
        Assert.Empty(await fixture.Runtime.ProcessDueScheduledMailsAsync(now: baseNow.AddMinutes(59)));
        Assert.Empty((await fixture.Runtime.ListMailsAsync(veteran)).Mails);

        // 到点派发：生成 1 条全服广播，计划变为 completed；重复扫描不再发第二封
        var onceDispatch = await fixture.Runtime.ProcessDueScheduledMailsAsync(now: baseNow.AddHours(1));
        var onceOutcome = Assert.Single(onceDispatch);
        Assert.True(onceOutcome.Succeeded);
        Assert.Equal("completed", onceOutcome.Status);
        Assert.Null(onceOutcome.NextRunAt);
        Assert.NotNull(onceOutcome.Broadcast);
        Assert.Empty(await fixture.Runtime.ProcessDueScheduledMailsAsync(now: baseNow.AddHours(1).AddSeconds(10)));
        Assert.Equal(1L, await fixture.CountAsync("SELECT count(*) FROM social.broadcast_mails"));

        var veteranMails = await fixture.Runtime.ListMailsAsync(veteran);
        Assert.Contains(veteranMails.Mails, m => m.MailKey == onceOutcome.DispatchedMailKey && m.Title == "预约维护补偿");

        // 2. 每日循环全服邮件（最多执行 2 次）
        var dailySchedule = await fixture.Runtime.CreateScheduledMailAsync(new OpsCreateScheduledMailRequest(
            MailKind: "broadcast",
            TargetPlayerId: null,
            TargetDisplayName: null,
            Title: "每日修行补给",
            Body: "每日灵石补给。",
            SenderName: "仙门执事",
            Attachments: [new MailAttachmentDto("currency.spirit-stone", 50)],
            ScheduledAt: baseNow.AddHours(2),
            Recurrence: "daily",
            TimeZoneId: "Asia/Shanghai",
            OnlyExistingPlayers: false,
            ExpireDays: 3,
            MaxRuns: 2), nowOverride: baseNow);

        var day1 = Assert.Single(await fixture.Runtime.ProcessDueScheduledMailsAsync(now: baseNow.AddHours(2)));
        Assert.True(day1.Succeeded);
        Assert.Equal("active", day1.Status);
        Assert.Equal(baseNow.AddHours(2).AddDays(1), day1.NextRunAt);

        var day2 = Assert.Single(await fixture.Runtime.ProcessDueScheduledMailsAsync(now: baseNow.AddHours(2).AddDays(1)));
        Assert.True(day2.Succeeded);
        Assert.Equal("completed", day2.Status);
        Assert.Null(day2.NextRunAt);

        var reloadedDaily = await fixture.Runtime.GetScheduledMailAsync(dailySchedule.ScheduleId);
        Assert.NotNull(reloadedDaily);
        Assert.Equal(2, reloadedDaily!.RunCount);
        Assert.Equal("completed", reloadedDaily.Status);
        Assert.Equal(day2.DispatchedMailKey, reloadedDaily.LastDispatchedMailKey);

        // 3. 个人每周定时邮件 + 目标失效自动暂停保护
        var personalSchedule = await fixture.Runtime.CreateScheduledMailAsync(new OpsCreateScheduledMailRequest(
            MailKind: "personal",
            TargetPlayerId: null,
            TargetDisplayName: "定时老修",
            Title: "每周私信俸禄",
            Body: "本周俸禄请查收。",
            SenderName: "宗门司库",
            Attachments: [new MailAttachmentDto("item.ningxue-grass", 3)],
            ScheduledAt: baseNow.AddHours(3),
            Recurrence: "weekly",
            TimeZoneId: "Asia/Shanghai",
            ExpireDays: 14), nowOverride: baseNow);
        Assert.Equal(veteran, personalSchedule.TargetPlayerId);

        var week1 = Assert.Single(await fixture.Runtime.ProcessDueScheduledMailsAsync(now: baseNow.AddHours(3)));
        Assert.True(week1.Succeeded);
        Assert.Equal("active", week1.Status);
        Assert.Equal(baseNow.AddHours(3).AddDays(7), week1.NextRunAt);
        Assert.Equal(1L, await fixture.CountAsync("SELECT count(*) FROM social.player_mails WHERE player_id = $1", veteran));

        // 模拟目标角色被封禁/失效后下周触发：自动暂停并记录 last_error，避免死循环重试
        await fixture.Sql("UPDATE identity.players SET status = 0 WHERE player_id = $1", veteran);
        var week2 = Assert.Single(await fixture.Runtime.ProcessDueScheduledMailsAsync(now: baseNow.AddHours(3).AddDays(7)));
        Assert.False(week2.Succeeded);
        Assert.Equal("paused", week2.Status);
        Assert.False(string.IsNullOrWhiteSpace(week2.ErrorMessage));
        Assert.Empty(await fixture.Runtime.ProcessDueScheduledMailsAsync(now: baseNow.AddHours(3).AddDays(7).AddMinutes(1)));

        // 4. 留存清理：只清理超过 30 天的 completed/cancelled 计划，保留 paused/active 计划
        var retention = new PostgresRetentionRepository(
            fixture.Source,
            new ServerOptions(
                "test", "Host=unused;Database=unused", 128,
                TimeSpan.FromSeconds(1), TimeSpan.FromSeconds(30), 64,
                TimeSpan.FromSeconds(1), TimeSpan.FromDays(30), 64 * 1024, 128, 1, 0,
                EnableSchemaBootstrap: false),
            NullLogger<PostgresRetentionRepository>.Instance);
        await retention.PruneAsync(baseNow.AddDays(60));
        Assert.Null(await fixture.Runtime.GetScheduledMailAsync(onceSchedule.ScheduleId));
        Assert.Null(await fixture.Runtime.GetScheduledMailAsync(dailySchedule.ScheduleId));
        Assert.NotNull(await fixture.Runtime.GetScheduledMailAsync(personalSchedule.ScheduleId));
    }

    /// <summary>
    /// Ops 定时邮件 HTTP API 端到端测试：鉴权、创建、参数护栏、查询/详情、局部更新与启停、取消后不可再改。
    /// </summary>
    [Fact]
    public async Task ScheduledMailOpsEndpoints_FullLifecycleViaHttpApi()
    {
        await using var fixture = await MailFixture.CreateAsync();

        var builder = WebApplication.CreateBuilder();
        builder.WebHost.UseUrls("http://127.0.0.1:0");
        builder.Services.AddSingleton(fixture.Runtime);
        builder.Services.AddSingleton(new OpsOptions(true, "/ops", 500, OpsToken));
        var app = builder.Build();
        var opsGroup = app.MapGroup("/ops");
        opsGroup.AddEndpointFilter(async (ctx, next) =>
        {
            if (OpsPanel.RejectUnauthorized(ctx.HttpContext, new OpsOptions(true, "/ops", 500, OpsToken)) is { } rejected)
                return rejected;
            return await next(ctx);
        });
        opsGroup.MapOpsMailActions();
        await app.StartAsync();

        try
        {
            using var client = new HttpClient { BaseAddress = new Uri(app.Urls.Single()) };
            var futureAt = DateTimeOffset.UtcNow.AddHours(6);

            // 1. 无令牌访问返回 401
            Assert.Equal(HttpStatusCode.Unauthorized, (await client.GetAsync("/ops/api/mails/schedules")).StatusCode);
            client.DefaultRequestHeaders.Add(OpsPanel.TokenHeader, OpsToken);

            // 2. 预约过去时间被 400 拦截（防止 AI 填错日期瞬间误发）
            var pastResp = await client.PostAsJsonAsync("/ops/api/actions/mail-schedule-create", new
            {
                mailKind = "broadcast",
                title = "过去时间误发拦截",
                body = "不应创建成功",
                recurrence = "once",
                scheduledAt = DateTimeOffset.UtcNow.AddHours(-2),
            });
            Assert.Equal(HttpStatusCode.BadRequest, pastResp.StatusCode);

            // 3. 创建每月循环全服邮件
            var createResp = await client.PostAsJsonAsync("/ops/api/actions/mail-schedule-create", new
            {
                mailKind = "broadcast",
                title = "月度灵石礼盒",
                body = "每月固定发放 {{item:currency.spirit-stone|灵石}}。",
                senderName = "道化司",
                attachments = new[] { new { itemId = "currency.spirit-stone", quantity = 500 } },
                onlyExistingPlayers = true,
                expireDays = 15,
                recurrence = "monthly",
                timeZoneId = "Asia/Shanghai",
                scheduledAt = futureAt,
            });
            Assert.Equal(HttpStatusCode.OK, createResp.StatusCode);
            var createdJson = await createResp.Content.ReadFromJsonAsync<JsonElement>();
            var scheduleId = createdJson.GetProperty("schedule").GetProperty("scheduleId").GetInt64();
            Assert.Equal("monthly", createdJson.GetProperty("schedule").GetProperty("recurrence").GetString());
            Assert.Equal("active", createdJson.GetProperty("schedule").GetProperty("status").GetString());

            // 4. 查询列表与单条详情
            var listResp = await client.GetAsync("/ops/api/mails/schedules?status=active");
            Assert.Equal(HttpStatusCode.OK, listResp.StatusCode);
            var listJson = await listResp.Content.ReadFromJsonAsync<JsonElement>();
            Assert.Equal(1, listJson.GetProperty("items").GetArrayLength());

            var detailResp = await client.GetAsync($"/ops/api/mails/schedules/{scheduleId}");
            Assert.Equal(HttpStatusCode.OK, detailResp.StatusCode);
            var detailJson = await detailResp.Content.ReadFromJsonAsync<JsonElement>();
            Assert.Equal("月度灵石礼盒", detailJson.GetProperty("schedule").GetProperty("title").GetString());

            // 5. 局部更新：改标题、改每周并暂停 -> 再恢复启用
            var pauseResp = await client.PostAsJsonAsync("/ops/api/actions/mail-schedule-update", new
            {
                scheduleId,
                title = "周度灵石礼盒",
                recurrence = "weekly",
                enabled = false,
            });
            Assert.Equal(HttpStatusCode.OK, pauseResp.StatusCode);
            var pausedJson = await pauseResp.Content.ReadFromJsonAsync<JsonElement>();
            Assert.Equal("paused", pausedJson.GetProperty("schedule").GetProperty("status").GetString());
            Assert.Equal("weekly", pausedJson.GetProperty("schedule").GetProperty("recurrence").GetString());
            Assert.Equal("周度灵石礼盒", pausedJson.GetProperty("schedule").GetProperty("title").GetString());

            var resumeResp = await client.PostAsJsonAsync("/ops/api/actions/mail-schedule-update", new
            {
                scheduleId,
                enabled = true,
            });
            Assert.Equal(HttpStatusCode.OK, resumeResp.StatusCode);
            var resumedJson = await resumeResp.Content.ReadFromJsonAsync<JsonElement>();
            Assert.Equal("active", resumedJson.GetProperty("schedule").GetProperty("status").GetString());

            // 6. 取消计划后变为 cancelled，再尝试修改返回 400
            var cancelResp = await client.PostAsJsonAsync("/ops/api/actions/mail-schedule-cancel", new { scheduleId });
            Assert.Equal(HttpStatusCode.OK, cancelResp.StatusCode);

            var updateAfterCancel = await client.PostAsJsonAsync("/ops/api/actions/mail-schedule-update", new
            {
                scheduleId,
                title = "已取消后不应修改成功",
            });
            Assert.Equal(HttpStatusCode.BadRequest, updateAfterCancel.StatusCode);
        }
        finally
        {
            await app.StopAsync();
        }
    }

    private sealed class MailFixture : IAsyncDisposable, IParticipationAssetBoundary, IPlayerRuntime
    {
        public NpgsqlDataSource Source { get; }
        public GameDataCatalog Catalog { get; } = GameDataCatalog.LoadEmbedded();
        public MailRuntime Runtime { get; }
        public List<Guid> WalletReloadedPlayers { get; } = [];
        public List<Guid> ParticipationEnteredPlayers { get; } = [];

        private MailFixture(NpgsqlDataSource source)
        {
            Source = source;
            var repo = new PostgresMailRepository(source, participationAssets: this);
            Runtime = new MailRuntime(repo, Catalog, sessions: null, playerRuntime: this);
        }

        public static async Task<MailFixture> CreateAsync()
        {
            var source = PostgresTestSchema.GetSharedDataSource(PostgresTestSchema.RequireConnectionString("邮件系统集成测试"));
            await PostgresTestSchema.EnsureAsync(source);
            var fixture = new MailFixture(source);
            await fixture.Sql("TRUNCATE social.broadcast_mails, social.player_mail_states, social.player_mails, social.scheduled_mails RESTART IDENTITY");
            return fixture;
        }

        public async Task<Guid> CreatePlayerAsync(string displayName, TimeSpan createdAtOffset, bool isBot)
        {
            var id = Guid.NewGuid();
            var uniqueSuffix = id.ToString("N")[..8];
            var loginName = $"mail_{uniqueSuffix}";
            var createdAt = DateTimeOffset.UtcNow + createdAtOffset;
            await using var conn = await Source.OpenConnectionAsync();
            await using var batch = new NpgsqlBatch(conn)
            {
                BatchCommands =
                {
                    new NpgsqlBatchCommand("""
                        INSERT INTO identity.accounts(account_id, login_normalized, password_hash, password_salt, password_iterations, is_bot, created_at, updated_at)
                        VALUES ($1, $2, '\x00'::bytea, '\x00'::bytea, 100000, $3, $4, $4);
                        """)
                    {
                        Parameters =
                        {
                            new NpgsqlParameter { Value = id },
                            new NpgsqlParameter { Value = loginName },
                            new NpgsqlParameter { Value = isBot },
                            new NpgsqlParameter { Value = createdAt },
                        }
                    },
                    new NpgsqlBatchCommand("""
                        INSERT INTO identity.players(player_id, account_id, display_name, display_name_normalized, created_at, last_seen_at, status)
                        VALUES ($1, $1, $2, $3, $4, $4, 1);
                        """)
                    {
                        Parameters =
                        {
                            new NpgsqlParameter { Value = id },
                            new NpgsqlParameter { Value = displayName },
                            new NpgsqlParameter { Value = PostgresAccountRepository.NormalizeNameForLookup(displayName) },
                            new NpgsqlParameter { Value = createdAt },
                        }
                    },
                }
            };
            await batch.ExecuteNonQueryAsync();
            return id;
        }

        public async Task<long> CountAsync(string sql, params object[] values)
        {
            await using var cmd = Source.CreateCommand(sql);
            foreach (var v in values) cmd.Parameters.AddWithValue(v);
            return (long)(await cmd.ExecuteScalarAsync())!;
        }

        public async Task<double> GetAssetBalanceAsync(Guid playerId, string assetId)
        {
            await using var cmd = Source.CreateCommand(
                "SELECT COALESCE(SUM(quantity), 0) FROM economy.player_asset_balances WHERE player_id = $1 AND asset_id = $2");
            cmd.Parameters.AddWithValue(playerId);
            cmd.Parameters.AddWithValue(assetId);
            return Convert.ToDouble(await cmd.ExecuteScalarAsync());
        }

        public async Task Sql(string sql, params object[] values)
        {
            await using var cmd = Source.CreateCommand(sql);
            foreach (var v in values) cmd.Parameters.AddWithValue(v);
            await cmd.ExecuteNonQueryAsync();
        }

        public ValueTask<IDisposable> AcquireAsync(
            IReadOnlyList<ParticipationAssetKey> keys,
            CancellationToken cancellationToken = default)
        {
            foreach (var key in keys) ParticipationEnteredPlayers.Add(key.PlayerId);
            return new ValueTask<IDisposable>(NoopDisposable.Instance);
        }

        public ValueTask ReloadWalletAndNotifyAsync(Guid playerId, CancellationToken ct = default)
        {
            WalletReloadedPlayers.Add(playerId);
            return ValueTask.CompletedTask;
        }

        // 其余 IPlayerRuntime 成员仅按接口契约占位。
        public int LoadedCount => 0;
        public DateTimeOffset? NextAdvanceBoundaryUtc => null;
#pragma warning disable CS0067
        public event Func<PlayerRuntimeSnapshot, ValueTask>? SnapshotUpdated;
        public event Func<Guid, IReadOnlyList<LogEventDto>, ValueTask>? LogBatchEmitted;
#pragma warning restore CS0067
        public ValueTask<PlayerRuntimeSnapshot> LoadAsync(Guid playerId, CancellationToken ct = default) => throw new NotSupportedException();
        public ValueTask<PlayerRuntimeSnapshot> AttachConnectionAsync(Guid playerId, CancellationToken ct = default) => throw new NotSupportedException();
        public PlayerRuntimeSnapshot? Online { get; set; }
        public PlayerRuntimeSnapshot? TryGetLoaded(Guid playerId) => Online?.PlayerId == playerId ? Online : null;
        public ValueTask<PlayerCommandResult> ExecuteAsync(Guid playerId, string command, JsonElement payload, long expectedStateVersion, Guid requestId, CancellationToken ct = default) => throw new NotSupportedException();
        public ValueTask FlushAsync(Guid playerId, bool force, CancellationToken ct = default) => ValueTask.CompletedTask;
        public ValueTask FlushAllAsync(bool force, CancellationToken ct = default) => ValueTask.CompletedTask;
        public ValueTask AdvanceAllAsync(DateTimeOffset target, CancellationToken ct = default) => ValueTask.CompletedTask;
        public ValueTask RemoveAsync(Guid playerId, bool flush, DateTimeOffset? offlineSince, CancellationToken ct = default) => ValueTask.CompletedTask;
        public ValueTask<PlayerRuntimeSnapshot> MutateOwnedAsync(Guid playerId, Action<PlayerAggregate> mutate, CancellationToken ct = default) => throw new NotSupportedException();
        public IReadOnlyList<LogEventDto> GetRecentLogEvents(Guid playerId) => [];
        public ValueTask<IReadOnlyList<PlayerRuntimeSnapshot>> GetLoadedSnapshotsAsync(CancellationToken ct = default) => new([]);
        public ValueTask DisposeAsync() => ValueTask.CompletedTask;

        private sealed class NoopDisposable : IDisposable
        {
            public static readonly NoopDisposable Instance = new();
            public void Dispose() { }
        }
    }

    private sealed class TestAuthHandler(
        Microsoft.Extensions.Options.IOptionsMonitor<AuthenticationSchemeOptions> options,
        Microsoft.Extensions.Logging.ILoggerFactory logger,
        System.Text.Encodings.Web.UrlEncoder encoder)
        : AuthenticationHandler<AuthenticationSchemeOptions>(options, logger, encoder)
    {
        protected override Task<AuthenticateResult> HandleAuthenticateAsync()
        {
            if (Request.Headers.TryGetValue("x-test-player", out var raw)
                && Guid.TryParse(raw, out var playerId))
            {
                var identity = new ClaimsIdentity(
                    [new Claim("player_id", playerId.ToString("D"))], Scheme.Name);
                return Task.FromResult(AuthenticateResult.Success(
                    new AuthenticationTicket(new ClaimsPrincipal(identity), Scheme.Name)));
            }
            return Task.FromResult(AuthenticateResult.NoResult());
        }
    }
}

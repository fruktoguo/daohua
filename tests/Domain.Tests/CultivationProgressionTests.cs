using System;
using Domain.Common;
using Domain.GameData;
using Domain.Player;
using Xunit;

namespace Domain.Tests;

public sealed class CultivationProgressionTests
{
    private static readonly DateTimeOffset Baseline = new(2026, 10, 27, 0, 0, 0, TimeSpan.Zero);

    [Fact]
    public void LianjingHuaqiDefinitionExistsInCatalog()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        Assert.True(catalog.Actions.Contains(new ActionId("cultivation.lianjing-huaqi")));

        var action = catalog.Actions.Get(new ActionId("cultivation.lianjing-huaqi"));
        Assert.Equal(ActionKind.Cultivation, action.Kind);
        Assert.Equal(18, action.Level);
        Assert.Equal("炼精化气", action.Name);
        Assert.Equal(10, action.DurationSeconds);

        // 验证 18 级取整产出：修为 130、灵力 100、经脉/根骨各 65
        Assert.Contains(action.Yields, y => y.Kind == ActionYieldKind.Experience && y.Amount == 130);
        Assert.Contains(action.Yields, y => y.Kind == ActionYieldKind.Mana && y.Amount == 100);
        Assert.Contains(action.Yields, y => y.Kind == ActionYieldKind.RootExp && y.Aspect == CoreAspectKind.Meridians && y.Amount == 65);
        Assert.Contains(action.Yields, y => y.Kind == ActionYieldKind.RootExp && y.Aspect == CoreAspectKind.Bone && y.Amount == 65);
    }

    [Fact]
    public void NingqiGuiyuanDefinitionExistsInCatalog()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        Assert.True(catalog.Actions.Contains(new ActionId("cultivation.ningqi-guiyuan")));

        var action = catalog.Actions.Get(new ActionId("cultivation.ningqi-guiyuan"));
        Assert.Equal(ActionKind.Cultivation, action.Kind);
        Assert.Equal(9, action.Level);
        Assert.Equal("凝气归元", action.Name);
        Assert.Equal(10, action.DurationSeconds);

        // 验证 9 级基准产出由 percentage 自动派生为 9 级对应数值（30.13 → 修为 30、经脉/根骨各 15）
        Assert.Contains(action.Yields, y => y.Kind == ActionYieldKind.Experience && y.Amount == 30);
        Assert.Contains(action.Yields, y => y.Kind == ActionYieldKind.Mana && y.Amount == 40);
        Assert.Contains(action.Yields, y => y.Kind == ActionYieldKind.RootExp && y.Amount == 15);
    }

    [Fact]
    public void ZhenyuanHuayeDefinitionExistsInCatalog()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        Assert.True(catalog.Actions.Contains(new ActionId("cultivation.zhenyuan-huaye")));

        var action = catalog.Actions.Get(new ActionId("cultivation.zhenyuan-huaye"));
        Assert.Equal(ActionKind.Cultivation, action.Kind);
        Assert.Equal(30, action.Level);
        Assert.Equal("真元化液", action.Name);
        Assert.Equal(10, action.DurationSeconds);

        // 验证 30 级取整产出：修为 600、灵力 500、经脉/根骨各 300
        Assert.Contains(action.Yields, y => y.Kind == ActionYieldKind.Experience && y.Amount == 600);
        Assert.Contains(action.Yields, y => y.Kind == ActionYieldKind.Mana && y.Amount == 500);
        Assert.Contains(action.Yields, y => y.Kind == ActionYieldKind.RootExp && y.Aspect == CoreAspectKind.Meridians && y.Amount == 300);
        Assert.Contains(action.Yields, y => y.Kind == ActionYieldKind.RootExp && y.Aspect == CoreAspectKind.Bone && y.Amount == 300);
    }

    [Fact]
    public void JiuzhuanNingdanDefinitionExistsInCatalog()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        Assert.True(catalog.Actions.Contains(new ActionId("cultivation.jiuzhuan-ningdan")));

        var action = catalog.Actions.Get(new ActionId("cultivation.jiuzhuan-ningdan"));
        Assert.Equal(ActionKind.Cultivation, action.Kind);
        Assert.Equal(42, action.Level);
        Assert.Equal("九转凝丹", action.Name);
        Assert.Equal(10, action.DurationSeconds);

        // 验证 42 级取整产出：修为 2000、灵力 1500、经脉/根骨各 1000
        Assert.Contains(action.Yields, y => y.Kind == ActionYieldKind.Experience && y.Amount == 2000);
        Assert.Contains(action.Yields, y => y.Kind == ActionYieldKind.Mana && y.Amount == 1500);
        Assert.Contains(action.Yields, y => y.Kind == ActionYieldKind.RootExp && y.Aspect == CoreAspectKind.Meridians && y.Amount == 1000);
        Assert.Contains(action.Yields, y => y.Kind == ActionYieldKind.RootExp && y.Aspect == CoreAspectKind.Bone && y.Amount == 1000);
    }

    [Fact]
    public void ResolveHighestAvailableCultivationReturnsCorrectTier()
    {
        var catalog = GameDataCatalog.LoadEmbedded();

        var lv1 = PlayerAggregate.ResolveHighestAvailableCultivation(catalog.Actions, 1);
        Assert.NotNull(lv1);
        Assert.Equal("cultivation.draw-qi", lv1.Id.Value);

        var lv8 = PlayerAggregate.ResolveHighestAvailableCultivation(catalog.Actions, 8);
        Assert.NotNull(lv8);
        Assert.Equal("cultivation.draw-qi", lv8.Id.Value);

        var lv9 = PlayerAggregate.ResolveHighestAvailableCultivation(catalog.Actions, 9);
        Assert.NotNull(lv9);
        Assert.Equal("cultivation.ningqi-guiyuan", lv9.Id.Value);

        var lv17 = PlayerAggregate.ResolveHighestAvailableCultivation(catalog.Actions, 17);
        Assert.NotNull(lv17);
        Assert.Equal("cultivation.ningqi-guiyuan", lv17.Id.Value);

        var lv18 = PlayerAggregate.ResolveHighestAvailableCultivation(catalog.Actions, 18);
        Assert.NotNull(lv18);
        Assert.Equal("cultivation.lianjing-huaqi", lv18.Id.Value);

        var lv29 = PlayerAggregate.ResolveHighestAvailableCultivation(catalog.Actions, 29);
        Assert.NotNull(lv29);
        Assert.Equal("cultivation.lianjing-huaqi", lv29.Id.Value);

        var lv30 = PlayerAggregate.ResolveHighestAvailableCultivation(catalog.Actions, 30);
        Assert.NotNull(lv30);
        Assert.Equal("cultivation.zhenyuan-huaye", lv30.Id.Value);

        var lv41 = PlayerAggregate.ResolveHighestAvailableCultivation(catalog.Actions, 41);
        Assert.NotNull(lv41);
        Assert.Equal("cultivation.zhenyuan-huaye", lv41.Id.Value);

        var lv42 = PlayerAggregate.ResolveHighestAvailableCultivation(catalog.Actions, 42);
        Assert.NotNull(lv42);
        Assert.Equal("cultivation.jiuzhuan-ningdan", lv42.Id.Value);

        var lv54 = PlayerAggregate.ResolveHighestAvailableCultivation(catalog.Actions, 54);
        Assert.NotNull(lv54);
        Assert.Equal("cultivation.jiuzhuan-ningdan", lv54.Id.Value);
    }

    [Fact]
    public void EnqueueCultivationAutoUpgradesForHigherRealmPlayer()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "练气修士", Baseline, catalog.Fingerprint);
        player.Progression.RealmLevel = 18;

        // 18 级玩家请求入队 1 级的引气入体 -> 自动升档为炼精化气
        var queued = player.Enqueue(new ActionIntent(new ActionId("cultivation.draw-qi"), -1), Baseline, catalog.Actions);
        Assert.Equal("cultivation.lianjing-huaqi", queued.Intent.ActionId.Value);
        Assert.Equal(-1, queued.RemainingRepeats);
    }

    [Fact]
    public void EnqueueCultivationBlocksUnderleveledPlayer()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "凡胎修士", Baseline, catalog.Fingerprint);
        player.Progression.RealmLevel = 1;

        // 1 级玩家越级请求 18 级的炼精化气 -> 拒绝入队
        var ex = Assert.Throws<DomainException>(() =>
            player.Enqueue(new ActionIntent(new ActionId("cultivation.lianjing-huaqi"), -1), Baseline, catalog.Actions));
        Assert.Equal(DomainErrorCode.Conflict, ex.Code);
    }

    [Fact]
    public void BreakthroughAutoUpgradesQueuedCultivationAction()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "破境修士", Baseline, catalog.Fingerprint);
        player.Progression.RealmLevel = 17;

        // 17 级挂机引气入体 -> 入队时自动升档为凝气归元
        var queued = player.Enqueue(new ActionIntent(new ActionId("cultivation.draw-qi"), -1), Baseline, catalog.Actions);
        Assert.Equal("cultivation.ningqi-guiyuan", queued.Intent.ActionId.Value);

        // 满经验突破到 18 级（叩天门）
        var expCap = catalog.RealmProgression!.ExpCapFor(17);
        player.Progression.Experience = expCap;
        player.Breakthrough(catalog.RealmProgression, catalog.Actions);

        Assert.Equal(18, player.Progression.RealmLevel);
        // 队列中的行动平滑自动切换为炼精化气
        Assert.Equal("cultivation.lianjing-huaqi", player.Actions[0].Intent.ActionId.Value);
        Assert.Equal(-1, player.Actions[0].RemainingRepeats);
    }

    [Fact]
    public void SpiritStoneScale_ScalesByTierPowerOfTwo()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var drawQi = catalog.Actions.Get(new ActionId("cultivation.draw-qi"));
        var ningqi = catalog.Actions.Get(new ActionId("cultivation.ningqi-guiyuan"));
        var lianjing = catalog.Actions.Get(new ActionId("cultivation.lianjing-huaqi"));
        var zhenyuan = catalog.Actions.Get(new ActionId("cultivation.zhenyuan-huaye"));
        var jiuzhuan = catalog.Actions.Get(new ActionId("cultivation.jiuzhuan-ningdan"));

        Assert.Equal(1, PlayerAggregate.ResolveCultivationSpiritStoneScale(drawQi));
        Assert.Equal(1, PlayerAggregate.ResolveCultivationSpiritStoneScale(ningqi));
        Assert.Equal(2, PlayerAggregate.ResolveCultivationSpiritStoneScale(lianjing));
        Assert.Equal(4, PlayerAggregate.ResolveCultivationSpiritStoneScale(zhenyuan));
        Assert.Equal(8, PlayerAggregate.ResolveCultivationSpiritStoneScale(jiuzhuan));

        // 验证与 BaseAttributeCatalog.TierAt 全 12 等阶锚点一致
        Assert.Equal(16, PlayerAggregate.ResolveCultivationSpiritStoneScale(drawQi with { Level = 54 }));
        Assert.Equal(1024, PlayerAggregate.ResolveCultivationSpiritStoneScale(drawQi with { Level = 126 }));
        Assert.Equal(2048, PlayerAggregate.ResolveCultivationSpiritStoneScale(drawQi with { Level = 127 }));
    }

    [Theory]
    [InlineData(1)]
    [InlineData(18)]
    public void CultivationGrantsOneInternalExperiencePerCompletedCycle(int realm)
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "打坐修士", Baseline, catalog.Fingerprint);
        player.Progression.RealmLevel = realm;
        var ability = new AbilityId("ability.tuna-gong");
        player.LearnAbility(ability);
        player.GrantAbilityExperience(ability, 99, Baseline);
        player.Loadout.AbilitySlots[0] = new PlayerAbilitySlot(ability.Value, 1);
        player.Enqueue(new ActionIntent(new ActionId("cultivation.draw-qi"), -1), Baseline, catalog.Actions);
        var wallet = new AssetWallet(player.PlayerId);

        SimulationEngine.AdvanceTo(player, Baseline.AddSeconds(9), catalog, wallet);
        Assert.Equal(99, player.Loadout.AbilityExperiences[ability]);
        SimulationEngine.AdvanceTo(player, Baseline.AddSeconds(30), catalog, wallet);
        Assert.Equal(102, player.Loadout.AbilityExperiences[ability]);
        Assert.Equal(2, player.Loadout.AbilitySlots[0].Level);

        player.Loadout.AbilitySlots[0] = new PlayerAbilitySlot(null, 1);
        SimulationEngine.AdvanceTo(player, Baseline.AddSeconds(40), catalog, wallet);
        Assert.Equal(102, player.Loadout.AbilityExperiences[ability]);
    }

    [Fact]
    public void CultivationSpiritStoneTier3AndTier4Execution()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var stone = new ItemId(EnhancementRules.SpiritStoneItemId);

        // Lv.30 真元化液：T3 系数 4×，中档 40 灵石享受 2.0×（600 × 2 = 1200）
        var p30 = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "筑基修士", Baseline, catalog.Fingerprint);
        p30.Progression.RealmLevel = 30;
        var w30 = new AssetWallet(p30.PlayerId);
        w30.Apply(new AssetDelta(p30.PlayerId, new AssetKey(stone), 1000, "test"));
        p30.Enqueue(new ActionIntent(new ActionId("cultivation.zhenyuan-huaye"), 1, Parameters: new Dictionary<string, double> { ["spiritStone"] = 40 }), Baseline, catalog.Actions);
        var r30 = SimulationEngine.AdvanceTo(p30, Baseline.AddSeconds(10.2), catalog, w30);
        r30.AssetDeltas.ToList().ForEach(w30.Apply);
        Assert.Equal(960, w30.Get(new AssetKey(stone)));
        Assert.Equal(1200, p30.Progression.Experience);

        // Lv.42 九转凝丹：T4 系数 8×，中档 80 灵石享受 2.0×（2000 × 2 = 4000）
        var p42 = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "金丹修士", Baseline, catalog.Fingerprint);
        p42.Progression.RealmLevel = 42;
        var w42 = new AssetWallet(p42.PlayerId);
        w42.Apply(new AssetDelta(p42.PlayerId, new AssetKey(stone), 1000, "test"));
        p42.Enqueue(new ActionIntent(new ActionId("cultivation.jiuzhuan-ningdan"), 1, Parameters: new Dictionary<string, double> { ["spiritStone"] = 80 }), Baseline, catalog.Actions);
        var r42 = SimulationEngine.AdvanceTo(p42, Baseline.AddSeconds(10.2), catalog, w42);
        r42.AssetDeltas.ToList().ForEach(w42.Apply);
        Assert.Equal(920, w42.Get(new AssetKey(stone)));
        Assert.Equal(4000, p42.Progression.Experience);
    }

    [Fact]
    public void CultivationSpiritStoneDoublingExecution()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "注灵修士", Baseline, catalog.Fingerprint);
        player.Progression.RealmLevel = 18;
        var stone = new ItemId(EnhancementRules.SpiritStoneItemId);
        var wallet = new AssetWallet(player.PlayerId);
        wallet.Apply(new AssetDelta(player.PlayerId, new AssetKey(stone), 1000, "test"));

        // 18 级角色挂炼精化气，配置 20 灵石档位 (二级翻倍的中档)
        var intent = new ActionIntent(
            new ActionId("cultivation.lianjing-huaqi"),
            1,
            Parameters: new Dictionary<string, double> { ["spiritStone"] = 20 });
        player.Enqueue(intent, Baseline, catalog.Actions);

        // 推进 10.2 秒完成一轮
        var result = SimulationEngine.AdvanceTo(player, Baseline.AddSeconds(10.2), catalog, wallet);
        result.AssetDeltas.ToList().ForEach(wallet.Apply);

        // 验证扣减了 20 灵石（剩余 980）
        Assert.Equal(980, wallet.Get(new AssetKey(stone)));

        // 验证产出：18 级取整基准 130 * 2.0 = 260 修为
        Assert.Equal(260, player.Progression.Experience);
    }
}

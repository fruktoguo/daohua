using DaoHua.Ecs;
using Domain.Combat;
using Domain.Common;
using Domain.Economy;
using Domain.GameData;
using Domain.Player;
using Xunit;

namespace Ecs.Tests;

public sealed class FabaoResourceFlowTests
{
    private static readonly GameDataCatalog Catalog = GameDataCatalog.LoadEmbedded();
    private static readonly DateTimeOffset Start = DateTimeOffset.UnixEpoch.AddDays(20_000);

    [Theory]
    [InlineData(490, 800, 50, 690, 680)]
    [InlineData(500, 800, 50, 540, 840)]
    [InlineData(300, 30, 50, 370, 40)]
    [InlineData(1000, 800, 50, 1000, 840)]
    [InlineData(930, 800, 95, 1000, 810)]
    [InlineData(300, 800, -1, 340, 840)]
    public void RecoveryUsesPreTickThresholdAndNeverBurnsOverflow(double mana, double stored, double threshold,
        double expectedMana, double expectedStored)
    {
        var result = FabaoResources.Recover(mana, 1000, 40, stored, 2000, threshold);
        Assert.Equal((expectedMana, expectedStored), result);
    }

    [Fact]
    public void IdleChargeAndRecoverySurviveSplitWindowsAndReload()
    {
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "灵力流转", Start, Catalog.Fingerprint);
        player.Progression.RealmLevel = 42;
        player.RecordJindanTribulationClear(JindanRules.PathQisha, 5);
        player.Progression.RealmLevel = 43;
        var stats = PlayerAttributeResolver.Apply(player, Catalog);
        player.Resources.Hitpoints = stats.MaxHitpoints;
        player.Resources.Manapoints = stats.MaxManapoints;
        player.ConfigureFabao("item.fabao-fantianyin", -1, 60, true, 20);
        var split = PlayerAggregate.Restore(player.ExportState());
        SimulationEngine.AdvanceTo(player, Start.AddSeconds(6), Catalog);
        SimulationEngine.AdvanceTo(split, Start.AddSeconds(1.25), Catalog);
        Assert.Equal(Math.Min(stats.MaxManapoints, 165_000 * Math.Pow(1.05, 20) * 0.05), split.Resources.FabaoMana);
        split = PlayerAggregate.Restore(split.ExportState());
        SimulationEngine.AdvanceTo(split, Start.AddSeconds(6), Catalog);
        Assert.Equal(stats.MpRegen, player.Resources.JindanMana, 6);
        Assert.Equal(player.Resources.JindanMana, split.Resources.JindanMana);
        Assert.Equal(player.Resources.FabaoMana, split.Resources.FabaoMana);
        Assert.Equal(player.Resources.Manapoints, split.Resources.Manapoints);
    }

    [Fact]
    public async Task XuanhaiSearchAndCombatShareOneChargeClockAcrossReloads()
    {
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "悬海试法", Start, Catalog.Fingerprint);
        player.Progression.RealmLevel = 42;
        player.RecordJindanTribulationClear(JindanRules.PathQisha, 5);
        player.Progression.RealmLevel = 43;
        var stats = PlayerAttributeResolver.Apply(player, Catalog);
        player.Resources.Hitpoints = stats.MaxHitpoints;
        player.Resources.Manapoints = stats.MaxManapoints;
        player.World.NodeId = "node.nichao-du";
        player.ConfigureFabao("item.fabao-wanjianxia", -1, 0, false);
        player.Enqueue(new ActionIntent(new ActionId("combat.sweep-xuanhai-tianguan"), -1), Start, Catalog.Actions);
        var split = PlayerAggregate.Restore(player.ExportState());
        using var runtime = new EcsGameRuntime(Catalog, Start);
        var owner = runtime.CreatePlayer(player.ExportState());
        await runtime.RunPlayerOnceAsync(owner, Start.AddSeconds(25));
        var online = runtime.ExportSnapshot(owner).State.Combat;
        SimulationEngine.AdvanceTo(player, Start.AddSeconds(25), Catalog, new AssetWallet(player.PlayerId));
        var wallet = new AssetWallet(split.PlayerId);
        for (var i = 1; i <= 50; i++)
        {
            SimulationEngine.AdvanceTo(split, Start.AddSeconds(i * 0.5), Catalog, wallet);
            split = PlayerAggregate.Restore(split.ExportState());
        }
        Assert.Equal(CombatExpeditionPhase.Combat, player.Actions[0].Expedition?.Phase);
        Assert.True(player.Resources.FabaoMana > 0);
        Assert.Equal(5 * stats.MpRegen, player.Resources.JindanMana, 6);
        Assert.Equal(stats.MaxManapoints + 5 * stats.MpRegen, player.Resources.Manapoints + player.Resources.FabaoMana, 6);
        Assert.Equal(player.Resources.JindanMana, online.JindanMana);
        Assert.Equal(player.Resources.FabaoMana, online.FabaoMana);
        Assert.Equal(player.Resources.Manapoints, online.Manapoints);
        Assert.Equal(player.Resources.FabaoMana, split.Resources.FabaoMana);
        Assert.Equal(player.Resources.JindanMana, split.Resources.JindanMana);
        Assert.Equal(player.Resources.Manapoints, split.Resources.Manapoints);
    }

    [Fact]
    public void CapacityUsesTheEquippedItemLevelInTheActiveCatalogEvenAfterReload()
    {
        var id = new ItemId("item.fabao-xuanbingzhu");
        var items = new Dictionary<ItemId, ItemDefinition> { [id] = Catalog.Items[id] with { Level = 54 } };
        var data = new GameDataCatalog("高阶玄冰珠", "level54", ActionCatalog.Default, items,
            baseAttributes: Catalog.BaseAttributes, expectedAttributes: Catalog.ExpectedAttributes);
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "移山", Start, data.Fingerprint);
        player.Progression.RealmLevel = 43;
        player.ConfigureFabao(id.Value, 50, 0, false, 0, data);
        player.Resources.FabaoMana = 400_000;
        var restored = PlayerAggregate.Restore(player.ExportState());
        var stats = PlayerAttributeResolver.Apply(restored, data);
        var unit = new CombatantState("player", stats.ToCombatant(restored.Progression.CombatExperience));
        FabaoResources.Enter(restored, unit, data);
        Assert.Equal(512_000, unit.MaxFabaoMana);
        Assert.Equal(400_000, unit.FabaoMana);
        PlayerAttributeResolver.Apply(restored, Catalog);
        Assert.Equal(165_000, restored.Resources.FabaoMana);
    }

    [Fact]
    public void EnhancedVariantsFillExactlyOnTwentiethPaymentAndPreserveTheSharedBalance()
    {
        const string id = "item.fabao-sanshengjing";
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "镜中灵力", Start, Catalog.Fingerprint);
        player.Progression.RealmLevel = 43;
        var stats = CombatantStats.Create(5000, 10, 0, 1) with { MaxManapoints = 1_000_000 };
        for (var level = 0; level <= EnhancementRules.MaxLevel; level++)
        {
            player.ConfigureFabao(id, 50, 0, false, level);
            var unit = new CombatantState("player", stats);
            FabaoResources.Enter(player, unit, Catalog);
            var expected = 165_000 * Math.Pow(1.05, level);
            for (var i = 0; i < 19; i++) FabaoResources.Charge(unit);
            Assert.Equal(expected * 0.95, unit.FabaoMana, 1e-8);
            FabaoResources.Charge(unit);
            Assert.Equal(expected, unit.FabaoMana);
            FabaoResources.Charge(unit);
            Assert.Equal(1_000_000 - expected, unit.Manapoints, 1e-8);
            if (level == EnhancementRules.MaxLevel) FabaoResources.Exit(player, unit);
        }
        var full = player.Resources.FabaoMana;
        player.ConfigureFabao("", 50, 60, false);
        Assert.Equal(full, player.Resources.FabaoMana);
        player.ConfigureFabao(id, 50, 60, true);
        Assert.Equal(165_000, player.Resources.FabaoMana);
        player.ConfigureFabao(id, 50, 60, true, 20);
        Assert.Equal(165_000, player.Resources.FabaoMana);
    }

    [Fact]
    public void ContinuousUpkeepDoesNotLoseTheLastSecondToEnhancementRounding()
    {
        var stats = CombatantStats.Create(10000, 10, 0, 1) with { MaxManapoints = 3_000_000 };
        for (var level = 0; level <= EnhancementRules.MaxLevel; level++)
        {
            var battle = DeterministicCombatEngine.Start("供灵边界", 42,
                new CombatantTemplate(stats), [new CombatantTemplate(stats)]);
            var unit = battle.Player;
            unit.FabaoItemId = "item.fabao-bihuozhao";
            unit.FabaoEnhancementLevel = level;
            unit.FabaoMana = unit.MaxFabaoMana;
            unit.FabaoThreshold = 0;
            // 初始满灵首拍不补，先消耗 6%，随后每秒净消耗 1%，共 95 拍。
            for (var second = 1; second <= 95; second++)
            {
                FabaoCombat.Tick(battle, unit);
                Assert.Equal(unit.MaxFabaoMana * 0.06, unit.FabaoPaidMana);
            }
            Assert.Equal(0, unit.FabaoMana);
            FabaoCombat.Tick(battle, unit);
            Assert.Equal(0, unit.FabaoPaidMana);
            Assert.Equal(unit.MaxFabaoMana * 0.05, unit.FabaoMana);
        }
    }

    [Fact]
    public void SameSecondRecoveryCanFundChargeWithoutDoubleCounting()
    {
        var stats = CombatantStats.Create(5000, 10, 0, 1) with { MaxManapoints = 1000, MpRegen = 40 };
        var unit = new CombatantState("player", stats)
        {
            Manapoints = 490, JindanMana = 800, MaxJindanMana = 2000,
            FabaoItemId = "item.fabao-wanjianxia", FabaoMana = 164_995
        };
        FabaoResources.Recover(unit, 40);
        FabaoResources.Charge(unit);
        Assert.Equal(685, unit.Manapoints);
        Assert.Equal(680, unit.JindanMana);
        Assert.Equal(165_000, unit.FabaoMana);
    }

    [Fact]
    public void TunriStoresPaidAmountUntilCastOrInterruption()
    {
        var stats = CombatantStats.Create(100_000, 10, 0, 2) with { MaxManapoints = 1000, SpellAttack = 100 };
        var battle = DeterministicCombatEngine.Start("吞日", 42,
            new CombatantTemplate(stats, [new SkillSlot(Catalog.Abilities["ability.tunri"], Triggers: [])]),
            [new CombatantTemplate(stats)]);
        Assert.Equal(700, battle.Player.Manapoints);
        Assert.Equal(300, CombatEncounterState.Snapshot(battle.Player).TunriMana);
        DaoHua.Ecs.Systems.CombatActSystem.InterruptCast(battle.Player);
        Assert.Equal(1000, battle.Player.Manapoints);
        Assert.Equal(0, battle.Player.TunriMana);
    }
}

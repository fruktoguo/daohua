namespace Domain.Tests;

public sealed class FabaoAssetTests
{
    private const string Item = "item.fabao-zijinhulu";
    private static readonly GameDataCatalog Data = GameDataCatalog.LoadEmbedded();
    private static readonly DateTimeOffset At = DateTimeOffset.UnixEpoch;
    private static PlayerAggregate Create()
    {
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "强化法宝", At, Data.Fingerprint);
        player.Progression.RealmLevel = 43;
        return player;
    }

    [Fact]
    public void FrozenLevels_ReserveOnePerVariant_IncludingPartyAndProtection()
    {
        var player = Create();
        player.ConfigureFabao(Item, 50, 60, true, 3);
        var slot = PlayerLoadoutPresets.Empty with { FabaoItemId = Item };
        var frozen = slot with { FabaoEnhancementLevel = 3, BossPreset = slot with { FabaoEnhancementLevel = 5 }, DuelPreset = slot };
        var action = player.Enqueue(new(new ActionId("combat.hunt-qi-beast")), At, Data.Actions);
        action.FrozenLoadout = frozen;
        var member = player.CaptureActionParticipantSnapshot(Data);
        var spec = new ActionParticipationSpec("session", "encounter", "node", 1, 0, 0,
            [member with { DuelLoadout = member with { FabaoEnhancementLevel = 7 } }]);
        player.EnqueuePriority(new(new ActionId("combat.hunt-qi-beast")), At, Data.Actions, participation: new(spec));
        var state = player.ExportState();
        foreach (var level in new[] { 0, 3, 5, 7, 9 })
        {
            var expected = level == 9 ? 0 : 1;
            Assert.Equal(expected, EnhancementRules.CountEquipped(state, Item, level));
            Assert.Equal(expected, EnhancementRules.CountOccupied(player.Loadout, player.Actions, Item, level, playerId: player.PlayerId));
        }
        var holdings = new Dictionary<AssetKey, double>
        {
            [new(new(Item))] = 1, [new(new(Item), "+7")] = 1, [new(new(Item), "+9")] = 1,
            [new(new(EnhancementRules.SpiritStoneItemId))] = 1000
        };
        Assert.Equal(-1, EnhancementRules.CurrentLevel(player.Loadout, new(Item), holdings, 20, 7, player.Actions, playerId: player.PlayerId));
        Assert.Equal(9, EnhancementRules.CurrentLevel(player.Loadout, new(Item), holdings, 20, null, player.Actions, playerId: player.PlayerId));
        var intent = new ActionIntent(new(EnhancementRules.ActionId), TargetItemId: Item, AuxItemId: Item);
        Assert.Null(EnhancementRules.Resolve(player.Loadout, intent, holdings, Data, 20, out _, out var reason,
            currentTrackedLevel: 9, actions: player.Actions, playerId: player.PlayerId));
        Assert.Contains("保护材料不足", reason);
    }

    [Fact]
    public void PriorityEnhancement_FrozenBaseCannotBeSubstitutedWithPlus19()
    {
        var player = Create();
        var wallet = new AssetWallet(player.PlayerId);
        wallet.Credit(new(new(Item)), 1, "测试");
        wallet.Credit(new(new(Item), "+19"), 1, "测试");
        wallet.Credit(new(new(EnhancementRules.SpiritStoneItemId)), 1000, "测试");
        player.ConfigureFabao(Item, 50, 60, true);
        player.Enqueue(new(new ActionId("combat.hunt-qi-beast"), -1), At, Data.Actions);
        var now = At.AddSeconds(1);
        foreach (var delta in SimulationEngine.AdvanceTo(player, now, Data, wallet).AssetDeltas) wallet.Apply(delta);
        Assert.Equal(Item, Assert.Single(player.Actions).FrozenLoadout!.FabaoItemId);
        player.ConfigureFabao("", 50, 60, true);
        player.EnqueuePriority(new(new ActionId(EnhancementRules.ActionId), 1, TargetItemId: Item,
            Parameters: new Dictionary<string, double> { ["initialLevel"] = 0, ["targetLevel"] = 20 }), now, Data.Actions);
        var result = SimulationEngine.AdvanceTo(player, now.AddMinutes(1), Data, wallet);
        // 非循环队列受阻后恢复原讨伐，允许战斗掉落，不应出现法宝迁移或强化扣费。
        Assert.DoesNotContain(result.AssetDeltas, d => d.Asset.ItemId.Value == Item
            || (d.Asset.ItemId.Value == EnhancementRules.SpiritStoneItemId && d.QuantityDelta < 0));
        Assert.Contains(result.Events, e => e.Code == "action.blocked" && e.ActionId?.Value == EnhancementRules.ActionId);
        Assert.Equal(Item, Assert.Single(player.Actions).FrozenLoadout!.FabaoItemId);
    }

    [Theory]
    [InlineData(4)]
    [InlineData(-1)]
    [InlineData(3.5)]
    [InlineData(21)]
    public void UnavailableOrInvalidExplicitLevel_DoesNotConsumeProtectionOrReportOtherVariantReached(double selected)
    {
        var player = Create();
        var holdings = new Dictionary<AssetKey, double>
        {
            [new(new(Item))] = 1, [new(new(Item), "+19")] = 1, [new(new(Item), "+20")] = 1,
            [new(new(EnhancementRules.SpiritStoneItemId))] = 1000
        };
        var intent = new ActionIntent(new(EnhancementRules.ActionId), TargetItemId: Item, AuxItemId: Item,
            Parameters: new Dictionary<string, double> { ["initialLevel"] = selected, ["targetLevel"] = 20 });
        Assert.Null(EnhancementRules.Resolve(player.Loadout, intent, holdings, Data, 20, out var check, out _));
        Assert.Equal(EnhancementRules.Check.Blocked, check);
        holdings.Remove(new(new(Item), "+19"));
        holdings.Remove(new(new(Item)));
        Assert.Null(EnhancementRules.Resolve(player.Loadout, intent, holdings, Data, 20, out check, out _));
        Assert.Equal(EnhancementRules.Check.Blocked, check);
    }

    [Fact]
    public void Disassembly_UsesExactVariant_WithoutConsumingTheWornOne()
    {
        var player = Create();
        player.ConfigureFabao(Item, 50, 60, true, 5);
        var wallet = new AssetWallet(player.PlayerId);
        wallet.Credit(new(new(Item), "+5"), 1, "测试");
        wallet.Credit(new(new(Item), "+6"), 1, "测试");
        foreach (var level in new[] { 6, 5 })
            player.Enqueue(new(new ActionId(SecretArtRules.DisassembleActionId), TargetItemId: Item,
                Parameters: new Dictionary<string, double> { [EnhancementRules.InitialLevelParameter] = level }), At, Data.Actions);
        var result = SimulationEngine.AdvanceTo(player, At.AddMinutes(2), Data, wallet);
        foreach (var delta in result.AssetDeltas) wallet.Apply(delta);
        Assert.Equal(0, wallet.Get(new(new(Item), "+6")));
        Assert.Equal(1, wallet.Get(new(new(Item), "+5")));
        Assert.Equal(ActionQueueStatus.Blocked, Assert.Single(player.Actions).Status);
    }

    [Fact]
    public void ProtectedAttempt_TransfersOnlyTheSparePlus19_AndConsumesOneBaseItem()
    {
        var player = Create();
        player.ConfigureFabao(Item, 50, 60, true, 19);
        var wallet = new AssetWallet(player.PlayerId);
        wallet.Credit(new(new(Item), "+19"), 2, "测试");
        wallet.Credit(new(new(Item)), 1, "测试");
        wallet.Credit(new(new(EnhancementRules.SpiritStoneItemId)), 200, "测试");
        player.Enqueue(new(new ActionId(EnhancementRules.ActionId), TargetItemId: Item, AuxItemId: Item,
            Parameters: new Dictionary<string, double> { [EnhancementRules.InitialLevelParameter] = 19 }), At, Data.Actions);
        var result = SimulationEngine.AdvanceTo(player, At.AddSeconds(30), Data, wallet);
        foreach (var delta in result.AssetDeltas) wallet.Apply(delta);
        Assert.Empty(player.Actions);
        Assert.Equal(0, wallet.Get(new(new(Item))));
        Assert.Equal(0, wallet.Get(new(new(EnhancementRules.SpiritStoneItemId))));
        Assert.Equal(1, wallet.Get(new(new(Item), "+19")));
        Assert.Equal(1, wallet.Get(new(new(Item), "+18")) + wallet.Get(new(new(Item), "+20")));
        Assert.Equal(19, player.Loadout.FabaoEnhancementLevel);
    }
}

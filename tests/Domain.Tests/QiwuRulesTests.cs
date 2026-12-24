namespace Domain.Tests;

public sealed class QiwuRulesTests
{
    [Fact]
    public void ProductionBonusesUseCurrentQiwuAcrossAllActiveSlots()
    {
        var data = GameDataCatalog.LoadEmbedded();
        var action = data.Actions.Get(new ActionId("forge.qiwu-chengfengzhuye"));
        AutoUseSlotState[] slots =
        [
            new(AutoUseBar.Forging, 0, "item.dingshen-incense", 1, true, 60, ConsumableEffectPoints: 10),
            new(AutoUseBar.Forging, 1, "item.dingshen-incense", 1, true, 60),
            new(AutoUseBar.Enhancement, 0, "item.cuiling-powder", 1, true, 60, ConsumableEffectPoints: 12)
        ];
        PlayerEquipmentSlot[] equipment = [new("equipment.qiwu-wenyuyaochu", 1)];
        Assert.Equal(0.60 * 1.063, TimedActionDurationRules.EffectiveConsumableSpeedRatio(slots, action, data, 54, equipment), 12);
        Assert.Equal(0.03 * 1.063, EnhancementRules.EffectiveEnhancementSuccessBonus(slots, data, 54, equipment), 12);
    }

    [Fact]
    public void QiwuRecipesUseForgingLevelButWearRequiresRealm()
    {
        var data = GameDataCatalog.LoadEmbedded();
        var ids = data.RawEquipments.Where(pair => pair.Value.GetProperty("slot").GetString() == "qiwu").Select(pair => pair.Key).ToArray();
        Assert.Equal(20, ids.Length);
        foreach (var id in ids)
        {
            var level = CraftingRecipeRules.ResolveEquipmentRequiredLevel(id, data);
            Assert.True(level >= 19);
            Assert.True(EnhancementRules.CanEnhance(data, id));
            Assert.True(MarketInstrumentRules.IsTradable(id, data));
            Assert.False(CraftingRecipeRules.MeetsEquipmentRequirement(id, level - 1, null, data, out _));
            Assert.True(CraftingRecipeRules.MeetsEquipmentRequirement(id, level, null, data, out _));
            var action = data.Actions.Get(new ActionId("forge." + id["equipment.".Length..]));
            Assert.Equal(TechniqueCatalog.Forging, action.Technique);
            Assert.False(CraftingRecipeRules.IsActionUnlocked(action, 1, level - 1, data, out var required));
            Assert.Equal(level, required);
            Assert.True(CraftingRecipeRules.IsActionUnlocked(action, 1, level, data, out _));
            var output = Assert.Single(action.Yields, yield => yield.Kind == ActionYieldKind.Item);
            Assert.Equal(new ItemId(id), output.Item);
            Assert.Equal(1, output.Amount);
        }
    }

    [Fact]
    public void PresetRespectsUnlockExclusiveSlotAndExactVariant()
    {
        var data = GameDataCatalog.LoadEmbedded();
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "御空", DateTimeOffset.UnixEpoch, data.Fingerprint);
        var leaf = new PlayerLoadoutPresetEquipment("qiwu", "equipment.qiwu-chengfengzhuye", 20);
        var shuttle = new PlayerLoadoutPresetEquipment("qiwu", "equipment.qiwu-chiyufeisuo", 0);
        var config = PlayerLoadoutPresets.Capture(player, data) with { Equipment = [leaf, shuttle] };
        player.Progression.RealmLevel = 18;
        Assert.Empty(PlayerLoadoutPresets.Resolve(player, config, data, _ => 1).Config.Equipment);
        player.Progression.RealmLevel = 19;
        var resolved = PlayerLoadoutPresets.Resolve(player, config, data, _ => 1);
        Assert.Equal(leaf, Assert.Single(resolved.Config.Equipment));
        PlayerLoadoutPresets.Apply(player, resolved, data);
        Assert.Equal(leaf, Assert.Single(PlayerLoadoutPresets.Capture(player, data).Equipment));
        Assert.Equal(1, EnhancementRules.CountEquipped(player.Loadout, leaf.ItemId, 20));
        Assert.Equal(0, EnhancementRules.CountEquipped(player.Loadout, leaf.ItemId, 0));
        var scale = Math.Pow(1.05, 20);
        var stats = PlayerAttributeResolver.Resolve(player, data);
        Assert.Equal(new QiwuPoints(100 * scale, 6 * scale, 0, 0, 0), QiwuRules.Resolve(player, data));
        Assert.Equal(100 * scale, stats.TravelSpeedPoints);
        Assert.Equal(6 * scale, stats.SearchSpeedPoints);
        PlayerLoadoutPresets.Apply(player, PlayerLoadoutPresets.Resolve(player, config with { Equipment = [shuttle] }, data, _ => 1), data);
        var changed = PlayerAttributeResolver.Resolve(player, data);
        Assert.Equal(200, changed.TravelSpeedPoints);
        Assert.Equal(0, changed.SearchSpeedPoints);
    }

    [Fact]
    public void ConsumableQiwuKeepFullPrecisionAndIndependentChannels()
    {
        var data = GameDataCatalog.LoadEmbedded();
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "增效", DateTimeOffset.UnixEpoch, data.Fingerprint);
        player.Progression.RealmLevel = 54;
        var scale = Math.Pow(1.05, 20);
        var baseline = PlayerAttributeResolver.Resolve(player, data);
        var preset = PlayerLoadoutPresets.Capture(player, data);
        void Equip(string name, double cooldown, double effect, double save)
        {
            var config = preset with { Equipment = [new("qiwu", "equipment.qiwu-" + name, 20)] };
            PlayerLoadoutPresets.Apply(player, PlayerLoadoutPresets.Resolve(player, config, data, _ => 1), data);
            var stats = PlayerAttributeResolver.Resolve(player, data).ToCombatant(0);
            Assert.Equal(cooldown * scale, stats.ConsumableCooldownReductionPoints);
            Assert.Equal(effect * scale, stats.ConsumableEffectPoints);
            Assert.Equal(save * scale, stats.ConsumableSavePoints);
            Assert.Equal(baseline.CooldownReductionPoints, stats.CooldownReductionPoints);
        }
        Equip("zhouyeshuanggui", 18, 0, 0);
        Equip("fusanglianluping", 0, 12, 0);
        Equip("shenyingcangzhenxia", 0, 0, 9.5);
    }

    [Fact]
    public void ConsumableBuffScalesOnlyMagnitudeAndKeepsDamageBlockCap()
    {
        var buff = System.Text.Json.JsonSerializer.SerializeToElement(new
        {
            nextHitDamageBlockRatio = 0.8, nextHitDamageBlockMaxHpRatio = 2, pauseAction = 1, threatPoints = -100
        });
        var effects = BuffEffectParser.ParseSustained(buff, 30)!;
        Assert.Equal(1, Assert.Single(effects, x => x.Channel == BuffEffectChannel.NextHitDamageBlockRatio).Value);
        Assert.Equal(2, Assert.Single(effects, x => x.Channel == BuffEffectChannel.NextHitDamageBlockMaxHpRatio).Value);
        Assert.Equal(1, Assert.Single(effects, x => x.Channel == BuffEffectChannel.PauseAction).Value);
        Assert.Equal(-100, Assert.Single(effects, x => x.Channel == BuffEffectChannel.ThreatPoints).Value);
    }
}

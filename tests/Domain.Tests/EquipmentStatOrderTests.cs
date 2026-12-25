using System.Text.Json;

namespace Domain.Tests;

public sealed class EquipmentStatOrderTests
{
    private static PlayerAggregate CreatePlayer(GameDataCatalog data, int level)
    {
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "顺位测试", DateTimeOffset.UnixEpoch, data.Fingerprint);
        player.Progression.RealmLevel = level;
        return player;
    }

    [Fact]
    public void Unlock_RequiresJindanAndExactPermutation()
    {
        var data = GameDataCatalog.LoadEmbedded();
        var player = CreatePlayer(data, 42);
        var order = player.Loadout.EquipmentStatOrder;
        Assert.Throws<DomainException>(() => player.ConfigureEquipmentStatOrder(order, data));
        const string id = CombatEquipmentRules.XuanhaiGuixuPearlId;
        Assert.False(CraftingRecipeRules.MeetsEquipmentRequirement(id, 42, null, data, out var required));
        Assert.Equal(43, required);
        var bare = PlayerAttributeResolver.Resolve(player, data);
        player.ReplaceCombatSlots([], [new(id, 1)]);
        var locked = PlayerAttributeResolver.Resolve(player, data);
        Assert.Equal(bare.PhysicalAttack, locked.PhysicalAttack);
        Assert.Equal(EquipmentPassives.None, locked.EquipmentPassives);
        Assert.Empty(PlayerLoadoutPresets.Capture(player, data).Equipment);
        player.Progression.RealmLevel = 43;
        Assert.Single(PlayerLoadoutPresets.Capture(player, data).Equipment);
        Assert.Equal(EquipmentPassives.Guichao, PlayerAttributeResolver.Resolve(player, data).EquipmentPassives);
        Assert.Throws<DomainException>(() => player.ConfigureEquipmentStatOrder(order[..^1], data));
        Assert.Throws<DomainException>(() => player.ConfigureEquipmentStatOrder([.. order[..^1], order[0]], data));
        Assert.Throws<DomainException>(() => player.ConfigureEquipmentStatOrder([.. order[..^1], "skillBonusPoints"], data));
        Assert.Equal(order, player.Loadout.EquipmentStatOrder);
    }

    [Fact]
    public void 战中调整只影响下场且重登后保留开场顺位()
    {
        var data = GameDataCatalog.LoadEmbedded();
        var player = CreatePlayer(data, 43);
        player.ReplaceCombatSlots([], [new("equipment.jindan-01", 0)]);
        var original = player.Loadout.EquipmentStatOrder;
        player.Enqueue(new ActionIntent(new ActionId("combat.hunt-qi-beast"), -1), DateTimeOffset.UnixEpoch, data.Actions);
        CombatLoadouts.Freeze(player, player.Actions[0], data, _ => 1);
        var edited = original.Reverse().ToArray();
        player.ConfigureEquipmentStatOrder(edited, data);
        var restored = PlayerAggregate.Restore(player.ExportState());
        using (CombatLoadouts.Enter(restored, restored.Actions[0].FrozenLoadout, data))
            Assert.Equal(original, restored.Loadout.EquipmentStatOrder);
        Assert.Equal(edited, restored.Loadout.EquipmentStatOrder);
        Assert.Null(PlayerLoadoutPresets.Capture(restored, data).FrozenStatOrder);
    }

    [Fact]
    public void 单列专属排除整项通用且各件独立强化()
    {
        var data = GameDataCatalog.LoadEmbedded();
        var player = CreatePlayer(data, 43);
        var bare = PlayerAttributeResolver.Resolve(player, data);
        player.ReplaceCombatSlots([], [new("equipment.jindan-24", 1), new("equipment.jindan-01", 0)]);
        var stats = PlayerAttributeResolver.Resolve(player, data);
        Assert.Equal((bare.PhysicalAttack + 5 * 1.05 + 44) * 1.36, stats.PhysicalAttack, 1e-9);
        Assert.Equal((bare.MaxManapoints + 7 * 2.05) * (1 + 0.005 * 2.05), stats.MaxManapoints, 1e-9);
    }

    [Fact]
    public void Reorder_ChangesAllRankedItemsButNotNamedStatsOrFrozenParticipants()
    {
        var embedded = GameDataCatalog.LoadEmbedded();
        var data = new GameDataCatalog("test", "test", new ActionCatalog([]), baseAttributes: embedded.BaseAttributes,
            realmProgression: embedded.RealmProgression, rawEquipments: new Dictionary<string, JsonElement>
            {
                ["equipment.a"] = JsonSerializer.SerializeToElement(new { level = 43, slot = "weapon", rankedFlatStats = new[] { 100, 50 },
                    rankedBaseStatRatios = new[] { 0.3 }, flatStats = new { physicalAttack = 7, skillBonusPoints = 8 } }),
                ["equipment.b"] = JsonSerializer.SerializeToElement(new { level = 43, slot = "trinket", rankedFlatStats = new[] { 10 },
                    baseStatRatios = new { physicalAttack = 0.1 } })
            });
        var player = CreatePlayer(data, 43);
        var bare = PlayerAttributeResolver.Resolve(player, data);
        player.ReplaceCombatSlots([], [new("equipment.a", 2), new("equipment.b", 0)]);
        var preset = PlayerLoadoutPresets.Capture(player, data);
        var scale = Math.Pow(1.05, 2);
        var before = PlayerAttributeResolver.Resolve(player, data);
        Assert.Equal((bare.PhysicalAttack + 107 * scale + 10) * (1.1 + 0.3 * scale), before.PhysicalAttack, 1e-9);
        var order = player.Loadout.EquipmentStatOrder;
        (order[0], order[7]) = (order[7], order[0]);
        player.ConfigureEquipmentStatOrder(order, data);
        var hp = (bare.MaxHitpoints + 12 * (100 * scale + 10)) * (1 + 0.3 * scale);
        Assert.Equal(hp, player.Resources.MaxHitpoints, 1e-9);
        var frozen = player.CaptureActionParticipantSnapshot(data);
        var state = player.ExportState();
        (order[0], order[8]) = (order[8], order[0]);
        Assert.Equal("maxHitpoints", player.Loadout.EquipmentStatOrder[0]);
        player.ConfigureEquipmentStatOrder(order, data);
        player.ReplaceCombatSlots([], []);
        PlayerLoadoutPresets.Apply(player, new(preset, []), data);
        var after = PlayerAttributeResolver.Resolve(player, data);
        Assert.Equal((bare.MaxManapoints + 7 * (100 * scale + 10)) * (1 + 0.3 * scale), after.MaxManapoints, 1e-9);
        Assert.Equal((bare.PhysicalAttack + 7 * scale) * 1.1, after.PhysicalAttack, 1e-9);
        Assert.Equal(bare.Accuracy + 50 * scale, after.Accuracy, 1e-9);
        Assert.Equal(8 * scale, after.SkillBonusPoints, 1e-9);
        Assert.Equal(hp, frozen.Stats.MaxHitpoints, 1e-9);
        Assert.Equal(hp, ActionParticipantSnapshot.FromState(state, data).Stats.MaxHitpoints, 1e-9);
        Assert.Equal(hp, PlayerAttributeResolver.Resolve(PlayerAggregate.Restore(state), data).MaxHitpoints, 1e-9);
    }
}

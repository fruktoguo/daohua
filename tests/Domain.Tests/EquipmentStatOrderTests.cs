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
    public void 普通与妖王预设独立冻结炼化顺位且恢复编辑态()
    {
        var data = GameDataCatalog.LoadEmbedded();
        var player = CreatePlayer(data, 43);
        var normalOrder = player.Loadout.EquipmentStatOrder;
        var bossOrder = normalOrder.Reverse().ToArray();
        var captured = PlayerLoadoutPresets.Capture(player, data);
        var boss = captured with { EquipmentStatOrder = bossOrder };
        player.Enqueue(new ActionIntent(new ActionId("combat.hunt-qi-beast"), -1,
            LoadoutPreset: captured with { BossPreset = boss }), DateTimeOffset.UnixEpoch, data.Actions);
        CombatLoadouts.Freeze(player, player.Actions[0], data, _ => 1);
        var edited = normalOrder.ToArray();
        (edited[0], edited[1]) = (edited[1], edited[0]);
        player.ConfigureEquipmentStatOrder(edited, data);
        var restored = PlayerAggregate.Restore(player.ExportState());
        var frozen = restored.Actions[0].FrozenLoadout!;
        Assert.Equal(normalOrder, frozen.FrozenStatOrder);
        Assert.Equal(bossOrder, frozen.BossPreset!.FrozenStatOrder);
        using (CombatLoadouts.Enter(restored, frozen, data))
            Assert.Equal(normalOrder, restored.Loadout.EquipmentStatOrder);
        Assert.Equal(edited, restored.Loadout.EquipmentStatOrder);
        using (CombatLoadouts.Enter(restored, frozen.BossPreset, data))
            Assert.Equal(bossOrder, restored.Loadout.EquipmentStatOrder);
        Assert.Equal(edited, restored.Loadout.EquipmentStatOrder);
    }

    [Fact]
    public void 单列专属排除整项通用且各件独立强化()
    {
        var data = GameDataCatalog.LoadEmbedded();
        var player = CreatePlayer(data, 43);
        var bare = PlayerAttributeResolver.Resolve(player, data);
        // 水云裳第三顺位仅有固定点数，不能再取通用百分比。
        var order = player.Loadout.EquipmentStatOrder;
        (order[0], order[2]) = (order[2], order[0]);
        player.ConfigureEquipmentStatOrder(order, data);
        player.ReplaceCombatSlots([], [new("equipment.jindan-24", 1), new("equipment.jindan-01", 0)]);
        var stats = PlayerAttributeResolver.Resolve(player, data);
        Assert.Equal((bare.PhysicalAttack + 6 * 1.05 + 17) * 1.02, stats.PhysicalAttack, 1e-9);
        Assert.Equal((bare.MaxManapoints + 7 * 2.05) * (1 + 0.005 * 2.05), stats.MaxManapoints, 1e-9);
    }

    [Theory]
    [InlineData("01 02 03 24 04 09", 181, 197)]
    [InlineData("05 06 07 24 21 09", 201, 209)]
    [InlineData("22 23 03 24 25 09", 166, 194)]
    [InlineData("10 11 12 16 13 09", 143, 181)]
    [InlineData("27 28 12 16 32 29", 140, 145)]
    [InlineData("33 34 03 08 21 38", 162, 196)]
    public void 金丹六槽主攻按第一顺位定值且术攻只翻倍固定点数(string ids, double flat, double ratio)
    {
        var data = GameDataCatalog.LoadEmbedded();
        var player = CreatePlayer(data, 43);
        var bare = PlayerAttributeResolver.Resolve(player, data);
        player.ReplaceCombatSlots([], ids.Split(' ').Select(id => new PlayerEquipmentSlot($"equipment.jindan-{id}", 0)).ToArray());
        var factor = 1 + ratio / 100;
        Assert.Equal((bare.PhysicalAttack + flat) * factor, PlayerAttributeResolver.Resolve(player, data).PhysicalAttack, 1e-9);
        var order = player.Loadout.EquipmentStatOrder;
        (order[0], order[4]) = (order[4], order[0]);
        player.ConfigureEquipmentStatOrder(order, data);
        Assert.Equal((bare.SpellAttack + 2 * flat) * factor, PlayerAttributeResolver.Resolve(player, data).SpellAttack, 1e-9);
    }

    [Theory]
    [InlineData(0)]
    [InlineData(10)]
    public void 负岳整套护甲和生命按炼化目标翻倍且法抗不变(int level)
    {
        var data = GameDataCatalog.LoadEmbedded();
        var player = CreatePlayer(data, 43);
        var bare = PlayerAttributeResolver.Resolve(player, data);
        var order = player.Loadout.EquipmentStatOrder;
        (order[0], order[1], order[2], order[5], order[7], order[6]) =
            (order[5], order[7], order[6], order[0], order[1], order[2]);
        player.ConfigureEquipmentStatOrder(order, data);
        player.ReplaceCombatSlots([], "10 11 12 16 13 09".Split(' ').Select(id => new PlayerEquipmentSlot($"equipment.jindan-{id}", level)).ToArray());
        var stats = PlayerAttributeResolver.Resolve(player, data);
        var scale = Math.Pow(1.05, level);
        Assert.Equal((bare.Armor + 572 * scale) * (1 + 3.62 * scale), stats.Armor, 1e-8);
        Assert.Equal((bare.MaxHitpoints + 2184 * scale) * (1 + 2.08 * scale), stats.MaxHitpoints, 1e-8);
        Assert.Equal((bare.MagicResistance + 124 * scale) * (1 + 0.39 * scale), stats.MagicResistance, 1e-8);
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
        var preset = PlayerLoadoutPresets.Capture(player, data) with { EquipmentStatOrder = null };
        var scale = Math.Pow(1.05, 2);
        var before = PlayerAttributeResolver.Resolve(player, data);
        Assert.Equal((bare.PhysicalAttack + 107 * scale + 10) * (1.1 + 0.3 * scale), before.PhysicalAttack, 1e-9);
        var order = player.Loadout.EquipmentStatOrder;
        (order[0], order[7]) = (order[7], order[0]);
        player.ConfigureEquipmentStatOrder(order, data);
        var hp = (bare.MaxHitpoints + 24 * (100 * scale + 10)) * (1 + 0.6 * scale);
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

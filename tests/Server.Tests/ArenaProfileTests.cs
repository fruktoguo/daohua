using System.Text.Json;
using Domain.Common;
using Domain.GameData;
using Domain.Player;
using Protocol;
using Server.Clean;
using Xunit;

namespace Server.Tests;

public sealed class ArenaProfileTests
{
    [Fact]
    public void HistoricalProfile_PreservesOrderAndEffectiveTriggersWithoutUnusedRules()
    {
        const string skill = "ability.heavy-slash";
        const string potion = "item.dahuan-pill";
        var data = GameDataCatalog.LoadEmbedded();
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "留影", DateTimeOffset.UnixEpoch, data.Fingerprint);
        var start = player.ExportState();
        var state = start with
        {
            Progression = new(40, 0, 0),
            LearnedAbilities = [new(skill)],
            Loadout = new(new(), [new(null, 1), new(null, 1), new(skill, 1)], [],
                ConsumableTriggers: new Dictionary<string, JsonElement[]> { ["item.unused"] = [] }),
            Settings = start.Settings with { AutoUseSlots = [new(AutoUseBar.Combat, 1, potion, 1, true, 0, 0)] }
        };
        var frozen = PlayerAggregate.Restore(state);
        var unit = frozen.BuildDuelMirror(data);
        var fighter = new ArenaFighterDto("本人", unit.DisplayName, unit.Avatar, "筑基", 1, unit.Stats.MaxHitpoints, unit.Stats.MaxManapoints);
        var card = ArenaProfileMapper.Create(frozen.ExportState(), unit, fighter, data);
        var stored = JsonSerializer.Serialize(card, PersistenceJson.Options);
        Assert.DoesNotContain("item.unused", stored);
        var history = JsonSerializer.Deserialize<ArenaProfileDto>(stored, PersistenceJson.Options)!;
        var ability = Assert.Single(history.Abilities);
        Assert.Equal(2, ability.Slot);
        Assert.NotEmpty(ability.Triggers);
        Assert.Equal(Assert.Single(unit.Skills).Triggers.Count, ability.Triggers.Length);
        var item = Assert.Single(history.Consumables);
        Assert.Equal(1, item.Slot);
        Assert.NotEmpty(item.Triggers);
        Assert.Equal(fighter.Hp, history.Attributes.GetProperty("maxHitpoints").GetDouble());
    }
}

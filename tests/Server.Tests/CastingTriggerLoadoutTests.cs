using System.Text.Json;
using Domain.Common;
using Domain.Economy;
using Domain.GameData;
using Domain.Player;
using Server.Clean;
using Xunit;

namespace Server.Tests;

public sealed class CastingTriggerLoadoutTests
{
    private const string Offense = "ability.heavy-slash";
    private const string Tiangang = "ability.tiangang-duanyue";
    private const string Potion = "item.zhixue-powder";
    private static readonly GameDataCatalog Data = GameDataCatalog.LoadEmbedded();

    private static JsonElement Read(string dependency, string comparator, string abilityId = Tiangang) =>
        JsonSerializer.SerializeToElement(new { dependency, condition = "casting-ability", comparator, abilityId, buffId = 12 });

    [Fact]
    public void LoadoutAndPreset_PreserveTheObservedSkillAndRejectPauseOnConsumables()
    {
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "读条装配", DateTimeOffset.UnixEpoch, Data.Fingerprint);
        player.LearnAbility(new AbilityId(Offense));
        var wallet = new AssetWallet(player.PlayerId);
        var hold = Read("target-enemy", "is-inactive-hold-basic");
        var active = Read("self", "is-active");
        JsonElement Command(JsonElement consumableRule) => JsonSerializer.SerializeToElement(new
        {
            equipment = Array.Empty<object>(), abilitySlots = Array.Empty<object>(),
            abilityTriggers = new Dictionary<string, JsonElement[]> { [Offense] = [hold] },
            consumableTriggers = new Dictionary<string, JsonElement[]> { [Potion] = [consumableRule] }
        });
        LoadoutCommand.Apply(Command(active), player, wallet, Data);
        var saved = Assert.Single(player.Loadout.AbilityTriggers[Offense]);
        Assert.Equal(Tiangang, saved.GetProperty("abilityId").GetString());
        Assert.Equal(0, saved.GetProperty("value").GetDouble());
        Assert.False(saved.TryGetProperty("buffId", out _));
        Assert.Equal("self", player.Loadout.ConsumableTriggers[Potion][0].GetProperty("dependency").GetString());
        Assert.Throws<DomainException>(() => LoadoutCommand.Apply(Command(hold), player, wallet, Data));
        Assert.Throws<DomainException>(() => LoadoutCommand.Apply(Command(Read("self", "is-active", "ability.tuna-gong")), player, wallet, Data));
        Assert.Throws<DomainException>(() => LoadoutCommand.Apply(Command(Read("ally", "is-active")), player, wallet, Data));

        var preset = new PlayerLoadoutPresetConfig([], [null, Offense], [], [],
            AbilityTriggers: new Dictionary<string, JsonElement[]> { [Offense] = [hold] });
        var normalized = PlayerLoadoutPresets.ValidateForSave(player, preset, Data, wallet.Get);
        var rule = Assert.Single(normalized.AbilityTriggers![Offense]);
        Assert.Equal(Tiangang, rule.GetProperty("abilityId").GetString());
        Assert.Equal("is-inactive-hold-basic", rule.GetProperty("comparator").GetString());
        Assert.Equal(0, rule.GetProperty("value").GetDouble());
        Assert.False(rule.TryGetProperty("buffId", out _));
    }
}

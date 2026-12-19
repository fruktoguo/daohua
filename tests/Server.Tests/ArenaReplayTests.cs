using System.Text.Json;
using Domain.Combat;
using Domain.Persistence;
using Protocol;
using Xunit;

namespace Server.Tests;

public sealed class ArenaReplayTests
{
    [Fact]
    public void 公开事件往返保留零值与变招且不泄露未来事件或内部激活标志()
    {
        var item = new DuelScriptEvent(0, true, true, 0, true, false, 100, "item.zhenyue-formation-disk",
            AbilityNameOverride: DuelScriptEvent.SustainedActivateMarker) { ArenaKind = "item" };
        var hit = new DuelScriptEvent(62, true, false, 82, true, true, 80, "ability.zhanyu",
            Break: true, AbilityNameOverride: "踏云")
        {
            ArenaKind = "skill", DamageKind = CombatDamageKind.Physical, HpLost = 0, ShieldAbsorbed = 82
        };
        var drain = new DuelScriptEvent(62, true, false, 0, true, false, 80)
            { ArenaKind = "mpDrain", ManaDrained = 5, ManaRestored = 2 };
        var cost = new DuelScriptEvent(64, false, false, 0, true, false, 75)
            { ArenaKind = "hpCost", HpCost = 5 };
        var events = new[] { item, hit, drain, cost }.Select(ArenaBattles.PublicEvent).ToArray();
        var a = new ArenaFighterDto("a", "甲", "", "筑基", 10, 100, 50);
        var replay = new ArenaReplayDto(a, a with { Id = "b", Name = "乙" },
            [new(1000, 64, events, "a")], 65000, true, "决赛", 1);
        var json = JsonSerializer.Serialize(replay, PersistenceJson.Options);
        Assert.DoesNotContain(DuelScriptEvent.SustainedActivateMarker, json);
        var stored = JsonSerializer.Deserialize<ArenaReplayDto>(json, PersistenceJson.Options)!;
        var game = Assert.Single(ArenaBattles.Visible(stored, 62000, seen: 1).Games);
        Assert.Empty(game.Winner);
        Assert.Equal(2, game.Events.Length);
        var skill = game.Events[0];
        Assert.Equal(61, skill.Time);
        Assert.Equal("skill", skill.Kind);
        Assert.Equal("踏云", skill.AbilityNameOverride);
        Assert.True(skill.Break && skill.Critical);
        Assert.Equal("physical", skill.DamageKind);
        Assert.Equal(0d, skill.HpLost);
        Assert.Equal(82d, skill.ShieldAbsorbed);
        Assert.Equal(5d, game.Events[1].ManaDrained);
        Assert.Equal(2d, game.Events[1].ManaRestored);
        Assert.Null(game.Events[1].HpLost);
        Assert.Equal(5d, Assert.Single(ArenaBattles.Visible(stored, 63000, seen: 3).Games[0].Events).HpCost);
    }
}

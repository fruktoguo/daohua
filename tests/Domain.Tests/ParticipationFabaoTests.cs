using System.Text.Json;
using Domain.Persistence;

namespace Domain.Tests;

/// <summary>组队资源只随唯一会话推进，个人结算和检查点恢复都不能回到开场余额。</summary>
public sealed class ParticipationFabaoTests
{
    [Fact]
    public void BossPresetUsesCurrentReserveAndMirrorDoesNotBecomeAMember()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var start = DateTimeOffset.FromUnixTimeSeconds(1_800_000_000);
        var stats = CombatantStats.Create(50_000, 2_000, 500, 5) with { MaxManapoints = 10_000 };
        var leader = new ActionParticipantSnapshot(PlayerId.New().Value.ToString("D"), "队长", 43, 0, 0,
            stats.MaxHitpoints, stats.MaxManapoints, stats, [], MaxJindanMana: 20_000);
        var ally = leader with { PlayerId = PlayerId.New().Value.ToString("D"), DisplayName = "队友",
            InitialFabaoMana = FabaoRules.MaxMana("item.fabao-sanshengjing", 20, catalog), InitialJindanMana = 12_000 };
        var boss = ally with { InitialFabaoMana = 0, InitialJindanMana = 0, MaxJindanMana = 10_000,
            FabaoItemId = "item.fabao-sanshengjing", FabaoEnhancementLevel = 5, FabaoThreshold = -1 };
        var spec = new ActionParticipationSpec("session.boss", "encounter.cloud-peak", "node.cloud-peak", 97, 0,
            start.ToUnixTimeSeconds(), [leader, ally with { BossLoadout = boss }]) { ActionId = new("combat.hunt-qi-beast") };
        var initial = ActionParticipationSessionEngine.Create(spec, catalog).Export();
        Assert.Equal(ally.InitialFabaoMana, initial.MemberMana[1].FabaoMana);
        var search = initial.Expedition! with { WaveNumber = catalog.CombatEncounters[spec.EncounterId].BattlesPerBoss };
        var engine = ActionParticipationSessionEngine.Restore(initial with { Expedition = search }, catalog);
        var entry = start.AddSeconds(search.PhaseDurationSeconds);
        var entered = engine.AdvanceTo(entry);
        Assert.Equal(10_000, entered[1].JindanMana);
        Assert.Equal(FabaoRules.MaxMana(boss.FabaoItemId, 5, catalog), entered[1].FabaoMana);
        Assert.Equal(5, entered[1].Expedition!.PlayerState!.FabaoEnhancementLevel);
        var summoned = engine.AdvanceTo(entry.AddSeconds(1.1));
        Assert.Equal(0, summoned[1].FabaoMana);
        Assert.Equal(2, summoned[1].Expedition!.PlayerState!.Summons!.Length);
        var restored = Restore(engine, catalog);
        var continued = restored.AdvanceTo(entry.AddSeconds(1.5));
        Assert.Equal(2, continued.Count);
        Assert.Single(continued[0].Expedition!.Allies!);
        Assert.Equal(2, continued[1].Expedition!.PlayerState!.Summons!.Length);
    }

    [Fact]
    public void PersonalClocksAndDownedMembersCarryManaThroughBattleAndRestore()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var start = DateTimeOffset.FromUnixTimeSeconds(1_800_000_000);
        var members = Enumerable.Range(0, 3).Select(i => PlayerAggregate.Create(PlayerId.New(), AccountId.New(),
            $"队员{i}", start, catalog.Fingerprint)).ToArray();
        var stats = CombatantStats.Create(50_000, 2_000, 500, 1) with { MaxManapoints = 200_000, MpRegen = 8_000 };
        var frozen = members.Select((member, i) => new ActionParticipantSnapshot(
            member.PlayerId.Value.ToString("D"), member.DisplayName, 43, 0, 0,
            i == 2 ? 0 : stats.MaxHitpoints, i == 1 ? 98_000 : 200_000, stats, [],
            RegenCarrySeconds: i == 0 ? 0 : 4, InitialJindanMana: 160_000, InitialFabaoMana: i * 100,
            MaxJindanMana: 400_000, FabaoItemId: "item.fabao-bihuozhao", FabaoEnabled: false,
            FabaoEnhancementLevel: 1)).ToArray();
        var spec = new ActionParticipationSpec("session.fabao", "encounter.qi-beast", "node.test", 97, 0,
            start.ToUnixTimeSeconds(), frozen) { ActionId = new("combat.hunt-qi-beast") };
        members[1].StartActionParticipation(spec, start, catalog.Actions);
        var engine = ActionParticipationSessionEngine.Create(spec, catalog);
        var first = engine.AdvanceTo(start.AddSeconds(1));
        Assert.Equal(160_000, first[0].JindanMana);
        Assert.Equal(136_000, first[1].JindanMana);
        Assert.Equal(129_337.5, first[1].Manapoints);
        Assert.Equal(8_762.5, first[1].FabaoMana);
        Assert.Equal(168_000, first[2].JindanMana);
        Assert.Equal(200, first[2].FabaoMana);
        var ally = first[0].Expedition!.Allies!.Single(a => a.MemberIndex == 1).State;
        Assert.Equal(first[1].JindanMana, ally.JindanMana);
        Assert.Equal(first[1].FabaoMana, ally.FabaoMana);
        Assert.Equal(1, ally.FabaoEnhancementLevel);
        members[1].ApplyActionParticipationSettlement(first[1], catalog);
        Assert.Equal(first[1].FabaoMana, members[1].Resources.FabaoMana);
        Assert.Equal(first[1].JindanMana, members[1].Resources.JindanMana);

        var search = engine.AdvanceTo(start.AddSeconds(5));
        var document = engine.Export();
        var mirrored = ActionParticipationSessionEngine.ProjectFor(document, members[1].PlayerId);
        var leader = mirrored.Allies!.Single(a => a.MemberIndex == 0).State;
        Assert.Equal(168_000, leader.JindanMana);
        Assert.Equal(43_312.5, leader.FabaoMana);
        Assert.Equal(1, leader.FabaoEnhancementLevel);
        Assert.Equal(leader, search[1].Expedition!.Allies!.Single(a => a.MemberIndex == 0).State);
        var restoredSearch = Restore(engine, catalog).ProjectFor(members[0].PlayerId);
        Assert.Equal(search[1].FabaoMana, restoredSearch.Allies!.Single(a => a.MemberIndex == 1).State.FabaoMana);

        var entry = start.AddSeconds(engine.Export().Expedition!.PhaseDurationSeconds + 0.1);
        var entered = engine.AdvanceTo(entry);
        var state = entered[1].Expedition!.PlayerState!;
        Assert.Equal(frozen[1].FabaoItemId, state.FabaoItemId);
        Assert.False(state.FabaoEnabled);
        Assert.Equal(frozen[1].MaxJindanMana, state.MaxJindanMana);
        Assert.True(state.FabaoMana > first[1].FabaoMana);
        Assert.Equal(entered[1].FabaoMana, state.FabaoMana);
        Assert.Equal(entered[1].JindanMana, state.JindanMana);
        var restored = Restore(engine, catalog);
        var expected = engine.AdvanceTo(entry.AddSeconds(35));
        var actual = restored.AdvanceTo(entry.AddSeconds(35));
        Assert.True(actual[0].CompletedRepeats > 0);
        for (var i = 0; i < members.Length; i++)
        {
            Assert.Equal(expected[i].JindanMana, actual[i].JindanMana);
            Assert.Equal(expected[i].FabaoMana, actual[i].FabaoMana);
            Assert.Equal(expected[i].Manapoints, actual[i].Manapoints);
        }
    }

    private static ActionParticipationSessionEngine Restore(ActionParticipationSessionEngine engine, GameDataCatalog catalog)
    {
        var json = JsonSerializer.Serialize(engine.Export(), PersistenceJson.Options);
        var document = JsonSerializer.Deserialize<ActionParticipationSessionDocument>(json, PersistenceJson.Options)!;
        return ActionParticipationSessionEngine.Restore(document, catalog);
    }
}

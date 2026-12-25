using DaoHua.Ecs;
using DaoHua.Ecs.Systems;
using Domain.Combat;
using Domain.Common;
using Domain.Economy;
using Domain.GameData;
using Domain.Player;
using Domain.Simulation;
using Xunit;

namespace Ecs.Tests;

public sealed class FuyinZhuzhenTests
{
    private static readonly CombatantStats Stats = CombatantStats.Create(5_000, 200, 0, 99) with
    {
        MaxManapoints = 1_000, SpellAttack = 300, EquipmentPassives = EquipmentPassives.FuyinZhuzhen
    };

    [Fact]
    public void 零灵力只引自身五个事件且不改自然冷却与血祭规则()
    {
        var battle = CombatEncounterState.CreateAllied("formations", 11, [new(Stats), new(Stats)], 0, [new(Stats), new(Stats)]);
        var caster = battle.Player;
        var ally = battle.PlayerAllies[1];
        battle.ElapsedSeconds = 1.6;
        battle.Enemies[1].Threat = 500;
        caster.LastTianleiTriggerAtSeconds = caster.LastXueshaTriggerAtSeconds = caster.LastZhenyueTriggerAtSeconds = 1;
        caster.Manapoints = 0;
        caster.Hitpoints = 2_000;
        foreach (var id in new[] { "tianlei", "xuesha", "gengjin", "fentian", "zhenyue", "xueji" })
        {
            caster.SetBuff(new($"formation.{id}", 300, 1));
            ally.SetBuff(new($"formation.{id}", 300, 1));
        }
        List<CombatEvent>? events = null;
        CombatTriggerActiveFormationsSystem.TriggerActiveFormations(battle, caster, battle.Enemies, ref events);
        Assert.NotNull(events);
        Assert.All(events, e => Assert.Equal(caster.Id, e.AttackerId));
        Assert.Equal(battle.Enemies[0].Id, Assert.Single(events, e => e.AbilityId == "item.tianlei-formation-disk").TargetId);
        Assert.Equal(battle.Enemies[0].Id, Assert.Single(events, e => e.AbilityId == "item.xuesha-formation-disk" && e.Damage > 0).TargetId);
        Assert.Equal(battle.Enemies[1].Id, Assert.Single(events, e => e.AbilityId == "item.gengjin-formation-disk").TargetId);
        Assert.Equal(2, events.Count(e => e.AbilityId == "item.fentian-formation-disk"));
        Assert.Equal(2_000 + Assert.Single(events, e => e.Healing > 0).Healing, caster.Hitpoints, 6);
        Assert.Equal(250, caster.Shield);
        Assert.Equal(0, ally.Shield);
        Assert.Equal(0, caster.Manapoints);
        Assert.Equal(1, caster.LastTianleiTriggerAtSeconds);
        Assert.Equal(1, caster.LastXueshaTriggerAtSeconds);
        Assert.Equal(1, caster.LastZhenyueTriggerAtSeconds);
        var gain = events.Sum(e => Math.Floor(e.Damage));
        Assert.True(gain > 0);
        Assert.Equal(gain, caster.BuffStacks(CombatFormationRules.XuejiStackBuffId));
        Assert.Equal(gain, ally.BuffStacks(CombatFormationRules.XuejiStackBuffId));
    }

    [Fact]
    public void 自然周期同刻额外引动不重复收费且无敌人时仍可授盾()
    {
        var battle = CombatEncounterState.Create("formations", 5, new(Stats), [new(Stats)]);
        var caster = battle.Player;
        caster.SetBuff(new("formation.zhenyue", 300, 1));
        caster.SetBuff(new("formation.gengjin", 300, 1));
        var tick = DeterministicCombatEngine.AdvanceTo(battle, 5);
        Assert.Single(tick.Events, e => e.AbilityId == "item.gengjin-formation-disk");
        List<CombatEvent>? events = null;
        CombatTriggerActiveFormationsSystem.TriggerActiveFormations(battle, caster, null, ref events);
        Assert.Single(events!, e => e.AbilityId == "item.gengjin-formation-disk");
        Assert.Equal(500, caster.Shield);
        battle.Enemies[0].Hitpoints = 0;
        CombatTriggerActiveFormationsSystem.TriggerActiveFormations(battle, caster, null, ref events);
        Assert.Single(events!);
        Assert.Equal(750, caster.Shield);
        Assert.Equal(960, caster.Manapoints);
    }

    [Theory]
    [InlineData("item.shenxing-talisman")]
    [InlineData("item.pogang-talisman")]
    public void 组队双方持阵只给实际用符的队友授盾(string item)
    {
        var at = DateTimeOffset.FromUnixTimeSeconds(1_800_000_000);
        var leader = PlayerId.New();
        var ally = PlayerId.New();
        ActionParticipantSnapshot Member(PlayerId id) => new(id.Value.ToString("D"), "布阵者", 50, 0, 0,
            Stats.MaxHitpoints, Stats.MaxManapoints, Stats, [], ConsumableSlots:
            [new("item.zhenyue-formation-disk", AutoUseBar.Combat, AutoUseSlotState.SlotGroupGeneral, 0, 0, 100),
                new(item, AutoUseBar.Combat, AutoUseSlotState.SlotGroupGeneral, 1)]);
        var spec = new ActionParticipationSpec("session.formations", "encounter.qi-beast", "node.shuyu-brook",
            31, 0, at.ToUnixTimeSeconds(), [Member(leader), Member(ally)]) { ActionId = new("combat.hunt-qi-beast") };
        var session = ActionParticipationSessionEngine.Create(spec, DuelTagFixture.Catalog,
            [new(ally, new AssetKey(new ItemId(item)), 1, 0)]);
        session.AdvanceTo(at.AddSeconds(session.Export().Expedition!.PhaseDurationSeconds + 0.5));
        var battle = session.Export().Expedition!;
        Assert.Equal(0, battle.PlayerState!.Shield);
        Assert.Equal(250, battle.Allies![0].State.Shield);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public void 主动槽零灵力仍能使用血剑符且无法支付的怒焰符不引阵(bool live)
    {
        var catalog = DuelTagFixture.Catalog;
        var at = DateTimeOffset.FromUnixTimeSeconds(1_800_000_000);
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "符师", at, catalog.Fingerprint);
        player.Progression.RealmLevel = 50;
        const string trait = CombatTraitRules.FufatianmingTraitId;
        player.Progression.UnlockedTraits[trait] = new(trait, 1, 0);
        player.Progression.SetTraits([trait]);
        player.Loadout.EquippedItemIds.Add(new ItemId("equipment.jindan-42"));
        player.Loadout.Equipment.Add(new PlayerEquipmentSlot("equipment.jindan-42", 0));
        player.Loadout.AbilitySlots.Clear();
        player.Loadout.AbilitySlots.Add(new(null, 1));
        var wallet = new AssetWallet(player.PlayerId);
        foreach (var item in new[] { "item.nuyan-talisman", "item.jian-talisman" })
        {
            player.Loadout.AbilitySlots.Add(new(item, 1));
            wallet.Apply(new AssetDelta(player.PlayerId, new AssetKey(new ItemId(item)), 1, "test"));
        }
        var stats = PlayerAttributeResolver.Resolve(player, catalog).ToCombatant(0);
        player.Resources.Hitpoints = player.Resources.MaxHitpoints = stats.MaxHitpoints;
        player.Resources.MaxManapoints = stats.MaxManapoints;
        player.Resources.Manapoints = 0;
        var monster = catalog.CombatMonsters.Keys.First();
        var battle = CombatEncounterState.Create("encounter.qi-beast", 5, new(stats),
            [new(Stats with { MaxHitpoints = 1_000_000 }, DefinitionId: monster)]);
        battle.Player.Manapoints = 0;
        battle.Player.SetBuff(new("formation.zhenyue", 300, 1));
        var action = player.EnqueuePriority(new ActionIntent(new ActionId("combat.hunt-qi-beast"), -1), at, catalog.Actions);
        action.Expedition = CombatActionRules.CaptureCombatState(battle, new("encounter.qi-beast",
            CombatExpeditionPhase.Combat, 0, 0, 5, 0, stats.MaxHitpoints, 0, 1, 0, 0, CombatOutcome.Running, 1, []));
        var spent = ActionExecutionRules.ActivateInstantConsumables(player, catalog, wallet, at, new(), liveState: live ? battle : null);
        Assert.Equal("item.jian-talisman", Assert.Single(spent).Asset.ItemId.Value);
        Assert.Equal(stats.MaxHitpoints * 0.05, action.Expedition.PlayerState!.Shield, 6);
        Assert.Equal(0, player.Resources.Manapoints);
    }

    [Theory]
    [InlineData("item.nuyan-talisman")]
    [InlineData("item.shenxing-talisman")]
    public void 斗法双方同时用群攻或辅助符各自只引阵一次(string item)
    {
        const string disk = "item.tianlei-formation-disk";
        DuelCombatant Build(int n) => DuelTagFixture.Make(n, Stats) with
        {
            ConsumableSlots = [new(0, AutoUseSlotState.SlotGroupGeneral, item, 0, 0),
                new(1, AutoUseSlotState.SlotGroupGeneral, disk, 0, 30)],
            ItemBalances = new Dictionary<string, double> { [item] = 1 }
        };
        var script = DuelScriptEngine.Resolve([Build(1), DuelTagFixture.Make(2, Stats)],
            [Build(3), DuelTagFixture.Make(4, Stats)], 55, DuelTagFixture.Settings, DuelTagFixture.Catalog);
        var strikes = script.Events.Where(e => e.AtSeconds == 0 && e.AbilityId == disk && e.Damage > 0).ToArray();
        Assert.Single(strikes, e => e.AttackerIsInitiator);
        Assert.Single(strikes, e => !e.AttackerIsInitiator);
    }
}

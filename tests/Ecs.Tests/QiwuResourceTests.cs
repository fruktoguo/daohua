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

public sealed class QiwuResourceTests
{
    private static readonly GameDataCatalog Catalog = GameDataCatalog.LoadEmbedded();
    private static readonly DateTimeOffset Start = DateTimeOffset.FromUnixTimeSeconds(1800000000);

    private static (PlayerAggregate Player, AssetWallet Wallet) Setup(string qiwu, string bar, string item, string action)
    {
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "奇物试炼", Start, Catalog.Fingerprint);
        player.Progression.RealmLevel = 54;
        player.Loadout.Equipment.Add(new("equipment.qiwu-" + qiwu, qiwu == "shenyingcangzhenxia" ? 20 : 0));
        PlayerAttributeResolver.Apply(player, Catalog);
        player.Settings.AutoUseSlots.Add(new(bar, 0, item, 1, true));
        player.EnqueuePriority(new ActionIntent(new ActionId(action), -1), Start, Catalog.Actions,
            actionInstanceId: Guid.Parse("9499899e-4a7b-4a0f-b3b0-70a7b97e31ad"));
        var wallet = new AssetWallet(player.PlayerId);
        wallet.Apply(new AssetDelta(player.PlayerId, new AssetKey(new ItemId(item)), 100, "test"));
        return (player, wallet);
    }

    [Fact]
    public void SustainedBonusesFollowEquipmentWithoutRecharging()
    {
        var (player, wallet) = Setup("wenyuyaochu", AutoUseBar.Alchemy, "item.alchemy-flame", "alchemy.refine-qi-pill");
        var action = player.Actions[0];
        var definition = Catalog.Actions.Get(action.Intent.ActionId);
        var batch = new ActionMutationBatch();
        Assert.Equal(1 + 0.25 * 1.06, SimulationEngine.PrepareTimedAction(player, action, definition, Catalog, wallet, Start, batch), 10);
        player.Loadout.Equipment.Clear();
        Assert.Equal(1.25, SimulationEngine.PrepareTimedAction(player, action, definition, Catalog, wallet, Start, batch), 10);
        player.Loadout.Equipment.Add(new("equipment.qiwu-yusuidanding", 0));
        Assert.Equal(1 + 0.25 * 1.10, SimulationEngine.PrepareTimedAction(player, action, definition, Catalog, wallet, Start, batch), 10);
        Assert.Equal(-1, Assert.Single(batch.ItemDeltas).Value);
        Assert.Equal(300, Assert.Single(player.Settings.AutoUseSlots).RemainingDurationSeconds);

        var (smith, supplies) = Setup("wenyuyaochu", AutoUseBar.Enhancement, "item.cuiling-powder", EnhancementRules.ActionId);
        SimulationEngine.PrepareTimedAction(smith, smith.Actions[0], Catalog.Actions.Get(smith.Actions[0].Intent.ActionId), Catalog, supplies, Start, new());
        double Bonus() => EnhancementRules.EffectiveEnhancementSuccessBonus(smith.Settings.AutoUseSlots, Catalog,
            smith.Progression.RealmLevel, smith.Loadout.Equipment);
        Assert.Equal(0.0318, Bonus(), 10);
        smith.Loadout.Equipment.Clear();
        Assert.Equal(0.03, Bonus(), 10);
        smith.Loadout.Equipment.Add(new("equipment.qiwu-yusuidanding", 0));
        Assert.Equal(0.033, Bonus(), 10);
    }

    [Fact]
    public void GatheringDurationFollowsCurrentEquipmentInRuntimeAndPanel()
    {
        var (player, wallet) = Setup("wenyuyaochu", AutoUseBar.Exploration, "item.dingshen-incense", "explore.gather-ningxue-grass");
        var action = player.Actions[0];
        var definition = Catalog.Actions.Get(action.Intent.ActionId);
        SimulationEngine.PrepareTimedAction(player, action, definition, Catalog, wallet, Start, new());
        void Check(double speed)
        {
            var expected = definition.DurationSeconds / (1 + speed);
            Assert.Equal(expected, TimedActionDurationRules.Calculate(player, action, definition, Catalog, wallet), 10);
            var view = player.ExportState();
            Assert.Equal(expected, TimedActionDurationRules.Calculate(view, view.Actions[0], definition, Catalog), 10);
        }
        Check(0.318);
        player.Loadout.Equipment.Clear();
        Check(0.30);
        player.Loadout.Equipment.Add(new("equipment.qiwu-yusuidanding", 0));
        Check(0.33);
    }

    [Theory]
    [InlineData("dishuitonglou", 9, 0)]
    [InlineData("wenyuyaochu", 0, 6)]
    public void InstantBuffAndCooldownUseIndependentPoints(string qiwu, double cooldownPoints, double effectPoints)
    {
        var (player, wallet) = Setup(qiwu, AutoUseBar.Combat, "item.zhixue-powder", "combat.hunt-qi-beast");
        var events = new SimulationEngine.SimulationEventTail();
        Assert.Single(ActionExecutionRules.ActivateInstantConsumables(player, Catalog, wallet, Start, events));
        var buff = Assert.Single(player.Buffs.Active);
        Assert.Equal(36 * (1 + effectPoints / 100), buff.EffectValue(BuffEffectChannel.HpRegen), 10);
        player.Loadout.Equipment.Clear();
        var online = player.CaptureActionParticipantSnapshot(Catalog);
        var offline = ActionParticipantSnapshot.FromState(player.ExportState(), Catalog);
        Assert.Same(buff, Assert.Single(player.Buffs.Active));
        PlayerAttributeResolver.Apply(player, Catalog);
        Assert.Equal(36, Assert.Single(player.Buffs.Active).EffectValue(BuffEffectChannel.HpRegen), 10);
        Assert.Equal(PlayerAttributeResolver.Resolve(player, Catalog).HpRegen, online.Stats.HpRegen, 10);
        Assert.Equal(online.Stats.HpRegen, offline.Stats.HpRegen, 10);
        player.Loadout.Equipment.Add(new("equipment.qiwu-yusuidanding", 0));
        PlayerAttributeResolver.Apply(player, Catalog);
        buff = Assert.Single(player.Buffs.Active);
        Assert.Equal(39.6, buff.EffectValue(BuffEffectChannel.HpRegen), 10);
        Assert.Equal(Start.ToUnixTimeSeconds() + 30, buff.ExpiresAtUnixSeconds);
        Assert.Equal(Start.ToUnixTimeSeconds() + 60 / (1 + cooldownPoints / 100),
            Assert.Single(player.Settings.AutoUseSlots).CooldownUntilUnixSeconds, 6);
        Assert.Empty(ActionExecutionRules.ActivateInstantConsumables(player, Catalog, wallet, Start.AddSeconds(50), events));
    }

    [Fact]
    public void InstantHealingScalesOnceAfterTriggerEvaluation()
    {
        double Heal(string qiwu)
        {
            var (player, wallet) = Setup(qiwu, AutoUseBar.Combat, "item.huiyuan-powder", "combat.hunt-qi-beast");
            player.Resources.Hitpoints = 1;
            Assert.Single(ActionExecutionRules.ActivateInstantConsumables(player, Catalog, wallet, Start, new()));
            return player.Resources.Hitpoints - 1;
        }

        var baseline = Heal("dishuitonglou");
        Assert.True(baseline > 0);
        Assert.Equal(baseline * 1.06, Heal("wenyuyaochu"), 8);
    }

    [Fact]
    public void SavedInstantActivationStillRequiresStockAndStartsCooldown()
    {
        var (player, wallet) = Setup("shenyingcangzhenxia", AutoUseBar.Combat, "item.zhixue-powder", "combat.hunt-qi-beast");
        var events = new SimulationEngine.SimulationEventTail();
        for (var i = 0; i < 40; i++)
        {
            var at = Start.AddMinutes(i);
            Assert.Empty(ActionExecutionRules.ActivateInstantConsumables(player, Catalog, new AssetWallet(player.PlayerId), at, events, out var empty));
            Assert.False(empty);
            var spent = ActionExecutionRules.ActivateInstantConsumables(player, Catalog, wallet, at, events, out var activated);
            Assert.True(activated);
            if (spent.Count != 0) continue;
            Assert.Null(events.View[^1].ItemDeltas);
            Assert.Equal(at.ToUnixTimeSeconds() + 30, Assert.Single(player.Buffs.Active).ExpiresAtUnixSeconds);
            Assert.Equal(at.ToUnixTimeSeconds() + 60, Assert.Single(player.Settings.AutoUseSlots).CooldownUntilUnixSeconds);
            return;
        }
        Assert.Fail("固定序列未命中节用。");
    }

    [Fact]
    public void SustainedSaveMatchesSplitAdvanceAcrossRestore()
    {
        double Run(int step)
        {
            var (player, wallet) = Setup("shenyingcangzhenxia", AutoUseBar.Alchemy, "item.alchemy-flame", "alchemy.refine-qi-pill");
            var material = new AssetKey(new ItemId("item.ningxue-grass"));
            wallet.Apply(new AssetDelta(player.PlayerId, material, 100000, "test"));
            for (var end = step; end <= 7200; end += step)
            {
                var result = SimulationEngine.AdvanceTo(player, Start.AddSeconds(end), Catalog, wallet);
                foreach (var delta in result.AssetDeltas) wallet.Apply(delta);
                if (end < 7200) player = PlayerAggregate.Restore(player.ExportState());
            }
            Assert.Equal(100000 - 3 * player.Actions[0].CompletedRepeats, wallet.Get(material));
            return 100 - wallet.Get(new AssetKey(new ItemId("item.alchemy-flame")));
        }
        var bulk = Run(7200);
        Assert.InRange(bulk, 1, 22);
        Assert.Equal(bulk, Run(240));
    }
}

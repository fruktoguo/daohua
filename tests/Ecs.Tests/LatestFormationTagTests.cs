using DaoHua.Ecs;
using DaoHua.Ecs.Components;
using DaoHua.Ecs.Systems;
using Domain.Combat;
using Domain.Common;
using Domain.GameData;
using Domain.Player;
using Xunit;

namespace Ecs.Tests;

[Collection("ECS telemetry")]
public sealed class LatestFormationTagTests
{
    [Theory]
    [InlineData("item.gengjin-formation-disk", typeof(CombatGengjinTickSystem), "战斗相位 ICombatExecuteFormations 未被消费。")]
    [InlineData("item.fentian-formation-disk", typeof(CombatFentianTickSystem), "战斗相位 ICombatExecuteFormations 未被消费。")]
    [InlineData("item.zhenyue-formation-disk", typeof(CombatZhenyueShieldTickSystem), "战斗相位 ICombatExecuteFormations 未被消费。")]
    [InlineData("item.zhenyue-formation-disk", typeof(CombatZhenyueCounterstrikeSystem), "命中反应 Tag 消费不全：CombatZhenyueCounterstrikeSystem（")]
    [InlineData("item.xuandun-talisman", typeof(CombatGrantItemShieldSystem), "战斗用品 Tag ICombatGrantItemShield 未被消费。")]
    [InlineData("item.jian-talisman", typeof(CombatPayTalismanSystem), "战斗用品 Tag ICombatPayTalisman 未被消费。")]
    [InlineData("item.shenxing-talisman", typeof(CombatTriggerActiveFormationsSystem), "战斗相位 ICombatTriggerActiveFormations 未被消费。")]
    public async Task SelectedDuelRequiresEachNewEffectConsumer(string itemId, Type systemType, string error)
    {
        // 从真实配表装槽并启动选定斗法；缺消费者时在首次受击或五秒网格处直接失败。
        var catalog = GameDataCatalog.LoadEmbedded();
        var from = DateTimeOffset.FromUnixTimeSeconds(1_800_000_000);
        var stats = CombatantStats.Create(50_000, 300, 30, 1, accuracy: 1_000_000) with
        { SpellAttack = 300, MaxManapoints = 1_000 };
        if (systemType == typeof(CombatTriggerActiveFormationsSystem))
            stats = stats with { EquipmentPassives = EquipmentPassives.FuyinZhuzhen };
        var left = new DuelCombatant(PlayerId.New(), "甲", 100, stats, [], [], [],
            ConsumableSlots: [new DuelConsumableSlotSnapshot(0, AutoUseSlotState.SlotGroupGeneral, itemId, 0, 0)],
            ItemBalances: new Dictionary<string, double> { [itemId] = 1 });
        var right = new DuelCombatant(PlayerId.New(), "乙", 100, stats, [], [], []);
        using var runtime = new EcsGameRuntime(catalog, from);
        var owner = runtime.CreatePlayer(PlayerAggregate.Create(left.PlayerId, AccountId.New(), "阵盘对照", from, catalog.Fingerprint));
        var world = runtime.GetWorld(owner);
        var system = Assert.Single(world.GetAllSystem, entry => entry.GetType() == systemType);
        await runtime.GetFiber(owner).PostAsync(_ => system.Enabled = false);
        var failed = await Assert.ThrowsAsync<InvalidOperationException>(() =>
            runtime.ResolveSelectedDuelAsync(owner, [left], [right], 42).AsTask());
        if (systemType == typeof(CombatZhenyueCounterstrikeSystem)) Assert.StartsWith(error, failed.Message);
        else Assert.Equal(error, failed.Message);
        Assert.Empty(world.GetAllComponents<DuelBattleComponent>());
    }
}

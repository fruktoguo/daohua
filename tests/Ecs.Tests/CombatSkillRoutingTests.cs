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
public sealed class CombatSkillRoutingTests
{
    [Theory]
    [InlineData("ability.qingping-melody", typeof(CombatSkillHealSystem), nameof(ICombatSkillHeal))]
    [InlineData("ability.gangqi-huti", typeof(CombatSkillSupportSystem), nameof(ICombatSkillSupport))]
    [InlineData("ability.tianlei-po", typeof(CombatSkillStrikeSystem), nameof(ICombatSkillStrike))]
    [InlineData("ability.tianlei-po", typeof(CombatSkillStartSystem), nameof(ICombatSkillStart))]
    [InlineData("ability.qingping-melody", typeof(CombatMingmieReleaseSystem), nameof(ICombatSkillHeal))]
    [InlineData("ability.gangqi-huti", typeof(CombatMingmieReleaseSystem), nameof(ICombatSkillSupport))]
    [InlineData("ability.tianlei-po", typeof(CombatMingmieReleaseSystem), nameof(ICombatSkillStrike))]
    public async Task RealSkillRequiresMatchingConsumer(string abilityId, Type consumerType, string tag)
    {
        var embedded = DuelTagFixture.Catalog;
        var catalog = new GameDataCatalog("技能对照", "skill-tag-duel", ActionCatalog.Default,
            duel: embedded.Duel with { MaxDuelSeconds = 3 });
        var stats = CombatantStats.Create(50_000, 20, 10, 10, accuracy: 1_000_000) with
        { SpellAttack = 100, MaxManapoints = 1_000 };
        var slot = new SkillSlot(embedded.Abilities[abilityId], 1, []);
        var left = DuelTagFixture.Make(1, abilityId == "ability.qingping-melody"
            ? stats with { Traits = [CombatTraitRules.XueqihuadunTraitId] }
            : stats, [slot]);
        var right = DuelTagFixture.Make(2, stats);
        var (runtime, owner) = CreateRuntime(catalog, left.PlayerId);
        using var session = runtime;
        var fiber = runtime.GetFiber(owner);
        var system = Assert.Single(fiber.World.GetAllSystem, system => system.GetType() == consumerType);
        await fiber.PostAsync(_ => system.Enabled = false);
        if (consumerType == typeof(CombatMingmieReleaseSystem))
        {
            var unequipped = await runtime.ResolveSelectedDuelAsync(owner, [left], [right], 42);
            Assert.Contains(unequipped.Events, item => item.AbilityId == abilityId);
            var equipment = stats with { EquipmentPassives = EquipmentPassives.Mingmie };
            if (abilityId == "ability.qingping-melody")
                equipment = equipment with { Traits = [CombatTraitRules.XueqihuadunTraitId] };
            left = DuelTagFixture.Make(1, equipment, [slot]);
        }
        var error = await Assert.ThrowsAsync<InvalidOperationException>(() =>
            runtime.ResolveSelectedDuelAsync(owner, [left], [right], 42).AsTask());
        Assert.Equal(consumerType == typeof(CombatMingmieReleaseSystem)
            ? $"战斗技能 Tag {tag} 缺少消费回执：{consumerType.Name}。"
            : $"战斗技能 Tag {tag} 未被消费。", error.Message);
        Assert.Empty(fiber.World.GetAllComponents<DuelBattleComponent>());
        await fiber.PostAsync(_ => system.Enabled = true);

        var result = await runtime.ResolveSelectedDuelAsync(owner, [left], [right], 42);
        var effect = Assert.Single(result.Events, e => e.AbilityId == abilityId);
        if (abilityId == "ability.qingping-melody") Assert.True(effect.Healing > 0);
        else if (abilityId == "ability.gangqi-huti") Assert.Equal(10_000, effect.AttackerShieldAfter);
        else Assert.True(effect.Damage > 0);
    }

    [Theory]
    [InlineData(typeof(CombatLandTalismanSystem), nameof(ICombatLandTalisman))]
    [InlineData(typeof(CombatRestoreMedicineSystem), nameof(ICombatRestoreMedicine))]
    public async Task RealInstantSlotsRequireSeparateStrikeAndMedicineConsumers(Type consumerType, string tag)
    {
        var (left, right, seed) = DuelTagFixture.Build("consumable");
        var (runtime, owner) = CreateRuntime(DuelTagFixture.Catalog, left[0].PlayerId);
        using var session = runtime;
        var fiber = runtime.GetFiber(owner);
        var system = Assert.Single(fiber.World.GetAllSystem, system => system.GetType() == consumerType);
        await fiber.PostAsync(_ => system.Enabled = false);
        var error = await Assert.ThrowsAsync<InvalidOperationException>(() =>
            runtime.ResolveSelectedDuelAsync(owner, left, right, seed).AsTask());
        Assert.Equal($"战斗用品 Tag {tag} 未被消费。", error.Message);
        Assert.Empty(fiber.World.GetAllComponents<DuelBattleComponent>());
    }

    [Theory]
    [InlineData("item.tianlei-formation-disk", typeof(CombatTianleiCounterstrikeSystem))]
    [InlineData("item.xuesha-formation-disk", typeof(CombatXueshaCounterstrikeSystem))]
    public async Task RealFormationCounterstrikeRequiresItsOwnConsumer(string itemId, Type consumerType)
    {
        var embedded = DuelTagFixture.Catalog;
        var catalog = new GameDataCatalog("阵盘对照", "formation-counterstrike-duel", ActionCatalog.Default,
            items: embedded.Items, rawItems: embedded.RawItems, duel: embedded.Duel with { MaxDuelSeconds = 3 });
        var stats = CombatantStats.Create(50_000, 200, 10, 1, accuracy: 1_000_000) with { MaxManapoints = 2_000 };
        var left = DuelTagFixture.Make(1, stats) with
        {
            ConsumableSlots = [new DuelConsumableSlotSnapshot(0, AutoUseSlotState.SlotGroupGeneral, itemId, 0, 9)]
        };
        var right = DuelTagFixture.Make(2, stats);
        var (runtime, owner) = CreateRuntime(catalog, left.PlayerId);
        using var session = runtime;
        var fiber = runtime.GetFiber(owner);
        var system = Assert.Single(fiber.World.GetAllSystem, system => system.GetType() == consumerType);
        await fiber.PostAsync(_ => system.Enabled = false);
        var error = await Assert.ThrowsAsync<InvalidOperationException>(() =>
            runtime.ResolveSelectedDuelAsync(owner, [left], [right], 42).AsTask());
        Assert.StartsWith($"命中反应 Tag 消费不全：{consumerType.Name}（", error.Message);
        Assert.Empty(fiber.World.GetAllComponents<DuelBattleComponent>());
        await fiber.PostAsync(_ => system.Enabled = true);
        Assert.Contains((await runtime.ResolveSelectedDuelAsync(owner, [left], [right], 42)).Events, e => e.Damage > 0);
    }

    [Fact]
    public void ExplicitEntryImportsTheActiveBuffInItsOwningWorld()
    {
        var catalog = DuelTagFixture.Catalog;
        var at = DateTimeOffset.FromUnixTimeSeconds(1_800_000_000);
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "挂接增益对照", at, catalog.Fingerprint);
        player.Buffs.Active.Add(new ActiveBuff("buff.ganlu", at.ToUnixTimeSeconds() + 10, 2, "甘露", null,
            Effects: [new(BuffEffectChannel.HpRegenPerSecond, 1)]));
        using var runtime = new EcsGameRuntime(catalog, at);
        var owner = runtime.CreatePlayer(player);
        var world = runtime.GetWorld(owner);
        var consumer = Assert.Single(world.GetAllSystem.OfType<CombatAppendBuffSystem>());
        // 显式入战是同步入口，不消费分片邮箱；在独占测试世界直接切换订阅。
        consumer.Enabled = false;
        var error = Assert.Throws<InvalidOperationException>(() => runtime.CreateEncounter(owner, "encounter.qi-beast", 88));
        Assert.Equal($"战斗 Buff Tag {nameof(ICombatAppendBuff)} 未被消费。", error.Message);
        Assert.Empty(world.GetAllComponents<CombatEncounterComponent>());
        consumer.Enabled = true;
        var id = runtime.CreateEncounter(owner, "encounter.qi-beast", 88);
        var host = world.GetEntity(id)!.GetComponent<CombatEncounterComponent>()!;
        Assert.Equal(2, host.State.Player.BuffStacks("buff.ganlu"));
    }

    private static (EcsGameRuntime Runtime, Guid Owner) CreateRuntime(GameDataCatalog catalog, PlayerId id)
    {
        var at = DateTimeOffset.FromUnixTimeSeconds(1_800_000_000);
        var runtime = new EcsGameRuntime(catalog, at);
        var owner = runtime.CreatePlayer(PlayerAggregate.Create(id, AccountId.New(), "技能路由对照", at, catalog.Fingerprint));
        return (runtime, owner);
    }
}

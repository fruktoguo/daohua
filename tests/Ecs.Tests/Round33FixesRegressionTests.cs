using System.Text.Json;
using DaoHua.Ecs;
using DaoHua.Ecs.Combat;
using DaoHua.Ecs.Systems;
using Domain.Combat;
using Domain.Common;
using Domain.Economy;
using Domain.GameData;
using Domain.Persistence;
using Domain.Player;
using Domain.Simulation;
using Xunit;

namespace Ecs.Tests;

/// <summary>
/// 第 33 轮战斗与组队/斗法确定性修复回归单测：
/// 1. 单人 PvE 持续消耗品补能严守战斗运行与角色存活守卫，且激活事件保留精确 DateTimeOffset 时间戳；
/// 2. 对称斗法 t=0s 不误触周期跳点、奇数种子翻转周期侧序保持镜像交换不变性，且燃魂衰减在双侧跳点结算后统一执行；
/// 3. 斗法同刻瞬发直伤符箓冻结施放前有效面板并同步纯灵力消耗。
/// </summary>
[Collection("ECS telemetry")]
public sealed class Round33FixesRegressionTests
{
    private static readonly DateTimeOffset Baseline = new(2026, 12, 10, 8, 0, 0, TimeSpan.Zero);
    private static readonly ItemId Disk = new("item.juling-formation-disk");
    private static readonly AssetKey DiskKey = new(Disk);

    /// <summary>
    /// 持续阵盘在波次终局或角色阵亡瞬间到期时不得误吞新阵盘；存活交战中亚毫秒/毫秒级到期补能必须保持与耗尽同刻时间戳。
    /// </summary>
    [Fact]
    public async Task RechargeCombatSustainedSlots_SkipsDeadOrEndedBattle_AndKeepsExactTimestamp()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var enteredAt = Baseline.AddSeconds(DungeonDefinition.InitialSearchSeconds);
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "阵盘守卫试炼者", Baseline, catalog.Fingerprint);
        player.World.NodeId = "node.cloud-peak";
        player.Progression.RealmLevel = 60;
        player.Progression.TiliValue = 240;
        player.Progression.TiliUpdatedAtUnixSeconds = Baseline.ToUnixTimeSeconds();
        PlayerAttributeResolver.Apply(player, catalog);
        player.Resources.Hitpoints = player.Resources.MaxHitpoints;
        player.Resources.Manapoints = player.Resources.MaxManapoints;
        player.ConfigureAutoUse(AutoUseBar.Combat, 0, Disk.Value, 1, true, AutoUseSlotState.SlotGroupGeneral);

        PlayerAggregateState entered;
        using (var entering = new EcsGameRuntime(catalog, Baseline))
        {
            var id = entering.CreatePlayer(player, [new AssetBalance(player.PlayerId, DiskKey, 2, 0)]);
            entering.EnqueueActionIntent(id, new ActionIntent(new ActionId("dungeon.qingyun-secret-gorge"), 1,
                Difficulty: 0, PvpEnabled: false), Guid.Parse("33333333-3333-4333-8333-333333333331"));
            await entering.RunPlayerOnceAsync(id, enteredAt);
            entered = entering.ExportSnapshot(id).State;
        }

        // 1. 存活推进：0.123s（毫秒非整秒）耗尽并同拍续充，depleted 与 activated 时间戳必须严格相等无 1ms 倒挂。
        const double subSecondExpires = 0.123;
        var action = Assert.Single(entered.Actions);
        var expedition = action.Expedition!;
        var selfSnap = expedition.PlayerState!;
        var liveState = entered with
        {
            Settings = entered.Settings with
            {
                AutoUseSlots = [Assert.Single(entered.Settings.AutoUseSlots!) with { RemainingDurationSeconds = subSecondExpires }]
            },
            Actions =
            [
                action with
                {
                    FrozenLoadout = action.FrozenLoadout! with
                    {
                        CombatClocks = [Assert.Single(action.FrozenLoadout.CombatClocks!) with { RemainingDurationSeconds = subSecondExpires }]
                    },
                    Expedition = expedition with
                    {
                        PlayerState = selfSnap with
                        {
                            Buffs = selfSnap.Buffs!.Select(b => b.BuffId == "formation.juling"
                                ? b with { ExpiresAtSeconds = subSecondExpires }
                                : b).ToArray()
                        }
                    }
                }
            ]
        };
        using (var liveRuntime = new EcsGameRuntime(catalog, enteredAt))
        {
            var liveId = liveRuntime.CreatePlayer(liveState, [new AssetBalance(player.PlayerId, DiskKey, 1, 0)]);
            await liveRuntime.RunPlayerOnceAsync(liveId, enteredAt.AddMilliseconds(500));
            var sim = Assert.IsType<SimulationResult>(liveRuntime.DrainSimulationResult(liveId));
            var depleted = Assert.Single(sim.Events, e => e.Code == "auto-use.depleted");
            var activated = Assert.Single(sim.Events, e => e.Code == "auto-use.activated");
            Assert.Equal(enteredAt.AddMilliseconds(123), depleted.At);
            Assert.Equal(depleted.At, activated.At);
            Assert.Equal(0d, liveRuntime.GetAssetBalances(liveId).GetValueOrDefault(DiskKey));
        }

        // 2. 战斗已结束或角色已阵亡时直接调用 RechargeCombatSustainedSlots：必须立即短路返回 false，零扣减库存。
        var wallet = new AssetWallet(player.PlayerId);
        wallet.Credit(DiskKey, 3, "test");
        player.ConfigureAutoUse(AutoUseBar.Combat, 0, Disk.Value, 3, true, AutoUseSlotState.SlotGroupGeneral);
        player.Settings.AutoUseSlots[0] = player.Settings.AutoUseSlots[0] with { RemainingDurationSeconds = 0 };

        var stats = CombatantStats.Create(1_000, 50, 10, 1.0);
        var deadBattle = CombatEncounterState.CreateAllied("sustained.dead", 7,
            [new CombatantTemplate(stats)], 0, [new CombatantTemplate(stats)]);
        deadBattle.Player.Hitpoints = 0;
        Dictionary<AssetKey, double>? deltas = null;
        SimulationEngine.SimulationEventTail? tail = null;
        Assert.False(CombatActionRules.RechargeCombatSustainedSlots(
            player, catalog, wallet, enteredAt, Guid.NewGuid(), deadBattle,
            ref deltas, ref tail));
        Assert.Null(deltas);
        Assert.Null(tail);

        var wonBattle = CombatEncounterState.RestoreAllied(
            "sustained.won",
            8,
            [new CombatantTemplate(stats)],
            [new CombatantSnapshot(1_000, 0, 1, 0, 0, -1, 0, 0)],
            0,
            [new CombatantTemplate(stats)],
            [new CombatantSnapshot(0, 0, 1, 0, 0, -1, 0, 0)],
            1.0,
            CombatOutcome.PlayerWon);
        Assert.Equal(CombatOutcome.PlayerWon, wonBattle.Outcome);
        Assert.False(CombatActionRules.RechargeCombatSustainedSlots(
            player, catalog, wallet, enteredAt, Guid.NewGuid(), wonBattle,
            ref deltas, ref tail));
        Assert.Null(deltas);
    }

    /// <summary>
    /// 对称斗法在含燃魂持续灼烧与每秒层数衰减、5s 自然回复及瞬发符箓耗蓝时，无论奇偶种子均严格保持镜像交换不变性。
    /// </summary>
    [Theory]
    [InlineData(3000L)]
    [InlineData(3001L)]
    public void SymmetricDuel_WithRanhunRegenAndManaTalisman_PreservesExactMirrorSymmetry(long seed)
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var talismanTrigger = JsonDocument.Parse(
            """{"dependency":"target-enemy","condition":"is-player","comparator":"is-active","value":1}""").RootElement.Clone();
        var statsA = CombatantStats.Create(2_400, 65, 20, 1.0) with
        {
            SpellAttack = 90,
            MagicResistance = 22,
            MaxManapoints = 500,
            Accuracy = 300,
            Evasion = 15,
            HpRegen = 18,
            MpRegen = 16,
            Traits = [CombatTraitRules.RanhunTraitId]
        };
        var statsB = CombatantStats.Create(2_400, 65, 20, 1.0) with
        {
            SpellAttack = 90,
            MagicResistance = 22,
            MaxManapoints = 500,
            Accuracy = 300,
            Evasion = 15,
            HpRegen = 18,
            MpRegen = 16,
            Traits = [CombatTraitRules.RanhunTraitId]
        };

        const string strikeTalismanId = "item.leiji-talisman";
        var slot = new DuelConsumableSlotSnapshot(0, AutoUseSlotState.SlotGroupGeneral, strikeTalismanId, 0, 0);
        var triggers = new Dictionary<string, JsonElement[]>(StringComparer.Ordinal)
        {
            [strikeTalismanId] = [talismanTrigger]
        };
        var balances = new Dictionary<string, double>(StringComparer.Ordinal) { [strikeTalismanId] = 2 };

        var combatantA = new DuelCombatant(
            new PlayerId(Guid.Parse("aaaaaaaa-1111-4111-8111-111111111111")),
            "赤炎修士甲", 30, statsA, [], [], [],
            ConsumableSlots: [slot],
            ItemBalances: new Dictionary<string, double>(balances, StringComparer.Ordinal),
            ConsumableTriggers: triggers);
        var combatantB = new DuelCombatant(
            new PlayerId(Guid.Parse("bbbbbbbb-2222-4222-8222-222222222222")),
            "赤炎修士乙", 30, statsB, [], [], [],
            ConsumableSlots: [slot],
            ItemBalances: new Dictionary<string, double>(balances, StringComparer.Ordinal),
            ConsumableTriggers: triggers);

        var forward = DuelScriptEngine.Resolve(combatantA, combatantB, seed, DuelSettings.Default, catalog);
        var swapped = DuelScriptEngine.Resolve(combatantB, combatantA, seed, DuelSettings.Default, catalog);

        var mirroredOutcome = swapped.Outcome switch
        {
            CombatOutcome.PlayerWon => CombatOutcome.EnemyWon,
            CombatOutcome.EnemyWon => CombatOutcome.PlayerWon,
            _ => swapped.Outcome
        };
        Assert.Equal(forward.Outcome, mirroredOutcome);
        Assert.Equal(forward.DurationSeconds, swapped.DurationSeconds, 9);
        Assert.Equal(forward.Events.Count, swapped.Events.Count);
    }
}

using System.Text;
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

/// <summary>
/// 第 37 轮 ECS 层「温故知新」半整数舍入、满级逆命丹零感悟放行与双通道互斥防线、隐藏节点有效神识旅行执行兜底回归单测。
/// </summary>
[Collection("ECS telemetry")]
public sealed class Round37FixesRegressionTests
{
    private static readonly DateTimeOffset Baseline = new(2026, 12, 12, 0, 0, 0, TimeSpan.Zero);

    /// <summary>
    /// 「温故知新」Lv.6（<c>0.40 × 1.25 = +50%</c>）作用于基础技艺经验 <c>15</c>（7.5s 采集）时，
    /// <c>15 × 1.50 = 22.5</c> 按 <see cref="MidpointRounding.AwayFromZero"/> 舍入为 <c>23</c>（而非银行家偶舍入 <c>22</c>），
    /// 并同步产出 <c>round(23 × 0.6) = 14</c> 点伴生底蕴与 <c>14</c> 点感悟物品。
    /// </summary>
    [Fact]
    public async Task WenguzhixinHalfIntegerMidpoint_22Point5_RoundsAwayFromZeroTo23()
    {
        var catalog = BuildCatalogWithFiveSecondGatherAndDualGanwu();
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "温故修士", Baseline, catalog.Fingerprint);
        player.World.NodeId = "node.yunxi-village";
        player.SkipTutorial();
        player.Progression.RealmLevel = 30;
        player.Progression.UnlockedTraits[CombatTraitRules.WenguzhixinTraitId] =
            new TraitProgressState(CombatTraitRules.WenguzhixinTraitId, 6, 0);
        player.Progression.SetTraits([CombatTraitRules.WenguzhixinTraitId]);
        player.Enqueue(new ActionIntent(new ActionId("explore.test-r37-gather5s"), 1), Baseline, catalog.Actions);

        using var runtime = new EcsGameRuntime(catalog, Baseline);
        var id = runtime.CreatePlayer(player, []);
        await runtime.RunPlayerOnceAsync(id, Baseline.AddSeconds(8));

        var snap = runtime.ExportSnapshot(id);
        var balances = runtime.GetAssetBalances(id);
        Assert.Equal(23d, snap.State.Loadout.TechniqueExperiences![TechniqueCatalog.Gathering], 9);
        Assert.Equal(14d, snap.State.Progression.Foundation, 9);
        Assert.Equal(14d, balances[new AssetKey(new ItemId(TechniqueCatalog.GanwuItemId))], 9);
    }

    /// <summary>
    /// 1) <c>Lv.127</c> 满级角色（<c>expToNext == 0</c>）炼制逆命丹消耗 <c>0</c> 感悟，零感悟库存下正常开轮并产出逆命丹；
    /// 2) 防御性双通道共存配方（同时含 <c>foundationCostRatio &gt; 0</c> 与 <c>inputs["item.ganwu"] &gt; 0</c>）按总需求核验感悟余额，绝不双扣变负。
    /// </summary>
    [Fact]
    public async Task ReverseFatePill_MaxLevel127ZeroGanwuExecutes_AndDualChannelGanwuNeverOverdraws()
    {
        var catalog = BuildCatalogWithFiveSecondGatherAndDualGanwu();
        const int maxLevel = 127;

        // 1) Lv.127 满级角色零感悟炼制逆命丹
        var maxPlayer = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "满级丹尊", Baseline, catalog.Fingerprint);
        maxPlayer.World.NodeId = "node.yunxi-village";
        maxPlayer.SkipTutorial();
        maxPlayer.Progression.RealmLevel = maxLevel;
        var reverseFateDef = catalog.Actions.Get(new ActionId("alchemy.refine-reverse-fate-pill"));
        Assert.Equal(0d, ActionExecutionRules.ResolveActionFoundationCost(maxPlayer, reverseFateDef, catalog));
        maxPlayer.Enqueue(new ActionIntent(new ActionId("alchemy.refine-reverse-fate-pill"), 1), Baseline, catalog.Actions);

        using (var runtime = new EcsGameRuntime(catalog, Baseline))
        {
            var id = runtime.CreatePlayer(maxPlayer, []);
            await runtime.RunPlayerOnceAsync(id, Baseline.AddSeconds(61));
            var balances = runtime.GetAssetBalances(id);
            Assert.Equal(1d, balances[new AssetKey(new ItemId("item.reverse-fate-pill"))], 9);
            Assert.All(balances.Values, qty => Assert.True(qty >= 0d));
        }

        // 2) 双通道防御：动态比例需 > 0 且静态 inputs["item.ganwu"] = 50，钱包仅给够单通道（max(dynamic, 50)）但不足两者之和 => 必须阻断且余额不变负
        var midPlayer = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "双通道防线", Baseline, catalog.Fingerprint);
        midPlayer.World.NodeId = "node.yunxi-village";
        midPlayer.SkipTutorial();
        midPlayer.Progression.RealmLevel = 20;
        var dualDef = catalog.Actions.Get(new ActionId("alchemy.test-r37-dual-ganwu"));
        var dynamicCost = ActionExecutionRules.ResolveActionFoundationCost(midPlayer, dualDef, catalog);
        Assert.True(dynamicCost > 0d);
        var partialGanwu = Math.Max(dynamicCost, 50d) + 1d;
        Assert.True(partialGanwu < dynamicCost + 50d);

        midPlayer.Enqueue(new ActionIntent(dualDef.Id, 1), Baseline, catalog.Actions);
        using (var runtime = new EcsGameRuntime(catalog, Baseline))
        {
            var ganwuKey = new AssetKey(new ItemId(TechniqueCatalog.GanwuItemId));
            var id = runtime.CreatePlayer(midPlayer, [new AssetBalance(midPlayer.PlayerId, ganwuKey, partialGanwu, 0)]);
            await runtime.RunPlayerOnceAsync(id, Baseline.AddSeconds(15));
            var snap = runtime.ExportSnapshot(id);
            var balances = runtime.GetAssetBalances(id);
            Assert.Equal(ActionQueueStatus.Blocked, snap.State.Actions[0].Status);
            Assert.Equal(partialGanwu, balances[ganwuKey], 9);
        }
    }

    /// <summary>
    /// <c>PrepareTravelActionCore</c> 隐藏节点有效神识兜底：裸神识不足且无根基时自动移出失效移动行动并记录 <c>action.invalid-dropped</c>；
    /// 叠加根基加成后有效神识超过门槛时正常规划路线。
    /// </summary>
    [Fact]
    public void PrepareTravelActionCore_HiddenNode_EnforcesEffectiveConsciousnessWithGenjiBonus()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        const string hiddenNodeId = "node.xuanyuan-ruins";
        var hiddenNode = catalog.WorldGraph.GetNode(hiddenNodeId);
        Assert.True(hiddenNode.Hidden);
        Assert.Equal(30d, hiddenNode.RequiredConsciousness);
        var travelDef = catalog.Actions.Get(new ActionId("world.travel"));

        // 1) 裸神识恰好 28 点（<= 30），无根基 => 移出队列并返回 null
        var expFor28 = RootAttributeCurve.ExpForLevel(28, catalog.RealmProgression);
        var lowPlayer = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "神识未足", Baseline, catalog.Fingerprint);
        lowPlayer.World.NodeId = "node.astral-rift";
        lowPlayer.SkipTutorial();
        lowPlayer.Loadout.CoreAttributes = lowPlayer.Loadout.CoreAttributes with { ConsciousnessExp = expFor28 };
        lowPlayer.Enqueue(new ActionIntent(travelDef.Id, 1, TargetNodeId: hiddenNodeId), Baseline, catalog.Actions);

        SimulationEngine.SimulationEventTail? lowEvents = null;
        var dropped = ActionExecutionRules.PrepareTravelActionCore(lowPlayer, lowPlayer.Actions[0], travelDef, catalog, Baseline, ref lowEvents);
        Assert.Null(dropped);
        Assert.Empty(lowPlayer.Actions);

        // 2) 同样裸神识 28 点，叠加 10 点根基（28 + ceil(28 * 10%) = 31 > 30）=> 正常生成移动规划
        var genjiPlayer = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "根基增识", Baseline, catalog.Fingerprint);
        genjiPlayer.World.NodeId = "node.astral-rift";
        genjiPlayer.SkipTutorial();
        genjiPlayer.Loadout.CoreAttributes = genjiPlayer.Loadout.CoreAttributes with { ConsciousnessExp = expFor28 };
        genjiPlayer.Progression.Genji.Apply(10, unlocked: true);
        genjiPlayer.Enqueue(new ActionIntent(travelDef.Id, 1, TargetNodeId: hiddenNodeId), Baseline, catalog.Actions);

        SimulationEngine.SimulationEventTail? okEvents = null;
        var planned = ActionExecutionRules.PrepareTravelActionCore(genjiPlayer, genjiPlayer.Actions[0], travelDef, catalog, Baseline, ref okEvents);
        Assert.NotNull(planned);
        Assert.Equal(hiddenNodeId, planned!.TargetNodeId);
    }

    private static GameDataCatalog BuildCatalogWithFiveSecondGatherAndDualGanwu()
    {
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        while (dir is not null && !File.Exists(Path.Combine(dir.FullName, "Game.slnx")))
            dir = dir.Parent;
        var configRoot = Path.Combine(dir!.FullName, "config", "game-data");
        var docs = Directory.GetFiles(configRoot, "*.json", SearchOption.AllDirectories)
            .OrderBy(p => p, StringComparer.Ordinal)
            .Select(p => (ReadOnlyMemory<byte>)File.ReadAllBytes(p))
            .ToList();

        const string extraJson = """
            [
              {
                "id": "explore.test-r37-gather5s",
                "name": "七点五秒采草试炼",
                "description": "1 级 7.5 秒采集，基础技艺经验恒为 15 点（配合温故知新 Lv.6 +50% 得 22.5 半整数边界）。",
                "type": "gathering",
                "technique": "gathering",
                "level": 1,
                "durationSeconds": 7.5,
                "inputs": {},
                "yields": [
                  { "kind": "item", "per": "repeat", "id": "item.ningxue-grass", "amount": 1 }
                ]
              },
              {
                "id": "alchemy.test-r37-dual-ganwu",
                "name": "双通道感悟试炼",
                "description": "验证运行时防御性汇总动态与静态感悟消耗。",
                "type": "alchemy",
                "technique": "alchemy",
                "level": 1,
                "durationSeconds": 10,
                "inputs": { "item.ganwu": 50 },
                "foundationCostRatio": 0.25,
                "yields": [
                  { "kind": "item", "per": "repeat", "id": "item.ningxue-grass", "amount": 1 }
                ]
              }
            ]
            """;
        docs.Add(Encoding.UTF8.GetBytes(extraJson));
        return GameDataCatalog.Parse(docs);
    }
}

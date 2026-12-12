using DaoHua.Ecs;
using Domain.Common;
using Domain.Economy;
using Domain.GameData;
using Domain.Player;
using Xunit;

namespace Ecs.Tests;

/// <summary>
/// 炼丹底蕴成本通道（逆命丹）回归套件：配表 <c>foundationCostRatio</c> 与 Timed 行动的
/// 准入校验、单轮结算共用 <see cref="HeavenGateRules.ResolveFoundationCost"/> 同一口径。
/// 只验证真实不变量——底蕴不足被阻断、底蕴充足按 25% 扣减、比例 0 时行为完全不变。
/// </summary>
public sealed class EcsAlchemyFoundationCostTests
{
    private static readonly DateTimeOffset From = new(2026, 10, 22, 0, 0, 0, TimeSpan.Zero);
    private const string ActionIdValue = "alchemy.refine-reverse-fate-pill";
    private const string PillItemId = "item.reverse-fate-pill";
    private static readonly AssetKey GanwuKey = new(new ItemId(TechniqueCatalog.GanwuItemId));

    /// <summary>
    /// 真实配表链路：alchemy.json 的逆命丹配方必须解析出 25% 底蕴成本，
    /// 且其余炼丹行动一律为 0（未声明即不启用通道）。
    /// </summary>
    [Fact]
    public void EmbeddedReverseFatePillRecipeDeclaresFoundationCostAndOthersDoNot()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var action = catalog.Actions.Get(new ActionId(ActionIdValue));
        Assert.Equal(HeavenGateRules.ReverseFatePillFoundationRatio, action.FoundationCostRatio);
        Assert.Equal(HeavenGateRules.HeavenGateRealmLevel, action.Level);
        Assert.Equal(HeavenGateRules.HeavenGateRealmLevel, CraftingRecipeRules.ResolveRequiredRealmLevel(action, catalog));
        Assert.Equal(0, catalog.Actions.Get(new ActionId("alchemy.refine-qi-pill")).FoundationCostRatio);

        var zhujiAction = catalog.Actions.Get(new ActionId("alchemy.refine-zhuji-pill"));
        Assert.Equal(0, zhujiAction.FoundationCostRatio);
        Assert.True(zhujiAction.IsGanwuCostRecipe);
        Assert.Equal(GenjiRules.ZhujiPillGanwuCost, zhujiAction.Inputs[new ItemId(TechniqueCatalog.GanwuItemId)]);
        Assert.Equal(GenjiRules.ZhujiPillRecipeRealmLevel, zhujiAction.Level);
        Assert.Equal(GenjiRules.ZhujiPillRecipeRealmLevel, CraftingRecipeRules.ResolveRequiredRealmLevel(zhujiAction, catalog));
        Assert.Contains(zhujiAction.Yields, yield => yield.Kind == ActionYieldKind.Item
            && yield.Item == new ItemId(GenjiRules.ZhujiPillItemId) && yield.Amount == 1);
    }

    /// <summary>
    /// 筑基丹硬门槛：门槛前一档（<c>ZhujiPillRecipeRealmLevel - 1</c>，当前 Lv.30）即使感悟充足也不得借生活技艺提前炼制；
    /// 达到配表门槛等级（当前 Lv.31 筑基一层）后同一配方可正常产出。
    /// </summary>
    [Fact]
    public async Task ZhujiPillRecipeRequiresConfiguredRealmLevel()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var actionId = new ActionId("alchemy.refine-zhuji-pill");
        var pillKey = new AssetKey(new ItemId(GenjiRules.ZhujiPillItemId));

        var underLevel = CreatePlayer(catalog);
        underLevel.Progression.RealmLevel = GenjiRules.ZhujiPillRecipeRealmLevel - 1;
        underLevel.Progression.Foundation = 1e12;
        underLevel.Enqueue(new(actionId, 1), From, catalog.Actions);
        using var blockedRuntime = new EcsGameRuntime(catalog, From);
        var blockedId = blockedRuntime.CreatePlayer(underLevel.ExportState(), [new AssetBalance(underLevel.PlayerId, GanwuKey, 1e12, 1)]);
        await blockedRuntime.RunPlayerOnceAsync(blockedId, From.AddSeconds(70));
        var blocked = blockedRuntime.ExportSnapshot(blockedId);
        Assert.Equal(ActionQueueStatus.Blocked, blocked.State.Actions[0].Status);
        Assert.Equal(0, blocked.Assets.GetValueOrDefault(pillKey));
        Assert.Contains(blockedRuntime.DrainSimulationEvents(blockedId),
            entry => entry.Code == "action.blocked" && entry.Message.Contains("尚未达到该行动所需境界等级"));

        var shortRealm = CreatePlayer(catalog);
        shortRealm.Progression.RealmLevel = GenjiRules.ZhujiPillRecipeRealmLevel;
        shortRealm.Progression.Foundation = 0;
        shortRealm.Enqueue(new(actionId, 1), From, catalog.Actions);

        var foundationRealm = CreatePlayer(catalog);
        foundationRealm.Progression.RealmLevel = GenjiRules.ZhujiPillRecipeRealmLevel;
        foundationRealm.Progression.Foundation = 0;
        foundationRealm.Enqueue(new(actionId, 1), From, catalog.Actions);
        using var runtime = new EcsGameRuntime(catalog, From);
        // 1200 万感悟少 1 点时应被材料不足阻断
        var shortId = runtime.CreatePlayer(shortRealm.ExportState(), [new AssetBalance(shortRealm.PlayerId, GanwuKey, GenjiRules.ZhujiPillGanwuCost - 1, 1)]);
        await runtime.RunPlayerOnceAsync(shortId, From.AddSeconds(70));
        var shortSnapshot = runtime.ExportSnapshot(shortId);
        Assert.Equal(ActionQueueStatus.Blocked, shortSnapshot.State.Actions[0].Status);
        Assert.Equal(0, shortSnapshot.Assets.GetValueOrDefault(pillKey));

        // 恰好 1200 万感悟时可正常炼制并精准扣减 1200 万（伴生 60% 感悟产出另算）
        var id = runtime.CreatePlayer(foundationRealm.ExportState(), [new AssetBalance(foundationRealm.PlayerId, GanwuKey, GenjiRules.ZhujiPillGanwuCost, 1)]);
        await runtime.RunPlayerOnceAsync(id, From.AddSeconds(70));
        var snapshot = runtime.ExportSnapshot(id);
        Assert.Empty(snapshot.State.Actions);
        Assert.Equal(1, snapshot.Assets.GetValueOrDefault(pillKey));
        Assert.True(snapshot.Assets.GetValueOrDefault(GanwuKey) < GenjiRules.ZhujiPillGanwuCost);
    }

    /// <summary>
    /// 底蕴不足：队首逆命丹炼制行动被阻断，不产丹、不推进轮次，底蕴余额保持原值（不被扣成负数）。
    /// </summary>
    [Fact]
    public async Task InsufficientFoundationBlocksTheRecipeWithoutSideEffects()
    {
        var catalog = CreateCatalog(HeavenGateRules.ReverseFatePillFoundationRatio);
        // 削减后首段升级需求 50（配表 1000 × 5%），25% 感悟成本 = round(50 × 0.25) = 13。
        const double cost = 13;
        var player = CreatePlayer(catalog);
        // 即使底蕴极高，感悟不足也必须阻断（防止通过打坐快速产出丹药）
        player.Progression.Foundation = 1_000_000;
        player.Enqueue(new(new ActionId(ActionIdValue), 1), From, catalog.Actions);

        using var runtime = new EcsGameRuntime(catalog, From);
        var id = runtime.CreatePlayer(player.ExportState(), [new AssetBalance(player.PlayerId, GanwuKey, cost - 1, 1)]);
        var target = From.AddSeconds(10);
        await runtime.RunPlayerOnceAsync(id, target);

        var snapshot = runtime.ExportSnapshot(id);
        Assert.Equal(1_000_000, snapshot.State.Progression.Foundation);
        Assert.Equal(cost - 1, snapshot.Assets.GetValueOrDefault(GanwuKey));
        Assert.Equal(0, snapshot.State.Progression.CompletedActions);
        Assert.Equal(0, snapshot.State.Actions[0].CompletedRepeats);
        Assert.Equal(ActionQueueStatus.Blocked, snapshot.State.Actions[0].Status);
        Assert.Equal(0, snapshot.Assets.GetValueOrDefault(new AssetKey(new ItemId(PillItemId))));
        Assert.Contains(runtime.DrainSimulationEvents(id),
            entry => entry.Code == "action.blocked" && entry.Message.Contains("感悟不足"));
    }
    /// <summary>
    /// 境界门槛硬阻断：角色境界未达 18 级时，即使队列中存在逆命丹行动且底蕴充足，
    /// 也被硬阻断为 Blocked，不扣底蕴、不产出逆命丹。
    /// 达到 18 级后，底蕴充足时顺利解阻并炼出逆命丹。
    /// </summary>
    [Fact]
    public async Task UnderLevelPlayerCannotStartReverseFatePillRecipeEvenIfInQueue()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var player = CreatePlayer(catalog);
        // 1 级角色，给予超量底蕴
        player.Progression.Foundation = 10_000_000;
        player.Enqueue(new(new ActionId(ActionIdValue), 1), From, catalog.Actions);

        using var runtime = new EcsGameRuntime(catalog, From);
        var id = runtime.CreatePlayer(player.ExportState(), [new AssetBalance(player.PlayerId, GanwuKey, 10_000_000, 1)]);
        await runtime.RunPlayerOnceAsync(id, From.AddSeconds(10));

        var snapshot = runtime.ExportSnapshot(id);
        Assert.Equal(ActionQueueStatus.Blocked, snapshot.State.Actions[0].Status);
        Assert.Equal(0, snapshot.Assets.GetValueOrDefault(new AssetKey(new ItemId(PillItemId))));
        var events = runtime.DrainSimulationEvents(id);
        Assert.Contains(events, entry => entry.Code == "action.blocked" && entry.Message.Contains("尚未达到该行动所需境界等级"));

        // 达到 18 级后：顺利推进并产出逆命丹
        var player18 = CreatePlayer(catalog);
        player18.Progression.RealmLevel = HeavenGateRules.HeavenGateRealmLevel;
        player18.Progression.Foundation = 0;
        player18.Enqueue(new(new ActionId(ActionIdValue), 1), From, catalog.Actions);
        using var runtime18 = new EcsGameRuntime(catalog, From);
        var id18 = runtime18.CreatePlayer(player18.ExportState(), [new AssetBalance(player18.PlayerId, GanwuKey, 10_000_000, 1)]);
        await runtime18.RunPlayerOnceAsync(id18, From.AddSeconds(70));
        var snapshot18 = runtime18.ExportSnapshot(id18);
        Assert.Empty(snapshot18.State.Actions);
        Assert.Equal(1, snapshot18.Assets.GetValueOrDefault(new AssetKey(new ItemId(PillItemId))));
    }

    /// <summary>
    /// 底蕴充足：单轮结算按「当前升级所需修为 × 25%」扣除底蕴并产出 1 颗逆命丹，
    /// 随后按炼丹技艺完成授予等同技艺经验的伴生底蕴（CreateCatalog 1 级 1 秒行动 = 2 点），
    /// 两者共同构成本轮底蕴池净变动（Foundation - cost + techExp）。
    /// </summary>
    [Fact]
    public async Task SufficientFoundationDeductsTwentyFivePercentExactly()
    {
        var catalog = CreateCatalog(HeavenGateRules.ReverseFatePillFoundationRatio);
        // 削减后首段升级需求 50（配表 1000 × 5%），25% 感悟成本 = round(50 × 0.25) = 13。
        const double cost = 13;
        var expectedTechExp = TechniqueCatalog.ComputeTechniqueExperience(catalog, 1, 1);
        var expectedTechFoundation = TechniqueCatalog.ComputeTechniqueFoundationGain(expectedTechExp);
        var expectedTechGanwu = TechniqueCatalog.ComputeTechniqueGanwuGain(expectedTechExp);
        var player = CreatePlayer(catalog);
        player.Progression.Foundation = cost * 4;
        player.Enqueue(new(new ActionId(ActionIdValue), 1), From, catalog.Actions);

        using var runtime = new EcsGameRuntime(catalog, From);
        var id = runtime.CreatePlayer(player.ExportState(), [new AssetBalance(player.PlayerId, GanwuKey, cost * 4, 1)]);
        await runtime.RunPlayerOnceAsync(id, From.AddSeconds(10));

        var snapshot = runtime.ExportSnapshot(id);
        Assert.Empty(snapshot.State.Actions);
        Assert.Equal(1, snapshot.State.Progression.CompletedActions);
        // 底蕴不再被消耗，仅增加本轮 60% 伴生底蕴；感悟扣除 cost 并增加本轮 60% 伴生感悟
        Assert.Equal(cost * 4 + expectedTechFoundation, snapshot.State.Progression.Foundation, 6);
        Assert.Equal(cost * 4 - cost + expectedTechGanwu, snapshot.Assets.GetValueOrDefault(GanwuKey), 6);
        Assert.NotNull(snapshot.State.Loadout.TechniqueExperiences);
        Assert.Equal(expectedTechExp, snapshot.State.Loadout.TechniqueExperiences!["alchemy"], 6);
        Assert.Equal(1, snapshot.Assets.GetValueOrDefault(new AssetKey(new ItemId(PillItemId))));
    }

    /// <summary>
    /// 比例 0：底蕴为 0 也照常炼制并产出，不产生底蕴扣减，并正常获得炼丹技艺经验与等额伴生底蕴。
    /// 与同一配表的启用通道配方对照，只有比例差异决定是否阻断。
    /// </summary>
    [Fact]
    public async Task ZeroRatioRecipeLeavesFoundationUntouched()
    {
        var freeCatalog = CreateCatalog(0);
        Assert.Equal(0, freeCatalog.Actions.Get(new ActionId(ActionIdValue)).FoundationCostRatio);
        var expectedTechExp = TechniqueCatalog.ComputeTechniqueExperience(freeCatalog, 1, 1);
        var expectedTechFoundation = TechniqueCatalog.ComputeTechniqueFoundationGain(expectedTechExp);
        var expectedTechGanwu = TechniqueCatalog.ComputeTechniqueGanwuGain(expectedTechExp);
        var player = CreatePlayer(freeCatalog);
        player.Progression.Foundation = 0;
        player.Enqueue(new(new ActionId(ActionIdValue), 1), From, freeCatalog.Actions);
        // 对照种子必须在对局开始前取样：跑完后行动已出队，无法再复现同一队列。
        var seed = player.ExportState();

        using var runtime = new EcsGameRuntime(freeCatalog, From);
        var id = runtime.CreatePlayer(seed);
        await runtime.RunPlayerOnceAsync(id, From.AddSeconds(10));

        var snapshot = runtime.ExportSnapshot(id);
        Assert.Empty(snapshot.State.Actions);
        Assert.Equal(1, snapshot.State.Progression.CompletedActions);
        Assert.Equal(expectedTechFoundation, snapshot.State.Progression.Foundation, 6);
        Assert.Equal(expectedTechGanwu, snapshot.Assets.GetValueOrDefault(GanwuKey), 6);
        Assert.Equal(1, snapshot.Assets.GetValueOrDefault(new AssetKey(new ItemId(PillItemId))));

        // 对照：同一配方只把比例改为 25%，同样底蕴为 0 时被阻断。
        var paidCatalog = CreateCatalog(HeavenGateRules.ReverseFatePillFoundationRatio);
        using var paidRuntime = new EcsGameRuntime(paidCatalog, From);
        var paidId = paidRuntime.CreatePlayer(seed);
        await paidRuntime.RunPlayerOnceAsync(paidId, From.AddSeconds(10));
        var paid = paidRuntime.ExportSnapshot(paidId);
        Assert.Equal(0, paid.State.Progression.Foundation);
        Assert.Equal(0, paid.State.Progression.CompletedActions);
        Assert.Equal(ActionQueueStatus.Blocked, paid.State.Actions[0].Status);
    }

    /// <summary>
    /// 零底蕴成本行动（如引气入体、普通炼丹）即便遇到历史快照下溢带负底蕴（如 -3.55e-15），
    /// 准入与单轮完成结算也恒放行，绝对不报「底蕴不足」阻断，下溢自愈归零后正常累加本轮伴生底蕴。
    /// </summary>
    [Fact]
    public async Task ZeroRatioActionWithUnderflowFoundationStartsAndCompletesSuccessfully()
    {
        var freeCatalog = CreateCatalog(0);
        var expectedTechExp = TechniqueCatalog.ComputeTechniqueExperience(freeCatalog, 1, 1);
        var expectedTechFoundation = TechniqueCatalog.ComputeTechniqueFoundationGain(expectedTechExp);
        var player = CreatePlayer(freeCatalog);
        player.Enqueue(new(new ActionId(ActionIdValue), 1), From, freeCatalog.Actions);
        var seed = player.ExportState();
        // 模拟极端脏输入：Progression 持久化快照带着 -3.55e-15
        var dirtyState = seed with
        {
            Progression = seed.Progression with { Foundation = -3.552713678800501e-15 }
        };

        using var runtime = new EcsGameRuntime(freeCatalog, From);
        var id = runtime.CreatePlayer(dirtyState);
        await runtime.RunPlayerOnceAsync(id, From.AddSeconds(10));

        var snapshot = runtime.ExportSnapshot(id);
        Assert.Empty(snapshot.State.Actions);
        Assert.Equal(1, snapshot.State.Progression.CompletedActions);
        Assert.Equal(expectedTechFoundation, snapshot.State.Progression.Foundation, 6);
        Assert.Equal(1, snapshot.Assets.GetValueOrDefault(new AssetKey(new ItemId(PillItemId))));
        Assert.DoesNotContain(runtime.DrainSimulationEvents(id), entry => entry.Code == "action.blocked");
    }

    /// <summary>解析器口径：非数值/越界配置按 0 回落，缺省字段亦为 0。</summary>
    [Theory]
    [InlineData("0.25", 0.25)]
    [InlineData("0.05", 0.05)]
    [InlineData("1", 1)]
    [InlineData("0", 0)]
    [InlineData("\"0.25\"", 0)]
    [InlineData("-0.2", 0)]
    [InlineData("2", 0)]
    public void ParserAcceptsOnlyUnitIntervalRatios(string raw, double expected)
    {
        var header = System.Text.Encoding.UTF8.GetBytes("""
        {
          "contentVersion": "test",
          "realmProgression": { "expToNext": [1000, 1000], "lifespanYearsByTier": [80] }
        }
        """);
        var body = System.Text.Encoding.UTF8.GetBytes($$"""
        [
          { "id": "item.test-material", "name": "料", "description": "" },
          {
            "id": "alchemy.test-cost",
            "name": "测试丹",
            "type": "alchemy",
            "durationSeconds": 10,
            "foundationCostRatio": {{raw}},
            "inputs": {},
            "yields": [{ "kind": "item", "per": "repeat", "id": "item.test-material", "amount": 1 }]
          }
        ]
        """);
        var catalog = GameDataCatalog.Parse([header, body]);
        Assert.Equal(expected, catalog.Actions.Get(new ActionId("alchemy.test-cost")).FoundationCostRatio, 9);
    }

    /// <summary>
    /// 单配方测试目录：expToNext[1] = 1000，前 30 段线性削减后首段需求 50，
    /// 故 25% 底蕴成本的绝对值恒为 13；
    /// 炼丹配方无材料输入、只产 1 颗逆命丹，隔离出底蕴通道本身的行为。
    /// </summary>
    private static GameDataCatalog CreateCatalog(double foundationCostRatio)
    {
        var actions = new ActionCatalog([
            new(new ActionId(ActionIdValue), "逆命丹", ActionKind.Alchemy, 1,
                new Dictionary<ItemId, double>(),
                [new ActionYield(ActionYieldKind.Item, ActionYieldPeriod.PerRepeat, 1, new ItemId(PillItemId))],
                Technique: "alchemy",
                FoundationCostRatio: foundationCostRatio)
        ]);
        return new GameDataCatalog("test", "test", actions,
            items: new Dictionary<ItemId, ItemDefinition>
            {
                [new ItemId(PillItemId)] = new(new ItemId(PillItemId), "逆命丹", "", IsTradable: false)
            },
            realmProgression: new RealmProgressionCatalog([1000, 1000], [80]));
    }

    private static PlayerAggregate CreatePlayer(GameDataCatalog catalog)
    {
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "炼丹底蕴", From, catalog.Fingerprint);
        // 种子按「已断线存档」播种：装载规范化对持久化 Online 一律转离线。
        player.SetPresence(PresenceState.Offline, From);
        return player;
    }
}

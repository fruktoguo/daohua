using System.Text.Json;
using Domain.Common;
using Domain.GameData;
using Domain.World;
using Protocol;
using Xunit;

namespace Domain.Tests;

public sealed class DongfuAndLingtianRulesTests
{
    /// <summary>个人洞府开辟与搬迁成本、冷却与命名规则：不要求唯一，2~12 字，禁止命石刻印。</summary>
    [Fact]
    public void DongfuRules_ValidateCostsCooldownNamingAndMingshiBlock()
    {
        Assert.Equal(10_000d, DongfuRules.CreateSpiritStoneCost);
        Assert.Equal(1_000d, DongfuRules.CreateRefinedIronCost);
        Assert.Equal(5_000d, DongfuRules.RelocateSpiritStoneCost);
        Assert.Equal(86_400d, DongfuRules.RelocateCooldownSeconds);

        var playerId = Guid.NewGuid();
        var nodeId = DongfuRules.ResidenceNodeId(playerId);
        Assert.True(DongfuRules.TryResidenceId(nodeId, out var parsed));
        Assert.Equal(playerId, parsed);
        Assert.True(DongfuRules.IsResidenceNodeId(nodeId));
        Assert.True(DongfuRules.IsResidenceNodeId(ZongmenRules.ResidenceNodeId(Guid.NewGuid())));
        Assert.False(DongfuRules.IsResidenceNodeId("node.yunxi-village"));

        // 命名规范化（2~12 字，默认名 "{道号}的洞府"）
        Assert.Equal("清风的洞府", DongfuRules.DefaultName("清风"));
        Assert.Equal("青莲洞府", DongfuRules.NormalizeName("  青莲洞府  "));
        Assert.Throws<DomainException>(() => DongfuRules.NormalizeName("府"));
        Assert.Throws<DomainException>(() => DongfuRules.NormalizeName("一二三四五六七八九十甲乙丙"));

        // 24h 搬迁冷却计算
        var relocatedAt = new DateTimeOffset(2026, 12, 15, 0, 0, 0, TimeSpan.Zero);
        Assert.Equal(86_400L, DongfuRules.RelocateCooldownRemainingSeconds(relocatedAt, relocatedAt));
        Assert.Equal(3_600L, DongfuRules.RelocateCooldownRemainingSeconds(relocatedAt, relocatedAt.AddHours(23)));
        Assert.Equal(0L, DongfuRules.RelocateCooldownRemainingSeconds(relocatedAt, relocatedAt.AddHours(24)));
        Assert.Equal(0L, DongfuRules.RelocateCooldownRemainingSeconds(null, relocatedAt));

        // 命石禁止刻印洞府节点
        Assert.False(MingshiRules.IsInscribableNodeId(nodeId));
        Assert.True(MingshiRules.IsInscribableNodeId("node.yunxi-village"));
    }

    /// <summary>三域建筑消耗与效果：大地图 1×/1×、宗门 1/2 消耗 + 1/4 效果、洞府 1/4 消耗 + 1/4 效果且无拥挤，合并公式 world + max(zongmen, dongfu)。</summary>
    [Fact]
    public void NodeBuildingRules_EnforceMaterialDiscountsQuarterEffectAndThreeDomainStack()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var meditation = catalog.Buildings["building.meditation-circle"];
        var gathering = catalog.Buildings["building.gathering-tent"];
        var zongmenNode = ZongmenRules.ResidenceNodeId(Guid.NewGuid());
        var dongfuNode = DongfuRules.ResidenceNodeId(Guid.NewGuid());

        // 材料消耗：大地图 1× (15/10)、宗门 1/2 (7/5)、洞府 1/4 (3/2)
        var worldMats = NodeBuildingRules.RequiredMaterials(meditation, 1, "node.yunxi-village");
        var sectMats = NodeBuildingRules.RequiredMaterials(meditation, 1, zongmenNode);
        var dongfuMats = NodeBuildingRules.RequiredMaterials(meditation, 1, dongfuNode);
        Assert.Equal(15d, worldMats["item.ningxue-grass"]);
        Assert.Equal(10d, worldMats["item.morning-dew"]);
        Assert.Equal(7d, sectMats["item.ningxue-grass"]);
        Assert.Equal(5d, sectMats["item.morning-dew"]);
        Assert.Equal(3d, dongfuMats["item.ningxue-grass"]);
        Assert.Equal(2d, dongfuMats["item.morning-dew"]);

        // 洞府无拥挤衰减（恒 100% 满效，单人独享容量 1），宗门承载 ÷20，大地图原承载
        Assert.Equal(1d, NodeBuildingRules.CrowdEfficiency(1, 500, dongfuNode));
        Assert.Equal(1, NodeBuildingRules.CrowdCapacity(1, dongfuNode));
        Assert.Equal(5, NodeBuildingRules.CrowdCapacity(1, zongmenNode));

        // 宗门/洞府开放全部 11 座通用建筑（含采集建筑）+ 灵田；宗门多宗门大殿，洞府无大殿；公共节点排除大殿与灵田
        var sectBuildable = NodeBuildingRules.ResolveResidenceBuildableIds(zongmenNode, catalog.Buildings);
        var dongfuBuildable = NodeBuildingRules.ResolveResidenceBuildableIds(dongfuNode, catalog.Buildings);
        Assert.Contains("building.gathering-tent", sectBuildable);
        Assert.Contains("building.mining-workshop", sectBuildable);
        Assert.Contains(LingtianRules.BuildingId, sectBuildable);
        Assert.Contains(ZongmenRules.HallBuildingId, sectBuildable);
        Assert.Contains("building.gathering-tent", dongfuBuildable);
        Assert.Contains("building.mining-workshop", dongfuBuildable);
        Assert.Contains(LingtianRules.BuildingId, dongfuBuildable);
        Assert.DoesNotContain(ZongmenRules.HallBuildingId, dongfuBuildable);
        var publicBuildable = NodeBuildingRules.ResolveBuildableIds(
            JsonSerializer.SerializeToElement(new { buildableTemplate = "all" }), catalog.Buildings)!;
        Assert.DoesNotContain(LingtianRules.BuildingId, publicBuildable);
        Assert.DoesNotContain(ZongmenRules.HallBuildingId, publicBuildable);

        // 三域同锚点效果叠加：E_total = E_world + max(E_zongmen, E_dongfu)
        var now = 1_000_000d;
        var emptyMats = new Dictionary<string, double>();
        var worldStates = new[]
        {
            new NodeBuildingState(meditation.Id, 1, 0, 0, emptyMats), // +12%
        };
        var zongmenStates = new[]
        {
            new NodeBuildingState(meditation.Id, 5, 0, 0, emptyMats), // base 12% + 4*2% = 20% -> ×0.25 = 5%
            new NodeBuildingState(gathering.Id, 1, 0, 0, emptyMats),  // base 12% -> ×0.25 = 3%
        };
        var dongfuStates = new[]
        {
            new NodeBuildingState(meditation.Id, 1, 0, 0, emptyMats), // 12% × 0.25 = 3% (< 宗门 5%，取宗门)
            new NodeBuildingState(gathering.Id, 5, 0, 0, emptyMats),  // 20% × 0.25 = 5% (> 宗门 3%，取洞府)
        };
        var combined = NodeBuildingRules.AggregateCombinedEffects(
            worldStates, null, "node.yunxi-village",
            zongmenStates, null, zongmenNode,
            dongfuStates, dongfuNode,
            catalog.Buildings, now);
        Assert.Equal(0.12 + 0.05, combined.CultivationOutputRatio, 6);
        Assert.Equal(0.05, combined.GatheringSpeedRatio, 6);
    }

    /// <summary>灵田建筑消耗 1000×N² 不打折、排除灵石矿脉、开垦满额、2× 线性扩容、10 级 36h 回满与洞府优先扣池。</summary>
    [Fact]
    public void LingtianRules_EnforceSquareCostLinearExpansionHourlyRecoveryAndDongfuFirstDeduction()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var lingtian = catalog.Buildings[LingtianRules.BuildingId];
        var zongmenNode = ZongmenRules.ResidenceNodeId(Guid.NewGuid());
        var dongfuNode = DongfuRules.ResidenceNodeId(Guid.NewGuid());

        // 升级消耗：1000 × N² 蕴灵石，宗门与洞府均不套用折扣，无最大等级上限
        foreach (var (level, expected) in new[] { (1, 1_000d), (2, 4_000d), (3, 9_000d), (4, 16_000d), (15, 225_000d) })
        {
            Assert.Equal(expected, NodeBuildingRules.RequiredMaterials(lingtian, level, zongmenNode)[LingtianRules.YunlingStoneItemId]);
            Assert.Equal(expected, NodeBuildingRules.RequiredMaterials(lingtian, level, dongfuNode)[LingtianRules.YunlingStoneItemId]);
        }

        // 排除灵石矿脉，全部非货币采集/挖掘物合法
        var eligible = LingtianRules.EligibleCropsByItemId(catalog);
        Assert.DoesNotContain("currency.spirit-stone", eligible.Keys);
        Assert.True(eligible.TryGetValue("item.ningxue-grass", out var grassAction));
        Assert.Equal("explore.gather-ningxue-grass", grassAction!.Id.Value);
        Assert.True(eligible.TryGetValue("item.dark-iron", out var ironAction));
        Assert.Equal("explore.mine-dark-iron", ironAction!.Id.Value);
        Assert.True(eligible.Count >= 12);

        // 槽位容量与升级成本（目标容量 = 10,000×N，升级耗材 = 目标容量×2）
        Assert.Equal(10_000d, LingtianRules.SlotCapacity(1));
        Assert.Equal(20_000d, LingtianRules.SlotCapacity(2));
        Assert.Equal(30_000d, LingtianRules.SlotCapacity(3));
        Assert.Equal(10_000d, LingtianRules.PlantCost);
        Assert.Equal(40_000d, LingtianRules.SlotUpgradeCost(2));
        Assert.Equal(60_000d, LingtianRules.SlotUpgradeCost(3));

        // 恢复速度：基准 72h 回满，每级 +10%，Lv.10 为 2×（36h 回满）；离散每小时推进并保留余数
        Assert.Equal(72d, LingtianRules.FullRecoveryHours(0), 6);
        Assert.Equal(2d, LingtianRules.RecoverySpeedMultiplier(10), 6);
        Assert.Equal(36d, LingtianRules.FullRecoveryHours(10), 6);

        var t0 = 1_000_000d;
        var slot = new LingtianSlotState(0, "item.ningxue-grass", grassAction.Id.Value, 1, 0, 0, 0, t0);
        // 30 分钟不足 1 小时：不提前回复，锚点不变
        var (at30m, _, _, _) = LingtianRules.AdvanceSlot(slot, 10, t0 + 1800);
        Assert.Equal(0d, at30m.Stock, 6);
        Assert.Equal(t0, at30m.StockUpdatedAtUnixSeconds);
        // 1.5 小时：回复 1 小时份（10000 / 36），保留 0.5 小时余数
        var (at90m, _, hourly, _) = LingtianRules.AdvanceSlot(slot, 10, t0 + 5400);
        Assert.Equal(10_000d / 36d, hourly, 6);
        Assert.Equal(hourly, at90m.Stock, 6);
        Assert.Equal(t0 + 3600, at90m.StockUpdatedAtUnixSeconds);
        // 36 小时：正好满额 10,000
        var (at36h, _, _, _) = LingtianRules.AdvanceSlot(slot, 10, t0 + 36 * 3600);
        Assert.Equal(10_000d, at36h.Stock, 6);

        // 双池叠加 + 优先消耗洞府存量，耗尽后再扣宗门存量
        var pool = new PlayerLingtianPoolState(
            grassAction.Id.Value, "item.ningxue-grass",
            dongfuNode, 3, 10_000, 100, t0,
            zongmenNode, 5, 10_000, 100, t0);
        var (after1, total1, fromDongfu1, fromZongmen1) = pool.Consume(2, t0);
        Assert.Equal(2d, total1);
        Assert.Equal(2d, fromDongfu1);
        Assert.Equal(0d, fromZongmen1);
        Assert.Equal(1d, after1.DongfuStock);
        Assert.Equal(5d, after1.ZongmenStock);

        // 再扣 4：洞府剩 1 全扣完 + 宗门扣 3
        var (after2, total2, fromDongfu2, fromZongmen2) = after1.Consume(4, t0);
        Assert.Equal(4d, total2);
        Assert.Equal(1d, fromDongfu2);
        Assert.Equal(3d, fromZongmen2);
        Assert.Equal(0d, after2.DongfuStock);
        Assert.Equal(2d, after2.ZongmenStock);

        // 仅剩 2 却请求 3：按剩余 2 封顶扣完
        var (after3, total3, fromDongfu3, fromZongmen3) = after2.Consume(3, t0);
        Assert.Equal(2d, total3);
        Assert.Equal(0d, fromDongfu3);
        Assert.Equal(2d, fromZongmen3);
        Assert.Equal(0d, after3.ZongmenStock);
    }

    /// <summary>DongfuStateDto 与 ZongmenMemberDto.CanManageLingtian 的 camelCase 协议往返。</summary>
    [Fact]
    public void DongfuAndLingtianPermissionContracts_RoundTripCamelCase()
    {
        var dto = new DongfuStateDto(new DongfuDto(
            Guid.NewGuid().ToString("D"), "青莲洞府", "node.yunxi-village", "node.dongfu.abc", 1000, 2000, 3600));
        var json = JsonSerializer.Serialize(dto, ProtocolJson.Options);
        Assert.Contains("\"anchorNodeId\":\"node.yunxi-village\"", json);
        Assert.Contains("\"relocateCooldownRemainingSeconds\":3600", json);
        var restored = JsonSerializer.Deserialize<DongfuStateDto>(json, ProtocolJson.Options)!;
        Assert.Equal(dto.Dongfu, restored.Dongfu);

        var member = new ZongmenMemberDto("p1", "弟子", 4, true, PlayerPresenceStates.Online, null, CanManageLingtian: true);
        var memberJson = JsonSerializer.Serialize(member, ProtocolJson.Options);
        Assert.Contains("\"canManageLingtian\":true", memberJson);
        Assert.True(JsonSerializer.Deserialize<ZongmenMemberDto>(memberJson, ProtocolJson.Options)!.CanManageLingtian);
    }
}

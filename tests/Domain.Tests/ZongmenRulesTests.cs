using System.Text.Json;

namespace Domain.Tests;

public sealed class ZongmenRulesTests
{
    /// <summary>大殿首升基准不能影响公共建筑，且容量只按完工等级增加。</summary>
    [Fact]
    public void HallUsesFirstUpgradeMaterialBaselineAndOrdinaryConstructionCompletion()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var hall = catalog.Buildings[ZongmenRules.HallBuildingId];
        Assert.Equal(10000, NodeBuildingRules.RequiredMaterials(hall, 2)["item.refined-iron"]);
        Assert.Equal(11000, NodeBuildingRules.RequiredMaterials(hall, 3)["item.refined-iron"]);
        var publicBuilding = catalog.Buildings["building.meditation-circle"];
        Assert.Equal(Math.Floor(publicBuilding.Materials![0].Quantity * 1.1),
            NodeBuildingRules.RequiredMaterials(publicBuilding, 2)[publicBuilding.Materials[0].ItemId]);
        var state = new NodeBuildingState(hall.Id, 1, 2, 0, new Dictionary<string, double>());
        Assert.Equal(20, ZongmenRules.MemberCapacity(NodeBuildingRules.EffectiveLevel(state, hall, 1000)));
        state = state with { ContributedMaterials = NodeBuildingRules.RequiredMaterials(hall, 2) };
        Assert.Equal(25, ZongmenRules.MemberCapacity(NodeBuildingRules.EffectiveLevel(state, hall, 1000)));
        Assert.DoesNotContain(hall.Id, NodeBuildingRules.ResolveBuildableIds(
            JsonSerializer.SerializeToElement(new { buildableTemplate = "all" }), catalog.Buildings)!);
    }

    /// <summary>驻地差异化：普通建筑在宗门驻地节点材料减半、承载 ÷20；大殿不享受半价。</summary>
    [Fact]
    public void ResidenceBuildingsDiscountMaterialsAndCrowdCapacity()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var residenceNodeId = ZongmenRules.ResidenceNodeId(Guid.NewGuid());
        var meditation = catalog.Buildings["building.meditation-circle"];

        // 材料：驻地 ×0.5（15→7、10→5），公共节点保持原价，大殿豁免半价。
        Assert.Equal(7, NodeBuildingRules.RequiredMaterials(meditation, 1, residenceNodeId)["item.ningxue-grass"]);
        Assert.Equal(5, NodeBuildingRules.RequiredMaterials(meditation, 1, residenceNodeId)["item.morning-dew"]);
        Assert.Equal(15, NodeBuildingRules.RequiredMaterials(meditation, 1)["item.ningxue-grass"]);
        Assert.Equal(15, NodeBuildingRules.RequiredMaterials(meditation, 1, "node.yunxi-village")["item.ningxue-grass"]);
        var hall = catalog.Buildings[ZongmenRules.HallBuildingId];
        Assert.Equal(10000, NodeBuildingRules.RequiredMaterials(hall, 2, residenceNodeId)["item.refined-iron"]);

        // 承载：驻地整体 ÷20 取整（L1: 100→5、L11: 200→10），超载衰减公式不变。
        Assert.Equal(5, NodeBuildingRules.CrowdCapacity(1, residenceNodeId));
        Assert.Equal(10, NodeBuildingRules.CrowdCapacity(11, residenceNodeId));
        Assert.Equal(100, NodeBuildingRules.CrowdCapacity(1));
        Assert.Equal(0.9, NodeBuildingRules.CrowdEfficiency(1, 105, residenceNodeId), 6);
        Assert.Equal(1, NodeBuildingRules.CrowdEfficiency(1, 5, residenceNodeId));
    }

    /// <summary>唯一性规范化与前缀输入必须同时覆盖宽窄字符及非法长度。</summary>
    [Theory]
    [InlineData(" 青云宗 ", "青云宗")]
    [InlineData("ＡＢ宗", "AB宗")]
    public void NamesNormalizeBeforeUniqueness(string input, string expected)
    {
        Assert.Equal(expected, ZongmenRules.NormalizeName(input));
        Assert.Throws<DomainException>(() => ZongmenRules.NormalizePrefix("青云"));
        Assert.Throws<DomainException>(() => ZongmenRules.NormalizePrefix("A"));
        Assert.Equal("青", ZongmenRules.NormalizePrefix(" 青 "));
    }

    /// <summary>东域高坐标地图节点驻地偏移不得被钳位到 95，防止跨图坐标碰撞。</summary>
    [Fact]
    public void ResidenceCoordinatesPreserveHighMapOffsetsWithoutClamping()
    {
        Assert.Equal((26d, 71d), ZongmenRules.ResidenceCoordinates(20, 65));
        Assert.Equal((186d, 126d), ZongmenRules.ResidenceCoordinates(180, 120));
    }

    /// <summary>共享宗门读协议保持属性名及成员职位，防止前端解码单边偏移。</summary>
    [Fact]
    public void StateContractRoundTripsWithCamelCaseAndRoles()
    {
        var state = new ZongmenStateDto(new("id", "青云宗", "青", "leader", 0, "node.anchor", "node.private", 1, 20,
            [
                new("leader", "道友", 0, true, PlayerPresenceStates.Online, null),
                new("idle-member", "挂机道友", 4, false, PlayerPresenceStates.Idle, null),
                new("offline-member", "离线道友", 6, false, PlayerPresenceStates.Offline, 180_000),
            ], []), [new("z1", "玄剑宗", "玄", 5, 20, "node.anchor")], [], [new("z1", "玄剑宗", "me", "道友", "application")]);
        var json = JsonSerializer.Serialize(state, ProtocolJson.Options);
        Assert.Contains("\"anchorNodeId\":\"node.anchor\"", json);
        Assert.Contains("\"applications\"", json);
        Assert.Contains("\"presenceStatus\":\"idle\"", json);
        Assert.Contains("\"presenceStatus\":\"offline\"", json);
        Assert.Contains("\"offlineDurationSeconds\":180000", json);
        var restored = JsonSerializer.Deserialize<ZongmenStateDto>(json, ProtocolJson.Options)!;
        Assert.Equal(3, restored.Zongmen!.Members.Count);
        Assert.Equal(0, restored.Zongmen.Members[0].Role);
        Assert.Equal(PlayerPresenceStates.Online, restored.Zongmen.Members[0].PresenceStatus);
        Assert.Equal(PlayerPresenceStates.Idle, restored.Zongmen.Members[1].PresenceStatus);
        Assert.Null(restored.Zongmen.Members[1].OfflineDurationSeconds);
        Assert.Equal(PlayerPresenceStates.Offline, restored.Zongmen.Members[2].PresenceStatus);
        Assert.Equal(180_000L, restored.Zongmen.Members[2].OfflineDurationSeconds);
        Assert.Equal(state.Zongmen!.NodeId, restored.Zongmen.NodeId);
        Assert.Equal("node.anchor", Assert.Single(restored.Directory).AnchorNodeId);
        Assert.Equal("application", Assert.Single(restored.Applications).Kind);
    }

    /// <summary>UTF-8 文本净化器与宗门名称/前缀规范化：拦截 NUL、控制字符与孤立代理项，保留合法 Emoji 代理对与安全截断。</summary>
    [Fact]
    public void Utf8TextSanitizerAndZongmenRules_RejectOrStripNullControlAndLoneSurrogates()
    {
        const string validEmoji = "太初😀剑宗";
        Assert.False(Utf8TextSanitizer.ContainsControlOrLoneSurrogate(validEmoji));
        Assert.Equal(validEmoji, Utf8TextSanitizer.SanitizeSingleLine($"  {validEmoji}  "));

        var withNullAndLone = "青\0云\uD83D宗\uDE00\u0007";
        Assert.True(Utf8TextSanitizer.ContainsControlOrLoneSurrogate(withNullAndLone));
        Assert.Equal("青云宗", Utf8TextSanitizer.SanitizeSingleLine(withNullAndLone));

        var multiline = "第一行\r\n第二行\0\uD83D\t末";
        Assert.Equal("第一行\n第二行\t末", Utf8TextSanitizer.SanitizeMultiline(multiline));

        // "太初😀" 长度为 4（索引 2 为高代理项 \uD83D，索引 3 为低代理项 \uDE00）；在 maxChars=3 处截断必须回退到 2 避免劈裂代理对
        Assert.Equal("太初", Utf8TextSanitizer.TruncateSafe(validEmoji, 3));
        Assert.Equal("太初😀", Utf8TextSanitizer.TruncateSafe(validEmoji, 4));

        Assert.Throws<DomainException>(() => ZongmenRules.NormalizeName("青\0云宗"));
        Assert.Throws<DomainException>(() => ZongmenRules.NormalizeName("青云\uD83D宗"));
        Assert.Throws<DomainException>(() => ZongmenRules.NormalizePrefix("青\uD83D"));
    }
}

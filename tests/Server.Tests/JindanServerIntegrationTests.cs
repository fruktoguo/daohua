using System.Text.Json;
using Domain.Combat;
using Domain.Common;
using Domain.GameData;
using Domain.Persistence;
using Domain.Player;
using Protocol.Simulator;
using Server;
using Server.Clean;
using Server.Clean.Social;
using Xunit;

namespace Server.Tests;

/// <summary>
/// 金丹系统服务端协议映射、道行估值、战斗模拟器档案抓取与数据库版本契约集成测试（TASK-20261213-03）。
/// </summary>
public sealed class JindanServerIntegrationTests
{
    private static readonly GameDataCatalog Catalog = GameDataCatalog.LoadEmbedded();
    private static readonly DateTimeOffset BaseTime = new(2026, 12, 13, 12, 0, 0, TimeSpan.Zero);

    private static PlayerRuntimeSnapshot ToRuntimeSnapshot(PlayerAggregate player)
    {
        var state = player.ExportState();
        return new PlayerRuntimeSnapshot(
            state.PlayerId.Value,
            state.DisplayName,
            "player",
            state.StateVersion,
            BaseTime,
            state,
            1,
            []);
    }

    [Fact]
    public void SnapshotMapper_ProjectsJindanProgression_IndependentLayers_AndHongjunCapacity()
    {
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "快照修士", BaseTime, Catalog.Fingerprint);
        player.Progression.HeavenGate.Apply(
            new LinggenValues(100, 0, 0, 100, 0),
            new LinggenValues(100, 0, 0, 100, 0),
            entered: true,
            rerollCount: 0);
        player.Progression.RealmLevel = 42;
        player.RecordJindanTribulationClear(JindanRules.PathTianzhu, 9);
        player.RecordJindanTribulationClear(JindanRules.PathHongjun, 5);
        player.SelectJindanPath(JindanRules.PathTianzhu);

        var dto = ProtocolSnapshotMapper.ToSnapshot(ToRuntimeSnapshot(player), "test-account", Catalog);

        var progSection = Assert.Single(dto.Sections, s => s.Section == "progression");
        var progJson = JsonSerializer.SerializeToElement(progSection.Data, Protocol.ProtocolJson.Options);
        Assert.Equal(JindanRules.PathTianzhu, progJson.GetProperty("jindanActivePathId").GetString());
        Assert.Equal(9, progJson.GetProperty("jindanActiveGrade").GetInt32());
        Assert.Equal("丹成九品·天诛", progJson.GetProperty("jindanTitle").GetString());
        Assert.Equal(9, progJson.GetProperty("jindanMaxGrade").GetInt32());
        Assert.Equal(0, progJson.GetProperty("jindanExtraTraitCapacity").GetInt32());
        Assert.Equal(5, progJson.GetProperty("jindanPathGrades").GetProperty(JindanRules.PathHongjun).GetInt32());

        var combatSection = Assert.Single(dto.Sections, s => s.Section == "combat");
        var combatJson = JsonSerializer.SerializeToElement(combatSection.Data, Protocol.ProtocolJson.Options);
        var layers = combatJson.GetProperty("attributes").GetProperty("independentMultiplierLayers");
        Assert.Equal(2, layers.GetArrayLength());
        Assert.Equal("linggen", layers[0].GetProperty("sourceId").GetString());
        Assert.Equal("jindan", layers[1].GetProperty("sourceId").GetString());
        Assert.Equal(0.45d, layers[1].GetProperty("ratios").GetProperty("criticalChance").GetDouble(), 6);

        // 切至鸿钧五品：jindanExtraTraitCapacity 立即变为 10
        player.SelectJindanPath(JindanRules.PathHongjun);
        var dto2 = ProtocolSnapshotMapper.ToSnapshot(ToRuntimeSnapshot(player), "test-account", Catalog);
        var progJson2 = JsonSerializer.SerializeToElement(
            Assert.Single(dto2.Sections, s => s.Section == "progression").Data, Protocol.ProtocolJson.Options);
        Assert.Equal(10, progJson2.GetProperty("jindanExtraTraitCapacity").GetInt32());
        Assert.Equal("丹成五品·鸿钧", progJson2.GetProperty("jindanTitle").GetString());
    }

    [Fact]
    public void Fabao_ResourceOnlyDelta_PreservesLiveBalances_ButSimulatorStartsFresh()
    {
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "法宝快照", BaseTime, Catalog.Fingerprint);
        player.Progression.RealmLevel = 42;
        player.RecordJindanTribulationClear(JindanRules.PathXumi, 5);
        player.Progression.RealmLevel = 43;
        player.ConfigureFabao("item.fabao-zijinhulu", 35, 80, true, 20, Catalog);
        var full = ProtocolSnapshotMapper.ToSnapshot(ToRuntimeSnapshot(player), Catalog.Fingerprint, Catalog);
        Assert.Equal(20, full.Fabao.FabaoEnhancementLevel);
        Assert.Equal(FabaoRules.MaxMana("item.fabao-zijinhulu", 20, Catalog), full.Fabao.MaxFabaoMana);
        player.Resources.JindanMana = 19;
        player.Resources.FabaoMana = 710;
        var delta = ProtocolSnapshotMapper.BuildDelta(ToRuntimeSnapshot(player), Catalog.Fingerprint, Catalog,
            new HashSet<PlayerSectionKind> { PlayerSectionKind.Combat },
            full.Sections.ToDictionary(s => s.Section, s => s.Checksum), full.Assets, out _, out _);
        Assert.Equal(full.Fabao with { JindanMana = 19, FabaoMana = 710 }, delta.Fabao);
        Assert.DoesNotContain(delta.ChangedSections, section => section.Section == "loadout");
        var profile = SimulatorProfileCapture.Capture(player.ExportState(), [], Catalog);
        Assert.Equal(3, profile.FormatVersion);
        Assert.Equal(full.Fabao with { JindanMana = player.Resources.MaxManapoints * 2 }, profile.Fabao);
    }

    [Fact]
    public void SimulatorProfileCapture_PreservesJindanGradesAndActivePath()
    {
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "预演金丹", BaseTime, Catalog.Fingerprint);
        player.Progression.RealmLevel = 42;
        player.RecordJindanTribulationClear(JindanRules.PathXumi, 7);

        var profile = SimulatorProfileCapture.Capture(player.ExportState(), [], Catalog);
        var json = JsonSerializer.Serialize(profile, SimulatorJson.Options);
        var decoded = JsonSerializer.Deserialize<SimulatorProfileDto>(json, SimulatorJson.Options);
        Assert.NotNull(decoded);
        Assert.Equal(JindanRules.PathXumi, decoded!.JindanActivePathId);
        Assert.NotNull(decoded.JindanPathGrades);
        Assert.Equal(7, decoded.JindanPathGrades![JindanRules.PathXumi]);
    }

    [Fact]
    public void ValuationMath_IncludesHighestSingleJindanGradeUpTo45Points()
    {
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "道行试算", BaseTime, Catalog.Fingerprint);
        player.Progression.RealmLevel = 42;
        var baseState = player.ExportState();
        var baseVal = ValuationMath.ComputeDaohang(42, baseState.Progression, baseState.Loadout, Catalog);

        player.RecordJindanTribulationClear(JindanRules.PathQisha, 4);
        var s4 = player.ExportState();
        var grade4Val = ValuationMath.ComputeDaohang(42, s4.Progression, s4.Loadout, Catalog);
        Assert.Equal(baseVal.Total + 20d, grade4Val.Total, 6);

        // 第二条道途达九品，道行按最高单丹品阶（9 × 5 = 45）计分不叠加四品
        player.RecordJindanTribulationClear(JindanRules.PathTianzhu, 9);
        var s9 = player.ExportState();
        var grade9Val = ValuationMath.ComputeDaohang(42, s9.Progression, s9.Loadout, Catalog);
        Assert.Equal(baseVal.Total + 45d, grade9Val.Total, 6);
    }

    [Fact]
    public void SnapshotMapper_ProjectsSelectedPathAndPendingWaves_BeforeCondense()
    {
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "待凝修士", BaseTime, Catalog.Fingerprint);
        player.Progression.RealmLevel = 42;
        var cap42 = GenjiRules.ResolveEffectiveExpCap(
            42, player.Progression.HeavenGate.EffectiveValues, player.Progression.HeavenGate.Entered, Catalog.RealmProgression);
        player.Progression.Experience = cap42;
        player.ChooseJindanPath(JindanRules.PathTianzhu, Catalog.RealmProgression);
        player.RecordJindanPendingWave(JindanRules.PathTianzhu, 4);
        player.Progression.Jindan.RecordFailure();
        player.Progression.Experience = cap42 / 2;

        var dto = ProtocolSnapshotMapper.ToSnapshot(ToRuntimeSnapshot(player), "test-account", Catalog);
        var progJson = JsonSerializer.SerializeToElement(
            Assert.Single(dto.Sections, s => s.Section == "progression").Data, Protocol.ProtocolJson.Options);
        Assert.True(!progJson.TryGetProperty("jindanActivePathId", out var activeEl) || activeEl.ValueKind == JsonValueKind.Null);
        Assert.True(progJson.GetProperty("jindanHasStarted").GetBoolean());
        Assert.True(progJson.GetProperty("jindanCanTribulate").GetBoolean());
        Assert.Equal(1, progJson.GetProperty("jindanFailureStacks").GetDouble());
        Assert.Equal(JindanRules.PathTianzhu, progJson.GetProperty("jindanSelectedPathId").GetString());
        Assert.Equal(4, progJson.GetProperty("jindanPendingWaves").GetProperty(JindanRules.PathTianzhu).GetInt32());
        Assert.Equal(0, progJson.GetProperty("jindanActiveGrade").GetInt32());
        Assert.Equal(string.Empty, progJson.GetProperty("jindanTitle").GetString());

        player.CondenseJindan();
        var dto2 = ProtocolSnapshotMapper.ToSnapshot(ToRuntimeSnapshot(player), "test-account", Catalog);
        var progJson2 = JsonSerializer.SerializeToElement(
            Assert.Single(dto2.Sections, s => s.Section == "progression").Data, Protocol.ProtocolJson.Options);
        Assert.Equal(JindanRules.PathTianzhu, progJson2.GetProperty("jindanActivePathId").GetString());
        Assert.True(!progJson2.TryGetProperty("jindanSelectedPathId", out var selEl) || selEl.ValueKind == JsonValueKind.Null);
        Assert.Equal(4, progJson2.GetProperty("jindanActiveGrade").GetInt32());
        Assert.Equal("丹成四品·天诛", progJson2.GetProperty("jindanTitle").GetString());
    }

    [Fact]
    public void SchemaVersions_RequireReaderV76ForJindanPassiveChannels()
    {
        Assert.True(PostgresSchema.Version >= 111);
        Assert.True(SectionCodec.CurrentSchemaVersion >= 76);
        Assert.True(SectionCodec.MinReadableSchemaVersion >= 76);
        Assert.Contains("(111, now())", PostgresSchema.Sql, StringComparison.Ordinal);
        Assert.Contains("(93, now())", PostgresSchema.Sql, StringComparison.Ordinal);
        Assert.Contains($"({PostgresSchema.Version}, now())", PostgresSchema.Sql, StringComparison.Ordinal);
    }
}

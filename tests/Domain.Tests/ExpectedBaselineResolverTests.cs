using System.Text.Json;
using System.Text.Json.Nodes;
using Domain.Common;
using Domain.GameData;
using Xunit;

namespace Domain.Tests;

/// <summary>
/// 声明式模块化期望基准解析器门禁（TASK-20261213-01 / 总纲 §11.1.4.2）：
/// 验证 baselineModel 127 级展开精度、动态新增大境界模块热插拔（5 条注入通道）、
/// 模块独立开关隔离边界及非法配置快失败校验。
/// </summary>
public sealed class ExpectedBaselineResolverTests
{
    private static JsonElement LoadEmbeddedExpectedRoot()
    {
        var path = Path.Combine(AppContext.BaseDirectory, "config", "game-data", "expected-attributes.json");
        if (!File.Exists(path))
        {
            // 兼容不同运行工作目录，向上查找仓库根 config/game-data/expected-attributes.json
            var dir = new DirectoryInfo(AppContext.BaseDirectory);
            while (dir is not null)
            {
                var candidate = Path.Combine(dir.FullName, "config", "game-data", "expected-attributes.json");
                if (File.Exists(candidate))
                {
                    path = candidate;
                    break;
                }
                dir = dir.Parent;
            }
        }
        Assert.True(File.Exists(path), $"未找到 expected-attributes.json: {path}");
        using var doc = JsonDocument.Parse(File.ReadAllText(path));
        return doc.RootElement.Clone();
    }

    private static BaseAttributeCatalog LoadScaledBaseCatalog()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        Assert.NotNull(catalog.BaseAttributes);
        return catalog.BaseAttributes!;
    }

    /// <summary>嵌入目录经 baselineModel 动态解析的 127 级期望属性必须与 levelExpected 快照逐级对齐。</summary>
    [Fact]
    public void EmbeddedBaselineModel_MatchesAll127LevelExpectedSnapshots()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var expectedCatalog = catalog.ExpectedAttributes!;
        var root = LoadEmbeddedExpectedRoot();
        Assert.True(root.TryGetProperty("baselineModel", out var modelEl));
        Assert.True(root.TryGetProperty("levelExpected", out var levelListEl));

        var resolved = ExpectedBaselineResolver.Resolve(catalog.BaseAttributes!, modelEl);
        Assert.Equal(127, levelListEl.GetArrayLength());

        foreach (var entry in levelListEl.EnumerateArray())
        {
            var level = entry.GetProperty("level").GetInt32();
            var fe = entry.GetProperty("finalExpected");
            var actual = resolved.At(level);
            var fromCatalog = expectedCatalog.At(level);

            // 嵌入加载结果与独立求解结果完全一致
            Assert.Equal(actual.Hp, fromCatalog.Hp, 9);
            Assert.Equal(actual.Mp, fromCatalog.Mp, 9);
            Assert.Equal(actual.Ad, fromCatalog.Ad, 9);
            Assert.Equal(actual.Ap, fromCatalog.Ap, 9);

            // 与配表同步派生的取整快照逐项对齐
            Assert.InRange(Math.Abs(actual.Hp - fe.GetProperty("maxHitpoints").GetDouble()), 0, 1e-3);
            Assert.InRange(Math.Abs(actual.Mp - fe.GetProperty("maxManapoints").GetDouble()), 0, 1e-3);
            Assert.InRange(Math.Abs(actual.Ad - fe.GetProperty("physicalAttack").GetDouble()), 0, 1e-3);
            Assert.InRange(Math.Abs(actual.Ap - fe.GetProperty("magicAttack").GetDouble()), 0, 1e-3);
            Assert.InRange(Math.Abs(actual.Armor - fe.GetProperty("armor").GetDouble()), 0, 1e-3);
            Assert.InRange(Math.Abs(actual.Mr - fe.GetProperty("magicResistance").GetDouble()), 0, 1e-3);
            Assert.InRange(Math.Abs(actual.Acc - fe.GetProperty("accuracyRating").GetDouble()), 0, 1e-3);
            Assert.InRange(Math.Abs(actual.Eva - fe.GetProperty("evasionRating").GetDouble()), 0, 1e-3);
            Assert.InRange(Math.Abs(actual.Crit - fe.GetProperty("criticalRating").GetDouble()), 0, 1e-3);
            Assert.InRange(Math.Abs(actual.Cavoid - fe.GetProperty("criticalAvoidance").GetDouble()), 0, 1e-3);
            Assert.InRange(Math.Abs(actual.BreakPt - fe.GetProperty("breakRating").GetDouble()), 0, 1e-3);
            Assert.InRange(Math.Abs(actual.Parry - fe.GetProperty("parryRating").GetDouble()), 0, 1e-3);
            Assert.Equal(0, actual.HpRegen, 9);
            Assert.Equal(0, actual.MpRegen, 9);
        }
    }

    /// <summary>向 baselineModel.realmModules 动态追加新模块时，仅影响 unlockLevel 及以上等级，支持全部 5 条注入通道。</summary>
    [Theory]
    [InlineData("independentMult", 54, 25.0, 50.0)]
    [InlineData("outerRatioAdd", 54, 20.0, 40.0)]
    [InlineData("baseFlatAdd", 54, 5000.0, 10000.0)]
    [InlineData("rootBoostPct", 54, 10.0, 20.0)]
    [InlineData("buffRatioAdd", 54, 15.0, 30.0)]
    public void DynamicRealmModule_SupportsAllFiveChannelsWithoutTouchingLowerLevels(
        string channel, int unlockLevel, double startVal, double maxVal)
    {
        var scaledBase = LoadScaledBaseCatalog();
        var root = LoadEmbeddedExpectedRoot();
        var baseModelEl = root.GetProperty("baselineModel");
        var baseline = ExpectedBaselineResolver.Resolve(scaledBase, baseModelEl);

        var node = JsonNode.Parse(baseModelEl.GetRawText())!.AsObject();
        var modules = node["realmModules"]!.AsArray();
        modules.Add(new JsonObject
        {
            ["id"] = $"custom-{channel}",
            ["name"] = $"测试大境界({channel})",
            ["enabled"] = true,
            ["unlockLevel"] = unlockLevel,
            ["channel"] = channel,
            ["curve"] = "linear",
            ["startVal"] = startVal,
            ["maxVal"] = maxVal,
            ["capLevel"] = unlockLevel + 12,
            ["weights"] = new JsonObject
            {
                ["hp"] = 1.0,
                ["mp"] = 1.0,
                ["atk"] = 1.0,
                ["def"] = 1.0,
                ["duel"] = 1.0,
            }
        });

        using var patchedDoc = JsonDocument.Parse(node.ToJsonString());
        var expanded = ExpectedBaselineResolver.Resolve(scaledBase, patchedDoc.RootElement);

        // 解锁前等级严格不变
        var beforeBase = baseline.At(unlockLevel - 1);
        var beforeExp = expanded.At(unlockLevel - 1);
        Assert.Equal(beforeBase.Hp, beforeExp.Hp, 9);
        Assert.Equal(beforeBase.Ad, beforeExp.Ad, 9);
        Assert.Equal(beforeBase.Armor, beforeExp.Armor, 9);

        // 解锁等级与满额等级严格抬升
        var atUnlockBase = baseline.At(unlockLevel);
        var atUnlockExp = expanded.At(unlockLevel);
        Assert.True(atUnlockExp.Hp > atUnlockBase.Hp, $"通道 {channel} 在 Lv.{unlockLevel} 应抬升气血");
        Assert.True(atUnlockExp.Ad > atUnlockBase.Ad, $"通道 {channel} 在 Lv.{unlockLevel} 应抬升物攻");

        if (channel == "independentMult")
        {
            // 目录读取取整前，独立乘区按百分比点数生效，在满额等级（capLevel）恰好放大 (1 + maxVal / 100) 倍
            var atCapBase = baseline.Anchors[unlockLevel + 11];
            var atCapExp = expanded.Anchors[unlockLevel + 11];
            Assert.Equal(atCapBase.Hp * (1.0 + maxVal / 100.0), atCapExp.Hp, 6);
            Assert.Equal(atCapBase.Ad * (1.0 + maxVal / 100.0), atCapExp.Ad, 6);
        }
    }

    /// <summary>单独关闭五行灵根（Lv.18+）或筑基根基（Lv.30+）仅影响其解锁等级之后，低等级保持严格隔离。</summary>
    [Fact]
    public void ModuleToggles_IsolateUnlockLevelBoundaries()
    {
        var scaledBase = LoadScaledBaseCatalog();
        var root = LoadEmbeddedExpectedRoot();
        var baseModelEl = root.GetProperty("baselineModel");
        var baseline = ExpectedBaselineResolver.Resolve(scaledBase, baseModelEl);

        // 1. 关闭筑基根基（Lv.30+）：Lv.29 不变，Lv.30 显著下降
        var noGenjiNode = JsonNode.Parse(baseModelEl.GetRawText())!.AsObject();
        noGenjiNode["genji"]!["enabled"] = false;
        using (var doc = JsonDocument.Parse(noGenjiNode.ToJsonString()))
        {
            var resolved = ExpectedBaselineResolver.Resolve(scaledBase, doc.RootElement);
            Assert.Equal(baseline.At(29).Hp, resolved.At(29).Hp, 9);
            Assert.Equal(baseline.At(29).Ad, resolved.At(29).Ad, 9);
            Assert.True(resolved.At(30).Hp < baseline.At(30).Hp * 0.9);
            Assert.True(resolved.At(30).Ad < baseline.At(30).Ad * 0.9);
        }

        // 2. 关闭五行灵根（Lv.18+）：Lv.17 不变，Lv.18 显著下降
        var noLinggenNode = JsonNode.Parse(baseModelEl.GetRawText())!.AsObject();
        noLinggenNode["linggen"]!["enabled"] = false;
        using (var doc = JsonDocument.Parse(noLinggenNode.ToJsonString()))
        {
            var resolved = ExpectedBaselineResolver.Resolve(scaledBase, doc.RootElement);
            Assert.Equal(baseline.At(17).Hp, resolved.At(17).Hp, 9);
            Assert.Equal(baseline.At(17).Ad, resolved.At(17).Ad, 9);
            Assert.True(resolved.At(18).Hp < baseline.At(18).Hp * 0.95);
        }
    }

    /// <summary>非法通道名、非法曲线名或负数参数必须在装载期快失败抛出 DomainException。</summary>
    [Fact]
    public void InvalidBaselineModelConfig_ThrowsDomainException()
    {
        var scaledBase = LoadScaledBaseCatalog();
        var root = LoadEmbeddedExpectedRoot();
        var baseModelEl = root.GetProperty("baselineModel");

        // 1. 非法通道
        var badChannel = JsonNode.Parse(baseModelEl.GetRawText())!.AsObject();
        badChannel["realmModules"]!.AsArray().Add(new JsonObject
        {
            ["id"] = "bad-channel",
            ["enabled"] = true,
            ["unlockLevel"] = 42,
            ["channel"] = "unknownChannel",
            ["curve"] = "linear",
            ["startVal"] = 0.1,
            ["maxVal"] = 0.2,
            ["capLevel"] = 54
        });
        using (var doc = JsonDocument.Parse(badChannel.ToJsonString()))
        {
            Assert.Throws<DomainException>(() => ExpectedBaselineResolver.Resolve(scaledBase, doc.RootElement));
        }

        // 2. 非法曲线
        var badCurve = JsonNode.Parse(baseModelEl.GetRawText())!.AsObject();
        badCurve["realmModules"]!.AsArray().Add(new JsonObject
        {
            ["id"] = "bad-curve",
            ["enabled"] = true,
            ["unlockLevel"] = 42,
            ["channel"] = "independentMult",
            ["curve"] = "sinusoidal",
            ["startVal"] = 0.1,
            ["maxVal"] = 0.2,
            ["capLevel"] = 54
        });
        using (var doc = JsonDocument.Parse(badCurve.ToJsonString()))
        {
            Assert.Throws<DomainException>(() => ExpectedBaselineResolver.Resolve(scaledBase, doc.RootElement));
        }

        // 3. 负数参数
        var badNeg = JsonNode.Parse(baseModelEl.GetRawText())!.AsObject();
        badNeg["realmBase"]!["globalMult"] = -1.0;
        using (var doc = JsonDocument.Parse(badNeg.ToJsonString()))
        {
            Assert.Throws<DomainException>(() => ExpectedBaselineResolver.Resolve(scaledBase, doc.RootElement));
        }
    }
}

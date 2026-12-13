using System.Text.Json;
using Domain.Combat;
using Domain.Common;
using Domain.GameData;
using Xunit;

namespace Domain.Tests;

/// <summary>技能灵力消耗系数化与启动期动态美化取整回归测试（TASK-20261206-03 / 总纲 §7.7.2）。</summary>
public sealed class AbilityManaCostFactorTests
{
    [Theory]
    [InlineData(-5, 0)]
    [InlineData(0, 0)]
    [InlineData(3.78, 4)]
    [InlineData(4.49, 4)]
    [InlineData(5.0, 5)]
    [InlineData(8.8, 10)]
    [InlineData(71.4, 70)]
    [InlineData(82.6, 85)]
    [InlineData(184.1, 185)]
    [InlineData(556.4, 555)]
    [InlineData(765.1, 765)]
    [InlineData(997.4, 995)]
    [InlineData(1000, 1000)]
    [InlineData(1191.1, 1200)]
    [InlineData(2537.8, 2500)]
    [InlineData(12688.9, 13000)]
    [InlineData(47875.9, 48000)]
    [InlineData(211033.5, 210000)]
    [InlineData(1055167.5, 1100000)]
    public void RoundManaCost_MatchesPrettyRules(double raw, double expected)
    {
        Assert.Equal(expected, GameDataCatalog.RoundManaCost(raw), 9);
    }

    [Fact]
    public void EmbeddedCatalog_DynamicallyDerivesAllActiveAbilityManaCosts()
    {
        var catalog = GameDataCatalog.LoadEmbedded();

        var expected = new Dictionary<string, (double Factor, double ManaCost)>
        {
            // 按模块化期望基准（baselineModel）的 2% × manaCostFactor 动态推导并美化取整
            ["ability.palm-lightning"] = (1.5, 5),
            ["ability.heavy-slash"] = (4.0, 15),
            ["ability.ganlu"] = (8.0, 30),
            ["ability.blazing-blast"] = (3.0, 15),
            ["ability.taunt"] = (3.5, 35),
            ["ability.chain-strike"] = (1.0, 15),
            ["ability.gangqi-huti"] = (4.5, 105),
            ["ability.tide"] = (0.8, 20),
            ["ability.sui-gang"] = (0.0, 0),
            ["ability.lightning-attraction"] = (1.0, 50),
            ["ability.benglie"] = (0.0, 0),
            ["ability.qingping-melody"] = (2.0, 140),
            ["ability.pozhen-melody"] = (4.0, 285),
            ["ability.heavy-clouds"] = (1.0, 110),
            ["ability.star-piercer"] = (2.5, 520),
            ["ability.zhuoxin"] = (1.0, 240),
            ["ability.huoyan-fengbao"] = (2.0, 605),
            ["ability.pojun"] = (1.5, 455),
            ["ability.tianlei-po"] = (1.0, 340),
            ["ability.yueqian"] = (2.5, 855),
            ["ability.shangui-yao"] = (3.5, 1200),
            ["ability.tiangang-duanyue"] = (5.0, 1700),
            ["ability.zhanyu"] = (0.5, 245),
            ["ability.shunshan"] = (1.5, 735),
            ["ability.zhuiyue"] = (2.5, 2300),
            ["ability.jinghong"] = (1.0, 1100),
            ["ability.huanxisha"] = (3.0, 3600),
            ["ability.fuyue"] = (1.5, 2300),
            ["ability.guixu"] = (1.5, 2500),
            ["ability.jingzhe"] = (1.0, 1700),
            ["ability.leijie"] = (20.0, 55000),
            ["ability.yuhuo-zhiwang"] = (10.0, 28000),
            ["ability.shuangji-yin"] = (1.0, 2800),
            ["ability.shuangji-yang"] = (1.0, 2800),
        };

        var activeCount = 0;
        var monsterOnlyCount = 0;
        foreach (var (id, ability) in catalog.Abilities)
        {
            if (JsonRead.Text(ability, "discipline") == "internal") continue;
            if (ability.TryGetProperty("monsterOnly", out var monsterOnlyEl) && monsterOnlyEl.ValueKind == JsonValueKind.True)
            {
                // 怪物/天劫专属主动技（如五阶天劫雷技）不走玩家可学秘籍锚点表，校验其 0 蓝耗约定
                monsterOnlyCount++;
                Assert.Equal(0d, JsonRead.Number(ability, "manaCostFactor"), 9);
                Assert.Equal(0d, JsonRead.Number(ability, "manaCost"), 9);
                continue;
            }
            activeCount++;
            Assert.True(expected.TryGetValue(id, out var spec), $"未收录主动技能 {id}");
            Assert.Equal(spec.Factor, JsonRead.Number(ability, "manaCostFactor"), 9);
            Assert.Equal(spec.ManaCost, JsonRead.Number(ability, "manaCost"), 9);
        }

        Assert.Equal(expected.Count, activeCount);
        Assert.Equal(5, monsterOnlyCount);
    }

    [Fact]
    public void DynamicDerivation_FollowsExpectedManaBaselineChanges()
    {
        // 当期望灵力锚点调整时，同一 manaCostFactor 自动动态重算并保留两位有效数字（>=1000）
        var expectedAttrs = new BaseAttributeCatalog([
            new BaseAttributeAnchor(1, 100, 1000, 10, 10, 10, 10, 1, 1, 1, 1, 1, 1, 0, 0),
            new BaseAttributeAnchor(42, 20000, 100000, 100, 100, 100, 100, 10, 10, 10, 10, 10, 10, 0, 0),
        ]);
        using var tomeDoc = JsonDocument.Parse("""{"id":"item.tome.test-ult","level":42}""");
        using var abilityDoc = JsonDocument.Parse("""
            {
              "id": "ability.test-ult",
              "name": "测试大招",
              "category": "spell",
              "element": "fire",
              "discipline": "spell",
              "cooldownMilliseconds": 30000,
              "castMilliseconds": 5000,
              "damageRatio": 2.0,
              "flatDamage": 100,
              "manaCostFactor": 5.0
            }
            """);
        var catalog = new GameDataCatalog(
            "test",
            "fp-test",
            ActionCatalog.Default,
            rawItems: new Dictionary<string, JsonElement> { ["item.tome.test-ult"] = tomeDoc.RootElement.Clone() },
            expectedAttributes: expectedAttrs,
            abilities: new Dictionary<string, JsonElement> { ["ability.test-ult"] = abilityDoc.RootElement.Clone() });

        // 100000 × 2% × 5.0 = 10000
        Assert.Equal(10000, JsonRead.Number(catalog.Abilities["ability.test-ult"], "manaCost"), 9);
    }

    [Fact]
    public void NegativeManaCostFactor_IsRejectedOnLoad()
    {
        using var abilityDoc = JsonDocument.Parse("""
            {
              "id": "ability.bad",
              "name": "非法消耗",
              "category": "spell",
              "element": "none",
              "discipline": "spell",
              "cooldownMilliseconds": 5000,
              "castMilliseconds": 1000,
              "damageRatio": 1.0,
              "manaCostFactor": -0.5
            }
            """);
        Assert.Throws<DomainException>(() => new GameDataCatalog(
            "test",
            "fp-bad",
            ActionCatalog.Default,
            abilities: new Dictionary<string, JsonElement> { ["ability.bad"] = abilityDoc.RootElement.Clone() }));
    }

    [Theory]
    [InlineData(1e308)]
    [InlineData(9.99e306)]
    public void OverflowingManaCostFactor_IsRejectedInsteadOfZeroing(double factor)
    {
        var expectedAttrs = new BaseAttributeCatalog([
            new BaseAttributeAnchor(1, 100, 1000, 10, 10, 10, 10, 1, 1, 1, 1, 1, 1, 0, 0),
        ]);
        using var abilityDoc = JsonDocument.Parse($$"""
            {
              "id": "ability.overflow",
              "name": "溢出测试",
              "category": "spell",
              "element": "none",
              "discipline": "spell",
              "cooldownMilliseconds": 5000,
              "castMilliseconds": 1000,
              "damageRatio": 1.0,
              "manaCostFactor": {{factor.ToString("R", System.Globalization.CultureInfo.InvariantCulture)}}
            }
            """);
        Assert.Throws<DomainException>(() => new GameDataCatalog(
            "test",
            "fp-overflow",
            ActionCatalog.Default,
            expectedAttributes: expectedAttrs,
            abilities: new Dictionary<string, JsonElement> { ["ability.overflow"] = abilityDoc.RootElement.Clone() }));
    }

    [Fact]
    public void InternalAbility_WithManaCostOrFactor_IsRejectedByValidateAbility()
    {
        using var doc = JsonDocument.Parse("""
            {
              "id": "ability.bad-internal",
              "name": "非法心法",
              "discipline": "internal",
              "manaCostFactor": 1.0
            }
            """);
        Assert.Throws<DomainException>(() => SkillTriggerEvaluator.ValidateAbility(doc.RootElement));
    }

    [Fact]
    public void JsonRead_NonNumericToken_FallsBackInsteadOfThrowing()
    {
        using var doc = JsonDocument.Parse("""{"numStr":"123","numNull":null,"intObj":{}}""");
        Assert.Equal(7.5, JsonRead.Number(doc.RootElement, "numStr", 7.5));
        Assert.Equal(0, JsonRead.Number(doc.RootElement, "numNull", 0));
        Assert.Equal(42, JsonRead.Integer(doc.RootElement, "intObj", 42));
    }
}

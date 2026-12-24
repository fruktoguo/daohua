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
    [InlineData(4.5, 5)]
    [InlineData(8.8, 9)]
    [InlineData(184.1, 184)]
    [InlineData(556.4, 556)]
    [InlineData(999.5, 1000)]
    [InlineData(1000, 1000)]
    [InlineData(1005, 1010)]
    [InlineData(1191.1, 1190)]
    [InlineData(2537.8, 2540)]
    [InlineData(12688.9, 12700)]
    [InlineData(47875.9, 47900)]
    [InlineData(211033.5, 211000)]
    [InlineData(1055167.5, 1060000)]
    [InlineData(5970315790000d, 5970000000000d)]
    public void GameNumber_RoundsToThreeSignificantDigitsOrUnits(double raw, double expected)
    {
        Assert.Equal(expected, GameNumber.Round(raw), 9);
    }

    [Fact]
    public void EmbeddedCatalog_DynamicallyDerivesAllActiveAbilityManaCosts()
    {
        var catalog = GameDataCatalog.LoadEmbedded();

        var expected = new Dictionary<string, (double Factor, double ManaCost)>
        {
            // 按模块化期望基准（baselineModel）的 2% × manaCostFactor 动态推导并美化取整
            ["ability.palm-lightning"] = (1.5, 6),
            ["ability.heavy-slash"] = (4.0, 16),
            ["ability.ganlu"] = (8.0, 31),
            ["ability.blazing-blast"] = (3.0, 17),
            ["ability.taunt"] = (3.5, 34),
            ["ability.chain-strike"] = (1.0, 17),
            ["ability.gangqi-huti"] = (4.5, 106),
            ["ability.tide"] = (0.8, 22),
            ["ability.sui-gang"] = (0.0, 0),
            ["ability.lightning-attraction"] = (1.0, 48),
            ["ability.benglie"] = (0.0, 0),
            ["ability.qingping-melody"] = (1.0, 71),
            ["ability.pozhen-melody"] = (2.0, 142),
            ["ability.heavy-clouds"] = (0.5, 55),
            ["ability.star-piercer"] = (1.25, 260),
            ["ability.zhuoxin"] = (0.5, 119),
            ["ability.huoyan-fengbao"] = (1.0, 304),
            ["ability.pojun"] = (0.75, 228),
            ["ability.tianlei-po"] = (0.5, 171),
            ["ability.yueqian"] = (1.25, 428),
            ["ability.shangui-yao"] = (1.75, 599),
            ["ability.tiangang-duanyue"] = (2.5, 855),
            ["ability.zhanyu"] = (0.25, 123),
            ["ability.shunshan"] = (0.75, 369),
            ["ability.zhuiyue"] = (1.25, 1170),
            ["ability.jinghong"] = (0.5, 528),
            ["ability.huanxisha"] = (1.5, 1780),
            ["ability.fuyue"] = (0.75, 1140),
            ["ability.guixu"] = (0.75, 1270),
            ["ability.jingzhe"] = (0.5, 845),
            ["ability.leijie"] = (5.0, 13800),
            ["ability.yuhuo-zhiwang"] = (2.5, 6900),
            ["ability.shuangji-yin"] = (0.5, 1380),
            ["ability.shuangji-yang"] = (0.5, 1380),
            ["ability.fenchaoshi"] = (0.5, 1650),
            ["ability.huanchaojia"] = (2, 6600),
            ["ability.weihaijue"] = (1, 3700),
            ["ability.zhaohaijue"] = (1, 3700),
            ["ability.jieliuzhan"] = (1.5, 6990),
            ["ability.guilanyin"] = (1.5, 6990),
            ["ability.chenbeizhang"] = (2.5, 12900),
            ["ability.fuhai"] = (4, 41000),
            ["ability.zhuyingjue"] = (1, 6420),
            ["ability.mingmuzhou"] = (1, 6420),
            ["ability.sanhua"] = (1.5, 10600),
            ["ability.liejiahou"] = (1.5, 11600),
            ["ability.xuandengyin"] = (1.5, 11600),
            ["ability.zhaoyingya"] = (2, 17200),
            ["ability.fenshenjue"] = (0, 0),
            ["ability.tunri"] = (0, 0),
            ["ability.duanlangzhan"] = (1.5, 5550),
            ["ability.zhuifengwulianzhan"] = (2, 9320),
            ["ability.lipihuashan"] = (3, 17100),
            ["ability.wanjianguizong"] = (5, 51200),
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
        Assert.Equal(6, monsterOnlyCount);
    }

    [Fact]
    public void DynamicDerivation_FollowsExpectedManaBaselineChanges()
    {
        // 当期望灵力锚点调整时，同一 manaCostFactor 自动动态重算并保留三位有效数字（>=1000）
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
    public void SupportAbility_RejectsOffensivePayloadThatWouldBypassShieldGrant()
    {
        var ability = JsonSerializer.SerializeToElement(new
        {
            id = "ability.guilanyin", category = "spell", element = "water",
            targetType = "lowestHitpointsAlly", castMilliseconds = 1000, ranhunBaseStacks = 1
        });
        Assert.Throws<DomainException>(() => SkillTriggerEvaluator.ValidateAbility(ability));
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

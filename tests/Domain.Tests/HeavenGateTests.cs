using System.Text.Json;
using Domain.Persistence;

namespace Domain.Tests;

/// <summary>
/// 开天门与五行灵根回归：覆盖叩天门突破前置、抽取与分配守恒、改命成本曲线与乘区语义。
/// 只断言真实业务不变量，不重复验证同一实现细节。
/// </summary>
public sealed class HeavenGateTests
{
    private static readonly DateTimeOffset Baseline = new(2026, 1, 1, 0, 0, 0, TimeSpan.Zero);
    private static readonly RealmProgressionCatalog Realm = RealmProgressionCatalog.Parse(
        JsonDocument.Parse("""{"expToNext":[100,100,100,100,100,100,100,100,100,100,100,100,100,100,100,100,100,800000,100,100],"lifespanYearsByTier":[100,120,140,160,180,200,220,240,260,280,300,320]}""").RootElement);

    /// <summary>
    /// 叩天门满修为但未入天门时，突破必须被阻断并提示先开天门取得灵根。
    /// </summary>
    [Fact]
    public void BreakthroughAtHeavenGateRealmRequiresEnteringGate()
    {
        var player = CreatePlayerAt(HeavenGateRules.HeavenGateRealmLevel);
        player.Progression.Experience = Realm.ExpCapFor(HeavenGateRules.HeavenGateRealmLevel);

        var error = Assert.Throws<DomainException>(() => player.Breakthrough(Realm));
        Assert.Contains("叩开天门", error.Message, StringComparison.Ordinal);

        // 入天门后同一状态可以正常突破：灵根是前置而非永久封禁。
        // 五系齐全 → 灵根乘区 3.0（§7.7.5.1），瓶颈同步放大，需补足到乘区后瓶颈。
        player.Progression.HeavenGate.Apply(
            new LinggenValues(60, 60, 60, 60, 60),
            new LinggenValues(60, 60, 60, 60, 60),
            entered: true,
            rerollCount: 0);
        player.Progression.Experience = Realm.ExpCapFor(HeavenGateRules.HeavenGateRealmLevel) * 3;
        player.Breakthrough(Realm);
        Assert.Equal(HeavenGateRules.HeavenGateRealmLevel + 1, player.Progression.RealmLevel);
    }

    /// <summary>
    /// 开天门抽取的总值落在配表区间内，且单系不超过单轴上界；同种子结果逐位一致。
    /// </summary>
    [Fact]
    public void RollIsDeterministicAndWithinConfiguredBounds()
    {
        var first = HeavenGateRules.Roll(20261022L);
        var again = HeavenGateRules.Roll(20261022L);

        Assert.Equal(first, again);
        Assert.InRange(first.Total, HeavenGateRules.RollTotalMin, HeavenGateRules.RollTotalMax);
        Assert.True(first.IsValid);
        Assert.All(
            new[] { first.Metal, first.Wood, first.Water, first.Fire, first.Earth },
            points => Assert.InRange(points, 0, HeavenGateRules.RollAxisCap));
    }
    /// <summary>
    /// 开天门总值期望随改命次数成长（0 次在 100 左右、40 次在高位且能随出 500 满值）。
    /// </summary>
    [Fact]
    public void RollGrowsExpectationWithRerollCountAndCanReachFull500()
    {
        var sampleCount = 2000;
        var sum0 = 0.0;
        for (var i = 0; i < sampleCount; i++)
        {
            sum0 += HeavenGateRules.Roll(i * 10007L, 0).Total;
        }
        var avg0 = sum0 / sampleCount;
        // 初始期望 180 左右（容许合理统计波动 165~195）
        Assert.InRange(avg0, 165.0, 195.0);

        var sum40 = 0.0;
        var hit500 = false;
        for (var i = 0; i < sampleCount; i++)
        {
            var res = HeavenGateRules.Roll(i * 10007L, 40);
            sum40 += res.Total;
            if (res.Total == 500)
            {
                hit500 = true;
                Assert.Equal(5, res.EffectiveCount);
                Assert.Equal(100, res.Metal);
                Assert.Equal(100, res.Wood);
                Assert.Equal(100, res.Water);
                Assert.Equal(100, res.Fire);
                Assert.Equal(100, res.Earth);
            }
        }
        var avg40 = sum40 / sampleCount;
        // 改命 40 次后期望大幅提升至 480 以上，且能抽中五系 500 满值
        Assert.True(avg40 > 480.0, $"改命 40 次均值应 > 480，实际为 {avg40}");
        Assert.True(hit500, "改命 40 次在 2000 样本中应能命中 500 满值");
    }

    /// <summary>
    /// 无论随机总点数多少，活跃灵根条数 N 必须严格受容量下限约束且总和严格等于抽样总值。
    /// </summary>
    [Fact]
    public void RollActiveRootCountRespectsCapacityBoundaries()
    {
        for (var i = 0; i < 2000; i++)
        {
            var roll = HeavenGateRules.Roll(i * 99991L + 17L, i % 45);
            var total = roll.Total;
            var activeCount = roll.EffectiveCount;

            Assert.InRange(total, HeavenGateRules.RollTotalMin, HeavenGateRules.RollTotalMax);
            var expectedMinCount = Math.Max(1, (total + HeavenGateRules.RollAxisCap - 1) / HeavenGateRules.RollAxisCap);
            var expectedMaxCount = Math.Min(5, total);

            Assert.InRange(activeCount, expectedMinCount, expectedMaxCount);
            Assert.Equal(total, roll.Metal + roll.Wood + roll.Water + roll.Fire + roll.Earth);
            Assert.All(
                new[] { roll.Metal, roll.Wood, roll.Water, roll.Fire, roll.Earth },
                p => Assert.InRange(p, 0, HeavenGateRules.RollAxisCap));
        }
    }

    /// <summary>
    /// 重分配走「散功 2 返 1、灌注 1:1」点数池：透支可分配额度或清空全部灵根一律拒绝。
    /// </summary>
    [Fact]
    public void AllocationUsesPointPoolAndKeepsOneEffectiveRoot()
    {
        var innate = new LinggenValues(60, 60, 60, 60, 60);

        // 金系散到 0 返还 30 点，木系从 60 拉到 90 消耗 30 点，额度刚好用尽。
        Assert.Equal(0, HeavenGateRules.ResolveRemainingPoints(innate, new LinggenValues(0, 90, 60, 60, 60)), 6);
        // 只散不灌时全额返还（60 → 0 返还 30）。
        Assert.Equal(30, HeavenGateRules.ResolveRemainingPoints(innate, new LinggenValues(0, 60, 60, 60, 60)), 6);
        Assert.True(HeavenGateRules.IsValidAllocation(innate, new LinggenValues(0, 90, 60, 60, 60)));

        // 再把火系也拉到 90 需额外 30 点，已无余额可透支。
        Assert.True(HeavenGateRules.ResolveRemainingPoints(innate, new LinggenValues(0, 90, 60, 90, 60)) < 0);
        Assert.False(HeavenGateRules.IsValidAllocation(innate, new LinggenValues(0, 90, 60, 90, 60)));

        // 五系归零没有有效灵根，禁止确认。
        Assert.False(HeavenGateRules.IsValidAllocation(innate, LinggenValues.Empty));

        // 边界：总值 <= 300 时允许留有未分配点数直接入天门。
        Assert.False(HeavenGateRules.RequiresFullAllocation(innate));
        Assert.True(HeavenGateRules.IsValidFinalAllocation(innate, new LinggenValues(0, 60, 60, 60, 60)));

        // 超过 300 点后：中间调配允许暂存，但最终入天门/采纳必须用完所有可分配点数。
        var highInnate = new LinggenValues(100, 100, 100, 100, 100);
        var singleRoot = new LinggenValues(100, 0, 0, 0, 0);
        Assert.True(HeavenGateRules.RequiresFullAllocation(highInnate));
        Assert.True(HeavenGateRules.IsValidAllocation(highInnate, singleRoot));
        Assert.False(HeavenGateRules.IsValidFinalAllocation(highInnate, singleRoot));
        Assert.True(HeavenGateRules.IsValidFinalAllocation(highInnate, highInnate));

        // 301 点微超阈值同样触发全额分配要求。
        var overThreshold = new LinggenValues(80, 80, 80, 61, 0);
        Assert.True(HeavenGateRules.RequiresFullAllocation(overThreshold));
        Assert.False(HeavenGateRules.IsValidFinalAllocation(overThreshold, new LinggenValues(80, 80, 80, 0, 0)));
        Assert.True(HeavenGateRules.IsValidFinalAllocation(overThreshold, new LinggenValues(100, 90, 80, 1, 0)));
    }

    /// <summary>
    /// 单轴可达上限由其余四轴的让点额度决定，且夹取在 [0, 100]。
    /// </summary>
    [Fact]
    public void MaxReachableValueUsesDonatedPointsFromOtherAxes()
    {
        var innate = new LinggenValues(60, 60, 60, 60, 60);
        // 其余四轴各散到 0，共返还 4 × 30 = 120 点，但单轴封顶 100。
        var drained = new LinggenValues(60, 0, 0, 0, 0);
        Assert.Equal(LinggenValues.MaxPointsPerElement,
            HeavenGateRules.ResolveMaxReachableValue(innate, drained, LinggenElement.Metal));
        // 全部维持先天值时没有额外额度，上限即当前值。
        Assert.Equal(60, HeavenGateRules.ResolveMaxReachableValue(innate, innate, LinggenElement.Metal));
    }

    /// <summary>
    /// 逆天改命的底蕴成本按当前升级所需修为折算：默认 25%，使用逆命丹降为 5%。
    /// </summary>
    [Fact]
    public void RerollFoundationCostFollowsRatioAndPillDiscount()
    {
        const double expCap = 800_000;

        Assert.Equal(200_000, HeavenGateRules.ResolveRerollFoundationCost(expCap, useReverseFatePill: false));
        Assert.Equal(40_000, HeavenGateRules.ResolveRerollFoundationCost(expCap, useReverseFatePill: true));
        // 未配置修为上限时不应产出凭空成本。
        Assert.Equal(0, HeavenGateRules.ResolveRerollFoundationCost(0, useReverseFatePill: false));
    }

    /// <summary>
    /// 逆命丹炼制成本与改命默认档同口径（升级所需修为的 25%）。
    /// </summary>
    [Fact]
    public void ReverseFatePillRecipeCostMatchesDefaultRerollRatio()
    {
        const double expCap = 800_000;
        Assert.Equal(
            HeavenGateRules.ResolveRerollFoundationCost(expCap, useReverseFatePill: false),
            HeavenGateRules.ResolveReverseFatePillFoundationCost(expCap));
    }

    /// <summary>
    /// 灵根乘区：未入天门恒为 1.0；入天门后基础 1.0 已含首条灵根，
    /// 此后每多一条 +50%，五系齐全封顶 3.0 倍。
    /// </summary>
    [Fact]
    public void CultivationMultiplierScalesWithEffectiveRootsOnlyAfterEntering()
    {
        var oneRoot = new LinggenValues(100, 0, 0, 0, 0);
        var threeRoots = new LinggenValues(60, 60, 60, 0, 0);
        var fiveRoots = new LinggenValues(60, 60, 60, 60, 60);

        Assert.Equal(1, HeavenGateRules.ResolveCultivationMultiplier(fiveRoots, entered: false));
        Assert.Equal(1, HeavenGateRules.ResolveCultivationMultiplier(oneRoot, entered: true));
        Assert.Equal(2, HeavenGateRules.ResolveCultivationMultiplier(threeRoots, entered: true));
        Assert.Equal(3.0, HeavenGateRules.ResolveCultivationMultiplier(fiveRoots, entered: true));
    }

    /// <summary>
    /// 灵根点数与增伤/减伤点数换算：100 点提供 25 点增伤，减伤同样 25 点但走 NonLinear
    /// 曲线（25 点对应实际减伤 20%，NonLinear 乘数 0.8，总纲 §7.7.5.1）。
    /// </summary>
    [Fact]
    public void LinggenPointsMapToTwentyFivePercentBonusAndReduction()
    {
        Assert.Equal(25, HeavenGateRules.ResolveDamageBonusPoints(100));
        Assert.Equal(25, HeavenGateRules.ResolveDamageReductionPoints(100));
        // NonLinear 曲线的实际生效值：100 / (100 + 25) = 0.8。
        Assert.Equal(0.8, PercentValue.Multiplier(25, PercentCurveMode.NonLinear), 6);
    }

    /// <summary>
    /// 灵根状态随快照往返保留：抽取结果、生效灵根、入天门标记与累计改命次数都不丢失。
    /// </summary>
    [Fact]
    public void HeavenGateStateRoundTripsThroughSnapshot()
    {
        var player = CreatePlayerAt(HeavenGateRules.HeavenGateRealmLevel);
        var rolled = new LinggenValues(40, 50, 60, 70, 80);
        var confirmed = new LinggenValues(60, 60, 60, 60, 60);
        player.Progression.HeavenGate.Apply(rolled, confirmed, entered: true, rerollCount: 7);

        var restored = PlayerAggregate.Restore(player.ExportState());

        Assert.Equal(rolled, restored.Progression.HeavenGate.RolledValues);
        Assert.Equal(confirmed, restored.Progression.HeavenGate.ConfirmedValues);
        Assert.True(restored.Progression.HeavenGate.Entered);
        Assert.Equal(7, restored.Progression.HeavenGate.RerollCount);
    }

    private static PlayerAggregate CreatePlayerAt(int realmLevel)
    {
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "问道", Baseline, "catalog-a");
        player.Progression.RealmLevel = realmLevel;
        return player;
    }

    /// <summary>
    /// 灵根破镜乘区真实接入突破瓶颈（总纲 §7.7.5.1）：入天门后瓶颈 = 通用取整(削减段值 × (1 + 0.5×(条数−1)))，
    /// 修为只到原瓶颈（未乘乘区）时不得突破；补足到乘区后瓶颈才放行；未入天门时瓶颈保持原值。
    /// </summary>
    [Fact]
    public void BreakthroughCapScalesWithLinggenMultiplierAfterEnteringGate()
    {
        const int gateLevel = HeavenGateRules.HeavenGateRealmLevel;
        const int nextLevel = gateLevel + 1;
        var rawCap = Realm.UpgradeExpCapFor(gateLevel);
        Assert.Equal(486_000, rawCap);

        // 场景 1：未入天门（仅有 confirmed 未 entered 也不放大），瓶颈恒为削减段值。
        var player = CreatePlayerAt(gateLevel);
        player.Progression.HeavenGate.Apply(
            new LinggenValues(60, 60, 60, 60, 60),
            new LinggenValues(60, 60, 60, 60, 60),
            entered: false,
            rerollCount: 0);
        player.Progression.Experience = rawCap;
        var gateBlock = Assert.Throws<DomainException>(() => player.Breakthrough(Realm));
        Assert.Contains("叩开天门", gateBlock.Message, StringComparison.Ordinal);

        // 场景 2：入天门五系齐全 → 乘区 3.0，瓶颈 = 486000 × 3 取整为 1460000。
        // 修为仅到原瓶颈时必须被乘区挡下（这正是「破镜难度真实生效」的断言）。
        player.Progression.HeavenGate.Apply(
            new LinggenValues(60, 60, 60, 60, 60),
            new LinggenValues(60, 60, 60, 60, 60),
            entered: true,
            rerollCount: 0);
        player.Progression.Experience = rawCap;
        var capped = Assert.Throws<DomainException>(() => player.Breakthrough(Realm));
        Assert.Contains("修为未满", capped.Message, StringComparison.Ordinal);

        // 场景 3：原乘积 1,458,000 仍不足，必须达到取整后的 1,460,000。
        player.Progression.Experience = rawCap * 3;
        Assert.Throws<DomainException>(() => player.Breakthrough(Realm));
        player.Progression.Experience = 1_460_000;
        player.Breakthrough(Realm);
        Assert.Equal(nextLevel, player.Progression.RealmLevel);
        Assert.Equal(0, player.Progression.Experience);

        // 场景 4：下一层散功为单灵根（拖掉四轴）→ 乘区回落 1.0，瓶颈回到削减段值。
        player.Progression.HeavenGate.Apply(
            new LinggenValues(100, 0, 0, 0, 0),
            new LinggenValues(100, 0, 0, 0, 0),
            entered: true,
            rerollCount: 0);
        player.Progression.Experience = Realm.UpgradeExpCapFor(nextLevel);
        player.Breakthrough(Realm);
        Assert.Equal(nextLevel + 1, player.Progression.RealmLevel);
    }
    /// <summary>
    /// 逆命丹制作门槛回归：必须角色境界达到 18 级（凡俗 [天] 叩天门），
    /// 底蕴成本特殊行动严禁仅凭炼丹技艺等级跨境界放行。
    /// </summary>
    [Fact]
    public void ReverseFatePillCraftingRequiresRealmLevel18()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var action = catalog.Actions.Get(new ActionId("alchemy.refine-reverse-fate-pill"));
        Assert.Equal(HeavenGateRules.HeavenGateRealmLevel, action.Level);
        var requiredLevel = CraftingRecipeRules.ResolveRequiredRealmLevel(action, catalog);
        Assert.Equal(HeavenGateRules.HeavenGateRealmLevel, requiredLevel);

        // 境界未达 18 级：即使炼丹技艺满 30 级，也严禁放行
        Assert.False(CraftingRecipeRules.IsActionUnlocked(action, realmLevel: 1, techniqueLevel: 30, catalog, out _));
        Assert.False(CraftingRecipeRules.IsActionUnlocked(action, realmLevel: 17, techniqueLevel: 30, catalog, out _));

        // 境界达到 18 级：技艺 0 级也允许解锁与制作
        Assert.True(CraftingRecipeRules.IsActionUnlocked(action, realmLevel: 18, techniqueLevel: 0, catalog, out _));
        Assert.True(CraftingRecipeRules.IsActionUnlocked(action, realmLevel: 25, techniqueLevel: 0, catalog, out _));
    }

    /// <summary>采石（Mining）与采药（Gathering）共用木灵根最高 +25% 技艺加速。</summary>
    [Fact]
    public void ResolveTechniqueSpeedRatio_MiningSharesWoodLinggenWithGathering()
    {
        var linggen = new LinggenValues(100, 60, 100, 100, 100);
        Assert.Equal(0.15, HeavenGateRules.ResolveTechniqueSpeedRatio(linggen, TechniqueCatalog.Mining), 12);
        Assert.Equal(
            HeavenGateRules.ResolveTechniqueSpeedRatio(linggen, TechniqueCatalog.Gathering),
            HeavenGateRules.ResolveTechniqueSpeedRatio(linggen, TechniqueCatalog.Mining),
            12);
        Assert.Equal(0.25, HeavenGateRules.ResolveTechniqueSpeedRatio(new LinggenValues(0, 100, 0, 0, 0), TechniqueCatalog.Mining), 12);
        Assert.Equal(0d, HeavenGateRules.ResolveTechniqueSpeedRatio(new LinggenValues(100, 0, 100, 100, 100), TechniqueCatalog.Mining), 12);
    }

    /// <summary>
    /// 7 件稀有材料特殊装备的制造配方、推算等级与穿戴等级严格一致（12/12/16/20/22/24/24）；
    /// 即便省略配方显式 Level，装备产物依然对齐装备穿戴等级，且普通材料（如百炼铁生态 Lv.3）不抬高 Lv.1 解锁门槛。
    /// </summary>
    [Fact]
    public void SpecialEquipmentForgingMatchesEquipmentLevelWithoutBreakingBasicMaterialRecipes()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var cases = new (string ActionId, string EquipmentId, int ExpectedLevel)[]
        {
            ("forge.baihu-dagger", "equipment.baihu-dagger", 12),
            ("forge.rongling-pendant", "equipment.rongling-pendant", 12),
            ("forge.handi-armor", "equipment.handi-armor", 16),
            ("forge.duanchen-blade", "equipment.duanchen-blade", 20),
            ("forge.mingsha-crown", "equipment.mingsha-crown", 22),
            ("forge.fentian-greaves", "equipment.fentian-greaves", 24),
            ("forge.demon-core-staff", "equipment.demon-core-staff", 24),
        };

        foreach (var (actionId, equipmentId, expectedLevel) in cases)
        {
            var action = catalog.Actions.Get(new ActionId(actionId));
            Assert.Equal(expectedLevel, action.Level);
            Assert.Equal(expectedLevel, CraftingRecipeRules.ResolveEquipmentRequiredLevel(equipmentId, catalog));
            Assert.Equal(expectedLevel, CraftingRecipeRules.ResolveRequiredRealmLevel(action, catalog));

            // 显式 Level 缺省时，直接读取装备自身穿戴等级（不再按等阶换算）
            var withoutExplicitLevel = action with { Level = null };
            Assert.Equal(expectedLevel, CraftingRecipeRules.ResolveRequiredRealmLevel(withoutExplicitLevel, catalog));

            // 境界或锻造技艺达到装备等级即可解锁；二者皆差 1 级则锁定
            Assert.False(CraftingRecipeRules.IsActionUnlocked(action, realmLevel: expectedLevel - 1, techniqueLevel: expectedLevel - 1, catalog, out _));
            Assert.True(CraftingRecipeRules.IsActionUnlocked(action, realmLevel: expectedLevel, techniqueLevel: 0, catalog, out _));
            Assert.True(CraftingRecipeRules.IsActionUnlocked(action, realmLevel: 1, techniqueLevel: expectedLevel, catalog, out _));
        }

        // 非装备产物（百炼铁 item.refined-iron 含自身显式 level: 3）省略显式 Level 时直读产物自身 level: 3，不再从 Tier 换算
        var refineIron = catalog.Actions.Get(new ActionId("craft.refine-iron")) with { Level = null };
        Assert.Equal(3, CraftingRecipeRules.ResolveRequiredRealmLevel(refineIron, catalog));
    }

    /// <summary>
    /// 讨伐行动（combat）配表保留推荐参考等级，但不受境界等级解锁限制：1 级修士也应直接放行。
    /// </summary>
    [Fact]
    public void CombatActions_DoNotRequireRealmLevelUnlock()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var combatCases = new (string ActionId, int ExpectedReferenceLevel)[]
        {
            ("combat.hunt-qi-beast", 1),
            ("combat.hunt-trail-beast", 9),
            ("combat.sweep-twilight-valley", 18),
            ("combat.sweep-wumeng-marsh", 24),
        };

        foreach (var (actionId, expectedLevel) in combatCases)
        {
            var action = catalog.Actions.Get(new ActionId(actionId));
            Assert.Equal(ActionKind.Combat, action.Kind);
            Assert.Equal(expectedLevel, action.Level);
            Assert.True(CraftingRecipeRules.IsActionUnlocked(action, realmLevel: 1, techniqueLevel: 0, catalog, out var resolvedLevel));
            Assert.Equal(expectedLevel, resolvedLevel);
        }
    }
}

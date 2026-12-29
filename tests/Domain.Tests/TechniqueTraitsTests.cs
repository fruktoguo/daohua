using Domain.Persistence;

namespace Domain.Tests;

/// <summary>
/// 技艺特质与生产路线（TASK-20261205-02 / 总纲 §7.12.3.2 & §20）全链路领域与模拟回归门禁：
/// 覆盖 16 项技艺特质注册与定向觉醒池、装配互斥与配装预设校验、速度池加算、
/// 流水线整栏感悟归零、慢工出细活耗时 ×3/额外产出/底蕴配方排除、
/// 温故知新技艺经验与伴生底蕴放大、万机之神的赐福（灵石翻倍/10% 三倍保护不掉级/余量回退/1% 跳 2 级与上限截断）、
/// 以及单轮锁定与 SectionCodec v59 持久化往返一致性。
/// </summary>
public sealed class TechniqueTraitsTests
{
    private static readonly DateTimeOffset Baseline = new(2026, 12, 7, 12, 0, 0, TimeSpan.Zero);

    [Fact]
    public void EmptyTechniqueLockIsImmutableAndDistinctFromAnUnlockedRound()
    {
        var levels = new Dictionary<string, TraitProgressState>();
        var empty = CombatTraitRules.CaptureTechniqueTraits([], levels);
        var unrelated = CombatTraitRules.CaptureTechniqueTraits([CombatTraitRules.RanhunTraitId], levels.Values.ToArray());
        Assert.Empty(empty);
        Assert.Same(empty, unrelated);
        Assert.Same(empty, CombatTraitRules.CloneLockedTechniqueTraits(empty));
        Assert.Null(CombatTraitRules.CloneLockedTechniqueTraits(null));
        Assert.True(Assert.IsAssignableFrom<IDictionary<string, int>>(empty).IsReadOnly);
    }

    [Fact]
    public void TechniqueLockUsesOnlyEquippedTechniqueLevelsAndCopiesNonemptyInputs()
    {
        const string equipped = CombatTraitRules.PipelineTraitId;
        const string missing = CombatTraitRules.XunhuoTraitId;
        var selected = new[] { equipped, missing, CombatTraitRules.RanhunTraitId };
        TraitProgressState[] levels = [new(equipped, 2, 0), new(CombatTraitRules.RanhunTraitId, 3, 0), new(equipped, 4, 0)];
        var locked = CombatTraitRules.CaptureTechniqueTraits(selected, levels);
        var copy = CombatTraitRules.CloneLockedTechniqueTraits(locked);
        Assert.Equal(new[] { equipped, missing }, locked.Keys);
        Assert.Equal(4, locked[equipped]);
        Assert.Equal(1, locked[missing]);
        Assert.NotSame(locked, copy);
        Assert.Equal(locked, copy);
    }

    private static PlayerAggregate CreateHighRealmPlayer(string name = "百艺修士", int realmLevel = 40)
    {
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), name, Baseline, "catalog-tech");
        player.Progression.RealmLevel = realmLevel;
        return player;
    }

    private static void UnlockAndSetLevel(PlayerAggregate player, string traitId, int level = 1)
    {
        player.Progression.AwakenTrait(traitId);
        // 升至目标等级：Lv N -> N+1 需 N 点经验，逐点注入确保走真实成长路径。
        for (var lv = 1; lv < level; lv++)
            for (var i = 0; i < lv; i++)
                player.Progression.AwakenTrait(traitId);
        Assert.Equal(level, player.Progression.UnlockedTraits[traitId].Level);
    }

    private static AssetWallet CreateWallet(PlayerAggregate player, params (AssetKey Asset, double Quantity)[] balances)
    {
        var wallet = new AssetWallet(player.PlayerId);
        wallet.Restore(balances.Select(b => new AssetBalance(player.PlayerId, b.Asset, b.Quantity, 0)));
        return wallet;
    }

    private static void ApplyDeltas(AssetWallet wallet, IReadOnlyList<AssetDelta> deltas)
    {
        var merged = wallet.Balances.ToDictionary(b => b.Asset, b => b.Quantity);
        foreach (var delta in deltas)
            merged[delta.Asset] = merged.GetValueOrDefault(delta.Asset) + delta.QuantityDelta;
        wallet.Restore(merged.Select(kv => new AssetBalance(wallet.PlayerId, kv.Key, kv.Value, 0)));
    }

    /// <summary>16 项技艺特质全部挂接「技艺」主标签，单点效率严格无倒挂，且对战斗面板零贡献。</summary>
    [Fact]
    public void TechniqueTraits_AllSixteenRegisteredInAwakeningPoolWithZeroCombatImpact()
    {
        var pool = CombatTraitRules.ResolveAwakeningPool(["technique"]);
        Assert.NotNull(pool);
        Assert.Equal(16, pool!.Count);

        string[] expectedIds =
        [
            CombatTraitRules.XunhuoTraitId,
            CombatTraitRules.TingchuiTraitId,
            CombatTraitRules.WenhaoTraitId,
            CombatTraitRules.BianzhenTraitId,
            CombatTraitRules.ShicaoTraitId,
            CombatTraitRules.XunkuangTraitId,
            CombatTraitRules.WencuiTraitId,
            CombatTraitRules.LuhuochunshuTraitId,
            CombatTraitRules.FuzhentongxiuTraitId,
            CombatTraitRules.ShanyeshuluTraitId,
            CombatTraitRules.BaigongxianshuTraitId,
            CombatTraitRules.WenguzhixinTraitId,
            CombatTraitRules.BaiyitongmingTraitId,
            CombatTraitRules.SlowCraftTraitId,
            CombatTraitRules.PipelineTraitId,
            CombatTraitRules.MachineGodBlessingTraitId,
        ];
        foreach (var id in expectedIds)
        {
            Assert.Contains(id, pool);
            var def = CombatTraitRules.AllTraits[id];
            Assert.Equal(["technique"], def.MainTagIds);
            Assert.NotEmpty(def.SecondaryTagIds);
            Assert.All(def.SecondaryTagIds, tag => Assert.True(CombatTraitRules.SecondaryTagNames.ContainsKey(tag)));
            Assert.Null(def.StatRatios);
            Assert.Null(def.Points);
        }

        // 单点速度效率严格递增：5.0% / 5.5% / 6.5% / 7.0%
        var q1 = CombatTraitRules.ResolveTechniqueSpeedRatio(new Dictionary<string, int> { [CombatTraitRules.XunhuoTraitId] = 1 }, TechniqueCatalog.Alchemy) / CombatTraitRules.AllTraits[CombatTraitRules.XunhuoTraitId].Cost;
        var q2 = CombatTraitRules.ResolveTechniqueSpeedRatio(new Dictionary<string, int> { [CombatTraitRules.LuhuochunshuTraitId] = 1 }, TechniqueCatalog.Alchemy) / CombatTraitRules.AllTraits[CombatTraitRules.LuhuochunshuTraitId].Cost;
        var q3 = CombatTraitRules.ResolveTechniqueSpeedRatio(new Dictionary<string, int> { [CombatTraitRules.BaigongxianshuTraitId] = 1 }, TechniqueCatalog.Alchemy) / CombatTraitRules.AllTraits[CombatTraitRules.BaigongxianshuTraitId].Cost;
        var q4 = CombatTraitRules.ResolveTechniqueSpeedRatio(new Dictionary<string, int> { [CombatTraitRules.BaiyitongmingTraitId] = 1 }, TechniqueCatalog.Alchemy) / CombatTraitRules.AllTraits[CombatTraitRules.BaiyitongmingTraitId].Cost;
        Assert.Equal(0.05, q1, 10);
        Assert.Equal(0.055, q2, 10);
        Assert.Equal(0.065, q3, 10);
        Assert.Equal(0.07, q4, 10);
        Assert.True(q1 < q2 && q2 < q3 && q3 < q4);

        // 装备技艺特质不改变战斗面板数值
        var catalog = GameDataCatalog.LoadEmbedded();
        var plain = CreateHighRealmPlayer("无特质", 40);
        var withTech = CreateHighRealmPlayer("带技艺特质", 40);
        UnlockAndSetLevel(withTech, CombatTraitRules.PipelineTraitId, 20);
        UnlockAndSetLevel(withTech, CombatTraitRules.BaiyitongmingTraitId, 20);
        UnlockAndSetLevel(withTech, CombatTraitRules.MachineGodBlessingTraitId, 20);
        withTech.Progression.SetTraits([CombatTraitRules.PipelineTraitId, CombatTraitRules.BaiyitongmingTraitId, CombatTraitRules.MachineGodBlessingTraitId]);
        var baseAttr = ((IPlayerResourceContext)plain).ResolveAttributes(catalog);
        var techAttr = ((IPlayerResourceContext)withTech).ResolveAttributes(catalog);
        Assert.Equal(baseAttr.PhysicalAttack, techAttr.PhysicalAttack, 9);
        Assert.Equal(baseAttr.SpellAttack, techAttr.SpellAttack, 9);
        Assert.Equal(baseAttr.MaxHitpoints, techAttr.MaxHitpoints, 9);
        Assert.Equal(baseAttr.ActionSpeedPoints, techAttr.ActionSpeedPoints, 9);
    }

    /// <summary>「流水线」与「慢工出细活」在特质装配与配装预设中严格互斥；与「万机之神的赐福」可共存。</summary>
    [Fact]
    public void PipelineAndSlowCraft_AreMutuallyExclusiveInSetTraitsAndLoadoutPresets()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var player = CreateHighRealmPlayer("互斥校验", 50);
        UnlockAndSetLevel(player, CombatTraitRules.PipelineTraitId, 1);
        UnlockAndSetLevel(player, CombatTraitRules.SlowCraftTraitId, 1);
        UnlockAndSetLevel(player, CombatTraitRules.MachineGodBlessingTraitId, 1);

        var ex = Assert.ThrowsAny<DomainException>(() =>
            player.Progression.SetTraits([CombatTraitRules.PipelineTraitId, CombatTraitRules.SlowCraftTraitId]));
        Assert.Equal(DomainErrorCode.InvalidArgument, ex.Code);
        Assert.Contains("互斥", ex.Message);

        // 流水线 + 万机之神的赐福允许共存
        player.Progression.SetTraits([CombatTraitRules.PipelineTraitId, CombatTraitRules.MachineGodBlessingTraitId]);
        Assert.Equal(2, player.Progression.TraitIds.Count);

        // 配装预设保存拒绝同时包含互斥特质；Resolve 跳过冲突项并保留先出现项
        var conflictingConfig = new PlayerLoadoutPresetConfig(
            [], [], [CombatTraitRules.PipelineTraitId, CombatTraitRules.SlowCraftTraitId], []);
        Assert.ThrowsAny<DomainException>(() =>
            PlayerLoadoutPresets.ValidateForSave(player, conflictingConfig, catalog, _ => 0));

        var resolved = PlayerLoadoutPresets.Resolve(player, conflictingConfig, catalog, _ => 0);
        Assert.Contains(CombatTraitRules.PipelineTraitId, resolved.Config.TraitIds);
        Assert.DoesNotContain(CombatTraitRules.SlowCraftTraitId, resolved.Config.TraitIds);
        Assert.Contains(CombatTraitRules.SlowCraftTraitId, resolved.Skipped);
        Assert.Contains("慢工出细活", PlayerLoadoutPresets.ResolveSkippedDisplayNames(resolved.Skipped, catalog));
    }

    /// <summary>流水线：四制造速度池 +200%（Lv.20 +390%）且整栏感悟归零（优先于温故知新）；不影响采集/挖掘/秘法。</summary>
    [Fact]
    public void PipelineTrait_BoostsCraftingSpeedAndZerosAllInsightsButSkipsNonCrafting()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var alchemyAction = catalog.Actions.All.First(a => a.Technique == TechniqueCatalog.Alchemy && !a.IsGanwuCostRecipe && a.Inputs.Count > 0);
        var gatherAction = catalog.Actions.All.First(a => a.Technique == TechniqueCatalog.Gathering && a.Inputs.Count == 0);

        var player = CreateHighRealmPlayer("流水线修士", 40);
        if (alchemyAction.AllowedNodeIds is { Count: > 0 })
            player.World.NodeId = alchemyAction.AllowedNodeIds.First();
        UnlockAndSetLevel(player, CombatTraitRules.PipelineTraitId, 1);
        UnlockAndSetLevel(player, CombatTraitRules.WenguzhixinTraitId, 1);
        player.Progression.SetTraits([CombatTraitRules.PipelineTraitId, CombatTraitRules.WenguzhixinTraitId]);

        var walletBalances = alchemyAction.Inputs.Select(kv => (new AssetKey(kv.Key), kv.Value * 10)).ToArray();
        var wallet = CreateWallet(player, walletBalances);

        var queued = player.Enqueue(new ActionIntent(alchemyAction.Id, 1), Baseline, catalog.Actions);
        // Lv.1 流水线使速度除数为 1 + 2.0 = 3.0，耗时为 1/3
        var expectedDuration = alchemyAction.DurationSeconds / 3.0;
        var result = SimulationEngine.AdvanceTo(player, Baseline.AddSeconds(expectedDuration + 0.05), catalog, wallet);
        Assert.Equal(1d, result.CompletedRepeats);
        // 正常出货、正常扣料
        foreach (var yield in alchemyAction.Yields.Where(y => y.Kind == ActionYieldKind.Item))
            Assert.Contains(result.AssetDeltas, d => d.Asset == new AssetKey(yield.Item!.Value) && d.QuantityDelta >= 1);
        // 整栏感悟全部归零（技艺经验、伴生底蕴、神识六维经验、修为均为 0），温故知新不能抵消
        Assert.Equal(0d, player.Loadout.TechniqueExperiences.GetValueOrDefault(TechniqueCatalog.Alchemy));
        Assert.Equal(0d, player.Progression.Foundation);
        Assert.Equal(0d, player.Loadout.CoreAttributes.ConsciousnessExp);
        Assert.Equal(0d, player.Progression.Experience);

        // 非制造行动（采集）不受流水线提速与零感悟影响，且正常享受温故知新 +40% 技艺经验与伴生底蕴
        if (gatherAction.AllowedNodeIds is { Count: > 0 })
            player.World.NodeId = gatherAction.AllowedNodeIds.First();
        player.Enqueue(new ActionIntent(gatherAction.Id, 1), Baseline.AddSeconds(100), catalog.Actions);
        var gatherDuration = TimedActionDurationRules.Calculate(player, player.Actions[0], gatherAction, catalog, wallet);
        Assert.Equal(gatherAction.DurationSeconds, gatherDuration, 9);
        var gatherRes = SimulationEngine.AdvanceTo(player, Baseline.AddSeconds(100 + gatherDuration + 0.05), catalog, wallet);
        var baseGatherExp = TechniqueCatalog.ComputeTechniqueExperience(catalog, gatherAction.Level ?? 1, gatherAction.DurationSeconds, gatherAction);
        var expectedGatherExp = Math.Round(baseGatherExp * 1.4);
        var expectedGatherFoundation = TechniqueCatalog.ComputeTechniqueFoundationGain(expectedGatherExp);
        var expectedGatherGanwu = TechniqueCatalog.ComputeTechniqueGanwuGain(expectedGatherExp);
        Assert.Equal(expectedGatherExp, player.Loadout.TechniqueExperiences[TechniqueCatalog.Gathering], 9);
        Assert.Equal(expectedGatherFoundation, player.Progression.Foundation, 9);
        var ganwuGain = gatherRes.AssetDeltas.Where(d => d.Asset == new AssetKey(new ItemId(TechniqueCatalog.GanwuItemId))).Sum(d => d.QuantityDelta);
        Assert.Equal(expectedGatherGanwu, ganwuGain, 9);
    }

    /// <summary>慢工出细活：普通制造耗时 ×3（独立乘区）且期望增产 +20%（Lv.20 +39%）；消耗底蕴配方（逆命丹/筑基丹）整体不生效。</summary>
    [Fact]
    public void SlowCraftTrait_TriplesDurationAndAddsExtraOutput_ExcludesFoundationRecipesEntirely()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var normalAlchemy = catalog.Actions.All.First(a => a.Technique == TechniqueCatalog.Alchemy && !a.IsGanwuCostRecipe && a.Inputs.Count > 0 && a.Yields.Any(y => y.Kind == ActionYieldKind.Item));
        var reverseFate = catalog.Actions.Get(new ActionId("alchemy.refine-reverse-fate-pill"));
        var zhuji = catalog.Actions.Get(new ActionId("alchemy.refine-zhuji-pill"));

        var player = CreateHighRealmPlayer("慢工修士", 40);
        UnlockAndSetLevel(player, CombatTraitRules.SlowCraftTraitId, 1);
        UnlockAndSetLevel(player, CombatTraitRules.XunhuoTraitId, 1); // +10% 炼丹速度，验证耗时 ×3 独立乘在常规速度结算后
        player.Progression.SetTraits([CombatTraitRules.SlowCraftTraitId, CombatTraitRules.XunhuoTraitId]);

        // 1. 普通炼丹：先按 +10% 加速除 1.1，再独立 ×3 耗时
        const int rounds = 200;
        var wallet = CreateWallet(player, normalAlchemy.Inputs.Select(kv => (new AssetKey(kv.Key), kv.Value * rounds)).ToArray());
        player.Enqueue(new ActionIntent(normalAlchemy.Id, rounds), Baseline, catalog.Actions);
        var expectedDuration = (normalAlchemy.DurationSeconds / 1.1) * 3.0;
        var actualDuration = TimedActionDurationRules.Calculate(player, player.Actions[0], normalAlchemy, catalog, wallet);
        Assert.Equal(expectedDuration, actualDuration, 9);

        var res = SimulationEngine.AdvanceTo(player, Baseline.AddSeconds(expectedDuration * rounds + 1), catalog, wallet);
        Assert.Equal(rounds, res.CompletedRepeats);
        var yieldItem = normalAlchemy.Yields.First(y => y.Kind == ActionYieldKind.Item);
        var totalProduced = res.AssetDeltas.Where(d => d.Asset == new AssetKey(yieldItem.Item!.Value)).Sum(d => d.QuantityDelta);
        // 200 轮基础 200 件，+20% 期望约 240 件，必然严格大于基础值且落于合理统计区间
        Assert.True(totalProduced > rounds * yieldItem.Amount, $"期望产生额外成品，实际 {totalProduced}");
        Assert.InRange(totalProduced, rounds * yieldItem.Amount * 1.10, rounds * yieldItem.Amount * 1.32);

        // 额外成品不另增技艺经验
        var expectedTechExp = TechniqueCatalog.ComputeTechniqueExperience(catalog, normalAlchemy.Level ?? 1, normalAlchemy.DurationSeconds, normalAlchemy) * rounds;
        Assert.Equal(expectedTechExp, player.Loadout.TechniqueExperiences[TechniqueCatalog.Alchemy], 9);

        // 2. 消耗底蕴配方（逆命丹 & 筑基丹）：慢工整体不生效（耗时不 ×3，不产额外成品）
        foreach (var foundationAction in new[] { reverseFate, zhuji })
        {
            // 按筑基丹的境界门槛测试，确保筑基丹与逆命丹均可炼制。
            var fp = CreateHighRealmPlayer("底蕴炼丹", GenjiRules.ZhujiPillRecipeRealmLevel);
            UnlockAndSetLevel(fp, CombatTraitRules.SlowCraftTraitId, 20);
            fp.Progression.SetTraits([CombatTraitRules.SlowCraftTraitId]);
            fp.Progression.Foundation = 1e13;
            var fw = CreateWallet(fp, (new AssetKey(new ItemId(TechniqueCatalog.GanwuItemId)), 1e13));
            fp.Enqueue(new ActionIntent(foundationAction.Id, 25), Baseline, catalog.Actions);
            var dur = TimedActionDurationRules.Calculate(fp, fp.Actions[0], foundationAction, catalog, fw);
            // 无额外速度特质且慢工排除 → 耗时保持原始基础时长
            Assert.Equal(foundationAction.DurationSeconds, dur, 9);
            var fres = SimulationEngine.AdvanceTo(fp, Baseline.AddSeconds(dur * 25 + 1), catalog, fw);
            Assert.Equal(25d, fres.CompletedRepeats);
            var outItem = foundationAction.Yields.First(y => y.Kind == ActionYieldKind.Item).Item!.Value;
            var produced = fres.AssetDeltas.Where(d => d.Asset == new AssetKey(outItem)).Sum(d => d.QuantityDelta);
            Assert.Equal(25d, produced);
        }
    }

    /// <summary>
    /// 万机之神的赐福（灵阶 20 点，A2 成长）：
    /// 灵石消耗翻倍；有保护失败时 10% 扣 3 份保护材料不掉级；余量不足 3 份安全回退普通保护；
    /// 成功时 1%（Lv.20 1.95%）跳 2 级，受 +20 截断，且超过 targetLevel 时保留超额等级并提前出队。
    /// </summary>
    [Fact]
    public void MachineGodBlessing_DoublesSpiritStones_ProtectsNoDropWithFallback_AndDoubleUpgrades()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var equipId = new ItemId("equipment.qingfeng-sword");

        // 成长率与 A2 锁定验证
        var lv1 = new Dictionary<string, int> { [CombatTraitRules.MachineGodBlessingTraitId] = 1 };
        var lv20 = new Dictionary<string, int> { [CombatTraitRules.MachineGodBlessingTraitId] = 20 };
        Assert.Equal(2.0, CombatTraitRules.EnhancementSpiritStoneMultiplier(lv1));
        Assert.Equal(2.0, CombatTraitRules.EnhancementSpiritStoneMultiplier(lv20));
        Assert.Equal(0.10, CombatTraitRules.EnhancementProtectNoDropRate(lv1), 10);
        Assert.Equal(0.10, CombatTraitRules.EnhancementProtectNoDropRate(lv20), 10); // A2 锁定不成长
        Assert.Equal(0.01, CombatTraitRules.EnhancementDoubleUpgradeRate(lv1), 10);
        Assert.Equal(0.0195, CombatTraitRules.EnhancementDoubleUpgradeRate(lv20), 10);

        // 1. 灵石翻倍与 3 倍保护材料余量检测
        var p = CreateHighRealmPlayer("强化测试", 40);
        var intent = new ActionIntent(new ActionId(EnhancementRules.ActionId), 1,
            TargetItemId: equipId.Value,
            AuxItemId: equipId.Value,
            Parameters: new Dictionary<string, double> { [EnhancementRules.InitialLevelParameter] = 5, [EnhancementRules.ProtectFromLevelParameter] = 2 });
        var holdingsExactDouble = new Dictionary<AssetKey, double>
        {
            [EnhancementRules.KeyFor(equipId, 5)] = 1,
            [new AssetKey(equipId)] = 2, // 仅够开轮（>=1），不够 3 倍保护（<3）
            [new AssetKey(new ItemId(EnhancementRules.SpiritStoneItemId))] = 120, // target=6 => 6*10*2 = 120
        };
        var prep2 = EnhancementRules.Resolve(p.Loadout, intent, holdingsExactDouble, catalog, 20,
            out var check2, out _, currentTrackedLevel: 5, spiritStoneMultiplier: 2.0);
        Assert.Equal(EnhancementRules.Check.Ready, check2);
        Assert.NotNull(prep2);
        Assert.Equal(120d, prep2!.SpiritStoneCost);
        Assert.False(prep2.CanAffordTripleProtection);

        // 灵石只有 119（不够翻倍后的 120）则被阻塞
        holdingsExactDouble[new AssetKey(new ItemId(EnhancementRules.SpiritStoneItemId))] = 119;
        var prepShort = EnhancementRules.Resolve(p.Loadout, intent, holdingsExactDouble, catalog, 20,
            out var checkShort, out _, currentTrackedLevel: 5, spiritStoneMultiplier: 2.0);
        Assert.Null(prepShort);
        Assert.Equal(EnhancementRules.Check.Blocked, checkShort);

        // 2. 保护余量不足 3 份时，即使传入 100% 护级率也不触发 FailProtectedNoDrop，安全回退普通 FailProtected
        var prepAlwaysFail = prep2 with { SuccessRate = 0.0, CanAffordTripleProtection = false };
        var fallbackOutcome = EnhancementRules.Roll(Guid.NewGuid(), 0, prepAlwaysFail, protectNoDropRate: 1.0, doubleUpgradeRate: 0);
        Assert.Equal(EnhancementRules.Outcome.FailProtected, fallbackOutcome);
        Assert.Equal(4, EnhancementRules.ResultLevel(prepAlwaysFail, fallbackOutcome));

        // 余量充足（>=3）且命中护级 → FailProtectedNoDrop，不掉级
        var prepCanTriple = prepAlwaysFail with { CanAffordTripleProtection = true };
        var noDropOutcome = EnhancementRules.Roll(Guid.NewGuid(), 0, prepCanTriple, protectNoDropRate: 1.0, doubleUpgradeRate: 0);
        Assert.Equal(EnhancementRules.Outcome.FailProtectedNoDrop, noDropOutcome);
        Assert.Equal(5, EnhancementRules.ResultLevel(prepCanTriple, noDropOutcome));

        // 3. 成功跳 2 级与 +20 硬截断
        var prepAt19 = prep2 with { CurrentLevel = 19, TargetLevel = 20, SuccessRate = 1.0 };
        var doubleAt19 = EnhancementRules.Roll(Guid.NewGuid(), 0, prepAt19, protectNoDropRate: 0, doubleUpgradeRate: 1.0);
        Assert.Equal(EnhancementRules.Outcome.SuccessDouble, doubleAt19);
        Assert.Equal(20, EnhancementRules.ResultLevel(prepAt19, doubleAt19));

        // 4. 真实 ECS 强化流程端到端验证：
        // 4a. 触发 FailProtectedNoDrop（0 级秘法高失败率：确认精准扣 3 份保护材料且保住 +9 不掉级）
        var foundNoDrop = false;
        for (var seedIdx = 0; seedIdx < 200 && !foundNoDrop; seedIdx++)
        {
            var ep = CreateHighRealmPlayer("端到端强化-护级", 40);
            UnlockAndSetLevel(ep, CombatTraitRules.MachineGodBlessingTraitId, 20);
            ep.Progression.SetTraits([CombatTraitRules.MachineGodBlessingTraitId]);
            var ew = CreateWallet(ep,
                (EnhancementRules.KeyFor(equipId, 9), 1),
                (new AssetKey(equipId), 10),
                (new AssetKey(new ItemId(EnhancementRules.SpiritStoneItemId)), 10_000));
            var eIntent = new ActionIntent(new ActionId(EnhancementRules.ActionId), 1,
                TargetItemId: equipId.Value,
                AuxItemId: equipId.Value,
                Parameters: new Dictionary<string, double>
                {
                    [EnhancementRules.InitialLevelParameter] = 9,
                    [EnhancementRules.TargetLevelParameter] = 10,
                    [EnhancementRules.ProtectFromLevelParameter] = 2,
                });
            ep.Enqueue(eIntent, Baseline, catalog.Actions);
            var stepRes = SimulationEngine.AdvanceTo(ep, Baseline.AddSeconds(30), catalog, ew);
            ApplyDeltas(ew, stepRes.AssetDeltas);

            // 灵石严格扣翻倍：target=10 => 10*10*2 = 200
            var stoneDelta = stepRes.AssetDeltas.Where(d => d.Asset.ItemId.Value == EnhancementRules.SpiritStoneItemId).Sum(d => d.QuantityDelta);
            Assert.Equal(-200d, stoneDelta);

            if (ew.Get(EnhancementRules.KeyFor(equipId, 9)) == 1 && ew.Get(new AssetKey(equipId)) == 7)
                foundNoDrop = true;
        }
        Assert.True(foundNoDrop, "应触发至少一次 10% 三倍保护不掉级");

        // 4b. 触发 SuccessDouble（高秘法等级接近 99% 成功率，+9 跳至 +11 超 targetLevel=10 保留 +11 并提前出队）
        var foundDoubleOverTarget = false;
        for (var seedIdx = 0; seedIdx < 800 && !foundDoubleOverTarget; seedIdx++)
        {
            var ep = CreateHighRealmPlayer("端到端强化-跳级", 40);
            ep.Loadout.TechniqueExperiences[TechniqueCatalog.Enhancement] = 1e15; // 拉满秘法等级使 +9->+10 达到 99% 成功率上限
            UnlockAndSetLevel(ep, CombatTraitRules.MachineGodBlessingTraitId, 20);
            ep.Progression.SetTraits([CombatTraitRules.MachineGodBlessingTraitId]);
            var ew = CreateWallet(ep,
                (EnhancementRules.KeyFor(equipId, 9), 1),
                (new AssetKey(equipId), 10),
                (new AssetKey(new ItemId(EnhancementRules.SpiritStoneItemId)), 10_000));
            var eIntent = new ActionIntent(new ActionId(EnhancementRules.ActionId), 1,
                TargetItemId: equipId.Value,
                AuxItemId: equipId.Value,
                Parameters: new Dictionary<string, double>
                {
                    [EnhancementRules.InitialLevelParameter] = 9,
                    [EnhancementRules.TargetLevelParameter] = 10,
                    [EnhancementRules.ProtectFromLevelParameter] = 2,
                });
            ep.Enqueue(eIntent, Baseline, catalog.Actions);
            var stepRes = SimulationEngine.AdvanceTo(ep, Baseline.AddSeconds(30), catalog, ew);
            ApplyDeltas(ew, stepRes.AssetDeltas);

            if (ew.Get(EnhancementRules.KeyFor(equipId, 11)) == 1)
            {
                // 从 +9 直接跳至 +11（越过目标 +10），保留 +11 且行动已完成出队
                Assert.Empty(ep.Actions);
                foundDoubleOverTarget = true;
            }
        }
        Assert.True(foundDoubleOverTarget, "99% 成功率下应触发至少一次 1.95% 成功跳 2 级并超目标出队");
    }

    /// <summary>轮内锁定与持久化往返：读条途中切装不影响当前轮次（杜绝流水线读条→慢工收成），下一轮立即生效；经 SectionCodec v59 往返后在线/离线结果逐位一致。</summary>
    [Fact]
    public void RoundLockAndPersistence_MidRoundTraitSwapTakesEffectNextRoundAndSurvivesCodecRoundTrip()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var alchemy = catalog.Actions.All.First(a => a.Technique == TechniqueCatalog.Alchemy && !a.IsGanwuCostRecipe && a.Inputs.Count > 0 && a.DurationSeconds >= 6);
        var yieldItem = alchemy.Yields.First(y => y.Kind == ActionYieldKind.Item).Item!.Value;

        var player = CreateHighRealmPlayer("切装防套利", 40);
        UnlockAndSetLevel(player, CombatTraitRules.PipelineTraitId, 1);
        UnlockAndSetLevel(player, CombatTraitRules.SlowCraftTraitId, 20);
        player.Progression.SetTraits([CombatTraitRules.PipelineTraitId]);

        var wallet = CreateWallet(player, alchemy.Inputs.Select(kv => (new AssetKey(kv.Key), kv.Value * 10)).ToArray());
        player.Enqueue(new ActionIntent(alchemy.Id, 2), Baseline, catalog.Actions);

        // 第 1 轮在流水线下推进一半（耗时 = D / 3）
        var pipelineDuration = alchemy.DurationSeconds / 3.0;
        var midTime = Baseline.AddSeconds(pipelineDuration * 0.5);
        SimulationEngine.AdvanceTo(player, midTime, catalog, wallet);
        Assert.NotNull(player.Actions[0].LockedTechniqueTraits);
        Assert.True(player.Actions[0].LockedTechniqueTraits!.ContainsKey(CombatTraitRules.PipelineTraitId));

        // 轮中立即切装为满级慢工出细活
        player.Progression.SetTraits([CombatTraitRules.SlowCraftTraitId]);

        // 经当前 SectionCodec 完整编码并解码恢复，模拟中途刷盘重启/离线续跑
        var exported = player.ExportState();
        var writes = SectionCodec.EncodeAggregateFull(exported, Baseline);
        Assert.All(writes, w => Assert.Equal(SectionCodec.CurrentSchemaVersion, w.SchemaVersion));
        var stored = writes.ToDictionary(
            w => w.SectionKind,
            w => new StoredSection(w.PlayerId, w.SectionKind, w.StateVersion, w.SchemaVersion, w.Codec, w.Payload.ToArray(), w.RawBytes, w.Checksum, w.UpdatedAt),
            StringComparer.Ordinal);
        var bundle = new PlayerStateBundle(
            new PlayerIdentity(exported.PlayerId.Value, exported.AccountId.Value, exported.DisplayName, exported.CreatedAt),
            new PlayerStateHead(exported.PlayerId.Value, exported.StateVersion, SectionCodec.CurrentSchemaVersion,
                exported.LastSimulatedAt, exported.GameDataFingerprint, SectionCodec.ComputeHeadChecksum(stored.Values), Baseline),
            stored,
            []);
        var restoredState = SectionCodec.DecodeAggregate(bundle);
        var restored = PlayerAggregate.Restore(restoredState);
        Assert.NotNull(restored.Actions[0].LockedTechniqueTraits);
        Assert.True(restored.Actions[0].LockedTechniqueTraits!.ContainsKey(CombatTraitRules.PipelineTraitId));

        // 完成第 1 轮剩余一半时长：必须仍按开轮锁定的流水线完成（不拉长到 ×3、仍无感悟、且不吃慢工增产）
        var round1End = midTime.AddSeconds(pipelineDuration * 0.5 + 0.05);
        var walletCopy = CreateWallet(restored, alchemy.Inputs.Select(kv => (new AssetKey(kv.Key), kv.Value * 10)).ToArray());
        var r1 = SimulationEngine.AdvanceTo(restored, round1End, catalog, walletCopy);
        Assert.Equal(1d, r1.CompletedRepeats);
        Assert.Equal(0d, restored.Loadout.TechniqueExperiences.GetValueOrDefault(TechniqueCatalog.Alchemy));
        Assert.Equal(0d, restored.Progression.Foundation);
        // 第 1 轮结束后已解锁，第 2 轮进入慢工（耗时变为 3 * D）
        var round2Duration = TimedActionDurationRules.Calculate(restored, restored.Actions[0], alchemy, catalog, walletCopy);
        Assert.Equal(alchemy.DurationSeconds * 3.0, round2Duration, 9);

        // 再推进第 2 轮：应正常恢复感悟并按慢工耗时完成
        var r2 = SimulationEngine.AdvanceTo(restored, round1End.AddSeconds(round2Duration + 0.05), catalog, walletCopy);
        Assert.Equal(1d, r2.CompletedRepeats);
        Assert.True(restored.Loadout.TechniqueExperiences[TechniqueCatalog.Alchemy] > 0);
        Assert.True(restored.Progression.Foundation > 0);
        Assert.Contains(r2.AssetDeltas, d => d.Asset == new AssetKey(yieldItem) && d.QuantityDelta >= 1);
    }

    [Fact]
    public void SecretArtItemGains_PresetInputOrder_AndBlockedRoundTraitUnlock_WorkWithoutDeadlock()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var spiritStoneKey = new AssetKey(new ItemId(EnhancementRules.SpiritStoneItemId));

        // 1) 秘法三行动（化灵 / 分解 / 残卷推演）单轮结算必须把产出记入行动报告 ItemGains
        var secretPlayer = CreateHighRealmPlayer("秘法账本修士", 45);
        secretPlayer.Loadout.TechniqueExperiences[TechniqueCatalog.Enhancement] = 10_000_000;
        var swordId = "equipment.qingfeng-sword";
        var exoticMat = catalog.Items.Values.First(it => it.DisassembleOutputs is { Count: > 0 });
        var fragmentItem = catalog.Items.Values.First(it => it.Id.Value.StartsWith("item.fragment.", StringComparison.Ordinal));
        var secretWallet = CreateWallet(
            secretPlayer,
            (new AssetKey(new ItemId(swordId)), 5),
            (new AssetKey(exoticMat.Id), 5),
            (new AssetKey(fragmentItem.Id), 5));

        var liquefyQueued = secretPlayer.Enqueue(
            new ActionIntent(new ActionId(SecretArtRules.LiquefyActionId), 1, TargetItemId: swordId),
            Baseline, catalog.Actions);
        var cursor = Baseline.AddSeconds(30);
        var liquefyRes = SimulationEngine.AdvanceTo(secretPlayer, cursor, catalog, secretWallet);
        ApplyDeltas(secretWallet, liquefyRes.AssetDeltas);
        var liquefyReport = secretPlayer.Duel.Reports.FirstOrDefault(r => r.ActionInstanceId == liquefyQueued.Id);
        Assert.NotNull(liquefyReport);
        Assert.Contains(liquefyReport!.Items, it => it.ItemId == EnhancementRules.SpiritStoneItemId && it.Quantity > 0);

        var disQueued = secretPlayer.Enqueue(
            new ActionIntent(new ActionId(SecretArtRules.DisassembleActionId), 1, TargetItemId: exoticMat.Id.Value),
            cursor, catalog.Actions);
        cursor = cursor.AddSeconds(30);
        var disRes = SimulationEngine.AdvanceTo(secretPlayer, cursor, catalog, secretWallet);
        ApplyDeltas(secretWallet, disRes.AssetDeltas);
        var disReport = secretPlayer.Duel.Reports.FirstOrDefault(r => r.ActionInstanceId == disQueued.Id);
        Assert.NotNull(disReport);
        Assert.NotEmpty(disReport!.Items);

        var convQueued = secretPlayer.Enqueue(
            new ActionIntent(new ActionId(SecretArtRules.ConvertActionId), 1, TargetItemId: fragmentItem.Id.Value),
            cursor, catalog.Actions);
        cursor = cursor.AddSeconds(30);
        var convRes = SimulationEngine.AdvanceTo(secretPlayer, cursor, catalog, secretWallet);
        ApplyDeltas(secretWallet, convRes.AssetDeltas);
        var convReport = secretPlayer.Duel.Reports.FirstOrDefault(r => r.ActionInstanceId == convQueued.Id);
        Assert.NotNull(convReport);
        Assert.NotEmpty(convReport!.Items);

        // 2) 配装预设切换与配方材料占用校验顺序：
        //    a. 当前穿戴材料装备，预设将其脱下 -> 准入应放行；
        //    b. 当前未穿戴材料装备，预设将其穿上 -> 准入应在 0 进度立即阻断，绝不空跑整轮
        var equipConsumeRecipe = catalog.Actions.All.First(a =>
            a.ExecutionKind == ActionExecutionKind.Timed
            && a.Inputs.Keys.Any(k => catalog.RawEquipments.ContainsKey(k.Value)));
        var consumedEquipId = equipConsumeRecipe.Inputs.Keys.First(k => catalog.RawEquipments.ContainsKey(k.Value));
        var consumedEquipSlot = catalog.RawEquipments[consumedEquipId.Value].GetProperty("slot").GetString()!;
        var baseRecipeBalances = equipConsumeRecipe.Inputs
            .Select(kv => (new AssetKey(kv.Key), kv.Value))
            .ToArray();

        // 2a: 身上穿着唯一 1 件材料装，但行动绑定预设清空装备 -> 准入通过并顺利完成 1 轮
        var unequipPlayer = CreateHighRealmPlayer("预设脱装准入", 50);
        unequipPlayer.ReplaceCombatSlots([], [new PlayerEquipmentSlot(consumedEquipId.Value, 0)]);
        var unequipPreset = new PlayerLoadoutPreset(Guid.NewGuid(), "脱装炼制", new PlayerLoadoutPresetConfig([], [], [], []));
        unequipPlayer.Loadout.Presets.Add(unequipPreset);
        var unequipWallet = CreateWallet(unequipPlayer, baseRecipeBalances);
        unequipPlayer.Enqueue(
            new ActionIntent(equipConsumeRecipe.Id, 1, LoadoutPreset: PlayerLoadoutPresets.Find(unequipPlayer.Loadout, unequipPreset.Id)),
            Baseline, catalog.Actions);
        var unequipRes = SimulationEngine.AdvanceTo(
            unequipPlayer, Baseline.AddSeconds(equipConsumeRecipe.DurationSeconds + 1), catalog, unequipWallet);
        Assert.Equal(1d, unequipRes.CompletedRepeats);

        // 2b: 身上未穿材料装，但行动绑定预设把唯一 1 件材料装穿到身上 -> 开轮 0s 立即 Blocked，不偷跑
        var equipPlayer = CreateHighRealmPlayer("预设穿装阻断", 50);
        var equipPreset = new PlayerLoadoutPreset(
            Guid.NewGuid(),
            "穿装冲突",
            new PlayerLoadoutPresetConfig([new(consumedEquipSlot, consumedEquipId.Value, 0)], [], [], []));
        equipPlayer.Loadout.Presets.Add(equipPreset);
        var equipWallet = CreateWallet(equipPlayer, baseRecipeBalances);
        equipPlayer.Enqueue(
            new ActionIntent(equipConsumeRecipe.Id, 1, LoadoutPreset: PlayerLoadoutPresets.Find(equipPlayer.Loadout, equipPreset.Id)),
            Baseline, catalog.Actions);
        var equipRes = SimulationEngine.AdvanceTo(equipPlayer, Baseline.AddSeconds(1), catalog, equipWallet);
        Assert.Equal(0d, equipRes.CompletedRepeats);
        Assert.Equal(ActionQueueStatus.Blocked, equipPlayer.Actions[0].Status);
        Assert.Equal(0d, equipPlayer.Actions[0].ProgressSeconds, 9);

        // 3) 轮末复核失败转 Blocked 时必须清零 ProgressSeconds 与 LockedTechniqueTraits，卸下万机赐福后可立即按 1× 灵石恢复
        var blessPlayer = CreateHighRealmPlayer("赐福解锁修士", 45);
        UnlockAndSetLevel(blessPlayer, CombatTraitRules.MachineGodBlessingTraitId, 1);
        blessPlayer.Progression.SetTraits([CombatTraitRules.MachineGodBlessingTraitId]);
        var baseCostLv1 = EnhancementRules.SpiritStoneCostFor(1); // +0 -> +1 基础灵石费用
        var blessWallet = CreateWallet(
            blessPlayer,
            (new AssetKey(new ItemId(swordId)), 1),
            (spiritStoneKey, baseCostLv1 * 2));
        blessPlayer.Enqueue(
            new ActionIntent(
                new ActionId(EnhancementRules.ActionId),
                1,
                TargetItemId: swordId,
                Parameters: new Dictionary<string, double> { [EnhancementRules.TargetLevelParameter] = 1 }),
            Baseline, catalog.Actions);

        // 推进半轮使 LockedTechniqueTraits 锁定万机赐福（2× 灵石）
        var enhanceDur = EnhancementRules.BaseDurationSeconds + 1;
        SimulationEngine.AdvanceTo(blessPlayer, Baseline.AddSeconds(enhanceDur * 0.5), catalog, blessWallet);
        Assert.NotNull(blessPlayer.Actions[0].LockedTechniqueTraits);

        // 轮中花掉一半灵石（仅剩 1× 基础灵石），推进到轮末：因锁定 2× 灵石不足转入 Blocked，且必须清空锁定与进度
        blessWallet.Apply(new AssetDelta(blessPlayer.PlayerId, spiritStoneKey, -baseCostLv1, "spend"));
        var blockedAt = Baseline.AddSeconds(enhanceDur + 0.1);
        var blockedRes = SimulationEngine.AdvanceTo(blessPlayer, blockedAt, catalog, blessWallet);
        Assert.Equal(0d, blockedRes.CompletedRepeats);
        Assert.Equal(ActionQueueStatus.Blocked, blessPlayer.Actions[0].Status);
        Assert.Equal(0d, blessPlayer.Actions[0].ProgressSeconds, 9);
        Assert.Null(blessPlayer.Actions[0].LockedTechniqueTraits);

        // 玩家卸下万机赐福后无需补灵石，仅凭剩余 1× 灵石即可解除 Blocked 并完成强化！
        blessPlayer.Progression.SetTraits([]);
        var recoveredRes = SimulationEngine.AdvanceTo(
            blessPlayer, blockedAt.AddSeconds(enhanceDur + 1), catalog, blessWallet);
        Assert.Equal(1d, recoveredRes.CompletedRepeats);
    }
}

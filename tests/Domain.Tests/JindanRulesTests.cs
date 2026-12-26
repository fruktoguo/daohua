using Domain.Combat;
using Domain.Common;
using Domain.GameData;
using Domain.Persistence;
using Domain.Player;
using Xunit;

namespace Domain.Tests;

/// <summary>
/// 突破金丹「十五道途 · 通用独立乘区 · 多道途切换 · 破境闸门」纯领域门禁测试（TASK-20261213-03）。
/// </summary>
public sealed class JindanRulesTests
{
    private static readonly GameDataCatalog Catalog = GameDataCatalog.LoadEmbedded();
    private static readonly DateTimeOffset BaseTime = new(2026, 12, 13, 12, 0, 0, TimeSpan.Zero);

    private static PlayerAggregate CreateLevel42Player(string name = "金丹试炼者")
    {
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), name, BaseTime, Catalog.Fingerprint);
        player.Progression.HeavenGate.Apply(
            new LinggenValues(100, 100, 100, 100, 100),
            new LinggenValues(100, 100, 100, 100, 100),
            entered: true,
            rerollCount: 0);
        player.Progression.RealmLevel = JindanRules.JindanRealmLevel;
        return player;
    }

    [Fact]
    public void Fabao_UnlockAndCapacityFollowActiveGrade_OnlyEquippedCopyIsReserved()
    {
        var player = CreateLevel42Player();
        const string item = "item.fabao-fantianyin";
        player.RecordJindanTribulationClear(JindanRules.PathTianzhu, 5);
        player.SelectJindanPath(JindanRules.PathTianzhu);
        Assert.Equal(0, FabaoRules.MaxJindanMana(player, 1000));
        Assert.Throws<DomainException>(() => player.ConfigureFabao(item, 50, 60, true));
        player.Progression.RealmLevel = 43;
        Assert.Equal(2000, FabaoRules.MaxJindanMana(player, 1000));
        Assert.Equal(2000, FabaoRules.MaxJindanMana(player.ExportState().Progression, 1000));
        Assert.Throws<DomainException>(() => player.ConfigureFabao("item.fabao-fake", 50, 60, true));
        Assert.Throws<DomainException>(() => player.ConfigureFabao(item, double.NaN, 60, true));
        Assert.Throws<DomainException>(() => player.ConfigureFabao(item, 50, -0.5, true));
        player.ConfigureFabao(item, -1, 100, false);
        Assert.Equal(1, EnhancementRules.CountEquipped(player.Loadout, item, 0));
        Assert.Equal(1, EnhancementRules.CountEquipped(player.Loadout.Export(), item, 0));
        Assert.Equal(0, EnhancementRules.CountEquipped(player.Loadout, item, 1));
        player.ConfigureFabao("", 50, 60, true);
        Assert.Equal(0, EnhancementRules.CountEquipped(player.Loadout.Export(), item, 0));
    }

    [Fact]
    public void Fabao_ExactVariantAndEnhancementLocksControlPresetAvailability()
    {
        var player = CreateLevel42Player();
        player.Progression.RealmLevel = 43;
        const string item = "item.fabao-fantianyin";
        player.ConfigureFabao(item, 50, 60, true, 7);
        var preset = PlayerLoadoutPresets.Capture(player, Catalog);
        var wanted = EnhancementRules.KeyFor(new ItemId(item), 7);
        Assert.Equal(7, preset.FabaoEnhancementLevel);
        var filtered = PlayerLoadoutPresets.Capture(player, Catalog, key => key == wanted ? 0 : 1);
        Assert.Empty(filtered.FabaoItemId);
        Assert.Equal(0, filtered.FabaoEnhancementLevel);
        player.ConfigureFabao(item, 50, 60, true, 1);
        player.Enqueue(new ActionIntent(new ActionId(EnhancementRules.ActionId), 1, TargetItemId: item,
            Parameters: new Dictionary<string, double> { [EnhancementRules.InitialLevelParameter] = 7 }), BaseTime, Catalog.Actions);
        var locked = PlayerLoadoutPresets.Resolve(player, preset, Catalog, _ => 1);
        Assert.Contains(item, locked.Skipped);
        Assert.Equal(1, locked.Config.FabaoEnhancementLevel);
        var spare = PlayerLoadoutPresets.Resolve(player, preset, Catalog, key => key == wanted ? 2 : 0);
        Assert.Empty(spare.Skipped);
        Assert.Equal(7, spare.Config.FabaoEnhancementLevel);
    }

    [Fact]
    public void Fabao_TemporaryRestoreDoesNotClampToEditedLevel_ButPermanentApplyDoes()
    {
        var player = CreateLevel42Player();
        player.Progression.RealmLevel = 43;
        const string item = "item.fabao-dangmoling";
        player.ConfigureFabao(item, 50, 60, true);
        var plain = PlayerLoadoutPresets.Capture(player, Catalog);
        var full = FabaoRules.MaxMana(item, 20, Catalog);
        using (CombatLoadouts.Enter(player, plain with { FabaoEnhancementLevel = 20 }, Catalog))
        {
            Assert.Equal(20, player.Loadout.FabaoEnhancementLevel);
            player.Resources.FabaoMana = full;
        }
        Assert.Equal(0, player.Loadout.FabaoEnhancementLevel);
        Assert.Equal(full, player.Resources.FabaoMana);
        player.ConfigureFabao("", 50, 60, true);
        var restored = PlayerAggregate.Restore(player.ExportState());
        Assert.Equal(full, restored.Resources.FabaoMana);
        PlayerLoadoutPresets.Apply(restored, new(plain, []), Catalog);
        Assert.Equal(FabaoRules.MaxMana(item, 0, Catalog), restored.Resources.FabaoMana);
        Assert.Throws<DomainException>(() => restored.ConfigureFabao("", 50, 60, true, 1));
        Assert.Throws<DomainException>(() => restored.ConfigureFabao(item, 50, 60, true, 21));
    }

    [Fact]
    public void Fabao_PresetAndFrozenWaveSwapConfiguration_NotBalances()
    {
        var player = CreateLevel42Player();
        player.Progression.RealmLevel = 43;
        const string first = "item.fabao-zijinhulu", second = "item.fabao-dangmoling";
        player.ConfigureFabao(first, 20, -1, false);
        var preset = PlayerLoadoutPresets.Capture(player, Catalog);
        player.ConfigureFabao(second, 40, 80, true);
        player.Resources.FabaoMana = 83;
        var missing = PlayerLoadoutPresets.Resolve(player, preset, Catalog, _ => 0);
        Assert.Contains(first, missing.Skipped);
        Assert.Equal(second, missing.Config.FabaoItemId);
        var resolved = PlayerLoadoutPresets.Resolve(player, preset, Catalog, _ => 1);
        PlayerLoadoutPresets.Apply(player, resolved, Catalog);
        Assert.Equal(first, player.Loadout.FabaoItemId);
        Assert.Equal(-1, player.Loadout.FabaoThreshold);
        Assert.False(player.Loadout.FabaoEnabled);
        Assert.Equal(83, player.Resources.FabaoMana);
        player.ConfigureFabao("", 50, 60, true);
        using (CombatLoadouts.Enter(player, preset, Catalog))
        {
            Assert.Equal(first, player.Loadout.FabaoItemId);
            Assert.Equal(83, player.Resources.FabaoMana);
            player.Resources.FabaoMana -= 10;
        }
        Assert.Empty(player.Loadout.FabaoItemId);
        Assert.Equal(73, player.Resources.FabaoMana);
    }

    [Fact]
    public void All15Paths_AtGrade9_MatchDesignSpecValuesAndIndependentMultiplierPipeline()
    {
        Assert.Equal(15, JindanRules.AllPaths.Count);

        var baselinePlayer = CreateLevel42Player("无金丹基线");
        var baseAttrs = PlayerAttributeResolver.Resolve(baselinePlayer, Catalog);
        Assert.NotNull(baseAttrs.IndependentMultiplierLayers);
        Assert.Contains(baseAttrs.IndependentMultiplierLayers!, l => l.Id == "linggen");
        Assert.DoesNotContain(baseAttrs.IndependentMultiplierLayers!, l => l.Id == JindanRules.IndependentMultiplierLayerId);

        // 1. 攻伐脉：七杀 / 太虚 / 万法 / 无极 / 天诛
        var pQisha = CreateLevel42Player();
        pQisha.RecordJindanTribulationClear(JindanRules.PathQisha, 9);
        var aQisha = PlayerAttributeResolver.Resolve(pQisha, Catalog);
        Assert.Equal(baseAttrs.PhysicalDamageBonusPoints + 90d, aQisha.PhysicalDamageBonusPoints, 6);

        var pTaixu = CreateLevel42Player();
        pTaixu.RecordJindanTribulationClear(JindanRules.PathTaixu, 9);
        var aTaixu = PlayerAttributeResolver.Resolve(pTaixu, Catalog);
        Assert.Equal(baseAttrs.SpellDamageBonusPoints + 90d, aTaixu.SpellDamageBonusPoints, 6);

        var pWanfa = CreateLevel42Player();
        pWanfa.RecordJindanTribulationClear(JindanRules.PathWanfa, 9);
        var aWanfa = PlayerAttributeResolver.Resolve(pWanfa, Catalog);
        Assert.Equal(baseAttrs.SkillBonusPoints + 90d, aWanfa.SkillBonusPoints, 6);

        var pWuji = CreateLevel42Player();
        pWuji.RecordJindanTribulationClear(JindanRules.PathWuji, 9);
        var aWuji = PlayerAttributeResolver.Resolve(pWuji, Catalog);
        Assert.Equal(baseAttrs.TotalDamageBonusPoints + 72d, aWuji.TotalDamageBonusPoints, 6);

        var pTianzhu = CreateLevel42Player();
        pTianzhu.RecordJindanTribulationClear(JindanRules.PathTianzhu, 9);
        var aTianzhu = PlayerAttributeResolver.Resolve(pTianzhu, Catalog);
        // 天诛暴击走独立乘区：与火灵根独立乘区（×1.50）累乘而非加算 → 终值严格等于 baseAttrs.Critical × 1.45
        Assert.Equal(baseAttrs.Critical * 1.45d, aTianzhu.Critical, 6);
        Assert.Equal(baseAttrs.CriticalDamagePoints + 45d, aTianzhu.CriticalDamagePoints, 6);
        Assert.NotNull(aTianzhu.IndependentMultiplierLayers);
        var jindanLayer = Assert.Single(aTianzhu.IndependentMultiplierLayers!, l => l.Id == JindanRules.IndependentMultiplierLayerId);
        Assert.Equal(0.45d, jindanLayer.Ratios["criticalChance"], 9);

        // 2. 疾行脉：流光 / 千刃
        var pLiuguang = CreateLevel42Player();
        pLiuguang.RecordJindanTribulationClear(JindanRules.PathLiuguang, 9);
        var aLiuguang = PlayerAttributeResolver.Resolve(pLiuguang, Catalog);
        Assert.Equal(baseAttrs.ActionSpeedPoints + 72d, aLiuguang.ActionSpeedPoints, 6);

        var pQianren = CreateLevel42Player();
        pQianren.RecordJindanTribulationClear(JindanRules.PathQianren, 9);
        var aQianren = PlayerAttributeResolver.Resolve(pQianren, Catalog);
        Assert.Equal(baseAttrs.BasicAttackBonusPoints + 90d, aQianren.BasicAttackBonusPoints, 6);
        Assert.Equal(baseAttrs.AttackSpeedPoints + 90d, aQianren.AttackSpeedPoints, 6);

        // 3. 镇守脉：须弥 / 不朽 / 踏虚 / 长生 / 青华 / 天殇
        var pXumi = CreateLevel42Player();
        pXumi.RecordJindanTribulationClear(JindanRules.PathXumi, 9);
        var aXumi = PlayerAttributeResolver.Resolve(pXumi, Catalog);
        Assert.Equal(baseAttrs.Armor * 1.36d, aXumi.Armor, 6);
        Assert.Equal(baseAttrs.MagicResistance * 1.36d, aXumi.MagicResistance, 6);

        var pBuxiu = CreateLevel42Player();
        pBuxiu.RecordJindanTribulationClear(JindanRules.PathBuxiu, 9);
        var aBuxiu = PlayerAttributeResolver.Resolve(pBuxiu, Catalog);
        Assert.Equal(baseAttrs.DamageAbsorptionPoints + 72d, aBuxiu.DamageAbsorptionPoints, 6);

        var pTaxu = CreateLevel42Player();
        pTaxu.RecordJindanTribulationClear(JindanRules.PathTaxu, 9);
        var aTaxu = PlayerAttributeResolver.Resolve(pTaxu, Catalog);
        Assert.Equal(baseAttrs.Evasion * 1.54d, aTaxu.Evasion, 6);

        var pChangsheng = CreateLevel42Player();
        pChangsheng.RecordJindanTribulationClear(JindanRules.PathChangsheng, 9);
        var aChangsheng = PlayerAttributeResolver.Resolve(pChangsheng, Catalog);
        Assert.Equal(baseAttrs.MaxHitpoints * 1.45d, aChangsheng.MaxHitpoints, 6);

        var pQinghua = CreateLevel42Player();
        pQinghua.RecordJindanTribulationClear(JindanRules.PathQinghua, 9);
        var aQinghua = PlayerAttributeResolver.Resolve(pQinghua, Catalog);
        Assert.Equal(baseAttrs.Effects.HealingBonusPoints + 108d, aQinghua.Effects.HealingBonusPoints, 6);

        var pTianshang = CreateLevel42Player();
        pTianshang.RecordJindanTribulationClear(JindanRules.PathTianshang, 9);
        var aTianshang = PlayerAttributeResolver.Resolve(pTianshang, Catalog);
        Assert.Equal(baseAttrs.Effects.DamageReflectPoints + 90d, aTianshang.Effects.DamageReflectPoints, 6);

        // 4. 奇道脉：沧溟 / 鸿钧
        var pCangming = CreateLevel42Player();
        pCangming.RecordJindanTribulationClear(JindanRules.PathCangming, 9);
        var aCangming = PlayerAttributeResolver.Resolve(pCangming, Catalog);
        Assert.Equal(baseAttrs.MaxManapoints * 1.54d, aCangming.MaxManapoints, 6);

        Assert.Equal(0, JindanRules.ResolveExtraTraitCapacity(JindanRules.PathHongjun, 0));
        for (var g = 1; g <= 8; g++)
            Assert.Equal(g * 2, JindanRules.ResolveExtraTraitCapacity(JindanRules.PathHongjun, g));
        Assert.Equal(20, JindanRules.ResolveExtraTraitCapacity(JindanRules.PathHongjun, 9));
        Assert.Equal("丹成九品·天诛", JindanRules.FormatTitle(JindanRules.PathTianzhu, 9));
    }

    [Fact]
    public void MultiPathRetention_FreeSwitch_AndHongjunCapacityGuard_WorkDeterministically()
    {
        var player = CreateLevel42Player("多丹切换者");

        var first = player.RecordJindanTribulationClear(JindanRules.PathTianzhu, 9);
        Assert.True(first.IsFirstNineGrade);
        Assert.Equal(JindanRules.PathTianzhu, player.Progression.Jindan.ActivePathId);
        Assert.Equal(9, player.Progression.Jindan.GradeOf(JindanRules.PathTianzhu));
        Assert.Equal(45d, JindanRules.ResolveValuationScore(player.Progression.Jindan.PathGrades));

        // 开辟第二道途鸿钧证得九品：不移除天诛、不重复触发首次九品、道行仍封顶 45 分
        var second = player.RecordJindanTribulationClear(JindanRules.PathHongjun, 9);
        Assert.False(second.IsFirstNineGrade);
        Assert.Equal(9, player.Progression.Jindan.GradeOf(JindanRules.PathTianzhu));
        Assert.Equal(9, player.Progression.Jindan.GradeOf(JindanRules.PathHongjun));
        Assert.Equal(45d, JindanRules.ResolveValuationScore(player.Progression.Jindan.PathGrades));

        // 免渡劫切至鸿钧：特质上限 +20
        var baseCap = CombatTraitRules.CalculateCapacity(player.Progression.RealmLevel);
        player.SelectJindanPath(JindanRules.PathHongjun);
        Assert.Equal(JindanRules.PathHongjun, player.Progression.Jindan.ActivePathId);
        var hongjunCap = CombatTraitRules.CalculateCapacity(player.Progression.RealmLevel, JindanRules.PathHongjun, 9);
        Assert.Equal(baseCap + 20, hongjunCap);

        // 填满超出基础容量的特质后，尝试切回天诛必须被拦截
        var traitList = new List<string>();
        var cost = 0;
        foreach (var def in CombatTraitRules.AllTraits.Values)
        {
            if (CombatTraitRules.FindMutuallyExclusivePair([.. traitList, def.Id]) is not null) continue;
            if (cost + def.Cost <= hongjunCap)
            {
                player.Progression.UnlockedTraits[def.Id] = new TraitProgressState(def.Id, 1, 0);
                traitList.Add(def.Id);
                cost += def.Cost;
                if (cost > baseCap) break;
            }
        }
        Assert.True(cost > baseCap);
        player.Progression.SetTraits(traitList);

        var ex = Assert.Throws<DomainException>(() => player.SelectJindanPath(JindanRules.PathTianzhu));
        Assert.Equal(DomainErrorCode.Conflict, ex.Code);

        // 卸下特质后即可顺利切回天诛，且两个道途记录均完好保留
        player.Progression.SetTraits([]);
        player.SelectJindanPath(JindanRules.PathTianzhu);
        Assert.Equal(JindanRules.PathTianzhu, player.Progression.Jindan.ActivePathId);
        Assert.Equal(9, player.Progression.Jindan.GradeOf(JindanRules.PathHongjun));
    }

    [Fact]
    public void Breakthrough_RequiresFormedJindanAndFullCultivation_StopsAtHalfStepYuanying()
    {
        var realm = Catalog.RealmProgression!;
        var player = CreateLevel42Player("半步金丹守门人");
        var cap42 = HeavenGateRules.ResolveExpCapWithLinggen(42, player.Progression.HeavenGate.EffectiveValues, true, realm);
        player.Progression.Experience = cap42;

        player.RecordJindanPendingWave(JindanRules.PathWuji, 1);
        var blockedBefore = Assert.Throws<DomainException>(() => player.Breakthrough(realm));
        Assert.Equal(DomainErrorCode.Conflict, blockedBefore.Code);
        Assert.Contains("丹道未成", blockedBefore.Message);
        Assert.Equal(42, player.Progression.RealmLevel);

        player.CondenseJindan(JindanRules.PathWuji);
        player.Progression.Experience = cap42 / 2;
        Assert.Contains("修为未满", Assert.Throws<DomainException>(() => player.Breakthrough(realm)).Message);
        for (var level = 42; level < 54; level++)
        {
            player.Progression.Experience = HeavenGateRules.ResolveExpCapWithLinggen(level, player.Progression.HeavenGate.EffectiveValues, true, realm);
            player.Breakthrough(realm, Catalog.Actions);
            Assert.Equal(level + 1, player.Progression.RealmLevel);
            Assert.Equal(0, player.Progression.Experience);
        }
        var cap54 = HeavenGateRules.ResolveExpCapWithLinggen(54, player.Progression.HeavenGate.EffectiveValues, true, realm);
        player.Progression.Experience = cap54;
        var blockedAfter = Assert.Throws<DomainException>(() => player.Breakthrough(realm));
        Assert.Equal(DomainErrorCode.Conflict, blockedAfter.Code);
        Assert.Contains("半步元婴", blockedAfter.Message);
        Assert.Equal(54, player.Progression.RealmLevel);
        Assert.Equal(cap54, player.Progression.Experience);
    }

    [Fact]
    public void LoadoutPreset_AtomicSwitchIntoAndOutOfHongjun_NeverThrowsOverflow()
    {
        var player = CreateLevel42Player("配装切换者");
        player.RecordJindanTribulationClear(JindanRules.PathTianzhu, 9);
        player.RecordJindanTribulationClear(JindanRules.PathHongjun, 9);
        player.SelectJindanPath(JindanRules.PathTianzhu);

        var baseCap = CombatTraitRules.CalculateCapacity(42);
        var hongjunCap = CombatTraitRules.CalculateCapacity(42, JindanRules.PathHongjun, 9);
        var bigTraits = new List<string>();
        var cost = 0;
        foreach (var def in CombatTraitRules.AllTraits.Values)
        {
            if (CombatTraitRules.FindMutuallyExclusivePair([.. bigTraits, def.Id]) is not null) continue;
            if (cost + def.Cost <= hongjunCap)
            {
                player.Progression.UnlockedTraits[def.Id] = new TraitProgressState(def.Id, 1, 0);
                bigTraits.Add(def.Id);
                cost += def.Cost;
                if (cost > baseCap) break;
            }
        }

        // 从天诛切入鸿钧（同时带上超基础容量的特质）：先切金丹扩容再换特质，不抛异常
        var toHongjun = new PlayerLoadoutPresetConfig([], [], bigTraits, [], JindanPathId: JindanRules.PathHongjun);
        var resolved1 = PlayerLoadoutPresets.Resolve(player, toHongjun, Catalog, _ => 0);
        PlayerLoadoutPresets.Apply(player, resolved1);
        Assert.Equal(JindanRules.PathHongjun, player.Progression.Jindan.ActivePathId);
        Assert.Equal(bigTraits.Count, player.Progression.TraitIds.Count);

        // 从鸿钧切回天诛（同时清空特质）：先减特质再切金丹缩容，不抛异常
        var toTianzhu = new PlayerLoadoutPresetConfig([], [], [], [], JindanPathId: JindanRules.PathTianzhu);
        var resolved2 = PlayerLoadoutPresets.Resolve(player, toTianzhu, Catalog, _ => 0);
        PlayerLoadoutPresets.Apply(player, resolved2);
        Assert.Equal(JindanRules.PathTianzhu, player.Progression.Jindan.ActivePathId);
        Assert.Empty(player.Progression.TraitIds);

        player.Progression.RealmLevel = 43;
        player.ConfigureFabao("item.fabao-xuanbingzhu", -1, 75.5, false, 18);
        player.Resources.JindanMana = 85;
        player.Resources.FabaoMana = 300_000;
        var combat = player.CaptureSectionCheckpoint(Domain.Player.PlayerSectionKind.Combat);
        var loadout = player.CaptureSectionCheckpoint(Domain.Player.PlayerSectionKind.Loadout);
        player.ConfigureFabao("", 50, 60, true);
        player.Resources.JindanMana = player.Resources.FabaoMana = 0;
        player.RestoreSectionCheckpoint(Domain.Player.PlayerSectionKind.Combat, combat);
        player.RestoreSectionCheckpoint(Domain.Player.PlayerSectionKind.Loadout, loadout);

        // 分段回滚后再走完整编解码，验证当前储灵与配置均未丢失。
        var exported = player.ExportState();
        var writes = SectionCodec.EncodeAggregateFull(exported, BaseTime);
        var stored = writes.ToDictionary(
            w => w.SectionKind,
            w => new StoredSection(w.PlayerId, w.SectionKind, w.StateVersion, w.SchemaVersion, w.Codec, w.Payload.ToArray(), w.RawBytes, w.Checksum, w.UpdatedAt),
            StringComparer.Ordinal);
        var head = new PlayerStateHead(exported.PlayerId.Value, exported.StateVersion, SectionCodec.CurrentSchemaVersion,
            exported.LastSimulatedAt, exported.GameDataFingerprint, SectionCodec.ComputeHeadChecksum(stored.Values), BaseTime);
        var bundle = new PlayerStateBundle(
            new PlayerIdentity(exported.PlayerId.Value, exported.AccountId.Value, exported.DisplayName, BaseTime),
            head, stored, []);
        var restored = PlayerAggregate.Restore(SectionCodec.DecodeAggregate(bundle));
        Assert.Equal(JindanRules.PathTianzhu, restored.Progression.Jindan.ActivePathId);
        Assert.Equal(9, restored.Progression.Jindan.GradeOf(JindanRules.PathTianzhu));
        Assert.Equal(9, restored.Progression.Jindan.GradeOf(JindanRules.PathHongjun));
        Assert.Equal(85, restored.Resources.JindanMana);
        Assert.Equal(300_000, restored.Resources.FabaoMana);
        Assert.Equal(18, restored.Loadout.FabaoEnhancementLevel);
        Assert.Equal("item.fabao-xuanbingzhu", restored.Loadout.FabaoItemId);
        Assert.Equal(-1, restored.Loadout.JindanThreshold);
        Assert.Equal(75.5, restored.Loadout.FabaoThreshold);
        Assert.False(restored.Loadout.FabaoEnabled);
    }

    [Fact]
    public void TwoStageJindanFlow_ChooseReselectPreservesPendingWaves_CondenseActivates_AndRoundTripsSectionCodec()
    {
        var player = CreateLevel42Player("二段式择道修士");
        var cap42 = GenjiRules.ResolveEffectiveExpCap(
            42, player.Progression.HeavenGate.EffectiveValues, player.Progression.HeavenGate.Entered, Catalog.RealmProgression);
        player.Progression.Experience = cap42;

        // 1. 首次选定天诛道途并击破前 3 重：仅记录待凝丹重数，不立刻成丹也不生效金丹属性与道行
        Assert.True(player.ChooseJindanPath(JindanRules.PathTianzhu, Catalog.RealmProgression));
        Assert.Equal(JindanRules.PathTianzhu, player.Progression.Jindan.SelectedPathId);
        player.RecordJindanPendingWave(JindanRules.PathTianzhu, 3);
        Assert.False(player.Progression.Jindan.HasAnyGrade);
        Assert.Null(player.Progression.Jindan.ActivePathId);
        Assert.Equal(0, player.Progression.Jindan.GradeOf(JindanRules.PathTianzhu));
        Assert.Equal(3, player.Progression.Jindan.PendingWaveOf(JindanRules.PathTianzhu));
        Assert.Equal(3, player.Progression.Jindan.EffectiveWaveOf(JindanRules.PathTianzhu));
        Assert.Equal(0d, JindanRules.ResolveValuationScore(player.Progression.Jindan.PathGrades));
        var attrsPending = PlayerAttributeResolver.Resolve(player, Catalog);
        Assert.DoesNotContain(attrsPending.IndependentMultiplierLayers!, l => l.Id == JindanRules.IndependentMultiplierLayerId);

        // 2. 重选七杀道途并击破 9 重：天诛原 3 重独立保留，七杀亦保持待凝丹态
        Assert.True(player.ChooseJindanPath(JindanRules.PathQisha, Catalog.RealmProgression));
        Assert.Equal(JindanRules.PathQisha, player.Progression.Jindan.SelectedPathId);
        Assert.Equal(3, player.Progression.Jindan.PendingWaveOf(JindanRules.PathTianzhu));
        player.RecordJindanPendingWave(JindanRules.PathQisha, 9);
        Assert.Equal(9, player.Progression.Jindan.PendingWaveOf(JindanRules.PathQisha));
        Assert.False(player.Progression.Jindan.HasAnyGrade);

        // 3. SectionCodec v65 持久化往返保真（SelectedPathId 与 PendingWaves 完整还原）
        var exported = player.ExportState();
        var writes = SectionCodec.EncodeAggregateFull(exported, BaseTime);
        var stored = writes.ToDictionary(
            w => w.SectionKind,
            w => new StoredSection(w.PlayerId, w.SectionKind, w.StateVersion, w.SchemaVersion, w.Codec, w.Payload.ToArray(), w.RawBytes, w.Checksum, w.UpdatedAt),
            StringComparer.Ordinal);
        var head = new PlayerStateHead(exported.PlayerId.Value, exported.StateVersion, SectionCodec.CurrentSchemaVersion,
            exported.LastSimulatedAt, exported.GameDataFingerprint, SectionCodec.ComputeHeadChecksum(stored.Values), BaseTime);
        var bundle = new PlayerStateBundle(
            new PlayerIdentity(exported.PlayerId.Value, exported.AccountId.Value, exported.DisplayName, BaseTime),
            head, stored, []);
        var restored = PlayerAggregate.Restore(SectionCodec.DecodeAggregate(bundle));
        Assert.Equal(JindanRules.PathQisha, restored.Progression.Jindan.SelectedPathId);
        Assert.Equal(3, restored.Progression.Jindan.PendingWaveOf(JindanRules.PathTianzhu));
        Assert.Equal(9, restored.Progression.Jindan.PendingWaveOf(JindanRules.PathQisha));
        Assert.False(restored.Progression.Jindan.HasAnyGrade);

        // 4. 满队列仍允许置顶加入金丹天劫，恢复时保留全部行动及其实例战报。
        var cultivationActionId = PlayerAggregate.ResolveHighestAvailableCultivation(Catalog.Actions, 42)!.Id;
        for (var i = 0; i < PlayerAggregate.MaxActionQueueLength; i++)
        {
            restored.Enqueue(new ActionIntent(cultivationActionId, RepeatCount: 1), BaseTime, Catalog.Actions);
        }
        Assert.Equal(PlayerAggregate.MaxActionQueueLength, restored.Actions.Count);
        restored.EnqueuePriority(
            new ActionIntent(new ActionId(JindanTribulationRules.TribulationActionId), RepeatCount: 1, TargetItemId: JindanRules.PathTianzhu),
            BaseTime, Catalog.Actions);
        foreach (var action in restored.Actions)
            restored.EnsureActionReport(action.Id, action.Intent.ActionId, "修炼", BaseTime);
        restored = PlayerAggregate.Restore(restored.ExportState());
        Assert.Equal(PlayerAggregate.MaxActionQueueLength + 1, restored.Actions.Count);
        Assert.All(restored.Actions, action => Assert.NotNull(restored.Duel.ReportFor(action.Id)));
        Assert.Equal(JindanTribulationRules.TribulationActionId, restored.Actions[0].Intent.ActionId.Value);

        // 5. 手动点击「突破」凝丹：当前选定道途（七杀 9 重）正式成丹、触发首九品、清空 SelectedPathId，原天诛 3 重仍保留在 PendingWaves 供后续续渡或凝丹
        var condensed = restored.CondenseJindan();
        Assert.Equal(JindanRules.PathQisha, condensed.PathId);
        Assert.Equal(9, condensed.Grade);
        Assert.True(condensed.IsFirstNineGrade);
        Assert.True(restored.Progression.Jindan.HasAnyGrade);
        Assert.Equal(JindanRules.PathQisha, restored.Progression.Jindan.ActivePathId);
        Assert.Equal(9, restored.Progression.Jindan.GradeOf(JindanRules.PathQisha));
        Assert.Null(restored.Progression.Jindan.SelectedPathId);
        Assert.Equal(0, restored.Progression.Jindan.PendingWaveOf(JindanRules.PathQisha));
        Assert.Equal(3, restored.Progression.Jindan.PendingWaveOf(JindanRules.PathTianzhu));
        Assert.Equal(45d, JindanRules.ResolveValuationScore(restored.Progression.Jindan.PathGrades));

        // 后续在金丹面板也可直接把试水遗留的天诛 3 重凝入 PathGrades（不重复触发首九品）
        var condensedSecond = restored.CondenseJindan(JindanRules.PathTianzhu);
        Assert.Equal(3, condensedSecond.Grade);
        Assert.False(condensedSecond.IsFirstNineGrade);
        Assert.Equal(3, restored.Progression.Jindan.GradeOf(JindanRules.PathTianzhu));
        Assert.Equal(0, restored.Progression.Jindan.PendingWaveOf(JindanRules.PathTianzhu));
    }

    [Fact]
    public void TribulationCloud_ScalesWithChallengerRealmLevel_AndHasFiveZeroCdAbilities()
    {
        var expected42 = Catalog.ExpectedAttributes!.At(42);
        var (cloud1, _) = JindanTribulationRules.BuildCloudTemplate(JindanRules.PathWanfa, 1, 42, Catalog);
        var (cloud9, _) = JindanTribulationRules.BuildCloudTemplate(JindanRules.PathWanfa, 9, 42, Catalog);
        var (wuji1, _) = JindanTribulationRules.BuildCloudTemplate(JindanRules.PathWuji, 1, 42, Catalog);

        Assert.Equal("震雷", JindanTribulationRules.CloudForWave(1).Name);
        Assert.Equal("寂灭", JindanTribulationRules.CloudForWave(9).Name);
        Assert.Equal(expected42.Hp * 7.5, cloud1.Stats.MaxHitpoints, 6);
        Assert.Equal(expected42.Hp * 100.0, cloud9.Stats.MaxHitpoints, 6);
        // 震雷自带「气感充盈」（术攻 +5%）、寂灭自带「天煞狂骨」（双攻 +45%、免爆 -25%）与「藏锋」（技能增幅 +10）
        Assert.Equal(expected42.Ap * 1.00 * 1.05, cloud1.Stats.SpellAttack, 6);
        Assert.Equal(expected42.Eva * 1.00 * 0.5, cloud1.Stats.Evasion, 6);
        Assert.Equal(expected42.Cavoid * 4.50 * 0.5 * 0.75, cloud9.Stats.CriticalResistance, 6);
        Assert.Equal(10d, cloud9.Stats.SkillBonusPoints, 6);
        // 无极磨炼：全基础属性 ×1.10 且额外 +50 总免伤
        Assert.Equal(expected42.Hp * 7.5 * 1.10, wuji1.Stats.MaxHitpoints, 6);
        Assert.Equal(50d, wuji1.Stats.DamageAbsorptionPoints, 6);

        // 全部九重天劫均不含「劫云」二字、自带各自专属且已注册的主题特质，且九重特质组合互不重复
        var distinctTraitSets = new HashSet<string>(StringComparer.Ordinal);
        for (var w = 1; w <= JindanTribulationRules.TotalWaves; w++)
        {
            var def = JindanTribulationRules.CloudForWave(w);
            Assert.DoesNotContain("劫云", def.Name);
            Assert.NotEmpty(def.BaseTraitIds);
            Assert.All(def.BaseTraitIds, tid => Assert.True(CombatTraitRules.AllTraits.ContainsKey(tid), $"未知特质 {tid}"));
            Assert.True(distinctTraitSets.Add(string.Join(",", def.BaseTraitIds.OrderBy(x => x, StringComparer.Ordinal))),
                $"第 {w} 重特质组合与其他重重复");
        }

        // 鸿钧磨炼：在每重固有特质之上再叠加 1~3 项高阶机制特质，并将本场全特质等级升至 Lv.10
        var (hongjun1, _) = JindanTribulationRules.BuildCloudTemplate(JindanRules.PathHongjun, 1, 42, Catalog);
        var (hongjun9, _) = JindanTribulationRules.BuildCloudTemplate(JindanRules.PathHongjun, 9, 42, Catalog);
        Assert.Equal(3, hongjun1.Stats.Traits!.Count);
        Assert.Equal(7, hongjun9.Stats.Traits!.Count);
        Assert.All(hongjun1.Stats.Traits!, tid => Assert.Equal(JindanTribulationRules.HongjunTraitLevel, hongjun1.Stats.TraitLevels![tid]));
        Assert.All(hongjun9.Stats.Traits!, tid => Assert.Equal(JindanTribulationRules.HongjunTraitLevel, hongjun9.Stats.TraitLevels![tid]));
        // 鸿钧 Lv.10 气感充盈：正向 +5% × (1 + 0.05×9) = +7.25%
        Assert.Equal(expected42.Ap * 1.00 * (1 + 0.05 * 1.45), hongjun1.Stats.SpellAttack, 6);

        // 第 9 重拥有 4 个血线阶段（100%/75%/50%/30%），末段（<=30%）启用五阶寂灭黑雷（技能表末位下标 4）
        Assert.NotNull(cloud9.SkillPhases);
        Assert.Equal(4, cloud9.SkillPhases!.Count);
        Assert.Equal(JindanTribulationRules.AbilityJimie, cloud9.Skills![4].Ability.GetProperty("id").GetString());
        Assert.Contains(4, cloud9.SkillPhases[^1].SkillIndices);

        // 全部 5 阶天雷均为 0 冷却、0 蓝耗且 monsterOnly
        string[] fiveAbilities =
        [
            JindanTribulationRules.AbilityYimu,
            JindanTribulationRules.AbilityBinghuo,
            JindanTribulationRules.AbilityJiuxiao,
            JindanTribulationRules.AbilityDutian,
            JindanTribulationRules.AbilityJimie
        ];
        foreach (var id in fiveAbilities)
        {
            Assert.True(Catalog.Abilities.TryGetValue(id, out var ab), $"缺少天劫技能 {id}");
            Assert.Equal(0d, ab.GetProperty("cooldownMilliseconds").GetDouble());
            Assert.Equal(0d, ab.GetProperty("manaCost").GetDouble());
            Assert.True(ab.GetProperty("monsterOnly").GetBoolean());
        }
    }
}

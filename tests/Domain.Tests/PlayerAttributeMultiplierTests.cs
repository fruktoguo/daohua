namespace Domain.Tests;

/// <summary>
/// 百分比加成乘区门禁（总纲 §3.2 / §7.7.5.1）：
/// 1. 装备百分比与特质百分比在【常驻外物大乘区】内严格加算合并；
/// 2. 五系灵根 11 项基础战斗百分比为独立乘区（× (1 + linggenRatio)），水灵根回血/回蓝百分比仍并入常驻外物大乘区加算；
/// 3. 不同的 Buff 百分比在【Buff 乘区】内严格加算合并（如两个 20% 加算为 40% 即 1.4x，而非 1.44x）；
/// 4. 六维资质百分比独立放大。
/// </summary>
public sealed class PlayerAttributeMultiplierTests
{
    private static readonly DateTimeOffset Baseline = new(2026, 1, 1, 0, 0, 0, TimeSpan.Zero);

    private static PlayerAggregate CreatePlayer(GameDataCatalog catalog)
        => PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "乘区测试", Baseline, catalog.Fingerprint);

    [Fact]
    public void Equipment_Trait_CombineAdditively_LinggenIsIndependentMultiplier()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var player = CreatePlayer(catalog);
        var baseAttr = catalog.BaseAttributes!.At(player.Progression.RealmLevel);

        // 1. 金灵根 100 点：物攻 +50% (0.50，独立乘区)
        player.Progression.HeavenGate.Apply(
            new LinggenValues(Metal: 100, Wood: 0, Water: 0, Fire: 0, Earth: 0),
            new LinggenValues(Metal: 100, Wood: 0, Water: 0, Fire: 0, Earth: 0),
            entered: true, rerollCount: 0);

        // 2. 特质天生蛮力 (trait.tianshengmanli)：物攻 +5% (0.05)
        player.Progression.TraitIds.Add("trait.tianshengmanli");
        player.Progression.UnlockedTraits["trait.tianshengmanli"] = new("trait.tianshengmanli", 1, 0);

        // 3. 装备青锋剑 (equipment.qingfeng-sword)：物攻 +15% (0.15)，物攻固定值 +15
        const string swordId = "equipment.qingfeng-sword";
        player.Loadout.EquippedItemIds.Add(new ItemId(swordId));
        player.Loadout.Equipment.Add(new PlayerEquipmentSlot(swordId, EnhancementLevel: 0));

        var resolved = PlayerAttributeResolver.Resolve(player, catalog);

        // 配表属性提取
        var sword = catalog.RawEquipments[swordId];
        var swordFlat = sword.GetProperty("flatStats").GetProperty("physicalAttack").GetDouble();
        var swordRatio = sword.GetProperty("baseStatRatios").GetProperty("physicalAttack").GetDouble();

        // 特质 0.05 + 装备 0.15 在常驻外物大乘区加算（1.20x）；灵根 +50% 为独立乘区（再 ×1.50）
        var expectedAttack = (baseAttr.Ad + swordFlat) * (1.0 + 0.05 + swordRatio) * (1.0 + 0.50);
        Assert.Equal(expectedAttack, resolved.PhysicalAttack, precision: 6);

        // 灵根不再与装备/特质加算：旧加算结果必须与实际值不同
        var oldAdditive = (baseAttr.Ad + swordFlat) * (1.0 + 0.50 + 0.05 + swordRatio);
        Assert.NotEqual(oldAdditive, resolved.PhysicalAttack);
    }

    [Fact]
    public void MultipleBuffs_CombineAdditivelyInBuffMultiplier()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var player = CreatePlayer(catalog);
        var baseAttr = catalog.BaseAttributes!.At(player.Progression.RealmLevel);
        var expires = Baseline.AddMinutes(5).ToUnixTimeSeconds();

        // 施加两个不同的面板 Buff，各自提供 +20% (0.20) 物理攻击
        player.Buffs.Active.Add(new ActiveBuff(
            "buff.test-attack-a",
            expires,
            StatRatios: new Dictionary<string, double> { ["physicalAttack"] = 0.20 }));

        player.Buffs.Active.Add(new ActiveBuff(
            "buff.test-attack-b",
            expires,
            StatRatios: new Dictionary<string, double> { ["physicalAttack"] = 0.20 }));

        var resolved = PlayerAttributeResolver.Resolve(player, catalog);

        // 两个 Buff 加算：20% + 20% = 40% (1.40x)
        var expectedAttack = baseAttr.Ad * (1.0 + 0.40);
        Assert.Equal(expectedAttack, resolved.PhysicalAttack, precision: 6);

        // 严禁连乘 1.2 * 1.2 = 1.44x
        var forbiddenMultiplicative = baseAttr.Ad * 1.20 * 1.20;
        Assert.NotEqual(forbiddenMultiplicative, resolved.PhysicalAttack);
    }

    [Fact]
    public void CultivationExpBonus_ScalesWithInternalAbilityLevel()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var player = CreatePlayer(catalog);

        // 1. 装备 1 级《炼精化气诀》
        const string internalId = "ability.lianjing-huaqi-jue";
        player.LearnAbility(new(internalId));
        player.Loadout.AbilitySlots[0] = new PlayerAbilitySlot(internalId, 1);

        var resolvedLv1 = PlayerAttributeResolver.Resolve(player, catalog);
        // Lv1 基础点数为 20
        Assert.Equal(20.0, resolvedLv1.CultivationExpBonusPoints, precision: 6);
        Assert.Equal(0.0, resolvedLv1.CombatExpBonusPoints, precision: 6);

        // 2. 升为 2 级（+5% 成长：20 * 1.05 = 21）
        player.Loadout.AbilitySlots[0] = new PlayerAbilitySlot(internalId, 2);
        var resolvedLv2 = PlayerAttributeResolver.Resolve(player, catalog);
        Assert.Equal(21.0, resolvedLv2.CultivationExpBonusPoints, precision: 6);

        // 3. 升为 5 级（成长 1 + 0.05 * 4 = 1.20：20 * 1.2 = 24）
        player.Loadout.AbilitySlots[0] = new PlayerAbilitySlot(internalId, 5);
        var resolvedLv5 = PlayerAttributeResolver.Resolve(player, catalog);
        Assert.Equal(24.0, resolvedLv5.CultivationExpBonusPoints, precision: 6);

        // 4. 换装 1 级《焚血功》：产生 -10 战斗修为获取
        const string fenxueId = "ability.fenxue-gong";
        player.LearnAbility(new(fenxueId));
        player.Loadout.AbilitySlots[0] = new PlayerAbilitySlot(fenxueId, 1);
        var resolvedFenxue = PlayerAttributeResolver.Resolve(player, catalog);
        Assert.Equal(0.0, resolvedFenxue.CultivationExpBonusPoints, precision: 6);
        Assert.Equal(-10.0, resolvedFenxue.CombatExpBonusPoints, precision: 6);
    }

    [Fact]
    public void SpecialEquipments_And_BreakPowerAlias_ResolveIntoPlayerAttributes()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var baseline = CreatePlayer(catalog);
        var baseAttrs = PlayerAttributeResolver.Resolve(baseline, catalog);

        var equipped = CreatePlayer(catalog);
        string[] specialIds =
        [
            "equipment.baihu-dagger",
            "equipment.rongling-pendant",
            "equipment.handi-armor",
            "equipment.duanchen-blade",
            "equipment.mingsha-crown",
            "equipment.fentian-greaves",
            "equipment.demon-core-staff"
        ];
        foreach (var id in specialIds)
        {
            equipped.Loadout.EquippedItemIds.Add(new ItemId(id));
            equipped.Loadout.Equipment.Add(new PlayerEquipmentSlot(id, EnhancementLevel: 0));
        }

        var resolved = PlayerAttributeResolver.Resolve(equipped, catalog);

        // 断尘残刃剑 flatStats.breakPower=19 必须正确并入 BreakPower，不再被 "break" 键名错位静默吞掉。
        Assert.Equal(baseAttrs.BreakPower + 19.0, resolved.BreakPower, precision: 6);
        Assert.Equal(baseAttrs.AttackSpeedPoints + 15.0, resolved.AttackSpeedPoints, precision: 6);
        // 其余 6 件稀有特殊装备专属通道同步验证
        Assert.Equal(baseAttrs.CriticalDamagePoints + 30.0, resolved.CriticalDamagePoints, precision: 6);
        Assert.Equal(baseAttrs.DropBonusPoints + 5.0, resolved.DropBonusPoints, precision: 6);
        Assert.Equal(baseAttrs.Effects.DamageReflectPoints + 11.0, resolved.Effects.DamageReflectPoints, precision: 6);
        // 撼地金刚铠、九幽煞骨冠、陨星踏虚胫分别提供 2、10、2 点通用减伤。
        Assert.Equal(baseAttrs.DamageAbsorptionPoints + 14.0, resolved.DamageAbsorptionPoints, precision: 6);
        Assert.Equal(baseAttrs.ActionSpeedPoints + 10.0, resolved.ActionSpeedPoints, precision: 6);
        // 行动速度仅影响战斗内动作/吟唱读条，不得渗入寻怪速度通道
        Assert.Equal(baseAttrs.SearchSpeedPoints, resolved.SearchSpeedPoints, precision: 6);
        Assert.Equal(baseAttrs.CooldownReductionPoints + 15.0, resolved.CooldownReductionPoints, precision: 6);
    }

    [Theory]
    [InlineData("equipment.qingfeng-sword", "equipment.jiujie-staff")]
    [InlineData("equipment.xuantie-sword", "equipment.kuteng-staff")]
    [InlineData("equipment.pogang-sword", "equipment.chaoyuan-staff")]
    [InlineData("equipment.duanchen-blade", "equipment.demon-core-staff")]
    public void PhysicalDpsWeapons_PhysicalDamageBonusMatchesSpellStaves(string swordId, string staffId)
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var swordBonus = catalog.RawEquipments[swordId].GetProperty("flatStats")
            .GetProperty("physicalDamageBonusPoints").GetDouble();
        var staffBonus = catalog.RawEquipments[staffId].GetProperty("flatStats")
            .GetProperty("spellDamageBonusPoints").GetDouble();
        Assert.Equal(staffBonus, swordBonus, precision: 9);

        var baseline = CreatePlayer(catalog);
        var baseAttrs = PlayerAttributeResolver.Resolve(baseline, catalog);

        var equipped = CreatePlayer(catalog);
        equipped.Loadout.EquippedItemIds.Add(new ItemId(swordId));
        equipped.Loadout.Equipment.Add(new PlayerEquipmentSlot(swordId, EnhancementLevel: 0));
        var resolved = PlayerAttributeResolver.Resolve(equipped, catalog);

        Assert.Equal(baseAttrs.PhysicalDamageBonusPoints + staffBonus, resolved.PhysicalDamageBonusPoints, precision: 9);
    }

    [Fact]
    public void SpellDpsEquipment_SkillBonusIsHalfOfSpellDamageBonus()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var checkedCount = 0;
        foreach (var (id, raw) in catalog.RawEquipments)
        {
            if (!raw.TryGetProperty("flatStats", out var flat)
                || !flat.TryGetProperty("spellDamageBonusPoints", out var spellBonusProp))
                continue;
            var spellBonus = spellBonusProp.GetDouble();
            Assert.True(flat.TryGetProperty("skillBonusPoints", out var skillBonusProp),
                $"{id} 配置了 spellDamageBonusPoints={spellBonus}，必须同步配置半额 skillBonusPoints。");
            Assert.Equal(spellBonus * 0.5, skillBonusProp.GetDouble(), precision: 9);
            checkedCount++;
        }
        Assert.Equal(32, checkedCount);
    }

    [Fact]
    public void PlayerDefense_DoublesRealmAndRootFlatsButNotRatiosOrEquipment()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var progression = catalog.RealmProgression!;
        var player = CreatePlayer(catalog);
        player.Progression.RealmLevel = 30;
        var native = catalog.BaseAttributes!.At(30);
        Assert.Equal(68, native.Armor);
        Assert.Equal(56, native.Mr);

        var bare = PlayerAttributeResolver.Resolve(player, catalog);
        Assert.Equal(136, bare.Armor);
        Assert.Equal(112, bare.MagicResistance);
        Assert.Equal(native.Hp, bare.MaxHitpoints);
        Assert.Equal(native.Ad, bare.PhysicalAttack);
        Assert.Equal(native.Ap, bare.SpellAttack);

        player.Loadout.CoreAttributes = new PlayerCoreAttributes(
            StaminaExp: progression.RootCumulativeExpFor(10),
            MeridiansExp: progression.RootCumulativeExpFor(20));
        const string armorId = "equipment.yulin-armor";
        player.Loadout.EquippedItemIds.Add(new ItemId(armorId));
        player.Loadout.Equipment.Add(new PlayerEquipmentSlot(armorId, EnhancementLevel: 0));
        var equipped = PlayerAttributeResolver.Resolve(player, catalog);

        // 鱼鳞甲的固定值在六维乘区之后加入，只吃既有装备防御倍率。
        Assert.Equal(((136 + 20) * 1.10 + 24) * 1.52, equipped.Armor, precision: 9);
        Assert.Equal(((112 + 40) * 1.20 + 8) * 1.12, equipped.MagicResistance, precision: 9);
        Assert.Equal(2, equipped.DamageAbsorptionPoints);
    }

    [Theory]
    [InlineData(1, 1, 0)]
    [InlineData(6, 1, 0)]
    [InlineData(7, 2, 0)]
    [InlineData(9, 2, 0)]
    [InlineData(13, 3, 0)]
    [InlineData(18, 3, 0)]
    [InlineData(19, 3, 0)]
    [InlineData(22, 4, 0)]
    [InlineData(25, 5, 0)]
    [InlineData(28, 6, 0)]
    [InlineData(30, 6, 0)]
    [InlineData(31, 6, 0)]
    [InlineData(34, 7, 10)]
    [InlineData(127, 30, 0)]
    public void EquipmentRecovery_IncreasesOnlyFixedHpRegenAtMiddleRealmBreaks(
        int level, double multiplier, double enhancement)
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var player = CreatePlayer(catalog);
        player.Progression.RealmLevel = level;
        var bare = PlayerAttributeResolver.Resolve(player, catalog);
        var realm = catalog.BaseAttributes!.At(level);
        // 基础自愈锚点同属角色自身来源，随玩家境界乘中境界阶梯（总纲 §7.9.2，TASK-20261204-01）。
        Assert.Equal(realm.HpRegen * multiplier, bare.HpRegen, precision: 9);
        Assert.Equal(realm.MpRegen, bare.MpRegen, precision: 9);

        const string pendant = "equipment.shouya-pendant"; // 白板 +3 回血
        const string flask = "equipment.ganlu-flask";     // 白板 +2 回血、+1 回灵
        foreach (var id in new[] { pendant, flask })
        {
            player.Loadout.EquippedItemIds.Add(new ItemId(id));
            player.Loadout.Equipment.Add(new PlayerEquipmentSlot(id, enhancement));
        }
        var geared = PlayerAttributeResolver.Resolve(player, catalog);
        var scale = Math.Pow(1.05, enhancement);
        Assert.Equal((3 + 2) * scale * multiplier, geared.HpRegen - bare.HpRegen, precision: 9);
        Assert.Equal(scale, geared.MpRegen - bare.MpRegen, precision: 9);
    }

    [Fact]
    public void ConsumableBuffHpRegen_ScalesByItemLevelAtCatalogLoad()
    {
        var catalog = GameDataCatalog.LoadEmbedded();

        // 消耗品 Buff 固定回血按物品自身等级在目录加载层预乘中境界阶梯（总纲 §7.9.2）：
        // 止血散 Lv1 ×1 / 生肌膏 Lv9 ×2 / 黄芽丹 Lv18 ×3 / 玄元丹 Lv30 ×6；灵力回复不参与。
        static double BuffHpRegen(GameDataCatalog catalog, string itemId)
            => catalog.RawItems[itemId].GetProperty("consumable").GetProperty("buffs")[0].GetProperty("hpRegen").GetDouble();
        Assert.Equal(36.0, BuffHpRegen(catalog, "item.zhixue-powder"), precision: 9);
        Assert.Equal(144.0, BuffHpRegen(catalog, "item.shengji-balm"), precision: 9);
        Assert.Equal(450.0, BuffHpRegen(catalog, "item.huangya-pill"), precision: 9);
        Assert.Equal(2280.0, BuffHpRegen(catalog, "item.xuanyuan-pill"), precision: 9);

        // 回蓝 Buff 与后段减伤点数保持配表白板原值，不随阶梯放大。
        var shunqi = catalog.RawItems["item.shunqi-pill"].GetProperty("consumable").GetProperty("buffs")[0];
        Assert.Equal(24.0, shunqi.GetProperty("mpRegen").GetDouble(), precision: 9);
        var shengji = catalog.RawItems["item.shengji-balm"].GetProperty("consumable").GetProperty("buffs")[0];
        Assert.Equal(15.0, shengji.GetProperty("damageAbsorptionPoints").GetDouble(), precision: 9);
    }

    [Fact]
    public void LoadEmbedded_DoublesEquipmentDefenseStatsWithoutScalingOutputOrDamageReduction()
    {
        var catalog = GameDataCatalog.LoadEmbedded();

        var armor = catalog.RawEquipments["equipment.yulin-armor"];
        Assert.Equal(0.52, armor.GetProperty("baseStatRatios").GetProperty("physicalArmor").GetDouble(), precision: 9);
        Assert.Equal(0.12, armor.GetProperty("baseStatRatios").GetProperty("spellResistance").GetDouble(), precision: 9);
        var armorFlat = armor.GetProperty("flatStats");
        Assert.Equal(32.0, armorFlat.GetProperty("maxHitpoints").GetDouble(), precision: 9);
        Assert.Equal(24.0, armorFlat.GetProperty("physicalArmor").GetDouble(), precision: 9);
        Assert.Equal(8.0, armorFlat.GetProperty("spellResistance").GetDouble(), precision: 9);
        Assert.Equal(2.0, armorFlat.GetProperty("damageAbsorptionPoints").GetDouble(), precision: 9);
        Assert.Equal(200.0, armorFlat.GetProperty("threatBonusPoints").GetDouble(), precision: 9);

        var blade = catalog.RawEquipments["equipment.zhansha-blade"];
        Assert.Equal(0.10, blade.GetProperty("baseStatRatios").GetProperty("physicalAttack").GetDouble(), precision: 9);
        Assert.Equal(0.52, blade.GetProperty("baseStatRatios").GetProperty("physicalArmor").GetDouble(), precision: 9);
        var bladeFlat = blade.GetProperty("flatStats");
        Assert.Equal(10.0, bladeFlat.GetProperty("physicalAttack").GetDouble(), precision: 9);
        Assert.Equal(36.0, bladeFlat.GetProperty("physicalArmor").GetDouble(), precision: 9);

        var greaves = catalog.RawEquipments["equipment.fentian-greaves"];
        Assert.Equal(0.32, greaves.GetProperty("baseStatRatios").GetProperty("evasion").GetDouble(), precision: 9);
        Assert.Equal(20.0, greaves.GetProperty("flatStats").GetProperty("evasion").GetDouble(), precision: 9);
        Assert.Equal(14.0, greaves.GetProperty("flatStats").GetProperty("criticalAvoidance").GetDouble(), precision: 9);
        Assert.Equal(10.0, greaves.GetProperty("flatStats").GetProperty("actionSpeedPoints").GetDouble(), precision: 9);

        var ring = catalog.RawEquipments["equipment.chiwen-ring"];
        Assert.Equal(0.05, ring.GetProperty("baseStatRatios").GetProperty("physicalAttack").GetDouble(), precision: 9);
        Assert.Equal(5.0, ring.GetProperty("flatStats").GetProperty("physicalAttack").GetDouble(), precision: 9);
        Assert.Equal(7.0, ring.GetProperty("flatStats").GetProperty("criticalChance").GetDouble(), precision: 9);
        Assert.Equal(5.0, ring.GetProperty("flatStats").GetProperty("hitpointRegen").GetDouble(), precision: 9);
    }

    [Fact]
    public void ActionSpeed_DoesNotAffectWaveSearchDuration_WhileWaterLinggenDoes()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var encounter = catalog.CombatEncounters.Values.First(e => !catalog.Dungeons.ContainsKey(e.Id));
        var player = CreatePlayer(catalog);

        // 装配飞燕功（行动速度 +3.75 点）并穿戴陨星踏虚胫（行动速度 +10 点）
        player.Loadout.AbilitySlots.Add(new PlayerAbilitySlot("ability.feiyan-gong", 1));
        player.Loadout.EquippedItemIds.Add(new ItemId("equipment.fentian-greaves"));
        player.Loadout.Equipment.Add(new PlayerEquipmentSlot("equipment.fentian-greaves", EnhancementLevel: 0));

        var withActionSpeed = PlayerAttributeResolver.Resolve(player, catalog);
        Assert.Equal(13.75, withActionSpeed.ActionSpeedPoints, precision: 6);
        Assert.Equal(0.0, withActionSpeed.SearchSpeedPoints, precision: 6);

        var waveSearch = SimulationEngine.CreateCombatSearchState(
            player, encounter, CombatExpeditionPhase.Search, catalog, completedRepeats: 1, waveNumber: 2);
        Assert.Equal(encounter.RespawnSeconds, waveSearch.PhaseDurationSeconds, precision: 6);

        // 水灵根 100 点独立提供 +20 寻怪速度，不受行动速度影响且正确缩短波间寻怪
        player.Progression.HeavenGate.Apply(
            new LinggenValues(Metal: 0, Wood: 0, Water: 100, Fire: 0, Earth: 0),
            new LinggenValues(Metal: 0, Wood: 0, Water: 100, Fire: 0, Earth: 0),
            entered: true, rerollCount: 0);

        var withWater = PlayerAttributeResolver.Resolve(player, catalog);
        Assert.Equal(13.75, withWater.ActionSpeedPoints, precision: 6);
        Assert.Equal(20.0, withWater.SearchSpeedPoints, precision: 6);

        var waterWaveSearch = SimulationEngine.CreateCombatSearchState(
            player, encounter, CombatExpeditionPhase.Search, catalog, completedRepeats: 1, waveNumber: 2);
        Assert.Equal(encounter.RespawnSeconds / 1.2, waterWaveSearch.PhaseDurationSeconds, precision: 6);
    }

    [Fact]
    public void HitpointRegenLadder_ScalesStamina_WhileKeepingNodeBuildingAndPreScaledPillUnscaled()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var progression = catalog.RealmProgression!;
        var player = CreatePlayer(catalog);
        player.Progression.RealmLevel = 30; // M(30) = 6
        player.Loadout.CoreAttributes = new PlayerCoreAttributes(
            StaminaExp: progression.RootCumulativeExpFor(20)); // 体魄 20 点：+10 固定回血、+20% 百分比回血

        var anchor = catalog.BaseAttributes!.At(30);
        var withStamina = PlayerAttributeResolver.Resolve(player, catalog);
        Assert.Equal((anchor.HpRegen + 20 * 0.5) * 1.20 * 6.0, withStamina.HpRegen, precision: 9);

        // 节点建筑回春阵（+12）与已预乘丹药 Buff（+36）位于后段 hpRegenFlat，不再重复乘玩家境界阶梯 ×6。
        player.World.NodeBuildingNodeId = player.World.NodeId;
        player.World.NodeBuildingEffects = new BuildingEffectSet(CombatHitpointRegen: 12.0);
        player.Buffs.Active.Add(new ActiveBuff(
            "buff.zhixue",
            double.MaxValue,
            1,
            "止血",
            "item.zhixue-powder",
            Effects: [new BuffEffect(BuffEffectChannel.HpRegen, 36.0)]));

        var combined = PlayerAttributeResolver.Resolve(player, catalog);
        Assert.Equal(withStamina.HpRegen + 12.0 + 36.0, combined.HpRegen, precision: 9);
    }

    [Fact]
    public void ResistanceScale_EqualsSquaredTier_ForPlayersAndMonsters()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var player = CreatePlayer(catalog);
        var tierAnchors = new (int Level, int Tier, double ExpectedScale)[]
        {
            (1, 1, 1),
            (17, 1, 1),
            (18, 2, 4),
            (29, 2, 4),
            (30, 3, 9),
            (42, 4, 16),
            (66, 6, 36),
            (126, 11, 121),
            (127, 12, 144),
        };

        foreach (var (level, tier, expectedScale) in tierAnchors)
        {
            Assert.Equal(tier, catalog.BaseAttributes!.TierAt(level));
            Assert.Equal(expectedScale, CombatGrowthCurve.ResistanceScaleForTier(tier));
            player.Progression.RealmLevel = level;
            var resolved = PlayerAttributeResolver.Resolve(player, catalog);
            Assert.Equal(expectedScale, resolved.ResistanceScale);
            Assert.Equal(expectedScale, resolved.ToCombatant(0).ResistanceScale);
        }

        // 怪物全量校验：每只怪物的抗性缩放倍率同样严格等于其等阶的平方。
        Assert.NotEmpty(catalog.CombatMonsters);
        foreach (var monster in catalog.CombatMonsters.Values)
        {
            var monsterTier = catalog.BaseAttributes!.TierAt(monster.Level);
            Assert.Equal((double)monsterTier * monsterTier, monster.Stats.ResistanceScale);
        }
    }
}

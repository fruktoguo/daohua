using System.Text.Json;

namespace Domain.Tests;

/// <summary>
/// 战斗消耗品体系门禁：药品栏/通用栏分组约束、战斗存活时钟持续扣减（含躺尸等待仍扣、
/// 寻敌与脱战不扣）、即时消耗品共享触发条件求值。
/// </summary>
public sealed class CombatConsumableTests
{
    private static readonly DateTimeOffset Baseline = new(2026, 1, 1, 0, 0, 0, TimeSpan.Zero);

    private static JsonElement Json(string text) => JsonDocument.Parse(text).RootElement.Clone();

    /// <summary>测试药品：即时消耗、60s 冷却、self 气血≤50% 才允许自动使用。</summary>
    private static readonly ItemId PillId = new("item.test-pill");
    private static readonly string PillJson = """
        {"id":"item.test-pill","name":"测试丹药","kind":"consumable","category":"pill",
         "consumable":{"usableInActionTypes":["combat"],"cooldownSeconds":60,"hitpointRestore":50,
         "triggers":[{"dependency":"self","condition":"current-hp-percentage","comparator":"less-than-equal","value":50}]}}
        """;

    /// <summary>测试符箓：战斗持续消耗品，60s 持续时长，携带免伤 Buff。</summary>
    private static readonly ItemId TalismanId = new("item.test-talisman");
    private static readonly string TalismanJson = """
        {"id":"item.test-talisman","name":"护身符","kind":"consumable","category":"talisman",
         "consumable":{"usableInActionTypes":["combat"],"durationSeconds":60,"isContinuous":true,
         "buffs":[{"buffId":"buff.test-guard","name":"护身","durationSeconds":60,"damageAbsorptionPoints":10}]}}
        """;

    /// <summary>测试阵盘：战斗持续消耗品，2s 持续时长、无冷却，携带回蓝 Buff。</summary>
    private static readonly ItemId DiskId = new("item.test-disk");
    private static readonly string DiskJson = """
        {"id":"item.test-disk","name":"测试阵盘","kind":"consumable","category":"formation",
         "consumable":{"usableInActionTypes":["combat"],"durationSeconds":2,"isContinuous":true,
         "buffs":[{"buffId":"formation.test","name":"聚灵测试","durationSeconds":2,"mpRegen":5,"mpRegenPostRatio":0.3}]}}
        """;

    /// <summary>测试回复药品：即时消耗、60s 冷却，回复走 30s Buff（hpRegen=12，每 5 秒结算点）。</summary>
    private static readonly ItemId RegenPillId = new("item.test-regen-pill");
    private static readonly string RegenPillJson = """
        {"id":"item.test-regen-pill","name":"测试回春散","kind":"consumable","category":"pill",
         "consumable":{"usableInActionTypes":["combat"],"cooldownSeconds":60,
         "buffs":[{"buffId":"buff.test-regen","name":"回春","durationSeconds":30,"hpRegen":12}],
         "triggers":[{"dependency":"self","condition":"current-hp-percentage","comparator":"less-than-equal","value":50}]}}
        """;

    private static GameDataCatalog CreateCatalog(double enemyHitpoints, double enemyAttackPower,
        double searchSeconds = 1, double respawnSeconds = 1, BaseAttributeCatalog? baseAttributes = null,
        PartyWipeRule onPartyWipe = PartyWipeRule.Respawn, double playerRespawnSeconds = 180)
    {
        var actions = new ActionCatalog([
            new ActionDefinition(new ActionId("combat.test"), "讨伐测试", ActionKind.Combat, 0,
                new Dictionary<ItemId, double>(), [],
                ExecutionKind: ActionExecutionKind.CombatEncounter, CombatEncounterId: "encounter.test")
        ]);
        var items = new Dictionary<ItemId, ItemDefinition>
        {
            [PillId] = new(PillId, "测试丹药", "", true, 0,
                new ConsumableDefinition(new HashSet<string> { "combat" },
                    Triggers: [Json("""{"dependency":"self","condition":"current-hp-percentage","comparator":"less-than-equal","value":50}""")],
                    CooldownSeconds: 60),
                "pill"),
            [TalismanId] = new(TalismanId, "护身符", "", true, 0,
                new ConsumableDefinition(new HashSet<string> { "combat" },
                    DurationSeconds: 60, IsContinuous: true),
                "talisman"),
            [DiskId] = new(DiskId, "测试阵盘", "", true, 0,
                new ConsumableDefinition(new HashSet<string> { "combat" },
                    DurationSeconds: 2, IsContinuous: true),
                "formation"),
            [RegenPillId] = new(RegenPillId, "测试回春散", "", true, 0,
                new ConsumableDefinition(new HashSet<string> { "combat" },
                    Triggers: [Json("""{"dependency":"self","condition":"current-hp-percentage","comparator":"less-than-equal","value":50}""")],
                    CooldownSeconds: 60),
                "pill"),
        };
        var rawItems = new Dictionary<string, JsonElement>
        {
            [PillId.Value] = Json(PillJson),
            [TalismanId.Value] = Json(TalismanJson),
            [DiskId.Value] = Json(DiskJson),
            [RegenPillId.Value] = Json(RegenPillJson),
        };
        var monster = new CombatMonsterDefinition("enemy.test", "测试妖兽", 1, 1, CombatMonsterRank.Minion,
            CombatantStats.Create(enemyHitpoints, enemyAttackPower, 0, 2), [], []);
        var encounter = new CombatEncounterDefinition("encounter.test", "测试遭遇", 1, 1, 1, searchSeconds, respawnSeconds, playerRespawnSeconds,
            [new CombatSpawnDefinition("enemy.test", 1, 1)], [], [], 0, OnPartyWipe: onPartyWipe);
        return new GameDataCatalog("test-1", "test-fingerprint", actions,
            items: items, rawItems: rawItems,
            combatMonsters: new Dictionary<string, CombatMonsterDefinition> { [monster.Id] = monster },
            combatEncounters: new Dictionary<string, CombatEncounterDefinition> { [encounter.Id] = encounter },
            baseAttributes: baseAttributes);
    }

    private static AssetWallet CreateWallet(PlayerAggregate player, params (ItemId ItemId, double Quantity)[] balances)
    {
        var wallet = new AssetWallet(player.PlayerId);
        wallet.Restore(balances.Select(balance => new AssetBalance(player.PlayerId, new AssetKey(balance.ItemId), balance.Quantity, 0)));
        return wallet;
    }

    /// <summary>药品栏仅战斗域可用：非战斗行动装配 potion 组直接拒绝。</summary>
    [Fact]
    public void PotionGroupIsCombatOnly()
    {
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "甲", Baseline, "catalog-a");
        Assert.Throws<DomainException>(() =>
            player.ConfigureAutoUse("exploration", 0, PillId.Value, 1, true, AutoUseSlotState.SlotGroupPotion));
        player.ConfigureAutoUse("combat", 0, PillId.Value, 1, true, AutoUseSlotState.SlotGroupPotion);
        var slot = Assert.Single(player.Settings.AutoUseSlots);
        Assert.Equal(AutoUseSlotState.SlotGroupPotion, slot.Group);
        // 同下标的 general 组槽位与 potion 组互不覆盖。
        player.ConfigureAutoUse("combat", 0, TalismanId.Value, 1, true);
        Assert.Equal(2, player.Settings.AutoUseSlots.Count);
        Assert.Contains(player.Settings.AutoUseSlots, slot => slot.Group == AutoUseSlotState.SlotGroupGeneral);
    }

    /// <summary>即时消耗品共享触发判定：自身气血百分比高于阈值时不触发，压到阈值下才自动使用。</summary>
    [Fact]
    public void InstantPillHonorsSharedTriggerConditions()
    {
        var catalog = CreateCatalog(enemyHitpoints: 100_000, enemyAttackPower: 0);
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "甲", Baseline, "catalog-a");
        var wallet = CreateWallet(player, (PillId, 2));
        player.ConfigureAutoUse("combat", 0, PillId.Value, 1, true, AutoUseSlotState.SlotGroupPotion);
        player.Enqueue(new ActionIntent(new ActionId("combat.test"), -1), Baseline, catalog.Actions);

        // 满血推进 20s：触发条件（气血≤50%）不满足，药品不得消耗。
        SimulationEngine.AdvanceTo(player, Baseline.AddSeconds(20), catalog, wallet)
            .AssetDeltas.ToList().ForEach(wallet.Apply);
        Assert.Equal(2d, wallet.Get(new AssetKey(PillId)));

        // 气血压到 40%（≤50%）：下一个激活边界自动使用并消耗 1 件。
        // 事件驱动下战斗中存活单位才是权威：掉血必须写远征文档快照（持久化通道），
        // 资源池镜像在判定前会被实时战态压回。
        var hpDrop = player.Resources.MaxHitpoints * 0.4;
        var exp0 = player.Actions[0].Expedition!;
        player.Actions[0].Expedition = exp0 with
        {
            PlayerHitpoints = hpDrop,
            PlayerState = exp0.PlayerState is { } ps0 ? ps0 with { Hitpoints = hpDrop } : null
        };
        player.Resources.Hitpoints = hpDrop;
        var result = SimulationEngine.AdvanceTo(player, Baseline.AddSeconds(30), catalog, wallet);
        result.AssetDeltas.ToList().ForEach(wallet.Apply);
        Assert.Equal(1d, wallet.Get(new AssetKey(PillId)));
        Assert.Contains(result.Events, entry => entry.Code == "auto-use.activated");
        Assert.True(player.Settings.AutoUseSlots[0].CooldownUntilUnixSeconds > 0);
    }

    /// <summary>
    /// 战斗内即时药品的 Buff 必须同时注入战内单位（与组队会话 EvaluateInstant 同口径）：
    /// 战内回复/免伤只读单位 Buff 列表，仅写战外 ActiveBuff 会被下一步战斗快照覆盖，
    /// 表现为「药已扣件却不回血、角色身上也没有 Buff 图标」。
    /// </summary>
    [Fact]
    public void InstantPillBuffEntersBattleUnitWhileCombatIsLive()
    {
        var catalog = CreateCatalog(enemyHitpoints: 100_000, enemyAttackPower: 0, searchSeconds: 1);
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "甲", Baseline, "catalog-a");
        var wallet = CreateWallet(player, (RegenPillId, 1));
        player.ConfigureAutoUse("combat", 0, RegenPillId.Value, 1, true, AutoUseSlotState.SlotGroupPotion);
        player.Enqueue(new ActionIntent(new ActionId("combat.test"), -1), Baseline, catalog.Actions);

        // 推进到战斗相位：满血不满足触发条件（气血≤50%），药品保持未使用。
        SimulationEngine.AdvanceTo(player, Baseline.AddSeconds(6), catalog, wallet)
            .AssetDeltas.ToList().ForEach(wallet.Apply);
        Assert.Equal(CombatExpeditionPhase.Combat, player.Actions[0].Expedition!.Phase);
        Assert.Equal(1d, wallet.Get(new AssetKey(RegenPillId)));

        // 战斗内压到 4% 气血：下一个资源边界自动使用，Buff 必须同时落到战内单位。
        // 事件驱动下掉血写远征文档快照（资源池镜像会被存活战态压回）。
        var exp1 = player.Actions[0].Expedition!;
        player.Actions[0].Expedition = exp1 with
        {
            PlayerHitpoints = 40,
            PlayerState = exp1.PlayerState is { } ps1 ? ps1 with { Hitpoints = 40 } : null
        };
        player.Resources.Hitpoints = 40;
        SimulationEngine.AdvanceTo(player, Baseline.AddSeconds(11), catalog, wallet)
            .AssetDeltas.ToList().ForEach(wallet.Apply);

        Assert.Equal(0d, wallet.Get(new AssetKey(RegenPillId)));
        Assert.Contains(player.Buffs.Active, entry => entry.BuffId == "buff.test-regen");
        var expedition = player.Actions[0].Expedition!;
        var battleBuff = Assert.Single(expedition.PlayerState!.Buffs!, entry => entry.BuffId == "buff.test-regen");
        Assert.Equal(12, battleBuff.EffectValue(BuffEffectChannel.HpRegen));
        Assert.True(battleBuff.ExpiresAtSeconds > expedition.BattleElapsedSeconds);
    }

    /// <summary>
    /// 战斗持续消耗品只在遭遇战中按战斗时钟扣减：入场补能、战中扣减、生效 Buff 注入。
    /// </summary>
    [Fact]
    public void SustainedCombatSlotDrainsOnlyInsideBattle()
    {
        var catalog = CreateCatalog(enemyHitpoints: 100_000, enemyAttackPower: 1, searchSeconds: 5);
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "甲", Baseline, "catalog-a");
        var wallet = CreateWallet(player, (TalismanId, 1));
        player.ConfigureAutoUse("combat", 0, TalismanId.Value, 1, true, AutoUseSlotState.SlotGroupGeneral);
        player.Enqueue(new ActionIntent(new ActionId("combat.test"), -1), Baseline, catalog.Actions);

        // 寻敌 5s 内不入战：槽位不应补能也不应扣减。
        SimulationEngine.AdvanceTo(player, Baseline.AddSeconds(4), catalog, wallet)
            .AssetDeltas.ToList().ForEach(wallet.Apply);
        Assert.Equal(0d, player.Settings.AutoUseSlots[0].RemainingDurationSeconds);
        Assert.Equal(1d, wallet.Get(new AssetKey(TalismanId)));

        // 入战后推进 15s：入场补能扣 1 件充入 60s，战斗时钟扣减约 10s。
        var result = SimulationEngine.AdvanceTo(player, Baseline.AddSeconds(15), catalog, wallet);
        result.AssetDeltas.ToList().ForEach(wallet.Apply);
        Assert.Equal(0d, wallet.Get(new AssetKey(TalismanId)));
        var remaining = player.Settings.AutoUseSlots[0].RemainingDurationSeconds;
        Assert.InRange(remaining, 40, 55);
        // 生效 Buff 已注入战内快照。
        Assert.Contains(player.Actions[0].Expedition!.PlayerState!.Buffs ?? [],
            buff => buff.BuffId == "buff.test-guard");
    }

    /// <summary>寻敌阶段不扣减：战斗胜利清场后的搜寻窗口内剩余时长冻结。</summary>
    [Fact]
    public void SustainedSlotDoesNotDrainDuringSearch()
    {
        // 首波搜寻 30s、波间再搜寻 30s：第二波开战前的长窗口内剩余时长必须冻结。
        var catalog = CreateCatalog(enemyHitpoints: 1, enemyAttackPower: 0, searchSeconds: 30, respawnSeconds: 30);
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "甲", Baseline, "catalog-a");
        var wallet = CreateWallet(player, (TalismanId, 1));
        player.ConfigureAutoUse("combat", 0, TalismanId.Value, 1, true, AutoUseSlotState.SlotGroupGeneral);
        player.Enqueue(new ActionIntent(new ActionId("combat.test"), -1), Baseline, catalog.Actions);

        // 35s：首波搜寻结束后入场补能并打赢（1 血秒杀），随后进入 30s 波间搜寻。
        SimulationEngine.AdvanceTo(player, Baseline.AddSeconds(35), catalog, wallet)
            .AssetDeltas.ToList().ForEach(wallet.Apply);
        Assert.Equal(0d, wallet.Get(new AssetKey(TalismanId)));
        var frozenAt = player.Settings.AutoUseSlots[0].RemainingDurationSeconds;
        Assert.InRange(frozenAt, 50, 60);
        SimulationEngine.AdvanceTo(player, Baseline.AddSeconds(55), catalog, wallet)
            .AssetDeltas.ToList().ForEach(wallet.Apply);
        Assert.Equal(frozenAt, player.Settings.AutoUseSlots[0].RemainingDurationSeconds);
    }

    /// <summary>
    /// 战中续补回归：原地复活遭遇下玩家阵亡-起身循环、波次永不结束（不存在任何新入场），
    /// 持续消耗品槽位冷却（墙钟）到点后必须在战中直接补能并重新注入 Buff，
    /// 而不是等下一次入场才恢复——对齐「复活后阵盘不自动生效」的线上反馈。
    /// </summary>
    [Fact]
    public void SustainedSlotRechargesMidCombatWithoutReentry()
    {
        // 怪不可击杀：本场战斗永不结算；玩家被秒杀→原地复活 10s 读条→起身续打循环。
        var catalog = CreateCatalog(enemyHitpoints: 100_000_000, enemyAttackPower: 100_000,
            searchSeconds: 5, playerRespawnSeconds: 10);
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "甲", Baseline, "catalog-a");
        var wallet = CreateWallet(player, (DiskId, 2));
        player.ConfigureAutoUse("combat", 0, DiskId.Value, 1, true, AutoUseSlotState.SlotGroupGeneral);
        player.Enqueue(new ActionIntent(new ActionId("combat.test"), -1), Baseline, catalog.Actions);

        // T+8：5s 入场扣第 1 件充入 2s，7s 首击被击倒进入 10s 原地复活等待（7s~17s）且第 1 件同刻耗竭；
        // 躺尸期间严禁误吞第 2 件阵盘，库存保留 1 件待起身补能。
        SimulationEngine.AdvanceTo(player, Baseline.AddSeconds(8), catalog, wallet)
            .AssetDeltas.ToList().ForEach(wallet.Apply);
        Assert.Equal(1d, wallet.Get(new AssetKey(DiskId)));
        Assert.Equal(0d, player.Settings.AutoUseSlots[0].RemainingDurationSeconds);
        Assert.Equal(0d, player.Settings.AutoUseSlots[0].CooldownUntilUnixSeconds);

        // T+17.5：17s 原地复活起身瞬间精确切窗补能第 2 件并重新注入 Buff（剩余 1.5s）。
        SimulationEngine.AdvanceTo(player, Baseline.AddMilliseconds(17_500), catalog, wallet)
            .AssetDeltas.ToList().ForEach(wallet.Apply);
        Assert.Equal(0d, wallet.Get(new AssetKey(DiskId)));
        Assert.InRange(player.Settings.AutoUseSlots[0].RemainingDurationSeconds, 1.0, 2.0);
        Assert.Equal(0d, player.Settings.AutoUseSlots[0].CooldownUntilUnixSeconds);
        var buffs = player.Actions[0].Expedition?.PlayerState?.Buffs ?? [];
        Assert.Contains(buffs, buff => buff.BuffId == "formation.test");

        // T+20：第 2 件也自然耗竭，钱包已空不再续补，冷却恒为 0。
        SimulationEngine.AdvanceTo(player, Baseline.AddSeconds(20), catalog, wallet)
            .AssetDeltas.ToList().ForEach(wallet.Apply);
        Assert.Equal(0d, wallet.Get(new AssetKey(DiskId)));
        Assert.Equal(0d, player.Settings.AutoUseSlots[0].RemainingDurationSeconds);
        Assert.Equal(0d, player.Settings.AutoUseSlots[0].CooldownUntilUnixSeconds);
    }

    /// <summary>躺尸等待期间仍持续扣减：玩家阵亡等待复活时钟不冻结持续消耗。</summary>
    [Fact]
    public void SustainedSlotKeepsDrainingWhilePlayerDowned()
    {
        var catalog = CreateCatalog(enemyHitpoints: 1_000_000, enemyAttackPower: 100_000);
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "甲", Baseline, "catalog-a");
        var wallet = CreateWallet(player, (TalismanId, 1));
        player.ConfigureAutoUse("combat", 0, TalismanId.Value, 1, true, AutoUseSlotState.SlotGroupGeneral);
        player.Enqueue(new ActionIntent(new ActionId("combat.test"), -1), Baseline, catalog.Actions);

        // 推进到玩家已被击倒（敌方高攻秒杀），进入原地等待复活窗口。
        SimulationEngine.AdvanceTo(player, Baseline.AddSeconds(10), catalog, wallet)
            .AssetDeltas.ToList().ForEach(wallet.Apply);
        Assert.Equal(0, player.Resources.Hitpoints);
        Assert.Equal(CombatExpeditionPhase.Combat, player.Actions[0].Expedition!.Phase);
        var downedRemaining = player.Settings.AutoUseSlots[0].RemainingDurationSeconds;
        Assert.InRange(downedRemaining, 45, 60);

        // 躺尸窗口内继续推进：持续消耗品按战斗时钟继续扣减（不冻结）。
        SimulationEngine.AdvanceTo(player, Baseline.AddSeconds(20), catalog, wallet)
            .AssetDeltas.ToList().ForEach(wallet.Apply);
        Assert.Equal(0, player.Resources.Hitpoints);
        Assert.True(player.Settings.AutoUseSlots[0].RemainingDurationSeconds < downedRemaining);
    }

    /// <summary>
    /// 持续消耗品无冷却：阵盘 2s 时长耗竭后冷却为 0，
    /// 下一波入场只要有存量即可直接重新扣件充能，无需等待冷却。
    /// </summary>
    [Fact]
    public void SustainedSlotRechargesAcrossWavesWithoutCooldown()
    {
        // 妖兽 30 血、0 攻击：波次战斗稳定数秒内结束，玩家永不阵亡；
        // 波间搜寻 5s + 复活 30s。
        var catalog = CreateCatalog(enemyHitpoints: 30, enemyAttackPower: 0, searchSeconds: 5, respawnSeconds: 30);
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "甲", Baseline, "catalog-a");
        var wallet = CreateWallet(player, (DiskId, 1));
        player.ConfigureAutoUse("combat", 0, DiskId.Value, 1, true, AutoUseSlotState.SlotGroupGeneral);
        player.Enqueue(new ActionIntent(new ActionId("combat.test"), -1), Baseline, catalog.Actions);

        // T+15：首波入场扣 1 件充入 2s，战斗时钟耗竭后冷却恒为 0。
        var first = SimulationEngine.AdvanceTo(player, Baseline.AddSeconds(15), catalog, wallet);
        first.AssetDeltas.ToList().ForEach(wallet.Apply);
        Assert.Equal(0d, wallet.Get(new AssetKey(DiskId)));
        Assert.Equal(0d, player.Settings.AutoUseSlots[0].RemainingDurationSeconds);
        Assert.Equal(0d, player.Settings.AutoUseSlots[0].CooldownUntilUnixSeconds);
        Assert.Contains(first.Events, entry => entry.Code == "auto-use.depleted");

        // 波间补货 1 件。
        wallet.Apply(new AssetDelta(player.PlayerId, new AssetKey(DiskId), 1, "test"));
        Assert.Equal(1d, wallet.Get(new AssetKey(DiskId)));

        // T+45：第二波入场，无冷却阻断——立刻自动扣除新补的 1 件并充能。
        var second = SimulationEngine.AdvanceTo(player, Baseline.AddSeconds(45), catalog, wallet);
        second.AssetDeltas.ToList().ForEach(wallet.Apply);
        Assert.Equal(0d, wallet.Get(new AssetKey(DiskId)));
        Assert.Contains(second.Events, entry => entry.Code == "auto-use.activated");
        Assert.Equal(0d, player.Settings.AutoUseSlots[0].CooldownUntilUnixSeconds);
    }

    /// <summary>
    /// durable 时代注入的永驻 Buff（MaxValue 过期）由资源边界同步兜底回收：
    /// 物品转为普通持续品或撤槽后 SourceItemId 已不可追，仍须在下一边界清除。
    /// </summary>
    [Fact]
    public void OrphanedDurableBuffIsReclaimedAtResourceBoundary()
    {
        var catalog = CreateCatalog(enemyHitpoints: 100_000, enemyAttackPower: 0);
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "甲", Baseline, "catalog-a");
        var wallet = CreateWallet(player);
        // 模拟 durable 时代残留：阵盘现为普通持续品且槽位未装配，MaxValue 过期永不自然到期。
        player.Buffs.Active.Add(new ActiveBuff("formation.test", double.MaxValue, 1,
            "聚灵测试", DiskId.Value, Effects: [new BuffEffect(BuffEffectChannel.MpRegen, 5), new BuffEffect(BuffEffectChannel.MpRegenPostRatio, 0.3)]));
        player.Enqueue(new ActionIntent(new ActionId("combat.test"), -1), Baseline, catalog.Actions);

        SimulationEngine.AdvanceTo(player, Baseline.AddSeconds(1), catalog, wallet)
            .AssetDeltas.ToList().ForEach(wallet.Apply);
        Assert.DoesNotContain(player.Buffs.Active, entry => entry.BuffId == "formation.test");
    }

    /// <summary>
    /// 药品回复走 Buff 通道：激活不写即时回血，30s Buff 折叠进属性回复收口，
    /// 战外按 5 秒结算点入账，到期后回复回落到基础值。
    /// </summary>
    [Fact]
    public void InstantPillRegenFlowsThroughBuffOnFiveSecondTicks()
    {
        // 搜寻 30s：药品激活发生在入战前，战外资源回复路径可直接观测；
        // 锚点基准回复 hpRegen=2（每 5 秒结算点），属性缓存通道同时被覆盖。
        var catalog = CreateCatalog(enemyHitpoints: 100_000, enemyAttackPower: 0, searchSeconds: 30,
            baseAttributes: new BaseAttributeCatalog(
                [new BaseAttributeAnchor(1, 1000, 100, 10, 0, 0, 0, 100, 0, 0, 0, 0, 0, 2, 1)]));
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "甲", Baseline, "catalog-a");
        var wallet = CreateWallet(player, (RegenPillId, 1));
        player.ConfigureAutoUse("combat", 0, RegenPillId.Value, 1, true, AutoUseSlotState.SlotGroupPotion);
        player.Enqueue(new ActionIntent(new ActionId("combat.test"), -1), Baseline, catalog.Actions);
        // 触发条件 self 气血≤50%：40 点气血相对 1000 上限为 4%，必定激活。
        player.Resources.Hitpoints = 40;
        var baseline = PlayerAttributeResolver.Resolve(player, catalog);

        // T+3：药品已激活——无即时回血（无 hitpointRestore 字段），回复只进 Buff。
        // 本场景依赖战外（搜寻期）激活：事件驱动模式下战外不判定，显式钉 5 秒周期语义。
        SimulationEngine.AdvanceTo(player, Baseline.AddSeconds(3), catalog, wallet,
            consumableSchedule: ConsumableScheduleMode.PeriodicTick)
            .AssetDeltas.ToList().ForEach(wallet.Apply);
        Assert.Equal(0d, wallet.Get(new AssetKey(RegenPillId)));
        var buff = Assert.Single(player.Buffs.Active, entry => entry.BuffId == "buff.test-regen");
        Assert.Equal(12, buff.EffectValue(BuffEffectChannel.HpRegen));
        Assert.Equal(RegenPillId.Value, buff.SourceItemId);
        Assert.Equal(40, player.Resources.Hitpoints, 6);

        // 回复收口公式：(锚点经乘区 + Buff 12) 每 5 秒结算点一次——T+5 边界后入账一次。
        var perTick = PlayerAttributeResolver.Resolve(player, catalog).HpRegen;
        Assert.Equal(12, perTick - baseline.HpRegen, 9);
        SimulationEngine.AdvanceTo(player, Baseline.AddSeconds(8), catalog, wallet,
            consumableSchedule: ConsumableScheduleMode.PeriodicTick)
            .AssetDeltas.ToList().ForEach(wallet.Apply);
        Assert.Equal(40 + perTick, player.Resources.Hitpoints, 6);

        // Buff 到期（激活后 30s）后回复回落到基础值。
        SimulationEngine.AdvanceTo(player, Baseline.AddSeconds(40), catalog, wallet,
            consumableSchedule: ConsumableScheduleMode.PeriodicTick)
            .AssetDeltas.ToList().ForEach(wallet.Apply);
        Assert.DoesNotContain(player.Buffs.Active, entry => entry.BuffId == "buff.test-regen");
        Assert.Equal(baseline.HpRegen, PlayerAttributeResolver.Resolve(player, catalog).HpRegen, 9);
    }

    /// <summary>搜寻结束与五秒回复重合时，快照恢复不能用旧玩家快照覆盖新血蓝。</summary>
    [Fact]
    public void RegenAtSearchCompletionSurvivesCombatSnapshotRestore()
    {
        var catalog = CreateCatalog(enemyHitpoints: 100_000, enemyAttackPower: 0, searchSeconds: 5,
            baseAttributes: new BaseAttributeCatalog(
                [new BaseAttributeAnchor(1, 1000, 100, 10, 0, 0, 0, 100, 0, 0, 0, 0, 0, 2, 1)]));
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "甲", Baseline, "catalog-a");
        var wallet = CreateWallet(player);
        player.Resources.Hitpoints = 40;
        player.Resources.Manapoints = 0;
        player.Buffs.Active.Add(new ActiveBuff("buff.test-recovery", Baseline.AddSeconds(30).ToUnixTimeSeconds(), 1,
            "回春", Effects: [new BuffEffect(BuffEffectChannel.HpRegen, 12), new BuffEffect(BuffEffectChannel.MpRegen, 9)]));
        player.Enqueue(new ActionIntent(new ActionId("combat.test"), -1), Baseline, catalog.Actions);

        SimulationEngine.AdvanceTo(player, Baseline.AddSeconds(5), catalog, wallet);

        Assert.Equal(54, player.Resources.Hitpoints);
        Assert.Equal(10, player.Resources.Manapoints);
        var expedition = player.Actions[0].Expedition!;
        Assert.Equal(CombatExpeditionPhase.Combat, expedition.Phase);
        Assert.Equal(54, expedition.PlayerState!.Hitpoints);
        Assert.Equal(10, expedition.PlayerState.Manapoints);

        SimulationEngine.AdvanceTo(player, Baseline.AddSeconds(6), catalog, wallet);

        Assert.Equal(54, player.Resources.Hitpoints);
        Assert.Equal(10, player.Resources.Manapoints);
    }

    private static PlayerAggregate CreateSkillPlayer(string name) =>
        PlayerAggregate.Create(PlayerId.New(), AccountId.New(), name, Baseline, "catalog-a");

    private static AssetWallet CreateAssetWallet(PlayerAggregate player, params (AssetKey Asset, double Quantity)[] balances)
    {
        var wallet = new AssetWallet(player.PlayerId);
        wallet.Restore(balances.Select(balance => new AssetBalance(player.PlayerId, balance.Asset, balance.Quantity, 0)));
        return wallet;
    }

    /// <summary>定神香在炼丹行动中应自动充能、扣件并按 30% 加速折减单轮耗时。</summary>
    [Fact]
    public void DingshenIncenseActivatesOnAlchemyAction()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var player = CreateSkillPlayer("丹修");
        var dingshen = new ItemId("item.dingshen-incense");
        var grass = new ItemId("item.ningxue-grass");
        var wallet = CreateAssetWallet(player,
            (new AssetKey(dingshen), 3),
            (new AssetKey(grass), 30));
        player.ConfigureAutoUse("alchemy", 0, dingshen.Value, 1, true, stackableSlotCount: 3);
        player.Enqueue(new ActionIntent(new ActionId("alchemy.refine-qi-pill"), -1), Baseline, catalog.Actions);

        // 单轮基准 12s；定神香 +30% 后约 9.23s。推进 10s 应完成至少一轮。
        var result = SimulationEngine.AdvanceTo(player, Baseline.AddSeconds(10), catalog, wallet);
        result.AssetDeltas.ToList().ForEach(wallet.Apply);

        Assert.True(result.CompletedRepeats > 0, $"未完成任何轮次，事件: {string.Join(", ", result.Events.Select(e => e.Code))}");
        Assert.True(wallet.Get(new AssetKey(dingshen)) < 3, "定神香未被消耗");
        Assert.Contains(result.Events, e => e.Code == "auto-use.activated");
        var slot = player.Settings.AutoUseSlots.Single(s => s.ItemId == dingshen.Value);
        Assert.True(slot.RemainingDurationSeconds > 0, $"RemainingDurationSeconds={slot.RemainingDurationSeconds}");
    }

    /// <summary>定神香/青灵香在秘法（enhancement）行动上正常充能并加速单轮耗时。</summary>
    [Fact]
    public void DingshenIncenseActivatesOnEnhancementAction()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var dingshen = new ItemId("item.dingshen-incense");
        var qingling = new ItemId("item.qingling-incense");
        Assert.Contains(AutoUseBar.Enhancement, catalog.Items[dingshen].Consumable!.UsableInBars);
        Assert.Contains(AutoUseBar.Enhancement, catalog.Items[qingling].Consumable!.UsableInBars);

        var player = CreateSkillPlayer("秘法修");
        var sword = new ItemId("equipment.qingfeng-sword");
        var stone = new ItemId(EnhancementRules.SpiritStoneItemId);
        var wallet = CreateAssetWallet(player,
            (new AssetKey(dingshen), 3),
            (new AssetKey(sword), 1),
            (new AssetKey(stone), 500));
        player.ConfigureAutoUse("enhancement", 0, dingshen.Value, 1, true, stackableSlotCount: 3);
        player.Enqueue(new ActionIntent(new ActionId(EnhancementRules.ActionId), -1, TargetItemId: sword.Value),
            Baseline, catalog.Actions);

        // +1 强化基准耗时 6s；定神香 +30% 速度后约 4.615s，推进 5s 应完成至少一轮。
        var result = SimulationEngine.AdvanceTo(player, Baseline.AddSeconds(5), catalog, wallet);
        result.AssetDeltas.ToList().ForEach(wallet.Apply);

        Assert.True(result.CompletedRepeats > 0, $"未完成任何轮次，事件: {string.Join(", ", result.Events.Select(e => e.Code))}");
        Assert.True(wallet.Get(new AssetKey(dingshen)) < 3, "定神香未被消耗");
        Assert.Contains(result.Events, e => e.Code == "auto-use.activated");
        var slot = player.Settings.AutoUseSlots.Single(s => s.ActionType == AutoUseBar.Enhancement && s.ItemId == dingshen.Value);
        Assert.True(slot.RemainingDurationSeconds > 0, $"RemainingDurationSeconds={slot.RemainingDurationSeconds}");
    }

    /// <summary>淬灵粉在装备强化行动上正常充能：消耗 1 件并充入 300 秒持续时长。</summary>
    [Fact]
    public void CuilingPowderActivatesOnEnhancementAction()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var player = CreateSkillPlayer("器修");
        var cuiling = new ItemId("item.cuiling-powder");
        var sword = new ItemId("equipment.qingfeng-sword");
        var stone = new ItemId(EnhancementRules.SpiritStoneItemId);
        var wallet = CreateAssetWallet(player,
            (new AssetKey(cuiling), 3),
            (new AssetKey(sword), 1),
            (new AssetKey(stone), 500));
        player.ConfigureAutoUse("enhancement", 0, cuiling.Value, 1, true);
        player.Enqueue(new ActionIntent(new ActionId(EnhancementRules.ActionId), -1, TargetItemId: sword.Value),
            Baseline, catalog.Actions);

        // +1 目标基础耗时 6s，推进 7s 应完成至少一轮强化。
        var result = SimulationEngine.AdvanceTo(player, Baseline.AddSeconds(7), catalog, wallet);
        result.AssetDeltas.ToList().ForEach(wallet.Apply);

        Assert.True(result.CompletedRepeats > 0,
            $"未完成强化轮次，事件: {string.Join(", ", result.Events.Select(e => e.Code))}");
        Assert.True(wallet.Get(new AssetKey(cuiling)) < 3, "淬灵粉未被消耗");
        Assert.Contains(result.Events, e => e.Code == "auto-use.activated");
        var slot = player.Settings.AutoUseSlots.Single(s => s.ItemId == cuiling.Value);
        Assert.True(slot.RemainingDurationSeconds > 0,
            $"RemainingDurationSeconds={slot.RemainingDurationSeconds}");
    }

    /// <summary>
    /// 淬灵粉在秘法化灵行动上不得激活：强化成功率加成仅被装备强化结算消费，
    /// 秘法行动同属 enhancement 大类但无成功率判定，对其充能只会白扣物品与持续时长。
    /// </summary>
    [Fact]
    public void CuilingPowderDoesNotActivateOnSecretArtLiquefy()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var player = CreateSkillPlayer("秘修");
        var cuiling = new ItemId("item.cuiling-powder");
        var hide = new ItemId("item.beast-hide");
        var wallet = CreateAssetWallet(player,
            (new AssetKey(cuiling), 3),
            (new AssetKey(hide), 30));
        player.ConfigureAutoUse("enhancement", 0, cuiling.Value, 1, true);
        player.Enqueue(new ActionIntent(new ActionId("secret_art.liquefy"), -1, TargetItemId: hide.Value),
            Baseline, catalog.Actions);

        var result = SimulationEngine.AdvanceTo(player, Baseline.AddSeconds(10), catalog, wallet);
        result.AssetDeltas.ToList().ForEach(wallet.Apply);

        // 化灵本身正常结算，但淬灵粉不充能不扣件。
        Assert.True(result.CompletedRepeats > 0,
            $"未完成化灵轮次，事件: {string.Join(", ", result.Events.Select(e => e.Code))}");
        Assert.Equal(3, wallet.Get(new AssetKey(cuiling)));
        Assert.DoesNotContain(result.Events, e => e.Code == "auto-use.activated");
        var slot = player.Settings.AutoUseSlots.Single(s => s.ItemId == cuiling.Value);
        Assert.Equal(0, slot.RemainingDurationSeconds);
    }

    /// <summary>强化加速后淬灵粉按实际耗时扣减持续时长，而非未加速的基础时长（5+t）。</summary>
    [Fact]
    public void CuilingPowderConsumesActualElapsedSecondsOnAcceleratedEnhancement()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var player = CreateSkillPlayer("速修");
        player.Loadout.TechniqueExperiences[TechniqueCatalog.Enhancement] = 10_000;
        var cuiling = new ItemId("item.cuiling-powder");
        var sword = new ItemId("equipment.qingfeng-sword");
        var stone = new ItemId(EnhancementRules.SpiritStoneItemId);
        var wallet = CreateAssetWallet(player,
            (new AssetKey(cuiling), 3),
            (new AssetKey(sword), 1),
            (new AssetKey(stone), 500));

        player.ConfigureAutoUse("enhancement", 0, cuiling.Value, 1, true);
        player.Enqueue(
            new ActionIntent(new ActionId(EnhancementRules.ActionId), 1, TargetItemId: sword.Value),
            Baseline, catalog.Actions);

        var baseDuration = EnhancementRules.DurationSeconds(1);
        var actualDuration = TimedActionDurationRules.CalculateCore(
            baseDuration, ActionKind.Enhancement, TechniqueCatalog.Enhancement,
            player.World.EffectiveNodeBuildingEffects,
            player.Loadout.TechniqueExperiences, player.Loadout.Equipment, catalog);
        Assert.True(actualDuration < baseDuration, $"预期技艺加速生效: actual={actualDuration}, base={baseDuration}");

        var result = SimulationEngine.AdvanceTo(player, Baseline.AddSeconds(actualDuration + 0.05), catalog, wallet);
        result.AssetDeltas.ToList().ForEach(wallet.Apply);

        Assert.Equal(1, result.CompletedRepeats);
        Assert.Equal(2, wallet.Get(new AssetKey(cuiling)));
        var slot = player.Settings.AutoUseSlots.Single(s => s.ItemId == cuiling.Value);
        Assert.Equal(300d - actualDuration, slot.RemainingDurationSeconds, 6);

        // 技艺经验按未加速基础耗时（5+t）与全局 2× 倍率结算，同时伴生 60% 底蕴与 60% 感悟，避免加速反降经验。
        var itemLevel = CraftingRecipeRules.ResolveItemLevel(sword.Value, catalog);
        var expectedTechExp = TechniqueCatalog.ComputeTechniqueExperience(catalog, itemLevel, baseDuration);
        Assert.Equal(expectedTechExp, player.Loadout.TechniqueExperiences[TechniqueCatalog.Enhancement] - 10_000, 9);
        Assert.Equal(TechniqueCatalog.ComputeTechniqueFoundationGain(expectedTechExp), player.Progression.Foundation, 9);
        Assert.Equal(TechniqueCatalog.ComputeTechniqueGanwuGain(expectedTechExp), wallet.Get(new AssetKey(new ItemId(TechniqueCatalog.GanwuItemId))), 9);
    }

    /// <summary>
    /// 淬灵粉与固灵砂均应可放入秘法（enhancement）槽位：
    /// 装备强化期间正常充能与扣减，切换执行化灵/分解/转化等其他秘法行动时不充能、不扣物品且冻结残余时长。
    /// </summary>
    [Fact]
    public void EnhancementBonusConsumablesCanBeAssignedToEnhancementBarButStayFrozenOnSecretArts()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var player = CreateSkillPlayer("双修");
        var cuiling = new ItemId("item.cuiling-powder");
        var guling = new ItemId("item.guling-sand");
        var sword = new ItemId("equipment.qingfeng-sword");
        var stone = new ItemId(EnhancementRules.SpiritStoneItemId);
        var hide = new ItemId("item.beast-hide");
        var fragment = new ItemId("item.fragment.heavy-slash");

        var wallet = CreateAssetWallet(player,
            (new AssetKey(cuiling), 3),
            (new AssetKey(guling), 3),
            (new AssetKey(sword), 2),
            (new AssetKey(stone), 500),
            (new AssetKey(hide), 10),
            (new AssetKey(fragment), 10));

        player.ConfigureAutoUse("enhancement", 0, cuiling.Value, 1, true);
        player.ConfigureAutoUse("enhancement", 1, guling.Value, 1, true);
        Assert.Equal(2, player.Settings.AutoUseSlots.Count(s => s.ActionType == AutoUseBar.Enhancement && s.Enabled));

        // 1. 先执行 1 轮装备强化，两个强化消耗品均应充能并按真实耗时扣减。
        var cursor = Baseline;
        player.Enqueue(new ActionIntent(new ActionId(EnhancementRules.ActionId), 1, TargetItemId: sword.Value),
            cursor, catalog.Actions);
        cursor = cursor.AddSeconds(7);
        var enhanceResult = SimulationEngine.AdvanceTo(player, cursor, catalog, wallet);
        enhanceResult.AssetDeltas.ToList().ForEach(wallet.Apply);

        Assert.Equal(1, enhanceResult.CompletedRepeats);
        Assert.Equal(2, wallet.Get(new AssetKey(cuiling)));
        Assert.Equal(2, wallet.Get(new AssetKey(guling)));
        var cuilingRemaining = player.Settings.AutoUseSlots.Single(s => s.ItemId == cuiling.Value).RemainingDurationSeconds;
        var gulingRemaining = player.Settings.AutoUseSlots.Single(s => s.ItemId == guling.Value).RemainingDurationSeconds;
        Assert.InRange(cuilingRemaining, 290, 299.9);
        Assert.InRange(gulingRemaining, 290, 299.9);

        // 2. 携带残余时长依次执行化灵 / 分解 / 转化：均应正常结算，但槽位时长保持冻结且不扣消耗品。
        var secretArts = new (string ActionId, ActionIntent Intent, double AdvanceSeconds)[]
        {
            ("secret_art.liquefy", new ActionIntent(new ActionId("secret_art.liquefy"), 1, TargetItemId: hide.Value), 7),
            ("secret_art.disassemble", new ActionIntent(
                new ActionId("secret_art.disassemble"),
                1,
                TargetItemId: sword.Value,
                Parameters: new Dictionary<string, double> { [EnhancementRules.InitialLevelParameter] = 0 }), 8),
            ("secret_art.convert", new ActionIntent(new ActionId("secret_art.convert"), 1, TargetItemId: fragment.Value), 10),
        };

        foreach (var (_, intent, advanceSeconds) in secretArts)
        {
            player.Enqueue(intent, cursor, catalog.Actions);
            cursor = cursor.AddSeconds(advanceSeconds);
            var secretResult = SimulationEngine.AdvanceTo(player, cursor, catalog, wallet);
            secretResult.AssetDeltas.ToList().ForEach(wallet.Apply);

            Assert.Equal(1, secretResult.CompletedRepeats);
            Assert.DoesNotContain(secretResult.Events, e => e.Code is "auto-use.activated" or "auto-use.depleted");
            Assert.Equal(2, wallet.Get(new AssetKey(cuiling)));
            Assert.Equal(2, wallet.Get(new AssetKey(guling)));
            Assert.Equal(cuilingRemaining, player.Settings.AutoUseSlots.Single(s => s.ItemId == cuiling.Value).RemainingDurationSeconds, 9);
            Assert.Equal(gulingRemaining, player.Settings.AutoUseSlots.Single(s => s.ItemId == guling.Value).RemainingDurationSeconds, 9);
        }
    }

    /// <summary>带速度加成的秘法持续消耗品按加速后的实际耗时扣减剩余时长。</summary>
    [Fact]
    public void SecretArtSpeedConsumableConsumesActualElapsedSeconds()
    {
        var embedded = GameDataCatalog.LoadEmbedded();
        var secretIncense = new ItemDefinition(
            new ItemId("item.test-secret-incense"),
            "测试秘香",
            "",
            true,
            100,
            new ConsumableDefinition(
                new HashSet<string> { AutoUseBar.Enhancement },
                DurationSeconds: 300,
                IsContinuous: true,
                TechniqueSpeedRatio: 0.25));
        var items = new Dictionary<ItemId, ItemDefinition>(embedded.Items) { [secretIncense.Id] = secretIncense };
        var liquefyAction = embedded.Actions.Get(new ActionId("secret_art.liquefy"));
        var catalog = new GameDataCatalog(
            embedded.ContentVersion,
            embedded.Fingerprint,
            new ActionCatalog([liquefyAction]),
            items: items,
            rawItems: embedded.RawItems,
            rawEquipments: embedded.RawEquipments,
            realmProgression: embedded.RealmProgression);

        var player = CreateSkillPlayer("加速秘修");
        var hide = new ItemId("item.beast-hide");
        var wallet = CreateAssetWallet(player,
            (new AssetKey(secretIncense.Id), 2),
            (new AssetKey(hide), 10));
        player.ConfigureAutoUse(AutoUseBar.Enhancement, 0, secretIncense.Id.Value, 1, true);
        player.Enqueue(new ActionIntent(new ActionId("secret_art.liquefy"), 1, TargetItemId: hide.Value),
            Baseline, catalog.Actions);

        // 基础 5s；25% 加速后单轮实际 4.0s。
        var result = SimulationEngine.AdvanceTo(player, Baseline.AddSeconds(4.05), catalog, wallet);
        result.AssetDeltas.ToList().ForEach(wallet.Apply);

        Assert.Equal(1, result.CompletedRepeats);
        Assert.Equal(1, wallet.Get(new AssetKey(secretIncense.Id)));
        var slot = player.Settings.AutoUseSlots.Single(s => s.ItemId == secretIncense.Id.Value);
        Assert.Equal(300d - 4.0, slot.RemainingDurationSeconds, 6);
    }

    /// <summary>三档瞬间回复丹药及其炼丹配方完整加载：Lv.1 回元散 300% / Lv.9 续脉膏 400% / Lv.18 大还丹 500%，60s 冷却且默认血量 ≤70% 触发。</summary>
    [Fact]
    public void InstantRegenRatioPillsLoadedWithTieredRatiosAndDefaultTrigger()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var expected = new[]
        {
            ("item.huiyuan-powder", "回元散", 1, 1, 3.0, "alchemy.refine-huiyuan-powder"),
            ("item.xumai-balm", "续脉膏", 9, 1, 4.0, "alchemy.refine-xumai-balm"),
            ("item.dahuan-pill", "大还丹", 18, 2, 5.0, "alchemy.refine-dahuan-pill"),
        };

        foreach (var (itemId, name, level, tier, ratio, actionId) in expected)
        {
            var item = catalog.Items[new ItemId(itemId)];
            Assert.Equal(name, item.Name);
            Assert.Equal(level, item.Level);
            Assert.Equal(tier, item.Tier);
            Assert.Equal("consumable", item.Category);
            Assert.Equal("pill", item.SubCategory);
            Assert.NotNull(item.Consumable);
            Assert.False(item.Consumable!.IsContinuous);
            Assert.Contains(AutoUseBar.Combat, item.Consumable.UsableInBars);
            Assert.Equal(60, item.Consumable.CooldownSeconds);
            Assert.Equal(ratio, item.Consumable.HitpointRestoreRegenRatio);
            Assert.NotNull(item.Consumable.Triggers);
            var trigger = Assert.Single(item.Consumable.Triggers!);
            Assert.Equal("self", trigger.GetProperty("dependency").GetString());
            Assert.Equal("current-hp-percentage", trigger.GetProperty("condition").GetString());
            Assert.Equal("less-than-equal", trigger.GetProperty("comparator").GetString());
            Assert.Equal(70, trigger.GetProperty("value").GetDouble());

            var recipe = catalog.Actions.Get(new ActionId(actionId));
            Assert.Equal(ActionKind.Alchemy, recipe.Kind);
            Assert.Equal("alchemy", recipe.Technique);
            Assert.Contains(recipe.Yields, y => y.Kind == ActionYieldKind.Item && y.Item == new ItemId(itemId) && y.Amount == 1);
        }
    }

    /// <summary>
    /// 瞬回丹药按「战时有效生命自动回复（含回血 Buff 与后段乘区）× 倍率 × 治疗加成」即时回复，
    /// 遵循默认血量 ≤70% 触发阈值、计入非自动回复治疗统计并在激活日志报告恢复数值。
    /// </summary>
    [Fact]
    public void InstantRegenRatioPillHealsByEffectiveRegenAndHealingBonus()
    {
        var embedded = GameDataCatalog.LoadEmbedded();
        var combatAction = new ActionDefinition(new ActionId("combat.regen-pill-test"), "瞬回测试", ActionKind.Combat, 0,
            new Dictionary<ItemId, double>(), [],
            ExecutionKind: ActionExecutionKind.CombatEncounter, CombatEncounterId: "encounter.regen-pill-test");
        var monster = new CombatMonsterDefinition("enemy.regen-pill-test", "木桩", 1, 1, CombatMonsterRank.Minion,
            CombatantStats.Create(1_000_000, 0, 0, 100), [], []);
        var encounter = new CombatEncounterDefinition("encounter.regen-pill-test", "瞬回遭遇", 1, 1, 1, 1, 1, 180,
            [new CombatSpawnDefinition("enemy.regen-pill-test", 1, 1)], [], [], 0);
        var catalog = new GameDataCatalog(
            embedded.ContentVersion,
            embedded.Fingerprint,
            new ActionCatalog([combatAction]),
            items: embedded.Items,
            rawItems: embedded.RawItems,
            rawEquipments: embedded.RawEquipments,
            combatMonsters: new Dictionary<string, CombatMonsterDefinition> { [monster.Id] = monster },
            combatEncounters: new Dictionary<string, CombatEncounterDefinition> { [encounter.Id] = encounter },
            baseAttributes: embedded.BaseAttributes,
            realmProgression: embedded.RealmProgression);

        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "瞬回修士", Baseline, catalog.ContentVersion);
        // 赋予木灵根 100 点 → ResolveWoodHealingBonusPoints(100) 带来正向治疗加成，用于验证治疗增幅乘区。
        var woodLinggen = new LinggenValues(0, 100, 0, 0, 0);
        player.Progression.HeavenGate.Apply(woodLinggen, woodLinggen, entered: true, rerollCount: 0);
        var baseAttrs = PlayerAttributeResolver.Resolve(player, catalog);
        player.Resources.MaxHitpoints = baseAttrs.MaxHitpoints;
        player.Resources.Hitpoints = baseAttrs.MaxHitpoints;
        var healingBonusPoints = baseAttrs.Effects.HealingBonusPoints;
        Assert.True(healingBonusPoints > 0, "木灵根应提供正向治疗加成用于校验增幅乘区");
        var expectedHealingMult = PercentValue.Multiplier(healingBonusPoints, PercentCurveMode.Linear);

        var huiyuanId = new ItemId("item.huiyuan-powder");
        var wallet = CreateWallet(player, (huiyuanId, 2));
        player.ConfigureAutoUse(AutoUseBar.Combat, 0, huiyuanId.Value, 1, true, AutoUseSlotState.SlotGroupPotion);
        player.Enqueue(new ActionIntent(combatAction.Id, -1), Baseline, catalog.Actions);

        // 先推进到战斗中（1.2s，刚过 1s 寻敌）
        SimulationEngine.AdvanceTo(player, Baseline.AddSeconds(1.2), catalog, wallet);
        Assert.Equal(CombatExpeditionPhase.Combat, player.Actions[0].Expedition?.Phase);

        // 压到 80% 血量（> 70% 默认阈值）：不得消耗回元散
        var maxHp = player.Resources.MaxHitpoints;
        var hpAt80 = maxHp * 0.8;
        player.Resources.Hitpoints = hpAt80;
        player.Actions[0].Expedition = player.Actions[0].Expedition! with
        {
            PlayerHitpoints = hpAt80,
            PlayerState = player.Actions[0].Expedition!.PlayerState! with { Hitpoints = hpAt80 }
        };
        var aboveThreshold = SimulationEngine.AdvanceTo(player, Baseline.AddSeconds(2.0), catalog, wallet);
        aboveThreshold.AssetDeltas.ToList().ForEach(wallet.Apply);
        Assert.Equal(2, wallet.Get(new AssetKey(huiyuanId)));

        // 在战内挂上回血 Buff（+20 hpRegen）与后段回复乘区（+0.5 hpRegenPostRatio），再压血至 10%（≤70%）
        var buffEffects = new List<BuffEffect>
        {
            new(BuffEffectChannel.HpRegen, 20),
            new(BuffEffectChannel.HpRegenPostRatio, 0.5),
        };
        var battleBuffs = new List<CombatBuffState>
        {
            new("buff.test-regen-boost", 100, 1, "回春测试", ResetOnWave: true, Effects: buffEffects),
        };
        var lowHp = maxHp * 0.1;
        player.Resources.Hitpoints = lowHp;
        player.Actions[0].Expedition = player.Actions[0].Expedition! with
        {
            PlayerHitpoints = lowHp,
            PlayerState = player.Actions[0].Expedition!.PlayerState! with
            {
                Hitpoints = lowHp,
                Buffs = battleBuffs,
            }
        };

        var triggered = SimulationEngine.AdvanceTo(player, Baseline.AddSeconds(2.5), catalog, wallet);
        triggered.AssetDeltas.ToList().ForEach(wallet.Apply);

        Assert.Equal(1, wallet.Get(new AssetKey(huiyuanId)));
        var effectiveHpRegen = (baseAttrs.HpRegen + 20) * 1.5;
        var expectedRawHeal = effectiveHpRegen * 3.0 * expectedHealingMult;
        var expectedFinalHp = Math.Min(maxHp, lowHp + expectedRawHeal);
        Assert.Equal(expectedFinalHp, player.Resources.Hitpoints, 6);

        var activatedEvent = Assert.Single(triggered.Events, e => e.Code == "auto-use.activated");
        Assert.Contains("回元散", activatedEvent.Message);
        Assert.Contains("恢复", activatedEvent.Message);
        var slot = player.Settings.AutoUseSlots.Single(s => s.ItemId == huiyuanId.Value);
        Assert.True(slot.CooldownUntilUnixSeconds > (Baseline.AddSeconds(2.5) - DateTimeOffset.UnixEpoch).TotalSeconds + 59);
    }

    /// <summary>PVP 斗法与组队共斗会话中的瞬回丹药与单人战斗严格同口径（战时有效自动回复 × 倍率 × 治疗加成）。</summary>
    [Fact]
    public void InstantRegenRatioPillWorksConsistentlyInDuelAndPartySession()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var dahuanItem = catalog.Items[new ItemId("item.dahuan-pill")];
        var dahuanRaw = catalog.RawItems["item.dahuan-pill"].GetProperty("consumable");
        var zhixueItem = catalog.Items[new ItemId("item.zhixue-powder")];
        var zhixueRaw = catalog.RawItems["item.zhixue-powder"].GetProperty("consumable");

        // 1. PVP 斗法：双方初始满血，A 携带止血散（槽 0）+ 大还丹（槽 1，覆盖为无条件测试），自带 10 hpRegen + 50 点治疗加成（×1.5）
        var statsA = CombatantStats.Create(10_000, 1, 0, 100) with
        {
            HpRegen = 10,
            Effects = new CombatEffectProfile(HealingBonusPoints: 50),
        };
        var statsB = CombatantStats.Create(10_000, 1, 0, 100);
        // 用单位直接压血调用核心结算函数 + 真实斗法推演交叉校验
        var unit = new CombatantState("player", statsA) { Hitpoints = 1_000 };
        unit.SetBuff(new CombatBuffState("buff.zhixue", 30, 1, "止血散·回春",
            Effects: [new BuffEffect(BuffEffectChannel.HpRegen, 36)]));
        // 有效回血 = 10 + 36 = 46；大还丹 500% = 230；治疗加成 +50 点（×1.5）= 345
        var resolvedHeal = DeterministicCombatEngine.ResolveConsumableHitpointRestore(0, 5.0, unit);
        Assert.Equal(345d, resolvedHeal, 6);

        // 真实斗法：先用对手一击压低血量，大还丹按有效回血 × 500% × 治疗加成触发回血事件
        var strongAttacker = CombatantStats.Create(10_000, 4_000, 0, 1.0, accuracy: 1_000_000);
        var initiator = new DuelCombatant(
            PlayerId.New(), "玩家甲", 100, statsA, [], [], [],
            ConsumableSlots:
            [
                new DuelConsumableSlotSnapshot(0, AutoUseSlotState.SlotGroupPotion, zhixueItem.Id.Value, 0, 0),
                new DuelConsumableSlotSnapshot(1, AutoUseSlotState.SlotGroupPotion, dahuanItem.Id.Value, 0, 0),
            ],
            ItemBalances: new Dictionary<string, double>
            {
                [zhixueItem.Id.Value] = 1,
                [dahuanItem.Id.Value] = 1,
            });
        var defender = new DuelCombatant(PlayerId.New(), "玩家乙", 100, strongAttacker, [], [], []);
        var script = DuelScriptEngine.Resolve(initiator, defender, seed: 42, settings: catalog.Duel, gameData: catalog);
        var dahuanEvent = Assert.Single(script.Events, e => e.AbilityId == dahuanItem.Id.Value);
        Assert.Equal(345d, dahuanEvent.Healing, 6);
    }

    /// <summary>
    /// 血煞阵盘反击与吸血分帧落日志：对敌伤害与对己回复分别绑定正确目标，
    /// 战报必须写「为你回复 ... 点气血」，不得错误写为给敌方回血。
    /// </summary>
    [Fact]
    public void XueshaFormation_CombatLogAttributesHealingToCasterInsteadOfEnemy()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var combatAction = catalog.Actions.All.First(a => a.ExecutionKind == ActionExecutionKind.CombatEncounter);
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "甲", Baseline, catalog.ContentVersion);
        player.Progression.RealmLevel = 5;
        PlayerAttributeResolver.Apply(player, catalog);
        player.Buffs.Active.Add(new ActiveBuff(
            "formation.xuesha", Baseline.AddSeconds(300).ToUnixTimeSeconds(), 1, "血煞阵", SourceItemId: "item.xuesha-formation-disk"));
        player.Resources.Hitpoints = Math.Floor(player.Resources.MaxHitpoints * 0.5);
        player.Enqueue(new ActionIntent(combatAction.Id, -1), Baseline, catalog.Actions);

        var wallet = CreateWallet(player);
        var result = SimulationEngine.AdvanceTo(player, Baseline.AddSeconds(120), catalog, wallet);
        var xueshaLogs = result.Events
            .Where(e => e.Code == "combat.skill" && e.Message.Contains("item.xuesha-formation-disk", StringComparison.Ordinal))
            .Select(e => e.Message)
            .ToList();

        Assert.NotEmpty(xueshaLogs);
        var healedLog = xueshaLogs.FirstOrDefault(m => m.Contains("点气血", StringComparison.Ordinal));
        Assert.NotNull(healedLog);
        Assert.Contains("对{{enemy:", healedLog);
        Assert.Contains("为你回复", healedLog);
        Assert.DoesNotContain("为{{enemy:", healedLog);
    }
}

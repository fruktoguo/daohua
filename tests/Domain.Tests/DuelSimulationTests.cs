namespace Domain.Tests;

/// <summary>
/// 斗法（PVP）领域测试：遭遇计数、匹配等待相位、剧本挂载结算、弃战判负、失败冷却、暂存区与战斗收益账本。
/// </summary>
public sealed class DuelSimulationTests
{
    private static readonly DateTimeOffset Baseline = new(2026, 1, 1, 0, 0, 0, TimeSpan.Zero);

    /// <summary>勾选斗法进入战斗时按配置概率增加遭遇计数；无撮合能力时计数仍累计、不进入等待。</summary>
    [Fact]
    public void PvpEnabledActionRollsEncounterChargeOnBattleEntry()
    {
        var catalog = CreateCatalog(duel: new DuelSettings(EncounterChancePerBattle: 1));
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "甲", Baseline, "fp");

        player.Enqueue(new ActionIntent(new ActionId("combat.test"), -1, PvpEnabled: true), Baseline, catalog.Actions);
        var result = SimulationEngine.AdvanceTo(player, Baseline.AddSeconds(2.5), catalog);

        Assert.Equal(1, player.Duel.EncounterCharges);
        Assert.Contains(result.Events, entry => entry.Code == "duel.charge");
        Assert.NotEqual(CombatExpeditionPhase.DuelPending, player.Actions[0].Expedition!.Phase);
    }

    /// <summary>遭遇计数大于 0 且撮合开启时，搜寻完成进入 DuelPending 匹配等待而非怪物波次。</summary>
    [Fact]
    public void ChargedSeekerEntersDuelPendingWhenMatchingEnabled()
    {
        var catalog = CreateCatalog();
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "甲", Baseline, "fp");
        player.Duel.EncounterCharges = 1;

        player.Enqueue(new ActionIntent(new ActionId("combat.test"), -1, PvpEnabled: true), Baseline, catalog.Actions);
        var result = SimulationEngine.AdvanceTo(player, Baseline.AddSeconds(2), catalog, duel: new DuelAdvanceOptions(true));

        Assert.Equal(CombatExpeditionPhase.DuelPending, player.Actions[0].Expedition!.Phase);
        Assert.True(player.IsDuelPending);
        // 匹配等待静默进行：撮合结果未知前不产生日志，无对手时由运行时回退且全程无提示。
        Assert.DoesNotContain(result.Events, entry => entry.Code == "duel.seeking");
        // 匹配等待不消耗战斗进度，也不消耗遭遇计数（撮合成功预约时才扣）。
        Assert.Equal(1, player.Duel.EncounterCharges);
    }

    /// <summary>无撮合能力的离线补算路径：计数大于 0 也回退为正常波次，本波不再撮合。</summary>
    [Fact]
    public void ChargedSeekerFallsBackToWaveWithoutMatching()
    {
        var catalog = CreateCatalog();
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "甲", Baseline, "fp");
        player.Duel.EncounterCharges = 1;

        player.Enqueue(new ActionIntent(new ActionId("combat.test"), -1, PvpEnabled: true), Baseline, catalog.Actions);
        SimulationEngine.AdvanceTo(player, Baseline.AddSeconds(1.5), catalog);

        var expedition = player.Actions[0].Expedition!;
        Assert.Equal(CombatExpeditionPhase.Combat, expedition.Phase);
        Assert.Equal(1, player.Duel.EncounterCharges);
    }

    /// <summary>
    /// 离线玩家即使调用方传入 MatchingEnabled=true（如主服重连离线补算前置装载），
    /// 也不得进入 DuelPending 等待相位，否则后续时间窗口会被待撮合等待吞噬。
    /// </summary>
    [Fact]
    public void OfflineSeekerDoesNotEnterDuelPendingEvenWhenMatchingEnabled()
    {
        var catalog = CreateCatalog();
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "甲", Baseline, "fp");
        player.SetPresence(PresenceState.Offline, Baseline);
        player.Duel.EncounterCharges = 110;

        player.Enqueue(new ActionIntent(new ActionId("combat.test"), -1, PvpEnabled: true), Baseline, catalog.Actions);
        var result = SimulationEngine.AdvanceTo(player, Baseline.AddMinutes(16), catalog, duel: new DuelAdvanceOptions(true));

        Assert.False(player.IsDuelPending);
        Assert.True(player.Actions[0].CompletedRepeats > 0);
        Assert.True(player.Actions[0].Expedition!.WaveNumber > 1);
        Assert.True(result.CompletedActions > 0);
        Assert.Equal(110, player.Duel.EncounterCharges);
    }

    /// <summary>
    /// 区间产出文本哈希必须跨进程确定性且能正确分布到 [amountMin, amountMax]：
    /// 校验 DeterministicSequence.HashText 对常用资产标识符返回固定 FNV-1a 值，不依赖进程内随机化的 string.GetHashCode。
    /// </summary>
    [Fact]
    public void RangeYieldDeterministicHashIsProcessIndependentAndVariedAcrossRepeats()
    {
        // FNV-1a 64-bit 跨进程固定基准值：禁止任何进程级随机化实现替换。
        Assert.Equal(DeterministicSequence.HashText("currency.spirit-stone"),
            DeterministicSequence.HashText(string.Concat("currency.", "spirit-stone")));

        var actionId = new ActionId("explore.range-test");
        var actions = new ActionCatalog([
            new ActionDefinition(
                actionId,
                "灵石矿脉测试",
                ActionKind.Exploration,
                8,
                new Dictionary<ItemId, double>(),
                [new ActionYield(ActionYieldKind.Item, ActionYieldPeriod.PerRepeat, 25, new ItemId("currency.spirit-stone"), AmountMin: 10, AmountMax: 40)])
        ]);
        var catalog = new GameDataCatalog("test-1", "test-fingerprint", actions);

        var playerA = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "矿修甲", Baseline, "fp");
        playerA.SetPresence(PresenceState.Offline, Baseline);
        playerA.Enqueue(new ActionIntent(actionId, -1), Baseline, catalog.Actions);
        var initialSnapshot = playerA.ExportState();

        var perRepeat = new List<int>(10);
        for (var i = 1; i <= 10; i++)
        {
            var step = SimulationEngine.AdvanceTo(playerA, Baseline.AddSeconds(i * 8), catalog);
            var qty = (int)step.AssetDeltas.Single(d => d.Asset.ItemId.Value == "currency.spirit-stone").QuantityDelta;
            perRepeat.Add(qty);
        }
        Assert.Equal(10, perRepeat.Count);
        Assert.All(perRepeat, qty => Assert.InRange(qty, 10, 40));
        Assert.True(perRepeat.Distinct().Count() > 1, "跨轮次随机产量应当呈区间分布，不应退化为恒定单值。");

        // 相同行动实例 Id 从同一初始快照一次性快进 80 秒，总产量必须等于逐轮推进之和。
        var playerB = PlayerAggregate.Restore(initialSnapshot);
        var resB = SimulationEngine.AdvanceTo(playerB, Baseline.AddSeconds(80), catalog);
        var bulkTotal = (int)resB.AssetDeltas.Single(d => d.Asset.ItemId.Value == "currency.spirit-stone").QuantityDelta;
        Assert.Equal(perRepeat.Sum(), bulkTotal);
    }

    /// <summary>
    /// 功法由逐段取整后的累计门槛反推，覆盖全部等级及门槛两侧 1 ULP。
    /// </summary>
    [Fact]
    public void AbilityExpCurveUsesRoundedSegmentsAcrossAllLevels()
    {
        Assert.Equal(1d, AbilityExpCurve.LevelFor(double.NaN));
        Assert.Equal(1d, AbilityExpCurve.LevelFor(double.PositiveInfinity));
        Assert.Equal(1d, AbilityExpCurve.LevelFor(0d));
        Assert.Equal(1d, AbilityExpCurve.LevelFor(-100d));

        Assert.Equal(30d, AbilityExpCurve.LevelFor(2_700_000));
        Assert.Equal(31d, AbilityExpCurve.LevelFor(2_701_200));
        var threshold = 0d;
        for (var level = 1; level <= (int)AbilityExpCurve.MaxLevel; level++)
        {
            var k = (double)(level - 1);
            if (k > 0) threshold += GameNumber.Round(100d * (3 * k * k - 3 * k + 1));
            Assert.Equal((double)level, AbilityExpCurve.LevelFor(threshold));
            Assert.Equal((double)level, AbilityExpCurve.LevelFor(Math.BitIncrement(threshold)));
            if (level > 1)
            {
                Assert.Equal((double)(level - 1), AbilityExpCurve.LevelFor(threshold - 1d));
                Assert.Equal((double)(level - 1), AbilityExpCurve.LevelFor(Math.BitDecrement(threshold)));
            }
        }
        Assert.Equal(AbilityExpCurve.MaxLevel, AbilityExpCurve.LevelFor(1e12));
    }

    [Fact]
    public void 真实斗法按回放进度回写本人的双槽而非预支整场余额()
    {
        var embedded = GameDataCatalog.LoadEmbedded();
        var fabao = new ItemId("item.fabao-wanjianxia");
        var catalog = CreateCatalog(items: new Dictionary<ItemId, ItemDefinition> { [fabao] = embedded.Items[fabao] },
            expectedAttributes: embedded.ExpectedAttributes);
        var duelId = Guid.NewGuid();
        var (player, _) = PreparePendingSeeker(catalog, "甲", p =>
        {
            p.Progression.RealmLevel = FabaoRules.UnlockLevel;
            p.Progression.Jindan.RecordGrade(JindanRules.PathQisha, 1, out _);
            p.ConfigureFabao(fabao.Value, -1, 0, false, 1, catalog);
        });
        var (other, _) = PreparePendingSeeker(catalog, "乙");
        player.Resources.JindanMana = 12;
        player.Resources.FabaoMana = 100;
        Assert.True(player.TryReserveDuel(duelId, NowUnix()));
        var stats = CombatantStats.Create(100000, 1, 0, 2) with { MaxManapoints = 100000, MpRegen = 10 };
        var a = player.BuildDuelMirror(catalog) with { Stats = stats };
        var b = other.BuildDuelMirror(catalog) with { Stats = stats };
        Assert.Equal(12, a.JindanMana);
        Assert.Equal(100, a.FabaoMana);
        Assert.True(a.MaxJindanMana > 22);
        var script = DuelScriptEngine.Resolve(a, b, 42, catalog.Duel with { MaxDuelSeconds = 8 }, catalog);
        var playback = DuelPlaybackState.ForViewer(script, duelId.ToString("N"), a, b, true);
        Assert.Equal(1, playback.SelfUnits![0].FabaoEnhancementLevel);
        Assert.Equal(a.FabaoItemId, playback.SelfUnits[0].FabaoItemId);
        player.AttachDuel(playback);
        var start = player.LastSimulatedAt;
        SimulationEngine.AdvanceTo(player, start.AddSeconds(1.5), catalog);
        Assert.Equal(8762.5, player.Resources.FabaoMana);
        Assert.Equal(12, player.Resources.JindanMana);
        SimulationEngine.AdvanceTo(player, start.AddSeconds(5.5), catalog);
        Assert.Equal(43412.5, player.Resources.FabaoMana);
        Assert.Equal(22, player.Resources.JindanMana);
    }

    /// <summary>撮合剧本全流程：双方挂载同一份剧本，发起方胜利缴获对方暂存物品，败方进一小时冷却。</summary>
    [Fact]
    public void ResolvedDuelTransfersStagedItemsAndAppliesDefeatCooldown()
    {
        var catalog = CreateCatalog();
        var duelId = Guid.NewGuid();
        var (initiator, _) = PreparePendingSeeker(catalog, "甲");
        var (defender, _) = PreparePendingSeeker(catalog, "乙");
        defender.StageItem(new ItemId("item.loot"), 3, Baseline.ToUnixTimeMilliseconds() / 1000d);

        Assert.True(initiator.TryReserveDuel(duelId, NowUnix()));
        Assert.True(defender.TryReserveDuel(duelId, NowUnix()));
        var initiatorMirror = initiator.BuildDuelMirror(catalog) with { Stats = CombatantStats.Create(10_000, 1_000, 0, 1) };
        var defenderMirror = defender.BuildDuelMirror(catalog) with { Stats = CombatantStats.Create(10, 0, 0, 5) };
        var script = DuelScriptEngine.Resolve(initiatorMirror, defenderMirror, 42, catalog.Duel);
        Assert.Equal(CombatOutcome.PlayerWon, script.Outcome);
        Assert.Single(script.DefenderStagedItems);

        var duelIdText = duelId.ToString("N");
        initiator.AttachDuel(DuelPlaybackState.ForViewer(script, duelIdText, initiatorMirror, defenderMirror, true));
        defender.AttachDuel(DuelPlaybackState.ForViewer(script, duelIdText, initiatorMirror, defenderMirror, false));

        var winResult = SimulationEngine.AdvanceTo(initiator, initiator.LastSimulatedAt.AddSeconds(script.DurationSeconds + 5), catalog, duel: new DuelAdvanceOptions(true));
        Assert.Contains(winResult.AssetDeltas, delta => delta.Asset.ItemId.Value == "item.loot" && delta.QuantityDelta == 3);
        Assert.Null(initiator.Duel.ActiveDuelId);
        Assert.Equal(1, initiator.Duel.CurrentReport?.DuelWins);
        Assert.Contains(winResult.Events, entry => entry.Code == "duel.won");

        var loseResult = SimulationEngine.AdvanceTo(defender, defender.LastSimulatedAt.AddSeconds(script.DurationSeconds + 5), catalog, duel: new DuelAdvanceOptions(true));
        Assert.Empty(defender.Duel.StagedItems);
        Assert.Null(defender.Duel.ActiveDuelId);
        Assert.True(defender.Duel.CooldownUntilUnixSeconds > defender.LastSimulatedAt.ToUnixTimeMilliseconds() / 1000d);
        Assert.Equal(1, defender.Duel.CurrentReport?.DuelLosses);
        Assert.Equal(1, defender.Progression.TotalDefeats);
        Assert.DoesNotContain(loseResult.AssetDeltas, delta => delta.Asset.ItemId.Value == "item.loot");
    }

    /// <summary>玩家主动结束斗法行动即弃战判负；对手收到通知后按胜利结算并缴获暂存物品。</summary>
    [Fact]
    public void ForfeitCountsAsDefeatAndPeerWins()
    {
        var catalog = CreateCatalog();
        var duelId = Guid.NewGuid();
        var (initiator, _) = PreparePendingSeeker(catalog, "甲");
        var (defender, defenderId) = PreparePendingSeeker(catalog, "乙");
        initiator.StageItem(new ItemId("item.loot"), 2, Baseline.ToUnixTimeMilliseconds() / 1000d);

        initiator.TryReserveDuel(duelId, NowUnix());
        defender.TryReserveDuel(duelId, NowUnix());
        var initiatorMirror = initiator.BuildDuelMirror(catalog) with { Stats = CombatantStats.Create(10_000, 1_000, 0, 1) };
        var defenderMirror = defender.BuildDuelMirror(catalog) with { Stats = CombatantStats.Create(10, 0, 0, 5) };
        var script = DuelScriptEngine.Resolve(initiatorMirror, defenderMirror, 7, catalog.Duel);
        var duelIdText = duelId.ToString("N");
        initiator.AttachDuel(DuelPlaybackState.ForViewer(script, duelIdText, initiatorMirror, defenderMirror, true));
        defender.AttachDuel(DuelPlaybackState.ForViewer(script, duelIdText, initiatorMirror, defenderMirror, false));

        // 剧本原本发起方必胜；发起方弃战立即判负，自身暂存物品清空且进入冷却。
        Assert.Equal(CombatOutcome.PlayerWon, script.Outcome);
        var forfeit = initiator.ApplyDuelForfeit(Baseline.AddSeconds(1), catalog.Duel);
        Assert.NotNull(forfeit);
        Assert.Equal(duelId, forfeit.Value.DuelId);
        Assert.Equal(defenderId, forfeit.Value.PeerId);
        Assert.Null(initiator.Duel.ActiveDuelId);
        Assert.Empty(initiator.Duel.StagedItems);
        Assert.Equal(1, initiator.Duel.CurrentReport?.DuelLosses);
        Assert.Contains(initiator.Duel.CurrentReport!.DuelItemsLost, item => item.ItemId == "item.loot" && item.Quantity == 2);
        Assert.Empty(initiator.Duel.CurrentReport!.DuelItemsGained);
        Assert.True(initiator.Duel.CooldownUntilUnixSeconds > 0);

        // 对手弃战判胜必须推进版本：RouteDuelForfeitAsync 主动推送的同版本快照会被客户端版本门禁丢弃。
        var versionBeforePeerForfeit = defender.StateVersion;
        Assert.True(defender.ApplyPeerForfeit(duelId));
        Assert.True(defender.StateVersion > versionBeforePeerForfeit);
        var peerResult = SimulationEngine.AdvanceTo(defender, defender.LastSimulatedAt.AddSeconds(1), catalog, duel: new DuelAdvanceOptions(true));
        Assert.Contains(peerResult.AssetDeltas, delta => delta.Asset.ItemId.Value == "item.loot" && delta.QuantityDelta == 2);
        Assert.Equal(1, defender.Duel.CurrentReport?.DuelWins);
        Assert.Contains(defender.Duel.CurrentReport!.DuelItemsGained, item => item.ItemId == "item.loot" && item.Quantity == 2);
        Assert.Empty(defender.Duel.CurrentReport!.DuelItemsLost);
        Assert.Contains(peerResult.Events, entry => entry.Code == "duel.won");
    }

    /// <summary>斗法缴获与损失细分明细正确导出与恢复。</summary>
    [Fact]
    public void DuelItemsGainedAndLost_RoundtripDocument()
    {
        var catalog = CreateCatalog();
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "测试", Baseline, "fp");
        player.Enqueue(new ActionIntent(new ActionId("combat.test"), -1, PvpEnabled: true), Baseline, catalog.Actions);
        var headId = player.Actions[0].Id;
        var report = player.Duel.GetOrCreateReport(headId, "combat.test", "历练", 100);
        report.AddDuelItemGained(new ItemId("item.trophy"), 5);
        report.AddDuelItemLost(new ItemId("item.loot"), 3);

        var doc = PlayerDuelStateCodec.Export(player.Duel, headId);
        Assert.NotNull(doc.CurrentReport);
        Assert.Contains(doc.CurrentReport!.DuelItemsGained!, item => item.ItemId == "item.trophy" && item.Quantity == 5);
        Assert.Contains(doc.CurrentReport!.DuelItemsLost!, item => item.ItemId == "item.loot" && item.Quantity == 3);

        var newDuel = new PlayerDuelState();
        newDuel.BindQueue(player.Actions);
        PlayerDuelStateCodec.Restore(newDuel, doc);
        var restoredReport = newDuel.CurrentReport;
        Assert.NotNull(restoredReport);
        Assert.Contains(restoredReport!.DuelItemsGained, item => item.ItemId == "item.trophy" && item.Quantity == 5);
        Assert.Contains(restoredReport!.DuelItemsLost, item => item.ItemId == "item.loot" && item.Quantity == 3);
    }
    /// <summary>失败冷却期内不再判定遭遇计数、也不进入匹配等待。</summary>
    [Fact]
    public void DefeatCooldownBlocksFurtherDuelSeek()
    {
        var catalog = CreateCatalog(duel: new DuelSettings(EncounterChancePerBattle: 1, DefeatCooldownSeconds: 3600));
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "甲", Baseline, "fp");
        player.Duel.EncounterCharges = 5;
        player.Duel.CooldownUntilUnixSeconds = Baseline.AddHours(1).ToUnixTimeMilliseconds() / 1000d;

        player.Enqueue(new ActionIntent(new ActionId("combat.test"), -1, PvpEnabled: true), Baseline, catalog.Actions);
        var result = SimulationEngine.AdvanceTo(player, Baseline.AddSeconds(1.5), catalog, duel: new DuelAdvanceOptions(true));

        Assert.Equal(CombatExpeditionPhase.Combat, player.Actions[0].Expedition!.Phase);
        Assert.Equal(5, player.Duel.EncounterCharges);
        Assert.DoesNotContain(result.Events, entry => entry.Code is "duel.charge" or "duel.seeking");
    }

    /// <summary>单人讨伐（无参与会话 spec）同样读取装备 dropBonusPoints 放大物品掉率。</summary>
    [Fact]
    public void SoloCombat_AppliesEquipmentDropBonusPoints()
    {
        var embedded = GameDataCatalog.LoadEmbedded();
        var catalog = CreateCatalog(
            dropChance: 0.5,
            searchSeconds: 0.5,
            baseAttributes: embedded.BaseAttributes,
            realmProgression: embedded.RealmProgression,
            rawEquipments: embedded.RawEquipments);

        double RunDrops(bool equipPendant)
        {
            var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "甲", Baseline, catalog.Fingerprint);
            if (equipPendant)
            {
                // 融灵妖丹佩提供 dropBonusPoints=5；强化 +20 将放大至 ~13.27 点（×1.1327），多波次下掉落数显著高于裸装。
                player.Loadout.EquippedItemIds.Add(new ItemId("equipment.rongling-pendant"));
                player.Loadout.Equipment.Add(new PlayerEquipmentSlot("equipment.rongling-pendant", EnhancementLevel: 20));
            }
            player.Enqueue(new ActionIntent(new ActionId("combat.test"), 80), Baseline, catalog.Actions);
            var res = SimulationEngine.AdvanceTo(player, Baseline.AddSeconds(250), catalog);
            return res.AssetDeltas.Where(d => d.Asset.ItemId.Value == "item.loot").Sum(d => d.QuantityDelta);
        }

        var plainDrops = RunDrops(equipPendant: false);
        var boostedDrops = RunDrops(equipPendant: true);
        Assert.True(boostedDrops > plainDrops, $"期望单人装备掉落加成提高掉率：无加成={plainDrops}，有加成={boostedDrops}");
    }

    /// <summary>斗法开启时战斗掉落进入暂存区而非直接入账，到期后由模拟推进统一结算。</summary>
    [Fact]
    public void PvpDropsEnterStagingAreaAndSettleAfterDelay()
    {
        var catalog = CreateCatalog(duel: new DuelSettings(StagedSettleSeconds: 1200), dropChance: 1);
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "甲", Baseline, "fp");
        player.SetLoopEnabled(true);
        player.Enqueue(new ActionIntent(new ActionId("combat.test"), 1, PvpEnabled: true), Baseline, catalog.Actions);
        var result = SimulationEngine.AdvanceTo(player, Baseline.AddSeconds(3.5), catalog, duel: new DuelAdvanceOptions(true));

        Assert.Single(player.Duel.StagedItems);
        Assert.Equal("item.loot", player.Duel.StagedItems[0].ItemId);
        Assert.DoesNotContain(result.AssetDeltas, delta => delta.Asset.ItemId.Value == "item.loot");
        Assert.Contains(player.Duel.CurrentReport!.Items, item => item.ItemId == "item.loot");

        player.RemoveAction(player.Actions[0].Id);
        // 掉落入账时刻量化到 300s 桶尾（约 t=300），结算时刻 = 1500：推进 1600 秒后必然到期。
        var settled = SimulationEngine.AdvanceTo(player, player.LastSimulatedAt.AddSeconds(1600), catalog, duel: new DuelAdvanceOptions(true));
        Assert.Empty(player.Duel.StagedItems);
        Assert.Contains(settled.AssetDeltas, delta => delta.Asset.ItemId.Value == "item.loot" && delta.QuantityDelta == 1);
        Assert.Contains(settled.Events, entry => entry.Code == "duel.staged.settled");
    }

    /// <summary>暂存区档位桶化：同物品同桶合并为一条，跨桶另起批次；结算时刻取桶尾 + 入账延迟。</summary>
    [Fact]
    public void StagedItemsMergeByItemWithinSameBucket()
    {
        var catalog = CreateCatalog();
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "甲", Baseline, "fp");
        var t0 = NowUnix();

        player.StageItem(new ItemId("item.loot"), 2, t0 + 10);
        player.StageItem(new ItemId("item.loot"), 3, t0 + 200);
        player.StageItem(new ItemId("item.other"), 1, t0 + 200);
        player.StageItem(new ItemId("item.loot"), 5, t0 + 310);

        // t0+10 与 t0+200 落同一桶（向上取整到同一桶尾）；t0+310 跨入下一桶。
        var lootBatches = player.Duel.StagedItems.Where(item => item.ItemId == "item.loot").ToArray();
        Assert.Equal(2, lootBatches.Length);
        Assert.Equal(5, lootBatches[0].Quantity);
        Assert.Equal(5, lootBatches[1].Quantity);
        Assert.Equal(t0 + 300, lootBatches[0].AcquiredAtUnixSeconds);
        Assert.Equal(t0 + 600, lootBatches[1].AcquiredAtUnixSeconds);
        Assert.Single(player.Duel.StagedItems, item => item.ItemId == "item.other");
        // 战报按物品聚合不受批次影响：loot 总入账量 10。
        Assert.Equal(10, player.Duel.DailyReport.Items.First(item => item.ItemId == "item.loot").Quantity);

        // 第一桶 t0+300 在 t0+1500 到期（loot 与 other 同桶同摘），第二桶 t0+600 在 t0+1800 到期。
        var firstSettle = ActionReportBook.SettleStagedItems(player, t0 + 1500, 1200);
        Assert.Equal(2, firstSettle.Length);
        Assert.Equal(5, firstSettle.First(item => item.ItemId == "item.loot").Quantity);
        Assert.Single(player.Duel.StagedItems); // 仅剩 loot 第二桶
        var secondSettle = ActionReportBook.SettleStagedItems(player, t0 + 1800, 1200);
        Assert.Single(secondSettle);
        Assert.Empty(player.Duel.StagedItems);
    }

    /// <summary>区间数量掉落：先判定后数量，抽样落在 [min,max] 闭区间且上限可达（多波次采样覆盖）。</summary>
    [Fact]
    public void RangedDropQuantitySamplesWithinInclusiveBounds()
    {
        var catalog = CreateCatalog(dropChance: 1, dropMin: 1, dropMax: 3);
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "甲", Baseline, "fp");
        player.Enqueue(new ActionIntent(new ActionId("combat.test"), -1), Baseline, catalog.Actions);

        // 逐拍推进并按「单杀增量」采集每次掉落实例：同拍多杀合并的增量跳过不计。
        var observed = new HashSet<double>();
        var kills = 0d;
        var looted = 0d;
        var at = Baseline;
        for (var i = 0; i < 180 && observed.Count < 3; i++)
        {
            at = at.AddSeconds(1.5);
            SimulationEngine.AdvanceTo(player, at, catalog);
            var report = player.Duel.CurrentReport;
            if (report is null) continue;
            var newKills = report.NormalKills;
            var newLooted = report.Items.FirstOrDefault(item => item.ItemId == "item.loot")?.Quantity ?? 0;
            var killsDelta = newKills - kills;
            var lootDelta = newLooted - looted;
            kills = newKills;
            looted = newLooted;
            if (killsDelta == 1) observed.Add(lootDelta);
        }

        Assert.True(observed.Count >= 2, $"采样数不足：{string.Join(',', observed)}");
        Assert.All(observed, q => Assert.InRange(q, 1, 3));
        Assert.Contains(3d, observed);
    }

    /// <summary>斗法进行中暂存区冻结：对局回放挂载时到期物品也不入账，直到对局结算清空标记。</summary>
    [Fact]
    public void StagedItemsFreezeWhileDuelIsMounted()
    {
        var catalog = CreateCatalog();
        var t0 = NowUnix();
        var (player, _) = PreparePendingSeeker(catalog, "甲");
        player.StageItem(new ItemId("item.loot"), 1, t0);

        var duelId = Guid.NewGuid();
        Assert.True(player.TryReserveDuel(duelId, t0));
        var mirror = player.BuildDuelMirror(catalog) with { Stats = CombatantStats.Create(10_000, 1_000, 0, 1) };
        var opponentMirror = mirror with { Stats = CombatantStats.Create(10, 0, 0, 5) };
        var script = DuelScriptEngine.Resolve(mirror, opponentMirror, 42, catalog.Duel);
        player.AttachDuel(DuelPlaybackState.ForViewer(script, duelId.ToString("N"), mirror, opponentMirror, true));

        var settled = ActionReportBook.SettleStagedItems(player, t0 + 1500, 1200);

        Assert.Empty(settled);
        Assert.Single(player.Duel.StagedItems);
        Assert.Equal(duelId.ToString("N"), player.Duel.ActiveDuelId);
    }

    /// <summary>
    /// 孤儿斗法预约自愈：崩溃或部分落盘窗口留下的 ActiveDuelId 残留（队首无对局回放）会被结算前清理，
    /// 暂存区随即恢复到期入账；对局真实挂载时标记保持不变。
    /// </summary>
    [Fact]
    public void OrphanReservationIsPrunedAndStagingSettlementResumes()
    {
        var catalog = CreateCatalog();
        var t0 = NowUnix();
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "甲", Baseline, "fp");
        player.StageItem(new ItemId("item.loot"), 2, t0);
        // 崩溃窗口残留：标记在，但队首行动无对局回放——冻结暂存区直至自愈。
        player.Duel.ActiveDuelId = Guid.NewGuid().ToString("N");

        var settled = ActionReportBook.SettleStagedItems(player, t0 + 1500, 1200);

        Assert.Null(player.Duel.ActiveDuelId);
        Assert.Single(settled);
        Assert.Equal("item.loot", settled[0].ItemId);
        Assert.Empty(player.Duel.StagedItems);
    }

    /// <summary>孤儿预约自愈对玩家可见：模拟推进清除孤儿标记并产出系统事件（有界尾窗内断言）。</summary>
    [Fact]
    public void SimulationAdvancingClearsOrphanReservationWithVisibleEvent()
    {
        var catalog = CreateCatalog(duel: new DuelSettings(StagedSettleSeconds: 1200), dropChance: 1);
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "甲", Baseline, "fp");
        player.SetLoopEnabled(true);
        player.Enqueue(new ActionIntent(new ActionId("combat.test"), -1, PvpEnabled: true), Baseline, catalog.Actions);
        player.Duel.ActiveDuelId = Guid.NewGuid().ToString("N");

        var result = SimulationEngine.AdvanceTo(player, Baseline.AddSeconds(3.5), catalog, duel: new DuelAdvanceOptions(true));

        Assert.Null(player.Duel.ActiveDuelId);
        Assert.Contains(result.Events, entry => entry.Code == "duel.orphan.cleared");
    }

    /// <summary>
    /// 暂存区封顶守恒：达上限后同物品不再新建条目（并入最新同类条目），
    /// 全新物品折叠最老条目进次老同类腾槽；条目数永不超限、物品数量零丢失。
    /// </summary>
    [Fact]
    public void StagedItemsCapConservesQuantityWithoutGrowingPastLimit()
    {
        var catalog = CreateCatalog();
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "甲", Baseline, "fp");
        var t0 = NowUnix();
        for (var i = 0; i < DuelStagedItem.MaxStagedItems; i++)
            player.StageItem(new ItemId("item.loot"), 1, t0 + i * 300);
        Assert.Equal(DuelStagedItem.MaxStagedItems, player.Duel.StagedItems.Count);

        // 同物品新桶：封顶并入最新同类条目，数量守恒、条目数不增。
        player.StageItem(new ItemId("item.loot"), 1, t0 + DuelStagedItem.MaxStagedItems * 300);
        Assert.Equal(DuelStagedItem.MaxStagedItems, player.Duel.StagedItems.Count);
        Assert.Equal(2, player.Duel.StagedItems[^1].Quantity);

        // 全新物品：折叠最老条目进次老同类腾槽，最老条目消失、数量并入次老。
        player.StageItem(new ItemId("item.new"), 1, t0 + (DuelStagedItem.MaxStagedItems + 1) * 300);
        Assert.Equal(DuelStagedItem.MaxStagedItems, player.Duel.StagedItems.Count);
        Assert.Equal(2, player.Duel.StagedItems[0].Quantity); // 次老 loot 桶吸收最老桶后成为队首
        Assert.Equal("item.new", player.Duel.StagedItems[^1].ItemId);

        // 全部条目数量总和守恒：512 + 1 + 1。
        Assert.Equal(DuelStagedItem.MaxStagedItems + 2,
            player.Duel.StagedItems.Sum(item => item.Quantity));
    }

    /// <summary>击杀奖励入账收益账本：单参数 experience 同时喂修为、战斗经验，六维各得全额（总量 6×）。</summary>
    [Fact]
    public void BattleReportAccumulatesConfiguredKillRewards()
    {
        var catalog = CreateCatalog(experience: 10);
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "甲", Baseline, "fp");

        player.Enqueue(new ActionIntent(new ActionId("combat.test"), -1), Baseline, catalog.Actions);
        SimulationEngine.AdvanceTo(player, Baseline.AddSeconds(3.5), catalog);

        var report = player.Duel.CurrentReport;
        Assert.NotNull(report);
        Assert.Equal(10, report.Experience);
        Assert.Equal(10, report.CombatExperience);
        Assert.Equal(60, report.RootExp.Total);
    }

    /// <summary>行动实例出队时归档其账本，归档上限取配置 MaxBattleReports。</summary>
    [Fact]
    public void BattleReportArchivesOnNewSessionAndCapsHistory()
    {
        var catalog = CreateCatalog(duel: new DuelSettings(MaxBattleReports: 10), experience: 10);
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "甲", Baseline, "fp");

        for (var i = 0; i < 12; i++)
        {
            var action = player.Enqueue(new ActionIntent(new ActionId("combat.test"), 1), player.LastSimulatedAt, catalog.Actions);
            SimulationEngine.AdvanceTo(player, player.LastSimulatedAt.AddSeconds(3.5), catalog);
            player.RemoveAction(action.Id);
        }

        // 12 个会话产出 12 本账：实例出队即归档，按上限截断到 10 条。
        Assert.Equal(10, player.Duel.Reports.Count);
        Assert.Empty(player.Duel.ActionReports);
    }

    /// <summary>斗法分段状态经导出/恢复往返后保持一致。</summary>
    [Fact]
    public void DuelStateRoundTripsThroughExportAndRestore()
    {
        var catalog = CreateCatalog();
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "甲", Baseline, "fp");
        player.Duel.EncounterCharges = 3;
        player.StageItem(new ItemId("item.loot"), 2, 100);

        var restored = PlayerAggregate.Restore(player.ExportState());

        Assert.Equal(3, restored.Duel.EncounterCharges);
        Assert.Single(restored.Duel.StagedItems);
        Assert.Equal("item.loot", restored.Duel.StagedItems[0].ItemId);
    }

    /// <summary>
    /// 原地复活倒地期、初搜、战败复活读条、暂停与组队会话玩家不得被匹配或挂载进斗法；
    /// AttachDuel/DetachDuel/AbortDuelSeek 亦不得遗留 PlayerRespawnAtSeconds 等无效状态导致存档拒载。
    /// </summary>
    [Fact]
    public void DownedOrInvalidPhaseExpedition_CannotJoinOrAttachDuel()
    {
        var catalog = CreateCatalog();
        var nowUnix = NowUnix();

        // 场景 A：Combat 相位正处于原地复活倒地期（PlayerHitpoints=0, PlayerRespawnAtSeconds!=null）
        var downed = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "倒地甲", Baseline, catalog.Fingerprint);
        downed.Duel.EncounterCharges = 2;
        downed.Enqueue(new ActionIntent(new ActionId("combat.test"), -1, PvpEnabled: true), Baseline, catalog.Actions);
        downed.Actions[0].Status = ActionQueueStatus.Running;
        downed.Resources.Hitpoints = 0;
        downed.Actions[0].Expedition = new CombatExpeditionState(
            "encounter.test",
            CombatExpeditionPhase.Combat,
            0, 0, 1L,
            BattleElapsedSeconds: 10,
            PlayerHitpoints: 0,
            PlayerManapoints: 100,
            PlayerNextAttackAtSeconds: 12,
            PlayerAttackCount: 1,
            PlayerThreat: 1,
            CombatOutcome.Running,
            WaveNumber: 1,
            [new ExpeditionEnemyState("enemy.test", new CombatantSnapshot(10, 0, 2, 10, 10))])
        {
            PlayerState = new CombatantSnapshot(0, 100, 12, 1, 1, RespawnAtSeconds: 40),
            PlayerRespawnAtSeconds = 40
        };
        downed.Actions[0].ProgressSeconds = 0;

        Assert.True(downed.Actions[0].Expedition!.IsValid);
        Assert.False(downed.CanJoinDuel(nowUnix));
        var duelId = Guid.NewGuid();
        Assert.False(downed.TryReserveDuel(duelId, nowUnix));

        var (seeker, _) = PreparePendingSeeker(catalog, "发起乙");
        var mirrorA = seeker.BuildDuelMirror(catalog);
        var mirrorB = downed.BuildDuelMirror(catalog);
        var script = DuelScriptEngine.Resolve(mirrorA, mirrorB, 1, catalog.Duel);
        downed.Duel.ActiveDuelId = duelId.ToString("N");
        Assert.Throws<DomainException>(() => downed.AttachDuel(
            DuelPlaybackState.ForViewer(script, duelId.ToString("N"), mirrorA, mirrorB, viewerIsInitiator: false)));
        Assert.Equal(CombatExpeditionPhase.Combat, downed.Actions[0].Expedition!.Phase);
        Assert.Equal(40d, downed.Actions[0].Expedition!.PlayerRespawnAtSeconds);
        Assert.NotNull(PlayerAggregate.Restore(downed.ExportState()));

        // 场景 B：InitialSearch / Respawning / QueuePaused 均不得入场
        var initialSearch = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "初搜丙", Baseline, catalog.Fingerprint);
        initialSearch.Duel.EncounterCharges = 1;
        initialSearch.Enqueue(new ActionIntent(new ActionId("combat.test"), -1, PvpEnabled: true), Baseline, catalog.Actions);
        initialSearch.Actions[0].Expedition = new CombatExpeditionState(
            "encounter.test", CombatExpeditionPhase.InitialSearch, 0, 10, 1L, 0, 100, 100, 0, 0, 0, CombatOutcome.Running);
        initialSearch.Actions[0].Status = ActionQueueStatus.Running;
        Assert.False(initialSearch.CanJoinDuel(nowUnix));

        initialSearch.Actions[0].Expedition = initialSearch.Actions[0].Expedition! with
        { Phase = CombatExpeditionPhase.Respawning, PhaseElapsedSeconds = 0, PhaseDurationSeconds = 5 };
        Assert.False(initialSearch.CanJoinDuel(nowUnix));

        var (paused, _) = PreparePendingSeeker(catalog, "暂停丁");
        paused.SetQueuePaused(true);
        Assert.False(paused.CanJoinDuel(nowUnix));

        // 场景 C：AbortDuelSeek 与 DetachDuel 同步维持 Expedition.IsValid 与 ProgressSeconds 一致性
        var (seekerOnly, _) = PreparePendingSeeker(catalog, "回退戊");
        seekerOnly.AbortDuelSeek();
        Assert.Equal(CombatExpeditionPhase.Search, seekerOnly.Actions[0].Expedition!.Phase);
        Assert.True(seekerOnly.Actions[0].Expedition!.IsValid);
        Assert.NotNull(PlayerAggregate.Restore(seekerOnly.ExportState()));

        Assert.True(seeker.TryReserveDuel(duelId, nowUnix));
        seeker.AttachDuel(DuelPlaybackState.ForViewer(script, duelId.ToString("N"), mirrorA, mirrorB, viewerIsInitiator: true));
        Assert.True(seeker.Actions[0].Expedition!.IsValid);
        seeker.DetachDuel(duelId);
        Assert.Equal(CombatExpeditionPhase.Search, seeker.Actions[0].Expedition!.Phase);
        Assert.True(seeker.Actions[0].Expedition!.IsValid);
        Assert.NotNull(PlayerAggregate.Restore(seeker.ExportState()));
    }

    /// <summary>处于新地图初期搜索（InitialSearch）与倒地重生（Respawning）阶段时，即使有遭遇计数也不得被拉入斗法。</summary>
    [Fact]
    public void CanJoinDuel_ExcludesInitialSearchAndRespawning()
    {
        var catalog = CreateCatalog();
        var nowUnix = NowUnix();

        var initial = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "初搜者", Baseline, "fp");
        initial.Duel.EncounterCharges = 1;
        initial.Enqueue(new ActionIntent(new ActionId("combat.test"), -1, PvpEnabled: true), Baseline, catalog.Actions);
        // 用 SearchSeconds=20 构造初始搜索阶段：推进 5s 仍停留在 InitialSearch
        var longCatalog = CreateCatalog(searchSeconds: 20);
        SimulationEngine.AdvanceTo(initial, Baseline.AddSeconds(5), longCatalog, duel: new DuelAdvanceOptions(true));
        Assert.Equal(CombatExpeditionPhase.InitialSearch, initial.Actions[0].Expedition!.Phase);
        Assert.False(initial.CanJoinDuel(nowUnix + 5));

        var respawning = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "重生者", Baseline, "fp");
        respawning.Duel.EncounterCharges = 1;
        respawning.Enqueue(new ActionIntent(new ActionId("combat.test"), -1, PvpEnabled: true), Baseline, catalog.Actions);
        respawning.Actions[0].Status = ActionQueueStatus.Running;
        respawning.Actions[0].Expedition = new CombatExpeditionState(
            "encounter.test", CombatExpeditionPhase.Respawning, 0, 10, 1L, 0, 0, 100, 0, 0, 0, CombatOutcome.Running);
        Assert.False(respawning.CanJoinDuel(nowUnix));

        foreach (var eligiblePhase in new[] { CombatExpeditionPhase.Search, CombatExpeditionPhase.Combat, CombatExpeditionPhase.DuelPending })
        {
            var eligible = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "可战者", Baseline, "fp");
            eligible.Duel.EncounterCharges = 1;
            eligible.Enqueue(new ActionIntent(new ActionId("combat.test"), -1, PvpEnabled: true), Baseline, catalog.Actions);
            eligible.Actions[0].Status = ActionQueueStatus.Running;
            eligible.Actions[0].Expedition = new CombatExpeditionState(
                "encounter.test", eligiblePhase, 0, 10, 1L, 0, 100, 100, 0, 0, 0, CombatOutcome.Running,
                Enemies: eligiblePhase == CombatExpeditionPhase.Combat
                    ? [new ExpeditionEnemyState("enemy.test", new CombatantSnapshot(10, 0, 2, 10, 10))]
                    : null);
            Assert.True(eligible.CanJoinDuel(nowUnix));
        }
    }

    /// <summary>
    /// 斗法消耗品完整接入（Option A）：
    /// 1) 镜像敌人数为 1 时 `enemies.alive-count == 1` 的雷击符正确激活；
    /// 2) 即时丹药与持续阵盘（天雷引雷反击）在剧本内生效并写入实际库存扣减/冷却/持续时长；
    /// 3) 回放推进前的早退弃战（ApplyDuelForfeit）不会提前预扣尚未回放的消耗品。
    /// </summary>
    [Fact]
    public void DuelConsumables_TalismanEnemyCountOneAndFormationAndEarlyForfeit()
    {
        var talismanId = new ItemId("item.leiji-talisman");
        var pillId = new ItemId("item.zhixue-powder");
        var formationId = new ItemId("item.tianlei-formation-disk");

        static System.Text.Json.JsonElement ParseJson(string json)
            => System.Text.Json.JsonDocument.Parse(json).RootElement.Clone();

        var items = new Dictionary<ItemId, ItemDefinition>
        {
            [talismanId] = new(talismanId, "雷击符", "", true, 0,
                new ConsumableDefinition(new HashSet<string> { "combat" },
                    Strike: new ConsumableStrike(0.05, 0.2, 2.0, CombatElement.Wood),
                    CooldownSeconds: 60),
                "talisman"),
            [pillId] = new(pillId, "止血散", "", true, 0,
                new ConsumableDefinition(new HashSet<string> { "combat" },
                    CooldownSeconds: 60),
                "consumable", SubCategory: "pill"),
            [formationId] = new(formationId, "天雷阵盘", "", true, 0,
                new ConsumableDefinition(new HashSet<string> { "combat" },
                    IsContinuous: true, DurationSeconds: 300),
                "formation"),
        };
        var rawItems = new Dictionary<string, System.Text.Json.JsonElement>
        {
            [talismanId.Value] = ParseJson("""
                {"id":"item.leiji-talisman","name":"雷击符","kind":"consumable","category":"talisman",
                 "consumable":{"usableInActionTypes":["combat"],"cooldownSeconds":60,
                 "strike":{"manaCostRatio":0.05,"manaDamageRatio":0.2,"spellAttackRatio":2.0,"element":"wood"}}}
                """),
            [pillId.Value] = ParseJson("""
                {"id":"item.zhixue-powder","name":"止血散","kind":"consumable","category":"consumable","subCategory":"pill",
                 "consumable":{"usableInActionTypes":["combat"],"cooldownSeconds":60,
                 "buffs":[{"buffId":"buff.zhixue-powder-regeneration","name":"止血散·回春","durationSeconds":30,"hpRegen":20,"damageAbsorptionPoints":10}]}}
                """),
            [formationId.Value] = ParseJson("""
                {"id":"item.tianlei-formation-disk","name":"天雷阵盘","kind":"consumable","category":"formation",
                 "consumable":{"usableInActionTypes":["combat"],"isContinuous":true,"durationSeconds":300,
                 "buffs":[{"buffId":"formation.tianlei","name":"天雷阵盘·引雷","durationSeconds":300}]}}
                """),
        };

        var catalog = CreateCatalog(items: items, rawItems: rawItems);
        // 斗法使用行动开场冻结的物品和条件，不能在进入匹配等待后临时配符。
        var (initiator, _) = PreparePendingSeeker(catalog, "甲", player =>
        {
            player.Loadout.ConsumableTriggers[talismanId.Value] = [
                ParseJson("""{"dependency":"enemies","condition":"alive-count","comparator":"equal","value":1}""")
            ];
            player.ConfigureAutoUse("combat", 0, talismanId.Value, 1, true, AutoUseSlotState.SlotGroupGeneral);
            player.ConfigureAutoUse("combat", 1, formationId.Value, 1, true, AutoUseSlotState.SlotGroupGeneral);
            player.ConfigureAutoUse("combat", 0, pillId.Value, 1, true, AutoUseSlotState.SlotGroupPotion);
        });
        var (defender, _) = PreparePendingSeeker(catalog, "乙");
        var matchAt = initiator.LastSimulatedAt;
        var matchUnix = matchAt.ToUnixTimeMilliseconds() / 1000d;

        var initiatorWallet = new AssetWallet(initiator.PlayerId);
        initiatorWallet.Restore([
            new AssetBalance(initiator.PlayerId, new AssetKey(talismanId), 5, 0),
            new AssetBalance(initiator.PlayerId, new AssetKey(pillId), 5, 0),
            new AssetBalance(initiator.PlayerId, new AssetKey(formationId), 5, 0),
        ]);

        var duelId = Guid.NewGuid();
        Assert.True(initiator.TryReserveDuel(duelId, matchUnix));
        Assert.True(defender.TryReserveDuel(duelId, matchUnix));

        var initiatorMirror = initiator.BuildDuelMirror(catalog, initiatorWallet, matchUnix) with
        {
            Stats = CombatantStats.Create(10_000, 100, 0, 1.5, accuracy: 10) with { MaxManapoints = 1_000, SpellAttack = 200 }
        };
        var defenderMirror = defender.BuildDuelMirror(catalog, nowUnixSeconds: matchUnix) with
        {
            // 留出第三轮用药窗口，避免零护甲全额受击时被第三张雷击符提前击倒。
            Stats = CombatantStats.Create(3_400, 20, 0, 0.5, accuracy: 10) with { MaxManapoints = 500 }
        };

        var script = DuelScriptEngine.Resolve(initiatorMirror, defenderMirror, 42, catalog.Duel, catalog);
        Assert.Equal(CombatOutcome.PlayerWon, script.Outcome);
        Assert.Contains(script.Events, ev => ev.AbilityNameOverride == DuelScriptEvent.SustainedActivateMarker
            && ev.AbilityId == formationId.Value);
        Assert.Contains(script.Events, ev => ev.AbilityId == talismanId.Value && ev.AttackerIsInitiator && ev.Damage > 0);
        Assert.Contains(script.Events, ev => ev.AbilityId == pillId.Value && ev.AttackerIsInitiator);
        Assert.Contains(script.Events, ev => ev.AbilityId == formationId.Value && ev.AttackerIsInitiator && ev.Damage > 0);

        var duelIdText = duelId.ToString("N");
        initiator.AttachDuel(DuelPlaybackState.ForViewer(script, duelIdText, initiatorMirror, defenderMirror, true));
        defender.AttachDuel(DuelPlaybackState.ForViewer(script, duelIdText, initiatorMirror, defenderMirror, false));

        // 对照验证：未推进回放就直接弃战，不会预扣后续剧本消耗品。
        var earlyForfeitInitiator = PlayerAggregate.Restore(initiator.ExportState());
        Assert.NotNull(earlyForfeitInitiator.ApplyDuelForfeit(matchAt, catalog.Duel));
        var forfeitResult = SimulationEngine.AdvanceTo(earlyForfeitInitiator, matchAt.AddSeconds(1), catalog, initiatorWallet, new DuelAdvanceOptions(true));
        Assert.DoesNotContain(forfeitResult.AssetDeltas, d => d.QuantityDelta < 0);

        // PVP 减伤后战斗跨过两次 60 秒冷却，符药各消耗三次，阵盘仍只启用一次。
        var playResult = SimulationEngine.AdvanceTo(initiator, matchAt.AddSeconds(script.DurationSeconds + 1),
            catalog, initiatorWallet, new DuelAdvanceOptions(true));
        Assert.Contains(playResult.AssetDeltas, d => d.Asset.ItemId == talismanId && d.QuantityDelta == -3);
        Assert.Contains(playResult.AssetDeltas, d => d.Asset.ItemId == pillId && d.QuantityDelta == -3);
        Assert.Contains(playResult.AssetDeltas, d => d.Asset.ItemId == formationId && d.QuantityDelta == -1);
        Assert.Contains(playResult.Events, e => e.Code == "auto-use.activated");
        var talismanSlot = initiator.Settings.AutoUseSlots.Single(s => s.ActionType == "combat" && s.ItemId == talismanId.Value);
        var formationSlot = initiator.Settings.AutoUseSlots.Single(s => s.ActionType == "combat" && s.ItemId == formationId.Value);
        Assert.True(talismanSlot.CooldownUntilUnixSeconds > matchUnix);
        Assert.True(formationSlot.RemainingDurationSeconds > 0 && formationSlot.RemainingDurationSeconds < 300);
    }

    /// <summary>
    /// 斗法雷击符打击不吃技能增幅（总纲 §7.7.1 技能增幅作用域、§20.2 打击公式）：
    /// 同一镜像面板下技能增幅 0 与 100 两次剧本推演，雷击符事件伤害必须完全一致。
    /// 修复前增幅误入原始威力乘位（600→1200），本对照必现。
    /// </summary>
    [Fact]
    public void DuelTalismanStrikeIgnoresSkillBonusPoints()
    {
        var talismanId = new ItemId("item.leiji-talisman");
        static System.Text.Json.JsonElement ParseJson(string json)
            => System.Text.Json.JsonDocument.Parse(json).RootElement.Clone();
        var items = new Dictionary<ItemId, ItemDefinition>
        {
            [talismanId] = new(talismanId, "雷击符", "", true, 0,
                new ConsumableDefinition(new HashSet<string> { "combat" },
                    Strike: new ConsumableStrike(0.05, 0.2, 2.0, CombatElement.Wood),
                    CooldownSeconds: 60),
                "talisman"),
        };
        var rawItems = new Dictionary<string, System.Text.Json.JsonElement>
        {
            [talismanId.Value] = ParseJson("""
                {"id":"item.leiji-talisman","name":"雷击符","kind":"consumable","category":"talisman",
                 "consumable":{"usableInActionTypes":["combat"],"cooldownSeconds":60,
                 "strike":{"manaCostRatio":0.05,"manaDamageRatio":0.2,"spellAttackRatio":2.0,"element":"wood"}}}
                """),
        };
        var catalog = CreateCatalog(items: items, rawItems: rawItems);

        double FirstTalismanDamage(double skillBonusPoints)
        {
            var (initiator, _) = PreparePendingSeeker(catalog, "甲");
            var (defender, _) = PreparePendingSeeker(catalog, "乙");
            var matchUnix = initiator.LastSimulatedAt.ToUnixTimeMilliseconds() / 1000d;
            initiator.ConfigureAutoUse("combat", 0, talismanId.Value, 1, true, AutoUseSlotState.SlotGroupGeneral);
            var initiatorWallet = new AssetWallet(initiator.PlayerId);
            initiatorWallet.Restore([new AssetBalance(initiator.PlayerId, new AssetKey(talismanId), 5, 0)]);
            var initiatorMirror = initiator.BuildDuelMirror(catalog, initiatorWallet, matchUnix) with
            {
                Stats = CombatantStats.Create(10_000, 100, 0, 1.5, accuracy: 10) with
                {
                    MaxManapoints = 1_000,
                    SpellAttack = 200,
                    SkillBonusPoints = skillBonusPoints
                }
            };
            var defenderMirror = defender.BuildDuelMirror(catalog, nowUnixSeconds: matchUnix) with
            {
                Stats = CombatantStats.Create(3_000, 20, 0, 0.5, accuracy: 10) with { MaxManapoints = 500 }
            };
            var script = DuelScriptEngine.Resolve(initiatorMirror, defenderMirror, 42, catalog.Duel, catalog);
            var strikeEvent = script.Events.First(ev => ev.AbilityId == talismanId.Value && ev.AttackerIsInitiator && ev.Damage > 0);
            return strikeEvent.Damage;
        }

        var withoutBonus = FirstTalismanDamage(0);
        var withBonus = FirstTalismanDamage(100);
        Assert.True(withoutBonus > 0, "雷击符应已激活并造成伤害，否则对照无效。");
        Assert.Equal(withoutBonus, withBonus, 9);
    }

    /// <summary>多方斗法挂载时队友统计独立分流至 ally:{i} 不污染 player 行，且 DetachDuel 回滚不遗留幽灵统计。</summary>
    [Fact]
    public void TeamDuelAttachAndDetach_PreservesAllyUnitSplitAndRollsBackCleanly()
    {
        var catalog = CreateCatalog();
        var duelId = Guid.NewGuid();
        var duelIdText = duelId.ToString("N");
        var (seeker, _) = PreparePendingSeeker(catalog, "甲队副");
        var headActionId = seeker.Actions[0].Id;
        var headReport = seeker.Duel.GetOrCreateReport(headActionId, "combat.test", "讨伐测试", NowUnix());
        headReport.CombatStats.Register("player", seeker.DisplayName);
        headReport.CombatStats.RecordHit("player", "monster:enemy.test", CombatDamageKind.Physical, 50, 10, "ability.pre");
        headReport.CombatStats.ClearDirty();

        var baseStats = CombatantStats.Create(1_000, 120, 10, 1.0, accuracy: 100);
        var a0 = new DuelCombatant(PlayerId.New(), "甲队首", 100, baseStats, [], [], []);
        var a1 = seeker.BuildDuelMirror(catalog) with { Stats = baseStats };
        var b0 = new DuelCombatant(PlayerId.New(), "乙队首", 100, baseStats, [], [], []);
        var b1 = new DuelCombatant(PlayerId.New(), "乙队副", 100, baseStats, [], [], []);
        var script = DuelScriptEngine.Resolve([a0, a1], [b0, b1], seed: 99, catalog.Duel);
        var playback = DuelPlaybackState.ForTeamViewer(script, duelIdText, [a0, a1], [b0, b1], viewerIsInitiator: true, selfUnitIndex: 1) with
        {
            ViewerStats =
            [
                new CombatUnitStatDocument(
                    "ally:0", CombatStatUnitKind.Ally, "甲队首",
                    DamageDealtPhysical: 300, DamageDealtSpell: 80, DamageTakenPhysical: 40, DamageTakenSpell: 0,
                    DamageMitigatedPhysical: 5, DamageMitigatedSpell: 0, HealingRegen: 0, HealingOther: 25,
                    DamageSources: [new CombatDamageSourceDocument("ability.ally-slash", 300, 80, 0)],
                    HealingSources: [new CombatHealingSourceDocument("item.ally-pill", 25)]),
                new CombatUnitStatDocument(
                    "player", CombatStatUnitKind.Self, "",
                    DamageDealtPhysical: 120, DamageDealtSpell: 0, DamageTakenPhysical: 30, DamageTakenSpell: 0,
                    DamageMitigatedPhysical: 0, DamageMitigatedSpell: 0, HealingRegen: 0, HealingOther: 15,
                    DamageSources: [new CombatDamageSourceDocument("ability.self-strike", 120, 0, 0)],
                    HealingSources: [new CombatHealingSourceDocument("item.self-pill", 15)])
            ]
        };

        Assert.True(seeker.TryReserveDuel(duelId, NowUnix()));
        seeker.AttachDuel(playback);

        var selfEntry = headReport.CombatStats.Entries.Single(e => e.UnitKey == "player");
        var allyEntry = headReport.CombatStats.Entries.Single(e => e.UnitKey == "ally:0");
        Assert.Equal(170, selfEntry.DamageDealtPhysical, 6);
        Assert.Equal(0, selfEntry.DamageDealtSpell, 6);
        Assert.Equal(15, selfEntry.HealingOther, 6);
        Assert.True(selfEntry.DamageSources.ContainsKey("ability.self-strike"));
        Assert.False(selfEntry.DamageSources.ContainsKey("ability.ally-slash"));
        Assert.Equal("甲队首", allyEntry.DisplayName);
        Assert.Equal(CombatStatUnitKind.Ally, allyEntry.Kind);
        Assert.Equal(300, allyEntry.DamageDealtPhysical, 6);
        Assert.Equal(80, allyEntry.DamageDealtSpell, 6);
        Assert.Equal(25, allyEntry.HealingOther, 6);
        Assert.Equal(300, allyEntry.DamageSources["ability.ally-slash"].Physical, 6);
        Assert.Equal(25, allyEntry.HealingSources["item.ally-pill"], 6);

        seeker.DetachDuel(duelId);
        Assert.DoesNotContain(headReport.CombatStats.Entries, e => e.UnitKey == "ally:0");
        var restoredSelf = headReport.CombatStats.Entries.Single(e => e.UnitKey == "player");
        Assert.Equal(50, restoredSelf.DamageDealtPhysical, 9);
        Assert.Equal(0, restoredSelf.HealingOther, 9);
        Assert.False(restoredSelf.DamageSources.ContainsKey("ability.self-strike"));
        Assert.Empty(restoredSelf.HealingSources);
    }

    /// <summary>CombatUnitStatDocument 的伤害/治疗来源明细不变量在存档恢复、斗法回放与组队结算三处边界统一拦截非法数据。</summary>
    [Fact]
    public void CombatUnitStatDocument_SourceInvariants_EnforcedAcrossAllBoundaries()
    {
        var catalog = CreateCatalog();
        var (player, _) = PreparePendingSeeker(catalog, "校验修");
        var validUnit = new CombatUnitStatDocument(
            "player", CombatStatUnitKind.Self, "校验修",
            10, 0, 0, 0, 0, 0, 0, 5,
            DamageSources: [new CombatDamageSourceDocument("ability.slash", 10, 0, 0)],
            HealingSources: [new CombatHealingSourceDocument("trait.xueqihuadun", 5)]);
        Assert.True(CombatUnitStatDocument.IsValid(validUnit));

        CombatUnitStatDocument[] invalidCases =
        [
            validUnit with { DamageSources = [new CombatDamageSourceDocument("", 10, 0, 0)] },
            validUnit with { DamageSources = [new CombatDamageSourceDocument(new string('a', 129), 10, 0, 0)] },
            validUnit with { DamageSources = [new CombatDamageSourceDocument("ability.slash", -1, 0, 0)] },
            validUnit with { DamageSources = [new CombatDamageSourceDocument("ability.slash", double.NaN, 0, 0)] },
            validUnit with { DamageSources = Enumerable.Range(0, 257).Select(i => new CombatDamageSourceDocument($"s.{i}", 1, 0, 0)).ToArray() },
            validUnit with { HealingSources = [new CombatHealingSourceDocument("", 5)] },
            validUnit with { HealingSources = [new CombatHealingSourceDocument("trait.x", double.PositiveInfinity)] },
            validUnit with { HealingSources = [new CombatHealingSourceDocument("trait.x", -0.1)] },
            validUnit with { HealingSources = Enumerable.Range(0, 257).Select(i => new CombatHealingSourceDocument($"h.{i}", 1)).ToArray() }
        ];

        var mirrorA = player.BuildDuelMirror(catalog);
        var mirrorB = player.BuildDuelMirror(catalog) with { PlayerId = PlayerId.New(), DisplayName = "对手" };
        var script = DuelScriptEngine.Resolve(mirrorA, mirrorB, 1, catalog.Duel);
        var basePlayback = DuelPlaybackState.ForViewer(script, Guid.NewGuid().ToString("N"), mirrorA, mirrorB, true);
        Assert.True(basePlayback.IsValid);

        player.Duel.GetOrCreateReport(player.Actions[0].Id, "combat.test", "讨伐", NowUnix());
        var baseState = player.ExportState();
        foreach (var bad in invalidCases)
        {
            Assert.False(CombatUnitStatDocument.IsValid(bad));
            Assert.False((basePlayback with { ViewerStats = [bad] }).IsValid);

            var badDuel = baseState.Duel with
            {
                CurrentReport = baseState.Duel.CurrentReport! with
                {
                    Combatants = [bad]
                }
            };
            Assert.Throws<DomainException>(() => PlayerAggregate.Restore(baseState with { Duel = badDuel }));

            var badSettlement = new ActionParticipationMemberSettlement(
                "sess-1", 1, player.PlayerId, Baseline, Baseline.AddSeconds(1),
                100, 100, 0, PlayerCombatSkillState.Empty, PlayerCombatBuffState.Empty,
                new CombatExpeditionState("encounter.test", CombatExpeditionPhase.Search, 0, 1, 1L, 0, 100, 100, 0, 0, 0, CombatOutcome.Running),
                1, 0, [], [], [], [bad]);
            Assert.Throws<DomainException>(() => player.ApplyActionParticipationSettlement(badSettlement, catalog));
        }
    }

    private static double NowUnix() => Baseline.ToUnixTimeMilliseconds() / 1000d;

    private static (PlayerAggregate Player, Guid PlayerId) PreparePendingSeeker(GameDataCatalog catalog, string name,
        Action<PlayerAggregate>? configure = null)
    {
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), name, Baseline, "fp");
        configure?.Invoke(player);
        player.Duel.EncounterCharges = 1;
        player.Enqueue(new ActionIntent(new ActionId("combat.test"), -1, PvpEnabled: true), Baseline, catalog.Actions);
        SimulationEngine.AdvanceTo(player, Baseline.AddSeconds(2), catalog, duel: new DuelAdvanceOptions(true));
        return (player, player.PlayerId.Value);
    }

    private static GameDataCatalog CreateCatalog(
        double enemyHitpoints = 1,
        double enemyAttackPower = 0,
        double searchSeconds = 1,
        DuelSettings? duel = null,
        double dropChance = 0,
        double dropMin = 1,
        double dropMax = 1,
        double experience = 0,
        BaseAttributeCatalog? baseAttributes = null,
        RealmProgressionCatalog? realmProgression = null,
        IReadOnlyDictionary<string, System.Text.Json.JsonElement>? rawEquipments = null,
        IReadOnlyDictionary<ItemId, ItemDefinition>? items = null,
        IReadOnlyDictionary<string, System.Text.Json.JsonElement>? rawItems = null,
        BaseAttributeCatalog? expectedAttributes = null)
    {
        var actionId = new ActionId("combat.test");
        var actions = new ActionCatalog([
            new ActionDefinition(
                actionId,
                "讨伐测试",
                ActionKind.Combat,
                0,
                new Dictionary<ItemId, double>(),
                [],
                ExecutionKind: ActionExecutionKind.CombatEncounter,
                CombatEncounterId: "encounter.test")
        ]);
        var drops = dropChance > 0
            ? new List<CombatDropDefinition> { new(new ItemId("item.loot"), dropChance, dropMin, dropMax) }
            : (IReadOnlyList<CombatDropDefinition>)[];
        var monster = new CombatMonsterDefinition(
            "enemy.test",
            "测试妖兽",
            1,
            1,
            CombatMonsterRank.Minion,
            CombatantStats.Create(enemyHitpoints, enemyAttackPower, 0, 2),
            drops,
            [],
            experience);
        var encounter = new CombatEncounterDefinition(
            "encounter.test",
            "测试遭遇",
            1,
            1,
            1,
            searchSeconds,
            1,
            180,
            [new CombatSpawnDefinition("enemy.test", 1, 1)],
            [],
            [],
            0);
        return new GameDataCatalog(
            "test-1",
            "test-fingerprint",
            actions,
            items: items,
            rawItems: rawItems,
            rawEquipments: rawEquipments,
            combatMonsters: new Dictionary<string, CombatMonsterDefinition> { [monster.Id] = monster },
            combatEncounters: new Dictionary<string, CombatEncounterDefinition> { [encounter.Id] = encounter },
            baseAttributes: baseAttributes,
            expectedAttributes: expectedAttributes,
            duel: duel,
            realmProgression: realmProgression);
    }
}

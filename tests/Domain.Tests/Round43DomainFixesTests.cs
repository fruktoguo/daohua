using Domain.Combat;
using Domain.Common;
using Domain.Economy;
using Domain.GameData;
using Domain.Player;
using Xunit;

namespace Domain.Tests;

/// <summary>
/// 第 43 轮领域层回归单测（<c>GA-FIX-20261213-35</c>、<c>GA-FIX-20261213-36</c>、<c>GA-FIX-20261213-40</c>）：
/// 1. <see cref="ActionReportBook.RecordActionStats"/> 跨 UTC+8 自然日单调保护，以及 <see cref="PlayerAggregate.Breakthrough"/>、<see cref="PlayerAggregate.GrantAbilityExperience"/> 在 <c>LastSimulatedAt</c> 滞后于昨日时按今日 <c>occurredAt</c> 记账且不清空今日 <c>DailyReport</c>；
/// 2. <see cref="PlayerLoadoutPresets.Apply"/> 在卸空或替换通用栏符箓时先保高归档至 <c>Combat.TalismanCooldowns</c>，阻断经空白过渡预设两步洗掉符箓冷却；
/// 3. <see cref="PlayerLoadoutPresets.ValidateForSave"/> 对互斥或不可选条目抛出 <see cref="LoadoutPresetValidationException"/>，携带 <c>PresetErrorCode</c> 与 <c>SkippedEntries</c>。
/// </summary>
public sealed class Round43DomainFixesTests
{
    /// <summary>
    /// <c>GA-FIX-20261213-35</c>：当角色处于组队/停队列导致 <c>LastSimulatedAt</c> 停留在前一日（UTC+8），而今日已写入 <c>DailyReport</c> 时，
    /// 迟到的昨日时间戳不得重置今日桶或倒拨 <c>EndedAtUnixSeconds</c>，且传入今日 <c>occurredAt</c> 的突破与功法研读准确落入今日 <c>LevelUps</c>。
    /// </summary>
    [Fact]
    public void DailyReport_MonotonicDayIndex_AndBreakthroughAndLearnWithOccurredAt_PreserveTodayLedger()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        // 2026-12-12 23:50:00 UTC+8 = 2026-12-12 15:50:00 UTC
        var yesterdayLate = new DateTimeOffset(2026, 12, 12, 15, 50, 0, TimeSpan.Zero);
        // 2026-12-13 00:05:00 UTC+8 = 2026-12-12 16:05:00 UTC
        var todayEarly = new DateTimeOffset(2026, 12, 12, 16, 5, 0, TimeSpan.Zero);
        var todayActionAt = todayEarly.AddMinutes(1);

        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "跨日账本修士", yesterdayLate, catalog.Fingerprint);
        player.SkipTutorial();

        var cultDef = catalog.Actions.All.First(a => a.Kind == ActionKind.Cultivation && (a.Level ?? 1) <= 1);
        var headAction = player.Enqueue(new ActionIntent(cultDef.Id, 1), yesterdayLate, catalog.Actions);
        ActionReportBook.EnsureActionReport(player, headAction.Id, cultDef.Id, cultDef.Name, todayEarly);

        // 先写入今日（2026-12-13 UTC+8）的组队/战斗统计：建立今日桶并累积斩妖与修为
        var todayEarlyUnix = todayEarly.ToUnixTimeMilliseconds() / 1000d;
        ActionReportBook.RecordActionStats(player, headAction.Id, todayEarlyUnix, new PlayerStatsDelta
        {
            NormalKills = 7,
            Experience = 500,
        });
        var expectedTodayIndex = (long)Math.Floor((todayEarlyUnix + 28800d) / 86400d);
        Assert.Equal(expectedTodayIndex, player.Duel.DailyReport.DayIndex);
        Assert.Equal(7d, player.Duel.DailyReport.NormalKills);

        // 注入一条迟到的昨日时间戳：不得清空今日桶，也不得把活跃行动账本 EndedAtUnixSeconds 倒拨回昨日
        var yesterdayUnix = yesterdayLate.ToUnixTimeMilliseconds() / 1000d;
        ActionReportBook.RecordActionStats(player, headAction.Id, yesterdayUnix, new PlayerStatsDelta
        {
            NormalKills = 99,
        });
        Assert.Equal(expectedTodayIndex, player.Duel.DailyReport.DayIndex);
        Assert.Equal(7d, player.Duel.DailyReport.NormalKills);
        Assert.Equal(todayEarlyUnix, player.Duel.ReportFor(headAction.Id)!.EndedAtUnixSeconds, 6);

        // 在 LastSimulatedAt 仍停在昨日的前提下，按今日 occurredAt 执行功法参悟与境界突破
        var spellId = new AbilityId(catalog.Abilities.Keys.First(id =>
            !string.Equals(JsonRead.Text(catalog.Abilities[id], "discipline"), "internal", StringComparison.Ordinal)));
        player.LearnAbility(spellId);
        player.GrantAbilityExperience(spellId, 10_000d, occurredAt: todayActionAt);

        var cap = catalog.RealmProgression!.UpgradeExpCapFor(player.Progression.RealmLevel);
        player.Progression.Experience = cap;
        player.Breakthrough(catalog.RealmProgression, catalog.Actions, occurredAt: todayActionAt);

        Assert.Equal(expectedTodayIndex, player.Duel.DailyReport.DayIndex);
        Assert.Equal(7d, player.Duel.DailyReport.NormalKills);
        Assert.Equal(500d, player.Duel.DailyReport.Experience);
        Assert.Contains(player.Duel.DailyReport.LevelUps, entry => entry.Kind == "ability" && entry.TargetId == spellId.Value);
        Assert.Contains(player.Duel.DailyReport.LevelUps, entry => entry.Kind == "realm" && entry.FromLevel == 1 && entry.ToLevel == 2);
        Assert.Equal(todayActionAt.ToUnixTimeMilliseconds() / 1000d, player.Duel.DailyReport.EndedAtUnixSeconds, 6);
    }

    /// <summary>
    /// <c>GA-FIX-20261213-36</c>：通用槽符箓带有未到期槽位冷却时，先应用不含该符箓的空白预设将其卸空，
    /// 再应用把该符箓装入主动术法槽或另一通用槽的战斗预设，原冷却必须经 <c>Combat.TalismanCooldowns</c> 保高延续，不得归零。
    /// </summary>
    [Fact]
    public void LoadoutPresetApply_TwoStepSwitchThroughBlankPreset_ArchivesAndRestoresTalismanCooldown()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var baseline = new DateTimeOffset(2026, 12, 13, 2, 0, 0, TimeSpan.Zero);
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "两步切符修士", baseline, catalog.Fingerprint);
        player.SkipTutorial();
        player.Progression.RealmLevel = 30;
        player.Progression.UnlockedTraits[CombatTraitRules.FufatianmingTraitId] =
            new TraitProgressState(CombatTraitRules.FufatianmingTraitId, 1, 0);
        player.Progression.SetTraits([CombatTraitRules.FufatianmingTraitId]);

        var talismanItem = catalog.Items.Values.First(item =>
            item.Category == ItemDefinition.CategoryConsumable
            && string.Equals(item.DisplaySubCategory, TechniqueCatalog.Talisman, StringComparison.Ordinal)
            && item.Consumable is { IsContinuous: false, Durable: false });
        var talismanId = talismanItem.Id.Value;

        var wallet = new AssetWallet(player.PlayerId);
        wallet.Credit(new AssetKey(talismanItem.Id), 5, "test");

        // 通用槽 0 号装入符箓并直接设置未到期槽位冷却（模拟旧快照仅槽位持有冷却）
        player.ConfigureAutoUse(AutoUseBar.Combat, 0, talismanId, 1, true, AutoUseSlotState.SlotGroupGeneral, gameData: catalog);
        var idx0 = player.Settings.AutoUseSlots.FindIndex(s =>
            s.ActionType == AutoUseBar.Combat && s.Group == AutoUseSlotState.SlotGroupGeneral && s.SlotIndex == 0);
        var expectedCooldown = baseline.ToUnixTimeSeconds() + 120d;
        player.Settings.AutoUseSlots[idx0] = player.Settings.AutoUseSlots[idx0] with { CooldownUntilUnixSeconds = expectedCooldown };
        player.Combat.TalismanCooldowns.Clear();

        // 第一步：切入空白生活预设（卸空通用槽 0 号）
        var blankResolved = PlayerLoadoutPresets.Resolve(player, PlayerLoadoutPresets.Empty, catalog, wallet.Get);
        PlayerLoadoutPresets.Apply(player, blankResolved, catalog);

        Assert.Equal(expectedCooldown, player.Combat.TalismanCooldowns[talismanId], 6);

        // 第二步 A：切入将符箓装入通用槽 1 号的预设，槽位 1 号必须继承冷却
        var generalSlot1Preset = new PlayerLoadoutPresetConfig(
            [],
            [],
            [],
            [new PlayerLoadoutPresetAutoUse(AutoUseBar.Combat, 1, AutoUseSlotState.SlotGroupGeneral, talismanId, 1, true)]);
        PlayerLoadoutPresets.Apply(player, PlayerLoadoutPresets.Resolve(player, generalSlot1Preset, catalog, wallet.Get), catalog);
        var slot1 = player.Settings.AutoUseSlots.Single(s =>
            s.ActionType == AutoUseBar.Combat && s.Group == AutoUseSlotState.SlotGroupGeneral && s.SlotIndex == 1);
        Assert.Equal(talismanId, slot1.ItemId);
        Assert.Equal(expectedCooldown, slot1.CooldownUntilUnixSeconds, 6);

        // 第二步 B：再经空白预设切入主动术法槽 1 号（符法·天命），TalismanCooldowns 同样完整保留
        PlayerLoadoutPresets.Apply(player, PlayerLoadoutPresets.Resolve(player, PlayerLoadoutPresets.Empty, catalog, wallet.Get), catalog);
        var abilitySlotPreset = new PlayerLoadoutPresetConfig(
            [],
            [null, talismanId],
            [CombatTraitRules.FufatianmingTraitId],
            []);
        PlayerLoadoutPresets.Apply(player, PlayerLoadoutPresets.Resolve(player, abilitySlotPreset, catalog, wallet.Get), catalog);
        Assert.Equal(talismanId, player.Loadout.AbilitySlots[1].AbilityId);
        Assert.Equal(expectedCooldown, player.Combat.TalismanCooldowns[talismanId], 6);
    }

    /// <summary>
    /// <c>GA-FIX-20261213-40</c>：保存含有未持有装备或互斥特质的配装预设时，
    /// <see cref="PlayerLoadoutPresets.ValidateForSave"/> 必须抛出 <see cref="LoadoutPresetValidationException"/>，
    /// 且携带 <c>LOADOUT_PRESET_INVALID_ITEMS</c> 错误码与被拒绝条目列表。
    /// </summary>
    [Fact]
    public void ValidateForSave_WithInvalidOrMutuallyExclusiveItems_ThrowsLoadoutPresetValidationException()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var baseline = new DateTimeOffset(2026, 12, 13, 3, 0, 0, TimeSpan.Zero);
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "配装校验修士", baseline, catalog.Fingerprint);
        player.SkipTutorial();
        player.Progression.RealmLevel = 40;

        // 取一对互斥特质并全部解锁，构造含互斥特质与未持有装备的非法预设
        var exclusivePair = CombatTraitRules.AllTraits.Keys
            .SelectMany(first => CombatTraitRules.AllTraits.Keys
                .Where(second => string.CompareOrdinal(first, second) < 0 && CombatTraitRules.AreMutuallyExclusive(first, second))
                .Select(second => (First: first, Second: second)))
            .First();
        player.Progression.UnlockedTraits[exclusivePair.First] = new TraitProgressState(exclusivePair.First, 1, 0);
        player.Progression.UnlockedTraits[exclusivePair.Second] = new TraitProgressState(exclusivePair.Second, 1, 0);

        var firstEquipId = catalog.RawEquipments.Keys.First();
        var equipSlot = JsonRead.Text(catalog.RawEquipments[firstEquipId], "slot")!;
        var wallet = new AssetWallet(player.PlayerId);

        var invalidConfig = new PlayerLoadoutPresetConfig(
            [new PlayerLoadoutPresetEquipment(equipSlot, firstEquipId, 0)],
            [],
            [exclusivePair.First, exclusivePair.Second],
            []);

        var ex = Assert.Throws<LoadoutPresetValidationException>(() =>
            PlayerLoadoutPresets.ValidateForSave(player, invalidConfig, catalog, wallet.Get));
        Assert.Equal("LOADOUT_PRESET_INVALID_ITEMS", ex.PresetErrorCode);
        Assert.NotNull(ex.SkippedEntries);
        Assert.Contains(firstEquipId, ex.SkippedEntries!);
        Assert.Contains(exclusivePair.Second, ex.SkippedEntries!);
    }
}

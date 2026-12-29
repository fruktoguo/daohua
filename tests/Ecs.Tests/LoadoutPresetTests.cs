using System.Text.Json;
using DaoHua.Ecs;
using Domain.Combat;
using Domain.Common;
using Domain.Economy;
using Domain.GameData;
using Domain.Persistence;
using Domain.Player;
using Server.Clean;
using Xunit;

namespace Ecs.Tests;

public sealed class LoadoutPresetTests
{
    private static readonly DateTimeOffset At = new(2026, 12, 1, 0, 0, 0, TimeSpan.Zero);
    private static readonly ActionId A = new("test.preset-a");
    private static readonly ActionId B = new("test.preset-b");

    [Fact]
    public void QiwuPairSurvivesReloadAndFallsBackOnlyWithinEachKind()
    {
        var data = GameDataCatalog.LoadEmbedded();
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "御空", At, data.Fingerprint);
        player.Progression.RealmLevel = 19;
        var leaf = new PlayerLoadoutPresetEquipment("qiwu", "equipment.qiwu-chengfengzhuye", 2);
        var pestle = new PlayerLoadoutPresetEquipment("qiwu", "equipment.qiwu-wenyuyaochu", 1);
        var config = PlayerLoadoutPresets.Capture(player, data) with { Equipment = [pestle, leaf] };
        player.Loadout.Presets.Add(new(Guid.NewGuid(), "同行", PlayerLoadoutPresets.ValidateForSave(player, config, data, _ => 1)));
        PlayerLoadoutPresets.Apply(player, PlayerLoadoutPresets.Resolve(player, config, data, _ => 1), data);
        player = PlayerAggregate.Restore(RoundTrip(player.ExportState()));
        Assert.Equal(config.Equipment, Assert.Single(player.Loadout.Presets).Config.Equipment);
        Assert.Equal(config.Equipment, PlayerLoadoutPresets.Capture(player, data).Equipment);
        Assert.Equal(1.4 + Math.Pow(1.05, 2), Domain.World.WorldTravelRules.SpeedMultiplier(player, data), 12);
        Assert.Equal(6 * 1.05, PlayerAttributeResolver.Resolve(player, data).ConsumableEffectPoints);

        var shuttle = new PlayerLoadoutPresetEquipment("qiwu", "equipment.qiwu-chiyufeisuo", 0);
        var clock = new PlayerLoadoutPresetEquipment("qiwu", "equipment.qiwu-dishuitonglou", 0);
        var next = config with { Equipment = [shuttle, clock] };
        foreach (var missing in new[] { shuttle, clock })
        {
            var resolved = PlayerLoadoutPresets.Resolve(player, next, data, key => key.ItemId.Value == missing.ItemId ? 0 : 1);
            Assert.Equal(missing.ItemId, Assert.Single(resolved.Skipped));
            Assert.Equal(missing == shuttle ? new[] { leaf, clock } : new[] { shuttle, pestle }, resolved.Config.Equipment);
        }
    }

    [Fact]
    public void PresetStatOrderPersistsAppliesAndFollowCurrentDoesNotOverwrite()
    {
        var data = GameDataCatalog.LoadEmbedded();
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "炼化", At, data.Fingerprint);
        player.Progression.RealmLevel = 43;
        var original = player.Loadout.EquipmentStatOrder;
        var custom = original.Reverse().ToArray();
        var imported = PlayerLoadoutPresets.Capture(player, data);
        Assert.Equal(original, imported.EquipmentStatOrder);
        var config = PlayerLoadoutPresets.ValidateForSave(player, imported with { EquipmentStatOrder = custom }, data, _ => 1);
        player.Loadout.Presets.Add(new(Guid.NewGuid(), "炼化预设", config));
        Assert.Equal(original, player.Loadout.EquipmentStatOrder); // 保存不换装。
        player = PlayerAggregate.Restore(RoundTrip(player.ExportState()));
        config = Assert.Single(player.Loadout.Presets).Config;
        Assert.Equal(custom, config.EquipmentStatOrder);
        PlayerLoadoutPresets.Apply(player, PlayerLoadoutPresets.Resolve(player, config, data, _ => 1), data);
        Assert.Equal(custom, player.Loadout.EquipmentStatOrder);
        var follow = config with { EquipmentStatOrder = null };
        PlayerLoadoutPresets.Apply(player, PlayerLoadoutPresets.Resolve(player, follow, data, _ => 1), data);
        Assert.Equal(custom, player.Loadout.EquipmentStatOrder);
        Assert.ThrowsAny<DomainException>(() => PlayerLoadoutPresets.ValidateForSave(player,
            config with { EquipmentStatOrder = Enumerable.Repeat(original[0], original.Length).ToArray() }, data, _ => 1));
    }

    [Fact]
    public void LostWeaponOnlyKeepsItsSlotAndWeaponConflictDoesNotAffectArmor()
    {
        var (player, catalog, wallet) = Create();
        var config = new PlayerLoadoutPresetConfig([new("weapon", "equipment.missing", 0), new("off-hand", "equipment.side", 0), new("armor", "equipment.coat", 0)], [], [], []);
        player.ReplaceCombatSlots([], [new("equipment.blade", 0)]);
        var single = PlayerLoadoutPresets.Resolve(player, config, catalog, wallet.Get);
        PlayerLoadoutPresets.Apply(player, single);
        Assert.Equal(new[] { "equipment.blade", "equipment.coat", "equipment.side" }, player.Loadout.Equipment.Select(e => e.ItemId).Order());
        Assert.Equal(new[] { "equipment.missing" }, single.Skipped);

        var missingTwoHand = config with { Equipment = [new("two-hand", "equipment.missing-two-hand", 0)] };
        PlayerLoadoutPresets.Apply(player, PlayerLoadoutPresets.Resolve(player, missingTwoHand, catalog, wallet.Get));
        Assert.Equal("equipment.blade", Assert.Single(player.Loadout.Equipment).ItemId);

        player.ReplaceCombatSlots([], [new("equipment.greatsword", 0)]);
        var twoHands = PlayerLoadoutPresets.Resolve(player, config, catalog, wallet.Get);
        PlayerLoadoutPresets.Apply(player, twoHands);
        Assert.Equal(new[] { "equipment.coat", "equipment.greatsword" }, player.Loadout.Equipment.Select(e => e.ItemId).Order());
        PlayerLoadoutPresets.Apply(player, PlayerLoadoutPresets.Resolve(player, config with { Equipment = [] }, catalog, wallet.Get));
        Assert.Empty(player.Loadout.Equipment);
    }

    [Fact]
    public void LegacyWaveCapturesSkillIdentityBeforeManualEditThenSurvivesPresetAndReload()
    {
        var (player, catalog, _) = Create();
        const string original = "ability.original";
        const string manual = "ability.manual";
        const string selected = "ability.preset";
        player.ReplaceCombatSlots([new(original, 3)], [],
            new Dictionary<string, JsonElement[]> { [original] = [] });
        var action = player.Enqueue(new(A), At, catalog.Actions);
        action.Expedition = new("test.wave", CombatExpeditionPhase.Combat, 0, 10, 1, 2, 100, 50, 4, 0, 0, CombatOutcome.Running,
            Enemies: [new("enemy.test", new(100, 50, 8, 0, 0))])
        {
            PlayerState = new(100, 50, 4, 0, 0, PendingSkillIndex: 0, SkillCooldownUntil: [9])
        };

        player.ReplaceCombatSlots([new(manual, 1)], []);
        PlayerLoadoutPresets.Apply(player, new(new([], [selected], [], []), []));

        var restored = PlayerAggregate.Restore(RoundTrip(player.ExportState()));
        Assert.Equal(selected, Assert.Single(restored.Loadout.AbilitySlots).AbilityId);
        var wave = Assert.Single(restored.Actions).Expedition!;
        var frozen = Assert.Single(wave.PlayerWaveAbilities!);
        Assert.Equal(new PlayerAbilitySlot(original, 3), frozen.Slot);
        Assert.Empty(frozen.Triggers!);
        Assert.Equal(0, wave.PlayerState!.PendingSkillIndex);
        Assert.Equal(9d, Assert.Single(wave.PlayerState.SkillCooldownUntil!));
    }

    [Fact]
    public async Task FrozenPresetStatOrderIsAppliedAtActionHandoffAfterReload()
    {
        var (player, catalog, wallet) = Create();
        player.Progression.RealmLevel = 43;
        var normal = player.Loadout.EquipmentStatOrder;
        var custom = normal.Reverse().ToArray();
        var config = PlayerLoadoutPresets.Empty with { EquipmentStatOrder = custom };
        var preset = new PlayerLoadoutPreset(Guid.NewGuid(), "炼化开场", config);
        player.Loadout.Presets.Add(preset);
        player.Enqueue(new(A, LoadoutPreset: PlayerLoadoutPresets.Find(player.Loadout, preset.Id)), At, catalog.Actions);
        player.Loadout.Presets[0] = preset with { Config = config with { EquipmentStatOrder = normal } };
        var seed = RoundTrip(player.ExportState());
        foreach (var mode in new[] { "aggregate", "normal", "bulk" })
        {
            var state = await Advance(seed, catalog, wallet, At.AddSeconds(1), mode);
            Assert.Equal(custom, state.Loadout.EquipmentStatOrder);
        }
    }

    [Fact]
    public async Task FrozenQueueVersionAndHandoffSurviveReloadAndAgreeAcrossThreePaths()
    {
        var (player, catalog, wallet) = Create();
        player.SetLoopEnabled(true);
        var config = new PlayerLoadoutPresetConfig([new("weapon", "equipment.blade", 0)], [], [], []);
        var preset = new PlayerLoadoutPreset(Guid.NewGuid(), "采集", config);
        player.Loadout.Presets.Add(preset);
        var first = player.Enqueue(new(A, LoadoutPreset: PlayerLoadoutPresets.Find(player.Loadout, preset.Id)), At, catalog.Actions);
        player.Enqueue(new(B), At, catalog.Actions);
        player.Loadout.Presets[0] = preset with { Config = config with { Equipment = [] } };
        player.SetQueuePaused(true);
        var seed = RoundTrip(player.ExportState());
        foreach (var mode in new[] { "aggregate", "normal", "bulk" })
        {
            var state = await Advance(seed, catalog, wallet, At.AddSeconds(1), mode);
            Assert.Empty(state.Loadout.Equipment);
            Assert.Null(state.Settings.AppliedPresetActionId);
            var resumed = PlayerAggregate.Restore(state);
            resumed.SetQueuePaused(false);
            state = await Advance(resumed.ExportState(), catalog, wallet, At.AddSeconds(2), mode);
            Assert.Equal("equipment.blade", Assert.Single(state.Loadout.Equipment).ItemId);
            Assert.Equal(first.Id, state.Settings.AppliedPresetActionId);
            resumed = PlayerAggregate.Restore(RoundTrip(state));
            resumed.ReplaceCombatSlots([], []);
            state = await Advance(resumed.ExportState(), catalog, wallet, At.AddSeconds(3), mode);
            Assert.Empty(state.Loadout.Equipment); // 同一行动续跑不重套。
            state = await Advance(state, catalog, wallet, At.AddSeconds(6), mode);
            Assert.Null(state.Settings.AppliedPresetActionId); // B 确实接手，且本身未选配装。
            Assert.Empty(state.Loadout.Equipment);
            state = await Advance(RoundTrip(state), catalog, wallet, At.AddSeconds(8), mode);
            Assert.Equal("equipment.blade", Assert.Single(state.Loadout.Equipment).ItemId);
            Assert.Equal(first.Id, state.Settings.AppliedPresetActionId);
        }
    }

    [Fact]
    public void RetriedCreationAfterReloadDoesNotCreateOrOverwriteAnotherPreset()
    {
        var (player, catalog, wallet) = Create();
        var createId = Guid.NewGuid();
        var command = JsonSerializer.SerializeToElement(new { createId, name = "采集" });
        LoadoutPresetCommand.Save(command, player, wallet, catalog);

        player = PlayerAggregate.Restore(RoundTrip(player.ExportState()));
        player.ReplaceCombatSlots([], [new("equipment.blade", 0)]);
        LoadoutPresetCommand.Save(command, player, wallet, catalog);

        var preset = Assert.Single(player.Loadout.Presets);
        Assert.Equal(createId, preset.Id);
        Assert.Empty(preset.Config.Equipment);
    }

    [Fact]
    public void AutoUseRetainsOnlyExistingSameItemDurationAndKeepsCooldownOnReplacement()
    {
        var old = new[] { new AutoUseSlotState("combat", 0, "item.old", 1, true, 80, 111, "general") };
        Assert.Equal(80, Assert.Single(PlayerLoadoutPresets.MergeAutoUse(old, [new("combat", 0, "general", "item.old", 1, true)])).RemainingDurationSeconds);
        var swapped = Assert.Single(PlayerLoadoutPresets.MergeAutoUse(old, [new("combat", 0, "general", "item.new", 1, true)]));
        Assert.Equal(0, swapped.RemainingDurationSeconds);
        Assert.Equal(111, swapped.CooldownUntilUnixSeconds);
    }

    [Fact]
    public void CreateWithImportCurrentToggleCapturesOrCreatesEmpty()
    {
        var (player, catalog, wallet) = Create();
        player.ReplaceCombatSlots([], [new("equipment.blade", 0), new("equipment.coat", 0)]);

        var importedId = Guid.NewGuid();
        LoadoutPresetCommand.Save(JsonSerializer.SerializeToElement(new { createId = importedId, name = "带入当前", importCurrent = true }), player, wallet, catalog);
        var imported = player.Loadout.Presets.Single(p => p.Id == importedId);
        Assert.Equal(new[] { "equipment.blade", "equipment.coat" }, imported.Config.Equipment.Select(e => e.ItemId).Order());

        var blankId = Guid.NewGuid();
        LoadoutPresetCommand.Save(JsonSerializer.SerializeToElement(new { createId = blankId, name = "空白配装", importCurrent = false }), player, wallet, catalog);
        var blank = player.Loadout.Presets.Single(p => p.Id == blankId);
        Assert.Empty(blank.Config.Equipment);
        Assert.Empty(blank.Config.AbilitySlots);
        Assert.Empty(blank.Config.TraitIds);
        Assert.Empty(blank.Config.AutoUseSlots);
    }

    [Fact]
    public void ApplyCommandOverwritesCurrentLoadoutAndReportsSkipped()
    {
        var (player, catalog, wallet) = Create();
        player.ReplaceCombatSlots([], [new("equipment.blade", 0), new("equipment.side", 0)]);
        var presetId = Guid.NewGuid();
        player.Loadout.Presets.Add(new(presetId, "切装测试",
            new([new("weapon", "equipment.missing", 0), new("armor", "equipment.coat", 0)], [], [], [])));

        var skipped = LoadoutPresetCommand.Apply(JsonSerializer.SerializeToElement(new { id = presetId }), player, wallet, catalog);
        var versionAfterFirstApply = player.StateVersion;

        Assert.Equal(new[] { "equipment.missing" }, skipped);
        // 缺失的主手保留原穿戴，未在预设中的副手被卸下，合法衣服成功换上。
        Assert.Equal(new[] { "equipment.blade", "equipment.coat" }, player.Loadout.Equipment.Select(e => e.ItemId).Order());
        Assert.True(versionAfterFirstApply > 1);

        var missingError = Assert.Throws<DomainException>(() =>
            LoadoutPresetCommand.Apply(JsonSerializer.SerializeToElement(new { id = Guid.NewGuid() }), player, wallet, catalog));
        Assert.Equal(DomainErrorCode.NotFound, missingError.Code);
    }

    [Fact]
    public void DeleteCommandRemovesPresetPreservesQueuedSnapshotAndRejectsMissing()
    {
        var (player, catalog, wallet) = Create();
        var keepId = Guid.NewGuid();
        var dropId = Guid.NewGuid();
        var dropConfig = new PlayerLoadoutPresetConfig([new("weapon", "equipment.blade", 0)], [], [], []);
        player.Loadout.Presets.Add(new(keepId, "保留", PlayerLoadoutPresets.Empty));
        player.Loadout.Presets.Add(new(dropId, "待删", dropConfig));
        var queued = player.Enqueue(new(A, LoadoutPreset: PlayerLoadoutPresets.Find(player.Loadout, dropId)), At, catalog.Actions);

        LoadoutPresetCommand.Delete(JsonSerializer.SerializeToElement(new { id = dropId }), player);

        Assert.Equal(keepId, Assert.Single(player.Loadout.Presets).Id);
        // 已入队行动持有冻结快照，删除配装不影响已排队意图。
        Assert.Equal("equipment.blade", Assert.Single(queued.Intent.LoadoutPreset!.Equipment).ItemId);

        var missing = Assert.Throws<DomainException>(() =>
            LoadoutPresetCommand.Delete(JsonSerializer.SerializeToElement(new { id = dropId }), player));
        Assert.Equal(DomainErrorCode.NotFound, missing.Code);
    }

    [Fact]
    public void ImportDoesNotCopyTriggersAndApplyOnlyOverwritesCustomizedTriggers()
    {
        var (player, catalog, wallet) = CreateWithTriggers();
        var ruleInitial = Trigger("self", "current-hp-percentage", "less-than-equal", 60);
        var ruleLater = Trigger("self", "current-hp-percentage", "less-than-equal", 35);
        var rulePreset = Trigger("self", "current-mana-percentage", "greater-than-equal", 40);

        player.LearnAbility(new AbilityId("ability.spell-a"));
        player.LearnAbility(new AbilityId("ability.spell-b"));
        player.ReplaceCombatSlots(
            [new(null, 1), new("ability.spell-a", 1), new("ability.spell-b", 1)],
            [],
            new Dictionary<string, JsonElement[]>
            {
                ["ability.spell-a"] = [ruleInitial],
                ["ability.spell-b"] = [ruleInitial],
            },
            new Dictionary<string, JsonElement[]>
            {
                ["item.pill-heal"] = [ruleInitial],
            });
        player.ConfigureAutoUse(AutoUseBar.Combat, 0, "item.pill-heal", 1, true, AutoUseSlotState.SlotGroupPotion, 1, ConsumableUniqueEffect.None, catalog);

        // 1. Capture 与导入当前装配保存预设：完整保留当前已配置的自定义战斗触发条件。
        var captured = PlayerLoadoutPresets.Capture(player, catalog, wallet.Get);
        Assert.NotNull(captured.AbilityTriggers);
        Assert.NotNull(captured.ConsumableTriggers);
        Assert.Equal(60, captured.AbilityTriggers!["ability.spell-a"][0].GetProperty("value").GetDouble());
        Assert.Equal(60, captured.ConsumableTriggers!["item.pill-heal"][0].GetProperty("value").GetDouble());

        var presetId = Guid.NewGuid();
        LoadoutPresetCommand.Save(JsonSerializer.SerializeToElement(new { createId = presetId, name = "跟随当前", importCurrent = true }), player, wallet, catalog);
        var created = player.Loadout.Presets.Single(p => p.Id == presetId);
        Assert.NotNull(created.Config.AbilityTriggers);
        Assert.NotNull(created.Config.ConsumableTriggers);
        Assert.Equal(60, created.Config.AbilityTriggers!["ability.spell-a"][0].GetProperty("value").GetDouble());
        Assert.Equal(60, created.Config.ConsumableTriggers!["item.pill-heal"][0].GetProperty("value").GetDouble());

        // 2. 应用显式留空条件映射的预设时：「不修改」条目保留玩家最新条件，不被改回。
        var followCurrentConfig = created.Config with { AbilityTriggers = null, ConsumableTriggers = null };
        LoadoutPresetCommand.Save(JsonSerializer.SerializeToElement(new { id = presetId, name = "跟随当前", config = followCurrentConfig }, Protocol.ProtocolJson.Options), player, wallet, catalog);
        player.Loadout.AbilityTriggers["ability.spell-a"] = [ruleLater];
        player.Loadout.AbilityTriggers["ability.spell-b"] = [ruleLater];
        player.Loadout.ConsumableTriggers["item.pill-heal"] = [ruleLater];
        var versionBeforeNoTriggerApply = player.StateVersion;
        LoadoutPresetCommand.Apply(JsonSerializer.SerializeToElement(new { id = presetId }), player, wallet, catalog);
        Assert.Equal(35, player.Loadout.AbilityTriggers["ability.spell-a"][0].GetProperty("value").GetDouble());
        Assert.Equal(35, player.Loadout.AbilityTriggers["ability.spell-b"][0].GetProperty("value").GetDouble());
        Assert.Equal(35, player.Loadout.ConsumableTriggers["item.pill-heal"][0].GetProperty("value").GetDouble());
        Assert.Equal(versionBeforeNoTriggerApply + 1, player.StateVersion);

        // 3. 在配装里单独修改 spell-a 为自定义条件、pill-heal 为显式无条件，spell-b 保持不修改。
        var customizedConfig = created.Config with
        {
            AbilityTriggers = new Dictionary<string, JsonElement[]> { ["ability.spell-a"] = [rulePreset] },
            ConsumableTriggers = new Dictionary<string, JsonElement[]> { ["item.pill-heal"] = [] },
        };
        LoadoutPresetCommand.Save(JsonSerializer.SerializeToElement(new { id = presetId, name = "部分覆盖", config = customizedConfig }, Protocol.ProtocolJson.Options), player, wallet, catalog);
        var versionBeforeApply = player.StateVersion;
        LoadoutPresetCommand.Apply(JsonSerializer.SerializeToElement(new { id = presetId }), player, wallet, catalog);
        Assert.Equal(versionBeforeApply + 1, player.StateVersion);

        Assert.Equal("current-mana-percentage", player.Loadout.AbilityTriggers["ability.spell-a"][0].GetProperty("condition").GetString());
        Assert.Equal(40, player.Loadout.AbilityTriggers["ability.spell-a"][0].GetProperty("value").GetDouble());
        // spell-b 未单独修改，保持玩家当前条件 35 不变。
        Assert.Equal(35, player.Loadout.AbilityTriggers["ability.spell-b"][0].GetProperty("value").GetDouble());
        // pill-heal 显式设为无条件，被覆盖为空数组。
        Assert.Empty(player.Loadout.ConsumableTriggers["item.pill-heal"]);
    }

    /// <summary>消耗品换槽与配装预设切换均须继承同名/同互斥组未到期冷却，且符箓转入主动术法槽时冷却同步写回 TalismanCooldowns。</summary>
    [Fact]
    public void AutoUseSlotMove_And_PresetApply_PreserveActiveCooldowns()
    {
        var (player, catalog, wallet) = CreateWithTriggers();
        var talismanDef = new ItemDefinition(
            new ItemId("item.talisman-bolt"),
            "雷击符",
            "测试符箓",
            IsTradable: true,
            SellPrice: 0,
            Consumable: new ConsumableDefinition(
                new HashSet<string>(StringComparer.Ordinal) { AutoUseBar.Combat },
                IsContinuous: false,
                CooldownSeconds: 30,
                Durable: false),
            Category: ItemDefinition.CategoryConsumable,
            SubCategory: TechniqueCatalog.Talisman);
        var items = new Dictionary<ItemId, ItemDefinition>(catalog.Items)
        {
            [talismanDef.Id] = talismanDef,
        };
        var fullCatalog = new GameDataCatalog("test", "test", catalog.Actions, items: items, abilities: catalog.Abilities);
        wallet.Credit(new(talismanDef.Id), 5, "测试");

        // 1. 战斗药品 0 号槽装入疗伤丹并挂上冷却，随后换到 1 号槽：冷却不得被清零。
        player.ConfigureAutoUse(AutoUseBar.Combat, 0, "item.pill-heal", 1, true, "potion", gameData: fullCatalog);
        var combatIdx0 = player.Settings.AutoUseSlots.FindIndex(s => s.ActionType == AutoUseBar.Combat && s.SlotIndex == 0);
        player.Settings.AutoUseSlots[combatIdx0] = player.Settings.AutoUseSlots[combatIdx0] with { CooldownUntilUnixSeconds = 1800 };
        player.ConfigureAutoUse(AutoUseBar.Combat, 1, "item.pill-heal", 1, true, "potion", gameData: fullCatalog);
        var combatIdx1 = player.Settings.AutoUseSlots.FindIndex(s => s.ActionType == AutoUseBar.Combat && s.SlotIndex == 1);
        Assert.Null(player.Settings.AutoUseSlots[combatIdx0].ItemId);
        Assert.Equal(1800, player.Settings.AutoUseSlots[combatIdx1].CooldownUntilUnixSeconds);

        // 2. 配装预设把疗伤丹切回 0 号槽，且把原通用栏带冷却的雷击符装入主动术法 1 号槽：两边冷却均完整保留。
        player.Progression.RealmLevel = 30;
        player.Progression.UnlockedTraits[Domain.Combat.CombatTraitRules.FufatianmingTraitId] =
            new(Domain.Combat.CombatTraitRules.FufatianmingTraitId, 1, 0);
        player.Progression.SetTraits([Domain.Combat.CombatTraitRules.FufatianmingTraitId]);
        player.ConfigureAutoUse(AutoUseBar.Combat, 0, "item.talisman-bolt", 1, true, "general", gameData: fullCatalog);
        var combatGeneralIdx0 = player.Settings.AutoUseSlots.FindIndex(s => s.ActionType == AutoUseBar.Combat && s.Group == "general" && s.SlotIndex == 0);
        player.Settings.AutoUseSlots[combatGeneralIdx0] = player.Settings.AutoUseSlots[combatGeneralIdx0] with { CooldownUntilUnixSeconds = 2400 };

        var presetConfig = new PlayerLoadoutPresetConfig(
            [],
            [null, "item.talisman-bolt"],
            [Domain.Combat.CombatTraitRules.FufatianmingTraitId],
            [new(AutoUseBar.Combat, 0, "potion", "item.pill-heal", 1, true)]);
        var presetId = Guid.NewGuid();
        LoadoutPresetCommand.Save(JsonSerializer.SerializeToElement(new { createId = presetId, name = "符丹预设", config = presetConfig }, Protocol.ProtocolJson.Options), player, wallet, fullCatalog);
        LoadoutPresetCommand.Apply(JsonSerializer.SerializeToElement(new { id = presetId }), player, wallet, fullCatalog);

        var appliedPotion0 = player.Settings.AutoUseSlots.Single(s => s.ActionType == AutoUseBar.Combat && s.Group == "potion" && s.SlotIndex == 0);
        var appliedGeneral0 = player.Settings.AutoUseSlots.Single(s => s.ActionType == AutoUseBar.Combat && s.Group == "general" && s.SlotIndex == 0);
        Assert.Equal("item.pill-heal", appliedPotion0.ItemId);
        Assert.Equal(1800, appliedPotion0.CooldownUntilUnixSeconds);
        Assert.Null(appliedGeneral0.ItemId);
        Assert.Equal(2400, player.Combat.TalismanCooldowns["item.talisman-bolt"]);
    }

    private static JsonElement Trigger(string dependency, string condition, string comparator, double value)
        => JsonSerializer.SerializeToElement(new { dependency, condition, comparator, value });

    private static (PlayerAggregate, GameDataCatalog, AssetWallet) CreateWithTriggers()
    {
        var actions = new ActionCatalog([new(A, "甲", ActionKind.Exploration, 4, new Dictionary<ItemId, double>(), []),
            new(B, "乙", ActionKind.Exploration, 2, new Dictionary<ItemId, double>(), [])]);
        var abilities = new Dictionary<string, JsonElement>(StringComparer.Ordinal)
        {
            ["ability.spell-a"] = JsonSerializer.SerializeToElement(new { id = "ability.spell-a", name = "剑诀甲", discipline = "spell", category = "physical", damageRatio = 1.0, cooldownMilliseconds = 3000 }),
            ["ability.spell-b"] = JsonSerializer.SerializeToElement(new { id = "ability.spell-b", name = "剑诀乙", discipline = "spell", category = "physical", damageRatio = 1.0, cooldownMilliseconds = 3000 }),
        };
        var pillDef = new ItemDefinition(
            new ItemId("item.pill-heal"),
            "疗伤丹",
            "测试丹药",
            IsTradable: true,
            SellPrice: 0,
            Consumable: new ConsumableDefinition(
                new HashSet<string>(StringComparer.Ordinal) { AutoUseBar.Combat },
                IsContinuous: false,
                CooldownSeconds: 60),
            Category: ItemDefinition.CategoryConsumable,
            SubCategory: ConsumableDefinition.CategoryPill);
        var data = new GameDataCatalog(
            "test",
            "test",
            actions,
            items: new Dictionary<ItemId, ItemDefinition> { [pillDef.Id] = pillDef },
            abilities: abilities);
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "配装", At, data.Fingerprint);
        var wallet = new AssetWallet(player.PlayerId);
        wallet.Credit(new(pillDef.Id), 5, "测试");
        return (player, data, wallet);
    }

    private static (PlayerAggregate, GameDataCatalog, AssetWallet) Create()
    {
        var actions = new ActionCatalog([new(A, "甲", ActionKind.Exploration, 4, new Dictionary<ItemId, double>(), []),
            new(B, "乙", ActionKind.Exploration, 2, new Dictionary<ItemId, double>(), [])]);
        var items = new[] { ("equipment.blade", "weapon"), ("equipment.missing", "weapon"), ("equipment.greatsword", "two-hand"),
            ("equipment.side", "off-hand"), ("equipment.coat", "armor") };
        var data = new GameDataCatalog("test", "test", actions, rawEquipments: items.ToDictionary(item => item.Item1,
            item => JsonSerializer.SerializeToElement(new { id = item.Item1, slot = item.Item2 })));
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "配装", At, data.Fingerprint);
        var wallet = new AssetWallet(player.PlayerId);
        foreach (var (id, _) in items.Where(item => item.Item1 != "equipment.missing")) wallet.Credit(new(new ItemId(id)), 1, "测试");
        return (player, data, wallet);
    }

    private static async Task<PlayerAggregateState> Advance(PlayerAggregateState state, GameDataCatalog data, AssetWallet wallet, DateTimeOffset until, string mode)
    {
        if (mode == "aggregate")
        {
            var player = PlayerAggregate.Restore(state);
            SimulationEngine.AdvanceTo(player, until, data, wallet);
            return player.ExportState();
        }
        using var runtime = new EcsGameRuntime(data, state.LastSimulatedAt);
        var id = runtime.CreatePlayer(state, wallet.Balances);
        if (mode == "bulk") await runtime.RunPlayerOnceAsync(id, until);
        else await runtime.RunOnceAsync(until);
        return runtime.ExportSnapshot(id).State;
    }

    private static PlayerAggregateState RoundTrip(PlayerAggregateState state)
    {
        var sections = SectionCodec.EncodeAggregateFull(state, state.LastSimulatedAt).ToDictionary(w => w.SectionKind,
            w => new StoredSection(w.PlayerId, w.SectionKind, w.StateVersion, w.SchemaVersion, w.Codec, w.Payload.ToArray(), w.RawBytes, w.Checksum, w.UpdatedAt));
        return SectionCodec.DecodeAggregate(new(new(state.PlayerId.Value, state.AccountId.Value, state.DisplayName, state.CreatedAt),
            new(state.PlayerId.Value, state.StateVersion, SectionCodec.CurrentSchemaVersion, state.LastSimulatedAt,
                state.GameDataFingerprint, SectionCodec.ComputeHeadChecksum(sections.Values), state.LastSimulatedAt), sections, []));
    }
}

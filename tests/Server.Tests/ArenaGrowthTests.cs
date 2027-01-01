using System.Text.Json;
using Domain.Combat;
using Domain.Common;
using Domain.GameData;
using Domain.Persistence;
using Domain.Player;
using Server.Clean;
using Xunit;

namespace Server.Tests;

public sealed class ArenaGrowthTests
{
    [Fact]
    public void 化神镜像按当前境界携带元神且元神只用自身功法不用补给()
    {
        var original = BaseState();
        var owner = original with { Progression = original.Progression with { RealmLevel = 67 } };
        var body = PlayerAggregate.Restore(owner);
        var unit = YuanshenRules.Project(owner);
        YuanshenRules.Save(body, unit with { Loadout = unit.Loadout with { AbilitySlots = [new(null, 1), new(Skill, 1)] } });
        var state = body.ExportState();
        var mirror = ArenaBattles.Freeze(state, "", [], Data);
        Assert.Empty(mirror.Unit.Skills);
        Assert.Equal(3, Assert.Single(mirror.Yuanshen!.Skills).Level);
        Assert.Throws<ArenaError>(() => ArenaBattles.Freeze(state with { LearnedAbilities = [] }, "", [], Data));
        Assert.Empty(mirror.Yuanshen.ConsumableSlots!);
        Assert.Equal(mirror.Unit.Stats.MaxHitpoints / 2, mirror.Fighter.YuanshenHp);
        Assert.Equal(mirror.Unit.Stats.MaxManapoints / 2, mirror.Fighter.YuanshenMp);
        Assert.Null(ArenaBattles.Freeze(original, "", [], Data).Yuanshen);
    }

    private static readonly GameDataCatalog Data = GameDataCatalog.LoadEmbedded();
    private const string Skill = "ability.heavy-slash";
    private const string Potion = "item.zhixue-powder";
    private const string Trait = CombatTraitRules.DuelKingTraitId;

    private static PlayerAggregateState BaseState()
    {
        var state = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "参赛者", DateTimeOffset.UnixEpoch,
            Data.Fingerprint).ExportState();
        return state with
        {
            Progression = new(40, 0, 0, CombatExperience: 123, UnlockedTraits: [new(Trait, 2, 0)]),
            LearnedAbilities = [new(Skill)],
            Loadout = new(new(12345), [], [], new Dictionary<string, double> { [Skill] = 800 })
        };
    }

    [Fact]
    public void Freeze_UsesCurrentGrowthAndTacticsWithoutWritingBack()
    {
        var start = BaseState();
        var rule = JsonSerializer.SerializeToElement(new { dependency = "self", condition = "current-hp", comparator = "less-than", value = 87 });
        var live = start with
        {
            Duel = start.Duel with { ActiveDuelId = "本体斗法" },
            Actions = [new(Guid.NewGuid(), new(new ActionId("action.combat")), DateTimeOffset.UnixEpoch,
                ActionQueueStatus.Running, 0, 1, 0, FrozenLoadout: PlayerLoadoutPresets.Empty)],
            Progression = new(60, 0, 0, CombatExperience: 999, TraitIds: [Trait], UnlockedTraits: [new(Trait, 5, 0)]),
            Loadout = new(new(98765), [new(null, 1), new(Skill, 4)], [],
                new Dictionary<string, double> { [Skill] = 2700 },
                AbilityTriggers: new Dictionary<string, JsonElement[]> { [Skill] = [] },
                ConsumableTriggers: new Dictionary<string, JsonElement[]> { [Potion] = [rule] }),
            Settings = start.Settings with { AutoUseSlots = [new(AutoUseBar.Combat, 0, Potion, 1, true, 0, 500)] }
        };
        var before = JsonSerializer.Serialize(live, PersistenceJson.Options);
        var mirror = ArenaBattles.Freeze(live, "", [], Data);
        Assert.Equal(60, mirror.Profile!.RealmLevel);
        Assert.Equal(98765, mirror.Profile.Core.StaminaExp);
        Assert.Equal(999, mirror.Unit.Stats.CombatExperience);
        Assert.Equal(5, mirror.Unit.Stats.TraitLevels![Trait]);
        var skill = Assert.Single(mirror.Unit.Skills);
        Assert.Equal(4, skill.Level);
        Assert.Empty(skill.Triggers);
        Assert.Equal(0, Assert.Single(mirror.Unit.ConsumableSlots!).InitialCooldownRemainingSeconds);
        Assert.True(JsonElement.DeepEquals(rule, Assert.Single(mirror.Unit.ConsumableTriggers![Potion])));
        Assert.True(JsonElement.DeepEquals(rule, Assert.Single(Assert.Single(mirror.Profile.Consumables).Triggers)));
        Assert.Equal(before, JsonSerializer.Serialize(live, PersistenceJson.Options));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void NamedPreset_InheritsCurrentTriggersUnlessExplicitlyOverridden(bool overrideSkill)
    {
        var start = BaseState();
        var id = Guid.NewGuid();
        var current = JsonSerializer.SerializeToElement(new { dependency = "self", condition = "current-hp", comparator = "less-than", value = 87 });
        var selected = JsonSerializer.SerializeToElement(new { dependency = "self", condition = "current-hp", comparator = "less-than", value = 42 });
        var config = PlayerLoadoutPresets.Empty with
        {
            AbilitySlots = [null, Skill],
            AutoUseSlots = [new(AutoUseBar.Combat, 0, AutoUseSlotState.SlotGroupGeneral, Potion, 1, true)],
            AbilityTriggers = overrideSkill ? new Dictionary<string, JsonElement[]> { [Skill] = [selected] } : null,
            ConsumableTriggers = overrideSkill ? null : new Dictionary<string, JsonElement[]> { [Potion] = [] }
        };
        var live = start with
        {
            Loadout = start.Loadout with
            {
                AbilityTriggers = new Dictionary<string, JsonElement[]> { [Skill] = [current] },
                ConsumableTriggers = new Dictionary<string, JsonElement[]> { [Potion] = [current] },
                Presets = [new(id, "出战", config)]
            }
        };
        var before = JsonSerializer.Serialize(live, PersistenceJson.Options);
        var mirror = ArenaBattles.Freeze(live, id.ToString(), [], Data);
        var skill = Assert.Single(mirror.Unit.Skills);
        Assert.True(JsonElement.DeepEquals(overrideSkill ? selected : current, Assert.Single(skill.Triggers)));
        Assert.NotNull(mirror.Unit.ConsumableTriggers);
        var potionTriggers = mirror.Unit.ConsumableTriggers[Potion];
        if (overrideSkill) Assert.True(JsonElement.DeepEquals(current, Assert.Single(potionTriggers)));
        else Assert.Empty(potionTriggers);
        Assert.Equal(before, JsonSerializer.Serialize(live, PersistenceJson.Options));
    }

    [Fact]
    public void PresetFabao_UsesLiveInventoryAndFreshMirrorResources()
    {
        const string item = "item.fabao-zijinhulu";
        var start = BaseState();
        var id = Guid.NewGuid();
        var config = PlayerLoadoutPresets.Empty with
        {
            FabaoItemId = item, FabaoEnhancementLevel = 7, JindanPathId = JindanRules.PathTianzhu, FabaoThreshold = 78, FabaoEnabled = false
        };
        var live = start with
        {
            Progression = start.Progression with { RealmLevel = 43, JindanActivePathId = JindanRules.PathTianzhu,
                JindanPathGrades = new Dictionary<string, int> { [JindanRules.PathTianzhu] = 5 } },
            Combat = start.Combat with { JindanMana = 7, FabaoMana = 33 },
            Loadout = start.Loadout with { Presets = [new(id, "法宝", config)] }
        };
        Assert.Throws<ArenaError>(() => ArenaBattles.Freeze(live, id.ToString(), [], Data));
        Assert.Throws<ArenaError>(() => ArenaBattles.Freeze(live, id.ToString(), [new(live.PlayerId.Value, item, "", 1, 1)], Data));
        var mirror = ArenaBattles.Freeze(live, id.ToString(), [new(live.PlayerId.Value, item, "+7", 1, 1)], Data);
        Assert.Equal(item, mirror.Unit.FabaoItemId);
        Assert.Equal(7, mirror.Unit.FabaoEnhancementLevel);
        Assert.Equal(7, mirror.Profile!.Fabao.FabaoEnhancementLevel);
        Assert.Equal(FabaoRules.MaxMana(item, 7, Data), mirror.Profile.Fabao.MaxFabaoMana);
        Assert.Equal(78, mirror.Unit.FabaoThreshold);
        Assert.False(mirror.Unit.FabaoEnabled);
        Assert.Equal(mirror.Unit.Stats.MaxManapoints * 2, mirror.Profile!.Fabao.JindanMana);
        Assert.Equal(0, mirror.Profile.Fabao.FabaoMana);
    }

    [Fact]
    public void ExplicitPreview_RejectsRemovedPreset()
    {
        var error = Assert.Throws<DomainException>(() => ArenaBattles.Freeze(BaseState(), Guid.NewGuid().ToString(), [], Data));
        Assert.Contains("配装不存在", error.Message);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void CurrentAndPreset_CheckCurrentUnlocksAndLiveEquipmentVariant(bool preset)
    {
        var start = BaseState();
        var item = Data.RawEquipments.Keys.First(id => CraftingRecipeRules.MeetsEquipmentRequirement(id, 40, null, Data, out _));
        var key = EnhancementRules.KeyFor(new ItemId(item), 5);
        AssetBalanceRecord asset = new(start.PlayerId.Value, item, key.Variant, 1, 1);
        var live = start with { Loadout = start.Loadout with { Equipment = [new(item, 5)], AbilitySlots = [new(null, 1), new(Skill, 3)] } };
        var selection = "";
        if (preset)
        {
            var id = Guid.NewGuid();
            selection = id.ToString();
            var config = PlayerLoadoutPresets.Capture(PlayerAggregate.Restore(live), Data);
            live = start with { Loadout = start.Loadout with { Presets = [new(id, "出战", config)] } };
        }
        var mirror = ArenaBattles.Freeze(live, selection, [asset], Data);
        Assert.Equal(5, Assert.Single(mirror.Unit.Equipment).EnhancementLevel);
        Assert.Throws<ArenaError>(() => ArenaBattles.Freeze(live, selection, [asset with { Variant = "" }], Data));
        Assert.Throws<ArenaError>(() => ArenaBattles.Freeze(live with { LearnedAbilities = [] }, selection, [asset], Data));
    }
}

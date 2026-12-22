using System.Text.Json;
using Domain.Combat;
using Domain.Common;
using Domain.GameData;
using Domain.Player;
using Protocol;
using Server.Clean;

namespace Server;

internal static class ArenaProfileMapper
{
    internal static ArenaProfileDto Create(PlayerAggregateState frozen, DuelCombatant unit, ArenaFighterDto fighter, GameDataCatalog data)
    {
        var core = frozen.Loadout.CoreAttributes;
        var levels = core.Levels(data.RealmProgression);
        var stats = CombatantState.ResolveDisplayStats(unit.Stats, null);
        var attributes = ProtocolSnapshotMapper.ToAttributesDto(stats);
        var abilities = new List<ArenaProfileSlotDto>();
        // 技能队列不含被动心法和符箓。从已解析的镜像取条件，保留显式空条件和特质改写的默认条件。
        for (var i = 0; i < frozen.Loadout.AbilitySlots.Count; i++)
        {
            var slot = frozen.Loadout.AbilitySlots[i];
            if (slot.AbilityId is not { } id || id.StartsWith("item.", StringComparison.Ordinal)) continue;
            var skill = unit.Skills.FirstOrDefault(s => s.Ability.GetProperty("id").GetString() == id);
            abilities.Add(new(i, skill is null ? "internal" : "skill", id, slot.Level,
                skill is null ? [] : [.. skill.Triggers]));
        }
        var consumables = new List<ArenaProfileSlotDto>();
        foreach (var slot in unit.ConsumableSlots ?? [])
        {
            var definition = data.Items[new ItemId(slot.ItemId)].Consumable!;
            var triggers = ConsumableTriggerResolver.Resolve(slot.ItemId, definition, unit.ConsumableTriggers);
            var list = slot.Group == AutoUseSlotState.SlotGroupAbility ? abilities : consumables;
            list.Add(new(slot.SlotIndex, slot.Group, slot.ItemId, 0, [.. triggers]));
        }
        return new(fighter, frozen.Progression.RealmLevel, frozen.Progression.CombatExperience,
            new(core.StaminaExp, core.MeridiansExp, core.AttackExp, core.BoneExp, core.AgilityExp, core.ConsciousnessExp,
                levels.Stamina, levels.Meridians, levels.Attack, levels.Bone, levels.Agility, levels.Consciousness,
                levels.Total, frozen.Progression.GenjiPoints),
            JsonSerializer.SerializeToElement(attributes, JsonSerializerOptions.Web),
            [.. unit.Equipment.Select(item => new PlayerCardEquipmentDto(item.ItemId, item.EnhancementLevel))],
            [.. abilities.OrderBy(s => s.Slot)], [.. consumables],
            ProtocolSnapshotMapper.ToFabaoDto(frozen, unit.Stats.MaxManapoints, data, independent: true));
    }
}

using System.Text.Json;

namespace Protocol;

/// <summary>本人参赛详情。只保存本场装配和生效条件，不包含背包、其他预设或未装配功法。</summary>
public sealed record ArenaProfileDto(
    ArenaFighterDto Fighter, double RealmLevel, double CombatExperience, PlayerCardCoreDto Core,
    JsonElement Attributes, PlayerCardEquipmentDto[] Equipment,
    ArenaProfileSlotDto[] Abilities, ArenaProfileSlotDto[] Consumables, FabaoDto Fabao);

/// <summary>槽位保留原下标；同名物品在不同栏位分别展示。功法栏符箓沿用物品条件。</summary>
public sealed record ArenaProfileSlotDto(int Slot, string Group, string Id, double Level, JsonElement[] Triggers);

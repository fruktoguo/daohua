using System.Text.Json;

namespace Domain.Player;

/// <summary>第二行动位只持有私有状态，绝不持有第二份钱包、装备或成长进度。</summary>
public sealed record YuanshenDocument(
    PlayerWorldStateDocument World, PlayerCombatStateDocument Combat, IReadOnlyList<QueuedActionState> Actions,
    IReadOnlyList<PlayerAbilitySlot>? AbilitySlots, IReadOnlyDictionary<string, JsonElement[]>? AbilityTriggers,
    bool LoopEnabled, bool AutoTravelEnabled, bool QueuePaused, double SimulationCarrySeconds);

public static class YuanshenRules
{
    public const int YuanyingLevel = 55;
    public const int HuashenLevel = 67;

    public static bool CanPerform(int level, ActionDefinition action) => level >= YuanyingLevel
        && (level >= HuashenLevel || action.Kind == ActionKind.Cultivation)
        && action.Kind != ActionKind.Enhancement && !SecretArtRules.IsSecretArtAction(action.Id.Value)
        && action.ExecutionKind is ActionExecutionKind.Timed or ActionExecutionKind.Travel
            or ActionExecutionKind.CombatEncounter or ActionExecutionKind.Dungeon;

    /// <summary>化神时即锁定元神出生位置，不能拖至首次下令而随本体免费跨图。</summary>
    internal static void Ascend(PlayerWorldState world, PlayerResourceState resources)
    {
        var previous = world.Yuanshen;
        var location = new PlayerWorldStateDocument(world.EffectiveWorldNodeId, world.X, world.Y,
            world.ExplorationSeed, IsYuanshen: true);
        var hp = resources.MaxHitpoints / 2;
        var mp = resources.MaxManapoints / 2;
        world.Yuanshen = new(location, new(hp, hp, mp, mp, 0, 0), previous?.Actions ?? [], [], null,
            previous?.LoopEnabled ?? false, false, previous?.QueuePaused ?? false, previous?.SimulationCarrySeconds ?? 0);
    }

    public static bool CanJoin(PlayerAggregateState owner) => owner.Progression.RealmLevel >= HuashenLevel
        && owner.World.EdgeId is null && (owner.World.Yuanshen is not { } unit ||
            (unit.Actions.Count == 0 && unit.World.EdgeId is null && unit.World.NodeId == owner.World.NodeId));

    /// <summary>每次装配从本体取最新成长；元婴随本体，化神后元神可独自旅行。</summary>
    public static PlayerAggregateState Project(PlayerAggregateState owner)
    {
        var level = owner.Progression.RealmLevel;
        if (level < YuanyingLevel || owner.World.IsYuanshen)
            throw new DomainException(DomainErrorCode.Conflict, "尚未结婴。");
        var unit = owner.World.Yuanshen;
        var world = level >= HuashenLevel && unit != null ? unit.World : owner.World;
        if (world.NodeId == owner.World.NodeId && world.EdgeId is null && owner.World.EdgeId is null)
            world = owner.World with { ExplorationSeed = world.ExplorationSeed, EdgeId = null, EdgeProgress = 0 };
        var combat = owner.Combat;
        var loadout = owner.Loadout with
        {
            AbilitySlots = unit?.AbilitySlots ?? (level >= HuashenLevel ? [] : owner.Loadout.AbilitySlots),
            AbilityTriggers = level >= HuashenLevel ? unit?.AbilityTriggers : owner.Loadout.AbilityTriggers,
            ConsumableTriggers = null, Presets = null
        };
        return owner with
        {
            // 灵田存量只经本体对账；不能把本体的共享采集池复制给异地行动。
            World = world with { Yuanshen = null, IsYuanshen = true, LingtianPools = null, LingtianPoolAnchorNodeId = null },
            Progression = owner.Progression with { SimulationCarrySeconds = unit?.SimulationCarrySeconds ?? 0 },
            Combat = unit?.Combat ?? new(combat.MaxHitpoints / 2, combat.MaxHitpoints / 2,
                combat.MaxManapoints / 2, combat.MaxManapoints / 2, combat.AttackPower / 2, combat.Defense / 2),
            Loadout = loadout.WithCurrentAbilityLevels(),
            Actions = unit?.Actions ?? [],
            Settings = owner.Settings with { AutoUseSlots = [], AppliedPresetActionId = null,
                QueuePaused = unit?.QueuePaused ?? false, AutoTravelEnabled = unit?.AutoTravelEnabled ?? false,
                LoopEnabled = unit?.LoopEnabled ?? false },
            Duel = new(0, 0, null, [], null, [])
        };
    }

    public static void Save(PlayerAggregate owner, PlayerAggregateState unit)
    {
        if (unit.PlayerId != owner.PlayerId || !unit.World.IsYuanshen || unit.World.Yuanshen != null)
            throw new DomainException(DomainErrorCode.InvariantViolation, "元神归属或行动层级错误。");
        var independent = unit.Progression.RealmLevel >= HuashenLevel;
        owner.World.Yuanshen = new(unit.World, unit.Combat, unit.Actions,
            independent ? unit.Loadout.AbilitySlots : null, independent ? unit.Loadout.AbilityTriggers : null,
            unit.Settings.LoopEnabled, unit.Settings.AutoTravelEnabled, unit.Settings.QueuePaused,
            unit.Progression.SimulationCarrySeconds);
        owner.Touch(PlayerSectionKind.World);
    }
}

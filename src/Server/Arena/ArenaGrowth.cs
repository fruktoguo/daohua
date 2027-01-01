using Domain.Combat;
using Domain.Common;
using Domain.Player;
using Domain.World;

namespace Server;

/// <summary>生成战斗镜像时从同一份角色状态提取成长与装配资格，不单独持久化。</summary>
internal sealed record ArenaGrowth(
    int RealmLevel, double Experience, double CombatExperience, PlayerCoreAttributes CoreAttributes,
    int GenjiPoints, LinggenValues? Linggen, IReadOnlyDictionary<string, int>? JindanPathGrades,
    IReadOnlyList<TraitProgressState>? UnlockedTraits, IReadOnlyList<string> LearnedAbilities,
    IReadOnlyDictionary<string, double>? AbilityExperiences, IReadOnlyDictionary<string, double>? TechniqueExperiences,
    BuildingEffectSet BuildingEffects)
{
    public static ArenaGrowth From(PlayerAggregateState state)
    {
        var p = state.Progression;
        return new(p.RealmLevel, p.Experience, p.CombatExperience, state.Loadout.CoreAttributes,
            p.GenjiPoints, p.HeavenGateEntered ? p.HeavenGateConfirmed : null, p.JindanPathGrades,
            p.UnlockedTraits, state.LearnedAbilities.Select(a => a.Value).ToArray(),
            state.Loadout.AbilityExperiences, state.Loadout.TechniqueExperiences, state.World.EffectiveNodeBuildingEffects);
    }

    /// <summary>清空装配以重验境界和技艺门槛；保留当前释放条件，供预设按条目覆盖。</summary>
    public PlayerAggregate CreateMirror(PlayerAggregateState state) => PlayerAggregate.Restore(state with
    {
        Progression = new(RealmLevel, Experience, 0, CombatExperience: CombatExperience,
            UnlockedTraits: UnlockedTraits, HeavenGateConfirmed: Linggen, HeavenGateEntered: Linggen.HasValue,
            GenjiPoints: GenjiPoints, JindanPathGrades: JindanPathGrades),
        World = state.World with { NodeBuildingNodeId = state.World.NodeId, NodeBuildingEffects = BuildingEffects },
        LearnedAbilities = LearnedAbilities.Select(id => new AbilityId(id)).ToArray(),
        Loadout = new(CoreAttributes, [], [], AbilityExperiences, TechniqueExperiences,
            AbilityTriggers: state.Loadout.AbilityTriggers, ConsumableTriggers: state.Loadout.ConsumableTriggers,
            EquipmentStatOrder: state.Loadout.EquipmentStatOrder),
        EquippedInstances = [], EquippedItemIds = [], Actions = [], Buffs = [],
        Duel = new(0, 0, null, [], null, []),
        Settings = state.Settings with { AutoUseSlots = [] },
        Combat = new(state.Combat.MaxHitpoints, state.Combat.MaxHitpoints, state.Combat.MaxManapoints,
            state.Combat.MaxManapoints, state.Combat.AttackPower, state.Combat.Defense)
    });
}

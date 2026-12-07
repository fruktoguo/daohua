using Domain.Combat;
using YuoCore.Ecs;
using static DaoHua.Ecs.DeterministicCombatEngine;

namespace DaoHua.Ecs.Systems;

internal interface IDuelEnter : ISystemTag;
internal interface IDuelStartTraits : ISystemTag;
internal interface IDuelResolveAction : ISystemTag;
internal interface IDuelCommitActionWave : ISystemTag;
internal interface IDuelNextDecision : ISystemTag;
internal interface IDuelPlanSustained : ISystemTag;
internal interface IDuelCommitSustained : ISystemTag;
internal interface IDuelExpireSustained : ISystemTag;
internal interface IDuelPlanInstant : ISystemTag;
internal interface IDuelCommitInstant : ISystemTag;
internal interface IDuelCheckOpeningOutcome : ISystemTag;

internal sealed class DuelEnterSystem : YuoSystem<DuelBattleComponent>, IDuelEnter
{
    public override void Run(DuelBattleComponent battle)
    {
        battle.Consumables!.InjectActiveSlots();
        battle.Consumed = true;
    }
}

internal sealed class DuelStartTraitsSystem : YuoSystem<DuelBattleComponent>, IDuelStartTraits
{
    public override void Run(DuelBattleComponent battle)
    {
        CombatTraitReactions.ApplyBattleStartReactions(battle.Encounter);
        battle.Consumed = true;
    }
}

/// <summary>在临时单位实体上结算已排定动作；同刻多单位只写共用波次缓冲。</summary>
internal sealed class DuelResolveActionSystem : YuoSystem<DuelActorComponent, Components.CombatantComponent>, IDuelResolveAction
{
    public override void Run(DuelActorComponent actor, Components.CombatantComponent combatant)
    {
        var battle = actor.ResolveBattle();
        var encounter = battle.Encounter;
        var unit = combatant.State;
        var allies = encounter.AlliesOf(unit);
        var opponents = encounter.OpponentsOf(unit);
        var side = CombatActSystem.SymmetricUnitSide(encounter.Seed, unit.Side, unit.SideIndex);
        var target = SelectTarget(opponents, encounter.Seed, side, unit.AttackCount, CombatActSystem.SymmetricResolveTargetChannel);
        CombatActSystem.ResolvePending(encounter, unit, allies, opponents, target, side, ref battle.Phase.Events,
            battle.CastingAtWaveStart);
        battle.Consumed = true;
    }
}

/// <summary>等全部到点单位求值后，一次性落账伤害、盾、死亡、治疗和效果，并刷新存活人数特质。</summary>
internal sealed class DuelCommitActionWaveSystem : YuoSystem<DuelBattleComponent>, IDuelCommitActionWave
{
    public override void Run(DuelBattleComponent battle)
    {
        battle.PendingWave!.Commit(battle.Encounter, ref battle.Phase.Events);
        battle.Encounter.FlushAliveCountNotifications();
        battle.Consumed = true;
    }
}

/// <summary>从已落账的状态选择下一动作；多人先求值再提交预扣，单人保留原直接决策。</summary>
internal sealed class DuelNextDecisionSystem : YuoSystem<DuelBattleComponent>, IDuelNextDecision
{
    public override void Run(DuelBattleComponent battle)
    {
        var encounter = battle.Encounter;
        if (battle.Due.Count == 1)
        {
            var unit = battle.Due[0];
            if (unit.IsAlive)
            {
                var opponents = encounter.OpponentsOf(unit);
                var side = CombatActSystem.SymmetricUnitSide(encounter.Seed, unit.Side, unit.SideIndex);
                var target = SelectTarget(opponents, encounter.Seed, side, unit.AttackCount, CombatActSystem.SymmetricDecideTargetChannel);
                CombatActSystem.DecideNextAction(encounter, unit, encounter.AlliesOf(unit), opponents, target);
            }
        }
        else
        {
            CombatActSystem.DecideNextActionsSimultaneously(encounter, battle.Due);
        }
        battle.Consumed = true;
    }
}

internal sealed class DuelPlanSustainedSystem : YuoSystem<DuelBattleComponent>, IDuelPlanSustained
{
    public override void Run(DuelBattleComponent battle)
    {
        battle.Consumables!.PlanSustained();
        battle.Consumed = true;
    }
}

internal sealed class DuelCommitSustainedSystem : YuoSystem<DuelBattleComponent>, IDuelCommitSustained
{
    public override void Run(DuelBattleComponent battle)
    {
        battle.Consumables!.CommitSustained();
        battle.Consumed = true;
    }
}

internal sealed class DuelExpireSustainedSystem : YuoSystem<DuelBattleComponent>, IDuelExpireSustained
{
    public override void Run(DuelBattleComponent battle)
    {
        battle.Consumables!.ExpireSustained();
        battle.Consumed = true;
    }
}

internal sealed class DuelPlanInstantSystem : YuoSystem<DuelBattleComponent>, IDuelPlanInstant
{
    public override void Run(DuelBattleComponent battle)
    {
        battle.Consumables!.PlanInstant();
        battle.Consumed = true;
    }
}

internal sealed class DuelCommitInstantSystem : YuoSystem<DuelBattleComponent>, IDuelCommitInstant
{
    public override void Run(DuelBattleComponent battle)
    {
        battle.Consumables!.CommitInstant();
        battle.Consumed = true;
    }
}

internal sealed class DuelCheckOpeningOutcomeSystem : YuoSystem<DuelBattleComponent>, IDuelCheckOpeningOutcome
{
    public override void Run(DuelBattleComponent battle)
    {
        battle.Consumables!.CheckOutcome();
        battle.Consumed = true;
    }
}

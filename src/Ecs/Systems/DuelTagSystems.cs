using Domain.Combat;
using YuoCore.Ecs;
using static DaoHua.Ecs.DeterministicCombatEngine;

namespace DaoHua.Ecs.Systems;

/// <summary>斗法入场注入已有存续持续消耗品相位。</summary>
internal interface IDuelEnter : ISystemTag;
/// <summary>斗法开场零秒特质反应相位。</summary>
internal interface IDuelStartTraits : ISystemTag;
/// <summary>斗法单单位出手结算相位。</summary>
internal interface IDuelResolveAction : ISystemTag;
/// <summary>斗法同刻多单位波次原子提交相位。</summary>
internal interface IDuelCommitActionWave : ISystemTag;
/// <summary>斗法到点单位下一动作决策相位。</summary>
internal interface IDuelNextDecision : ISystemTag;
/// <summary>斗法持续消耗品激活计划相位。</summary>
internal interface IDuelPlanSustained : ISystemTag;
/// <summary>斗法持续消耗品激活提交相位。</summary>
internal interface IDuelCommitSustained : ISystemTag;
/// <summary>斗法持续消耗品到期清理相位。</summary>
internal interface IDuelExpireSustained : ISystemTag;
/// <summary>斗法即时消耗品（打击符箓/恢复丹药）计划相位。</summary>
internal interface IDuelPlanInstant : ISystemTag;
/// <summary>斗法即时消耗品原子提交相位。</summary>
internal interface IDuelCommitInstant : ISystemTag;
/// <summary>斗法开场即时消耗品收敛后的胜负复核相位。</summary>
internal interface IDuelCheckOpeningOutcome : ISystemTag;

/// <summary>斗法入场时把双方已处于存续期的持续消耗品与阵盘 Buff 注入战斗单位。</summary>
internal sealed class DuelEnterSystem : YuoSystem<DuelBattleComponent>, IDuelEnter
{
    public override void Run(DuelBattleComponent battle)
    {
        battle.Consumables!.InjectActiveSlots();
        battle.Consumed = true;
    }
}

/// <summary>斗法开场零秒在双方全员上统一触发入场特质反应。</summary>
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
        var target = SelectTarget(opponents, encounter.Seed, side, unit.AttackCount, CombatActSystem.SymmetricResolveTargetChannel,
            encounter: encounter);
        int? preclearedPending = battle.PendingWave is null
            ? null
            : battle.CastingAtWaveStart is not null && battle.CastingAtWaveStart.TryGetValue(unit, out var pendingIdx)
                ? pendingIdx
                : -1;
        CombatActSystem.ResolvePending(encounter, unit, allies, opponents, target, side, ref battle.Phase.Events,
            battle.CastingAtWaveStart, preclearedPending);
        if (battle.PendingWave is null)
            CombatActSystem.InterruptDeadUnits(encounter);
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
        CombatActSystem.InterruptDeadUnits(battle.Encounter);
        battle.Consumed = true;
    }
}

/// <summary>从已落账的状态选择下一动作；同刻多人先统一求值再提交预扣，单人直接决策。</summary>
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

/// <summary>规划本拍双方可激活的持续消耗品与阵盘。</summary>
internal sealed class DuelPlanSustainedSystem : YuoSystem<DuelBattleComponent>, IDuelPlanSustained
{
    public override void Run(DuelBattleComponent battle)
    {
        battle.Consumables!.PlanSustained();
        battle.Consumed = true;
    }
}

/// <summary>提交本拍已规划的持续消耗品扣件与 Buff 注入。</summary>
internal sealed class DuelCommitSustainedSystem : YuoSystem<DuelBattleComponent>, IDuelCommitSustained
{
    public override void Run(DuelBattleComponent battle)
    {
        battle.Consumables!.CommitSustained();
        battle.Consumed = true;
    }
}

/// <summary>清理已越过到期时刻的持续消耗品槽位计时。</summary>
internal sealed class DuelExpireSustainedSystem : YuoSystem<DuelBattleComponent>, IDuelExpireSustained
{
    public override void Run(DuelBattleComponent battle)
    {
        battle.Consumables!.ExpireSustained();
        battle.Consumed = true;
    }
}

/// <summary>规划本拍双方可触发的即时打击符箓与恢复丹药。</summary>
internal sealed class DuelPlanInstantSystem : YuoSystem<DuelBattleComponent>, IDuelPlanInstant
{
    public override void Run(DuelBattleComponent battle)
    {
        battle.Consumables!.PlanInstant();
        battle.Consumed = true;
    }
}

/// <summary>原子提交本拍冻结的即时打击与恢复丹药，并复核胜负与终局护盾。</summary>
internal sealed class DuelCommitInstantSystem : YuoSystem<DuelBattleComponent>, IDuelCommitInstant
{
    public override void Run(DuelBattleComponent battle)
    {
        battle.Consumables!.CommitInstant();
        battle.Consumed = true;
    }
}

/// <summary>复核开场零秒消耗品收敛后的斗法胜负状态。</summary>
internal sealed class DuelCheckOpeningOutcomeSystem : YuoSystem<DuelBattleComponent>, IDuelCheckOpeningOutcome
{
    public override void Run(DuelBattleComponent battle)
    {
        battle.Consumables!.CheckOutcome();
        battle.Consumed = true;
    }
}

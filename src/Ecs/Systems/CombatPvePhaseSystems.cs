using DaoHua.Ecs.Combat;
using DaoHua.Ecs.Components;
using Domain.Combat;
using Domain.Economy;
using Domain.GameData;
using Domain.Player;
using Domain.Simulation;
using YuoCore.Ecs;
using static DaoHua.Ecs.DeterministicCombatEngine;

namespace DaoHua.Ecs.Systems;

/// <summary>双方用挂接后的入场状态触发零秒特质，先于首次起手。</summary>
[SystemOrder(100)]
public sealed class CombatPveBattleStartSystem : YuoSystem<CombatEncounterComponent>, ICombatPveBattleStartPhase
{
    public override void Run(CombatEncounterComponent host)
    {
        var context = host.PhaseContext!;
        CombatTraitReactions.ApplyBattleStartReactions(context.Encounter);
        context.PhaseConsumed = true;
    }
}

/// <summary>首次起手读取已经结算入场特质的战态。</summary>
[SystemOrder(100)]
public sealed class CombatPveInitialActionSystem : CombatActSystem, ICombatPveInitialActionPhase
{
    public override void Run(CombatEncounterComponent host)
    {
        var context = host.PhaseContext!;
        DecideInitialActionsAfterReactions(context.Encounter);
        context.PhaseConsumed = true;
    }
}

/// <summary>单单位的下一次技能/普攻决策；此刻上一击及其命中反应已经结算。</summary>
[SystemOrder(100)]
public sealed class CombatPveNextActionSystem : CombatActSystem, ICombatPveNextActionPhase
{
    public override void Run(CombatEncounterComponent host)
    {
        var context = host.PhaseContext!;
        Apply(context);
        context.PhaseConsumed = true;
    }

    internal static void Apply(CombatPhaseContext context)
    {
        var encounter = context.Encounter;
        if (context.Ally is { } ally)
        {
            var side = AllySide(context.AllyIndex);
            DecideNextAction(encounter, ally, encounter.PlayerAllies, encounter.Enemies,
                SelectEnemyTarget(encounter, side, ally.AttackCount, 3));
        }
        else
        {
            var enemy = context.Enemy!;
            var side = (ulong)(1 + context.EnemyIndex);
            DecideNextAction(encounter, enemy, encounter.Enemies, encounter.PlayerAllies,
                SelectTarget(encounter.PlayerAllies, encounter.Seed, side, enemy.AttackCount, 19));
        }
    }
}

/// <summary>普通分片的工作钱包、判定时刻和首趟事实增量。</summary>
internal readonly record struct CombatPveConsumableWork(
    EcsActionExecutionComponent Execution, DateTimeOffset At, CombatFactDelta? WakeDelta);

/// <summary>用存活战态执行即时用品级联，不产生新的模拟时间边界。</summary>
[SystemOrder(100)]
public sealed class CombatPveConsumableSystem : YuoSystem<CombatEncounterComponent>, ICombatPveConsumablePhase
{
    internal static void Wake(CombatEncounterComponent host, CombatPhaseContext context, EcsActionExecutionComponent execution,
        DateTimeOffset at, CombatFactDelta? delta)
    {
        context.PveConsumables = new(execution, at, delta);
        EcsCombatPhaseDispatcher.Instance.Dispatch<ICombatPveConsumablePhase>(host, context);
    }

    public override void Run(CombatEncounterComponent host)
    {
        var context = host.PhaseContext!;
        var work = context.PveConsumables!.Value;
        var e = work.Execution;
        for (var pass = 0; pass < 256; pass++)
        {
            // 首趟按边界事实增量唤醒；级联自身变化只在后续趟全量复查时可见。
            var spent = ActionExecutionRules.ActivateInstantConsumables(e.Player, e.Catalog,
                e.WorkingWallet, work.At, e.Core.EventTail ??= new(), liveState: context.Encounter,
                wakeDelta: pass == 0 ? work.WakeDelta : null);
            if (spent.Count == 0) break;
            foreach (var delta in spent)
            {
                // 即扣工作钱包；写请求批而非窗口 Core，避免窗口末再扣一次。
                e.WorkingWallet.Apply(delta);
                e.Request.AddAsset(delta);
            }
            e.Changed = true;
            e.Versions.MarkRequestChanged(true);
        }
        context.PhaseConsumed = true;
    }
}

/// <summary>一个资源窗口或终局的结算工作；成员投影可供结算，但不能再次推进战斗。</summary>
internal readonly record struct CombatPveSettlementWork(
    IPlayerResourceContext Player, IPlayerActionState Action, ActionDefinition Definition,
    GameDataCatalog Catalog, CombatEncounterState Battle, CombatAdvanceResult Result,
    DateTimeOffset From, DateTimeOffset Target, double RemainingSeconds, ActionMutationBatch Mutations,
    AssetWallet? Wallet, EcsActionExecutionComponent Execution);

/// <summary>在存活遭遇上消费权威战斗结算，规则仍由单一的 CombatActionRules 持有。</summary>
[SystemOrder(100)]
public sealed class CombatPveSettlementSystem : YuoSystem<CombatEncounterComponent>, ICombatPveSettlementPhase
{
    internal static double Complete(CombatEncounterComponent host, CombatPveSettlementWork work)
    {
        var context = new CombatPhaseContext { Encounter = host.State, PveSettlement = work };
        EcsCombatPhaseDispatcher.Instance.Dispatch<ICombatPveSettlementPhase>(host, context);
        return context.PveSettlementRemainingSeconds;
    }

    public override void Run(CombatEncounterComponent host)
    {
        var context = host.PhaseContext!;
        var work = context.PveSettlement!.Value;
        var encounter = CombatActionRules.ResolveEncounter(work.Catalog, work.Battle.EncounterId);
        context.PveSettlementRemainingSeconds = CombatActionRules.CompleteCombatAdvance(work.Player, work.Action,
            work.Definition, encounter, work.Catalog, work.Battle, work.Result, work.From, work.Target,
            work.RemainingSeconds, work.Mutations, work.Wallet, work.Execution);
        context.PhaseConsumed = true;
    }
}

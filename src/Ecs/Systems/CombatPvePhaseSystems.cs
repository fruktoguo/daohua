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
    /// <summary>触发开场零秒特质反应并标记相位已消费。</summary>
    public override void Run(CombatEncounterComponent host)
    {
        var context = host.PhaseContext!;
        CombatMomentTags.OpenRoster(context.Encounter);
        context.PhaseConsumed = true;
    }
}

/// <summary>首次起手读取已经结算入场特质的战态。</summary>
[SystemOrder(100)]
public sealed class CombatPveInitialActionSystem : YuoSystem<CombatEncounterComponent>, ICombatPveInitialActionPhase
{
    /// <summary>在入场特质落账后为全场双方单位执行首次行动决策。</summary>
    public override void Run(CombatEncounterComponent host)
    {
        var context = host.PhaseContext!;
        CombatActSystem.DecideInitialActionsAfterReactions(context.Encounter);
        context.PhaseConsumed = true;
    }
}

/// <summary>单单位的下一次技能/普攻决策；此刻上一击及其命中反应已经结算。</summary>
[SystemOrder(100)]
public sealed class CombatPveNextActionSystem : CombatActSystem, ICombatPveNextActionPhase
{
    internal override void Consume(CombatPhaseContext context) => Apply(context);

    internal static void Apply(CombatPhaseContext context)
    {
        var encounter = context.Encounter;
        if (context.Ally is { } ally)
        {
            if (!ally.IsAlive)
            {
                InterruptCast(ally);
                return;
            }
            var side = AllySide(context.AllyIndex);
            DecideNextAction(encounter, ally, encounter.PlayerAllies, encounter.Enemies,
                SelectEnemyTarget(encounter, side, ally.AttackCount, 3));
        }
        else
        {
            var enemy = context.Enemy!;
            if (!enemy.IsAlive)
            {
                InterruptCast(enemy);
                return;
            }
            var side = (ulong)(1 + context.EnemyIndex);
            DecideNextAction(encounter, enemy, encounter.Enemies, encounter.PlayerAllies,
                SelectTarget(encounter.PlayerAllies, encounter.Seed, side, enemy.AttackCount, 19));
        }
    }
}

/// <summary>普通分片的工作钱包、判定时刻和首趟事实增量。</summary>
internal readonly record struct CombatPveConsumableWork(
    CombatEncounterState Battle, DateTimeOffset At, CombatFactDelta? WakeDelta, CombatConsumableSubscriptions? Subscriptions);

/// <summary>用存活战态执行即时用品级联，不产生新的模拟时间边界。</summary>
[SystemOrder(100)]
public sealed class CombatPveConsumableSystem : YuoSystem<EcsActionExecutionComponent>, ICombatPveConsumablePhase
{
    /// <summary>用品扣款、请求变更与复查同属玩家，战态仅作为本次输入。</summary>
    internal static void Wake(EcsActionExecutionComponent execution, CombatEncounterState battle, DateTimeOffset at,
        CombatFactDelta? delta, CombatConsumableSubscriptions? subscriptions = null)
        => execution.PveConsumables.Dispatch(execution, new(battle, at, delta, subscriptions), "战斗相位");

    /// <summary>复查持续与即时消耗品直至整轮无激活，实时扣减工作钱包并累计请求资产增量。</summary>
    public override void Run(EcsActionExecutionComponent e)
    {
        var work = e.PveConsumables.Input;
        var encounter = work.Battle;
        for (var pass = 0; pass < 256; pass++)
        {
            var progressed = false;
            var pendingBattleSeconds = Math.Max(0, encounter.ElapsedSeconds - e.BattleSustainedDrainedUntil);
            if (e.PreparedAction is { } action
                && action.Participation?.Spec is null
                && e.Definition is { } definition
                && CombatActionRules.HasRechargeableCombatSustainedCandidate(e.Player, e.Catalog, encounter, pendingBattleSeconds))
            {
                Dictionary<AssetKey, double>? sustainedDeltas = null;
                var eventTail = e.Core.EventTail;
                var recharged = CombatSustainedItemSystem.Apply(e, e.Player, e.Catalog, e.WorkingWallet, encounter,
                    action.Id, definition.Id, work.At, ref sustainedDeltas, ref eventTail, pendingBattleSeconds);
                e.Core.EventTail = eventTail;
                e.BattleSustainedDrainedUntil = encounter.ElapsedSeconds;
                if (sustainedDeltas is { Count: > 0 })
                {
                    foreach (var (asset, qty) in sustainedDeltas)
                    {
                        if (qty == 0) continue;
                        var delta = new AssetDelta(e.Player.PlayerId, asset, qty, "simulation");
                        e.WorkingWallet.Apply(delta);
                        e.Request.AddAsset(delta);
                    }
                }
                if (recharged)
                    progressed = true;
            }
            // 首趟且持续槽未注入新状态时按边界事实增量唤醒；级联自身变化只在后续全量复查时可见。
            var spent = ActionExecutionRules.ActivateInstantConsumables(e.Player, e.Catalog,
                e.WorkingWallet, work.At, e.Core.EventTail ??= new(), out var activated, liveState: encounter,
                wakeDelta: pass == 0 && !progressed ? work.WakeDelta : null, subscriptions: work.Subscriptions);
            if (progressed || activated)
            {
                for (var i = 0; i < spent.Count; i++)
                {
                    var delta = spent[i];
                    // 即扣工作钱包；写请求批而非窗口 Core，避免窗口末再扣一次。
                    e.WorkingWallet.Apply(delta);
                    e.Request.AddAsset(delta);
                }
                e.Changed = true;
                e.Versions.MarkRequestChanged(true);
            }
            else break;
        }
        e.PveConsumables.Complete(true);
    }
}

/// <summary>只借用本次结算的行动、战态和事件。工作钱包与推进窗口由接收者独占。</summary>
internal readonly record struct CombatPveSettlementWork(IPlayerActionState Action, ActionDefinition Definition,
    CombatEncounterState Battle, CombatAdvanceResult Result);

/// <summary>提交玩家本次战斗窗口或终局结果。</summary>
[SystemOrder(100)]
public sealed class CombatPveSettlementSystem : YuoSystem<EcsActionExecutionComponent>, ICombatPveSettlementPhase
{
    /// <summary>提交成功后才把剩余秒数交给行动管线。</summary>
    public override void Run(EcsActionExecutionComponent e)
    {
        var work = e.PveSettlement.Input;
        var encounter = CombatActionRules.ResolveEncounter(e.Catalog, work.Battle.EncounterId);
        var remaining = CombatActionRules.CompleteCombatAdvance(e.Player, work.Action, work.Definition, encounter,
            e.Catalog, work.Battle, work.Result, e.WindowStart, e.WindowEnd, e.RemainingSeconds, e.Core, e.WorkingWallet, e);
        e.PveSettlement.Complete(remaining);
    }
}

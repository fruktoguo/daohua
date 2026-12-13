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
        CombatTraitReactions.ApplyBattleStartReactions(context.Encounter);
        context.PhaseConsumed = true;
    }
}

/// <summary>首次起手读取已经结算入场特质的战态。</summary>
[SystemOrder(100)]
public sealed class CombatPveInitialActionSystem : CombatActSystem, ICombatPveInitialActionPhase
{
    /// <summary>在入场特质落账后为全场双方单位执行首次行动决策。</summary>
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
    /// <summary>为本边界刚完成出手的单个友方或敌方单位排定下一次技能或普攻。</summary>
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
    EcsActionExecutionComponent Execution, DateTimeOffset At, CombatFactDelta? WakeDelta);

/// <summary>用存活战态执行即时用品级联，不产生新的模拟时间边界。</summary>
[SystemOrder(100)]
public sealed class CombatPveConsumableSystem : YuoSystem<CombatEncounterComponent>, ICombatPveConsumablePhase
{
    /// <summary>向 PvE 遭遇宿主同步派发一次即时消耗品级联唤醒。</summary>
    internal static void Wake(CombatEncounterComponent host, CombatPhaseContext context, EcsActionExecutionComponent execution,
        DateTimeOffset at, CombatFactDelta? delta)
    {
        context.PveConsumables = new(execution, at, delta);
        EcsCombatPhaseDispatcher.Instance.Dispatch<ICombatPveConsumablePhase>(host, context);
    }

    /// <summary>基于当前存活战态重复复查持续与即时消耗品直至整轮无激活，并实时扣减工作钱包与累计请求资产增量。</summary>
    public override void Run(CombatEncounterComponent host)
    {
        var context = host.PhaseContext!;
        var work = context.PveConsumables!.Value;
        var e = work.Execution;
        var encounter = context.Encounter;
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
                    e.Changed = true;
                    e.Versions.MarkRequestChanged(true);
                }
                if (recharged)
                    progressed = true;
            }
            // 首趟且持续槽未注入新状态时按边界事实增量唤醒；级联自身变化只在后续全量复查时可见。
            var spent = ActionExecutionRules.ActivateInstantConsumables(e.Player, e.Catalog,
                e.WorkingWallet, work.At, e.Core.EventTail ??= new(), liveState: encounter,
                wakeDelta: pass == 0 && !progressed ? work.WakeDelta : null);
            if (spent.Count > 0)
            {
                foreach (var delta in spent)
                {
                    // 即扣工作钱包；写请求批而非窗口 Core，避免窗口末再扣一次。
                    e.WorkingWallet.Apply(delta);
                    e.Request.AddAsset(delta);
                }
                e.Changed = true;
                e.Versions.MarkRequestChanged(true);
            }
            if (!progressed && spent.Count == 0) break;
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
    /// <summary>在遭遇宿主上同步派发 PvE 结算相位并返回本窗口结算后剩余的推进时长（秒）。</summary>
    internal static double Complete(CombatEncounterComponent host, CombatPveSettlementWork work)
    {
        var context = new CombatPhaseContext { Encounter = host.State, PveSettlement = work };
        EcsCombatPhaseDispatcher.Instance.Dispatch<ICombatPveSettlementPhase>(host, context);
        return context.PveSettlementRemainingSeconds;
    }

    /// <summary>执行本次 PvE 战斗窗口或终局结算并把剩余窗口时长写回上下文。</summary>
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

using DaoHua.Ecs.Combat;
using Domain.Combat;
using Domain.Common;

namespace DaoHua.Ecs.Systems;

public sealed partial class CombatEventAdvanceSystem
{
    /// <summary>无消耗品斗法沿自然边界连续推进至目标时刻并累计整段事件，由剧本引擎统一投影。</summary>
    internal static void AdvanceDuelTo(DuelBattleComponent battle, double targetSeconds)
    {
        var encounter = battle.Encounter;
        ValidateTarget(encounter, targetSeconds);
        if (encounter.Outcome == CombatOutcome.Running)
            battle.DispatchCombatPhase<ICombatOutcomePhase>();
        var eventCount = 0;
        while (encounter.Outcome == CombatOutcome.Running && encounter.ElapsedSeconds < targetSeconds - 1e-12)
        {
            if (++eventCount > MaxEventsPerAdvance)
                throw new DomainException(DomainErrorCode.InvariantViolation, "战斗推进超过最大事件数。");
            if (!AdvanceDuelBoundary(battle, targetSeconds)) break;
        }
    }

    /// <summary>有消耗品时沿用逐边界的事件批次；时钟可只推进到消耗品自己的唤醒点。</summary>
    internal static void AdvanceOneDuelBoundary(DuelBattleComponent battle, double targetSeconds)
    {
        var encounter = battle.Encounter;
        ValidateTarget(encounter, targetSeconds);
        battle.Phase.Events = null;
        if (encounter.Outcome == CombatOutcome.Running && encounter.ElapsedSeconds < targetSeconds)
            AdvanceDuelBoundary(battle, targetSeconds);
    }

    /// <summary>斗法专用自然边界：与 PvE 共用时钟读数和 Buff/胜负 Tag，不进入 PvE 的出手/倒地复活分支。</summary>
    private static bool AdvanceDuelBoundary(DuelBattleComponent battle, double targetSeconds)
    {
        using var measurement = RuntimeInstrumentation.MeasureCurrent("domain.combat.event");
        var encounter = battle.Encounter;
        var naturalBoundary = GetNaturalBoundarySeconds(encounter, out var effectAt);
        if (naturalBoundary > targetSeconds)
        {
            AdvanceEncounterClock(encounter, targetSeconds, null);
            return false;
        }

        AdvanceEncounterClock(encounter, Math.Max(encounter.ElapsedSeconds, naturalBoundary), null);
        FabaoSummons.Expire(encounter);
        if (effectAt <= encounter.ElapsedSeconds + 1e-12)
        {
            battle.Phase.EffectAt = effectAt;
            battle.DispatchCombatPhase<ICombatBuffTickPhase>();
            encounter.DrainDerivedEvents(ref battle.Phase.Events);
            CombatActSystem.InterruptDeadUnits(encounter);
        }

        // 双侧同刻顺序按 seed 奇偶无偏决定先收集侧，同侧保持成员序；到点资格在 Buff 相位以后统一读取。
        var flipTieOrder = (encounter.Seed & 1L) != 0;
        CollectDue(flipTieOrder ? encounter.SideB : encounter.SideA);
        CollectDue(flipTieOrder ? encounter.SideA : encounter.SideB);
        try
        {
            if (battle.Due.Count == 1)
            {
                Resolve(battle.Due[0]);
                battle.Dispatch<IDuelNextDecision>();
            }
            else if (battle.Due.Count > 1)
            {
                ResolveWave(battle);
                battle.Dispatch<IDuelNextDecision>();
            }
            else
            {
                CombatActSystem.InterruptDeadUnits(encounter);
            }
        }
        finally
        {
            battle.Due.Clear();
        }

        encounter.DrainDerivedEvents(ref battle.Phase.Events);
        encounter.Sequence += 1;
        battle.DispatchCombatPhase<ICombatOutcomePhase>();
        return true;

        void CollectDue(IReadOnlyList<CombatantState> side)
        {
            foreach (var unit in side)
                if (FabaoCombat.IsDue(encounter, unit))
                    battle.Due.Add(unit);
        }

        void Resolve(CombatantState unit)
            => battle.Dispatch<IDuelResolveAction>(battle.Entity.World.GetEntity(unit.EntityId)
                ?? throw new InvalidOperationException("斗法单位实体缺失。"));

        void ResolveWave(DuelBattleComponent current)
        {
            var wave = new SimultaneousCombatWave(current.Phase.Events?.Count ?? 0);
            // 先冻结同刻会清掉的吟唱槽；同一张表供全场反复借用，停普攻与输赢侧序无关。
            foreach (var unit in current.Due)
            {
                if (unit.PendingSkillIndex >= 0)
                    (current.CastingAtWaveStart ??= new()).Add(unit, unit.PendingSkillIndex);
                unit.PendingSkillIndex = -1;
            }
            current.PendingWave = wave;
            encounter.DeferAliveCountNotifications = true;
            try
            {
                encounter.ActiveWave = wave;
                try
                {
                    foreach (var unit in current.Due)
                    {
                        wave.BeginActor();
                        Resolve(unit);
                    }
                }
                finally
                {
                    encounter.ActiveWave = null;
                }
                current.Dispatch<IDuelCommitActionWave>();
            }
            finally
            {
                current.PendingWave = null;
                current.CastingAtWaveStart?.Clear();
            }
        }
    }
}

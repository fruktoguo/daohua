using System.Collections.Concurrent;
using System.Runtime.ExceptionServices;
using DaoHua.Ecs.Combat;
using DaoHua.Ecs.Components;
using Domain.Combat;
using Domain.Common;
using YuoCore.Ecs;
using YuoCore.Runtime;

namespace DaoHua.Ecs.Systems;

public sealed partial class CombatEventAdvanceSystem
{
    /// <summary>单次推进的最大自然边界数，用于兜底拦截异常配表导致的无限推进循环。</summary>
    public const int MaxEventsPerAdvance = 100_000;

    /// <summary>开启一场玩家对单敌的遭遇战，并在隔离 ECS 宿主内结算入场反应与首次出手决策。</summary>
    public static CombatEncounterState Start(string encounterId, long seed, CombatantStats player, CombatantStats enemy,
        double playerRespawnSeconds = 0)
        => Start(encounterId, seed, new CombatantTemplate(player), [new CombatantTemplate(enemy)], playerRespawnSeconds);

    /// <summary>开启一场玩家对多敌的遭遇战，并在隔离 ECS 宿主内结算入场反应与首次出手决策。</summary>
    public static CombatEncounterState Start(string encounterId, long seed, CombatantStats player, IReadOnlyList<CombatantTemplate> enemies,
        double playerRespawnSeconds = 0)
        => Start(encounterId, seed, new CombatantTemplate(player), enemies, playerRespawnSeconds);

    /// <summary>开启一场携带技能模板的遭遇战：构造初始战态后在隔离 ECS 宿主内完成第 0 秒反应与首次起手决策。</summary>
    public static CombatEncounterState Start(string encounterId, long seed, CombatantTemplate player, IReadOnlyList<CombatantTemplate> enemies,
        double playerRespawnSeconds = 0)
    {
        var encounter = CombatEncounterState.Create(encounterId, seed, player, enemies, playerRespawnSeconds);
        CombatActSystem.DecideInitialActions(encounter);
        return encounter;
    }

    /// <summary>开启一场包含多友方盟友携带技能模板的遭遇战，并在隔离 ECS 宿主内完成入场反应与首次起手决策。</summary>
    public static CombatEncounterState StartAllied(string encounterId, long seed,
        IReadOnlyList<CombatantTemplate> allies, int selfIndex,
        IReadOnlyList<CombatantTemplate> enemies, double playerRespawnSeconds = 0)
    {
        var encounter = CombatEncounterState.CreateAllied(encounterId, seed, allies, selfIndex, enemies, playerRespawnSeconds);
        CombatActSystem.DecideInitialActions(encounter);
        return encounter;
    }

    /// <summary>已附着的新 PvE 遭遇入场流程：先经 ECS 相位结算第 0 秒入场特质，再决策双方首次出手动作。</summary>
    public static void StartPve(CombatEncounterComponent host)
    {
        var state = host.State;
        if (state.IsSymmetric && state.PoJing is null || state.BattleStartReactionsApplied || state.ElapsedSeconds > 1e-12
            || state.TriggerSink is not EcsCombatTriggerSink)
            throw new InvalidOperationException("PvE 入场要求已挂接且尚未开打的新遭遇。");
        var context = new CombatPhaseContext { Encounter = state };
        var dispatcher = EcsCombatPhaseDispatcher.Instance;
        dispatcher.Dispatch<ICombatPveBattleStartPhase>(host, context);
        dispatcher.Dispatch<ICombatPveInitialActionPhase>(host, context);
    }

    /// <summary>
    /// 查询下一确定性战斗自然边界时刻。返回值不早于当前战斗时钟，也不晚于 <paramref name="targetSeconds"/>。
    /// </summary>
    public static double NextBoundarySeconds(CombatEncounterState encounter, double targetSeconds)
    {
        ArgumentNullException.ThrowIfNull(encounter);
        ValidateTarget(encounter, targetSeconds);
        if (encounter.Outcome != CombatOutcome.Running || encounter.ElapsedSeconds >= targetSeconds)
            return encounter.ElapsedSeconds;

        var next = NaturalNextAttackOrRespawn(encounter);

        var effectAt = NextBuffBoundary(encounter);
        if (effectAt < next) next = effectAt;
        if (!double.IsFinite(next))
            throw new DomainException(DomainErrorCode.InvariantViolation, "战斗攻击时间无效。");
        return Math.Min(next, targetSeconds);
    }

    /// <summary>
    /// 下一出手或复活自然边界：存活盟友与存活敌人的出手时刻取最小；我方全灭倒地窗口内仅等待最早的盟友复活时刻。
    /// </summary>
    private static double NaturalNextAttackOrRespawn(CombatEncounterState encounter)
    {
        var next = double.PositiveInfinity;
        if (encounter.IsAllAlliesDowned)
            return encounter.NextAllyRespawnAtSeconds;
        for (var i = 0; i < encounter.PlayerAllies.Count; i++)
        {
            var ally = encounter.PlayerAllies[i];
            if (ally.IsTimeFrozen) continue;
            if (ally.IsAlive && !FabaoCombat.ActionPaused(ally) && ally.NextAttackAtSeconds < next) next = ally.NextAttackAtSeconds;
            else if (!ally.IsAlive && ally.RespawnAtSeconds < next) next = ally.RespawnAtSeconds;
        }
        for (var i = 0; i < encounter.Enemies.Count; i++)
        {
            var enemy = encounter.Enemies[i];
            if (enemy.IsTimeFrozen) continue;
            if (enemy.IsAlive && !FabaoCombat.ActionPaused(enemy) && enemy.NextAttackAtSeconds < next) next = enemy.NextAttackAtSeconds;
        }
        return next;
    }

    /// <summary>
    /// 只推进单个确定性战斗自然边界（Buff 周期/到期、复活或当前时刻内双方按序出手）。
    /// 若调用方未提供外部 <paramref name="host"/>，自动在隔离 <see cref="YuoFiber"/> 的真实 ECS 世界内挂接实体并执行全量 System Tag，
    /// 推进结束后自动恢复遭遇解绑状态。
    /// </summary>
    public static CombatAdvanceResult AdvanceOneBoundary(CombatEncounterState encounter, double targetSeconds,
        ICombatPhaseDispatcher? dispatcher = null, CombatEncounterComponent? host = null)
    {
        ArgumentNullException.ThrowIfNull(encounter);
        ValidateTarget(encounter, targetSeconds);
        var from = encounter.ElapsedSeconds;
        if (host is not null)
        {
            var resolved = ResolveHostedDispatcher(encounter, dispatcher, host);
            if (encounter.Outcome != CombatOutcome.Running || from >= targetSeconds)
                return EmptyResult(encounter, from, targetSeconds);
            return AdvanceOneBoundaryCore(encounter, targetSeconds, from, resolved, host);
        }

        ValidateDetachedEncounter(encounter);
        if (encounter.Outcome != CombatOutcome.Running || from >= targetSeconds)
            return EmptyResult(encounter, from, targetSeconds);

        var phaseDispatcher = dispatcher ?? EcsCombatPhaseDispatcher.Instance;
        return RunInIsolatedHost(encounter,
            isolatedHost => AdvanceOneBoundaryCore(encounter, targetSeconds, from, phaseDispatcher, isolatedHost));
    }

    /// <summary>
    /// 将战斗状态按事件驱动推进至目标时刻：只跨越实际发生的自然边界，不产生等间隔空跳。
    /// 无外部 <paramref name="host"/> 时自动经隔离 ECS 宿主执行全部相位与触发器 Tag。
    /// </summary>
    /// <param name="encounter">遭遇战状态（就地推进）。</param>
    /// <param name="targetSeconds">目标战斗时钟秒数（不得早于当前已推进时间）。</param>
    /// <param name="dispatcher">可选相位派发器；缺省使用 <see cref="EcsCombatPhaseDispatcher.Instance"/>。</param>
    /// <param name="host">可选外部常驻遭遇宿主组件；传入 <see langword="null"/> 时自动启用隔离 ECS 宿主。</param>
    /// <returns>本段推进的战斗结果：事件列表、终局裁决、序列号以及阵亡/复活时刻。</returns>
    public static CombatAdvanceResult AdvanceTo(CombatEncounterState encounter, double targetSeconds,
        ICombatPhaseDispatcher? dispatcher = null, CombatEncounterComponent? host = null)
        => AdvanceWindow(encounter, targetSeconds, null, dispatcher, host);

    /// <summary>
    /// 按事件驱动推进一段战斗窗口，并在窗口起点及每个自然边界后驱动可选的边界唤醒窗口（消耗品级联与技能条件刷新）。
    /// 无外部 <paramref name="host"/> 时自动在隔离 ECS 宿主内运行完整推进循环，退出时零残留还原状态。
    /// </summary>
    internal static CombatAdvanceResult AdvanceWindow(CombatEncounterState encounter, double targetSeconds,
        CombatBoundaryWakeWindow? wake, ICombatPhaseDispatcher? dispatcher = null, CombatEncounterComponent? host = null)
    {
        ArgumentNullException.ThrowIfNull(encounter);
        ValidateTarget(encounter, targetSeconds);
        var from = encounter.ElapsedSeconds;
        if (host is not null)
        {
            var resolved = ResolveHostedDispatcher(encounter, dispatcher, host);
            return AdvanceWindowCore(encounter, targetSeconds, from, wake, resolved, host);
        }

        ValidateDetachedEncounter(encounter);
        if (encounter.Outcome != CombatOutcome.Running)
            return EmptyResult(encounter, from, targetSeconds);

        var phaseDispatcher = dispatcher ?? EcsCombatPhaseDispatcher.Instance;
        return RunInIsolatedHost(encounter,
            isolatedHost => AdvanceWindowCore(encounter, targetSeconds, from, wake, phaseDispatcher, isolatedHost));
    }

    /// <summary>
    /// 在池化隔离 <see cref="YuoFiber"/> 内临时挂接整场遭遇（宿主实体 + 双方全部单位实体 + <see cref="CombatTriggerSurface"/> + <see cref="EcsCombatTriggerSink"/>）
    /// 并同步执行回调；无论正常返回或抛出异常，均在 <c>finally</c> 中解绑触发器、复位全部单位 <c>EntityId = -1</c> 并强制销毁临时实体。
    /// </summary>
    internal static TResult RunInIsolatedHost<TResult>(CombatEncounterState encounter, Func<CombatEncounterComponent, TResult> action)
    {
        ValidateDetachedEncounter(encounter);
        return IsolatedCombatHostPool.RunEncounter(encounter, action);
    }

    /// <summary>在池化隔离 <see cref="YuoFiber"/> 内临时挂接整场遭遇并同步执行无返回值回调。</summary>
    internal static void RunInIsolatedHost(CombatEncounterState encounter, Action<CombatEncounterComponent> action)
    {
        ValidateDetachedEncounter(encounter);
        IsolatedCombatHostPool.RunEncounter(encounter, host =>
        {
            action(host);
            return 0;
        });
    }

    /// <summary>在池化隔离 <see cref="YuoFiber"/> 内借用单个临时实体执行无遭遇上下文的 ECS Tag（如战外丹药恢复或单点燃烧提交）。</summary>
    internal static TResult RunOnIsolatedEntity<TResult>(Func<YuoEntity, TResult> action)
        => IsolatedCombatHostPool.RunEntity(action);

    private static CombatAdvanceResult AdvanceOneBoundaryCore(CombatEncounterState encounter, double targetSeconds, double from,
        ICombatPhaseDispatcher dispatcher, CombatEncounterComponent host)
    {
        var context = new CombatPhaseContext { Encounter = encounter };
        AdvanceBoundary(encounter, targetSeconds, dispatcher, host, context);
        return new CombatAdvanceResult(encounter.EncounterId, from, encounter.ElapsedSeconds, encounter.Outcome,
            (IReadOnlyList<CombatEvent>?)context.Events ?? [], encounter.Sequence, context.PlayerDeaths, context.PlayerRespawns,
            context.AllyDeaths, context.AllyRespawns);
    }

    private static CombatAdvanceResult AdvanceWindowCore(CombatEncounterState encounter, double targetSeconds, double from,
        CombatBoundaryWakeWindow? wake, ICombatPhaseDispatcher dispatcher, CombatEncounterComponent host)
    {
        var context = new CombatPhaseContext { Encounter = encounter, BoundaryWake = wake };
        if (encounter.Outcome == CombatOutcome.Running)
            DispatchOutcomeAndWake(dispatcher, host, context);
        var eventCount = 0;
        while (encounter.Outcome == CombatOutcome.Running && encounter.ElapsedSeconds < targetSeconds - 1e-12)
        {
            if (++eventCount > MaxEventsPerAdvance)
                throw new DomainException(DomainErrorCode.InvariantViolation, "战斗推进超过最大事件数。");
            if (!AdvanceBoundary(encounter, targetSeconds, dispatcher, host, context)) break;
        }
        return new CombatAdvanceResult(encounter.EncounterId, from, targetSeconds, encounter.Outcome,
            (IReadOnlyList<CombatEvent>?)context.Events ?? [], encounter.Sequence, context.PlayerDeaths, context.PlayerRespawns,
            context.AllyDeaths, context.AllyRespawns);
    }

    private static ICombatPhaseDispatcher ResolveHostedDispatcher(CombatEncounterState encounter,
        ICombatPhaseDispatcher? dispatcher, CombatEncounterComponent host)
    {
        if (!ReferenceEquals(host.State, encounter) || encounter.TriggerSink is not EcsCombatTriggerSink)
            throw new InvalidOperationException("战斗相位宿主与当前遭遇或触发链不一致。");
        if (!encounter.IsSymmetric && !encounter.BattleStartReactionsApplied)
            throw new InvalidOperationException("已挂接的 PvE 遭遇尚未完成入场。");
        return dispatcher ?? EcsCombatPhaseDispatcher.Instance;
    }

    private static void ValidateDetachedEncounter(CombatEncounterState encounter)
    {
        if (encounter.TriggerSink is EcsCombatTriggerSink)
            throw new InvalidOperationException("已挂接战斗缺少战斗相位宿主。");
        if (encounter.HasAnyAttachedEntity)
            throw new InvalidOperationException("已挂接战斗缺少战斗相位宿主与触发链。");
    }

    private static void ValidateTarget(CombatEncounterState encounter, double targetSeconds)
    {
        if (!double.IsFinite(targetSeconds) || targetSeconds < encounter.ElapsedSeconds)
            throw new DomainException(DomainErrorCode.InvalidArgument, "战斗目标时间无效。");
    }

    private static CombatAdvanceResult EmptyResult(CombatEncounterState encounter, double from, double to)
        => new(encounter.EncounterId, from, to, encounter.Outcome, [], encounter.Sequence);

    private static bool AdvanceBoundary(CombatEncounterState encounter, double targetSeconds,
        ICombatPhaseDispatcher dispatcher, CombatEncounterComponent host, CombatPhaseContext context)
    {
        using var measurement = RuntimeInstrumentation.MeasureCurrent("domain.combat.event");
        var naturalBoundary = GetNaturalBoundarySeconds(encounter, out var effectAt);
        // 消耗品「剩余读条时间」阈值跨越唤醒：严格落于当前时钟与下一自然边界之间时插入消耗品唤醒相位，
        // 不推进战斗随机流与 Sequence，未配置该条件时快速返回 +∞ 零影响。
        if (context.BoundaryWake is not null)
        {
            var castingWake = context.BoundaryWake.NextConsumableCastingWakeSeconds(encounter);
            if (castingWake > encounter.ElapsedSeconds + 1e-9
                && castingWake < naturalBoundary - 1e-9
                && castingWake <= targetSeconds + 1e-12)
            {
                AdvanceEncounterClock(encounter, Math.Min(castingWake, targetSeconds), context.BoundaryWake);
                dispatcher.Dispatch<ICombatBoundaryWakePhase>(host, context);
                encounter.DrainDerivedEvents(ref context.Events);
                dispatcher.Dispatch<ICombatOutcomePhase>(host, context);
                return true;
            }
        }
        if (naturalBoundary > targetSeconds)
        {
            AdvanceEncounterClock(encounter, targetSeconds, context.BoundaryWake);
            return false;
        }

        // 即使浮点差值小于容差也必须写入边界原值，避免 5 秒回复网格在浮点尾差处重复命中同一边界。
        AdvanceEncounterClock(encounter, Math.Max(encounter.ElapsedSeconds, naturalBoundary), context.BoundaryWake);

        FabaoSummons.Expire(encounter);
        if (effectAt <= encounter.ElapsedSeconds + 1e-12)
        {
            context.EffectAt = effectAt;
            dispatcher.Dispatch<ICombatBuffTickPhase>(host, context);
            encounter.DrainDerivedEvents(ref context.Events);
            if (encounter.IsSymmetric)
            {
                CombatActSystem.InterruptDeadUnits(encounter);
            }
            else
            {
                // 周期跳点刚击杀的敌方立即中断吟唱，防止同边界起身的复活盟友 FoldFacts 误将其视作仍在读条；
                // 新阵亡可复活盟友留待下方倒地相位登记后再统一中断，不破坏倒地记账与全场打断语义。
                for (var i = 0; i < encounter.Enemies.Count; i++)
                {
                    var enemy = encounter.Enemies[i];
                    if (!enemy.IsAlive && CombatActSystem.HasPendingCastOrChannel(enemy))
                        CombatActSystem.InterruptCast(enemy);
                }
            }
        }

        // 先结算到点的倒地盟友复活；策略门禁未通过时把复活截止点顺延到下次复检时刻，防止自然边界停留在过去造成空转。
        var allyCount = encounter.PlayerAllies.Count;
        for (var pass = 0; pass < allyCount; pass++)
        {
            var revivedInPass = false;
            for (var i = 0; i < allyCount; i++)
            {
                var ally = encounter.PlayerAllies[i];
                if (ally.IsAlive || !double.IsFinite(ally.RespawnAtSeconds)
                    || ally.RespawnAtSeconds > encounter.ElapsedSeconds + 1e-12) continue;
                if (!encounter.CanRespawn(i, out _)) continue;
                ally.RespawnWaitingUntilSeconds = double.PositiveInfinity;
                context.AllyIndex = i;
                context.Ally = ally;
                context.BoundaryWake?.FoldFacts(encounter);
                dispatcher.Dispatch<ICombatAllyRespawnPhase>(host, context);
                context.BoundaryActed = true;
                revivedInPass = true;
            }
            if (!revivedInPass) break;
        }
        for (var i = 0; i < allyCount; i++)
        {
            var ally = encounter.PlayerAllies[i];
            if (ally.IsAlive || !double.IsFinite(ally.RespawnAtSeconds)
                || ally.RespawnAtSeconds > encounter.ElapsedSeconds + 1e-12) continue;
            if (!encounter.CanRespawn(i, out var retryAtSeconds))
            {
                ally.RespawnAtSeconds = Math.Max(retryAtSeconds, ally.RespawnAtSeconds);
                ally.RespawnWaitingUntilSeconds = ally.RespawnAtSeconds;
            }
        }
        context.AllyIndex = -1;
        context.Ally = null;

        // 对称模式（PVP 斗法）：双翼平等收集本刻全部到点存活单位，单名直接结算，多名进入同刻同时生效波次。
        if (encounter.IsSymmetric)
        {
            var dueUnits = new List<CombatantState>(encounter.SideA.Count + encounter.SideB.Count);
            var flipTieOrder = (encounter.Seed & 1L) != 0;
            var firstSide = flipTieOrder ? encounter.SideB : encounter.SideA;
            var secondSide = flipTieOrder ? encounter.SideA : encounter.SideB;
            for (var i = 0; i < firstSide.Count; i++)
                if (FabaoCombat.IsDue(encounter, firstSide[i]))
                    dueUnits.Add(firstSide[i]);
            for (var i = 0; i < secondSide.Count; i++)
                if (FabaoCombat.IsDue(encounter, secondSide[i]))
                    dueUnits.Add(secondSide[i]);

            if (dueUnits.Count == 1)
                CombatActSystem.ResolveSymmetricSingle(encounter, dueUnits[0], ref context.Events);
            else if (dueUnits.Count > 1)
                CombatActSystem.ResolveSymmetricWave(encounter, dueUnits, ref context.Events);
            else
                CombatActSystem.InterruptDeadUnits(encounter);
        }
        else
        {
            // PvE 全灭倒地等待窗口内跳过友敌出手，但仍对本拍新阵亡（如死于周期跳点）的可复活盟友执行倒地登记。
            if (!encounter.IsAllAlliesDowned)
            {
                for (var i = 0; i < encounter.PlayerAllies.Count; i++)
                {
                    var ally = encounter.PlayerAllies[i];
                    if (FabaoCombat.IsDue(encounter, ally))
                    {
                        context.AllyIndex = i;
                        context.Ally = ally;
                        dispatcher.Dispatch<ICombatAllyActPhase>(host, context);
                        context.BoundaryActed = true;
                        if (ally.IsAlive)
                        {
                            context.BoundaryWake?.FoldFacts(encounter);
                            dispatcher.Dispatch<ICombatPveNextActionPhase>(host, context);
                        }
                        else
                            CombatActSystem.InterruptCast(ally);
                    }
                }
                context.AllyIndex = -1;
                context.Ally = null;
                for (var i = 0; i < encounter.Enemies.Count; i++)
                {
                    var enemy = encounter.Enemies[i];
                    if (FabaoCombat.IsDue(encounter, enemy))
                    {
                        context.EnemyIndex = i;
                        context.Enemy = enemy;
                        dispatcher.Dispatch<ICombatEnemyActPhase>(host, context);
                        context.BoundaryActed = true;
                        if (enemy.IsAlive)
                        {
                            context.BoundaryWake?.FoldFacts(encounter);
                            dispatcher.Dispatch<ICombatPveNextActionPhase>(host, context);
                        }
                        else
                            CombatActSystem.InterruptCast(enemy);
                    }
                }
                context.EnemyIndex = -1;
                context.Enemy = null;
            }

            // 倒地登记：本边界新阵亡且允许原地复活的盟友逐个进入倒地相位。
            for (var i = 0; i < encounter.PlayerAllies.Count; i++)
            {
                var ally = encounter.PlayerAllies[i];
                if (ally.IsSummon || ally.IsAlive || double.IsFinite(ally.RespawnAtSeconds)
                    || encounter.PlayerRespawnSeconds <= 0) continue;
                if (ally.FabaoItemId.Length > 0) FabaoCombat.Stop(ally);
                ally.RemoveBuffsWhere(static b => b.BuffId == "action.replan");
                context.AllyIndex = i;
                context.Ally = ally;
                dispatcher.Dispatch<ICombatAllyDownedPhase>(host, context);
            }
            context.AllyIndex = -1;
            context.Ally = null;
            // 团灭即败遭遇（PlayerRespawnSeconds <= 0）中单名倒地盟友与新阵亡敌怪统一清理吟唱/引导状态。
            CombatActSystem.InterruptDeadUnits(encounter);
        }

        encounter.DrainDerivedEvents(ref context.Events);
        encounter.Sequence += 1;
        DispatchOutcomeAndWake(dispatcher, host, context);
        encounter.DrainDerivedEvents(ref context.Events);
        return true;
    }

    private static void DispatchOutcomeAndWake(ICombatPhaseDispatcher dispatcher, CombatEncounterComponent host,
        CombatPhaseContext context)
    {
        dispatcher.Dispatch<ICombatOutcomePhase>(host, context);
        if (context.BoundaryWake is not null) dispatcher.Dispatch<ICombatBoundaryWakePhase>(host, context);
    }

    private static double GetNaturalBoundarySeconds(CombatEncounterState encounter, out double effectAt)
    {
        var next = NaturalNextAttackOrRespawn(encounter);

        effectAt = NextBuffBoundary(encounter);
        if (effectAt < next) next = effectAt;
        if (!double.IsFinite(next))
            throw new DomainException(DomainErrorCode.InvariantViolation, "战斗攻击时间无效。");
        return next;
    }

    /// <summary>计算最近的战内效果边界：全体单位 Buff 最早到期时刻，以及按需叠加的 5 秒回复网格与 1 秒周期网格。</summary>
    private static double NextBuffBoundary(CombatEncounterState encounter)
    {
        var next = encounter.PoJing is { } gate ? PoJingCombat.NextBoundary(gate) : double.PositiveInfinity;
        var regenPending = false;
        var threatTickPending = false;
        // 按友方成员序、敌方下标顺序扫描全部单位；最小值求值无平局歧义。
        for (var i = 0; i < encounter.PlayerAllies.Count; i++)
            ScanBuffUnit(encounter.PlayerAllies[i], encounter.ElapsedSeconds, ref next, ref regenPending, ref threatTickPending);
        for (var i = 0; i < encounter.Enemies.Count; i++)
            ScanBuffUnit(encounter.Enemies[i], encounter.ElapsedSeconds, ref next, ref regenPending, ref threatTickPending);
        if (encounter.TribulationTrial is { } trial)
        {
            if (trial.PeriodicTrueDamageEvery5Seconds > 0) regenPending = true;
            if (trial.GainJileiEvery10Seconds
                || trial.PlayerCurrentHpMirrorDrainPerSecondRatio > 0
                || trial.PlayerCurrentMpMirrorDrainPerSecondRatio > 0)
                threatTickPending = true;
        }
        if (regenPending)
            next = Math.Min(next, (Math.Floor(encounter.ElapsedSeconds / Systems.CombatBuffTickSystem.TickSeconds) + 1) * Systems.CombatBuffTickSystem.TickSeconds);
        if (threatTickPending)
            next = Math.Min(next, (Math.Floor(encounter.ElapsedSeconds / Systems.CombatBuffTickSystem.ThreatTickSeconds) + 1) * Systems.CombatBuffTickSystem.ThreatTickSeconds);
        return next;
    }

    /// <summary>推进遭遇战斗时钟，并同步顺延处于通用时间冻结状态单位的全部倒计时、冷却与非冻结 Buff 到期点。</summary>
    private static void AdvanceEncounterClock(CombatEncounterState encounter, double nextElapsed, CombatBoundaryWakeWindow? wake)
    {
        var prev = encounter.ElapsedSeconds;
        var dt = nextElapsed - prev;
        encounter.ElapsedSeconds = nextElapsed;
        if (dt <= 0) return;
        for (var i = 0; i < encounter.PlayerAllies.Count; i++)
        {
            var unit = encounter.PlayerAllies[i];
            if (!unit.IsTimeFrozen)
            {
                if (FabaoCombat.ActionPaused(unit)) unit.NextAttackAtSeconds += dt;
                continue;
            }
            unit.ShiftTimersForTimeFreeze(prev, dt);
            if (unit.IsSummon) continue;
            if (i == 0 && encounter.PoJing is { SelfMedicine: { } medicine } trial)
                encounter.PoJing = trial with { SelfMedicine = PoJingMedicineRules.Shift(medicine, dt) };
            wake?.ShiftFrozenPlayerConsumableCooldowns(dt, allyIndex: i, isSelf: i == encounter.SelfIndex);
        }
        for (var i = 0; i < encounter.Enemies.Count; i++)
        {
            var unit = encounter.Enemies[i];
            if (unit.IsTimeFrozen)
            {
                unit.ShiftTimersForTimeFreeze(prev, dt);
                if (i == 0 && encounter.PoJing is { Medicine: { } medicine } trial)
                    encounter.PoJing = trial with { Medicine = PoJingMedicineRules.Shift(medicine, dt) };
            }
            else if (FabaoCombat.ActionPaused(unit)) unit.NextAttackAtSeconds += dt;
        }
    }

    private static void ScanBuffUnit(CombatantState unit, double elapsedSeconds, ref double next, ref bool regenPending, ref bool threatTickPending)
    {
        if (unit.IsAlive && unit.SummonExpiresAtSeconds > 0) next = Math.Min(next, unit.SummonExpiresAtSeconds);
        var buffs = unit.Buffs;
        // 通用单位级时间冻结（如「归寂」）：暂停该单位全部周期与非冻结 Buff 到期，仅监听冻结 Buff 本身的解除边界。
        if (unit.IsTimeFrozen)
        {
            for (var i = 0; i < buffs.Count; i++)
            {
                if (buffs[i].EffectValue(BuffEffectChannel.FreezeUnitClock) > 0 && buffs[i].ExpiresAtSeconds < next)
                    next = buffs[i].ExpiresAtSeconds;
            }
            return;
        }
        if (unit.IsAlive && unit.FabaoItemId.Length > 0) threatTickPending = true;
        if (unit.Stats.HpRegen != 0 || unit.Stats.MpRegen != 0) regenPending = true;
        if (buffs.Count > 0)
        {
            if (unit.BuffRegenTickPending) regenPending = true;
            if (unit.BuffSecondTickPending) threatTickPending = true;
            for (var i = 0; i < buffs.Count; i++)
                if (buffs[i].ExpiresAtSeconds < next) next = buffs[i].ExpiresAtSeconds;
        }
        if (!regenPending && (buffs.Count > 0 || unit.ExternalBuffStacks is not null)
            && (unit.BuffStacks("formation.tianlei") > 0
                || unit.BuffStacks("formation.xuesha") > 0
                || unit.BuffStacks("formation.gengjin") > 0
                || unit.BuffStacks("formation.fentian") > 0
                || unit.BuffStacks("formation.zhenyue") > 0))
            regenPending = true;
        if (!regenPending && CombatTraitRules.ContainsTrait(unit.Stats.Traits, CombatTraitRules.XueqihuadunTraitId))
            regenPending = true;
        if (!threatTickPending && CombatTraitRules.ContainsTrait(unit.Stats.Traits, CombatTraitRules.YangjianshuTraitId))
            threatTickPending = true;
        if (unit.IsAlive && !unit.StarfallTriggered
            && elapsedSeconds < CombatEquipmentRules.XingyunTriggerAtSeconds - 1e-9
            && (unit.Stats.EquipmentPassives & EquipmentPassives.Xingyun) != 0
            && CombatEquipmentRules.XingyunTriggerAtSeconds < next)
            next = CombatEquipmentRules.XingyunTriggerAtSeconds;
    }

    /// <summary>
    /// 隔离 ECS 宿主复用池：为无外部持久化世界上下文的战斗推进提供真实 <see cref="YuoFiber"/> 与 <see cref="YuoWorld"/> 执行环境。
    /// 借用期独占一个隔离 Fiber，支持多线程并发与同线程嵌套重入；每次调用结束强制销毁全部临时实体并校验世界纯净后才归还复用。
    /// </summary>
    private static class IsolatedCombatHostPool
    {
        private static readonly int MaxPooledFibers = Math.Max(4, Environment.ProcessorCount * 2);
        private static readonly ConcurrentStack<IsolatedFiberLease> Pool = new();
        private static int _pooledCount;

        internal static TResult RunEncounter<TResult>(CombatEncounterState encounter, Func<CombatEncounterComponent, TResult> action)
        {
            return ExecuteOnIsolatedFiber(fiber =>
            {
                var world = fiber.World;
                var hostEntity = new YuoEntity(world) { EntityName = "isolated:encounter" };
                var actors = new List<YuoEntity>(encounter.PlayerAllies.Count + encounter.Enemies.Count);
                try
                {
                    var phaseHost = hostEntity.AddComponent<CombatEncounterComponent>();
                    phaseHost.State = encounter;
                    phaseHost.EncounterId = encounter.EncounterId;
                    phaseHost.Seed = encounter.Seed;
                    AttachSide(world, actors, encounter.PlayerAllies);
                    AttachSide(world, actors, encounter.Enemies);
                    encounter.TriggerSink = new EcsCombatTriggerSink(phaseHost);
                    return action(phaseHost);
                }
                finally
                {
                    encounter.TriggerSink = null;
                    encounter.PendingTriggers.Clear();
                    for (var i = 0; i < actors.Count; i++)
                    {
                        var actor = actors[i];
                        if (actor.GetComponent<CombatantComponent>()?.State is { } unit) unit.EntityId = -1;
                        if (actor.GetComponent<CombatTriggerInboxComponent>() is { } inbox) inbox.Trigger = null;
                        YuoWorld.DestroyEntityForce(actor);
                    }
                    // 若挂接中途发生异常，兜底确保两翼所有单位的实体编号全部复位。
                    ResetUnitEntityIds(encounter.PlayerAllies);
                    ResetUnitEntityIds(encounter.Enemies);
                    YuoWorld.DestroyEntityForce(hostEntity);
                }
            });
        }

        internal static TResult RunEntity<TResult>(Func<YuoEntity, TResult> action)
        {
            return ExecuteOnIsolatedFiber(fiber =>
            {
                var entity = new YuoEntity(fiber.World) { EntityName = "isolated:ephemeral" };
                try
                {
                    return action(entity);
                }
                finally
                {
                    YuoWorld.DestroyEntityForce(entity);
                }
            });
        }

        private static void AttachSide(YuoWorld world, List<YuoEntity> actors, IReadOnlyList<CombatantState> units)
        {
            for (var i = 0; i < units.Count; i++)
            {
                var unit = units[i];
                var actor = new YuoEntity(world) { EntityName = $"isolated:{unit.Id}" };
                actors.Add(actor);
                var combatant = actor.AddComponent<CombatantComponent>();
                combatant.State = unit;
                combatant.IsPlayer = unit.Kind == CombatantKind.Player;
                CombatTriggerSurface.Attach(actor, unit);
            }
        }

        private static void ResetUnitEntityIds(IReadOnlyList<CombatantState> units)
        {
            for (var i = 0; i < units.Count; i++)
                units[i].EntityId = -1;
        }

        private static TResult ExecuteOnIsolatedFiber<TResult>(Func<YuoFiber, TResult> work)
        {
            // 进入进程级 System 异常直抛租约，确保无 EcsWorldShard 存活时业务 System 异常也不被内核静默吞并。
            EcsWorldShard.EnterCloseSystemTry();
            IsolatedFiberLease? lease = null;
            var healthy = false;
            try
            {
                lease = Rent();
                var result = lease.RunSync(work);
                healthy = lease.IsClean;
                return result;
            }
            catch
            {
                healthy = lease is { IsClean: true };
                throw;
            }
            finally
            {
                if (lease is not null) ReturnOrDispose(lease, healthy);
                EcsWorldShard.ExitCloseSystemTry();
            }
        }

        private static IsolatedFiberLease Rent()
        {
            if (Pool.TryPop(out var lease))
            {
                Interlocked.Decrement(ref _pooledCount);
                return lease;
            }
            return new IsolatedFiberLease();
        }

        private static void ReturnOrDispose(IsolatedFiberLease lease, bool healthy)
        {
            if (healthy && Interlocked.Increment(ref _pooledCount) <= MaxPooledFibers)
            {
                Pool.Push(lease);
                return;
            }
            if (healthy) Interlocked.Decrement(ref _pooledCount);
            lease.Dispose();
        }

        /// <summary>单个隔离 <see cref="YuoFiber"/> 租约，拥有独立非默认 <see cref="YuoWorld"/>。</summary>
        private sealed class IsolatedFiberLease : IDisposable
        {
            private readonly YuoFiberManager _manager = new();
            private readonly YuoFiber _fiber;
            private readonly int _baselineEntityCount;

            internal IsolatedFiberLease()
            {
                _fiber = _manager.CreateFiber("combat-isolated", setWorldAsDefault: false);
                _baselineEntityCount = _fiber.World.Entities.Count;
            }

            /// <summary>校验该隔离世界未残留任何临时业务实体且邮箱已清空，确保安全复用。</summary>
            internal bool IsClean => !_fiber.IsDisposed
                && _fiber.PendingMessageCount == 0
                && _fiber.World.Entities.Count == _baselineEntityCount;

            internal TResult RunSync<TResult>(Func<YuoFiber, TResult> action)
            {
                TResult? result = default;
                ExceptionDispatchInfo? failure = null;
                // 通过 PostAsync + DrainMailboxAsync 在隔离 Fiber 所有权下同步执行，无 TaskCompletionSource 分配并精确复原异常堆栈。
                var post = _fiber.PostAsync(owner =>
                {
                    try { result = action(owner); }
                    catch (Exception ex) { failure = ExceptionDispatchInfo.Capture(ex); }
                });
                if (!post.IsCompletedSuccessfully)
                    post.AsTask().GetAwaiter().GetResult();
                var drain = _fiber.DrainMailboxAsync();
                if (!drain.IsCompletedSuccessfully)
                    drain.AsTask().GetAwaiter().GetResult();
                // 隔离世界不推进 World.Update()，归还前兜底清理已销毁组件的残留启动项。
                _fiber.World.PurgeDisposedStartComponents();
                failure?.Throw();
                return result!;
            }

            public void Dispose() => _manager.Dispose();
        }
    }
}

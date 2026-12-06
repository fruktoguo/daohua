using DaoHua.Ecs.Combat;
using DaoHua.Ecs.Components;
using Domain.Common;
using Domain.Combat;

namespace DaoHua.Ecs.Systems;

public sealed partial class CombatEventAdvanceSystem
{
    /// <summary>单次推进的最大自然边界数，限制异常配表导致的无限循环。</summary>
    public const int MaxEventsPerAdvance = 100_000;

    /// <summary>开启一场玩家对单敌的遭遇战：纯创建后立即决策各单位首次出手。</summary>
    public static CombatEncounterState Start(string encounterId, long seed, CombatantStats player, CombatantStats enemy,
        double playerRespawnSeconds = 0)
        => Start(encounterId, seed, new CombatantTemplate(player), [new CombatantTemplate(enemy)], playerRespawnSeconds);

    /// <summary>开启一场多敌方单位的战斗遭遇。</summary>
    public static CombatEncounterState Start(string encounterId, long seed, CombatantStats player, IReadOnlyList<CombatantTemplate> enemies,
        double playerRespawnSeconds = 0)
        => Start(encounterId, seed, new CombatantTemplate(player), enemies, playerRespawnSeconds);

    /// <summary>开启一场玩家方携带技能模板的遭遇（斗法剧本双方镜像同构）。</summary>
    public static CombatEncounterState Start(string encounterId, long seed, CombatantTemplate player, IReadOnlyList<CombatantTemplate> enemies,
        double playerRespawnSeconds = 0)
    {
        var encounter = CombatEncounterState.Create(encounterId, seed, player, enemies, playerRespawnSeconds);
        // 开战即决策各单位首次出手：可放技能直接进入吟唱，否则按普攻周期蓄势。
        CombatActSystem.DecideInitialActions(encounter);
        return encounter;
    }

    /// <summary>开启一场包含多友方盟友携带技能模板的遭遇战。</summary>
    public static CombatEncounterState StartAllied(string encounterId, long seed,
        IReadOnlyList<CombatantTemplate> allies, int selfIndex,
        IReadOnlyList<CombatantTemplate> enemies, double playerRespawnSeconds = 0)
    {
        var encounter = CombatEncounterState.CreateAllied(encounterId, seed, allies, selfIndex, enemies, playerRespawnSeconds);
        CombatActSystem.DecideInitialActions(encounter);
        return encounter;
    }

    /// <summary>已附着的新 PvE 遭遇先结算零秒特质，再执行首次起手；恢复的遭遇只能从自然边界推进。</summary>
    public static void StartPve(CombatEncounterComponent host)
    {
        var state = host.State;
        if (state.IsSymmetric || state.BattleStartReactionsApplied || state.ElapsedSeconds > 1e-12
            || state.TriggerSink is not EcsCombatTriggerSink)
            throw new InvalidOperationException("PvE 入场要求已挂接且尚未开打的新遭遇。");
        var context = new CombatPhaseContext { Encounter = state };
        var dispatcher = EcsCombatPhaseDispatcher.Instance;
        dispatcher.Dispatch<ICombatPveBattleStartPhase>(host, context);
        dispatcher.Dispatch<ICombatPveInitialActionPhase>(host, context);
    }

    /// <summary>
    /// 查询下一确定性战斗边界。返回值不会早于当前战斗时钟，也不会晚于 targetSeconds。
    /// ECS 宿主可用它把一帧拆成离散边界；现行 OOP 调用仍应使用 <see cref="AdvanceTo"/>。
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
    /// 下一出手/复活自然边界：存活盟友与存活敌人的出手时刻取最小；全灭倒地窗口内只等待
    /// 最早的盟友复活截止点（敌方无可打目标不出手），与单人倒地口径逐位一致。
    /// </summary>
    private static double NaturalNextAttackOrRespawn(CombatEncounterState encounter)
    {
        var next = double.PositiveInfinity;
        if (encounter.IsAllAlliesDowned)
            return encounter.NextAllyRespawnAtSeconds;
        for (var i = 0; i < encounter.PlayerAllies.Count; i++)
        {
            var ally = encounter.PlayerAllies[i];
            if (ally.IsAlive && ally.NextAttackAtSeconds < next) next = ally.NextAttackAtSeconds;
            else if (!ally.IsAlive && ally.RespawnAtSeconds < next) next = ally.RespawnAtSeconds;
        }
        for (var i = 0; i < encounter.Enemies.Count; i++)
        {
            var enemy = encounter.Enemies[i];
            if (enemy.IsAlive && enemy.NextAttackAtSeconds < next) next = enemy.NextAttackAtSeconds;
        }
        return next;
    }

    /// <summary>
    /// 只推进一个确定性战斗边界：Buff 到期/回复、复活或一个时刻内双方按既有顺序的出手。
    /// 不复制伤害公式，也不改变随机流；返回结果的事件列表只包含本边界产生的事件。
    /// 当目标时间早于下一边界时只推进战斗时钟，不产生事件。
    /// </summary>
    public static CombatAdvanceResult AdvanceOneBoundary(CombatEncounterState encounter, double targetSeconds,
        ICombatPhaseDispatcher? dispatcher = null, CombatEncounterComponent? host = null)
    {
        ArgumentNullException.ThrowIfNull(encounter);
        ValidateTarget(encounter, targetSeconds);
        dispatcher = ResolvePhaseDispatcher(encounter, dispatcher, host);
        var from = encounter.ElapsedSeconds;
        if (encounter.Outcome != CombatOutcome.Running || from >= targetSeconds)
            return EmptyResult(encounter, from, targetSeconds);

        var context = new CombatPhaseContext { Encounter = encounter };
        AdvanceBoundary(encounter, targetSeconds, dispatcher, host, context);
        return new CombatAdvanceResult(encounter.EncounterId, from, encounter.ElapsedSeconds, encounter.Outcome,
            (IReadOnlyList<CombatEvent>?)context.Events ?? [], encounter.Sequence, context.PlayerDeaths, context.PlayerRespawns,
            context.AllyDeaths, context.AllyRespawns);
    }

    /// <summary>
    /// 将战斗状态按事件驱动推进至目标时刻：只跨过双方出手时刻，不产生等间隔时间片。
    /// </summary>
    /// <param name="encounter">遭遇战状态（就地推进）。</param>
    /// <param name="targetSeconds">目标战斗时钟秒数（不得早于当前已推进时间）。</param>
    /// <returns>本段推进的战斗帧：事件明细、终局裁决与序列号。</returns>
    public static CombatAdvanceResult AdvanceTo(CombatEncounterState encounter, double targetSeconds,
        ICombatPhaseDispatcher? dispatcher = null, CombatEncounterComponent? host = null)
        => AdvanceWindow(encounter, targetSeconds, null, dispatcher, host);

    internal static CombatAdvanceResult AdvanceWindow(CombatEncounterState encounter, double targetSeconds,
        CombatBoundaryWakeWindow? wake, ICombatPhaseDispatcher? dispatcher = null, CombatEncounterComponent? host = null)
    {
        ArgumentNullException.ThrowIfNull(encounter);
        ValidateTarget(encounter, targetSeconds);
        var from = encounter.ElapsedSeconds;
        dispatcher = ResolvePhaseDispatcher(encounter, dispatcher, host);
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

    private static ICombatPhaseDispatcher ResolvePhaseDispatcher(CombatEncounterState encounter,
        ICombatPhaseDispatcher? dispatcher, CombatEncounterComponent? host)
    {
        if (host is null)
        {
            if (encounter.TriggerSink is EcsCombatTriggerSink)
                throw new InvalidOperationException("已挂接战斗缺少战斗相位宿主。");
            return dispatcher ?? InlineCombatPhaseDispatcher.Instance;
        }
        if (!ReferenceEquals(host.State, encounter) || encounter.TriggerSink is not EcsCombatTriggerSink)
            throw new InvalidOperationException("战斗相位宿主与当前遭遇或触发链不一致。");
        if (!encounter.IsSymmetric && !encounter.BattleStartReactionsApplied)
            throw new InvalidOperationException("已挂接的 PvE 遭遇尚未完成入场。");
        return dispatcher ?? EcsCombatPhaseDispatcher.Instance;
    }

    private static void ValidateTarget(CombatEncounterState encounter, double targetSeconds)
    {
        if (!double.IsFinite(targetSeconds) || targetSeconds < encounter.ElapsedSeconds)
            throw new DomainException(DomainErrorCode.InvalidArgument, "战斗目标时间无效。");
    }

    private static CombatAdvanceResult EmptyResult(CombatEncounterState encounter, double from, double to)
        => new(encounter.EncounterId, from, to, encounter.Outcome, [], encounter.Sequence);

    private static bool AdvanceBoundary(CombatEncounterState encounter, double targetSeconds,
        ICombatPhaseDispatcher dispatcher, CombatEncounterComponent? host, CombatPhaseContext context)
    {
        using var measurement = RuntimeInstrumentation.MeasureCurrent("domain.combat.event");
        var naturalBoundary = GetNaturalBoundarySeconds(encounter, out var effectAt);
        if (naturalBoundary > targetSeconds)
        {
            encounter.ElapsedSeconds = targetSeconds;
            return false;
        }

        // 与原 AdvanceTo 完全一致：即使浮点差值小于容差，也必须写入边界原值，
        // 否则 5 秒回复网格在 9.999999999999991 等表示下会重复命中同一边界。
        encounter.ElapsedSeconds = Math.Max(encounter.ElapsedSeconds, naturalBoundary);

        if (effectAt <= encounter.ElapsedSeconds + 1e-12)
        {
            context.EffectAt = effectAt;
            dispatcher.Dispatch<ICombatBuffTickPhase>(host, context);
        }

        // 倒地复活先结算：到点的盟友起身；单人路径等价于 IsPlayerDowned 分支的复活派发。
        // 门禁未过（复活策略条件不成立）时把截止点推到下次判定时刻，绝不留在过去——
        // 否则自然边界恒等于同一过期值，AdvanceTo 在一帧内空转到事件上限。
        for (var i = 0; i < encounter.PlayerAllies.Count; i++)
        {
            var ally = encounter.PlayerAllies[i];
            if (ally.IsAlive || !double.IsFinite(ally.RespawnAtSeconds)
                || ally.RespawnAtSeconds > encounter.ElapsedSeconds + 1e-12) continue;
            if (!encounter.CanRespawn(i, out var retryAtSeconds))
            {
                ally.RespawnAtSeconds = Math.Max(retryAtSeconds, ally.RespawnAtSeconds);
                ally.RespawnWaitingUntilSeconds = ally.RespawnAtSeconds;
                continue;
            }
            ally.RespawnWaitingUntilSeconds = double.PositiveInfinity;
            context.AllyIndex = i;
            context.Ally = ally;
            dispatcher.Dispatch<ICombatAllyRespawnPhase>(host, context);
            context.BoundaryActed = true;
        }
        context.AllyIndex = -1;
        context.Ally = null;

        // 对称模式（PVP 斗法）：双方阵营平等收集本刻所有到点存活单位，单名直接结算，≥2 名进入同刻同时生效波次。
        if (encounter.IsSymmetric)
        {
            var dueUnits = new List<CombatantState>(encounter.SideA.Count + encounter.SideB.Count);
            var flipTieOrder = (encounter.Seed & 1L) != 0;
            var firstSide = flipTieOrder ? encounter.SideB : encounter.SideA;
            var secondSide = flipTieOrder ? encounter.SideA : encounter.SideB;
            for (var i = 0; i < firstSide.Count; i++)
                if (firstSide[i].IsAlive && firstSide[i].NextAttackAtSeconds <= encounter.ElapsedSeconds + 1e-12)
                    dueUnits.Add(firstSide[i]);
            for (var i = 0; i < secondSide.Count; i++)
                if (secondSide[i].IsAlive && secondSide[i].NextAttackAtSeconds <= encounter.ElapsedSeconds + 1e-12)
                    dueUnits.Add(secondSide[i]);

            if (dueUnits.Count == 1)
                CombatActSystem.ResolveSymmetricSingle(encounter, dueUnits[0], ref context.Events);
            else if (dueUnits.Count > 1)
                CombatActSystem.ResolveSymmetricWave(encounter, dueUnits, ref context.Events);
        }
        // 全灭倒地窗口内全场冻结：存活盟友出手、敌方出手与倒地登记全部跳过（单人口径延续）。
        else if (!encounter.IsAllAlliesDowned)
        {
            for (var i = 0; i < encounter.PlayerAllies.Count; i++)
            {
                var ally = encounter.PlayerAllies[i];
                if (ally.IsAlive && ally.NextAttackAtSeconds <= encounter.ElapsedSeconds + 1e-12)
                {
                    context.AllyIndex = i;
                    context.Ally = ally;
                    dispatcher.Dispatch<ICombatAllyActPhase>(host, context);
                    context.BoundaryActed = true;
                    dispatcher.Dispatch<ICombatPveNextActionPhase>(host, context);
                }
            }
            context.AllyIndex = -1;
            context.Ally = null;
            for (var i = 0; i < encounter.Enemies.Count; i++)
            {
                var enemy = encounter.Enemies[i];
                if (enemy.IsAlive && enemy.NextAttackAtSeconds <= encounter.ElapsedSeconds + 1e-12)
                {
                    context.EnemyIndex = i;
                    context.Enemy = enemy;
                    dispatcher.Dispatch<ICombatEnemyActPhase>(host, context);
                    context.BoundaryActed = true;
                    dispatcher.Dispatch<ICombatPveNextActionPhase>(host, context);
                }
            }
            context.EnemyIndex = -1;
            context.Enemy = null;

            // 倒地登记：本边界阵亡且尚未记账的盟友逐个进入倒地相位（仅原地复活遭遇可达）。
            for (var i = 0; i < encounter.PlayerAllies.Count; i++)
            {
                var ally = encounter.PlayerAllies[i];
                if (ally.IsAlive || double.IsFinite(ally.RespawnAtSeconds)
                    || encounter.PlayerRespawnSeconds <= 0) continue;
                context.AllyIndex = i;
                context.Ally = ally;
                dispatcher.Dispatch<ICombatAllyDownedPhase>(host, context);
            }
            context.AllyIndex = -1;
            context.Ally = null;
        }

        encounter.Sequence += 1;
        DispatchOutcomeAndWake(dispatcher, host, context);
        return true;
    }

    private static void DispatchOutcomeAndWake(ICombatPhaseDispatcher dispatcher, CombatEncounterComponent? host,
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

    /// <summary>最近的战内效果边界：全体单位 Buff 的最早到期时刻；存在回复类通道时叠加 5 秒结算网格、存在每秒通道时叠加 1 秒结算网格。</summary>
    private static double NextBuffBoundary(CombatEncounterState encounter)
    {
        var next = double.PositiveInfinity;
        var regenPending = false;
        var threatTickPending = false;
        // 扫描顺序与原 Prepend(player) 一致：先全体盟友（成员序）后敌人；min 求值无平局歧义。
        for (var i = 0; i < encounter.PlayerAllies.Count; i++)
            ScanBuffUnit(encounter.PlayerAllies[i], encounter.ElapsedSeconds, ref next, ref regenPending, ref threatTickPending);
        for (var i = 0; i < encounter.Enemies.Count; i++)
            ScanBuffUnit(encounter.Enemies[i], encounter.ElapsedSeconds, ref next, ref regenPending, ref threatTickPending);
        if (regenPending)
            next = Math.Min(next, (Math.Floor(encounter.ElapsedSeconds / Systems.CombatBuffTickSystem.TickSeconds) + 1) * Systems.CombatBuffTickSystem.TickSeconds);
        if (threatTickPending)
            next = Math.Min(next, (Math.Floor(encounter.ElapsedSeconds / Systems.CombatBuffTickSystem.ThreatTickSeconds) + 1) * Systems.CombatBuffTickSystem.ThreatTickSeconds);
        return next;
    }

    private static void ScanBuffUnit(CombatantState unit, double elapsedSeconds, ref double next, ref bool regenPending, ref bool threatTickPending)
    {
        if (unit.Stats.HpRegen != 0 || unit.Stats.MpRegen != 0) regenPending = true;
        var buffs = unit.Buffs;
        if (buffs.Count > 0)
        {
            // Buff 通道的网格存在性读聚合标志（值非零判定，与原逐字段口径一致）。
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

}

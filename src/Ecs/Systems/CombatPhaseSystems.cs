using DaoHua.Ecs.Combat;
using DaoHua.Ecs.Components;
using Domain.Combat;
using YuoCore.Ecs;
using static DaoHua.Ecs.DeterministicCombatEngine;

namespace DaoHua.Ecs.Systems;

/// <summary>友方复活相位系统（order 110）：单个倒地盟友倒计时到期后恢复满气血并重排全场未定动作。</summary>
[SystemOrder(110)]
public sealed class CombatAllyRespawnSystem : YuoSystem<CombatEncounterComponent>, ICombatAllyRespawnPhase
{
    /// <summary>相位入口：从遭遇组件读取相位上下文，执行复活结算并回执完成。</summary>
    public override void Run(CombatEncounterComponent encounter)
    {
        var context = encounter.PhaseContext!;
        Apply(context);
        context.PhaseConsumed = true;
    }

    /// <summary>执行友方复活结算：满血起身、清空复活计时、刷新存活人数特质并补齐未定动作的首次决策。</summary>
    internal static void Apply(CombatPhaseContext context)
    {
        var encounter = context.Encounter;
        var ally = context.Ally ?? throw new InvalidOperationException("复活相位缺少盟友上下文。");
        ally.Hitpoints = ally.Stats.MaxHitpoints;
        ally.RespawnAtSeconds = double.PositiveInfinity;
        ally.RespawnDeadlineSeconds = double.PositiveInfinity;
        encounter.NotifyAliveCountsChanged();
        CombatActSystem.DecideInitialActions(encounter);
        // 复活标记按成员角色分流：本机成员写入 PlayerRespawns，其余队友写入 AllyRespawns。
        if (context.AllyIndex == encounter.SelfIndex)
            (context.PlayerRespawns ??= []).Add(encounter.ElapsedSeconds);
        else
            (context.AllyRespawns ??= []).Add((context.AllyIndex, encounter.ElapsedSeconds));
    }
}

/// <summary>友方出手相位系统（order 120）：结算单个盟友的待完成普攻或吟唱技能及其每击命中反应。</summary>
[SystemOrder(120)]
public sealed class CombatAllyActSystem : CombatActSystem, ICombatAllyActPhase
{
    /// <summary>相位入口：从遭遇组件读取相位上下文，结算当前盟友动作并回执完成。</summary>
    public override void Run(CombatEncounterComponent encounter)
    {
        var context = encounter.PhaseContext!;
        Apply(context);
        context.PhaseConsumed = true;
    }

    /// <summary>
    /// 友方出手结算：随机侧位按共享剧本成员下标固定分配（成员 0 使用 0，其余成员使用高位偏移），
    /// 与所在分片或在线状态无关，保证多端确定性重放结果一致。
    /// </summary>
    internal static void Apply(CombatPhaseContext context)
    {
        var encounter = context.Encounter;
        var ally = context.Ally ?? throw new InvalidOperationException("出手相位缺少盟友上下文。");
        var side = AllySide(context.AllyIndex);
        var allies = encounter.PlayerAllies;
        ResolvePending(encounter, ally, allies, encounter.Enemies,
            SelectEnemyTarget(encounter, side, ally.AttackCount, 3), side, ref context.Events);
    }
}

/// <summary>
/// 敌方出手相位系统（order 130）：结算单个敌人的当前动作及每击命中反应。
/// 攻击目标在玩家方存活友军中按有效威胁轮盘抽取（随机通道 18）。
/// </summary>
[SystemOrder(130)]
public sealed class CombatEnemyActSystem : CombatActSystem, ICombatEnemyActPhase
{
    /// <summary>相位入口：从遭遇组件读取相位上下文，结算当前敌人动作并回执完成。</summary>
    public override void Run(CombatEncounterComponent encounter)
    {
        var context = encounter.PhaseContext!;
        Apply(context);
        context.PhaseConsumed = true;
    }

    /// <summary>执行敌方单体出手结算，目标按有效威胁轮盘（通道 18）确定性抽取。</summary>
    internal static void Apply(CombatPhaseContext context)
    {
        var encounter = context.Encounter;
        var enemy = context.Enemy!;
        var side = (ulong)(1 + context.EnemyIndex);
        var target = SelectTarget(encounter.PlayerAllies, encounter.Seed, side, enemy.AttackCount, 18);
        ResolvePending(encounter, enemy, encounter.Enemies, encounter.PlayerAllies, target,
            side, ref context.Events);
    }
}

/// <summary>
/// 友方倒地相位系统（order 140）：单个盟友阵亡瞬间进入复活倒计时并作废其未完成吟唱；
/// 若构成我方全灭则同步作废全场吟唱，并按本机/队友分流记录阵亡时刻。
/// </summary>
[SystemOrder(140)]
public sealed class CombatAllyDownedSystem : YuoSystem<CombatEncounterComponent>, ICombatAllyDownedPhase
{
    /// <summary>相位入口：从遭遇组件读取相位上下文，登记盟友倒地状态并回执完成。</summary>
    public override void Run(CombatEncounterComponent encounter)
    {
        var context = encounter.PhaseContext!;
        Apply(context);
        context.PhaseConsumed = true;
    }

    /// <summary>执行友方倒地记账：写入复活读条与硬等待上限，并作废单人或全场未完成吟唱。</summary>
    internal static void Apply(CombatPhaseContext context)
    {
        var encounter = context.Encounter;
        var ally = context.Ally ?? throw new InvalidOperationException("倒地相位缺少盟友上下文。");
        ally.RespawnAtSeconds = encounter.ElapsedSeconds + encounter.PlayerRespawnSeconds;
        // 等待硬上限为阵亡时刻 + 2 倍复活读条，防止队友策略条件互等导致战场死锁；团灭即败遭遇无等待上限。
        ally.RespawnDeadlineSeconds = encounter.PlayerRespawnSeconds > 0
            ? encounter.ElapsedSeconds + encounter.PlayerRespawnSeconds * 2
            : double.PositiveInfinity;
        if (encounter.IsAllAlliesDowned) InterruptCasts(encounter);
        else InterruptCast(ally);
        if (context.AllyIndex == encounter.SelfIndex)
            (context.PlayerDeaths ??= []).Add(encounter.ElapsedSeconds);
        else
            (context.AllyDeaths ??= []).Add((context.AllyIndex, encounter.ElapsedSeconds));
    }

    /// <summary>我方全灭瞬间作废全场未完成吟唱（先全体盟友后敌人），退还起手预扣资源并清零该槽冷却。</summary>
    private static void InterruptCasts(CombatEncounterState encounter)
    {
        for (var i = 0; i < encounter.PlayerAllies.Count; i++) InterruptCast(encounter.PlayerAllies[i]);
        for (var i = 0; i < encounter.Enemies.Count; i++) InterruptCast(encounter.Enemies[i]);
    }

    /// <summary>
    /// 作废单个单位未完成的吟唱：退还起手预扣的灵力与气血代价，且该技能槽不进入冷却。
    /// 引导技能（总纲 §7.8.4）同时移除引导状态；已结算至少 1 跳时不退还、冷却照常。
    /// </summary>
    private static void InterruptCast(CombatantState unit)
    {
        var pending = unit.PendingSkillIndex;
        unit.PendingSkillIndex = -1;
        var channelStarted = false;
        for (var i = 0; i < unit.Skills.Count; i++)
        {
            if (CombatBuffSpec.ReadChannel(unit.Skills[i].Ability) is not { } channel) continue;
            var remaining = unit.BuffStacks(channel.BuffId);
            if (remaining <= 0) continue;
            if (i == pending && remaining < channel.Ticks) channelStarted = true;
            unit.RemoveBuffsWhere(buff => buff.BuffId == channel.BuffId);
        }
        if (pending < 0 || pending >= unit.Skills.Count || channelStarted) return;
        var ability = unit.Skills[pending].Ability;
        unit.Manapoints = Math.Min(unit.Stats.MaxManapoints,
            unit.Manapoints + AbilityNumber(ability, "manaCost"));
        var hpCostRatio = AbilityNumber(ability, "hpCostMaxHpRatio");
        if (hpCostRatio > 0 && unit.IsAlive)
        {
            unit.Hitpoints = Math.Min(unit.Stats.MaxHitpoints, unit.Hitpoints + unit.Stats.MaxHitpoints * hpCostRatio);
            unit.SyncDerivedStacks();
        }
        if (unit.SkillCooldownUntil is { } cooldowns && pending < cooldowns.Length)
            cooldowns[pending] = 0;
    }
}

/// <summary>终局裁决相位系统（order 150）：按双方存活状态更新战局结果并在终局时收尾护盾，是每个自然边界的收尾派发点。</summary>
[SystemOrder(150)]
public sealed class CombatOutcomeSystem : YuoSystem<CombatEncounterComponent>, ICombatOutcomePhase
{
    /// <summary>相位入口：从遭遇组件读取相位上下文，执行胜负裁决并回执完成。</summary>
    public override void Run(CombatEncounterComponent encounter)
    {
        var context = encounter.PhaseContext!;
        Apply(context);
        context.PhaseConsumed = true;
    }

    /// <summary>
    /// 即时进攻符箓清场后的同步胜负裁决：非自然边界，不触发边界消耗品复查。
    /// 统一经 <see cref="EcsCombatPhaseDispatcher"/> 派发 <see cref="ICombatOutcomePhase"/>。
    /// </summary>
    internal static bool ResolveConsumableClear(CombatEncounterState encounter)
    {
        if (AnyAlive(encounter.Enemies)) return false;
        var context = new CombatPhaseContext { Encounter = encounter, OutcomeReason = CombatOutcomeReason.TalismanClear };
        if (encounter.TriggerSink is EcsCombatTriggerSink ecs)
        {
            ecs.DispatchOutcome(context);
            return true;
        }
        if (encounter.HasAnyAttachedEntity)
            throw new InvalidOperationException("已挂接战斗缺少终局裁决宿主。");
        CombatEventAdvanceSystem.RunInIsolatedHost(encounter,
            host => EcsCombatPhaseDispatcher.Instance.Dispatch<ICombatOutcomePhase>(host, context));
        return true;
    }

    /// <summary>
    /// 按双方存活状态与复活机制裁决战局：原地复活待触发期间我方全灭仍保持 <see cref="CombatOutcome.Running"/>，
    /// 直到全员团灭即败或任一盟友起身后再统一判定；非进行中终局时同步触发终局清盾。
    /// </summary>
    internal static void Apply(CombatPhaseContext context)
    {
        var encounter = context.Encounter;
        // 同一自然边界内的即时消耗品复查若通过符箓清空敌方，按强制胜利口径覆盖判胜。
        encounter.Outcome = context.OutcomeReason == CombatOutcomeReason.TalismanClear
            ? CombatOutcome.PlayerWon
            : (AnyAlive(encounter.PlayerAllies), AnyAlive(encounter.Enemies)) switch
            {
                // 非团灭即败模式下，只要仍有有限的友方复活计时，全灭等待期间保持 Running 直到起身后再裁决。
                (false, _) when !encounter.WipeEndsBattle && double.IsFinite(encounter.NextAllyRespawnAtSeconds) => CombatOutcome.Running,
                (true, true) => CombatOutcome.Running,
                (true, false) => CombatOutcome.PlayerWon,
                (false, true) => CombatOutcome.EnemyWon,
                _ => CombatOutcome.Draw
            };
        if (encounter.Outcome != CombatOutcome.Running)
            CombatMomentTags.EndShields(encounter, ref context.Events);
    }
}

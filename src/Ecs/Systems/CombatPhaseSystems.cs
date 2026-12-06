using DaoHua.Ecs.Combat;
using DaoHua.Ecs.Components;
using Domain.Combat;
using YuoCore.Ecs;
using static DaoHua.Ecs.DeterministicCombatEngine;

namespace DaoHua.Ecs.Systems;

/// <summary>无世界相位派发只选择对应 System；规则与实体 tag 派发共用唯一实现。</summary>
internal static class CombatPhaseSystems
{
    public static void DispatchInline<TTag>(CombatPhaseContext context) where TTag : ISystemTag
    {
        if (typeof(TTag) == typeof(ICombatBoundaryWakePhase)) { context.BoundaryWake!.Wake(null, context); return; }
        if (typeof(TTag) == typeof(ICombatBuffTickPhase)) { CombatBuffTickSystem.AdvanceBoundary(null, context, InlineCombatPhaseDispatcher.Instance); return; }
        if (typeof(TTag) == typeof(ICombatBuffThreatTickPhase)) { CombatBuffThreatTickSystem.Apply(context); return; }
        if (typeof(TTag) == typeof(ICombatBuffHealTickPhase)) { CombatBuffHealTickSystem.Apply(context); return; }
        if (typeof(TTag) == typeof(ICombatBuffRecoveryPhase)) { CombatBuffRecoverySystem.Apply(context); return; }
        if (typeof(TTag) == typeof(ICombatTianleiUpkeepPhase)) { CombatTianleiUpkeepSystem.Apply(context); return; }
        if (typeof(TTag) == typeof(ICombatXueshaUpkeepPhase)) { CombatXueshaUpkeepSystem.Apply(context); return; }
        if (typeof(TTag) == typeof(ICombatGengjinTickPhase)) { CombatGengjinTickSystem.Apply(context); return; }
        if (typeof(TTag) == typeof(ICombatFentianTickPhase)) { CombatFentianTickSystem.Apply(context); return; }
        if (typeof(TTag) == typeof(ICombatZhenyueShieldTickPhase)) { CombatZhenyueShieldTickSystem.Apply(context); return; }
        if (typeof(TTag) == typeof(ICombatXueqihuadunTickPhase)) { CombatXueqihuadunTickSystem.Apply(context); return; }
        if (typeof(TTag) == typeof(ICombatBurnTickPhase)) { CombatBurnTickSystem.Apply(context); return; }
        if (typeof(TTag) == typeof(ICombatYangjianshuTickPhase)) { CombatYangjianshuTickSystem.Apply(context); return; }
        if (typeof(TTag) == typeof(ICombatBuffDecayPhase)) { CombatBuffDecaySystem.Apply(context); return; }
        if (typeof(TTag) == typeof(ICombatXingyunTickPhase)) { CombatXingyunTickSystem.Apply(context); return; }
        if (typeof(TTag) == typeof(ICombatBuffExpiryPhase)) { CombatBuffExpirySystem.Apply(context); return; }
        if (typeof(TTag) == typeof(ICombatAllyRespawnPhase)) { CombatAllyRespawnSystem.Apply(context); return; }
        if (typeof(TTag) == typeof(ICombatAllyActPhase)) { CombatAllyActSystem.Apply(context); return; }
        if (typeof(TTag) == typeof(ICombatEnemyActPhase)) { CombatEnemyActSystem.Apply(context); return; }
        if (typeof(TTag) == typeof(ICombatPveNextActionPhase)) { CombatPveNextActionSystem.Apply(context); return; }
        if (typeof(TTag) == typeof(ICombatAllyDownedPhase)) { CombatAllyDownedSystem.Apply(context); return; }
        if (typeof(TTag) == typeof(ICombatOutcomePhase)) { CombatOutcomeSystem.Apply(context); return; }
        throw new InvalidOperationException($"未登记的战斗相位 tag：{typeof(TTag).Name}。");
    }
}

/// <summary>友方复活相位（order 110）：单个盟友倒地倒计时到期时恢复满气血并重新决策动作。</summary>
[SystemOrder(110)]
public sealed class CombatAllyRespawnSystem : YuoSystem<CombatEncounterComponent>, ICombatAllyRespawnPhase
{
    /// <summary>相位入口：从遭遇组件读取相位上下文并执行本相位结算。</summary>
    public override void Run(CombatEncounterComponent encounter)
    {
        var context = encounter.PhaseContext!;
        Apply(context);
        context.PhaseConsumed = true;
    }

    /// <summary>友方复活相位：倒地倒计时到期的盟友恢复满气血、清空复活计时，未定动作的全体单位补决策。</summary>
    internal static void Apply(CombatPhaseContext context)
    {
        var encounter = context.Encounter;
        var ally = context.Ally ?? throw new InvalidOperationException("复活相位缺少盟友上下文。");
        ally.Hitpoints = ally.Stats.MaxHitpoints;
        ally.RespawnAtSeconds = double.PositiveInfinity;
        ally.RespawnDeadlineSeconds = double.PositiveInfinity;
        encounter.NotifyAliveCountsChanged();
        CombatActSystem.DecideInitialActions(encounter);
        // 复活标记分流：本机成员走 PlayerRespawns（沿用单人写回口径），其余成员进盟友标记列表。
        if (context.AllyIndex == encounter.SelfIndex)
            (context.PlayerRespawns ??= []).Add(encounter.ElapsedSeconds);
        else
            (context.AllyRespawns ??= []).Add((context.AllyIndex, encounter.ElapsedSeconds));
    }
}

/// <summary>友方出手相位（order 120）：单个盟友完成普攻或吟唱动作，以及每击即时反应。</summary>
[SystemOrder(120)]
public sealed class CombatAllyActSystem : CombatActSystem, ICombatAllyActPhase
{
    /// <summary>相位入口：从遭遇组件读取相位上下文并执行本相位结算。</summary>
    public override void Run(CombatEncounterComponent encounter)
    {
        var context = encounter.PhaseContext!;
        Apply(context);
        context.PhaseConsumed = true;
    }

    /// <summary>
    /// 友方出手相位：单个盟友结算待完成动作（普攻或吟唱完成的技能）。
    /// 随机侧位按成员下标固定分配（成员 0 沿用单人位 0，其余成员高位偏移），
    /// 与所在分片/在线状态无关，保证各成员重放同一剧本。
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
/// 敌方出手相位（order 130）：完成一个敌人的当前动作及每击即时反应。
/// 出手目标在玩家方友军上按有效威胁轮盘抽取（通道 18）。
/// </summary>
[SystemOrder(130)]
public sealed class CombatEnemyActSystem : CombatActSystem, ICombatEnemyActPhase
{
    /// <summary>相位入口：从遭遇组件读取相位上下文并执行本相位结算。</summary>
    public override void Run(CombatEncounterComponent encounter)
    {
        var context = encounter.PhaseContext!;
        Apply(context);
        context.PhaseConsumed = true;
    }

    /// <summary>敌方出手相位：单个敌人结算待完成动作，出手目标按有效威胁轮盘抽取（通道 18）。</summary>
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
/// 友方倒地相位（order 140）：单个盟友阵亡瞬间进入复活倒计时并作废其吟唱；
/// 若构成全灭则按单人口径作废全场吟唱。死亡时刻按本机/队友分流记录。
/// </summary>
[SystemOrder(140)]
public sealed class CombatAllyDownedSystem : YuoSystem<CombatEncounterComponent>, ICombatAllyDownedPhase
{
    /// <summary>相位入口：从遭遇组件读取相位上下文并执行本相位结算。</summary>
    public override void Run(CombatEncounterComponent encounter)
    {
        var context = encounter.PhaseContext!;
        Apply(context);
        context.PhaseConsumed = true;
    }

    /// <summary>
    /// 友方倒地相位：倒地盟友进入复活倒计时，自身吟唱作废退还；
    /// 全灭瞬间（单人恒成立）全场吟唱作废，与单人口径逐位一致。
    /// </summary>
    internal static void Apply(CombatPhaseContext context)
    {
        var encounter = context.Encounter;
        var ally = context.Ally ?? throw new InvalidOperationException("倒地相位缺少盟友上下文。");
        ally.RespawnAtSeconds = encounter.ElapsedSeconds + encounter.PlayerRespawnSeconds;
        // 等待硬上限：阵亡时刻 + 2 × 复活读条。策略条件互等（A 等 B、B 等 A）时到点强制起身，
        // 战场必然推进；读条为 0（团灭即败遭遇）时上限恒为 +∞，不引入等待语义。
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

    /// <summary>全灭瞬间全场吟唱作废：未完成的吟唱视为未释放，退还起手预扣灵力且该槽不进入冷却。</summary>
    private static void InterruptCasts(CombatEncounterState encounter)
    {
        // 处理顺序与原 Prepend(player) 一致：先全体盟友（成员序）后敌人。
        for (var i = 0; i < encounter.PlayerAllies.Count; i++) InterruptCast(encounter.PlayerAllies[i]);
        for (var i = 0; i < encounter.Enemies.Count; i++) InterruptCast(encounter.Enemies[i]);
    }

    /// <summary>作废单个单位未完成的吟唱：视为未释放，退还起手预扣灵力与气血且该槽不进入冷却。</summary>
    private static void InterruptCast(CombatantState unit)
    {
        var pending = unit.PendingSkillIndex;
        unit.PendingSkillIndex = -1;
        if (pending < 0 || pending >= unit.Skills.Count) return;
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

/// <summary>终局裁决相位（order 150）：按双方存活状态更新战局结果，是每个自然边界的收尾派发点。</summary>
[SystemOrder(150)]
public sealed class CombatOutcomeSystem : YuoSystem<CombatEncounterComponent>, ICombatOutcomePhase
{
    /// <summary>相位入口：从遭遇组件读取相位上下文并执行本相位结算。</summary>
    public override void Run(CombatEncounterComponent encounter)
    {
        var context = encounter.PhaseContext!;
        Apply(context);
        context.PhaseConsumed = true;
    }

    /// <summary>即时符箓清场同步裁决；不是自然边界，不回调用品复查，也不追加收盾战斗帧。</summary>
    internal static bool ResolveConsumableClear(CombatEncounterState encounter)
    {
        if (AnyAlive(encounter.Enemies)) return false;
        var context = new CombatPhaseContext { Encounter = encounter, OutcomeReason = CombatOutcomeReason.TalismanClear };
        if (encounter.TriggerSink is EcsCombatTriggerSink ecs)
            ecs.DispatchOutcome(context);
        else
            InlineCombatPhaseDispatcher.Instance.Dispatch<ICombatOutcomePhase>(null, context);
        return true;
    }

    /// <summary>
    /// 按双方存活状态裁决战局；原地复活待触发期间全灭不算终局（保持 Running，任一盟友起身后统一裁定）。
    /// </summary>
    internal static void Apply(CombatPhaseContext context)
    {
        var encounter = context.Encounter;
        // 同一自然边界的用品复查可能在 EnemyWon 后清场；A 在这个命中点仍判胜。
        encounter.Outcome = context.OutcomeReason == CombatOutcomeReason.TalismanClear
            ? CombatOutcome.PlayerWon
            : (AnyAlive(encounter.PlayerAllies), AnyAlive(encounter.Enemies)) switch
            {
                // 原地复活待触发期间全灭不是终局（秘境全员团灭即败模式除外）：敌方残存或被持续伤害跳死全灭都保持 Running，起身后统一裁定。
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

using DaoHua.Ecs.Components;
using Domain.Combat;
using YuoCore.Ecs;

namespace DaoHua.Ecs.Combat;

/// <summary>
/// 战内周期效果相位 Tag：自然边界到达整秒、五秒或 Buff 到期时刻时，驱动周期回复、持续伤害、阵盘维持与到期清理。
/// 同 Tag 订阅者按 <c>SystemOrder</c> 顺序消费。
/// </summary>
public interface ICombatBuffTickPhase : ISystemTag;

/// <summary>友方复活相位 Tag：单个倒地盟友复活倒计时到期后执行满血起身与决策重置；多盟友按成员序逐个派发。</summary>
public interface ICombatAllyRespawnPhase : ISystemTag;

/// <summary>友方出手相位 Tag：结算单个友方单位的待完成普攻或吟唱技能；多盟友按成员序逐个派发。</summary>
public interface ICombatAllyActPhase : ISystemTag;

/// <summary>敌方出手相位 Tag：按敌方下标逐一结算待完成动作与每击命中反应。</summary>
public interface ICombatEnemyActPhase : ISystemTag;

/// <summary>友方倒地相位 Tag：单个盟友阵亡瞬间进入复活倒计时并作废吟唱；全灭时顺带作废全场吟唱。</summary>
public interface ICombatAllyDownedPhase : ISystemTag;

/// <summary>终局裁决相位 Tag：在自然边界末尾或符箓清场落点根据双方存活状态裁定战局结果并执行终局收盾。</summary>
public interface ICombatOutcomePhase : ISystemTag;

/// <summary>新 PvE 遭遇入场特质相位 Tag：在挂接完成且首次出手决策之前触发第 0 秒入场特质与装备反应。</summary>
public interface ICombatPveBattleStartPhase : ISystemTag;

/// <summary>新 PvE 遭遇首次起手相位 Tag：在入场特质结算完毕后，为双方全体存活单位决策首次普攻或技能吟唱。</summary>
public interface ICombatPveInitialActionPhase : ISystemTag;

/// <summary>PvE 单位下轮决策相位 Tag：在单个单位完成出手及全部命中反应后，基于最新战态决策其下一动作。</summary>
public interface ICombatPveNextActionPhase : ISystemTag;

/// <summary>PvE 即时消耗品级联相位 Tag：在窗口起点或自然边界落地后触发自动消耗品条件求值与使用级联。</summary>
public interface ICombatPveConsumablePhase : ISystemTag;

/// <summary>PvE 权威结算相位 Tag：将战斗窗口推进结果或终局收益提交回玩家行动与资源上下文。</summary>
public interface ICombatPveSettlementPhase : ISystemTag;

/// <summary>区分自然边界胜负裁决与即时符箓清场裁决，后者即使敌方此前已致死我方仍判我方胜利。</summary>
internal enum CombatOutcomeReason : byte
{
    /// <summary>自然边界按双方存活状态与复活倒计时进行常规裁决。</summary>
    Natural,
    /// <summary>即时进攻符箓清空敌方全体后的强制胜利裁决。</summary>
    TalismanClear,
}

/// <summary>
/// 战斗相位工作上下文：每次推进窗口创建一份并在各自然边界间复用。
/// 全场相位借用遭遇组件，逐人相位借用当前单位的触发信箱；
/// 事件、死亡与复活列表均按需延迟分配，无记录时保持 <see langword="null"/> 以避免空列表堆分配。
/// </summary>
public sealed class CombatPhaseContext
{
    /// <summary>本轮推进绑定的遭遇战状态（就地可变）。</summary>
    public CombatEncounterState Encounter = null!;

    /// <summary>本段推进产生的领域战斗事件列表；未产生事件时保持 <see langword="null"/>。</summary>
    public List<CombatEvent>? Events;

    /// <summary>本机玩家阵亡时刻列表（战斗时钟秒）；无阵亡时保持 <see langword="null"/>。</summary>
    public List<double>? PlayerDeaths;

    /// <summary>本机玩家复活时刻列表（战斗时钟秒）；无复活时保持 <see langword="null"/>。</summary>
    public List<double>? PlayerRespawns;

    /// <summary>敌方出手相位当前结算的敌方单位下标；其他相位保持 -1。</summary>
    public int EnemyIndex = -1;

    /// <summary>Buff 周期相位当前结算的时钟时刻（秒）。</summary>
    public double EffectAt;

    /// <summary>敌方出手相位当前结算的敌方单位引用（与 <see cref="EnemyIndex"/> 对应）。</summary>
    public CombatantState? Enemy;

    /// <summary>盟友出手、倒地或复活相位当前结算的友方成员下标（按共享剧本成员序）；其他相位保持 -1。</summary>
    public int AllyIndex = -1;

    /// <summary>盟友出手、倒地或复活相位当前结算的友方单位引用（与 <see cref="AllyIndex"/> 对应）。</summary>
    public CombatantState? Ally;

    /// <summary>非本机盟友阵亡时刻列表（成员下标与战斗时钟秒）；无阵亡时保持 <see langword="null"/>。</summary>
    public List<(int MemberIndex, double AtSeconds)>? AllyDeaths;

    /// <summary>非本机盟友复活时刻列表（成员下标与战斗时钟秒）；无复活时保持 <see langword="null"/>。</summary>
    public List<(int MemberIndex, double AtSeconds)>? AllyRespawns;

    /// <summary>业务相位系统完成消费后的回执标记；嵌套派发时自动保存并恢复外层回执。</summary>
    internal bool PhaseConsumed;

    /// <summary>周期效果相位在单个单位结算期间借用的瞬时工作结构。</summary>
    internal Systems.CombatBuffTickWork BuffTick;

    /// <summary>仅在整场周期波派发期间借用，不能把上一波的确认带进下一波。</summary>
    internal (bool Second, bool Recovery, TagProgress Progress) WaveTick;

    /// <summary>各响应按实际发生顺序记录维持消耗，同一推进窗口复用缓冲区。</summary>
    internal List<(string Source, double Amount)>? Upkeep;

    internal void RecordUpkeep(string source, double amount)
    {
        if (amount > 1e-9) (Upkeep ??= new(2)).Add((source, amount));
    }

    /// <summary>当前推进窗口关联的边界唤醒上下文；无需消耗品唤醒时为 <see langword="null"/>。</summary>
    internal CombatBoundaryWakeWindow? BoundaryWake;

    /// <summary>标记本自然边界是否发生过出手或复活行为，用于边界后属性修订门控。</summary>
    internal bool BoundaryActed;

    /// <summary>当前终局相位的裁决原因。</summary>
    internal CombatOutcomeReason OutcomeReason;
}

/// <summary>
/// 战斗相位派发器契约：负责将边界管线中的相位 Tag 同步投递到遭遇或具体单位。
/// 全仓唯一运行时实现为 <see cref="EcsCombatPhaseDispatcher"/>。
/// </summary>
public interface ICombatPhaseDispatcher
{
    /// <summary>同步派发指定相位 Tag 并校验已被对应业务系统消费；调用方必须提供与战态一致的遭遇宿主组件。</summary>
    void Dispatch<TTag>(CombatEncounterComponent? host, CombatPhaseContext context) where TTag : ISystemTag;

    /// <summary>逐单位相位只向实际成员派发，允许它独有的组件参与筛选。</summary>
    void DispatchUnit<TTag>(CombatPhaseContext context, CombatantState unit) where TTag : ISystemTag;
}

/// <summary>
/// 唯一 ECS 战斗相位派发器：通过 <see cref="YuoWorld.RunSystem{T}(YuoEntity)"/> 在遭遇实体所属世界中同步派发各相位 Tag。
/// 支持嵌套相位派发（如周期相位内部派发子效果 Tag），并在异常退出时严格恢复外层上下文与回执状态。
/// </summary>
public sealed class EcsCombatPhaseDispatcher : ICombatPhaseDispatcher
{
    /// <summary>进程级共享无状态派发器实例。</summary>
    public static readonly EcsCombatPhaseDispatcher Instance = new();

    /// <inheritdoc />
    public void DispatchUnit<TTag>(CombatPhaseContext context, CombatantState unit) where TTag : ISystemTag
    {
        var sink = (EcsCombatTriggerSink)context.Encounter.TriggerSink!;
        var (owner, inbox) = sink.RequireReactionTarget(context.Encounter, unit);
        var previous = (inbox.Phase, context.PhaseConsumed);
        (inbox.Phase, context.PhaseConsumed) = (context, false);
        try
        {
            YuoWorld.RunSystem<TTag>(owner);
            if (!context.PhaseConsumed)
                throw new InvalidOperationException($"战斗相位 {typeof(TTag).Name} 未被消费。");
        }
        finally { (inbox.Phase, context.PhaseConsumed) = previous; }
    }

    /// <summary>在遭遇宿主实体所属 <see cref="YuoWorld"/> 中同步派发相位 Tag，并强校验至少一个业务系统回执完成。</summary>
    public void Dispatch<TTag>(CombatEncounterComponent? host, CombatPhaseContext context) where TTag : ISystemTag
    {
        ArgumentNullException.ThrowIfNull(host);
        if (!ReferenceEquals(host.State, context.Encounter))
            throw new InvalidOperationException("战斗相位宿主与当前遭遇不一致。");
        // 保存外层上下文与回执位，允许周期编排等外层相位内部继续嵌套派发细粒度子相位。
        var previous = host.PhaseContext;
        var previousConsumed = context.PhaseConsumed;
        context.PhaseConsumed = false;
        host.PhaseContext = context;
        try
        {
            YuoWorld.RunSystem<TTag>(host.Entity);
            if (!context.PhaseConsumed)
                throw new InvalidOperationException($"战斗相位 {typeof(TTag).Name} 未被消费。");
        }
        finally
        {
            host.PhaseContext = previous;
            context.PhaseConsumed = previousConsumed;
        }
    }
}

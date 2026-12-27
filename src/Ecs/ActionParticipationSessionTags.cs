using DaoHua.Ecs.Combat;
using DaoHua.Ecs.Components;
using DaoHua.Ecs.Systems;
using Domain.Combat;
using Domain.GameData;
using Domain.Player;
using YuoCore.Ecs;

namespace DaoHua.Ecs;

/// <summary>共享战斗搜寻/复活与开战资源边界；组队秘境在这里统一裁决体力。</summary>
public interface IPrepareParticipationBattle : ISystemTag;

/// <summary>组队战斗边界落地后，以本相位事实增量立即复核物品槽。</summary>
public interface IEvaluateParticipationConsumables : ISystemTag;

/// <summary>共享战斗只推进一次；随后按成员顺序产生收益和投影。</summary>
public interface ISettleParticipationBattle : ISystemTag;

/// <summary>自然结束、主动散场或零时长失效后的最终资源与倒地状态裁决。</summary>
public interface IFinishParticipationSession : ISystemTag;

/// <summary>组队会话的短命工作态；不挂到任一真实玩家，也不进入检查点。</summary>
public sealed class ParticipationSessionComponent : YuoComponent
{
    internal ParticipationSessionTags Tags = null!;
    internal TagCommand<IPrepareParticipationBattle, ParticipationPreparation, double> Preparation;
    internal TagCommand<IEvaluateParticipationConsumables, ParticipationConsumption, int> Consumption;
    internal TagCommand<ISettleParticipationBattle, ParticipationSettlement, double> Settlement;
    internal TagCommand<IFinishParticipationSession, DateTimeOffset, bool> Finish;
}

internal readonly record struct ParticipationPreparation(DateTimeOffset From, DateTimeOffset Target, double Remaining);
internal readonly record struct ParticipationConsumption(DateTimeOffset At, CombatFactDelta? Delta);
internal readonly record struct ParticipationSettlement(DateTimeOffset From, DateTimeOffset Target, double Remaining,
    CombatExpeditionState Before, double CompletedRepeatsBefore, CombatAdvanceResult Result,
    ActionDefinition Definition, CombatEncounterDefinition Encounter);

/// <summary>消费一段组队准备，包括时间推进、秘境开场体力与装配共享战斗。</summary>
public sealed class ParticipationPreparationSystem : YuoSystem<ParticipationSessionComponent>, IPrepareParticipationBattle
{
    /// <summary>推进本次准备窗口并把剩余未消耗时长写回会话组件。</summary>
    public override void Run(ParticipationSessionComponent session)
    {
        var step = session.Preparation.Input;
        session.Preparation.Complete(session.Tags.Engine.AdvancePreparationCore(step.From, step.Target, step.Remaining, session.Tags));
    }
}

/// <summary>在战斗事实增量落地后的唤醒点重检消耗品，工作钱包仍由本会话统一持有。</summary>
public sealed class ParticipationConsumableSystem : YuoSystem<ParticipationSessionComponent>, IEvaluateParticipationConsumables
{
    /// <summary>按本次唤醒时刻与事实增量重检全队消耗品槽，并记录实际触发次数。</summary>
    public override void Run(ParticipationSessionComponent session)
    {
        var wake = session.Consumption.Input;
        session.Consumption.Complete(session.Tags.Engine.EvaluateConsumablesCore(wake.At, wake.Delta));
    }
}

/// <summary>生成成员收益与检查点，成员镜像不重新推演战斗。</summary>
public sealed class ParticipationSettlementSystem : YuoSystem<ParticipationSessionComponent>, ISettleParticipationBattle
{
    /// <summary>按成员顺序分发共享战斗结果、计算收益并写回剩余推进时长。</summary>
    public override void Run(ParticipationSessionComponent session)
        => session.Settlement.Complete(session.Tags.Engine.CompleteBattleAdvance(session.Settlement.Input));
}

/// <summary>处理真实退款和倒地恢复后，才允许生成组队最终投影。</summary>
public sealed class ParticipationFinishSystem : YuoSystem<ParticipationSessionComponent>, IFinishParticipationSession
{
    /// <summary>执行组队终局收尾并写入消费完成回执。</summary>
    public override void Run(ParticipationSessionComponent session)
    {
        session.Tags.Engine.FinishCore(session.Finish.Input);
        session.Finish.Complete(true);
    }
}

/// <summary>在分片拥有权内，把唯一的共享战斗挂到本次工作实体；借用结束即拆除，不另建世界或推进一帧。</summary>
internal sealed class ParticipationSessionTags : IDisposable
{
    private readonly ParticipationSessionComponent _host;
    private readonly TransientCombatBinding _binding;

    internal ParticipationSessionTags(YuoWorld world, ActionParticipationSessionEngine engine)
    {
        Engine = engine;
        _binding = new TransientCombatBinding(world);
        _host = _binding.Owner.AddComponent<ParticipationSessionComponent>();
        _host.Tags = this;
    }

    internal ActionParticipationSessionEngine Engine { get; }
    internal CombatEncounterComponent Bind(CombatEncounterState battle) => _binding.Bind(battle);

    internal YuoEntity Entity => _host.Entity;

    /// <summary>绑定共享战斗并同步派发开场初始特质。</summary>
    internal void BeginBattle(CombatEncounterState battle, DateTimeOffset entryAt)
    {
        var host = Bind(battle);
        host.StartedAt = entryAt;
        CombatInitialTraitDispatch.StartPve(host);
    }

    /// <summary>同步派发组队准备相位并返回剩余未消耗时长（秒）。</summary>
    internal double Prepare(ParticipationPreparation request)
        => _host.Preparation.DispatchExclusive(_host, request, "组队相位");

    /// <summary>同步派发消耗品复核相位并返回本轮触发次数。</summary>
    internal int Consume(ParticipationConsumption request)
        => _host.Consumption.DispatchExclusive(_host, request, "组队相位");

    /// <summary>同步派发战斗结算相位并返回剩余推进时长（秒）。</summary>
    internal double Settle(ParticipationSettlement request)
        => _host.Settlement.DispatchExclusive(_host, request, "组队相位");

    /// <summary>同步派发组队终局收尾相位。</summary>
    internal void Finish(DateTimeOffset at)
        => _host.Finish.DispatchExclusive(_host, at, "组队相位");

    public void Dispose() => _binding.Dispose();
}

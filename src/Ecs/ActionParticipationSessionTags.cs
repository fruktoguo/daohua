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
    internal ParticipationPreparation? Preparation;
    internal ParticipationConsumption? Consumption;
    internal ParticipationSettlement? Settlement;
    internal double? PreparationRemaining;
    internal int? ConsumptionCount;
    internal double? SettlementRemaining;
    internal DateTimeOffset? EndingAt;
    internal bool? EndConsumed;
}

internal readonly record struct ParticipationPreparation(DateTimeOffset From, DateTimeOffset Target, double Remaining);
internal readonly record struct ParticipationConsumption(DateTimeOffset At, CombatFactDelta? Delta);
internal readonly record struct ParticipationSettlement(DateTimeOffset From, DateTimeOffset Target, double Remaining,
    CombatExpeditionState Before, double CompletedRepeatsBefore, CombatAdvanceResult Result,
    ActionDefinition Definition, CombatEncounterDefinition Encounter);

/// <summary>消费一段组队准备，包括时间推进、秘境开场体力与装配共享战斗。</summary>
public sealed class ParticipationPreparationSystem : YuoSystem<ParticipationSessionComponent>, IPrepareParticipationBattle
{
    public override void Run(ParticipationSessionComponent session)
    {
        var step = session.Preparation!.Value;
        session.PreparationRemaining = session.Tags.Engine.AdvancePreparationCore(step.From, step.Target, step.Remaining, session.Tags);
    }
}

/// <summary>在原事实唤醒点重检消耗品，工作钱包仍由本会话统一持有。</summary>
public sealed class ParticipationConsumableSystem : YuoSystem<ParticipationSessionComponent>, IEvaluateParticipationConsumables
{
    public override void Run(ParticipationSessionComponent session)
    {
        var wake = session.Consumption!.Value;
        session.ConsumptionCount = session.Tags.Engine.EvaluateConsumablesCore(wake.At, wake.Delta);
    }
}

/// <summary>生成成员收益与检查点，成员镜像不重新推演战斗。</summary>
public sealed class ParticipationSettlementSystem : YuoSystem<ParticipationSessionComponent>, ISettleParticipationBattle
{
    public override void Run(ParticipationSessionComponent session)
        => session.SettlementRemaining = session.Tags.Engine.CompleteBattleAdvance(session.Settlement!.Value);
}

/// <summary>处理真实退款和倒地恢复后，才允许生成组队最终投影。</summary>
public sealed class ParticipationFinishSystem : YuoSystem<ParticipationSessionComponent>, IFinishParticipationSession
{
    public override void Run(ParticipationSessionComponent session)
    {
        session.Tags.Engine.FinishCore(session.EndingAt!.Value);
        session.EndConsumed = true;
    }
}

/// <summary>在分片拥有权内，把唯一的共享战斗挂到本次工作实体；借用结束即拆除，不另建世界或推进一帧。</summary>
internal sealed class ParticipationSessionTags : IDisposable
{
    private readonly ParticipationSessionComponent _host;
    private readonly YuoWorld _world;
    private readonly List<(YuoEntity Entity, CombatantState Unit)> _units = [];
    private CombatEncounterState? _battle;
    private CombatEncounterComponent? _combatHost;

    internal ParticipationSessionTags(YuoWorld world, ActionParticipationSessionEngine engine)
    {
        _world = world;
        Engine = engine;
        _host = new YuoEntity(world).AddComponent<ParticipationSessionComponent>();
        _host.Tags = this;
    }

    internal ActionParticipationSessionEngine Engine { get; }

    internal CombatEncounterComponent Bind(CombatEncounterState battle)
    {
        if (ReferenceEquals(_battle, battle)) return _combatHost!;
        ReleaseBattle();
        _battle = battle;
        var host = _host.Entity.AddComponent<CombatEncounterComponent>();
        _combatHost = host;
        host.State = battle;
        host.EncounterId = battle.EncounterId;
        host.Seed = battle.Seed;
        var allies = new List<long>(battle.PlayerAllies.Count - 1);
        foreach (var ally in battle.PlayerAllies)
        {
            var id = AttachUnit(ally, isAlly: true);
            if (ReferenceEquals(ally, battle.Player)) host.PlayerEntityId = id;
            else allies.Add(id);
        }
        host.AllyEntityIds = allies;
        host.EnemyEntityIds = battle.Enemies.Select(enemy => AttachUnit(enemy, isAlly: false)).ToArray();
        battle.TriggerSink = new EcsCombatTriggerSink(host);
        return host;
    }

    private long AttachUnit(CombatantState unit, bool isAlly)
    {
        var entity = new YuoEntity(_world);
        _units.Add((entity, unit));
        var combatant = entity.AddComponent<CombatantComponent>();
        combatant.State = unit;
        combatant.IsPlayer = isAlly;
        CombatTriggerSurface.Attach(entity, unit);
        return entity.ID;
    }

    internal YuoEntity Entity => _host.Entity;

    internal void BeginBattle(CombatEncounterState battle, DateTimeOffset entryAt)
    {
        var host = Bind(battle);
        host.StartedAt = entryAt;
        CombatInitialTraitDispatch.StartPve(host);
    }

    internal double Prepare(ParticipationPreparation request)
        => Dispatch<IPrepareParticipationBattle, ParticipationPreparation, double>(request, ref _host.Preparation, ref _host.PreparationRemaining);

    internal int Consume(ParticipationConsumption request)
        => Dispatch<IEvaluateParticipationConsumables, ParticipationConsumption, int>(request, ref _host.Consumption, ref _host.ConsumptionCount);

    internal double Settle(ParticipationSettlement request)
        => Dispatch<ISettleParticipationBattle, ParticipationSettlement, double>(request, ref _host.Settlement, ref _host.SettlementRemaining);

    internal void Finish(DateTimeOffset at)
        => Dispatch<IFinishParticipationSession, DateTimeOffset, bool>(at, ref _host.EndingAt, ref _host.EndConsumed);

    private TResult Dispatch<TTag, TRequest, TResult>(TRequest request, ref TRequest? pending, ref TResult? result)
        where TTag : ISystemTag where TRequest : struct where TResult : struct
    {
        pending = request;
        try
        {
            YuoWorld.RunSystem<TTag>(_host.Entity);
            return result ?? throw new InvalidOperationException($"组队相位 {typeof(TTag).Name} 未被消费。");
        }
        finally
        {
            pending = null;
            result = null;
        }
    }

    private void ReleaseBattle()
    {
        if (_battle is null) return;
        _battle.TriggerSink = null;
        for (var i = _units.Count - 1; i >= 0; i--)
        {
            var (entity, unit) = _units[i];
            unit.EntityId = -1;
            entity.Dispose();
        }
        _units.Clear();
        if (_combatHost is not null) _host.Entity.RemoveComponent<CombatEncounterComponent>();
        _combatHost = null;
        _battle = null;
    }

    public void Dispose()
    {
        ReleaseBattle();
        _host.Entity.Dispose();
    }
}

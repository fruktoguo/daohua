using DaoHua.Ecs.Combat;
using DaoHua.Ecs.Components;
using Domain.Combat;
using YuoCore.Ecs;
using YuoCore.Runtime;

namespace DaoHua.Ecs;

/// <summary>一场斗法的短命派发根：相位只借用唯一遭遇状态，无在线玩家组件或持久化引用。</summary>
internal sealed class DuelBattleComponent : YuoComponent
{
    internal CombatPhaseContext Phase { get; } = new();
    internal CombatEncounterState Encounter => Phase.Encounter;
    internal List<CombatantState> Due { get; } = [];
    internal SimultaneousCombatWave? PendingWave { get; set; }
    internal Dictionary<CombatantState, int>? CastingAtWaveStart;
    internal DuelScriptEngine.ConsumableWork? Consumables { get; set; }
    internal bool Consumed { get; set; }

    /// <summary>同步派发单个有明确消费者的斗法阶段；异常和嵌套派发不能留下完成标记。</summary>
    internal void Dispatch<TTag>(YuoEntity? actor = null) where TTag : ISystemTag
    {
        var previous = Consumed;
        Consumed = false;
        try
        {
            YuoWorld.RunSystem<TTag>(actor ?? Entity);
            if (!Consumed) throw new InvalidOperationException($"斗法 Tag 未被消费：{typeof(TTag).Name}。");
        }
        finally
        {
            Consumed = previous;
        }
    }

    internal void DispatchCombatPhase<TTag>() where TTag : ISystemTag
        => EcsCombatPhaseDispatcher.Instance.Dispatch<TTag>(Entity.GetComponent<CombatEncounterComponent>()!, Phase);
}

/// <summary>把短命斗法单位路由到同场派发根。单位资源仍只写 CombatantComponent.State 指向的同一份状态。</summary>
internal sealed class DuelActorComponent : YuoComponent
{
    internal long BattleEntityId { get; set; }

    internal DuelBattleComponent ResolveBattle()
        => Entity.World.GetEntity(BattleEntityId)?.GetComponent<DuelBattleComponent>()
            ?? throw new InvalidOperationException("斗法单位缺少所属派发根。");
}

/// <summary>负责在同一个 Fiber 回调内装配与回收斗法实体；不接到玩家的 PvE 遭遇索引上。</summary>
internal sealed class DuelTagBattle : IDisposable
{
    private readonly CombatEncounterState _encounter;
    private readonly YuoEntity _host;
    private readonly List<YuoEntity> _actors = [];

    internal DuelTagBattle(YuoFiber fiber, CombatEncounterState encounter)
    {
        if (!ReferenceEquals(YuoFiber.Current, fiber))
            throw new InvalidOperationException("斗法必须在所属 Fiber 内运行。");

        _encounter = encounter;
        var world = fiber.World;
        _host = new YuoEntity(world) { EntityName = "duel:encounter" };
        try
        {
            var phaseHost = _host.AddComponent<CombatEncounterComponent>();
            phaseHost.State = encounter;
            phaseHost.EncounterId = encounter.EncounterId;
            phaseHost.Seed = encounter.Seed;
            Battle = _host.AddComponent<DuelBattleComponent>();
            Battle.Phase.Encounter = encounter;
            AttachSide(encounter.SideA);
            AttachSide(encounter.SideB);
            encounter.TriggerSink = new EcsCombatTriggerSink(phaseHost);
        }
        catch
        {
            Dispose();
            throw;
        }

        void AttachSide(IReadOnlyList<CombatantState> units)
        {
            foreach (var unit in units)
            {
                var actor = new YuoEntity(world) { EntityName = $"duel:{unit.Id}" };
                _actors.Add(actor);
                var combatant = actor.AddComponent<CombatantComponent>();
                combatant.State = unit;
                combatant.IsPlayer = true;
                actor.AddComponent<DuelActorComponent>().BattleEntityId = _host.ID;
                CombatTriggerSurface.Attach(actor, unit);
            }
        }
    }

    internal DuelBattleComponent Battle { get; }

    public void Dispose()
    {
        _encounter.TriggerSink = null;
        _encounter.PendingTriggers.Clear();
        foreach (var actor in _actors)
        {
            if (actor.GetComponent<CombatantComponent>()?.State is { } unit) unit.EntityId = -1;
            if (actor.GetComponent<CombatTriggerInboxComponent>() is { } inbox) inbox.Trigger = null;
            YuoWorld.DestroyEntityForce(actor);
        }
        YuoWorld.DestroyEntityForce(_host);
    }
}

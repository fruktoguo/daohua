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

    /// <summary>通过标准战斗相位派发器向本场斗法根实体同步派发通用战斗相位 Tag。</summary>
    internal void DispatchCombatPhase<TTag>() where TTag : ISystemTag
        => EcsCombatPhaseDispatcher.Instance.Dispatch<TTag>(Entity.GetComponent<CombatEncounterComponent>()!, Phase);
}

/// <summary>把短命斗法单位路由到同场派发根。单位资源仍只写 CombatantComponent.State 指向的同一份状态。</summary>
internal sealed class DuelActorComponent : YuoComponent
{
    internal long BattleEntityId { get; set; }

    /// <summary>解析该单位归属的斗法派发根组件；找不到时快速失败。</summary>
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

    /// <summary>在当前 Fiber 的世界内创建斗法宿主与双阵营单位实体，并挂接战斗触发器表面。</summary>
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

    /// <summary>解绑触发器接收器、重置单位实体句柄并强制销毁全部临时斗法实体。</summary>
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

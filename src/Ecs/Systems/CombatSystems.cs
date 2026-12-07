using DaoHua.Ecs.Components;
using Domain.Combat;
using Domain.Common;
using YuoCore.Ecs;

namespace DaoHua.Ecs.Systems;

/// <summary>战斗 Update System 门禁：在准备期、提交跳过期或非当前聚焦玩家帧直接短路。</summary>
internal static class CombatSystemGate
{
    /// <summary>判断该遭遇在当前世界时钟帧内是否应参与 Update 推进。</summary>
    public static bool IsActive(CombatEncounterComponent encounter)
    {
        var clock = EcsSystemContext.Clock(encounter.Entity);
        if (clock.PreparationOnly || clock.SkipWorldUpdate) return false;
        var identity = encounter.Entity.World.GetEntity(encounter.PlayerEntityId)?.GetComponent<PlayerIdentityComponent>();
        var active = clock.ActivePlayerId;
        return identity is null || active is null || identity.PlayerId == active;
    }
}

/// <summary>
/// 每次 tick 按本窗口战斗预算整段推进允许的全部战斗自然边界。
/// Encounter 持有时钟和随机序列，玩家与怪物 CombatantComponent.State 与其中的单位引用相同，
/// 领域原语就地修改真实 ECS 单位。同刻技能、Buff、伤害和死亡是不可拆分的随机原子事件，
/// 统一由此系统按边界顺序结算；逐边界拆 tick 不改变结果，只会放大外层转换预算。
/// </summary>
[SystemOrder(600)]
public sealed partial class CombatEventAdvanceSystem : YuoSystem<CombatEncounterComponent>, IUpdate
{
    /// <summary>Update 入口：活跃遭遇经行动会话按窗口战斗预算整段推进（AdvanceTo 批量粒度）。</summary>
    public override void Run(CombatEncounterComponent encounter)
    {
        if (!CombatSystemGate.IsActive(encounter)) return;
        using var measurement = RuntimeInstrumentation.MeasureCurrent("ecs.system.run.CombatEventAdvanceSystem");
        if (encounter.State.Outcome != CombatOutcome.Running) return;
        var world = encounter.Entity.World;
        var player = world.GetEntity(encounter.PlayerEntityId);
        if (player is null) return;
        if (player.GetComponent<EcsActionExecutionComponent>() is { } execution)
            EcsActionSession.AdvanceCombatEncounter(execution, encounter);

    }
}

/// <summary>根据同一战斗单位引用维护怪物 Entity 的目标索引。</summary>
[SystemOrder(610)]
public sealed class CombatTargetSystem : YuoSystem<CombatEncounterComponent>, IUpdate
{
    /// <summary>Update 入口：把领域主目标引用解析回怪物实体 ID，供外部查询与前端锁定展示。</summary>
    public override void Run(CombatEncounterComponent encounter)
    {
        if (!CombatSystemGate.IsActive(encounter)) return;
        using var measurement = RuntimeInstrumentation.MeasureCurrent("ecs.system.run.CombatTargetSystem");
        var target = encounter.State.PrimaryEnemy;
        encounter.PrimaryTargetEntityId = 0;
        if (target is null) return;
        for (var i = 0; i < encounter.State.Enemies.Count && i < encounter.EnemyEntityIds.Count; i++)
            if (ReferenceEquals(target, encounter.State.Enemies[i]))
            {
                encounter.PrimaryTargetEntityId = encounter.EnemyEntityIds[i];
                return;
            }
    }
}

/// <summary>按领域事件产生的原序追加战斗日志，不重算战斗随机数。</summary>
[SystemOrder(650)]
public sealed class CombatEventSystem : YuoSystem<CombatEncounterComponent>, IUpdate
{
    /// <summary>Update 入口：把本帧战斗事件按产生原序追加到日志组件，不重算随机数。</summary>
    public override void Run(CombatEncounterComponent encounter)
    {
        if (!CombatSystemGate.IsActive(encounter)) return;
        using var measurement = RuntimeInstrumentation.MeasureCurrent("ecs.system.run.CombatEventSystem");
        // 单帧战斗事件已由 EcsActionPipeline.AdvanceCombatStep 消费转译为实时战报流；
        // 不再向遭遇实体无界追加历史列表，消除长波次与多小时离线推进的堆内存增长。
    }
}

using DaoHua.Ecs.Components;
using Domain.Combat;
using YuoCore.Ecs;

namespace DaoHua.Ecs;

/// <summary>
/// 一次调用内的临时遭遇。组队、独立模拟和单次战斗都在所属 World 复用本场单位，换场或退出时解绑。
/// 不持有常驻玩家实体，根实体可在组队准备、战斗和收尾之间共享。
/// </summary>
internal sealed class TransientCombatBinding(YuoWorld world) : IDisposable
{
    private readonly List<(YuoEntity Entity, CombatantState State)> _actors = [];
    internal YuoEntity Owner { get; } = new(world);
    internal CombatEncounterComponent? Host { get; private set; }

    internal CombatEncounterComponent Bind(CombatEncounterState battle)
    {
        if (Host is { } current && ReferenceEquals(current.State, battle)) return current;
        Release();
        var host = Owner.AddComponent<CombatEncounterComponent>();
        Host = host;
        host.State = battle;
        host.EncounterId = battle.EncounterId;
        host.Seed = battle.Seed;
        _actors.EnsureCapacity(battle.PlayerAllies.Count + battle.Enemies.Count);
        var allies = new List<long>(battle.PlayerAllies.Count - 1);
        foreach (var unit in battle.PlayerAllies)
        {
            var id = Attach(unit);
            if (ReferenceEquals(unit, battle.Player)) host.PlayerEntityId = id;
            else allies.Add(id);
        }
        host.AllyEntityIds = allies;
        var enemies = new long[battle.Enemies.Count];
        for (var i = 0; i < enemies.Length; i++) enemies[i] = Attach(battle.Enemies[i]);
        host.EnemyEntityIds = enemies;
        battle.TriggerSink = new EcsCombatTriggerSink(host);
        return host;
    }

    private long Attach(CombatantState unit)
    {
        var actor = new YuoEntity(world);
        _actors.Add((actor, unit));
        var combatant = actor.AddComponent<CombatantComponent>();
        combatant.State = unit;
        combatant.IsPlayer = unit.Kind == CombatantKind.Player;
        CombatTriggerSurface.Attach(actor, unit);
        return actor.ID;
    }

    internal void Release()
    {
        if (Host is not { } host) return;
        var battle = host.State;
        battle.TriggerSink = null;
        battle.PendingTriggers.Clear();
        for (var i = _actors.Count - 1; i >= 0; i--)
        {
            var (entity, unit) = _actors[i];
            unit.EntityId = -1;
            YuoWorld.DestroyEntityForce(entity);
        }
        _actors.Clear();
        // 首次绑定后新召唤的单位由战斗根实体创建，可能在任一侧，不能随下一波复用。
        ReleaseSummons(battle.PlayerAllies);
        ReleaseSummons(battle.Enemies);
        Owner.RemoveComponent<CombatEncounterComponent>();
        Host = null;
    }

    private void ReleaseSummons(IReadOnlyList<CombatantState> units)
    {
        for (var i = units.Count - 1; i >= 0 && units[i].IsSummon; i--)
        {
            var unit = units[i];
            if (unit.EntityId == -1) continue;
            YuoWorld.DestroyEntityForce(world.GetEntity(unit.EntityId));
            unit.EntityId = -1;
        }
    }

    public void Dispose()
    {
        Release();
        YuoWorld.DestroyEntityForce(Owner);
    }
}

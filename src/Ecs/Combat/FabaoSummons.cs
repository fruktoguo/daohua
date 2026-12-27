using DaoHua.Ecs.Components;
using Domain.Combat;
using YuoCore.Ecs;

namespace DaoHua.Ecs.Combat;

/// <summary>功法与三生镜共用的战内召唤物。只在登场时取面板，后续出手、承伤与选敌沿用所在阵营的战斗相位。</summary>
internal static class FabaoSummons
{
    private const string Mirror = "item.fabao-sanshengjing";
    private const string Crab = "ability.huanchaojia";
    private const string Crow = "ability.zhaoyingya";

    internal static void Summon(CombatEncounterState encounter, CombatantState unit, string id, double mirrorMana = 0)
    {
        var panel = CombatantState.ResolveDisplayStats(unit.Stats, unit.Buffs, unit.ThreatBonusPoints, unit.BonusAbsorptionPoints) with
        {
            DamageKind = CombatDamageKind.Physical,
            Effects = CombatEffectProfile.Empty,
            Traits = null,
            TraitLevels = null,
            EquipmentPassives = default
        };
        var stats = id switch
        {
            Mirror when mirrorMana > 0 => panel,
            Crab => panel with
            {
                MaxHitpoints = panel.MaxHitpoints * 0.4,
                Defense = panel.Defense * 1.5,
                AttackPower = panel.AttackPower * 0.25,
                Element = CombatElement.Water
            },
            Crow => panel with
            {
                MaxHitpoints = panel.MaxHitpoints * 0.2,
                Defense = panel.Defense * 0.5,
                AttackPower = panel.SpellAttack * 0.35,
                AttackSpeedPoints = panel.AttackSpeedPoints + 80,
                Element = CombatElement.Metal
            },
            _ => throw new InvalidOperationException($"未知召唤来源：{id}")
        };
        // 同刻出手不能抢先撤掉仍待结算的旧单位，也不能让新召唤物抢走本波已选定的目标。
        if (encounter.ActiveWave is SimultaneousCombatWave wave)
            (wave.Summons ??= []).Add((unit, id, stats, mirrorMana));
        else
            Enter(encounter, unit, id, stats, mirrorMana);
    }

    internal static void Enter(CombatEncounterState encounter, CombatantState owner, string id, CombatantStats stats, double mirrorMana)
    {
        if (owner.Summons is { } existing)
            for (var i = existing.Count - 1; i >= 0; i--)
                if (existing[i].SummonSourceId == id) Leave(encounter, existing[i]);

        var count = id == Mirror ? 2 : 1;
        for (var slot = 0; slot < count; slot++)
        {
            var key = CombatSummonSnapshot.UnitId(owner.Side, owner.SideIndex, id, slot);
            var summon = new CombatantState(key, stats, side: owner.Side, kind: CombatantKind.Summon)
            {
                Name = id switch { Crab => "潮甲蟹", Crow => "影鸦", _ => $"分身{slot + 1}" },
                SummonerIndex = owner.SideIndex,
                SummonSourceId = id,
                MirrorMana = mirrorMana,
                SummonExpiresAtSeconds = encounter.ElapsedSeconds + 12
            };
            if (id == Crab) summon.Threat += 300;
            summon.PendingActionDurationSeconds = Math.Max(1e-9, CombatBuildTraits.BasicAttackSeconds(summon));
            summon.NextAttackAtSeconds = encounter.ElapsedSeconds + summon.PendingActionDurationSeconds;
            if (encounter.TriggerSink is EcsCombatTriggerSink sink)
            {
                var root = sink.RequireHost(encounter).Entity;
                var actor = root.AddChild();
                actor.EntityName = key;
                actor.AddComponent<CombatantComponent>().State = summon;
                if (root.GetComponent<DuelBattleComponent>() is not null)
                    actor.AddComponent<DuelActorComponent>().BattleEntityId = root.ID;
                CombatTriggerSurface.Attach(actor, summon);
            }
            encounter.AddSummon(owner, summon);
            encounter.StatsBook?.Register(key, summon.Name, CombatStatUnitKind.Ally);
        }
        encounter.NotifyAliveCountsChanged();
    }

    /// <summary>自然时钟到期先于同刻出手；击杀在当前相位完成后收口，避免遍历群攻目标时移位。</summary>
    internal static void Expire(CombatEncounterState encounter, bool ending = false)
    {
        var changed = false;
        // 两侧的临时召唤物都会提供自然边界，必须在该时刻一起退场，否则会反复选中同一到期点。
        Sweep(encounter.SideA, keepFallen: false);
        Sweep(encounter.SideB, keepFallen: !encounter.IsSymmetric);
        if (changed && !ending) encounter.NotifyAliveCountsChanged();

        void Sweep(IReadOnlyList<CombatantState> units, bool keepFallen)
        {
            for (var i = units.Count - 1; i >= 0; i--)
            {
                var unit = units[i];
                if (unit.SummonSourceId is null) break;
                // 阵亡的 PvE 敌人仍占原阵容下标，不再提供自然到期点。同源替换时由 Enter 统一摘除。
                if (!ending && (unit.IsAlive ? unit.SummonExpiresAtSeconds > encounter.ElapsedSeconds + 1e-12 : keepFallen))
                    continue;
                changed |= unit.IsAlive;
                Leave(encounter, unit);
            }
        }
    }

    private static void Leave(CombatEncounterState encounter, CombatantState summon)
    {
        encounter.RemoveSummon(summon);
        summon.Hitpoints = 0;
        if (encounter.TriggerSink is EcsCombatTriggerSink sink)
        {
            var world = sink.RequireHost(encounter).Entity.World;
            YuoWorld.DestroyEntityForce(world.GetEntity(summon.EntityId));
            summon.EntityId = -1;
        }
    }
}

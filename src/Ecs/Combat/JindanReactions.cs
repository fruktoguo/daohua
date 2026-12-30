using Domain.Combat;

namespace DaoHua.Ecs;

/// <summary>金丹四珍的开场、技能扣灵与单段落伤反应；数值均取事件实值，不再乘装备强化。</summary>
internal static class JindanReactions
{
    /// <summary>只在实际扣血后叠层；同刻波次也逐段取整，不把多段零头合并。</summary>
    internal static void Zhenhai(CombatantState attacker, CombatantState target, double actual)
    {
        if ((target.Stats.EquipmentPassives & EquipmentPassives.Zhenhai) == 0 || attacker.Side == target.Side
            || actual * 100 <= target.Stats.MaxHitpoints) return;
        var stacks = target.BuffStacks(CombatEquipmentRules.ZhenhaiId) + Math.Floor(actual * 100 / target.Stats.MaxHitpoints);
        target.SetBuff(new(CombatEquipmentRules.ZhenhaiId, CombatTraitRules.BattleLifetimeSeconds, stacks, "镇海", ResetOnWave: true,
            Effects: [new(BuffEffectChannel.PhysicalSpellDamageReductionPoints, 1)]));
    }

    /// <summary>扣灵时选取血量比例最低的存活友方，沿用甘露的保高、到期合并与同刻延后提交。</summary>
    internal static void Tongxin(CombatEncounterState encounter, CombatantState caster, double paid)
    {
        var stacks = Math.Floor(paid * 30 / 100);
        if (stacks < 1) return;
        var target = DeterministicCombatEngine.LowestHitpointsRatioAlly(encounter.AlliesOf(caster));
        if (target is null) return;
        var dew = new CombatBuffState("buff.ganlu", encounter.ElapsedSeconds + 10, stacks, "甘露",
            Effects: [new(BuffEffectChannel.HpRegenPerSecond, 1)], SourceUnitId: caster.Id);
        var granted = CombatBuffTags.GrantAbility(encounter, caster, target, dew, stacks, keepMax: true);
        if (granted > 0)
            encounter.ActionRecorder?.RecordBuff(caster, target, dew.BuffId, granted, DuelRecordActionKind.Trait,
                encounter.ElapsedSeconds, "equipment.jindan-40");
    }

    /// <summary>先冻结两侧开场人数，再一次写入净行速；双方互偷抵消时仍保留标记，换波不再偷取。</summary>
    internal static void Qieying(CombatEncounterState encounter)
    {
        var a = Count(encounter.PlayerAllies);
        var b = Count(encounter.Enemies);
        if (a.Wearers == 0 && b.Wearers == 0) return;
        Apply(encounter.PlayerAllies, b);
        Apply(encounter.Enemies, a);

        static bool CanSteal(CombatantState unit) => (unit.Stats.EquipmentPassives & EquipmentPassives.Qieying) != 0
            && unit.BuffStacks(CombatEquipmentRules.QieyingId) == 0;

        static (int Alive, int Wearers) Count(IReadOnlyList<CombatantState> side)
        {
            int alive = 0, wearers = 0;
            for (var i = 0; i < side.Count; i++)
            {
                if (!side[i].IsAlive) continue;
                alive++;
                if (CanSteal(side[i])) wearers++;
            }
            return (alive, wearers);
        }

        static void Apply(IReadOnlyList<CombatantState> side, (int Alive, int Wearers) opponents)
        {
            for (var i = 0; i < side.Count; i++)
            {
                var unit = side[i];
                if (!unit.IsAlive) continue;
                var steals = CanSteal(unit);
                if (!steals && opponents.Wearers == 0) continue;
                var points = 10d * ((steals ? opponents.Alive : 0) - opponents.Wearers);
                unit.SetBuff(new(CombatEquipmentRules.QieyingId, CombatTraitRules.BattleLifetimeSeconds, Name: "窃影",
                    Effects: [new(BuffEffectChannel.ActionSpeedPoints, points)]));
            }
        }
    }
}

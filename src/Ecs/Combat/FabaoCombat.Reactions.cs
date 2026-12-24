using DaoHua.Ecs.Systems;
using Domain.Combat;

namespace DaoHua.Ecs;

internal static partial class FabaoCombat
{
    internal static bool ActionPaused(CombatantState unit)
        => unit.BuffTotal(BuffEffectChannel.PauseAction) > 0;

    internal static void Stun(CombatEncounterState encounter, CombatantState target, double seconds)
    {
        if (encounter.ActiveWave is SimultaneousCombatWave wave)
        {
            wave.RecordStun(target, seconds);
            return;
        }
        if (!target.IsAlive) return;
        // 敌方强制打断不同于离场撤销：起手实付和冷却已生效，不退款，也不撤销翻天印所得护盾。
        target.PendingSkillIndex = -1;
        target.PendingActionDurationSeconds = 0;
        target.TunriMana = 0;
        CombatEquipmentReactions.MarkGuichao(target, 0);
        target.RemoveBuffsWhere(b => IsChannel(target, b.BuffId));
        RequireDecision(encounter, target);
        Pause(target, "buff.xuanyun", "眩晕", encounter.ElapsedSeconds + seconds);
    }

    private static void Pause(CombatantState unit, string id, string name, double until)
    {
        foreach (var b in unit.Buffs)
            if (b.BuffId == id) until = Math.Max(until, b.ExpiresAtSeconds);
        unit.SetBuff(new(id, until, 1, name, true, Effects: [new(BuffEffectChannel.PauseAction, 1)]));
    }

    // 独立于控制本身，保证提前净化、重连后也只重新起手，不凭空补一次普攻。
    internal static void RequireDecision(CombatEncounterState encounter, CombatantState target)
    {
        target.NextAttackAtSeconds = encounter.ElapsedSeconds;
        target.SetBuff(new("action.replan", CombatTraitRules.BattleLifetimeSeconds, 1, "待出手", true));
    }

    internal static bool IsDue(CombatEncounterState encounter, CombatantState unit)
    {
        if (!unit.IsAlive || unit.IsTimeFrozen || ActionPaused(unit) || unit.NextAttackAtSeconds > encounter.ElapsedSeconds + 1e-12)
            return false;
        if (unit.BuffStacks("action.replan") == 0) return true;
        unit.RemoveBuffsWhere(static b => b.BuffId == "action.replan");
        var opponents = encounter.OpponentsOf(unit);
        var side = CombatActSystem.SymmetricUnitSide(encounter.Seed, unit.Side, unit.SideIndex);
        var target = DeterministicCombatEngine.SelectTarget(opponents, encounter.Seed, side, unit.AttackCount, CombatActSystem.SymmetricDecideTargetChannel);
        CombatActSystem.DecideNextAction(encounter, unit, encounter.AlliesOf(unit), opponents, target);
        return false;
    }

    internal static void OnDamage(CombatEncounterState encounter, CombatantState attacker, CombatantState target,
        double actual, bool elemental, SimultaneousCombatWave? wave = null, object? action = null)
    {
        if (actual <= 0) return;
        if (elemental && target.IsAlive && attacker.BuffTotal(BuffEffectChannel.WaterDamageBonusPoints) > 0
            && target.BuffStacks("buff.bingdong") == 0)
        {
            var stacks = target.BuffStacks("buff.jiansu");
            if (stacks >= 50)
            {
                target.RemoveBuffsWhere(static b => b.BuffId == "buff.jiansu");
                Pause(target, "buff.bingdong", "冰冻", encounter.ElapsedSeconds + 2);
            }
            else
                target.SetBuff(new("buff.jiansu", encounter.ElapsedSeconds + 5,
                    Math.Min(50, stacks + Math.Ceiling(Power(attacker.FabaoPaidMana))), "减速", true,
                    Effects: [new(BuffEffectChannel.ActionSpeedPoints, -1)]));
        }
        HealHolders(encounter.SideA);
        HealHolders(encounter.SideB);

        void HealHolders(IReadOnlyList<CombatantState> side)
        {
            for (var i = 0; i < side.Count; i++)
            {
                var holder = side[i];
                var paid = holder.FabaoPaidMana;
                if (holder.FabaoItemId != Banner || !holder.IsAlive || paid <= 0) continue;
                var heal = PvpSettlement.FinalAmount(encounter, actual * (0.15 * paid / (paid + 5000))
                    * DeterministicCombatEngine.HealingReceivedMultiplier(holder));
                if (wave is not null)
                {
                    wave.RecordHeal(encounter, holder, holder, DuelRecordEffectKind.Heal, heal, Banner, action: action);
                    continue;
                }
                heal = Math.Min(heal, holder.Stats.MaxHitpoints - holder.Hitpoints);
                if (heal <= 0) continue;
                holder.Hitpoints += heal;
                holder.SyncDerivedStacks();
                encounter.StatsBook?.RecordHealing(holder, false, heal, Banner);
                encounter.ActionRecorder?.RecordHeal(holder, holder, DuelRecordEffectKind.Heal, heal, Banner);
                (encounter.DerivedEvents ??= []).Add(new CombatEvent(encounter.ElapsedSeconds, holder.Id, holder.Id,
                    0, true, CombatDamageKind.True, holder.Hitpoints) { Healing = heal, AbilityId = Banner });
            }
        }
    }
}

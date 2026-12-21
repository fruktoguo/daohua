using DaoHua.Ecs.Combat;
using DaoHua.Ecs.Systems;
using Domain.Combat;
using Domain.Player;

namespace DaoHua.Ecs;

/// <summary>法宝由战斗整秒相位驱动；持续态与铃声相位随战内 Buff 一同保存。</summary>
internal static partial class FabaoCombat
{
    private const string Mirror = "item.fabao-sanshengjing";
    private const string Swords = "item.fabao-wanjianxia";
    internal const string Banner = "item.fabao-shixuefan";
    private const string Seal = "item.fabao-fantianyin";
    private const string Bell = "item.fabao-dangmoling";
    private const double Upkeep = 600;

    internal static void Tick(CombatEncounterState encounter, CombatantState unit)
    {
        FabaoResources.Charge(unit);
        var id = unit.FabaoItemId;
        if (!unit.IsAlive || !unit.FabaoEnabled || string.IsNullOrEmpty(id))
        {
            Stop(unit);
            return;
        }
        switch (id)
        {
            case "item.fabao-zijinhulu":
                if (unit.FabaoMana > 0 && unit.Hitpoints < unit.Stats.MaxHitpoints * 0.5)
                {
                    unit.Shield += unit.FabaoMana;
                    unit.FabaoMana = 0;
                }
                return;
            case Mirror:
            case Swords:
                if (unit.FabaoMana < FabaoRules.MaxMana(id) || !DeterministicCombatEngine.AnyAlive(encounter.OpponentsOf(unit))) return;
                unit.FabaoMana = 0;
                if (id == Mirror) FabaoSummons.Summon(encounter, unit, Mirror);
                else Strike(encounter, unit);
                return;
        }
        if (unit.FabaoMana < Upkeep)
        {
            Stop(unit);
            return;
        }
        unit.FabaoMana -= Upkeep;
        // 法宝整秒消费，上一秒的效果一直保留到本拍供灵完成（翻天印也计本次供灵）。
        var previous = unit.BuffStacks(id);
        if (id != Bell && previous > 0) return;
        var phase = id == Bell ? previous % 3 + 1 : 1;
        var active = id switch
        {
            "item.fabao-bihuozhao" => new CombatBuffState(id, CombatTraitRules.BattleLifetimeSeconds, 1, "避火罩", true,
                Effects: [new(BuffEffectChannel.FireDamageReductionPoints, 100)]),
            "item.fabao-xuanbingzhu" => new CombatBuffState(id, CombatTraitRules.BattleLifetimeSeconds, 1, "玄冰珠", true,
                Effects: [new(BuffEffectChannel.WaterDamageBonusPoints, 30)]),
            Banner => new CombatBuffState(id, CombatTraitRules.BattleLifetimeSeconds, 1, "嗜血幡", true),
            Seal => new CombatBuffState(id, CombatTraitRules.BattleLifetimeSeconds, 1, "翻天印", true),
            Bell => new CombatBuffState(id, CombatTraitRules.BattleLifetimeSeconds, phase, "荡魔铃", true),
            _ => throw new InvalidOperationException($"未知法宝：{id}")
        };
        unit.SetBuff(active);
        if (id == "item.fabao-bihuozhao") ConvertBurn(unit);
        if (id != Bell || phase != 1) return;
        foreach (var ally in encounter.AlliesOf(unit))
            if (ally.IsAlive) ally.CleanseDebuffs(1, false);
        foreach (var enemy in encounter.OpponentsOf(unit))
            if (enemy.IsAlive) DispelOne(enemy);
    }

    internal static void Stop(CombatantState unit)
        => unit.RemoveBuffsWhere(static b => FabaoRules.IsFabao(b.BuffId));

    /// <summary>只在自身实付时结算，不包括夺灵、法宝槽消费或回复。波次内护盾与其他护盾一同提交。</summary>
    internal static void OnManaSpent(CombatantState unit, double amount, SimultaneousCombatWave? wave = null)
    {
        if (amount <= 0 || unit.FabaoItemId != Seal || unit.BuffStacks(Seal) <= 0) return;
        if (wave is null) unit.Shield += amount;
        else wave.AddShieldGain(unit, amount);
    }

    internal static CombatElement ResolveElement(CombatantState unit, CombatElement element)
        => unit.BuffTotal(BuffEffectChannel.WaterDamageBonusPoints) > 0
            ? CombatElement.Water : CombatTraitRules.ResolveDamageElement(unit.Stats.Traits, element);

    internal static void ConvertBurn(CombatantState unit)
    {
        if (unit.BuffTotal(BuffEffectChannel.FireDamageReductionPoints) <= 0) return;
        CombatBuffState? burn = null, dew = null;
        foreach (var b in unit.Buffs)
        {
            if (b.BuffId == CombatTraitRules.RanhunBuffId) burn = b;
            if (b.BuffId == "buff.ganlu") dew = b;
        }
        if (burn is null) return;
        unit.RemoveBuffsWhere(static b => b.BuffId == CombatTraitRules.RanhunBuffId);
        unit.SetBuff(new CombatBuffState("buff.ganlu", CombatTraitRules.MergeBuffExpiry(dew?.ExpiresAtSeconds, burn.ExpiresAtSeconds),
            Math.Max(burn.Stacks, dew?.Stacks ?? 0), "甘露", Effects: [new(BuffEffectChannel.HpRegenPerSecond, 1)], SourceUnitId: unit.Id));
    }

    /// <summary>同净化顺序：先层数后时长；不驱散天象、固有状态、引导进度与阵盘。</summary>
    internal static bool DispelOne(CombatantState target)
    {
        CombatBuffState? best = null;
        foreach (var b in target.Buffs)
        {
            if (b.Stacks <= 0 || b.ExpiresAtSeconds >= CombatTraitRules.BattleLifetimeSeconds
                || !b.BuffId.StartsWith("buff.", StringComparison.Ordinal) || CombatDebuffRules.IsEnvironmentRuleBuff(b.BuffId)
                || CombatDebuffRules.IsDebuff(b) || IsChannel(target, b.BuffId)) continue;
            if (best is null || b.Stacks > best.Stacks || b.Stacks == best.Stacks && b.ExpiresAtSeconds > best.ExpiresAtSeconds)
                best = b;
        }
        if (best is null) return false;
        target.RemoveBuffsWhere(b => ReferenceEquals(b, best));
        return true;
    }

    private static bool IsChannel(CombatantState unit, string id)
    {
        foreach (var slot in unit.Skills)
            if (CombatBuffSpec.ReadChannel(slot.Ability)?.BuffId == id) return true;
        return false;
    }

    private static void Strike(CombatEncounterState encounter, CombatantState unit)
    {
        var side = CombatActSystem.SymmetricUnitSide(encounter.Seed, unit.Side, unit.SideIndex);
        var opponents = encounter.OpponentsOf(unit);
        for (var i = 0; i < 12 && unit.IsAlive; i++)
        {
            var target = DeterministicCombatEngine.SelectTarget(opponents, encounter.Seed, side, unit.AttackCount, 120, encounter: encounter);
            if (target is null) break;
            var stats = unit.EffectiveStats;
            var attack = stats with { AttackPower = stats.AttackPower + 0.3 * stats.SpellAttack, DamageKind = CombatDamageKind.Physical };
            encounter.ActionRecorder?.BeginAction(encounter.ElapsedSeconds, unit, DuelRecordActionKind.Item, Swords);
            try
            {
                List<CombatEvent>? events = null;
                CombatActSystem.ResolveAttack(encounter, unit, target, side, encounter.ElapsedSeconds, ref events, out _,
                    statsOverride: attack, abilityId: Swords, finalSkillPower: true);
                if (events is not null) (encounter.DerivedEvents ??= []).AddRange(events);
            }
            finally { encounter.ActionRecorder?.EndAction(); }
        }
    }
}

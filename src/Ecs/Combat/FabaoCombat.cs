using DaoHua.Ecs.Combat;
using DaoHua.Ecs.Systems;
using Domain.Combat;
using Domain.Player;

namespace DaoHua.Ecs;

/// <summary>法宝由战斗整秒相位驱动；只有扣费步骤读取容量，效果由实付量决定。</summary>
internal static partial class FabaoCombat
{
    private const string Mirror = "item.fabao-sanshengjing";
    private const string Swords = "item.fabao-wanjianxia";
    internal const string Banner = "item.fabao-shixuefan";
    private const string Seal = "item.fabao-fantianyin";
    private const string Bell = "item.fabao-dangmoling";
    private const double RingCost = 30000;

    private static double Power(double paid) => 2 * paid / (paid + 10000);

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
                if (encounter.PoJing?.Stage == PoJingTrial.JieYing) return;
                if (unit.FabaoMana < unit.MaxFabaoMana || !DeterministicCombatEngine.AnyAlive(encounter.OpponentsOf(unit))) return;
                var spent = unit.FabaoMana;
                unit.FabaoMana = 0;
                if (id == Mirror) FabaoSummons.Summon(encounter, unit, Mirror, spent);
                else Strike(encounter, unit, spent);
                return;
        }
        var capacity = unit.MaxFabaoMana;
        var paid = capacity * 0.06;
        // 连续供灵与维持叠加舍入尾差，末拍按容量相对误差归零，威能仍按定额计算。
        var tolerance = capacity * 1e-12;
        if (unit.FabaoMana + tolerance < paid)
        {
            Stop(unit);
            return;
        }
        var remaining = unit.FabaoMana - paid;
        unit.FabaoMana = Math.Abs(remaining) <= tolerance ? 0 : remaining;
        // 法宝整秒消费，上一秒的效果一直保留到本拍供灵完成（翻天印也计本次供灵）。
        var first = unit.FabaoPaidMana == 0;
        var refresh = unit.FabaoPaidMana != paid;
        unit.FabaoPaidMana = paid;
        if (refresh) Activate(unit, id, paid);
        if (id != Bell) return;
        if (!first)
        {
            unit.FabaoBellCarry += paid;
            if (unit.FabaoBellCarry < RingCost) return;
            unit.FabaoBellCarry %= RingCost;
        }
        foreach (var ally in encounter.AlliesOf(unit))
            if (ally.IsAlive) ally.CleanseDebuffs(1, false);
        foreach (var enemy in encounter.OpponentsOf(unit))
            if (enemy.IsAlive) DispelOne(enemy);
    }

    private static void Activate(CombatantState unit, string id, double paid)
    {
        var active = id switch
        {
            "item.fabao-bihuozhao" => new CombatBuffState(id, CombatTraitRules.BattleLifetimeSeconds, Math.Ceiling(100 * Power(paid)), "避火罩", true,
                Effects: [new(BuffEffectChannel.FireDamageReductionPoints, 1)]),
            "item.fabao-xuanbingzhu" => new CombatBuffState(id, CombatTraitRules.BattleLifetimeSeconds, Math.Ceiling(30 * Power(paid)), "玄冰珠", true,
                Effects: [new(BuffEffectChannel.WaterDamageBonusPoints, 1)]),
            Banner => new CombatBuffState(id, CombatTraitRules.BattleLifetimeSeconds, 1, "嗜血幡", true),
            Seal => new CombatBuffState(id, CombatTraitRules.BattleLifetimeSeconds, 1, "翻天印", true),
            Bell => new CombatBuffState(id, CombatTraitRules.BattleLifetimeSeconds, 1, "荡魔铃", true),
            _ => throw new InvalidOperationException($"未知法宝：{id}")
        };
        unit.SetBuff(active);
        if (id == "item.fabao-bihuozhao") ConvertBurn(unit);
    }

    internal static void Stop(CombatantState unit)
    {
        unit.FabaoPaidMana = 0;
        unit.FabaoBellCarry = 0;
        unit.RemoveBuffsWhere(static b => FabaoRules.IsFabao(b.BuffId));
    }

    internal static double SealShield(double paidMana, double amount) => amount * (1.5 * paidMana / (paidMana + 5000));

    /// <summary>只在自身实付时结算，不包括夺灵、法宝槽消费或回复。波次内护盾与其他护盾一同提交。</summary>
    internal static void OnManaSpent(CombatantState unit, double amount, SimultaneousCombatWave? wave = null)
    {
        if (amount <= 0 || unit.FabaoItemId != Seal || unit.FabaoPaidMana <= 0) return;
        var shield = SealShield(unit.FabaoPaidMana, amount);
        if (wave is null) unit.Shield += shield;
        else wave.AddShieldGain(unit, shield);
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
            Math.Max(Math.Ceiling(burn.Stacks * Power(unit.FabaoPaidMana)), dew?.Stacks ?? 0), "甘露",
            Effects: [new(BuffEffectChannel.HpRegenPerSecond, 1)], SourceUnitId: unit.Id));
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

    private static void Strike(CombatEncounterState encounter, CombatantState unit, double paid)
    {
        var multiplier = 2 * paid / (paid + 165000);
        var side = CombatActSystem.SymmetricUnitSide(encounter.Seed, unit.Side, unit.SideIndex);
        var opponents = encounter.OpponentsOf(unit);
        for (var i = 0; i < 12 && unit.IsAlive; i++)
        {
            var target = DeterministicCombatEngine.SelectTarget(opponents, encounter.Seed, side, unit.AttackCount, 120, encounter: encounter);
            if (target is null) break;
            var stats = unit.EffectiveStats;
            var attack = stats with { AttackPower = (stats.AttackPower + 0.3 * stats.SpellAttack) * multiplier, DamageKind = CombatDamageKind.Physical };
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

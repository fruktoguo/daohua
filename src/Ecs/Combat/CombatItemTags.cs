using Domain.Combat;
using Domain.Simulation;
using YuoCore.Ecs;

namespace DaoHua.Ecs;

internal interface ICombatLandTalisman : ISystemTag;
internal interface ICombatRestoreMedicine : ISystemTag;
internal interface ICombatPayTalisman : ISystemTag;
internal interface ICombatGrantItemShield : ISystemTag;

internal readonly record struct CombatTalismanHit(CombatEncounterState Encounter, CombatantState Attacker,
    CombatantState Target, double Power);
internal readonly record struct CombatMedicineRestore(CombatantState? Unit, IPlayerResourceContext? Pool,
    double Hitpoints, double Manapoints, bool SyncDerivedOnHealing);
internal readonly record struct CombatTalismanPayment(CombatantState? Unit, IPlayerResourceContext? Pool,
    double Hitpoints, double Manapoints, CombatEncounterState? DuelCostEncounter);
internal readonly record struct CombatItemShield(CombatantState Unit, double Amount);

internal sealed class CombatItemInboxComponent : YuoComponent
{
    internal CombatTalismanHit Strike;
    internal CombatMedicineRestore Medicine;
    internal CombatTalismanPayment Payment;
    internal CombatItemShield Shield;
    internal (double Damage, double Actual) StrikeResult;
    internal (double Healed, double Mana) MedicineResult;
    internal double HitpointsSpent;
    internal bool Consumed;
}

/// <summary>药的资源恢复和符的命中实伤在原账点消费，外层玩法仍按各自规则记战报、冷却与扣件。</summary>
internal static class CombatItemTags
{
    internal static (double Damage, double Actual) LandTalisman(CombatEncounterState encounter,
        CombatantState attacker, CombatantState target, double damage)
    {
        var hit = new CombatTalismanHit(encounter, attacker, target, damage);
        if (FindInbox(encounter) is not { } inbox) return ApplyHit(in hit);
        var previous = (inbox.Strike, inbox.StrikeResult, inbox.Consumed);
        inbox.Strike = hit;
        try
        {
            Dispatch<ICombatLandTalisman>(inbox);
            return inbox.StrikeResult;
        }
        finally { (inbox.Strike, inbox.StrikeResult, inbox.Consumed) = previous; }
    }

    internal static (double Healed, double Mana) RestoreMedicine(CombatEncounterState? encounter,
        CombatantState? unit, IPlayerResourceContext? pool, double hp, double mp, bool syncDerivedOnHealing = true)
    {
        var medicine = new CombatMedicineRestore(unit, pool, hp, mp, syncDerivedOnHealing);
        if (FindInbox(encounter) is not { } inbox) return ApplyMedicine(in medicine);
        var previous = (inbox.Medicine, inbox.MedicineResult, inbox.Consumed);
        inbox.Medicine = medicine;
        try
        {
            Dispatch<ICombatRestoreMedicine>(inbox);
            return inbox.MedicineResult;
        }
        finally { (inbox.Medicine, inbox.MedicineResult, inbox.Consumed) = previous; }
    }

    internal static (double Damage, double Actual) ApplyHit(in CombatTalismanHit hit)
        => CombatDamageSettlement.Apply(hit.Encounter, hit.Attacker, hit.Target, hit.Power);

    internal static (double Healed, double Mana) ApplyMedicine(in CombatMedicineRestore medicine)
    {
        if (medicine.Unit is { } unit)
        {
            var hpBefore = unit.Hitpoints;
            var mpBefore = unit.Manapoints;
            unit.Hitpoints = Math.Min(unit.Stats.MaxHitpoints, unit.Hitpoints + medicine.Hitpoints);
            unit.Manapoints = Math.Min(unit.Stats.MaxManapoints, unit.Manapoints + medicine.Manapoints);
            var healed = unit.Hitpoints - hpBefore;
            if (medicine.SyncDerivedOnHealing && healed > 0) unit.SyncDerivedStacks();
            return (healed, unit.Manapoints - mpBefore);
        }
        var resources = medicine.Pool!.Resources;
        var hp = resources.Hitpoints;
        var mp = resources.Manapoints;
        resources.Hitpoints = Math.Min(resources.MaxHitpoints, hp + medicine.Hitpoints);
        resources.Manapoints = Math.Min(resources.MaxManapoints, mp + medicine.Manapoints);
        return (resources.Hitpoints - hp, resources.Manapoints - mp);
    }

    /// <summary>符箓入账前结清灵力与当前气血代价，目标和资源资格仍由原调用点裁决。</summary>
    internal static double PayTalisman(CombatEncounterState? encounter, CombatantState? unit,
        IPlayerResourceContext? pool, double hp, double mp, bool resolveDuelHealthCost = false)
    {
        var payment = new CombatTalismanPayment(unit, pool, hp, mp, resolveDuelHealthCost ? encounter : null);
        if (FindInbox(encounter) is not { } inbox) return ApplyPayment(in payment);
        var previous = (inbox.Payment, inbox.Consumed, inbox.HitpointsSpent);
        inbox.Payment = payment;
        try
        {
            Dispatch<ICombatPayTalisman>(inbox);
            return inbox.HitpointsSpent;
        }
        finally { (inbox.Payment, inbox.Consumed, inbox.HitpointsSpent) = previous; }
    }

    /// <summary>玄盾符只向存活使用者授盾，不改快照镜像和扣件顺序。</summary>
    internal static void GrantShield(CombatEncounterState? encounter, CombatantState unit, double amount)
    {
        var shield = new CombatItemShield(unit, amount);
        if (FindInbox(encounter) is not { } inbox) { ApplyShield(in shield); return; }
        var previous = (inbox.Shield, inbox.Consumed);
        inbox.Shield = shield;
        try { Dispatch<ICombatGrantItemShield>(inbox); }
        finally { (inbox.Shield, inbox.Consumed) = previous; }
    }

    internal static double ApplyPayment(in CombatTalismanPayment payment)
    {
        if (payment.Unit is { } unit)
        {
            unit.Manapoints = Math.Max(0, unit.Manapoints - payment.Manapoints);
            var hpBefore = unit.Hitpoints;
            unit.Hitpoints = Math.Max(0, unit.Hitpoints - payment.Hitpoints);
            var spent = hpBefore - unit.Hitpoints;
            // 组队施符在读本次攻击面板前刷新血线层数；斗法仍按实际自损、先于伤害事件同步。
            if (payment.DuelCostEncounter is null ? payment.Hitpoints > 0 : spent > 0)
                unit.SyncDerivedStacks();
            if (spent > 0 && payment.DuelCostEncounter is { } duel)
            {
                if (!unit.IsAlive)
                {
                    unit.Shield = 0;
                    duel.NotifyAliveCountsChanged();
                }
            }
            return spent;
        }
        var resources = payment.Pool!.Resources;
        resources.Manapoints = Math.Max(0, resources.Manapoints - payment.Manapoints);
        var before = resources.Hitpoints;
        resources.Hitpoints = Math.Max(0, resources.Hitpoints - payment.Hitpoints);
        return before - resources.Hitpoints;
    }

    internal static void ApplyShield(in CombatItemShield shield) => shield.Unit.Shield += shield.Amount;

    private static CombatItemInboxComponent? FindInbox(CombatEncounterState? encounter)
    {
        if (encounter?.TriggerSink is EcsCombatTriggerSink sink)
            return sink.RequireHost(encounter).Entity.GetOrAddComponent<CombatItemInboxComponent>();
        if (encounter?.Player.EntityId is not (null or -1))
            throw new InvalidOperationException("已挂接战斗缺少用品派发宿主。");
        return null;
    }

    private static void Dispatch<TTag>(CombatItemInboxComponent inbox) where TTag : ISystemTag
    {
        inbox.Consumed = false;
        YuoWorld.RunSystem<TTag>(inbox.Entity);
        if (!inbox.Consumed) throw new InvalidOperationException($"战斗用品 Tag {typeof(TTag).Name} 未被消费。");
    }
}

[SystemOrder(100)]
internal sealed class CombatLandTalismanSystem : YuoSystem<CombatItemInboxComponent>, ICombatLandTalisman
{
    public override void Run(CombatItemInboxComponent inbox)
    {
        inbox.StrikeResult = CombatItemTags.ApplyHit(in inbox.Strike);
        inbox.Consumed = true;
    }
}

[SystemOrder(100)]
internal sealed class CombatRestoreMedicineSystem : YuoSystem<CombatItemInboxComponent>, ICombatRestoreMedicine
{
    public override void Run(CombatItemInboxComponent inbox)
    {
        inbox.MedicineResult = CombatItemTags.ApplyMedicine(in inbox.Medicine);
        inbox.Consumed = true;
    }
}

[SystemOrder(100)]
internal sealed class CombatPayTalismanSystem : YuoSystem<CombatItemInboxComponent>, ICombatPayTalisman
{
    public override void Run(CombatItemInboxComponent inbox)
    {
        inbox.HitpointsSpent = CombatItemTags.ApplyPayment(in inbox.Payment);
        inbox.Consumed = true;
    }
}

[SystemOrder(100)]
internal sealed class CombatGrantItemShieldSystem : YuoSystem<CombatItemInboxComponent>, ICombatGrantItemShield
{
    public override void Run(CombatItemInboxComponent inbox)
    {
        CombatItemTags.ApplyShield(in inbox.Shield);
        inbox.Consumed = true;
    }
}

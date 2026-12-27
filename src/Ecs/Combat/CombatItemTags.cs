using DaoHua.Ecs.Systems;
using Domain.Combat;
using Domain.Simulation;
using YuoCore.Ecs;

namespace DaoHua.Ecs;

/// <summary>进攻符箓命中伤害落账的 ECS Tag。</summary>
internal interface ICombatLandTalisman : ISystemTag;

/// <summary>丹药恢复气血与灵力的 ECS Tag。</summary>
internal interface ICombatRestoreMedicine : ISystemTag;

/// <summary>符箓施放前支付气血与灵力代价的 ECS Tag。</summary>
internal interface ICombatPayTalisman : ISystemTag;

/// <summary>玄盾符等消耗品授予护盾的 ECS Tag。</summary>
internal interface ICombatGrantItemShield : ISystemTag;

/// <summary>进攻符箓命中落账参数包。</summary>
internal readonly record struct CombatTalismanHit(CombatEncounterState? Encounter, CombatantState Attacker,
    CombatantState Target, double Power, ArenaEventDetail? Arena);

/// <summary>丹药恢复参数包（战内写入 <see cref="Unit"/>，战外写入 <see cref="Pool"/>）。</summary>
internal readonly record struct CombatMedicineRestore(CombatantState? Unit, IPlayerResourceContext? Pool,
    double Hitpoints, double Manapoints, bool SyncDerivedOnHealing);

/// <summary>符箓代价支付参数包（斗法自损致死时同步触发存活人数通知）。</summary>
internal readonly record struct CombatTalismanPayment(CombatantState? Unit, IPlayerResourceContext? Pool,
    double Hitpoints, double Manapoints, CombatEncounterState? DuelCostEncounter, CombatantState? PoolOwner);

/// <summary>消耗品授盾参数包。</summary>
internal readonly record struct CombatItemShield(CombatantState Unit, double Amount);

/// <summary>
/// 战斗用品消费的同步信箱组件：承载单次丹药/符箓 Tag 派发的请求载荷、结算返回值与消费回执。
/// </summary>
internal sealed class CombatItemInboxComponent : YuoComponent
{
    internal TagCommand<ICombatLandTalisman, CombatTalismanHit, (double Damage, double Actual)> Strike;
    internal TagCommand<ICombatRestoreMedicine, CombatMedicineRestore, (double Healed, double Mana)> Medicine;
    internal TagCommand<ICombatPayTalisman, CombatTalismanPayment, double> Payment;
    internal TagCommand<ICombatGrantItemShield, CombatItemShield, bool> Shield;
}

/// <summary>
/// 战斗用品（丹药、符箓、护盾符）效果的统一 ECS Tag 派发门面。
/// 药的资源恢复与符的代价/实伤均在原账点经 <see cref="YuoWorld.RunSystem{T}(YuoEntity)"/> 消费，
/// 冷却、扣件与战报记录仍由外层玩法按各自规则掌控。
/// </summary>
internal static class CombatItemTags
{
    /// <summary>结算一次进攻符箓对目标的伤害落账，返回总伤害与实际扣血量。</summary>
    internal static (double Damage, double Actual) LandTalisman(CombatEncounterState? encounter,
        CombatantState attacker, CombatantState target, double damage, ArenaEventDetail? arena = null)
    {
        var hit = new CombatTalismanHit(encounter, attacker, target, damage, arena);
        return RunWithInbox(encounter, target, hit,
            static (inbox, input) => inbox.Strike.Dispatch(inbox, input, "战斗用品 Tag"));
    }

    /// <summary>结算丹药的气血与灵力恢复（战内作用于战斗单位，战外作用于玩家资源池）。</summary>
    internal static (double Healed, double Mana) RestoreMedicine(CombatEncounterState? encounter,
        CombatantState? unit, IPlayerResourceContext? pool, double hp, double mp, bool syncDerivedOnHealing = true)
    {
        var medicine = new CombatMedicineRestore(unit, pool, PvpSettlement.FinalAmount(encounter, hp), mp, syncDerivedOnHealing);
        return RunWithInbox(encounter, unit, medicine,
            static (inbox, input) => inbox.Medicine.Dispatch(inbox, input, "战斗用品 Tag"));
    }

    /// <summary>执行符箓伤害落账，由 <see cref="CombatLandTalismanSystem"/> 调用。</summary>
    internal static (double Damage, double Actual) ApplyHit(in CombatTalismanHit hit)
        => CombatDamageSettlement.Apply(hit.Encounter, hit.Attacker, hit.Target, hit.Power, arena: hit.Arena);

    /// <summary>执行丹药气血与灵力恢复，由 <see cref="CombatRestoreMedicineSystem"/> 调用。</summary>
    internal static (double Healed, double Mana) ApplyMedicine(in CombatMedicineRestore medicine)
    {
        if (medicine.Unit is { } unit)
        {
            // 战内倒地单位不得被丹药直接奶活（复活仅由复活相位统一结算），避免出现存活但残留 RespawnAtSeconds 的矛盾态。
            if (!unit.IsAlive) return (0, 0);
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

    /// <summary>符箓入账前结清灵力与当前气血代价，目标资格与库存校验由外层调用方裁决。</summary>
    internal static double PayTalisman(CombatEncounterState? encounter, CombatantState? unit,
        IPlayerResourceContext? pool, double hp, double mp, bool resolveDuelHealthCost = false)
    {
        var payment = new CombatTalismanPayment(unit, pool, hp, mp, resolveDuelHealthCost ? encounter : null,
            pool is not null ? encounter?.Player : null);
        return RunWithInbox(encounter, unit, payment,
            static (inbox, input) => inbox.Payment.Dispatch(inbox, input, "战斗用品 Tag"));
    }

    /// <summary>向存活使用者授予护盾（如玄盾符），不改变外层快照回写与扣件顺序。</summary>
    internal static void GrantShield(CombatEncounterState? encounter, CombatantState unit, double amount)
    {
        var shield = new CombatItemShield(unit, amount);
        RunWithInbox(encounter, unit, shield,
            static (inbox, input) => inbox.Shield.Dispatch(inbox, input, "战斗用品 Tag"));
    }

    /// <summary>执行符箓气血与灵力代价扣除，由 <see cref="CombatPayTalismanSystem"/> 调用。</summary>
    internal static double ApplyPayment(in CombatTalismanPayment payment)
    {
        if (payment.Unit is { } unit)
        {
            var mpBefore = unit.Manapoints;
            unit.Manapoints = Math.Max(0, mpBefore - payment.Manapoints);
            FabaoCombat.OnManaSpent(unit, mpBefore - unit.Manapoints);
            var hpBefore = unit.Hitpoints;
            unit.Hitpoints = Math.Max(0, unit.Hitpoints - payment.Hitpoints);
            var spent = hpBefore - unit.Hitpoints;
            // 组队施符在读本次攻击面板前刷新血线派生层数；斗法按实际自损量先于伤害事件同步。
            if (payment.DuelCostEncounter is null ? payment.Hitpoints > 0 : spent > 0)
                unit.SyncDerivedStacks();
            if (spent > 0 && payment.DuelCostEncounter is { } duel)
            {
                if (!unit.IsAlive)
                {
                    unit.Shield = 0;
                    CombatDownedCleanup.Run(duel, unit);
                    duel.NotifyAliveCountsChanged();
                }
            }
            return spent;
        }
        var resources = payment.Pool!.Resources;
        var manaBefore = resources.Manapoints;
        resources.Manapoints = Math.Max(0, manaBefore - payment.Manapoints);
        if (payment.PoolOwner is { } owner) FabaoCombat.OnManaSpent(owner, manaBefore - resources.Manapoints);
        var before = resources.Hitpoints;
        resources.Hitpoints = Math.Max(0, resources.Hitpoints - payment.Hitpoints);
        return before - resources.Hitpoints;
    }

    /// <summary>执行护盾数值累加，由 <see cref="CombatGrantItemShieldSystem"/> 调用。</summary>
    internal static void ApplyShield(in CombatItemShield shield) => shield.Unit.Shield += shield.Amount;

    private static TResult RunWithInbox<TInput, TResult>(CombatEncounterState? encounter, CombatantState? unit, TInput input,
        Func<CombatItemInboxComponent, TInput, TResult> send) where TInput : struct
    {
        if (encounter?.TriggerSink is EcsCombatTriggerSink sink)
        {
            var owner = sink.RequireReactionEntity(encounter, unit ?? encounter.Player);
            return send(owner.GetOrAddComponent<CombatItemInboxComponent>(), input);
        }
        if (encounter?.HasAnyAttachedEntity == true)
            throw new InvalidOperationException("已挂接战斗缺少用品派发宿主。");
        return Isolated(encounter, unit, input, send);
    }

    private static TResult Isolated<TInput, TResult>(CombatEncounterState? encounter, CombatantState? unit, TInput input,
        Func<CombatItemInboxComponent, TInput, TResult> send) where TInput : struct
    {
        if (encounter is not null)
            return CombatEventAdvanceSystem.RunInIsolatedHost(encounter, _ => RunWithInbox(encounter, unit, input, send));
        return CombatEventAdvanceSystem.RunOnIsolatedEntity(entity => send(entity.GetOrAddComponent<CombatItemInboxComponent>(), input));
    }
}

/// <summary>消费 <see cref="ICombatLandTalisman"/>，结算进攻符箓伤害落账。</summary>
[SystemOrder(100)]
internal sealed class CombatLandTalismanSystem : YuoSystem<CombatItemInboxComponent>, ICombatLandTalisman
{
    /// <summary>执行符箓伤害落账并写回结果与回执。</summary>
    public override void Run(CombatItemInboxComponent inbox)
    {
        inbox.Strike.Complete(CombatItemTags.ApplyHit(inbox.Strike.Input));
    }
}

/// <summary>消费 <see cref="ICombatRestoreMedicine"/>，结算丹药气血与灵力恢复。</summary>
[SystemOrder(100)]
internal sealed class CombatRestoreMedicineSystem : YuoSystem<CombatItemInboxComponent>, ICombatRestoreMedicine
{
    /// <summary>执行丹药资源恢复并写回结果与回执。</summary>
    public override void Run(CombatItemInboxComponent inbox)
    {
        inbox.Medicine.Complete(CombatItemTags.ApplyMedicine(inbox.Medicine.Input));
    }
}

/// <summary>消费 <see cref="ICombatPayTalisman"/>，结算符箓气血与灵力代价。</summary>
[SystemOrder(100)]
internal sealed class CombatPayTalismanSystem : YuoSystem<CombatItemInboxComponent>, ICombatPayTalisman
{
    /// <summary>执行符箓代价扣除并写回实际耗血与回执。</summary>
    public override void Run(CombatItemInboxComponent inbox)
    {
        inbox.Payment.Complete(CombatItemTags.ApplyPayment(inbox.Payment.Input));
    }
}

/// <summary>消费 <see cref="ICombatGrantItemShield"/>，向使用者授予消耗品护盾。</summary>
[SystemOrder(100)]
internal sealed class CombatGrantItemShieldSystem : YuoSystem<CombatItemInboxComponent>, ICombatGrantItemShield
{
    /// <summary>执行护盾累加并回执完成。</summary>
    public override void Run(CombatItemInboxComponent inbox)
    {
        CombatItemTags.ApplyShield(inbox.Shield.Input);
        inbox.Shield.Complete(true);
    }
}

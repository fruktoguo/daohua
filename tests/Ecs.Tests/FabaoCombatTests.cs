using System.Text.Json;
using DaoHua.Ecs;
using Domain.Combat;
using Xunit;
using static DaoHua.Ecs.DeterministicCombatEngine;

namespace Ecs.Tests;

[Collection("ECS telemetry")]
public sealed class FabaoCombatTests
{
    private static CombatantStats Stats(double interval = 100) => CombatantStats.Create(10000, 100, 0, interval) with
        { MaxManapoints = 1000, Accuracy = 1000, Evasion = 0, SpellAttack = 100 };

    private static void Equip(CombatantState unit, string id, double? mana = null, int enhancement = 0)
    {
        unit.FabaoItemId = "item.fabao-" + id;
        unit.FabaoEnhancementLevel = enhancement;
        unit.FabaoMana = mana ?? unit.MaxFabaoMana;
        unit.FabaoThreshold = -1;
    }

    [Fact]
    public void FiveSecondRecovery_PrecedesCharge_OnlyActualSpendingAddsShield()
    {
        var e = Start("seal", 1, Stats() with { MpRegen = 40 }, Stats());
        var u = e.Player;
        Equip(u, "fantianyin");
        var paid = u.MaxFabaoMana * 0.06;
        u.FabaoMana = paid * 5;
        u.FabaoThreshold = 60;
        u.Manapoints = 490;
        u.MaxJindanMana = 2000;
        u.JindanMana = 800;
        AdvanceTo(e, 4.9);
        Assert.Equal(paid, u.FabaoMana, 7);
        AdvanceTo(e, 5);
        Assert.Equal((0d, 680d), (u.Manapoints, u.JindanMana));
        Assert.Equal(690, u.FabaoMana, 7);
        var expected = 690 * 1.5 * paid / (paid + 5000);
        Assert.Equal(expected, u.Shield, 7);
        AdvanceTo(e, 6);
        u.Manapoints = 100;
        CombatItemTags.PayTalisman(e, u, null, 0, 20);
        Assert.Equal(expected, u.Shield, 7);
    }

    [Fact]
    public void EqualPaymentIgnoresEnhancement_AndFirstChargeCannotTriggerSeal()
    {
        foreach (var level in new[] { 0, 20 })
        {
            var e = Start("seal-payment", 1, Stats(), Stats());
            var unit = e.Player;
            Equip(unit, "fantianyin", 18800, level);
            // 两目录解析出相同容量，效果不得再乘强化或改按内嵌白板容量计费。
            unit.ResolvedFabaoCapacity = 330000;
            unit.FabaoThreshold = 0;
            AdvanceTo(e, 1);
            Assert.Equal(0, unit.FabaoMana);
            Assert.Equal(19800, unit.FabaoPaidMana);
            Assert.Equal(0, unit.Shield);
            unit.Manapoints = 100;
            CombatItemTags.PayTalisman(e, unit, null, 0, 100);
            Assert.Equal(150d * 19800 / 24800, unit.Shield, 8);
            AdvanceTo(e, 2);
            Assert.Equal(0, unit.FabaoPaidMana);
        }
    }

    [Fact]
    public void WaterOverridesFire_HitAfterFiftyFreezes_ClockRestores()
    {
        var caster = new CombatantTemplate(Stats(1) with { Traits = ["trait.huoshen"] });
        var foe = new CombatantTemplate(Stats(7));
        var e = Start("ice", 2, caster, [foe]);
        Equip(e.Player, "xuanbingzhu", enhancement: 20);
        var paid = e.Player.MaxFabaoMana * 0.06;
        var water = Math.Ceiling(30 * 2 * paid / (paid + 10000));
        var enemy = e.Enemies[0];
        enemy.SetBuff(new("buff.jiansu", 5, 41, "减速", true, Effects: [new(BuffEffectChannel.ActionSpeedPoints, -1)]));
        AdvanceTo(e, 5);
        Assert.Equal(CombatElement.Water, FabaoCombat.ResolveElement(e.Player, CombatElement.Fire));
        Assert.Equal(10000 - 5 * (100 + water), enemy.Hitpoints, 7);
        Assert.Equal(-50, enemy.EffectiveStats.ActionSpeedPoints);
        AdvanceTo(e, 7);
        Assert.Equal(0, enemy.BuffStacks("buff.jiansu"));
        Assert.Equal(1, enemy.BuffStacks("buff.bingdong"));
        Assert.Equal(0, enemy.AttackCount);
        var resumed = CombatEncounterState.Restore(e.EncounterId, e.Seed, caster, Snapshot(e.Player), [foe], [Snapshot(enemy)],
            e.ElapsedSeconds, e.Outcome, e.Sequence);
        var expected = AdvanceTo(e, 9);
        AdvanceTo(resumed, 7.5);
        var actual = AdvanceTo(resumed, 9);
        Assert.Equal(expected.Events, actual.Events);
        Assert.Equal(1, resumed.Enemies[0].AttackCount);
        Assert.Equal(20, resumed.Player.FabaoEnhancementLevel);
        Assert.Equal(paid, resumed.Player.FabaoPaidMana);
        Assert.Equal(e.Player.FabaoMana, resumed.Player.FabaoMana);
    }

    private static CombatantSnapshot Snapshot(CombatantState unit)
        => JsonSerializer.Deserialize<CombatantSnapshot>(JsonSerializer.Serialize(CombatEncounterState.Snapshot(unit)))!;

    [Fact]
    public void StunDuringCast_DoesNotRefundOrGrantFreeAttack()
    {
        var skill = JsonSerializer.Deserialize<JsonElement>("""{"id":"ability.test","castMilliseconds":3000,"cooldownMilliseconds":6000,"manaCost":100,"targetType":"enemy","damageRatio":1}""");
        var e = Start("stun", 1, new CombatantTemplate(Stats(2), [new SkillSlot(skill, Triggers: [])]), [new(Stats())]);
        AdvanceTo(e, 2);
        Assert.Equal(0, e.Player.PendingSkillIndex);
        FabaoCombat.Stun(e, e.Player, 1);
        AdvanceTo(e, 3);
        Assert.Equal(900, e.Player.Manapoints);
        Assert.Equal(9, e.Player.SkillCooldownUntil![0]);
        Assert.Equal(5, e.Player.NextAttackAtSeconds);
        Assert.Equal(0, e.Player.AttackCount);
    }

    [Fact]
    public void FireCover_ConvertsOldAndNewBurn_AndReducesFireOnly()
    {
        var e = Start("fire", 1, Stats(), Stats(2) with { Element = CombatElement.Fire });
        Equip(e.Player, "bihuozhao", enhancement: 20);
        var paid = e.Player.MaxFabaoMana * 0.06;
        var power = 2 * paid / (paid + 10000);
        var dew = Math.Ceiling(80 * power);
        e.Player.Hitpoints = 9000;
        CombatTraitReactions.AddRanhunStacks(e.Enemies[0], e.Player, 80, 0, e);
        AdvanceTo(e, 1);
        Assert.Equal(9000 + dew, e.Player.Hitpoints);
        Assert.Equal(dew, e.Player.BuffStacks("buff.ganlu"));
        CombatTraitReactions.AddRanhunStacks(e.Enemies[0], e.Player, 10, 1, e);
        Assert.Equal(0, e.Player.BuffStacks(CombatTraitRules.RanhunBuffId));
        Assert.Equal(dew, e.Player.BuffStacks("buff.ganlu"));
        var hit = Assert.Single(AdvanceTo(e, 2).Events, ev => ev.Damage > 0);
        Assert.Equal(10000 / (100 + Math.Ceiling(100 * power)), hit.Damage, 8);
    }

    [Fact]
    public void Banner_CountsOnlyPostShieldHealthLoss_ExcludesPaymentAndOverkill()
    {
        var e = Start("banner", 1, Stats(), Stats());
        Equip(e.Player, "shixuefan");
        AdvanceTo(e, 1);
        e.Player.Hitpoints = 5000;
        var foe = e.Enemies[0];
        foe.Shield = 500;
        foe.Hitpoints = 200;
        CombatDamageSettlement.Apply(e, e.Player, foe, 500);
        CombatDamageSettlement.Apply(e, e.Player, e.Player, 100, isHealthCost: true);
        CombatDamageSettlement.Apply(e, e.Player, foe, 500);
        var paid = e.Player.MaxFabaoMana * 0.06;
        Assert.Equal(4900 + 200 * 0.15 * paid / (paid + 5000), e.Player.Hitpoints, 7);
    }

    [Fact]
    public void SimultaneousBanner_UsesCommittedLoss_AndNeverRevives()
    {
        var e = CombatEncounterState.CreateSymmetric("banner-wave", 3, [new(Stats(1))], [new(Stats(1))]);
        DecideInitialActions(e);
        Equip(e.Player, "shixuefan");
        e.Player.Hitpoints = 100;
        e.Enemies[0].Shield = 25;
        var events = AdvanceTo(e, 1).Events;
        var paid = e.Player.MaxFabaoMana * 0.06;
        var expected = 25 * 0.15 * paid / (paid + 5000) * 0.25;
        Assert.Equal(75 + expected, e.Player.Hitpoints, 7);
        Assert.Equal(expected, Assert.Single(events, ev => ev.AbilityId == "item.fabao-shixuefan").Healing, 7);
        e.Player.Hitpoints = 10;
        AdvanceTo(e, 2);
        Assert.False(e.Player.IsAlive);
    }

    [Fact]
    public void ZhuyingLeech_DoesNotNeedEquipmentAndExpiresWithBuff()
    {
        var e = Start("zhuying", 3, Stats(1), Stats());
        e.Player.Hitpoints = 500;
        e.Player.SetBuff(new("buff.zhuyingjue", 2, 20));
        AdvanceTo(e, 2);
        Assert.Equal(510, e.Player.Hitpoints, 7);
    }

    [Fact]
    public void Swords_RetargetAfterKill_AndConsumeFullManaOnlyOnce()
    {
        var e = Start("swords", 1, Stats(), [new(Stats() with { MaxHitpoints = 1 }), new(Stats())]);
        Equip(e.Player, "wanjianxia", enhancement: 20);
        var paid = e.Player.MaxFabaoMana;
        e.Enemies[0].Threat = 100000;
        var result = AdvanceTo(e, 2);
        Assert.Equal(12, result.Events.Count);
        Assert.False(e.Enemies[0].IsAlive);
        Assert.Equal(10000 - 11 * 130 * 2 * paid / (paid + 165000), e.Enemies[1].Hitpoints, 8);
        Assert.Equal(0, e.Player.FabaoMana);
    }

    [Fact]
    public void Bell_DispelsAtActivationThenByCumulativePayment_HuluUsesPartialMana()
    {
        var e = Start("bell", 1, Stats(), Stats());
        Equip(e.Player, "dangmoling", enhancement: 20);
        var paid = e.Player.MaxFabaoMana * 0.06;
        var foe = e.Enemies[0];
        Equip(foe, "zijinhulu", 800);
        foe.Hitpoints = 4000;
        foe.SetBuff(new("buff.a", 10, 1));
        foe.SetBuff(new("buff.b", 10, 2));
        e.Player.SetBuff(new("buff.zhaohaijue", 10));
        AdvanceTo(e, 2);
        Assert.Equal(0, e.Player.BuffStacks("buff.zhaohaijue"));
        Assert.Equal(0, foe.BuffStacks("buff.b"));
        Assert.Equal(1, foe.BuffStacks("buff.a"));
        Assert.Equal(800, foe.Shield);
        Assert.Equal(paid, e.Player.FabaoBellCarry);
        var resumed = CombatEncounterState.Restore(e.EncounterId, e.Seed, new(Stats()), Snapshot(e.Player), [new(Stats())],
            [Snapshot(foe)], e.ElapsedSeconds, e.Outcome, e.Sequence);
        AdvanceTo(resumed, 3);
        Assert.Equal(0, resumed.Enemies[0].BuffStacks("buff.a"));
        Assert.Equal(2 * paid - 30000, resumed.Player.FabaoBellCarry, 7);
        resumed.Player.FabaoMana = 0;
        AdvanceTo(resumed, 4);
        Assert.Equal(0, resumed.Player.FabaoBellCarry);
        Assert.Equal(0, resumed.Player.FabaoPaidMana);
    }
}

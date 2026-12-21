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

    private static void Equip(CombatantState unit, string id, double mana = 10000)
    {
        unit.FabaoItemId = "item.fabao-" + id;
        unit.FabaoMana = mana;
        unit.FabaoThreshold = -1;
    }

    [Fact]
    public void FiveSecondRecovery_PrecedesCharge_OnlyActualSpendingAddsShield()
    {
        var e = Start("seal", 1, Stats() with { MpRegen = 40 }, Stats());
        var u = e.Player;
        Equip(u, "fantianyin", 3000);
        u.FabaoThreshold = 60;
        u.Manapoints = 490;
        u.MaxJindanMana = 2000;
        u.JindanMana = 800;
        AdvanceTo(e, 4.9);
        Assert.Equal(600, u.FabaoMana);
        AdvanceTo(e, 5);
        Assert.Equal((190d, 680d, 500d, 500d), (u.Manapoints, u.JindanMana, u.FabaoMana, u.Shield));
        AdvanceTo(e, 6);
        CombatItemTags.PayTalisman(e, u, null, 0, 20);
        Assert.Equal(500, u.Shield);
    }

    [Fact]
    public void WaterOverridesFire_FifthHitSlows_SixthFreezes_ClockRestores()
    {
        var caster = new CombatantTemplate(Stats(1) with { Traits = ["trait.huoshen"] });
        var foe = new CombatantTemplate(Stats(7));
        var e = Start("ice", 2, caster, [foe]);
        Equip(e.Player, "xuanbingzhu");
        AdvanceTo(e, 5);
        var enemy = e.Enemies[0];
        Assert.Equal(CombatElement.Water, FabaoCombat.ResolveElement(e.Player, CombatElement.Fire));
        Assert.Equal(9350, enemy.Hitpoints, 7);
        Assert.Equal(-25, enemy.EffectiveStats.ActionSpeedPoints);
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
        Equip(e.Player, "bihuozhao");
        e.Player.Hitpoints = 9000;
        CombatTraitReactions.AddRanhunStacks(e.Enemies[0], e.Player, 80, 0, e);
        AdvanceTo(e, 1);
        Assert.Equal(9080, e.Player.Hitpoints);
        Assert.Equal(80, e.Player.BuffStacks("buff.ganlu"));
        CombatTraitReactions.AddRanhunStacks(e.Enemies[0], e.Player, 10, 1, e);
        Assert.Equal(0, e.Player.BuffStacks(CombatTraitRules.RanhunBuffId));
        Assert.Equal(80, e.Player.BuffStacks("buff.ganlu"));
        var hit = Assert.Single(AdvanceTo(e, 2).Events, ev => ev.Damage > 0);
        Assert.Equal(50, hit.Damage, 8);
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
        Assert.Equal(4920, e.Player.Hitpoints);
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
        Assert.Equal(75.625, e.Player.Hitpoints, 7);
        Assert.Equal(0.625, Assert.Single(events, ev => ev.AbilityId == "item.fabao-shixuefan").Healing, 7);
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
        Equip(e.Player, "wanjianxia");
        e.Enemies[0].Threat = 100000;
        var result = AdvanceTo(e, 2);
        Assert.Equal(12, result.Events.Count);
        Assert.False(e.Enemies[0].IsAlive);
        Assert.Equal(10000 - 11 * 130, e.Enemies[1].Hitpoints, 8);
        Assert.Equal(0, e.Player.FabaoMana);
    }

    [Fact]
    public void Bell_DispelsAtActivationThenEveryThreeSeconds_HuluUsesPartialMana()
    {
        var e = Start("bell", 1, Stats(), Stats());
        Equip(e.Player, "dangmoling");
        var foe = e.Enemies[0];
        Equip(foe, "zijinhulu", 800);
        foe.Hitpoints = 4000;
        foe.SetBuff(new("buff.a", 10, 1));
        foe.SetBuff(new("buff.b", 10, 2));
        e.Player.SetBuff(new("buff.zhaohaijue", 10));
        AdvanceTo(e, 3);
        Assert.Equal(0, e.Player.BuffStacks("buff.zhaohaijue"));
        Assert.Equal(0, foe.BuffStacks("buff.b"));
        Assert.Equal(1, foe.BuffStacks("buff.a"));
        Assert.Equal(800, foe.Shield);
        AdvanceTo(e, 4);
        Assert.Equal(0, foe.BuffStacks("buff.a"));
    }
}

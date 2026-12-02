using DaoHua.Ecs;
using DaoHua.Ecs.Components;
using DaoHua.Ecs.Systems;
using Domain.Combat;
using Xunit;
using YuoCore.Ecs;
using YuoCore.Runtime;

namespace Ecs.Tests;

/// <summary>筑基期新功法 Buff 通道（惊鸿/负岳/归虚符阵专属减伤）双路径语义回归测试。</summary>
[Collection("ECS telemetry")]
public sealed class T3BuffChannelsTests
{
    private static CombatantStats FlatStats(double hp = 10_000, double attack = 100, double interval = 1.0)
        => CombatantStats.Create(hp, attack, 0, interval) with
        {
            Accuracy = 10_000,
            Evasion = 0,
            Critical = 0,
            CriticalResistance = 10_000,
            BreakPower = 0,
            ParryResolve = 0
        };

    [Fact]
    public void GuixuBuff_Applies50PercentGeneralAndExtra50PercentTalismanFormationReduction()
    {
        var attackerStats = FlatStats(attack: 1000) with { DamageKind = CombatDamageKind.Spell };
        var encounter = CombatEventAdvanceSystem.Start("guixu-test", 42, FlatStats(), FlatStats());
        var target = encounter.Enemies[0];
        var baseline = DeterministicCombatEngine.ResolveStrikeDamage(attackerStats, target, isTalismanOrFormation: true);
        Assert.True(baseline > 0);

        target.SetBuff(new CombatBuffState("buff.guixu", 3.0, 100, "归虚", ResetOnWave: true, Effects:
        [
            new(BuffEffectChannel.DamageAbsorptionPoints, 1.0),
            new(BuffEffectChannel.TalismanFormationDamageReductionPoints, 1.0)
        ]));

        var normalDamage = DeterministicCombatEngine.ResolveStrikeDamage(attackerStats, target, isTalismanOrFormation: false);
        var talismanDamage = DeterministicCombatEngine.ResolveStrikeDamage(attackerStats, target, isTalismanOrFormation: true);

        Assert.Equal(baseline * 0.5, normalDamage, precision: 6);
        Assert.Equal(baseline * 0.25, talismanDamage, precision: 6);
    }

    [Fact]
    public void JinghongBuff_ScalesBasicAttackAndBreakPowerPerStack()
    {
        var encounter = CombatEventAdvanceSystem.Start("jinghong-test", 123, FlatStats(attack: 100), FlatStats(attack: 1));
        var attacker = encounter.Player;
        var target = encounter.Enemies[0];

        attacker.SetBuff(new CombatBuffState("buff.jinghong", 12.0, 20, "惊鸿", ResetOnWave: true, Effects:
        [
            new(BuffEffectChannel.AttackSpeedPoints, 1.0),
            new(BuffEffectChannel.BasicAttackBonusPoints, 1.0),
            new(BuffEffectChannel.BreakPower, 1.0)
        ]));

        Assert.Equal(20, attacker.EffectiveStats.BasicAttackBonusPoints, precision: 6);
        Assert.Equal(20, attacker.EffectiveStats.BreakPower, precision: 6);

        var ctx = new CombatHitContext
        {
            Encounter = encounter,
            Attacker = attacker,
            Target = target,
            AttackStats = attacker.Stats,
            Side = 0,
            Count = 1,
            AtSeconds = 1.0
        };
        DeterministicCombatEngine.ResolveHit(ctx);

        Assert.True(ctx.Hit);
        Assert.Equal(120, ctx.RawDamage, precision: 6);
    }

    [Fact]
    public void FuyueBuff_TriggersReflectWithoutEquipmentReflect_ParityBetweenInlineAndEcs()
    {
        CombatEncounterState CreateEncounter()
        {
            var enc = CombatEventAdvanceSystem.Start("fuyue-parity", 42, FlatStats(attack: 10, interval: 100), FlatStats(attack: 200, interval: 1.0));
            enc.Player.SetBuff(new CombatBuffState("buff.fuyue", 15.0, 25, "负岳", ResetOnWave: true, Effects:
            [
                new(BuffEffectChannel.DamageReflectPoints, 1.0),
                new(BuffEffectChannel.DefensePostRatio, 0.01),
                new(BuffEffectChannel.ThreatPoints, 5.0)
            ]));
            return enc;
        }

        var encInline = CreateEncounter();
        var encEcs = CreateEncounter();

        // ECS 实体路径：静态装备反伤为 0，依赖常驻 ThornsComponent + EffectiveStats.Effects.DamageReflectPoints
        using var fibers = new YuoFiberManager();
        var world = fibers.CreateFiber("fuyue-ecs", setWorldAsDefault: false).World;
        foreach (var unit in encEcs.PlayerAllies.Concat(encEcs.Enemies))
        {
            var entity = new YuoEntity(world);
            entity.AddComponent<CombatantComponent>().State = unit;
            CombatTriggerSurface.Attach(entity, unit);
        }
        encEcs.TriggerSink = new EcsCombatTriggerSink(world);

        var resInline = CombatEventAdvanceSystem.AdvanceTo(encInline, 1.5);
        var resEcs = CombatEventAdvanceSystem.AdvanceTo(encEcs, 1.5);

        Assert.Equal(resInline.Events, resEcs.Events);
        // 敌方 1.0s 普攻命中玩家，25 点反伤（25% 线性反伤倍率）应反震对应真实伤害
        var incomingHit = Assert.Single(resInline.Events, e => e.TargetId == encInline.Player.Id && e.Hit);
        var expectedReflect = incomingHit.Damage * 0.25;
        Assert.True(expectedReflect > 0);
        Assert.Equal(10_000 - expectedReflect, encInline.Enemies[0].Hitpoints, precision: 6);
        Assert.Equal(encInline.Enemies[0].Hitpoints, encEcs.Enemies[0].Hitpoints, precision: 6);
        Assert.Equal(encInline.Player.Threat, encEcs.Player.Threat, precision: 6);
    }
}

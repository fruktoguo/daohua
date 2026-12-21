using DaoHua.Ecs;
using DaoHua.Ecs.Combat;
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

    [Theory]
    [InlineData(200, 100)]
    [InlineData(800, 0)]
    public async Task FuyueBuff_ReflectsCurrentResistancesThroughPhysicalMitigation_InInlineAndEcs(double attack, double shield)
    {
        CombatEncounterState CreateEncounter()
        {
            var reflector = FlatStats(hp: 100, attack: 10, interval: 100) with
            {
                Defense = 80,
                ResistanceBase = 100,
                MagicResistance = 300,
                Critical = 1_000_000_000
            };
            var attacker = FlatStats(attack: attack) with
            {
                DamageKind = CombatDamageKind.Spell,
                Element = CombatElement.Fire,
                Defense = 400,
                ResistanceBase = 300,
                Evasion = 1_000_000_000,
                PhysicalDamageReductionPoints = 100,
                SpellDamageReductionPoints = 300,
                DamageAbsorptionPoints = 100,
                FixedPhysicalDamageReduction = 50,
                Effects = new CombatEffectProfile(DamageReflectPoints: 25)
            };
            var enc = CombatEventAdvanceSystem.Start("fuyue-parity", 42, reflector, attacker);
            enc.StatsBook = new CombatUnitStatsBook();
            enc.Player.Shield = shield;
            enc.Enemies[0].Shield = 3;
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

        // 实体路径用真实遭遇宿主与同步 Tag；静态装备反伤为 0，仍必须读到负岳的战内点数。
        using var fibers = new YuoFiberManager();
        var fiber = fibers.CreateFiber("fuyue-ecs", setWorldAsDefault: false);
        var advance = fiber.CallAsync((owner, _) =>
        {
            var host = new YuoEntity(owner.World).AddComponent<CombatEncounterComponent>();
            host.State = encEcs;
            foreach (var unit in encEcs.PlayerAllies.Concat(encEcs.Enemies))
            {
                var entity = new YuoEntity(owner.World);
                entity.AddComponent<CombatantComponent>().State = unit;
                CombatTriggerSurface.Attach(entity, unit);
            }
            encEcs.TriggerSink = new EcsCombatTriggerSink(host);
            return ValueTask.FromResult(CombatEventAdvanceSystem.AdvanceTo(encEcs, 1.5, EcsCombatPhaseDispatcher.Instance, host));
        });
        await fiber.DrainMailboxAsync();

        var resInline = CombatEventAdvanceSystem.AdvanceTo(encInline, 1.5);
        var resEcs = await advance;

        Assert.Equal(resInline.Events, resEcs.Events);
        // 主伤害分别由护盾完全承受与致死；二者返伤都为 ((80×1.25+300)×25%) × 100/(100+400) × 50% = 10。
        var incomingHit = Assert.Single(resInline.Events, e => e.TargetId == encInline.Player.Id && e.Hit);
        Assert.Equal(shield > 0 ? 100 : 0, incomingHit.TargetHitpointsAfter, precision: 6);
        var reflection = Assert.Single(resInline.Events, e => e.AttackerId == encInline.Player.Id);
        Assert.Equal(CombatDamageKind.Physical, reflection.DamageKind);
        Assert.True(reflection.Hit);
        Assert.False(reflection.Critical);
        Assert.Equal(10, reflection.Damage, precision: 6);
        Assert.Equal(0, encInline.Enemies[0].Shield, precision: 6);
        Assert.Equal(9_993, encInline.Enemies[0].Hitpoints, precision: 6);
        var attackerStats = encInline.StatsBook!.Entry(encInline.Enemies[0].Id);
        Assert.Equal(10, attackerStats.DamageTakenPhysical, precision: 6);
        Assert.Equal(90, attackerStats.DamageMitigatedPhysical, precision: 6);
        Assert.Equal(encInline.Enemies[0].Hitpoints, encEcs.Enemies[0].Hitpoints, precision: 6);
        Assert.Equal(encInline.Player.Threat, encEcs.Player.Threat, precision: 6);
    }

    [Fact]
    public void Reflect_SkipsAttackerAlreadyDownedWithinTheSameAction()
    {
        var reflector = FlatStats() with
        {
            Defense = 400,
            Effects = new CombatEffectProfile(DamageReflectPoints: 25)
        };
        var enc = CombatEventAdvanceSystem.Start("reflect-wave", 42, reflector, FlatStats(hp: 10));
        enc.ActiveWave = new SimultaneousCombatWave(eventsStartIndex: 0);
        enc.StatsBook = new CombatUnitStatsBook();
        var attacker = enc.Enemies[0];

        CombatHitContext Hit(double count) => new()
        {
            Encounter = enc, Attacker = attacker, Target = enc.Player, AttackStats = attacker.Stats,
            AtSeconds = 1, Side = 1, Count = count, Hit = true, Damage = 1
        };

        var first = Hit(1);
        CombatTriggerMath.DamageReflect(first);
        Assert.True(Assert.Single(first.DerivedEvents!).Damage > attacker.Hitpoints);
        Assert.True(attacker.IsAlive); // 波末尚未提交，只有本次出手视角已倒地。
        var stats = enc.StatsBook.Entry(attacker.Id);
        var mitigated = stats.DamageMitigatedPhysical;

        var second = Hit(2);
        CombatTriggerMath.DamageReflect(second);
        Assert.Null(second.DerivedEvents);
        Assert.Equal(mitigated, stats.DamageMitigatedPhysical);
    }
}

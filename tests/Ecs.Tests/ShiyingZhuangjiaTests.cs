using DaoHua.Ecs;
using DaoHua.Ecs.Systems;
using Domain.Combat;
using Domain.Common;
using Domain.GameData;
using Xunit;

namespace Ecs.Tests;

public sealed class ShiyingZhuangjiaTests
{
    private static readonly GameDataCatalog Catalog = GameDataCatalog.LoadEmbedded();
    private static readonly CombatantStats Defender = CombatantStats.Create(50_000, 0, 40, 100) with
    {
        MagicResistance = 60, PhysicalDamageReductionPoints = 75, SpellDamageReductionPoints = 25,
        FixedPhysicalDamageReduction = 6, FixedSpellDamageReduction = 4, FireDamageReductionPoints = 50
    };
    private static readonly CombatantStats Armored = Defender with { Traits = [CombatTraitRules.ShiyingZhuangjiaTraitId] };

    [Fact]
    public void FireStormAndBurn_KeepSpellBonusesButMitigateAndRecordPerTarget()
    {
        const string id = "ability.huoyan-fengbao";
        var caster = CombatantStats.Create(50_000, 1, 0, 100) with
        {
            SpellAttack = 1000, MaxManapoints = 5000, FireDamageBonusPoints = 20,
            SpellDamageBonusPoints = 50, FixedSpellDamageBonus = 30,
            PhysicalDamageBonusPoints = 500, FixedPhysicalDamageBonus = 300
        };
        var battle = CombatEncounterState.CreateSymmetric("shiyingzhuangjia", 7,
            [new(caster, [new SkillSlot(Catalog.Abilities[id], Triggers: [])])], [new(Armored), new(Defender)]);
        var recorder = new DuelActionRecorder(
            [new(PlayerId.New(), "攻", 100, caster, [], [], [])],
            [new(PlayerId.New(), "装甲", 100, Armored, [], [], []), new(PlayerId.New(), "普通", 100, Defender, [], [], [])]);
        battle.ActionRecorder = recorder;
        battle.StatsBook = new CombatUnitStatsBook();
        CombatActSystem.DecideInitialActions(battle);

        // 火焰风暴威力为法攻 + 50，下一秒燃烧为法攻 × 20% + 5。两段都吃术法与火行增伤。
        var events = DeterministicCombatEngine.AdvanceTo(battle, 4.1).Events;
        var record = recorder.BuildRecord(CombatOutcome.Draw, 4.1, CombatSide.SideA);
        var output = battle.StatsBook.Entry(battle.SideA[0].Id);
        foreach (var (source, power) in new[] { (id, 1050d), (CombatTraitRules.RanhunTraitId, 205d) })
        {
            var converted = Assert.Single(events, e => e.AbilityId == source && e.TargetId == battle.SideB[0].Id);
            var normal = Assert.Single(events, e => e.AbilityId == source && e.TargetId == battle.SideB[1].Id);
            Assert.Equal(CombatDamageKind.Physical, converted.DamageKind);
            Assert.Equal((CombatResistanceTestMath.Damage(power, 100) * 1.5 * 1.2 / 2 / 1.5 + 30 - 10) * 0.25, converted.Damage, 8);
            Assert.Equal(CombatDamageKind.Spell, normal.DamageKind);
            Assert.Equal((CombatResistanceTestMath.Damage(power, 60) * 1.5 * 1.2 / 1.25 / 1.5 + 30 - 4) * 0.25, normal.Damage, 8);
        }
        Assert.Equal(events.Where(e => e.TargetId == battle.SideB[0].Id).Sum(e => e.Damage), output.DamageDealtPhysical, 8);
        Assert.Equal(events.Where(e => e.TargetId == battle.SideB[1].Id).Sum(e => e.Damage), output.DamageDealtSpell, 8);
        var hits = record.Actions!.SelectMany(a => a.Effects!).Where(e => e.Kind == DuelRecordEffectKind.Damage).ToArray();
        Assert.Equal(4, hits.Length);
        Assert.All(hits, hit =>
        {
            Assert.Equal(CombatElement.Fire, hit.Element);
            Assert.Equal(hit.Target == 1 ? CombatDamageKind.Physical : CombatDamageKind.Spell, hit.DamageKind);
        });
    }

    [Fact]
    public void Dutian_ConvertsOnlySpellPartAndLeavesManaBurnTrue()
    {
        var cloud = CombatantStats.Create(50_000, 0, 0, 100) with { SpellAttack = 1000 };
        var skill = new SkillSlot(Catalog.Abilities[JindanTribulationRules.AbilityDutian], Triggers: []);
        var battle = DeterministicCombatEngine.Start("shiying-dutian", 99, Armored with { MaxManapoints = 5000 },
            [new CombatantTemplate(cloud, [skill], SkillPhases: [new CombatSkillPhase(1, [0])])]);
        battle.StatsBook = new CombatUnitStatsBook();

        var events = DeterministicCombatEngine.AdvanceTo(battle, 3.1).Events;
        var direct = Assert.Single(events, e => e.DamageKind == CombatDamageKind.Physical);
        var burn = Assert.Single(events, e => e.DamageKind == CombatDamageKind.True);
        Assert.Equal(CombatResistanceTestMath.Damage(6000, 100) / 2 - 10, direct.Damage, 8);
        Assert.Equal(1000, burn.Damage);
        var taken = battle.StatsBook.Entry(battle.Player.Id);
        Assert.Equal(direct.Damage, taken.DamageTakenPhysical);
        Assert.Equal(burn.Damage, taken.DamageTakenTrue);
        Assert.Equal(0, taken.DamageTakenSpell);
    }
}

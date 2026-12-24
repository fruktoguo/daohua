using DaoHua.Ecs;
using Domain.Combat;
using Domain.GameData;
using Xunit;

namespace Ecs.Tests;

public sealed class JindanPhysicalSkillTests
{
    private static readonly GameDataCatalog Catalog = GameDataCatalog.LoadEmbedded();
    private static readonly CombatantStats Stats = CombatantStats.Create(100_000, 100, 0, 10, accuracy: 1000)
        with { MaxManapoints = 100_000 };

    private static CombatEncounterState Start(string id, long seed, params CombatantStats[] enemies)
        => DeterministicCombatEngine.Start("jindan", seed,
            new CombatantTemplate(Stats, [new SkillSlot(Catalog.Abilities[id], Triggers: [])]),
            enemies.Select(stats => new CombatantTemplate(stats)).ToArray());

    [Theory]
    [InlineData("ability.duanlangzhan", 0.5, 2, 180)]
    [InlineData("ability.zhuifengwulianzhan", 2, 5, 90)]
    public void BladesLockOneEnemyAndStopOnKill(string id, double cast, int hits, double damage)
    {
        var battle = Start(id, 7, Stats, Stats);
        var strikes = DeterministicCombatEngine.AdvanceTo(battle, cast + 0.01).Events;
        Assert.Equal(hits, strikes.Count);
        Assert.Single(strikes.Select(e => e.TargetId).Distinct());
        Assert.All(strikes, e => Assert.Equal(damage, e.Damage, 6));

        var weak = Stats with { MaxHitpoints = 1 };
        Assert.Single(DeterministicCombatEngine.AdvanceTo(Start(id, 7, weak, weak), cast + 0.01).Events);
    }

    [Fact]
    public void LipihuashanHalvesAccuracyNotHitChanceAndOnlyCritsOnHit()
    {
        var enemy = Stats with { Evasion = 1100, CriticalResistance = 100_000 };
        var evade = DeterministicCombatEngine.CalculateEvadeChance(enemy.Evasion, Stats.Accuracy / 2);
        var hits = 0;
        for (var seed = 1; seed <= 32; seed++)
        {
            var battle = Start("ability.lipihuashan", seed, enemy);
            Assert.Empty(DeterministicCombatEngine.AdvanceTo(battle, 2.99).Events);
            var strike = Assert.Single(DeterministicCombatEngine.AdvanceTo(battle, 3.01).Events);
            var hit = DeterministicCombatEngine.Roll(seed, 0x1000, 1, 1) >= evade;
            Assert.Equal(hit, strike.Hit);
            Assert.Equal(hit, strike.Critical);
            Assert.Equal(hit ? 900 : 0, strike.Damage, 6);
            if (hit) hits++;
        }
        Assert.InRange(hits, 1, 31);
    }

    [Fact]
    public void WanjianRerollsEachSwordByThreatEvenWithoutDeaths()
    {
        for (var seed = 1; seed <= 12; seed++)
        {
            var battle = Start("ability.wanjianguizong", seed, Stats, Stats);
            battle.Enemies[0].Threat = 3 * battle.Enemies[1].Threat;
            var strikes = DeterministicCombatEngine.AdvanceTo(battle, 4.01).Events;
            Assert.Equal(3, strikes.Count);
            for (var i = 0; i < strikes.Count; i++)
            {
                var index = DeterministicCombatEngine.Roll(seed, 0x1000, i, 41) < 0.75 ? 0 : 1;
                Assert.Equal(battle.Enemies[index].Id, strikes[i].TargetId);
            }
        }
    }

    [Fact]
    public void WanjianCountsSummonsAtReleaseAndRetargetsAfterKill()
    {
        var battle = Start("ability.wanjianguizong", 17, Stats with { MaxHitpoints = 1 }, Stats);
        battle.Enemies[1].Threat = 0;
        DeterministicCombatEngine.AdvanceTo(battle, 3);
        battle.AddSummon(battle.Player, new CombatantState("summon:1", Stats, kind: CombatantKind.Summon)
        {
            SummonerIndex = 0, SummonSourceId = "ability.huanchaojia", SummonExpiresAtSeconds = 12
        });
        var strikes = DeterministicCombatEngine.AdvanceTo(battle, 4.01).Events;
        Assert.Equal(4, strikes.Count);
        Assert.Equal(battle.Enemies[0].Id, strikes[0].TargetId);
        Assert.All(strikes.Skip(1), e => Assert.Equal(battle.Enemies[1].Id, e.TargetId));
        Assert.All(strikes, e => Assert.Equal(200, e.Damage, 6));
    }
}

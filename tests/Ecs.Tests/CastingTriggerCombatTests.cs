using System.Text.Json;
using DaoHua.Ecs;
using DaoHua.Ecs.Combat;
using DaoHua.Ecs.Systems;
using Domain.Combat;
using Domain.GameData;
using Xunit;

namespace Ecs.Tests;

public sealed class CastingTriggerCombatTests
{
    private const string Tiangang = "ability.tiangang-duanyue";
    private const string Shield = "ability.gangqi-huti";
    private static readonly GameDataCatalog Catalog = GameDataCatalog.LoadEmbedded();
    private static readonly CombatantStats Stats = CombatantStats.Create(100_000, 20, 50, 1) with { MaxManapoints = 2_000 };
    private static readonly CombatMonsterDefinition Boss = Catalog.CombatMonsters["enemy.zhenxu-guardian"];

    private static JsonElement Read(string comparator) => JsonSerializer.SerializeToElement(new
    {
        dependency = "target-enemy", condition = "casting-ability", comparator, abilityId = Tiangang
    });

    private static SkillSlot Offense(bool hold) =>
        new(Catalog.Abilities["ability.heavy-slash"], Triggers: [Read(hold ? "is-inactive-hold-basic" : "is-inactive")]);

    private static CombatantTemplate BossCastingOnly() => new(Boss.Stats,
        [Boss.Skills.Single(skill => skill.Ability.GetProperty("id").GetString() == Tiangang)], Boss.Id, Boss.Rank);

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void Tiangang_BasicAttackCanBeHeldWhileShieldSkillStillCasts(bool hold)
    {
        var battle = CombatEncounterState.Create("observe-tiangang", 7, new(Stats,
            [Offense(hold), new(Catalog.Abilities[Shield], Triggers: [Read("is-active")])]), [BossCastingOnly()]);
        var enemy = battle.Enemies[0];
        // 进入真实技能的 55% 血线，只保留本用例关注的妖王出招槽。
        enemy.Hitpoints *= 0.5;
        DeterministicCombatEngine.DecideInitialActions(battle);
        Assert.Equal(0, enemy.PendingSkillIndex);
        var finish = enemy.NextAttackAtSeconds;
        var during = DeterministicCombatEngine.AdvanceTo(battle, finish - 0.01);

        Assert.Contains(during.Events, e => e.AttackerId == battle.Player.Id && e.AbilityId == Shield);
        Assert.True(battle.Player.Shield > 0);
        Assert.Equal(!hold, during.Events.Any(e => e.AttackerId == battle.Player.Id && e.AbilityId is null && e.TargetId == enemy.Id));
        Assert.Equal(!hold, enemy.BuffStacks("buff.tiangang") > 0);

        var after = DeterministicCombatEngine.AdvanceTo(battle, finish + 4);
        Assert.Contains(after.Events, e => e.AttackerId == enemy.Id && e.AbilityId == Tiangang);
        Assert.Contains(after.Events, e => e.AttackerId == battle.Player.Id && e.AbilityId == "ability.heavy-slash");
    }

    [Fact]
    public void Hold_ConsumesSelectionOrdinalWithoutGeneratingAnAttack()
    {
        var caster = new CombatantTemplate(Stats, [Offense(hold: true)]);
        var guarded = new CombatantTemplate(Stats, [new SkillSlot(Catalog.Abilities[Tiangang], Triggers: [])]);
        var other = new CombatantTemplate(Stats);
        CombatEncounterState Battle(long seed) => DeterministicCombatEngine.Start("hold-redraw", seed, caster, [guarded, other]);

        var battle = Enumerable.Range(1, 100).Select(seed => Battle(seed)).First(candidate =>
            DeterministicCombatEngine.SelectEnemyTarget(candidate, 0, 0, 3) == candidate.Enemies[0]
            && DeterministicCombatEngine.SelectEnemyTarget(candidate, 0, 1, 3) == candidate.Enemies[1]);
        // 两拍内避开其余边界；第一拍读条对象被保护，第二拍重新抽到另一个目标。
        battle.Player.PendingSkillIndex = -1;
        battle.Player.SkillCooldownUntil![0] = 10;
        battle.Player.NextAttackAtSeconds = 1;
        battle.Enemies[1].NextAttackAtSeconds = 10;
        var first = DeterministicCombatEngine.AdvanceTo(battle, 1);
        Assert.Empty(first.Events);
        Assert.Equal(1, battle.Player.AttackCount);
        var second = DeterministicCombatEngine.AdvanceTo(battle, 2);
        Assert.Contains(second.Events, e => e.AttackerId == battle.Player.Id && e.TargetId == battle.Enemies[1].Id);
    }

    [Theory]
    [InlineData(16L)]
    [InlineData(17L)]
    public async Task SymmetricWave_HoldUsesWaveStartCastingEvenIfTheCasterGoesFirst(long seed)
    {
        var battle = CombatEncounterState.CreateSymmetric("wave-hold", seed, [new(Stats, [Offense(hold: true)])],
            [new(Stats, [new(Catalog.Abilities[Tiangang], Triggers: [])])]);
        CombatActSystem.DecideInitialActions(battle);
        var attacker = battle.SideA[0];
        var caster = battle.SideB[0];
        attacker.PendingSkillIndex = -1;
        var at = attacker.NextAttackAtSeconds = caster.NextAttackAtSeconds;

        using var owner = new EcsWorldShard(Catalog, setWorldAsDefault: false);
        var call = owner.Fiber.CallAsync((fiber, _) =>
        {
            using var mounted = new DuelTagBattle(fiber, battle);
            CombatEventAdvanceSystem.AdvanceDuelTo(mounted.Battle, at);
            var events = Assert.IsType<List<CombatEvent>>(mounted.Battle.Phase.Events);
            // 种子奇偶互换先出手侧；出手清除的吟唱槽不能让同刻另一侧多打一刀。
            Assert.Contains(events, e => e.AttackerId == caster.Id && e.AbilityId == Tiangang);
            Assert.DoesNotContain(events, e => e.AttackerId == attacker.Id && e.TargetId == caster.Id);
            Assert.Equal(1, attacker.AttackCount);
            return ValueTask.FromResult(true);
        });
        await owner.Fiber.DrainMailboxAsync();
        Assert.True(await call);
    }
}

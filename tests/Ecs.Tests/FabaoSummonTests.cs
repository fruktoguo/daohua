using System.Text.Json;
using DaoHua.Ecs;
using DaoHua.Ecs.Combat;
using Domain.Combat;
using Domain.Player;
using Xunit;

namespace Ecs.Tests;

public sealed class FabaoSummonTests
{
    private const string Crab = "ability.huanchaojia";
    private const string Crow = "ability.zhaoyingya";
    private const string Mirror = "item.fabao-sanshengjing";
    private static readonly CombatantStats Panel = CombatantStats.Create(1_000_000, 1_000, 100, 1, accuracy: 1_000_000)
        with { MaxManapoints = 1_000_000, SpellAttack = 600 };
    private static readonly CombatantTemplate Enemy = new(Panel with { Defense = 0, AttackIntervalSeconds = 100 });

    [Fact]
    public void FallenEnemySummonKeepsItsPveRosterPositionWithoutSchedulingExpiration()
    {
        var battle = DeterministicCombatEngine.Start("fallen-enemy-crow", 17, Panel, Panel);
        var owner = battle.Enemies[0];
        FabaoSummons.Summon(battle, owner, Crow);
        var fallen = Assert.Single(owner.Summons!);
        fallen.Hitpoints = 0;
        var result = DeterministicCombatEngine.AdvanceTo(battle, 13);
        Assert.Equal(13, battle.ElapsedSeconds);
        Assert.Same(fallen, battle.Enemies[1]);
        Assert.Equal(fallen.Id, Assert.Single(CombatEncounterState.Snapshot(owner).Summons!).Id);
        Assert.DoesNotContain(result.Events, e => e.AttackerId == fallen.Id);
        FabaoSummons.Summon(battle, owner, Crow);
        Assert.Equal(2, battle.Enemies.Count);
        Assert.NotSame(fallen, battle.Enemies[1]);
        Assert.Same(battle.Enemies[1], Assert.Single(owner.Summons!));
    }

    [Fact]
    public void EnemySummonLeavesBeforeItsLastSwingAndReleasesTheNextPveBoundary()
    {
        var summoner = new CombatantTemplate(Panel, [Skill(Crab)]);
        var battle = DeterministicCombatEngine.Start("enemy-crab", 17, new CombatantTemplate(Panel), [summoner]);
        DeterministicCombatEngine.AdvanceTo(battle, 2);
        var owner = battle.Enemies[0];
        var crab = Assert.Single(owner.Summons!);
        var expiry = crab.SummonExpiresAtSeconds;
        Assert.Equal(13.5, expiry, 8);
        Assert.Same(crab, battle.Enemies[1]);

        // 恰好停在到期边界，旧实现若留下召唤物会再次选中本时刻，不能等十万次循环才检出。
        var result = DeterministicCombatEngine.AdvanceTo(battle, expiry);
        Assert.Same(owner, Assert.Single(battle.Enemies));
        Assert.Empty(owner.Summons!);
        Assert.Null(CombatEncounterState.Snapshot(owner).Summons);
        Assert.Equal(-1, crab.EntityId);
        Assert.Contains(result.Events, e => e.AttackerId == crab.Id && e.AtSeconds < expiry);
        Assert.DoesNotContain(result.Events, e => e.AttackerId == crab.Id && e.AtSeconds >= expiry);
        Assert.True(DeterministicCombatEngine.NextBoundarySeconds(battle, 16) > expiry);
        DeterministicCombatEngine.AdvanceTo(battle, 16);
        Assert.Equal(16, battle.ElapsedSeconds);
    }

    [Fact]
    public void CastsCoexistAndResumeFromLockedPanelUntilExpiry()
    {
        var caster = new CombatantTemplate(Panel, [Skill(Crab), Skill(Crow)]);
        var battle = DeterministicCombatEngine.Start("summons", 17, caster, [Enemy]);
        DeterministicCombatEngine.AdvanceTo(battle, 3.1);
        Assert.Equal(3, battle.PlayerAllies.Count);
        var crab = battle.PlayerAllies[1];
        var crow = battle.PlayerAllies[2];
        Assert.Equal(150, crab.Stats.Defense);
        Assert.True(crab.Threat >= 400);
        Assert.Equal(210, crow.Stats.AttackPower);
        Assert.Equal(CombatElement.Metal, crow.Stats.Element);
        Assert.True(crow.PendingActionDurationSeconds < crab.PendingActionDurationSeconds);
        battle.Player.SetBuff(new CombatBuffState("spell", 20, 1, "术攻", Effects: [new(BuffEffectChannel.SpellAttackPower, 300)]));
        FabaoSummons.Summon(battle, battle.Player, Crab);
        Assert.DoesNotContain(crab, battle.PlayerAllies);
        Assert.Same(crow, battle.PlayerAllies[1]);
        Assert.Equal(210, crow.EffectiveStats.AttackPower);
        battle.Player.MaxJindanMana = 500;
        battle.Player.JindanMana = 400;
        battle.Player.FabaoMana = 120;
        battle.Player.TunriMana = 45;
        battle.Player.FabaoItemId = Mirror;
        battle.Player.FabaoThreshold = -1;
        battle.Player.JindanThreshold = 23;
        battle.Player.FabaoEnabled = false;
        var snapshot = JsonSerializer.Serialize(CombatEncounterState.Snapshot(battle.Player));
        var resumed = CombatEncounterState.Restore(battle.EncounterId, battle.Seed, caster,
            JsonSerializer.Deserialize<CombatantSnapshot>(snapshot)!, [Enemy],
            [CombatEncounterState.Snapshot(battle.Enemies[0])], battle.ElapsedSeconds, battle.Outcome, battle.Sequence);
        Assert.Equal(snapshot, JsonSerializer.Serialize(CombatEncounterState.Snapshot(resumed.Player)));
        var expected = DeterministicCombatEngine.AdvanceTo(battle, 16);
        var actual = DeterministicCombatEngine.AdvanceTo(resumed, 16);
        Assert.Equal(expected.Events.ToArray(), actual.Events.ToArray());
        Assert.Contains(actual.Events, e => e.AttackerId == crow.Id && e.DamageKind == CombatDamageKind.Physical);
        Assert.DoesNotContain(actual.Events, e => e.AttackerId == crow.Id && e.AtSeconds >= 15);
        Assert.Single(resumed.PlayerAllies);
        Assert.Null(CombatEncounterState.Snapshot(resumed.Player).Summons);
    }

    [Fact]
    public void MirrorCreatesTwoIndependentPhysicalAttackersWithoutOnHitEffects()
    {
        var caster = new CombatantTemplate(Panel with
        {
            Effects = new CombatEffectProfile(HpDrainPoints: 50), EquipmentPassives = EquipmentPassives.Elei,
            TotalDamageBonusPoints = 50, DamageAbsorptionPoints = 25
        });
        var battle = DeterministicCombatEngine.Start("mirror", 9, caster, [Enemy]);
        battle.Player.FabaoItemId = Mirror;
        battle.Player.FabaoEnhancementLevel = 20;
        var cost = FabaoRules.MaxMana(Mirror, 20);
        battle.Player.FabaoMana = cost;
        battle.Player.FabaoThreshold = -1;
        var result = DeterministicCombatEngine.AdvanceTo(battle, 2.1);
        Assert.Equal(0, battle.Player.FabaoMana);
        Assert.Equal(3, battle.PlayerAllies.Count);
        Assert.All(battle.PlayerAllies.Skip(1), clone =>
        {
            Assert.True(clone.IsSummon);
            Assert.Empty(clone.Skills);
            Assert.Empty(clone.Buffs);
            Assert.Empty(clone.FabaoItemId);
            Assert.Equal(EquipmentPassives.None, clone.Stats.EquipmentPassives);
            Assert.Equal(CombatEffectProfile.Empty, clone.Stats.Effects);
            Assert.Equal(25, clone.Stats.DamageAbsorptionPoints);
            Assert.Equal(50, clone.Stats.TotalDamageBonusPoints);
            Assert.Equal(cost, clone.MirrorMana);
            var hit = Assert.Single(result.Events, e => e.AttackerId == clone.Id);
            Assert.Equal(CombatDamageKind.Physical, hit.DamageKind);
            Assert.Equal(1300 * 1.5 * cost / (cost + 165000), hit.Damage, 6);
        });
        var resumed = CombatEncounterState.Restore(battle.EncounterId, battle.Seed, caster,
            CombatEncounterState.Snapshot(battle.Player), [Enemy], [CombatEncounterState.Snapshot(battle.Enemies[0])],
            battle.ElapsedSeconds, battle.Outcome, battle.Sequence);
        var target = resumed.PlayerAllies[1];
        var actual = CombatDamageSettlement.Apply(resumed, resumed.Enemies[0], target, 100).Actual;
        Assert.Equal(100 * (1 + 495000 / cost), actual, 6);
    }

    [Fact]
    public void KilledGuardLeavesWithoutMemberDeathOrRespawn()
    {
        var enemy = Panel with { AttackPower = 900_000, ResistanceBase = 100_000 };
        var battle = DeterministicCombatEngine.Start("guard", 23, Panel, enemy, playerRespawnSeconds: 2);
        battle.Player.Threat = 0;
        battle.Player.NextAttackAtSeconds = 20;
        FabaoSummons.Summon(battle, battle.Player, Crab);
        var guard = battle.PlayerAllies[1];
        var result = DeterministicCombatEngine.AdvanceTo(battle, 1.1);
        Assert.Contains(result.Events, e => e.TargetId == guard.Id && e.TargetHitpointsAfter == 0);
        Assert.Null(result.AllyDeathMarks);
        Assert.Single(battle.PlayerAllies);
        Assert.Null(CombatEncounterState.Snapshot(battle.Player).Summons);
    }

    [Fact]
    public void BothSidesSummonInSameWaveAndRetainTheirReplayEventsAfterExpiry()
    {
        var script = DuelScriptEngine.Resolve(DuelTagFixture.Make(1, Panel, [Skill(Crow)]),
            DuelTagFixture.Make(2, Panel, [Skill(Crab)]), 13, new DuelSettings(MaxDuelSeconds: 16), DuelTagFixture.Catalog);
        Assert.Contains(script.Events, e => e.AttackerIsInitiator && e.AttackerUnitIndex == 1 && e.Damage > 0);
        Assert.Contains(script.Events, e => !e.AttackerIsInitiator && e.AttackerUnitIndex == 1 && e.Damage > 0);
        Assert.DoesNotContain(script.Events, e => e.AttackerUnitIndex == 1 && e.AtSeconds >= 13.5);
        Assert.True(script.InitiatorRecord!.IsValid);
    }

    [Theory]
    [InlineData(100, CombatOutcome.PlayerWon, 1)]
    [InlineData(1000000, CombatOutcome.EnemyWon, 12)]
    public void LastSummonCanWinOrExpireAfterAllMembersFall(double hp, CombatOutcome expected, double at)
    {
        CombatantTemplate[] allies = [new(Panel), new(Panel)];
        CombatantTemplate[] enemies = [new(Enemy.Stats with { MaxHitpoints = hp })];
        var battle = CombatEncounterState.CreateAllied("party", 7, allies, 0, enemies, 20, wipeEndsBattle: true);
        FabaoSummons.Summon(battle, battle.Player, Crab);
        foreach (var member in battle.PlayerAllies.Take(battle.MemberCount))
        {
            member.Hitpoints = 0;
            member.RespawnAtSeconds = 20;
        }
        var projected = Project(battle, 1);
        Assert.False(projected.IsAllAlliesDowned);
        DeterministicCombatEngine.AdvanceTo(projected, 18);
        Assert.Equal(at, projected.ElapsedSeconds);
        Assert.Equal(expected, projected.Outcome);
        Assert.Equal(expected, Project(projected, 0).Outcome);

        CombatEncounterState Project(CombatEncounterState current, int self) => CombatEncounterState.RestoreAllied(
            current.EncounterId, current.Seed, allies,
            current.PlayerAllies.Take(current.MemberCount).Select(CombatEncounterState.Snapshot).ToArray(), self,
            enemies, current.Enemies.Select(CombatEncounterState.Snapshot).ToArray(), current.ElapsedSeconds,
            current.Outcome, current.Sequence, current.PlayerRespawnSeconds, current.WipeEndsBattle);
    }

    private static SkillSlot Skill(string id) => new(DuelTagFixture.Catalog.Abilities[id], Triggers: []);
}

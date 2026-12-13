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

    [Fact]
    public void DuelConsumable_CastingRemainingSeconds_WakesPreciselyBeforeCastCompletesAndIsSymmetric()
    {
        const string pillId = "item.zhixue-powder";
        var defenderStats = Stats with { AttackPower = 0, AttackIntervalSeconds = 10 };
        var casterStats = Stats with { AttackPower = 0, AttackIntervalSeconds = 10 };
        var castSkill = new SkillSlot(Catalog.Abilities[Tiangang], Triggers: []);
        var remainingRule = JsonSerializer.SerializeToElement(new
        {
            dependency = "target-enemy",
            condition = "casting-remaining-seconds",
            comparator = "less-than-equal",
            value = 1.5
        });
        var pillSlot = new DuelConsumableSlotSnapshot(0, Domain.Player.AutoUseSlotState.SlotGroupPotion, pillId, 0, 0);
        var triggers = new Dictionary<string, JsonElement[]> { [pillId] = [remainingRule] };
        var balances = new Dictionary<string, double> { [pillId] = 1 };

        var defender = new Domain.Combat.DuelCombatant(Domain.Common.PlayerId.New(), "守方", 1, defenderStats, [], [], [],
            ConsumableSlots: [pillSlot], ConsumableTriggers: triggers, ItemBalances: balances);
        var caster = new Domain.Combat.DuelCombatant(Domain.Common.PlayerId.New(), "攻方", 1, casterStats, [castSkill], [], []);
        var settings = Catalog.Duel with { MaxDuelSeconds = 12 };

        var forward = DuelScriptEngine.Resolve(defender, caster, 19, settings, Catalog);
        var reversed = DuelScriptEngine.Resolve(caster, defender, 19, settings, Catalog);

        var castEvent = forward.Events.First(e => e.AbilityId == Tiangang);
        var pillEvent = forward.Events.First(e => e.AbilityId == pillId);
        // 消耗品必须在天罡断岳落地前恰好 1.5s 精准抢拍触发（不是开场 0s，也不是落地后）
        Assert.Equal(castEvent.AtSeconds - 1.5, pillEvent.AtSeconds, 3);
        Assert.True(pillEvent.AtSeconds > 0.5 && pillEvent.AtSeconds < castEvent.AtSeconds);

        // 交换先后手，触发时刻保持完全对称
        var revCast = reversed.Events.First(e => e.AbilityId == Tiangang);
        var revPill = reversed.Events.First(e => e.AbilityId == pillId);
        Assert.Equal(castEvent.AtSeconds, revCast.AtSeconds, 6);
        Assert.Equal(pillEvent.AtSeconds, revPill.AtSeconds, 6);

        // 对手没有读条技能（纯普攻）时，<= 1.5s 严禁误触发
        var idleOpponent = new Domain.Combat.DuelCombatant(Domain.Common.PlayerId.New(), "普攻桩", 1, casterStats, [], [], []);
        var idleScript = DuelScriptEngine.Resolve(defender, idleOpponent, 19, settings, Catalog);
        Assert.DoesNotContain(idleScript.Events, e => e.AbilityId == pillId);
    }

    [Fact]
    public void DuelConsumable_ChannelTotalRemainingSeconds_WakesOnLaterChannelTick()
    {
        const string leijieId = "ability.leijie";
        const string pillId = "item.zhixue-powder";
        var quietStats = Stats with { AttackPower = 0, AttackIntervalSeconds = 20, MaxManapoints = 10_000_000 };
        var channelSkill = new SkillSlot(Catalog.Abilities[leijieId], Triggers: []);
        // 雷劫共 10 跳、每跳 0.5s（总计 5.0s）；配置 <= 1.2s 应在剩余总时长恰好降至 1.2s（t = 3.8s）时触发
        var remainingRule = JsonSerializer.SerializeToElement(new
        {
            dependency = "target-enemy",
            condition = "casting-remaining-seconds",
            comparator = "less-than-equal",
            value = 1.2
        });
        var pillSlot = new DuelConsumableSlotSnapshot(0, Domain.Player.AutoUseSlotState.SlotGroupPotion, pillId, 0, 0);
        var defender = new Domain.Combat.DuelCombatant(Domain.Common.PlayerId.New(), "守方", 1, quietStats, [], [], [],
            ConsumableSlots: [pillSlot],
            ConsumableTriggers: new Dictionary<string, JsonElement[]> { [pillId] = [remainingRule] },
            ItemBalances: new Dictionary<string, double> { [pillId] = 1 });
        var caster = new Domain.Combat.DuelCombatant(Domain.Common.PlayerId.New(), "雷修", 1, quietStats, [channelSkill], [], []);
        var script = DuelScriptEngine.Resolve(defender, caster, 23, Catalog.Duel with { MaxDuelSeconds = 8 }, Catalog);

        var channelTicks = script.Events.Where(e => e.AbilityId == leijieId).ToList();
        Assert.True(channelTicks.Count >= 10, $"雷劫应完成 10 跳，实际 {channelTicks.Count} 跳");
        var lastTickAt = channelTicks[9].AtSeconds;
        var pillEvent = Assert.Single(script.Events, e => e.AbilityId == pillId);
        // 必须在总引导结束前 1.2s 精准触发（即不会在第 1 跳 0.5s 提前误触发）
        Assert.Equal(lastTickAt - 1.2, pillEvent.AtSeconds, 3);
        Assert.True(pillEvent.AtSeconds > channelTicks[5].AtSeconds);
    }

    [Fact]
    public void ActiveSkill_AndOrCombinedTriggers_CastOnSecondOrBranch()
    {
        // 配置罡气护体：自身生命 <= 20%（满血为假） 或 (目标施放天罡断岳 且 目标剩余读条 <= 4s)（为真）
        var lowHp = JsonSerializer.SerializeToElement(new
        {
            dependency = "self", condition = "current-hp-percentage", comparator = "less-than-equal", value = 20.0
        });
        var enemyCasting = JsonSerializer.SerializeToElement(new
        {
            dependency = "target-enemy", condition = "casting-ability", comparator = "is-active", abilityId = Tiangang, logic = "or"
        });
        var enemyRem = JsonSerializer.SerializeToElement(new
        {
            dependency = "target-enemy", condition = "casting-remaining-seconds", comparator = "less-than-equal", value = 10.0, logic = "and"
        });
        var shieldSlot = new SkillSlot(Catalog.Abilities[Shield], Triggers: [lowHp, enemyCasting, enemyRem]);
        var battle = CombatEncounterState.Create("and-or-shield", 11, new(Stats, [shieldSlot]), [BossCastingOnly()]);
        var enemy = battle.Enemies[0];
        enemy.Hitpoints *= 0.5;
        DeterministicCombatEngine.DecideInitialActions(battle);
        Assert.Equal(0, enemy.PendingSkillIndex);

        var finish = enemy.NextAttackAtSeconds;
        var res = DeterministicCombatEngine.AdvanceTo(battle, finish - 0.01);
        Assert.Contains(res.Events, e => e.AttackerId == battle.Player.Id && e.AbilityId == Shield);
        Assert.True(battle.Player.Shield > 0);
    }
}

using System.Text.Json;
using DaoHua.Ecs;
using DaoHua.Ecs.Combat;
using DaoHua.Ecs.Components;
using DaoHua.Ecs.Systems;
using Domain.Combat;
using Domain.Common;
using Domain.Player;
using Xunit;
using YuoCore.Ecs;
using YuoCore.Ecs.Helpers;
using YuoCore.Runtime;

namespace Ecs.Tests;

[Collection("ECS telemetry")]
public sealed class DuelTagRuntimeTests
{
    [Fact]
    public async Task ArenaLeaseCleansUpAfterFailedOpeningAndKeepsParallelResultsIndependent()
    {
        using var runtime = new EcsGameRuntime(DuelTagFixture.Catalog);
        var (left, right, seed) = DuelTagFixture.Build("lethal");
        string Resolve() => DuelTagFixture.Fingerprint(runtime.ResolveArena(left[0], right[0], seed));
        var expected = Resolve();
        var failure = new InvalidOperationException("开场中断");
        YuoFiber? first = null;
        try
        {
            ArenaOpeningProbe.Observe.Value = battle =>
            {
                first = YuoFiber.Current;
                FabaoSummons.Summon(battle.Encounter, battle.Encounter.SideB[0], "ability.zhaoyingya");
                throw failure;
            };
            Assert.Same(failure, Assert.Throws<InvalidOperationException>(Resolve));
            Assert.NotNull(first);
            Assert.NotSame(runtime.Fiber, first);
            Assert.False(first.IsDisposed);
            Assert.Equal(0, first.PendingMessageCount);
            AssertReleased(first.World, []);
            ArenaOpeningProbe.Observe.Value = _ => Assert.Same(first, YuoFiber.Current);
            Assert.Equal(expected, Resolve());
        }
        finally { ArenaOpeningProbe.Observe.Value = null; }

        var results = await Task.WhenAll(Enumerable.Range(0, 8).Select(_ => Task.Run(Resolve)));
        Assert.All(results, result => Assert.Equal(expected, result));
        Assert.Same(runtime.World, YuoWorld.Instance);
    }

    [SystemOrder(1000)]
    internal sealed class ArenaOpeningProbe : YuoSystem<DuelBattleComponent>, IDuelStartTraits
    {
        internal static readonly AsyncLocal<Action<DuelBattleComponent>?> Observe = new();
        public override void Run(DuelBattleComponent battle) => Observe.Value?.Invoke(battle);
    }

    [Fact]
    public async Task DisposingDuelClearsHandlesForSummonsAddedAfterBinding()
    {
        using var runtime = new EcsGameRuntime(DuelTagFixture.Catalog);
        var fighter = new CombatantTemplate(CombatantStats.Create(100, 10, 1, 1));
        var encounter = CombatEncounterState.CreateSymmetric("summon-release", 5, [fighter], [fighter]);
        var fiber = runtime.Fiber;
        var originalCount = fiber.World.Entities.Count;
        await fiber.PostAsync(owner =>
        {
            using var duel = new DuelTagBattle(owner, encounter);
            FabaoSummons.Summon(encounter, encounter.SideB[0], "ability.zhaoyingya");
        });
        await fiber.DrainMailboxAsync();

        Assert.Equal(2, encounter.SideB.Count);
        Assert.Null(encounter.TriggerSink);
        Assert.False(encounter.HasAnyAttachedEntity);
        Assert.Equal(originalCount, fiber.World.Entities.Count);
    }

    // 攻击者等级基准减伤，PVP 最终伤害与回血均乘 0.25 后的逐事件结算基线，含吸血后重斩决策和消耗品时序。
    [InlineData("wave-odd", "BD58C0D82AC1964BBA3084C8263009505A9C6A75BA464AB7DC7B9C90388FB8CB")]
    [InlineData("wave-even", "148B0D16365F0BC00FC66E1B9779E676671938FA0F7884BFFB0D518B4EABAD72")]
    [InlineData("lethal", "EC19EB70A80568AA015BCCCCEDE22B474E59989FD37F5C287A6774D4E2A26685")]
    [InlineData("consumable", "C979FDE26445CAC45B59C50F01F7E2C4A80B7AF3FB8A97BE3651CD25A2CE536B")]
    [InlineData("consumable-lethal", "D5D2F53E62A52C4BDE302F97D29F1FC77A881D956990FA8F11BE8FBA2871C51D")]
    [InlineData("remembrance-odd", "4BE965C62607EBE0A9DA5696AEEDDF6F019FE3B94B9E4DC1F1805BFF02454C09")]
    [InlineData("remembrance-even", "45D08C43E68E2E503122F92D79D3348B03555338606038EBE57EED412F5CE1F7")]
    [InlineData("v52-consumable", "52D0C48F1A4910E48D99D822E4A6C6707CBB9C4A4C2B19EAD06ED72E23562159")]
    [Theory]
    public async Task SelectedMirrors_ScriptSettlementMatchesFrozenA(string scenario, string baseline)
    {
        var (left, right, seed) = DuelTagFixture.Build(scenario);
        using var runtime = Start(left[0].PlayerId);
        var script = await runtime.ResolveSelectedDuelAsync(left[0].PlayerId.Value, left, right, seed);
        // 排定时长是新加的展示元数据，另有剧本、存档、WebSocket 往返门禁；旧基线仍完整校验其余字段。
        var settlement = script with { Events = script.Events.Select(frame => frame with { ActionDurationSeconds = null }).ToArray() };
        Assert.Equal(baseline, DuelTagFixture.Fingerprint(settlement));
    }

    [Fact]
    public async Task SelectedMirrors_WaveAndSingleConsumeInOrderAndDecideFromCommittedState()
    {
        var (left, right, seed) = DuelTagFixture.Build("wave-odd");
        var owner = left[0].PlayerId.Value;
        using var runtime = Start(left[0].PlayerId);
        var world = runtime.GetWorld(owner);
        var fiber = runtime.GetFiber(owner);
        var trace = EnableTrace(world);
        var pveEntity = world.GetEntity(runtime.CreateEncounter(owner, "encounter.qi-beast", seed: 987));
        Assert.NotNull(pveEntity);
        var before = JsonSerializer.Serialize(runtime.ExportSnapshot(owner).State);
        var frames = new DuelFrameCounter();
        world.Time = frames;
        await runtime.ResolveSelectedDuelAsync(owner, left, right, seed);

        // 奇数种子乙侧先出手、侧内按成员序；本波每人命中触发的两条信箱先于本次出手返回。
        var atOne = trace.Where(entry => entry.At == 1).ToArray();
        Assert.Equal(["resolve:sideB:0", "resolve:sideB:1", "resolve:sideA:0", "IDuelCommitActionWave", "IDuelNextDecision", "ICombatOutcomePhase"],
            atOne.Where(entry => !entry.Phase.StartsWith("hit:")).Select(entry => entry.Phase));
        var actorEnds = atOne.Where(entry => entry.Phase.StartsWith("resolve:")).ToArray();
        var hitEntries = atOne.Where(entry => entry.Phase.StartsWith("hit:")).ToArray();
        Assert.Equal(["sideB:0", "sideB:0", "sideB:1", "sideB:1", "sideA:0", "sideA:0"],
            hitEntries.Select(entry => entry.Phase[4..]));
        Assert.All(actorEnds, entry => Assert.Equal(actorEnds[0].Hp, entry.Hp));
        Assert.All(actorEnds, entry => Assert.Equal(actorEnds[0].Shield, entry.Shield));
        for (var actor = 0; actor < actorEnds.Length; actor++)
        {
            Assert.True(Array.IndexOf(atOne, hitEntries[2 * actor + 1]) < Array.IndexOf(atOne, actorEnds[actor]));
            if (actor > 0)
                Assert.True(Array.IndexOf(atOne, actorEnds[actor - 1]) < Array.IndexOf(atOne, hitEntries[2 * actor]));
        }
        var committed = Assert.Single(atOne, entry => entry.Phase == "IDuelCommitActionWave");
        var decided = Assert.Single(atOne, entry => entry.Phase == "IDuelNextDecision");
        Assert.False(actorEnds[0].Hp.SequenceEqual(committed.Hp) && actorEnds[0].Shield.SequenceEqual(committed.Shield));
        Assert.Equal(committed.Hp, decided.Hp);
        Assert.Equal(committed.Shield, decided.Shield);
        Assert.Equal(-1, committed.PendingSkills[2]);
        Assert.Equal(0, decided.PendingSkills[2]); // 吸血后超过重斩触发阈值，确实基于波后实账决策。
        Assert.Equal(committed.Mana[2] - 16, decided.Mana[2]);
        Assert.All(atOne, entry => Assert.Same(fiber, entry.Fiber));

        var single = trace.Where(entry => entry.At == 1.5 && !entry.Phase.StartsWith("hit:")).ToArray();
        Assert.Equal(["resolve:sideA:1", "IDuelNextDecision", "ICombatOutcomePhase"], single.Select(entry => entry.Phase));
        Assert.Equal(single[0].Hp, single[1].Hp);
        Assert.Equal(0, frames.Count);
        Assert.Same(pveEntity, world.GetEntity(pveEntity.ID));
        Assert.Equal(before, JsonSerializer.Serialize(runtime.ExportSnapshot(owner).State));
        AssertReleased(world, trace);
    }

    [Fact]
    public async Task SelectedMirrors_LethalWaveConsumesShieldsAndDeathsBeforeDecisionAndOutcome()
    {
        var (left, right, seed) = DuelTagFixture.Build("lethal");
        using var runtime = Start(left[0].PlayerId);
        var owner = left[0].PlayerId.Value;
        var trace = EnableTrace(runtime.GetWorld(owner));
        var script = await runtime.ResolveSelectedDuelAsync(owner, left, right, seed);
        Assert.Equal(CombatOutcome.Draw, script.Outcome);
        var atOne = trace.Where(entry => entry.At == 1 && !entry.Phase.StartsWith("hit:")).ToArray();
        Assert.Equal(["resolve:sideB:0", "resolve:sideA:0", "IDuelCommitActionWave", "IDuelNextDecision", "ICombatOutcomePhase"],
            atOne.Select(entry => entry.Phase));
        Assert.All(atOne.Take(2), entry =>
        {
            Assert.All(entry.Hp, hp => Assert.True(hp > 0));
            Assert.All(entry.Shield, shield => Assert.True(shield > 0));
        });
        Assert.All(atOne.Skip(2), entry =>
        {
            Assert.Equal([0d, 0d], entry.Hp);
            Assert.Equal([0d, 0d], entry.Shield);
        });
        Assert.Equal(CombatOutcome.Running, atOne[3].Outcome);
        Assert.Equal(CombatOutcome.Draw, atOne[4].Outcome);
    }

    [Fact]
    public async Task 已充能阵盘按斗法镜像而非上场充能点数提供护盾()
    {
        var (left, right, seed) = DuelTagFixture.Build("consumable");
        left[0] = left[0] with
        {
            Stats = left[0].Stats with { ConsumableEffectPoints = 10 },
            ConsumableSlots = [new(0, AutoUseSlotState.SlotGroupGeneral, "item.zhenyue-formation-disk", 0, 30, 20)]
        };
        right[0] = right[0] with { ConsumableSlots = [] };
        using var runtime = Start(left[0].PlayerId);
        var owner = left[0].PlayerId.Value;
        var trace = EnableTrace(runtime.GetWorld(owner));
        await runtime.ResolveSelectedDuelAsync(owner, left, right, seed);
        Assert.Equal(275, trace.First(entry => entry.At == 5 && entry.Shield[0] > 0).Shield[0], 8);
    }

    [Fact]
    public async Task SelectedMirrors_InstantConsumablesReplanAfterStrikeCommitAtTheSameTime()
    {
        var (left, right, seed) = DuelTagFixture.Build("consumable");
        using var runtime = Start(left[0].PlayerId);
        var owner = left[0].PlayerId.Value;
        var trace = EnableTrace(runtime.GetWorld(owner));
        var script = await runtime.ResolveSelectedDuelAsync(owner, left, right, seed);
        var opening = trace.Where(entry => entry.At == 0).ToArray();
        Assert.Equal([
            "IDuelPlanSustained", "IDuelCommitSustained", "IDuelPlanSustained", "IDuelNextDecision",
            "IDuelPlanSustained", "IDuelPlanInstant", "IDuelCommitInstant", "IDuelPlanSustained",
            "IDuelPlanInstant", "IDuelCommitInstant", "IDuelPlanSustained", "IDuelPlanInstant"
        ], opening.Select(entry => entry.Phase));
        Assert.Equal([5_000d, 5_000d], opening[5].Hp);
        Assert.All(opening[6].Hp, hp => Assert.InRange(hp, 1, 4_750));
        Assert.Equal(opening[6].Hp, opening[8].Hp);
        // 止血散只授予回春 Buff，不在使用瞬间回血；两侧均在下一个真实周期相位读取该 Buff。
        Assert.Equal(opening[8].Hp, opening[9].Hp);
        Assert.DoesNotContain(true, opening[8].HasZhixue);
        Assert.DoesNotContain(false, opening[9].HasZhixue);
        Assert.Contains(trace, entry => entry.Phase == "ICombatBuffTickPhase" && entry.At == 5
            && entry.HasZhixue.All(active => active));
        Assert.Equal(["item.leiji-talisman", "item.leiji-talisman", "item.zhixue-powder", "item.zhixue-powder"],
            script.Events.Where(e => e.AtSeconds == 0 && e.AbilityId is "item.leiji-talisman" or "item.zhixue-powder")
                .Select(e => e.AbilityId));
    }

    [Fact]
    public async Task SelectedMirrors_DisablingRealCommitSubscriberFailsAndReleasesTemporaryEntities()
    {
        var (left, right, seed) = DuelTagFixture.Build("lethal");
        var owner = left[0].PlayerId.Value;
        using var runtime = Start(left[0].PlayerId);
        var world = runtime.GetWorld(owner);
        var trace = EnableTrace(world);
        var actualCommit = Assert.Single(world.GetAllSystem.OfType<DuelCommitActionWaveSystem>());
        Assert.True(actualCommit.Enabled);
        // C 的稠密 Tag 表已由 Refresh 发布；运行态用真实系统的启停 API，不修改注册调试视图。
        actualCommit.Enabled = false;

        var error = await Assert.ThrowsAsync<InvalidOperationException>(() => runtime.ResolveSelectedDuelAsync(owner, left, right, seed).AsTask());
        Assert.Equal("斗法 Tag 未被消费：IDuelCommitActionWave。", error.Message);
        Assert.Contains(trace, entry => entry.Phase == "resolve:sideA:0");
        Assert.DoesNotContain(trace, entry => entry.At == 1 && entry.Phase is "IDuelNextDecision" or "ICombatOutcomePhase");
        AssertReleased(world, trace);
        Assert.Null(YuoFiber.Current);

        // 同一个分片仍可继续执行，证明异常未占住邮箱或所有权。
        actualCommit.Enabled = true;
        Assert.Equal(CombatOutcome.Draw, (await runtime.ResolveSelectedDuelAsync(owner, left, right, seed)).Outcome);
    }

    [Theory]
    [InlineData(typeof(EquipmentReactionSystem), "EquipmentReactionSystem")]
    [InlineData(typeof(JianjueDamageTakenSystem), "承伤结算 Tag 未被消费：JianjueDamageTakenSystem")]
    public async Task Remembrance_DisablingActualGearSubscriberRejectsTheSelectedDuel(Type subscriber, string expected)
    {
        var (left, right, seed) = DuelTagFixture.Build("remembrance-odd");
        var owner = left[0].PlayerId.Value;
        using var runtime = Start(left[0].PlayerId);
        var world = runtime.GetWorld(owner);
        var system = Assert.Single(world.GetAllSystem, system => system.GetType() == subscriber);
        system.Enabled = false;
        var error = await Assert.ThrowsAsync<InvalidOperationException>(
            () => runtime.ResolveSelectedDuelAsync(owner, left, right, seed).AsTask());
        Assert.Contains(expected, error.Message);

        system.Enabled = true;
        var script = await runtime.ResolveSelectedDuelAsync(owner, left, right, seed);
        Assert.Contains(script.Events, e => e.AttackerIsInitiator && e.AbilityId == CombatEquipmentRules.ChanghuPendantId);
        Assert.DoesNotContain(script.Events, e => !e.AttackerIsInitiator && e.AbilityId == CombatEquipmentRules.ChanghuPendantId);
        Assert.Contains(script.Events, e => e.AbilityId == CombatEquipmentRules.CantianJueyiBuffId);
        Assert.Equal(2, script.Events.Count(e => e.AbilityId == CombatEquipmentRules.StarfallCrownId && e.AtSeconds == 10));
    }

    [Fact]
    public async Task Remembrance_EleiConsumesOnTheOpposingAttackSideWhenOnlyThatSideIsEquipped()
    {
        // 保留 B52 金样夹具不动，只互换双方；佩戴者在非发起方时仍应走实际装备订阅者。
        var (equipped, unequipped, seed) = DuelTagFixture.Build("remembrance-even");
        var owner = unequipped[0].PlayerId;
        using var runtime = Start(owner);
        var script = await runtime.ResolveSelectedDuelAsync(owner.Value, unequipped, equipped, seed);
        var bolts = script.Events.Where(e => e.AbilityId == CombatEquipmentRules.ChanghuPendantId).ToArray();
        Assert.NotEmpty(bolts);
        Assert.All(bolts, bolt => Assert.False(bolt.AttackerIsInitiator));
    }

    private sealed class DuelFrameCounter : TimeInfo
    {
        internal int Count { get; private set; }
        public override void Update() => Count++;
    }

    private static EcsGameRuntime Start(PlayerId owner)
    {
        var runtime = new EcsGameRuntime(DuelTagFixture.Catalog);
        var player = PlayerAggregate.Create(owner, new AccountId(Guid.Parse("50000000-0000-4000-8000-000000000001")),
            "斗法承载", DateTimeOffset.UnixEpoch, DuelTagFixture.Catalog.Fingerprint);
        runtime.CreatePlayer(player);
        return runtime;
    }

    private static List<DuelTraceFrame> EnableTrace(YuoWorld world)
    {
        var entries = new List<DuelTraceFrame>();
        world.GetAllSystem.OfType<DuelBoundaryTraceSystem>().Single().Entries = entries;
        world.GetAllSystem.OfType<DuelActorTraceSystem>().Single().Entries = entries;
        return entries;
    }

    private static void AssertReleased(YuoWorld world, List<DuelTraceFrame> trace)
    {
        foreach (var id in trace.Select(entry => entry.EntityId).Distinct())
            Assert.Null(world.GetEntity(id));
        Assert.False(world.GetAllComponents().TryGetValue(typeof(DuelBattleComponent), out var battles) && battles.Count > 0);
        Assert.False(world.GetAllComponents().TryGetValue(typeof(DuelActorComponent), out var actors) && actors.Count > 0);
    }
}

internal sealed record DuelTraceFrame(string Phase, double At, double[] Hp, double[] Shield,
    double[] Mana, int[] PendingSkills, bool[] HasZhixue, CombatOutcome Outcome, long EntityId, YuoFiber? Fiber)
{
    internal static DuelTraceFrame Capture(DuelBattleComponent battle, string phase, long entityId)
    {
        var encounter = battle.Encounter;
        var units = encounter.SideA.Concat(encounter.SideB).ToArray();
        return new(phase, encounter.ElapsedSeconds, units.Select(unit => unit.Hitpoints).ToArray(),
            units.Select(unit => unit.Shield).ToArray(), units.Select(unit => unit.Manapoints).ToArray(),
            units.Select(unit => unit.PendingSkillIndex).ToArray(), units.Select(unit => unit.BuffStacks("buff.zhixue") > 0).ToArray(),
            encounter.Outcome, entityId, YuoFiber.Current);
    }
}

[SystemOrder(1000)]
internal sealed class DuelBoundaryTraceSystem : YuoSystem<DuelBattleComponent>, IDuelNextDecision, IDuelCommitActionWave,
    IDuelPlanSustained, IDuelCommitSustained, IDuelPlanInstant, IDuelCommitInstant, ICombatOutcomePhase, ICombatBuffTickPhase
{
    internal List<DuelTraceFrame>? Entries { get; set; }

    public override void Run(DuelBattleComponent battle)
        => Entries?.Add(DuelTraceFrame.Capture(battle, RunType.Name, battle.Entity.ID));
}

[SystemOrder(1000)]
internal sealed class DuelActorTraceSystem : YuoSystem<DuelActorComponent, CombatantComponent>, IDuelResolveAction, IOnHitTrigger
{
    internal List<DuelTraceFrame>? Entries { get; set; }

    public override void Run(DuelActorComponent actor, CombatantComponent combatant)
    {
        if (Entries is null) return;
        var phase = RunType == typeof(IDuelResolveAction) ? $"resolve:{combatant.State.Id}"
            : $"hit:{actor.Entity.GetComponent<CombatTriggerInboxComponent>()!.Trigger!.Context.Attacker.Id}";
        Entries.Add(DuelTraceFrame.Capture(actor.ResolveBattle(), phase, actor.Entity.ID));
    }
}

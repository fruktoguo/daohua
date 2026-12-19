using DaoHua.Ecs;
using DaoHua.Ecs.Combat;
using DaoHua.Ecs.Components;
using DaoHua.Ecs.Systems;
using Domain.Combat;
using Domain.Common;
using Domain.GameData;
using Domain.Player;
using Xunit;
using YuoCore.Ecs;

namespace Ecs.Tests;

[Collection("ECS telemetry")]
public sealed class CombatBuffTickTagTests
{
    private static readonly DateTimeOffset From = DateTimeOffset.FromUnixTimeSeconds(1_800_000_000);

    [Fact]
    public async Task LowestDungeonPartyRunsActualPeriodicConsumersInOrderAndExpiresAfterTheFinalTick()
    {
        const string dungeon = "dungeon.qingyun-secret-gorge";
        const string node = "node.cloud-peak";
        var catalog = GameDataCatalog.LoadEmbedded();
        using var runtime = new EcsGameRuntime(catalog, From);
        var leader = CombatantStats.Create(1_000, 10, 15, 30) with
        {
            HpRegen = 8, MpRegen = 5, MaxManapoints = 100,
            EquipmentPassives = EquipmentPassives.Xingyun,
            Traits = [CombatTraitRules.XueqihuadunTraitId, CombatTraitRules.YangjianshuTraitId]
        };
        var ally = CombatantStats.Create(1_000, 0, 15, 30) with { HpRegen = 4 };
        var spec = new ActionParticipationSpec("periodic-buff-party", dungeon, node, 22, 0, From.ToUnixTimeSeconds(),
            [CaptureMember(1, leader), CaptureMember(2, ally)])
        {
            ActionId = new(dungeon), DungeonId = dungeon, Difficulty = 0
        };
        var (prepared, _) = await runtime.CreateParticipationAsync(spec, []);
        var preparedState = prepared.Export();
        var openedAt = From.AddSeconds(preparedState.Expedition!.PhaseDurationSeconds);
        var (opened, _) = await runtime.AdvanceParticipationAsync(preparedState, [], openedAt, ending: false);
        var doc = opened.Export();
        var battle = doc.Expedition!;
        Assert.Equal(CombatExpeditionPhase.Combat, battle.Phase);
        Assert.Equal(0, battle.BattleElapsedSeconds);

        // 从真实入场产生的检查点恢复；十秒内只让周期机制执行，不依赖通关或怪物出手速度。
        var self = battle.PlayerState! with
        {
            Hitpoints = 200, Manapoints = 20, NextAttackAtSeconds = 20,
            Buffs =
            [
                new("buff.ganlu", 10, 3, "甘露", Effects: [new(BuffEffectChannel.HpRegenPerSecond, 1)]),
                new("buff.taunt", 10, 1, "嘲讽", Effects: [new(BuffEffectChannel.ThreatPerSecondMaxHpPoints, 10)]),
                new("formation.tianlei", 10, 1, "天雷阵"),
                new("formation.xuesha", 10, 1, "血煞阵"),
                new(CombatTraitRules.RanhunBuffId, 10, 3, "燃烧", Effects: [new(BuffEffectChannel.FireSpellDamagePerSecond, 1)], SourceUnitId: "enemy:0"),
                new("buff.shibukedang", 10, 20, "势不可挡", Effects: [new(BuffEffectChannel.DecayStacksPerSecond, 1)])
            ]
        };
        doc = doc with
        {
            Expedition = battle with
            {
                PlayerHitpoints = self.Hitpoints, PlayerManapoints = self.Manapoints, PlayerNextAttackAtSeconds = self.NextAttackAtSeconds,
                PlayerState = self,
                Allies = battle.Allies!.Select(a => a with { State = a.State with { NextAttackAtSeconds = 20 } }).ToArray(),
                Enemies = battle.Enemies!.Select(e => e with { State = e.State with { NextAttackAtSeconds = 20 } }).ToArray()
            }
        };
        var probe = Assert.Single(runtime.World.GetAllSystem.OfType<PeriodicBuffProbe>());
        probe.Frames = [];
        var burn = Assert.Single(runtime.World.GetAllSystem.OfType<CombatBurnTickSystem>());
        await runtime.Fiber.PostAsync(_ => burn.Enabled = false);
        var failed = await Assert.ThrowsAsync<InvalidOperationException>(() => runtime.AdvanceParticipationAsync(
            doc, [], openedAt.AddSeconds(1), ending: false).AsTask());
        Assert.Equal($"战斗相位 {nameof(ICombatBurnTickPhase)} 未被消费。", failed.Message);
        Assert.Empty(runtime.World.GetAllComponents<ParticipationSessionComponent>());
        await runtime.Fiber.PostAsync(_ => burn.Enabled = true);
        probe.Frames.Clear();

        var wake = Assert.Single(runtime.World.GetAllSystem.OfType<CombatBoundaryWakeSystem>());
        await runtime.Fiber.PostAsync(_ => wake.Enabled = false);
        var missingWake = await Assert.ThrowsAsync<InvalidOperationException>(() => runtime.AdvanceParticipationAsync(
            doc, [], openedAt.AddSeconds(1), ending: false).AsTask());
        Assert.Equal($"战斗相位 {nameof(ICombatBoundaryWakePhase)} 未被消费。", missingWake.Message);
        Assert.Empty(runtime.World.GetAllComponents<ParticipationSessionComponent>());
        await runtime.Fiber.PostAsync(_ => wake.Enabled = true);
        probe.Frames.Clear();

        var (resumed, _) = await runtime.AdvanceParticipationAsync(doc, [], openedAt.AddSeconds(10), ending: false);
        var atTen = probe.Frames.Where(f => f.At == 10 && f.Unit is null or "player" or "ally:1").ToArray();
        Assert.Equal(new (Type, string?)[]
        {
            (typeof(ICombatBuffThreatTickPhase), "player"), (typeof(ICombatBuffHealTickPhase), "player"),
            (typeof(ICombatBuffRecoveryPhase), "player"), (typeof(ICombatTianleiUpkeepPhase), "player"),
            (typeof(ICombatXueshaUpkeepPhase), "player"), (typeof(ICombatXueqihuadunTickPhase), "player"),
            (typeof(ICombatBurnTickPhase), "player"), (typeof(ICombatYangjianshuTickPhase), "player"),
            (typeof(ICombatBuffRecoveryPhase), "ally:1"), (typeof(ICombatBuffDecayPhase), "player"),
            (typeof(ICombatXingyunTickPhase), null), (typeof(ICombatBuffExpiryPhase), null)
        }, atTen.Select(f => (f.Tag, f.Unit)));
        Assert.Equal(3, atTen[1].Healed);
        Assert.Equal(10, atTen[9].DecayStacks);
        Assert.Equal(3, atTen[^2].GanluStacks);
        Assert.Equal(0, atTen[^1].GanluStacks);
        var end = resumed.Export().Expedition!;
        Assert.Equal(10, end.BattleElapsedSeconds);
        Assert.True(end.PlayerState!.StarfallTriggered);
        Assert.DoesNotContain(end.PlayerState.Buffs!, b => b.BuffId == "buff.ganlu");

        ActionParticipantSnapshot CaptureMember(int index, CombatantStats stats)
        {
            var player = PlayerAggregate.Create(new PlayerId(new Guid(index, 0, 0, new byte[8])), AccountId.New(),
                $"周期队员{index}", From, catalog.Fingerprint);
            player.World.NodeId = node;
            player.Progression.RealmLevel = 60;
            player.Progression.TiliValue = 240;
            player.Progression.TiliUpdatedAtUnixSeconds = From.ToUnixTimeSeconds();
            PlayerAttributeResolver.Apply(player, catalog);
            return player.CaptureActionParticipantSnapshot(catalog) with
            {
                Stats = stats, InitialHitpoints = stats.MaxHitpoints, InitialManapoints = stats.MaxManapoints, Skills = []
            };
        }
    }

    [Fact]
    public async Task SelectedDuelGanluUsesTheActualHealSystemAndRecordsTheOriginalTicks()
    {
        var embedded = DuelTagFixture.Catalog;
        // 只缩短定向样本的斗法窗口，不改该技能配置或出手时钟。
        var catalog = new GameDataCatalog("周期对照", "periodic-buff-duel", ActionCatalog.Default,
            duel: embedded.Duel with { MaxDuelSeconds = 12 });
        var stats = CombatantStats.Create(50_000, 150, 15, 20, accuracy: 1_000_000) with
        { SpellAttack = 100, MaxManapoints = 2_000 };
        var left = DuelTagFixture.Make(1, stats, [new SkillSlot(embedded.Abilities["ability.ganlu"], 1, [])]);
        var right = DuelTagFixture.Make(2, stats with { AttackIntervalSeconds = 0.625 });
        using var runtime = new EcsGameRuntime(catalog, From);
        var owner = runtime.CreatePlayer(PlayerAggregate.Create(left.PlayerId, AccountId.New(), "甘露对照", From, catalog.Fingerprint));
        var world = runtime.GetWorld(owner);
        var heal = Assert.Single(world.GetAllSystem.OfType<CombatBuffHealTickSystem>());
        await runtime.GetFiber(owner).PostAsync(_ => heal.Enabled = false);
        var failed = await Assert.ThrowsAsync<InvalidOperationException>(() =>
            runtime.ResolveSelectedDuelAsync(owner, [left], [right], 42).AsTask());
        Assert.Equal($"战斗相位 {nameof(ICombatBuffHealTickPhase)} 未被消费。", failed.Message);
        Assert.Empty(world.GetAllComponents<DuelBattleComponent>());
        await runtime.GetFiber(owner).PostAsync(_ => heal.Enabled = true);

        var result = await runtime.ResolveSelectedDuelAsync(owner, [left], [right], 42);
        Assert.Equal(12, result.DurationSeconds);
        Assert.Contains(result.Events, e => e.AbilityId == "ability.ganlu" && e.AtSeconds == 1.5);
        var ticks = result.InitiatorRecord!.Actions!
            .Where(a => a.Kind == DuelRecordActionKind.Periodic && a.Actor == 0 && a.AtSeconds <= 11.5)
            .SelectMany(a => a.Effects!.Where(e => e.Kind == DuelRecordEffectKind.Heal).Select(e => (a.AtSeconds, e.Value)));
        Assert.Equal(Enumerable.Range(2, 10).Select(second => ((double)second, 9d * 0.25)), ticks);
    }
}

/// <summary>只观察生产消费者执行后的状态，故意不写业务消费回执。</summary>
[SystemOrder(1000)]
internal sealed class PeriodicBuffProbe : YuoSystem<CombatEncounterComponent>,
    ICombatBuffThreatTickPhase, ICombatBuffHealTickPhase, ICombatBuffRecoveryPhase, ICombatTianleiUpkeepPhase,
    ICombatXueshaUpkeepPhase, ICombatXueqihuadunTickPhase, ICombatBurnTickPhase, ICombatYangjianshuTickPhase,
    ICombatBuffDecayPhase, ICombatXingyunTickPhase, ICombatBuffExpiryPhase
{
    internal List<Frame>? Frames;

    public override void Run(CombatEncounterComponent host)
    {
        if (Frames is not { } frames) return;
        var work = host.PhaseContext!;
        frames.Add(new(RunType, work.EffectAt, work.BuffTick.Unit?.Id, work.BuffTick.Healed,
            host.State.Player.BuffStacks("buff.ganlu"), host.State.Player.BuffStacks("buff.shibukedang")));
    }

    internal sealed record Frame(Type Tag, double At, string? Unit, double Healed, double GanluStacks, double DecayStacks);
}

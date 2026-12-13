using Domain.Combat;
using Domain.Common;
using Domain.GameData;
using Domain.Player;
using Domain.Simulation;
using Xunit;

namespace Domain.Tests;

/// <summary>
/// 第 42 轮领域层回归单测（<c>GA-FIX-20261213-18</c>、<c>GA-FIX-20261213-19</c>）：
/// 1. 组队开场采集队员快照时，对单人战斗倒地（<c>Hitpoints &lt;= 0</c>）的队员执行 <c>1 HP</c> 脱战复苏保底（覆盖 <see cref="PlayerAggregate.CaptureActionParticipantSnapshot"/> 与 <see cref="ActionParticipantSnapshot.FromState"/>）；
/// 2. 多行动循环队列单轮完成（<c>FinishRound</c> → <see cref="PlayerActionRoundDisposition.Recycled"/>）轮转队首倒地远征时，同步复苏远征快照气血并清空复活计时器与跨战状态。
/// </summary>
public sealed class Round42DomainFixesTests
{
    private static readonly DateTimeOffset Baseline = new(2026, 12, 13, 0, 0, 0, TimeSpan.Zero);

    /// <summary>
    /// <c>GA-FIX-20261213-18</c>：单人倒地复活读秒中的 <c>0 HP</c> 队员在开启组队讨伐/秘境时，
    /// 聚合内存采集与持久化状态文档采集两条路径均须将 <c>InitialHitpoints</c> 抬至 <c>1 HP</c> 保底，而正常正血量队员保持原值。
    /// </summary>
    [Fact]
    public void CaptureActionParticipantSnapshot_AndFromState_EnforceOneHpFloorForZeroHpDownedMembers()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "濒死入队修士", Baseline, catalog.Fingerprint);
        player.SkipTutorial();
        PlayerAttributeResolver.Apply(player, catalog);
        player.Resources.Manapoints = player.Resources.MaxManapoints;

        // 0 HP 倒地态：两条快照入口均保底 1 HP
        player.Resources.Hitpoints = 0d;
        var liveSnap = player.CaptureActionParticipantSnapshot(catalog);
        var stateSnap = ActionParticipantSnapshot.FromState(player.ExportState(), catalog);
        Assert.Equal(1d, liveSnap.InitialHitpoints, 9);
        Assert.Equal(1d, stateSnap.InitialHitpoints, 9);

        // 正血量态：精确保留当前血量不误改
        var healthyHp = Math.Min(37d, player.Resources.MaxHitpoints);
        player.Resources.Hitpoints = healthyHp;
        Assert.Equal(healthyHp, player.CaptureActionParticipantSnapshot(catalog).InitialHitpoints, 9);
        Assert.Equal(healthyHp, ActionParticipantSnapshot.FromState(player.ExportState(), catalog).InitialHitpoints, 9);
    }

    /// <summary>
    /// <c>GA-FIX-20261213-19</c>：多行动开启全局循环（<c>LoopEnabled = true</c>）时，若队首 <c>0 HP</c> 倒地远征触发 <c>FinishRound</c> 进入 <c>Recycled</c> 轮转至队尾，
    /// 必须同步复苏挂起远征快照气血至 <c>1 HP</c>、清空全部复活截止点并清除跨战 Buff 携带态。
    /// </summary>
    [Fact]
    public void FinishRound_RecycledMultiAction_RevivesDownedExpeditionSnapshotAndClearsCarry()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var combatDef = catalog.Actions.All.First(a => a.Kind == ActionKind.Combat && a.ExecutionKind == ActionExecutionKind.CombatEncounter);
        var cultDef = catalog.Actions.All.First(a => a.Kind == ActionKind.Cultivation && (a.Level ?? 1) <= 1);
        var nodeId = combatDef.AllowedNodeIds?.FirstOrDefault()
            ?? catalog.WorldGraph.Nodes.First(n => n.EncounterIds.Count > 0).Id;
        var encId = catalog.WorldGraph.Nodes.First(n => n.Id == nodeId).EncounterIds[0];

        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "循环轮转修士", Baseline, catalog.Fingerprint);
        player.World.NodeId = nodeId;
        player.SkipTutorial();
        player.SetLoopEnabled(true);
        PlayerAttributeResolver.Apply(player, catalog);

        var hunt = player.Enqueue(new ActionIntent(combatDef.Id, 1), Baseline, catalog.Actions);
        var second = player.Enqueue(new ActionIntent(cultDef.Id, 1), Baseline, catalog.Actions);
        hunt.Status = ActionQueueStatus.Running;
        hunt.RemainingRepeats = 0;
        hunt.Expedition = new CombatExpeditionState(
            encId,
            CombatExpeditionPhase.Combat,
            0d,
            0d,
            77L,
            8d,
            PlayerHitpoints: 0d,
            PlayerManapoints: 25d,
            PlayerNextAttackAtSeconds: 10d,
            PlayerAttackCount: 2d,
            PlayerThreat: 0d,
            Outcome: CombatOutcome.Running,
            WaveNumber: 1,
            Enemies: [new ExpeditionEnemyState("enemy.0", new CombatantSnapshot(60d, 0d, 9d, 1d, 0d))])
        {
            PlayerRespawnAtSeconds = 16d,
            PlayerState = new CombatantSnapshot(
                Hitpoints: 0d,
                Manapoints: 25d,
                NextAttackAtSeconds: 10d,
                AttackCount: 2d,
                Threat: 0d,
                Buffs: [new CombatBuffState("buff.wave-carry", 40d, 1d, "残余战意")],
                RespawnAtSeconds: 16d,
                RespawnDeadlineSeconds: 24d,
                RespawnWaitingUntilSeconds: 16d)
        };
        Assert.True(hunt.Expedition.IsValid);
        player.Resources.Hitpoints = 0d;
        player.Combat.Buffs = new PlayerCombatBuffState([new CombatBuffCarry("buff.cross-combat", 20d, 1d, "跨战残留")]);

        var actions = new List<QueuedAction> { hunt, second };
        var ctx = new PlayerActionQueueMutationContext();
        var result = PlayerActionQueueRules.DispatchInline(
            ctx,
            player,
            actions,
            new PlayerActionQueueMutation(PlayerActionQueueMutationKind.FinishRound, hunt.Id, Loopable: true),
            maxBattleReports: 20);

        Assert.True(result.Changed);
        Assert.Equal(PlayerActionRoundDisposition.Recycled, result.RoundDisposition);
        Assert.Equal(1d, player.Resources.Hitpoints, 9);
        Assert.True(player.Combat.Buffs.IsEmpty);

        Assert.Equal(second.Id, actions[0].Id);
        Assert.Equal(ActionQueueStatus.Running, actions[0].Status);
        var recycled = actions[1];
        Assert.Equal(hunt.Id, recycled.Id);
        Assert.Equal(ActionQueueStatus.Pending, recycled.Status);
        Assert.NotNull(recycled.Expedition);
        Assert.Equal(1d, recycled.Expedition!.PlayerHitpoints, 9);
        Assert.Null(recycled.Expedition.PlayerRespawnAtSeconds);
        Assert.NotNull(recycled.Expedition.PlayerState);
        Assert.Equal(1d, recycled.Expedition.PlayerState!.Hitpoints, 9);
        Assert.Null(recycled.Expedition.PlayerState.RespawnAtSeconds);
        Assert.Null(recycled.Expedition.PlayerState.RespawnDeadlineSeconds);
        Assert.Null(recycled.Expedition.PlayerState.RespawnWaitingUntilSeconds);
        Assert.Empty(recycled.Expedition.PlayerState.Buffs!);
        Assert.True(recycled.Expedition.IsValid);
    }
}

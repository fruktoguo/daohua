using Domain.Combat;
using Domain.Common;
using Domain.GameData;
using Domain.Player;
using Xunit;

namespace Domain.Tests;

/// <summary>
/// 第 41 轮领域层回归单测（<c>GA-FIX-20261213-01</c>、<c>GA-FIX-20261213-02</c>）：
/// 1. 队首战斗行动 <see cref="PlayerAggregate.SetActionAnchor"/> 剥离双极转换时同步清洗 <c>Player.Combat.Buffs</c> 并标脏 <see cref="PlayerSectionKind.Combat"/>；
/// 2. <see cref="PlayerAggregate.EnqueuePriority"/> 与 <see cref="PlayerAggregate.MoveAction"/>（下移队首或上移次位）将 0 HP 倒地远征压入非队首挂起时，
///    同步复苏远征快照气血至至少 1 点、清空原地复活计时器并清理跨行动残留的 <c>Player.Combat.Buffs</c>。
/// </summary>
public sealed class Round41DomainFixesTests
{
    private static readonly DateTimeOffset Baseline = new(2026, 12, 13, 0, 0, 0, TimeSpan.Zero);

    /// <summary>
    /// <c>GA-FIX-20261213-01</c>：队首远征修改开始地点锚点时，除剥离 <c>Expedition.PlayerState</c> 与 <c>SoloConversionCarry</c> 内的双极状态外，
    /// 必须同步剥离聚合级 <c>Player.Combat.Buffs</c> 中的双极携带态（保留普通跨波状态）并标脏 <see cref="PlayerSectionKind.Combat"/>。
    /// </summary>
    [Fact]
    public void SetActionAnchor_OnHeadExpedition_StripsConversionFromExpeditionAndPlayerCombatBuffs()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var combatDef = catalog.Actions.All.First(a => a.Kind == ActionKind.Combat && a.ExecutionKind == ActionExecutionKind.CombatEncounter);
        var nodes = catalog.WorldGraph.Nodes.Where(n => n.EncounterIds.Count > 0).Take(2).ToArray();
        var nodeA = nodes[0].Id;
        var nodeB = nodes[1].Id;
        var encId = nodes[0].EncounterIds[0];

        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "双极锚点修士", Baseline, catalog.Fingerprint);
        player.World.NodeId = nodeA;
        player.SkipTutorial();
        PlayerAttributeResolver.Apply(player, catalog);
        player.Resources.Hitpoints = player.Resources.MaxHitpoints;
        player.Resources.Manapoints = player.Resources.MaxManapoints;

        var head = player.Enqueue(new ActionIntent(combatDef.Id, -1, AnchorNodeId: nodeA), Baseline, catalog.Actions);
        var playerSnap = new CombatantSnapshot(
            player.Resources.Hitpoints,
            player.Resources.Manapoints,
            1.5d,
            1d,
            0d,
            Buffs:
            [
                new CombatBuffState("buff.shuangji-yin", 40d, 120d, "双极·阴"),
                new CombatBuffState("buff.shuangji-yin-suppression", 40d, 1d, "双极·物攻压制"),
                new CombatBuffState("buff.keep-wave", 25d, 2d, "战意")
            ]);
        var enemySnap = new CombatantSnapshot(100d, 0d, 2.0d, 0d, 0d);
        head.Expedition = new CombatExpeditionState(
            encId,
            CombatExpeditionPhase.Combat,
            0d,
            0d,
            42L,
            5d,
            player.Resources.Hitpoints,
            player.Resources.Manapoints,
            1.5d,
            1d,
            0d,
            CombatOutcome.Running,
            1,
            [new ExpeditionEnemyState("enemy.0", enemySnap)])
        {
            PlayerState = playerSnap
        };
        player.Combat.Buffs = new PlayerCombatBuffState(
        [
            new CombatBuffCarry("buff.shuangji-yin", 35d, 120d, "双极·阴"),
            new CombatBuffCarry("buff.shuangji-yin-suppression", 35d, 1d, "双极·物攻压制"),
            new CombatBuffCarry("buff.normal-carry", 20d, 3d, "护体")
        ]);
        player.ConsumeDirtySections();

        Assert.True(player.SetActionAnchor(head.Id, nodeB));

        Assert.Contains(PlayerSectionKind.Combat, player.DirtySections);
        var carriedIds = player.Combat.Buffs.Buffs.Select(b => b.BuffId).ToArray();
        Assert.Equal(["buff.normal-carry"], carriedIds);
        var expBuffIds = head.Expedition!.PlayerState!.Buffs!.Select(b => b.BuffId).ToArray();
        Assert.Equal(["buff.keep-wave"], expBuffIds);
        Assert.Null(head.Expedition.SoloConversionCarry);
        Assert.True(head.Expedition.IsValid);
    }

    /// <summary>
    /// <c>GA-FIX-20261213-02</c>：当队首单人远征正处 0 HP 原地复活倒地窗口且携带跨波 <c>Player.Combat.Buffs</c> 时，
    /// 无论通过 <see cref="PlayerAggregate.EnqueuePriority"/> 插队，还是通过 <see cref="PlayerAggregate.MoveAction"/>（队首下移 / 次位上移）将其压入次位，
    /// 均必须把挂起远征快照气血复苏至 <c>&gt;= 1</c>、清空复活截止点并清空跨行动 <c>Player.Combat.Buffs</c>。
    /// </summary>
    [Theory]
    [InlineData("priority")]
    [InlineData("move-down")]
    [InlineData("move-up")]
    public void DemotingDownedHeadExpedition_RevivesExpeditionSnapshotAndClearsCrossActionCombatBuffs(string mode)
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var combatDef = catalog.Actions.All.First(a => a.Kind == ActionKind.Combat && a.ExecutionKind == ActionExecutionKind.CombatEncounter);
        var otherDef = catalog.Actions.All.First(a => a.Kind == ActionKind.Cultivation && (a.Level ?? 1) <= 1);
        var nodeId = combatDef.AllowedNodeIds?.FirstOrDefault()
            ?? catalog.WorldGraph.Nodes.First(n => n.EncounterIds.Count > 0).Id;
        var encId = catalog.WorldGraph.Nodes.First(n => n.Id == nodeId).EncounterIds[0];

        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "倒地换位修士", Baseline, catalog.Fingerprint);
        player.World.NodeId = nodeId;
        player.SkipTutorial();
        PlayerAttributeResolver.Apply(player, catalog);

        var head = player.Enqueue(new ActionIntent(combatDef.Id, -1), Baseline, catalog.Actions);
        head.Status = ActionQueueStatus.Running;
        var downedSnap = new CombatantSnapshot(
            Hitpoints: 0d,
            Manapoints: 30d,
            NextAttackAtSeconds: 10d,
            AttackCount: 3d,
            Threat: 0d,
            Buffs: [new CombatBuffState("buff.in-wave-preserve", 50d, 1d, "波内状态")],
            RespawnAtSeconds: 18d,
            RespawnDeadlineSeconds: 25d,
            RespawnWaitingUntilSeconds: 18d);
        var enemySnap = new CombatantSnapshot(80d, 0d, 8d, 2d, 0d);
        head.Expedition = new CombatExpeditionState(
            encId,
            CombatExpeditionPhase.Combat,
            0d,
            0d,
            99L,
            6d,
            PlayerHitpoints: 0d,
            PlayerManapoints: 30d,
            PlayerNextAttackAtSeconds: 10d,
            PlayerAttackCount: 3d,
            PlayerThreat: 0d,
            Outcome: CombatOutcome.Running,
            WaveNumber: 2,
            Enemies: [new ExpeditionEnemyState("enemy.0", enemySnap)])
        {
            PlayerRespawnAtSeconds = 18d,
            PlayerState = downedSnap
        };
        Assert.True(head.Expedition.IsValid);

        player.Resources.Hitpoints = 0d;
        player.Combat.Buffs = new PlayerCombatBuffState([new CombatBuffCarry("buff.cross-wave-leak", 25d, 2d, "跨波残留")]);

        QueuedAction second = null!;
        if (mode != "priority")
        {
            second = player.Enqueue(new ActionIntent(otherDef.Id, 1), Baseline, catalog.Actions);
        }
        player.ConsumeDirtySections();

        if (mode == "priority")
        {
            player.EnqueuePriority(new ActionIntent(otherDef.Id, 1), Baseline, catalog.Actions);
        }
        else if (mode == "move-down")
        {
            Assert.True(player.MoveAction(head.Id, 1));
        }
        else
        {
            Assert.True(player.MoveAction(second.Id, -1));
        }

        // 玩家气血与挂起远征快照均已复苏至 1 HP，复活截止点清空，且挂起远征仍满足持久化不变量。
        Assert.Equal(1d, player.Resources.Hitpoints, 9);
        var demoted = player.Actions[1];
        Assert.Equal(head.Id, demoted.Id);
        Assert.Equal(ActionQueueStatus.Pending, demoted.Status);
        Assert.NotNull(demoted.Expedition);
        Assert.Equal(1d, demoted.Expedition!.PlayerHitpoints, 9);
        Assert.Null(demoted.Expedition.PlayerRespawnAtSeconds);
        Assert.NotNull(demoted.Expedition.PlayerState);
        Assert.Equal(1d, demoted.Expedition.PlayerState!.Hitpoints, 9);
        Assert.Null(demoted.Expedition.PlayerState.RespawnAtSeconds);
        Assert.Null(demoted.Expedition.PlayerState.RespawnDeadlineSeconds);
        Assert.Null(demoted.Expedition.PlayerState.RespawnWaitingUntilSeconds);
        // 挂起波次自身的波内 Buff 保存在 Expedition.PlayerState.Buffs 中不丢失，而共享聚合级 Combat.Buffs 已清空防串染。
        Assert.Single(demoted.Expedition.PlayerState.Buffs!, b => b.BuffId == "buff.in-wave-preserve");
        Assert.True(demoted.Expedition.IsValid);
        Assert.True(player.Combat.Buffs.IsEmpty);
        Assert.Contains(PlayerSectionKind.Combat, player.DirtySections);
    }
}

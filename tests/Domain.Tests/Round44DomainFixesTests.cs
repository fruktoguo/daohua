using Domain.Combat;
using Domain.Common;
using Domain.GameData;
using Domain.Player;
using Xunit;

namespace Domain.Tests;

/// <summary>
/// 第 44 轮领域层回归单测（<c>GA-FIX-20261213-48</c>、<c>GA-FIX-20261213-49</c>）：
/// 1. 单人行动队列 <see cref="PlayerAggregate.EnqueuePriority"/>、<see cref="PlayerAggregate.MoveAction"/> 与 <see cref="PlayerAggregate.SetActionAnchor"/> 切换队首或改锚点时清空单行动跨波状态（<c>buff.shengjizhanfang</c> 与 <c>双极</c>）；
/// 2. <see cref="PlayerAggregate.CaptureActionParticipantSnapshot"/>、<see cref="ActionParticipantSnapshot.FromState"/> 与 <see cref="PlayerAggregate.ApplyActionParticipationSettlement"/> 严格剥离 <c>buff.shengjizhanfang</c>，防止跨单人/组队走私或散场信箱残留。
/// </summary>
public sealed class Round44DomainFixesTests
{
    private static readonly DateTimeOffset Baseline = new(2026, 12, 13, 10, 0, 0, TimeSpan.Zero);

    /// <summary>
    /// <c>GA-FIX-20261213-49</c>：当队首单人讨伐远征持有波间 <c>SoloConversionCarry</c> 或波中 <c>PlayerState.Buffs</c> 中的 <c>buff.shengjizhanfang</c>（及 <c>双极</c>）时，
    /// 执行 <c>EnqueuePriority</c> 插队、<c>MoveAction</c> 换队首或 <c>SetActionAnchor</c> 修改挂机地点锚点，均必须清空单行动专属跨波蓄能层数。
    /// </summary>
    [Fact]
    public void QueueMutations_EnqueuePriorityMoveAndSetAnchor_ClearShengjiZhanfangAndShuangjiCarry()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var nodes = catalog.WorldGraph.Nodes.Take(2).ToArray();
        var nodeA = nodes[0].Id;
        var nodeB = nodes[1].Id;
        var combatActionDef = catalog.Actions.All.First(a => a.ExecutionKind == ActionExecutionKind.CombatEncounter);
        var cultActionDef = catalog.Actions.All.First(a => a.Kind == ActionKind.Cultivation && (a.Level ?? 1) <= 1);
        var encounterId = combatActionDef.CombatEncounterId ?? catalog.CombatEncounters.Keys.First();

        var shengjiCarry = new CombatBuffCarry(
            CombatTraitRules.ShengjiZhanfangBuffId,
            CombatTraitRules.BattleLifetimeSeconds,
            880,
            "生机绽放");
        var shuangjiCarry = new CombatBuffCarry(
            "buff.shuangji-yin",
            45,
            120,
            "双极·阴");
        var normalSkillCarry = new CombatBuffCarry(
            "buff.test-iron-skin",
            12,
            1,
            "护体灵光");

        // 1) EnqueuePriority 插队：原队首波中 PlayerState.Buffs 与 SoloConversionCarry 中的生机绽放被清空，挂起波次普通 Buff 保留
        {
            var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "插队清层修士", Baseline, catalog.Fingerprint);
            player.SkipTutorial();
            var head = player.Enqueue(new ActionIntent(combatActionDef.Id, -1, nodeA), Baseline, catalog.Actions);
            head.Expedition = BuildMidWaveExpedition(encounterId, nodeA,
            [
                new CombatBuffState(CombatTraitRules.ShengjiZhanfangBuffId, CombatTraitRules.BattleLifetimeSeconds, 880, "生机绽放"),
                new CombatBuffState("buff.test-iron-skin", 12, 1, "护体灵光"),
            ]);

            player.EnqueuePriority(new ActionIntent(cultActionDef.Id, 1), Baseline.AddSeconds(1), catalog.Actions);

            Assert.Equal(2, player.Actions.Count);
            var demoted = player.Actions[1];
            Assert.Equal(head.Id, demoted.Id);
            Assert.Null(demoted.Expedition!.SoloConversionCarry);
            Assert.DoesNotContain(demoted.Expedition!.PlayerState!.Buffs!, b => b.BuffId == CombatTraitRules.ShengjiZhanfangBuffId);
            Assert.Contains(demoted.Expedition!.PlayerState!.Buffs!, b => b.BuffId == "buff.test-iron-skin");
        }

        // 2) MoveAction 下移队首：波间 SoloConversionCarry 中的生机绽放立即清空（若仅含生机绽放则归为 null）
        {
            var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "换位清层修士", Baseline, catalog.Fingerprint);
            player.SkipTutorial();
            var head = player.Enqueue(new ActionIntent(combatActionDef.Id, -1, nodeA), Baseline, catalog.Actions);
            player.Enqueue(new ActionIntent(cultActionDef.Id, 1), Baseline, catalog.Actions);
            head.Expedition = BuildSearchExpedition(encounterId, nodeA, new PlayerCombatBuffState([shengjiCarry]));

            var moved = player.MoveAction(head.Id, direction: 1);
            Assert.True(moved);
            Assert.Equal(head.Id, player.Actions[1].Id);
            Assert.Null(player.Actions[1].Expedition!.SoloConversionCarry);
        }

        // 3) SetActionAnchor 变更讨伐锚点：同时剥离生机绽放与双极，保留普通非专属 Buff
        {
            var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "改锚清层修士", Baseline, catalog.Fingerprint);
            player.SkipTutorial();
            var head = player.Enqueue(new ActionIntent(combatActionDef.Id, -1, nodeA), Baseline, catalog.Actions);
            head.Expedition = BuildMidWaveExpedition(encounterId, nodeA,
            [
                new CombatBuffState(CombatTraitRules.ShengjiZhanfangBuffId, CombatTraitRules.BattleLifetimeSeconds, 600, "生机绽放"),
                new CombatBuffState("buff.shuangji-yin", 45, 120, "双极·阴"),
                new CombatBuffState("buff.test-iron-skin", 15, 1, "护体灵光"),
            ]);
            player.Combat.Buffs = new PlayerCombatBuffState([shengjiCarry, shuangjiCarry, normalSkillCarry]);

            var changed = player.SetActionAnchor(head.Id, nodeB);
            Assert.True(changed);
            Assert.Null(head.Expedition!.SoloConversionCarry);
            Assert.DoesNotContain(head.Expedition!.PlayerState!.Buffs!, b => b.BuffId == CombatTraitRules.ShengjiZhanfangBuffId);
            Assert.DoesNotContain(head.Expedition!.PlayerState!.Buffs!, b => b.BuffId == "buff.shuangji-yin");
            Assert.Contains(head.Expedition!.PlayerState!.Buffs!, b => b.BuffId == "buff.test-iron-skin");
            Assert.DoesNotContain(player.Combat.Buffs.Buffs, b => b.BuffId == CombatTraitRules.ShengjiZhanfangBuffId);
            Assert.DoesNotContain(player.Combat.Buffs.Buffs, b => b.BuffId == "buff.shuangji-yin");
            Assert.Contains(player.Combat.Buffs.Buffs, b => b.BuffId == "buff.test-iron-skin");
        }
    }

    /// <summary>
    /// <c>GA-FIX-20261213-48</c>：组队开场快照采集（在线 <see cref="PlayerAggregate.CaptureActionParticipantSnapshot"/> 与离线 <see cref="ActionParticipantSnapshot.FromState"/>）
    /// 及组队成员结算回写 <see cref="PlayerAggregate.ApplyActionParticipationSettlement"/> 均剥离 <c>buff.shengjizhanfang</c>，同时保留普通跨波战内 Buff。
    /// </summary>
    [Fact]
    public void ParticipationSnapshotAndSettlement_StripShengjiZhanfang_WhilePreservingRegularBuffs()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var nodeId = catalog.WorldGraph.Nodes.First().Id;
        var combatActionDef = catalog.Actions.All.First(a => a.ExecutionKind == ActionExecutionKind.CombatEncounter);
        var encounterId = combatActionDef.CombatEncounterId ?? catalog.CombatEncounters.Keys.First();

        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "组队隔离修士", Baseline, catalog.Fingerprint);
        player.SkipTutorial();
        PlayerAttributeResolver.Apply(player, catalog);

        var shengjiCarry = new CombatBuffCarry(
            CombatTraitRules.ShengjiZhanfangBuffId,
            CombatTraitRules.BattleLifetimeSeconds,
            1500,
            "生机绽放");
        var regularCarry = new CombatBuffCarry(
            "buff.party-shield-aura",
            20,
            1,
            "护法灵光");
        player.Combat.Buffs = new PlayerCombatBuffState([shengjiCarry, regularCarry]);

        var onlineSnap = player.CaptureActionParticipantSnapshot(catalog, Baseline.ToUnixTimeSeconds());
        Assert.DoesNotContain(onlineSnap.CombatBuffs!.Buffs, b => b.BuffId == CombatTraitRules.ShengjiZhanfangBuffId);
        Assert.Contains(onlineSnap.CombatBuffs!.Buffs, b => b.BuffId == "buff.party-shield-aura");

        var offlineSnap = ActionParticipantSnapshot.FromState(player.ExportState(), catalog, Baseline.ToUnixTimeSeconds());
        Assert.DoesNotContain(offlineSnap.CombatBuffs!.Buffs, b => b.BuffId == CombatTraitRules.ShengjiZhanfangBuffId);
        Assert.Contains(offlineSnap.CombatBuffs!.Buffs, b => b.BuffId == "buff.party-shield-aura");

        // 启动参与会话并应用一笔含有生机绽放的波次信箱结算（模拟组队非自然散场前落库的中间波次快照）
        var spec = new ActionParticipationSpec(
            "session-round44-strip",
            encounterId,
            nodeId,
            Seed: 44_001L,
            SearchSpeedPoints: 0,
            StartedAtUnixSeconds: Baseline.ToUnixTimeSeconds(),
            Members: [onlineSnap])
        {
            ActionId = combatActionDef.Id,
        };
        var started = player.StartActionParticipation(spec, Baseline, catalog.Actions);
        Assert.NotNull(started);

        var searchExp = BuildSearchExpedition(encounterId, nodeId, soloCarry: null) with
        {
            IsPinned = true,
        };
        var settlement = new ActionParticipationMemberSettlement(
            SessionId: spec.SessionId,
            Sequence: 1,
            PlayerId: player.PlayerId,
            From: Baseline,
            To: Baseline.AddSeconds(10),
            Hitpoints: player.Resources.MaxHitpoints,
            Manapoints: player.Resources.MaxManapoints,
            RegenCarrySeconds: 0,
            Skills: PlayerCombatSkillState.Empty,
            Buffs: new PlayerCombatBuffState([shengjiCarry, regularCarry]),
            Expedition: searchExp,
            ProgressSeconds: 0,
            CompletedRepeats: 1,
            Stats: [],
            AssetDeltas: [],
            Events: [],
            CombatStats: []);

        player.ApplyActionParticipationSettlement(settlement, catalog);

        Assert.DoesNotContain(player.Combat.Buffs.Buffs, b => b.BuffId == CombatTraitRules.ShengjiZhanfangBuffId);
        Assert.Contains(player.Combat.Buffs.Buffs, b => b.BuffId == "buff.party-shield-aura");
    }

    private static CombatExpeditionState BuildSearchExpedition(
        string encounterId,
        string originNodeId,
        PlayerCombatBuffState? soloCarry) =>
        new(
            EncounterId: encounterId,
            Phase: CombatExpeditionPhase.Search,
            PhaseElapsedSeconds: 1,
            PhaseDurationSeconds: 5,
            Seed: 12345L,
            BattleElapsedSeconds: 3,
            PlayerHitpoints: 100,
            PlayerManapoints: 50,
            PlayerNextAttackAtSeconds: 0,
            PlayerAttackCount: 0,
            PlayerThreat: 0,
            Outcome: CombatOutcome.Running,
            WaveNumber: 2,
            Enemies: null)
        {
            OriginNodeId = originNodeId,
            SoloConversionCarry = soloCarry,
        };

    private static CombatExpeditionState BuildMidWaveExpedition(
        string encounterId,
        string originNodeId,
        IReadOnlyList<CombatBuffState> activeBuffs) =>
        new(
            EncounterId: encounterId,
            Phase: CombatExpeditionPhase.Combat,
            PhaseElapsedSeconds: 0,
            PhaseDurationSeconds: 0,
            Seed: 67890L,
            BattleElapsedSeconds: 2.5,
            PlayerHitpoints: 100,
            PlayerManapoints: 50,
            PlayerNextAttackAtSeconds: 4.0,
            PlayerAttackCount: 1,
            PlayerThreat: 10,
            Outcome: CombatOutcome.Running,
            WaveNumber: 1,
            Enemies:
            [
                new ExpeditionEnemyState(
                    "enemy.stub",
                    new CombatantSnapshot(80, 0, 3.0, 1, 0),
                    null,
                    0)
            ])
        {
            OriginNodeId = originNodeId,
            PlayerState = new CombatantSnapshot(100, 50, 4.0, 1, 10)
            {
                Buffs = activeBuffs,
            },
        };
}

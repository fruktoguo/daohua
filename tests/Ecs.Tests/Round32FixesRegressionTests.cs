using System.Text.Json;
using DaoHua.Ecs;
using DaoHua.Ecs.Combat;
using DaoHua.Ecs.Systems;
using Domain.Combat;
using Domain.Common;
using Domain.Economy;
using Domain.GameData;
using Domain.Player;
using Xunit;

namespace Ecs.Tests;

/// <summary>
/// 第 32 轮战斗与组队核心修复回归单测：
/// 1. 自然边界排招前即时 FoldFacts 使同拍触发器条件翻转当拍生效；
/// 2. SyncDerivedStacks 在直接治疗、吸血、血煞反击、面板刷新与战内复活时同步归零已损气血派生层数；
/// 3. 组队 TargetAllyAlive 同刻复活不动点收敛消除成员槽位顺序依赖；
/// 4. 组队离开 Respawning 重置消耗品冷却、FinishCore 清空跨波 Combat.Buffs 及配装跳过项富文本实体引用格式化。
/// </summary>
[Collection("ECS telemetry")]
public sealed class Round32FixesRegressionTests
{
    private static readonly DateTimeOffset Baseline = new(2026, 12, 10, 0, 0, 0, TimeSpan.Zero);

    [Fact]
    public async Task FoldFacts_BeforeDecideNextAction_FlipsTargetHpTriggerInSameBoundary()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        const string abilityId = "ability.heavy-slash";

        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "同拍翻转剑修", Baseline, catalog.Fingerprint);
        player.World.NodeId = "node.shuyu-brook";
        player.Progression.RealmLevel = 20;
        player.Loadout.LearnedAbilities.Add(new AbilityId(abilityId));
        player.Loadout.AbilitySlots.Clear();
        player.Loadout.AbilitySlots.Add(new PlayerAbilitySlot(null, 1));
        player.Loadout.AbilitySlots.Add(new PlayerAbilitySlot(abilityId, 1));
        player.Loadout.AbilityTriggers[abilityId] =
        [
            JsonSerializer.SerializeToElement(new
            {
                dependency = "enemy-lowest-hp",
                condition = "current-hp-percentage",
                comparator = "less-than",
                value = 95
            })
        ];
        PlayerAttributeResolver.Apply(player, catalog);

        // 首刀普攻在 t=1.0s 削减一名敌方气血至 <95% 且不击杀，必须在同一自然边界立即唤醒 <95% 技能排入下一拍。
        var snapshot = player.CaptureActionParticipantSnapshot(catalog);
        var frozen = snapshot with
        {
            Stats = CombatantStats.Create(100_000, 60, 0, 1.0) with
            {
                ResistanceBase = snapshot.Stats.ResistanceBase,
                MaxManapoints = 2_000,
                Accuracy = 10_000,
                Critical = 0,
                BreakPower = 0
            },
            InitialHitpoints = 100_000,
            InitialManapoints = 2_000
        };
        var spec = new ActionParticipationSpec(
            "session.r32-foldfacts",
            "encounter.qi-beast",
            player.World.NodeId,
            Seed: 42,
            SearchSpeedPoints: 0,
            StartedAtUnixSeconds: Baseline.ToUnixTimeSeconds(),
            Members: [frozen])
        {
            ActionId = new ActionId("combat.hunt-qi-beast")
        };

        using var runtime = new EcsGameRuntime(catalog, Baseline);
        var (session, _) = await runtime.CreateParticipationAsync(spec, []);
        var searchSeconds = catalog.CombatEncounters[spec.EncounterId].SearchSeconds;
        var enteredAt = Baseline.AddSeconds(searchSeconds + 0.05);
        await runtime.AdvanceParticipationAsync(session, enteredAt, ending: false);
        var atEntry = session.Export().Expedition!;
        Assert.Equal(CombatExpeditionPhase.Combat, atEntry.Phase);
        Assert.Equal(-1, atEntry.PlayerState!.PendingSkillIndex);

        // 推进越过 1.0s 首次普攻自然边界：若排招前未 FoldFacts，此处 PendingSkillIndex 仍为 -1。
        var afterFirstHit = enteredAt.AddSeconds(1.0);
        await runtime.AdvanceParticipationAsync(session, afterFirstHit, ending: false);
        var afterHitExp = session.Export().Expedition!;
        Assert.Equal(CombatExpeditionPhase.Combat, afterHitExp.Phase);
        Assert.Contains(afterHitExp.Enemies!, e => e.State.Hitpoints > 0
            && e.State.Hitpoints < catalog.CombatMonsters[e.EnemyId].Stats.MaxHitpoints * 0.95);
        Assert.Equal(0, afterHitExp.PlayerState!.PendingSkillIndex);
    }

    [Fact]
    public void SyncDerivedStacks_UpdatesOnLifeDrain_RefreshStats_AndFullHeal()
    {
        var attackerStats = CombatantStats.Create(1_000, 300, 0, 1.0, accuracy: 10_000) with
        {
            Effects = new CombatEffectProfile(100),
            Critical = 0,
            BreakPower = 0
        };
        var enemyStats = CombatantStats.Create(10_000, 10, 0, 10.0);
        var encounter = CombatEventAdvanceSystem.Start("r32-derived-stacks", 11, attackerStats, enemyStats);
        var player = encounter.Player;

        player.SetBuff(new CombatBuffState(
            "buff.cantian-jueyi",
            ExpiresAtSeconds: double.PositiveInfinity,
            Stacks: 0,
            Name: "参天决意",
            ResetOnWave: false,
            Effects: [new BuffEffect(BuffEffectChannel.AttackPower, 10)],
            MissingHitpointsPerStack: 100));

        player.Hitpoints = 400;
        player.SyncDerivedStacks();
        Assert.Equal(6, player.BuffStacks("buff.cantian-jueyi"));

        // 1) 推进 1.5s 触发 t=1.0s 普攻命中并按 100% 吸血恢复 >300 气血 -> 派生层数按实时已损气血重算下调
        CombatEventAdvanceSystem.AdvanceTo(encounter, 1.5);
        Assert.True(player.Hitpoints > 700);
        var expectedStacksAfterDrain = Math.Floor((player.Stats.MaxHitpoints - player.Hitpoints) / 100d);
        Assert.Equal(expectedStacksAfterDrain, player.BuffStacks("buff.cantian-jueyi"));
        Assert.True(expectedStacksAfterDrain < 6);

        // 2) RefreshStats 下调上限至当前气血 -> 已损气血归零，派生层数同步归零
        player.RefreshStats(player.Stats with { MaxHitpoints = player.Hitpoints });
        Assert.Equal(0, player.BuffStacks("buff.cantian-jueyi"));
    }

    [Fact]
    public void TargetAllyAlive_SimultaneousRespawn_IsSymmetricRegardlessOfMemberOrder()
    {
        static (bool FollowerAlive, bool TankAlive, double FollowerDerivedStacks) RunWithOrder(bool followerFirst)
        {
            var baseStats = CombatantStats.Create(1_000, 10, 0, 5.0);
            var anchorStats = CombatantStats.Create(100_000, 1, 0, 10.0);
            var battle = CombatEncounterState.CreateAllied(
                "r32-simultaneous-respawn",
                77,
                [
                    new CombatantTemplate(baseStats, []),
                    new CombatantTemplate(baseStats, []),
                    new CombatantTemplate(anchorStats, [])
                ],
                0,
                [new CombatantTemplate(CombatantStats.Create(50_000, 1, 0, 10.0), [])],
                playerRespawnSeconds: 15,
                wipeEndsBattle: false);
            CombatActSystem.DecideInitialActions(battle);

            var followerIdx = followerFirst ? 0 : 1;
            var tankIdx = followerFirst ? 1 : 0;
            foreach (var idx in new[] { followerIdx, tankIdx })
            {
                var unit = battle.PlayerAllies[idx];
                unit.SetBuff(new CombatBuffState(
                    "buff.cantian-jueyi",
                    ExpiresAtSeconds: double.PositiveInfinity,
                    Stacks: 10,
                    Name: "参天决意",
                    ResetOnWave: false,
                    Effects: [new BuffEffect(BuffEffectChannel.AttackPower, 5)],
                    MissingHitpointsPerStack: 100));
                unit.Hitpoints = 0;
                unit.NextAttackAtSeconds = double.PositiveInfinity;
                unit.RespawnAtSeconds = 5.0;
                unit.RespawnDeadlineSeconds = 60.0;
            }
            battle.PlayerAllies[tankIdx].RespawnPolicy = CombatRespawnPolicy.Immediate;
            battle.PlayerAllies[tankIdx].RespawnTargetIndex = -1;
            battle.PlayerAllies[followerIdx].RespawnPolicy = CombatRespawnPolicy.TargetAllyAlive;
            battle.PlayerAllies[followerIdx].RespawnTargetIndex = tankIdx;

            CombatEventAdvanceSystem.AdvanceTo(battle, 5.1);
            var followerAfter = battle.PlayerAllies[followerIdx];
            var tankAfter = battle.PlayerAllies[tankIdx];
            return (followerAfter.IsAlive, tankAfter.IsAlive, followerAfter.BuffStacks("buff.cantian-jueyi"));
        }

        var followerFirstResult = RunWithOrder(followerFirst: true);
        var tankFirstResult = RunWithOrder(followerFirst: false);

        Assert.True(followerFirstResult.FollowerAlive);
        Assert.True(followerFirstResult.TankAlive);
        Assert.Equal(0, followerFirstResult.FollowerDerivedStacks);
        Assert.Equal(tankFirstResult, followerFirstResult);
    }

    [Fact]
    public async Task PartySession_ResetsConsumableCooldownOnLeavingRespawning_ClearsBuffsOnFinish_AndFormatsRichRefs()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        const string pillId = "item.zhixue-powder";

        var leader = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "领队", Baseline, catalog.Fingerprint);
        leader.World.NodeId = "node.shuyu-brook";
        leader.ConfigureAutoUse(AutoUseBar.Combat, 0, pillId, 1, true, AutoUseSlotState.SlotGroupPotion);
        PlayerAttributeResolver.Apply(leader, catalog);

        var participant = leader.CaptureActionParticipantSnapshot(catalog) with
        {
            Stats = CombatantStats.Create(50_000, 5_000, 0, 0.5) with { Accuracy = 10_000 },
            InitialHitpoints = 50_000
        };
        var spec = new ActionParticipationSpec(
            "session.r32-respawn-cd-and-finish",
            "encounter.qi-beast",
            leader.World.NodeId,
            Seed: 99,
            SearchSpeedPoints: 0,
            StartedAtUnixSeconds: Baseline.ToUnixTimeSeconds(),
            Members: [participant])
        {
            ActionId = new ActionId("combat.hunt-qi-beast")
        };
        var pillAsset = new AssetKey(new ItemId(pillId));
        using var runtime = new EcsGameRuntime(catalog, Baseline);
        var (session, _) = await runtime.CreateParticipationAsync(spec, [new AssetBalance(leader.PlayerId, pillAsset, 5, 1)]);

        // 1) 模拟进入 Respawning 且消耗品处于长冷却中，推进离开 Respawning 后冷却必须归零
        var initialDoc = session.Export();
        var activeCooldownUntil = Baseline.AddHours(1).ToUnixTimeSeconds();
        var respawningDoc = initialDoc with
        {
            ConsumableLedger = initialDoc.ConsumableLedger!
                .Select(c => c with { CooldownUntilUnixSeconds = activeCooldownUntil })
                .ToArray(),
            Buffs = new PlayerCombatBuffState([
                new CombatBuffCarry("buff.test-carry", RemainingSeconds: 120, Stacks: 1, Name: "残余增益",
                    Effects: [new BuffEffect(BuffEffectChannel.AttackPower, 10)])
            ]),
            Expedition = initialDoc.Expedition! with
            {
                Phase = CombatExpeditionPhase.Respawning,
                PhaseElapsedSeconds = 0,
                PhaseDurationSeconds = 1.0
            }
        };
        var (restored, _) = await runtime.AdvanceParticipationAsync(
            respawningDoc,
            [new AssetBalance(leader.PlayerId, pillAsset, 5, 1)],
            Baseline.AddSeconds(1.5),
            ending: false);
        var afterLeaveRespawn = restored.Export();
        Assert.NotEqual(CombatExpeditionPhase.Respawning, afterLeaveRespawn.Expedition!.Phase);
        Assert.All(afterLeaveRespawn.ConsumableLedger!, row => Assert.Equal(0, row.CooldownUntilUnixSeconds));

        // 2) 结束会话触发 FinishCore，跨波残留 Combat.Buffs 必须清空
        await runtime.AdvanceParticipationAsync(restored, Baseline.AddSeconds(15), ending: true);
        var finishedDoc = restored.Export();
        Assert.NotNull(finishedDoc.EndsAtUnixSeconds);
        Assert.True(finishedDoc.Buffs.IsEmpty);

        // 3) FormatSkippedRichReferences 对实体输出双花括号富文本标记，对哨兵原因保留原中文文案
        var equipId = catalog.RawEquipments.Keys.OrderBy(k => k, StringComparer.Ordinal).First();
        var richText = PlayerLoadoutPresets.FormatSkippedRichReferences(
            [equipId, "ability.heavy-slash", CombatTraitRules.SlowCraftTraitId, "武器组合"],
            catalog);
        Assert.Contains($"{{{{item:{equipId}|", richText);
        Assert.Contains("{{ability:ability.heavy-slash|", richText);
        Assert.Contains($"{{{{trait:{CombatTraitRules.SlowCraftTraitId}|慢工出细活}}}}", richText);
        Assert.EndsWith("、武器组合", richText);
    }
}

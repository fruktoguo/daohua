using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using DaoHua.Ecs;
using DaoHua.Ecs.Combat;
using DaoHua.Ecs.Systems;
using Domain.Combat;
using Domain.Common;
using Domain.Economy;
using Domain.GameData;
using Domain.Persistence;
using Domain.Player;
using Domain.Simulation;
using Xunit;

namespace Ecs.Tests;

/// <summary>
/// 第 35 轮后端 ECS / 斗法内核 / 分片编解码修复回归单测（GA-FIX-20261211-01 ~ GA-FIX-20261211-06）。
/// </summary>
[Collection("ECS telemetry")]
public sealed class Round35FixesRegressionTests
{
    private static readonly DateTimeOffset Baseline = new(2026, 12, 11, 0, 0, 0, TimeSpan.Zero);

    /// <summary>
    /// GA-FIX-20261211-01：PVP 斗法 <c>AdvanceDuelBoundary.ResolveWave</c> 在进入同刻多单位求值前统一预清 <c>PendingSkillIndex = -1</c>，
    /// 保证同刻完成 5.0s 吟唱的双方「天罡断岳」不会因 <c>Seed &amp; 1L</c> 先后顺序给后求值方误叠幽灵「天罡」层数。
    /// </summary>
    [Theory]
    [InlineData(4000L)]
    [InlineData(4001L)]
    public async Task DuelSimultaneousWave_PreclearsPendingSkillIndex_EliminatesSeedParityGhostTiangangStack(long seed)
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var tiangang = new SkillSlot(catalog.Abilities["ability.tiangang-duanyue"], 1, []);
        var stats = CombatantStats.Create(5_000, 120, 20, 10.0, accuracy: 1_000_000) with
        {
            MaxManapoints = 50_000
        };
        var sideA = new[]
        {
            new DuelCombatant(new PlayerId(Guid.Parse("35010000-0000-4000-8000-000000000001")), "断岳刀客甲", 30, stats, [tiangang], [], [])
        };
        var sideB = new[]
        {
            new DuelCombatant(new PlayerId(Guid.Parse("35010000-0000-4000-8000-000000000002")), "断岳刀客乙", 30, stats, [tiangang], [], [])
        };

        using var runtime = new EcsGameRuntime(catalog, Baseline);
        var owner = sideA[0].PlayerId.Value;
        runtime.CreatePlayer(PlayerAggregate.Create(sideA[0].PlayerId, AccountId.New(), "断岳刀客甲", Baseline, catalog.Fingerprint), []);
        var script = await runtime.ResolveSelectedDuelAsync(owner, sideA, sideB, seed);

        var hitsAtFive = script.Events
            .Where(e => Math.Abs(e.AtSeconds - 5.0) < 1e-6 && e.AbilityId == "ability.tiangang-duanyue")
            .ToArray();
        Assert.Equal(2, hitsAtFive.Length);
        // 双方在 t=5.0s 前均未遭受任何攻击，无真实天罡层数；无论奇偶种子谁先求值，两刀伤害必须逐位严格相等（零幽灵天罡 +20% 增幅）。
        Assert.Equal(hitsAtFive[0].Damage, hitsAtFive[1].Damage, 9);
        Assert.Equal(hitsAtFive[0].TargetHitpointsAfter, hitsAtFive[1].TargetHitpointsAfter, 9);
    }

    /// <summary>
    /// GA-FIX-20261211-02：PVP 斗法管线 4 个击杀出口（单人出手、同刻多单位波次、无到期出手者的周期 DoT 跳点、即时进攻符箓）
    /// 均补调 <c>CombatActSystem.InterruptDeadUnits</c>，确保吟唱中阵亡的单位清空 <c>PendingSkillIndex</c>、清零冷却并退还预扣灵力。
    /// </summary>
    [Fact]
    public async Task DuelKillExits_InterruptDeadCastingUnits_AcrossAllFourExits()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        using var castAbilityDoc = JsonDocument.Parse("""
            {
              "id": "ability.test-long-cast",
              "name": "九霄蓄雷",
              "category": "spell",
              "element": "metal",
              "cooldownMilliseconds": 20000,
              "castMilliseconds": 5000,
              "manaCost": 80,
              "damageRatio": 2.0,
              "flatDamage": 100
            }
            """);
        var longCastSlot = new SkillSlot(castAbilityDoc.RootElement.Clone(), 1, []);

        static void StartSymmetricDecisions(DuelBattleComponent battle, CombatEncounterState encounter)
        {
            CombatInitialTraitDispatch.Initialize(battle.Entity, encounter);
            battle.Dispatch<IDuelStartTraits>();
            foreach (var unit in encounter.SideA)
                if (unit.IsAlive && unit.PendingSkillIndex < 0) battle.Due.Add(unit);
            foreach (var unit in encounter.SideB)
                if (unit.IsAlive && unit.PendingSkillIndex < 0) battle.Due.Add(unit);
            if (battle.Due.Count > 0) battle.Dispatch<IDuelNextDecision>();
            battle.Due.Clear();
        }

        // 出口 1（Due.Count == 1 单人出手击杀）与出口 2（Due.Count > 1 同刻波次击杀）：经 EcsGameRuntime 斗法世界验证。
        using (var runtime = new EcsGameRuntime(catalog, Baseline))
        {
            var ownerId = new PlayerId(Guid.Parse("35020000-0000-4000-8000-000000000001"));
            runtime.CreatePlayer(PlayerAggregate.Create(ownerId, AccountId.New(), "中断校验者", Baseline, catalog.Fingerprint), []);
            var fiber = runtime.GetFiber(ownerId.Value);

            // 1) 单人出手（t=1.0s 仅 A 到点，击杀正在 5.0s 吟唱且已预扣 80 灵力的 B）
            var killerSingle = CombatantStats.Create(2_000, 500, 10, 1.0, accuracy: 1_000_000);
            var victimSingle = CombatantStats.Create(50, 10, 0, 3.0, accuracy: 1_000_000) with { MaxManapoints = 200 };
            var singleEncounter = CombatEncounterState.CreateSymmetricRoster(
                "duel.exit1", 101L,
                [new CombatantTemplate(killerSingle)],
                [new CombatantTemplate(victimSingle, [longCastSlot])]);

            await fiber.PostAsync(_ =>
            {
                using var entities = new DuelTagBattle(fiber, singleEncounter);
                StartSymmetricDecisions(entities.Battle, singleEncounter);
                Assert.Equal(0, singleEncounter.SideB[0].PendingSkillIndex);
                Assert.Equal(120d, singleEncounter.SideB[0].Manapoints, 9);
                CombatEventAdvanceSystem.AdvanceDuelTo(entities.Battle, 1.5);
            });
            await fiber.DrainMailboxAsync();
            Assert.False(singleEncounter.SideB[0].IsAlive);
            Assert.Equal(-1, singleEncounter.SideB[0].PendingSkillIndex);
            Assert.Equal(200d, singleEncounter.SideB[0].Manapoints, 9);
            Assert.Equal(0d, singleEncounter.SideB[0].SkillCooldownUntil![0], 9);

            // 2) 同刻多单位波次（t=2.0s A0 与 A1 同刻出手，击杀正在 5.0s 吟唱的 B0）
            var waveKiller = CombatantStats.Create(2_000, 500, 10, 2.0, accuracy: 1_000_000);
            var waveVictim = CombatantStats.Create(50, 10, 0, 3.0, accuracy: 1_000_000) with { MaxManapoints = 200 };
            var waveEncounter = CombatEncounterState.CreateSymmetricRoster(
                "duel.exit2", 102L,
                [new CombatantTemplate(waveKiller), new CombatantTemplate(waveKiller)],
                [new CombatantTemplate(waveVictim, [longCastSlot])]);

            await fiber.PostAsync(_ =>
            {
                using var entities = new DuelTagBattle(fiber, waveEncounter);
                StartSymmetricDecisions(entities.Battle, waveEncounter);
                Assert.Equal(0, waveEncounter.SideB[0].PendingSkillIndex);
                Assert.Equal(120d, waveEncounter.SideB[0].Manapoints, 9);
                CombatEventAdvanceSystem.AdvanceDuelTo(entities.Battle, 2.5);
            });
            await fiber.DrainMailboxAsync();
            Assert.False(waveEncounter.SideB[0].IsAlive);
            Assert.Equal(-1, waveEncounter.SideB[0].PendingSkillIndex);
            Assert.Equal(200d, waveEncounter.SideB[0].Manapoints, 9);
            Assert.Equal(0d, waveEncounter.SideB[0].SkillCooldownUntil![0], 9);

            // 3) Due.Count == 0 的周期燃烧 DoT 跳点（t=1.0s 双方均在读条未到点，B 被燃烧跳死后立即退还 80 灵力）
            var dotCaster = CombatantStats.Create(2_000, 10, 10, 4.0, accuracy: 1_000_000) with
            {
                SpellAttack = 200,
                Traits = [CombatTraitRules.RanhunTraitId]
            };
            var dotVictim = CombatantStats.Create(10, 10, 0, 4.0, accuracy: 1_000_000) with { MaxManapoints = 200 };
            var dotEncounter = CombatEncounterState.CreateSymmetricRoster(
                "duel.exit3", 103L,
                [new CombatantTemplate(dotCaster)],
                [new CombatantTemplate(dotVictim, [longCastSlot])]);

            await fiber.PostAsync(_ =>
            {
                using var entities = new DuelTagBattle(fiber, dotEncounter);
                StartSymmetricDecisions(entities.Battle, dotEncounter);
                CombatTraitReactions.AddRanhunStacks(dotEncounter.SideA[0], dotEncounter.SideB[0], 200, 0, dotEncounter);
                Assert.Equal(0, dotEncounter.SideB[0].PendingSkillIndex);
                Assert.Equal(120d, dotEncounter.SideB[0].Manapoints, 9);
                CombatEventAdvanceSystem.AdvanceDuelTo(entities.Battle, 1.5);
            });
            await fiber.DrainMailboxAsync();
            Assert.False(dotEncounter.SideB[0].IsAlive);
            Assert.Equal(-1, dotEncounter.SideB[0].PendingSkillIndex);
            Assert.Equal(200d, dotEncounter.SideB[0].Manapoints, 9);
            Assert.Equal(0d, dotEncounter.SideB[0].SkillCooldownUntil![0], 9);
        }

        // 出口 4（DuelScriptEngine.Consumables.CommitInstant 即时进攻符箓击杀正在吟唱的对手，退还预扣灵力并补发资源同步事件）
        const string strikeTalisman = "item.leiji-talisman";
        var talismanAttacker = new DuelCombatant(
            new PlayerId(Guid.Parse("35020000-0000-4000-8000-000000000011")),
            "符击修士", 30,
            CombatantStats.Create(2_000, 300, 10, 3.0, accuracy: 1_000_000) with { SpellAttack = 500, MaxManapoints = 500 },
            [], [], [],
            ConsumableSlots: [new DuelConsumableSlotSnapshot(0, AutoUseSlotState.SlotGroupGeneral, strikeTalisman, 0, 0)],
            ItemBalances: new Dictionary<string, double>(StringComparer.Ordinal) { [strikeTalisman] = 1 },
            ConsumableTriggers: new Dictionary<string, JsonElement[]>(StringComparer.Ordinal) { [strikeTalisman] = [] });
        var talismanVictim = new DuelCombatant(
            new PlayerId(Guid.Parse("35020000-0000-4000-8000-000000000012")),
            "吟唱修士", 30,
            CombatantStats.Create(20, 10, 0, 3.0, accuracy: 1_000_000) with { MaxManapoints = 200 },
            [longCastSlot], [], []);

        var duelScript = DuelScriptEngine.Resolve(talismanAttacker, talismanVictim, 204L, DuelSettings.Default, catalog);
        Assert.Equal(CombatOutcome.PlayerWon, duelScript.Outcome);
        var lastDefenderFrame = duelScript.Events.Last(e => !e.TargetIsInitiator);
        Assert.Equal(200d, lastDefenderFrame.TargetManapointsAfter, 9);
    }

    /// <summary>
    /// GA-FIX-20261211-03：单人 PVE 即时进攻符箓在 <c>liveBattle == null</c> 冷快照路径同样触发受袭怪物的 <c>channelingAttackedBuff</c>（天罡叠层），
    /// 与 <c>liveBattle != null</c> 在线内存态结果逐位一致。
    /// </summary>
    [Fact]
    public void SoloPveInstantStrikeTalisman_ColdSnapshotPath_TriggersChannelingAttackedBuffLikeLiveBattle()
    {
        var catalog = BuildCatalogWithChannelingMonster();
        const string talismanId = "item.leiji-talisman";
        var talismanKey = new AssetKey(new ItemId(talismanId));

        PlayerAggregate CreateCombatSnapshotPlayer(out CombatEncounterState live)
        {
            var p = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "冷快照符修", Baseline, catalog.Fingerprint);
            p.World.NodeId = "node.yunxi-village";
            p.SkipTutorial();
            p.Progression.RealmLevel = 30;
            PlayerAttributeResolver.Apply(p, catalog);
            p.Resources.Hitpoints = p.Resources.MaxHitpoints;
            p.Resources.Manapoints = p.Resources.MaxManapoints;
            p.ConfigureAutoUse(AutoUseBar.Combat, 0, talismanId, 1, true, AutoUseSlotState.SlotGroupGeneral, gameData: catalog);
            p.Loadout.ConsumableTriggers[talismanId] = [];
            p.Enqueue(new ActionIntent(new ActionId("combat.test-tiangang"), 1), Baseline, catalog.Actions);

            var action = p.Actions[0];
            var definition = catalog.Actions.Get(action.Intent.ActionId);
            var encounterDef = CombatActionRules.ResolveEncounter(catalog, "encounter.test-tiangang");
            var search = CombatActionRules.CreateCombatSearchState(p, action, encounterDef, CombatExpeditionPhase.InitialSearch, catalog, 42L, 1);
            search = search with { PhaseElapsedSeconds = search.PhaseDurationSeconds };
            var entry = CombatActionRules.PrepareCombatEntry(p, action, definition, encounterDef, search, catalog, null, Baseline);
            live = entry.Battle!;
            Assert.Equal(0, live.Enemies[0].PendingSkillIndex);
            action.Expedition = CombatActionRules.CaptureCombatState(live, entry.Expedition);
            action.Status = ActionQueueStatus.Running;
            return p;
        }

        var livePlayer = CreateCombatSnapshotPlayer(out var liveBattle);
        var liveWallet = new AssetWallet(livePlayer.PlayerId);
        liveWallet.Credit(talismanKey, 1, "test");
        var liveEvents = new SimulationEngine.SimulationEventTail();
        _ = ActionExecutionRules.ActivateInstantConsumables(livePlayer, catalog, liveWallet, Baseline.AddSeconds(1), liveEvents, liveState: liveBattle);
        Assert.Equal(1d, liveBattle.Enemies[0].BuffStacks("buff.tiangang"));

        var coldPlayer = CreateCombatSnapshotPlayer(out _);
        var coldWallet = new AssetWallet(coldPlayer.PlayerId);
        coldWallet.Credit(talismanKey, 1, "test");
        var coldEvents = new SimulationEngine.SimulationEventTail();
        _ = ActionExecutionRules.ActivateInstantConsumables(coldPlayer, catalog, coldWallet, Baseline.AddSeconds(1), coldEvents, live: null, liveState: null);
        var coldEnemyBuffs = coldPlayer.Actions[0].Expedition!.Enemies![0].State.Buffs!;
        var coldTiangang = Assert.Single(coldEnemyBuffs, b => b.BuffId == "buff.tiangang");
        Assert.Equal(1d, coldTiangang.Stacks);
    }

    /// <summary>
    /// GA-FIX-20261211-04：<c>SectionCodec.Decode</c> 与 <c>DecodeAggregate</c> 对空值、非 64 字符、非 ASCII 或大写校验和统一抛出 <see cref="InvalidDataException"/>；
    /// 杜绝 <c>Encoding.ASCII.GetBytes</c> 在非法长度或空值下泄露 <see cref="ArgumentException"/> / <see cref="ArgumentNullException"/>。
    /// </summary>
    [Fact]
    public void SectionCodec_MalformedChecksumThrowsInvalidDataException()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "校验和修士", Baseline, catalog.Fingerprint);
        player.SetPresence(PresenceState.Offline, Baseline);
        player.Enqueue(new ActionIntent(new ActionId("cultivation.draw-qi"), 2), Baseline, catalog.Actions);
        var state = player.ExportState();
        var writes = SectionCodec.EncodeAggregateFull(state, Baseline);
        var sections = writes.ToDictionary(
            w => w.SectionKind,
            w => new StoredSection(w.PlayerId, w.SectionKind, w.StateVersion, w.SchemaVersion, w.Codec,
                w.Payload.ToArray(), w.RawBytes, w.Checksum, w.UpdatedAt),
            StringComparer.Ordinal);
        var head = new PlayerStateHead(state.PlayerId.Value, state.StateVersion, SectionCodec.CurrentSchemaVersion,
            Baseline, state.GameDataFingerprint, SectionCodec.ComputeHeadChecksum(sections.Values), Baseline);
        var bundle = new PlayerStateBundle(new PlayerIdentity(state.PlayerId.Value, state.AccountId.Value, state.DisplayName, Baseline),
            head, sections, []);

        var sampleSection = sections[PlayerSectionKinds.World];
        foreach (var bad in new string?[] { null, "", "short", new string('a', 65), "中" + new string('a', 63), sampleSection.Checksum.ToUpperInvariant() })
        {
            Assert.Throws<InvalidDataException>(() =>
                SectionCodec.Decode<PlayerWorldStateDocument>(sampleSection with { Checksum = bad! }));
            Assert.Throws<InvalidDataException>(() =>
                SectionCodec.DecodeAggregate(bundle with { Head = head with { Checksum = bad! } }));
        }
    }

    /// <summary>
    /// GA-FIX-20261211-05：组队波间 <c>CreateSessionEvalCaster</c> 经 <c>PlayerCombatBuffState.ApplyTo</c> 保留携带 Buff 的 <c>StatRatios</c>
    /// 与 <c>MissingHitpointsPerStack</c>，并按当前血线自动重算损血派生层数。
    /// </summary>
    [Fact]
    public void ParticipationSession_CreateSessionEvalCaster_PreservesCarriedStatRatiosAndDerivedMissingHpStacks()
    {
        var stats = CombatantStats.Create(1_000, 200, 20, 1.0);
        var carried = new PlayerCombatBuffState(
        [
            new CombatBuffCarry(
                "buff.test-berserk",
                RemainingSeconds: 15,
                Stacks: 1,
                Name: "狂战",
                StatRatios: new Dictionary<string, double>(StringComparer.Ordinal) { ["physicalAttack"] = 0.5 }),
            new CombatBuffCarry(
                "buff.test-gangfeng",
                RemainingSeconds: 20,
                Stacks: 9,
                Name: "罡锋",
                MissingHitpointsPerStack: 100,
                Effects: [new BuffEffect(BuffEffectChannel.AttackPower, 10)]),
            new CombatBuffCarry(
                "buff.test-expired",
                RemainingSeconds: 0,
                Stacks: 2,
                Name: "已过期")
        ]);

        // 当前气血 650 / 1000（已损 350 HP）=> 罡锋派生层数必须按 SyncDerivedStacks 重算为 Floor(350/100) = 3 层（+30 攻击 = 230），同时完整保留 StatRatios 并过滤已到期项。
        var caster = ActionParticipationSessionEngine.CreateSessionEvalCaster(
            "ally:1", stats, hitpoints: 650, manapoints: 100, frozenExternalBuffs: null, carriedCombatBuffs: carried);

        Assert.Equal(0d, caster.BuffStacks("buff.test-expired"));
        Assert.Equal(3d, caster.BuffStacks("buff.test-gangfeng"));
        Assert.Equal(230d, caster.EffectiveStats.AttackPower, 9);
        var berserk = Assert.Single(caster.Buffs, b => b.BuffId == "buff.test-berserk");
        Assert.NotNull(berserk.StatRatios);
        Assert.Equal(0.5d, berserk.StatRatios!["physicalAttack"], 9);
        var gangfeng = Assert.Single(caster.Buffs, b => b.BuffId == "buff.test-gangfeng");
        Assert.Equal(100d, gangfeng.MissingHitpointsPerStack, 9);
    }

    /// <summary>
    /// GA-FIX-20261211-06：斗法回放帧到达前即便玩家已卸下符箓并移除 <c>trait.fufatianming</c>，
    /// 回放消耗即时符箓时仍无条件保高写入 <c>player.Combat.TalismanCooldowns</c>，重装回自动使用槽时继承剩余冷却而无法刷 0 CD。
    /// </summary>
    [Fact]
    public async Task DuelPlayback_InstantTalismanFrame_RecordsTalismanCooldownEvenAfterUnequipAndTraitRemoval()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        const string talismanId = "item.leiji-talisman";
        var talismanDef = catalog.Items[new ItemId(talismanId)];
        var talismanKey = new AssetKey(talismanDef.Id);

        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "回放防刷符修", Baseline, catalog.Fingerprint);
        player.World.NodeId = "node.yunxi-village";
        player.SkipTutorial();
        player.Progression.RealmLevel = 30;
        PlayerAttributeResolver.Apply(player, catalog);
        player.Resources.Hitpoints = player.Resources.MaxHitpoints;
        player.Resources.Manapoints = player.Resources.MaxManapoints;

        // 入队野外讨伐并在远征上挂载一段 3.0s 斗法回放剧本（t=1.0s 本方消耗一张雷击符），此时玩家槽位已全部卸空且未携带符法天命特质。
        var actionId = new ActionId("combat.hunt-qi-beast");
        player.Duel.EncounterCharges = 1;
        player.Enqueue(new ActionIntent(actionId, -1, PvpEnabled: true), Baseline, catalog.Actions);
        var head = player.Actions[0];
        head.Status = ActionQueueStatus.Running;
        CombatActionRules.InitializeCombatAction(player, head, catalog.Actions.Get(actionId), catalog, Baseline, new());
        head.Expedition = head.Expedition! with { Phase = CombatExpeditionPhase.DuelPending };
        var duelId = Guid.Parse("35060000-0000-4000-8000-000000001234");
        Assert.True(player.TryReserveDuel(duelId, Baseline.ToUnixTimeSeconds()));
        var foeStats = CombatantStats.Create(1_000, 20, 10, 2.0) with { MaxManapoints = 100 };
        var playback = new DuelPlaybackState(
            DuelId: duelId.ToString("N"),
            OpponentPlayerId: Guid.NewGuid().ToString("D"),
            OpponentName: "对手修士",
            ViewerIsInitiator: true,
            ViewerOutcome: CombatOutcome.PlayerWon,
            DurationSeconds: 3.0,
            Events:
            [
                new DuelScriptEvent(1.0, AttackerIsInitiator: true, TargetIsInitiator: false, Damage: 120,
                    Hit: true, Critical: false, TargetHitpointsAfter: 880, AbilityId: talismanId),
                new DuelScriptEvent(3.0, AttackerIsInitiator: true, TargetIsInitiator: false, Damage: 880,
                    Hit: true, Critical: false, TargetHitpointsAfter: 0)
            ],
            SelfStagedSnapshot: [],
            OpponentStagedSnapshot: [],
            OpponentStats: foeStats,
            OpponentHitpoints: 1_000,
            OpponentManapoints: 100);
        player.AttachDuel(playback);
        Assert.Empty(player.Settings.AutoUseSlots);
        Assert.Empty(player.Progression.TraitIds);

        using var runtime = new EcsGameRuntime(catalog, Baseline);
        var id = runtime.CreatePlayer(player, [new AssetBalance(player.PlayerId, talismanKey, 2, 0)]);
        await runtime.RunPlayerOnceAsync(id, Baseline.AddSeconds(1.5));

        var after = PlayerAggregate.Restore(runtime.ExportSnapshot(id).State);
        var eventUnix = Baseline.AddSeconds(1.0).ToUnixTimeMilliseconds() / 1000d;
        var expectedCdUntil = eventUnix + talismanDef.Consumable!.CooldownSeconds;
        Assert.True(after.Combat.TalismanCooldowns.TryGetValue(talismanId, out var recordedCd));
        Assert.Equal(expectedCdUntil, recordedCd, 6);

        // 重新装回战斗通用槽时，必须继承 TalismanCooldowns 中的冷却截止时间而非 0。
        after.ConfigureAutoUse(AutoUseBar.Combat, 0, talismanId, 1, true, AutoUseSlotState.SlotGroupGeneral, gameData: catalog);
        var slot = Assert.Single(after.Settings.AutoUseSlots);
        Assert.Equal(expectedCdUntil, slot.CooldownUntilUnixSeconds, 6);
    }

    private static GameDataCatalog BuildCatalogWithChannelingMonster()
    {
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        while (dir is not null && !File.Exists(Path.Combine(dir.FullName, "Game.slnx")))
            dir = dir.Parent;
        var configRoot = Path.Combine(dir!.FullName, "config", "game-data");
        var docs = Directory.GetFiles(configRoot, "*.json", SearchOption.AllDirectories)
            .OrderBy(p => p, StringComparer.Ordinal)
            .Select(p => (ReadOnlyMemory<byte>)File.ReadAllBytes(p))
            .ToList();

        const string extraJson = """
            [
              {
                "id": "enemy.test-tiangang-guard",
                "name": "天罡战傀",
                "visual": { "renderer": "text", "source": "傀" },
                "style": "blade",
                "level": 20,
                "tier": 2,
                "rank": "elite",
                "budgetCost": 80,
                "weights": {
                  "hp": 1.2,
                  "mp": 2.0,
                  "ad": 0.5,
                  "armor": 1.0,
                  "mres": 1.0,
                  "hit": 1.0,
                  "eva": 1.0,
                  "break": 1.0,
                  "parry": 1.0
                },
                "dropTable": [],
                "skills": [
                  { "abilityId": "ability.tiangang-duanyue", "level": 1, "triggerHpRatio": 1.0 }
                ]
              },
              {
                "id": "encounter.test-tiangang",
                "name": "天罡试炼场",
                "minBudget": 80,
                "maxBudget": 80,
                "randomSpawns": [
                  { "enemyId": "enemy.test-tiangang-guard", "weight": 1, "strength": 80 }
                ]
              },
              {
                "id": "combat.test-tiangang",
                "name": "讨伐天罡战傀",
                "description": "讨伐天罡试炼场中的天罡战傀。",
                "type": "combat",
                "level": 1,
                "durationSeconds": 0,
                "executionKind": "combatEncounter",
                "combatEncounterId": "encounter.test-tiangang",
                "availableNodeIds": ["node.yunxi-village"]
              }
            ]
            """;
        docs.Add(Encoding.UTF8.GetBytes(extraJson));
        return GameDataCatalog.Parse(docs);
    }
}

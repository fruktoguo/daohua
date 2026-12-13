using System.Collections.Concurrent;
using System.Text.Json;
using DaoHua.Ecs;
using Domain.Combat;
using Domain.Common;
using Domain.Economy;
using Domain.GameData;
using Domain.Persistence;
using Domain.Player;
using Domain.Simulation;
using Microsoft.Extensions.Logging.Abstractions;
using Protocol;
using Server;
using Server.Clean;
using Xunit;

namespace Ecs.Tests;

/// <summary>
/// 第 45 轮 ECS 与运行时适配器回归单测：
/// 1. <c>action.enqueue("combat.jindan-tribulation")</c> 被拒绝（<c>TRIBULATION_DEDICATED_ENTRY_ONLY</c>），且渡劫进行中拒绝 <c>priority: true</c> 插队与 <c>queue.move</c>（<c>IN_TRIBULATION</c>）；
/// 2. <see cref="CombatTriggerMath.DamageReflect"/> 对非天殇 <c>+900</c> 免伤劫云乘入免伤，对天殇劫云无视免伤；
/// 3. <c>FreezeUnitClock</c> 期间阵盘余时不扣减、不触发阵盘反击，且解冻同刻到期常规 Buff 同步清除。
/// </summary>
[Collection("ECS telemetry")]
public sealed class Round45EcsFixesTests
{
    private static readonly DateTimeOffset Baseline = new(2026, 12, 14, 1, 0, 0, TimeSpan.Zero);
    private const double SandbagMaxHp = 10_000_000d;

    /// <summary>
    /// 验证通用 <c>action.enqueue</c> 禁止直排 <c>combat.jindan-tribulation</c>（<c>TRIBULATION_DEDICATED_ENTRY_ONLY</c>），
    /// 且天劫在队期间禁止 <c>priority: true</c> 插队抢占及 <c>queue.move</c> 挪动队首（<c>IN_TRIBULATION</c>）。
    /// </summary>
    [Fact]
    public async Task TribulationQueueGuards_RejectDirectEnqueue_PriorityPreempt_AndHeadQueueMove()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var playerId = Guid.Parse("45000000-0000-4000-8000-000000000001");
        var accountId = Guid.Parse("45000000-0000-4000-8000-000000000002");

        // 1) 未渡劫时尝试通过通用 action.enqueue 入队金丹天劫：直接拦截
        {
            await using var fixture = CreateAdapterFixture(catalog, playerId, accountId, configure: agg =>
            {
                agg.Progression.RealmLevel = JindanRules.JindanRealmLevel;
                PlayerAttributeResolver.Apply(agg, catalog);
            });

            var reqId = Guid.NewGuid();
            var payload = JsonSerializer.SerializeToElement(
                new ActionIntentRequest(reqId.ToString("D"), "combat.jindan-tribulation", 1),
                ProtocolJson.Options);
            var rejected = await fixture.Adapter.ExecuteAsync(playerId, "action.enqueue", payload, 0, reqId);

            Assert.False(rejected.Success);
            Assert.Equal("TRIBULATION_DEDICATED_ENTRY_ONLY", rejected.Code);
            Assert.Empty(rejected.Snapshot.State.Actions);
        }

        // 2) 渡劫进行中：允许队尾普通排队，但拒绝 priority: true 插队与触及队首的 queue.move
        {
            Guid tribulationInstanceId = Guid.Empty;
            Guid tailInstanceId = Guid.Empty;
            await using var fixture = CreateAdapterFixture(catalog, playerId, accountId, configure: agg =>
            {
                agg.Progression.RealmLevel = JindanRules.JindanRealmLevel;
                PlayerAttributeResolver.Apply(agg, catalog);
                var trib = agg.Enqueue(
                    new ActionIntent(new ActionId("combat.jindan-tribulation"), 1, TargetItemId: JindanRules.PathQisha),
                    Baseline,
                    catalog.Actions);
                var tail = agg.Enqueue(
                    new ActionIntent(new ActionId("cultivation.draw-qi"), 1),
                    Baseline,
                    catalog.Actions);
                tribulationInstanceId = trib.Id;
                tailInstanceId = tail.Id;
            });

            var priorityReqId = Guid.NewGuid();
            var priorityPayload = JsonSerializer.SerializeToElement(
                new ActionIntentRequest(priorityReqId.ToString("D"), "cultivation.draw-qi", 1, Priority: true),
                ProtocolJson.Options);
            var priorityRejected = await fixture.Adapter.ExecuteAsync(playerId, "action.enqueue", priorityPayload, 0, priorityReqId);

            Assert.False(priorityRejected.Success);
            Assert.Equal("IN_TRIBULATION", priorityRejected.Code);

            var moveHeadReqId = Guid.NewGuid();
            var moveHeadPayload = JsonDocument.Parse(
                $$"""{"actionInstanceId":"{{tribulationInstanceId:D}}","direction":1}""").RootElement.Clone();
            var moveHeadRejected = await fixture.Adapter.ExecuteAsync(playerId, "queue.move", moveHeadPayload, 0, moveHeadReqId);

            Assert.False(moveHeadRejected.Success);
            Assert.Equal("IN_TRIBULATION", moveHeadRejected.Code);

            var moveSecondUpReqId = Guid.NewGuid();
            var moveSecondUpPayload = JsonDocument.Parse(
                $$"""{"actionInstanceId":"{{tailInstanceId:D}}","direction":-1}""").RootElement.Clone();
            var moveSecondUpRejected = await fixture.Adapter.ExecuteAsync(playerId, "queue.move", moveSecondUpPayload, 0, moveSecondUpReqId);

            Assert.False(moveSecondUpRejected.Success);
            Assert.Equal("IN_TRIBULATION", moveSecondUpRejected.Code);
        }
    }

    /// <summary>
    /// 验证 <see cref="CombatTriggerMath.DamageReflect"/> 对非天殇道途的 <c>+900</c> 免伤劫云乘入免伤系数（1/10），
    /// 而对天殇道途劫云（<see cref="CombatTribulationTrial.ReflectIgnoresEnemyAbsorption"/> 为 <c>true</c>）完全无视劫云免伤。
    /// </summary>
    [Fact]
    public void DamageReflect_AppliesEnemyAbsorptionForNonTianshang_AndIgnoresAbsorptionForTianshang()
    {
        static double RunReflectOnce(CombatTribulationTrial trial)
        {
            var playerStats = CombatantStats.Create(10_000, 100, defense: 500, attackIntervalSeconds: 2.0) with
            {
                MagicResistance = 500,
                Effects = new CombatEffectProfile(DamageReflectPoints: 100), // 原始反伤 = (500 + 500) * 100% = 1000
            };
            var cloudStats = CombatantStats.Create(100_000, 200, defense: 0, attackIntervalSeconds: 2.0) with
            {
                DamageAbsorptionPoints = 900, // NonLinear +900 免伤 => 1 / (1 + 9) = 0.1
            };

            var encounter = CombatEncounterState.Create(
                "encounter.tribulation-reflect-test",
                seed: 45_002L,
                new CombatantTemplate(playerStats, DefinitionId: "player", Name: "反伤渡劫者"),
                [new CombatantTemplate(cloudStats, DefinitionId: "cloud", Name: "九重劫云")]);
            encounter.TribulationTrial = trial;

            var hit = new CombatHitContext
            {
                Encounter = encounter,
                Attacker = encounter.Enemies[0],
                Target = encounter.Player,
                AttackStats = encounter.Enemies[0].Stats,
                Side = 1UL,
                Count = 1d,
                AtSeconds = 1.0,
                Hit = true,
                Damage = 200d,
                ActualDamage = 200d,
                RawDamage = 200d,
            };

            var beforeHp = encounter.Enemies[0].Hitpoints;
            CombatTriggerMath.DamageReflect(hit);
            return beforeHp - encounter.Enemies[0].Hitpoints;
        }

        var nonTianshangTrial = new CombatTribulationTrial(
            PathId: JindanRules.PathQisha,
            WaveNumber: 1,
            RealmLevel: JindanRules.JindanRealmLevel,
            ExpectedHpAtRealm: 10_000,
            ReflectIgnoresEnemyAbsorption: false);
        var tianshangTrial = new CombatTribulationTrial(
            PathId: JindanRules.PathTianshang,
            WaveNumber: 1,
            RealmLevel: JindanRules.JindanRealmLevel,
            ExpectedHpAtRealm: 10_000,
            ReflectIgnoresEnemyAbsorption: true);

        var mitigatedReflect = RunReflectOnce(nonTianshangTrial);
        var unmitigatedReflect = RunReflectOnce(tianshangTrial);

        // 经过大类物理抗性阻尼（defense=0 仍有 baseResistance=1，R_eff=2√1000）后：
        // 非天殇吃满 +900 免伤（×1/10），天殇无视免伤（保持原值，恰好为非天殇的 10 倍）。
        var expectedUnmitigated = 1000d * (1000d / (1000d + 2d * Math.Sqrt(1000d)));
        Assert.Equal(expectedUnmitigated * 0.1d, mitigatedReflect, 6);
        Assert.Equal(expectedUnmitigated, unmitigatedReflect, 6);
        Assert.Equal(mitigatedReflect * 10d, unmitigatedReflect, 6);
    }

    /// <summary>
    /// 验证 <c>FreezeUnitClock</c> 时间冻结期间：
    /// 1. 玩家持有的天雷阵不触发 <see cref="CombatTriggerMath.FormationReactiveStrike"/> 受击反击；
    /// 2. 战斗持续阵盘槽位 <c>RemainingDurationSeconds</c> 在冻结窗口内零扣减；
    /// 3. 冻结解除同刻到期的常规 Buff 随冻结解除同步清除，未到期的常规 Buff 顺延保留。
    /// </summary>
    [Fact]
    public async Task FreezeUnitClock_BlocksFormationCounterstrike_PreservesFormationDuration_AndExpiresSameTickRegularBuffOnUnfreeze()
    {
        // 1) 验证 FormationReactiveStrike 在时间冻结期间不触发天雷反击
        {
            var playerStats = CombatantStats.Create(10_000, 100, 50, 2.0) with
            {
                SpellAttack = 500,
                MaxManapoints = 2_000,
            };
            var enemyStats = CombatantStats.Create(50_000, 50, 0, 2.0);
            var encounter = CombatEncounterState.Create(
                "encounter.freeze-formation-strike",
                seed: 45_003L,
                new CombatantTemplate(playerStats, DefinitionId: "player", Name: "阵修"),
                [new CombatantTemplate(enemyStats, DefinitionId: "enemy", Name: "木桩")]);

            var playerUnit = encounter.Player;
            var enemyUnit = encounter.Enemies[0];
            playerUnit.Manapoints = 2_000;
            playerUnit.SetBuff(new CombatBuffState("formation.tianlei", ExpiresAtSeconds: 300, Stacks: 1, Name: "天雷阵", ResetOnWave: true));

            // 未冻结对照组：50 次独立受击抽样必有若干次（期望 ~10 次）触发天雷反击（间隔推进防 1s 内置 CD）
            for (var i = 1; i <= 50; i++)
            {
                var ctx = new CombatHitContext
                {
                    Encounter = encounter,
                    Attacker = playerUnit,
                    Target = enemyUnit,
                    AttackStats = playerUnit.Stats,
                    Side = 0UL,
                    Count = i,
                    AtSeconds = i * 2.0,
                    Hit = true,
                    Damage = 50d,
                    ActualDamage = 50d,
                    RawDamage = 50d,
                };
                CombatTriggerMath.FormationReactiveStrike(ctx);
            }
            Assert.True(enemyUnit.Hitpoints < 50_000d);

            // 冻结实验组：施加归寂 FreezeUnitClock 后，同样 50 次受击不得触发任何天雷反击与灵力消耗
            enemyUnit.Hitpoints = 50_000d;
            playerUnit.Manapoints = 2_000d;
            playerUnit.SetBuff(new CombatBuffState(
                CombatDebuffRules.GuijiBuffId,
                ExpiresAtSeconds: 500d,
                Stacks: 1,
                Name: "归寂",
                Effects: [new BuffEffect(BuffEffectChannel.FreezeUnitClock, 1.0)]));
            Assert.True(playerUnit.IsTimeFrozen);

            for (var i = 101; i <= 150; i++)
            {
                var ctx = new CombatHitContext
                {
                    Encounter = encounter,
                    Attacker = playerUnit,
                    Target = enemyUnit,
                    AttackStats = playerUnit.Stats,
                    Side = 0UL,
                    Count = i,
                    AtSeconds = i * 2.0,
                    Hit = true,
                    Damage = 50d,
                    ActualDamage = 50d,
                    RawDamage = 50d,
                };
                CombatTriggerMath.FormationReactiveStrike(ctx);
            }
            Assert.Equal(50_000d, enemyUnit.Hitpoints, 6);
            Assert.Equal(2_000d, playerUnit.Manapoints, 6);
        }

        // 2) 真实 EcsGameRuntime 推进：冻结 3.0s 期间阵盘余时保持 50.0s 不扣减，解冻同刻（BattleElapsed = 4.0s）同步清除同刻到期常规 Buff
        var (catalog, combatAction) = BuildSandbagCatalog();
        var diskId = new ItemId("item.tianlei-formation-disk");
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "归寂守阵修士", Baseline, catalog.Fingerprint);
        player.SkipTutorial();
        player.Progression.RealmLevel = 42;
        PlayerAttributeResolver.Apply(player, catalog);
        player.Resources.Hitpoints = player.Resources.MaxHitpoints;
        player.Resources.Manapoints = player.Resources.MaxManapoints;
        player.ConfigureAutoUse(AutoUseBar.Combat, 0, diskId.Value, 1, true, AutoUseSlotState.SlotGroupGeneral);
        var slotIdx = player.Settings.AutoUseSlots.FindIndex(s => s.ItemId == diskId.Value);
        player.Settings.AutoUseSlots[slotIdx] = player.Settings.AutoUseSlots[slotIdx] with { RemainingDurationSeconds = 50.0 };

        var head = player.Enqueue(new ActionIntent(combatAction.Id, RepeatCount: -1), Baseline, catalog.Actions);
        // BattleElapsed = 1.0s 时被施加 3.0s 归寂（ExpiresAt = 4.0s）：
        // - buff.same-tick 原本在 1.0s 到期，冻结 3.0s 顺延至 4.0s（恰好与解冻同刻到期）；
        // - buff.longer 原本在 2.5s 到期，冻结 3.0s 顺延至 5.5s（解冻时仍剩余 1.5s）。
        head.Expedition = new CombatExpeditionState(
            EncounterId: combatAction.CombatEncounterId!,
            Phase: CombatExpeditionPhase.Combat,
            PhaseElapsedSeconds: 0,
            PhaseDurationSeconds: 0,
            Seed: 45_004L,
            BattleElapsedSeconds: 1.0,
            PlayerHitpoints: player.Resources.MaxHitpoints,
            PlayerManapoints: player.Resources.MaxManapoints,
            PlayerNextAttackAtSeconds: 100.0,
            PlayerAttackCount: 0,
            PlayerThreat: 0,
            Outcome: CombatOutcome.Running,
            WaveNumber: 1,
            Enemies:
            [
                new ExpeditionEnemyState(
                    "enemy.round45-sandbag",
                    new CombatantSnapshot(SandbagMaxHp, 0, 100.0, 0, 0),
                    null,
                    0)
            ])
        {
            IsPinned = true,
            OriginNodeId = player.World.NodeId,
            PlayerState = new CombatantSnapshot(
                player.Resources.MaxHitpoints,
                player.Resources.MaxManapoints,
                100.0,
                0,
                0)
            {
                Buffs =
                [
                    new CombatBuffState(
                        CombatDebuffRules.GuijiBuffId,
                        ExpiresAtSeconds: 4.0,
                        Stacks: 1,
                        Name: "归寂",
                        Effects: [new BuffEffect(BuffEffectChannel.FreezeUnitClock, 1.0)]),
                    new CombatBuffState(
                        "buff.same-tick",
                        ExpiresAtSeconds: 1.0,
                        Stacks: 1,
                        Name: "同刻到期护光"),
                    new CombatBuffState(
                        "buff.longer",
                        ExpiresAtSeconds: 2.5,
                        Stacks: 1,
                        Name: "顺延未到期护光"),
                ],
            },
        };

        using var runtime = new EcsGameRuntime(catalog, Baseline);
        var runtimePlayerId = runtime.CreatePlayer(
            player.ExportState(),
            [new AssetBalance(player.PlayerId, new AssetKey(diskId), 2, 1)]);

        // 先推进 2.0s 至 BattleElapsed = 3.0s（仍在冻结中）：阵盘余时保持 50.0s，所有 Buff 仍在
        await runtime.RunPlayerOnceAsync(runtimePlayerId, Baseline.AddSeconds(2.0));
        var midFreeze = runtime.ExportSnapshot(runtimePlayerId).State;
        Assert.Equal(50.0, midFreeze.Settings.AutoUseSlots!.Single(s => s.ItemId == diskId.Value).RemainingDurationSeconds, 6);
        var midBuffs = midFreeze.Actions[0].Expedition!.PlayerState!.Buffs!;
        Assert.Contains(midBuffs, b => b.BuffId == CombatDebuffRules.GuijiBuffId);
        Assert.Contains(midBuffs, b => b.BuffId == "buff.same-tick");

        // 再推进 1.0s 至 BattleElapsed = 4.0s（精确到达归寂解冻时刻）：
        // 整段 3.0s 冻结期内阵盘余时依然为 50.0s，且归寂与同刻到期的 buff.same-tick 同步清除，buff.longer 保留
        await runtime.RunPlayerOnceAsync(runtimePlayerId, Baseline.AddSeconds(3.0));
        var atUnfreeze = runtime.ExportSnapshot(runtimePlayerId).State;
        Assert.Equal(50.0, atUnfreeze.Settings.AutoUseSlots!.Single(s => s.ItemId == diskId.Value).RemainingDurationSeconds, 6);
        var unfreezeBuffs = atUnfreeze.Actions[0].Expedition!.PlayerState!.Buffs ?? [];
        Assert.DoesNotContain(unfreezeBuffs, b => b.BuffId == CombatDebuffRules.GuijiBuffId);
        Assert.DoesNotContain(unfreezeBuffs, b => b.BuffId == "buff.same-tick");
        Assert.Contains(unfreezeBuffs, b => b.BuffId == "buff.longer");

        // 解冻后再推进 1.0s 至 BattleElapsed = 5.0s：阵盘余时正常扣减 1.0s 变为 49.0s
        await runtime.RunPlayerOnceAsync(runtimePlayerId, Baseline.AddSeconds(4.0));
        var afterUnfreeze = runtime.ExportSnapshot(runtimePlayerId).State;
        Assert.Equal(49.0, afterUnfreeze.Settings.AutoUseSlots!.Single(s => s.ItemId == diskId.Value).RemainingDurationSeconds, 6);
    }

    private static (GameDataCatalog Catalog, ActionDefinition Action) BuildSandbagCatalog()
    {
        var embedded = GameDataCatalog.LoadEmbedded();
        var monster = new CombatMonsterDefinition(
            "enemy.round45-sandbag",
            "归寂试炼桩",
            1,
            1,
            CombatMonsterRank.Minion,
            CombatantStats.Create(SandbagMaxHp, 0, 0, 100, accuracy: 1, evasion: 0),
            [],
            []);
        var encounter = new CombatEncounterDefinition(
            Id: "encounter.round45-freeze",
            Name: "归寂试炼",
            MinBudget: 1,
            MaxBudget: 1,
            MaxTotalStrength: 1,
            SearchSeconds: 2,
            RespawnSeconds: 2,
            PlayerRespawnSeconds: 10,
            RandomSpawns: [new CombatSpawnDefinition(monster.Id, 1, 1)],
            EliteEnemyIds: [],
            BossEnemyIds: [],
            BattlesPerBoss: 0);
        var action = new ActionDefinition(
            new ActionId("combat.round45-freeze"),
            "归寂试炼",
            ActionKind.Combat,
            0,
            new Dictionary<ItemId, double>(),
            [],
            null,
            false,
            ActionExecutionKind.CombatEncounter,
            encounter.Id);

        var actions = new ActionCatalog(embedded.Actions.All.Append(action));
        var monsters = new Dictionary<string, CombatMonsterDefinition>(embedded.CombatMonsters, StringComparer.Ordinal)
        {
            [monster.Id] = monster,
        };
        var encounters = new Dictionary<string, CombatEncounterDefinition>(embedded.CombatEncounters, StringComparer.Ordinal)
        {
            [encounter.Id] = encounter,
        };
        var catalog = new GameDataCatalog(
            contentVersion: embedded.ContentVersion,
            fingerprint: $"{embedded.Fingerprint}-r45",
            actions: actions,
            items: embedded.Items,
            maps: embedded.Maps,
            encounters: embedded.Encounters,
            monsters: embedded.Monsters,
            rawItems: embedded.RawItems,
            rawEquipments: embedded.RawEquipments,
            combatMonsters: monsters,
            combatEncounters: encounters,
            worldGraph: embedded.WorldGraph,
            baseAttributes: embedded.BaseAttributes,
            expectedAttributes: embedded.ExpectedAttributes,
            abilities: embedded.Abilities,
            duel: embedded.Duel,
            realmProgression: embedded.RealmProgression,
            buildings: embedded.Buildings,
            shopOffers: embedded.ShopOffers,
            marketReferencePrice: embedded.MarketReferencePrice,
            marketBailout: embedded.MarketBailout,
            rawDungeons: embedded.RawDungeons,
            dungeons: embedded.Dungeons);
        return (catalog, action);
    }

    private static AdapterFixture CreateAdapterFixture(
        GameDataCatalog catalog,
        Guid playerId,
        Guid accountId,
        Action<PlayerAggregate>? configure = null)
    {
        var aggregate = PlayerAggregate.Create(new PlayerId(playerId), new AccountId(accountId), "天劫门禁修士", Baseline, catalog.Fingerprint);
        aggregate.SkipTutorial();
        configure?.Invoke(aggregate);
        aggregate.SetPresence(PresenceState.Offline, Baseline);
        var initialState = aggregate.ExportState();
        var sections = new InMemorySections(ToBundle(initialState));
        var assets = new InMemoryAssets();
        var economy = new InMemoryEconomy(sections, assets);
        var clock = TestSimulationClock.Fixed(Baseline);
        var ecs = new EcsGameRuntime(catalog, Baseline);
        var adapter = new EcsPlayerRuntimeAdapter(
            ecs,
            sections,
            assets,
            economy,
            catalog,
            NullLogger<EcsPlayerRuntimeAdapter>.Instance,
            clock,
            simulationTransactionIdentity: new DeterministicSimulationTransactionIdentity());
        return new AdapterFixture(adapter, ecs);
    }

    private static PlayerStateBundle ToBundle(PlayerAggregateState state)
    {
        var writes = SectionCodec.EncodeAggregateFull(state, state.LastSimulatedAt);
        var sections = writes.ToDictionary(write => write.SectionKind, ToStored, StringComparer.Ordinal);
        return new PlayerStateBundle(
            new PlayerIdentity(state.PlayerId.Value, state.AccountId.Value, state.DisplayName, state.CreatedAt),
            new PlayerStateHead(
                state.PlayerId.Value,
                state.StateVersion,
                SectionCodec.CurrentSchemaVersion,
                state.LastSimulatedAt,
                state.GameDataFingerprint,
                SectionCodec.ComputeHeadChecksum(sections.Values),
                state.LastSimulatedAt),
            sections,
            []);
    }

    private static StoredSection ToStored(SectionWrite write)
        => new(
            write.PlayerId,
            write.SectionKind,
            write.StateVersion,
            write.SchemaVersion,
            write.Codec,
            write.Payload.ToArray(),
            write.RawBytes,
            write.Checksum,
            write.UpdatedAt);

    private sealed class AdapterFixture(EcsPlayerRuntimeAdapter adapter, EcsGameRuntime ecs) : IAsyncDisposable
    {
        public EcsPlayerRuntimeAdapter Adapter => adapter;

        public async ValueTask DisposeAsync()
        {
            await adapter.DisposeAsync();
            ecs.Dispose();
        }
    }

    private sealed class InMemorySections(PlayerStateBundle initial) : IPlayerStateRepository
    {
        private readonly object _sync = new();
        private readonly Dictionary<Guid, PlayerStateBundle> _bundles = new() { [initial.Identity.PlayerId] = initial };

        public ValueTask<PlayerStateBundle?> LoadAsync(Guid playerId, CancellationToken cancellationToken = default)
        {
            lock (_sync) return ValueTask.FromResult(_bundles.GetValueOrDefault(playerId));
        }

        public ValueTask EnqueueSectionsAsync(IReadOnlyCollection<SectionWrite> sections, CancellationToken cancellationToken = default)
        {
            lock (_sync)
            {
                if (sections.Count == 0) return ValueTask.CompletedTask;
                var first = sections.First();
                var bundle = _bundles[first.PlayerId];
                var values = bundle.Sections.ToDictionary(pair => pair.Key, pair => pair.Value, StringComparer.Ordinal);
                foreach (var write in sections) values[write.SectionKind] = ToStored(write);
                _bundles[first.PlayerId] = bundle with
                {
                    Head = new PlayerStateHead(
                        first.PlayerId,
                        sections.Max(section => section.StateVersion),
                        first.SchemaVersion,
                        sections.Max(section => section.LastSimulatedAt ?? first.UpdatedAt),
                        first.GameDataFingerprint,
                        SectionCodec.ComputeHeadChecksum(values.Values),
                        first.UpdatedAt),
                    Sections = values,
                };
            }
            return ValueTask.CompletedTask;
        }

        public ValueTask EnqueueSectionsAsync(
            IReadOnlyCollection<SectionWrite> writes,
            IReadOnlyCollection<CommandReceipt> receipts,
            CancellationToken cancellationToken = default)
            => EnqueueSectionsAsync(writes, cancellationToken);

        public ValueTask<FlushBatchResult> FlushPendingAsync(int maxRows, TimeSpan lease, CancellationToken cancellationToken = default)
            => ValueTask.FromResult(new FlushBatchResult(0, 0, 0, TimeSpan.Zero));
    }

    private sealed class InMemoryAssets : IAssetBalanceRepository
    {
        private readonly ConcurrentDictionary<(Guid, string, string), AssetBalanceRecord> _rows = new();

        public ValueTask<IReadOnlyList<AssetBalanceRecord>> LoadBalancesAsync(Guid playerId, CancellationToken cancellationToken = default)
            => ValueTask.FromResult(ReadBalances(playerId));

        public IReadOnlyList<AssetBalanceRecord> ReadBalances(Guid playerId)
            => _rows.Values.Where(v => v.PlayerId == playerId).ToArray();

        public void Apply(IEnumerable<Server.Clean.AssetDelta> deltas)
        {
            foreach (var delta in deltas)
            {
                var key = (delta.PlayerId, delta.AssetId, delta.Variant);
                var old = _rows.TryGetValue(key, out var value)
                    ? value
                    : new AssetBalanceRecord(delta.PlayerId, delta.AssetId, delta.Variant, 0, 0);
                _rows[key] = old with { Quantity = old.Quantity + delta.Delta, Version = old.Version + 1 };
            }
        }
    }

    private sealed class InMemoryEconomy(InMemorySections sections, InMemoryAssets assets) : IEconomyTransactionStore
    {
        private readonly ConcurrentDictionary<string, EconomyTransactionResult> _committed = new();

        public ValueTask<EconomyTransactionResult?> FindCommittedAsync(EconomyTransactionRequest request, CancellationToken cancellationToken = default)
        {
            var found = _committed.TryGetValue(request.IdempotencyKey, out var result)
                ? result with { AlreadyCommitted = true }
                : null;
            return ValueTask.FromResult(found);
        }

        public async ValueTask<EconomyTransactionResult> CommitAsync(EconomyTransactionRequest request, CancellationToken cancellationToken = default)
        {
            if (_committed.TryGetValue(request.IdempotencyKey, out var prev))
                return prev with { AlreadyCommitted = true };
            if (request.Sections is not null || request.Receipts is not null)
                await sections.EnqueueSectionsAsync(request.Sections ?? [], request.Receipts ?? [], cancellationToken);
            assets.Apply(request.Deltas);
            var result = new EconomyTransactionResult(
                request.TransactionId,
                request.IdempotencyKey,
                true,
                false,
                DateTimeOffset.UtcNow,
                request.ResultPayload,
                assets.ReadBalances(request.ActorId));
            _committed[request.IdempotencyKey] = result;
            return result;
        }
    }
}

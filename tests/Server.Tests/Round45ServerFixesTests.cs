using System.Collections.Concurrent;
using System.Reflection;
using DaoHua.Ecs;
using Domain.Combat;
using Domain.Common;
using Domain.Economy;
using Domain.GameData;
using Domain.Persistence;
using Domain.Player;
using Domain.Simulation;
using Domain.Social;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;
using Protocol;
using Server;
using Server.Clean;
using Server.Clean.Social;
using Xunit;

namespace Server.Tests;

/// <summary>
/// 第 45 轮服务端非 PG 纯内存回归单测：
/// 1. 处于 <see cref="ActionExecutionKind.Tribulation"/> 渡劫中的玩家（含内存已装载态与离线分段回查态）调用 <see cref="SocialRuntime"/> 建队、入队、受邀、邀人与匹配均返回 <see cref="SocialFailure.InTribulation"/>（协议错误码 <c>IN_TRIBULATION</c>）；
/// 2. 冷恢复处于 <c>FreezeUnitClock</c> 时间冻结快照中的玩家推进离线窗口时，不会偷发瞬回消耗品（如回元散）。
/// </summary>
public sealed class Round45ServerFixesTests
{
    private static readonly DateTimeOffset Baseline = new(2026, 12, 14, 2, 0, 0, TimeSpan.Zero);

    /// <summary>
    /// 验证处于 <see cref="ActionExecutionKind.Tribulation"/> 的玩家调用 <see cref="SocialRuntime"/> 执行建队、入队、接受邀请、发起邀请及寻求匹配时，
    /// 一律返回 <see cref="SocialFailure.InTribulation"/>；同时当受邀目标处于离线分段中的渡劫状态时亦拒绝邀请。
    /// </summary>
    [Fact]
    public async Task SocialRuntime_PartyOperations_WhenPlayerInTribulation_ReturnInTribulation()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var defaultNodeId = catalog.WorldGraph.Nodes.First().Id;
        var loadedTribPlayerId = Guid.Parse("45100000-0000-4000-8000-000000000001");
        var unloadedTribPlayerId = Guid.Parse("45100000-0000-4000-8000-000000000002");
        var normalLeaderId = Guid.Parse("45100000-0000-4000-8000-000000000003");
        var existingPartyId = Guid.Parse("45100000-0000-4000-8000-000000000099");

        static PlayerAggregate CreateTribulationAggregate(Guid pid, string name, GameDataCatalog data)
        {
            var agg = PlayerAggregate.Create(new PlayerId(pid), AccountId.New(), name, Baseline, data.Fingerprint);
            agg.SkipTutorial();
            agg.Progression.RealmLevel = JindanRules.JindanRealmLevel;
            PlayerAttributeResolver.Apply(agg, data);
            agg.Enqueue(new ActionIntent(new ActionId("combat.jindan-tribulation"), 1, TargetItemId: JindanRules.PathQisha), Baseline, data.Actions);
            return agg;
        }

        var loadedTribAgg = CreateTribulationAggregate(loadedTribPlayerId, "在线渡劫者", catalog);
        var unloadedTribAgg = CreateTribulationAggregate(unloadedTribPlayerId, "离线渡劫者", catalog);
        var normalLeaderAgg = PlayerAggregate.Create(new PlayerId(normalLeaderId), AccountId.New(), "寻常队长", Baseline, catalog.Fingerprint);
        normalLeaderAgg.SkipTutorial();

        var loadedTribState = loadedTribAgg.ExportState();
        var loadedSnapshot = new PlayerRuntimeSnapshot(
            loadedTribPlayerId,
            loadedTribState.AccountId.Value.ToString("D"),
            loadedTribState.DisplayName,
            loadedTribState.StateVersion,
            loadedTribState.LastSimulatedAt,
            loadedTribState,
            loadedTribState.Actions.Count,
            []);

        var normalState = normalLeaderAgg.ExportState();
        var normalSnapshot = new PlayerRuntimeSnapshot(
            normalLeaderId,
            normalState.AccountId.Value.ToString("D"),
            normalState.DisplayName,
            normalState.StateVersion,
            normalState.LastSimulatedAt,
            normalState,
            normalState.Actions.Count,
            []);

        var playerRuntime = LoadedSnapshotPlayerRuntimeProxy.Create(new Dictionary<Guid, PlayerRuntimeSnapshot>
        {
            [loadedTribPlayerId] = loadedSnapshot,
            [normalLeaderId] = normalSnapshot,
        });
        var sections = new InMemoryBundleSections(new Dictionary<Guid, PlayerStateBundle>
        {
            [unloadedTribPlayerId] = ToBundle(unloadedTribAgg.ExportState()),
        });
        var socialRepo = PartySocialRepoProxy.Create(existingPartyId, normalLeaderId, defaultNodeId);

        var presence = new OnlinePresenceRegistry();
        await presence.RegisterAsync(loadedTribPlayerId, "在线渡劫者", defaultNodeId);
        await presence.RegisterAsync(normalLeaderId, "寻常队长", defaultNodeId);

        var valuation = new PartyValuationService(playerRuntime.Proxy, null!, null, catalog);
        await using var unusedSource = NpgsqlDataSource.Create("Host=127.0.0.1;Database=unused_round45_social;Pooling=false");
        var chat = new ChatRuntime(new PostgresChatRepository(unusedSource), socialRepo.Proxy, presence);
        var clock = TestSimulationClock.Fixed(Baseline);

        var social = new SocialRuntime(
            socialRepo.Proxy,
            presence,
            valuation,
            chat,
            catalog,
            NullLogger<SocialRuntime>.Instance,
            players: playerRuntime.Proxy,
            simulationClock: clock,
            sections: sections);

        // 1) 在线渡劫玩家创建队伍 -> InTribulation
        var createOutcome = await social.ApplyAsync(
            loadedTribPlayerId,
            new SocialActionDto(Guid.NewGuid().ToString("D"), SocialActions.PartyCreate));
        Assert.Equal(SocialFailure.InTribulation, createOutcome.Failure);

        // 2) 在线渡劫玩家加入队伍 -> InTribulation
        var joinOutcome = await social.ApplyAsync(
            loadedTribPlayerId,
            new SocialActionDto(Guid.NewGuid().ToString("D"), SocialActions.PartyJoin, PartyId: existingPartyId.ToString("D")));
        Assert.Equal(SocialFailure.InTribulation, joinOutcome.Failure);

        // 3) 在线渡劫玩家接受入队邀请 -> InTribulation
        var acceptOutcome = await social.ApplyAsync(
            loadedTribPlayerId,
            new SocialActionDto(Guid.NewGuid().ToString("D"), SocialActions.PartyAccept));
        Assert.Equal(SocialFailure.InTribulation, acceptOutcome.Failure);

        // 4) 在线渡劫玩家发起组队匹配 -> InTribulation
        var seekOutcome = await social.ApplyAsync(
            loadedTribPlayerId,
            new SocialActionDto(Guid.NewGuid().ToString("D"), SocialActions.PartyMatchSet));
        Assert.Equal(SocialFailure.InTribulation, seekOutcome.Failure);

        // 5) 寻常队长邀请离线分段中处于渡劫状态的玩家 -> InTribulation
        var inviteOfflineTribOutcome = await social.ApplyAsync(
            normalLeaderId,
            new SocialActionDto(
                Guid.NewGuid().ToString("D"),
                SocialActions.PartyInvite,
                TargetPlayerId: unloadedTribPlayerId.ToString("D")));
        Assert.Equal(SocialFailure.InTribulation, inviteOfflineTribOutcome.Failure);

        // 6) 离线分段渡劫玩家直接请求入队 -> InTribulation
        var offlineJoinOutcome = await social.ApplyAsync(
            unloadedTribPlayerId,
            new SocialActionDto(Guid.NewGuid().ToString("D"), SocialActions.PartyJoin, PartyId: existingPartyId.ToString("D")));
        Assert.Equal(SocialFailure.InTribulation, offlineJoinOutcome.Failure);
    }

    /// <summary>
    /// 验证冷恢复（<c>liveBattle == null</c> 从持久化分段重新装载并补算）时：
    /// 若快照中玩家处于 <c>FreezeUnitClock</c> 时间冻结窗口内且血量低于 70%，不会偷发瞬回消耗品（回元散）；
    /// 对照组未冻结快照在同等冷恢复窗口下正常消耗 1 份回元散并回血。
    /// </summary>
    [Fact]
    public async Task ColdRecovery_WhenSnapshotPlayerIsTimeFrozen_DoesNotSpendInstantHealConsumable()
    {
        var catalog = BuildSandbagCatalog(out var combatAction);
        var potionId = new ItemId("item.huiyuan-powder");

        async Task<(double RemainingStock, double FinalHp, double InitialHp)> RunColdCatchupAsync(bool frozen)
        {
            var playerId = Guid.NewGuid();
            var agg = PlayerAggregate.Create(new PlayerId(playerId), AccountId.New(), frozen ? "冻结冷恢复" : "常态冷恢复", Baseline, catalog.Fingerprint);
            agg.SkipTutorial();
            agg.Progression.RealmLevel = 30;
            PlayerAttributeResolver.Apply(agg, catalog);
            var lowHp = Math.Floor(agg.Resources.MaxHitpoints * 0.40);
            agg.Resources.Hitpoints = lowHp;
            agg.Resources.Manapoints = agg.Resources.MaxManapoints;
            agg.ConfigureAutoUse(AutoUseBar.Combat, 0, potionId.Value, 1, true, AutoUseSlotState.SlotGroupPotion);

            var head = agg.Enqueue(new ActionIntent(combatAction.Id, RepeatCount: -1), Baseline, catalog.Actions);
            IReadOnlyList<CombatBuffState>? buffs = frozen
                ?
                [
                    new CombatBuffState(
                        CombatDebuffRules.GuijiBuffId,
                        ExpiresAtSeconds: 4.0,
                        Stacks: 1,
                        Name: "归寂",
                        Effects: [new BuffEffect(BuffEffectChannel.FreezeUnitClock, 1.0)])
                ]
                : null;

            head.Expedition = new CombatExpeditionState(
                EncounterId: combatAction.CombatEncounterId!,
                Phase: CombatExpeditionPhase.Combat,
                PhaseElapsedSeconds: 0,
                PhaseDurationSeconds: 0,
                Seed: 45_102L,
                BattleElapsedSeconds: 1.0,
                PlayerHitpoints: lowHp,
                PlayerManapoints: agg.Resources.MaxManapoints,
                PlayerNextAttackAtSeconds: 100.0,
                PlayerAttackCount: 0,
                PlayerThreat: 0,
                Outcome: CombatOutcome.Running,
                WaveNumber: 1,
                Enemies:
                [
                    new ExpeditionEnemyState(
                        "enemy.round45-server-sandbag",
                        new CombatantSnapshot(1_000_000d, 0, 100.0, 0, 0),
                        null,
                        0)
                ])
            {
                IsPinned = true,
                OriginNodeId = agg.World.NodeId,
                PlayerState = new CombatantSnapshot(
                    lowHp,
                    agg.Resources.MaxManapoints,
                    100.0,
                    0,
                    0)
                {
                    Buffs = buffs,
                },
            };
            agg.SetPresence(PresenceState.Offline, Baseline);

            var sections = new InMemoryBundleSections(new Dictionary<Guid, PlayerStateBundle>
            {
                [playerId] = ToBundle(agg.ExportState()),
            });
            var assets = new InMemoryAssetStore(
                new AssetBalanceRecord(playerId, potionId.Value, string.Empty, 5, 1));
            var economy = new InMemoryEconomyStore(sections, assets);
            // 冷恢复推进 1.5s（BattleElapsed: 1.0s -> 2.5s，不跨越 5s 自然回复点且仍在 4.0s 归寂冻结期内）
            var clock = TestSimulationClock.Fixed(Baseline.AddSeconds(1.5));
            using var ecs = new EcsGameRuntime(catalog, Baseline);
            await using var adapter = new EcsPlayerRuntimeAdapter(
                ecs,
                sections,
                assets,
                economy,
                catalog,
                NullLogger<EcsPlayerRuntimeAdapter>.Instance,
                clock,
                simulationTransactionIdentity: new DeterministicSimulationTransactionIdentity());

            var loaded = await adapter.LoadAsync(playerId);
            var stock = loaded.Assets.Single(a => a.AssetId == potionId.Value).Quantity;
            return (stock, loaded.State.Combat.Hitpoints, lowHp);
        }

        var frozenRun = await RunColdCatchupAsync(frozen: true);
        var normalRun = await RunColdCatchupAsync(frozen: false);

        // 冻结快照冷恢复：回元散 1 颗未扣（仍为 5），血量维持原值
        Assert.Equal(5d, frozenRun.RemainingStock, 6);
        Assert.Equal(frozenRun.InitialHp, frozenRun.FinalHp, 6);

        // 未冻结对照组：冷恢复立刻触发回元散（库存 5 -> 4），血量回升
        Assert.Equal(4d, normalRun.RemainingStock, 6);
        Assert.True(normalRun.FinalHp > normalRun.InitialHp);
    }

    private static GameDataCatalog BuildSandbagCatalog(out ActionDefinition action)
    {
        var embedded = GameDataCatalog.LoadEmbedded();
        var monster = new CombatMonsterDefinition(
            "enemy.round45-server-sandbag",
            "冷恢复木桩",
            1,
            1,
            CombatMonsterRank.Minion,
            CombatantStats.Create(1_000_000d, 0, 0, 100, accuracy: 1, evasion: 0),
            [],
            []);
        var encounter = new CombatEncounterDefinition(
            Id: "encounter.round45-server-freeze",
            Name: "冷恢复试炼",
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
        action = new ActionDefinition(
            new ActionId("combat.round45-server-freeze"),
            "冷恢复试炼",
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
        return new GameDataCatalog(
            contentVersion: embedded.ContentVersion,
            fingerprint: $"{embedded.Fingerprint}-r45s",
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

    internal class LoadedSnapshotPlayerRuntimeProxy : DispatchProxy
    {
        private Dictionary<Guid, PlayerRuntimeSnapshot> _loaded = [];
        public IPlayerRuntime Proxy { get; private set; } = null!;

        public static LoadedSnapshotPlayerRuntimeProxy Create(Dictionary<Guid, PlayerRuntimeSnapshot> loaded)
        {
            var proxy = Create<IPlayerRuntime, LoadedSnapshotPlayerRuntimeProxy>();
            var impl = (LoadedSnapshotPlayerRuntimeProxy)(object)proxy;
            impl.Proxy = proxy;
            impl._loaded = loaded;
            return impl;
        }

        protected override object? Invoke(MethodInfo? targetMethod, object?[]? args)
        {
            return targetMethod?.Name switch
            {
                nameof(IPlayerRuntime.TryGetLoaded) => _loaded.GetValueOrDefault((Guid)args![0]!),
                _ => throw new NotSupportedException($"未桩化的 IPlayerRuntime 方法: {targetMethod?.Name}"),
            };
        }
    }

    internal class PartySocialRepoProxy : DispatchProxy
    {
        private Guid _partyId;
        private Guid _leaderId;
        private string _nodeId = string.Empty;
        public ISocialRepository Proxy { get; private set; } = null!;

        public static PartySocialRepoProxy Create(Guid partyId, Guid leaderId, string nodeId)
        {
            var proxy = Create<ISocialRepository, PartySocialRepoProxy>();
            var impl = (PartySocialRepoProxy)(object)proxy;
            impl.Proxy = proxy;
            impl._partyId = partyId;
            impl._leaderId = leaderId;
            impl._nodeId = nodeId;
            return impl;
        }

        protected override object? Invoke(MethodInfo? targetMethod, object?[]? args)
        {
            return targetMethod?.Name switch
            {
                nameof(ISocialRepository.GetPartyIdAsync) =>
                    ValueTask.FromResult<Guid?>((Guid)args![0]! == _leaderId ? _partyId : null),
                nameof(ISocialRepository.GetPartyAsync) =>
                    ValueTask.FromResult<PartyRecord?>(
                        (Guid)args![0]! == _partyId
                            ? new PartyRecord(
                                _partyId,
                                _leaderId,
                                new PartyProfileRecord("试炼小队", "any", _nodeId, 0, true, false),
                                Baseline,
                                [new PartyMemberRecord(_leaderId, "寻常队长")],
                                OpenSlots: 4)
                            : null),
                nameof(ISocialRepository.IsActiveHumanPlayerAsync) => ValueTask.FromResult(true),
                nameof(ISocialRepository.LoadStateSnapshotAsync) =>
                    ValueTask.FromResult(new SocialStateSnapshot([], [], [], null, null, null)),
                nameof(ISocialRepository.ListPublicPartiesAsync) =>
                    ValueTask.FromResult<IReadOnlyList<PartyRecord>>([]),
                nameof(ISocialRepository.ListFriendsAsync) =>
                    ValueTask.FromResult<IReadOnlyList<FriendRecord>>([]),
                nameof(ISocialRepository.GetPartySeekerAsync) =>
                    ValueTask.FromResult<PartySeekerRecord?>(null),
                nameof(ISocialRepository.GetActivePartySessionAsync) =>
                    ValueTask.FromResult<PartySessionRecord?>(null),
                _ => throw new NotSupportedException($"未桩化的 ISocialRepository 方法: {targetMethod?.Name}"),
            };
        }
    }

    private sealed class InMemoryBundleSections(Dictionary<Guid, PlayerStateBundle> initial) : IPlayerStateRepository
    {
        private readonly object _sync = new();
        private readonly Dictionary<Guid, PlayerStateBundle> _bundles = new(initial);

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
                var values = bundle.Sections.ToDictionary(p => p.Key, p => p.Value, StringComparer.Ordinal);
                foreach (var write in sections) values[write.SectionKind] = ToStored(write);
                _bundles[first.PlayerId] = bundle with
                {
                    Head = new PlayerStateHead(
                        first.PlayerId,
                        sections.Max(s => s.StateVersion),
                        first.SchemaVersion,
                        sections.Max(s => s.LastSimulatedAt ?? first.UpdatedAt),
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

    private sealed class InMemoryAssetStore(params AssetBalanceRecord[] initial) : IAssetBalanceRepository
    {
        private readonly ConcurrentDictionary<(Guid, string, string), AssetBalanceRecord> _rows = new(
            initial.ToDictionary(v => (v.PlayerId, v.AssetId, v.Variant)));

        public ValueTask<IReadOnlyList<AssetBalanceRecord>> LoadBalancesAsync(Guid playerId, CancellationToken cancellationToken = default)
            => ValueTask.FromResult(ReadBalances(playerId));

        public IReadOnlyList<AssetBalanceRecord> ReadBalances(Guid playerId)
            => _rows.Values.Where(v => v.PlayerId == playerId).ToArray();

        public void Apply(IEnumerable<Server.Clean.AssetDelta> deltas)
        {
            foreach (var d in deltas)
            {
                var key = (d.PlayerId, d.AssetId, d.Variant);
                var old = _rows.TryGetValue(key, out var val)
                    ? val
                    : new AssetBalanceRecord(d.PlayerId, d.AssetId, d.Variant, 0, 0);
                _rows[key] = old with { Quantity = old.Quantity + d.Delta, Version = old.Version + 1 };
            }
        }
    }

    private sealed class InMemoryEconomyStore(InMemoryBundleSections sections, InMemoryAssetStore assets) : IEconomyTransactionStore
    {
        private readonly ConcurrentDictionary<string, EconomyTransactionResult> _committed = new();

        public ValueTask<EconomyTransactionResult?> FindCommittedAsync(EconomyTransactionRequest request, CancellationToken cancellationToken = default)
        {
            var hit = _committed.TryGetValue(request.IdempotencyKey, out var res)
                ? res with { AlreadyCommitted = true }
                : null;
            return ValueTask.FromResult(hit);
        }

        public async ValueTask<EconomyTransactionResult> CommitAsync(EconomyTransactionRequest request, CancellationToken cancellationToken = default)
        {
            if (_committed.TryGetValue(request.IdempotencyKey, out var prev))
                return prev with { AlreadyCommitted = true };
            if (request.Sections is not null || request.Receipts is not null)
                await sections.EnqueueSectionsAsync(request.Sections ?? [], request.Receipts ?? [], cancellationToken);
            assets.Apply(request.Deltas);
            var res = new EconomyTransactionResult(
                request.TransactionId,
                request.IdempotencyKey,
                true,
                false,
                Baseline,
                request.ResultPayload,
                assets.ReadBalances(request.ActorId));
            _committed[request.IdempotencyKey] = res;
            return res;
        }
    }
}

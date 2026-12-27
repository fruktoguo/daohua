using System.Collections.Concurrent;
using Domain.Combat;
using Domain.Common;
using Domain.Economy;
using Domain.GameData;
using Domain.Player;
using Domain.Simulation;
using Domain.World;
using YuoCore.Ecs;
using YuoCore.Runtime;

namespace DaoHua.Ecs;

/// <summary>
/// ECS 游戏运行时的分片路由。默认一个分片以保持现有公开 API；压测可固定配置多个
/// World/Fiber，每名玩家在进程生命周期内由稳定 PlayerId 哈希到一个分片。
/// </summary>
public sealed class EcsGameRuntime : IAsyncDisposable, IDisposable
{
    private readonly IReadOnlyList<EcsWorldShard> _shards;
    private readonly ConcurrentDictionary<Guid, int> _playerShards = new();
    private readonly bool _ownsCloseSystemTryLease;
    private int _disposed;

    /// <summary>构造分片路由运行时：创建 shardCount 个独立 World/Fiber 分片并接管进程级 System 异常开关。</summary>
    /// <param name="gameData">配表目录；缺省使用内置 BuiltIn 目录。</param>
    /// <param name="startAt">世界时钟起点；缺省 UnixEpoch，各分片 EcsClockComponent 由此起算。</param>
    /// <param name="shardCount">分片数量（1..64）；每名玩家按稳定哈希在进程生命周期内固定路由。</param>
    /// <param name="duelAdvance">斗法推进选项；由持有撮合运行时的主服启用，独立补算与 ComputeNode 传 null。</param>
    public EcsGameRuntime(GameDataCatalog? gameData = null, DateTimeOffset? startAt = null, int shardCount = 1,
        DuelAdvanceOptions? duelAdvance = null)
    {
        if (shardCount is < 1 or > 64) throw new ArgumentOutOfRangeException(nameof(shardCount), "ECS shard 数量必须在 1..64。");
        GameData = gameData ?? GameDataCatalog.BuiltIn;
        StartAt = startAt ?? DateTimeOffset.UnixEpoch;
        // 业务运行时不允许 YuoCore 把 System 异常隔离成成功请求；所有分片及并行运行时共用进程级
        // 租约计数，只有在最后一个运行时销毁后才恢复初值（总纲 §15）。
        if (Environment.GetEnvironmentVariable("DAOHUA_ECS_CLOSE_SYS_TRY") != "0")
        {
            EcsWorldShard.EnterCloseSystemTry();
            _ownsCloseSystemTryLease = true;
        }
        else
        {
            YuoWorld.CloseSystemTry = false;
        }
        var shards = new List<EcsWorldShard>(shardCount);
        try
        {
            for (var index = 0; index < shardCount; index++)
                shards.Add(new EcsWorldShard(GameData, StartAt, $"daohua-ecs-shard-{index}", index == 0, ownCloseSystemTry: false, duelAdvance));
            _shards = shards;
        }
        catch
        {
            foreach (var shard in shards) shard.Dispose();
            if (_ownsCloseSystemTryLease) EcsWorldShard.ExitCloseSystemTry();
            throw;
        }
    }

    /// <summary>本运行时全部分片共享的配表目录。</summary>
    public GameDataCatalog GameData { get; }
    /// <summary>世界时钟起点（构造参数，缺省 UnixEpoch）。</summary>
    public DateTimeOffset StartAt { get; }
    /// <summary>分片数量（构造时固定）。</summary>
    public int ShardCount => _shards.Count;

    /// <summary>单分片兼容入口；多分片业务必须按玩家使用 GetWorld。</summary>
    public YuoWorld World => _shards[0].World;

    /// <summary>单分片兼容入口；多分片业务必须按玩家使用 GetFiber。</summary>
    public YuoFiber Fiber => _shards[0].Fiber;

    /// <summary>全部分片已加载的玩家实体总数。</summary>
    public int PlayerCount => _shards.Sum(shard => shard.PlayerCount);
    /// <summary>兼容入口分片（0 号）的地图节点实体数；各分片节点集由同一配表构建，数量一致。</summary>
    public int MapNodeCount => _shards[0].MapNodeCount;

    /// <summary>按节点 ID 解析长期存在的地图节点实体（单分片入口；多分片各 shard 持有自己的节点实体集）。</summary>
    public long? GetMapNodeEntityId(string nodeId) => _shards[0].GetMapNodeEntityId(nodeId);

    /// <summary>把已选双方的冻结镜像投到发起方分片；回放数据返回前已释放临时 ECS 实体。</summary>
    internal ValueTask<DuelScript> ResolveSelectedDuelAsync(Guid initiatorId,
        IReadOnlyList<DuelCombatant> initiatorSide, IReadOnlyList<DuelCombatant> defenderSide, long seed)
        => _shards[ShardIndex(initiatorId)].ResolveSelectedDuelAsync(initiatorId, initiatorSide, defenderSide, seed);

    /// <summary>在隔离 Fiber 推演竞技场小局，不要求玩家在线。时间均为战斗秒，发起方为 a。</summary>
    public DuelScript ResolveArena(DuelCombatant a, DuelCombatant b, long seed,
        DuelCombatant? yuanshenA = null, DuelCombatant? yuanshenB = null)
        => DuelScriptEngine.Resolve(ArenaBattle.Side(a, yuanshenA), ArenaBattle.Side(b, yuanshenB), seed,
            GameData.Duel with { MaxDuelSeconds = ArenaBattle.Duration }, GameData, arena: true);

    /// <summary>按玩家路由取其所在分片的 World；未加载玩家抛异常。</summary>
    public YuoWorld GetWorld(Guid playerId) => GetShard(playerId).World;
    /// <summary>按玩家路由取其所在分片的 Fiber；未加载玩家抛异常。</summary>
    public YuoFiber GetFiber(Guid playerId) => GetShard(playerId).Fiber;

    /// <summary>把宿主侧公共建筑不可变投影写入玩家世界分段；实际变化推进版本并标脏 World。</summary>
    public bool ApplyNodeBuildingProjection(Guid playerId, EcsNodeBuildingProjection projection, DateTimeOffset now)
        => GetShard(playerId).ApplyNodeBuildingProjection(playerId, projection, now);

    /// <summary>取出并清空该玩家的模拟事件缓冲；顺序与领域原语和战斗边界的产生顺序一致。</summary>
    public IReadOnlyList<SimulationEvent> DrainSimulationEvents(Guid playerId)
        => GetShard(playerId).DrainSimulationEvents(playerId);

    /// <summary>取出该玩家最近一次推进的完整结果（宿主按原始增量原序提交经济事务）；无待消费结果返回 null。</summary>
    public SimulationResult? DrainSimulationResult(Guid playerId)
        => GetShard(playerId).DrainSimulationResult(playerId);

    /// <summary>读取该玩家当前待持久化的分段集合。</summary>
    public PlayerSectionKind[] GetDirtySections(Guid playerId)
        => GetShard(playerId).GetDirtySections(playerId);

    /// <summary>读取分段脏流水号快照；宿主以「前后差集」判定本次请求实际触及的分段。</summary>
    public IReadOnlyDictionary<PlayerSectionKind, long> GetDirtyMarks(Guid playerId)
        => GetShard(playerId).GetDirtyMarks(playerId);

    /// <summary>读取玩家当前聚合状态版本：供宿主以 O(1) 成本探测提交路径内的版本推进，避免全量快照重导出。</summary>
    public long GetStateVersion(Guid playerId)
        => GetShard(playerId).GetStateVersion(playerId);

    /// <summary>把指定分段加入该玩家的待持久化集合。</summary>
    public void MarkDirty(Guid playerId, PlayerSectionKind section)
        => GetShard(playerId).MarkDirty(playerId, section);

    /// <summary>宿主刷盘成功后从待持久化集合移除已确认分段。</summary>
    public void AcknowledgeDirtySections(Guid playerId, IEnumerable<PlayerSectionKind> sections)
        => GetShard(playerId).AcknowledgeDirtySections(playerId, sections);

    /// <summary>持久化事务失败时恢复请求前的脏分段集合，避免旧脏段在恢复组件后丢失。</summary>
    public void RestoreDirtySections(Guid playerId, IEnumerable<PlayerSectionKind> sections,
        IReadOnlyDictionary<PlayerSectionKind, long>? dirtyMarks = null)
        => GetShard(playerId).RestoreDirtySections(playerId, sections, dirtyMarks);

    /// <summary>原子捕获玩家脏分段集合与脏流水号快照。</summary>
    public PlayerDirtyCheckpoint CaptureDirtyCheckpoint(Guid playerId)
        => GetShard(playerId).CaptureDirtyCheckpoint(playerId);

    /// <summary>回滚恢复玩家脏分段集合与脏流水号快照。</summary>
    public void RestoreDirtyCheckpoint(Guid playerId, PlayerDirtyCheckpoint checkpoint)
        => GetShard(playerId).RestoreDirtyCheckpoint(playerId, checkpoint);

    /// <summary>以数据库提交回执的余额为准覆写资产组件；不重建其它玩家组件。</summary>
    public void SyncAssetBalances(Guid playerId, IReadOnlyCollection<AssetBalance> balances)
        => GetShard(playerId).SyncAssetBalances(playerId, balances);

    /// <summary>外部来源（市场结算入账等）改动了玩家客户端可见状态：仅推进版本不伪造分段脏。</summary>
    public void MarkExternalStateChanged(Guid playerId)
        => GetShard(playerId).MarkExternalStateChanged(playerId);

    /// <summary>按稳定哈希把玩家路由到分片，持有分片时按完整领域快照创建实体；重复创建同 ID 玩家抛异常。</summary>
    public Guid CreatePlayer(PlayerAggregateState state, IReadOnlyCollection<AssetBalance>? balances = null)
    {
        ObjectDisposedException.ThrowIf(Volatile.Read(ref _disposed) != 0, this);
        ArgumentNullException.ThrowIfNull(state);
        var playerId = state.PlayerId.Value;
        var shardIndex = ShardIndex(playerId);
        var result = _shards[shardIndex].CreatePlayer(state, balances);
        _playerShards[playerId] = shardIndex;
        return result;
    }

    /// <summary>聚合对象重载：导出状态后走状态重载。</summary>
    public Guid CreatePlayer(PlayerAggregate aggregate, IReadOnlyCollection<AssetBalance>? balances = null)
    {
        ArgumentNullException.ThrowIfNull(aggregate);
        return CreatePlayer(aggregate.ExportState(), balances);
    }

    /// <summary>地图节点是每个分片的长期只读投影，返回兼容入口分片的实体 ID。</summary>
    public long CreateMapNode(WorldNode node)
    {
        ObjectDisposedException.ThrowIf(Volatile.Read(ref _disposed) != 0, this);
        ArgumentNullException.ThrowIfNull(node);
        ThrowIfReentrant();
        var first = 0L;
        foreach (var shard in _shards)
        {
            var entityId = shard.CreateMapNode(node);
            if (first == 0) first = entityId;
        }
        return first;
    }

    /// <summary>创建怪物实体；提供父节点实体时落在持有该实体的分片（保持父子同分片），否则建在 0 号分片。</summary>
    public long CreateMonster(string monsterDefinitionId, long? parentNodeEntityId = null)
    {
        ObjectDisposedException.ThrowIf(Volatile.Read(ref _disposed) != 0, this);
        // 父实体在哪个分片，怪物就建在哪个分片；找不到父实体时退回 0 号分片。
        var shard = parentNodeEntityId is { } parent
            ? _shards.FirstOrDefault(candidate => candidate.World.GetEntity(parent) is not null) ?? _shards[0]
            : _shards[0];
        return shard.CreateMonster(monsterDefinitionId, parentNodeEntityId);
    }

    /// <summary>在玩家所在分片创建真实战斗实体（玩家/怪物 Combatant 与长期 Encounter 实体同 World）。</summary>
    public long CreateEncounter(Guid playerId, string encounterId, long seed)
        => GetShard(playerId).CreateEncounter(playerId, encounterId, seed);

    /// <summary>向玩家行动队列按序追加行动；实例 ID 必须显式提供，作为回放与账本对账的确定性输入。</summary>
    public void EnqueueAction(Guid playerId, ActionId actionId, double repeatCount = 1, Guid? actionInstanceId = null)
        => GetShard(playerId).EnqueueAction(playerId, actionId, repeatCount, actionInstanceId);

    /// <summary>按完整行动意图向玩家队列追加行动（支持自定义配方/强化等级等扩展参数）。</summary>
    public void EnqueueActionIntent(Guid playerId, ActionIntent intent, Guid? actionInstanceId = null)
        => GetShard(playerId).EnqueueActionIntent(playerId, intent, actionInstanceId);

    /// <summary>把全部分片按固定顺序推进到 target；分片间暂不并发，避免把调度变化混入结果一致性验证。</summary>
    public ValueTask RunOnceAsync(DateTimeOffset target, CancellationToken cancellationToken = default)
    {
        ObjectDisposedException.ThrowIf(Volatile.Read(ref _disposed) != 0, this);
        return RunAllShardsAsync(target, cancellationToken);
    }

    /// <summary>只推进玩家所在分片，分片之间不共享 Fiber owner gate。</summary>
    public ValueTask RunPlayerOnceAsync(Guid playerId, DateTimeOffset target, CancellationToken cancellationToken = default)
        => GetShard(playerId).RunPlayerOnceAsync(playerId, target, cancellationToken);

    /// <summary>撮合批次内推进已装载玩家；批次会在同一轮为离线挂机寻战者撮合或结束等待。</summary>
    internal ValueTask RunPlayerForDuelBatchAsync(Guid playerId, DateTimeOffset target, CancellationToken cancellationToken)
        => GetShard(playerId).RunPlayerForDuelBatchAsync(playerId, target, cancellationToken);

    /// <summary>正式组队开场，选择会话首成员所属分片；不要求该成员在线或已装载。</summary>
    public ValueTask<(ActionParticipationSessionEngine Engine, IReadOnlyList<ActionParticipationMemberSettlement> Settlements)>
        CreateParticipationAsync(ActionParticipationSpec spec, IReadOnlyList<AssetBalance> wallet,
            CancellationToken cancellationToken = default)
    {
        ObjectDisposedException.ThrowIf(Volatile.Read(ref _disposed) != 0, this);
        return ParticipationShard(spec).RunParticipationOwnedAsync(
            world => ActionParticipationSessionEngine.StartIn(world, spec, GameData, wallet), cancellationToken);
    }

    /// <summary>正式检查点续算：在首成员所属分片恢复、对账并推进，宿主仍负责资产与存储提交。</summary>
    public ValueTask<(ActionParticipationSessionEngine Engine, IReadOnlyList<ActionParticipationMemberSettlement> Settlements)>
        AdvanceParticipationAsync(ActionParticipationSessionDocument document, IReadOnlyList<AssetBalance> wallet,
            DateTimeOffset target, bool ending, CancellationToken cancellationToken = default)
    {
        ObjectDisposedException.ThrowIf(Volatile.Read(ref _disposed) != 0, this);
        return ParticipationShard(document.Spec).RunParticipationOwnedAsync(
            world => ActionParticipationSessionEngine.RestoreAndAdvanceIn(world, document, GameData, wallet, target, ending),
            cancellationToken);
    }

    private EcsWorldShard ParticipationShard(ActionParticipationSpec spec)
    {
        if (spec.Members is not { Count: > 0 } || !Guid.TryParse(spec.Members[0].PlayerId, out var owner))
            throw new DomainException(DomainErrorCode.InvalidArgument, "队伍会话规格无效。");
        return _shards[ShardIndex(owner)];
    }

    /// <summary>继续推进已还原的内存会话；不再次对账已生效的检查点 Buff。</summary>
    public ValueTask<IReadOnlyList<ActionParticipationMemberSettlement>> AdvanceParticipationAsync(
        ActionParticipationSessionEngine engine, DateTimeOffset target, bool ending, CancellationToken cancellationToken = default)
    {
        ObjectDisposedException.ThrowIf(Volatile.Read(ref _disposed) != 0, this);
        return _shards[ShardIndex(engine.OwnerId)].RunParticipationOwnedAsync(
            world => engine.AdvanceIn(world, target, ending), cancellationToken);
    }

    /// <summary>导出玩家当前资产余额字典快照（只读，含本轮尚未提交宿主内存钱包的模拟增量）。</summary>
    public Dictionary<AssetKey, double> GetAssetBalances(Guid playerId)
        => GetShard(playerId).GetAssetBalances(playerId);

    /// <summary>导出玩家完整领域快照与资产余额（只读，不改状态）。</summary>
    public EcsPlayerSnapshot ExportSnapshot(Guid playerId)
        => GetShard(playerId).ExportSnapshot(playerId);

    /// <summary>导出全部分片全部玩家快照，按 PlayerId 升序排列保证确定性。</summary>
    public EcsPlayerSnapshot[] ExportSnapshots()
        => _shards.SelectMany(shard => shard.ExportSnapshots()).OrderBy(snapshot => snapshot.PlayerId).ToArray();

    /// <summary>查询玩家下一个可见行动边界（只读）；空闲/受阻返回 null。</summary>
    public DateTimeOffset? NextAdvanceBoundary(Guid playerId)
        => GetShard(playerId).NextAdvanceBoundary(playerId);

    /// <summary>全部分片已加载玩家的最早可见边界；供宿主后台时钟动态休眠。</summary>
    public DateTimeOffset? NextAdvanceBoundaryUtc
        => NextAdvanceBoundaryUtcWithOverrides(null, null);

    /// <summary>查询全部分片已加载玩家的最早可见边界，支持跳过隔离玩家并覆写连续失败玩家的退避唤醒时刻。</summary>
    public DateTimeOffset? NextAdvanceBoundaryUtcWithOverrides(
        IReadOnlySet<Guid>? excludedPlayerIds,
        IReadOnlyDictionary<Guid, DateTimeOffset>? overrideBoundariesUtc)
    {
        DateTimeOffset? earliest = null;
        foreach (var shard in _shards)
        {
            var value = shard.NextAdvanceBoundaryUtcWithOverrides(excludedPlayerIds, overrideBoundariesUtc);
            if (value is { } candidate && (earliest is null || candidate < earliest.Value))
                earliest = candidate;
        }
        return earliest;
    }

    /// <summary>卸载玩家实体及其运行中战斗实体；未加载返回 false。</summary>
    public bool RemovePlayer(Guid playerId)
    {
        if (!_playerShards.TryGetValue(playerId, out var shardIndex)) return false;
        var shard = _shards[shardIndex];
        var removed = shard.RemovePlayer(playerId);
        if (removed) _playerShards.TryRemove(playerId, out _);
        return removed;
    }

    /// <summary>更新玩家在线状态并维护离线锚点；切到离线时重置离线战报并推进状态版本。</summary>
    public bool SetPresence(Guid playerId, PresenceState presence, DateTimeOffset at)
        => GetShard(playerId).SetPresence(playerId, presence, at);

    /// <summary>强制将玩家转为彻底离线（同设备切号下线）：写入已封顶的离线锚点，立即停止后续离线挂机，同时保留队列配置。</summary>
    public void ForceCompletelyOffline(Guid playerId, DateTimeOffset now)
        => GetShard(playerId).ForceCompletelyOffline(playerId, now);

    /// <summary>资产事务失败或宿主回滚时，在原实体上恢复完整快照与钱包。</summary>
    public void RestorePlayer(Guid playerId, PlayerAggregateState state, IReadOnlyCollection<AssetBalance> balances)
        => GetShard(playerId).RestorePlayer(playerId, state, balances);

    /// <summary>显式取消指定行动实例；队首战斗实体与战报一并按领域移除语义清理。</summary>
    public bool RemoveAction(Guid playerId, Guid actionInstanceId)
        => GetShard(playerId).RemoveAction(playerId, actionInstanceId);

    /// <summary>命令级玩家变更通道：持有分片时同步执行聚合命令并写回组件分段，返回本次新增的脏标记差集。</summary>
    public IReadOnlySet<PlayerSectionKind> MutatePlayer(Guid playerId, Action<PlayerAggregate> mutate,
        bool destroyEncounters = false)
        => GetShard(playerId).MutatePlayer(playerId, mutate, destroyEncounters);

    public IReadOnlySet<PlayerSectionKind> MutateYuanshen(Guid playerId, Action<PlayerAggregate> mutate)
        => GetShard(playerId).MutateYuanshen(playerId, mutate);

    /// <summary>在同一玩家 Fiber 内同步消费弃战，并沿用命令脏段回写；不在此访问对手。</summary>
    internal ValueTask<IReadOnlySet<PlayerSectionKind>> MutatePlayerWithDuelForfeitAsync(Guid playerId,
        Action<PlayerAggregate, TryForfeitDuel> mutate, bool destroyEncounters)
        => GetShard(playerId).MutatePlayerWithDuelForfeitAsync(playerId, mutate, destroyEncounters);

    /// <summary>属性输入修订号：面板四元组（成长、世界、Buff、配装）的版本和；命令或推进前后不一致即表明客户端派生属性需刷新。</summary>
    public long AttributeRevision(Guid playerId)
        => GetShard(playerId).AttributeRevision(playerId);

    private async ValueTask RunAllShardsAsync(DateTimeOffset target, CancellationToken cancellationToken)
    {
        if (_shards.Count > 1) ThrowIfReentrant();
        // 分片按固定顺序串行推进，保证多玩家批推进结果的确定性可复现。
        foreach (var shard in _shards)
            await shard.RunOnceAsync(target, cancellationToken).ConfigureAwait(false);
    }

    // 会遍历多个分片的写操作必须在首个分片产生副作用前发现重入，释放时也不能先标记为已销毁。
    private void ThrowIfReentrant()
    {
        for (var i = 0; i < _shards.Count; i++) _shards[i].ThrowIfReentrant();
    }

    private EcsWorldShard GetShard(Guid playerId)
    {
        ObjectDisposedException.ThrowIf(Volatile.Read(ref _disposed) != 0, this);
        if (!_playerShards.TryGetValue(playerId, out var shardIndex))
            throw new KeyNotFoundException($"ECS 玩家尚未加载：{playerId:D}");
        return _shards[shardIndex];
    }

    private int ShardIndex(Guid playerId)
    {
        // FNV-1a 32 位哈希：无锁、分布均匀，进程生命周期内同一 PlayerId 恒路由到同一分片。
        Span<byte> bytes = stackalloc byte[16];
        playerId.TryWriteBytes(bytes);
        unchecked
        {
            uint hash = 2166136261;
            foreach (var value in bytes) hash = (hash ^ value) * 16777619;
            return (int)(hash % (uint)_shards.Count);
        }
    }

    /// <summary>释放全部分片并释放进程级 System 异常开关租约。</summary>
    public void Dispose()
    {
        if (Volatile.Read(ref _disposed) != 0) return;
        ThrowIfReentrant();
        if (Interlocked.Exchange(ref _disposed, 1) != 0) return;
        foreach (var shard in _shards) shard.Dispose();
        _playerShards.Clear();
        if (_ownsCloseSystemTryLease) EcsWorldShard.ExitCloseSystemTry();
    }

    /// <summary>异步释放入口；与 <see cref="Dispose"/> 等价。</summary>
    public ValueTask DisposeAsync()
    {
        Dispose();
        return ValueTask.CompletedTask;
    }
}

using Protocol;

namespace Server.Clean.Social;

/// <summary>
/// 在线修士存在感注册表：记录每个在线会话的玩家 ID、道号与当前地图节点。
/// 用途：
/// 1. 世界频道广播（全部在线玩家）与附近频道广播（同节点在线玩家）的收件人解析；
/// 2. 好友/队伍在线状态标记与附近修士列表投影；
/// 3. 节点变化时通知受影响玩家刷新社交状态（旧节点、新节点与本人）。
/// 该注册表只保存展示所需的轻量字段，权威位置仍以玩家聚合为准。
/// </summary>
public sealed class OnlinePresenceRegistry
{
    private readonly object _gate = new();
    private readonly Dictionary<Guid, Entry> _entries = [];
    /// <summary>本进程已确认的真实断线锚点：用于断线宽限收尾事件早于投影落库时仍能正确投影挂机态；重启后由投影表兜底。</summary>
    private readonly Dictionary<Guid, (DateTimeOffset Since, double? MonthlyCardExpiry)> _offlineSinceByPlayer = [];
    /// <summary>节点 → 在线玩家集合的倒排索引；与 <see cref="_entries"/> 同锁维护，只索引非空节点。</summary>
    private readonly Dictionary<string, HashSet<Guid>> _nodeIndex = [];

    /// <summary>存在感变化事件：参数为附近列表可能发生变化的玩家 ID 集合。</summary>
    public event Func<IReadOnlyList<Guid>, ValueTask>? PresenceChanged;

    /// <summary>登记或移除在线成员后通知其本人，独立于附近列表，节点为空时同样触发。</summary>
    public event Func<Guid, ValueTask>? OnlineChanged;

    /// <summary>
    /// 节点变化事件：仅携带移动者本人（Unregister 不触发——离线保留讨伐席位，
    /// 逐出由 48h 扫描负责；总纲 §21.13 全员在节点条件由社交层据此裁决）。
    /// </summary>
    public event Func<Guid, ValueTask>? NodeChanged;

    private readonly record struct Entry(string DisplayName, string? NodeId, int RealmLevel, double Valuation, string Avatar, bool IsBot);

    /// <summary>登记或刷新在线玩家；节点变化时返回受影响的玩家集合。</summary>
    /// <param name="playerId">玩家 ID。</param>
    /// <param name="displayName">玩家道号。</param>
    /// <param name="nodeId">当前地图节点 ID；行进在边上时为 null。</param>
    /// <param name="realmLevel">当前境界等级。</param>
    /// <param name="valuation">当前身家估值。</param>
    /// <param name="avatar">玩家形象标识。</param>
    /// <param name="isBot">是否为机器人账号；为 true 时不进入节点索引与附近玩家列表，换节点也不惊扰邻近玩家。</param>
    /// <param name="cancellationToken">取消标记。</param>
    public ValueTask RegisterAsync(Guid playerId, string displayName, string? nodeId, int realmLevel = 1, double valuation = 0, string avatar = "player", bool isBot = false, CancellationToken cancellationToken = default)
    {
        List<Guid> affected;
        bool nodeChanged;
        bool newlyOnline;
        lock (_gate)
        {
            newlyOnline = !_entries.TryGetValue(playerId, out var previous);
            _offlineSinceByPlayer.Remove(playerId);
            _entries[playerId] = new Entry(displayName, nodeId, realmLevel, valuation, string.IsNullOrWhiteSpace(avatar) ? "player" : avatar, isBot);
            nodeChanged = previous.NodeId != nodeId;
            // 机器人账号仅保留在线登记与自身节点坐标，不写入附近倒排索引；若从非机器人切为机器人则摘除旧索引。
            var previousVisibleNode = previous.IsBot ? null : previous.NodeId;
            var currentVisibleNode = isBot ? null : nodeId;
            if (previousVisibleNode != currentVisibleNode)
            {
                RemoveFromNodeIndex(previousVisibleNode, playerId);
                AddToNodeIndex(currentVisibleNode, playerId);
            }
            affected = previousVisibleNode is null && currentVisibleNode is null
                ? []
                : CollectAffected(previousVisibleNode, currentVisibleNode);
        }
        return newlyOnline ? PublishOnlineChangedAsync(playerId, affected, nodeChanged ? playerId : null)
            : PublishAsync(affected, nodeChanged ? playerId : null);
    }

    /// <summary>更新玩家当前节点；未登记的玩家（已离线）为空操作。</summary>
    /// <param name="playerId">玩家 ID。</param>
    /// <param name="nodeId">新的节点 ID；行进在边上时为 null。</param>
    /// <param name="cancellationToken">取消标记。</param>
    public ValueTask UpdateNodeAsync(Guid playerId, string? nodeId, CancellationToken cancellationToken = default)
    {
        List<Guid> affected;
        lock (_gate)
        {
            if (!_entries.TryGetValue(playerId, out var previous)) return ValueTask.CompletedTask;
            if (previous.NodeId == nodeId) return ValueTask.CompletedTask;
            _entries[playerId] = previous with { NodeId = nodeId };
            if (previous.IsBot)
            {
                affected = [];
            }
            else
            {
                RemoveFromNodeIndex(previous.NodeId, playerId);
                AddToNodeIndex(nodeId, playerId);
                affected = CollectAffected(previous.NodeId, nodeId);
                // 迁地离开旧节点后，本人也需要清掉旧的附近列表。
                if (nodeId is null) affected.Add(playerId);
            }
        }
        return PublishAsync(affected, playerId);
    }

    /// <summary>更新玩家道号并通知同节点修士刷新社交状态；未在线为空操作。</summary>
    /// <param name="playerId">玩家 ID。</param>
    /// <param name="displayName">新的道号。</param>
    /// <param name="cancellationToken">取消标记。</param>
    public ValueTask UpdateDisplayNameAsync(Guid playerId, string displayName, CancellationToken cancellationToken = default)
    {
        if (string.IsNullOrWhiteSpace(displayName)) return ValueTask.CompletedTask;
        var normalized = displayName.Trim();
        List<Guid> affected;
        lock (_gate)
        {
            if (!_entries.TryGetValue(playerId, out var previous)) return ValueTask.CompletedTask;
            if (previous.DisplayName == normalized) return ValueTask.CompletedTask;
            _entries[playerId] = previous with { DisplayName = normalized };
            affected = previous.IsBot ? [] : CollectAffected(previous.NodeId, previous.NodeId);
        }
        return PublishAsync(affected);
    }

    /// <summary>更新玩家形象并通知同节点修士刷新社交状态；未在线为空操作。</summary>
    /// <param name="playerId">玩家 ID。</param>
    /// <param name="avatar">新的形象标识。</param>
    /// <param name="cancellationToken">取消标记。</param>
    public ValueTask UpdateAvatarAsync(Guid playerId, string avatar, CancellationToken cancellationToken = default)
    {
        List<Guid> affected;
        lock (_gate)
        {
            if (!_entries.TryGetValue(playerId, out var previous)) return ValueTask.CompletedTask;
            var normalized = string.IsNullOrWhiteSpace(avatar) ? "player" : avatar;
            if (previous.Avatar == normalized) return ValueTask.CompletedTask;
            _entries[playerId] = previous with { Avatar = normalized };
            affected = previous.IsBot ? [] : CollectAffected(previous.NodeId, previous.NodeId);
        }
        return PublishAsync(affected);
    }

    /// <summary>移除在线登记（会话关闭）。</summary>
    /// <param name="playerId">玩家 ID。</param>
    /// <param name="offlineSince">真实断线锚点；仅连接生命周期已确认时传入。</param>
    /// <param name="cancellationToken">取消标记。</param>
    /// <param name="monthlyCardExpiry">断线收尾时已装载角色的月令到期秒；null 表示未能读取角色。</param>
    public ValueTask UnregisterAsync(Guid playerId, DateTimeOffset? offlineSince = null, CancellationToken cancellationToken = default,
        double? monthlyCardExpiry = null)
    {
        List<Guid> affected;
        lock (_gate)
        {
            if (!_entries.Remove(playerId, out var previous)) return ValueTask.CompletedTask;
            if (offlineSince is { } anchor) _offlineSinceByPlayer[playerId] = (anchor, monthlyCardExpiry);
            if (previous.IsBot)
            {
                affected = [];
            }
            else
            {
                // 索引先行摘除：CollectAffected 看到的旧节点集合已不含本人。
                RemoveFromNodeIndex(previous.NodeId, playerId);
                affected = CollectAffected(previous.NodeId, null);
            }
        }
        return PublishOnlineChangedAsync(playerId, affected, null);
    }

    /// <summary>判断玩家当前是否在线。</summary>
    /// <param name="playerId">玩家 ID。</param>
    /// <returns>在线返回 true。</returns>
    public bool IsOnline(Guid playerId)
    {
        lock (_gate) return _entries.ContainsKey(playerId);
    }

    /// <summary>一次读取在线位和最近的断线锚点，避免一次投影混用两次连接的状态。</summary>
    internal (bool Online, DateTimeOffset? OfflineSince, double? MonthlyCardExpiry) ReadPresence(Guid playerId)
    {
        lock (_gate)
        {
            if (_entries.ContainsKey(playerId)) return (true, null, null);
            return _offlineSinceByPlayer.TryGetValue(playerId, out var last)
                ? (false, last.Since, last.MonthlyCardExpiry)
                : (false, null, null);
        }
    }

    /// <summary>读取在线玩家 ID 快照（世界频道广播收件人）。</summary>
    /// <returns>在线玩家 ID 列表。</returns>
    public IReadOnlyList<Guid> SnapshotOnlinePlayerIds()
    {
        lock (_gate) return [.. _entries.Keys];
    }

    /// <summary>当前在线修士人数。</summary>
    public int OnlineCount
    {
        get { lock (_gate) return _entries.Count; }
    }

    /// <summary>读取指定节点上的在线修士（含道号），按道号排序；nodeId 为空时返回空列表。</summary>
    /// <param name="nodeId">地图节点 ID。</param>
    /// <returns>同节点在线修士列表。</returns>
    public IReadOnlyList<NearbyPlayerDto> SnapshotAtNode(string? nodeId)
    {
        if (string.IsNullOrEmpty(nodeId)) return [];
        List<NearbyPlayerDto> result;
        lock (_gate)
        {
            // 倒排索引直达节点成员：锁内只做 O(节点人数) 的投影，不再全表扫描在线玩家。
            if (!_nodeIndex.TryGetValue(nodeId, out var members) || members.Count == 0) return [];
            result = new List<NearbyPlayerDto>(members.Count);
            foreach (var playerId in members)
            {
                // 索引与主表同锁维护，命中集合中的玩家必定仍登记在 _entries。
                var entry = _entries[playerId];
                if (entry.IsBot) continue;
                result.Add(new NearbyPlayerDto(playerId.ToString("D"), entry.DisplayName, entry.RealmLevel, entry.Valuation, entry.Avatar));
            }
        }
        // 排序移出锁外：避免长时占锁阻塞上下线与换节点。
        result.Sort(static (left, right) => string.CompareOrdinal(left.DisplayName, right.DisplayName));
        return result;
    }

    /// <summary>读取玩家当前节点；未在线返回 null。</summary>
    /// <param name="playerId">玩家 ID。</param>
    /// <returns>节点 ID 或 null。</returns>
    public string? GetNodeId(Guid playerId)
    {
        lock (_gate) return _entries.TryGetValue(playerId, out var entry) ? entry.NodeId : null;
    }

    /// <summary>读取玩家当前形象；未在线返回默认 player。</summary>
    /// <param name="playerId">玩家 ID。</param>
    /// <returns>形象标识。</returns>
    public string GetAvatar(Guid playerId)
    {
        lock (_gate) return _entries.TryGetValue(playerId, out var entry) ? entry.Avatar : "player";
    }

    /// <summary>把玩家挂到节点索引上（nodeId 为空时不索引）。</summary>
    private void AddToNodeIndex(string? nodeId, Guid playerId)
    {
        if (nodeId is null) return;
        if (!_nodeIndex.TryGetValue(nodeId, out var members))
            _nodeIndex[nodeId] = members = [];
        members.Add(playerId);
    }

    /// <summary>把玩家从节点索引摘除；集合腾空后删除节点键避免空桶累积。</summary>
    private void RemoveFromNodeIndex(string? nodeId, Guid playerId)
    {
        if (nodeId is null) return;
        if (!_nodeIndex.TryGetValue(nodeId, out var members)) return;
        members.Remove(playerId);
        if (members.Count == 0) _nodeIndex.Remove(nodeId);
    }

    /// <summary>在锁内计算受影响玩家：旧节点与新节点上的在线玩家，外加移动者本人。</summary>
    private List<Guid> CollectAffected(string? previousNode, string? currentNode)
    {
        var affected = new HashSet<Guid>();
        if (previousNode is not null && _nodeIndex.TryGetValue(previousNode, out var before))
            affected.UnionWith(before);
        if (currentNode is not null && _nodeIndex.TryGetValue(currentNode, out var after))
            affected.UnionWith(after);
        return [.. affected];
    }

    private async ValueTask PublishOnlineChangedAsync(Guid playerId, List<Guid> affected, Guid? movedPlayer)
    {
        await AsyncEventDispatch.InvokeEachAsync(OnlineChanged, playerId, logger: null, "存在感 OnlineChanged 订阅者异常。");
        await PublishAsync(affected, movedPlayer);
    }

    private async ValueTask PublishAsync(List<Guid> affected, Guid? movedPlayer = null)
    {
        // 附近集合为空不代表无事发生：移动者本人仍需经 NodeChanged 触发组队讨伐仲裁。
        if (affected.Count > 0)
            await AsyncEventDispatch.InvokeEachAsync(PresenceChanged, (IReadOnlyList<Guid>)affected, logger: null, "存在感 PresenceChanged 订阅者异常。");
        if (movedPlayer is { } mover)
            await AsyncEventDispatch.InvokeEachAsync(NodeChanged, mover, logger: null, "存在感 NodeChanged 订阅者异常。");
    }
}

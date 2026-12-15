namespace Protocol;

/// <summary>个人洞府资料与地图挂靠信息；一人一座私有驻地，搬迁保留建筑与灵田。</summary>
/// <param name="PlayerId">洞府主人玩家 ID。</param>
/// <param name="Name">洞府名称（2~12 字，无需全服唯一）。</param>
/// <param name="AnchorNodeId">当前挂靠的公共大地图节点 ID。</param>
/// <param name="NodeId">对应的动态洞府节点 ID（<c>node.dongfu.{playerId:N}</c>）。</param>
/// <param name="CreatedAtUnixMs">开辟时间戳（Unix 毫秒）。</param>
/// <param name="LastRelocatedAtUnixMs">末次搬迁时间戳（Unix 毫秒，从未搬迁为 null）。</param>
/// <param name="RelocateCooldownRemainingSeconds">距离下次可搬迁的剩余冷却秒数（0 表示可立即搬迁）。</param>
public sealed record DongfuDto(
    string PlayerId,
    string Name,
    string AnchorNodeId,
    string NodeId,
    long CreatedAtUnixMs,
    long? LastRelocatedAtUnixMs,
    long RelocateCooldownRemainingSeconds);

/// <summary>洞府界面读取结果；尚未开辟时 Dongfu 为 null。</summary>
public sealed record DongfuStateDto(DongfuDto? Dongfu);

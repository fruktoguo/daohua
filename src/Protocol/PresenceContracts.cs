namespace Protocol;

/// <summary>玩家三态存在感标识常量，由服务端按权威离线挂机上限裁定下发。</summary>
public static class PlayerPresenceStates
{
    /// <summary>当前实时在线（含断线宽限）。</summary>
    public const string Online = "online";
    /// <summary>已断线但仍在最大离线挂机时长内（挂机中）。</summary>
    public const string Idle = "idle";
    /// <summary>挂机已超时或缺少有效离线锚点（彻底离线）。</summary>
    public const string Offline = "offline";
}

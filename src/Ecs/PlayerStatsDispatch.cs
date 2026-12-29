using Domain.Player;
using Domain.Simulation;
using YuoCore.Ecs;

namespace DaoHua.Ecs;

/// <summary>奖励结算后的同步统计反应；行动、离线、每日账本按 SystemOrder 顺序消费。</summary>
public interface IRecordPlayerStats : ISystemTag;

/// <summary>常驻统计信箱，只在同步派发期间持有上下文与增量，不进入存档。</summary>
public sealed class PlayerStatsInboxComponent : YuoComponent
{
    private EcsPlayerStatsSink? _sink;
    internal EcsPlayerStatsSink Sink => _sink ??= new(Entity);

    internal TagProgress Progress;
    /// <summary>本次记账绑定的玩家状态视图，派发期间借用，返回前清空。</summary>
    public IPlayerResourceContext? Player { get; internal set; }
    /// <summary>归属行动实例；null 表示非行动来源（如斗法结算）。</summary>
    public Guid? ActionInstanceId { get; internal set; }
    /// <summary>入账时刻（Unix 秒），决定每日账本归日。</summary>
    public double AtUnixSeconds { get; internal set; }
    /// <summary>已结算的统计增量（只搬运实际入账量）。</summary>
    public PlayerStatsDelta Delta { get; internal set; }
}

/// <summary>信箱所属的统计派发器；业务完成入账后立即运行 tag，返回前清除借用的状态与集合引用。</summary>
public sealed class EcsPlayerStatsSink(YuoEntity entity) : IPlayerStatsSink
{
    private readonly PlayerStatsInboxComponent _inbox = entity.GetComponent<PlayerStatsInboxComponent>()!;

    /// <summary>写入信箱并同步派发统计 tag；返回前清除借用的状态与集合引用。</summary>
    public void Record(IPlayerResourceContext player, Guid? actionInstanceId, double atUnixSeconds, in PlayerStatsDelta delta)
    {
        if (_inbox.Player is not null) throw new InvalidOperationException("统计入账不允许重入。");
        _inbox.Player = player;
        _inbox.ActionInstanceId = actionInstanceId;
        _inbox.AtUnixSeconds = atUnixSeconds;
        _inbox.Delta = delta;
        try
        {
            _inbox.Progress = RequiredTagSteps<IRecordPlayerStats>.Begin(_inbox.Entity);
            _inbox.Progress.RequireReady();
            YuoWorld.RunSystem<IRecordPlayerStats>(_inbox.Entity);
            if (_inbox.Progress.Missing is { } step) throw new InvalidOperationException($"统计入账缺少步骤 {step}。");
        }
        finally
        {
            _inbox.Progress = default;
            _inbox.Player = null;
            _inbox.ActionInstanceId = null;
            _inbox.AtUnixSeconds = 0;
            _inbox.Delta = default;
        }
    }
}

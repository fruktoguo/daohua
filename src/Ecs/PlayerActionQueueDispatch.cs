using DaoHua.Ecs.Components;
using Domain.Combat;
using Domain.Common;
using Domain.Player;
using Domain.Simulation;
using YuoCore.Ecs;

namespace DaoHua.Ecs;

/// <summary>队列事件同步派发，不进入 Update 扫描；普通命令与批量推进共用。</summary>
public interface IPlayerActionQueueMutation : ISystemTag;

/// <summary>玩家主动终止仍在进行的斗法，先于摘除或挪动队首。</summary>
public interface IPlayerDuelForfeit : ISystemTag;

internal delegate (Guid DuelId, Guid PeerId)? TryForfeitDuel(DateTimeOffset at);
internal readonly record struct PlayerDuelForfeitRequest(PlayerAggregate Player, DateTimeOffset At, DuelSettings Settings);

/// <summary>复用队列操作工作区，只在同步派发期间借用调用方状态。</summary>
public sealed class PlayerActionQueueMutationComponent : YuoComponent
{
    /// <summary>队列规则管线的工作区；Begin/End 生命周期内绑定玩家视图与队列列表，其余时刻为空。</summary>
    public PlayerActionQueueMutationContext Work { get; } = new();
    /// <summary>实体级队列派发器；分片创建玩家时装配，命令门面与行动上下文共用。</summary>
    public IPlayerActionQueueMutationSink Sink { get; internal set; } = null!;
    internal TagProgress Progress;
    internal PlayerDuelForfeitRequest? ForfeitRequest;
    internal (Guid DuelId, Guid PeerId)? ForfeitReceipt;
}

/// <summary>即时弃战结算在玩家实体上同步执行；完成回执仅供命令提交后通知对手。</summary>
[SystemOrder(100)]
public sealed class PlayerDuelForfeitSystem : YuoSystem<PlayerActionQueueMutationComponent>, IPlayerDuelForfeit
{
    /// <summary>
    /// 当队首存在尚未结算且匹配活跃斗法 ID 的斗法远征时，同步派发弃战结算并返回对手通知回执；否则返回 null。
    /// </summary>
    internal static (Guid DuelId, Guid PeerId)? TryDispatch(PlayerActionQueueMutationComponent inbox,
        PlayerAggregate player, DateTimeOffset at, DuelSettings settings)
    {
        // 不为已结算、未撮合或无关队列操作派发；领域层 ApplyDuelForfeit 是弃战结算规则的唯一真源。
        if (player.Actions.Count == 0 || player.Actions[0].Expedition?.Duel is not { Resolved: false } duel
            || player.Duel.ActiveDuelId != duel.DuelId || !Guid.TryParse(duel.DuelId, out _))
            return null;

        if (inbox.ForfeitRequest is not null) throw new InvalidOperationException("主动弃战不允许重入。");
        inbox.ForfeitRequest = new(player, at, settings);
        try
        {
            YuoWorld.RunSystem<IPlayerDuelForfeit>(inbox.Entity);
            return inbox.ForfeitReceipt ?? throw new DomainException(DomainErrorCode.InvariantViolation,
                $"主动弃战 Tag {nameof(IPlayerDuelForfeit)} 未被消费。");
        }
        finally
        {
            inbox.ForfeitRequest = null;
            inbox.ForfeitReceipt = null;
        }
    }

    /// <summary>执行本次主动弃战请求并把结算回执写回信箱，供命令提交后通知对手。</summary>
    public override void Run(PlayerActionQueueMutationComponent inbox)
    {
        var request = inbox.ForfeitRequest ?? throw new DomainException(DomainErrorCode.InvariantViolation, "主动弃战缺少派发请求。");
        inbox.ForfeitReceipt = request.Player.ApplyDuelForfeit(request.At, request.Settings)
            ?? throw new DomainException(DomainErrorCode.InvariantViolation, "主动弃战结算未返回回执。");
    }
}

/// <summary>实体级队列入口；负载消费完成后立即解除状态引用。</summary>
public sealed class EcsPlayerActionQueueMutationSink(YuoEntity entity, int maxBattleReports)
    : IPlayerActionQueueMutationSink
{
    /// <summary>同步派发一条队列操作：绑定工作区 → RunSystem 按阶段消费 → 返回结果并解除绑定。</summary>
    public PlayerActionQueueMutationResult Dispatch(IPlayerResourceContext player, List<QueuedAction> actions,
        in PlayerActionQueueMutation mutation)
    {
        var inbox = entity.GetComponent<PlayerActionQueueMutationComponent>()!;
        var work = inbox.Work;
        work.Begin(player, actions, mutation, maxBattleReports);
        try
        {
            inbox.Progress = RequiredTagSteps<IPlayerActionQueueMutation>.Begin(entity);
            inbox.Progress.RequireReady();
            YuoWorld.RunSystem<IPlayerActionQueueMutation>(entity);
            if (inbox.Progress.Missing is { } step) throw new InvalidOperationException($"队列变更缺少步骤 {step}。");
            return work.Result;
        }
        finally
        {
            inbox.Progress = default;
            work.End();
        }
    }
}

/// <summary>先校验并固定归档目标，任何无效输入都不得进入后续副反应。</summary>
[SystemOrder(100)]
public sealed class PlayerActionQueuePrepareSystem : YuoSystem<PlayerActionQueueMutationComponent, PlayerActionQueueComponent>, IPlayerActionQueueMutation, IRequiredTagStep
{
    /// <summary>管线阶段一：校验意图并固定归档名单；未命中实例时置 Changed=false 短路后续阶段。</summary>
    public override void Run(PlayerActionQueueMutationComponent mutation, PlayerActionQueueComponent queue)
    {
        PlayerActionQueueRules.Prepare(mutation.Work);
        mutation.Progress.Complete(this);
    }
}

/// <summary>取消死亡远征时先恢复最低气血，确保后续归档与队列更新看到已复苏状态。</summary>
[SystemOrder(110)]
public sealed class PlayerActionQueueRecoverySystem : YuoSystem<PlayerActionQueueMutationComponent, PlayerResourcesComponent>, IPlayerActionQueueMutation, IRequiredTagStep
{
    /// <summary>管线阶段二：死亡远征被移除时把气血恢复到 1 点并标脏 Combat 分段。</summary>
    public override void Run(PlayerActionQueueMutationComponent mutation, PlayerResourcesComponent resources)
    {
        var work = mutation.Work;
        if (work.RecoverHitpoints)
        {
            resources.Hitpoints = 1;
            work.Player.MarkDirty(PlayerSectionKind.Combat);
        }
        mutation.Progress.Complete(this);
    }
}

/// <summary>实例离队前归档账本；优先插队替换的旧实例也在此消费。</summary>
[SystemOrder(120)]
public sealed class PlayerActionQueueReportArchiveSystem : YuoSystem<PlayerActionQueueMutationComponent, PlayerDuelComponent>, IPlayerActionQueueMutation, IRequiredTagStep
{
    /// <summary>管线阶段三：把 Prepare 固定的归档名单逐个归档出队战报（含插队替换的旧实例）。</summary>
    public override void Run(PlayerActionQueueMutationComponent mutation, PlayerDuelComponent duel)
    {
        var work = mutation.Work;
        foreach (var instanceId in work.ArchiveIds)
        {
            ActionReportBook.ArchiveActionReport(work.Player, instanceId, work.EndedAtUnixSeconds, work.MaxBattleReports);
            if (work.Player.Progression.MarkEnhancementCompleted(instanceId, work.EndedAtUnixSeconds))
                work.Player.MarkDirty(PlayerSectionKind.Progression);
        }
        mutation.Progress.Complete(this);
    }
}

/// <summary>执行单份队列结构规则，恢复 Pending 队首并提交调用方的版本与脏流水。</summary>
[SystemOrder(130)]
public sealed class PlayerActionQueueApplySystem : YuoSystem<PlayerActionQueueMutationComponent, PlayerActionQueueComponent>, IPlayerActionQueueMutation, IRequiredTagStep
{
    /// <summary>管线阶段四：执行队列结构变更、激活队首并提交版本与脏标记。</summary>
    public override void Run(PlayerActionQueueMutationComponent mutation, PlayerActionQueueComponent queue)
    {
        PlayerActionQueueRules.ApplyStructure(mutation.Work);
        PlayerActionQueueRules.ActivateHead(mutation.Work);
        PlayerActionQueueRules.Commit(mutation.Work);
        mutation.Progress.Complete(this);
    }
}

/// <summary>命令切换队首时立即释放旧遭遇；推进会话在战斗段 Yield 保留其既有清理点。</summary>
[SystemOrder(140)]
public sealed class PlayerActionQueueCombatReleaseSystem : YuoSystem<PlayerActionQueueMutationComponent, PlayerCombatComponent>, IPlayerActionQueueMutation, IRequiredTagStep
{
    /// <summary>管线阶段五：队首变化或队首锚点变更时释放旧战斗实体，避免下一拍回刷覆盖已剥离的战斗状态。</summary>
    public override void Run(PlayerActionQueueMutationComponent mutation, PlayerCombatComponent combat)
    {
        var work = mutation.Work;
        var headAnchorMutated = work.Mutation.Kind == PlayerActionQueueMutationKind.SetAnchor && work.Index == 0;
        // HeadChanged 仅在队首实例 Guid 实际改变或队列清空时置 true（同实例连刷为 false）；
        // 队首 SetAnchor 虽不改变实例 Guid，但已剥离远征快照中的双极转换状态，必须同步释放存活遭遇实体，
        // 防止下一帧 PrepareClock -> FlushCombatState 将旧内存态双极重新刷回远征快照。
        if (work.Changed && (work.HeadChanged || headAnchorMutated) && combat.EncounterEntityId != 0)
            mutation.Entity.World.WorldMain.GetComponent<EcsClockComponent>()!.ReleaseCombatBattle!(mutation.Entity);
        mutation.Progress.Complete(this);
    }
}

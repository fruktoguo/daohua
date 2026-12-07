using DaoHua.Ecs.Components;
using DaoHua.Ecs.Systems;
using Domain.Combat;
using Domain.Common;
using Domain.Economy;
using Domain.GameData;
using Domain.Player;
using Domain.Simulation;
using YuoCore.Ecs;
using static DaoHua.Ecs.SimulationEngine;

namespace DaoHua.Ecs.Combat;

/// <summary>
/// 边界唤醒相位 Tag：在推进窗口起点或每个自然边界终局裁决落地后折叠事实增量，
/// 将变化通道投递给技能条件缓存，并唤醒所属玩法的即时消耗品级联判定。
/// </summary>
internal interface ICombatBoundaryWakePhase : ISystemTag;

/// <summary>
/// 单次战斗推进窗口的事实追踪与业务唤醒适配器。
/// 内部以强类型成员区分单人正式分片、组队参与会话与离线模拟窗口三类消费者，不捕获闭包委托。
/// </summary>
internal sealed class CombatBoundaryWakeWindow
{
    private readonly CombatFactTracker _tracker;
    private readonly EcsActionExecutionComponent? _solo;
    private readonly ActionParticipationSessionEngine? _party;
    private readonly ParticipationSessionTags? _partyTags;
    private readonly ReferenceCombatConsumableWindow? _simulation;
    private readonly DateTimeOffset _wallStart;
    private readonly double _battleStart;

    /// <summary>为单人常驻 ECS 行动分片创建边界唤醒窗口。</summary>
    internal CombatBoundaryWakeWindow(CombatEncounterState battle, EcsActionExecutionComponent solo)
        : this(battle) => _solo = solo;

    /// <summary>为组队参与会话创建边界唤醒窗口。</summary>
    internal CombatBoundaryWakeWindow(CombatEncounterState battle, ActionParticipationSessionEngine party,
        ParticipationSessionTags? partyTags, DateTimeOffset wallStart) : this(battle)
        => (_party, _partyTags, _wallStart) = (party, partyTags, wallStart);

    /// <summary>为离线模拟推进入口创建边界唤醒窗口。</summary>
    internal CombatBoundaryWakeWindow(CombatEncounterState battle, ReferenceCombatConsumableWindow simulation,
        DateTimeOffset wallStart) : this(battle) => (_simulation, _wallStart) = (simulation, wallStart);

    private CombatBoundaryWakeWindow(CombatEncounterState battle)
    {
        _tracker = new(battle);
        _battleStart = battle.ElapsedSeconds;
    }

    /// <summary>标记发生过外部事实变化（如钱包库存或外部装备变动），合并入下一次边界增量唤醒。</summary>
    internal void MarkExternal() => _tracker.MarkExternal();

    /// <summary>计算自上次采样以来的战斗事实增量，折叠进双方单位的技能唤醒位，再驱动对应玩法的消耗品级联。</summary>
    internal void Wake(CombatEncounterComponent host, CombatPhaseContext context)
    {
        var battle = context.Encounter;
        var delta = _tracker.Advance(battle);
        FoldSide(battle.PlayerAllies, delta.Allies, in delta);
        FoldSide(battle.Enemies, delta.Enemies, in delta);
        if (_solo is { } solo)
        {
            CombatPveConsumableSystem.Wake(host, context, solo, EcsActionSession.CombatBoundaryAt(solo, battle.ElapsedSeconds), delta);
        }
        else
        {
            var at = _wallStart.AddSecondsExact(battle.ElapsedSeconds - _battleStart);
            if (_party is { } party) party.EvaluateConsumableCascade(at, _partyTags, delta);
            else _simulation!.AfterBoundary(at, battle, in delta, context.BoundaryActed);
        }
        context.BoundaryActed = false;
    }

    private static void FoldSide(IReadOnlyList<CombatantState> units, UnitChannel[]? selfDelta, in CombatFactDelta delta)
    {
        if (selfDelta is null) return;
        for (var i = 0; i < selfDelta.Length && i < units.Count; i++)
        {
            if (units[i].SkillWakePending is not { } pending) continue;
            var folded = new SlotWakeMask
            {
                Self = selfDelta[i],
                AllySide = delta.AllyUnion,
                EnemySide = delta.EnemyUnion,
                Facts = delta.Facts
            };
            for (var s = 0; s < pending.Length; s++) pending[s] = pending[s].Union(folded);
        }
    }
}

/// <summary>消费 <see cref="ICombatBoundaryWakePhase"/>，在遭遇宿主实体上执行边界事实折叠与消耗品级联唤醒。</summary>
[SystemOrder(100)]
internal sealed class CombatBoundaryWakeSystem : YuoSystem<CombatEncounterComponent>, ICombatBoundaryWakePhase
{
    /// <summary>调用当前相位上下文绑定的唤醒窗口并回执完成。</summary>
    public override void Run(CombatEncounterComponent host)
    {
        var context = host.PhaseContext!;
        context.BoundaryWake!.Wake(host, context);
        context.PhaseConsumed = true;
    }
}

/// <summary>
/// 离线模拟推进入口的即时消耗品差量与面板修订窗口：记录资产变动差量并在真实出手边界后按修订号重算玩家面板。
/// 正式常驻分片使用自身工作钱包，不经过本窗口。
/// </summary>
internal sealed class ReferenceCombatConsumableWindow(PlayerAggregate player, GameDataCatalog catalog,
    AssetWallet wallet, SimulationEngine.LiveCombatBattle? live, bool panelFrozen, SimulationEventTail events,
    Dictionary<AssetKey, double> deltas)
{
    /// <summary>以级联循环激活所有满足条件的即时消耗品（上限 256 趟防异常配表死循环），并累加资产差量。</summary>
    internal void Evaluate(DateTimeOffset at, CombatEncounterState battle, CombatFactDelta? wake = null)
    {
        for (var pass = 0; pass < 256; pass++)
        {
            // 首趟按边界事实增量定向唤醒；后续趟为级联自触发，执行全量条件复查。
            var spent = ActionExecutionRules.ActivateInstantConsumables(player, catalog, wallet, at, events, live, battle, deltas,
                pass == 0 ? wake : null);
            if (spent.Count == 0) break;
            foreach (var delta in spent) deltas[delta.Asset] = deltas.GetValueOrDefault(delta.Asset) + delta.QuantityDelta;
        }
    }

    /// <summary>自然边界落地后先按事实增量求值消耗品；若发生过实际出手且属性输入修订号推进，则刷新面板并同步触发器面。</summary>
    internal void AfterBoundary(DateTimeOffset at, CombatEncounterState battle, in CombatFactDelta delta, bool acted)
    {
        Evaluate(at, battle, delta);
        // 与正式管线可见步对齐：纯周期回复或 Buff 跳动不提前引入新的属性输入修订。
        if (!acted || panelFrozen || live?.Current is not { } entry
            || (catalog.BaseAttributes is not null && entry.AttributeRevision == player.AttributeInputRevision)) return;
        battle.Player.RefreshStats(PlayerAttributeResolver.ResolveForCombat(player, catalog, battle.Player.TraitState)
            .ToCombatant(player.Progression.CombatExperience));
        // 隔离 ECS 宿主下刷新面板后必须同步能力标记组件，保证汲取/嘲讽等命中消费者掩码实时一致。
        if (battle.TriggerSink is EcsCombatTriggerSink sink)
            CombatTriggerSurface.Sync(sink.RequireReactionEntity(battle, battle.Player), battle.Player);
        entry.AttributeRevision = player.AttributeInputRevision;
        Evaluate(at, battle);
    }
}

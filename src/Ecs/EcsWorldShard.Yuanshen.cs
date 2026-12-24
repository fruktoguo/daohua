using DaoHua.Ecs.Components;
using Domain.Economy;
using Domain.Player;
using Domain.Simulation;
using YuoCore.Ecs;
using YuoCore.Runtime;

namespace DaoHua.Ecs;

internal sealed partial class EcsWorldShard
{
    // 请求期实体与本体使用相同玩家身份；不注册为另一个在线玩家或钱包所有人。
    private readonly Dictionary<Guid, YuoEntity> _yuanshen = new();

    internal IReadOnlySet<PlayerSectionKind> MutateYuanshen(Guid playerId, Action<PlayerAggregate> mutate)
        => MutatePlayer(playerId, owner =>
        {
            var state = owner.ExportState();
            var unit = CreateYuanshen(state, []);
            try
            {
                var view = WrapViewAggregate(unit, unit.GetComponent<PlayerIdentityComponent>()!, unit.GetComponent<PlayerActionQueueComponent>()!);
                mutate(view);
                YuanshenRules.Save(owner, view.ExportState());
            }
            finally
            {
                YuoWorld.DestroyEntityForce(unit);
            }
        });

    private EcsActionExecutionComponent AttachYuanshen(PlayerAggregateState state,
        AssetBalance[] assets, EcsActionExecutionComponent primary, DateTimeOffset target)
    {
        var unit = CreateYuanshen(state, assets);
        _yuanshen.Add(state.PlayerId.Value, unit);
        unit.GetComponent<PlayerProgressionComponent>()!.Progression = primary.Player.Progression;
        unit.GetComponent<PlayerLoadoutComponent>()!.Loadout.ShareGrowth(primary.Player.Loadout);
        var execution = EcsActionExecutionComponent.Attach(unit, GameData, target, null, false);
        primary.SharesWallet = execution.SharesWallet = true;
        execution.WorkingWallet = primary.WorkingWallet;
        return execution;
    }

    private YuoEntity CreateYuanshen(PlayerAggregateState state, AssetBalance[] assets)
    {
        var projection = YuanshenRules.Project(state);
        var unit = new YuoEntity(World, IDGenerate.GetID($"yuanshen:{state.PlayerId.Value:N}"));
        try
        {
            var identity = unit.AddComponent<PlayerIdentityComponent>();
            identity.PlayerId = state.PlayerId.Value;
            identity.AccountId = state.AccountId.Value.ToString("N");
            identity.CreatedAt = state.CreatedAt;
            unit.AddComponent<PlayerBuffExpiryInboxComponent>();
            unit.AddComponent<PlayerStatsInboxComponent>();
            unit.AddComponent<PlayerActionQueueMutationComponent>().Sink =
                new EcsPlayerActionQueueMutationSink(unit, GameData.Duel.MaxBattleReports);
            ApplyAggregateState(unit, projection, assets);
            unit.GetComponent<PlayerWorldComponent>()!.World.YuanshenCarrySeconds = projection.Progression.SimulationCarrySeconds;
            return unit;
        }
        catch
        {
            YuoWorld.DestroyEntityForce(unit);
            throw;
        }
    }

    private SimulationResult CommitYuanshen(YuoEntity owner, YuoEntity unit, SimulationResult primary, int initialLevel)
    {
        var result = EcsActionSession.Commit(unit.GetComponent<EcsActionExecutionComponent>()!)!;
        var view = WrapViewAggregate(unit, unit.GetComponent<PlayerIdentityComponent>()!, unit.GetComponent<PlayerActionQueueComponent>()!);
        var state = view.ExportState();
        var identity = owner.GetComponent<PlayerIdentityComponent>()!;
        var aggregate = WrapViewAggregate(owner, identity, owner.GetComponent<PlayerActionQueueComponent>()!);
        // 同一推进窗口可能刚好突破化神；继承未完成打坐，不以旧元婴视图覆盖新生元神。
        if (initialLevel < YuanshenRules.HuashenLevel && state.Progression.RealmLevel >= YuanshenRules.HuashenLevel)
        {
            var current = aggregate.World.Yuanshen!;
            state = state with { World = current.World, Combat = current.Combat,
                Loadout = state.Loadout with { AbilitySlots = [], AbilityTriggers = null } };
        }
        YuanshenRules.Save(aggregate, state with
        {
            Progression = state.Progression with { SimulationCarrySeconds = view.World.YuanshenCarrySeconds }
        });
        identity.StateVersion = aggregate.StateVersion;
        identity.MarkDirty(PlayerSectionKind.World);
        foreach (var section in unit.GetComponent<PlayerIdentityComponent>()!.DirtySections)
            if (section is PlayerSectionKind.Progression or PlayerSectionKind.Loadout) identity.MarkDirty(section);
        return MergeSimulationResults(primary, result) with
        {
            ElapsedSeconds = primary.ElapsedSeconds, StateVersion = identity.StateVersion, Changed = true
        };
    }
}

using System.Text.Json;
using Domain.Common;
using Domain.Economy;
using Domain.Player;
using Server.Clean;

namespace Server;

public sealed partial class EcsPlayerRuntimeAdapter
{
    /// <summary>第二队列仅接受队列操作与化神功法配置，绝不把其他命令转投本体。</summary>
    private void ApplyYuanshenCommand(PlayerAggregate unit, string command, JsonElement payload, AssetWallet wallet)
    {
        var huashen = unit.Progression.RealmLevel >= YuanshenRules.HuashenLevel;
        var hasId = TryReadGuid(payload, "actionInstanceId", out var id);
        switch (command)
        {
            case "action.remove" when hasId && unit.RemoveAction(id):
            case "queue.clear" when unit.ClearActions():
                return;
            case "queue.move" when hasId && payload.TryGetProperty("direction", out var direction)
                && direction.ValueKind == JsonValueKind.Number && direction.TryGetInt32(out var step)
                && step is -1 or 1 && unit.MoveAction(id, step):
                return;
            case "queue.configure":
                bool? ReadFlag(string name) => !payload.TryGetProperty(name, out var value) ? null
                    : value.ValueKind is JsonValueKind.True or JsonValueKind.False ? value.GetBoolean()
                    : throw new DomainException(DomainErrorCode.InvalidArgument, "队列开关必须为布尔值。");
                var paused = ReadFlag("paused");
                var loop = ReadFlag("loopEnabled");
                var travel = ReadFlag("autoTravelEnabled");
                if (travel.HasValue && !huashen || (paused ?? loop ?? travel) is null) break;
                if (paused.HasValue) unit.SetQueuePaused(paused.Value);
                if (loop.HasValue) unit.SetLoopEnabled(loop.Value);
                if (travel.HasValue) unit.SetAutoTravelEnabled(travel.Value);
                return;
            case "queue.set_anchor" when huashen && hasId && payload.TryGetProperty("anchorNodeId", out var anchor)
                && anchor.ValueKind == JsonValueKind.String && anchor.GetString() is { } nodeId
                && gameData.WorldGraph.TryGetNode(nodeId, out var node):
                var action = unit.Actions.FirstOrDefault(a => a.Id == id);
                if (action == null || !gameData.Actions.TryGet(action.Intent.ActionId, out var definition)
                    || definition.ExecutionKind == Domain.GameData.ActionExecutionKind.Travel
                    || (definition.AllowedNodeIds is { Count: > 0 } allowed ? !allowed.Contains(nodeId)
                        : definition.ExcludedNodeIds?.Contains(nodeId) == true)) break;
                if (node.Hidden && node.RequiredConsciousness > 0 && unit.World.NodeId != nodeId
                    && unit.Loadout.CoreAttributes.Levels(gameData.RealmProgression).WithGenjiBonus(unit.Progression.Genji.Points)
                        .Consciousness <= node.RequiredConsciousness)
                    throw new DomainException(DomainErrorCode.Conflict, "神识不足，无法选择该隐藏地点。");
                if (unit.SetActionAnchor(id, nodeId)) return;
                break;
            case "loadout.replace" when huashen:
                var equipment = unit.Loadout.Equipment.ToArray();
                LoadoutCommand.Apply(payload, unit, wallet, gameData);
                if (!unit.Loadout.Equipment.SequenceEqual(equipment) || unit.Loadout.ConsumableTriggers.Count != 0)
                    throw new DomainException(DomainErrorCode.InvalidArgument, "元神只能设置功法和释放条件。");
                return;
        }
        throw new DomainException(DomainErrorCode.InvalidArgument, "第二行动队列不支持该操作或行动已结束。");
    }
}

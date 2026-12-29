using System.Security.Claims;
using Domain.GameData;
using Domain.Player;
using Domain.World;
using Protocol.Simulator;
using Server.Clean;
using Server.Clean.Social;

namespace Server;

/// <summary>
/// 战斗预演只读端点：本人/同队档案捕获与全量节点环境快照。父组已挂 RequireAuthorization。
/// </summary>
public static class SimulatorEndpoints
{
    /// <summary>在已鉴权玩家路由组上映射两条模拟器只读端点。</summary>
    public static void Map(RouteGroupBuilder players)
    {
        players.MapGet("/{playerId:guid}/simulator-profile", async (Guid playerId, Guid? targetPlayerId,
            ClaimsPrincipal user, HttpContext context,
            IPlayerRuntime runtime, IPlayerStateRepository sections, IAssetBalanceRepository assetBalances,
            ISocialRepository social, Domain.GameData.GameDataCatalog gameData, CancellationToken ct) =>
        {
            context.Response.Headers.CacheControl = "no-store";
            if (!IsPlayer(user, playerId)) return Results.Forbid();
            var targetId = targetPlayerId ?? playerId;
            if (targetId != playerId && !await InSamePartyAsync(social, playerId, targetId, ct)) return Results.Forbid();
            var loaded = runtime.TryGetLoaded(targetId);
            var state = loaded?.State;
            if (state is null)
            {
                var bundle = await sections.LoadAsync(targetId, ct);
                if (bundle is null) return Results.NotFound();
                state = bundle.Head.StateVersion > 0 || bundle.Sections.Count > 0
                    ? Domain.Persistence.SectionCodec.DecodeAggregate(bundle)
                    : PlayerAggregate.Create(new PlayerId(targetId), new AccountId(targetId),
                        bundle.Identity.DisplayName, bundle.Identity.CreatedAt, gameData.Fingerprint).ExportState();
            }
            if (targetId != playerId)
            {
                // 同队公开配装不授权读取钱包。预演器按启用的战斗槽和符箓生成虚拟库存。
                if (!state.Settings.PublicLoadoutVisible) return Results.Forbid();
                if (loaded is null)
                {
                    // 读取离线分段期间可能已经退队，或重新上线并关闭了配装公开。
                    if (!await InSamePartyAsync(social, playerId, targetId, ct)) return Results.Forbid();
                    state = runtime.TryGetLoaded(targetId)?.State ?? state;
                    if (!state.Settings.PublicLoadoutVisible) return Results.Forbid();
                }
                return Results.Ok(SimulatorProfileCapture.Capture(state, [], gameData));
            }
            var balances = loaded?.Assets ?? await assetBalances.LoadBalancesAsync(playerId, ct);
            return Results.Ok(SimulatorProfileCapture.Capture(state,
                balances
                    .Where(balance => gameData.Items.TryGetValue(new ItemId(balance.AssetId), out var item)
                        && item.Category == ItemDefinition.CategoryConsumable
                        && item.Consumable?.UsableInBars.Contains(AutoUseBar.Combat) == true)
                    .Select(balance => new SimulatorAssetDto(balance.AssetId, balance.Variant, balance.Quantity)),
                gameData));
        }).RequireRateLimiting("command");
        players.MapGet("/{playerId:guid}/simulator-environment", async (Guid playerId,
            ClaimsPrincipal user, HttpContext context,
            NodeBuildingRegistry nodeBuildings, Domain.GameData.GameDataCatalog gameData,
            PostgresZongmenRepository zongmen, PostgresDongfuRepository dongfu, CancellationToken ct) =>
        {
            context.Response.Headers.CacheControl = "no-store";
            if (!IsPlayer(user, playerId)) return Results.Forbid();
            var now = DateTimeOffset.UtcNow;
            var nowUnixSeconds = now.ToUnixTimeMilliseconds() / 1000d;
            var own = await zongmen.FindForPlayerAsync(playerId, ct);
            var ownDongfu = await dongfu.FindForPlayerAsync(playerId, ct);
            var index = await nodeBuildings.AllBuildingsAsync(now, ct);
            // 环境节点集合 = 静态公共节点 ∪ 本人宗门动态驻地；其他玩家驻地一律过滤。
            var nodeIds = gameData.WorldGraph.Nodes
                .Where(entry => !DongfuRules.IsResidenceNodeId(entry.Id))
                .Select(entry => entry.Id)
                .OrderBy(id => id, StringComparer.Ordinal)
                .ToList();
            if (own is { Disbanded: false, NodeId: var ownNodeId })
                nodeIds.Add(ownNodeId);
            var nodes = new List<SimulatorEnvironmentNodeDto>();
            foreach (var nodeId in nodeIds)
            {
                var snapshot = index.TryGetValue(nodeId, out var found) ? found : new NodeBuildingSnapshot(0, []);
                var counts = await nodeBuildings.UsageForAsync(nodeId, now, ct);
                // 建筑和拥挤明细保留物理节点归属，战斗效果按目标锚点合成，即使公共节点没有建筑。
                var anchor = own is not null && nodeId == own.NodeId ? own.AnchorNodeId : nodeId;
                var zongmenId = own is { Disbanded: false } && own.AnchorNodeId == anchor ? own.NodeId : null;
                var dongfuId = ownDongfu?.AnchorNodeId == anchor ? ownDongfu.NodeId : null;
                var effects = NodeBuildingRules.AggregateCombinedEffects(
                    index.GetValueOrDefault(anchor)?.Buildings ?? [],
                    anchor == nodeId ? counts : await nodeBuildings.UsageForAsync(anchor, now, ct), anchor,
                    zongmenId is null ? null : index.GetValueOrDefault(zongmenId)?.Buildings,
                    zongmenId is null ? null : await nodeBuildings.UsageForAsync(zongmenId, now, ct), zongmenId,
                    dongfuId is null ? null : index.GetValueOrDefault(dongfuId)?.Buildings, dongfuId,
                    gameData.Buildings, nowUnixSeconds);
                nodes.Add(new SimulatorEnvironmentNodeDto(
                    nodeId,
                    snapshot.Buildings.Select(SimulatorProfileCapture.ToDto).ToArray(),
                    SimulatorProfileCapture.ToDto(effects),
                    nodeBuildings.UsagesFor(nodeId, snapshot.Buildings, counts, nowUnixSeconds)
                        .Select(SimulatorProfileCapture.ToDto).ToArray()));
            }
            return Results.Ok(new SimulatorEnvironmentDto(
                SimulatorContractVersions.Environment, gameData.Fingerprint, nowUnixSeconds, nodes));
        }).RequireRateLimiting("command");
    }

    private static async ValueTask<bool> InSamePartyAsync(ISocialRepository social, Guid playerId, Guid targetId, CancellationToken ct)
    {
        if (await social.GetPartyIdAsync(playerId, ct) is not { } id) return false;
        var party = await social.GetPartyAsync(id, ct);
        return party is not null && party.Members.Any(member => member.PlayerId == playerId)
            && party.Members.Any(member => member.PlayerId == targetId);
    }

    private static bool IsPlayer(ClaimsPrincipal principal, Guid playerId) =>
        Guid.TryParse(principal.FindFirstValue("player_id"), out var current) && current == playerId;
}

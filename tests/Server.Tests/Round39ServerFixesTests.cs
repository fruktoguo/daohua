using System.Text.Json;
using DaoHua.ComputeNode;
using DaoHua.Ecs;
using Domain.Combat;
using Domain.Common;
using Domain.Economy;
using Domain.GameData;
using Domain.Persistence;
using Domain.Player;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;
using Server;
using Server.Clean;
using Server.Clean.AccountAbuse;
using Server.Clean.Social;
using Xunit;
using NodeJobRequest = DaoHua.ComputeNode.AdvanceJobRequest;

namespace Server.Tests;

/// <summary>
/// 第 39 轮服务端非 PG 回归门禁单测：
/// 1. <c>GA-FIX-20261212-29</c>：冷挂机属性漂移修正、受阻战斗 <c>0 -&gt; 1 HP</c> 濒死复苏与孤儿斗法自愈均推进 <c>TargetStateVersion</c> 并通过 <see cref="EcsComputeResultVerifier"/> 独立重演校验，同时保持规范化空闲玩家的零写回契约；
/// 2. <c>GA-FIX-20261212-33</c>：邀请注册与里程碑共用的 <c>PlayerCommitGates</c> 双角色条带升序去重加锁在高并发交叉竞争下零死锁、零泄漏。
/// </summary>
public sealed class Round39ServerFixesTests
{
    private static readonly DateTimeOffset Baseline = new(2026, 12, 12, 0, 0, 0, TimeSpan.Zero);
    private static readonly GameDataCatalog Catalog = GameDataCatalog.LoadEmbedded();
    private static readonly DeterministicBatchEngine NodeEngine = new(Catalog);
    private static readonly JsonSerializerOptions WireJson = new(JsonSerializerDefaults.Web);

    /// <summary>
    /// <c>GA-FIX-20261212-29</c>：验证三类易漏推版本的冷挂机边缘场景（属性面板上限漂移、受阻战斗 <c>0 HP -&gt; 1 HP</c> 复苏仍受阻停泊、孤儿斗法预约清理）
    /// 在 <see cref="DeterministicBatchEngine"/>、<see cref="SimulationEngine.AdvanceTo"/> 与 <see cref="EcsComputeResultVerifier"/> 三端均一致推进 <c>TargetStateVersion</c> 并通过字节级重演校验；
    /// 同时规范化空推进仍保持 <c>TargetStateVersion == SourceStateVersion</c> 且零 section 输出。
    /// </summary>
    [Fact]
    public async Task ComputeVerifier_AcceptsColdCatchupAttributeDriftBlockedZeroHpRevivalAndOrphanHeal_WhilePreservingIdleZeroWrite()
    {
        using var verifier = new EcsComputeResultVerifier(Catalog, verifySampleRate: 1.0);

        // 1) 属性漂移：境界已升至 10 级但落盘 Combat 上限仍停留在 1 级旧值、队列为空
        var driftBundle = BuildBundle(player =>
        {
            player.SetPresence(PresenceState.Offline, Baseline);
            player.SkipTutorial();
            PlayerAttributeResolver.Apply(player, Catalog);
            player.Resources.Hitpoints = player.Resources.MaxHitpoints;
            player.Resources.Manapoints = player.Resources.MaxManapoints;
            player.Progression.RealmLevel = 10; // 刻意不调 PlayerAttributeResolver.Apply，制造存盘上限漂移
        });
        var driftReq = BuildJobRequest(driftBundle, Baseline.AddSeconds(10));
        var driftNode = RunNodeOverWire(driftReq);
        Assert.True(driftNode.Success, $"{driftNode.ErrorCode}: {driftNode.ErrorMessage}");
        Assert.True(driftNode.TargetStateVersion > driftNode.SourceStateVersion);
        Assert.Contains(driftNode.Sections!, s => s.Kind == PlayerSectionKinds.Combat);
        var driftVerify = await verifier.VerifyAsync(driftReq, driftNode);
        Assert.True(driftVerify.Accepted, driftVerify.Error);

        // 2) 0 HP 受阻战斗行动濒死复苏但因地点不符继续保持 Blocked（transitions == 0）
        var combatDef = Catalog.Actions.All.First(a =>
            a.Kind == ActionKind.Combat
            && a.ExecutionKind == ActionExecutionKind.CombatEncounter
            && a.AllowedNodeIds is { Count: > 0 });
        var wrongNodeId = Catalog.WorldGraph.Nodes.First(n => !combatDef.AllowedNodeIds!.Contains(n.Id)).Id;
        var reviveBundle = BuildBundle(player =>
        {
            player.SetPresence(PresenceState.Offline, Baseline);
            player.SkipTutorial();
            PlayerAttributeResolver.Apply(player, Catalog);
            player.Resources.Manapoints = player.Resources.MaxManapoints;
            player.World.NodeId = combatDef.AllowedNodeIds!.First();
            var act = player.Enqueue(new ActionIntent(combatDef.Id, 1), Baseline, Catalog.Actions);
            act.Status = ActionQueueStatus.Blocked;
            player.World.NodeId = wrongNodeId; // 移至非法地点，使 RecheckBlocked 复苏 1 HP 后 TryStart 仍返回 false 且单行动停泊
            player.Resources.Hitpoints = 0d;
        });
        var reviveReq = BuildJobRequest(reviveBundle, Baseline.AddSeconds(10));
        var reviveNode = RunNodeOverWire(reviveReq);
        Assert.True(reviveNode.Success, $"{reviveNode.ErrorCode}: {reviveNode.ErrorMessage}");
        Assert.Equal(reviveReq.SourceStateVersion + 1, reviveNode.TargetStateVersion);
        Assert.Contains(reviveNode.Sections!, s => s.Kind == PlayerSectionKinds.Combat);
        var reviveVerify = await verifier.VerifyAsync(reviveReq, reviveNode);
        Assert.True(reviveVerify.Accepted, reviveVerify.Error);

        // 3) 孤儿斗法预约残留且暂存物品尚未到期（仅清理 ActiveDuelId 标脏 Duel，无暂存入账 delta）
        var t0Unix = Baseline.ToUnixTimeMilliseconds() / 1000d;
        var orphanBundle = BuildBundle(player =>
        {
            player.SetPresence(PresenceState.Offline, Baseline);
            player.SkipTutorial();
            PlayerAttributeResolver.Apply(player, Catalog);
            player.Resources.Hitpoints = player.Resources.MaxHitpoints;
            player.Resources.Manapoints = player.Resources.MaxManapoints;
            player.Duel.ActiveDuelId = "duel.stale-orphan";
            player.Duel.StagedItems.Add(new DuelStagedItem("item.ningxue-grass", 2d, t0Unix + 3600d));
        });
        var orphanReq = BuildJobRequest(orphanBundle, Baseline.AddSeconds(10));
        var orphanNode = RunNodeOverWire(orphanReq);
        Assert.True(orphanNode.Success, $"{orphanNode.ErrorCode}: {orphanNode.ErrorMessage}");
        Assert.True(orphanNode.TargetStateVersion > orphanNode.SourceStateVersion);
        Assert.Contains(orphanNode.Sections!, s => s.Kind == PlayerSectionKinds.Duel);
        var orphanVerify = await verifier.VerifyAsync(orphanReq, orphanNode);
        Assert.True(orphanVerify.Accepted, orphanVerify.Error);

        // 4) 规范化空闲玩家推进 60s：版本不前移、零 section、零 delta
        var idleBundle = BuildBundle(player =>
        {
            player.SetPresence(PresenceState.Offline, Baseline);
            SimulationEngine.AdvanceTo(player, Baseline.AddHours(1), Catalog, new AssetWallet(player.PlayerId));
        }, stampAt: Baseline.AddHours(1));
        var idleReq = BuildJobRequest(idleBundle, Baseline.AddHours(1).AddSeconds(60));
        var idleNode = RunNodeOverWire(idleReq);
        Assert.True(idleNode.Success);
        Assert.Equal(idleReq.SourceStateVersion, idleNode.TargetStateVersion);
        Assert.True(idleNode.Sections is null || idleNode.Sections.Count == 0);
        var idleVerify = await verifier.VerifyAsync(idleReq, idleNode);
        Assert.True(idleVerify.Accepted, idleVerify.Error);
    }

    /// <summary>
    /// <c>GA-FIX-20261212-33</c>：验证邀请注册与里程碑共用的 <see cref="PlayerCommitGates.StripesFor"/> 升序条带锁：
    /// 无论传入顺序 <c>[invitee, inviter]</c> 或 <c>[inviter, invitee]</c> 均产出严格升序去重条带，并在多线程双向交叉竞争下零死锁、完整释放。
    /// </summary>
    [Fact]
    public async Task PlayerCommitGates_InvitationStripes_OrderAscendingDeduplicateAndPreventCrossLockDeadlock()
    {
        var inviter = Guid.NewGuid();
        var invitee = Guid.NewGuid();

        var forward = PlayerCommitGates.StripesFor([invitee, inviter]);
        var reverse = PlayerCommitGates.StripesFor([inviter, invitee]);
        Assert.Equal(forward, reverse);
        if (forward.Length == 2)
            Assert.True(forward[0] < forward[1]);

        // 哈希同桶碰撞去重不自锁
        var duplicate = PlayerCommitGates.StripesFor([inviter, inviter]);
        Assert.Single(duplicate);

        // 16 路并发交叉争用同一邀请人与不同被邀请人（模拟并发邀请注册 + 并发里程碑发放）
        var activeInInviterGate = 0;
        var tasks = Enumerable.Range(0, 16).Select(async idx =>
        {
            var peer = Guid.NewGuid();
            var pair = idx % 2 == 0 ? new[] { peer, inviter } : new[] { inviter, peer };
            var stripes = PlayerCommitGates.StripesFor(pair);
            await PlayerCommitGates.AcquireAllAsync(stripes, CancellationToken.None);
            try
            {
                var concurrent = Interlocked.Increment(ref activeInInviterGate);
                Assert.Equal(1, concurrent);
                await Task.Yield();
                Interlocked.Decrement(ref activeInInviterGate);
            }
            finally
            {
                PlayerCommitGates.ReleaseAll(stripes);
            }
        });
        await Task.WhenAll(tasks);
    }

    private static PlayerStateBundle BuildBundle(Action<PlayerAggregate> arrange, DateTimeOffset? stampAt = null)
    {
        var at = stampAt ?? Baseline;
        var playerId = PlayerId.New();
        var accountId = AccountId.New();
        var player = PlayerAggregate.Create(playerId, accountId, "冷算校验修士", Baseline, Catalog.Fingerprint);
        arrange(player);
        var writes = SectionCodec.EncodeAggregate(player, at);
        var sections = writes.ToDictionary(
            w => w.SectionKind,
            w => new StoredSection(w.PlayerId, w.SectionKind, w.StateVersion, w.SchemaVersion, w.Codec,
                w.Payload.ToArray(), w.RawBytes, w.Checksum, w.UpdatedAt),
            StringComparer.Ordinal);
        var head = new PlayerStateHead(
            playerId.Value,
            player.StateVersion,
            SectionCodec.CurrentSchemaVersion,
            player.LastSimulatedAt,
            Catalog.Fingerprint,
            SectionCodec.ComputeHeadChecksum(sections.Values),
            at);
        return new PlayerStateBundle(
            new PlayerIdentity(playerId.Value, accountId.Value, player.DisplayName, Baseline),
            head,
            sections,
            []);
    }

    private static ComputeAdvanceJobRequest BuildJobRequest(PlayerStateBundle bundle, DateTimeOffset target)
    {
        var sections = bundle.Sections.Values
            .OrderBy(s => s.SectionKind, StringComparer.Ordinal)
            .Select(ComputeSectionCodec.ToWire)
            .ToArray();
        return new ComputeAdvanceJobRequest(
            PostgresComputeJobRepository.DeriveJobId(bundle.Identity.PlayerId, target.ToUnixTimeMilliseconds()),
            bundle.Identity.PlayerId,
            bundle.Identity.AccountId,
            bundle.Identity.DisplayName,
            bundle.Identity.CreatedAt.ToUnixTimeMilliseconds(),
            bundle.Head.StateVersion,
            bundle.Head.LastSimulatedAt.ToUnixTimeMilliseconds(),
            target.ToUnixTimeMilliseconds(),
            bundle.Head.Checksum,
            bundle.Head.GameDataFingerprint,
            sections,
            [],
            $"cold:{bundle.Identity.PlayerId:D}:{target.ToUnixTimeMilliseconds()}");
    }

    private static ComputeAdvanceJobResult RunNodeOverWire(ComputeAdvanceJobRequest request)
    {
        var wireReq = JsonSerializer.SerializeToUtf8Bytes(request, ServerJson.Options);
        var nodeJob = JsonSerializer.Deserialize<NodeJobRequest>(wireReq, WireJson)
            ?? throw new InvalidDataException("节点请求反序列化失败。");
        var nodeRes = NodeEngine.AdvanceAsync(nodeJob).GetAwaiter().GetResult();
        var wireRes = JsonSerializer.SerializeToUtf8Bytes(nodeRes, WireJson);
        return JsonSerializer.Deserialize<ComputeAdvanceJobResult>(wireRes, ServerJson.Options)
            ?? throw new InvalidDataException("节点结果反序列化失败。");
    }
}

/// <summary>
/// 第 39 轮 PostgreSQL 集成测试（<c>GA-FIX-20261212-33</c>）：
/// 并发携带同一邀请码注册新账号时，经预探测 + <c>PlayerCommitGates</c> 条带门 + <c>Serializable</c> 隔离级别与退避重试保证邀请人功德精确累加不丢账。
/// </summary>
[Collection("PostgresIntegration")]
[Trait("Category", "PostgresIntegration")]
public sealed class Round39PostgresFixesTests
{
    /// <summary>
    /// 验证 <see cref="PostgresAccountRepository.RegisterAsync"/> 无效邀请码快速拒绝，且多路并发受邀注册同一邀请人时全部入账成功、邀请人绑定功德精确等于 <c>N × SignupInviterMerit</c>。
    /// </summary>
    [Fact]
    public async Task RegisterAsync_ConcurrentInvitedSignupsForSameInviter_CommitAtomicallyWithoutLostMerit()
    {
        var connectionString = PostgresTestSchema.RequireConnectionString("第 39 轮并发邀请注册集成测试");
        var source = PostgresTestSchema.GetSharedDataSource(connectionString);
        await PostgresTestSchema.EnsureAsync(source);

        var options = new ServerOptions(
            "test", connectionString, 128,
            TimeSpan.FromSeconds(1), TimeSpan.FromSeconds(30),
            64, TimeSpan.FromSeconds(1), TimeSpan.FromDays(30),
            64 * 1024, 128, 1, 0, EnableSchemaBootstrap: false);
        var accounts = new PostgresAccountRepository(
            source, options, NullLogger<PostgresAccountRepository>.Instance, new PostgresOutboxRepository(source),
            new AccountRiskPolicyRegistry(), new AccountRiskHasher("r39-test-pepper"),
            PostgresTestSchema.TestPbkdf2Iterations);
        var assets = new PostgresAssetRepository(source);

        var inviterAccount = $"r39inv_{Guid.NewGuid():N}"[..18];
        var inviterReg = await accounts.RegisterAsync(inviterAccount, "invite-pass-123", null, null,
            new AccountRiskSignals(DeviceId: inviterAccount));
        Assert.True(inviterReg.Success);

        string inviteCode;
        await using (var cmd = source.CreateCommand("SELECT invite_code FROM identity.players WHERE player_id = $1"))
        {
            cmd.Parameters.Add(new NpgsqlParameter { Value = inviterReg.PlayerId!.Value });
            inviteCode = (string)(await cmd.ExecuteScalarAsync())!;
        }

        var badReg = await accounts.RegisterAsync($"r39bad_{Guid.NewGuid():N}"[..18], "invite-pass-123", null, "BADCODE999",
            new AccountRiskSignals(DeviceId: Guid.NewGuid().ToString("N")));
        Assert.False(badReg.Success);
        Assert.Equal("INVALID_INVITATION_CODE", badReg.ErrorCode);

        const int concurrentInvitees = 6;
        var signups = await Task.WhenAll(Enumerable.Range(0, concurrentInvitees).Select(i =>
        {
            var acc = $"r39u{i}_{Guid.NewGuid():N}"[..18];
            return accounts.RegisterAsync(acc, "invite-pass-123", null, inviteCode,
                new AccountRiskSignals(DeviceId: acc)).AsTask();
        }));

        Assert.All(signups, res => Assert.True(res.Success, $"{res.ErrorCode}: {res.Message}"));
        var inviterBalances = (await assets.LoadBalancesAsync(inviterReg.PlayerId!.Value))
            .ToDictionary(b => b.AssetId, b => b.Quantity, StringComparer.Ordinal);
        Assert.Equal(concurrentInvitees * InvitationRewards.SignupInviterMerit, inviterBalances[InvitationRewards.BoundMeritItemId], 9);
    }
}

using DaoHua.Ecs;
using Domain.Common;
using Domain.Economy;
using Domain.GameData;
using Domain.Player;
using Domain.Simulation;
using Server.Clean;
using Protocol;
using Xunit;

namespace Server.Tests;

/// <summary>
/// 战报日志引用标记门禁：{{item:id|名称|数量}} 中的名称必须来自配表真实名称。
/// 锻造/强化链把装备以物品引用语法记入日志，名称解析漏掉装备表时界面会裸显
/// `equipment.*` 标识——本测试锁定该回退分支不再退化。
/// </summary>
public sealed class SimulationLogMapperTests
{
    [Fact]
    public void ActionCompleted_EquipmentDelta_UsesCatalogNameInsteadOfRawId()
    {
        var catalog = LoadCatalogFiles("equipment/weapons.json");
        var at = DateTimeOffset.UnixEpoch;
        var simulationEvent = new SimulationEvent(
            at,
            "action.completed",
            "打造 枯藤法杖",
            new ActionId("forge.kuteng-staff"),
            new Dictionary<ItemId, double> { [new ItemId("equipment.kuteng-staff")] = 1 });

        var buffer = new PlayerLogBuffer(16);
        var logs = SimulationLogMapper.ToLogEvents([simulationEvent], catalog, buffer);

        var template = Assert.Single(logs).Template;
        Assert.Contains("{{item:equipment.kuteng-staff|枯藤法杖|1}}", template, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData(true, "强化成功：{{item:equipment.juling-pendant|聚灵佩}} 提升至 +1。")]
    [InlineData(false, "强化失败：{{item:equipment.juling-pendant|聚灵佩}} 回落至 +0。")]
    public void EnhancementRound_LogsNamedEquipmentReference(bool success, string expectedTemplate)
    {
        var catalog = LoadCatalogFiles("equipment/accessories.json", "actions/enhancement.json");
        var at = DateTimeOffset.UnixEpoch;
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "强化修士", at, catalog.Fingerprint);
        var equipmentId = new ItemId("equipment.juling-pendant");
        var equipmentKey = new AssetKey(equipmentId);
        var stoneKey = new AssetKey(new ItemId(EnhancementRules.SpiritStoneItemId));
        var wallet = new AssetWallet(player.PlayerId);
        wallet.Credit(equipmentKey, 1, "test");
        wallet.Credit(stoneKey, 500, "test");
        var intent = new ActionIntent(new ActionId("enhance.equipment"), 1, TargetItemId: equipmentId.Value);
        var prep = EnhancementRules.Resolve(player.Loadout, intent,
            new Dictionary<AssetKey, double> { [equipmentKey] = 1, [stoneKey] = 500 },
            catalog, 0, out _, out _);
        Assert.NotNull(prep);
        var instanceId = Enumerable.Range(1, 100).Select(n => new Guid(n, 0, 0, new byte[8]))
            .First(id => (EnhancementRules.Roll(id, 0, prep) == EnhancementRules.Outcome.Success) == success);
        player.EnqueuePriority(intent, at, catalog.Actions, actionInstanceId: instanceId);

        var events = SimulationEngine.AdvanceTo(player, at.AddSeconds(7), catalog, wallet).Events;
        var logs = SimulationLogMapper.ToLogEvents(events, catalog, new PlayerLogBuffer(16));
        var log = Assert.Single(logs, log => log.Template.StartsWith("强化", StringComparison.Ordinal));
        Assert.Equal(LogChannels.System, log.Channel);
        Assert.Equal(expectedTemplate, log.Template);
    }

    [Fact]
    public void DuelStagedSettled_DoesNotEmitLogEvent()
    {
        Assert.Null(LogChannels.FromEventCode("duel.staged.settled"));

        var catalog = LoadCatalogFiles("equipment/weapons.json");
        var at = DateTimeOffset.UnixEpoch;
        var simulationEvent = new SimulationEvent(
            at,
            "duel.staged.settled",
            "暂存物品入账：枯藤法杖 ×1。",
            null,
            new Dictionary<ItemId, double> { [new ItemId("equipment.kuteng-staff")] = 1 });

        var buffer = new PlayerLogBuffer(16);
        var logs = SimulationLogMapper.ToLogEvents([simulationEvent], catalog, buffer);

        Assert.Empty(logs);
        Assert.Empty(buffer.SnapshotRecent());
    }

    [Fact]
    public void ConsecutiveTemplates_DoNotFoldAcrossInterleavedNotificationSequence()
    {
        var catalog = LoadCatalogFiles("equipment/weapons.json");
        var buffer = new PlayerLogBuffer(16);
        var first = new SimulationEvent(DateTimeOffset.UnixEpoch, "action.blocked", "相同行动日志");
        var second = new SimulationEvent(DateTimeOffset.UnixEpoch.AddSeconds(2), "action.blocked", "相同行动日志");
        var events = new InterleavedEvents([first, second], () =>
            buffer.Append(new LogEventDto(buffer.NextSequence(), 1000, "邀请奖励通知")));

        var logs = SimulationLogMapper.ToLogEvents(events, catalog, buffer);

        Assert.Equal(new long[] { 1, 3 }, logs.Select(log => log.Sequence));
        Assert.All(logs, log => Assert.Equal(1, log.Count));
    }

    [Fact]
    public void LogBuffer_FoldsOnlyAdjacentSequenceRanges()
    {
        var buffer = new PlayerLogBuffer(16);
        buffer.Append(new LogEventDto(2, 2000, "采集", 2));
        buffer.Append(new LogEventDto(5, 5000, "采集", 2));
        buffer.Append(new LogEventDto(8, 8000, "采集", 3));

        var history = buffer.SnapshotRecent();
        Assert.Equal(2, history.Count);
        Assert.Equal((2L, 2), (history[0].Sequence, history[0].Count));
        Assert.Equal((8L, 5), (history[1].Sequence, history[1].Count));
    }

    [Fact]
    public void LogBuffer_RejectsUnknownChannelsWithoutChangingEitherQueue()
    {
        var buffer = new PlayerLogBuffer(1);
        buffer.Append(new LogEventDto(1, 10, "系统"));
        buffer.Append(new LogEventDto(2, 20, "战报", Channel: LogChannels.Combat));
        var before = buffer.SnapshotRecent();
        Assert.Throws<ArgumentException>(() => buffer.Append(new LogEventDto(3, 30, "越界", Channel: "other")));
        Assert.Equal(before, buffer.SnapshotRecent());
    }

    [Theory]
    [InlineData(0)]
    [InlineData(1)]
    [InlineData(7)]
    [InlineData(200)]
    public void LogBuffer_ChannelEvictionMatchesOrderedHistoryAndKeepsOldSnapshotsStable(int capacity)
    {
        var buffer = new PlayerLogBuffer(capacity);
        var expected = new List<LogEventDto>();
        var random = new Random(753);
        IReadOnlyList<LogEventDto>? earlier = null;
        LogEventDto[]? copy = null;
        for (var i = 0; i < 2000; i++)
        {
            var count = random.Next(1, 5);
            var sequence = buffer.NextSequenceRange(count + (i % 11 == 0 ? 1 : 0));
            var incoming = new LogEventDto(sequence, random.Next(1000), $"模板{random.Next(3)}", count,
                i % 7 == 0 ? LogChannels.System : LogChannels.Combat, i % 2 == 0 ? buffer.StreamId : "other");
            buffer.Append(incoming);
            if (expected.Count > 0 && expected[^1].Channel == incoming.Channel
                && expected[^1].Template == incoming.Template && expected[^1].Sequence + count == sequence)
            {
                var last = expected[^1];
                expected[^1] = last with
                {
                    Sequence = sequence, Count = last.Count + count,
                    TimestampUnixMilliseconds = Math.Max(last.TimestampUnixMilliseconds, incoming.TimestampUnixMilliseconds)
                };
            }
            else
            {
                expected.Add(incoming with { StreamId = buffer.StreamId });
                if (expected.Count(row => row.Channel == incoming.Channel) > capacity)
                    expected.RemoveAt(expected.FindIndex(row => row.Channel == incoming.Channel));
            }
            if (i == 500)
            {
                earlier = buffer.SnapshotRecent();
                copy = expected.ToArray();
            }
            if (i % 100 == 0) Assert.Equal(expected, buffer.SnapshotRecent());
        }
        Assert.Equal(expected, buffer.SnapshotRecent());
        Assert.Equal(copy, earlier);
    }

    [Fact]
    public void RecreatedLogBuffer_UsesNewStreamForSameLowSequence()
    {
        var catalog = LoadCatalogFiles("equipment/weapons.json");
        var events = new[] { new SimulationEvent(DateTimeOffset.UnixEpoch, "action.blocked", "相同行动日志") };
        var before = new PlayerLogBuffer(16);
        var after = new PlayerLogBuffer(16);

        var oldLog = Assert.Single(SimulationLogMapper.ToLogEvents(events, catalog, before));
        var newLog = Assert.Single(SimulationLogMapper.ToLogEvents(events, catalog, after));

        Assert.Equal(1, oldLog.Sequence);
        Assert.Equal(1, newLog.Sequence);
        Assert.True(Guid.TryParseExact(oldLog.StreamId, "D", out _));
        Assert.NotEqual(oldLog.StreamId, newLog.StreamId);
        Assert.Equal(before.StreamId, oldLog.StreamId);
        Assert.Equal(after.StreamId, newLog.StreamId);
        Assert.Equal(oldLog, Assert.Single(before.SnapshotRecent()));
        Assert.Equal(newLog, Assert.Single(after.SnapshotRecent()));
        after.Append(new LogEventDto(after.NextSequence(), 1000, "外部邀请通知"));
        Assert.All(after.SnapshotRecent(), log => Assert.Equal(after.StreamId, log.StreamId));
    }

    /// <summary>
    /// 离线长挂机产出的前序关键系统提示（如 offline.capped）后接超过 200 条同模板行动完成事件时，
    /// 反向扫描必须按折叠后组数计数：保留全部 240 次折叠计数且绝不吞没队首的 offline.capped。
    /// </summary>
    [Fact]
    public void ToLogEvents_PreservesEarlySystemLogWhen240ConsecutiveActionLogsFoldIntoOneGroup()
    {
        var catalog = LoadCatalogFiles("equipment/weapons.json");
        var buffer = new PlayerLogBuffer(200);
        var events = new List<SimulationEvent>(241)
        {
            new(DateTimeOffset.UnixEpoch, "offline.capped", "离线修行已达上限 48 小时。")
        };
        for (var i = 1; i <= 240; i++)
        {
            events.Add(new SimulationEvent(
                DateTimeOffset.UnixEpoch.AddSeconds(i * 10),
                "action.completed",
                "打造 枯藤法杖",
                new ActionId("forge.kuteng-staff"),
                new Dictionary<ItemId, double> { [new ItemId("equipment.kuteng-staff")] = 1 }));
        }

        var logs = SimulationLogMapper.ToLogEvents(events, catalog, buffer);
        Assert.Equal(2, logs.Count);
        Assert.Equal("离线修行已达上限 48 小时。", logs[0].Template);
        Assert.Equal(1, logs[0].Count);
        Assert.Contains("打造 枯藤法杖", logs[1].Template, StringComparison.Ordinal);
        Assert.Equal(240, logs[1].Count);
    }

    /// <summary>
    /// 队列非空时即便当拍未标脏 ActionQueue，只要发起单次 inspectedUnit 内视请求或关联段变化，
    /// ProtocolSnapshotMapper.BuildDelta 也必须把 action_queue 纳入候选编码下发。
    /// </summary>
    [Fact]
    public void BuildDelta_ReencodesActionQueueWhenInspectedUnitRequestedWithoutQueueDirtyBit()
    {
        var catalog = GameDataCatalog.BuiltIn;
        var at = new DateTimeOffset(2026, 12, 10, 0, 0, 0, TimeSpan.Zero);
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "增量队列校验者", at, catalog.Fingerprint);
        var cultAction = catalog.Actions.All.First();
        player.Enqueue(new ActionIntent(cultAction.Id, 2), at, catalog.Actions);
        Domain.Combat.PlayerAttributeResolver.Apply(player, catalog);
        var snap1 = new PlayerRuntimeSnapshot(
            player.PlayerId.Value,
            player.AccountId.Value.ToString("D"),
            player.DisplayName,
            1,
            at,
            player.ExportState(),
            1,
            [],
            TouchedSections: null,
            WireAttributesChanged: false);

        _ = ProtocolSnapshotMapper.BuildDelta(
            snap1, catalog.Fingerprint, catalog, null,
            null, null, out var baselineChecksums, out var baselineAssets);

        // 仅触及 Loadout（未触及 ActionQueue）但队列非空：修改基线中 action_queue 校验和模拟跨段投影变化，验证候选集放行重编码。
        var tamperedBaseline = new Dictionary<string, string>(baselineChecksums, StringComparer.Ordinal)
        {
            ["action_queue"] = "stale-checksum"
        };
        var loadoutOnly = new HashSet<PlayerSectionKind> { PlayerSectionKind.Loadout };
        var snap2 = snap1 with { StateVersion = 2, TouchedSections = loadoutOnly, WireAttributesChanged = false };
        var delta = ProtocolSnapshotMapper.BuildDelta(
            snap2, catalog.Fingerprint, catalog, loadoutOnly,
            tamperedBaseline, baselineAssets, out _, out _);
        Assert.Contains(delta.ChangedSections, s => s.Section == "action_queue");
    }

    /// <summary>在两条模拟事件之间确定性插入外部通知，复现多来源共享日志缓冲的序号交错。</summary>
    private sealed class InterleavedEvents(SimulationEvent[] events, Action onSecondRead) : IReadOnlyList<SimulationEvent>
    {
        public int Count => events.Length;
        public SimulationEvent this[int index]
        {
            get
            {
                if (index == 1) onSecondRead();
                return events[index];
            }
        }
        public IEnumerator<SimulationEvent> GetEnumerator() => ((IEnumerable<SimulationEvent>)events).GetEnumerator();
        System.Collections.IEnumerator System.Collections.IEnumerable.GetEnumerator() => GetEnumerator();
    }

    /// <summary>
    /// 按配置相对路径过滤 Domain 程序集内嵌的游戏数据并走正式解析链构建目录
    /// （与 EnhancementContractTests 同一装载口径，保证读取的就是随镜像发布的配表）。
    /// </summary>
    private static GameDataCatalog LoadCatalogFiles(params string[] relativePaths)
    {
        var assembly = typeof(GameDataCatalog).Assembly;
        var documents = assembly.GetManifestResourceNames()
            .Select(name => name.Replace('\\', '/'))
            .Zip(assembly.GetManifestResourceNames())
            .Where(pair => relativePaths.Any(path =>
                pair.First.EndsWith(path, StringComparison.OrdinalIgnoreCase)
                || pair.First.EndsWith(path.Replace('/', '.'), StringComparison.OrdinalIgnoreCase)))
            .Select(pair => pair.Second)
            .Select(name =>
            {
                using var stream = assembly.GetManifestResourceStream(name)!;
                var bytes = new byte[stream.Length];
                var read = stream.Read(bytes, 0, bytes.Length);
                return (ReadOnlyMemory<byte>)bytes.AsMemory(0, read);
            }).ToArray();
        Assert.True(documents.Length == relativePaths.Length,
            $"未找到全部内嵌配置：{string.Join(", ", relativePaths)}");
        return GameDataCatalog.Parse(documents);
    }
}

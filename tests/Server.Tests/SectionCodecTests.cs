using Domain.Combat;
using Domain.Common;
using Domain.GameData;
using Domain.Persistence;
using Domain.Player;
using Server.Clean;
using System.IO.Compression;
using System.Text.Json;
using Xunit;
using CleanSectionCodec = Domain.Persistence.SectionCodec;

namespace Server.Tests;

/// <summary>
/// 分段编解码门禁：大载荷 Brotli 压缩、checksum 防篡改、聚合分段指纹打标、
/// Settings 槽位字段序列化兼容，以及写项/刷写队列项的边界校验。
/// </summary>
public sealed class SectionCodecTests
{
    [Fact]
    public void EquipmentStatOrder_RoundTripsAndRollsBackWithoutChangingEquipment()
    {
        var now = DateTimeOffset.UtcNow;
        var aggregate = PlayerAggregate.Create(new PlayerId(Guid.NewGuid()), new AccountId(Guid.NewGuid()), "顺位测试", now, "fp");
        var checkpoint = aggregate.CaptureSectionCheckpoint(PlayerSectionKind.Loadout);
        var original = aggregate.ExportState().Loadout.EquipmentStatOrder;
        var order = original.Reverse().ToArray();
        aggregate.Loadout.SetEquipmentStatOrder(order);
        var decoded = DecodeBundleAggregate(aggregate, now);
        Assert.Equal(order, PlayerAggregate.Restore(decoded).Loadout.EquipmentStatOrder);
        aggregate.RestoreSectionCheckpoint(PlayerSectionKind.Loadout, checkpoint);
        Assert.Equal(original, aggregate.ExportState().Loadout.EquipmentStatOrder);
        Assert.Throws<DomainException>(() => PlayerAggregate.Restore(decoded with
        {
            Loadout = decoded.Loadout with { EquipmentStatOrder = [.. order.Skip(1), order[1]] }
        }));
    }

    /// <summary>大载荷自动走 Brotli 压缩，经 checksum 校验往返还原。</summary>
    [Fact]
    public void LargePayload_UsesBrotliAndRoundTripsWithChecksum()
    {
        var playerId = Guid.NewGuid();
        var value = new { text = new string('道', 2000), value = 42d };
        var encoded = CleanSectionCodec.Encode(playerId, PlayerSectionKinds.Progression, 3, value, DateTimeOffset.UtcNow);
        Assert.Equal(playerId, encoded.PlayerId);
        Assert.True(encoded.RawBytes > encoded.StoredBytes);
        var stored = new StoredSection(encoded.PlayerId, encoded.SectionKind, encoded.StateVersion, encoded.SchemaVersion, encoded.Codec, encoded.Payload.ToArray(), encoded.RawBytes, encoded.Checksum, encoded.UpdatedAt);
        var restored = CleanSectionCodec.Decode<Dictionary<string, JsonElement>>(stored);
        Assert.Equal(42d, restored["value"].GetDouble());
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void DecodeRaw_SlicesAndPublishedValuesStayIndependentAcrossPlayers(bool compress)
    {
        var now = DateTimeOffset.UtcNow;
        var original = new string('a', 64 * 1024 + 5);
        var write = CleanSectionCodec.Encode(Guid.NewGuid(), PlayerSectionKinds.Settings, 7, original, now, compress: compress);
        Assert.Equal(compress ? CleanSectionCodec.BrotliJson : CleanSectionCodec.RawJson, write.Codec);
        var bytes = new byte[write.Payload.Length + 10];
        write.Payload.Span.CopyTo(bytes.AsSpan(5));
        var slice = bytes.AsMemory(5, write.Payload.Length);
        (write with { Payload = slice }).VerifyIntegrity();
        var raw = CleanSectionCodec.DecodeRaw(write.Codec, slice);
        var stored = new StoredSection(write.PlayerId, write.SectionKind, write.StateVersion, write.SchemaVersion,
            write.Codec, slice.ToArray(), write.RawBytes, write.Checksum, now);
        var decoded = CleanSectionCodec.Decode<JsonElement>(stored);
        Array.Clear(bytes);
        Array.Clear(stored.Payload);

        var other = CleanSectionCodec.Encode(Guid.NewGuid(), PlayerSectionKinds.Settings, 1,
            new string('b', original.Length), now, compress: compress);
        other.VerifyIntegrity();
        Assert.Equal(original, JsonSerializer.Deserialize<string>(raw));
        Assert.Equal(original, decoded.GetString());
    }

    [Fact]
    public void Brotli_ExactLimitSucceedsAndOverflowOrMissingOutputIsRejected()
    {
        const int limit = 4 * 1024 * 1024;
        var now = DateTimeOffset.UtcNow;
        var write = CleanSectionCodec.Encode(Guid.NewGuid(), PlayerSectionKinds.Settings, 1, new string('x', limit - 2), now);
        Assert.Equal(limit, write.RawBytes);
        Assert.Equal(CleanSectionCodec.BrotliJson, write.Codec);
        write.VerifyIntegrity();
        Assert.Equal(limit, CleanSectionCodec.DecodeRaw(write.Codec, write.Payload).Length);
        var truncated = write with { Payload = write.Payload[..1] };
        Assert.Throws<InvalidDataException>(truncated.VerifyIntegrity);

        using var overflow = new MemoryStream();
        using (var stream = new BrotliStream(overflow, CompressionLevel.Fastest, leaveOpen: true))
            stream.Write(new byte[limit + 1]);
        var oversized = write with { Payload = overflow.ToArray() };
        Assert.Throws<InvalidDataException>(() => CleanSectionCodec.DecodeRaw(oversized.Codec, oversized.Payload));
        Assert.Throws<InvalidDataException>(oversized.VerifyIntegrity);
        var stored = new StoredSection(write.PlayerId, write.SectionKind, write.StateVersion, write.SchemaVersion,
            write.Codec, oversized.Payload.ToArray(), write.RawBytes, write.Checksum, now);
        Assert.False(CleanSectionCodec.TryRepairSection(stored, out _));
        write.VerifyIntegrity();
    }

    /// <summary>载荷任一字节被篡改时解码必须抛 InvalidDataException（checksum 防静默损坏）。</summary>

    [Fact]
    public void TamperedPayload_IsRejected()
    {
        var encoded = CleanSectionCodec.Encode(Guid.NewGuid(), PlayerSectionKinds.Combat, 1, new { hitpoints = 10d }, DateTimeOffset.UtcNow);
        var payload = encoded.Payload.ToArray();
        payload[0] ^= 0x01;
        var stored = new StoredSection(encoded.PlayerId, encoded.SectionKind, encoded.StateVersion, encoded.SchemaVersion, encoded.Codec, payload, encoded.RawBytes, encoded.Checksum, encoded.UpdatedAt);
        Assert.Throws<InvalidDataException>(() => CleanSectionCodec.Decode<JsonElement>(stored));
    }
    /// <summary>聚合编码产出全部 8 个领域分段，且统一打上当前配表指纹。</summary>

    [Fact]
    public void AggregateEncoding_EmitsOnlyDomainDirtySections()
    {
        var aggregate = PlayerAggregate.Create(new PlayerId(Guid.NewGuid()), new AccountId(Guid.NewGuid()), "测试修士", DateTimeOffset.UtcNow, "fp");
        var sections = CleanSectionCodec.EncodeAggregate(aggregate, DateTimeOffset.UtcNow, 1);
        Assert.Equal(8, sections.Count);
        Assert.Contains(sections, section => section.SectionKind == PlayerSectionKinds.ActionQueue);
        Assert.All(sections, section => Assert.Equal("fp", section.GameDataFingerprint));
    }
    /// <summary>autoUseSlots 始终序列化 remainingDurationSeconds；缺该字段的旧载荷反序列化默认 0。</summary>

    [Fact]
    public void SettingsSectionAlwaysSerializesRemainingDurationAndLegacySlotsDefaultToZero()
    {
        var aggregate = PlayerAggregate.Create(new PlayerId(Guid.NewGuid()), new AccountId(Guid.NewGuid()), "槽位序列化", DateTimeOffset.UtcNow, "fp");
        aggregate.ConfigureAutoUse("exploration", 0, "item.qi-gathering-pill", 1, true);
        var settingsWrite = CleanSectionCodec.EncodeAggregate(aggregate, DateTimeOffset.UtcNow, 1)
            .Single(write => write.SectionKind == PlayerSectionKinds.Settings);
        var stored = new StoredSection(
            settingsWrite.PlayerId,
            settingsWrite.SectionKind,
            settingsWrite.StateVersion,
            settingsWrite.SchemaVersion,
            settingsWrite.Codec,
            settingsWrite.Payload.ToArray(),
            settingsWrite.RawBytes,
            settingsWrite.Checksum,
            settingsWrite.UpdatedAt);

        var payload = CleanSectionCodec.Decode<JsonElement>(stored);
        var slot = payload.GetProperty("autoUseSlots")[0];
        Assert.True(slot.TryGetProperty("remainingDurationSeconds", out var remaining));
        Assert.Equal(0d, remaining.GetDouble());

        var legacy = JsonSerializer.Deserialize<AutoUseSlotState>(
            "{\"actionType\":\"cultivation\",\"slotIndex\":0,\"itemId\":\"item.qi-gathering-pill\",\"quantity\":1,\"enabled\":true}",
            ServerJson.Options);
        Assert.NotNull(legacy);
        Assert.Equal(0d, legacy.RemainingDurationSeconds);
    }
    /// <summary>进行中参与绑定的 +∞ 散场时刻以 null 落盘并还原为 +∞；NaN/-∞ 仍被 strict 口径拒绝。</summary>
    [Fact]
    public void ParticipationBinding_InfiniteEnd_RoundTripsAsNull()
    {
        var member = new ActionParticipantSnapshot(
            Guid.NewGuid().ToString("D"), "甲", 1, 0, 0, 100, 60,
            new CombatantStats(100, 10, 5, 2), []);
        var spec = new ActionParticipationSpec(
            Guid.NewGuid().ToString("N"), "encounter.test", "node.test", 1, 0, 0, [member])
        { ActionId = new ActionId("combat.hunt-qi-beast") };
        var playerId = Guid.NewGuid();
        var now = DateTimeOffset.UtcNow;

        var openEnd = CleanSectionCodec.Encode(
            playerId, PlayerSectionKinds.ActionQueue, 1,
            new ActionParticipationBinding(spec), now, compress: false);
        Assert.Equal(CleanSectionCodec.RawJson, openEnd.Codec);
        Assert.Contains("\"endsAtUnixSeconds\":\"Infinity\"", System.Text.Encoding.UTF8.GetString(openEnd.Payload.Span));
        var storedOpen = new StoredSection(playerId, openEnd.SectionKind, openEnd.StateVersion,
            openEnd.SchemaVersion, openEnd.Codec, openEnd.Payload.ToArray(), openEnd.RawBytes, openEnd.Checksum, now);
        var restored = CleanSectionCodec.Decode<ActionParticipationBinding>(storedOpen);
        Assert.True(double.IsPositiveInfinity(restored.EndsAtUnixSeconds));

        var ended = CleanSectionCodec.Encode(
            playerId, PlayerSectionKinds.ActionQueue, 1,
            new ActionParticipationBinding(spec, 1234.5), now, compress: false);
        var storedEnded = new StoredSection(playerId, ended.SectionKind, ended.StateVersion,
            ended.SchemaVersion, ended.Codec, ended.Payload.ToArray(), ended.RawBytes, ended.Checksum, now);
        Assert.Equal(1234.5, CleanSectionCodec.Decode<ActionParticipationBinding>(storedEnded).EndsAtUnixSeconds);
    }
    /// <summary>
    /// 校验元数据漂移自愈：checksum 或 rawBytes 与载荷脱节时 TryRepairSection 产出修正行，
    /// 修正行经 Decode 校验通过；载荷本体损坏返回 false 不可自愈。
    /// </summary>
    [Fact]
    public void DriftedChecksum_TryRepairSectionProducesCorrectedRow()
    {
        var playerId = Guid.NewGuid();
        var now = DateTimeOffset.UtcNow;
        var encoded = CleanSectionCodec.Encode(playerId, PlayerSectionKinds.Progression, 7,
            new { realmLevel = 3d, normalKills = 42d }, now);
        // 复现生产事故形态：载荷完好、checksum 字段漂移成别的值。
        var drifted = new StoredSection(playerId, encoded.SectionKind, encoded.StateVersion,
            encoded.SchemaVersion, encoded.Codec, encoded.Payload.ToArray(), encoded.RawBytes,
            new string('0', 64), now);
        Assert.Throws<InvalidDataException>(() => CleanSectionCodec.Decode<JsonElement>(drifted));

        Assert.True(CleanSectionCodec.TryRepairSection(drifted, out var corrected));
        Assert.NotNull(corrected);
        Assert.Equal(encoded.Checksum, corrected!.Checksum);
        Assert.Equal(encoded.RawBytes, corrected.RawBytes);
        Assert.Equal(3d, CleanSectionCodec.Decode<JsonElement>(corrected).GetProperty("realmLevel").GetDouble());

        // 一致行不产生修正；载荷本体损坏（Brotli 无法解码）返回 false。
        Assert.True(CleanSectionCodec.TryRepairSection(corrected, out var healthy));
        Assert.Null(healthy);
        var corrupt = drifted with { Payload = new byte[] { 0xFF, 0x00, 0x13 }, Codec = CleanSectionCodec.BrotliJson };
        Assert.False(CleanSectionCodec.TryRepairSection(corrupt, out _));
    }

    /// <summary>落库深度校验：载荷与 checksum/rawBytes 脱节的写项被拒绝，一致写项放行。</summary>
    [Fact]
    public void SectionWrite_VerifyIntegrity_RejectsPayloadChecksumDrift()
    {
        var playerId = Guid.NewGuid();
        var now = DateTimeOffset.UtcNow;
        var write = CleanSectionCodec.Encode(playerId, PlayerSectionKinds.Progression, 1,
            new { realmLevel = 1d }, now);
        write.VerifyIntegrity();

        Assert.Throws<InvalidDataException>(() =>
            (write with { Checksum = new string('f', 64) }).VerifyIntegrity());
        var other = CleanSectionCodec.Encode(playerId, PlayerSectionKinds.Progression, 1,
            new { realmLevel = 999d }, now);
        Assert.Throws<InvalidDataException>(() =>
            (write with { Payload = other.Payload }).VerifyIntegrity());
    }

    /// <summary>SectionWrite 校验拒绝未知 codec 与超过 4MB 的载荷。</summary>

    [Fact]
    public void SectionWrite_RejectsUnsupportedCodecAndOversizedPayload()
    {
        var playerId = Guid.NewGuid();
        var now = DateTimeOffset.UtcNow;
        Assert.Throws<ArgumentException>(() => new SectionWrite(
            playerId,
            PlayerSectionKinds.Progression,
            1,
            CleanSectionCodec.CurrentSchemaVersion,
            "gzip",
            new byte[] { 1 },
            1,
            new string('a', 64),
            now).Validate());
        Assert.Throws<ArgumentException>(() => new SectionWrite(
            playerId,
            PlayerSectionKinds.Progression,
            1,
            CleanSectionCodec.CurrentSchemaVersion,
            CleanSectionCodec.RawJson,
            new byte[4 * 1024 * 1024 + 1],
            4 * 1024 * 1024 + 1,
            new string('a', 64),
            now).Validate());
    }
    /// <summary>首重未过也必须单独保存开劫记录与层数，不能依赖品阶或待凝丹进度。</summary>
    [Theory]
    [InlineData(0d)]
    [InlineData(3d)]
    public void JindanWithoutClearedWaves_RoundTripsStartAndFailureStacks(double stacks)
    {
        var now = DateTimeOffset.UtcNow;
        var state = PlayerAggregate.Create(new PlayerId(Guid.NewGuid()), new AccountId(Guid.NewGuid()), "渡劫", now, "fp").ExportState();
        var player = PlayerAggregate.Restore(state with
        {
            Progression = state.Progression with { JindanHasStarted = true, JindanFailureStacks = stacks }
        });

        var decoded = DecodeBundleAggregate(player, now).Progression;
        Assert.True(decoded.JindanHasStarted);
        Assert.Equal(stacks, decoded.JindanFailureStacks);
    }

    /// <summary>迁移仅推进标签，无在途远征时，品阶或待凝丹记录能证明已开劫。</summary>
    [Theory]
    [InlineData(false, false, false)]
    [InlineData(true, false, true)]
    [InlineData(false, true, true)]
    public void JindanMissingFields_RestoresStartFromProgressOnly(bool graded, bool pending, bool started)
    {
        var now = DateTimeOffset.UtcNow;
        var state = PlayerAggregate.Create(new PlayerId(Guid.NewGuid()), new AccountId(Guid.NewGuid()), "择道", now, "fp").ExportState();
        var progress = new Dictionary<string, int> { [JindanRules.PathTianzhu] = 1 };
        var fields = JsonSerializer.SerializeToElement(state.Progression with
        {
            JindanSelectedPathId = graded ? null : JindanRules.PathTianzhu,
            JindanPathGrades = graded ? progress : null,
            JindanPendingWaves = pending ? progress : null
        }, PersistenceJson.Options).EnumerateObject()
            .Where(p => p.Name is not ("jindanHasStarted" or "jindanFailureStacks"))
            .ToDictionary(p => p.Name, p => p.Value);
        var write = CleanSectionCodec.Encode(state.PlayerId.Value, PlayerSectionKinds.Progression, state.StateVersion, fields, now);
        var loaded = CleanSectionCodec.DecodeProgression(ToStored(write));
        var restored = PlayerAggregate.Restore(state with { Progression = loaded }).ExportState().Progression;
        Assert.Equal(started, restored.JindanHasStarted);
        Assert.Equal(0d, restored.JindanFailureStacks);
    }

    /// <summary>settings 分段离线锚点：在线（null）与离线（有值）两种形态整包往返一致。</summary>
    [Fact]
    public void SettingsOfflineSinceAt_RoundTripsNullAndValue()
    {
        var now = DateTimeOffset.UtcNow;
        var online = PlayerAggregate.Create(new PlayerId(Guid.NewGuid()), new AccountId(Guid.NewGuid()), "在线锚点", now, "fp");
        var onlineDecoded = DecodeBundleAggregate(online, now);
        Assert.Null(onlineDecoded.OfflineSinceAt);
        Assert.Equal(PresenceState.Online, onlineDecoded.Presence);

        var offline = PlayerAggregate.Create(new PlayerId(Guid.NewGuid()), new AccountId(Guid.NewGuid()), "离线锚点", now, "fp");
        var disconnectedAt = now.AddMinutes(-7);
        offline.SetPresence(PresenceState.Offline, disconnectedAt);
        var offlineDecoded = DecodeBundleAggregate(offline, now);
        Assert.Equal(disconnectedAt, offlineDecoded.OfflineSinceAt);
        Assert.Equal(PresenceState.Offline, offlineDecoded.Presence);
    }

    /// <summary>v30 及更早的 settings 载荷不含 offlineSinceAt：可缺省解码为 null 锚点，presence 不受影响。</summary>
    [Fact]
    public void SettingsWithoutOfflineSinceAt_DecodesAnchorAsNull()
    {
        var now = DateTimeOffset.UtcNow;
        var aggregate = PlayerAggregate.Create(new PlayerId(Guid.NewGuid()), new AccountId(Guid.NewGuid()), "旧档", now, "fp");
        aggregate.SetPresence(PresenceState.Offline, now.AddMinutes(-3));
        var state = aggregate.ExportState();
        var writes = CleanSectionCodec.EncodeAggregateFull(state, now);
        var sections = writes.ToDictionary(write => write.SectionKind, ToStored, StringComparer.Ordinal);

        // 手工剔除载荷里的 offlineSinceAt 字段，模拟旧 schema 载荷（checksum 随编码重算）。
        var settingsWrite = writes.Single(write => write.SectionKind == PlayerSectionKinds.Settings);
        using var document = JsonDocument.Parse(CleanSectionCodec.DecodeRaw(settingsWrite.Codec, settingsWrite.Payload.ToArray()));
        var legacyFields = document.RootElement.EnumerateObject()
            .Where(property => property.Name != "offlineSinceAt")
            .ToDictionary(property => property.Name, property => property.Value.Clone());
        var legacyWrite = CleanSectionCodec.Encode(aggregate.PlayerId.Value, PlayerSectionKinds.Settings,
            state.StateVersion, legacyFields, now);
        sections[PlayerSectionKinds.Settings] = ToStored(legacyWrite);

        var bundle = new PlayerStateBundle(
            new PlayerIdentity(state.PlayerId.Value, state.AccountId.Value, state.DisplayName, state.CreatedAt),
            new PlayerStateHead(state.PlayerId.Value, state.StateVersion, CleanSectionCodec.CurrentSchemaVersion,
                state.LastSimulatedAt, state.GameDataFingerprint, CleanSectionCodec.ComputeHeadChecksum(sections.Values), now),
            sections, []);
        var decoded = CleanSectionCodec.DecodeAggregate(bundle);
        Assert.Null(decoded.OfflineSinceAt);
        Assert.Equal(PresenceState.Offline, decoded.Presence);
    }

    /// <summary>整包编码→StoredSection→DecodeAggregate 往返，返回还原后的聚合状态头字段。</summary>
    private static PlayerAggregateState DecodeBundleAggregate(PlayerAggregate aggregate, DateTimeOffset now)
    {
        var state = aggregate.ExportState();
        var writes = CleanSectionCodec.EncodeAggregateFull(state, now);
        var sections = writes.ToDictionary(write => write.SectionKind, ToStored, StringComparer.Ordinal);
        var bundle = new PlayerStateBundle(
            new PlayerIdentity(state.PlayerId.Value, state.AccountId.Value, state.DisplayName, state.CreatedAt),
            new PlayerStateHead(state.PlayerId.Value, state.StateVersion, CleanSectionCodec.CurrentSchemaVersion,
                state.LastSimulatedAt, state.GameDataFingerprint, CleanSectionCodec.ComputeHeadChecksum(sections.Values), now),
            sections, []);
        return CleanSectionCodec.DecodeAggregate(bundle);
    }

    private static StoredSection ToStored(SectionWrite write)
        => new(write.PlayerId, write.SectionKind, write.StateVersion, write.SchemaVersion,
            write.Codec, write.Payload.ToArray(), write.RawBytes, write.Checksum, write.UpdatedAt);

    /// <summary>刷写队列项在应用（requireLease）时必须携带非空租约令牌。</summary>

    [Fact]
    public void FlushQueueItem_RequiresLeaseWhenApplying()
    {
        var encoded = CleanSectionCodec.Encode(Guid.NewGuid(), PlayerSectionKinds.Settings, 1, new { locale = "zh-CN" }, DateTimeOffset.UtcNow);
        var item = new FlushQueueItem(
            0,
            encoded.PlayerId,
            encoded.SectionKind,
            encoded.StateVersion,
            encoded.SchemaVersion,
            encoded.Codec,
            encoded.Payload.ToArray(),
            encoded.RawBytes,
            encoded.Checksum,
            encoded.UpdatedAt,
            0,
            encoded.UpdatedAt,
            Guid.Empty);
        Assert.Throws<ArgumentException>(() => item.Validate(requireLease: true));
        (item with { LeaseToken = Guid.NewGuid() }).Validate(requireLease: true);
    }
}

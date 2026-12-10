using DaoHua.Ecs;
using Server.Clean;

namespace Server;

/// <summary>
/// 主服校验（及按采样率独立重演）ComputeNode 候选结果。
/// 默认（verifySampleRate = 0）直接信任经 COMPUTE_TOKEN 鉴权的自有节点输出，只执行身份、版本、时钟、section 编码/校验和与资产增量合法性校验；
/// 采样命中或 verifySampleRate = 1 时以冻结基线装载独立 ECS 世界重演并逐字节比对。
/// </summary>
public sealed class EcsComputeResultVerifier(GameDataCatalog gameData, double verifySampleRate = 1.0) : IComputeResultVerifier, IDisposable
{
    private readonly double _verifySampleRate = double.IsFinite(verifySampleRate)
        ? Math.Clamp(verifySampleRate, 0.0, 1.0)
        : throw new ArgumentOutOfRangeException(nameof(verifySampleRate), "重演采样率必须在 0..1。");

    // 独立 ECS 补算重演分条带：单引擎内部门串行（18ms/单任务，串行 2000 任务达 37s 超 30s 门禁）；
    // 封顶 2~4 条带让多任务重演并行化，条带数对齐 2c 生产宿主并发预算。
    private readonly DeterministicCatchUpEngine[] _engines = Enumerable.Range(0, Math.Clamp(Environment.ProcessorCount, 2, 4))
        .Select(_ => new DeterministicCatchUpEngine(gameData))
        .ToArray();

    /// <summary>校验远端算力节点提交的离线补算结果：执行身份/版本/时间戳边界检查，并按采样率或强制规则交由本地 ECS 引擎独立重演比对字节一致性。</summary>
    public async ValueTask<ComputeVerificationResult> VerifyAsync(
        ComputeAdvanceJobRequest request,
        ComputeAdvanceJobResult candidate,
        CancellationToken cancellationToken = default)
    {
        try
        {
            ArgumentNullException.ThrowIfNull(request);
            ArgumentNullException.ThrowIfNull(candidate);
            if (candidate.JobId != request.JobId || candidate.PlayerId != request.PlayerId)
                return ComputeVerificationResult.Rejected("结果身份与冻结任务不一致。");
            if (!candidate.Success)
                return ComputeVerificationResult.Rejected("失败结果不得进入可信补算验证写回。");
            if (candidate.SourceStateVersion != request.SourceStateVersion
                || candidate.TargetStateVersion < candidate.SourceStateVersion)
                return ComputeVerificationResult.Rejected("结果版本与冻结任务不一致。");
            if (candidate.LastSimulatedAtUnixMilliseconds < request.FromUnixMilliseconds
                || candidate.LastSimulatedAtUnixMilliseconds > request.TargetUnixMilliseconds)
                return ComputeVerificationResult.Rejected("结果模拟时钟超出冻结任务时间窗。");
            if (!ComputeDispatcherWorker.HasValidAssetBalances(request.AssetBalances))
                return ComputeVerificationResult.Rejected($"任务资产余额快照无效或行数超过上限 {ComputeDispatchContract.MaxAssetBalancesPerJob}。");

            var candidateDeltas = ComputeDispatcherWorker.ValidateAndMergeAssetDeltas(
                request.PlayerId, request, candidate.AssetDeltas, gameData);
            var candidateWrites = ParseCandidateSections(request.PlayerId, candidate);
            if (candidate.TargetStateVersion == candidate.SourceStateVersion && candidateWrites.Count != 0)
                return ComputeVerificationResult.Rejected("版本未前进的结果不得携带 section。");

            var shouldReplay = _verifySampleRate >= 1.0
                || (_verifySampleRate > 0.0 && Random.Shared.NextDouble() < _verifySampleRate);
            if (!shouldReplay)
            {
                return new ComputeVerificationResult(
                    true,
                    null,
                    candidateWrites.Values.ToArray(),
                    candidateDeltas,
                    candidate.SourceStateVersion,
                    candidate.TargetStateVersion,
                    DateTimeOffset.FromUnixTimeMilliseconds(candidate.LastSimulatedAtUnixMilliseconds));
            }

            var replay = await ReplayAsync(request, cancellationToken).ConfigureAwait(false);

            if (replay.SourceStateVersion != candidate.SourceStateVersion
                || replay.TargetStateVersion != candidate.TargetStateVersion
                || replay.LastSimulatedAt.ToUnixTimeMilliseconds() != candidate.LastSimulatedAtUnixMilliseconds)
                return ComputeVerificationResult.Rejected("独立重演版本或实际模拟时钟与节点结果不一致。");

            var expectedDeltas = MergeReplayAssetDeltas(request.PlayerId, replay.AssetDeltas);
            if (!expectedDeltas.SequenceEqual(candidateDeltas))
                return ComputeVerificationResult.Rejected("独立重演资产增量与节点结果不一致。");

            var writes = CompareSections(replay.Sections, candidateWrites);
            if (replay.TargetStateVersion == replay.SourceStateVersion && writes.Count != 0)
                return ComputeVerificationResult.Rejected("版本未前进的结果不得携带 section。");

            return new ComputeVerificationResult(
                true,
                null,
                writes,
                expectedDeltas,
                replay.SourceStateVersion,
                replay.TargetStateVersion,
                replay.LastSimulatedAt);
        }
        catch (Exception exception) when (IsExpectedReplayRejection(exception))
        {
            return ComputeVerificationResult.Rejected($"独立重演拒绝：{exception.Message}");
        }
    }

    /// <summary>
    /// 主服本地执行入口（§14.4）：独立重演产物本身即可信结果，作为写回依据直接返回；
    /// 不再携带候选比较。解码/领域异常与 <see cref="VerifyAsync"/> 同口径转 Rejected。
    /// </summary>
    public async ValueTask<ComputeVerificationResult> ExecuteAsync(
        ComputeAdvanceJobRequest request,
        CancellationToken cancellationToken = default)
    {
        try
        {
            ArgumentNullException.ThrowIfNull(request);
            var replay = await ReplayAsync(request, cancellationToken).ConfigureAwait(false);
            return new ComputeVerificationResult(
                true,
                null,
                replay.Sections,
                MergeReplayAssetDeltas(request.PlayerId, replay.AssetDeltas),
                replay.SourceStateVersion,
                replay.TargetStateVersion,
                replay.LastSimulatedAt);
        }
        catch (Exception exception) when (IsExpectedReplayRejection(exception))
        {
            return ComputeVerificationResult.Rejected($"本地执行重演拒绝：{exception.Message}");
        }
    }

    private static bool IsExpectedReplayRejection(Exception exception) => exception is FormatException
        or InvalidDataException or JsonException or ArgumentException or DomainException
        or NotSupportedException or KeyNotFoundException or OverflowException;

    /// <summary>
    /// 独立重演公共路径：解码冻结 bundle + 还原钱包快照 + 在独立 ECS 世界推进到目标时刻。
    /// 验证与本地执行共用同一 <see cref="DeterministicCatchUpEngine"/>，其内部门串行即可。
    /// </summary>
    private async ValueTask<DeterministicCatchUpResult> ReplayAsync(
        ComputeAdvanceJobRequest request, CancellationToken cancellationToken)
    {
        if (!ComputeDispatcherWorker.HasValidAssetBalances(request.AssetBalances))
            throw new InvalidDataException($"冻结源基线资产余额快照无效或行数超过上限 {ComputeDispatchContract.MaxAssetBalancesPerJob}。");
        var bundle = DecodeFrozenBundle(request);
        var balances = request.AssetBalances is { Count: > 0 } rows
            ? rows.Select(row => new AssetBalance(
                new PlayerId(request.PlayerId), new AssetKey(new ItemId(row.AssetId), row.Variant), row.Quantity, row.Version)).ToArray()
            : null;
        var target = DateTimeOffset.FromUnixTimeMilliseconds(request.TargetUnixMilliseconds);
        var engine = _engines[(request.PlayerId.GetHashCode() & int.MaxValue) % _engines.Length];
        return await engine.AdvanceAsync(bundle, balances, target, target, cancellationToken).ConfigureAwait(false);
    }

    private static Server.Clean.AssetDelta[] MergeReplayAssetDeltas(
        Guid playerId, IReadOnlyList<Domain.Economy.AssetDelta> rows)
    {
        if (rows.Count == 0) return [];
        var merged = new Dictionary<(string AssetId, string Variant), double>();
        foreach (var row in rows)
        {
            var key = (row.Asset.ItemId.Value, row.Asset.Variant);
            merged[key] = merged.TryGetValue(key, out var current)
                ? current + row.QuantityDelta
                : row.QuantityDelta;
            if (!double.IsFinite(merged[key]))
                throw new InvalidDataException("独立重演资产增量不是有限数值。");
        }

        return merged
            .Where(pair => pair.Value != 0)
            .OrderBy(pair => pair.Key.AssetId, StringComparer.Ordinal)
            .ThenBy(pair => pair.Key.Variant, StringComparer.Ordinal)
            .Select(pair => new Server.Clean.AssetDelta(playerId, pair.Key.AssetId, pair.Key.Variant, pair.Value))
            .ToArray();
    }

    private static PlayerStateBundle DecodeFrozenBundle(ComputeAdvanceJobRequest request)
    {
        if (request.Sections is null || request.Sections.Count != PlayerSectionKinds.All.Count)
            throw new InvalidDataException("冻结源基线 section 不完整。");

        var sections = new Dictionary<string, StoredSection>(StringComparer.Ordinal);
        foreach (var payload in request.Sections)
        {
            if (payload is null || !PlayerSectionKinds.IsValid(payload.Kind) || !sections.TryAdd(payload.Kind, null!))
                throw new InvalidDataException("冻结源基线 section 重复或未知。");
            var encoded = Convert.FromBase64String(payload.PayloadBase64);
            if (encoded.Length == 0 || encoded.Length > ComputeDispatchContract.MaxBatchBytes)
                throw new InvalidDataException("冻结源基线 section 大小无效。");
            var codec = payload.Codec switch
            {
                "identity" => SectionCodec.RawJson,
                "brotli" => SectionCodec.BrotliJson,
                _ => throw new NotSupportedException($"不支持 section 编码：{payload.Codec}")
            };
            var raw = SectionCodec.DecodeRaw(codec, encoded);
            var rawChecksum = Convert.ToHexStringLower(SHA256.HashData(raw));
            if (!string.Equals(rawChecksum, payload.Checksum, StringComparison.OrdinalIgnoreCase))
                throw new InvalidDataException($"源 section {payload.Kind} 原始校验和不匹配。");
            sections[payload.Kind] = new StoredSection(
                request.PlayerId,
                payload.Kind,
                payload.Version,
                SectionCodec.CurrentSchemaVersion,
                SectionCodec.RawJson,
                raw,
                raw.Length,
                rawChecksum,
                DateTimeOffset.FromUnixTimeMilliseconds(request.FromUnixMilliseconds));
        }

        if (sections.Count != PlayerSectionKinds.All.Count)
            throw new InvalidDataException("冻结源基线 section 缺失。");
        var head = new PlayerStateHead(
            request.PlayerId,
            request.SourceStateVersion,
            SectionCodec.CurrentSchemaVersion,
            DateTimeOffset.FromUnixTimeMilliseconds(request.FromUnixMilliseconds),
            request.HeadGameDataFingerprint,
            request.HeadChecksum,
            DateTimeOffset.FromUnixTimeMilliseconds(request.FromUnixMilliseconds));
        var identity = new PlayerIdentity(
            request.PlayerId,
            request.AccountId,
            request.DisplayName,
            DateTimeOffset.FromUnixTimeMilliseconds(request.CreatedAtUnixMilliseconds));
        var bundle = new PlayerStateBundle(identity, head, sections, []);
        if (!string.Equals(SectionCodec.ComputeHeadChecksum(sections.Values), request.HeadChecksum, StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException("冻结源基线提交头 checksum 不匹配。");
        return bundle;
    }

    private static Dictionary<string, SectionWrite> ParseCandidateSections(
        Guid playerId,
        ComputeAdvanceJobResult candidate)
    {
        var actualPayloads = candidate.Sections ?? [];
        var actualKinds = new HashSet<string>(StringComparer.Ordinal);
        var actual = new Dictionary<string, SectionWrite>(StringComparer.Ordinal);
        var updatedAt = DateTimeOffset.FromUnixTimeMilliseconds(candidate.LastSimulatedAtUnixMilliseconds);
        foreach (var payload in actualPayloads)
        {
            if (payload is null || !PlayerSectionKinds.IsValid(payload.Kind) || !actualKinds.Add(payload.Kind))
                throw new InvalidDataException("节点结果包含未知或重复 section。");
            if (payload.Version != candidate.TargetStateVersion)
                throw new InvalidDataException("节点结果 section 版本不等于目标版本。");
            var write = ComputeSectionCodec.ToSectionWrite(
                playerId, candidate.TargetStateVersion, payload, updatedAt);
            if (!actual.TryAdd(write.SectionKind, write))
                throw new InvalidDataException("节点结果包含重复 section。");
        }
        return actual;
    }

    private static IReadOnlyList<SectionWrite> CompareSections(
        IReadOnlyList<SectionWrite> expected,
        IReadOnlyDictionary<string, SectionWrite> actual)
    {
        var expectedByKind = expected.ToDictionary(write => write.SectionKind, StringComparer.Ordinal);
        if (actual.Count != expectedByKind.Count || actual.Keys.Except(expectedByKind.Keys, StringComparer.Ordinal).Any())
            throw new InvalidDataException("节点结果 section 集合与独立重演不一致。");

        foreach (var (kind, expectedWrite) in expectedByKind)
        {
            var actualWrite = actual[kind];
            if (actualWrite.StateVersion != expectedWrite.StateVersion
                || actualWrite.SchemaVersion != expectedWrite.SchemaVersion
                || actualWrite.Codec != expectedWrite.Codec
                || actualWrite.RawBytes != expectedWrite.RawBytes
                || actualWrite.Checksum != expectedWrite.Checksum
                || !actualWrite.Payload.Span.SequenceEqual(expectedWrite.Payload.Span))
                throw new InvalidDataException($"section {kind} 与独立重演的原始 JSON/编码字节不一致。");
        }
        return expected;
    }

    /// <summary>释放内部条带化的确定性补算重演引擎池。</summary>
    public void Dispose()
    {
        foreach (var engine in _engines)
            engine.Dispose();
    }
}

using System.Collections.Immutable;
using System.Text.Json;
using Domain.GameData;
using Protocol;

namespace Server.Clean.Social;

/// <summary>
/// 双轨邮件核心运行时（全服单体共享群发缓存 + 零群发 DB 风暴推送）：
/// - 活跃全服群发公告以 <see cref="ImmutableArray{T}"/> 全局共享，不为离线或未打开邮件的角色分配按人内存；
/// - 个人发件向在线目标单推精确红点摘要；全服群发只序列化 1 帧 ForceRedDot 信封向在线非机器人连接旁路放送；
/// - 附件入账提交后调用 <see cref="IPlayerRuntime.ReloadWalletAndNotifyAsync"/> 即时同步在线角色钱包。
/// </summary>
public sealed class MailRuntime(
    PostgresMailRepository repository,
    GameDataCatalog gameData,
    SessionRegistry? sessions = null,
    IPlayerRuntime? playerRuntime = null)
{
    private readonly SemaphoreSlim _cacheGate = new(1, 1);
    private ImmutableArray<BroadcastMailRecord> _activeBroadcasts = [];
    private long _cacheExpiresAtUtcTicks = DateTimeOffset.MinValue.UtcTicks;
    private int _cacheInitialized;

    /// <summary>获取全局共享只读未过期全服群发列表（绝大多数请求零 DB 访问）。</summary>
    public async ValueTask<ImmutableArray<BroadcastMailRecord>> GetActiveBroadcastsAsync(CancellationToken ct = default)
    {
        var now = DateTimeOffset.UtcNow;
        if (Volatile.Read(ref _cacheInitialized) == 1 && now.UtcTicks < Interlocked.Read(ref _cacheExpiresAtUtcTicks))
            return _activeBroadcasts;

        await _cacheGate.WaitAsync(ct).ConfigureAwait(false);
        try
        {
            now = DateTimeOffset.UtcNow;
            if (Volatile.Read(ref _cacheInitialized) == 1 && now.UtcTicks < Interlocked.Read(ref _cacheExpiresAtUtcTicks))
                return _activeBroadcasts;
            return await ReloadCacheLockedAsync(now, ct).ConfigureAwait(false);
        }
        finally
        {
            _cacheGate.Release();
        }
    }

    /// <summary>获取轻量红点摘要（供 WS Hello 握手或轮询）。</summary>
    public async ValueTask<MailSummaryDto> GetSummaryAsync(
        Guid playerId,
        bool? knownIsBot = null,
        DateTimeOffset? knownAccountCreatedAt = null,
        CancellationToken ct = default)
    {
        var now = DateTimeOffset.UtcNow;
        var broadcasts = await GetActiveBroadcastsAsync(ct).ConfigureAwait(false);
        return await repository.GetSummaryAsync(playerId, broadcasts, now, knownIsBot, knownAccountCreatedAt, ct).ConfigureAwait(false);
    }

    /// <summary>查询玩家邮件列表（不含个人正文 body）。</summary>
    public async ValueTask<MailListResponseDto> ListMailsAsync(Guid playerId, CancellationToken ct = default)
    {
        var now = DateTimeOffset.UtcNow;
        var broadcasts = await GetActiveBroadcastsAsync(ct).ConfigureAwait(false);
        return await repository.ListMailsAsync(playerId, broadcasts, now, ct).ConfigureAwait(false);
    }

    /// <summary>按需读取单封邮件正文并在未读时自动标为已读。</summary>
    public async ValueTask<MailDetailResponseDto> GetDetailAndMarkReadAsync(Guid playerId, string mailKey, CancellationToken ct = default, Guid replyHello = default)
    {
        var now = DateTimeOffset.UtcNow;
        var broadcasts = await GetActiveBroadcastsAsync(ct).ConfigureAwait(false);
        var result = await repository.GetDetailAndMarkReadAsync(playerId, mailKey, broadcasts, now, ct).ConfigureAwait(false);
        PushSummaryToSession(playerId, result.Summary, replyHello);
        return result;
    }

    /// <summary>显式标记单封邮件为已读。</summary>
    public async ValueTask<MailReadResponseDto> MarkReadAsync(Guid playerId, string mailKey, CancellationToken ct = default, Guid replyHello = default)
    {
        var now = DateTimeOffset.UtcNow;
        var broadcasts = await GetActiveBroadcastsAsync(ct).ConfigureAwait(false);
        var result = await repository.MarkReadAsync(playerId, mailKey, broadcasts, now, ct).ConfigureAwait(false);
        PushSummaryToSession(playerId, result.Summary, replyHello);
        return result;
    }

    /// <summary>领取单封邮件附件，成功后热刷新在线玩家 ECS 钱包并推送红点摘要。</summary>
    public async ValueTask<MailClaimResponseDto> ClaimSingleAsync(Guid playerId, string mailKey, CancellationToken ct = default, Guid replyHello = default)
    {
        var now = DateTimeOffset.UtcNow;
        var broadcasts = await GetActiveBroadcastsAsync(ct).ConfigureAwait(false);
        var result = await repository.ClaimSingleAsync(playerId, mailKey, broadcasts, now, ct).ConfigureAwait(false);
        if (result.ClaimedMailKeys.Count > 0 && playerRuntime is not null)
            await playerRuntime.ReloadWalletAndNotifyAsync(playerId, CancellationToken.None).ConfigureAwait(false);
        PushSummaryToSession(playerId, result.Summary, replyHello);
        return result;
    }

    /// <summary>一键领取全部当前可领取附件，成功后热刷新在线玩家 ECS 钱包并推送红点摘要。</summary>
    public async ValueTask<MailClaimResponseDto> ClaimAllAsync(Guid playerId, CancellationToken ct = default, Guid replyHello = default)
    {
        var now = DateTimeOffset.UtcNow;
        var broadcasts = await GetActiveBroadcastsAsync(ct).ConfigureAwait(false);
        var result = await repository.ClaimAllAsync(playerId, broadcasts, now, ct).ConfigureAwait(false);
        if (result.ClaimedMailKeys.Count > 0 && playerRuntime is not null)
            await playerRuntime.ReloadWalletAndNotifyAsync(playerId, CancellationToken.None).ConfigureAwait(false);
        PushSummaryToSession(playerId, result.Summary, replyHello);
        return result;
    }

    /// <summary>删除单封邮件（含未领附件时抛 409）。</summary>
    public async ValueTask<MailDeleteResponseDto> DeleteSingleAsync(Guid playerId, string mailKey, CancellationToken ct = default, Guid replyHello = default)
    {
        var now = DateTimeOffset.UtcNow;
        var broadcasts = await GetActiveBroadcastsAsync(ct).ConfigureAwait(false);
        var result = await repository.DeleteSingleAsync(playerId, mailKey, broadcasts, now, ct).ConfigureAwait(false);
        PushSummaryToSession(playerId, result.Summary, replyHello);
        return result;
    }

    /// <summary>删除全部已读且无未领附件邮件（跳过未领附件并统计跳过数）。</summary>
    public async ValueTask<MailDeleteResponseDto> DeleteAllReadAsync(Guid playerId, CancellationToken ct = default, Guid replyHello = default)
    {
        var now = DateTimeOffset.UtcNow;
        var broadcasts = await GetActiveBroadcastsAsync(ct).ConfigureAwait(false);
        var result = await repository.DeleteAllReadAsync(playerId, broadcasts, now, ct).ConfigureAwait(false);
        PushSummaryToSession(playerId, result.Summary, replyHello);
        return result;
    }

    /// <summary>发送个人定向邮件（Ops 或系统内部），并向在线非机器人接收方单推最新红点摘要。</summary>
    public async ValueTask<(Guid PlayerId, Guid MailId, MailSummaryDto Summary)> SendPlayerMailAsync(
        OpsSendPlayerMailRequest request,
        CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(request.TargetPlayerId) && string.IsNullOrWhiteSpace(request.TargetDisplayName))
            throw new MailOperationException(MailOperationFailure.InvalidArgument, "请指定收件角色 UUID 或道号。");

        Guid? parsedTargetId = null;
        if (!string.IsNullOrWhiteSpace(request.TargetPlayerId))
        {
            if (!Guid.TryParse(request.TargetPlayerId.Trim(), out var targetGuid) || targetGuid == Guid.Empty)
                throw new MailOperationException(MailOperationFailure.InvalidArgument, "收件角色 UUID 格式无效。");
            parsedTargetId = targetGuid;
        }

        var (title, body, sender, attachments, expiresAt) = ValidateContent(
            request.Title, request.Body, request.SenderName, request.Attachments, request.ExpireDays, request.NeverExpire, now: out var now);
        var broadcasts = await GetActiveBroadcastsAsync(ct).ConfigureAwait(false);
        var outcome = await repository.SendPersonalMailAsync(
            parsedTargetId,
            request.TargetDisplayName?.Trim(),
            title,
            body,
            sender,
            attachments,
            now,
            expiresAt,
            broadcasts,
            ct).ConfigureAwait(false);

        PushSummaryToSession(outcome.PlayerId, outcome.Summary);
        return outcome;
    }

    /// <summary>发送全服群发公告（只落 1 行并刷共享缓存），单帧广播在线非机器人会话，零 DB 扇出风暴。</summary>
    public async ValueTask<BroadcastMailRecord> SendBroadcastMailAsync(
        OpsSendBroadcastMailRequest request,
        CancellationToken ct = default)
    {
        var (title, body, sender, attachments, expiresAt) = ValidateContent(
            request.Title, request.Body, request.SenderName, request.Attachments, request.ExpireDays, request.NeverExpire, now: out var now);

        var created = await repository.InsertBroadcastMailAsync(
            title,
            body,
            sender,
            attachments,
            request.OnlyExistingPlayers,
            now,
            expiresAt,
            ct).ConfigureAwait(false);

        await ForceRefreshBroadcastCacheAsync(CancellationToken.None).ConfigureAwait(false);
        NotifyOnlineSessionsForBroadcast(created);
        return created;
    }

    /// <summary>撤销全服群发公告并立即刷新共享缓存。</summary>
    public async ValueTask<bool> RevokeBroadcastMailAsync(long broadcastId, CancellationToken ct = default)
    {
        if (broadcastId <= 0)
            throw new MailOperationException(MailOperationFailure.InvalidArgument, "群发公告 ID 无效。");
        var revoked = await repository.RevokeBroadcastMailAsync(broadcastId, DateTimeOffset.UtcNow, ct).ConfigureAwait(false);
        if (revoked)
            await ForceRefreshBroadcastCacheAsync(CancellationToken.None).ConfigureAwait(false);
        return revoked;
    }

    /// <summary>运营后台查询最近全服群发公告清单。</summary>
    public ValueTask<IReadOnlyList<OpsBroadcastMailDto>> ListOpsBroadcastsAsync(CancellationToken ct = default)
        => repository.ListOpsBroadcastsAsync(DateTimeOffset.UtcNow, ct);

    /// <summary>运营后台创建定时或循环邮件计划（支持全服群发与个人定向，支持 once/daily/weekly/monthly）。</summary>
    public async ValueTask<OpsScheduledMailDto> CreateScheduledMailAsync(
        OpsCreateScheduledMailRequest request,
        DateTimeOffset? nowOverride = null,
        CancellationToken ct = default)
    {
        var now = nowOverride?.ToUniversalTime() ?? DateTimeOffset.UtcNow;
        var mailKind = MailScheduleCalculator.NormalizeMailKind(request.MailKind);
        var recurrence = MailScheduleCalculator.NormalizeRecurrence(request.Recurrence);
        var (timeZoneId, _) = MailScheduleCalculator.ResolveTimeZone(request.TimeZoneId);

        if (request.ScheduledAt == default)
            throw new MailOperationException(MailOperationFailure.InvalidArgument, "请指定计划发送时间 scheduledAt。");
        var scheduledUtc = request.ScheduledAt.ToUniversalTime();
        if (scheduledUtc < now - MailRules.PastScheduleTolerance)
            throw new MailOperationException(MailOperationFailure.InvalidArgument, "预约发送时间不能早于当前时间。");

        DateTimeOffset? endUtc = request.EndAt?.ToUniversalTime();
        if (endUtc is { } end && end < scheduledUtc)
            throw new MailOperationException(MailOperationFailure.InvalidArgument, "循环截止时间 endAt 不能早于首次计划时间 scheduledAt。");

        if (request.MaxRuns is { } maxRuns && maxRuns < 1)
            throw new MailOperationException(MailOperationFailure.InvalidArgument, "最大执行次数 maxRuns 必须大于等于 1。");

        var (title, body, sender, attachments, normalizedExpireDays) = ValidateScheduledContent(
            request.Title, request.Body, request.SenderName, request.Attachments, request.ExpireDays, request.NeverExpire);

        Guid? resolvedPlayerId = null;
        string? resolvedDisplayName = null;
        if (string.Equals(mailKind, MailScheduleCalculator.MailKindPersonal, StringComparison.Ordinal))
        {
            var (parsedId, trimmedName) = ParsePersonalTargetArguments(request.TargetPlayerId, request.TargetDisplayName);
            var target = await repository.ResolvePersonalTargetAsync(parsedId, trimmedName, ct).ConfigureAwait(false);
            resolvedPlayerId = target.PlayerId;
            resolvedDisplayName = target.DisplayName;
        }

        var initialStatus = request.Paused
            ? MailScheduleCalculator.StatusPaused
            : MailScheduleCalculator.StatusActive;

        return await repository.InsertScheduledMailAsync(
            mailKind,
            resolvedPlayerId,
            resolvedDisplayName,
            title,
            body,
            sender,
            attachments,
            onlyExistingPlayers: string.Equals(mailKind, MailScheduleCalculator.MailKindBroadcast, StringComparison.Ordinal)
                && request.OnlyExistingPlayers,
            expireDays: normalizedExpireDays,
            neverExpire: request.NeverExpire,
            recurrence: recurrence,
            timeZoneId: timeZoneId,
            anchorAt: scheduledUtc,
            nextRunAt: scheduledUtc,
            endAt: endUtc,
            maxRuns: request.MaxRuns,
            status: initialStatus,
            now: now,
            ct: ct).ConfigureAwait(false);
    }

    /// <summary>运营后台局部修改定时/循环邮件计划（或切换 active/paused 状态）。</summary>
    public async ValueTask<OpsScheduledMailDto> UpdateScheduledMailAsync(
        OpsUpdateScheduledMailRequest request,
        DateTimeOffset? nowOverride = null,
        CancellationToken ct = default)
    {
        if (request.ScheduleId <= 0)
            throw new MailOperationException(MailOperationFailure.InvalidArgument, "定时邮件计划 ID 无效。");

        var now = nowOverride?.ToUniversalTime() ?? DateTimeOffset.UtcNow;
        var existing = await repository.GetScheduledMailAsync(request.ScheduleId, ct).ConfigureAwait(false)
            ?? throw new MailOperationException(MailOperationFailure.NotFound, "定时邮件计划不存在。");

        if (existing.Status is MailScheduleCalculator.StatusCompleted or MailScheduleCalculator.StatusCancelled)
            throw new MailOperationException(MailOperationFailure.InvalidArgument, $"定时邮件计划当前状态为 {existing.Status}，不可修改。");

        var recurrence = request.Recurrence is not null
            ? MailScheduleCalculator.NormalizeRecurrence(request.Recurrence)
            : existing.Recurrence;
        var (timeZoneId, timeZone) = request.TimeZoneId is not null
            ? MailScheduleCalculator.ResolveTimeZone(request.TimeZoneId)
            : MailScheduleCalculator.ResolveTimeZone(existing.TimeZoneId);

        var neverExpire = request.NeverExpire ?? existing.NeverExpire;
        var rawExpireDays = request.ExpireDays ?? existing.ExpireDays;
        var rawAttachments = request.ClearAttachments
            ? Array.Empty<MailAttachmentDto>()
            : (request.Attachments ?? existing.Attachments);
        var (title, body, sender, attachments, normalizedExpireDays) = ValidateScheduledContent(
            request.Title ?? existing.Title,
            request.Body ?? existing.Body,
            request.SenderName ?? existing.SenderName,
            rawAttachments,
            rawExpireDays,
            neverExpire);

        var onlyExistingPlayers = string.Equals(existing.MailKind, MailScheduleCalculator.MailKindBroadcast, StringComparison.Ordinal)
            && (request.OnlyExistingPlayers ?? existing.OnlyExistingPlayers);

        var resolvedPlayerId = existing.TargetPlayerId;
        var resolvedDisplayName = existing.TargetDisplayName;
        var targetChanged = request.TargetPlayerId is not null || request.TargetDisplayName is not null;
        if (string.Equals(existing.MailKind, MailScheduleCalculator.MailKindPersonal, StringComparison.Ordinal) && targetChanged)
        {
            var (parsedId, trimmedName) = ParsePersonalTargetArguments(request.TargetPlayerId, request.TargetDisplayName);
            var target = await repository.ResolvePersonalTargetAsync(parsedId, trimmedName, ct).ConfigureAwait(false);
            resolvedPlayerId = target.PlayerId;
            resolvedDisplayName = target.DisplayName;
        }

        DateTimeOffset? endUtc = request.ClearEndAt
            ? null
            : (request.EndAt?.ToUniversalTime() ?? existing.EndAt);
        int? maxRuns = request.ClearMaxRuns
            ? null
            : (request.MaxRuns ?? existing.MaxRuns);

        if (maxRuns is { } limit)
        {
            if (limit < 1)
                throw new MailOperationException(MailOperationFailure.InvalidArgument, "最大执行次数 maxRuns 必须大于等于 1。");
            if (limit <= existing.RunCount)
                throw new MailOperationException(MailOperationFailure.InvalidArgument, $"最大执行次数 maxRuns（{limit}）必须大于已执行次数（{existing.RunCount}）。");
        }

        var targetStatus = request.Enabled is null
            ? existing.Status
            : (request.Enabled.Value ? MailScheduleCalculator.StatusActive : MailScheduleCalculator.StatusPaused);

        DateTimeOffset anchorUtc = existing.AnchorAt;
        DateTimeOffset? nextRunUtc = existing.NextRunAt;

        if (request.ScheduledAt is { } newScheduled)
        {
            var scheduledUtc = newScheduled.ToUniversalTime();
            if (scheduledUtc < now - MailRules.PastScheduleTolerance)
                throw new MailOperationException(MailOperationFailure.InvalidArgument, "新的预约发送时间不能早于当前时间。");
            anchorUtc = scheduledUtc;
            nextRunUtc = scheduledUtc;
        }
        else if (targetStatus == MailScheduleCalculator.StatusActive && (nextRunUtc is null || nextRunUtc <= now))
        {
            if (string.Equals(recurrence, MailScheduleCalculator.RecurrenceOnce, StringComparison.Ordinal))
            {
                throw new MailOperationException(
                    MailOperationFailure.InvalidArgument,
                    "一次性定时邮件原预约时间已过，恢复启用时请同时指定新的 scheduledAt。");
            }

            nextRunUtc = MailScheduleCalculator.ComputeNextRunAfter(
                anchorUtc, recurrence, timeZone, now, endUtc, maxRuns, existing.RunCount)
                ?? throw new MailOperationException(
                    MailOperationFailure.InvalidArgument,
                    "按当前循环规则与截止条件已无未来可触发时刻，请调整 endAt/maxRuns 或取消该计划。");
        }

        if (endUtc is { } end && nextRunUtc is { } next && next > end)
            throw new MailOperationException(MailOperationFailure.InvalidArgument, "循环截止时间 endAt 不能早于下一次触发时间 nextRunAt。");

        var clearLastError = targetChanged || request.Enabled == true || request.ScheduledAt is not null;
        var updated = await repository.UpdateScheduledMailAsync(
            request.ScheduleId,
            resolvedPlayerId,
            resolvedDisplayName,
            title,
            body,
            sender,
            attachments,
            onlyExistingPlayers,
            normalizedExpireDays,
            neverExpire,
            recurrence,
            timeZoneId,
            anchorUtc,
            nextRunUtc,
            endUtc,
            maxRuns,
            targetStatus,
            clearLastError,
            now,
            ct).ConfigureAwait(false);

        return updated ?? throw new MailOperationException(MailOperationFailure.InvalidArgument, "定时邮件计划已终结或状态冲突，无法修改。");
    }

    /// <summary>运营后台取消尚未终结的定时邮件计划。</summary>
    public async ValueTask<bool> CancelScheduledMailAsync(
        long scheduleId,
        DateTimeOffset? nowOverride = null,
        CancellationToken ct = default)
    {
        if (scheduleId <= 0)
            throw new MailOperationException(MailOperationFailure.InvalidArgument, "定时邮件计划 ID 无效。");
        var now = nowOverride?.ToUniversalTime() ?? DateTimeOffset.UtcNow;
        return await repository.CancelScheduledMailAsync(scheduleId, now, ct).ConfigureAwait(false);
    }

    /// <summary>运营后台查询单条定时邮件计划详情。</summary>
    public ValueTask<OpsScheduledMailDto?> GetScheduledMailAsync(long scheduleId, CancellationToken ct = default)
    {
        if (scheduleId <= 0)
            throw new MailOperationException(MailOperationFailure.InvalidArgument, "定时邮件计划 ID 无效。");
        return repository.GetScheduledMailAsync(scheduleId, ct);
    }

    /// <summary>运营后台查询定时/循环邮件计划列表。</summary>
    public ValueTask<IReadOnlyList<OpsScheduledMailDto>> ListScheduledMailsAsync(
        string? statusFilter = null,
        CancellationToken ct = default)
    {
        var normalizedStatus = MailScheduleCalculator.NormalizeStatusFilter(statusFilter);
        return repository.ListScheduledMailsAsync(normalizedStatus, MailRules.OpsScheduleListLimit, ct);
    }

    /// <summary>
    /// 拉取并原子派发所有已到期的定时邮件计划（最多 <paramref name="maxBatch"/> 条）。
    /// 事务提交后统一刷新广播缓存并推送在线红点摘要，供后台 Worker 与集成测试直接调用。
    /// </summary>
    public async ValueTask<IReadOnlyList<ScheduledMailDispatchOutcome>> ProcessDueScheduledMailsAsync(
        DateTimeOffset? now = null,
        int maxBatch = MailRules.MaxSchedulesPerDispatchBatch,
        CancellationToken ct = default)
    {
        var effectiveNow = now?.ToUniversalTime() ?? DateTimeOffset.UtcNow;
        var limit = Math.Clamp(maxBatch, 1, MailRules.MaxSchedulesPerDispatchBatch);
        var outcomes = new List<ScheduledMailDispatchOutcome>();

        for (var i = 0; i < limit; i++)
        {
            var outcome = await repository.DispatchNextDueScheduledMailAsync(effectiveNow, ct).ConfigureAwait(false);
            if (outcome is null)
                break;
            outcomes.Add(outcome);
        }

        if (outcomes.Count == 0)
            return outcomes;

        var anyBroadcast = outcomes.Any(o => o.Succeeded && o.Broadcast is not null);
        if (anyBroadcast)
        {
            await ForceRefreshBroadcastCacheAsync(CancellationToken.None).ConfigureAwait(false);
            foreach (var outcome in outcomes)
            {
                if (outcome.Succeeded && outcome.Broadcast is { } broadcast)
                    NotifyOnlineSessionsForBroadcast(broadcast);
            }
        }

        if (sessions is not null)
        {
            ImmutableArray<BroadcastMailRecord>? cachedBroadcasts = null;
            foreach (var outcome in outcomes)
            {
                if (!outcome.Succeeded || outcome.PersonalTargetPlayerId is not { } targetPlayerId)
                    continue;
                if (!sessions.SnapshotSessions(targetPlayerId).Any(s => !s.IsBot))
                    continue;

                cachedBroadcasts ??= await GetActiveBroadcastsAsync(CancellationToken.None).ConfigureAwait(false);
                var summary = await repository.GetSummaryAsync(
                    targetPlayerId,
                    cachedBroadcasts.Value,
                    effectiveNow,
                    knownIsBot: false,
                    knownAccountCreatedAt: outcome.PersonalTargetAccountCreatedAt,
                    CancellationToken.None).ConfigureAwait(false);
                PushSummaryToSession(targetPlayerId, summary);
            }
        }

        return outcomes;
    }

    internal async ValueTask ForceRefreshBroadcastCacheAsync(CancellationToken ct = default)
    {
        await _cacheGate.WaitAsync(ct).ConfigureAwait(false);
        try
        {
            await ReloadCacheLockedAsync(DateTimeOffset.UtcNow, ct).ConfigureAwait(false);
        }
        finally
        {
            _cacheGate.Release();
        }
    }

    private async ValueTask<ImmutableArray<BroadcastMailRecord>> ReloadCacheLockedAsync(DateTimeOffset now, CancellationToken ct)
    {
        var loaded = await repository.LoadActiveBroadcastsAsync(now, ct).ConfigureAwait(false);
        _activeBroadcasts = loaded;
        // 缓存自动失效锚点取「最早到期时刻」与「30 秒保底轮巡」的较早者，兼顾多副本撤回同步时效。
        var nextExpiry = now.AddSeconds(30);
        foreach (var item in loaded)
        {
            if (item.ExpiresAt is { } exp && exp < nextExpiry) nextExpiry = exp;
        }
        Interlocked.Exchange(ref _cacheExpiresAtUtcTicks, nextExpiry.UtcTicks);
        Interlocked.Exchange(ref _cacheInitialized, 1);
        return loaded;
    }

    private void NotifyOnlineSessionsForBroadcast(BroadcastMailRecord created)
    {
        if (sessions is null) return;
        // 零扇出优化：全服群发仅序列化 1 次轻帧载荷，逐在线连接投递点亮红点，绝不为几千连接回查数据库。
        var frameBytes = (ReadOnlyMemory<byte>)JsonSerializer.SerializeToUtf8Bytes(
            new MailSummaryDto(0, 0, ForceRedDot: true), ProtocolJson.Options);
        foreach (var session in sessions.SnapshotSessions())
        {
            if (session.IsBot) continue;
            if (created.OnlyExistingPlayers && session.AccountCreatedAt > created.CreatedAt) continue;
            try { session.TrySendDroppableEnvelope(WireMessageType.MailSummary, Guid.NewGuid(), frameBytes); }
            catch { /* 单会话通道异常或已关闭，忽略以防阻断其余在线连接 */ }
        }
    }

    /// <summary>向在线非机器人玩家单推最新邮件红点摘要。</summary>
    public async ValueTask PushSummaryAsync(Guid playerId, CancellationToken ct = default)
    {
        if (sessions is null) return;
        var playerSessions = sessions.SnapshotSessions(playerId);
        var primary = playerSessions.FirstOrDefault(s => !s.IsBot);
        if (primary is null) return;
        var summary = await GetSummaryAsync(playerId, knownIsBot: false, primary.AccountCreatedAt, ct).ConfigureAwait(false);
        PushSummaryToSessions(playerSessions, summary);
    }

    internal void PushSummaryToSession(Guid playerId, MailSummaryDto summary, Guid replyHello = default)
    {
        if (sessions is null) return;
        PushSummaryToSessions(sessions.SnapshotSessions(playerId), summary, replyHello);
    }

    private static void PushSummaryToSessions(IReadOnlyList<WebSocketSession> playerSessions, MailSummaryDto summary, Guid replyHello = default)
    {
        if (playerSessions.Count == 0) return;
        WebSocketSession? replied = null;
        if (replyHello != Guid.Empty)
        {
            // 本次 HTTP 已返回同一摘要。仅在本角色唯一匹配时跳过回推，其他设备仍要同步。
            foreach (var session in playerSessions)
            {
                if (!session.MatchesHello(replyHello)) continue;
                if (replied is not null) { replied = null; break; }
                replied = session;
            }
        }
        byte[]? bytes = null;
        foreach (var session in playerSessions)
        {
            if (session.IsBot || ReferenceEquals(session, replied)) continue;
            bytes ??= JsonSerializer.SerializeToUtf8Bytes(summary, ProtocolJson.Options);
            try { session.TrySendDroppableEnvelope(WireMessageType.MailSummary, Guid.NewGuid(), bytes); }
            catch { /* 单会话通道异常或已关闭，忽略以防阻断其余共存标签页 */ }
        }
    }

    private static (Guid? TargetPlayerId, string? TargetDisplayName) ParsePersonalTargetArguments(
        string? rawTargetPlayerId,
        string? rawTargetDisplayName)
    {
        if (string.IsNullOrWhiteSpace(rawTargetPlayerId) && string.IsNullOrWhiteSpace(rawTargetDisplayName))
            throw new MailOperationException(MailOperationFailure.InvalidArgument, "请指定收件角色 UUID 或道号。");

        Guid? parsedTargetId = null;
        if (!string.IsNullOrWhiteSpace(rawTargetPlayerId))
        {
            if (!Guid.TryParse(rawTargetPlayerId.Trim(), out var targetGuid) || targetGuid == Guid.Empty)
                throw new MailOperationException(MailOperationFailure.InvalidArgument, "收件角色 UUID 格式无效。");
            parsedTargetId = targetGuid;
        }

        var trimmedName = string.IsNullOrWhiteSpace(rawTargetDisplayName) ? null : rawTargetDisplayName.Trim();
        return (parsedTargetId, trimmedName);
    }

    private (string Title, string Body, string SenderName, IReadOnlyList<MailAttachmentDto> Attachments, int? ExpireDays) ValidateScheduledContent(
        string? rawTitle,
        string? rawBody,
        string? rawSender,
        IReadOnlyList<MailAttachmentDto>? rawAttachments,
        int? rawExpireDays,
        bool neverExpire)
    {
        var (title, body, sender, attachments, _) = ValidateContent(
            rawTitle, rawBody, rawSender, rawAttachments, rawExpireDays, neverExpire, out _);
        int? normalizedExpireDays = neverExpire ? null : (rawExpireDays ?? MailRules.DefaultExpireDays);
        return (title, body, sender, attachments, normalizedExpireDays);
    }

    internal (string Title, string Body, string SenderName, IReadOnlyList<MailAttachmentDto> Attachments, DateTimeOffset? ExpiresAt) ValidateContent(
        string? rawTitle,
        string? rawBody,
        string? rawSender,
        IReadOnlyList<MailAttachmentDto>? rawAttachments,
        int? rawExpireDays,
        bool neverExpire,
        out DateTimeOffset now)
    {
        now = DateTimeOffset.UtcNow;
        var title = Domain.Common.Utf8TextSanitizer.SanitizeSingleLine(rawTitle);
        if (title.Length == 0 || title.Length > MailRules.MaxTitleLength)
            throw new MailOperationException(MailOperationFailure.InvalidArgument, $"邮件标题长度必须在 1~{MailRules.MaxTitleLength} 字之间。");

        var body = Domain.Common.Utf8TextSanitizer.SanitizeMultiline(rawBody).Trim();
        if (body.Length == 0 || body.Length > MailRules.MaxBodyLength)
            throw new MailOperationException(MailOperationFailure.InvalidArgument, $"邮件正文长度必须在 1~{MailRules.MaxBodyLength} 字之间。");

        var sanitizedSender = Domain.Common.Utf8TextSanitizer.SanitizeSingleLine(rawSender);
        var sender = sanitizedSender.Length == 0 ? MailRules.DefaultSenderName : sanitizedSender;
        if (sender.Length > MailRules.MaxSenderLength)
            throw new MailOperationException(MailOperationFailure.InvalidArgument, $"发件署名长度不能超过 {MailRules.MaxSenderLength} 字。");

        DateTimeOffset? expiresAt = null;
        if (!neverExpire)
        {
            var expireDays = rawExpireDays ?? MailRules.DefaultExpireDays;
            if (expireDays < 1 || expireDays > MailRules.MaxExpireDays)
                throw new MailOperationException(MailOperationFailure.InvalidArgument, $"有效天数必须在 1~{MailRules.MaxExpireDays} 天之间。");
            expiresAt = now.AddDays(expireDays);
        }

        var merged = new Dictionary<string, double>(StringComparer.Ordinal);
        if (rawAttachments is { Count: > 0 })
        {
            if (rawAttachments.Count > MailRules.MaxAttachmentsPerMail)
                throw new MailOperationException(MailOperationFailure.InvalidArgument, $"单封邮件最多附带 {MailRules.MaxAttachmentsPerMail} 种附件。");

            foreach (var entry in rawAttachments)
            {
                var itemId = (entry.ItemId ?? string.Empty).Trim();
                if (itemId.Length == 0)
                    throw new MailOperationException(MailOperationFailure.InvalidArgument, "附件物品 ID 不能为空。");
                var knownAsset = gameData.Items.ContainsKey(new ItemId(itemId))
                    || gameData.RawItems.ContainsKey(itemId)
                    || gameData.RawEquipments.ContainsKey(itemId);
                if (!knownAsset)
                    throw new MailOperationException(MailOperationFailure.InvalidArgument, $"附件物品不存在于当前配表：{itemId}");
                if (!double.IsFinite(entry.Quantity) || entry.Quantity <= 0 || entry.Quantity > 1_000_000_000d
                    || entry.Quantity != Math.Truncate(entry.Quantity))
                    throw new MailOperationException(MailOperationFailure.InvalidArgument, $"附件 {itemId} 数量必须是 1~1000000000 的正整数。");

                var nextTotal = merged.GetValueOrDefault(itemId) + entry.Quantity;
                if (!double.IsFinite(nextTotal) || nextTotal > 1_000_000_000d)
                    throw new MailOperationException(MailOperationFailure.InvalidArgument, $"附件 {itemId} 累计数量不能超过 1000000000。");
                merged[itemId] = nextTotal;
                if (merged.Count > MailRules.MaxAttachmentsPerMail)
                    throw new MailOperationException(MailOperationFailure.InvalidArgument, $"单封邮件最多附带 {MailRules.MaxAttachmentsPerMail} 种附件。");
            }
        }

        var normalizedAttachments = merged
            .Select(pair => new MailAttachmentDto(pair.Key, pair.Value))
            .ToArray();
        return (title, body, sender, normalizedAttachments, expiresAt);
    }
}

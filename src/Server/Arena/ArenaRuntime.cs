using System.Collections.Concurrent;
using System.Text.Json;
using Domain.Arena;
using Domain.Common;
using Domain.Persistence;
using Microsoft.Extensions.Caching.Memory;
using Protocol;
using Server.Clean;

namespace Server;

/// <summary>单实例定时推进。报名与截止共用写闸门；战斗和回放不持有玩家写锁。发布后的赛季快照不再原地修改。</summary>
internal sealed partial class ArenaRuntime(PostgresArenaRepository store, ArenaBattles battles, TimeProvider clock,
    ILogger<ArenaRuntime> logger, Server.Clean.Social.MailRuntime mail) : BackgroundService
{
    private readonly SemaphoreSlim writes = new(1);
    // 同场观众每秒取增量；热门剧本按事件数限量驻留，避免为每个观众重复查库解码。
    private readonly MemoryCache broadcasts = new(new MemoryCacheOptions { SizeLimit = 32_000 });
    private readonly ConcurrentDictionary<(Guid,bool), ArenaSignup> signups = new();
    private readonly ConcurrentDictionary<string,ArenaSeason> seasons = new();
    private readonly ConcurrentDictionary<string,ArenaClose> closed = new();
    private volatile bool ready;
    private static string Json<T>(T value) => JsonSerializer.Serialize(value, PersistenceJson.Options);
    private static T Parse<T>(string json) => JsonSerializer.Deserialize<T>(json, PersistenceJson.Options) ?? throw new InvalidDataException("竞技场记录为空");
    private void RequireReady()
    {
        if (!ready) throw new ArenaError("赛事准备中，请稍后再试");
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(1), clock);
        do
        {
            try { await TickAsync(stoppingToken); }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested) { return; }
            catch (Exception ex) { logger.LogError(ex, "竞技场推进失败，将从已保存赛程继续"); }
        } while (await timer.WaitForNextTickAsync(stoppingToken));
    }

    internal async Task TickAsync(CancellationToken ct)
    {
        if (!ready)
        {
            foreach (var (key, json) in await store.LoadAsync(ct))
            {
                if (key.StartsWith("signup:"))
                {
                    var item = Parse<ArenaSignup>(json);
                    signups[(item.Owner, item.Entry.Realm)] = item;
                }
                else if (key.StartsWith("closed:")) closed[key[7..]] = Parse<ArenaClose>(json);
                else if (key.StartsWith("cup:")) seasons[key[4..]] = Parse<ArenaSeason>(json);
            }
            foreach (var realm in new[] { false, true })
            {
                var day = ArenaDay.Upcoming(clock.GetUtcNow(), realm);
                if (closed.GetValueOrDefault(day.Date)?.Pending is { Length: > 0 } pending)
                    await CloseAsync(day, ct, pending);
            }
            ready = true;
        }
        var instant = clock.GetUtcNow();
        var now = instant.ToUnixTimeMilliseconds();
        foreach (var realm in new[] { false, true })
        {
            var day = ArenaDay.Upcoming(instant, realm);
            if (now >= day.Cutoff && !closed.ContainsKey(day.Date)) await CloseAsync(day, ct);
        }
        var due = seasons.Values.Where(x => !x.Finished && x.AdvanceAt <= now).ToArray();
        foreach (var season in due)
        {
            try { await AdvanceAsync(season, now, ct); }
            catch (Exception ex) when (!ct.IsCancellationRequested) { logger.LogError(ex, "推进赛事 {Cup} 失败", season.Key); }
        }
    }

    private async Task CloseAsync(ArenaDay day, CancellationToken ct, Guid[]? pending = null)
    {
        await writes.WaitAsync(ct);
        try
        {
            if (pending is null && closed.ContainsKey(day.Date)) return;
            var existing = seasons.Values.Where(s => s.Day == day).ToDictionary(s => s.Group);
            var present = existing.Values.SelectMany(s => s.Players).Select(p => Guid.Parse(p.Id)).ToHashSet();
            var entrants = signups.Values.Where(s => s.Entry.Realm == day.Realm && s.Enters(day.Date)
                && !present.Contains(s.Owner) && (pending is null || pending.Contains(s.Owner)))
                .Select(s => (Signup: s, Snapshot: battles.Snapshot(s.Owner))).ToArray();
            var errors = new ConcurrentDictionary<Guid,string>(closed.GetValueOrDefault(day.Date)?.Errors ?? []);
            var notices = new ConcurrentDictionary<Guid,string>();
            var frozen = new ConcurrentBag<ArenaMirror>();
            await Parallel.ForEachAsync(entrants, new ParallelOptions { MaxDegreeOfParallelism = 8, CancellationToken = ct }, async (row, token) =>
            {
                var s = row.Signup;
                try
                {
                    var (mirror, notice) = await battles.EnrollAsync(s.Owner, pending is null ? s.Entry.PresetId : "", row.Snapshot, token);
                    frozen.Add(mirror);
                    errors.TryRemove(s.Owner, out _);
                    if (notice.Length > 0) notices[s.Owner] = notice;
                    else if (pending is not null) notices[s.Owner] = "已用当前配装补录";
                }
                catch (Exception ex) when (ex is ArenaError or DomainException) { errors[s.Owner] = ex.Message; }
            });
            var changed = new List<ArenaSeason>();
            foreach (var pool in frozen.GroupBy(x => day.Realm ? x.Fighter.Realm : "天下第一大会"))
            {
                var previous = existing.GetValueOrDefault(pool.Key);
                if (previous is not null && (previous.Finished || previous.Players.Length != previous.Mirrors.Count))
                {
                    foreach (var mirror in pool) errors[Guid.Parse(mirror.Fighter.Id)] = "本组已结束，无法补录";
                    continue;
                }
                var season = ArenaSeason.Create(day, pool.Key, previous is null ? pool : previous.Mirrors.Values.Concat(pool), previous?.Seed);
                changed.Add(season);
            }
            var summary = new ArenaClose(new(errors), new(notices));
            var states = changed.ToDictionary(s => "cup:" + s.Key, s => Json(s));
            long? deadline = null;
            if (pending is not null)
            {
                // 补录只允许在原签表尚未开赛时完成，重启追赶不能重排任何已到点的比赛。
                var now = clock.GetUtcNow().ToUnixTimeMilliseconds();
                deadline = day.Midnight + 20 * 3600_000L;
                if (now >= deadline || existing.Values.Any(s => s.Fixtures.Any(f => f.Sealed || f.Scores.Length > 0 || f.Pair.StartMs <= now)))
                {
                    logger.LogWarning("{Date} 已到开赛边界，保留原签表，未补录 {Count} 人", day.Date, pending.Length);
                    return;
                }
            }
            states["closed:" + day.Date] = Json(summary);
            if (!await store.SaveBatchAsync(states, ct, deadline))
            {
                logger.LogWarning("{Date} 补录落库时已到开赛边界，保留原签表", day.Date);
                return;
            }
            foreach (var season in changed) seasons[season.Key] = season;
            closed[day.Date] = summary;
        }
        finally { writes.Release(); }
    }

    private async Task SaveSeasonAsync(ArenaSeason season, CancellationToken ct)
    {
        await store.SaveAsync("cup:" + season.Key, Json(season), ct);
        seasons[season.Key] = season;
    }

    // 完赛与移除本届手动备份同事务，历史角色卡仅随回放保留。
    private async Task FinishAsync(ArenaSeason season, CancellationToken ct)
    {
        await writes.WaitAsync(ct);
        try
        {
            var cleared = season.Players.Select(p => signups[(Guid.Parse(p.Id), season.Day.Realm)])
                .Where(s => s.Uploads is { Length: > 0 } uploads && uploads[^1].SavedAtMs >= season.Day.Cutoff
                    && uploads[^1].SavedAtMs < season.Day.Midnight + 86400_000L)
                .Select(s => s with { Uploads = null }).ToArray();
            var states = cleared.ToDictionary(s => $"signup:{s.Owner:D}:{s.Entry.Realm}", s => Json(s));
            states["cup:" + season.Key] = Json(season);
            await store.SaveBatchAsync(states, ct);
            foreach (var s in cleared) signups[(s.Owner, s.Entry.Realm)] = s;
            seasons[season.Key] = season;
        }
        finally { writes.Release(); }
    }

    private async Task AdvanceAsync(ArenaSeason season, long now, CancellationToken ct)
    {
        var plan = season.Plan(now);
        if (plan.Finished)
        {
            foreach (var (id, place) in plan.Places)
            {
                var prize = ArenaRules.Prize(season.Day.Realm, place);
                if (prize.Merit == 0) continue;
                await store.RewardAsync($"{season.Key}:{id}", id, $"{season.Day.Date} {season.Group}{(season.Day.Realm ? "论道" : "")} · 第{place}名",
                    prize.Merit, prize.Stones, prize.Pills, ct);
                await mail.PushSummaryAsync(Guid.Parse(id), ct);
            }
            await FinishAsync(season with { Finished = true, Places = plan.Places, Mirrors = [] }, ct);
            return;
        }
        var existing = season.Fixtures.ToDictionary(x => x.Pair.Key);
        var scheduled = plan.Matches.Select(p => existing.GetValueOrDefault(p.Key) ?? new ArenaFixture(p, [])).ToArray();
        var due = scheduled.Where(f => f.Scores.Length == 0 && f.Pair.StartMs <= now).ToArray();
        if (due.Any(f => !f.Sealed))
        {
            // 先持久化本轮参赛镜像。若生成剧本中断，重启不得再读取已变化的本体。
            season = await SealAsync(season, scheduled, ct);
        }
        var newPairs = due.Select(f => f.Pair).ToArray();
        existing = scheduled.ToDictionary(f => f.Pair.Key);
        var fixtures = new ConcurrentDictionary<string,ArenaFixture>(existing);
        await Parallel.ForEachAsync(newPairs, new ParallelOptions { CancellationToken = ct, MaxDegreeOfParallelism = 2 }, async (pair, token) =>
        {
            var key = $"{season.Key}:{pair.Key}";
            // 先落剧本再发布签表。中途重启时沿用已落盘的对决，不另抽随机结果。
            var stored = await store.ReplayAsync(key, token);
            ArenaReplayDto replay;
            if (stored is not null) replay = Parse<ArenaReplayDto>(stored);
            else
            {
                var a = season.Mirrors[pair.A];
                var b = season.Mirrors[pair.B];
                replay = battles.Fight(a, b, pair.Round, pair.BestOf, pair.StartMs, Random.Shared.NextInt64());
                await store.SaveReplayAsync(key, Json(replay), token, Json(new Dictionary<string, ArenaProfileDto?>
                    { [pair.A] = a.Profile, [pair.B] = b.Profile }));
            }
            fixtures[pair.Key] = existing[pair.Key] with { Scores = replay.Games.Select(g => new ArenaScore(g.StartMs + (long)Math.Ceiling(g.Seconds * 1000), g.Winner)).ToArray() };
        });
        var ordered = plan.Matches.Select(p => fixtures[p.Key]).ToArray();
        // 同轮所有对战结束后一次生成下一轮，避免每场完赛重复重排整张海选签表。
        var pending = ordered.Where(f => f.Scores.Length > 0 && f.End > now).GroupBy(f => f.Pair.StartMs).OrderBy(g => g.Key).FirstOrDefault();
        var upcoming = ordered.Where(f => f.Scores.Length == 0).Select(f => f.Pair.StartMs).DefaultIfEmpty(long.MaxValue).Min();
        var next = newPairs.Any(p => fixtures[p.Key].End <= now) ? now : Math.Min(upcoming, pending?.Max(x => x.End) ?? long.MaxValue);
        await SaveSeasonAsync(season with { Fixtures = ordered, Places = plan.Places, AdvanceAt = next }, ct);
    }

    public Dictionary<string,string[]> Titles()
    {
        RequireReady();
        return seasons.Values.Where(x => x.Finished && x.Places.Count > 0).GroupBy(x => x.Group)
            .Select(g => g.MaxBy(x => x.Day.Midnight)!).GroupBy(x => x.Places.Single(p => p.Value == 1).Key)
            .ToDictionary(g => g.Key, g => g.Select(x => x.Day.Realm ? x.Group + "·同境无双" : "万道之巅·天下独尊").ToArray());
    }

    public Task<ArenaHomeDto> HomeAsync(Guid id, CancellationToken ct)
    {
        RequireReady();
        var instant = clock.GetUtcNow();
        var now = instant.ToUnixTimeMilliseconds();
        List<ArenaEntryDto> entries = [];
        foreach (var realm in new[] { false, true })
        {
            var day = ArenaDay.Upcoming(instant, realm);
            signups.TryGetValue((id, realm), out var item);
            var key = id.ToString();
            var settled = closed.TryGetValue(day.Date, out var summary);
            var groups = seasons.Values.Where(s => s.Day == day).ToArray();
            var cup = groups.FirstOrDefault(s => s.Players.Any(player => player.Id == key));
            var upload = item?.Uploads?.LastOrDefault(u => u.SavedAtMs >= day.Cutoff);
            var mirror = upload?.Mirror ?? cup?.Mirrors.GetValueOrDefault(key);
            var error = summary?.Errors.GetValueOrDefault(id) ?? (upload is null ? summary?.Notices.GetValueOrDefault(id) : null);
            var count = settled ? groups.Sum(s => s.Players.Length) : signups.Values.Count(x => x.Entry.Realm == realm && x.Enters(day.Date));
            entries.Add(new(realm, day.Date, day.Cutoff, count, settled ? cup is not null : item?.Enters(day.Date) == true,
                item?.Entry.Auto == true, item?.Entry.PresetId ?? "", error ?? "", mirror?.Fighter,
                cup?.CanChange(key, now) == true, upload?.SavedAtMs ?? (mirror is null ? 0 : day.Cutoff)));
        }
        var cups = seasons.Values.OrderByDescending(s => s.Day.Midnight).ThenBy(s => s.Group, StringComparer.Ordinal).Select(s => s.Public(now)).ToArray();
        return Task.FromResult(new ArenaHomeDto(now, [.. entries], cups, Titles()));
    }

    public async Task<ArenaReplayDto> WatchAsync(string cup, string match, CancellationToken ct, int seen = 0)
    {
        RequireReady();
        var now = clock.GetUtcNow().ToUnixTimeMilliseconds();
        if (!seasons.TryGetValue(cup, out var season) || !season.Fixtures.Any(f => f.Pair.Key == match && f.Pair.StartMs <= now))
            throw new ArenaError("比赛尚未开始或不存在");
        var key = $"{cup}:{match}";
        if (!broadcasts.TryGetValue(key, out ArenaReplayDto? replay) || replay is null)
        {
            var json = await store.ReplayAsync(key, ct) ?? throw new ArenaError("回放已过期");
            replay = Parse<ArenaReplayDto>(json);
            if (replay.NowMs > now)
                broadcasts.Set(key, replay, new MemoryCacheEntryOptions { Size = 1 + replay.Games.Sum(g => g.Events.Length),
                    AbsoluteExpirationRelativeToNow = TimeSpan.FromMinutes(16) });
        }
        return ArenaBattles.Visible(replay, now, seen);
    }

    public override void Dispose()
    {
        base.Dispose();
        broadcasts.Dispose();
    }
}

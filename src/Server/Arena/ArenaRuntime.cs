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
internal sealed class ArenaRuntime(PostgresArenaRepository store, ArenaBattles battles, TimeProvider clock,
    ILogger<ArenaRuntime> logger, Server.Clean.Social.MailRuntime mail) : BackgroundService
{
    private readonly SemaphoreSlim writes = new(1);
    // 同场观众每秒取增量；热门剧本按事件数限量驻留，避免为每个观众重复查库解码。
    private readonly MemoryCache broadcasts = new(new MemoryCacheOptions { SizeLimit = 32_000 });
    private readonly ConcurrentDictionary<(Guid,bool), ArenaSignup> signups = new();
    private readonly ConcurrentDictionary<string,ArenaSeason> seasons = new();
    private readonly ConcurrentDictionary<string,Dictionary<Guid,string>> closed = new();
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
                else if (key.StartsWith("closed:")) closed[key[7..]] = Parse<Dictionary<Guid,string>>(json);
                else if (key.StartsWith("cup:")) seasons[key[4..]] = Parse<ArenaSeason>(json);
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
        foreach (var season in seasons.Values.Where(x => !x.Finished && x.AdvanceAt <= now))
        {
            try { await AdvanceAsync(season, now, ct); }
            catch (Exception ex) when (!ct.IsCancellationRequested) { logger.LogError(ex, "推进赛事 {Cup} 失败", season.Key); }
        }
    }

    private async Task CloseAsync(ArenaDay day, CancellationToken ct)
    {
        await writes.WaitAsync(ct);
        try
        {
            Dictionary<Guid,string> errors = [];
            var entrants = signups.Values.Where(s => s.Entry.Realm == day.Realm && s.Enters(day.Date)).ToArray();
            // 同步部分先取在线快照，离线装载限制并发，避免报名高峰用尽连接池。
            var frozen = new ConcurrentBag<ArenaMirror>();
            await Parallel.ForEachAsync(entrants, new ParallelOptions { MaxDegreeOfParallelism = 8, CancellationToken = ct }, async (s, token) =>
            {
                try { frozen.Add(await battles.CaptureAsync(s.Owner, s.Entry.PresetId, token)); }
                catch (Exception ex) when (ex is ArenaError or DomainException) { lock (errors) errors[s.Owner] = ex.Message; }
            });
            foreach (var pool in frozen.GroupBy(x => day.Realm ? x.Fighter.Realm : "天下第一大会"))
            {
                var season = ArenaSeason.Create(day, pool.Key, pool);
                if (!seasons.ContainsKey(season.Key)) await SaveSeasonAsync(season, ct);
            }
            await store.SaveAsync("closed:" + day.Date, Json(errors), ct);
            closed[day.Date] = errors;
        }
        finally { writes.Release(); }
    }

    private async Task SaveSeasonAsync(ArenaSeason season, CancellationToken ct)
    {
        await store.SaveAsync("cup:" + season.Key, Json(season), ct);
        seasons[season.Key] = season;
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
            await SaveSeasonAsync(season with { Finished = true, Places = plan.Places, Mirrors = [] }, ct);
            return;
        }
        var existing = season.Fixtures.ToDictionary(x => x.Pair.Key);
        var newPairs = plan.Matches.Where(p => !existing.ContainsKey(p.Key)).ToArray();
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
                replay = battles.Fight(season.Mirrors[pair.A], season.Mirrors[pair.B], pair.Round, pair.BestOf, pair.StartMs, Random.Shared.NextInt64());
                await store.SaveReplayAsync(key, Json(replay), token);
            }
            fixtures[pair.Key] = new(pair, replay.Games.Select(g => new ArenaScore(g.StartMs + (long)Math.Ceiling(g.Seconds * 1000), g.Winner)).ToArray());
        });
        var ordered = plan.Matches.Select(p => fixtures[p.Key]).ToArray();
        // 同轮所有对战结束后一次生成下一轮，避免每场完赛重复重排整张海选签表。
        var pending = ordered.Where(f => f.End > now).GroupBy(f => f.Pair.StartMs).OrderBy(g => g.Key).FirstOrDefault();
        var next = pending?.Max(x => x.End) ?? now;
        await SaveSeasonAsync(season with { Fixtures = ordered, Places = plan.Places, AdvanceAt = next }, ct);
    }

    public async Task RegisterAsync(Guid id, ArenaRegistrationDto entry, CancellationToken ct)
    {
        RequireReady();
        var day = ArenaDay.Upcoming(clock.GetUtcNow(), entry.Realm);
        if (entry.PresetId is null || entry.PresetId.Length > 36) throw new ArenaError("请选择有效配装");
        if (entry.Enrolled) await battles.CaptureAsync(id, entry.PresetId, ct);
        await writes.WaitAsync(ct);
        try
        {
            var now = clock.GetUtcNow().ToUnixTimeMilliseconds();
            if (entry.Date != day.Date || now < day.Open || now >= day.Cutoff || closed.ContainsKey(day.Date)) throw new ArenaError("当前不在报名时间内");
            var item = new ArenaSignup(id, entry);
            await store.SaveAsync($"signup:{id:D}:{entry.Realm}", Json(item), ct);
            signups[(id, entry.Realm)] = item;
        }
        finally { writes.Release(); }
    }

    public Dictionary<string,string[]> Titles()
    {
        RequireReady();
        return seasons.Values.Where(x => x.Finished && x.Places.Count > 0).GroupBy(x => x.Group)
            .Select(g => g.MaxBy(x => x.Day.Midnight)!).GroupBy(x => x.Places.Single(p => p.Value == 1).Key)
            .ToDictionary(g => g.Key, g => g.Select(x => x.Day.Realm ? x.Group + "·同境无双" : "万道之巅·天下独尊").ToArray());
    }

    public async Task<ArenaHomeDto> HomeAsync(Guid id, CancellationToken ct)
    {
        RequireReady();
        var instant = clock.GetUtcNow();
        var now = instant.ToUnixTimeMilliseconds();
        List<ArenaEntryDto> entries = [];
        foreach (var realm in new[] { false, true })
        {
            var day = ArenaDay.Upcoming(instant, realm);
            signups.TryGetValue((id, realm), out var item);
            var preset = item?.Entry.PresetId ?? "";
            var enrolled = item?.Enters(day.Date) == true;
            var error = "";
            ArenaFighterDto? preview = null;
            if (closed.TryGetValue(day.Date, out var errors))
            {
                error = errors.GetValueOrDefault(id, "");
                preview = seasons.Values.Where(x => x.Day == day).SelectMany(x => x.Players).FirstOrDefault(x => x.Id == id.ToString("D"));
            }
            else
            {
                try { preview = (await battles.CaptureAsync(id, preset, ct)).Fighter; }
                catch (Exception ex) when (ex is ArenaError or DomainException) { error = ex.Message; }
            }
            entries.Add(new(realm, day.Date, day.Cutoff, signups.Values.Count(x => x.Entry.Realm == realm && x.Enters(day.Date)) - (errors?.Count ?? 0),
                enrolled && (now < day.Cutoff || error == ""), item?.Entry.Auto == true, preset, error, preview));
        }
        var cups = seasons.Values.OrderByDescending(s => s.Day.Midnight).ThenBy(s => s.Group, StringComparer.Ordinal).Select(s => s.Public(now)).ToArray();
        return new(now, [.. entries], cups, Titles());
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

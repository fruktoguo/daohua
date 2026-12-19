using System.Collections.Concurrent;
using Domain.Common;
using Domain.Market;
using Protocol;
using Server.Clean;

namespace Server;

internal sealed partial class ArenaRuntime
{
    private ArenaSeason? Active(ArenaDay day, Guid id) => seasons.Values.FirstOrDefault(s =>
        s.Day == day && !s.Finished && s.Mirrors.ContainsKey(id.ToString()));

    private async Task SaveSignupAsync(ArenaSignup item, CancellationToken ct)
    {
        await store.SaveAsync($"signup:{item.Owner:D}:{item.Entry.Realm}", Json(item), ct);
        signups[(item.Owner, item.Entry.Realm)] = item;
    }

    // 自动报名按届冻结。写入当届日期，重启或部分失败重试时不得重新抽取已固定的成长。
    private async Task<ArenaSignup[]> LockGrowthAsync(ArenaDay day, IEnumerable<ArenaSignup> entries, CancellationToken ct)
    {
        var result = entries.ToArray();
        var online = result.Select(item => item.Entry.Date != day.Date || item.Growth is null ? battles.Snapshot(item.Owner) : null).ToArray();
        await Parallel.ForEachAsync(Enumerable.Range(0, result.Length), new ParallelOptions { MaxDegreeOfParallelism = 8, CancellationToken = ct }, async (i, token) =>
        {
            var item = result[i];
            if (item.Entry.Date == day.Date && item.Growth is not null) return;
            var growth = online[i] is { } snapshot ? ArenaGrowth.From(snapshot.State) : await battles.GrowthAsync(item.Owner, token);
            result[i] = item with { Entry = item.Entry with { Date = day.Date, Enrolled = true }, Growth = growth };
            await SaveSignupAsync(result[i], token);
        });
        return result;
    }

    private void CheckRealm(ArenaDay day, Guid id, ArenaGrowth? growth)
    {
        if (growth is not null && Active(day, id) is { } cup &&
            MarketBailoutRules.MajorRealmNameOf(MarketBailoutRules.MajorRealmIndexOf(growth.RealmLevel)) != cup.Mirrors[id.ToString()].Fighter.Realm)
            throw new ArenaError("已跨境界，本届保留原配装");
    }

    public async Task<ArenaMirror> PreviewAsync(Guid id, bool realm, string preset, CancellationToken ct)
    {
        RequireReady();
        var day = ArenaDay.Upcoming(clock.GetUtcNow(), realm);
        signups.TryGetValue((id, realm), out var item);
        var growth = item?.Entry.Date == day.Date ? item.Growth : null;
        CheckRealm(day, id, growth);
        return await battles.CaptureAsync(id, preset, ct, growth: growth);
    }

    private async Task<ArenaSeason> SealAsync(ArenaSeason season, ArenaFixture[] scheduled, ArenaFixture[] due,
        Dictionary<string,PlayerRuntimeSnapshot?> snapshots, CancellationToken ct)
    {
        var pending = due.Where(f => !f.Sealed).SelectMany(f => new[] { f.Pair.A, f.Pair.B }).ToArray();
        var mirrors = new ConcurrentDictionary<string, ArenaMirror>(season.Mirrors);
        var warnings = new ConcurrentDictionary<string, string>();
        // 重启时可能直接补算尚未发布签表的场次。
        foreach (var key in pending)
            if (!snapshots.ContainsKey(key)) snapshots[key] = battles.Snapshot(Guid.Parse(key));
        await writes.WaitAsync(ct);
        Dictionary<string, ArenaSignup> choices;
        try { choices = pending.ToDictionary(key => key, key => signups[(Guid.Parse(key), season.Day.Realm)]); }
        finally { writes.Release(); }
        await Parallel.ForEachAsync(choices, new ParallelOptions { MaxDegreeOfParallelism = 8, CancellationToken = ct }, async (entry, token) =>
        {
            var (key, signup) = entry;
            // 跨日恢复只用旧届最后的镜像，不得回写或读取下一届的配装和成长。
            if (signup.Entry.Date != season.Day.Date || season.Day != ArenaDay.Upcoming(clock.GetUtcNow(), season.Day.Realm))
            {
                warnings[key] = "跨日补赛，已沿用上次有效配装";
                return;
            }
            try
            {
                CheckRealm(season.Day, signup.Owner, signup.Growth);
                mirrors[key] = await battles.FreezeAtStartAsync(signup, snapshots[key], token);
            }
            catch (Exception ex) when (ex is ArenaError or DomainException)
            {
                warnings[key] = $"{ex.Message}，已沿用上次有效配装";
            }
        });
        for (var i = 0; i < scheduled.Length; i++)
        {
            var f = scheduled[i];
            if (!f.Sealed && f.Scores.Length == 0 && choices.ContainsKey(f.Pair.A) && choices.ContainsKey(f.Pair.B))
                scheduled[i] = f with { Sealed = true, WarningA = warnings.GetValueOrDefault(f.Pair.A, ""), WarningB = warnings.GetValueOrDefault(f.Pair.B, "") };
        }
        return season with { Mirrors = new(mirrors), Fixtures = scheduled };
    }

    public async Task<ArenaProfileViewDto> ProfileAsync(Guid id, bool? realm, string? presetId, string? cup, string? match, CancellationToken ct)
    {
        RequireReady();
        var now = clock.GetUtcNow();
        var key = id.ToString();
        if (cup is not null || match is not null)
        {
            if (cup is null || !seasons.TryGetValue(cup, out var season) ||
                season.Fixtures.FirstOrDefault(f => f.Pair.Key == match && f.Includes(key) && f.Pair.StartMs <= now.ToUnixTimeMilliseconds()) is not { } fixture)
                throw new ArenaError("仅可查看本人已开赛场次");
            var json = await store.ProfileAsync($"{cup}:{match}", id, ct) ?? throw new ArenaError("本场暂无角色卡或已过期");
            return new(Parse<ArenaProfileDto>(json), true, fixture.Warning(key));
        }
        if (!realm.HasValue || presetId is null || presetId.Length > 36) throw new ArenaError("请选择赛事与配装");
        var day = ArenaDay.Upcoming(now, realm.Value);
        var active = Active(day, id);
        if (active?.Locked(key, now.ToUnixTimeMilliseconds()) is { } locked)
        {
            if (!locked.Sealed && locked.Scores.Length == 0) throw new ArenaError("开赛锁定中，请稍后查看");
            return new(active.Mirrors[key].Profile ?? throw new ArenaError("本场暂无角色卡"), true, locked.Warning(key));
        }
        if (now.ToUnixTimeMilliseconds() >= day.Cutoff && active?.CanChange(key, now.ToUnixTimeMilliseconds()) != true)
            throw new ArenaError("请在我的比赛中查看已开赛场次");
        var preview = await PreviewAsync(id, realm.Value, presetId, ct);
        return new(preview.Profile!, false, "");
    }
}

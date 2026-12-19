using Domain.Arena;
using Protocol;

namespace Server;

internal sealed record ArenaDay(string Date, long Midnight, bool Realm)
{
    public static readonly TimeSpan Zone = TimeSpan.FromHours(8);
    public long Cutoff => Midnight + 18 * 3600_000L;
    public long Open => Realm ? Midnight : Midnight - 6 * 86400_000L;
    public static ArenaDay Upcoming(DateTimeOffset now, bool realm)
    {
        var day = now.ToOffset(Zone).Date;
        while (realm ? day.DayOfWeek is not (DayOfWeek.Tuesday or DayOfWeek.Thursday or DayOfWeek.Saturday)
                     : day.DayOfWeek != DayOfWeek.Sunday) day = day.AddDays(1);
        return new(day.ToString("yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture), new DateTimeOffset(day, Zone).ToUnixTimeMilliseconds(), realm);
    }
}

internal sealed record ArenaSignup(Guid Owner, ArenaRegistrationDto Entry, ArenaGrowth? Growth = null)
{
    public bool Enters(string date) => Entry.Date == date ? Entry.Enrolled : Entry.Auto && string.CompareOrdinal(Entry.Date, date) < 0;
}

internal sealed record ArenaScore(long EndMs, string Winner);
internal sealed record ArenaFixture(Domain.Arena.ArenaPair Pair, ArenaScore[] Scores, bool Sealed = false,
    string WarningA = "", string WarningB = "")
{
    public bool Includes(string id) => Pair.A == id || Pair.B == id;
    public string Warning(string id) => Pair.A == id ? WarningA : WarningB;
    public long End => Scores.Length == 0 ? long.MaxValue : Scores[^1].EndMs;
    public ArenaMatchDto Public(long now)
    {
        var a = Scores.Count(x => x.EndMs <= now && x.Winner == Pair.A);
        var b = Scores.Count(x => x.EndMs <= now && x.Winner == Pair.B);
        return new(Pair.Key, Pair.Round, Pair.StartMs, Pair.BestOf, Pair.A, Pair.B, a, b,
            now >= End ? Scores[^1].Winner : "", Scores.Length > 0 && now >= Pair.StartMs && now < End);
    }
}

/// <summary>私有镜像只在赛事进行中持有。每次以已经完成的对阵为依据构建下一轮，公开投影不带未到时间的比分。</summary>
internal sealed record ArenaSeason(ArenaDay Day, string Group, long Seed, ArenaFighterDto[] Players,
    Dictionary<string,ArenaMirror> Mirrors, ArenaFixture[] Fixtures, Dictionary<string,int> Places, bool Finished,
    long AdvanceAt)
{
    public string Key => $"{Day.Date}:{Group}";
    public ArenaFixture? Locked(string id, long now) => Fixtures.FirstOrDefault(f => f.Includes(id) && f.Pair.StartMs <= now && now < f.End);
    public bool CanChange(string id, long now)
    {
        if (Finished || !Mirrors.ContainsKey(id) || Places.ContainsKey(id) || Locked(id, now) is not null) return false;
        // 重启追赶时下一场可能已经到点但尚未生成签表，不能借此窗口改装。
        var plan = Plan(now);
        return !plan.Finished && !plan.Places.ContainsKey(id) && !plan.Matches.Any(p => p.StartMs <= now
            && (p.A == id || p.B == id) && !Fixtures.Any(f => f.Pair.Key == p.Key));
    }
    public ArenaCupDto Public(long now) => new(Key, Day.Date, Group, Day.Realm, Finished, Players,
        Fixtures.Select(x => x.Public(now)).ToArray(), Places);

    public ArenaPlan Plan(long now) => ArenaRules.Plan(Day.Realm, Day.Midnight,
        Players.Select(p => new ArenaSeed(p.Id, p.Score)).ToArray(),
        Fixtures.Where(f => f.End <= now).ToDictionary(f => f.Pair.Key, f => new ArenaResult(f.Scores[^1].Winner)), Seed);

    public static ArenaSeason Create(ArenaDay day, string group, IEnumerable<ArenaMirror> entries)
    {
        var roster = entries.ToDictionary(x => x.Fighter.Id);
        var seed = Random.Shared.NextInt64();
        var draw = roster.Values.Select(x => x.Fighter).OrderBy(x => x.Id, StringComparer.Ordinal).ToArray();
        new Random(seed.GetHashCode()).Shuffle(draw);
        return new(day, group, seed, draw.OrderByDescending(x => x.Score).ToArray(), roster, [], [], false, day.Cutoff);
    }
}

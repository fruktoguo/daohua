using Domain.Arena;
using Xunit;

namespace Domain.Tests;

public sealed class ArenaRulesTests
{
    private const long Midnight = 1_800_000_000_000;
    private static long At(int minute) => Midnight + minute * 60_000L;
    private static ArenaSeed[] Seeds(int count) => Enumerable.Range(1, count).Select(i => new ArenaSeed($"p{i}", -i)).ToArray();

    [Fact]
    public void NotEnoughPlayers_NoMatchOrAward()
    {
        foreach (var realm in new[] { true, false })
        foreach (var count in new[] { 0, 1 })
        {
            var plan = ArenaRules.Plan(realm, Midnight, Seeds(count), new Dictionary<string, ArenaResult>(), 0);
            Assert.True(plan.Finished);
            Assert.Empty(plan.Matches);
            Assert.Empty(plan.Places);
        }
    }

    [Theory]
    [InlineData(2, 1260, 1)]
    [InlineData(3, 1220, 4)]
    [InlineData(4, 1220, 6)]
    [InlineData(5, 1210, 8)]
    [InlineData(6, 1210, 10)]
    [InlineData(7, 1210, 12)]
    [InlineData(8, 1210, 14)]
    [InlineData(9, 1200, 15)]
    [InlineData(16, 1200, 22)]
    [InlineData(24, 1190, 30)]
    [InlineData(33, 1180, 39)]
    [InlineData(65, 1170, 71)]
    [InlineData(128, 1170, 134)]
    public void WorldBracket_SkipsEmptyRoundsAndAssignsOnlyRealLosses(int count, int firstMinute, int total)
    {
        var plan = Finish(count);
        Assert.Equal(total, plan.Matches.Length);
        Assert.Equal(At(firstMinute), plan.Matches[0].StartMs);
        Assert.Equal(5, plan.Matches[^1].BestOf);
        Assert.Equal(At(1260), plan.Matches[^1].StartMs);
        Assert.All(plan.Matches[..^1], m => Assert.Equal(m.StartMs < At(1210) ? 1 : 3, m.BestOf));
        int[] ranks = [1, 2, 3, 4, 5, 5, 7, 7, .. Enumerable.Repeat(9, 8), .. Enumerable.Repeat(17, 16),
            .. Enumerable.Repeat(33, 32), .. Enumerable.Repeat(65, 64)];
        Assert.Equal(ranks.Take(count), plan.Places.Values.Order());
    }

    [Fact]
    public void Mirror_HighSeedsGetByesAndUpsetsKeepTheirSlotsEvenWhenAnotherMatchIsPending()
    {
        var seeds = Seeds(24);
        Dictionary<string, ArenaResult> results = [];
        var initial = ArenaRules.Plan(false, Midnight, seeds, results, 23);
        var first = initial.Matches.Where(m => m.StartMs == At(1190)).ToArray();
        Assert.Equal(8, first.Length);
        Assert.Equal(Seeds(24).Skip(8).Select(s => s.Id).Order(), first.SelectMany(m => new[] { m.A, m.B }).Order());
        var game = first.Single(m => m.A == "p16");
        Assert.Equal("p17", game.B);
        results.Add(game.Key, new(game.B));
        var next = ArenaRules.Plan(false, Midnight, seeds, results, 23);
        var known = Assert.Single(next.Matches, m => m.StartMs == At(1200));
        Assert.Equal(("p1", "p17"), (known.A, known.B));
        results[game.Key] = new("p1");
        Assert.Throws<InvalidOperationException>(() => ArenaRules.Plan(false, Midnight, seeds, results, 23));
    }

    [Fact]
    public void DoubleElimination_CrossesLosersAndResetsOnlyAfterChallengerWin()
    {
        var plan = Finish(8, decide: m => m.Round is "总决赛" or "重置决赛" ? m.B : m.A);
        Assert.Equal(new[] { ("p1", "p8"), ("p4", "p5"), ("p2", "p7"), ("p3", "p6") },
            plan.Matches[..4].Select(m => (m.A, m.B)));
        Assert.Equal(new[] { ("p8", "p3"), ("p7", "p4") },
            plan.Matches.Where(m => m.StartMs == At(1230)).Select(m => (m.A, m.B)));
        Assert.Equal(15, plan.Matches.Length);
        var final = plan.Matches[^2];
        var reset = plan.Matches[^1];
        var upper = Assert.Single(plan.Matches, m => m.Round == "胜者组决赛");
        Assert.Equal(("p1", "p2"), (upper.A, upper.B));
        Assert.Equal((final.A, final.B, 5), (reset.A, reset.B, reset.BestOf));
        Assert.Equal(1, plan.Places[final.B]);
        Assert.Equal(2, plan.Places[final.A]);
    }

    [Fact]
    public void Realm_SingleEliminationStartsAtTwentyAndSharesBronze()
    {
        var plan = Finish(129, true);
        Assert.Equal(128, plan.Matches.Length);
        Assert.Equal(At(1200), plan.Matches[0].StartMs);
        Assert.All(plan.Matches, m => Assert.Equal(1, m.BestOf));
        Assert.Equal(new[] { 1, 2, 3, 3, 5, 5, 5, 5 }, plan.Places.Values.Order().Take(8));
    }

    [Theory]
    [InlineData(129, 7)]
    [InlineData(256, 7)]
    [InlineData(257, 9)]
    [InlineData(512, 9)]
    [InlineData(513, 10)]
    [InlineData(1025, 11)]
    public void Swiss_RoundsByesPairingAndCutoff(int count, int rounds)
    {
        var plan = Finish(count);
        var groups = plan.Matches.Where(m => m.Round.StartsWith("海选第", StringComparison.Ordinal)).GroupBy(m => m.Round).ToArray();
        Assert.Equal(rounds, groups.Length);
        Assert.Equal(At(1090), groups[0].First().StartMs);
        Assert.Equal(Enumerable.Range(1, count / 2).Select(i => ($"p{i}", $"p{i + count / 2}")), groups[0].Select(m => (m.A, m.B)));
        var byes = new HashSet<string>();
        var opponents = new HashSet<(string, string)>();
        foreach (var group in groups)
        {
            var participants = group.SelectMany(m => new[] { m.A, m.B }).ToHashSet();
            Assert.Equal(count / 2 * 2, participants.Count);
            if (count % 2 == 1)
                Assert.True(byes.Add(Assert.Single(Seeds(count).Select(s => s.Id).Except(participants))));
            foreach (var m in group)
                Assert.True(opponents.Add(string.CompareOrdinal(m.A, m.B) < 0 ? (m.A, m.B) : (m.B, m.A)));
        }
        var main = plan.Matches.Where(m => m.StartMs == At(1180)).ToArray();
        Assert.Equal(32, main.Length);
        Assert.Equal(count - 64, plan.Places.Values.Count(p => p == 65));
        // 此处全部由 A 获胜，故总轮次减掉作为 B 的场数即为积分，轮空没有假想对手。
        var swiss = groups.SelectMany(g => g).ToArray();
        var beaten = swiss.ToLookup(m => m.A, m => m.B);
        var lost = swiss.ToLookup(m => m.B, m => m.A);
        double Points(string id) => rounds - lost[id].Count();
        (double, double, double) Rank(string id) => (Points(id), beaten[id].Concat(lost[id]).Average(Points), beaten[id].Sum(Points));
        var cutoff = Seeds(count).Select(s => Rank(s.Id)).OrderDescending().ElementAt(63);
        var top = main.SelectMany(m => new[] { m.A, m.B }).ToHashSet();
        Assert.Equal(64, top.Count);
        Assert.Equal(cutoff, top.Min(Rank));
        Assert.True(plan.Places.Where(p => p.Value == 65).Max(p => Rank(p.Key)).CompareTo(cutoff) <= 0);
        foreach (var game in plan.Matches.Where(m => m.Round.StartsWith("海选附加赛", StringComparison.Ordinal)))
        {
            Assert.Equal(cutoff, Rank(game.A));
            Assert.Equal(cutoff, Rank(game.B));
            Assert.DoesNotContain(game.B, top);
        }
        if (count == 256)
            Assert.Contains(plan.Matches, m => m.Round.StartsWith("海选附加赛", StringComparison.Ordinal));
    }

    [Fact]
    public void Draw_ReplaysIndependentlyOfInputOrder()
    {
        var seeds = Seeds(16).Select(s => s with { Score = 1 }).ToArray();
        Dictionary<string, ArenaResult> results = [];
        var first = ArenaRules.Plan(false, Midnight, seeds, results, 42);
        var again = ArenaRules.Plan(false, Midnight, seeds.Reverse().ToArray(), results, 42);
        Assert.Equal(first.Matches, again.Matches);
        Assert.NotEqual(first.Matches, ArenaRules.Plan(false, Midnight, seeds, results, 43).Matches);
    }

    [Fact]
    public void Prize_OnlyFinalTierApplies()
    {
        ArenaPrize[] world = [new(10000, 10, 20), new(7000, 7, 14), new(5000, 5, 10), new(3500, 4, 8),
            new(2500, 3, 6), new(1800, 2, 4), new(1000, 1, 2), new(500, 0, 1), new(200, 0, 0), new(0, 0, 0)];
        Assert.Equal(world, new[] { 1, 2, 3, 4, 5, 7, 9, 17, 33, 65 }.Select(p => ArenaRules.Prize(false, p)));
        ArenaPrize[] realm = [new(1500, 2, 3), new(900, 1, 2), new(500, 0, 1), new(200, 0, 0), new(0, 0, 0)];
        Assert.Equal(realm, new[] { 1, 2, 3, 5, 9 }.Select(p => ArenaRules.Prize(true, p)));
    }

    private static ArenaPlan Finish(int count, bool realm = false, Func<ArenaPair, string>? decide = null)
    {
        var seeds = Seeds(count);
        Dictionary<string, ArenaResult> results = [];
        while (true)
        {
            var plan = ArenaRules.Plan(realm, Midnight, seeds, results, 123);
            if (plan.Finished)
            {
                Assert.Equal(results.Count, plan.Matches.Length);
                Assert.Equal(count, plan.Places.Count);
                return plan;
            }
            var open = plan.Matches.Where(m => !results.ContainsKey(m.Key)).ToArray();
            Assert.NotEmpty(open);
            foreach (var m in open)
                results.Add(m.Key, new(decide?.Invoke(m) ?? m.A));
        }
    }
}

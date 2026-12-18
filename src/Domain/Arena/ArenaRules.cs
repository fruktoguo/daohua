using System.Numerics;

namespace Domain.Arena;

public record ArenaSeed(string Id, double Score);
public record ArenaPair(string Key, string Round, long StartMs, string A, string B, int BestOf);
public record ArenaResult(string Winner);
public record ArenaPlan(ArenaPair[] Matches, Dictionary<string, int> Places, bool Finished);
public record ArenaPrize(double Merit, double Stones, double Pills);

/// <summary>只根据锁定种子和已结束的整场赛果重建赛程，时间均为计划时间。</summary>
public static class ArenaRules
{
    public static ArenaPlan Plan(bool realm, long midnightMs, ArenaSeed[] seeds,
        IReadOnlyDictionary<string, ArenaResult> results, long seed)
    {
        if (seeds.Length < 2)
            return new([], [], true);

        // 先按唯一标识规范化输入，避免存储返回顺序影响同道行抽签和海选附加赛。
        var draw = seeds.OrderBy(s => s.Id, StringComparer.Ordinal).ToArray();
        new Random(seed.GetHashCode()).Shuffle(draw);
        var players = draw.OrderByDescending(s => s.Score).Select(s => s.Id).ToArray();
        var bracket = new Bracket(midnightMs, players, results);
        var entrants = Enumerable.Range(0, players.Length).ToArray();
        if (!realm && players.Length > 128)
        {
            var lottery = draw.Select((s, i) => (s.Id, i)).ToDictionary(x => x.Id, x => x.i, StringComparer.Ordinal);
            entrants = bracket.Qualify(entrants, lottery);
            if (entrants.Length == 0)
                return bracket.Snapshot(false);
        }

        var slots = Mirror(entrants);
        if (realm)
        {
            var minute = 20 * 60;
            while (slots.Length > 1)
            {
                var name = slots.Length switch { 2 => "决赛", 4 => "半决赛", _ => $"{slots.Length}强赛" };
                slots = bracket.Single(slots, name, minute);
                minute += 10;
            }
        }
        else
        {
            while (slots.Length > 8)
            {
                var name = slots.Length == 128 ? "入围赛" : $"{slots.Length}强赛";
                slots = bracket.Single(slots, name, 20 * 60 - 10 * (BitOperations.Log2((uint)slots.Length) - 4));
            }
            slots = bracket.Finals(slots);
        }
        return bracket.Complete(slots[0]);
    }

    public static ArenaPrize Prize(bool realm, int place) => (realm, place) switch
    {
        (_, <= 0) => new(0, 0, 0),
        (true, 1) => new(1500, 2, 3),
        (true, 2) => new(900, 1, 2),
        (true, 3) => new(500, 0, 1),
        (true, <= 8) => new(200, 0, 0),
        (false, 1) => new(10000, 10, 20),
        (false, 2) => new(7000, 7, 14),
        (false, 3) => new(5000, 5, 10),
        (false, 4) => new(3500, 4, 8),
        (false, <= 6) => new(2500, 3, 6),
        (false, <= 8) => new(1800, 2, 4),
        (false, <= 16) => new(1000, 1, 2),
        (false, <= 32) => new(500, 0, 1),
        (false, <= 64) => new(200, 0, 0),
        _ => new(0, 0, 0)
    };

    private static int?[] Mirror(int[] entrants)
    {
        int[] order = [0, 1];
        while (order.Length < entrants.Length)
        {
            var size = order.Length * 2;
            order = order.SelectMany(s => new[] { s, size - 1 - s }).ToArray();
        }
        return Array.ConvertAll(order, s => s < entrants.Length ? (int?)entrants[s] : null);
    }

    private sealed class Bracket(long midnightMs, string[] players, IReadOnlyDictionary<string, ArenaResult> results)
    {
        // 签位为道行序号。空签直接轮空；待定签必须等上游赛果，不能阻塞其他分支。
        private const int Pending = -1;
        private readonly List<ArenaPair> matches = [];
        private readonly Dictionary<string, int> places = new(StringComparer.Ordinal);

        public ArenaPlan Snapshot(bool finished) => new([.. matches], places, finished);

        public ArenaPlan Complete(int? champion)
        {
            if (champion is not >= 0)
                return Snapshot(false);
            places.Add(players[champion.Value], 1);
            return Snapshot(true);
        }

        private (int? Winner, int? Loser) Play(string key, string name, int minute, int bestOf, int? a, int? b)
        {
            if (a is null || b is null)
                return (a ?? b, null);
            if (a == Pending || b == Pending)
                return (Pending, Pending);

            var pair = new ArenaPair(key, name, midnightMs + minute * 60_000L, players[a.Value], players[b.Value], bestOf);
            matches.Add(pair);
            if (!results.TryGetValue(key, out var result))
                return (Pending, Pending);
            if (result.Winner == pair.A) return (a, b);
            if (result.Winner == pair.B) return (b, a);
            throw new InvalidOperationException($"竞技场场次 {key} 的胜者不在对阵双方中。");
        }

        private (int?[] Winners, int?[] Losers) Round(int?[] slots, string code, string name, int minute,
            int bestOf, int eliminatedPlace = 0)
        {
            var winners = new int?[slots.Length / 2];
            var losers = new int?[winners.Length];
            for (var i = 0; i < winners.Length; i++)
            {
                (winners[i], losers[i]) = Play($"{code}-{i}", name, minute, bestOf, slots[2 * i], slots[2 * i + 1]);
                if (eliminatedPlace > 0 && losers[i] is >= 0 and int loser)
                    places.Add(players[loser], eliminatedPlace);
            }
            return (winners, losers);
        }

        public int?[] Single(int?[] slots, string name, int minute) =>
            Round(slots, $"s{slots.Length}", name, minute, 1, Math.Min(65, slots.Length / 2 + 1)).Winners;

        public int?[] Finals(int?[] slots)
        {
            if (slots.Length == 2)
                return Round(slots, "f", "总决赛", 21 * 60, 5, 2).Winners;

            int?[] lower = [null, null];
            if (slots.Length == 8)
            {
                var opening = Round(slots, "w1", "胜者组首轮", 1210, 3);
                slots = opening.Winners;
                lower = Round(opening.Losers, "l1", "败者组首轮", 1220, 3, 7).Winners;
            }
            var semi = Round(slots, "w2", "胜者组半决赛", 1220, 3);
            // 胜者组半决赛落败者进入另一半区；四席双败没有首轮败者，直接推进。
            var cross = Round([lower[0], semi.Losers[1], lower[1], semi.Losers[0]], "l2", "败者组第二轮", 1230, 3, 5);
            var upperFinal = Round(semi.Winners, "w3", "胜者组决赛", 1240, 3);
            var lowerSemi = Round(cross.Winners, "l3", "败者组第三轮", 1240, 3, 4);
            var lowerFinal = Round([lowerSemi.Winners[0], upperFinal.Losers[0]], "l4", "败者组决赛", 1250, 3, 3);
            int?[] finalists = [upperFinal.Winners[0], lowerFinal.Winners[0]];
            var final = Round(finalists, "f", "总决赛", 1260, 5);
            if (final.Winners[0] is >= 0 and int winner)
            {
                if (winner == finalists[1])
                    return Round(finalists, "r", "重置决赛", 1275, 5, 2).Winners;
                places.Add(players[finalists[1]!.Value], 2);
            }
            return final.Winners;
        }

        public int[] Qualify(int[] entrants, Dictionary<string, int> lottery)
        {
            var rounds = entrants.Length <= 256 ? 7 : BitOperations.Log2((uint)(entrants.Length - 1)) + 1;
            var table = entrants.Select(_ => new Standing()).ToArray();
            var minute = 18 * 60 + 10;
            for (var r = 1; r <= rounds; r++, minute += 4)
            {
                var complete = true;
                var index = 0;
                foreach (var (a, b) in SwissPairs(entrants, table))
                {
                    var (winner, loser) = Play($"q{r}-{index++}", $"海选第{r}轮", minute, 1, a, b);
                    if (winner == Pending)
                    {
                        complete = false;
                        continue;
                    }
                    var win = table[winner!.Value];
                    var loss = table[loser!.Value];
                    win.Points++;
                    win.Beaten.Add(loss);
                    win.Opponents.Add(loss);
                    loss.Opponents.Add(win);
                }
                if (!complete) return [];
            }

            var ranked = entrants.OrderByDescending(i => table[i].Rank).ThenBy(i => lottery[players[i]]).ToArray();
            var cutoff = table[ranked[63]].Rank;
            var qualified = ranked.TakeWhile(i => table[i].Rank != cutoff).ToList();
            var tied = ranked.Skip(qualified.Count).TakeWhile(i => table[i].Rank == cutoff).ToList();
            var spots = 64 - qualified.Count;
            // 争议名额可能不是二的幂。每轮最多淘汰超额人数，其余按本届抽签轮空。
            for (var r = 1; tied.Count > spots; r++, minute += 4)
            {
                var count = Math.Min(tied.Count / 2, tied.Count - spots);
                var next = tied.GetRange(0, tied.Count - 2 * count);
                for (var i = 0; i < count; i++)
                {
                    var (winner, _) = Play($"t{r}-{i}", $"海选附加赛第{r}轮", minute, 1,
                        tied[tied.Count - 2 * count + i], tied[^(i + 1)]);
                    next.Add(winner!.Value);
                }
                if (next.Contains(Pending)) return [];
                tied = next;
            }
            qualified.AddRange(tied);
            foreach (var i in entrants.Except(qualified))
                places.Add(players[i], 65);
            qualified.Sort();
            return [.. qualified];
        }
    }

    private sealed class Standing
    {
        public double Points;
        public bool Bye;
        public List<Standing> Opponents { get; } = [];
        public List<Standing> Beaten { get; } = [];
        public (double, double, double) Rank => (Points, Opponents.Average(o => o.Points), Beaten.Sum(o => o.Points));
    }

    private static List<(int A, int B)> SwissPairs(int[] entrants, Standing[] table)
    {
        var pairs = new List<(int A, int B)>(entrants.Length / 2);
        var bye = -1;
        if (entrants.Length % 2 != 0)
        {
            bye = entrants.Reverse().Where(i => !table[i].Bye).MinBy(i => table[i].Points);
            table[bye].Bye = true;
            table[bye].Points++;
        }

        // 各积分组依道行上下池同序对阵，奇数时末位下调到下一组。
        int? carry = null;
        foreach (var group in entrants.Where(i => i != bye).GroupBy(i => table[i].Points).OrderByDescending(g => g.Key))
        {
            var pool = group.ToList();
            if (carry is int extra) pool.Insert(0, extra);
            carry = pool.Count % 2 == 0 ? null : pool[^1];
            var half = pool.Count / 2;
            var start = pairs.Count;
            for (var i = 0; i < half; i++)
                pairs.Add((pool[i], pool[i + half]));
            AvoidRematches(start, pairs.Count);
        }
        AvoidRematches(0, pairs.Count);
        return pairs;

        // 优先在同组交换下池对手，找不到时才从相邻组调剂。交换不能制造新的重赛。
        bool Fresh(int a, int b) => !table[a].Opponents.Contains(table[b]);
        void AvoidRematches(int start, int end)
        {
            for (var i = start; i < end; i++)
            {
                var (a, b) = pairs[i];
                if (Fresh(a, b)) continue;
                for (var d = 1; d < end - start; d++)
                    if (Swap(i, i + d) || Swap(i, i - d)) break;
            }

            bool Swap(int i, int j)
            {
                if (j < start || j >= end) return false;
                var (a, b) = pairs[i];
                var (c, d) = pairs[j];
                if (!Fresh(a, d) || !Fresh(c, b)) return false;
                pairs[i] = (a, d);
                pairs[j] = (c, b);
                return true;
            }
        }
    }
}

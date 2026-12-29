using Protocol;

namespace Server.Clean.Social;

/// <summary>只处理纯存在感投影；关系、邀请、席位和牌局变化仍发送完整视图。</summary>
internal static class SocialPresenceDeltaMapper
{
    internal static SocialPresenceDeltaDto? Build(long baseSequence, SocialStateDto previous, SocialStateDto current)
    {
        var nearby = Diff(previous.NearbyPlayers, current.NearbyPlayers);
        var friends = Diff(previous.Friends, current.Friends);
        var members = current.Party is { } party ? Diff(previous.Party!.Members, party.Members) : null;
        return nearby is null && friends is null && members is null
            ? null : new SocialPresenceDeltaDto(baseSequence, nearby, friends, members);
    }

    // 先跳过共同前后缀。单人进出无需建索引，浏览器也不必按已加宗门前缀的道号重新排序。
    private static IReadOnlyList<SocialListPatchDto<T>>? Diff<T>(IReadOnlyList<T> before,
        IReadOnlyList<T> after) where T : class, IEquatable<T>
    {
        if (ReferenceEquals(before, after)) return null;
        var start = 0;
        var oldEnd = before.Count;
        var newEnd = after.Count;
        while (start < oldEnd && start < newEnd && before[start].Equals(after[start])) start++;
        if (start == oldEnd && start == newEnd) return null;
        while (oldEnd > start && newEnd > start && before[oldEnd - 1].Equals(after[newEnd - 1]))
        {
            oldEnd--;
            newEnd--;
        }
        if (oldEnd - start <= 1 || newEnd - start <= 1)
            return [new(start, oldEnd - start, Slice(after, start, newEnd))];

        // 同批有多处变动时，以保序且内容相同的旧行分隔区间，避免首尾各改一人就重发整城名单。
        var previousIndices = new Dictionary<T, int>(oldEnd - start);
        for (var i = start; i < oldEnd; i++) previousIndices.Add(before[i], i);
        var oldStart = start;
        var newStart = start;
        var patches = new List<SocialListPatchDto<T>>();
        for (var i = start; i < newEnd; i++)
        {
            if (!previousIndices.TryGetValue(after[i], out var oldIndex) || oldIndex < oldStart) continue;
            if (oldIndex != oldStart || i != newStart)
                patches.Add(new(oldStart, oldIndex - oldStart, Slice(after, newStart, i)));
            oldStart = oldIndex + 1;
            newStart = i + 1;
        }
        if (oldStart != oldEnd || newStart != newEnd)
            patches.Add(new(oldStart, oldEnd - oldStart, Slice(after, newStart, newEnd)));
        return patches;
    }

    private static IReadOnlyList<T> Slice<T>(IReadOnlyList<T> rows, int start, int end)
    {
        if (start == end) return [];
        if (start == 0 && end == rows.Count) return rows;
        var result = new T[end - start];
        for (var i = start; i < end; i++) result[i - start] = rows[i];
        return result;
    }
}

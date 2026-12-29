using System.Text.Json;
using Protocol;

namespace Server.Clean.Social;

/// <summary>只处理纯存在感投影；关系、邀请、席位和牌局变化仍发送完整视图。</summary>
internal sealed class SocialPresenceDeltaMapper
{
    // 生命周期仅限一次 PresenceRefresh。每份新列表最多保留一个旧列表引用，
    // 刚登录的收件人各有独立基线时不会积累「人数 × 全城列表」的缓存。
    private readonly Dictionary<IReadOnlyList<NearbyPlayerDto>, NearbySlot> _nearby = new(ReferenceEqualityComparer.Instance);

    private sealed class NearbySlot
    {
        private IReadOnlyList<NearbyPlayerDto>? _previous;
        private IReadOnlyList<SocialListPatchDto<NearbyPlayerDto>>? _patches;
        private Lazy<RawJsonPayload>? _encoded;

        internal (IReadOnlyList<SocialListPatchDto<NearbyPlayerDto>>? Patches, Lazy<RawJsonPayload>? Encoded) Read(
            IReadOnlyList<NearbyPlayerDto> before, IReadOnlyList<NearbyPlayerDto> after)
        {
            lock (this)
            {
                if (ReferenceEquals(_previous, before))
                {
                    // 有第二个同基线收件人且真正编码时才生成共享字节。
                    if (_patches is not null) _encoded ??= PrepareEncoding(_patches);
                    return (_patches, _encoded);
                }
            }

            // 同一时刻的首批投递允许各自计算，避免异基线收件人互相阻塞。
            var patches = Diff(before, after);
            lock (this)
            {
                if (!ReferenceEquals(_previous, before))
                {
                    _patches = patches;
                    _previous = before;
                    _encoded = null;
                }
            }
            return (patches, null);
        }
    }

    internal readonly record struct Projection(SocialPresenceDeltaDto Delta, Lazy<RawJsonPayload>? SharedNearby)
    {
        // 只复用公开的附近区间，个人序号、好友、队伍和最终发送帧始终由当前会话单独编码。
        internal byte[] Encode(Guid requestId, long sequence) => SharedNearby is null
            ? WireEnvelopeCodec.EncodeJson(WireMessageType.SocialPresenceDelta, requestId, sequence, Delta)
            : WireEnvelopeCodec.EncodeJson(WireMessageType.SocialPresenceDelta, requestId, sequence, new
            {
                Delta.BaseSequence, NearbyPlayers = SharedNearby.Value, Delta.Friends, Delta.PartyMembers
            });
    }

    internal Projection? Build(long baseSequence, SocialStateDto previous, SocialStateDto current)
    {
        IReadOnlyList<SocialListPatchDto<NearbyPlayerDto>>? nearby = null;
        Lazy<RawJsonPayload>? encoded = null;
        if (!ReferenceEquals(previous.NearbyPlayers, current.NearbyPlayers))
        {
            NearbySlot slot;
            lock (_nearby)
            {
                if (!_nearby.TryGetValue(current.NearbyPlayers, out slot!))
                    _nearby.Add(current.NearbyPlayers, slot = new());
            }
            (nearby, encoded) = slot.Read(previous.NearbyPlayers, current.NearbyPlayers);
        }
        var friends = Diff(previous.Friends, current.Friends);
        var members = current.Party is { } party ? Diff(previous.Party!.Members, party.Members) : null;
        return nearby is null && friends is null && members is null
            ? null : new(new(baseSequence, nearby, friends, members), encoded);
    }

    // 闭包只捕获不可变区间，延迟编码时不读会被其他基线覆盖的槽。
    private static Lazy<RawJsonPayload> PrepareEncoding(IReadOnlyList<SocialListPatchDto<NearbyPlayerDto>> repeated)
        => new(() => new(JsonSerializer.SerializeToUtf8Bytes(repeated, ProtocolJson.Options)));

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

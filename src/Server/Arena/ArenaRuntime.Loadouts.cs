using Protocol;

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

    private ArenaDay Validate(bool realm, string date, string preset)
    {
        var day = ArenaDay.Upcoming(clock.GetUtcNow(), realm);
        if (day.Date != date) throw new ArenaError("赛事日期已更新，请刷新");
        if (preset is null || preset.Length > 36 || preset.Length > 0 && !Guid.TryParse(preset, out _))
            throw new ArenaError("请选择有效配装");
        return day;
    }

    public async Task RegisterAsync(Guid id, ArenaRegistrationDto entry, CancellationToken ct)
    {
        RequireReady();
        await writes.WaitAsync(ct);
        try
        {
            var day = Validate(entry.Realm, entry.Date, entry.PresetId);
            if (clock.GetUtcNow().ToUnixTimeMilliseconds() >= day.Cutoff && !closed.ContainsKey(day.Date))
                throw new ArenaError("正在分组，请稍后再试");
            var old = signups.GetValueOrDefault((id, entry.Realm));
            var skip = old?.Entry.Auto == entry.Auto ? old.SkipDate : null;
            await SaveSignupAsync(new(id, entry, skip, old?.Uploads), ct);
        }
        finally { writes.Release(); }
    }

    public async Task SaveBackupAsync(Guid id, ArenaBackupDto entry, CancellationToken ct)
    {
        RequireReady();
        Validate(entry.Realm, entry.Date, entry.PresetId);
        var mirror = await battles.CaptureAsync(id, entry.PresetId, ct);
        await writes.WaitAsync(ct);
        try
        {
            var day = Validate(entry.Realm, entry.Date, entry.PresetId);
            var season = Active(day, id);
            var now = clock.GetUtcNow().ToUnixTimeMilliseconds();
            if (season is null || !season.CanChange(id.ToString(), now)) throw new ArenaError("当前没有可更新的比赛");
            if (entry.Realm && mirror.Fighter.Realm != season.Group) throw new ArenaError("境界不符，已保留原备份");
            var item = signups[(id, entry.Realm)];
            // 按实际封场进度压缩版本。重启追赶时，下一轮的计划时间可能早于调度唤醒时间。
            var uploads = new List<ArenaUpload>();
            if (item.Uploads is { Length: > 0 } saved && season.AdvanceAt <= now)
            {
                var sealedAt = season.Fixtures.Where(f => f.Sealed && f.Includes(id.ToString()))
                    .Select(f => f.Pair.StartMs).DefaultIfEmpty(day.Cutoff).Max();
                // 所有赛程按整分钟开场，同一分钟内只需最后一份。已封场前的版本在 Mirrors 中。
                uploads.AddRange(saved.Where(u => u.SavedAtMs >= sealedAt && u.SavedAtMs / 60000 < now / 60000));
            }
            uploads.Add(new(now, mirror));
            await SaveSignupAsync(item with { Uploads = [.. uploads] }, ct);
        }
        finally { writes.Release(); }
    }

    private async Task<ArenaSeason> SealAsync(ArenaSeason season, ArenaFixture[] scheduled, CancellationToken ct)
    {
        await writes.WaitAsync(ct);
        try
        {
            var mirrors = new Dictionary<string,ArenaMirror>(season.Mirrors);
            var now = clock.GetUtcNow().ToUnixTimeMilliseconds();
            for (var i = 0; i < scheduled.Length; i++)
            {
                var f = scheduled[i];
                if (f.Sealed || f.Scores.Length > 0 || f.Pair.StartMs > now) continue;
                foreach (var key in new[] { f.Pair.A, f.Pair.B })
                {
                    var item = signups[(Guid.Parse(key), season.Day.Realm)];
                    if (item.Uploads?.LastOrDefault(u => u.SavedAtMs >= season.Day.Cutoff && u.SavedAtMs < f.Pair.StartMs) is { } upload)
                        mirrors[key] = upload.Mirror;
                }
                scheduled[i] = f with { Sealed = true };
            }
            var result = season with { Mirrors = mirrors, Fixtures = scheduled };
            await SaveSeasonAsync(result, ct);
            return result;
        }
        finally { writes.Release(); }
    }

    public Task<ArenaMirror> PreviewAsync(Guid id, bool realm, string preset, CancellationToken ct)
    {
        RequireReady();
        return battles.CaptureAsync(id, preset, ct);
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
            return new(Parse<ArenaProfileDto>(json), fixture.Warning(key));
        }
        if (!realm.HasValue || presetId?.Length > 36) throw new ArenaError("请选择赛事与配装");
        if (presetId is not null) return new((await PreviewAsync(id, realm.Value, presetId, ct)).Profile!, "");
        var day = ArenaDay.Upcoming(now, realm.Value);
        var item = signups.GetValueOrDefault((id, realm.Value));
        var upload = item?.Uploads?.LastOrDefault(u => u.SavedAtMs >= day.Cutoff);
        var mirror = upload?.Mirror ?? Active(day, id)?.Mirrors[key];
        return new(mirror?.Profile ?? throw new ArenaError("暂无参赛备份"), "");
    }
}

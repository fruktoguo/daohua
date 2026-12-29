using System.Globalization;
using System.Text;
using System.Text.Json;
using Domain.Common;
using Domain.GameData;
using Domain.Persistence;
using Domain.Player;

// 离线工具只收标准输入，不访问数据库。临时文件只含类型化 COPY 字段，账号、道号不拼入 SQL。
if (args.Length != 1) throw new ArgumentException("需要一个专用临时目录。");
CultureInfo.CurrentCulture = CultureInfo.InvariantCulture;
Console.InputEncoding = Console.OutputEncoding = new UTF8Encoding(false);
var catalog = GameDataCatalog.LoadEmbedded();
using var players = File.CreateText(Path.Combine(args[0], "players.tsv"));
using var sections = File.CreateText(Path.Combine(args[0], "sections.tsv"));
var count = 0;
var blocked = 0;
double normal = 0, bound = 0, refund = 0, refundBound = 0;
while (Console.ReadLine() is { } line)
{
    if (line.Length == 0) continue;
    var input = JsonSerializer.Deserialize<AuditRow>(line, PersistenceJson.Options)
        ?? throw new InvalidDataException("预演输入为空。");
    count++;
    var row = input.Row;
    if (row.Id == Guid.Empty || row.AccountId == Guid.Empty || input.Stamp.Length != 64 || !input.Stamp.All(Uri.IsHexDigit))
        throw new InvalidDataException("清档身份或核对摘要无效。");
    if (row.Blocker is { Length: > 0 })
    {
        blocked++;
        Console.Error.WriteLine($"第 {count} 个角色不能重置，{row.Blocker}。");
        continue;
    }
    if (new[] { row.Normal, row.Bound, row.Refund, row.RefundBound, row.Normal + row.Refund, row.Bound + row.RefundBound }
        .Any(value => !double.IsFinite(value) || value < 0))
        throw new InvalidDataException("功德余额或返还值无效。");

    var player = PlayerAggregate.Create(new PlayerId(row.Id), new AccountId(row.AccountId),
        row.DisplayName, row.AuditAt, catalog.Fingerprint);
    if (row.Settings is { } saved)
    {
        if (saved.PlayerId != row.Id || saved.SectionKind != PlayerSectionKinds.Settings ||
            saved.StateVersion > row.PreviousVersion || saved.StateVersion < 1)
            throw new InvalidDataException("设置分段与提交头不一致。");
        var settings = SectionCodec.Decode<Appearance>(saved);
        if (settings.UnlockedAvatars is null || !settings.UnlockedAvatars.Contains(settings.Avatar, StringComparer.Ordinal))
            throw new InvalidDataException("已解锁形象与装配形象不一致。");
        foreach (var id in settings.UnlockedAvatars) player.UnlockAvatar(id);
        player.SetAvatar(settings.Avatar);
        if (player.Settings.Avatar != settings.Avatar || !player.Settings.UnlockedAvatars.SetEquals(settings.UnlockedAvatars))
            throw new InvalidDataException("现行配表无法完整保留原有形象。");
    }
    else if (row.PreviousVersion != 0)
        throw new InvalidDataException("已有存档缺少设置分段。");
    player.SetMonthlyCardExpiresAt(row.MonthlyCardExpiresAt);
    player.SetPresence(PresenceState.Offline, row.AuditAt);
    var state = player.ExportState() with { StateVersion = checked(row.PreviousVersion + 1) };
    var encoded = SectionCodec.EncodeAggregateFull(state, row.AuditAt);
    var stored = encoded.ToDictionary(x => x.SectionKind, x => new StoredSection(x.PlayerId, x.SectionKind,
        x.StateVersion, x.SchemaVersion, x.Codec, x.Payload.ToArray(), x.RawBytes, x.Checksum, x.UpdatedAt));
    var head = new PlayerStateHead(row.Id, state.StateVersion, SectionCodec.CurrentSchemaVersion, state.LastSimulatedAt,
        catalog.Fingerprint, SectionCodec.ComputeHeadChecksum(stored.Values), row.AuditAt);
    // 用正式读者验证每一份新存档，再允许外层将它加入事务。
    var decoded = SectionCodec.DecodeAggregate(new PlayerStateBundle(
        new PlayerIdentity(row.Id, row.AccountId, row.DisplayName, row.CreatedAt), head, stored, []));
    if (decoded.Settings.Avatar != player.Settings.Avatar || !player.Settings.UnlockedAvatars.SetEquals(decoded.Settings.UnlockedAvatars!)
        || decoded.Settings.MonthlyCardExpiresAtUnixSeconds != player.Settings.MonthlyCardExpiresAtUnixSeconds)
        throw new InvalidDataException("新存档形象或月卡回读不一致。");
    var avatar = Convert.ToHexString(Encoding.UTF8.GetBytes(decoded.Settings.Avatar));
    var node = Convert.ToHexString(Encoding.UTF8.GetBytes(decoded.World.NodeId));
    players.WriteLine($"{row.Id}\t{row.AccountId}\t{input.Stamp}\t{head.StateVersion}\t{head.SchemaVersion}\t{head.LastSimulatedAt:O}\t{catalog.Fingerprint}\t{head.Checksum}\t{decoded.Progression.RealmLevel}\t{avatar}\t{node}");
    foreach (var s in stored.Values)
        sections.WriteLine($"{s.PlayerId}\t{s.SectionKind}\t{s.Codec}\t{Convert.ToHexString(s.Payload)}\t{s.RawBytes}\t{s.Checksum}");
    normal += row.Normal;
    bound += row.Bound;
    refund += row.Refund;
    refundBound += row.RefundBound;
    Console.WriteLine($"{count}. 角色尾号 {row.Id.ToString("N")[^6..]}  功德 {row.Normal}+{row.Refund}，绑定 {row.Bound}+{row.RefundBound}，形象共 {player.Settings.UnlockedAvatars.Count} 款");
}
Console.WriteLine($"核对 {count} 名角色，阻断 {blocked} 名。可处理角色持有功德 {normal}、绑定 {bound}，本次应退 {refund}、绑定 {refundBound}。");
return blocked == 0 ? 0 : 2;

internal sealed record Appearance(string Avatar, string[] UnlockedAvatars);
internal sealed record AuditRow(string Stamp, Candidate Row);
internal sealed record Candidate(Guid Id, Guid AccountId, string DisplayName, DateTimeOffset CreatedAt,
    DateTimeOffset AuditAt, long PreviousVersion, StoredSection? Settings, DateTimeOffset? MonthlyCardExpiresAt,
    double Normal, double Bound, double Refund, double RefundBound, string? Blocker);

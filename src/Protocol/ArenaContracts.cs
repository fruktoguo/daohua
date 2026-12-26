namespace Protocol;

// 仅下发公开形象与已经发生的战斗表现。不得将领域镜像、预设或未触发的技能槽挂到这些载荷上。
public sealed record ArenaFighterDto(string Id, string Name, string Avatar, string Realm, double Score, double Hp, double Mp,
    double? YuanshenHp = null, double? YuanshenMp = null);
public sealed record ArenaBuffDto(string Id, string Name, double Stacks, double Until);
public sealed record ArenaEventDto(double Time, bool FromA, bool ToA, double Damage, double Healing, bool Hit, bool Critical,
    string? AbilityId, double Hp, double Mp, double Shield, double SourceMp, double SourceShield, double Duration,
    bool Sync, ArenaBuffDto[]? Buffs, double? EffectiveDamageAfter, double? CastEnd, string? CastingId)
{
    // 公开事件明细。未记录的数值与实际为零的结算不同，不由接收方补算。
    // 阵营内 0 为本体，元神参战时为 1，召唤物另占下标，回放不得把它们的资源变化写到本体。
    public int AttackerUnitIndex { get; init; }
    public int TargetUnitIndex { get; init; }
    public string? Kind { get; init; }
    public string? DamageKind { get; init; }
    public string? AbilityNameOverride { get; init; }
    public bool Break { get; init; }
    public bool Parried { get; init; }
    public double? ManaDrained { get; init; }
    public double? ManaRestored { get; init; }
    public double? JindanManaAfter { get; init; }
    public double? FabaoManaAfter { get; init; }
    public double? HpCost { get; init; }
    public double? HpLost { get; init; }
    public double? ShieldAbsorbed { get; init; }
}
public sealed record ArenaGameDto(long StartMs, double Seconds, ArenaEventDto[] Events, string Winner);
public sealed record ArenaReplayDto(ArenaFighterDto A, ArenaFighterDto B, ArenaGameDto[] Games,
    long NowMs, bool Finished, string Round, int BestOf);
public sealed record ArenaMatchDto(string Key, string Round, long StartMs, int BestOf, string A, string B,
    int WinsA, int WinsB, string Winner, bool Live);
public sealed record ArenaCupDto(string Key, string Date, string Group, bool Realm, bool Finished, ArenaFighterDto[] Players,
    ArenaMatchDto[] Matches, Dictionary<string,int> Places);
public sealed record ArenaEntryDto(bool Realm, string Date, long CutoffMs, int Count, bool Enrolled, bool Auto,
    string PresetId, string Error, ArenaFighterDto? Preview, bool CanChange, long SavedAtMs);
public sealed record ArenaProfileViewDto(ArenaProfileDto Profile, string Warning);
public sealed record ArenaHomeDto(long NowMs, ArenaEntryDto[] Entries, ArenaCupDto[] Cups, Dictionary<string,string[]> Titles);
public sealed record ArenaRegistrationDto(bool Realm, string Date, bool Auto, string PresetId);
public sealed record ArenaBackupDto(bool Realm, string Date, string PresetId);
public sealed record ArenaSimulationDto(Guid TargetId, string PresetId);

using DaoHua.Ecs;
using Domain.Combat;
using Domain.Common;
using Domain.Economy;
using Domain.GameData;
using Domain.Market;
using Domain.Persistence;
using Domain.Player;
using Protocol;
using Server.Clean;
using Server.Clean.Social;

namespace Server;

internal sealed record ArenaMirror(ArenaFighterDto Fighter, DuelCombatant Unit, ArenaProfileDto? Profile = null,
    DuelCombatant? Yuanshen = null);
internal sealed class ArenaError(string message) : Exception(message);

/// <summary>名片查阅授权不是模拟授权；不装载离线角色，不将镜像交给网络层。</summary>
internal sealed class ArenaBattles(IPlayerRuntime runtime, IPlayerStateRepository sections,
    IAssetBalanceRepository balances, GameDataCatalog catalog, EcsGameRuntime ecs)
{
    private async Task<PlayerAggregateState> ReadStoredAsync(Guid id, CancellationToken ct)
    {
        var bundle = await sections.LoadAsync(id, ct) ?? throw new ArenaError("修士不存在");
        return bundle.Head.StateVersion > 0 || bundle.Sections.Count > 0
            ? SectionCodec.DecodeAggregate(bundle)
            : PlayerAggregate.Create(new PlayerId(id), new AccountId(bundle.Identity.AccountId), bundle.Identity.DisplayName,
                bundle.Identity.CreatedAt, catalog.Fingerprint).ExportState();
    }

    private async Task<PlayerAggregateState> ReadAsync(Guid id, CancellationToken ct)
    {
        if (runtime.TryGetLoaded(id) is { } current) return current.State;
        var state = await ReadStoredAsync(id, ct);
        return runtime.TryGetLoaded(id)?.State ?? state;
    }

    public async Task<bool> AllowedAsync(Guid id, CancellationToken ct) => (await ReadAsync(id, ct)).Settings.PublicLoadoutVisible;

    public PlayerRuntimeSnapshot? Snapshot(Guid id) => runtime.TryGetLoaded(id);

    public async Task<(ArenaMirror Mirror, string Notice)> EnrollAsync(Guid id, string preset, PlayerRuntimeSnapshot? snapshot, CancellationToken ct)
    {
        var state = snapshot?.State ?? await ReadStoredAsync(id, ct);
        var assets = snapshot?.Assets ?? await balances.LoadBalancesAsync(id, ct);
        if (preset.Length > 0)
        {
            try { return (Freeze(state, preset, assets, catalog), ""); }
            catch (Exception ex) when (ex is ArenaError or DomainException)
            {
                // 仅自动参赛回到同一时刻的当前配装；手动保存和模拟仍整份校验。
                var fallback = FreezeCurrent(state, assets, catalog);
                return (fallback.Mirror, "预设失效，已用当前配装参赛" + (fallback.Notice.Length == 0 ? "" : "；" + fallback.Notice));
            }
        }
        return FreezeCurrent(state, assets, catalog);
    }

    private static (ArenaMirror Mirror, string Notice) FreezeCurrent(PlayerAggregateState state,
        IReadOnlyList<AssetBalanceRecord> assets, GameDataCatalog data)
    {
        var skipped = new List<string>();
        var mirror = Freeze(state, "", assets, data, skipped);
        return (mirror, skipped.Count == 0 ? "" : "已跳过失效项：" + string.Join('、', skipped));
    }

    public async Task<ArenaMirror> CaptureAsync(Guid id, string preset, CancellationToken ct, bool requirePublic = false)
    {
        var loaded = runtime.TryGetLoaded(id);
        var state = loaded?.State ?? await ReadAsync(id, ct);
        var assets = loaded?.Assets ?? await balances.LoadBalancesAsync(id, ct);
        // 离线读库期间上线时，以同一份在线快照替换配装和资产。
        if (loaded is null && runtime.TryGetLoaded(id) is { } online) (state, assets) = (online.State, online.Assets);
        if (requirePublic && !state.Settings.PublicLoadoutVisible) throw new ArenaError("对方已隐藏配装，无法模拟切磋");
        return Freeze(state, preset, assets, catalog);
    }

    internal static ArenaMirror Freeze(PlayerAggregateState state, string preset, IReadOnlyList<AssetBalanceRecord> assets,
        GameDataCatalog data) => Freeze(state, preset, assets, data, null);

    private static ArenaMirror Freeze(PlayerAggregateState state, string preset, IReadOnlyList<AssetBalanceRecord> assets,
        GameDataCatalog data, List<string>? skipped)
    {
        var current = PlayerAggregate.Restore(state);
        PlayerLoadoutPresetConfig config;
        if (preset == "")
        {
            config = PlayerLoadoutPresets.Capture(current, data);
            if (config.Equipment.Count != state.Loadout.Equipment.Count)
            {
                if (skipped is null) throw new ArenaError("配装失效：装备不存在");
                skipped.Add("不可用装备");
            }
        }
        else
        {
            if (!Guid.TryParse(preset, out var presetId)) throw new ArenaError("请选择有效配装");
            config = PlayerLoadoutPresets.Find(current.Loadout, presetId)!;
        }
        var player = ArenaGrowth.From(state).CreateMirror(state);
        config = config with { JindanPathId = config.JindanPathId ?? state.Progression.JindanActivePathId,
            AutoUseSlots = config.AutoUseSlots.Where(s => s.ActionType == AutoUseBar.Combat).ToArray() };
        var wallet = assets.ToDictionary(x => new AssetKey(new ItemId(x.AssetId), x.Variant), x => x.Quantity);
        var resolved = PlayerLoadoutPresets.Resolve(player, config, data, k => wallet.GetValueOrDefault(k));
        if (resolved.Skipped.Count > 0)
        {
            var names = PlayerLoadoutPresets.ResolveSkippedDisplayNames(resolved.Skipped, data);
            if (skipped is null) throw new ArenaError("配装失效：" + string.Join('、', names));
            skipped.AddRange(names);
        }
        PlayerLoadoutPresets.Apply(player, resolved, data);
        var frozen = player.ExportState();
        var score = ValuationMath.ComputeDaohang(frozen.Progression.RealmLevel, frozen.Progression, frozen.Loadout, data).Total;
        var group = MarketBailoutRules.MajorRealmNameOf(MarketBailoutRules.MajorRealmIndexOf((int)frozen.Progression.RealmLevel));
        var unit = player.BuildDuelMirror(data) with { StagedItems = [], ExternalBuffs = null, SnapshotAtUnixSeconds = 0 };
        DuelCombatant? yuanshen = null;
        if (frozen.Progression.RealmLevel >= YuanshenRules.HuashenLevel)
        {
            // 元神只带自己的战术，功法资格、参悟等级和场地仍按本届镜像，不读异地行动进度。
            var projection = YuanshenRules.Project(frozen);
            var abilities = projection.Loadout.AbilitySlots.Select(slot =>
            {
                if (slot.AbilityId is not { } id) return slot;
                var ability = new AbilityId(id);
                if (!player.Loadout.LearnedAbilities.Contains(ability)) throw new ArenaError("尚未习得元神功法");
                return slot with { Level = AbilityExpCurve.LevelFor(player.Loadout.AbilityExperiences.GetValueOrDefault(ability)) };
            }).ToArray();
            yuanshen = PlayerAggregate.Restore(projection with
            {
                Actions = [], World = frozen.World with { IsYuanshen = true, Yuanshen = null },
                Loadout = projection.Loadout with { AbilitySlots = abilities }
            }).BuildDuelMirror(data) with
            {
                DisplayName = unit.DisplayName + "·元神", StagedItems = [], ExternalBuffs = null,
                ConsumableSlots = [], ConsumableTriggers = null, SnapshotAtUnixSeconds = 0
            };
        }
        var fighter = new ArenaFighterDto(state.PlayerId.Value.ToString("D"), unit.DisplayName, unit.Avatar, group, score,
            unit.Stats.MaxHitpoints, unit.Stats.MaxManapoints, yuanshen?.Stats.MaxHitpoints, yuanshen?.Stats.MaxManapoints);
        return new(fighter, unit, ArenaProfileMapper.Create(frozen, unit, fighter, data), yuanshen);
    }

    public async Task<ArenaReplayDto> SimulateAsync(Guid self, ArenaSimulationDto input, CancellationToken ct)
    {
        if (self == input.TargetId || input.TargetId == Guid.Empty) throw new ArenaError("请选择其他修士");
        var a = await CaptureAsync(self, input.PresetId, ct);
        var b = await CaptureAsync(input.TargetId, "", ct, requirePublic: true);
        var replay = Fight(a, b, "模拟切磋", 1, 0, Random.Shared.NextInt64());
        if (!await AllowedAsync(input.TargetId, ct)) throw new ArenaError("对方已隐藏配装，无法模拟切磋");
        return replay with { NowMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() };
    }

    public ArenaReplayDto Fight(ArenaMirror a, ArenaMirror b, string round, int bestOf, long startMs, long seed)
    {
        List<ArenaGameDto> games = [];
        int left = 0, right = 0;
        while (Math.Max(left, right) <= bestOf / 2)
        {
            var script = ecs.ResolveArena(a.Unit, b.Unit, seed + games.Count, a.Yuanshen, b.Yuanshen);
            var won = script.Outcome == CombatOutcome.PlayerWon;
            if (won) left++; else right++;
            var seconds = RealSeconds(script.DurationSeconds);
            var events = script.Events.Select(PublicEvent).ToArray();
            games.Add(new(startMs, seconds, events, won ? a.Fighter.Id : b.Fighter.Id));
            startMs += (long)Math.Ceiling(seconds * 1000);
        }
        return new(a.Fighter, b.Fighter, [.. games], startMs, true, round, bestOf);
    }

    internal static ArenaEventDto PublicEvent(DuelScriptEvent e) => new(
        RealSeconds(e.AtSeconds), e.AttackerIsInitiator, e.TargetIsInitiator,
        e.Damage, e.Healing, e.Hit, e.Critical, e.AbilityId, e.TargetHitpointsAfter, e.TargetManapointsAfter,
        e.TargetShieldAfter, e.AttackerManapointsAfter, e.AttackerShieldAfter,
        RealSeconds(e.AtSeconds + (e.ActionDurationSeconds ?? 0)) - RealSeconds(e.AtSeconds), e.IsResourceSync,
        e.TargetBuffsAfter?.Select(x => new ArenaBuffDto(x.BuffId, x.Name, x.Stacks, RealSeconds(Math.Min(360, x.ExpiresAtSeconds)))).ToArray(),
        e.EffectiveDamageAfter, e.CastEndSeconds is { } end ? RealSeconds(end) : null, e.CastingId)
    {
        AttackerUnitIndex = e.AttackerUnitIndex, TargetUnitIndex = e.TargetUnitIndex,
        Kind = e.ArenaKind,
        DamageKind = e.DamageKind switch
        {
            CombatDamageKind.Physical => "physical",
            CombatDamageKind.Spell => "spell",
            CombatDamageKind.True => "true",
            null => null,
            _ => throw new InvalidDataException("未知竞技场伤害类型")
        },
        // 物品的内部激活标记不是变招名。
        AbilityNameOverride = e.ArenaKind == "skill" ? e.AbilityNameOverride : null,
        Break = e.Break, Parried = e.Parried,
        ManaDrained = e.ManaDrained, ManaRestored = e.ManaRestored,
        JindanManaAfter = e.JindanManaAfter, FabaoManaAfter = e.FabaoManaAfter,
        HpCost = e.HpCost, HpLost = e.HpLost, ShieldAbsorbed = e.ShieldAbsorbed
    };

    // 末段战斗秒 = 180 + 2t + t²/60，逆变换使回放与直播共用现实时间轴。
    internal static double RealSeconds(double s) => s <= 60 ? s : s <= 180 ? 60 + (s - 60) / 2 : 60 + Math.Sqrt(3600 + 60 * (s - 180));

    internal static ArenaReplayDto Visible(ArenaReplayDto replay, long now, int seen = 0)
    {
        if (now >= replay.NowMs && seen == 0) return replay with { NowMs = now };
        // 游标只允许跳过已公开的前缀，不参与时间和胜负判断。
        var games = replay.Games.TakeWhile(g => g.StartMs <= now).Select(g =>
        {
            var elapsed = (now - g.StartMs) / 1000d;
            var skip = Math.Clamp(seen, 0, g.Events.Length);
            seen -= skip;
            var events = g.Events.Skip(skip);
            return elapsed >= g.Seconds ? g with { Events = events.ToArray() } : g with
            {
                Seconds = elapsed, Winner = "", Events = events.TakeWhile(e => e.Time <= elapsed).ToArray()
            };
        }).ToArray();
        return replay with { Games = games, NowMs = now, Finished = now >= replay.NowMs };
    }
}

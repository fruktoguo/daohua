using System.Runtime.CompilerServices;
using Domain.Player;
using Domain.GameData;
using Domain.Combat;
using Domain.World;
using Domain.Simulation;
using Protocol;
namespace Server.Clean;

/// <summary>
/// 协议快照映射器：将内部领域运行时状态投影为公开稳定的 Protocol DTO。
/// 严禁把 ECS Entity、Fiber、数据库模型或未授权内部异常直接暴露给网络客户端。
/// </summary>
public static class ProtocolSnapshotMapper
{
    /// <summary>增量编码的分段遍历顺序：与全量快照排序后的 wire 顺序一致（按存储段名排序），保证 changed 序列语义不变。</summary>
    private static readonly PlayerSectionKind[] s_deltaSectionOrder =
    [
        PlayerSectionKind.ActionQueue, // action_queue
        PlayerSectionKind.Buffs,       // buffs
        PlayerSectionKind.Combat,      // combat
        PlayerSectionKind.Duel,        // duel
        PlayerSectionKind.Loadout,     // loadout
        PlayerSectionKind.Progression, // progression
        PlayerSectionKind.Settings,    // settings
        PlayerSectionKind.World        // world
    ];

    // combat 属性面板的跨段输入（境界/地图/装备/技法/功法/Buff/设置节点建筑开关）已由
    // PlayerRuntimeSnapshot.WireAttributesChanged 在锁内按解析缓存实例引用精确判定，
    // 不再按输入分段并集放大候选，见 IsDeltaCandidate。
    /// <summary>
    /// 对单个分段载荷执行规范化 JSON 序列化并生成 PlayerSectionDto。
    /// 规范化字节一次编码后既作服务端增量 diff 的 checksum，也经 <see cref="RawJsonPayload"/> 直接透传写出，
    /// 省去 JsonDocument.Parse 与 RootElement.Clone 往返。
    /// </summary>
    public static PlayerSectionDto EncodeSection(Guid playerId, string kind, long stateVersion, object value, DateTimeOffset updatedAt)
    {
        var encoded = SectionCodec.Encode(playerId, kind, Math.Max(1, stateVersion), value, updatedAt, compress: false);
        return new PlayerSectionDto(
            kind,
            encoded.StateVersion,
            encoded.SchemaVersion,
            new RawJsonPayload(encoded.Payload),
            encoded.Checksum,
            encoded.UpdatedAt)
        {
            MinReaderSchemaVersion = Domain.Persistence.SectionCodec.MinReadableSchemaVersion
        };
    }

    /// <summary>
    /// 将玩家运行时快照（PlayerRuntimeSnapshot）转换为公开的全量快照 DTO。
    /// 自动结合激活的 GameDataCatalog 透传地图与节点动态生态。
    /// </summary>
    public static PlayerSnapshotDto ToSnapshot(PlayerRuntimeSnapshot runtime, string gameDataFingerprint, GameDataCatalog gameData, UnitInspectDto? inspectedUnit = null, Action? onAttributesProjected = null)
    {
        var state = runtime.State;
        var sections = new List<PlayerSectionDto>(8);
        foreach (var (kind, value) in EnumerateSections(state, gameData, inspectedUnit, onAttributesProjected))
        {
            // WebSocket v1 的浏览器载荷为内嵌规范化 JSON；Brotli 只用于 PostgreSQL/compute 链路的
            // 字节通道，避免客户端依赖不一致的 Brotli WASM/浏览器实现。
            sections.Add(EncodeSection(runtime.PlayerId, kind, runtime.StateVersion, value, runtime.LastSimulatedAt));
        }

        sections.Sort(static (a, b) => string.CompareOrdinal(a.Section, b.Section));
        var sb = new StringBuilder(sections.Count * 96);
        for (var i = 0; i < sections.Count; i++)
        {
            if (i > 0) sb.Append('|');
            var s = sections[i];
            sb.Append(s.Section).Append(':').Append(s.SectionVersion).Append(':').Append(s.Checksum);
        }
        var checksum = Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(sb.ToString())));

        var head = new PlayerHeadDto(
            runtime.PlayerId.ToString("D"),
            runtime.StateVersion,
            Domain.Persistence.PlayerStateHead.CurrentSchemaVersion,
            runtime.LastSimulatedAt,
            gameDataFingerprint,
            checksum,
            DateTimeOffset.UtcNow)
        {
            MinReaderSchemaVersion = Domain.Persistence.SectionCodec.MinReadableSchemaVersion
        };

        return new PlayerSnapshotDto(
            runtime.PlayerId.ToString("D"),
            runtime.DisplayName,
            runtime.LastSimulatedAt,
            runtime.StateVersion,
            head,
            sections,
            MapAssets(runtime),
            ToFabaoDto(state, state.Combat.MaxManapoints, gameData));
    }

    /// <summary>实时快照保留角色双槽余额；竞技场及预演从金丹满、法宝空起步。</summary>
    public static FabaoDto ToFabaoDto(PlayerAggregateState state, double maxMana, GameDataCatalog gameData, bool independent = false)
    {
        var slot = state.Loadout;
        var capacity = FabaoRules.MaxJindanMana(state.Progression, maxMana);
        return new(slot.FabaoItemId, slot.JindanThreshold, slot.FabaoThreshold, slot.FabaoEnabled,
            independent ? capacity : state.Combat.JindanMana, capacity,
            independent ? 0 : state.Combat.FabaoMana,
            FabaoRules.MaxMana(slot.FabaoItemId, slot.FabaoEnhancementLevel, gameData), slot.FabaoEnhancementLevel);
    }

    /// <summary>运行时钱包余额投影为协议资产数组；全量快照与增量共用同一映射。</summary>
    private static AssetBalanceDto[] MapAssets(PlayerRuntimeSnapshot runtime)
    {
        if (runtime.Assets.Count == 0) return [];
        var assets = new AssetBalanceDto[runtime.Assets.Count];
        for (var i = 0; i < runtime.Assets.Count; i++)
        {
            var asset = runtime.Assets[i];
            assets[i] = new AssetBalanceDto(
                asset.AssetId,
                string.IsNullOrEmpty(asset.Variant) ? null : asset.Variant,
                asset.Quantity,
                asset.Version);
        }
        return assets;
    }

    /// <summary>
    /// 构造增量快照 DTO：touchedSections 为触发本次快照的操作在锁内新增的脏标记分段差集，
    /// 仅用于窄化 JSON/SHA256/Base64 编码范围；最终是否下发仍由 checksum 与基线裁决，
    /// 语义与全量编码后 DiffSections 完全一致。null 表示未知触及集，回退为全段编码。
    /// inspectedUnit 为会话级待交付观察目标：命中下标的敌怪/斗法镜像/盟友单位才投影属性面板；
    /// onAttributesProjected 在属性面板实际写入载荷时回调，供调用方解除一次性交付武装。
    /// </summary>
    public static PlayerSnapshotDeltaDto BuildDelta(
        PlayerRuntimeSnapshot runtime,
        string gameDataFingerprint,
        GameDataCatalog gameData,
        IReadOnlySet<PlayerSectionKind>? touchedSections,
        IReadOnlyDictionary<string, string>? previousSectionChecksums,
        IReadOnlyList<AssetBalanceDto>? previousAssets,
        out IReadOnlyDictionary<string, string> nextSectionChecksums,
        out IReadOnlyList<AssetBalanceDto> nextAssets,
        UnitInspectDto? inspectedUnit = null,
        Action? onAttributesProjected = null,
        FabaoDto? previousFabao = null,
        string? previousDisplayName = null)
    {
        var state = runtime.State;
        var next = new Dictionary<string, string>(8, StringComparer.Ordinal);
        List<PlayerSectionDto>? changed = null;
        foreach (var section in s_deltaSectionOrder)
        {
            var name = SectionCodec.ToStorageKind(section);
            string? previousChecksum = null;
            var hasBaseline = previousSectionChecksums is not null
                && previousSectionChecksums.TryGetValue(name, out previousChecksum);
            if (hasBaseline && !IsDeltaCandidate(section, state, touchedSections, runtime.WireAttributesChanged, inspectedUnit))
            {
                // 未触及分段沿用基线校验和：不编码、不下发（标脏不变量保证其内容未变）。
                next[name] = previousChecksum!;
                continue;
            }
            var dto = EncodeSection(runtime.PlayerId, name, runtime.StateVersion, SectionPayload(state, section, gameData, inspectedUnit, onAttributesProjected), runtime.LastSimulatedAt);
            next[name] = dto.Checksum;
            // checksum 最终裁决：无论是否被触及候选覆盖，编码后校验和变化必须纳入增量。
            if (!hasBaseline || !string.Equals(previousChecksum, dto.Checksum, StringComparison.Ordinal))
                (changed ??= []).Add(dto);
        }
        nextSectionChecksums = next;
        var changedAssets = MapDeltaAssets(runtime, previousAssets, out nextAssets);
        var fabao = ToFabaoDto(state, state.Combat.MaxManapoints, gameData);
        return new PlayerSnapshotDeltaDto(
            runtime.PlayerId.ToString("D"),
            runtime.StateVersion,
            runtime.LastSimulatedAt,
            changed ?? [],
            fabao == previousFabao ? null : fabao,
            changedAssets.Count == 0 ? null : changedAssets,
            runtime.DisplayName == previousDisplayName ? null : runtime.DisplayName);
    }

    /// <summary>
    /// 判断分段是否为本次增量编码候选：显式触及其本身、无法静态排除的时钟/跨段派生投影
    /// 也算候选。touchedSections 为 null 时全部候选（未知触及集等价旧全量编码路径）。
    /// </summary>
    private static bool IsDeltaCandidate(PlayerSectionKind section, PlayerAggregateState state,
        IReadOnlySet<PlayerSectionKind>? touchedSections, bool? wireAttributesChanged,
        UnitInspectDto? inspectedUnit)
    {
        if (touchedSections is null || touchedSections.Contains(section)) return true;
        return section switch
        {
            // action_queue 投影跨段派生（工具/境界/建筑影响 durationSeconds、遭遇敌我单位面板与 inspectedUnit 单次下发）：
            // 队列非空且任一关联分段或内视请求就绪时纳入候选，最终仍由 SHA-256 checksum 裁决是否实际下发。
            PlayerSectionKind.ActionQueue => state.Actions.Count > 0 && (
                inspectedUnit is not null
                || wireAttributesChanged != false
                || state.World.NodeBuildings is { Count: > 0 }
                || touchedSections.Contains(PlayerSectionKind.Loadout)
                || touchedSections.Contains(PlayerSectionKind.Progression)
                || touchedSections.Contains(PlayerSectionKind.World)
                || touchedSections.Contains(PlayerSectionKind.Settings)
                || touchedSections.Contains(PlayerSectionKind.Combat)),
            // 道龄 AgeSeconds 随每次模拟推进无标脏递增，每次推送都必须重新评估。
            PlayerSectionKind.Progression => true,
            // nodeBuildings 工期/材料进度按墙钟实时推算，存在在建条目时世界段内容每拍可变。
            PlayerSectionKind.World => state.World.NodeBuildings is { Count: > 0 } || state.Progression.RealmLevel >= YuanshenRules.YuanyingLevel,
            // combat 属性面板跨段派生：锁内解析实例引用变化即面板输入有变（null=未知按已变），
            // 战内定格特质、Buff 及退场随队列变动，不在常规属性缓存内；冷却也随模拟时钟倒计时。
            PlayerSectionKind.Combat => wireAttributesChanged != false || touchedSections.Contains(PlayerSectionKind.ActionQueue)
                || HasCombatConsumableCooldownSlot(state),
            _ => false
        };
    }

    /// <summary>
    /// 是否存在带冷却时间的战斗消耗品槽：冷却倒计时随模拟时钟逐拍变化投影，
    /// 且「本拍刚到期」一帧（正值→0）同样改变分段内容，故以 CooldownUntil &gt; 0 判定
    /// （冷却槽随自动使用配置存在；槽位清除/变更本身会标脏 Settings 令 combat 重获候选）。
    /// </summary>
    private static bool HasCombatConsumableCooldownSlot(PlayerAggregateState state)
    {
        foreach (var slot in state.Settings.AutoUseSlots ?? [])
        {
            if (slot.ActionType == Domain.GameData.AutoUseBar.Combat && slot.SlotIndex < Domain.GameData.AutoUseBar.DefaultSlotCount
                && slot.CooldownUntilUnixSeconds > 0)
                return true;
        }
        if (state.Combat.TalismanCooldowns is { Count: > 0 } talismanCds)
        {
            foreach (var cdUntil in talismanCds.Values)
                if (cdUntil > 0) return true;
        }
        return false;
    }

    /// <summary>构造增量快照 DTO（仅携带受影响的变更分段与资产变更）；未知触及集，等价全量编码后裁决。</summary>
    public static PlayerSnapshotDeltaDto ToDelta(
        PlayerRuntimeSnapshot runtime,
        string gameDataFingerprint,
        GameDataCatalog gameData,
        IReadOnlyDictionary<string, string>? previousSectionChecksums = null,
        IReadOnlyList<AssetBalanceDto>? previousAssets = null,
        UnitInspectDto? inspectedUnit = null,
        Action? onAttributesProjected = null)
        => BuildDelta(runtime, gameDataFingerprint, gameData, null, previousSectionChecksums, previousAssets, out _, out _, inspectedUnit, onAttributesProjected);

    /// <summary>对比上次推送基线，返回校验和发生变化的分段；无基线时返回全部当前分段。</summary>
    public static IReadOnlyList<PlayerSectionDto> DiffSections(IReadOnlyDictionary<string, string>? previousChecksums, IReadOnlyList<PlayerSectionDto> current)
    {
        if (previousChecksums is null || previousChecksums.Count == 0) return current;
        List<PlayerSectionDto>? changed = null;
        for (var i = 0; i < current.Count; i++)
        {
            var section = current[i];
            if (previousChecksums.TryGetValue(section.Section, out var prevChecksum) && string.Equals(prevChecksum, section.Checksum, StringComparison.Ordinal))
                continue;
            (changed ??= new List<PlayerSectionDto>(current.Count)).Add(section);
        }
        return changed ?? [];
    }

    /// <summary>
    /// 钱包键序不变时直接比较快照与已入队基线。常见的无变动帧复用整份基线，
    /// 有变动时才复制引用数组，避免修改仍在排队的旧帧。版本单独变化只推进基线，不推送余额。
    /// </summary>
    private static IReadOnlyList<AssetBalanceDto> MapDeltaAssets(PlayerRuntimeSnapshot runtime,
        IReadOnlyList<AssetBalanceDto>? previous, out IReadOnlyList<AssetBalanceDto> next)
    {
        if (previous is not null && previous.Count == runtime.Assets.Count)
        {
            AssetBalanceDto[]? updated = null;
            List<AssetBalanceDto>? changed = null;
            for (var i = 0; i < previous.Count; i++)
            {
                var current = runtime.Assets[i];
                var prior = previous[i];
                var variant = string.IsNullOrEmpty(current.Variant) ? null : current.Variant;
                if (current.AssetId != prior.AssetId || variant != prior.Variant)
                    return DiffAssets(previous, next = MapAssets(runtime));
                if (current.Quantity == prior.Quantity && current.Version == prior.Version) continue;
                var asset = new AssetBalanceDto(current.AssetId, variant, current.Quantity, current.Version);
                (updated ??= previous.ToArray())[i] = asset;
                if (current.Quantity != prior.Quantity) (changed ??= []).Add(asset);
            }
            next = updated ?? previous;
            return changed ?? [];
        }
        return DiffAssets(previous, next = MapAssets(runtime));
    }

    /// <summary>对比上次推送基线，返回余额发生变化的品种当前余额；无基线时返回当前全量。</summary>
    public static IReadOnlyList<AssetBalanceDto> DiffAssets(IReadOnlyList<AssetBalanceDto>? previous, IReadOnlyList<AssetBalanceDto> current)
    {
        if (previous is null || previous.Count == 0) return current;
        var baseline = new Dictionary<(string AssetId, string? Variant), AssetBalanceDto>(previous.Count);
        foreach (var asset in previous) baseline[(asset.AssetId, asset.Variant)] = asset;
        List<AssetBalanceDto>? changed = null;
        foreach (var asset in current)
        {
            if (baseline.Remove((asset.AssetId, asset.Variant), out var prior) && prior.Quantity == asset.Quantity) continue;
            (changed ??= []).Add(asset);
        }
        // 余额归零后，领域钱包会移除该品种；显式发送零余额才能让浏览器删除旧库存项。
        foreach (var prior in baseline.Values)
            (changed ??= []).Add(prior with { Quantity = 0 });
        return changed ?? [];
    }

    private static IEnumerable<(string Kind, object Value)> EnumerateSections(PlayerAggregateState state, GameDataCatalog? gameData, UnitInspectDto? inspectedUnit, Action? onAttributesProjected = null)
    {
        yield return (PlayerSectionKinds.Progression, SectionPayload(state, PlayerSectionKind.Progression, gameData, inspectedUnit, onAttributesProjected));
        yield return (PlayerSectionKinds.World, SectionPayload(state, PlayerSectionKind.World, gameData, inspectedUnit, onAttributesProjected));
        yield return (PlayerSectionKinds.Combat, SectionPayload(state, PlayerSectionKind.Combat, gameData, inspectedUnit, onAttributesProjected));
        yield return (PlayerSectionKinds.Buffs, SectionPayload(state, PlayerSectionKind.Buffs, gameData, inspectedUnit, onAttributesProjected));
        yield return (PlayerSectionKinds.Loadout, SectionPayload(state, PlayerSectionKind.Loadout, gameData, inspectedUnit, onAttributesProjected));
        yield return (PlayerSectionKinds.Settings, SectionPayload(state, PlayerSectionKind.Settings, gameData, inspectedUnit, onAttributesProjected));
        yield return (PlayerSectionKinds.ActionQueue, SectionPayload(state, PlayerSectionKind.ActionQueue, gameData, inspectedUnit, onAttributesProjected));
        yield return (PlayerSectionKinds.Duel, SectionPayload(state, PlayerSectionKind.Duel, gameData, inspectedUnit, onAttributesProjected));
    }

    /// <summary>单段协议载荷投影：全量快照逐段遍历与增量候选编码共用同一构造，保证两边编码内容逐位一致。</summary>
    private static object SectionPayload(PlayerAggregateState state, PlayerSectionKind section, GameDataCatalog? gameData, UnitInspectDto? inspectedUnit, Action? onAttributesProjected = null) => section switch
    {
        PlayerSectionKind.Progression => ToProgressionSection(state, gameData),
        PlayerSectionKind.World => ToWorldSection(state.World, gameData, state.Progression.RealmLevel >= YuanshenRules.YuanyingLevel
            ? ToYuanshenSection(YuanshenRules.Project(state), gameData) : null),
        PlayerSectionKind.Combat => ToCombatSection(state, gameData ?? throw new InvalidOperationException("协议映射必须提供激活配表。")),
        // Buff 通道唯一形状（总纲 §7.9.5.3）：效果通道载荷数组 + 通用属性比率字典（statRatios），
        // 前端只做展示渲染，所有收益结算均在服务端领域层完成。
        PlayerSectionKind.Buffs => state.Buffs.Select(buff => new
        {
            buff.BuffId, buff.Name, buff.Stacks,
            // durable 注入的 +∞ 永驻 Buff 投影为有限哨兵：JSON 无法表达非有限数，
            // 前端按 ≥1e15 阈值识别常驻展示，后端剔除逻辑不依赖该投影值。
            expiresAtUnixSeconds = double.IsFinite(buff.ExpiresAtUnixSeconds) ? buff.ExpiresAtUnixSeconds : double.MaxValue,
            buff.SourceItemId,
            effects = ToBuffEffectsDto(buff.Effects), buff.StatRatios
        }).ToArray(),
        PlayerSectionKind.Loadout => ToLoadoutSection(state, gameData),
        PlayerSectionKind.Settings => new { state.Settings, state.Presence },
        // 玩家威胁增幅来自面板解析（装备 flatStats.threatBonusPoints）；无配表/无远征时退化为 0。
        PlayerSectionKind.ActionQueue => ToActionQueueSection(state.Actions, gameData, inspectedUnit, onAttributesProjected,
            gameData is not null && state.Actions.Any(action => action.Expedition is not null)
                ? PlayerAttributeResolver.Resolve(state, gameData).ThreatBonusPoints : 0,
            state.Combat.Buffs, state.World.EffectiveNodeBuildingEffects.MonsterWeakenRatio,
            state),
        // 当前账本/归档/离线/每日四类已消费通道：WS 快照剥离 DuelRecords 明细，仅下发轻量计数。
        PlayerSectionKind.Duel => new
        {
            state.Duel.EncounterCharges,
            state.Duel.CooldownUntilUnixSeconds,
            state.Duel.ActiveDuelId,
            state.Duel.StagedItems,
            currentReport = ToWireBattleReport(state.Duel.CurrentReport),
            reports = state.Duel.Reports.Select(ToWireBattleReport).ToArray(),
            offlineReport = ToWireBattleReport(state.Duel.OfflineReport),
            dailyReport = ToWireBattleReport(state.Duel.DailyReport)
        },
        _ => throw new ArgumentOutOfRangeException(nameof(section), section, null)
    };

    /// <summary>
    /// 境界与养成（progression）分段协议投影：单次计算追忆副本周清体力快照并透传规范化后的有效锚点，
    /// 避免重复推导或向前端下发未初始化的零时刻锚点导致倒计时停滞。
    /// </summary>
    private static object ToProgressionSection(PlayerAggregateState state, GameDataCatalog? gameData)
    {
        var simulatedAtUnix = state.LastSimulatedAt.ToUnixTimeMilliseconds() / 1000d;
        var (tiliValue, tiliUpdatedAtUnixSeconds) = Domain.Combat.DungeonEnergyRules.ResolveAnchor(
            state.Progression.TiliValue,
            state.Progression.TiliUpdatedAtUnixSeconds,
            simulatedAtUnix);
        var tiliSnapshot = Domain.Combat.DungeonEnergyRules.Compute(
            tiliValue,
            tiliUpdatedAtUnixSeconds,
            simulatedAtUnix);
        var effectiveExpCap = Domain.Player.GenjiRules.ResolveEffectiveExpCap(
            state.Progression.RealmLevel,
            state.Progression.HeavenGateConfirmed ?? Domain.Player.LinggenValues.Empty,
            state.Progression.HeavenGateEntered,
            gameData?.RealmProgression);
        var genjiCap = Domain.Player.GenjiRules.CalculateCap(state.Progression.RealmLevel);
        return new
        {
            state.Progression.RealmLevel, state.Progression.Experience,
            state.Progression.Foundation, state.Progression.CombatExperience, state.Progression.LifetimeExperience,
            state.Progression.CompletedActions, state.Progression.SimulationCarrySeconds,
            state.Progression.NormalKills, state.Progression.EliteKills, state.Progression.BossKills,
            state.Progression.TotalDefeats, state.Progression.CultivationSeconds, ageSeconds = Math.Floor(state.Progression.AgeSeconds),
            duelWins = state.Progression.DuelWins, duelLosses = state.Progression.DuelLosses,
            traitIds = state.Progression.TraitIds ?? (IReadOnlyList<string>)[],
            unlockedTraits = state.Progression.UnlockedTraits ?? (IReadOnlyList<Domain.Combat.TraitProgressState>)[],
            defeatedMonsterIds = state.Progression.DefeatedMonsterIds ?? (IReadOnlyList<string>)[],
            // 开天门与五行灵根：叩天门满修后的必经流程，缺这段投影会让客户端永远看不到抽取结果。
            heavenGateRolled = state.Progression.HeavenGateRolled,
            heavenGateConfirmed = state.Progression.HeavenGateConfirmed,
            heavenGateEntered = state.Progression.HeavenGateEntered,
            heavenGateRerollCount = state.Progression.HeavenGateRerollCount,
            // 灵根破镜乘区与乘区后权威修为瓶颈（总纲 §7.7.5.1）：前端显示与本地曲线预判同源。
            linggenMultiplier = Domain.Player.HeavenGateRules.ResolveCultivationMultiplier(
                state.Progression.HeavenGateConfirmed ?? Domain.Player.LinggenValues.Empty,
                state.Progression.HeavenGateEntered),
            expToNextLinggen = Domain.Player.HeavenGateRules.ResolveExpCapWithLinggen(
                state.Progression.RealmLevel,
                state.Progression.HeavenGateConfirmed ?? Domain.Player.LinggenValues.Empty,
                state.Progression.HeavenGateEntered,
                gameData?.RealmProgression),
            // 筑基期根基常驻养成投影（总纲 §3.2.4）：点数、解锁态、当前境界上限与下一点权威修为消耗。
            genjiPoints = state.Progression.GenjiPoints,
            genjiUnlocked = Domain.Player.GenjiRules.IsUnlocked(
                state.Progression.RealmLevel,
                state.Progression.GenjiUnlocked,
                state.Progression.GenjiPoints,
                state.Progression.Experience,
                effectiveExpCap),
            genjiCap,
            genjiNextCost = Domain.Player.GenjiRules.ResolveCondenseExpCost(
                effectiveExpCap,
                state.Progression.GenjiPoints,
                genjiCap),
            // 金丹期十五道途、二段式待凝丹进度与品阶投影（总纲 §3.2.5）：当前激活道途、全道途永久最高品阶、备劫选道与待凝丹重数、称号、鸿钧额外特质容量与渡劫准入态。
            jindanActivePathId = state.Progression.JindanActivePathId,
            jindanPathGrades = state.Progression.JindanPathGrades,
            jindanSelectedPathId = state.Progression.JindanSelectedPathId,
            jindanPendingWaves = state.Progression.JindanPendingWaves,
            jindanHasStarted = state.Progression.JindanHasStarted,
            jindanFailureStacks = state.Progression.JindanFailureStacks,
            jindanActiveGrade = Domain.Player.JindanRules.ResolveActiveGrade(
                state.Progression.JindanActivePathId, state.Progression.JindanPathGrades),
            jindanTitle = Domain.Player.JindanRules.FormatTitle(
                state.Progression.JindanActivePathId,
                Domain.Player.JindanRules.ResolveActiveGrade(
                    state.Progression.JindanActivePathId, state.Progression.JindanPathGrades)),
            jindanMaxGrade = state.Progression.JindanPathGrades is { Count: > 0 } grades
                ? grades.Values.Max() : 0,
            jindanCanTribulate = Domain.Player.JindanRules.CanInitiateTribulation(
                state.Progression.RealmLevel,
                state.Progression.JindanHasStarted,
                state.Progression.Experience,
                effectiveExpCap),
            jindanExtraTraitCapacity = Domain.Player.JindanRules.ResolveExtraTraitCapacity(
                state.Progression.JindanActivePathId, state.Progression.JindanPathGrades),
            lifespanYears = gameData?.RealmProgression is { } realm && gameData.BaseAttributes is { } baseAttributes
                ? realm.LifespanYearsFor(baseAttributes.TierAt(state.Progression.RealmLevel))
                : 0,
            stagedEnhancements = state.Progression.StagedEnhancements ?? [],
            // 秘境体力（总纲 §30.2）：同时下发规范化锚点与按 LastSimulatedAt 推算的当前有效值，供前端本地倒计时。
            tiliValue,
            tiliUpdatedAtUnixSeconds,
            tiliCurrent = tiliSnapshot.Current,
            tiliMax = tiliSnapshot.Max,
            tiliNextRecoverySeconds = tiliSnapshot.NextRecoverySeconds,
            tiliFullRecoverySeconds = tiliSnapshot.FullRecoverySeconds
        };
    }

    /// <summary>
    /// 战报线协议投影：剥离重型 DuelRecords 行动流数组，仅保留轻量 duelRecordCount 供界面徽标与按需拉取感知。
    /// </summary>
    private static object? ToWireBattleReport(PlayerBattleReportDocument? report)
        => report is null ? null : new
        {
            report.ReportId,
            report.ActionId,
            report.ActionName,
            report.StartedAtUnixSeconds,
            report.EndedAtUnixSeconds,
            report.Experience,
            report.RootExp,
            report.Items,
            report.DuelWins,
            report.DuelLosses,
            report.ItemsLost,
            report.AbilityExp,
            report.TechniqueExp,
            report.LevelUps,
            report.Cycles,
            report.Encounters,
            report.NormalKills,
            report.EliteKills,
            report.BossKills,
            report.Deaths,
            report.DayIndex,
            report.Foundation,
            report.CombatExperience,
            report.Combatants,
            report.DuelItemsGained,
            report.DuelItemsLost,
            duelRecordCount = report.DuelRecords?.Count ?? 0
        };

    private static object ToLoadoutSection(PlayerAggregateState state, GameDataCatalog? gameData)
    {
        // 六维等级为配表派生值（RootAttributeCurve 查 RealmProgressionCatalog 点成本表），
        // 不再随持久化记录序列化，协议显式投影保持既有 wire 键名不变。
        var core = state.Loadout.CoreAttributes;
        var levels = core.Levels(gameData?.RealmProgression);
        return new
        {
            coreAttributes = new
            {
                core.StaminaExp, core.MeridiansExp, core.AttackExp,
                core.BoneExp, core.AgilityExp, core.ConsciousnessExp,
                staminaLevel = levels.Stamina, meridiansLevel = levels.Meridians, attackLevel = levels.Attack,
                boneLevel = levels.Bone, agilityLevel = levels.Agility, consciousnessLevel = levels.Consciousness,
                totalLevel = levels.Total
            },
            state.Loadout.AbilitySlots,
            state.Loadout.Equipment,
            state.Loadout.EquipmentStatOrder,
            learnedAbilityIds = state.LearnedAbilities.Select(id => id.Value).ToArray(),
            abilityExperiences = state.Loadout.AbilityExperiences ?? new Dictionary<string, double>(),
            techniqueExperiences = state.Loadout.TechniqueExperiences ?? new Dictionary<string, double>(),
            abilityTriggers = state.Loadout.AbilityTriggers ?? new Dictionary<string, JsonElement[]>(),
            consumableTriggers = state.Loadout.ConsumableTriggers ?? new Dictionary<string, JsonElement[]>(),
            presets = state.Loadout.Presets ?? [],
        };
    }

    /// <summary>
    /// 玩家面板：属性值取指定基础或展示面板，额外传递内视拆解和修为增幅。
    /// </summary>
    internal static object ToPlayerAttributesDto(PlayerAttributes a, CombatantStats stats,
        double extraThreatBonusPoints = 0, bool includeTraits = true)
        => ToAttributesDto(stats, extraThreatBonusPoints, a.CultivationExpBonusPoints,
            a.CombatExpBonusPoints, a.IndependentMultiplierLayers, includeTraits);

    internal static ActionParticipantSnapshot DisplayMember(ActionParticipantSnapshot member,
        CombatExpeditionState expedition, GameDataCatalog? catalog)
        => expedition.Phase switch
        {
            CombatExpeditionPhase.Duel => member.DuelLoadout ?? member,
            CombatExpeditionPhase.Combat when member.BossLoadout is not null
                && catalog?.CombatEncounters.TryGetValue(expedition.EncounterId, out var encounter) == true
                && EncounterWaveSelector.IsBossRound(encounter, expedition.WaveNumber) => member.BossLoadout,
            _ => member
        };

    /// <summary>快照和详情共用本轮战斗装配，不把下次生效的编辑折入当前战斗。</summary>
    internal static CombatantStats ResolveSelfDisplayStats(PlayerAggregateState state, GameDataCatalog catalog,
        PlayerAttributes external, CombatExpeditionState expedition, ActionParticipationSpec? spec)
    {
        var self = expedition.PlayerState;
        var stats = spec is not null && expedition.SelfIndex >= 0 && expedition.SelfIndex < spec.Members.Count
            ? DisplayMember(spec.Members[expedition.SelfIndex], expedition, catalog).Stats
            : (self is null ? external : PlayerAttributeResolver.ResolveForCombat(state, catalog, self.Traits))
                .ToCombatant(state.Progression.CombatExperience);
        return CombatantState.ResolveDisplayStats(stats, self?.Buffs, self?.ThreatBonusPoints ?? 0,
            self?.BonusAbsorptionPoints ?? 0);
    }

    /// <summary>战斗单位属性（怪物/斗法镜像/战内折叠实时面板）到统一属性投影的重载；
    /// <paramref name="extraThreatBonusPoints"/> 折入战内 Buff 威胁点，使详情增幅与有效威胁同口径；
    /// <paramref name="cultivationExpBonusPoints"/> 与 <paramref name="combatExpBonusPoints"/> 供玩家自身战内面板透传修为增幅。</summary>
    public static object ToAttributesDto(
        CombatantStats s,
        double extraThreatBonusPoints = 0,
        double cultivationExpBonusPoints = 0,
        double combatExpBonusPoints = 0,
        IReadOnlyList<IndependentStatMultiplierLayer>? layers = null,
        bool includeTraits = true) => new
    {
        s.MaxHitpoints, s.MaxManapoints,
        physicalAttack = s.AttackPower, s.SpellAttack,
        armor = s.Defense, s.MagicResistance,
        s.Accuracy, s.Evasion,
        critical = s.Critical, criticalResistance = s.CriticalResistance,
        criticalDamagePoints = s.CriticalDamagePoints,
        s.BreakPower, s.ParryResolve,
        hpRegenPerFiveSeconds = s.HpRegen, mpRegenPerFiveSeconds = s.MpRegen,
        attackIntervalMilliseconds = s.AttackIntervalSeconds * 1000
            * PercentValue.Multiplier(s.AttackSpeedPoints, PercentCurveMode.NonLinear)
            * PercentValue.Multiplier(s.ActionSpeedPoints, PercentCurveMode.NonLinear),
        s.PhysicalDamageBonusPoints, s.SpellDamageBonusPoints,
        s.MetalDamageBonusPoints, s.WoodDamageBonusPoints, s.WaterDamageBonusPoints,
        s.FireDamageBonusPoints, s.EarthDamageBonusPoints,
        s.TotalDamageBonusPoints, s.BasicAttackBonusPoints, s.SkillBonusPoints,
        s.TalismanDamageBonusPoints, s.FormationDamageBonusPoints,
        s.PhysicalDamageReductionPoints, s.SpellDamageReductionPoints,
        s.MetalDamageReductionPoints, s.WoodDamageReductionPoints, s.WaterDamageReductionPoints,
        s.FireDamageReductionPoints, s.EarthDamageReductionPoints,
        s.DamageAbsorptionPoints,
        s.FixedDamageBonus, s.FixedDamageReduction,
        s.FixedPhysicalDamageBonus, s.FixedPhysicalDamageReduction,
        s.FixedSpellDamageBonus, s.FixedSpellDamageReduction,
        s.AttackSpeedPoints, s.ActionSpeedPoints, s.CooldownReductionPoints,
        cultivationExpBonusPoints,
        combatExpBonusPoints,
        threatBonusPoints = s.ThreatBonusPoints + extraThreatBonusPoints,
        hpDrainPoints = s.Effects.HpDrainPoints, mpDrainPoints = s.Effects.MpDrainPoints,
        damageReflectPoints = s.Effects.DamageReflectPoints, healingBonusPoints = s.Effects.HealingBonusPoints,
        // 角色名片保留隐私限制；内视还需独立乘区层供属性拆解。
        traits = includeTraits ? s.Traits : null,
        traitLevels = includeTraits ? s.TraitLevels : null,
        independentMultiplierLayers = layers is { Count: > 0 }
            ? layers.Select(l => new
            {
                sourceId = l.Id,
                displayName = l.Id switch
                {
                    "linggen" => "灵根",
                    JindanRules.IndependentMultiplierLayerId => "金丹",
                    _ => l.Id
                },
                ratios = l.Ratios
            }).ToArray()
            : null
    };

    private static object ToCombatSection(PlayerAggregateState state, GameDataCatalog catalog)
    {
        var a = PlayerAttributeResolver.Resolve(state, catalog);
        var action = state.Actions.FirstOrDefault();
        var expedition = action?.Expedition;
        var nowUnix = state.LastSimulatedAt.ToUnixTimeMilliseconds() / 1000d;
        // 消耗品冷却按战斗域 6 槽定长下发：前 3 位药品栏（potion），后 3 位通用栏（general）；
        // 剩余毫秒以快照模拟时刻为基准，供前端冷却遮罩倒计时。
        var consumableCooldowns = new double[AutoUseSlotState.CombatSlotCount];
        foreach (var slot in state.Settings.AutoUseSlots ?? [])
        {
            if (slot.ActionType == Domain.GameData.AutoUseBar.Combat && slot.SlotIndex < Domain.GameData.AutoUseBar.DefaultSlotCount)
            {
                var index = slot.Group == AutoUseSlotState.SlotGroupPotion
                    ? slot.SlotIndex
                    : slot.SlotIndex + Domain.GameData.AutoUseBar.DefaultSlotCount;
                consumableCooldowns[index] = Math.Max(0, (slot.CooldownUntilUnixSeconds - nowUnix) * 1000);
            }
        }
        Dictionary<string, double>? talismanCooldowns = null;
        if (state.Combat.TalismanCooldowns is { Count: > 0 } rawTalismanCds)
        {
            foreach (var (talismanId, cdUntil) in rawTalismanCds)
            {
                var remainingMs = Math.Max(0, (cdUntil - nowUnix) * 1000);
                if (remainingMs > 0)
                    (talismanCooldowns ??= new Dictionary<string, double>(StringComparer.Ordinal))[talismanId] = remainingMs;
            }
        }
        // 已排定的吟唱不因中途失去速度 Buff、换装或重连而改变读条进度。
        double? castTotalMilliseconds = null;
        if (state.Combat.Skills.CastingAbilityId is { } castingId)
        {
            var self = expedition?.Phase == CombatExpeditionPhase.Combat ? expedition.PlayerState : null;
            if (self is { PendingActionDurationSeconds: > 0 })
                castTotalMilliseconds = self.PendingActionDurationSeconds * 1000d;
            else if (catalog.Abilities.TryGetValue(castingId, out var castingAbility)
                && castingAbility.TryGetProperty("castMilliseconds", out var castProperty)
                && castProperty.TryGetDouble(out var castMilliseconds))
            {
                var frozenStats = self is not null && action?.Participation?.Spec is { } spec
                    ? DisplayMember(spec.Members[expedition!.SelfIndex], expedition, catalog).Stats : null;
                var baseSpeed = (frozenStats?.ActionSpeedPoints ?? a.ActionSpeedPoints)
                    + CombatantState.SumBuffEffect(self?.Buffs, BuffEffectChannel.ActionSpeedPoints);
                var points = CombatTraitRules.ResolveBattleActionSpeed(baseSpeed, self?.Traits.Ids, self?.Traits.Levels,
                    ReadDouble(castingAbility, "cooldownMilliseconds"));
                castTotalMilliseconds = castMilliseconds
                    * PercentValue.Multiplier(points, PercentCurveMode.NonLinear);
            }
        }
        var inCombat = expedition is { Phase: CombatExpeditionPhase.Combat };
        var display = inCombat
            ? ResolveSelfDisplayStats(state, catalog, a, expedition!, action?.Participation?.Spec)
            : CombatantState.ResolveDisplayStats(a.ToCombatant(state.Progression.CombatExperience), null);
        return new
        {
            resources = new
            {
                hitpoints = Math.Min(state.Combat.Hitpoints, a.MaxHitpoints),
                manapoints = Math.Min(state.Combat.Manapoints, a.MaxManapoints),
                maxHitpoints = a.MaxHitpoints,
                maxManapoints = a.MaxManapoints
            },
            skills = new
            {
                cooldowns = state.Combat.Skills.Cooldowns.ToDictionary(
                    cooldown => cooldown.AbilityId,
                    cooldown => cooldown.RemainingSeconds * 1000,
                    StringComparer.Ordinal),
                castingAbilityId = state.Combat.Skills.CastingAbilityId,
                castRemainingMilliseconds = state.Combat.Skills.CastRemainingSeconds * 1000,
                castTotalMilliseconds
            },
            consumableCooldownMilliseconds = consumableCooldowns,
            talismanCooldownMilliseconds = talismanCooldowns,
            attributes = ToPlayerAttributesDto(a, display, inCombat ? 0 : state.Combat.Buffs.SumThreatPoints())
        };
    }

    /// <summary>
    /// 把行动队列分段投影为协议匿名对象数组：在队列状态之上补充配表解析出的
    /// 名称、类型、时长与执行种类；travel 行动的时长与类型以 TravelState 为准。
    /// </summary>
    /// <param name="actions">聚合当前的行动队列。</param>
    /// <param name="gameData">激活配表；为 null 时仅输出队列原始字段（名称等降级为 null）。</param>
    /// <param name="inspectedUnit">会话级单位详情观察目标；命中下标的敌怪/斗法镜像/盟友单位才投影属性面板。</param>
    /// <param name="onAttributesProjected">属性面板实际写入本次载荷时的出站记账回调；供会话解除一次性交付武装。</param>
    /// <param name="playerThreatBonusPoints">本机面板威胁增幅点数：有效威胁投影口径与目标判定同式（总纲 §7.8.1）。</param>
    /// <param name="playerCarriedBuffs">本机战内 Buff 跨波携带态：非战斗相位下用于 Buff 图标续显。</param>
    /// <param name="monsterWeakenRatio">本机当前节点建筑削弱比（封魔阵类）：敌怪展示面板与实战结算同一口径。</param>
    /// <param name="state">聚合状态快照（用于精确解析技艺/建筑/工具加速后的单轮耗时）。</param>
    public static object[] ToActionQueueSection(IReadOnlyList<QueuedActionState> actions, GameDataCatalog? gameData, UnitInspectDto? inspectedUnit = null, Action? onAttributesProjected = null, double playerThreatBonusPoints = 0, PlayerCombatBuffState? playerCarriedBuffs = null, double monsterWeakenRatio = 0, PlayerAggregateState? state = null)
    {
        if (actions is null || actions.Count == 0) return [];
        var result = new object[actions.Count];
        for (var i = 0; i < actions.Count; i++)
        {
            var action = actions[i];
            var def = gameData?.Actions.Contains(action.Intent.ActionId) == true
                ? gameData.Actions.Get(action.Intent.ActionId)
                : null;
            var executionKind = def?.ExecutionKind switch
            {
                ActionExecutionKind.CombatEncounter => "combat-encounter",
                ActionExecutionKind.Travel => "travel",
                ActionExecutionKind.Dungeon => "dungeon",
                ActionExecutionKind.Tribulation => "tribulation",
                _ => "timed"
            };
            double durationSeconds;
            if (action.Travel is not null)
            {
                durationSeconds = action.Travel.TotalDurationSeconds;
            }
            else if (def is not null && executionKind == "timed" && state is not null)
            {
                var timed = TimedActionDurationRules.Calculate(state, action, def, gameData);
                durationSeconds = timed > 0 ? timed : def.DurationSeconds;
            }
            else
            {
                durationSeconds = def?.DurationSeconds ?? 0;
            }
            var actionName = def?.Name ?? (action.Travel is not null ? "赶路" : null);
            var actionType = (def?.Kind ?? (action.Travel is not null ? ActionKind.Travel : ActionKind.Cultivation)).ToString().ToLowerInvariant();

            // 队列条目白名单：只下发前端消费且为权威真值的字段；
            // travel 对象本体不外泄，目标/总里程/分段统一走扁平字段与 travelSegments。
            result[i] = new
            {
                id = action.Id,
                intent = new
                {
                    action.Intent.ActionId,
                    action.Intent.RepeatCount,
                    action.Intent.TargetNodeId,
                    action.Intent.Parameters,
                    action.Intent.PvpEnabled,
                    action.Intent.AnchorNodeId,
                    action.Intent.TargetItemId,
                    action.Intent.AuxItemId,
                    action.Intent.Difficulty
                },
                actionName,
                actionType,
                // 强化队列显示：目标/辅助物品在 intent 之外再平铺一行字段，前端队列行免回读嵌套对象。
                targetItemId = action.Intent.TargetItemId,
                auxItemId = action.Intent.AuxItemId,
                enhancementCurrentLevel = action.EnhancementCurrentLevel,
                enhancementCompletedItems = action.EnhancementCompletedItems,
                frozenFabaoKeys = FrozenFabaoKeys(action, state),
                status = (byte)action.Status,
                progressSeconds = action.ProgressSeconds,
                durationSeconds,
                remainingRepeats = action.RemainingRepeats,
                completedRepeats = action.CompletedRepeats,
                executionKind,
                combatEncounterId = def?.CombatEncounterId ?? action.Expedition?.EncounterId,
                expedition = action.Expedition is null ? null : ToExpeditionDto(
                    action.Expedition, action.Participation?.Spec, i == 0, gameData, inspectedUnit,
                    onAttributesProjected, playerThreatBonusPoints, playerCarriedBuffs, monsterWeakenRatio,
                    action.Participation?.Spec?.Difficulty ?? action.Intent.Difficulty, state?.Settings.AutoUseSlots,
                    action.Participation?.Spec is { Members.Count: > 0 } partySpec
                        ? partySpec.Members.Max(m => m.RealmLevel) : (state?.Progression.RealmLevel ?? 1), state?.Combat),
                // 行动参与会话标记：参与会话负责调度，散场时刻为权威值（+∞ 进行中 → null）。
                participation = action.Participation is { } participationBinding ? new
                {
                    sessionId = participationBinding.SessionId,
                    endsAtUnixSeconds = double.IsPositiveInfinity(participationBinding.EndsAtUnixSeconds)
                        ? (double?)null : participationBinding.EndsAtUnixSeconds
                } : null,
                travelDestinationNodeId = action.Travel?.TargetNodeId ?? action.Intent.TargetNodeId,
                travelTotalDistance = action.Travel is null || gameData is null
                    ? (double?)null
                    : action.Travel.Segments.Sum(s => EdgeDistance(gameData, s.EdgeId, s.DurationSeconds)),
                travelSegments = action.Travel?.Segments.Select(s => new
                {
                    edgeId = s.EdgeId,
                    startProgress = s.StartProgress,
                    endProgress = s.EndProgress,
                    durationSeconds = s.DurationSeconds,
                    distance = EdgeDistance(gameData, s.EdgeId, s.DurationSeconds)
                })
            };
        }
        return result;
    }

    /// <summary>只公开本人的已开场占用，不能把队友或未开场预设算进库存。</summary>
    private static List<string>? FrozenFabaoKeys(QueuedActionState action, PlayerAggregateState? state)
    {
        List<string>? keys = null;
        void Add(string id, int level)
        {
            if (id.Length == 0) return;
            var key = FormattableString.Invariant($"{id}#{level}");
            if (keys is null || !keys.Contains(key)) (keys ??= []).Add(key);
        }
        if (action.FrozenLoadout is { } normal)
        {
            Add(normal.FabaoItemId, normal.FabaoEnhancementLevel);
            if (normal.BossPreset is { } boss) Add(boss.FabaoItemId, boss.FabaoEnhancementLevel);
            if (normal.DuelPreset is { } duel) Add(duel.FabaoItemId, duel.FabaoEnhancementLevel);
        }
        if (state is not null && action.Participation?.Spec is { } spec && spec.SelfIndexOf(state.PlayerId) is >= 0 and var index)
        {
            var self = spec.Members[index];
            Add(self.FabaoItemId, self.FabaoEnhancementLevel);
            if (self.BossLoadout is { } boss) Add(boss.FabaoItemId, boss.FabaoEnhancementLevel);
            if (self.DuelLoadout is { } duel) Add(duel.FabaoItemId, duel.FabaoEnhancementLevel);
        }
        return keys;
    }

    /// <summary>世界边里程：优先取图边几何距离，配表缺失时退回通行耗时（距离与耗时同构）。</summary>
    private static double EdgeDistance(GameDataCatalog? gameData, string edgeId, double durationSeconds)
        => gameData is not null && gameData.WorldGraph.TryGetEdge(edgeId, out var edge) ? edge.Distance : durationSeconds;

    /// <summary>战斗远征相位到协议字符串的映射；wire 上只存在六个相位词。</summary>
    internal static string MapExpeditionPhase(CombatExpeditionPhase phase) => phase switch
    {
        CombatExpeditionPhase.InitialSearch => "initial-search",
        CombatExpeditionPhase.Search => "search",
        CombatExpeditionPhase.Combat => "combat",
        CombatExpeditionPhase.Respawning => "respawn",
        CombatExpeditionPhase.DuelPending => "duel-pending",
        CombatExpeditionPhase.Duel => "duel",
        _ => throw new ArgumentOutOfRangeException(nameof(phase), phase, null)
    };

    /// <summary>出手时间线类别投影：吟唱优先；「藏锋」无技能时的下一时刻只是复查边界，不得让客户端误认为普攻。</summary>
    private static string PendingActionKindOf(CombatantSnapshot? state)
    {
        if (state is null) return "attack";
        if (state.PendingSkillIndex >= 0) return "cast";
        return CombatTraitRules.ContainsTrait(state.Traits.Ids, CombatTraitRules.CangfengTraitId) ? "idle" : "attack";
    }

    /// <summary>
    /// 战斗远征白名单投影：只保留界面渲染与确定性回放所需的字段；
    /// Seed/Outcome 等审计标量保留下发供前端校验，PlayerState/内部撮合标记不外泄。
    /// 敌方/盟友条目实时字段（血蓝/出手/威胁）常驻下发；属性面板为按需投影——仅当
    /// 会话观察目标（UnitInspect）命中该侧下标时才携带 attributes，未点开的单位不占快照带宽。
    /// 威胁字段统一投影有效威胁值（基础实际值×(1+增幅点数/100)），与目标判定口径一致。
    /// </summary>
    private static object ToExpeditionDto(CombatExpeditionState expedition, ActionParticipationSpec? spec, bool isQueueHead, GameDataCatalog? gameData, UnitInspectDto? inspectedUnit, Action? onAttributesProjected = null, double playerThreatBonusPoints = 0, PlayerCombatBuffState? playerCarriedBuffs = null, double monsterWeakenRatio = 0, int difficulty = 0, IReadOnlyList<AutoUseSlotState>? autoUseSlots = null, int maxPartyRealmLevel = 1, PlayerCombatStateDocument? combat = null)
    {
        var effectiveDifficulty = spec?.Difficulty ?? difficulty;
        // 敌怪展示面板削弱口径：会话取开打定格冻结值，单人取本机当前节点建筑投影。
        var effectiveMonsterWeaken = spec?.MonsterWeakenRatio ?? monsterWeakenRatio;
        var inspectedEnemyIndex = inspectedUnit is { Side: "enemy", Index: >= 0 } enemyTarget ? enemyTarget.Index.Value : (int?)null;
        var inspectedAllyIndex = inspectedUnit is { Side: "ally", Index: >= 0 } allyTarget ? allyTarget.Index.Value : (int?)null;
        var challenge = spec is null && CombatTraitRules.ChallengeCultivationPoints(expedition.PlayerState?.Traits) > 0;
        var carriedBuffs = expedition.Phase == CombatExpeditionPhase.Combat
            ? null : ProjectExpeditionCarry(expedition, playerCarriedBuffs, isQueueHead && spec is not null);
        var isDungeon = !string.IsNullOrEmpty(expedition.DungeonId);
        var isTribulation = !string.IsNullOrEmpty(expedition.TribulationPathId);
        return new
        {
            expedition.EncounterId,
            dungeonId = expedition.DungeonId,
            dungeonTotalWaves = expedition.DungeonTotalWaves > 0 ? (int?)expedition.DungeonTotalWaves : null,
            dungeonEnergyCharged = isDungeon ? (bool?)expedition.DungeonEnergyCharged : null,
            poJing = expedition.PoJing is { } gate ? new
            {
                gate.Stage, gate.EnemyName, gate.Progress, gate.DanMaxHp, gate.Threshold, gate.WindowSeconds,
                stageSeconds = expedition.BattleElapsedSeconds - gate.StageStart
            } : null,
            tribulationPathId = expedition.TribulationPathId,
            tribulationStartWave = expedition.TribulationStartWave,
            tribulationRealmLevel = expedition.TribulationRealmLevel,
            tribulationTotalWaves = isTribulation ? (int?)Domain.Combat.JindanTribulationRules.TotalWaves : null,
            difficulty = effectiveDifficulty,
            phase = MapExpeditionPhase(expedition.Phase),
            expedition.PhaseElapsedSeconds, expedition.PhaseDurationSeconds,
            expedition.BattleElapsedSeconds,
            expedition.PlayerHitpoints, expedition.PlayerManapoints,
            playerFabao = expedition.PlayerState is { } self
                ? new FabaoDto(self.FabaoItemId, self.JindanThreshold, self.FabaoThreshold, self.FabaoEnabled,
                    self.JindanMana, self.MaxJindanMana, self.FabaoMana,
                    FabaoRules.MaxMana(self.FabaoItemId, self.FabaoEnhancementLevel, gameData), self.FabaoEnhancementLevel) : null,
            playerSummons = ToSummonsDto(expedition.PlayerState),
            playerShield = expedition.Phase == CombatExpeditionPhase.Combat
                ? (expedition.PlayerState?.Shield ?? 0d)
                : expedition.Phase == CombatExpeditionPhase.Duel
                    && expedition.Duel?.SelfUnits is { Count: > 0 } duelSelf
                    && (uint)expedition.Duel.SelfUnitIndex < (uint)duelSelf.Count
                        ? duelSelf[expedition.Duel.SelfUnitIndex].Shield
                        : 0d,
            expedition.PlayerNextAttackAtSeconds, expedition.PlayerAttackCount,
            playerPendingActionKind = PendingActionKindOf(expedition.PlayerState),
            playerPendingActionDurationSeconds = expedition.Phase == CombatExpeditionPhase.Combat
                && expedition.PlayerState is { PendingActionDurationSeconds: > 0 } player
                    ? (double?)player.PendingActionDurationSeconds : null,
            // 本机有效威胁：镜像基础值 ×(1+面板增幅+PlayerState 修正/战内 Buff 点数/100)。
            playerThreat = CombatantState.ComputeEffectiveThreat(
                expedition.PlayerThreat, playerThreatBonusPoints,
                expedition.PlayerState?.ThreatBonusPoints ?? 0, expedition.PlayerState?.Buffs),
            expedition.WaveNumber,
            outcome = (byte)expedition.Outcome,
            expedition.Seed,
            // 倒地窗口（原地复活遭遇）：复活截止点与读条时长（战斗时钟秒），前端据此渲染阵亡置灰与复活读条。
            playerRespawnAtSeconds = expedition.PlayerRespawnAtSeconds,
            playerRespawnDurationSeconds = isDungeon
                ? Domain.GameData.DungeonDefinition.InBattleRespawnSeconds
                : gameData?.CombatEncounters.TryGetValue(expedition.EncounterId, out var respawnEncounter) == true
                    ? respawnEncounter.PlayerRespawnSeconds : (double?)null,
            // 读条已走完但复活策略条件未成立的等待复查时刻：前端据此把读条改为「等待条件」态。
            playerRespawnWaitingUntilSeconds = expedition.Phase == CombatExpeditionPhase.Combat
                && expedition.PlayerState?.RespawnWaitingUntilSeconds is { } waitingSelf
                    ? waitingSelf : (double?)null,
            // 本机战内 Buff（含开战注入的消耗品副本）：战斗时钟到期时刻随快照下发，
            // 前端按 battleElapsedSeconds 反推剩余；非战斗相位改投跨波携带态
            // （expiresAt = 冻结时钟基准 + 剩余秒数，前端换算后倒计时即剩余时长）。
            playerBuffs = ToExpeditionPlayerBuffsDto(expedition, carriedBuffs, autoUseSlots, gameData),
            enemies = (expedition.Enemies ?? []).Select((enemy, i) => ToExpeditionEnemyDto(enemy, gameData, inspectedEnemyIndex == i, onAttributesProjected, effectiveMonsterWeaken, effectiveDifficulty, isDungeon, expedition.DungeonId, maxPartyRealmLevel, challenge, expedition.TribulationPathId, expedition.WaveNumber, expedition.TribulationRealmLevel, expedition.PoJing)).ToArray(),
            duel = expedition.Duel is null ? null : ToDuelPlaybackDto(expedition.Duel, inspectedEnemyIndex, inspectedAllyIndex, onAttributesProjected),
            recentEvents = expedition.RecentEvents is null || expedition.RecentEvents.Count == 0 ? null : expedition.RecentEvents.Select(e => new
            {
                at = e.AtSeconds,
                attackerId = e.AttackerId,
                targetId = e.TargetId,
                damage = e.Damage,
                hit = e.Hit,
                critical = e.Critical,
                broken = e.Break,
                parried = e.Parried,
                abilityId = e.AbilityId,
                targetHp = e.TargetHitpointsAfter,
                attackerShield = e.AttackerShieldAfter,
                targetShield = e.TargetShieldAfter
            }).ToArray(),
            // 组队讨伐盟友阵列（§21.13）：按规格成员序下发全部在场成员（含本机位由标量镜像合成）。
            selfIndex = spec is null ? (int?)null : expedition.SelfIndex,
            allies = spec is null ? null : ToExpeditionAlliesDto(expedition, spec, inspectedAllyIndex, onAttributesProjected, carriedBuffs, isQueueHead, autoUseSlots, gameData, combat)
        };
    }

    /// <summary>
    /// 盟友阵列投影：按会话规格成员序铺满；本机位由远征标量镜像+PlayerState 快照合成，
    /// 其余位取盟友镜像。血蓝上限取自冻结面板（共享剧本唯一公共输入）。
    /// 属性面板为按需一次性交付：会话观察目标（UnitInspect side=ally）命中 memberIndex 时
    /// 才投影开打冻结面板 attributes，未点开的队友不占快照带宽。
    /// </summary>
    private static object[] ToExpeditionAlliesDto(CombatExpeditionState expedition, ActionParticipationSpec spec, int? inspectedAllyIndex, Action? onAttributesProjected = null, PlayerCombatBuffState? playerCarriedBuffs = null, bool isQueueHead = true, IReadOnlyList<AutoUseSlotState>? autoUseSlots = null, GameDataCatalog? gameData = null, PlayerCombatStateDocument? combat = null)
    {
        var hideConversionCarry = !isQueueHead
            || expedition.Phase is CombatExpeditionPhase.DuelPending or CombatExpeditionPhase.Duel;
        var result = new object[spec.Members.Count];
        for (var i = 0; i < spec.Members.Count; i++)
        {
            var member = DisplayMember(spec.Members[i], expedition, gameData);
            CombatantSnapshot state;
            ExpeditionAllyState? ally;
            string? pendingAbilityId;
            double pendingDuration;
            if (i == expedition.SelfIndex)
            {
                ally = null;
                state = expedition.PlayerState ?? new CombatantSnapshot(
                    expedition.PlayerHitpoints, expedition.PlayerManapoints,
                    expedition.PlayerNextAttackAtSeconds, expedition.PlayerAttackCount, expedition.PlayerThreat,
                    RespawnAtSeconds: expedition.PlayerRespawnAtSeconds);
                pendingAbilityId = PendingAbilityIdOf(member, state);
                pendingDuration = PendingDurationOf(member, state);
            }
            else
            {
                ally = FindAllyMirror(expedition.Allies, i);
                // 镜像缺失时以开打定格初值兜底展示（战斗相位内盟友镜像恒在，搜索相位口径一致）。
                state = ally?.State ?? new CombatantSnapshot(member.InitialHitpoints, member.InitialManapoints, 0, 0, 0);
                pendingAbilityId = ally?.PendingAbilityId ?? (expedition.Phase == CombatExpeditionPhase.Combat ? PendingAbilityIdOf(member, state) : null);
                pendingDuration = ally is { PendingActionDurationSeconds: > 0 }
                    ? ally.PendingActionDurationSeconds
                    : (expedition.Phase == CombatExpeditionPhase.Combat ? PendingDurationOf(member, state) : 0);
            }
            var live = i == expedition.SelfIndex ? expedition.PlayerState : ally?.State;
            var selfResources = i == expedition.SelfIndex ? combat : null;
            // 仅被观察的成员下发详情。定格面板是输入，战内 Buff 与单位修正取本拍快照。
            var inspected = inspectedAllyIndex == i;
            var attributes = !inspected ? null : expedition.Phase == CombatExpeditionPhase.Combat
                ? ToAttributesDto(CombatantState.ResolveDisplayStats(member.Stats, state.Buffs,
                    state.ThreatBonusPoints, state.BonusAbsorptionPoints))
                : ToAttributesDto(CombatantState.ResolveDisplayStats(member.Stats, null),
                    (i == expedition.SelfIndex ? playerCarriedBuffs : ally?.CombatBuffs)?.SumThreatPoints() ?? 0);
            var skills = inspected
                ? member.Skills.Select(slot => new PlayerAbilitySlot(
                    slot.Ability.TryGetProperty("id", out var idElement) ? idElement.GetString() : null,
                    slot.Level)).ToArray()
                : null;
            var equipment = inspected ? member.Equipment : null;
            if (attributes is not null) onAttributesProjected?.Invoke();
            result[i] = new
            {
                memberIndex = i,
                playerId = member.PlayerId,
                member.DisplayName,
                avatar = member.Avatar,
                state.Hitpoints, state.Manapoints,
                member.FabaoItemId, member.FabaoEnhancementLevel, member.MaxJindanMana,
                maxFabaoMana = FabaoRules.MaxMana(member.FabaoItemId, member.FabaoEnhancementLevel, gameData),
                jindanMana = live?.JindanMana ?? selfResources?.JindanMana ?? member.InitialJindanMana,
                fabaoMana = live?.FabaoMana ?? selfResources?.FabaoMana ?? member.InitialFabaoMana,
                summons = ToSummonsDto(live),
                shield = state.Shield,
                maxHitpoints = member.Stats.MaxHitpoints,
                maxManapoints = member.Stats.MaxManapoints,
                state.NextAttackAtSeconds, state.AttackCount,
                // 有效威胁：镜像基础值 ×(1+冻结面板增幅+镜像修正/战内 Buff 点数/100)。
                threat = CombatantState.ComputeEffectiveThreat(
                    state.Threat, member.Stats.ThreatBonusPoints,
                    state.ThreatBonusPoints, state.Buffs),
                pendingAbilityId, pendingActionDurationSeconds = pendingDuration,
                pendingActionKind = PendingActionKindOf(state),
                respawnAtSeconds = state.RespawnAtSeconds,
                // 读条已走完但策略条件未成立：等待复查时刻（null 表示未在等待）。
                respawnWaitingUntilSeconds = state.RespawnWaitingUntilSeconds,
                // 战内 Buff：战斗相位投波中实时快照；非战斗相位投跨波携带态
                // （本机位取 playerCarriedBuffs，盟友位取镜像 CombatBuffs）。
                buffs = expedition.Phase == CombatExpeditionPhase.Combat
                    ? ToCombatBuffsDto(state.Buffs)
                    : i == expedition.SelfIndex
                        ? ToExpeditionPlayerBuffsDto(expedition, playerCarriedBuffs, autoUseSlots, gameData)
                        : ToCombatBuffsDto(
                            ally?.CombatBuffs is { } allyCarry && hideConversionCarry
                                ? AttackConversionRules.WithoutConversion(allyCarry)
                                : ally?.CombatBuffs,
                            expedition.BattleElapsedSeconds),
                attributes,
                skills,
                equipment
            };
        }
        return result;

        static ExpeditionAllyState? FindAllyMirror(IReadOnlyList<ExpeditionAllyState>? allies, int memberIndex)
        {
            if (allies is null) return null;
            for (var i = 0; i < allies.Count; i++)
                if (allies[i].MemberIndex == memberIndex) return allies[i];
            return null;
        }

        /// <summary>本机位吟唱技能 ID：与远征导出同口径——挂起技能槽位反查冻结面板槽位能力。</summary>
        static string? PendingAbilityIdOf(ActionParticipantSnapshot member, CombatantSnapshot state)
            => state.PendingSkillIndex >= 0 && state.PendingSkillIndex < member.Skills.Count
                && member.Skills[state.PendingSkillIndex].Ability.TryGetProperty("id", out var idElement)
                ? idElement.GetString()
                : null;

        /// <summary>成员动作时长优先取排定值，未记录时用名义时长。</summary>
        static double PendingDurationOf(ActionParticipantSnapshot member, CombatantSnapshot state)
        {
            if (state.PendingActionDurationSeconds > 0) return state.PendingActionDurationSeconds;
            var actionSpeedPoints = member.Stats.ActionSpeedPoints
                + CombatantState.SumBuffEffect(state.Buffs, BuffEffectChannel.ActionSpeedPoints);
            if (state.PendingSkillIndex >= 0 && state.PendingSkillIndex < member.Skills.Count
                && member.Skills[state.PendingSkillIndex].Ability is { } ability
                && ability.TryGetProperty("castMilliseconds", out var castElement)
                && castElement.TryGetDouble(out var castMs) && castMs > 0)
                return castMs / 1000 * ActionSpeed(ReadDouble(ability, "cooldownMilliseconds"));
            var attackSpeedPoints = member.Stats.AttackSpeedPoints
                + CombatantState.SumBuffEffect(state.Buffs, BuffEffectChannel.AttackSpeedPoints);
            return member.Stats.AttackIntervalSeconds
                * PercentValue.Multiplier(attackSpeedPoints, PercentCurveMode.NonLinear) * ActionSpeed(0);

            double ActionSpeed(double cooldownMs) => PercentValue.Multiplier(
                CombatTraitRules.ResolveBattleActionSpeed(actionSpeedPoints, state.Traits.Ids, state.Traits.Levels, cooldownMs),
                PercentCurveMode.NonLinear);
        }
    }

    /// <summary>
    /// 按与战斗引擎完全一致的口径解析远征敌怪定义及基础参战面板（秘境动态等级 + 难度缩放；野外难度缩放 + 封魔阵削弱）。
    /// 供快照投影与实时战斗数值端点共用，保证单点真源。
    /// </summary>
    internal static (CombatMonsterDefinition? Definition, CombatantStats? Stats) ResolveExpeditionEnemyStats(
        string enemyId,
        GameDataCatalog? gameData,
        double monsterWeakenRatio,
        int difficulty,
        bool isDungeon,
        string? dungeonId,
        int maxPartyRealmLevel,
        bool challenge,
        string? tribulationPathId = null,
        int tribulationWave = 1,
        int? tribulationRealmLevel = null, PoJingTrial? poJing = null)
    {
        if (poJing is not null)
        {
            var enemyStats = poJing.EnemyStats();
            return (new CombatMonsterDefinition(enemyId, poJing.EnemyName, 1, poJing.Stage == PoJingTrial.XinMo ? 66 : 54,
                CombatMonsterRank.Boss, enemyStats, [], []), enemyStats);
        }
        if (gameData is not null
            && !string.IsNullOrEmpty(tribulationPathId)
            && Domain.Player.JindanRules.IsKnownPath(tribulationPathId)
            && Domain.Combat.JindanTribulationRules.TryGetCloudName(enemyId, out var cloudName))
        {
            var (cloudTemplate, _) = Domain.Combat.JindanTribulationRules.BuildCloudTemplate(
                tribulationPathId, tribulationWave, tribulationRealmLevel ?? maxPartyRealmLevel, gameData);
            var synth = new CombatMonsterDefinition(
                enemyId, cloudName, 1, tribulationRealmLevel ?? maxPartyRealmLevel,
                CombatMonsterRank.Boss, cloudTemplate.Stats, [], cloudTemplate.Skills ?? []);
            return (synth, cloudTemplate.Stats);
        }
        var definition = gameData is null
            ? null
            : (isDungeon && !string.IsNullOrEmpty(dungeonId) && gameData.Dungeons.TryGetValue(dungeonId, out var dungeonDef) && gameData.CombatMonsters.ContainsKey(enemyId)
                ? gameData.ResolveDungeonMonster(dungeonDef, enemyId, difficulty, maxPartyRealmLevel)
                : gameData.CombatMonsters.GetValueOrDefault(enemyId));
        if (definition is null)
            return (null, null);
        var scaledStats = isDungeon
            ? Domain.Combat.DungeonDifficultyRules.ScaleMonsterStats(definition.Stats, difficulty)
            : Domain.Combat.CombatDifficultyRules.ScaleMonsterStats(definition.Stats, difficulty);
        // 封魔阵类节点削弱随展示口径同步折减：秘境独立于野外节点建筑不适用削弱。
        var stats = isDungeon ? scaledStats : NodeBuildingRules.WeakenMonsterStats(scaledStats, monsterWeakenRatio);
        return (definition, CombatTraitRules.ApplySoloChallenge(stats, challenge));
    }

    private static object ToExpeditionEnemyDto(ExpeditionEnemyState enemy, GameDataCatalog? gameData, bool includeAttributes, Action? onAttributesProjected, double monsterWeakenRatio, int difficulty, bool isDungeon, string? dungeonId, int maxPartyRealmLevel, bool challenge, string? tribulationPathId = null, int tribulationWave = 1, int? tribulationRealmLevel = null, PoJingTrial? poJing = null)
    {
        var (definition, stats) = ResolveExpeditionEnemyStats(
            enemy.EnemyId, gameData, monsterWeakenRatio, difficulty, isDungeon, dungeonId, maxPartyRealmLevel, challenge,
            tribulationPathId, tribulationWave, tribulationRealmLevel, poJing);
        var found = definition is not null;
        JsonElement? visual = null;
        if (gameData is not null
            && gameData.Monsters.TryGetValue(enemy.EnemyId, out var raw)
            && raw.ValueKind == JsonValueKind.Object
            && raw.TryGetProperty("visual", out var visualElement)
            && visualElement.ValueKind == JsonValueKind.Object)
            visual = visualElement.Clone();
        var attributes = stats is not null && includeAttributes
            ? ToAttributesDto(CombatantState.ResolveDisplayStats(stats, enemy.State.Buffs,
                enemy.State.ThreatBonusPoints, enemy.State.BonusAbsorptionPoints))
            : null;
        if (attributes is not null) onAttributesProjected?.Invoke();
        return new
        {
            enemy.EnemyId,
            name = found ? definition!.Name : enemy.EnemyId,
            rank = !found ? "normal" : definition!.Rank switch
            {
                CombatMonsterRank.Elite => "elite",
                CombatMonsterRank.Boss => "boss",
                _ => "normal"
            },
            visual,
            enemy.State.Hitpoints, enemy.State.Manapoints,
            summons = ToSummonsDto(enemy.State),
            shield = enemy.State.Shield,
            enemy.State.NextAttackAtSeconds, enemy.State.AttackCount,
            // 有效威胁：镜像基础值 ×(1+配表面板增幅+镜像修正/战内 Buff 点数/100)。
            threat = CombatantState.ComputeEffectiveThreat(
                enemy.State.Threat, definition?.Stats.ThreatBonusPoints ?? 0,
                enemy.State.ThreatBonusPoints, enemy.State.Buffs),
            enemy.PendingAbilityId, enemy.PendingActionDurationSeconds,
            pendingActionKind = PendingActionKindOf(enemy.State),
            buffs = ToCombatBuffsDto(enemy.State.Buffs),
            // 血蓝条分母常驻：血/蓝当前值没有上限无法渲染进度条，两个标量属实时字段。
            maxHitpoints = stats?.MaxHitpoints,
            maxManapoints = stats?.MaxManapoints,
            attributes
        };
    }

    /// <summary>召唤物只投影实时战况，不递归暴露战斗快照或持有者配置。</summary>
    private static object[]? ToSummonsDto(CombatantSnapshot? owner) => owner?.Summons?.Select(s => new
    {
        s.Id, s.Name, s.SourceId, s.SideIndex, s.ExpiresAtSeconds,
        s.State.Hitpoints, s.Stats.MaxHitpoints, s.State.Manapoints, s.Stats.MaxManapoints, s.State.Shield,
        buffs = ToCombatBuffsDto(s.State.Buffs)
    }).ToArray();

    /// <summary>Buff 效果载荷投影：通道名（与配表键同名的稳定字符串）+ 每层基础值；无效果时为 null。</summary>
    public static object[]? ToBuffEffectsDto(IReadOnlyList<Domain.Combat.BuffEffect>? effects)
        => effects is null || effects.Count == 0
            ? null
            : effects.Select(effect => (object)new
            {
                channel = Domain.Combat.BuffEffectRegistry.ChannelName(effect.Channel),
                value = effect.Value
            }).ToArray();

    /// <summary>跨波双极只展示在拥有它的 PvE 行动：组队沿队首会话，单人沿该行私有携带态。</summary>
    internal static PlayerCombatBuffState? ProjectExpeditionCarry(
        CombatExpeditionState expedition, PlayerCombatBuffState? carried, bool currentParty)
    {
        var isDuel = expedition.Phase is CombatExpeditionPhase.DuelPending or CombatExpeditionPhase.Duel;
        if (carried is not null && (!currentParty || isDuel))
            carried = AttackConversionRules.WithoutConversion(carried);
        return !isDuel && expedition.SoloConversionCarry is { } local
            ? new((carried?.Buffs ?? []).Concat(local.Buffs).ToArray())
            : carried;
    }

    /// <summary>从波中快照或已归属到当前行动的携带态投影自身 Buff，HTTP 与 WebSocket 共用。</summary>
    internal static object[]? ToExpeditionPlayerBuffsDto(
        CombatExpeditionState expedition, PlayerCombatBuffState? carried,
        IReadOnlyList<AutoUseSlotState>? autoUseSlots, GameDataCatalog? gameData)
        => expedition.Phase switch
        {
            CombatExpeditionPhase.Combat => ToCombatBuffsDto(expedition.PlayerState?.Buffs),
            CombatExpeditionPhase.Duel => ToDuelPlayerBuffsDto(carried, autoUseSlots, gameData, expedition.BattleElapsedSeconds, expedition.Duel!),
            _ => ToCombatBuffsDto(carried, expedition.BattleElapsedSeconds)
        };

    /// <summary>战内 Buff 投影：名称、层数、战斗时钟到期时刻与效果通道随快照下发。</summary>
    internal static object[]? ToCombatBuffsDto(IReadOnlyList<CombatBuffState>? buffs)
    {
        if (buffs is null || buffs.Count == 0) return null;
        return buffs.Select(buff => (object)new
        {
            buff.BuffId, buff.Name, buff.Stacks,
            expiresAtSeconds = buff.ExpiresAtSeconds,
            effects = ToBuffEffectsDto(buff.Effects), buff.StatRatios
        }).ToArray();
    }

    /// <summary>跨波携带 Buff 投影：剩余秒数折算为冻结时钟基准上的到期时刻（expiresAt = battleElapsed + 剩余），
    /// 前端按同一 battleElapsed 反推后倒计时即剩余时长，与战斗相位 DTO 同构。</summary>
    internal static object[]? ToCombatBuffsDto(PlayerCombatBuffState? carried, double battleElapsedSeconds)
    {
        if (carried is null || carried.Buffs.Count == 0) return null;
        return carried.Buffs.Select(carry => (object)new
        {
            carry.BuffId, carry.Name, carry.Stacks,
            expiresAtSeconds = double.IsFinite(battleElapsedSeconds + carry.RemainingSeconds)
                ? battleElapsedSeconds + carry.RemainingSeconds : double.MaxValue,
            effects = ToBuffEffectsDto(carry.Effects), carry.StatRatios
        }).ToArray();
    }

    private static object[]? ToDuelPlayerBuffsDto(
        PlayerCombatBuffState? carried,
        IReadOnlyList<AutoUseSlotState>? autoUseSlots,
        GameDataCatalog? gameData,
        double battleElapsedSeconds, DuelPlaybackState duel)
    {
        List<object>? list = null;
        if (carried is { Buffs.Count: > 0 })
        {
            list = [];
            foreach (var carry in carried.Buffs)
            {
                list.Add(new
                {
                    carry.BuffId, carry.Name, carry.Stacks,
                    expiresAtSeconds = double.IsFinite(battleElapsedSeconds + carry.RemainingSeconds)
                        ? battleElapsedSeconds + carry.RemainingSeconds : double.MaxValue,
                    effects = ToBuffEffectsDto(carry.Effects), carry.StatRatios
                });
            }
        }
        if (autoUseSlots is { Count: > 0 } && gameData is not null && duel.SelfUnits is { } units)
        {
            var effectPoints = units[duel.SelfUnitIndex].Stats.ConsumableEffectPoints;
            for (var i = 0; i < autoUseSlots.Count; i++)
            {
                var slot = autoUseSlots[i];
                if (!slot.Enabled || slot.ItemId is null || slot.RemainingDurationSeconds <= 0
                    || slot.Group != AutoUseSlotState.SlotGroupGeneral
                    || slot.ActionType != Domain.GameData.AutoUseBar.Combat)
                    continue;
                if (!gameData.Items.TryGetValue(new ItemId(slot.ItemId), out var item)
                    || item.Consumable is not { IsContinuous: true, DurationSeconds: > 0, Durable: false }
                    || !gameData.RawItems.TryGetValue(item.Id.Value, out var rawItem)
                    || !rawItem.TryGetProperty("consumable", out var raw)
                    || !raw.TryGetProperty("buffs", out var buffs) || buffs.ValueKind != System.Text.Json.JsonValueKind.Array)
                    continue;
                list ??= [];
                foreach (var buff in buffs.EnumerateArray())
                {
                    var buffId = buff.GetProperty("buffId").GetString()!;
                    var effects = Domain.Combat.BuffEffectParser.ParseSustained(buff, effectPoints);
                    var buffName = buff.TryGetProperty("name", out var nameEl) && nameEl.ValueKind == System.Text.Json.JsonValueKind.String
                        ? nameEl.GetString()
                        : null;
                    list.Add(new
                    {
                        buffId,
                        name = buffName ?? buffId,
                        stacks = 1d,
                        expiresAtSeconds = battleElapsedSeconds + slot.RemainingDurationSeconds,
                        effects = ToBuffEffectsDto(effects),
                        statRatios = (IReadOnlyDictionary<string, double>?)null
                    });
                }
            }
        }
        return list is null || list.Count == 0 ? null : list.ToArray();
    }

    /// <summary>斗法回放白名单投影（原生支持 1v1 与 1~5v1~5）：对手资源与事件级 MP 快照常驻下发；属性面板与装配仅在观察目标命中对应下标时按需投影。</summary>
    private static object ToDuelPlaybackDto(DuelPlaybackState duel, int? inspectedEnemyIndex, int? inspectedAllyIndex, Action? onAttributesProjected = null)
    {
        var includeLeadOpponentAttributes = inspectedEnemyIndex == 0;
        var opponentAttributes = includeLeadOpponentAttributes
            ? ToAttributesDto(CombatantState.ResolveDisplayStats(duel.OpponentStats, null)) : null;
        var projected = opponentAttributes is not null;

        object[]? selfUnitsDto = null;
        if (duel.SelfUnits is { Count: > 0 } selfUnits)
        {
            selfUnitsDto = new object[selfUnits.Count];
            for (var i = 0; i < selfUnits.Count; i++)
            {
                var u = selfUnits[i];
                var inspectThis = inspectedAllyIndex == i;
                var attrs = inspectThis ? ToAttributesDto(CombatantState.ResolveDisplayStats(u.Stats, null)) : null;
                if (attrs is not null) projected = true;
                selfUnitsDto[i] = new
                {
                    u.PlayerId,
                    u.DisplayName,
                    u.Avatar,
                    u.Hitpoints,
                    u.Manapoints,
                    u.Shield,
                    maxHitpoints = u.Stats.MaxHitpoints,
                    maxManapoints = u.Stats.MaxManapoints,
                    attributes = attrs,
                    skills = inspectThis ? u.Skills : null,
                    equipment = inspectThis ? u.Equipment : null,
                    fabaoItemId = inspectThis ? u.FabaoItemId : null,
                    fabaoEnhancementLevel = inspectThis ? u.FabaoEnhancementLevel : (int?)null
                };
            }
        }

        object[]? opponentUnitsDto = null;
        if (duel.OpponentUnits is { Count: > 0 } opponentUnits)
        {
            opponentUnitsDto = new object[opponentUnits.Count];
            for (var i = 0; i < opponentUnits.Count; i++)
            {
                var u = opponentUnits[i];
                var inspectThis = inspectedEnemyIndex == i;
                var attrs = inspectThis ? ToAttributesDto(CombatantState.ResolveDisplayStats(u.Stats, null)) : null;
                if (attrs is not null) projected = true;
                opponentUnitsDto[i] = new
                {
                    u.PlayerId,
                    u.DisplayName,
                    u.Avatar,
                    u.Hitpoints,
                    u.Manapoints,
                    u.Shield,
                    maxHitpoints = u.Stats.MaxHitpoints,
                    maxManapoints = u.Stats.MaxManapoints,
                    attributes = attrs,
                    skills = inspectThis ? u.Skills : null,
                    equipment = inspectThis ? u.Equipment : null,
                    fabaoItemId = inspectThis ? u.FabaoItemId : null,
                    fabaoEnhancementLevel = inspectThis ? u.FabaoEnhancementLevel : (int?)null
                };
            }
        }

        if (projected) onAttributesProjected?.Invoke();
        return new
        {
            duel.DuelId,
            duel.OpponentPlayerId,
            duel.OpponentName,
            opponentAvatar = duel.OpponentAvatar,
            viewerOutcome = (byte)duel.ViewerOutcome,
            duel.DurationSeconds,
            duel.OpponentHitpoints,
            duel.OpponentManapoints,
            opponentShield = duel.OpponentUnits is { Count: > 0 } oppLead ? oppLead[0].Shield : 0d,
            // 镜像血蓝条分母：常驻标量（与敌怪 maxHitpoints/maxManapoints 同一取舍）。
            opponentMaxHitpoints = duel.OpponentStats.MaxHitpoints,
            opponentMaxManapoints = duel.OpponentStats.MaxManapoints,
            opponentAttributes,
            // 镜像功法槽与已穿戴装备与属性同帧一次性交付（撮合时冻结），前端按 duel:{对手名} 缓存。
            opponentSkills = includeLeadOpponentAttributes ? duel.OpponentSkills : null,
            opponentEquipment = includeLeadOpponentAttributes ? duel.OpponentEquipment : null,
            viewerIsInitiator = duel.ViewerIsInitiator,
            selfUnitIndex = duel.SelfUnitIndex,
            selfUnits = selfUnitsDto,
            opponentUnits = opponentUnitsDto,
            duel.Resolved,
            duel.Forfeited,
            events = duel.Events
                .Where(duelEvent => duelEvent.AbilityNameOverride != DuelScriptEvent.SustainedActivateMarker
                    && !(duelEvent.AbilityId is null
                        && duelEvent.AttackerIsInitiator == duelEvent.TargetIsInitiator
                        && duelEvent.AttackerUnitIndex == duelEvent.TargetUnitIndex
                        && duelEvent.Damage == 0))
                .Select(duelEvent => new
            {
                duelEvent.AtSeconds,
                duelEvent.ActionDurationSeconds,
                duelEvent.AttackerIsInitiator,
                duelEvent.TargetIsInitiator,
                duelEvent.AttackerUnitIndex,
                duelEvent.TargetUnitIndex,
                duelEvent.Damage,
                duelEvent.Hit,
                duelEvent.Critical,
                broken = duelEvent.Break,
                parried = duelEvent.Parried,
                duelEvent.TargetHitpointsAfter,
                duelEvent.AbilityId,
                duelEvent.Healing,
                duelEvent.AttackerManapointsAfter,
                duelEvent.TargetManapointsAfter,
                duelEvent.JindanManaAfter,
                duelEvent.FabaoManaAfter,
                duelEvent.AttackerShieldAfter,
                duelEvent.TargetShieldAfter
            }).ToArray()
        };
    }

    /// <summary>配表实例 → 世界节点静态投影索引缓存：catalog 为 DI 单例启动后不热更，弱引用表随实例回收自然失效。</summary>
    private static readonly ConditionalWeakTable<GameDataCatalog, WorldStaticProjectionIndex> s_worldProjections = new();

    /// <summary>单节点的静态投影：map/节点配置、生态清单、附近生灵、建筑与可建列表等纯配表派生内容。</summary>
    private sealed class WorldNodeStaticProjection
    {
        public required string MapId { get; init; }
        public required string? Name { get; init; }
        public required double? X { get; init; }
        public required double? Y { get; init; }
        public required double CultivationMultiplier { get; init; }
        public required string[] AvailableActionIds { get; init; }
        public required string[] EncounterIds { get; init; }
        public required string[] DungeonIds { get; init; }
        public required object[] Npcs { get; init; }
        public required object[] Buildings { get; init; }
        public required string[]? BuildableBuildingIds { get; init; }
        public required double MinBudget { get; init; }
        public required double MaxBudget { get; init; }
        public required double EliteInterval { get; init; }
        public required double BossInterval { get; init; }
        public required object[] Monsters { get; init; }
        public required object[] EliteEnemies { get; init; }
        public required object[] BossEnemies { get; init; }
    }

    /// <summary>整表节点静态投影索引：按 nodeId 首个出现者生效（与原线性扫描首个命中语义一致）。</summary>
    private sealed class WorldStaticProjectionIndex
    {
        public required IReadOnlyDictionary<string, WorldNodeStaticProjection> ByNodeId { get; init; }

        public static WorldStaticProjectionIndex Build(GameDataCatalog catalog)
        {
            var byNodeId = new Dictionary<string, WorldNodeStaticProjection>(StringComparer.Ordinal);
            if (catalog.Maps is null) return new WorldStaticProjectionIndex { ByNodeId = byNodeId };
            for (var i = 0; i < catalog.Maps.Count; i++)
            {
                var map = catalog.Maps[i];
                if (map.ValueKind != JsonValueKind.Object
                    || !map.TryGetProperty("nodes", out var nodes)
                    || nodes.ValueKind != JsonValueKind.Array)
                    continue;
                var mapId = ReadString(map, "id", "map.qingyun-mountains");
                foreach (var node in nodes.EnumerateArray())
                {
                    var nodeId = ReadString(node, "id");
                    if (string.IsNullOrEmpty(nodeId) || byNodeId.ContainsKey(nodeId)) continue;

                    // 节点生态：遭遇池弱引用解析出栖息生灵与危险度区间，供 NearbyPanel 直接消费。
                    var encounterIds = ReadStringArray(node, "encounterIds");
                    var nodeEncounters = encounterIds
                        .Select(id => catalog.Encounters.FirstOrDefault(e => e.ValueKind == JsonValueKind.Object && ReadString(e, "id") == id))
                        .Where(e => e.ValueKind == JsonValueKind.Object)
                        .ToArray();
                    var rawNormalIds = new List<string>();
                    var rawEliteIds = new List<string>();
                    var rawBossIds = new List<string>();
                    foreach (var e in nodeEncounters)
                    {
                        rawNormalIds.AddRange(ReadArray(e, "randomSpawns").Select(s => ReadString(s, "enemyId")));
                        rawNormalIds.AddRange(ReadStringArray(e, "normalEnemyIds"));
                        rawEliteIds.AddRange(ReadStringArray(e, "eliteEnemyIds"));
                        rawBossIds.AddRange(ReadStringArray(e, "bossEnemyIds"));
                    }

                    // 生灵排他分流：Boss 优先，其次精英，普通生灵严格排除精英/首领怪，避免同怪跨类别重复展示
                    var bossIds = rawBossIds.Where(id => !string.IsNullOrEmpty(id)).Distinct(StringComparer.Ordinal).ToArray();
                    var eliteIds = rawEliteIds.Where(id => !string.IsNullOrEmpty(id) && !bossIds.Contains(id, StringComparer.Ordinal))
                        .Distinct(StringComparer.Ordinal).ToArray();
                    var normalIds = rawNormalIds.Where(id => !string.IsNullOrEmpty(id)
                        && !bossIds.Contains(id, StringComparer.Ordinal)
                        && !eliteIds.Contains(id, StringComparer.Ordinal)
                        && (!catalog.Monsters.TryGetValue(id, out var m)
                            || (!string.Equals(ReadString(m, "rank", "normal"), "boss", StringComparison.OrdinalIgnoreCase)
                                && !string.Equals(ReadString(m, "rank", "normal"), "elite", StringComparison.OrdinalIgnoreCase))))
                        .Distinct(StringComparer.Ordinal).ToArray();

                    // 与原实现同构：空序列经 DefaultIfEmpty().Min/Max 得到 0，投影原样保留该边界值。
                    var minBudget = nodeEncounters.Select(e => ReadDouble(e, "minBudget", double.NaN))
                        .Where(double.IsFinite).DefaultIfEmpty().Min();
                    var maxBudget = nodeEncounters.Select(e => ReadDouble(e, "maxBudget", double.NaN))
                        .Where(double.IsFinite).DefaultIfEmpty().Max();

                    // 精英/Boss 周期：未指定时回退领域默认值（精英 5 场，Boss 20 场），杜绝 0 场出没
                    var eliteIntervals = nodeEncounters
                        .Select(e => ReadDouble(e, "battlesPerElite", ReadDouble(e, "eliteInterval", double.NaN)))
                        .Where(v => double.IsFinite(v) && v > 0)
                        .ToArray();
                    var eliteInterval = eliteIntervals.Length > 0 ? eliteIntervals.Min() : 5.0;

                    var bossIntervals = nodeEncounters
                        .Select(e => ReadDouble(e, "battlesPerBoss", ReadDouble(e, "bossInterval", double.NaN)))
                        .Where(v => double.IsFinite(v) && v > 0)
                        .ToArray();
                    var bossInterval = bossIntervals.Length > 0 ? bossIntervals.Min() : 20.0;

                    byNodeId[nodeId] = new WorldNodeStaticProjection
                    {
                        MapId = mapId,
                        // 与原 ReadString(node,"name",world.NodeId) 同构：缺字段/非字符串 → null 由消费方回退 NodeId；
                        // 字符串原值（含空串）原样保留。
                        Name = node.TryGetProperty("name", out var nameElement) && nameElement.ValueKind == JsonValueKind.String
                            ? nameElement.GetString()
                            : null,
                        // 与原 ReadDouble(node,"x/y",world.X/Y) 同构：缺失或无法解析 → null 由消费方回退；
                        // 非 Number 类型与原实现一致抛 InvalidOperationException。
                        X = node.TryGetProperty("x", out var xElement) && xElement.TryGetDouble(out var nx) ? nx : null,
                        Y = node.TryGetProperty("y", out var yElement) && yElement.TryGetDouble(out var ny) ? ny : null,
                        CultivationMultiplier = ReadDouble(node, "cultivationMultiplier", 1),
                        AvailableActionIds = ReadStringArray(node, "availableActionIds"),
                        EncounterIds = encounterIds,
                        DungeonIds = ReadStringArray(node, "dungeonIds"),
                        Npcs = ReadEntities(node, "npcs"),
                        Buildings = ReadEntities(node, "buildings"),
                        BuildableBuildingIds = Domain.World.NodeBuildingRules.ResolveBuildableIds(node, catalog.Buildings ?? new Dictionary<string, BuildingDefinition>(StringComparer.Ordinal))
                            ?.OrderBy(value => value, StringComparer.Ordinal).ToArray(),
                        MinBudget = minBudget,
                        MaxBudget = maxBudget,
                        EliteInterval = eliteInterval,
                        BossInterval = bossInterval,
                        Monsters = normalIds.Select(id => ToNearbyMonster(catalog, id)).Where(m => m is not null).ToArray()!,
                        EliteEnemies = eliteIds.Select(id => ToNearbyMonster(catalog, id)).Where(m => m is not null).ToArray()!,
                        BossEnemies = bossIds.Select(id => ToNearbyMonster(catalog, id)).Where(m => m is not null).ToArray()!
                    };
                }
            }
            return new WorldStaticProjectionIndex { ByNodeId = byNodeId };
        }
    }

    private static object ToYuanshenSection(PlayerAggregateState unit, GameDataCatalog? data) => new
    {
        world = ToWorldSection(unit.World, data),
        combat = SectionPayload(unit, PlayerSectionKind.Combat, data, null),
        actionQueue = SectionPayload(unit, PlayerSectionKind.ActionQueue, data, null),
        loadout = SectionPayload(unit, PlayerSectionKind.Loadout, data, null),
        settings = SectionPayload(unit, PlayerSectionKind.Settings, data, null),
        buffs = SectionPayload(unit, PlayerSectionKind.Buffs, data, null)
    };

    private static object ToWorldSection(PlayerWorldStateDocument world, GameDataCatalog? gameData, object? yuanshen = null)
    {
        // 静态投影按配表实例缓存：不再逐次扫描整张地图；动态字段（位置/边进度/在建建筑）仍按当前状态投影。
        var worldIndex = gameData is null
            ? null
            : s_worldProjections.GetValue(gameData, static catalog => WorldStaticProjectionIndex.Build(catalog));
        var isZongmen = Domain.World.ZongmenRules.TryResidenceId(world.NodeId, out _);
        var isDongfu = Domain.World.DongfuRules.TryResidenceId(world.NodeId, out _);
        var residence = isZongmen || isDongfu;
        var effectiveAnchorNodeId = world.EffectiveWorldNodeId;
        var projection = worldIndex?.ByNodeId.GetValueOrDefault(effectiveAnchorNodeId ?? string.Empty);

        var residenceMapId = residence && projection is null && worldIndex is not null
            ? worldIndex.ByNodeId.Values.FirstOrDefault(node =>
                    node.X is { } anchorX && node.Y is { } anchorY
                    && ((isZongmen && Domain.World.ZongmenRules.ResidenceCoordinates(anchorX, anchorY) == (world.X, world.Y))
                        || (isDongfu && Domain.World.DongfuRules.ResidenceCoordinates(anchorX, anchorY) == (world.X, world.Y))))?.MapId
            : null;
        var edgeId = world.EdgeId;
        var edgeProgress = world.EdgeProgress;
        var onEdge = !string.IsNullOrWhiteSpace(edgeId);
        var x = onEdge || residence ? world.X : projection?.X ?? world.X;
        var y = onEdge || residence ? world.Y : projection?.Y ?? world.Y;
        var nowUnixSeconds = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() / 1000d;
        // 拥挤使用快照按 buildingId 建索引：与建筑投影同节拍下发，缺失条目按零拥挤展示。
        var usageIndex = world.NodeBuildingUsages?.ToDictionary(
            usage => usage.BuildingId, StringComparer.Ordinal);
        // 同锚点灵田合并池：仅在锚点匹配且未在赶路边上时透传，供历练页展示灵田采集项与实时剩余存量。
        var activeLingtianPools = !onEdge
            && world.LingtianPools is { Count: > 0 }
            && string.Equals(world.LingtianPoolAnchorNodeId, effectiveAnchorNodeId, StringComparison.Ordinal)
                ? world.LingtianPools
                : Array.Empty<Domain.World.PlayerLingtianPoolState>();
        var availableActions = onEdge || projection is null
            ? Array.Empty<string>()
            : activeLingtianPools.Count == 0
                ? projection.AvailableActionIds
                : projection.AvailableActionIds
                    .Concat(activeLingtianPools.Select(p => p.ActionId))
                    .Distinct(StringComparer.Ordinal)
                    .ToArray();
        return new
        {
            yuanshen,
            mapId = projection?.MapId ?? residenceMapId ?? "map.qingyun-mountains",
            nodeId = onEdge ? null : world.NodeId,
            anchorNodeId = onEdge || !residence ? null : effectiveAnchorNodeId,
            residenceKind = onEdge ? null : isZongmen ? "zongmen" : isDongfu ? "dongfu" : null,
            edgeId,
            edgeProgress,
            x,
            y,
            locationName = onEdge ? "旅途中" : isDongfu ? "个人洞府" : isZongmen ? "宗门驻地" : projection?.Name ?? world.NodeId,
            cultivationMultiplier = projection?.CultivationMultiplier ?? 1d,
            // 当前三域同锚点叠加后的生效建筑效果汇总：大地图 + max(宗门, 洞府)。
            buildingEffects = new
            {
                explorationSpeedRatio = world.EffectiveNodeBuildingEffects.ExplorationSpeedRatio,
                explorationOutputRatio = world.EffectiveNodeBuildingEffects.ExplorationOutputRatio,
                alchemySpeedRatio = world.EffectiveNodeBuildingEffects.AlchemySpeedRatio,
                alchemyOutputRatio = world.EffectiveNodeBuildingEffects.AlchemyOutputRatio,
                cultivationOutputRatio = world.EffectiveNodeBuildingEffects.CultivationOutputRatio,
                gatheringSpeedRatio = world.EffectiveNodeBuildingEffects.GatheringSpeedRatio,
                miningSpeedRatio = world.EffectiveNodeBuildingEffects.MiningSpeedRatio,
                forgingSpeedRatio = world.EffectiveNodeBuildingEffects.ForgingSpeedRatio,
                talismanSpeedRatio = world.EffectiveNodeBuildingEffects.TalismanSpeedRatio,
                formationSpeedRatio = world.EffectiveNodeBuildingEffects.FormationSpeedRatio,
                enhancementSpeedRatio = world.EffectiveNodeBuildingEffects.EnhancementSpeedRatio,
                combatHitpointRegen = world.EffectiveNodeBuildingEffects.CombatHitpointRegen,
                combatManapointRegen = world.EffectiveNodeBuildingEffects.CombatManapointRegen,
                combatDamageReductionRatio = world.EffectiveNodeBuildingEffects.CombatDamageReductionRatio,
                monsterWeakenRatio = world.EffectiveNodeBuildingEffects.MonsterWeakenRatio,
            },
            availableActionIds = availableActions,
            encounterIds = onEdge || projection is null ? Array.Empty<string>() : projection.EncounterIds,
            dungeonIds = onEdge || projection is null ? Array.Empty<string>() : projection.DungeonIds,
            npcs = onEdge || projection is null ? Array.Empty<object>() : projection.Npcs,
            buildings = onEdge || projection is null ? Array.Empty<object>() : projection.Buildings,
            // 节点可建列表：驻地按宗门/洞府专属集合下发（均含灵田，洞府不含宗门大殿）；公共节点按配表解析（排除大殿与灵田）。
            buildableBuildingIds = onEdge
                ? null
                : residence && gameData is not null
                    ? Domain.World.NodeBuildingRules.ResolveResidenceBuildableIds(world.NodeId ?? string.Empty, gameData.Buildings)
                        .OrderBy(value => value, StringComparer.Ordinal).ToArray()
                    : projection?.BuildableBuildingIds,
            // 节点公共建筑：物理所在节点的建筑清单，保证人站哪儿就给哪儿建造/升级/投料。
            nodeBuildings = onEdge
                ? Array.Empty<object>()
                : (world.NodeBuildings ?? [])
                    .Select(entry => ToNodeBuilding(gameData, entry, nowUnixSeconds, usageIndex, world.NodeId))
                    .Where(entry => entry is not null)
                    .ToArray(),
            lingtianPools = activeLingtianPools
                .Select(pool =>
                {
                    var (adv, dFloor, zFloor, totalFloor) = pool.ResolveAt(nowUnixSeconds);
                    return new
                    {
                        actionId = adv.ActionId,
                        itemId = adv.ItemId,
                        dongfuStock = dFloor,
                        dongfuCapacity = adv.DongfuCapacity,
                        dongfuHourlyRecovery = adv.DongfuHourlyRecovery,
                        zongmenStock = zFloor,
                        zongmenCapacity = adv.ZongmenCapacity,
                        zongmenHourlyRecovery = adv.ZongmenHourlyRecovery,
                        totalStock = totalFloor,
                        totalCapacity = adv.DongfuCapacity + adv.ZongmenCapacity,
                        totalHourlyRecovery = adv.DongfuHourlyRecovery + adv.ZongmenHourlyRecovery
                    };
                })
                .ToArray(),
            minBudget = projection?.MinBudget ?? 0.0,
            maxBudget = projection?.MaxBudget ?? 0.0,
            eliteInterval = projection is not null && projection.EliteInterval > 0 ? projection.EliteInterval : 5.0,
            bossInterval = projection is not null && projection.BossInterval > 0 ? projection.BossInterval : 20.0,
            monsters = projection?.Monsters ?? [],
            eliteEnemies = projection?.EliteEnemies ?? [],
            bossEnemies = projection?.BossEnemies ?? [],
            teleportAnchorSlots = Domain.World.MingshiRules.ResolveUnlockedSlots(),
            teleportAnchors = (world.TeleportAnchors ?? [])
                .OrderBy(static anchor => anchor.SlotIndex)
                .Select(anchor => new
                {
                    slotIndex = anchor.SlotIndex,
                    nodeId = anchor.NodeId,
                    nodeName = worldIndex?.ByNodeId.GetValueOrDefault(anchor.NodeId)?.Name ?? anchor.NodeId,
                    inscribedAtUnixSeconds = anchor.InscribedAtUnixSeconds,
                    label = anchor.Label
                })
                .ToArray(),
            mingshiCooldownUntilUnixSeconds = world.MingshiTeleportCooldownUntilUnixSeconds
        };
    }

    /// <summary>
    /// 把节点公共建筑记录投影为附近面板消费的建筑 DTO：
    /// 含等级、建造中目标等级、双进度（材料/时间）与逐项材料需求-已交明细；配表缺失的定义直接丢弃。
    /// </summary>
    private static object? ToNodeBuilding(GameDataCatalog? gameData, Domain.World.NodeBuildingState state,
        double nowUnixSeconds, IReadOnlyDictionary<string, Domain.World.NodeBuildingUsage>? usageIndex, string? nodeId)
    {
        if (gameData is null || !gameData.Buildings.TryGetValue(state.BuildingId, out var definition)) return null;
        var required = state.TargetLevel > 0
            ? Domain.World.NodeBuildingRules.RequiredMaterials(definition, state.TargetLevel, nodeId)
            : new Dictionary<string, double>(StringComparer.Ordinal);
        var materialProgress = Domain.World.NodeBuildingRules.MaterialFraction(state, definition, nodeId);
        var effectiveElapsedSeconds = Domain.World.NodeBuildingRules.EffectiveElapsedSeconds(state, definition, nowUnixSeconds, nodeId);
        var requiredSeconds = state.TargetLevel > 0 ? Domain.World.NodeBuildingRules.RequiredBuildSeconds(state.TargetLevel) : 0;
        // 工期条显示有效工时比例：材料不足时工程停滞，封顶于材料进度。
        var timeProgress = requiredSeconds > 0 ? Math.Clamp(effectiveElapsedSeconds / requiredSeconds, 0, 1) : 1d;
        var level = Domain.World.NodeBuildingRules.EffectiveLevel(state, definition, nowUnixSeconds, nodeId);
        // 拥挤快照缺失（旧投影/未刷新）按零人数满效口径展示，不产生误导性超载提示。
        var usage = usageIndex?.GetValueOrDefault(state.BuildingId);
        return new
        {
            entityId = definition.Id,
            name = definition.Name,
            kind = "building",
            description = definition.Description,
            effect = definition.Effect,
            group = definition.Group,
            level,
            targetLevel = state.TargetLevel,
            buildProgress = Domain.World.NodeBuildingRules.BuildProgress(state, definition, nowUnixSeconds, nodeId),
            materialProgress,
            timeProgress,
            activeUsers = usage?.ActiveUsers ?? 0,
            capacity = usage?.Capacity ?? Domain.World.NodeBuildingRules.CrowdCapacity(level, nodeId),
            efficiency = usage?.Efficiency ?? 1d,
            requiredSeconds,
            elapsedSeconds = effectiveElapsedSeconds,
            materials = required
                .OrderBy(pair => pair.Key, StringComparer.Ordinal)
                .Select(pair => (object)new
                {
                    itemId = pair.Key,
                    required = pair.Value,
                    contributed = Math.Min(pair.Value, state.ContributedMaterials?.GetValueOrDefault(pair.Key) ?? 0)
                })
                .ToArray()
        };
    }

    /// <summary>把怪物配表条目投影为 NearbyPanel 消费的附近生灵 DTO。</summary>
    private static object? ToNearbyMonster(GameDataCatalog? gameData, string id)
    {
        if (gameData is null || string.IsNullOrWhiteSpace(id)
            || !gameData.Monsters.TryGetValue(id, out var monster)
            || monster.ValueKind != JsonValueKind.Object)
            return null;
        gameData.CombatMonsters.TryGetValue(id, out var def);
        var visual = monster.TryGetProperty("visual", out var v) && v.ValueKind == JsonValueKind.Object ? v : default;
        var monsterLevel = def?.Level ?? ReadDouble(monster, "level", 1);
        var monsterRank = ReadString(monster, "rank", "normal");
        var drops = ReadArray(monster, "dropTable")
            .Select(d => new
            {
                itemId = ReadString(d, "itemId"),
                dropChance = ReadDouble(d, "dropChance", 0),
                minQuantity = ReadDouble(d, "minQuantity", 0),
                maxQuantity = ReadDouble(d, "maxQuantity", 0)
            })
            .Where(d => d.itemId.Length > 0)
            .Cast<object>()
            .ToList();
        var rareChance = StorageBagDropRules.CalculateDropChance(monsterLevel, monsterRank);
        if (rareChance > 0)
        {
            drops.Add(new
            {
                itemId = StorageBagDropRules.ResolveStorageBagItemId(monsterLevel).Value,
                dropChance = rareChance,
                minQuantity = 1.0,
                maxQuantity = 1.0
            });
        }
        return new
        {
            monsterId = id,
            name = ReadString(monster, "name", id),
            level = monsterLevel,
            tier = gameData.BaseAttributes?.TierAt(monsterLevel) ?? 1,
            rank = monsterRank,
            budgetCost = ReadDouble(monster, "budgetCost", 1),
            maxHitpoints = def?.Stats.MaxHitpoints ?? 0,
            physicalAttack = def?.Stats.AttackPower ?? 0,
            armor = def?.Stats.Defense ?? 0,
            drops = drops.ToArray(),
            visualSource = visual.ValueKind == JsonValueKind.Object ? ReadString(visual, "source") : null,
            visualRenderer = visual.ValueKind == JsonValueKind.Object ? ReadString(visual, "renderer") : null
        };
    }

    private static JsonElement[] ReadArray(JsonElement value, string property) => value.ValueKind == JsonValueKind.Object && value.TryGetProperty(property, out var child) && child.ValueKind == JsonValueKind.Array
        ? child.EnumerateArray().Select(item => item.Clone()).ToArray() : [];

    private static object[] ReadEntities(JsonElement value, string property)
    {
        if (value.ValueKind != JsonValueKind.Object || !value.TryGetProperty(property, out var child) || child.ValueKind != JsonValueKind.Array)
            return [];
        var count = child.GetArrayLength();
        if (count == 0) return [];
        var result = new object[count];
        var i = 0;
        foreach (var entity in child.EnumerateArray())
        {
            result[i++] = new
            {
                entityId = ReadString(entity, "id"),
                name = ReadString(entity, "name"),
                kind = ReadString(entity, "kind", "building"),
                description = ReadString(entity, "description"),
                effect = ReadString(entity, "effect")
            };
        }
        return result;
    }

    private static string[] ReadStringArray(JsonElement value, string property)
    {
        if (value.ValueKind != JsonValueKind.Object || !value.TryGetProperty(property, out var child) || child.ValueKind != JsonValueKind.Array)
            return [];
        var count = child.GetArrayLength();
        if (count == 0) return [];
        var list = new List<string>(count);
        foreach (var item in child.EnumerateArray())
        {
            var str = item.GetString();
            if (!string.IsNullOrEmpty(str)) list.Add(str);
        }
        return list.ToArray();
    }

    private static string ReadString(JsonElement value, string property, string fallback = "") => value.ValueKind == JsonValueKind.Object && value.TryGetProperty(property, out var child) && child.ValueKind == JsonValueKind.String ? child.GetString() ?? fallback : fallback;
    private static double ReadDouble(JsonElement value, string property, double fallback = 0) => value.ValueKind == JsonValueKind.Object && value.TryGetProperty(property, out var child) && child.TryGetDouble(out var parsed) ? parsed : fallback;
    private static double? ReadDoubleNullable(JsonElement value, string property) => value.ValueKind == JsonValueKind.Object && value.TryGetProperty(property, out var child) && child.TryGetDouble(out var parsed) ? parsed : null;
}

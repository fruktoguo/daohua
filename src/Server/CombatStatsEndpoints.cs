using System.Security.Claims;
using Domain.Combat;
using Domain.Common;
using Domain.GameData;
using Domain.Persistence;
using Domain.Player;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Routing;
using Server.Clean;

namespace Server;

/// <summary>
/// 玩家与战内实时参战单位属性按需读取端点（总纲 §7.9.5）：
/// 返回指定目标的基础/外部面板与战斗中折叠全部生效 Buff 后的实时属性终值，不额外占用 WebSocket 快照带宽。
/// </summary>
public static class CombatStatsEndpoints
{
    /// <summary>在已鉴权的 <c>/api/v1/players</c> 路由组上挂载 <c>GET /{playerId}/combat-stats</c>。</summary>
    public static void Map(RouteGroupBuilder players)
    {
        players.MapGet("/{playerId:guid}/combat-stats", async (
            Guid playerId,
            string? side,
            int? index,
            ClaimsPrincipal user,
            HttpContext context,
            IPlayerRuntime runtime,
            GameDataCatalog gameData,
            CancellationToken ct,
            [FromServices] IPlayerStateRepository? sections = null) =>
        {
            context.Response.Headers.CacheControl = "no-store";
            if (!Guid.TryParse(user.FindFirstValue("player_id"), out var current) || current != playerId)
                return Results.Forbid();

            var normalizedSide = string.IsNullOrWhiteSpace(side)
                ? "self"
                : side.Trim().ToLowerInvariant();
            if (normalizedSide is not ("self" or "ally" or "enemy"))
                return Results.BadRequest(new { code = "INVALID_SIDE", message = "side 仅支持 self、ally 或 enemy。" });

            var unitIndex = index ?? 0;
            if (unitIndex < 0)
                return Results.BadRequest(new { code = "INVALID_INDEX", message = "index 不能为负数。" });

            var snapshot = runtime.TryGetLoaded(playerId);
            if (snapshot is null)
            {
                if (sections is not null)
                {
                    var bundle = await sections.LoadAsync(playerId, ct);
                    if (bundle is null) return Results.NotFound();
                    var decodedState = bundle.Head.StateVersion > 0 || bundle.Sections.Count > 0
                        ? SectionCodec.DecodeAggregate(bundle)
                        : PlayerAggregate.Create(
                            new PlayerId(playerId),
                            new AccountId(bundle.Identity.AccountId),
                            bundle.Identity.DisplayName,
                            bundle.Identity.CreatedAt,
                            gameData.Fingerprint).ExportState();
                    snapshot = new PlayerRuntimeSnapshot(
                        playerId,
                        bundle.Identity.AccountId.ToString("D"),
                        bundle.Identity.DisplayName,
                        bundle.Head.StateVersion,
                        decodedState.LastSimulatedAt,
                        decodedState,
                        decodedState.Actions.Count,
                        []);
                }
                else
                {
                    snapshot = await runtime.LoadAsync(playerId, ct);
                }
            }
            var payload = BuildPayload(snapshot, gameData, normalizedSide, unitIndex);
            return payload is null
                ? Results.NotFound(new { code = "COMBAT_UNIT_NOT_FOUND", message = "目标战斗单位当前不在场。" })
                : Results.Ok(payload);
        }).RequireRateLimiting("command");
    }

    /// <summary>
    /// 按与战斗引擎及快照映射完全一致的口径构造目标单位的基础属性与战内实时属性载荷。
    /// <para><c>side="self"</c> 恒有返回；<c>ally</c>/<c>enemy</c> 在目标不在场或下标越界时返回 null。</para>
    /// </summary>
    internal static object? BuildPayload(
        PlayerRuntimeSnapshot snapshot,
        GameDataCatalog gameData,
        string side,
        int index)
    {
        var state = snapshot.State;
        var headAction = state.Actions.Count > 0 ? state.Actions[0] : null;
        var expedition = headAction?.Expedition;
        var spec = headAction?.Participation?.Spec;
        var phase = expedition is null ? null : ProtocolSnapshotMapper.MapExpeditionPhase(expedition.Phase);
        var inCombatPhase = expedition is { Phase: CombatExpeditionPhase.Combat };
        var battleElapsedSeconds = expedition?.BattleElapsedSeconds ?? 0d;
        var serverTimeUnixMilliseconds = snapshot.LastSimulatedAt.ToUnixTimeMilliseconds();

        return side switch
        {
            "self" => BuildSelfPayload(state, expedition, spec, gameData, inCombatPhase, phase, battleElapsedSeconds, serverTimeUnixMilliseconds),
            "ally" => BuildAllyPayload(state, expedition, spec, gameData, index, inCombatPhase, phase, battleElapsedSeconds, serverTimeUnixMilliseconds),
            "enemy" => BuildEnemyPayload(state, headAction, expedition, spec, gameData, index, inCombatPhase, phase, battleElapsedSeconds, serverTimeUnixMilliseconds),
            _ => null
        };
    }

    private static object BuildSelfPayload(
        PlayerAggregateState state,
        CombatExpeditionState? expedition,
        ActionParticipationSpec? spec,
        GameDataCatalog gameData,
        bool inCombatPhase,
        string? phase,
        double battleElapsedSeconds,
        long serverTimeUnixMilliseconds)
    {
        var outOfCombat = PlayerAttributeResolver.Resolve(state, gameData);
        var baseDto = ProtocolSnapshotMapper.ToAttributesDto(outOfCombat);

        if (inCombatPhase && expedition is not null)
        {
            // 组队讨伐中本机实际参战面板为开打定格的共享剧本输入；单人战斗为本场定格特质的实时入战面板。
            if (spec is not null && expedition.SelfIndex >= 0 && expedition.SelfIndex < spec.Members.Count)
            {
                var member = spec.Members[expedition.SelfIndex];
                var liveState = expedition.PlayerState;
                var effectiveStats = CombatantState.ResolveDisplayStats(
                    member.Stats,
                    liveState?.Buffs,
                    liveState?.ThreatBonusPoints ?? 0,
                    liveState?.BonusAbsorptionPoints ?? 0);
                var effectiveThreat = CombatantState.ComputeEffectiveThreat(
                    expedition.PlayerThreat,
                    member.Stats.ThreatBonusPoints,
                    liveState?.ThreatBonusPoints ?? 0,
                    liveState?.Buffs);
                return new
                {
                    side = "self",
                    index = expedition.SelfIndex,
                    inCombat = true,
                    phase,
                    battleElapsedSeconds,
                    serverTimeUnixMilliseconds,
                    unit = new
                    {
                        name = state.DisplayName,
                        playerId = state.PlayerId.Value,
                        enemyId = (string?)null,
                        hitpoints = expedition.PlayerHitpoints,
                        maxHitpoints = member.Stats.MaxHitpoints,
                        manapoints = expedition.PlayerManapoints,
                        maxManapoints = member.Stats.MaxManapoints,
                        shield = liveState?.Shield ?? 0d,
                        effectiveThreat
                    },
                    baseAttributes = baseDto,
                    effectiveAttributes = ProtocolSnapshotMapper.ToAttributesDto(
                        effectiveStats,
                        cultivationExpBonusPoints: outOfCombat.CultivationExpBonusPoints,
                        combatExpBonusPoints: outOfCombat.CombatExpBonusPoints),
                    buffs = ProtocolSnapshotMapper.ToCombatBuffsDto(liveState?.Buffs)
                };
            }

            var liveSelf = expedition.PlayerState;
            var combatBase = liveSelf is not null
                ? PlayerAttributeResolver.ResolveForCombat(state, gameData, liveSelf.Traits)
                : outOfCombat;
            var combatBaseStats = combatBase.ToCombatant(state.Progression.CombatExperience);
            var soloEffective = CombatantState.ResolveDisplayStats(
                combatBaseStats,
                liveSelf?.Buffs,
                liveSelf?.ThreatBonusPoints ?? 0,
                liveSelf?.BonusAbsorptionPoints ?? 0);
            var soloEffectiveThreat = CombatantState.ComputeEffectiveThreat(
                expedition.PlayerThreat,
                combatBase.ThreatBonusPoints,
                liveSelf?.ThreatBonusPoints ?? 0,
                liveSelf?.Buffs);
            return new
            {
                side = "self",
                index = 0,
                inCombat = true,
                phase,
                battleElapsedSeconds,
                serverTimeUnixMilliseconds,
                unit = new
                {
                    name = state.DisplayName,
                    playerId = state.PlayerId.Value,
                    enemyId = (string?)null,
                    hitpoints = expedition.PlayerHitpoints,
                    maxHitpoints = combatBase.MaxHitpoints,
                    manapoints = expedition.PlayerManapoints,
                    maxManapoints = combatBase.MaxManapoints,
                    shield = liveSelf?.Shield ?? 0d,
                    effectiveThreat = soloEffectiveThreat
                },
                baseAttributes = baseDto,
                effectiveAttributes = ProtocolSnapshotMapper.ToAttributesDto(
                    soloEffective,
                    cultivationExpBonusPoints: combatBase.CultivationExpBonusPoints,
                    combatExpBonusPoints: combatBase.CombatExpBonusPoints),
                buffs = ProtocolSnapshotMapper.ToCombatBuffsDto(liveSelf?.Buffs)
            };
        }

        // 非战斗交锋相位：返回外部固定面板（与 ToCombatSection 脱战投影口径完全一致）。
        var carriedThreat = state.Combat.Buffs.SumThreatPoints();
        var nonCombatEffective = carriedThreat == 0
            ? baseDto
            : ProtocolSnapshotMapper.ToAttributesDto(outOfCombat, carriedThreat);
        return new
        {
            side = "self",
            index = 0,
            inCombat = false,
            phase,
            battleElapsedSeconds,
            serverTimeUnixMilliseconds,
            unit = new
            {
                name = state.DisplayName,
                playerId = state.PlayerId.Value,
                enemyId = (string?)null,
                hitpoints = Math.Min(state.Combat.Hitpoints, outOfCombat.MaxHitpoints),
                maxHitpoints = outOfCombat.MaxHitpoints,
                manapoints = Math.Min(state.Combat.Manapoints, outOfCombat.MaxManapoints),
                maxManapoints = outOfCombat.MaxManapoints,
                shield = 0d,
                effectiveThreat = 0d
            },
            baseAttributes = baseDto,
            effectiveAttributes = nonCombatEffective,
            buffs = expedition is not null
                ? ProtocolSnapshotMapper.ToExpeditionPlayerBuffsDto(expedition,
                    ProtocolSnapshotMapper.ProjectExpeditionCarry(expedition, state.Combat.Buffs, spec is not null),
                    state.Settings.AutoUseSlots, gameData)
                : null
        };
    }

    private static object? BuildAllyPayload(
        PlayerAggregateState state,
        CombatExpeditionState? expedition,
        ActionParticipationSpec? spec,
        GameDataCatalog gameData,
        int memberIndex,
        bool inCombatPhase,
        string? phase,
        double battleElapsedSeconds,
        long serverTimeUnixMilliseconds)
    {
        if (expedition is null || spec is null || memberIndex < 0 || memberIndex >= spec.Members.Count)
            return null;

        var member = spec.Members[memberIndex];
        var isSelf = memberIndex == expedition.SelfIndex;
        ExpeditionAllyState? allyMirror = null;
        if (!isSelf && expedition.Allies is not null)
        {
            for (var i = 0; i < expedition.Allies.Count; i++)
            {
                if (expedition.Allies[i].MemberIndex == memberIndex)
                {
                    allyMirror = expedition.Allies[i];
                    break;
                }
            }
        }

        var unitSnapshot = isSelf
            ? expedition.PlayerState ?? new CombatantSnapshot(
                expedition.PlayerHitpoints, expedition.PlayerManapoints,
                expedition.PlayerNextAttackAtSeconds, expedition.PlayerAttackCount, expedition.PlayerThreat,
                RespawnAtSeconds: expedition.PlayerRespawnAtSeconds)
            : allyMirror?.State ?? new CombatantSnapshot(member.InitialHitpoints, member.InitialManapoints, 0, 0, 0);

        double cultivationExpBonusPoints = 0;
        double combatExpBonusPoints = 0;
        if (isSelf)
        {
            var selfOutOfCombat = PlayerAttributeResolver.Resolve(state, gameData);
            cultivationExpBonusPoints = selfOutOfCombat.CultivationExpBonusPoints;
            combatExpBonusPoints = selfOutOfCombat.CombatExpBonusPoints;
        }

        var baseDto = ProtocolSnapshotMapper.ToAttributesDto(
            member.Stats,
            cultivationExpBonusPoints: cultivationExpBonusPoints,
            combatExpBonusPoints: combatExpBonusPoints);

        if (inCombatPhase)
        {
            var effectiveStats = CombatantState.ResolveDisplayStats(
                member.Stats,
                unitSnapshot.Buffs,
                unitSnapshot.ThreatBonusPoints,
                unitSnapshot.BonusAbsorptionPoints);
            var effectiveThreat = CombatantState.ComputeEffectiveThreat(
                unitSnapshot.Threat,
                member.Stats.ThreatBonusPoints,
                unitSnapshot.ThreatBonusPoints,
                unitSnapshot.Buffs);
            return new
            {
                side = "ally",
                index = memberIndex,
                inCombat = true,
                phase,
                battleElapsedSeconds,
                serverTimeUnixMilliseconds,
                unit = new
                {
                    name = member.DisplayName,
                    playerId = member.PlayerId,
                    enemyId = (string?)null,
                    hitpoints = unitSnapshot.Hitpoints,
                    maxHitpoints = member.Stats.MaxHitpoints,
                    manapoints = unitSnapshot.Manapoints,
                    maxManapoints = member.Stats.MaxManapoints,
                    shield = unitSnapshot.Shield,
                    effectiveThreat
                },
                baseAttributes = baseDto,
                effectiveAttributes = ProtocolSnapshotMapper.ToAttributesDto(
                    effectiveStats,
                    cultivationExpBonusPoints: cultivationExpBonusPoints,
                    combatExpBonusPoints: combatExpBonusPoints),
                buffs = ProtocolSnapshotMapper.ToCombatBuffsDto(unitSnapshot.Buffs)
            };
        }

        var isQueueHead = state.Actions.Count > 0 && ReferenceEquals(expedition, state.Actions[0].Expedition);
        var hideConversionCarry = !isQueueHead
            || expedition.Phase is CombatExpeditionPhase.DuelPending or CombatExpeditionPhase.Duel;
        var carried = isSelf
            ? ProtocolSnapshotMapper.ProjectExpeditionCarry(expedition, state.Combat.Buffs, isQueueHead)
            : (allyMirror?.CombatBuffs is { } allyCarry && hideConversionCarry
                ? AttackConversionRules.WithoutConversion(allyCarry)
                : allyMirror?.CombatBuffs);
        var carriedThreat = carried?.SumThreatPoints() ?? 0;
        return new
        {
            side = "ally",
            index = memberIndex,
            inCombat = false,
            phase,
            battleElapsedSeconds,
            serverTimeUnixMilliseconds,
            unit = new
            {
                name = member.DisplayName,
                playerId = member.PlayerId,
                enemyId = (string?)null,
                hitpoints = unitSnapshot.Hitpoints,
                maxHitpoints = member.Stats.MaxHitpoints,
                manapoints = unitSnapshot.Manapoints,
                maxManapoints = member.Stats.MaxManapoints,
                shield = 0d,
                effectiveThreat = 0d
            },
            baseAttributes = baseDto,
            effectiveAttributes = ProtocolSnapshotMapper.ToAttributesDto(
                member.Stats,
                carriedThreat,
                cultivationExpBonusPoints,
                combatExpBonusPoints),
            buffs = isSelf
                ? ProtocolSnapshotMapper.ToExpeditionPlayerBuffsDto(expedition, carried, state.Settings.AutoUseSlots, gameData)
                : ProtocolSnapshotMapper.ToCombatBuffsDto(carried, battleElapsedSeconds)
        };
    }

    private static object? BuildEnemyPayload(
        PlayerAggregateState state,
        QueuedActionState? headAction,
        CombatExpeditionState? expedition,
        ActionParticipationSpec? spec,
        GameDataCatalog gameData,
        int enemyIndex,
        bool inCombatPhase,
        string? phase,
        double battleElapsedSeconds,
        long serverTimeUnixMilliseconds)
    {
        if (!inCombatPhase || expedition?.Enemies is not { Count: > 0 } enemies || enemyIndex < 0 || enemyIndex >= enemies.Count)
            return null;

        var enemy = enemies[enemyIndex];
        var difficulty = spec?.Difficulty ?? headAction?.Intent.Difficulty ?? 0;
        var monsterWeakenRatio = spec?.MonsterWeakenRatio ?? state.World.EffectiveNodeBuildingEffects.MonsterWeakenRatio;
        var isDungeon = !string.IsNullOrEmpty(expedition.DungeonId);
        var maxPartyRealmLevel = spec is { Members.Count: > 0 }
            ? spec.Members.Max(m => m.RealmLevel)
            : state.Progression.RealmLevel;

        var (definition, baseStats) = ProtocolSnapshotMapper.ResolveExpeditionEnemyStats(
            enemy.EnemyId,
            gameData,
            monsterWeakenRatio,
            difficulty,
            isDungeon,
            expedition.DungeonId,
            maxPartyRealmLevel,
            spec is null && CombatTraitRules.ChallengeCultivationPoints(expedition.PlayerState?.Traits) > 0,
            expedition.TribulationPathId,
            expedition.WaveNumber,
            expedition.TribulationRealmLevel);
        if (baseStats is null)
            return null;

        var effectiveStats = CombatantState.ResolveDisplayStats(
            baseStats,
            enemy.State.Buffs,
            enemy.State.ThreatBonusPoints,
            enemy.State.BonusAbsorptionPoints);
        var effectiveThreat = CombatantState.ComputeEffectiveThreat(
            enemy.State.Threat,
            baseStats.ThreatBonusPoints,
            enemy.State.ThreatBonusPoints,
            enemy.State.Buffs);

        return new
        {
            side = "enemy",
            index = enemyIndex,
            inCombat = true,
            phase,
            battleElapsedSeconds,
            serverTimeUnixMilliseconds,
            unit = new
            {
                name = definition?.Name ?? enemy.EnemyId,
                playerId = (Guid?)null,
                enemyId = enemy.EnemyId,
                hitpoints = enemy.State.Hitpoints,
                maxHitpoints = baseStats.MaxHitpoints,
                manapoints = enemy.State.Manapoints,
                maxManapoints = baseStats.MaxManapoints,
                shield = enemy.State.Shield,
                effectiveThreat
            },
            baseAttributes = ProtocolSnapshotMapper.ToAttributesDto(baseStats),
            effectiveAttributes = ProtocolSnapshotMapper.ToAttributesDto(effectiveStats),
            buffs = ProtocolSnapshotMapper.ToCombatBuffsDto(enemy.State.Buffs)
        };
    }
}

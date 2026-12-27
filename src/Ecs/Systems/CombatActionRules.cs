using System.Text;
using System.Text.Json;
using Domain.Common;
using Domain.Combat;
using Domain.Economy;
using Domain.GameData;
using Domain.Market;
using Domain.Player;
using Domain.Simulation;
using Domain.World;
using YuoCore.Ecs;
using static DaoHua.Ecs.SimulationEngine;

namespace DaoHua.Ecs.Systems;

/// <summary>战斗准备与结算 System 共用的规则本体；生产和无世界回归均消费同一套阶段实现。</summary>
internal static class CombatActionRules
{
    internal static IDisposable? EnterLoadout(IPlayerResourceContext player, GameDataCatalog catalog,
        IPlayerActionState? action = null)
    {
        action ??= player.Actions.Count > 0 && !player.Settings.QueuePaused ? player.Actions[0] : null;
        if (action?.FrozenLoadout is not { } normal) return null;
        var loadout = action.Expedition switch
        {
            { Phase: CombatExpeditionPhase.Duel } => normal.DuelPreset ?? normal,
            { Phase: CombatExpeditionPhase.Combat, PoJing: null } wave when normal.BossPreset is not null
                && EncounterWaveSelector.IsBossRound(ResolveEncounter(catalog, wave.EncounterId), wave.WaveNumber) => normal.BossPreset,
            _ => normal
        };
        return CombatLoadouts.Enter(player, loadout, catalog);
    }

    private const long DropQuantityChannelSalt = unchecked((long)0x9E3779B97F4A7C15UL);
    private const long DungeonMemberSeedSalt = unchecked((long)0x517CC1B727220A95UL);
    private const long DungeonClearLootSalt = unchecked((long)0xA0761D6478BD642FUL);
    private const long DungeonRareRollSalt = unchecked((long)0xE7037ED1A0B428DBUL);

    private static readonly System.Runtime.CompilerServices.ConditionalWeakTable<DungeonDefinition, CombatEncounterDefinition> s_dungeonEncounterCache = new();
    private static readonly System.Runtime.CompilerServices.ConditionalWeakTable<GameDataCatalog, SustainedCombatCatalogCache> s_sustainedCombatCatalogCache = new();
    private static readonly System.Runtime.CompilerServices.ConditionalWeakTable<GameDataCatalog, SustainedCombatCatalogCache>.CreateValueCallback s_buildSustainedCombatCatalogCache = BuildSustainedCombatCatalogCache;

    /// <summary>
    /// 统一解析战斗遭遇或秘境副本的遭遇壳定义：野外遭遇直查 CombatEncounters，秘境副本按只读缓存派生。
    /// </summary>
    public static CombatEncounterDefinition ResolveEncounter(GameDataCatalog gameData, string encounterId)
    {
        if (gameData.CombatEncounters.TryGetValue(encounterId, out var encounter))
            return encounter;
        if (gameData.Dungeons.TryGetValue(encounterId, out var dungeon))
        {
            return s_dungeonEncounterCache.GetValue(dungeon, static d => new CombatEncounterDefinition(
                d.Id,
                d.Name,
                1,
                1,
                1,
                DungeonDefinition.InitialSearchSeconds,
                Math.Max(1.0, d.WaveRestSeconds),
                DungeonDefinition.InBattleRespawnSeconds,
                [],
                [],
                [],
                d.TotalWaves,
                3,
                PartyWipeRule.Defeat));
        }
        if (encounterId == PoJingTrial.EncounterId)
            return new CombatEncounterDefinition(encounterId, "破境", 1, 1, 1, 1, 1, 0, [], [], [], 1, 1, PartyWipeRule.Defeat);
        if (JindanTribulationRules.IsTribulationEncounterId(encounterId))
        {
            var pathId = encounterId["tribulation.".Length..];
            return JindanTribulationRules.CreateEncounterShell(pathId);
        }
        throw new DomainException(DomainErrorCode.NotFound, $"远征状态引用的遭遇或秘境 {encounterId} 不存在。");
    }

    /// <summary>尝试解析远征对应的金丹渡劫道途 ID。</summary>
    public static bool TryGetTribulation(CombatExpeditionState? expedition, out string pathId)
    {
        if (expedition?.TribulationPathId is { Length: > 0 } id && JindanRules.IsKnownPath(id))
        {
            pathId = id;
            return true;
        }
        pathId = string.Empty;
        return false;
    }

    /// <summary>统一解析怪物或九重劫云展示名，避免天劫劫云不在静态 CombatMonsters 表中而抛异常。</summary>
    private static string ResolveMonsterDisplayName(string enemyId, GameDataCatalog gameData)
        => JindanTribulationRules.TryGetCloudName(enemyId, out var cloudName)
            ? cloudName
            : gameData.CombatMonsters.TryGetValue(enemyId, out var monster) ? monster.Name : enemyId;

    /// <summary>尝试解析远征对应的秘境副本定义。</summary>
    public static bool TryGetDungeon(CombatExpeditionState? expedition, GameDataCatalog gameData, out DungeonDefinition dungeon)
    {
        if (expedition?.DungeonId is { Length: > 0 } dungeonId
            && gameData.Dungeons.TryGetValue(dungeonId, out dungeon!))
            return true;
        dungeon = null!;
        return false;
    }

    /// <summary>只推进一次搜寻读条，不创建战斗实体；返回实际消耗的秒数。</summary>
    internal static double AdvanceCombatSearchPhase(IPlayerActionState action, double availableSeconds)
    {
        var expedition = action.Expedition
            ?? throw new DomainException(DomainErrorCode.InvariantViolation, "战斗搜寻状态缺失。");
        var remaining = Math.Max(0, expedition.PhaseDurationSeconds - expedition.PhaseElapsedSeconds);
        var step = Math.Min(availableSeconds, remaining);
        // 相位已完成（elapsed>=duration）是合法入口：受阻恢复锚点、斗法失败重入等路径
        // 以「搜寻完成待入场」形态回来，此时无可推进量应直接放行（step=0 走入场判定），
        // 只有「相位仍有剩余读条却拿不到预算」才是推进循环的不变量破坏。
        if (step <= 0 && remaining > 0 && !expedition.DuelSeekFailed)
            throw new DomainException(DomainErrorCode.InvariantViolation, "战斗搜寻阶段没有可推进的时间。");
        action.Expedition = expedition with { PhaseElapsedSeconds = expedition.PhaseElapsedSeconds + step };
        action.ProgressSeconds = action.Expedition.PhaseElapsedSeconds;
        return step;
    }

    /// <summary>初始化一轮搜索，实际搜索耗时由后续阶段原语推进。</summary>
    public static void InitializeCombatAction(IPlayerResourceContext player, IPlayerActionState action,
        ActionDefinition definition, GameDataCatalog gameData, DateTimeOffset at, ActionMutationBatch mutations)
    {
        if (action.Expedition is not null) return;
        // 行动账本在搜寻阶段即建立：搜寻期的自然回复/药品激活等战外结算也要计入本次行动统计。
        player.EnsureActionReport(action.Id, definition.Id, definition.Name, at);
        if (definition.ExecutionKind == ActionExecutionKind.Dungeon
            && gameData.Dungeons.TryGetValue(definition.Id.Value, out var dungeon))
        {
            var dungeonEncounter = ResolveEncounter(gameData, dungeon.Id);
            var diff = DungeonDifficultyRules.Clamp(action.Participation?.Spec?.Difficulty ?? action.Intent.Difficulty);
            action.Expedition = CreateSearchState(player, action, dungeonEncounter, CombatExpeditionPhase.InitialSearch, gameData) with
            {
                DungeonId = dungeon.Id,
                DungeonTotalWaves = dungeon.TotalWaves,
                DungeonEnergyCharged = false,
                IsPinned = true,
                OriginNodeId = dungeon.NodeId
            };
            mutations.AddEvent(new SimulationEvent(at, "combat.search.started",
                $"准备挑战追忆副本：{dungeon.Name}（{DungeonDifficultyRules.DisplayName(diff)}）。", definition.Id));
            return;
        }
        if (definition.ExecutionKind == ActionExecutionKind.Tribulation)
        {
            var pathId = JindanTribulationRules.ResolvePathIdFromIntent(action.Intent);
            var startWave = Math.Clamp(player.Progression.Jindan.EffectiveWaveOf(pathId) + 1, 1, JindanTribulationRules.TotalWaves);
            var realmLevel = Math.Max(JindanRules.JindanRealmLevel, player.Progression.RealmLevel);
            // 仅新建远征时扣费；连渡和恢复均沿用已存在的远征。
            var cap = GenjiRules.ResolveEffectiveExpCap(player.Progression.RealmLevel,
                player.Progression.HeavenGate.EffectiveValues, player.Progression.HeavenGate.Entered, gameData.RealmProgression);
            var cost = JindanRules.TribulationCost(cap);
            player.Progression.Experience -= cost;
            player.Progression.Jindan.MarkStarted();
            player.MarkDirty(PlayerSectionKind.Progression);
            var tribEncounter = JindanTribulationRules.CreateEncounterShell(pathId);
            var pathName = JindanRules.TryGetPath(pathId, out var pathDef) ? pathDef.Name : pathId;
            action.Expedition = CreateSearchState(player, action, tribEncounter, CombatExpeditionPhase.InitialSearch, gameData, waveNumber: startWave) with
            {
                TribulationPathId = pathId,
                TribulationStartWave = startWave,
                TribulationRealmLevel = realmLevel,
                IsPinned = true
            };
            mutations.AddEvent(new SimulationEvent(at, "jindan.tribulation.started",
                $"消耗 {cost} 修为，引动金丹九重天劫（{pathName}道途，自第 {startWave} 重起）！", definition.Id));
            return;
        }
        if (action.Participation?.Spec is { } spec)
        {
            // 行动参与会话：遭遇与首波种子由共享剧本钉死，不走节点池与完成轮次派生（总纲 §21.13）。
            var pinned = ResolveEncounter(gameData, spec.EncounterId);
            action.Expedition = CreateSearchState(player, action, pinned, CombatExpeditionPhase.InitialSearch, gameData);
            mutations.AddEvent(new SimulationEvent(at, "combat.search.started", $"参与搜寻：{pinned.Name}。", definition.Id));
            return;
        }
        var encounter = ResolveCombatEncounterForAction(player, definition, action.CompletedRepeats, gameData);
        action.Expedition = CreateSearchState(player, action, encounter, CombatExpeditionPhase.InitialSearch, gameData);
        mutations.AddEvent(new SimulationEvent(at, "combat.search.started", $"开始搜寻：{encounter.Name}。", definition.Id));
    }

    /// <summary>
    /// 驻留远征遭遇是否仍由当前位置供给：钉死（CreateEncounter 手动入战）或
    /// 斗法相位（匹配等待/剧本回放）的远征与地点无关恒可续跑；池选远征按驻留节点遭遇池判定——
    /// 驻足且有池须命中池内遭遇，旅途或空池节点回落行动钉死遭遇口径。
    /// </summary>
    internal static bool ExpeditionServedHere(IPlayerResourceContext player, ActionDefinition definition,
        CombatExpeditionState expedition, GameDataCatalog gameData)
    {
        if (expedition.IsPinned
            || expedition.Phase is CombatExpeditionPhase.DuelPending or CombatExpeditionPhase.Duel)
            return true;
        var pool = player.NodeEncounterIds
            ?? (gameData.WorldGraph.TryGetNode(player.World.EffectiveWorldNodeId, out var node) ? node.EncounterIds : []);
        return pool.Count > 0 && string.IsNullOrWhiteSpace(player.World.EdgeId)
            ? pool.Contains(expedition.EncounterId)
            : string.Equals(expedition.EncounterId, definition.CombatEncounterId, StringComparison.Ordinal);
    }

    /// <summary>
    /// 讨伐迁地重锚：远征遭遇不属于当前驻留地点时按新地点重建——
    /// 一般相位直接作废远征，交由初始化就地重开搜寻；团灭复活读条相位保留「仍待起身」语义，
    /// 改挂新地点遭遇的复活读条。返回 true 表示发生重锚（调用方负责释放挂接中的旧战斗实体）。
    /// </summary>
    internal static bool ReanchorExpeditionIfMoved(IPlayerResourceContext player, IPlayerActionState action,
        ActionDefinition definition, GameDataCatalog gameData)
    {
        if (action.Expedition is not { } expedition
            || ExpeditionServedHere(player, definition, expedition, gameData))
            return false;
        if (expedition.Phase == CombatExpeditionPhase.Respawning)
        {
            var encounter = ResolveCombatEncounterForAction(player, definition, action.CompletedRepeats, gameData);
            action.Expedition = CreateSearchState(player, action, encounter, CombatExpeditionPhase.Search,
                gameData, DeterministicSequence.NextSeed(expedition.Seed), expedition.WaveNumber) with
            {
                Phase = CombatExpeditionPhase.Respawning,
                PhaseDurationSeconds = encounter.PlayerRespawnSeconds
            };
        }
        else
        {
            // 迁地重锚 = 本场战斗行动实质结束：跨波携带的战内 Buff 统一移除。
            action.Expedition = null;
            player.Combat.Buffs = PlayerCombatBuffState.Empty;
            player.MarkDirty(PlayerSectionKind.Combat);
        }
        action.ProgressSeconds = 0;
        return true;
    }

    /// <summary>只完成一次搜索、复活或斗法回放片段；入场返回供实体直接持有的战斗单位。</summary>
    public static CombatEntryPreparationStep AdvanceCombatPreparation(IPlayerResourceContext player,
        IPlayerActionState action, ActionDefinition definition, GameDataCatalog gameData, AssetWallet? wallet,
        DateTimeOffset from, DateTimeOffset target, double remainingSeconds, ActionMutationBatch mutations,
        DuelAdvanceOptions? duel = null, EcsActionExecutionComponent? execution = null, ParticipationSessionTags? participation = null, ActionParticipationSessionEngine? session = null)
    {
        var idleSkillChanged = false;
        var battle = AdvanceCombatPreparationCore(player, action, definition, gameData, wallet, duel,
            from, target, ref remainingSeconds, ref mutations.Deltas, ref mutations.EventTail, ref idleSkillChanged,
            execution, participation, session);
        if (idleSkillChanged) mutations.IdleSkillChanged = true;
        return new(battle, remainingSeconds);
    }

    /// <summary>
    /// 推进战斗前的准备相位（初始化搜寻、斗法回放、斗法匹配等待、团灭复活或搜寻读条），
    /// 并在搜寻完成且未转入斗法时调用入场原语返回本波战斗状态。
    /// </summary>
    internal static CombatEncounterState? AdvanceCombatPreparationCore(IPlayerResourceContext player,
        IPlayerActionState action, ActionDefinition definition, GameDataCatalog gameData, AssetWallet? assetBalances,
        DuelAdvanceOptions? duel, DateTimeOffset from, DateTimeOffset target, ref double remainingSeconds,
        ref Dictionary<AssetKey, double>? deltas, ref SimulationEventTail? events, ref bool idleSkillChanged,
        EcsActionExecutionComponent? execution = null, ParticipationSessionTags? participation = null, ActionParticipationSessionEngine? session = null)
    {
        using var measurement = RuntimeInstrumentation.MeasureCurrent("domain.combat.prepare");
        CombatEncounterDefinition encounter;
        var expedition = action.Expedition;
        if (expedition is null)
        {
            var initialization = new ActionMutationBatch();
            InitializeCombatAction(player, action, definition, gameData,
                from.AddSecondsExact((target - from).TotalSeconds - remainingSeconds), initialization);
            foreach (var entry in initialization.Events) (events ??= new()).Add(entry);
            expedition = action.Expedition!;
            encounter = ResolveEncounter(gameData, expedition.EncounterId);
        }
        else
        {
            encounter = ResolveEncounter(gameData, expedition.EncounterId);
        }

        if (!expedition.IsValid)
            throw new DomainException(DomainErrorCode.InvariantViolation, $"行动 {definition.Id} 的战斗远征状态无效。");

        if (expedition.Phase == CombatExpeditionPhase.Duel)
        {
            using var loadout = EnterLoadout(player, gameData, action);
            var beforeDuel = remainingSeconds;
            AdvanceDuelPlayback(player, action, definition, encounter, gameData, assetBalances, from, target,
                ref remainingSeconds, ref deltas, ref events, execution);
            var duelStep = beforeDuel - remainingSeconds;
            if (duelStep > 0 && ActionExecutionRules.AdvanceIdleSkillResources(player, duelStep))
                idleSkillChanged = true;
            return null;
        }

        if (expedition.Phase == CombatExpeditionPhase.DuelPending)
        {
            if (duel?.MatchingEnabled == true)
            {
                // 匹配等待不消耗战斗时间：整段剩余时间记为等待，由撮合运行时在下一拍完成挂载。
                var waitStep = remainingSeconds;
                action.Expedition = expedition with { PhaseElapsedSeconds = expedition.PhaseElapsedSeconds + waitStep };
                action.ProgressSeconds = action.Expedition.PhaseElapsedSeconds;
                remainingSeconds = 0;
                if (waitStep > 0 && ActionExecutionRules.AdvanceIdleSkillResources(player, waitStep))
                    idleSkillChanged = true;
                return null;
            }
            // 离线补算等无撮合路径：保留遭遇计数，回退为正常波次入口。
            var fallbackElapsed = Math.Max(expedition.PhaseElapsedSeconds, 1e-9);
            expedition = expedition with
            {
                Phase = CombatExpeditionPhase.Search,
                PhaseElapsedSeconds = fallbackElapsed,
                PhaseDurationSeconds = fallbackElapsed,
                Outcome = CombatOutcome.Running,
                PlayerRespawnAtSeconds = null,
                PlayerState = null,
                DuelSeekFailed = true
            };
            action.Expedition = expedition;
            action.ProgressSeconds = fallbackElapsed;
        }

        var phaseRemaining = Math.Max(0, expedition.PhaseDurationSeconds - expedition.PhaseElapsedSeconds);
        if (expedition.Phase == CombatExpeditionPhase.Respawning)
        {
            using var loadout = EnterLoadout(player, gameData, action);
            var step = Math.Min(remainingSeconds, phaseRemaining);
            remainingSeconds -= step;
            action.Expedition = expedition with { PhaseElapsedSeconds = expedition.PhaseElapsedSeconds + step };
            action.ProgressSeconds = action.Expedition.PhaseElapsedSeconds;
            if (step > 0 && action.Participation?.Spec is null)
            {
                DrainCombatSustainedSlots(player, gameData, step,
                    from.AddSecondsExact((target - from).TotalSeconds - remainingSeconds),
                    definition.Id, ref events, wallClockOnly: true);
            }
            if (action.ProgressSeconds + 1e-9 < expedition.PhaseDurationSeconds)
            {
                if (step > 0 && ActionExecutionRules.AdvanceIdleSkillResources(player, step))
                    idleSkillChanged = true;
                return null;
            }
            var respawnSpec = action.Participation?.Spec;
            // 参与会话复活上限取冻结面板：资源池展示值可越过实时属性上限，但入场钳制始终以冻结上限为准。
            var respawnMember = respawnSpec is not null && expedition.SelfIndex < respawnSpec.Members.Count
                ? respawnSpec.Members[expedition.SelfIndex] : null;
            player.Resources.Hitpoints = respawnMember?.Stats.MaxHitpoints ?? player.Resources.MaxHitpoints;
            player.Resources.Manapoints = respawnMember?.Stats.MaxManapoints ?? player.Resources.MaxManapoints;
            player.Combat.Skills = PlayerCombatSkillState.Empty;
            player.Combat.TalismanCooldowns.Clear();
            for (var i = 0; i < player.Settings.AutoUseSlots.Count; i++)
                player.Settings.AutoUseSlots[i] = player.Settings.AutoUseSlots[i] with { CooldownUntilUnixSeconds = 0 };
            player.MarkDirty(PlayerSectionKind.Settings);
            player.MarkDirty(PlayerSectionKind.Combat);
            action.Expedition = CreateSearchState(player, action, encounter, CombatExpeditionPhase.Search, gameData,
                DeterministicSequence.NextSeed(expedition.Seed),
                allies: respawnSpec is not null ? ResetAllyCarry(respawnSpec, expedition.SelfIndex, expedition.Allies) : null,
                soloConversionCarry: expedition.SoloConversionCarry);
            action.ProgressSeconds = 0;
            AddCombatEvent(ref events, from, target, remainingSeconds, "combat.respawned", "复活完成，气血与灵力恢复。", definition.Id);
            return null;
        }
        if (expedition.Phase is CombatExpeditionPhase.InitialSearch or CombatExpeditionPhase.Search)
        {
            var step = AdvanceCombatSearchPhase(action, remainingSeconds);
            remainingSeconds -= step;
            if (step > 0 && action.Participation?.Spec is null)
            {
                using var loadout = EnterLoadout(player, gameData, action);
                DrainCombatSustainedSlots(player, gameData, step,
                    from.AddSecondsExact((target - from).TotalSeconds - remainingSeconds),
                    definition.Id, ref events, wallClockOnly: true);
            }
            if (step > 0 && ActionExecutionRules.AdvanceIdleSkillResources(player, step))
                idleSkillChanged = true;
            var updated = action.Expedition!;
            if (updated.PhaseElapsedSeconds + 1e-9 < updated.PhaseDurationSeconds) return null;

            var seed = updated.Seed;
            // 斗法入场判定：勾选斗法且不在失败冷却中时，每次进入战斗先判定遭遇计数（秘境副本与金丹天劫全程禁用斗法干扰）。
            var duelSettings = gameData.Duel;
            if (action.Intent.PvpEnabled && updated.DungeonId is null && updated.TribulationPathId is null)
            {
                var entryAtUnix = from.AddSecondsExact((target - from).TotalSeconds - remainingSeconds).ToUnixTimeMilliseconds() / 1000d;
                if (player.Duel.CooldownUntilUnixSeconds <= entryAtUnix)
                {
                    var chargesBefore = player.Duel.EncounterCharges;
                    var chargeRoll = (unchecked((ulong)DeterministicSequence.NextSeed(seed)) % 1_000_000UL) / 1_000_000d;
                    if (chargeRoll < duelSettings.EncounterChancePerBattle)
                    {
                        player.Duel.EncounterCharges += 1;
                        player.MarkDirty(PlayerSectionKind.Duel);
                        AddCombatEvent(ref events, from, target, remainingSeconds, "duel.charge", "心血来潮：斗法遭遇感应 +1。", definition.Id);
                    }
                    // 计数大于 0 时进入匹配等待（以判定前计数为准，本波新增的计数留给下次入场）。
                    // 匹配等待静默进行：撮合结果未知前不写日志，无候选对手时由运行时回退为正常波次。
                    if (chargesBefore > 0 && !updated.DuelSeekFailed && duel?.MatchingEnabled == true
                        && action.Participation is null
                        && !player.Settings.QueuePaused
                        && updated.Allies is null
                        && updated.PlayerRespawnAtSeconds is null
                        && player.Resources.Hitpoints > 1e-9)
                    {
                        action.Expedition = updated with
                        {
                            Phase = CombatExpeditionPhase.DuelPending,
                            PhaseElapsedSeconds = 0,
                            PhaseDurationSeconds = 0,
                            Outcome = CombatOutcome.Running,
                            PlayerRespawnAtSeconds = null,
                            PlayerState = null,
                            Allies = null,
                            Enemies = null,
                            Duel = null,
                            DuelSeekFailed = false,
                            // 波间搜寻承载的上一波终局事件到此失效：斗法回放自带事件通道，
                            // 残留事件只会在镜像对手身上重放幽灵跳字。
                            RecentEvents = null
                        };
                        action.ProgressSeconds = 0;
                        return null;
                    }
                }
            }

            var entryAt = from.AddSecondsExact((target - from).TotalSeconds - remainingSeconds);
            var preparation = PrepareCombatEntry(player, action, definition, encounter, updated,
                gameData, assetBalances, entryAt, execution, participation, priorDeltas: deltas, session: session);
            foreach (var (asset, quantity) in preparation.AssetDeltas)
                AddDelta(deltas ??= new Dictionary<AssetKey, double>(), asset, quantity);
            foreach (var simulationEvent in preparation.Events)
                (events ??= new SimulationEventTail()).Add(simulationEvent);
            return preparation.Battle;
        }

        throw new DomainException(DomainErrorCode.InvariantViolation, "战斗准备不能推进活动战斗单位。");
    }

    /// <summary>资源窗口或战斗终局收尾；随机事件已经由战斗单位系统实际执行。</summary>
    public static double CompleteCombatAdvance(IPlayerResourceContext player, IPlayerActionState action,
        ActionDefinition definition, CombatEncounterDefinition encounter, GameDataCatalog gameData,
        CombatEncounterState battle, CombatAdvanceResult result, DateTimeOffset from, DateTimeOffset target,
        double remainingSeconds, ActionMutationBatch mutations, AssetWallet? assetBalances = null,
        EcsActionExecutionComponent? execution = null)
    {
        CompleteCombatAdvanceCore(player, action, definition, encounter, gameData, battle, result,
            from, target, ref remainingSeconds, ref mutations.Deltas, ref mutations.EventTail,
            ref mutations.ActionCount, ref mutations.RepeatCount, assetBalances, ref mutations.StagedItems, execution);
        return remainingSeconds;
    }

    /// <summary>不收集斗法暂存列表的便捷重载：委托给完整战斗结算核心。</summary>
    internal static void CompleteCombatAdvanceCore(IPlayerResourceContext player, IPlayerActionState action,
        ActionDefinition definition, CombatEncounterDefinition encounter, GameDataCatalog gameData,
        CombatEncounterState battleState, CombatAdvanceResult combatResult, DateTimeOffset from, DateTimeOffset target,
        ref double remainingSeconds, ref Dictionary<AssetKey, double>? deltas, ref SimulationEventTail? events,
        ref double completedActions, ref double completedRepeats, AssetWallet? assetBalances = null,
        double? sustainedDrainedUntil = null)
    {
        List<DuelStagedItem>? stagedItems = null;
        CompleteCombatAdvanceCore(player, action, definition, encounter, gameData, battleState, combatResult,
            from, target, ref remainingSeconds, ref deltas, ref events, ref completedActions, ref completedRepeats,
            assetBalances, ref stagedItems, sustainedDrainedUntil: sustainedDrainedUntil);
    }

    /// <summary>
    /// 结算一段已推进的 PvE 战斗结果：扣除持续消耗品、回写技能与战内 Buff 携带态、归并功法经验与战斗日志、
    /// 处理团灭/胜利/秘境波次推进与掉落记账，并更新行动剩余窗口时长。
    /// </summary>
    internal static void CompleteCombatAdvanceCore(IPlayerResourceContext player, IPlayerActionState action,
        ActionDefinition definition, CombatEncounterDefinition encounter, GameDataCatalog gameData,
        CombatEncounterState battleState, CombatAdvanceResult combatResult, DateTimeOffset from, DateTimeOffset target,
        ref double remainingSeconds, ref Dictionary<AssetKey, double>? deltas, ref SimulationEventTail? events,
        ref double completedActions, ref double completedRepeats, AssetWallet? assetBalances,
        ref List<DuelStagedItem>? stagedItems, EcsActionExecutionComponent? execution = null,
        double? sustainedDrainedUntil = null)
    {
        using var measurement = RuntimeInstrumentation.MeasureCurrent("domain.combat.yield");
        var expedition = action.Expedition!;
        var waveEnemies = expedition.Enemies!;
        var battleFrom = combatResult.FromSeconds;
        var actionElapsedBeforeCombat = (target - from).TotalSeconds - remainingSeconds;
        // battleTo 由 battleFrom 加法得到，回减时浮点误差可能让 consumed 比剩余预算大 1e-15 量级；
        // 不收敛到剩余预算会把外层 remainingSeconds 减成负数触发不变量。
        var consumed = Math.Clamp(battleState.ElapsedSeconds - battleFrom, 0, remainingSeconds);
        var spec = action.Participation?.Spec;
        // 战斗持续消耗品按战斗存活时钟扣减：仅战斗进行中消耗（含躺尸等待复活）；
        // 若窗内自然边界已提前补能扣减过前段，此处仅扣减尚未扣减的尾段（无中途补能时仍为单次完整 consumed 减法）。
        // 参与会话消费开打定格画面，槽位不扣减。
        if (spec is null)
        {
            var drainedFrom = sustainedDrainedUntil ?? execution?.BattleSustainedDrainedUntil ?? battleFrom;
            var tailConsumed = Math.Clamp(battleState.ElapsedSeconds - drainedFrom, 0, consumed);
            if (tailConsumed > 0
                || drainedFrom <= battleFrom
                || HasRechargeableCombatSustainedCandidate(player, gameData, battleState))
            {
                var sustainedAt = from.AddSecondsExact(actionElapsedBeforeCombat + consumed);
                CombatSustainedItemSystem.Apply(execution, player, gameData, assetBalances, battleState,
                    action.Id, definition.Id, sustainedAt, ref deltas, ref events, tailConsumed);
            }
            if (execution is not null)
                execution.BattleSustainedDrainedUntil = battleState.ElapsedSeconds;
        }
        // 玩家技能与普攻共用同一条动作时间线：战后把通用槽位状态折算回跨战持久化形态。
        player.Combat.Skills = PlayerCombatSkillState.FromCombatant(battleState.Player, battleState.ElapsedSeconds);
        // 副本连刷会沿用行动与队员携带态，但下一把已是新场，不能继承上把的金丹装备状态。
        if (combatResult.Outcome != CombatOutcome.Running && expedition.DungeonTotalWaves is { } waves
            && (combatResult.Outcome != CombatOutcome.PlayerWon || expedition.WaveNumber >= waves))
            foreach (var member in battleState.PlayerAllies)
                member.RemoveBuffsWhere(static b => CombatEquipmentRules.IsBattleCarryBuff(b.BuffId));
        // 战内 Buff 同口径折算为跨波携带态：战斗时钟剩余秒数定格，resetOnWave 条目不携带。
        var carriedBuffs = PlayerCombatBuffState.FromCombatant(battleState.Player, battleState.ElapsedSeconds);
        player.Combat.Buffs = spec is null ? AttackConversionRules.WithoutConversion(carriedBuffs) : carriedBuffs;
        remainingSeconds -= consumed;
        player.Resources.Hitpoints = battleState.Player.Hitpoints;
        player.Resources.Manapoints = battleState.Player.Manapoints;
        if (spec is null) FabaoResources.Exit(player, battleState.Player);
        // 战斗中气血是独立持久化分段；仅标记行动队列会导致重连后回退到旧气血。
        player.MarkDirty(PlayerSectionKind.Combat);
        // 战斗单位统计标脏收口：本次推进内若有伤害/治疗落账，重建行动账本导出文档并推送 duel 分段。
        ActionReportBook.FlushCombatStats(player, action.Id);
        // 复用会话驻留期间只回写标量镜像字段：玩家/敌人完整快照由 Flush 在补算收尾、
        // 触发器读文档或会话顶替时统一导出，标量部分与 CaptureCombatState 逐位一致。
        var updatedBattle = expedition with
        {
            PoJing = battleState.PoJing,
            BattleElapsedSeconds = battleState.ElapsedSeconds,
            PlayerHitpoints = battleState.Player.Hitpoints,
            PlayerManapoints = battleState.Player.Manapoints,
            PlayerNextAttackAtSeconds = battleState.Player.NextAttackAtSeconds,
            PlayerAttackCount = battleState.Player.AttackCount,
            PlayerThreat = battleState.Player.Threat,
            PlayerRespawnAtSeconds = double.IsFinite(battleState.PlayerRespawnAtSeconds)
                ? battleState.PlayerRespawnAtSeconds : null,
            PhaseElapsedSeconds = Math.Min(expedition.PhaseDurationSeconds, expedition.PhaseElapsedSeconds + consumed),
            Outcome = combatResult.Outcome,
            RecentEvents = combatResult.Events.Count == 0 ? null : combatResult.Events,
            EntryPreCombatHitpoints = null,
            EntryPreCombatManapoints = null
        };
        action.Expedition = updatedBattle;
        action.ProgressSeconds = updatedBattle.PhaseElapsedSeconds;
        // 战斗日志名称惰性化：只有确实产生日志帧时才解析怪物名，空事件帧战斗零字典/字符串成本。
        string? waveNames = null;
        // 阵亡/起身与战斗事件共用同一战斗时钟：按时刻交错落日志，每次阵亡逐帧计败走与死亡。
        var deaths = combatResult.PlayerDeathTimestamps ?? [];
        var respawns = combatResult.PlayerRespawnTimestamps ?? [];
        var allyDeaths = combatResult.AllyDeathMarks ?? [];
        var allyRespawns = combatResult.AllyRespawnMarks ?? [];
        var hasDowned = deaths.Count + respawns.Count + allyDeaths.Count + allyRespawns.Count > 0;
        List<(double At, int MemberIndex, bool Respawn)>? downedEvents = null;
        var selfIndex = expedition.SelfIndex;
        if (hasDowned)
        {
            downedEvents = new List<(double At, int MemberIndex, bool Respawn)>(
                deaths.Count + respawns.Count + allyDeaths.Count + allyRespawns.Count);
            foreach (var at in deaths) downedEvents.Add((at, selfIndex, false));
            foreach (var at in respawns) downedEvents.Add((at, selfIndex, true));
            foreach (var mark in allyDeaths) downedEvents.Add((mark.AtSeconds, mark.MemberIndex, false));
            foreach (var mark in allyRespawns) downedEvents.Add((mark.AtSeconds, mark.MemberIndex, true));
            downedEvents.Sort(static (left, right) =>
            {
                var order = left.At.CompareTo(right.At);
                if (order != 0) return order;
                order = left.Respawn.CompareTo(right.Respawn);
                return order != 0 ? order : left.MemberIndex.CompareTo(right.MemberIndex);
            });
        }
        var downedCursor = 0;
        // 功法经验按帧入账：日志尾窗裁剪与施放合并都只影响展示，每帧结算不丢账。
        foreach (var combatEvent in combatResult.Events)
        {
            if (combatEvent.AttackerId == "player" && combatEvent.AbilityId is { } usedAbility)
                GrantAbilityUseExperience(player, action.Id, usedAbility,
                    from.AddSecondsExact(actionElapsedBeforeCombat + Math.Max(0, combatEvent.AtSeconds - battleFrom)).ToUnixTimeMilliseconds() / 1000d);
        }
        // 尾窗门控按「可产出日志的帧」计容量：普攻与无技能衍生帧不产行不占额；
        // 技能帧按成员帧计数（合并后实际行数只少不多，不超尾窗），超额帧按时间序直接跳过，
        // 不再为它们构造日志文本；窗口内的阵亡/起身衍生帧仍按战斗时钟交错落日志。
        var emittedIndex = 0;
        var keepFrom = double.NegativeInfinity;
        var emittable = 0;
        for (var i = combatResult.Events.Count - 1; i >= 0 && emittable < SimulationEventTail.TailCapacity; i--)
        {
            var frame = combatResult.Events[i];
            if (frame.AbilityId is not null && ++emittable == SimulationEventTail.TailCapacity)
                keepFrom = frame.AtSeconds;
        }
        var eventIndex = 0;
        while (eventIndex < combatResult.Events.Count)
        {
            var combatEvent = combatResult.Events[eventIndex];
            if (combatEvent.AtSeconds < keepFrom)
            {
                // 该帧不可保留：折叠已滞留域事件并推进阵亡/起身游标，跳过名称与消息构造。
                events?.Fold(emittedIndex);
                emittedIndex = events?.Count ?? 0;
                FlushDownedEvents(player, action.Id, definition.Id, from, actionElapsedBeforeCombat, battleFrom,
                    selfIndex, spec, waveEnemies, gameData, downedEvents, ref downedCursor, combatEvent.AtSeconds,
                    ref waveNames, ref events);
                emittedIndex = events?.Count ?? 0;
                eventIndex++;
                continue;
            }
            // 普通攻击与无技能衍生帧不进战报：只推进阵亡/起身游标，不构造名称与文本。
            if (combatEvent.AbilityId is not { } abilityId)
            {
                FlushDownedEvents(player, action.Id, definition.Id, from, actionElapsedBeforeCombat, battleFrom,
                    selfIndex, spec, waveEnemies, gameData, downedEvents, ref downedCursor, combatEvent.AtSeconds,
                    ref waveNames, ref events);
                emittedIndex = events?.Count ?? 0;
                eventIndex++;
                continue;
            }
            // 同一次施放的连续帧合并为一条战报：AoE 逐目标各产一帧，汲取类衍生帧同属该次施放。
            var castEnd = eventIndex + 1;
            while (castEnd < combatResult.Events.Count
                && combatResult.Events[castEnd].AbilityId == abilityId
                && combatResult.Events[castEnd].AttackerId == combatEvent.AttackerId
                && combatResult.Events[castEnd].AtSeconds == combatEvent.AtSeconds)
                castEnd++;
            var eventAt = from.AddSecondsExact(actionElapsedBeforeCombat + Math.Max(0, combatEvent.AtSeconds - battleFrom));
            var clauses = new List<string>(castEnd - eventIndex);
            for (var i = eventIndex; i < castEnd; i++)
            {
                var frame = combatResult.Events[i];
                AppendCastClause(clauses, FormatCombatantLabel(frame.TargetId, waveEnemies, spec, gameData), frame.Hit, frame.Damage, frame.Healing, frame.Critical, frame.Break, frame.Parried);
            }
            var builder = BeginCastMessage(FormatCombatantLabel(combatEvent.AttackerId, waveEnemies, spec, gameData),
                abilityId, gameData, combatEvent.AbilityNameOverride);
            AppendCastClauses(builder, clauses);
            AddCombatEventAt(ref events, eventAt, "combat.skill", builder.Append('。').ToString(), definition.Id);
            emittedIndex = events?.Count ?? 0;
            FlushDownedEvents(player, action.Id, definition.Id, from, actionElapsedBeforeCombat, battleFrom,
                selfIndex, spec, waveEnemies, gameData, downedEvents, ref downedCursor, combatEvent.AtSeconds,
                ref waveNames, ref events);
            emittedIndex = events?.Count ?? 0;
            eventIndex = castEnd;
        }
        FlushDownedEvents(player, action.Id, definition.Id, from, actionElapsedBeforeCombat, battleFrom,
            selfIndex, spec, waveEnemies, gameData, downedEvents, ref downedCursor, double.MaxValue,
            ref waveNames, ref events);
        if (expedition.PoJing?.Stage == PoJingTrial.SuiDan && updatedBattle.PoJing?.Stage == PoJingTrial.JieYing)
            AddCombatEventAt(ref events, from.AddSecondsExact(actionElapsedBeforeCombat + updatedBattle.PoJing.StageStart - battleFrom),
                "pojing.jieying", "金丹已碎，开始结婴！", definition.Id);
        if (combatResult.Outcome == CombatOutcome.Running) return;
        var soloConversionCarry = spec is null ? AttackConversionRules.ConversionCarry(carriedBuffs) : null;
        var isDungeon = TryGetDungeon(updatedBattle, gameData, out var dungeon);
        var isTribulation = TryGetTribulation(updatedBattle, out var tribPathId);
        var dungeonDifficulty = isDungeon ? DungeonDifficultyRules.Clamp(spec?.Difficulty ?? action.Intent.Difficulty) : 0;
        var finishAtUnix = from.AddSecondsExact((target - from).TotalSeconds - remainingSeconds).ToUnixTimeMilliseconds() / 1000d;
        // 战斗终局：会话随终局文档替换自然失效，提前释放避免下一波误命中守卫。
        if (updatedBattle.PoJing is not null)
        {
            var won = combatResult.Outcome == CombatOutcome.PlayerWon;
            if (won)
            {
                var level = player.Progression.RealmLevel++;
                player.Progression.Experience = 0;
                player.RecordStats(action.Id, finishAtUnix, new PlayerStatsDelta
                    { LevelUp = new PlayerReportLevelUp("realm", "", level, level + 1) });
                ActionExecutionRules.ApplyResourceAttributes(player, gameData);
                if (player.Progression.RealmLevel == YuanshenRules.HuashenLevel)
                {
                    YuanshenRules.Ascend(player.World, player.Resources);
                    player.MarkDirty(PlayerSectionKind.World);
                }
                completedActions++;
                completedRepeats++;
            }
            else
            {
                player.Progression.TotalDefeats++;
                if (player.Resources.Hitpoints <= 0)
                {
                    player.Resources.Hitpoints = 1;
                    player.RecordStats(action.Id, finishAtUnix, new PlayerStatsDelta { Deaths = 1 });
                }
            }
            player.MarkDirty(PlayerSectionKind.Progression);
            AddCombatEvent(ref events, from, target, remainingSeconds, won ? "pojing.success" : "pojing.failed",
                won ? "破境成功，境界晋升！" : "破境失败，已耗修为不退。", definition.Id);
            action.RemainingRepeats = 0;
            player.FinishActionRound(action.Id, loopable: false, finishAtUnix);
            return;
        }
        if (combatResult.Outcome != CombatOutcome.PlayerWon)
        {
            // 团灭即败（defeat 分支 / 秘境全员团灭 / 金丹渡劫失败）：计入生平败走。
            // 原地复活遭遇的阵亡不经此分支——引擎保持 Running 直至起身续战。
            player.Progression.TotalDefeats += 1;
            player.MarkDirty(PlayerSectionKind.Progression);
            player.RecordStats(action.Id, finishAtUnix, new PlayerStatsDelta { Deaths = 1 });
            if (isTribulation)
            {
                player.Progression.Jindan.RecordFailure();
                if (player.Resources.Hitpoints <= 0)
                {
                    player.Resources.Hitpoints = 1;
                    player.MarkDirty(PlayerSectionKind.Combat);
                }
                var cloudDef = JindanTribulationRules.CloudForWave(updatedBattle.WaveNumber);
                var currentGrade = player.Progression.Jindan.GradeOf(tribPathId);
                var currentPending = player.Progression.Jindan.PendingWaveOf(tribPathId);
                var pathName = JindanRules.TryGetPath(tribPathId, out var pathDef) ? pathDef.Name : tribPathId;
                var gradeNote = currentGrade > 0
                    ? $"已证「{JindanRules.FormatTitle(tribPathId, currentGrade)}」完整保留。"
                    : currentPending > 0
                        ? $"「{pathName}」已渡第 {currentPending} 重进度完整保留，可继续渡劫或点击突破凝丹。"
                        : "尚未击破首重天劫，可整备后再启天劫。";
                AddCombatEvent(ref events, from, target, remainingSeconds, "jindan.tribulation.failed",
                    $"未能抵御第 {updatedBattle.WaveNumber}/{JindanTribulationRules.TotalWaves} 重天劫（{cloudDef.Name}），渡劫中止。历劫增至 {player.Progression.Jindan.FailureStacks} 层。{gradeNote}",
                    definition.Id);
                action.RemainingRepeats = 0;
                player.FinishActionRound(action.Id, loopable: false, finishAtUnix);
                return;
            }
            if (isDungeon)
            {
                // 追忆副本全员团灭即败（总纲 §30.4.2）：开局已扣体力不返还，直接终止本次与连刷（不再原地复活复刷）。
                if (player.Resources.Hitpoints <= 0)
                {
                    player.Resources.Hitpoints = 1;
                    player.MarkDirty(PlayerSectionKind.Combat);
                }
                AddCombatEvent(ref events, from, target, remainingSeconds, "dungeon.failed",
                    $"追忆副本挑战失败：{dungeon.Name}（{DungeonDifficultyRules.DisplayName(dungeonDifficulty)}，第 {updatedBattle.WaveNumber}/{dungeon.TotalWaves} 波），体力不予返还。",
                    definition.Id);
                if (spec is null)
                {
                    action.RemainingRepeats = 0;
                    player.FinishActionRound(action.Id, loopable: false, finishAtUnix);
                }
                else
                {
                    action.Expedition = updatedBattle with
                    {
                        PlayerHitpoints = Math.Max(1, player.Resources.Hitpoints),
                        PlayerRespawnAtSeconds = null
                    };
                }
                return;
            }
            // 组队散场保留全员倒地镜像供复活读条展示；读条完成时统一重置满状态。
            // 致死一击事件随复活相位保留：倒地跳字/受击反馈与终局结算同属一次补算步进，
            // 丢弃后客户端从 combat→respawn 的快照里永远看不到最后一击。
            action.Expedition = CreateSearchState(player, action, encounter, CombatExpeditionPhase.Search, gameData, updatedBattle.Seed,
                waveNumber: 1, allies: spec is not null ? CarryAllies(battleState) : null, soloConversionCarry: soloConversionCarry) with
            {
                Phase = CombatExpeditionPhase.Respawning,
                PhaseDurationSeconds = encounter.PlayerRespawnSeconds,
                RecentEvents = updatedBattle.RecentEvents
            };
            action.ProgressSeconds = 0;
            waveNames ??= FormatWaveMonsterNames(waveEnemies, gameData);
            AddCombatEvent(ref events, from, target, remainingSeconds, "combat.lost", $"讨伐失败：{waveNames}。", definition.Id);
            return;
        }
        // 躺尸期间敌方全灭（单人口径，总纲 §7.9.4 第 4 条）：玩家满血起身进入下一波搜寻。
        if (spec is null && !battleState.Player.IsAlive)
        {
            battleState.Player.Hitpoints = battleState.Player.Stats.MaxHitpoints;
            player.Resources.Hitpoints = battleState.Player.Hitpoints;
            battleState.Player.RespawnAtSeconds = double.PositiveInfinity;
            battleState.Player.RespawnDeadlineSeconds = double.PositiveInfinity;
            AddCombatEvent(ref events, from, target, remainingSeconds, "combat.respawned", "复活完成，气血与灵力恢复。", definition.Id);
        }

        var killAtUnix = finishAtUnix;
        var killSeed = updatedBattle.Seed;
        var challengeCultivation = CombatTraitRules.ChallengeCultivationPoints(spec is null ? battleState.Player.TraitState : null);
        if (isTribulation)
        {
            // 金丹九重天劫单重通关（总纲 §3.2.5）：无常规掉落与修为产出；
            // 1. 首次正式凝丹前（!HasAnyGrade）：仅刷新该道途的待凝丹已渡重数（不立即成丹或生效属性），
            //    须由玩家手动点击「突破」正式凝丹后方落入 PathGrades 与触发九品全服贺道；
            // 2. 已正式凝丹后（HasAnyGrade）：后续补劫或开辟其余道途每击破 1 重即时更新永久最高品阶并落盘。
            var clearedWave = Math.Clamp(updatedBattle.WaveNumber, 1, JindanTribulationRules.TotalWaves);
            var cloudDef = JindanTribulationRules.CloudForWave(clearedWave);
            var pathName = JindanRules.TryGetPath(tribPathId, out var pathDef) ? pathDef.Name : tribPathId;
            var isFinalWave = clearedWave >= JindanTribulationRules.TotalWaves;
            var alreadyFormed = player.Progression.Jindan.HasAnyGrade;
            bool changed;
            var isFirstNineGrade = false;
            var title = JindanRules.FormatTitle(tribPathId, clearedWave);
            if (alreadyFormed)
            {
                changed = player.Progression.Jindan.RecordGrade(tribPathId, clearedWave, out isFirstNineGrade);
            }
            else
            {
                changed = player.Progression.Jindan.RecordPendingWave(tribPathId, clearedWave);
            }
            player.RecordStats(action.Id, killAtUnix, new PlayerStatsDelta
            {
                Cycles = isFinalWave ? 1 : 0,
                BossKills = 1
            });
            if (changed) player.MarkDirty(PlayerSectionKind.Progression);
            player.MarkDirty(PlayerSectionKind.Combat);
            player.MarkDirty(PlayerSectionKind.ActionQueue);
            if (alreadyFormed)
            {
                AddCombatEvent(ref events, from, target, remainingSeconds, "jindan.tribulation.wave_cleared",
                    $"度过第 {clearedWave}/{JindanTribulationRules.TotalWaves} 重天劫（{cloudDef.Name}），证得「{title}」！",
                    definition.Id);
                if (isFirstNineGrade)
                {
                    AddCombatEvent(ref events, from, target, remainingSeconds, "jindan.nine_grade",
                        $"天降祥瑞！{player.DisplayName} 渡过九重天劫，证得「{title}」！",
                        definition.Id);
                }
            }
            else
            {
                AddCombatEvent(ref events, from, target, remainingSeconds, "jindan.tribulation.wave_cleared",
                    $"度过第 {clearedWave}/{JindanTribulationRules.TotalWaves} 重天劫（{cloudDef.Name}），已积蓄「{pathName}」第 {clearedWave} 重劫力（可随时点击突破凝成「{title}」）！",
                    definition.Id);
            }
            if (!isFinalWave)
            {
                action.Expedition = CreateSearchState(player, action, encounter, CombatExpeditionPhase.Search,
                    gameData, DeterministicSequence.NextSeed(updatedBattle.Seed), clearedWave + 1,
                    soloConversionCarry: soloConversionCarry) with
                {
                    TribulationPathId = tribPathId,
                    TribulationStartWave = updatedBattle.TribulationStartWave,
                    TribulationRealmLevel = updatedBattle.TribulationRealmLevel,
                    IsPinned = true,
                    RecentEvents = updatedBattle.RecentEvents
                };
                return;
            }
            completedActions += 1;
            completedRepeats += 1;
            PlayerActionQueueRules.RecordCompletedRound(action);
            player.Progression.CompletedActions += 1;
            player.MarkDirty(PlayerSectionKind.Progression);
            AddCombatEvent(ref events, from, target, remainingSeconds, "jindan.tribulation.completed",
                alreadyFormed
                    ? $"九重天劫圆满！已成「{title}」！"
                    : $"「{pathName}」九重天劫尽数渡过！请点击突破正式凝成「{title}」！",
                definition.Id);
            action.RemainingRepeats = 0;
            player.FinishActionRound(action.Id, loopable: false, killAtUnix);
            return;
        }
        if (isDungeon)
        {
            var isAssist = spec is not null && spec.Members[expedition.SelfIndex].AssistMode;
            var maxPartyRealmLevel = spec is { Members.Count: > 0 } ? spec.Members.Max(m => m.RealmLevel) : player.Progression.RealmLevel;
            var memberSeedOffset = unchecked(expedition.SelfIndex * DungeonMemberSeedSalt);
            double dNormalKills = 0, dEliteKills = 0, dBossKills = 0;
            foreach (var enemy in waveEnemies)
            {
                var monster = gameData.ResolveDungeonMonster(dungeon, enemy.EnemyId, dungeonDifficulty, maxPartyRealmLevel);
                if (!isAssist)
                {
                    ApplyDungeonMonsterRewards(player, monster, killSeed ^ memberSeedOffset, killAtUnix, gameData,
                        action.Id, ref deltas, spec, expedition.SelfIndex, dungeonDifficulty, challengeCultivation);
                }
                killSeed = DeterministicSequence.NextSeed(killSeed);
                switch (monster.Rank)
                {
                    case CombatMonsterRank.Elite:
                        player.Progression.EliteKills += 1;
                        dEliteKills += 1;
                        break;
                    case CombatMonsterRank.Boss:
                        player.Progression.BossKills += 1;
                        dBossKills += 1;
                        break;
                    default:
                        player.Progression.NormalKills += 1;
                        dNormalKills += 1;
                        break;
                }
                if (!player.Progression.DefeatedMonsterIds.Contains(enemy.EnemyId))
                    player.Progression.DefeatedMonsterIds.Add(enemy.EnemyId);
            }

            var isFinalWave = updatedBattle.WaveNumber >= dungeon.TotalWaves;
            player.RecordStats(action.Id, killAtUnix, new PlayerStatsDelta
            {
                Cycles = isFinalWave ? 1 : 0,
                NormalKills = dNormalKills,
                EliteKills = dEliteKills,
                BossKills = dBossKills
            });
            player.MarkDirty(PlayerSectionKind.Loadout);
            player.MarkDirty(PlayerSectionKind.Progression);
            player.MarkDirty(PlayerSectionKind.Combat);
            player.MarkDirty(PlayerSectionKind.ActionQueue);
            waveNames ??= FormatWaveMonsterNames(waveEnemies, gameData);

            var remainingSelfOnDungeonWave = spec is not null && !battleState.Player.IsAlive && double.IsFinite(battleState.PlayerRespawnAtSeconds)
                ? Math.Max(0, battleState.PlayerRespawnAtSeconds - battleState.ElapsedSeconds) : (double?)null;

            if (!isFinalWave)
            {
                AddCombatEvent(ref events, from, target, remainingSeconds, "combat.won",
                    $"击破追忆副本第 {updatedBattle.WaveNumber}/{dungeon.TotalWaves} 波：{waveNames}。", definition.Id);
                action.Expedition = CreateSearchState(player, action, encounter, CombatExpeditionPhase.Search,
                    gameData, DeterministicSequence.NextSeed(updatedBattle.Seed), updatedBattle.WaveNumber + 1,
                    allies: spec is not null ? CarryAlliesToSearch(battleState) : null, soloConversionCarry: soloConversionCarry) with
                {
                    DungeonId = dungeon.Id,
                    DungeonTotalWaves = dungeon.TotalWaves,
                    DungeonEnergyCharged = true,
                    RecentEvents = updatedBattle.RecentEvents,
                    PlayerRespawnAtSeconds = remainingSelfOnDungeonWave
                };
                return;
            }

            // 第 10 波关底通关：非助战付费成员额外领取追忆副本通关修为、灵石与通关独占特殊材料/专属装备。
            if (!isAssist)
            {
                ApplyDungeonClearRewards(player, dungeon, dungeonDifficulty, maxPartyRealmLevel,
                    killSeed ^ memberSeedOffset ^ DungeonClearLootSalt, killAtUnix, gameData,
                    action.Id, ref deltas, spec, expedition.SelfIndex);
            }
            completedActions += 1;
            completedRepeats += 1;
            PlayerActionQueueRules.RecordCompletedRound(action);
            player.Progression.CompletedActions += 1;
            AddCombatEvent(ref events, from, target, remainingSeconds, "dungeon.cleared",
                $"追忆副本通关：{dungeon.Name}（{DungeonDifficultyRules.DisplayName(dungeonDifficulty)}）！", definition.Id);

            if (spec is null)
            {
                if (action.RemainingRepeats == 0)
                {
                    player.FinishActionRound(action.Id, loopable: false, killAtUnix);
                    return;
                }
                var nextEnergy = DungeonEnergyRules.Compute(player.Progression.TiliValue,
                    player.Progression.TiliUpdatedAtUnixSeconds, killAtUnix);
                var nextCost = DungeonDifficultyRules.EnergyCost(dungeonDifficulty);
                if (nextEnergy.Current < nextCost)
                {
                    AddCombatEvent(ref events, from, target, remainingSeconds, "dungeon.energy_insufficient",
                        $"体力不足（当前 {nextEnergy.Current}/{nextCost}），已自动结束连续挑战 {dungeon.Name}。", definition.Id);
                    action.RemainingRepeats = 0;
                    player.FinishActionRound(action.Id, loopable: false, killAtUnix);
                    return;
                }
            }

            // 开启下一把连刷（重置至第 1 波且未扣费，下把开局时实扣体力；组队由会话引擎二次裁决把数与全队体力）。
            action.Expedition = CreateSearchState(player, action, encounter, CombatExpeditionPhase.InitialSearch,
                gameData, DeterministicSequence.NextSeed(updatedBattle.Seed), waveNumber: 1,
                allies: spec is not null ? CarryAlliesToSearch(battleState) : null, soloConversionCarry: soloConversionCarry) with
            {
                DungeonId = dungeon.Id,
                DungeonTotalWaves = dungeon.TotalWaves,
                DungeonEnergyCharged = false,
                RecentEvents = updatedBattle.RecentEvents,
                PlayerRespawnAtSeconds = remainingSelfOnDungeonWave
            };
            return;
        }


        // 波次清空才结算掉落与完成一次重复；逐只发放击杀奖励并计入生平斩妖。
        var pvpEnabled = action.Intent.PvpEnabled;
        var difficulty = spec?.Difficulty ?? action.Intent.Difficulty;
        foreach (var enemy in waveEnemies)
        {
            var monster = gameData.CombatMonsters[enemy.EnemyId];
            ApplyCombatRewards(player, monster, killSeed, pvpEnabled, killAtUnix, gameData, action.Id, ref deltas,
                ref stagedItems, spec, expedition.SelfIndex, difficulty, challengeCultivation);
            killSeed = DeterministicSequence.NextSeed(killSeed);
            switch (monster.Rank)
            {
                case CombatMonsterRank.Elite: player.Progression.EliteKills += 1; break;
                case CombatMonsterRank.Boss: player.Progression.BossKills += 1; break;
                default: player.Progression.NormalKills += 1; break;
            }
            if (!player.Progression.DefeatedMonsterIds.Contains(enemy.EnemyId))
            {
                player.Progression.DefeatedMonsterIds.Add(enemy.EnemyId);
            }
        }
        // 波次清空计一次完成轮次，并按怪物分级累计击杀数。
        double normalKills = 0, eliteKills = 0, bossKills = 0;
        foreach (var enemy in waveEnemies)
        {
            switch (gameData.CombatMonsters[enemy.EnemyId].Rank)
            {
                case CombatMonsterRank.Elite: eliteKills += 1; break;
                case CombatMonsterRank.Boss: bossKills += 1; break;
                default: normalKills += 1; break;
            }
        }
        player.RecordStats(action.Id, killAtUnix, new PlayerStatsDelta
        {
            Cycles = 1, NormalKills = normalKills, EliteKills = eliteKills, BossKills = bossKills
        });
        player.MarkDirty(PlayerSectionKind.Loadout);
        player.MarkDirty(PlayerSectionKind.Progression);
        waveNames ??= FormatWaveMonsterNames(waveEnemies, gameData);
        AddCombatEvent(ref events, from, target, remainingSeconds, "combat.won",
            $"讨伐成功：{waveNames}。", definition.Id);
        // 新手引导战斗里程碑口径 = 讨伐行动完成一轮（波次清空），与战报同一时序入账。
        // 行动参与会话不推进个人引导；参与会话结束由组织适配器裁决。
        var tutorialAdvanced = action.Participation is null
            && TutorialRules.OnActionRoundCompleted(player, definition.Id,
                from.AddSecondsExact((target - from).TotalSeconds - remainingSeconds), ref deltas, ref events);

        completedActions += 1;
        completedRepeats += 1;
        PlayerActionQueueRules.RecordCompletedRound(action);
        // 引导推进时截断剩余轮次并强制离队（loopable=false 压制 LoopEnabled 轮转）：
        // 否则 ∞ 讨伐永驻队首，引导完成后玩家行动队列仍被占着。
        if (tutorialAdvanced) action.RemainingRepeats = 0;
        player.Progression.CompletedActions += 1;
        player.MarkDirty(PlayerSectionKind.Progression);
        player.MarkDirty(PlayerSectionKind.Combat);
        player.MarkDirty(PlayerSectionKind.ActionQueue);
        if (action.RemainingRepeats == 0)
        {
            if (player.Settings.LoopEnabled && !tutorialAdvanced)
            {
                // 波次清空的致死一击事件随搜寻相位保留到客户端消费：击杀跳字与受击反馈
                // 与终局结算同属一次补算步进，丢弃即永远看不到最后一击。
                var remainingSelfOnRound = spec is not null && !battleState.Player.IsAlive && double.IsFinite(battleState.PlayerRespawnAtSeconds)
                    ? Math.Max(0, battleState.PlayerRespawnAtSeconds - battleState.ElapsedSeconds) : (double?)null;
                action.Expedition = CreateSearchState(player, action, encounter, CombatExpeditionPhase.Search,
                    gameData, DeterministicSequence.NextSeed(updatedBattle.Seed), waveNumber: 1,
                    allies: spec is not null ? CarryAlliesToSearch(battleState) : null, soloConversionCarry: soloConversionCarry) with
                { RecentEvents = updatedBattle.RecentEvents, PlayerRespawnAtSeconds = remainingSelfOnRound };
                // 单人讨伐需同步执行轮完成裁决：将 RemainingRepeats 恢复为 Intent.RepeatCount，并在多行动队列下轮转至队尾激活下一行动。
                if (spec is null)
                    player.FinishActionRound(action.Id, loopable: true, killAtUnix);
                return;
            }
            if (spec is null)
            {
                player.FinishActionRound(action.Id, loopable: false, killAtUnix);
            }
            else
            {
                player.Combat.Buffs = PlayerCombatBuffState.Empty;
                if (action.Expedition?.Allies is { } allies)
                {
                    action.Expedition = action.Expedition with
                    {
                        Allies = allies.Select(ally => ally with { CombatBuffs = PlayerCombatBuffState.Empty }).ToArray()
                    };
                }
            }
            return;
        }
        var remainingSelfOnWave = spec is not null && !battleState.Player.IsAlive && double.IsFinite(battleState.PlayerRespawnAtSeconds)
            ? Math.Max(0, battleState.PlayerRespawnAtSeconds - battleState.ElapsedSeconds) : (double?)null;
        action.Expedition = CreateSearchState(player, action, encounter, CombatExpeditionPhase.Search,
            gameData, DeterministicSequence.NextSeed(updatedBattle.Seed), updatedBattle.WaveNumber + 1,
            allies: spec is not null ? CarryAlliesToSearch(battleState) : null, soloConversionCarry: soloConversionCarry) with
        { RecentEvents = updatedBattle.RecentEvents, PlayerRespawnAtSeconds = remainingSelfOnWave };
    }

    private static string FormatWaveMonsterNames(IReadOnlyList<ExpeditionEnemyState> waveEnemies, GameDataCatalog gameData)
    {
        if (waveEnemies.Count == 1) return ResolveMonsterDisplayName(waveEnemies[0].EnemyId, gameData);
        var names = new string[waveEnemies.Count];
        for (var i = 0; i < waveEnemies.Count; i++)
            names[i] = ResolveMonsterDisplayName(waveEnemies[i].EnemyId, gameData);
        return string.Join("、", names);
    }

    private static string FormatCombatantLabel(string combatantId,
        IReadOnlyList<ExpeditionEnemyState> waveEnemies, ActionParticipationSpec? spec, GameDataCatalog gameData)
    {
        if (combatantId == "player") return "你";
        if (combatantId.StartsWith("summon:", StringComparison.Ordinal))
        {
            if (combatantId.Contains(":ability.huanchaojia:", StringComparison.Ordinal)) return "潮甲蟹";
            if (combatantId.Contains(":ability.zhaoyingya:", StringComparison.Ordinal)) return "影鸦";
            return combatantId.EndsWith(":0", StringComparison.Ordinal) ? "分身1" : "分身2";
        }
        if (combatantId.StartsWith("ally:", StringComparison.Ordinal)
            && int.TryParse(combatantId.AsSpan(5), out var allyIndex) && spec is not null
            && allyIndex >= 0 && allyIndex < spec.Members.Count)
            return spec.Members[allyIndex].DisplayName;
        if (combatantId.StartsWith("enemy:", StringComparison.Ordinal)
            && int.TryParse(combatantId.AsSpan(6), out var enemyIndex) && enemyIndex >= 0 && enemyIndex < waveEnemies.Count)
        {
            var enemyId = waveEnemies[enemyIndex].EnemyId;
            if (JindanTribulationRules.TryGetCloudName(enemyId, out var cloudName))
                return cloudName;
            return $"{{{{enemy:{enemyId}|{ResolveMonsterDisplayName(enemyId, gameData)}}}}}";
        }
        return combatantId;
    }

    private static void FlushDownedEvents(
        IPlayerResourceContext player,
        Guid actionInstanceId,
        ActionId actionId,
        DateTimeOffset from,
        double actionElapsedBeforeCombat,
        double battleFrom,
        int selfIndex,
        ActionParticipationSpec? spec,
        IReadOnlyList<ExpeditionEnemyState> waveEnemies,
        GameDataCatalog gameData,
        List<(double At, int MemberIndex, bool Respawn)>? downedEvents,
        ref int downedCursor,
        double uptoBattleSeconds,
        ref string? waveNames,
        ref SimulationEventTail? events)
    {
        if (downedEvents is null) return;
        while (downedCursor < downedEvents.Count && downedEvents[downedCursor].At <= uptoBattleSeconds + 1e-9)
        {
            events ??= new SimulationEventTail();
            var mark = downedEvents[downedCursor++];
            var at = from.AddSecondsExact(actionElapsedBeforeCombat + Math.Max(0, mark.At - battleFrom));
            var isSelf = mark.MemberIndex == selfIndex;
            var name = spec is not null ? spec.Members[mark.MemberIndex].DisplayName : $"队友{mark.MemberIndex + 1}";
            if (mark.Respawn)
                events.Add(new SimulationEvent(at, "combat.respawned", isSelf
                    ? "原地起身：气血回满，战斗继续。" : $"队友 {name} 原地起身，气血回满。", actionId));
            else
            {
                if (isSelf)
                {
                    player.Progression.TotalDefeats += 1;
                    player.MarkDirty(PlayerSectionKind.Progression);
                    player.RecordStats(actionInstanceId, at.ToUnixTimeMilliseconds() / 1000d, new PlayerStatsDelta { Deaths = 1 });
                }
                if (isSelf) waveNames ??= FormatWaveMonsterNames(waveEnemies, gameData);
                events.Add(new SimulationEvent(at, "combat.lost", isSelf
                    ? $"阵亡：被 {waveNames} 击倒，原地调息等待复活。"
                    : $"队友 {name} 阵亡，原地调息等待复活。", actionId));
            }
        }
    }

    /// <summary>
    /// 解析「指定队友存活」策略的观察成员下标：按成员序匹配 PlayerId。
    /// 未指定、目标不在本场名册、或目标即本人时返回 -1（策略据此退化为直接复活）。
    /// </summary>
    private static int ResolveRespawnTargetIndex(ActionParticipationSpec spec, ActionParticipantSnapshot member)
    {
        if (member.RespawnPolicy != CombatRespawnPolicy.TargetAllyAlive
            || string.IsNullOrWhiteSpace(member.RespawnTargetPlayerId)) return -1;
        for (var i = 0; i < spec.Members.Count; i++)
            if (string.Equals(spec.Members[i].PlayerId, member.RespawnTargetPlayerId, StringComparison.Ordinal))
                return string.Equals(spec.Members[i].PlayerId, member.PlayerId, StringComparison.Ordinal) ? -1 : i;
        return -1;
    }

    /// <summary>只为真正挂接的队首恢复延后人数对账；纯查询和无世界恢复仍同步返回完整战态。</summary>
    public static CombatEncounterState RestoreCombatBattle(IPlayerResourceContext player, IPlayerActionState action,
        CombatEncounterDefinition encounter, GameDataCatalog gameData, bool deferTraitReconciliation = false)
    {
        var expedition = action.Expedition!;
        var waveEnemies = expedition.Enemies!;
        var selfSnapshot = expedition.PlayerState ?? new CombatantSnapshot(
            expedition.PlayerHitpoints, expedition.PlayerManapoints,
            expedition.PlayerNextAttackAtSeconds, expedition.PlayerAttackCount, expedition.PlayerThreat);
        var challenge = action.Participation?.Spec is null
            && CombatTraitRules.ChallengeCultivationPoints(selfSnapshot.Traits) > 0;
        var isDungeon = TryGetDungeon(expedition, gameData, out var dungeon);
        var isTribulation = TryGetTribulation(expedition, out var tribPathId);
        CombatTribulationTrial? tribulationTrial = null;
        // 快照恢复按恢复时点的建筑投影重解析削弱（与玩家面板「随输入漂移、越界钳制」口径一致）；追忆副本与金丹天劫不吃封魔阵削弱。
        var weaken = isDungeon || isTribulation ? 0 : player.World.EffectiveNodeBuildingEffects.MonsterWeakenRatio;
        var difficulty = action.Participation?.Spec?.Difficulty ?? action.Intent.Difficulty;
        var restoreMaxRealmLevel = action.Participation?.Spec is { Members.Count: > 0 } restoreSpec
            ? restoreSpec.Members.Max(m => m.RealmLevel)
            : player.Progression.RealmLevel;
        CombatantTemplate[] templates;
        if (expedition.PoJing is { } restored)
            templates = [PoJingCombat.Template(restored, ResolveSoloWaveSkills(player, gameData, expedition.PlayerWaveAbilities, selfSnapshot.Traits.Ids))];
        else if (isTribulation)
        {
            var (cloudTemplate, trial) = JindanTribulationRules.BuildCloudTemplate(
                tribPathId, expedition.WaveNumber, expedition.TribulationRealmLevel ?? player.Progression.RealmLevel, gameData);
            tribulationTrial = trial;
            templates = [cloudTemplate];
        }
        else
        {
            templates = waveEnemies.Select(enemy =>
            {
                var monster = isDungeon
                    ? gameData.ResolveDungeonMonster(dungeon, enemy.EnemyId, difficulty, restoreMaxRealmLevel)
                    : gameData.CombatMonsters[enemy.EnemyId];
                var scaledStats = isDungeon
                    ? DungeonDifficultyRules.ScaleMonsterStats(monster.Stats, difficulty)
                    : NodeBuildingRules.WeakenMonsterStats(CombatDifficultyRules.ScaleMonsterStats(monster.Stats, difficulty), weaken);
                return new CombatantTemplate(CombatTraitRules.ApplySoloChallenge(scaledStats, challenge), monster.Skills, monster.Id, monster.Rank);
            }).ToArray();
        }
        var respawnSeconds = isTribulation || expedition.PoJing is not null ? 0 : isDungeon ? DungeonDefinition.InBattleRespawnSeconds : InBattleRespawnSeconds(encounter);
        var wipeEndsBattle = isDungeon || isTribulation || expedition.PoJing is not null;
        CombatEncounterState battleState;
        if (action.Participation?.Spec is { } spec)
        {
            // 组队恢复：盟友模板/快照按共享剧本成员序重建，战外 Buff 消费开打定格视图。
            var selfIndex = expedition.SelfIndex;
            var allyTemplates = new CombatantTemplate[spec.Members.Count];
            var allySnapshots = new CombatantSnapshot[spec.Members.Count];
            for (var i = 0; i < spec.Members.Count; i++)
            {
                allyTemplates[i] = new CombatantTemplate(spec.Members[i].Stats, spec.Members[i].Skills);
                var snap = (i == selfIndex
                    ? selfSnapshot with { RespawnAtSeconds = expedition.PlayerRespawnAtSeconds }
                    : FindAllyCarry(expedition.Allies, i)?.State)
                    ?? throw new DomainException(DomainErrorCode.InvariantViolation,
                        $"组队远征缺少成员 {i} 的战斗快照。");
                if (snap.Hitpoints > 0)
                {
                    snap = snap with { RespawnAtSeconds = null };
                }
                else if (snap.RespawnAtSeconds is { } at && at < expedition.BattleElapsedSeconds)
                {
                    snap = snap with { RespawnAtSeconds = expedition.BattleElapsedSeconds };
                }
                allySnapshots[i] = snap;
            }
            battleState = CombatEncounterState.RestoreAllied(
                encounter.Id,
                expedition.Seed,
                allyTemplates,
                allySnapshots,
                selfIndex,
                templates,
                waveEnemies.Select(enemy => enemy.State).ToArray(),
                expedition.BattleElapsedSeconds,
                expedition.Outcome,
                SumAllyAttackCounts(allySnapshots) + SumEnemyAttackCounts(waveEnemies),
                respawnSeconds,
                wipeEndsBattle,
                deferTraitReconciliation);
            for (var i = 0; i < spec.Members.Count; i++)
            {
                var memberBuffs = spec.Members[i].ExternalBuffs;
                battleState.PlayerAllies[i].ExternalBuffStacks = buffId => SumFrozenBuffStacks(memberBuffs, buffId);
            }
        }
        else
        {
            // 玩家方技能槽与怪物同构：装配功法折叠为通用技能槽进入同一条动作时间线。
            var playerTemplate = new CombatantTemplate(
                expedition.PoJing?.OpeningStats ?? PlayerAttributeResolver.ResolveForCombat(player, gameData, selfSnapshot.Traits).ToCombatant(player.Progression.CombatExperience),
                ResolveSoloWaveSkills(player, gameData, expedition.PlayerWaveAbilities, selfSnapshot.Traits.Ids));
            battleState = CombatEncounterState.Restore(
                encounter.Id,
                expedition.Seed,
                playerTemplate,
                selfSnapshot,
                templates,
                waveEnemies.Select(enemy => enemy.State).ToArray(),
                expedition.BattleElapsedSeconds,
                expedition.Outcome,
                expedition.PlayerAttackCount + SumEnemyAttackCounts(waveEnemies),
                respawnSeconds,
                expedition.PlayerRespawnAtSeconds ?? double.PositiveInfinity,
                wipeEndsBattle,
                deferTraitReconciliation);
            // 玩家战外持久 Buff 注入触发求值视图（镜像语义与开战入口一致）。
            battleState.Player.ExternalBuffStacks = buffId
                => ActionExecutionRules.SumUnmergedActiveBuffStacks(battleState.Player, player.Buffs.Active, buffId);
        }
        for (var i = 0; i < waveEnemies.Count; i++)
            battleState.Enemies[i].DefinitionId = waveEnemies[i].EnemyId;
        if (tribulationTrial is not null)
            battleState.TribulationTrial = tribulationTrial;
        for (var i = 0; i < battleState.MemberCount; i++)
        {
            var unit = battleState.PlayerAllies[i];
            unit.ResolvedFabaoCapacity = FabaoRules.MaxMana(unit.FabaoItemId, unit.FabaoEnhancementLevel, gameData);
            if (unit.FabaoItemId.Length > 0 && unit.FabaoMana > unit.MaxFabaoMana)
                throw new DomainException(DomainErrorCode.InvariantViolation, "战斗快照法宝灵力超过装配容量。");
        }
        if (expedition.PoJing is { } saved)
            PoJingCombat.Attach(battleState, saved, gameData, restoring: true);
        AttachCombatStats(player, action, battleState, action.Participation?.Spec, gameData);
        return battleState;
    }

    /// <summary>恢复和冷消耗品求值用同一份入波技能顺序，跳过内功、空槽和符箓。</summary>
    internal static List<SkillSlot> ResolveSoloWaveSkills(IPlayerResourceContext player, GameDataCatalog data,
        CombatWaveAbility[]? frozen, IReadOnlyList<string> traitIds)
        => frozen is null
            ? SkillSlot.FromAbilitySlots(player.Loadout.AbilitySlots, data.Abilities, player.Loadout.AbilityTriggers, traitIds)
            : SkillSlot.FromAbilitySlots(frozen.Select(skill => skill.Slot).ToArray(), data.Abilities,
                frozen.Where(skill => skill.Triggers is not null)
                    .ToDictionary(skill => skill.Slot.AbilityId!, skill => skill.Triggers!, StringComparer.Ordinal), traitIds);

    /// <summary>
    /// 把行动实例账本的战斗单位统计簿挂接到遭遇战：预注册本机/盟友单位与本波怪物类型桶
    /// （同类型怪合并为 monster:{defId} 单位），账本不存在时保持 null 由结算点零成本旁路。
    /// </summary>
    private static void AttachCombatStats(IPlayerResourceContext player, IPlayerActionState action,
        CombatEncounterState battle, ActionParticipationSpec? spec, GameDataCatalog gameData)
    {
        battle.StatsBook = player.Duel.ReportFor(action.Id)?.CombatStats;
        if (battle.StatsBook is not { } book) return;
        var selfIndex = battle.SelfIndex;
        for (var i = 0; i < battle.MemberCount; i++)
            book.Register(i == selfIndex ? "player" : $"ally:{i}",
                spec?.Members[i].DisplayName ?? (i == selfIndex ? player.DisplayName : ""));
        foreach (var enemy in battle.Enemies)
            if (enemy.DefinitionId is { } definitionId)
                book.Register($"monster:{definitionId}", enemy.Name ?? ResolveMonsterDisplayName(definitionId, gameData));
    }

    /// <summary>
    /// 创建战斗行动的搜寻阶段快照。该原语只生成可持久化的阶段数据，供 ECS 的搜寻系统
    /// 作为实体组件状态写入；战斗实体创建、边界推进和奖励结算仍由各自 ECS 系统负责。
    /// </summary>
    /// <param name="spec">行动参与共享剧本规格：非空时遭遇钉死、种子取自剧本链、寻敌速度取参与者平均值、
    /// 附带盟友镜像；null 为单人池选遭遇。</param>
    /// <param name="allies">跨波携带的盟友镜像（仅参与会话）；null 时按规格冻结面板重建初始镜像。</param>
    public static CombatExpeditionState CreateCombatSearchState(
        IPlayerResourceContext player,
        CombatEncounterDefinition encounter,
        CombatExpeditionPhase phase,
        GameDataCatalog gameData,
        double completedRepeats,
        long? seed = null,
        int waveNumber = 1,
        ActionParticipationSpec? spec = null,
        IReadOnlyList<ExpeditionAllyState>? allies = null)
    {
        ArgumentNullException.ThrowIfNull(player);
        ArgumentNullException.ThrowIfNull(encounter);
        ArgumentNullException.ThrowIfNull(gameData);
        if (phase is not (CombatExpeditionPhase.InitialSearch or CombatExpeditionPhase.Search))
            throw new DomainException(DomainErrorCode.InvalidArgument, "战斗搜寻阶段无效。");
        if (!double.IsFinite(completedRepeats) || completedRepeats < 0)
            throw new DomainException(DomainErrorCode.InvalidArgument, "战斗行动完成轮次无效。");
        if (waveNumber < 1)
            throw new DomainException(DomainErrorCode.InvalidArgument, "战斗波次无效。");

        // 首波使用遭遇固定搜寻读条；波间搜寻按寻敌速度点数除数缩短（秘境副本与金丹天劫波间休整采用固定时长）。
        var isDungeon = gameData.Dungeons.TryGetValue(encounter.Id, out var dungeon);
        var isTribulation = JindanTribulationRules.IsTribulationEncounterId(encounter.Id);
        var searchSpeedPoints = spec?.SearchSpeedPoints ?? player.ResolveAttributes(gameData).SearchSpeedPoints;
        var duration = isTribulation
            ? (phase == CombatExpeditionPhase.InitialSearch ? JindanTribulationRules.InitialSearchSeconds : JindanTribulationRules.WaveRestSeconds)
            : isDungeon
                ? (phase == CombatExpeditionPhase.InitialSearch ? DungeonDefinition.InitialSearchSeconds : dungeon!.WaveRestSeconds)
                : (phase == CombatExpeditionPhase.InitialSearch
                    ? encounter.SearchSeconds
                    : encounter.RespawnSeconds * PercentValue.Multiplier(searchSpeedPoints, PercentCurveMode.NonLinear));
        if (!double.IsFinite(duration) || duration <= 0)
            throw new DomainException(DomainErrorCode.InvalidArgument, "战斗搜寻时长无效。");
        var selfIndex = spec?.SelfIndexOf(player.PlayerId) ?? 0;
        return new CombatExpeditionState(
            encounter.Id,
            phase,
            0,
            duration,
            seed ?? spec?.Seed ?? CreateSeed(encounter.Id, completedRepeats),
            0,
            player.Resources.Hitpoints,
            player.Resources.Manapoints,
            0,
            0,
            0,
            CombatOutcome.Running,
            waveNumber,
            null)
        {
            OriginNodeId = isDungeon ? dungeon!.NodeId : spec?.NodeId ?? player.World.EffectiveWorldNodeId,
            // 秘境、金丹天劫与组队远征钉死（不走节点池重锚）+ 本机成员下标 + 盟友镜像。
            IsPinned = isDungeon || isTribulation || spec is not null,
            SelfIndex = selfIndex,
            Allies = spec is null || spec.Members.Count == 1 ? null : allies ?? BuildAllyCarry(spec, selfIndex),
            DungeonId = isDungeon ? dungeon!.Id : null,
            DungeonTotalWaves = isDungeon ? dungeon!.TotalWaves : null
        };
    }

    /// <summary>按领域行动实例创建搜寻阶段的便捷重载；不会推进行动或修改玩家状态。</summary>
    public static CombatExpeditionState CreateCombatSearchState(
        IPlayerResourceContext player,
        IPlayerActionState action,
        CombatEncounterDefinition encounter,
        CombatExpeditionPhase phase,
        GameDataCatalog gameData,
        long? seed = null,
        int waveNumber = 1,
        IReadOnlyList<ExpeditionAllyState>? allies = null)
    {
        ArgumentNullException.ThrowIfNull(action);
        return CreateCombatSearchState(player, encounter, phase, gameData,
            action.CompletedRepeats, seed, waveNumber, action.Participation?.Spec, allies);
    }

    /// <summary>
    /// 把已完成的搜寻阶段转换为真实战斗入场状态。
    /// 所有战斗入场路径统一经此原语完成波次选择、秘境开局扣体、技能装配、战外 Buff、
    /// 持续消耗品补能注入、战斗账本挂接与入场日志。
    /// </summary>
    public static CombatEntryPreparation PrepareCombatEntry(
        IPlayerResourceContext player,
        IPlayerActionState action,
        ActionDefinition definition,
        CombatEncounterDefinition encounter,
        CombatExpeditionState completedSearch,
        GameDataCatalog gameData,
        AssetWallet? assetBalances,
        DateTimeOffset entryAt,
        EcsActionExecutionComponent? execution = null,
        ParticipationSessionTags? participation = null,
        IReadOnlyDictionary<AssetKey, double>? priorDeltas = null, ActionParticipationSessionEngine? session = null)
    {
        var entryOwner = participation?.Entity ?? execution?.Entity;
        ArgumentNullException.ThrowIfNull(player);
        ArgumentNullException.ThrowIfNull(action);
        ArgumentNullException.ThrowIfNull(definition);
        ArgumentNullException.ThrowIfNull(encounter);
        ArgumentNullException.ThrowIfNull(completedSearch);
        ArgumentNullException.ThrowIfNull(gameData);
        if (completedSearch.Phase is not (CombatExpeditionPhase.InitialSearch or CombatExpeditionPhase.Search)
            || (!completedSearch.DuelSeekFailed
                && completedSearch.PhaseElapsedSeconds + 1e-9 < completedSearch.PhaseDurationSeconds))
            throw new DomainException(DomainErrorCode.InvalidArgument, "战斗搜寻尚未完成，不能进入战斗。");
        var spec = action.Participation?.Spec;
        var isDungeon = TryGetDungeon(completedSearch, gameData, out var dungeon);
        var isTribulation = TryGetTribulation(completedSearch, out var tribPathId);
        var difficulty = spec?.Difficulty ?? action.Intent.Difficulty;
        Dictionary<AssetKey, double>? deltas = null;
        SimulationEventTail? events = null;

        // 秘境单人开局实扣体力（总纲 §30.2.2）：每把第 1 波入场前立即实扣，不足则直接结束行动不空转；失败/撤退不返还。
        // 组队秘境由 ActionParticipationSessionEngine 在全队准备边界统一实扣并已将 DungeonEnergyCharged 置 true。
        if (isDungeon && spec is null && !completedSearch.DungeonEnergyCharged)
        {
            var dungeonDiff = DungeonDifficultyRules.Clamp(difficulty);
            var energyCost = DungeonDifficultyRules.EnergyCost(dungeonDiff);
            var entryUnix = entryAt.ToUnixTimeMilliseconds() / 1000d;
            if (!DungeonEnergyRules.TryConsume(player.Progression.TiliValue,
                    player.Progression.TiliUpdatedAtUnixSeconds, energyCost, entryUnix,
                    out var nextTili, out var nextTiliAt))
            {
                var currentEnergy = DungeonEnergyRules.Compute(player.Progression.TiliValue,
                    player.Progression.TiliUpdatedAtUnixSeconds, entryUnix).Current;
                AddCombatEventAt(ref events, entryAt, "dungeon.energy_insufficient",
                    $"体力不足（当前 {currentEnergy}/{energyCost}），无法进入 {dungeon.Name}（{DungeonDifficultyRules.DisplayName(dungeonDiff)}）。",
                    definition.Id);
                action.RemainingRepeats = 0;
                player.FinishActionRound(action.Id, loopable: false, entryUnix);
                return new CombatEntryPreparation(null, completedSearch,
                    deltas ?? new Dictionary<AssetKey, double>(), events?.View ?? [], true);
            }
            player.Progression.TiliValue = nextTili;
            player.Progression.TiliUpdatedAtUnixSeconds = nextTiliAt;
            player.MarkDirty(PlayerSectionKind.Progression);
            completedSearch = completedSearch with { DungeonEnergyCharged = true };
            AddCombatEventAt(ref events, entryAt, "dungeon.started",
                $"消耗 {energyCost} 点体力，踏入 {dungeon.Name}（{DungeonDifficultyRules.DisplayName(dungeonDiff)}）！",
                definition.Id);
            if (player.Resources.Hitpoints > 0)
                ActionExecutionRules.CommitLoadoutHandoff(player, action,
                    ActionExecutionRules.ResolveLoadoutHandoff(player, action, gameData, assetBalances, priorDeltas),
                    gameData, entryAt, ref events, assetBalances, priorDeltas, execution);
        }

        using var waveLoadout = action.FrozenLoadout is { } normal
            ? CombatLoadouts.Enter(player, completedSearch.PoJing is null && !isDungeon && !isTribulation && EncounterWaveSelector.IsBossRound(encounter, completedSearch.WaveNumber)
                ? normal.BossPreset ?? normal : normal, gameData)
            : null;
        IReadOnlyList<CombatMonsterDefinition> wave = [];
        CombatTribulationTrial? tribulationTrial = null;
        CombatantTemplate[] enemyTemplates;
        string waveNames;
        if (spec is null && action.FrozenLoadout is null) QiwuRules.RefreshActiveEffects(player, gameData);
        var soloStats = spec is null ? player.ResolveAttributes(gameData).ToCombatant(player.Progression.CombatExperience) : null;
        if (completedSearch.PoJing is { } opening)
        {
            var trial = opening with
            {
                OpeningStats = soloStats!,
                DanMaxHp = opening.Stage == PoJingTrial.XinMo ? 0
                    : soloStats!.MaxHitpoints + FabaoRules.MaxJindanMana(player, soloStats.MaxManapoints)
            };
            completedSearch = completedSearch with { PoJing = trial };
            enemyTemplates = [PoJingCombat.Template(trial,
                ResolveSoloWaveSkills(player, gameData, null, soloStats!.Traits ?? []))];
            waveNames = trial.EnemyName;
        }
        else if (isTribulation)
        {
            var (cloudTemplate, trial) = JindanTribulationRules.BuildCloudTemplate(
                tribPathId, completedSearch.WaveNumber, completedSearch.TribulationRealmLevel ?? player.Progression.RealmLevel, gameData);
            tribulationTrial = trial;
            enemyTemplates = [cloudTemplate];
            waveNames = cloudTemplate.Name ?? JindanTribulationRules.CloudForWave(completedSearch.WaveNumber).Name;
        }
        else
        {
            if (isDungeon)
            {
                var maxPartyRealmLevel = spec is { Members.Count: > 0 } ? spec.Members.Max(m => m.RealmLevel) : player.Progression.RealmLevel;
                var waveDef = dungeon.GetWave(completedSearch.WaveNumber);
                var resolvedWave = new CombatMonsterDefinition[waveDef.EnemyIds.Count];
                for (var i = 0; i < waveDef.EnemyIds.Count; i++)
                    resolvedWave[i] = gameData.ResolveDungeonMonster(dungeon, waveDef.EnemyIds[i], difficulty, maxPartyRealmLevel);
                wave = resolvedWave;
            }
            else
            {
                wave = EncounterWaveSelector.Select(encounter, gameData.CombatMonsters,
                    completedSearch.Seed, completedSearch.WaveNumber);
            }
            // 节点封魔阵类削弱：仅野外遭遇生效；秘境强度严格由「副本基础配表 × 难度双轴倍率」唯一决定。
            var weaken = isDungeon ? 0 : player.World.EffectiveNodeBuildingEffects.MonsterWeakenRatio;
            var challenge = CombatTraitRules.ContainsTrait(soloStats?.Traits, CombatTraitRules.ZhenzhengDeZhandouTraitId);
            enemyTemplates = wave.Select(monster =>
            {
                var scaledStats = isDungeon
                    ? DungeonDifficultyRules.ScaleMonsterStats(monster.Stats, difficulty)
                    : NodeBuildingRules.WeakenMonsterStats(CombatDifficultyRules.ScaleMonsterStats(monster.Stats, difficulty), weaken);
                return new CombatantTemplate(CombatTraitRules.ApplySoloChallenge(scaledStats, challenge), monster.Skills, monster.Id, monster.Rank);
            }).ToArray();
            waveNames = string.Join("、", wave.Select(monster => monster.Name));
        }
        var respawnSeconds = isTribulation || completedSearch.PoJing is not null ? 0 : isDungeon ? DungeonDefinition.InBattleRespawnSeconds : InBattleRespawnSeconds(encounter);
        var wipeEndsBattle = isDungeon || isTribulation || completedSearch.PoJing is not null;
        CombatEncounterState battle;
        double? preEntryHp = null;
        double? preEntryMp = null;
        if (spec is not null)
        {
            // 组队入场：全部成员以开打定格面板为盟友阵列（总纲 §21.13），本机成员也不例外——
            // 战外 Buff/技能冷却一律消费冻结值，否则各成员模拟里同一单位状态不同步。
            var selfIndex = completedSearch.SelfIndex;
            var allyTemplates = new CombatantTemplate[spec.Members.Count];
            for (var i = 0; i < spec.Members.Count; i++)
                allyTemplates[i] = new CombatantTemplate(spec.Members[i].Stats, spec.Members[i].Skills);
            battle = CombatEncounterState.CreateAlliedRoster(encounter.Id, completedSearch.Seed,
                allyTemplates, selfIndex, enemyTemplates, respawnSeconds, wipeEndsBattle);
            SeedOriginalTraits(battle);
            var carried = completedSearch.Allies;
            for (var i = 0; i < spec.Members.Count; i++)
            {
                var member = spec.Members[i];
                var unit = battle.PlayerAllies[i];
                // 复活时机策略随开打定格注入：本人设定决定自己倒地后的起身时机（总纲 §7.9.4.1）。
                // 目标下标按成员序解析——目标不在册时 -1，策略退化为直接复活。
                unit.RespawnPolicy = member.RespawnPolicy;
                unit.RespawnTargetIndex = ResolveRespawnTargetIndex(spec, member);
                if (i == selfIndex)
                {
                    // 本机成员入场镜像 = 战外资源池（战间回复已入账），上限按冻结面板钳制——
                    // 会话期间换装漂移不进入共享战斗，否则各成员推演的同一单位不逐位一致。
                    unit.Hitpoints = Math.Clamp(player.Resources.Hitpoints, 0, member.Stats.MaxHitpoints);
                    unit.Manapoints = Math.Clamp(player.Resources.Manapoints, 0, member.Stats.MaxManapoints);
                    player.Combat.Skills.ApplyTo(unit);
                    CombatBuffTags.ImportCarry(battle, unit, player.Combat.Buffs, entryOwner);
                }
                else
                {
                    var carry = FindAllyCarry(carried, i);
                    unit.Hitpoints = Math.Clamp(carry?.State.Hitpoints ?? member.InitialHitpoints, 0, member.Stats.MaxHitpoints);
                    unit.Manapoints = Math.Clamp(carry?.State.Manapoints ?? member.InitialManapoints, 0, member.Stats.MaxManapoints);
                    (carry?.CombatSkills ?? member.CombatSkills)?.ApplyTo(unit);
                    CombatBuffTags.ImportCarry(battle, unit, carry?.CombatBuffs ?? member.CombatBuffs, entryOwner);
                }
                // 会话只创建一份战斗，入场倒地者的复活时钟必须覆盖全部成员。
                if (!unit.IsAlive && respawnSeconds > 0)
                {
                    var carryRemaining = i == selfIndex
                        ? completedSearch.PlayerRespawnAtSeconds
                        : FindAllyCarry(carried, i)?.State.RespawnAtSeconds;
                    if (carryRemaining is <= 0)
                    {
                        unit.Hitpoints = member.Stats.MaxHitpoints;
                        unit.SyncDerivedStacks();
                        unit.RespawnAtSeconds = double.PositiveInfinity;
                        unit.RespawnDeadlineSeconds = double.PositiveInfinity;
                        if (i == selfIndex) player.Resources.Hitpoints = member.Stats.MaxHitpoints;
                    }
                    else
                    {
                        unit.RespawnAtSeconds = battle.ElapsedSeconds + (carryRemaining is > 0
                            ? Math.Min(carryRemaining.Value, respawnSeconds)
                            : respawnSeconds);
                        // 波间携带的倒地者在新波及时钟上重设等待硬上限：跨波沿用旧绝对时刻会失准，
                        // 恒为 +∞ 又会让策略条件不成立时无界等待（自然边界落 +∞ 直接破坏推进）。
                        unit.RespawnDeadlineSeconds = battle.ElapsedSeconds + respawnSeconds * 2;
                    }
                }
                unit.ExternalBuffStacks = buffId => SumFrozenBuffStacks(member.ExternalBuffs, buffId);
                // 持续消耗品 Buff 按开打定格剩余秒数注入（无台账直推路径兜底）：
                // 回复类（WallClock）按会话墙钟折算，纯战斗类（CombatClock）寻怪冻结不扣；
                // 正式组队会话随后由 OverlaySessionSustained 按台账剩余时钟权威覆盖。
                if (member.SustainedBuffs is { } sustained)
                {
                    var entryAtUnix = entryAt.ToUnixTimeMilliseconds() / 1000d;
                    var sessionElapsed = Math.Max(0, entryAtUnix - spec.StartedAtUnixSeconds);
                    foreach (var frozen in sustained)
                    {
                        if (frozen.TeamWide) continue;
                        var sustainedRemaining = BuffEffectRegistry.ResolveClockScope(frozen.Effects) == BuffClockScope.WallClock
                            ? frozen.RemainingSeconds - sessionElapsed
                            : frozen.RemainingSeconds;
                        if (sustainedRemaining <= 0) continue;
                        CombatBuffTags.Set(battle, unit, new CombatBuffState(frozen.BuffId, battle.ElapsedSeconds + sustainedRemaining,
                            frozen.Stacks, frozen.Name, ResetOnWave: true,
                            Effects: frozen.Effects, StatRatios: frozen.StatRatios), entryOwner);
                    }
                }
            }
            // 阵法类持续消耗品 Buff 全队生效：第二遍把全部成员的 TeamWide 定格条目散布到己方阵列
            // （成员序即注入序，同 buffId 后者覆盖——与战内 Buff RemoveAll+Add 口径一致）。
            {
                var entryAtUnix = entryAt.ToUnixTimeMilliseconds() / 1000d;
                var sessionElapsed = Math.Max(0, entryAtUnix - spec.StartedAtUnixSeconds);
                for (var sourceIndex = 0; sourceIndex < spec.Members.Count; sourceIndex++)
                {
                    if (spec.Members[sourceIndex].SustainedBuffs is not { } sustained) continue;
                    foreach (var frozen in sustained)
                    {
                        if (!frozen.TeamWide) continue;
                        var sustainedRemaining = BuffEffectRegistry.ResolveClockScope(frozen.Effects) == BuffClockScope.WallClock
                            ? frozen.RemainingSeconds - sessionElapsed
                            : frozen.RemainingSeconds;
                        if (sustainedRemaining <= 0) continue;
                        for (var unitIndex = 0; unitIndex < battle.PlayerAllies.Count; unitIndex++)
                        {
                            var target = battle.PlayerAllies[unitIndex];
                            CombatBuffTags.Set(battle, target, new CombatBuffState(frozen.BuffId, battle.ElapsedSeconds + sustainedRemaining,
                                frozen.Stacks, frozen.Name, ResetOnWave: true,
                                Effects: frozen.Effects, StatRatios: frozen.StatRatios), entryOwner);
                        }
                    }
                }
            }
        }
        else
        {
            battle = CombatEncounterState.CreateAlliedRoster(
                encounter.Id,
                completedSearch.Seed,
                [new CombatantTemplate(soloStats!,
                    SkillSlot.FromAbilitySlots(player.Loadout.AbilitySlots, gameData.Abilities, player.Loadout.AbilityTriggers, soloStats!.Traits))],
                0, enemyTemplates, respawnSeconds, wipeEndsBattle);
            SeedOriginalTraits(battle);
            preEntryHp = Math.Clamp(player.Resources.Hitpoints, 0, player.Resources.MaxHitpoints);
            preEntryMp = Math.Clamp(player.Resources.Manapoints, 0, player.Resources.MaxManapoints);
            battle.Player.Hitpoints = preEntryHp.Value;
            battle.Player.Manapoints = preEntryMp.Value;
            FabaoResources.Enter(player, battle.Player, gameData);
            var entryUnix = entryAt.ToUnixTimeMilliseconds() / 1000d;
            battle.Player.ExternalBuffStacks = buffId
                => ActionExecutionRules.SumUnmergedActiveBuffStacks(battle.Player, player.Buffs.Active, buffId,
                    entryUnix + battle.ElapsedSeconds);
            player.Combat.Skills.ApplyTo(battle.Player);
            CombatBuffTags.ImportCarry(battle, battle.Player, AttackConversionRules.WithoutConversion(player.Combat.Buffs), entryOwner);
            var soloCarry = completedSearch.SoloConversionCarry;
            if (soloCarry is not null
                && !CombatTraitRules.ContainsTrait(soloStats!.Traits, CombatTraitRules.ShengjiZhanfangTraitId)
                && soloCarry.Buffs.Any(static b => b.BuffId == CombatTraitRules.ShengjiZhanfangBuffId))
            {
                var remainingCarry = soloCarry.Buffs
                    .Where(static b => b.BuffId != CombatTraitRules.ShengjiZhanfangBuffId)
                    .ToArray();
                soloCarry = remainingCarry.Length > 0 ? new PlayerCombatBuffState(remainingCarry) : null;
            }
            CombatBuffTags.ImportCarry(battle, battle.Player, soloCarry, entryOwner);
            InjectCombatOnlyActiveBuffs(player, battle, entryUnix, entryOwner);
        }
        for (var i = 0; i < wave.Count; i++) battle.Enemies[i].DefinitionId = wave[i].Id;
        if (tribulationTrial is not null)
        {
            battle.TribulationTrial = tribulationTrial;
            if (player.Progression.Jindan.FailureStacks > 0)
                CombatBuffTags.Set(battle, battle.Player, JindanTribulationRules.CreateFailureBuff(player.Progression.Jindan.FailureStacks), entryOwner);
            // 劫云开战自带「劫气消散」（常规 1%/s，须弥 2%/s）；青华/沧溟按道途为玩家挂天象环境状态。
            if (battle.Enemies.Count > 0)
                CombatBuffTags.Set(battle, battle.Enemies[0], JindanTribulationRules.CreateCloudSelfDecayBuff(tribulationTrial.CloudSelfDecayRatioPerSecond), entryOwner);
            if (JindanTribulationRules.CreatePlayerEnvironmentBuff(tribulationTrial) is { } playerEnvBuff)
                CombatBuffTags.Set(battle, battle.Player, playerEnvBuff, entryOwner);
        }
        AttachCombatStats(player, action, battle, spec, gameData);

        if (battle.Player.Hitpoints <= 0 && spec is null)
        {
            if (entryOwner is not null)
            {
                entryOwner.RemoveComponent<CombatInitialTraitsInboxComponent>();
                entryOwner.RemoveComponent<CombatAliveTraitInboxComponent>();
                entryOwner.RemoveComponent<CombatBuffInboxComponent>();
            }
            action.Status = ActionQueueStatus.Blocked;
            action.Expedition = completedSearch;
            AddCombatEventAt(ref events, entryAt, "combat.downed", $"气血衰竭，无法迎战：{waveNames}。", definition.Id);
            if (player.Settings.LoopEnabled && player.Actions.Count > 1 && !AllActionsBlocked(player.Actions))
                player.RotateActionToTail(action.Id);
            return new CombatEntryPreparation(null, completedSearch,
                deltas ?? new Dictionary<AssetKey, double>(), events?.View ?? [], true);
        }
        if (battle.Player.Hitpoints <= 0 && spec is not null)
        {
            // 组队入场即倒地（开打定格气血为 0）：共享剧本照常开打，本机成员按倒地口径登记——
            // 原地复活遭遇进入复活读条，否则等波次清空满状态起身；会话行动不可阻塞/轮转离队首。
            if (respawnSeconds > 0)
            {
                var carryRemaining = completedSearch.PlayerRespawnAtSeconds;
                if (carryRemaining is <= 0)
                {
                    battle.Player.Hitpoints = player.Resources.MaxHitpoints;
                    battle.Player.SyncDerivedStacks();
                    battle.Player.RespawnAtSeconds = double.PositiveInfinity;
                    battle.Player.RespawnDeadlineSeconds = double.PositiveInfinity;
                    player.Resources.Hitpoints = player.Resources.MaxHitpoints;
                }
                else
                {
                    battle.Player.RespawnAtSeconds = battle.ElapsedSeconds + (carryRemaining is > 0
                        ? Math.Min(carryRemaining.Value, respawnSeconds)
                        : respawnSeconds);
                    // 与盟友同口径：倒地入场同样受等待硬上限约束，条件不成立也不得无界等待。
                    battle.Player.RespawnDeadlineSeconds = battle.ElapsedSeconds + respawnSeconds * 2;
                    AddCombatEventAt(ref events, entryAt, "combat.downed",
                        $"你以倒地状态随队迎战：{waveNames}。", definition.Id);
                }
            }
        }

        var atUnix = entryAt.ToUnixTimeMilliseconds() / 1000d;
        if (spec is null)
        {
            // 持续消耗品补能/注入只对本机钱包生效；参与会话消费开打定格画面，不走实时槽位。
            CombatSustainedItemSystem.Apply(execution, player, gameData, assetBalances, battle,
                action.Id, definition.Id, entryAt, ref deltas, ref events);
        }
        if (completedSearch.PoJing is { } start)
            PoJingCombat.Attach(battle, start, gameData, restoring: false);
        // 此时携带 Buff、实际资源和持续槽都已落地；正式遭遇在零秒反应前消费最后一次人数对账。
        session?.EnterBattleResources(battle);
        if (participation is not null) participation.BeginBattle(battle, entryAt);
        else if (execution is not null) CombatInitialTraitDispatch.StartPve(EcsActionSession.AttachCombat(execution, battle, entryAt));
        else
        {
            CombatEventAdvanceSystem.RunInIsolatedHost(battle, CombatInitialTraitDispatch.StartPve);
        }
        var combatState = CaptureCombatState(battle, completedSearch with
        {
            Phase = CombatExpeditionPhase.Combat,
            PhaseElapsedSeconds = 0,
            PhaseDurationSeconds = 0,
            SoloConversionCarry = null,
            Outcome = CombatOutcome.Running,
            DuelSeekFailed = false,
            PlayerWaveAbilities = spec is null ? PlayerLoadoutPresets.CaptureWaveAbilities(player.Loadout) : null,
            // 波间搜寻保留的上一波终局事件到此失效：新一波敌人的单位序号从 0 重新编号，
            // 残留事件会命中新目标重放幽灵跳字与受击，入场必须清空。
            RecentEvents = null,
            EntryPreCombatHitpoints = preEntryHp,
            EntryPreCombatManapoints = preEntryMp
        });
        action.ProgressSeconds = 0;
        action.Expedition = combatState;
        // 恰好停在入波边界也要发布已排定的首招，不等待下一次战斗推进才同步吟唱与冷却。
        if (spec is null)
        {
            player.Resources.Hitpoints = battle.Player.Hitpoints;
            player.Resources.Manapoints = battle.Player.Manapoints;
            player.Combat.Skills = PlayerCombatSkillState.FromCombatant(battle.Player, battle.ElapsedSeconds);
            player.MarkDirty(PlayerSectionKind.Combat);
        }
        player.RecordStats(action.Id, atUnix, new PlayerStatsDelta { Encounters = 1 });
        AddCombatEventAt(ref events, entryAt, "combat.started",
            completedSearch.PoJing is not null ? $"破境开始：{waveNames}。" : isTribulation
                ? $"第 {completedSearch.WaveNumber}/{JindanTribulationRules.TotalWaves} 重天劫降临：{waveNames}！"
                : isDungeon
                    ? $"追忆第 {completedSearch.WaveNumber}/{dungeon.TotalWaves} 波：遭遇 {waveNames}。"
                    : $"遭遇妖兽：{waveNames}。",
            definition.Id);
        return new CombatEntryPreparation(battle, combatState,
            deltas ?? new Dictionary<AssetKey, double>(), events?.View ?? [], false);

        void SeedOriginalTraits(CombatEncounterState state)
        {
            if (entryOwner is not null) CombatInitialTraitDispatch.Initialize(entryOwner, state);
            else CombatEventAdvanceSystem.RunOnIsolatedEntity(owner =>
            {
                CombatInitialTraitDispatch.Initialize(owner, state);
                return true;
            });
        }
    }


    /// <summary>
    /// 斗法剧本回放推进：结果在撮合时已确定性锁定，本相位只按时间轴回放事件并结算归属与实际消耗品扣件。
    /// 战斗期间任何配置修改不影响剧本；玩家主动结束行动走 ApplyDuelForfeit 判负路径，仅扣减已回放事件。
    /// </summary>
    private static void AdvanceDuelPlayback(
        IPlayerResourceContext player,
        IPlayerActionState action,
        ActionDefinition definition,
        CombatEncounterDefinition encounter,
        GameDataCatalog gameData,
        AssetWallet? assetBalances,
        DateTimeOffset from,
        DateTimeOffset target,
        ref double remainingSeconds,
        ref Dictionary<AssetKey, double>? deltas,
        ref SimulationEventTail? events,
        EcsActionExecutionComponent? execution)
    {
        var expedition = action.Expedition!;
        var playback = expedition.Duel ?? throw new DomainException(DomainErrorCode.InvariantViolation, "斗法回放载荷缺失。");
        var elapsedBefore = (target - from).TotalSeconds - remainingSeconds;
        var step = playback.Resolved ? 0 : Math.Min(remainingSeconds, Math.Max(0, playback.DurationSeconds - expedition.BattleElapsedSeconds));
        remainingSeconds -= step;
        var playbackFrom = expedition.BattleElapsedSeconds;
        var playbackTo = Math.Min(playbackFrom + step, playback.DurationSeconds);
        var cursor = (int)playback.EventCursor;
        var selfUnitIndex = playback.SelfUnitIndex;
        var selfUnits = playback.SelfUnits is { Count: > 0 } ? playback.SelfUnits.ToArray() : null;
        var opponentUnits = playback.OpponentUnits is { Count: > 0 } ? playback.OpponentUnits.ToArray() : null;
        var viewerHp = expedition.PlayerHitpoints;
        var opponentHp = playback.OpponentHitpoints;
        var viewerMp = expedition.PlayerManapoints;
        var opponentMp = playback.OpponentManapoints;
        var sustainedClock = playbackFrom;
        var endAt = from.AddSecondsExact(elapsedBefore + Math.Max(0, playbackTo - playbackFrom));
        var endUnix = endAt.ToUnixTimeMilliseconds() / 1000d;
        List<CombatEvent>? tailCombatEvents = null;

        DateTimeOffset WallAt(double battleSeconds)
            => from.AddSecondsExact(elapsedBefore + Math.Max(0, battleSeconds - playbackFrom));

        bool IsSelfActor(DuelScriptEvent frame)
            => frame.AttackerIsInitiator == playback.ViewerIsInitiator && frame.AttackerUnitIndex == selfUnitIndex;

        void ApplyDuelResources(DuelScriptEvent frame)
        {
            var frameTargetIsViewerSide = frame.TargetIsInitiator == playback.ViewerIsInitiator;
            var frameAttackerIsViewerSide = frame.AttackerIsInitiator == playback.ViewerIsInitiator;
            var targetIdx = frame.TargetUnitIndex;
            var attackerIdx = frame.AttackerUnitIndex;

            if (frameTargetIsViewerSide)
            {
                if (targetIdx == selfUnitIndex)
                {
                    viewerHp = frame.TargetHitpointsAfter;
                    viewerMp = frame.TargetManapointsAfter;
                    frame.ApplyDuelMana(player.Resources);
                }
                if (selfUnits is not null && (uint)targetIdx < (uint)selfUnits.Length)
                {
                    selfUnits[targetIdx] = selfUnits[targetIdx] with
                    {
                        Hitpoints = Math.Clamp(frame.TargetHitpointsAfter, 0, selfUnits[targetIdx].Stats.MaxHitpoints),
                        Manapoints = Math.Clamp(frame.TargetManapointsAfter, 0, selfUnits[targetIdx].Stats.MaxManapoints),
                        Shield = Math.Max(0, frame.TargetShieldAfter)
                    };
                }
            }
            else
            {
                if (targetIdx == 0)
                {
                    opponentHp = frame.TargetHitpointsAfter;
                    opponentMp = frame.TargetManapointsAfter;
                }
                if (opponentUnits is not null && (uint)targetIdx < (uint)opponentUnits.Length)
                {
                    opponentUnits[targetIdx] = opponentUnits[targetIdx] with
                    {
                        Hitpoints = Math.Clamp(frame.TargetHitpointsAfter, 0, opponentUnits[targetIdx].Stats.MaxHitpoints),
                        Manapoints = Math.Clamp(frame.TargetManapointsAfter, 0, opponentUnits[targetIdx].Stats.MaxManapoints),
                        Shield = Math.Max(0, frame.TargetShieldAfter)
                    };
                }
            }

            if (frameAttackerIsViewerSide)
            {
                if (attackerIdx == selfUnitIndex)
                    viewerMp = frame.AttackerManapointsAfter;
                if (selfUnits is not null && (uint)attackerIdx < (uint)selfUnits.Length)
                {
                    selfUnits[attackerIdx] = selfUnits[attackerIdx] with
                    {
                        Manapoints = Math.Clamp(frame.AttackerManapointsAfter, 0, selfUnits[attackerIdx].Stats.MaxManapoints),
                        Shield = Math.Max(0, frame.AttackerShieldAfter)
                    };
                }
            }
            else
            {
                if (attackerIdx == 0)
                    opponentMp = frame.AttackerManapointsAfter;
                if (opponentUnits is not null && (uint)attackerIdx < (uint)opponentUnits.Length)
                {
                    opponentUnits[attackerIdx] = opponentUnits[attackerIdx] with
                    {
                        Manapoints = Math.Clamp(frame.AttackerManapointsAfter, 0, opponentUnits[attackerIdx].Stats.MaxManapoints),
                        Shield = Math.Max(0, frame.AttackerShieldAfter)
                    };
                }
            }
        }

        string UnitEventId(bool isInitiatorSide, int unitIndex)
        {
            var isViewerSide = isInitiatorSide == playback.ViewerIsInitiator;
            if (!isViewerSide) return $"enemy:{unitIndex}";
            return unitIndex == selfUnitIndex ? "player" : $"ally:{unitIndex}";
        }

        // 帧记账与日志合并分离：血蓝镜像与功法经验逐帧结算，战报按同次施放合并产出。
        void ApplyDuelFrame(DuelScriptEvent frame)
        {
            // 斗法本方本人施放功法计每次 1 点功法经验；消耗品、队友与镜像施放不入账。
            if (IsSelfActor(frame) && frame.AbilityId is { } frameAbility
                && gameData.Abilities.ContainsKey(frameAbility))
                GrantAbilityUseExperience(player, action.Id, frameAbility,
                    WallAt(frame.AtSeconds).ToUnixTimeMilliseconds() / 1000d);
            ApplyDuelResources(frame);
        }

        void RecordTailCombatEvent(DuelScriptEvent frame)
        {
            if (frame.AbilityNameOverride == DuelScriptEvent.SustainedActivateMarker) return;
            if (frame.AbilityId is null && frame.AttackerIsInitiator == frame.TargetIsInitiator
                && frame.AttackerUnitIndex == frame.TargetUnitIndex && frame.Damage == 0 && frame.Healing == 0)
                return;
            (tailCombatEvents ??= []).Add(new CombatEvent(
                frame.AtSeconds,
                UnitEventId(frame.AttackerIsInitiator, frame.AttackerUnitIndex),
                UnitEventId(frame.TargetIsInitiator, frame.TargetUnitIndex),
                frame.Damage,
                frame.Hit,
                CombatDamageKind.Physical,
                frame.TargetHitpointsAfter)
            {
                Critical = frame.Critical,
                Break = frame.Break,
                Parried = frame.Parried,
                AbilityId = frame.AbilityId,
                AbilityNameOverride = frame.AbilityNameOverride,
                Healing = frame.Healing,
                AttackerManapointsAfter = frame.AttackerManapointsAfter,
                TargetManapointsAfter = frame.TargetManapointsAfter,
                AttackerShieldAfter = frame.AttackerShieldAfter,
                TargetShieldAfter = frame.TargetShieldAfter
            });
        }

        string DuelLabel(bool initiatorSide, int unitIndex)
        {
            var isViewerSide = initiatorSide == playback.ViewerIsInitiator;
            if (isViewerSide)
            {
                if (unitIndex == selfUnitIndex) return "你";
                if (selfUnits is not null && (uint)unitIndex < (uint)selfUnits.Length)
                    return selfUnits[unitIndex].DisplayName;
                return "队友";
            }
            if (opponentUnits is not null && (uint)unitIndex < (uint)opponentUnits.Length)
                return opponentUnits[unitIndex].DisplayName;
            return playback.OpponentName;
        }
        // 回放游标前的事件已全部应用过；未裁决前游标到 playbackTo 之间的事件逐条应用并写日志（已弃战/对方弃战则直接结算终局，不再回放后续事件）。
        // 普攻帧不落日志；同一次施放的连续帧（同出手方+技能+时刻）合并为一条施放行。
        for (var i = cursor; !playback.Resolved && i < playback.Events.Count; i++)
        {
            var duelEvent = playback.Events[i];
            if (duelEvent.AtSeconds > playbackTo + 1e-9) break;
            var drainStep = Math.Max(0, duelEvent.AtSeconds - sustainedClock);
            if (drainStep > 0)
            {
                DrainCombatSustainedSlots(player, gameData, drainStep, WallAt(duelEvent.AtSeconds), definition.Id, ref events);
                sustainedClock += drainStep;
            }
            cursor = i + 1;

            if (duelEvent.AbilityNameOverride == DuelScriptEvent.SustainedActivateMarker)
            {
                ApplyDuelResources(duelEvent);
                if (IsSelfActor(duelEvent)
                    && duelEvent.AbilityId is { } sustainedItemId
                    && gameData.Items.TryGetValue(new ItemId(sustainedItemId), out var sustainedItem)
                    && sustainedItem.Consumable is { IsContinuous: true, DurationSeconds: > 0, Durable: false } sustainedConsumable)
                {
                    var eventAt = WallAt(duelEvent.AtSeconds);
                    var use = new DuelPlaybackItemUse(action.Id, sustainedItem, sustainedConsumable,
                        eventAt.ToUnixTimeMilliseconds() / 1000d, endUnix, duelEvent);
                    if (ConsumeDuelPlaybackItem(execution, player, gameData, assetBalances, use, ref deltas))
                    {
                        (events ??= new()).Add(new SimulationEvent(eventAt, "auto-use.activated",
                            $"自动使用 {sustainedItem.Name}，可生效 {sustainedConsumable.DurationSeconds:0.######} 秒。",
                            null, duelEvent.ConsumableSaved ? null : new Dictionary<ItemId, double> { [sustainedItem.Id] = -1d }));
                    }
                }
                continue;
            }

            if (duelEvent.AbilityId is { } itemKey
                && new ItemId(itemKey) is { IsValid: true } consumableItemId
                && gameData.Items.TryGetValue(consumableItemId, out var instantItem)
                && instantItem.Consumable is { IsContinuous: false, Durable: false } instantConsumable)
            {
                ApplyDuelResources(duelEvent);
                RecordTailCombatEvent(duelEvent);
                var itemCastEnd = i + 1;
                var totalStrikeDamage = duelEvent.Damage;
                var anyStrikeHit = duelEvent.Hit;
                var anyStrikeCrit = duelEvent.Critical;
                var isAoEInstantStrike = instantConsumable.Strike is { } st
                    && string.Equals(st.TargetType, "allEnemies", StringComparison.Ordinal);
                HashSet<int>? seenTargets = isAoEInstantStrike ? [duelEvent.TargetUnitIndex] : null;
                while (isAoEInstantStrike
                    && itemCastEnd < playback.Events.Count
                    && playback.Events[itemCastEnd].AtSeconds == duelEvent.AtSeconds
                    && playback.Events[itemCastEnd].AbilityId == duelEvent.AbilityId
                    && playback.Events[itemCastEnd].AttackerIsInitiator == duelEvent.AttackerIsInitiator
                    && playback.Events[itemCastEnd].AttackerUnitIndex == duelEvent.AttackerUnitIndex
                    && playback.Events[itemCastEnd].AbilityNameOverride == duelEvent.AbilityNameOverride
                    && seenTargets!.Add(playback.Events[itemCastEnd].TargetUnitIndex))
                {
                    cursor = itemCastEnd + 1;
                    var extraStrikeFrame = playback.Events[itemCastEnd];
                    ApplyDuelResources(extraStrikeFrame);
                    RecordTailCombatEvent(extraStrikeFrame);
                    totalStrikeDamage += extraStrikeFrame.Damage;
                    anyStrikeHit |= extraStrikeFrame.Hit;
                    anyStrikeCrit |= extraStrikeFrame.Critical;
                    itemCastEnd++;
                }
                var eventAt = WallAt(duelEvent.AtSeconds);
                if (IsSelfActor(duelEvent))
                {
                    var use = new DuelPlaybackItemUse(action.Id, instantItem, instantConsumable,
                        eventAt.ToUnixTimeMilliseconds() / 1000d, endUnix, duelEvent);
                    if (ConsumeDuelPlaybackItem(execution, player, gameData, assetBalances, use, ref deltas))
                        RecordDuelInstantItem(ref events, instantItem, instantConsumable, eventAt,
                            totalStrikeDamage, anyStrikeHit, anyStrikeCrit, duelEvent.ConsumableSaved);
                }
                else if (instantConsumable.Strike is not null)
                {
                    var clauses = new List<string>(itemCastEnd - i);
                    for (var j = i; j < itemCastEnd; j++)
                    {
                        var member = playback.Events[j];
                        AppendCastClause(clauses, DuelLabel(member.TargetIsInitiator, member.TargetUnitIndex), member.Hit,
                            member.Damage, member.Healing, member.Critical, member.Break, member.Parried);
                    }
                    var builder = BeginCastMessage(DuelLabel(duelEvent.AttackerIsInitiator, duelEvent.AttackerUnitIndex), itemKey, gameData);
                    AppendCastClauses(builder, clauses);
                    AddCombatEventAt(ref events, eventAt, "combat.skill", builder.Append('。').ToString(), definition.Id);
                }
                i = itemCastEnd - 1;
                continue;
            }

            ApplyDuelFrame(duelEvent);
            RecordTailCombatEvent(duelEvent);
            if (duelEvent.AbilityId is null) continue;
            var castEnd = i + 1;
            while (castEnd < playback.Events.Count
                && playback.Events[castEnd].AtSeconds == duelEvent.AtSeconds
                && playback.Events[castEnd].AbilityId == duelEvent.AbilityId
                && playback.Events[castEnd].AttackerIsInitiator == duelEvent.AttackerIsInitiator
                && playback.Events[castEnd].AttackerUnitIndex == duelEvent.AttackerUnitIndex
                && playback.Events[castEnd].AbilityNameOverride == duelEvent.AbilityNameOverride)
            {
                cursor = castEnd + 1;
                var extraFrame = playback.Events[castEnd];
                ApplyDuelFrame(extraFrame);
                RecordTailCombatEvent(extraFrame);
                castEnd++;
            }
            var abilityClauses = new List<string>(castEnd - i);
            for (var j = i; j < castEnd; j++)
            {
                var member = playback.Events[j];
                AppendCastClause(abilityClauses, DuelLabel(member.TargetIsInitiator, member.TargetUnitIndex), member.Hit, member.Damage, member.Healing, member.Critical, member.Break, member.Parried);
            }
            var abilityBuilder = BeginCastMessage(DuelLabel(duelEvent.AttackerIsInitiator, duelEvent.AttackerUnitIndex), duelEvent.AbilityId, gameData,
                duelEvent.AbilityNameOverride);
            AppendCastClauses(abilityBuilder, abilityClauses);
            AddCombatEventAt(ref events, WallAt(duelEvent.AtSeconds),
                "combat.skill", abilityBuilder.Append('。').ToString(), definition.Id);
            i = castEnd - 1;
        }
        var tailDrain = Math.Max(0, playbackTo - sustainedClock);
        if (tailDrain > 0)
            DrainCombatSustainedSlots(player, gameData, tailDrain, endAt, definition.Id, ref events);

        var updated = expedition with
        {
            BattleElapsedSeconds = playbackTo,
            PlayerHitpoints = viewerHp,
            PlayerManapoints = viewerMp,
            Duel = playback with
            {
                EventCursor = cursor,
                OpponentHitpoints = opponentHp,
                OpponentManapoints = opponentMp,
                SelfUnits = selfUnits,
                OpponentUnits = opponentUnits
            }
        };
        action.Expedition = updated;
        player.Resources.Hitpoints = Math.Clamp(viewerHp, 0, player.Resources.MaxHitpoints);
        player.Resources.Manapoints = Math.Clamp(viewerMp, 0, player.Resources.MaxManapoints);
        player.MarkDirty(PlayerSectionKind.Combat);
        player.MarkDirty(PlayerSectionKind.ActionQueue);
        if (!playback.Resolved && playbackTo + 1e-9 < playback.DurationSeconds) return;

        // 在最终帧回写后先保存战报切片，再交给玩家实体上的系统结算；通知仍在回放流程发出。
        if (!playback.Forfeited || playback.ViewerOutcome == CombatOutcome.PlayerWon)
            ActionReportBook.RecordDuelBattle(player, action.Id, playback, endUnix, playback.Forfeited ? playbackTo : null);
        var finish = new DuelPlaybackEnd(action, encounter, expedition.Seed, playback, endUnix,
            tailCombatEvents is { Count: > 0 } ? tailCombatEvents : null);
        var batch = execution?.Core ?? new ActionMutationBatch { Deltas = deltas };
        ActionSettlementInboxComponent.Dispatch(execution?.Entity, (new ActionResources(player, gameData, assetBalances), finish, batch),
            static (inbox, work) => inbox.PlaybackEnd.Dispatch(inbox, work));
        deltas = batch.Deltas;

        var (code, message) = playback.ViewerOutcome switch
        {
            CombatOutcome.PlayerWon => ("duel.won", playback.Forfeited
                ? $"斗法获胜：{playback.OpponentName} 弃战离去，其暂存物品尽数落袋。"
                : $"斗法获胜：击败 {playback.OpponentName}，缴获其暂存物品。"),
            CombatOutcome.EnemyWon => ("duel.lost", playback.Forfeited
                ? $"斗法弃战：你已结束斗法行动，暂存物品被 {playback.OpponentName} 取走。"
                : $"斗法落败：{playback.OpponentName} 取走了你的暂存物品，一小时内不再进入斗法。"),
            _ => ("duel.draw", $"斗法平局：与 {playback.OpponentName} 战成平手。")
        };
        AddCombatEvent(ref events, from, target, remainingSeconds, code, message, definition.Id);
    }

    /// <summary>结算斗法回放终局：清空活跃斗法标记、发放缴获或扣减暂存物品与败走冷却，并切回搜寻或复活相位。</summary>
    internal static void ApplyDuelPlaybackEnd(IPlayerResourceContext player, GameDataCatalog gameData,
        DuelPlaybackEnd finish, ref Dictionary<AssetKey, double>? deltas)
    {
        var (action, encounter, seed, playback, nowUnix, recentTail) = finish;
        player.Duel.ActiveDuelId = null;
        switch (playback.ViewerOutcome)
        {
            case CombatOutcome.PlayerWon:
                foreach (var spoils in playback.OpponentStagedSnapshot)
                {
                    var spoilsId = new ItemId(spoils.ItemId);
                    AddDelta(deltas ??= new Dictionary<AssetKey, double>(), spoilsId, spoils.Quantity);
                }
                player.RecordStats(action.Id, nowUnix, new PlayerStatsDelta
                {
                    DuelWins = 1,
                    DuelItemGains = playback.OpponentStagedSnapshot
                });
                player.Progression.DuelWins += 1;
                player.MarkDirty(PlayerSectionKind.Progression);
                break;
            case CombatOutcome.EnemyWon:
                // 主动弃战已即时记账；已裁决回放落点不再重复移除或计败。
                if (!playback.Forfeited)
                {
                    ActionReportBook.RemoveStagedCombatItems(player, playback.SelfStagedSnapshot, nowUnix);
                    player.Duel.CooldownUntilUnixSeconds = nowUnix + gameData.Duel.DefeatCooldownSeconds;
                    player.RecordStats(action.Id, nowUnix,
                        new PlayerStatsDelta { DuelLosses = 1, Deaths = 1 });
                    player.Progression.TotalDefeats += 1;
                    player.Progression.DuelLosses += 1;
                    player.MarkDirty(PlayerSectionKind.Progression);
                }
                break;
        }
        var defeated = playback.ViewerOutcome == CombatOutcome.EnemyWon;
        // 先同步归零角色气血再构建复活搜寻态，避免 Respawning 期 PlayerHitpoints 虚高。
        if (defeated) player.Resources.Hitpoints = 0;
        var search = CreateSearchState(player, action, encounter, CombatExpeditionPhase.Search,
            gameData, DeterministicSequence.NextSeed(seed), waveNumber: 1,
            soloConversionCarry: action.Expedition?.SoloConversionCarry) with { RecentEvents = recentTail };
        action.Expedition = defeated ? search with
        {
            Phase = CombatExpeditionPhase.Respawning,
            PhaseDurationSeconds = encounter.PlayerRespawnSeconds
        } : search;
        if (defeated) player.Resources.Hitpoints = 0;
        player.MarkDirty(PlayerSectionKind.Duel);
        player.MarkDirty(PlayerSectionKind.Progression);
        action.ProgressSeconds = 0;
    }

    private static bool ConsumeDuelPlaybackItem(EcsActionExecutionComponent? execution, IPlayerResourceContext player,
        GameDataCatalog gameData, AssetWallet? wallet, DuelPlaybackItemUse use, ref Dictionary<AssetKey, double>? deltas)
    {
        var batch = execution?.Core ?? new ActionMutationBatch { Deltas = deltas };
        var applied = ActionSettlementInboxComponent.Dispatch(execution?.Entity, (new ActionResources(player, gameData, wallet), use, batch),
            static (inbox, work) => inbox.PlaybackItem.Dispatch(inbox, work));
        deltas = batch.Deltas;
        return applied;
    }

    /// <summary>消费斗法回放中本人的消耗品使用帧：校验余额后扣件记账，并同步点亮持续槽或写入即时冷却与战外 Buff。</summary>
    internal static bool TryApplyDuelPlaybackItem(IPlayerResourceContext player, GameDataCatalog gameData,
        AssetWallet? wallet, DuelPlaybackItemUse use, ref Dictionary<AssetKey, double>? deltas)
    {
        var (actionId, item, consumable, eventUnix, endUnix, frame) = use;
        var key = new AssetKey(item.Id);
        var available = (wallet?.Get(key) ?? 0d) + (deltas?.GetValueOrDefault(key) ?? 0d);
        if (available < 1d) return false;
        // 回放只兑现剧本已冻结的判定，群攻多帧共一次扣件；免耗仍须持有并写回时钟。
        if (!frame.ConsumableSaved)
        {
            AddDelta(deltas ??= new Dictionary<AssetKey, double>(), item.Id, -1d);
            player.RecordStats(actionId, eventUnix, new PlayerStatsDelta { LostItem = item.Id, LostQuantity = 1 });
        }
        if (consumable.IsContinuous)
            ApplyDuelSustainedSlot(player, gameData, item, consumable, frame.ConsumableEffectPoints);
        else
            ApplyDuelInstantItemState(player, gameData, item, consumable, eventUnix, endUnix, frame);
        return true;
    }

    /// <summary>点亮持续消耗品对应的战斗自动使用槽位：优先选剩余时长归零的空闲槽，否则覆写首个匹配槽。</summary>
    private static void ApplyDuelSustainedSlot(IPlayerResourceContext player, GameDataCatalog gameData,
        ItemDefinition item, ConsumableDefinition consumable, double effectPoints)
    {
        var matchIndex = -1;
        for (var s = 0; s < player.Settings.AutoUseSlots.Count; s++)
        {
            if (!TryGetCombatSustainedSlot(player, gameData, s, out var slot, out var slotItem, out _)
                || slotItem.Id != item.Id) continue;
            if (matchIndex < 0) matchIndex = s;
            if (slot.RemainingDurationSeconds <= 1e-9) { matchIndex = s; break; }
        }
        if (matchIndex >= 0)
        {
            player.Settings.AutoUseSlots[matchIndex] = player.Settings.AutoUseSlots[matchIndex] with
            {
                RemainingDurationSeconds = consumable.DurationSeconds, ConsumableEffectPoints = effectPoints
            };
            player.MarkDirty(PlayerSectionKind.Settings);
        }
    }

    /// <summary>写入一次性消耗品冷却，并把持续时间超出回放窗口的战外 Buff 按最长过期时刻合并写回。</summary>
    private static void ApplyDuelInstantItemState(IPlayerResourceContext player, GameDataCatalog gameData,
        ItemDefinition item, ConsumableDefinition consumable, double eventUnix, double endUnix, DuelScriptEvent frame)
    {
        var effectiveCooldown = frame.ConsumableCooldownSeconds ?? consumable.CooldownSeconds;
        var cooldownUntil = eventUnix + effectiveCooldown;
        var uniqueEffect = consumable.UniqueEffect;
        var settingsTouched = false;
        for (var s = 0; s < player.Settings.AutoUseSlots.Count; s++)
        {
            var slot = player.Settings.AutoUseSlots[s];
            if (string.IsNullOrEmpty(slot.ItemId)
                || !string.Equals(slot.ActionType, Domain.GameData.AutoUseBar.Combat, StringComparison.OrdinalIgnoreCase))
                continue;
            var sameItem = string.Equals(slot.ItemId, item.Id.Value, StringComparison.Ordinal);
            var sameUniqueEffect = !sameItem
                && uniqueEffect != ConsumableUniqueEffect.None
                && gameData.Items.TryGetValue(new ItemId(slot.ItemId), out var slotItem)
                && slotItem.Consumable?.UniqueEffect == uniqueEffect;
            if (!sameItem && !sameUniqueEffect)
                continue;
            var mergedCooldown = Math.Max(slot.CooldownUntilUnixSeconds, cooldownUntil);
            if (mergedCooldown != slot.CooldownUntilUnixSeconds)
            {
                player.Settings.AutoUseSlots[s] = slot with { CooldownUntilUnixSeconds = mergedCooldown };
                settingsTouched = true;
            }
        }
        if (settingsTouched)
            player.MarkDirty(PlayerSectionKind.Settings);
        if (string.Equals(item.DisplaySubCategory, Domain.GameData.TechniqueCatalog.Talisman, StringComparison.Ordinal))
        {
            player.Combat.TalismanCooldowns[item.Id.Value] = Math.Max(
                player.Combat.TalismanCooldowns.GetValueOrDefault(item.Id.Value),
                eventUnix + effectiveCooldown);
            player.MarkDirty(PlayerSectionKind.Combat);
        }
        if (gameData.RawItems.TryGetValue(item.Id.Value, out var rawItem)
            && rawItem.TryGetProperty("consumable", out var rawConsumable)
            && rawConsumable.TryGetProperty("buffs", out var buffsEl)
            && buffsEl.ValueKind == JsonValueKind.Array)
        {
            foreach (var buff in buffsEl.EnumerateArray())
            {
                var effects = BuffEffectParser.ParseSustained(buff, frame.ConsumableEffectPoints);
                // 仅携带战外回复通道（WallClock）的消耗品 Buff 落入战外 Active 池；纯战斗符咒 Buff（CombatClock）不污染战外墙钟。
                if (BuffEffectRegistry.ResolveClockScope(buff, effects) != BuffClockScope.WallClock)
                    continue;
                var buffId = buff.GetProperty("buffId").GetString()!;
                var duration = JsonRead.Number(buff, "durationSeconds");
                var proposedExpiresAt = eventUnix + duration;
                var mergedExpiresAt = proposedExpiresAt;
                for (var bIdx = 0; bIdx < player.Buffs.Active.Count; bIdx++)
                {
                    if (player.Buffs.Active[bIdx].BuffId == buffId)
                    {
                        mergedExpiresAt = CombatTraitRules.MergeBuffExpiry(player.Buffs.Active[bIdx].ExpiresAtUnixSeconds, proposedExpiresAt);
                        break;
                    }
                }
                player.Buffs.Active.RemoveAll(current => current.BuffId == buffId);
                if (duration > 0 && mergedExpiresAt > endUnix)
                {
                    player.Buffs.Active.Add(new(buffId, mergedExpiresAt, 1,
                        JsonRead.Text(buff, "name") ?? buffId, item.Id.Value,
                        Effects: effects));
                }
                player.MarkDirty(PlayerSectionKind.Buffs);
            }
        }
    }

    private static void RecordDuelInstantItem(ref SimulationEventTail? events, ItemDefinition item,
        ConsumableDefinition consumable, DateTimeOffset eventAt, double totalStrikeDamage, bool anyStrikeHit, bool anyStrikeCrit, bool saved)
    {
        events ??= new SimulationEventTail();
        var hasDirectStrikeDamage = consumable.Strike is { } st
            && (st.ManaDamageRatio > 0 || st.HitpointDamageRatio > 0 || st.SpellAttackRatio > 0
                || st.PhysicalAttackRatio > 0 || st.FlatDamage > 0);
        var logText = hasDirectStrikeDamage
            ? anyStrikeHit
                ? $"自动使用 {item.Name}，造成 {totalStrikeDamage:0.##} 点伤害{(anyStrikeCrit ? "（暴击）" : "")}。"
                : $"自动使用 {item.Name}，被目标闪避。"
            : $"自动使用 {item.Name}。";
        events.Add(new SimulationEvent(eventAt, "auto-use.activated", logText,
            null, saved ? null : new Dictionary<ItemId, double> { [item.Id] = -1d }));
    }

    /// <summary>
    /// 技能每次成功施放结算 1 点功法经验：写入装配分段账本并可触发参悟升级。
    /// 与 <see cref="PlayerAggregate.GrantAbilityExperience"/> 同一入账口径，面向战斗逐次小额结算。
    /// </summary>
    private static void GrantAbilityUseExperience(IPlayerResourceContext player, Guid actionId,
        string abilityIdValue, double atUnixSeconds)
    {
        var abilityId = new AbilityId(abilityIdValue);
        // 与 GrantAbilityExperience 同规：参悟经验只对已习得功法累计，未习得功法的施放不入账。
        if (!abilityId.IsValid || !player.Loadout.LearnedAbilities.Contains(abilityId)) return;
        var previousExp = player.Loadout.AbilityExperiences.TryGetValue(abilityId, out var stored) ? stored : 0;
        var nextExp = previousExp + 1;
        player.Loadout.AbilityExperiences[abilityId] = nextExp;
        var levelBefore = AbilityExpCurve.LevelFor(previousExp);
        var levelAfter = AbilityExpCurve.LevelFor(nextExp);
        if (levelAfter > levelBefore)
        {
            player.Loadout.RefreshAbilityLevel(abilityIdValue, levelAfter);
            player.Loadout.YuanshenGrowthPeer?.RefreshAbilityLevel(abilityIdValue, levelAfter);
        }
        player.RecordStats(actionId, atUnixSeconds, new PlayerStatsDelta
        {
            AbilityId = abilityIdValue,
            AbilityExperience = 1,
            LevelUp = levelAfter > levelBefore
                ? new PlayerReportLevelUp("ability", abilityIdValue, levelBefore, levelAfter) : null
        });
        player.MarkDirty(PlayerSectionKind.Loadout);
    }

    /// <summary>团灭分流到引擎参数：原地复活遭遇携带复活读条秒数，团灭即败遭遇传 0（引擎按 EnemyWon 终局处理）。</summary>
    private static double InBattleRespawnSeconds(CombatEncounterDefinition encounter)
        => encounter.OnPartyWipe == PartyWipeRule.Respawn ? encounter.PlayerRespawnSeconds : 0;

    private static CombatExpeditionState CreateSearchState(
        IPlayerResourceContext player,
        IPlayerActionState action,
        CombatEncounterDefinition encounter,
        CombatExpeditionPhase phase,
        GameDataCatalog? gameData,
        long? seed = null,
        int waveNumber = 1,
        IReadOnlyList<ExpeditionAllyState>? allies = null,
        PlayerCombatBuffState? soloConversionCarry = null)
    {
        if (gameData is null)
            throw new DomainException(DomainErrorCode.InvalidArgument, "战斗搜寻配表不能为空。");
        // 终局收益按当波装配结算；下一波寻敌速度不继承妖王或斗法装配。
        using var normalLoadout = action.FrozenLoadout is { } normal
            && action.Expedition is { Phase: CombatExpeditionPhase.Combat or CombatExpeditionPhase.Duel }
            && (normal.BossPreset is not null || normal.DuelPreset is not null)
            ? CombatLoadouts.Enter(player, normal, gameData) : null;
        return CreateCombatSearchState(player, encounter, phase, gameData,
            action.CompletedRepeats, seed, waveNumber, action.Participation?.Spec, allies) with
        { SoloConversionCarry = soloConversionCarry };
    }

    /// <summary>把内存中的战斗遭遇状态导出为可持久化的远征文档快照（含玩家、盟友与敌人完整快照）。</summary>
    internal static CombatExpeditionState CaptureCombatState(CombatEncounterState battle, CombatExpeditionState template) => template with
    {
        PoJing = battle.PoJing,
        BattleElapsedSeconds = battle.ElapsedSeconds,
        PlayerHitpoints = battle.Player.Hitpoints,
        PlayerManapoints = battle.Player.Manapoints,
        PlayerNextAttackAtSeconds = battle.Player.NextAttackAtSeconds,
        PlayerAttackCount = battle.Player.AttackCount,
        PlayerThreat = battle.Player.Threat,
        Outcome = battle.Outcome,
        RecentEvents = template.RecentEvents,
        // 倒地窗口的复活截止点随相位持久化；存活或战斗终局时回到 null。
        PlayerRespawnAtSeconds = double.IsFinite(battle.PlayerRespawnAtSeconds) ? battle.PlayerRespawnAtSeconds : null,
        // 玩家单位的完整战斗快照（吟唱槽位/逐槽冷却/施放计数/战内 Buff）随相位持久化，恢复后序列不漂移。
        PlayerState = CombatEncounterState.Snapshot(battle.Player),
        // 行动参与会话：全部非本机盟友的完整战斗快照随相位持久化（崩溃恢复后序列不漂移）。
        SelfIndex = battle.SelfIndex,
        Allies = battle.MemberCount > 1 ? CarryAllies(battle) : null,
        // 心魔召唤物已随所属单位快照保存，不得再作为独立敌人入列。
        Enemies = CaptureEnemies(battle)
    };

    internal static int ProjectedEnemyCount(CombatEncounterState battle)
        => battle.PoJing is null ? battle.Enemies.Count : Math.Min(1, battle.Enemies.Count);

    private static ExpeditionEnemyState[] CaptureEnemies(CombatEncounterState battle)
    {
        var entries = new ExpeditionEnemyState[ProjectedEnemyCount(battle)];
        for (var i = 0; i < entries.Length; i++)
        {
            var enemy = battle.Enemies[i];
            entries[i] = new(enemy.DefinitionId ?? enemy.Id, CombatEncounterState.Snapshot(enemy),
                PendingActionText(enemy), PendingActionDurationOf(enemy));
        }
        return entries;
    }

    /// <summary>
    /// 击杀单只怪物的全部奖励：修为、底蕴、六维经验与掉落。
    /// 斗法开启时掉落爆率乘以配置加成、掉落物进入暂存区；所有收益计入当前战斗账本。
    /// 行动参与会话：经验按参战人数取个人比例并扣除等级惩罚；掉率乘参与者增幅合计，单件按归属
    /// 权重掷点——本机账本只记归属自己的件（各成员模拟逐位一致地掷出同一归属）。
    /// </summary>
    private static void ApplyCombatRewards(
        IPlayerResourceContext player,
        CombatMonsterDefinition monster,
        long seed,
        bool pvpEnabled,
        double killAtUnixSeconds,
        GameDataCatalog gameData,
        Guid actionInstanceId,
        ref Dictionary<AssetKey, double>? deltas,
        ref List<DuelStagedItem>? stagedItems,
        ActionParticipationSpec? spec,
        int selfIndex,
        int difficulty,
        double challengeCultivationPoints)
    {
        using var measurement = RuntimeInstrumentation.MeasureCurrent("domain.combat.reward");
        var attributes = monster.Experience > 0 || spec is null ? player.ResolveAttributes(gameData) : null;
        if (monster.Experience > 0)
        {
            // 击杀奖励单参数（总纲 §7.11.1）：experience 一笔同时结算——修为入账（瓶颈截断 + 底蕴
            // 1:1 兑换放大 ≤3×、溢量沉淀）、战斗经验按基础量等额入账、六维各归属维度得全额；
            // 满级（cap≤0）修为部分全额沉淀为底蕴，六维与战斗经验不受影响。
            var diffExpMult = CombatDifficultyRules.ExperienceMultiplier(difficulty);
            var experience = monster.Experience * (spec?.WildExperienceRatioFor(selfIndex) ?? 1.0) * diffExpMult;
            var rawExp = experience;
            var cultivationBonus = attributes!.CultivationExpBonusPoints + attributes.CombatExpBonusPoints + challengeCultivationPoints;
            var cultivationExp = cultivationBonus != 0
                ? Math.Max(0, experience * (1 + cultivationBonus / 100d))
                : experience;
            // 本层修为瓶颈（含灵根乘区，总纲 §7.7.5.1）：与打坐/轮次结算同一口径，
            // 否则入天门后击杀收益会在裸瓶颈处全部沉淀为底蕴、永远够不到乘区后的突破门槛。
            var expCap = gameData.RealmProgression is null
                ? double.PositiveInfinity
                : HeavenGateRules.ResolveExpCapWithLinggen(player.Progression.RealmLevel,
                    player.Progression.HeavenGate.EffectiveValues, player.Progression.HeavenGate.Entered,
                    gameData.RealmProgression);
            var creditedExp = player.Progression.CreditExperience(cultivationExp, expCap, combatExperience: experience);
            player.RecordStats(actionInstanceId, killAtUnixSeconds, new PlayerStatsDelta
            {
                Experience = creditedExp,
                Foundation = cultivationExp - creditedExp,
                CombatExperience = experience,
                // 会话容器会清零已结算的修为/底蕴，由成员消费时按自身瓶颈重算；
                // 内功增幅份额随增量一并投递，否则组队会把 cultivationExpBonusPoints 抹掉。
                CultivationExperience = cultivationExp
            });
            DistributeRootExp(player, rawExp, gameData, actionInstanceId, killAtUnixSeconds);
        }
        var baseDropBonus = spec is not null
            ? 1 + spec.TotalDropBonusPoints / 100d
            : Math.Max(0, 1 + attributes!.DropBonusPoints / 100d);
        var dropBonus = pvpEnabled
            ? baseDropBonus * PercentValue.Multiplier(gameData.Duel.DropChanceBonusPercent, PercentCurveMode.Linear)
            : baseDropBonus;
        var diffDropRateMult = CombatDifficultyRules.DropRateMultiplier(difficulty);
        var diffDropQtyMult = CombatDifficultyRules.DropQuantityMultiplier(difficulty);
        foreach (var drop in monster.DropTable)
        {
            if (!drop.ItemId.IsValid || drop.MinQuantity <= 0 || drop.MaxQuantity < drop.MinQuantity || drop.DropChance <= 0) continue;
            // 判定与数量抽样分属两条独立通道：判定 roll 来自主流递推，
            // 数量 roll 用固定盐位 XOR 出的侧流，彼此不共享抽样值。
            var roll = (unchecked((ulong)DeterministicSequence.NextSeed(seed)) % 1_000_000UL) / 1_000_000d;
            var quantityRoll = (unchecked((ulong)DeterministicSequence.NextSeed(seed ^ DropQuantityChannelSalt)) % 1_000_000UL) / 1_000_000d;
            seed = DeterministicSequence.NextSeed(seed);

            var effectiveDropChance = drop.DropChance;
            var minQty = drop.MinQuantity;
            var maxQty = drop.MaxQuantity;
            if (drop.DropChance >= 1.0 - 1e-9)
            {
                // 概率已经是 100% 的保底掉落，提升掉落量（向上取整）
                minQty = Math.Ceiling(minQty * diffDropQtyMult);
                maxQty = Math.Ceiling(maxQty * diffDropQtyMult);
                if (maxQty < minQty) maxQty = minQty;
            }
            else
            {
                // 概率未达 100% 的，提升掉落率
                effectiveDropChance = effectiveDropChance * diffDropRateMult;
            }

            if (roll > Math.Min(1, effectiveDropChance * dropBonus)) continue;
            // 数量为闭区间 [min, max] 整数均匀抽样：跨度 +1 保证最大数量可达。
            var quantity = Math.Floor(minQty + (maxQty - minQty + 1) * quantityRoll);
            quantity = Math.Clamp(quantity, minQty, maxQty);
            // 组队掉落归属：按各成员 (1+增幅)×(1-惩罚) 加权抽样，全零退化均等；
            // 归属掷点走独立盐位侧流——全体成员的模拟掷出同一归属，各自账本只记自己的件。
            if (spec is not null
                && RollDropAssignment(spec, seed ^ DropAssignmentChannelSalt) != selfIndex)
                continue;

            if (pvpEnabled)
            {
                // 斗法期间掉落进入暂存区：入账延迟与归属由暂存结算/斗法结算决定；StageItem 内部同步记账。
                ActionReportBook.StageCombatItem(player, drop.ItemId, quantity, killAtUnixSeconds,
                    gameData.Duel.StagedBucketSeconds);
                var bucketedAt = Math.Ceiling(killAtUnixSeconds / gameData.Duel.StagedBucketSeconds) * gameData.Duel.StagedBucketSeconds;
                (stagedItems ??= []).Add(new DuelStagedItem(drop.ItemId.Value, quantity, bucketedAt));
            }
            else
            {
                AddDelta(deltas ??= new Dictionary<AssetKey, double>(), drop.ItemId, quantity);
                player.RecordStats(actionInstanceId, killAtUnixSeconds, new PlayerStatsDelta { GainedItem = drop.ItemId, GainedQuantity = quantity });
            }
        }
        // 全怪物通用稀有掉落（代码规则配置）：随怪物等级与生命层次计算爆率，产出储物袋（现阶段为破损的储物袋）
        var rareDropChance = StorageBagDropRules.CalculateDropChance(monster.Level, monster.Rank);
        if (rareDropChance > 0)
        {
            var rareRoll = (unchecked((ulong)DeterministicSequence.NextSeed(seed ^ UniversalRareDropRollSalt)) % 1_000_000UL) / 1_000_000d;
            var effectiveRareChance = rareDropChance * diffDropRateMult;
            if (rareRoll <= Math.Min(1, effectiveRareChance * dropBonus))
            {
                var bagItemId = StorageBagDropRules.ResolveStorageBagItemId(monster.Level);
                const double bagQuantity = 1.0;
                if (spec is null || RollDropAssignment(spec, seed ^ UniversalRareDropAssignmentSalt) == selfIndex)
                {
                    if (pvpEnabled)
                    {
                        ActionReportBook.StageCombatItem(player, bagItemId, bagQuantity, killAtUnixSeconds,
                            gameData.Duel.StagedBucketSeconds);
                        var bucketedAt = Math.Ceiling(killAtUnixSeconds / gameData.Duel.StagedBucketSeconds) * gameData.Duel.StagedBucketSeconds;
                        (stagedItems ??= []).Add(new DuelStagedItem(bagItemId.Value, bagQuantity, bucketedAt));
                    }
                    else
                    {
                        AddDelta(deltas ??= new Dictionary<AssetKey, double>(), bagItemId, bagQuantity);
                        player.RecordStats(actionInstanceId, killAtUnixSeconds, new PlayerStatsDelta { GainedItem = bagItemId, GainedQuantity = bagQuantity });
                    }
                }
            }
        }
    }

    /// <summary>
    /// 秘境单波怪物独立奖励结算（总纲 §30.2.2 / §30.5.2）：
    /// 每名非助战付费成员独立获取 100% 完整怪物经验（乘 Total(d) 与通用野外组队 MWI 等级差惩罚）与独立掷骰的常规掉落，
    /// 不按队伍人数平分，也不与其他队员争抢归属；绝不进入斗法暂存区。
    /// </summary>
    private static void ApplyDungeonMonsterRewards(
        IPlayerResourceContext player,
        CombatMonsterDefinition monster,
        long seed,
        double killAtUnixSeconds,
        GameDataCatalog gameData,
        Guid actionInstanceId,
        ref Dictionary<AssetKey, double>? deltas,
        ActionParticipationSpec? spec,
        int selfIndex,
        int difficulty,
        double challengeCultivationPoints)
    {
        var attributes = player.ResolveAttributes(gameData);
        var totalMult = DungeonDifficultyRules.TotalRewardMultiplier(difficulty);
        var levelMalus = spec is not null ? spec.LevelMalusFor(selfIndex) : 0;
        if (monster.Experience > 0)
        {
            var experience = monster.Experience * totalMult * (1.0 - levelMalus);
            CreditDungeonExperience(player, attributes, experience, killAtUnixSeconds, gameData, actionInstanceId, challengeCultivationPoints);
        }

        var dropBonus = Math.Max(0, 1 + (spec is not null ? spec.Members[selfIndex].DropBonusPoints : attributes.DropBonusPoints) / 100d);
        var rareRateMult = DungeonDifficultyRules.RareDropRateMultiplier(difficulty);
        foreach (var drop in monster.DropTable)
        {
            if (!drop.ItemId.IsValid || drop.MinQuantity <= 0 || drop.MaxQuantity < drop.MinQuantity || drop.DropChance <= 0) continue;
            var roll = (unchecked((ulong)DeterministicSequence.NextSeed(seed)) % 1_000_000UL) / 1_000_000d;
            var quantityRoll = (unchecked((ulong)DeterministicSequence.NextSeed(seed ^ DropQuantityChannelSalt)) % 1_000_000UL) / 1_000_000d;
            seed = DeterministicSequence.NextSeed(seed);

            if (drop.DropChance >= 1.0 - 1e-9)
            {
                var baseQty = Math.Clamp(Math.Floor(drop.MinQuantity + (drop.MaxQuantity - drop.MinQuantity + 1) * quantityRoll),
                    drop.MinQuantity, drop.MaxQuantity);
                var scaled = baseQty * totalMult;
                var floorQty = Math.Floor(scaled);
                var frac = scaled - floorQty;
                var extraRoll = (unchecked((ulong)DeterministicSequence.NextSeed(seed ^ DungeonRareRollSalt)) % 1_000_000UL) / 1_000_000d;
                var quantity = floorQty + (extraRoll < frac ? 1.0 : 0.0);
                if (quantity <= 0) continue;
                AddDelta(deltas ??= new Dictionary<AssetKey, double>(), drop.ItemId, quantity);
                player.RecordStats(actionInstanceId, killAtUnixSeconds, new PlayerStatsDelta { GainedItem = drop.ItemId, GainedQuantity = quantity });
            }
            else
            {
                var effectiveChance = Math.Min(1.0, drop.DropChance * rareRateMult * dropBonus);
                if (roll > effectiveChance) continue;
                var quantity = Math.Clamp(Math.Floor(drop.MinQuantity + (drop.MaxQuantity - drop.MinQuantity + 1) * quantityRoll),
                    drop.MinQuantity, drop.MaxQuantity);
                AddDelta(deltas ??= new Dictionary<AssetKey, double>(), drop.ItemId, quantity);
                player.RecordStats(actionInstanceId, killAtUnixSeconds, new PlayerStatsDelta { GainedItem = drop.ItemId, GainedQuantity = quantity });
            }
        }
    }

    /// <summary>
    /// 追忆副本第 10 波通关独占奖励结算（总纲 §30.5.1）：
    /// 发放通关修为（现世按目标基准等级抬升后乘 Total(d) 与通用 MWI 等级差惩罚）、通关灵石（乘 Total(d)，不受等级差折减），
    /// 以及 clearLootTable 中的通关独占特殊材料与低概率专属装备成品（掉率严格仅按难度等阶增减）。
    /// </summary>
    private static void ApplyDungeonClearRewards(
        IPlayerResourceContext player,
        DungeonDefinition dungeon,
        int difficulty,
        int maxPartyRealmLevel,
        long seed,
        double clearAtUnixSeconds,
        GameDataCatalog gameData,
        Guid actionInstanceId,
        ref Dictionary<AssetKey, double>? deltas,
        ActionParticipationSpec? spec,
        int selfIndex)
    {
        var attributes = player.ResolveAttributes(gameData);
        var totalMult = DungeonDifficultyRules.TotalRewardMultiplier(difficulty);
        var levelMalus = spec is not null ? spec.LevelMalusFor(selfIndex) : 0;
        var baseRewards = gameData.ResolveDungeonClearRewards(dungeon, difficulty, maxPartyRealmLevel);

        if (baseRewards.Experience > 0)
        {
            var clearExp = baseRewards.Experience * totalMult * (1.0 - levelMalus);
            CreditDungeonExperience(player, attributes, clearExp, clearAtUnixSeconds, gameData, actionInstanceId);
        }

        if (baseRewards.SpiritStones > 0)
        {
            var stones = Math.Round(baseRewards.SpiritStones * totalMult);
            if (stones > 0)
            {
                var stoneId = new ItemId("currency.spirit-stone");
                AddDelta(deltas ??= new Dictionary<AssetKey, double>(), stoneId, stones);
                player.RecordStats(actionInstanceId, clearAtUnixSeconds, new PlayerStatsDelta { GainedItem = stoneId, GainedQuantity = stones });
            }
        }

        var energyScale = DungeonDifficultyRules.EnergyCostScale(difficulty);
        var rareRateMult = DungeonDifficultyRules.RareDropRateMultiplier(difficulty);
        foreach (var entry in dungeon.ClearLootTable)
        {
            if (difficulty < entry.MinDifficulty || !entry.ItemId.IsValid) continue;
            seed = DeterministicSequence.NextSeed(seed);

            if (string.Equals(entry.Kind, "guaranteed", StringComparison.Ordinal) || entry.DropChance >= 1.0 - 1e-9)
            {
                var qtyRoll = (unchecked((ulong)DeterministicSequence.NextSeed(seed ^ DropQuantityChannelSalt)) % 1_000_000UL) / 1_000_000d;
                var baseQty = Math.Clamp(Math.Floor(entry.MinQuantity + (entry.MaxQuantity - entry.MinQuantity + 1) * qtyRoll),
                    entry.MinQuantity, entry.MaxQuantity);
                var scaled = baseQty * totalMult;
                var floorQty = Math.Floor(scaled);
                var frac = scaled - floorQty;
                var fracRoll = (unchecked((ulong)DeterministicSequence.NextSeed(seed ^ DungeonRareRollSalt)) % 1_000_000UL) / 1_000_000d;
                var finalQty = floorQty + (fracRoll < frac ? 1.0 : 0.0);
                if (finalQty <= 0) continue;
                AddDelta(deltas ??= new Dictionary<AssetKey, double>(), entry.ItemId, finalQty);
                player.RecordStats(actionInstanceId, clearAtUnixSeconds, new PlayerStatsDelta { GainedItem = entry.ItemId, GainedQuantity = finalQty });
            }
            else
            {
                // 耗体份额抽次 × 效率加成掉率：整数次必抽 + 小数份额按概率追加 1 抽，每抽单次概率封顶 100%。
                var effectiveChance = Math.Min(1.0, entry.DropChance * rareRateMult);
                var guaranteedRolls = (int)Math.Floor(energyScale);
                var extraChance = energyScale - guaranteedRolls;
                var extraRoll = (unchecked((ulong)DeterministicSequence.NextSeed(seed ^ DungeonRareRollSalt)) % 1_000_000UL) / 1_000_000d;
                var totalRolls = guaranteedRolls + (extraRoll < extraChance ? 1 : 0);
                double totalWon = 0;
                for (var r = 0; r < totalRolls; r++)
                {
                    seed = DeterministicSequence.NextSeed(seed);
                    var hitRoll = (unchecked((ulong)DeterministicSequence.NextSeed(seed)) % 1_000_000UL) / 1_000_000d;
                    if (hitRoll > effectiveChance) continue;
                    var qtyRoll = (unchecked((ulong)DeterministicSequence.NextSeed(seed ^ DropQuantityChannelSalt)) % 1_000_000UL) / 1_000_000d;
                    var qty = Math.Clamp(Math.Floor(entry.MinQuantity + (entry.MaxQuantity - entry.MinQuantity + 1) * qtyRoll),
                        entry.MinQuantity, entry.MaxQuantity);
                    totalWon += qty;
                }
                if (totalWon <= 0) continue;
                AddDelta(deltas ??= new Dictionary<AssetKey, double>(), entry.ItemId, totalWon);
                player.RecordStats(actionInstanceId, clearAtUnixSeconds, new PlayerStatsDelta { GainedItem = entry.ItemId, GainedQuantity = totalWon });
            }
        }
    }

    private static void CreditDungeonExperience(
        IPlayerResourceContext player,
        PlayerAttributes attributes,
        double experience,
        double atUnixSeconds,
        GameDataCatalog gameData,
        Guid actionInstanceId,
        double challengeCultivationPoints = 0)
    {
        if (experience <= 0) return;
        var cultivationBonus = attributes.CultivationExpBonusPoints + attributes.CombatExpBonusPoints + challengeCultivationPoints;
        var cultivationExp = cultivationBonus != 0
            ? Math.Max(0, experience * (1 + cultivationBonus / 100d))
            : experience;
        var expCap = gameData.RealmProgression is null
            ? double.PositiveInfinity
            : HeavenGateRules.ResolveExpCapWithLinggen(player.Progression.RealmLevel,
                player.Progression.HeavenGate.EffectiveValues, player.Progression.HeavenGate.Entered,
                gameData.RealmProgression);
        var creditedExp = player.Progression.CreditExperience(cultivationExp, expCap, combatExperience: experience);
        player.RecordStats(actionInstanceId, atUnixSeconds, new PlayerStatsDelta
        {
            Experience = creditedExp,
            Foundation = cultivationExp - creditedExp,
            CombatExperience = experience,
            CultivationExperience = cultivationExp
        });
        DistributeRootExp(player, experience, gameData, actionInstanceId, atUnixSeconds);
    }

    /// <summary>通用稀有掉落判定独立盐位。</summary>
    private const long UniversalRareDropRollSalt = unchecked((long)0x5A17B4C83D9E2F1AUL);
    /// <summary>通用稀有掉落组队归属抽样独立盐位。</summary>
    private const long UniversalRareDropAssignmentSalt = unchecked((long)0x3D9E2F1A5A17B4C8UL);
    /// <summary>掉落归属掷点专用盐位（与判定/数量侧流互不相同）。</summary>
    private const long DropAssignmentChannelSalt = unchecked((long)0xC2B2AE3D27D4EB4FUL);
    /// <summary>
    /// 共享掉落的单件归属抽样：权重 = 各成员 (1+掉落增幅点数/100)×(1-等级惩罚)，
    /// 全零权重退化为均匀抽样。掷点输入为规格内冻结面板，各成员模拟逐位一致。
    /// </summary>
    private static int RollDropAssignment(ActionParticipationSpec spec, long seed)
    {
        var roll = (unchecked((ulong)DeterministicSequence.NextSeed(seed)) % 1_000_000UL) / 1_000_000d;
        var total = 0d;
        for (var i = 0; i < spec.Members.Count; i++) total += spec.AssignmentWeightFor(i);
        if (total <= 1e-12)
        {
            // 权重全零：均匀抽签。
            return Math.Min(spec.Members.Count - 1, (int)Math.Floor(roll * spec.Members.Count));
        }
        var threshold = roll * total;
        var cumulative = 0d;
        for (var i = 0; i < spec.Members.Count; i++)
        {
            cumulative += spec.AssignmentWeightFor(i);
            if (threshold < cumulative) return i;
        }
        return spec.Members.Count - 1;
    }

    /// <summary>
    /// 六维经验分配（总纲 §5.3.1 / §7.10.3）：
    /// 未装备内功时六维全归属、各得全额 amount（总量 = amount × 6）；
    /// 装备内功时按 rootExpMultipliers 乘率表与参悟效率 eff 逐维分配：share_i = amount × mult_i × eff。
    /// 未列出的维度缺省 1.0，配置 0 则该维停长（献祭代价）。
    /// </summary>
    private static void DistributeRootExp(IPlayerResourceContext player, double amount, GameDataCatalog gameData,
        Guid actionInstanceId, double atUnixSeconds)
    {
        JsonElement? internalAbility = null;
        double level = 1;
        if (player.Loadout.AbilitySlots.Count > 0 && player.Loadout.AbilitySlots[0].AbilityId is { } internalId
            && gameData.Abilities.TryGetValue(internalId, out var ability)
            && DeterministicCombatEngine.AbilityText(ability, "discipline") == "internal")
        {
            internalAbility = ability;
            // 参悟等级：会话容器按冻结快照重建 0 号内功位，只带槽位等级、不重放参悟经验账本，
            // 因此取「槽位等级」与「经验派生等级」的高者（与 PlayerAttributeResolver 同口径）。
            level = Math.Max(1, player.Loadout.AbilitySlots[0].Level);
            if (player.Loadout.AbilityExperiences.TryGetValue(new AbilityId(internalId), out var exp) && exp > 0)
                level = Math.Max(level, AbilityExpCurve.LevelFor(exp));
        }

        if (internalAbility is null)
        {
            // 未装备内功：六维全归属各得全额 amount（总量 6×）。
            foreach (var unequippedAspect in Enum.GetValues<CoreAspectKind>())
                ActionExecutionRules.GrantRootExperience(player, unequippedAspect, amount, gameData, actionInstanceId, atUnixSeconds);
            return;
        }

        var effPerLevel = JsonRead.Number(internalAbility.Value, "rootExpEfficiencyPerLevel");
        if (effPerLevel <= 0) effPerLevel = 0.02; // 默认 +2.0%/级
        var eff = Math.Max(0, 1.0 + effPerLevel * (Math.Max(1, level) - 1));

        if (internalAbility.Value.TryGetProperty("rootExpMultipliers", out var multsObj) && multsObj.ValueKind == JsonValueKind.Object)
        {
            foreach (var aspect in Enum.GetValues<CoreAspectKind>())
            {
                var aspectKey = aspect switch
                {
                    CoreAspectKind.Stamina => "stamina",
                    CoreAspectKind.Meridians => "meridians",
                    CoreAspectKind.Attack => "attack",
                    CoreAspectKind.Bone => "bone",
                    CoreAspectKind.Agility => "agility",
                    CoreAspectKind.Consciousness => "consciousness",
                    _ => aspect.ToString().ToLowerInvariant()
                };
                var mult = multsObj.TryGetProperty(aspectKey, out var mProp) && mProp.TryGetDouble(out var mVal)
                    ? mVal
                    : 1.0;
                var share = amount * mult * eff;
                if (share > 0)
                    ActionExecutionRules.GrantRootExperience(player, aspect, share, gameData, actionInstanceId, atUnixSeconds);
            }
            return;
        }

        // 仅配置单一 rootAttribute 的心法按指定维度发放六维经验，缺省则六维全归属。
        var targets = new HashSet<CoreAspectKind>();
        if (TryParseCoreAspect(internalAbility.Value, out var attribute))
            targets.Add(attribute);
        else
            targets.UnionWith(Enum.GetValues<CoreAspectKind>());

        foreach (var aspect in targets)
            ActionExecutionRules.GrantRootExperience(player, aspect, amount * eff, gameData, actionInstanceId, atUnixSeconds);
    }

    private static bool TryParseCoreAspect(JsonElement ability, out CoreAspectKind attribute)
    {
        attribute = default;
        if (!ability.TryGetProperty("rootAttribute", out var property) || property.ValueKind != JsonValueKind.String)
            return false;
        return Enum.TryParse(property.GetString(), true, out attribute) && Enum.IsDefined(attribute);
    }

    /// <summary>功法/特质/战斗消耗品显示名：配表缺失或无名时回退 ID 本体，保证日志引用标签不为空。</summary>
    private static string AbilityName(GameDataCatalog gameData, string abilityId)
        => gameData.Abilities.TryGetValue(abilityId, out var ability)
            ? DeterministicCombatEngine.AbilityText(ability, "name") ?? abilityId
            : CombatTraitRules.AllTraits.TryGetValue(abilityId, out var trait) ? trait.Name
            : new ItemId(abilityId) is { IsValid: true } itemId && gameData.Items.TryGetValue(itemId, out var item)
                ? item.Name
            : gameData.RawEquipments.TryGetValue(abilityId, out var eq)
                ? DeterministicCombatEngine.AbilityText(eq, "name") ?? abilityId
            : gameData.TriggerBuffs.TryGetValue(abilityId, out var buffName)
                ? buffName
                : abilityId;

    /// <summary>施放行起手段：「{出手方}施放 {{ability:id|名称}}」或物品「{{item:id|名称}}」，供前端悬浮卡解析（切态时显示覆写名但仍锚定原 ID）。</summary>
    private static StringBuilder BeginCastMessage(string attackerLabel, string abilityId, GameDataCatalog gameData,
        string? abilityNameOverride = null)
    {
        if (CombatTraitRules.AllTraits.ContainsKey(abilityId))
            return new StringBuilder(attackerLabel).Append("触发 ").Append(AbilityName(gameData, abilityId));
        if (!gameData.Abilities.ContainsKey(abilityId))
        {
            if (new ItemId(abilityId) is { IsValid: true } itemId && gameData.Items.TryGetValue(itemId, out var item))
            {
                var itemName = string.IsNullOrWhiteSpace(abilityNameOverride) ? item.Name : abilityNameOverride;
                return new StringBuilder(attackerLabel).Append("施放 {{item:").Append(abilityId).Append('|').Append(itemName).Append("}}");
            }
            if (gameData.RawEquipments.TryGetValue(abilityId, out var eq))
            {
                var eqName = string.IsNullOrWhiteSpace(abilityNameOverride)
                    ? DeterministicCombatEngine.AbilityText(eq, "name") ?? abilityId
                    : abilityNameOverride;
                return new StringBuilder(attackerLabel).Append("触发 {{item:").Append(abilityId).Append('|').Append(eqName).Append("}}");
            }
            if (gameData.TriggerBuffs.TryGetValue(abilityId, out var buffName))
            {
                var resolvedBuffName = string.IsNullOrWhiteSpace(abilityNameOverride) ? buffName : abilityNameOverride;
                return new StringBuilder(attackerLabel).Append("触发 {{buff:").Append(abilityId).Append('|').Append(resolvedBuffName).Append("}}");
            }
        }
        return new StringBuilder(attackerLabel).Append("施放 {{ability:").Append(abilityId).Append('|')
            .Append(string.IsNullOrWhiteSpace(abilityNameOverride) ? AbilityName(gameData, abilityId) : abilityNameOverride)
            .Append("}}");
    }

    /// <summary>施放合并行的单帧子句收集：未命中 / 伤害 / 治疗按帧序入列；零效果帧（纯增益起手）不产生子句。</summary>
    private static void AppendCastClause(List<string> clauses, string targetLabel, bool hit, double damage, double healing,
        bool critical = false, bool broken = false, bool parried = false)
    {
        if (!hit)
        {
            // 插值字符串里 {{ / }} 是转义，会退化成单花括号并让前端富文本解析失效；
            // 这里改用拼接，把双花括号原样写进日志模板（与 BeginCastMessage 同口径）。
            clauses.Add("被" + targetLabel + " {{mechanic:dodge|闪避}}");
            return;
        }
        if (damage > 0)
        {
            var mechanics = new StringBuilder();
            if (broken) mechanics.Append(" {{mechanic:break|破招}}");
            if (parried) mechanics.Append(" {{mechanic:parry|化解}}");
            if (critical) mechanics.Append(" {{mechanic:crit|暴击}}");
            clauses.Add($"对{targetLabel}造成 {damage:0.##} 点伤害{mechanics}");
        }
        if (healing > 0)
        {
            var critSuffix = critical ? " {{mechanic:crit|暴击}}" : "";
            clauses.Add($"为{targetLabel}回复 {healing:0.##} 点气血{critSuffix}");
        }
    }

    /// <summary>拼装施放子句：单子句沿用行内「，」；多子句以 \n 作分隔符逐条开行，
    /// 前端 LogRow 按 \n 拆行并为续行渲染隐藏前缀占位，使所有「对/为」像素级对齐，服务端不下发缩进字符。</summary>
    private static void AppendCastClauses(StringBuilder builder, List<string> clauses)
    {
        if (clauses.Count == 0) return;
        if (clauses.Count == 1)
        {
            builder.Append('，').Append(clauses[0]);
            return;
        }
        builder.Append('，');
        foreach (var clause in clauses)
            builder.Append('\n').Append(clause);
    }

    private static void AddCombatEvent(ref SimulationEventTail? events, DateTimeOffset from, DateTimeOffset target, double remainingSeconds, string code, string message, ActionId actionId)
    {
        events ??= new SimulationEventTail();
        var elapsed = Math.Max(0, (target - from).TotalSeconds - remainingSeconds);
        AddCombatEventAt(ref events, from.AddSecondsExact(elapsed), code, message, actionId);
    }

    private static void AddCombatEventAt(ref SimulationEventTail? events, DateTimeOffset at, string code, string message, ActionId actionId)
    {
        events ??= new SimulationEventTail();
        events.Add(new SimulationEvent(at, code, message, actionId));
    }


    /// <summary>战斗域通用栏持续消耗品槽判定：仅 general 组可挂持续消耗品。</summary>
    /// <remarks>由调用方按索引顺序扫描并原地替换当前槽位，避免战斗热路径分配迭代器或快照数组。</remarks>
    internal static bool TryGetCombatSustainedSlot(IPlayerResourceContext player, GameDataCatalog gameData, int index,
        out AutoUseSlotState slot, out ItemDefinition item, out ConsumableDefinition consumable)
    {
        slot = player.Settings.AutoUseSlots[index];
        item = null!;
        consumable = null!;
        if (!slot.Enabled || slot.ItemId is null || slot.Group != AutoUseSlotState.SlotGroupGeneral
            || slot.ActionType != Domain.GameData.AutoUseBar.Combat) return false;
        var itemId = new ItemId(slot.ItemId);
        if (!gameData.Items.TryGetValue(itemId, out item!)
            || item.Consumable is not { IsContinuous: true, DurationSeconds: > 0, Durable: false } found
            || !found.UsableInBars.Contains(Domain.GameData.AutoUseBar.Combat)) return false;
        consumable = found;
        return true;
    }

    /// <summary>
    /// 零分配快检：当前单人战斗仍在运行、玩家存活，且至少存在一个已空或扣减本段未结战斗秒数后即耗尽（<c>RemainingDurationSeconds - step &lt;= 1e-7</c>）的战斗持续消耗品槽。
    /// </summary>
    internal static bool HasRechargeableCombatSustainedCandidate(
        IPlayerResourceContext player,
        GameDataCatalog gameData,
        CombatEncounterState battle,
        double pendingBattleSeconds = 0)
    {
        if (battle.Outcome != CombatOutcome.Running || !battle.Player.IsAlive || battle.Player.IsTimeFrozen) return false;
        var step = Math.Max(0, pendingBattleSeconds);
        for (var index = 0; index < player.Settings.AutoUseSlots.Count; index++)
        {
            if (!TryGetCombatSustainedSlot(player, gameData, index, out var slot, out _, out _)) continue;
            if (slot.RemainingDurationSeconds - step <= 1e-7) return true;
        }
        return false;
    }

    /// <summary>
    /// 为空的战斗通用栏持续消耗品槽自动补能：满足触发条件且有库存时消耗 1 件并充入整段时长；
    /// 返回是否有槽位实际完成补能，供调用方决定是否向战内重新注入 Buff。
    /// </summary>
    internal static bool RechargeCombatSustainedSlots(IPlayerResourceContext player, GameDataCatalog gameData,
        AssetWallet? assetBalances, DateTimeOffset at, Guid actionInstanceId, CombatEncounterState battle,
        ref Dictionary<AssetKey, double>? deltas, ref SimulationEventTail? events)
    {
        if (battle.Outcome != CombatOutcome.Running || !battle.Player.IsAlive || battle.Player.IsTimeFrozen) return false;
        var atUnix = at.ToUnixTimeMilliseconds() / 1000d;
        var recharged = false;
        for (var index = 0; index < player.Settings.AutoUseSlots.Count; index++)
        {
            if (!TryGetCombatSustainedSlot(player, gameData, index, out var slot, out var item, out var consumable)) continue;
            if (slot.RemainingDurationSeconds > 0) continue;
            // 持续消耗品的入场补能同样走共享触发判定：条件不满足本场不启用，不扣件。
            var triggerList = Domain.Combat.ConsumableTriggerResolver.Resolve(item.Id.Value, consumable,
                player.Loadout.ConsumableTriggers);
            if (triggerList.Count > 0)
            {
                // 目标 = 存活敌中有效威胁最高者（MaxBy 语义：严格更大才替换，平局保留先见者）。
                CombatantState? triggerTarget = null;
                var battleEnemies = battle.Enemies;
                for (var i = 0; i < battleEnemies.Count; i++)
                    if (battleEnemies[i].IsAlive
                        && (triggerTarget is null || battleEnemies[i].EffectiveThreat > triggerTarget.EffectiveThreat))
                        triggerTarget = battleEnemies[i];
                if (!Domain.Combat.SkillTriggerEvaluator.MatchesAll(triggerList, battle.Player,
                        triggerTarget, battle.PlayerAllies, battleEnemies, battle.ElapsedSeconds,
                        castingVisible: battle.Outcome == CombatOutcome.Running)) continue;
            }
            var itemId = item.Id;
            var available = (assetBalances?.Get(new AssetKey(itemId)) ?? 0d)
                + (deltas?.GetValueOrDefault(new AssetKey(itemId)) ?? 0d);
            if (available < 1d) continue;
            var saved = CombatConsumables.Saved(battle, battle.Player, slot.SlotIndex, itemId.Value);
            if (!saved)
            {
                AddDelta(deltas ??= new Dictionary<AssetKey, double>(), itemId, -1d);
                player.RecordStats(actionInstanceId, atUnix, new PlayerStatsDelta { LostItem = itemId, LostQuantity = 1 });
            }
            player.Settings.AutoUseSlots[index] = slot with
            {
                RemainingDurationSeconds = consumable.DurationSeconds,
                ConsumableEffectPoints = battle.Player.Stats.ConsumableEffectPoints
            };
            player.MarkDirty(PlayerSectionKind.Settings);
            events ??= new SimulationEventTail();
            events.Add(new SimulationEvent(at,
                "auto-use.activated", $"自动使用 {item.Name}，可生效 {consumable.DurationSeconds:0.######} 秒。",
                null, saved ? null : new Dictionary<ItemId, double> { [itemId] = -1d }));
            recharged = true;
        }
        return recharged;
    }

    /// <summary>
    /// 将战外持久 Buff 中仅在战内生效（OutOfCombatPanel == None，如神行符行动速度、隐身符威胁修正）的通道注入当前波次单位，
    /// 按波次入场墙钟折算剩余秒数并以 ResetOnWave 标记（波间不沉淀进跨波战内携带态，避免与下波重注入双重计入）。
    /// </summary>
    private static void InjectCombatOnlyActiveBuffs(IPlayerResourceContext player, CombatEncounterState battle,
        double entryUnix, YuoEntity? entryOwner)
    {
        var activeList = player.Buffs.Active;
        for (var i = 0; i < activeList.Count; i++)
        {
            var active = activeList[i];
            var remaining = active.ExpiresAtUnixSeconds - entryUnix;
            if (remaining <= 0 || active.Effects is not { Count: > 0 }) continue;
            List<BuffEffect>? combatOnly = null;
            for (var e = 0; e < active.Effects.Count; e++)
            {
                var effect = active.Effects[e];
                if (BuffEffectRegistry.Info(effect.Channel).OutOfCombatPanel == BuffOutOfCombatPanel.None)
                    (combatOnly ??= []).Add(effect);
            }
            if (combatOnly is null) continue;
            var proposedExpiresAt = double.IsFinite(remaining)
                ? battle.ElapsedSeconds + remaining
                : double.PositiveInfinity;
            CombatBuffTags.Refresh(battle, battle.Player, new CombatBuffState(active.BuffId, proposedExpiresAt,
                active.Stacks, active.Name, ResetOnWave: true, Effects: combatOnly), entryOwner);
        }
    }

    private readonly record struct SustainedCombatBuffSpec(
        string BuffId,
        bool BaseTeamWide,
        bool? ExplicitTeamWide,
        string Name,
        IReadOnlyList<BuffEffect>? Effects,
        BuffClockScope ClockScope,
        JsonElement RawBuff)
    {
        public IReadOnlyList<BuffEffect>? ResolveEffects(double points)
            => points == 0 ? Effects : BuffEffectParser.ParseSustained(RawBuff, points);

        public bool IsTeamWide => BaseTeamWide && (ExplicitTeamWide ?? true);
    }

    private sealed class SustainedCombatCatalogCache
    {
        public readonly HashSet<string> AllBuffIds = new(StringComparer.Ordinal);
        public readonly HashSet<string> WallClockItemIds = new(StringComparer.Ordinal);
        public readonly Dictionary<string, SustainedCombatBuffSpec[]> ByItemId = new(StringComparer.Ordinal);
    }

    private static SustainedCombatCatalogCache BuildSustainedCombatCatalogCache(GameDataCatalog gameData)
    {
        var cache = new SustainedCombatCatalogCache();
        foreach (var item in gameData.Items.Values)
        {
            // 与 TryGetCombatSustainedSlot 准入条件严格对齐，兼容仅填写子类型到 Category 的合成测试配表
            if (item.Consumable is not { IsContinuous: true, DurationSeconds: > 0, Durable: false } consumable
                || !consumable.UsableInBars.Contains(Domain.GameData.AutoUseBar.Combat)
                || !gameData.RawItems.TryGetValue(item.Id.Value, out var rawItem)
                || !rawItem.TryGetProperty("consumable", out var raw)
                || !raw.TryGetProperty("buffs", out var buffs)
                || buffs.ValueKind != JsonValueKind.Array)
            {
                continue;
            }

            var baseTeamWide = string.Equals(item.DisplaySubCategory, Domain.GameData.AutoUseBar.Formation, StringComparison.Ordinal);
            List<SustainedCombatBuffSpec>? list = null;
            var isWallClock = consumable.ClockScope == BuffClockScope.WallClock;
            foreach (var buff in buffs.EnumerateArray())
            {
                if (!buff.TryGetProperty("buffId", out var buffIdElem) || buffIdElem.ValueKind != JsonValueKind.String)
                    continue;
                var buffId = buffIdElem.GetString();
                if (string.IsNullOrWhiteSpace(buffId)) continue;
                bool? explicitTeamWide = buff.TryGetProperty("teamWide", out var tw)
                    && tw.ValueKind is JsonValueKind.True or JsonValueKind.False
                        ? tw.GetBoolean()
                        : null;
                var name = JsonRead.Text(buff, "name") ?? buffId;
                var effects = BuffEffectParser.Parse(buff, 1.0);
                var scope = BuffEffectRegistry.ResolveClockScope(buff, effects);
                if (scope == BuffClockScope.WallClock) isWallClock = true;
                cache.AllBuffIds.Add(buffId);
                (list ??= []).Add(new SustainedCombatBuffSpec(buffId, baseTeamWide, explicitTeamWide, name, effects, scope, buff));
            }

            if (isWallClock)
                cache.WallClockItemIds.Add(item.Id.Value);
            if (list is { Count: > 0 })
                cache.ByItemId[item.Id.Value] = list.ToArray();
        }
        return cache;
    }

    /// <summary>判定战斗持续消耗品是否归属回复类墙钟（如聚灵阵盘）：寻怪/复活等待期间亦持续生效并扣减剩余时长。</summary>
    internal static bool IsWallClockSustainedItem(GameDataCatalog gameData, ItemDefinition item, ConsumableDefinition consumable)
    {
        if (consumable.ClockScope == BuffClockScope.WallClock) return true;
        var cache = s_sustainedCombatCatalogCache.GetValue(gameData, s_buildSustainedCombatCatalogCache);
        return cache.WallClockItemIds.Contains(item.Id.Value);
    }

    /// <summary>
    /// 汇总玩家当前已开启的回复类战斗持续消耗品槽（如聚灵阵盘）的 5 秒自然回复加成：
    /// 同 buffId 去重（与战内注入语义一致），供单人非交战搜寻/复活期 5 秒自然回复直接叠入。
    /// </summary>
    internal static SustainedRegenBonus ComputeActiveWallClockSustainedRegen(IPlayerResourceContext player, GameDataCatalog gameData)
    {
        var cache = s_sustainedCombatCatalogCache.GetValue(gameData, s_buildSustainedCombatCatalogCache);
        if (cache.WallClockItemIds.Count == 0) return default;
        var effectPoints = QiwuRules.Resolve(player, gameData).ConsumableEffectPoints;
        var slots = player.Settings.AutoUseSlots;
        HashSet<string>? seenBuffs = null;
        double hpFlat = 0, mpFlat = 0, hpPost = 0, mpPost = 0;
        for (var i = 0; i < slots.Count; i++)
        {
            if (!TryGetCombatSustainedSlot(player, gameData, i, out var slot, out var item, out var consumable)
                || slot.RemainingDurationSeconds <= 1e-9
                || !IsWallClockSustainedItem(gameData, item, consumable)
                || !cache.ByItemId.TryGetValue(item.Id.Value, out var specs))
                continue;
            for (var k = 0; k < specs.Length; k++)
            {
                var spec = specs[k];
                if (spec.ClockScope != BuffClockScope.WallClock || spec.ResolveEffects(effectPoints) is not { Count: > 0 } effects)
                    continue;
                seenBuffs ??= new HashSet<string>(StringComparer.Ordinal);
                if (!seenBuffs.Add(spec.BuffId)) continue;
                for (var e = 0; e < effects.Count; e++)
                {
                    switch (effects[e].Channel)
                    {
                        case BuffEffectChannel.HpRegen: hpFlat += effects[e].Value; break;
                        case BuffEffectChannel.MpRegen: mpFlat += effects[e].Value; break;
                        case BuffEffectChannel.HpRegenPostRatio: hpPost += effects[e].Value; break;
                        case BuffEffectChannel.MpRegenPostRatio: mpPost += effects[e].Value; break;
                    }
                }
            }
        }
        return new SustainedRegenBonus(hpFlat, mpFlat, hpPost, mpPost);
    }

    /// <summary>
    /// 按玩家当前有效的战斗持续消耗品槽（<c>Enabled &amp;&amp; RemainingDurationSeconds &gt; 0</c>）与战态单位上的 <c>ResetOnWave</c> 持续消耗品 Buff 双向对账：
    /// 停用、卸空、耗尽或替换出槽的持续消耗品 Buff 立即摘除，剩余时长缩短的同步下调，仍在槽有效的保高刷新（仅挂载于存活单位）。
    /// </summary>
    internal static void ReconcileSustainedCombatBuffs(IPlayerResourceContext player, GameDataCatalog gameData,
        CombatEncounterState battle, YuoEntity? entryOwner = null)
    {
        var cache = s_sustainedCombatCatalogCache.GetValue(gameData, s_buildSustainedCombatCatalogCache);
        if (cache.AllBuffIds.Count == 0) return;

        var slots = player.Settings.AutoUseSlots;
        var hasActiveSlot = false;
        for (var i = 0; i < slots.Count; i++)
        {
            if (TryGetCombatSustainedSlot(player, gameData, i, out var slot, out var item, out _)
                && slot.RemainingDurationSeconds > 0
                && cache.ByItemId.ContainsKey(item.Id.Value))
            {
                hasActiveSlot = true;
                break;
            }
        }

        var allies = battle.PlayerAllies;
        var hasExistingSustainedBuff = false;
        for (var u = 0; u < allies.Count && !hasExistingSustainedBuff; u++)
        {
            var unitBuffs = allies[u].Buffs;
            for (var b = 0; b < unitBuffs.Count; b++)
            {
                var buff = unitBuffs[b];
                if (buff.ResetOnWave && cache.AllBuffIds.Contains(buff.BuffId))
                {
                    hasExistingSustainedBuff = true;
                    break;
                }
            }
        }

        if (!hasActiveSlot && !hasExistingSustainedBuff)
            return;

        if (!hasActiveSlot)
        {
            for (var u = 0; u < allies.Count; u++)
            {
                var unit = allies[u];
                for (var b = unit.Buffs.Count - 1; b >= 0; b--)
                {
                    var existing = unit.Buffs[b];
                    if (existing.ResetOnWave && cache.AllBuffIds.Contains(existing.BuffId))
                        CombatBuffTags.Remove(battle, unit, existing.BuffId, entryOwner);
                }
            }
            return;
        }

        var desired = new Dictionary<(int UnitIndex, string BuffId), (SustainedCombatBuffSpec Spec, double ExpiresAt)>(slots.Count);
        for (var index = 0; index < slots.Count; index++)
        {
            if (!TryGetCombatSustainedSlot(player, gameData, index, out var slot, out var item, out _)
                || slot.RemainingDurationSeconds <= 0
                || !cache.ByItemId.TryGetValue(item.Id.Value, out var specs))
            {
                continue;
            }

            var expiresAt = battle.ElapsedSeconds + slot.RemainingDurationSeconds;
            for (var k = 0; k < specs.Length; k++)
            {
                var spec = specs[k];
                var teamWide = spec.IsTeamWide;
                for (var u = 0; u < allies.Count; u++)
                {
                    var unit = allies[u];
                    if (!unit.IsAlive) continue;
                    if (!teamWide && !ReferenceEquals(unit, battle.Player)) continue;
                    var key = (u, spec.BuffId);
                    if (!desired.TryGetValue(key, out var prev) || expiresAt >= prev.ExpiresAt)
                        desired[key] = (spec, expiresAt);
                }
            }
        }

        for (var u = 0; u < allies.Count; u++)
        {
            var unit = allies[u];
            for (var b = unit.Buffs.Count - 1; b >= 0; b--)
            {
                var existing = unit.Buffs[b];
                if (!existing.ResetOnWave || !cache.AllBuffIds.Contains(existing.BuffId))
                    continue;
                if (!unit.IsAlive || !desired.TryGetValue((u, existing.BuffId), out var target))
                {
                    CombatBuffTags.Remove(battle, unit, existing.BuffId, entryOwner);
                }
                else if (Math.Abs(existing.ExpiresAtSeconds - target.ExpiresAt) > 1e-9)
                {
                    CombatBuffTags.Set(battle, unit, new CombatBuffState(target.Spec.BuffId,
                        target.ExpiresAt, 1, target.Spec.Name, ResetOnWave: true, Effects: target.Spec.ResolveEffects(battle.Player.Stats.ConsumableEffectPoints)), entryOwner);
                }
            }
        }

        foreach (var (key, target) in desired)
        {
            var unit = allies[key.UnitIndex];
            if (!unit.IsAlive) continue;
            CombatBuffState? existing = null;
            for (var b = 0; b < unit.Buffs.Count; b++)
            {
                if (string.Equals(unit.Buffs[b].BuffId, key.BuffId, StringComparison.Ordinal))
                {
                    existing = unit.Buffs[b];
                    break;
                }
            }

            if (existing is null || (!existing.ResetOnWave && target.ExpiresAt > existing.ExpiresAtSeconds))
            {
                CombatBuffTags.Set(battle, unit, new CombatBuffState(key.BuffId,
                    target.ExpiresAt, 1, target.Spec.Name, ResetOnWave: true, Effects: target.Spec.ResolveEffects(battle.Player.Stats.ConsumableEffectPoints)), entryOwner);
            }
        }
    }

    /// <summary>将持续消耗品的生效 Buff 注入并同步对账至本次遭遇：时长对齐槽位剩余时长，停用/卸空即刻摘除。</summary>
    internal static void InjectSustainedCombatBuffs(IPlayerResourceContext player, GameDataCatalog gameData,
        CombatEncounterState battle, YuoEntity? entryOwner)
        => ReconcileSustainedCombatBuffs(player, gameData, battle, entryOwner);

    /// <summary>战斗持续消耗品时长扣减：交战期扣减全部启用槽；寻怪/复活等待期仅扣减回复类（<paramref name="wallClockOnly"/>=true）。</summary>
    internal static void DrainCombatSustainedSlots(IPlayerResourceContext player, GameDataCatalog gameData,
        double consumedBattleSeconds, DateTimeOffset at, ActionId actionId, ref SimulationEventTail? events,
        bool wallClockOnly = false)
    {
        if (consumedBattleSeconds <= 0) return;
        for (var index = 0; index < player.Settings.AutoUseSlots.Count; index++)
        {
            if (!TryGetCombatSustainedSlot(player, gameData, index, out var slot, out var item, out var consumable)) continue;
            if (wallClockOnly && !IsWallClockSustainedItem(gameData, item, consumable)) continue;
            if (slot.RemainingDurationSeconds <= 0) continue;
            var remaining = slot.RemainingDurationSeconds - consumedBattleSeconds;
            // 亚 tick（<= 1e-7s = 100ns）尾差无法被 DateTimeOffset 推进，直接归零触发耗尽与续用，避免 0-tick 死循环。
            if (remaining <= 1e-7) remaining = 0d;
            var updated = slot with { RemainingDurationSeconds = remaining,
                ConsumableEffectPoints = remaining > 0 ? slot.ConsumableEffectPoints : 0 };
            player.Settings.AutoUseSlots[index] = updated;
            player.MarkDirty(PlayerSectionKind.Settings);
            if (remaining > 0) continue;
            events ??= new SimulationEventTail();
            events.Add(new SimulationEvent(at, "auto-use.depleted", $"{item.Name} 的持续时间已耗尽。", actionId));
        }
    }

    /// <summary>按数组下标顺序逐项累加波次敌人攻击计数，保证 double 累加结合顺序的位级确定性。</summary>
    private static double SumEnemyAttackCounts(IReadOnlyList<ExpeditionEnemyState> waveEnemies)
    {
        var total = 0d;
        for (var i = 0; i < waveEnemies.Count; i++) total += waveEnemies[i].State.AttackCount;
        return total;
    }

    /// <summary>盟友攻击计数求和：与 <see cref="SumEnemyAttackCounts"/> 同序逐项累加，喂给共享剧本的计数维度。</summary>
    private static double SumAllyAttackCounts(IReadOnlyList<CombatantSnapshot> allySnapshots)
    {
        var total = 0d;
        for (var i = 0; i < allySnapshots.Count; i++) total += allySnapshots[i].AttackCount;
        return total;
    }

    /// <summary>按成员下标取跨相位盟友镜像；无镜像返回 null（调用方回落开打定格初值）。</summary>
    private static ExpeditionAllyState? FindAllyCarry(IReadOnlyList<ExpeditionAllyState>? carried, int memberIndex)
    {
        if (carried is null) return null;
        for (var i = 0; i < carried.Count; i++)
            if (carried[i].MemberIndex == memberIndex) return carried[i];
        return null;
    }

    /// <summary>
    /// 冻结战外 Buff 层数合计：会话成员开打定格视图（buffId → 层数）的求值体，
    /// 与 <see cref="ActionExecutionRules.SumActiveBuffStacks"/> 同语义（null 词条合计全部层数）。
    /// </summary>
    internal static double SumFrozenBuffStacks(IReadOnlyDictionary<string, double>? frozen, string? buffId)
    {
        if (frozen is null) return 0;
        if (buffId is not null) return frozen.TryGetValue(buffId, out var stacks) ? stacks : 0;
        var total = 0d;
        foreach (var pair in frozen) total += pair.Value;
        return total;
    }

    /// <summary>
    /// 搜寻相位盟友镜像初始构建：非本机成员以开打定格气血/灵力 + 冻结跨战技能状态入场；
    /// 本机成员由 PlayerState/资源池镜像承载不进列表；搜索相位不推进出手与复活时钟。
    /// </summary>
    private static IReadOnlyList<ExpeditionAllyState> BuildAllyCarry(ActionParticipationSpec spec, int selfIndex)
    {
        var allies = new List<ExpeditionAllyState>(spec.Members.Count - 1);
        for (var i = 0; i < spec.Members.Count; i++)
        {
            if (i == selfIndex) continue;
            var member = spec.Members[i];
            allies.Add(new ExpeditionAllyState(i,
                new CombatantSnapshot(member.InitialHitpoints, member.InitialManapoints, 0, 0, 0),
                CombatSkills: member.CombatSkills ?? PlayerCombatSkillState.Empty,
                CombatBuffs: member.CombatBuffs));
        }
        return allies;
    }

    /// <summary>
    /// 跨相位盟友携带导出：无论存活还是倒地，均导出完整战斗快照；
    /// 倒地成员保持气血为 0 与当前灵力，不跨波瞬间回满（总纲 §7.9.1/§7.9.4）。
    /// </summary>
    private static IReadOnlyList<ExpeditionAllyState> CarryAllies(CombatEncounterState battle)
    {
        var allies = battle.PlayerAllies;
        var list = new List<ExpeditionAllyState>(battle.MemberCount - 1);
        for (var i = 0; i < battle.MemberCount; i++)
        {
            if (i == battle.SelfIndex) continue;
            var ally = allies[i];
            list.Add(new ExpeditionAllyState(i,
                CombatEncounterState.Snapshot(ally),
                PendingActionText(ally), PendingActionDurationOf(ally),
                PlayerCombatSkillState.FromCombatant(ally, battle.ElapsedSeconds),
                PlayerCombatBuffState.FromCombatant(ally, battle.ElapsedSeconds)));
        }
        return list;
    }

    /// <summary>波次清空进入搜寻阶段时的盟友携带导出：倒地成员复活截止点折算为相对剩余秒数。</summary>
    private static IReadOnlyList<ExpeditionAllyState> CarryAlliesToSearch(CombatEncounterState battle)
    {
        var allies = battle.PlayerAllies;
        var list = new List<ExpeditionAllyState>(battle.MemberCount - 1);
        for (var i = 0; i < battle.MemberCount; i++)
        {
            if (i == battle.SelfIndex) continue;
            var ally = allies[i];
            var snapshot = CombatEncounterState.Snapshot(ally) with { Summons = null };
            if (!ally.IsAlive && double.IsFinite(ally.RespawnAtSeconds))
            {
                var remaining = Math.Max(0, ally.RespawnAtSeconds - battle.ElapsedSeconds);
                snapshot = snapshot with { RespawnAtSeconds = remaining };
            }
            list.Add(new ExpeditionAllyState(i,
                snapshot,
                PendingActionText(ally), PendingActionDurationOf(ally),
                PlayerCombatSkillState.FromCombatant(ally, battle.ElapsedSeconds),
                PlayerCombatBuffState.FromCombatant(ally, battle.ElapsedSeconds)));
        }
        return list;
    }

    /// <summary>复活读条完成时的盟友镜像重置：全员满状态（与本机成员复活满血同规）；
    /// 战内 Buff 跨波存续口径下保留各自携带态（倒地/复活不清除）。</summary>
    private static IReadOnlyList<ExpeditionAllyState> ResetAllyCarry(ActionParticipationSpec spec, int selfIndex,
        IReadOnlyList<ExpeditionAllyState>? previous)
    {
        var allies = new List<ExpeditionAllyState>(spec.Members.Count - 1);
        for (var i = 0; i < spec.Members.Count; i++)
        {
            if (i == selfIndex) continue;
            var member = spec.Members[i];
            allies.Add(new ExpeditionAllyState(i,
                new CombatantSnapshot(member.Stats.MaxHitpoints, member.Stats.MaxManapoints, 0, 0, 0),
                CombatSkills: PlayerCombatSkillState.Empty,
                CombatBuffs: FindAllyCarry(previous, i)?.CombatBuffs));
        }
        return allies;
    }

    /// <summary>吟唱技能 ID 展示文本（未吟唱为 null）。</summary>
    internal static string? PendingActionText(CombatantState unit)
        => unit.PendingSkillIndex >= 0 && unit.PendingSkillIndex < unit.Skills.Count
            ? DeterministicCombatEngine.AbilityText(unit.Skills[unit.PendingSkillIndex].Ability, "id")
            : null;

    /// <summary>展示排定时冻结的动作时长；缺省快照在首次重排前沿用名义时长。</summary>
    private static double PendingActionDurationOf(CombatantState unit)
    {
        if (unit.PendingActionDurationSeconds > 0) return unit.PendingActionDurationSeconds;
        if (unit.PendingSkillIndex < 0 || unit.PendingSkillIndex >= unit.Skills.Count)
            return CombatBuildTraits.BasicAttackSeconds(unit);
        var ability = unit.Skills[unit.PendingSkillIndex].Ability;
        return CombatBuildTraits.CastSeconds(unit, ability, DeterministicCombatEngine.AbilityNumber(ability, "cooldownMilliseconds"));
    }
}

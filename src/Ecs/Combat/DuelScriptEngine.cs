using System.Text;
using System.Text.Json;
using Domain.Combat;
using Domain.Common;
using Domain.GameData;
using Domain.Player;
using DaoHua.Ecs.Systems;
using YuoCore.Runtime;

namespace DaoHua.Ecs;

/// <summary>
/// 双阵营完全对称斗法剧本推演器（原生支持 1~5 vs 1~5，总纲 §7.10.2 / §7.10.4）：
/// 撮合成功后把双方全员镜像（属性、功法、已启用战斗消耗品与库存）经 <see cref="CombatEncounterState.CreateSymmetric"/>
/// 一次性确定性推演至终结；内部按规范化双方身份归序并采用同刻同时生效与无偏随机标签，
/// 严格保证 <c>Resolve(A, B, seed)</c> 与 <c>Resolve(B, A, seed)</c> 逐帧镜像等价且零先手偏向。
/// </summary>
public static partial class DuelScriptEngine
{
    /// <summary>单名斗法参战者在剧本推演期的单个消耗品槽位运行态。</summary>
    internal sealed class DuelSlotRuntime
    {
        public required ItemDefinition Item { get; init; }
        public required ConsumableDefinition Consumable { get; init; }
        public required JsonElement RawConsumable { get; init; }
        public required bool IsSustained { get; init; }
        public double AvailableAtSeconds { get; set; }
        public double SustainedExpiresAtSeconds { get; set; }
    }

    /// <summary>单名斗法参战者在剧本推演期的消耗品运行时工作台（槽位分流、独立库存与触发条件）。</summary>
    internal sealed class DuelConsumableRuntime
    {
        public List<DuelSlotRuntime> SustainedSlots { get; } = [];
        public List<DuelSlotRuntime> InstantSlots { get; } = [];
        public Dictionary<string, double> Balances { get; } = new(StringComparer.Ordinal);
        public IReadOnlyDictionary<string, JsonElement[]>? Triggers { get; init; }
        public double StrikeUseCount { get; set; }
    }

    private readonly record struct PlannedSustained(
        CombatantState Caster,
        DuelConsumableRuntime Runtime,
        DuelSlotRuntime Slot);

    private readonly record struct PlannedStrike(
        CombatantState Caster,
        IReadOnlyList<CombatantState> Targets,
        DuelConsumableRuntime Runtime,
        DuelSlotRuntime Slot,
        double ManaCost,
        double HitpointCost,
        double CooldownSeconds,
        CombatDamageKind DamageKind,
        CombatElement Element,
        bool HasDirectDamage,
        JsonElement? OnHitBuff);

    private readonly record struct PlannedPotion(
        CombatantState Caster,
        DuelConsumableRuntime Runtime,
        DuelSlotRuntime Slot,
        double ManaCost,
        double CooldownSeconds,
        double HpRestore,
        double MpRestore,
        double ShieldGain,
        int CleanseDebuffCount,
        bool CleanseAllDebuffs,
        bool HasBuffs,
        JsonElement BuffsEl);

    /// <summary>测试便捷入口：隔离 Fiber 中推演一场 1v1 斗法。</summary>
    internal static DuelScript Resolve(
        DuelCombatant initiator,
        DuelCombatant defender,
        long seed,
        DuelSettings settings,
        GameDataCatalog? gameData = null)
    {
        ArgumentNullException.ThrowIfNull(initiator);
        ArgumentNullException.ThrowIfNull(defender);
        return Resolve([initiator], [defender], seed, settings, gameData);
    }

    /// <summary>
    /// 隔离 Fiber 中推演一场双阵营 1~5 vs 1~5 对称斗法：
    /// 双方全体参战单位均标记为 <see cref="CombatantKind.Player"/>，同刻出手/消耗品/周期效果同时生效，
    /// 返回的 <see cref="DuelScript.Outcome"/> 与事件坐标均翻译回传入的 initiator/defender 视角。
    /// </summary>
    internal static DuelScript Resolve(
        IReadOnlyList<DuelCombatant> initiatorSide,
        IReadOnlyList<DuelCombatant> defenderSide,
        long seed,
        DuelSettings settings,
        GameDataCatalog? gameData = null,
        bool arena = false)
    {
        EcsWorldShard.EnterCloseSystemTry();
        try
        {
            using var fibers = new YuoFiberManager();
            var fiber = fibers.CreateFiber(arena ? "arena" : "duel-test", setWorldAsDefault: false);
            var result = fiber.CallAsync((_, _) => ValueTask.FromResult(
                ResolveOwned(fiber, initiatorSide, defenderSide, seed, settings, gameData, arena)));
            fiber.DrainMailboxAsync().AsTask().GetAwaiter().GetResult();
            return result.AsTask().GetAwaiter().GetResult();
        }
        finally
        {
            EcsWorldShard.ExitCloseSystemTry();
        }
    }

    /// <summary>已选对阵的正式推演。本场创建、所有 Tag 和销毁都在传入 Fiber 的同一回调内。</summary>
    internal static DuelScript ResolveOwned(
        YuoFiber fiber,
        IReadOnlyList<DuelCombatant> initiatorSide,
        IReadOnlyList<DuelCombatant> defenderSide,
        long seed,
        DuelSettings settings,
        GameDataCatalog? gameData,
        bool arena = false)
    {
        ArgumentNullException.ThrowIfNull(initiatorSide);
        ArgumentNullException.ThrowIfNull(defenderSide);
        ArgumentNullException.ThrowIfNull(settings);
        if (initiatorSide.Count is < 1 or > DuelPlaybackState.MaxTeamUnits || initiatorSide.Any(static c => c is null))
            throw new DomainException(DomainErrorCode.InvalidArgument, "斗法发起方阵容无效。");
        if (defenderSide.Count is < 1 or > DuelPlaybackState.MaxTeamUnits || defenderSide.Any(static c => c is null))
            throw new DomainException(DomainErrorCode.InvalidArgument, "斗法应战方阵容无效。");

        // 规范化归序：同一对参战阵容 (A, B) 无论以 (A, B) 还是 (B, A) 传入，内部恒映射为同一 (SideA, SideB)，
        // 再配合 seed 奇偶无偏标签与同刻同时生效，严格保证交换不变性且消除 UUID 字典序偏向。
        var swapped = StringComparer.Ordinal.Compare(CanonicalSideKey(initiatorSide), CanonicalSideKey(defenderSide)) > 0;
        var sideACombatants = swapped ? defenderSide : initiatorSide;
        var sideBCombatants = swapped ? initiatorSide : defenderSide;
        var initiatorCombatSide = swapped ? CombatSide.SideB : CombatSide.SideA;
        var defenderCombatSide = CombatEncounterState.Opposite(initiatorCombatSide);

        var encounter = CombatEncounterState.CreateSymmetricRoster("duel", seed,
            BuildTemplates(sideACombatants),
            BuildTemplates(sideBCombatants));
        if (arena) encounter.ArenaEffectiveDamage = new double[2];
        using var entities = new DuelTagBattle(fiber, encounter);
        var battle = entities.Battle;
        CombatInitialTraitDispatch.Initialize(battle.Entity, encounter);

        var statsBook = new CombatUnitStatsBook();
        encounter.StatsBook = statsBook;
        for (var i = 0; i < encounter.SideA.Count; i++)
            statsBook.Register(encounter.SideA[i].Id, sideACombatants[i].DisplayName, CombatStatUnitKind.Ally);
        for (var i = 0; i < encounter.SideB.Count; i++)
            statsBook.Register(encounter.SideB[i].Id, sideBCombatants[i].DisplayName, CombatStatUnitKind.Ally);

        var recorder = new DuelActionRecorder(sideACombatants, sideBCombatants);
        encounter.ActionRecorder = recorder;
        for (var i = 0; i < encounter.SideA.Count; i++)
            RecordBattleStartTraits(recorder, encounter.SideA[i]);
        for (var i = 0; i < encounter.SideB.Count; i++)
            RecordBattleStartTraits(recorder, encounter.SideB[i]);

        WireExternalBuffs(encounter, encounter.SideA, sideACombatants);
        WireExternalBuffs(encounter, encounter.SideB, sideBCombatants);

        var sideARuntimes = BuildSideConsumables(sideACombatants, gameData, out var hasSideAConsumables);
        var sideBRuntimes = BuildSideConsumables(sideBCombatants, gameData, out var hasSideBConsumables);
        // 竞技场即使空槽也逐边界录制，确保回复、护盾和状态到期在原时刻回放。
        var stepByBoundary = arena || hasSideAConsumables || hasSideBConsumables;
        DuelVisibleBuff[] buffsA = [], buffsB = [];
        double lastScoreA = -1, lastScoreB = -1;
        (int Index, double End) castA = default, castB = default;

        var events = new List<DuelScriptEvent>();
        var trackedSideAHp = InitHp(sideACombatants);
        var trackedSideBHp = InitHp(sideBCombatants);
        var trackedSideAMp = InitMp(sideACombatants);
        var trackedSideBMp = InitMp(sideBCombatants);
        var trackedSideAShield = new double[sideACombatants.Count];
        var trackedSideBShield = new double[sideBCombatants.Count];

        // 开局持续槽先提交；入场反应和首次双侧决策再读取更新后的属性与资源。
        if (stepByBoundary)
        {
            battle.Consumables = new ConsumableWork(encounter, initiatorCombatSide, sideARuntimes, sideBRuntimes,
                statsBook, events, trackedSideAHp, trackedSideBHp, trackedSideAMp, trackedSideBMp, trackedSideAShield, trackedSideBShield);
            battle.Dispatch<IDuelEnter>();
            EvaluateSymmetricConsumables(battle, evaluateInstant: false);
        }

        battle.Dispatch<IDuelStartTraits>();
        foreach (var unit in encounter.SideA)
            if (unit.IsAlive && unit.PendingSkillIndex < 0) battle.Due.Add(unit);
        foreach (var unit in encounter.SideB)
            if (unit.IsAlive && unit.PendingSkillIndex < 0) battle.Due.Add(unit);
        if (battle.Due.Count > 0) battle.Dispatch<IDuelNextDecision>();
        battle.Due.Clear();
        EmitResourceSyncIfChanged(encounter, initiatorCombatSide, events,
            trackedSideAHp, trackedSideBHp, trackedSideAMp, trackedSideBMp, trackedSideAShield, trackedSideBShield);

        // 开打首帧双侧同步收敛即时消耗品（同刻双雷击符互秒判平，被打残后同刻下一波收敛吃止血散）。
        if (!stepByBoundary)
        {
            CombatEventAdvanceSystem.AdvanceDuelTo(battle, settings.MaxDuelSeconds);
            AppendStepEvents();
        }
        else
        {
            EvaluateSymmetricConsumables(battle, evaluateInstant: true);
            battle.Dispatch<IDuelCheckOpeningOutcome>();
            var stepCount = 0;
            while (encounter.Outcome == CombatOutcome.Running
                && encounter.ElapsedSeconds < settings.MaxDuelSeconds - 1e-12)
            {
                // 前一边界的同刻伤害、反应与消耗品均已提交，按目标本人投影累计分。
                if (arena) RecordArenaState(final: false);
                if (++stepCount > CombatEventAdvanceSystem.MaxEventsPerAdvance)
                    throw new DomainException(DomainErrorCode.InvariantViolation, "斗法剧本推进超过最大事件数。");
                var prevElapsed = encounter.ElapsedSeconds;
                var frozenMaskA = CaptureFrozenMask(encounter.SideA);
                var frozenMaskB = CaptureFrozenMask(encounter.SideB);
                var stepTarget = Math.Min(settings.MaxDuelSeconds,
                    NextConsumableWake(encounter, sideARuntimes, sideBRuntimes, sideACombatants, sideBCombatants));
                CombatEventAdvanceSystem.AdvanceOneDuelBoundary(battle, stepTarget);
                var dt = encounter.ElapsedSeconds - prevElapsed;
                if (dt > 0)
                {
                    ShiftFrozenSideConsumables(sideARuntimes, frozenMaskA, dt);
                    ShiftFrozenSideConsumables(sideBRuntimes, frozenMaskB, dt);
                }
                AppendStepEvents();
                if (encounter.Outcome == CombatOutcome.Running)
                {
                    battle.Dispatch<IDuelExpireSustained>();
                    EvaluateSymmetricConsumables(battle, evaluateInstant: true);
                }
            }
        }

        if (encounter.Outcome == CombatOutcome.Running)
        {
            // 先按截止时血比裁决，再清算离场还盾。
            encounter.Outcome = arena ? ArenaBattle.Decide(encounter) : CombatOutcome.Draw;
            List<CombatEvent>? timeoutEndEvents = null;
            CombatMomentTags.EndShields(encounter, ref timeoutEndEvents);
            if (timeoutEndEvents is { Count: > 0 })
                AppendCombatEvents(encounter, initiatorCombatSide, timeoutEndEvents, events,
                    trackedSideAHp, trackedSideBHp, trackedSideAMp, trackedSideBMp, trackedSideAShield, trackedSideBShield);
            EmitResourceSyncIfChanged(encounter, initiatorCombatSide, events,
                trackedSideAHp, trackedSideBHp, trackedSideAMp, trackedSideBMp, trackedSideAShield, trackedSideBShield);
        }

        if (arena && encounter.Outcome == CombatOutcome.Draw)
            encounter.Outcome = ArenaBattle.Decide(encounter);
        if (arena) RecordArenaState(final: true);
        var rawOutcome = encounter.Outcome;
        var initiatorOutcome = swapped ? FlipOutcome(rawOutcome) : rawOutcome;
        var defenderOutcome = FlipOutcome(initiatorOutcome);
        var duration = Math.Max(encounter.ElapsedSeconds, 1e-9);

        var initiatorUnits = encounter.UnitsOf(initiatorCombatSide);
        var defenderUnits = encounter.UnitsOf(defenderCombatSide);
        var initiatorMemberStats = ProjectSideMemberStats(statsBook, initiatorUnits, initiatorSide);
        var defenderMemberStats = ProjectSideMemberStats(statsBook, defenderUnits, defenderSide);
        var initiatorMemberRecords = BuildSideMemberRecords(recorder, initiatorOutcome, duration, initiatorCombatSide, initiatorSide.Count);
        var defenderMemberRecords = BuildSideMemberRecords(recorder, defenderOutcome, duration, defenderCombatSide, defenderSide.Count);

        return new DuelScript(
            initiatorOutcome,
            duration,
            events,
            CollectSideStagedItems(initiatorSide),
            CollectSideStagedItems(defenderSide),
            InitiatorStats: initiatorMemberStats[0],
            DefenderStats: defenderMemberStats[0],
            InitiatorRecord: initiatorMemberRecords[0],
            DefenderRecord: defenderMemberRecords[0],
            InitiatorMemberStats: initiatorMemberStats,
            DefenderMemberStats: defenderMemberStats,
            InitiatorMemberRecords: initiatorMemberRecords,
            DefenderMemberRecords: defenderMemberRecords);

        void RecordArenaState(bool final)
        {
            EmitResourceSyncIfChanged(encounter, initiatorCombatSide, events,
                trackedSideAHp, trackedSideBHp, trackedSideAMp, trackedSideBMp, trackedSideAShield, trackedSideBShield);
            RecordUnit(encounter.SideA[0], ref buffsA, ref lastScoreA, ref castA, final);
            RecordUnit(encounter.SideB[0], ref buffsB, ref lastScoreB, ref castB, final);
        }

        void RecordUnit(CombatantState unit, ref DuelVisibleBuff[] previous, ref double lastScore, ref (int Index, double End) cast, bool final)
        {
            var score = encounter.ArenaEffectiveDamage![(int)unit.Side];
            var buffs = unit.Buffs;
            var changed = previous.Length != buffs.Count;
            for (var i = 0; !changed && i < previous.Length; i++)
                changed = previous[i].BuffId != buffs[i].BuffId || previous[i].Name != buffs[i].Name
                    || previous[i].Stacks != buffs[i].Stacks || previous[i].ExpiresAtSeconds != buffs[i].ExpiresAtSeconds;
            var castEnd = !final && double.IsFinite(unit.NextAttackAtSeconds) && unit.PendingActionDurationSeconds > 0
                ? unit.NextAttackAtSeconds : 0;
            if (!changed && score == lastScore && !final && cast == (unit.PendingSkillIndex, castEnd)) return;
            cast = (unit.PendingSkillIndex, castEnd);
            lastScore = score;
            if (changed)
            {
                previous = buffs.Select(b => new DuelVisibleBuff(b.BuffId, b.Name, b.Stacks, b.ExpiresAtSeconds)).ToArray();
            }
            var side = unit.Side == initiatorCombatSide;
            events.Add(new DuelScriptEvent(encounter.ElapsedSeconds, side, side, 0, true, false, unit.Hitpoints,
                AttackerManapointsAfter: unit.Manapoints, TargetManapointsAfter: unit.Manapoints,
                AttackerShieldAfter: unit.Shield, TargetShieldAfter: unit.Shield)
                {
                    ArenaKind = "sync", IsResourceSync = true, EffectiveDamageAfter = score, TargetBuffsAfter = changed ? previous : null,
                    CastEndSeconds = castEnd,
                    CastingId = castEnd > 0 && unit.PendingSkillIndex >= 0 && unit.PendingSkillIndex < unit.Skills.Count
                        ? DeterministicCombatEngine.AbilityText(unit.Skills[unit.PendingSkillIndex].Ability, "id") : null
                });
        }

        void AppendStepEvents()
        {
            if (battle.Phase.Events is { Count: > 0 } stepEvents)
                AppendCombatEvents(encounter, initiatorCombatSide, stepEvents, events,
                    trackedSideAHp, trackedSideBHp, trackedSideAMp, trackedSideBMp, trackedSideAShield, trackedSideBShield);
            EmitResourceSyncIfChanged(encounter, initiatorCombatSide, events,
                trackedSideAHp, trackedSideBHp, trackedSideAMp, trackedSideBMp, trackedSideAShield, trackedSideBShield);
        }
    }

    /// <summary>生成阵营成员的规范化排序键，确保 (A, B) 与 (B, A) 传入时内部映射为同一 (SideA, SideB)。</summary>
    private static string CanonicalSideKey(IReadOnlyList<DuelCombatant> side)
    {
        var sb = new StringBuilder(side.Count * 40);
        for (var i = 0; i < side.Count; i++)
        {
            if (i > 0) sb.Append(',');
            sb.Append(side[i].PlayerId.Value.ToString("N"));
            sb.Append(':');
            sb.Append(side[i].DisplayName);
        }
        return sb.ToString();
    }

    private static CombatantTemplate[] BuildTemplates(IReadOnlyList<DuelCombatant> combatants)
    {
        var templates = new CombatantTemplate[combatants.Count];
        for (var i = 0; i < combatants.Count; i++)
            templates[i] = new CombatantTemplate(combatants[i].Stats, combatants[i].Skills, Kind: CombatantKind.Player);
        return templates;
    }

    private static void WireExternalBuffs(CombatEncounterState encounter, IReadOnlyList<CombatantState> units,
        IReadOnlyList<DuelCombatant> combatants)
    {
        for (var i = 0; i < units.Count; i++)
        {
            if (combatants[i].ExternalBuffs is not { Count: > 0 } external) continue;
            var unit = units[i];
            var snapshotUnix = combatants[i].SnapshotAtUnixSeconds;
            unit.ExternalBuffStacks = buffId => Systems.ActionExecutionRules.SumUnmergedActiveBuffStacks(
                unit, external, buffId, snapshotUnix + encounter.ElapsedSeconds);
        }
    }

    private static DuelConsumableRuntime?[] BuildSideConsumables(IReadOnlyList<DuelCombatant> combatants,
        GameDataCatalog? gameData, out bool any)
    {
        any = false;
        var runtimes = new DuelConsumableRuntime?[combatants.Count];
        for (var i = 0; i < combatants.Count; i++)
        {
            var rt = BuildConsumableRuntime(combatants[i], gameData);
            runtimes[i] = rt;
            if (rt is not null) any = true;
        }
        return runtimes;
    }

    private static double[] InitHp(IReadOnlyList<DuelCombatant> combatants)
    {
        var arr = new double[combatants.Count];
        for (var i = 0; i < combatants.Count; i++) arr[i] = combatants[i].Stats.MaxHitpoints;
        return arr;
    }

    private static double[] InitMp(IReadOnlyList<DuelCombatant> combatants)
    {
        var arr = new double[combatants.Count];
        for (var i = 0; i < combatants.Count; i++) arr[i] = combatants[i].Stats.MaxManapoints;
        return arr;
    }

    private static DuelConsumableRuntime? BuildConsumableRuntime(DuelCombatant combatant, GameDataCatalog? gameData)
    {
        if (gameData is null || combatant.ConsumableSlots is not { Count: > 0 } slots) return null;
        var runtime = new DuelConsumableRuntime { Triggers = combatant.ConsumableTriggers };
        if (combatant.ItemBalances is not null)
            foreach (var pair in combatant.ItemBalances)
                runtime.Balances[pair.Key] = pair.Value;

        foreach (var slot in slots)
        {
            if (!new ItemId(slot.ItemId).IsValid
                || !gameData.Items.TryGetValue(new ItemId(slot.ItemId), out var item)
                || item.Consumable is not { Durable: false } consumable
                || !consumable.UsableInBars.Contains(AutoUseBar.Combat)
                || !gameData.RawItems.TryGetValue(item.Id.Value, out var rawItem)
                || !rawItem.TryGetProperty("consumable", out var rawConsumable))
                continue;
            if (consumable is { IsContinuous: true, DurationSeconds: > 0 })
            {
                if (!string.Equals(slot.Group, AutoUseSlotState.SlotGroupGeneral, StringComparison.Ordinal))
                    continue;
                runtime.SustainedSlots.Add(new DuelSlotRuntime
                {
                    Item = item,
                    Consumable = consumable,
                    RawConsumable = rawConsumable,
                    IsSustained = true,
                    SustainedExpiresAtSeconds = slot.InitialSustainedRemainingSeconds > 0
                        ? slot.InitialSustainedRemainingSeconds : 0
                });
            }
            else if (!consumable.IsContinuous && consumable.CooldownSeconds > 0)
            {
                runtime.InstantSlots.Add(new DuelSlotRuntime
                {
                    Item = item,
                    Consumable = consumable,
                    RawConsumable = rawConsumable,
                    IsSustained = false,
                    AvailableAtSeconds = Math.Max(0, slot.InitialCooldownRemainingSeconds)
                });
            }
        }
        return runtime.SustainedSlots.Count > 0 || runtime.InstantSlots.Count > 0 ? runtime : null;
    }

    private static void RecordBattleStartTraits(DuelActionRecorder recorder, CombatantState unit)
    {
        for (var i = 0; i < unit.Buffs.Count; i++)
        {
            var buff = unit.Buffs[i];
            var traitId = buff.BuffId switch
            {
                CombatTraitRules.UnseenBuffId => CombatTraitRules.UnseenTraitId,
                "buff.chujian" => CombatTraitRules.FirstSightTraitId,
                "buff.yusuzebuda" => CombatTraitRules.HasteTraitId,
                "buff.woyaodashige" => CombatTraitRules.OutnumberedTraitId,
                "buff.dantiaowang" => CombatTraitRules.DuelKingTraitId,
                _ => null
            };
            if (traitId is not null)
                recorder.RecordBuff(unit, unit, buff.BuffId, buff.Stacks, DuelRecordActionKind.Trait, 0, traitId);
        }
    }

    private static void InjectSideActiveSustainedBuffs(CombatEncounterState encounter, IReadOnlyList<CombatantState> units,
        DuelConsumableRuntime?[] runtimes, double elapsed, ICombatActionRecorder? recorder)
    {
        for (var i = 0; i < units.Count; i++)
        {
            var runtime = runtimes[i];
            if (runtime is null) continue;
            var caster = units[i];
            var allies = encounter.AlliesOf(caster);
            foreach (var slot in runtime.SustainedSlots)
            {
                if (slot.SustainedExpiresAtSeconds <= elapsed + 1e-9) continue;
                var isFormation = string.Equals(slot.Item.SubCategory, AutoUseBar.Formation, StringComparison.Ordinal);
                var actionKind = isFormation ? DuelRecordActionKind.Formation : DuelRecordActionKind.Item;
                recorder?.BeginAction(elapsed, caster, actionKind, slot.Item.Id.Value);
                try
                {
                    InjectSustainedSlotBuffs(encounter, caster, isFormation ? allies : null, slot, slot.SustainedExpiresAtSeconds, recorder);
                }
                finally
                {
                    recorder?.EndAction();
                }
            }
        }
    }

    /// <summary>注入持续消耗品 Buff：光环阵盘（teamWide != false）对全队在场存活单位生效（总纲 §7.9.5），个人奇阵盘与丹药仅作用于使用者单体。</summary>
    private static void InjectSustainedSlotBuffs(CombatEncounterState encounter, CombatantState caster,
        IReadOnlyList<CombatantState>? teamTargets, DuelSlotRuntime slot, double expiresAtSeconds, ICombatActionRecorder? recorder = null)
    {
        if (!slot.RawConsumable.TryGetProperty("buffs", out var buffs) || buffs.ValueKind != JsonValueKind.Array)
            return;
        foreach (var buff in buffs.EnumerateArray())
        {
            var buffId = buff.GetProperty("buffId").GetString()!;
            var name = JsonRead.Text(buff, "name") ?? buffId;
            var effects = BuffEffectParser.Parse(buff, 1.0);
            var isTeamWide = teamTargets is not null && (!buff.TryGetProperty("teamWide", out var tw) || tw.GetBoolean());
            if (isTeamWide)
            {
                for (var t = 0; t < teamTargets!.Count; t++)
                {
                    var target = teamTargets[t];
                    if (!target.IsAlive) continue;
                    CombatBuffTags.Refresh(encounter, target, new CombatBuffState(buffId, expiresAtSeconds, 1, name, ResetOnWave: true, Effects: effects));
                    recorder?.RecordBuff(caster, target, buffId, 1);
                }
            }
            else
            {
                CombatBuffTags.Refresh(encounter, caster, new CombatBuffState(buffId, expiresAtSeconds, 1, name, ResetOnWave: true, Effects: effects));
                recorder?.RecordBuff(caster, caster, buffId, 1);
            }
        }
    }

    private static ulong CaptureFrozenMask(IReadOnlyList<CombatantState> units)
    {
        ulong mask = 0;
        for (var i = 0; i < units.Count && i < 64; i++)
            if (units[i].IsTimeFrozen) mask |= 1UL << i;
        return mask;
    }

    private static void ShiftFrozenSideConsumables(DuelConsumableRuntime?[] runtimes, ulong frozenMask, double dt)
    {
        if (frozenMask == 0 || dt <= 0) return;
        for (var i = 0; i < runtimes.Length && i < 64; i++)
        {
            if ((frozenMask & (1UL << i)) == 0 || runtimes[i] is not { } runtime) continue;
            foreach (var slot in runtime.InstantSlots)
                if (slot.AvailableAtSeconds > 0) slot.AvailableAtSeconds += dt;
            foreach (var slot in runtime.SustainedSlots)
                if (slot.SustainedExpiresAtSeconds > 0) slot.SustainedExpiresAtSeconds += dt;
        }
    }

    private static void ExpireSideSustainedSlots(DuelConsumableRuntime?[] runtimes, double elapsed)
    {
        for (var i = 0; i < runtimes.Length; i++)
        {
            var runtime = runtimes[i];
            if (runtime is null) continue;
            foreach (var slot in runtime.SustainedSlots)
                if (slot.SustainedExpiresAtSeconds > 0 && slot.SustainedExpiresAtSeconds <= elapsed + 1e-9)
                    slot.SustainedExpiresAtSeconds = 0;
        }
    }

    /// <summary>扫描双方消耗品冷却、持续到期、战外 Buff 到期及剩余读条时间跨越时刻，返回下一个消耗品重检边界（秒）。</summary>
    private static double NextConsumableWake(CombatEncounterState encounter,
        DuelConsumableRuntime?[] sideARuntimes, DuelConsumableRuntime?[] sideBRuntimes,
        IReadOnlyList<DuelCombatant> sideACombatants, IReadOnlyList<DuelCombatant> sideBCombatants)
    {
        var elapsed = encounter.ElapsedSeconds;
        var next = double.PositiveInfinity;
        for (var i = 0; i < sideARuntimes.Length; i++) ScanRuntime(sideARuntimes[i], encounter.SideA[i], encounter.SideB);
        for (var i = 0; i < sideBRuntimes.Length; i++) ScanRuntime(sideBRuntimes[i], encounter.SideB[i], encounter.SideA);
        for (var i = 0; i < sideACombatants.Count; i++) ScanExternal(sideACombatants[i].ExternalBuffs, sideACombatants[i].SnapshotAtUnixSeconds);
        for (var i = 0; i < sideBCombatants.Count; i++) ScanExternal(sideBCombatants[i].ExternalBuffs, sideBCombatants[i].SnapshotAtUnixSeconds);
        return next;

        void ScanRuntime(DuelConsumableRuntime? runtime, CombatantState caster, IReadOnlyList<CombatantState> opponents)
        {
            if (runtime is null || caster.IsTimeFrozen) return;
            CombatantState? pickedTarget = null;
            var targetPicked = false;
            void ScanCastingTriggers(DuelSlotRuntime slot, bool ready)
            {
                if (!ready || !caster.IsAlive) return;
                if (runtime.Balances.GetValueOrDefault(slot.Item.Id.Value) < 1d) return;
                var triggers = ConsumableTriggerResolver.Resolve(slot.Item.Id.Value, slot.Consumable, runtime.Triggers);
                if (!SkillTriggerEvaluator.HasCastingRemainingCondition(triggers)) return;
                if (!targetPicked)
                {
                    targetPicked = true;
                    pickedTarget = PickConsumableTarget(encounter, caster, opponents, runtime.StrikeUseCount);
                }
                var wakeAt = SkillTriggerEvaluator.NextCastingRemainingWakeSeconds(
                    triggers, caster, pickedTarget, elapsed, castingVisible: true);
                if (wakeAt > elapsed + 1e-9 && wakeAt < next)
                    next = wakeAt;
            }
            foreach (var slot in runtime.InstantSlots)
            {
                if (slot.AvailableAtSeconds > elapsed + 1e-9)
                {
                    if (slot.AvailableAtSeconds < next) next = slot.AvailableAtSeconds;
                }
                else
                {
                    ScanCastingTriggers(slot, ready: true);
                }
            }
            foreach (var slot in runtime.SustainedSlots)
            {
                if (slot.SustainedExpiresAtSeconds > elapsed + 1e-9)
                {
                    if (slot.SustainedExpiresAtSeconds < next) next = slot.SustainedExpiresAtSeconds;
                }
                else
                {
                    ScanCastingTriggers(slot, ready: true);
                }
            }
        }

        void ScanExternal(IReadOnlyList<ActiveBuff>? external, double snapshotAtUnix)
        {
            if (external is null) return;
            for (var i = 0; i < external.Count; i++)
            {
                var relExpiry = external[i].ExpiresAtUnixSeconds - snapshotAtUnix;
                if (relExpiry > elapsed + 1e-9 && relExpiry < next)
                    next = relExpiry;
            }
        }
    }

    private static CombatantState? PickConsumableTarget(CombatEncounterState encounter, CombatantState caster,
        IReadOnlyList<CombatantState> opponents, double strikeUseCount)
    {
        var sideTag = Systems.CombatActSystem.SymmetricUnitSide(encounter.Seed, caster.Side, caster.SideIndex);
        return DeterministicCombatEngine.SelectTarget(opponents, encounter.Seed, sideTag,
            caster.AttackCount + strikeUseCount, 24, encounter: encounter);
    }

    private static void SyncTrackedUnit(CombatantState unit,
        double[] trackedSideAHp, double[] trackedSideBHp, double[] trackedSideAMp, double[] trackedSideBMp,
        double[] trackedSideAShield, double[] trackedSideBShield)
    {
        if (unit.Side == CombatSide.SideA)
        {
            trackedSideAHp[unit.SideIndex] = unit.Hitpoints;
            trackedSideAMp[unit.SideIndex] = unit.Manapoints;
            trackedSideAShield[unit.SideIndex] = unit.Shield;
        }
        else
        {
            trackedSideBHp[unit.SideIndex] = unit.Hitpoints;
            trackedSideBMp[unit.SideIndex] = unit.Manapoints;
            trackedSideBShield[unit.SideIndex] = unit.Shield;
        }
    }

    private static void UpdateDuelOutcome(CombatEncounterState encounter)
    {
        encounter.Outcome = (DeterministicCombatEngine.AnyAlive(encounter.SideA), DeterministicCombatEngine.AnyAlive(encounter.SideB)) switch
        {
            (true, true) => CombatOutcome.Running,
            (true, false) => CombatOutcome.PlayerWon,
            (false, true) => CombatOutcome.EnemyWon,
            _ => CombatOutcome.Draw
        };
    }

    private static CombatOutcome FlipOutcome(CombatOutcome outcome) => outcome switch
    {
        CombatOutcome.PlayerWon => CombatOutcome.EnemyWon,
        CombatOutcome.EnemyWon => CombatOutcome.PlayerWon,
        var other => other
    };

    /// <summary>比对各单位当前血/蓝/盾与上次已发帧的差值，若变化则补发一条资源同步帧供前端血条平滑对齐。</summary>
    private static void EmitResourceSyncIfChanged(
        CombatEncounterState encounter,
        CombatSide initiatorCombatSide,
        List<DuelScriptEvent> events,
        double[] trackedSideAHp,
        double[] trackedSideBHp,
        double[] trackedSideAMp,
        double[] trackedSideBMp,
        double[] trackedSideAShield,
        double[] trackedSideBShield)
    {
        SyncSide(encounter.SideA, trackedSideAHp, trackedSideAMp, trackedSideAShield);
        SyncSide(encounter.SideB, trackedSideBHp, trackedSideBMp, trackedSideBShield);

        void SyncSide(IReadOnlyList<CombatantState> units, double[] trackedHp, double[] trackedMp, double[] trackedShield)
        {
            for (var i = 0; i < units.Count; i++)
            {
                var unit = units[i];
                // 起手扣血可能被同刻回复抵消，独立投影已支付的代价，不公开随后可能被打断的技能。
                if (unit.ArenaHpCost > 0)
                {
                    var side = unit.Side == initiatorCombatSide;
                    events.Add(new DuelScriptEvent(encounter.ElapsedSeconds, side, side, 0, true, false, unit.Hitpoints,
                        AttackerManapointsAfter: unit.Manapoints, TargetManapointsAfter: unit.Manapoints,
                        AttackerShieldAfter: unit.Shield, TargetShieldAfter: unit.Shield)
                        { ArenaKind = "hpCost", HpCost = unit.ArenaHpCost });
                    unit.ArenaHpCost = 0;
                }
                if (Math.Abs(unit.Hitpoints - trackedHp[i]) <= 1e-9
                    && Math.Abs(unit.Manapoints - trackedMp[i]) <= 1e-9
                    && Math.Abs(unit.Shield - trackedShield[i]) <= 1e-9)
                    continue;
                var healed = Math.Max(0, unit.Hitpoints - trackedHp[i]);
                trackedHp[i] = unit.Hitpoints;
                trackedMp[i] = unit.Manapoints;
                trackedShield[i] = unit.Shield;
                var isInitiator = unit.Side == initiatorCombatSide;
                events.Add(new DuelScriptEvent(
                    encounter.ElapsedSeconds,
                    isInitiator,
                    isInitiator,
                    0,
                    true,
                    false,
                    unit.Hitpoints,
                    null,
                    healed,
                    unit.Manapoints,
                    unit.Manapoints,
                    AttackerUnitIndex: unit.SideIndex,
                    TargetUnitIndex: unit.SideIndex,
                    AttackerShieldAfter: unit.Shield,
                    TargetShieldAfter: unit.Shield)
                {
                    ArenaKind = encounter.ArenaEffectiveDamage is null ? null : "sync",
                    IsResourceSync = encounter.ArenaEffectiveDamage is not null,
                    EffectiveDamageAfter = encounter.ArenaEffectiveDamage?[(int)unit.Side]
                });
            }
        }
    }

    private static void AppendCombatEvents(
        CombatEncounterState encounter,
        CombatSide initiatorCombatSide,
        IReadOnlyList<CombatEvent> combatEvents,
        List<DuelScriptEvent> events,
        double[] trackedSideAHp,
        double[] trackedSideBHp,
        double[] trackedSideAMp,
        double[] trackedSideBMp,
        double[] trackedSideAShield,
        double[] trackedSideBShield)
    {
        for (var i = 0; i < combatEvents.Count; i++)
        {
            var combatEvent = combatEvents[i];
            var attacker = encounter.FindUnit(combatEvent.AttackerId);
            var target = encounter.FindUnit(combatEvent.TargetId);
            if (attacker is null || target is null) continue;

            var attackerIsInitiator = attacker.Side == initiatorCombatSide;
            var targetIsInitiator = target.Side == initiatorCombatSide;

            var targetHpArr = target.Side == CombatSide.SideA ? trackedSideAHp : trackedSideBHp;
            var targetMpArr = target.Side == CombatSide.SideA ? trackedSideAMp : trackedSideBMp;
            var attackerMpArr = attacker.Side == CombatSide.SideA ? trackedSideAMp : trackedSideBMp;
            var targetShieldArr = target.Side == CombatSide.SideA ? trackedSideAShield : trackedSideBShield;
            var attackerShieldArr = attacker.Side == CombatSide.SideA ? trackedSideAShield : trackedSideBShield;

            targetHpArr[target.SideIndex] = combatEvent.TargetHitpointsAfter;
            if (combatEvent.AttackerManapointsAfter is { } attackerMp)
                attackerMpArr[attacker.SideIndex] = attackerMp;
            if (combatEvent.TargetManapointsAfter is { } targetMp)
                targetMpArr[target.SideIndex] = targetMp;
            if (combatEvent.AttackerShieldAfter is { } attackerSh)
                attackerShieldArr[attacker.SideIndex] = attackerSh;
            if (combatEvent.TargetShieldAfter is { } targetSh)
                targetShieldArr[target.SideIndex] = targetSh;

            events.Add(new DuelScriptEvent(
                combatEvent.AtSeconds,
                attackerIsInitiator,
                targetIsInitiator,
                combatEvent.Damage,
                combatEvent.Hit,
                combatEvent.Critical,
                combatEvent.TargetHitpointsAfter,
                combatEvent.AbilityId,
                combatEvent.Healing,
                attackerMpArr[attacker.SideIndex],
                targetMpArr[target.SideIndex],
                combatEvent.Break,
                combatEvent.Parried,
                combatEvent.AbilityNameOverride,
                AttackerUnitIndex: attacker.SideIndex,
                TargetUnitIndex: target.SideIndex,
                AttackerShieldAfter: attackerShieldArr[attacker.SideIndex],
                TargetShieldAfter: targetShieldArr[target.SideIndex])
            {
                ActionDurationSeconds = combatEvent.ActionDurationSeconds,
                ArenaKind = encounter.ArenaEffectiveDamage is null ? null : combatEvent.Arena?.Kind ?? "passive",
                HpLost = combatEvent.Arena?.HpLost,
                ShieldAbsorbed = combatEvent.Arena?.ShieldAbsorbed,
                DamageKind = combatEvent.Arena?.HpLost is not null ? combatEvent.DamageKind : null
            });
            // 等波次完成伤害、吸血和资源回填后再拆出汲取帧，不能在战斗事件列表中插入占位。
            if (combatEvent.Arena is { ManaDrained: > 0 } detail)
                events.Add(new DuelScriptEvent(combatEvent.AtSeconds, attackerIsInitiator, targetIsInitiator,
                    0, true, false, combatEvent.TargetHitpointsAfter,
                    AttackerManapointsAfter: attackerMpArr[attacker.SideIndex], TargetManapointsAfter: targetMpArr[target.SideIndex],
                    AttackerShieldAfter: attackerShieldArr[attacker.SideIndex], TargetShieldAfter: targetShieldArr[target.SideIndex])
                    { ArenaKind = "mpDrain", ManaDrained = detail.ManaDrained, ManaRestored = detail.ManaRestored });
        }
    }

    /// <summary>把共享统计账本按阵营各成员视角分别重标（本人置为 player，其余队友置为 ally:{i}）。</summary>
    private static IReadOnlyList<CombatUnitStatDocument>[] ProjectSideMemberStats(
        CombatUnitStatsBook statsBook,
        IReadOnlyList<CombatantState> sideUnits,
        IReadOnlyList<DuelCombatant> sideCombatants)
    {
        var rawEntries = new CombatUnitStatEntry?[sideUnits.Count];
        for (var i = 0; i < sideUnits.Count; i++)
            rawEntries[i] = statsBook.Entries.FirstOrDefault(entry => entry.UnitKey == sideUnits[i].Id);

        var perMember = new IReadOnlyList<CombatUnitStatDocument>[sideUnits.Count];
        for (var selfIdx = 0; selfIdx < sideUnits.Count; selfIdx++)
        {
            var docs = new List<CombatUnitStatDocument>(sideUnits.Count);
            for (var i = 0; i < sideUnits.Count; i++)
            {
                var entry = rawEntries[i];
                if (entry is null) continue;
                var isSelf = i == selfIdx;
                docs.Add(ToDocument(entry) with
                {
                    UnitKey = isSelf ? "player" : $"ally:{i}",
                    Kind = isSelf ? CombatStatUnitKind.Self : CombatStatUnitKind.Ally,
                    DisplayName = isSelf ? "" : sideCombatants[i].DisplayName
                });
            }
            perMember[selfIdx] = docs.ToArray();
        }
        return perMember;
    }

    private static DuelBattleRecordDocument[] BuildSideMemberRecords(
        DuelActionRecorder recorder,
        CombatOutcome sideOutcome,
        double duration,
        CombatSide side,
        int memberCount)
    {
        var records = new DuelBattleRecordDocument[memberCount];
        for (var i = 0; i < memberCount; i++)
            records[i] = recorder.BuildRecord(sideOutcome, duration, side, viewerMemberIndex: i);
        return records;
    }

    private static IReadOnlyList<DuelStagedItem> CollectSideStagedItems(IReadOnlyList<DuelCombatant> combatants)
    {
        if (combatants.Count == 1) return combatants[0].StagedItems;
        var merged = new List<DuelStagedItem>();
        for (var i = 0; i < combatants.Count; i++)
            merged.AddRange(combatants[i].StagedItems);
        return merged;
    }

    private static CombatUnitStatDocument ToDocument(CombatUnitStatEntry unit)
        => CombatUnitStatsBook.ToDocument(unit);
}

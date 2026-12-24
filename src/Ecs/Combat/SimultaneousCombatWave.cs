using Domain.Combat;

namespace DaoHua.Ecs;

/// <summary>
/// 对称战斗（<see cref="CombatEncounterState.IsSymmetric"/>）的同刻同时生效波次缓冲区：
/// 当同一时间戳 <c>t</c> 存在 ≥2 名到点出手的存活单位时，
/// 阶段 1 基于波初冻结快照完成全部命中/伤害/反伤/阵盘反击/特质/治疗/Buff 求值，
/// 阶段 2 在波末按「统一落伤（遵循欲速则不达留一）→ 仍存活者结算治疗与吸血 → 灵力/威胁/Buff 与派生层数 → 刷新存活人数特质 → 回填尾帧资源」
/// 原子提交，确保同刻互杀判平且无任何先后手或满血吸血顺序偏向。
/// </summary>
internal sealed class SimultaneousCombatWave
{
    internal List<(CombatantState Owner, string Id, CombatantStats Stats, double MirrorMana)>? Summons { get; set; }
    private List<(CombatantState Target, double Seconds)>? _stuns;
    private List<(CombatantState Unit, double Paid)>? _guichao;

    internal void RecordGuichao(CombatantState unit, double paid) => (_guichao ??= []).Add((unit, paid));

    internal void RecordStun(CombatantState target, double seconds) => (_stuns ??= []).Add((target, seconds));

    private readonly record struct PendingDamageEntry(
        CombatantState Attacker,
        CombatantState Target,
        double Damage,
        bool AccumulateXuyi,
        bool BypassShield,
        bool RageFollowup,
        bool CountQingtian,
        bool AccumulateXueji,
        bool IsHealthCost,
        bool Elemental,
        bool BasicHit,
        ArenaEventDetail? Arena,
        object? RecorderActionHandle);

    private readonly record struct PendingHealEntry(
        CombatantState Source,
        CombatantState Target,
        DuelRecordEffectKind RecordKind,
        double Amount,
        string? DefId,
        int CombatEventIndex,
        object? RecorderActionHandle);

    private readonly record struct UnitBuffKey(CombatantState Unit, string BuffId);

    private sealed class UnitBuffKeyComparer : IEqualityComparer<UnitBuffKey>
    {
        public static readonly UnitBuffKeyComparer Instance = new();
        public bool Equals(UnitBuffKey x, UnitBuffKey y)
            => ReferenceEquals(x.Unit, y.Unit) && string.Equals(x.BuffId, y.BuffId, StringComparison.Ordinal);
        public int GetHashCode(UnitBuffKey obj)
            => HashCode.Combine(System.Runtime.CompilerServices.RuntimeHelpers.GetHashCode(obj.Unit), StringComparer.Ordinal.GetHashCode(obj.BuffId));
    }

    private readonly Dictionary<CombatantState, double> _localVirtualHp = new(ReferenceEqualityComparer.Instance);
    private readonly Dictionary<CombatantState, double> _localVirtualShield = new(ReferenceEqualityComparer.Instance);
    private readonly HashSet<CombatantState> _localBlockConsumed = new(ReferenceEqualityComparer.Instance);
    private readonly HashSet<CombatantState> _blockBuffConsumed = new(ReferenceEqualityComparer.Instance);
    private readonly List<PendingDamageEntry> _damages = [];
    private readonly List<PendingHealEntry> _heals = [];
    private readonly Dictionary<CombatantState, double> _manaDeltas = new(ReferenceEqualityComparer.Instance);
    private readonly Dictionary<CombatantState, double> _shieldGains = new(ReferenceEqualityComparer.Instance);
    private readonly HashSet<CombatantState> _shieldConsumed = new(ReferenceEqualityComparer.Instance);
    private readonly Dictionary<CombatantState, double> _threatDeltas = new(ReferenceEqualityComparer.Instance);
    private readonly Dictionary<CombatantState, double> _threatBonusDeltas = new(ReferenceEqualityComparer.Instance);
    private readonly List<CombatBuffWrite> _buffWrites = [];
    private readonly Dictionary<UnitBuffKey, PreviewBuffEntry> _previewBuffStacks = new(UnitBuffKeyComparer.Instance);
    private readonly HashSet<CombatantState> _xuyiConsumed = new(ReferenceEqualityComparer.Instance);
    private readonly Dictionary<CombatantState, double> _shengjizhanfangGains = new(ReferenceEqualityComparer.Instance);
    private readonly HashSet<CombatantState> _downedRecorded = new(ReferenceEqualityComparer.Instance);
    private readonly int _eventsStartIndex;
    private double _xuejiExternalGain;

    private sealed class PreviewBuffEntry(bool basePresent, double baseStacks)
    {
        public bool BasePresent = basePresent;
        public double BaseStacks = baseStacks;
        public List<(double Initial, double Cap, bool KeepMax)>? Grants;
    }

    /// <summary>初始化同刻波次缓冲区，并记录波初事件列表起点下标以便波末回填尾帧资源。</summary>
    public SimultaneousCombatWave(int eventsStartIndex)
    {
        _eventsStartIndex = eventsStartIndex;
    }

    /// <summary>切换至本波次下一名出手单位前重置本地虚拟气血与护盾，隔离不同出手者之间的同刻互杀影响。</summary>
    public void BeginActor()
    {
        _localVirtualHp.Clear();
        _localVirtualShield.Clear();
        _localBlockConsumed.Clear();
    }

    /// <summary>读取目标在当前出手者视角下的剩余气血（反映同一出手者多段连击的递减，不受同波其他出手者干扰）。</summary>
    public double GetLocalVirtualHp(CombatantState target)
        => _localVirtualHp.TryGetValue(target, out var hp) ? hp : target.Hitpoints;

    /// <summary>读取目标在当前出手者视角下的剩余护盾。</summary>
    public double GetLocalVirtualShield(CombatantState target)
        => _localVirtualShield.TryGetValue(target, out var shield) ? shield : target.Shield;

    /// <summary>判断目标在当前出手者本次动作内是否仍存活。</summary>
    public bool IsLocallyAlive(CombatantState target) => GetLocalVirtualHp(target) > 1e-12;

    /// <summary>登记一次同刻护盾获取（波末仅对仍存活目标落账）。</summary>
    public void AddShieldGain(CombatantState target, double amount)
    {
        if (!double.IsFinite(amount) || amount <= 1e-9) return;
        _shieldGains[target] = _shieldGains.GetValueOrDefault(target) + amount;
    }

    /// <summary>登记本波次单位主动引爆并消耗全部护盾（如「迸裂」）。</summary>
    public void ConsumeAllShield(CombatantState unit) => _shieldConsumed.Add(unit);

    /// <summary>登记一次同刻伤害（返回按当前出手者虚拟护盾与气血裁决的伤害与实伤，用于吸血/燃魂/反伤计算）。</summary>
    public (double Damage, double Actual, bool LocalDowned) RecordDamage(
        CombatEncounterState encounter,
        CombatantState attacker,
        CombatantState target,
        double damage,
        bool accumulateXuyi,
        bool bypassShield = false,
        bool rageFollowup = false,
        bool countQingtian = true,
        bool isDirectHit = true,
        bool accumulateXueji = true,
        bool isHealthCost = false, ArenaEventDetail? arena = null, bool elemental = true, bool basicHit = false)
    {
        var virtualHp = GetLocalVirtualHp(target);
        if (virtualHp <= 1e-12) return (0, 0, false);
        var remaining = Math.Max(0, damage);
        // 同刻单次直接打击护体抵挡（如天罡护体符）：同一出手者连击仅首段消耗，波末统一移除状态，保持双侧镜像对称。
        if (isDirectHit && remaining > 0 && target.Buffs.Count > 0 && !_localBlockConsumed.Contains(target))
        {
            var blockRatio = Math.Clamp(target.BuffTotal(BuffEffectChannel.NextHitDamageBlockRatio), 0d, 1d);
            if (blockRatio > 1e-12)
            {
                var maxHpRatio = Math.Max(0d, target.BuffTotal(BuffEffectChannel.NextHitDamageBlockMaxHpRatio));
                var maxBlock = maxHpRatio > 0d ? target.Stats.MaxHitpoints * maxHpRatio : remaining;
                var blocked = Math.Min(remaining * blockRatio, maxBlock);
                remaining = Math.Max(0d, remaining - blocked);
                _localBlockConsumed.Add(target);
                _blockBuffConsumed.Add(target);
            }
        }
        if (!isHealthCost) remaining = PvpSettlement.FinalAmount(encounter, remaining);
        var shieldAbsorbed = 0d;
        if (!bypassShield)
        {
            var virtualShield = GetLocalVirtualShield(target);
            if (virtualShield > 0 && remaining > 0)
            {
                shieldAbsorbed = Math.Min(virtualShield, remaining);
                _localVirtualShield[target] = Math.Max(0, virtualShield - shieldAbsorbed);
                remaining -= shieldAbsorbed;
            }
        }
        var limitedHp = remaining > 0 ? CombatDamageSettlement.Limit(attacker, virtualHp, remaining) : 0;
        var nextVirtualHp = Math.Max(0, virtualHp - limitedHp);
        var actual = virtualHp - nextVirtualHp;
        _localVirtualHp[target] = nextVirtualHp;
        var totalDealt = shieldAbsorbed + limitedHp;
        var handle = (encounter.ActionRecorder as DuelActionRecorder)?.CaptureActiveAction();
        _damages.Add(new PendingDamageEntry(attacker, target, totalDealt, accumulateXuyi, bypassShield,
            rageFollowup, countQingtian, accumulateXueji, isHealthCost, elemental, basicHit, arena, handle));
        var localDowned = virtualHp > 1e-12 && nextVirtualHp <= 1e-12;
        if (localDowned) _downedRecorded.Add(target);
        return (totalDealt, actual, localDowned);
    }

    /// <summary>登记一次同刻治疗/吸血（波末扣伤之后，仅对仍存活目标按缺血上限实际落账）。</summary>
    public void RecordHeal(
        CombatEncounterState encounter,
        CombatantState source,
        CombatantState target,
        DuelRecordEffectKind recordKind,
        double amount,
        string? defId = null,
        int combatEventIndex = -1, object? action = null)
    {
        if (!double.IsFinite(amount) || amount <= 1e-9) return;
        var handle = (encounter.ActionRecorder as DuelActionRecorder)?.CaptureActiveAction();
        _heals.Add(new PendingHealEntry(source, target, recordKind, amount, defId, combatEventIndex, action ?? handle));
    }

    /// <summary>登记灵力净变动（吸蓝、天雷阵耗蓝等）。</summary>
    public void AddManaDelta(CombatantState unit, double delta)
    {
        if (delta == 0) return;
        _manaDeltas[unit] = _manaDeltas.GetValueOrDefault(unit) + delta;
    }

    /// <summary>读取单位在波初快照上的可用灵力（叠加同一单位在本波已消耗的灵力，避免同一单位连触发透支）。</summary>
    public double GetEffectiveMana(CombatantState unit)
        => Math.Clamp(unit.Manapoints + _manaDeltas.GetValueOrDefault(unit), 0, unit.Stats.MaxManapoints);

    /// <summary>登记基础威胁变动。</summary>
    public void AddThreatDelta(CombatantState unit, double delta)
    {
        if (delta == 0) return;
        _threatDeltas[unit] = _threatDeltas.GetValueOrDefault(unit) + delta;
    }

    /// <summary>登记威胁增幅点数变动。</summary>
    public void AddThreatBonusDelta(CombatantState unit, double delta)
    {
        if (delta == 0) return;
        _threatBonusDeltas[unit] = _threatBonusDeltas.GetValueOrDefault(unit) + delta;
    }

    /// <summary>延迟一项 Buff 变更操作至波末统一应用（防止同刻先结算侧的麻痹/移形/燃魂改变同刻后结算侧判定）。</summary>
    internal void QueueBuffWrite(in CombatBuffWrite write) => _buffWrites.Add(write);

    private PreviewBuffEntry GetOrCreatePreviewBuff(CombatantState unit, string buffId)
    {
        var key = new UnitBuffKey(unit, buffId);
        if (_previewBuffStacks.TryGetValue(key, out var cached)) return cached;
        var existing = unit.Buffs.FirstOrDefault(buff => buff.BuffId == buffId);
        var initial = existing is not null ? new PreviewBuffEntry(true, existing.Stacks) : new PreviewBuffEntry(false, 0d);
        _previewBuffStacks[key] = initial;
        return initial;
    }

    /// <summary>同步同刻波次内的 Buff 移除预览态：仅清零波初基数，不抹掉同波已记的新增叠层，与波末两阶段提交严格一致。</summary>
    public void PreviewRemoveBuff(CombatantState unit, string buffId)
    {
        var entry = GetOrCreatePreviewBuff(unit, buffId);
        entry.BasePresent = false;
        entry.BaseStacks = 0d;
    }

    /// <summary>同步同刻波次内针对波初基数的单层消耗（如「移形」与引导跳数扣层）预览态。</summary>
    public void PreviewConsumeOneBuffStack(CombatantState unit, string buffId)
    {
        var entry = GetOrCreatePreviewBuff(unit, buffId);
        if (!entry.BasePresent) return;
        if (entry.BaseStacks <= 1 + 1e-12)
        {
            entry.BasePresent = false;
            entry.BaseStacks = 0d;
        }
        else
        {
            entry.BaseStacks -= 1d;
        }
    }

    /// <summary>按「波初基数经移除/消耗后 + 本波新增叠层序列」两阶段语义折算本次授予后的预览层数，供战报记录。</summary>
    public double PreviewGrantBuffStacks(
        CombatantState target,
        string buffId,
        double initialStacks,
        double stackCap,
        bool keepMax)
    {
        var entry = GetOrCreatePreviewBuff(target, buffId);
        (entry.Grants ??= []).Add((initialStacks, stackCap, keepMax));
        var present = entry.BasePresent;
        var stacks = entry.BaseStacks;
        for (var i = 0; i < entry.Grants.Count; i++)
        {
            var grant = entry.Grants[i];
            stacks = !present ? grant.Initial : grant.KeepMax
                ? Math.Max(stacks, grant.Initial) : Math.Min(grant.Cap, stacks + grant.Initial);
            present = true;
        }
        return stacks;
    }

    /// <summary>累加同刻波次内目标的燃烧预览层数，返回叠加后的累计总层数供战报记录与技能 Buff 口径保持一致。</summary>
    public double AddPreviewRanhunStacks(CombatantState target, double addedStacks)
        => PreviewGrantBuffStacks(target, CombatTraitRules.RanhunBuffId, addedStacks, double.PositiveInfinity, keepMax: false);

    /// <summary>同一单位在同刻波次内至多消费一次「蓄意」爆发，防止多段连击重复触发。</summary>
    public bool TryConsumeXuyi(CombatantState attacker) => _xuyiConsumed.Add(attacker);

    /// <summary>登记本波次直接治疗为施法者产生的「生机绽放」新增层数，波末统一落给仍存活者。</summary>
    public void AddShengjiZhanfangGain(CombatantState caster, double stacks)
    {
        if (!double.IsFinite(stacks) || stacks <= 0) return;
        _shengjizhanfangGains[caster] = _shengjizhanfangGains.GetValueOrDefault(caster) + stacks;
    }

    /// <summary>登记同刻波次内非伤害路径产生的实际掉血层数（如技能自损气血），波末一并计入血祭阵。</summary>
    public void AddXuejiGain(double stacks)
    {
        if (!double.IsFinite(stacks) || stacks <= 0) return;
        _xuejiExternalGain += stacks;
    }

    /// <summary>波末原子提交：先落全部伤害 → 再对存活者落治疗/吸血 → 落灵力/威胁/Buff → 刷新派生层数与事件尾帧。</summary>
    public void Commit(CombatEncounterState encounter, ref List<CombatEvent>? events)
    {
        var recorder = encounter.ActionRecorder as DuelActionRecorder;
        var xuyiGains = new Dictionary<CombatantState, double>(ReferenceEqualityComparer.Instance);
        var jianjueHits = new Dictionary<CombatantState, int>(ReferenceEqualityComparer.Instance);
        Dictionary<CombatantState, int>? qingtianHits = null;
        var wasAliveBefore = new Dictionary<CombatantState, bool>(ReferenceEqualityComparer.Instance);
        for (var i = 0; i < encounter.SideA.Count; i++) wasAliveBefore[encounter.SideA[i]] = encounter.SideA[i].IsAlive;
        for (var i = 0; i < encounter.SideB.Count; i++) wasAliveBefore[encounter.SideB[i]] = encounter.SideB[i].IsAlive;

        // 1. 统一应用本波主动消耗护盾与全部同刻伤害（护盾先吸收，溢出遵守欲速则不达留一与蓄意积累）。
        foreach (var consumedUnit in _shieldConsumed)
            consumedUnit.Shield = 0;
        foreach (var blockedUnit in _blockBuffConsumed)
            blockedUnit.RemoveBuffsWhere(static b => b.EffectValue(BuffEffectChannel.NextHitDamageBlockRatio) > 0);

        var xuejiDamageGain = 0d;
        for (var i = 0; i < _damages.Count; i++)
        {
            var entry = _damages[i];
            if (!entry.Target.IsAlive) continue;
            var remaining = Math.Max(0, entry.Damage);
            var absorbed = 0d;
            if (!entry.BypassShield && entry.Target.Shield > 0 && remaining > 0)
            {
                absorbed = Math.Min(entry.Target.Shield, remaining);
                entry.Target.Shield = Math.Max(0, entry.Target.Shield - absorbed);
                remaining -= absorbed;
            }
            var applied = remaining > 0 ? CombatDamageSettlement.Limit(entry.Attacker, entry.Target.Hitpoints, remaining) : 0;
            var before = entry.Target.Hitpoints;
            entry.Target.Hitpoints = Math.Max(0, before - applied);
            var actual = before - entry.Target.Hitpoints;
            if (entry.BasicHit && actual > 0) CombatEquipmentReactions.LightMingmie(entry.Attacker);
            ArenaBattle.Record(encounter, entry.Attacker, entry.Target, actual, absorbed, entry.Arena);
            if (!entry.IsHealthCost)
                FabaoCombat.OnDamage(encounter, entry.Attacker, entry.Target, actual, entry.Elemental && !entry.RageFollowup, this, entry.RecorderActionHandle);
            if (entry.AccumulateXueji && actual > 0)
                xuejiDamageGain += CombatBuffState.NormalizeStacks(actual);
            if (!entry.Target.IsAlive) entry.Target.Shield = 0;
            if (!entry.RageFollowup && !ReferenceEquals(entry.Attacker, entry.Target) && absorbed + applied > 0
                && (entry.Target.Stats.EquipmentPassives & EquipmentPassives.Jianjue) != 0)
            {
                jianjueHits[entry.Target] = jianjueHits.GetValueOrDefault(entry.Target) + 1;
            }
            if (entry.CountQingtian && CombatQingtianRules.CountsHit(entry.Attacker, entry.Target, absorbed + actual))
            {
                qingtianHits ??= new(ReferenceEqualityComparer.Instance);
                qingtianHits[entry.Target] = qingtianHits.GetValueOrDefault(entry.Target) + 1;
            }
            if (entry.AccumulateXuyi && actual > 0
                && CombatTraitRules.ContainsTrait(entry.Target.Stats.Traits, CombatTraitRules.XuyiTraitId))
            {
                var gain = CombatBuffState.NormalizeStacks(actual * CombatTraitRules.LevelScale(entry.Target, CombatTraitRules.XuyiTraitId));
                if (gain > 0)
                    xuyiGains[entry.Target] = xuyiGains.GetValueOrDefault(entry.Target) + gain;
            }
            if (before > 1e-12 && !entry.Target.IsAlive && _downedRecorded.Add(entry.Target))
                recorder?.AppendDeferredDowned(entry.RecorderActionHandle, entry.Attacker, entry.Target);
        }

        // 2. 仍存活单位结算护盾获取与同刻治疗/吸血（倒地单位不再被同刻吸血拉起，双方完全对称）。
        foreach (var (unit, shieldGain) in _shieldGains)
        {
            if (unit.IsAlive && shieldGain > 0)
                unit.Shield += shieldGain;
        }

        HashSet<int>? claimedHealEventIndices = null;
        HashSet<int>? droppedGhostEventIndices = null;
        if (events is not null)
        {
            for (var i = 0; i < _heals.Count; i++)
            {
                var explicitIdx = _heals[i].CombatEventIndex;
                if (explicitIdx >= 0 && explicitIdx < events.Count)
                    (claimedHealEventIndices ??= []).Add(explicitIdx);
            }
        }

        for (var i = 0; i < _heals.Count; i++)
        {
            var heal = _heals[i];
            var actualHealed = 0d;
            if (heal.Target.IsAlive)
            {
                actualHealed = Math.Min(heal.Target.Stats.MaxHitpoints - heal.Target.Hitpoints, Math.Max(0, heal.Amount));
                if (actualHealed > 1e-9)
                {
                    heal.Target.Hitpoints = Math.Min(heal.Target.Stats.MaxHitpoints, heal.Target.Hitpoints + actualHealed);
                    // 治疗来源收口推导：优先直用效果来源定义 ID（技能/阵盘/药品），
                    // 无定义 ID 的通用气血汲取归 $drain 固定键，其余缺省不记来源明细。
                    var healingSource = !string.IsNullOrEmpty(heal.DefId) ? heal.DefId
                        : heal.RecordKind == DuelRecordEffectKind.HpDrain ? CombatStatSources.HpDrain : null;
                    encounter.StatsBook?.RecordHealing(heal.Source, autoRegen: false, actualHealed, healingSource);
                    recorder?.AppendDeferredHeal(heal.RecorderActionHandle, heal.Source, heal.Target,
                        heal.RecordKind, actualHealed, heal.DefId);
                }
            }
            if (heal.DefId == FabaoCombat.Banner)
            {
                if (actualHealed > 0)
                    (events ??= []).Add(new CombatEvent(encounter.ElapsedSeconds, heal.Source.Id, heal.Target.Id, 0, true,
                        CombatDamageKind.True, heal.Target.Hitpoints) { Healing = actualHealed, AbilityId = heal.DefId });
                continue;
            }
            if (events is null) continue;
            var matchedEventIndex = -1;
            if (heal.CombatEventIndex >= 0 && heal.CombatEventIndex < events.Count)
            {
                matchedEventIndex = heal.CombatEventIndex;
            }
            else
            {
                for (var eIdx = _eventsStartIndex; eIdx < events.Count; eIdx++)
                {
                    if (claimedHealEventIndices is not null && claimedHealEventIndices.Contains(eIdx))
                        continue;
                    var ev = events[eIdx];
                    if (ev.AttackerId == heal.Source.Id
                        && (ev.TargetId == heal.Target.Id || (heal.DefId is not null && ev.AbilityId == heal.DefId))
                        && Math.Abs(ev.Healing - heal.Amount) <= 1e-9)
                    {
                        matchedEventIndex = eIdx;
                        (claimedHealEventIndices ??= []).Add(eIdx);
                        break;
                    }
                }
            }
            if (matchedEventIndex >= 0)
            {
                var matchedEv = events[matchedEventIndex];
                if (heal.RecordKind == DuelRecordEffectKind.HpDrain
                    && actualHealed <= 1e-9
                    && matchedEv.AttackerId == matchedEv.TargetId
                    && matchedEv.Damage <= 0)
                {
                    (droppedGhostEventIndices ??= []).Add(matchedEventIndex);
                }
                else
                {
                    events[matchedEventIndex] = matchedEv with
                    {
                        Healing = actualHealed,
                        TargetHitpointsAfter = matchedEv.TargetId == heal.Target.Id
                            ? heal.Target.Hitpoints
                            : matchedEv.TargetHitpointsAfter
                    };
                }
            }
        }

        if (events is not null && droppedGhostEventIndices is { Count: > 0 })
        {
            var writeIdx = _eventsStartIndex;
            for (var readIdx = _eventsStartIndex; readIdx < events.Count; readIdx++)
            {
                if (droppedGhostEventIndices.Contains(readIdx)) continue;
                if (writeIdx != readIdx) events[writeIdx] = events[readIdx];
                writeIdx++;
            }
            if (writeIdx < events.Count)
                events.RemoveRange(writeIdx, events.Count - writeIdx);
        }

        // 3. 统一应用灵力、威胁、延迟 Buff 与派生层数。
        foreach (var (unit, delta) in _manaDeltas)
        {
            var total = unit.Manapoints + delta;
            unit.Manapoints = Math.Clamp(total, 0, unit.Stats.MaxManapoints);
            if (encounter.ArenaEffectiveDamage is null || total <= unit.Manapoints) continue;
            // 同波所有正向灵力变动来自汲取。按逆序扣掉回执中的溢出，先触发的段优先计入回复。
            var overflow = total - unit.Manapoints;
            for (var i = _damages.Count - 1; i >= 0 && overflow > 0; i--)
            {
                var hit = _damages[i];
                if (hit.Attacker != unit || hit.Arena is not { ManaRestored: > 0 } detail) continue;
                var excess = Math.Min(overflow, detail.ManaRestored);
                detail.ManaRestored -= excess;
                overflow -= excess;
            }
        }
        if (_guichao is not null)
            foreach (var (unit, paid) in _guichao)
                CombatEquipmentReactions.CompleteGuichao(unit, paid, encounter.ElapsedSeconds);
        foreach (var (unit, delta) in _threatDeltas)
            unit.Threat = Math.Max(0, unit.Threat + delta);
        foreach (var (unit, delta) in _threatBonusDeltas)
            unit.ThreatBonusPoints += delta;
        // 第一遍：先执行针对波初快照的既有 Buff 清除与层数消耗（吞噬、蓄意/剑意消耗、移形与引导扣层），
        // 防止后结算的吞噬/清除误删同波次新挂上的燃烧或增益，严格消除同刻遍历顺序依赖。
        for (var i = 0; i < _buffWrites.Count; i++)
        {
            var write = _buffWrites[i];
            if (write.Kind is CombatBuffWriteKind.Remove or CombatBuffWriteKind.ConsumeStack)
                CombatBuffTags.Commit(encounter, in write);
        }
        // 擎天受击叠层经 GrantAbility 排入 _buffWrites 第二遍提交并同步写入回放账本：
        // 置于第一遍清除/消耗之后、第二遍授予之前，既避免被同波清除误抹，又保留最新层数阈值与战报登记。
        if (qingtianHits is not null)
        {
            foreach (var (unit, hits) in qingtianHits)
            {
                if (unit.IsAlive && hits > 0)
                    CombatQingtianRules.AddGuard(encounter, unit, hits);
            }
        }
        // 第二遍：再执行本波新产生的增益/燃烧/移形/天枢/擎天叠层（仅落给结算后仍存活的目标）。
        for (var i = 0; i < _buffWrites.Count; i++)
        {
            var write = _buffWrites[i];
            if (write.Kind is CombatBuffWriteKind.Remove or CombatBuffWriteKind.ConsumeStack)
                continue;
            if (!write.Target.IsAlive && write.Kind is CombatBuffWriteKind.AbilityGrant or CombatBuffWriteKind.Burn or CombatBuffWriteKind.Yixing or CombatBuffWriteKind.Xuanshu)
                continue;
            var actualStacks = CombatBuffTags.Commit(encounter, in write);
            if (recorder is not null && actualStacks > 0)
            {
                switch (write.Kind)
                {
                    case CombatBuffWriteKind.AbilityGrant:
                    {
                        var buffId = write.RecordedBuffId ?? write.Buff!.BuffId;
                        var isQingtian = buffId is CombatTraitRules.QingtianBuffId or CombatTraitRules.QingtianRageBuffId;
                        recorder.AppendDeferredBuff(
                            isQingtian ? null : write.RecorderActionHandle,
                            write.Source!, write.Target, buffId, actualStacks,
                            DuelRecordActionKind.Trait,
                            write.At > 0 ? write.At : encounter.ElapsedSeconds,
                            isQingtian ? CombatTraitRules.QingtianZhinuTraitId : null);
                        break;
                    }
                    case CombatBuffWriteKind.Burn:
                        var appliedId = write.Target.BuffTotal(BuffEffectChannel.FireDamageReductionPoints) > 0
                            ? "buff.ganlu" : CombatTraitRules.RanhunBuffId;
                        recorder.AppendDeferredBuff(write.RecorderActionHandle, write.Source!, write.Target,
                            appliedId, write.Target.BuffStacks(appliedId),
                            DuelRecordActionKind.Trait, write.At, CombatTraitRules.RanhunTraitId);
                        break;
                    case CombatBuffWriteKind.Yixing:
                        recorder.AppendDeferredBuff(write.RecorderActionHandle, write.Target, write.Target,
                            CombatTraitRules.YixingBuffId, actualStacks,
                            DuelRecordActionKind.Trait, write.At, CombatTraitRules.ShanshenbuTraitId);
                        break;
                }
            }
        }
        // 本波受击直接走 TriggerSink 落账的蓄意、坚决与直接治疗产生的生机绽放叠层置于 _buffWrites 两遍结算之后，
        // 避免同波自身施放蓄意/生机绽放爆发（Remove）或吞噬把本波新积累的层数误清。
        foreach (var (unit, gain) in xuyiGains)
        {
            if (!unit.IsAlive || gain <= 0) continue;
            CombatTraitReactions.AddXuyiStacks(encounter, unit, gain);
        }
        foreach (var (unit, gain) in _shengjizhanfangGains)
        {
            if (!unit.IsAlive || gain <= 0) continue;
            CombatTraitReactions.ApplyShengjiZhanfangStacks(encounter, unit, gain);
        }
        foreach (var (unit, hits) in jianjueHits)
        {
            if (unit.IsAlive && hits > 0)
                CombatEquipmentReactions.AddJianjueStacks(encounter, unit, hits);
        }

        var aliveChanged = false;
        for (var i = 0; i < encounter.SideA.Count; i++)
        {
            var u = encounter.SideA[i];
            u.SyncDerivedStacks();
            if (wasAliveBefore.TryGetValue(u, out var beforeAlive) && beforeAlive != u.IsAlive)
            {
                if (!u.IsAlive)
                {
                    CombatQingtianRules.ClearStacks(encounter, u);
                    CombatTraitReactions.ClearShengjiZhanfangStacks(encounter, u);
                }
                aliveChanged = true;
            }
        }
        for (var i = 0; i < encounter.SideB.Count; i++)
        {
            var u = encounter.SideB[i];
            u.SyncDerivedStacks();
            if (wasAliveBefore.TryGetValue(u, out var beforeAlive) && beforeAlive != u.IsAlive)
            {
                if (!u.IsAlive)
                {
                    CombatQingtianRules.ClearStacks(encounter, u);
                    CombatTraitReactions.ClearShengjiZhanfangStacks(encounter, u);
                }
                aliveChanged = true;
            }
        }
        if (aliveChanged) encounter.NotifyAliveCountsChanged();

        var totalXuejiGain = xuejiDamageGain + _xuejiExternalGain;
        if (totalXuejiGain > 0)
            CombatFormationReactions.CommitWaveXueji(encounter, totalXuejiGain, encounter.ElapsedSeconds, ref events);

        // 4. 回填本波次事件的气血与灵力终态快照，保证回放资源条精确收敛至落账真值。
        if (events is not null)
        {
            for (var i = _eventsStartIndex; i < events.Count; i++)
            {
                var ev = events[i];
                var attacker = encounter.FindUnit(ev.AttackerId);
                var target = encounter.FindUnit(ev.TargetId);
                events[i] = ev with
                {
                    TargetHitpointsAfter = target?.Hitpoints ?? ev.TargetHitpointsAfter,
                    AttackerManapointsAfter = ev.AttackerManapointsAfter.HasValue
                        ? (attacker?.Manapoints ?? ev.AttackerManapointsAfter)
                        : null,
                    TargetManapointsAfter = ev.TargetManapointsAfter.HasValue
                        ? (target?.Manapoints ?? ev.TargetManapointsAfter)
                        : null,
                    AttackerShieldAfter = ev.AttackerShieldAfter.HasValue
                        ? (attacker?.Shield ?? ev.AttackerShieldAfter)
                        : null,
                    TargetShieldAfter = ev.TargetShieldAfter.HasValue
                        ? (target?.Shield ?? ev.TargetShieldAfter)
                        : null
                };
            }
        }
        if (_stuns is not null)
            foreach (var (target, seconds) in _stuns)
                FabaoCombat.Stun(encounter, target, seconds);
        if (Summons is not null)
            foreach (var (owner, id, stats, mirrorMana) in Summons)
                Combat.FabaoSummons.Enter(encounter, owner, id, stats, mirrorMana);
    }
}

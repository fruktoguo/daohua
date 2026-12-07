namespace Domain.Combat;

/// <summary>
/// 当前战斗的条件特质监听表：只绑定已激活特质，事件派发不重新检查单位资格。
/// 绑定引用仅在当前遭遇内存活，入战及恢复时由定格特质重建，不进入快照。
/// </summary>
internal sealed class CombatTraitListeners(CombatEncounterState encounter)
{
    private static readonly CombatAliveCountTraitChecker[] Checkers = [new OutnumberedChecker(), new DuelKingChecker()];
    private static readonly Dictionary<string, CombatAliveCountTraitChecker> ByTraitId
        = Checkers.ToDictionary(checker => checker.TraitId, StringComparer.Ordinal);
    private static readonly Dictionary<string, CombatAliveCountTraitChecker> ByBuffId
        = Checkers.ToDictionary(checker => checker.BuffId, StringComparer.Ordinal);

    private List<Listener>? _aliveCountListeners;
    private List<(CombatantState Unit, CombatAliveCountTraitChecker[] Checkers)>? _unboundBuffOwners;

    /// <summary>没有定格监听者时，战中不派发人数变化事件且不统计两侧存活数。</summary>
    internal bool HasAliveCountListeners => _aliveCountListeners is { Count: > 0 };

    /// <summary>入场与恢复还需要清除携带载荷里无资格的条件 Buff，即使没有定格监听者。</summary>
    internal bool HasReconciliation => HasAliveCountListeners || _unboundBuffOwners is not null;

    /// <summary>当前实际挂接的存活人数检查器数量；未装备者不占监听槽位。</summary>
    internal int AliveCountListenerCount => _aliveCountListeners?.Sum(listener => listener.Checkers.Length) ?? 0;

    /// <summary>从最终入场或快照载荷重建定格绑定。可见 Buff 改动由人数消费者执行。</summary>
    internal void RebuildBindings()
    {
        _aliveCountListeners?.Clear();
        _unboundBuffOwners = null;
        for (var i = 0; i < encounter.PlayerAllies.Count; i++) BindInitial(encounter.PlayerAllies[i], i);
        for (var i = 0; i < encounter.Enemies.Count; i++) BindInitial(encounter.Enemies[i], encounter.PlayerAllies.Count + i);
    }

    /// <summary>先清理本次对账发现的无资格 Buff，再统计一次人数并刷新已挂检查器。</summary>
    internal void AliveCountsChanged()
    {
        RemoveUnboundBuffs();
        if (_aliveCountListeners is not { Count: > 0 }) return;
        var (allies, enemies) = CountAlive();
        foreach (var listener in _aliveCountListeners) Refresh(listener, allies, enemies);
    }

    /// <summary>当前遭遇内已绑定的存活人数监听项只读视图；无监听者时为 null。</summary>
    internal IReadOnlyList<Listener>? Bindings => _aliveCountListeners;

    /// <summary>移除入场或恢复阶段检出的无资格条件特质 Buff，并在清理后释放待清理清单。</summary>
    internal void RemoveUnboundBuffs()
    {
        if (_unboundBuffOwners is { } owners)
        {
            foreach (var (unit, checkers) in owners)
                unit.RemoveBuffsWhere(buff => IsUnbound(buff, checkers));
            _unboundBuffOwners = null;
        }
    }

    private void BindInitial(CombatantState unit, int order)
    {
        var checkers = Resolve(unit.TraitState.Ids);
        // 无资格条目只登记实际携带者；正常战中变化不扫描 Buff 或重建绑定。
        for (var i = 0; i < unit.Buffs.Count; i++)
        {
            if (!IsUnbound(unit.Buffs[i], checkers)) continue;
            (_unboundBuffOwners ??= []).Add((unit, checkers));
            break;
        }
        if (checkers.Length > 0) (_aliveCountListeners ??= []).Add(new Listener(unit, order, checkers));
    }

    private static bool IsUnbound(CombatBuffState buff, CombatAliveCountTraitChecker[] checkers)
        => ByBuffId.TryGetValue(buff.BuffId, out var checker) && !checkers.Contains(checker);

    private static CombatAliveCountTraitChecker[] Resolve(IReadOnlyList<string>? traits)
    {
        if (traits is not { Count: > 0 }) return [];
        List<CombatAliveCountTraitChecker>? active = null;
        for (var i = 0; i < traits.Count; i++)
        {
            if (!ByTraitId.TryGetValue(traits[i], out var checker)) continue;
            active ??= [];
            if (!active.Contains(checker)) active.Add(checker);
        }
        if (active is null) return [];
        // 使用规则顺序而非装配 ID 顺序，保持 Buff 列表与浮点累加顺序确定。
        active.Sort(static (left, right) => left.Order.CompareTo(right.Order));
        return active.ToArray();
    }

    /// <summary>统计当前遭遇双方仍存活的参战单位数。</summary>
    internal (double Allies, double Enemies) CountAlive()
        => (encounter.PlayerAllies.Count(static unit => unit.IsAlive), encounter.Enemies.Count(static unit => unit.IsAlive));

    private void Refresh(Listener listener, double allies, double enemies)
    {
        var isSideA = listener.Unit.Side == CombatSide.SideA;
        foreach (var checker in listener.Checkers)
            checker.Refresh(encounter, listener.Unit, isSideA ? allies : enemies, isSideA ? enemies : allies);
    }

    /// <summary>单个单位的存活人数条件特质监听绑定项。</summary>
    /// <param name="Unit">被监听并接收条件 Buff 的战斗单位。</param>
    /// <param name="Order">入场顺序号，保证刷新顺序确定。</param>
    /// <param name="Checkers">该单位已激活的存活人数检查器列表（已按规则顺序排序）。</param>
    internal readonly record struct Listener(CombatantState Unit, int Order, CombatAliveCountTraitChecker[] Checkers);

    private sealed class OutnumberedChecker() : CombatAliveCountTraitChecker(
        CombatTraitRules.OutnumberedTraitId, "buff.woyaodashige", "我要打十个", 10, 100)
    {
        protected override double ResolveStacks(double own, double opponents) => Math.Max(0, opponents - 1);
        protected override BuffEffect[] Effects(double value)
            => [new(BuffEffectChannel.DamageBonusPoints, value), new(BuffEffectChannel.DamageAbsorptionPoints, value)];
    }

    private sealed class DuelKingChecker() : CombatAliveCountTraitChecker(
        CombatTraitRules.DuelKingTraitId, "buff.dantiaowang", "单挑王", 20, 200)
    {
        protected override double ResolveStacks(double own, double opponents) => own == 1 && opponents == 1 ? 1 : 0;
        protected override BuffEffect[] Effects(double value)
            => [new(BuffEffectChannel.DamageBonusPoints, value), new(BuffEffectChannel.DamageAbsorptionPoints, value),
                new(BuffEffectChannel.CriticalDamagePoints, value), new(BuffEffectChannel.ActionSpeedPoints, value)];
    }
}

/// <summary>无状态的存活人数检查器；装配资格由监听表保证，规则只判断当前人数与单位存活状态。</summary>
internal abstract class CombatAliveCountTraitChecker(string traitId, string buffId, string name, double points, int order)
{
    /// <summary>对应的特质标识。</summary>
    internal string TraitId { get; } = traitId;
    /// <summary>条件满足时挂载到单位身上的 Buff 标识。</summary>
    internal string BuffId { get; } = buffId;
    /// <summary>规则排序权重，确保多特质同单位时 Buff 列表与浮点累加顺序确定。</summary>
    internal int Order { get; } = order;

    /// <summary>按当前敌我存活人数刷新单位的条件特质 Buff；层数归零或单位阵亡时移除，无变化时跳过避免重复记录。</summary>
    internal void Refresh(CombatEncounterState encounter, CombatantState unit, double own, double opponents)
    {
        var stacks = unit.IsAlive ? ResolveStacks(own, opponents) : 0;
        var existing = unit.Buffs.FirstOrDefault(buff => buff.BuffId == BuffId);
        if (stacks == 0)
        {
            if (existing is not null) Remove(unit);
            return;
        }
        var value = points * CombatTraitRules.LevelScale(unit, TraitId);
        if (existing?.Stacks == stacks && existing.EffectValue(BuffEffectChannel.DamageBonusPoints) == value) return;
        unit.SetBuff(new CombatBuffState(BuffId, CombatTraitRules.BattleLifetimeSeconds, stacks, name,
            ResetOnWave: true, Effects: Effects(value)));
        encounter.ActionRecorder?.RecordBuff(unit, unit, BuffId, stacks,
            DuelRecordActionKind.Trait, encounter.ElapsedSeconds, TraitId);
    }

    /// <summary>从目标单位移除本检查器管理的条件特质 Buff。</summary>
    internal void Remove(CombatantState unit) => unit.RemoveBuffsWhere(buff => buff.BuffId == BuffId);
    /// <summary>根据己方与敌方当前存活人数计算 Buff 目标层数（返回 0 表示不触发）。</summary>
    protected abstract double ResolveStacks(double own, double opponents);
    /// <summary>按特质等级折算后的单层效果点数构造 Buff 效果载荷。</summary>
    protected abstract BuffEffect[] Effects(double value);
}

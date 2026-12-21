namespace Domain.Combat;

/// <summary>
/// 战斗统计来源键固定值：无定义 ID 的内建机制以 `$` 前缀保留（永不与配表定义 ID 冲突）；
/// 其余来源一律直用配表定义 ID（`ability.*` 技能、`item.*` 符箓药品阵盘、`equipment.*` 装备被动、
/// `trait.*` 特质、`buff.*` 持续效果），前端按 `.` 前缀路由到对应配表解析展示名与图标。
/// </summary>
public static class CombatStatSources
{
    /// <summary>普通攻击（无技能 ID 的打击）。</summary>
    public const string BasicAttack = "$basic";
    /// <summary>伤害反弹（受击方按点数效果弹回的衍生伤害）。</summary>
    public const string Reflect = "$reflect";
    /// <summary>气血汲取治疗（无定义 ID 的通用吸血触发器效果）。</summary>
    public const string HpDrain = "$drain";
}

/// <summary>单个伤害来源的累计输出：按物理·术法·真实三段分列。</summary>
public sealed class CombatDamageSourceTally
{
    /// <summary>该来源造成物理伤害。</summary>
    public double Physical { get; internal set; }
    /// <summary>该来源造成术法伤害。</summary>
    public double Spell { get; internal set; }
    /// <summary>该来源造成真实伤害。</summary>
    public double TrueDamage { get; internal set; }
}

/// <summary>单个伤害来源累计的可持久化文档形态。</summary>
public sealed record CombatDamageSourceDocument(string SourceKey, double Physical, double Spell, double TrueDamage);

/// <summary>单个治疗来源累计的可持久化文档形态。</summary>
public sealed record CombatHealingSourceDocument(string SourceKey, double Amount);

/// <summary>战斗统计单位类别：本机玩家 / 参与会话盟友 / 怪物类型桶。</summary>
public enum CombatStatUnitKind : byte
{
    /// <summary>本机玩家。</summary>
    Self = 0,
    /// <summary>组队共战盟友（共享剧本成员）；斗法对方玩家队伍不入账。</summary>
    Ally = 1,
    /// <summary>怪物类型桶：同定义 ID 的全部怪物合并累计为一个单位。</summary>
    Monster = 2
}

/// <summary>
/// 行动内单个统计单位的战斗累计行：伤害输出/实收/减免按物理·术法分列，
/// 治疗分自动回复与其他治疗。减免 = 命中时原始威力（减免链前）− 实际落账伤害；未命中不产生任何落账。
/// </summary>
public sealed class CombatUnitStatEntry
{
    internal CombatUnitStatEntry(string unitKey, CombatStatUnitKind kind)
    {
        UnitKey = unitKey;
        Kind = kind;
        DisplayName = "";
    }

    /// <summary>单位键：player / ally:{成员下标} / monster:{怪物定义 ID}。</summary>
    public string UnitKey { get; }
    /// <summary>单位类别。</summary>
    public CombatStatUnitKind Kind { get; }
    /// <summary>展示名（道号/成员名/怪物名）。</summary>
    public string DisplayName { get; internal set; }
    /// <summary>造成物理伤害。</summary>
    public double DamageDealtPhysical { get; internal set; }
    /// <summary>造成术法伤害。</summary>
    public double DamageDealtSpell { get; internal set; }
    /// <summary>造成真实伤害。</summary>
    public double DamageDealtTrue { get; internal set; }
    /// <summary>实收真实伤害。</summary>
    public double DamageTakenTrue { get; internal set; }
    /// <summary>实收物理伤害。</summary>
    public double DamageTakenPhysical { get; internal set; }
    /// <summary>实收术法伤害。</summary>
    public double DamageTakenSpell { get; internal set; }
    /// <summary>减免物理伤害（原始威力 − 实收）。</summary>
    public double DamageMitigatedPhysical { get; internal set; }
    /// <summary>减免术法伤害。</summary>
    public double DamageMitigatedSpell { get; internal set; }
    /// <summary>自动回复量（战内 5 秒 tick 与行动期间战外自然回复）。</summary>
    public double HealingRegen { get; internal set; }
    /// <summary>其他治疗输出量（技能治疗、气血汲取、药品瞬回；按施放方归属）。</summary>
    public double HealingOther { get; internal set; }

    private readonly Dictionary<string, CombatDamageSourceTally> _damageSources = new(StringComparer.Ordinal);
    private readonly Dictionary<string, double> _healingSources = new(StringComparer.Ordinal);

    /// <summary>输出侧伤害来源明细：键为来源定义 ID 或 `$` 固定键，值为物理/术法/真实三段累计。</summary>
    public IReadOnlyDictionary<string, CombatDamageSourceTally> DamageSources => _damageSources;
    /// <summary>治疗来源明细（仅非自动回复治疗；键为来源定义 ID 或 `$` 固定键）。</summary>
    public IReadOnlyDictionary<string, double> HealingSources => _healingSources;

    /// <summary>按伤害类别累计一次来源输出；伤害 ≤0 不落账。</summary>
    internal void AddDamageSource(string sourceKey, CombatDamageKind kind, double damage)
    {
        if (damage <= 0 || sourceKey.Length == 0) return;
        if (!_damageSources.TryGetValue(sourceKey, out var tally))
        {
            tally = new CombatDamageSourceTally();
            _damageSources.Add(sourceKey, tally);
        }
        if (kind == CombatDamageKind.True) tally.TrueDamage += damage;
        else if (kind == CombatDamageKind.Spell) tally.Spell += damage;
        else tally.Physical += damage;
    }

    /// <summary>累计一次来源治疗输出；量 ≤0 不落账。</summary>
    internal void AddHealingSource(string sourceKey, double amount)
    {
        if (amount <= 0 || sourceKey.Length == 0) return;
        _healingSources.TryGetValue(sourceKey, out var existing);
        _healingSources[sourceKey] = existing + amount;
    }

    internal void SubtractDamageSource(string sourceKey, double physical, double spell, double trueDamage)
    {
        if (sourceKey.Length == 0 || !_damageSources.TryGetValue(sourceKey, out var tally)) return;
        tally.Physical = SubtractClamped(tally.Physical, physical);
        tally.Spell = SubtractClamped(tally.Spell, spell);
        tally.TrueDamage = SubtractClamped(tally.TrueDamage, trueDamage);
        if (tally.Physical <= 0 && tally.Spell <= 0 && tally.TrueDamage <= 0)
            _damageSources.Remove(sourceKey);
    }

    internal void SubtractHealingSource(string sourceKey, double amount)
    {
        if (sourceKey.Length == 0 || !_healingSources.TryGetValue(sourceKey, out var existing)) return;
        var next = SubtractClamped(existing, amount);
        if (next <= 0) _healingSources.Remove(sourceKey);
        else _healingSources[sourceKey] = next;
    }

    internal bool IsAllZero =>
        DamageDealtPhysical <= 0 && DamageDealtSpell <= 0 && DamageDealtTrue <= 0
        && DamageTakenTrue <= 0 && DamageTakenPhysical <= 0 && DamageTakenSpell <= 0
        && DamageMitigatedPhysical <= 0 && DamageMitigatedSpell <= 0
        && HealingRegen <= 0 && HealingOther <= 0
        && _damageSources.Count == 0 && _healingSources.Count == 0;

    internal static double SubtractClamped(double current, double delta)
    {
        var next = current - delta;
        return next <= 1e-9 ? 0 : next;
    }
}

/// <summary>单个统计单位累计行的可持久化文档形态；随行动账本报表落库并下发。</summary>
public sealed record CombatUnitStatDocument(
    string UnitKey,
    CombatStatUnitKind Kind,
    string DisplayName,
    double DamageDealtPhysical,
    double DamageDealtSpell,
    double DamageTakenPhysical,
    double DamageTakenSpell,
    double DamageMitigatedPhysical,
    double DamageMitigatedSpell,
    double HealingRegen,
    double HealingOther,
    double DamageDealtTrue = 0,
    double DamageTakenTrue = 0,
    /// <summary>输出侧伤害来源明细（additive 可缺省；空或无来源细分的旧行缺省为 null）。</summary>
    IReadOnlyList<CombatDamageSourceDocument>? DamageSources = null,
    /// <summary>治疗来源明细（additive 可缺省，仅非自动回复治疗）。</summary>
    IReadOnlyList<CombatHealingSourceDocument>? HealingSources = null)
{
    /// <summary>单单位来源明细条目上限（防止异常载荷撑大持久化分段）。</summary>
    public const int MaxSourcesPerUnit = 256;

    /// <summary>校验单个统计单位文档及其伤害/治疗来源明细不变量。</summary>
    public static bool IsValid(CombatUnitStatDocument? unit)
    {
        if (unit is null
            || string.IsNullOrWhiteSpace(unit.UnitKey) || unit.UnitKey.Length > 128
            || !Enum.IsDefined(unit.Kind)
            || (unit.DisplayName?.Length ?? 0) > 128
            || !IsNonNegativeFinite(unit.DamageDealtPhysical)
            || !IsNonNegativeFinite(unit.DamageDealtSpell)
            || !IsNonNegativeFinite(unit.DamageTakenPhysical)
            || !IsNonNegativeFinite(unit.DamageTakenSpell)
            || !IsNonNegativeFinite(unit.DamageMitigatedPhysical)
            || !IsNonNegativeFinite(unit.DamageMitigatedSpell)
            || !IsNonNegativeFinite(unit.HealingRegen)
            || !IsNonNegativeFinite(unit.HealingOther)
            || !IsNonNegativeFinite(unit.DamageDealtTrue)
            || !IsNonNegativeFinite(unit.DamageTakenTrue))
            return false;

        if (unit.DamageSources is { } damageSources)
        {
            if (damageSources.Count > MaxSourcesPerUnit) return false;
            for (var i = 0; i < damageSources.Count; i++)
            {
                var source = damageSources[i];
                if (source is null
                    || string.IsNullOrWhiteSpace(source.SourceKey) || source.SourceKey.Length > 128
                    || !IsNonNegativeFinite(source.Physical)
                    || !IsNonNegativeFinite(source.Spell)
                    || !IsNonNegativeFinite(source.TrueDamage))
                    return false;
            }
        }

        if (unit.HealingSources is { } healingSources)
        {
            if (healingSources.Count > MaxSourcesPerUnit) return false;
            for (var i = 0; i < healingSources.Count; i++)
            {
                var source = healingSources[i];
                if (source is null
                    || string.IsNullOrWhiteSpace(source.SourceKey) || source.SourceKey.Length > 128
                    || !IsNonNegativeFinite(source.Amount))
                    return false;
            }
        }

        return true;
    }

    /// <summary>校验统计单位文档列表不变量（null 视为空缺省合法；非空时校验行数上限与逐行合法性）。</summary>
    public static bool IsValidList(IReadOnlyList<CombatUnitStatDocument>? units, int maxCount = 64)
    {
        if (units is null) return true;
        if (units.Count > maxCount) return false;
        for (var i = 0; i < units.Count; i++)
            if (!IsValid(units[i])) return false;
        return true;
    }

    private static bool IsNonNegativeFinite(double value) => double.IsFinite(value) && value >= 0;
}

/// <summary>
/// 行动级战斗单位统计簿：挂在行动实例账本（PlayerBattleReport.CombatStats）上随 duel 分段持久化，
/// 覆盖本次行动全部波次与相位；行动出队归档时清空（统计即弃，不进入归档战报）。
/// </summary>
public sealed class CombatUnitStatsBook
{
    private readonly List<CombatUnitStatEntry> _entries = [];
    private readonly Dictionary<string, CombatUnitStatEntry> _byKey = new(StringComparer.Ordinal);

    /// <summary>按登记顺序排列的全部单位累计行。</summary>
    public IReadOnlyList<CombatUnitStatEntry> Entries => _entries;

    /// <summary>自上次 <see cref="ClearDirty"/> 后是否有写入；推进边界据此决定账本标脏与文档重建。</summary>
    internal bool Dirty { get; private set; }

    /// <summary>消费脏标记：标脏与文档重建完成后调用。</summary>
    internal void ClearDirty() => Dirty = false;

    /// <summary>
    /// 战斗单位键映射：本机成员 player、盟友 ally:{成员下标}、对称斗法 sideA:{i}/sideB:{i}，
    /// 仅怪物单位按定义 ID 折叠为 monster:{defId}（同类型合并计一个单位）；玩家/无定义 ID 单位沿用原 ID。
    /// </summary>
    public static string KeyOf(CombatantState unit)
        => unit.IsMonster && unit.DefinitionId is { } definitionId
            ? $"monster:{definitionId}"
            : unit.Id;

    /// <summary>按单位键取或建累计行；类别缺省由键前缀推导，展示名留空待注册回填。</summary>
    public CombatUnitStatEntry Entry(string unitKey, CombatStatUnitKind? kindOverride = null)
    {
        if (_byKey.TryGetValue(unitKey, out var entry)) return entry;
        entry = new CombatUnitStatEntry(unitKey, kindOverride ?? KindOf(unitKey));
        _byKey.Add(unitKey, entry);
        _entries.Add(entry);
        Dirty = true;
        return entry;
    }

    /// <summary>注册单位展示名；已存在的行仅在尚无名字时回填，不覆盖既有名字。</summary>
    public CombatUnitStatEntry Register(string unitKey, string displayName, CombatStatUnitKind? kindOverride = null)
    {
        var entry = Entry(unitKey, kindOverride);
        if (entry.DisplayName.Length == 0 && displayName.Length > 0)
        {
            entry.DisplayName = displayName;
            Dirty = true;
        }
        return entry;
    }

    /// <summary>按命中结算记账一次攻防：攻方计伤害输出、守方计实收与减免（减免口径 RawDamage−Damage）；
    /// damageSource 为输出侧来源键（技能/装备/符阵/特质/消耗品定义 ID 或 `$` 固定键），
    /// 缺省按 <see cref="CombatStatSources.BasicAttack"/> 普攻归集。</summary>
    public void RecordHit(CombatantState attacker, CombatantState target, CombatDamageKind kind,
        double damage, double mitigated, string? damageSource = null)
        => RecordHit(KeyOf(attacker), KeyOf(target), kind, damage, mitigated, damageSource);

    /// <summary>按单位键记账一次攻防；伤害与减免均 ≤0 时（未命中）不产生落账。</summary>
    public void RecordHit(string attackerKey, string targetKey, CombatDamageKind kind,
        double damage, double mitigated, string? damageSource = null)
    {
        if (damage <= 0 && mitigated <= 0) return;
        var attacker = Entry(attackerKey);
        var target = Entry(targetKey);
        if (kind == CombatDamageKind.True)
        {
            attacker.DamageDealtTrue += damage;
            target.DamageTakenTrue += damage;
        }
        else if (kind == CombatDamageKind.Spell)
        {
            attacker.DamageDealtSpell += damage;
            target.DamageTakenSpell += damage;
            target.DamageMitigatedSpell += mitigated;
        }
        else
        {
            attacker.DamageDealtPhysical += damage;
            target.DamageTakenPhysical += damage;
            target.DamageMitigatedPhysical += mitigated;
        }
        attacker.AddDamageSource(string.IsNullOrEmpty(damageSource) ? CombatStatSources.BasicAttack : damageSource, kind, damage);
        Dirty = true;
    }

    /// <summary>记账一次治疗：autoRegen=true 记自动回复，否则记其他治疗输出；
    /// healingSource 为治疗来源键（技能/药品/阵盘/特质定义 ID 或 `$` 固定键），仅非自动回复时归集。</summary>
    public void RecordHealing(CombatantState unit, bool autoRegen, double amount, string? healingSource = null)
        => RecordHealing(KeyOf(unit), "", autoRegen, amount, healingSource);

    /// <summary>按单位键记账一次治疗；displayName 仅在该行尚无名字时回填。</summary>
    public void RecordHealing(string unitKey, string displayName, bool autoRegen, double amount, string? healingSource = null)
    {
        if (amount <= 0) return;
        var entry = displayName.Length > 0 ? Register(unitKey, displayName) : Entry(unitKey);
        if (autoRegen) entry.HealingRegen += amount;
        else
        {
            entry.HealingOther += amount;
            if (!string.IsNullOrEmpty(healingSource)) entry.AddHealingSource(healingSource, amount);
        }
        Dirty = true;
    }

    /// <summary>斗法本方结算并入：按单位键分流并入本机 player 或盟友 ally:{i} 行（对方队伍数据不入账）。</summary>
    public void MergeSelf(string displayName, CombatUnitStatDocument stats)
        => MergeUnit(displayName, stats);

    /// <summary>按单位键分流并入统计行：player 使用本机道号，其余单位（如多方斗法队友 ally:{i}）独立保留原键与展示名。</summary>
    public void MergeUnit(string selfDisplayName, CombatUnitStatDocument stats)
    {
        var isSelf = string.IsNullOrEmpty(stats.UnitKey) || stats.UnitKey == "player";
        var entry = isSelf
            ? Register("player", selfDisplayName, CombatStatUnitKind.Self)
            : Register(stats.UnitKey, stats.DisplayName, stats.Kind);
        entry.DamageDealtPhysical += stats.DamageDealtPhysical;
        entry.DamageDealtSpell += stats.DamageDealtSpell;
        entry.DamageDealtTrue += stats.DamageDealtTrue;
        entry.DamageTakenTrue += stats.DamageTakenTrue;
        entry.DamageTakenPhysical += stats.DamageTakenPhysical;
        entry.DamageTakenSpell += stats.DamageTakenSpell;
        entry.DamageMitigatedPhysical += stats.DamageMitigatedPhysical;
        entry.DamageMitigatedSpell += stats.DamageMitigatedSpell;
        entry.HealingRegen += stats.HealingRegen;
        entry.HealingOther += stats.HealingOther;
        if (stats.DamageSources is { } damageSources)
            foreach (var source in damageSources)
            {
                if (source.Physical > 0) entry.AddDamageSource(source.SourceKey, CombatDamageKind.Physical, source.Physical);
                if (source.Spell > 0) entry.AddDamageSource(source.SourceKey, CombatDamageKind.Spell, source.Spell);
                if (source.TrueDamage > 0) entry.AddDamageSource(source.SourceKey, CombatDamageKind.True, source.TrueDamage);
            }
        if (stats.HealingSources is { } healingSources)
            foreach (var source in healingSources)
                entry.AddHealingSource(source.SourceKey, source.Amount);
        Dirty = true;
    }

    /// <summary>回滚一次 <see cref="MergeUnit"/> 写入（供撮合中断但经持久化恢复后的兜底冲正）。</summary>
    public void UnmergeUnit(CombatUnitStatDocument stats)
    {
        var key = string.IsNullOrEmpty(stats.UnitKey) ? "player" : stats.UnitKey;
        if (!_byKey.TryGetValue(key, out var entry)) return;
        entry.DamageDealtPhysical = CombatUnitStatEntry.SubtractClamped(entry.DamageDealtPhysical, stats.DamageDealtPhysical);
        entry.DamageDealtSpell = CombatUnitStatEntry.SubtractClamped(entry.DamageDealtSpell, stats.DamageDealtSpell);
        entry.DamageDealtTrue = CombatUnitStatEntry.SubtractClamped(entry.DamageDealtTrue, stats.DamageDealtTrue);
        entry.DamageTakenTrue = CombatUnitStatEntry.SubtractClamped(entry.DamageTakenTrue, stats.DamageTakenTrue);
        entry.DamageTakenPhysical = CombatUnitStatEntry.SubtractClamped(entry.DamageTakenPhysical, stats.DamageTakenPhysical);
        entry.DamageTakenSpell = CombatUnitStatEntry.SubtractClamped(entry.DamageTakenSpell, stats.DamageTakenSpell);
        entry.DamageMitigatedPhysical = CombatUnitStatEntry.SubtractClamped(entry.DamageMitigatedPhysical, stats.DamageMitigatedPhysical);
        entry.DamageMitigatedSpell = CombatUnitStatEntry.SubtractClamped(entry.DamageMitigatedSpell, stats.DamageMitigatedSpell);
        entry.HealingRegen = CombatUnitStatEntry.SubtractClamped(entry.HealingRegen, stats.HealingRegen);
        entry.HealingOther = CombatUnitStatEntry.SubtractClamped(entry.HealingOther, stats.HealingOther);
        if (stats.DamageSources is { } damageSources)
            foreach (var source in damageSources)
                entry.SubtractDamageSource(source.SourceKey, source.Physical, source.Spell, source.TrueDamage);
        if (stats.HealingSources is { } healingSources)
            foreach (var source in healingSources)
                entry.SubtractHealingSource(source.SourceKey, source.Amount);
        if (entry.IsAllZero)
        {
            _byKey.Remove(key);
            _entries.Remove(entry);
        }
        Dirty = true;
    }

    /// <summary>清空全部行（行动归档即弃与账本 rollover 用）。</summary>
    public void Clear()
    {
        if (_entries.Count == 0) return;
        _entries.Clear();
        _byKey.Clear();
        Dirty = true;
    }

    /// <summary>从持久化文档恢复一行（账本恢复路径专用，覆盖式写值）。</summary>
    internal void Import(CombatUnitStatDocument document)
    {
        var entry = Register(document.UnitKey, document.DisplayName, document.Kind);
        entry.DamageDealtPhysical = document.DamageDealtPhysical;
        entry.DamageDealtSpell = document.DamageDealtSpell;
        entry.DamageDealtTrue = document.DamageDealtTrue;
        entry.DamageTakenTrue = document.DamageTakenTrue;
        entry.DamageTakenPhysical = document.DamageTakenPhysical;
        entry.DamageTakenSpell = document.DamageTakenSpell;
        entry.DamageMitigatedPhysical = document.DamageMitigatedPhysical;
        entry.DamageMitigatedSpell = document.DamageMitigatedSpell;
        entry.HealingRegen = document.HealingRegen;
        entry.HealingOther = document.HealingOther;
        if (document.DamageSources is { } damageSources)
            foreach (var source in damageSources)
            {
                if (source.Physical > 0) entry.AddDamageSource(source.SourceKey, CombatDamageKind.Physical, source.Physical);
                if (source.Spell > 0) entry.AddDamageSource(source.SourceKey, CombatDamageKind.Spell, source.Spell);
                if (source.TrueDamage > 0) entry.AddDamageSource(source.SourceKey, CombatDamageKind.True, source.TrueDamage);
            }
        if (document.HealingSources is { } healingSources)
            foreach (var source in healingSources)
                entry.AddHealingSource(source.SourceKey, source.Amount);
    }

    /// <summary>单行累计的共享文档投影：持久化导出、组队会话结算与斗法 viewer 统计三处构造收拢同一实现。</summary>
    public static CombatUnitStatDocument ToDocument(CombatUnitStatEntry unit)
        => new(unit.UnitKey, unit.Kind, unit.DisplayName,
            unit.DamageDealtPhysical, unit.DamageDealtSpell,
            unit.DamageTakenPhysical, unit.DamageTakenSpell,
            unit.DamageMitigatedPhysical, unit.DamageMitigatedSpell,
            unit.HealingRegen, unit.HealingOther, unit.DamageDealtTrue, unit.DamageTakenTrue,
            unit.DamageSources.Count == 0 ? null : unit.DamageSources.OrderBy(pair => pair.Key, StringComparer.Ordinal).Select(pair =>
                new CombatDamageSourceDocument(pair.Key, pair.Value.Physical, pair.Value.Spell, pair.Value.TrueDamage)).ToArray(),
            unit.HealingSources.Count == 0 ? null : unit.HealingSources.OrderBy(pair => pair.Key, StringComparer.Ordinal).Select(pair =>
                new CombatHealingSourceDocument(pair.Key, pair.Value)).ToArray());

    internal static CombatStatUnitKind KindOf(string unitKey)
        => unitKey == "player" ? CombatStatUnitKind.Self
            : unitKey.StartsWith("ally:", StringComparison.Ordinal) || unitKey.StartsWith("summon:0:", StringComparison.Ordinal)
                ? CombatStatUnitKind.Ally
            : CombatStatUnitKind.Monster;
}

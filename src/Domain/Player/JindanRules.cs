using System.Collections.ObjectModel;
using Domain.Combat;
using Domain.Common;
using Domain.GameData;

namespace Domain.Player;

/// <summary>金丹十五道途脉系分类。</summary>
public enum JindanPulseKind : byte
{
    /// <summary>攻伐脉（七杀、太虚、万法、无极、天诛）。</summary>
    Offense = 0,
    /// <summary>疾行脉（流光、千刃）。</summary>
    Swift = 1,
    /// <summary>镇守脉（须弥、不朽、踏虚、长生、青华、天殇）。</summary>
    Defense = 2,
    /// <summary>奇道脉（沧溟、鸿钧）。</summary>
    Mystic = 3
}

/// <summary>单条金丹道途的静态权威定义（总纲 §3.2.5）。</summary>
/// <param name="Id">道途稳定标识符（`jindan.<pinyin>`）。</param>
/// <param name="Name">二字道号中文名（如「天诛」）。</param>
/// <param name="Pulse">所属四脉分类。</param>
/// <param name="PrimaryStatKey">若为独立乘区基础属性丹，对应的属性键名；否则为空。</param>
/// <param name="SecondaryStatKey">双抗丹（须弥）对应的第二独立乘区属性键名；否则为空。</param>
/// <param name="IndependentRatioPerGrade">每品为独立乘区提供的百分比比率增量（如 0.05 表示 +5%）。</param>
/// <param name="PrimaryPointKey">若为特殊点数通道丹，对应的点数键名；否则为空。</param>
/// <param name="SecondaryPointKey">千刃双点数丹对应的第二点数键名；否则为空。</param>
/// <param name="PointPerGrade">每品为特殊点数通道提供的点数增量。</param>
/// <param name="IsTraitCapacityPath">是否为「鸿钧」特质点数道途。</param>
public sealed record JindanPathDefinition(
    string Id,
    string Name,
    JindanPulseKind Pulse,
    string? PrimaryStatKey = null,
    string? SecondaryStatKey = null,
    double IndependentRatioPerGrade = 0,
    string? PrimaryPointKey = null,
    string? SecondaryPointKey = null,
    double PointPerGrade = 0,
    bool IsTraitCapacityPath = false);

/// <summary>
/// 玩家金丹期多道途永久收录与二段式待凝丹状态（总纲 §3.2.5）：
/// 1. 首次正式凝丹前（!HasAnyGrade）：通过 SelectedPathId 锁定当前备劫道途，
///    击破第 1~9 重仅记入 PendingWaves（各道途独立保留、尚未成丹生效），待手动点击「突破」才正式凝入 PathGrades；
/// 2. 首次正式凝丹后（HasAnyGrade）：PathGrades 永久保留所有已证道途的历史最高品阶（1..9），
///    同一时刻仅 ActivePathId 提供属性加成；后续补劫/新开每破一重即时刷新 PathGrades。
/// </summary>
public sealed class PlayerJindanState
{
    private readonly Dictionary<string, int> _pathGrades = new(StringComparer.Ordinal);
    private readonly ReadOnlyDictionary<string, int> _pathGradesView;
    private readonly Dictionary<string, int> _pendingWaves = new(StringComparer.Ordinal);
    private readonly ReadOnlyDictionary<string, int> _pendingWavesView;

    /// <summary>初始化空金丹状态（未结丹）。</summary>
    public PlayerJindanState()
    {
        _pathGradesView = new ReadOnlyDictionary<string, int>(_pathGrades);
        _pendingWavesView = new ReadOnlyDictionary<string, int>(_pendingWaves);
    }

    /// <summary>当前激活生效的金丹道途 ID；未结丹时为 null。</summary>
    public string? ActivePathId { get; private set; }

    /// <summary>全部已证金丹道途的历史最高品阶只读映射（key = 道途 ID，value = 1..9）。</summary>
    public IReadOnlyDictionary<string, int> PathGrades => _pathGradesView;

    /// <summary>首次凝丹前通过「选择道途 / 重新选择道途」选定的备劫道途 ID；未选或已成丹收尾后为 null。</summary>
    public string? SelectedPathId { get; private set; }

    /// <summary>尚未正式凝丹的各道途已渡天劫重数映射（key = 道途 ID，value = 1..9；重选道途时各道途进度独立保留）。</summary>
    public IReadOnlyDictionary<string, int> PendingWaves => _pendingWavesView;

    private bool _hasStarted;
    public bool HasStarted => _hasStarted || FailureStacks > 0 || HasAnyGrade || _pendingWaves.Count > 0;
    public double FailureStacks { get; private set; }

    public void MarkStarted()
    {
        if (HasStarted) return;
        _hasStarted = true;
        Version++;
    }

    public void RecordFailure()
    {
        FailureStacks++;
        Version++;
    }

    /// <summary>本地状态版本号：任意写入递增，供属性解析缓存失效检测。</summary>
    public long Version { get; private set; }

    /// <summary>是否已证得至少一条正式金丹道途（品阶 ≥ 1，满足 Lv.42 → Lv.43 金丹破境前置）。</summary>
    public bool HasAnyGrade => _pathGrades.Count > 0;

    /// <summary>当前激活道途的已证品阶（0 表示未结丹）。</summary>
    public int ActiveGrade => ActivePathId is { Length: > 0 } id && _pathGrades.TryGetValue(id, out var g) ? g : 0;

    /// <summary>查询指定道途的历史最高已证品阶（未证返回 0）。</summary>
    public int GradeOf(string? pathId)
        => pathId is { Length: > 0 } id && _pathGrades.TryGetValue(id, out var g) ? g : 0;

    /// <summary>查询指定道途尚未正式凝丹的已渡天劫重数（未渡返回 0）。</summary>
    public int PendingWaveOf(string? pathId)
        => pathId is { Length: > 0 } id && _pendingWaves.TryGetValue(id, out var w) ? w : 0;

    /// <summary>查询指定道途的综合已渡最高重数（已证品阶与待凝丹重数取较大值，供续渡起始重数与圆满校验使用）。</summary>
    public int EffectiveWaveOf(string? pathId) => Math.Max(GradeOf(pathId), PendingWaveOf(pathId));

    /// <summary>全部已证道途中的最高单丹品阶（未结丹为 0；用于道行评分与九品首达判定）。</summary>
    public int MaxGrade
    {
        get
        {
            var max = 0;
            foreach (var grade in _pathGrades.Values)
                if (grade > max) max = grade;
            return max;
        }
    }

    /// <summary>从快照批量还原金丹状态（含备劫选道与待凝丹重数）并推进版本号。</summary>
    public void Apply(
        string? activePathId,
        IReadOnlyDictionary<string, int>? pathGrades,
        string? selectedPathId = null,
        IReadOnlyDictionary<string, int>? pendingWaves = null,
        bool hasStarted = false,
        double failureStacks = 0)
    {
        _hasStarted = hasStarted;
        FailureStacks = failureStacks;
        _pathGrades.Clear();
        if (pathGrades is not null)
        {
            foreach (var (id, grade) in pathGrades)
            {
                if (JindanRules.TryGetPath(id, out _) && grade >= 1)
                    _pathGrades[id] = Math.Clamp(grade, 1, JindanRules.MaxGrade);
            }
        }
        _pendingWaves.Clear();
        if (pendingWaves is not null)
        {
            foreach (var (id, wave) in pendingWaves)
            {
                if (!JindanRules.TryGetPath(id, out _) || wave < 1) continue;
                var clamped = Math.Clamp(wave, 1, JindanRules.MaxGrade);
                // 若该道途已正式证得不低于此重数的品阶，则跳过冗余待凝丹条目
                if (_pathGrades.TryGetValue(id, out var existingGrade) && existingGrade >= clamped) continue;
                _pendingWaves[id] = clamped;
            }
        }
        if (activePathId is { Length: > 0 } active && _pathGrades.ContainsKey(active))
        {
            ActivePathId = active;
        }
        else if (_pathGrades.Count > 0)
        {
            // 若旧激活道途缺失但已有收录道途，确定性按字典序回退到首条合法道途
            ActivePathId = _pathGrades.Keys.OrderBy(k => k, StringComparer.Ordinal).First();
        }
        else
        {
            ActivePathId = null;
        }
        SelectedPathId = _pathGrades.Count == 0 && selectedPathId is { Length: > 0 } selected && JindanRules.TryGetPath(selected, out _)
            ? selected
            : null;
        Version = checked(Version + 1);
    }

    /// <summary>
    /// 首次凝丹前择定或重选当前备劫道途：仅切换 SelectedPathId，不清空任何道途的待凝丹已渡重数。
    /// </summary>
    public bool SelectPendingPath(string pathId)
    {
        if (!JindanRules.TryGetPath(pathId, out _))
            throw new DomainException(DomainErrorCode.InvalidArgument, $"未知金丹道途：{pathId}。");
        if (string.Equals(SelectedPathId, pathId, StringComparison.Ordinal))
            return false;
        SelectedPathId = pathId;
        Version = checked(Version + 1);
        return true;
    }

    /// <summary>
    /// 首次正式凝丹前登记单重天劫击破成绩：仅刷新该道途的待凝丹重数（1..9 单调不降），
    /// 不立即写入 PathGrades，不激活金丹属性，也不触发九品全服贺道。
    /// </summary>
    public bool RecordPendingWave(string pathId, int clearedWave)
    {
        if (!JindanRules.TryGetPath(pathId, out _))
            throw new DomainException(DomainErrorCode.InvalidArgument, $"未知金丹道途：{pathId}。");
        var clamped = Math.Clamp(clearedWave, 1, JindanRules.MaxGrade);
        var prev = PendingWaveOf(pathId);
        var changed = false;
        if (clamped > prev)
        {
            _pendingWaves[pathId] = clamped;
            changed = true;
        }
        if (string.IsNullOrEmpty(SelectedPathId) && !HasAnyGrade)
        {
            SelectedPathId = pathId;
            changed = true;
        }
        if (changed) Version = checked(Version + 1);
        return changed;
    }

    /// <summary>
    /// 将指定道途已积累的待凝丹重数正式凝成金丹写入 PathGrades：
    /// 要求该道途存在 ≥ 1 重待凝丹进度；若此前尚未结丹，自动将其设为 ActivePathId 并清空 SelectedPathId；
    /// 其余试水过的道途待凝丹重数保持独立留存，供后续在金丹面板续渡或补凝。
    /// </summary>
    public bool CondensePath(string pathId, out int condensedGrade, out bool isFirstNineGrade)
    {
        if (!JindanRules.TryGetPath(pathId, out _))
            throw new DomainException(DomainErrorCode.InvalidArgument, $"未知金丹道途：{pathId}。");
        var pending = PendingWaveOf(pathId);
        if (pending < 1)
            throw new DomainException(DomainErrorCode.Conflict, "该道途尚未击破第一重天劫，无法凝丹。");
        var hadNineBefore = MaxGrade >= JindanRules.MaxGrade;
        var prevGrade = GradeOf(pathId);
        condensedGrade = Math.Max(prevGrade, pending);
        _pathGrades[pathId] = condensedGrade;
        _pendingWaves.Remove(pathId);
        if (ActivePathId is null)
            ActivePathId = pathId;
        if (string.Equals(SelectedPathId, pathId, StringComparison.Ordinal) || HasAnyGrade)
            SelectedPathId = null;
        isFirstNineGrade = !hadNineBefore && condensedGrade >= JindanRules.MaxGrade;
        Version = checked(Version + 1);
        return true;
    }

    /// <summary>
    /// 登记一次指定道途渡劫通关重数（已成丹后的多道途补劫/开辟或测试直写）：
    /// 仅当新重数高于历史记录时刷新；若此前尚未激活任何道途，则自动激活本次道途，并清理同名待凝丹缓存。
    /// </summary>
    /// <param name="pathId">所渡道途 ID。</param>
    /// <param name="clearedWave">本次击破的劫云重数（1..9）。</param>
    /// <param name="isFirstNineGrade">输出：是否首次将玩家任意一条道途证得九品（触发全服贺道）。</param>
    /// <returns>是否发生了品阶抬升或首次激活变化。</returns>
    public bool RecordGrade(string pathId, int clearedWave, out bool isFirstNineGrade)
    {
        if (!JindanRules.TryGetPath(pathId, out _))
            throw new DomainException(DomainErrorCode.InvalidArgument, $"未知金丹道途：{pathId}。");
        var clamped = Math.Clamp(clearedWave, 1, JindanRules.MaxGrade);
        var hadNineBefore = MaxGrade >= JindanRules.MaxGrade;
        var prev = GradeOf(pathId);
        var changed = false;
        if (clamped > prev)
        {
            _pathGrades[pathId] = clamped;
            changed = true;
        }
        if (_pendingWaves.Remove(pathId))
            changed = true;
        if (ActivePathId is null)
        {
            ActivePathId = pathId;
            changed = true;
        }
        if (SelectedPathId is not null)
        {
            SelectedPathId = null;
            changed = true;
        }
        isFirstNineGrade = !hadNineBefore && clamped >= JindanRules.MaxGrade;
        if (changed) Version = checked(Version + 1);
        return changed;
    }

    /// <summary>切换当前激活生效的已证道途（不清空其他道途记录）。</summary>
    public bool SelectActive(string pathId)
    {
        if (!JindanRules.TryGetPath(pathId, out _))
            throw new DomainException(DomainErrorCode.InvalidArgument, $"未知金丹道途：{pathId}。");
        if (GradeOf(pathId) < 1)
            throw new DomainException(DomainErrorCode.Conflict, "尚未证得该金丹道途，请先渡劫结丹。");
        if (string.Equals(ActivePathId, pathId, StringComparison.Ordinal))
            return false;
        ActivePathId = pathId;
        Version = checked(Version + 1);
        return true;
    }

    /// <summary>导出用于持久化或快照的浅拷贝已证品阶映射；未结丹返回 null 节省载荷。</summary>
    public IReadOnlyDictionary<string, int>? ExportGrades()
        => _pathGrades.Count == 0 ? null : new Dictionary<string, int>(_pathGrades, StringComparer.Ordinal);

    /// <summary>导出用于持久化或快照的浅拷贝待凝丹重数映射；无待凝丹记录返回 null 节省载荷。</summary>
    public IReadOnlyDictionary<string, int>? ExportPendingWaves()
        => _pendingWaves.Count == 0 ? null : new Dictionary<string, int>(_pendingWaves, StringComparer.Ordinal);

    /// <summary>恢复检查点时同步版本号（仅持久化恢复边界使用）。</summary>
    internal void RestoreVersion(long version) => Version = version;
}

/// <summary>
/// 金丹期「丹成九品 · 十五道途」纯领域权威规则（总纲 §3.2.5）：
/// 提供 15 道途静态目录、独立乘区 `"jindan"` 层注入、特殊点数注入、鸿钧特质上限加成与道行计分。
/// </summary>
public static class JindanRules
{
    /// <summary>开启金丹渡劫与突破前置的境界等级：Lv.42 半步金丹（T4 起点）。</summary>
    public const int JindanRealmLevel = 42;

    /// <summary>内测内容闸门顺延目标：Lv.54 半步元婴（元婴篇章开放前暂止于此）。</summary>
    public const int HalfStepYuanyingRealmLevel = 54;

    /// <summary>金丹最高品阶（九品封顶，对应九重劫云）。</summary>
    public const int MaxGrade = 9;

    /// <summary>通用独立乘区管线中金丹层的稳定标识。</summary>
    public const string IndependentMultiplierLayerId = "jindan";

    /// <summary>道行评分中单品权重（仅计最高已证单丹品阶，九品封顶 +45 分）。</summary>
    public const double ValuationPerMaxGrade = 5d;

    /// <summary>十五道途稳定 ID 常量表。</summary>
    public const string PathQisha = "jindan.qisha";
    public const string PathTaixu = "jindan.taixu";
    public const string PathWanfa = "jindan.wanfa";
    public const string PathWuji = "jindan.wuji";
    public const string PathTianzhu = "jindan.tianzhu";
    public const string PathLiuguang = "jindan.liuguang";
    public const string PathQianren = "jindan.qianren";
    public const string PathXumi = "jindan.xumi";
    public const string PathBuxiu = "jindan.buxiu";
    public const string PathTaxu = "jindan.taxu";
    public const string PathChangsheng = "jindan.changsheng";
    public const string PathQinghua = "jindan.qinghua";
    public const string PathTianshang = "jindan.tianshang";
    public const string PathCangming = "jindan.cangming";
    public const string PathHongjun = "jindan.hongjun";

    private static readonly string[] ChineseGrades = ["", "一", "二", "三", "四", "五", "六", "七", "八", "九"];

    /// <summary>全量 15 大金丹道途有序清单（按攻伐/疾行/镇守/奇道四脉排列）。</summary>
    public static readonly IReadOnlyList<JindanPathDefinition> AllPaths =
    [
        // 攻伐脉（5）
        new(PathQisha, "七杀", JindanPulseKind.Offense, PrimaryPointKey: "physicalDamageBonusPoints", PointPerGrade: 5),
        new(PathTaixu, "太虚", JindanPulseKind.Offense, PrimaryPointKey: "spellDamageBonusPoints", PointPerGrade: 5),
        new(PathWanfa, "万法", JindanPulseKind.Offense, PrimaryPointKey: "skillBonusPoints", PointPerGrade: 5),
        new(PathWuji, "无极", JindanPulseKind.Offense, PrimaryPointKey: "totalDamageBonusPoints", PointPerGrade: 4),
        new(PathTianzhu, "天诛", JindanPulseKind.Offense, PrimaryStatKey: "criticalChance", IndependentRatioPerGrade: 0.05, PrimaryPointKey: "criticalDamageBonusPoints", PointPerGrade: 5),
        // 疾行脉（2）
        new(PathLiuguang, "流光", JindanPulseKind.Swift, PrimaryPointKey: "actionSpeedPoints", PointPerGrade: 4),
        new(PathQianren, "千刃", JindanPulseKind.Swift, PrimaryPointKey: "basicAttackBonusPoints", SecondaryPointKey: "attackSpeedPoints", PointPerGrade: 5),
        // 镇守脉（6）
        new(PathXumi, "须弥", JindanPulseKind.Defense, PrimaryStatKey: "physicalArmor", SecondaryStatKey: "spellResistance", IndependentRatioPerGrade: 0.04),
        new(PathBuxiu, "不朽", JindanPulseKind.Defense, PrimaryPointKey: "damageAbsorptionPoints", PointPerGrade: 4),
        new(PathTaxu, "踏虚", JindanPulseKind.Defense, PrimaryStatKey: "evasion", IndependentRatioPerGrade: 0.06),
        new(PathChangsheng, "长生", JindanPulseKind.Defense, PrimaryStatKey: "maxHitpoints", IndependentRatioPerGrade: 0.05),
        new(PathQinghua, "青华", JindanPulseKind.Defense, PrimaryPointKey: "healingBonusPoints", PointPerGrade: 6),
        new(PathTianshang, "天殇", JindanPulseKind.Defense, PrimaryPointKey: "damageReflectPoints", PointPerGrade: 5),
        // 奇道脉（2）
        new(PathCangming, "沧溟", JindanPulseKind.Mystic, PrimaryStatKey: "maxManapoints", IndependentRatioPerGrade: 0.06),
        new(PathHongjun, "鸿钧", JindanPulseKind.Mystic, IsTraitCapacityPath: true),
    ];

    private static readonly Dictionary<string, JindanPathDefinition> PathMap =
        AllPaths.ToDictionary(p => p.Id, StringComparer.Ordinal);

    /// <summary>按道途 ID 查询静态定义。</summary>
    public static bool TryGetPath(string? pathId, out JindanPathDefinition path)
    {
        if (string.IsNullOrWhiteSpace(pathId))
        {
            path = null!;
            return false;
        }
        return PathMap.TryGetValue(pathId, out path!);
    }

    /// <summary>校验道途 ID 是否为合法的十五道途之一。</summary>
    public static bool IsKnownPath(string? pathId) => TryGetPath(pathId, out _);

    /// <summary>从快照字段解析当前激活道途的有效品阶（未结丹或无效返回 0）。</summary>
    public static int ResolveActiveGrade(string? activePathId, IReadOnlyDictionary<string, int>? pathGrades)
        => activePathId is { Length: > 0 } id && pathGrades is not null && pathGrades.TryGetValue(id, out var g) && g >= 1
            ? Math.Clamp(g, 1, MaxGrade)
            : 0;

    /// <summary>是否已抵达可接触金丹渡劫的境界（Lv.42 及以上）。</summary>
    public static bool IsJindanRealm(int realmLevel) => realmLevel >= JindanRealmLevel;

    public static double TribulationCost(double expCapWithLinggen) => expCapWithLinggen * 0.5;

    /// <summary>首次引劫须满修，此后不论道途只检查本次费用。</summary>
    public static bool CanInitiateTribulation(int realmLevel, bool hasStarted, double currentExp, double expCapWithLinggen)
        => realmLevel >= JindanRealmLevel && expCapWithLinggen > 0
            && currentExp >= (hasStarted ? TribulationCost(expCapWithLinggen) : expCapWithLinggen - 1e-9);

    public const string TribulationRequirement = "需达半步金丹，首次渡劫须满修，此后需半层修为。";

    /// <summary>
    /// 计算当前激活金丹提供的额外特质点数上限（仅「鸿钧」生效）：
    /// 1~8 品每品 +2 点，9 品凑整 +4 点达封顶 +20 点。
    /// </summary>
    public static int ResolveExtraTraitCapacity(string? activePathId, int activeGrade)
    {
        if (!string.Equals(activePathId, PathHongjun, StringComparison.Ordinal) || activeGrade < 1)
            return 0;
        var g = Math.Clamp(activeGrade, 1, MaxGrade);
        return g >= MaxGrade ? 20 : g * 2;
    }

    /// <summary>从快照字典计算额外特质点数上限。</summary>
    public static int ResolveExtraTraitCapacity(string? activePathId, IReadOnlyDictionary<string, int>? pathGrades)
    {
        if (activePathId is null || pathGrades is null || !pathGrades.TryGetValue(activePathId, out var g))
            return 0;
        return ResolveExtraTraitCapacity(activePathId, g);
    }

    /// <summary>计算金丹道行贡献（仅计最高已证单丹品阶 × 5 分，九品封顶 45 分）。</summary>
    public static double ResolveValuationScore(IReadOnlyDictionary<string, int>? pathGrades)
    {
        if (pathGrades is null || pathGrades.Count == 0) return 0d;
        var max = 0;
        foreach (var g in pathGrades.Values)
            if (g > max) max = g;
        return Math.Clamp(max, 0, MaxGrade) * ValuationPerMaxGrade;
    }

    /// <summary>格式化标准道果称号：`丹成九品·天诛`；未结丹返回空串。</summary>
    public static string FormatTitle(string? pathId, int grade)
    {
        if (!TryGetPath(pathId, out var def) || grade < 1) return "";
        var g = Math.Clamp(grade, 1, MaxGrade);
        return $"丹成{ChineseGrades[g]}品·{def.Name}";
    }

    /// <summary>
    /// 将当前激活金丹的属性贡献写入通用独立乘区层（`"jindan"`）与特殊点数池。
    /// 返回的独立乘区比率字典仅在激活基础属性类道途时非空。
    /// </summary>
    public static Dictionary<string, double>? AccumulateAttributes(
        string? activePathId,
        int activeGrade,
        Dictionary<string, double> points)
    {
        if (!TryGetPath(activePathId, out var def) || activeGrade < 1)
            return null;
        var g = Math.Clamp(activeGrade, 1, MaxGrade);

        if (def.PrimaryPointKey is { Length: > 0 } p1 && def.PointPerGrade != 0)
            points[p1] = points.GetValueOrDefault(p1) + def.PointPerGrade * g;
        if (def.SecondaryPointKey is { Length: > 0 } p2 && def.PointPerGrade != 0)
            points[p2] = points.GetValueOrDefault(p2) + def.PointPerGrade * g;

        if (def.PrimaryStatKey is null || def.IndependentRatioPerGrade == 0)
            return null;

        var layer = new Dictionary<string, double>(StringComparer.Ordinal)
        {
            [def.PrimaryStatKey] = def.IndependentRatioPerGrade * g
        };
        if (def.SecondaryStatKey is { Length: > 0 } s2)
            layer[s2] = def.IndependentRatioPerGrade * g;
        return layer;
    }
}

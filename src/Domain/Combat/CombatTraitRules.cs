using System.Collections.ObjectModel;

namespace Domain.Combat;

/// <summary>
/// 特质定义（总纲 §7.12）：主、副标签与品阶、点数和效果一起声明，不写入玩家存档。
/// </summary>
public sealed record TraitDefinition(
    string Id,
    string Name,
    int Quality,
    int Cost,
    IReadOnlyList<string> MainTagIds,
    IReadOnlyList<string> SecondaryTagIds,
    IReadOnlyDictionary<string, double>? StatRatios = null,
    IReadOnlyDictionary<string, double>? Points = null,
    string Description = "");

/// <summary>
/// 玩家特质养成状态记录（总纲 §7.12.4）：记录特质当前等级与已累积经验。
/// </summary>
public sealed record TraitProgressState(string Id, int Level, int Exp);

/// <summary>
/// 特质规则单点表（总纲 §7.12）：特质 ID → 面板点数折算与开战 Buff 授予的集中映射。
/// 配表化（traits 词表）属远期扩展；本期映射硬编码于此，玩家与怪物面板同构消费。
/// </summary>
public static class CombatTraitRules
{
    /// <summary>看不到我：身遁虚无匿形迹。开战后获得隐身状态，气机消弭避开敌方视线，持续 10 秒。</summary>
    public const string UnseenTraitId = "trait.bukandaowo";
    /// <summary>力微饭否：不动如山撼未动。受到伤害时以自身坚韧招引敌意，将所受之威等额化为敌方瞩目。</summary>
    public const string ThreatOnTakenTraitId = "trait.liweifanfou";
    /// <summary>初见特质标识。</summary>
    public const string FirstSightTraitId = "trait.chujian";
    /// <summary>欲速则不达特质标识。</summary>
    public const string HasteTraitId = "trait.yusuzebuda";
    /// <summary>我要打十个特质标识。</summary>
    public const string OutnumberedTraitId = "trait.woyaodashige";
    /// <summary>单挑王特质标识。</summary>
    public const string DuelKingTraitId = "trait.dantiaowang";
    /// <summary>蓄意特质与状态标识。</summary>
    public const string XuyiTraitId = "trait.xuyi", XuyiBuffId = "buff.xuyi";
    /// <summary>燃魂特质与状态标识。</summary>
    public const string RanhunTraitId = "trait.ranhun", RanhunBuffId = "buff.ranhun";
    /// <summary>移形统一位移状态与剑与心特质标识。</summary>
    public const string YixingBuffId = "buff.yixing", JianyuxinTraitId = "trait.jianyuxin";
    /// <summary>火神特质标识。</summary>
    public const string HuoshenTraitId = "trait.huoshen";
    /// <summary>适应装甲：法抗与术法减免并入物理防御，仅在受击侧改变伤害大类。</summary>
    public const string ShiyingZhuangjiaTraitId = "trait.shiyingzhuangjia";
    public const string ShenhuaWuyueTraitId = "trait.shenhuawuyue";

    /// <summary>身化五岳在常驻上限结算后减半，入战定格与快照恢复不再扣除。</summary>
    public static double ResourceCapScale(IReadOnlyList<string>? traits)
        => ContainsTrait(traits, ShenhuaWuyueTraitId) ? 0.5 : 1;
    /// <summary>阵法大师特质标识。</summary>
    public const string ZhenfadashiTraitId = "trait.zhenfadashi";
    /// <summary>符法·疾特质标识。</summary>
    public const string FufajiTraitId = "trait.fufaji";
    /// <summary>符法·破阵特质标识。</summary>
    public const string FufapozhenTraitId = "trait.fufapozhen";
    /// <summary>符法·天罡特质标识。</summary>
    public const string FufatiangangTraitId = "trait.fufatiangang";
    /// <summary>符法·天命特质标识。</summary>
    public const string FufatianmingTraitId = "trait.fufatianming";
    /// <summary>养剑术特质与剑意状态标识。</summary>
    public const string YangjianshuTraitId = "trait.yangjianshu", JianyiBuffId = "buff.jianyi";
    /// <summary>藏锋特质标识。</summary>
    public const string CangfengTraitId = "trait.cangfeng";
    /// <summary>血气化盾特质标识。</summary>
    public const string XueqihuadunTraitId = "trait.xueqihuadun";
    /// <summary>闪身步特质标识。</summary>
    public const string ShanshenbuTraitId = "trait.shanshenbu";
    /// <summary>天罡断岳引导受击状态与神行符状态标识。</summary>
    public const string TiangangBuffId = "buff.tiangang", ShenxingBuffId = "buff.shenxing";

    // ==================== 技艺特质标识（主标签：technique） ====================
    /// <summary>流水线：制造四艺速度池 +200%（每级 +5%），制造整栏感悟归零。</summary>
    public const string PipelineTraitId = "trait.liushuixian";
    /// <summary>慢工出细活：制造四艺（不含消耗感悟配方）最终耗时 ×3，期望成品 +20%（每级 +5%）。</summary>
    public const string SlowCraftTraitId = "trait.manggongchuxihuo";
    /// <summary>万机之神的赐福：强化灵石 ×2，有保护失败 10% 扣 3 倍保护材料不掉级，成功 1%（每级 +5%）升 2 级。</summary>
    public const string MachineGodBlessingTraitId = "trait.wanjizhishendecifu";
    /// <summary>凡品技艺速度特质标识（各单艺 +10%）。</summary>
    public const string XunhuoTraitId = "trait.xunhuo";
    public const string TingchuiTraitId = "trait.tingchui";
    public const string WenhaoTraitId = "trait.wenhao";
    public const string BianzhenTraitId = "trait.bianzhen";
    public const string ShicaoTraitId = "trait.shicao";
    public const string XunkuangTraitId = "trait.xunkuang";
    public const string WencuiTraitId = "trait.wencui";
    /// <summary>黄品双艺速度特质标识（各 +27.5%）。</summary>
    public const string LuhuochunshuTraitId = "trait.luhuochunshu";
    public const string FuzhentongxiuTraitId = "trait.fuzhentongxiu";
    public const string ShanyeshuluTraitId = "trait.shanyeshulu";
    /// <summary>玄品制造四艺速度特质标识（+65%）。</summary>
    public const string BaigongxianshuTraitId = "trait.baigongxianshu";
    /// <summary>玄品全七艺技艺经验与伴生底蕴与感悟特质标识（+40%）。</summary>
    public const string WenguzhixinTraitId = "trait.wenguzhixin";
    /// <summary>地品全七艺速度特质标识（+105%）。</summary>
    public const string BaiyitongmingTraitId = "trait.baiyitongming";

    /// <summary>按特质等级计算常规正向线性成长系数：1 + 0.05 × (Lv - 1)。</summary>
    public static double TraitLevelScale(int level) => 1.0 + 0.05 * (Math.Max(1, level) - 1);

    /// <summary>直接治疗蓄能与整秒术法爆发特质及状态标识。</summary>
    public const string ShengjiZhanfangTraitId = "trait.shengjizhanfang", ShengjiZhanfangBuffId = "buff.shengjizhanfang";
    /// <summary>有冷却技能快吟唱特质。</summary>
    public const string WoBuDaoLeTraitId = "trait.wobudaole";
    /// <summary>慢吟唱、快冷却特质。</summary>
    public const string BieTingzhiYindaoTraitId = "trait.bietingzhiyindao";
    /// <summary>按原始吟唱增伤的特质。</summary>
    public const string DaoguanZhiwangTraitId = "trait.daoguanzhiwang";
    /// <summary>单人妖兽挑战特质。</summary>
    public const string ZhenzhengDeZhandouTraitId = "trait.zhenzhengdezhandou";
    /// <summary>受击与普攻两阶段特质及其战内状态。</summary>
    public const string QingtianZhinuTraitId = "trait.qingtianzhinu";
    public const string QingtianBuffId = "buff.qingtian";
    public const string QingtianRageBuffId = "buff.qingtian-zhinu";

    /// <summary>快引导只改变有基础冷却的功法；慢引导改变所有战斗行动。排程与展示共用。</summary>
    public static double ResolveBattleActionSpeed(double points, IReadOnlyList<string>? traits,
        IReadOnlyDictionary<string, int>? levels, double baseCooldownMilliseconds)
    {
        if (baseCooldownMilliseconds > 0 && ContainsTrait(traits, WoBuDaoLeTraitId))
            return points + 500 * TraitLevelScale(levels?.GetValueOrDefault(WoBuDaoLeTraitId) ?? 1);
        if (ContainsTrait(traits, BieTingzhiYindaoTraitId))
            return points - 200 * TraitLevelScale(levels?.GetValueOrDefault(BieTingzhiYindaoTraitId) ?? 1);
        return points;
    }

    /// <summary>挑战的修为加点只沿单人妖兽波次定格，不属于角色常驻面板。</summary>
    public static double ChallengeCultivationPoints(CombatTraitState? soloTraits)
        => soloTraits is not null && ContainsTrait(soloTraits.Ids, ZhenzhengDeZhandouTraitId)
            ? 100 * TraitLevelScale(soloTraits.Levels?.GetValueOrDefault(ZhenzhengDeZhandouTraitId) ?? 1)
            : 0;

    /// <summary>只放大已按难度与地点结算的妖兽生命上限，不二次缩放快照中的当前生命。</summary>
    public static CombatantStats ApplySoloChallenge(CombatantStats stats, bool active)
        => active ? stats with { MaxHitpoints = stats.MaxHitpoints * 4.0 } : stats;

    private static readonly (string First, string Second)[] ExclusivePairs =
        [(PipelineTraitId, SlowCraftTraitId), (WoBuDaoLeTraitId, BieTingzhiYindaoTraitId)];

    /// <summary>普通装配、配装预设及清理既有列表共用同一组互斥对。</summary>
    public static bool AreMutuallyExclusive(string firstId, string secondId)
        => ExclusivePairs.Any(pair => (firstId == pair.First && secondId == pair.Second)
            || (firstId == pair.Second && secondId == pair.First));

    /// <summary>在特质 ID 列表中查找首对互斥特质；无冲突返回 null。</summary>
    public static (string First, string Second)? FindMutuallyExclusivePair(IEnumerable<string>? traitIds)
    {
        if (traitIds is null) return null;
        var equipped = traitIds.ToHashSet(StringComparer.Ordinal);
        foreach (var pair in ExclusivePairs)
            if (equipped.Contains(pair.First) && equipped.Contains(pair.Second)) return pair;
        return null;
    }

    /// <summary>判断某特质是否归属「技艺」主标签（用于轮内锁定快照的精确过滤）。</summary>
    public static bool IsTechniqueTrait(string traitId)
        => AllTraits.TryGetValue(traitId, out var def) && def.MainTagIds.Contains(Technique);

    /// <summary>判断技艺 ID 是否属于制造四艺（炼丹、炼器、符箓、阵法）。</summary>
    public static bool IsCraftingTechnique(string? technique)
        => technique is Domain.GameData.TechniqueCatalog.Alchemy
            or Domain.GameData.TechniqueCatalog.Forging
            or Domain.GameData.TechniqueCatalog.Talisman
            or Domain.GameData.TechniqueCatalog.Formation;

    /// <summary>
    /// 捕获玩家当前已装配的技艺特质与等级快照（用于单轮开跑锁定）：
    /// 返回的字典永远非 null——空字典表示「本轮明确锁定为无技艺特质」，与 null（未锁定）语义严格区分。
    /// </summary>
    public static IReadOnlyDictionary<string, int> CaptureTechniqueTraits(
        IReadOnlyList<string>? traitIds,
        IReadOnlyDictionary<string, TraitProgressState>? unlockedTraits)
    {
        if (traitIds is not { Count: > 0 }) return ReadOnlyDictionary<string, int>.Empty;
        Dictionary<string, int>? locked = null;
        for (var i = 0; i < traitIds.Count; i++)
        {
            var id = traitIds[i];
            if (!IsTechniqueTrait(id)) continue;
            var level = unlockedTraits is not null && unlockedTraits.TryGetValue(id, out var progress)
                ? Math.Max(1, progress.Level)
                : 1;
            (locked ??= new(StringComparer.Ordinal))[id] = level;
        }
        return locked is null ? ReadOnlyDictionary<string, int>.Empty : locked;
    }

    /// <summary>从快照状态（PlayerProgressionState）捕获当前技艺特质与等级映射。</summary>
    public static IReadOnlyDictionary<string, int> CaptureTechniqueTraits(
        IReadOnlyList<string>? traitIds,
        IReadOnlyList<TraitProgressState>? unlockedTraits)
    {
        if (traitIds is not { Count: > 0 }) return ReadOnlyDictionary<string, int>.Empty;
        Dictionary<string, int>? locked = null;
        for (var i = 0; i < traitIds.Count; i++)
        {
            var id = traitIds[i];
            if (!IsTechniqueTrait(id)) continue;
            (locked ??= new(StringComparer.Ordinal))[id] = 1;
        }
        if (locked is null) return ReadOnlyDictionary<string, int>.Empty;
        // 只保留已装配的技艺特质，按输入顺序写入，避免为全部已觉醒特质另建索引。
        if (unlockedTraits is not null)
            for (var i = 0; i < unlockedTraits.Count; i++)
            {
                var progress = unlockedTraits[i];
                if (locked.ContainsKey(progress.Id)) locked[progress.Id] = Math.Max(1, progress.Level);
            }
        return locked;
    }

    /// <summary>浅克隆轮内锁定特质字典；输入 null 返回 null，非 null 返回只读副本防止外部篡改。</summary>
    public static IReadOnlyDictionary<string, int>? CloneLockedTechniqueTraits(IReadOnlyDictionary<string, int>? locked)
        => locked switch
        {
            null => null,
            { Count: 0 } => ReadOnlyDictionary<string, int>.Empty,
            _ => new Dictionary<string, int>(locked, StringComparer.Ordinal)
        };

    /// <summary>计算给定技艺行动从本轮锁定技艺特质中获得的速度加成比率（并入技艺速度除数池加算）。</summary>
    public static double ResolveTechniqueSpeedRatio(IReadOnlyDictionary<string, int>? techniqueTraits, string? technique)
    {
        if (techniqueTraits is null || techniqueTraits.Count == 0 || string.IsNullOrEmpty(technique)
            || !Domain.GameData.TechniqueCatalog.IsKnown(technique))
            return 0d;

        var ratio = 0d;
        var isCrafting = IsCraftingTechnique(technique);
        foreach (var (id, level) in techniqueTraits)
        {
            var baseRatio = id switch
            {
                XunhuoTraitId when technique == Domain.GameData.TechniqueCatalog.Alchemy => 0.10,
                TingchuiTraitId when technique == Domain.GameData.TechniqueCatalog.Forging => 0.10,
                WenhaoTraitId when technique == Domain.GameData.TechniqueCatalog.Talisman => 0.10,
                BianzhenTraitId when technique == Domain.GameData.TechniqueCatalog.Formation => 0.10,
                ShicaoTraitId when technique == Domain.GameData.TechniqueCatalog.Gathering => 0.10,
                XunkuangTraitId when technique == Domain.GameData.TechniqueCatalog.Mining => 0.10,
                WencuiTraitId when technique == Domain.GameData.TechniqueCatalog.Enhancement => 0.10,
                LuhuochunshuTraitId when technique is Domain.GameData.TechniqueCatalog.Alchemy or Domain.GameData.TechniqueCatalog.Forging => 0.275,
                FuzhentongxiuTraitId when technique is Domain.GameData.TechniqueCatalog.Talisman or Domain.GameData.TechniqueCatalog.Formation => 0.275,
                ShanyeshuluTraitId when technique is Domain.GameData.TechniqueCatalog.Gathering or Domain.GameData.TechniqueCatalog.Mining => 0.275,
                BaigongxianshuTraitId when isCrafting => 0.65,
                BaiyitongmingTraitId => 1.05,
                PipelineTraitId when isCrafting => 2.00,
                _ => 0d
            };
            if (baseRatio > 0)
                ratio += baseRatio * TraitLevelScale(level);
        }
        return ratio;
    }

    /// <summary>判断「慢工出细活」是否对本次行动生效：仅四项制造技艺且不消耗感悟的配方生效。</summary>
    public static bool IsSlowCraftEffective(IReadOnlyDictionary<string, int>? techniqueTraits, string? technique, double foundationCostRatio, bool excludeSpecialCost = false)
        => techniqueTraits is not null
            && IsCraftingTechnique(technique)
            && foundationCostRatio <= 0
            && !excludeSpecialCost
            && techniqueTraits.ContainsKey(SlowCraftTraitId);

    /// <summary>解析制造独立耗时倍率：「慢工出细活」生效时最终耗时 ×3（锁定不成长），否则为 1.0。</summary>
    public static double ResolveCraftingDurationMultiplier(IReadOnlyDictionary<string, int>? techniqueTraits, string? technique, double foundationCostRatio, bool excludeSpecialCost = false)
        => IsSlowCraftEffective(techniqueTraits, technique, foundationCostRatio, excludeSpecialCost) ? 3.0 : 1.0;

    /// <summary>解析「慢工出细活」期望额外产出比率（Lv.1 +20%，每级 +5%）；未生效或感悟配方返回 0。</summary>
    public static double ResolveCraftingExtraOutputRatio(IReadOnlyDictionary<string, int>? techniqueTraits, string? technique, double foundationCostRatio, bool excludeSpecialCost = false)
        => IsSlowCraftEffective(techniqueTraits, technique, foundationCostRatio, excludeSpecialCost)
            && techniqueTraits!.TryGetValue(SlowCraftTraitId, out var lv)
            ? 0.20 * TraitLevelScale(lv)
            : 0d;

    /// <summary>判断「流水线」是否压制本轮制造感悟（四制造生效，整栏感悟归零且优先于温故知新）。</summary>
    public static bool IsCraftingInsightSuppressed(IReadOnlyDictionary<string, int>? techniqueTraits, string? technique)
        => techniqueTraits is not null
            && IsCraftingTechnique(technique)
            && techniqueTraits.ContainsKey(PipelineTraitId);

    /// <summary>解析「温故知新」七艺技艺经验与伴生底蕴与感悟加成比率（Lv.1 +40%，每级 +5%）。</summary>
    public static double ResolveTechniqueExpBonusRatio(IReadOnlyDictionary<string, int>? techniqueTraits, string? technique)
        => techniqueTraits is not null
            && !string.IsNullOrEmpty(technique)
            && Domain.GameData.TechniqueCatalog.IsKnown(technique)
            && techniqueTraits.TryGetValue(WenguzhixinTraitId, out var lv)
            ? 0.40 * TraitLevelScale(lv)
            : 0d;

    /// <summary>解析「万机之神的赐福」强化灵石消耗倍率（持有时翻倍为 2.0，锁定不成长）。</summary>
    public static double EnhancementSpiritStoneMultiplier(IReadOnlyDictionary<string, int>? techniqueTraits)
        => techniqueTraits is not null && techniqueTraits.ContainsKey(MachineGodBlessingTraitId) ? 2.0 : 1.0;

    /// <summary>解析「万机之神的赐福」保护失败时不掉级概率（持有时固定 10%，A2 方案不随等级成长）。</summary>
    public static double EnhancementProtectNoDropRate(IReadOnlyDictionary<string, int>? techniqueTraits)
        => techniqueTraits is not null && techniqueTraits.ContainsKey(MachineGodBlessingTraitId) ? 0.10 : 0d;

    /// <summary>解析「万机之神的赐福」强化成功时改为 +2 级概率（Lv.1 1%，每级 +5%，Lv.20 为 1.95%）。</summary>
    public static double EnhancementDoubleUpgradeRate(IReadOnlyDictionary<string, int>? techniqueTraits)
        => techniqueTraits is not null && techniqueTraits.TryGetValue(MachineGodBlessingTraitId, out var lv)
            ? 0.01 * TraitLevelScale(lv)
            : 0d;

    /// <summary>解析携带「火神」特质后的实际伤害五行属性（仅覆写/附加元素，不改变伤害大类）。</summary>
    public static CombatElement ResolveDamageElement(IReadOnlyList<string>? traits, CombatElement baseElement)
        => ContainsTrait(traits, HuoshenTraitId) ? CombatElement.Fire : baseElement;

    /// <summary>按目标裁定承伤和战报大类，不回写群攻共享的攻击面板。</summary>
    public static CombatDamageKind IncomingDamageKind(CombatantState target, CombatDamageKind kind)
        => kind == CombatDamageKind.Spell && ContainsTrait(target.Stats.Traits, ShiyingZhuangjiaTraitId)
            ? CombatDamageKind.Physical : kind;

    /// <summary>解析符箓冷却加速点数（符法·疾：基础 400 点即冷却减少 80%，每级 +5% 线性成长）。</summary>
    public static double TalismanCooldownSpeedPoints(IReadOnlyList<string>? traits, IReadOnlyDictionary<string, int>? traitLevels = null)
    {
        if (!ContainsTrait(traits, FufajiTraitId)) return 0;
        var lv = traitLevels is not null && traitLevels.TryGetValue(FufajiTraitId, out var v) ? Math.Max(1, v) : 1;
        return 400.0 * (1.0 + 0.05 * (lv - 1));
    }

    /// <summary>解析符箓灵力消耗倍率（符法·疾：消耗提升 300% 即变为 400%，负面代价锁定不变）。</summary>
    public static double TalismanManaCostMultiplier(IReadOnlyList<string>? traits)
        => ContainsTrait(traits, FufajiTraitId) ? 4.0 : 1.0;

    /// <summary>判断符箓是否可触发暴击（符法·破阵）。</summary>
    public static bool CanTalismanCrit(IReadOnlyList<string>? traits)
        => ContainsTrait(traits, FufapozhenTraitId);

    /// <summary>判断主动术法槽位是否允许装配符箓（符法·天命）。</summary>
    public static bool CanEquipTalismanInAbilitySlot(IReadOnlyList<string>? traits)
        => ContainsTrait(traits, FufatianmingTraitId);

    /// <summary>解析「闪身步」内置触发冷却（基础 3.0s，随等级按反比例曲线缩短，20 级满级加速 100% 缩至 1.5s）。</summary>
    public static double ShanshenbuCooldownSeconds(IReadOnlyList<string>? traits, IReadOnlyDictionary<string, int>? traitLevels = null)
    {
        if (!ContainsTrait(traits, ShanshenbuTraitId)) return double.PositiveInfinity;
        var lv = traitLevels is not null && traitLevels.TryGetValue(ShanshenbuTraitId, out var v) ? Math.Clamp(v, 1, 20) : 1;
        return 3.0 / (1.0 + (lv - 1) / 19.0);
    }

    /// <summary>解析「血气化盾」超出 20% 最大生命部分转化为护盾的比例（Lv1 为 100%，每级 +5%）。</summary>
    public static double XueqihuadunConversionRatio(IReadOnlyList<string>? traits, IReadOnlyDictionary<string, int>? traitLevels = null)
    {
        if (!ContainsTrait(traits, XueqihuadunTraitId)) return 0;
        var lv = traitLevels is not null && traitLevels.TryGetValue(XueqihuadunTraitId, out var v) ? Math.Max(1, v) : 1;
        return 1.0 + 0.05 * (lv - 1);
    }

    /// <summary>同源不固定时长 Buff 的到期时间「保高不降」合并：保留原剩余时长与新赋予时长中的较大值。</summary>
    public static double MergeBuffExpiry(double? existingExpiresAt, double proposedExpiresAt)
        => existingExpiresAt is { } cur && cur < BattleLifetimeSeconds && proposedExpiresAt < BattleLifetimeSeconds
            ? Math.Max(cur, proposedExpiresAt)
            : proposedExpiresAt;
    /// <summary>常驻战内状态使用有限最大到期值，每波清理。</summary>
    public const double BattleLifetimeSeconds = double.MaxValue;
    /// <summary>隐身 buff：看不到我特质的开战授予效果（威胁增幅点数 -100）。</summary>
    public const string UnseenBuffId = "buff.yinshen";
    /// <summary>隐身 buff 持续时长（战斗时钟秒）。</summary>
    public const double UnseenBuffDurationSeconds = 10;
    /// <summary>力微饭否折算点数：原始伤害 1:1 转为自身威胁。</summary>
    public const double ThreatOnTakenTraitPoints = 100;

    private const string Physical = "physical", Spell = "spell", Survival = "survival",
        Qimen = "qimen", Mishu = "mishu", Technique = "technique";

    /// <summary>固定的六类觉醒主标签；尚无成员的类别不构成可选池。</summary>
    public static readonly IReadOnlyList<string> MainTagIds =
        Array.AsReadOnly(new[] { Physical, Spell, Survival, Qimen, Mishu, Technique });

    /// <summary>副标签词表。新增副标签同时登记稳定 ID 和玩家可见的默认显示名。</summary>
    public static readonly IReadOnlyDictionary<string, string> SecondaryTagNames = new ReadOnlyDictionary<string, string>(
        new Dictionary<string, string>(StringComparer.Ordinal)
        {
            ["action-speed"] = "行动速度",
            ["alchemy"] = "炼丹",
            ["armor"] = "护甲",
            ["battle-start"] = "开战",
            ["basic-attack"] = "普攻",
            ["break"] = "破招",
            ["burn"] = "燃烧",
            ["casting"] = "吟唱",
            ["challenge"] = "挑战",
            ["combat-cultivation"] = "战斗修为",
            ["cooldown-speed"] = "冷却加速",
            ["cost"] = "有代价",
            ["crafting"] = "制造",
            ["critical"] = "暴击",
            ["critical-avoidance"] = "免爆",
            ["critical-damage"] = "暴击伤害",
            ["damage-bonus"] = "增伤",
            ["damage-conversion"] = "伤害转换",
            ["damage-over-time"] = "持续伤害",
            ["damage-reduction"] = "免伤",
            ["direct-healing"] = "直接治疗",
            ["dual-resistance"] = "双抗",
            ["duel"] = "单挑",
            ["element-conversion"] = "元素转换",
            ["enhancement"] = "秘法",
            ["evasion"] = "闪避",
            ["extra-output"] = "额外产出",
            ["fire"] = "火属性",
            ["forging"] = "炼器",
            ["formation"] = "阵法",
            ["gathering"] = "采集",
            ["hitpoints-regen"] = "气血自回",
            ["accuracy"] = "命中",
            ["invisibility"] = "隐身",
            ["kill-limit"] = "击杀限制",
            ["manapoints-regen"] = "灵力自回",
            ["max-hitpoints"] = "气血上限",
            ["max-manapoints"] = "灵力上限",
            ["mining"] = "挖掘",
            ["multiple-enemies"] = "多敌",
            ["no-basic-attack"] = "禁用普攻",
            ["parry"] = "化解",
            ["physical-attack"] = "物理攻击",
            ["receiving-hit"] = "受击",
            ["resistance"] = "法抗",
            ["shield"] = "护盾",
            ["skill"] = "技能",
            ["slot-change"] = "槽位改造",
            ["spell-attack"] = "术法攻击",
            ["splash"] = "溅射",
            ["stacking"] = "叠层",
            ["talisman"] = "符箓",
            ["technique-exp"] = "技艺经验",
            ["technique-speed"] = "技艺速度",
            ["threat"] = "威胁",
            ["true-damage"] = "真实伤害",
            ["wave-end-healing"] = "波末治疗",
            ["xushi"] = "蓄势",
            ["yixing"] = "移形",
        });

    /// <summary>全特质静态注册表；新增定义必须同时填写主、副标签。</summary>
    public static readonly IReadOnlyDictionary<string, TraitDefinition> AllTraits = RegisterAllTraits();
    /// <summary>全池随特质注册表更新。</summary>
    public static readonly IReadOnlyList<string> AllTraitIds = Array.AsReadOnly(AllTraits.Keys.ToArray());
    private static readonly HashSet<string> ActiveMainTagIds =
        AllTraits.Values.SelectMany(trait => trait.MainTagIds).ToHashSet(StringComparer.Ordinal);

    /// <summary>每批觉醒的上限，限制逐颗结果与命令回执体积。</summary>
    public const int MaxAwakeningBatchQuantity = 100;

    /// <summary>特质升至下一级所需经验点数：Lv N -> N+1 需 N 点经验。</summary>
    public static int ExpForNextLevel(int level) => Math.Max(1, level);

    /// <summary>
    /// 为特质增加经验并自动判定升级（等差经验阶梯，默认上限 20 级）。
    /// </summary>
    public static (int Level, int Exp, bool LeveledUp) AddExp(int currentLevel, int currentExp, int addExp = 1, int maxLevel = 20)
    {
        var level = Math.Max(1, currentLevel);
        if (level >= maxLevel) return (maxLevel, 0, false);
        var exp = Math.Max(0, currentExp) + addExp;
        var leveledUp = false;
        while (level < maxLevel && exp >= ExpForNextLevel(level))
        {
            exp -= ExpForNextLevel(level);
            level++;
            leveledUp = true;
        }
        if (level >= maxLevel) exp = 0;
        return (level, exp, leveledUp);
    }

    /// <summary>按主标签求并集。非法、重复或当前无成员的选择返回 null，不回退至全池。</summary>
    public static IReadOnlyList<string>? ResolveAwakeningPool(IReadOnlyList<string> mainTagIds)
    {
        if (mainTagIds.Count == 0) return AllTraitIds;
        var selected = new HashSet<string>(StringComparer.Ordinal);
        foreach (var tagId in mainTagIds)
            if (!ActiveMainTagIds.Contains(tagId) || !selected.Add(tagId)) return null;
        return AllTraits.Values.Where(trait => trait.MainTagIds.Any(selected.Contains))
            .Select(trait => trait.Id).ToArray();
    }

    /// <summary>
    /// 计算指定境界等级的角色特质点数容量上限（总纲 §7.12.1）：
    /// 初始 5 点 + 每小境界 1 点 + 每境界阶段额外 1 点 + 每大境界额外 1 点。
    /// </summary>
    public static int CalculateCapacity(int realmLevel)
    {
        if (realmLevel < 1) return 0;
        var pts = 5; // 初始底座 5 点
        pts += realmLevel - 1; // 每升一个小境界 +1 点

        // 凡俗期阶段晋级：武(1~6), 玄(7~12), 天(13~18)
        if (realmLevel >= 7) pts++;
        if (realmLevel >= 13) pts++;

        // 修真期阶段晋级：Lv 19 起，每 12 级一个大境界（初/中/后/极）
        if (realmLevel >= 19)
        {
            var cultLevel = realmLevel - 18;
            var majorIndex = (cultLevel - 1) / 12;
            var layerInMajor = (cultLevel - 1) % 12 + 1;

            // 过去已完整渡过的大境界阶段（每个大境界 4 阶段）
            pts += majorIndex * 4;

            // 当前大境界阶段
            if (layerInMajor >= 1) pts++;
            if (layerInMajor >= 4) pts++;
            if (layerInMajor >= 7) pts++;
            if (layerInMajor >= 10) pts++;

            // 飞升（Lv 127）额外阶段
            if (realmLevel >= 127) pts++;
        }

        // 大境界突破奖励（凡俗→练气、练气→筑基……）
        if (realmLevel >= 19)
        {
            var majorBreaks = (realmLevel - 19) / 12 + 1;
            pts += majorBreaks;
            if (realmLevel >= 127) pts++;
        }

        return pts;
    }

    /// <summary>
    /// 计算包含金丹「鸿钧」道途额外特质点数的总特质点数容量上限（总纲 §3.2.5 / §7.12.1）。
    /// 未激活鸿钧道途时退化为 <see cref="CalculateCapacity(int)"/>。
    /// </summary>
    public static int CalculateCapacity(int realmLevel, string? activeJindanPathId, int activeJindanGrade)
        => CalculateCapacity(realmLevel)
            + Domain.Player.JindanRules.ResolveExtraTraitCapacity(activeJindanPathId, activeJindanGrade);

    /// <summary>
    /// 计算指定特质 ID 集合的总特质点数消耗。
    /// </summary>
    public static int TotalCost(IEnumerable<string>? traitIds)
    {
        if (traitIds is null) return 0;
        var total = 0;
        foreach (var id in traitIds)
        {
            if (AllTraits.TryGetValue(id, out var def))
                total += def.Cost;
        }
        return total;
    }

    /// <summary>
    /// 汇总结算特质属性百分比加成与点数通道加成（基础无等级口径，等效全特质 1 级）。
    /// </summary>
    public static void AccumulateModifiers(IReadOnlyList<string>? traitIds, Dictionary<string, double> statRatios, Dictionary<string, double> points)
        => AccumulateModifiers(traitIds, null, statRatios, points);

    /// <summary>
    /// 汇总结算特质属性百分比加成与点数通道加成（支持特质等级每级 5% 线性成长，双刃剑惩罚锁定不变）。
    /// </summary>
    public static void AccumulateModifiers(IReadOnlyList<string>? traitIds, IReadOnlyDictionary<string, int>? traitLevels, Dictionary<string, double> statRatios, Dictionary<string, double> points)
    {
        if (traitIds is null || traitIds.Count == 0) return;
        for (var i = 0; i < traitIds.Count; i++)
        {
            var id = traitIds[i];
            if (!AllTraits.TryGetValue(id, out var def)) continue;

            var level = traitLevels is not null && traitLevels.TryGetValue(id, out var lv) ? Math.Max(1, lv) : 1;
            var scale = 1.0 + 0.05 * (level - 1);

            if (def.StatRatios is not null)
            {
                foreach (var (k, v) in def.StatRatios)
                {
                    // 正向属性每级成长 5%，负向副作用惩罚锁定不变
                    var finalV = v > 0 ? v * scale : v;
                    statRatios[k] = statRatios.GetValueOrDefault(k) + finalV;
                }
            }

            if (def.Points is not null)
            {
                foreach (var (k, v) in def.Points)
                {
                    // 力微饭否受击仇恨或正向点数提升 5%/级，负面惩罚锁定不变
                    var finalV = string.Equals(k, "threatOnTakenPoints", StringComparison.Ordinal) || v > 0
                        ? v * scale
                        : v;
                    points[k] = points.GetValueOrDefault(k) + finalV;
                }
            }
        }
    }

    /// <summary>特质 → 受击涨威胁点数折算：由属性解析汇入 <see cref="CombatEffectProfile"/> 通道。</summary>
    public static double ThreatOnTakenPoints(IReadOnlyList<string>? traits, IReadOnlyDictionary<string, int>? traitLevels = null)
    {
        if (!ContainsTrait(traits, ThreatOnTakenTraitId)) return 0;
        var level = traitLevels is not null && traitLevels.TryGetValue(ThreatOnTakenTraitId, out var lv) ? Math.Max(1, lv) : 1;
        return ThreatOnTakenTraitPoints * (1.0 + 0.05 * (level - 1));
    }

    /// <summary>特质 → 开战 Buff 授予：遭遇创建时对每个单位按其面板 Traits 生效（隐身时长支持等级成长）。</summary>
    public static void ApplyBattleStartTraits(CombatantState unit, IReadOnlyDictionary<string, int>? traitLevels = null)
    {
        if (ContainsTrait(unit.Stats.Traits, FirstSightTraitId)) GrantFirstSight(unit);
        if (ContainsTrait(unit.Stats.Traits, HasteTraitId)) GrantHaste(unit);
        if (ContainsTrait(unit.Stats.Traits, UnseenTraitId)) GrantUnseen(unit, traitLevels);
    }

    internal static void GrantFirstSight(CombatantState unit)
        => unit.AddBuff(new CombatBuffState("buff.chujian", 2, Name: "初见", ResetOnWave: true,
            Effects: [new(BuffEffectChannel.EvasionPostRatio, 6 * LevelScale(unit, FirstSightTraitId))]));

    internal static void GrantHaste(CombatantState unit)
        => unit.AddBuff(new CombatBuffState("buff.yusuzebuda", BattleLifetimeSeconds, Name: "欲速则不达", ResetOnWave: true,
            Effects: [new(BuffEffectChannel.ActionSpeedPoints, 100 * LevelScale(unit, HasteTraitId)),
                new(BuffEffectChannel.DamageBonusPoints, -100), new(BuffEffectChannel.HealingBonusPoints, -100)]));

    internal static void GrantUnseen(CombatantState unit, IReadOnlyDictionary<string, int>? traitLevels = null)
    {
        traitLevels ??= unit.Stats.TraitLevels;
        var level = traitLevels is not null && traitLevels.TryGetValue(UnseenTraitId, out var lv) ? Math.Max(1, lv) : 1;
        var duration = UnseenBuffDurationSeconds * (1.0 + 0.05 * (level - 1));
        var existing = unit.Buffs.FirstOrDefault(b => b.BuffId == UnseenBuffId);
        unit.SetBuff(new CombatBuffState(UnseenBuffId, MergeBuffExpiry(existing?.ExpiresAtSeconds, duration),
            Name: "隐身", ResetOnWave: true,
            Effects: [new BuffEffect(BuffEffectChannel.ThreatPoints, -100)]));
    }

    /// <summary>特质正向数值的统一等级成长。</summary>
    public static double LevelScale(CombatantState unit, string traitId)
        => 1 + 0.05 * (Math.Max(1, unit.Stats.TraitLevels?.GetValueOrDefault(traitId) ?? 1) - 1);

    /// <summary>按 Ordinal 序判断特质 ID 列表中是否包含指定特质（空列表返回 false）。</summary>
    public static bool ContainsTrait(IReadOnlyList<string>? traits, string traitId)
    {
        if (traits is null) return false;
        for (var i = 0; i < traits.Count; i++)
            if (string.Equals(traits[i], traitId, StringComparison.Ordinal)) return true;
        return false;
    }

    private static ReadOnlyDictionary<string, TraitDefinition> RegisterAllTraits()
    {
        var dict = new Dictionary<string, TraitDefinition>(StringComparer.Ordinal);
        void Add(TraitDefinition trait)
        {
            if (!ValidTags(trait.MainTagIds, MainTagIds.Contains)
                || !ValidTags(trait.SecondaryTagIds, SecondaryTagNames.ContainsKey))
                throw new InvalidOperationException($"特质 {trait.Id} 必须声明非空、已知且不重复的主、副标签。");
            dict.Add(trait.Id, trait with
            {
                MainTagIds = Array.AsReadOnly(trait.MainTagIds.ToArray()),
                SecondaryTagIds = Array.AsReadOnly(trait.SecondaryTagIds.ToArray()),
            });
        }

        static bool ValidTags(IReadOnlyList<string> tags, Func<string, bool> isKnown) =>
            tags.Count > 0 && tags.All(isKnown) && tags.Distinct(StringComparer.Ordinal).Count() == tags.Count;

        // 表内物攻与术攻为品阶配平后减半的实际值，其余属性保留配平值。
        // ==================== Q1 凡品 (白) · 消耗 2 点 ====================
        Add(new("trait.tianshengmanli", "天生蛮力", 1, 2, [Physical], ["physical-attack"],
            StatRatios: new Dictionary<string, double>(StringComparer.Ordinal) { ["physicalAttack"] = 0.05 },
            Description: "骨壮筋强撼岳峦。物理攻击提升 5%"));
        Add(new("trait.qiganchongying", "气感充盈", 1, 2, [Spell], ["spell-attack"],
            StatRatios: new Dictionary<string, double>(StringComparer.Ordinal) { ["spellAttack"] = 0.05 },
            Description: "灵机微动感清微。术法攻击提升 5%"));
        Add(new("trait.jinqiangguijan", "筋强骨健", 1, 2, [Survival], ["max-hitpoints"],
            StatRatios: new Dictionary<string, double>(StringComparer.Ordinal) { ["maxHitpoints"] = 0.12 },
            Description: "气血充盈根基厚。最大生命提升 12%"));
        Add(new("trait.jingluoweitong", "经络微通", 1, 2, [Survival], ["max-manapoints"],
            StatRatios: new Dictionary<string, double>(StringComparer.Ordinal) { ["maxManapoints"] = 0.15 },
            Description: "百脉舒张蕴流泉。最大灵力提升 15%"));
        Add(new("trait.tiepihoujian", "铁皮厚茧", 1, 2, [Survival], ["armor"],
            StatRatios: new Dictionary<string, double>(StringComparer.Ordinal) { ["physicalArmor"] = 0.12 },
            Description: "肌若坚韧抗锋芒。物理护甲提升 12%"));
        Add(new("trait.bihankangre", "避寒抗热", 1, 2, [Survival], ["resistance"],
            StatRatios: new Dictionary<string, double>(StringComparer.Ordinal) { ["spellResistance"] = 0.12 },
            Description: "万毒难侵避水火。法术抗性提升 12%"));
        Add(new("trait.qinglingxiaobu", "轻灵小步", 1, 2, [Survival], ["evasion", "accuracy"],
            StatRatios: new Dictionary<string, double>(StringComparer.Ordinal) { ["evasion"] = 0.08, ["accuracy"] = 0.08 },
            Description: "足踏轻风移寸影。闪避与命中各提升 8%"));

        // ==================== Q2 黄品 (绿) · 消耗 5 点 ====================
        Add(new("trait.tianshengjiangu", "天生剑骨", 2, 5, [Physical], ["physical-attack", "critical"],
            StatRatios: new Dictionary<string, double>(StringComparer.Ordinal) { ["physicalAttack"] = 0.125, ["criticalChance"] = 0.15 },
            Description: "骨若青锋藏绝壁。物理攻击提升 12.5%、暴击提升 15%"));
        Add(new("trait.xuanyinlingqiao", "玄阴灵窍", 2, 5, [Spell], ["spell-attack", "max-manapoints"],
            StatRatios: new Dictionary<string, double>(StringComparer.Ordinal) { ["spellAttack"] = 0.125, ["maxManapoints"] = 0.20 },
            Description: "窍引玄阴涵浩渺。术法攻击提升 12.5%、最大灵力提升 20%"));
        Add(new("trait.tongjiaotiezhu", "铜浇铁铸", 2, 5, [Survival], ["max-hitpoints", "armor"],
            StatRatios: new Dictionary<string, double>(StringComparer.Ordinal) { ["maxHitpoints"] = 0.22, ["physicalArmor"] = 0.22 },
            Description: "身铸精铜百劫牢。最大生命与物理护甲各提升 22%"));
        Add(new("trait.daoxinanhe", "道心安和", 2, 5, [Survival], ["resistance", "critical-avoidance"],
            StatRatios: new Dictionary<string, double>(StringComparer.Ordinal) { ["spellResistance"] = 0.22, ["criticalAvoidance"] = 0.20 },
            Description: "心沉似水不惊澜。法术抗性提升 22%、免爆提升 20%"));
        Add(new("trait.fengxingbu", "风行步", 2, 5, [Survival], ["evasion", "parry"],
            StatRatios: new Dictionary<string, double>(StringComparer.Ordinal) { ["evasion"] = 0.25, ["parry"] = 0.20 },
            Description: "身化游风捕不捉。闪避提升 25%、拆招提升 20%"));
        Add(new("trait.ningshenfayan", "凝神法眼", 2, 5, [Physical, Spell], ["accuracy", "break"],
            StatRatios: new Dictionary<string, double>(StringComparer.Ordinal) { ["accuracy"] = 0.25, ["break"] = 0.20 },
            Description: "慧眼如炬破微芒。命中提升 25%、破招提升 20%"));
        Add(new("trait.tunamianchang", "吐纳绵长", 2, 5, [Survival], ["hitpoints-regen", "manapoints-regen"],
            StatRatios: new Dictionary<string, double>(StringComparer.Ordinal) { ["hitpointRegen"] = 0.30, ["manapointRegen"] = 0.30 },
            Description: "呼吸绵绵归造化。生命自动回复与灵力自动回复各提升 30%"));

        // ==================== Q3 玄品 (蓝) · 消耗 10 点 ====================
        Add(new("trait.chunyangzhenmai", "纯阳真脉", 3, 10, [Physical], ["physical-attack", "break"],
            StatRatios: new Dictionary<string, double>(StringComparer.Ordinal) { ["physicalAttack"] = 0.275, ["break"] = 0.30 },
            Description: "纯阳炽烈焚百邪。物理攻击提升 27.5%、破招提升 30%"));
        Add(new("trait.taiyinfahun", "太阴法魂", 3, 10, [Spell], ["spell-attack", "critical"],
            StatRatios: new Dictionary<string, double>(StringComparer.Ordinal) { ["spellAttack"] = 0.275, ["criticalChance"] = 0.30 },
            Description: "寒月凝魂照太虚。术法攻击提升 27.5%、暴击提升 30%"));
        Add(new("trait.panshijingang", "磐石金刚", 3, 10, [Survival], ["max-hitpoints", "armor", "resistance"],
            StatRatios: new Dictionary<string, double>(StringComparer.Ordinal) { ["maxHitpoints"] = 0.40, ["physicalArmor"] = 0.40, ["spellResistance"] = 0.35 },
            Description: "擎天巨岳立玄黄。最大生命与物理护甲各提升 40%、法术抗性提升 35%"));
        Add(new("trait.taxuewuying", "踏雪无影", 3, 10, [Survival], ["evasion", "parry", "accuracy"],
            StatRatios: new Dictionary<string, double>(StringComparer.Ordinal) { ["evasion"] = 0.45, ["parry"] = 0.35, ["accuracy"] = 0.25 },
            Description: "踏雪无痕踏月行。闪避提升 45%、拆招提升 35%、命中提升 25%"));
        Add(new("trait.shengjiyongdong", "生机涌动", 3, 10, [Survival], ["max-hitpoints", "hitpoints-regen", "manapoints-regen"],
            StatRatios: new Dictionary<string, double>(StringComparer.Ordinal) { ["maxHitpoints"] = 0.35, ["hitpointRegen"] = 0.65, ["manapointRegen"] = 0.65 },
            Description: "春风化雨润灵根。最大生命提升 35%、生命自动回复与灵力自动回复各提升 65%"));

        // ==================== Q4 地品 (紫) · 消耗 15 点 ====================
        Add(new("trait.houtukunyushen", "厚土坤舆身", 4, 15, [Survival], ["max-hitpoints", "armor", "resistance", "cost"],
            StatRatios: new Dictionary<string, double>(StringComparer.Ordinal) { ["physicalArmor"] = 0.70, ["spellResistance"] = 0.70, ["maxHitpoints"] = 0.55, ["physicalAttack"] = -30.0 / 85, ["spellAttack"] = -30.0 / 85 },
            Description: "坤舆厚德载千钧。物理护甲与法术抗性各提升 70%、最大生命提升 55%、物理攻击与术法攻击各降低 26.09%"));
        Add(new("trait.lieyangkuangzhangu", "烈阳狂战骨", 4, 15, [Physical], ["physical-attack", "critical", "break", "cost"],
            StatRatios: new Dictionary<string, double>(StringComparer.Ordinal) { ["physicalAttack"] = 0.425, ["criticalChance"] = 0.35, ["break"] = 0.35, ["maxHitpoints"] = -0.15 },
            Description: "烈阳燃尽生与死。物理攻击提升 42.5%、暴击与破招各提升 35%、最大生命降低 15%"));
        Add(new("trait.minghaishihunti", "冥海噬魂体", 4, 15, [Spell], ["spell-attack", "max-manapoints", "critical", "cost"],
            StatRatios: new Dictionary<string, double>(StringComparer.Ordinal) { ["spellAttack"] = 0.425, ["maxManapoints"] = 0.50, ["criticalChance"] = 0.30, ["physicalArmor"] = -0.20 },
            Description: "冥海无涯纳万川。术法攻击提升 42.5%、最大灵力提升 50%、暴击提升 30%、物理护甲降低 20%"));
        Add(new("trait.kurongchangqingjue", "枯荣长青诀", 4, 15, [Survival], ["max-hitpoints", "hitpoints-regen", "manapoints-regen", "cost"],
            StatRatios: new Dictionary<string, double>(StringComparer.Ordinal) { ["hitpointRegen"] = 1.10, ["manapointRegen"] = 1.10, ["maxHitpoints"] = 0.50 },
            Points: new Dictionary<string, double>(StringComparer.Ordinal) { ["totalDamageBonusPoints"] = -15 },
            Description: "一枯一荣皆生机。生命自动回复与灵力自动回复各提升 110%、最大生命提升 50%、增伤降低 13.04%"));

        // ==================== Q5 天品 (金) · 消耗 20 点 ====================
        Add(new("trait.yaodutongyuan", "药毒同源", 5, 20, [Survival], ["max-hitpoints", "hitpoints-regen", "manapoints-regen", "cost"],
            StatRatios: new Dictionary<string, double>(StringComparer.Ordinal) { ["hitpointRegen"] = 1.60, ["manapointRegen"] = 1.60, ["maxHitpoints"] = 0.75 },
            Points: new Dictionary<string, double>(StringComparer.Ordinal) { ["totalDamageBonusPoints"] = -25 },
            Description: "药毒归一逆生死。生命自动回复与灵力自动回复各提升 160%、最大生命提升 75%、增伤降低 20%"));
        Add(new("trait.wanjianguiyi", "万剑归一", 5, 20, [Physical], ["physical-attack", "critical", "break", "cost"],
            StatRatios: new Dictionary<string, double>(StringComparer.Ordinal) { ["physicalAttack"] = 0.6, ["criticalChance"] = 0.50, ["break"] = 0.45, ["maxHitpoints"] = -0.25 },
            Points: new Dictionary<string, double>(StringComparer.Ordinal) { ["physicalDamageReductionPoints"] = -15, ["spellDamageReductionPoints"] = -15 },
            Description: "绝意一剑无死生。物理攻击提升 60%、暴击提升 50%、破招提升 45%、最大生命降低 25%、受到的物理与术法伤害增加 15%"));
        Add(new("trait.jiuyoushiling", "九幽噬灵", 5, 20, [Spell], ["spell-attack", "max-manapoints", "critical", "cost"],
            StatRatios: new Dictionary<string, double>(StringComparer.Ordinal) { ["spellAttack"] = 0.6, ["maxManapoints"] = 0.75, ["criticalChance"] = 0.40, ["physicalArmor"] = -0.30, ["evasion"] = -0.25 },
            Description: "九幽吞噬逆天穹。术法攻击提升 60%、最大灵力提升 75%、暴击提升 40%、物理护甲降低 30%、闪避降低 25%"));
        Add(new("trait.budongmingwang", "不动明王", 5, 20, [Survival], ["max-hitpoints", "armor", "resistance", "cost"],
            StatRatios: new Dictionary<string, double>(StringComparer.Ordinal) { ["physicalArmor"] = 1.10, ["spellResistance"] = 1.10, ["maxHitpoints"] = 0.85, ["physicalAttack"] = -60.0 / 70, ["spellAttack"] = -60.0 / 70 },
            Description: "明王镇世不动尊。物理护甲与法术抗性各提升 110%、最大生命提升 85%、物理攻击与术法攻击各降低 46.15%"));
        Add(new("trait.tianshekuanggu", "天煞狂骨", 5, 20, [Physical, Spell], ["physical-attack", "spell-attack", "critical", "cost"],
            StatRatios: new Dictionary<string, double>(StringComparer.Ordinal) { ["physicalAttack"] = 0.45, ["spellAttack"] = 0.45, ["criticalChance"] = 0.60, ["hitpointRegen"] = -0.50, ["criticalAvoidance"] = -0.25 },
            Description: "天煞孤星命入骨。物理攻击与术法攻击各提升 45%、暴击提升 60%、生命自动回复降低 50%、免爆降低 25%"));

        // ==================== 机制特质 · 单项消耗 ====================
        Add(new(UnseenTraitId, "看不到我", 3, 8, [Survival], ["battle-start", "invisibility", "threat"],
            Description: "身遁虚无匿形迹。开战后获得「隐身」，持续 10 秒：自身有效威胁归零，敌方几乎不再将你选为攻击目标"));
        Add(new(ThreatOnTakenTraitId, "力微饭否", 3, 8, [Survival], ["receiving-hit", "threat"],
            Points: new Dictionary<string, double>(StringComparer.Ordinal) { ["threatOnTakenPoints"] = ThreatOnTakenTraitPoints },
            Description: "不动如山撼未动。受到伤害时，按该次攻击原始伤害（减免前）的 100% 累积自身威胁"));
        Add(new(FirstSightTraitId, "初见", 3, 8, [Survival], ["battle-start", "evasion"], Description: "惊鸿一瞥占先机。开战后闪避提升 600%，持续 2 秒"));
        Add(new(HasteTraitId, "欲速则不达", 4, 10, [Mishu], ["action-speed", "kill-limit", "cost"], Description: "疾行易蹶，躁进难终。开战常驻：行动速度提升 100%，增伤与治疗增幅各降低 50%（惩罚不随等级成长）；攻击无法击杀生命值大于 1 的目标，至多将其气血压至 1"));
        Add(new(OutnumberedTraitId, "我要打十个", 4, 12, [Mishu], ["multiple-enemies", "damage-bonus", "damage-reduction"], Description: "一夫当关，万夫莫开。敌方存活单位超过 1 名时，每超出 1 名，自身增伤提升 10%、免伤提升 9.09%"));
        Add(new(DuelKingTraitId, "单挑王", 5, 16, [Mishu], ["duel", "damage-bonus", "damage-reduction", "critical-damage", "action-speed"], Description: "孤锋所向，舍我其谁。双方各仅剩 1 名存活单位时，自身增伤提升 20%、免伤提升 16.67%、暴击伤害提升 20%、行动速度提升 20%"));
        Add(new(XuyiTraitId, "蓄意", 6, 25, [Mishu], ["receiving-hit", "xushi", "stacking", "true-damage", "splash"], Description: "蓄锐千重，一发千钧。受到的实际伤害按 100% 积为「蓄意」层数（向下取整）；自身攻击命中时，若层数超过最大生命，消耗全部层数爆发：对主目标造成等同层数的真实伤害，对其余敌方单位各造成等同层数威力的物理伤害，爆发不重新积蓄"));
        Add(new(RanhunTraitId, "燃魂", 5, 16, [Mishu], ["fire", "burn", "damage-over-time", "stacking"], Description: "焚魂煮血，星火燎原。造成的直接火属性伤害按实际伤害的 2% 为目标施加「燃烧」（向下取整，至少 1 层）：每层每秒造成 1 点火属性术法威力伤害，持续 5 秒，叠层刷新持续时间"));
        Add(new(JianyuxinTraitId, "剑与心", 5, 12, [Survival], ["yixing", "threat", "skill", "physical-attack", "spell-attack"],
            StatRatios: new Dictionary<string, double>(StringComparer.Ordinal) { ["physicalAttack"] = 0.05, ["spellAttack"] = 0.05 },
            Description: "剑随意动，心御其锋。拥有「移形」时，伤害型技能的主要目标无视威胁随机选取。物理攻击与术法攻击各提升 5%"));
        Add(new(ShiyingZhuangjiaTraitId, "适应装甲", 5, 12, [Survival], ["armor", "resistance", "damage-reduction", "receiving-hit"],
            Description: "法抗转为护甲，术法减伤和固定术法减免转为对应物理减免。初始转化率 100%，每级提高 5 个百分点。受到的术法伤害全部转为物理伤害，五行不变。"));
        Add(new(HuoshenTraitId, "火神", 5, 12, [Mishu], ["fire", "element-conversion", "damage-bonus"],
            Points: new Dictionary<string, double>(StringComparer.Ordinal) { ["fireDamageBonusPoints"] = 10 },
            Description: "火焰尊主，万法归炎。自身造成的所有伤害转为火属性（保留物理、术法与真实伤害类别）。火属性增伤提升 10%"));
        Add(new(ZhenfadashiTraitId, "阵法大师", 5, 16, [Qimen], ["formation", "damage-bonus", "cost"],
            Points: new Dictionary<string, double>(StringComparer.Ordinal)
            {
                ["formationDamageBonusPoints"] = 200,
                ["skillBonusPoints"] = -500,
                ["basicAttackBonusPoints"] = -500
            },
            Description: "阵眼通玄御万象。阵法增伤提升 200%、技能增幅与普攻增幅各降低 83.33%"));
        Add(new(FufajiTraitId, "符法·疾", 5, 16, [Qimen], ["talisman", "cooldown-speed", "cost"],
            Points: new Dictionary<string, double>(StringComparer.Ordinal)
            {
                ["skillBonusPoints"] = -500,
                ["basicAttackBonusPoints"] = -500
            },
            Description: "疾书神符若惊电。符箓冷却时间缩短 80%，符箓灵力消耗变为 400%（不随等级成长）。技能增幅与普攻增幅各降低 83.33%"));
        Add(new(FufapozhenTraitId, "符法·破阵", 4, 12, [Qimen], ["talisman", "critical", "critical-damage"],
            StatRatios: new Dictionary<string, double>(StringComparer.Ordinal) { ["criticalChance"] = 0.10 },
            Points: new Dictionary<string, double>(StringComparer.Ordinal) { ["criticalDamageBonusPoints"] = 10 },
            Description: "符芒破阵贯玄关。符箓造成的伤害可触发暴击。暴击提升 10%、暴击伤害提升 10%"));
        Add(new(FufatiangangTraitId, "符法·天罡", 3, 8, [Qimen], ["talisman", "damage-bonus"],
            Points: new Dictionary<string, double>(StringComparer.Ordinal) { ["talismanDamageBonusPoints"] = 30 },
            Description: "天罡凝笔镇邪祟。符箓增伤提升 30%"));
        Add(new(FufatianmingTraitId, "符法·天命", 5, 16, [Qimen], ["talisman", "slot-change", "damage-bonus"],
            Points: new Dictionary<string, double>(StringComparer.Ordinal) { ["talismanDamageBonusPoints"] = 10 },
            Description: "符应天命化神通。主动术法槽位可装配符箓（全栏同名互斥、无吟唱瞬发）。符箓增伤提升 10%"));
        Add(new(YangjianshuTraitId, "养剑术", 5, 16, [Physical], ["physical-attack", "critical", "critical-damage", "xushi", "stacking"],
            Description: "匣中养剑蓄绝锋。战斗中每 1 秒未造成直接伤害即获得 1 层「剑意」（持续 10 秒，叠层刷新）：每层使物理攻击提升 30%、暴击提升 30%、暴击伤害提升 30%；造成直接伤害后散去全部剑意"));
        Add(new(CangfengTraitId, "藏锋", 4, 8, [Mishu], ["skill", "no-basic-attack", "cost"],
            Points: new Dictionary<string, double>(StringComparer.Ordinal) { ["skillBonusPoints"] = 10 },
            Description: "敛锷藏锋待天时。战斗中不再施展普通攻击。技能增幅提升 10%"));
        Add(new(XueqihuadunTraitId, "血气化盾", 6, 20, [Survival], ["battle-start", "shield", "receiving-hit", "wave-end-healing", "cost"],
            Description: "燃血凝罡铸坚壁。开战及战斗中每 5 秒，将当前气血超出 20% 最大生命的部分视作受击伤害扣除（计入受击反应），并按 100% 转化为战内永久护盾；每波战斗结束时，剩余护盾等量转化为治疗（不受治疗增幅加成）"));
        Add(new(ShanshenbuTraitId, "闪身步", 5, 15, [Survival], ["evasion", "yixing"],
            Description: "足踏虚空避寒芒。闪避攻击时获得 1 层「移形」（持续 5 秒），每 3 秒最多触发一次（随特质等级反比例缩短，20 级缩至 1.5 秒）"));

        // ==================== 技艺特质（主标签：technique） ====================
        Add(new(XunhuoTraitId, "循火", 1, 2, [Technique], ["alchemy", "technique-speed"],
            Description: "文武火候了然于胸。炼丹速度提升 10%"));
        Add(new(TingchuiTraitId, "听锤", 1, 2, [Technique], ["forging", "technique-speed"],
            Description: "闻铁辨音落锤不虚。炼器速度提升 10%"));
        Add(new(WenhaoTraitId, "稳毫", 1, 2, [Technique], ["talisman", "technique-speed"],
            Description: "悬腕落墨一气呵成。符箓速度提升 10%"));
        Add(new(BianzhenTraitId, "辨阵", 1, 2, [Technique], ["formation", "technique-speed"],
            Description: "眼观八门阵纹自明。阵法速度提升 10%"));
        Add(new(ShicaoTraitId, "识草", 1, 2, [Technique], ["gathering", "technique-speed"],
            Description: "穿林识药顺手采撷。采集速度提升 10%"));
        Add(new(XunkuangTraitId, "寻矿", 1, 2, [Technique], ["mining", "technique-speed"],
            Description: "寻脉辨石下镐有神。挖掘速度提升 10%"));
        Add(new(WencuiTraitId, "稳淬", 1, 2, [Technique], ["enhancement", "technique-speed"],
            Description: "真火稳淬凝而不散。秘法速度提升 10%"));
        Add(new(LuhuochunshuTraitId, "炉火纯熟", 2, 5, [Technique], ["alchemy", "forging", "technique-speed"],
            Description: "丹炉器鼎一脉相通。炼丹与炼器速度提升 27.5%"));
        Add(new(FuzhentongxiuTraitId, "符阵同修", 2, 5, [Technique], ["talisman", "formation", "technique-speed"],
            Description: "符纹阵眼互参互融。符箓与阵法速度提升 27.5%"));
        Add(new(ShanyeshuluTraitId, "山野熟路", 2, 5, [Technique], ["gathering", "mining", "technique-speed"],
            Description: "踏遍青山采掘如风。采集与挖掘速度提升 27.5%"));
        Add(new(BaigongxianshuTraitId, "百工娴熟", 3, 10, [Technique], ["crafting", "technique-speed"],
            Description: "百工巧艺熟极生巧。炼丹、炼器、符箓与阵法制造速度提升 65%"));
        Add(new(WenguzhixinTraitId, "温故知新", 3, 10, [Technique], ["technique-exp"],
            Description: "温习旧艺每有新得。七项技艺经验与伴生底蕴与感悟获取提升 40%（不增加六维经验）"));
        Add(new(BaiyitongmingTraitId, "百艺通明", 4, 15, [Technique], ["technique-speed"],
            Description: "触类旁通万艺皆明。全部七项技艺速度提升 105%"));
        Add(new(SlowCraftTraitId, "慢工出细活", 4, 12, [Technique], ["crafting", "extra-output", "cost"],
            Description: "慢火细琢方成上品。炼丹、炼器、符箓与阵法制造（不含消耗感悟配方）最终耗时变为 3 倍（锁定），期望成品数量提升 20%（整数必得、小数为额外产出 1 件的概率）；与「流水线」互斥"));
        Add(new(PipelineTraitId, "流水线", 5, 16, [Technique], ["crafting", "technique-speed", "cost"],
            Description: "分工疾造日成千器。炼丹、炼器、符箓与阵法制造速度提升 200%，但制造不再获得任何感悟（技艺经验、伴生底蕴与感悟、六维经验与修为归零，锁定）；与「慢工出细活」互斥"));
        Add(new(MachineGodBlessingTraitId, "万机之神的赐福", 6, 20, [Technique], ["enhancement", "cost"],
            Description: "机枢垂恩，巧夺天工。装备强化灵石消耗翻倍（锁定）；有保护强化失败时有 10% 概率（锁定）消耗 3 倍保护材料保留等级不掉级（余量不足则回退普通保护）；强化成功时有 1% 概率改为直接提升 2 级（受 +20 上限截断）"));
        Add(new(ShengjiZhanfangTraitId, "生机绽放", 6, 20, [Spell], ["direct-healing", "stacking", "damage-conversion"],
            Description: "枯荣一脉，春生亦可夺生。自身造成的全部直接治疗（主动直疗功法、战斗瞬回丹药与血气化盾波末治疗，含满血溢出）按 100% 积为「生机绽放」层数（向下取整，同场跨波保留，阵亡或结束行动清空）；开战后每秒消耗全部层数，对全体存活敌方造成等额术法威力伤害（不暴击、不吃技能增幅，受常规术法/元素/总增减伤与火神转火影响）"));
        Add(new(WoBuDaoLeTraitId, "我不导了", 5, 15, [Mishu], ["action-speed", "cooldown-speed", "cost"],
            Description: "有基础冷却的主动功法行动速度提升 500%，冷却速度降低 100 点（惩罚不随等级提升）。与「别停止引导」互斥"));
        Add(new(BieTingzhiYindaoTraitId, "别停止引导", 5, 15, [Mishu], ["action-speed", "cooldown-speed", "cost"],
            Description: "战斗行动速度降低 200%，主动功法冷却速度提升 200%。两项都随等级提升；与「我不导了」互斥"));
        Add(new(DaoguanZhiwangTraitId, "导管之王", 5, 15, [Mishu], ["casting", "damage-bonus"],
            Description: "按动作原始吟唱时间直接增伤，每秒提升 10%。引导按原始整段时长计算，每跳同享加成"));
        Add(new(ZhenzhengDeZhandouTraitId, "真正的战斗", 5, 10, [Mishu], ["challenge", "combat-cultivation"],
            Description: "单人对妖兽时，敌人气血上限变为 4 倍，击杀这些妖兽所得修为提升 100%。不增加掉落与秘境通关奖励"));
        Add(new(ShenhuaWuyueTraitId, "身化五岳", 6, 20, [Survival], ["armor", "max-hitpoints", "max-manapoints", "physical-attack", "spell-attack", "cost"],
            Description: "物理攻击与术法攻击归零，按 100% 转为护甲。最大生命和最大灵力各减半，扣除部分分别按 20% 和 10% 转为护甲。每级额外获得初始转入量的 5%。"));
        Add(new(QingtianZhinuTraitId, "擎天之怒", 6, 25, [Survival], ["receiving-hit", "dual-resistance", "stacking", "basic-attack"],
            Description: "每次被敌人伤及气血或护盾获得 1 层擎天，每层双抗提升 1%，最多 50 层。满层后获得擎天之怒：每次普攻增加 1 层怒，最多 10 层；每层使普攻命中时附加相当于双抗之和 10% 的物理威力。换波或阵亡清空"));
        return new ReadOnlyDictionary<string, TraitDefinition>(dict);
    }
}

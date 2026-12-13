using System.Text.Json;
using Domain.Combat;
using Domain.Common;

namespace Domain.GameData;

/// <summary>
/// 声明式模块化期望基准求解器（TASK-20261213-01 / 总纲 §11.1.4.2）：
/// 读取 <c>expected-attributes.json</c> 中的 <c>baselineModel</c> 配置，按与 <see cref="PlayerAttributeResolver"/>
/// 同源的乘区管线（境界基础 → 六维 + 筑基根基 → 装备 → 特质 → 内功 → 五行灵根 → 常驻 Buff → 动态大境界专属模块数组）
/// 在装载期确定性展开 Lv.1~MaxLevel 全部 12 项基础战斗属性期望基准。
/// 后续新增任何大境界或常驻养成系统，只需在 <c>baselineModel.realmModules</c> 中追加配置条目即可自动生效，无需修改代码。
/// </summary>
public static class ExpectedBaselineResolver
{
    private static readonly double[] DefaultQualityMultipliers = [1.00, 1.15, 1.35, 1.60, 1.90, 2.30, 2.80, 3.50];

    private sealed record TierConfig(
        int Tier,
        double Level,
        double PieceBase,
        int Quality,
        double Enh,
        double LinggenPts,
        double GenjiRatio,
        double InternalPts,
        double BuffPct);

    private sealed record RealmModuleConfig(
        string Id,
        string Name,
        bool Enabled,
        int UnlockLevel,
        string Channel,
        string Curve,
        double StartVal,
        double MaxVal,
        int CapLevel,
        double WeightHp,
        double WeightMp,
        double WeightAtk,
        double WeightDef,
        double WeightDuel);

    private readonly record struct InterpolatedTierParams(
        double PieceBase,
        double QualityMult,
        double Enh,
        double LinggenPts,
        double GenjiRatio,
        double InternalPts,
        double BuffPct);

    private enum StatGroup : byte { Hp, Mp, Atk, Def, Duel }

    private readonly record struct StatSpec(int Index, string WeightKey, StatGroup Group, bool IsDefense);

    private static readonly StatSpec[] Combat12Specs =
    [
        new(0, "hp", StatGroup.Hp, true),
        new(1, "mp", StatGroup.Mp, false),
        new(2, "ad", StatGroup.Atk, false),
        new(3, "ap", StatGroup.Atk, false),
        new(4, "armor", StatGroup.Def, true),
        new(5, "mr", StatGroup.Def, true),
        new(6, "acc", StatGroup.Duel, false),
        new(7, "eva", StatGroup.Duel, true),
        new(8, "crit", StatGroup.Duel, false),
        new(9, "cavoid", StatGroup.Duel, true),
        new(10, "breakPt", StatGroup.Duel, false),
        new(11, "parry", StatGroup.Duel, true),
    ];

    /// <summary>
    /// 基于已缩放的境界基础锚点目录与声明式 <c>baselineModel</c> JSON，确定性求解 1..MaxLevel 的期望玩家面板目录。
    /// 期望面板不建模自然回复列，HpRegen / MpRegen 置 0。
    /// </summary>
    /// <param name="scaledBase">已应用前三后二缩放的境界基础属性目录。</param>
    /// <param name="modelJson"><c>expected-attributes.json</c> 中的 <c>baselineModel</c> 对象节点。</param>
    /// <returns>按 1..MaxLevel 整级排列的期望属性目录。</returns>
    public static BaseAttributeCatalog Resolve(BaseAttributeCatalog scaledBase, JsonElement modelJson)
    {
        ArgumentNullException.ThrowIfNull(scaledBase);
        if (modelJson.ValueKind != JsonValueKind.Object)
            throw new DomainException(DomainErrorCode.InvalidArgument, "baselineModel 配置必须为 JSON 对象。");

        var maxLevel = Math.Max(1, JsonRead.Integer(modelJson, "maxLevel", 127));
        var interpolateTiers = ReadBool(modelJson, "interpolateTiers", true);

        // 读取 12 项综合均衡分布权重，缺省按 1.0 兜底
        var weights = new double[12];
        var weightsSum = 0d;
        var hasProfileWeights = modelJson.TryGetProperty("profileWeights", out var pwEl) && pwEl.ValueKind == JsonValueKind.Object;
        for (var i = 0; i < Combat12Specs.Length; i++)
        {
            var w = hasProfileWeights ? JsonRead.Number(pwEl, Combat12Specs[i].WeightKey, 1.0) : 1.0;
            if (!double.IsFinite(w) || w < 0)
                throw new DomainException(DomainErrorCode.InvalidArgument, $"baselineModel.profileWeights.{Combat12Specs[i].WeightKey} 必须为非负有限数值。");
            weights[i] = w;
            weightsSum += w;
        }
        if (weightsSum <= 0) weightsSum = 1.0;

        // 1. 境界基础模块参数
        var rb = GetObj(modelJson, "realmBase");
        var rbEnabled = ReadBool(rb, "enabled", true);
        var rbPlayerDefMult = ReadNonNeg(rb, "playerDefenseMult", 2.0, "realmBase.playerDefenseMult");
        var rbGlobalMult = ReadNonNeg(rb, "globalMult", 1.0, "realmBase.globalMult");

        // 2. 六维资质模块参数
        var cr = GetObj(modelJson, "coreRoots");
        var crEnabled = ReadBool(cr, "enabled", true);
        var crPtsPerLevel = ReadNonNeg(cr, "pointsPerLevel", 3.0, "coreRoots.pointsPerLevel");
        var crAttainmentPct = ReadNonNeg(cr, "attainmentPct", 100.0, "coreRoots.attainmentPct");
        var crApplyFlat = ReadBool(cr, "applyFlat", true);
        var crApplyRatio = ReadBool(cr, "applyRatio", true);
        var crFlatHp = ReadNonNeg(cr, "flatHpPerPt", 12.0, "coreRoots.flatHpPerPt");
        var crFlatMp = ReadNonNeg(cr, "flatMpPerPt", 7.0, "coreRoots.flatMpPerPt");
        var crFlatDef = ReadNonNeg(cr, "flatDefPerPt", 2.0, "coreRoots.flatDefPerPt");
        var crFlatAp = ReadNonNeg(cr, "flatApPerPt", 2.0, "coreRoots.flatApPerPt");
        var crFlatStd = ReadNonNeg(cr, "flatStdPerPt", 1.0, "coreRoots.flatStdPerPt");
        var crRatioStdPct = ReadNonNeg(cr, "ratioStdPct", 1.0, "coreRoots.ratioStdPct");
        var crRatioApPct = ReadNonNeg(cr, "ratioApPct", 2.0, "coreRoots.ratioApPct");

        // 3. 装备体系模块参数
        var eq = GetObj(modelJson, "equipment");
        var eqEnabled = ReadBool(eq, "enabled", true);
        var eqMode = JsonRead.Text(eq, "mode", "twoStage");
        if (eqMode is not ("twoStage" or "classicPct"))
            throw new DomainException(DomainErrorCode.InvalidArgument, $"baselineModel.equipment.mode 不支持：{eqMode}。");
        var eqEnhanceBase = ReadNonNeg(eq, "enhanceBase", 1.05, "equipment.enhanceBase");
        var eqDefDoubleMult = ReadNonNeg(eq, "defenseDoubleMult", 2.0, "equipment.defenseDoubleMult");
        var eqFlatSharePct = ReadNonNeg(eq, "flatSharePct", 50.0, "equipment.flatSharePct");
        var eqFocusFactor = ReadNonNeg(eq, "focusFactor", 1.0, "equipment.focusFactor");
        var qualityMultipliers = ReadQualityMultipliers(eq);

        // 4. 特质系统模块参数
        var tr = GetObj(modelJson, "traits");
        var trEnabled = ReadBool(tr, "enabled", true);
        var trCombatSpendPct = ReadNonNeg(tr, "combatSpendPct", 70.0, "traits.combatSpendPct");
        var trPctPerPoint = ReadNonNeg(tr, "pctPerTraitPoint", 6.5, "traits.pctPerTraitPoint");
        var trAvgLvStart = ReadNonNeg(tr, "avgLevelStart", 1.0, "traits.avgLevelStart");
        var trAvgLvEnd = ReadNonNeg(tr, "avgLevelEnd", 15.0, "traits.avgLevelEnd");
        var trLvGrowthPct = ReadNonNeg(tr, "levelGrowthPct", 5.0, "traits.levelGrowthPct");
        var trConcMult = ReadNonNeg(tr, "concentrationMult", 1.2, "traits.concentrationMult");

        // 5. 内功心法模块参数
        var ig = GetObj(modelJson, "internal");
        var igEnabled = ReadBool(ig, "enabled", true);
        var igLvStart = ReadNonNeg(ig, "levelStart", 1.0, "internal.levelStart");
        var igLvEnd = ReadNonNeg(ig, "levelEnd", 50.0, "internal.levelEnd");
        var igGrowthPct = ReadNonNeg(ig, "growthPerLevelPct", 5.0, "internal.growthPerLevelPct");
        var igPanelRatioSharePct = ReadNonNeg(ig, "panelRatioSharePct", 0.0, "internal.panelRatioSharePct");

        // 6. 五行灵根模块参数
        var lg = GetObj(modelJson, "linggen");
        var lgEnabled = ReadBool(lg, "enabled", true);
        var lgUnlockLevel = Math.Max(1, JsonRead.Integer(lg, "unlockLevel", 18));
        var lgIndependentMult = ReadBool(lg, "independentMult", true);
        var lgMaxBaseBonusPct = ReadNonNeg(lg, "maxBaseBonusPct", 50.0, "linggen.maxBaseBonusPct");

        // 7. 筑基·根基模块参数
        var gj = GetObj(modelJson, "genji");
        var gjEnabled = ReadBool(gj, "enabled", true);
        var gjUnlockLevel = Math.Max(1, JsonRead.Integer(gj, "unlockLevel", 30));
        var gjInitialCap = Math.Max(0, JsonRead.Integer(gj, "initialCap", 30));
        var gjMinorBonus = Math.Max(0, JsonRead.Integer(gj, "minorBonus", 4));
        var gjPhaseBonus = Math.Max(0, JsonRead.Integer(gj, "phaseBonus", 8));
        var gjMajorBonus = Math.Max(0, JsonRead.Integer(gj, "majorBonus", 20));
        var gjPctPerPoint = ReadNonNeg(gj, "pctPerPoint", 1.0, "genji.pctPerPoint");
        var gjUsePerTierRatio = ReadBool(gj, "usePerTierRatio", false);
        var gjGlobalAttainmentPct = ReadNonNeg(gj, "globalAttainmentPct", 50.0, "genji.globalAttainmentPct");

        // 8. 常驻 Buff 模块参数
        var bf = GetObj(modelJson, "buffs");
        var bfEnabled = ReadBool(bf, "enabled", true);
        var bfScaleMult = ReadNonNeg(bf, "scaleMult", 1.0, "buffs.scaleMult");

        // 9. 等阶表与动态大境界专属模块数组
        var tiers = ParseTiers(modelJson);
        var realmModules = ParseRealmModules(modelJson);

        var anchors = new BaseAttributeAnchor[maxLevel];
        var baseFlat = new double[12];
        var equipFlat = new double[12];
        var equipRatio = new double[12];
        var traitRatio = new double[12];
        var linggenRatio = new double[12];
        var rmBaseFlatAdd = new double[12];
        var rmOuterRatioAdd = new double[12];
        var rmBuffRatioAdd = new double[12];
        var rmIndepMult = new double[12];
        var finalValues = new double[12];

        var lvSpan = Math.Max(1.0, maxLevel - 1.0);

        for (var lv = 1; lv <= maxLevel; lv++)
        {
            var tParams = InterpolateTier(tiers, qualityMultipliers, lv, interpolateTiers, lgUnlockLevel, gjUnlockLevel);
            var baseA = scaledBase.At(lv);

            // 1. 境界基础底座
            baseFlat[0] = rbEnabled ? baseA.Hp * rbGlobalMult : 0;
            baseFlat[1] = rbEnabled ? baseA.Mp * rbGlobalMult : 0;
            baseFlat[2] = rbEnabled ? baseA.Ad * rbGlobalMult : 0;
            baseFlat[3] = rbEnabled ? baseA.Ap * rbGlobalMult : 0;
            baseFlat[4] = rbEnabled ? baseA.Armor * rbGlobalMult * rbPlayerDefMult : 0;
            baseFlat[5] = rbEnabled ? baseA.Mr * rbGlobalMult * rbPlayerDefMult : 0;
            baseFlat[6] = rbEnabled ? baseA.Acc * rbGlobalMult : 0;
            baseFlat[7] = rbEnabled ? baseA.Eva * rbGlobalMult : 0;
            baseFlat[8] = rbEnabled ? baseA.Crit * rbGlobalMult : 0;
            baseFlat[9] = rbEnabled ? baseA.Cavoid * rbGlobalMult : 0;
            baseFlat[10] = rbEnabled ? baseA.BreakPt * rbGlobalMult : 0;
            baseFlat[11] = rbEnabled ? baseA.Parry * rbGlobalMult : 0;

            // 2 + 7. 六维有效点数（含筑基根基与 rootBoostPct 境界模块）
            var rawRootPts = crEnabled ? crPtsPerLevel * lv * (crAttainmentPct / 100.0) : 0.0;
            var genjiCap = gjEnabled ? CalculateGenjiCap(lv, gjUnlockLevel, gjInitialCap, gjMinorBonus, gjPhaseBonus, gjMajorBonus) : 0;
            var genjiRatio = gjUsePerTierRatio
                ? tParams.GenjiRatio
                : (lv >= gjUnlockLevel ? gjGlobalAttainmentPct : 0.0);
            var genjiPts = gjEnabled && lv >= gjUnlockLevel
                ? Math.Floor(genjiCap * (genjiRatio / 100.0) + 0.5)
                : 0.0;
            var genjiBonusPts = genjiPts > 0
                ? Math.Ceiling(rawRootPts * genjiPts * (gjPctPerPoint / 100.0))
                : 0.0;

            var extraRootBoostPct = 0.0;
            for (var m = 0; m < realmModules.Count; m++)
            {
                if (realmModules[m].Channel == "rootBoostPct")
                    extraRootBoostPct += EvalRealmModuleStrength(realmModules[m], lv);
            }
            var extraRootPts = extraRootBoostPct > 0
                ? Math.Ceiling(rawRootPts * extraRootBoostPct / 100.0)
                : 0.0;
            var effRootPts = rawRootPts + genjiBonusPts + extraRootPts;

            // 3. 装备体系
            var enhMult = Math.Pow(eqEnhanceBase, tParams.Enh);
            var totalEquipBudget = eqEnabled ? 6.0 * tParams.PieceBase * tParams.QualityMult * enhMult : 0.0;
            var flatShare = Math.Clamp(eqFlatSharePct / 100.0, 0.0, 1.0);
            var ratioShare = 1.0 - flatShare;

            for (var i = 0; i < 12; i++)
            {
                if (!eqEnabled)
                {
                    equipFlat[i] = 0;
                    equipRatio[i] = 0;
                    continue;
                }
                var defScale = Combat12Specs[i].IsDefense ? eqDefDoubleMult : 1.0;
                if (eqMode == "classicPct")
                {
                    equipFlat[i] = 0;
                    equipRatio[i] = (totalEquipBudget / 1200.0) * defScale;
                }
                else
                {
                    var w = weights[i] / weightsSum;
                    var attrBudget = totalEquipBudget * w * eqFocusFactor;
                    equipFlat[i] = attrBudget * flatShare * defScale;
                    equipRatio[i] = (attrBudget * ratioShare / 100.0) * defScale;
                }
            }

            // 4. 特质系统（复用权威 CombatTraitRules.CalculateCapacity）
            var lvProgress = (lv - 1.0) / lvSpan;
            var traitCap = CombatTraitRules.CalculateCapacity(lv);
            var traitLv = trAvgLvStart + (trAvgLvEnd - trAvgLvStart) * lvProgress;
            var traitLvScale = 1.0 + (trLvGrowthPct / 100.0) * (traitLv - 1.0);
            var traitTotalPctPool = trEnabled
                ? traitCap * (trCombatSpendPct / 100.0) * trPctPerPoint * traitLvScale
                : 0.0;

            for (var i = 0; i < 12; i++)
            {
                if (!trEnabled) { traitRatio[i] = 0; continue; }
                var wNorm = weights[i] / weightsSum;
                var atkHalve = i is 2 or 3 ? 0.5 : 1.0; // 对齐总纲 §7.12.3 攻击特质减半
                traitRatio[i] = (traitTotalPctPool / 100.0) * wNorm * trConcMult * atkHalve;
            }

            // 5. 内功心法
            var internalLv = igLvStart + (igLvEnd - igLvStart) * lvProgress;
            var internalScale = 1.0 + (igGrowthPct / 100.0) * (internalLv - 1.0);
            var internalTotalPts = igEnabled ? tParams.InternalPts * internalScale : 0.0;
            var internalOuterRatio = igEnabled && igPanelRatioSharePct > 0
                ? (internalTotalPts * (igPanelRatioSharePct / 100.0)) / 100.0
                : 0.0;

            // 6. 五行灵根（通用战斗基础属性，不含闪避）
            var lgPts = lgEnabled && lv >= lgUnlockLevel ? Math.Clamp(tParams.LinggenPts, 0.0, 100.0) : 0.0;
            var lgBaseRatio = lgPts > 0 ? (lgPts / 100.0) * (lgMaxBaseBonusPct / 100.0) : 0.0;
            for (var i = 0; i < 12; i++)
                linggenRatio[i] = (lgEnabled && lgPts > 0 && i != 7) ? lgBaseRatio : 0.0;

            // 8. 常驻 Buff
            var buffBaseRatio = bfEnabled ? (tParams.BuffPct / 100.0) * bfScaleMult : 0.0;

            // 9. 动态大境界专属模块汇总
            for (var i = 0; i < 12; i++)
            {
                rmBaseFlatAdd[i] = 0;
                rmOuterRatioAdd[i] = 0;
                rmBuffRatioAdd[i] = 0;
                rmIndepMult[i] = 1.0;
            }

            for (var m = 0; m < realmModules.Count; m++)
            {
                var mod = realmModules[m];
                var val = EvalRealmModuleStrength(mod, lv);
                if (val == 0) continue;
                for (var i = 0; i < 12; i++)
                {
                    var gw = Combat12Specs[i].Group switch
                    {
                        StatGroup.Hp => mod.WeightHp,
                        StatGroup.Mp => mod.WeightMp,
                        StatGroup.Atk => mod.WeightAtk,
                        StatGroup.Def => mod.WeightDef,
                        _ => mod.WeightDuel
                    };
                    var effVal = val * gw;
                    switch (mod.Channel)
                    {
                        case "baseFlatAdd":
                            rmBaseFlatAdd[i] += baseFlat[i] * (effVal / 100.0);
                            break;
                        case "outerRatioAdd":
                            rmOuterRatioAdd[i] += effVal / 100.0;
                            break;
                        case "buffRatioAdd":
                            rmBuffRatioAdd[i] += effVal / 100.0;
                            break;
                        case "independentMult":
                            rmIndepMult[i] *= 1.0 + effVal / 100.0;
                            break;
                    }
                }
            }

            // 按严格乘区管线汇总 12 项最终期望值
            for (var i = 0; i < 12; i++)
            {
                var bFlat = baseFlat[i] + rmBaseFlatAdd[i];
                var rFlat = crEnabled && crApplyFlat
                    ? RootFlatFor(i, effRootPts, crFlatHp, crFlatMp, crFlatDef, crFlatAp, crFlatStd)
                    : 0.0;
                var rRatio = crEnabled && crApplyRatio
                    ? RootRatioFor(i, effRootPts, crRatioStdPct, crRatioApPct)
                    : 0.0;

                var afterRoot = (bFlat + rFlat) * (1.0 + rRatio);
                var afterEquipFlat = afterRoot + equipFlat[i];

                var lgInOuter = !lgIndependentMult ? linggenRatio[i] : 0.0;
                var outerMult = SoftRatio(equipRatio[i] + traitRatio[i] + internalOuterRatio + rmOuterRatioAdd[i] + lgInOuter);
                var lgMult = lgIndependentMult ? (1.0 + linggenRatio[i]) : 1.0;
                var buffMult = SoftRatio(buffBaseRatio + rmBuffRatioAdd[i]);

                finalValues[i] = afterEquipFlat * outerMult * lgMult * buffMult * rmIndepMult[i];
            }

            anchors[lv - 1] = new BaseAttributeAnchor(
                lv,
                finalValues[0], finalValues[1], finalValues[2], finalValues[3],
                finalValues[4], finalValues[5], finalValues[6], finalValues[7],
                finalValues[8], finalValues[9], finalValues[10], finalValues[11],
                0, 0);
        }

        return new BaseAttributeCatalog(anchors);
    }

    private static double RootFlatFor(int statIndex, double pts, double flatHp, double flatMp, double flatDef, double flatAp, double flatStd) => statIndex switch
    {
        0 => pts * 2.0 * flatHp,   // 体魄 + 根骨
        1 => pts * 2.0 * flatMp,   // 经脉 + 根骨
        3 => pts * flatAp,         // 神识
        4 or 5 => pts * flatDef,   // 体魄 / 经脉
        11 => pts * 2.0 * flatStd, // 根骨 + 身法
        _ => pts * flatStd
    };

    private static double RootRatioFor(int statIndex, double pts, double ratioStdPct, double ratioApPct)
    {
        var s1 = ratioStdPct / 100.0;
        return statIndex switch
        {
            0 or 1 or 11 => pts * 2.0 * s1,
            3 => pts * (ratioApPct / 100.0),
            _ => pts * s1
        };
    }

    private static int CalculateGenjiCap(int level, int unlockLevel, int initialCap, int minorBonus, int phaseBonus, int majorBonus)
    {
        if (level < unlockLevel) return 0;
        var cap = initialCap;
        for (var l = unlockLevel + 1; l <= level; l++)
        {
            if (l <= 127)
            {
                var cult = l - 18;
                var layer = ((cult - 1) % 12 + 12) % 12 + 1;
                if (l == 127 || (l >= 19 && layer == 1)) cap += majorBonus;
                else if (l >= 19 && layer is 4 or 7 or 10) cap += phaseBonus;
                else cap += minorBonus;
            }
            else
            {
                cap += minorBonus;
            }
        }
        return cap;
    }

    private static double EvalRealmModuleStrength(RealmModuleConfig mod, int lv)
    {
        if (!mod.Enabled || lv < mod.UnlockLevel) return 0.0;
        if (mod.Curve == "step" || mod.CapLevel <= mod.UnlockLevel) return mod.StartVal;
        var x = Math.Clamp((lv - mod.UnlockLevel) / (double)(mod.CapLevel - mod.UnlockLevel), 0.0, 1.0);
        var prog = mod.Curve switch
        {
            "quadratic" => x * x,
            "sqrt" => Math.Sqrt(x),
            _ => x
        };
        return mod.StartVal + (mod.MaxVal - mod.StartVal) * prog;
    }

    private static InterpolatedTierParams InterpolateTier(
        IReadOnlyList<TierConfig> tiers,
        double[] qualityMultipliers,
        int lv,
        bool interpolateTiers,
        int lgUnlockLevel,
        int gjUnlockLevel)
    {
        double QualityMult(int quality)
        {
            var idx = Math.Clamp(quality - 1, 0, qualityMultipliers.Length - 1);
            return qualityMultipliers[idx];
        }

        if (!interpolateTiers)
        {
            var pick = tiers[0];
            for (var i = 0; i < tiers.Count; i++)
            {
                if (tiers[i].Level <= lv) pick = tiers[i];
                else break;
            }
            return new InterpolatedTierParams(
                pick.PieceBase, QualityMult(pick.Quality), pick.Enh,
                lv < lgUnlockLevel ? 0.0 : pick.LinggenPts,
                lv < gjUnlockLevel ? 0.0 : pick.GenjiRatio,
                pick.InternalPts, pick.BuffPct);
        }

        var low = tiers[0];
        var high = low;
        for (var i = 0; i < tiers.Count; i++)
        {
            high = tiers[i];
            if (high.Level >= lv) break;
            low = high;
        }
        var r = high.Level == low.Level ? 0.0 : Math.Clamp((lv - low.Level) / (high.Level - low.Level), 0.0, 1.0);
        double Mix(double a, double b) => a + (b - a) * r;

        var lgLow = low.Level < lgUnlockLevel ? high.LinggenPts : low.LinggenPts;
        var gjLow = low.Level < gjUnlockLevel ? high.GenjiRatio : low.GenjiRatio;

        return new InterpolatedTierParams(
            Mix(low.PieceBase, high.PieceBase),
            Mix(QualityMult(low.Quality), QualityMult(high.Quality)),
            Mix(low.Enh, high.Enh),
            lv < lgUnlockLevel ? 0.0 : Mix(lgLow, high.LinggenPts),
            lv < gjUnlockLevel ? 0.0 : Mix(gjLow, high.GenjiRatio),
            Mix(low.InternalPts, high.InternalPts),
            Mix(low.BuffPct, high.BuffPct));
    }

    private static double SoftRatio(double ratio) => ratio >= 0 ? 1.0 + ratio : 1.0 / (1.0 - ratio);

    private static JsonElement GetObj(JsonElement parent, string key)
        => parent.TryGetProperty(key, out var prop) && prop.ValueKind == JsonValueKind.Object ? prop : default;

    private static bool ReadBool(JsonElement parent, string key, bool fallback)
    {
        if (parent.ValueKind != JsonValueKind.Object || !parent.TryGetProperty(key, out var prop)) return fallback;
        return prop.ValueKind switch
        {
            JsonValueKind.True => true,
            JsonValueKind.False => false,
            _ => fallback
        };
    }

    private static double ReadNonNeg(JsonElement parent, string key, double fallback, string fieldPath)
    {
        var v = parent.ValueKind == JsonValueKind.Object ? JsonRead.Number(parent, key, fallback) : fallback;
        if (!double.IsFinite(v) || v < 0)
            throw new DomainException(DomainErrorCode.InvalidArgument, $"baselineModel.{fieldPath} 必须为非负有限数值。");
        return v;
    }

    private static double[] ReadQualityMultipliers(JsonElement eq)
    {
        if (eq.ValueKind != JsonValueKind.Object || !eq.TryGetProperty("qualityMultipliers", out var arr) || arr.ValueKind != JsonValueKind.Array)
            return DefaultQualityMultipliers;
        var list = new List<double>();
        foreach (var item in arr.EnumerateArray())
        {
            if (item.ValueKind != JsonValueKind.Number || !item.TryGetDouble(out var v) || !double.IsFinite(v) || v <= 0)
                throw new DomainException(DomainErrorCode.InvalidArgument, "baselineModel.equipment.qualityMultipliers 必须全部为正有限数值。");
            list.Add(v);
        }
        return list.Count > 0 ? list.ToArray() : DefaultQualityMultipliers;
    }

    private static List<TierConfig> ParseTiers(JsonElement modelJson)
    {
        if (!modelJson.TryGetProperty("tiers", out var arr) || arr.ValueKind != JsonValueKind.Array)
            throw new DomainException(DomainErrorCode.InvalidArgument, "baselineModel.tiers 缺失或不是数组。");
        var result = new List<TierConfig>();
        var prevLevel = 0.0;
        foreach (var el in arr.EnumerateArray())
        {
            if (el.ValueKind != JsonValueKind.Object)
                throw new DomainException(DomainErrorCode.InvalidArgument, "baselineModel.tiers 元素必须为对象。");
            var tier = JsonRead.Integer(el, "tier", result.Count + 1);
            var level = JsonRead.Number(el, "level", 0);
            if (!double.IsFinite(level) || level <= prevLevel)
                throw new DomainException(DomainErrorCode.InvalidArgument, "baselineModel.tiers 的 level 必须严格递增。");
            prevLevel = level;
            result.Add(new TierConfig(
                tier,
                level,
                ReadNonNeg(el, "pieceBase", 0, $"tiers[{tier}].pieceBase"),
                Math.Max(1, JsonRead.Integer(el, "quality", 1)),
                ReadNonNeg(el, "enh", 0, $"tiers[{tier}].enh"),
                ReadNonNeg(el, "linggenPts", 0, $"tiers[{tier}].linggenPts"),
                ReadNonNeg(el, "genjiRatio", 0, $"tiers[{tier}].genjiRatio"),
                ReadNonNeg(el, "internalPts", 0, $"tiers[{tier}].internalPts"),
                ReadNonNeg(el, "buffPct", 0, $"tiers[{tier}].buffPct")));
        }
        if (result.Count == 0)
            throw new DomainException(DomainErrorCode.InvalidArgument, "baselineModel.tiers 不能为空。");
        return result;
    }

    private static List<RealmModuleConfig> ParseRealmModules(JsonElement modelJson)
    {
        var result = new List<RealmModuleConfig>();
        if (!modelJson.TryGetProperty("realmModules", out var arr) || arr.ValueKind != JsonValueKind.Array)
            return result;
        foreach (var el in arr.EnumerateArray())
        {
            if (el.ValueKind != JsonValueKind.Object)
                throw new DomainException(DomainErrorCode.InvalidArgument, "baselineModel.realmModules 元素必须为对象。");
            var id = JsonRead.Text(el, "id", string.Empty);
            var name = JsonRead.Text(el, "name", id);
            var channel = JsonRead.Text(el, "channel", "independentMult");
            if (channel is not ("independentMult" or "outerRatioAdd" or "baseFlatAdd" or "rootBoostPct" or "buffRatioAdd" or "specialPoints"))
                throw new DomainException(DomainErrorCode.InvalidArgument, $"baselineModel.realmModules[{id}] 的 channel 无效：{channel}。");
            var curve = JsonRead.Text(el, "curve", "linear");
            if (curve is not ("linear" or "quadratic" or "sqrt" or "step"))
                throw new DomainException(DomainErrorCode.InvalidArgument, $"baselineModel.realmModules[{id}] 的 curve 无效：{curve}。");
            var weightsEl = GetObj(el, "weights");
            result.Add(new RealmModuleConfig(
                id,
                name,
                ReadBool(el, "enabled", false),
                Math.Max(1, JsonRead.Integer(el, "unlockLevel", 1)),
                channel,
                curve,
                ReadNonNeg(el, "startVal", 0, $"realmModules[{id}].startVal"),
                ReadNonNeg(el, "maxVal", 0, $"realmModules[{id}].maxVal"),
                Math.Max(1, JsonRead.Integer(el, "capLevel", 127)),
                ReadNonNeg(weightsEl, "hp", 1.0, $"realmModules[{id}].weights.hp"),
                ReadNonNeg(weightsEl, "mp", 1.0, $"realmModules[{id}].weights.mp"),
                ReadNonNeg(weightsEl, "atk", 1.0, $"realmModules[{id}].weights.atk"),
                ReadNonNeg(weightsEl, "def", 1.0, $"realmModules[{id}].weights.def"),
                ReadNonNeg(weightsEl, "duel", 1.0, $"realmModules[{id}].weights.duel")));
        }
        return result;
    }
}

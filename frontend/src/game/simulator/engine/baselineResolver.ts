/**
 * 声明式模块化期望基准求解器（TASK-20261213-01 / 总纲 §11.1.4.2）：
 * 与服务端 `Domain.GameData.ExpectedBaselineResolver` 逐位同构——
 * 读取 `expected-attributes.json` 中的 `baselineModel`，按统一乘区管线
 * （境界基础 → 六维 + 筑基根基 → 装备 → 特质 → 内功 → 五行灵根 → 常驻 Buff → 动态大境界专属模块）
 * 在装载期确定性展开 Lv.1~maxLevel 全部 12 项基础战斗属性期望基准。
 */

import type { BaseAttributeAnchor } from './catalog.ts';

const DEFAULT_QUALITY_MULTIPLIERS = [1.0, 1.15, 1.35, 1.6, 1.9, 2.3, 2.8, 3.5];

type StatGroup = 'hp' | 'mp' | 'atk' | 'def' | 'duel';

interface StatSpec {
  readonly index: number;
  readonly weightKey: string;
  readonly group: StatGroup;
  readonly isDefense: boolean;
}

const COMBAT_12_SPECS: readonly StatSpec[] = [
  { index: 0, weightKey: 'hp', group: 'hp', isDefense: true },
  { index: 1, weightKey: 'mp', group: 'mp', isDefense: false },
  { index: 2, weightKey: 'ad', group: 'atk', isDefense: false },
  { index: 3, weightKey: 'ap', group: 'atk', isDefense: false },
  { index: 4, weightKey: 'armor', group: 'def', isDefense: true },
  { index: 5, weightKey: 'mr', group: 'def', isDefense: true },
  { index: 6, weightKey: 'acc', group: 'duel', isDefense: false },
  { index: 7, weightKey: 'eva', group: 'duel', isDefense: true },
  { index: 8, weightKey: 'crit', group: 'duel', isDefense: false },
  { index: 9, weightKey: 'cavoid', group: 'duel', isDefense: true },
  { index: 10, weightKey: 'breakPt', group: 'duel', isDefense: false },
  { index: 11, weightKey: 'parry', group: 'duel', isDefense: true },
];

interface TierConfig {
  tier: number;
  level: number;
  pieceBase: number;
  quality: number;
  enh: number;
  linggenPts: number;
  genjiRatio: number;
  internalPts: number;
  buffPct: number;
}

interface RealmModuleConfig {
  id: string;
  name: string;
  enabled: boolean;
  unlockLevel: number;
  channel: string;
  curve: string;
  startVal: number;
  maxVal: number;
  capLevel: number;
  weightHp: number;
  weightMp: number;
  weightAtk: number;
  weightDef: number;
  weightDuel: number;
}

/** 境界特质点容量计算（与服务端 `CombatTraitRules.CalculateCapacity` 逐位一致）。 */
function calculateTraitCapacity(realmLevel: number): number {
  if (realmLevel < 1) return 0;
  let pts = 5 + (realmLevel - 1);
  if (realmLevel >= 7) pts++;
  if (realmLevel >= 13) pts++;
  if (realmLevel >= 19) {
    const cultLevel = realmLevel - 18;
    const majorIndex = Math.floor((cultLevel - 1) / 12);
    const layerInMajor = ((cultLevel - 1) % 12) + 1;
    pts += majorIndex * 4;
    if (layerInMajor >= 1) pts++;
    if (layerInMajor >= 4) pts++;
    if (layerInMajor >= 7) pts++;
    if (layerInMajor >= 10) pts++;
    if (realmLevel >= 127) pts++;
    const majorBreaks = Math.floor((realmLevel - 19) / 12) + 1;
    pts += majorBreaks;
    if (realmLevel >= 127) pts++;
  }
  return pts;
}

/** 参数化根基上限计算（默认参数下与 `GenjiRules.CalculateCap` 逐位一致）。 */
function calculateGenjiCap(
  level: number,
  unlockLevel: number,
  initialCap: number,
  minorBonus: number,
  phaseBonus: number,
  majorBonus: number,
): number {
  if (level < unlockLevel) return 0;
  let cap = initialCap;
  for (let l = unlockLevel + 1; l <= level; l++) {
    if (l <= 127) {
      const cult = l - 18;
      const layer = (((cult - 1) % 12) + 12) % 12 + 1;
      if (l === 127 || (l >= 19 && layer === 1)) cap += majorBonus;
      else if (l >= 19 && (layer === 4 || layer === 7 || layer === 10)) cap += phaseBonus;
      else cap += minorBonus;
    } else {
      cap += minorBonus;
    }
  }
  return cap;
}

function softRatio(ratio: number): number {
  return ratio >= 0 ? 1.0 + ratio : 1.0 / (1.0 - ratio);
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function asObj(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function readBool(obj: Record<string, unknown>, key: string, fallback: boolean): boolean {
  const v = obj[key];
  return typeof v === 'boolean' ? v : fallback;
}

function readInt(obj: Record<string, unknown>, key: string, fallback: number): number {
  const v = obj[key];
  return typeof v === 'number' && Number.isFinite(v) ? Math.trunc(v) : fallback;
}

function readNonNeg(obj: Record<string, unknown>, key: string, fallback: number, path: string): number {
  const raw = obj[key];
  const v = raw === undefined || raw === null ? fallback : Number(raw);
  if (!Number.isFinite(v) || v < 0) {
    throw new Error(`baselineModel.${path} 必须为非负有限数值。`);
  }
  return v;
}

function readText(obj: Record<string, unknown>, key: string, fallback: string): string {
  const v = obj[key];
  return typeof v === 'string' && v.length > 0 ? v : fallback;
}

function evalRealmModuleStrength(mod: RealmModuleConfig, lv: number): number {
  if (!mod.enabled || lv < mod.unlockLevel) return 0.0;
  if (mod.curve === 'step' || mod.capLevel <= mod.unlockLevel) return mod.startVal;
  const x = clamp((lv - mod.unlockLevel) / (mod.capLevel - mod.unlockLevel), 0.0, 1.0);
  const prog = mod.curve === 'quadratic' ? x * x : mod.curve === 'sqrt' ? Math.sqrt(x) : x;
  return mod.startVal + (mod.maxVal - mod.startVal) * prog;
}

function rootFlatFor(
  statIndex: number,
  pts: number,
  flatHp: number,
  flatMp: number,
  flatDef: number,
  flatAp: number,
  flatStd: number,
): number {
  switch (statIndex) {
    case 0: return pts * 2.0 * flatHp;
    case 1: return pts * 2.0 * flatMp;
    case 3: return pts * flatAp;
    case 4:
    case 5: return pts * flatDef;
    case 11: return pts * 2.0 * flatStd;
    default: return pts * flatStd;
  }
}

function rootRatioFor(
  statIndex: number,
  pts: number,
  ratioStdPct: number,
  ratioApPct: number,
): number {
  const s1 = ratioStdPct / 100.0;
  switch (statIndex) {
    case 0:
    case 1:
    case 11: return pts * 2.0 * s1;
    case 3: return pts * (ratioApPct / 100.0);
    default: return pts * s1;
  }
}

/**
 * 基于已缩放境界底座查询函数与声明式 `baselineModel`，确定性展开 1..maxLevel 期望玩家面板锚点数组。
 */
export function resolveExpectedBaselineAnchors(
  baseAt: (level: number) => BaseAttributeAnchor,
  modelJson: Record<string, unknown>,
): BaseAttributeAnchor[] {
  const maxLevel = Math.max(1, readInt(modelJson, 'maxLevel', 127));
  const interpolateTiers = readBool(modelJson, 'interpolateTiers', true);

  const pw = asObj(modelJson.profileWeights);
  const weights: number[] = new Array(12);
  let weightsSum = 0;
  for (let i = 0; i < COMBAT_12_SPECS.length; i++) {
    const w = readNonNeg(pw, COMBAT_12_SPECS[i].weightKey, 1.0, `profileWeights.${COMBAT_12_SPECS[i].weightKey}`);
    weights[i] = w;
    weightsSum += w;
  }
  if (weightsSum <= 0) weightsSum = 1.0;

  const rb = asObj(modelJson.realmBase);
  const rbEnabled = readBool(rb, 'enabled', true);
  const rbPlayerDefMult = readNonNeg(rb, 'playerDefenseMult', 2.0, 'realmBase.playerDefenseMult');
  const rbGlobalMult = readNonNeg(rb, 'globalMult', 1.0, 'realmBase.globalMult');

  const cr = asObj(modelJson.coreRoots);
  const crEnabled = readBool(cr, 'enabled', true);
  const crPtsPerLevel = readNonNeg(cr, 'pointsPerLevel', 3.0, 'coreRoots.pointsPerLevel');
  const crAttainmentPct = readNonNeg(cr, 'attainmentPct', 100.0, 'coreRoots.attainmentPct');
  const crApplyFlat = readBool(cr, 'applyFlat', true);
  const crApplyRatio = readBool(cr, 'applyRatio', true);
  const crFlatHp = readNonNeg(cr, 'flatHpPerPt', 12.0, 'coreRoots.flatHpPerPt');
  const crFlatMp = readNonNeg(cr, 'flatMpPerPt', 7.0, 'coreRoots.flatMpPerPt');
  const crFlatDef = readNonNeg(cr, 'flatDefPerPt', 2.0, 'coreRoots.flatDefPerPt');
  const crFlatAp = readNonNeg(cr, 'flatApPerPt', 2.0, 'coreRoots.flatApPerPt');
  const crFlatStd = readNonNeg(cr, 'flatStdPerPt', 1.0, 'coreRoots.flatStdPerPt');
  const crRatioStdPct = readNonNeg(cr, 'ratioStdPct', 1.0, 'coreRoots.ratioStdPct');
  const crRatioApPct = readNonNeg(cr, 'ratioApPct', 2.0, 'coreRoots.ratioApPct');

  const eq = asObj(modelJson.equipment);
  const eqEnabled = readBool(eq, 'enabled', true);
  const eqMode = readText(eq, 'mode', 'twoStage');
  if (eqMode !== 'twoStage' && eqMode !== 'classicPct') {
    throw new Error(`baselineModel.equipment.mode 不支持：${eqMode}。`);
  }
  const eqEnhanceBase = readNonNeg(eq, 'enhanceBase', 1.05, 'equipment.enhanceBase');
  const eqDefDoubleMult = readNonNeg(eq, 'defenseDoubleMult', 2.0, 'equipment.defenseDoubleMult');
  const eqFlatSharePct = readNonNeg(eq, 'flatSharePct', 50.0, 'equipment.flatSharePct');
  const eqFocusFactor = readNonNeg(eq, 'focusFactor', 1.0, 'equipment.focusFactor');
  const qualityMultipliers = Array.isArray(eq.qualityMultipliers) && eq.qualityMultipliers.length > 0
    ? (eq.qualityMultipliers as unknown[]).map((item) => {
        const v = Number(item);
        if (!Number.isFinite(v) || v <= 0) {
          throw new Error('baselineModel.equipment.qualityMultipliers 必须全部为正有限数值。');
        }
        return v;
      })
    : DEFAULT_QUALITY_MULTIPLIERS;

  const tr = asObj(modelJson.traits);
  const trEnabled = readBool(tr, 'enabled', true);
  const trCombatSpendPct = readNonNeg(tr, 'combatSpendPct', 70.0, 'traits.combatSpendPct');
  const trPctPerPoint = readNonNeg(tr, 'pctPerTraitPoint', 6.5, 'traits.pctPerTraitPoint');
  const trAvgLvStart = readNonNeg(tr, 'avgLevelStart', 1.0, 'traits.avgLevelStart');
  const trAvgLvEnd = readNonNeg(tr, 'avgLevelEnd', 15.0, 'traits.avgLevelEnd');
  const trLvGrowthPct = readNonNeg(tr, 'levelGrowthPct', 5.0, 'traits.levelGrowthPct');
  const trConcMult = readNonNeg(tr, 'concentrationMult', 1.2, 'traits.concentrationMult');

  const ig = asObj(modelJson.internal);
  const igEnabled = readBool(ig, 'enabled', true);
  const igLvStart = readNonNeg(ig, 'levelStart', 1.0, 'internal.levelStart');
  const igLvEnd = readNonNeg(ig, 'levelEnd', 50.0, 'internal.levelEnd');
  const igGrowthPct = readNonNeg(ig, 'growthPerLevelPct', 5.0, 'internal.growthPerLevelPct');
  const igPanelRatioSharePct = readNonNeg(ig, 'panelRatioSharePct', 0.0, 'internal.panelRatioSharePct');

  const lg = asObj(modelJson.linggen);
  const lgEnabled = readBool(lg, 'enabled', true);
  const lgUnlockLevel = Math.max(1, readInt(lg, 'unlockLevel', 18));
  const lgIndependentMult = readBool(lg, 'independentMult', true);
  const lgMaxBaseBonusPct = readNonNeg(lg, 'maxBaseBonusPct', 50.0, 'linggen.maxBaseBonusPct');

  const gj = asObj(modelJson.genji);
  const gjEnabled = readBool(gj, 'enabled', true);
  const gjUnlockLevel = Math.max(1, readInt(gj, 'unlockLevel', 30));
  const gjInitialCap = Math.max(0, readInt(gj, 'initialCap', 30));
  const gjMinorBonus = Math.max(0, readInt(gj, 'minorBonus', 4));
  const gjPhaseBonus = Math.max(0, readInt(gj, 'phaseBonus', 8));
  const gjMajorBonus = Math.max(0, readInt(gj, 'majorBonus', 20));
  const gjPctPerPoint = readNonNeg(gj, 'pctPerPoint', 1.0, 'genji.pctPerPoint');
  const gjUsePerTierRatio = readBool(gj, 'usePerTierRatio', false);
  const gjGlobalAttainmentPct = readNonNeg(gj, 'globalAttainmentPct', 50.0, 'genji.globalAttainmentPct');

  const bf = asObj(modelJson.buffs);
  const bfEnabled = readBool(bf, 'enabled', true);
  const bfScaleMult = readNonNeg(bf, 'scaleMult', 1.0, 'buffs.scaleMult');

  // 解析 12 等阶表
  if (!Array.isArray(modelJson.tiers) || modelJson.tiers.length === 0) {
    throw new Error('baselineModel.tiers 不能为空。');
  }
  const tiers: TierConfig[] = [];
  let prevLevel = 0;
  for (let i = 0; i < modelJson.tiers.length; i++) {
    const el = asObj(modelJson.tiers[i]);
    const tier = readInt(el, 'tier', i + 1);
    const level = Number(el.level ?? 0);
    if (!Number.isFinite(level) || level <= prevLevel) {
      throw new Error('baselineModel.tiers 的 level 必须严格递增。');
    }
    prevLevel = level;
    tiers.push({
      tier,
      level,
      pieceBase: readNonNeg(el, 'pieceBase', 0, `tiers[${tier}].pieceBase`),
      quality: Math.max(1, readInt(el, 'quality', 1)),
      enh: readNonNeg(el, 'enh', 0, `tiers[${tier}].enh`),
      linggenPts: readNonNeg(el, 'linggenPts', 0, `tiers[${tier}].linggenPts`),
      genjiRatio: readNonNeg(el, 'genjiRatio', 0, `tiers[${tier}].genjiRatio`),
      internalPts: readNonNeg(el, 'internalPts', 0, `tiers[${tier}].internalPts`),
      buffPct: readNonNeg(el, 'buffPct', 0, `tiers[${tier}].buffPct`),
    });
  }

  // 解析可扩展大境界专属模块数组
  const realmModules: RealmModuleConfig[] = [];
  if (Array.isArray(modelJson.realmModules)) {
    for (const rawMod of modelJson.realmModules) {
      const el = asObj(rawMod);
      const id = readText(el, 'id', '');
      const channel = readText(el, 'channel', 'independentMult');
      if (
        channel !== 'independentMult' &&
        channel !== 'outerRatioAdd' &&
        channel !== 'baseFlatAdd' &&
        channel !== 'rootBoostPct' &&
        channel !== 'buffRatioAdd' &&
        channel !== 'specialPoints'
      ) {
        throw new Error(`baselineModel.realmModules[${id}] 的 channel 无效：${channel}。`);
      }
      const curve = readText(el, 'curve', 'linear');
      if (curve !== 'linear' && curve !== 'quadratic' && curve !== 'sqrt' && curve !== 'step') {
        throw new Error(`baselineModel.realmModules[${id}] 的 curve 无效：${curve}。`);
      }
      const wEl = asObj(el.weights);
      realmModules.push({
        id,
        name: readText(el, 'name', id),
        enabled: readBool(el, 'enabled', false),
        unlockLevel: Math.max(1, readInt(el, 'unlockLevel', 1)),
        channel,
        curve,
        startVal: readNonNeg(el, 'startVal', 0, `realmModules[${id}].startVal`),
        maxVal: readNonNeg(el, 'maxVal', 0, `realmModules[${id}].maxVal`),
        capLevel: Math.max(1, readInt(el, 'capLevel', 127)),
        weightHp: readNonNeg(wEl, 'hp', 1.0, `realmModules[${id}].weights.hp`),
        weightMp: readNonNeg(wEl, 'mp', 1.0, `realmModules[${id}].weights.mp`),
        weightAtk: readNonNeg(wEl, 'atk', 1.0, `realmModules[${id}].weights.atk`),
        weightDef: readNonNeg(wEl, 'def', 1.0, `realmModules[${id}].weights.def`),
        weightDuel: readNonNeg(wEl, 'duel', 1.0, `realmModules[${id}].weights.duel`),
      });
    }
  }

  const qualityMult = (q: number): number =>
    qualityMultipliers[clamp(q - 1, 0, qualityMultipliers.length - 1)];

  const anchors: BaseAttributeAnchor[] = new Array(maxLevel);
  const baseFlat = new Array<number>(12);
  const equipFlat = new Array<number>(12);
  const equipRatio = new Array<number>(12);
  const traitRatio = new Array<number>(12);
  const linggenRatio = new Array<number>(12);
  const rmBaseFlatAdd = new Array<number>(12);
  const rmOuterRatioAdd = new Array<number>(12);
  const rmBuffRatioAdd = new Array<number>(12);
  const rmIndepMult = new Array<number>(12);
  const finalValues = new Array<number>(12);
  const lvSpan = Math.max(1.0, maxLevel - 1.0);

  for (let lv = 1; lv <= maxLevel; lv++) {
    // 阶位参数插值
    let pieceBase: number;
    let qMult: number;
    let enh: number;
    let lgTierPts: number;
    let gjTierRatio: number;
    let internalTierPts: number;
    let buffTierPct: number;

    if (!interpolateTiers) {
      let pick = tiers[0];
      for (let i = 0; i < tiers.length; i++) {
        if (tiers[i].level <= lv) pick = tiers[i];
        else break;
      }
      pieceBase = pick.pieceBase;
      qMult = qualityMult(pick.quality);
      enh = pick.enh;
      lgTierPts = lv < lgUnlockLevel ? 0.0 : pick.linggenPts;
      gjTierRatio = lv < gjUnlockLevel ? 0.0 : pick.genjiRatio;
      internalTierPts = pick.internalPts;
      buffTierPct = pick.buffPct;
    } else {
      let low = tiers[0];
      let high = low;
      for (let i = 0; i < tiers.length; i++) {
        high = tiers[i];
        if (high.level >= lv) break;
        low = high;
      }
      const r = high.level === low.level ? 0.0 : clamp((lv - low.level) / (high.level - low.level), 0.0, 1.0);
      const mix = (a: number, b: number) => a + (b - a) * r;
      const lgLow = low.level < lgUnlockLevel ? high.linggenPts : low.linggenPts;
      const gjLow = low.level < gjUnlockLevel ? high.genjiRatio : low.genjiRatio;
      pieceBase = mix(low.pieceBase, high.pieceBase);
      qMult = mix(qualityMult(low.quality), qualityMult(high.quality));
      enh = mix(low.enh, high.enh);
      lgTierPts = lv < lgUnlockLevel ? 0.0 : mix(lgLow, high.linggenPts);
      gjTierRatio = lv < gjUnlockLevel ? 0.0 : mix(gjLow, high.genjiRatio);
      internalTierPts = mix(low.internalPts, high.internalPts);
      buffTierPct = mix(low.buffPct, high.buffPct);
    }

    const baseA = baseAt(lv);
    baseFlat[0] = rbEnabled ? baseA.hp * rbGlobalMult : 0;
    baseFlat[1] = rbEnabled ? baseA.mp * rbGlobalMult : 0;
    baseFlat[2] = rbEnabled ? baseA.ad * rbGlobalMult : 0;
    baseFlat[3] = rbEnabled ? baseA.ap * rbGlobalMult : 0;
    baseFlat[4] = rbEnabled ? baseA.armor * rbGlobalMult * rbPlayerDefMult : 0;
    baseFlat[5] = rbEnabled ? baseA.mr * rbGlobalMult * rbPlayerDefMult : 0;
    baseFlat[6] = rbEnabled ? baseA.acc * rbGlobalMult : 0;
    baseFlat[7] = rbEnabled ? baseA.eva * rbGlobalMult : 0;
    baseFlat[8] = rbEnabled ? baseA.crit * rbGlobalMult : 0;
    baseFlat[9] = rbEnabled ? baseA.cavoid * rbGlobalMult : 0;
    baseFlat[10] = rbEnabled ? baseA.breakPt * rbGlobalMult : 0;
    baseFlat[11] = rbEnabled ? baseA.parry * rbGlobalMult : 0;

    // 六维 + 筑基根基 + rootBoostPct 境界模块
    const rawRootPts = crEnabled ? crPtsPerLevel * lv * (crAttainmentPct / 100.0) : 0.0;
    const genjiCap = gjEnabled
      ? calculateGenjiCap(lv, gjUnlockLevel, gjInitialCap, gjMinorBonus, gjPhaseBonus, gjMajorBonus)
      : 0;
    const genjiRatio = gjUsePerTierRatio ? gjTierRatio : lv >= gjUnlockLevel ? gjGlobalAttainmentPct : 0.0;
    const genjiPts = gjEnabled && lv >= gjUnlockLevel ? Math.floor(genjiCap * (genjiRatio / 100.0) + 0.5) : 0.0;
    const genjiBonusPts = genjiPts > 0 ? Math.ceil(rawRootPts * genjiPts * (gjPctPerPoint / 100.0)) : 0.0;

    let extraRootBoostPct = 0.0;
    for (let m = 0; m < realmModules.length; m++) {
      if (realmModules[m].channel === 'rootBoostPct') {
        extraRootBoostPct += evalRealmModuleStrength(realmModules[m], lv);
      }
    }
    const extraRootPts = extraRootBoostPct > 0 ? Math.ceil((rawRootPts * extraRootBoostPct) / 100.0) : 0.0;
    const effRootPts = rawRootPts + genjiBonusPts + extraRootPts;

    // 装备
    const enhMult = Math.pow(eqEnhanceBase, enh);
    const totalEquipBudget = eqEnabled ? 6.0 * pieceBase * qMult * enhMult : 0.0;
    const flatShare = clamp(eqFlatSharePct / 100.0, 0.0, 1.0);
    const ratioShare = 1.0 - flatShare;
    for (let i = 0; i < 12; i++) {
      if (!eqEnabled) {
        equipFlat[i] = 0;
        equipRatio[i] = 0;
        continue;
      }
      const defScale = COMBAT_12_SPECS[i].isDefense ? eqDefDoubleMult : 1.0;
      if (eqMode === 'classicPct') {
        equipFlat[i] = 0;
        equipRatio[i] = (totalEquipBudget / 1200.0) * defScale;
      } else {
        const w = weights[i] / weightsSum;
        const attrBudget = totalEquipBudget * w * eqFocusFactor;
        equipFlat[i] = attrBudget * flatShare * defScale;
        equipRatio[i] = ((attrBudget * ratioShare) / 100.0) * defScale;
      }
    }

    // 特质
    const lvProgress = (lv - 1.0) / lvSpan;
    const traitCap = calculateTraitCapacity(lv);
    const traitLv = trAvgLvStart + (trAvgLvEnd - trAvgLvStart) * lvProgress;
    const traitLvScale = 1.0 + (trLvGrowthPct / 100.0) * (traitLv - 1.0);
    const traitTotalPctPool = trEnabled
      ? traitCap * (trCombatSpendPct / 100.0) * trPctPerPoint * traitLvScale
      : 0.0;
    for (let i = 0; i < 12; i++) {
      if (!trEnabled) {
        traitRatio[i] = 0;
        continue;
      }
      const wNorm = weights[i] / weightsSum;
      const atkHalve = i === 2 || i === 3 ? 0.5 : 1.0;
      traitRatio[i] = (traitTotalPctPool / 100.0) * wNorm * trConcMult * atkHalve;
    }

    // 内功
    const internalLv = igLvStart + (igLvEnd - igLvStart) * lvProgress;
    const internalScale = 1.0 + (igGrowthPct / 100.0) * (internalLv - 1.0);
    const internalTotalPts = igEnabled ? internalTierPts * internalScale : 0.0;
    const internalOuterRatio =
      igEnabled && igPanelRatioSharePct > 0
        ? (internalTotalPts * (igPanelRatioSharePct / 100.0)) / 100.0
        : 0.0;

    // 五行灵根（通用战斗基础属性，不含闪避）
    const lgPts = lgEnabled && lv >= lgUnlockLevel ? clamp(lgTierPts, 0.0, 100.0) : 0.0;
    const lgBaseRatio = lgPts > 0 ? (lgPts / 100.0) * (lgMaxBaseBonusPct / 100.0) : 0.0;
    for (let i = 0; i < 12; i++) {
      linggenRatio[i] = lgEnabled && lgPts > 0 && i !== 7 ? lgBaseRatio : 0.0;
    }

    // 常驻 Buff
    const buffBaseRatio = bfEnabled ? (buffTierPct / 100.0) * bfScaleMult : 0.0;

    // 动态境界模块汇总
    for (let i = 0; i < 12; i++) {
      rmBaseFlatAdd[i] = 0;
      rmOuterRatioAdd[i] = 0;
      rmBuffRatioAdd[i] = 0;
      rmIndepMult[i] = 1.0;
    }
    for (let m = 0; m < realmModules.length; m++) {
      const mod = realmModules[m];
      const val = evalRealmModuleStrength(mod, lv);
      if (val === 0) continue;
      for (let i = 0; i < 12; i++) {
        const g = COMBAT_12_SPECS[i].group;
        const gw =
          g === 'hp' ? mod.weightHp
          : g === 'mp' ? mod.weightMp
          : g === 'atk' ? mod.weightAtk
          : g === 'def' ? mod.weightDef
          : mod.weightDuel;
        const effVal = val * gw;
        if (mod.channel === 'baseFlatAdd') rmBaseFlatAdd[i] += baseFlat[i] * (effVal / 100.0);
        else if (mod.channel === 'outerRatioAdd') rmOuterRatioAdd[i] += effVal / 100.0;
        else if (mod.channel === 'buffRatioAdd') rmBuffRatioAdd[i] += effVal / 100.0;
        else if (mod.channel === 'independentMult') rmIndepMult[i] *= 1.0 + effVal / 100.0;
      }
    }

    for (let i = 0; i < 12; i++) {
      const bFlat = baseFlat[i] + rmBaseFlatAdd[i];
      const rFlat =
        crEnabled && crApplyFlat
          ? rootFlatFor(i, effRootPts, crFlatHp, crFlatMp, crFlatDef, crFlatAp, crFlatStd)
          : 0.0;
      const rRatio =
        crEnabled && crApplyRatio
          ? rootRatioFor(i, effRootPts, crRatioStdPct, crRatioApPct)
          : 0.0;
      const afterRoot = (bFlat + rFlat) * (1.0 + rRatio);
      const afterEquipFlat = afterRoot + equipFlat[i];
      const lgInOuter = !lgIndependentMult ? linggenRatio[i] : 0.0;
      const outerMult = softRatio(
        equipRatio[i] + traitRatio[i] + internalOuterRatio + rmOuterRatioAdd[i] + lgInOuter,
      );
      const lgMult = lgIndependentMult ? 1.0 + linggenRatio[i] : 1.0;
      const buffMult = softRatio(buffBaseRatio + rmBuffRatioAdd[i]);
      finalValues[i] = afterEquipFlat * outerMult * lgMult * buffMult * rmIndepMult[i];
    }

    anchors[lv - 1] = {
      level: lv,
      hp: finalValues[0],
      mp: finalValues[1],
      ad: finalValues[2],
      ap: finalValues[3],
      armor: finalValues[4],
      mr: finalValues[5],
      acc: finalValues[6],
      eva: finalValues[7],
      crit: finalValues[8],
      cavoid: finalValues[9],
      breakPt: finalValues[10],
      parry: finalValues[11],
      hpRegen: 0,
      mpRegen: 0,
    };
  }

  return anchors;
}

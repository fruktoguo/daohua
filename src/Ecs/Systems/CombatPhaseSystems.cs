using DaoHua.Ecs.Combat;
using DaoHua.Ecs.Components;
using Domain.Combat;
using YuoCore.Ecs;
using static DaoHua.Ecs.DeterministicCombatEngine;

namespace DaoHua.Ecs.Systems;

/// <summary>无世界相位派发只选择对应 System；规则与实体 tag 派发共用唯一实现。</summary>
internal static class CombatPhaseSystems
{
    public static void DispatchInline<TTag>(CombatPhaseContext context) where TTag : ISystemTag
    {
        if (typeof(TTag) == typeof(ICombatBuffTickPhase)) { CombatBuffTickSystem.Apply(context); return; }
        if (typeof(TTag) == typeof(ICombatAllyRespawnPhase)) { CombatAllyRespawnSystem.Apply(context); return; }
        if (typeof(TTag) == typeof(ICombatAllyActPhase)) { CombatAllyActSystem.Apply(context); return; }
        if (typeof(TTag) == typeof(ICombatEnemyActPhase)) { CombatEnemyActSystem.Apply(context); return; }
        if (typeof(TTag) == typeof(ICombatAllyDownedPhase)) { CombatAllyDownedSystem.Apply(context); return; }
        if (typeof(TTag) == typeof(ICombatOutcomePhase)) { CombatOutcomeSystem.Apply(context); return; }
        throw new InvalidOperationException($"未登记的战斗相位 tag：{typeof(TTag).Name}。");
    }
}

/// <summary>
/// 战内效果相位（order 100）：剔除到期 Buff 并按 5 秒网格对存活单位结算周期回复。
/// 实体路径经 RunSystem 派发、内联路径直接调用，两者共用 Apply 实现。
/// </summary>
[SystemOrder(100)]
public sealed class CombatBuffTickSystem : YuoSystem<CombatEncounterComponent>, ICombatBuffTickPhase
{
    /// <summary>相位入口：从遭遇组件读取相位上下文并执行本相位结算。</summary>
    public override void Run(CombatEncounterComponent encounter)
        => Apply(encounter.PhaseContext!);

    /// <summary>战内回复沿既有 5 秒网格落账。</summary>
    internal const double TickSeconds = 5;

    /// <summary>每秒威胁成长沿 1 秒网格落账（嘲讽类周期性仇恨累积）。</summary>
    internal const double ThreatTickSeconds = 1;

    /// <summary>战内效果相位结算：先按各自网格结算周期效果（5s 面板回复 / 1s 每秒回血与威胁），再剔除到期 Buff。</summary>
    internal static void Apply(CombatPhaseContext context)
    {
        var encounter = context.Encounter;
        var at = context.EffectAt;
        // 顺序不可颠倒：到期时刻本身属于 Buff 生效区间（授予写入 ElapsedSeconds + duration）。
        // 若先剔除再结算，到期时刻恰好落在 5 秒网格上时该跳会被整段吞掉，10.0s「每秒每层 1 血」退化为 1 跳。
        var regenTick = Math.Abs(at / TickSeconds - Math.Round(at / TickSeconds)) <= 1e-9;
        var secondTick = Math.Abs(at / ThreatTickSeconds - Math.Round(at / ThreatTickSeconds)) <= 1e-9;
        var deferAlive = encounter.IsSymmetric;
        if (deferAlive) encounter.DeferAliveCountNotifications = true;
        try
        {
            if (regenTick || secondTick)
            {
                var statsBook = encounter.StatsBook;
                var recorder = encounter.ActionRecorder;
                // 结算顺序与原 Prepend(player) 一致：先全体盟友（成员序）后敌人；显式循环避免 Concat 迭代器分配。
                for (var i = 0; i < encounter.PlayerAllies.Count; i++)
                {
                    var unit = encounter.PlayerAllies[i];
                    var alive = unit.IsAlive;
                    Tick(unit, statsBook, recorder, at, regenTick, secondTick);
                    if (regenTick) CombatTraitReactions.ApplyXueqihuadun(encounter, unit, at);
                    if (alive != unit.IsAlive) encounter.NotifyAliveCountsChanged();
                    if (secondTick)
                    {
                        CombatTraitReactions.Tick(encounter, unit, at, ref context.Events);
                        if (at > 1e-9) unit.DecayBuffStacksPerSecond();
                    }
                }
                for (var i = 0; i < encounter.Enemies.Count; i++)
                {
                    var unit = encounter.Enemies[i];
                    var alive = unit.IsAlive;
                    Tick(unit, statsBook, recorder, at, regenTick, secondTick);
                    if (regenTick) CombatTraitReactions.ApplyXueqihuadun(encounter, unit, at);
                    if (alive != unit.IsAlive) encounter.NotifyAliveCountsChanged();
                    if (secondTick)
                    {
                        CombatTraitReactions.Tick(encounter, unit, at, ref context.Events);
                        if (at > 1e-9) unit.DecayBuffStacksPerSecond();
                    }
                }
                if (regenTick && at > 1e-9)
                    CombatTriggerMath.TickPeriodicFormations(encounter, at, ref context.Events);
            }
            if (at >= CombatEquipmentRules.XingyunTriggerAtSeconds - 1e-9)
                CombatEquipmentReactions.TickXingyun(encounter, at, ref context.Events);
            // 结算完毕后统一剔除到期 Buff：到期时刻所在边界已按完整效果结算，之后不再参与任何相位。
            for (var i = 0; i < encounter.PlayerAllies.Count; i++)
            {
                var ally = encounter.PlayerAllies[i];
                if (ally.Buffs.Count > 0) ally.RemoveBuffsWhere(buff => buff.ExpiresAtSeconds <= at + 1e-9);
            }
            for (var i = 0; i < encounter.Enemies.Count; i++)
            {
                var enemy = encounter.Enemies[i];
                if (enemy.Buffs.Count > 0) enemy.RemoveBuffsWhere(buff => buff.ExpiresAtSeconds <= at + 1e-9);
            }
        }
        finally
        {
            if (deferAlive) encounter.FlushAliveCountNotifications();
        }

        static void Tick(CombatantState unit, CombatUnitStatsBook? statsBook, ICombatActionRecorder? recorder,
            double at, bool regenTick, bool secondTick)
        {
            var buffs = unit.Buffs;
            var totalHealed = 0d;
            var totalMpRestored = 0d;
            var tianleiUpkeep = 0d;
            var xueshaUpkeep = 0d;
            // 每秒威胁成长：单位最大气血 × Σ(点数×层数)/100 直接累进基础威胁（与 threatGain 同通道）；
            // 与灵力回复同口径——倒地单位照常累积，复活后仇恨不回退。负值配置按减仇恨递减、0 托底。
            // 周期效果保持逐 Buff 列表序累加（面板值参与同一累加链，聚合缓存先求和会改变浮点结合序）。
            if (secondTick)
            {
                var threatPoints = 0d;
                var hpPerSecond = 0d;
                for (var i = 0; i < buffs.Count; i++)
                    Accumulate(buffs[i], BuffEffectChannel.ThreatPerSecondMaxHpPoints, ref threatPoints,
                        BuffEffectChannel.HpRegenPerSecond, ref hpPerSecond);
                if (threatPoints != 0)
                    unit.Threat = Math.Max(0, unit.Threat + unit.Stats.MaxHitpoints * threatPoints / 100);
                // 每秒回血独立于面板 5 秒自动回复通道：技能「每层每秒 N 血」沿 1 秒边界落账，
                // 不改写单位面板 hpRegen，避免 Buff 到期后面板值残留或被后续授予覆盖。
                if (hpPerSecond != 0 && unit.IsAlive)
                {
                    var hpBefore = unit.Hitpoints;
                    unit.Hitpoints = Math.Clamp(unit.Hitpoints + hpPerSecond, 0, unit.Stats.MaxHitpoints);
                    if (unit.Hitpoints > hpBefore)
                    {
                        var healed = unit.Hitpoints - hpBefore;
                        totalHealed += healed;
                        statsBook?.RecordHealing(unit, autoRegen: true, healed);
                    }
                    unit.SyncDerivedStacks();
                }
            }
            if (regenTick)
            {
                // 面板回复与战内 Buff 回复同口径：均为每 5 秒结算点一次；
                // 收口公式（总纲 §20.3）：(固定回复合计) × (1 + Σ后段比率)。
                double hp = unit.Stats.HpRegen, mp = unit.Stats.MpRegen;
                double hpPost = 0, mpPost = 0;
                for (var i = 0; i < buffs.Count; i++)
                {
                    Accumulate(buffs[i], BuffEffectChannel.HpRegen, ref hp, BuffEffectChannel.HpRegenPostRatio, ref hpPost);
                    Accumulate(buffs[i], BuffEffectChannel.MpRegen, ref mp, BuffEffectChannel.MpRegenPostRatio, ref mpPost);
                }
                hp *= 1 + hpPost;
                mp *= 1 + mpPost;
                // 阵亡单位气血锁 0 不结算回血，灵力回复照常入账（死亡灵力运转规约战内同构）。
                if (unit.IsAlive && hp != 0)
                {
                    var hitpointsBefore = unit.Hitpoints;
                    unit.Hitpoints = Math.Clamp(unit.Hitpoints + hp, 0, unit.Stats.MaxHitpoints);
                    // 周期回复计「自动回复」；负向回复（减益跳血）不归属任何单位，不入账。
                    if (unit.Hitpoints > hitpointsBefore)
                    {
                        var healed = unit.Hitpoints - hitpointsBefore;
                        totalHealed += healed;
                        statsBook?.RecordHealing(unit, autoRegen: true, healed);
                    }
                    unit.SyncDerivedStacks();
                }
                if (mp != 0)
                {
                    var mpBefore = unit.Manapoints;
                    unit.Manapoints = Math.Clamp(unit.Manapoints + mp, 0, unit.Stats.MaxManapoints);
                    if (unit.Manapoints > mpBefore)
                        totalMpRestored += unit.Manapoints - mpBefore;
                }
                // 阵盘维持消耗：天雷阵每5秒扣除 1% 最大法力，血煞阵每5秒扣除 1% 最大气血（保底1点防猝死）。
                if (unit.IsAlive && unit.BuffStacks("formation.tianlei") > 0)
                {
                    var mpBefore = unit.Manapoints;
                    unit.Manapoints = Math.Max(0, unit.Manapoints - unit.Stats.MaxManapoints * 0.01);
                    tianleiUpkeep = mpBefore - unit.Manapoints;
                }
                if (unit.IsAlive && unit.BuffStacks("formation.xuesha") > 0)
                {
                    var hpBefore = unit.Hitpoints;
                    unit.Hitpoints = Math.Max(1, unit.Hitpoints - unit.Stats.MaxHitpoints * 0.01);
                    xueshaUpkeep = hpBefore - unit.Hitpoints;
                    if (xueshaUpkeep > 0) unit.SyncDerivedStacks();
                }
            }
            if (recorder is not null && (totalHealed > 1e-9 || totalMpRestored > 1e-9 || tianleiUpkeep > 1e-9 || xueshaUpkeep > 1e-9))
            {
                recorder.BeginAction(at, unit, DuelRecordActionKind.Periodic);
                try
                {
                    if (totalHealed > 1e-9) recorder.RecordHeal(unit, unit, DuelRecordEffectKind.Heal, totalHealed);
                    if (totalMpRestored > 1e-9) recorder.RecordMana(unit, unit, DuelRecordEffectKind.ManaRestore, totalMpRestored);
                    if (tianleiUpkeep > 1e-9) recorder.RecordUpkeep(unit, tianleiUpkeep, "item.tianlei-formation-disk");
                    if (xueshaUpkeep > 1e-9) recorder.RecordUpkeep(unit, xueshaUpkeep, "item.xuesha-formation-disk");
                }
                finally
                {
                    recorder.EndAction();
                }
            }
        }

        /// <summary>把单个 Buff 上指定通道的层数放大值累进目标（按 Buff 实例列表序，与逐字段累加同序）。</summary>
        static void Accumulate(CombatBuffState buff, BuffEffectChannel channel, ref double first,
            BuffEffectChannel secondChannel, ref double second)
        {
            if (buff.Effects is null) return;
            for (var j = 0; j < buff.Effects.Count; j++)
            {
                var effect = buff.Effects[j];
                if (effect.Channel == channel) first += effect.Value * buff.Stacks;
                else if (effect.Channel == secondChannel) second += effect.Value * buff.Stacks;
            }
        }
    }
}

/// <summary>友方复活相位（order 110）：单个盟友倒地倒计时到期时恢复满气血并重新决策动作。</summary>
[SystemOrder(110)]
public sealed class CombatAllyRespawnSystem : YuoSystem<CombatEncounterComponent>, ICombatAllyRespawnPhase
{
    /// <summary>相位入口：从遭遇组件读取相位上下文并执行本相位结算。</summary>
    public override void Run(CombatEncounterComponent encounter)
        => Apply(encounter.PhaseContext!);

    /// <summary>友方复活相位：倒地倒计时到期的盟友恢复满气血、清空复活计时，未定动作的全体单位补决策。</summary>
    internal static void Apply(CombatPhaseContext context)
    {
        var encounter = context.Encounter;
        var ally = context.Ally ?? throw new InvalidOperationException("复活相位缺少盟友上下文。");
        ally.Hitpoints = ally.Stats.MaxHitpoints;
        ally.RespawnAtSeconds = double.PositiveInfinity;
        ally.RespawnDeadlineSeconds = double.PositiveInfinity;
        encounter.NotifyAliveCountsChanged();
        CombatActSystem.DecideInitialActions(encounter);
        // 复活标记分流：本机成员走 PlayerRespawns（沿用单人写回口径），其余成员进盟友标记列表。
        if (context.AllyIndex == encounter.SelfIndex)
            (context.PlayerRespawns ??= []).Add(encounter.ElapsedSeconds);
        else
            (context.AllyRespawns ??= []).Add((context.AllyIndex, encounter.ElapsedSeconds));
    }
}

/// <summary>友方出手相位（order 120）：单个盟友结算待完成动作（普攻/吟唱完成的技能）后决策下一动作。</summary>
[SystemOrder(120)]
public sealed class CombatAllyActSystem : CombatActSystem, ICombatAllyActPhase
{
    /// <summary>相位入口：从遭遇组件读取相位上下文并执行本相位结算。</summary>
    public override void Run(CombatEncounterComponent encounter)
        => Apply(encounter.PhaseContext!);

    /// <summary>
    /// 友方出手相位：先结算当前盟友待完成动作（普攻或吟唱完成的技能），再决策下一动作。
    /// 随机侧位按成员下标固定分配（成员 0 沿用单人位 0，其余成员高位偏移），
    /// 与所在分片/在线状态无关，保证各成员重放同一剧本。
    /// </summary>
    internal static void Apply(CombatPhaseContext context)
    {
        var encounter = context.Encounter;
        var ally = context.Ally ?? throw new InvalidOperationException("出手相位缺少盟友上下文。");
        var side = AllySide(context.AllyIndex);
        var allies = encounter.PlayerAllies;
        ResolvePending(encounter, ally, allies, encounter.Enemies,
            SelectEnemyTarget(encounter, side, ally.AttackCount, 3), side, ref context.Events);
        DecideNextAction(encounter, ally, allies, encounter.Enemies,
            SelectEnemyTarget(encounter, side, ally.AttackCount, 3));
    }
}

/// <summary>
/// 敌方出手相位（order 130）：与玩家同构，先结算待完成动作再决策下一动作。
/// 目标在玩家方友军上按有效威胁轮盘抽取（通道 18/19），多盟友下威胁权重自动生效。
/// </summary>
[SystemOrder(130)]
public sealed class CombatEnemyActSystem : CombatActSystem, ICombatEnemyActPhase
{
    /// <summary>相位入口：从遭遇组件读取相位上下文并执行本相位结算。</summary>
    public override void Run(CombatEncounterComponent encounter)
        => Apply(encounter.PhaseContext!);

    /// <summary>敌方出手相位：与玩家同构，先结算待完成动作再决策下一动作。
    /// 目标在玩家方友军上按有效威胁轮盘抽取（通道 18/19）；单盟友提前返回不掷点，
    /// 与固定锁定玩家逐位等价，多盟友（召唤物/组队）下威胁权重自动生效。</summary>
    internal static void Apply(CombatPhaseContext context)
    {
        var encounter = context.Encounter;
        var enemy = context.Enemy!;
        var side = (ulong)(1 + context.EnemyIndex);
        var target = SelectTarget(encounter.PlayerAllies, encounter.Seed, side, enemy.AttackCount, 18);
        ResolvePending(encounter, enemy, encounter.Enemies, encounter.PlayerAllies, target,
            side, ref context.Events);
        DecideNextAction(encounter, enemy, encounter.Enemies, encounter.PlayerAllies,
            SelectTarget(encounter.PlayerAllies, encounter.Seed, side, enemy.AttackCount, 19));
    }
}

/// <summary>
/// 友方倒地相位（order 140）：单个盟友阵亡瞬间进入复活倒计时并作废其吟唱；
/// 若构成全灭则按单人口径作废全场吟唱。死亡时刻按本机/队友分流记录。
/// </summary>
[SystemOrder(140)]
public sealed class CombatAllyDownedSystem : YuoSystem<CombatEncounterComponent>, ICombatAllyDownedPhase
{
    /// <summary>相位入口：从遭遇组件读取相位上下文并执行本相位结算。</summary>
    public override void Run(CombatEncounterComponent encounter)
        => Apply(encounter.PhaseContext!);

    /// <summary>
    /// 友方倒地相位：倒地盟友进入复活倒计时，自身吟唱作废退还；
    /// 全灭瞬间（单人恒成立）全场吟唱作废，与单人口径逐位一致。
    /// </summary>
    internal static void Apply(CombatPhaseContext context)
    {
        var encounter = context.Encounter;
        var ally = context.Ally ?? throw new InvalidOperationException("倒地相位缺少盟友上下文。");
        ally.RespawnAtSeconds = encounter.ElapsedSeconds + encounter.PlayerRespawnSeconds;
        // 等待硬上限：阵亡时刻 + 2 × 复活读条。策略条件互等（A 等 B、B 等 A）时到点强制起身，
        // 战场必然推进；读条为 0（团灭即败遭遇）时上限恒为 +∞，不引入等待语义。
        ally.RespawnDeadlineSeconds = encounter.PlayerRespawnSeconds > 0
            ? encounter.ElapsedSeconds + encounter.PlayerRespawnSeconds * 2
            : double.PositiveInfinity;
        if (encounter.IsAllAlliesDowned) InterruptCasts(encounter);
        else InterruptCast(ally);
        if (context.AllyIndex == encounter.SelfIndex)
            (context.PlayerDeaths ??= []).Add(encounter.ElapsedSeconds);
        else
            (context.AllyDeaths ??= []).Add((context.AllyIndex, encounter.ElapsedSeconds));
    }

    /// <summary>全灭瞬间全场吟唱作废：未完成的吟唱视为未释放，退还起手预扣灵力且该槽不进入冷却。</summary>
    private static void InterruptCasts(CombatEncounterState encounter)
    {
        // 处理顺序与原 Prepend(player) 一致：先全体盟友（成员序）后敌人。
        for (var i = 0; i < encounter.PlayerAllies.Count; i++) InterruptCast(encounter.PlayerAllies[i]);
        for (var i = 0; i < encounter.Enemies.Count; i++) InterruptCast(encounter.Enemies[i]);
    }

    /// <summary>作废单个单位未完成的吟唱：视为未释放，退还起手预扣灵力与气血且该槽不进入冷却。</summary>
    private static void InterruptCast(CombatantState unit)
    {
        var pending = unit.PendingSkillIndex;
        unit.PendingSkillIndex = -1;
        if (pending < 0 || pending >= unit.Skills.Count) return;
        var ability = unit.Skills[pending].Ability;
        unit.Manapoints = Math.Min(unit.Stats.MaxManapoints,
            unit.Manapoints + AbilityNumber(ability, "manaCost"));
        var hpCostRatio = AbilityNumber(ability, "hpCostMaxHpRatio");
        if (hpCostRatio > 0 && unit.IsAlive)
        {
            unit.Hitpoints = Math.Min(unit.Stats.MaxHitpoints, unit.Hitpoints + unit.Stats.MaxHitpoints * hpCostRatio);
            unit.SyncDerivedStacks();
        }
        if (unit.SkillCooldownUntil is { } cooldowns && pending < cooldowns.Length)
            cooldowns[pending] = 0;
    }
}

/// <summary>终局裁决相位（order 150）：按双方存活状态更新战局结果，是每个自然边界的收尾派发点。</summary>
[SystemOrder(150)]
public sealed class CombatOutcomeSystem : YuoSystem<CombatEncounterComponent>, ICombatOutcomePhase
{
    /// <summary>相位入口：从遭遇组件读取相位上下文并执行本相位结算。</summary>
    public override void Run(CombatEncounterComponent encounter)
        => Apply(encounter.PhaseContext!);

    /// <summary>
    /// 按双方存活状态裁决战局；原地复活待触发期间全灭不算终局（保持 Running，任一盟友起身后统一裁定）。
    /// </summary>
    internal static void Apply(CombatPhaseContext context)
    {
        var encounter = context.Encounter;
        encounter.Outcome = (AnyAlive(encounter.PlayerAllies), AnyAlive(encounter.Enemies)) switch
        {
            // 原地复活待触发期间全灭不是终局（秘境全员团灭即败模式除外）：敌方残存或被持续伤害跳死全灭都保持 Running，起身后统一裁定。
            (false, _) when !encounter.WipeEndsBattle && double.IsFinite(encounter.NextAllyRespawnAtSeconds) => CombatOutcome.Running,
            (true, true) => CombatOutcome.Running,
            (true, false) => CombatOutcome.PlayerWon,
            (false, true) => CombatOutcome.EnemyWon,
            _ => CombatOutcome.Draw
        };
        if (encounter.Outcome != CombatOutcome.Running)
            CombatTraitReactions.SettleWaveEndShields(encounter, ref context.Events);
    }
}

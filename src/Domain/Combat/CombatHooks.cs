using System.Text.Json;

namespace Domain.Combat;

/// <summary>
/// 战斗反应效果参数包：单位随战携带的「攻击后/受击后」衍生效果强度集合。
/// 打包为单一记录挂载在 <see cref="CombatantStats.Effects"/> 上，后续新增效果
/// 只需增加字段，无需改动结算签名、快照结构与钩子接口。
/// 强度来源：装备 flatStats 点数键与怪物配表，经属性解析折算写入。
/// </summary>
/// <param name="HpDrainPoints">气血汲取点数：命中后按「实伤 × 点数/100」回血（Linear 非负钳制，普攻与技能同构）。</param>
/// <param name="MpDrainPoints">灵力汲取点数：命中后按「实伤 × 点数/100」从目标灵力池偷取灵力。</param>
/// <param name="DamageReflectPoints">伤害反弹点数：受击落账后按自身有效双抗之和乘以「点数/100」作为反弹物理威力。</param>
/// <param name="HealingBonusPoints">治疗增幅点数（Linear）：施放治疗技能时按 1+点数/100 放大治疗量。</param>
/// <param name="ThreatOnTakenPoints">受击涨威胁点数：受到伤害（命中）时按攻击方面板原始伤害 ×点数/100 累积自身威胁。</param>
public sealed record CombatEffectProfile(
    double HpDrainPoints = 0,
    double MpDrainPoints = 0,
    double DamageReflectPoints = 0,
    double HealingBonusPoints = 0,
    double ThreatOnTakenPoints = 0)
{
    /// <summary>全部效果为零的空参数包。</summary>
    public static CombatEffectProfile Empty { get; } = new();

    /// <summary>校验全部效果强度为有限非负数；非法时抛出 InvalidArgument。</summary>
    internal void Validate()
    {
        if (!double.IsFinite(HpDrainPoints) || HpDrainPoints < 0
            || !double.IsFinite(MpDrainPoints) || MpDrainPoints < 0
            || !double.IsFinite(DamageReflectPoints) || DamageReflectPoints < 0
            || !double.IsFinite(HealingBonusPoints) || HealingBonusPoints < 0
            || !double.IsFinite(ThreatOnTakenPoints) || ThreatOnTakenPoints < 0)
            throw new DomainException(DomainErrorCode.InvalidArgument, "战斗反应效果参数无效。");
    }
}

/// <summary>
/// 单次攻击结算上下文：行动标识、攻击方、受击方、技能信息与结算中间量打包传递。
/// 触发器派发期间就地读写本对象；触发器禁止另起随机源或读取墙钟，
/// 随机判定一律走 <see cref="NextRoll"/> 的确定性通道。
/// </summary>
public sealed class CombatHitContext
{
    internal ArenaEventDetail? Arena { get; set; }
    /// <summary>转疗伤害及转换中的物理技能已构造完整威力，不复加遗留物攻 Buff。</summary>
    public bool FinalSkillPower { get; init; }

    /// <summary>当前遭遇战（含种子、敌方阵容与终局裁决）。</summary>
    public required CombatEncounterState Encounter { get; init; }
    /// <summary>攻击方运行时状态（气血/灵力/威胁就地可变）。</summary>
    public required CombatantState Attacker { get; init; }
    /// <summary>受击方运行时状态。</summary>
    public required CombatantState Target { get; init; }
    /// <summary>本次攻击生效的攻击方面板（技能为折算面板）；判定前可整体替换。</summary>
    public required CombatantStats AttackStats { get; set; }
    /// <summary>技能来源标识；null 表示普通攻击。</summary>
    public string? AbilityId { get; init; }
    /// <summary>本次攻击是否由「移形」提供 2× 命中加倍（仅伤害型技能触发）。</summary>
    public bool DoubleAccuracy { get; init; }
    /// <summary>本次攻击是否无法被闪避（如五阶寂灭黑雷强制命中）。</summary>
    public bool CannotEvade { get; init; }
    /// <summary>对护盾的破盾效率倍率（如四阶都天神雷为 2.0，击碎护盾后溢出仍按未耗尽原伤 1× 扣血）。</summary>
    public double ShieldDamageMultiplier { get; init; } = 1.0;
    /// <summary>零直伤标志（如「灼心」：仅判定破招/化解与命中，不计攻击力、固定伤害与暴击直伤）。</summary>
    public bool ZeroDirectDamage { get; init; }
    /// <summary>独立终伤额外乘区（如「天罡断岳」消耗天罡层数按 1+0.20×层数 在吃到天罡自身增伤后再独立放大）。</summary>
    public double PostFinalDamageMultiplier { get; init; } = 1.0;
    /// <summary>友伤标志（攻击方与受击方同阵营，含自伤）：只派发攻击方侧命中反应，受击方侧反伤/受击涨威胁/阵盘反击不生效，且不累积威胁（总纲 §7.8.2-3）。</summary>
    public bool FriendlyFire { get; init; }
    /// <summary>是否技能结算（AbilityId 非空）。</summary>
    public bool IsSkill => AbilityId is not null;
    /// <summary>攻击方阵营侧位（确定性抽样维度）。</summary>
    public required ulong Side { get; init; }
    /// <summary>出手计数（确定性抽样维度）。</summary>
    public required double Count { get; init; }
    /// <summary>结算发生的战斗时钟秒数。</summary>
    public required double AtSeconds { get; init; }

    /// <summary>命中判定结果（由核心结算填充）。</summary>
    public bool Hit { get; set; }
    /// <summary>暴击判定结果。</summary>
    public bool Critical { get; set; }
    /// <summary>破防判定结果（攻方破拆胜出）。</summary>
    public bool Broken { get; set; }
    /// <summary>招架判定结果（守方招架胜出）。</summary>
    public bool Parried { get; set; }
    /// <summary>最终结算伤害；落账前触发器可改写（护盾/上限/免死），引擎按非负夹取落账。</summary>
    public double Damage { get; set; }
    /// <summary>最终实际扣除生命值，排除溢出伤害，供蓄意与燃魂读取。</summary>
    public double ActualDamage { get; set; }
    /// <summary>减免链前原始威力（普攻 <c>AttackPower ×(1+普攻增幅点数/100)</c>，技能取并入增幅后的出手威力，由核心结算填充）；
    /// 未命中时仍有值，触发器须以 <see cref="Hit"/> 决定生效。力微饭否类「减免前」口径读此字段。</summary>
    public double RawDamage { get; set; }

    /// <summary>触发器产出的衍生事件（汲取回血、反伤跳字等）；在主事件之后按序并入。</summary>
    public List<CombatEvent>? DerivedEvents { get; set; }

    // 0~15 号通道为核心结算保留（命中/暴击/破防招架/目标抽取），触发器通道自 64 起递增。
    private ulong _rollChannel = 64;

    /// <summary>取下一个触发器专属确定性随机数；通道按序递增，结果与快照恢复无关。</summary>
    public double NextRoll() => DeterministicRoll.Next(Encounter.Seed, Side, Count, _rollChannel++);

    /// <summary>追加一条衍生战斗事件。</summary>
    public void Emit(CombatEvent combatEvent) => (DerivedEvents ??= []).Add(combatEvent);
}

/// <summary>
/// 战斗触发器种类：每种对应一组消费系统/内联数学实现，由战斗边界在固定点派发。
/// 新增种类必须同时落：PendingCombatTrigger 生产点、派发映射与等价内联数学路径。
/// </summary>
public enum CombatTriggerKind
{
    /// <summary>伤害落账后：吸血/吸蓝（攻击方组件）与反伤（受击方组件）。</summary>
    OnHit = 0,
}

/// <summary>
/// 一条待派发触发器：宿主单位 + 命中上下文 + 主事件落点。
/// Unit 为宿主的纯领域状态引用；UnitEntityId 为其 ECS 实体标识（未挂实体时为 -1）。
/// Events/MainEventIndex 指向本条命中在结果事件流中的主事件槽位，派发完毕后由派发方
/// 回填双方灵力真值并按序并入 Context.DerivedEvents。
/// 该类型是纯数据记录，不参与序列化。
/// </summary>
public sealed record PendingCombatTrigger(
    CombatTriggerKind Kind,
    long UnitEntityId,
    CombatantState Unit,
    CombatHitContext Context,
    List<CombatEvent> Events,
    int MainEventIndex);

/// <summary>一次敌对攻击行为对正在吟唱的存活目标触发的增益；不以命中或实伤为条件。</summary>
public readonly record struct CombatChannelingAttacked(
    CombatEncounterState Encounter, CombatantState Attacker, CombatantState Target,
    JsonElement BuffSpec, double AtSeconds, double LevelGrowth, string AbilityId);

/// <summary>燃魂生效：层数已经按来源及资格折算，保留原施加时刻和伤害归属。</summary>
public readonly record struct CombatRanhunApplication(
    CombatEncounterState Encounter, CombatantState Attacker, CombatantState Target, double Stacks, double AtSeconds);

/// <summary>固定战斗事件的同步消费口；事件各有自己的强类型负载。</summary>
public interface ICombatTriggerSink
{
    /// <summary>按入队顺序清空并结算 <see cref="CombatEncounterState.PendingTriggers"/>。</summary>
    void Drain(CombatEncounterState encounter);

    /// <summary>一次已提交的存活人数变化；只在存在定格监听时生产。</summary>
    void AliveCountsChanged(CombatEncounterState encounter);

    /// <summary>完成一次对合格目标的攻击行为；消费原吟唱增益。</summary>
    void ChannelingAttacked(in CombatChannelingAttacked reaction);

    /// <summary>存活的坚决持有者经实际受伤结算；同刻波末传入该单位的合计命中数。</summary>
    void JianjueDamageTaken(CombatEncounterState encounter, CombatantState target, int hits);

    /// <summary>受击者按实际扣血获得蓄意；同刻波末传入已按逐击取整累积的层数。</summary>
    void XuyiDamageTaken(CombatEncounterState encounter, CombatantState target, double stacks);

    /// <summary>向指定承受者实际施加燃魂，不重复执行攻击或命中。</summary>
    void RanhunApplied(in CombatRanhunApplication application);
}

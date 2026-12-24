using System.Text.Json;

namespace Domain.Combat;

/// <summary>单次破境的不可变检查点。两段共享战斗时钟，以转场时刻为结婴整秒网格原点。</summary>
public sealed record PoJingTrial(string Stage, string EnemyName)
{
    public const string ActionId = "action.combat.pojing";
    public const string EncounterId = "encounter.pojing";
    public const string EnemyId = "enemy.pojing";
    public const string SuiDan = "suidan", JieYing = "jieying", XinMo = "xinmo";
    public const double LimitSeconds = 300;
    public double StageStart { get; init; }
    public double Progress { get; init; }
    public double DanMaxHp { get; init; }
    public double WindowSeconds { get; init; }
    public int Threshold { get; init; }
    public double SupplyTicks { get; init; }
    public CombatantStats? OpeningStats { get; init; }
    public PoJingMedicine? Medicine { get; init; }
    public PoJingMedicine? SelfMedicine { get; init; }

    public CombatantStats EnemyStats() => Stage == XinMo ? OpeningStats! : new CombatantStats(DanMaxHp, 0, 0, 1000)
    {
        MaxManapoints = 2 * DanMaxHp,
        HpRegen = OpeningStats!.HpRegen + OpeningStats.MpRegen
    };
}

/// <summary>心魔使用开局实有库存副本，槽位计时均为战斗时钟绝对值。</summary>
public sealed record PoJingMedicine(DuelConsumableSlotSnapshot[] Slots, Dictionary<string, double> Balances,
    IReadOnlyDictionary<string, JsonElement[]>? Triggers, double StrikeUseCount = 0);

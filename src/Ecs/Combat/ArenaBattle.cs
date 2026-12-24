using Domain.Combat;

namespace DaoHua.Ecs;

/// <summary>竞技场专用镜像、伤害乘区和同分裁决。所有行动仍由对称斗法的实体系统执行。</summary>
internal static class ArenaBattle
{
    internal const double Duration = 360;

    internal static DuelCombatant[] Side(DuelCombatant owner, DuelCombatant? yuanshen)
        => yuanshen is null ? [Prepare(owner)]
            : [Prepare(owner), Prepare(yuanshen with { ConsumableSlots = [], ConsumableTriggers = null })];

    private static DuelCombatant Prepare(DuelCombatant source)
    {
        var slots = source.ConsumableSlots?.Select(slot => slot with
        {
            InitialCooldownRemainingSeconds = 0,
            InitialSustainedRemainingSeconds = 0,
            ConsumableEffectPoints = 0
        }).ToArray();
        return source with
        {
            StagedItems = [], ExternalBuffs = null, SnapshotAtUnixSeconds = 0,
            JindanMana = source.MaxJindanMana, FabaoMana = 0,
            ConsumableSlots = slots,
            ItemBalances = slots?.Select(slot => slot.ItemId).Distinct(StringComparer.Ordinal)
                .ToDictionary(id => id, _ => 999d, StringComparer.Ordinal)
        };
    }

    internal static double DamageMultiplier(double elapsed)
    {
        // 末分钟经过 t 现实秒时，战斗时钟为 180 + 2t + t²/60。直接比较整档边界，避免逆解舍入掉档。
        elapsed += 1e-9;
        if (elapsed < 60) return 1;
        if (elapsed < 180) return 1.5 + Math.Floor((elapsed - 60) / 20) / 10;
        var steps = 0;
        for (var t = 10; t <= 60 && elapsed >= 180 + 2 * t + t * t / 60d; t += 10) steps++;
        return 2.1 + steps / 10d;
    }

    internal static ArenaEventDetail? Detail(CombatEncounterState encounter, string kind)
        => encounter.ArenaEffectiveDamage is null ? null : new(kind);

    /// <summary>按实际扣除量记分；同刻波次只能在提交阶段记一次，不能计入预演或过量伤害。</summary>
    internal static void Record(CombatEncounterState? encounter, CombatantState attacker, CombatantState target,
        double actual, double absorbed, ArenaEventDetail? detail)
    {
        if (detail is not null)
        {
            detail.HpLost = actual;
            detail.ShieldAbsorbed = absorbed;
        }
        if (encounter?.ArenaEffectiveDamage is { } scores && attacker.Side != target.Side)
            scores[(int)attacker.Side] += actual + absorbed;
    }

    internal static CombatOutcome Decide(CombatEncounterState encounter)
    {
        var scores = encounter.ArenaEffectiveDamage!;
        var result = scores[(int)CombatSide.SideA].CompareTo(scores[(int)CombatSide.SideB]);
        // 参赛席位按总剩余气血 / 总上限比较，临时召唤物不属于参赛席位。
        static double Ratio(IEnumerable<CombatantState> side)
        {
            var members = side.Where(unit => unit.Kind == CombatantKind.Player);
            return members.Sum(unit => unit.Hitpoints) / members.Sum(unit => unit.Stats.MaxHitpoints);
        }
        if (result == 0) result = Ratio(encounter.SideA).CompareTo(Ratio(encounter.SideB));
        if (result == 0) result = DeterministicCombatEngine.Roll(encounter.Seed, 0, 0, 0x4152454E41) < 0.5 ? 1 : -1;
        return result > 0 ? CombatOutcome.PlayerWon : CombatOutcome.EnemyWon;
    }
}

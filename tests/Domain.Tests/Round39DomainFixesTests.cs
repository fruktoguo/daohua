using Domain.Combat;
using Domain.Common;
using Domain.GameData;
using Domain.Player;
using Xunit;

namespace Domain.Tests;

/// <summary>
/// 第 39 轮领域层回归单测：
/// 1. <c>GA-FIX-20261212-31</c>：<see cref="ActionReportBook.HasOrphanDuelReservation"/> 无副作用只读孤儿预约检测；
/// 2. <c>GA-FIX-20261212-32</c>：<see cref="CombatantState.EffectiveStats"/> 与 <see cref="CombatantState.ResolveDisplayStats"/> 的 <c>SpellAttack</c> 非负下限夹取。
/// </summary>
public sealed class Round39DomainFixesTests
{
    private static readonly DateTimeOffset Baseline = new(2026, 12, 12, 0, 0, 0, TimeSpan.Zero);

    /// <summary>
    /// <c>GA-FIX-20261212-32</c>：当减法攻 Debuff 绝对值超过基础法攻时，<see cref="CombatantState.EffectiveStats"/> 与
    /// <see cref="CombatantState.ResolveDisplayStats"/> 均必须将 <c>SpellAttack</c> 夹取至 <c>0</c>，避免负法攻吞噬混合伤害中的物攻/固伤。
    /// </summary>
    [Fact]
    public void CombatantState_EffectiveStats_AndResolveDisplayStats_ClampNegativeSpellAttackToZero()
    {
        var baseStats = CombatantStats.Create(500, 80, 20, 1.0, accuracy: 1000) with
        {
            SpellAttack = 120d
        };
        var unit = new CombatantState("mage", baseStats);
        var heavyDebuff = new CombatBuffState(
            "buff.cripple-spell",
            30d,
            1d,
            "封灵蚀魂",
            Effects:
            [
                new BuffEffect(BuffEffectChannel.SpellAttackPower, -500d),
                new BuffEffect(BuffEffectChannel.AttackPower, -15d)
            ]);
        unit.SetBuff(heavyDebuff);

        var effective = unit.EffectiveStats;
        var display = CombatantState.ResolveDisplayStats(baseStats, unit.Buffs);

        Assert.Equal(65d, effective.AttackPower, 9);
        Assert.Equal(0d, effective.SpellAttack, 9);
        Assert.Equal(65d, display.AttackPower, 9);
        Assert.Equal(0d, display.SpellAttack, 9);

        // 校验折叠后的面板自身亦通过 CombatantStats 非负不变量检查。
        effective.Validate();
        display.Validate();
    }

    /// <summary>
    /// <c>GA-FIX-20261212-31</c>：验证 <see cref="ActionReportBook.HasOrphanDuelReservation"/> 纯只读无副作用，
    /// 且与 <see cref="ActionReportBook.PruneOrphanDuelReservation"/> 判定口径完全一致。
    /// </summary>
    [Fact]
    public void ActionReportBook_HasOrphanDuelReservation_IsSideEffectFreeAndMatchesPruneSemantics()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "斗法校验修士", Baseline, catalog.Fingerprint);
        player.SkipTutorial();
        player.ConsumeDirtySections();

        Assert.False(ActionReportBook.HasOrphanDuelReservation(player));

        player.Duel.ActiveDuelId = "duel.orphan-1";
        player.ConsumeDirtySections();

        Assert.True(ActionReportBook.HasOrphanDuelReservation(player));
        Assert.Equal("duel.orphan-1", player.Duel.ActiveDuelId);
        Assert.Empty(player.DirtySections);

        Assert.True(ActionReportBook.PruneOrphanDuelReservation(player));
        Assert.Null(player.Duel.ActiveDuelId);
        Assert.Contains(PlayerSectionKind.Duel, player.DirtySections);
    }
}

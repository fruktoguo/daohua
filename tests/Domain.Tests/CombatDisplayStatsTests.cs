using Domain.Combat;
using Domain.Common;
using Domain.GameData;
using Domain.Player;
using Xunit;

namespace Domain.Tests;

/// <summary>
/// 战内实时展示属性折叠（<see cref="CombatantState.ResolveDisplayStats"/>）与
/// 入战特质定格解析（<see cref="PlayerAttributeResolver.ResolveForCombat(PlayerAggregateState, GameDataCatalog, CombatTraitState)"/>）单测。
/// </summary>
public sealed class CombatDisplayStatsTests
{
    [Fact]
    public void MonsterStatsKeyFollowsTheDefinitionAndCurrentUnitKind()
    {
        var unit = new CombatantState("enemy:0", CombatantStats.Create(100, 20, 5, 2));
        Assert.Equal(unit.Id, CombatUnitStatsBook.KeyOf(unit));
        unit.DefinitionId = "monster.first";
        var first = CombatUnitStatsBook.KeyOf(unit);
        Assert.Equal("monster:monster.first", first);
        Assert.Same(first, CombatUnitStatsBook.KeyOf(unit));
        unit.Kind = CombatantKind.Summon;
        Assert.Equal(unit.Id, CombatUnitStatsBook.KeyOf(unit));
        unit.DefinitionId = "monster.second";
        unit.Kind = CombatantKind.Monster;
        Assert.Equal("monster:monster.second", CombatUnitStatsBook.KeyOf(unit));
        unit.DefinitionId = null;
        Assert.Equal(unit.Id, CombatUnitStatsBook.KeyOf(unit));
    }

    [Fact]
    public void ShenhuaWuyue_HalvesFinalCapsOnceAndOnlyClampsExcess()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "五岳", DateTimeOffset.UnixEpoch, catalog.Fingerprint);
        player.Progression.TraitIds.Add("trait.jinqiangguijan");
        var before = PlayerAttributeResolver.Apply(player, catalog);
        player.Resources.Hitpoints = before.MaxHitpoints * 0.3;
        player.Resources.Manapoints = before.MaxManapoints;
        player.Progression.TraitIds.Add(CombatTraitRules.ShenhuaWuyueTraitId);
        PlayerAttributeResolver.Apply(player, catalog);
        var panel = PlayerAttributeResolver.Apply(player, catalog);
        Assert.Equal(before.MaxHitpoints / 2, panel.MaxHitpoints);
        Assert.Equal(before.MaxManapoints / 2, panel.MaxManapoints);
        var effective = CombatantState.ResolveDisplayStats(panel.ToCombatant(0), null);
        Assert.Equal(before.Armor + before.PhysicalAttack + before.SpellAttack
            + before.MaxHitpoints * 0.10 + before.MaxManapoints * 0.05, effective.Defense, 9);
        Assert.Equal(0, effective.AttackPower);
        Assert.Equal(0, effective.SpellAttack);
        player.Progression.TraitIds.Remove(CombatTraitRules.ShenhuaWuyueTraitId);
        PlayerAttributeResolver.Apply(player, catalog);
        Assert.Equal(before.MaxHitpoints, player.Resources.MaxHitpoints);
        Assert.Equal(before.MaxManapoints, player.Resources.MaxManapoints);
        Assert.Equal(before.MaxHitpoints * 0.3, player.Resources.Hitpoints);
        Assert.Equal(before.MaxManapoints / 2, player.Resources.Manapoints);
    }

    [Fact]
    public void Derivation_TracksSourceAndTargetWithoutFeedingExtraValuesBack()
    {
        var panel = CombatantStats.Create(1000, 100, 80, 2) with { SpellAttack = 1000 };
        var unit = new CombatantState("player", panel);
        unit.SetBuff(new(AttackConversionRules.YangId, 60, 50));
        Assert.Equal(350, unit.EffectiveStats.AttackPower);
        unit.SetBuff(new("buff.test", 20, Effects: [new(BuffEffectChannel.SpellAttackPostRatio, 0.5),
            new(BuffEffectChannel.AttackPowerPostRatio, -1), new(BuffEffectChannel.ConvertedAttackPower, 100)]));
        Assert.Equal((100 + 375 + 100) * 0.5, unit.EffectiveStats.AttackPower);
        Assert.Equal(0, unit.EffectiveStats.SpellAttack);
        Assert.Equal(unit.EffectiveStats, CombatantState.ResolveDisplayStats(unit.Stats, unit.Buffs));
        unit.RemoveBuffsWhere(b => b.BuffId == AttackConversionRules.YangId);
        unit.SetBuff(new(AttackConversionRules.YinId, 60, 150));
        // 只从 100 × 0.5 派生，不能把额外物攻 100 再折成术攻。
        Assert.Equal((1000 + 37) * 1.5, unit.EffectiveStats.SpellAttack);
        unit.RefreshStats(panel with { AttackPower = 200 });
        Assert.Equal((1000 + 75) * 1.5, unit.EffectiveStats.SpellAttack);
        unit.RemoveBuffsWhere(b => b.BuffId == "buff.test");
        Assert.Equal(1150, unit.EffectiveStats.SpellAttack);
    }

    [Theory]
    [InlineData(1, 1.00)]
    [InlineData(2, 1.05)]
    [InlineData(3, 1.10)]
    [InlineData(20, 1.95)]
    public void AdaptiveArmor_UsesBothBattleModifiersAndPreservesRawPanel(int level, double rate)
    {
        var panel = CombatantStats.Create(1000, 100, 80, 2) with
        {
            Traits = [CombatTraitRules.ShiyingZhuangjiaTraitId], MagicResistance = 120,
            TraitLevels = new Dictionary<string, int> { [CombatTraitRules.ShiyingZhuangjiaTraitId] = level },
            PhysicalDamageReductionPoints = 10, SpellDamageReductionPoints = 20,
            FixedPhysicalDamageReduction = 5, FixedSpellDamageReduction = 7
        };
        var unit = new CombatantState("player", panel);
        Assert.Equal(80 + 120 * rate, unit.EffectiveStats.Defense, 9);
        Assert.Equal(0, unit.EffectiveStats.MagicResistance);
        Assert.Equal(10 + 20 * rate, unit.EffectiveStats.PhysicalDamageReductionPoints, 9);
        Assert.Equal(0, unit.EffectiveStats.SpellDamageReductionPoints);
        Assert.Equal(5 + 7 * rate, unit.EffectiveStats.FixedPhysicalDamageReduction, 9);
        Assert.Equal(0, unit.EffectiveStats.FixedSpellDamageReduction);
        Assert.Equal(unit.EffectiveStats, CombatantState.ResolveDisplayStats(unit.Stats, null));
        unit.SetBuff(new("buff.test", 20, Effects: [new(BuffEffectChannel.MagicResistancePostRatio, 0.5),
            new(BuffEffectChannel.DefensePostRatio, -1)]));
        Assert.Equal((80 + 180 * rate) * 0.5, unit.EffectiveStats.Defense, 9);
        Assert.Equal(unit.EffectiveStats, CombatantState.ResolveDisplayStats(unit.Stats, unit.Buffs));
        Assert.Equal(120, unit.Stats.MagicResistance);
    }

    [Fact]
    public void ResolveDisplayStats_NoBuffsNoBonuses_ReturnsSameInstance()
    {
        var baseStats = CombatantStats.Create(1000, 100, 80, 2.0, 50, 40) with
        {
            MagicResistance = 60,
            Critical = 30,
            ParryResolve = 50,
            HpRegen = 20,
            MpRegen = 10
        };

        var result = CombatantState.ResolveDisplayStats(baseStats, null);

        Assert.Same(baseStats, result);
    }

    [Fact]
    public void ResolveDisplayStats_FoldsAllPanelChannelsConsistentWithCombatSettlement()
    {
        var baseStats = CombatantStats.Create(1000, 100, 80, 2.0, 50, 40) with
        {
            MagicResistance = 60,
            Critical = 20,
            CriticalDamagePoints = 50,
            ParryResolve = 100,
            HpRegen = 20,
            MpRegen = 10,
            AttackSpeedPoints = 10,
            ActionSpeedPoints = 5,
            TotalDamageBonusPoints = 15,
            DamageAbsorptionPoints = 10,
            ThreatBonusPoints = 20,
            Effects = new CombatEffectProfile(HealingBonusPoints: 12)
        };

        var buffs = new CombatBuffState[]
        {
            // 剑意：2 层后段物理攻击 +30%/层、暴击 +30%/层、暴伤 +30/层
            new("buff.jianyi", 30, Stacks: 2, Name: "剑意", Effects:
            [
                new(BuffEffectChannel.AttackPower, 10),
                new(BuffEffectChannel.AttackPowerPostRatio, 0.30),
                new(BuffEffectChannel.Critical, 5),
                new(BuffEffectChannel.CriticalPostRatio, 0.30),
                new(BuffEffectChannel.CriticalDamagePoints, 30)
            ]),
            // 破防（Instance，3 层也仅按单实例 -100 点即 100/(100+100)=×0.5 生效）+ 坚决（10 层护甲/法抗后段 +1%/层）
            new("buff.armor_break", 20, Stacks: 3, Name: "破防", Effects:
            [
                new(BuffEffectChannel.ResistancePoints, -100)
            ]),
            new("buff.jianjue", 20, Stacks: 10, Name: "坚决", Effects:
            [
                new(BuffEffectChannel.DefensePostRatio, 0.01),
                new(BuffEffectChannel.MagicResistancePostRatio, 0.01)
            ]),
            // 移形：3 层仅按单实例 +1.0 闪避后段；再叠 5 层麻痹（每层 -0.2 闪避与化解后段）
            new(CombatTraitRules.YixingBuffId, 20, Stacks: 3, Name: "移形", Effects:
            [
                new(BuffEffectChannel.EvasionPostRatio, 1.0)
            ]),
            new("buff.paralyze", 20, Stacks: 5, Name: "麻痹", Effects:
            [
                new(BuffEffectChannel.EvasionPostRatio, -0.2),
                new(BuffEffectChannel.ParryPostRatio, -0.2)
            ]),
            // 攻速/行速/增伤/免伤/威胁/治疗/命中/回复与回复后段乘区
            new("buff.war_song", 30, Stacks: 2, Name: "战歌", Effects:
            [
                new(BuffEffectChannel.Accuracy, 15),
                new(BuffEffectChannel.Evasion, 10),
                new(BuffEffectChannel.AttackSpeedPoints, 25),
                new(BuffEffectChannel.ActionSpeedPoints, 10),
                new(BuffEffectChannel.DamageBonusPoints, 20),
                new(BuffEffectChannel.DamageAbsorptionPoints, 15),
                new(BuffEffectChannel.ThreatPoints, 50),
                new(BuffEffectChannel.HealingBonusPoints, 10),
                new(BuffEffectChannel.HpRegen, 5),
                new(BuffEffectChannel.HpRegenPostRatio, 0.25),
                new(BuffEffectChannel.MpRegen, 4),
                new(BuffEffectChannel.MpRegenPostRatio, 0.5)
            ])
        };

        var display = CombatantState.ResolveDisplayStats(
            baseStats, buffs, threatBonusPoints: 30, bonusAbsorptionPoints: 8);

        // 与引擎 CombatantState.EffectiveStats 逐字段完全同源
        var liveUnit = new CombatantState("unit", baseStats);
        liveUnit.ReplaceBuffs(buffs);
        var engineEffective = liveUnit.EffectiveStats;

        Assert.Equal(engineEffective.AttackPower, display.AttackPower, 10);
        Assert.Equal(engineEffective.Accuracy, display.Accuracy, 10);
        Assert.Equal(engineEffective.Critical, display.Critical, 10);
        Assert.Equal(engineEffective.ActionSpeedPoints, display.ActionSpeedPoints, 10);
        Assert.Equal(engineEffective.CriticalDamagePoints, display.CriticalDamagePoints, 10);
        Assert.Equal(engineEffective.Effects.HealingBonusPoints, display.Effects.HealingBonusPoints, 10);
        Assert.Equal(engineEffective.Defense, display.Defense, 10);
        Assert.Equal(engineEffective.MagicResistance, display.MagicResistance, 10);
        Assert.Equal(engineEffective.Evasion, display.Evasion, 10);
        Assert.Equal(engineEffective.ParryResolve, display.ParryResolve, 10);

        // 校验独立结算点通道与精确公式值
        Assert.Equal((100 + 20) * 1.6, display.AttackPower, 10);
        Assert.Equal((20 + 10) * 1.6, display.Critical, 10);
        Assert.Equal(80 * 0.5 * 1.1, display.Defense, 10);
        Assert.Equal(60 * 0.5 * 1.1, display.MagicResistance, 10);
        // 移形(+1.0 单实例) + 麻痹(-1.0) = 0 -> PostSoftRatio(0) = 1.0；闪避 = (40 + 20) * 1.0 = 60
        Assert.Equal(60, display.Evasion, 10);
        // 化解后段 -1.0 -> 1 / (1 + 1) = 0.5 -> 100 * 0.5 = 50
        Assert.Equal(50, display.ParryResolve, 10);
        Assert.Equal(10 + 50, display.AttackSpeedPoints, 10);
        Assert.Equal(5 + 20, display.ActionSpeedPoints, 10);
        Assert.Equal(15 + 40, display.TotalDamageBonusPoints, 10);
        Assert.Equal(10 + 8 + 30, display.DamageAbsorptionPoints, 10);
        Assert.Equal(20 + 30 + 100, display.ThreatBonusPoints, 10);
        Assert.Equal((20 + 10) * 1.5, display.HpRegen, 10);
        Assert.Equal((10 + 8) * 2.0, display.MpRegen, 10);
    }

    [Fact]
    public void ResolveForCombat_AggregateState_UsesFrozenTraitsInsteadOfCurrentTraits()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var playerId = new PlayerId(Guid.Parse("50000000-0000-4000-8000-000000000001"));
        var baseState = PlayerAggregate.Create(
            playerId,
            new AccountId(playerId.Value),
            "测试修士",
            DateTimeOffset.UnixEpoch,
            catalog.Fingerprint).ExportState();

        var withTrait = baseState with
        {
            Progression = baseState.Progression with
            {
                TraitIds = ["trait.tiepihoujian"],
                UnlockedTraits = [new TraitProgressState("trait.tiepihoujian", 5, 0)]
            }
        };

        var outOfCombatWithTrait = PlayerAttributeResolver.Resolve(withTrait, catalog);
        var outOfCombatNoTrait = PlayerAttributeResolver.Resolve(baseState, catalog);
        // 战外换上了特质，但本场入战定格特质为空 -> ResolveForCombat 应与无特质面板完全一致
        var inCombatFrozen = PlayerAttributeResolver.ResolveForCombat(withTrait, catalog, CombatTraitState.Empty);

        Assert.NotEqual(outOfCombatNoTrait.Armor, outOfCombatWithTrait.Armor);
        Assert.Equal(outOfCombatNoTrait.Armor, inCombatFrozen.Armor, 10);
        Assert.Equal(outOfCombatNoTrait.MaxHitpoints, inCombatFrozen.MaxHitpoints, 10);
    }
}

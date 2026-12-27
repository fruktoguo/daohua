namespace Domain.Tests;

/// <summary>
/// Buff 效果通道模型门禁（总纲 §7.9.5.3）：聚合缓存与逐条求和基准等价、
/// 受控变更入口的缓存失效完整性，以及 buff-stacks 触发条件的运行时求值口径。
/// </summary>
public sealed class CombatBuffChannelTests
{
    private static CombatantState UnitWithBuffs(params CombatBuffState[] buffs)
    {
        var unit = new CombatantState("player",
            CombatantStats.Create(1000, 50, 10, 2, accuracy: 100, evasion: 5)
                with { MagicResistance = 10 });
        foreach (var buff in buffs) unit.AddBuff(buff);
        return unit;
    }

    [Fact]
    public void RebuildingTotalsClearsPreviousChannelsAndDoesNotWriteOtherUnits()
    {
        var left = UnitWithBuffs();
        var right = UnitWithBuffs();
        Assert.Equal(0, left.BuffTotal(BuffEffectChannel.AttackPower));
        Assert.Equal(0, right.BuffTotal(BuffEffectChannel.AttackPower));
        for (var cycle = 1; cycle <= 3; cycle++)
        {
            left.SetBuff(new("buff.same", 10, cycle, Effects: [new(BuffEffectChannel.HpRegen, 3)]));
            Assert.True(left.BuffRegenTickPending);
            Assert.False(left.BuffSecondTickPending);
            Assert.Equal(3 * cycle, left.BuffTotal(BuffEffectChannel.HpRegen));
            left.SetBuff(new("buff.same", 10, cycle, Effects: [new(BuffEffectChannel.HpRegenPerSecond, 2)]));
            Assert.Equal(0, left.BuffTotal(BuffEffectChannel.HpRegen));
            Assert.Equal(2 * cycle, left.BuffTotal(BuffEffectChannel.HpRegenPerSecond));
            Assert.False(left.BuffRegenTickPending);
            Assert.True(left.BuffSecondTickPending);
            Assert.False(right.BuffSecondTickPending);
            Assert.Equal(0, right.BuffTotal(BuffEffectChannel.HpRegenPerSecond));
            left.ReplaceBuffs([]);
            Assert.False(left.BuffSecondTickPending);
            Assert.Equal(0, left.BuffTotal(BuffEffectChannel.HpRegenPerSecond));
        }
    }

    /// <summary>
    /// 聚合缓存等价性：PerStack 通道按层数放大、Instance 通道（双抗破防）不放大，
    /// 各通道合计与手算基准逐位一致——防止聚合实现（StackMode/累加序）回归。
    /// </summary>
    [Fact]
    public void BuffTotalsMatchPerChannelExpectations()
    {
        var unit = UnitWithBuffs(
            new CombatBuffState("buff.a", 10, 2,
                Effects: [new BuffEffect(BuffEffectChannel.AttackPower, 3),
                    new BuffEffect(BuffEffectChannel.HpRegen, 4)]),
            new CombatBuffState("buff.b", 10, 5,
                Effects: [new BuffEffect(BuffEffectChannel.ResistancePoints, -400)]));
        Assert.Equal(6, unit.BuffTotal(BuffEffectChannel.AttackPower));
        Assert.Equal(8, unit.BuffTotal(BuffEffectChannel.HpRegen));
        Assert.Equal(-400, unit.BuffTotal(BuffEffectChannel.ResistancePoints));
        // 折叠面板：攻力 +6，双抗 ×0.2（-400 点 Linear 收口）。
        Assert.Equal(56, unit.EffectiveStats.AttackPower);
        Assert.Equal(2, unit.EffectiveStats.Defense);
        Assert.Equal(2, unit.EffectiveStats.MagicResistance);
    }

    [Fact]
    public void MizongFormationEvasionBuffFoldsIntoEffectiveStats()
    {
        var unit = UnitWithBuffs(
            new CombatBuffState("formation.mizong", 300, 1,
                Effects: [
                    new BuffEffect(BuffEffectChannel.Evasion, 10),
                    new BuffEffect(BuffEffectChannel.EvasionPostRatio, 0.3)
                ]));
        Assert.Equal(10, unit.BuffTotal(BuffEffectChannel.Evasion));
        Assert.Equal(0.3, unit.BuffTotal(BuffEffectChannel.EvasionPostRatio));
        // (初始 5 + 10) * 1.3 = 19.5
        Assert.Equal(19.5, unit.EffectiveStats.Evasion);
    }

    /// <summary>
    /// 受控入口失效完整性：SetBuff 覆盖、RemoveBuffsWhere 剔除、ReplaceBuffs 整体替换后，
    /// 聚合值与周期网格标志立即重建——防止 stale 缓存把过期 Buff 的增益残留在结算里。
    /// </summary>
    [Fact]
    public void ControlledMutationsInvalidateAggregatesAndTickFlags()
    {
        var unit = UnitWithBuffs(new CombatBuffState("buff.dot", 10,
            Effects: [new BuffEffect(BuffEffectChannel.HpRegen, -30)]));
        Assert.True(unit.BuffRegenTickPending);

        unit.SetBuff(new CombatBuffState("buff.dot", 10,
            Effects: [new BuffEffect(BuffEffectChannel.HpRegen, 0)]));
        Assert.False(unit.BuffRegenTickPending);

        unit.SetBuff(new CombatBuffState("buff.dot", 10,
            Effects: [new BuffEffect(BuffEffectChannel.AttackPower, 7)]));
        Assert.False(unit.BuffRegenTickPending);
        Assert.Equal(7, unit.BuffTotal(BuffEffectChannel.AttackPower));

        unit.RemoveBuffsWhere(buff => buff.BuffId == "buff.dot");
        Assert.Equal(0, unit.BuffTotal(BuffEffectChannel.AttackPower));

        unit.ReplaceBuffs([new CombatBuffState("buff.second", 10,
            Effects: [new BuffEffect(BuffEffectChannel.HpRegenPerSecond, 1)])]);
        Assert.True(unit.BuffSecondTickPending);
        Assert.False(unit.BuffRegenTickPending);
    }

    /// <summary>
    /// 快照往返保通道载荷：Export→Restore 后 EffectValue 与层数完整保留，
    /// 且恢复单位立即读到正确聚合（防止快照恢复遗漏失效的回归）。
    /// </summary>
    [Fact]
    public void SnapshotRoundTripPreservesEffectPayload()
    {
        var unit = UnitWithBuffs(new CombatBuffState("buff.carry", 30, 3,
            Name: "试炼", Effects: [new BuffEffect(BuffEffectChannel.Accuracy, 2),
                new BuffEffect(BuffEffectChannel.Critical, 1.5)]));
        var snapshot = CombatEncounterState.Snapshot(unit);
        var encounter = CombatEncounterState.Restore("restore.test", 7,
            new CombatantTemplate(unit.Stats), snapshot, [new CombatantTemplate(CombatantStats.Create(500, 10, 0, 2))],
            [CombatEncounterState.Snapshot(new CombatantState("enemy:0", CombatantStats.Create(500, 10, 0, 2)))],
            5, CombatOutcome.Running);
        var player = encounter.Player;
        var carry = Assert.Single(player.Buffs);
        Assert.Equal(2, carry.EffectValue(BuffEffectChannel.Accuracy));
        Assert.Equal(1.5, carry.EffectValue(BuffEffectChannel.Critical));
        Assert.Equal(3, carry.Stacks);
        Assert.Equal(106, player.EffectiveStats.Accuracy);
    }

    /// <summary>
    /// buff-stacks 运行时求值：战内层数（含 perCaster 后缀 buffId:caster 前缀归并）
    /// 与宿主注入的战外视图合并——触发条件「目标身上无该 Buff」的判定口径
    /// （此前无直接单测，防止前缀归并或外部视图合并被误删）。
    /// </summary>
    [Fact]
    public void BuffStacksMergeCarryAndExternalViewsWithPerCasterPrefix()
    {
        var unit = UnitWithBuffs(
            new CombatBuffState("buff.ganlu:enemy:0", 10, 3),
            new CombatBuffState("buff.ganlu", 10, 2));
        unit.ExternalBuffStacks = buffId => buffId == "buff.ganlu" ? 5 : 0;
        // 指定 buffId：战内同 ID + perCaster 前缀条目 + 战外视图合并。
        Assert.Equal(10, unit.BuffStacks("buff.ganlu"));
        // 聚合口径（buffId 为 null）：全部战内层数（外部视图按 null 查询恒 0）。
        Assert.Equal(5, unit.BuffStacks(null));
    }

    /// <summary>
    /// 移形通道与层数语义门禁：EvasionPostRatio 为 Instance 且 GrowsWithLevel = false，
    /// 叠层不放大终乘闪避、BuffEffectParser 高成长倍率不放大、ConsumeOneBuffStack 逐次扣减 1 层并保持到期时间。
    /// </summary>
    [Fact]
    public void YixingEvasionPostRatioDoesNotScaleWithStacksOrLevelGrowthAndConsumesOneStackAtATime()
    {
        using var yixingSpec = System.Text.Json.JsonDocument.Parse(
            """{"buffId":"buff.yixing","name":"移形","durationSeconds":5.0,"maxStacks":99,"evasionPostRatio":1.0}""");
        var parsedEffects = BuffEffectParser.Parse(yixingSpec.RootElement, effectGrowth: 2.5);
        var parsedEffect = Assert.Single(parsedEffects!);
        Assert.Equal(BuffEffectChannel.EvasionPostRatio, parsedEffect.Channel);
        Assert.Equal(1.0, parsedEffect.Value, 12);

        var unit = new CombatantState("player",
            CombatantStats.Create(1000, 50, 10, 2, accuracy: 100, evasion: 15));
        unit.AddBuff(new CombatBuffState(
            CombatTraitRules.YixingBuffId,
            ExpiresAtSeconds: 12.5,
            Stacks: 5,
            Name: "移形",
            ResetOnWave: true,
            Effects: parsedEffects));

        Assert.Equal(1.0, unit.BuffTotal(BuffEffectChannel.EvasionPostRatio), 12);
        Assert.Equal(30.0, unit.EffectiveStats.Evasion, 12);

        Assert.True(unit.ConsumeOneBuffStack(CombatTraitRules.YixingBuffId));
        var afterFirstConsume = Assert.Single(unit.Buffs);
        Assert.Equal(4, afterFirstConsume.Stacks);
        Assert.Equal(12.5, afterFirstConsume.ExpiresAtSeconds, 12);
        Assert.Equal(30.0, unit.EffectiveStats.Evasion, 12);

        for (var i = 0; i < 3; i++)
            Assert.True(unit.ConsumeOneBuffStack(CombatTraitRules.YixingBuffId));
        Assert.Equal(1, Assert.Single(unit.Buffs).Stacks);
        Assert.Equal(30.0, unit.EffectiveStats.Evasion, 12);

        Assert.True(unit.ConsumeOneBuffStack(CombatTraitRules.YixingBuffId));
        Assert.Empty(unit.Buffs);
        Assert.Equal(0, unit.BuffTotal(BuffEffectChannel.EvasionPostRatio), 12);
        Assert.Equal(15.0, unit.EffectiveStats.Evasion, 12);
        Assert.False(unit.ConsumeOneBuffStack(CombatTraitRules.YixingBuffId));
    }

    /// <summary>
    /// 行进速率通道门禁：ActionSpeedPoints 为 PerStack 一层 1 点，
    /// 20/21/22 等层数直接等量折叠进行动速度面板，不随层数发生非线性衰减。
    /// </summary>
    [Fact]
    public void XingjinSulvActionSpeedPointsFoldPerStackIntoEffectiveStats()
    {
        var info = BuffEffectRegistry.Info(BuffEffectChannel.ActionSpeedPoints);
        Assert.Equal("actionSpeedPoints", info.ConfigKey);
        Assert.Equal(BuffEffectStackMode.PerStack, info.StackMode);

        using var spec = System.Text.Json.JsonDocument.Parse(
            """{"buffId":"buff.xingjin-sulv","name":"行进速率","durationSeconds":5.0,"baseStacks":20,"maxStacks":99,"actionSpeedPoints":1.0}""");
        var parsed = BuffEffectParser.Parse(spec.RootElement, effectGrowth: 1.0);
        var effect = Assert.Single(parsed!);
        Assert.Equal(BuffEffectChannel.ActionSpeedPoints, effect.Channel);
        Assert.Equal(1.0, effect.Value, 12);

        var unit = UnitWithBuffs(new CombatBuffState("buff.xingjin-sulv", 5.0, 22,
            Name: "行进速率", ResetOnWave: true, Effects: parsed));
        Assert.Equal(22.0, unit.BuffTotal(BuffEffectChannel.ActionSpeedPoints), 12);
        Assert.Equal(22.0, unit.EffectiveStats.ActionSpeedPoints, 12);
    }

    /// <summary>
    /// 麻痹与势不可挡新通道门禁：ParryPostRatio / EvasionPostRatio 为 PerStack 且豁免成长，按反比例软着陆公式折算入 EffectiveStats；
    /// DecayStacksPerSecond 标记为 Tick1s 驱动 1 秒自然边界并逐秒扣层至 0 自动移除。
    /// </summary>
    [Fact]
    public void ParryPostRatioAndDecayStacksPerSecondEnforceChannelMetadataAndBoundaries()
    {
        var parryInfo = BuffEffectRegistry.Info(BuffEffectChannel.ParryPostRatio);
        Assert.Equal("parryPostRatio", parryInfo.ConfigKey);
        Assert.Equal(BuffEffectStackMode.PerStack, parryInfo.StackMode);
        Assert.False(parryInfo.GrowsWithLevel);
        Assert.Equal(BuffEffectTickGroup.None, parryInfo.TickGroup);

        var decayInfo = BuffEffectRegistry.Info(BuffEffectChannel.DecayStacksPerSecond);
        Assert.Equal("decayStacksPerSecond", decayInfo.ConfigKey);
        Assert.Equal(BuffEffectStackMode.Instance, decayInfo.StackMode);
        Assert.False(decayInfo.GrowsWithLevel);
        Assert.Equal(BuffEffectTickGroup.Tick1s, decayInfo.TickGroup);

        using var mabiSpec = System.Text.Json.JsonDocument.Parse(
            """{"buffId":"buff.mabi","name":"麻痹","durationSeconds":5.0,"maxStacks":99,"evasionPostRatio":-0.2,"parryPostRatio":-0.2,"actionSpeedPoints":-10.0}""");
        var mabiParsed = BuffEffectParser.Parse(mabiSpec.RootElement, effectGrowth: 3.0);
        Assert.Equal(-0.2, mabiParsed!.Single(e => e.Channel == BuffEffectChannel.ParryPostRatio).Value, 12);
        Assert.Equal(-0.2, mabiParsed!.Single(e => e.Channel == BuffEffectChannel.EvasionPostRatio).Value, 12);

        using var shibukedangSpec = System.Text.Json.JsonDocument.Parse(
            """{"buffId":"buff.shibukedang","name":"势不可挡","durationSeconds":5.0,"baseStacks":5,"maxStacks":5,"damageAbsorptionPoints":20.0,"decayStacksPerSecond":1.0}""");
        var sbkdEffects = BuffEffectParser.Parse(shibukedangSpec.RootElement, effectGrowth: 1.0);

        var unit = new CombatantState("defender",
            CombatantStats.Create(1000, 50, 10, 2, accuracy: 100, evasion: 50) with { ParryResolve = 80 });
        unit.AddBuff(new CombatBuffState("buff.mabi", ExpiresAtSeconds: 5.0, Stacks: 1, Name: "麻痹", ResetOnWave: true, Effects: mabiParsed));
        Assert.Equal(50.0 / 1.2, unit.EffectiveStats.Evasion, 12);
        Assert.Equal(80.0 / 1.2, unit.EffectiveStats.ParryResolve, 12);

        unit.SetBuff(new CombatBuffState("buff.mabi", ExpiresAtSeconds: 5.0, Stacks: 5, Name: "麻痹", ResetOnWave: true, Effects: mabiParsed));
        Assert.Equal(25.0, unit.EffectiveStats.Evasion, 12);
        Assert.Equal(40.0, unit.EffectiveStats.ParryResolve, 12);

        unit.RemoveBuffsWhere(_ => true);
        unit.AddBuff(new CombatBuffState("buff.shibukedang", ExpiresAtSeconds: 5.0, Stacks: 5, Name: "势不可挡", ResetOnWave: true, Effects: sbkdEffects));
        Assert.True(unit.BuffSecondTickPending);
        Assert.Equal(100.0, unit.BuffTotal(BuffEffectChannel.DamageAbsorptionPoints), 12);

        Assert.True(unit.DecayBuffStacksPerSecond());
        Assert.Equal(80.0, unit.BuffTotal(BuffEffectChannel.DamageAbsorptionPoints), 12);
        for (var i = 0; i < 3; i++)
            Assert.True(unit.DecayBuffStacksPerSecond());
        Assert.Equal(1, Assert.Single(unit.Buffs).Stacks);
        Assert.Equal(20.0, unit.BuffTotal(BuffEffectChannel.DamageAbsorptionPoints), 12);

        Assert.True(unit.DecayBuffStacksPerSecond());
        Assert.Empty(unit.Buffs);
        Assert.False(unit.BuffSecondTickPending);
    }
}

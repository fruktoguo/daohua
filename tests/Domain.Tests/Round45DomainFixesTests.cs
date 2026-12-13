using System.Text.Json;
using Domain.Combat;
using Domain.Common;
using Domain.GameData;
using Domain.Player;
using Xunit;

namespace Domain.Tests;

/// <summary>
/// 第 45 轮领域层回归单测：
/// 1. <see cref="SkillTriggerEvaluator.NextCastingRemainingWakeSeconds"/> 跳过 <see cref="CombatantState.IsTimeFrozen"/> 目标，避免微步唤醒死循环；
/// 2. <see cref="CombatDebuffRules.IsDebuff"/> 排除双极内部压制项与 <c>buff.yusuzebuda</c>，并支持剥离 <c>:casterId</c> 后缀；
/// 3. <see cref="GameDataCatalog.TriggerBuffIds"/> 包含 6 项运行态天劫状态且 <see cref="PlayerLoadoutPresets.ValidateForSave"/> 归一化 <c>JindanPathId.Trim()</c>。
/// </summary>
public sealed class Round45DomainFixesTests
{
    private static readonly DateTimeOffset Baseline = new(2026, 12, 14, 0, 0, 0, TimeSpan.Zero);

    private static JsonElement Json(string text) => JsonDocument.Parse(text).RootElement.Clone();

    private static CombatantStats CreateStats(double maxHp = 1000, double maxMana = 1000)
        => new(maxHp, 10, 10, 2.0) { MaxManapoints = maxMana };

    /// <summary>
    /// 验证当被观察的自身或敌方目标处于 <c>FreezeUnitClock</c>（如「归寂」）时间冻结期间时，
    /// <see cref="SkillTriggerEvaluator.NextCastingRemainingWakeSeconds"/> 直接跳过并返回 <c>+∞</c>，解冻后恢复正常唤醒时刻。
    /// </summary>
    [Fact]
    public void NextCastingRemainingWakeSeconds_SkipsTimeFrozenObservedUnit()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var tiangang = catalog.Abilities["ability.tiangang-duanyue"];
        var caster = new CombatantState("player", CreateStats(), [new SkillSlot(tiangang, Triggers: [])]);
        var target = new CombatantState("enemy:0", CreateStats(), [new SkillSlot(tiangang, Triggers: [])]);

        target.PendingSkillIndex = 0;
        target.NextAttackAtSeconds = 6.0;
        target.PendingActionDurationSeconds = 4.0;

        caster.PendingSkillIndex = 0;
        caster.NextAttackAtSeconds = 6.0;
        caster.PendingActionDurationSeconds = 4.0;

        var enemyRule = Json("""{"dependency":"target-enemy","condition":"casting-remaining-seconds","comparator":"less-than-equal","value":1.5}""");
        var selfRule = Json("""{"dependency":"self","condition":"casting-remaining-seconds","comparator":"less-than-equal","value":1.5}""");

        // 未冻结时应在 4.5s 处安排精确唤醒
        Assert.Equal(4.5, SkillTriggerEvaluator.NextCastingRemainingWakeSeconds([enemyRule], caster, target, 3.0, castingVisible: true), 5);
        Assert.Equal(4.5, SkillTriggerEvaluator.NextCastingRemainingWakeSeconds([selfRule], caster, target, 3.0, castingVisible: true), 5);

        // 施加归寂时间冻结后必须返回 +∞，防止读条余时恒定引发 1e-9 微步死循环
        var freezeBuff = new CombatBuffState(
            CombatDebuffRules.GuijiBuffId,
            ExpiresAtSeconds: 6.0,
            Stacks: 1,
            Name: "归寂",
            Effects: [new BuffEffect(BuffEffectChannel.FreezeUnitClock, 1.0)]);

        target.SetBuff(freezeBuff);
        Assert.True(target.IsTimeFrozen);
        Assert.True(double.IsPositiveInfinity(
            SkillTriggerEvaluator.NextCastingRemainingWakeSeconds([enemyRule], caster, target, 3.0, castingVisible: true)));

        caster.SetBuff(freezeBuff);
        Assert.True(caster.IsTimeFrozen);
        Assert.True(double.IsPositiveInfinity(
            SkillTriggerEvaluator.NextCastingRemainingWakeSeconds([selfRule], caster, target, 3.0, castingVisible: true)));
    }

    /// <summary>
    /// 验证 <see cref="CombatDebuffRules.IsDebuff"/> 严格排除双极内部压制项与 <c>buff.yusuzebuda</c>，并支持剥离 <c>:casterId</c> 独立槽后缀。
    /// </summary>
    [Fact]
    public void CombatDebuffRules_ExcludesSuppressionAndYusuzebuda_AndStripsCasterIdSuffix()
    {
        var negativeEffects = new[] { new BuffEffect(BuffEffectChannel.ActionSpeedPoints, -20.0) };

        var yinSupp = new CombatBuffState(AttackConversionRules.YinSuppressionId, ExpiresAtSeconds: 15.0, Stacks: 1, Name: "阴压制", Effects: negativeEffects);
        var yangSuppWithCaster = new CombatBuffState($"{AttackConversionRules.YangSuppressionId}:player-1", ExpiresAtSeconds: 15.0, Stacks: 1, Name: "阳压制", Effects: negativeEffects);
        var yusuzebuda = new CombatBuffState("buff.yusuzebuda", ExpiresAtSeconds: 12.0, Stacks: 1, Name: "欲速则不达", Effects: negativeEffects);
        var yusuzebudaWithCaster = new CombatBuffState("buff.yusuzebuda:player-1", ExpiresAtSeconds: 12.0, Stacks: 1, Name: "欲速则不达", Effects: negativeEffects);

        Assert.False(CombatDebuffRules.IsDebuff(yinSupp));
        Assert.False(CombatDebuffRules.IsDebuff(yangSuppWithCaster));
        Assert.False(CombatDebuffRules.IsDebuff(yusuzebuda));
        Assert.False(CombatDebuffRules.IsDebuff(yusuzebudaWithCaster));

        var mabiPerCaster = new CombatBuffState($"{CombatDebuffRules.MabiBuffId}:cloud-1", ExpiresAtSeconds: 8.0, Stacks: 2, Name: "麻痹");
        var ranhunPerCaster = new CombatBuffState($"{CombatTraitRules.RanhunBuffId}:player-1", ExpiresAtSeconds: 5.0, Stacks: 3, Name: "燃魂");
        var shanqingPerCaster = new CombatBuffState("buff.shanqing:player-2", ExpiresAtSeconds: 8.0, Stacks: 1, Name: "山倾");

        Assert.Equal(CombatDebuffRules.MabiBuffId, CombatDebuffRules.BaseBuffId(mabiPerCaster.BuffId));
        Assert.True(CombatDebuffRules.IsDebuff(mabiPerCaster));
        Assert.True(CombatDebuffRules.IsDebuff(ranhunPerCaster));
        Assert.True(CombatDebuffRules.IsDebuff(shanqingPerCaster));
    }

    /// <summary>
    /// 验证 <see cref="GameDataCatalog.TriggerBuffIds"/> 收录 6 项天劫运行态状态（因果、劫气消散、碎云、疾雷、枯荣劫气、噬灵雷域），
    /// 且 <see cref="PlayerLoadoutPresets.ValidateForSave"/> 对 <c>JindanPathId</c> 执行 <c>Trim()</c> 归一化。
    /// </summary>
    [Fact]
    public void TriggerBuffIds_ContainsSixTribulationRuntimeBuffs_AndValidateForSaveTrimsJindanPathId()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        string[] expectedTribulationBuffIds =
        [
            CombatDebuffRules.YinguoBuffId,
            CombatDebuffRules.JieyunDecayBuffId,
            CombatDebuffRules.SuiyunBuffId,
            CombatDebuffRules.JileiBuffId,
            CombatDebuffRules.KurongJieqiBuffId,
            CombatDebuffRules.ShilingLeiyuBuffId,
        ];

        foreach (var buffId in expectedTribulationBuffIds)
        {
            Assert.Contains(buffId, catalog.TriggerBuffIds);
            var rule = Json($$"""{"dependency":"self","condition":"buff-stacks","buffId":"{{buffId}}","comparator":"greater-than-equal","value":1}""");
            SkillTriggerEvaluator.ValidateTrigger(rule, catalog.TriggerBuffIds, catalog.TriggerCastingAbilityIds);
        }

        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "结丹预设修士", Baseline, catalog.Fingerprint);
        player.SkipTutorial();
        player.Progression.Jindan.RecordGrade(JindanRules.PathQisha, clearedWave: 5, out _);

        var paddedConfig = new PlayerLoadoutPresetConfig(
            Equipment: [],
            AbilitySlots: [],
            TraitIds: [],
            AutoUseSlots: [],
            JindanPathId: $"  {JindanRules.PathQisha}  ");
        var saved = PlayerLoadoutPresets.ValidateForSave(player, paddedConfig, catalog, _ => 0);
        Assert.Equal(JindanRules.PathQisha, saved.JindanPathId);

        var whitespaceConfig = paddedConfig with { JindanPathId = "   " };
        var savedNull = PlayerLoadoutPresets.ValidateForSave(player, whitespaceConfig, catalog, _ => 0);
        Assert.Null(savedNull.JindanPathId);
    }
}

using DaoHua.Ecs;
using Domain.Combat;
using Domain.GameData;
using Xunit;

namespace Ecs.Tests;

/// <summary>引导周期结算、全场随机友伤与吞噬状态技能（雷劫 / 狱火之王）的关键语义回归。</summary>
public sealed class ChannelAndDevourSkillTests
{
    private const string Leijie = "ability.leijie";
    private const string Yuhuo = "ability.yuhuo-zhiwang";
    private static readonly GameDataCatalog Catalog = GameDataCatalog.LoadEmbedded();
    private static readonly CombatantStats Stats = CombatantStats.Create(1_000_000_000, 20, 50, 1)
        with { MaxManapoints = 10_000_000, SpellAttack = 1_000 };

    private static CombatEncounterState Start(string abilityId, long seed, CombatantTemplate? enemy = null)
        => DeterministicCombatEngine.Start("channel-devour", seed,
            new CombatantTemplate(Stats, [new SkillSlot(Catalog.Abilities[abilityId], Triggers: [])]),
            [enemy ?? new CombatantTemplate(Stats)]);

    [Fact]
    public void Leijie_TenTicksOverFiveSeconds_FriendlyHitsHalvedAndGenerateNoThreat()
    {
        var battle = Start(Leijie, 3);
        var player = battle.Player;
        var enemy = battle.Enemies[0];
        // 首跳在第 0.5s，第 10 跳在第 5.0s；略过终点即可确认总跳数恰为 10 且之后不再续跳。
        var result = DeterministicCombatEngine.AdvanceTo(battle, 5.4);

        var ticks = result.Events.Where(e => e.AttackerId == player.Id && e.AbilityId == Leijie).ToList();
        Assert.Equal(10, ticks.Count);
        Assert.Equal(0, player.BuffStacks("buff.leijie"));
        Assert.Contains(ticks, e => e.TargetId == player.Id);
        Assert.Contains(ticks, e => e.TargetId == enemy.Id);

        // 同面板同抗性下友伤恰为敌伤的 50%（零暴击零闪避的确定性面板）。
        var enemyHit = ticks.First(e => e.TargetId == enemy.Id && e.Hit).Damage;
        foreach (var self in ticks.Where(e => e.TargetId == player.Id && e.Hit))
            Assert.Equal(enemyHit * 0.5, self.Damage, 6);

        // 友伤不累积威胁：玩家威胁 = 基础威胁 + 仅打在敌人身上的伤害。
        var threatFromEnemyHits = ticks.Where(e => e.TargetId == enemy.Id).Sum(e => e.Damage);
        Assert.Equal(CombatantState.BaseThreat + threatFromEnemyHits, player.Threat, 6);
    }

    [Fact]
    public void Yuhuo_DevoursEveryoneBurnAndReplacesExistingStacks()
    {
        var battle = Start(Yuhuo, 5);
        var player = battle.Player;
        var enemy = battle.Enemies[0];
        CombatBuffState Burn(CombatantState unit, double stacks) => new(CombatTraitRules.RanhunBuffId, 100, stacks, "燃烧",
            ResetOnWave: true, Effects: [new(BuffEffectChannel.FireSpellDamagePerSecond, 1)], SourceUnitId: unit.Id);
        enemy.SetBuff(Burn(player, 30));
        player.SetBuff(Burn(enemy, 10));
        // 旧狱火层数更高：新授予必须直接覆盖，而不是取高或累加。
        player.SetBuff(new CombatBuffState("buff.yuhuo", 100, 100, "狱火",
            Effects: [new(BuffEffectChannel.SpellAttackPower, 1)]));
        var baseSpellAttack = player.EffectiveStats.SpellAttack - 100;

        DeterministicCombatEngine.AdvanceTo(battle, 0.6);

        Assert.Equal(0, enemy.BuffStacks(CombatTraitRules.RanhunBuffId));
        Assert.Equal(0, player.BuffStacks(CombatTraitRules.RanhunBuffId));
        Assert.Equal(40, player.BuffStacks("buff.yuhuo"));
        Assert.Equal(baseSpellAttack + 40, player.EffectiveStats.SpellAttack, 6);
    }

    [Fact]
    public void LeiyanQilin_CarriesHuoshenAndRanhunWithFireBonusInItsPanel()
    {
        var qilin = Catalog.CombatMonsters["enemy.leiyan-qilin"];

        Assert.Contains(CombatTraitRules.HuoshenTraitId, qilin.Stats.Traits!);
        Assert.Contains(CombatTraitRules.RanhunTraitId, qilin.Stats.Traits!);
        Assert.Equal(10, qilin.Stats.FireDamageBonusPoints, 6);
        Assert.Equal(CombatElement.Fire, CombatTraitRules.ResolveDamageElement(qilin.Stats.Traits, CombatElement.Wood));
    }
}

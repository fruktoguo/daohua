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

    /// <summary>对称同刻波次内「狱火之王」吞噬波初燃烧与同拍新挂燃烧严格满足两阶段顺序无关性，且引导耗层延迟至波末。</summary>
    [Fact]
    public void SymmetricWave_DevourAndConcurrentBurn_IsSeedParityIndependent()
    {
        var fireSkill = Catalog.Abilities["ability.huoyan-fengbao"];
        foreach (var seed in new[] { 20261208L, 20261209L })
        {
            var sideA = new CombatantTemplate(
                Stats with { Traits = [CombatTraitRules.RanhunTraitId] },
                [new SkillSlot(Catalog.Abilities[Yuhuo], Triggers: [])]);
            var sideB = new CombatantTemplate(
                Stats with { Traits = [CombatTraitRules.RanhunTraitId] },
                [new SkillSlot(fireSkill, Triggers: [])]);
            // 统一将火焰风暴吟唱改写为与狱火之王相同的 0.5s，使双方在 t=0.5s 进入同一 SimultaneousCombatWave。
            using var fastFireDoc = System.Text.Json.JsonDocument.Parse("""
                {"id":"ability.test-fast-fire","name":"瞬焰","category":"spell","element":"fire","castMilliseconds":500,"cooldownMilliseconds":5000,"targetType":"targetEnemy","damageRatio":0.5,"flatDamage":20,"ranhunBaseStacks":12}
                """);
            var fastSideB = new CombatantTemplate(
                Stats,
                [new SkillSlot(fastFireDoc.RootElement.Clone(), Triggers: [])]);
            var encounter = CombatEncounterState.CreateSymmetric($"sym-devour-{seed}", seed, [sideA], [fastSideB]);
            DaoHua.Ecs.Systems.CombatActSystem.DecideInitialActions(encounter);
            // 波初先在双方身上各挂 15 层既有燃烧（合计 30 层）。
            CombatBuffState ExistingBurn(string src) => new(CombatTraitRules.RanhunBuffId, 100, 15, "燃烧",
                ResetOnWave: true, Effects: [new(BuffEffectChannel.FireSpellDamagePerSecond, 1)], SourceUnitId: src);
            encounter.SideA[0].SetBuff(ExistingBurn(encounter.SideB[0].Id));
            encounter.SideB[0].SetBuff(ExistingBurn(encounter.SideA[0].Id));

            DeterministicCombatEngine.AdvanceTo(encounter, 0.5);

            // 无论奇偶种子谁先求值：狱火之王只吞波初 30 层燃烧，乙侧同刻新挂的 12 层燃烧必须在第一遍 Remove 后保留在甲身上。
            Assert.Equal(30, encounter.SideA[0].BuffStacks("buff.yuhuo"));
            Assert.Equal(0, encounter.SideB[0].BuffStacks(CombatTraitRules.RanhunBuffId));
            Assert.Equal(12, encounter.SideA[0].BuffStacks(CombatTraitRules.RanhunBuffId));
        }
    }

    /// <summary>PvE 引导自毙不续排尸体动作，团灭即败倒地与蓄意友伤零仇恨严格遵循总纲 §7.8.1 / §7.8.4。</summary>
    [Fact]
    public void ChannelSelfKill_SkipsCorpseNextAction_AndFriendlyXuyiBurstGeneratesZeroThreat()
    {
        // 1. 残血施法者在首跳雷劫劈中自身自毙后：立即清除 buff.leijie 且 PendingSkillIndex 保持 -1，尸体不再续排。
        var fragileCaster = new CombatantTemplate(
            Stats with { MaxHitpoints = 100, SpellAttack = 5_000 },
            [new SkillSlot(Catalog.Abilities[Leijie], Triggers: [])]);
        var tankEnemy = new CombatantTemplate(Stats with { AttackIntervalSeconds = 10 });
        var selfKillBattle = DeterministicCombatEngine.Start("leijie-self-kill", 1, fragileCaster, [tankEnemy], playerRespawnSeconds: 0);
        // 将玩家血量压低到首跳自伤必死（找一个首跳劈自身的种子）。
        CombatEncounterState? found = null;
        for (long s = 1; s <= 32; s++)
        {
            var candidate = DeterministicCombatEngine.Start("leijie-self-kill", s, fragileCaster, [tankEnemy], playerRespawnSeconds: 0);
            candidate.Player.Hitpoints = 10;
            var res = DeterministicCombatEngine.AdvanceTo(candidate, 0.5);
            if (!candidate.Player.IsAlive && res.Events.Any(e => e.AbilityId == Leijie && e.TargetId == candidate.Player.Id))
            {
                found = candidate;
                break;
            }
        }
        Assert.NotNull(found);
        Assert.Equal(0, found!.Player.BuffStacks("buff.leijie"));
        Assert.Equal(-1, found.Player.PendingSkillIndex);

        // 2. 雷劫命中自身触发蓄意爆发时：爆发真伤正常结算，但友伤爆发不累加施法者仇恨。
        for (long s = 1; s <= 32; s++)
        {
            var xuyiCaster = new CombatantTemplate(
                Stats with { MaxHitpoints = 1_000, SpellAttack = 100, Traits = [CombatTraitRules.XuyiTraitId] },
                [new SkillSlot(Catalog.Abilities[Leijie], Triggers: [])]);
            var passiveFoe = new CombatantTemplate(Stats with { AttackPower = 0, AttackIntervalSeconds = 10 });
            var battle = DeterministicCombatEngine.Start("xuyi-friendly", s, xuyiCaster, [passiveFoe]);
            battle.Player.SetBuff(new CombatBuffState(CombatTraitRules.XuyiBuffId, 100, 1_500, "蓄意", ResetOnWave: true));
            var step = DeterministicCombatEngine.AdvanceTo(battle, 0.5);
            var firstLeijie = step.Events.First(e => e.AbilityId == Leijie);
            if (firstLeijie.TargetId != battle.Player.Id) continue;
            var enemySplash = step.Events
                .Where(e => e.AbilityId == CombatTraitRules.XuyiTraitId && e.TargetId == battle.Enemies[0].Id)
                .Sum(e => e.Damage);
            // 仅溅射到敌方的蓄意伤害计入威胁，落在自身的 1500 真伤不计入威胁。
            Assert.Equal(CombatantState.BaseThreat + enemySplash, battle.Player.Threat, 6);
            return;
        }
        Assert.Fail("未找到首跳命中自身的种子。");
    }
}

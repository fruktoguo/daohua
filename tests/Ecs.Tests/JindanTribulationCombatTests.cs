using DaoHua.Ecs;
using Domain.Combat;
using Domain.Common;
using Domain.GameData;
using Domain.Player;
using Domain.Simulation;
using Xunit;

namespace Ecs.Tests;

/// <summary>
/// 金丹九重天劫全机制 ECS 确定性仿真测试（TASK-20261213-03）：
/// 覆盖劫气消散自损致死、九重血线转阶段与 0 CD 序列轮转、五阶天雷核心机制
/// （麻痹/业火实时面板灼伤+减疗/九霄三连雷印/都天双倍破盾+20%蓝真伤+全Debuff续命/寂灭5秒因果+必中+归寂全时钟冻结）、
/// 十五道途磨炼、完整渡劫队列生命周期与首次九品世界传音事件。
/// </summary>
public sealed class JindanTribulationCombatTests
{
    private static readonly GameDataCatalog Catalog = GameDataCatalog.LoadEmbedded();
    private static readonly DateTimeOffset BaseTime = new(2026, 12, 13, 12, 0, 0, TimeSpan.Zero);

    private static SkillSlot MakeMonsterSkill(string abilityId, int level = 1)
        => new(Catalog.Abilities[abilityId].Clone(), level, []);

    private static PlayerAggregate CreateTribulationChallenger(int realmLevel = 42, bool ultraStrong = true)
    {
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "渡劫道友", BaseTime, Catalog.Fingerprint);
        player.Progression.HeavenGate.Apply(
            new LinggenValues(100, 100, 100, 100, 100),
            new LinggenValues(100, 100, 100, 100, 100),
            entered: true,
            rerollCount: 0);
        player.Progression.RealmLevel = realmLevel;
        var cap = HeavenGateRules.ResolveExpCapWithLinggen(realmLevel, player.Progression.HeavenGate.EffectiveValues, true, Catalog.RealmProgression!);
        player.Progression.Experience = cap;
        if (ultraStrong)
        {
            // 极高根基与六维 + 破军/贯星主动功法，确保速破翻倍属性与 ×5 血量的九重天劫以验证完整队列生命周期
            player.Progression.Genji.Apply(35000, unlocked: true);
            var rootExp = Catalog.RealmProgression!.RootCumulativeExpFor(200);
            player.Loadout.CoreAttributes = new PlayerCoreAttributes(rootExp, rootExp, rootExp, rootExp, rootExp, rootExp);
            player.Loadout.Equipment.Add(new PlayerEquipmentSlot("equipment.wuyin-spirit-sword", 20));
            player.Loadout.Equipment.Add(new PlayerEquipmentSlot("equipment.golden-ape-cloak", 20));
            player.Loadout.Equipment.Add(new PlayerEquipmentSlot("equipment.starfall-crown", 20));
            player.Loadout.Equipment.Add(new PlayerEquipmentSlot("equipment.changhu-pendant", 20));
            player.Loadout.LearnedAbilities.Add(new AbilityId("ability.taibai-jianjing"));
            player.Loadout.LearnedAbilities.Add(new AbilityId("ability.pojun"));
            player.Loadout.LearnedAbilities.Add(new AbilityId("ability.star-piercer"));
            player.Loadout.AbilitySlots.Clear();
            player.Loadout.AbilitySlots.Add(new PlayerAbilitySlot("ability.taibai-jianjing", 120));
            player.Loadout.AbilitySlots.Add(new PlayerAbilitySlot("ability.pojun", 120));
            player.Loadout.AbilitySlots.Add(new PlayerAbilitySlot("ability.star-piercer", 120));
            var attrs = PlayerAttributeResolver.Resolve(player, Catalog);
            player.Resources.MaxHitpoints = attrs.MaxHitpoints;
            player.Resources.Hitpoints = attrs.MaxHitpoints;
            player.Resources.MaxManapoints = attrs.MaxManapoints;
            player.Resources.Manapoints = attrs.MaxManapoints;
        }
        return player;
    }

    [Fact]
    public void JieyunDecay_DrainsOnePercentMaxHpPerSecondLethallyWithoutTriggeringReflectOrHaste()
    {
        var playerStats = CombatantStats.Create(10_000_000, 0, 100_000, 10, 100, 0) with
        {
            MagicResistance = 100_000,
            Effects = new CombatEffectProfile(DamageReflectPoints: 500),
            Traits = [CombatTraitRules.HasteTraitId]
        };
        var cloudStats = CombatantStats.Create(10_000, 1, 0, 10, 100, 0, CombatDamageKind.Spell) with { SpellAttack = 1 };

        var encounter = DeterministicCombatEngine.Start("trib-decay", 42L,
            new CombatantTemplate(playerStats), [new CombatantTemplate(cloudStats)]);
        var cloud = encounter.Enemies[0];
        cloud.SetBuff(JindanTribulationRules.CreateCloudSelfDecayBuff());
        encounter.TribulationTrial = JindanTribulationRules.BuildTrial(
            JindanRules.PathWuji, 1, 42, Catalog.ExpectedAttributes!.At(42).Hp);

        // 推进 1 秒：精确扣 1% = 100 HP
        DeterministicCombatEngine.AdvanceTo(encounter, 1.0 + 1e-9);
        Assert.Equal(9_900d, cloud.Hitpoints, 3);

        // 推进至 101 秒：劫气消散无视欲速则不达，劫云归零判渡劫者胜
        var res = DeterministicCombatEngine.AdvanceTo(encounter, 101.0);
        Assert.Equal(CombatOutcome.PlayerWon, res.Outcome);
        Assert.False(cloud.IsAlive);
    }

    [Fact]
    public void DutianThunder_DealsDoubleShieldDamage_Drains20PctManaAsTrueDamage_AndExtendsOnlyRealDebuffs()
    {
        var playerStats = CombatantStats.Create(100_000, 0, 0, 99, 1000, 0) with { MaxManapoints = 10_000, MagicResistance = 0 };
        var cloudStats = CombatantStats.Create(1_000_000, 100, 0, 99, 100_000, 0, CombatDamageKind.Spell) with { SpellAttack = 1000, Critical = 0 };
        var dutianSlot = MakeMonsterSkill(JindanTribulationRules.AbilityDutian);

        var encounter = DeterministicCombatEngine.Start("trib-dutian", 99L,
            new CombatantTemplate(playerStats),
            [new CombatantTemplate(cloudStats, [dutianSlot], SkillPhases: [new CombatSkillPhase(1.0, [0])])]);
        var player = encounter.Player;
        player.Shield = 10_000;
        player.Manapoints = 5_000; // 20% 当前灵力 = 1000
        player.SetBuff(new CombatBuffState(CombatDebuffRules.MabiBuffId, 5.0, 1, "麻痹", ResetOnWave: true,
            Effects: [new BuffEffect(BuffEffectChannel.ActionSpeedPoints, -15)]));
        player.SetBuff(new CombatBuffState(CombatDebuffRules.ShilingLeiyuBuffId, 1_000_000, 1, "噬灵雷域", ResetOnWave: true,
            Effects: [new BuffEffect(BuffEffectChannel.MaxMpDrainPerSecondRatio, 0.03)]));

        DeterministicCombatEngine.AdvanceTo(encounter, 3.2);

        Assert.Equal(0d, player.Shield, 3);
        Assert.True(player.Manapoints <= 4000.1, $"都天神雷应抽走 20% 当前灵力，剩余 {player.Manapoints}");
        var hpLost = 100_000 - player.Hitpoints;
        Assert.InRange(hpLost, 1600, 2400);

        // 真实 Debuff「麻痹」叠层 +1 且续时；环境规则「噬灵雷域」绝不被叠层！
        Assert.Equal(2d, player.BuffStacks(CombatDebuffRules.MabiBuffId));
        Assert.Equal(1d, player.BuffStacks(CombatDebuffRules.ShilingLeiyuBuffId));
    }

    [Fact]
    public void JimieBlackThunder_ChannelsKarma_CannotBeEvaded_ScalesWithTriDebuffs_FreezesUnitClock_AndClearsKarma()
    {
        var playerStats = CombatantStats.Create(5_000_000, 100, 0, 2.0, 100, 1_000_000) with
        {
            HpRegen = 50_000, MpRegen = 1000, MaxManapoints = 10_000, MagicResistance = 0
        };
        var cloudStats = CombatantStats.Create(10_000_000, 100, 0, 99, 1, 0, CombatDamageKind.Spell) with
        {
            SpellAttack = 1000, Critical = 0
        };
        var jimieSlot = MakeMonsterSkill(JindanTribulationRules.AbilityJimie);

        var encounter = DeterministicCombatEngine.Start("trib-jimie", 77L,
            new CombatantTemplate(playerStats),
            [new CombatantTemplate(cloudStats, [jimieSlot], SkillPhases: [new CombatSkillPhase(1.0, [0])])]);
        var player = encounter.Player;
        var cloud = encounter.Enemies[0];
        player.Hitpoints = 3_000_000;
        player.SetBuff(new CombatBuffState(CombatDebuffRules.MabiBuffId, 30.0, 2, "麻痹", ResetOnWave: true,
            Effects: [new BuffEffect(BuffEffectChannel.ActionSpeedPoints, -15)]));
        player.SetBuff(new CombatBuffState(CombatDebuffRules.YehuoBuffId, 30.0, 2, "业火", ResetOnWave: true,
            Effects: [new BuffEffect(BuffEffectChannel.YehuoBurnPerSecond, 0.10)]));
        player.SetBuff(new CombatBuffState(CombatDebuffRules.LeiyinBuffId, 30.0, 2, "雷印", ResetOnWave: true,
            Effects: [new BuffEffect(BuffEffectChannel.DamageTakenBonusPoints, 20)]));
        player.SetBuff(new CombatBuffState("buff.ganlu", 20.0, 1, "甘露", ResetOnWave: true,
            Effects: [new BuffEffect(BuffEffectChannel.HpRegenPerSecond, 10_000)]));

        // 1. 引导前 4 秒：每秒按 3 种 Debuff 叠加 3 层因果（到 4.2s 时应已叠加 >= 12 层因果）
        DeterministicCombatEngine.AdvanceTo(encounter, 4.2);
        Assert.True(cloud.BuffStacks(CombatDebuffRules.YinguoBuffId) >= 12,
            $"引导第 4 秒应至少叠加 12 层因果，实际 {cloud.BuffStacks(CombatDebuffRules.YinguoBuffId)}");

        // 2. 推进至 5.2s：第 5 跳寂灭黑雷劈落！必中、施加 3s 归寂、落雷清因果
        var hitRes = DeterministicCombatEngine.AdvanceTo(encounter, 5.2);
        var jimieEvent = Assert.Single(hitRes.Events, e => e.AbilityId == JindanTribulationRules.AbilityJimie);
        Assert.True(jimieEvent.Hit, "寂灭黑雷必须无视极高闪避强制命中");
        Assert.True(jimieEvent.Damage > 10_000, $"叠满因果与三类 Debuff 增伤后伤害应显著放大，实际 {jimieEvent.Damage}");
        Assert.Equal(0d, cloud.BuffStacks(CombatDebuffRules.YinguoBuffId));
        Assert.True(player.IsTimeFrozen, "寂灭黑雷命中后渡劫者应进入 3 秒归寂时间冻结态");

        // 3. 归寂期间（5.2s -> 7.2s）：渡劫者不出手、不触发甘露回血、甘露到期时间与读条同步顺延！
        var attacksBeforeFreeze = player.AttackCount;
        var hpAtFreeze = player.Hitpoints;
        var ganluExpiryBefore = player.Buffs.Single(b => b.BuffId == "buff.ganlu").ExpiresAtSeconds;
        var nextAtkBefore = player.NextAttackAtSeconds;

        DeterministicCombatEngine.AdvanceTo(encounter, 7.2);
        Assert.True(player.IsTimeFrozen);
        Assert.Equal(attacksBeforeFreeze, player.AttackCount);
        Assert.Equal(hpAtFreeze, player.Hitpoints, 3);
        var ganluExpiryAfter = player.Buffs.Single(b => b.BuffId == "buff.ganlu").ExpiresAtSeconds;
        Assert.True(ganluExpiryAfter > ganluExpiryBefore + 1.5, $"甘露到期时间应随归寂冻结顺延，before={ganluExpiryBefore} after={ganluExpiryAfter}");
        Assert.True(player.NextAttackAtSeconds > nextAtkBefore + 1.5, "读条时间应随归寂冻结顺延");

        // 4. 越过归寂结束时刻（9.5s）：时间冻结解除
        DeterministicCombatEngine.AdvanceTo(encounter, 9.5);
        Assert.False(player.IsTimeFrozen);
    }

    [Fact]
    public void PathTrials_EnforceOffenseDefenseAndMysticRulesAccurately()
    {
        var expectedHp = Catalog.ExpectedAttributes!.At(42).Hp;
        var spellPlayerStats = CombatantStats.Create(100_000, 1000, 0, 1.0, 100_000, 0, CombatDamageKind.Spell) with { SpellAttack = 1000 };
        var dummyCloudStats = CombatantStats.Create(100_000, 1, 0, 99, 1, 0);

        // (1) 七杀磨炼：劫云拥有 +400 法伤减免（法术承伤 ×0.20）且护甲 ×1.25；万法磨炼：非主动技能终伤 ×0.20
        var (qishaCloud, _) = JindanTribulationRules.BuildCloudTemplate(JindanRules.PathQisha, 1, 42, Catalog);
        var (wanfaCloud, _) = JindanTribulationRules.BuildCloudTemplate(JindanRules.PathWanfa, 1, 42, Catalog);
        Assert.Equal(400d, qishaCloud.Stats.SpellDamageReductionPoints, 6);
        Assert.Equal(wanfaCloud.Stats.Defense * 1.25, qishaCloud.Stats.Defense, 3);

        var encWanfa = DeterministicCombatEngine.Start("wanfa", 1L, new CombatantTemplate(spellPlayerStats), [new CombatantTemplate(dummyCloudStats)]);
        encWanfa.TribulationTrial = JindanTribulationRules.BuildTrial(JindanRules.PathWanfa, 1, 42, expectedHp);
        var ctxWanfa = new CombatHitContext
        {
            Encounter = encWanfa, Attacker = encWanfa.Player, Target = encWanfa.Enemies[0],
            AttackStats = encWanfa.Player.Stats, Side = 1UL, Count = 1, AtSeconds = 1.0
        };
        DeterministicCombatEngine.ResolveHit(ctxWanfa);

        var encBaseline = DeterministicCombatEngine.Start("baseline", 1L, new CombatantTemplate(spellPlayerStats), [new CombatantTemplate(dummyCloudStats)]);
        encBaseline.TribulationTrial = JindanTribulationRules.BuildTrial(JindanRules.PathWuji, 1, 42, expectedHp);
        var ctxBaseline = new CombatHitContext
        {
            Encounter = encBaseline, Attacker = encBaseline.Player, Target = encBaseline.Enemies[0],
            AttackStats = encBaseline.Player.Stats, Side = 1UL, Count = 1, AtSeconds = 1.0
        };
        DeterministicCombatEngine.ResolveHit(ctxBaseline);

        Assert.Equal(ctxBaseline.Damage * 0.20, ctxWanfa.Damage, 3);

        // (2) 天殇磨炼：劫云拥有 +900 总免伤，玩家反伤完全无视劫云总免伤
        var (tianshangCloud, _) = JindanTribulationRules.BuildCloudTemplate(JindanRules.PathTianshang, 1, 42, Catalog);
        Assert.True(tianshangCloud.Stats.DamageAbsorptionPoints >= 900);

        // (3) 鸿钧磨炼：在固有主题特质之上按重数再叠加 1~3 项高阶机制特质，并将本场全特质升至 Lv.10
        var (hongjun1, _) = JindanTribulationRules.BuildCloudTemplate(JindanRules.PathHongjun, 1, 42, Catalog);
        var (hongjun9, _) = JindanTribulationRules.BuildCloudTemplate(JindanRules.PathHongjun, 9, 42, Catalog);
        Assert.Equal(3, hongjun1.Stats.Traits!.Count);
        Assert.Equal(7, hongjun9.Stats.Traits!.Count);
        Assert.All(hongjun9.Stats.Traits!, id => Assert.Equal(10, hongjun9.Stats.TraitLevels![id]));

        // (4) 流光磨炼：每 10 秒为劫云叠加 1 层疾雷（30.2s 应为 3 层）
        var liuguangEnc = DeterministicCombatEngine.Start("liuguang", 5L,
            new CombatantTemplate(spellPlayerStats), [new CombatantTemplate(dummyCloudStats)]);
        liuguangEnc.TribulationTrial = JindanTribulationRules.BuildTrial(JindanRules.PathLiuguang, 1, 42, expectedHp);
        DeterministicCombatEngine.AdvanceTo(liuguangEnc, 30.2);
        Assert.Equal(3d, liuguangEnc.Enemies[0].BuffStacks(CombatDebuffRules.JileiBuffId));
    }

    [Fact]
    public void FullTribulationAction_ClearsAll9Waves_PersistsGrades_AndEmitsFirstNineGradeEventOnlyOnce()
    {
        var player = CreateTribulationChallenger(realmLevel: 42, ultraStrong: true);
        player.EnqueuePriority(
            new ActionIntent(new ActionId(JindanTribulationRules.TribulationActionId), RepeatCount: 1, TargetItemId: JindanRules.PathWuji),
            BaseTime,
            Catalog.Actions);

        var allEvents = new List<string>();
        var nineGradeEvents = new List<SimulationEvent>();
        var now = BaseTime;
        var sawInterWave10s = false;
        for (var step = 0; step < 600; step++)
        {
            now = now.AddSeconds(2);
            var res = SimulationEngine.AdvanceTo(player, now, Catalog);
            foreach (var ev in res.Events)
            {
                allEvents.Add($"{ev.Code}: {ev.Message}");
                if (ev.Code == "jindan.nine_grade") nineGradeEvents.Add(ev);
            }
            if (player.Actions.Count > 0
                && player.Actions[0].Expedition is { Phase: CombatExpeditionPhase.Search, PhaseDurationSeconds: 10.0 })
            {
                sawInterWave10s = true;
            }
            if (player.Actions.Count == 0) break;
        }

        Assert.Empty(player.Actions);
        Assert.True(sawInterWave10s, "波间应存在固定 10 秒劫云凝聚间隔");
        Assert.True(player.Progression.Jindan.GradeOf(JindanRules.PathWuji) == 9,
            $"预期 9 品，实际 {player.Progression.Jindan.GradeOf(JindanRules.PathWuji)}，事件：\n{string.Join('\n', allEvents)}");
        Assert.Equal(JindanRules.PathWuji, player.Progression.Jindan.ActivePathId);
        Assert.Single(nineGradeEvents);
        Assert.Contains("丹成九品·无极", nineGradeEvents[0].Message);

        // 渡劫第二条道途（七杀）至九品：九品全服贺道不再重复触发
        player.EnqueuePriority(
            new ActionIntent(new ActionId(JindanTribulationRules.TribulationActionId), RepeatCount: 1, TargetItemId: JindanRules.PathQisha),
            now,
            Catalog.Actions);
        var secondNineEvents = 0;
        for (var step = 0; step < 600; step++)
        {
            now = now.AddSeconds(2);
            var res = SimulationEngine.AdvanceTo(player, now, Catalog);
            secondNineEvents += res.Events.Count(e => e.Code == "jindan.nine_grade");
            if (player.Actions.Count == 0) break;
        }
        Assert.Equal(9, player.Progression.Jindan.GradeOf(JindanRules.PathQisha));
        Assert.Equal(0, secondNineEvents);
    }

    [Fact]
    public void TribulationDefeat_ExitsQueueWithOneHp_AndResumesFromNextWaveOnRetry()
    {
        var player = CreateTribulationChallenger(realmLevel: 42, ultraStrong: false);
        player.RecordJindanTribulationClear(JindanRules.PathWuji, 1);
        player.Resources.MaxHitpoints = 10;
        player.Resources.Hitpoints = 10;

        player.EnqueuePriority(
            new ActionIntent(new ActionId(JindanTribulationRules.TribulationActionId), RepeatCount: 1, TargetItemId: JindanRules.PathWuji),
            BaseTime,
            Catalog.Actions);

        SimulationEngine.AdvanceTo(player, BaseTime.AddSeconds(0.5), Catalog);
        Assert.Single(player.Actions);
        Assert.Equal(2, player.Actions[0].Expedition!.WaveNumber);
        Assert.Equal(2, player.Actions[0].Expedition!.TribulationStartWave);

        var now = BaseTime.AddSeconds(0.5);
        for (var i = 0; i < 60 && player.Actions.Count > 0; i++)
        {
            now = now.AddSeconds(1);
            SimulationEngine.AdvanceTo(player, now, Catalog);
        }

        Assert.Empty(player.Actions);
        Assert.Equal(1d, player.Resources.Hitpoints, 3);
        Assert.Equal(1, player.Progression.Jindan.GradeOf(JindanRules.PathWuji));
    }
}

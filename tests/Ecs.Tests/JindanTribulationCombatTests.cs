using DaoHua.Ecs;
using Domain.Combat;
using Domain.Common;
using Domain.Economy;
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

        // (2) 须弥磨炼：双攻不变（1.0×），行速 +100、冷却加速 +100（攻速/冷却减半），劫气消散 2%/s
        var (xumiCloud, xumiTrial) = JindanTribulationRules.BuildCloudTemplate(JindanRules.PathXumi, 1, 42, Catalog);
        var (baseCloud, _) = JindanTribulationRules.BuildCloudTemplate(JindanRules.PathQianren, 1, 42, Catalog);
        Assert.Equal(0d, xumiCloud.Stats.DamageAbsorptionPoints, 6);
        Assert.Equal(baseCloud.Stats.AttackPower, xumiCloud.Stats.AttackPower, 3);
        Assert.Equal(baseCloud.Stats.SpellAttack, xumiCloud.Stats.SpellAttack, 3);
        Assert.Equal(baseCloud.Stats.ActionSpeedPoints + 100d, xumiCloud.Stats.ActionSpeedPoints, 6);
        Assert.Equal(baseCloud.Stats.CooldownReductionPoints + 100d, xumiCloud.Stats.CooldownReductionPoints, 6);
        Assert.Equal(0.02d, xumiTrial.CloudSelfDecayRatioPerSecond, 6);
        {
            var xumiEnc = DeterministicCombatEngine.Start("xumi-decay", 11L,
                new CombatantTemplate(CombatantStats.Create(1_000_000, 0, 100_000, 99, 100, 0)),
                [new CombatantTemplate(CombatantStats.Create(10_000, 1, 0, 99, 1, 0))]);
            xumiEnc.TribulationTrial = xumiTrial;
            xumiEnc.Enemies[0].SetBuff(JindanTribulationRules.CreateCloudSelfDecayBuff(xumiTrial.CloudSelfDecayRatioPerSecond));
            DeterministicCombatEngine.AdvanceTo(xumiEnc, 1.0 + 1e-9);
            Assert.Equal(9_800d, xumiEnc.Enemies[0].Hitpoints, 3);
        }

        // (3) 不朽磨炼：无视 100% 护甲与法抗，但双攻降低 50%（×0.50），无 +900 全减伤
        var (buxiuCloud, buxiuTrial) = JindanTribulationRules.BuildCloudTemplate(JindanRules.PathBuxiu, 1, 42, Catalog);
        Assert.Equal(0d, buxiuCloud.Stats.DamageAbsorptionPoints, 6);
        Assert.Equal(1.0d, buxiuTrial.EnemyDefensePenetrationRatio, 6);
        Assert.Equal(baseCloud.Stats.AttackPower * 0.50, buxiuCloud.Stats.AttackPower, 3);
        Assert.Equal(baseCloud.Stats.SpellAttack * 0.50, buxiuCloud.Stats.SpellAttack, 3);
        {
            var armoredPlayer = CombatantStats.Create(100_000, 10, defense: 50_000, attackIntervalSeconds: 99, accuracy: 100, evasion: 0) with
            {
                MagicResistance = 50_000,
                DamageAbsorptionPoints = 100 // 通用总减伤 50% 仍完整生效
            };
            var nakedPlayer = armoredPlayer with { Defense = 0, MagicResistance = 0 };
            var cloudHitStats = CombatantStats.Create(100_000, 1000, 0, 99, 100_000, 0, CombatDamageKind.Physical);
            var encArmored = DeterministicCombatEngine.Start("buxiu-armored", 12L, new CombatantTemplate(armoredPlayer), [new CombatantTemplate(cloudHitStats)]);
            encArmored.TribulationTrial = buxiuTrial;
            var encNaked = DeterministicCombatEngine.Start("buxiu-naked", 12L, new CombatantTemplate(nakedPlayer), [new CombatantTemplate(cloudHitStats)]);
            encNaked.TribulationTrial = buxiuTrial;
            var hitArmored = new CombatHitContext { Encounter = encArmored, Attacker = encArmored.Enemies[0], Target = encArmored.Player, AttackStats = cloudHitStats, Side = 2UL, Count = 1, AtSeconds = 1.0 };
            var hitNaked = new CombatHitContext { Encounter = encNaked, Attacker = encNaked.Enemies[0], Target = encNaked.Player, AttackStats = cloudHitStats, Side = 2UL, Count = 1, AtSeconds = 1.0 };
            DeterministicCombatEngine.ResolveHit(hitArmored);
            DeterministicCombatEngine.ResolveHit(hitNaked);
            Assert.Equal(hitNaked.Damage, hitArmored.Damage, 6);
            // 验证玩家 100 点总减伤确实减免了一半伤害（而非被穿透）
            var nakedNoAbsorb = nakedPlayer with { DamageAbsorptionPoints = 0 };
            var encNoAbsorb = DeterministicCombatEngine.Start("buxiu-noabsorb", 12L, new CombatantTemplate(nakedNoAbsorb), [new CombatantTemplate(cloudHitStats)]);
            encNoAbsorb.TribulationTrial = buxiuTrial;
            var hitNoAbsorb = new CombatHitContext { Encounter = encNoAbsorb, Attacker = encNoAbsorb.Enemies[0], Target = encNoAbsorb.Player, AttackStats = cloudHitStats, Side = 2UL, Count = 1, AtSeconds = 1.0 };
            DeterministicCombatEngine.ResolveHit(hitNoAbsorb);
            Assert.Equal(hitNoAbsorb.Damage * 0.5, hitArmored.Damage, 3);
        }

        // (4) 踏虚磨炼：行速 +100、冷却加速 +100，命中 ×0.50，无 +900 全减伤、无 2× 终伤
        var (taxuCloud, taxuTrial) = JindanTribulationRules.BuildCloudTemplate(JindanRules.PathTaxu, 1, 42, Catalog);
        Assert.Equal(0d, taxuCloud.Stats.DamageAbsorptionPoints, 6);
        Assert.Equal(baseCloud.Stats.ActionSpeedPoints + 100d, taxuCloud.Stats.ActionSpeedPoints, 6);
        Assert.Equal(baseCloud.Stats.CooldownReductionPoints + 100d, taxuCloud.Stats.CooldownReductionPoints, 6);
        Assert.Equal(baseCloud.Stats.Accuracy * 0.50, taxuCloud.Stats.Accuracy, 3);
        Assert.Equal(0.01d, taxuTrial.CloudSelfDecayRatioPerSecond, 6);

        // (5) 长生磨炼：每 5 秒双方扣 ExpectedHp × (1 + 0.25*(wave-1)) 真伤；玩家损血 2 秒后全额直接返还（无视治疗增幅/减疗/不叠生机绽放）
        {
            var (changshengCloud1, trial1) = JindanTribulationRules.BuildCloudTemplate(JindanRules.PathChangsheng, 1, 42, Catalog);
            var (_, trial9) = JindanTribulationRules.BuildCloudTemplate(JindanRules.PathChangsheng, 9, 42, Catalog);
            Assert.Equal(0d, changshengCloud1.Stats.DamageAbsorptionPoints, 6);
            Assert.Equal(expectedHp * 1.0d, trial1.PeriodicTrueDamageEvery5Seconds, 3);
            Assert.Equal(expectedHp * 3.0d, trial9.PeriodicTrueDamageEvery5Seconds, 3);
            Assert.Equal(2.0d, trial1.PeriodicTrueDamageReturnDelaySeconds, 6);

            var csExpectedHp = 1_000d;
            var csTrial = JindanTribulationRules.BuildTrial(JindanRules.PathChangsheng, 1, 42, csExpectedHp);
            var csPlayerStats = CombatantStats.Create(10_000, 0, 500, 99, 100, 0) with
            {
                Effects = new CombatEffectProfile(HealingBonusPoints: 500), // +500% 治疗增幅
                Traits = [CombatTraitRules.ShengjiZhanfangTraitId]
            };
            var csCloudStats = CombatantStats.Create(50_000, 0, 0, 99, 1, 0);
            var csEnc = DeterministicCombatEngine.Start("changsheng-trial", 13L,
                new CombatantTemplate(csPlayerStats), [new CombatantTemplate(csCloudStats)]);
            csEnc.TribulationTrial = csTrial;
            csEnc.Player.Shield = 5_000; // 真实伤害必须无视护盾
            csEnc.Player.SetBuff(new CombatBuffState(CombatDebuffRules.YehuoBuffId, 30.0, 10, "业火", ResetOnWave: true,
                Effects: [new BuffEffect(BuffEffectChannel.HealingReceivedReductionPoints, 900)])); // 90% 减疗

            // 推进至 5.1s：双方各精确扣 1000 血（护盾纹丝不动），玩家挂上长生返元
            DeterministicCombatEngine.AdvanceTo(csEnc, 5.1);
            Assert.Equal(9_000d, csEnc.Player.Hitpoints, 3);
            Assert.Equal(5_000d, csEnc.Player.Shield, 3);
            Assert.Equal(49_000d, csEnc.Enemies[0].Hitpoints, 3);
            Assert.True(csEnc.Player.BuffStacks(CombatDebuffRules.ChangshengReturnBuffId) >= 1);
            Assert.Equal(1, csEnc.Player.CountDistinctDebuffKinds()); // 仅业火算 Debuff，长生返元不算 Debuff

            // 推进至 7.1s：长生返元到期精确返还 1000 血回到满血 10000（无视 90% 减疗与 +500% 治疗增幅），且不触发生机绽放
            DeterministicCombatEngine.AdvanceTo(csEnc, 7.1);
            Assert.Equal(10_000d, csEnc.Player.Hitpoints, 3);
            Assert.Equal(0d, csEnc.Player.BuffStacks(CombatDebuffRules.ChangshengReturnBuffId));
            Assert.Equal(0d, csEnc.Player.BuffStacks(CombatTraitRules.ShengjiZhanfangBuffId));
        }

        // (6) 青华磨炼：劫云 +200 全减伤；每秒扣玩家当前生命 10% 并等额同步伤害劫云（无视劫云 +200 全减伤）
        {
            var (qhCloud, qhTrial) = JindanTribulationRules.BuildCloudTemplate(JindanRules.PathQinghua, 1, 42, Catalog);
            Assert.Equal(200d, qhCloud.Stats.DamageAbsorptionPoints, 6);
            Assert.Equal(0.10d, qhTrial.PlayerCurrentHpMirrorDrainPerSecondRatio, 6);

            var qhPlayerStats = CombatantStats.Create(100_000, 0, 0, 99, 100, 0);
            var qhCloudStats = CombatantStats.Create(100_000, 0, 0, 99, 1, 0) with { DamageAbsorptionPoints = 200 };
            var qhEnc = DeterministicCombatEngine.Start("qinghua-trial", 14L,
                new CombatantTemplate(qhPlayerStats), [new CombatantTemplate(qhCloudStats)]);
            qhEnc.TribulationTrial = qhTrial;
            qhEnc.Player.Shield = 20_000;
            // 第 1 秒：玩家 100,000 -> 扣 10,000 -> 剩 90,000（护盾不耗）；劫云同步精准扣 10,000 -> 剩 90,000
            DeterministicCombatEngine.AdvanceTo(qhEnc, 1.0 + 1e-9);
            Assert.Equal(90_000d, qhEnc.Player.Hitpoints, 3);
            Assert.Equal(20_000d, qhEnc.Player.Shield, 3);
            Assert.Equal(90_000d, qhEnc.Enemies[0].Hitpoints, 3);
            // 第 2 秒：玩家 90,000 -> 扣 9,000 -> 剩 81,000；劫云再精准扣 9,000 -> 剩 81,000
            DeterministicCombatEngine.AdvanceTo(qhEnc, 2.0 + 1e-9);
            Assert.Equal(81_000d, qhEnc.Player.Hitpoints, 3);
            Assert.Equal(81_000d, qhEnc.Enemies[0].Hitpoints, 3);
        }

        // (7) 天殇磨炼：劫云无 +900 免伤，行动速度 +900（10 倍速），双攻 ×0.25（降低 75%）
        var (tianshangCloud, _) = JindanTribulationRules.BuildCloudTemplate(JindanRules.PathTianshang, 1, 42, Catalog);
        Assert.Equal(0d, tianshangCloud.Stats.DamageAbsorptionPoints, 6);
        Assert.Equal(baseCloud.Stats.ActionSpeedPoints + 900d, tianshangCloud.Stats.ActionSpeedPoints, 6);
        Assert.Equal(baseCloud.Stats.AttackPower * 0.25, tianshangCloud.Stats.AttackPower, 3);
        Assert.Equal(baseCloud.Stats.SpellAttack * 0.25, tianshangCloud.Stats.SpellAttack, 3);

        // (8) 沧溟磨炼：无全减伤；劫云有蓝时每秒抽玩家 10% 当前灵力同步扣劫云蓝且低蓝受创 2×；劫云空蓝后立即停抽、清状态、取消 2× 易伤
        {
            var (cmCloud, cmTrial) = JindanTribulationRules.BuildCloudTemplate(JindanRules.PathCangming, 1, 42, Catalog);
            Assert.Equal(0d, cmCloud.Stats.DamageAbsorptionPoints, 6);
            Assert.Equal(0.10d, cmTrial.PlayerCurrentMpMirrorDrainPerSecondRatio, 6);
            Assert.Equal(2.0d, cmTrial.LowManaDamageTakenMultiplier, 6);

            var cmPlayerStats = CombatantStats.Create(100_000, 0, 0, 99, 100, 0) with { MaxManapoints = 10_000 };
            var cmCloudStats = CombatantStats.Create(100_000, 1000, 0, 99, 100_000, 0) with { MaxManapoints = 1_500 };
            var cmEnc = DeterministicCombatEngine.Start("cangming-trial", 15L,
                new CombatantTemplate(cmPlayerStats), [new CombatantTemplate(cmCloudStats)]);
            cmEnc.TribulationTrial = cmTrial;
            cmEnc.Player.SetBuff(JindanTribulationRules.CreatePlayerEnvironmentBuff(cmTrial)!);

            // 第 1 秒：抽玩家 10% 当前蓝 = 1000（玩家剩 9000），劫云同步扣 1000（剩 500），噬灵雷域仍在
            DeterministicCombatEngine.AdvanceTo(cmEnc, 1.0 + 1e-9);
            Assert.Equal(9_000d, cmEnc.Player.Manapoints, 3);
            Assert.Equal(500d, cmEnc.Enemies[0].Manapoints, 3);
            Assert.Equal(1d, cmEnc.Player.BuffStacks(CombatDebuffRules.ShilingLeiyuBuffId));

            // 劫云有蓝且玩家低蓝 (<10%)：承受 2× 最终伤害
            cmEnc.Player.Manapoints = 500;
            var hitWhileCloudHasMp = new CombatHitContext { Encounter = cmEnc, Attacker = cmEnc.Enemies[0], Target = cmEnc.Player, AttackStats = cmCloudStats, Side = 2UL, Count = 1, AtSeconds = 1.5 };
            DeterministicCombatEngine.ResolveHit(hitWhileCloudHasMp);

            // 恢复玩家灵力至 9000，再推进至第 2 秒：抽 900 蓝 -> 劫云蓝从 500 归零，噬灵雷域立即移除！
            cmEnc.Player.Manapoints = 9_000;
            DeterministicCombatEngine.AdvanceTo(cmEnc, 2.0 + 1e-9);
            Assert.Equal(8_100d, cmEnc.Player.Manapoints, 3);
            Assert.Equal(0d, cmEnc.Enemies[0].Manapoints, 3);
            Assert.Equal(0d, cmEnc.Player.BuffStacks(CombatDebuffRules.ShilingLeiyuBuffId));

            // 第 3 秒：劫云空蓝，玩家灵力不再被抽取！
            DeterministicCombatEngine.AdvanceTo(cmEnc, 3.0 + 1e-9);
            Assert.Equal(8_100d, cmEnc.Player.Manapoints, 3);

            // 劫云空蓝后，即便玩家低蓝 (<10%) 也不再触发 2× 易伤（伤害恰为有蓝时的一半）
            cmEnc.Player.Manapoints = 500;
            var hitAfterCloudDry = new CombatHitContext { Encounter = cmEnc, Attacker = cmEnc.Enemies[0], Target = cmEnc.Player, AttackStats = cmCloudStats, Side = 2UL, Count = 1, AtSeconds = 3.5 };
            DeterministicCombatEngine.ResolveHit(hitAfterCloudDry);
            Assert.Equal(hitWhileCloudHasMp.Damage * 0.5, hitAfterCloudDry.Damage, 3);
        }

        // (9) 鸿钧磨炼：在固有主题特质之上按重数再叠加 1~3 项高阶机制特质，并将本场全特质升至 Lv.10
        var (hongjun1, _) = JindanTribulationRules.BuildCloudTemplate(JindanRules.PathHongjun, 1, 42, Catalog);
        var (hongjun9, _) = JindanTribulationRules.BuildCloudTemplate(JindanRules.PathHongjun, 9, 42, Catalog);
        Assert.Equal(3, hongjun1.Stats.Traits!.Count);
        Assert.Equal(7, hongjun9.Stats.Traits!.Count);
        Assert.All(hongjun9.Stats.Traits!, id => Assert.Equal(10, hongjun9.Stats.TraitLevels![id]));

        // (10) 流光磨炼：每 10 秒为劫云叠加 1 层疾雷（30.2s 应为 3 层）
        var liuguangEnc = DeterministicCombatEngine.Start("liuguang", 5L,
            new CombatantTemplate(spellPlayerStats), [new CombatantTemplate(dummyCloudStats)]);
        liuguangEnc.TribulationTrial = JindanTribulationRules.BuildTrial(JindanRules.PathLiuguang, 1, 42, expectedHp);
        DeterministicCombatEngine.AdvanceTo(liuguangEnc, 30.2);
        Assert.Equal(3d, liuguangEnc.Enemies[0].BuffStacks(CombatDebuffRules.JileiBuffId));
    }

    [Fact]
    public void UniversalCleanseAndTiangangHutiConsumables_WorkAcrossAllModesWithExactRules()
    {
        // 1. 配方校验：太清化劫丹消耗 10 蕴灵石、CD 120s、耗当前灵力 40%；三件道具均为全通用 combat 栏位消耗品
        Assert.True(Catalog.Items.TryGetValue(new ItemId("item.jingsha-talisman"), out var jingshaItem));
        Assert.True(Catalog.Items.TryGetValue(new ItemId("item.tiangang-huti-talisman"), out var tiangangItem));
        Assert.True(Catalog.Items.TryGetValue(new ItemId("item.taiqing-huajie-pill"), out var taiqingItem));
        Assert.Equal(1, jingshaItem.Consumable!.CleanseDebuffCount);
        Assert.False(jingshaItem.Consumable.CleanseAllDebuffs);
        Assert.True(taiqingItem.Consumable!.CleanseAllDebuffs);
        Assert.Equal(120d, taiqingItem.Consumable.CooldownSeconds, 6);
        Assert.Equal(0d, taiqingItem.Consumable.ManaCostRatio, 6);
        Assert.Equal(0.4d, taiqingItem.Consumable.CurrentManaCostRatio, 6);
        Assert.Contains("combat", jingshaItem.Consumable.UsableInBars);
        Assert.Contains("combat", tiangangItem.Consumable!.UsableInBars);
        Assert.Contains("combat", taiqingItem.Consumable.UsableInBars);
        var taiqingAction = Catalog.Actions.Get(new ActionId("alchemy.refine-taiqing-huajie-pill"));
        Assert.Equal(10d, taiqingAction.Inputs[new ItemId("item.yunling-stone")], 6);

        // 2. 净煞符单解：优先层数最高 -> 同层优先剩余时长最长 -> 绝不误删天象环境状态
        {
            var pStats = CombatantStats.Create(10_000, 100, 0, 2.0, 100, 0);
            var eStats = CombatantStats.Create(10_000, 100, 0, 2.0, 100, 0);
            var enc = DeterministicCombatEngine.Start("cleanse-priority", 21L, new CombatantTemplate(pStats), [new CombatantTemplate(eStats)]);
            var unit = enc.Player;
            unit.SetBuff(new CombatBuffState(CombatDebuffRules.KurongJieqiBuffId, 999_999, 99, "枯荣劫气", ResetOnWave: true));
            unit.SetBuff(new CombatBuffState(CombatDebuffRules.MabiBuffId, 10.0, 3, "麻痹", ResetOnWave: true,
                Effects: [new BuffEffect(BuffEffectChannel.ActionSpeedPoints, -15)]));
            unit.SetBuff(new CombatBuffState(CombatDebuffRules.LeiyinBuffId, 25.0, 5, "雷印", ResetOnWave: true,
                Effects: [new BuffEffect(BuffEffectChannel.DamageTakenBonusPoints, 20)]));
            unit.SetBuff(new CombatBuffState(CombatDebuffRules.YehuoBuffId, 15.0, 5, "业火", ResetOnWave: true,
                Effects: [new BuffEffect(BuffEffectChannel.YehuoBurnPerSecond, 0.10)]));

            Assert.Equal(3, unit.CountDistinctDebuffKinds());
            Assert.Equal(13d, unit.CountTotalDebuffStacks(), 6);

            // 单解 1 个：雷印与业火同为 5 层，雷印到期更晚（25s > 15s），先解雷印
            var first = unit.CleanseDebuffs(1, false);
            Assert.Equal(["雷印"], first);
            Assert.Equal(0d, unit.BuffStacks(CombatDebuffRules.LeiyinBuffId));
            Assert.Equal(2, unit.CountDistinctDebuffKinds());
            Assert.Equal(8d, unit.CountTotalDebuffStacks(), 6);

            // 全解：一次清完剩余的业火与麻痹，枯荣劫气原样保留
            var rest = unit.CleanseDebuffs(0, true);
            Assert.Equal(2, rest.Count);
            Assert.Equal(0, unit.CountDistinctDebuffKinds());
            Assert.Equal(0d, unit.CountTotalDebuffStacks(), 6);
            Assert.Equal(99d, unit.BuffStacks(CombatDebuffRules.KurongJieqiBuffId));
        }

        // 3. 天罡护体符：80% 单次直击抵挡 + 200% MaxHP 封顶 + 单次消耗 + 仅抵挡直接打击（燃烧/业火 DoT 不触发不消耗）
        {
            var pStats = CombatantStats.Create(1_000, 100, 0, 99, 100, 0) with { MagicResistance = 0 };
            var eStats = CombatantStats.Create(100_000, 10_000, 0, 99, 100_000, 0) with { SpellAttack = 100 };
            var enc = DeterministicCombatEngine.Start("tiangang-huti-cap", 22L, new CombatantTemplate(pStats), [new CombatantTemplate(eStats)]);
            var player = enc.Player;
            var enemy = enc.Enemies[0];

            player.SetBuff(new CombatBuffState(
                CombatDebuffRules.TiangangHutiBuffId,
                ExpiresAtSeconds: 5.0,
                Stacks: 1,
                Name: "天罡护体",
                ResetOnWave: true,
                Effects:
                [
                    new BuffEffect(BuffEffectChannel.NextHitDamageBlockRatio, 0.8),
                    new BuffEffect(BuffEffectChannel.NextHitDamageBlockMaxHpRatio, 2.0)
                ]));

            // 3a. 燃烧 DoT（isDirectHit = false）既不被挡伤也不消耗天罡护体
            var dotSettled = CombatDamageSettlement.Apply(enc, enemy, player, 100, isDirectHit: false);
            Assert.Equal(100d, dotSettled.Damage, 3);
            Assert.Equal(900d, player.Hitpoints, 3);
            Assert.Equal(1d, player.BuffStacks(CombatDebuffRules.TiangangHutiBuffId));

            // 3b. 1000 MaxHP 承受 10000 直接打击：80% 为 8000，但封顶 200% MaxHP = 2000 -> 挡 2000、剩 8000（落账后消耗状态）
            player.Hitpoints = 1_000;
            player.Shield = 10_000; // 用护盾承载剩余 8000 以便精确验证残余伤害恰好为 8000
            var bigHit = CombatDamageSettlement.Apply(enc, enemy, player, 10_000, isDirectHit: true);
            Assert.Equal(8_000d, bigHit.Damage, 3);
            Assert.Equal(2_000d, player.Shield, 3);
            Assert.Equal(1_000d, player.Hitpoints, 3);
            Assert.Equal(0d, player.BuffStacks(CombatDebuffRules.TiangangHutiBuffId));

            // 3c. 第二次直接打击不再享受抵挡
            var secondHit = CombatDamageSettlement.Apply(enc, enemy, player, 1_000, isDirectHit: true);
            Assert.Equal(1_000d, secondHit.Damage, 3);

            // 3d. 小额直接打击（1000 伤 <= 200% MaxHP 上限）：精确抵挡 80% = 800，剩余 200
            player.SetBuff(new CombatBuffState(
                CombatDebuffRules.TiangangHutiBuffId,
                ExpiresAtSeconds: 5.0,
                Stacks: 1,
                Name: "天罡护体",
                ResetOnWave: true,
                Effects:
                [
                    new BuffEffect(BuffEffectChannel.NextHitDamageBlockRatio, 0.8),
                    new BuffEffect(BuffEffectChannel.NextHitDamageBlockMaxHpRatio, 2.0)
                ]));
            player.Shield = 0;
            player.Hitpoints = 1_000;
            var smallHit = CombatDamageSettlement.Apply(enc, enemy, player, 1_000, isDirectHit: true);
            Assert.Equal(200d, smallHit.Damage, 3);
            Assert.Equal(800d, player.Hitpoints, 3);
            Assert.Equal(0d, player.BuffStacks(CombatDebuffRules.TiangangHutiBuffId));
        }

        // 4. 自动使用闭环：天罡护体符在普通 PVE 战斗中自动触发且不写入战外 player.Buffs.Active（防跨波复活）
        {
            var player = CreateTribulationChallenger(realmLevel: 42, ultraStrong: false);
            PlayerAttributeResolver.Apply(player, Catalog);
            player.Resources.Hitpoints = player.Resources.MaxHitpoints;
            player.Resources.Manapoints = player.Resources.MaxManapoints;
            var tiangangAsset = new Domain.Economy.AssetKey(new ItemId("item.tiangang-huti-talisman"));
            var wallet = new Domain.Economy.AssetWallet(player.PlayerId);
            wallet.Restore([new(player.PlayerId, tiangangAsset, 5, 0)]);
            player.Settings.AutoUseSlots.Add(new(AutoUseBar.Combat, 0, "item.tiangang-huti-talisman", 5, true, Group: AutoUseSlotState.SlotGroupGeneral));
            player.EnqueuePriority(new ActionIntent(new ActionId("combat.hunt-qi-beast"), RepeatCount: 2), BaseTime, Catalog.Actions);
            // 推进越过寻怪期进入战斗并让消耗品在战斗刻激活
            var now = BaseTime;
            var activated = false;
            var eventLog = new List<string>();
            for (var i = 0; i < 40; i++)
            {
                now = now.AddSeconds(1);
                var simRes = SimulationEngine.AdvanceTo(player, now, Catalog, wallet);
                foreach (var ev in simRes.Events) eventLog.Add($"[{i}] {ev.Code}:{ev.Message}");
                if (simRes.Events.Any(e => e.Code == "auto-use.activated" && e.ItemDeltas is not null && e.ItemDeltas.ContainsKey(new ItemId("item.tiangang-huti-talisman"))))
                {
                    activated = true;
                    break;
                }
            }
            var exp = player.Actions.Count > 0 ? player.Actions[0].Expedition : null;
            Assert.True(activated,
                $"天罡护体符应在普通 PVE 战内自动激活，actions={player.Actions.Count}, phase={exp?.Phase}, outcome={exp?.Outcome}, elapsed={exp?.BattleElapsedSeconds}, mp={player.Resources.Manapoints}/{player.Resources.MaxManapoints}, hp={player.Resources.Hitpoints}/{player.Resources.MaxHitpoints}, slotCd={player.Settings.AutoUseSlots[0].CooldownUntilUnixSeconds}, activeBuffs={string.Join(",", player.Buffs.Active.Select(b => b.BuffId))}, events:\n{string.Join('\n', eventLog)}");
            Assert.DoesNotContain(player.Buffs.Active, b => b.BuffId == CombatDebuffRules.TiangangHutiBuffId);
        }
    }

    [Fact]
    public void FullTribulationAction_ClearsAll9Waves_PersistsGrades_AndEmitsFirstNineGradeEventOnlyOnce()
    {
        var player = CreateTribulationChallenger(realmLevel: 42, ultraStrong: true);
        var cap = player.Progression.Experience;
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
        Assert.Equal(cap / 2, player.Progression.Experience);
        Assert.True(sawInterWave10s, "波间应存在固定 10 秒劫云凝聚间隔");
        // 首次正式凝丹前：9 重通关记录在 PendingWaves，不立刻成丹也不在战斗中提前触发全服贺道
        Assert.True(player.Progression.Jindan.PendingWaveOf(JindanRules.PathWuji) == 9,
            $"预期无极待凝丹 9 重，实际 {player.Progression.Jindan.PendingWaveOf(JindanRules.PathWuji)}，事件：\n{string.Join('\n', allEvents)}");
        Assert.Equal(0, player.Progression.Jindan.GradeOf(JindanRules.PathWuji));
        Assert.Null(player.Progression.Jindan.ActivePathId);
        Assert.Empty(nineGradeEvents);

        // 手动点击突破凝丹：正式证得「丹成九品·无极」并首次返回 IsFirstNineGrade = true
        var condensed = player.CondenseJindan(JindanRules.PathWuji);
        Assert.Equal(9, condensed.Grade);
        Assert.True(condensed.IsFirstNineGrade);
        Assert.Equal(9, player.Progression.Jindan.GradeOf(JindanRules.PathWuji));
        Assert.Equal(JindanRules.PathWuji, player.Progression.Jindan.ActivePathId);
        Assert.Equal(0, player.Progression.Jindan.PendingWaveOf(JindanRules.PathWuji));

        // 已成丹后再渡劫第二条道途（七杀）至九品：每破一重即时落盘刷新品阶，且九品全服贺道不再重复触发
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
        Assert.Equal(0, player.Progression.Experience);
        Assert.Equal(9, player.Progression.Jindan.GradeOf(JindanRules.PathQisha));
        Assert.Equal(0, secondNineEvents);
    }

    [Fact]
    public void TribulationPriorityEnqueue_PreservesExistingQueue_AndResumesPendingWaveOnRetry()
    {
        var player = CreateTribulationChallenger(realmLevel: 42, ultraStrong: false);
        player.ChooseJindanPath(JindanRules.PathWuji, Catalog.RealmProgression);
        player.RecordJindanPendingWave(JindanRules.PathWuji, 2);
        player.Resources.MaxHitpoints = 10;
        player.Resources.Hitpoints = 10;

        // 先排队原有修炼行动，再置顶插队加入金丹天劫：原队列必须完整保留在索引 1
        var cultivationActionId = PlayerAggregate.ResolveHighestAvailableCultivation(Catalog.Actions, 42)!.Id;
        player.Enqueue(new ActionIntent(cultivationActionId, RepeatCount: 5), BaseTime, Catalog.Actions);
        var originalActionId = player.Actions[0].Id;

        player.EnqueuePriority(
            new ActionIntent(new ActionId(JindanTribulationRules.TribulationActionId), RepeatCount: 1, TargetItemId: JindanRules.PathWuji),
            BaseTime,
            Catalog.Actions);

        Assert.Equal(2, player.Actions.Count);
        Assert.Equal(JindanTribulationRules.TribulationActionId, player.Actions[0].Intent.ActionId.Value);
        Assert.Equal(originalActionId, player.Actions[1].Id);

        // 推进 0.5s：应从待凝丹重数 + 1 = 第 3 重起渡
        SimulationEngine.AdvanceTo(player, BaseTime.AddSeconds(0.5), Catalog);
        Assert.Equal(3, player.Actions[0].Expedition!.WaveNumber);
        Assert.Equal(3, player.Actions[0].Expedition!.TribulationStartWave);

        // 战败后天劫离场且留 1 HP，原修炼行动恢复队首继续保留，待凝丹 2 重不丢失
        var now = BaseTime.AddSeconds(0.5);
        for (var i = 0; i < 60 && player.Actions.Count > 1; i++)
        {
            now = now.AddSeconds(1);
            SimulationEngine.AdvanceTo(player, now, Catalog);
        }

        Assert.Single(player.Actions);
        Assert.Equal(originalActionId, player.Actions[0].Id);
        Assert.Equal(2, player.Progression.Jindan.PendingWaveOf(JindanRules.PathWuji));
        Assert.Equal(0, player.Progression.Jindan.GradeOf(JindanRules.PathWuji));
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
        Assert.Equal(1, player.Progression.Jindan.FailureStacks);
        Assert.DoesNotContain(player.Buffs.Active, b => b.BuffId == "buff.jindan.lijie");

        // 切换道途后仍保留历劫层数；以剩余半层直接开第二轮。
        player.EnqueuePriority(new ActionIntent(new ActionId(JindanTribulationRules.TribulationActionId),
            RepeatCount: 1, TargetItemId: JindanRules.PathQisha), now, Catalog.Actions);
        SimulationEngine.AdvanceTo(player, now.AddSeconds(1.1), Catalog);
        Assert.Equal(0, player.Progression.Experience);
        var buff = Assert.Single(player.Actions[0].Expedition!.PlayerState!.Buffs!, b => b.BuffId == "buff.jindan.lijie");
        Assert.Equal(1, buff.Stacks);
        Assert.True(buff.ResetOnWave);
        Assert.Contains(buff.Effects!, e => e.Channel == BuffEffectChannel.DamageBonusPoints && e.Value == 25);
        Assert.Contains(buff.Effects!, e => e.Channel == BuffEffectChannel.DamageAbsorptionPoints && e.Value == 25);
        SimulationEngine.AdvanceTo(player, now.AddMinutes(1), Catalog);
        Assert.Equal(2, player.Progression.Jindan.FailureStacks);
        Assert.DoesNotContain(player.Buffs.Active, b => b.BuffId == "buff.jindan.lijie");
    }

    [Fact]
    public void InterruptedTribulation_ReopeningChargesAgainWithoutFailure()
    {
        var player = CreateTribulationChallenger(ultraStrong: false);
        var cap = player.Progression.Experience;
        var intent = new ActionIntent(new ActionId(JindanTribulationRules.TribulationActionId), RepeatCount: 1, TargetItemId: JindanRules.PathWuji);
        Assert.False(JindanRules.CanInitiateTribulation(42, false, cap / 2, cap));
        for (var attempt = 1; attempt <= 2; attempt++)
        {
            player.EnqueuePriority(intent, player.LastSimulatedAt, Catalog.Actions);
            SimulationEngine.AdvanceTo(player, player.LastSimulatedAt.AddSeconds(0.5), Catalog);
            Assert.True(player.Progression.Jindan.HasStarted);
            Assert.Equal(cap - attempt * cap / 2, player.Progression.Experience);
            var snapshot = player.ExportState();
            // 即使首重尚无进度记录，恢复中的远征本身也证明已开劫。
            player = PlayerAggregate.Restore(snapshot with { Progression = snapshot.Progression with { JindanHasStarted = false } });
            Assert.True(player.Progression.Jindan.HasStarted);
            SimulationEngine.AdvanceTo(player, player.LastSimulatedAt.AddSeconds(0.25), Catalog);
            Assert.Equal(cap - attempt * cap / 2, player.Progression.Experience);
            Assert.True(player.RemoveAction(player.Actions[0].Id));
            Assert.Equal(0, player.Progression.Jindan.FailureStacks);
        }
        player.ChooseJindanPath(JindanRules.PathQisha, Catalog.RealmProgression);
        player.EnqueuePriority(intent, player.LastSimulatedAt, Catalog.Actions);
        SimulationEngine.AdvanceTo(player, player.LastSimulatedAt.AddSeconds(1), Catalog);
        Assert.Equal(0, player.Progression.Experience);
        Assert.DoesNotContain(player.Actions, a => a.Expedition is not null);
    }

    [Fact]
    public void TaiqingHuajiePill_Deducts40PercentCurrentMana_AndWorksAtZeroMana()
    {
        var player = CreateTribulationChallenger(realmLevel: 42, ultraStrong: false);
        // 在普通野外讨伐战斗中验证太清化劫丹（渡劫内外全通用）：120s 冷却、消耗 40% 当前灵力、0 灵力时消耗 0 仍可用
        var wallet = new AssetWallet(player.PlayerId);
        wallet.Credit(new AssetKey(new ItemId("item.taiqing-huajie-pill")), 3, "test");
        player.Settings.AutoUseSlots.Add(new AutoUseSlotState(
            "combat", 0, "item.taiqing-huajie-pill", Quantity: 1, Enabled: true, RemainingDurationSeconds: 0,
            Group: AutoUseSlotState.SlotGroupPotion));
        player.EnqueuePriority(
            new ActionIntent(new ActionId("combat.hunt-qi-beast"), RepeatCount: 5),
            BaseTime,
            Catalog.Actions);

        // 先推进到入战
        var at = BaseTime;
        for (var i = 0; i < 40; i++)
        {
            at = at.AddSeconds(0.5);
            SimulationEngine.AdvanceTo(player, at, Catalog, wallet);
            if (player.Actions.Count > 0 && player.Actions[0].Expedition?.Phase == CombatExpeditionPhase.Combat)
                break;
        }
        Assert.Equal(CombatExpeditionPhase.Combat, player.Actions[0].Expedition!.Phase);

        static CombatBuffState[] MakeDebuffs(double battleElapsed) =>
        [
            new(CombatDebuffRules.MabiBuffId, battleElapsed + 30, 2, "麻痹", ResetOnWave: true, Effects: [new BuffEffect(BuffEffectChannel.ActionSpeedPoints, -15)]),
            new(CombatDebuffRules.LeiyinBuffId, battleElapsed + 30, 3, "雷印", ResetOnWave: true, Effects: [new BuffEffect(BuffEffectChannel.DamageTakenBonusPoints, 20)])
        ];

        // 1. 当前灵力 1000 且挂 2 种负面 -> 触发默认条件 debuff-count >= 2 -> 扣除 40% 当前灵力（剩 600）并清空全部负面
        var exp = player.Actions[0].Expedition!;
        var snap = exp.PlayerState!;
        player.Resources.MaxHitpoints = 10_000_000;
        player.Resources.Hitpoints = 10_000_000;
        player.Resources.Manapoints = 1_000;
        player.Actions[0].Expedition = exp with
        {
            PlayerHitpoints = 10_000_000,
            PlayerManapoints = 1_000,
            PlayerState = snap with { Hitpoints = 10_000_000, Manapoints = 1_000, Buffs = MakeDebuffs(exp.BattleElapsedSeconds), NextAttackAtSeconds = snap.NextAttackAtSeconds + 999 },
            Enemies = exp.Enemies!.Select(e => e with { State = e.State with { Hitpoints = 10_000_000, NextAttackAtSeconds = e.State.NextAttackAtSeconds + 999 } }).ToArray()
        };

        at = at.AddSeconds(0.1);
        var res1 = SimulationEngine.AdvanceTo(player, at, Catalog, wallet);
        Assert.Contains(res1.AssetDeltas, d => d.Asset.ItemId.Value == "item.taiqing-huajie-pill" && d.QuantityDelta == -1);
        Assert.InRange(player.Resources.Manapoints, 599.0, 601.0); // 1000 * (1 - 0.4) = 600
        Assert.DoesNotContain(player.Actions[0].Expedition!.PlayerState!.Buffs ?? [], b => b.BuffId is CombatDebuffRules.MabiBuffId or CombatDebuffRules.LeiyinBuffId);

        // 2. 验证冷却为 120s：在冷却期内（+60s）再次挂 2 个负面不应触发
        var atMidCd = at.AddSeconds(60);
        var expMid = player.Actions[0].Expedition!;
        player.Actions[0].Expedition = expMid with
        {
            PlayerState = expMid.PlayerState! with { Buffs = MakeDebuffs(expMid.BattleElapsedSeconds), NextAttackAtSeconds = expMid.BattleElapsedSeconds + 999 },
            Enemies = expMid.Enemies!.Select(e => e with { State = e.State with { Hitpoints = 10_000_000, NextAttackAtSeconds = expMid.BattleElapsedSeconds + 999 } }).ToArray()
        };
        var resMid = SimulationEngine.AdvanceTo(player, atMidCd, Catalog, wallet);
        Assert.DoesNotContain(resMid.AssetDeltas, d => d.Asset.ItemId.Value == "item.taiqing-huajie-pill");

        // 3. 越过 120s 冷却边界后清零当前灵力并挂 2 个负面，再推进 0.1s（不跨 5s 回蓝网格）：0 灵力时消耗 0 仍可成功服用
        var atAfterCd = at.AddSeconds(120.5);
        SimulationEngine.AdvanceTo(player, atAfterCd, Catalog, wallet);
        var exp2 = player.Actions[0].Expedition!;
        player.Resources.Manapoints = 0;
        player.Actions[0].Expedition = exp2 with
        {
            PlayerManapoints = 0,
            PlayerState = exp2.PlayerState! with { Manapoints = 0, Buffs = MakeDebuffs(exp2.BattleElapsedSeconds), NextAttackAtSeconds = exp2.BattleElapsedSeconds + 999 },
            Enemies = exp2.Enemies!.Select(e => e with { State = e.State with { Hitpoints = 10_000_000, NextAttackAtSeconds = exp2.BattleElapsedSeconds + 999 } }).ToArray()
        };
        var res2 = SimulationEngine.AdvanceTo(player, atAfterCd.AddSeconds(0.1), Catalog, wallet);
        Assert.Contains(res2.AssetDeltas, d => d.Asset.ItemId.Value == "item.taiqing-huajie-pill" && d.QuantityDelta == -1);
        Assert.Equal(0d, player.Resources.Manapoints, 3);
        Assert.DoesNotContain(player.Actions[0].Expedition!.PlayerState!.Buffs ?? [], b => b.BuffId is CombatDebuffRules.MabiBuffId or CombatDebuffRules.LeiyinBuffId);
    }

    [Fact]
    public void XuejiFormation_AccumulatesAllActualHpLoss_BurstsHighestAbsoluteHpEnemy_NonRecursive_AndClearsOnBattleEnd()
    {
        // 1. 配表与配方门禁验证
        Assert.True(Catalog.Items.TryGetValue(new ItemId(CombatFormationRules.XuejiFormationItemId), out var diskItem));
        Assert.Equal(40, diskItem.Level);
        Assert.Equal(4, diskItem.Tier);
        Assert.Equal(4200d, diskItem.SellPrice, 6);
        Assert.True(diskItem.Consumable!.IsContinuous);
        Assert.Equal(300d, diskItem.Consumable.DurationSeconds, 6);
        Assert.Contains(CombatFormationRules.XuejiStackBuffId, Catalog.TriggerBuffIds);
        var craftAction = Catalog.Actions.Get(new ActionId("formation.craft-xueji"));
        Assert.Equal(50d, craftAction.DurationSeconds, 6);
        Assert.Equal(6d, craftAction.Inputs[new ItemId("item.xuanyu-essence")], 6);
        Assert.Equal(4d, craftAction.Inputs[new ItemId("item.ruin-seal")], 6);
        Assert.Equal(5d, craftAction.Inputs[new ItemId("item.yunling-stone")], 6);

        // 2. 战内实测：护盾不计、敌我任意实际扣血均 1:1 叠层；超过 MaxHP 立刻对最高绝对生命敌方爆发且自身爆发不充能
        var casterStats = CombatantStats.Create(1_000, 100, 0, 99, 100, 0) with
        {
            MagicResistance = 0,
            FormationDamageBonusPoints = 50 // +50% 阵法增伤
        };
        // 敌 A：500/500 (100%)，敌 B：800/2000 (40%)；绝对生命值最高的是敌 B！
        var foeAStats = CombatantStats.Create(500, 10, 0, 99, 100, 0) with { MagicResistance = 0 };
        var foeBStats = CombatantStats.Create(2_000, 10, 0, 99, 100, 0) with { MagicResistance = 0 };
        var enc = DeterministicCombatEngine.Start("xueji-burst-test", 77L,
            new CombatantTemplate(casterStats),
            [new CombatantTemplate(foeAStats), new CombatantTemplate(foeBStats)]);
        var caster = enc.Player;
        var foeA = enc.Enemies[0];
        var foeB = enc.Enemies[1];
        foeB.Hitpoints = 800; // 40% 血，但绝对生命 800 > 敌 A 500
        caster.SetBuff(new CombatBuffState(CombatFormationRules.XuejiFormationBuffId, 300, 1, "血祭阵", ResetOnWave: true));
        Assert.False(CombatDebuffRules.IsDebuff(new CombatBuffState(CombatFormationRules.XuejiStackBuffId, CombatTraitRules.BattleLifetimeSeconds, 100, "血祭")));

        // 2a. 被护盾完全吸收的伤害不增加血祭层数
        caster.Shield = 500;
        CombatDamageSettlement.Apply(enc, foeA, caster, 300);
        Assert.Equal(200d, caster.Shield, 6);
        Assert.Equal(0d, caster.BuffStacks(CombatFormationRules.XuejiStackBuffId), 6);
        caster.Shield = 0;

        // 2b. 己方掉 600 血 + 敌方掉 400 血 = 1000 层（等于 MaxHP，尚未严格超过，不触发爆发）
        CombatDamageSettlement.Apply(enc, foeA, caster, 600);
        Assert.Equal(600d, caster.BuffStacks(CombatFormationRules.XuejiStackBuffId), 6);
        // 让敌 B 当前血变为 1500（先调到 1900 再扣 400 -> 留 1500）
        foeB.Hitpoints = 1_900;
        CombatDamageSettlement.Apply(enc, caster, foeB, 400);
        Assert.Equal(1_000d, caster.BuffStacks(CombatFormationRules.XuejiStackBuffId), 6);
        Assert.Null(enc.DerivedEvents);

        // 2c. 再让敌 A 掉 100 血 -> 总层数 1100 > 1000（严格超过 MaxHP）
        // 立刻触发爆发：清空 buff.xueji，打当前绝对血量最高的 foeB（1500 > foeA 的 400），
        // 原始威力 = 1100 * 1.5 = 1650 术法伤（经抗性重击阻尼结算约为 1572.572）-> foeB 1500 -> 0 阵亡；且爆发造成的 1500 掉血绝不回充 buff.xueji！
        var expectedBurstDamage = DeterministicCombatEngine.ResolveStrikeDamage(
            caster.EffectiveStats with { AttackPower = 1_650, DamageKind = CombatDamageKind.Spell, Element = CombatElement.None },
            foeB, isTalismanOrFormation: true, encounter: enc);
        CombatDamageSettlement.Apply(enc, caster, foeA, 100);
        Assert.Equal(0d, caster.BuffStacks(CombatFormationRules.XuejiStackBuffId), 6);
        Assert.Equal(400d, foeA.Hitpoints, 3);
        Assert.Equal(0d, foeB.Hitpoints, 3);
        Assert.NotNull(enc.DerivedEvents);
        var burstEv = Assert.Single(enc.DerivedEvents!);
        Assert.Equal(CombatFormationRules.XuejiFormationItemId, burstEv.AbilityId);
        Assert.Equal(foeB.Id, burstEv.TargetId);
        Assert.Equal(expectedBurstDamage, burstEv.Damage, 6);

        // 3. 单场战斗（波次）结束后清空层数验证（ResetOnWave = true，不带入下一波/下一场战斗）
        foeA.Hitpoints = 500;
        CombatDamageSettlement.Apply(enc, caster, foeA, 250);
        Assert.Equal(250d, caster.BuffStacks(CombatFormationRules.XuejiStackBuffId), 6);
        var xuejiBuff = Assert.Single(caster.Buffs, b => b.BuffId == CombatFormationRules.XuejiStackBuffId);
        Assert.True(xuejiBuff.ResetOnWave);
        // 波次/战斗结束导出跨波携带态时，buff.xueji 被自动清空，不带入下一波或下一场战斗
        var carried = PlayerCombatBuffState.FromCombatant(caster, elapsedSeconds: 120);
        Assert.DoesNotContain(carried.Buffs, b => b.BuffId == CombatFormationRules.XuejiStackBuffId);
        Assert.True(carried.IsEmpty);

        // 4. 对称同刻波次验证：双侧同时挂血祭阵并在同刻造成伤害后互爆、零循环充能
        var symStats = CombatantStats.Create(1_000, 100, 0, 1.0, 100, 0) with { MagicResistance = 0 };
        var symEnc = CombatEncounterState.CreateSymmetric("xueji-sym", 42L,
            [new CombatantTemplate(symStats)], [new CombatantTemplate(symStats)]);
        var unitA = symEnc.SideA[0];
        var unitB = symEnc.SideB[0];
        unitA.Hitpoints = unitB.Hitpoints = 300; // 确保减免后的血祭爆发仍能同刻互杀。
        unitA.SetBuff(new CombatBuffState(CombatFormationRules.XuejiFormationBuffId, 300, 1, "血祭阵", ResetOnWave: true));
        unitB.SetBuff(new CombatBuffState(CombatFormationRules.XuejiFormationBuffId, 300, 1, "血祭阵", ResetOnWave: true));
        unitA.SetBuff(new CombatBuffState(CombatFormationRules.XuejiStackBuffId, CombatTraitRules.BattleLifetimeSeconds, 950, "血祭", ResetOnWave: true));
        unitB.SetBuff(new CombatBuffState(CombatFormationRules.XuejiStackBuffId, CombatTraitRules.BattleLifetimeSeconds, 950, "血祭", ResetOnWave: true));
        var wave = new SimultaneousCombatWave(0);
        symEnc.ActiveWave = wave;
        wave.BeginActor();
        CombatDamageSettlement.Apply(symEnc, unitA, unitB, 240);
        wave.BeginActor();
        CombatDamageSettlement.Apply(symEnc, unitB, unitA, 240);
        symEnc.ActiveWave = null;
        List<CombatEvent>? waveEvents = null;
        wave.Commit(symEnc, ref waveEvents);
        // 双方共掉 120 血 -> 950 + 120 = 1070 > 1000 -> 双侧同步爆发且互不回充
        Assert.Equal(0d, unitA.BuffStacks(CombatFormationRules.XuejiStackBuffId), 6);
        Assert.Equal(0d, unitB.BuffStacks(CombatFormationRules.XuejiStackBuffId), 6);
        Assert.Equal(0d, unitA.Hitpoints, 3);
        Assert.Equal(0d, unitB.Hitpoints, 3);
        Assert.NotNull(waveEvents);
        Assert.Equal(2, waveEvents!.Count(e => e.AbilityId == CombatFormationRules.XuejiFormationItemId));
    }
}

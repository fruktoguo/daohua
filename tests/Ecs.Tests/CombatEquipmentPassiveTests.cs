using System.Text.Json;
using DaoHua.Ecs;
using DaoHua.Ecs.Components;
using DaoHua.Ecs.Systems;
using Domain.Combat;
using Domain.Common;
using Domain.GameData;
using Domain.Player;
using Xunit;
using YuoCore.Ecs;
using YuoCore.Runtime;

namespace Ecs.Tests;

/// <summary>追忆副本核心装备品阶预算与四大专属机制被动回归测试。</summary>
[Collection("ECS telemetry")]
public sealed class CombatEquipmentPassiveTests
{
    private static CombatantStats Stats(double hp = 10_000, double attack = 100, double interval = 100)
        => CombatantStats.Create(hp, attack, 0, interval) with { Accuracy = 10_000, Evasion = 0 };

    [Fact]
    public void RemembranceEquipmentAndMaterials_HaveElevatedTiersAndResolvePassiveMask()
    {
        var catalog = GameDataCatalog.LoadEmbedded();

        Assert.Equal(3, catalog.RawItems["item.qingyun-secret-crystal"].GetProperty("tier").GetInt32());
        Assert.Equal(3, catalog.RawItems["item.boundary-spirit-shard"].GetProperty("tier").GetInt32());
        Assert.Equal(4, catalog.RawItems["item.starfall-astral-core"].GetProperty("tier").GetInt32());
        Assert.Equal(5, catalog.RawItems["item.wumeng-sword-soul"].GetProperty("tier").GetInt32());
        Assert.Equal(5, catalog.RawItems["item.cangwu-tianshu-crystal"].GetProperty("tier").GetInt32());

        var changhu = catalog.RawEquipments["equipment.changhu-pendant"];
        var goldenApe = catalog.RawEquipments["equipment.golden-ape-cloak"];
        var starfall = catalog.RawEquipments["equipment.starfall-crown"];
        var wuyin = catalog.RawEquipments["equipment.wuyin-spirit-sword"];
        var tianshuStaff = catalog.RawEquipments["equipment.cangwu-tianshu-staff"];

        Assert.Equal((3, 3), (changhu.GetProperty("tier").GetInt32(), changhu.GetProperty("quality").GetInt32()));
        Assert.Equal((3, 3), (goldenApe.GetProperty("tier").GetInt32(), goldenApe.GetProperty("quality").GetInt32()));
        Assert.Equal((4, 4), (starfall.GetProperty("tier").GetInt32(), starfall.GetProperty("quality").GetInt32()));
        Assert.Equal((5, 5), (wuyin.GetProperty("tier").GetInt32(), wuyin.GetProperty("quality").GetInt32()));
        Assert.Equal((5, 5), (tianshuStaff.GetProperty("tier").GetInt32(), tianshuStaff.GetProperty("quality").GetInt32()));

        var player = PlayerAggregate.Create(
            new PlayerId(Guid.NewGuid()),
            new AccountId(Guid.NewGuid()),
            "追忆测试者",
            DateTimeOffset.UnixEpoch,
            catalog.Fingerprint);
        player.Progression.RealmLevel = 30;
        foreach (var eqId in new[]
        {
            CombatEquipmentRules.ChanghuPendantId,
            CombatEquipmentRules.GoldenApeCloakId,
            CombatEquipmentRules.StarfallCrownId,
            CombatEquipmentRules.WuyinSpiritSwordId,
            CombatEquipmentRules.CangwuTianshuStaffId
        })
        {
            player.Loadout.EquippedItemIds.Add(new ItemId(eqId));
            player.Loadout.Equipment.Add(new PlayerEquipmentSlot(eqId, 10));
        }

        var resolved = PlayerAttributeResolver.Resolve(player, catalog);
        Assert.Equal(EquipmentPassives.AllMask, resolved.EquipmentPassives);
        Assert.Equal(EquipmentPassives.AllMask, resolved.ToCombatant(0).EquipmentPassives);
        Assert.Contains(CombatEquipmentRules.JianjueBuffId, catalog.TriggerBuffIds);
        Assert.Contains(CombatEquipmentRules.CantianJueyiBuffId, catalog.TriggerBuffIds);
        Assert.Contains(CombatEquipmentRules.TianshuBuffId, catalog.TriggerBuffIds);
    }

    [Fact]
    public void Elei_TriggersWoodSpellStrikeOnCriticalHit_RespectsFixedCooldownAndEcsParity()
    {
        CombatEncounterState CreateEncounter()
        {
            var attackerStats = Stats(hp: 5_000, attack: 100, interval: 1.0) with
            {
                SpellAttack = 80,
                Critical = 1_000_000,
                CooldownReductionPoints = 300, // 75% CDR：验证恶雷固定 5s 冷却不受冷却缩减影响
                EquipmentPassives = EquipmentPassives.Elei
            };
            var targetStats = Stats(hp: 50_000, attack: 0, interval: 100) with
            {
                CriticalResistance = 0,
                WoodDamageReductionPoints = 0
            };
            return CombatEventAdvanceSystem.Start("elei-parity", 42, attackerStats, targetStats);
        }

        var inline = CreateEncounter();
        var ecs = CreateEncounter();
        using var fibers = new YuoFiberManager();
        var world = fibers.CreateFiber("elei-ecs", setWorldAsDefault: false).World;
        foreach (var unit in ecs.PlayerAllies.Concat(ecs.Enemies))
        {
            var entity = new YuoEntity(world);
            entity.AddComponent<CombatantComponent>().State = unit;
            CombatTriggerSurface.Attach(entity, unit);
        }
        ecs.TriggerSink = new EcsCombatTriggerSink(world);

        // 推进至 6.5 秒：1s 暴击触发第 1 次恶雷；2s~5s 冷却未就绪不触发；6s 暴击触发第 2 次恶雷。
        var inlineRes = CombatEventAdvanceSystem.AdvanceTo(inline, 6.5);
        var ecsRes = CombatEventAdvanceSystem.AdvanceTo(ecs, 6.5);

        Assert.Equal(inlineRes.Events, ecsRes.Events);
        var eleiEvents = inlineRes.Events.Where(e => e.AbilityId == CombatEquipmentRules.ChanghuPendantId).ToArray();
        Assert.Equal(2, eleiEvents.Length);
        Assert.Equal(1.0, eleiEvents[0].AtSeconds, 6);
        Assert.Equal(6.0, eleiEvents[1].AtSeconds, 6);
        // 原始威力 = 100*1.0 + 80*0.5 = 140，目标 0 法抗 => 重击阻尼减伤
        var expectedDamage = CombatResistanceTestMath.Damage(140, 0);
        Assert.Equal(expectedDamage, eleiEvents[0].Damage, 6);
        Assert.Equal(CombatDamageKind.Spell, eleiEvents[0].DamageKind);

        // 快照往返保留恶雷冷却时刻（6.0s 触发后，10.5s 内仍处于 5s CD 内，不得提前触发）
        var restored = CombatEncounterState.Restore(
            inline.EncounterId,
            inline.Seed,
            new CombatantTemplate(inline.Player.Stats),
            CombatEncounterState.Snapshot(inline.Player),
            [new CombatantTemplate(inline.Enemies[0].Stats)],
            [CombatEncounterState.Snapshot(inline.Enemies[0])],
            inline.ElapsedSeconds,
            inline.Outcome,
            inline.Sequence);
        var afterRestore = CombatEventAdvanceSystem.AdvanceTo(restored, 10.5);
        Assert.DoesNotContain(afterRestore.Events, e => e.AbilityId == CombatEquipmentRules.ChanghuPendantId);
        var afterCd = CombatEventAdvanceSystem.AdvanceTo(restored, 11.5);
        Assert.Single(afterCd.Events, e => e.AbilityId == CombatEquipmentRules.ChanghuPendantId);

        // 未暴击时绝不触发恶雷
        var noCrit = CombatEventAdvanceSystem.Start(
            "elei-no-crit", 42,
            Stats(hp: 5_000, attack: 100, interval: 1.0) with { Critical = 0, EquipmentPassives = EquipmentPassives.Elei },
            Stats(hp: 50_000, attack: 0, interval: 100));
        var noCritRes = CombatEventAdvanceSystem.AdvanceTo(noCrit, 3.0);
        Assert.DoesNotContain(noCritRes.Events, e => e.AbilityId == CombatEquipmentRules.ChanghuPendantId);
    }

    [Fact]
    public void Jianjue_StacksUpToThirtyAndTriggersCantianJueyiOnBasicAttackAndSkillCompletion()
    {
        var selfHealSkill = JsonDocument.Parse(
            """{"id":"ability.test-self-heal","category":"spell","effectType":"heal","flatHealing":10,"castMilliseconds":1000,"cooldownMilliseconds":5000,"targetType":"self"}""")
            .RootElement.Clone();

        var playerStats = Stats(hp: 100_000, attack: 50, interval: 2.0) with
        {
            Defense = 100,
            MagicResistance = 200,
            EquipmentPassives = EquipmentPassives.Jianjue
        };
        var fastEnemy = Stats(hp: 50_000, attack: 10, interval: 0.1);
        var passiveEnemy = Stats(hp: 50_000, attack: 0, interval: 100);

        var encounter = CombatEventAdvanceSystem.StartAllied(
            "jianjue-cantian", 7,
            [new CombatantTemplate(playerStats, [new SkillSlot(selfHealSkill, Triggers: [])])],
            selfIndex: 0,
            [new CombatantTemplate(fastEnemy), new CombatantTemplate(passiveEnemy)]);

        // 1.0s 时：敌方已攻击 10 次，玩家完成首次技能吟唱时还未满 30 层，不触发参天决意
        var phase1 = CombatEventAdvanceSystem.AdvanceTo(encounter, 1.0);
        Assert.Equal(10, encounter.Player.BuffStacks(CombatEquipmentRules.JianjueBuffId));
        Assert.Equal(110.0, encounter.Player.EffectiveStats.Defense, 6);
        Assert.Equal(220.0, encounter.Player.EffectiveStats.MagicResistance, 6);
        Assert.Equal(0, encounter.Player.BuffStacks(CombatEquipmentRules.CantianJueyiBuffId));
        Assert.DoesNotContain(phase1.Events, e => e.AbilityId == CombatEquipmentRules.CantianJueyiBuffId);

        // 5.5s 时：3.0s 敌方第 30 次命中叠满坚决 30 层（双抗 ×1.30 -> 130 / 260），获得参天决意；
        // 且玩家在 5.0s 普攻完成时对全部 2 名敌方触发土属性物理震击（威力 = 130*0.2 + 260*0.2 = 78）。
        var phase2 = CombatEventAdvanceSystem.AdvanceTo(encounter, 5.5);
        Assert.Equal(30, encounter.Player.BuffStacks(CombatEquipmentRules.JianjueBuffId));
        Assert.Equal(1, encounter.Player.BuffStacks(CombatEquipmentRules.CantianJueyiBuffId));
        Assert.Equal(130.0, encounter.Player.EffectiveStats.Defense, 6);
        Assert.Equal(260.0, encounter.Player.EffectiveStats.MagicResistance, 6);

        var basicCantian = phase2.Events.Where(e => e.AbilityId == CombatEquipmentRules.CantianJueyiBuffId).ToArray();
        Assert.Equal(2, basicCantian.Length);
        var expectedCantianDmg = CombatResistanceTestMath.Damage(78, 0);
        Assert.All(basicCantian, ev =>
        {
            Assert.Equal(CombatDamageKind.Physical, ev.DamageKind);
            Assert.Equal(expectedCantianDmg, ev.Damage, 6);
        });

        // 推进至下一次技能吟唱完成（6.0s 冷却就绪起手 -> 7.0s 吟唱完成），验证主动技能完成同样触发参天决意！
        var phase3 = CombatEventAdvanceSystem.AdvanceTo(encounter, 7.2);
        var skillMomentEvents = phase3.Events
            .Where(e => e.AbilityId == CombatEquipmentRules.CantianJueyiBuffId && Math.Abs(e.AtSeconds - 7.0) < 1e-6)
            .ToArray();
        Assert.Equal(2, skillMomentEvents.Length);
    }

    [Fact]
    public void Xingyun_StrikesAllAliveEnemiesExactlyAtTenSecondsAndAppliesBurnStacks()
    {
        // 攻速间隔设为 100s 且零回复：证明即使无任何其他 1s/5s 事件，ScanBuffUnit 也会在 10.0s 唤醒星陨边界。
        var playerStats = Stats(hp: 10_000, attack: 100, interval: 100) with
        {
            SpellAttack = 50,
            EquipmentPassives = EquipmentPassives.Xingyun
        };
        var enemyStats = Stats(hp: 50_000, attack: 0, interval: 100);
        var encounter = CombatEventAdvanceSystem.Start(
            "xingyun-10s", 11,
            new CombatantTemplate(playerStats),
            [new CombatantTemplate(enemyStats), new CombatantTemplate(enemyStats)]);

        var before10 = CombatEventAdvanceSystem.AdvanceTo(encounter, 9.9);
        Assert.Empty(before10.Events);
        Assert.False(encounter.Player.StarfallTriggered);

        var at10 = CombatEventAdvanceSystem.AdvanceTo(encounter, 10.0);
        Assert.True(encounter.Player.StarfallTriggered);
        var starfallHits = at10.Events.Where(e => e.AbilityId == CombatEquipmentRules.StarfallCrownId).ToArray();
        Assert.Equal(2, starfallHits.Length);

        // 威力 = 200% * 100 + 100% * 50 = 250；灼烧层数 = floor(20% * 100 + 10% * 50) = 25 层
        var expectedDmg = CombatResistanceTestMath.Damage(250, 0);
        Assert.All(starfallHits, ev =>
        {
            Assert.Equal(10.0, ev.AtSeconds, 6);
            Assert.Equal(CombatDamageKind.Physical, ev.DamageKind);
            Assert.Equal(expectedDmg, ev.Damage, 6);
        });
        Assert.All(encounter.Enemies, foe => Assert.Equal(25, foe.BuffStacks(CombatTraitRules.RanhunBuffId)));

        // 继续推进到 25s：星陨单波只触发 1 次
        var after10 = CombatEventAdvanceSystem.AdvanceTo(encounter, 25.0);
        Assert.DoesNotContain(after10.Events, e => e.AbilityId == CombatEquipmentRules.StarfallCrownId);
    }

    [Fact]
    public void QingmingJianyi_GrantsTwoJianyiStacksAtBattleStartAndConsumesOnFirstDirectHit()
    {
        var playerStats = Stats(hp: 10_000, attack: 100, interval: 1.0) with
        {
            Critical = 20,
            EquipmentPassives = EquipmentPassives.QingmingJianyi
        };
        var enemyStats = Stats(hp: 50_000, attack: 0, interval: 100);
        var encounter = CombatEventAdvanceSystem.Start("qingming-start", 9, playerStats, enemyStats);

        // 开战第 0 秒即获得 2 层剑意（+60% 物攻 -> 160，+60% 暴击 -> 32，+60 暴伤点 -> 110）
        Assert.Equal(2, encounter.Player.BuffStacks(CombatTraitRules.JianyiBuffId));
        Assert.Equal(160.0, encounter.Player.EffectiveStats.AttackPower, 6);
        Assert.Equal(32.0, encounter.Player.EffectiveStats.Critical, 6);
        Assert.Equal(110.0, encounter.Player.EffectiveStats.CriticalDamagePoints, 6);

        // 1.0s 首次普攻造成直接伤害后，剑意散去
        var step = CombatEventAdvanceSystem.AdvanceTo(encounter, 1.0);
        Assert.Single(step.Events);
        Assert.True(step.Events[0].Damage > 100.0);
        Assert.Equal(0, encounter.Player.BuffStacks(CombatTraitRules.JianyiBuffId));
        Assert.Equal(100.0, encounter.Player.EffectiveStats.AttackPower, 6);
    }

    [Fact]
    public void XuanshuYanfa_StacksTianshuOnActiveSpellCastUpToTenAndAmplifiesSkillDamage()
    {
        var spellBolt = JsonDocument.Parse(
            """{"id":"ability.test-xuanshu-bolt","category":"spell","effectType":"damage","damageRatio":1.0,"castMilliseconds":1000,"cooldownMilliseconds":0,"targetType":"targetEnemy","element":"water"}""")
            .RootElement.Clone();
        var martialSlash = JsonDocument.Parse(
            """{"id":"ability.test-martial-slash","category":"martial","effectType":"damage","damageRatio":1.0,"castMilliseconds":1000,"cooldownMilliseconds":0,"targetType":"targetEnemy","element":"metal"}""")
            .RootElement.Clone();

        var casterStats = Stats(hp: 10_000, attack: 100, interval: 100) with
        {
            SpellAttack = 100,
            DamageKind = CombatDamageKind.Spell,
            EquipmentPassives = EquipmentPassives.XuanshuYanfa
        };
        var dummyStats = Stats(hp: 100_000, attack: 0, interval: 100);

        // 1. 主动武学与普攻不触发【玄枢衍法】叠层
        var martialEnc = CombatEventAdvanceSystem.Start(
            "xuanshu-martial", 15,
            new CombatantTemplate(casterStats, [new SkillSlot(martialSlash, 1, [])]),
            [new CombatantTemplate(dummyStats)]);
        CombatEventAdvanceSystem.AdvanceTo(martialEnc, 1.0);
        Assert.Equal(0, martialEnc.Player.BuffStacks(CombatEquipmentRules.TianshuBuffId));

        // 2. 主动术法神通：第 1 发按 0 层威力 100 结算，完成后叠 1 层天枢（+5% 技能增幅）
        var spellEnc = CombatEventAdvanceSystem.Start(
            "xuanshu-spell", 13,
            new CombatantTemplate(casterStats, [new SkillSlot(spellBolt, 1, [])]),
            [new CombatantTemplate(dummyStats)]);
        var cast1 = CombatEventAdvanceSystem.AdvanceTo(spellEnc, 1.0);
        var hit1 = Assert.Single(cast1.Events, e => e.AbilityId == "ability.test-xuanshu-bolt");
        Assert.Equal(CombatResistanceTestMath.Damage(100, 0), hit1.Damage, 6);
        Assert.Equal(1, spellEnc.Player.BuffStacks(CombatEquipmentRules.TianshuBuffId));
        Assert.Equal(5.0, spellEnc.Player.EffectiveStats.SkillBonusPoints, 6);
        Assert.Equal(5.0, CombatantState.ResolveDisplayStats(spellEnc.Player.Stats, spellEnc.Player.Buffs).SkillBonusPoints, 6);

        // 第 2 发吃 1 层天枢（威力 105），完成后叠至 2 层
        var cast2 = CombatEventAdvanceSystem.AdvanceTo(spellEnc, 2.0);
        var hit2 = Assert.Single(cast2.Events, e => e.AbilityId == "ability.test-xuanshu-bolt");
        Assert.Equal(CombatResistanceTestMath.Damage(105, 0), hit2.Damage, 6);
        Assert.Equal(2, spellEnc.Player.BuffStacks(CombatEquipmentRules.TianshuBuffId));

        // 推进至第 12 发：层数严格封顶 10 层（+50% 技能增幅 -> 威力 150）
        var castTail = CombatEventAdvanceSystem.AdvanceTo(spellEnc, 12.0);
        Assert.Equal(10, spellEnc.Player.BuffStacks(CombatEquipmentRules.TianshuBuffId));
        Assert.Equal(50.0, spellEnc.Player.EffectiveStats.SkillBonusPoints, 6);
        var lastHit = castTail.Events.Last(e => e.AbilityId == "ability.test-xuanshu-bolt");
        Assert.Equal(CombatResistanceTestMath.Damage(150, 0), lastHit.Damage, 6);
    }
}

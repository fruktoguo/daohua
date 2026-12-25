using System.Text.Json;
using DaoHua.Ecs;
using DaoHua.Ecs.Combat;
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

/// <summary>追忆副本核心装备品阶预算与专属机制被动回归测试。</summary>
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
        player.Progression.RealmLevel = 43;
        foreach (var eqId in new[]
        {
            CombatEquipmentRules.ChanghuPendantId,
            CombatEquipmentRules.GoldenApeCloakId,
            CombatEquipmentRules.StarfallCrownId,
            CombatEquipmentRules.WuyinSpiritSwordId,
            CombatEquipmentRules.CangwuTianshuStaffId,
            "equipment.jindan-39", "equipment.jindan-40", "equipment.jindan-41", "equipment.jindan-42",
            CombatEquipmentRules.XuanhaiGuixuPearlId,
            CombatEquipmentRules.BuyeXiandengRingId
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

    private static CombatantStats JindanStats(int enhancement = 0)
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var player = PlayerAggregate.Create(new PlayerId(Guid.NewGuid()), new AccountId(Guid.NewGuid()),
            "追忆双器", DateTimeOffset.UnixEpoch, catalog.Fingerprint);
        player.Progression.RealmLevel = 43;
        foreach (var item in new[] { "equipment.jindan-43", "equipment.jindan-44" })
        {
            Assert.True(catalog.RawEquipments.ContainsKey(item));
            player.Loadout.EquippedItemIds.Add(new ItemId(item));
            player.Loadout.Equipment.Add(new PlayerEquipmentSlot(item, enhancement));
        }
        var flags = PlayerAttributeResolver.Resolve(player, catalog).ToCombatant(0).EquipmentPassives;
        Assert.Equal(EquipmentPassives.Guichao | EquipmentPassives.Mingmie, flags);
        return Stats(interval: 1) with { EquipmentPassives = flags, MaxManapoints = 1000 };
    }

    [Theory]
    [InlineData(650, 500, 350, 0)]
    [InlineData(650, 500, 350, 20)]
    [InlineData(1000, 100, 100, 20)]
    public async Task Guichao_OnlyChargesActualSkillPaymentOnceAcrossRestore(double initial, double space, double expected, int enhancement)
    {
        var skill = JsonSerializer.SerializeToElement(new { id = "ability.test-guichao", category = "spell",
            targetType = "self", effectType = "heal", flatHealing = 10, castMilliseconds = 1000, cooldownMilliseconds = 30000,
            manaCost = 350, channel = new { ticks = 2, buffId = "buff.test-channel", name = "引导" } });
        var player = new CombatantTemplate(JindanStats(enhancement), [new SkillSlot(skill, Triggers: [])]);
        var enemy = new CombatantTemplate(Stats());
        var battle = CombatEncounterState.Create("guichao", 17, player, [enemy]);
        battle.Player.Manapoints = initial;
        battle.Player.FabaoItemId = "item.fabao-wanjianxia";
        battle.Player.FabaoThreshold = -1;
        battle.Player.FabaoEnabled = false; // 隔离万剑匣满灵自动出剑，检查补充上限。
        var before = battle.Player.MaxFabaoMana - space;
        battle.Player.FabaoMana = before;
        await InWorld(battle, host =>
        {
            CombatEventAdvanceSystem.StartPve(host);
            Assert.Equal(initial - 350, battle.Player.Manapoints);
            Assert.Equal(0, battle.Player.BuffStacks("buff.ganlu")); // 只有归潮、明灭，没有同心。
            Assert.Equal(before + expected, battle.Player.FabaoMana);
            FabaoCombat.OnManaSpent(battle.Player, 100); // 非技能耗灵只走通用耗灵反应。
            Assert.Equal(before + expected, battle.Player.FabaoMana);
            return Advance(host, 1.1);
        });
        Assert.Equal(initial - 350, battle.Player.Manapoints);
        var restored = CombatEncounterState.Restore("guichao", 17, player, CombatEncounterState.Snapshot(battle.Player),
            [enemy], [CombatEncounterState.Snapshot(battle.Enemies[0])], battle.ElapsedSeconds, battle.Outcome, battle.Sequence);
        var direct = await InWorld(battle, host => Advance(host, 2));
        var resumed = CombatEventAdvanceSystem.AdvanceTo(restored, 2);
        Assert.Equal(direct.Events, resumed.Events);
        Assert.Equal(initial - 350, restored.Player.Manapoints);
        Assert.Equal(before + expected, restored.Player.FabaoMana);
    }

    private static double ThreeBasicHits => 3 * CombatBuffState.NormalizeStacks(CombatResistanceTestMath.Damage(100, 0) * 0.30);

    [Theory]
    [InlineData("targetEnemy", 2, 0)]
    [InlineData("targetEnemy", 2, 20)]
    [InlineData("allEnemies", 1, 20)]
    public async Task Mingmie_OnlyHpLossAddsStacksAndEachCastDealsOneExtraStrike(string targetType, int hitCount, int enhancement)
    {
        var skill = JsonSerializer.SerializeToElement(new { id = "ability.test-mingmie", category = "martial",
            damageRatio = 1, targetType, hitCount, castMilliseconds = 1000, cooldownMilliseconds = 30000 });
        var player = new CombatantTemplate(JindanStats(enhancement), [new SkillSlot(skill, Triggers: [])]);
        var enemy = new CombatantTemplate(Stats());
        var battle = CombatEncounterState.Create("mingmie", 21, player, [enemy, enemy]);
        battle.Player.SkillCooldownUntil = [4];
        foreach (var foe in battle.Enemies) foe.Shield = 1000;
        await InWorld(battle, host =>
        {
            CombatEventAdvanceSystem.StartPve(host);
            Advance(host, 1);
            Assert.Equal(0, battle.Player.BuffStacks(CombatEquipmentRules.MingmieId));
            foreach (var foe in battle.Enemies) foe.Shield = 0;
            return Advance(host, 4);
        });
        Assert.Equal(ThreeBasicHits, battle.Player.BuffStacks(CombatEquipmentRules.MingmieId));
        var carry = PlayerCombatBuffState.FromCombatant(battle.Player, 4);
        Assert.False(carry.IsEmpty);
        Assert.True(AttackConversionRules.WithoutConversion(carry).IsEmpty);
        var restored = CombatEncounterState.Restore("mingmie", 21, player, CombatEncounterState.Snapshot(battle.Player),
            [enemy, enemy], battle.Enemies.Select(CombatEncounterState.Snapshot).ToArray(), 4, battle.Outcome, battle.Sequence);
        var hits = (await InWorld(restored, host => Advance(host, 5))).Events;
        Assert.Equal(3, hits.Count);
        Assert.Equal(CombatEquipmentRules.BuyeXiandengRingId, hits[2].AbilityId);
        Assert.Equal(hits[0].TargetId, hits[2].TargetId);
        Assert.Equal(CombatResistanceTestMath.Damage(ThreeBasicHits, 0), hits[2].Damage, 6);
        Assert.Equal(CombatResistanceTestMath.Damage(100, 0), hits[0].Damage, 6);
        Assert.Equal(CombatResistanceTestMath.Damage(100, 0), hits[1].Damage, 6);
        Assert.Equal(0, restored.Player.BuffStacks(CombatEquipmentRules.MingmieId));
        var hpBefore = battle.Enemies.Select(foe => foe.Hitpoints).ToArray();
        foreach (var foe in battle.Enemies)
        {
            if (hitCount > 1) foe.RefreshStats(foe.Stats with { Evasion = 1_000_000_000 });
            else foe.Shield = 1000;
        }
        var blocked = await InWorld(battle, host => Advance(host, 5));
        Assert.Equal(3, blocked.Events.Count);
        Assert.All(blocked.Events.Take(2), hit => Assert.Equal(hitCount == 1, hit.Hit));
        Assert.True(blocked.Events[2].Hit);
        Assert.Equal(hitCount == 1 ? 0 : hits[2].Damage, hpBefore.Sum() - battle.Enemies.Sum(foe => foe.Hitpoints), 6);
        Assert.Equal(0, battle.Player.BuffStacks(CombatEquipmentRules.MingmieId));
    }

    [Fact]
    public void Guichao_TunriUsesItsOwnPaymentInSymmetricWaveAndDoesNotChargeJindan()
    {
        var skill = GameDataCatalog.LoadEmbedded().Abilities["ability.tunri"];
        var caster = new CombatantTemplate(JindanStats(), [new SkillSlot(skill, Triggers: [])]);
        var battle = CombatEncounterState.CreateSymmetric("guichao-tunri", 33, [caster], [caster]);
        foreach (var unit in new[] { battle.SideA[0], battle.SideB[0] })
        {
            unit.Manapoints = 400;
            unit.MaxJindanMana = 1000;
            unit.FabaoItemId = "item.fabao-wanjianxia";
            unit.FabaoThreshold = -1;
        }
        CombatActSystem.DecideInitialActions(battle);
        Assert.Equal(120, battle.SideA[0].TunriMana);
        Assert.Equal(120, battle.SideA[0].FabaoMana);
        Assert.Equal(120, battle.SideB[0].FabaoMana);
        Assert.Equal(280, battle.SideA[0].Manapoints);
        Assert.Equal(0, battle.SideA[0].JindanMana);
    }

    [Fact]
    public void Mingmie_KillingBasicHitCarriesAcrossPveWavesOnly()
    {
        var player = new CombatantTemplate(JindanStats());
        var battle = CombatEncounterState.Create("mingmie-wave", 17, player, [new(Stats(hp: 50))]);
        CombatActSystem.DecideInitialActions(battle);
        CombatEventAdvanceSystem.AdvanceTo(battle, 1);
        Assert.Equal(CombatOutcome.PlayerWon, battle.Outcome);
        var carry = PlayerCombatBuffState.FromCombatant(battle.Player, 1);
        var next = CombatEncounterState.Create("next", 18, player, [new(Stats())]);
        AttackConversionRules.ConversionCarry(carry)!.ApplyTo(next.Player, 0);
        Assert.Equal(15, next.Player.BuffStacks(CombatEquipmentRules.MingmieId));
        Assert.True(AttackConversionRules.WithoutConversion(carry).IsEmpty);
    }

    [Fact]
    public void Mingmie_InterruptionPreservesStacksButDeathAndUnequipClearThem()
    {
        var stats = JindanStats();
        var skill = GameDataCatalog.LoadEmbedded().Abilities["ability.tunri"];
        var caster = new CombatantTemplate(stats, [new SkillSlot(skill, Triggers: [])]);
        var battle = CombatEncounterState.Create("mingmie-stun", 40, caster, [new(Stats())]);
        var unit = battle.Player;
        unit.Manapoints = 400;
        unit.SkillCooldownUntil = [3];
        CombatActSystem.DecideInitialActions(battle);
        CombatEventAdvanceSystem.AdvanceTo(battle, 3);
        Assert.Equal(ThreeBasicHits, unit.BuffStacks(CombatEquipmentRules.MingmieId));
        FabaoCombat.Stun(battle, unit, 1);
        Assert.Equal(ThreeBasicHits, unit.BuffStacks(CombatEquipmentRules.MingmieId));
        Assert.Equal(280, unit.Manapoints);
        unit.RefreshStats(stats with { EquipmentPassives = EquipmentPassives.None });
        unit.RefreshStats(stats);
        Assert.Equal(0, unit.BuffStacks(CombatEquipmentRules.MingmieId));
        CombatEquipmentReactions.LightMingmie(unit, 6);
        Assert.Equal(1, unit.BuffStacks(CombatEquipmentRules.MingmieId));
        CombatDamageSettlement.Apply(battle, battle.Enemies[0], unit, unit.Hitpoints);
        Assert.Equal(0, unit.BuffStacks(CombatEquipmentRules.MingmieId));
    }

    [Fact]
    public async Task Elei_TriggersWoodSpellStrikeOnCriticalHit_RespectsFixedCooldownAndEcsParity()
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
        // 推进至 6.5 秒：1s 暴击触发第 1 次恶雷；2s~5s 冷却未就绪不触发；6s 暴击触发第 2 次恶雷。
        var inlineRes = CombatEventAdvanceSystem.AdvanceTo(inline, 6.5);
        var ecsRes = await InWorld(ecs, host => Advance(host, 6.5));

        Assert.Equal(inlineRes.Events, ecsRes.Events);
        var eleiEvents = inlineRes.Events.Where(e => e.AbilityId == CombatEquipmentRules.ChanghuPendantId).ToArray();
        Assert.Equal(2, eleiEvents.Length);
        Assert.Equal(1.0, eleiEvents[0].AtSeconds, 6);
        Assert.Equal(6.0, eleiEvents[1].AtSeconds, 6);
        // 原始威力 = 100*1.0 + 80*0.5 = 140，目标 0 法抗 => 抗性减伤
        var expectedDamage = CombatResistanceTestMath.Damage(140, 0);
        Assert.Equal(expectedDamage, eleiEvents[0].Damage, 6);
        Assert.Equal(CombatDamageKind.Spell, eleiEvents[0].DamageKind);

        // 快照往返保留恶雷冷却时刻（6.0s 触发后，10.5s 内仍处于 5s CD 内，不得提前触发）
        var snapshot = CombatEncounterState.Snapshot(ecs.Player);
        Assert.Equal(6.0, snapshot.LastEleiTriggerAtSeconds);
        var restored = CombatEncounterState.Restore(
            ecs.EncounterId,
            ecs.Seed,
            new CombatantTemplate(ecs.Player.Stats),
            snapshot,
            [new CombatantTemplate(ecs.Enemies[0].Stats)],
            [CombatEncounterState.Snapshot(ecs.Enemies[0])],
            ecs.ElapsedSeconds,
            ecs.Outcome,
            ecs.Sequence);
        await InWorld(restored, host =>
        {
            var afterRestore = Advance(host, 10.5);
            Assert.DoesNotContain(afterRestore.Events, e => e.AbilityId == CombatEquipmentRules.ChanghuPendantId);
            var afterCd = Advance(host, 11.5);
            Assert.Single(afterCd.Events, e => e.AbilityId == CombatEquipmentRules.ChanghuPendantId);
            return afterCd;
        });

        // 未暴击时绝不触发恶雷
        var noCrit = CombatEventAdvanceSystem.Start(
            "elei-no-crit", 42,
            Stats(hp: 5_000, attack: 100, interval: 1.0) with { Critical = 0, EquipmentPassives = EquipmentPassives.Elei },
            Stats(hp: 50_000, attack: 0, interval: 100));
        var noCritRes = CombatEventAdvanceSystem.AdvanceTo(noCrit, 3.0);
        Assert.DoesNotContain(noCritRes.Events, e => e.AbilityId == CombatEquipmentRules.ChanghuPendantId);
    }

    [Fact]
    public async Task Jianjue_StacksUpToThirtyAndTriggersCantianJueyiOnBasicAttackAndSkillCompletion()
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

        await InWorld(encounter, host =>
        {
            // 1.0s 时：敌方已攻击 10 次，玩家完成首次技能吟唱时还未满 30 层，不触发参天决意
            var phase1 = Advance(host, 1.0);
            Assert.Equal(10, encounter.Player.BuffStacks(CombatEquipmentRules.JianjueBuffId));
            Assert.Equal(110.0, encounter.Player.EffectiveStats.Defense, 6);
            Assert.Equal(220.0, encounter.Player.EffectiveStats.MagicResistance, 6);
            Assert.Equal(0, encounter.Player.BuffStacks(CombatEquipmentRules.CantianJueyiBuffId));
            Assert.DoesNotContain(phase1.Events, e => e.AbilityId == CombatEquipmentRules.CantianJueyiBuffId);

            // 5.5s 时：3.0s 敌方第 30 次命中叠满坚决 30 层（双抗 ×1.30 -> 130 / 260），获得参天决意；
            // 且玩家在 5.0s 普攻完成时对全部 2 名敌方触发土属性物理震击（威力 = 130*0.2 + 260*0.2 = 78）。
            var phase2 = Advance(host, 5.5);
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
            var phase3 = Advance(host, 7.2);
            var skillMomentEvents = phase3.Events
                .Where(e => e.AbilityId == CombatEquipmentRules.CantianJueyiBuffId && Math.Abs(e.AtSeconds - 7.0) < 1e-6)
                .ToArray();
            Assert.Equal(2, skillMomentEvents.Length);
            return phase3;
        });
    }

    [Fact]
    public async Task Xingyun_StrikesAllAliveEnemiesExactlyAtTenSecondsAndAppliesBurnStacks()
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

        await InWorld(encounter, host =>
        {
            var before10 = Advance(host, 9.9);
            Assert.Empty(before10.Events);
            Assert.False(encounter.Player.StarfallTriggered);

            var at10 = Advance(host, 10.0);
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
            return at10;
        });

        // 按 v52 单位快照重挂，不能重放零秒入场，也不能重触发本波星陨。
        var playerSnapshot = CombatEncounterState.Snapshot(encounter.Player);
        Assert.True(playerSnapshot.StarfallTriggered);
        var restored = CombatEncounterState.Restore(encounter.EncounterId, encounter.Seed,
            new CombatantTemplate(playerStats), playerSnapshot,
            encounter.Enemies.Select(foe => new CombatantTemplate(foe.Stats)).ToArray(),
            encounter.Enemies.Select(CombatEncounterState.Snapshot).ToArray(),
            encounter.ElapsedSeconds, encounter.Outcome, encounter.Sequence);
        Assert.True(restored.Player.StarfallTriggered);
        var after10 = await InWorld(restored, host => Advance(host, 25));
        Assert.DoesNotContain(after10.Events, e => e.AbilityId == CombatEquipmentRules.StarfallCrownId);
    }

    [Fact]
    public async Task QingmingJianyi_GrantsTwoJianyiStacksAtBattleStartAndConsumesOnFirstDirectHit()
    {
        var playerStats = Stats(hp: 10_000, attack: 100, interval: 1.0) with
        {
            Critical = 20,
            EquipmentPassives = EquipmentPassives.QingmingJianyi
        };
        var enemyStats = Stats(hp: 50_000, attack: 0, interval: 100);
        var encounter = CombatEncounterState.Create("qingming-start", 9,
            new CombatantTemplate(playerStats), [new CombatantTemplate(enemyStats)]);
        var step = await InWorld(encounter, host =>
        {
            Assert.Equal(0, encounter.Player.BuffStacks(CombatTraitRules.JianyiBuffId));
            CombatEventAdvanceSystem.StartPve(host);
            // 开战第 0 秒即获得 2 层剑意（+60% 物攻／暴击和 +60 暴伤点）。
            Assert.Equal(2, encounter.Player.BuffStacks(CombatTraitRules.JianyiBuffId));
            Assert.Equal(160.0, encounter.Player.EffectiveStats.AttackPower, 6);
            Assert.Equal(32.0, encounter.Player.EffectiveStats.Critical, 6);
            Assert.Equal(110.0, encounter.Player.EffectiveStats.CriticalDamagePoints, 6);
            // 1.0s 首次普攻造成直接伤害后，剑意散去。
            return Advance(host, 1.0);
        });
        Assert.Single(step.Events);
        Assert.True(step.Events[0].Damage > 100.0);
        Assert.Equal(0, encounter.Player.BuffStacks(CombatTraitRules.JianyiBuffId));
        Assert.Equal(100.0, encounter.Player.EffectiveStats.AttackPower, 6);
    }

    [Fact]
    public async Task XuanshuYanfa_StacksTianshuOnActiveSpellCastUpToTenAndAmplifiesSkillDamage()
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
        var martialEnc = CombatEncounterState.Create(
            "xuanshu-martial", 15,
            new CombatantTemplate(casterStats, [new SkillSlot(martialSlash, 1, [])]),
            [new CombatantTemplate(dummyStats)]);
        await InWorld(martialEnc, host =>
        {
            CombatEventAdvanceSystem.StartPve(host);
            return Advance(host, 1.0);
        });
        Assert.Equal(0, martialEnc.Player.BuffStacks(CombatEquipmentRules.TianshuBuffId));

        // 2. 主动术法神通：第 1 发按 0 层威力 100 结算，完成后叠 1 层天枢（+5% 技能增幅）
        var spellEnc = CombatEncounterState.Create(
            "xuanshu-spell", 13,
            new CombatantTemplate(casterStats, [new SkillSlot(spellBolt, 1, [])]),
            [new CombatantTemplate(dummyStats)]);
        await InWorld(spellEnc, host =>
        {
            CombatEventAdvanceSystem.StartPve(host);
            var cast1 = Advance(host, 1.0);
            var hit1 = Assert.Single(cast1.Events, e => e.AbilityId == "ability.test-xuanshu-bolt");
            Assert.Equal(CombatResistanceTestMath.Damage(100, 0), hit1.Damage, 6);
            Assert.Equal(1, spellEnc.Player.BuffStacks(CombatEquipmentRules.TianshuBuffId));
            Assert.Equal(5.0, spellEnc.Player.EffectiveStats.SkillBonusPoints, 6);
            Assert.Equal(5.0, CombatantState.ResolveDisplayStats(spellEnc.Player.Stats, spellEnc.Player.Buffs).SkillBonusPoints, 6);

            // 第 2 发吃 1 层天枢（威力 105），完成后叠至 2 层
            var cast2 = Advance(host, 2.0);
            var hit2 = Assert.Single(cast2.Events, e => e.AbilityId == "ability.test-xuanshu-bolt");
            Assert.Equal(CombatResistanceTestMath.Damage(105, 0), hit2.Damage, 6);
            Assert.Equal(2, spellEnc.Player.BuffStacks(CombatEquipmentRules.TianshuBuffId));

            // 推进至第 12 发：层数严格封顶 10 层（+50% 技能增幅 -> 威力 150）
            var castTail = Advance(host, 12.0);
            Assert.Equal(10, spellEnc.Player.BuffStacks(CombatEquipmentRules.TianshuBuffId));
            Assert.Equal(50.0, spellEnc.Player.EffectiveStats.SkillBonusPoints, 6);
            var lastHit = castTail.Events.Last(e => e.AbilityId == "ability.test-xuanshu-bolt");
            Assert.Equal(CombatResistanceTestMath.Damage(150, 0), lastHit.Damage, 6);
            return true;
        });
    }

    private static CombatAdvanceResult Advance(CombatEncounterComponent host, double at)
        => CombatEventAdvanceSystem.AdvanceTo(host.State, at, EcsCombatPhaseDispatcher.Instance, host);

    private static async Task<T> InWorld<T>(CombatEncounterState state, Func<CombatEncounterComponent, T> work)
    {
        using var fibers = new YuoFiberManager();
        var fiber = fibers.CreateFiber("remembrance-passives", setWorldAsDefault: false);
        var call = fiber.CallAsync((owner, _) =>
        {
            var host = new YuoEntity(owner.World).AddComponent<CombatEncounterComponent>();
            host.State = state;
            foreach (var unit in state.PlayerAllies.Concat(state.Enemies))
            {
                var entity = new YuoEntity(owner.World);
                entity.AddComponent<CombatantComponent>().State = unit;
                CombatTriggerSurface.Attach(entity, unit);
            }
            state.TriggerSink = new EcsCombatTriggerSink(host);
            return ValueTask.FromResult(work(host));
        });
        await fiber.DrainMailboxAsync();
        return await call;
    }
}

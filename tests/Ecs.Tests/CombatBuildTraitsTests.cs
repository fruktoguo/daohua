using System.Text.Json;
using DaoHua.Ecs;
using DaoHua.Ecs.Systems;
using Domain.Combat;
using Domain.Common;
using Domain.GameData;
using Domain.Persistence;
using Domain.Player;
using Protocol;
using Server.Clean;
using Xunit;

namespace Ecs.Tests;

public sealed class CombatBuildTraitsTests
{
    private static readonly GameDataCatalog Catalog = GameDataCatalog.LoadEmbedded();
    private static readonly CombatantStats Panel = CombatantStats.Create(1_000_000, 1001, 0, 100, accuracy: 10_000)
        with { SpellAttack = 2003, MaxManapoints = 100_000 };
    private static readonly CombatantTemplate Foe = new(Panel);

    [Theory]
    [InlineData("lowestHitpointsAlly", 1)]
    [InlineData("allAllies", 2)]
    public void VitalBloomRetainsDirectHealingStacksNominalAndBurstsEverySecondAsSpellOtherDamage(string targetType, int recipients)
    {
        const string id = "ability.test-heal", trait = CombatTraitRules.ShengjiZhanfangTraitId;
        var heal = Ability($$"""
            {"id":"{{id}}","effectType":"heal","category":"spell","element":"water","targetType":"{{targetType}}",
             "healingRatio":0.5,"flatHealing":25,"castMilliseconds":500,"cooldownMilliseconds":8000,"maxTargets":1}
            """);
        var abilities = new Dictionary<string, JsonElement> { [id] = heal };
        PlayerAbilitySlot[] slots = [new(id, 6)];
        Assert.Equal("lowest-hp-percentage", SkillSlot.FromAbilitySlots(slots, abilities)[0].Triggers[0].GetProperty("condition").GetString());
        var skills = SkillSlot.FromAbilitySlots(slots, abilities, traitIds: [trait]);
        Assert.Equal("current-hp", skills[0].Triggers[0].GetProperty("condition").GetString());
        Assert.Empty(SkillSlot.FromAbilitySlots(slots, abilities, new Dictionary<string, JsonElement[]> { [id] = [] }, [trait])[0].Triggers);

        // 技能增幅 +50%、治疗增幅 +100%、暴击拉满验证爆发不暴击且不再二次吃技能增幅，但吃术法增伤 +50%。
        var caster = new CombatantTemplate(Panel with
        {
            SpellAttack = 100,
            SkillBonusPoints = 50,
            Critical = 1_000_000,
            CriticalDamagePoints = 200,
            SpellDamageBonusPoints = 50,
            Effects = new(HealingBonusPoints: 100),
            Traits = [trait],
            TraitLevels = new Dictionary<string, int> { [trait] = 11 }
        }, skills);
        var battle = CombatEncounterState.CreateSymmetric("shengji", 1, [Foe, Foe], [caster, Foe, Foe]);
        var unit = battle.SideB[0];
        unit.Hitpoints = 999_900; // 缺血 100，验证仍正常治疗并按额定治疗（含溢出）叠层
        battle.SideB[1].Hitpoints = battle.SideB[1].Stats.MaxHitpoints; // 满血友方在群疗中仍计入额定治疗
        battle.SideB[2].Hitpoints = 0; // 倒地友方不计入群疗人数
        CombatActSystem.DecideInitialActions(battle);

        // 额定 220，PVP 仅回 55，仍按 220 × recipients × 1.5(Lv11) 叠层。
        var healStep = DeterministicCombatEngine.AdvanceTo(battle, 0.5 + 1e-9);
        var healEvents = healStep.Events.Where(e => e.AbilityId == id).ToArray();
        Assert.Equal(recipients, healEvents.Length);
        Assert.Equal(55, healEvents.Sum(e => e.Healing), 8);
        Assert.Equal(999_955, unit.Hitpoints, 8);
        var expectedStacks = Math.Floor(220.0 * recipients * 1.5 + 1e-9);
        Assert.Equal(expectedStacks, unit.BuffStacks(CombatTraitRules.ShengjiZhanfangBuffId), 8);
        Assert.Equal(0, battle.SideB[2].Hitpoints);

        // t=1.0s 触发整秒爆发：清空全部层数，对全体存活敌方造成等额术法威力伤害（吃 +50% 术法增伤，不吃技能增幅和暴击）。
        var burstStep = DeterministicCombatEngine.AdvanceTo(battle, 1.0 + 1e-9);
        Assert.Equal(0, unit.BuffStacks(CombatTraitRules.ShengjiZhanfangBuffId), 8);
        var bursts = burstStep.Events.Where(e => e.AbilityId == trait).ToArray();
        Assert.Equal(battle.SideA.Select(foe => foe.Id).Order(), bursts.Select(e => e.TargetId).Order());
        Assert.All(bursts, e =>
        {
            Assert.Equal(CombatDamageKind.Spell, e.DamageKind);
            Assert.False(e.Critical);
            Assert.Equal(Mitigated(expectedStacks) * 1.5 * 0.25, e.Damage, 8);
        });
    }

    [Fact]
    public void VitalBloomConvertsToFireWithHuoshenTriggersRanhunAndSymmetricBurstDraws()
    {
        var casterStats = Panel with
        {
            SpellDamageBonusPoints = 0,
            FireDamageBonusPoints = 30,
            Traits = [CombatTraitRules.ShengjiZhanfangTraitId, CombatTraitRules.HuoshenTraitId, CombatTraitRules.RanhunTraitId]
        };
        var foeStats = Panel with { MaxHitpoints = 10_000, AttackPower = 0, AttackIntervalSeconds = 10 };
        var battle = DeterministicCombatEngine.Start("shengji-fire", 1, new CombatantTemplate(casterStats), [new CombatantTemplate(foeStats)]);
        battle.Player.SetBuff(new CombatBuffState(CombatTraitRules.ShengjiZhanfangBuffId, CombatTraitRules.BattleLifetimeSeconds, 1000, "生机绽放", ResetOnWave: false));

        var step = DeterministicCombatEngine.AdvanceTo(battle, 1.0 + 1e-9);
        var burst = Assert.Single(step.Events, e => e.AbilityId == CombatTraitRules.ShengjiZhanfangTraitId);
        // 携带火神转为火属性，吃 +30% 火增伤（不含玩家面板自动汇入的 10%，这里直构 CombatantStats 固定 30），并触发燃魂 2% 向下取整。
        var expectedDmg = Mitigated(1000) * 1.3;
        Assert.Equal(expectedDmg, burst.Damage, 8);
        Assert.Equal(Math.Floor(expectedDmg * 0.02), battle.Enemies[0].BuffStacks(CombatTraitRules.RanhunBuffId), 8);

        // 对称斗法双方同刻爆发生机绽放：互杀判平，无先手偏向。
        var glassStats = Panel with
        {
            MaxHitpoints = 125, AttackPower = 0, AttackIntervalSeconds = 10,
            Traits = [CombatTraitRules.ShengjiZhanfangTraitId]
        };
        var sym = CombatEncounterState.CreateSymmetric("shengji-sym", 1, [new CombatantTemplate(glassStats)], [new CombatantTemplate(glassStats)]);
        sym.SideA[0].SetBuff(new CombatBuffState(CombatTraitRules.ShengjiZhanfangBuffId, CombatTraitRules.BattleLifetimeSeconds, 2000, "生机绽放", ResetOnWave: false));
        sym.SideB[0].SetBuff(new CombatBuffState(CombatTraitRules.ShengjiZhanfangBuffId, CombatTraitRules.BattleLifetimeSeconds, 2000, "生机绽放", ResetOnWave: false));
        var symRes = DeterministicCombatEngine.AdvanceTo(sym, 1.0 + 1e-9);
        Assert.Equal(CombatOutcome.Draw, symRes.Outcome);
        Assert.False(sym.SideA[0].IsAlive);
        Assert.False(sym.SideB[0].IsAlive);
    }

    [Fact]
    public void VitalBloomStacksFromXueqihuadunWithoutHealingBonusCarriesAcrossWavesAndClearsOnDeath()
    {
        var heroStats = Panel with
        {
            MaxHitpoints = 1000,
            AttackPower = 500,
            AttackIntervalSeconds = 0.5,
            Effects = new(HealingBonusPoints: 100), // +100 治疗增幅：血气化盾波末治疗不得吃任何治疗增幅
            Traits = [CombatTraitRules.XueqihuadunTraitId, CombatTraitRules.ShengjiZhanfangTraitId],
            TraitLevels = new Dictionary<string, int>
            {
                [CombatTraitRules.XueqihuadunTraitId] = 1,
                [CombatTraitRules.ShengjiZhanfangTraitId] = 3 // 110% 获层倍率
            }
        };
        var weakFoe = Panel with { MaxHitpoints = 100, AttackPower = 0, AttackIntervalSeconds = 10 };
        var wave1 = DeterministicCombatEngine.Start("xueqi-bloom-w1", 1, new CombatantTemplate(heroStats), [new CombatantTemplate(weakFoe)]);
        // 开战第 0 秒将 800 血转为 800 护盾，手扣 300 护盾模拟承伤，剩 500 护盾。
        Assert.Equal(200, wave1.Player.Hitpoints, 8);
        Assert.Equal(800, wave1.Player.Shield, 8);
        wave1.Player.Shield = 500;

        var w1Res = DeterministicCombatEngine.AdvanceTo(wave1, 2.0);
        Assert.Equal(CombatOutcome.PlayerWon, w1Res.Outcome);
        // 波末剩余 500 护盾 1:1 转为治疗（不吃 +100 治疗增幅，因此血量从 200 -> 700 而非 1000），并按额定 500 × 1.1 = 550 叠入生机绽放。
        Assert.Equal(700, wave1.Player.Hitpoints, 8);
        Assert.Equal(0, wave1.Player.Shield, 8);
        Assert.Equal(550, wave1.Player.BuffStacks(CombatTraitRules.ShengjiZhanfangBuffId), 8);

        // 跨波携带至第二波：第 1 秒自动消耗全部 550 层打全体敌方。
        var carried = PlayerCombatBuffState.FromCombatant(wave1.Player, wave1.ElapsedSeconds);
        Assert.Contains(carried.Buffs, b => b.BuffId == CombatTraitRules.ShengjiZhanfangBuffId && b.Stacks == 550);

        var wave2Foe = Panel with { MaxHitpoints = 5000, AttackPower = 0, AttackIntervalSeconds = 10 };
        var wave2 = DeterministicCombatEngine.Start("xueqi-bloom-w2", 2,
            new CombatantTemplate(heroStats with { AttackPower = 0, AttackIntervalSeconds = 10 }),
            [new CombatantTemplate(wave2Foe), new CombatantTemplate(wave2Foe)]);
        carried.ApplyTo(wave2.Player, 0);
        Assert.Equal(550, wave2.Player.BuffStacks(CombatTraitRules.ShengjiZhanfangBuffId), 8);
        var w2Res = DeterministicCombatEngine.AdvanceTo(wave2, 1.0 + 1e-9);
        Assert.Equal(0, wave2.Player.BuffStacks(CombatTraitRules.ShengjiZhanfangBuffId), 8);
        var w2Bursts = w2Res.Events.Where(e => e.AbilityId == CombatTraitRules.ShengjiZhanfangTraitId).ToArray();
        Assert.Equal(2, w2Bursts.Length);
        Assert.All(w2Bursts, e => Assert.Equal(Mitigated(550), e.Damage, 8));

        // 阵亡立即清空生机绽放层数；甘露持续回血、自然回复与吸血不叠层。
        var nonDirectStats = Panel with
        {
            MaxHitpoints = 1000, HpRegen = 200, AttackPower = 100, AttackIntervalSeconds = 0.4,
            Effects = new(HpDrainPoints: 50),
            Traits = [CombatTraitRules.ShengjiZhanfangTraitId]
        };
        var nonDirectBattle = DeterministicCombatEngine.Start("non-direct", 3,
            new CombatantTemplate(nonDirectStats), [new CombatantTemplate(wave2Foe)]);
        nonDirectBattle.Player.Hitpoints = 500;
        nonDirectBattle.Player.SetBuff(new CombatBuffState("buff.ganlu", 10, 50, "甘露",
            Effects: [new(BuffEffectChannel.HpRegenPerSecond, 1)]));
        DeterministicCombatEngine.AdvanceTo(nonDirectBattle, 5.1);
        Assert.Equal(0, nonDirectBattle.Player.BuffStacks(CombatTraitRules.ShengjiZhanfangBuffId), 8);

        nonDirectBattle.Player.SetBuff(new CombatBuffState(CombatTraitRules.ShengjiZhanfangBuffId,
            CombatTraitRules.BattleLifetimeSeconds, 300, "生机绽放", ResetOnWave: false));
        CombatDamageSettlement.Apply(nonDirectBattle, nonDirectBattle.Enemies[0], nonDirectBattle.Player, 10_000);
        Assert.False(nonDirectBattle.Player.IsAlive);
        Assert.Equal(0, nonDirectBattle.Player.BuffStacks(CombatTraitRules.ShengjiZhanfangBuffId), 8);
    }

    [Fact]
    public void VitalBloomStacksFromCombatInstantHealPillInDuel()
    {
        var pillItem = Catalog.Items.Values.First(i => i.Category == "consumable" && i.Consumable is { HitpointRestoreRegenRatio: > 0 });
        var stats = Panel with
        {
            MaxHitpoints = 1000, HpRegen = 50, AttackPower = 0, AttackIntervalSeconds = 10,
            Effects = new(HealingBonusPoints: 100), // 丹药瞬回吃治疗增幅：50 * ratio * 2
            Traits = [CombatTraitRules.ShengjiZhanfangTraitId]
        };
        var dummy = Panel with { MaxHitpoints = 50_000, AttackPower = 0, AttackIntervalSeconds = 10 };
        var pillSlot = new DuelConsumableSlotSnapshot(0, AutoUseSlotState.SlotGroupGeneral, pillItem.Id.Value, 0, 0);
        var triggers = new Dictionary<string, JsonElement[]> { [pillItem.Id.Value] = [] }; // 满血也可服用，验证含溢出叠层
        var balances = new Dictionary<string, double> { [pillItem.Id.Value] = 1 };
        var a = new DuelCombatant(PlayerId.New(), "丹修", 1, stats, [], [], [],
            ConsumableSlots: [pillSlot], ConsumableTriggers: triggers, ItemBalances: balances);
        var b = new DuelCombatant(PlayerId.New(), "木桩", 1, dummy, [], [], []);
        var shortSettings = Catalog.Duel with { MaxDuelSeconds = 2 };
        var script = DuelScriptEngine.Resolve(a, b, 7, shortSettings, Catalog);

        var expectedNominal = 50.0 * pillItem.Consumable!.HitpointRestoreRegenRatio * 2.0;
        var expectedStacks = Math.Floor(expectedNominal + 1e-9);
        var burst = Assert.Single(script.Events, e => e.AbilityId == CombatTraitRules.ShengjiZhanfangTraitId);
        Assert.Equal(1.0, burst.AtSeconds, 8);
        Assert.Equal(Mitigated(expectedStacks) * 0.25, burst.Damage, 8);
    }

    [Theory]
    [InlineData(CombatTraitRules.WoBuDaoLeTraitId, 100 / 850d, 0.5, 1)]
    [InlineData(CombatTraitRules.BieTingzhiYindaoTraitId, 4, 1 / 6d, 4)]
    public void TempoChangesOnlyEligibleSkillsAndChantBonusUsesWholeBaseChannel(
        string tempo, double speedFactor, double cooldownFactor, double fillerFactor)
    {
        const string id = "ability.test-channel", king = CombatTraitRules.DaoguanZhiwangTraitId;
        var channel = Ability("""
            {"id":"ability.test-channel","category":"spell","targetType":"targetEnemy","damageRatio":1,
             "castMilliseconds":500,"cooldownMilliseconds":48000,"channel":{"ticks":10,"buffId":"buff.test-channel"}}
            """);
        var player = Panel with
        {
            Traits = [tempo, king],
            TraitLevels = new Dictionary<string, int> { [tempo] = 11, [king] = 11 },
            CooldownReductionPoints = 200, AttackIntervalSeconds = 3, SpellAttack = 100, FixedDamageBonus = 7
        };
        var battle = DeterministicCombatEngine.Start("guide", 1, new CombatantTemplate(player, [new(channel)]), [Foe]);
        var tick = 0.5 * speedFactor;
        Assert.Equal(tick, battle.Player.NextAttackAtSeconds, 10);
        Assert.Equal(tick * 10 + 48 * cooldownFactor, battle.Player.SkillCooldownUntil![0], 10);
        var events = DeterministicCombatEngine.AdvanceTo(battle, tick * 10 + 1e-9).Events.Where(e => e.AbilityId == id).ToArray();
        Assert.Equal(10, events.Length);
        for (var i = 0; i < events.Length; i++)
        {
            Assert.Equal(tick * (i + 1), events[i].AtSeconds, 9);
            Assert.Equal(Mitigated(100) * 1.75 + 7, events[i].Damage, 8);
        }
        Assert.Equal(3 * fillerFactor, battle.Player.NextAttackAtSeconds - events[^1].AtSeconds, 9);
        var filler = Ability("""
            {"id":"ability.test-filler","category":"spell","targetType":"targetEnemy","damageRatio":1,"castMilliseconds":500}
            """);
        var filling = DeterministicCombatEngine.Start("filler", 1, new CombatantTemplate(player, [new(filler)]), [Foe]);
        Assert.Equal(0.5 * fillerFactor, filling.Player.NextAttackAtSeconds, 10);
    }

    [Fact]
    public void TempoPairIsRejectedByBothLoadoutEntryPoints()
    {
        string[] pair = [CombatTraitRules.WoBuDaoLeTraitId, CombatTraitRules.BieTingzhiYindaoTraitId];
        var player = DungeonPlayer(DateTimeOffset.FromUnixTimeSeconds(1_700_000_000));
        foreach (var id in pair) player.Progression.AwakenTrait(id);
        Assert.Contains("互斥", Assert.ThrowsAny<DomainException>(() => player.Progression.SetTraits(pair)).Message);
        var preset = new PlayerLoadoutPresetConfig([], [], pair, []);
        Assert.Contains("互斥", Assert.ThrowsAny<DomainException>(() =>
            PlayerLoadoutPresets.ValidateForSave(player, preset, Catalog, _ => 0)).Message);
    }

    [Fact]
    public async Task ConversionCarryFreezesDuringSearchAndOnlyReturnsToTheOwningAction()
    {
        const string gain = "buff.shuangji-yang";
        const string dungeonId = "dungeon.qingyun-secret-gorge";
        var from = DateTimeOffset.FromUnixTimeSeconds(1_700_000_000);
        var entry = from.AddSeconds(DungeonDefinition.InitialSearchSeconds);
        var player = DungeonPlayer(from);
        var ownerAction = player.Enqueue(new(new(dungeonId), 1), from, Catalog.Actions).Id;
        PlayerAggregateState state;
        using (var runtime = new EcsGameRuntime(Catalog, from))
        {
            var owner = runtime.CreatePlayer(player);
            await runtime.RunPlayerOnceAsync(owner, entry);
            state = runtime.ExportSnapshot(owner).State;
        }
        var action = Assert.Single(state.Actions);
        var active = action.Expedition!;
        var foe = active.Enemies![0];
        var prepared = action with
        {
            Expedition = active with
            {
                Seed = 1,
                PlayerState = active.PlayerState! with
                {
                    NextAttackAtSeconds = 0.1,
                    Buffs = [new(gain, 2, 51)]
                },
                Enemies = [foe with { State = foe.State with { Hitpoints = 0.01, PendingSkillIndex = -1, NextAttackAtSeconds = 100 } }]
            }
        };
        using (var runtime = new EcsGameRuntime(Catalog, entry))
        {
            var owner = runtime.CreatePlayer(state with { Actions = [prepared] });
            await runtime.RunPlayerOnceAsync(owner, entry.AddSeconds(0.5));
            state = runtime.ExportSnapshot(owner).State;
        }
        var outOfBattle = Assert.Single(state.Actions);
        var search = outOfBattle.Expedition!;
        Assert.Equal(CombatExpeditionPhase.Search, search.Phase);
        Assert.Empty(state.Combat.Buffs.Buffs);
        var carry = Assert.IsType<PlayerCombatBuffState>(search.SoloConversionCarry);
        Assert.Equal(gain, Assert.Single(carry.Buffs).BuffId);
        Assert.All(carry.Buffs, b => Assert.Equal(1.9, b.RemainingSeconds, 8));

        var saved = SectionCodec.Encode(state.PlayerId.Value, "action_queue", 1, outOfBattle, state.LastSimulatedAt);
        var loaded = SectionCodec.Decode<QueuedActionState>(new StoredSection(saved.PlayerId, saved.SectionKind,
            saved.StateVersion, saved.SchemaVersion, saved.Codec, saved.Payload.ToArray(), saved.RawBytes, saved.Checksum, saved.UpdatedAt));
        var elapsed = search.PhaseDurationSeconds - search.PhaseElapsedSeconds;
        Assert.True(elapsed > 1.9, "搜寻时间必须超过剩余双极时长，才能暴露用墙钟扣减的错误。");
        using (var runtime = new EcsGameRuntime(Catalog, state.LastSimulatedAt))
        {
            var owner = runtime.CreatePlayer(state with { Actions = [loaded] });
            await runtime.RunPlayerOnceAsync(owner, state.LastSimulatedAt.AddSeconds(elapsed + 0.02));
            var next = Assert.Single(runtime.ExportSnapshot(owner).State.Actions).Expedition!;
            Assert.Equal(CombatExpeditionPhase.Combat, next.Phase);
            Assert.Null(next.SoloConversionCarry);
            var activeDirection = Assert.Single(next.PlayerState!.Buffs!, b => b.BuffId == gain);
            Assert.Equal(51, activeDirection.Stacks);
            Assert.Equal(1.9, activeDirection.ExpiresAtSeconds, 8);
        }

        var reordered = PlayerAggregate.Restore(state with { Actions = [loaded] });
        var other = reordered.Enqueue(new(new(dungeonId), 1, Difficulty: 1), state.LastSimulatedAt, Catalog.Actions);
        Assert.True(reordered.MoveAction(other.Id, -1));
        using (var runtime = new EcsGameRuntime(Catalog, state.LastSimulatedAt))
        {
            var owner = runtime.CreatePlayer(reordered);
            await runtime.RunPlayerOnceAsync(owner, state.LastSimulatedAt.AddSeconds(DungeonDefinition.InitialSearchSeconds + 0.02));
            var queue = runtime.ExportSnapshot(owner).State.Actions;
            Assert.Equal(other.Id, queue[0].Id);
            Assert.Equal(CombatExpeditionPhase.Combat, queue[0].Expedition!.Phase);
            Assert.DoesNotContain(queue[0].Expedition!.PlayerState!.Buffs ?? [], buff => buff.BuffId == gain);
            Assert.Equal(ownerAction, queue[1].Id);
            Assert.Equal(gain, Assert.Single(queue[1].Expedition!.SoloConversionCarry!.Buffs).BuffId);
        }
    }

    [Fact]
    public async Task CastProgressPreservesTheScheduledDurationWhenSpeedChanges()
    {
        const string ability = "ability.shuangji-yin", fast = CombatTraitRules.WoBuDaoLeTraitId, haste = "buff.test-cast-haste";
        var from = DateTimeOffset.FromUnixTimeSeconds(1_700_000_000);
        var player = DungeonPlayer(from);
        player.Progression.AwakenTrait(fast);
        player.Progression.SetTraits([fast]);
        player.LearnAbility(new(ability));
        player.Loadout.AbilitySlots[1] = new(ability, 1);
        player.Enqueue(new(new("dungeon.qingyun-secret-gorge"), 1), from, Catalog.Actions);
        player.Combat.Buffs = new([new(haste, 0.04, Effects: [new(BuffEffectChannel.ActionSpeedPoints, 120)])]);
        using var runtime = new EcsGameRuntime(Catalog, from);
        var id = runtime.CreatePlayer(player);
        var entry = from.AddSeconds(DungeonDefinition.InitialSearchSeconds);
        await runtime.RunPlayerOnceAsync(id, entry);
        var atEntry = runtime.ExportSnapshot(id).State;
        var start = Assert.Single(atEntry.Actions).Expedition!;
        Assert.Equal(0, start.BattleElapsedSeconds);
        Assert.Equal(ability, atEntry.Combat.Skills.CastingAbilityId);
        Assert.Contains(start.PlayerState!.Buffs!, buff => buff.BuffId == haste);
        var duration = start.PlayerNextAttackAtSeconds;
        Assert.True(duration > 0.06);
        Assert.Equal(duration, atEntry.Combat.Skills.CastRemainingSeconds, 9);

        await runtime.RunPlayerOnceAsync(id, entry.AddSeconds(0.06));
        var state = runtime.ExportSnapshot(id).State;
        Assert.Equal(ability, state.Combat.Skills.CastingAbilityId);
        var wave = Assert.Single(state.Actions).Expedition!;
        Assert.DoesNotContain(wave.PlayerState!.Buffs ?? [], buff => buff.BuffId == haste);
        Assert.Equal(duration, wave.PlayerNextAttackAtSeconds, 9);
        Assert.Equal(duration, wave.PlayerState.PendingActionDurationSeconds, 9);
        var saved = JsonSerializer.SerializeToElement(wave.PlayerState, PersistenceJson.Options);
        Assert.Equal(duration, saved.Deserialize<CombatantSnapshot>(PersistenceJson.Options)!.PendingActionDurationSeconds, 9);

        // 换装与速度 Buff 到期都不能用新面板重算已排定的读条。
        state = state with { Progression = state.Progression with { TraitIds = [] } };
        var dto = ProtocolSnapshotMapper.ToSnapshot(new PlayerRuntimeSnapshot(id, state.AccountId.Value.ToString(),
            state.DisplayName, state.StateVersion, state.LastSimulatedAt, state, 1, []), Catalog.Fingerprint, Catalog);
        var combat = Assert.Single(dto.Sections, s => s.Section == "combat");
        var skills = JsonSerializer.SerializeToElement(combat.Data, ProtocolJson.Options).GetProperty("skills");
        Assert.Equal(1000 * duration, skills.GetProperty("castTotalMilliseconds").GetDouble(), 7);
    }

    [Fact]
    public async Task OwnBasicAttackProgressUsesTheScheduledSlowTempo()
    {
        var from = DateTimeOffset.FromUnixTimeSeconds(1_700_000_000);
        var player = DungeonPlayer(from);
        const string slow = CombatTraitRules.BieTingzhiYindaoTraitId;
        player.Progression.AwakenTrait(slow);
        player.Progression.SetTraits([slow]);
        player.Enqueue(new(new("dungeon.qingyun-secret-gorge"), 1), from, Catalog.Actions);
        using var runtime = new EcsGameRuntime(Catalog, from);
        var id = runtime.CreatePlayer(player);
        await runtime.RunPlayerOnceAsync(id, from.AddSeconds(DungeonDefinition.InitialSearchSeconds + 0.02));
        var state = runtime.ExportSnapshot(id).State;
        var wave = Assert.Single(state.Actions).Expedition!;
        Assert.Null(state.Combat.Skills.CastingAbilityId);
        var nominal = PlayerAttributeResolver.Resolve(state, Catalog).AttackIntervalSeconds;
        Assert.True(wave.PlayerNextAttackAtSeconds > nominal);
        var data = Assert.Single(ProtocolSnapshotMapper.ToActionQueueSection(state.Actions, Catalog, state: state));
        var expeditionDto = JsonSerializer.SerializeToElement(data, ProtocolJson.Options).GetProperty("expedition");
        Assert.Equal(wave.PlayerNextAttackAtSeconds,
            expeditionDto.GetProperty("playerPendingActionDurationSeconds").GetDouble(), 9);
    }

    [Fact]
    public void DuelReplayProjectsTheFirstCastAndBasicAttackWithTheirOwnScheduledLengths()
    {
        const string ability = "ability.shuangji-yin";
        var fast = new DuelCombatant(PlayerId.New(), "快引导", 1,
            Panel with { Traits = [CombatTraitRules.WoBuDaoLeTraitId] }, [new(Catalog.Abilities[ability])], [], []);
        var slow = new DuelCombatant(PlayerId.New(), "慢引导", 1,
            Panel with { Traits = [CombatTraitRules.BieTingzhiYindaoTraitId], AttackIntervalSeconds = 0.75 }, [], [], []);
        var script = DuelScriptEngine.Resolve(fast, slow, 7, new DuelSettings(MaxDuelSeconds: 2.5), Catalog);
        var firstCast = Assert.Single(script.Events, frame => frame.AttackerIsInitiator && frame.AbilityId == ability);
        var firstBasic = Assert.Single(script.Events, frame => !frame.AttackerIsInitiator && frame.ActionDurationSeconds > 0);
        Assert.Equal(1 / 6d, firstCast.AtSeconds, 9);
        Assert.Equal(firstCast.AtSeconds, firstCast.ActionDurationSeconds!.Value, 9);
        Assert.Equal(2.25, firstBasic.AtSeconds, 9);
        Assert.Equal(firstBasic.AtSeconds, firstBasic.ActionDurationSeconds!.Value, 9);

        var replay = DuelPlaybackState.ForViewer(script, "tempo-replay", fast, slow, true);
        var saved = JsonSerializer.SerializeToElement(replay, PersistenceJson.Options);
        Assert.True(saved.Deserialize<DuelPlaybackState>(PersistenceJson.Options)!.IsValid);
        var expedition = new CombatExpeditionState("encounter.qi-beast", CombatExpeditionPhase.Duel,
            0, 0, 7, 0, Panel.MaxHitpoints, Panel.MaxManapoints, 0, 0, 0, CombatOutcome.Running, 1) { Duel = replay };
        var queue = new QueuedActionState(Guid.NewGuid(), new(new("combat.hunt-qi-beast"), 1), DateTimeOffset.UnixEpoch,
            ActionQueueStatus.Running, 0, 1, 0, Expedition: expedition);
        var wire = JsonSerializer.SerializeToElement(Assert.Single(ProtocolSnapshotMapper.ToActionQueueSection([queue], Catalog)),
            ProtocolJson.Options).GetProperty("expedition").GetProperty("duel").GetProperty("events");
        Assert.Contains(wire.EnumerateArray(), frame =>
            frame.TryGetProperty("abilityId", out var id) && id.GetString() == ability
            && frame.GetProperty("actionDurationSeconds").GetDouble() == firstCast.ActionDurationSeconds);
    }

    [Fact]
    public void ShenhuaWuyue_ConvertsLiveSourcesOnceAndKeepsBothSkillTypesSuppressed()
    {
        const string id = CombatTraitRules.ShenhuaWuyueTraitId;
        var stats = Panel with
        {
            Traits = [id, CombatTraitRules.ShiyingZhuangjiaTraitId], TraitLevels = new Dictionary<string, int> { [id] = 3 },
            MagicResistance = 50, Defense = 80, MaxHitpoints = 10000, MaxManapoints = 2000
        };
        var template = new CombatantTemplate(stats, [new(Strike("ability.test-physical", "physical")), new(Strike("ability.test-spell", "spell"))]);
        var battle = DeterministicCombatEngine.Start("shenhuawuyue", 1, template, [Foe]);
        var unit = battle.Player;
        unit.SetBuff(new("buff.test", 60, Effects: [new(BuffEffectChannel.AttackPower, 100),
            new(BuffEffectChannel.SpellAttackPostRatio, 0.5), new(BuffEffectChannel.DefensePostRatio, -1)]));
        var armor = (80 + 50 + (1101 + 2003 * 1.5 + 2000 + 200) * 1.1) / 2;
        Assert.Equal(armor, unit.EffectiveStats.Defense, 9);
        var result = DeterministicCombatEngine.AdvanceTo(battle, 2);
        Assert.Equal(0, Assert.Single(result.Events, e => e.AbilityId == "ability.test-physical").Damage);
        Assert.Equal(0, Assert.Single(result.Events, e => e.AbilityId == "ability.test-spell").Damage);
        unit.SetBuff(new(AttackConversionRules.YangId, 60, 50));
        Assert.Equal(armor, unit.EffectiveStats.Defense, 9);
        Assert.Equal(0, unit.EffectiveStats.AttackPower);
        Assert.Equal(0, unit.EffectiveStats.SpellAttack);
        Assert.Equal(unit.EffectiveStats, CombatantState.ResolveDisplayStats(unit.Stats, unit.Buffs));
    }

    [Theory]
    [InlineData("yin", 153, 842)]
    [InlineData("yang", 51, 510)]
    public void ConversionDerivesLiveAndLocksBothDirectionsThroughCheckpoint(string direction, double stacks, double extra)
    {
        var yin = direction == "yin";
        var id = $"ability.shuangji-{direction}";
        var otherId = yin ? "ability.shuangji-yang" : "ability.shuangji-yin";
        var gainId = $"buff.shuangji-{direction}";
        var physical = Strike("ability.test-physical", "physical");
        var spell = Strike("ability.test-spell", "spell");
        var template = new CombatantTemplate(Panel with { Effects = new(HealingBonusPoints: 100) },
            [new(Catalog.Abilities[id], 2), new(Catalog.Abilities[otherId]), new(physical), new(spell)]);
        var battle = DeterministicCombatEngine.Start("shuangji", 1, template, [Foe]);
        // 仅双极施放时存在技能增幅，不应改变层数。
        battle.Player.SetBuff(new("buff.test-boost", 1.5, Effects: [new(BuffEffectChannel.SkillBonusPoints, 100)]));
        battle.Player.SetBuff(new("buff.test-legacy", 120, Effects: [new(BuffEffectChannel.AttackPower, 100)]));
        var result = DeterministicCombatEngine.AdvanceTo(battle, 3);
        Assert.Equal(stacks, battle.Player.BuffStacks(gainId));
        Assert.DoesNotContain(result.Events, e => e.AbilityId == otherId);
        var ad = yin ? 0 : 1101 + extra;
        var ap = yin ? 2003 + extra : 0;
        Assert.Equal(Mitigated(ad), Assert.Single(result.Events, e => e.AbilityId == "ability.test-physical").Damage, 8);
        Assert.Equal(Mitigated(ap), Assert.Single(result.Events, e => e.AbilityId == "ability.test-spell").Damage, 8);

        var snapshot = CombatEncounterState.Snapshot(battle.Player);
        var payload = JsonSerializer.Serialize(snapshot, PersistenceJson.Options);
        var restored = CombatEncounterState.Restore("shuangji", 1, template,
            JsonSerializer.Deserialize<CombatantSnapshot>(payload, PersistenceJson.Options)!,
            [Foe], [CombatEncounterState.Snapshot(battle.Enemies[0])], 3, CombatOutcome.Running);
        Assert.Equal(ad, restored.Player.EffectiveStats.AttackPower, 9);
        Assert.Equal(ap, restored.Player.EffectiveStats.SpellAttack, 9);
        DeterministicCombatEngine.AdvanceTo(restored, 60.999);
        Assert.Equal(stacks, restored.Player.BuffStacks(gainId));
        DeterministicCombatEngine.AdvanceTo(restored, 61);
        Assert.Equal(0, restored.Player.BuffStacks(gainId));
        Assert.Equal(1101, restored.Player.EffectiveStats.AttackPower);
        Assert.Equal(2003, restored.Player.EffectiveStats.SpellAttack);
    }

    [Theory]
    [InlineData(2)]
    [InlineData(3)]
    public void SkywardFuryUsesOldStacksAndActualEnemyLossInTheSameDecisionWave(long seed)
    {
        const string trait = CombatTraitRules.QingtianZhinuTraitId;
        const string guard = CombatTraitRules.QingtianBuffId, rage = CombatTraitRules.QingtianRageBuffId;
        var attackerTemplate = new CombatantTemplate(Panel with
        {
            Traits = [trait], AttackIntervalSeconds = 1,
            Defense = 50, MagicResistance = 50, BasicAttackBonusPoints = 100
        });
        var targetTemplate = new CombatantTemplate(Panel with
        {
            Traits = [trait, CombatTraitRules.XuyiTraitId], AttackIntervalSeconds = 1, Defense = 100,
            EquipmentPassives = EquipmentPassives.Jianjue, PhysicalDamageReductionPoints = 100, DamageAbsorptionPoints = 100,
            // 旧怒附伤经护甲与两重减伤后为 0.025，保留两项固定减伤且不抵消整段。
            FixedPhysicalDamageReduction = 0.01, FixedDamageReduction = 0.01
        });
        var battle = CombatEncounterState.CreateSymmetric("qingtian", seed, [attackerTemplate], [targetTemplate]);
        var attacker = battle.SideA[0];
        var target = battle.SideB[0];
        attacker.Shield = target.Shield = 10_000;
        Assert.Equal(10, CombatDamageSettlement.Apply(null, attacker, attacker, 10).Damage);
        CombatDamageSettlement.Apply(null, target, attacker, 0);
        Assert.Equal(0, attacker.BuffStacks(guard));
        for (var i = 0; i < 49; i++)
        {
            CombatDamageSettlement.Apply(null, target, attacker, 1);
            CombatDamageSettlement.Apply(null, attacker, target, 1, rageFollowup: true);
        }
        Assert.Equal(49, attacker.BuffStacks(guard));
        Assert.Equal(0, attacker.BuffStacks(rage));
        CombatDamageSettlement.Apply(null, target, attacker, 1);
        Assert.Equal(1, attacker.BuffStacks(rage));
        Assert.Equal(75, attacker.EffectiveStats.Defense, 8);
        Assert.Equal(75, attacker.EffectiveStats.MagicResistance, 8);

        var hit = Assert.Single(DeterministicCombatEngine.AdvanceTo(battle, 1).Events, e => e.AbilityId == trait);
        Assert.Equal(attacker.Id, hit.AttackerId);
        Assert.Equal((Mitigated(15, 149) / 4 - 0.02) * 0.25, hit.Damage, 8);
        Assert.Equal(2, attacker.BuffStacks(rage));
        Assert.Equal(1, target.BuffStacks(rage));
        Assert.Equal(1, target.BuffStacks(CombatEquipmentRules.JianjueBuffId));
        Assert.Equal(0, target.BuffStacks(CombatTraitRules.XuyiBuffId));
        Assert.All(target.Buffs.Where(b => b.BuffId is guard or rage), b => Assert.True(b.ResetOnWave));
        CombatDamageSettlement.Apply(null, attacker, target, 10_000_000);
        Assert.Equal(0, target.BuffStacks(guard));
        Assert.Equal(0, target.BuffStacks(rage));
    }

    [Fact]
    public async Task TrueCombatRestoresFrozenSoloHealthAndRewardsOnlyMonsterKills()
    {
        const string id = CombatTraitRules.ZhenzhengDeZhandouTraitId;
        const string dungeonId = "dungeon.qingyun-secret-gorge";
        var from = DateTimeOffset.FromUnixTimeSeconds(1_700_000_000);
        var entry = from.AddSeconds(DungeonDefinition.InitialSearchSeconds);
        var player = DungeonPlayer(from);
        player.Progression.AwakenTrait(id);
        player.Progression.SetTraits([id]);
        player.Enqueue(new(new(dungeonId), 1), from, Catalog.Actions);
        PlayerAggregateState checkpoint;
        using (var entering = new EcsGameRuntime(Catalog, from))
        {
            var owner = entering.CreatePlayer(player);
            await entering.RunPlayerOnceAsync(owner, entry);
            checkpoint = entering.ExportSnapshot(owner).State;
        }
        var action = Assert.Single(checkpoint.Actions);
        var expedition = action.Expedition!;
        Assert.Equal(CombatExpeditionPhase.Combat, expedition.Phase);
        var switched = PlayerAggregate.Restore(checkpoint with { Progression = checkpoint.Progression with { TraitIds = [] } });
        var encounter = CombatActionRules.ResolveEncounter(Catalog, expedition.EncounterId);
        var wave = CombatActionRules.RestoreCombatBattle(switched, switched.Actions[0], encounter, Catalog);
        var switchedState = switched.ExportState();
        var wire = JsonSerializer.SerializeToElement(
            ProtocolSnapshotMapper.ToActionQueueSection(switchedState.Actions, Catalog, state: switchedState), ProtocolJson.Options);
        var wireEnemies = wire[0].GetProperty("expedition").GetProperty("enemies");
        var plain = PlayerAggregate.Restore(switched.ExportState());
        plain.Actions[0].Expedition = expedition with { PlayerState = expedition.PlayerState! with { Traits = CombatTraitState.Empty } };
        var plainWave = CombatActionRules.RestoreCombatBattle(plain, plain.Actions[0], encounter, Catalog);
        for (var i = 0; i < wave.Enemies.Count; i++)
        {
            Assert.Equal(4 * plainWave.Enemies[i].Stats.MaxHitpoints, wave.Enemies[i].Stats.MaxHitpoints, 8);
            Assert.Equal(expedition.Enemies![i].State.Hitpoints, wave.Enemies[i].Hitpoints, 8);
            Assert.Equal(wave.Enemies[i].Stats.MaxHitpoints, wave.Enemies[i].Hitpoints, 8);
            Assert.Equal(wave.Enemies[i].Stats.MaxHitpoints, wireEnemies[i].GetProperty("maxHitpoints").GetDouble(), 8);
        }

        // 让正式 ECS 结束同一残血波次；两档只差冻结资格，当前装配相同。
        async Task<PlayerProgressionState> Settle(PlayerAggregate aggregate)
        {
            var saved = aggregate.Actions[0].Expedition!;
            aggregate.Actions[0].Expedition = saved with
            {
                Seed = 1,
                Enemies = saved.Enemies!.Select(e => e with
                {
                    State = e.State with { Hitpoints = 1, NextAttackAtSeconds = 100, PendingSkillIndex = -1 }
                }).ToArray()
            };
            using var runtime = new EcsGameRuntime(Catalog, entry);
            var owner = runtime.CreatePlayer(aggregate);
            for (var i = 1; i <= 48; i++)
            {
                await runtime.RunPlayerOnceAsync(owner, entry.AddMilliseconds(i * 250));
                var state = runtime.ExportSnapshot(owner).State;
                if (state.Actions[0].Expedition?.Phase != CombatExpeditionPhase.Combat) return state.Progression;
            }
            throw new InvalidOperationException("残血波次未清完。");
        }
        var normal = await Settle(plain);
        var challenge = await Settle(switched);
        var combatExperience = normal.CombatExperience - checkpoint.Progression.CombatExperience;
        Assert.True(combatExperience > 0);
        Assert.Equal(normal.CombatExperience, challenge.CombatExperience, 8);
        Assert.Equal(combatExperience,
            challenge.Experience + challenge.Foundation - normal.Experience - normal.Foundation, 7);
    }

    [Fact]
    public void AttackConversion_SoloMidWaveAttachDuelPreservesCarry_AndSetAnchorClearsConversion()
    {
        var now = DateTimeOffset.FromUnixTimeSeconds(1_700_000_000);
        var player = DungeonPlayer(now);
        player.World.NodeId = "node.yunxi-village";
        player.Enqueue(new(new("combat.hunt-qi-beast"), 2, PvpEnabled: true), now, Catalog.Actions);
        var head = player.Actions[0];
        head.Status = ActionQueueStatus.Running;
        var encounterId = Catalog.CombatEncounters.Keys.First();
        head.Expedition = new CombatExpeditionState(
            encounterId, CombatExpeditionPhase.Combat, 0, 0, 42, 15.0,
            player.Resources.Hitpoints, player.Resources.Manapoints, 1.0, 1, 0, CombatOutcome.Running, 1)
        {
            PlayerState = new CombatantSnapshot(player.Resources.Hitpoints, player.Resources.Manapoints, 1.0, 1, 0,
                Buffs:
                [
                    new CombatBuffState(AttackConversionRules.YinId, 45.0, 1, "双极·阴")
                ])
        };

        var duelId = Guid.NewGuid();
        var duelIdText = duelId.ToString("N");
        player.Duel.EncounterCharges = 1;
        player.Duel.ActiveDuelId = duelIdText;
        var playback = new DuelPlaybackState(
            duelIdText, Guid.NewGuid().ToString("D"), "对手", true, CombatOutcome.PlayerWon, 3.0,
            [], [], [], Panel, Panel.MaxHitpoints, Panel.MaxManapoints);
        player.AttachDuel(playback, mergeViewerStats: false);

        Assert.Equal(CombatExpeditionPhase.Duel, head.Expedition.Phase);
        Assert.NotNull(head.Expedition.SoloConversionCarry);
        Assert.Single(head.Expedition.SoloConversionCarry!.Buffs);
        Assert.All(head.Expedition.SoloConversionCarry.Buffs, b => Assert.Equal(30.0, b.RemainingSeconds, 6));

        player.DetachDuel(duelId);
        Assert.Equal(CombatExpeditionPhase.Search, head.Expedition.Phase);
        Assert.NotNull(head.Expedition.SoloConversionCarry);
        Assert.Single(head.Expedition.SoloConversionCarry!.Buffs);

        var changed = player.SetActionAnchor(head.Id, "node.cloud-peak");
        Assert.True(changed);
        Assert.Null(head.Expedition.SoloConversionCarry);
    }

    [Fact]
    public void Qingtian_DuelActionRecorder_RecordsTraitBuffGrant_InSingleAndSimultaneousWave()
    {
        var stats = Panel with { Traits = [CombatTraitRules.QingtianZhinuTraitId] };
        var duelA = new DuelCombatant(PlayerId.New(), "甲", 100, stats, [], [], []);
        var duelB = new DuelCombatant(PlayerId.New(), "乙", 100, Foe.Stats, [], [], []);
        var battle = CombatEncounterState.CreateSymmetric("duel-qt", 7, [new(stats)], [Foe]);
        var recorder = new DuelActionRecorder([duelA], [duelB]);
        battle.ActionRecorder = recorder;
        battle.ElapsedSeconds = 1.5;

        CombatQingtianRules.AddGuard(battle, battle.SideA[0], 50);
        var syncDoc = recorder.BuildRecord(CombatOutcome.PlayerWon, 3.0, CombatSide.SideA);
        Assert.NotNull(syncDoc.Defs);
        Assert.Contains(CombatTraitRules.QingtianZhinuTraitId, syncDoc.Defs!);
        Assert.Contains(CombatTraitRules.QingtianBuffId, syncDoc.Defs!);
        Assert.Contains(CombatTraitRules.QingtianRageBuffId, syncDoc.Defs!);

        var waveBattle = CombatEncounterState.CreateSymmetric("duel-qt-wave", 9, [new(stats)], [Foe]);
        var waveRecorder = new DuelActionRecorder([duelA], [duelB]);
        waveBattle.ActionRecorder = waveRecorder;
        waveBattle.ElapsedSeconds = 2.5;
        var wave = new SimultaneousCombatWave(0);
        waveBattle.ActiveWave = wave;
        try
        {
            List<CombatEvent>? waveEvents = null;
            wave.RecordDamage(waveBattle, waveBattle.SideB[0], waveBattle.SideA[0], 100, accumulateLoss: false, countOpposingHit: true);
            wave.Commit(waveBattle, ref waveEvents);
        }
        finally
        {
            waveBattle.ActiveWave = null;
        }
        var waveDoc = waveRecorder.BuildRecord(CombatOutcome.PlayerWon, 3.0, CombatSide.SideA);
        Assert.NotNull(waveDoc.Defs);
        Assert.Contains(CombatTraitRules.QingtianZhinuTraitId, waveDoc.Defs!);
        Assert.Contains(CombatTraitRules.QingtianBuffId, waveDoc.Defs!);
    }

    [Fact]
    public async Task ZeroSecondEntrySyncsTopLevelResources_AndUnconditionalPillPreservesLiveHitpoints()
    {
        var now = DateTimeOffset.FromUnixTimeSeconds(1_700_000_000);
        var player = DungeonPlayer(now);
        player.World.NodeId = "node.yunxi-village";
        player.Progression.AwakenTrait(CombatTraitRules.XueqihuadunTraitId);
        player.Progression.SetTraits([CombatTraitRules.XueqihuadunTraitId]);
        PlayerAttributeResolver.Apply(player, Catalog);
        player.Resources.Hitpoints = player.Resources.MaxHitpoints;
        player.Resources.Manapoints = player.Resources.MaxManapoints;
        player.ConfigureAutoUse(Domain.GameData.AutoUseBar.Combat, 0, "item.zhixue-powder", 1, true, AutoUseSlotState.SlotGroupPotion);
        var pillKey = new Domain.Economy.AssetKey(new ItemId("item.zhixue-powder"));

        using var runtime = new EcsGameRuntime(Catalog, now);
        var id = runtime.CreatePlayer(player, [new Domain.Economy.AssetBalance(player.PlayerId, pillKey, 1, 0)]);
        runtime.EnqueueActionIntent(id, new(new("combat.hunt-qi-beast"), 1, PvpEnabled: false));
        await runtime.RunPlayerOnceAsync(id, now.AddSeconds(1));
        var search = Assert.IsType<CombatExpeditionState>(Assert.Single(runtime.ExportSnapshot(id).State.Actions).Expedition);
        var enteredAt = now.AddSeconds(1 + search.PhaseDurationSeconds - search.PhaseElapsedSeconds);
        await runtime.RunPlayerOnceAsync(id, enteredAt);
        var atEntry = runtime.ExportSnapshot(id).State;
        var entryExp = Assert.IsType<CombatExpeditionState>(Assert.Single(atEntry.Actions).Expedition);
        Assert.Equal(CombatExpeditionPhase.Combat, entryExp.Phase);
        Assert.Equal(player.Resources.MaxHitpoints * 0.2, entryExp.PlayerHitpoints, 6);
        Assert.Equal(entryExp.PlayerHitpoints, atEntry.Combat.Hitpoints, 6);

        await runtime.RunPlayerOnceAsync(id, enteredAt.AddMilliseconds(50));
        var afterPill = runtime.ExportSnapshot(id).State;
        var afterExp = Assert.IsType<CombatExpeditionState>(Assert.Single(afterPill.Actions).Expedition);
        Assert.Equal(0, runtime.GetAssetBalances(id)[pillKey]);
        Assert.True(afterExp.PlayerHitpoints < player.Resources.MaxHitpoints * 0.5);
        Assert.Equal(afterExp.PlayerHitpoints, afterPill.Combat.Hitpoints, 6);
    }

    private static PlayerAggregate DungeonPlayer(DateTimeOffset from)
    {
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "战斗流派验证", from, Catalog.Fingerprint);
        player.World.NodeId = "node.cloud-peak";
        player.Progression.RealmLevel = 60;
        player.Progression.TiliValue = 240;
        player.Progression.TiliUpdatedAtUnixSeconds = from.ToUnixTimeSeconds();
        PlayerAttributeResolver.Apply(player, Catalog);
        player.Resources.Hitpoints = player.Resources.MaxHitpoints;
        player.Resources.Manapoints = player.Resources.MaxManapoints;
        return player;
    }

    private static JsonElement Ability(string json) => JsonSerializer.Deserialize<JsonElement>(json);

    private static JsonElement Strike(string id, string category) => Ability($$"""
        {"id":"{{id}}","category":"{{category}}","targetType":"targetEnemy","damageRatio":1,
         "castMilliseconds":1000,"cooldownMilliseconds":60000}
        """);

    private static double Mitigated(double power, double resistance = 0) =>
        CombatResistanceTestMath.Damage(power, resistance);
}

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
    public void VitalBloomReplacesOnlyDefaultAndTurnsNominalHealIntoDamageForEveryEnemy(string targetType, int recipients)
    {
        const string id = "ability.test-heal", trait = CombatTraitRules.ShengjiZhanfangTraitId;
        var heal = Ability($$"""
            {"id":"{{id}}","effectType":"heal","category":"spell","element":"water","targetType":"{{targetType}}",
             "healingRatio":0.5,"flatHealing":25,"castMilliseconds":1000,"cooldownMilliseconds":8000,"maxTargets":1}
            """);
        var abilities = new Dictionary<string, JsonElement> { [id] = heal };
        PlayerAbilitySlot[] slots = [new(id, 6)];
        Assert.Equal("lowest-hp-percentage", SkillSlot.FromAbilitySlots(slots, abilities)[0].Triggers[0].GetProperty("condition").GetString());
        var skills = SkillSlot.FromAbilitySlots(slots, abilities, traitIds: [trait]);
        Assert.Equal("current-hp", skills[0].Triggers[0].GetProperty("condition").GetString());
        Assert.Empty(SkillSlot.FromAbilitySlots(slots, abilities, new Dictionary<string, JsonElement[]> { [id] = [] }, [trait])[0].Triggers);

        var caster = new CombatantTemplate(Panel with
        {
            SpellAttack = 100,
            SkillBonusPoints = 50,
            Effects = new(HealingBonusPoints: 100),
            Traits = [trait],
            TraitLevels = new Dictionary<string, int> { [trait] = 11 }
        }, skills);
        // 用 B 方施放，覆盖斗法双方选敌；倒地友方不计入群疗，满血友方照算额定治疗。
        var battle = CombatEncounterState.CreateSymmetric("shengji", 1, [Foe, Foe], [caster, Foe, Foe]);
        var unit = battle.SideB[0];
        battle.SideB[2].Hitpoints = 0;
        unit.SetBuff(new("buff.test-legacy", 100, Effects: [new(BuffEffectChannel.AttackPower, 1000)]));
        CombatActSystem.DecideInitialActions(battle);
        var events = DeterministicCombatEngine.AdvanceTo(battle, 1).Events.Where(e => e.AbilityId == id).ToArray();
        Assert.Equal(battle.SideA.Select(foe => foe.Id).Order(), events.Select(e => e.TargetId).Order());
        Assert.All(events, e =>
        {
            Assert.Equal(0, e.Healing);
            // (100 × 1.5 × 0.5 + 25) × 1.1 × 2 = 220；特质 Lv.11 转伤 ×1.5。
            Assert.Equal(Mitigated(220 * recipients * 1.5), e.Damage, 8);
        });
        Assert.Equal(0, battle.SideB[2].Hitpoints);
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
        Assert.Contains("互斥", Assert.Throws<DomainException>(() => player.Progression.SetTraits(pair)).Message);
        var preset = new PlayerLoadoutPresetConfig([], [], pair, []);
        Assert.Contains("互斥", Assert.Throws<DomainException>(() =>
            PlayerLoadoutPresets.ValidateForSave(player, preset, Catalog, _ => 0)).Message);
    }

    [Fact]
    public async Task ConversionCarryFreezesDuringSearchAndOnlyReturnsToTheOwningAction()
    {
        const string gain = "buff.shuangji-yang", suppression = "buff.shuangji-yang-suppression";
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
                    Buffs =
                    [
                        new(gain, 2, 300, Effects: [new(BuffEffectChannel.ConvertedAttackPower, 1)]),
                        new(suppression, 2, Effects: [new(BuffEffectChannel.SpellAttackPostRatio, -999.99)])
                    ]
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
        Assert.Equal(2, carry.Buffs.Count);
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
            var activePair = next.PlayerState!.Buffs!.Where(b => b.BuffId is gain or suppression).ToArray();
            Assert.Equal(2, activePair.Length);
            Assert.All(activePair, buff => Assert.Equal(1.9, buff.ExpiresAtSeconds, 8));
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
            Assert.DoesNotContain(queue[0].Expedition!.PlayerState!.Buffs ?? [], buff => buff.BuffId is gain or suppression);
            Assert.Equal(ownerAction, queue[1].Id);
            Assert.Equal(2, queue[1].Expedition!.SoloConversionCarry!.Buffs.Count);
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

    [Theory]
    [InlineData("yin", "yang", 330)]
    [InlineData("yang", "yin", 300)]
    public void ConversionSamplesAtCompletionAndLocksBothDirectionsThroughCheckpoint(string direction, string opposite, double stacks)
    {
        var id = $"ability.shuangji-{direction}";
        var otherId = $"ability.shuangji-{opposite}";
        var gainId = $"buff.shuangji-{direction}";
        var suppressionId = $"{gainId}-suppression";
        var yin = direction == "yin";
        var physical = Strike("ability.test-physical", "physical");
        var spell = Strike("ability.test-spell", "spell");
        var template = new CombatantTemplate(Panel, [new(Catalog.Abilities[id]), new(Catalog.Abilities[otherId]), new(physical), new(spell)]);
        var battle = DeterministicCombatEngine.Start("shuangji", 1, template, [Foe]);
        battle.Player.SetBuff(new("buff.test-legacy", 120, Effects: [new(BuffEffectChannel.AttackPower, 100)]));
        var result = DeterministicCombatEngine.AdvanceTo(battle, 3);
        Assert.Equal(stacks, battle.Player.BuffStacks(gainId));
        Assert.Equal(1, battle.Player.BuffStacks(suppressionId));
        Assert.DoesNotContain(result.Events, e => e.AbilityId == otherId);
        var ad = yin ? 1101 / 1000.99 : 1101 + stacks;
        var ap = yin ? 2003 + stacks : 2003 / 1000.99;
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
        Assert.Equal(1, restored.Player.BuffStacks(suppressionId));
        DeterministicCombatEngine.AdvanceTo(restored, 61);
        Assert.Equal(0, restored.Player.BuffStacks(gainId));
        Assert.Equal(0, restored.Player.BuffStacks(suppressionId));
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
            FixedPhysicalDamageReduction = 0.1, FixedDamageReduction = 0.1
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
        Assert.Equal(Mitigated(15, 149) / 4 - 0.2, hit.Damage, 8);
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
                    new CombatBuffState("buff.shuangji-yin", 45.0, 120, "双极·阴", ResetOnWave: false,
                        Effects: [new(BuffEffectChannel.SpellAttackPower, 1)]),
                    new CombatBuffState(AttackConversionRules.YinSuppressionId, 45.0, 1, "双极·物攻压制", ResetOnWave: false,
                        Effects: [new(BuffEffectChannel.AttackPowerPostRatio, AttackConversionRules.SuppressionRatio)])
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
        Assert.Equal(2, head.Expedition.SoloConversionCarry!.Buffs.Count);
        Assert.All(head.Expedition.SoloConversionCarry.Buffs, b => Assert.Equal(30.0, b.RemainingSeconds, 6));

        player.DetachDuel(duelId);
        Assert.Equal(CombatExpeditionPhase.Search, head.Expedition.Phase);
        Assert.NotNull(head.Expedition.SoloConversionCarry);
        Assert.Equal(2, head.Expedition.SoloConversionCarry!.Buffs.Count);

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
            wave.RecordDamage(waveBattle, waveBattle.SideB[0], waveBattle.SideA[0], 100, accumulateXuyi: false, countQingtian: true);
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
        power * (power / (power + Math.Max(resistance + 1, 2 * Math.Sqrt(power * (resistance + 1)))));
}

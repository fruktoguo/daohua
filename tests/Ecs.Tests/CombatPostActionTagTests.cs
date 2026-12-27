using System.Text.Json;
using DaoHua.Ecs;
using DaoHua.Ecs.Components;
using DaoHua.Ecs.Systems;
using Domain.Combat;
using Xunit;
using YuoCore.Ecs;
using YuoCore.Runtime;

namespace Ecs.Tests;

[Collection("ECS telemetry")]
public sealed class CombatPostActionTagTests
{
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task PveCantianRequiresItsConsumerAfterBasicOrNonAttackSkill(bool useSkill)
    {
        using var skill = JsonDocument.Parse("""
            {"id":"test.cantian-heal","category":"spell","effectType":"heal","flatHealing":10,
             "castMilliseconds":1000,"cooldownMilliseconds":5000,"targetType":"self"}
            """);
        var wearer = CombatantStats.Create(10_000, 30, 100, 1) with { MagicResistance = 50, EquipmentPassives = EquipmentPassives.XuanshuYanfa };
        var foe = CombatantStats.Create(10_000, 10, 0, 100);
        var template = new CombatantTemplate(wearer, useSkill ? [new SkillSlot(skill.RootElement, Triggers: [])] : []);
        CombatEncounterState Create()
        {
            var encounter = CombatEncounterState.Create("cantian-completion", 7, template, [new(foe), new(foe)]);
            encounter.Player.SetBuff(new(CombatEquipmentRules.CantianJueyiBuffId,
                CombatTraitRules.BattleLifetimeSeconds, 1, "参天决意", ResetOnWave: true));
            return encounter;
        }

        var inline = Create();
        CombatActSystem.DecideInitialActions(inline);
        var expected = CombatEventAdvanceSystem.AdvanceTo(inline, 1).Events;
        await InOwnedWorld(owner =>
        {
            var active = Create();
            var events = AdvancePve(MountPve(owner.World, active));
            Assert.Equal(expected.ToArray(), events.ToArray());
            Assert.Equal(useSkill ? 1 : 0, active.Player.BuffStacks(CombatEquipmentRules.TianshuBuffId));
            Assert.Equal([useSkill ? "test.cantian-heal" : null, CombatEquipmentRules.CantianJueyiBuffId,
                CombatEquipmentRules.CantianJueyiBuffId], events.Select(e => e.AbilityId));
            Assert.Equal(active.Enemies.Select(e => e.Id), events.Skip(1).Select(e => e.TargetId));
            Assert.All(events.Skip(1), e => Assert.True(e.Damage > 0));

            Assert.Single(owner.World.GetAllSystem.OfType<CombatCantianJueyiCompletedSystem>()).Enabled = false;
            var blocked = Create();
            var host = MountPve(owner.World, blocked);
            var error = Assert.Throws<InvalidOperationException>(() => AdvancePve(host));
            Assert.Equal("出手完成 Tag 未被消费。", error.Message);
            var inbox = owner.World.GetEntity(blocked.Player.EntityId)!.GetComponent<CombatPostActionInboxComponent>()!;
            Assert.Null(inbox.Completion);
        });
    }

    [Fact]
    public async Task DuelDodgeRequiresItsConsumerAfterOnHitAndDefersBuffUntilWaveCommit()
    {
        var defender = CombatantStats.Create(10_000, 30, 0, 1, evasion: 1_000_000) with
        {
            Traits = [CombatTraitRules.ShanshenbuTraitId]
        };
        var opponent = CombatantStats.Create(10_000, 30, 0, 1);
        CombatEncounterState Create()
        {
            // 奇数种子令两名乙侧先手，都是对同一受击方的同刻闪避。
            var state = CombatEncounterState.CreateSymmetric("shanshenbu-wave", 7, [new(defender)], [new(opponent), new(opponent)]);
            CombatActSystem.DecideInitialActions(state);
            return state;
        }

        var inline = Create();
        var expected = CombatEventAdvanceSystem.AdvanceTo(inline, 1).Events;
        await InOwnedWorld(owner =>
        {
            var trace = Assert.Single(owner.World.GetAllSystem.OfType<CombatPostActionOrderProbe>());
            var active = Create();
            using (var mounted = new DuelTagBattle(owner, active))
            {
                trace.Orders = [];
                CombatEventAdvanceSystem.AdvanceDuelTo(mounted.Battle, 1);
                var events = Assert.IsType<List<CombatEvent>>(mounted.Battle.Phase.Events);
                Assert.Equal(expected.ToArray(), events.ToArray());
                var incoming = events.Where(e => e.TargetId == active.Player.Id).ToArray();
                Assert.Equal(2, incoming.Length);
                Assert.All(incoming, e => Assert.False(e.Hit));
                Assert.Equal([(typeof(IOnHitTrigger), -1d, 0d), (typeof(ICombatDodged), 1d, 0d),
                    (typeof(IOnHitTrigger), 1d, 0d), (typeof(ICombatDodged), 1d, 0d)], trace.Orders);
                var shifted = Assert.Single(active.Player.Buffs, b => b.BuffId == CombatTraitRules.YixingBuffId);
                Assert.Equal((1d, 6d), (shifted.Stacks, shifted.ExpiresAtSeconds));
                Assert.Equal(inline.Player.LastShanshenbuTriggerAtSeconds, active.Player.LastShanshenbuTriggerAtSeconds);
                Assert.Equal(inline.Player.EffectiveStats.Evasion, active.Player.EffectiveStats.Evasion);
            }

            trace.Orders = null;
            Assert.Single(owner.World.GetAllSystem.OfType<CombatShanshenbuDodgedSystem>()).Enabled = false;
            var blocked = Create();
            using var attached = new DuelTagBattle(owner, blocked);
            var error = Assert.Throws<InvalidOperationException>(() => CombatEventAdvanceSystem.AdvanceDuelTo(attached.Battle, 1));
            Assert.Equal("成功闪避 Tag 未被消费。", error.Message);
            Assert.Equal(-1, blocked.Player.LastShanshenbuTriggerAtSeconds);
            Assert.Equal(0, blocked.Player.BuffStacks(CombatTraitRules.YixingBuffId));
            var inbox = owner.World.GetEntity(blocked.Player.EntityId)!.GetComponent<CombatPostActionInboxComponent>()!;
            Assert.Null(inbox.Dodge);
        });
    }

    private static CombatEncounterComponent MountPve(YuoWorld world, CombatEncounterState state)
    {
        var host = new YuoEntity(world).AddComponent<CombatEncounterComponent>();
        host.State = state;
        foreach (var unit in state.PlayerAllies.Concat(state.Enemies))
        {
            var entity = new YuoEntity(world);
            entity.AddComponent<CombatantComponent>().State = unit;
            CombatTriggerSurface.Attach(entity, unit);
        }
        state.TriggerSink = new EcsCombatTriggerSink(host);
        CombatEventAdvanceSystem.StartPve(host);
        return host;
    }

    private static IReadOnlyList<CombatEvent> AdvancePve(CombatEncounterComponent host)
        => CombatEventAdvanceSystem.AdvanceTo(host.State, 1, host: host).Events;

    private static async Task InOwnedWorld(Action<YuoFiber> run)
    {
        using var owner = new EcsWorldShard(DuelTagFixture.Catalog, setWorldAsDefault: false);
        var work = owner.Fiber.CallAsync((fiber, _) =>
        {
            run(fiber);
            return ValueTask.FromResult(true);
        });
        await owner.Fiber.DrainMailboxAsync();
        await work;
    }

    [SystemOrder(1000)]
    internal sealed class CombatPostActionOrderProbe : YuoSystem<DuelActorComponent, CombatantComponent>,
        IOnHitTrigger, ICombatDodged
    {
        internal List<(Type Tag, double CooldownAt, double Stacks)>? Orders;

        public override void Run(DuelActorComponent actor, CombatantComponent unit)
        {
            if (Orders is null || !ReferenceEquals(unit.State, actor.ResolveBattle().Encounter.Player)) return;
            if (RunType == typeof(IOnHitTrigger)
                && !ReferenceEquals(unit.State, unit.Entity.GetComponent<CombatTriggerInboxComponent>()!.Trigger!.Context.Target)) return;
            Orders.Add((RunType, unit.State.LastShanshenbuTriggerAtSeconds, unit.State.BuffStacks(CombatTraitRules.YixingBuffId)));
        }
    }
}

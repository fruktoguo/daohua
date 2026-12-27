using DaoHua.Ecs;
using DaoHua.Ecs.Components;
using DaoHua.Ecs.Systems;
using Domain.Combat;
using Domain.Common;
using Domain.GameData;
using Domain.Player;
using Xunit;
using YuoCore.Ecs;

namespace Ecs.Tests;

[Collection("ECS telemetry")]
public sealed class CombatBuffWriteTagTests
{
    [Fact]
    public async Task SelectedDuelCommitsBothParalysisBuffsOnlyAfterBothActorsResolve()
    {
        var embedded = DuelTagFixture.Catalog;
        var catalog = new GameDataCatalog("同刻对照", "buff-write-duel", ActionCatalog.Default,
            duel: embedded.Duel with { MaxDuelSeconds = 3 });
        var stats = CombatantStats.Create(50_000, 10, 10, 10, accuracy: 1_000_000) with
        { SpellAttack = 100, MaxManapoints = 1_000 };
        var slot = new SkillSlot(embedded.Abilities["ability.tianlei-po"], 1, []);
        var left = DuelTagFixture.Make(1, stats, [slot]);
        var right = DuelTagFixture.Make(2, stats, [slot]);
        var from = DateTimeOffset.FromUnixTimeSeconds(1_800_000_000);
        using var runtime = new EcsGameRuntime(catalog, from);
        var owner = runtime.CreatePlayer(PlayerAggregate.Create(left.PlayerId, AccountId.New(), "同刻对照", from, catalog.Fingerprint));
        var fiber = runtime.GetFiber(owner);
        var world = runtime.GetWorld(owner);
        var consumer = Assert.Single(world.GetAllSystem.OfType<CombatGrantAbilityBuffSystem>());
        var actors = Assert.Single(world.GetAllSystem.OfType<BuffWriteDuelActorProbe>());
        var writes = Assert.Single(world.GetAllSystem.OfType<BuffWriteDuelCommitProbe>());
        await fiber.PostAsync(_ => consumer.Enabled = false);
        var error = await Assert.ThrowsAsync<InvalidOperationException>(() =>
            runtime.ResolveSelectedDuelAsync(owner, [left], [right], 42).AsTask());
        Assert.Contains(nameof(ICombatGrantAbilityBuff), error.Message);
        Assert.Empty(world.GetAllComponents<DuelBattleComponent>());
        await fiber.PostAsync(_ =>
        {
            consumer.Enabled = true;
            actors.Frames.Clear();
            writes.Frames.Clear();
        });

        var result = await runtime.ResolveSelectedDuelAsync(owner, [left], [right], 42);
        Assert.Equal(3, result.DurationSeconds);
        Assert.Equal([(0d, 0d), (0d, 0d)], actors.Frames);
        Assert.Equal(2, writes.Frames.Count);
        Assert.Equal(2, writes.Frames[0].At);
        Assert.Equal(2, writes.Frames[1].At);
        Assert.Equal(1, writes.Frames[0].A + writes.Frames[0].B);
        Assert.Equal((2d, 1d, 1d), writes.Frames[1]);
        Assert.Empty(world.GetAllComponents<DuelBattleComponent>());
    }
}

[SystemOrder(1000)]
internal sealed class BuffWriteDuelActorProbe : YuoSystem<DuelActorComponent>, IDuelResolveAction
{
    internal List<(double A, double B)> Frames { get; } = [];

    public override void Run(DuelActorComponent actor)
    {
        var state = actor.ResolveBattle().Encounter;
        if (state.ElapsedSeconds == 2)
            Frames.Add((state.SideA[0].BuffStacks("buff.mabi"), state.SideB[0].BuffStacks("buff.mabi")));
    }
}

[SystemOrder(1000)]
internal sealed class BuffWriteDuelCommitProbe : YuoSystem<DuelActorComponent, CombatBuffInboxComponent>, ICombatGrantAbilityBuff
{
    internal List<(double At, double A, double B)> Frames { get; } = [];

    public override void Run(DuelActorComponent actor, CombatBuffInboxComponent inbox)
    {
        if (inbox.Write.Buff is not { BuffId: "buff.mabi" }) return;
        Assert.Equal(inbox.Write.Target.EntityId, actor.Entity.ID);
        var state = actor.ResolveBattle().Encounter;
        Frames.Add((state.ElapsedSeconds, state.SideA[0].BuffStacks("buff.mabi"), state.SideB[0].BuffStacks("buff.mabi")));
    }
}

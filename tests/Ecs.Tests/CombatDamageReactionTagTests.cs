using DaoHua.Ecs;
using Domain.Combat;
using Domain.Common;
using Domain.Player;
using Xunit;

namespace Ecs.Tests;

[Collection("ECS telemetry")]
public sealed class CombatDamageReactionTagTests
{
    [Fact]
    public async Task RealDuelRequiresBothCommittedDamageAndBurnConsumers()
    {
        var start = DateTimeOffset.FromUnixTimeSeconds(1_800_000_000);
        var catalog = DuelTagFixture.Catalog;
        var baseStats = CombatantStats.Create(50_000, 40, 0, 1, accuracy: 1_000_000);
        var left = DuelTagFixture.Make(101, baseStats with { Traits = [CombatTraitRules.HuoshenTraitId, CombatTraitRules.RanhunTraitId] });
        var right = DuelTagFixture.Make(102, baseStats with { Traits = [CombatTraitRules.XuyiTraitId] });
        using var runtime = new EcsGameRuntime(catalog, start);
        var owner = runtime.CreatePlayer(PlayerAggregate.Create(left.PlayerId, AccountId.New(), "派发回归", start, catalog.Fingerprint));
        var world = runtime.GetWorld(owner);
        var burn = Assert.Single(world.GetAllSystem.OfType<CombatStackBuffSystem>());
        var xuyi = Assert.Single(world.GetAllSystem.OfType<CombatXuyiDamageTakenSystem>());

        var baseline = await runtime.ResolveSelectedDuelAsync(owner, [left], [right], 7);
        Assert.Contains(CombatTraitRules.RanhunBuffId, baseline.InitiatorRecord!.Defs!);
        burn.Enabled = false;
        var lacksBurn = await Assert.ThrowsAsync<InvalidOperationException>(() =>
            runtime.ResolveSelectedDuelAsync(owner, [left], [right], 7).AsTask());
        Assert.Equal("战斗 Buff Tag ICombatStackBuff 未被消费。", lacksBurn.Message);
        burn.Enabled = true;
        xuyi.Enabled = false;
        var lacksXuyi = await Assert.ThrowsAsync<InvalidOperationException>(() =>
            runtime.ResolveSelectedDuelAsync(owner, [left], [right], 7).AsTask());
        Assert.Equal("承伤结算 Tag 未被消费：CombatXuyiDamageTakenSystem。", lacksXuyi.Message);
        xuyi.Enabled = true;
        var replay = await runtime.ResolveSelectedDuelAsync(owner, [left], [right], 7);
        Assert.Equal(DuelTagFixture.Fingerprint(baseline), DuelTagFixture.Fingerprint(replay));
    }
}

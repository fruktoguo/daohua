using DaoHua.Ecs;
using Domain.Combat;
using Domain.Common;
using Domain.GameData;
using Domain.Persistence;
using Domain.Player;
using Xunit;

namespace Ecs.Tests;

public sealed class RegenCarryCheckpointTests
{
    private static readonly DateTimeOffset Start = DateTimeOffset.UnixEpoch.AddYears(56);

    /// <summary>以真实增量覆盖原档；无论采集还是空队休整，4 秒后重连都须在下一秒恰好结算一跳。</summary>
    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task CheckpointPlusOneSecondMatchesContinuousFiveSeconds(bool gathering)
    {
        var data = GameDataCatalog.LoadEmbedded();
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "回复余量", Start, data.Fingerprint);
        player.SkipTutorial();
        player.SetPresence(PresenceState.Offline, Start);
        if (gathering)
        {
            player.TravelTo("node.rock-beach");
            player.Enqueue(new(new ActionId("explore.mine-dark-iron"), -1), Start, data.Actions);
        }
        PlayerAttributeResolver.Apply(player, data);
        player.Resources.Hitpoints = player.Resources.MaxHitpoints / 2;
        player.Resources.Manapoints = player.Resources.MaxManapoints / 2;
        var initial = player.ExportState();
        var id = player.PlayerId.Value;
        var sections = SectionCodec.EncodeAggregateFull(initial, Start).ToDictionary(w => w.SectionKind, Stored);
        var bundle = new PlayerStateBundle(new PlayerIdentity(id, initial.AccountId.Value, initial.DisplayName, Start),
            new PlayerStateHead(id, initial.StateVersion, SectionCodec.CurrentSchemaVersion, Start, data.Fingerprint,
                SectionCodec.ComputeHeadChecksum(sections.Values), Start), sections, []);
        var checkpoint = Start.AddSeconds(4);
        var target = Start.AddSeconds(5);

        using var continuous = new EcsGameRuntime(data, Start);
        continuous.CreatePlayer(initial);
        await continuous.RunPlayerOnceAsync(id, target);
        var expected = continuous.ExportSnapshot(id).State.Combat;
        Assert.True(expected.Hitpoints > initial.Combat.Hitpoints);

        using var engine = new DeterministicCatchUpEngine(data);
        var batch = await engine.AdvanceAsync(bundle, [], checkpoint, checkpoint);
        foreach (var write in batch.Sections) sections[write.SectionKind] = Stored(write);
        var saved = SectionCodec.DecodeAggregate(bundle with
        {
            Head = bundle.Head with { StateVersion = batch.TargetStateVersion, LastSimulatedAt = batch.LastSimulatedAt,
                Checksum = SectionCodec.ComputeHeadChecksum(sections.Values) }
        });
        Assert.Equal(4, saved.Combat.RegenCarrySeconds);
        using var resumed = new EcsGameRuntime(data, checkpoint);
        resumed.CreatePlayer(saved);
        await resumed.RunPlayerOnceAsync(id, target);
        var actual = resumed.ExportSnapshot(id).State.Combat;
        Assert.Equal(expected.Hitpoints, actual.Hitpoints);
        Assert.Equal(expected.Manapoints, actual.Manapoints);
        Assert.Equal(expected.RegenCarrySeconds, actual.RegenCarrySeconds);
    }

    /// <summary>满资源采集跨过回复点时，即使余额不变，增量也要覆盖旧档的四秒余量。</summary>
    [Fact]
    public async Task GatheringAtFullHealthMarksCarryResetWithoutHealing()
    {
        var data = GameDataCatalog.LoadEmbedded();
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "余量归零", Start, data.Fingerprint);
        player.SkipTutorial();
        player.TravelTo("node.rock-beach");
        player.Enqueue(new(new ActionId("explore.mine-dark-iron"), -1), Start, data.Actions);
        PlayerAttributeResolver.Apply(player, data);
        player.Resources.Hitpoints = player.Resources.MaxHitpoints;
        player.Resources.Manapoints = player.Resources.MaxManapoints;
        player.Resources.RegenCarrySeconds = 4;

        using var runtime = new EcsGameRuntime(data, Start);
        var id = runtime.CreatePlayer(player.ExportState());
        runtime.AcknowledgeDirtySections(id, Enum.GetValues<PlayerSectionKind>());
        await runtime.RunPlayerOnceAsync(id, Start.AddSeconds(1));
        var combat = runtime.ExportSnapshot(id).State.Combat;
        Assert.Equal(player.Resources.Hitpoints, combat.Hitpoints);
        Assert.Equal(player.Resources.Manapoints, combat.Manapoints);
        Assert.Equal(0, combat.RegenCarrySeconds);
        Assert.Contains(PlayerSectionKind.Combat, runtime.GetDirtySections(id));
    }

    private static StoredSection Stored(SectionWrite write) => new(write.PlayerId, write.SectionKind,
        write.StateVersion, write.SchemaVersion, write.Codec, write.Payload.ToArray(), write.RawBytes, write.Checksum, write.UpdatedAt);
}

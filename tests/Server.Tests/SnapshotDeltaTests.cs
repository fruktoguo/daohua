using Domain.Common;
using Domain.GameData;
using Domain.Player;
using Protocol;
using Server.Clean;
using Xunit;

namespace Server.Tests;

public sealed class SnapshotDeltaTests
{
    [Fact]
    public void WalletDelta_TracksVersionsAndVariantsWithoutMutatingTheEnqueuedBaseline()
    {
        var id = Guid.NewGuid();
        var catalog = GameDataCatalog.BuiltIn;
        var state = PlayerAggregate.Create(new PlayerId(id), new AccountId(id), "测试", DateTimeOffset.UnixEpoch,
            catalog.Fingerprint).ExportState();
        var runtime = new PlayerRuntimeSnapshot(id, id.ToString("D"), state.DisplayName, 1, state.LastSimulatedAt,
            state, 0, [new(id, "a", "", 3, 1), new(id, "a", "2", 7, 2)]);
        var full = ProtocolSnapshotMapper.ToSnapshot(runtime, catalog.Fingerprint, catalog);
        var checksums = full.Sections.ToDictionary(s => s.Section, s => s.Checksum);
        IReadOnlyList<AssetBalanceDto> baseline = full.Assets;

        IReadOnlyList<AssetBalanceDto>? Advance(params AssetBalanceRecord[] assets)
        {
            var delta = ProtocolSnapshotMapper.BuildDelta(runtime with { Assets = assets }, catalog.Fingerprint,
                catalog, null, checksums, baseline, out _, out var next);
            baseline = next;
            return delta.ChangedAssets;
        }

        var a = runtime.Assets[0];
        var enhanced = runtime.Assets[1];
        Assert.Null(Advance(a, enhanced));
        Assert.Same(full.Assets, baseline);
        Assert.Null(Advance(a with { Version = 5 }, enhanced));
        Assert.Equal(5, baseline[0].Version);
        Assert.Equal(1, full.Assets[0].Version);
        Assert.Equal(new AssetBalanceDto("a", "2", 4, 3),
            Assert.Single(Advance(a with { Version = 5 }, enhanced with { Quantity = 4, Version = 3 })!));
        Assert.Equal(7, full.Assets[1].Quantity);

        // 键总数不变，但普通品种消失，强化品种前移并新增另一品种。
        var b = new AssetBalanceRecord(id, "b", "", 8, 1);
        var changed = Advance(enhanced with { Quantity = 4, Version = 3 }, b);
        Assert.Equal([new AssetBalanceDto("b", null, 8, 1), new AssetBalanceDto("a", null, 0, 5)], changed);
        Assert.Equal(new AssetBalanceDto("a", "2", 0, 3), Assert.Single(Advance(b)!));
        Assert.Equal(new AssetBalanceDto("b", null, 0, 1), Assert.Single(Advance()!));
        Assert.Null(Advance());
    }
}

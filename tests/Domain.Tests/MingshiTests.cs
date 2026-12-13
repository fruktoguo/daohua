using Domain.Common;
using Domain.GameData;
using Domain.Persistence;
using Domain.Player;
using Domain.World;
using Xunit;

namespace Domain.Tests;

/// <summary>
/// 命石道具配表、纯领域规则与多槽位持久化契约回归测试（TASK-20261207-06）。
/// </summary>
public sealed class MingshiTests
{
    private static readonly DateTimeOffset Epoch = new(2026, 12, 7, 16, 0, 0, TimeSpan.Zero);
    private static readonly GameDataCatalog Catalog = GameDataCatalog.LoadEmbedded();

    [Fact]
    public void Catalog_ContainsMingshiItemAndTalismanRecipeWithoutArbitrage()
    {
        Assert.True(Catalog.RawItems.TryGetValue(MingshiRules.ItemId, out var rawItem), "缺少 item.mingshi 配表。");
        Assert.Equal("命石", rawItem.GetProperty("name").GetString());
        Assert.Equal("special", rawItem.GetProperty("category").GetString());
        Assert.True(rawItem.GetProperty("isTradable").GetBoolean());
        var sellPrice = rawItem.GetProperty("sellPrice").GetDouble();

        Assert.True(Catalog.Actions.TryGet(new ActionId("talisman.draw-mingshi"), out var recipe), "缺少 talisman.draw-mingshi 制符配方。");
        Assert.Equal("talisman", recipe.Technique);
        Assert.Contains(recipe.Yields, y => y.Kind == ActionYieldKind.Item && y.Item == new ItemId(MingshiRules.ItemId));

        // 防经济套利：成品系统回收价必须严格低于原料回收价之和。
        var inputSellValue = recipe.Inputs.Sum(pair =>
            Catalog.RawItems[pair.Key.Value].GetProperty("sellPrice").GetDouble() * pair.Value);
        Assert.True(sellPrice > 0 && sellPrice < inputSellValue,
            $"命石回收价 {sellPrice} 必须小于原料总回收价 {inputSellValue}。");
    }

    [Fact]
    public void PlayerAggregate_InscribeEnforcesSlotLimitAndSupportsMultiSlotExpansion()
    {
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "命石测试", Epoch, Catalog.Fingerprint);

        // 默认 1 槽位只开放 slotIndex = 0，重复刻印可覆盖。
        var first = player.SetTeleportAnchor(0, "node.yunxi-village", Epoch);
        Assert.Equal(0, first.SlotIndex);
        Assert.Equal("node.yunxi-village", first.NodeId);

        var updated = player.SetTeleportAnchor(0, "node.cloud-gate", Epoch.AddSeconds(10));
        Assert.Single(player.World.TeleportAnchors);
        Assert.Equal("node.cloud-gate", updated.NodeId);

        // 超出当前开放槽位或非法槽位直接拒绝。
        Assert.Throws<DomainException>(() => player.SetTeleportAnchor(1, "node.yunxi-village", Epoch));
        Assert.Throws<DomainException>(() => player.SetTeleportAnchor(-1, "node.yunxi-village", Epoch));

        // 宗门动态驻地禁止刻印。
        var residenceNodeId = ZongmenRules.ResidenceNodeId(Guid.NewGuid());
        Assert.Throws<DomainException>(() => player.SetTeleportAnchor(0, residenceNodeId, Epoch));

        // 未来开放多槽位（例如 3 槽）时可直接按 slotIndex 升序并存并完整往返持久化。
        player.SetTeleportAnchor(2, "node.herb-valley", Epoch.AddSeconds(20), unlockedSlots: 3, label: "采药点");
        player.SetTeleportAnchor(1, "node.shuyu-brook", Epoch.AddSeconds(30), unlockedSlots: 3);
        Assert.Equal([0, 1, 2], player.World.TeleportAnchors.Select(a => a.SlotIndex).ToArray());
        Assert.True(player.TryGetTeleportAnchor(2, out var slot2));
        Assert.Equal("采药点", slot2.Label);

        // 记录传送冷却并验证 SectionCodec 往返编解码一致性。
        var cooldownUntil = player.MarkMingshiTeleportUsed(Epoch.AddSeconds(40));
        Assert.Equal(MingshiRules.TeleportCooldownSeconds,
            MingshiRules.ResolveCooldownRemainingSeconds(cooldownUntil, Epoch.AddSeconds(40)), 6);
        Assert.Equal(0d,
            MingshiRules.ResolveCooldownRemainingSeconds(cooldownUntil, Epoch.AddSeconds(40 + MingshiRules.TeleportCooldownSeconds)), 6);

        var exported = player.ExportState();
        var writes = SectionCodec.EncodeAggregateFull(exported, Epoch);
        var worldWrite = writes.Single(w => w.SectionKind == PlayerSectionKinds.World);
        var storedWorld = new StoredSection(
            worldWrite.PlayerId, worldWrite.SectionKind, worldWrite.StateVersion,
            worldWrite.SchemaVersion, worldWrite.Codec, worldWrite.Payload.ToArray(),
            worldWrite.RawBytes, worldWrite.Checksum, worldWrite.UpdatedAt);
        var decodedWorld = SectionCodec.Decode<PlayerWorldStateDocument>(storedWorld);

        Assert.NotNull(decodedWorld.TeleportAnchors);
        Assert.Equal(3, decodedWorld.TeleportAnchors!.Count);
        Assert.Equal("node.herb-valley", decodedWorld.TeleportAnchors[2].NodeId);
        Assert.Equal("采药点", decodedWorld.TeleportAnchors[2].Label);
        Assert.Equal(cooldownUntil, decodedWorld.MingshiTeleportCooldownUntilUnixSeconds, 6);

        var restored = PlayerAggregate.Restore(exported with { World = decodedWorld });
        Assert.Equal(3, restored.World.TeleportAnchors.Count);
        Assert.Equal(cooldownUntil, restored.World.MingshiTeleportCooldownUntilUnixSeconds, 6);
    }

    [Fact]
    public void LegacyWorldDocumentWithoutTeleportFields_DeserializesCleanlyWithDefaults()
    {
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "旧档兼容", Epoch, Catalog.Fingerprint);
        var exported = player.ExportState();
        var legacyWorld = exported.World with { TeleportAnchors = null, MingshiTeleportCooldownUntilUnixSeconds = 0 };
        var restored = PlayerAggregate.Restore(exported with { World = legacyWorld });

        Assert.Empty(restored.World.TeleportAnchors);
        Assert.Equal(0d, restored.World.MingshiTeleportCooldownUntilUnixSeconds);
    }

    [Fact]
    public void RestoreFrom_PreservesTeleportAnchorsAndCooldown_AndPartyMemberApplyDoesNotClampResources()
    {
        Assert.True(SectionCodec.CurrentSchemaVersion >= 60);

        var source = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "源状态", Epoch, Catalog.Fingerprint);
        source.SetTeleportAnchor(0, "node.yunxi-village", Epoch, unlockedSlots: 2, label: "云溪锚点");
        source.SetTeleportAnchor(1, "node.cloud-gate", Epoch.AddSeconds(5), unlockedSlots: 2, label: "山门锚点");
        source.World.MingshiTeleportCooldownUntilUnixSeconds = Epoch.AddSeconds(310).ToUnixTimeMilliseconds() / 1000d;

        var target = PlayerAggregate.Create(source.PlayerId, source.AccountId, "回滚目标", Epoch, Catalog.Fingerprint);
        target.RestoreFrom(source.ExportState());

        Assert.Equal(2, target.World.TeleportAnchors.Count);
        Assert.Equal("node.yunxi-village", target.World.TeleportAnchors[0].NodeId);
        Assert.Equal("云溪锚点", target.World.TeleportAnchors[0].Label);
        Assert.Equal("node.cloud-gate", target.World.TeleportAnchors[1].NodeId);
        Assert.Equal(
            source.World.MingshiTeleportCooldownUntilUnixSeconds,
            target.World.MingshiTeleportCooldownUntilUnixSeconds,
            6);

        // 组队参与期间切换生活/无装备预设：PlayerAttributeResolver.Apply 仅刷新展示面板上限，严禁把权威会话血蓝夹低
        var partyMember = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "组队成员", Epoch, Catalog.Fingerprint);
        partyMember.Progression.RealmLevel = 25;
        PlayerAttributeResolver.Apply(partyMember, Catalog);
        var boostedHp = partyMember.Resources.MaxHitpoints + 5000d;
        var boostedMp = partyMember.Resources.MaxManapoints + 2000d;
        partyMember.Resources.MaxHitpoints = boostedHp;
        partyMember.Resources.Hitpoints = boostedHp;
        partyMember.Resources.MaxManapoints = boostedMp;
        partyMember.Resources.Manapoints = boostedMp;

        var huntAction = Catalog.Actions.All.First(a => a.ExecutionKind == ActionExecutionKind.CombatEncounter);
        var queued = partyMember.Enqueue(new ActionIntent(huntAction.Id, -1), Epoch, Catalog.Actions);
        queued.Participation = new ActionParticipationBinding(
            "session.test-party",
            double.PositiveInfinity,
            1);

        PlayerAttributeResolver.Apply(partyMember, Catalog);
        Assert.True(partyMember.Resources.MaxHitpoints < boostedHp);
        Assert.Equal(boostedHp, partyMember.Resources.Hitpoints, 6);
        Assert.Equal(boostedMp, partyMember.Resources.Manapoints, 6);
    }
}

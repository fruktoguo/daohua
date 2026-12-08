using System.Text.Json;
using Domain.Common;
using Domain.Economy;
using Domain.GameData;
using Domain.Player;
using Server.Clean;
using Xunit;

namespace Server.Tests;

/// <summary>技艺工具穿戴要求：境界等级与对应技艺等级任一达标即可（总纲 §20 技艺工具）。</summary>
public sealed class ToolEquipmentRequirementTests
{
    private const string Hoe = "equipment.tool-pine-hoe"; // tool-gathering，level 18

    private static readonly GameDataCatalog Data = GameDataCatalog.LoadEmbedded();

    private static double ExperienceForLevel(int level)
        => Data.RealmProgression!.DiscountedExpToNext.Take(level).Sum();

    /// <summary>境界不足且技艺未达标时不能穿戴。</summary>
    [Fact]
    public void BothTooLowRejected()
    {
        Assert.False(CraftingRecipeRules.MeetsEquipmentRequirement(Hoe, 1,
            new Dictionary<string, double> { [TechniqueCatalog.Gathering] = ExperienceForLevel(17) }, Data, out var required));
        Assert.Equal(18, required);
    }

    /// <summary>境界不足但对应技艺达标即可穿戴。</summary>
    [Fact]
    public void TechniqueLevelAloneSuffices()
    {
        Assert.True(CraftingRecipeRules.MeetsEquipmentRequirement(Hoe, 1,
            new Dictionary<string, double> { [TechniqueCatalog.Gathering] = ExperienceForLevel(18) }, Data, out _));
    }

    /// <summary>境界达标即可穿戴，无需技艺经验。</summary>
    [Fact]
    public void RealmLevelAloneSuffices()
        => Assert.True(CraftingRecipeRules.MeetsEquipmentRequirement(Hoe, 18, null, Data, out _));

    /// <summary>其他技艺的等级不能顶替本工具所绑定的技艺。</summary>
    [Fact]
    public void OtherTechniqueDoesNotCount()
    {
        Assert.False(CraftingRecipeRules.MeetsEquipmentRequirement(Hoe, 1,
            new Dictionary<string, double> { [TechniqueCatalog.Mining] = ExperienceForLevel(30) }, Data, out _));
    }

    /// <summary>非工具装备不享受技艺放行，仍只看境界。</summary>
    [Fact]
    public void NonToolEquipmentIgnoresTechnique()
    {
        var (id, _) = Data.RawEquipments
            .Select(pair => (pair.Key, Level: CraftingRecipeRules.ResolveEquipmentRequiredLevel(pair.Key, Data.RawEquipments)))
            .First(item => item.Level > 1 && CraftingRecipeRules.ResolveEquipmentTechnique(item.Key, Data.RawEquipments) is null);
        var techniques = TechniqueCatalog.All.ToDictionary(name => name, _ => ExperienceForLevel(30));
        Assert.False(CraftingRecipeRules.MeetsEquipmentRequirement(id, 1, techniques, Data, out _));
    }

    /// <summary>已穿戴低强化装备豁免时按 (ItemId, EnhancementLevel) 精确匹配，严禁借 +0 已穿戴件免检替换高阶未达标同 ID +3 变体。</summary>
    [Fact]
    public void LoadoutCommand_CurrentlyEquippedExemption_RequiresExactEnhancementVariantMatch()
    {
        var playerId = PlayerId.New();
        var player = PlayerAggregate.Create(playerId, AccountId.New(), "强化豁免测试", DateTimeOffset.UnixEpoch, Data.Fingerprint);
        const string highSword = "equipment.xuantie-sword"; // 需境界高于 1 级
        player.ReplaceCombatSlots([], [new PlayerEquipmentSlot(highSword, 0)]);

        var wallet = new AssetWallet(playerId);
        wallet.Restore(
        [
            new AssetBalance(playerId, new AssetKey(new ItemId(highSword)), 1, 1),
            new AssetBalance(playerId, new AssetKey(new ItemId(highSword), "+3"), 1, 1),
        ]);

        // 保留原 +0 已穿戴变体：允许豁免保留。
        var keepZeroPayload = JsonSerializer.SerializeToElement(new
        {
            equipment = new[] { new { itemId = highSword, enhancementLevel = 0 } },
            abilitySlots = Array.Empty<object>(),
        });
        LoadoutCommand.Apply(keepZeroPayload, player, wallet, Data);
        Assert.Contains(player.Loadout.Equipment, e => e.ItemId == highSword && (int)e.EnhancementLevel == 0);

        // 试图偷换为同 ID 的 +3 强化变体：必须触发境界校验拦截。
        var swapPlusThreePayload = JsonSerializer.SerializeToElement(new
        {
            equipment = new[] { new { itemId = highSword, enhancementLevel = 3 } },
            abilitySlots = Array.Empty<object>(),
        });
        var ex = Assert.Throws<DomainException>(() => LoadoutCommand.Apply(swapPlusThreePayload, player, wallet, Data));
        Assert.Equal(DomainErrorCode.InvalidArgument, ex.Code);
    }
}

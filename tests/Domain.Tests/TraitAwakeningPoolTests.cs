using Domain.Combat;
using Xunit;

namespace Domain.Tests;

public sealed class TraitAwakeningPoolTests
{
    [Fact]
    public void RegisteredTraitsRequireBothKindsOfTagsAndTaggedPoolsCoverFullCatalog()
    {
        var traits = CombatTraitRules.AllTraits.Values;
        Assert.Equal(["physical", "spell", "survival", "qimen", "mishu", "technique"], CombatTraitRules.MainTagIds);
        foreach (var trait in traits)
        {
            Assert.NotEmpty(trait.MainTagIds);
            Assert.NotEmpty(trait.SecondaryTagIds);
            Assert.All(trait.MainTagIds, tag => Assert.Contains(tag, CombatTraitRules.MainTagIds));
            Assert.All(trait.SecondaryTagIds, tag => Assert.False(string.IsNullOrWhiteSpace(CombatTraitRules.SecondaryTagNames[tag])));
        }

        var active = traits.SelectMany(trait => trait.MainTagIds).Distinct().ToArray();
        var all = CombatTraitRules.ResolveAwakeningPool([])!;
        Assert.NotEmpty(all);
        Assert.Equal(CombatTraitRules.AllTraits.Keys.Order(), all.Order());
        Assert.Equal(all, CombatTraitRules.ResolveAwakeningPool(active));
        foreach (var tag in CombatTraitRules.MainTagIds.Except(active))
            Assert.Null(CombatTraitRules.ResolveAwakeningPool([tag]));
    }

    [Fact]
    public void MultipleMainTagsUseUnionWithoutGivingSharedTraitsExtraWeight()
    {
        var pool = CombatTraitRules.ResolveAwakeningPool(["physical", "spell"])!;
        var expected = CombatTraitRules.ResolveAwakeningPool(["physical"])!
            .Union(CombatTraitRules.ResolveAwakeningPool(["spell"])!, StringComparer.Ordinal).Order();
        Assert.Equal(expected, pool.Order());
        Assert.Single(pool, id => id == "trait.tianshekuanggu");
        Assert.Single(pool, id => id == "trait.ningshenfayan");
        Assert.Equal(pool, CombatTraitRules.ResolveAwakeningPool(["spell", "physical"]));
        Assert.Null(CombatTraitRules.ResolveAwakeningPool(["physical", "physical"]));
        Assert.Null(CombatTraitRules.ResolveAwakeningPool(["physical", "physical-attack"]));
    }
}

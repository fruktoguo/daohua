using Domain.Market;

namespace Domain.Tests;

public sealed class AuctionRulesTests
{
    [Fact]
    public void DurationMustStayWithinConfiguredWindow()
    {
        Assert.Equal(12, AuctionRules.NormalizeDurationHours(12));
        Assert.Throws<Domain.Common.DomainException>(() => AuctionRules.NormalizeDurationHours(0));
        Assert.Throws<Domain.Common.DomainException>(() => AuctionRules.NormalizeDurationHours(49));
    }

    [Fact]
    public void SellerReceivesNinetySevenPercentAfterSettlementFee()
    {
        Assert.Equal(970, AuctionRules.SellerProceeds(1000));
        Assert.Equal(97, AuctionRules.SellerProceeds(100));
    }

    [Theory]
    [InlineData(1, 2)]
    [InlineData(100, 105)]
    [InlineData(18499, 19000)]
    [InlineData(29500, 30000)]
    [InlineData(30000, 31000)]
    [InlineData(50000, 52000)]
    public void NextBidUsesMarketGrid(double current, double next)
        => Assert.Equal(next, AuctionRules.NextBid(current));

    [Fact]
    public void OnlyOpeningPriceMayBeOffGrid()
    {
        Assert.True(AuctionRules.IsValidBid(18499, 18499, true));
        Assert.False(AuctionRules.IsValidBid(18501, 18499, true));
        Assert.False(AuctionRules.IsValidBid(19001, 19000, false));
    }
}

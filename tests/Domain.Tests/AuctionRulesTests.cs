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

    [Fact]
    public void NextBidMustIncreaseByOneSpiritStone()
        => Assert.Equal(101, AuctionRules.NextBid(100));
}

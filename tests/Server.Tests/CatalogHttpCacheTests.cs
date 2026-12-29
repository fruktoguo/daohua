using System.Text;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using Protocol;
using Server.Clean;
using Xunit;

namespace Server.Tests;

/// <summary>验证只读缓存端点（配表、版本探针、全表行情统计）复用的弱 ETag 条件响应协商。</summary>
public sealed class CatalogHttpCacheTests
{
    [Fact]
    public async Task PrivateMarketPolling_UsesActualDepthAndRows_NotVersionOnly_AndSkipsTinyBodies()
    {
        await using var services = new ServiceCollection().AddLogging().BuildServiceProvider();
        async Task<HttpResponse> Poll<T>(T data, string? tag = null)
        {
            var context = new DefaultHttpContext { RequestServices = services };
            if (tag is not null) context.Request.Headers.IfNoneMatch = tag;
            context.Response.Body = new MemoryStream();
            await CatalogHttpCache.WritePrivatePollingJson(context, data).ExecuteAsync(context);
            Assert.Equal("private, no-store", context.Response.Headers.CacheControl.ToString());
            return context.Response;
        }

        var asks = Enumerable.Range(1, 10).Select(i => new MarketLevelDto(i, i + 2, i)).ToArray();
        var book = new MarketBookDto("item.a", null, asks, [], 2);
        var first = await Poll(book);
        var tag = first.Headers.ETag.ToString();
        Assert.NotEmpty(tag);
        var json = Encoding.UTF8.GetString(((MemoryStream)first.Body).ToArray());
        Assert.DoesNotContain("capturedAt", json);
        Assert.Contains("\"variant\":null", json);
        var unchanged = await Poll(book with { Asks = asks.ToArray() }, tag);
        Assert.Equal(304, unchanged.StatusCode);
        Assert.Equal(0, unchanged.Body.Length);
        Assert.Equal(200, (await Poll(book with { Asks = asks[..7] }, tag)).StatusCode);
        Assert.Equal(200, (await Poll(book with { Asks = [asks[0] with { Quantity = 10 }, .. asks[1..]] }, tag)).StatusCode);
        Assert.Equal(200, (await Poll(book with { Version = 3 }, tag)).StatusCode);
        var summary = Enumerable.Range(1, 8).Select(i => new MarketVariantSummaryDto($"+{i}", i, null));
        var variants = await Poll(summary);
        Assert.DoesNotContain("assetId", Encoding.UTF8.GetString(((MemoryStream)variants.Body).ToArray()));
        Assert.Equal(304, (await Poll(summary, variants.Headers.ETag.ToString())).StatusCode);
        var order = new MarketOrderDto(Guid.NewGuid().ToString(), Guid.NewGuid().ToString(), "item.a", null,
            "sell", 4, 3, 3, "active", 3, DateTimeOffset.UtcNow, null);
        var orders = await Poll(new[] { order });
        var orderTag = orders.Headers.ETag.ToString();
        Assert.Equal(304, (await Poll(new[] { order }, orderTag)).StatusCode);
        Assert.Equal(200, (await Poll(new[] { order with { RemainingQuantity = 1 } }, orderTag)).StatusCode);
        var empty = await Poll(Array.Empty<MarketOrderDto>(), orderTag);
        Assert.Equal(200, empty.StatusCode);
        Assert.Equal(2, empty.Body.Length);
        Assert.False(empty.Headers.ContainsKey("ETag"));
    }

    [Fact]
    public async Task WriteConditionalJson_Returns200OnMiss_And304OnMatchingWeakOrStrongIfNoneMatch()
    {
        var services = new ServiceCollection().AddLogging().BuildServiceProvider();
        var body = Encoding.UTF8.GetBytes("[{\"assetId\":\"item.ningxue-grass\"}]");
        var tag = CatalogHttpCache.ComputeWeakETag(body);

        var missContext = new DefaultHttpContext { RequestServices = services };
        missContext.Response.Body = new MemoryStream();
        await CatalogHttpCache.WriteConditionalJson(missContext, tag, body, "private, no-cache").ExecuteAsync(missContext);
        Assert.Equal(StatusCodes.Status200OK, missContext.Response.StatusCode);
        Assert.Equal(tag.ToString(), missContext.Response.Headers.ETag.ToString());
        Assert.Equal(body.Length, missContext.Response.Body.Length);

        var hitContext = new DefaultHttpContext { RequestServices = services };
        hitContext.Request.Headers.IfNoneMatch = tag.ToString();
        hitContext.Response.Body = new MemoryStream();
        await CatalogHttpCache.WriteConditionalJson(hitContext, tag, body, "private, no-cache").ExecuteAsync(hitContext);
        Assert.Equal(StatusCodes.Status304NotModified, hitContext.Response.StatusCode);
        Assert.Equal(0, hitContext.Response.Body.Length);
    }
}

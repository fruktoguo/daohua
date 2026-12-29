using System.Text;
using System.Text.Json;
using Domain.GameData;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Protocol;
using Server.Clean;
using Xunit;

namespace Server.Tests;

/// <summary>验证只读缓存端点（配表、版本探针、全表行情统计）复用的弱 ETag 条件响应协商。</summary>
public sealed class CatalogHttpCacheTests
{
    [Fact]
    public async Task PrivatePolling_UsesTheSameUtf8BodyAndEscapingAsHttpJson()
    {
        var value = string.Concat(Enumerable.Repeat("云溪村\n道友😀<>&\"\\\u2028\u2029\0</script>", 12));
        var data = new { DisplayName = value };
        foreach (var explicitOptions in new[] { false, true })
        {
            var services = new ServiceCollection();
            services.AddSingleton<ILoggerFactory>(Microsoft.Extensions.Logging.Abstractions.NullLoggerFactory.Instance);
            if (explicitOptions)
                services.ConfigureHttpJsonOptions(options => options.SerializerOptions.Encoder = System.Text.Encodings.Web.JavaScriptEncoder.Default);
            await using var provider = services.BuildServiceProvider();
            DefaultHttpContext Context() => new() { RequestServices = provider, Response = { Body = new MemoryStream() } };
            var regular = Context();
            await Results.Ok(data).ExecuteAsync(regular);
            var polling = Context();
            await CatalogHttpCache.WritePrivatePollingJson(polling, data).ExecuteAsync(polling);
            var body = ((MemoryStream)polling.Response.Body).ToArray();
            Assert.Equal(((MemoryStream)regular.Response.Body).ToArray(), body);
            Assert.Equal("application/json; charset=utf-8", polling.Response.ContentType);
            Assert.Equal("private, no-store", polling.Response.Headers.CacheControl.ToString());
            Assert.Equal("Accept-Encoding", polling.Response.Headers.Vary.ToString());
            Assert.Equal(CatalogHttpCache.ComputeWeakETag(body).ToString(), polling.Response.Headers.ETag.ToString());
            using var parsed = JsonDocument.Parse(body);
            Assert.Equal(value, parsed.RootElement.GetProperty("displayName").GetString());
            Assert.Equal(!explicitOptions, Encoding.UTF8.GetString(body).Contains("云溪村", StringComparison.Ordinal));
        }
    }

    [Fact]
    public async Task StartupCatalog_ServesOneConsistentBatchAndItsExactSections_WhileTraitsStayLazy()
    {
        var builder = WebApplication.CreateBuilder();
        builder.WebHost.UseUrls("http://127.0.0.1:0");
        builder.Logging.ClearProviders();
        var data = GameDataCatalog.LoadEmbedded();
        builder.Services.AddSingleton(data);
        await using var app = builder.Build();
        var routes = app.MapGroup("/api/v1/catalog");
        int maps = 0, items = 0, traits = 0;
        var startup = new CatalogHttpCache.StartupCatalog(routes);
        startup.Add("maps", _ => new[] { new { id = Interlocked.Increment(ref maps), name = "山门" } });
        // 迫使缓冲区在写入前一分表后扩容。
        startup.Add("items", _ => new[] { new { id = Interlocked.Increment(ref items), text = new string('a', 128 * 1024) } });
        startup.MapEndpoints();
        routes.MapCatalogGet("/traits", _ => Interlocked.Increment(ref traits));
        await app.StartAsync();
        using var client = new HttpClient { BaseAddress = new Uri(app.Urls.Single() + "/api/v1/catalog/") };

        async Task<string> ReadAsync(string name)
        {
            using var response = await client.GetAsync(name);
            response.EnsureSuccessStatusCode();
            var body = await response.Content.ReadAsByteArrayAsync();
            var tag = CatalogHttpCache.ComputeWeakETag(body).ToString();
            Assert.Equal(tag, response.Headers.ETag!.ToString());
            Assert.Equal(data.Fingerprint, Assert.Single(response.Headers.GetValues(CatalogHttpCache.FingerprintHeader)));
            using var request = new HttpRequestMessage(HttpMethod.Get, name);
            request.Headers.IfNoneMatch.Add(response.Headers.ETag);
            using var hit = await client.SendAsync(request);
            Assert.Equal(304, (int)hit.StatusCode);
            Assert.Empty(await hit.Content.ReadAsByteArrayAsync());
            Assert.Equal(data.Fingerprint, Assert.Single(hit.Headers.GetValues(CatalogHttpCache.FingerprintHeader)));
            if (name is "maps" or "items")
            {
                Assert.Equal(tag, Assert.Single(response.Headers.GetValues(CatalogHttpCache.RevisionHeader)));
                Assert.Equal(tag, Assert.Single(hit.Headers.GetValues(CatalogHttpCache.RevisionHeader)));
            }
            return Encoding.UTF8.GetString(body);
        }

        var result = await Task.WhenAll(ReadAsync("bootstrap"), ReadAsync("manifest"), ReadAsync("maps"), ReadAsync("items"));
        using var bootstrap = JsonDocument.Parse(result[0]);
        var root = bootstrap.RootElement;
        Assert.Equal(result[1], root.GetProperty("manifest").GetRawText());
        Assert.Equal(data.Fingerprint, root.GetProperty("manifest").GetProperty("fingerprint").GetString());
        Assert.Equal(CatalogHttpCache.ComputeWeakETag(Encoding.UTF8.GetBytes(result[1])).ToString(), root.GetProperty("manifestTag").GetString());
        foreach (var (name, text) in new[] { ("maps", result[2]), ("items", result[3]) })
        {
            Assert.Equal(text, root.GetProperty("sections").GetProperty(name).GetRawText());
            Assert.Equal(CatalogHttpCache.ComputeWeakETag(Encoding.UTF8.GetBytes(text)).ToString(),
                root.GetProperty("manifest").GetProperty("revisions").GetProperty(name).GetString());
        }
        Assert.False(root.GetProperty("sections").TryGetProperty("traits", out _));
        Assert.Equal((1, 1, 0), (maps, items, traits));
        Assert.Equal("1", await ReadAsync("traits"));
        Assert.Equal(1, traits);
    }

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

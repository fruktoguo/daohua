using System.Net;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Xunit;

namespace Server.Tests;

public sealed class ApiExceptionHandlingTests
{
    [Fact]
    public async Task BindingErrorsKeepClientStatus_WhileInternalErrorsStayGeneric()
    {
        var builder = WebApplication.CreateBuilder();
        builder.WebHost.UseUrls("http://127.0.0.1:0");
        builder.Logging.ClearProviders();
        builder.Services.AddProblemDetails();
        builder.Services.Configure<RouteHandlerOptions>(options => options.ThrowOnBadRequest = true);
        await using var app = builder.Build();
        app.UseApiExceptionHandler();
        app.MapGet("/amount", (int quantity) => quantity);
        app.MapPost("/body", (JsonElement body) => body);
        app.MapGet("/large", IResult () => throw new BadHttpRequestException("test-internal", 413));
        app.MapGet("/internal", IResult () => throw new JsonException("test-internal"));
        await app.StartAsync();
        using var client = new HttpClient { BaseAddress = new Uri(app.Urls.Single()) };
        using var malformed = new StringContent("{", Encoding.UTF8, "application/json");
        using var text = new StringContent("test-internal");
        await CheckAsync(client.GetAsync("/amount"), HttpStatusCode.BadRequest);
        await CheckAsync(client.GetAsync("/amount?quantity=test-internal"), HttpStatusCode.BadRequest);
        await CheckAsync(client.PostAsync("/body", malformed), HttpStatusCode.BadRequest);
        // 媒体类型不匹配由路由层直接短路，保持其原始空响应。
        using var unsupported = await client.PostAsync("/body", text);
        Assert.Equal(HttpStatusCode.UnsupportedMediaType, unsupported.StatusCode);
        Assert.Empty(await unsupported.Content.ReadAsByteArrayAsync());
        await CheckAsync(client.GetAsync("/large"), HttpStatusCode.RequestEntityTooLarge);
        await CheckAsync(client.GetAsync("/internal"), HttpStatusCode.InternalServerError);
    }

    private static async Task CheckAsync(Task<HttpResponseMessage> pending, HttpStatusCode expected)
    {
        using var response = await pending;
        Assert.Equal(expected, response.StatusCode);
        Assert.Equal("application/problem+json", response.Content.Headers.ContentType?.MediaType);
        var body = await response.Content.ReadAsStringAsync();
        Assert.DoesNotContain("test-internal", body, StringComparison.Ordinal);
        using var problem = JsonDocument.Parse(body);
        Assert.Equal((int)expected, problem.RootElement.GetProperty("status").GetInt32());
    }
}

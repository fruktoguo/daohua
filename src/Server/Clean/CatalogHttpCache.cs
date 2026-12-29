using System.Buffers;
using System.Security.Cryptography;
using System.Text.Json;
using Domain.GameData;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using Microsoft.Net.Http.Headers;
using HttpJsonOptions = Microsoft.AspNetCore.Http.Json.JsonOptions;

namespace Server.Clean;

/// <summary>公开配表与轻量只读缓存端点的弱 ETag 条件响应复用工具。</summary>
public static class CatalogHttpCache
{
    internal const string FingerprintHeader = "X-Game-Data-Fingerprint";
    internal const string RevisionHeader = "X-Game-Data-Revision";
    private const string CachePolicy = "public, max-age=300, stale-while-revalidate=60";
    private static readonly JsonSerializerOptions DefaultHttpOptions = new HttpJsonOptions().SerializerOptions;

    /// <summary>按 UTF-8 JSON 正文计算弱 ETag，兼容 Caddy 的 identity/gzip/zstd 编码表示。</summary>
    public static EntityTagHeaderValue ComputeWeakETag(ReadOnlySpan<byte> body)
        => new($"\"{Convert.ToHexString(SHA256.HashData(body))}\"", isWeak: true);

    /// <summary>写出带弱 ETag 协商的预序列化 JSON 响应；命中 If-None-Match 时返回 304 空体。</summary>
    public static IResult WriteConditionalJson(HttpContext context, EntityTagHeaderValue tag, ReadOnlyMemory<byte> body, string cacheControl)
    {
        context.Response.Headers.CacheControl = cacheControl;
        context.Response.Headers.Vary = "Accept-Encoding";
        context.Response.GetTypedHeaders().ETag = tag;
        var headers = context.Request.GetTypedHeaders();
        foreach (var candidate in headers.IfNoneMatch)
        {
            if (candidate == EntityTagHeaderValue.Any || candidate.Compare(tag, useStrongComparison: false))
                return Results.StatusCode(StatusCodes.Status304NotModified);
        }
        return Results.Bytes(body, "application/json; charset=utf-8");
    }

    /// <summary>
    /// 客户端只在本次登录的内存中持有轮询结果。直接对本次正文协商，避免重启、回滚或换档深时版本号碰撞。
    /// SHA-256 弱验证器在请求与响应中各出现一次，合计约 160 字节，短正文直接发送。
    /// </summary>
    public static IResult WritePrivatePollingJson<T>(HttpContext context, T data)
    {
        const string policy = "private, no-store";
        // 与 Results.Ok 共用宿主的 JSON 表示。只向独立的 application/json 响应写入，不能内联进 HTML。
        var options = context.RequestServices?.GetService<IOptions<HttpJsonOptions>>()?.Value.SerializerOptions ?? DefaultHttpOptions;
        var body = JsonSerializer.SerializeToUtf8Bytes(data, options);
        if (body.Length >= 192) return WriteConditionalJson(context, ComputeWeakETag(body), body, policy);
        context.Response.Headers.CacheControl = policy;
        return Results.Bytes(body, "application/json; charset=utf-8");
    }

    internal static RouteHandlerBuilder MapCatalogGet<T>(this RouteGroupBuilder group, string route, Func<GameDataCatalog, T> select)
    {
        // GameDataCatalog 和 Web JSON 配置均为宿主单例；Lazy 缓存归属当前端点而非全局。
        var services = ((IEndpointRouteBuilder)group).ServiceProvider;
        var representation = new Lazy<CatalogResponse>(() =>
        {
            var data = services.GetRequiredService<GameDataCatalog>();
            var options = services.GetRequiredService<IOptions<HttpJsonOptions>>().Value.SerializerOptions;
            var body = JsonSerializer.SerializeToUtf8Bytes(select(data), options);
            var etag = ComputeWeakETag(body);
            return new CatalogResponse(data.Fingerprint, etag, body);
        });

        return group.MapGet(route, (HttpContext context) => representation.Value.Write(context));
    }

    /// <summary>启动配表按宿主生成一次。分表端点直接引用整包中的原始 JSON 切片，不再常驻第二份正文。</summary>
    internal sealed class StartupCatalog(RouteGroupBuilder routes)
    {
        private readonly Dictionary<string, Action<Utf8JsonWriter, GameDataCatalog, JsonSerializerOptions>> _sections = new(StringComparer.Ordinal);

        internal void Add<T>(string name, Func<GameDataCatalog, T> select) =>
            _sections.Add(name, (writer, data, options) => JsonSerializer.Serialize(writer, select(data), options));

        internal void MapEndpoints()
        {
            var responses = new Lazy<Dictionary<string, CatalogResponse>>(() => Build(((IEndpointRouteBuilder)routes).ServiceProvider));
            foreach (var name in _sections.Keys.Append("manifest").Append("bootstrap"))
                routes.MapGet("/" + name, (HttpContext context) => responses.Value[name].Write(context));
        }

        private Dictionary<string, CatalogResponse> Build(IServiceProvider services)
        {
            var data = services.GetRequiredService<GameDataCatalog>();
            var options = services.GetRequiredService<IOptions<HttpJsonOptions>>().Value.SerializerOptions;
            var buffer = new ArrayBufferWriter<byte>();
            using var writer = new Utf8JsonWriter(buffer, new JsonWriterOptions { Encoder = options.Encoder });
            var parts = new Dictionary<string, (Range Range, EntityTagHeaderValue Tag)>(StringComparer.Ordinal);
            var revisions = new Dictionary<string, string>(StringComparer.Ordinal);
            writer.WriteStartObject();
            writer.WriteStartObject("sections");
            foreach (var (name, serialize) in _sections)
            {
                writer.WritePropertyName(name);
                writer.Flush();
                int start = buffer.WrittenCount;
                serialize(writer, data, options);
                writer.Flush();
                var tag = ComputeWeakETag(buffer.WrittenSpan[start..]);
                parts.Add(name, (start..buffer.WrittenCount, tag));
                revisions.Add(name, tag.ToString());
            }
            writer.WriteEndObject();
            var manifest = JsonSerializer.SerializeToUtf8Bytes(new { fingerprint = data.Fingerprint, revisions }, options);
            var manifestTag = ComputeWeakETag(manifest);
            writer.WritePropertyName("manifest");
            writer.WriteRawValue(manifest, skipInputValidation: true);
            writer.WriteString("manifestTag", manifestTag.ToString());
            writer.WriteEndObject();
            writer.Flush();

            // 缓冲区在写入时可能扩容，全部写完后才可持有切片。
            var body = buffer.WrittenMemory;
            var responses = new Dictionary<string, CatalogResponse>(StringComparer.Ordinal)
            {
                ["bootstrap"] = new(data.Fingerprint, ComputeWeakETag(body.Span), body),
                ["manifest"] = new(data.Fingerprint, manifestTag, manifest)
            };
            foreach (var (name, part) in parts)
                responses.Add(name, new(data.Fingerprint, part.Tag, body[part.Range], revisions[name]));
            return responses;
        }
    }

    private sealed record CatalogResponse(string Fingerprint, EntityTagHeaderValue Tag, ReadOnlyMemory<byte> Body, string? Revision = null)
    {
        public IResult Write(HttpContext context)
        {
            context.Response.Headers[FingerprintHeader] = Fingerprint;
            // 压缩代理可能重写 HTTP ETag；分表修订号必须与清单中未压缩的表示一致。
            if (Revision is not null) context.Response.Headers[RevisionHeader] = Revision;
            return WriteConditionalJson(context, Tag, Body, CachePolicy);
        }
    }
}

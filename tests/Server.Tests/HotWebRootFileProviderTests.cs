using System.Text;
using Server.Clean;
using Xunit;

namespace Server.Tests;

/// <summary>
/// 验证 <see cref="HotWebRootFileProvider"/> 的宿主机热更覆盖层优先读取、镜像回退、旧分块兜底及安全边界。
/// </summary>
public sealed class HotWebRootFileProviderTests : IDisposable
{
    private readonly string _tempRoot;
    private readonly string _builtInDir;
    private readonly string _hotDir;

    public HotWebRootFileProviderTests()
    {
        _tempRoot = Path.Combine(Path.GetTempPath(), $"daohua-hotweb-test-{Guid.NewGuid():N}");
        _builtInDir = Path.Combine(_tempRoot, "wwwroot");
        _hotDir = Path.Combine(_tempRoot, "hot-web");
        Directory.CreateDirectory(Path.Combine(_builtInDir, "assets"));
        File.WriteAllText(Path.Combine(_builtInDir, "index.html"), "<html>built-in</html>", Encoding.UTF8);
        File.WriteAllText(Path.Combine(_builtInDir, "asset-manifest.json"), "{\"source\":\"built-in\"}", Encoding.UTF8);
        File.WriteAllText(Path.Combine(_builtInDir, "assets", "legacy-chunk.js"), "console.log('legacy')", Encoding.UTF8);
    }

    [Fact]
    public void OverlayLifecycle_SwitchesDynamicallyBetweenHotAndBuiltIn_WithChunkFallback()
    {
        using var provider = new HotWebRootFileProvider(_hotDir, _builtInDir);
        Assert.True(provider.HasAnySource);
        Assert.False(provider.IsHotOverlayActive);

        // 1. 热更目录尚未放入 index.html 时，直接走镜像内置 wwwroot
        Assert.Equal("<html>built-in</html>", ReadText(provider, "/index.html"));

        // 2. 热更目录激活后，入口与清单立即切换为热更版本；缺失的旧 /assets/* 分块仍回退内置目录兜底
        Directory.CreateDirectory(Path.Combine(_hotDir, "assets"));
        File.WriteAllText(Path.Combine(_hotDir, "index.html"), "<html>hot-v2</html>", Encoding.UTF8);
        File.WriteAllText(Path.Combine(_hotDir, "assets", "new-chunk.js"), "console.log('hot')", Encoding.UTF8);

        Assert.True(provider.IsHotOverlayActive);
        Assert.Equal("<html>hot-v2</html>", ReadText(provider, "/index.html"));
        Assert.Equal("console.log('hot')", ReadText(provider, "/assets/new-chunk.js"));
        Assert.Equal("console.log('legacy')", ReadText(provider, "/assets/legacy-chunk.js"));
        // 非 /assets/* 的可变清单若热更目录不存在，不得回退混用旧镜像清单
        Assert.False(provider.GetFileInfo("/asset-manifest.json").Exists);

        // 3. 模拟镜像发版移除热更目录后，零重启即时回退至内置 wwwroot
        Directory.Delete(_hotDir, recursive: true);
        Assert.False(provider.IsHotOverlayActive);
        Assert.Equal("<html>built-in</html>", ReadText(provider, "/index.html"));
        Assert.Equal("{\"source\":\"built-in\"}", ReadText(provider, "/asset-manifest.json"));
    }

    [Theory]
    [InlineData("/.daohua-web-revision")]
    [InlineData("/.env")]
    [InlineData("/assets/.hidden.js")]
    [InlineData("/../wwwroot/index.html")]
    [InlineData("/assets/../../index.html")]
    [InlineData("C:/Windows/win.ini")]
    public void SecurityBoundary_BlocksDotFilesAndTraversalPaths(string maliciousSubpath)
    {
        Directory.CreateDirectory(_hotDir);
        File.WriteAllText(Path.Combine(_hotDir, "index.html"), "<html>hot</html>", Encoding.UTF8);
        File.WriteAllText(Path.Combine(_hotDir, ".daohua-web-revision"), "{\"secret\":1}", Encoding.UTF8);
        File.WriteAllText(Path.Combine(_builtInDir, ".env"), "SECRET=1", Encoding.UTF8);

        using var provider = new HotWebRootFileProvider(_hotDir, _builtInDir);
        var info = provider.GetFileInfo(maliciousSubpath);
        Assert.False(info.Exists);
    }

    [Fact]
    public void ResolveEffectiveVersion_ReflectsHotOverlayRevisionAndFallsBackCleanly()
    {
        using var provider = new HotWebRootFileProvider(_hotDir, _builtInDir);
        const string containerVersion = "v0.3.28+11111111";

        // 1. 无热更覆盖层时直接返回容器自身版本
        Assert.Equal(containerVersion, provider.ResolveEffectiveVersion(containerVersion));

        // 2. 热更激活但缺少元数据文件时安全回退
        Directory.CreateDirectory(_hotDir);
        File.WriteAllText(Path.Combine(_hotDir, "index.html"), "<html>hot</html>", Encoding.UTF8);
        Assert.Equal(containerVersion, provider.ResolveEffectiveVersion(containerVersion));

        // 3. 元数据携带 appVersion 时实时返回热更构建版本
        var revisionPath = Path.Combine(_hotDir, ".daohua-web-revision");
        File.WriteAllText(revisionPath, "{\"releaseTag\":\"v0.3.28\",\"mainRevision\":\"22222222abcdef\",\"appVersion\":\"v0.3.28+22222222\"}", Encoding.UTF8);
        Assert.Equal("v0.3.28+22222222", provider.ResolveEffectiveVersion(containerVersion));

        // 4. 元数据更新且仅含 releaseTag + mainRevision 时自动拼接 8 位短哈希
        File.WriteAllText(revisionPath, "{\"releaseTag\":\"v0.3.28\",\"mainRevision\":\"33333333fedcba\"}", Encoding.UTF8);
        File.SetLastWriteTimeUtc(revisionPath, DateTime.UtcNow.AddSeconds(5));
        Assert.Equal("v0.3.28+33333333", provider.ResolveEffectiveVersion(containerVersion));

        // 5. 元数据损坏时安全回退容器版本，不抛异常
        File.WriteAllText(revisionPath, "{not-json", Encoding.UTF8);
        File.SetLastWriteTimeUtc(revisionPath, DateTime.UtcNow.AddSeconds(10));
        Assert.Equal(containerVersion, provider.ResolveEffectiveVersion(containerVersion));

        // 6. 移除热更层后立即回退至容器版本
        Directory.Delete(_hotDir, recursive: true);
        Assert.Equal(containerVersion, provider.ResolveEffectiveVersion(containerVersion));
    }

    public void Dispose()
    {
        try
        {
            if (Directory.Exists(_tempRoot))
                Directory.Delete(_tempRoot, recursive: true);
        }
        catch
        {
            // 忽略临时目录清理竞争
        }
    }

    private static string ReadText(HotWebRootFileProvider provider, string subpath)
    {
        var info = provider.GetFileInfo(subpath);
        Assert.True(info.Exists, $"期望文件存在: {subpath}");
        using var stream = info.CreateReadStream();
        using var reader = new StreamReader(stream, Encoding.UTF8);
        return reader.ReadToEnd();
    }
}

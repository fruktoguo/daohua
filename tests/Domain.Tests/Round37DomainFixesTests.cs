using System.Diagnostics;
using System.Text.Json;
using Domain.Combat;
using Domain.GameData;
using Xunit;

namespace Domain.Tests;

/// <summary>
/// 第 37 轮领域层技艺经验/伴生底蕴/伴生感悟半整数 <see cref="MidpointRounding.AwayFromZero"/> 舍入、
/// 制造特质中文描述与逆命丹配表描述回归单测。
/// </summary>
public sealed class Round37DomainFixesTests
{
    /// <summary>
    /// 验证 <see cref="TechniqueCatalog"/> 中伴生底蕴（60%）、伴生感悟（60%）与基础技艺经验公式在 <c>.5</c> 半整数边界统一采用四舍五入（<see cref="MidpointRounding.AwayFromZero"/>），
    /// 与前端 <c>Math.round</c> 保持逐点一致（消除银行家偶舍入把 <c>4.5</c> 舍为 <c>4</c> 的偏差）。
    /// </summary>
    [Fact]
    public void TechniqueCatalog_HalfIntegerMidpoints_RoundAwayFromZero()
    {
        // 7.5 * 0.6 = 4.5：ToEven 会落入 4，AwayFromZero 必须为 5
        Assert.Equal(5d, TechniqueCatalog.ComputeTechniqueFoundationGain(7.5));
        Assert.Equal(5d, TechniqueCatalog.ComputeTechniqueGanwuGain(7.5));

        // 2.5 * 0.6 = 1.5 -> 2；12.5 * 0.6 = 7.5 -> 8
        Assert.Equal(2d, TechniqueCatalog.ComputeTechniqueFoundationGain(2.5));
        Assert.Equal(8d, TechniqueCatalog.ComputeTechniqueGanwuGain(12.5));

        // Lv.1 baseExp = 10，GlobalExperienceMultiplier = 2.0：duration = 2.25s => 10 * 0.225 * 2 = 4.5 -> 5（ToEven 为 4）
        Assert.Equal(5d, TechniqueCatalog.ComputeTechniqueExperience(gameData: null, level: 1, durationSeconds: 2.25));
    }

    /// <summary>
    /// 验证【温故知新】、【慢工出细活】、【流水线】特质描述与 <c>alchemy.refine-reverse-fate-pill</c> 配表描述已同步至最新感悟口径。
    /// </summary>
    [Fact]
    public void CombatTraitRules_AndReverseFatePillDescription_MatchGanwuTerminology()
    {
        var traits = CombatTraitRules.AllTraits;
        Assert.Contains("伴生底蕴与感悟", traits[CombatTraitRules.WenguzhixinTraitId].Description);
        Assert.Contains("（不含消耗感悟配方）", traits[CombatTraitRules.SlowCraftTraitId].Description);
        Assert.DoesNotContain("消耗底蕴", traits[CombatTraitRules.SlowCraftTraitId].Description);
        Assert.Contains("伴生底蕴与感悟", traits[CombatTraitRules.PipelineTraitId].Description);

        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        while (dir is not null && !File.Exists(Path.Combine(dir.FullName, "Game.slnx")))
            dir = dir.Parent;
        using var doc = JsonDocument.Parse(File.ReadAllBytes(Path.Combine(dir!.FullName, "config", "game-data", "actions", "alchemy.json")));
        var reverseFate = doc.RootElement.EnumerateArray()
            .Single(e => e.GetProperty("id").GetString() == "alchemy.refine-reverse-fate-pill");
        Assert.Equal("以升级所需修为的感悟强行凝丹，为逆天改命留下一次挣脱天命的余地。",
            reverseFate.GetProperty("description").GetString());
    }

    /// <summary>
    /// 验证 <c>DataTool</c> 离线校验器拦截物品与行动字段错误、感悟双通道共存及领域无法读取的收益。
    /// </summary>
    [Fact]
    public void DataTool_RejectsNonBooleanIsDiscardableNegativeFoundationRatioAndDualGanwuChannel()
    {
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        while (dir is not null && !File.Exists(Path.Combine(dir.FullName, "Game.slnx")))
            dir = dir.Parent;
        var repoRoot = dir!.FullName;
        var dataToolDll = Path.Combine(repoRoot, "src", "DataTool", "bin", "Release", "net10.0", "DaoHua.DataTool.dll");
        if (!File.Exists(dataToolDll))
            dataToolDll = Path.Combine(repoRoot, "src", "DataTool", "bin", "Debug", "net10.0", "DaoHua.DataTool.dll");

        var tempRoot = Path.Combine(Path.GetTempPath(), $"daohua-r37-datatool-{Guid.NewGuid():N}");
        try
        {
            CopyDirectory(Path.Combine(repoRoot, "config", "game-data"), tempRoot);

            static (int ExitCode, string Stderr) RunDataTool(string dll, string targetDir)
            {
                var psi = new ProcessStartInfo("dotnet", $"\"{dll}\" validate \"{targetDir}\"")
                {
                    RedirectStandardOutput = true,
                    RedirectStandardError = true,
                    UseShellExecute = false
                };
                using var proc = Process.Start(psi)!;
                _ = proc.StandardOutput.ReadToEnd();
                var err = proc.StandardError.ReadToEnd();
                proc.WaitForExit();
                return (proc.ExitCode, err);
            }

            // 1) 非布尔 isDiscardable
            var badItemPath = Path.Combine(tempRoot, "items", "r37_bad_item.json");
            File.WriteAllText(badItemPath, """[{"id":"item.r37-bad","name":"坏物","level":1,"isDiscardable":"no"}]""");
            var r1 = RunDataTool(dataToolDll, tempRoot);
            Assert.Equal(1, r1.ExitCode);
            Assert.Contains("isDiscardable", r1.Stderr);
            File.Delete(badItemPath);

            // 2) 负数 foundationCostRatio
            var badActionPath = Path.Combine(tempRoot, "actions", "r37_bad_action.json");
            File.WriteAllText(badActionPath, """[{"id":"alchemy.r37-neg","name":"负比","type":"alchemy","technique":"alchemy","durationSeconds":5,"foundationCostRatio":-0.1,"inputs":{},"yields":[]}]""");
            var r2 = RunDataTool(dataToolDll, tempRoot);
            Assert.Equal(1, r2.ExitCode);
            Assert.Contains("foundationCostRatio", r2.Stderr);

            // 3) foundationCostRatio > 0 与 inputs["item.ganwu"] > 0 双通道互斥
            File.WriteAllText(badActionPath, """[{"id":"alchemy.r37-dual","name":"双扣","type":"alchemy","technique":"alchemy","durationSeconds":5,"foundationCostRatio":0.25,"inputs":{"item.ganwu":10},"yields":[]}]""");
            var r3 = RunDataTool(dataToolDll, tempRoot);
            Assert.Equal(1, r3.ExitCode);
            Assert.Contains("双通道互斥", r3.Stderr);

            // 4) 编辑器和手写配置都不能提交领域无法解析的收益。
            foreach (var (entry, field) in new[]
            {
                ("""{"kind":"qi","per":"repeat"}""", "kind"),
                ("""{"kind":"experience","per":"hour"}""", "per"),
                ("""{"kind":"rootexp","per":"second"}""", "aspect")
            })
            {
                File.WriteAllText(badActionPath, $$"""[{"id":"alchemy.r37-yield","name":"无效收益","type":"alchemy","technique":"alchemy","durationSeconds":5,"inputs":{},"yields":[{{entry}}]}]""");
                var result = RunDataTool(dataToolDll, tempRoot);
                Assert.Equal(1, result.ExitCode);
                Assert.Contains(field, result.Stderr);
            }
        }
        finally
        {
            if (Directory.Exists(tempRoot))
                Directory.Delete(tempRoot, recursive: true);
        }
    }

    private static void CopyDirectory(string sourceDir, string targetDir)
    {
        Directory.CreateDirectory(targetDir);
        foreach (var file in Directory.GetFiles(sourceDir))
            File.Copy(file, Path.Combine(targetDir, Path.GetFileName(file)), overwrite: true);
        foreach (var sub in Directory.GetDirectories(sourceDir))
            CopyDirectory(sub, Path.Combine(targetDir, Path.GetFileName(sub)));
    }
}

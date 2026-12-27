using DaoHua.Ecs;
using DaoHua.Ecs.Combat;
using Domain.Combat;
using Domain.Common;
using Domain.GameData;
using Domain.Player;
using Xunit;

namespace Ecs.Tests;

/// <summary>
/// 第 38 轮 ECS 战斗内核回归测试：
/// <c>GA-FIX-20261212-16</c>：<see cref="SimultaneousCombatWave.Commit"/> 将同波受击触发的蓄意、坚决与擎天之怒叠层置于
/// 旧波初 Buff 清除/消耗（如蓄意爆发或吞噬清层）之后落账，并保持双侧镜像严格对称。
/// </summary>
[Collection("ECS telemetry")]
public sealed class Round38FixesRegressionTests
{
    private static readonly DateTimeOffset Baseline = new(2026, 12, 12, 0, 0, 0, TimeSpan.Zero);

    /// <summary>
    /// 验证同一 <see cref="SimultaneousCombatWave"/> 内单位同时释放蓄意爆发（移除波初 <c>buff.xuyi</c>）与清除旧 <c>坚决</c> / <c>擎天护体</c> 时，
    /// 本波新承受攻击所积累的 <c>xuyiGains</c>、<c>jianjueHits</c> 与 <c>qingtianHits</c> 不会被同波清除写操作抹零，且 A/B 镜像完全对称。
    /// </summary>
    [Fact]
    public async Task SimultaneousCombatWave_Commit_PreservesSameWaveReactiveXuyiJianjueAndQingtianStacksAfterReleaseOrClear()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        using var runtime = new EcsGameRuntime(catalog, Baseline);
        var ownerId = new PlayerId(Guid.Parse("38160000-0000-4000-8000-000000000001"));
        runtime.CreatePlayer(PlayerAggregate.Create(ownerId, AccountId.New(), "同刻蓄意校验", Baseline, catalog.Fingerprint), []);
        var fiber = runtime.GetFiber(ownerId.Value);

        var heroStats = (CombatantStats.Create(200, 30, 0, 1.0, accuracy: 1_000_000) with
        {
            Traits = [CombatTraitRules.XuyiTraitId, CombatTraitRules.QingtianZhinuTraitId],
            EquipmentPassives = EquipmentPassives.Jianjue
        });
        var foeStats = CombatantStats.Create(500, 45, 0, 1.0, accuracy: 1_000_000);

        (double HeroHp, double XuyiStacks, double JianjueStacks, double QingtianStacks) RunScenario(bool heroOnSideA)
        {
            var sideA = heroOnSideA ? new[] { new CombatantTemplate(heroStats) } : new[] { new CombatantTemplate(foeStats) };
            var sideB = heroOnSideA ? new[] { new CombatantTemplate(foeStats) } : new[] { new CombatantTemplate(heroStats) };
            var encounter = CombatEncounterState.CreateSymmetricRoster("duel.r38-reactive-wave", 20261212L, sideA, sideB);

            using var entities = new DuelTagBattle(fiber, encounter);
            var hero = heroOnSideA ? encounter.SideA[0] : encounter.SideB[0];
            var foe = heroOnSideA ? encounter.SideB[0] : encounter.SideA[0];

            // 波初携带已满阈值的旧蓄意（250 > MaxHP 200）、3 层旧坚决与 10 层旧擎天护体。
            hero.SetBuff(new CombatBuffState(CombatTraitRules.XuyiBuffId, CombatTraitRules.BattleLifetimeSeconds, 250d, "蓄意"));
            hero.SetBuff(new CombatBuffState(CombatEquipmentRules.JianjueBuffId, CombatTraitRules.BattleLifetimeSeconds, 3d, "坚决", ResetOnWave: true));
            hero.SetBuff(new CombatBuffState(CombatTraitRules.QingtianBuffId, CombatTraitRules.BattleLifetimeSeconds, 10d, "擎天护体"));

            var wave = new SimultaneousCombatWave(0);
            encounter.ActiveWave = wave;
            try
            {
                // 出手者 1：45 点经 PVP 减免后实扣 11.25，蓄意取整为 11，坚决与擎天受击各 +1。
                wave.BeginActor();
                CombatDamageSettlement.Apply(encounter, foe, hero, 45d, accumulateLoss: true, countOpposingHit: true);

                // 出手者 2：hero 同刻出击释放波初 250 层蓄意爆发（排入 Remove(buff.xuyi)），并模拟同刻吞噬/清除旧坚决与旧擎天护体。
                wave.BeginActor();
                var hitCtx = new CombatHitContext
                {
                    Encounter = encounter,
                    Attacker = hero,
                    Target = foe,
                    AttackStats = hero.EffectiveStats,
                    Side = heroOnSideA ? 0UL : 1UL,
                    Count = 1,
                    AtSeconds = 1.0,
                    Hit = true,
                    Damage = 30d,
                    ActualDamage = 30d
                };
                Assert.True(wave.TryConsumeXuyi(hero));
                CombatTraitReactions.ApplyXuyiRelease(hitCtx, 250d);
                CombatBuffTags.Remove(encounter, hero, CombatEquipmentRules.JianjueBuffId);
                CombatBuffTags.Remove(encounter, hero, CombatTraitRules.QingtianBuffId);

                List<CombatEvent>? events = null;
                wave.Commit(encounter, ref events);
                Assert.Equal(500 - 250 * 0.25, foe.Hitpoints, 9); // 蓄意主目标真伤也只结算一次减免。
            }
            finally
            {
                encounter.ActiveWave = null;
            }

            return (
                hero.Hitpoints,
                hero.BuffStacks(CombatTraitRules.XuyiBuffId),
                hero.BuffStacks(CombatEquipmentRules.JianjueBuffId),
                hero.BuffStacks(CombatTraitRules.QingtianBuffId));
        }

        (double HeroHp, double XuyiStacks, double JianjueStacks, double QingtianStacks) sideAResult = default;
        (double HeroHp, double XuyiStacks, double JianjueStacks, double QingtianStacks) sideBResult = default;
        await fiber.PostAsync(_ =>
        {
            sideAResult = RunScenario(heroOnSideA: true);
            sideBResult = RunScenario(heroOnSideA: false);
        });
        await fiber.DrainMailboxAsync();

        Assert.Equal(188.75d, sideAResult.HeroHp, 9);
        Assert.Equal(11d, sideAResult.XuyiStacks, 9);
        Assert.Equal(1d, sideAResult.JianjueStacks, 9);
        Assert.True(sideAResult.QingtianStacks > 0d);

        // 双侧镜像对称校验。
        Assert.Equal(sideAResult.HeroHp, sideBResult.HeroHp, 9);
        Assert.Equal(sideAResult.XuyiStacks, sideBResult.XuyiStacks, 9);
        Assert.Equal(sideAResult.JianjueStacks, sideBResult.JianjueStacks, 9);
        Assert.Equal(sideAResult.QingtianStacks, sideBResult.QingtianStacks, 9);
    }
}

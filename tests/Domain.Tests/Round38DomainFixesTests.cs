using Domain.Combat;
using Domain.Common;
using Domain.GameData;
using Domain.Persistence;
using Domain.Player;
using Xunit;

namespace Domain.Tests;

/// <summary>
/// 第 38 轮领域层回归测试：
/// 1. <c>GA-FIX-20261212-17</c>：组队开场参与者快照按参考时刻剔除过期战外 Buff、推进非战斗静置技能冷却并钳制初始血蓝；
/// 2. <c>GA-FIX-20261212-18</c>：<see cref="PlayerAggregate.TryUpgradeCultivationActions"/> 就地更新运行中账本元数据且不提前为未开跑排队项建账。
/// </summary>
public sealed class Round38DomainFixesTests
{
    private static readonly DateTimeOffset Baseline = new(2026, 12, 12, 0, 0, 0, TimeSpan.Zero);

    /// <summary>
    /// <c>GA-FIX-20261212-17</c>：验证在线 <see cref="PlayerAggregate.CaptureActionParticipantSnapshot"/> 与离线 <see cref="ActionParticipantSnapshot.FromState"/>
    /// 在传入开场参考时刻 <c>atUnixSeconds</c> 时：
    /// 1) 剔除已过期战外临时 Buff（含 <c>buff.shenxing</c>、<c>buff.yinshen</c> 与属性增益丹药），保留未到期与 <c>+∞</c> 阵盘 Buff；
    /// 2) 初始血蓝按剔除过期增益后的真实上限钳制；
    /// 3) 非战斗阶段静置期间推进跨战技能冷却副本（不污染内存实体的 <c>Combat.Skills</c>），处于战斗阶段时不误扣冷却；
    /// 4) 秘境体力锚点保持 <c>LastSimulatedAt</c> 不双算恢复。
    /// </summary>
    [Fact]
    public void CaptureParticipantSnapshot_AndFromState_PruneExpiredBuffsAdvanceIdleSkillsAndClampResources()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "快照修士", Baseline, catalog.Fingerprint);
        player.SkipTutorial();
        var t0 = Baseline.ToUnixTimeMilliseconds() / 1000d;

        player.Buffs.Active.Add(new ActiveBuff(
            "buff.shenxing",
            t0 + 30d,
            1d,
            "神行",
            StatRatios: new Dictionary<string, double>(StringComparer.Ordinal) { ["maxHitpoints"] = 50d, ["maxManapoints"] = 50d }));
        player.Buffs.Active.Add(new ActiveBuff("buff.yinshen", t0 + 45d, 1d, "隐身"));
        player.Buffs.Active.Add(new ActiveBuff("buff.active-elixir", t0 + 120d, 2d, "护脉灵液"));
        player.Buffs.Active.Add(new ActiveBuff("formation.durable-disk", double.PositiveInfinity, 1d, "常驻阵盘"));

        // 先按含 +50% 临时增益时的上限把当前血蓝灌满，模拟增益已过期但尚未跑下一次个人推进的静置窗口。
        PlayerAttributeResolver.Apply(player, catalog);
        player.Resources.Hitpoints = player.Resources.MaxHitpoints;
        player.Resources.Manapoints = player.Resources.MaxManapoints;
        var boostedMaxHp = player.Resources.MaxHitpoints;
        var boostedMaxMp = player.Resources.MaxManapoints;

        player.Combat.Skills = new PlayerCombatSkillState(
            [
                new CombatSkillCooldown("ability.short-cd", 10d),
                new CombatSkillCooldown("ability.long-cd", 90d)
            ],
            CastingAbilityId: "ability.casting",
            CastRemainingSeconds: 2.5d,
            CastCount: 0d);
        player.Progression.TiliValue = 60;
        player.Progression.TiliUpdatedAtUnixSeconds = t0;

        var openUnix = t0 + 45d;
        var exported = player.ExportState();
        var onlineSnap = player.CaptureActionParticipantSnapshot(catalog, openUnix);
        var offlineSnap = ActionParticipantSnapshot.FromState(exported, catalog, openUnix);

        foreach (var snap in new[] { onlineSnap, offlineSnap })
        {
            Assert.NotNull(snap.ExternalBuffs);
            Assert.False(snap.ExternalBuffs!.ContainsKey("buff.shenxing"));
            Assert.False(snap.ExternalBuffs.ContainsKey("buff.yinshen"));
            Assert.Equal(2d, snap.ExternalBuffs["buff.active-elixir"]);
            Assert.Equal(1d, snap.ExternalBuffs["formation.durable-disk"]);

            Assert.True(snap.Stats.MaxHitpoints < boostedMaxHp);
            Assert.True(snap.Stats.MaxManapoints < boostedMaxMp);
            Assert.Equal(snap.Stats.MaxHitpoints, snap.InitialHitpoints, 9);
            Assert.Equal(snap.Stats.MaxManapoints, snap.InitialManapoints, 9);

            Assert.NotNull(snap.CombatSkills);
            var remainingCd = Assert.Single(snap.CombatSkills!.Cooldowns);
            Assert.Equal("ability.long-cd", remainingCd.AbilityId);
            Assert.Equal(45d, remainingCd.RemainingSeconds, 9);
            Assert.Null(snap.CombatSkills.CastingAbilityId);
            Assert.Equal(0d, snap.CombatSkills.CastRemainingSeconds, 9);

            Assert.Equal(t0, snap.InitialTiliUpdatedAtUnixSeconds, 9);
        }

        // 采集快照不得反向篡改玩家内存中的原始技能状态。
        Assert.Equal(2, player.Combat.Skills.Cooldowns.Count);
        Assert.Equal("ability.casting", player.Combat.Skills.CastingAbilityId);

        // 若队首正处于个人战斗阶段（Expedition.Phase == Combat），不应按静置口径扣减技能冷却。
        var combatAction = catalog.Actions.All.First(a => a.Kind == ActionKind.Combat && a.ExecutionKind == ActionExecutionKind.CombatEncounter);
        player.World.NodeId = combatAction.AllowedNodeIds?.FirstOrDefault() ?? "node.yunxi-village";
        var queuedCombat = player.Enqueue(new ActionIntent(combatAction.Id, 1), Baseline, catalog.Actions);
        queuedCombat.Expedition = new CombatExpeditionState(
            "enc.test",
            CombatExpeditionPhase.Combat,
            0d,
            1d,
            1L,
            0d,
            player.Resources.Hitpoints,
            player.Resources.Manapoints,
            0d,
            0d,
            0d,
            CombatOutcome.Running)
        {
            PlayerState = new CombatantSnapshot(player.Resources.Hitpoints, player.Resources.Manapoints, 0d, 0d, 0d)
        };
        var inCombatOnline = player.CaptureActionParticipantSnapshot(catalog, openUnix);
        var inCombatOffline = ActionParticipantSnapshot.FromState(player.ExportState(), catalog, openUnix);
        Assert.Equal(2, inCombatOnline.CombatSkills!.Cooldowns.Count);
        Assert.Equal(2, inCombatOffline.CombatSkills!.Cooldowns.Count);
    }

    /// <summary>
    /// <c>GA-FIX-20261212-18</c>：验证 <see cref="PlayerAggregate.TryUpgradeCultivationActions"/> 突破升级修炼行动时：
    /// 已建账的队首行动就地刷新 <c>ActionId</c>、<c>ActionName</c> 与 <c>ExportDirty</c>（保留原 <c>StartedAtUnixSeconds</c> 与累计收益），
    /// 并同步标记 <see cref="PlayerSectionKind.Duel"/>；尚未开跑的后续排队修炼项绝不提前创建统计账本。
    /// </summary>
    [Fact]
    public void TryUpgradeCultivationActions_UpdatesActiveReportInPlaceWithoutPrecreatingQueuedReport()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var cultivations = catalog.Actions.All
            .Where(d => d.Kind == ActionKind.Cultivation)
            .OrderBy(d => d.Level ?? 1)
            .ToArray();
        Assert.True(cultivations.Length >= 2);
        var lowCultivation = cultivations[0];
        var highCultivation = cultivations[^1];
        var targetRealm = highCultivation.Level ?? 20;

        var player = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "打坐修士", Baseline, catalog.Fingerprint);
        player.SkipTutorial();
        player.Progression.RealmLevel = lowCultivation.Level ?? 1;

        var runningAction = player.Enqueue(new ActionIntent(lowCultivation.Id, 10), Baseline, catalog.Actions);
        var queuedAction = player.Enqueue(new ActionIntent(lowCultivation.Id, 10), Baseline, catalog.Actions);

        var t0 = Baseline.ToUnixTimeMilliseconds() / 1000d;
        ActionReportBook.EnsureActionReport(player, runningAction.Id, lowCultivation.Id, lowCultivation.Name, Baseline);
        var activeReport = player.Duel.ActionReports[runningAction.Id];
        activeReport.Experience = 250d;
        _ = player.ExportState().Duel;

        Assert.Single(player.Duel.ActionReports);
        Assert.False(player.Duel.ActionReports.ContainsKey(queuedAction.Id));

        player = PlayerAggregate.Restore(player.ExportState() with { LastSimulatedAt = Baseline.AddSeconds(120) });
        runningAction = player.Actions[0];
        queuedAction = player.Actions[1];
        activeReport = player.Duel.ActionReports[runningAction.Id];
        _ = player.ExportState().Duel;
        player.Progression.RealmLevel = targetRealm;
        player.ConsumeDirtySections();

        var upgraded = player.TryUpgradeCultivationActions(catalog.Actions);
        Assert.True(upgraded);
        Assert.Equal(highCultivation.Id, runningAction.Intent.ActionId);
        Assert.Equal(highCultivation.Id, queuedAction.Intent.ActionId);

        // 仅运行中队首保留 1 份账本且元数据已刷新、开跑时间与收益不丢失；排队项未提前建账。
        Assert.Single(player.Duel.ActionReports);
        Assert.False(player.Duel.ActionReports.ContainsKey(queuedAction.Id));
        Assert.Equal(highCultivation.Id.Value, activeReport.ActionId);
        Assert.Equal(highCultivation.Name, activeReport.ActionName);
        Assert.Equal(t0, activeReport.StartedAtUnixSeconds, 9);
        Assert.Equal(250d, activeReport.Experience, 9);
        Assert.Contains(PlayerSectionKind.ActionQueue, player.DirtySections);
        Assert.Contains(PlayerSectionKind.Duel, player.DirtySections);

        // 通过 SectionCodec 完整往返解码验证 MarkExportDirty() 已驱使导出缓存重建。
        var writes = SectionCodec.EncodeAggregateFull(player.ExportState(), Baseline.AddSeconds(120));
        var stored = writes.ToDictionary(
            w => w.SectionKind,
            w => new StoredSection(w.PlayerId, w.SectionKind, w.StateVersion, w.SchemaVersion, w.Codec,
                w.Payload.ToArray(), w.RawBytes, w.Checksum, w.UpdatedAt),
            StringComparer.Ordinal);
        var bundle = new PlayerStateBundle(
            new PlayerIdentity(player.PlayerId.Value, player.AccountId.Value, player.DisplayName, Baseline),
            new PlayerStateHead(player.PlayerId.Value, player.StateVersion, SectionCodec.CurrentSchemaVersion,
                Baseline.AddSeconds(120), catalog.Fingerprint, SectionCodec.ComputeHeadChecksum(stored.Values), Baseline.AddSeconds(120)),
            stored,
            []);
        var roundtripped = PlayerAggregate.Restore(SectionCodec.DecodeAggregate(bundle));
        var roundtrippedRunning = Assert.Single(roundtripped.Duel.ActionReports).Value;
        Assert.Equal(highCultivation.Id.Value, roundtrippedRunning.ActionId);
        Assert.Equal(highCultivation.Name, roundtrippedRunning.ActionName);
        Assert.Equal(t0, roundtrippedRunning.StartedAtUnixSeconds, 9);
    }
}

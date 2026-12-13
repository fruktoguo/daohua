using System.Net.WebSockets;
using System.Reflection;
using DaoHua.Ecs;
using Domain.Combat;
using Domain.Common;
using Domain.Economy;
using Domain.GameData;
using Domain.Persistence;
using Domain.Player;
using Domain.Simulation;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Protocol;
using Server.Clean;
using Server.Clean.Social;
using Xunit;

namespace Server.Tests;

/// <summary>第 41 轮服务端回归单测（GA-FIX-20261213-05 ~ 07）。</summary>
public sealed class Round41ServerFixesTests
{
    private static readonly DateTimeOffset Baseline = new(2026, 12, 13, 0, 0, 0, TimeSpan.Zero);
    private static readonly GameDataCatalog Catalog = GameDataCatalog.LoadEmbedded();

    /// <summary>验证冷挂机补算引擎在单窗口战中持续消耗品耗尽补能时与在线参考路径逐字节一致。</summary>
    [Fact]
    public async Task ColdCatchUp_MidCombatSustainedRecharge_MatchesOnlineReference()
    {
        var item = Catalog.Items.Values.First(it => it.Consumable is { IsContinuous: true, DurationSeconds: > 5d, Durable: false } c && c.UsableInBars.Contains(AutoUseBar.Combat) && (c.Triggers is null || c.Triggers.Count == 0));
        var combatDef = Catalog.Actions.All.First(a => a.Kind == ActionKind.Combat && a.ExecutionKind == ActionExecutionKind.CombatEncounter);
        var nodeId = combatDef.AllowedNodeIds?.FirstOrDefault() ?? Catalog.WorldGraph.Nodes.First(n => n.EncounterIds.Count > 0).Id;
        var p = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "冷算续香", Baseline, Catalog.Fingerprint);
        p.SetPresence(PresenceState.Offline, Baseline);
        p.World.NodeId = nodeId;
        p.SkipTutorial();
        PlayerAttributeResolver.Apply(p, Catalog);
        p.Resources.Hitpoints = p.Resources.MaxHitpoints;
        p.Resources.Manapoints = p.Resources.MaxManapoints;
        p.ConfigureAutoUse(AutoUseBar.Combat, 0, item.Id.Value, 1, true, AutoUseSlotState.SlotGroupGeneral, gameData: Catalog);
        var q = p.Enqueue(new ActionIntent(combatDef.Id, -1), Baseline, Catalog.Actions);
        var enc = SimulationEngine.ResolveCombatEncounterForAction(p, combatDef, 0, Catalog);
        var s = SimulationEngine.CreateCombatSearchState(p, q, enc, CombatExpeditionPhase.InitialSearch, Catalog, seed: 404L);
        var entry = SimulationEngine.PrepareCombatEntry(p, q, combatDef, enc, s with { PhaseElapsedSeconds = s.PhaseDurationSeconds }, Catalog, new AssetWallet(p.PlayerId), Baseline);
        var foe = entry.Expedition.Enemies![0];
        q.Expedition = entry.Expedition with { Enemies = [foe with { State = foe.State with { Hitpoints = 100_000d } }] };
        p.Settings.AutoUseSlots[0] = p.Settings.AutoUseSlots[0] with { RemainingDurationSeconds = 1.0d };

        var writes = SectionCodec.EncodeAggregate(p, Baseline);
        var sections = writes.ToDictionary(w => w.SectionKind, w => new StoredSection(w.PlayerId, w.SectionKind, w.StateVersion, w.SchemaVersion, w.Codec, w.Payload.ToArray(), w.RawBytes, w.Checksum, w.UpdatedAt), StringComparer.Ordinal);
        var bundle = new PlayerStateBundle(new PlayerIdentity(p.PlayerId.Value, p.AccountId.Value, p.DisplayName, Baseline),
            new PlayerStateHead(p.PlayerId.Value, p.StateVersion, SectionCodec.CurrentSchemaVersion, Baseline, Catalog.Fingerprint, SectionCodec.ComputeHeadChecksum(sections.Values), Baseline), sections, []);
        var balances = new[] { new AssetBalance(p.PlayerId, new AssetKey(item.Id), 3d, 0) };

        using var catchUp = new DeterministicCatchUpEngine(Catalog);
        var target = Baseline.AddSeconds(5);
        var cold = await catchUp.AdvanceAsync(bundle, balances, target, target);
        Assert.Contains(cold.AssetDeltas, d => d.Asset.ItemId == item.Id && d.QuantityDelta == -1d);

        var refP = PlayerAggregate.Restore(SectionCodec.DecodeAggregate(bundle));
        refP.RebindGameDataFingerprint(Catalog.Fingerprint);
        var refW = new AssetWallet(refP.PlayerId);
        refW.Restore(balances);
        SimulationEngine.AdvanceTo(refP, target, Catalog, refW, new DuelAdvanceOptions(false));
        Assert.Equal(refP.StateVersion, cold.TargetStateVersion);
        Assert.Equal(SectionCodec.EncodeAggregate(refP, target).Single(x => x.SectionKind == PlayerSectionKinds.Settings).Checksum,
            cold.Sections.Single(x => x.SectionKind == PlayerSectionKinds.Settings).Checksum);
    }

    /// <summary>验证 NotifyAndCloseKickedSession 不依赖握手取消令牌即可同步入队顶号通知并请求关闭。</summary>
    [Fact]
    public void WebSocketEndpoint_NotifyAndCloseKickedSession_EnqueuesNoticeAndCloses()
    {
        using var stream = new MemoryStream();
        using var socket = WebSocket.CreateFromStream(stream, isServer: true, subProtocol: null, keepAliveInterval: TimeSpan.FromSeconds(30));
        var ctor = typeof(WebSocketSession).GetConstructors(BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance).OrderByDescending(c => c.GetParameters().Length).First();
        var args = ctor.GetParameters().Select(p =>
        {
            var t = p.ParameterType;
            if (t == typeof(WebSocket)) return (object?)socket;
            if (t == typeof(Guid)) return Guid.NewGuid();
            if (t == typeof(PlayerId)) return PlayerId.New();
            if (t == typeof(AccountId)) return AccountId.New();
            if (t == typeof(string)) return "test-session";
            if (t == typeof(DateTimeOffset)) return Baseline;
            if (t == typeof(TimeProvider)) return TimeProvider.System;
            if (typeof(ILogger).IsAssignableFrom(t)) return NullLogger.Instance;
            if (p.HasDefaultValue) return p.DefaultValue;
            return t.IsValueType ? Activator.CreateInstance(t) : null;
        }).ToArray();
        var kicked = (WebSocketSession)ctor.Invoke(args);
        var before = kicked.NextOutboundSequence();
        WebSocketEndpoint.NotifyAndCloseKickedSession(kicked, "SESSION_REPLACED", "顶号关闭", 4001);
        Assert.Equal(before + 2, kicked.NextOutboundSequence());
    }

    /// <summary>验证 TruncateByRunes 双括号边界与索引 0 超长胶囊回退、纯媒体导语回退及提问帖自动标题安全截断与纯图兜底。</summary>
    [Fact]
    public void GuideExcerptAndQuestionAutoTitle_HandleDelimitersOverlongCapsuleAndMediaFallback()
    {
        Assert.Equal("一二三四…", PostgresGuideRepository.TruncateByRunes("一二三四{{item:a|灵石}}后续", 5));
        Assert.Equal("甲乙…", PostgresGuideRepository.TruncateByRunes("甲乙{{item:a|丙丁}}戊己", 14));
        Assert.Equal("太初天剑…", PostgresGuideRepository.TruncateByRunes("{{item:item.extremely-long-id-exceeding-limit|太初天剑}}后续", 10));
        Assert.Equal("item.spiri…", PostgresGuideRepository.TruncateByRunes("{{item:item.spirit-stone}}后续", 10));
        Assert.Equal("正文摘要", PostgresGuideRepository.BuildSafeExcerpt("{{img:/a.webp}} {{sticker:ok}}", "正文摘要", 0d));
        Assert.Equal(string.Empty, PostgresGuideRepository.BuildSafeExcerpt("{{img:/a.webp}}", "付费防剧透", 20d));

        var (mediaTitle, _, _) = GuideRuntime.ValidateGeneralPostContent(ForumBoards.Question, "", "{{img:/a.webp}}\n{{sticker:ok}}\n![p](https://a/b.png)\n###  ", null);
        Assert.Equal(GuideRuntime.DefaultQuestionFallbackTitle, mediaTitle);

        var (capTitle, _, _) = GuideRuntime.ValidateGeneralPostContent(ForumBoards.Question, null, "# 请问 {{item:item.primordial-spirit-pill|太初养魂丹}} 在突破化神期的时候应该搭配什么词条最稳妥且不会炸炉？", null);
        Assert.Contains("{{item:item.primordial-spirit-pill|太初养魂丹}}", capTitle, StringComparison.Ordinal);
        Assert.True(GuideRuntime.CountUnicodeRunes(capTitle) <= GuideRuntime.MaxTitleRunes);

        var (giantTitle, _, _) = GuideRuntime.ValidateGeneralPostContent(ForumBoards.Question, "", "{{item:item.synthetic-super-long-identifier-exceeding-sixty-unicode-runes-limit-12345|太初造化神丹}} 怎么炼制？", null);
        Assert.Equal("太初造化神丹…", giantTitle);
    }
}

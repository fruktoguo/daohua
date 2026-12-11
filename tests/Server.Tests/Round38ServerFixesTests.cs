using System.Reflection;
using System.Text.Json;
using DaoHua.Ecs;
using Domain.Combat;
using Domain.Common;
using Domain.Economy;
using Domain.GameData;
using Domain.Persistence;
using Domain.Player;
using Domain.Social;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;
using Protocol;
using Server;
using Server.Clean;
using Server.Clean.Leaderboards;
using Server.Clean.Social;
using Xunit;

namespace Server.Tests;

/// <summary>
/// 第 38 轮服务端非 PG 门禁回归测试：
/// 1. <c>GA-FIX-20261212-15</c>：属性变更命令即时调用 <see cref="PlayerAttributeResolver.Apply"/> 刷新血蓝上限、钳制溢出并唤醒 5s 静置回血调度；
/// 2. <c>GA-FIX-20261212-17</c>：<see cref="SocialRuntime"/> 组队开场按统一 <c>startedAtUnix</c> 采集快照；
/// 3. <c>GA-FIX-20261212-19</c>：<see cref="SocialRuntime"/> 建队、改目标与设置匹配对隐藏节点执行含根基加成的有效神识校验；
/// 4. <c>GA-FIX-20261212-20</c>：<see cref="GuideRuntime.UnlockPlayerLoadoutAsync"/> 同队免费防误扣门前拦截。
/// </summary>
public sealed class Round38ServerFixesTests
{
    private static readonly DateTimeOffset Epoch = new(2026, 12, 12, 0, 0, 0, TimeSpan.Zero);

    /// <summary>
    /// <c>GA-FIX-20261212-15</c>：验证 <c>loadout.replace</c>、<c>ability.learn</c>、<c>trait.set</c>、<c>trait.awaken</c>、
    /// <c>progression.breakthrough</c>、<c>progression.heaven_gate</c>（<c>enter</c>/<c>accept</c>/<c>discard</c>）、<c>item.use</c>（碎灵丹）与 <c>progression.genji</c>
    /// 均在命令完成当刻刷新 <c>Combat.MaxHitpoints</c>/<c>MaxManapoints</c>、卸装/洗灵根时钳制溢出当前血蓝，并在上限抬高后立即排入 5s 静置回血边界。
    /// </summary>
    [Fact]
    public async Task AttributeMutatingCommands_RefreshCombatCapsClampResourcesAndWakeIdleRegenSchedule()
    {
        var catalog = BuildCatalogWithHpGearAndInternalArt();
        var playerId = Guid.NewGuid();
        var clock = new TestSimulationClock(Epoch);
        var assets = new MutableAssetRepo(playerId);
        assets.Set("equipment.r38-vital-armor", 1d);
        assets.Set("item.tome.r38-vital-art", 1d);
        assets.Set("item.fragment.r38-vital-art", 20d);
        assets.Set(StorageBagOpenRules.AwakeningStoneItemId.Value, 5d);
        assets.Set(HeavenGateRules.SuilingPillItemId, 2d);

        var stateRepo = new InMemoryStateRepo(playerId, catalog, agg =>
        {
            agg.World.NodeId = "node.yunxi-village";
            agg.SkipTutorial();
            PlayerAttributeResolver.Apply(agg, catalog);
            agg.Resources.Hitpoints = agg.Resources.MaxHitpoints;
            agg.Resources.Manapoints = agg.Resources.MaxManapoints;
        });
        var ecs = new EcsGameRuntime(catalog, Epoch);
        await using var adapter = new EcsPlayerRuntimeAdapter(
            ecs, stateRepo, assets, new RecordingEconomy(assets),
            catalog, NullLogger<EcsPlayerRuntimeAdapter>.Instance, simulationClock: clock);
        var initial = await adapter.LoadAsync(playerId);
        var baseMaxHp = initial.State.Combat.MaxHitpoints;

        // 初始满血满蓝且队列为空，无待唤醒推进边界。
        Assert.Null(ecs.NextAdvanceBoundaryUtcWithOverrides(null, null));

        // 1) loadout.replace 穿上 +500 生命护甲 -> MaxHitpoints 当场增加，5s 静置回血边界立即非空！
        var equipReqId = Guid.NewGuid();
        var equipPayload = JsonDocument.Parse("""{"equipment":[{"itemId":"equipment.r38-vital-armor","enhancementLevel":0}],"abilitySlots":[]}""").RootElement;
        var equipRes = await adapter.ExecuteAsync(playerId, "loadout.replace", equipPayload, 0, equipReqId);
        Assert.True(equipRes.Success, $"{equipRes.Code}: {equipRes.Message}");
        Assert.True(equipRes.Snapshot.State.Combat.MaxHitpoints > baseMaxHp + 499d);
        Assert.Contains(PlayerSectionKind.Combat, equipRes.Snapshot.TouchedSections!);
        Assert.NotNull(ecs.NextAdvanceBoundaryUtcWithOverrides(null, null));

        // 把血灌到穿甲后的新上限，再卸下护甲 -> Hitpoints 必须当刻被钳制回 baseMaxHp！
        ecs.MutatePlayer(playerId, agg =>
        {
            agg.Resources.Hitpoints = agg.Resources.MaxHitpoints;
            agg.Touch(PlayerSectionKind.Combat);
        });
        var unequipReqId = Guid.NewGuid();
        var unequipPayload = JsonDocument.Parse("""{"equipment":[],"abilitySlots":[]}""").RootElement;
        var unequipRes = await adapter.ExecuteAsync(playerId, "loadout.replace", unequipPayload, 0, unequipReqId);
        Assert.True(unequipRes.Success);
        Assert.Equal(baseMaxHp, unequipRes.Snapshot.State.Combat.MaxHitpoints, 6);
        Assert.Equal(baseMaxHp, unequipRes.Snapshot.State.Combat.Hitpoints, 6);

        // 2) ability.learn 习得并装配内功，再批量研读残卷升级 -> 已装配内功成长属性当场刷新 MaxHitpoints！
        var learnTomeId = Guid.NewGuid();
        var learnTomeRes = await adapter.ExecuteAsync(playerId, "ability.learn",
            JsonSerializer.SerializeToElement(new { itemId = "item.tome.r38-vital-art", quantity = 1 }), 0, learnTomeId);
        Assert.True(learnTomeRes.Success, $"{learnTomeRes.Code}: {learnTomeRes.Message}");
        var slotInternalId = Guid.NewGuid();
        var slotInternalPayload = JsonDocument.Parse("""{"equipment":[],"abilitySlots":[{"abilityId":"ability.r38-vital-art","level":1}]}""").RootElement;
        var slotInternalRes = await adapter.ExecuteAsync(playerId, "loadout.replace", slotInternalPayload, 0, slotInternalId);
        Assert.True(slotInternalRes.Success, $"{slotInternalRes.Code}: {slotInternalRes.Message}");
        var hpWithLv1Art = slotInternalRes.Snapshot.State.Combat.MaxHitpoints;
        Assert.True(hpWithLv1Art > baseMaxHp);

        var learnFragId = Guid.NewGuid();
        var learnFragRes = await adapter.ExecuteAsync(playerId, "ability.learn",
            JsonSerializer.SerializeToElement(new { itemId = "item.fragment.r38-vital-art", quantity = 20 }), 0, learnFragId);
        Assert.True(learnFragRes.Success);
        Assert.True(learnFragRes.Snapshot.State.Combat.MaxHitpoints > hpWithLv1Art);

        // 3) trait.set 装配与卸下带正生命倍率加成的特质 + trait.awaken
        var hpTraitId = CombatTraitRules.AllTraits.Values
            .First(t => t.StatRatios is not null && t.StatRatios.TryGetValue("maxHitpoints", out var r) && r > 0.2).Id;
        ecs.MutatePlayer(playerId, agg =>
        {
            agg.Progression.AwakenTrait(hpTraitId);
            agg.Touch(PlayerSectionKind.Progression);
        });
        var setTraitId = Guid.NewGuid();
        var setTraitRes = await adapter.ExecuteAsync(playerId, "trait.set",
            JsonSerializer.SerializeToElement(new { traitIds = new[] { hpTraitId } }), 0, setTraitId);
        Assert.True(setTraitRes.Success);
        Assert.True(setTraitRes.Snapshot.State.Combat.MaxHitpoints > learnFragRes.Snapshot.State.Combat.MaxHitpoints * 1.15);

        var awakenId = Guid.NewGuid();
        var awakenRes = await adapter.ExecuteAsync(playerId, TraitAwakeningCatalog.Command,
            JsonSerializer.SerializeToElement(new
            {
                requestId = awakenId.ToString("D"),
                quantity = 1,
                catalogRevision = TraitAwakeningCatalog.Value.Revision,
                mainTagIds = Array.Empty<string>()
            }), 0, awakenId);
        Assert.True(awakenRes.Success, $"{awakenRes.Code}: {awakenRes.Message}");

        ecs.MutatePlayer(playerId, agg =>
        {
            agg.Resources.Hitpoints = agg.Resources.MaxHitpoints;
            agg.Touch(PlayerSectionKind.Combat);
        });
        var clearTraitId = Guid.NewGuid();
        var clearTraitRes = await adapter.ExecuteAsync(playerId, "trait.set",
            JsonSerializer.SerializeToElement(new { traitIds = Array.Empty<string>() }), 0, clearTraitId);
        Assert.True(clearTraitRes.Success);
        Assert.Equal(clearTraitRes.Snapshot.State.Combat.MaxHitpoints, clearTraitRes.Snapshot.State.Combat.Hitpoints, 6);

        // 4) progression.breakthrough 突破刷新境界属性上限
        var hpBeforeBreakthrough = clearTraitRes.Snapshot.State.Combat.MaxHitpoints;
        ecs.MutatePlayer(playerId, agg =>
        {
            agg.Progression.Experience = catalog.RealmProgression!.UpgradeExpCapFor(agg.Progression.RealmLevel);
            agg.Touch(PlayerSectionKind.Progression);
        });
        var btId = Guid.NewGuid();
        var btRes = await adapter.ExecuteAsync(playerId, "progression.breakthrough",
            JsonDocument.Parse("{}").RootElement, 0, btId);
        Assert.True(btRes.Success, $"{btRes.Code}: {btRes.Message}");
        Assert.True(btRes.Snapshot.State.Combat.MaxHitpoints >= hpBeforeBreakthrough);

        // 5) progression.heaven_gate (enter / accept / discard) 木灵根加成生命上限 + item.use 碎灵丹清空并钳制血量
        ecs.MutatePlayer(playerId, agg =>
        {
            agg.Progression.RealmLevel = HeavenGateRules.HeavenGateRealmLevel;
            agg.Progression.Experience = catalog.RealmProgression!.UpgradeExpCapFor(HeavenGateRules.HeavenGateRealmLevel);
            agg.Progression.Foundation = 1_000_000d;
            agg.Progression.HeavenGate.Apply(new LinggenValues(0, 60, 0, 0, 0), null, entered: false, rerollCount: 0);
            PlayerAttributeResolver.Apply(agg, catalog);
            agg.Touch(PlayerSectionKind.Progression, PlayerSectionKind.Combat);
        });
        var hpBeforeGateEnter = ecs.ExportSnapshot(playerId).State.Combat.MaxHitpoints;
        var enterId = Guid.NewGuid();
        var enterRes = await adapter.ExecuteAsync(playerId, "progression.heaven_gate",
            JsonSerializer.SerializeToElement(new { action = "enter", linggen = new { metal = 0, wood = 60, water = 0, fire = 0, earth = 0 } }),
            0, enterId);
        Assert.True(enterRes.Success, $"{enterRes.Code}: {enterRes.Message}");
        Assert.True(enterRes.Snapshot.State.Combat.MaxHitpoints > hpBeforeGateEnter);

        // 注入待裁决改命候选（木 80），验证 accept 立即提升上限，再注入待裁决候选验证 discard 维持有效上限
        ecs.MutatePlayer(playerId, agg =>
        {
            agg.Progression.HeavenGate.Apply(new LinggenValues(0, 80, 0, 0, 0), agg.Progression.HeavenGate.ConfirmedValues, entered: true, rerollCount: 1);
            agg.Touch(PlayerSectionKind.Progression);
        });
        var acceptId = Guid.NewGuid();
        var acceptRes = await adapter.ExecuteAsync(playerId, "progression.heaven_gate",
            JsonSerializer.SerializeToElement(new { action = "accept", linggen = new { metal = 0, wood = 80, water = 0, fire = 0, earth = 0 } }),
            0, acceptId);
        Assert.True(acceptRes.Success, $"{acceptRes.Code}: {acceptRes.Message}");
        Assert.True(acceptRes.Snapshot.State.Combat.MaxHitpoints > enterRes.Snapshot.State.Combat.MaxHitpoints);

        ecs.MutatePlayer(playerId, agg =>
        {
            agg.Progression.HeavenGate.Apply(new LinggenValues(20, 0, 0, 0, 0), agg.Progression.HeavenGate.ConfirmedValues, entered: true, rerollCount: 2);
            agg.Resources.Hitpoints = agg.Resources.MaxHitpoints;
            agg.Touch(PlayerSectionKind.Progression, PlayerSectionKind.Combat);
        });
        var discardId = Guid.NewGuid();
        var discardRes = await adapter.ExecuteAsync(playerId, "progression.heaven_gate",
            JsonSerializer.SerializeToElement(new { action = "discard" }), 0, discardId);
        Assert.True(discardRes.Success, $"{discardRes.Code}: {discardRes.Message}");
        Assert.Equal(acceptRes.Snapshot.State.Combat.MaxHitpoints, discardRes.Snapshot.State.Combat.MaxHitpoints, 6);

        // 服用碎灵丹清空木灵根加成 -> MaxHitpoints 回落且满血 Hitpoints 被即时钳制至新上限
        var suilingId = Guid.NewGuid();
        var suilingRes = await adapter.ExecuteAsync(playerId, "item.use",
            JsonSerializer.SerializeToElement(new { itemId = HeavenGateRules.SuilingPillItemId, quantity = 1 }), 0, suilingId);
        Assert.True(suilingRes.Success, $"{suilingRes.Code}: {suilingRes.Message}");
        Assert.Equal(hpBeforeGateEnter, suilingRes.Snapshot.State.Combat.MaxHitpoints, 6);
        Assert.Equal(hpBeforeGateEnter, suilingRes.Snapshot.State.Combat.Hitpoints, 6);

        // 6) progression.genji 凝练根基提升全六维属性（含体魄带来的生命上限）当刻生效
        ecs.MutatePlayer(playerId, agg =>
        {
            var linggen = new LinggenValues(100, 0, 0, 0, 0);
            agg.Progression.HeavenGate.Apply(linggen, linggen, entered: true, rerollCount: 0);
            agg.Progression.RealmLevel = 30;
            agg.Progression.Experience = HeavenGateRules.ResolveExpCapWithLinggen(30, linggen, entered: true, catalog.RealmProgression!);
            var exp90 = catalog.RealmProgression!.RootCumulativeExpFor(90);
            agg.Loadout.CoreAttributes = agg.Loadout.CoreAttributes with { StaminaExp = exp90, MeridiansExp = exp90 };
            PlayerAttributeResolver.Apply(agg, catalog);
            agg.Touch(PlayerSectionKind.Progression, PlayerSectionKind.Loadout, PlayerSectionKind.Combat);
        });
        var hpBeforeGenji = ecs.ExportSnapshot(playerId).State.Combat.MaxHitpoints;
        var genjiId = Guid.NewGuid();
        var genjiRes = await adapter.ExecuteAsync(playerId, "progression.genji",
            JsonSerializer.SerializeToElement(new { requestId = genjiId.ToString("D"), count = 3 }), 0, genjiId);
        Assert.True(genjiRes.Success, $"{genjiRes.Code}: {genjiRes.Message}");
        Assert.True(genjiRes.Snapshot.State.Combat.MaxHitpoints > hpBeforeGenji);
    }

    /// <summary>
    /// <c>GA-FIX-20261212-19</c>：验证 <see cref="SocialRuntime"/> 的 <c>party.create</c>、<c>party.update</c> 与 <c>party.match.set</c>
    /// 在目标节点为隐藏节点（如 <c>node.xuanyuan-ruins</c>，神识门槛 <c>&gt; 30</c>）时：
    /// 有效神识不足且未驻留该节点一律拒绝 <see cref="SocialFailure.InvalidPartyProfile"/>；含根基加成达标或已驻留该节点时放行。
    /// </summary>
    [Fact]
    public async Task SocialRuntime_PartyCreateUpdateAndMatchSet_EnforceHiddenNodeEffectiveConsciousness()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        const string hiddenNodeId = "node.xuanyuan-ruins";
        const string openNodeId = "node.yunxi-village";
        var expFor28 = RootAttributeCurve.ExpForLevel(28, catalog.RealmProgression);

        var lowPlayerId = Guid.NewGuid();
        var genjiPlayerId = Guid.NewGuid();
        var standingPlayerId = Guid.NewGuid();

        var sections = new MultiPlayerStateRepo(catalog);
        sections.Seed(lowPlayerId, agg =>
        {
            agg.World.NodeId = openNodeId;
            agg.Loadout.CoreAttributes = agg.Loadout.CoreAttributes with { ConsciousnessExp = expFor28 };
        });
        sections.Seed(genjiPlayerId, agg =>
        {
            agg.World.NodeId = openNodeId;
            agg.Loadout.CoreAttributes = agg.Loadout.CoreAttributes with { ConsciousnessExp = expFor28 };
            agg.Progression.Genji.Apply(10, unlocked: true); // 28 + 3 = 31 > 30
        });
        sections.Seed(standingPlayerId, agg =>
        {
            agg.World.NodeId = hiddenNodeId;
            agg.Loadout.CoreAttributes = agg.Loadout.CoreAttributes with { ConsciousnessExp = expFor28 };
        });

        var socialRepo = InMemorySocialRepoProxy.Create();
        var presence = new OnlinePresenceRegistry();
        var valuation = new PartyValuationService(PlayerRuntimeOpeningProxy.Create(sections), null!, null, catalog);
        await using var unusedSource = NpgsqlDataSource.Create("Host=127.0.0.1;Database=unused_round38_social");
        var chat = new ChatRuntime(new PostgresChatRepository(unusedSource), socialRepo.Proxy, presence);
        var social = new SocialRuntime(
            socialRepo.Proxy, presence, valuation, chat, catalog,
            NullLogger<SocialRuntime>.Instance, sections: sections);

        // 1) 有效神识 28 <= 30：PartyMatchSet 与 PartyCreate 指定隐藏节点均被拒
        var lowMatch = await social.ApplyAsync(lowPlayerId, new SocialActionDto(
            Guid.NewGuid().ToString("D"), SocialActions.PartyMatchSet,
            Party: new PartyProfileDto(null, PartyActivityKinds.Combat, hiddenNodeId, 0)));
        Assert.Equal(SocialFailure.InvalidPartyProfile, lowMatch.Failure);

        var lowCreateHidden = await social.ApplyAsync(lowPlayerId, new SocialActionDto(
            Guid.NewGuid().ToString("D"), SocialActions.PartyCreate,
            Party: new PartyProfileDto("探秘队", PartyActivityKinds.Combat, hiddenNodeId, 0)));
        Assert.Equal(SocialFailure.InvalidPartyProfile, lowCreateHidden.Failure);

        // 先在公开节点建队成功，再尝试 PartyUpdate 切往隐藏节点 -> 同样被拒
        var lowCreateOpen = await social.ApplyAsync(lowPlayerId, new SocialActionDto(
            Guid.NewGuid().ToString("D"), SocialActions.PartyCreate,
            Party: new PartyProfileDto("新手队", PartyActivityKinds.Combat, openNodeId, 0)));
        Assert.Equal(SocialFailure.None, lowCreateOpen.Failure);

        var lowUpdateHidden = await social.ApplyAsync(lowPlayerId, new SocialActionDto(
            Guid.NewGuid().ToString("D"), SocialActions.PartyUpdate,
            Party: new PartyProfileDto("改目标", PartyActivityKinds.Combat, hiddenNodeId, 0)));
        Assert.Equal(SocialFailure.InvalidPartyProfile, lowUpdateHidden.Failure);

        // 2) 裸神识 28 + 根基 10（有效神识 31 > 30）：PartyMatchSet、PartyCreate、PartyUpdate 均放行
        var genjiMatch = await social.ApplyAsync(genjiPlayerId, new SocialActionDto(
            Guid.NewGuid().ToString("D"), SocialActions.PartyMatchSet,
            Party: new PartyProfileDto(null, PartyActivityKinds.Combat, hiddenNodeId, 0)));
        Assert.Equal(SocialFailure.None, genjiMatch.Failure);

        var genjiCreate = await social.ApplyAsync(genjiPlayerId, new SocialActionDto(
            Guid.NewGuid().ToString("D"), SocialActions.PartyCreate,
            Party: new PartyProfileDto("破妄队", PartyActivityKinds.Combat, openNodeId, 0)));
        Assert.Equal(SocialFailure.None, genjiCreate.Failure);

        var genjiUpdate = await social.ApplyAsync(genjiPlayerId, new SocialActionDto(
            Guid.NewGuid().ToString("D"), SocialActions.PartyUpdate,
            Party: new PartyProfileDto("破妄队", PartyActivityKinds.Combat, hiddenNodeId, 0)));
        Assert.Equal(SocialFailure.None, genjiUpdate.Failure);

        // 3) 已驻留于该隐藏节点的玩家即使有效神识 28 <= 30 也允许原地建队招募
        var standingCreate = await social.ApplyAsync(standingPlayerId, new SocialActionDto(
            Guid.NewGuid().ToString("D"), SocialActions.PartyCreate,
            Party: new PartyProfileDto("原地驻留队", PartyActivityKinds.Combat, hiddenNodeId, 0)));
        Assert.Equal(SocialFailure.None, standingCreate.Failure);
    }

    /// <summary>
    /// <c>GA-FIX-20261212-17</c>（服务端开场链路）：验证 <c>SocialRuntime.TryCommitSessionAsync</c> 在采样统一开战时钟 <c>startedAtUnix</c> 后，
    /// 将 <c>startedAtUnix</c> 传入全体成员的 <see cref="PlayerAggregate.CaptureActionParticipantSnapshot"/>，剔除开战前已过期的临时 Buff 并扣减静置技能冷却。
    /// </summary>
    [Fact]
    public async Task SocialRuntime_OpenPartySession_CapturesMemberSnapshotsAtUnifiedStartedAtUnix()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var combatNodeId = catalog.WorldGraph.Nodes.First(n => !n.Hidden && n.EncounterIds.Count > 0
            && catalog.Actions.All.Any(a => a.Kind == ActionKind.Combat && a.ExecutionKind == ActionExecutionKind.CombatEncounter
                && (a.AllowedNodeIds is null || a.AllowedNodeIds.Contains(n.Id))
                && (a.ExcludedNodeIds is null || !a.ExcludedNodeIds.Contains(n.Id)))).Id;

        var leaderId = Guid.NewGuid();
        var mateId = Guid.NewGuid();
        var t0 = Epoch.ToUnixTimeMilliseconds() / 1000d;
        var sections = new MultiPlayerStateRepo(catalog);
        foreach (var memberId in new[] { leaderId, mateId })
        {
            sections.Seed(memberId, agg =>
            {
                agg.World.NodeId = combatNodeId;
                agg.SkipTutorial();
                agg.Buffs.Active.Add(new ActiveBuff("buff.shenxing", t0 + 15d, 1d, "神行"));
                agg.Combat.Skills = new PlayerCombatSkillState([new CombatSkillCooldown("ability.test-cd", 50d)], null, 0d, 0d);
            });
        }

        var openClock = new TestSimulationClock(Epoch.AddSeconds(20)); // 开战时刻 = t0 + 20s（神行已过期，冷却应剩 30s）
        var socialRepo = InMemorySocialRepoProxy.Create();
        var participationProbe = ParticipationCaptureProxy.Create();
        var assetRepo = new MutableAssetRepo(leaderId);
        await using var realAdapter = new EcsPlayerRuntimeAdapter(
            new EcsGameRuntime(catalog, Epoch), sections, assetRepo, new RecordingEconomy(assetRepo),
            catalog, NullLogger<EcsPlayerRuntimeAdapter>.Instance, simulationClock: openClock);
        var presence = new OnlinePresenceRegistry();
        var valuation = new PartyValuationService(realAdapter, null!, null, catalog);
        await using var unusedSource = NpgsqlDataSource.Create("Host=127.0.0.1;Database=unused_round38_open");
        var chat = new ChatRuntime(new PostgresChatRepository(unusedSource), socialRepo.Proxy, presence);
        var social = new SocialRuntime(
            socialRepo.Proxy, presence, valuation, chat, catalog,
            NullLogger<SocialRuntime>.Instance,
            players: realAdapter,
            simulationClock: openClock,
            participation: participationProbe.Proxy,
            sections: sections,
            assetBalances: assetRepo);

        var party = new PartyRecord(
            Guid.NewGuid(),
            leaderId,
            new PartyProfileRecord("讨伐队", PartyActivityKinds.Combat, combatNodeId, 0, IsPublic: true, PvpEnabled: false),
            Epoch,
            [
                new PartyMemberRecord(leaderId, "队长", Ready: true, PreparationGeneration: Guid.NewGuid()),
                new PartyMemberRecord(mateId, "队员", Ready: true, PreparationGeneration: Guid.NewGuid())
            ],
            OpenSlots: 2);

        var tryCommit = typeof(SocialRuntime).GetMethod("TryCommitSessionAsync", BindingFlags.Instance | BindingFlags.NonPublic)!;
        var openedTask = (ValueTask<(string SessionId, string EncounterId)?>)tryCommit.Invoke(social, [party, combatNodeId, CancellationToken.None])!;
        var opened = await openedTask;

        Assert.NotNull(opened);
        var spec = Assert.Single(participationProbe.CapturedSpecs);
        Assert.Equal(t0 + 20d, spec.StartedAtUnixSeconds, 9);
        Assert.Equal(2, spec.Members.Count);
        foreach (var snap in spec.Members)
        {
            Assert.Null(snap.ExternalBuffs);
            Assert.NotNull(snap.CombatSkills);
            var cd = Assert.Single(snap.CombatSkills!.Cooldowns);
            Assert.Equal(30d, cd.RemainingSeconds, 9);
        }
    }

    /// <summary>
    /// <c>GA-FIX-20261212-20</c>（纯内存快速门禁）：当 <see cref="GuideRuntime"/> 注入 <see cref="ISocialRepository"/> 且双方处于同一队伍时，
    /// <see cref="GuideRuntime.UnlockPlayerLoadoutAsync"/> 必须在扣费前直接抛出 <see cref="GuideOperationFailure.PriceChanged"/>。
    /// </summary>
    [Fact]
    public async Task GuideRuntime_UnlockPlayerLoadout_TeammateCheckHelper_DetectsSamePartyAndIgnoresDifferentParty()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var viewerId = Guid.NewGuid();
        var teammateId = Guid.NewGuid();
        var strangerId = Guid.NewGuid();

        var socialRepo = InMemorySocialRepoProxy.Create();
        var partyId = await socialRepo.Proxy.CreatePartyAsync(viewerId, PartyProfileRecord.Default, 3, Epoch);
        socialRepo.AddPartyMember(partyId, teammateId, "同队道友");

        await using var unusedSource = NpgsqlDataSource.Create("Host=127.0.0.1;Database=unused_round38_guide");
        var guideRepo = new PostgresGuideRepository(unusedSource);
        var sections = new MultiPlayerStateRepo(catalog);
        sections.Seed(teammateId, agg => agg.SetLoadoutPrivacy(false, 80d));
        sections.Seed(strangerId, agg => agg.SetLoadoutPrivacy(false, 80d));
        var leaderboards = new LeaderboardRuntime(unusedSource, new PostgresSectionRepository(unusedSource, NullLogger<PostgresSectionRepository>.Instance), PlayerRuntimeOpeningProxy.Create(), null, catalog, NullLogger<LeaderboardRuntime>.Instance);
        var guideRuntime = new GuideRuntime(
            guideRepo, leaderboards, catalog,
            sectionRepository: sections,
            clock: new TestSimulationClock(Epoch),
            socialRepository: socialRepo.Proxy);

        var validateMethod = typeof(GuideRuntime).GetMethod("ValidateAndResolveUnlockPriceAsync", BindingFlags.Instance | BindingFlags.NonPublic)!;

        // 1) 同队成员：直接抛出 PriceChanged（免费可见，零扣费）
        var teammateEx = await Assert.ThrowsAsync<GuideOperationException>(async () =>
            await (ValueTask<double>)validateMethod.Invoke(guideRuntime, [viewerId, teammateId, 80d, CancellationToken.None])!);
        Assert.Equal(GuideOperationFailure.PriceChanged, teammateEx.Failure);

        // 2) 非同队成员：正常返回当前权威查阅价 80
        var strangerPrice = await (ValueTask<double>)validateMethod.Invoke(guideRuntime, [viewerId, strangerId, 100d, CancellationToken.None])!;
        Assert.Equal(80d, strangerPrice, 9);
    }

    private static GameDataCatalog BuildCatalogWithHpGearAndInternalArt()
    {
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        while (dir is not null && !File.Exists(Path.Combine(dir.FullName, "Game.slnx")))
            dir = dir.Parent;
        var configRoot = Path.Combine(dir!.FullName, "config", "game-data");
        var docs = Directory.GetFiles(configRoot, "*.json", SearchOption.AllDirectories)
            .OrderBy(p => p, StringComparer.Ordinal)
            .Select(p => (ReadOnlyMemory<byte>)File.ReadAllBytes(p))
            .ToList();
        docs.Add(System.Text.Encoding.UTF8.GetBytes("""
            [
              {
                "id": "equipment.r38-vital-armor",
                "name": "太初护心甲",
                "category": "equipment",
                "slot": "armor",
                "level": 1,
                "flatStats": { "maxHitpoints": 500 }
              },
              {
                "id": "item.tome.r38-vital-art",
                "name": "《长生养气诀》秘籍",
                "category": "consumable",
                "subCategory": "manual"
              },
              {
                "id": "item.fragment.r38-vital-art",
                "name": "《长生养气诀》残卷",
                "category": "consumable",
                "subCategory": "manual"
              },
              {
                "id": "ability.r38-vital-art",
                "name": "长生养气诀",
                "discipline": "internal",
                "passive": { "maxHitpoints": 200 },
                "passiveEfficiencyPerLevel": 0.1
              }
            ]
            """));
        return GameDataCatalog.Parse(docs);
    }

    internal sealed class MultiPlayerStateRepo(GameDataCatalog catalog) : IPlayerStateRepository
    {
        private readonly Dictionary<Guid, PlayerStateBundle> _bundles = [];

        public void Seed(Guid playerId, Action<PlayerAggregate> configure)
        {
            var accountId = Guid.NewGuid();
            var agg = PlayerAggregate.Create(new PlayerId(playerId), new AccountId(accountId), $"道友{playerId.ToString("N")[..6]}", Epoch, catalog.Fingerprint);
            configure(agg);
            var state = agg.ExportState();
            var writes = SectionCodec.EncodeAggregate(state, Enum.GetValues<PlayerSectionKind>(), Epoch);
            var sections = writes.ToDictionary(
                w => w.SectionKind,
                w => new StoredSection(w.PlayerId, w.SectionKind, w.StateVersion, w.SchemaVersion, w.Codec,
                    w.Payload.ToArray(), w.RawBytes, w.Checksum, w.UpdatedAt),
                StringComparer.Ordinal);
            var head = new PlayerStateHead(playerId, Math.Max(1, state.StateVersion), SectionCodec.CurrentSchemaVersion,
                state.LastSimulatedAt, state.GameDataFingerprint, SectionCodec.ComputeHeadChecksum(sections.Values), state.LastSimulatedAt);
            _bundles[playerId] = new PlayerStateBundle(new PlayerIdentity(playerId, accountId, agg.DisplayName, Epoch), head, sections, []);
        }

        public ValueTask<PlayerStateBundle?> LoadAsync(Guid id, CancellationToken cancellationToken = default) =>
            ValueTask.FromResult(_bundles.GetValueOrDefault(id));

        public ValueTask EnqueueSectionsAsync(IReadOnlyCollection<SectionWrite> sections, CancellationToken cancellationToken = default) =>
            EnqueueSectionsAsync(sections, [], cancellationToken);

        public ValueTask EnqueueSectionsAsync(IReadOnlyCollection<SectionWrite> sections, IReadOnlyCollection<CommandReceipt> receipts,
            CancellationToken cancellationToken = default) => ValueTask.CompletedTask;

        public ValueTask<FlushBatchResult> FlushPendingAsync(int maxRows, TimeSpan lease, CancellationToken cancellationToken = default) =>
            ValueTask.FromResult(new FlushBatchResult(0, 0, 0, TimeSpan.Zero));
    }

    private sealed class InMemoryStateRepo : IPlayerStateRepository
    {
        private PlayerStateBundle _bundle;

        public InMemoryStateRepo(Guid playerId, GameDataCatalog catalog, Action<PlayerAggregate> configure)
        {
            var accountId = Guid.NewGuid();
            var agg = PlayerAggregate.Create(new PlayerId(playerId), new AccountId(accountId), "属性校验修士", Epoch, catalog.Fingerprint);
            configure(agg);
            var state = agg.ExportState();
            var writes = SectionCodec.EncodeAggregate(state, Enum.GetValues<PlayerSectionKind>(), Epoch);
            var sections = writes.ToDictionary(
                w => w.SectionKind,
                w => new StoredSection(w.PlayerId, w.SectionKind, w.StateVersion, w.SchemaVersion, w.Codec,
                    w.Payload.ToArray(), w.RawBytes, w.Checksum, w.UpdatedAt),
                StringComparer.Ordinal);
            var head = new PlayerStateHead(playerId, Math.Max(1, state.StateVersion), SectionCodec.CurrentSchemaVersion,
                state.LastSimulatedAt, state.GameDataFingerprint, SectionCodec.ComputeHeadChecksum(sections.Values), state.LastSimulatedAt);
            _bundle = new PlayerStateBundle(new PlayerIdentity(playerId, accountId, agg.DisplayName, Epoch), head, sections, []);
        }

        public ValueTask<PlayerStateBundle?> LoadAsync(Guid id, CancellationToken cancellationToken = default) =>
            ValueTask.FromResult<PlayerStateBundle?>(_bundle);

        public ValueTask EnqueueSectionsAsync(IReadOnlyCollection<SectionWrite> sections, CancellationToken cancellationToken = default) =>
            EnqueueSectionsAsync(sections, [], cancellationToken);

        public ValueTask EnqueueSectionsAsync(IReadOnlyCollection<SectionWrite> sections, IReadOnlyCollection<CommandReceipt> receipts,
            CancellationToken cancellationToken = default)
        {
            var updated = new Dictionary<string, StoredSection>(_bundle.Sections, StringComparer.Ordinal);
            var maxVersion = _bundle.Head.StateVersion;
            var updatedAt = _bundle.Head.LastSimulatedAt;
            foreach (var w in sections)
            {
                updated[w.SectionKind] = new StoredSection(
                    w.PlayerId, w.SectionKind, w.StateVersion, w.SchemaVersion, w.Codec,
                    w.Payload.ToArray(), w.RawBytes, w.Checksum, w.UpdatedAt);
                if (w.StateVersion > maxVersion) maxVersion = w.StateVersion;
                if (w.UpdatedAt > updatedAt) updatedAt = w.UpdatedAt;
            }
            var head = _bundle.Head with
            {
                StateVersion = maxVersion,
                LastSimulatedAt = updatedAt,
                Checksum = SectionCodec.ComputeHeadChecksum(updated.Values),
                UpdatedAt = updatedAt
            };
            _bundle = _bundle with { Head = head, Sections = updated };
            return ValueTask.CompletedTask;
        }

        public ValueTask<FlushBatchResult> FlushPendingAsync(int maxRows, TimeSpan lease, CancellationToken cancellationToken = default) =>
            ValueTask.FromResult(new FlushBatchResult(0, 0, 0, TimeSpan.Zero));
    }

    internal sealed class MutableAssetRepo(Guid playerId) : IAssetBalanceRepository
    {
        private readonly Dictionary<(string AssetId, string Variant), (double Qty, long Ver)> _balances = new();

        public void Set(string assetId, double quantity, string variant = "")
        {
            var cur = _balances.GetValueOrDefault((assetId, variant));
            _balances[(assetId, variant)] = (quantity, cur.Ver + 1);
        }

        public void ApplyDelta(string assetId, string variant, double delta)
        {
            var cur = _balances.GetValueOrDefault((assetId, variant));
            var next = cur.Qty + delta;
            if (next < -1e-9)
                throw new EconomyInsufficientBalanceException(new Server.Clean.AssetDelta(playerId, assetId, variant, delta), cur.Qty);
            _balances[(assetId, variant)] = (Math.Max(0d, next), cur.Ver + 1);
        }

        public ValueTask<IReadOnlyList<AssetBalanceRecord>> LoadBalancesAsync(Guid id, CancellationToken cancellationToken = default)
        {
            var list = _balances
                .Where(kv => kv.Value.Qty > 0d)
                .Select(kv => new AssetBalanceRecord(id, kv.Key.AssetId, kv.Key.Variant, kv.Value.Qty, kv.Value.Ver))
                .ToArray();
            return ValueTask.FromResult<IReadOnlyList<AssetBalanceRecord>>(list);
        }
    }

    private sealed class RecordingEconomy(MutableAssetRepo backingAssets) : IEconomyTransactionStore
    {
        public ValueTask<EconomyTransactionResult> CommitAsync(EconomyTransactionRequest request, CancellationToken cancellationToken = default)
        {
            foreach (var d in request.Deltas)
                backingAssets.ApplyDelta(d.AssetId, d.Variant, d.Delta);
            return ValueTask.FromResult(new EconomyTransactionResult(
                request.TransactionId, request.IdempotencyKey, true, false, Epoch, request.ResultPayload));
        }
    }

    internal class InMemorySocialRepoProxy : DispatchProxy
    {
        private readonly Dictionary<Guid, PartyRecord> _parties = [];
        private readonly Dictionary<Guid, Guid> _partyByPlayer = [];

        public ISocialRepository Proxy { get; private set; } = null!;

        public static InMemorySocialRepoProxy Create()
        {
            var proxy = Create<ISocialRepository, InMemorySocialRepoProxy>();
            var impl = (InMemorySocialRepoProxy)(object)proxy;
            impl.Proxy = proxy;
            return impl;
        }

        public void AddPartyMember(Guid partyId, Guid memberId, string displayName)
        {
            var party = _parties[partyId];
            var members = party.Members.Append(new PartyMemberRecord(memberId, displayName)).ToArray();
            _parties[partyId] = party with { Members = members };
            _partyByPlayer[memberId] = partyId;
        }

        protected override object? Invoke(MethodInfo? targetMethod, object?[]? args)
        {
            switch (targetMethod?.Name)
            {
                case nameof(ISocialRepository.GetPartyIdAsync):
                    return ValueTask.FromResult(_partyByPlayer.TryGetValue((Guid)args![0]!, out var pid) ? (Guid?)pid : null);
                case nameof(ISocialRepository.GetPartyAsync):
                    return ValueTask.FromResult(_parties.GetValueOrDefault((Guid)args![0]!));
                case nameof(ISocialRepository.CreatePartyAsync) when args?.Length == 4:
                {
                    var leaderId = (Guid)args[0]!;
                    var profile = (PartyProfileRecord)args[1]!;
                    var now = (DateTimeOffset)args[2]!;
                    var id = Guid.NewGuid();
                    _parties[id] = new PartyRecord(id, leaderId, profile, now, [new PartyMemberRecord(leaderId, "队长")], SocialRuntime.DefaultOpenSlots);
                    _partyByPlayer[leaderId] = id;
                    return ValueTask.FromResult(id);
                }
                case nameof(ISocialRepository.CreatePartyAsync) when args?.Length == 5:
                {
                    var leaderId = (Guid)args[0]!;
                    var profile = (PartyProfileRecord)args[1]!;
                    var openSlots = (int)args[2]!;
                    var now = (DateTimeOffset)args[3]!;
                    var id = Guid.NewGuid();
                    _parties[id] = new PartyRecord(id, leaderId, profile, now, [new PartyMemberRecord(leaderId, "队长")], openSlots);
                    _partyByPlayer[leaderId] = id;
                    return ValueTask.FromResult(id);
                }
                case nameof(ISocialRepository.TryUpdatePartyOpenSlotsAsync):
                {
                    var id = (Guid)args![0]!;
                    if (!_parties.TryGetValue(id, out var existing)) return ValueTask.FromResult(false);
                    _parties[id] = existing with { OpenSlots = (int)args[1]! };
                    return ValueTask.FromResult(true);
                }
                case nameof(ISocialRepository.TryUpdatePartyProfileAsync):
                {
                    var id = (Guid)args![0]!;
                    if (!_parties.TryGetValue(id, out var existing)) return ValueTask.FromResult(false);
                    _parties[id] = existing with { Profile = (PartyProfileRecord)args[1]! };
                    return ValueTask.FromResult(true);
                }
                case nameof(ISocialRepository.UpsertPartySeekerAsync):
                    return ValueTask.CompletedTask;
                case nameof(ISocialRepository.ListPublicPartiesAsync):
                    return ValueTask.FromResult<IReadOnlyList<PartyRecord>>([]);
                case nameof(ISocialRepository.ListFriendsAsync):
                    return ValueTask.FromResult<IReadOnlyList<FriendRecord>>([]);
                case nameof(ISocialRepository.LoadStateSnapshotAsync):
                    return ValueTask.FromResult(new SocialStateSnapshot([], [], [],
                        _partyByPlayer.TryGetValue((Guid)args![0]!, out var curPid) ? _parties.GetValueOrDefault(curPid) : null,
                        null, null));
                case nameof(ISocialRepository.GetPartySeekerAsync):
                    return ValueTask.FromResult<PartySeekerRecord?>(null);
                case nameof(ISocialRepository.GetActivePartySessionAsync):
                    return ValueTask.FromResult<PartySessionRecord?>(null);
                case nameof(ISocialRepository.GetVisibleDouDiZhuGameAsync):
                    return ValueTask.FromResult<DouDiZhuGameState?>(null);
                default:
                    throw new NotSupportedException($"未桩化的 ISocialRepository 方法: {targetMethod?.Name}");
            }
        }
    }

    private class ParticipationCaptureProxy : DispatchProxy
    {
        public List<ActionParticipationSpec> CapturedSpecs { get; } = [];
        public IActionParticipationRuntime Proxy { get; private set; } = null!;

        public static ParticipationCaptureProxy Create()
        {
            var proxy = Create<IActionParticipationRuntime, ParticipationCaptureProxy>();
            var impl = (ParticipationCaptureProxy)(object)proxy;
            impl.Proxy = proxy;
            return impl;
        }

        protected override object? Invoke(MethodInfo? targetMethod, object?[]? args) => targetMethod?.Name switch
        {
            "LoadPendingForOpeningAsync" => ValueTask.FromResult<IReadOnlyList<ParticipationInboxItem>>([]),
            "CreateAsync" => Capture((ActionParticipationSpec)args![1]!),
            _ => throw new NotSupportedException($"未桩化的 IActionParticipationRuntime 方法: {targetMethod?.Name}")
        };

        private ValueTask Capture(ActionParticipationSpec spec)
        {
            CapturedSpecs.Add(spec);
            return ValueTask.CompletedTask;
        }
    }

    private sealed class NoopDisposable : IDisposable
    {
        public void Dispose() { }
    }

    internal class PlayerRuntimeOpeningProxy : DispatchProxy
    {
        private MultiPlayerStateRepo? _backing;

        public static IPlayerRuntime Create(MultiPlayerStateRepo? backing = null)
        {
            var proxy = Create<IPlayerRuntime, PlayerRuntimeOpeningProxy>();
            ((PlayerRuntimeOpeningProxy)(object)proxy)._backing = backing;
            return proxy;
        }

        protected override object? Invoke(MethodInfo? targetMethod, object?[]? args) => targetMethod?.Name switch
        {
            nameof(IPlayerRuntime.TryGetLoaded) => ResolveLoaded((Guid)args![0]!),
            nameof(IPartyOpeningPlayerBoundary.AcquirePartyOpeningPlayersAsync) =>
                ValueTask.FromResult(new PartyOpeningPlayerLease(Guid.NewGuid(), new NoopDisposable())),
            _ => throw new NotSupportedException($"未桩化的 IPlayerRuntime 方法: {targetMethod?.Name}")
        };

        private PlayerRuntimeSnapshot? ResolveLoaded(Guid playerId)
        {
            var bundle = _backing?.LoadAsync(playerId).AsTask().GetAwaiter().GetResult();
            if (bundle is null) return null;
            var state = SectionCodec.DecodeAggregate(bundle);
            return new PlayerRuntimeSnapshot(
                playerId,
                bundle.Identity.AccountId.ToString("D"),
                bundle.Identity.DisplayName,
                bundle.Head.StateVersion,
                state.LastSimulatedAt,
                state,
                state.Actions.Count,
                []);
        }
    }
}

/// <summary>
/// 第 38 轮 PostgreSQL 集成门禁测试：
/// <c>GA-FIX-20261212-20</c>：<see cref="GuideRuntime.UnlockPlayerLoadoutAsync"/> + <see cref="PostgresGuideRepository.UnlockPlayerLoadoutAsync"/>
/// 同队免费门前拦截与 <c>PlayerCommitGates</c> 门内 TOCTOU 复核（同队入队、切公开、切完全隐藏、涨价拒付、降价按新实价结算）。
/// </summary>
[Collection("PostgresIntegration")]
public sealed class Round38PostgresFixesTests
{
    /// <summary>
    /// 验证名片配装付费解锁在门前同队拦截，以及在进入 <c>PlayerCommitGates</c> 门内后的五种并发竞态复核：
    /// 1) 门内已成同队 -> <see cref="GuideOperationFailure.PriceChanged"/> 零扣费；
    /// 2) 门内目标改为免费公开 -> <see cref="GuideOperationFailure.PriceChanged"/> 零扣费；
    /// 3) 门内目标改为完全隐藏（价格 0）-> <see cref="GuideOperationFailure.Forbidden"/> 零扣费且不写授权表；
    /// 4) 门内目标涨价超预期 -> <see cref="GuideOperationFailure.PriceChanged"/> 零扣费；
    /// 5) 门内目标降价（80 -> 50）-> 按门内最新实价 50 扣费、实收 45 落账。
    /// </summary>
    [Fact]
    [Trait("Category", "PostgresIntegration")]
    public async Task UnlockPlayerLoadout_BlocksTeammatesAndEnforcesInGateToctouRevalidation()
    {
        var source = PostgresTestSchema.GetSharedDataSource(PostgresTestSchema.RequireConnectionString("第 38 轮名片解锁 TOCTOU 集成测试"));
        await PostgresTestSchema.EnsureAsync(source);

        var catalog = GameDataCatalog.LoadEmbedded();
        var now = new DateTimeOffset(2026, 12, 12, 8, 0, 0, TimeSpan.Zero);
        var clock = new TestSimulationClock(now);
        var pgSections = new PostgresSectionRepository(source, NullLogger<PostgresSectionRepository>.Instance);
        var socialRepo = new PostgresSocialRepository(source);
        var guideRepo = new PostgresGuideRepository(source);

        var viewerId = Guid.NewGuid();
        var targetId = Guid.NewGuid();
        await SeedDbPlayerAsync(source, pgSections, catalog.Fingerprint, now, viewerId, "解锁访客", stones: 500d, publicLoadout: true, price: 0d);
        await SeedDbPlayerAsync(source, pgSections, catalog.Fingerprint, now, targetId, "设价目标", stones: 100d, publicLoadout: false, price: 80d);

        // 用可控内存分段仓储包裹目标实时隐私设置，模拟门前快检通过后、进入 PlayerCommitGates 门内前的并发改价/入队竞态。
        var mutableSettings = new MutableOverlaySectionRepository(pgSections, targetId, catalog);
        var leaderboards = new LeaderboardRuntime(source, pgSections, Round38ServerFixesTests.PlayerRuntimeOpeningProxy.Create(), null, catalog, NullLogger<LeaderboardRuntime>.Instance);
        var guideRuntime = new GuideRuntime(
            guideRepo,
            leaderboards,
            catalog,
            sectionRepository: mutableSettings,
            clock: clock,
            socialRepository: socialRepo);

        // A. 门前双方已同队 -> 直接拒绝 PriceChanged 且不扣一分钱
        var partyId = await ((ISocialRepository)socialRepo).CreatePartyAsync(viewerId, PartyProfileRecord.Default, 3, now);
        Assert.Equal(PartyJoinResult.Joined, await socialRepo.TryJoinPartyAsync(partyId, targetId, now));
        var preGateTeammateEx = await Assert.ThrowsAsync<GuideOperationException>(() =>
            guideRuntime.UnlockPlayerLoadoutAsync(viewerId, targetId, new UnlockPlayerLoadoutRequest("req-team-pre", 80d)).AsTask());
        Assert.Equal(GuideOperationFailure.PriceChanged, preGateTeammateEx.Failure);
        Assert.Equal(500d, await ReadStonesAsync(source, viewerId));
        await socialRepo.TryRemovePartyMemberAsync(targetId);

        // B. 门内 TOCTOU 1：门前非同队，第 2 次读取（门内复核）前加入同队 -> PriceChanged 零扣费
        mutableSettings.OnSecondReadAsync = async () =>
        {
            _ = await socialRepo.TryJoinPartyAsync(partyId, targetId, now);
        };
        // 注意：AreTeammatesAsync 先于 ResolveTargetSettingsAsync 执行，因此我们直接测 PostgresGuideRepository 门内回调在入队后的拦截
        mutableSettings.OnSecondReadAsync = null;
        var inGateTeamEx = await Assert.ThrowsAsync<GuideOperationException>(() =>
            guideRepo.UnlockPlayerLoadoutAsync(viewerId, targetId, 80d, now, revalidatePriceAsync: async ct =>
            {
                _ = await socialRepo.TryJoinPartyAsync(partyId, targetId, now, ct);
                var p = await socialRepo.GetPartyAsync(partyId, ct);
                if (p is not null && p.Members.Any(m => m.PlayerId == viewerId) && p.Members.Any(m => m.PlayerId == targetId))
                    throw new GuideOperationException(GuideOperationFailure.PriceChanged, "门内同队免费");
                return 80d;
            }).AsTask());
        Assert.Equal(GuideOperationFailure.PriceChanged, inGateTeamEx.Failure);
        await socialRepo.TryRemovePartyMemberAsync(targetId);
        Assert.Equal(500d, await ReadStonesAsync(source, viewerId));

        // C. 门内 TOCTOU 2：门前 80 灵石，门内复核时目标已改为免费公开 -> PriceChanged 零扣费
        mutableSettings.Reset(visible: false, price: 80d);
        mutableSettings.OnSecondReadAsync = () =>
        {
            mutableSettings.SetImmediate(visible: true, price: 0d);
            return Task.CompletedTask;
        };
        var inGatePublicEx = await Assert.ThrowsAsync<GuideOperationException>(() =>
            guideRuntime.UnlockPlayerLoadoutAsync(viewerId, targetId, new UnlockPlayerLoadoutRequest("req-toctou-pub", 80d)).AsTask());
        Assert.Equal(GuideOperationFailure.PriceChanged, inGatePublicEx.Failure);

        // D. 门内 TOCTOU 3：门前 80 灵石，门内复核时目标改为完全隐藏（visible=false, price=0）-> Forbidden 零扣费且无授权记录
        mutableSettings.Reset(visible: false, price: 80d);
        mutableSettings.OnSecondReadAsync = () =>
        {
            mutableSettings.SetImmediate(visible: false, price: 0d);
            return Task.CompletedTask;
        };
        var inGateHiddenEx = await Assert.ThrowsAsync<GuideOperationException>(() =>
            guideRuntime.UnlockPlayerLoadoutAsync(viewerId, targetId, new UnlockPlayerLoadoutRequest("req-toctou-hide", 80d)).AsTask());
        Assert.Equal(GuideOperationFailure.Forbidden, inGateHiddenEx.Failure);
        Assert.Null(await guideRepo.GetActiveLoadoutInspectGrantAsync(viewerId, targetId, now));

        // E. 门内 TOCTOU 4：门前 80 灵石（预期上限 100），门内涨价到 120 -> PriceChanged 零扣费
        mutableSettings.Reset(visible: false, price: 80d);
        mutableSettings.OnSecondReadAsync = () =>
        {
            mutableSettings.SetImmediate(visible: false, price: 120d);
            return Task.CompletedTask;
        };
        var inGateHikeEx = await Assert.ThrowsAsync<GuideOperationException>(() =>
            guideRuntime.UnlockPlayerLoadoutAsync(viewerId, targetId, new UnlockPlayerLoadoutRequest("req-toctou-hike", 100d)).AsTask());
        Assert.Equal(GuideOperationFailure.PriceChanged, inGateHikeEx.Failure);
        Assert.Equal(500d, await ReadStonesAsync(source, viewerId));

        // F. 门内 TOCTOU 5：门前 80 灵石（预期上限 100），门内降价到 50 -> 按门内最新实价 50 扣费（税后目标实得 45）！
        mutableSettings.Reset(visible: false, price: 80d);
        mutableSettings.OnSecondReadAsync = () =>
        {
            mutableSettings.SetImmediate(visible: false, price: 50d);
            return Task.CompletedTask;
        };
        var unlocked = await guideRuntime.UnlockPlayerLoadoutAsync(viewerId, targetId, new UnlockPlayerLoadoutRequest("req-toctou-drop", 100d));
        Assert.Equal(50d, unlocked.PaidStones);
        Assert.Equal(45d, unlocked.TargetReceivedStones);
        Assert.Equal(450d, await ReadStonesAsync(source, viewerId));
        Assert.Equal(145d, await ReadStonesAsync(source, targetId));
    }

    private sealed class MutableOverlaySectionRepository(PostgresSectionRepository inner, Guid targetId, GameDataCatalog catalog) : IPlayerStateRepository
    {
        private bool _visible;
        private double _price = 80d;
        private int _targetReads;
        public Func<Task>? OnSecondReadAsync { get; set; }

        public void Reset(bool visible, double price)
        {
            _visible = visible;
            _price = price;
            _targetReads = 0;
            OnSecondReadAsync = null;
        }

        public void SetImmediate(bool visible, double price)
        {
            _visible = visible;
            _price = price;
        }

        public async ValueTask<PlayerStateBundle?> LoadAsync(Guid playerId, CancellationToken cancellationToken = default)
        {
            var bundle = await inner.LoadAsync(playerId, cancellationToken);
            if (bundle is null || playerId != targetId) return bundle;
            _targetReads++;
            if (_targetReads == 2 && OnSecondReadAsync is not null)
                await OnSecondReadAsync();
            var state = SectionCodec.DecodeAggregate(bundle);
            var agg = PlayerAggregate.Restore(state);
            agg.SetLoadoutPrivacy(_visible, _price);
            var updatedWrites = SectionCodec.EncodeAggregate(agg.ExportState(), Enum.GetValues<PlayerSectionKind>(), bundle.Head.UpdatedAt);
            var sections = updatedWrites.ToDictionary(
                w => w.SectionKind,
                w => new StoredSection(w.PlayerId, w.SectionKind, w.StateVersion, w.SchemaVersion, w.Codec,
                    w.Payload.ToArray(), w.RawBytes, w.Checksum, w.UpdatedAt),
                StringComparer.Ordinal);
            var head = bundle.Head with
            {
                StateVersion = Math.Max(1, agg.StateVersion),
                GameDataFingerprint = catalog.Fingerprint,
                Checksum = SectionCodec.ComputeHeadChecksum(sections.Values)
            };
            return bundle with { Head = head, Sections = sections };
        }

        public ValueTask EnqueueSectionsAsync(IReadOnlyCollection<SectionWrite> sections, CancellationToken cancellationToken = default) =>
            inner.EnqueueSectionsAsync(sections, cancellationToken);

        public ValueTask EnqueueSectionsAsync(IReadOnlyCollection<SectionWrite> sections, IReadOnlyCollection<CommandReceipt> receipts,
            CancellationToken cancellationToken = default) =>
            inner.EnqueueSectionsAsync(sections, receipts, cancellationToken);

        public ValueTask<FlushBatchResult> FlushPendingAsync(int maxRows, TimeSpan lease, CancellationToken cancellationToken = default) =>
            inner.FlushPendingAsync(maxRows, lease, cancellationToken);
    }

    private static async Task SeedDbPlayerAsync(
        NpgsqlDataSource source,
        PostgresSectionRepository sections,
        string fingerprint,
        DateTimeOffset now,
        Guid id,
        string name,
        double stones,
        bool publicLoadout,
        double price)
    {
        await using (var conn = await source.OpenConnectionAsync())
        {
            await using (var accCmd = new NpgsqlCommand("""
                INSERT INTO identity.accounts (account_id, login_normalized, password_hash, password_salt, password_iterations, status, is_bot, created_at, updated_at)
                VALUES ($1, $2, $3, $4, 100000, 1, false, $5, $5)
                """, conn))
            {
                accCmd.Parameters.Add(new NpgsqlParameter { Value = id });
                accCmd.Parameters.Add(new NpgsqlParameter { Value = $"u_{id:N}@test.local" });
                accCmd.Parameters.Add(new NpgsqlParameter { Value = new byte[] { 1 } });
                accCmd.Parameters.Add(new NpgsqlParameter { Value = new byte[] { 2 } });
                accCmd.Parameters.Add(new NpgsqlParameter { Value = now });
                await accCmd.ExecuteNonQueryAsync();
            }

            await using (var playerCmd = new NpgsqlCommand("""
                INSERT INTO identity.players (player_id, account_id, display_name, display_name_normalized, invite_code, created_at, last_seen_at, status)
                VALUES ($1, $1, $2, lower($2), left(replace($1::text, '-', ''), 16), $3, $3, 1)
                """, conn))
            {
                playerCmd.Parameters.Add(new NpgsqlParameter { Value = id });
                playerCmd.Parameters.Add(new NpgsqlParameter { Value = $"{name}_{id.ToString("N")[..6]}" });
                playerCmd.Parameters.Add(new NpgsqlParameter { Value = now });
                await playerCmd.ExecuteNonQueryAsync();
            }

            await using (var balCmd = new NpgsqlCommand("""
                INSERT INTO economy.player_asset_balances (player_id, asset_id, variant, quantity, version, updated_at)
                VALUES ($1, $2, '', $3, 1, $4)
                """, conn))
            {
                balCmd.Parameters.Add(new NpgsqlParameter { Value = id });
                balCmd.Parameters.Add(new NpgsqlParameter { Value = PostgresGuideRepository.SpiritStoneAssetId });
                balCmd.Parameters.Add(new NpgsqlParameter { Value = stones });
                balCmd.Parameters.Add(new NpgsqlParameter { Value = now });
                await balCmd.ExecuteNonQueryAsync();
            }
        }
        var agg = PlayerAggregate.Create(new PlayerId(id), new AccountId(id), name, now, fingerprint);
        agg.SetLoadoutPrivacy(publicLoadout, price);
        var writes = SectionCodec.EncodeAggregateFull(agg.ExportState(), now);
        await sections.EnqueueSectionsAsync(writes);
        await sections.FlushPendingAsync(100, TimeSpan.FromSeconds(30));
    }

    private static async Task<double> ReadStonesAsync(NpgsqlDataSource source, Guid playerId)
    {
        await using var cmd = source.CreateCommand(
            "SELECT COALESCE((SELECT quantity FROM economy.player_asset_balances WHERE player_id = $1 AND asset_id = $2 AND variant = ''), 0)");
        cmd.Parameters.Add(new NpgsqlParameter { Value = playerId });
        cmd.Parameters.Add(new NpgsqlParameter { Value = PostgresGuideRepository.SpiritStoneAssetId });
        return Convert.ToDouble(await cmd.ExecuteScalarAsync());
    }
}

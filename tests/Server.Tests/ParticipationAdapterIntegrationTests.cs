using System.Net.WebSockets;
using System.Security.Claims;
using System.Text.Json;
using System.Threading.Channels;
using DaoHua.Ecs;
using Domain.Combat;
using Domain.Common;
using Domain.GameData;
using Domain.Persistence;
using Domain.Player;
using Domain.Simulation;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;
using Protocol;
using Server.Clean;
using Server.Clean.AccountAbuse;
using Server.Clean.Admission;
using Server.Clean.Checkin;
using Server.Clean.Social;
using Xunit;

namespace Server.Tests;

/// <summary>真实 PostgreSQL、会话宿主与跨分片成员适配器的完整结算装配链。</summary>
[Collection("PostgresIntegration")]
[Trait("Category", "PostgresIntegration")]
public sealed partial class ParticipationAdapterIntegrationTests
{
    [Fact]
    public async Task 元神已有秘境行动时本体不能再就绪组队秘境()
    {
        await using var fixture = await Fixture.CreateAsync(startSession: false);
        var social = await fixture.CreateSocialRuntimeAsync();
        var owner = fixture.Players[0];
        var dungeon = fixture.Catalog.Dungeons["dungeon.qingyun-secret-gorge"];
        Assert.True(await fixture.Social.TryUpdatePartyProfileAsync(fixture.PartyId, PartyProfileRecord.Default with
        {
            ActivityKind = PartyActivityKinds.Dungeon, DungeonId = dungeon.Id, NodeId = dungeon.NodeId
        }, fixture.StartedAt));
        Assert.True(await fixture.Social.TrySetPartyMemberReadyAsync(owner, false));
        await fixture.Adapter.MutateOwnedAsync(owner, player =>
        {
            player.Progression.RealmLevel = 67;
            player.Touch(PlayerSectionKind.Progression);
            var unit = YuanshenRules.Project(player.ExportState());
            YuanshenRules.Save(player, unit with { Actions = [new(Guid.NewGuid(), new(new(dungeon.Id), 1),
                fixture.StartedAt, ActionQueueStatus.Running, 0, 1, 0)] });
        });
        var ready = await fixture.ReadinessAsync(owner, SocialActions.PartyReady);
        Assert.False((await social.ApplyAsync(owner, ready)).Success);
        Assert.False((await fixture.Social.GetPartyAsync(fixture.PartyId))!.Members.Single(m => m.PlayerId == owner).Ready);
    }

    [Theory]
    [InlineData(1)]
    [InlineData(3)]
    public async Task 元神随队占一席但不新增玩家身份与收件箱(int players)
    {
        await using var fixture = await Fixture.CreateAsync(startSession: false);
        var social = await fixture.CreateSocialRuntimeAsync();
        var owner = fixture.Players[0];
        Assert.True(await fixture.Social.TrySetPartyMemberReadyAsync(owner, false));
        foreach (var member in fixture.Players.Skip(players))
            Assert.True(await fixture.Social.TryRemovePartyMemberAsync(member));
        Assert.True(await fixture.Social.TryUpdatePartyOpenSlotsAsync(fixture.PartyId, players + 1, fixture.StartedAt));
        var ready = (await fixture.ReadinessAsync(owner, SocialActions.PartyReady)) with { BringYuanshen = true };
        Assert.False((await social.ApplyAsync(owner, ready)).Success);
        await fixture.Adapter.MutateOwnedAsync(owner, player =>
        {
            player.Progression.RealmLevel = 67;
            player.Touch(PlayerSectionKind.Progression);
            PlayerAttributeResolver.Apply(player, fixture.Catalog);
        });
        Assert.True((await social.ApplyAsync(owner, ready)).Success);
        var session = Assert.IsType<PartySessionRecord>(await fixture.Social.GetActivePartySessionAsync(fixture.PartyId));
        try
        {
            Assert.Equal(players, session.MemberIds.Count);
            Assert.Equal(players + 1, (await fixture.Social.GetPartyAsync(fixture.PartyId))!.OccupiedSlots);
            Assert.False(await fixture.Social.TryUpdatePartyOpenSlotsAsync(fixture.PartyId, players, fixture.StartedAt));
            if (players == 1)
                Assert.Equal(PartyJoinResult.Full, await fixture.Social.TryJoinPartyAsync(fixture.PartyId, fixture.Players[1], fixture.StartedAt));
            Assert.Null(await fixture.Store.GetInvalidationReasonAsync(session.SessionId));
            var spec = JsonSerializer.Deserialize<ActionParticipationSpec>(session.SpecJson, PersistenceJson.Options)!;
            Assert.Equal(owner, Guid.Parse(Assert.Single(spec.Members, m => m.IsYuanshen).PlayerId));
            fixture.Clock.AdvanceTo(fixture.StartedAt.AddMinutes(1));
            await fixture.Adapter.AdvanceAllAsync(fixture.Clock.UtcNow);
            var state = fixture.Adapter.TryGetLoaded(owner)!.State;
            Assert.True(state.Actions[0].Participation!.BringYuanshen);
            Assert.NotNull(state.World.Yuanshen);
        }
        finally
        {
            await fixture.SqlAsync("DELETE FROM social.party_session_inbox WHERE session_id=$1", session.SessionId);
            await fixture.SqlAsync("DELETE FROM social.party_sessions WHERE session_id=$1", session.SessionId);
        }
    }

    /// <summary>三人只推进一个会话；离线回线消费既有结算，散场恢复各自原行动且不重奖。</summary>
    [Fact]
    public async Task ThreeMembersAcrossShardsConsumeOneAuthorityAndResumePersonalQueues()
    {
        await using var fixture = await Fixture.CreateAsync();
        Assert.Equal(2, fixture.Players.Select(player => fixture.Ecs.GetWorld(player)).Distinct().Count());
        foreach (var player in fixture.Players)
        {
            var state = fixture.Adapter.TryGetLoaded(player)!.State;
            Assert.Equal(fixture.SessionId, state.Actions[0].Participation!.Spec!.SessionId);
            Assert.Equal(fixture.PersonalActions[player], state.Actions[1].Id);
        }

        fixture.Clock.AdvanceTo(fixture.StartedAt.AddSeconds(60));
        await fixture.Adapter.AdvanceAllAsync(fixture.Clock.UtcNow);
        var checkpoint = (await fixture.Store.LoadAsync(fixture.SessionId))!;
        Assert.Equal(2, checkpoint.Version);
        Assert.Equal(0L, await fixture.SettlementTransactionCountAsync());
        foreach (var player in fixture.Players)
        {
            Assert.Empty(await fixture.Store.LoadPendingAsync(player));
            Assert.Equal(2, fixture.Adapter.TryGetLoaded(player)!.State.Actions[0].Participation!.AppliedSequence);
        }
        Assert.True(fixture.Players.Sum(player => fixture.Adapter.TryGetLoaded(player)!.State.Progression.CombatExperience) > 0);
        var afterFirst = fixture.Players.ToDictionary(player => player, fixture.RewardSnapshot);
        await fixture.Adapter.AdvanceAllAsync(fixture.Clock.UtcNow);
        Assert.Equal(checkpoint.Version, (await fixture.Store.LoadAsync(fixture.SessionId))!.Version);
        Assert.Equal(0L, await fixture.SettlementTransactionCountAsync());
        foreach (var player in fixture.Players) Assert.Equal(afterFirst[player], fixture.RewardSnapshot(player));

        var offline = fixture.Players[2];
        await fixture.Presence.UnregisterAsync(offline);
        await fixture.Adapter.RemoveAsync(offline, flush: true, offlineSince: null);
        fixture.Clock.AdvanceTo(fixture.StartedAt.AddSeconds(90));
        await fixture.Adapter.AdvanceAllAsync(fixture.Clock.UtcNow);
        fixture.Clock.AdvanceTo(fixture.StartedAt.AddSeconds(120));
        await fixture.Adapter.AdvanceAllAsync(fixture.Clock.UtcNow);
        Assert.Equal(2, (await fixture.Store.LoadPendingAsync(offline)).Count);
        var beforeReturn = (await fixture.Store.LoadAsync(fixture.SessionId))!;
        await using var connection = await fixture.Runtime.PrepareConnectionAsync(offline, fixture.Clock.UtcNow);
        var returned = await fixture.Adapter.AttachConnectionAsync(offline);
        await fixture.Presence.RegisterAsync(offline, returned.State.DisplayName, returned.State.World.NodeId);
        Assert.Equal(beforeReturn.Version, (await fixture.Store.LoadAsync(fixture.SessionId))!.Version);
        Assert.Equal(4, returned.State.Actions[0].Participation!.AppliedSequence);
        Assert.Empty(await fixture.Store.LoadPendingAsync(offline));
        Assert.Equal(0L, await fixture.SettlementTransactionCountAsync());
        var waves = fixture.Players.Select(player => fixture.Adapter.TryGetLoaded(player)!.State.Actions[0].CompletedRepeats).ToArray();
        Assert.All(waves, wave => Assert.Equal(waves[0], wave));
        var returnedRewards = fixture.RewardSnapshot(offline);
        await fixture.Adapter.LoadAsync(offline);
        await fixture.Adapter.AdvanceAllAsync(fixture.Clock.UtcNow);
        Assert.Equal(returnedRewards, fixture.RewardSnapshot(offline));
        Assert.Equal(0L, await fixture.SettlementTransactionCountAsync());

        await fixture.Runtime.EndAsync(fixture.SessionId, fixture.Clock.UtcNow, "member-unready");
        var terminal = new Dictionary<Guid, ActionParticipationMemberSettlement>();
        foreach (var player in fixture.Players)
        {
            var item = Assert.Single(await fixture.Store.LoadPendingAsync(player));
            terminal[player] = JsonSerializer.Deserialize<ActionParticipationMemberSettlement>(item.PayloadJson, PersistenceJson.Options)!;
        }
        await fixture.Adapter.AdvanceAllAsync(fixture.Clock.UtcNow);
        Assert.Equal(0L, await fixture.SettlementTransactionCountAsync());
        foreach (var player in fixture.Players)
        {
            var state = fixture.Adapter.TryGetLoaded(player)!.State;
            var resumed = Assert.Single(state.Actions);
            Assert.Equal(fixture.PersonalActions[player], resumed.Id);
            Assert.Equal(-1, resumed.RemainingRepeats);
            Assert.Null(resumed.Participation);
            Assert.Equal(terminal[player].Hitpoints, state.Combat.Hitpoints);
            Assert.Equal(terminal[player].Manapoints, state.Combat.Manapoints);
            Assert.True(state.Combat.Hitpoints > 0);
            Assert.Empty(await fixture.Store.LoadPendingAsync(player));
        }
        await fixture.Adapter.AdvanceAllAsync(fixture.Clock.UtcNow);
        Assert.Equal(0L, await fixture.SettlementTransactionCountAsync());
    }

    /// <summary>赶路先领取会话终局，不能把参与引用挂在队尾并阻断后续操作。</summary>
    [Fact]
    public async Task TravelConsumesTerminalSessionBeforePriorityActionAndReachesDestination()
    {
        await using var fixture = await Fixture.CreateAsync();
        var player = fixture.Players[0];
        var graph = fixture.Catalog.WorldGraph;
        var targetNode = graph.Nodes.First(node => node.Id != "node.yunxi-village"
            && graph.PlanFromPosition(null, 0, "node.yunxi-village", node.Id).TotalTravelSeconds > 0).Id;
        var duration = graph.PlanFromPosition(null, 0, "node.yunxi-village", targetNode).TotalTravelSeconds;
        fixture.Clock.AdvanceTo(fixture.StartedAt.AddSeconds(60));
        var result = await fixture.Adapter.ExecuteAsync(player, "world.travel",
            JsonSerializer.SerializeToElement(new { targetNodeId = targetNode }), 0, Guid.NewGuid());
        Assert.True(result.Success, result.Message);
        Assert.Equal("member-node-changed", (await fixture.Store.LoadAsync(fixture.SessionId))!.EndReason);
        Assert.DoesNotContain(fixture.Adapter.TryGetLoaded(player)!.State.Actions, action => action.Participation is not null);
        Assert.Empty(await fixture.Store.LoadPendingAsync(player));
        fixture.Clock.AdvanceTo(fixture.Clock.UtcNow.AddSeconds(duration + 1));
        await fixture.Adapter.AdvanceAllAsync(fixture.Clock.UtcNow);
        var arrived = fixture.Adapter.TryGetLoaded(player)!.State;
        Assert.Equal(targetNode, arrived.World.NodeId);
        Assert.Null(arrived.World.EdgeId);
        Assert.Equal(fixture.PersonalActions[player], Assert.Single(arrived.Actions).Id);
    }

    /// <summary>租约已被其他实例接管时，旧宿主不能领取收件箱或覆盖个人分段。</summary>
    [Fact]
    public async Task LostOwnerCannotCommitPendingParticipationReceipt()
    {
        await using var fixture = await Fixture.CreateAsync(owned: true);
        var player = fixture.Players[0];
        fixture.Clock.AdvanceTo(fixture.StartedAt.AddSeconds(60));
        await fixture.Runtime.AdvanceOnlineAsync(fixture.Clock.UtcNow);
        await fixture.SqlAsync("UPDATE game.player_runtime_leases SET lease_until=now()-interval '1 second' WHERE player_id=$1", player);
        Assert.True(await new PostgresPlayerOwnershipRepository(fixture.Source)
            .AcquireAsync(player, Guid.NewGuid(), TimeSpan.FromSeconds(45)));
        await Assert.ThrowsAsync<PlayerOwnershipLostException>(async () =>
            await fixture.Adapter.MutateOwnedAsync(player, aggregate => aggregate.SetQueuePaused(true)));
        Assert.Equal(0L, await fixture.SettlementTransactionCountAsync());
        Assert.Single(await fixture.Store.LoadPendingAsync(player));
        Assert.Equal(1, fixture.Ecs.ExportSnapshot(player).State.Actions[0].Participation!.AppliedSequence);
    }

    /// <summary>会话回执不能跳过个人暂存物品到期；资产、回执与清空暂存必须同时落盘。</summary>
    [Fact]
    public async Task ParticipationReceiptSettlesPersonalStagedAssetsBeforeAdvancingClock()
    {
        await using var fixture = await Fixture.CreateAsync();
        var player = fixture.Players[0];
        await fixture.Adapter.MutateOwnedAsync(player, aggregate =>
            aggregate.Duel.StagedItems.Add(new("item.refined-copper", 7,
                fixture.StartedAt.AddSeconds(20).ToUnixTimeMilliseconds() / 1000d - fixture.Catalog.Duel.StagedSettleSeconds)));
        fixture.Clock.AdvanceTo(fixture.StartedAt.AddSeconds(60));
        await fixture.Adapter.AdvanceAllAsync(fixture.Clock.UtcNow);
        var consumed = fixture.Adapter.TryGetLoaded(player)!;
        Assert.Empty(consumed.State.Duel.StagedItems);
        Assert.Equal(7, Assert.Single(consumed.Assets, asset => asset.AssetId == "item.refined-copper").Quantity);
        Assert.Equal(2, consumed.State.Actions[0].Participation!.AppliedSequence);
        await fixture.Adapter.RemoveAsync(player, flush: true, offlineSince: null);
        var restored = await fixture.Adapter.LoadAsync(player);
        Assert.Empty(restored.State.Duel.StagedItems);
        Assert.Equal(7, Assert.Single(restored.Assets, asset => asset.AssetId == "item.refined-copper").Quantity);
        Assert.Empty(await fixture.Store.LoadPendingAsync(player));
    }

    /// <summary>一个成员收件失败或会话检查点损坏不能冻结其他成员及未参战玩家。</summary>
    [Fact]
    public async Task BrokenMemberAndSessionStillAllowHealthyPlayersToAdvance()
    {
        await using var fixture = await Fixture.CreateAsync();
        var personalPlayer = Guid.NewGuid();
        await fixture.SeedPersonalPlayerAsync(personalPlayer);
        var firstTarget = fixture.StartedAt.AddSeconds(60);
        fixture.Clock.AdvanceTo(firstTarget);
        await fixture.Runtime.AdvanceOnlineAsync(firstTarget);
        await fixture.SqlAsync("UPDATE social.party_session_inbox SET payload = jsonb_set(payload,'{playerId}',to_jsonb($3::text)) WHERE session_id=$1 AND player_id=$2",
            fixture.SessionId, fixture.Players[0], Guid.NewGuid().ToString("D"));
        var errors = await Assert.ThrowsAsync<AggregateException>(async () => await fixture.Adapter.AdvanceAllAsync(firstTarget));
        Assert.Contains(errors.InnerExceptions, error => error.Message.Contains(fixture.Players[0].ToString("D"), StringComparison.Ordinal));
        Assert.Equal(0L, await fixture.SettlementTransactionCountAsync());
        Assert.Equal(1, fixture.Adapter.TryGetLoaded(fixture.Players[0])!.State.Actions[0].Participation!.AppliedSequence);
        foreach (var player in fixture.Players.Skip(1))
            Assert.Equal(2, fixture.Adapter.TryGetLoaded(player)!.State.Actions[0].Participation!.AppliedSequence);
        var personalBefore = fixture.Adapter.TryGetLoaded(personalPlayer)!;
        Assert.Equal(firstTarget, personalBefore.LastSimulatedAt);
        Assert.Equal(6, personalBefore.State.Actions[0].CompletedRepeats);

        await fixture.SqlAsync("UPDATE social.party_sessions SET runtime_state = jsonb_set(runtime_state,'{memberRegenCarrySeconds}','[-1,-1,-1]') WHERE session_id=$1", fixture.SessionId);
        var secondTarget = firstTarget.AddSeconds(10);
        fixture.Clock.AdvanceTo(secondTarget);
        await Assert.ThrowsAsync<AggregateException>(async () => await fixture.Adapter.AdvanceAllAsync(secondTarget));
        var personalAfter = fixture.Adapter.TryGetLoaded(personalPlayer)!;
        Assert.Equal(secondTarget, personalAfter.LastSimulatedAt);
        Assert.Equal(7, personalAfter.State.Actions[0].CompletedRepeats);
        Assert.Equal(0L, await fixture.SettlementTransactionCountAsync());
    }

    /// <summary>开场已消费但参与引用丢失时，退休行动的终局仍按收件箱序号续接并保留个人队列。</summary>
    [Fact]
    public async Task RetiredSessionActionMissingBindingConsumesTerminalReceiptAndKeepsPersonalQueue()
    {
        await using var fixture = await Fixture.CreateAsync();
        var player = fixture.Players[0];
        Assert.Equal(1, fixture.Adapter.TryGetLoaded(player)!.State.Actions[0].Participation!.AppliedSequence);
        Assert.Empty(await fixture.Store.LoadPendingAsync(player));
        Assert.Equal(0L, await fixture.SettlementTransactionCountAsync());
        await fixture.Adapter.MutateOwnedAsync(player, aggregate => aggregate.RemoveAction(aggregate.Actions[0].Id));
        await fixture.Adapter.RemoveAsync(player, flush: true, offlineSince: null);
        var row = (await fixture.Store.LoadAsync(fixture.SessionId))!;
        var document = JsonSerializer.Deserialize<ActionParticipationSessionDocument>(row.StateJson, PersistenceJson.Options)!;
        var retiredSpec = document.Spec with { ActionId = new("combat.retired-session") };
        Assert.False(fixture.Catalog.Actions.Contains(retiredSpec.ActionId));
        var oldCheckpoint = document with { Spec = retiredSpec, GameDataFingerprint = "retired-fingerprint" };
        await fixture.SqlAsync("UPDATE social.party_sessions SET spec=$2::jsonb, runtime_state=$3::jsonb WHERE session_id=$1",
            fixture.SessionId, JsonSerializer.Serialize(retiredSpec, PersistenceJson.Options),
            JsonSerializer.Serialize(oldCheckpoint, PersistenceJson.Options));
        await fixture.Runtime.AdvanceOnlineAsync(fixture.StartedAt);
        Assert.Equal("game-data-changed", (await fixture.Store.LoadAsync(fixture.SessionId))!.EndReason);
        Assert.Equal(document.Sequence + 1, Assert.Single(await fixture.Store.LoadPendingAsync(player)).Sequence);
        var restored = await fixture.Adapter.LoadAsync(player);
        Assert.Equal(fixture.PersonalActions[player], Assert.Single(restored.State.Actions).Id);
        Assert.Null(restored.State.Actions[0].Participation);
        Assert.Equal(document.Expedition!.PlayerHitpoints, restored.State.Combat.Hitpoints);
        Assert.Equal(document.Expedition.PlayerManapoints, restored.State.Combat.Manapoints);
        Assert.Empty(await fixture.Store.LoadPendingAsync(player));
        Assert.Equal(0L, await fixture.SettlementTransactionCountAsync());
        await fixture.Adapter.RemoveAsync(player, flush: true, offlineSince: null);
        var reloaded = await fixture.Adapter.LoadAsync(player);
        Assert.Equal(restored.State.Progression.CombatExperience, reloaded.State.Progression.CombatExperience);
        Assert.Equal(fixture.PersonalActions[player], Assert.Single(reloaded.State.Actions).Id);
        Assert.Equal(0L, await fixture.SettlementTransactionCountAsync());
    }

    /// <summary>终局先被对账消费后，过时的开场投递不能重新插入永不结束的参与引用。</summary>
    [Fact]
    public async Task OpeningDeliveryDoesNotReinsertSessionEndedBeforeMemberMutation()
    {
        await using var fixture = await Fixture.CreateAsync(startSession: false);
        var opening = new EndDuringOpeningRuntime(fixture);
        var social = await fixture.CreateSocialRuntimeAsync(opening);
        Assert.True((await social.ApplyAsync(fixture.Players[0], await fixture.ReadinessAsync(fixture.Players[0], Protocol.SocialActions.PartyReady))).Success);
        Assert.NotNull(opening.SessionId);
        try
        {
            foreach (var player in fixture.Players)
            {
                var state = fixture.Adapter.TryGetLoaded(player)!.State;
                Assert.Equal(fixture.PersonalActions[player], Assert.Single(state.Actions).Id);
                Assert.Empty(await fixture.Store.LoadPendingAsync(player));
            }
            Assert.Equal(0L, await fixture.SettlementTransactionCountAsync());
        }
        finally
        {
            await fixture.SqlAsync("DELETE FROM social.party_session_inbox WHERE session_id=$1", opening.SessionId!);
            await fixture.SqlAsync("DELETE FROM social.party_sessions WHERE session_id=$1", opening.SessionId!);
        }
    }

    /// <summary>同代只固定一次本人配装；散场早于投递时仍消费私有首批，且不覆盖后续写入。</summary>
    [Fact]
    public async Task PrivateReadyPresetSurvivesEditAndEndBeforeDelivery()
    {
        await using var fixture = await Fixture.CreateAsync(startSession: false);
        var player = fixture.Players[0];
        var waiting = fixture.Players[2];
        var opening = new EndDuringOpeningRuntime(fixture);
        var social = await fixture.CreateSocialRuntimeAsync(opening);
        Assert.True(await fixture.Social.TrySetPartyMemberReadyAsync(player, false));
        Assert.True(await fixture.Social.TrySetPartyMemberReadyAsync(waiting, false));
        var presetId = Guid.NewGuid();
        const string sword = "equipment.xuantie-sword";
        await fixture.Adapter.MutateOwnedAsync(player, aggregate =>
        {
            aggregate.Loadout.Equipment.Add(new(sword, 0));
            aggregate.Loadout.EquippedItemIds.Add(new(sword));
            var emptyEquipment = PlayerLoadoutPresets.Capture(aggregate, fixture.Catalog) with { Equipment = [] };
            aggregate.Loadout.Presets.Add(new(presetId, "临阵", emptyEquipment));
            aggregate.MarkDirty(PlayerSectionKind.Loadout);
        });
        var request = await fixture.ReadinessAsync(player, Protocol.SocialActions.PartyReady, presetId);
        Assert.True((await social.ApplyAsync(player, request)).Success);
        Assert.Null(await fixture.Social.GetActivePartySessionAsync(fixture.PartyId));
        Assert.Contains(fixture.Adapter.TryGetLoaded(player)!.State.Loadout.Equipment, equipment => equipment.ItemId == sword);
        var teammateProjection = await social.BuildStateAsync(waiting, null);
        Assert.Null(Assert.Single(teammateProjection.Party!.Members, member => member.PlayerId == player.ToString("D")).PreparationGeneration);
        Assert.NotNull(Assert.Single(teammateProjection.Party.Members, member => member.PlayerId == waiting.ToString("D")).PreparationGeneration);

        await fixture.Adapter.MutateOwnedAsync(player, aggregate =>
        {
            aggregate.Loadout.Presets.Clear();
            aggregate.Loadout.Presets.Add(new(presetId, "已修改", PlayerLoadoutPresets.Capture(aggregate, fixture.Catalog)));
            aggregate.MarkDirty(PlayerSectionKind.Loadout);
        });
        // 同代重试甚至无需再查询已不存在的 ID，而不能覆盖冻结选择。
        Assert.True((await social.ApplyAsync(player, request with { PresetId = Guid.NewGuid().ToString("D") })).Success);
        Assert.True((await social.ApplyAsync(waiting, await fixture.ReadinessAsync(waiting, Protocol.SocialActions.PartyReady))).Success);
        Assert.NotNull(opening.SessionId);
        var sessionId = opening.SessionId!;
        try
        {
            Assert.NotNull(opening.OpeningReceipts[player].OpeningLoadout);
            Assert.All(fixture.Players.Where(id => id != player), id => Assert.Null(opening.OpeningReceipts[id].OpeningLoadout));
            Assert.DoesNotContain(presetId.ToString("D"), (await fixture.Store.LoadAsync(sessionId))!.SpecJson);
            var state = fixture.Adapter.TryGetLoaded(player)!.State;
            Assert.DoesNotContain(state.Loadout.Equipment, equipment => equipment.ItemId == sword);
            Assert.Equal(fixture.PersonalActions[player], Assert.Single(state.Actions).Id);
            Assert.Empty(await fixture.Store.LoadPendingAsync(player));

            await fixture.Adapter.MutateOwnedAsync(player, aggregate =>
            {
                aggregate.Loadout.Equipment.Add(new(sword, 0));
                aggregate.Loadout.EquippedItemIds.Add(new(sword));
                aggregate.MarkDirty(PlayerSectionKind.Loadout);
            });
            await fixture.Adapter.RemoveAsync(player, flush: true, offlineSince: null);
            Assert.Contains((await fixture.Adapter.LoadAsync(player)).State.Loadout.Equipment, equipment => equipment.ItemId == sword);
            var oldCancel = request with { Action = Protocol.SocialActions.PartyUnready, PresetId = null };
            Assert.True((await social.ApplyAsync(player, oldCancel)).Success);
            Assert.False((await social.ApplyAsync(player, request)).Success);
            Assert.False(Assert.Single((await fixture.Social.GetPartyAsync(fixture.PartyId))!.Members, member => member.PlayerId == player).Ready);
        }
        finally
        {
            await fixture.SqlAsync("DELETE FROM social.party_session_inbox WHERE session_id=$1", sessionId);
            await fixture.SqlAsync("DELETE FROM social.party_sessions WHERE session_id=$1", sessionId);
        }
    }

    /// <summary>只选特殊配装也要固定本人就绪版本，不得卸空普通装配或串给队友。</summary>
    [Fact]
    public async Task SpecialReadyPresetsFreezeIndependentlyWithoutChangingNormalLoadout()
    {
        await using var fixture = await Fixture.CreateAsync(startSession: false);
        var player = fixture.Players[1];
        var waiting = fixture.Players[2];
        var opening = new EndDuringOpeningRuntime(fixture);
        var social = await fixture.CreateSocialRuntimeAsync(opening);
        Assert.True(await fixture.Social.TrySetPartyMemberReadyAsync(player, false));
        Assert.True(await fixture.Social.TrySetPartyMemberReadyAsync(waiting, false));
        var boss = Guid.NewGuid();
        var duel = Guid.NewGuid();
        const string sword = "equipment.xuantie-sword";
        await fixture.Adapter.MutateOwnedAsync(player, aggregate =>
        {
            aggregate.Loadout.Equipment.Add(new(sword, 0));
            aggregate.Loadout.EquippedItemIds.Add(new(sword));
            PlayerLoadoutPresetConfig WithSlot(int index) => PlayerLoadoutPresets.Empty with
            {
                AutoUseSlots = [new(AutoUseBar.Combat, index, AutoUseSlotState.SlotGroupGeneral, "item.leiji-talisman", 1, true)]
            };
            aggregate.Loadout.Presets.Add(new(boss, "妖王", WithSlot(0)));
            aggregate.Loadout.Presets.Add(new(duel, "斗法", WithSlot(1)));
            aggregate.MarkDirty(PlayerSectionKind.Loadout);
        });
        var request = (await fixture.ReadinessAsync(player, SocialActions.PartyReady)) with
        {
            BossPresetId = boss.ToString("D"), DuelPresetId = duel.ToString("D")
        };
        Assert.False((await social.ApplyAsync(player, request)).Success);
        Assert.True(await fixture.Social.TryUpdatePartyProfileAsync(fixture.PartyId,
            PartyProfileRecord.Default with { ActivityKind = PartyActivityKinds.Combat, PvpEnabled = true }, fixture.StartedAt));
        Assert.False((await social.ApplyAsync(player, request with { DuelPresetId = Guid.NewGuid().ToString("D") })).Success);
        Assert.True((await social.ApplyAsync(player, request)).Success);
        await fixture.Adapter.MutateOwnedAsync(player, aggregate =>
        {
            aggregate.Loadout.Presets.Clear();
            aggregate.MarkDirty(PlayerSectionKind.Loadout);
        });
        Assert.True((await social.ApplyAsync(waiting, await fixture.ReadinessAsync(waiting, SocialActions.PartyReady))).Success);
        var sessionId = Assert.IsType<string>(opening.SessionId);
        try
        {
            var spec = JsonSerializer.Deserialize<ActionParticipationSpec>((await fixture.Store.LoadAsync(sessionId))!.SpecJson, PersistenceJson.Options)!;
            var member = Assert.Single(spec.Members, m => m.PlayerId == player.ToString("D"));
            Assert.Contains(member.Equipment!, equipment => equipment.ItemId == sword);
            Assert.Equal(0, Assert.Single(member.BossLoadout!.ConsumableSlots!).SlotIndex);
            Assert.Equal(1, Assert.Single(member.DuelLoadout!.ConsumableSlots!).SlotIndex);
            Assert.All(spec.Members.Where(m => m != member), other =>
            {
                Assert.Null(other.BossLoadout);
                Assert.Null(other.DuelLoadout);
            });
            Assert.Null(opening.OpeningReceipts[player].OpeningLoadout);
        }
        finally
        {
            await fixture.SqlAsync("DELETE FROM social.party_session_inbox WHERE session_id=$1", sessionId);
            await fixture.SqlAsync("DELETE FROM social.party_sessions WHERE session_id=$1", sessionId);
        }
    }

    /// <summary>采集后精确装备变体失去持有时，必须从新钱包重算，不能提交旧面板。</summary>
    [Fact]
    public async Task OpeningRetriesWithNewEquipmentBalanceAfterCapture()
    {
        await using var fixture = await Fixture.CreateAsync(owned: true, startSession: false);
        var player = fixture.Players[0];
        const string sword = "equipment.xuantie-sword";
        var key = EnhancementRules.KeyFor(new ItemId(sword), 2);
        await fixture.SqlAsync("""
            INSERT INTO economy.player_asset_balances(player_id, asset_id, variant, quantity, version, updated_at)
            VALUES ($1, $2, $3, 1, 1, now())
            """, player, sword, key.Variant);
        Assert.True(await fixture.Social.TrySetPartyMemberReadyAsync(player, false));
        var presetId = Guid.NewGuid();
        await fixture.Adapter.MutateOwnedAsync(player, aggregate =>
        {
            var setup = PlayerLoadoutPresets.Capture(aggregate, fixture.Catalog) with
            {
                Equipment = [new("weapon", sword, 2)]
            };
            aggregate.Loadout.Presets.Add(new(presetId, "精确变体", setup));
            aggregate.MarkDirty(PlayerSectionKind.Loadout);
        });
        var attempts = new List<PlayerLoadoutPresetApplication>();
        var opening = new EndDuringOpeningRuntime(fixture, async proof =>
        {
            attempts.Add(Assert.Single(proof.Members, member => member.PlayerId == player).Loadout!);
            if (attempts.Count == 1)
                await fixture.SqlAsync("""
                    UPDATE economy.player_asset_balances SET quantity = 0, version = 2
                    WHERE player_id = $1 AND asset_id = $2 AND variant = $3
                    """, player, sword, key.Variant);
        });
        var social = await fixture.CreateSocialRuntimeAsync(opening);
        Assert.True((await social.ApplyAsync(player, await fixture.ReadinessAsync(player, Protocol.SocialActions.PartyReady, presetId))).Success);
        Assert.NotNull(opening.SessionId);
        try
        {
            Assert.Equal(2, attempts.Count);
            Assert.Equal(2, Assert.Single(attempts[0].Config.Equipment).EnhancementLevel);
            Assert.Empty(attempts[1].Config.Equipment);
            Assert.Contains(sword, attempts[1].Skipped);
            Assert.Empty(opening.OpeningReceipts[player].OpeningLoadout!.Config.Equipment);
            Assert.DoesNotContain(fixture.Adapter.TryGetLoaded(player)!.State.Loadout.Equipment, equipment => equipment.ItemId == sword);
        }
        finally
        {
            await fixture.SqlAsync("DELETE FROM social.party_session_inbox WHERE session_id=$1", opening.SessionId!);
            await fixture.SqlAsync("DELETE FROM social.party_sessions WHERE session_id=$1", opening.SessionId!);
        }
    }

    /// <summary>末位就绪的 party.ready 走完整仲裁链路：会话行与成员挂载在同指令内完成，
    /// 首个推进边界后成员远征投影即刻显示搜寻相位。</summary>
    [Fact]
    public async Task LastReadyStartsSessionAndShowsSearchOnFirstAdvance()
    {
        await using var fixture = await Fixture.CreateAsync(startSession: false);
        var social = await fixture.CreateSocialRuntimeAsync();
        Assert.True((await social.ApplyAsync(fixture.Players[0], await fixture.ReadinessAsync(fixture.Players[0], Protocol.SocialActions.PartyReady))).Success);
        var session = await fixture.Social.GetActivePartySessionAsync(fixture.PartyId);
        Assert.NotNull(session);
        try
        {
            foreach (var player in fixture.Players)
                Assert.Equal(session.SessionId,
                    fixture.Adapter.TryGetLoaded(player)!.State.Actions[0].Participation?.SessionId);
            fixture.Clock.AdvanceTo(fixture.StartedAt.AddSeconds(3));
            await fixture.Adapter.AdvanceAllAsync(fixture.Clock.UtcNow);
            foreach (var player in fixture.Players)
            {
                var head = fixture.Adapter.TryGetLoaded(player)!.State.Actions[0];
                Assert.NotNull(head.Expedition);
                Assert.Equal(CombatExpeditionPhase.InitialSearch, head.Expedition!.Phase);
            }
        }
        finally
        {
            await fixture.SqlAsync("DELETE FROM social.party_session_inbox WHERE session_id=$1", session.SessionId);
            await fixture.SqlAsync("DELETE FROM social.party_sessions WHERE session_id=$1", session.SessionId);
        }
    }

    /// <summary>未装载成员的开场冻结直接解码持久化真源（冻结采集不强拉装载）；
    /// 开打后名册有人在线，离线成员按 §14.6 对账为常驻实体并就地完成参与挂载。</summary>
    [Fact]
    public async Task UnloadedMemberFreezesFromPersistedStateWithoutForceLoad()
    {
        await using var fixture = await Fixture.CreateAsync(startSession: false);
        var offline = fixture.Players[1];
        // 模拟离线成员：卸载实体并注销在线位，仅留持久化状态参与仲裁。
        await fixture.Adapter.RemoveAsync(offline, flush: true, offlineSince: null);
        await fixture.Presence.UnregisterAsync(offline);
        var social = await fixture.CreateSocialRuntimeAsync();
        Assert.True((await social.ApplyAsync(fixture.Players[0], await fixture.ReadinessAsync(fixture.Players[0], Protocol.SocialActions.PartyReady))).Success);
        var session = await fixture.Social.GetActivePartySessionAsync(fixture.PartyId);
        Assert.NotNull(session);
        try
        {
            // 未装载成员冻结面板入 spec；开打后名册有人在线，离线成员按 §14.6 常驻装载并就地完成挂载。
            var spec = JsonSerializer.Deserialize<ActionParticipationSpec>(session.SpecJson, PersistenceJson.Options)!;
            Assert.Equal(3, spec.Members.Count);
            Assert.Contains(spec.Members, member => member.PlayerId == offline.ToString("D"));
            var resident = fixture.Adapter.TryGetLoaded(offline);
            Assert.NotNull(resident);
            Assert.Equal(session.SessionId, resident.State.Actions[0].Participation?.SessionId);
        }
        finally
        {
            await fixture.SqlAsync("DELETE FROM social.party_session_inbox WHERE session_id=$1", session.SessionId);
            await fixture.SqlAsync("DELETE FROM social.party_sessions WHERE session_id=$1", session.SessionId);
        }
    }

    /// <summary>离线成员散场时被强拉消费终局结算（总纲18 §14.6）：会话内倒地成员随散场复活回血定格为 1 点气血，
    /// 持久化状态即时恢复，下一场会话冻结面板直接读到消费后状态，不能从旧态开下一场（总纲 §21.13）。</summary>
    [Fact]
    public async Task UnloadedMemberFreezesFromConsumedTerminalState()
    {
        await using var fixture = await Fixture.CreateAsync(startSession: false);
        var offline = fixture.Players[1];
        // 开打前压低气血：会话战斗内倒地，终局结算记倒地值，消费后复活回血为 1 点气血落盘。
        await fixture.Adapter.MutateOwnedAsync(offline, aggregate => aggregate.Resources.Hitpoints = 1);
        await StartSessionAtAsync(fixture, fixture.StartedAt);
        await fixture.Adapter.RemoveAsync(offline, flush: true, offlineSince: null);
        await fixture.Presence.UnregisterAsync(offline);
        var social = await fixture.CreateSocialRuntimeAsync();
        Assert.True((await social.ApplyAsync(fixture.Players[0], await fixture.ReadinessAsync(fixture.Players[0], Protocol.SocialActions.PartyUnready))).Success);
        Assert.Equal("member-unready", (await fixture.Store.LoadAsync(fixture.SessionId))!.EndReason);
        // 散场已强拉消费：收件箱清空、实体卸载、持久化气血按倒地复活规则定格。
        Assert.Empty(await fixture.Store.LoadPendingAsync(offline));
        Assert.Null(fixture.Adapter.TryGetLoaded(offline));
        // 取消者重新准备，常驻就绪位让仲裁直接重开。
        Assert.True((await social.ApplyAsync(fixture.Players[0], await fixture.ReadinessAsync(fixture.Players[0], Protocol.SocialActions.PartyReady))).Success);
        var session = await fixture.Social.GetActivePartySessionAsync(fixture.PartyId);
        Assert.NotNull(session);
        try
        {
            var spec = JsonSerializer.Deserialize<ActionParticipationSpec>(session.SpecJson, PersistenceJson.Options)!;
            var frozen = Assert.Single(spec.Members, member => member.PlayerId == offline.ToString("D"));
            Assert.Equal(1d, frozen.InitialHitpoints);
            Assert.Empty(await fixture.Store.LoadPendingAsync(offline));
            // 新会话名册仍有人在线：离线成员被对账为常驻装载（§14.6）。
            Assert.NotNull(fixture.Adapter.TryGetLoaded(offline));
        }
        finally
        {
            await fixture.SqlAsync("DELETE FROM social.party_session_inbox WHERE session_id=$1", session.SessionId);
            await fixture.SqlAsync("DELETE FROM social.party_sessions WHERE session_id=$1", session.SessionId);
        }
    }

    /// <summary>任一成员取消准备触发散场时，就绪位跨会话常驻：仅取消者被清位，
    /// 其余名册成员保持 ready，条件再齐备可由下一次仲裁直接重开。</summary>
    [Fact]
    public async Task SessionDissolveKeepsReadyForOtherMembers()
    {
        await using var fixture = await Fixture.CreateAsync();
        var social = await fixture.CreateSocialRuntimeAsync();
        Assert.True((await social.ApplyAsync(fixture.Players[1], await fixture.ReadinessAsync(fixture.Players[1], Protocol.SocialActions.PartyUnready))).Success);
        Assert.Equal("member-unready", (await fixture.Store.LoadAsync(fixture.SessionId))!.EndReason);
        var party = await fixture.Social.GetPartyAsync(fixture.PartyId);
        Assert.NotNull(party);
        foreach (var member in party.Members)
            Assert.Equal(member.PlayerId != fixture.Players[1], member.Ready);
    }

    [Fact]
    public async Task ReadyPartyWaitsForResidentOfflineDuelBeforeStarting()
    {
        await using var fixture = await Fixture.CreateAsync(startSession: false, duelMatching: true);
        var social = await fixture.CreateSocialRuntimeAsync();
        var first = fixture.Players[0];
        var winner = fixture.Players[1];
        var last = fixture.Players[^1];
        Assert.True(await fixture.Social.TrySetPartyMemberReadyAsync(last, false));
        foreach (var player in fixture.Players.Take(2))
            await fixture.Adapter.MutateOwnedAsync(player, aggregate =>
            {
                var intent = new ActionIntent(new ActionId("combat.hunt-qi-beast"), -1, PvpEnabled: true);
                aggregate.EnqueuePriority(intent, fixture.Clock.UtcNow, fixture.Catalog.Actions);
                aggregate.Duel.EncounterCharges = 2;
                if (player == first)
                    aggregate.StageItem(new ItemId("item.peach-wood"), 3, fixture.Clock.UtcNow.ToUnixTimeSeconds());
                var action = aggregate.Actions[0];
                action.Status = ActionQueueStatus.Running;
                action.Expedition = SimulationEngine.CreateCombatSearchState(aggregate, action,
                    fixture.Catalog.CombatEncounters["encounter.qi-beast"], CombatExpeditionPhase.Search,
                    fixture.Catalog, seed: 123L) with { PhaseDurationSeconds = 0.125 };
                aggregate.Touch(PlayerSectionKind.ActionQueue);
                aggregate.Touch(PlayerSectionKind.Duel);
            });
        await fixture.Presence.UnregisterAsync(first);
        await fixture.Adapter.RemoveAsync(first, flush: true, offlineSince: fixture.Clock.UtcNow);
        fixture.Clock.Advance(TimeSpan.FromSeconds(1));
        await fixture.Adapter.AdvanceAllAsync(fixture.Clock.UtcNow);
        var duelId = fixture.Adapter.TryGetLoaded(first)!.State.Duel.ActiveDuelId;
        Assert.NotNull(duelId);

        Assert.True((await social.ApplyAsync(last, await fixture.ReadinessAsync(last, SocialActions.PartyReady))).Success);
        Assert.Null(await fixture.Social.GetActivePartySessionAsync(fixture.PartyId));
        Assert.Equal(duelId, fixture.Adapter.TryGetLoaded(first)!.State.Duel.ActiveDuelId);

        var quit = await fixture.Adapter.ExecuteAsync(first, "queue.clear",
            JsonSerializer.SerializeToElement(new { }), 0, Guid.NewGuid());
        Assert.True(quit.Success, quit.Message);
        await social.ReconcileLoadedSessionBindingsAsync();
        Assert.Null(await fixture.Social.GetActivePartySessionAsync(fixture.PartyId));
        Assert.Equal(duelId, fixture.Adapter.TryGetLoaded(winner)!.State.Duel.ActiveDuelId);

        fixture.Clock.Advance(TimeSpan.FromSeconds(1));
        await fixture.Adapter.AdvanceAllAsync(fixture.Clock.UtcNow);
        var paid = fixture.Adapter.TryGetLoaded(winner)!;
        Assert.Null(paid.State.Duel.ActiveDuelId);
        Assert.Equal(3, Assert.Single(paid.Assets, asset => asset.AssetId == "item.peach-wood").Quantity);
        await social.ReconcileLoadedSessionBindingsAsync();
        Assert.NotNull(await fixture.Social.GetActivePartySessionAsync(fixture.PartyId));
    }

    /// <summary>名册有人在线的会话，离线成员常驻装载并实时消费结算（总纲18 §14.6）：
    /// 常驻不改变在线态与离线锚点；名册全员离线后对账卸载归还，锚点不回拨。</summary>
    [Fact]
    public async Task ResidentMembersStayLoadedWhileRosterHasOnlineMember()
    {
        await using var fixture = await Fixture.CreateAsync();
        var social = await fixture.CreateSocialRuntimeAsync();
        var online = fixture.Players[0];
        var first = fixture.Players[1];
        var second = fixture.Players[2];
        // 两名离线成员各带确定断线锚点卸载：先走连接建立转在线（清锚），再按断线时刻收尾。
        var firstAnchor = await TakeOfflineAsync(fixture, first, DateTimeOffset.UtcNow.AddMinutes(-10));
        var secondAnchor = await TakeOfflineAsync(fixture, second, DateTimeOffset.UtcNow.AddMinutes(-8));
        Assert.Null(fixture.Adapter.TryGetLoaded(first));

        await social.ReconcileResidentMembersAsync(CancellationToken.None);
        Assert.NotNull(fixture.Adapter.TryGetLoaded(first));
        Assert.NotNull(fixture.Adapter.TryGetLoaded(second));
        Assert.False(fixture.Presence.IsOnline(first));
        Assert.Equal(firstAnchor, await ReadOfflineSinceAsync(fixture, first));
        Assert.Equal(secondAnchor, await ReadOfflineSinceAsync(fixture, second));

        // 在线批推进一轮：常驻成员实时消费结算，收件箱不积压。
        fixture.Clock.AdvanceTo(fixture.StartedAt.AddSeconds(60));
        await fixture.Adapter.AdvanceAllAsync(fixture.Clock.UtcNow);
        Assert.Empty(await fixture.Store.LoadPendingAsync(first));
        Assert.Empty(await fixture.Store.LoadPendingAsync(second));

        // 名册全员离线后再对账：常驻成员卸载归还，离线锚点不回拨。
        await fixture.Presence.UnregisterAsync(online);
        await social.ReconcileResidentMembersAsync(CancellationToken.None);
        Assert.Null(fixture.Adapter.TryGetLoaded(first));
        Assert.Null(fixture.Adapter.TryGetLoaded(second));
        await fixture.Sections.FlushPendingAsync(256, TimeSpan.FromSeconds(30));
        Assert.Equal(firstAnchor, await ReadOfflineSinceAsync(fixture, first));
        Assert.Equal(secondAnchor, await ReadOfflineSinceAsync(fixture, second));
    }

    /// <summary>名册全员离线的会话每小时批算推进到当前，推进后逐成员强拉消费结算再卸载（§14.6）；
    /// 不足一小时不推进。</summary>
    [Fact]
    public async Task OfflineSessionAdvancesOnBatchIntervalAndMembersConsume()
    {
        await using var fixture = await Fixture.CreateAsync();
        foreach (var player in fixture.Players)
        {
            await fixture.Presence.UnregisterAsync(player);
            // 此时尚未装配 SocialRuntime 的在线态订阅，显式完成真实离线钱包切换。
            await fixture.Runtime.SynchronizePresenceAsync(player, fixture.Clock.UtcNow);
            await fixture.Adapter.RemoveAsync(player, flush: true, offlineSince: null);
        }
        await fixture.Sections.FlushPendingAsync(256, TimeSpan.FromSeconds(30));
        var social = await fixture.CreateSocialRuntimeAsync();
        // 会话检查点停在 startedAt：离线半小时不推进，满一小时才批算。
        fixture.Clock.AdvanceTo(fixture.StartedAt.AddMinutes(30));
        var before = (await fixture.Store.LoadAsync(fixture.SessionId))!.LastSimulatedAt;
        await social.AdvanceOfflineSessionsAsync(TimeSpan.FromHours(1), CancellationToken.None);
        Assert.Equal(before, (await fixture.Store.LoadAsync(fixture.SessionId))!.LastSimulatedAt);

        fixture.Clock.AdvanceTo(fixture.StartedAt.AddHours(1));
        await social.AdvanceOfflineSessionsAsync(TimeSpan.FromHours(1), CancellationToken.None);
        var advanced = await fixture.Store.LoadAsync(fixture.SessionId);
        var expected = DateTimeOffset.FromUnixTimeMilliseconds(fixture.Clock.UtcNow.ToUnixTimeMilliseconds());
        Assert.Equal(expected, advanced!.LastSimulatedAt);
        Assert.Null(advanced.EndedAt);
        foreach (var player in fixture.Players)
        {
            Assert.Empty(await fixture.Store.LoadPendingAsync(player));
            Assert.Null(fixture.Adapter.TryGetLoaded(player));
        }
    }

    /// <summary>全员离线批算不得越过名册最早离线边界：某成员 offline_since+48h 已过期时，
    /// 会话收尾在该边界并以 member-offline-timeout 散场，成员结算即时消费（§14.6/§14.5）。</summary>
    [Fact]
    public async Task OfflineSessionEndsAtEarliestOfflineBoundary()
    {
        // 夹具时钟锚定 2 小时前：会话检查点合法停在 now-2h（名册全员离线后无人推进）。
        await using var fixture = await Fixture.CreateAsync(age: TimeSpan.FromHours(2));
        var laggard = fixture.Players[2];
        var laggardAnchor = await TakeOfflineAsync(fixture, laggard, DateTimeOffset.UtcNow.AddHours(-49));
        foreach (var player in fixture.Players.Take(2))
        {
            await fixture.Presence.UnregisterAsync(player);
            await fixture.Adapter.RemoveAsync(player, flush: true, offlineSince: null);
        }
        await fixture.Sections.FlushPendingAsync(256, TimeSpan.FromSeconds(30));
        var social = await fixture.CreateSocialRuntimeAsync();
        fixture.Clock.AdvanceTo(DateTimeOffset.UtcNow);
        await social.AdvanceOfflineSessionsAsync(TimeSpan.FromMinutes(60), CancellationToken.None);
        var session = await fixture.Store.LoadAsync(fixture.SessionId);
        Assert.Equal("member-offline-timeout", session!.EndReason);
        Assert.Equal(laggardAnchor.Add(PlayerLifecycleRules.OfflineIdleLimit), session.EndedAt);
        foreach (var player in fixture.Players)
        {
            Assert.Empty(await fixture.Store.LoadPendingAsync(player));
            Assert.Null(fixture.Adapter.TryGetLoaded(player));
        }
    }

    /// <summary>散场后未装载的离线成员同样强拉消费终局结算再卸载（§14.6）：
    /// 收件箱清空、持久化状态按终局规则恢复，倒地成员气血定格为 1。</summary>
    [Fact]
    public async Task DissolveForceLoadsOfflineMembersToConsumeTerminal()
    {
        await using var fixture = await Fixture.CreateAsync(startSession: false);
        var offline = fixture.Players[1];
        // 倒地成员：开打前把气血压到 1，会话战斗内阵亡，终局结算记倒地值。
        await fixture.Adapter.MutateOwnedAsync(offline, aggregate => aggregate.Resources.Hitpoints = 1);
        await StartSessionAtAsync(fixture, fixture.StartedAt);
        await fixture.Adapter.RemoveAsync(offline, flush: true, offlineSince: null);
        await fixture.Presence.UnregisterAsync(offline);
        await fixture.Sections.FlushPendingAsync(256, TimeSpan.FromSeconds(30));

        var social = await fixture.CreateSocialRuntimeAsync();
        Assert.True((await social.ApplyAsync(fixture.Players[0], await fixture.ReadinessAsync(fixture.Players[0], Protocol.SocialActions.PartyUnready))).Success);
        Assert.NotNull((await fixture.Store.LoadAsync(fixture.SessionId))!.EndedAt);
        Assert.Empty(await fixture.Store.LoadPendingAsync(offline));
        Assert.Null(fixture.Adapter.TryGetLoaded(offline));
        await fixture.Sections.FlushPendingAsync(256, TimeSpan.FromSeconds(30));
        var bundle = await fixture.Sections.LoadAsync(offline);
        Assert.Equal(1d, SectionCodec.DecodeAggregate(bundle!).Combat.Hitpoints);
    }

    /// <summary>按指定开场时刻创建讨伐会话并逐成员挂载参与行动（fixture 开场块的可变时刻版本）。</summary>
    private static async Task StartSessionAtAsync(Fixture fixture, DateTimeOffset startedAt)
    {
        var frozen = new List<ActionParticipantSnapshot>();
        foreach (var player in fixture.Players)
            await fixture.Adapter.MutateOwnedAsync(player,
                aggregate => frozen.Add(aggregate.CaptureActionParticipantSnapshot(fixture.Catalog)));
        var spec = new ActionParticipationSpec(fixture.SessionId, "encounter.qi-beast", "node.yunxi-village", 97,
            frozen.Average(member => member.SearchSpeedPoints), startedAt.ToUnixTimeMilliseconds() / 1000d, frozen)
        { ActionId = new("combat.hunt-qi-beast") };
        await fixture.Runtime.CreateAsync(fixture.PartyId, spec);
        foreach (var player in fixture.Players)
            await fixture.Adapter.MutateOwnedAsync(player,
                aggregate => aggregate.StartActionParticipation(spec, startedAt, fixture.Catalog.Actions));
    }

    /// <summary>模拟真实断线收尾：先经连接建立转在线（清锚），再按断线时刻注销卸载，返回写入的离线锚点。</summary>
    private static async Task<DateTimeOffset> TakeOfflineAsync(Fixture fixture, Guid player, DateTimeOffset disconnectedAt)
    {
        var anchor = DateTimeOffset.FromUnixTimeMilliseconds(disconnectedAt.ToUnixTimeMilliseconds());
        await using var connection = await fixture.Runtime.PrepareConnectionAsync(player, fixture.Clock.UtcNow);
        await fixture.Adapter.AttachConnectionAsync(player);
        await fixture.Presence.UnregisterAsync(player);
        await fixture.Adapter.RemoveAsync(player, flush: true, offlineSince: anchor);
        await fixture.Sections.FlushPendingAsync(256, TimeSpan.FromSeconds(30));
        return anchor;
    }

    /// <summary>只读读取投影离线锚点；无列值返回 null。</summary>
    private static async Task<DateTimeOffset?> ReadOfflineSinceAsync(Fixture fixture, Guid player)
    {
        await using var command = fixture.Source.CreateCommand(
            "SELECT offline_since FROM game.player_projection WHERE player_id = $1");
        command.Parameters.AddWithValue(player);
        await using var reader = await command.ExecuteReaderAsync();
        return await reader.ReadAsync() && !await reader.IsDBNullAsync(0)
            ? reader.GetFieldValue<DateTimeOffset>(0) : null;
    }

    // 在检查点已提交、开场调用尚未返回的边界插入真实数据库取消准备及后台散场。
    private sealed class EndDuringOpeningRuntime(Fixture fixture,
        Func<ParticipationSessionOpening, ValueTask>? beforeCommit = null) : IActionParticipationRuntime
    {
        public string? SessionId { get; private set; }
        public Dictionary<Guid, ActionParticipationMemberSettlement> OpeningReceipts { get; } = [];
        public DateTimeOffset? NextAdvanceBoundaryUtc => fixture.Runtime.NextAdvanceBoundaryUtc;
        public bool RequiresReconciliation(Guid playerId) => fixture.Runtime.RequiresReconciliation(playerId);
        public event Action<Guid>? WalletChanged
        {
            add => fixture.Runtime.WalletChanged += value;
            remove => fixture.Runtime.WalletChanged -= value;
        }
        public event Func<Guid, string, string, IReadOnlyList<Guid>, ValueTask>? SessionNaturallyEnded
        {
            add => fixture.Runtime.SessionNaturallyEnded += value;
            remove => fixture.Runtime.SessionNaturallyEnded -= value;
        }
        public ValueTask SynchronizePresenceAsync(Guid playerId, DateTimeOffset at, CancellationToken cancellationToken = default) =>
            fixture.Runtime.SynchronizePresenceAsync(playerId, at, cancellationToken);
        public ValueTask<IAsyncDisposable> PrepareConnectionAsync(Guid playerId, DateTimeOffset at, CancellationToken cancellationToken = default) =>
            fixture.Runtime.PrepareConnectionAsync(playerId, at, cancellationToken);
        public ValueTask<IReadOnlyList<ParticipationOfflineReserve>> LoadOfflineReservesAsync(Guid playerId,
            CancellationToken cancellationToken = default) => fixture.Runtime.LoadOfflineReservesAsync(playerId, cancellationToken);
        public ValueTask CreateAsync(Guid partyId, ActionParticipationSpec spec,
            CancellationToken cancellationToken = default) => throw new InvalidOperationException("应使用含开场证据的重载。");

        public async ValueTask CreateAsync(Guid partyId, ActionParticipationSpec spec,
            ParticipationSessionOpening opening, CancellationToken cancellationToken = default)
        {
            SessionId = spec.SessionId;
            if (beforeCommit is not null) await beforeCommit(opening);
            await fixture.Runtime.CreateAsync(partyId, spec, opening, cancellationToken);
            foreach (var playerId in fixture.Players)
            {
                var first = Assert.Single(await fixture.Store.LoadPendingAsync(playerId, cancellationToken));
                OpeningReceipts[playerId] = JsonSerializer.Deserialize<ActionParticipationMemberSettlement>(first.PayloadJson, PersistenceJson.Options)!;
            }
            await fixture.Social.TrySetPartyMemberReadyAsync(fixture.Players[1], false, cancellationToken);
            await fixture.Runtime.AdvanceOnlineAsync(fixture.Clock.UtcNow, cancellationToken);
        }
        public ValueTask AdvanceOnlineAsync(DateTimeOffset target, CancellationToken cancellationToken = default) =>
            fixture.Runtime.AdvanceOnlineAsync(target, cancellationToken);
        public ValueTask<IReadOnlyList<Guid>> AdvanceOfflineDueAsync(DateTimeOffset now, TimeSpan batchInterval,
            CancellationToken cancellationToken = default) =>
            fixture.Runtime.AdvanceOfflineDueAsync(now, batchInterval, cancellationToken);
        public ValueTask<IReadOnlyList<ParticipationInboxItem>> AdvanceForMemberAsync(Guid playerId,
            DateTimeOffset target, CancellationToken cancellationToken = default) =>
            fixture.Runtime.AdvanceForMemberAsync(playerId, target, cancellationToken);
        public ValueTask<IReadOnlyList<ParticipationInboxItem>> LoadPendingAsync(Guid playerId,
            CancellationToken cancellationToken = default) => fixture.Runtime.LoadPendingAsync(playerId, cancellationToken);
        public ValueTask EndAsync(string sessionId, DateTimeOffset at, string reason,
            CancellationToken cancellationToken = default, bool notifySessionEnded = false)
            => fixture.Runtime.EndAsync(sessionId, at, reason, cancellationToken, notifySessionEnded);
    }

    /// <summary>
    /// 本人离队时复活策略重置为直接复活（§7.9.4.1）：策略依赖「与谁同队」这一前提，
    /// 归属一变就不得沿用旧选择；此处走真实 party.leave 链路验证接线。
    /// </summary>
    [Fact]
    public async Task LeavingPartyResetsOwnRespawnPolicy()
    {
        await using var fixture = await Fixture.CreateAsync(startSession: false);
        var social = await fixture.CreateSocialRuntimeAsync();
        var leaver = fixture.Players[1];

        await fixture.Adapter.MutateOwnedAsync(leaver,
            aggregate => aggregate.SetRespawnPolicy(CombatRespawnPolicy.AllAlliesReady));
        Assert.Equal(CombatRespawnPolicy.AllAlliesReady, fixture.Adapter.TryGetLoaded(leaver)!.State.Settings.RespawnPolicy);

        Assert.True((await social.ApplyAsync(leaver,
            new Protocol.SocialActionDto(Guid.NewGuid().ToString("D"), Protocol.SocialActions.PartyLeave))).Success);

        Assert.Equal(CombatRespawnPolicy.Immediate, fixture.Adapter.TryGetLoaded(leaver)!.State.Settings.RespawnPolicy);
        Assert.Null(fixture.Adapter.TryGetLoaded(leaver)!.State.Settings.RespawnTargetPlayerId);
    }

    /// <summary>
    /// 被指名的队友离队时，指名者的策略重置为直接复活——等待条件已永不可能成立；
    /// 与本人无关的成员离队则不得改写本人策略。
    /// </summary>
    [Fact]
    public async Task DepartingTargetResetsNominatorButUnrelatedDepartureDoesNot()
    {
        await using var fixture = await Fixture.CreateAsync(startSession: false);
        var social = await fixture.CreateSocialRuntimeAsync();
        var nominator = fixture.Players[0];
        var target = fixture.Players[2];

        await fixture.Adapter.MutateOwnedAsync(nominator,
            aggregate => aggregate.SetRespawnPolicy(CombatRespawnPolicy.TargetAllyAlive, target));
        // 旁观者把策略设为「全员就绪」，任何人的离队都不应影响它。
        await fixture.Adapter.MutateOwnedAsync(fixture.Players[1],
            aggregate => aggregate.SetRespawnPolicy(CombatRespawnPolicy.AllAlliesReady));

        Assert.True((await social.ApplyAsync(target,
            new Protocol.SocialActionDto(Guid.NewGuid().ToString("D"), Protocol.SocialActions.PartyLeave))).Success);

        // 指名者：观察对象离队 → 重置。
        Assert.Equal(CombatRespawnPolicy.Immediate, fixture.Adapter.TryGetLoaded(nominator)!.State.Settings.RespawnPolicy);
        Assert.Null(fixture.Adapter.TryGetLoaded(nominator)!.State.Settings.RespawnTargetPlayerId);
        // 旁观者：离队的不是它的观察对象（它本就没有观察对象）→ 不重置。
        Assert.Equal(CombatRespawnPolicy.AllAlliesReady, fixture.Adapter.TryGetLoaded(fixture.Players[1])!.State.Settings.RespawnPolicy);
    }

    /// <summary>
    /// 队伍解散时全员策略重置为直接复活（§7.9.4.1）：解散是最彻底的归属变化，
    /// 三人都不得沿用原队伍的复活时机设定。
    /// </summary>
    [Fact]
    public async Task DisbandResetsEveryMemberPolicy()
    {
        await using var fixture = await Fixture.CreateAsync(startSession: false);
        var social = await fixture.CreateSocialRuntimeAsync();
        var leader = fixture.Players[0];
        var other = fixture.Players[1];
        var target = fixture.Players[2];

        await fixture.Adapter.MutateOwnedAsync(other,
            aggregate => aggregate.SetRespawnPolicy(CombatRespawnPolicy.TargetAllyAlive, target));
        await fixture.Adapter.MutateOwnedAsync(leader,
            aggregate => aggregate.SetRespawnPolicy(CombatRespawnPolicy.AllAlliesReady));

        Assert.True((await social.ApplyAsync(leader,
            new Protocol.SocialActionDto(Guid.NewGuid().ToString("D"), Protocol.SocialActions.PartyDisband))).Success);

        foreach (var player in fixture.Players)
        {
            Assert.Equal(CombatRespawnPolicy.Immediate, fixture.Adapter.TryGetLoaded(player)!.State.Settings.RespawnPolicy);
            Assert.Null(fixture.Adapter.TryGetLoaded(player)!.State.Settings.RespawnTargetPlayerId);
        }
    }

    /// <summary>
    /// 48h 离线超时逐出：被逐者本人策略重置，曾指名他的成员同样重置；
    /// 与逐出者无关的成员不受影响。
    /// </summary>
    [Fact]
    public async Task OfflineTimeoutEvictionResetsEvictedAndNominatorPolicies()
    {
        await using var fixture = await Fixture.CreateAsync(startSession: false);
        var social = await fixture.CreateSocialRuntimeAsync();
        var nominator = fixture.Players[0];
        var bystander = fixture.Players[1];
        var evicted = fixture.Players[2];

        await fixture.Adapter.MutateOwnedAsync(nominator,
            aggregate => aggregate.SetRespawnPolicy(CombatRespawnPolicy.TargetAllyAlive, evicted));
        await fixture.Adapter.MutateOwnedAsync(bystander,
            aggregate => aggregate.SetRespawnPolicy(CombatRespawnPolicy.AllAlliesReady));
        await fixture.Adapter.MutateOwnedAsync(evicted,
            aggregate => aggregate.SetRespawnPolicy(CombatRespawnPolicy.AllAlliesReady));

        // 把被逐者投影为「离线且超期」：离线锚点早于 cutoff，且 presence 非 online。
        await fixture.SqlAsync("""
            UPDATE game.player_projection SET presence = 'offline', offline_since = $2 WHERE player_id = $1
            """, evicted, fixture.StartedAt.AddDays(-3));

        await social.EvictOfflinePartyMembersAsync(TimeSpan.FromHours(48));

        Assert.Equal(CombatRespawnPolicy.Immediate, fixture.Adapter.TryGetLoaded(nominator)!.State.Settings.RespawnPolicy);
        Assert.Null(fixture.Adapter.TryGetLoaded(nominator)!.State.Settings.RespawnTargetPlayerId);
        Assert.Equal(CombatRespawnPolicy.Immediate, fixture.Adapter.TryGetLoaded(evicted)!.State.Settings.RespawnPolicy);
        // 旁观者未被逐出、也未指名任何人 → 策略保持不变。
        Assert.Equal(CombatRespawnPolicy.AllAlliesReady, fixture.Adapter.TryGetLoaded(bystander)!.State.Settings.RespawnPolicy);
    }

    /// <summary>
    /// 被队长踢出时策略重置为直接复活（§7.9.4.1），且曾指名被踢者的成员同样重置。
    /// 踢人与离队是两条独立入口（前者由队长发起、被踢者无从预先响应），需各自回归。
    /// </summary>
    [Fact]
    public async Task KickResetsKickedAndNominatorPolicies()
    {
        await using var fixture = await Fixture.CreateAsync(startSession: false);
        var social = await fixture.CreateSocialRuntimeAsync();
        var leader = fixture.Players[0];
        var nominator = fixture.Players[1];
        var kicked = fixture.Players[2];

        await fixture.Adapter.MutateOwnedAsync(nominator,
            aggregate => aggregate.SetRespawnPolicy(CombatRespawnPolicy.TargetAllyAlive, kicked));
        await fixture.Adapter.MutateOwnedAsync(kicked,
            aggregate => aggregate.SetRespawnPolicy(CombatRespawnPolicy.AllAlliesReady));

        var action = new Protocol.SocialActionDto(
            Guid.NewGuid().ToString("D"), Protocol.SocialActions.PartyKick, TargetPlayerId: kicked.ToString("D"));
        Assert.True((await social.ApplyAsync(leader, action)).Success);

        // 被踢者本人重置，指名他的成员同样重置。
        Assert.Equal(CombatRespawnPolicy.Immediate, fixture.Adapter.TryGetLoaded(kicked)!.State.Settings.RespawnPolicy);
        Assert.Equal(CombatRespawnPolicy.Immediate, fixture.Adapter.TryGetLoaded(nominator)!.State.Settings.RespawnPolicy);
        Assert.Null(fixture.Adapter.TryGetLoaded(nominator)!.State.Settings.RespawnTargetPlayerId);
    }

    /// <summary>
    /// 加入队伍同样是归属变化：本人策略重置为直接复活，不得沿用离队前（或上一队）的设定。
    /// </summary>
    [Fact]
    public async Task JoiningPartyResetsOwnRespawnPolicy()
    {
        await using var fixture = await Fixture.CreateAsync(startSession: false);
        var social = await fixture.CreateSocialRuntimeAsync();
        var rejoiner = fixture.Players[1];

        // 先离队，再设定策略：模拟玩家离队后改了设置、随后重新入队。
        Assert.True((await social.ApplyAsync(rejoiner,
            new Protocol.SocialActionDto(Guid.NewGuid().ToString("D"), Protocol.SocialActions.PartyLeave))).Success);
        await fixture.Adapter.MutateOwnedAsync(rejoiner,
            aggregate => aggregate.SetRespawnPolicy(CombatRespawnPolicy.TargetAllyAlive, fixture.Players[0]));
        Assert.Equal(CombatRespawnPolicy.TargetAllyAlive, fixture.Adapter.TryGetLoaded(rejoiner)!.State.Settings.RespawnPolicy);

        var join = new Protocol.SocialActionDto(
            Guid.NewGuid().ToString("D"), Protocol.SocialActions.PartyJoin, PartyId: fixture.PartyId.ToString("D"));
        Assert.True((await social.ApplyAsync(rejoiner, join)).Success);

        Assert.Equal(CombatRespawnPolicy.Immediate, fixture.Adapter.TryGetLoaded(rejoiner)!.State.Settings.RespawnPolicy);
        Assert.Null(fixture.Adapter.TryGetLoaded(rejoiner)!.State.Settings.RespawnTargetPlayerId);
    }

    /// <summary>名片配装隐私：默认全员可查，关闭后仅对本人与同队队友保留配装，其余访客仍可打开非配装基础名片信息。</summary>
    [Fact]
    public async Task BuildPlayerCardAsync_DefaultAllowsPublicLoadout_PrivacyHidesOnlyLoadoutFromNonTeammates()
    {
        await using var fixture = await Fixture.CreateAsync(startSession: false);
        var social = await fixture.CreateSocialRuntimeAsync();
        var viewer = fixture.Players[0];
        var target = fixture.Players[1];

        // 先为目标装配装备、功法、丹药自动槽与特质，便于核验脱敏与复原边界。
        await fixture.Adapter.MutateOwnedAsync(target, aggregate =>
        {
            aggregate.LearnAbility(new AbilityId("ability.palm-lightning"));
            aggregate.Loadout.AbilitySlots[0] = new Domain.Player.PlayerAbilitySlot("ability.palm-lightning", 2);
            aggregate.Loadout.EquippedInstances.Add(InstanceId.New());
            aggregate.Loadout.EquippedItemIds.Add(new ItemId("equipment.xuantie-sword"));
            aggregate.Loadout.Equipment.Add(new Domain.Player.PlayerEquipmentSlot("equipment.xuantie-sword", 0));
            aggregate.ConfigureAutoUse("combat", 0, "item.zhixue-powder", 1, true);
            aggregate.Progression.UnlockedTraits["trait.tianshengmanli"] = new("trait.tianshengmanli", 1, 0);
            aggregate.Progression.SetTraits(["trait.tianshengmanli"]);
            aggregate.Touch(Domain.Player.PlayerSectionKind.Loadout);
            aggregate.Touch(Domain.Player.PlayerSectionKind.Progression);
        });

        // 1. 默认公开状态：同队与离队后（非同队）都应直接返回完整名片与配装。
        var samePartyDefault = await social.BuildPlayerCardAsync(
            viewer,
            new Protocol.PlayerCardRequestDto(Guid.NewGuid().ToString("D"), target.ToString("D")));
        Assert.Null(samePartyDefault.Error);
        Assert.False(samePartyDefault.LoadoutHidden);
        Assert.NotEmpty(samePartyDefault.Equipment ?? []);

        // 离队切为非同队关系；默认 PublicLoadoutVisible=true 仍可查询全部配装。
        Assert.True((await social.ApplyAsync(target,
            new Protocol.SocialActionDto(Guid.NewGuid().ToString("D"), Protocol.SocialActions.PartyLeave))).Success);

        var publicNonTeammateCard = await social.BuildPlayerCardAsync(
            viewer,
            new Protocol.PlayerCardRequestDto(Guid.NewGuid().ToString("D"), target.ToString("D")));
        Assert.Null(publicNonTeammateCard.Error);
        Assert.False(publicNonTeammateCard.LoadoutHidden);
        Assert.NotNull(publicNonTeammateCard.DisplayName);
        Assert.NotEmpty(publicNonTeammateCard.Equipment ?? []);
        Assert.NotEmpty(publicNonTeammateCard.LearnedAbilityIds ?? []);
        Assert.Contains(publicNonTeammateCard.AbilitySlots ?? [], s => s.AbilityId == "ability.palm-lightning");
        Assert.NotEmpty(publicNonTeammateCard.AutoUseSlots ?? []);
        var publicSlots = JsonSerializer.SerializeToElement(publicNonTeammateCard.AutoUseSlots, ProtocolJson.Options);
        Assert.Contains(publicSlots.EnumerateArray(), slot =>
            slot.TryGetProperty("itemId", out var item) && item.GetString() == "item.zhixue-powder");
        Assert.All(publicSlots.EnumerateArray(), slot =>
        {
            Assert.False(slot.TryGetProperty("quantity", out _));
            Assert.False(slot.TryGetProperty("offlineReserveQuantity", out _));
        });
        var publicAttrs = System.Text.Json.JsonSerializer.SerializeToElement(publicNonTeammateCard.Attributes);
        Assert.True(publicAttrs.TryGetProperty("traits", out var publicTraits) && publicTraits.GetArrayLength() > 0);

        // 2. 通过 player.set_privacy 指令关闭公开配装（仅队友可见）。
        var loadedTarget = fixture.Adapter.TryGetLoaded(target)!;
        using (var doc = System.Text.Json.JsonDocument.Parse("{\"publicLoadoutVisible\":false}"))
        {
            var receipt = await fixture.Adapter.ExecuteAsync(
                target, "player.set_privacy", doc.RootElement, loadedTarget.StateVersion, Guid.NewGuid());
            Assert.True(receipt.Success);
            Assert.False(receipt.Snapshot.State.Settings.PublicLoadoutVisible);
        }

        // 非同队访客仍可打开名片看属性/境界/身家，但 LoadoutHidden=true 且可抄配装字段全脱敏清空。
        var redactedCard = await social.BuildPlayerCardAsync(
            viewer,
            new Protocol.PlayerCardRequestDto(Guid.NewGuid().ToString("D"), target.ToString("D")));
        Assert.Null(redactedCard.Error);
        Assert.True(redactedCard.LoadoutHidden);
        Assert.Equal(target.ToString("D"), redactedCard.PlayerId);
        Assert.NotNull(redactedCard.DisplayName);
        Assert.True(redactedCard.RealmLevel > 0);
        Assert.NotNull(redactedCard.Attributes);
        Assert.Null(redactedCard.Equipment);
        Assert.Null(redactedCard.LearnedAbilityIds);
        Assert.Null(redactedCard.AbilitySlots);
        Assert.Null(redactedCard.AbilityExperiences);
        Assert.Null(redactedCard.AutoUseSlots);
        Assert.Null(redactedCard.CurrentReport);
        var redactedAttrs = System.Text.Json.JsonSerializer.SerializeToElement(redactedCard.Attributes);
        Assert.True(!redactedAttrs.TryGetProperty("traits", out var rt) || rt.ValueKind == System.Text.Json.JsonValueKind.Null);
        Assert.True(!redactedAttrs.TryGetProperty("traitLevels", out var rtl) || rtl.ValueKind == System.Text.Json.JsonValueKind.Null);

        // 本人无论是否在队始终保留完整名片与配装。
        var selfCard = await social.BuildPlayerCardAsync(
            target,
            new Protocol.PlayerCardRequestDto(Guid.NewGuid().ToString("D"), target.ToString("D")));
        Assert.Null(selfCard.Error);
        Assert.False(selfCard.LoadoutHidden);
        Assert.NotEmpty(selfCard.Equipment ?? []);
        var selfAttrs = System.Text.Json.JsonSerializer.SerializeToElement(selfCard.Attributes);
        Assert.True(selfAttrs.TryGetProperty("traits", out var selfTraits) && selfTraits.GetArrayLength() > 0);

        // 重新加入同一队伍：对同队队友固定保持开放。
        Assert.Equal(PartyJoinResult.Joined,
            await fixture.Social.TryJoinPartyAsync(fixture.PartyId, target, fixture.Clock.UtcNow));
        var teammateAfterPrivacy = await social.BuildPlayerCardAsync(
            viewer,
            new Protocol.PlayerCardRequestDto(Guid.NewGuid().ToString("D"), target.ToString("D")));
        Assert.Null(teammateAfterPrivacy.Error);
        Assert.False(teammateAfterPrivacy.LoadoutHidden);
        Assert.NotEmpty(teammateAfterPrivacy.Equipment ?? []);
        Assert.NotEmpty(teammateAfterPrivacy.LearnedAbilityIds ?? []);
        var mateAttrs = System.Text.Json.JsonSerializer.SerializeToElement(teammateAfterPrivacy.Attributes);
        Assert.True(mateAttrs.TryGetProperty("traits", out var mateTraits) && mateTraits.GetArrayLength() > 0);

        // 再次退队并重新开启公开可见：非同队恢复正常展示。
        Assert.True((await social.ApplyAsync(target,
            new Protocol.SocialActionDto(Guid.NewGuid().ToString("D"), Protocol.SocialActions.PartyLeave))).Success);
        loadedTarget = fixture.Adapter.TryGetLoaded(target)!;
        using (var doc = System.Text.Json.JsonDocument.Parse("{\"publicLoadoutVisible\":true}"))
        {
            var receipt = await fixture.Adapter.ExecuteAsync(
                target, "player.set_privacy", doc.RootElement, loadedTarget.StateVersion, Guid.NewGuid());
            Assert.True(receipt.Success);
            Assert.True(receipt.Snapshot.State.Settings.PublicLoadoutVisible);
        }

        var restoredPublicCard = await social.BuildPlayerCardAsync(
            viewer,
            new Protocol.PlayerCardRequestDto(Guid.NewGuid().ToString("D"), target.ToString("D")));
        Assert.Null(restoredPublicCard.Error);
        Assert.False(restoredPublicCard.LoadoutHidden);
        Assert.NotEmpty(restoredPublicCard.Equipment ?? []);
    }

    /// <summary>完全隐藏访问动态配置：配置账号可直接查看完全隐藏配装，调整即时生效；目标开放付费查阅时仍保持原价格边界。</summary>
    [Fact]
    public async Task BuildPlayerCardAsync_DynamicAccessAccountSeesCompleteHiddenLoadoutButNotPaidInspection()
    {
        await using var fixture = await Fixture.CreateAsync(startSession: false);
        var viewer = fixture.Players[0];
        var target = fixture.Players[1];
        var access = new PostgresPlayerCardAccessRepository(fixture.Source);
        Assert.NotNull(await access.UpsertAsync(viewer.ToString("D"), "集成测试"));
        var social = await fixture.CreateSocialRuntimeAsync(playerCardAccess: access);

        await fixture.Adapter.MutateOwnedAsync(target, aggregate =>
        {
            aggregate.LearnAbility(new AbilityId("ability.palm-lightning"));
            aggregate.Loadout.AbilitySlots[0] = new Domain.Player.PlayerAbilitySlot("ability.palm-lightning", 2);
            aggregate.Loadout.EquippedItemIds.Add(new ItemId("equipment.xuantie-sword"));
            aggregate.Loadout.Equipment.Add(new Domain.Player.PlayerEquipmentSlot("equipment.xuantie-sword", 0));
            aggregate.Touch(Domain.Player.PlayerSectionKind.Loadout);
        });
        Assert.True((await social.ApplyAsync(target,
            new Protocol.SocialActionDto(Guid.NewGuid().ToString("D"), Protocol.SocialActions.PartyLeave))).Success);

        // 完全隐藏（价格为 0）：测试夹具中 account_id 与 player_id 相同，命中配置后直接返回完整搭配。
        await fixture.Adapter.MutateOwnedAsync(target, aggregate => aggregate.SetLoadoutPrivacy(false, 0d));
        var bypassCard = await social.BuildPlayerCardAsync(
            viewer,
            new Protocol.PlayerCardRequestDto(Guid.NewGuid().ToString("D"), target.ToString("D")),
            viewer);
        Assert.Null(bypassCard.Error);
        Assert.False(bypassCard.LoadoutHidden);
        Assert.NotEmpty(bypassCard.Equipment ?? []);
        Assert.Contains(bypassCard.AbilitySlots ?? [], slot => slot.AbilityId == "ability.palm-lightning");
        Assert.Null(bypassCard.LoadoutInspectPrice);

        // 动态配置直读数据库：移除后无需重建运行时，下一次名片查询立即恢复隐藏；重新写入后立即恢复开放。
        Assert.True(await access.RemoveAsync(viewer));
        var removedAccessCard = await social.BuildPlayerCardAsync(
            viewer,
            new Protocol.PlayerCardRequestDto(Guid.NewGuid().ToString("D"), target.ToString("D")),
            viewer);
        Assert.True(removedAccessCard.LoadoutHidden);
        Assert.Null(removedAccessCard.Equipment);
        Assert.NotNull(await access.UpsertAsync(viewer.ToString("D"), "集成测试"));
        var restoredAccessCard = await social.BuildPlayerCardAsync(
            viewer,
            new Protocol.PlayerCardRequestDto(Guid.NewGuid().ToString("D"), target.ToString("D")),
            viewer);
        Assert.False(restoredAccessCard.LoadoutHidden);
        Assert.NotEmpty(restoredAccessCard.Equipment ?? []);

        var unrelatedAccountCard = await social.BuildPlayerCardAsync(
            viewer,
            new Protocol.PlayerCardRequestDto(Guid.NewGuid().ToString("D"), target.ToString("D")),
            Guid.NewGuid());
        Assert.True(unrelatedAccountCard.LoadoutHidden);
        Assert.Null(unrelatedAccountCard.Equipment);

        // 付费查阅（价格大于 0）：账号级完全隐藏例外不适用，仍按原价格向访客呈现。
        await fixture.Adapter.MutateOwnedAsync(target, aggregate => aggregate.SetLoadoutPrivacy(false, 80d));
        var paidCard = await social.BuildPlayerCardAsync(
            viewer,
            new Protocol.PlayerCardRequestDto(Guid.NewGuid().ToString("D"), target.ToString("D")),
            viewer);
        Assert.Null(paidCard.Error);
        Assert.True(paidCard.LoadoutHidden);
        Assert.Equal(80d, paidCard.LoadoutInspectPrice);
        Assert.Null(paidCard.Equipment);
        Assert.Null(paidCard.AbilitySlots);
    }

    /// <summary>真实社交库阻塞时也能回心跳、收玩法命令；解锁后仍补齐首份社交视图。</summary>
    [Fact]
    public Task WebSocketAcceptsBusinessWhileInitialSocialReadIsBlocked()
        => ExerciseInitialLoadAsync(cancelWhileQueued: false);

    [Fact]
    public Task CancelledConnectionCannotReleaseAnotherPlayersLoadSlot()
        => ExerciseInitialLoadAsync(cancelWhileQueued: true);

    [Fact]
    public Task LastQueuedConnectionCancellationInheritsDisconnectOfAttachedPredecessor()
        => ExerciseInitialLoadAsync(cancelWhileQueued: true, withPredecessor: true);

    /// <summary>到站通知在节点仲裁处挂起时，签到可先入账；迟到的世界段及命令回执均不得撤销同版余额。</summary>
    [Theory]
    [InlineData(false, 0d)]
    [InlineData(true, 13d)]
    public async Task DelayedArrivalPreservesSameVersionWallet(bool arriveByCommand, double initial)
    {
        await using var fixture = await Fixture.CreateAsync(startSession: false);
        var player = Guid.NewGuid();
        await fixture.SeedPersonalPlayerAsync(player);
        if (initial > 0)
        {
            await fixture.SqlAsync("""
                INSERT INTO economy.player_asset_balances(player_id, asset_id, variant, quantity, version, updated_at)
                VALUES ($1, $2, '', $3, 1, now())
                """, player, Domain.Economy.DailyCheckinRules.RewardItemId, initial);
            await fixture.Adapter.ReloadWalletAndNotifyAsync(player);
        }
        var clear = await fixture.Adapter.ExecuteAsync(player, "queue.clear",
            JsonSerializer.SerializeToElement(new { }), 0, Guid.NewGuid());
        Assert.True(clear.Success, clear.Message);
        var graph = fixture.Catalog.WorldGraph;
        var targetNodeId = graph.Nodes.First(n => n.Id != "node.yunxi-village"
            && graph.PlanFromPosition(null, 0, "node.yunxi-village", n.Id).TotalTravelSeconds > 0).Id;
        var duration = graph.PlanFromPosition(null, 0, "node.yunxi-village", targetNodeId).TotalTravelSeconds;
        var travel = await fixture.Adapter.ExecuteAsync(player, "world.travel",
            JsonSerializer.SerializeToElement(new { targetNodeId }), 0, Guid.NewGuid());
        Assert.True(travel.Success, travel.Message);

        var sessions = new SessionRegistry();
        await using var services = await CreateHandshakeServicesAsync(fixture, sessions);
        using var socket = new HandshakeTestSocket();
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(20));
        var token = timeout.Token;
        var entered = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var resume = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        async ValueTask HoldArrival(Guid id)
        {
            if (id != player || fixture.Presence.GetNodeId(id) != targetNodeId) return;
            entered.TrySetResult();
            await resume.Task.WaitAsync(token);
        }
        async Task<PlayerSnapshotDeltaDto> ReadDeltaAsync()
        {
            var frame = await socket.ReadUntilAsync(WireMessageType.SnapshotDelta, token);
            Assert.True(WireEnvelopeCodec.TryDeserializeJson<PlayerSnapshotDeltaDto>(frame, out var delta));
            return delta!;
        }
        var endpoint = WebSocketEndpoint.HandleAsync(ConnectionContext(services, player, socket, token));
        Task advancing = Task.CompletedTask;
        try
        {
            socket.Send(WireMessageType.Hello, Guid.NewGuid(), 1, new HelloRequest("test", DeviceId: Guid.NewGuid().ToString("D")));
            await socket.ReadUntilAsync(WireMessageType.Snapshot, token);
            await socket.ReadUntilAsync(WireMessageType.SocialState, token);
            var session = Assert.Single(sessions.SnapshotSessions(player));
            fixture.Presence.NodeChanged += HoldArrival;
            fixture.Clock.AdvanceTo(fixture.Clock.UtcNow.AddSeconds(duration + 1));
            var request = Guid.NewGuid();
            if (arriveByCommand)
                socket.Send(WireMessageType.Command, request, 2, new CommandEnvelopeDto(request.ToString("D"),
                    "queue.configure", JsonSerializer.SerializeToElement(new { paused = true }), 0));
            else
                advancing = fixture.Adapter.AdvanceAllAsync(fixture.Clock.UtcNow, token).AsTask();
            await entered.Task.WaitAsync(token);

            var arrived = fixture.Adapter.TryGetLoaded(player)!;
            Assert.Equal(targetNodeId, arrived.State.World.NodeId);
            Assert.Empty(arrived.State.Actions);
            var checkin = new CheckinRuntime(new PostgresCheckinRepository(fixture.Source, fixture.Runtime),
                fixture.Adapter, fixture.Clock, sessions);
            var claim = await checkin.ClaimAsync(player, token);
            Assert.True(claim.Claimed);
            var paid = fixture.Adapter.TryGetLoaded(player)!;
            Assert.Equal(arrived.StateVersion, paid.StateVersion);
            var total = initial + claim.RewardMerit;
            double? Balance(IReadOnlyList<AssetBalanceDto>? rows)
                => rows?.SingleOrDefault(row => row.AssetId == claim.RewardItemId)?.Quantity;
            var wallet = await ReadDeltaAsync();
            Assert.Equal(paid.StateVersion, wallet.StateVersion);
            Assert.Equal(total, Balance(wallet.ChangedAssets));
            Assert.DoesNotContain(wallet.ChangedSections, s => s.Section == PlayerSectionKinds.World);

            resume.TrySetResult();
            await advancing.WaitAsync(token);
            var arrival = await ReadDeltaAsync();
            Assert.Equal(paid.StateVersion, arrival.StateVersion);
            var world = Assert.Single(arrival.ChangedSections, s => s.Section == PlayerSectionKinds.World);
            Assert.Equal(targetNodeId, ((JsonElement)world.Data).GetProperty("nodeId").GetString());
            Assert.Contains(arrival.ChangedSections, s => s.Section == PlayerSectionKinds.ActionQueue);
            if (arriveByCommand)
            {
                var frame = await socket.ReadUntilAsync(WireMessageType.CommandResult, token);
                Assert.Equal(request, frame.RequestId);
                Assert.True(WireEnvelopeCodec.TryDeserializeJson<CommandResultDto>(frame, out var receipt));
                Assert.True(receipt!.Succeeded);
                Assert.Null(receipt.Snapshot);
            }
            var (sections, assets) = session.ReadPushBaseline();
            Assert.Equal(world.Checksum, sections![PlayerSectionKinds.World]);
            var rows = await new PostgresAssetRepository(fixture.Source).LoadBalancesAsync(player, token);
            Assert.Equal(total, Assert.Single(rows, a => a.AssetId == claim.RewardItemId).Quantity);
            Assert.Equal(total, Assert.Single(fixture.Adapter.TryGetLoaded(player)!.Assets, a => a.AssetId == claim.RewardItemId).Quantity);

            // 下一次只切换队列设置，不能再补一笔已送达的签到余额。
            var next = await fixture.Adapter.ExecuteAsync(player, "queue.configure",
                JsonSerializer.SerializeToElement(new { paused = !arriveByCommand }), 0, Guid.NewGuid(), token);
            Assert.True(next.Success, next.Message);
            var followUp = await ReadDeltaAsync();
            Assert.True(followUp.StateVersion > paid.StateVersion);
            Assert.Contains(followUp.ChangedSections, s => s.Section == PlayerSectionKinds.Settings);
            Assert.DoesNotContain(followUp.ChangedSections, s => s.Section == PlayerSectionKinds.World);
            Assert.Null(Balance(arrival.ChangedAssets));
            Assert.Equal(total, Balance(assets));
            Assert.Null(Balance(followUp.ChangedAssets));
        }
        finally
        {
            fixture.Presence.NodeChanged -= HoldArrival;
            resume.TrySetResult();
            await timeout.CancelAsync();
            await endpoint.WaitAsync(TimeSpan.FromSeconds(5));
        }
    }

    [Fact]
    public async Task EarlyReceiptPreservesSameVersionWalletAfterMarketInvalidation()
    {
        await using var fixture = await Fixture.CreateAsync(startSession: false);
        var player = fixture.Players[0];
        var before = fixture.Adapter.TryGetLoaded(player)!;
        var session = new WebSocketSession(player, 4);
        session.CommitFullSnapshot(ProtocolSnapshotMapper.ToSnapshot(before, fixture.Catalog.Fingerprint, fixture.Catalog));
        await fixture.SqlAsync("""
            INSERT INTO economy.player_asset_balances(player_id, asset_id, variant, quantity, version, updated_at)
            VALUES ($1, 'currency.spirit-stone', '', 23, 1, now())
            """, player);
        fixture.Adapter.NotifyMarketWalletCredited(player);
        var id = Guid.NewGuid();
        var result = await fixture.Adapter.ExecuteAsync(player, "queue.configure", JsonSerializer.SerializeToElement(new { }), 0, id);
        Assert.Equal("INVALID_PAYLOAD", result.Code);
        Assert.Equal(before.StateVersion, result.Snapshot.StateVersion);
        lock (session.OutboundSync)
            WebSocketEndpoint.EnqueueCommandResult(session, id.ToString("D"), id, result, fixture.Catalog);
        Assert.True(session.Outbound.TryRead(out var frame));
        Assert.True(WireEnvelopeCodec.TryDeserializeJson<CommandResultDto>(WireEnvelopeCodec.Decode(frame), out var receipt));
        var credit = Assert.Single(receipt!.Snapshot!.Value.GetProperty("changedAssets").EnumerateArray());
        Assert.Equal("currency.spirit-stone", credit.GetProperty("assetId").GetString());
        Assert.Equal(23d, credit.GetProperty("quantity").GetDouble());

        // 丢帧后走全量回执也不能带回更早采集的空钱包。此时驻留快照尚未替换。
        session.MarkDeltaDropped();
        var late = Guid.NewGuid();
        lock (session.OutboundSync)
            WebSocketEndpoint.EnqueueCommandResult(session, late.ToString("D"), late, result with { Snapshot = before }, fixture.Catalog);
        Assert.True(session.Outbound.TryRead(out var full));
        Assert.True(WireEnvelopeCodec.TryDeserializeJson<CommandResultDto>(WireEnvelopeCodec.Decode(full), out var delayed));
        Assert.Equal(CommandResultSnapshotForms.Snapshot, delayed!.SnapshotForm);
        Assert.Equal(23d, Assert.Single(delayed.Snapshot!.Value.GetProperty("assets").EnumerateArray()).GetProperty("quantity").GetDouble());
    }

    private static async Task<ServiceProvider> CreateHandshakeServicesAsync(Fixture fixture, SessionRegistry sessions)
    {
        var social = await fixture.CreateSocialRuntimeAsync();
        var options = ServerOptions.From(new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
        {
            ["Storage:ConnectionString"] = "Host=unused;Database=unused",
            ["OfflineIdle:GraceSeconds"] = "0"
        }).Build());
        var chat = new ChatRuntime(new PostgresChatRepository(fixture.Source), fixture.Social, fixture.Presence);
        return new ServiceCollection().AddLogging()
            .AddSingleton(options).AddSingleton(fixture.Catalog).AddSingleton(sessions)
            .AddSingleton<IHelloAdmissionHook>(new OpenHelloAdmissionHook(sessions))
            .AddSingleton<ILoginAdmission, OpenLoginAdmission>()
            .AddSingleton<IPlayerRuntime>(fixture.Adapter).AddSingleton<IPlayerSimulationClock>(fixture.Clock)
            .AddSingleton(fixture.Presence).AddSingleton(chat).AddSingleton(social)
            .AddSingleton<IPlayerPresenceStatsService>(new PlayerPresenceStatsService(fixture.Presence, fixture.Social, fixture.Clock))
            .AddSingleton(new DisconnectGraceRegistry(fixture.Presence, fixture.Adapter, fixture.Clock, options, NullLogger<DisconnectGraceRegistry>.Instance))
            .AddSingleton(new PostgresAccountRiskRepository(fixture.Source, new AccountRiskPolicyRegistry(), new AccountRiskHasher("ws-login-tests")))
            .AddSingleton(new AccountRiskRequestContext(new EphemeralDataProtectionProvider()))
            .BuildServiceProvider();
    }

    private static DefaultHttpContext ConnectionContext(IServiceProvider services, Guid player,
        HandshakeTestSocket client, CancellationToken cancellation)
    {
        var context = new DefaultHttpContext
        {
            RequestServices = services,
            RequestAborted = cancellation,
            User = new(new ClaimsIdentity([new(ClaimTypes.NameIdentifier, player.ToString("D")), new("player_id", player.ToString("D"))], "test"))
        };
        context.Request.Headers.UserAgent = "DaoHua.TestClient/1.0";
        context.Features.Set<IHttpWebSocketFeature>(client);
        return context;
    }

    private static async Task ExerciseInitialLoadAsync(bool cancelWhileQueued, bool withPredecessor = false)
    {
        await using var fixture = await Fixture.CreateAsync(startSession: false);
        var player = fixture.Players[0];
        var sessions = new SessionRegistry();
        await using var services = await CreateHandshakeServicesAsync(fixture, sessions);
        using var socket = new HandshakeTestSocket();
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(12));
        var token = timeout.Token;
        using var first = new HandshakeTestSocket();
        using var disconnect = CancellationTokenSource.CreateLinkedTokenSource(token);
        Task? predecessor = null;
        var expired = new List<Guid>();
        services.GetRequiredService<DisconnectGraceRegistry>().Expired += id => { expired.Add(id); return ValueTask.CompletedTask; };
        if (withPredecessor)
        {
            predecessor = WebSocketEndpoint.HandleAsync(ConnectionContext(services, player, first, disconnect.Token));
            first.Send(WireMessageType.Hello, Guid.NewGuid(), 1, new HelloRequest("test", DeviceId: Guid.NewGuid().ToString("D")));
            await first.ReadUntilAsync(WireMessageType.Snapshot, token);
            await first.ReadUntilAsync(WireMessageType.SocialState, token);
        }
        await using var connection = await fixture.Source.OpenConnectionAsync(token);
        await using var blocked = await connection.BeginTransactionAsync(token);
        await using (var hold = new NpgsqlCommand("LOCK TABLE social.friendships IN ACCESS EXCLUSIVE MODE", connection, blocked))
            await hold.ExecuteNonQueryAsync(token);
        // 占住全部装载位置。先验证准入回执可到达，角色和快照仍须等到有可用位置。
        var slots = sessions.RuntimeLoadGate;
        var count = slots.CurrentCount;
        for (var i = 0; i < count; i++) await slots.WaitAsync(token);
        var endpoint = WebSocketEndpoint.HandleAsync(ConnectionContext(services, player, socket, token));
        try
        {
            socket.Send(WireMessageType.Hello, Guid.NewGuid(), 1, new HelloRequest("test", DeviceId: Guid.NewGuid().ToString("D")));
            await socket.ReadUntilAsync(WireMessageType.HelloAck, token);
            var detachedAt = fixture.Clock.UtcNow;
            if (predecessor is not null)
            {
                await blocked.RollbackAsync(token);
                await disconnect.CancelAsync();
                await predecessor.WaitAsync(token);
                Assert.Empty(expired);
                fixture.Clock.AdvanceTo(detachedAt.AddSeconds(3));
            }
            var session = Assert.Single(sessions.SnapshotSessions(player));
            Assert.False(session.RuntimeAttached);
            Assert.True(session.HandshakeSnapshotPending);
            if (cancelWhileQueued)
            {
                await timeout.CancelAsync();
                await endpoint.WaitAsync(TimeSpan.FromSeconds(5));
                Assert.False(session.RuntimeAttached);
                Assert.Empty(sessions.SnapshotSessions(player));
                Assert.Equal(0, slots.CurrentCount);
                if (withPredecessor)
                {
                    Assert.Equal(player, Assert.Single(expired));
                    Assert.Equal(detachedAt, session.PriorDisconnectAt);
                    Assert.False(fixture.Presence.IsOnline(player));
                    Assert.Null(fixture.Adapter.TryGetLoaded(player));
                }
                else Assert.Empty(expired);
                return;
            }
            slots.Release();
            await socket.ReadUntilAsync(WireMessageType.Snapshot, token);
            Assert.True(session.RuntimeAttached);
            Assert.Equal(1, slots.CurrentCount);
            var ping = Guid.NewGuid();
            socket.Send(WireMessageType.Ping, ping, 2, new { });
            Assert.Equal(ping, (await socket.ReadUntilAsync(WireMessageType.Pong, token)).RequestId);
            var command = Guid.NewGuid();
            socket.Send(WireMessageType.Command, command, 3,
                new CommandEnvelopeDto(command.ToString("D"), "queue.configure", JsonSerializer.SerializeToElement(new { loopEnabled = true }), 0));
            var result = await socket.ReadUntilAsync(WireMessageType.CommandResult, token);
            Assert.Equal(command, result.RequestId);
            Assert.True(WireEnvelopeCodec.TryDeserializeJson<CommandResultDto>(result, out var resultDto) && resultDto?.Succeeded == true);

            await blocked.RollbackAsync(token);
            var initial = await socket.ReadUntilAsync(WireMessageType.SocialState, token);
            Assert.True(WireEnvelopeCodec.TryDeserializeJson<SocialStateDto>(initial, out var view));
            Assert.Equal(3, view!.Party!.Members.Count);
        }
        finally
        {
            await timeout.CancelAsync();
            await endpoint.WaitAsync(TimeSpan.FromSeconds(5));
            var held = cancelWhileQueued ? count : count - 1;
            if (held > 0) slots.Release(held);
        }
    }

    /// <summary>邻居和异地队友的纯存在感刷新，在好友关系读不可用时仍能投影。</summary>
    [Fact]
    public async Task PresenceProjectionKeepsPartyAndDoesNotReadLockedFriendships()
    {
        await using var fixture = await Fixture.CreateAsync(startSession: false);
        var player = fixture.Players[0];
        var distant = fixture.Players[1];
        var departing = fixture.Players[2];
        await fixture.Presence.UpdateNodeAsync(distant, "node.herb-valley");
        var social = await fixture.CreateSocialRuntimeAsync();
        var baseline = await social.BuildViewAsync(player, null, CancellationToken.None);
        Assert.Contains(baseline.State.NearbyPlayers, nearby => nearby.PlayerId == departing.ToString("D"));
        var completed = new TaskCompletionSource<SocialStateDto>(TaskCreationOptions.RunContinuationsAsynchronously);
        var fullReloads = 0;
        social.StateChanged += _ => { Interlocked.Increment(ref fullReloads); return ValueTask.CompletedTask; };
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(10));
        var token = timeout.Token;
        social.PresenceViewChanged += async change =>
        {
            if (await social.ProjectPresenceAsync(player, baseline, change, token) is { } projection
                && projection.State.NearbyPlayers.All(peer => peer.PlayerId != departing.ToString("D"))
                && projection.State.Party!.Members.Any(member => member.PlayerId == distant.ToString("D") && !member.Online))
                completed.TrySetResult(projection.State);
        };
        await using var connection = await fixture.Source.OpenConnectionAsync(token);
        await using var blocked = await connection.BeginTransactionAsync(token);
        await using (var hold = new NpgsqlCommand("LOCK TABLE social.friendships IN ACCESS EXCLUSIVE MODE", connection, blocked))
            await hold.ExecuteNonQueryAsync(token);

        await fixture.Presence.UnregisterAsync(departing, fixture.Clock.UtcNow, token);
        var offlineAt = fixture.Clock.UtcNow;
        await fixture.Presence.UnregisterAsync(distant, offlineAt, token);
        var update = await completed.Task.WaitAsync(token);
        Assert.Equal(0, Volatile.Read(ref fullReloads));
        Assert.Equal(baseline.State.Party!.PartyId, update.Party!.PartyId);
        var member = Assert.Single(update.Party.Members, member => member.PlayerId == distant.ToString("D"));
        Assert.Equal(PlayerPresenceStates.Idle, member.PresenceStatus);
        Assert.Equal(offlineAt.ToUnixTimeMilliseconds(), member.OfflineSinceUnixMilliseconds);
    }

    private sealed class HandshakeTestSocket : WebSocket, IHttpWebSocketFeature
    {
        private readonly Channel<byte[]> _inbound = Channel.CreateUnbounded<byte[]>();
        private readonly Channel<byte[]> _outbound = Channel.CreateUnbounded<byte[]>();
        private WebSocketState _state = WebSocketState.Open;
        public bool IsWebSocketRequest => true;
        public Task<WebSocket> AcceptAsync(WebSocketAcceptContext context) => Task.FromResult<WebSocket>(this);
        public override WebSocketCloseStatus? CloseStatus => null;
        public override string? CloseStatusDescription => null;
        public override WebSocketState State => _state;
        public override string? SubProtocol => null;
        public override void Abort() => _state = WebSocketState.Aborted;
        public override void Dispose() => _state = WebSocketState.Closed;
        public override Task CloseAsync(WebSocketCloseStatus status, string? description, CancellationToken token) =>
            CloseOutputAsync(status, description, token);
        public override Task CloseOutputAsync(WebSocketCloseStatus status, string? description, CancellationToken token)
        {
            _state = WebSocketState.CloseSent;
            _outbound.Writer.TryComplete(new IOException($"服务端提前关闭：{(int)status} {description}"));
            return Task.CompletedTask;
        }
        public override async Task<WebSocketReceiveResult> ReceiveAsync(ArraySegment<byte> buffer, CancellationToken cancellationToken)
        {
            var frame = await _inbound.Reader.ReadAsync(cancellationToken);
            frame.CopyTo(buffer.AsSpan());
            return new(frame.Length, WebSocketMessageType.Binary, true);
        }
        public override Task SendAsync(ArraySegment<byte> buffer, WebSocketMessageType type, bool end, CancellationToken token)
        {
            _outbound.Writer.TryWrite(buffer.ToArray());
            return Task.CompletedTask;
        }
        internal void Send<T>(WireMessageType type, Guid id, long sequence, T value) =>
            Assert.True(_inbound.Writer.TryWrite(WireEnvelopeCodec.EncodeJson(type, id, sequence, value)));
        internal async Task<WireEnvelope> ReadUntilAsync(WireMessageType type, CancellationToken token)
        {
            while (true)
            {
                var frame = WireEnvelopeCodec.Decode(await _outbound.Reader.ReadAsync(token));
                Assert.NotEqual(WireMessageType.Error, frame.MessageType);
                if (frame.MessageType == type) return frame;
            }
        }
    }

    private sealed class Fixture : IAsyncDisposable
    {
        private Fixture(NpgsqlDataSource source, DateTimeOffset startedAt, Guid[] players, bool owned, bool duelMatching)
        {
            Source = source;
            StartedAt = startedAt;
            Players = players;
            Clock = new TestSimulationClock(startedAt);
            Sections = new(source, NullLogger<PostgresSectionRepository>.Instance);
            Store = new(source);
            Social = new(source);
            Ecs = new(Catalog, startedAt, shardCount: 2, duelAdvance: duelMatching ? new DuelAdvanceOptions(true) : null);
            Runtime = new(Catalog, Store, Presence, Clock, Ecs, NullLogger<ActionParticipationRuntime>.Instance);
            Adapter = new(Ecs, Sections, new PostgresAssetRepository(source),
                new PostgresEconomyRepository(source, NullLogger<PostgresEconomyRepository>.Instance), Catalog,
                NullLogger<EcsPlayerRuntimeAdapter>.Instance, simulationClock: Clock,
                ownership: owned ? new PostgresPlayerOwnershipRepository(source) : null,
                socialRepository: Social, participationRuntime: Runtime, participationSessions: Store);
        }

        public NpgsqlDataSource Source { get; }
        public GameDataCatalog Catalog { get; } = GameDataCatalog.LoadEmbedded();
        public DateTimeOffset StartedAt { get; }
        public Guid[] Players { get; }
        public Guid PartyId { get; private set; }
        public string SessionId { get; } = $"action:{Guid.NewGuid():N}";
        public Dictionary<Guid, Guid> PersonalActions { get; } = [];
        public TestSimulationClock Clock { get; }
        public OnlinePresenceRegistry Presence { get; } = new();
        public PostgresSectionRepository Sections { get; }
        public PostgresParticipationSessionStore Store { get; }
        public PostgresSocialRepository Social { get; }
        public ActionParticipationRuntime Runtime { get; }
        public EcsGameRuntime Ecs { get; }
        public EcsPlayerRuntimeAdapter Adapter { get; }

        public static async Task<Fixture> CreateAsync(bool owned = false, bool startSession = true,
            TimeSpan? age = null, bool duelMatching = false)
        {
            var source = PostgresTestSchema.GetSharedDataSource(PostgresTestSchema.RequireConnectionString("三成员会话装配集成测试"));
            await PostgresTestSchema.EnsureAsync(source);
            // age 让整场夹具时钟锚定到过去：会话/成员时钟自该时刻起算，模拟「会话已停更 age」的合法形态。
            var startedAt = DateTimeOffset.FromUnixTimeMilliseconds(
                DateTimeOffset.UtcNow.Subtract(age ?? TimeSpan.FromMinutes(5)).ToUnixTimeMilliseconds());
            var bytes = Guid.NewGuid().ToByteArray();
            var players = Enumerable.Range(0, 3).Select(index =>
            {
                bytes[^1] = (byte)index;
                return new Guid(bytes);
            }).ToArray();
            var fixture = new Fixture(source, startedAt, players, owned, duelMatching);
            await fixture.SeedPersonalPlayersAsync(players);
            fixture.PartyId = await fixture.Social.CreatePartyAsync(players[0], PartyProfileRecord.Default, startedAt);
            foreach (var player in players.Skip(1))
                Assert.Equal(PartyJoinResult.Joined, await fixture.Social.TryJoinPartyAsync(fixture.PartyId, player, startedAt));
            await fixture.Social.TryUpdatePartyOpenSlotsAsync(fixture.PartyId, 3, startedAt);
            foreach (var player in players)
                await fixture.Social.TrySetPartyMemberReadyAsync(player, true);
            if (!startSession) return fixture;
            var frozen = new List<ActionParticipantSnapshot>();
            foreach (var player in players)
                await fixture.Adapter.MutateOwnedAsync(player, aggregate => frozen.Add(aggregate.CaptureActionParticipantSnapshot(fixture.Catalog)));
            var spec = new ActionParticipationSpec(fixture.SessionId, "encounter.qi-beast", "node.yunxi-village", 97,
                frozen.Average(member => member.SearchSpeedPoints), startedAt.ToUnixTimeMilliseconds() / 1000d, frozen)
            { ActionId = new("combat.hunt-qi-beast") };
            await fixture.Runtime.CreateAsync(fixture.PartyId, spec);
            Assert.Equal(1, (await fixture.Store.LoadAsync(fixture.SessionId))!.Version);
            foreach (var player in players)
                Assert.Equal(1, Assert.Single(await fixture.Store.LoadPendingAsync(player)).Sequence);
            foreach (var player in players)
                await fixture.Adapter.MutateOwnedAsync(player, aggregate => aggregate.StartActionParticipation(spec, startedAt, fixture.Catalog.Actions));
            return fixture;
        }

        public Task SeedPersonalPlayerAsync(Guid player) => SeedPersonalPlayersAsync([player]);

        public async Task SeedPersonalPlayersAsync(IReadOnlyList<Guid> players)
        {
            var names = players.Select(player => player.ToString()).ToArray();
            await SqlAsync("""
                INSERT INTO identity.accounts
                SELECT id, name, '\x00'::bytea, '\x00'::bytea, 100000, 1, $3, $3
                FROM unnest($1::uuid[], $2::text[]) AS t(id, name)
                """, players.ToArray(), names, StartedAt);
            await SqlAsync("""
                INSERT INTO identity.players(player_id,account_id,display_name,display_name_normalized,created_at,last_seen_at,status)
                SELECT id, id, name, name, $3, $3, 1
                FROM unnest($1::uuid[], $2::text[]) AS t(id, name)
                """, players.ToArray(), names, StartedAt);
            var flushItems = new List<SectionWrite>();
            foreach (var player in players)
            {
                var aggregate = PlayerAggregate.Create(new(player), new(player), player.ToString(), StartedAt, Catalog.Fingerprint);
                aggregate.World.NodeId = "node.yunxi-village";
                // 高境界挑战低阶遭遇，保证实际产生掉落与经验。
                aggregate.Progression.RealmLevel = 50;
                PlayerAttributeResolver.Apply(aggregate, Catalog);
                aggregate.Resources.Hitpoints = aggregate.Resources.MaxHitpoints;
                aggregate.Resources.Manapoints = aggregate.Resources.MaxManapoints;
                var personal = aggregate.Enqueue(new ActionIntent(new("cultivation.draw-qi"), -1), StartedAt, Catalog.Actions);
                PersonalActions[player] = personal.Id;
                flushItems.AddRange(SectionCodec.EncodeAggregateFull(aggregate.ExportState(), DateTimeOffset.UtcNow));
            }
            await Sections.EnqueueSectionsAsync(flushItems);
            await Sections.FlushPendingAsync(256, TimeSpan.FromSeconds(30));
            foreach (var player in players)
            {
                await using var connection = await Runtime.PrepareConnectionAsync(player, Clock.UtcNow);
                await Adapter.AttachConnectionAsync(player);
                await Presence.RegisterAsync(player, player.ToString(), "node.yunxi-village");
            }
        }

        /// <summary>装配真实社交运行时：完整仲裁链路（开打/散场/成员就绪位常驻）与生产同构。</summary>
        public async Task<SocialRuntime> CreateSocialRuntimeAsync(
            IActionParticipationRuntime? participation = null,
            PostgresPlayerCardAccessRepository? playerCardAccess = null)
        {
            var options = ServerOptions.From(new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
            {
                ["Storage:ConnectionString"] = "Host=unused;Database=unused"
            }).Build());
            var market = new MarketRuntime(new PostgresMarketRepository(Source, options,
                NullLogger<PostgresMarketRepository>.Instance), options, NullLogger<MarketRuntime>.Instance);
            return await Task.FromResult(new SocialRuntime(Social, Presence,
                new PartyValuationService(Adapter, Sections, market, Catalog),
                new ChatRuntime(new PostgresChatRepository(Source), Social, Presence),
                Catalog, NullLogger<SocialRuntime>.Instance, Adapter, Clock,
                participation ?? Runtime, Sections, new PostgresAssetRepository(Source),
                playerCardAccess: playerCardAccess));
        }

        public async Task<Protocol.SocialActionDto> ReadinessAsync(Guid playerId, string action, Guid? presetId = null)
        {
            var party = (await Social.GetPartyAsync(PartyId))!;
            var member = Assert.Single(party.Members, candidate => candidate.PlayerId == playerId);
            return new(Guid.NewGuid().ToString("D"), action, PartyId: PartyId.ToString("D"),
                PresetId: presetId?.ToString("D"), PreparationGeneration: member.PreparationGeneration.ToString("D"));
        }

        public string RewardSnapshot(Guid player)
        {
            var snapshot = Adapter.TryGetLoaded(player)!;
            return JsonSerializer.Serialize(new
            {
                snapshot.State.Progression.CombatExperience,
                snapshot.State.Progression.Experience,
                snapshot.State.Progression.Foundation,
                Assets = snapshot.Assets.OrderBy(asset => asset.AssetId).ThenBy(asset => asset.Variant).Select(asset => new { asset.AssetId, asset.Variant, asset.Quantity })
            });
        }

        public async Task<long> SettlementTransactionCountAsync()
        {
            await using var command = Source.CreateCommand("SELECT count(*) FROM economy.transactions WHERE actor_id = ANY($1) AND transaction_type = 'participation.settlement'");
            command.Parameters.AddWithValue(Players);
            return (long)(await command.ExecuteScalarAsync())!;
        }

        public async Task SqlAsync(string sql, params object[] values)
        {
            await using var command = Source.CreateCommand(sql);
            foreach (var value in values) command.Parameters.AddWithValue(value);
            await command.ExecuteNonQueryAsync();
        }

        public async ValueTask DisposeAsync()
        {
            await Adapter.DisposeAsync();
            await SqlAsync("DELETE FROM social.party_session_inbox WHERE session_id = $1", SessionId);
            await SqlAsync("DELETE FROM social.party_sessions WHERE session_id = $1", SessionId);
            await SqlAsync("DELETE FROM social.parties WHERE party_id = $1", PartyId);
        }
    }
}

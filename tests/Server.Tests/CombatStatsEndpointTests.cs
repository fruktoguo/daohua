using System.Net;
using System.Security.Claims;
using System.Text.Json;
using Domain.Combat;
using Domain.Common;
using Domain.GameData;
using Domain.Player;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Protocol;
using Server.Clean;
using System.Text.Encodings.Web;
using Xunit;

namespace Server.Tests;

/// <summary>
/// <c>GET /api/v1/players/{playerId}/combat-stats</c> 端点回归：鉴权隔离、参数校验、
/// 脱战口径、单人/组队战斗中自身·盟友·敌怪的战内 Buff 实时折叠数值与联动攻击间隔校验。
/// </summary>
public sealed class CombatStatsEndpointTests
{
    private static readonly Guid Self = Guid.Parse("51000000-0000-4000-8000-000000000001");
    private static readonly Guid Ally = Guid.Parse("51000000-0000-4000-8000-000000000002");
    private static readonly Guid Stranger = Guid.Parse("51000000-0000-4000-8000-000000000003");

    private sealed class HostFixture : IAsyncDisposable
    {
        public required WebApplication App;
        public required HttpClient Client;
        public required StubRuntime Runtime;

        public async ValueTask DisposeAsync()
        {
            Client.Dispose();
            await App.DisposeAsync();
        }
    }

    private static async Task<HostFixture> StartAsync(GameDataCatalog catalog)
    {
        var runtime = new StubRuntime();
        var builder = WebApplication.CreateBuilder();
        builder.WebHost.UseUrls("http://127.0.0.1:0");
        builder.Services.AddAuthentication("test")
            .AddScheme<AuthenticationSchemeOptions, HeaderAuthHandler>("test", _ => { });
        builder.Services.AddAuthorization();
        builder.Services.AddSingleton(catalog);
        builder.Services.AddSingleton<IPlayerRuntime>(runtime);
        var app = builder.Build();
        app.UseAuthentication();
        app.UseAuthorization();
        var players = app.MapGroup("/api/v1/players").RequireAuthorization();
        Server.CombatStatsEndpoints.Map(players);
        await app.StartAsync();
        return new HostFixture
        {
            App = app,
            Client = new HttpClient { BaseAddress = new Uri(app.Urls.Single()) },
            Runtime = runtime
        };
    }

    private static void As(HttpClient client, Guid playerId)
    {
        client.DefaultRequestHeaders.Remove("x-test-player");
        client.DefaultRequestHeaders.Add("x-test-player", playerId.ToString("D"));
    }

    private static PlayerRuntimeSnapshot MakeSnapshot(GameDataCatalog catalog, Guid playerId, string name, PlayerAggregateState? customState = null)
    {
        var state = customState ?? PlayerAggregate.Create(
            new PlayerId(playerId), new AccountId(playerId),
            name, DateTimeOffset.UnixEpoch, catalog.Fingerprint).ExportState();
        return new PlayerRuntimeSnapshot(
            playerId, playerId.ToString("D"), name, 1,
            DateTimeOffset.FromUnixTimeSeconds(1_700_000_000), state, 0, []);
    }

    [Fact]
    public async Task AuthAndValidationGuards_WorkAsExpected()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        await using var host = await StartAsync(catalog);
        host.Runtime.Loaded[Self] = MakeSnapshot(catalog, Self, "甲修");

        var anon = await host.Client.GetAsync($"/api/v1/players/{Self}/combat-stats");
        Assert.Equal(HttpStatusCode.Unauthorized, anon.StatusCode);

        As(host.Client, Self);
        var other = await host.Client.GetAsync($"/api/v1/players/{Stranger}/combat-stats");
        Assert.Equal(HttpStatusCode.Forbidden, other.StatusCode);

        var badSide = await host.Client.GetAsync($"/api/v1/players/{Self}/combat-stats?side=boss");
        Assert.Equal(HttpStatusCode.BadRequest, badSide.StatusCode);

        var badIndex = await host.Client.GetAsync($"/api/v1/players/{Self}/combat-stats?side=enemy&index=-1");
        Assert.Equal(HttpStatusCode.BadRequest, badIndex.StatusCode);
    }

    [Fact]
    public async Task OutOfCombat_ReturnsBaseEqualToEffectiveAndNoStoreCache()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        await using var host = await StartAsync(catalog);
        host.Runtime.Loaded[Self] = MakeSnapshot(catalog, Self, "甲修");
        As(host.Client, Self);

        var response = await host.Client.GetAsync($"/api/v1/players/{Self}/combat-stats");
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.True(response.Headers.CacheControl?.NoStore);

        using var doc = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        var root = doc.RootElement;
        Assert.Equal("self", root.GetProperty("side").GetString());
        Assert.False(root.GetProperty("inCombat").GetBoolean());
        Assert.Equal(JsonValueKind.Null, root.GetProperty("phase").ValueKind);

        var baseAtk = root.GetProperty("baseAttributes").GetProperty("physicalAttack").GetDouble();
        var effAtk = root.GetProperty("effectiveAttributes").GetProperty("physicalAttack").GetDouble();
        Assert.Equal(baseAtk, effAtk, 10);
    }

    [Fact]
    public async Task AdaptiveArmor_ProjectsOutsideBattleAndQueueOnlyConversionDoesNotChangeBaseStats()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        await using var host = await StartAsync(catalog);
        As(host.Client, Self);
        var original = MakeSnapshot(catalog, Self, "剑修").State;
        var state = original with
        {
            // 初始境界法抗为零，使用有法抗的境界才能区分是否完成派生。
            Progression = original.Progression with { RealmLevel = 60, TraitIds = [CombatTraitRules.ShiyingZhuangjiaTraitId] }
        };
        var external = PlayerAttributeResolver.Resolve(state, catalog);
        Assert.True(external.MagicResistance > 0);
        var snapshot = MakeSnapshot(catalog, Self, "剑修", state);
        host.Runtime.Loaded[Self] = snapshot;
        using var response = await host.Client.GetAsync($"/api/v1/players/{Self}/combat-stats");
        using var doc = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        var root = doc.RootElement;
        Assert.Equal(external.MagicResistance, root.GetProperty("baseAttributes").GetProperty("magicResistance").GetDouble());
        Assert.Equal(0, root.GetProperty("effectiveAttributes").GetProperty("magicResistance").GetDouble());
        var initial = ProtocolSnapshotMapper.BuildDelta(snapshot, catalog.Fingerprint, catalog, null,
            null, null, out var checksums, out var assets);
        var attrs = ReadAttributes(initial.ChangedSections);
        Assert.Equal(external.Armor + external.MagicResistance, attrs.GetProperty("armor").GetDouble(), 10);
        Assert.Equal(0, attrs.GetProperty("magicResistance").GetDouble());

        // 当前装配有适应装甲，开战时未装配；仅行动队列变化也必须刷新内视，且只读入场特质。
        var expedition = new CombatExpeditionState(catalog.CombatEncounters.Keys.First(), CombatExpeditionPhase.Combat,
            0, 0, 7, 1, 80, 30, 2, 0, 0, CombatOutcome.Running, 1)
        {
            PlayerState = new CombatantSnapshot(80, 30, 2, 0, 0, Buffs: [new("buff.shuangji-yin", 60, 153)])
        };
        var action = new QueuedActionState(Guid.NewGuid(), new(new ActionId("combat.test"), 1),
            DateTimeOffset.UnixEpoch, ActionQueueStatus.Running, 1, 1, 0, Expedition: expedition);
        var live = snapshot with { State = state with { Actions = [action] }, StateVersion = 2, WireAttributesChanged = false };
        var delta = ProtocolSnapshotMapper.BuildDelta(live, catalog.Fingerprint, catalog,
            new HashSet<PlayerSectionKind> { PlayerSectionKind.ActionQueue }, checksums, assets, out _, out _);
        attrs = ReadAttributes(delta.ChangedSections);
        Assert.Equal(external.MagicResistance, attrs.GetProperty("magicResistance").GetDouble());
        Assert.Equal(0, attrs.GetProperty("physicalAttack").GetDouble());
        Assert.Equal(external.SpellAttack + Math.Floor(external.PhysicalAttack * 0.765), attrs.GetProperty("spellAttack").GetDouble(), 10);
        Assert.Equal(external.MagicResistance, external.ToCombatant(state.Progression.CombatExperience).MagicResistance);

        static JsonElement ReadAttributes(IEnumerable<PlayerSectionDto> sections)
            => JsonSerializer.SerializeToElement(Assert.Single(sections, s => s.Section == "combat").Data,
                ProtocolJson.Options).GetProperty("attributes");
    }

    [Fact]
    public async Task SoloCombat_SelfAndEnemy_ReturnFoldedLiveAttributes()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        await using var host = await StartAsync(catalog);
        var monsterId = catalog.CombatMonsters.Keys.First();
        var encounterId = catalog.CombatEncounters.Keys.First();
        var baseState = PlayerAggregate.Create(
            new PlayerId(Self), new AccountId(Self),
            "剑修", DateTimeOffset.UnixEpoch, catalog.Fingerprint).ExportState();

        var selfBuffs = new CombatBuffState[]
        {
            new("buff.jianyi", 60, Stacks: 2, Name: "剑意", Effects:
            [
                new(BuffEffectChannel.AttackPowerPostRatio, 0.30),
                new(BuffEffectChannel.AttackSpeedPoints, 100),
                new(BuffEffectChannel.DamageBonusPoints, 25),
                new(BuffEffectChannel.ThreatPoints, 40)
            ])
        };
        var enemyBuffs = new CombatBuffState[]
        {
            new("buff.shatter", 60, Stacks: 1, Name: "破甲", Effects:
            [
                new(BuffEffectChannel.ResistancePoints, -100)
            ])
        };

        var expedition = new CombatExpeditionState(
            encounterId,
            CombatExpeditionPhase.Combat,
            PhaseElapsedSeconds: 5,
            PhaseDurationSeconds: 0,
            Seed: 42,
            BattleElapsedSeconds: 12.5,
            PlayerHitpoints: 80,
            PlayerManapoints: 40,
            PlayerNextAttackAtSeconds: 13.0,
            PlayerAttackCount: 4,
            PlayerThreat: 100,
            Outcome: CombatOutcome.Running,
            WaveNumber: 1,
            Enemies:
            [
                new ExpeditionEnemyState(monsterId, new CombatantSnapshot(50, 10, 14.0, 2, 10, Buffs: enemyBuffs))
            ])
        {
            PlayerState = new CombatantSnapshot(
                80, 40, 13.0, 4, 100,
                ThreatBonusPoints: 10,
                BonusAbsorptionPoints: 15,
                Buffs: selfBuffs)
            {
                Shield = 55
            }
        };

        var combatAction = new QueuedActionState(
            Guid.NewGuid(),
            new ActionIntent(new ActionId("combat.test"), 1),
            DateTimeOffset.UnixEpoch,
            ActionQueueStatus.Running,
            ProgressSeconds: 12.5,
            RemainingRepeats: 1,
            CompletedRepeats: 0,
            Expedition: expedition);

        var liveState = baseState with { Actions = [combatAction] };
        host.Runtime.Loaded[Self] = MakeSnapshot(catalog, Self, "剑修", liveState);
        As(host.Client, Self);

        // 1. 查玩家自身战内实时数值
        var selfResp = await host.Client.GetAsync($"/api/v1/players/{Self}/combat-stats?side=self");
        Assert.Equal(HttpStatusCode.OK, selfResp.StatusCode);
        using (var doc = JsonDocument.Parse(await selfResp.Content.ReadAsStringAsync()))
        {
            var root = doc.RootElement;
            Assert.True(root.GetProperty("inCombat").GetBoolean());
            Assert.Equal("combat", root.GetProperty("phase").GetString());
            Assert.Equal(55, root.GetProperty("unit").GetProperty("shield").GetDouble(), 10);

            var baseAttrs = root.GetProperty("baseAttributes");
            var effAttrs = root.GetProperty("effectiveAttributes");
            // 2 层剑意 AttackPowerPostRatio=+0.60 -> 实时物理攻击 = 基础 × 1.6
            Assert.Equal(baseAttrs.GetProperty("physicalAttack").GetDouble() * 1.6,
                effAttrs.GetProperty("physicalAttack").GetDouble(), 10);
            // 2 层 AttackSpeedPoints=+200，攻击间隔显著缩短
            Assert.Equal(baseAttrs.GetProperty("attackSpeedPoints").GetDouble() + 200,
                effAttrs.GetProperty("attackSpeedPoints").GetDouble(), 10);
            Assert.True(effAttrs.GetProperty("attackIntervalMilliseconds").GetDouble()
                < baseAttrs.GetProperty("attackIntervalMilliseconds").GetDouble());
            // 总增伤 +50、额外免伤 +15、威胁增幅 +10(修正)+80(2层×40)
            Assert.Equal(baseAttrs.GetProperty("totalDamageBonusPoints").GetDouble() + 50,
                effAttrs.GetProperty("totalDamageBonusPoints").GetDouble(), 10);
            Assert.Equal(baseAttrs.GetProperty("damageAbsorptionPoints").GetDouble() + 15,
                effAttrs.GetProperty("damageAbsorptionPoints").GetDouble(), 10);
            Assert.Equal(baseAttrs.GetProperty("threatBonusPoints").GetDouble() + 90,
                effAttrs.GetProperty("threatBonusPoints").GetDouble(), 10);
        }

        // 2. 查敌怪战内实时数值（破防 -50 点使双抗减半）
        var enemyResp = await host.Client.GetAsync($"/api/v1/players/{Self}/combat-stats?side=enemy&index=0");
        Assert.Equal(HttpStatusCode.OK, enemyResp.StatusCode);
        using (var doc = JsonDocument.Parse(await enemyResp.Content.ReadAsStringAsync()))
        {
            var root = doc.RootElement;
            Assert.Equal("enemy", root.GetProperty("side").GetString());
            Assert.Equal(monsterId, root.GetProperty("unit").GetProperty("enemyId").GetString());
            var baseArmor = root.GetProperty("baseAttributes").GetProperty("armor").GetDouble();
            var effArmor = root.GetProperty("effectiveAttributes").GetProperty("armor").GetDouble();
            Assert.Equal(baseArmor * 0.5, effArmor, 10);
        }

        // 3. 敌怪越界下标返回 404
        var missingEnemy = await host.Client.GetAsync($"/api/v1/players/{Self}/combat-stats?side=enemy&index=3");
        Assert.Equal(HttpStatusCode.NotFound, missingEnemy.StatusCode);
    }

    [Fact]
    public async Task PartyCombat_AllyIndex_ReturnsFrozenBaseAndFoldedLiveAttributes()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        await using var host = await StartAsync(catalog);
        var encounterId = catalog.CombatEncounters.Keys.First();
        var baseState = PlayerAggregate.Create(
            new PlayerId(Self), new AccountId(Self),
            "队长", DateTimeOffset.UnixEpoch, catalog.Fingerprint).ExportState();

        var selfStats = CombatantStats.Create(500, 60, 40, 2.0, 20, 10);
        var allyStats = CombatantStats.Create(800, 100, 100, 2.0, 30, 20) with { MagicResistance = 80 };
        var spec = new ActionParticipationSpec(
            Guid.NewGuid().ToString("D"),
            encounterId,
            baseState.World.NodeId,
            Seed: 7,
            SearchSpeedPoints: 0,
            StartedAtUnixSeconds: 1_700_000_000,
            Members:
            [
                new ActionParticipantSnapshot(Self.ToString("D"), "队长", 1, 0, 0, 500, 100, selfStats, []),
                new ActionParticipantSnapshot(Ally.ToString("D"), "铁壁队友", 2, 0, 0, 800, 100, allyStats, [])
            ])
        {
            ActionId = new ActionId("combat.test")
        };

        var allyBuffs = new CombatBuffState[]
        {
            new("buff.jianjue", 60, Stacks: 20, Name: "坚决", Effects:
            [
                new(BuffEffectChannel.DefensePostRatio, 0.01),
                new(BuffEffectChannel.MagicResistancePostRatio, 0.01)
            ])
        };

        var expedition = new CombatExpeditionState(
            encounterId,
            CombatExpeditionPhase.Combat,
            0, 0, 7, 8.0,
            500, 100, 9.0, 2, 10, CombatOutcome.Running, 1)
        {
            PlayerState = new CombatantSnapshot(500, 100, 9.0, 2, 10),
            Allies = [new ExpeditionAllyState(1, new CombatantSnapshot(750, 90, 9.5, 2, 50, Buffs: allyBuffs) { Shield = 120 })],
            SelfIndex = 0
        };

        var action = new QueuedActionState(
            Guid.NewGuid(),
            new ActionIntent(new ActionId("combat.test"), 1),
            DateTimeOffset.UnixEpoch,
            ActionQueueStatus.Running,
            ProgressSeconds: 8.0,
            RemainingRepeats: 1,
            CompletedRepeats: 0,
            Expedition: expedition,
            Participation: new ActionParticipationBinding(spec));

        host.Runtime.Loaded[Self] = MakeSnapshot(catalog, Self, "队长", baseState with { Actions = [action] });
        As(host.Client, Self);

        var allyResp = await host.Client.GetAsync($"/api/v1/players/{Self}/combat-stats?side=ally&index=1");
        Assert.Equal(HttpStatusCode.OK, allyResp.StatusCode);
        var queue = JsonSerializer.SerializeToElement(ProtocolSnapshotMapper.ToActionQueueSection([action], catalog,
            new UnitInspectDto("ally", 1)), ProtocolJson.Options);
        var inspected = queue[0].GetProperty("expedition").GetProperty("allies")[1].GetProperty("attributes");
        Assert.Equal(120, inspected.GetProperty("armor").GetDouble(), 10);
        Assert.Equal(96, inspected.GetProperty("magicResistance").GetDouble(), 10);
        using (var doc = JsonDocument.Parse(await allyResp.Content.ReadAsStringAsync()))
        {
            var root = doc.RootElement;
            Assert.Equal("ally", root.GetProperty("side").GetString());
            Assert.True(root.GetProperty("inCombat").GetBoolean());
            Assert.Equal("铁壁队友", root.GetProperty("unit").GetProperty("name").GetString());
            Assert.Equal(120, root.GetProperty("unit").GetProperty("shield").GetDouble(), 10);
            Assert.Equal(100, root.GetProperty("baseAttributes").GetProperty("armor").GetDouble(), 10);
            Assert.Equal(120, root.GetProperty("effectiveAttributes").GetProperty("armor").GetDouble(), 10);
            Assert.Equal(80, root.GetProperty("baseAttributes").GetProperty("magicResistance").GetDouble(), 10);
            Assert.Equal(96, root.GetProperty("effectiveAttributes").GetProperty("magicResistance").GetDouble(), 10);
        }

        var outOfRange = await host.Client.GetAsync($"/api/v1/players/{Self}/combat-stats?side=ally&index=9");
        Assert.Equal(HttpStatusCode.NotFound, outOfRange.StatusCode);
    }

    [Fact]
    public async Task FrozenConversionBuffs_AppearOnlyInTheirOwningPveAction()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        await using var host = await StartAsync(catalog);
        As(host.Client, Self);
        var baseState = MakeSnapshot(catalog, Self, "剑修").State;
        var encounterId = catalog.CombatEncounters.Keys.First();
        var stats = CombatantStats.Create(500, 60, 40, 2);
        ActionId actionId = new("combat.hunt-qi-beast");
        const string ordinary = "buff.test-carry", yin = "buff.shuangji-yin", yang = "buff.shuangji-yang";
        var spec = new ActionParticipationSpec("party-test", encounterId, baseState.World.NodeId,
            7, 0, 1_700_000_000,
            [new ActionParticipantSnapshot(Self.ToString("D"), "剑修", 1, 0, 0, 500, 0, stats, [])])
        { ActionId = actionId };
        var search = new CombatExpeditionState(encounterId, CombatExpeditionPhase.Search,
            1, 5, 7, 0, 500, 0, 0, 0, 0, CombatOutcome.Running, 2);
        var party = new QueuedActionState(Guid.NewGuid(), new(actionId, 1), DateTimeOffset.UnixEpoch,
            ActionQueueStatus.Running, 1, 1, 0, Expedition: search, Participation: new ActionParticipationBinding(spec));
        var solo = party with
        {
            Id = Guid.NewGuid(),
            Participation = null,
            Status = ActionQueueStatus.Pending,
            Expedition = search with { SoloConversionCarry = new([new(yin, 40)]) }
        };
        var state = baseState with
        {
            Actions = [party, solo],
            Combat = baseState.Combat with { Buffs = new([new(ordinary, 10), new(yang, 30)]) }
        };
        Assert.Equal(new[] { ordinary, yang }, QueueBuffIds(state, 0));
        Assert.Equal(new[] { ordinary, yin }, QueueBuffIds(state, 1));

        var duel = solo with
        {
            Status = ActionQueueStatus.Running,
            Expedition = solo.Expedition! with
            {
                Phase = CombatExpeditionPhase.Duel,
                Duel = new("duel-buff-test", Ally.ToString("D"), "对手", true, CombatOutcome.PlayerWon, 5,
                    [], [], [], stats, 500, 0)
            }
        };
        state = state with { Actions = [duel] };
        host.Runtime.Loaded[Self] = MakeSnapshot(catalog, Self, "剑修", state);
        using var response = await host.Client.GetAsync($"/api/v1/players/{Self}/combat-stats?side=self");
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        using var document = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        Assert.Equal(new[] { ordinary }, BuffIds(document.RootElement.GetProperty("buffs")));
        Assert.Equal(new[] { ordinary }, QueueBuffIds(state, 0));

        var twoMemberSpec = new ActionParticipationSpec("party-two", encounterId, baseState.World.NodeId,
            7, 0, 1_700_000_000,
            [
                new ActionParticipantSnapshot(Self.ToString("D"), "剑修", 1, 0, 0, 500, 0, stats, []),
                new ActionParticipantSnapshot(Ally.ToString("D"), "道友", 1, 0, 0, 500, 0, stats, [])
            ])
        { ActionId = actionId };
        var allyCarry = new PlayerCombatBuffState([new(ordinary, 15), new(yang, 25)]);
        var partyDuelPending = new QueuedActionState(Guid.NewGuid(), new(actionId, 1), DateTimeOffset.UnixEpoch,
            ActionQueueStatus.Running, 1, 1, 0,
            Expedition: search with
            {
                Phase = CombatExpeditionPhase.DuelPending,
                Allies = [new ExpeditionAllyState(1, new CombatantSnapshot(500, 0, 0, 0, 0), CombatBuffs: allyCarry)]
            },
            Participation: new ActionParticipationBinding(twoMemberSpec));
        var partyDuelState = baseState with
        {
            Actions = [partyDuelPending],
            Combat = baseState.Combat with { Buffs = allyCarry }
        };
        host.Runtime.Loaded[Self] = MakeSnapshot(catalog, Self, "剑修", partyDuelState);
        var partyQueueJson = JsonSerializer.SerializeToElement(
            ProtocolSnapshotMapper.ToActionQueueSection(partyDuelState.Actions, catalog,
                playerCarriedBuffs: partyDuelState.Combat.Buffs, state: partyDuelState),
            ProtocolJson.Options);
        var allySnapBuffs = partyQueueJson[0].GetProperty("expedition").GetProperty("allies")[1].GetProperty("buffs");
        Assert.Equal(new[] { ordinary }, BuffIds(allySnapBuffs));

        using var allyDuelResp = await host.Client.GetAsync($"/api/v1/players/{Self}/combat-stats?side=ally&index=1");
        Assert.Equal(HttpStatusCode.OK, allyDuelResp.StatusCode);
        using var allyDuelDoc = JsonDocument.Parse(await allyDuelResp.Content.ReadAsStringAsync());
        Assert.Equal(new[] { ordinary }, BuffIds(allyDuelDoc.RootElement.GetProperty("buffs")));

        string?[] QueueBuffIds(PlayerAggregateState player, int row)
        {
            var actions = ProtocolSnapshotMapper.ToActionQueueSection(player.Actions, catalog,
                playerCarriedBuffs: player.Combat.Buffs, state: player);
            return BuffIds(JsonSerializer.SerializeToElement(actions[row], ProtocolJson.Options)
                .GetProperty("expedition").GetProperty("playerBuffs"));
        }
        static string?[] BuffIds(JsonElement buffs)
            => buffs.EnumerateArray().Select(buff => buff.GetProperty("buffId").GetString()).ToArray();
    }

    private sealed class HeaderAuthHandler(
        IOptionsMonitor<AuthenticationSchemeOptions> options,
        ILoggerFactory logger,
        UrlEncoder encoder)
        : AuthenticationHandler<AuthenticationSchemeOptions>(options, logger, encoder)
    {
        protected override Task<AuthenticateResult> HandleAuthenticateAsync()
        {
            if (!Request.Headers.TryGetValue("x-test-player", out var values))
                return Task.FromResult(AuthenticateResult.NoResult());
            var claims = new[] { new Claim("player_id", values.ToString()) };
            var ticket = new AuthenticationTicket(new ClaimsPrincipal(new ClaimsIdentity(claims, Scheme.Name)), Scheme.Name);
            return Task.FromResult(AuthenticateResult.Success(ticket));
        }
    }

    private sealed class StubRuntime : IPlayerRuntime
    {
        public Dictionary<Guid, PlayerRuntimeSnapshot> Loaded { get; } = [];
        public int LoadedCount => Loaded.Count;
        public DateTimeOffset? NextAdvanceBoundaryUtc => null;
#pragma warning disable CS0067
        public event Func<PlayerRuntimeSnapshot, ValueTask>? SnapshotUpdated;
        public event Func<Guid, IReadOnlyList<LogEventDto>, ValueTask>? LogBatchEmitted;
#pragma warning restore CS0067
        public PlayerRuntimeSnapshot? TryGetLoaded(Guid playerId) => Loaded.GetValueOrDefault(playerId);
        public ValueTask<PlayerRuntimeSnapshot> LoadAsync(Guid playerId, CancellationToken ct = default)
            => ValueTask.FromResult(Loaded[playerId]);
        public ValueTask<PlayerRuntimeSnapshot> AttachConnectionAsync(Guid playerId, CancellationToken ct = default)
            => throw new NotSupportedException();
        public ValueTask<PlayerCommandResult> ExecuteAsync(Guid playerId, string command, JsonElement payload, long expectedStateVersion, Guid requestId, CancellationToken ct = default)
            => throw new NotSupportedException();
        public ValueTask FlushAsync(Guid playerId, bool force, CancellationToken ct = default)
            => throw new NotSupportedException();
        public ValueTask FlushAllAsync(bool force, CancellationToken ct = default)
            => throw new NotSupportedException();
        public ValueTask AdvanceAllAsync(DateTimeOffset target, CancellationToken ct = default)
            => throw new NotSupportedException();
        public ValueTask RemoveAsync(Guid playerId, bool flush, DateTimeOffset? offlineSince, CancellationToken ct = default)
            => throw new NotSupportedException();
        public ValueTask<PlayerRuntimeSnapshot> MutateOwnedAsync(Guid playerId, Action<PlayerAggregate> mutate, CancellationToken ct = default)
            => throw new NotSupportedException();
        public IReadOnlyList<LogEventDto> GetRecentLogEvents(Guid playerId) => [];
        public ValueTask<IReadOnlyList<PlayerRuntimeSnapshot>> GetLoadedSnapshotsAsync(CancellationToken ct = default)
            => new((IReadOnlyList<PlayerRuntimeSnapshot>)Loaded.Values.ToArray());
        public ValueTask DisposeAsync() => ValueTask.CompletedTask;
    }
}

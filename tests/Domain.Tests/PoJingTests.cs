using DaoHua.Ecs;
using Domain.Combat;
using Domain.Common;
using Domain.Economy;
using Domain.GameData;
using Domain.Player;
using Domain.Persistence;
using Xunit;

namespace Domain.Tests;

public sealed class PoJingTests
{
    private static readonly GameDataCatalog Data = GameDataCatalog.LoadEmbedded();
    private static readonly DateTimeOffset At = DateTimeOffset.UnixEpoch.AddDays(20000);

    private static PlayerAggregate Create(int level)
    {
        var p = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "道心", At, Data.Fingerprint);
        var roots = new LinggenValues(100, 100, 100, 100, 100);
        p.Progression.HeavenGate.Apply(roots, roots, true, 0);
        p.Progression.RealmLevel = level;
        p.RecordJindanTribulationClear(JindanRules.PathTianzhu, 5);
        p.SelectJindanPath(JindanRules.PathTianzhu);
        p.Progression.Experience = HeavenGateRules.ResolveExpCapWithLinggen(level, roots, true, Data.RealmProgression!);
        PlayerAttributeResolver.Apply(p, Data);
        p.Resources.Hitpoints = p.Resources.MaxHitpoints;
        p.Resources.Manapoints = p.Resources.MaxManapoints;
        return p;
    }

    private static PlayerAggregate Restore(PlayerAggregate p)
    {
        var state = p.ExportState();
        var stored = SectionCodec.EncodeAggregateFull(state, At).ToDictionary(w => w.SectionKind,
            w => new StoredSection(w.PlayerId, w.SectionKind, w.StateVersion, w.SchemaVersion, w.Codec, w.Payload.ToArray(), w.RawBytes, w.Checksum, w.UpdatedAt));
        var head = new PlayerStateHead(state.PlayerId.Value, state.StateVersion, SectionCodec.CurrentSchemaVersion,
            state.LastSimulatedAt, state.GameDataFingerprint, SectionCodec.ComputeHeadChecksum(stored.Values), At);
        return PlayerAggregate.Restore(SectionCodec.DecodeAggregate(new PlayerStateBundle(
            new PlayerIdentity(state.PlayerId.Value, state.AccountId.Value, state.DisplayName, At), head, stored, [])));
    }

    [Fact]
    public async Task XinMo_UsesIndependentMedicineAndRealEcsBoundaries()
    {
        var p = Create(66);
        var id = new AssetKey(new ItemId("item.huiyuan-powder"));
        var wallet = new AssetWallet(p.PlayerId);
        wallet.Credit(id, 2, "初始");
        p.Settings.AutoUseSlots.Add(new AutoUseSlotState("combat", 0, id.ItemId.Value, 1, true));
        p.Resources.Hitpoints *= 0.5;
        p.StartPoJing(Data, wallet, At);
        using var runtime = new EcsGameRuntime(Data, At);
        var playerId = runtime.CreatePlayer(p, wallet.Balances);
        await runtime.RunPlayerOnceAsync(playerId, At.AddMilliseconds(200));
        var snapshot = runtime.ExportSnapshot(playerId).State;
        var exp = Assert.Single(snapshot.Actions).Expedition!;
        Assert.Equal(1, exp.PoJing!.Medicine!.Balances[id.ItemId.Value]);
        Assert.Equal(1, exp.PoJing.SelfMedicine!.Balances[id.ItemId.Value]);
        Assert.Equal(exp.PlayerHitpoints, Assert.Single(exp.Enemies!).State.Hitpoints);
        var restored = Restore(PlayerAggregate.Restore(snapshot));
        Assert.Equal(1, restored.Actions[0].Expedition!.PoJing!.Medicine!.Balances[id.ItemId.Value]);
    }

    [Fact]
    public void SuiDan_ShieldTransferAndNursingWindows()
    {
        var stats = new CombatantStats(1000, 10, 0, 2) { MaxManapoints = 1000, MpRegen = 1 };
        var trial = new PoJingTrial(PoJingTrial.SuiDan, "碎丹") { OpeningStats = stats, DanMaxHp = 100 };
        var battle = CombatEncounterState.Create(PoJingTrial.EncounterId, 5, new CombatantTemplate(stats), [PoJingCombat.Template(trial, [])]);
        PoJingCombat.Attach(battle, trial, Data, false);
        var self = battle.Player;
        var dan = battle.Enemies[0];
        self.Shield = 40;
        CombatDamageSettlement.Apply(battle, self, dan, 30);
        Assert.Equal(100, dan.Hitpoints);
        CombatDamageSettlement.Apply(battle, self, dan, 20);
        Assert.Equal(90, dan.Hitpoints);
        Assert.Equal(990, self.Hitpoints);
        CombatDamageSettlement.Apply(battle, self, dan, 90);
        Assert.Equal(CombatOutcome.Running, PoJingCombat.Outcome(battle, trial));
        Assert.Equal(PoJingTrial.JieYing, battle.PoJing!.Stage);
        Assert.Equal(900, self.Hitpoints);
        var gate = battle.PoJing;
        for (int i = 0; i < 30; i++) PoJingCombat.Supply(battle, battle.PoJing!);
        Assert.Equal(10, battle.PoJing!.WindowSeconds);
        self.Manapoints = 3;
        PoJingCombat.Supply(battle, battle.PoJing);
        Assert.Equal(3, self.Manapoints);
        Assert.Equal(29, battle.PoJing!.Progress);
        self.Manapoints = 1000;
        PoJingCombat.Supply(battle, battle.PoJing);
        Assert.Equal(8, battle.PoJing!.WindowSeconds);
        battle.PoJing = gate;
        for (int i = 0; i < 45; i++) PoJingCombat.Supply(battle, battle.PoJing!);
        Assert.Equal(55, battle.PoJing!.Progress);
        Assert.Equal(890, self.Hitpoints);
        for (int i = 0; i < 45; i++) PoJingCombat.Supply(battle, battle.PoJing!);
        Assert.Equal(CombatOutcome.PlayerWon, PoJingCombat.Outcome(battle, battle.PoJing!));
    }

    [Fact]
    public async Task JieYing_ResumedFinalTick_PromotesWithoutChargingAgain()
    {
        var p = Create(54);
        var wallet = new AssetWallet(p.PlayerId);
        p.StartPoJing(Data, wallet, At);
        SimulationEngine.AdvanceTo(p, At.AddMilliseconds(250), Data, wallet);
        var a = p.Actions[0];
        var exp = a.Expedition!;
        a.Expedition = exp with { PoJing = exp.PoJing! with { Stage = PoJingTrial.JieYing, StageStart = 0.25,
            Progress = 99, Threshold = 80, EnemyName = "婴体" } };
        var resumed = Restore(p);
        using var runtime = new EcsGameRuntime(Data, resumed.LastSimulatedAt);
        var playerId = runtime.CreatePlayer(resumed);
        await runtime.RunPlayerOnceAsync(playerId, At.AddSeconds(1.24));
        Assert.Equal(54, runtime.ExportSnapshot(playerId).State.Progression.RealmLevel);
        await runtime.RunPlayerOnceAsync(playerId, At.AddSeconds(1.26));
        var done = runtime.ExportSnapshot(playerId).State;
        Assert.Empty(done.Actions);
        Assert.Equal(55, done.Progression.RealmLevel);
        Assert.Equal(0, done.Progression.Experience);
    }

    [Fact]
    public void Gate_RejectsLesserGrade_IgnoresPending_CancelNeverRefunds_StopsAt78()
    {
        var p = Create(54);
        var wallet = new AssetWallet(p.PlayerId);
        var cap = p.Progression.Experience;
        p.RecordJindanTribulationClear(JindanRules.PathWuji, 6);
        p.SelectJindanPath(JindanRules.PathTianzhu);
        Assert.Throws<DomainException>(() => p.StartPoJing(Data, wallet, At));
        Assert.Equal(cap, p.Progression.Experience);
        p.SelectJindanPath(JindanRules.PathWuji);
        p.RecordJindanPendingWave(JindanRules.PathQisha, 9);
        p.StartPoJing(Data, wallet, At);
        p.RemoveAction(p.Actions[0].Id);
        Assert.Equal(cap / 2, p.Progression.Experience);
        Assert.Throws<DomainException>(() => p.StartPoJing(Data, wallet, At));
        p.Progression.RealmLevel = 77;
        p.Progression.Experience = HeavenGateRules.ResolveExpCapWithLinggen(77, p.Progression.HeavenGate.EffectiveValues, true, Data.RealmProgression!);
        p.Breakthrough(Data.RealmProgression);
        Assert.Equal(78, p.Progression.RealmLevel);
        Assert.Throws<DomainException>(() => p.Breakthrough(Data.RealmProgression));
    }

    [Theory]
    [InlineData(54)]
    [InlineData(66)]
    public void Gate_FullCapOnly_PaysOnce_RestoresAndCloses(int level)
    {
        var p = Create(level);
        var wallet = new AssetWallet(p.PlayerId);
        var cap = p.Progression.Experience;
        p.Progression.Experience--;
        Assert.Throws<DomainException>(() => p.StartPoJing(Data, wallet, At));
        Assert.Equal(cap - 1, p.Progression.Experience);
        p.Progression.Experience = cap;
        p.StartPoJing(Data, wallet, At);
        Assert.Equal(cap / 2, p.Progression.Experience);
        Assert.Throws<DomainException>(() => p.StartPoJing(Data, wallet, At));
        p = Restore(p);
        SimulationEngine.AdvanceTo(p, At.AddMilliseconds(100), Data, wallet);
        var exp = Assert.Single(p.Actions).Expedition!;
        Assert.Equal(CombatExpeditionPhase.Combat, exp.Phase);
        if (level == 54) Assert.Equal(p.Resources.MaxHitpoints + p.Resources.MaxManapoints * 2, exp.PoJing!.DanMaxHp);
        else Assert.Equal(exp.PlayerHitpoints, Assert.Single(exp.Enemies!).State.Hitpoints);
        var restored = Restore(p);
        SimulationEngine.AdvanceTo(restored, At.AddSeconds(600), Data, wallet);
        SimulationEngine.AdvanceTo(p, At.AddSeconds(600), Data, wallet);
        Assert.Empty(restored.Actions);
        Assert.Equal(p.Progression.RealmLevel, restored.Progression.RealmLevel);
        Assert.Equal(p.Progression.Experience, restored.Progression.Experience);
        Assert.Equal(restored.Progression.RealmLevel == level ? cap / 2 : 0, restored.Progression.Experience);
        Assert.Equal(5, restored.Progression.Jindan.ActiveGrade);
    }
}

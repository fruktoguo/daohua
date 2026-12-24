using Domain.Combat;
using Domain.GameData;
using Domain.Economy;

namespace Domain.Player;

public sealed partial class PlayerAggregate
{
    /// <summary>满修开关；只有队首插入成功才收费。已完成的搜寻锚点让首次推进直接入战。</summary>
    public void StartPoJing(GameDataCatalog data, AssetWallet wallet, DateTimeOffset now)
    {
        var level = Progression.RealmLevel;
        if (level is not (54 or 66) || Resources.Hitpoints <= 0 || Duel.ActiveDuelId is not null
            || Actions.Any(a => a.Participation is not null || a.Intent.ActionId.Value is PoJingTrial.ActionId or JindanTribulationRules.TribulationActionId))
            throw new DomainException(DomainErrorCode.Conflict, "当前无法挑战破境关卡。");
        var cap = HeavenGateRules.ResolveExpCapWithLinggen(level, Progression.HeavenGate.EffectiveValues,
            Progression.HeavenGate.Entered, data.RealmProgression!);
        if (cap <= 0 || Progression.Experience < cap - 1e-9)
            throw new DomainException(DomainErrorCode.Conflict, "修为未满，无法挑战破境关卡。");
        var dan = Progression.Jindan;
        if (dan.ActiveGrade <= 0 || level == 54 && dan.ActiveGrade != dan.MaxGrade)
            throw new DomainException(DomainErrorCode.Conflict, "请先切换至已凝成的最高品级金丹。");
        var trial = new PoJingTrial(PoJingTrial.SuiDan, JindanRules.FormatTitle(dan.ActivePathId, dan.ActiveGrade));
        if (level == 66)
        {
            var mirror = BuildDuelMirror(data, wallet, now.ToUnixTimeMilliseconds() / 1000d);
            trial = new PoJingTrial(PoJingTrial.XinMo, "心魔")
            {
                Medicine = mirror.ConsumableSlots is { } slots
                    ? new PoJingMedicine(slots.ToArray(), new(mirror.ItemBalances!), mirror.ConsumableTriggers) : null
            };
        }
        trial = trial with { SelfMedicine = trial.Medicine };
        var action = EnqueuePriority(new ActionIntent(new ActionId(PoJingTrial.ActionId), RepeatCount: 1,
            TargetItemId: dan.ActivePathId), now, data.Actions);
        action.ProgressSeconds = 1;
        action.Expedition = new CombatExpeditionState(PoJingTrial.EncounterId, CombatExpeditionPhase.InitialSearch,
            1, 1, BitConverter.ToInt64(action.Id.ToByteArray()), 0, Resources.Hitpoints, Resources.Manapoints,
            0, 0, 0, CombatOutcome.Running) { PoJing = trial, IsPinned = true };
        if (Settings.QueuePaused)
        {
            Settings.QueuePaused = false;
            Touch(PlayerSectionKind.Settings);
        }
        Progression.Experience -= cap * 0.5;
        Touch(PlayerSectionKind.Progression);
    }
}

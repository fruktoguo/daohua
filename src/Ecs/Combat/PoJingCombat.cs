using Domain.Combat;
using Domain.GameData;

namespace DaoHua.Ecs;

/// <summary>破境专用的入场、自然边界和终局规则，由现有战斗相位系统消费。</summary>
internal static class PoJingCombat
{
    internal static CombatantTemplate Template(PoJingTrial trial, IReadOnlyList<SkillSlot> skills)
        => new(trial.EnemyStats(), trial.Stage == PoJingTrial.XinMo ? skills : [], PoJingTrial.EnemyId,
            Kind: trial.Stage == PoJingTrial.XinMo ? CombatantKind.Player : CombatantKind.Monster, Name: trial.EnemyName);

    internal static void Attach(CombatEncounterState battle, PoJingTrial trial, GameDataCatalog data, bool restoring)
    {
        battle.PoJing = trial;
        var enemy = battle.Enemies[0];
        if (trial.Stage != PoJingTrial.XinMo)
        {
            if (!restoring) enemy.Manapoints = 0;
            return;
        }
        battle.IsSymmetric = true;
        if (!restoring)
            CombatEncounterState.ApplySnapshot(enemy, CombatEncounterState.Snapshot(battle.Player),
                enemy.Stats.MaxHitpoints, enemy.Stats.MaxManapoints);
        enemy.ResolvedFabaoCapacity = Domain.Player.FabaoRules.MaxMana(enemy.FabaoItemId, enemy.FabaoEnhancementLevel, data);
        enemy.ExternalBuffStacks = battle.Player.ExternalBuffStacks;
    }

    internal static CombatantState Defender(CombatEncounterState? battle, CombatantState target)
        => battle?.PoJing?.Stage == PoJingTrial.SuiDan && target == battle.Enemies[0] ? battle.Player : target;

    internal static double NextBoundary(PoJingTrial trial) => trial.Stage == PoJingTrial.JieYing
        ? trial.StageStart + trial.SupplyTicks + 1 : trial.StageStart + PoJingTrial.LimitSeconds;

    /// <summary>供婴与单位回复可能重合。先到达的边界推进计数，后一处复查不能重复供给。</summary>
    internal static void SupplyIfDue(CombatEncounterState battle, double at)
    {
        if (battle.PoJing is { Stage: PoJingTrial.JieYing } trial && at >= NextBoundary(trial))
            Supply(battle, trial);
    }

    /// <summary>独立于五秒回复网格，每次跨过碎丹后第 N 秒的边界只扣一次。</summary>
    internal static void Supply(CombatEncounterState battle, PoJingTrial trial)
    {
        var player = battle.Player;
        var amount = trial is { Threshold: 30, WindowSeconds: > 0 } ? 2d : 1d;
        var cost = trial.DanMaxHp * 2 * amount / 100;
        var progress = trial.Progress;
        if (player.Manapoints >= cost)
        {
            player.Manapoints -= cost;
            progress += amount;
            if (trial is { Threshold: 50, WindowSeconds: > 0 })
            {
                player.Hitpoints = Math.Max(0, player.Hitpoints - cost);
                player.SyncDerivedStacks();
            }
        }
        else progress = Math.Max(0, progress - 1);
        var threshold = trial.Threshold;
        var remaining = Math.Max(0, trial.WindowSeconds - 1);
        if (threshold < 30 && progress >= 30) (threshold, remaining) = (30, 10);
        else if (threshold < 50 && progress >= 50) (threshold, remaining) = (50, 5);
        else if (threshold < 80 && progress >= 80) (threshold, remaining) = (80, 5);
        battle.Enemies[0].Manapoints = trial.DanMaxHp * 2 * progress / 100;
        battle.PoJing = trial with { Progress = progress, Threshold = threshold, WindowSeconds = remaining,
            SupplyTicks = trial.SupplyTicks + 1 };
    }

    internal static CombatOutcome Outcome(CombatEncounterState battle, PoJingTrial trial)
    {
        if (!battle.Player.IsAlive) return CombatOutcome.EnemyWon;
        var enemy = battle.Enemies[0];
        if (trial.Stage == PoJingTrial.SuiDan && !enemy.IsAlive)
        {
            // 复用遭遇而非重新入波；不清玩家状态、不重排时间线、不重新充药。
            battle.PoJing = trial with { Stage = PoJingTrial.JieYing, StageStart = battle.ElapsedSeconds, EnemyName = "婴体" };
            enemy.Hitpoints = trial.DanMaxHp;
            enemy.Manapoints = 0;
            enemy.RemoveBuffsWhere(static _ => true);
            // 金丹储量原样保留；回复相位仅停用供灵，不将停用解释为额外扣费。
            return CombatOutcome.Running;
        }
        if (trial.Progress >= 100 || trial.Stage == PoJingTrial.XinMo && !enemy.IsAlive) return CombatOutcome.PlayerWon;
        return battle.ElapsedSeconds >= trial.StageStart + PoJingTrial.LimitSeconds ? CombatOutcome.EnemyWon : CombatOutcome.Running;
    }
}

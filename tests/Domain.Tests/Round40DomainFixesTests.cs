using Domain.Combat;
using Domain.Common;
using Domain.GameData;
using Domain.Player;
using Xunit;

namespace Domain.Tests;

/// <summary>
/// 第 40 轮增补领域层回归单测（<c>GA-FIX-20261212-61</c>）：
/// 验证组队会话收件箱 <see cref="PlayerAggregate.ApplyActionParticipationSettlement"/> 在团灭复活清零冷却或通用槽自然过期时，
/// 对称移除 <c>Combat.TalismanCooldowns</c> 中对应的旧冷却键（且同物品仍存在其他活跃冷却槽时不误删）。
/// </summary>
public sealed class Round40DomainFixesTests
{
    private static readonly DateTimeOffset Baseline = new(2026, 12, 12, 0, 0, 0, TimeSpan.Zero);

    /// <summary>
    /// <c>GA-FIX-20261212-61</c>：
    /// 1) 团灭复活后 <c>ResetConsumableCooldowns</c> 将 <c>ability</c> 与 <c>general</c> 符箓槽时钟清零（<c>0 &lt;= now</c>）投递至成员收件箱时，
    /// 即使成员 <c>Combat.TalismanCooldowns</c> 原本存有尚未到期的长冷却，也必须当场移除，防止退队或切预设时旧冷却幽灵复活；
    /// 2) <c>general</c> 槽符箓冷却在队战推进中自然到期（<c>0 &lt; cdUntil &lt;= now</c>）时同步移除 <c>Combat.TalismanCooldowns</c>；
    /// 3) 若同一 <c>ConsumableSlots</c> 列表中仍有同一符箓的活跃冷却槽（<c>cdUntil &gt; now</c>），保留活跃最大冷却不误删。
    /// </summary>
    [Fact]
    public void ApplyActionParticipationSettlement_SymmetricallyClearsTalismanCooldowns_OnWipeResetAndGeneralExpiry()
    {
        var catalog = GameDataCatalog.LoadEmbedded();
        var combatDef = catalog.Actions.All.First(a => a.Kind == ActionKind.Combat && a.ExecutionKind == ActionExecutionKind.CombatEncounter);
        var nodeId = combatDef.AllowedNodeIds?.FirstOrDefault()
            ?? catalog.WorldGraph.Nodes.First(n => n.EncounterIds.Count > 0).Id;
        var talismans = catalog.Items.Values
            .Where(it => string.Equals(it.DisplaySubCategory, TechniqueCatalog.Talisman, StringComparison.Ordinal)
                && it.Consumable is { IsContinuous: false, Durable: false } c
                && c.UsableInBars.Contains(AutoUseBar.Combat))
            .Take(2)
            .ToArray();
        var talismanA = talismans[0].Id.Value;
        var talismanB = talismans[1].Id.Value;
        var encId = catalog.WorldGraph.Nodes.First(n => n.Id == nodeId).EncounterIds[0];

        var member = PlayerAggregate.Create(PlayerId.New(), AccountId.New(), "团灭清冷修士", Baseline, catalog.Fingerprint);
        member.World.NodeId = nodeId;
        member.SkipTutorial();
        PlayerAttributeResolver.Apply(member, catalog);
        member.Resources.Hitpoints = member.Resources.MaxHitpoints;
        member.Resources.Manapoints = member.Resources.MaxManapoints;
        member.ConfigureAutoUse(AutoUseBar.Combat, 0, talismanA, 1, true, AutoUseSlotState.SlotGroupGeneral, gameData: catalog);

        var snap = member.CaptureActionParticipantSnapshot(catalog);
        var spec = new ActionParticipationSpec("sess-r40-wipe-cd", encId, nodeId, 88L, 0d, Baseline.ToUnixTimeMilliseconds() / 1000d, [snap])
        {
            ActionId = combatDef.Id
        };
        Assert.NotNull(member.StartActionParticipation(spec, Baseline, catalog.Actions));

        // 预设成员身上残留两条远期未过期的符箓冷却（分别对应 general 槽与 ability 槽）
        var t1 = Baseline.AddSeconds(10);
        var t1Unix = t1.ToUnixTimeMilliseconds() / 1000d;
        member.Combat.TalismanCooldowns[talismanA] = t1Unix + 45d;
        member.Combat.TalismanCooldowns[talismanB] = t1Unix + 50d;
        member.Settings.AutoUseSlots[0] = member.Settings.AutoUseSlots[0] with { CooldownUntilUnixSeconds = t1Unix + 45d };

        // 序号 1：模拟团灭复活后 ResetConsumableCooldowns 将两槽位 CooldownUntilUnixSeconds 全部置 0 回写
        var wipeResetSettlement = new ActionParticipationMemberSettlement(
            "sess-r40-wipe-cd",
            1L,
            member.PlayerId,
            Baseline,
            t1,
            member.Resources.Hitpoints,
            member.Resources.Manapoints,
            0d,
            PlayerCombatSkillState.Empty,
            PlayerCombatBuffState.Empty,
            new CombatExpeditionState(encId, CombatExpeditionPhase.Search, 1d, 10d, 88L, 0d,
                member.Resources.Hitpoints, member.Resources.Manapoints, 0d, 0d, 0d, CombatOutcome.Running),
            0d,
            0d,
            [],
            [],
            [],
            [],
            ConsumableSlots:
            [
                new SessionConsumableSlot(0, talismanA, AutoUseSlotState.SlotGroupGeneral, 0, 0d, 0d),
                new SessionConsumableSlot(0, talismanB, AutoUseSlotState.SlotGroupAbility, 1, 0d, 0d)
            ]);
        member.ApplyActionParticipationSettlement(wipeResetSettlement, catalog);
        Assert.False(member.Combat.TalismanCooldowns.ContainsKey(talismanA));
        Assert.False(member.Combat.TalismanCooldowns.ContainsKey(talismanB));
        Assert.Equal(0d, member.Settings.AutoUseSlots[0].CooldownUntilUnixSeconds, 9);

        // 序号 2：模拟 general 槽符箓冷却在 t2 前自然过期（0 < cdUntil <= t2Unix），且同列表存在另一枚同物品活跃槽位守卫检验
        var t2 = Baseline.AddSeconds(80);
        var t2Unix = t2.ToUnixTimeMilliseconds() / 1000d;
        member.Combat.TalismanCooldowns[talismanA] = t1Unix + 60d; // 10 + 60 = 70 <= 80，已到期
        member.Combat.TalismanCooldowns[talismanB] = t2Unix + 10d;
        var expiryAndActiveGuardSettlement = new ActionParticipationMemberSettlement(
            "sess-r40-wipe-cd",
            2L,
            member.PlayerId,
            t1,
            t2,
            member.Resources.Hitpoints,
            member.Resources.Manapoints,
            0d,
            PlayerCombatSkillState.Empty,
            PlayerCombatBuffState.Empty,
            new CombatExpeditionState(encId, CombatExpeditionPhase.Search, 1d, 10d, 88L, 10d,
                member.Resources.Hitpoints, member.Resources.Manapoints, 0d, 0d, 0d, CombatOutcome.Running),
            0d,
            0d,
            [],
            [],
            [],
            [],
            ConsumableSlots:
            [
                new SessionConsumableSlot(0, talismanA, AutoUseSlotState.SlotGroupGeneral, 0, t1Unix + 60d, 0d),
                new SessionConsumableSlot(0, talismanB, AutoUseSlotState.SlotGroupGeneral, 1, 0d, 0d),
                new SessionConsumableSlot(0, talismanB, AutoUseSlotState.SlotGroupAbility, 1, t2Unix + 25d, 0d)
            ]);
        member.ApplyActionParticipationSettlement(expiryAndActiveGuardSettlement, catalog);
        Assert.False(member.Combat.TalismanCooldowns.ContainsKey(talismanA));
        Assert.Equal(t2Unix + 25d, member.Combat.TalismanCooldowns[talismanB], 9);
    }
}

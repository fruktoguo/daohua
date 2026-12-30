using System.Text.Json;
using Domain.Common;

namespace Domain.Combat;

/// <summary>双极转换以整数层记录施放时的转化率，实际攻基随面板实时派生。</summary>
public static class AttackConversionRules
{
    internal const string YinId = "buff.shuangji-yin";
    internal const string YangId = "buff.shuangji-yang";
    internal const double DurationSeconds = 60;

    /// <summary>从配表读取阴阳方向；其余数值与状态由本规则唯一决定。</summary>
    internal static AttackConversionSpec? Read(JsonElement ability) => JsonRead.Text(ability, "attackConversion") switch
    {
        "yin" => new(YinId, "双极·阴", 150),
        "yang" => new(YangId, "双极·阳", 50),
        _ => null
    };

    /// <summary>即使当前派生量为零，方向状态也禁止两个方向再次起手。</summary>
    internal static bool IsActive(CombatantState unit) => unit.BuffStacks(YinId) > 0 || unit.BuffStacks(YangId) > 0;

    /// <summary>辨认换波可携带、结束行动时清除的双极转换状态。</summary>
    internal static bool IsConversionBuff(string id) => id is YinId or YangId;

    /// <summary>辨认仅限同场单战斗行动跨波保留、换行动/改锚/入队/入斗法时隔离的单行动专属携带状态（双极转换、生机绽放与金丹装备状态）。</summary>
    internal static bool IsSingleActionCarryBuff(string id)
        => IsConversionBuff(id) || id == CombatTraitRules.ShengjiZhanfangBuffId || CombatEquipmentRules.IsJindanEquipmentBuff(id);

    /// <summary>单行动专属跨波状态（双极、生机绽放与金丹装备状态）只沿原行动携带，不允许随角色级 Buff 进入另一条行动、组队快照或斗法视图。</summary>
    public static PlayerCombatBuffState WithoutConversion(PlayerCombatBuffState carry)
        => carry.Buffs.Any(b => IsSingleActionCarryBuff(b.BuffId))
            ? new(carry.Buffs.Where(b => !IsSingleActionCarryBuff(b.BuffId)).ToArray())
            : carry;

    /// <summary>从当前波次的携带镜像抽出单行动专属状态（双极、生机绽放与金丹装备状态），剩余秒数已按战斗时钟定格。</summary>
    internal static PlayerCombatBuffState? ConversionCarry(PlayerCombatBuffState carry)
    {
        if (!carry.Buffs.Any(b => IsSingleActionCarryBuff(b.BuffId))) return null;
        return new(carry.Buffs.Where(b => IsSingleActionCarryBuff(b.BuffId)).ToArray());
    }

    /// <summary>从波中单位实时快照提取未到期的单行动专属状态（双极、生机绽放与金丹装备状态）并按已耗时折算剩余秒数，供单人波中应战切入斗法前转存。</summary>
    public static PlayerCombatBuffState? ExtractFromCombatSnapshot(
        IReadOnlyList<CombatBuffState>? buffs,
        double battleElapsedSeconds)
    {
        if (buffs is null || buffs.Count == 0) return null;
        List<CombatBuffCarry>? carries = null;
        for (var i = 0; i < buffs.Count; i++)
        {
            var buff = buffs[i];
            if (!IsSingleActionCarryBuff(buff.BuffId) || buff.ResetOnWave) continue;
            var remaining = buff.ExpiresAtSeconds - battleElapsedSeconds;
            if (!(remaining > 1e-9)) continue;
            carries ??= [];
            carries.Add(new CombatBuffCarry(buff.BuffId, remaining, buff.Stacks, buff.Name,
                buff.MissingHitpointsPerStack, buff.Effects, buff.StatRatios));
        }
        return carries is { Count: > 0 } ? new PlayerCombatBuffState(carries) : null;
    }

    /// <summary>滤除单位实时快照列表中的单行动专属状态（双极、生机绽放与金丹装备状态）；若无匹配项则原引用返回。</summary>
    public static IReadOnlyList<CombatBuffState>? WithoutConversion(IReadOnlyList<CombatBuffState>? buffs)
    {
        if (buffs is null || buffs.Count == 0) return buffs;
        var hasAny = false;
        for (var i = 0; i < buffs.Count; i++)
        {
            if (IsSingleActionCarryBuff(buffs[i].BuffId))
            {
                hasAny = true;
                break;
            }
        }
        return hasAny ? buffs.Where(static b => !IsSingleActionCarryBuff(b.BuffId)).ToArray() : buffs;
    }
}

internal readonly record struct AttackConversionSpec(string BuffId, string Name, double BaseStacks);

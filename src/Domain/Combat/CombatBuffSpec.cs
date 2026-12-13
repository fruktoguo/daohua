using System.Text.Json;
using Domain.Common;

namespace Domain.Combat;

/// <summary>战斗实际授予的 Buff 规格：结算与条件词表共享数组优先级及合成标识。</summary>
internal static class CombatBuffSpec
{
    internal static List<JsonElement> ReadAbilityGroup(JsonElement ability, string singleKey = "buff", string arrayKey = "buffs")
    {
        if (ability.TryGetProperty(arrayKey, out var array) && array.ValueKind == JsonValueKind.Array)
        {
            var specs = new List<JsonElement>(array.GetArrayLength());
            foreach (var entry in array.EnumerateArray())
                if (entry.ValueKind == JsonValueKind.Object) specs.Add(entry);
            return specs;
        }
        return ability.TryGetProperty(singleKey, out var single) && single.ValueKind == JsonValueKind.Object
            ? [single]
            : [];
    }

    internal static string ResolveGrantedId(JsonElement buff, string sourceId)
        => JsonRead.Text(buff, "buffId") ?? $"ability-buff:{sourceId}";

    internal static bool UsesSupportBranch(string? targetType, bool hasOffensivePayload)
        => targetType == "self" || !hasOffensivePayload && targetType is not ("targetEnemy" or "allEnemies");

    /// <summary>直接治疗与周期回复分开识别；仅前者计入生机绽放直接治疗叠层并改用进攻默认条件。</summary>
    internal static bool IsDirectHeal(JsonElement ability) => JsonRead.Text(ability, "effectType") == "heal"
        || JsonRead.Number(ability, "healingRatio") > 0 || JsonRead.Number(ability, "flatHealing") > 0;

    /// <summary>
    /// 读取引导技能规格（总纲 §7.8.4）：<c>channel.ticks</c> 为总跳数、<c>channel.buffId</c>/<c>name</c> 为承载剩余跳数的引导状态。
    /// 未配置或结构不完整时返回 null；结构合法性由装载期 <see cref="SkillTriggerEvaluator.ValidateAbility"/> 把门。
    /// </summary>
    internal static AbilityChannelSpec? ReadChannel(JsonElement ability)
    {
        if (!ability.TryGetProperty("channel", out var channel) || channel.ValueKind != JsonValueKind.Object) return null;
        var buffId = JsonRead.Text(channel, "buffId");
        if (string.IsNullOrWhiteSpace(buffId)
            || !channel.TryGetProperty("ticks", out var ticksProperty)
            || !ticksProperty.TryGetInt32(out var ticks) || ticks < 2)
            return null;
        return new AbilityChannelSpec(ticks, buffId, JsonRead.Text(channel, "name") ?? buffId);
    }
}

/// <summary>引导技能规格：总跳数与承载剩余跳数的引导状态标识/显示名。</summary>
internal readonly record struct AbilityChannelSpec(int Ticks, string BuffId, string Name);

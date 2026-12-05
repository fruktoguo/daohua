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
}

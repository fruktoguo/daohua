using System.Security.Cryptography;
using System.Text.Json;
using Domain.Combat;
using Protocol;

namespace Server.Clean;

/// <summary>由领域注册派生公开特质目录，觉醒请求用同一目录版本核对预览。</summary>
public static class TraitAwakeningCatalog
{
    /// <summary>特质觉醒命令与经济事务类型标识。</summary>
    public const string Command = "trait.awaken";
    /// <summary>自选觉醒命令。</summary>
    public const string ChoiceCommand = "trait.awaken.choose";
    /// <summary>客户端提交的特质目录版本与服务端不一致时的错误码。</summary>
    public const string CatalogChanged = "AWAKENING_CATALOG_CHANGED";
    /// <summary>觉醒扣费提交结局未知时的错误码（需按原请求幂等查证）。</summary>
    public const string SettlementUnknown = "AWAKENING_SETTLEMENT_UNKNOWN";
    /// <summary>觉醒提交结局未知时的默认提示文案。</summary>
    public const string SettlementUnknownMessage = "觉醒结果待确认，请查询原请求。";

    /// <summary>基于当前领域特质注册表预构建的只读公开特质目录单例。</summary>
    public static TraitCatalogDto Value { get; } = Create();

    /// <summary>消费和只读查询共用同一个玩家级短期幂等键，不写不可变账本。</summary>
    public static EconomyTransactionRequest CreateTransaction(Guid playerId, Guid requestId) =>
        new(requestId, $"trait-awaken:{playerId:D}:{requestId:D}", Command, playerId, [], PersistLedger: false);

    /// <summary>自选觉醒使用独立幂等键，避免与随机觉醒请求互相碰撞。</summary>
    public static EconomyTransactionRequest CreateChoiceTransaction(Guid playerId, Guid requestId) =>
        new(requestId, $"trait-awaken-choice:{playerId:D}:{requestId:D}", ChoiceCommand, playerId, [], PersistLedger: false);

    private static TraitCatalogDto Create()
    {
        var secondaryTags = CombatTraitRules.SecondaryTagNames.OrderBy(pair => pair.Key, StringComparer.Ordinal)
            .Select(pair => new TraitSecondaryTagDto(pair.Key, pair.Value)).ToArray();
        var traits = CombatTraitRules.AllTraits.Values.OrderBy(trait => trait.Id, StringComparer.Ordinal)
            .Select(trait => new TraitCatalogEntryDto(trait.Id, trait.Name, trait.Quality, trait.Cost, trait.Description,
                trait.MainTagIds, trait.SecondaryTagIds)).ToArray();
        var catalog = new TraitCatalogDto(string.Empty, CombatTraitRules.MaxAwakeningBatchQuantity,
            CombatTraitRules.MainTagIds, secondaryTags, traits);
        var bytes = JsonSerializer.SerializeToUtf8Bytes(catalog, ServerJson.Options);
        return catalog with { Revision = Convert.ToHexStringLower(SHA256.HashData(bytes)) };
    }

    /// <summary>严格读取共用命令载荷：拒绝字段重名，区分标签数组省略与显式 null。</summary>
    public static TraitAwakenRequestDto? ReadRequest(JsonElement payload)
    {
        if (payload.ValueKind != JsonValueKind.Object) return null;
        var keys = new HashSet<string>(StringComparer.Ordinal);
        var quantity = 0;
        string? revision = null;
        var tags = new List<string>(CombatTraitRules.MainTagIds.Count);
        foreach (var property in payload.EnumerateObject())
        {
            if (!keys.Add(property.Name)) return null;
            switch (property.Name)
            {
                case "requestId":
                    // 信封的一致性由玩家命令入口校验。
                    break;
                case "quantity" when property.Value.ValueKind == JsonValueKind.Number
                    && property.Value.TryGetInt32(out quantity):
                    break;
                case "catalogRevision" when property.Value.ValueKind == JsonValueKind.String:
                    revision = property.Value.GetString();
                    break;
                case "mainTagIds" when property.Value.ValueKind == JsonValueKind.Array:
                    if (property.Value.GetArrayLength() > CombatTraitRules.MainTagIds.Count) return null;
                    foreach (var tag in property.Value.EnumerateArray())
                    {
                        if (tag.ValueKind != JsonValueKind.String) return null;
                        tags.Add(tag.GetString()!);
                    }
                    break;
                default:
                    return null;
            }
        }

        return quantity is >= 1 and <= CombatTraitRules.MaxAwakeningBatchQuantity && !string.IsNullOrEmpty(revision)
            ? new TraitAwakenRequestDto(quantity, revision, tags) : null;
    }

    /// <summary>严格读取自选觉醒载荷。</summary>
    public static TraitAwakenChoiceRequestDto? ReadChoiceRequest(JsonElement payload)
    {
        if (payload.ValueKind != JsonValueKind.Object) return null;
        var keys = new HashSet<string>(StringComparer.Ordinal);
        var quantity = 0;
        string? revision = null;
        string? traitId = null;
        foreach (var property in payload.EnumerateObject())
        {
            if (!keys.Add(property.Name)) return null;
            switch (property.Name)
            {
                case "requestId":
                    break;
                case "quantity" when property.Value.ValueKind == JsonValueKind.Number
                    && property.Value.TryGetInt32(out quantity):
                    break;
                case "catalogRevision" when property.Value.ValueKind == JsonValueKind.String:
                    revision = property.Value.GetString();
                    break;
                case "traitId" when property.Value.ValueKind == JsonValueKind.String:
                    traitId = property.Value.GetString();
                    break;
                default:
                    return null;
            }
        }

        return quantity is >= 1 and <= CombatTraitRules.MaxAwakeningBatchQuantity
            && !string.IsNullOrWhiteSpace(revision) && !string.IsNullOrWhiteSpace(traitId)
            ? new TraitAwakenChoiceRequestDto(quantity, revision!, traitId!.Trim()) : null;
    }
}

using Domain.Common;
using Domain.Economy;
using Domain.GameData;
using Domain.Player;
using Protocol;

namespace Server.Clean;

/// <summary>处理角色自己的命名配装：保存与编辑预设不修改实际穿戴，显式应用预设时原子覆盖当前装配。</summary>
public static class LoadoutPresetCommand
{
    /// <summary>创建、改名或更新玩家命名配装预设：按 <c>createId</c> 保证创建幂等，仅编辑配置时重新按实时背包校验合法性。</summary>
    public static void Save(JsonElement payload, PlayerAggregate player, AssetWallet wallet, GameDataCatalog data)
    {
        var request = payload.Deserialize<SaveRequest>(ProtocolJson.Options)
            ?? throw new DomainException(DomainErrorCode.InvalidArgument, "配装载荷无效。");
        var name = request.Name?.Trim();
        if (string.IsNullOrWhiteSpace(name) || name.Length > PlayerLoadoutPresets.MaxNameLength || name.Any(char.IsControl))
            throw new DomainException(DomainErrorCode.InvalidArgument, $"配装名称须为 1～{PlayerLoadoutPresets.MaxNameLength} 个字符。");
        if (request.CreateId == Guid.Empty || (request.CreateId is not null && request.Id is not null))
            throw new DomainException(DomainErrorCode.InvalidArgument, "创建配装标识无效。");
        var presets = player.Loadout.Presets;
        var index = -1;
        if (request.Id is { } id)
        {
            for (var i = 0; i < presets.Count; i++)
                if (presets[i].Id == id) { index = i; break; }
            if (index < 0) throw new DomainException(DomainErrorCode.NotFound, "该配装不存在。");
        }
        else
        {
            // 同一创建草稿的重试不得重复新增，也不得覆盖已经创建并改动的预设。
            if (request.CreateId is { } creationId && presets.FirstOrDefault(preset => preset.Id == creationId) is { } existing)
            {
                if (existing.Name == name) return;
                throw new DomainException(DomainErrorCode.Conflict, "该配装已创建，请返回列表编辑。");
            }
            if (presets.Count >= PlayerLoadoutPresets.MaxPresets)
                throw new DomainException(DomainErrorCode.Conflict, $"最多保存 {PlayerLoadoutPresets.MaxPresets} 套配装。");
        }
        // 改名不重新校验装配，允许已失去部分装备的预设仍能改名；创建时可按开关决定导入当前装配或建空白配装。
        PlayerLoadoutPresetConfig config;
        if (request.Config is null && index >= 0)
            config = presets[index].Config;
        else if (request.Config is null && request.ImportCurrent == false)
            config = PlayerLoadoutPresets.Empty;
        else
            config = PlayerLoadoutPresets.ValidateForSave(player,
                request.Config ?? PlayerLoadoutPresets.FilterTriggersToEquipped(PlayerLoadoutPresets.Capture(player, data, wallet.Get)),
                data, wallet.Get);
        var preset = new PlayerLoadoutPreset(request.Id ?? request.CreateId ?? Guid.NewGuid(), name, config);
        if (index >= 0) presets[index] = preset;
        else presets.Add(preset);
        player.Touch(PlayerSectionKind.Loadout);
    }

    /// <summary>将指定命名配装解析并原子覆盖到角色当前实际装配，返回被跳过的可读条目名列表。</summary>
    public static IReadOnlyList<string> Apply(JsonElement payload, PlayerAggregate player, AssetWallet wallet, GameDataCatalog data)
        => Apply(payload, player, wallet, data, includeRawSkipped: false).DisplayNames;

    /// <summary>将指定命名配装解析并原子覆盖到角色当前实际装配，同时返回原始跳过键列表与可读展示名数组。</summary>
    public static (IReadOnlyList<string> RawSkipped, string[] DisplayNames) Apply(
        JsonElement payload, PlayerAggregate player, AssetWallet wallet, GameDataCatalog data, bool includeRawSkipped)
    {
        _ = includeRawSkipped;
        var request = payload.Deserialize<ApplyRequest>(ProtocolJson.Options)
            ?? throw new DomainException(DomainErrorCode.InvalidArgument, "配装载荷无效。");
        if (request.Id == Guid.Empty)
            throw new DomainException(DomainErrorCode.InvalidArgument, "配装标识无效。");
        var preset = player.Loadout.Presets.FirstOrDefault(item => item.Id == request.Id)
            ?? throw new DomainException(DomainErrorCode.NotFound, "该配装不存在。");
        var resolved = PlayerLoadoutPresets.Resolve(player, preset.Config, data, wallet.Get);
        PlayerLoadoutPresets.Apply(player, resolved, data);
        Domain.Combat.PlayerAttributeResolver.Apply(player, data);
        if (player.DirtySections.Count > 0)
            player.Touch(player.DirtySections.ToArray());
        return (resolved.Skipped, PlayerLoadoutPresets.ResolveSkippedDisplayNames(resolved.Skipped, data));
    }

    /// <summary>删除角色指定的命名配装；已冻结在行动队列或组队就绪态中的快照不受影响。</summary>
    public static void Delete(JsonElement payload, PlayerAggregate player)
    {
        var request = payload.Deserialize<DeleteRequest>(ProtocolJson.Options)
            ?? throw new DomainException(DomainErrorCode.InvalidArgument, "配装载荷无效。");
        if (request.Id == Guid.Empty)
            throw new DomainException(DomainErrorCode.InvalidArgument, "配装标识无效。");
        var presets = player.Loadout.Presets;
        var index = -1;
        for (var i = 0; i < presets.Count; i++)
            if (presets[i].Id == request.Id) { index = i; break; }
        if (index < 0)
            throw new DomainException(DomainErrorCode.NotFound, "该配装不存在。");
        presets.RemoveAt(index);
        player.Touch(PlayerSectionKind.Loadout);
    }

    private sealed record SaveRequest(Guid? Id, Guid? CreateId, string? Name, PlayerLoadoutPresetConfig? Config, bool? ImportCurrent = null);
    private sealed record ApplyRequest(Guid Id);
    private sealed record DeleteRequest(Guid Id);
}
